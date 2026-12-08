// The Usage screen's quotas: every signed-in subscription shows its limits, as its vendor's program reports them, and
// an account that is not signed in is not shown. A server is started with the stand-in command-line agent
// (tests/mock-acp-agent.mjs); nothing real is called.
//   node tests/quota.test.mjs        WB_TEST_PORT=<port> to choose the port
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..'), PORT = Number(process.env.WB_TEST_PORT || 47957), BASE = `http://127.0.0.1:${PORT}/api`;
const TMP = fs.mkdtempSync(path.join(os.homedir(), '.cache/wbq-')), DATA = path.join(TMP, 'd');
let pass = 0, fail = 0; const failed = [];
async function test(name, fn) { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.message || e)); } }
const ok = (v, what) => { if (!v) throw new Error(what); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body) { const r = await fetch(BASE + p, { method, headers: { 'X-CB': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${t.slice(0, 200)}`); return JSON.parse(t); }

fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.env'), 'PC_BACKEND=containers\nWITBOX_LANG=en\n');
const log = path.join(TMP, 'server.log');
const proc = spawn(process.execPath, ['--import', path.join(ROOT, 'tests/helpers/fake-pc-register.mjs'), 'index.mjs'], { cwd: path.join(ROOT, 'server'), env: { ...process.env, WITBOX_DATA: DATA, PORT: String(PORT), WITBOX_DEV: '1', PC_BACKEND: 'containers', WITBOX_NO_SCHEDULER: '1', WITBOX_DESK_PORT: String(PORT + 2), WITBOX_MOCK_ACP: path.join(ROOT, 'tests/mock-acp-agent.mjs') }, stdio: ['ignore', fs.openSync(log, 'w'), fs.openSync(log, 'a')] });
try {
  let up = false; for (let i = 0; i < 120 && !up; i++) { try { await api('GET', '/state'); up = true; } catch { await sleep(250); } }
  if (!up) throw new Error('the server did not start: ' + fs.readFileSync(log, 'utf8').slice(-600));
  let conn = null;

  await test('nothing connected: no subscription is shown', async () => {
    const u = await api('GET', '/usage');
    ok(Array.isArray(u.subscriptions) && u.subscriptions.length === 0 && typeof u.claude === 'boolean', JSON.stringify(u).slice(0, 300));
  });
  await test('a connection that is not signed in yet is not shown either', async () => {
    conn = await api('POST', '/providers', { provider: 'mock-cli', kind: 'subscription' });
    ok(conn.status === 'needs-login', 'a new subscription needs a sign-in: ' + conn.status);
    ok((await api('GET', '/usage?refresh=1')).subscriptions.length === 0, 'not signed in, not shown');
  });
  await test('signed in: its limits are shown, the shortest window first, each with its reset time', async () => {
    await api('POST', `/providers/${conn.id}/login`);
    fs.writeFileSync(path.join(DATA, 'cli', 'mock', 'approve'), '1'); // "the owner finished in the browser"
    for (let i = 0; i < 80 && (await api('GET', `/providers/${conn.id}/login`)).state === 'waiting'; i++) await sleep(250);
    ok((await api('GET', '/providers')).connections.find((c) => c.id === conn.id).status === 'ok', 'signed in');
    const u = await api('GET', '/usage?refresh=1'), q = u.subscriptions[0];
    ok(u.subscriptions.length === 1 && q.id === conn.id && !q.error, JSON.stringify(u.subscriptions).slice(0, 300));
    ok(q.plan === 'Mock Pro' && q.windows.length === 2 && q.windows[0].minutes === 300 && q.windows[1].minutes === 10080, 'two windows in order: ' + JSON.stringify(q.windows));
    ok(q.windows.every((w) => w.used >= 0 && w.used <= 100 && w.resetsAt > Date.now()), 'percent and reset time');
    const again = (await api('GET', '/usage')).subscriptions[0];
    ok(again.fetched === q.fetched, 'asked again within five minutes: the same answer, the program is not started again');
    ok(!/token|secret|password/i.test(JSON.stringify(u.subscriptions)), 'nothing of the sign-in is in the answer');
  });
  await test('removed: it is gone from the screen', async () => {
    await api('DELETE', '/providers/' + conn.id);
    ok((await api('GET', '/usage')).subscriptions.length === 0, 'no longer shown');
  });
} catch (e) { fail++; failed.push('start'); console.log('  FAIL ' + (e.message || e)); }
proc.kill('SIGTERM'); await new Promise((r) => { proc.once('exit', r); setTimeout(r, 6000); });
console.log(fail ? `\nFAILED — ${pass}/${pass + fail}\n  ` + failed.join('\n  ') : `\nALL PASS — ${pass}/${pass}`);
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
