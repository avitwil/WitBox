// Bug reports: the server notices its own failures, and the owner can turn one (or a problem described in plain words)
// into a report for the WitBox developers. The report becomes a PUBLIC issue, so:
//   · noticing costs nothing: an incident is only RECORDED (where, a cleaned summary, a signature, a count) — no model runs;
//   · a report is written by a model from cleaned evidence only (the server's own log around the incident, the internal
//     faults, the incident record, the environment) and, for a described problem, the owner's own words in the report's
//     conversation — never chat content, the Brain, a bot's files or anybody's name;
//   · a deterministic cleaner (clean below) runs over everything that leaves: the evidence before the model sees it, the
//     model's output, the conversation; what GET shows as `payload` is exactly what a send transmits, and nothing is sent
//     before the owner saw it.
// Data: data/bugreports/ (0700): incidents.json (the last 50) and one r-<id>.json per report (at most 100), all 0600.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { state, save, emit, bus, uid, DATA, ROOT, CONFIG, VERSION, MODELS, BRAIN, tz } from './store.mjs';
import * as safe from './safe.mjs';
import * as devices from './devices.mjs';
import { mask } from './engine/errors.mjs';
import { auxRun, tierOf, modelMeta } from './engine/aux.mjs';
import * as mskills from './model-skills.mjs';
import * as providers from './providers/store.mjs';
import { provider as catalogOf } from './providers/registry.mjs';
import * as claudeauth from './claudeauth.mjs';
import { writeAtomic, readJsonSafe } from './persist.mjs';
import { resolvePublic } from './safefetch.mjs';
import { logFile } from './update.mjs';
import { BACKEND } from './pc.mjs';
import * as netw from './net.mjs';
import { bad } from './validate.mjs';

export const DIR = path.join(DATA, 'bugreports');
const INC_FILE = path.join(DIR, 'incidents.json'), WORK = path.join(DIR, 'work');
const MAX_INC = 50, MAX_REPORTS = 100, MAX_QUESTIONS = 4, DAY = 864e5, STARTED = Date.now() - process.uptime() * 1000;
const relayUrl = () => process.env.WITBOX_REPORT_URL || 'https://witbox.avitwil.io/api/report';
const en = () => state.settings.language === 'en';

// ================================================================================================================
// The cleaner. Deterministic, idempotent (clean(clean(x)) === clean(x)), and conservative: when in doubt a value goes.
// ================================================================================================================
// public vendor hosts a URL may keep (with their subdomains): where a provider error points is part of the bug
const VENDOR_HOSTS = ['openai.com', 'anthropic.com', 'claude.ai', 'github.com', 'githubusercontent.com', 'x.ai', 'googleapis.com', 'google.com', 'openrouter.ai', 'mistral.ai', 'groq.com', 'deepseek.com', 'together.xyz', 'fireworks.ai', 'moonshot.ai', 'z.ai', 'models.dev', 'npmjs.org', 'nodejs.org', 'lmarena.ai', 'huggingface.co'];
const vendorHost = (h) => { h = String(h).toLowerCase().replace(/\.$/, ''); return VENDOR_HOSTS.some((v) => h === v || h.endsWith('.' + v)); };
// a dotted word is a host name when it ends in one of these (a file name like index.mjs or a member like e.message is not)
const TLDS = new Set('com net org io ai dev app co me il uk de fr nl eu us ca au info biz xyz cloud site online tech local lan home internal arpa localdomain corp intranet edu gov tv gg ly to cc ru cn jp in br ch se no fi es it pl be at nz za kr tw hk sg ie pt dk cz gr hu ro tr ua mx ar cl vn th id my ph host network services space website page link live store shop'.split(' '));
// names that are WitBox's own defaults or a distribution's stock host name: they say nothing about the owner
const GENERIC = new Set(['bot', 'bots', 'assistant', 'main', 'helper', 'witbox', 'claude', 'admin', 'user', 'root', 'localhost', 'ubuntu', 'debian', 'kali', 'raspberrypi', 'fedora', 'arch', 'server', 'default', 'new bot', 'בוט', 'בוט חדש', 'עוזר']);
// words a quoted string in a log line may consist of and still be kept (an error's own vocabulary)
const KNOWN = new Set(('error errors message type code status param details detail invalid request requests api rate limit limits exceeded quota insufficient '
  + 'not found unknown model models server internal overloaded unavailable timeout timed out failed failure fail bad gateway service unauthorized forbidden '
  + 'authentication permission denied access key token expired missing required too large long many context length window maximum tokens input output '
  + 'content length null undefined true false none empty stop end turn tool tools tool_use function call calls json parse unexpected syntax at of the a an '
  + 'is was be to in on for with no and or by from https http get post put patch delete head options ok done running stopped cancelled pending connection '
  + 'reset refused closed aborted abort socket hang up network dns lookup fetch read write open file directory such exist exists already busy locked again '
  + 'try later retry capacity credit balance billing payment please run login logout signed sign chat completions responses messages stream text image '
  + 'object string number array boolean value values field fields schema format utf8 utf-8 gzip br deflate encoding header headers body response').split(' '));
const RX_ESC = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const ascii = (s) => /^[\x00-\x7f]*$/.test(s);
function nameRx(name) {
  const e = RX_ESC(name.trim()).replace(/\s+/g, '\\s+');
  // a Latin-script name only as a whole word (and never inside a placeholder); other scripts anywhere (Hebrew joins prefixes to a name)
  return ascii(name) ? new RegExp(`(?<![<\\p{L}\\p{N}_])${e}(?![>\\p{L}\\p{N}_])`, 'giu') : new RegExp(e, 'gu');
}

/** What the cleaner must recognise right now: the server's own names, read from its state (plus `extra`, for tests). */
export function context(extra = {}) {
  const L = (xs) => (xs || []).filter((x) => typeof x === 'string' && x.trim());
  const ctx = { bots: [], users: [], hosts: [], ids: [], names: [], values: [], homes: [], roots: [], ...extra };
  if (extra.fromState === false) return ctx;
  try {
    ctx.bots.push(...state.bots.map((b) => ({ id: b.id, name: b.name })));
    ctx.users.push(...L([os.userInfo().username, state.settings.userName, ...state.bots.map((b) => b.pcUser)]), ...L(state.settings.allowedLogins).flatMap((l) => [l, l.split('@')[0]]));
    ctx.hosts.push(...L([os.hostname(), os.hostname().split('.')[0]]));
    try { const n = netw.status(); ctx.hosts.push(...L([n.hostname, n.dnsName])); } catch {}
    for (const d of Object.values(state.devices || {})) { ctx.ids.push(['<device>', d.id]); ctx.names.push(['<device>', d.name]); }
    for (const r of state.routines || []) { ctx.ids.push(['<routine>', r.id]); ctx.names.push(['<routine>', r.name]); }
    for (const c of providers.connections()) {
      ctx.ids.push(['<connection>', c.id]);
      if (c.label && c.label.toLowerCase() !== String(catalogOf(c.provider)?.name || '').toLowerCase()) ctx.names.push(['<connection>', c.label]);
      if (c.account) ctx.names.push(['<user>', String(c.account)]);
    }
    for (const a of Object.values(state.addons || {})) for (const v of Object.values(a?.settings || {})) if (typeof v === 'string' && v.trim().length >= 4) ctx.values.push(v);
    for (const z of [state.settings.timezone, tz()]) if (z && z !== 'auto' && z.includes('/')) ctx.names.push(['<tz>', z]);
    // the people the owner keeps notes about (one note per person; only the names are used, never what the notes say)
    try { for (const f of fs.readdirSync(path.join(BRAIN, 'People'))) if (f.endsWith('.md') && f !== 'People.md') ctx.names.push(['<name>', f.slice(0, -3)]); } catch {}
    ctx.homes.push(os.homedir()); ctx.roots.push([DATA, '<data>'], [ROOT, '<witbox>']);
  } catch {}
  return ctx;
}

/**
 * A cleaner for one report: bots become bot-1, bot-2… consistently within it (ctx.map).
 * clean(text, { strict }) — strict is for evidence (log lines): every quoted string that is not an error's own words,
 * and every run of non-Latin letters, becomes <text> (WitBox writes its log in English: anything else came from a person).
 */
export function cleaner(ctx = context()) {
  const map = ctx.map || (ctx.map = new Map());
  const botTag = (id) => { if (!map.has(id)) map.set(id, 'bot-' + (map.size + 1)); return map.get(id); };
  const rules = []; // [RegExp, replacement] for the known names, longest first
  const add = (value, rep, { min = 3, id = false } = {}) => {
    const v = String(value ?? '').trim(); if (!v || GENERIC.has(v.toLowerCase())) return;
    if (ascii(v) ? v.length < min : v.length < 2) return;
    rules.push([v, id ? new RegExp(`(?<![\\w-])${RX_ESC(v)}(?![\\w])`, 'g') : nameRx(v), rep]);
  };
  for (const b of ctx.bots || []) { add(b.name, () => botTag(b.id)); add(b.id, () => botTag(b.id), { min: 4, id: true }); }
  for (const u of ctx.users || []) add(u, '<user>');
  for (const h of ctx.hosts || []) add(h, '<host>');
  for (const [rep, v] of ctx.names || []) add(v, rep);
  for (const [rep, v] of ctx.ids || []) add(v, rep, { min: 4, id: true });
  for (const v of ctx.values || []) add(v, '<value>', { min: 4 });
  rules.sort((a, b) => b[0].length - a[0].length);
  const homes = [...new Set(ctx.homes || [])].filter((h) => h && h.length > 1).sort((a, b) => b.length - a.length);
  const roots = (ctx.roots || []).filter(([p]) => p && p.length > 1).sort((a, b) => b[0].length - a[0].length);

  const clean = function (input, { strict = false } = {}) {
    let s = mask(String(input ?? '')).replace(/\r\n?/g, '\n');
    // keys and tokens
    s = s.replace(/-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g, '<key>')
      .replace(/\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g, '<key>')
      .replace(/\b(bearer)\s+(?!<key>)[^\s"',;]+/gi, '$1 <key>')
      .replace(/\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|authorization)(["']?\s*[:=]\s*["']?)(?!<key>)[^\s"'&,;}]+/gi, '$1$2<key>');
    // the server's own folders, then every home directory (also other users')
    for (const [p, rep] of roots) s = s.split(p).join(rep);
    for (const h of homes) s = s.split(h).join('~');
    s = s.replace(/(?<![\w.~-])\/(?:home|Users)\/[^/\s"'`<>]+/g, '~').replace(/(?<![\w.~-])\/root(?=\/|\b)/g, '~').replace(/\b[A-Z]:\\Users\\[^\\\s"'`<>]+/g, '~');
    // URLs: the scheme, and the host only when it is a public vendor's; never a path or a query
    s = s.replace(/\b([a-z][a-z0-9+.-]{1,15}):\/\/([^\s<>"'`)\]}]+)/gi, (m, scheme, rest) => {
      if (/^file$/i.test(scheme)) return 'file://<path>';
      const auth = rest.split(/[/?#]/)[0], host = auth.slice(auth.lastIndexOf('@') + 1).replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
      return `${scheme.toLowerCase()}://${host && vendorHost(host) ? host.toLowerCase() : '<host>'}`;
    });
    s = s.replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu, '<email>');
    // a bot's workspace, the shared computer's folders and the Brain: what follows the folder is the owner's (file names)
    s = s.replace(/((?:^|[\s/"'(=:])(?:bots|pcshare|brain|uploads|projects|user-files|sessions|artifacts|files|teach|Journal|People|Projects|Knowledge|Skills|Bots)\/)[^\s"'`<>)\]]+/g, '$1<file>');
    // addresses
    s = s.replace(/\b[0-9a-f]{2}(?:([:-])[0-9a-f]{2})(?:\1[0-9a-f]{2}){4}\b/gi, '<mac>');
    s = s.replace(/(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.]|\.\d)/g, (m) => (m.split('.').every((x) => +x <= 255) ? (m === '127.0.0.1' || m === '0.0.0.0' ? m : '<ip>') : m));
    s = s.replace(/(?<![\w:.])[0-9a-f:]*:[0-9a-f:]*:[0-9a-f:]*(?:%[\w.]+)?(?![\w:])/gi, (m) => { const a = m.replace(/%.*$/, ''); return a !== '::1' && a !== '::' && /^[0-9a-f:]+$/i.test(a) && isV6(a) ? '<ip>' : m; });
    // the names this server knows: bots (bot-1…), users, hosts, devices, routines, connections, add-on values, people
    for (const [, rx, rep] of rules) s = s.replace(rx, rep);
    s = s.replace(/(?<![\w-])(?:[\w-]+\.)+ts\.net\b/gi, '<host>');
    s = s.replace(/(?<![\w.@/-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,24}))(?::\d{2,5})?(?![\w-]|\.[a-z0-9])/gi, (m, host, tld) => (TLDS.has(tld.toLowerCase()) && !vendorHost(host) ? '<host>' : m));
    // long secrets that no rule above named: mixed-case base64-like runs, long hex
    s = s.replace(/(?<![\w+-])(?=[\w+-]*\d)(?=[\w+-]*[a-z])(?=[\w+-]*[A-Z])[\w+-]{32,}={0,2}(?![\w+=-])/g, '<key>').replace(/(?<![\w])[0-9a-f]{32,}(?![\w])/gi, '<key>');
    // phone numbers (a count, an epoch time or a date is not one)
    s = s.replace(/(?<![\w.:/#-])\+?\(?\d[\d ().-]{6,18}\d(?![\w:/-]|\.\d)/g, (m) => { const d = m.replace(/\D/g, ''); if (d.length < 9 || d.length > 15 || /\d{4}-\d{2}-\d{2}/.test(m) || (/^\d+$/.test(m) && !/^0/.test(m))) return m; return '<phone>'; });
    if (strict) {
      s = s.replace(/(^|[\s(\[{=:,])(["“‘'`])([^"“”‘’'`\n]{1,300})(["”’'`])(?=$|[\s)\]},.;:!?])/gm, (m, pre, q1, body, q2) => (keepQuoted(body) ? m : `${pre}${q1}<text>${q2}`));
      s = s.replace(/[^\x00-\x7f\s]+(?:[ \t]+[^\x00-\x7f\s]+)*/gu, (m) => (/[\p{L}\p{N}]/u.test(m) ? '<text>' : m));
    }
    return s;
  };
  clean.map = map; // which bot got which number: kept with the report, so the next step numbers them the same way
  return clean;
}
function isV6(a) { const parts = a.split('::'); if (parts.length > 2) return false; const g = parts.flatMap((p) => (p ? p.split(':') : [])); if (g.some((x) => !/^[0-9a-f]{1,4}$/i.test(x))) return false; return parts.length === 2 ? g.length <= 7 : g.length === 8; }
const PLACE = /^(?:<[\w-]+>|bot-\d+|~.*)$/;
function keepQuoted(body) {
  const words = body.split(/[\s,.:;()[\]{}=/_-]+/).filter(Boolean);
  return words.every((w) => PLACE.test(w) || KNOWN.has(w.toLowerCase()) || /^E[A-Z0-9_]{2,}$/.test(w) || /^\d+$/.test(w) || /^HTTP$/i.test(w));
}

// ================================================================================================================
// Settings
// ================================================================================================================
const installAnswer = () => (CONFIG.WITBOX_BUG_REPORTS === '1' ? true : CONFIG.WITBOX_BUG_REPORTS === '0' ? false : null);
/** { enabled, model, asked } — the install-time answer is the default until the owner changes it (and counts as asked). */
export function settings() {
  const s = state.settings.bugReports && typeof state.settings.bugReports === 'object' ? state.settings.bugReports : {};
  return { enabled: typeof s.enabled === 'boolean' ? s.enabled : installAnswer() === true, model: typeof s.model === 'string' && s.model ? s.model : 'auto-cheap', asked: typeof s.asked === 'boolean' ? s.asked : installAnswer() !== null };
}
/** What GET /api/state carries for the app's one-time question. */
export const flag = () => { const s = settings(); return { enabled: s.enabled, asked: s.asked }; };
export function setSettings(b, knownModel) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw bad('the request body must be a JSON object');
  const next = settings();
  for (const k of ['enabled', 'asked']) if (k in b) { if (typeof b[k] !== 'boolean') throw bad(`${k} must be true or false`); next[k] = b[k]; }
  if ('model' in b) {
    if (typeof b.model !== 'string' || !(b.model === 'auto-cheap' || b.model === 'auto-best' || (b.model.length <= 200 && knownModel(b.model)))) throw bad('model must be "auto-cheap", "auto-best" or the id of a model this server has');
    next.model = b.model;
  }
  if ('enabled' in b && b.enabled) next.asked = true;
  state.settings.bugReports = next; save(); emit('settings'); emit('bugs', {});
  return next;
}

// ================================================================================================================
// Incidents: recorded, never acted on
// ================================================================================================================
let incidents = [];
let writeTimer = null, recording = false;
function ensureDir() { for (const d of [DIR, WORK]) { fs.mkdirSync(d, { recursive: true, mode: 0o700 }); try { fs.chmodSync(d, 0o700); } catch {} } }
const writeIncidents = () => { if (writeTimer) return; writeTimer = setTimeout(() => { writeTimer = null; try { ensureDir(); writeAtomic(INC_FILE, JSON.stringify({ incidents }), { mode: 0o600 }); fs.chmodSync(INC_FILE, 0o600); } catch (e) { console.error('bug reports: incidents.json could not be written:', e.message); } }, 300); writeTimer.unref?.(); };
// The signature of a failure: the same fault with other numbers, ids or times in it is the same fault.
const normalise = (t) => String(t).toLowerCase().replace(/bot-\d+/g, 'bot').replace(/<[\w-]+>/g, '<x>').replace(/\b[0-9a-f]{6,}\b/g, '#').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 400);
export const signature = (where, text) => crypto.createHash('sha256').update(where + '|' + normalise(text)).digest('hex').slice(0, 16);

/**
 * A failure the server noticed. x: { where: 'chat turn' | 'routine' | 'server' | 'add-on', text, model? }.
 * Only recorded; when the feature is on, the owner is offered a report — once per signature per 24 h.
 */
export function record(x) {
  if (recording || !x?.text) return null; // a failure while recording one (a notification that failed…) is not recorded again
  recording = true;
  try {
    const where = ['chat turn', 'routine', 'server', 'add-on'].includes(x.where) ? x.where : 'server';
    const summary = cleaner(context())(String(x.text).slice(0, 2000), { strict: true }).replace(/\s+/g, ' ').trim().slice(0, 300) || where;
    const sig = signature(where, summary), now = Date.now();
    let inc = incidents.find((i) => i.sig === sig);
    if (inc) { inc.count++; inc.at = now; inc.summary = summary; if (x.model) inc.model = String(x.model).slice(0, 200); incidents = [inc, ...incidents.filter((i) => i !== inc)]; }
    else { inc = { sig, at: now, first: now, where, summary, count: 1, reported: null, notifiedAt: 0, ...(x.model ? { model: String(x.model).slice(0, 200) } : {}) }; incidents.unshift(inc); incidents = incidents.slice(0, MAX_INC); }
    if (settings().enabled && now - (inc.notifiedAt || 0) >= DAY) {
      inc.notifiedAt = now;
      devices.notify({ botId: '', botName: 'WitBox', priority: 'normal', url: '/#/settings/bugs', tag: 'bug-' + sig,
        title: en() ? 'Something failed — report it?' : 'משהו נכשל — לדווח?',
        body: (en() ? `${where}: ` : `${{ 'chat turn': 'שיחה', routine: 'משימה קבועה', server: 'שרת', 'add-on': 'תוסף' }[where]}: `) + summary.slice(0, 140) + (en() ? ' — You can review a report before anything is sent.' : ' — אפשר לעבור על הדיווח לפני שמשהו נשלח.') });
    }
    writeIncidents(); emit('bugs', { sig });
    return inc;
  } finally { recording = false; }
}
export function dismiss(sig) {
  const n = incidents.length; incidents = incidents.filter((i) => i.sig !== sig);
  if (incidents.length === n) throw bad('no such incident', 404);
  writeIncidents(); emit('bugs', { sig }); return { ok: true };
}

// ================================================================================================================
// Reports
// ================================================================================================================
const reports = new Map(); // id -> record
const fileOf = (id) => path.join(DIR, `r-${id}.json`);
function store(r) { try { ensureDir(); writeAtomic(fileOf(r.id), JSON.stringify(r), { mode: 0o600 }); fs.chmodSync(fileOf(r.id), 0o600); } catch (e) { console.error('bug reports: a report could not be written:', e.message); } emit('bugs', { id: r.id }); }
function must(id) { const r = reports.get(String(id)); if (!r) throw bad('no such report', 404); return r; }
const conflict = (m) => bad(m, 409);
const needOn = () => { if (!settings().enabled) throw conflict(en() ? 'Bug reports are switched off (Settings → Bug reports).' : 'דיווח באגים כבוי (הגדרות ← דיווח באגים).'); };

// the environment of this server, as facts about software only
let osName = null;
function osOf() {
  if (osName) return osName;
  let d = ''; try { const t = fs.readFileSync('/etc/os-release', 'utf8'), g = (k) => (new RegExp(`^${k}="?([^"\\n]*)"?`, 'm').exec(t) || [])[1] || ''; d = [g('ID'), g('VERSION_ID')].filter(Boolean).join(' '); } catch {}
  return (osName = `${os.platform()}${d ? ` (${d})` : ''} ${os.release()}`.slice(0, 120));
}
const envOf = () => ({ version: VERSION, os: osOf(), arch: os.arch(), node: process.version, install: underSystemd() ? 'systemd' : 'plain', backend: BACKEND });
const underSystemd = () => !!(process.env.INVOCATION_ID || process.env.JOURNAL_STREAM);
// which kind of engine and provider a model runs on, and its public id — never the connection's label or address
function involved(model) {
  if (!model) return null;
  const r = /^p:/.test(model) ? providers.resolve(model) : null;
  if (r) return { engine: r.conn.kind === 'subscription' ? 'cli' : 'generic', provider: `${r.conn.provider} (${r.conn.kind})`, model: mskills.bare(r.id) };
  if (MODELS.some((m) => m.id === model)) return { engine: 'claude', provider: 'claude (subscription)', model };
  if (/^addon:/.test(model)) return { engine: 'claude', provider: 'add-on', model: mskills.bare(model.split(':').pop()) };
  return { engine: 'unknown', provider: /^local:/.test(model) ? 'local' : 'unknown', model: mskills.bare(model) };
}
const dur = (ms) => { const m = Math.round(ms / 60000); return m < 2 ? 'about a minute' : m < 90 ? `${m} minutes` : m < 2880 ? `${Math.round(m / 60)} hours` : `${Math.round(m / 1440)} days`; };
const utc = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const whenOf = (t) => `${t < STARTED ? 'before the last start-up of the server' : dur(t - STARTED) + ' after start-up'} (${utc(t)})`;

// ---- evidence: gathered without a model, cleaned before anything else sees it
function readTail(file, bytes = 512 * 1024) {
  let fd; try { fd = fs.openSync(file, 'r'); const n = fs.fstatSync(fd).size, len = Math.min(n, bytes), b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, n - len); return b.toString('utf8').split('\n').slice(n > len ? 1 : 0); } catch { return []; } finally { if (fd != null) try { fs.closeSync(fd); } catch {} }
}
function journal(at) {
  return new Promise((res) => {
    const s = Math.floor(((at || Date.now()) - 15 * 60000) / 1000), u = Math.floor(((at || Date.now()) + 2 * 60000) / 1000);
    execFile('journalctl', ['-u', 'witbox', '--utc', '-o', 'short-iso', '--no-pager', '-q', '--since', '@' + s, '--until', '@' + u, '-n', '800'], { timeout: 8000, maxBuffer: 8e6 }, (e, out) => res(e ? [] : String(out).split('\n')));
  });
}
const ERRISH = /error|fail|fault|exception|refused|denied|timeout|timed out|cannot|could not|unable|invalid|warn|fatal|\bat\s|HTTP [45]\d\d/i;
async function evidence(r, clean) {
  const inc = r.incident ? incidents.find((i) => i.sig === r.incident) : null;
  let raw = underSystemd() ? await journal(inc?.at) : [];
  const source = raw.length ? 'journal' : 'server.log';
  if (!raw.length) raw = readTail(logFile());
  let lines = raw.filter((l) => l.trim()).map((l) => clean(l, { strict: true }).slice(0, 300));
  let pick = [];
  if (inc) { // the lines around the last time this failure was logged
    const key = normalise(inc.summary).replace(/^[^:]*: /, '').slice(0, 30), at = key.length >= 8 ? lines.findLastIndex((l) => normalise(l).includes(key)) : -1;
    pick = at >= 0 ? lines.slice(Math.max(0, at - 80), at + 40) : lines.slice(-120);
  } else { // a described problem: what went wrong lately, each with the line after it
    const keep = new Set(); lines.forEach((l, i) => { if (ERRISH.test(l)) { keep.add(i); keep.add(i + 1); } });
    pick = [...keep].filter((i) => i < lines.length).sort((a, b) => a - b).map((i) => lines[i]).slice(-120);
  }
  pick = pick.slice(-120); while (pick.join('\n').length > 12000) pick.shift();
  const f = safe.faults, head = [
    inc ? `incident: ${inc.where} — ${inc.summary} (seen ${inc.count} time(s), first ${utc(inc.first)}, last ${utc(inc.at)})` : null,
    `internal errors the server recovered from since start-up: ${f.count}${f.last ? ` (last: ${clean(f.last.where + ': ' + f.last.message, { strict: true }).slice(0, 200)}, ${utc(f.last.at)})` : ''}`,
    `log (${source}, ${pick.length} line(s)):`,
  ].filter(Boolean);
  return [...head, ...pick].join('\n').replace(/```/g, "'''");
}

// ---- the model: one call per step, no tools, low effort; its answer is cleaned like everything else
function pool() {
  const out = claudeauth.current().loggedIn === true ? MODELS.map((m) => m.id) : [];
  for (const m of providers.publicModels()) { const r = providers.resolve(m.id); if (r && !['error', 'needs-login'].includes(r.conn.status)) out.push(m.id); }
  return out;
}
/** The model a report runs on now (null: none is connected). */
export function chooseModel() {
  const want = settings().model, p = pool();
  if (!p.length) return null;
  if (!['auto-cheap', 'auto-best'].includes(want) && p.includes(want)) return want;
  if (want === 'auto-best') return mskills.pick(p, { kind: 'reasoning', complexity: 4, meta: modelMeta })?.id || p[p.length - 1];
  const lvl = (id) => mskills.rate(id, modelMeta(id).desc).level;
  return [...p].sort((a, b) => tierOf(a) - tierOf(b) || lvl(a) - lvl(b))[0];
}
const SYSTEM = 'You write bug reports for WitBox, a self-hosted server that runs AI chat bots. The report becomes a PUBLIC GitHub issue. '
  + 'Use only what you are given. Write in English (a question to the owner may be in the owner\'s language). Never add names, addresses, file names, '
  + 'chat content or anything personal; keep placeholders such as <host>, <text>, <user> and bot-1 exactly as they are. Be brief and factual. '
  + 'Answer with ONE JSON object and nothing else.';
async function ask(model, prompt) {
  ensureDir();
  const abort = new AbortController(), t = setTimeout(() => abort.abort(), 180000); t.unref?.();
  try { return (await auxRun('draft', { model, prompt, system: SYSTEM, cwd: WORK, builtins: [], tools: [], maxTurns: 1, strictMcp: true, persist: false, effort: 'low', abort, gate: async () => ({ behavior: 'deny', message: 'not allowed' }) })).text; }
  finally { clearTimeout(t); }
}
const parseJson = (t) => { const m = String(t || '').match(/\{[\s\S]*\}/); if (!m) return null; try { const j = JSON.parse(m[0]); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { return null; } };
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const conv = (r) => r.conversation.map((c) => `${c.role === 'user' ? 'OWNER' : 'YOU'}: ${c.text}`).join('\n');
const REPORT_FORMAT = '{"title":"<one line, at most 100 characters>","what":"<what happened>","where":"<which part: chat turn / routine / provider connection / add-on / update / app screen / other>","when":"<when, if the owner said>","steps":["<step to reproduce>"],"expected":"<what was expected>"}';
function composePrompt(r) {
  const canAsk = r.kind === 'described' && r.questions < MAX_QUESTIONS;
  return [
    r.kind === 'described' ? `The owner of a WitBox server describes a problem. Your conversation with the owner so far:\n<conversation>\n${conv(r)}\n</conversation>` : 'The WitBox server recorded a failure (see the incident line of the evidence).',
    `Evidence from the server, already cleaned:\n<evidence>\n${r.evidence}\n</evidence>`,
    `Environment:\n${envLines(r).join('\n')}`,
    canAsk ? `You have asked ${r.questions} of at most ${MAX_QUESTIONS} questions. If you cannot yet tell what happened, where and when, ask ONE short guiding question: return ONLY {"question":"<the question>"}. Otherwise write the report: return ONLY ${REPORT_FORMAT}`
      : `Write the report now. Return ONLY ${REPORT_FORMAT}`,
  ].join('\n\n');
}
const revisePrompt = (r, request) => `Here is a bug report.\n<title>${r.title}</title>\n<body>\n${r.body}\n</body>\n\nThe owner asks for this change:\n<request>\n${request}\n</request>\n\nApply exactly that change and nothing else. Return ONLY {"title":"<the title>","body":"<the whole markdown body>","reply":"<one short sentence to the owner, in the owner's language>"}`;

function envLines(r) {
  const e = r.env, inv = r.involved;
  return [`- WitBox: ${e.version}`, `- OS: ${e.os}`, `- Architecture: ${e.arch}`, `- Node: ${e.node}`, `- Installed as: ${e.install === 'systemd' ? 'a systemd service' : 'a plain process'}`, `- Bots' computers: ${e.backend}`,
    ...(inv ? [`- Engine: ${inv.engine}; provider kind: ${inv.provider}; model: ${inv.model}`] : [])];
}
const list = (xs) => xs.length ? xs.map((x, i) => `${i + 1}. ${x}`).join('\n') : '_Not known._';
function assemble(r, j, clean) {
  const steps = (Array.isArray(j.steps) ? j.steps : typeof j.steps === 'string' ? j.steps.split('\n') : []).map((x) => clean(str(x, 400))).filter(Boolean).slice(0, 12);
  const when = r.kind === 'incident' ? whenOf(r.at) : [clean(str(j.when, 300)), `Reported ${utc(r.createdAt)}`].filter(Boolean).join(' — ');
  return [
    '## What happened', clean(str(j.what, 3000)) || '_Not known._', '',
    '## Where', clean(str(j.where, 300)) || (r.where || '_Not known._'), '',
    '## When', when, '',
    '## Steps to reproduce', list(steps), '',
    '## Expected', clean(str(j.expected, 1000)) || '_Not known._', '',
    '## Evidence', '```text', r.evidence, '```', '',
    '## Environment', ...envLines(r), '',
    '## How often', r.kind === 'incident' ? `Seen ${r.count} time(s).` : 'Reported once by the owner.',
  ].join('\n');
}
// the report without a model: the facts in the same order, and a line that says why
function fallback(r, why) {
  const first = r.conversation.find((c) => c.role === 'user')?.text || '';
  const title = r.kind === 'incident' ? `Failure in ${r.where}: ${r.summary}` : `Problem reported by the owner: ${first}`;
  const reason = { 'no-model': 'no model is connected', 'bad-format': 'the model did not answer in the asked format', 'model-error': 'the model could not be reached' }[why] || why;
  return { title: oneLine(title), body: `_This report was put together without a model (${reason})._\n\n` + assemble(r, { what: r.kind === 'incident' ? r.summary : first, where: r.where, steps: [], expected: '' }, (x) => x) };
}
const oneLine = (t) => String(t).replace(/\s+/g, ' ').trim().slice(0, 120);
const capBody = (b) => { let s = String(b); while (Buffer.byteLength(s) > 40 * 1024) s = s.slice(0, Math.floor(s.length * 0.9)); return s; };

async function run(r, request = null) {
  const job = (r.job = uid(8)), clean = cleaner(context({ map: new Map(r.map || []) }));
  const done = () => reports.get(r.id) === r && r.job === job; // deleted, or a newer step started: this result is dropped
  let out = null;
  try {
    if (!r.evidence) r.evidence = await evidence(r, clean);
    const model = chooseModel();
    if (!model) out = { fallback: 'no-model' };
    else {
      r.usedModel = model;
      const prompt = request != null ? revisePrompt(r, request) : composePrompt(r), canAsk = request == null && r.kind === 'described' && r.questions < MAX_QUESTIONS;
      const valid = (j) => (request != null ? j && str(j.title, 200) && str(j.body, 60000) : j && ((canAsk && str(j.question, 500)) || (str(j.title, 200) && str(j.what, 3000))));
      let j = null, text = '';
      try { text = await ask(model, prompt); j = parseJson(text); if (!valid(j)) { text = await ask(model, prompt + `\n\nYour previous answer was not in the asked format:\n<previous>\n${clean(text, { strict: true }).slice(0, 2000)}\n</previous>\nAnswer again with ONLY the JSON object.`); j = parseJson(text); } }
      catch (e) { out = { fallback: 'model-error', error: clean(String(e.message || e), { strict: true }).slice(0, 300) }; }
      if (!out) out = valid(j) ? { j } : { fallback: 'bad-format' };
    }
  } catch (e) { out = { fallback: 'model-error', error: clean(String(e.message || e), { strict: true }).slice(0, 300) }; }
  if (!done()) return;
  r.job = null; r.error = null;
  if (request != null) { // a revision: on failure the draft stays as it was
    if (out.j) { r.title = oneLine(clean(str(out.j.title, 200))); r.body = capBody(clean(str(out.j.body, 60000))); r.conversation.push({ role: 'bot', text: clean(str(out.j.reply, 500)) || 'Done.' }); r.revised = true; }
    else { r.error = out.fallback === 'no-model' ? 'no model is connected, so the report cannot be changed' : out.error || 'the change could not be made: the model did not answer in the asked format'; r.conversation.push({ role: 'bot', text: 'I could not make that change.' }); }
    r.status = 'draft';
  } else if (out.j?.question && !out.j.title) {
    r.question = clean(str(out.j.question, 500)); r.questions++; r.conversation.push({ role: 'bot', text: r.question }); r.status = 'question';
  } else if (out.j) {
    r.title = oneLine(clean(str(out.j.title, 200))); r.body = capBody(assemble(r, out.j, clean)); r.question = null; r.fallback = false; r.fallbackReason = null; r.status = 'draft';
  } else {
    const f = fallback(r, out.fallback); r.title = f.title; r.body = capBody(f.body); r.question = null; r.fallback = true; r.fallbackReason = out.fallback; if (out.error) r.error = out.error; r.status = 'draft';
  }
  r.map = [...clean.map];
  store(r);
}

function trim() {
  if (reports.size <= MAX_REPORTS) return;
  const old = [...reports.values()].filter((r) => r.status !== 'working');
  // oldest sent ones first, then the oldest of the rest
  const order = [...old.filter((r) => r.status === 'sent').sort((a, b) => a.createdAt - b.createdAt), ...old.filter((r) => r.status !== 'sent').sort((a, b) => a.createdAt - b.createdAt)];
  while (reports.size > MAX_REPORTS && order.length) remove(order.shift().id, true);
}
/** { incident: sig } or { text } → the new report (working; the model runs in the background). */
export function create(b) {
  needOn();
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw bad('the request body must be a JSON object');
  const hasInc = b.incident != null, hasText = b.text != null;
  if (hasInc === hasText) throw bad('give either incident (a signature) or text (a description)');
  const now = Date.now(), clean = cleaner(context({ map: new Map() })), r = { id: uid(10).replace(/[^\w]/g, 'x'), createdAt: now, status: 'working', title: '', body: '', conversation: [], question: null, questions: 0, usedModel: null, fallback: false, fallbackReason: null, error: null, sentAt: null, issueUrl: null, issueNumber: null, evidence: '', env: envOf(), job: null, revised: false };
  if (hasInc) {
    const inc = incidents.find((i) => i.sig === b.incident); if (!inc) throw bad('no such incident', 404);
    const prev = inc.reported && reports.get(inc.reported); if (prev && prev.status !== 'sent') return view(prev); // one report per incident until it is sent
    Object.assign(r, { kind: 'incident', incident: inc.sig, where: inc.where, summary: inc.summary, count: inc.count, at: inc.at, involved: involved(inc.model) });
    inc.reported = r.id; writeIncidents();
  } else {
    if (typeof b.text !== 'string' || !b.text.trim()) throw bad('text must be the description of the problem');
    if (b.text.length > 4000) throw bad('text is too long (at most 4000 characters)');
    Object.assign(r, { kind: 'described', incident: null, where: null, count: 1, at: now, involved: null });
    r.conversation.push({ role: 'user', text: clean(b.text.trim()) });
  }
  r.env = Object.fromEntries(Object.entries(r.env).map(([k, v]) => [k, clean(String(v))]));
  r.map = [...clean.map]; reports.set(r.id, r); store(r); trim();
  run(r).catch((e) => safe.report('bug report', e));
  return view(r);
}
/** The owner's answer to the bot's question, or a change asked of a written report. */
export function chat(id, b) {
  needOn();
  const r = must(id), text = b?.text;
  if (typeof text !== 'string' || !text.trim()) throw bad('text must be the answer or the change');
  if (text.length > 4000) throw bad('text is too long (at most 4000 characters)');
  if (r.status === 'working') throw conflict('the report is being written; wait for it');
  if (r.status === 'sent') throw conflict('this report was already sent');
  const clean = cleaner(context({ map: new Map(r.map || []) })), t = clean(text.trim()); r.map = [...clean.map];
  r.conversation.push({ role: 'user', text: t }); r.status = 'working'; r.error = null;
  const revise = r.question == null; r.question = null; store(r);
  run(r, revise ? t : null).catch((e) => safe.report('bug report', e));
  return view(r);
}
export function saveReport(id) {
  const r = must(id);
  if (!['draft', 'failed', 'saved'].includes(r.status)) throw conflict('only a written report can be kept for later');
  r.status = 'saved'; store(r); return view(r);
}
export function remove(id, quiet = false) {
  const r = must(id); reports.delete(r.id); r.job = null;
  try { fs.unlinkSync(fileOf(r.id)); } catch {}
  for (const i of incidents) if (i.reported === r.id) i.reported = null;
  writeIncidents(); if (!quiet) emit('bugs', { id: r.id });
  return { ok: true };
}

// ---- sending: exactly the payload, to the relay, once
/** Exactly what a send transmits (and nothing else): no installation id, no account, no token. */
export function payload(r) {
  return { v: 1, kind: r.kind, title: oneLine(r.title), body: capBody(r.body), conversation: r.conversation.map((c) => ({ role: c.role === 'user' ? 'user' : 'bot', text: c.text })), env: { version: r.env.version, os: r.env.os, arch: r.env.arch, node: r.env.node, install: r.env.install, backend: r.env.backend }, count: r.count, createdAt: new Date(r.createdAt).toISOString() };
}
// A report only ever travels encrypted, to the relay itself: https with the certificate checked (never switched off),
// no redirect followed, one attempt, no other transport. The one exception is plain http to this machine's loopback
// (a stand-in relay in tests): nothing leaves the machine there. Checked BEFORE any connection is made.
const LOOPBACK = ['127.0.0.1', 'localhost', '::1'];
/** Why reports cannot be sent to the relay as configured (null: they can). Also shown by GET /api/bugs. */
export function relayProblem(u = relayUrl()) {
  let url; try { url = new URL(u); } catch { return 'the relay address (WITBOX_REPORT_URL) is not a valid URL'; }
  if (url.username || url.password) return 'the relay address must not carry a user name or a password';
  const local = LOOPBACK.includes(url.hostname.replace(/^\[|\]$/g, ''));
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return `the relay address must be https: reports only travel encrypted (WITBOX_REPORT_URL is ${url.protocol.replace(':', '')})`;
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') return 'NODE_TLS_REJECT_UNAUTHORIZED=0 is set for the server, which switches certificate checks off: reports are not sent until it is removed';
  return null;
}
export async function relayTarget(u = relayUrl()) {
  const why = relayProblem(u); if (why) throw new Error(why);
  const url = new URL(u), host = url.hostname.replace(/^\[|\]$/g, '');
  if (LOOPBACK.includes(host)) return { url, address: host === 'localhost' ? '127.0.0.1' : host, family: host === '::1' ? 6 : 4 }; // a stand-in relay (tests)
  return resolvePublic(url, { httpsOnly: true }); // only the public internet, and the connection goes to the address that was checked
}
function post(target, body) {
  const { url, address, family } = target, buf = Buffer.from(body);
  return new Promise((resolve, reject) => {
    // node's http(s).request never follows a redirect (the equivalent of fetch's redirect: 'error'); the certificate is always checked
    const req = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', agent: false, timeout: 20000, ...(url.protocol === 'https:' ? { rejectUnauthorized: true } : {}), headers: { 'content-type': 'application/json', 'user-agent': 'WitBox/' + VERSION, 'content-length': buf.length },
      lookup: (_h, o, cb) => (o?.all ? cb(null, [{ address, family }]) : cb(null, address, family)) }, (res) => {
      const chunks = []; let n = 0;
      res.on('data', (c) => { n += c.length; if (n <= 65536) chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') })); res.on('error', reject);
    });
    const hard = setTimeout(() => req.destroy(new Error('the relay did not answer in time')), 20000); hard.unref?.();
    req.on('timeout', () => req.destroy(new Error('the relay did not answer in time'))); req.on('error', (e) => { clearTimeout(hard); reject(e); }); req.on('close', () => clearTimeout(hard));
    req.end(buf);
  });
}
const sending = new Set();
async function sendOne(r) {
  if (!['draft', 'saved', 'failed'].includes(r.status)) throw conflict('only a written report can be sent');
  if (sending.has(r.id)) throw conflict('this report is being sent');
  sending.add(r.id);
  try {
    let res, j = null;
    try { res = await post(await relayTarget(), JSON.stringify(payload(r))); try { j = JSON.parse(res.text); } catch {} }
    catch (e) { r.status = 'failed'; r.error = cleaner(context())(String(e.message || e), { strict: true }).slice(0, 300); store(r); return { id: r.id, ok: false, error: r.error }; }
    if (res.status >= 300 && res.status < 400) { r.status = 'failed'; r.error = 'the relay answered with a redirect, which is never followed: the report was not sent'; store(r); return { id: r.id, ok: false, error: r.error }; }
    if (res.status === 200 && j?.ok === true && typeof j.url === 'string' && /^https:\/\/\S{1,400}$/.test(j.url)) {
      r.status = 'sent'; r.sentAt = Date.now(); r.issueUrl = j.url; r.issueNumber = Number.isInteger(j.number) ? j.number : null; r.error = null; store(r);
      return { id: r.id, ok: true, url: r.issueUrl };
    }
    r.status = 'failed'; r.error = cleaner(context())(typeof j?.error === 'string' ? j.error : `the relay answered HTTP ${res.status}`, { strict: true }).slice(0, 300); store(r);
    return { id: r.id, ok: false, error: r.error };
  } finally { sending.delete(r.id); }
}
export async function send(id) { needOn(); const r = must(id), res = await sendOne(r); return { ...view(r), ok: res.ok }; }
/** Every saved report, one after another; a failure does not stop the rest. */
export async function sendSaved() {
  needOn(); const results = [];
  for (const r of [...reports.values()].filter((x) => x.status === 'saved').sort((a, b) => a.createdAt - b.createdAt)) {
    if (reports.get(r.id) !== r || r.status !== 'saved') continue;
    try { results.push(await sendOne(r)); } catch (e) { results.push({ id: r.id, ok: false, error: String(e.message || e) }); }
  }
  return { results };
}

// ---- what the app gets
export function view(r) {
  const p = payload(r);
  return { id: r.id, kind: r.kind, status: r.status, title: r.title, body: r.body, conversation: p.conversation, question: r.question, payload: p, public: true, conversationIncluded: p.conversation.length > 0,
    incident: r.incident || null, usedModel: r.usedModel, fallback: !!r.fallback, fallbackReason: r.fallbackReason || null, error: r.error || null, createdAt: r.createdAt, sentAt: r.sentAt, issueUrl: r.issueUrl, issueNumber: r.issueNumber };
}
export const get = (id) => view(must(id));
export function overview() {
  let relay = ''; try { relay = new URL(relayUrl()).host; } catch {}
  return {
    settings: settings(), public: true, relay, relayProblem: relayProblem(), resolvedModel: chooseModel(),
    incidents: incidents.map((i) => ({ sig: i.sig, at: i.at, first: i.first, where: i.where, summary: i.summary, count: i.count, reported: i.reported && reports.has(i.reported) ? i.reported : null })),
    reports: [...reports.values()].sort((a, b) => b.createdAt - a.createdAt).map((r) => ({ id: r.id, createdAt: r.createdAt, kind: r.kind, status: r.status, title: r.title, issueUrl: r.issueUrl, sentAt: r.sentAt, error: r.error || null })),
  };
}

// ---- start-up: what is on disk; a report whose model was cut off by a restart gets the plain report
function load() {
  try { ensureDir(); } catch {}
  const j = readJsonSafe(INC_FILE, { validate: (v) => v && Array.isArray(v.incidents) });
  incidents = (j?.incidents || []).filter((i) => i && typeof i.sig === 'string' && typeof i.summary === 'string').slice(0, MAX_INC);
  let names = []; try { names = fs.readdirSync(DIR).filter((f) => /^r-[\w-]+\.json$/.test(f)); } catch {}
  for (const f of names) {
    const r = readJsonSafe(path.join(DIR, f), { validate: (v) => v && typeof v.id === 'string' && Array.isArray(v.conversation) && v.env });
    if (!r || fileOf(r.id) !== path.join(DIR, f)) continue;
    reports.set(r.id, r);
    if (r.status === 'working') { if (r.body) r.status = 'draft'; else { const fb = fallback(r, 'the server restarted while the report was written'); Object.assign(r, { title: fb.title, body: capBody(fb.body), fallback: true, fallbackReason: 'restart', status: 'draft', question: null }); } r.job = null; store(r); }
  }
}
load();
// Where failures are noticed: a turn or a routine that ended in an error, an add-on that failed to load (bus 'incident',
// sent by agent.mjs, routines.mjs, addons.mjs), and an internal error the server recovered from (safe.mjs).
bus.on('incident', (x) => { try { record(x); } catch (e) { console.error('bug reports: an incident could not be recorded:', e.message); } });
safe.hooks.fault = (where, message) => record({ where: 'server', text: `${where}: ${message}` });
