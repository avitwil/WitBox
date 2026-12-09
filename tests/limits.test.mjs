// Used-up quotas steer automatic mode (server/limits.mjs).  Run: node tests/limits.test.mjs
import os from 'node:os'; import path from 'node:path'; import fs from 'node:fs';
const DATA = process.env.WITBOX_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-limits-'));
process.env.WITBOX_NO_SCHEDULER = '1';
const conn = (id, provider, cli, label, models) => ({ id, provider, label, kind: 'subscription', cli, baseUrl: '', apiMode: 'cli', key: null, status: 'ok', error: null, addedAt: 1, checkedAt: 1, models: models.map((m) => ({ id: m, name: m, ctx: 400000, enabled: true, tier: 'full', probedAt: 1, price: null })), auxModel: '', account: { email: '', plan: '' }, riskAcceptedAt: 1 });
fs.writeFileSync(path.join(DATA, 'providers.json'), JSON.stringify({ v: 1, aliases: {}, aux: {}, fallback: [], connections: [
  conn('gpt00001', 'chatgpt', 'codex', 'ChatGPT', ['gpt-6.2-sol', 'gpt-6-luna']),
  conn('agy00001', 'google-antigravity', 'agy', 'Google Antigravity', ['gemini-4-neon', 'claude-sonnet-5-5', 'gpt-oss-120b']),
] }));
const L = await import('../server/limits.mjs');
const { state } = await import('../server/store.mjs');
const agent = await import('../server/agent.mjs');
let pass = 0, fail = 0; const failed = [];
async function test(name, fn) { L._test.reset(); try { await fn(); pass++; console.log('  ✓ ' + name); } catch (e) { fail++; failed.push(name); console.log('  ✗ ' + name + '\n      ' + e.message); } }
const eq = (a, b, what = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, what) => { if (!v) throw new Error(what); };

const T0 = Date.now(), H = 3600e3, iso = (t) => new Date(t).toISOString();
const GPT = 'p:gpt00001:gpt-6.2-sol', GEM = 'p:agy00001:gemini-4-neon', AGY_CLAUDE = 'p:agy00001:claude-sonnet-5-5', AGY_GPT = 'p:agy00001:gpt-oss-120b';
const claude = (five, week, opus = 0) => () => Promise.resolve({ five_hour: { utilization: five, resets_at: iso(T0 + 2 * H) }, seven_day: { utilization: week, resets_at: iso(T0 + 100 * H) }, seven_day_opus: { utilization: opus, resets_at: iso(T0 + 90 * H) } });
const subs = (rows) => () => Promise.resolve(rows);
const gpt = (five, week) => ({ id: 'gpt00001', windows: [{ group: '', minutes: 300, used: five, resetsAt: T0 + 3 * H }, { group: '', minutes: 10080, used: week, resetsAt: T0 + 50 * H }] });
const agy = (gem5, gemW, oth5 = 0, othW = 0) => ({ id: 'agy00001', windows: [{ group: 'Gemini Models', minutes: 10080, used: gemW, resetsAt: T0 + 60 * H }, { group: 'Gemini Models', minutes: 300, used: gem5, resetsAt: T0 + 4 * H }, { group: 'Claude and GPT models', minutes: 10080, used: othW, resetsAt: null }, { group: 'Claude and GPT models', minutes: 300, used: oth5, resetsAt: T0 + 1 * H }] });

console.log('limits');
await test('nothing is known: nothing is blocked', async () => { for (const m of ['claude-opus-5-5', GPT, GEM]) eq(L.blockOf(m), null); });

await test('a full 5-hour window blocks until it resets, and the work may come back after it', async () => {
  L._test.usage = claude(100, 40); await L.refresh();
  const b = L.blockOf('claude-sonnet-5-5'); eq([b.kind, b.hours, b.label, b.sub, b.until], ['hours', 5, 'Claude', true, T0 + 2 * H]);
  eq(L.blockOf(GPT), null, 'another account');
  L._test.now = () => T0 + 2 * H + 1000; eq(L.blockOf('claude-sonnet-5-5'), null, 'after the reset');
});

await test('a full weekly window blocks until the week resets, also once the 5 hours passed', async () => {
  L._test.usage = claude(100, 100); await L.refresh();
  eq([L.blockOf('claude-haiku-5-5').kind, L.blockOf('claude-haiku-5-5').until], ['week', T0 + 100 * H]);
  L._test.now = () => T0 + 6 * H; eq(L.blockOf('claude-haiku-5-5').kind, 'week');
  L._test.now = () => T0 + 101 * H; eq(L.blockOf('claude-haiku-5-5'), null);
});

await test('a window of one group of models blocks only that group', async () => {
  L._test.usage = claude(10, 10, 100); await L.refresh();
  eq(L.blockOf('claude-opus-5-5')?.group, 'Opus'); eq(L.blockOf('claude-sonnet-5-5'), null); eq(L.blockOf('claude-haiku-5-5'), null);
  L._test.reset(); L._test.quotas = subs([agy(100, 20)]); await L.refresh();
  eq([L.blockOf(GEM).group, L.blockOf(GEM).kind, L.blockOf(GEM).until], ['Gemini Models', 'hours', T0 + 4 * H]);
  eq(L.blockOf(AGY_CLAUDE), null, 'the other models of the same account stay usable'); eq(L.blockOf(AGY_GPT), null);
  L._test.reset(); L._test.quotas = subs([agy(0, 0, 100, 0)]); await L.refresh();
  eq(L.blockOf(GEM), null); eq(L.blockOf(AGY_CLAUDE)?.group, 'Claude and GPT models'); eq(L.blockOf(AGY_GPT)?.kind, 'hours');
});

await test('a quota failure: the report is read again and says which window; with no full window the account rests a few minutes', async () => {
  let asked = 0; L._test.quotas = () => { asked++; return Promise.resolve([gpt(100, 30)]); };
  const b = await L.hit(GPT); ok(asked === 1, 'asked again'); eq([b.kind, b.until, b.label], ['hours', T0 + 3 * H, 'ChatGPT']);
  L._test.reset(); L._test.quotas = subs([gpt(60, 30)]);
  const s = await L.hit(GPT); eq(s.kind, 'short'); ok(s.until > Date.now() + 5 * 60000 && s.until < Date.now() + 15 * 60000, 'a few minutes');
  L._test.now = () => Date.now() + 16 * 60000; eq(L.blockOf(GPT), null, 'and then it is tried again');
  L._test.reset(); L._test.quotas = subs([agy(50, 20)]);
  const g = await L.hit(GEM); eq(g.kind, 'short'); eq(L.blockOf(AGY_CLAUDE), null, 'only the failed model\'s group rests');
});

await test('the chat is told once per limit and bot; the note names who carries on', async () => {
  L._test.usage = claude(100, 40); await L.refresh(); const b = L.blockOf('claude-opus-5-5');
  eq([L.firstTime('bot1', b), L.firstTime('bot1', b), L.firstTime('bot2', b)], [true, false, true]);
  const n = L.note(b, GPT); eq([n.label, n.kind, n.hours, n.to, n.toSub, n.same, n.toModel], ['Claude', 'hours', 5, 'ChatGPT', true, false, GPT]);
  L._test.reset(); L._test.quotas = subs([agy(100, 20)]); await L.refresh();
  eq(L.note(L.blockOf(GEM), AGY_CLAUDE).same, true, 'the same account, another group of models');
});

console.log('automatic mode');
state.settings.autoAll = true; state.settings.autoModels = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'];
const bot = { id: 'b1', name: 'B', model: 'claude-sonnet-5-5', modelMode: 'auto', effortMode: 'manual', effort: 'medium' };
const acct = (m) => L.accountOf(m).id;
await test('a short request goes to an account that still has quota, and the choice says what was skipped', async () => {
  const free = await agent.chooseModel(bot, 'hi'); ok(free.model, 'a model'); eq(free.skipped, null);
  if (acct(free.model) === 'claude') L._test.usage = claude(100, 40); else L._test.quotas = subs([acct(free.model) === 'p:gpt00001' ? gpt(100, 30) : agy(100, 100, 100, 100)]);
  await L.refresh({ force: true });
  const c = await agent.chooseModel(bot, 'hi');
  ok(acct(c.model) !== acct(free.model), `moved off ${free.model}: ${c.model}`); eq(c.skipped?.model, free.model); eq(c.skipped.block.kind, acct(free.model) === 'p:agy00001' ? 'week' : 'hours');
  ok(c.alternates.every((m) => !L.blockOf(m)), 'the next ones to try have quota too');
});
await test('every account is out: the choice is made from all of them, as before', async () => {
  const free = await agent.chooseModel(bot, 'hi');
  L._test.usage = claude(100, 100); L._test.quotas = subs([gpt(100, 100), agy(100, 100, 100, 100)]); await L.refresh({ force: true });
  const c = await agent.chooseModel(bot, 'hi'); eq(c.model, free.model); eq(c.skipped, null);
});
await test('a bot on a fixed model is not moved', async () => {
  L._test.usage = claude(100, 100); await L.refresh({ force: true });
  eq((await agent.chooseModel({ ...bot, modelMode: 'manual' }, 'hi')).model, 'claude-sonnet-5-5');
});

console.log(`\n${fail ? 'FAILED' : 'ALL PASS'} — ${pass}/${pass + fail}` + (fail ? '\n  ' + failed.join('\n  ') : '')); process.exit(fail ? 1 : 0);
