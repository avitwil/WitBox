// WitBox Live — "Control my computer": the owner lets a bot work on the computer the owner sits at.
// The tool (live/core, `witbox-live --connect`) runs on that computer and keeps a socket here, /ws/live. It does
// nothing until the owner presses the button in a bot's chat and confirms; then this file tells that computer to
// start, and carries the tool's text to the deciding model and the model's actions back.
//   · What comes up from the computer is TEXT only: a map of the screen the tool made locally. There is no way to
//     send a picture or video through this file.
//   · One session per computer. It ends when the owner closes the island, presses the button again, or the tool
//     goes away. The model session is closed with it.
//   · Every start, task and end is written to data/live/sessions.jsonl (who, which computer, the task and its
//     result; never the screen text).
//   · The tool also reports how it runs (its version, the screen's size, how long steps took, what failed) into
//     data/live/tool.log, so a fault on a computer nobody else can see can be found. Never what is on the screen.
//   · The tool itself, for a computer that does not have it yet, is handed out from downloads/ (GET /api/live/tool);
//     the copy for Windows carries this server's address, so a double click connects it here.
//   · Voice: the tool can ask for WitBox's own speech recognition instead of its local one ({t:'voice',on:true}). A
//     WitBox page open on that same computer then listens with exactly what WitBox's voice uses there (web/voice.js:
//     the browser's or the phone's recogniser, else this server's /stt) and what it hears comes here as text
//     (POST /api/live/heard) and goes down to the tool. The sound itself never passes through this file. While no
//     page does it, the tool is told so and uses its local recognition.
// Tool → server: {t:'init',gen,system,model} · {t:'user',gen,seq,text} · {t:'log',task,result} · {t:'end'} · {t:'diag',text} ·
//                {t:'voice',on}
// Server → tool: {t:'hello',lang} · {t:'start',sid,bot,model,models,lang} · {t:'ready',gen,ms} · {t:'reply',gen,seq,text,ms} ·
//                {t:'error',gen,text} · {t:'stop'} · {t:'voice',remote} · {t:'heard',text,final}
import fs from 'node:fs';
import path from 'node:path';
import { DATA, ROOT, MODELS, state, emit, uid, getBot, addMessage } from './store.mjs';
import * as access from './access.mjs';
import { run as runCli } from './engine/acp.mjs';
import { engineFor, providerOf } from './engine/index.mjs';
import * as providers from './providers/store.mjs';
import * as claudeauth from './claudeauth.mjs';
import * as pc from './pc.mjs';
import * as agent from './agent.mjs';

const T = (he, en) => (state.settings.language === 'en' ? en : he);
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const FIRST_CHOICE = ['codex:gpt-6.1-terra', 'claude-haiku-5-5']; // fast models first: a step is short and there are many
const MAX_TEXT = 200000;                 // one message from the tool (a full screen map is a few KB)
const agents = new Map();                // id -> { id, name, platform, ip, ws, session }

const audit = (o) => { try { const d = path.join(DATA, 'live'); fs.mkdirSync(d, { recursive: true }); fs.appendFileSync(path.join(d, 'sessions.jsonl'), JSON.stringify({ ts: new Date().toISOString(), ...o }) + '\n'); } catch {} };
const toolLog = (a, text) => { try { const d = path.join(DATA, 'live'), f = path.join(d, 'tool.log'); fs.mkdirSync(d, { recursive: true }); try { if (fs.statSync(f).size > 5e6) fs.renameSync(f, f + '.1'); } catch {} fs.appendFileSync(f, `${new Date().toISOString()} ${a.name} (${a.platform}) ${String(text).replace(/\s+/g, ' ').slice(0, 600)}\n`); } catch {} };
/** The tool for one system, when this server has it: downloads/ of the install, or data/live/tool/ (a build of one's own). */
const TOOLS = { windows: 'WitBox-Live-Setup.exe', linux: 'witbox-live-linux-x86_64' };
/** The speech models a computer needs for local voice: the same files this server uses, handed to the tool once. */
const PARTS = { windows: ['ggml-large-v3-turbo-q5_0.bin', 'langid-base.bin'] };
export function toolFile(os, part) {
  os = String(os || ''); const n = Object.hasOwn(TOOLS, os) ? TOOLS[os] : null; if (!n) return null;
  if (part) { if (!(PARTS[os] || []).includes(String(part))) return null; const m = path.join(DATA, 'models', String(part)); return fs.existsSync(m) ? m : null; }
  return [path.join(DATA, 'live', 'tool', n), path.join(ROOT, 'downloads', n)].find((f) => fs.existsSync(f)) || null;
}
/** The address this server was reached at, as the tool on the owner's computer will reach it: the page's own origin
 *  when the page gave it and it is the host of this request, else what the request says. */
export function originOf(req, at) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (!/^[\w.:[\]-]{1,200}$/.test(host)) return null;
  try { const u = new URL(String(at || '')); if (/^https?:$/.test(u.protocol) && u.host === host) return u.origin; } catch {}
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || (req.headers['x-forwarded-for'] ? 'https' : 'http');
  return `${proto === 'http' ? 'http' : 'https'}://${host}`;
}
/** An address the tool agrees to keep a line to (the same rule as live/core/src/link.rs server_ok): https anywhere;
 *  plain http only on this computer and on the tailnet, because the line carries the keyboard and the mouse. */
export function toolAddressOk(origin) {
  let u; try { u = new URL(String(origin)); } catch { return false; }
  if (u.protocol === 'https:') return true; if (u.protocol !== 'http:') return false;
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.ts.net') || /^127(\.\d{1,3}){3}$/.test(h) || h === '[::1]' || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])(\.\d{1,3}){2}$/.test(h) || /^\[fd7a:115c:a1e0:/.test(h);
}
/** GET /api/live/tool?os=…[&part=…][&at=<the page's origin>] → the file, or false when this server does not have it.
 *  The Windows installer goes out with this server's address written after its last byte ("\nWITBOX-SERVER:<address>\n");
 *  it reads that from its own file and leaves it for the tool, which then needs no setting up. */
export function sendTool(req, res, os, part, at) {
  const f = toolFile(os, part); if (!f) return false;
  // a copy that would be told a plain http address outside the tailnet is not handed out: the tool refuses that address
  if (!part) { const o = originOf(req, at); if (o && !toolAddressOk(o)) { res.writeHead(409, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end('WitBox Live does not connect to a plain http address outside your Tailscale network. Open WitBox at its https or Tailscale address and download it from there.\nWitBox Live לא מתחבר לכתובת http רגילה שאינה ברשת ה-Tailscale שלך. פותחים את WitBox בכתובת ה-https או ה-Tailscale שלו ומורידים משם.\n'); return true; } }
  const tail = !part && os === 'windows' ? originOf(req, at) : null, extra = tail ? Buffer.from(`\nWITBOX-SERVER:${tail}\n`) : null;
  let size; try { size = fs.statSync(f).size; } catch { return false; }
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': size + (extra ? extra.length : 0), 'content-disposition': `attachment; filename="${path.basename(f)}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  const st = fs.createReadStream(f);
  st.on('error', () => res.destroy()); st.on('end', () => res.end(extra || undefined)); st.pipe(res, { end: false });
  return true;
}
const send = (a, o) => { try { if (a.ws.readyState === 1) a.ws.send(JSON.stringify(o)); } catch {} };

/** The models this feature can use: every model the owner has connected and enabled. It takes text in and gives text
 *  out, with no tools, so any of them can do it: Claude, a connection with an API key, a local server, or another
 *  vendor's subscription. */
export function models() {
  const out = [];
  if (claudeauth.current().loggedIn !== false) for (const m of MODELS) out.push({ id: m.id, name: `Claude · ${m.name}` });
  for (const c of providers.connections()) {
    if (c.kind === 'subscription' && c.status !== 'ok') continue;
    for (const m of c.models || []) if (m.enabled === true) out.push({ id: providers.modelId(c, m), name: `${c.label} · ${m.name}` });
  }
  return out;
}
/** An id as the tool of an earlier build kept it ("codex:gpt-6.1-terra:low": program, model, effort) → today's id. */
const older = (want) => {
  const [cli, model] = String(want || '').split(':');
  const c = cli && model ? providers.connections().find((x) => x.kind === 'subscription' && x.cli === cli && (x.models || []).some((m) => m.id === model)) : null;
  return c ? providers.modelId(c, model) : null;
};
const pickModel = (want) => { const l = models(), has = (id) => (id && l.some((m) => m.id === id) ? id : null); return has(want) || has(older(want)) || FIRST_CHOICE.map((x) => has(x) || has(older(x))).find(Boolean) || l[0]?.id || null; };

export function pub() {
  return { agents: [...agents.values()].map((a) => ({ id: a.id, name: a.name, platform: a.platform, session: a.session ? { botId: a.session.botId, since: a.session.since } : null, voice: a.voice ? { by: a.voice.by } : null })) };
}
const changed = () => emit('live', { live: pub() });
/** The same list for one caller: `here` marks the computer the request itself came from. */
export function list(req) {
  const ip = access.clientIp(req);
  return { agents: pub().agents.map((p) => ({ ...p, here: (agents.get(p.id)?.ip || '') === ip })), tool: Object.fromEntries(Object.keys(TOOLS).map((k) => [k, !!toolFile(k)])) };
}

function closeModel(s) { if (!s?.model) return; try { s.model.end(); } catch {} s.model = null; s.waiting = []; }
function endSession(a, why) {
  const s = a.session; if (!s) return;
  closeModel(s); a.session = null; a.voice = null;
  audit({ ev: 'end', sid: s.sid, botId: s.botId, computer: a.name, why, tasks: s.tasks });
  changed();
}

export function attach(ws, q, req) {
  const id = String(q.get('id') || '');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return ws.close();
  const a = { diags: 0, id, name: String(q.get('name') || 'computer').replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 60) || 'computer', platform: String(q.get('platform') || 'linux').replace(/[^a-z0-9_-]/gi, '').slice(0, 16) || 'linux', ip: access.clientIp(req), ws, session: null };
  const old = agents.get(id); if (old) { endSession(old, 'replaced'); try { old.ws.close(); } catch {} }
  agents.set(id, a); changed(); toolLog(a, `connected from ${a.ip || 'this server'}`);
  send(a, { t: 'hello', lang: state.settings.language === 'en' ? 'en' : 'he' });
  const t = setInterval(() => { try { ws.ping(); } catch {} }, 25000);
  ws.on('message', (raw) => { if (raw.length > MAX_TEXT * 4) return; let m; try { m = JSON.parse(raw.toString()); } catch { return; } if (!m || typeof m !== 'object' || Array.isArray(m)) return; try { handle(a, m); } catch (e) { console.error('[live]', e.message); } });
  ws.on('close', () => { clearInterval(t); if (agents.get(id) === a) { endSession(a, 'offline'); agents.delete(id); changed(); toolLog(a, 'disconnected'); } });
  ws.on('error', () => {});
}

function handle(a, m) {
  const s = a.session;
  if (m.t === 'diag') { if (a.diags++ < 5000 && typeof m.text === 'string') toolLog(a, m.text); return; }
  if (m.t === 'end') return endSession(a, 'closed on the computer');
  if (!s) return; // nothing is carried for a computer the owner did not start
  if (m.t === 'voice') { a.voice = m.on === true ? { by: null, at: 0 } : null; toolLog(a, m.on === true ? 'voice: asks for WitBox\'s speech recognition' : 'voice: off'); return changed(); }
  if (m.t === 'init') return openModel(a, s, m);
  if (m.t === 'user' && s.model && m.gen === s.gen && typeof m.text === 'string') {
    s.waiting.push({ seq: m.seq, at: Date.now() });
    s.model.push(m.text.slice(0, MAX_TEXT));
  } else if (m.t === 'log') {
    const task = String(m.task || '').slice(0, 500), result = String(m.result || '').slice(0, 1000);
    s.tasks++; audit({ ev: 'task', sid: s.sid, botId: s.botId, computer: a.name, task, result });
    if (getBot(s.botId)) {
      addMessage(s.botId, { role: 'user', blocks: [{ type: 'text', text: T(`(במחשב שלי, ${a.name}) ${task}`, `(on my computer, ${a.name}) ${task}`) }], meta: { live: true } });
      addMessage(s.botId, { role: 'assistant', status: 'done', blocks: [{ type: 'text', text: result || T('בוצע.', 'Done.') }], meta: { live: true, source: 'live' } });
    }
  }
}

// ---- what goes down to the tool: only actions of the known kinds, in the shape the tool reads (live/core main.rs
// parse/step), at most six, each field of its type and size (AT-05). The tool keeps its own limits (password fields,
// wait ≤ 3 s, 20 rounds); this is a second layer, so a model answer can never carry anything else to the computer.
// Anything around the JSON is dropped, as the tool drops it; a list stops at the first action that is not valid (the
// ones after it were meant to follow it). Nothing valid: an empty text, which the tool answers with "not a JSON array".
const MAX_ACTS = 6;
const KEY_RE = /^(?:[A-Za-z0-9]+\+){0,4}(?:[A-Za-z][A-Za-z0-9]{0,15}|[^\s\p{C}+]|\+)$/u;
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const str = (v, max) => typeof v === 'string' && v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v);
function cleanAction(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const k = x.do, id = x.id === undefined ? undefined : x.id;
  if (id !== undefined && !int(id, 0, 1e6)) return null;
  switch (k) {
    case 'click': case 'dblclick': return id === undefined ? null : { do: k, id };
    case 'type': return str(x.text, 20000) ? { do: k, ...(id !== undefined ? { id } : {}), text: x.text } : null;
    case 'key': return typeof x.key === 'string' && x.key.length <= 40 && KEY_RE.test(x.key) ? { do: k, key: x.key } : null;
    case 'scroll': return id !== undefined && (x.dy === undefined || int(x.dy, -1e6, 1e6)) ? { do: k, id, ...(x.dy !== undefined ? { dy: Math.max(-50, Math.min(50, x.dy)) } : {}) } : null;
    case 'drag': { // 2 to 64 points in screen pixels; the tool itself keeps them inside the focused window
      const p = x.path; if (!Array.isArray(p) || p.length < 2 || p.length > 64) return null;
      const ok = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 32767;
      if (!p.every((q) => Array.isArray(q) && q.length === 2 && ok(q[0]) && ok(q[1]))) return null;
      return { do: k, path: p.map((q) => [Math.round(q[0]), Math.round(q[1])]) };
    }
    case 'wait': return x.ms === undefined || int(x.ms, 0, 1e9) ? { do: k, ...(x.ms !== undefined ? { ms: Math.min(3000, x.ms) } : {}) } : null; // the tool waits 3 s at most anyway
    case 'ask': case 'done': return x.say === undefined || str(x.say, 600) ? { do: k, ...(x.say !== undefined ? { say: x.say } : {}) } : null;
    default: return null;
  }
}
export function cleanReply(text) {
  const t = String(text || '').trim();
  let v;
  for (const [o, c] of [['[', ']'], ['{', '}']]) { const i = t.indexOf(o), j = t.lastIndexOf(c); if (i >= 0 && j > i) { try { v = JSON.parse(t.slice(i, j + 1)); break; } catch {} } }
  const list = Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : [];
  const out = [];
  for (const x of list.slice(0, MAX_ACTS)) { const c = cleanAction(x); if (!c) break; out.push(c); }
  return out.length ? JSON.stringify(out) : '';
}

function openModel(a, s, m) {
  closeModel(s);
  const id = pickModel(String(m.model || '')), gen = Number(m.gen) || 0;
  if (!id) return send(a, { t: 'error', gen, text: T('אין מודל מחובר שמתאים לשליטה במחשב', 'No connected model can be used for this') });
  const bot = getBot(s.botId);
  const system = String(m.system || '').slice(0, 20000) + `\n\nYou are working as the WitBox bot "${bot?.name || 'bot'}" on the user's own computer "${a.name}", at the user's request. Write "say" texts in ${state.settings.language === 'en' ? 'English' : 'Hebrew'} unless the user writes in another language.`;
  let sess;
  try {
    const prov = providerOf(id), eng = engineFor(prov), effort = !eng.caps?.efforts || eng.caps.efforts.includes('low') ? { effort: 'low' } : {};
    // a live session of text only: no tools of any kind, nothing of the account attached, nothing kept on disk
    const dir = path.join(DATA, 'live'); fs.mkdirSync(dir, { recursive: true });
    if (prov.engine === 'cli') sess = runCli({ target: { ...prov.target, startMs: 90000, idleMs: 120000 }, system, promptStream: true, builtins: [], tools: [], cwd: dir, persist: false, ...effort });
    else { sess = eng.run({ model: prov.model, ...(Object.keys(prov.env || {}).length ? { env: prov.env } : {}), system, promptStream: true, builtins: [], tools: [], cwd: dir, persist: false, strictMcp: true, toolSearch: false, ...effort }); }
  } catch (e) { return send(a, { t: 'error', gen, text: String(e?.message || e).slice(0, 300) }); }
  s.model = sess; s.gen = gen; s.modelId = id; s.waiting = [];
  let warm = true; const t0 = Date.now();
  sess.push('Warm-up, no task yet. Reply with exactly: [{"do":"wait","ms":0}]');
  (async () => {
    try {
      for await (const e of sess) {
        if (e.type !== 'result') continue;
        if (s.model !== sess) return;
        const failed = e.ok === false && !String(e.text || '').trim() ? String((e.errors || []).join('; ') || e.subtype || 'the model gave no answer').slice(0, 300) : null;
        if (warm) { warm = 0; send(a, failed ? { t: 'error', gen, text: failed } : { t: 'ready', gen, ms: Date.now() - t0, model: id }); continue; }
        if (failed) { s.waiting.shift(); send(a, { t: 'error', gen, text: failed }); continue; } // the step it answers is spent too: the next answer belongs to the next step
        const w = s.waiting.shift(); if (w) send(a, { t: 'reply', gen, seq: w.seq, text: cleanReply(e.text), ms: Date.now() - w.at });
      }
      if (s.model === sess) send(a, { t: 'error', gen, text: 'the model session closed' });
    } catch (e) { if (s.model === sess) send(a, { t: 'error', gen, text: String(e?.message || e).slice(0, 300) }); }
  })();
}

// ---- voice through a WitBox page on the same computer
const STALE = 150000; // a page that went away without a word (a hidden tab's timers run slowly, so this is generous)
const mine = (b, req) => { const a = agents.get(String(b?.agentId || '')); return a && a.session && a.voice && a.ip === access.clientIp(req) ? a : null; };
/** A page offers to listen for the computer it is open on ({agentId, page}), keeps saying it still does, or lets go ({release}). */
export function voice(b, req) {
  const a = mine(b, req), page = String(b?.page || '').slice(0, 40); if (!a || !page) return { ok: false };
  const v = a.voice;
  if (b.release) { if (v.by === page) { v.by = null; send(a, { t: 'voice', remote: false }); toolLog(a, `voice: the WitBox page let go${b.why ? ' (' + String(b.why).slice(0, 80) + ')' : ''}`); changed(); } return { ok: true }; }
  if (v.by && v.by !== page && Date.now() - v.at < STALE) return { ok: false };
  const fresh = v.by !== page; v.by = page; v.at = Date.now();
  if (fresh) { send(a, { t: 'voice', remote: true }); toolLog(a, `voice: a WitBox page on the computer listens (${String(b.how || '?').slice(0, 30)})`); changed(); }
  return { ok: true };
}
/** What the listening page heard: text only, passed down to the tool. */
export function heard(b, req) {
  const a = mine(b, req); if (!a || a.voice.by !== String(b?.page || '')) return { ok: false };
  a.voice.at = Date.now();
  send(a, { t: 'heard', text: String(b.text || '').slice(0, 2000), final: b.final === true });
  return { ok: true };
}
setInterval(() => { for (const a of agents.values()) if (a.voice?.by && Date.now() - a.voice.at > STALE) { a.voice.by = null; send(a, { t: 'voice', remote: false }); toolLog(a, 'voice: the WitBox page went away'); changed(); } }, 5000).unref();

// ---- voice control while the owner shares control of a bot's own computer (the WitBox app → the bot's computer →
// Shared control → Voice control). The page listens with WitBox's own speech recognition and each sentence comes here
// as text; it goes to the bot as a message, the way a line typed in the desktop's chat sidebar does (desk.mjs), and
// is accepted only while the desktop really is in shared control.
const spoken = new Map(); // botId -> times of the sentences accepted
export function deskSay(b) {
  const bot = getBot(String(b?.botId || '')); if (!bot) throw bad('no such bot', 404);
  const d = pc.desktopInfo(bot.id);
  if (!(d.running && d.shared)) throw bad(T('שליטה בקול פועלת כשאתה בשליטה משותפת על המחשב של הבוט', 'Voice control works while you share control of the bot\'s computer'), 409);
  const text = String(b.text || '').trim().slice(0, 2000); if (!text) throw bad('empty');
  const now = Date.now(), log = (spoken.get(bot.id) || []).filter((t) => now - t < 3600e3);
  if (log.length && now - log[log.length - 1] < 800) throw bad(T('רגע…', 'One moment…'), 429);
  if (log.length >= 240) throw bad(T('יותר מדי פקודות קוליות בשעה האחרונה', 'Too many voice commands this hour'), 429);
  log.push(now); spoken.set(bot.id, log);
  audit({ ev: 'desk-voice', botId: bot.id, bot: bot.name });
  agent.sendMessage(bot, text, { source: 'chat', promptExtra: '\n\n[The user SAID this aloud while sharing control of your desktop; they are watching your desktop live right now. Take it as a command for your desktop: carry it out there now, and keep your written answer to one short sentence.]' }).catch((e) => console.error('[live] desk voice', e.message));
  return { ok: true };
}

/** The owner pressed "Control my computer" in a bot's chat and confirmed. */
export function start(b, req) {
  if (b?.confirmed !== true) throw bad('not confirmed');
  const bot = getBot(String(b.botId || '')); if (!bot) throw bad('no such bot', 404);
  const here = list(req).agents.filter((x) => x.here);
  if (b.agentId && !agents.has(String(b.agentId))) throw bad(T('המחשב שנבחר כבר לא מחובר', 'The computer you chose is no longer connected'), 409); // never another computer in its place
  const a = agents.get(String(b.agentId || '')) || (here.length === 1 ? agents.get(here[0].id) : agents.size === 1 ? [...agents.values()][0] : null);
  if (!a) throw bad(T('כלי השליטה לא פועל במחשב הזה', 'The control tool is not running on this computer'), 409);
  if (a.session) { send(a, { t: 'stop' }); endSession(a, 'restarted'); }
  const s = a.session = { sid: uid(12), botId: bot.id, since: Date.now(), model: null, gen: 0, waiting: [], tasks: 0 };
  audit({ ev: 'start', sid: s.sid, botId: bot.id, bot: bot.name, computer: a.name, from: access.clientIp(req) || 'server', by: String(req?.headers?.['tailscale-user-login'] || '').replace(/[^\x20-\x7e]/g, '').slice(0, 120) || undefined });
  send(a, { t: 'start', sid: s.sid, bot: { id: bot.id, name: bot.name }, model: pickModel(''), models: models(), lang: state.settings.language === 'en' ? 'en' : 'he' });
  changed();
  return { ok: true, computer: a.name };
}
export function stop(b) {
  for (const a of agents.values()) if (a.session && (!b?.agentId || a.id === b.agentId) && (!b?.botId || a.session.botId === b.botId)) { send(a, { t: 'stop' }); endSession(a, 'stopped in the chat'); }
  return { ok: true };
}
