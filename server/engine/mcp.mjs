// The tool endpoint: an MCP server through which an external agent (a vendor's command-line agent, see acp.mjs) uses
// a bot's tools. The agent starts mcp-stdio.mjs as a stdio MCP server; that shim connects back here over a unix
// socket and shows the token of its run, and from then on this file speaks MCP (JSON-RPC 2.0, one message per line)
// to the agent directly: initialize, tools/list, tools/call, ping. A token is random, belongs to one run of one bot,
// reaches only that run's tools, dies with the run, and is never logged.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SHIM = fileURLToPath(new URL('./mcp-stdio.mjs', import.meta.url));
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const runs = new Map(); // sha256(token) → { name, list(), call(name, args), conns:Set }
let server = null, sockPath = '', listening = null;
const digest = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

function serve(dir) {
  if (listening) return listening;
  // a unix socket path is limited to about 100 bytes: when the data folder is deeper than that, a private temp folder
  let d = dir; fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  if (Buffer.byteLength(path.join(d, 'mcp-000000.sock')) > 100) d = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-mcp-'));
  try { fs.chmodSync(d, 0o700); } catch {}
  sockPath = path.join(d, `mcp-${process.pid}.sock`);
  try { fs.unlinkSync(sockPath); } catch {}
  server = net.createServer(onConn);
  server.unref();
  listening = new Promise((res, rej) => { server.once('error', rej); server.listen(sockPath, () => { try { fs.chmodSync(sockPath, 0o600); } catch {} res(sockPath); }); });
  process.once('exit', () => { try { fs.unlinkSync(sockPath); } catch {} });
  return listening;
}

function onConn(c) {
  let buf = '', run = null, busy = Promise.resolve();
  const send = (m) => { if (!c.destroyed) c.write(JSON.stringify(m) + '\n'); };
  const hello = setTimeout(() => c.destroy(), 5000); // a connection that does not show a token at once is dropped
  c.setEncoding('utf8');
  c.on('error', () => {});
  c.on('close', () => { clearTimeout(hello); run?.conns.delete(c); });
  c.on('data', (d) => {
    buf += d; if (buf.length > 64e6) return c.destroy();
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { if (!run) return c.destroy(); send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      if (!run) {
        clearTimeout(hello);
        run = typeof m?.token === 'string' ? runs.get(digest(m.token)) : null; // looked up by hash: no comparison of secrets byte by byte
        if (!run) return c.destroy();
        run.conns.add(c); continue;
      }
      // answers leave in the order the requests came, except tool calls, which may overlap
      if (m.method === 'tools/call') handle(run, m, send); else busy = busy.then(() => handle(run, m, send));
    }
  });
}

async function handle(run, m, send) {
  const ok = (result) => m.id != null && send({ jsonrpc: '2.0', id: m.id, result });
  const no = (code, message) => m.id != null && send({ jsonrpc: '2.0', id: m.id, error: { code, message } });
  try {
    if (!runs.has(run.key)) return no(-32001, 'This run has ended.');
    if (m.method === 'initialize') return ok({ protocolVersion: PROTOCOLS.includes(m.params?.protocolVersion) ? m.params.protocolVersion : PROTOCOLS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: run.name, title: 'WitBox', version: '1.0.0' } });
    if (m.method === 'ping') return ok({});
    if (m.method === 'tools/list') return ok({ tools: run.list() });
    if (m.method === 'tools/call') {
      const name = String(m.params?.name || ''), args = m.params?.arguments && typeof m.params.arguments === 'object' ? m.params.arguments : {};
      try { const r = await run.call(name, args); return ok({ content: r.content?.length ? r.content : [{ type: 'text', text: '' }], isError: !!r.isError }); }
      catch (e) { return ok({ content: [{ type: 'text', text: e?.name === 'AbortError' ? 'This call was stopped by the user.' : 'Error: ' + (e?.message || e) }], isError: true }); }
    }
    if (m.method === 'resources/list') return ok({ resources: [] });
    if (m.method === 'resources/templates/list') return ok({ resourceTemplates: [] });
    if (m.method === 'prompts/list') return ok({ prompts: [] });
    if (m.id == null) return; // notifications (initialized, cancelled, …) need no answer
    no(-32601, 'Method not found: ' + m.method);
  } catch (e) { no(-32603, 'Internal error'); }
}

/**
 * Open the endpoint for one run. list() → [{ name, description, inputSchema }], call(name, args) → an MCP result
 * ({ content, isError }). → { server: how an agent starts it ({ name, command, args, env }), token, close() }.
 * `dir` is where the socket lives (a private folder of the data directory).
 */
export async function open({ name = 'bot', dir, list, call }) {
  const sock = await serve(dir);
  const token = crypto.randomBytes(32).toString('base64url'), key = digest(token);
  const run = { key, name, list, call, conns: new Set() };
  runs.set(key, run);
  return {
    token,
    server: { name, command: process.execPath, args: [SHIM], env: { WITBOX_MCP_SOCK: sock, WITBOX_MCP_TOKEN: token } },
    close() { runs.delete(key); for (const c of run.conns) c.destroy(); },
  };
}
export const _test = { get sock() { return sockPath; }, runs };
