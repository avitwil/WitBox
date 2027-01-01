// Routines & triggers: schedules, new-email hooks, webhooks. Only proactive bots run email/webhook hooks.
import { state, save, emit, bus, uid, getBot, tz, momentOf, STATE_PATH } from './store.mjs';
import * as persist from './persist.mjs';
import * as limits from './limits.mjs';
import { sendMessage, isRunning, turnModels } from './agent.mjs';
import { auxModel } from './engine/aux.mjs';
import { classify } from './engine/errors.mjs';
import { untrusted } from './engine/untrusted.mjs';
import { guard, report } from './safe.mjs';

const EMAIL_PROMPT = `New-mail hook. Check the user's Gmail inbox with the Gmail connector for unread messages that arrived since your last check.
1. Search e.g. "in:inbox is:unread newer_than:2d". If the search itself failed, returned an error or the connector did not answer, this check FAILED: reply in one line that the mail could not be checked and why — never NOOP, and do not call seen with an empty list. If the search worked and found no unread messages, reply NOOP at once. Otherwise call mcp__bot__seen with op "check", list "mail" and the ids you found. Handle only the ids it returns as new; if none are new, reply NOOP at once.
2. For each new message decide IMPORTANT / NORMAL / SPAM. Use the rules in your memory about who and what the user considers important or spam; when unsure prefer NORMAL.
   - IMPORTANT → call notify (priority high) with the sender and a one-line summary of what is needed, key = the message's id, list "mail", and source_time = the date of the message itself (this records the message as handled at once, and the same message is never pushed twice). When there is something you could do about it (compare offers, draft a reply, book, renew, research), also put a card on the dashboard with mcp__bot__dashboard_suggest: what arrived, and up to three next steps the user can start with one tap.
   - SPAM / junk / bulk promo the user never opens → move it to spam (or label/trash it) with the connector, if such a tool is available.
   - NORMAL → do nothing.
3. Learn: when you see a consistent pattern (a sender that is always spam, a topic the user always cares about, a correction from the user), save a short rule with remember so future checks get better. Never save that you checked or what you found in a single check.
4. Each other message (NORMAL, SPAM) is recorded right after it is handled: call mcp__bot__seen with op "mark", list "mail" and its id — a message is marked only once it was handled, so a run that is cut short handles the rest next time and repeats nothing.
If there was nothing new or nothing worth reporting, reply exactly NOOP. Otherwise reply with a 1-3 line summary.`;

/** What a coded pre-check's run says: 'nothing' (it ran and found nothing: a quiet run), 'data' (what it printed is the
 *  new data), 'failed' (a non-zero exit — or exit 0 with nothing printed except on the error stream). conn: a connector
 *  command, which answers in JSON (an empty list is nothing). */
export function checkVerdict(c, conn = false) {
  const out = String(c.stdout || '').trim(), err = String(c.stderr || '').trim();
  if (c.code !== 0 || (!out && err)) return 'failed';
  return !out || (conn && /^(\[\s*\]|\{\s*\}|null)$/.test(out)) ? 'nothing' : 'data';
}

// ---- what a routine may look like. Everything that reaches state.routines passes here: the API, the bots' own tool,
// and what was read from disk at start-up — so the scheduler never meets a shape it cannot handle.
const bad = (m) => Object.assign(new Error(m), { status: 400 });
const TYPES = ['interval', 'daily', 'email', 'webhook'];
/** A trigger, checked and in its normal form. `prev` = the routine's current trigger (a patch may change part of it). Throws a 400 with a readable message. */
export function normTrigger(input, prev = null) {
  if (input != null && (typeof input !== 'object' || Array.isArray(input))) throw bad('trigger must be an object');
  // a field sent as null is a mistake, not "the default": days: null must never turn a routine into "every day" (N15)
  for (const k of ['days', 'time', 'minutes', 'type']) if (input && Object.hasOwn(input, k) && input[k] === null) throw bad(`trigger.${k} cannot be null${k === 'days' ? ' — give a list of week days, 0 (Sunday) to 6 (Saturday)' : k === 'time' ? ' — give a time of day written HH:MM' : ''}`);
  const i = { ...(prev || {}), ...(input || {}) }, type = i.type == null ? 'interval' : i.type;
  if (!TYPES.includes(type)) throw bad('trigger.type must be one of: ' + TYPES.join(', '));
  const t = { type };
  if (type === 'interval' || type === 'email') {
    const m = i.minutes == null ? (type === 'email' ? 5 : 60) : i.minutes;
    if (typeof m !== 'number' || !Number.isFinite(m) || m < 1 || m > 527040) throw bad('trigger.minutes must be a number of minutes, 1 or more');
    t.minutes = Math.round(m);
  }
  if (type === 'daily') {
    const time = i.time == null ? '08:00' : i.time, m = typeof time === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(time) : null;
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw bad('trigger.time must be a time of day written HH:MM (00:00 to 23:59)');
    t.time = time.padStart(5, '0');
    const days = i.days == null ? [0, 1, 2, 3, 4, 5, 6] : i.days;
    if (!Array.isArray(days) || !days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw bad('trigger.days must be a list of week days, 0 (Sunday) to 6 (Saturday), with at least one day');
    t.days = [...new Set(days)].sort();
  }
  if (type === 'webhook') t.key = typeof prev?.key === 'string' && prev.key ? prev.key : uid(24);
  return t;
}
const text = (v, what, max) => { if (typeof v !== 'string') throw bad(what + ' must be text'); if (v.length > max) throw bad(`${what} is too long (at most ${max} characters)`); return v; };
const normCheck = (c) => { if (c == null || c === false || c === '') return null; if (typeof c !== 'object' || typeof c.skill !== 'string' || !c.skill) throw bad('check must be { skill, args }'); if (c.args != null && !Array.isArray(c.args)) throw bad('check.args must be a list'); return { skill: c.skill.slice(0, 120), args: (c.args || []).slice(0, 40).map((x) => String(x).slice(0, 2000)) }; };
const normModel = (m) => { if (m == null || m === '') return null; return text(m, 'model', 200); };

export function createRoutine(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('a routine is described by an object');
  const { botId, name, prompt, trigger, enabled = true, model, check = null } = body;
  if (!getBot(botId)) throw bad('no such bot');
  const r = { id: uid(8), botId, name: name == null || name === '' ? 'Routine' : text(name, 'name', 300), prompt: prompt == null ? '' : text(prompt, 'prompt', 60000), trigger: normTrigger(trigger), enabled: enabled !== false, model: normModel(model), check: normCheck(check), createdAt: Date.now(), lastRun: null, lastStatus: null, runs: 0 };
  state.routines.push(r); save(); emit('routines');
  return r;
}
/** Change a routine from the API: only known fields, each checked; nothing is changed when any of them is wrong. */
export function patchRoutine(r, b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw bad('the change must be an object');
  const n = {};
  if ('name' in b) n.name = text(b.name, 'name', 300) || r.name;
  if ('prompt' in b) n.prompt = text(b.prompt, 'prompt', 60000);
  if ('enabled' in b) { if (typeof b.enabled !== 'boolean') throw bad('enabled must be true or false'); n.enabled = b.enabled; }
  if ('model' in b) n.model = normModel(b.model);
  if ('trigger' in b && b.trigger != null) { if (b.trigger?.type != null && b.trigger.type !== r.trigger?.type) throw bad('the kind of trigger cannot be changed; create a new routine'); n.trigger = normTrigger(b.trigger, r.trigger); }
  if ('check' in b) n.check = normCheck(b.check);
  Object.assign(r, n); if (n.trigger) delete r.lastDay; if ('model' in n) delete r.paused; // another model may have quota: the pause is judged again
  save(); emit('routines');
  return r;
}
/** Start-up: whatever state.json holds, the scheduler gets routines it can run. A routine that cannot be repaired is switched off, with the reason where the owner sees it. → the number of routines that were touched */
export function sanitize() {
  let n = 0; const keep = [];
  for (const r of Array.isArray(state.routines) ? state.routines : []) {
    if (!r || typeof r !== 'object' || typeof r.id !== 'string' || typeof r.botId !== 'string') { n++; console.error('[start-up] a routine without an id or a bot was dropped'); continue; }
    try { const t = normTrigger(r.trigger); if (JSON.stringify(t) !== JSON.stringify(r.trigger)) { if (r.trigger?.key && t.type === 'webhook') t.key = r.trigger.key; r.trigger = t; } }
    catch (e) {
      n++; const type = TYPES.includes(r.trigger?.type) ? r.trigger.type : 'interval';
      r.trigger = normTrigger({ type }); r.enabled = false; r.lastStatus = 'error';
      r.lastResult = state.settings.language === 'en' ? `Switched off: its schedule was not valid (${e.message}). Set it again and switch it on.` : `הושבתה: התזמון שלה לא היה תקין (${e.message}). מגדירים אותו מחדש ומפעילים.`;
      console.error(`[start-up] routine "${r.name}" (${r.id}) had an invalid trigger and was switched off: ${e.message}`);
    }
    if (typeof r.name !== 'string') r.name = 'Routine'; if (typeof r.prompt !== 'string') r.prompt = ''; if (typeof r.enabled !== 'boolean') r.enabled = !!r.enabled;
    if (r.model != null && typeof r.model !== 'string') r.model = null; if (r.history && !Array.isArray(r.history)) r.history = [];
    try { r.check = normCheck(r.check); } catch { r.check = null; }
    if (r.lastStatus === 'running') { r.lastStatus = 'error'; r.lastWhy = 'restart'; } // the server stopped while it ran
    keep.push(r);
  }
  const dropped = (Array.isArray(state.routines) ? state.routines.length : 0) - keep.length;
  if (dropped > 0) { const copy = persist.copyAside(STATE_PATH, 'before-repair'); persist.addIssue({ id: 'routines-repaired', file: 'state.json', kind: 'repaired', detail: `${dropped} routine(s) without an id or a bot`, copy }); }
  if (n || keep.length !== (state.routines?.length || 0)) { state.routines = keep; save(); } else state.routines = keep;
  return n;
}
export function deleteRoutine(id) { state.routines = state.routines.filter((r) => r.id !== id); save(); emit('routines'); }

// Every run leaves one short record, so the user (and the bot) can see what a routine costs and whether it is
// getting cheaper: k = report | noop | skip (the coded pre-check found nothing: no model ran) | error.
function record(r, e) { (r.history ||= []).push({ t: Date.now(), ...e }); if (r.history.length > 400) r.history = r.history.slice(-400); }
export function routineStats(r) {
  const now = Date.now(), W = 7 * 864e5;
  const sum = (from, to) => {
    const h = (r.history || []).filter((x) => x.t >= from && x.t < to), model = h.filter((x) => x.k !== 'skip');
    const tok = model.reduce((a, x) => a + (x.i || 0) + (x.o || 0), 0), cost = model.reduce((a, x) => a + (x.c || 0), 0);
    return { runs: h.length, skipped_by_code: h.length - model.length, reports: h.filter((x) => x.k === 'report').length, errors: h.filter((x) => x.k === 'error').length, error_reasons: h.filter((x) => x.k === 'error').reduce((a, x) => { const w = x.w || 'error'; a[w] = (a[w] || 0) + 1; return a; }, {}), tokens: tok, cost: Math.round(cost * 1000) / 1000, tokens_per_run: h.length ? Math.round(tok / h.length) : 0 };
  };
  return { week: sum(now - W, now + 1), prev_week: sum(now - 2 * W, now - W) };
}

// ---- a used-up quota. A routine whose every model is out of quota would fail on each run and say so each time.
// Instead its scheduled runs are held until the quota resets: said once, resumed by itself, and the runs that were
// missed are made up by ONE run. "Run now" is the owner's own try and always runs.
const en = () => state.settings.language === 'en';
const whenText = (t) => { const a = momentOf(t), b = momentOf(Date.now()); return a.slice(0, 10) === b.slice(0, 10) ? a.slice(11) : `${a.slice(8, 10)}/${a.slice(5, 7)} ${a.slice(11)}`; };
/** The limit that keeps every model this routine could run on from answering now (the one that opens first), or null. */
export function quotaBlock(r, bot) {
  let ms = []; try { ms = turnModels(bot, auxModel('routine', { routine: r })); } catch { return null; }
  let first = null;
  for (const m of ms) { const b = limits.blockOf(m); if (!b) return null; if (!first || b.until < first.until) first = b; }
  return first;
}
const LONG = 3600000; // a short limit (a few minutes, no full window behind it) is said only when it has gone on this long
function pause(r, bot, b, now, { tell = true } = {}) {
  const p = (r.paused ||= { since: now, until: 0, told: false, missed: false });
  p.until = Math.max(b.until, now + 60000); p.label = b.label || ''; p.kind = b.kind;
  r.lastStatus = 'paused';
  r.lastResult = en() ? `On hold until ${whenText(p.until)}: the quota of ${p.label || 'the model'} is used up. It resumes by itself and makes up for what was missed with one run.` : `מושהית עד ${whenText(p.until)}: המכסה של ${p.label || 'המודל'} נגמרה. היא תתחדש לבד ותשלים את מה שהוחמץ בריצה אחת.`;
  if (tell && !p.told && (b.kind !== 'short' || now - p.since >= LONG)) {
    p.told = true;
    import('./devices.mjs').then(({ notify }) => notify({ botId: bot.id, botName: bot.name, key: 'routine-quota:' + r.id + ':' + p.since, title: en() ? `${bot.name}: the routine "${r.name}" is on hold` : `${bot.name}: השגרה "${r.name}" מושהית`, body: r.lastResult, priority: 'normal' })).catch((e) => report('routine pause notice', e));
  }
  save(); emit('routines');
}
/** Scheduled runs only: true when this run is held for a used-up quota (nothing runs, nothing is recorded as a failure). */
function held(r, bot, now) {
  const p = r.paused;
  if (p && now < p.until) { if (!p.missed) { p.missed = true; save(); } return true; }
  const b = quotaBlock(r, bot);
  if (b) { pause(r, bot, b, now); r.paused.missed = true; return true; }
  return false;
}
const quotaFailed = (m) => { if (!m || m.status !== 'error') return false; const ks = (m.meta?.failed || []).map((f) => f.kind); return (ks.length ? ks[ks.length - 1] : classify(m.error || '')) === 'rate_limit'; };

// Why a run failed, in one word. It is kept in the run's record (w), so the card and the usage screen can say it.
const WHY = { rate_limit: 'quota', billing: 'credit', auth: 'signin', overloaded: 'busy', server_error: 'provider', timeout: 'no_answer', model_not_found: 'model', context_overflow: 'too_long', empty: 'empty' };
export function whyOf(m) {
  if (!m || m.status === 'done') return null;
  if (m.status === 'stopped') return 'stopped';
  if (m.meta?.interrupted === 'restart') return 'restart';
  if (/מגבלת הצעדים|error_max_turns/.test(m.error || '')) return 'steps';
  const kinds = (m.meta?.failed || []).map((f) => f.kind).filter(Boolean), k = kinds.length ? kinds[kinds.length - 1] : classify(m.error || '');
  return WHY[k] || 'error';
}
const fail = (r, w, ms) => { r.lastWhy = w; record(r, { k: 'error', w, ms }); };

const active = new Set();
export async function runRoutine(r, extra = '', { manual = false } = {}) {
  const bot = getBot(r.botId);
  if (!bot || active.has(r.id)) return;
  active.add(r.id);
  const hold = r.paused || null; delete r.paused; // a run is a new try: only a quota failure of this very run keeps the pause
  r.lastRun = Date.now(); r.runs = (r.runs || 0) + 1; r.lastStatus = 'running'; save(); emit('routines');
  const t0 = Date.now();
  try {
    let pre = '', seen = '', ack = null;
    if (r.check?.skill) {
      // coded pre-check: the bot's own program decides whether there is anything to do — no model, no tokens
      try {
        const { runSkill } = await import('./skills.mjs');
        // The pre-check may be a read command of a connector the bots built ("list what is new"): same skip-on-empty
        // rule. It runs under the bot's access to that service, and a missing sign-in is the user's to fix — it is
        // said once, and the run ends without waking a model that could do nothing about it.
        const conns = await import('./connectors.mjs'), conn = conns.find(r.check.skill);
        let c;
        if (conn) {
          const hit = conns.command(conn, r.check.args || []), { connPerm } = await import('./agent.mjs');
          if (!hit || hit.cmd.mode !== 'read') throw new Error(`the pre-check must be a read command of the connector "${conn.name}"`);
          if (connPerm(bot, conns.keyOf(conn.service)).level === 'none') throw new Error(`the connector "${conn.title}" is turned off for this bot`);
          c = await conns.run(bot, conn, r.check.args || [], { timeout: 180 });
          if (c.code === 3) {
            const en = state.settings.language === 'en';
            r.lastStatus = 'error'; r.lastResult = en ? `Sign-in to ${conn.title} is needed on the bot's computer` : `נדרשת כניסה ל-${conn.title} במחשב של הבוט`;
            if (!r.signinTold) { r.signinTold = true; const { notify } = await import('./devices.mjs'); notify({ botId: bot.id, botName: bot.name, title: en ? `${bot.name}: sign-in to ${conn.title} is needed` : `${bot.name}: נדרשת כניסה ל-${conn.title}`, body: en ? `The routine "${r.name}" cannot check until you sign in on the bot's computer.` : `השגרה "${r.name}" לא יכולה לבדוק עד שתיכנס לחשבון במחשב של הבוט.`, priority: 'normal' }); }
            fail(r, 'connector_signin', Date.now() - t0);
            active.delete(r.id); save(); emit('routines');
            return;
          }
          r.signinTold = false;
        } else c = await runSkill(bot, r.check.skill, { args: r.check.args || [], timeout: 180 });
        // exit 0 with no output but with something on the error stream is not "nothing new": the check said something
        // went wrong and printed nothing it found. It is handled as a failed check (below), not as a quiet run.
        const verdict = checkVerdict(c, !!conn), mute = verdict === 'failed' && c.code === 0;
        if (verdict === 'nothing') {
          r.lastStatus = 'ok'; r.lastResult = state.settings.language === 'en' ? 'Nothing new (checked by code)' : 'אין חדש (נבדק בקוד)'; r.checkFails = 0; delete r.lastWhy;
          record(r, { k: 'skip', ms: Date.now() - t0 });
          active.delete(r.id); save(); emit('routines');
          return;
        }
        // what the pre-check printed is what it fetched (the web, mail): outside content, enveloped, and the run is
        // marked as having read it (egress.mjs), like a connector's answer or a webhook's payload (AT-04)
        if (verdict === 'data' && conn) { const cmd = conns.command(conn, r.check.args || [])?.cmd; if (cmd?.ack) ack = () => conns.run(bot, conn, cmd.ack.split(' '), { timeout: 60, count: false }); }
        if (verdict === 'data') { r.checkFails = 0; seen = c.stdout.slice(0, 20000); pre = `\n\nYour coded pre-check ("${c.slug}") ran and printed the following. This is the new data for this run: work from it and do not fetch the same thing again by hand.\n${untrusted('pre-check ' + c.slug + ' (output)', seen)}`; }
        else {
          r.checkFails = (r.checkFails || 0) + 1;
          seen = (c.stderr || c.stdout).slice(-3000);
          const err = `\n${untrusted('pre-check ' + c.slug + ' (error output)', seen)}\n`;
          if (r.checkFails >= 3) { // it keeps failing: stop paying for repairs on every run; the routine goes back to plain runs until the bot attaches a working check again
            r.check = null; r.checkFails = 0;
            pre = `\n\nYour coded pre-check ("${c.slug}") failed three runs in a row and was removed from this routine.${err}Do the check by hand. Do NOT build or repair anything in this run; tell the user in one line that the automatic check stopped working and why.`;
          } else pre = `\n\nYour coded pre-check ("${c.slug}") FAILED (${mute ? 'it exited with 0 but printed nothing except on its error stream' : 'exit ' + c.code}).${err}Do the check by hand this once, and repair the skill's code now so the next run works (edit it under ./projects/, test, save_skill again, or call mcp__bot__build with what broke). If it cannot be repaired (the site blocks you, a login is needed), remove the pre-check with mcp__bot__routine op update check_skill "".`;
        }
      } catch (e) { pre = `\n\n(The coded pre-check could not run: ${String(e.message || e).slice(0, 300)}. Do the check by hand this time.)`; }
    }
    const prompt = (r.trigger.type === 'email' ? EMAIL_PROMPT + (r.prompt ? '\n\nExtra instructions from the user:\n' + r.prompt : '') : r.prompt) + pre + (extra ? '\n\nTrigger payload:\n' + untrusted('payload sent to this routine\'s webhook', extra) : '');
    const model = auxModel('routine', { routine: r });
    const res = await sendMessage(bot, prompt, { source: 'routine', routineName: r.name, trustedText: r.prompt || '', ...(extra || seen ? { outside: [extra, seen].filter(Boolean).join('\n') } : {}), journalText: r.trigger.type === 'email' ? 'New-mail check' : r.prompt, ...(r.trigger.type === 'email' ? { needsConnector: 'Gmail' } : {}), ...(model ? { model, effort: 'low' } : {}) });
    const m = res.message || {};
    r.lastStatus = m.status === 'done' ? 'ok' : (m.status || 'error');
    r.lastResult = (m.status === 'error' && m.error ? m.error : res.text || '').slice(0, 300);
    // the run itself met a used-up quota on every model it could try: scheduled runs wait for the reset (said once).
    // Any other end — also another kind of failure — means the quota is not what stands in the way: the pause is over.
    if (quotaFailed(m)) { const now = Date.now(), b = quotaBlock(r, bot) || turnModels(bot, m.meta?.model).map((x) => limits.blockOf(x)).filter(Boolean).sort((x, y) => x.until - y.until)[0] || { until: now + 600000, label: '', kind: 'short' }; const err = r.lastResult; if (hold) r.paused = { ...hold, n: (hold.n || 0) + 1 }; pause(r, bot, hold ? { ...b, until: Math.max(b.until, now + Math.min(600000 * 2 ** (hold.n || 0), 6 * 3600000)) } : b, now, { tell: !manual }); if (manual) { r.lastStatus = 'error'; r.lastResult = err; } }
    // what the pre-check fetched is recorded as handled only now, after a run that ended well: a run that failed or was
    // cut short gets the same items again next time
    if (ack && m.status === 'done') { try { const a = await ack(); if (a.code !== 0) console.error(`[routine] ${r.name}: the pre-check's "handled" command failed (exit ${a.code})`); } catch (e) { console.error('[routine] ack failed:', e.message); } }
    const w = whyOf(m); if (w) r.lastWhy = w; else delete r.lastWhy;
    record(r, { k: m.status !== 'done' ? 'error' : res.noop ? 'noop' : 'report', ...(w ? { w } : {}), ms: Date.now() - t0, c: Math.round((m.meta?.cost || 0) * 10000) / 10000, i: m.meta?.tok?.in || 0, o: m.meta?.tok?.out || 0, m: m.meta?.model });
  } catch (e) { r.lastStatus = 'error'; r.lastResult = String(e.message || e).slice(0, 300); fail(r, 'internal', Date.now() - t0); bus.emit('incident', { where: 'routine', text: String(e.message || e) }); }
  active.delete(r.id); save(); emit('routines');
}

// Wall-clock time in the configured time zone: the local calendar day, minutes since midnight, the week day.
const fmt = new Map();
function local(now) {
  const z = tz(); let f = fmt.get(z); if (!f) fmt.set(z, (f = new Intl.DateTimeFormat('en-CA', { timeZone: z, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' })));
  const p = Object.fromEntries(f.formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, mins: Number(p.hour) * 60 + Number(p.minute), dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
// A daily routine runs once per LOCAL calendar day, at its time on the wall clock or as soon after it as it can —
// the bot was busy, the server was down, or the hour does not exist that day (clocks going forward) — but no later
// than CATCH_UP after it. When an hour comes twice (clocks going back) the day is already marked.
const CATCH_UP = 180; // minutes
// A last run in the future means the clock went back (it had been set ahead, and was put right): counted from that
// moment the routine would never be due again. It is taken as "just ran": the next run comes one interval from now —
// never a second run at once of something that did run a moment ago. A few minutes of drift are left alone.
const AHEAD = 5 * 60000;
export function due(r, now) {
  const t = r.trigger;
  if (typeof r.lastRun === 'number' && r.lastRun - now > AHEAD) { r.lastRun = now; save(); }
  if (t.type === 'interval' || t.type === 'email') return !r.lastRun || now - r.lastRun >= t.minutes * 60000;
  if (t.type === 'daily') {
    const l = local(now), [h, m] = t.time.split(':').map(Number), target = h * 60 + m;
    if (!t.days.includes(l.dow) || l.mins < target || l.mins - target > CATCH_UP) return false;
    if (r.lastDay === l.date) return false;
    if (!r.lastDay && r.lastRun) { const p = local(r.lastRun); if (p.date === l.date && p.mins >= target) return false; } // ran today before this field existed
    return true;
  }
  return false;
}

const told = new Set();
export function tick(now = Date.now()) {
  for (const r of state.routines) {
    try {
      if (!r.enabled) continue;
      const bot = getBot(r.botId); if (!bot) continue;
      if ((r.trigger.type === 'email' || r.trigger.type === 'webhook') && !bot.proactive) continue;
      // a run that is due — or the one run that makes up for those missed while the routine waited for a quota
      const isDue = due(r, now);
      if (!isDue && !(r.paused?.missed && now >= r.paused.until)) continue;
      if (isDue && r.trigger.type === 'daily') r.lastDay = local(now).date; // today's run is either made now or counted as missed
      if (held(r, bot, now) || isRunning(bot.id)) { if (isDue && r.trigger.type === 'daily' && !r.paused) delete r.lastDay; continue; }
      runRoutine(r).catch((e) => report('routine ' + r?.id, e));
    } catch (e) {
      // one bad record never stops the others (or the server): it is said once and switched off
      if (!told.has(r?.id)) { told.add(r?.id); report('routine ' + (r?.id || '?'), e); }
      try { r.enabled = false; r.lastStatus = 'error'; r.lastResult = (state.settings.language === 'en' ? 'Switched off after an internal error: ' : 'הושבתה אחרי שגיאה פנימית: ') + String(e.message || e).slice(0, 200); save(); emit('routines'); } catch {}
    }
  }
}
export function startScheduler() { setInterval(guard('routine scheduler', () => tick()), 20000); }

export function webhook(key, payload) {
  const r = state.routines.find((x) => x?.trigger?.type === 'webhook' && x.trigger.key === key && x.enabled);
  if (!r) return false;
  const bot = getBot(r.botId); if (!bot?.proactive) return false;
  runRoutine(r, String(payload || '').slice(0, 20000));
  return true;
}
