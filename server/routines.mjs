// Routines & triggers: schedules, new-email hooks, webhooks. Only proactive bots run email/webhook hooks.
import { state, save, emit, uid, getBot, tz } from './store.mjs';
import { sendMessage, isRunning } from './agent.mjs';
import { auxModel } from './engine/aux.mjs';

const EMAIL_PROMPT = `New-mail hook. Check the user's Gmail inbox with the Gmail connector for unread messages that arrived since your last check.
1. Search e.g. "in:inbox is:unread newer_than:2d", then call mcp__bot__seen with op "check", list "mail" and the ids you found. Handle only the ids it returns as new; if none are new, reply NOOP at once.
2. For each new message decide IMPORTANT / NORMAL / SPAM. Use the rules in your memory about who and what the user considers important or spam; when unsure prefer NORMAL.
   - IMPORTANT → call notify (priority high) with the sender and a one-line summary of what is needed. When there is something you could do about it (compare offers, draft a reply, book, renew, research), also put a card on the dashboard with mcp__bot__dashboard_suggest: what arrived, and up to three next steps the user can start with one tap.
   - SPAM / junk / bulk promo the user never opens → move it to spam (or label/trash it) with the connector, if such a tool is available.
   - NORMAL → do nothing.
3. Learn: when you see a consistent pattern (a sender that is always spam, a topic the user always cares about, a correction from the user), save a short rule with remember so future checks get better. Never save that you checked or what you found in a single check.
4. When every new message is handled, call mcp__bot__seen with op "mark", list "mail" and their ids — only then, so a run that is cut short handles them next time.
If there was nothing new or nothing worth reporting, reply exactly NOOP. Otherwise reply with a 1-3 line summary.`;

export function createRoutine({ botId, name, prompt, trigger, enabled = true, model, check = null }) {
  const t = { type: trigger?.type || 'interval' };
  if (t.type === 'interval' || t.type === 'email') t.minutes = Math.max(1, Math.round(trigger?.minutes || (t.type === 'email' ? 5 : 60)));
  if (t.type === 'daily') { t.time = /^\d{1,2}:\d{2}$/.test(trigger?.time || '') ? trigger.time.padStart(5, '0') : '08:00'; t.days = Array.isArray(trigger?.days) && trigger.days.length ? trigger.days : [0, 1, 2, 3, 4, 5, 6]; }
  if (t.type === 'webhook') t.key = uid(24);
  const r = { id: uid(8), botId, name: name || 'Routine', prompt: prompt || '', trigger: t, enabled, model: model || null, check: check?.skill ? { skill: String(check.skill), args: (check.args || []).map(String) } : null, createdAt: Date.now(), lastRun: null, lastStatus: null, runs: 0 };
  state.routines.push(r); save(); emit('routines');
  return r;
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
    return { runs: h.length, skipped_by_code: h.length - model.length, reports: h.filter((x) => x.k === 'report').length, errors: h.filter((x) => x.k === 'error').length, tokens: tok, cost: Math.round(cost * 1000) / 1000, tokens_per_run: h.length ? Math.round(tok / h.length) : 0 };
  };
  return { week: sum(now - W, now + 1), prev_week: sum(now - 2 * W, now - W) };
}

const active = new Set();
export async function runRoutine(r, extra = '') {
  const bot = getBot(r.botId);
  if (!bot || active.has(r.id)) return;
  active.add(r.id);
  r.lastRun = Date.now(); r.runs = (r.runs || 0) + 1; r.lastStatus = 'running'; save(); emit('routines');
  const t0 = Date.now();
  try {
    let pre = '';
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
            record(r, { k: 'error', ms: Date.now() - t0 });
            active.delete(r.id); save(); emit('routines');
            return;
          }
          r.signinTold = false;
        } else c = await runSkill(bot, r.check.skill, { args: r.check.args || [], timeout: 180 });
        if (c.code === 0 && (!c.stdout.trim() || (conn && /^(\[\s*\]|\{\s*\}|null)$/.test(c.stdout.trim())))) { // a connector answers in JSON: an empty list is "nothing"
          r.lastStatus = 'ok'; r.lastResult = state.settings.language === 'en' ? 'Nothing new (checked by code)' : 'אין חדש (נבדק בקוד)'; r.checkFails = 0;
          record(r, { k: 'skip', ms: Date.now() - t0 });
          active.delete(r.id); save(); emit('routines');
          return;
        }
        if (c.code === 0) { r.checkFails = 0; pre = `\n\nYour coded pre-check ("${c.slug}") ran and printed the following. This is the new data for this run: work from it and do not fetch the same thing again by hand.\n<pre_check_output>\n${c.stdout.slice(0, 20000)}\n</pre_check_output>`; }
        else {
          r.checkFails = (r.checkFails || 0) + 1;
          const err = `\n<stderr>\n${(c.stderr || c.stdout).slice(-3000)}\n</stderr>\n`;
          if (r.checkFails >= 3) { // it keeps failing: stop paying for repairs on every run; the routine goes back to plain runs until the bot attaches a working check again
            r.check = null; r.checkFails = 0;
            pre = `\n\nYour coded pre-check ("${c.slug}") failed three runs in a row and was removed from this routine.${err}Do the check by hand. Do NOT build or repair anything in this run; tell the user in one line that the automatic check stopped working and why.`;
          } else pre = `\n\nYour coded pre-check ("${c.slug}") FAILED (exit ${c.code}).${err}Do the check by hand this once, and repair the skill's code now so the next run works (edit it under ./projects/, test, save_skill again, or call mcp__bot__build with what broke). If it cannot be repaired (the site blocks you, a login is needed), remove the pre-check with mcp__bot__routine op update check_skill "".`;
        }
      } catch (e) { pre = `\n\n(The coded pre-check could not run: ${String(e.message || e).slice(0, 300)}. Do the check by hand this time.)`; }
    }
    const prompt = (r.trigger.type === 'email' ? EMAIL_PROMPT + (r.prompt ? '\n\nExtra instructions from the user:\n' + r.prompt : '') : r.prompt) + pre + (extra ? '\n\nTrigger payload:\n' + extra : '');
    const model = auxModel('routine', { routine: r });
    const res = await sendMessage(bot, prompt, { source: 'routine', routineName: r.name, journalText: r.trigger.type === 'email' ? 'New-mail check' : r.prompt, ...(r.trigger.type === 'email' ? { needsConnector: 'Gmail' } : {}), ...(model ? { model, effort: 'low' } : {}) });
    const m = res.message || {};
    r.lastStatus = m.status === 'done' ? 'ok' : (m.status || 'error');
    r.lastResult = (m.status === 'error' && m.error ? m.error : res.text || '').slice(0, 300);
    record(r, { k: m.status !== 'done' ? 'error' : res.noop ? 'noop' : 'report', ms: Date.now() - t0, c: Math.round((m.meta?.cost || 0) * 10000) / 10000, i: m.meta?.tok?.in || 0, o: m.meta?.tok?.out || 0, m: m.meta?.model });
  } catch (e) { r.lastStatus = 'error'; r.lastResult = String(e.message || e).slice(0, 300); record(r, { k: 'error', ms: Date.now() - t0 }); }
  active.delete(r.id); save(); emit('routines');
}

function due(r, now) {
  const t = r.trigger;
  if (t.type === 'interval' || t.type === 'email') return !r.lastRun || now - r.lastRun >= t.minutes * 60000;
  if (t.type === 'daily') {
    const il = new Date(new Date(now).toLocaleString('en-US', { timeZone: tz() }));
    const [h, m] = t.time.split(':').map(Number);
    if (!t.days.includes(il.getDay())) return false;
    const mins = il.getHours() * 60 + il.getMinutes(), target = h * 60 + m;
    return mins >= target && mins < target + 10 && (!r.lastRun || now - r.lastRun > 11 * 60000);
  }
  return false;
}

export function startScheduler() {
  setInterval(() => {
    const now = Date.now();
    for (const r of state.routines) {
      if (!r.enabled) continue;
      const bot = getBot(r.botId); if (!bot) continue;
      if ((r.trigger.type === 'email' || r.trigger.type === 'webhook') && !bot.proactive) continue;
      if (due(r, now) && !isRunning(bot.id)) runRoutine(r);
    }
  }, 20000);
}

export function webhook(key, payload) {
  const r = state.routines.find((x) => x.trigger.type === 'webhook' && x.trigger.key === key && x.enabled);
  if (!r) return false;
  const bot = getBot(r.botId); if (!bot?.proactive) return false;
  runRoutine(r, String(payload || '').slice(0, 20000));
  return true;
}
