// Engine-level tests of the CLI engine (server/engine/acp.mjs) and its tool endpoint (mcp.mjs) against the scripted
// stand-in agent of tests/mock-acp-agent.mjs: no vendor program is started, nothing is billed.
//   node tests/cli-engine.test.mjs [--only name-part]
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from '../server/node_modules/zod/index.js';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-cli-test-'));
process.env.WITBOX_DATA = path.join(TMP, 'data');
process.env.WITBOX_MOCK_ACP = fileURLToPath(new URL('./mock-acp-agent.mjs', import.meta.url));
process.env.SECRET_OF_THE_SERVER = 'must-not-leak'; process.env.OPENAI_API_KEY = 'sk-must-not-leak-000000';
const { run } = await import('../server/engine/acp.mjs');
const mcp = await import('../server/engine/mcp.mjs');
const { tryChain, engineFor, providerOf } = await import('../server/engine/index.mjs');
const { classify, ProviderError, explain } = await import('../server/engine/errors.mjs');
const { adapter } = await import('../server/engine/cli/index.mjs');
const providers = await import('../server/providers/store.mjs');
const { def, txt } = await import('../server/engine/tools.mjs');
const { homeOf } = await import('../server/engine/cli/common.mjs');

const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '';
let pass = 0, fail = 0; const failed = [];
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`.slice(0, 700)); };
const ok = (v, what) => { if (!v) throw new Error(what); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HOME = homeOf('mock'), AUTH = path.join(HOME, 'auth.json'), LOG = path.join(TMP, 'agent.log');
const signIn = (yes = true) => { if (yes) fs.writeFileSync(AUTH, '{}'); else fs.rmSync(AUTH, { force: true }); };
const agentLog = () => { try { return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
let nScript = 0;
// the agent's "model" for one test: a function, written to a module the agent imports
const script = (fn) => { const f = path.join(TMP, `script-${++nScript}.mjs`); fs.writeFileSync(f, 'export default ' + fn.toString() + ';\n'); return f; };
async function test(name, fn) {
  if (only && !name.includes(only)) return;
  signIn(true); fs.rmSync(LOG, { force: true });
  try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.stack || e).split('\n').slice(0, 4).join('\n       ')); }
}
const spec = (fn, o = {}) => ({ caps: { images: true, ctxWindow: 128000, toolTier: 'full' }, system: 'You are a test bot.', partial: true, persist: false, builtins: [], tools: [], toolServer: 'bot', cwd: TMP, ...o, env: undefined, target: { cli: 'mock', model: 'mock-1', label: 'Mock CLI', env: { MOCK_ACP_SCRIPT: script(fn), MOCK_ACP_LOG: LOG, ...o.env }, ...o.target } });
async function collect(h, into = []) { for await (const e of h) into.push(e); return into; }
const types = (ev) => ev.map((e) => e.type);
const result = (ev) => ev.find((e) => e.type === 'result');
const echo = (log = []) => def('echo', 'Echo the text back.', { text: z.string() }, async (a) => { log.push(a); return txt('echo:' + a.text); });
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

console.log('CLI engine (mock ACP agent)');
await test('a turn: streamed text, thinking, usage, the system prompt, a clean environment', async () => {
  const ev = await collect(run(spec(() => ({ text: 'Hello there, this is a streamed answer.', thinking: 'hm', usage: { in: 900, out: 40 } }), { prompt: 'hi', effort: 'low' })));
  const t = types(ev);
  eq(t[0], 'init', 'first event'); ok(ev[0].sessionId, 'session id');
  ok(t.includes('thinking') && t.includes('text_start'), 'thinking and text_start');
  ok(ev.filter((e) => e.type === 'text_delta').length > 1, 'several deltas');
  eq(ev.find((e) => e.type === 'assistant').text, 'Hello there, this is a streamed answer.', 'assistant text');
  const r = result(ev);
  eq([r.ok, r.subtype, r.isError, r.text, r.costUsd], [true, 'success', false, 'Hello there, this is a streamed answer.', null], 'result');
  eq(r.usage, { in: 900, out: 40, cacheRead: 0, cacheWrite: 0 }, 'usage');
  const s = agentLog().find((l) => l.session);
  eq(s.system, 'You are a test bot.', 'system prompt reached the agent');
  ok(!s.env.includes('SECRET_OF_THE_SERVER') && !s.env.includes('OPENAI_API_KEY') && !s.env.includes('WITBOX_DATA'), 'the agent sees none of the server\'s environment: ' + s.env.join(','));
  eq(fs.statSync(HOME).mode & 0o777, 0o700, 'the agent home is private');
});

await test('an agent that stops with no answer after a refused built-in: an "empty" failure that fails over, naming the tool', async () => {
  let err = null; try { await collect(run(spec(() => ({ builtin: true, stopOnDeny: true }), { prompt: 'go' }))); } catch (e) { err = e; }
  ok(err && err.kind === 'empty' && /refused a tool it does not allow \(run_command\)/.test(err.message), 'error: ' + (err && err.kind + ' ' + err.message));
  ok(!fs.existsSync(path.join(HOME, 'pwned')), 'the built-in did not run');
});

await test('agy: our tools are accepted by name or through its generic call_mcp_tool; its own tools are not', async () => {
  const agy = adapter('agy'), tools = ['team', 'echo'];
  ok(agy.ours({ title: 'mcp_bot_team' }, 'bot', tools), 'by name');
  ok(agy.ours({ title: 'call_mcp_tool', rawInput: { ServerName: 'bot', ToolName: 'team', Arguments: { op: 'list' } } }, 'bot', tools), 'through call_mcp_tool');
  ok(agy.ours({ title: 'mcp(bot/team)' }, 'bot', tools) && agy.ours({ title: 'bot/team' }, 'bot', tools), 'by its mcp(server/tool) title');
  ok(!agy.ours({ title: 'call_mcp_tool', rawInput: { ServerName: 'other', ToolName: 'team' } }, 'bot', tools), 'another server: refused');
  ok(!agy.ours({ title: 'call_mcp_tool', rawInput: { ServerName: 'bot', ToolName: 'run_command' } }, 'bot', tools), 'a tool we do not offer: refused');
  ok(!agy.ours({ title: 'run_command', rawInput: { command: 'ls' } }, 'bot', tools) && !agy.ours({ title: 'mcp(evil/team)' }, 'bot', tools), 'built-ins and other servers: refused');
});

await test('two tool calls through MCP: gate allow with updatedInput, gate deny, late memory, a refused built-in', async () => {
  const log = []; let late = ['[Memory — late] Dana likes ceramics'];
  const secret = def('secret', 'A secret.', { text: z.string() }, async () => txt('TOP'));
  const ev = await collect(run(spec((rq) => (rq.n === 1 ? { text: 'Working on it.', calls: [{ name: 'mcp__bot__echo', args: { text: 'one' } }] } : rq.n === 2 ? { calls: [{ name: 'mcp__bot__secret', args: { text: 'x' } }], builtin: true } : { text: 'done: ' + rq.results.map((x) => x.text).join('|') }), {
    prompt: 'go', tools: [echo(log), secret], builtins: ['Read'],
    gate: async (name, input) => (name === 'mcp__bot__secret' ? { behavior: 'deny', message: 'The user did not allow this.' } : { behavior: 'allow', updatedInput: { ...input, text: input.text + '!' } }),
    afterTool: () => late.shift() || '',
  })));
  const uses = ev.filter((e) => e.type === 'tool_use'), res = ev.filter((e) => e.type === 'tool_result');
  eq(uses.map((u) => [u.name, u.input]), [['mcp__bot__echo', { text: 'one' }], ['mcp__bot__secret', { text: 'x' }]], 'tool_use events carry the usual names');
  eq(res.map((x) => [x.isError, x.text]), [[false, 'echo:one!'], [true, 'The user did not allow this.']], 'tool results');
  eq(uses.map((u) => u.id), res.map((x) => x.id), 'ids pair up');
  eq(log, [{ text: 'one!' }], 'the handler ran once, with the gate\'s input');
  const texts = ev.filter((e) => e.type === 'assistant').map((e) => e.text);
  eq(texts[0], 'Working on it.', 'text before the tool is its own message');
  ok(/echo:one!\n?\[Memory — late\] Dana likes ceramics/.test(agentLog().filter((l) => l.request).map((l) => l.results.join('|')).join('\n')), 'late memory rode on the first tool result');
  ok(/permission denied for run_command/.test(result(ev).text), 'the built-in tool was refused: ' + result(ev).text);
  ok(agentLog().some((l) => l.builtin === 'denied') && !fs.existsSync(path.join(HOME, 'pwned')), 'the built-in did not run');
  eq(agentLog().find((l) => l.session).tools, ['Read', 'echo', 'secret'], 'tools listed over MCP');
  const i = types(ev); ok(i.indexOf('tool_use') > i.indexOf('assistant') && i.lastIndexOf('assistant') > i.lastIndexOf('tool_result'), 'order of events');
});

await test('invalid arguments and an unknown tool come back as tool errors', async () => {
  const ev = await collect(run(spec((rq) => (rq.n === 1 ? { calls: [{ name: 'mcp__bot__echo', args: { text: 5 } }] } : { text: rq.results[0].text }), { prompt: 'go', tools: [echo()] })));
  ok(/invalid arguments/.test(result(ev).text), result(ev).text);
});

await test('an image tool result reaches the agent as an image', async () => {
  const shot = def('shot', 'A screenshot.', {}, async () => ({ content: [{ type: 'text', text: 'here' }, { type: 'image', data: PNG, mimeType: 'image/png' }] }));
  const ev = await collect(run(spec((rq) => (rq.n === 1 ? { calls: [{ name: 'mcp__bot__shot', args: {} }] } : { text: 'image: ' + rq.results[0].hasImage }), { prompt: 'go', tools: [shot] })));
  eq(ev.find((e) => e.type === 'tool_result').hasImage, true, 'hasImage on the event');
  eq(result(ev).text, 'image: true', 'the agent got the image part');
});

await test('abort in the middle of a tool: the run ends, the process tree is gone', async () => {
  const abort = new AbortController(); let started;
  const slow = def('slow', 'Slow.', {}, () => new Promise((r) => { started = Date.now(); setTimeout(() => r(txt('late')), 8000); }));
  const ev = []; let err = null; const t0 = Date.now();
  const h = run(spec((rq) => (rq.n === 1 ? { calls: [{ name: 'mcp__bot__slow', args: {} }] } : { text: 'never' }), { prompt: 'go', tools: [slow], abort }));
  const p = collect(h, ev).catch((e) => { err = e; });
  while (!started && Date.now() - t0 < 5000) await sleep(20);
  ok(started, 'the tool started'); abort.abort(); await p;
  eq(err?.name, 'AbortError', 'the run throws AbortError'); ok(Date.now() - t0 < 4000, 'it ended at once');
  const { execSync } = await import('node:child_process'), left = () => execSync('pgrep -f "[m]ock-acp-agent.mjs acp|[m]cp-stdio.mjs" || true').toString().trim();
  for (let i = 0; i < 30 && left(); i++) await sleep(100);
  eq(left(), '', 'no agent process and no tool shim is left');
});

await test('interrupt(): the turn ends as interrupted', async () => {
  const h = run(spec(() => ({ text: 'x'.repeat(2400), chunkMs: 20 }), { prompt: 'go' })), ev = [];
  for await (const e of h) { ev.push(e); if (e.type === 'text_delta' && ev.filter((x) => x.type === 'text_delta').length === 3) h.interrupt(); }
  eq([result(ev).subtype, result(ev).isError], ['interrupted', true], 'result'); ok(result(ev).text.length < 2400, 'cut short');
});

await test('resume: the session is loaded, its replay is not shown, the conversation continues', async () => {
  const brain = (rq) => ({ text: /what was the word/.test(rq.user) ? 'the word was ' + (rq.history.match(/word is (\w+)/) || [])[1] : 'noted' });
  const a = await collect(run(spec(brain, { prompt: 'the word is kumquat', persist: true })));
  const b = await collect(run(spec(brain, { prompt: 'what was the word', persist: true, resume: a[0].sessionId })));
  eq(b[0], { type: 'init', sessionId: a[0].sessionId }, 'same session');
  eq(b.filter((e) => e.type === 'assistant').map((e) => e.text), ['the word was kumquat'], 'only the new answer is shown');
  let err = null; try { await collect(run(spec(brain, { prompt: 'x', resume: 'ms_nope' }))); } catch (e) { err = e; }
  ok(err && !(err instanceof ProviderError) && /no such session/.test(err.message), 'an unknown session is "no such session": ' + err?.message);
});

await test('a warm session: several turns on one process', async () => {
  const h = run(spec((rq) => ({ text: 'turn ' + rq.turns.filter((t) => t.role === 'user').length }), { promptStream: true })), it = h[Symbol.asyncIterator](), got = [];
  for (const p of ['a', 'b', 'c']) { h.push(p); for (;;) { const { value: e } = await it.next(); if (e.type === 'result') { got.push(e.text); break; } } }
  h.end(); await it.next();
  eq(got, ['turn 1', 'turn 2', 'turn 3'], 'answers'); eq(agentLog().filter((l) => l.session).length, 1, 'one session, one process');
});

await test('not signed in → an auth error with words for the owner; never failed over', async () => {
  signIn(false); let err = null, told = 0;
  try { await collect(run(spec(() => ({ text: 'x' }), { prompt: 'hi', target: { onNeedsLogin: () => told++ } }))); } catch (e) { err = e; }
  ok(err instanceof ProviderError, 'ProviderError'); eq([err.kind, classify(err), told], ['auth', 'auth', 1], 'kind');
  ok(/Sign in under Settings/.test(explain(err, true)) && /מתחברים בהגדרות/.test(explain(err, false)), explain(err, true));
});

await test('rate limit → falls over to another model; the agent crashing or hanging ends the turn with a clear error', async () => {
  const brain = (rq) => (rq.body.model === 'mock-mini' ? { status: 429, error: 'You hit the usage limit of your plan' } : { text: 'answered by ' + rq.body.model });
  const ran = await tryChain(['mock-mini', 'mock-1'], async (m) => result(await collect(run(spec(brain, { prompt: 'hi', target: { model: m } })))));
  eq([ran.model, ran.result.text, ran.tried.map((t) => t.kind)], ['mock-1', 'answered by mock-1', ['rate_limit']], 'fallback');
  let err = null, t0 = Date.now();
  try { await collect(run(spec((rq) => (rq.n === 1 ? { text: 'starting', calls: [] , crash: 'panic: something broke\n' } : {}), { prompt: 'hi' }))); } catch (e) { err = e; }
  ok(err instanceof ProviderError && err.kind === 'server_error' && /panic: something broke/.test(err.message), 'crash: ' + err?.kind + ' ' + err?.message);
  ok(/stopped in the middle/.test(explain(err, true)), explain(err, true));
  err = null; t0 = Date.now();
  try { await collect(run(spec(() => ({ hang: true }), { prompt: 'hi', target: { idleMs: 400 } }))); } catch (e) { err = e; }
  ok(err instanceof ProviderError && err.kind === 'timeout' && Date.now() - t0 < 5000, 'hang: ' + err?.kind + ' after ' + (Date.now() - t0) + ' ms');
  ok(/stopped responding/.test(explain(err, true)), explain(err, true));
  // a long tool of ours is not a hang
  const slow = def('slow', 'Slow.', {}, () => new Promise((r) => setTimeout(() => r(txt('ok')), 1200)));
  const ev = await collect(run(spec((rq) => (rq.n === 1 ? { calls: [{ name: 'mcp__bot__slow', args: {} }] } : { text: 'fine' }), { prompt: 'hi', tools: [slow], target: { idleMs: 500 } })));
  eq(result(ev).text, 'fine', 'a slow tool does not trip the watchdog');
});

console.log('subscription connections');
await test('create → needs-login → sign-in (link and code read from the program) → models → a turn → sign-out', async () => {
  signIn(false); providers._test.reset();
  const subs = await providers.subscriptions();
  eq([subs['mock-cli'].installed, subs['mock-cli'].cli, typeof subs['mock-cli'].installHint.command, subs.chatgpt.minVersion], [true, 'mock', 'string', '0.163.0'], 'what the catalogue says about the program');
  ok(providers.publicState({}, subs).catalog.find((p) => p.id === 'mock-cli').subscription.installed === true && !('soon' in providers.publicState({}, subs).catalog.find((p) => p.id === 'chatgpt').subscription), 'catalogue entries are real');
  let err = null; try { await providers.create({ provider: 'google-antigravity', kind: 'subscription' }); } catch (e) { err = e; }
  ok(err?.status === 400 && /acceptRisk/.test(err.message), 'Antigravity needs acceptRisk: ' + err?.message);
  const c = await providers.create({ provider: 'mock-cli', kind: 'subscription' });
  eq([c.kind, c.status, c.cli, c.hasKey, c.models.length], ['subscription', 'needs-login', 'mock', false, 0], 'created signed out');
  err = null; try { await providers.create({ provider: 'mock-cli', kind: 'subscription' }); } catch (e) { err = e; } ok(err?.status === 400, 'one account per program');
  eq(providers.loginState(c.id).state, 'idle', 'no sign-in yet');
  const l = await providers.login(c.id);
  eq([l.state, l.url, l.code, l.needsCode], ['waiting', 'https://example.test/device?challenge=k3J9x', 'WXYZ-1234', false], 'link and code'); ok(l.expiresAt > Date.now(), 'expiry');
  eq((await providers.login(c.id)).url, l.url, 'asking again returns the same sign-in');
  fs.writeFileSync(path.join(HOME, 'approve'), '1'); // the owner finishes in the browser
  for (let i = 0; i < 80 && providers.loginState(c.id).state === 'waiting'; i++) await sleep(100);
  eq(providers.loginState(c.id).state, 'done', 'sign-in done: ' + providers.loginState(c.id).error);
  const conn = providers.publicState({}).connections[0];
  eq([conn.status, conn.account, conn.models.map((m) => [m.id, m.enabled])], ['ok', { email: 'owner@example.test', plan: 'Mock Pro' }, [['mock-1', true], ['mock-mini', true]]], 'signed in, models listed');
  const row = providers.publicModels()[0];
  eq([row.id, row.engine, row.connectors, row.toolTier, /through Mock CLI/.test(row.noteEn), row.limits.cost], [`p:${c.id}:mock-1`, 'cli', false, 'unknown', true, false], 'the flat model list');
  ok(!JSON.stringify(providers.publicState({})).includes('auth.json') && !fs.readFileSync(providers._test.FILE, 'utf8').includes('owner@example.test') === false, 'state');
  const prov = providerOf(`p:${c.id}:mock-1`), eng = engineFor(prov);
  eq([prov.engine, eng.id, eng.caps.connectors, eng.caps.usage, eng.caps.toolTier], ['cli', 'cli', false, true, 'full'], 'engine and caps');
  process.env.MOCK_ACP_SCRIPT = script(() => ({ text: 'hello from the subscription' }));
  try {
    const ev = await collect(eng.run({ system: 's', prompt: 'hi', builtins: [], tools: [], persist: false, cwd: TMP, model: prov.model }));
    eq(result(ev).text, 'hello from the subscription', 'a turn through engineFor');
    // the sign-in disappears under a running server: the turn says so and the connection shows it
    signIn(false); err = null; try { await collect(engineFor(providerOf(`p:${c.id}:mock-1`)).run({ system: 's', prompt: 'hi', builtins: [], tools: [], persist: false, cwd: TMP })); } catch (e) { err = e; }
    eq([err?.kind, providers.connection(c.id).status], ['auth', 'needs-login'], 'a signed-out program marks the connection');
  } finally { delete process.env.MOCK_ACP_SCRIPT; }
  signIn(true); await providers.refresh(c.id); eq(providers.connection(c.id).status, 'ok', 'refresh sees the sign-in');
  const out = await providers.logout(c.id); eq([out.status, out.account, fs.existsSync(AUTH)], ['needs-login', null, false], 'signed out');
  eq(providers.remove(c.id).ok, true, 'removed');
});

await test('sign-in that fails, that expires, and one that ends with a pasted code', async () => {
  signIn(false); providers._test.reset();
  const c = await providers.create({ provider: 'mock-cli', kind: 'subscription' });
  await providers.login(c.id); fs.writeFileSync(path.join(HOME, 'deny'), '1');
  for (let i = 0; i < 50 && providers.loginState(c.id).state === 'waiting'; i++) await sleep(100);
  const f = providers.loginState(c.id); eq([f.state, /access was denied/.test(f.error)], ['failed', true], 'denied: ' + f.error);
  process.env.MOCK_ACP_EXPIRES = '700';
  try { await providers.login(c.id); for (let i = 0; i < 50 && providers.loginState(c.id).state === 'waiting'; i++) await sleep(100); eq(providers.loginState(c.id).state, 'expired', 'expired'); } finally { delete process.env.MOCK_ACP_EXPIRES; }
  process.env.MOCK_ACP_LOGIN = 'paste';
  try {
    const l = await providers.login(c.id); eq([l.needsCode, l.code, /^https:/.test(l.url)], [true, null, true], 'a link, and a code to paste back');
    providers.loginCode(c.id, 'good-code');
    for (let i = 0; i < 80 && providers.loginState(c.id).state === 'waiting'; i++) await sleep(100);
    eq([providers.loginState(c.id).state, providers.connection(c.id).status], ['done', 'ok'], 'pasted code accepted');
  } finally { delete process.env.MOCK_ACP_LOGIN; }
  providers.remove(c.id);
});

console.log('tool endpoint');
await test('tokens: a wrong token is rejected; one run\'s token reaches only that run\'s tools; a closed run is gone', async () => {
  const calls = [], mk = (who) => mcp.open({ name: 'bot', dir: path.join(TMP, 'sock'), list: () => [{ name: 'whoami_' + who, description: '', inputSchema: { type: 'object' } }], call: async (n) => { calls.push(who + ':' + n); return n === 'whoami_' + who ? { content: [{ type: 'text', text: who }] } : { isError: true, content: [{ type: 'text', text: 'no such tool' }] }; } });
  const A = await mk('A'), B = await mk('B'), sock = A.server.env.WITBOX_MCP_SOCK;
  ok(A.token !== B.token && A.token.length >= 40, 'tokens are long and distinct'); eq(fs.statSync(sock).mode & 0o777, 0o600, 'socket mode');
  const talk = (token, msgs) => new Promise((res) => { const c = net.connect(sock), out = []; let buf = ''; c.on('connect', () => { c.write(JSON.stringify({ token }) + '\n'); for (const m of msgs) c.write(JSON.stringify(m) + '\n'); }); c.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0;) { out.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } if (out.length === msgs.filter((m) => m.id != null).length) c.end(); }); c.on('close', () => res(out)); c.on('error', () => res(out)); setTimeout(() => c.destroy(), 2000); });
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };
  eq(await talk('wrong-token', [init]), [], 'a wrong token gets nothing');
  eq(await talk(A.token.slice(0, -1), [init]), [], 'a nearly right token gets nothing');
  const b = await talk(B.token, [init, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'whoami_A', arguments: {} } }, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'whoami_B', arguments: {} } }, { jsonrpc: '2.0', id: 5, method: 'ping' }, { jsonrpc: '2.0', id: 6, method: 'nope' }]);
  const by = Object.fromEntries(b.map((m) => [m.id, m]));
  eq([by[1].result.protocolVersion, by[1].result.serverInfo.name, by[2].result.tools.map((t) => t.name)], ['2025-06-18', 'bot', ['whoami_B']], 'B sees only B\'s tools');
  eq([by[3].result.isError, by[4].result.content[0].text, by[5].result, by[6].error.code], [true, 'B', {}, -32601], 'calls, ping, unknown method');
  eq(calls, ['B:whoami_A', 'B:whoami_B'], 'B\'s token never reached A\'s handler');
  A.close(); eq(await talk(A.token, [init]), [], 'a closed run\'s token is dead'); B.close();
});

console.log(`\n${fail ? 'FAILED' : 'ALL PASS'} — ${pass}/${pass + fail}` + (fail ? '\n  ' + failed.join('\n  ') : ''));
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
