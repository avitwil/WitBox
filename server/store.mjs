// WitBox persistent state: one JSON file + per-bot message logs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { cleanMessage } from './blocks.mjs';
import * as persist from './persist.mjs';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const VERSION = (() => { try { return fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim() || 'dev'; } catch { return 'dev'; } })();
export const DATA = process.env.WITBOX_DATA ? path.resolve(process.env.WITBOX_DATA) : path.join(ROOT, 'data');
fs.mkdirSync(DATA, { recursive: true });
// one server per data folder: the server takes the folder first (lock.mjs, imported before this module by index.mjs)
// Install-time settings (data/config.env, KEY=VALUE lines written by the installer): VM size, language, …
export const CONFIG = (() => { const c = {}; try { for (const l of fs.readFileSync(path.join(DATA, 'config.env'), 'utf8').split('\n')) { const m = /^\s*([A-Z0-9_]+)=(.*)$/.exec(l); if (m) c[m[1]] = m[2].trim().replace(/^["']|["']$/g, ''); } } catch {} return c; })();
export const BOTS_DIR = path.join(DATA, 'bots');
export const SHARED_DIR = path.join(DATA, 'brain'); // the shared second brain: an Obsidian-compatible vault
export const BRAIN = SHARED_DIR;
export const SKILLS_DIR = path.join(SHARED_DIR, 'Skills');
const STATE_FILE = path.join(DATA, 'state.json');

export const bus = new EventEmitter();
bus.setMaxListeners(200);
export const emit = (type, data = {}) => bus.emit('event', { type, ...data });
export const uid = (n = 10) => crypto.randomBytes(n).toString('base64url').slice(0, n);
// A name a client sent that becomes a key of a plain object: never one of the names every object inherits (obj["__proto__"]
// is Object.prototype itself — writing through it changes every object of the process).
export const plainKey = (k) => typeof k === 'string' && k !== '' && k !== '__proto__' && k !== 'constructor' && k !== 'prototype';

// The models of the Claude sign-in. BASE_MODELS are the ones every install starts with; the owner's "update the model
// list" (claudemodels.mjs) adds what the account offers beyond them, kept in state.claudeModels. MODELS is the list the
// whole server works from (the base models and every added model that is switched on): one array for the life of the
// process, refilled in place by applyClaudeModels(), so a module that imported it always sees the current list.
const D = (s) => Date.parse(s);
export const BASE_MODELS = Object.freeze([
  { id: 'claude-haiku-5-5', name: 'Haiku 5.5', tier: 1, note: 'מהיר וזול', noteEn: 'fast and cheap', created: D('2026-10-07') },
  { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', tier: 2, note: 'מאוזן', noteEn: 'balanced', created: D('2026-09-28') },
  { id: 'claude-opus-5-5', name: 'Opus 5.5', tier: 3, note: 'חזק', noteEn: 'strong', created: D('2026-09-21') },
  { id: 'claude-fable-5-2', name: 'Fable 5.2', tier: 4, note: 'הכי חזק, יקר', noteEn: 'strongest, costly', created: D('2026-11-09') },
].map(Object.freeze));
export const MODELS = BASE_MODELS.map((m) => ({ ...m }));
/** What a Claude model's family says about it: its level (1 small … 4 strongest) and the short note shown next to its name. */
const FAMILY = { haiku: { tier: 1, note: 'מהיר וזול', noteEn: 'fast and cheap' }, sonnet: { tier: 2, note: 'מאוזן', noteEn: 'balanced' }, opus: { tier: 3, note: 'חזק', noteEn: 'strong' }, fable: { tier: 4, note: 'חזק מאוד, יקר', noteEn: 'very strong, costly' } };
export function claudeFamily(id, line = '') {
  const f = Object.hasOwn(FAMILY, line) ? line : /^claude-(haiku|sonnet|opus|fable)\b/.exec(id || '')?.[1];
  return f ? FAMILY[f] : { tier: 2, note: '', noteEn: '' };
}
export const CLAUDE_ID = /^claude-[a-z0-9][a-z0-9.-]{0,78}$/;
/** Refill MODELS from the base models and the added ones that are switched on, lightest first, older before newer. */
export function applyClaudeModels() {
  const extra = (state.claudeModels?.list || []).filter((m) => m.on && !BASE_MODELS.some((b) => b.id === m.id)).map((m) => ({ id: m.id, name: m.name, tier: m.tier, note: claudeFamily(m.id, m.line).note, noteEn: claudeFamily(m.id, m.line).noteEn, created: m.created || 0 }));
  MODELS.splice(0, MODELS.length, ...[...BASE_MODELS.map((m) => ({ ...m })), ...extra].sort((a, b) => a.tier - b.tier || a.created - b.created));
  return MODELS;
}
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const defaults = () => ({
  bots: [],
  routines: [],
  devices: {},
  inbox: [],
  dashboard: { widgets: [], suggestions: [] },
  settings: {
    autoModels: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'],
    autoAll: true,                              // automatic choice looks at every connected account's models (engine/aux.mjs autoPool)
    modelSkills: {},                            // the owner's own ratings of a model: { [modelId]: { level?, code?, design?, … } } (model-skills.mjs)
    localModels: [],            // {id, name, baseUrl, model, apiKey}
    allowedLogins: [],          // tailnet identities allowed in; empty = the owner of this tailnet node is detected at start-up
    language: CONFIG.WITBOX_LANG === 'en' ? 'en' : 'he',
    userName: CONFIG.WITBOX_USER_NAME || '',
    voiceLang: CONFIG.WITBOX_LANG === 'en' ? 'en-US' : 'he-IL',
  },
});

fs.mkdirSync(BOTS_DIR, { recursive: true });
for (const d of ['User', 'People', 'Projects', 'Knowledge', 'Journal', 'Skills', 'Bots', '.obsidian']) fs.mkdirSync(path.join(BRAIN, d), { recursive: true });
const seed = (rel, txt) => { const f = path.join(BRAIN, rel); if (!fs.existsSync(f)) fs.writeFileSync(f, txt); };
seed('Home.md', '# 🧠 WitBox Brain\n\nThe shared second brain of all bots. Open this folder as a vault in Obsidian.\n\n- [[User/Profile]] — who the user is\n- [[User/Preferences]] — how the user likes things done\n- [[People/People]] — people and contacts\n- [[Projects/Projects]] — ongoing projects\n- [[Knowledge/Knowledge]] — facts, how-tos, references\n- [[Skills/Skills]] — procedures the bots learned\n- Journal/ — daily log of what the bots did\n');
seed('User/Profile.md', '---\ntags: [user]\n---\n# User profile\n\n');
seed('User/Preferences.md', '---\ntags: [user, preferences]\n---\n# Preferences\n\nHow the user likes things done. Bots add to this automatically as they learn.\n\n');
seed('People/People.md', '# People\n\nOne note per person in this folder; link them here.\n\n');
seed('Projects/Projects.md', '# Projects\n\n');
seed('Knowledge/Knowledge.md', '# Knowledge\n\n');
seed('Skills/Skills.md', '# Skills\n\nProcedures the bots learned (taught by the user or self-learned from repetition).\n\n');
export const botSlug = (bot) => (bot.name || 'bot').replace(/[\\/:*?"<>|#^\[\]]/g, ' ').trim().slice(0, 40) + ' (' + bot.id.slice(0, 4) + ')';
export function memFile(bot) { const d = path.join(BRAIN, 'Bots', botSlug(bot)); fs.mkdirSync(d, { recursive: true }); const f = path.join(d, 'Memory.md'); if (!fs.existsSync(f)) fs.writeFileSync(f, `# ${bot.name} — memory\n\n`); return f; }
export const tz = () => { const z = state.settings.timezone; const sys = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; if (!z || z === 'auto') return sys; try { new Intl.DateTimeFormat('en', { timeZone: z }); return z; } catch { return sys; } };
/** The calendar day (YYYY-MM-DD) and the moment (YYYY-MM-DD HH:MM) of a time stamp, in the owner's time zone — never the server's own zone or UTC. */
export const dayOf = (ts = Date.now()) => new Date(ts).toLocaleDateString('sv-SE', { timeZone: tz() });
export const momentOf = (ts = Date.now()) => new Date(ts).toLocaleString('sv-SE', { timeZone: tz() }).slice(0, 16);
/** When something at the source happened (a mail's date, a message's time), as given by a bot: ISO 8601, or epoch seconds or milliseconds. → ms, or null when it is not a time. A time with no zone is read as the owner's local time. */
export function sourceTime(v) {
  if (v == null || v === '') return null;
  let ms = null; const s = String(v).trim();
  if (/^\d{9,11}$/.test(s)) ms = Number(s) * 1000; else if (/^\d{12,14}$/.test(s)) ms = Number(s);
  else {
    const zoned = /(z|[+-]\d{2}:?\d{2})$/i.test(s), t = Date.parse(s);
    if (Number.isFinite(t)) {
      if (zoned || !/\d{1,2}:\d{2}/.test(s)) ms = t;
      else { // no zone in the text: these are the digits of the owner's clock. Find the moment whose local reading is those digits.
        const asUtc = Date.parse(s.replace(' ', 'T').replace(/$/, 'Z')); if (!Number.isFinite(asUtc)) return null;
        const off = (at) => Date.parse(new Date(at).toLocaleString('sv-SE', { timeZone: tz() }).replace(' ', 'T') + 'Z') - at;
        ms = asUtc - off(asUtc - off(asUtc));
      }
    }
  }
  return ms != null && ms > 0 && ms < Date.now() + 366 * 864e5 ? ms : null;
}
export function journal(line) { const d = new Date().toLocaleDateString('sv-SE', { timeZone: tz() }); const f = path.join(BRAIN, 'Journal', d + '.md'); if (!fs.existsSync(f)) fs.writeFileSync(f, `# ${d}\n\n`); fs.appendFileSync(f, line + '\n'); }

// The whole file must be an object, and its collections of the right kind: a state.json whose "bots" is not a list is
// damaged, and is never "repaired" into an empty team (that would be written back over the owner's bots).
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
export function validState(s) {
  if (!isObj(s)) return 'the top level is not an object';
  for (const k of ['bots', 'routines', 'inbox']) if (s[k] != null && !Array.isArray(s[k])) return k + ' is not a list';
  for (const k of ['devices', 'dashboard', 'settings']) if (s[k] != null && !isObj(s[k])) return k + ' is not an object';
  return true;
}
export const STATE_PATH = STATE_FILE;
export let state = defaults();
const loaded = persist.loadFile(STATE_FILE, { id: 'state', validate: validState });
if (loaded.value) { const s = loaded.value; state = { ...defaults(), ...s, settings: { ...defaults().settings, ...(s.settings || {}) } }; }
persist.guard(STATE_FILE);
/** state.json could not be read and nothing was loaded: the server runs on defaults and writes nothing (persist.mjs). */
export const inRecovery = () => persist.isFrozen('state');
// Whatever the file held, the rest of the server gets the shapes it expects: a damaged entry is repaired or dropped
// with a line in the log, instead of an exception on every request (or at every start).
function sanitizeState() {
  const d = defaults(), obj = (v) => v && typeof v === 'object' && !Array.isArray(v), fixed = [];
  for (const k of ['bots', 'routines', 'inbox']) if (!Array.isArray(state[k])) { state[k] = []; fixed.push(k); }
  for (const k of ['devices', 'dashboard', 'settings']) if (!obj(state[k])) { state[k] = d[k]; fixed.push(k); }
  if (!Array.isArray(state.dashboard.widgets)) state.dashboard.widgets = []; if (!Array.isArray(state.dashboard.suggestions)) state.dashboard.suggestions = [];
  const s = state.settings;
  for (const k of ['autoModels', 'localModels', 'allowedLogins']) if (!Array.isArray(s[k])) { s[k] = d.settings[k]; fixed.push('settings.' + k); }
  for (const k of ['askRules', 'allowRules', 'groups']) if (s[k] != null && !Array.isArray(s[k])) { delete s[k]; fixed.push('settings.' + k); }
  for (const k of ['language', 'userName', 'voiceLang']) if (typeof s[k] !== 'string') { s[k] = d.settings[k]; fixed.push('settings.' + k); }
  s.autoModels = s.autoModels.filter((x) => typeof x === 'string'); s.allowedLogins = s.allowedLogins.filter((x) => typeof x === 'string'); s.localModels = s.localModels.filter(obj);
  if (s.timezone != null && typeof s.timezone !== 'string') delete s.timezone;
  const ids = new Set(), str = (v, def, max) => (typeof v === 'string' ? v.slice(0, max) : def);
  state.bots = state.bots.filter((b) => { if (!obj(b) || typeof b.id !== 'string' || !/^[\w-]{1,40}$/.test(b.id) || ids.has(b.id)) { fixed.push('a bot without a usable id (dropped)'); return false; } ids.add(b.id); return true; });
  for (const b of state.bots) {
    const before = JSON.stringify([b.name, b.model, b.interests, b.allowTools]);
    b.name = str(b.name, '', 60).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim() || 'Bot'; b.model = str(b.model, '', 200);
    for (const k of ['title', 'description', 'instructions', 'tasks', 'rules', 'emoji']) b[k] = str(b[k], '', 20000);
    b.interests = Array.isArray(b.interests) ? b.interests.filter((x) => typeof x === 'string') : [];
    b.allowTools = Array.isArray(b.allowTools) ? b.allowTools.filter((x) => typeof x === 'string') : [];
    if (!['auto', 'manual'].includes(b.modelMode)) b.modelMode = 'auto'; if (!['auto', 'manual'].includes(b.effortMode)) b.effortMode = 'auto'; if (!EFFORTS.includes(b.effort)) b.effort = 'medium';
    if (b.fallbackModel != null && typeof b.fallbackModel !== 'string') delete b.fallbackModel;
    if (b.connectors != null && !Array.isArray(b.connectors)) b.connectors = null;
    for (const k of ['perms', 'connPerms', 'devicePerms', 'connDefault']) if (b[k] != null && !obj(b[k])) delete b[k];
    if (JSON.stringify([b.name, b.model, b.interests, b.allowTools]) !== before) fixed.push('bot ' + b.id);
  }
  if (s.mainBotId != null && !ids.has(s.mainBotId)) s.mainBotId = state.bots[0]?.id || null;
  if (fixed.length) {
    const what = [...new Set(fixed)].slice(0, 20).join(', '), copy = persist.copyAside(STATE_FILE, 'before-repair');
    console.error('[start-up] state.json had invalid entries that were repaired: ' + what + (copy ? ' (the file as it was is kept as ' + copy + ')' : ''));
    persist.addIssue({ id: 'state-repaired', file: 'state.json', kind: 'repaired', detail: what, copy });
  }
  return fixed.length;
}
const repaired = sanitizeState();
// the added Claude models: only well-formed entries survive a damaged file, and the base models are never among them
{ const c = state.claudeModels, obj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (c != null && (!obj(c) || !Array.isArray(c.list))) delete state.claudeModels;
  else if (c) c.list = c.list.filter((m) => obj(m) && typeof m.id === 'string' && CLAUDE_ID.test(m.id) && typeof m.name === 'string' && m.name && [1, 2, 3, 4].includes(m.tier)).slice(0, 200).map((m) => ({ ...m, name: m.name.slice(0, 80), on: m.on === true }));
  applyClaudeModels(); }
// 1.3: bots work only on their own computer (no host shell), connector access is per connector.
for (const b of state.bots) {
  const p = (b.perms ||= {});
  if (!b.connDefault) b.connDefault = { level: p.connectorWrite === 'never' ? 'read' : 'write', ask: p.connectorWrite !== 'always' };
  b.connPerms ||= {}; b.devicePerms ||= {};
  b.perms = { devices: p.devices || 'ask', vault: p.vault || 'ask' };
}
fs.mkdirSync(path.join(DATA, 'pcshare'), { recursive: true });
let saveTimer = null;
let saidFrozen = false;
const writeState = () => {
  if (persist.isFrozen('state')) { if (!saidFrozen) { saidFrozen = true; console.error('state.json is in recovery: changes are kept in memory only until the owner chooses what to do'); } return; }
  if (persist.isClosed()) return; // this server has handed the data folder over: nothing more is written
  persist.saveFile(STATE_FILE, JSON.stringify(state, null, 1), { id: 'state' });
};
export function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; try { writeState(); } catch (e) { console.error('state.json could not be written:', e.message); } }, 150);
}
/** Write now (the server is about to exit). */
export function saveNow() { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } try { writeState(); } catch (e) { console.error('state.json could not be written:', e.message); } }

export const botDir = (id) => path.join(BOTS_DIR, id);
// Per-bot folder that is shared with that bot's own user on the shared computer (and only with it):
//   user-files/  what the user uploaded in chat      (workspace: ./uploads)
//   projects/    code and other work the bot builds  (workspace: ./projects)
//   sessions/    the bot's Claude Code session logs  (read-only on the bot's computer)
export const SHARE_DIR = path.join(DATA, 'pcshare');
export const shareDir = (id) => path.join(SHARE_DIR, id);
export function ensureBotDirs(id) {
  for (const d of ['', 'artifacts', 'files', 'teach']) fs.mkdirSync(path.join(botDir(id), d), { recursive: true });
  for (const d of ['user-files', 'projects', 'sessions']) fs.mkdirSync(path.join(shareDir(id), d), { recursive: true });
  for (const [name, target] of [['uploads', 'user-files'], ['projects', 'projects']]) {
    const link = path.join(botDir(id), name), dest = path.join(shareDir(id), target);
    let st = null; try { st = fs.lstatSync(link); } catch {}
    // a link that points somewhere else — the data folder was copied or moved — is made again (F14)
    if (st?.isSymbolicLink()) { let to = ''; try { to = fs.readlinkSync(link); } catch {} if (to === dest) continue; fs.unlinkSync(link); st = null; }
    if (st?.isDirectory()) { // pre-1.4 workspace folder: move what is in it into the shared folder
      for (const e of fs.readdirSync(link)) { const to = path.join(dest, e); if (!fs.existsSync(to)) fs.renameSync(path.join(link, e), to); }
      fs.rmSync(link, { recursive: true, force: true });
    }
    fs.symlinkSync(dest, link);
  }
}
// Resolve a path the way the kernel will (following symlinks) — the shared folder is writable from the bot's
// computer, so a link planted there must never lead a host-side tool to another file on the server.
export function realOf(p) {
  let cur = path.resolve(p); const tail = [];
  for (;;) { try { return path.join(fs.realpathSync(cur), ...tail.reverse()); } catch { tail.push(path.basename(cur)); const up = path.dirname(cur); if (up === cur) return path.resolve(p); cur = up; } }
}
const under = (r, base) => r === base || r.startsWith(base + path.sep);
// A file of this bot's workspace (its private folder or its shared folder), by real path.
export function botFile(id, rel) {
  const r = realOf(path.resolve(botDir(id), String(rel || '')));
  if (!under(r, realOf(botDir(id))) && !under(r, realOf(shareDir(id)))) throw new Error('path outside workspace');
  return r;
}
export const getBot = (id) => state.bots.find((b) => b.id === id);
/** Called before a bot's name changes: the name it had is kept (newest first, a few), so a teammate that still knows it by that name reaches it. */
export function noteRename(bot, newName) {
  const old = String(bot.name || '').trim(), next = String(newName ?? '').trim();
  if (!old || !next || old.toLowerCase() === next.toLowerCase()) return;
  bot.pastNames = [old, ...(Array.isArray(bot.pastNames) ? bot.pastNames : []).filter((n) => typeof n === 'string' && n.toLowerCase() !== old.toLowerCase() && n.toLowerCase() !== next.toLowerCase())].slice(0, 8);
}
/**
 * The bot a name means, among `bots`: its name now (exactly), a name it had before (exactly), then a part of a name
 * now, then a part of a name it had. A name another bot carries NOW always means that bot: its exact match comes
 * first. → { bot, past: the old name that matched | null } | null.
 */
export function botByName(bots, name) {
  const q = String(name || '').trim().toLowerCase(); if (!q) return null;
  const past = (b) => (Array.isArray(b.pastNames) ? b.pastNames : []).filter((n) => typeof n === 'string');
  let b = bots.find((x) => x.name.toLowerCase() === q); if (b) return { bot: b, past: null };
  b = bots.find((x) => past(x).some((n) => n.toLowerCase() === q)); if (b) return { bot: b, past: past(b).find((n) => n.toLowerCase() === q) };
  b = bots.find((x) => x.name.toLowerCase().includes(q)); if (b) return { bot: b, past: null };
  b = bots.find((x) => past(x).some((n) => n.toLowerCase().includes(q))); if (b) return { bot: b, past: past(b).find((n) => n.toLowerCase().includes(q)) };
  return null;
}

// hooks.defaultModel(): the model of a bot that is created without one (set by index.mjs, which knows the models).
export const hooks = { defaultModel: null };
const COLORS = ['#D97757', '#6C8EEF', '#57B894', '#C792EA', '#E5B454', '#EF6C8E', '#4FB8C9', '#A0A56B'];
export function createBot(input = {}) {
  const id = uid(8);
  const n = state.bots.length;
  const bot = {
    id,
    name: input.name || 'בוט חדש',
    title: input.title || '',
    description: input.description || '',
    instructions: input.instructions || '',
    interests: input.interests || [],
    tasks: input.tasks || '',
    emoji: input.emoji || '',
    shape: input.shape || null,
    color: input.color || COLORS[n % COLORS.length],
    modelMode: input.modelMode || 'auto',     // auto | manual
    model: input.model || hooks.defaultModel?.() || 'claude-sonnet-5-5', // without a choice: where the team already runs (index.mjs sets the rule)
    effortMode: input.effortMode || 'auto',   // auto | manual
    effort: input.effort || 'medium',
    proactive: !!input.proactive,
    connPerms: input.connPerms || {},         // connector key -> { level: none|read|write, ask: bool }
    connDefault: { level: 'write', ask: true }, // connectors without their own entry
    devicePerms: {},                          // device id -> always|ask|never (falls back to perms.devices)
    perms: { devices: ['always', 'ask', 'never'].includes(input.perms?.devices) ? input.perms.devices : 'ask', vault: ['always', 'ask', 'never'].includes(input.perms?.vault) ? input.perms.vault : 'ask' },
    rules: input.rules || '',
    allowTools: [],
    pcUser: null, pcPass: null, pcSudo: false, display: null,
    sessionId: null,
    hidden: false,
    createdAt: Date.now(), lastActivity: Date.now(), unread: 0,
  };
  ensureBotDirs(id);
  state.bots.push(bot);
  save();
  emit('bots');
  return bot;
}

// What a client gets of a bot: nothing that works as a credential (the passwords of its computer user, the token of
// the chat sidebar on its desktop) and nothing only the server uses.
export function publicBot(b) {
  const { pcPass, winPass, deskToken, ...rest } = b;
  return rest;
}

// ---- messages -------------------------------------------------------------
const msgFile = (id) => path.join(botDir(id), 'messages.jsonl');
const cache = new Map(); // botId -> array
// Every line of a chat's file goes through appendLine. A line cut short (a full disk, a power cut) would swallow the
// next one — both lost at the next start: after a failed write, or when the file does not end with a line break, the
// next line starts afresh (a blank line is nothing to a reader). Synchronous, like every write of the file.
const ended = new Set();      // chats whose file end was checked in this run
const needBreak = new Set();  // chats whose next line must start on a line of its own
const lastByte = (f) => { let fd; try { fd = fs.openSync(f, 'r'); const n = fs.fstatSync(fd).size; if (!n) return null; const b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, n - 1); return b[0]; } catch { return null; } finally { if (fd != null) try { fs.closeSync(fd); } catch {} } };
function appendLine(botId, msg) {
  const f = msgFile(botId);
  if (!ended.has(botId)) { ended.add(botId); const b = lastByte(f); if (b != null && b !== 10) needBreak.add(botId); }
  const line = (needBreak.has(botId) ? '\n' : '') + JSON.stringify(msg) + '\n';
  try { fs.appendFileSync(f, line); } catch (e) { needBreak.add(botId); throw e; }
  needBreak.delete(botId);
}
export function messages(botId) {
  if (!cache.has(botId)) {
    // one line per record: a damaged line costs that line, never the chat. Where lines were skipped the chat shows a
    // marker (role "notice", meta.damaged = how many; the app words it in the owner's language).
    const f = msgFile(botId), { items, bad, badAt } = persist.readJsonl(f);
    const m = new Map(); let lastTs = 0;
    items.forEach((x0, i) => {
      if (bad && badAt[0] === i) { const at = badAt.filter((k) => k === i).length; badAt.splice(0, at); m.set('damaged-' + i, { id: 'damaged-' + i, role: 'notice', ts: lastTs || (typeof x0.ts === 'number' ? x0.ts : 0), status: 'done', blocks: [], meta: { damaged: at } }); }
      const x = cleanMessage(x0); if (!x) return; // repaired on read: odd shapes never reach the app (server/blocks.mjs)
      if (typeof x.id !== 'string' && typeof x.id !== 'number') x.id = 'line-' + i;
      if (typeof x.ts !== 'number' || !Number.isFinite(x.ts)) x.ts = lastTs; lastTs = x.ts;
      if (typeof x.role !== 'string') x.role = 'assistant';
      m.set(x.id, x); // collapse updates: last write of an id wins
    });
    if (badAt.length) m.set('damaged-end', { id: 'damaged-end', role: 'notice', ts: lastTs, status: 'done', blocks: [], meta: { damaged: badAt.length } });
    if (bad) { const c = persist.copyAside(f, 'damaged'); console.error(`chat of bot ${botId}: ${bad} damaged line(s) in messages.jsonl were skipped${c ? ' (the file as it was is kept as ' + c + ')' : ''}`); }
    cache.set(botId, [...m.values()]);
    // a file that ends in the middle of a line gets its line break now, so the next message starts on a line of its own
    if (!ended.has(botId)) { ended.add(botId); const b = lastByte(f); if (b != null && b !== 10) { try { fs.appendFileSync(f, '\n'); } catch { needBreak.add(botId); } } }
  }
  return cache.get(botId);
}
export function addMessage(botId, msg) {
  msg.id ||= uid(12);
  msg.ts ||= Date.now();
  messages(botId).push(msg);
  appendLine(botId, msg);
  emit('message', { botId, message: msg });
  return msg;
}
/** quiet: saved only, no event (agent.mjs's checkpoints of a streaming answer). */
export function updateMessage(botId, msg, { persist = false, quiet = false } = {}) {
  if (!quiet) emit('message', { botId, message: msg });
  if (persist) appendLine(botId, msg);
}
export function clearMessages(botId) {
  cache.set(botId, []);
  // the chat is emptied, but what was said stays findable by the bot's memory (history.jsonl is read by memory.mjs only)
  try { fs.appendFileSync(path.join(botDir(botId), 'history.jsonl'), fs.readFileSync(msgFile(botId), 'utf8').replace(/\n*$/, '\n')); } catch {}
  try { fs.unlinkSync(msgFile(botId)); } catch {}
  ended.add(botId); needBreak.delete(botId); // the next message opens a new file
  emit('cleared', { botId });
}

// safe path join inside a base dir
export function inside(base, rel) {
  const p = path.resolve(base, rel);
  if (p !== base && !p.startsWith(base + path.sep)) throw new Error('path outside workspace');
  return p;
}

for (const b of state.bots) { try { ensureBotDirs(b.id); } catch (e) { console.error('workspace folders', b.id, e.message); } }
if (repaired) save();
