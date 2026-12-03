// The Claude sign-in of this server: who is signed in, how, and when the sign-in ends.
// A regular claude.ai sign-in ends after a few weeks whether or not it is used; the owner is warned ahead of time.
// The alternative is a one-year token (`witbox login --year`), kept in data/claude.env and loaded here at startup;
// with it the connectors of the Claude account are not available.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ROOT, DATA, state, emit } from './store.mjs';
import * as devices from './devices.mjs';

const ENVF = path.join(DATA, 'claude.env');
try { // KEY=value lines; only the two names the runtime reads for a long-lived sign-in
  for (const l of fs.readFileSync(ENVF, 'utf8').split('\n')) { const m = /^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)=(.+)$/.exec(l.trim()); if (m) process.env[m[1]] = m[2]; }
} catch {}

const bin = () => { try { const d = path.join(ROOT, 'server/node_modules/@anthropic-ai'); const p = fs.readdirSync(d).find((x) => x.startsWith('claude-agent-sdk-linux')); return p ? path.join(d, p, 'claude') : null; } catch { return null; } };
let cache = { t: 0, v: { loggedIn: null } }, warned = '';

export const current = () => cache.v;
export function status({ fresh = false } = {}) {
  if (!fresh && Date.now() - cache.t < 10 * 60000) return Promise.resolve(cache.v);
  return new Promise((res) => {
    const b = bin(); if (!b) return res(cache.v);
    execFile(b, ['auth', 'status'], { timeout: 30000, env: process.env }, (err, out) => {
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
export function start() { setTimeout(tick, 40000); setInterval(tick, 24 * 3600000).unref?.(); }
