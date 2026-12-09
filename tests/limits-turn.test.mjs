// A whole turn in automatic mode when an account's quota runs out (server/limits.mjs, server/agent.mjs): two accounts
// on the mock model, real turns through server/agent.mjs.   Run: node tests/limits-turn.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import { startMock } from './mock-llm.mjs';

register('./helpers/fake-pc-hooks.mjs', import.meta.url);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'witbox-limits-turn-'));
process.env.WITBOX_DATA = path.join(TMP, 'data'); process.env.PC_BACKEND = 'containers'; process.env.WITBOX_NO_SCHEDULER = '1';
const logged = []; for (const k of ['log', 'error', 'warn']) { const o = console[k]; console[k] = (...a) => { logged.push(a.map(String).join(' ')); if (k === 'log' && /^(  ok|  FAIL|\n?(ALL PASS|FAILED))/.test(String(a[0]))) o(...a); }; }

const { state, createBot } = await import('../server/store.mjs');
const agent = await import('../server/agent.mjs');
const providers = await import('../server/providers/store.mjs');
const L = await import('../server/limits.mjs');
let pass = 0, fail = 0; const failed = [];
const ok = (v, what) => { if (!v) throw new Error(what); };
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`.slice(0, 600)); };
async function test(name, fn) { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.stack || e).split('\n').slice(0, 4).join('\n       ')); } }

// two accounts, each its own mock server; `out` names the one whose quota is used up
const mocks = { A: await startMock(), B: await startMock() }; let out = null;
const chats = { A: 0, B: 0 };
for (const k of ['A', 'B']) mocks[k].script = (rq) => { if (!rq.tools.length) return { text: '{"complexity":2,"effort":"low","kind":"chat","accounts":false}' }; chats[k]++; return out === k ? { status: 429, error: 'You have reached your usage limit for this plan.' } : { text: 'answered by ' + k }; };
state.settings.language = 'en'; state.settings.liveMemory = false; state.settings.autoAll = true; state.settings.autoModels = [];
const conn = {}; for (const k of ['A', 'B']) conn[k] = await providers.create({ provider: 'custom', kind: 'custom', baseUrl: mocks[k].url + '/v1', apiKey: 'sk-test-' + k.repeat(12), label: 'Account ' + k });
const model = (k) => providers.publicModels().find((m) => m.id.startsWith(`p:${conn[k].id}:`) && /mock-1$/.test(m.id)).id;
for (const k of ['A', 'B']) for (const m of providers.publicModels().filter((x) => x.id.startsWith(`p:${conn[k].id}:`) && x.id !== model(k))) await providers.update?.(conn[k].id, { models: { [m.id.split(':').pop()]: { enabled: false } } });
providers.setAux({ classify: model('A'), memory: model('A'), draft: model('A'), learn: model('A'), routine: model('A') });
const bot = createBot({ name: 'Auto', model: model('A'), modelMode: 'auto', effortMode: 'manual', effort: 'low' }); bot.learning = false; bot.pcUser = 'bot';
const who = (id) => (id.startsWith(`p:${conn.A.id}:`) ? 'A' : id.startsWith(`p:${conn.B.id}:`) ? 'B' : id);
const say = async (text) => { const r = await agent.sendMessage(bot, text, { source: 'chat' }); return r.message; };
const textOf = (m) => m.blocks.filter((b) => b.type === 'text').map((b) => b.text).join(' ');

let first, other;
await test('with quota everywhere a turn runs on one account and says nothing about quotas', async () => {
  const m = await say('Please tell me something about the weather today.');
  first = who(m.meta.model); other = first === 'A' ? 'B' : 'A';
  ok(['A', 'B'].includes(first), 'ran on one of the two accounts: ' + m.meta.model + ' ' + m.error); eq(m.status, 'done', 'status'); eq(m.meta.quota, undefined, 'no quota note');
});
await test('the account runs out in the middle: the other one answers, and the chat says which ran out and who carries on', async () => {
  out = first; const before = { ...chats };
  const m = await say('Please tell me something about the weather tomorrow.');
  eq([m.status, textOf(m)], ['done', 'answered by ' + other], 'the answer'); eq(who(m.meta.model), other, 'the model that answered');
  ok(chats[first] > before[first], 'the first account was tried');
  eq(m.meta.quota?.length, 1, 'one note'); const q = m.meta.quota[0];
  eq([q.label, q.sub, q.kind, q.to, q.same, who(q.toModel)], ['Account ' + first, false, 'short', 'Account ' + other, false, other], 'the note');
  ok(q.until > Date.now(), 'until when');
  ok(L.blockOf(model(first)) && !L.blockOf(model(other)), 'the account rests');
});
await test('the next turn goes straight to the account that has quota, without trying the empty one and without saying it again', async () => {
  const before = { ...chats };
  const m = await say('Please tell me something about the weather next week.');
  eq([m.status, textOf(m), who(m.meta.model)], ['done', 'answered by ' + other, other], 'the answer');
  eq(chats[first], before[first], 'the empty account was not asked'); eq(m.meta.quota, undefined, 'said once');
  eq(m.meta.failed, undefined, 'nothing failed');
});
await test('another bot hears of it the first time it is steered away', async () => {
  const b2 = createBot({ name: 'Auto2', model: model('A'), modelMode: 'auto', effortMode: 'manual', effort: 'low' }); b2.learning = false; b2.pcUser = 'bot';
  const m = (await agent.sendMessage(b2, 'Please tell me something about the weather today.', { source: 'chat' })).message;
  eq([m.status, who(m.meta.model)], ['done', other], 'the answer'); eq([m.meta.quota?.[0]?.label, m.meta.quota?.[0]?.to], ['Account ' + first, 'Account ' + other], 'the note');
});
await test('once the limit has passed the work may come back to the account', async () => {
  out = null; L._test.now = () => Date.now() + 5 * 60000;
  ok(!L.blockOf(model(first)), 'no longer blocked');
  const m = await say('Please tell me something about the weather today.');
  eq([m.status, who(m.meta.model), m.meta.quota], ['done', first, undefined], 'back on the first account');
});
await test('every account is out: the turn fails with the quota error, as before', async () => {
  L._test.reset(); out = 'A'; mocks.B.script = () => ({ status: 429, error: 'You have reached your usage limit for this plan.' });
  const m = await say('Please tell me something about the weather today.');
  eq(m.status, 'error', 'status'); ok(/rate limit or quota/i.test(m.error), 'the error: ' + m.error);
});

for (const k of ['A', 'B']) await mocks[k].close?.();
console.log(`\n${fail ? 'FAILED' : 'ALL PASS'} — ${pass}/${pass + fail}` + (fail ? '\n  ' + failed.join('\n  ') : '')); process.exit(fail ? 1 : 0);
