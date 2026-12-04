// Engine-level tests of the generic engine and the provider store against the scripted mock provider (no real model
// is called, nothing is billed).   node tests/engine.test.mjs [--only name-part]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from '../server/node_modules/zod/index.js';
import { startMock } from './mock-llm.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'witbox-engine-test-'));
process.env.WITBOX_DATA = path.join(TMP, 'data');
const { run } = await import('../server/engine/generic.mjs');
const { tryChain, engineFor, providerOf, freshLimit } = await import('../server/engine/index.mjs');
const { classify, ProviderError, explain } = await import('../server/engine/errors.mjs');
const { parseArgs } = await import('../server/engine/wire.mjs');
const providers = await import('../server/providers/store.mjs');
const { state } = await import('../server/store.mjs');
const { seal } = await import('../server/vault.mjs');
const { def, txt } = await import('../server/engine/tools.mjs');

const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '';
const mock = await startMock();
let pass = 0, fail = 0; const failed = [];
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`.slice(0, 600)); };
const ok = (v, what) => { if (!v) throw new Error(what); };
async function test(name, fn) {
  if (only && !name.includes(only)) return;
  mock.requests.length = 0; mock.n = 0; mock.script = () => ({ text: 'ok' });
  try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.stack || e).split('\n').slice(0, 3).join('\n       ')); }
}
const WIRES = ['chat', 'responses', 'anthropic'];
const target = (apiMode, o = {}) => ({ apiMode, baseUrl: apiMode === 'anthropic' ? mock.url : mock.url + '/v1', apiKey: 'sk-test-SECRETSECRET', model: 'mock-1', provider: 'custom', quirks: {}, label: 'Mock', price: { in: 1, out: 2, cacheRead: 0.1, cacheWrite: 1.25 }, ...o });
const caps = (o = {}) => ({ images: true, ctxWindow: 128000, toolTier: 'full', ...o });
const spec = (apiMode, o = {}) => ({ target: target(apiMode, o.target), caps: caps(o.caps), system: 'You are a test bot.', partial: true, persist: false, builtins: [], tools: [], toolServer: 'bot', ...o, ...(o.target ? { target: target(apiMode, o.target) } : {}), ...(o.caps ? { caps: caps(o.caps) } : {}) });
async function collect(h) { const ev = []; for await (const e of h) ev.push(e); return ev; }
const types = (ev) => ev.map((e) => e.type);
const result = (ev) => ev.find((e) => e.type === 'result');
const echo = (log = []) => def('echo', 'Echo the text back.', { text: z.string() }, async (a) => { log.push(a); return txt('echo:' + a.text); });

console.log('generic engine');
for (const w of WIRES) {
  await test(`${w}: streaming text, thinking, usage and cost`, async () => {
    mock.script = () => ({ text: 'Hello there, this is a streamed answer.', thinking: 'thinking about it', usage: { in: 1000, out: 50, cacheRead: 400, cacheWrite: w === 'anthropic' ? 200 : 0 } });
    const ev = await collect(run(spec(w, { prompt: 'hi', effort: 'low' })));
    const t = types(ev);
    eq(t[0], 'init', 'first event'); ok(ev[0].sessionId, 'session id');
    ok(t.includes('thinking'), 'thinking event'); ok(t.includes('text_start'), 'text_start');
    eq(ev.filter((e) => e.type === 'text_delta').map((e) => e.text).join(''), 'Hello there, this is a streamed answer.', 'deltas');
    ok(ev.filter((e) => e.type === 'text_delta').length > 1, 'several deltas');
    eq(ev.find((e) => e.type === 'assistant').text, 'Hello there, this is a streamed answer.', 'assistant text');
    const r = result(ev), cw = w === 'anthropic' ? 200 : 0;
    eq([r.ok, r.subtype, r.isError, r.turns], [true, 'success', false, 1], 'result');
    eq(r.usage, { in: 1000, out: 50, cacheRead: 400, cacheWrite: cw }, 'usage');
    eq(Math.round(r.costUsd * 1e8), Math.round((1000 * 1 + 50 * 2 + 400 * 0.1 + cw * 1.25) / 1e6 * 1e8), 'cost');
    eq(ev.find((e) => e.type === 'usage').usage.in, 1000, 'usage event');
    ok(mock.requests[0].system === 'You are a test bot.', 'system reached the provider');
  });

  await test(`${w}: tool lifecycle, gate allow with updatedInput, deny, late memory`, async () => {
    const log = []; let late = ['[Memory — late] Dana likes ceramics'];
    mock.script = (rq) => (rq.n === 1 ? { calls: [{ name: 'mcp__bot__echo', args: { text: 'one' } }] } : rq.n === 2 ? { calls: [{ name: 'mcp__bot__secret', args: { text: 'x' } }] } : { text: 'done: ' + rq.results.map((x) => x.text).join('|') });
    const gate = async (name, input) => (name === 'mcp__bot__secret' ? { behavior: 'deny', message: 'The user did not approve this.' } : { behavior: 'allow', updatedInput: { ...input, text: input.text + '+gated' } });
    const ev = await collect(run(spec(w, { prompt: 'go', tools: [echo(log), def('secret', 'x', { text: z.string() }, async () => txt('never'))], gate, afterTool: () => late.shift() || '' })));
    eq(log, [{ text: 'one+gated' }], 'handler got the gate\'s input');
    const tu = ev.filter((e) => e.type === 'tool_use'), tr = ev.filter((e) => e.type === 'tool_result');
    eq(tu.map((e) => e.name), ['mcp__bot__echo', 'mcp__bot__secret'], 'tool_use events'); eq(tu[0].input, { text: 'one' }, 'tool_use input');
    eq(tr.map((e) => [e.isError, e.text, e.hasImage]), [[false, 'echo:one+gated', false], [true, 'The user did not approve this.', false]], 'tool_result events');
    eq(tr[0].id, tu[0].id, 'ids match');
    ok(mock.requests[1].results[0].text.includes('echo:one+gated') && mock.requests[1].results[0].text.includes('[Memory — late] Dana likes ceramics'), 'late memory rides on the tool result: ' + mock.requests[1].results[0].text);
    ok(!mock.requests[2].results[0].text.includes('[Memory'), 'late memory is given once');
    eq(mock.requests[0].tools, ['mcp__bot__echo', 'mcp__bot__secret'], 'tool names as the prompts use them');
    const r = result(ev); eq([r.ok, r.turns], [true, 3], 'result'); ok(r.text.startsWith('done: '), 'final text');
  });

  await test(`${w}: malformed arguments — one silent repair, then a tool error`, async () => {
    const log = [];
    mock.script = (rq) => (rq.n === 1 ? { calls: [{ name: 'mcp__bot__echo', args: '{"text": "a" "b" !!' }] } : rq.n === 2 ? { calls: [{ name: 'mcp__bot__echo', args: { text: 'fixed' } }] } : { text: 'fin' });
    let ev = await collect(run(spec(w, { prompt: 'go', tools: [echo(log)] })));
    eq(log, [{ text: 'fixed' }], 'the repaired call ran'); eq(ev.filter((e) => e.type === 'tool_use').length, 1, 'the broken call was never shown');
    ok(/not valid JSON/.test(mock.requests[1].user), 'the retry carried the note'); ok(!/not valid JSON/.test(mock.requests[2].history), 'the note is not kept in the transcript');
    eq(result(ev).turns, 2, 'the discarded step is not counted');
    mock.requests.length = 0; mock.n = 0; log.length = 0;
    mock.script = (rq) => (rq.n <= 2 ? { calls: [{ name: 'mcp__bot__echo', args: '{"text": ' }] } : { text: 'gave up' });
    ev = await collect(run(spec(w, { prompt: 'go', tools: [echo(log)] })));
    // '{"text": ' is cut-off JSON that cannot be completed into an object with a value
    const tr = ev.filter((e) => e.type === 'tool_result');
    eq([log.length, tr.length, tr[0]?.isError], [0, 1, true], 'second failure becomes a tool error'); ok(/not valid JSON/.test(tr[0].text), 'tool error text');
    eq(result(ev).text, 'gave up', 'the turn goes on');
  });

  await test(`${w}: image in a tool result (with and without vision)`, async () => {
    const png = 'iVBORw0KGgo=', shot = def('shot', 'screenshot', {}, async () => ({ content: [{ type: 'image', data: png, mimeType: 'image/png' }, { type: 'text', text: 'screen 1' }] }));
    mock.script = (rq) => (rq.n === 1 ? { calls: [{ name: 'mcp__bot__shot', args: {} }] } : { text: 'seen' });
    let ev = await collect(run(spec(w, { prompt: 'look', tools: [shot] })));
    eq(ev.find((e) => e.type === 'tool_result').hasImage, true, 'hasImage');
    const body = JSON.stringify(mock.requests[1].body);
    ok(body.includes(png), 'the image reached the model'); ok(w === 'anthropic' ? /"type":"image","source":\{"type":"base64","media_type":"image\/png"/.test(body) : w === 'chat' ? /"image_url":\{"url":"data:image\/png;base64,/.test(body) : /"type":"input_image","image_url":"data:image\/png;base64,/.test(body), 'in this protocol\'s form');
    mock.requests.length = 0; mock.n = 0;
    ev = await collect(run(spec(w, { prompt: 'look', tools: [shot], caps: { images: false } })));
    const b2 = JSON.stringify(mock.requests[1].body);
    ok(!b2.includes(png) && /cannot see images/.test(b2) && b2.includes('screen 1'), 'dropped with a note, text kept');
  });

  await test(`${w}: resume from the transcript; unknown session is refused`, async () => {
    const file = path.join(TMP, `sess-${w}.jsonl`);
    mock.script = (rq) => (rq.n === 1 ? { calls: [{ name: 'mcp__bot__echo', args: { text: 'apple-1234' } }], thinking: 'plan' } : { text: 'turn ' + rq.n });
    const ev1 = await collect(run(spec(w, { prompt: 'remember apple-1234', tools: [echo()], persist: true, sessionFile: file, effort: 'high' })));
    const id = ev1[0].sessionId;
    mock.script = (rq) => ({ text: /apple-1234/.test(rq.history.replace(rq.user, '')) ? 'yes: apple-1234' : 'no' });
    const ev2 = await collect(run(spec(w, { prompt: 'what was it?', tools: [echo()], persist: true, sessionFile: file, resume: id, effort: 'high' })));
    eq(ev2[0].sessionId, id, 'same session id'); eq(result(ev2).text, 'yes: apple-1234', 'history was sent');
    const last = mock.requests[mock.requests.length - 1], b = JSON.stringify(last.body);
    ok(last.results.length === 0 && /echo:apple-1234/.test(b), 'tool call and result are in the replayed history');
    let threw = null; try { await collect(run(spec(w, { prompt: 'x', persist: true, sessionFile: file, resume: 'gNOPE' }))); } catch (e) { threw = e; }
    ok(threw && /no such session/.test(threw.message), 'unknown session id throws');
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    eq([lines[0].id, lines.slice(1).map((m) => m.role).join(',')], [id, 'user,assistant,tool,assistant,user,assistant'], 'transcript file');
  });
}

await test('abort in the middle of a tool: the run ends, the transcript stays valid', async () => {
  const file = path.join(TMP, 'sess-abort.jsonl'), abort = new AbortController(); let started;
  const slow = def('slow', 'slow', {}, () => new Promise((res) => { started(); setTimeout(() => res(txt('late')), 5000); }));
  mock.script = () => ({ text: 'working', calls: [{ name: 'mcp__bot__slow', args: {} }] });
  const h = run(spec('chat', { prompt: 'go', tools: [slow], abort, persist: true, sessionFile: file }));
  const ev = []; let err = null, t0 = 0;
  const begun = new Promise((r) => (started = r)); begun.then(() => { t0 = Date.now(); abort.abort(); });
  try { for await (const e of h) ev.push(e); } catch (e) { err = e; }
  ok(err?.name === 'AbortError', 'iterator throws AbortError'); ok(Date.now() - t0 < 1000, 'ended at once'); ok(!result(ev), 'no result on a stopped run');
  ok(types(ev).includes('tool_use') && !types(ev).includes('tool_result'), 'tool was running');
  const id = ev[0].sessionId; mock.script = () => ({ text: 'again' });
  const ev2 = await collect(run(spec('chat', { prompt: 'continue', tools: [slow], persist: true, sessionFile: file, resume: id })));
  ok(/interrupted/.test(JSON.stringify(mock.requests[mock.requests.length - 1].body.messages)), 'the open call got an "interrupted" result'); eq(result(ev2).text, 'again', 'session continues');
});

await test('abort while the model streams', async () => {
  const abort = new AbortController(); mock.script = () => ({ text: 'x'.repeat(4000), chunkMs: 20 });
  const ev = []; let err = null;
  try { for await (const e of run(spec('anthropic', { prompt: 'go', abort }))) { ev.push(e); if (ev.filter((x) => x.type === 'text_delta').length === 3) abort.abort(); } } catch (e) { err = e; }
  ok(err?.name === 'AbortError' && ev.filter((x) => x.type === 'text_delta').length < 20, 'stopped mid-stream');
});

await test('live session: push, interrupt keeps the session, end', async () => {
  mock.script = (rq) => (/slow/.test(rq.user) ? { text: 'y'.repeat(3000), chunkMs: 20 } : { text: 'turns so far: ' + rq.turns.filter((t) => t.role === 'user').length });
  const h = run(spec('responses', { promptStream: true })), it = h[Symbol.asyncIterator]();
  const until = async (pred) => { const ev = []; for (;;) { const { value, done } = await it.next(); if (done) return ev; ev.push(value); if (pred(value, ev)) return ev; } };
  h.push('first'); let ev = await until((e) => e.type === 'result'); eq(result(ev).text, 'turns so far: 1', 'first turn');
  h.push('slow one'); ev = await until((e, all) => all.filter((x) => x.type === 'text_delta').length === 2); h.interrupt(); ev = await until((e) => e.type === 'result');
  eq([result(ev).subtype, result(ev).isError], ['interrupted', true], 'interrupt ends the turn with a result');
  h.push('third'); ev = await until((e) => e.type === 'result'); eq(result(ev).text, 'turns so far: 3', 'the session lived on');
  h.end(); eq((await it.next()).done, true, 'end closes the session');
});

await test('compaction when the conversation nears the window', async () => {
  const file = path.join(TMP, 'sess-compact.jsonl'); let asked = 0;
  const big = def('big', 'big', { n: z.number() }, async ({ n }) => txt(`result ${n}: ` + 'lorem ipsum '.repeat(300)));
  mock.script = (rq) => (rq.n <= 6 ? { calls: [{ name: 'mcp__bot__big', args: { n: rq.n } }] } : { text: 'finished' });
  const ev = await collect(run(spec('chat', { prompt: 'The secret word is KIWI. Run big six times.', tools: [big], caps: { ctxWindow: 6000 }, persist: true, sessionFile: file, summarize: async (t) => { asked++; return 'The user said the secret word is KIWI and asked for six runs of big.'; } })));
  ok(types(ev).includes('compact'), 'compact event'); eq(result(ev).text, 'finished', 'the turn completed');
  const sizes = mock.requests.map((r) => JSON.stringify(r.body).length); ok(Math.max(...sizes) < 6000 * 4, 'no request outgrew the window: ' + sizes.join(','));
  ok(/older tool output removed to save space|already did in this turn/.test(JSON.stringify(mock.requests[mock.requests.length - 1].body)), 'old tool output was shortened first');
  // a second, long conversation forces the summary path
  mock.requests.length = 0; mock.n = 0; mock.script = () => ({ text: 'ack ' + 'word '.repeat(700) });
  const id = ev[0].sessionId; let cur = id;
  for (let i = 0; i < 4; i++) await collect(run(spec('chat', { prompt: 'more ' + 'text '.repeat(300), caps: { ctxWindow: 6000 }, persist: true, sessionFile: file, resume: cur, summarize: async () => { asked++; return 'SUMMARY: secret word KIWI.'; } })));
  ok(asked > 0, 'the summariser was called'); ok(mock.requests.some((r) => /Summary of the earlier part[\s\S]*KIWI/.test(r.history)), 'the summary replaced the older turns');
  ok(fs.readFileSync(file, 'utf8').length < 6000 * 5, 'the transcript file was rewritten smaller');
});

await test('provider says "context too long": compact once and retry', async () => {
  mock.script = (rq) => (rq.n === 1 ? { status: 400, error: "This model's maximum context length is 8192 tokens" } : { text: 'fits now' });
  const ev = await collect(run(spec('chat', { prompt: 'x '.repeat(50) })));
  eq([result(ev).text, mock.requests.length], ['fits now', 2], 'retried after compaction');
});

await test('several calls in one step: one after another, unless all only read', async () => {
  let live = 0, peak = 0; const mk = (name, safe) => def(name, name, { i: z.number() }, async ({ i }) => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 60)); live--; return txt(name + i); }, safe ? { safe: true } : undefined);
  mock.script = (rq) => (rq.n === 1 ? { calls: [1, 2, 3].map((i) => ({ name: 'mcp__bot__w', args: { i } })) } : rq.n === 2 ? { calls: [1, 2, 3].map((i) => ({ name: 'mcp__bot__r', args: { i } })) } : { text: 'ok' });
  const ev = await collect(run(spec('chat', { prompt: 'go', tools: [mk('w', false), mk('r', true)] })));
  eq(mock.requests[1].results.map((x) => x.text), ['w1', 'w2', 'w3'], 'results in call order (sequential)');
  eq(mock.requests[2].results.map((x) => x.text), ['r1', 'r2', 'r3'], 'results in call order (parallel)');
  eq(peak, 3, 'the read-only batch ran together'); eq(ev.filter((e) => e.type === 'tool_result').length, 6, 'six results');
  live = 0; peak = 0; mock.requests.length = 0; mock.n = 0;
  mock.script = (rq) => (rq.n === 1 ? { calls: [1, 2].map((i) => ({ name: 'mcp__bot__w', args: { i } })) } : { text: 'ok' });
  await collect(run(spec('anthropic', { prompt: 'go', tools: [mk('w', false)] }))); eq(peak, 1, 'writers never overlap');
});

await test('file tools under the Claude names, through the gate', async () => {
  const cwd = fs.mkdtempSync(path.join(TMP, 'ws-')); fs.writeFileSync(path.join(cwd, 'note.md'), 'alpha\nbeta KIWI\ngamma\n');
  const under = (p) => path.resolve(cwd, String(p || '.')).startsWith(cwd);
  const gate = async (name, input) => (under(input.file_path || input.path) ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'You can only access files inside your own workspace.' });
  const steps = [{ name: 'Read', args: { file_path: 'note.md' } }, { name: 'Write', args: { file_path: 'out/new.txt', content: 'hello' } }, { name: 'Edit', args: { file_path: 'note.md', old_string: 'beta', new_string: 'BETA' } }, { name: 'Grep', args: { pattern: 'KIWI', output_mode: 'content' } }, { name: 'Glob', args: { pattern: '**/*.txt' } }, { name: 'Read', args: { file_path: '/etc/passwd' } }, { name: 'Glob', args: { pattern: '../../*' } }, { name: 'TodoWrite', args: { todos: [{ content: 'a', status: 'pending' }] } }, { name: 'WebFetch', args: { url: 'http://127.0.0.1:' + mock.port + '/v1/models' } }, { name: 'Bash', args: { command: 'id' } }];
  mock.script = (rq) => (rq.n <= steps.length ? { calls: [steps[rq.n - 1]] } : { text: 'ok' });
  const ev = await collect(run(spec('chat', { prompt: 'go', cwd, builtins: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebFetch', 'TodoWrite', 'WebSearch', 'ToolSearch'], gate })));
  const tr = ev.filter((e) => e.type === 'tool_result').map((e) => [e.isError, e.text]);
  ok(!tr[0][0] && /2\tbeta KIWI/.test(tr[0][1]), 'Read with line numbers'); ok(!tr[1][0] && fs.readFileSync(path.join(cwd, 'out/new.txt'), 'utf8') === 'hello', 'Write');
  ok(!tr[2][0] && /BETA KIWI/.test(fs.readFileSync(path.join(cwd, 'note.md'), 'utf8')), 'Edit'); ok(!tr[3][0] && /note\.md:2:BETA KIWI/.test(tr[3][1]), 'Grep: ' + tr[3][1]);
  ok(!tr[4][0] && /out\/new\.txt/.test(tr[4][1]), 'Glob'); ok(tr[5][0] && /only access files inside/.test(tr[5][1]), 'the gate refuses a path outside');
  ok(tr[6][0], 'Glob cannot climb out'); ok(!tr[7][0], 'TodoWrite'); ok(tr[8][0] && /not on the public internet/.test(tr[8][1]), 'WebFetch refuses this machine: ' + tr[8][1]); ok(tr[9][0] && /no tool named Bash/.test(tr[9][1]), 'unknown tool');
  eq(mock.requests[0].tools, ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebFetch', 'TodoWrite'], 'WebSearch and ToolSearch are not offered without a native equivalent');
});

await test('errors: 401 is final, 500 is retried, a silent provider times out, max turns', async () => {
  mock.script = () => ({ status: 401, error: 'Incorrect API key provided: sk-test-SECRETSECRET' });
  let err = null; try { await collect(run(spec('chat', { prompt: 'x' }))); } catch (e) { err = e; }
  eq([err?.kind, mock.requests.length], ['auth', 1], '401: one request, kind auth'); ok(!/SECRETSECRET/.test(err.message + explain(err, true)), 'the key is masked in the message: ' + err.message);
  mock.requests.length = 0; mock.n = 0; mock.script = (rq) => (rq.n < 3 ? { status: 500, error: 'boom' } : { text: 'recovered' });
  eq(result(await collect(run(spec('responses', { prompt: 'x' })))).text, 'recovered', '500 twice then ok');
  mock.requests.length = 0; mock.n = 0; mock.script = () => ({ status: 429, error: 'Rate limit reached' });
  err = null; try { await collect(run(spec('anthropic', { prompt: 'x' }))); } catch (e) { err = e; } eq([err?.kind, mock.requests.length], ['rate_limit', 1], '429 goes to the caller at once');
  mock.requests.length = 0; mock.n = 0; mock.script = () => ({ hang: true });
  err = null; const t0 = Date.now(); try { await collect(run(spec('chat', { prompt: 'x', target: { firstByteMs: 300, noRetry: true } }))); } catch (e) { err = e; } ok(err?.kind === 'timeout' && Date.now() - t0 < 3000, 'timeout: ' + err?.kind);
  mock.script = () => ({ text: 'part', stall: true });
  err = null; try { await collect(run(spec('chat', { prompt: 'x', target: { idleMs: 300, noRetry: true } }))); } catch (e) { err = e; } eq(err?.kind, 'timeout', 'a stream that goes silent');
  mock.script = () => ({ calls: [{ name: 'mcp__bot__echo', args: { text: 'again' } }] });
  const r = result(await collect(run(spec('chat', { prompt: 'x', tools: [echo()], maxTurns: 3 })))); eq([r.subtype, r.isError, r.turns], ['error_max_turns', true, 3], 'max turns');
  eq([classify({ status: 429, message: 'You exceeded your current quota' }), classify('API Error: 529 overloaded'), classify(new Error('fetch failed')), classify({ status: 403, message: 'forbidden' })], ['billing', 'overloaded', 'timeout', 'auth'], 'classification');
});

await test('fallback chain: next model on 429, never on 401, never after a tool ran', async () => {
  const attempt = (script) => async (model) => { mock.script = (rq) => script(rq, rq.body.model); return result(await collect(run(spec('chat', { prompt: 'x', target: { model } })))); };
  let r = await tryChain(['a', 'b', 'c'], attempt((rq, m) => (m === 'a' ? { status: 429, error: 'rate limit' } : m === 'b' ? { status: 503, error: 'overloaded' } : { text: 'from ' + m })));
  eq([r.model, r.result.text, r.tried.map((t) => t.kind)], ['c', 'from c', ['rate_limit', 'overloaded']], 'third model answered');
  mock.requests.length = 0; let err = null;
  try { await tryChain(['a', 'b'], attempt((rq, m) => (m === 'a' ? { status: 401, error: 'invalid api key' } : { text: 'never' }))); } catch (e) { err = e; }
  eq([err?.kind, mock.requests.length], ['auth', 1], 'auth error: no second model');
  err = null; try { await tryChain(['a', 'b'], attempt(() => ({ status: 429, error: 'rate limit' })), { produced: () => true }); } catch (e) { err = e; } eq(err?.kind, 'rate_limit', 'nothing is restarted once the turn acted');
  r = await tryChain(['a', 'b'], async (m) => (m === 'a' ? { subtype: 'success', isError: true, text: 'API Error: 429 {"type":"error","error":{"type":"rate_limit_error"}}', errors: [] } : { subtype: 'success', isError: false, text: 'ok' }));
  eq([r.model, r.tried[0].kind], ['b', 'rate_limit'], 'a finished run that reports a rate limit (the Claude engine) also fails over');
});

await test('requests: caching, effort and session fields per protocol', async () => {
  const { effortOf } = await import('../server/providers/registry.mjs');
  mock.script = () => ({ text: 'ok' });
  await collect(run(spec('anthropic', { prompt: 'x', tools: [echo()], effort: 'high', target: { provider: 'anthropic' } })));
  let b = mock.requests[0].body;
  ok(b.system[0].cache_control?.type === 'ephemeral' && b.tools[b.tools.length - 1].cache_control && b.messages[b.messages.length - 1].content.slice(-1)[0].cache_control, 'anthropic: cache breakpoints after tools, system and the last message');
  eq([b.thinking, b.max_tokens], [{ type: 'enabled', budget_tokens: 10000 }, 18192], 'anthropic: effort high → thinking budget'); ok(mock.requests[0].headers['x-api-key'] === 'sk-test-SECRETSECRET' && mock.requests[0].headers['anthropic-version'], 'anthropic headers');
  await collect(run(spec('anthropic', { prompt: 'x', effort: 'low', target: { provider: 'anthropic' } }))); ok(!mock.requests[1].body.thinking, 'anthropic: effort low → no thinking');
  const h = run(spec('responses', { prompt: 'x', tools: [echo()], effort: 'xhigh', target: { provider: 'openai', model: 'gpt-5.1' } })); const ev = await collect(h);
  b = mock.requests[2].body; eq([b.prompt_cache_key, b.reasoning, b.store, b.instructions], [ev[0].sessionId, { effort: 'high', summary: 'auto' }, false, 'You are a test bot.'], 'responses: cache key = session id, effort mapped'); ok(b.tools[0].type === 'function' && b.tools[0].name === 'mcp__bot__echo', 'responses tool shape');
  await collect(run(spec('chat', { prompt: 'x', tools: [echo()], effort: 'medium', target: { provider: 'openai', model: 'gpt-4o' } }))); b = mock.requests[3].body;
  ok(!('reasoning_effort' in b) && b.stream_options?.include_usage && b.tools[0].function.parameters.properties.text, 'chat: no effort for a model that rejects it; usage asked for'); ok(mock.requests[3].headers.authorization === 'Bearer sk-test-SECRETSECRET', 'bearer key');
  eq([effortOf('openai', 'responses', 'gpt-5.1').efforts, effortOf('ollama', 'chat', 'qwen3:4b').efforts, effortOf('anthropic', 'anthropic', 'claude-x').efforts.length], [['low', 'medium', 'high'], [], 5], 'declared effort levels');
  // reasoning of the previous step is replayed in the protocol's own form
  mock.requests.length = 0; mock.n = 0; mock.script = (rq) => (rq.n === 1 ? { thinking: 'hmm', calls: [{ name: 'mcp__bot__echo', args: { text: 't' } }] } : { text: 'ok' });
  await collect(run(spec('responses', { prompt: 'x', tools: [echo()], effort: 'low', target: { provider: 'openai', model: 'gpt-5.1' } }))); ok(mock.requests[1].body.input.some((i) => i.type === 'reasoning' && i.encrypted_content), 'responses: reasoning item replayed');
  mock.requests.length = 0; mock.n = 0;
  await collect(run(spec('anthropic', { prompt: 'x', tools: [echo()], effort: 'high', target: { provider: 'anthropic' } }))); ok(mock.requests[1].body.messages[1].content[0].type === 'thinking' && mock.requests[1].body.messages[1].content[0].signature === 'SIG3', 'anthropic: thinking block with its signature replayed');
  eq([parseArgs('{"a":1,}'), parseArgs('```json\n{"a":1}\n```'), parseArgs('{"a":"x'), parseArgs(''), parseArgs('nonsense')], [{ a: 1 }, { a: 1 }, { a: 'x' }, {}, null], 'argument repair');
});

console.log('provider store');
await test('connections: create, keys never returned, listing errors, patch, delete', async () => {
  let ev = 0; const { bus } = await import('../server/store.mjs'); bus.on('event', (e) => { if (e.type === 'providers') ev++; });
  mock.modelsStatus = 401; let err = null;
  try { await providers.create({ provider: 'custom', kind: 'custom', baseUrl: mock.url + '/v1', apiKey: 'sk-bad-KEYKEYKEY' }); } catch (e) { err = e; }
  ok(err?.status === 400 && /key/i.test(err.message) && !/KEYKEYKEY/.test(err.message), 'a rejected key is a readable 400: ' + err?.message); mock.modelsStatus = 0;
  err = null; try { await providers.create({ provider: 'custom', kind: 'custom', baseUrl: 'http://127.0.0.1:1/v1' }); } catch (e) { err = e; } ok(err?.status === 400, 'an unreachable URL is a 400');
  err = null; try { await providers.create({ provider: 'google-antigravity', kind: 'subscription' }); } catch (e) { err = e; } ok(err?.status === 400 && /acceptRisk/.test(err.message), 'the experimental subscription is refused without acceptRisk (subscriptions: see cli-engine.test.mjs)');
  err = null; try { await providers.create({ provider: 'openai', kind: 'apikey' }); } catch (e) { err = e; } ok(err?.status === 400, 'an API-key provider needs a key');
  mock.models = [{ id: 'mock-1', context_length: 128000, pricing: { prompt: '0.000001', completion: '0.000002' } }, { id: 'mock-mini', context_window: 32000 }, { id: 'text-embedding-3', context_length: 8000 }];
  const c = await providers.create({ provider: 'custom', kind: 'custom', baseUrl: mock.url + '/v1/', apiKey: 'sk-good-KEYKEYKEY', label: 'Mock' });
  eq([c.hasKey, c.status, c.apiMode, c.baseUrl, c.models.map((m) => [m.id, m.ctx, m.tier, m.enabled])], [true, 'ok', 'chat', mock.url + '/v1', [['mock-1', 128000, 'unknown', true], ['mock-mini', 32000, 'chat', true]]], 'connection');
  // F17: a changed base URL is checked like a new connection; a wrong one is refused and the connection keeps working
  for (const bad of ['http://127.0.0.1:1/v1', mock.url + '/not-an-api']) { err = null; try { await providers.patch(c.id, { baseUrl: bad }); } catch (e) { err = e; } ok(err?.status === 400, 'a wrong base URL is refused: ' + bad + ' → ' + err?.message); }
  eq([providers.publicState({ loggedIn: true }).connections.find((x) => x.id === c.id).baseUrl, providers.publicState({ loggedIn: true }).connections.find((x) => x.id === c.id).status], [mock.url + '/v1', 'ok'], 'and the connection is as it was');
  // F31: the CLI agents are told the real version of WitBox, not a number written into the code
  { const { VERSION } = await import('../server/store.mjs'); ok(/^\d+\.\d+\.\d+$/.test(VERSION) && VERSION === fs.readFileSync(path.join(import.meta.dirname, '../VERSION'), 'utf8').trim(), 'VERSION comes from the VERSION file: ' + VERSION);
    for (const f of ['engine/acp.mjs', 'engine/cli/codex.mjs']) ok(!/version: '\d+\.\d+\.\d+'/.test(fs.readFileSync(path.join(import.meta.dirname, '../server', f), 'utf8')), f + ' sends clientInfo.version = VERSION'); }
  eq(c.models[0].price, { in: 1, out: 2 }, 'price from the listing, per million');
  const raw = fs.readFileSync(providers._test.FILE, 'utf8'); ok(!raw.includes('KEYKEYKEY') && !JSON.stringify(providers.publicState({})).includes('KEYKEYKEY') && !('key' in c), 'the key is sealed on disk and absent from every view');
  ok((fs.statSync(providers._test.FILE).mode & 0o777) === 0o600 && !fs.existsSync(providers._test.FILE + '.lock'), 'file mode 600, lock released');
  const st = providers.publicState({ loggedIn: true }); ok(st.catalog.length >= 20 && st.catalog.filter((p) => p.subscription?.cli && !p.subscription.soon).length === 3 && st.catalog.every((p) => p.id && p.name && Array.isArray(p.kinds) && p.note && 'keyUrl' in p) && AUXKEYS(st.aux), 'catalogue and aux view');
  const id = `p:${c.id}:mock-1`, prov = providerOf(id), eng = engineFor(prov);
  eq([prov.engine, prov.provider, prov.model, eng.id, eng.caps.connectors, eng.caps.ctxWindow, freshLimit(eng.caps), freshLimit(engineFor('claude').caps)], ['generic', 'p:' + c.id, 'mock-1', 'generic', false, 128000, 57600, 90000], 'engine selection and the scaled fresh-session limit');
  eq(engineFor('claude-haiku-5-5').id, 'claude', 'Claude ids stay on the Claude engine');
  mock.script = () => ({ text: 'through the store' }); let res = null; for await (const e of eng.run({ prompt: 'x', model: prov.model, persist: false })) if (e.type === 'result') res = e;
  eq([res.text, mock.requests[0].headers.authorization], ['through the store', 'Bearer sk-good-KEYKEYKEY'], 'a run through engineFor uses the sealed key');
  const p2 = await providers.patch(c.id, { label: 'Renamed', models: { 'mock-mini': { enabled: false, ctx: 70000 }, 'manual-model': { enabled: true } }, auxModel: 'mock-1' });
  eq([p2.label, p2.auxModel, p2.models.map((m) => [m.id, m.enabled, m.ctx, m.tier])], ['Renamed', 'mock-1', [['mock-1', true, 128000, 'unknown'], ['mock-mini', false, 70000, 'unknown'], ['manual-model', true, null, 'unknown']]], 'patch');
  eq(providers.publicModels().map((m) => [m.id, m.engine, m.connectors, m.tier, m.provider]), [[id, 'generic', false, 1, 'Renamed'], [`p:${c.id}:manual-model`, 'generic', false, 1, 'Renamed']], 'rows of state.models (a server on this machine is price class 1)');
  eq(providers.setFallback({ models: [id, 'claude-haiku-5-5'] }), [id, 'claude-haiku-5-5'], 'fallback chain'); eq(providers.setAux({ memory: id, draft: null }).memory, id, 'aux override');
  err = null; try { providers.setAux({ memory: 'p:nope:x' }); } catch (e) { err = e; } ok(err?.status === 400, 'unknown aux model refused');
  const { auxModel } = await import('../server/engine/aux.mjs'); eq([auxModel('memory'), auxModel('classify'), auxModel('routine', { routine: { trigger: { type: 'interval' } } })], [id, 'claude-haiku-5-5', null], 'the aux router follows the override, others keep their default');
  // probe: a model that does the two-tool round trip is "full"; one that only talks is "chat"
  mock.script = (rq) => (rq.results.length === 0 && !/42|"add"/.test(rq.history.replace(rq.user, '')) ? { calls: [{ name: 'mcp__probe__add', args: { a: 17, b: 25 } }] } : rq.results[0]?.text === '42' ? { calls: [{ name: 'mcp__probe__report', args: { text: '42' } }] } : { text: 'DONE' });
  let pr = await providers.probe(c.id, 'mock-1'); eq([pr.tier, pr.ctx, pr.details.calls.length], ['full', 128000, 2], 'probe: full');
  mock.script = () => ({ text: 'I cannot call tools.' }); pr = await providers.probe(c.id, 'manual-model'); eq(pr.tier, 'chat', 'probe: chat');
  mock.script = (rq) => (rq.results.length ? { text: 'DONE' } : { calls: [{ name: 'mcp__probe__add', args: { a: 1, b: 2 } }] }); pr = await providers.probe(c.id, 'manual-model'); eq(pr.tier, 'limited', 'probe: limited');
  await providers.patch(c.id, { models: { 'mock-1': { ctx: 16000 } } }); mock.script = (rq) => (rq.results.length === 0 ? { calls: [{ name: 'mcp__probe__add', args: { a: 17, b: 25 } }] } : rq.results[0]?.text === '42' ? { calls: [{ name: 'mcp__probe__report', args: { text: '42' } }] } : { text: 'DONE' });
  pr = await providers.probe(c.id, 'mock-1'); ok(pr.tier === 'chat' && pr.details.tools === 'full' && pr.details.reason, 'a window under 64k is "chat" whatever the tools do');
  await providers.patch(c.id, { models: { 'mock-1': { ctx: 128000 } } });
  mock.script = () => ({ status: 401, error: 'bad key' }); err = null; try { await providers.probe(c.id, 'mock-1'); } catch (e) { err = e; } ok(err?.status === 400, 'probe error is a readable 400');
  const r2 = await providers.refresh(c.id); ok(r2.models.find((m) => m.id === 'mock-mini').ctx === 70000 && !r2.models.find((m) => m.id === 'mock-mini').enabled, 'refresh keeps the user\'s choices');
  state.bots.push({ id: 'b1', model: id, fallbackModel: id, sessionId: 's' });
  // F8: deleting a connection never moves its bots onto another kind of model by itself (least of all onto Claude)
  const c2 = await providers.create({ provider: 'custom', kind: 'custom', baseUrl: mock.url + '/v1', label: 'Second' }), id2 = `p:${c2.id}:mock-1`;
  state.bots.push({ id: 'b2', name: 'Two', model: id, sessionId: 's' }, { id: 'b3', name: 'Three', model: 'claude-haiku-5-5', fallbackModel: id });
  const del = providers.remove(c.id);
  eq([del.ok, del.usedBy, state.bots[0].fallbackModel, providers.fallbackChain(), providers.auxChoice('memory')], [true, ['b1', 'b2', 'b3'], undefined, ['claude-haiku-5-5'], null], 'delete cleans references');
  eq(del.bots.map((b) => [b.id, b.action, b.model, b.fallbackCleared]), [['b1', 'moved', id2, true], ['b2', 'moved', id2, false], ['b3', 'kept', 'claude-haiku-5-5', true]], 'bots move to a model of the same kind, and the answer says what was done to each');
  ok(state.bots[0].model === id2 && state.bots[0].sessionId === null && state.bots[2].model === 'claude-haiku-5-5', 'moved within the same kind; a bot on Claude stays where it was');
  const other = await providers.create({ provider: 'lmstudio', kind: 'local', baseUrl: mock.url + '/v1', label: 'Other kind' }); ok(other.kind === 'local' && other.models.some((m) => m.enabled), 'a working connection of ANOTHER kind exists: ' + other.kind);
  const del2 = providers.remove(c2.id); eq(del2.bots.map((b) => [b.id, b.action, b.model]), [['b1', 'none', null], ['b2', 'none', null]], 'with no model of the same kind left the bots are left WITHOUT a model (not moved to another kind of connection)');
  providers.remove(other.id);
  ok(state.bots[0].model === '' && state.bots[0].noModel?.connection === 'Second' && !state.bots.some((b) => b.id !== 'b3' && /claude/.test(b.model)), 'never silently onto the Claude subscription');
  let gone = null; try { providerOf(id); } catch (e) { gone = e; } ok(gone, 'a removed connection gives a clear error');
  ok(ev >= 6, 'the "providers" event fired on every change: ' + ev); state.bots.length = 0;
});
function AUXKEYS(a) { return ['classify', 'memory', 'draft', 'learn', 'routine'].every((k) => k in a); }

await test('migration: local models and the OpenAI add-on become connections; old ids keep resolving', async () => {
  state.settings.localModels = [{ id: 'abc', name: 'My Qwen', baseUrl: mock.url + '/', model: 'qwen3:4b', apiKey: 'local' }];
  state.addons = { openai: { enabled: true, settings: { chatModels: 'gpt-5.1, gpt-5-mini', bots: true }, secrets: { apiKey: seal('sk-oa-KEYKEYKEY') } } };
  const n = providers.migrate(); ok(n > 0, 'migrated'); eq(providers.migrate(), 0, 'running it again changes nothing');
  const a = providerOf('local:abc'), b = providerOf('addon:openai:gpt-5.1');
  eq([a.engine, a.model, a.target.apiMode, a.target.baseUrl, a.target.apiKey, a.target.local], ['generic', 'qwen3:4b', 'anthropic', mock.url, '', true], 'local:<id> runs on the generic engine, same server, same protocol');
  eq([b.engine, b.model, b.target.apiMode, b.target.apiKey, b.target.provider], ['generic', 'gpt-5.1', 'responses', 'sk-oa-KEYKEYKEY', 'openai'], 'the add-on\'s model and key');
  mock.script = () => ({ text: 'local says hi' }); let res = null; for await (const e of engineFor(a).run({ prompt: 'x', persist: false })) if (e.type === 'result') res = e;
  eq([res.text, mock.requests[0].wire, res.costUsd], ['local says hi', 'anthropic', null], 'a migrated local model answers; no price → cost null');
  state.settings.legacyTranslate = true; const old = providerOf('local:abc'); eq([old.engine, old.provider, old.env.ANTHROPIC_BASE_URL], [undefined, 'local:abc', mock.url], 'legacyTranslate brings the translating path back'); eq(engineFor(old).id, 'claude', 'on the Claude engine');
  state.settings.legacyTranslate = false;
});

await test('F6: one turn that reads a big file nine times stays inside a 64k window', async () => {
  const dir = path.join(TMP, 'ws-big'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'big.txt'), Array.from({ length: 2400 }, (_, i) => `line ${i} ` + 'lorem ipsum dolor sit amet '.repeat(3)).join('\n')); // ~190 KB
  const ask = 'Read big.txt nine times and tell me the marker PINEAPPLE-77 at the end.'; let asked = 0;
  mock.script = (rq) => (rq.n <= 9 ? { calls: [{ name: 'Read', args: { file_path: 'big.txt', offset: 1 + (rq.n - 1) * 250 } }] } : { text: 'done reading' });
  const ev = await collect(run(spec('chat', { prompt: ask, builtins: ['Read'], cwd: dir, caps: { ctxWindow: 64000 }, summarize: async () => { asked++; return 'Read big.txt several times; nothing notable yet.'; } })));
  eq(result(ev).text, 'done reading', 'the turn completed');
  const tok = mock.requests.map((r) => Math.ceil(JSON.stringify(r.body).length / 3.6)); ok(Math.max(...tok) < 64000, 'every request is under the window (tokens): ' + tok.join(','));
  const one = ev.filter((e) => e.type === 'tool_result').map((e) => e.text.length); ok(Math.max(...one) <= 52000 && /truncated: lines 1-\d+ of 2400 shown\. Read the rest with offset=/.test(ev.find((e) => e.type === 'tool_result').text), 'one Read returns at most ~50 KB and says how to continue: ' + one.join(','));
  ok(types(ev).includes('compact'), 'compaction ran inside the turn'); ok(mock.requests[mock.requests.length - 1].history.includes(ask), 'the user\'s request is still there, word for word');
  // even with a summariser that fails and one enormous message, nothing larger than the window is sent
  mock.requests.length = 0; mock.n = 0; mock.script = () => ({ text: 'ok' });
  await collect(run(spec('chat', { prompt: 'x '.repeat(200000), caps: { ctxWindow: 64000 }, summarize: async () => { throw new Error('no summariser'); } })));
  ok(Math.ceil(JSON.stringify(mock.requests[0].body).length / 3.6) < 64000, 'a message larger than the window is cut to fit');
});

await test('F12: a key the provider echoes back is hidden by value, whatever it looks like; F20: odd model lists', async () => {
  const KEY = 'AIzaSyD-Unusual_Key.Without+AKnownPrefix/1234';
  for (const echo of [KEY, Buffer.from(KEY).toString('base64'), encodeURIComponent(KEY), KEY.toUpperCase()]) {
    mock.script = () => ({ status: 500, error: `API key not valid: ${echo}. Please pass a valid API key.` }); let err = null;
    try { await collect(run(spec('chat', { prompt: 'hi', target: { apiKey: KEY, noRetry: true } }))); } catch (e) { err = e; }
    ok(err && !err.message.includes(echo) && !explain(err, true, 'Mock').includes(echo) && /key hidden|…/.test(err.message), 'hidden in the error and in what the owner is told: ' + err?.message);
  }
  const saved = mock.models; mock.models = ['mock-1', null, 'mock-1', 'org/model:free', 'other/model:free', '../../etc/passwd'];
  let c = null; try { c = await providers.create({ provider: 'custom', kind: 'custom', baseUrl: mock.url + '/v1', label: 'Odd' }); } finally { mock.models = saved; }
  const names = c.models.map((m) => m.name); eq(c.models.map((m) => m.id), ['mock-1', 'org/model:free', 'other/model:free', '../../etc/passwd'], 'a hole and a duplicate are dropped, the connection is kept');
  eq(new Set(names).size, names.length, 'no two models carry the same display name: ' + names.join(', ')); providers.remove(c.id);
});

await test('F9: a silent provider is given up on at the first-byte timeout; with a fallback waiting it is not asked twice', async () => {
  mock.script = () => ({ hang: true }); const notes = [];
  let t0 = Date.now(), err = null; try { await collect(run(spec('chat', { prompt: 'hi', target: { firstByteMs: 400 }, hasFallback: () => true, notify: (e) => notes.push(e.type) }))); } catch (e) { err = e; }
  ok(err?.kind === 'timeout' && err.firstByte && mock.requests.length === 1 && Date.now() - t0 < 2500, `one request, then on to the fallback (${mock.requests.length} requests, ${Date.now() - t0} ms)`);
  mock.requests.length = 0; t0 = Date.now(); err = null; try { await collect(run(spec('chat', { prompt: 'hi', target: { firstByteMs: 400 } }))); } catch (e) { err = e; }
  ok(err?.kind === 'timeout' && mock.requests.length === 2 && Date.now() - t0 < 4000, `without a fallback: asked once more, then it ends (${mock.requests.length} requests)`);
  const { FIRST_BYTE } = await import('../server/engine/wire.mjs'); eq(FIRST_BYTE, 45000, 'the default patience for the first byte is 45 s');
  // through the chain: the fallback answers within the first-byte time, not after minutes
  mock.requests.length = 0; mock.script = (rq) => (rq.body.model === 'mock-1' ? { hang: true } : { text: 'from the fallback' }); t0 = Date.now();
  const ran = await tryChain(['mock-1', 'mock-mini'], async (m, i) => { let res = null; for await (const e of run(spec('chat', { prompt: 'hi', target: { model: m, firstByteMs: 400 }, hasFallback: () => i === 0 }))) if (e.type === 'result') res = e; return res; });
  ok(ran.result.text === 'from the fallback' && ran.model === 'mock-mini' && Date.now() - t0 < 2500 && mock.requests.length === 2, 'failover after one silent request: ' + (Date.now() - t0) + ' ms');
});

// ---- 1.19 N12: undici's own 300 s limits must not cut the long patience; a stall is the same on every wire
console.log('N12: transport patience and stalls');
await test('N12: a slow but alive provider is not cut by undici\'s own limits (here shrunk to 400 ms) on any wire', async () => {
  const K = Symbol.for('undici.globalDispatcher.1'); await (await fetch('data:,')).text(); const orig = globalThis[K];
  // the stand-in for undici's defaults: a global dispatcher far less patient than the connection
  globalThis[K] = new orig.constructor({ headersTimeout: 400, bodyTimeout: 400 });
  try {
    for (const w of WIRES) {
      mock.requests.length = 0; mock.n = 0; mock.script = () => ({ text: 'slow-but-alive answer', headMs: 900, chunkMs: 700 });
      let ev, err = null; try { ev = await collect(run(spec(w, { prompt: 'hi', target: { firstByteMs: 5000, idleMs: 5000, noRetry: true } }))); } catch (e) { err = e; }
      ok(!err, `${w}: not cut: ${err?.message}`); eq(result(ev).text, 'slow-but-alive answer', w + ': the whole answer arrived');
    }
    // and the dispatcher carries limits just beyond our own patience, also for a local server's 30 minutes
    const { _test: W } = await import('../server/engine/wire.mjs');
    const d = await W.dispatcherFor({ firstByteMs: 30 * 60000, idleMs: 10 * 60000 }); ok(d && typeof d.dispatch === 'function', 'a dispatcher of its own');
    ok(d !== await W.dispatcherFor({ firstByteMs: 1000, idleMs: 1000 }), 'one per patience');
  } finally { await globalThis[K].close?.().catch?.(() => {}); globalThis[K] = orig; }
});
await test('N12: our own timers decide — first byte, a silent stream, a stall after text: the same on every wire, with env overrides', async () => {
  for (const w of WIRES) {
    mock.requests.length = 0; mock.n = 0; mock.script = () => ({ text: 'SHOWN-PART-1 and the rest', stall: true });
    const seen = []; let err = null; const t0 = Date.now();
    try { for await (const e of run(spec(w, { prompt: 'hi', target: { idleMs: 500, noRetry: true } }))) if (e.type === 'text_delta') seen.push(e.text); } catch (e) { err = e; }
    ok(err?.kind === 'timeout' && !err.firstByte && Date.now() - t0 < 3000, `${w}: a stall after text is a timeout (${err?.message})`);
    eq(seen.join(''), 'SHOWN-PART-1', w + ': what was streamed before the stall reached the caller');
    eq(mock.requests.length, 1, w + ': text was shown — the same model is not asked again');
  }
  process.env.WITBOX_FIRST_BYTE_MS = '300'; process.env.WITBOX_IDLE_MS = '300';
  try {
    mock.script = () => ({ hang: true }); let err = null, t0 = Date.now();
    try { await collect(run(spec('anthropic', { prompt: 'hi', target: { firstByteMs: 30 * 60000, idleMs: 10 * 60000, noRetry: true }, hasFallback: () => true }))); } catch (e) { err = e; }
    ok(err?.firstByte && Date.now() - t0 < 2000, 'WITBOX_FIRST_BYTE_MS wins over a local connection\'s 30 minutes: ' + (Date.now() - t0) + ' ms');
  } finally { delete process.env.WITBOX_FIRST_BYTE_MS; delete process.env.WITBOX_IDLE_MS; }
});
await test('N12: after a tool call, a silent provider is not asked twice when a fallback waits (the turn can move on)', async () => {
  const log = []; mock.script = (rq) => (rq.n === 1 ? { calls: [{ name: 'mcp__bot__echo', args: { text: 'one' } }] } : { hang: true });
  let err = null; const t0 = Date.now();
  try { await collect(run(spec('chat', { prompt: 'go', tools: [echo(log)], target: { firstByteMs: 400 }, hasFallback: () => true }))); } catch (e) { err = e; }
  ok(err?.firstByte && mock.requests.length === 2 && Date.now() - t0 < 2500, `step 2: one request, then the error goes up to the chain (${mock.requests.length} requests)`);
  eq(log, [{ text: 'one' }], 'the tool of step 1 ran');
});

// ---- 1.19 N11: the Claude engine's text reaches the same checkpoint path; its SDK record completes a cut turn
console.log('N11: Claude engine stream and SDK session record');
await test('N11: SDK partial messages become the same text events the checkpoint saves (no real SDK call)', async () => {
  const { _test: C } = await import('../server/engine/claude.mjs');
  const sdk = [{ type: 'system', subtype: 'init', session_id: 'S1' }, { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', content_block: { type: 'text', text: '' } } },
    ...['Hello ', 'from ', 'Claude'].map((t) => ({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } } })),
    { type: 'stream_event', parent_tool_use_id: 'sub', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'SUBAGENT' } } }];
  const ev = sdk.flatMap((m) => [...C.neutral(m)]);
  eq(ev.map((e) => e.type), ['init', 'text_start', 'text_delta', 'text_delta', 'text_delta'], 'events'); eq(ev.filter((e) => e.type === 'text_delta').map((e) => e.text).join(''), 'Hello from Claude', 'text'); eq(ev[0].sessionId, 'S1', 'the session id that the chat message keeps (meta.sdkSession)');
});
await test('N11: reconcile — only ever more text, in order; a turn still in a tool is not "complete"; no file, no change', async () => {
  const R = await import('../server/engine/claude-session.mjs'), root = path.join(TMP, 'cc'), dir = path.join(root, 'projects', '-w'); fs.mkdirSync(dir, { recursive: true });
  const ts = Date.now(), at = (d) => new Date(ts + d).toISOString();
  fs.writeFileSync(path.join(dir, 'abc.jsonl'), [{ type: 'assistant', timestamp: at(1000), message: { id: 'a', content: [{ type: 'text', text: 'Part one, complete.' }, { type: 'tool_use', id: 't', name: 'Read', input: {} }], stop_reason: 'tool_use' } },
    { type: 'user', timestamp: at(1500), message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }] } }].map((o) => JSON.stringify(o)).join('\n') + '\n');
  eq(R.transcriptFile('abc', root), path.join(dir, 'abc.jsonl'), 'found under projects/*'); eq(R.transcriptFile('../x', root), null, 'an odd id is not a path');
  let m = { ts, blocks: [{ type: 'text', text: 'Part' }, { type: 'tool', name: 'Read' }], meta: { sdkSession: 'abc' } };
  eq(R.reconcile(m, { root }), { changed: true, complete: false }, 'more text, not complete'); eq(m.blocks.map((b) => b.text || b.type), ['Part one, complete.', 'tool'], 'the saved block grew in place');
  m = { ts, blocks: [{ type: 'text', text: 'Part one, complete. And what WitBox saw later.' }], meta: { sdkSession: 'abc' } };
  eq(R.reconcile(m, { root }).changed, false, 'never shorter'); eq(R.reconcile({ ts, blocks: [], meta: { sdkSession: 'nope' } }, { root }).changed, false, 'no record, no change');
});

await mock.close();
console.log(`\n${fail ? 'FAILED' : 'ALL PASS'} — ${pass}/${pass + fail}` + (fail ? '\n  ' + failed.join('\n  ') : ''));
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
