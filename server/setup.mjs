// First-run setup: what the wizard (web/setup.*) and `witbox setup` (bin/witbox-setup.mjs) show and change.
//
// The bootstrap problem: right after an install nobody can reach the server over the tailnet yet (the network itself
// is one of the things to set up), so the wizard has to be reachable on the server machine. A FRESH install is marked
// by the installer with data/setup.json {done:false, token}; a server that starts with that marker opens one more
// listener — 127.0.0.1, a random port — that serves the wizard and nothing else:
//   • every request needs the one-time token: GET /setup?t=<token> exchanges it for an HttpOnly, SameSite=Strict
//     cookie and redirects to /setup (the token leaves the address bar); without the cookie everything answers 403
//   • the Host header must be this listener's own address (a page of another site cannot reach it by DNS rebinding),
//     a browser's Origin must match, and anything that changes state is a POST/PATCH/DELETE with the X-CB header
//   • only the wizard's files and its API are served: /api/setup, /api/providers, /api/net, /api/claude. Bots, chats,
//     the vault, files, desktops and the websockets are not reachable through it, whatever the path
//   • when setup is finished the token is deleted and the listener is closed for good
// An install without data/setup.json (every install made before this version, and every upgrade) never opens it.
// The same wizard is in the normal app at /setup (Settings → Setup wizard), behind the app's usual access control.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { ROOT, DATA, CONFIG, state, save, emit, createBot, getBot } from './store.mjs';
import * as netw from './net.mjs';
import * as vm from './pc.mjs';
import * as providers from './providers/store.mjs';
import * as claudeauth from './claudeauth.mjs';
import * as persist from './persist.mjs';

const FILE = path.join(DATA, 'setup.json'), CFG = path.join(DATA, 'config.env'), WEB = path.join(ROOT, 'web');
const STEPS = ['profile', 'network', 'providers', 'computer', 'apps'];
const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });
const en = () => state.settings.language === 'en';

// setup.json: { done, token, … }. Damaged: a backup, else RECOVERY — the wizard's loopback listener is not opened
// (that needs a good marker) and the file is not overwritten until the owner chooses.
export const validMarker = (j) => (!!j && typeof j === 'object' && !Array.isArray(j) ? true : 'the top level is not an object');
let marker = persist.loadFile(FILE, { id: 'setup', validate: validMarker }).value;
persist.guard(FILE);
/** Recovery (persist.mjs): start setup.json again — as a finished setup (no wizard; the token is gone with the damaged file). */
export const recovery = { file: FILE, validate: validMarker, write: () => { marker = { done: true, doneAt: Date.now(), steps: {} }; saveMarker(); } };
const saveMarker = () => persist.saveFile(FILE, JSON.stringify(marker, null, 1), { id: 'setup' });
/** A fresh install whose wizard was not finished yet. */
export const pending = () => !!marker && marker.done === false && typeof marker.token === 'string' && marker.token.length >= 24;
export const brief = () => ({ pending: pending() });

// ---- the main bot ---------------------------------------------------------------------------------------------------
/** First run: one main bot, so the dashboard and chat are usable right away. With the wizard pending it waits for the
 *  wizard's last step, to be named in the language chosen there. */
export function seedMainBot() {
  if (state.bots.length || state.settings.seeded) return null;
  const e = en();
  const b = createBot({ name: e ? 'Assistant' : 'עוזר', title: e ? 'Main bot' : 'הבוט הראשי', description: e ? 'Your main bot: handles everyday requests and delegates to the other bots.' : 'הבוט הראשי שלך: מטפל בבקשות היומיום ומחלק משימות לבוטים האחרים.', color: '#f2f2f3', shape: 'circle' });
  state.settings.mainBotId = b.id; state.settings.seeded = true; save();
  return b;
}
const mainBot = () => getBot(state.settings.mainBotId) || state.bots[0] || null;
let hooks = { api: null, allModels: () => [] };
const botModels = () => hooks.allModels().filter((m) => m.toolTier !== 'chat');
function applyModel(id) {
  const b = mainBot(); if (!b) return;
  if (id === 'auto') b.modelMode = 'auto'; else { b.modelMode = 'manual'; b.model = id; state.settings.builderModel = id; }
  save(); emit('bots'); emit('settings');
}

// ---- install-time settings (data/config.env) -----------------------------------------------------------------------
function setConfig(pairs) {
  let lines = []; try { lines = fs.readFileSync(CFG, 'utf8').split('\n'); } catch {}
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  for (const [k, v] of Object.entries(pairs)) { const i = lines.findIndex((l) => l.startsWith(k + '=')); if (i >= 0) lines[i] = `${k}=${v}`; else lines.push(`${k}=${v}`); CONFIG[k] = String(v); }
  persist.writeAtomic(CFG, lines.join('\n') + '\n', { mode: 0o644 });
}

// ---- the network -----------------------------------------------------------------------------------------------------
let sys = { t: 0, v: null };
/** The system Tailscale (NET_MODE=system), read-only: is it there, is it connected, at what name. */
function systemNet() {
  if (Date.now() - sys.t < 5000 && sys.v) return Promise.resolve(sys.v);
  return new Promise((res) => execFile('tailscale', ['status', '--json'], { timeout: 6000 }, (err, out) => {
    let v;
    if (err?.code === 'ENOENT') v = { installed: false, state: 'missing', dnsName: '', url: '' };
    else { let j = {}; try { j = JSON.parse(out); } catch {} const dns = String(j.Self?.DNSName || '').replace(/\.$/, ''), run = j.BackendState === 'Running'; v = { installed: true, state: run ? 'running' : j.BackendState === 'NeedsLogin' ? 'needs-login' : (j.BackendState || 'stopped').toLowerCase(), dnsName: dns, url: run && dns ? 'https://' + dns : '' }; }
    sys = { t: Date.now(), v }; res(v);
  }));
}
async function address() { const n = netw.status(); return n.mode === 'builtin' ? n.url : (await systemNet()).url; }

// ---- the bots' computer: its build as a background job ---------------------------------------------------------------
// Building takes minutes (the container image) to most of an hour (the virtual machine): it runs beside the server,
// its output goes to data/pc-build.log, and what the wizard shows is read from the lines it prints.
const LOG = path.join(DATA, 'pc-build.log');
const job = { state: 'idle', pct: 0, line: '', error: null, startedAt: 0, endedAt: 0 };
const choice = () => { const c = String(CONFIG.PC_BACKEND || '').toLowerCase(); return c === 'containers' || c === 'none' || c === 'vm' ? c : fs.existsSync(path.join(DATA, 'vm_ready')) ? 'vm' : c ? 'vm' : 'unset'; };
const VM_STAGES = [[/admin password/, 2], [/downloading Ubuntu/, 4], [/creating the disk/, 12], [/first boot/, 15], [/Chrome defaults/, 92], [/shutting down/, 96]];
function progress(line) {
  const l = line.replace(/\x1b\[[0-9;]*m/g, '').trim(); if (!l) return;
  job.line = l.slice(0, 200);
  if (vm.BACKEND === 'containers') { const m = /STEP (\d+)\/(\d+)/.exec(l); if (m) job.pct = Math.max(job.pct, Math.round(((m[1] - 1) / m[2]) * 95)); return; }
  for (const [re, p] of VM_STAGES) if (re.test(l)) job.pct = Math.max(job.pct, p);
  const min = /(\d+) min · /.exec(l); if (min) job.pct = Math.max(job.pct, Math.min(90, 15 + Math.round((Number(min[1]) / 35) * 75))); // the first boot: 20–40 minutes
}
const kvmUsable = () => { try { fs.accessSync('/dev/kvm', fs.constants.R_OK | fs.constants.W_OK); return true; } catch { return false; } };
function canBuild() {
  const c = choice();
  if (c === 'none' || c === 'unset') return { ok: false, why: 'none' };
  if (vm.BACKEND === 'containers') return { ok: true };
  if (!fs.existsSync('/dev/kvm')) return { ok: false, why: 'no-kvm' };
  return { ok: true };
}
export function buildComputer({ force = false } = {}) {
  if (job.state === 'running') return job;
  const cb = canBuild(); if (!cb.ok) throw fail(cb.why === 'no-kvm' ? (en() ? 'this machine cannot run a virtual machine (no /dev/kvm)' : 'המחשב הזה לא יכול להריץ מכונה וירטואלית (אין /dev/kvm)') : (en() ? 'no computer for the bots was chosen at install' : 'בהתקנה לא נבחר מחשב לבוטים'));
  const C = vm.BACKEND === 'containers', script = path.join(ROOT, 'vm', C ? 'container/build.sh' : 'build-vm.sh');
  // a user just added to the kvm group has it only in new sessions; `sg` gives it to this one program
  const [cmd, args] = C ? [script, []] : kvmUsable() ? [script, force ? ['--force'] : []] : ['sg', ['kvm', '-c', `'${script.replace(/'/g, "'\\''")}'${force ? ' --force' : ''}`]];
  let fd; try { fd = fs.openSync(LOG, 'w', 0o600); } catch (e) { throw fail('cannot write ' + LOG + ': ' + e.message, 500); }
  Object.assign(job, { state: 'running', pct: 1, line: '', error: null, startedAt: Date.now(), endedAt: 0 });
  // the build script names the image by WITBOX_IMAGE; the server by CONTAINER_IMAGE in config.env: here they are made the same
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WITBOX_DATA: DATA, ...(C && (CONFIG.CONTAINER_IMAGE || process.env.WITBOX_IMAGE) ? { WITBOX_IMAGE: CONFIG.CONTAINER_IMAGE || process.env.WITBOX_IMAGE } : {}) } });
  let buf = '';
  const on = (d) => { try { fs.writeSync(fd, d); } catch {} buf += d; for (let i; (i = buf.search(/[\r\n]/)) >= 0;) { progress(buf.slice(0, i)); buf = buf.slice(i + 1); } };
  p.stdout.on('data', on); p.stderr.on('data', on);
  const end = async (ok, err) => {
    if (job.state !== 'running') return; try { fs.closeSync(fd); } catch {}
    if (ok && !C) await new Promise((r) => execFile('sudo', ['-n', 'systemctl', 'start', 'witbox-vm'], { timeout: 60000 }, () => r())); // allowed by the installer's sudoers rule; without it the machine starts with the next boot
    if (ok) await vm.ensurePcSetup().catch(() => {});
    Object.assign(job, { state: ok ? 'done' : 'failed', pct: ok ? 100 : job.pct, error: ok ? null : (err || job.line || 'the build failed').slice(0, 300), endedAt: Date.now() });
    emit('vm');
  };
  p.on('error', (e) => end(false, e.message)); p.on('close', (code) => end(code === 0, code === 0 ? '' : `${job.line || 'the build stopped'} (exit ${code})`));
  return job;
}
async function computer() {
  const c = choice(), C = vm.BACKEND === 'containers';
  const s = c === 'none' || c === 'unset' ? { ready: false } : await vm.vmStatus().catch((e) => ({ ready: false, problem: e.message }));
  const cb = canBuild();
  return { choice: c === 'unset' ? 'none' : c, backend: vm.BACKEND, ready: !!s.ready, running: !!s.running, problem: s.ready ? '' : s.problem || '', os: s.os || '',
    cpus: Number(CONFIG[C ? 'CONTAINER_CPUS' : 'VM_CPUS']) || s.cpus || 2, memGb: Number(CONFIG[C ? 'CONTAINER_MEM_GB' : 'VM_RAM_GB']) || s.memGb || 4, perBot: C,
    host: { cpus: os.cpus().length, memGb: Math.round(os.totalmem() / 2 ** 30), kvm: fs.existsSync('/dev/kvm') },
    canBuild: cb.ok, why: cb.why || '', build: { state: job.state, pct: job.pct, line: job.line, error: job.error, startedAt: job.startedAt, endedAt: job.endedAt } };
}

// ---- what the wizard shows ------------------------------------------------------------------------------------------
async function view(local) {
  const [claude, comp] = await Promise.all([claudeauth.status(), computer()]);
  const net = netw.status(), system = net.mode === 'builtin' ? null : await systemNet();
  const conns = providers.connections(), okConns = conns.filter((c) => c.status === 'ok' && c.models.some((m) => m.enabled));
  const models = hooks.allModels(), usable = botModels().filter((m) => m.engine !== 'claude' || m.provider !== 'Claude' || claude.loggedIn);
  const working = !!claude.loggedIn || okConns.length > 0;
  const b = mainBot(), chosen = b ? (b.modelMode === 'manual' ? b.model : 'auto') : marker?.defaultModel || '';
  const modelOk = chosen === 'auto' ? !!claude.loggedIn : usable.some((m) => m.id === chosen);
  const memo = marker?.steps || {}, url = net.mode === 'builtin' ? net.url : system.url;
  const netDone = net.mode === 'builtin' ? net.state === 'running' : system.state === 'running';
  const st = (id, done, running) => (done ? 'done' : running ? 'running' : memo[id] === 'skipped' ? 'skipped' : 'todo');
  const files = (() => { try { return fs.readdirSync(path.join(ROOT, 'downloads')).filter((f) => /^(WitBox|witbox-linux)/.test(f)); } catch { return []; } })();
  return {
    pending: pending(), done: !pending(), version: (() => { try { return fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim(); } catch { return 'dev'; } })(),
    language: state.settings.language === 'en' ? 'en' : 'he', userName: state.settings.userName || '',
    bugReports: (await import('./bugs.mjs')).flag(), // the profile step asks the installer's question too (web/setup.js)
    steps: {
      profile: memo.profile === 'done' || (!pending() && !!state.settings.userName) ? 'done' : st('profile', false),
      network: st('network', netDone),
      providers: st('providers', working && modelOk),
      computer: comp.choice === 'none' ? 'skipped' : st('computer', comp.ready, comp.build.state === 'running'),
      apps: memo.apps === 'done' ? 'done' : st('apps', false),
    },
    net, system, url,
    providers: { working, claude: { loggedIn: !!claude.loggedIn, email: claude.email || '', mode: claude.mode || null }, connections: conns.map((c) => ({ id: c.id, label: c.label, kind: c.kind, status: c.status, models: c.models.filter((m) => m.enabled).length })), defaultModel: chosen, modelOk },
    models, settings: { localModels: [] }, computer: comp, apps: { url, files, site: 'https://witbox.avitwil.io' },
    mainBot: b ? { id: b.id, name: b.name } : null,
    ...(local && pending() && marker.port ? { localUrl: `http://127.0.0.1:${marker.port}/setup?t=${marker.token}` } : {}),
  };
}

function finish() {
  const v = marker?.defaultModel;
  const created = seedMainBot();
  if (created || v) { // the model chosen in the wizard; with none chosen: Claude decides per task when it is signed in, else the first model that can run a bot
    const claude = claudeauth.current(), pick = v && (v === 'auto' ? claude.loggedIn : botModels().some((m) => m.id === v)) ? v : claude.loggedIn ? 'auto' : (botModels().find((m) => m.engine !== 'claude') || {}).id;
    if (pick) applyModel(pick);
  }
  marker = { done: true, doneAt: Date.now(), steps: marker?.steps || {} }; saveMarker(); // the token is gone with the old marker
  emit('settings'); emit('bots');
  setImmediate(closeLocal);
}

/** /api/setup/… — through the app, the unix socket (`witbox setup`) or the wizard's own listener. */
export async function api(req, res, url, { json, readJson }) {
  const p = url.pathname.replace(/^\/api\/setup/, '') || '/', M = req.method;
  try {
    if (p === '/' && M === 'GET') return json(res, 200, await view(!req.headers['x-forwarded-for']));
    if (M !== 'POST') return json(res, 404, { error: 'not found' });
    const b = await readJson(req);
    const memo = (id, s) => { marker ||= { done: true, steps: {} }; (marker.steps ||= {})[id] = s; saveMarker(); };
    if (p === '/profile') {
      if (b.language === 'he' || b.language === 'en') { state.settings.language = b.language; if (!state.settings.voiceLang || /^(he-IL|en-US)$/.test(state.settings.voiceLang)) state.settings.voiceLang = b.language === 'en' ? 'en-US' : 'he-IL'; }
      if (typeof b.userName === 'string') state.settings.userName = b.userName.replace(/[\r\n"]/g, ' ').trim().slice(0, 60);
      if (typeof b.bugReports === 'boolean') (await import('./bugs.mjs')).setSettings({ enabled: b.bugReports, asked: true });
      save(); emit('settings'); if (b.done !== false) memo('profile', 'done');
    } else if (p === '/step') {
      if (!STEPS.includes(b.id) || !['skipped', 'done', 'todo'].includes(b.state)) throw fail(en() ? 'unknown step' : 'שלב לא מוכר');
      memo(b.id, b.state);
    } else if (p === '/model') {
      const id = String(b.model || '');
      if (id === 'auto') { if (!(await claudeauth.status()).loggedIn) throw fail(en() ? 'Automatic choice needs the Claude subscription.' : 'בחירה אוטומטית צריכה את המנוי של Claude.'); }
      else if (!botModels().some((m) => m.id === id)) throw fail(en() ? 'Unknown model, or one that cannot run a bot.' : 'מודל לא מוכר, או כזה שלא יכול להריץ בוט.');
      if (mainBot()) applyModel(id); else { marker ||= { done: true, steps: {} }; marker.defaultModel = id; saveMarker(); }
    } else if (p === '/computer') {
      const C = vm.BACKEND === 'containers', cores = os.cpus().length, mem = Math.round(os.totalmem() / 2 ** 30), set = {};
      if (b.cpus != null) { const n = Math.round(Number(b.cpus)); if (!(n >= 1 && n <= cores)) throw fail(en() ? `cpus must be 1-${cores}` : `מספר הליבות חייב להיות בין 1 ל-${cores}`); set[C ? 'CONTAINER_CPUS' : 'VM_CPUS'] = n; }
      if (b.memGb != null) { const n = Math.round(Number(b.memGb)); if (!(n >= 1 && n <= mem)) throw fail(en() ? `memGb must be 1-${mem}` : `הזיכרון (memGb) חייב להיות בין 1 ל-${mem} GB`); set[C ? 'CONTAINER_MEM_GB' : 'VM_RAM_GB'] = n; }
      if (Object.keys(set).length) setConfig(set);
    } else if (p === '/computer/build') buildComputer({ force: b.force === true });
    else if (p === '/finish') {
      const v = await view(false);
      if (!v.providers.working) throw fail(en() ? 'Connect at least one model provider first: without one the bots cannot answer.' : 'קודם מחברים לפחות ספק מודלים אחד: בלי זה הבוטים לא יכולים לענות.');
      finish();
      return json(res, 200, { ...(await view(false)), finished: true });
    } else return json(res, 404, { error: 'not found' });
    return json(res, 200, await view(!req.headers['x-forwarded-for']));
  } catch (e) { if (e.status) return json(res, e.status, { error: String(e.message) }); throw e; }
}

// ---- the wizard's own listener (fresh installs only) ------------------------------------------------------------------
const STATIC = { '/setup': 'setup.html', '/setup.js': 'setup.js', '/setup.css': 'setup.css', '/app.css': 'app.css', '/duet.css': 'duet.css', '/duet.js': 'duet.js', '/ui.js': 'ui.js', '/providers.js': 'providers.js', '/qr.mjs': 'qr.mjs', '/assets/icon-96.png': '../assets/icon-96.png', '/assets/icon-192.png': '../assets/icon-192.png' };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png' };
const ALLOWED_API = /^\/api\/(setup(\/[a-z/]*)?|providers(\/[\w./:-]*)?|net|claude(\/login(\/code)?)?)$/;
const HEAD = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" };
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
let local = null;
function closeLocal() { const s = local; local = null; if (!s) return; s.close(); s.closeAllConnections?.(); console.log('setup: finished, the local setup address is closed'); }

/** Called once the server listens. api(req, res, url): the app's API; allModels(): the app's flat model list. */
export function start(h) {
  hooks = { ...hooks, ...h };
  if (!pending()) return;
  const cookie = crypto.createHmac('sha256', marker.token).update('witbox-setup-cookie').digest('hex'); // never the token itself; the same after a restart, so an open wizard carries on
  const deny = (res, code, text) => { res.writeHead(code, { ...HEAD, 'content-type': 'text/plain; charset=utf-8' }); res.end(text); };
  const srv = http.createServer(async (req, res) => {
    try {
      const port = srv.address()?.port, host = req.headers.host;
      if (!pending()) return deny(res, 403, 'WitBox setup is finished.');
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return deny(res, 403, 'WitBox setup: wrong address.');
      if (req.headers.origin && req.headers.origin !== 'http://' + host) return deny(res, 403, 'WitBox setup: wrong origin.');
      const url = new URL(req.url, 'http://x'), M = req.method;
      if (url.pathname === '/setup' && M === 'GET' && url.searchParams.has('t')) {
        if (!same(url.searchParams.get('t'), marker.token)) return deny(res, 403, 'WitBox setup: this link is not valid. Run `witbox setup url` on the server for the current one.');
        res.writeHead(303, { ...HEAD, location: '/setup', 'set-cookie': `wbsetup=${cookie}; HttpOnly; SameSite=Strict; Path=/` }); return res.end();
      }
      const got = /(?:^|;\s*)wbsetup=([0-9a-f]{64})(?:;|$)/.exec(req.headers.cookie || '');
      if (!got || !same(got[1], cookie)) return deny(res, 403, 'WitBox setup: open the link the installer printed (or run `witbox setup url` on the server).');
      if (url.pathname.startsWith('/api/')) {
        if (!ALLOWED_API.test(url.pathname)) return deny(res, 404, 'not found');
        if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(M)) return deny(res, 405, 'method not allowed');
        for (const k of Object.keys(HEAD)) res.setHeader(k, HEAD[k]);
        return await hooks.api(req, res, url); // the app's own handler: it requires X-CB on everything but GET
      }
      if (M !== 'GET' && M !== 'HEAD') return deny(res, 405, 'method not allowed');
      const f = STATIC[url.pathname]; if (!f) return deny(res, 404, 'not found');
      const file = path.join(WEB, f); let body; try { body = fs.readFileSync(file); } catch { return deny(res, 404, 'not found'); }
      res.writeHead(200, { ...HEAD, 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'content-length': body.length }); res.end(M === 'HEAD' ? undefined : body);
    } catch (e) { console.error('setup listener', req.method, String(req.url).split('?')[0], e.message); if (!res.headersSent) deny(res, 500, 'error'); else res.end(); }
  });
  srv.on('upgrade', (req, socket) => socket.destroy()); // no websockets here: the wizard asks again every two seconds
  srv.on('error', (e) => console.error('setup: the local setup address could not be opened:', e.message));
  srv.listen(Number(process.env.WITBOX_SETUP_PORT) || 0, '127.0.0.1', () => { // loopback only; a random free port
    local = srv; marker.port = srv.address().port; saveMarker();
    console.log(`setup: a fresh install. The setup wizard is at http://127.0.0.1:${marker.port}/setup (on this machine only; the full link with its key: witbox setup url)`);
  });
}
