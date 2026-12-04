// Connectors the bots build themselves: a coded skill of kind "connector" — one small command-line program per service
// (mail, calendar, a site the user has an account on) with a fixed contract, so every bot can use it the same way:
//   <run> --help · every command takes --json and prints JSON · exit 0 ok, 3 sign-in needed, 4 the site/API changed,
//   anything else = error · `auth status` (0/3) and `selftest` (read-only) always exist · optional `auth login` starts
//   the sign-in in the bot's own browser and returns at once.
// Its manifest (connector.json next to the code; checked by skills.mjs checkManifest) names the service, its domains,
// how it signs in, and every command with mode "read" or "write". The code is kept once on the server and shared by
// all bots like any coded skill; sessions and tokens live only on each bot's own computer ($WITBOX_STATE_DIR, its
// Chrome profile), so having a connector installed grants nothing: each bot signs in for itself.
// Access is the same model as the connectors of the Claude account: per bot none / read / write (+ ask before write),
// under the key own_<service> in bot.connPerms (see agent.mjs connPerm / connectorGate).
import fs from 'node:fs';
import path from 'node:path';
import { state, save, emit, getBot, ROOT, DATA, SKILLS_DIR } from './store.mjs';
import * as skills from './skills.mjs';
import * as vm from './pc.mjs';
import { guard } from './safe.mjs';
import { writeAtomic } from './persist.mjs';
import { notify } from './devices.mjs';

export const keyOf = (service) => 'own_' + service;
export const list = () => skills.listSkills().filter((k) => k.connector).map((k) => ({ name: k.name, description: k.description, ...k.connector, by: k.by, updated: k.updated, runs: k.runs, fails: k.fails, lastRun: k.lastRun, health: (Object.hasOwn(state.connHealth || {}, k.name) && state.connHealth[k.name]) || {} }));
export const find = (name) => { const slug = skills.findSkill(name); const want = String(name || '').toLowerCase().trim(); return list().find((c) => c.name === slug) || list().find((c) => c.service === want) || null; };
export const byKey = (key) => list().find((c) => keyOf(c.service) === key) || null;

/** Which declared command do these arguments call? → { cmd: {name, mode, summary}, rest } | null. */
export function command(conn, args) {
  const a = (args || []).filter((x) => x !== '--json');
  if (a[0] === '--help' || a[0] === 'help') return { cmd: { name: '--help', mode: 'read', summary: '' }, rest: [] };
  const all = [...conn.commands, { name: 'auth status', mode: 'read', summary: '' }, { name: 'selftest', mode: 'read', summary: '' }];
  for (const n of [2, 1]) { const c = a.length >= n && all.find((x) => x.name === a.slice(0, n).join(' ')); if (c) return { cmd: c, rest: a.slice(n) }; }
  return null;
}

// ---- health: per connector and bot — ok | signin | changed | error ---------------------------------------------------
function setHealth(slug, bot, s, msg = '') {
  const h = ((state.connHealth ||= {})[slug] ||= {}), cur = h[bot.id] || {};
  const was = cur.s;
  h[bot.id] = { s, t: Date.now(), msg: String(msg || '').replace(/\s+/g, ' ').slice(0, 200), told: s === 'changed' ? cur.told || false : false, test: cur.test || null };
  save(); if (was !== s) emit('connectors', { name: slug });
  return h[bot.id];
}
const statusOf = (code) => (code === 0 ? 'ok' : code === 3 ? 'signin' : code === 4 ? 'changed' : 'error');
const said = (r) => { let m = ''; try { m = JSON.parse(r.stdout.trim().split('\n').pop()).message || ''; } catch {} return m || (r.stderr || r.stdout || '').trim().slice(-200); };

/** Run one command of a connector on the bot's own computer (no permission check here: callers gate). → { code, stdout, stderr, status }. */
export async function run(bot, conn, args, { input = '', timeout = 120, count = true } = {}) {
  const a = [...args]; if (!a.includes('--json')) a.push('--json');
  const r = await skills.runSkill(bot, conn.name, { args: a, input, timeout, count });
  const status = statusOf(r.code);
  if (r.code !== 213 && r.code !== 214) setHealth(conn.name, bot, status, status === 'ok' ? '' : said(r));
  return { ...r, status };
}

/** The checks a connector must pass on the saving bot's computer before it is accepted. → null | the reason it is refused. */
export async function verify(bot, slug) {
  const conn = find(slug); if (!conn) return 'not a connector';
  const tail = (r) => (r.stderr || r.stdout || '').trim().slice(-600);
  const help = await skills.runSkill(bot, slug, { args: ['--help'], timeout: 60, count: false });
  if (help.code !== 0 || !help.stdout.trim()) return `"--help" must print the usage and exit 0 (exit ${help.code}).\n${tail(help)}`;
  const isJson = (t) => { try { JSON.parse(t); return true; } catch { return false; } };
  const st = await run(bot, conn, ['auth', 'status'], { timeout: 90, count: false });
  if (st.code !== 0 && st.code !== 3) return `"auth status" must exit 0 (signed in) or 3 (sign-in needed); it exited ${st.code}.\n${tail(st)}`;
  if (st.stdout.trim() && !isJson(st.stdout)) return '"auth status --json" must print JSON only';
  if (st.code === 3) return `this bot is not signed in to ${conn.title} yet ("auth status" exits 3), so the selftest cannot pass. Sign in first — mcp__bot__request_takeover with url — and save again.`;
  const t = await selftest(bot, conn);
  if (t.code !== 0) return `"selftest" failed (exit ${t.code}${t.code === 4 ? ': the site/API is not what the code expects' : ''}).\n${tail(t)}`;
  if (!t.stdout.trim() || !isJson(t.stdout)) return '"selftest --json" must print JSON only';
  return null;
}

/** The read-only self check, for one bot. Flags "the site changed" and tells the user once. */
export async function selftest(bot, conn) {
  const r = await run(bot, conn, ['selftest'], { timeout: 180, count: false });
  const h = state.connHealth?.[conn.name]?.[bot.id] || setHealth(conn.name, bot, 'error', 'the connector could not be installed on this computer');
  h.test = { t: Date.now(), s: r.status };
  if (r.status === 'changed' && !h.told) {
    h.told = true;
    const en = state.settings.language === 'en';
    notify({ botId: bot.id, botName: bot.name, title: en ? `The ${conn.title} connector stopped working` : `הקונקטור של ${conn.title} הפסיק לעבוד`, body: en ? 'The site or its API changed. Ask the bot to repair the connector.' : 'האתר או ה-API שלו השתנו. אפשר לבקש מהבוט לתקן את הקונקטור.', priority: 'normal' });
  }
  save(); emit('connectors', { name: conn.name });
  return r;
}

// Once a day, for every connector and every bot that has used it (and whose computer is on — a check never turns a
// computer on). Not started on an instance that runs nothing by itself (WITBOX_NO_SCHEDULER).
let busy = false;
export async function daily() {
  if (busy) return; busy = true;
  try {
    for (const conn of list()) for (const [botId, h] of Object.entries(conn.health)) {
      const bot = getBot(botId); if (!bot) { delete state.connHealth[conn.name][botId]; continue; }
      if (Date.now() - (h.test?.t || 0) < 23 * 3600e3) continue;
      if (!bot.pcUser || !(await vm.pcOn(bot).catch(() => false))) continue;
      await selftest(bot, conn).catch((e) => console.error('connector selftest', conn.name, bot.name, e.message));
    }
  } finally { busy = false; }
}
export function startDaily() { const d = guard('connectors daily self-test', daily); setTimeout(d, 10 * 60000); setInterval(d, 3600e3); }

export function remove(name) {
  const c = find(name); if (!c) return false;
  fs.rmSync(path.join(SKILLS_DIR, c.name + '.md'), { force: true });
  skills.forgetSkill(c.name);
  emit('skills', {}); emit('brain', {}); emit('connectors', { name: c.name });
  return true;
}

// ---- connectors that ship with WitBox (connectors/<name>/: connector.json, SKILL.md, the code) -----------------------
// Installing one only places its code among the skills; nothing runs until a bot uses it, and the first use asks that
// bot's owner to sign in.
const SHIPPED = path.join(ROOT, 'connectors');
export function shipped() {
  let dirs = []; try { dirs = fs.readdirSync(SHIPPED, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch {}
  return dirs.map((d) => { try { const m = skills.checkManifest(JSON.parse(fs.readFileSync(path.join(SHIPPED, d, 'connector.json'), 'utf8'))); return { id: d, ...m, installed: !!list().find((c) => c.service === m.service) }; } catch { return null; } }).filter(Boolean);
}
export function install(id) {
  const s = shipped().find((x) => x.id === id); if (!s) throw new Error('no such connector');
  if (s.installed) return find(s.service);
  const src = path.join(SHIPPED, id), raw = JSON.parse(fs.readFileSync(path.join(src, 'connector.json'), 'utf8'));
  const slug = skills.slugOf(raw.skill || s.title), dst = path.join(skills.CODE_DIR, slug);
  if (skills.findSkill(slug)) throw new Error(`a skill named "${slug}" already exists`);
  fs.rmSync(dst, { recursive: true, force: true }); fs.mkdirSync(dst, { recursive: true });
  for (const f of fs.readdirSync(src, { withFileTypes: true })) if (f.isFile() && f.name !== 'SKILL.md' && !f.name.startsWith('fake-') && !f.name.startsWith('.')) fs.copyFileSync(path.join(src, f.name), path.join(dst, f.name));
  (state.skillMeta ||= {})[slug] = { run: String(raw.run || ''), setup: String(raw.setup || ''), by: null, updated: Date.now(), connector: s && skills.checkManifest(raw), shipped: id };
  let body = ''; try { body = fs.readFileSync(path.join(src, 'SKILL.md'), 'utf8'); } catch {}
  fs.mkdirSync(SKILLS_DIR, { recursive: true });
  writeAtomic(path.join(SKILLS_DIR, slug + '.md'), `---\nname: ${slug}\ndescription: ${String(raw.description || s.title + ' connector').replace(/[\r\n]+/g, ' ')}\norigin: WitBox\nupdated: ${new Date().toISOString().slice(0, 10)}\nuses: 0\ntags: [skill, coded, connector]\n---\n\n> Connector for ${s.title}: run a command with the skill_run tool, args [command, …]. Commands: ${s.commands.map((c) => c.name + (c.mode === 'write' ? '*' : '')).join(', ')} (* = writes)\n\n${body}\n`, { mode: 0o666 });
  save(); emit('skills', {}); emit('brain', {}); emit('connectors', { name: slug });
  return find(slug);
}
