import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { startMock } from './mock-llm.mjs';

// The background task of a voice conversation, on a real server with a scripted model (port 47965, nothing billed):
// a spoken turn hands real work to a task of the same bot, and the conversation goes on while it runs.
//   node tests/voice-job.test.mjs [--only name-part]
const ROOT = path.resolve(import.meta.dirname, '..'), PORT = Number(process.env.WB_TEST_PORT || 47965), BASE = `http://127.0.0.1:${PORT}`;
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
await api('PATCH', '/settings', { mainBotId: bot.id, timezone: 'Asia/Jerusalem' });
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


const vsay = (id, text) => api('POST', `/bots/${id}/messages`, { text, voice: true });
const job = async (id) => (await state()).bots.find((b) => b.id === id).job;
const lastA = async (id, f = () => true) => (await msgs(id)).filter((m) => m.role === 'assistant' && f(m)).pop();
const startTask = (title, task) => ({ calls: [{ name: 'mcp__bot__background_task', args: { op: 'start', title, task } }] });
let hold = null;

console.log('the background task of a voice conversation');
await test('a spoken request for real work becomes a task; the spoken turn ends at once and the bot goes on answering while it runs', async () => {
  plans.vstart = (rq) => (rq.step ? { text: 'I have started. V1: ' + rq.all.slice(0, 60) } : startTask('Weekly report', 'Build the weekly report #jobA'));
  plans.jobA = (rq) => (rq.step === 0 ? { calls: [{ name: 'mcp__bot__ask_approval', args: { title: 'Send the report?' } }] } : { text: 'The report is ready and sent.\n\nDetails: 12 rows, 3 charts. A: ' + rq.all });
  plans.vtalk = () => ({ text: 'Still here, talking.' });
  const t0 = Date.now(); await vsay(bot.id, 'please build the weekly report #vstart');
  const v = await waitFor(async () => { const m = await lastA(bot.id, (x) => !x.meta?.job); return m?.status === 'done' && /I have started/.test(textOf(m)) ? m : null; }, 20000, 'the spoken turn to end');
  ok(Date.now() - t0 < 15000, 'the spoken turn did not wait for the task');
  ok(/Started in the background/.test(textOf(v)), 'the bot was told the task started: ' + textOf(v));
  hold = await waitFor(async () => (await cards(bot.id)).find((b) => b.title === 'Send the report?' && b.status === 'pending'), 15000, 'the task to reach its approval card');
  const j = await job(bot.id); eq([j.state, j.title, j.waiting], ['running', 'Weekly report', true], 'the task runs and waits for an approval');
  const jm = await lastA(bot.id, (x) => x.meta?.job); eq(jm.meta.job.title, 'Weekly report', 'its message in the chat carries the task\'s name');
  ok(!(await msgs(bot.id)).some((m) => m.role === 'user' && /#jobA/.test(textOf(m))), 'the task\'s text is not shown as something the user wrote');
  // the conversation goes on
  let told = ''; plans.vtalk = (rq) => { told = rq.user; return { text: 'Still here, talking.' }; };
  await vsay(bot.id, 'are you there? #vtalk');
  await waitFor(async () => /Still here, talking/.test(textOf(await lastA(bot.id, (x) => !x.meta?.job))), 15000, 'a spoken answer while the task runs');
  ok(/\[Background task "Weekly report": running/.test(told) && /WAITING for the user's approval/.test(told), 'the spoken turn is told where the task stands: ' + told.slice(-300));
  eq((await job(bot.id)).state, 'running', 'and the task is still running');
});
await test('while the task runs: the spoken turn may not use the bot\'s computer, a "yes" by voice approves nothing, and the spoken turn\'s stop leaves the task alone', async () => {
  plans.vdesk = (rq) => (rq.step ? { text: 'D: ' + rq.all } : { calls: [{ name: 'mcp__bot__pc_shell', args: { script: 'echo hi' } }] });
  await vsay(bot.id, 'look on your computer #vdesk');
  const m = await waitFor(async () => { const x = await lastA(bot.id, (q) => !q.meta?.job); return /^D: /.test(textOf(x)) ? x : null; }, 15000, 'the answer');
  ok(/background task is using your computer/.test(textOf(m)), 'the computer is the task\'s: ' + textOf(m).slice(0, 200));
  plans.vyes = () => ({ text: 'A card is waiting in the chat.' });
  await vsay(bot.id, 'yes, approve it #vyes'); await waitFor(async () => /card is waiting/.test(textOf(await lastA(bot.id, (x) => !x.meta?.job))), 15000, 'the answer');
  eq((await card(bot.id, hold.id)).status, 'pending', 'the card still waits');
  eq((await api('POST', `/bots/${bot.id}/stop?lane=chat`)).j.ok, true, 'the voice screen\'s stop'); await sleep(400);
  eq((await job(bot.id)).state, 'running', 'the task goes on');
});
await test('a typed message waits for the task to end; the approval is the card; the result is written, kept for speaking, and notified', async () => {
  let told = ''; plans.typed = (rq) => { told = rq.user; return { text: 'typed answer' }; };
  await say(bot.id, 'a typed message #typed'); await sleep(1500);
  ok(!/typed answer/.test(textOf(await lastA(bot.id, (x) => !x.meta?.job))), 'the typed message waits while the task runs');
  await api('POST', '/approvals/' + hold.id, { decision: 'allow' });
  const j = await waitFor(async () => { const x = await job(bot.id); return x.state !== 'running' ? x : null; }, 20000, 'the task to end');
  eq([j.state, j.say, j.waiting], ['done', 'The report is ready and sent.', false], 'done, with the sentence to read aloud');
  const jm = await lastA(bot.id, (x) => x.meta?.job); ok(jm.status === 'done' && /12 rows, 3 charts/.test(textOf(jm)) && /A: approved/.test(textOf(jm)), 'the full answer is in the chat: ' + textOf(jm).slice(0, 200));
  await waitFor(async () => /typed answer/.test(textOf(await lastA(bot.id, (x) => !x.meta?.job))), 15000, 'the typed message, after the task');
  ok((await state()).inbox.some((n) => /finished: Weekly report/.test(n.title) && /ready and sent/.test(n.body)), 'the owner is notified');
  await idle(bot.id);
  ok(/\[Background task "Weekly report" is finished/.test(told) && /12 rows, 3 charts/.test(told), 'the next turn of the conversation is told how it ended, once: ' + told.slice(-400));
  let again = 'x'; plans.vafter = (rq) => { again = rq.user; return { text: 'ok' }; };
  await vsay(bot.id, 'thanks #vafter'); await idle(bot.id);
  ok(!/Background task/.test(again), 'and not again: ' + again.slice(-200));
});
await test('adding to a task, one task at a time, and stopping it', async () => {
  plans.vs2 = (rq) => (rq.step === 0 ? startTask('Long one', 'A long task #jobB') : rq.step === 1 ? startTask('Second', 'Another at the same time #jobB') : { text: 'V2: ' + rq.all });
  plans.jobB = (rq) => (rq.step === 0 ? { calls: [{ name: 'mcp__bot__ask_approval', args: { title: 'Hold B?' } }] } : { text: 'B done: ' + rq.all });
  await vsay(bot.id, 'start a long one #vs2');
  const v = await waitFor(async () => { const m = await lastA(bot.id, (x) => !x.meta?.job); return /^V2: /.test(textOf(m)) ? m : null; }, 20000, 'the spoken turn');
  ok(/already running \("Long one"\)/.test(textOf(v)), 'a second task at the same time is refused: ' + textOf(v).slice(0, 300));
  const c = await waitFor(async () => (await cards(bot.id)).find((b) => b.title === 'Hold B?' && b.status === 'pending'), 15000, 'the task to hold');
  plans.vadd = (rq) => (rq.step ? { text: 'V3: ' + rq.all } : { calls: [{ name: 'mcp__bot__background_task', args: { op: 'add', task: 'Also add a summary #jobC' } }] });
  plans.jobC = () => ({ text: 'C done, with the summary.' });
  await vsay(bot.id, 'also add a summary #vadd');
  await waitFor(async () => /^V3: Passed on/.test(textOf(await lastA(bot.id, (x) => !x.meta?.job))), 15000, 'the addition to be taken');
  await api('POST', '/approvals/' + c.id, { decision: 'allow' });
  const j = await waitFor(async () => { const x = await job(bot.id); return x.state !== 'running' ? x : null; }, 25000, 'the task and its addition to end');
  eq([j.state, j.say], ['done', 'C done, with the summary.'], 'the task ended after its addition ran');
  // stop
  plans.vs3 = (rq) => (rq.step ? { text: 'V4' } : startTask('To stop', 'A task to stop #jobD'));
  plans.jobD = (rq) => (rq.step === 0 ? { calls: [{ name: 'mcp__bot__ask_approval', args: { title: 'Hold D?' } }] } : { text: 'D done' });
  await vsay(bot.id, 'start another #vs3');
  await waitFor(async () => (await cards(bot.id)).find((b) => b.title === 'Hold D?' && b.status === 'pending'), 15000, 'the task to hold');
  eq((await api('POST', `/bots/${bot.id}/job`, { action: 'stop' })).j.stopped, true, 'the stop button');
  const s = await waitFor(async () => { const x = await job(bot.id); return x.state !== 'running' ? x : null; }, 15000, 'the task to stop');
  eq(s.state, 'stopped', 'stopped'); await idle(bot.id);
  eq((await lastA(bot.id, (x) => x.meta?.job)).status, 'stopped', 'its message says stopped');
  eq((await api('POST', `/bots/${bot.id}/job`, { action: 'stop' })).j.stopped, false, 'nothing left to stop');
});
await test('written chat is as before: no background task tool in a typed turn, and a short spoken answer needs no task', async () => {
  let typedTools = [], voiceTools = [];
  plans.tt = (rq) => { typedTools = rq.tools; return { text: 'typed' }; }; plans.vt = (rq) => { voiceTools = rq.tools; return { text: 'spoken' }; };
  await say(other.id, 'hello #tt'); await idle(other.id); await vsay(other.id, 'hello #vt'); await idle(other.id);
  ok(!typedTools.includes('mcp__bot__background_task'), 'a typed turn has no such tool'); ok(voiceTools.includes('mcp__bot__background_task'), 'a spoken turn has it');
  eq((await job(other.id)), null, 'no task was made'); eq(textOf(await lastA(other.id)), 'spoken', 'a short spoken answer, as before');
});

await stop().catch(() => {}); await mock.close();
console.log(`\n${fail ? 'FAILED' : 'ALL PASS'} — ${pass}/${pass + fail}` + (fail ? '\n  ' + failed.join('\n  ') + '\n  server log: ' + LOG : ''));
if (!fail) fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
