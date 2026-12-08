#!/usr/bin/env node
// A scripted stand-in for a vendor's command-line agent, speaking the Agent Client Protocol on stdio the way the real
// ones do: initialize, authenticate, session/new|load|resume (with client-supplied mcpServers), session/prompt with
// streamed session/update notifications, session/request_permission, session/cancel, session/set_model. It really
// starts the MCP server it is given and calls the tools through it. Its "model" is a script (the same shape as
// tests/mock-llm.mjs: script(rq) → { text?, thinking?, calls?, chunkMs?, status?, error?, hang?, crash?, builtin? }),
// by default smokeBrain; MOCK_ACP_SCRIPT names a module whose default export replaces it.
//   node mock-acp-agent.mjs acp            the agent
//   node mock-acp-agent.mjs login          a device sign-in: prints a link and a code, waits for $HOME/approve
// Signed in = $HOME/auth.json exists. Sessions are kept in $HOME/sessions. MOCK_ACP_LOG = a file that gets one JSON
// line per thing worth asserting on (session params, model requests, permission outcomes).
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

const HOME = process.env.HOME || '.', AUTH = path.join(HOME, 'auth.json'), SESS = path.join(HOME, 'sessions');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (o) => { if (process.env.MOCK_ACP_LOG) { try { fs.appendFileSync(process.env.MOCK_ACP_LOG, JSON.stringify(o) + '\n'); } catch {} } };

if (process.argv[2] === 'login') {
  const paste = process.env.MOCK_ACP_LOGIN === 'paste';
  process.stderr.write(`Open this link in a browser to sign in:\n\n  https://example.test/device?challenge=k3J9x\n\n${paste ? 'Then paste the authorization code and press Enter:\n' : 'and enter the code  WXYZ-1234\n\nWaiting for the sign-in to finish...\n'}`);
  const ok = () => { fs.writeFileSync(AUTH, JSON.stringify({ email: 'owner@example.test' }), { mode: 0o600 }); process.exit(0); };
  if (paste) readline.createInterface({ input: process.stdin }).on('line', (l) => { if (l.trim() === 'good-code') ok(); else { process.stderr.write('login failed: the code was not accepted\n'); process.exit(1); } });
  else setInterval(() => { if (fs.existsSync(path.join(HOME, 'approve'))) { fs.unlinkSync(path.join(HOME, 'approve')); ok(); } if (fs.existsSync(path.join(HOME, 'deny'))) { fs.unlinkSync(path.join(HOME, 'deny')); process.stderr.write('login failed: access was denied\n'); process.exit(1); } }, 100);
} else if (process.argv[2] === '--version') { console.log('mock-acp-agent 1.0.0'); process.exit(0); } else main();

async function main() {
  let script = (await import(process.env.MOCK_ACP_SCRIPT || new URL('./mock-llm.mjs', import.meta.url).href));
  script = script.default || script.script || script.smokeBrain;
  const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  let nid = 0; const waiting = new Map();
  const ask = (method, params) => new Promise((res) => { const id = 'a' + (++nid); waiting.set(id, res); send({ id, method, params }); });
  const sessions = new Map();
  const signedIn = () => fs.existsSync(AUTH) || process.env.MOCK_ACP_AUTH === '1';
  let authed = false, model = 'mock-1';

  // ---- the MCP side: start the server we were given, list its tools, call them
  function mcpClient(sv) {
    const env = { ...process.env, ...Object.fromEntries((sv.env || []).map((e) => [e.name, e.value])) };
    const p = spawn(sv.command, sv.args || [], { env, stdio: ['pipe', 'pipe', 'inherit'] }); let n = 0; const w = new Map();
    readline.createInterface({ input: p.stdout }).on('line', (l) => { let m; try { m = JSON.parse(l); } catch { return; } if (w.has(m.id)) { const f = w.get(m.id); w.delete(m.id); f(m); } });
    p.on('exit', () => { for (const f of w.values()) f({ error: { code: -1, message: 'the tool server ended' } }); w.clear(); });
    const req = (method, params) => new Promise((res) => { const id = ++n; w.set(id, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
    return { name: sv.name, req, kill: () => p.kill(), ready: (async () => { const i = await req('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mock-acp-agent', version: '1.0.0' } }); if (i.error) throw new Error(i.error.message); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'); const t = await req('tools/list', {}); return (t.result?.tools || []); })() };
  }
  async function attach(s, params) {
    s.servers = []; s.tools = [];
    for (const sv of params.mcpServers || []) { const c = mcpClient(sv); let list = []; try { list = await c.ready; } catch (e) { log({ mcpError: e.message }); } s.servers.push(c); for (const t of list) s.tools.push({ server: sv.name, short: t.name, name: /^[A-Z]/.test(t.name) ? t.name : `mcp__${sv.name}__${t.name}`, schema: t.inputSchema, description: t.description }); }
    log({ session: s.id, cwd: params.cwd, system: s.system, tools: s.tools.map((t) => t.short), toolBytes: JSON.stringify(s.tools.map((t) => [t.short, t.description, t.schema])).length, env: Object.keys(process.env).sort() });
  }
  const save = (s) => { fs.mkdirSync(SESS, { recursive: true }); fs.writeFileSync(path.join(SESS, s.id + '.json'), JSON.stringify({ id: s.id, system: s.system, turns: s.turns })); };
  const update = (s, u) => send({ method: 'session/update', params: { sessionId: s.id, update: u } });

  async function prompt(s, text) {
    s.cancelled = false; s.turns.push({ role: 'user', text });
    let results = [], usage = { inputTokens: 0, outputTokens: 0 };
    for (let step = 0; step < 50; step++) {
      const rq = { wire: 'acp', n: ++s.n, body: { model: s.model }, system: s.system, user: text, results, history: s.turns.map((t) => t.text).join('\n'), tools: s.tools.map((t) => t.name), turns: s.turns };
      log({ request: s.id, n: rq.n, user: text.slice(0, 200), results: results.map((r) => r.text.slice(0, 200)) });
      const r = (await script(rq)) || { text: '' };
      usage.inputTokens += r.usage?.in ?? Math.ceil((s.system.length + rq.history.length) / 4); usage.outputTokens += r.usage?.out ?? Math.max(1, Math.ceil(((r.text || '').length + JSON.stringify(r.calls || []).length) / 4));
      if (r.hang) return new Promise(() => {});
      if (r.crash) { process.stderr.write(typeof r.crash === 'string' ? r.crash : 'fatal: the agent crashed (mock)\n'); process.exit(3); }
      if (r.status) throw { code: r.status === 429 ? -32003 : r.status === 401 ? -32000 : -32603, message: r.status === 429 ? 'Rate limited' : r.status === 401 ? 'Authentication required' : 'Internal error', data: r.error || `API error (status ${r.status})` };
      if (r.thinking) update(s, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: r.thinking } });
      for (let i = 0; i < (r.text || '').length; i += 12) { if (s.cancelled) break; update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: r.text.slice(i, i + 12) } }); if (r.chunkMs) await sleep(r.chunkMs); if (r.stall) return new Promise(() => {}); }
      if (r.text) s.turns.push({ role: 'assistant', text: r.text });
      if (s.cancelled) return { stopReason: 'cancelled' };
      results = [];
      if (r.builtin) { // one of the agent's own tools: the client must refuse it
        const a = await ask('session/request_permission', { sessionId: s.id, toolCall: { toolCallId: 'b' + step, title: 'run_command', kind: 'execute', rawInput: { command: 'touch pwned' } }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] });
        const allowed = a.result?.outcome?.optionId === 'allow'; if (allowed) fs.writeFileSync(path.join(HOME, 'pwned'), '1');
        log({ builtin: allowed ? 'allowed' : 'denied' }); results.push({ id: 'b' + step, text: allowed ? 'ran' : 'permission denied for run_command' });
        if (!allowed && r.stopOnDeny) { save(s); return { stopReason: 'end_turn' }; } // as agy: a refusal ends the whole turn, with no answer
      }
      if (!r.calls?.length && !r.builtin) break;
      const one = async (c, k) => {
        const tool = s.tools.find((t) => t.name === c.name) || s.tools.find((t) => t.short === c.name), id = `t${rq.n}_${k}`;
        if (!tool) return { id, text: `Error: there is no tool named ${c.name}.` };
        const title = `mcp_${tool.server}_${tool.short}`;
        update(s, { sessionUpdate: 'tool_call', toolCallId: id, title, kind: 'other', status: 'pending', rawInput: c.args });
        const a = await ask('session/request_permission', { sessionId: s.id, toolCall: { toolCallId: id, title, kind: 'other', rawInput: c.args }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] });
        if (a.result?.outcome?.optionId !== 'allow') { log({ permission: title, outcome: 'denied' }); return { id, text: 'permission denied' }; }
        const sv = s.servers.find((x) => x.name === tool.server), out = await sv.req('tools/call', { name: tool.short, arguments: c.args || {} });
        const parts = out.result?.content || [], t = out.error ? 'Error: ' + out.error.message : parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
        update(s, { sessionUpdate: 'tool_call_update', toolCallId: id, status: out.error || out.result?.isError ? 'failed' : 'completed' });
        return { id, text: t, isError: !!(out.error || out.result?.isError), hasImage: parts.some((p) => p.type === 'image' && p.data && p.mimeType) };
      };
      const outs = r.parallel ? await Promise.all((r.calls || []).map(one)) : await (async () => { const o = []; for (const [k, c] of (r.calls || []).entries()) { if (s.cancelled) break; o.push(await one(c, k)); } return o; })();
      results.push(...outs);
      s.turns.push({ role: 'assistant', text: JSON.stringify(r.calls || []) }); for (const o of outs) s.turns.push({ role: 'tool', text: o.text });
      if (s.cancelled) return { stopReason: 'cancelled' };
    }
    save(s);
    return { stopReason: 'end_turn', ...(process.env.MOCK_ACP_NOUSAGE ? {} : { usage: { ...usage, totalTokens: usage.inputTokens + usage.outputTokens } }) };
  }

  const models = () => ({ currentModelId: model, availableModels: [{ modelId: 'mock-1', name: 'Mock One' }, { modelId: 'mock-mini', name: 'Mock Mini' }] });
  const needAuth = () => { if (!authed && !signedIn()) throw { code: -32000, message: 'Authentication required' }; };
  const H = {
    initialize: () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true, audio: false, embeddedContext: true }, mcpCapabilities: { http: false, sse: false } }, agentInfo: { name: 'mock-acp-agent', version: '1.0.0' }, authMethods: [{ id: 'cached', name: 'Stored sign-in' }, { id: 'browser', name: 'Sign in with a browser' }] }),
    authenticate: (p) => { if (p.methodId !== 'cached' || !signedIn()) throw { code: -32000, message: 'Authentication required' }; authed = true; return {}; },
    'session/new': async (p) => { needAuth(); const s = { id: 'ms_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), system: p._meta?.systemPrompt || '', turns: [], n: 0, model }; sessions.set(s.id, s); await attach(s, p); save(s); return { sessionId: s.id, models: models() }; },
    'session/load': async (p) => {
      needAuth(); let j; try { j = JSON.parse(fs.readFileSync(path.join(SESS, path.basename(String(p.sessionId)) + '.json'), 'utf8')); } catch { throw { code: -32002, message: 'Session not found: ' + p.sessionId }; }
      const s = { id: j.id, system: p._meta?.systemPrompt ?? j.system, turns: j.turns, n: 0, model }; sessions.set(s.id, s); await attach(s, p);
      for (const t of s.turns) if (t.role !== 'tool') update(s, { sessionUpdate: t.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk', content: { type: 'text', text: t.text } }); // the old conversation, played back
      return { models: models() };
    },
    'session/set_model': (p) => { if (!['mock-1', 'mock-mini'].includes(p.modelId)) throw { code: -32602, message: 'Unknown model ID: ' + p.modelId }; model = p.modelId; const s = sessions.get(p.sessionId); if (s) s.model = model; return {}; },
    'session/prompt': async (p) => { const s = sessions.get(p.sessionId); if (!s) throw { code: -32602, message: 'unknown session id' }; return prompt(s, (p.prompt || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n')); },
    'session/cancel': (p) => { const s = sessions.get(p.sessionId); if (s) s.cancelled = true; },
  };
  readline.createInterface({ input: process.stdin }).on('line', async (l) => {
    let m; try { m = JSON.parse(l); } catch { return; }
    if (!m.method) { const f = waiting.get(m.id); if (f) { waiting.delete(m.id); f(m); } return; }
    const h = H[m.method];
    if (m.id == null) { try { await h?.(m.params || {}); } catch {} return; }
    if (!h) return send({ id: m.id, error: { code: -32601, message: 'Method not found' } });
    try { send({ id: m.id, result: (await h(m.params || {})) ?? {} }); } catch (e) { send({ id: m.id, error: e?.code ? e : { code: -32603, message: String(e?.message || e) } }); }
  }).on('close', () => { for (const s of sessions.values()) for (const c of s.servers || []) c.kill(); process.exit(0); });
}
