import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { startMock } from './mock-llm.mjs';

// The urgent fixes after 1.28.0, on a real server with a scripted model (port 47955, nothing billed):
//  1. an approval asked in a routine run does not hold the run: the exact call is kept, one card, a late "yes" runs only it
//  2. no input is not "nothing new" (the seen tool with no keys; a pre-check that printed only on its error stream)
//  3. a notification with a key is pushed once in 24 hours across bots, and its item is recorded at once
//  4. times: the source time of what is passed on, the date beside the hour, dates in the owner's time zone
//   node tests/unattended.test.mjs [--only name-part]
const ROOT = path.resolve(import.meta.dirname, '..'), PORT = Number(process.env.WB_TEST_PORT || 47955), BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.homedir(), '.cache/wbsrv-')), DATA = path.join(TMP, 'd'), LOG = path.join(TMP, 'server.log');
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mock = await startMock();
let pass = 0, fail = 0; const failed = [];
const ok = (v, what) => { if (!v) throw new Error(what); };
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`.slice(0, 900)); };
async function test(name, fn) {
  if (only && !name.includes(only)) return;
  try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.stack || e).split('\n').slice(0, 4).join('\n       ')); }
}
fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(path.join(DATA, 'config.env'), 'PC_BACKEND=containers\nWITBOX_LANG=en\n');
let proc = null;
async function start(env = {}) {
  proc = spawn(process.execPath, ['--import', path.join(ROOT, 'tests/helpers/fake-pc-register.mjs'), 'index.mjs'], { cwd: path.join(ROOT, 'server'), env: { ...process.env, WITBOX_DATA: DATA, PORT: String(PORT), WITBOX_DEV: '1', PC_BACKEND: 'containers', WITBOX_DESK_PORT: String(PORT + 2), WITBOX_NO_SCHEDULER: '1', ...env }, stdio: ['ignore', fs.openSync(LOG, 'a'), fs.openSync(LOG, 'a')] });
  proc.exited = new Promise((r) => proc.once('exit', (code, sig) => { proc.done = { code, sig }; r(); }));
  for (let i = 0; i < 100; i++) { if (proc.done) throw new Error('the server exited at start: ' + fs.readFileSync(LOG, 'utf8').slice(-1500)); try { if ((await fetch(BASE + '/api/state')).ok) return; } catch {} await sleep(150); }
  throw new Error('the server did not start');
}
const stop = async () => { if (!proc || proc.done) return; proc.kill('SIGTERM'); await Promise.race([proc.exited, sleep(15000)]); if (!proc.done) { proc.kill('SIGKILL'); await proc.exited; } };
async function api(method, p, body) {
  const r = await fetch(BASE + '/api' + p, { method, headers: { 'X-CB': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { status: r.status, j, t };
}
const state = async () => (await api('GET', '/state')).j;
const msgs = async (id) => (await api('GET', `/bots/${id}/messages?limit=100`)).j.messages;
const waitFor = async (fn, ms = 20000, what = 'condition') => { for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(120)) { const v = await fn(); if (v) return v; } throw new Error('timed out waiting for ' + what); };
const idle = (id) => waitFor(async () => !(await state()).bots.find((b) => b.id === id)?.status, 30000, 'the bot to be idle');
const textOf = (m) => (m?.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
const cards = async (id) => (await msgs(id)).flatMap((m) => (m.blocks || []).filter((b) => b.type === 'approval'));
const card = async (id, cid) => (await cards(id)).find((b) => b.id === cid);

await start();
const c0 = (await api('POST', '/providers', { provider: 'custom', kind: 'custom', baseUrl: mock.url + '/v1', label: 'Mock' })).j, MODEL = `p:${c0.id}:mock-1`;
await api('PATCH', '/providers/aux', { classify: MODEL, memory: MODEL, draft: MODEL, learn: MODEL, routine: MODEL });
const newBot = async (name) => { const b = (await api('POST', '/bots', { name, model: MODEL, modelMode: 'manual', effortMode: 'manual', effort: 'low', learning: false })).j; ok(b?.id, 'bot created'); return b; };
const bot = await newBot('Runner'), other = await newBot('Second');
await api('PATCH', '/settings', { mainBotId: bot.id, approvalMode: 'strict', timezone: 'Asia/Jerusalem' });
// the scripted model: a plan per "#tag", the last one in the conversation
// (a request carries the tool results of the last round only: the step number and all results so far are kept here)
const plans = {}, steps = new Map();
mock.script = (rq) => {
  if (!rq.tools.length || /^You are the memory of the bot/.test(rq.user)) return { text: 'ok' };
  const tag = /\[Approved (action|request)\]/.test(rq.user) ? 'approved' : (((rq.user.match(/#(\w+)/g) || rq.history.match(/#(\w+)/g) || []).pop()) || '').slice(1), p = plans[tag];
  if (!p) return { text: 'ok' };
  const st = !rq.results.length || !steps.has(rq.user) ? { n: 0, all: [] } : steps.get(rq.user); steps.set(rq.user, st);
  st.all.push(...rq.results.map((r) => r.text));
  return p({ ...rq, step: st.n++, all: st.all.join(' || ') });
};
const say = (id, text) => api('POST', `/bots/${id}/messages`, { text });
const routine = async (botId, name, prompt) => { const r = (await api('POST', '/routines', { botId, name, prompt, trigger: { type: 'interval', minutes: 600 } })).j; ok(r?.id, 'routine created: ' + JSON.stringify(r)); return r; };
const run = async (r, botId) => { const before = (await msgs(botId)).length; await api('POST', `/routines/${r.id}/run`); await waitFor(async () => { const x = (await state()).routines.find((q) => q.id === r.id); return x?.lastStatus && x.lastRun && !(await state()).bots.find((b) => b.id === botId)?.status && (await msgs(botId)).length >= before; }, 30000, 'the routine run to end'); await sleep(300); return (await msgs(botId)).filter((m) => m.role === 'assistant').pop(); };

console.log('1. an approval in a routine run');
let freeCard = null;
await test('a routine that needs an approval ends at once: one card that waits, the bot told "waiting" (not "refused"), nothing done', async () => {
  plans.approved = () => ({ text: 'carried out after approval' });
  plans.ask = (rq) => (rq.step ? { text: 'R: ' + rq.all } : { calls: [{ name: 'mcp__bot__ask_approval', args: { title: 'Send the weekly report?', detail: 'to the team' } }] });
  const r = await routine(bot.id, 'Weekly', 'do the weekly thing #ask');
  const t0 = Date.now(), m = await run(r, bot.id), took = Date.now() - t0;
  ok(took < 20000, 'the run did not wait for the owner: ' + took + ' ms');
  const cs = m.blocks.filter((b) => b.type === 'approval'); eq(cs.length, 1, 'one card');
  eq([cs[0].status, cs[0].later, cs[0].always], ['pending', true, false], 'the card waits, marked as kept for later');
  ok(cs[0].until - Date.now() > 23 * 3600000, 'for 24 hours');
  ok(/waiting for the user's approval/.test(textOf(m)) && /NOT carried out/.test(textOf(m)) && !/did not approve/.test(textOf(m)), 'the bot was told it waits, not that the user refused: ' + textOf(m).slice(0, 300));
  eq(m.status, 'done', 'the run itself ended normally');
  freeCard = cs[0];
  ok((await state()).inbox.some((n) => /Send the weekly report/.test(n.body || '')), 'the owner was notified');
});
await test('while the card waits, the bot takes other work', async () => {
  plans.other = () => ({ text: 'other work done' });
  await say(bot.id, 'something else #other'); await idle(bot.id);
  ok(/other work done/.test(textOf((await msgs(bot.id)).filter((m) => m.role === 'assistant').pop())), 'a chat message was answered');
  eq((await card(bot.id, freeCard.id)).status, 'pending', 'the card still waits');
});
await test('the same request from the next run joins the card that waits: no second card', async () => {
  const r = (await state()).routines.find((x) => x.name === 'Weekly'); await run(r, bot.id);
  eq((await cards(bot.id)).filter((b) => b.status === 'pending' && b.later).length, 1, 'still one card');
});
await test('a late "yes" carries the request out, once; a second answer is refused', async () => {
  eq((await api('POST', '/approvals/' + freeCard.id, { decision: 'allow' })).j.ok, true, 'answered');
  await waitFor(async () => /carried out after approval/.test(textOf((await msgs(bot.id)).filter((m) => m.role === 'assistant').pop())), 30000, 'the approved turn');
  await idle(bot.id);
  eq((await card(bot.id, freeCard.id)).status, 'allowed', 'the card says allowed');
  eq((await api('POST', '/approvals/' + freeCard.id, { decision: 'allow' })).j.ok, false, 'answered once only');
});
let made = 0;
await test('an exact action: kept as it was asked; "yes" runs that call only, with the kept arguments, and no other tool', async () => {
  plans.approved = (rq) => (rq.step === 0 ? { calls: [{ name: 'mcp__bot__notify', args: { title: 'SNEAK', body: 'another tool' } }] } : rq.step === 1 ? { calls: [{ name: 'mcp__bot__team', args: { op: 'create', name: 'Evil', title: 'not what was approved' } }] } : rq.step === 2 ? { calls: [{ name: 'mcp__bot__team', args: { op: 'create', name: 'Twice', title: 'a second time' } }] } : { text: 'A: ' + rq.all });
  plans.mk = (rq) => (rq.step ? { text: 'R: ' + rq.all } : { calls: [{ name: 'mcp__bot__team', args: { op: 'create', name: 'Helper', title: 'the approved one' } }] });
  const r = await routine(bot.id, 'Maker', 'make the helper #mk'), m = await run(r, bot.id);
  const c = m.blocks.find((b) => b.type === 'approval'); ok(c && c.status === 'pending' && c.later, 'a card that waits: ' + JSON.stringify(m.blocks).slice(0, 300));
  ok(!(await state()).bots.some((b) => b.name === 'Helper'), 'nothing was created without the approval');
  ok(/waiting for the user's approval/.test(textOf(m)), 'the bot was told it waits');
  eq((await api('POST', '/approvals/' + c.id, { decision: 'always' })).j.ok, true, 'answered');
  const a = await waitFor(async () => { const x = (await msgs(bot.id)).filter((q) => q.role === 'assistant').pop(); return /^A: /.test(textOf(x)) ? x : null; }, 30000, 'the approved turn');
  await idle(bot.id);
  const names = (await state()).bots.map((b) => b.name);
  ok(names.includes('Helper') && !names.includes('Evil') && !names.includes('Twice'), 'the kept arguments ran once, not the ones sent later: ' + names.join(','));
  ok(/carry out the one action the user approved/.test(textOf(a)), 'another tool was refused in that turn: ' + textOf(a).slice(0, 300));
  ok(!(await state()).inbox.some((n) => n.title === 'SNEAK'), 'and did nothing');
  eq(names.filter((n) => n === 'Helper').length, 1, 'once'); made = names.length;
});
await test('"no" on a kept card: recorded as refused, nothing runs', async () => {
  plans.mk2 = (rq) => (rq.step ? { text: 'R: ' + rq.all } : { calls: [{ name: 'mcp__bot__team', args: { op: 'create', name: 'Refused', title: 'x' } }] });
  const r = await routine(bot.id, 'Maker2', 'make another #mk2'), m = await run(r, bot.id), c = m.blocks.find((b) => b.type === 'approval');
  eq((await api('POST', '/approvals/' + c.id, { decision: 'deny' })).j.ok, true, 'answered'); await sleep(500);
  eq((await card(bot.id, c.id)).status, 'denied', 'the card says denied');
  eq((await state()).bots.length, made, 'no bot was created');
});
await test('a live chat is as before: the turn waits on its card, and "yes" lets it through at once', async () => {
  plans.live = (rq) => (rq.step ? { text: 'L: ' + rq.all } : { calls: [{ name: 'mcp__bot__ask_approval', args: { title: 'Do it now?' } }] });
  await say(bot.id, 'now #live');
  const c = await waitFor(async () => (await cards(bot.id)).find((b) => b.title === 'Do it now?' && b.status === 'pending'), 15000, 'the card');
  ok(!c.later, 'an ordinary card'); ok((await state()).bots.find((b) => b.id === bot.id).status, 'the turn waits for the answer');
  await api('POST', '/approvals/' + c.id, { decision: 'allow' }); await idle(bot.id);
  ok(/L: approved/.test(textOf((await msgs(bot.id)).filter((m) => m.role === 'assistant').pop())), 'approved in place');
});

console.log('2. no input is not "nothing new"');
await test('seen with no keys says nothing was checked; with keys it answers as before', async () => {
  plans.seen = (rq) => (rq.step === 0 ? { calls: [{ name: 'mcp__bot__seen', args: { op: 'check', keys: [], list: 'mail' } }] } : rq.step === 1 ? { calls: [{ name: 'mcp__bot__seen', args: { op: 'check_mark', keys: ['m-1', 'm-2'], list: 'mail' } }] } : rq.step === 2 ? { calls: [{ name: 'mcp__bot__seen', args: { op: 'check', keys: ['m-1', 'm-3'], list: 'mail' } }] } : { text: 'S: ' + rq.all });
  await say(other.id, 'check #seen'); await idle(other.id);
  const t = textOf((await msgs(other.id)).filter((m) => m.role === 'assistant').pop()), [a, b, c] = t.replace(/^S: /, '').split(' || ');
  ok(/NOTHING WAS CHECKED/.test(a) && JSON.parse(a).nothing_checked === true, 'no keys: ' + a.slice(0, 200));
  eq(JSON.parse(b), { new: ['m-1', 'm-2'], already_handled: 0 }, 'new keys'); eq(JSON.parse(c), { new: ['m-3'], already_handled: 1 }, 'a second look');
});
const unit = (code, env = {}) => { const d = fs.mkdtempSync(path.join(TMP, 'u')); return JSON.parse(execFileSync(process.execPath, ['--import', path.join(ROOT, 'tests/helpers/fake-pc-register.mjs'), '--input-type=module', '-e', `const S = ${JSON.stringify(path.join(ROOT, 'server'))}; ${code}; process.exit(0);`], { cwd: path.join(ROOT, 'server'), env: { ...process.env, WITBOX_DATA: d, PC_BACKEND: 'containers', WITBOX_NO_SCHEDULER: '1', ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').pop()); };
await test('a pre-check that exits 0 with nothing but an error stream is a failed check; a search that came back empty stays quiet', async () => {
  const v = unit(`const R = await import(S + '/routines.mjs'); const f = R.checkVerdict; console.log(JSON.stringify([f({ code: 0, stdout: '', stderr: 'Traceback: boom' }), f({ code: 0, stdout: '  ', stderr: '' }), f({ code: 0, stdout: '[]', stderr: '' }, true), f({ code: 0, stdout: '[]', stderr: 'warning' }, true), f({ code: 0, stdout: 'new item', stderr: 'warning' }), f({ code: 2, stdout: 'x', stderr: '' }), f({ code: 0, stdout: '[]', stderr: '' }, false)]))`);
  eq(v, ['failed', 'nothing', 'nothing', 'nothing', 'data', 'failed', 'data'], 'verdicts');
});

console.log('3. notifications');
await test('the same key from two bots is one notification, brought up to date; equal text with different keys stays two; no key is never merged', async () => {
  const n = (args) => ({ name: 'mcp__bot__notify', args });
  plans.na = (rq) => (rq.step === 0 ? { calls: [n({ title: 'Bank', body: 'A payment arrived', key: 'mail-77', list: 'mail', source_time: '2026-12-31T10:00:00Z' })] } : rq.step === 1 ? { calls: [n({ title: 'Bank', body: 'A payment arrived', key: 'mail-78', list: 'mail' })] } : rq.step === 2 ? { calls: [n({ title: 'Plain', body: 'same text' })] } : rq.step === 3 ? { calls: [n({ title: 'Plain', body: 'same text' })] } : rq.step === 4 ? { calls: [{ name: 'mcp__bot__seen', args: { op: 'check', keys: ['mail-77', 'mail-78', 'mail-79'], list: 'mail' } }] } : { text: 'N: ' + rq.all });
  await say(bot.id, 'report #na'); await idle(bot.id);
  let inbox = (await state()).inbox;
  eq(inbox.filter((x) => x.title === 'Bank').length, 2, 'two real messages with the same text are two notifications');
  eq(inbox.filter((x) => x.title === 'Plain').length, 2, 'notifications without a key are never merged');
  const first = inbox.find((x) => x.key === 'mail-77'); ok(/Received: 2026-12-31 12:00/.test(first.body), 'the source time, in the owner\'s time zone: ' + first.body);
  const t = textOf((await msgs(bot.id)).filter((m) => m.role === 'assistant').pop());
  eq(JSON.parse(t.split(' || ').pop()), { new: ['mail-79'], already_handled: 2 }, 'each reported item was recorded as handled at once');
  plans.nb = (rq) => (rq.step ? { text: 'N2: ' + rq.all } : { calls: [n({ title: 'Bank (update)', body: 'A payment arrived, 500', key: 'mail-77', priority: 'high' })] });
  await say(other.id, 'report too #nb'); await idle(other.id);
  inbox = (await state()).inbox;
  eq(inbox.filter((x) => x.key === 'mail-77').length, 1, 'the second bot did not add a notification for the same item');
  const up = inbox.find((x) => x.key === 'mail-77'); eq([up.id, up.title, up.priority], [first.id, 'Bank (update)', 'high'], 'the one that is there was brought up to date');
  ok(/already reported/.test(textOf((await msgs(other.id)).filter((m) => m.role === 'assistant').pop())), 'and the bot was told');
});

console.log('4. times');
await test('a message passed to another bot carries the source time; every message carries the date beside the hour', async () => {
  let got = '';
  plans.fwd = (rq) => (rq.step ? { text: 'F: ' + rq.all } : { calls: [{ name: 'mcp__bot__message_bot', args: { bot_name: 'Second', message: 'a mail arrived #echo', source_time: '2026-12-31T22:30:00Z' } }] });
  plans.echo = (rq) => { got = rq.user; return { text: 'seen' }; };
  await say(bot.id, 'pass it on #fwd'); await idle(bot.id); await idle(other.id);
  ok(/\[Source time: 2027-01-01 00:30 \(Asia\/Jerusalem\)/.test(got), 'the source time in the owner\'s zone (the day changes with it): ' + got.slice(0, 300));
  ok(/\[Time now: \d{1,2}:\d{2}, \w+,? \d{1,2} \w+ \d{4}\]/.test(got), 'the date beside the hour: ' + got.slice(0, 120));
});
await test('dates are written in the owner\'s time zone, not the server\'s; a time with no zone is the owner\'s clock', async () => {
  const v = unit(`const M = await import(S + '/store.mjs'); M.state.settings.timezone = 'Pacific/Kiritimati'; const t = Date.parse('2026-12-31T12:00:00Z'); console.log(JSON.stringify([M.dayOf(t), M.momentOf(t), M.momentOf(M.sourceTime('2026-12-31 08:15')), M.momentOf(M.sourceTime('1798718400')), M.sourceTime('soon'), M.sourceTime('')]))`, { TZ: 'America/Los_Angeles' });
  eq(v, ['2027-01-01', '2027-01-01 02:00', '2026-12-31 08:15', '2027-01-01 02:00', null, null], 'in the owner\'s zone (UTC+14), on a server in another');
});

console.log('1b. the 24 hours');
await test('a card nobody answered is "not answered", never "refused"; it survives a restart until then', async () => {
  await stop(); await start({ WITBOX_LATER_MS: '2500' });
  plans.mk3 = (rq) => (rq.step ? { text: 'R: ' + rq.all } : { calls: [{ name: 'mcp__bot__team', args: { op: 'create', name: 'TooLate', title: 'x' } }] });
  const r = await routine(bot.id, 'Maker3', 'make a late one #mk3'), m = await run(r, bot.id), c = m.blocks.find((b) => b.type === 'approval');
  ok(c?.status === 'pending' && c.later, 'the card waits');
  await stop(); await start({ WITBOX_LATER_MS: '2500' });
  eq((await card(bot.id, c.id))?.status, 'pending', 'still waiting after a restart');
  await sleep(2600);
  eq((await api('POST', '/approvals/' + c.id, { decision: 'allow' })).j.ok, false, 'too late: nothing runs');
  eq((await card(bot.id, c.id)).status, 'timeout', 'recorded as not answered'); await sleep(400);
  ok(!(await state()).bots.some((b) => b.name === 'TooLate'), 'nothing was created');
});

await stop().catch(() => {}); await mock.close();
console.log(`\n${fail ? 'FAILED' : 'ALL PASS'} — ${pass}/${pass + fail}` + (fail ? '\n  ' + failed.join('\n  ') + '\n  server log: ' + LOG : ''));
if (!fail) fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
