// Bug reports (server/bugs.mjs): the cleaner, incidents recorded without a model, reports written on the scripted
// provider (tests/mock-llm.mjs), and sending to a stand-in relay. Nothing real is called: the server runs with a
// throw-away HOME (no Claude sign-in), the model is the mock and the relay is a local server of this test.
//   node tests/bugs.test.mjs        WB_TEST_PORT=<port> to choose the port
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { startMock } from './mock-llm.mjs';

const ROOT = path.resolve(import.meta.dirname, '..'), PORT = Number(process.env.WB_TEST_PORT || 47975), BASE = `http://127.0.0.1:${PORT}/api`;
// short paths: the server listens on a unix socket inside its data folder
const SCR = path.join(os.homedir(), '.cache/wbl/bugs'); fs.mkdirSync(SCR, { recursive: true });
const TMP = fs.mkdtempSync(path.join(SCR, 't-')), DATA = path.join(TMP, 'd');
let pass = 0, fail = 0; const failed = [];
async function test(name, fn) { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.message || e)); } }
const ok = (v, what) => { if (!v) throw new Error(what); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(method, p, body, base = BASE) { const r = await fetch(base + p, { method, headers: { 'X-CB': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, j, t }; }
async function api(method, p, body, base) { const r = await call(method, p, body, base); if (r.status !== 200) throw new Error(`${method} ${p} → ${r.status} ${r.t.slice(0, 300)}`); return r.j; }
async function until(fn, what, ms = 30000) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await sleep(200); } }
const report = (id) => api('GET', '/bugs/reports/' + id);
const settled = (id) => until(async () => { const r = await report(id); return r.status !== 'working' ? r : null; }, 'the report to be written');

// ---- 1. the cleaner, in this process (its own throw-away data folder) ------------------------------------------------
process.env.WITBOX_DATA = path.join(TMP, 'unit');
const B = await import('../server/bugs.mjs');
const HOME = '/home/avigail';
const ctx = () => B.context({ fromState: false, bots: [{ id: 'aB3_x9Kd', name: 'Zephyrine Quill' }, { id: 'Qq12zzQ9', name: 'דנה' }, { id: 'Zz98yyX1', name: 'Bot' }], users: ['avigail', 'Avigail Testperson', 'owner.person@example.org'], hosts: ['secret-nas', 'mybox.tail9f3a.ts.net'],
  homes: [HOME], ids: [['<device>', 'dev-7f3k2p'], ['<connection>', 'cXy7Qw']], names: [['<device>', "Avigail's Pixel"], ['<routine>', 'Morning briefing for Noa'], ['<connection>', 'Work OpenAI'], ['<name>', 'Yonatan Levi'], ['<tz>', 'Asia/Jerusalem']], values: ['my-private-calendar-id'] });
const NASTY = [ // [input, tokens that must not survive, strict?]
  ['contact admin@corp-example.com or owner.person@example.org', ['admin@', 'corp-example', 'owner.person']],
  ['GET https://secret-nas.tail9f3a.ts.net:8443/v1/chat?key=abc&user=noa failed', ['secret-nas', 'tail9f3a', '8443', '/v1/chat', 'noa']],
  ['https://user:pw@api.openai.com/v1/chat/completions?api_key=sk-proj-abcdefghijklmnop', ['user:pw', '/v1/chat', 'sk-proj-abcdefghijklmnop', 'abcdefghijklmnop']],
  ['peer 10.20.30.40 and 192.168.1.7, v6 fe80::1ff:fe23:4567:890a and 2001:470:1f0b:1d::2', ['10.20.30.40', '192.168.1.7', 'fe80::1ff', '2001:470']],
  ['mac 00:1a:2b:3c:4d:5e / 00-1A-2B-3C-4D-5F', ['00:1a:2b', '00-1A-2B']],
  ['host secret-nas and mybox.tail9f3a.ts.net and other.tail11.ts.net and nas.lan and printer.local', ['secret-nas', 'mybox', 'other.tail11', 'nas.lan', 'printer.local']],
  ['user avigail home /home/avigail/projects/x and /home/someone/else and /root/.ssh and C:\\Users\\Noa\\Desktop', ['avigail', '/home/someone', 'Noa', '/root']],
  ["turn error Zephyrine Quill aB3_x9Kd: open '/home/avigail/claude_agent/data/bots/aB3_x9Kd/files/Tax return 2025.pdf'", ['Zephyrine', 'Quill', 'aB3_x9Kd', 'Tax return', '2025.pdf'], true],
  ['device dev-7f3k2p "Avigail\'s Pixel" ran routine Morning briefing for Noa on Work OpenAI (cXy7Qw)', ['dev-7f3k2p', 'Pixel', 'Morning briefing', 'Work OpenAI', 'cXy7Qw']],
  ['Authorization: Bearer abc.def-ghi_jkl and token=0123456789abcdef and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl', ['abc.def-ghi_jkl', '0123456789abcdef', 'eyJhbGci', 'eyJzdWIi']],
  ['key AKIAabcdefGHIJ1234567890abcdefXYZ00 hex 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 sk-ant-api03-SECRETSECRET', ['AKIAabcdef', '9f86d0818', 'SECRETSECRET']],
  ['call +972-54-123-4567 or 054-1234567 or (212) 555-1234 or +1 415 555 0199. Or 03-9876543.', ['123-4567', '1234567', '555-1234', '555 0199', '9876543']],
  ['הבוט דנה נכשל אצל יונתן: "שלום עולם, הסיסמה שלי היא 1234"', ['דנה', 'שלום', 'יונתן', 'הסיסמה'], true],
  ['לדנה יש בעיה עם Yonatan Levi ו-Asia/Jerusalem', ['דנה', 'Yonatan', 'Levi', 'Asia/Jerusalem']],
  ['add-on setting my-private-calendar-id rejected', ['my-private-calendar-id']],
  ['error: "Pay the invoice to Gal before Friday" in tool result', ['invoice', 'Gal', 'Friday'], true],
  ["upload 'quarterly plan.xlsx' to uploads/quarterly plan.xlsx failed", ['quarterly'], true],
  ['-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----', ['b3BlbnNzaC1rZXkt']],
];
await test('the cleaner: no personal token survives a table of nasty inputs', async () => {
  const clean = B.cleaner(ctx());
  for (const [input, bad, strict] of NASTY) { const out = clean(input, { strict: !!strict }); for (const b of bad) ok(!out.includes(b), `"${b}" survived in: ${out}`); }
});
await test('the cleaner keeps what a bug report needs: vendor hosts, error words, versions, times, loopback', async () => {
  const clean = B.cleaner(ctx());
  const a = clean('POST https://api.openai.com/v1/chat/completions → HTTP 429 "rate limit exceeded"; connect ECONNREFUSED 127.0.0.1:11434 at 2026-12-08 10:12:13 (WitBox 1.26.18, node v24.1.0, index.mjs:12)', { strict: true });
  for (const keep of ['https://api.openai.com', 'HTTP 429', '"rate limit exceeded"', 'ECONNREFUSED', '127.0.0.1', '2026-12-08 10:12:13', '1.26.18', 'v24.1.0', 'index.mjs:12']) ok(a.includes(keep), `"${keep}" was lost: ${a}`);
  ok(!a.includes('/v1/chat'), 'never a path: ' + a);
});
await test('the cleaner: bots become bot-1, bot-2 consistently (names and ids), a generic name stays', async () => {
  const clean = B.cleaner(ctx());
  const a = clean('Zephyrine Quill asked דנה; aB3_x9Kd again; Qq12zzQ9; the Bot answered');
  ok(a === 'bot-1 asked bot-2; bot-1 again; bot-2; the Bot answered', a);
});
await test('the cleaner is idempotent (every row, strict and not)', async () => {
  const clean = B.cleaner(ctx());
  for (const [input] of NASTY) for (const strict of [false, true]) { const once = clean(input, { strict }), twice = clean(once, { strict }); ok(once === twice, `not idempotent (${strict}):\n  ${once}\n  ${twice}`); }
  const fresh = B.cleaner(ctx()), once = clean(NASTY.map((x) => x[0]).join('\n'), { strict: true });
  ok(fresh(once, { strict: true }) === once, 'a fresh cleaner leaves a cleaned text as it is');
});
await test('the cleaner: Hebrew prose of the owner stays (not strict), Hebrew in a log line goes (strict)', async () => {
  const clean = B.cleaner(ctx()), t = 'הדשבורד לא נטען אחרי העדכון';
  ok(clean(t) === t, 'the owner\'s own words are kept: ' + clean(t));
  ok(clean('[ui] ' + t, { strict: true }) === '[ui] <text>', clean('[ui] ' + t, { strict: true }));
});

await test('the relay address: https only (http only to loopback), checked before any connection; TLS checks never off', async () => {
  for (const u of ['https://witbox.avitwil.io/api/report', 'http://127.0.0.1:9/x', 'http://localhost:9/x', 'http://[::1]:9/x', 'https://127.0.0.1:9/x']) ok(B.relayProblem(u) === null, 'allowed: ' + u);
  for (const u of ['http://witbox.avitwil.io/api/report', 'http://10.0.0.5/x', 'http://127.0.0.1.nip.io/x', 'ftp://example.org/x', 'ws://example.org/x', 'not a url', 'https://u:p@example.org/x']) ok(B.relayProblem(u), 'refused: ' + u);
  ok(/must be https/.test(B.relayProblem('http://example.org/x')), B.relayProblem('http://example.org/x'));
  let threw = ''; try { await B.relayTarget('http://example.org/x'); } catch (e) { threw = e.message; } ok(/must be https/.test(threw), 'relayTarget refuses: ' + threw);
  const was = process.env.NODE_TLS_REJECT_UNAUTHORIZED; process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  try { ok(/NODE_TLS_REJECT_UNAUTHORIZED=0/.test(B.relayProblem('https://witbox.avitwil.io/api/report') || ''), 'refused while certificate checks are off'); }
  finally { if (was == null) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = was; }
  const src = fs.readFileSync(path.join(ROOT, 'server/bugs.mjs'), 'utf8');
  ok(!/rejectUnauthorized:\s*false/.test(src) && !/process\.env\.NODE_TLS_REJECT_UNAUTHORIZED\s*=(?!=)/.test(src) && !/\bfetch\(/.test(src), 'no switch that turns checks off, no other transport');
});

// ---- 2. the server ---------------------------------------------------------------------------------------------------
const relay = { mode: 'ok', got: [], n: 0, failFirst: 0 };
const relaySrv = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  relay.got.push({ method: req.method, url: req.url, headers: req.headers, raw: Buffer.concat(chunks) }); relay.n++;
  if (relay.mode.startsWith('redirect')) { const [, code, to] = relay.mode.split(' '); res.writeHead(Number(code), { location: to }); return res.end(); }
  if (relay.mode === 'error' || relay.failFirst-- > 0) { res.writeHead(503, { 'content-type': 'application/json' }); return res.end('{"error":"relay is down"}'); }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, url: `https://github.com/avitwil/WitBox/issues/${100 + relay.n}`, number: 100 + relay.n }));
});
await new Promise((r) => relaySrv.listen(0, '127.0.0.1', r));
const RELAY = `http://127.0.0.1:${relaySrv.address().port}/api/report`;
// where a redirect points, and a listener on a non-loopback address: neither may ever receive a byte of a report
const other = { got: 0 }, otherSrv = http.createServer((req, res) => { other.got++; req.resume(); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true,"url":"https://github.com/x/y/issues/1","number":1}'); });
await new Promise((r) => otherSrv.listen(0, '0.0.0.0', r));
const OTHER_PORT = otherSrv.address().port;
const LAN = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address || 'wb-relay.test';

const bugCalls = []; let bugMode = 'normal';
const isBug = (rq) => /You write bug reports for WitBox/.test(rq.system);
function bugBrain(rq) {
  const u = rq.user;
  if (bugMode === 'garbage') return { text: 'I think everything is fine.' };
  if (/The owner asks for this change/.test(u)) { const body = (u.match(/<body>\n([\s\S]*?)\n<\/body>/) || [])[1] || ''; return { text: JSON.stringify({ title: 'Revised: a chat turn fails', body: body.replace(/## Expected[\s\S]*?(?=## Evidence)/, ''), reply: 'Removed the expected section.' }) }; }
  const asked = Number((u.match(/You have asked (\d+) of/) || [])[1]);
  if (/You have asked/.test(u) && asked < 2) return { text: JSON.stringify({ question: asked === 0 ? 'When did it happen?' : 'Which screen were you on?' }) };
  return { text: 'Here it is: ' + JSON.stringify({ title: 'Chat turn fails with HTTP 500', what: 'The turn ended with an error. Write to leak@example.org or call 054-7654321.', where: 'chat turn', when: 'this morning', steps: ['Send a message', 'Wait'], expected: 'An answer' }) };
}
const mock = await startMock({ script: (rq) => {
  if (isBug(rq)) { bugCalls.push(rq); return bugBrain(rq); }
  if (/strict JSON classifier/.test(rq.system)) return { text: '{"complexity":1,"effort":"low"}' };
  if (/You are the memory of a personal AI bot/.test(rq.system)) return { text: 'MEMORY:\nnone\nSAVE:\nnone' };
  if (/PUMPKIN/.test(rq.user)) return { status: 500, error: 'upstream exploded for Zephyrine Quill at secret-nas.tail9f3a.ts.net 10.20.30.40, write to admin@corp-example.com' };
  return { text: 'ok' };
} });

function startServer(data, port, extraEnv = {}) {
  fs.mkdirSync(data, { recursive: true });
  const env = { ...process.env, HOME: TMP, WITBOX_DATA: data, PORT: String(port), WITBOX_DEV: '1', PC_BACKEND: 'containers', WITBOX_NO_SCHEDULER: '1', WITBOX_DESK_PORT: String(port + 2), WITBOX_REPORT_URL: RELAY, ...extraEnv };
  for (const k of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'INVOCATION_ID', 'JOURNAL_STREAM']) delete env[k]; // no Claude sign-in, not under systemd
  const log = path.join(data, '..', path.basename(data) + '.log');
  const proc = spawn(process.execPath, ['--import', path.join(ROOT, 'tests/helpers/fake-pc-register.mjs'), 'index.mjs'], { cwd: path.join(ROOT, 'server'), env, stdio: ['ignore', fs.openSync(log, 'w'), fs.openSync(log, 'a')] });
  return { proc, log, stop: () => { proc.kill('SIGTERM'); return new Promise((r) => { proc.once('exit', r); setTimeout(r, 8000); }); } };
}
async function up(base, log) { for (let i = 0; i < 160; i++) { try { await api('GET', '/state', null, base); return; } catch { await sleep(250); } } throw new Error('the server did not start: ' + fs.readFileSync(log, 'utf8').slice(-800)); }

fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.env'), 'PC_BACKEND=containers\nWITBOX_LANG=en\n');
const S = startServer(DATA, PORT);
const procs = [S];
try {
  await up(BASE, S.log);
  let MOCK = '', bot = null, sig = '', rInc = null, rDesc = null, rFallback = null;
  const inbox = async () => (await api('GET', '/state')).inbox.filter((n) => /^bug-/.test(n.tag || ''));
  const incident = async () => (await api('GET', '/bugs')).incidents.find((i) => i.where === 'chat turn');
  const failTurn = async (want) => { await api('POST', `/bots/${bot.id}/messages`, { text: 'Here is my PUMPKIN soup recipe: 3 pumpkins, 4471 grams of love' }); return until(async () => { const i = await incident(); return i && i.count >= want ? i : null; }, `incident count ${want}`, 40000); };

  await test('off by default; the API says reports are public and names the relay; /api/state carries the flag', async () => {
    const o = await api('GET', '/bugs');
    ok(o.settings.enabled === false && o.settings.model === 'auto-cheap' && o.settings.asked === false, JSON.stringify(o.settings));
    ok(o.relayProblem === null, 'the stand-in relay is fine: ' + o.relayProblem);
    ok(o.public === true && o.relay === new URL(RELAY).host && Array.isArray(o.incidents) && Array.isArray(o.reports), JSON.stringify(o).slice(0, 300));
    const st = await api('GET', '/state');
    ok(JSON.stringify(st.settings.bugReports) === '{"enabled":false,"asked":false}', JSON.stringify(st.settings.bugReports));
    ok((await call('POST', '/bugs/reports', { text: 'something' })).status === 409, 'switched off: no report is made');
  });
  await test('settings are validated', async () => {
    ok((await call('PATCH', '/bugs/settings', { enabled: 'yes' })).status === 400, 'enabled must be a boolean');
    ok((await call('PATCH', '/bugs/settings', { model: 'no-such-model' })).status === 400, 'an unknown model is refused');
    ok((await call('PATCH', '/bugs/settings', { model: 42 })).status === 400, 'a model is text');
    ok((await call('PATCH', '/bugs/settings', { asked: true }, undefined)).status === 200, 'asked');
    const s = await api('PATCH', '/bugs/settings', { model: 'auto-best' });
    ok(s.model === 'auto-best' && s.enabled === false && s.asked === true, JSON.stringify(s));
    ok((await call('PATCH', '/bugs/settings', { model: 'claude-haiku-5-5' })).status === 200, 'a model id the server has');
    await api('PATCH', '/bugs/settings', { model: 'auto-cheap' });
    ok((await call('POST', '/bugs/settings', {})).status === 404 || (await call('POST', '/bugs/settings', {})).status === 403, 'only PATCH');
    const r = await fetch(BASE + '/bugs/settings', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"enabled":true}' });
    ok(r.status === 403, 'a write without X-CB is refused: ' + r.status);
  });
  await test('no model connected at all: the plain report, and the API says why', async () => {
    await api('PATCH', '/settings', { userName: 'Avigail Testperson', allowedLogins: ['owner.person@example.org'] });
    await api('PATCH', '/bugs/settings', { enabled: true });
    ok((await api('GET', '/bugs')).resolvedModel === null, 'no model to run on');
    const r0 = await api('POST', '/bugs/reports', { text: 'The dashboard stays empty after I open it, ask Avigail Testperson' });
    ok(r0.status === 'working' && r0.public === true && r0.kind === 'described', JSON.stringify(r0).slice(0, 200));
    rFallback = await settled(r0.id);
    ok(rFallback.status === 'draft' && rFallback.fallback === true && rFallback.fallbackReason === 'no-model' && !rFallback.usedModel, JSON.stringify(rFallback).slice(0, 300));
    ok(/without a model \(no model is connected\)/.test(rFallback.body) && /## Environment/.test(rFallback.body) && /## Evidence/.test(rFallback.body), rFallback.body.slice(0, 400));
    ok(!/Avigail Testperson/.test(JSON.stringify(rFallback)), 'the owner\'s name (settings.userName) is cleaned');
    ok(bugCalls.length === 0, 'no model was called');
    await api('PATCH', '/bugs/settings', { enabled: false });
  });

  await test('a failed turn is recorded as an incident; no model is started for it, no notification while off', async () => {
    const conn = await api('POST', '/providers', { provider: 'custom', kind: 'custom', baseUrl: mock.url + '/v1', apiMode: 'chat', label: 'Mock (chat)' });
    MOCK = `p:${conn.id}:${conn.models[0].id}`;
    bot = await api('POST', '/bots', { name: 'Zephyrine Quill', modelMode: 'manual', model: MOCK });
    const inc = await failTurn(1); sig = inc.sig;
    const n = mock.n; await sleep(2500);
    ok(mock.n === n, `the mock was called after the turn ended (${n} → ${mock.n})`);
    ok(bugCalls.length === 0, 'the bug feature made no model call');
    ok(inc.count === 1 && inc.reported === null && /^[0-9a-f]{16}$/.test(inc.sig) && typeof inc.at === 'number', JSON.stringify(inc));
    ok(!/Zephyrine|secret-nas|10\.20\.30\.40|corp-example|PUMPKIN|4471/.test(inc.summary), 'the summary is cleaned: ' + inc.summary);
    ok(/HTTP 500/.test(inc.summary), 'the error itself stays: ' + inc.summary);
    ok((await inbox()).length === 0, 'no notification while the feature is off');
  });
  await test('switched on: one notification per signature (not repeated for the same failure)', async () => {
    await api('PATCH', '/bugs/settings', { enabled: true });
    await failTurn(2);
    let n = await inbox(); ok(n.length === 1 && n[0].tag === 'bug-' + sig, JSON.stringify(n));
    await failTurn(3);
    n = await inbox(); ok(n.length === 1, 'the same signature is not notified again within a day: ' + n.length);
    ok((await incident()).sig === sig, 'the same failure has the same signature');
    ok(bugCalls.length === 0, 'still no model call by the bug feature');
  });
  await test('a report from an incident on the mock: the model gets no bot name, no chat text, no host name', async () => {
    await api('PATCH', '/bugs/settings', { model: MOCK });
    ok((await api('GET', '/bugs')).resolvedModel === MOCK, 'the chosen model');
    const r0 = await api('POST', '/bugs/reports', { incident: sig });
    rInc = await settled(r0.id);
    ok(rInc.status === 'draft' && rInc.kind === 'incident' && rInc.usedModel === MOCK && !rInc.fallback, JSON.stringify(rInc).slice(0, 300));
    ok(bugCalls.length === 1, 'one model call for the report: ' + bugCalls.length);
    const sent = JSON.stringify(bugCalls[0].body) + JSON.stringify(bugCalls[0].headers);
    const host = os.hostname();
    for (const s of ['Zephyrine', 'Quill', bot.id, 'PUMPKIN', 'pumpkin', '4471', 'secret-nas', '10.20.30.40', 'corp-example', 'Avigail', 'owner.person', TMP, os.homedir(), 'Mock (chat)', MOCK.split(':')[1]]) ok(!sent.includes(s), `the model was sent "${s}"`);
    if (!['kali', 'localhost', 'ubuntu', 'debian'].includes(host.toLowerCase())) ok(!sent.includes(host), 'the model was sent the host name');
    ok(/HTTP 500/.test(sent) && /incident: chat turn/.test(sent), 'the model did get the cleaned evidence');
    ok(rInc.title === 'Chat turn fails with HTTP 500' && /## What happened[\s\S]*## Where[\s\S]*## When[\s\S]*## Steps to reproduce[\s\S]*## Expected[\s\S]*## Evidence[\s\S]*## Environment[\s\S]*## How often/.test(rInc.body), rInc.body.slice(0, 500));
    ok(/after start-up \(\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\)/.test(rInc.body) && /Seen 3 time\(s\)/.test(rInc.body), 'when and how often');
    ok(/Engine: generic; provider kind: custom \(custom\); model: mock-1/.test(rInc.body), 'the kinds involved: ' + (rInc.body.match(/Engine:.*/) || [''])[0]);
    ok(!/leak@example\.org|7654321/.test(rInc.body), 'the model\'s output is cleaned too');
    ok(rInc.conversation.length === 0 && rInc.conversationIncluded === false && rInc.public === true, 'no conversation for an incident');
    const p = rInc.payload;
    ok(JSON.stringify(Object.keys(p)) === '["v","kind","title","body","conversation","env","count","createdAt"]' && p.v === 1 && p.count === 3, JSON.stringify(Object.keys(p)));
    ok(JSON.stringify(Object.keys(p.env)) === '["version","os","arch","node","install","backend"]' && p.env.install === 'plain' && p.env.backend === 'containers' && p.env.node === process.version, JSON.stringify(p.env));
    ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(p.createdAt), p.createdAt);
    const o = await api('GET', '/bugs'); ok(o.incidents.find((i) => i.sig === sig).reported === rInc.id && o.reports.some((r) => r.id === rInc.id && r.status === 'draft'), 'the incident points at its report');
    ok((await api('POST', '/bugs/reports', { incident: sig })).id === rInc.id, 'asked again: the same report, not a second one');
  });
  await test('a change asked in plain words: the bot revises, and the conversation becomes part of the payload', async () => {
    const r0 = await api('POST', `/bugs/reports/${rInc.id}/chat`, { text: 'Please remove the expected section, and do not mention Zephyrine Quill' });
    ok(r0.status === 'working', r0.status);
    rInc = await settled(rInc.id);
    ok(rInc.status === 'draft' && rInc.title === 'Revised: a chat turn fails' && !/## Expected/.test(rInc.body) && /## Evidence/.test(rInc.body), rInc.body.slice(0, 300));
    ok(rInc.conversation.length === 2 && rInc.conversation[0].role === 'user' && rInc.conversation[1].role === 'bot' && rInc.conversationIncluded === true, JSON.stringify(rInc.conversation));
    ok(/do not mention bot-1/.test(rInc.conversation[0].text), 'the owner\'s words are cleaned: ' + rInc.conversation[0].text);
    ok(JSON.stringify(rInc.payload.conversation) === JSON.stringify(rInc.conversation), 'in the payload');
    ok(bugCalls.length === 2, 'one model call for the revision');
  });
  await test('send: the relay receives byte for byte the payload GET showed, with only the agreed headers', async () => {
    const shown = await report(rInc.id), expected = JSON.stringify(shown.payload);
    relay.got.length = 0; relay.mode = 'ok';
    const r = await api('POST', `/bugs/reports/${rInc.id}/send`);
    ok(r.ok === true && r.status === 'sent' && /^https:\/\/github\.com\/avitwil\/WitBox\/issues\/\d+$/.test(r.issueUrl) && typeof r.sentAt === 'number' && r.issueNumber > 100, JSON.stringify(r).slice(0, 300));
    ok(relay.got.length === 1, 'one request: ' + relay.got.length);
    const g = relay.got[0];
    ok(g.method === 'POST' && g.url === '/api/report', g.method + ' ' + g.url);
    ok(g.raw.equals(Buffer.from(expected)), 'the body is exactly the payload:\n' + g.raw.toString().slice(0, 200) + '\n' + expected.slice(0, 200));
    ok(g.headers['content-type'] === 'application/json' && g.headers['user-agent'] === 'WitBox/' + fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim(), JSON.stringify(g.headers));
    ok(Object.keys(g.headers).sort().join(',') === 'connection,content-length,content-type,host,user-agent', 'no other header: ' + Object.keys(g.headers).join(','));
    ok((await call('POST', `/bugs/reports/${rInc.id}/send`)).status === 409, 'a sent report is not sent twice');
    ok((await call('POST', `/bugs/reports/${rInc.id}/chat`, { text: 'more' })).status === 409, 'nor changed');
  });
  await test('a described problem: two guiding questions, then the report with the cleaned conversation', async () => {
    const r0 = await api('POST', '/bugs/reports', { text: 'My bot Zephyrine Quill stopped answering; call me at 054-1234567' });
    let r = await settled(r0.id);
    ok(r.status === 'question' && r.question === 'When did it happen?', JSON.stringify(r).slice(0, 300));
    ok((await call('POST', `/bugs/reports/${r.id}/save`)).status === 409, 'a report that is still asking cannot be kept for later');
    await api('POST', `/bugs/reports/${r.id}/chat`, { text: 'Yesterday evening, right after the update' });
    r = await settled(r.id); ok(r.status === 'question' && r.question === 'Which screen were you on?', JSON.stringify(r).slice(0, 300));
    await api('POST', `/bugs/reports/${r.id}/chat`, { text: 'The chat screen of Zephyrine Quill' });
    r = await settled(r.id);
    ok(r.status === 'draft' && r.kind === 'described' && r.question === null && r.title === 'Chat turn fails with HTTP 500', JSON.stringify(r).slice(0, 300));
    ok(r.conversation.length === 5 && r.conversation.map((c) => c.role).join(',') === 'user,bot,user,bot,user', JSON.stringify(r.conversation));
    const all = JSON.stringify(r);
    ok(!/Zephyrine|1234567|leak@example/.test(all), 'cleaned: ' + JSON.stringify(r.conversation));
    ok(/this morning — Reported \d{4}-\d{2}-\d{2}/.test(r.body), 'when, as the owner said it, and the UTC date');
    ok(bugCalls.length === 5, 'one model call per step (question, question, report): ' + bugCalls.length);
    ok(bugCalls.slice(2).every((c) => !/Zephyrine|PUMPKIN|1234567/.test(JSON.stringify(c.body))), 'the model gets the cleaned conversation only');
    rDesc = r;
  });
  await test('a relay error keeps the report (failed, with the reason) and it can be sent again', async () => {
    relay.mode = 'error';
    let r = await api('POST', `/bugs/reports/${rDesc.id}/send`);
    ok(r.ok === false && r.status === 'failed' && r.error === 'relay is down' && !r.issueUrl, JSON.stringify(r).slice(0, 300));
    ok((await report(rDesc.id)).status === 'failed', 'kept');
    relay.mode = 'ok';
    const expected = JSON.stringify((await report(rDesc.id)).payload); relay.got.length = 0;
    r = await api('POST', `/bugs/reports/${rDesc.id}/send`);
    ok(r.ok === true && r.status === 'sent' && r.error === null, JSON.stringify(r).slice(0, 300));
    ok(relay.got.length === 1 && relay.got[0].raw.toString() === expected, 'the same bytes again');
  });
  await test('a relay that redirects (301/302/307, to http or to another origin) is not followed; the report stays failed', async () => {
    bugMode = 'garbage'; const r0 = await api('POST', '/bugs/reports', { text: 'The update button does nothing' }); const r = await settled(r0.id); bugMode = 'normal';
    ok(r.status === 'draft', r.status);
    for (const [code, to] of [[301, `http://127.0.0.1:${OTHER_PORT}/api/report`], [302, `http://${LAN}:${OTHER_PORT}/api/report`], [307, 'https://example.org/api/report'], [308, `http://localhost:${OTHER_PORT}/x`]]) {
      relay.mode = `redirect ${code} ${to}`; relay.got.length = 0;
      const s = await api('POST', `/bugs/reports/${r.id}/send`);
      ok(s.ok === false && s.status === 'failed' && /redirect, which is never followed/.test(s.error) && !s.issueUrl, `${code}: ` + JSON.stringify(s).slice(0, 200));
      ok(relay.got.length === 1, `${code}: one request to the relay only`);
    }
    ok(other.got === 0, 'the redirect target never got a request');
    ok((await report(r.id)).status === 'failed', 'kept as failed');
    relay.mode = 'ok'; await api('DELETE', '/bugs/reports/' + r.id);
  });
  await test('send all saved: each one in turn, reported per report', async () => {
    const a = await api('POST', `/bugs/reports/${rFallback.id}/save`); ok(a.status === 'saved', a.status);
    const r0 = await api('POST', '/bugs/reports', { text: 'The settings page shows a spinner forever' }); const b = await settled(r0.id);
    ok(b.status === 'question', 'it asks first'); // answer, then keep it
    await api('POST', `/bugs/reports/${b.id}/chat`, { text: 'Always' }); await settled(b.id); await api('POST', `/bugs/reports/${b.id}/chat`, { text: 'Settings' });
    ok((await settled(b.id)).status === 'draft', 'written'); await api('POST', `/bugs/reports/${b.id}/save`);
    relay.got.length = 0; relay.failFirst = 1;
    const { results } = await api('POST', '/bugs/send-saved');
    ok(results.length === 2 && results[0].id === rFallback.id && results[0].ok === false && results[0].error === 'relay is down' && results[1].id === b.id && results[1].ok === true && /issues\/\d+$/.test(results[1].url), JSON.stringify(results));
    ok(relay.got.length === 2, 'two requests, one after another');
    ok((await report(rFallback.id)).status === 'failed' && (await report(b.id)).status === 'sent', 'each one\'s own status');
    ok((await api('POST', '/bugs/send-saved')).results.length === 0, 'nothing saved is left');
  });
  await test('a model that does not answer in the format: one repair attempt, then the plain report, marked as such', async () => {
    bugMode = 'garbage'; const n = bugCalls.length;
    const r0 = await api('POST', '/bugs/reports', { text: 'Voice chat cuts off' }); const r = await settled(r0.id);
    ok(r.status === 'draft' && r.fallback === true && r.fallbackReason === 'bad-format' && /did not answer in the asked format/.test(r.body), JSON.stringify(r).slice(0, 300));
    ok(bugCalls.length === n + 2, 'the call and one repair: ' + (bugCalls.length - n));
    bugMode = 'normal';
  });
  await test('storage: one file per report (0600) in a 0700 folder; delete removes the file; an incident can be dismissed', async () => {
    const dir = path.join(DATA, 'bugreports'), mode = (f) => fs.statSync(f).mode & 0o777;
    ok(mode(dir) === 0o700, 'folder ' + mode(dir).toString(8));
    const files = fs.readdirSync(dir).filter((f) => /^r-.*\.json$/.test(f));
    ok(files.length === (await api('GET', '/bugs')).reports.length && files.length >= 5, 'one file per report: ' + files.length);
    for (const f of [...files, 'incidents.json']) ok(mode(path.join(dir, f)) === 0o600, f + ' ' + mode(path.join(dir, f)).toString(8));
    const onDisk = fs.readFileSync(path.join(dir, 'incidents.json'), 'utf8'); ok(!/Zephyrine|PUMPKIN|secret-nas/.test(onDisk), 'the incident file holds cleaned text only');
    await api('DELETE', '/bugs/reports/' + rDesc.id);
    ok(!fs.existsSync(path.join(dir, `r-${rDesc.id}.json`)), 'the file is gone');
    ok((await call('GET', '/bugs/reports/' + rDesc.id)).status === 404, 'and the report');
    await api('DELETE', '/bugs/incidents/' + sig);
    ok(!(await api('GET', '/bugs')).incidents.some((i) => i.sig === sig), 'dismissed');
    ok((await call('DELETE', '/bugs/incidents/' + sig)).status === 404, 'twice: not found');
  });
  await test('the install-time answer (WITBOX_BUG_REPORTS=1 in config.env) is the default', async () => {
    const d2 = path.join(TMP, 'e'), p2 = PORT + 5, base2 = `http://127.0.0.1:${p2}/api`;
    fs.mkdirSync(d2, { recursive: true }); fs.writeFileSync(path.join(d2, 'config.env'), 'PC_BACKEND=containers\nWITBOX_LANG=en\nWITBOX_BUG_REPORTS=1\n');
    const S2 = startServer(d2, p2, { WITBOX_REPORT_URL: `http://${LAN}:${OTHER_PORT}/api/report` }); procs.push(S2);
    try {
      await up(base2, S2.log);
      const o = await api('GET', '/bugs', null, base2);
      ok(o.settings.enabled === true && o.settings.asked === true, JSON.stringify(o.settings));
      // this server's relay address is plain http to a host that is not this machine's loopback
      ok(/must be https/.test(o.relayProblem || ''), 'GET /api/bugs says what is wrong: ' + o.relayProblem);
      const r0 = await api('POST', '/bugs/reports', { text: 'Nothing loads' }, base2);
      const r = await until(async () => { const x = await api('GET', '/bugs/reports/' + r0.id, null, base2); return x.status !== 'working' ? x : null; }, 'the plain report');
      const s = await api('POST', `/bugs/reports/${r.id}/send`, null, base2);
      ok(s.ok === false && s.status === 'failed' && /must be https/.test(s.error), JSON.stringify(s).slice(0, 300));
      await sleep(300); ok(other.got === 0, 'refused before any connection: the listener got nothing');
      ok((await api('PATCH', '/bugs/settings', { enabled: false }, base2)).enabled === false, 'the owner can switch it off');
      ok((await api('GET', '/state', null, base2)).settings.bugReports.enabled === false, 'and the owner\'s choice wins over the install answer');
    } finally { await S2.stop(); }
  });
  await test('NODE_TLS_REJECT_UNAUTHORIZED=0 in the server\'s environment: nothing is sent, and the API says why', async () => {
    const d3 = path.join(TMP, 'f'), p3 = PORT + 7, base3 = `http://127.0.0.1:${p3}/api`;
    fs.mkdirSync(d3, { recursive: true }); fs.writeFileSync(path.join(d3, 'config.env'), 'PC_BACKEND=containers\nWITBOX_LANG=en\nWITBOX_BUG_REPORTS=1\n');
    const S3 = startServer(d3, p3, { NODE_TLS_REJECT_UNAUTHORIZED: '0' }); procs.push(S3);
    try {
      await up(base3, S3.log);
      ok(/NODE_TLS_REJECT_UNAUTHORIZED=0/.test((await api('GET', '/bugs', null, base3)).relayProblem || ''), 'said in GET /api/bugs');
      const r0 = await api('POST', '/bugs/reports', { text: 'Nothing loads' }, base3);
      const r = await until(async () => { const x = await api('GET', '/bugs/reports/' + r0.id, null, base3); return x.status !== 'working' ? x : null; }, 'the plain report');
      relay.got.length = 0;
      const s = await api('POST', `/bugs/reports/${r.id}/send`, null, base3);
      ok(s.ok === false && s.status === 'failed' && /NODE_TLS_REJECT_UNAUTHORIZED=0/.test(s.error), JSON.stringify(s).slice(0, 300));
      await sleep(300); ok(relay.got.length === 0, 'the relay got nothing');
    } finally { await S3.stop(); }
  });
} catch (e) { fail++; failed.push('start'); console.log('  FAIL ' + (e.stack || e.message || e)); }
for (const s of procs) await s.stop();
await mock.close(); for (const x of [relaySrv, otherSrv]) { x.closeAllConnections?.(); x.close(); }
console.log(fail ? `\nFAILED — ${pass}/${pass + fail}\n  ` + failed.join('\n  ') : `\nALL PASS — ${pass}/${pass}`);
if (!fail) fs.rmSync(TMP, { recursive: true, force: true }); else console.log('kept for a look: ' + TMP);
process.exit(fail ? 1 : 0);
