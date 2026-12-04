// The Claude sign-in of this server: who is signed in, how, and when the sign-in ends.
// A regular claude.ai sign-in ends after a few weeks whether or not it is used; the owner is warned ahead of time.
// The alternative is a one-year token (`witbox login --year`), kept in data/claude.env and loaded here at startup;
// with it the connectors of the Claude account are not available.
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { ROOT, DATA, state, emit } from './store.mjs';
import * as devices from './devices.mjs';
import { guard } from './safe.mjs';

const ENVF = path.join(DATA, 'claude.env');
try { // KEY=value lines; only the two names the runtime reads for a long-lived sign-in
  for (const l of fs.readFileSync(ENVF, 'utf8').split('\n')) { const m = /^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)=(.+)$/.exec(l.trim()); if (m) process.env[m[1]] = m[2]; }
} catch {}

const bin = () => { try { const d = path.join(ROOT, 'server/node_modules/@anthropic-ai'); const p = fs.readdirSync(d).find((x) => x.startsWith('claude-agent-sdk-linux')); return p ? path.join(d, p, 'claude') : null; } catch { return null; } };
let cache = { t: 0, v: { loggedIn: null } }, warned = '';

// Claude Code's own opt-outs (the same as the engine's, engine/claude.mjs): no telemetry, no error reports.
const QUIET = { DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
export const current = () => cache.v;
export function status({ fresh = false } = {}) {
  if (!fresh && Date.now() - cache.t < 10 * 60000) return Promise.resolve(cache.v);
  return new Promise((res) => {
    const b = bin(); if (!b) return res(cache.v);
    execFile(b, ['auth', 'status'], { timeout: 30000, env: { ...process.env, ...QUIET } }, (err, out) => {
      let j = {}; try { j = JSON.parse(out); } catch {}
      const mode = process.env.CLAUDE_CODE_OAUTH_TOKEN ? 'token' : process.env.ANTHROPIC_API_KEY ? 'apikey' : j.authMethod === 'claude.ai' ? 'login' : j.authMethod || null;
      const v = { loggedIn: !!j.loggedIn, mode, email: j.email || '', plan: j.subscriptionType || '', expiresAt: mode === 'login' && j.loginExpiresAt ? Date.parse(j.loginExpiresAt) : null, connectors: mode === 'login' };
      v.daysLeft = v.expiresAt ? Math.floor((v.expiresAt - Date.now()) / 86400000) : null;
      const changed = JSON.stringify(v) !== JSON.stringify(cache.v); cache = { t: Date.now(), v }; if (changed) emit('claude', { claude: v });
      res(v);
    });
  });
}

// Once a day: a notification ten days before the sign-in ends, again two days before, and when it has ended.
async function tick() {
  const v = await status({ fresh: true }); const en = state.settings.language === 'en';
  const stage = !v.loggedIn ? 'out' : v.daysLeft != null && v.daysLeft <= 2 ? 'd2' : v.daysLeft != null && v.daysLeft <= 10 ? 'd10' : '';
  const key = stage + ':' + (v.expiresAt || ''); if (!stage || warned === key || v.loggedIn === null) return; warned = key;
  devices.notify({ botId: '', botName: 'WitBox', priority: stage === 'd10' ? 'normal' : 'high', url: '/#/settings/models',
    title: stage === 'out' ? (en ? 'The Claude sign-in has ended' : 'ההתחברות ל-Claude פגה') : (en ? `The Claude sign-in ends in ${v.daysLeft} days` : `ההתחברות ל-Claude תפוג בעוד ${v.daysLeft} ימים`),
    body: en ? 'On the server machine run: witbox login' : 'במחשב השרת מריצים: witbox login' });
}

// ---- sign in from the app (the setup wizard, Settings → Providers, `witbox setup model`) --------------------------
// `claude auth login` works without a terminal: it prints a link, the owner approves in any browser, the page shows a
// code, and the program reads that code from its standard input. This relays the three: the link out, the code in,
// the result out. Nothing of it is logged; the code goes to the waiting program and nowhere else.
let lg = null; // { state: waiting|done|failed|expired, url, error, expiresAt, proc, sent }
const pubLogin = () => (lg ? { state: lg.state, url: lg.url || '', code: null, needsCode: lg.state === 'waiting', sent: !!lg.sent, expiresAt: lg.expiresAt, error: lg.error || null } : { state: 'idle', error: null });
export const loginState = () => pubLogin();
export function loginCancel() { if (lg?.state === 'waiting') { lg.state = 'idle'; try { lg.proc.kill('SIGKILL'); } catch {} } lg = null; return pubLogin(); }
export function login() {
  if (lg?.state === 'waiting' && Date.now() < lg.expiresAt) return Promise.resolve(pubLogin());
  loginCancel();
  const b = bin(); if (!b) return Promise.reject(Object.assign(new Error('the Claude runtime is not installed on this server'), { status: 400 }));
  // the server's own long-lived token must not answer for the new sign-in; and no browser is opened on the server machine
  const env = { ...process.env, ...QUIET, BROWSER: '/bin/false' }; delete env.CLAUDE_CODE_OAUTH_TOKEN; delete env.ANTHROPIC_API_KEY; delete env.DISPLAY; delete env.WAYLAND_DISPLAY;
  const p = spawn(b, ['auth', 'login'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const me = (lg = { state: 'waiting', url: '', error: null, expiresAt: Date.now() + 10 * 60000, proc: p, sent: false });
  let out = '';
  return new Promise((res, rej) => {
    const give = () => (me.url ? res(pubLogin()) : rej(Object.assign(new Error('the sign-in could not be started' + (me.error ? ': ' + me.error : '')), { status: 400 })));
    const first = setTimeout(() => { if (!me.url) { me.state = 'failed'; me.error = 'no sign-in link was printed'; try { p.kill('SIGKILL'); } catch {} } give(); }, 25000);
    const timer = setTimeout(() => { if (me.state === 'waiting') { me.state = 'expired'; try { p.kill('SIGKILL'); } catch {} } }, 10 * 60000); timer.unref?.();
    const on = (d) => { out = (out + d).slice(-8000); if (!me.url) { const u = /https:\/\/\S*oauth\S+/.exec(out); if (u) { me.url = u[0]; clearTimeout(first); give(); } } };
    p.stdout.on('data', on); p.stderr.on('data', on); p.stdin.on('error', () => {});
    p.on('error', (e) => { me.state = 'failed'; me.error = e.message; clearTimeout(first); give(); });
    p.on('close', async (code) => {
      clearTimeout(first); clearTimeout(timer); if (me.state !== 'waiting') return give();
      if (code === 0) {
        try { fs.rmSync(ENVF, { force: true }); } catch {} delete process.env.CLAUDE_CODE_OAUTH_TOKEN; // as `witbox login` does: the regular sign-in replaces a one-year token
        const v = await status({ fresh: true });
        if (v.loggedIn) me.state = 'done'; else { me.state = 'failed'; me.error = 'the sign-in finished, but nobody is signed in'; }
      } else { me.state = 'failed'; me.error = (out.split('\n').map((l) => l.trim()).filter((l) => l && !/^(Opening browser|If the browser|Paste code)/.test(l) && !/https?:\/\//.test(l)).pop() || 'the sign-in was not completed').slice(0, 300); }
      give();
    });
  });
}
/** The code the approval page showed: handed to the waiting program. */
export function loginCode(code) {
  const s = String(code || '').trim();
  if (lg?.state !== 'waiting') throw Object.assign(new Error('no sign-in is waiting for a code'), { status: 400 });
  if (!s || s.length > 4000 || /[\r\n]/.test(s)) throw Object.assign(new Error('the code is missing'), { status: 400 });
  lg.proc.stdin.write(s + '\n'); lg.sent = true;
  return pubLogin();
}

export function start() { const t = guard('claude sign-in check', tick); setTimeout(t, 40000); setInterval(t, 24 * 3600000).unref?.(); }
