// A child process spoken to in JSON-RPC 2.0 over its stdio, one message per line — what both the Agent Client
// Protocol and Codex's app-server use. The process runs in its own process group, so stopping it stops what it started.
import { spawn } from 'node:child_process';

// Every child started here leads its own process group; when the server itself ends, those groups are ended with it.
const groups = new Set();
process.on('exit', () => { for (const pid of groups) { try { process.kill(-pid, 'SIGKILL'); } catch {} } });
export const track = (p) => { if (p.pid) { groups.add(p.pid); p.on('exit', () => groups.delete(p.pid)); } return p; };

export class RpcError extends Error { constructor(e) { super(String(e?.message || 'error')); this.name = 'RpcError'; this.code = e?.code ?? 0; this.data = e?.data; } }

/**
 * start(launch(…) of common.mjs: { cmd, args, opts: { cwd, env }, sandboxed }, { onNotify(msg), onRequest(msg) → result | throws, onActivity() }) →
 * { request(method, params, ms?), notify(method, params), kill(), exited: Promise<{ code, signal }>, stderr(), pid, alive }
 */
export function start({ cmd, args, opts: { cwd, env }, sandboxed }, { onNotify = () => {}, onRequest = async () => { throw new RpcError({ code: -32601, message: 'Method not found' }); }, onActivity = () => {} } = {}) {
  const p = track(spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true }));
  let n = 0, buf = '', err = '', alive = true; const waiting = new Map();
  const write = (m) => { if (alive && p.stdin.writable) p.stdin.write(JSON.stringify(m) + '\n'); };
  p.stdin.on('error', () => {});
  p.stderr.setEncoding('utf8'); p.stderr.on('data', (d) => { err = (err + d).slice(-6000); onActivity(); });
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    buf += d; onActivity();
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line || line[0] !== '{') continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.method && m.id != null) Promise.resolve().then(() => onRequest(m)).then((result) => write({ jsonrpc: '2.0', id: m.id, result: result ?? {} }), (e) => write({ jsonrpc: '2.0', id: m.id, error: { code: e?.code || -32603, message: String(e?.message || e) } }));
      else if (m.method) { try { onNotify(m); } catch {} }
      else if (waiting.has(m.id)) { const w = waiting.get(m.id); waiting.delete(m.id); clearTimeout(w.t); if (m.error) w.rej(new RpcError(m.error)); else w.res(m.result); }
    }
  });
  const exited = new Promise((res) => {
    const end = (code, signal) => { if (!alive) return; alive = false; for (const w of waiting.values()) { clearTimeout(w.t); w.rej(Object.assign(new Error('the process ended' + (code ? ` (exit ${code})` : signal ? ` (${signal})` : '')), { name: 'ExitError', exitCode: code, signal })); } waiting.clear(); res({ code, signal }); };
    p.on('exit', end); p.on('error', (e) => { err += '\n' + e.message; end(e.code === 'ENOENT' ? 127 : 1, null); });
  });
  const signal = (s) => { try { process.kill(-p.pid, s); } catch { try { p.kill(s); } catch {} } };
  return {
    pid: p.pid, exited, get alive() { return alive; }, stderr: () => err.replace(/\x1b\[[0-9;]*m/g, ''),
    request(method, params, ms = 0) {
      if (!alive) return Promise.reject(Object.assign(new Error('the process ended'), { name: 'ExitError' }));
      const id = ++n;
      return new Promise((res, rej) => { waiting.set(id, { res, rej, t: ms ? setTimeout(() => { waiting.delete(id); rej(Object.assign(new Error(`no answer to ${method}`), { name: 'TimeoutError' })); }, ms) : null }); write({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }); });
    },
    notify(method, params) { write({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) }); },
    // the whole process group: first asked to end, then ended
    // In the box the group is bubblewrap alone, and ending it ends everything inside at once (SIGKILL, by the
    // kernel): the agent is first given a moment to see its input close and leave by itself.
    kill() { if (!alive) return; try { p.stdin.end(); } catch {} const term = () => { if (alive) signal('SIGTERM'); }; if (sandboxed) setTimeout(term, 300).unref?.(); else term(); const t = setTimeout(() => signal('SIGKILL'), 1500); t.unref?.(); exited.then(() => clearTimeout(t)); },
  };
}
