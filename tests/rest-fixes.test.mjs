// The remaining fixes after 1.28.0, in one process with a scripted model (nothing billed):
//  1. a routine whose quota is used up is held until the reset: one notice, resumed by itself, one run to make up
//  2. a failed run keeps a short reason; the card and the usage figures say it
//  3. the Google connector's "mail new" records a thread as handled only after "mail seen" (run after a good run)
//  4. the user's notes are put in order before they pass what the bots are shown: a backup, nothing lost
//  5. text typed into a field of a Chrome page goes in through Chrome and is read back; a password field is not
//  6. what a device answers when it refuses is said to the bot as a sentence: what happened, what to do
//  7. a renamed bot is still reached by the name it had, unless another bot carries that name now
//  8. the bots know that WitBox Live exists and that the user starts it with the button
//  9. a call to a tool that does not exist (Bash) is answered with the tool to use (mcp__bot__pc_shell)
//   node tests/rest-fixes.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import { startMock } from './mock-llm.mjs';

register('./helpers/fake-pc-hooks.mjs', import.meta.url);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'witbox-rest-'));
process.env.WITBOX_DATA = path.join(TMP, 'data'); process.env.PC_BACKEND = 'containers'; process.env.WITBOX_NO_SCHEDULER = '1';
const logged = []; for (const k of ['log', 'error', 'warn']) { const o = console[k]; console[k] = (...a) => { logged.push(a.map(String).join(' ')); if (k === 'log' && /^(  ok|  FAIL|\n?(ALL PASS|FAILED))/.test(String(a[0]))) o(...a); }; }

const { state, createBot, bus } = await import('../server/store.mjs');
const agent = await import('../server/agent.mjs');
const providers = await import('../server/providers/store.mjs');
const L = await import('../server/limits.mjs');
const R = await import('../server/routines.mjs');
let pass = 0, fail = 0; const failed = [];
const ok = (v, what) => { if (!v) throw new Error(what); };
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`.slice(0, 700)); };
async function test(name, fn) { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.stack || e).split('\n').slice(0, 4).join('\n       ')); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(40); } return false; };

const mock = await startMock(); let out = false, chats = 0, fault = null;
mock.script = (rq) => { if (!rq.tools.length) return { text: '{"complexity":2,"effort":"low","kind":"chat","accounts":false}' }; chats++; if (fault) return fault; return out ? { status: 429, error: 'You have reached your usage limit for this plan.' } : { text: 'Report: all is well.' }; };
state.settings.language = 'en'; state.settings.liveMemory = false; state.settings.autoModels = [];
const conn = await providers.create({ provider: 'custom', kind: 'custom', baseUrl: mock.url + '/v1', apiKey: 'sk-test-' + 'a'.repeat(12), label: 'Account A' });
const model = providers.publicModels().find((m) => m.id.startsWith(`p:${conn.id}:`) && /mock-1$/.test(m.id)).id;
providers.setAux({ classify: model, memory: model, draft: model, learn: model, routine: model });
const bot = createBot({ name: 'Rita', model, modelMode: 'manual', effortMode: 'manual', effort: 'low' }); bot.learning = false; bot.pcUser = 'bot';
const told = () => state.inbox.filter((n) => /on hold/.test(n.title || ''));
const idle = () => until(() => !agent.isRunning(bot.id) && !state.routines.some((r) => r.lastStatus === 'running'));

let r, t0 = Date.now();
await test('1. a routine that is due runs as before while there is quota', async () => {
  r = R.createRoutine({ botId: bot.id, name: 'Hourly look', prompt: 'Look and report.', trigger: { type: 'interval', minutes: 60 } });
  R.tick(t0); await idle();
  eq([r.lastStatus, r.paused, chats], ['ok', undefined, 1], 'ran');
});
await test('1. the quota runs out: the run fails once, and the routine is put on hold with one notice', async () => {
  out = true; r.lastRun = t0 - 2 * 3600000;
  R.tick(Date.now()); await idle(); await sleep(100);
  eq(r.lastStatus, 'paused', 'status ' + r.lastResult); ok(r.paused?.until > Date.now(), 'until when'); ok(/On hold until .*quota of Account A/.test(r.lastResult), 'the card says why: ' + r.lastResult);
  ok(L.blockOf(model), 'the account rests');
});
await test('1. while on hold nothing runs and nothing more is said, however often the scheduler looks', async () => {
  const before = chats, n = told().length; r.lastRun = t0 - 2 * 3600000;
  for (let i = 0; i < 5; i++) R.tick(Date.now() + i * 20000); await sleep(200);
  eq([chats, told().length, r.lastStatus, r.paused.missed], [before, n, 'paused', true], 'held');
});
await test('1. a long limit is said once; "Run now" still tries', async () => {
  r.paused.since = Date.now() - 2 * 3600000; r.paused.until = Date.now() - 1; const n = told().length; // the short limit went on for two hours
  R.tick(Date.now()); await sleep(200);
  eq([told().length, r.paused.told, r.lastStatus], [n + 1, true, 'paused'], 'one notice');
  R.tick(Date.now() + 1000); await sleep(100); eq(told().length, n + 1, 'not said again');
  const before = chats; await R.runRoutine(r, '', { manual: true });
  ok(chats > before, 'the model was asked'); eq(r.lastStatus, 'error', 'the owner sees the failure of their own try'); ok(r.paused, 'scheduled runs stay on hold'); eq(told().length, n + 1, 'no second notice');
});
await test('1. the quota is back: the routine resumes by itself with one run, and the hold is over', async () => {
  out = false; L._test.reset(); r.paused.until = Date.now() - 1; r.lastRun = Date.now(); const before = chats; // not due by its interval: the run is the make-up run
  R.tick(Date.now()); await idle();
  eq([chats - before, r.lastStatus, r.paused], [1, 'ok', undefined], 'one make-up run');
  R.tick(Date.now() + 20000); await sleep(150); eq(chats - before, 1, 'and no second one');
});
await test('1. a daily routine that was held past its hour is made up once after the reset', async () => {
  const d = R.createRoutine({ botId: bot.id, name: 'Morning', prompt: 'Morning report.', trigger: { type: 'daily', time: '00:00' } });
  d.paused = { since: Date.now() - 86400000, until: Date.now() - 1, told: true, missed: true }; d.lastDay = '2000-01-01'; d.lastRun = Date.now() - 86400000;
  const now = new Date(); const late = R.due(d, Date.now()); const before = chats;
  R.tick(Date.now()); await idle();
  eq([chats - before, d.lastStatus, d.paused], [1, 'ok', undefined], 'made up (due by the clock: ' + late + ')');
  R.tick(Date.now() + 20000); await sleep(150); eq(chats - before, 1, 'once');
  R.deleteRoutine(d.id);
});

await test('2. a failed run keeps a short reason, on the routine and in its record', async () => {
  const f = R.createRoutine({ botId: bot.id, name: 'Fails', prompt: 'Report.', trigger: { type: 'interval', minutes: 60 } });
  fault = { status: 401, error: 'invalid api key' }; await R.runRoutine(f, '', { manual: true });
  eq([f.lastStatus, f.lastWhy, f.history.at(-1).k, f.history.at(-1).w, f.paused], ['error', 'signin', 'error', 'signin', undefined], 'a rejected key: ' + f.lastResult);
  fault = { status: 503, error: 'service unavailable' }; await R.runRoutine(f, '', { manual: true });
  eq([f.lastWhy, f.history.at(-1).w], ['busy', 'busy'], 'an overloaded provider');
  const st = R.routineStats(f).week; eq([st.errors, st.error_reasons], [2, { signin: 1, busy: 1 }], 'the usage figures count the failures by reason');
  fault = null; await R.runRoutine(f, '', { manual: true });
  eq([f.lastStatus, f.lastWhy, f.history.at(-1).w], ['ok', undefined, undefined], 'a good run clears the reason');
  eq(R.whyOf({ status: 'stopped' }), 'stopped', 'stopped'); eq(R.whyOf({ status: 'error', error: 'x', meta: { interrupted: 'restart' } }), 'restart', 'restart'); eq(R.whyOf({ status: 'error', error: 'something odd' }), 'error', 'unknown');
  ok(r.history.some((x) => x.k === 'error' && x.w === 'quota'), 'the quota failure of fix 1 is recorded as quota');
  R.deleteRoutine(f.id);
});

await test('3. "mail new" gives the same threads again until "mail seen" records them (the stand-in for gwscli, no account)', async () => {
  const { execFileSync } = await import('node:child_process'), ROOT = path.resolve(import.meta.dirname, '..');
  const home = path.join(TMP, 'gwhome'), st = path.join(TMP, 'gwstate'); fs.mkdirSync(path.join(home, '.config/fake-gwscli'), { recursive: true }); fs.mkdirSync(st, { recursive: true });
  fs.writeFileSync(path.join(home, '.config/fake-gwscli/token.json'), '{"t":1}');
  const bin = path.join(TMP, 'gwscli'); fs.writeFileSync(bin, `#!/bin/sh\nexec python3 "${path.join(ROOT, 'connectors/google-workspace/fake-gwscli.py')}" "$@"\n`, { mode: 0o755 });
  const gw = (...a) => { try { return { code: 0, out: execFileSync('python3', [path.join(ROOT, 'connectors/google-workspace/gw.py'), ...a, '--json'], { env: { ...process.env, HOME: home, GWSCLI: bin, PYTHONPATH: path.join(ROOT, 'vm/desktop'), WITBOX_STATE_DIR: st }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }; } catch (e) { return { code: e.status, out: String(e.stdout || '').trim(), err: String(e.stderr || '') }; } };
  const ids = (x) => (x.out ? JSON.parse(x.out).map((t) => t.threadId) : []);
  const a = gw('mail', 'new'); eq([a.code, ids(a)], [0, ['t1']], 'the first look: ' + (a.err || ''));
  const b = gw('mail', 'new'); eq(ids(b), ['t1'], 'the run that handled it did not end well: the thread comes again');
  const c = gw('mail', 'seen'); eq([c.code, JSON.parse(c.out).recorded], [0, 1], 'recorded after a good run');
  const d = gw('mail', 'new'); eq([d.code, d.out], [0, ''], 'now it is not new any more, and nothing is printed');
  eq(JSON.parse(gw('mail', 'seen', 't9').out).recorded, 1, 'an id can be named');
  const S = await import('../server/skills.mjs'), man = (cmds) => ({ service: 'demo_x', title: 'Demo', auth: 'none', domains: [], commands: cmds });
  eq(S.checkManifest(man([{ name: 'list fresh', mode: 'read', ack: 'list seen' }, { name: 'list seen', mode: 'read' }])).commands[0].ack, 'list seen', 'a read command may name the command that records its items as handled');
  let err = ''; try { S.checkManifest(man([{ name: 'list fresh', mode: 'read', ack: 'send all' }, { name: 'send all', mode: 'write' }])); } catch (e) { err = e.message; } ok(/ack/.test(err), 'never a write command: ' + err);
});

await test('4. a user note near its shown length is put in order with a backup; a bad rewrite is thrown away', async () => {
  const Lrn = await import('../server/learn.mjs'), { BRAIN, DATA } = await import('../server/store.mjs');
  const f = path.join(BRAIN, 'User/Preferences.md'), head = '---\ntags: [user, preferences]\n---\n# Preferences\n\n';
  const lines = Array.from({ length: 120 }, (_, i) => `- The user wants report number ${i % 60} short and in Hebrew, without tables _(Rita, 2026-12-0${1 + (i % 9)})_`);
  const big = head + lines.join('\n') + '\n- LAST: never send mail without asking\n'; fs.writeFileSync(f, big); ok(big.length > 7000, 'longer than what is shown');
  ok(/this note is longer than what is shown here/.test(agent._test.systemPrompt(bot, {})) && !/LAST: never send mail/.test(agent._test.systemPrompt(bot, {})), 'until then the bot is told that the note goes on');
  const tidy = head + '## Reports\n' + [...new Set(lines.map((l) => l.replace(/ _\(.*$/, '')))].slice(0, 60).join('\n') + '\n## Rules\n- LAST: never send mail without asking\n';
  let mode = 'good'; const prev = mock.script;
  mock.script = (rq) => { if (!/shared Brain of WitBox/.test(rq.history)) return prev(rq); if (rq.results.length) return { text: 'TIDIED: 9000 → 5000; merged repeats' }; return { calls: [{ name: 'Write', args: { file_path: 'User/Preferences.md', content: mode === 'good' ? tidy : '# Preferences\n' } }] }; };
  mode = 'bad'; let res = await Lrn.tidyUser();
  ok(/^failed/.test(res['User/Preferences.md']), 'an empty rewrite is refused: ' + JSON.stringify(res)); eq(fs.readFileSync(f, 'utf8'), big, 'and the note is as it was');
  mode = 'good'; res = await Lrn.tidyUser({ force: true });
  ok(/^TIDIED/.test(res['User/Preferences.md']), 'put in order: ' + JSON.stringify(res)); const after = fs.readFileSync(f, 'utf8');
  ok(after.length < 7000 && /LAST: never send mail/.test(after), 'short enough to be shown whole, the last rule kept');
  ok(/LAST: never send mail/.test(agent._test.systemPrompt(bot, {})), 'the bot now sees the rule that was cut off');
  const baks = fs.readdirSync(path.join(DATA, 'backups/memory')).filter((x) => x.startsWith('user-preferences-')); ok(baks.length >= 2 && baks.some((b) => fs.readFileSync(path.join(DATA, 'backups/memory', b), 'utf8') === big), 'the previous text is kept');
  eq(Object.keys(await Lrn.tidyUser()), [], 'a short note is left alone');
  mock.script = prev;
});

const CHROME = [process.env.CHROME_BIN, path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell'), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((f) => f && fs.existsSync(f));
let chrome = null;
await test('5. typing into a field of a Chrome page is done through Chrome and compared; other cases go the old way', async () => {
  ok(CHROME, 'a Chrome to test with');
  const { spawn } = await import('node:child_process'), http = await import('node:http'), browser = await import('../server/browser.mjs'), pc = await import('./helpers/fake-pc.mjs');
  const site = http.createServer((q, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<!doctype html><title>Form</title><input id=name value="Dear "><input id=short maxlength=5><input id=pw type=password><textarea id=ta></textarea><button id=b>x</button>'); });
  await new Promise((r) => site.listen(0, '127.0.0.1', r)); const PAGE = 'http://127.0.0.1:' + site.address().port + '/';
  const cdpPort = Number(process.env.WB_TEST_CDP_PORT || 47975); process.env.FAKE_PC_CDP_PORT = String(cdpPort);
  chrome = spawn(CHROME, ['--no-sandbox', '--remote-debugging-port=' + cdpPort, '--user-data-dir=' + path.join(TMP, 'chrome'), 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json(); break; } catch { await sleep(200); } }
  const o = await browser.rpc(bot, { op: 'open', url: PAGE }); ok(o.ok, 'the page opened: ' + JSON.stringify(o));
  const js = async (code) => (await browser.rpc(bot, { op: 'eval', js: code })).value;
  const tools = agent._test.botTools({ bot, ctx: { source: 'chat' }, abort: new AbortController(), rk: bot.id, status: 'thinking', msg: { id: 'm-test', blocks: [], meta: {} } });
  const computer = tools.find((t) => t.name === 'computer'); const type = async (text) => { const n = pc.log.actions.length; const r = await computer.handler({ action: 'type', text }, {}); return { said: r.content.filter((c) => c.type === 'text').map((c) => c.text).join(' '), keys: pc.log.actions.slice(n) }; };
  await js('document.getElementById("name").focus(); document.getElementById("name").setSelectionRange(5, 5); 1');
  let r = await type('דנה כהן'); eq(r.keys, [], 'no keys were sent to the desktop'); ok(/holds exactly what you typed/.test(r.said), 'compared: ' + r.said);
  eq(await js('document.getElementById("name").value'), 'Dear דנה כהן', 'the text went in at the cursor, after what was there');
  await js('document.getElementById("short").focus(); 1');
  r = await type('1234567890'); ok(/does NOT hold exactly/.test(r.said) && /12345/.test(r.said) && !/1234567890\n|67890</.test(r.said.split('now holds')[1] || ''), 'a field that cut the text is reported, with what it holds: ' + r.said);
  await js('document.getElementById("pw").focus(); 1');
  r = await type('hunter2secret'); eq(r.keys.map((k) => k.action), ['type'], 'a password field is typed as keys'); ok(!/hunter2|holds/.test(r.said), 'and is never read back: ' + r.said);
  await js('document.getElementById("ta").focus(); 1');
  r = await type('line one\nline two'); eq(r.keys.length, 1, 'text with Enter in it is keys, as before');
  await js('document.getElementById("b").focus(); 1');
  r = await type('abc'); eq([r.keys.length, r.said], [1, ''], 'no text field has the focus: the old way, nothing added');
  site.close();
});
try { if (chrome && chrome.exitCode === null) { const gone = new Promise((r) => chrome.once('exit', r)); chrome.kill('SIGKILL'); await Promise.race([gone, sleep(5000)]); } } catch {}

await test('6. a device that refuses is explained to the bot: what happened and what to do', async () => {
  const d = { id: 'd1', name: "Avi's phone", platform: 'android' }, say = (m) => agent.deviceErr(m, d);
  ok(/switched off on the device itself/.test(say('not_enabled')) && /accessibility service/.test(say('not_enabled')) && /Avi's phone/.test(say('not_enabled')), 'not_enabled');
  ok(/refused/.test(say('denied')) && /Do not try again by yourself/.test(say('denied')), 'denied');
  ok(/not connected right now/.test(say('device is offline (the WitBox app must be running on it)')), 'offline');
  ok(/did not answer in time/.test(say('device did not answer in time')) && /may or may not have run/.test(say('device did not answer in time')), 'no answer');
  ok(/did not understand/.test(say('bad_request')) && /cannot do this kind of action/.test(say('unsupported')), 'bad request, unsupported');
  eq(say("no visible element with the text 'OK'"), "no visible element with the text 'OK'", 'the device\'s own words are passed on as they are');
  for (const c of ['not_enabled', 'denied', 'bad_request', 'unsupported', 'busy']) ok(say(c).length > 60 && !say(c).startsWith(c), c + ' is a sentence');
});

await test('7. a renamed bot is reached by its old name too — unless another bot has that name now', async () => {
  const S = await import('../server/store.mjs');
  const dana = createBot({ name: 'Dana', model }), other = createBot({ name: 'Dana 2', model }); for (const b of [dana, other]) { b.learning = false; b.pcUser = 'bot'; }
  S.noteRename(dana, 'Rina'); dana.name = 'Rina'; eq(dana.pastNames, ['Dana'], 'the old name is kept');
  S.noteRename(dana, 'rina'); eq(dana.pastNames, ['Dana'], 'a change of letter case is not a new name');
  const mates = state.bots.filter((b) => b.id !== bot.id);
  eq([S.botByName(mates, 'rina').bot.id, S.botByName(mates, 'rina').past], [dana.id, null], 'by the name now');
  eq([S.botByName(mates, 'Dana').bot.id, S.botByName(mates, 'Dana').past], [dana.id, 'Dana'], 'by the old name, before a bot whose name only contains it');
  eq(S.botByName(mates, 'Dana 2').bot.id, other.id, 'the other bot by its own name');
  const third = createBot({ name: 'Dana', model }); third.learning = false; third.pcUser = 'bot';
  eq(S.botByName(state.bots.filter((b) => b.id !== bot.id), 'Dana').bot.id, third.id, 'another bot took the name: the name means that bot now');
  state.bots.splice(state.bots.indexOf(third), 1);
  eq(S.botByName(mates, 'nobody'), null, 'an unknown name');
  const prev = mock.script; mock.script = (rq) => (!rq.tools.length ? prev(rq) : { text: 'Rina here.' });
  const tools = agent._test.botTools({ bot, ctx: { source: 'chat' }, abort: new AbortController(), rk: bot.id, status: 'thinking', msg: { id: 'm-test2', blocks: [], meta: {} } });
  const r = await tools.find((t) => t.name === 'message_bot').handler({ bot_name: 'Dana', message: 'Are you there?' }, {}); const said = r.content.map((c) => c.text).join(' ');
  ok(/Rina here\./.test(said) && /is now named "Rina"/.test(said), 'the message reached the renamed bot, and the caller is told its name now: ' + said);
  const no = await tools.find((t) => t.name === 'message_bot').handler({ bot_name: 'Zed', message: 'x' }, {}); ok(no.isError && /no such bot/.test(no.content[0].text) && /Rina/.test(no.content[0].text), 'an unknown name lists the teammates');
  mock.script = prev; for (const b of [dana, other]) state.bots.splice(state.bots.indexOf(b), 1);
});

await test('8. the bots are told what WitBox Live is and that only the user starts it', async () => {
  const p = agent._test.systemPrompt(bot, {}); const line = p.split('\n').find((l) => /^WitBox Live/.test(l)) || '';
  ok(/Control my computer/.test(line) && /שלוט במחשב שלי/.test(line) && /Only the user starts it/.test(line) && /you have no tool that starts it/.test(line), 'the line: ' + line);
  eq(p.split('\n').filter((l) => /WitBox Live/.test(l)).length, 1, 'one line');
});

await test('9. a call to a tool that does not exist names the tool to use', async () => {
  const T = await import('../server/engine/tools.mjs'), { z } = await import('../server/node_modules/zod/index.js');
  const mk = (names) => T.toolset({ cwd: TMP, builtins: ['Read'], tools: names.map((n) => T.def(n, n, { script: z.string().optional() }, async () => T.txt('ran ' + n))) });
  const ts = mk(['pc_shell', 'computer', 'remember']);
  let r = await ts.call('Bash', { command: 'ls' }); ok(r.isError && /no tool named Bash\. Use mcp__bot__pc_shell: it runs a bash script/.test(r.text), 'Bash: ' + r.text);
  r = await ts.call('run_terminal_cmd', {}); ok(/Use mcp__bot__pc_shell/.test(r.text), 'another product\'s name for a shell: ' + r.text);
  r = await ts.call('pc_shell', {}); ok(r.isError && /Use mcp__bot__pc_shell\./.test(r.text), 'the bare name without its prefix: ' + r.text);
  r = await ts.call('read', {}); ok(/Use Read\./.test(r.text), 'a built-in in the wrong case: ' + r.text);
  r = await ts.call('screenshot', {}); ok(/Use mcp__bot__computer/.test(r.text), 'screenshot: ' + r.text);
  r = await ts.call('frobnicate', {}); ok(/no tool named frobnicate\. Use only the tools you were given/.test(r.text) && !/mcp__/.test(r.text), 'nothing is guessed for an unknown name: ' + r.text);
  r = await mk(['computer']).call('Bash', {}); ok(!/pc_shell/.test(r.text), 'a tool this run does not have is never pointed at: ' + r.text);
  r = await ts.call('mcp__bot__pc_shell', { script: 'x' }); eq([r.isError, r.text], [false, 'ran pc_shell'], 'a real tool runs as before');
});

console.log(fail ? `\nFAILED ${fail} of ${pass + fail}: ${failed.join(' | ')}` : `\nALL PASS (${pass})`);
if (fail) console.log(logged.slice(-40).join('\n'));
await mock.close?.(); fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
