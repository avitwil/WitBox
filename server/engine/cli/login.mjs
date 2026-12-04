// Sign-in for agents whose sign-in is a command that prints a link (and perhaps a code) and then waits: the command
// runs in the agent's own home, its output is read for the link and the code, and it keeps running until the owner
// has finished in the browser. Nothing of the sign-in passes through WitBox except that link and code.
import { spawn } from 'node:child_process';
import { track } from './rpc.mjs';

const URL_RX = /https?:\/\/[^\s"'<>]+/;
/**
 * start(launch(…) of common.mjs, { codeRx, needsCode, waitMs, expiresMs }) →
 * { url, code, needsCode, expiresAt, done: Promise<{ ok, error }>, submit(text), cancel() }; throws when no link appears.
 */
export function commandLogin({ cmd, args, opts: { env, cwd } }, { codeRx = /\b([A-Z0-9]{4}-[A-Z0-9]{4,6})\b/, needsCode = false, waitMs = 30000, expiresMs = 15 * 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = track(spawn(cmd, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: true }));
    let text = '', found = false, settled = false; const t0 = Date.now();
    const kill = () => { try { process.kill(-p.pid, 'SIGTERM'); } catch { try { p.kill(); } catch {} } };
    let fin; const done = new Promise((res) => { fin = res; });
    const clean = () => text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    const look = () => {
      if (found) return; const t = clean(), url = (URL_RX.exec(t) || [])[0]; if (!url) return;
      // the code, when there is one, is printed after the link: give it a moment
      setTimeout(() => { if (found) return; found = true; settled = true; const code = (codeRx.exec(clean().replace(url, '')) || [])[1] || null;
        resolve({ url: url.replace(/[.,)]+$/, ''), code, needsCode, expiresAt: t0 + expiresMs, done, submit: (s) => { try { p.stdin.write(String(s).trim() + '\n'); } catch {} }, cancel: kill }); }, 400);
    };
    for (const s of [p.stdout, p.stderr]) { s.setEncoding('utf8'); s.on('data', (d) => { text = (text + d).slice(-8000); look(); }); }
    p.stdin.on('error', () => {});
    p.on('error', (e) => { fin({ ok: false, error: e.message }); if (!settled) { settled = true; reject(e); } });
    p.on('exit', (code) => { fin({ ok: code === 0, error: code === 0 ? null : clean().trim().split('\n').filter(Boolean).slice(-1)[0] || `exit ${code}` }); if (!settled) { settled = true; reject(new Error(clean().trim().split('\n').slice(-2).join(' ') || 'the sign-in command ended without printing a link')); } });
    setTimeout(() => { if (!settled) { settled = true; kill(); reject(new Error('the sign-in command printed no link')); } }, waitMs);
    setTimeout(kill, expiresMs).unref?.();
  });
}
