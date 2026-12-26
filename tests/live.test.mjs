// WitBox Live ("Control my computer", server/live.mjs): what the server lets the tool on the owner's computer do,
// and what it refuses. A server is started on a throw-away data folder; no model is called.
//   node tests/live.test.mjs        WB_TEST_PORT=<port> to choose the port
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const ROOT = path.resolve(import.meta.dirname, '..'), PORT = Number(process.env.WB_TEST_PORT || 47957), BASE = `http://127.0.0.1:${PORT}`;
const { WebSocket } = createRequire(path.join(ROOT, 'server/'))('ws');
const TMP = fs.mkdtempSync(path.join(os.homedir(), '.cache/wblt-')), DATA = path.join(TMP, 'd');
let pass = 0, fail = 0; const failed = [];
async function test(name, fn) { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.message || e)); } }
const ok = (v, what) => { if (!v) throw new Error(what); };
const req = (p, { method = 'GET', headers = {}, body } = {}) => new Promise((res, rej) => { const r = http.request(BASE + p, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers } }, (x) => { const c = []; x.on('data', (d) => c.push(d)); x.on('end', () => { const buf = Buffer.concat(c); let json = null; try { json = JSON.parse(buf.toString()); } catch {} res({ status: x.statusCode, h: x.headers, buf, json }); }); }); r.on('error', rej); r.end(body ? JSON.stringify(body) : undefined); });
const post = (p, body, headers = { 'X-CB': '1' }) => req(p, { method: 'POST', headers, body });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A stand-in for the tool: a socket to /ws/live that keeps what the server sends. */
function tool(id, extra = '') {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/live?id=${id}&name=test-pc&platform=linux${extra}`), got = [];
  ws.on('message', (m) => got.push(JSON.parse(m))); ws.on('error', () => {});
  const opened = new Promise((r) => { ws.on('open', () => r(true)); ws.on('close', () => r(false)); });
  const wait = async (f, ms = 3000) => { for (let t = 0; t < ms; t += 50) { const hit = got.find(f); if (hit) return hit; await sleep(50); } return null; };
  return { ws, got, opened, wait, say: (o) => ws.send(JSON.stringify(o)) };
}

fs.mkdirSync(path.join(DATA, 'live', 'tool'), { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.env'), 'PC_BACKEND=containers\nWITBOX_LANG=en\n');
fs.writeFileSync(path.join(DATA, 'state.json'), JSON.stringify({ bots: [{ id: 'botA', name: 'A' }], settings: { language: 'en' } }));
const EXE = Buffer.from('MZ' + 'x'.repeat(5000));
const proc = spawn(process.execPath, ['--import', path.join(ROOT, 'tests/helpers/fake-pc-register.mjs'), 'index.mjs'], { cwd: path.join(ROOT, 'server'), env: { ...process.env, WITBOX_DATA: DATA, PORT: String(PORT), WITBOX_DEV: '1', WITBOX_NO_SCHEDULER: '1', WITBOX_DESK_PORT: String(PORT + 1) }, stdio: ['ignore', fs.openSync(path.join(TMP, 'server.log'), 'a'), fs.openSync(path.join(TMP, 'server.log'), 'a')] });
try {
  let up = false; for (let i = 0; i < 120 && !up; i++) { try { up = (await req('/api/state')).status === 200; } catch {} if (!up) await sleep(250); }
  if (!up) throw new Error('the server did not start: ' + fs.readFileSync(path.join(TMP, 'server.log'), 'utf8').slice(-600));

  await test('the tool download: absent → 404; present → the file with this server\'s address after its last byte', async () => {
    const none = await req('/api/live/tool?os=plan9'); ok(none.status === 404, 'an unknown system: ' + none.status);
    for (const odd of ['__proto__', 'constructor', '../x']) ok((await req('/api/live/tool?os=' + encodeURIComponent(odd))).status === 404, 'odd os value ' + odd);
    fs.writeFileSync(path.join(DATA, 'live', 'tool', 'WitBox-Live-Setup.exe'), EXE);
    const r = await req('/api/live/tool?os=windows&at=' + encodeURIComponent(`http://127.0.0.1:${PORT}`));
    ok(r.status === 200 && r.buf.subarray(0, EXE.length).equals(EXE), 'the file itself comes first, unchanged');
    ok(r.buf.subarray(EXE.length).toString() === `\nWITBOX-SERVER:http://127.0.0.1:${PORT}\n`, 'the trailer: ' + JSON.stringify(r.buf.subarray(EXE.length).toString()));
    ok(Number(r.h['content-length']) === r.buf.length && /attachment/.test(r.h['content-disposition'] || ''), 'length and download headers');
    const evil = await req('/api/live/tool?os=windows&at=' + encodeURIComponent('https://evil.example'));
    ok(evil.buf.subarray(EXE.length).toString() === `\nWITBOX-SERVER:http://127.0.0.1:${PORT}\n`, 'an address of another host is never written: ' + evil.buf.subarray(EXE.length).toString());
    ok((await req('/api/live/tool?os=windows&part=' + encodeURIComponent('../../state.json'))).status === 404, 'a part outside the list');
  });
  await test('the tool is not handed out for a plain http address outside the tailnet; https, the tailnet and this computer pass', async () => {
    const at = (host, proto) => req('/api/live/tool?os=windows', { headers: { 'x-forwarded-host': host, 'x-forwarded-proto': proto } });
    for (const host of ['192.168.1.20:8080', 'witbox.example.com', '203.0.113.9', '100.63.255.1', '100.128.0.1', 'ts.net.example.com']) {
      const r = await at(host, 'http'); ok(r.status === 409 || r.status === 421, `http://${host}: ${r.status}`); ok(!r.buf.includes(EXE) && (r.status === 421 || /plain http/.test(r.buf.toString())), 'an explanation, not the file'); // 421: a host name this server does not answer to is refused before that
    }
    const skipped = [];
    for (const [host, proto] of [['witbox.example.com', 'https'], ['100.64.0.9:8080', 'http'], ['100.127.255.254', 'http'], ['box.tail0000.ts.net', 'http'], ['[fd7a:115c:a1e0::9]:8080', 'http'], ['localhost:8080', 'http'], ['127.0.0.1:8080', 'http'], ['[::1]:8080', 'http']]) {
      const r = await at(host, proto); if (r.status === 421) { skipped.push(host); continue; } ok(r.status === 200, `${proto}://${host}: ${r.status}`); ok(r.buf.subarray(EXE.length).toString() === `\nWITBOX-SERVER:${proto}://${host}\n`, 'the address written: ' + r.buf.subarray(EXE.length).toString());
    }
    ok(skipped.length <= 2 && !skipped.some((h) => /^[\d.:[\]a-f]+$/.test(h)), 'only host names may be refused earlier: ' + skipped);
    ok((await req('/api/live/tool?os=windows&part=x', { headers: { 'x-forwarded-host': '192.168.1.20', 'x-forwarded-proto': 'http' } })).status === 404, 'a part is not affected');
  });

  await test('the socket: a bad id is closed; a good one is greeted with the language and listed', async () => {
    const bad = tool('x'); ok((await bad.opened) === false || (await sleep(300), bad.ws.readyState !== 1), 'a short id is not kept');
    const t = tool('tool-aaaaaaaa'); ok(await t.opened, 'opened');
    const hello = await t.wait((m) => m.t === 'hello'); ok(hello?.lang === 'en', 'hello with the language: ' + JSON.stringify(hello));
    const l = (await req('/api/live')).json; ok(l.agents.length === 1 && l.agents[0].name === 'test-pc' && l.agents[0].session === null, JSON.stringify(l));
    ok(l.tool.windows === true, 'the list says which tools this server has');
    t.ws.close(); await sleep(200); ok((await req('/api/live')).json.agents.length === 0, 'gone from the list when it disconnects');
  });

  await test('nothing is carried for a computer the owner did not start', async () => {
    const t = tool('tool-bbbbbbbb'); await t.opened; await t.wait((m) => m.t === 'hello');
    t.say({ t: 'init', gen: 1, system: 'x', model: '' }); t.say({ t: 'user', gen: 1, seq: 1, text: 'screen' }); t.say({ t: 'voice', on: true }); t.say({ t: 'log', task: 'a', result: 'b' });
    await sleep(600); ok(t.got.length === 1, 'only the greeting came back: ' + JSON.stringify(t.got));
    ok((await req('/api/live')).json.agents[0].voice === null, 'no voice state without a session');
    t.ws.close(); await sleep(150);
  });

  await test('a start needs the app\'s header, a confirmation, a real bot and the computer that was chosen', async () => {
    const t = tool('tool-cccccccc'); await t.opened;
    ok((await post('/api/live/start', { botId: 'botA', agentId: 'tool-cccccccc', confirmed: true }, {})).status >= 400, 'without the app\'s header');
    ok((await post('/api/live/start', { botId: 'botA', agentId: 'tool-cccccccc' })).status === 400, 'without the confirmation');
    ok((await post('/api/live/start', { botId: 'nope', agentId: 'tool-cccccccc', confirmed: true })).status === 404, 'no such bot');
    ok((await post('/api/live/start', { botId: 'botA', agentId: 'tool-gone0000', confirmed: true })).status === 409, 'a computer that is not connected is never replaced by another');
    await sleep(300); ok(!t.got.some((m) => m.t === 'start'), 'none of those started anything');
    const r = await post('/api/live/start', { botId: 'botA', agentId: 'tool-cccccccc', confirmed: true }); ok(r.status === 200 && r.json.computer === 'test-pc', JSON.stringify(r.json));
    const st = await t.wait((m) => m.t === 'start'); ok(st && st.bot.id === 'botA' && st.lang === 'en' && Array.isArray(st.models), 'the tool is told to start: ' + JSON.stringify(st));
    ok((await req('/api/live')).json.agents[0].session?.botId === 'botA', 'the session is listed');
    ok((await post('/api/live/stop', { botId: 'botA' })).status === 200, 'stop');
    ok(await t.wait((m) => m.t === 'stop'), 'the tool is told to stop'); ok((await req('/api/live')).json.agents[0].session === null, 'no session after stop');
    t.ws.close(); await sleep(150);
  });

  await test('voice through a page: only for a running session that asked for it, one page at a time', async () => {
    const t = tool('tool-dddddddd'); await t.opened;
    ok((await post('/api/live/voice', { agentId: 'tool-dddddddd', page: 'p1' })).json.ok === false, 'no session: refused');
    await post('/api/live/start', { botId: 'botA', agentId: 'tool-dddddddd', confirmed: true });
    ok((await post('/api/live/voice', { agentId: 'tool-dddddddd', page: 'p1' })).json.ok === false, 'the tool did not ask: refused');
    t.say({ t: 'voice', on: true }); await sleep(200);
    ok((await post('/api/live/voice', { agentId: 'tool-dddddddd', page: 'p1' })).json.ok === true, 'the first page listens');
    ok(await t.wait((m) => m.t === 'voice' && m.remote === true), 'the tool is told a page listens');
    ok((await post('/api/live/voice', { agentId: 'tool-dddddddd', page: 'p2' })).json.ok === false, 'a second page is refused');
    ok((await post('/api/live/heard', { agentId: 'tool-dddddddd', page: 'p2', text: 'x', final: true })).json.ok === false, 'and cannot speak for it');
    await post('/api/live/heard', { agentId: 'tool-dddddddd', page: 'p1', text: 'open the file', final: true });
    const h = await t.wait((m) => m.t === 'heard'); ok(h?.text === 'open the file' && h.final === true, 'the text reaches the tool: ' + JSON.stringify(h));
    t.ws.close(); await sleep(200);
  });

  await test('voice control of a bot\'s own computer: only in shared control', async () => {
    const r = await post('/api/live/desk-say', { botId: 'botA', text: 'open the browser' }); ok(r.status === 409, 'not shared: ' + r.status + ' ' + JSON.stringify(r.json));
    ok((await post('/api/live/desk-say', { botId: 'nope', text: 'x' })).status === 404, 'no such bot');
  });

  await test('the record: starts, ends and who; the tool\'s report is cleaned of line breaks', async () => {
    const t = tool('tool-eeeeeeee', '&platform=' + encodeURIComponent('lin\nux fake')); await t.opened; t.say({ t: 'diag', text: 'line one\nline two' }); await sleep(300); t.ws.close(); await sleep(200);
    const log = fs.readFileSync(path.join(DATA, 'live', 'tool.log'), 'utf8'); ok(/line one line two/.test(log) && !/\nux fake/.test(log), 'one line per report');
    const rec = fs.readFileSync(path.join(DATA, 'live', 'sessions.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x));
    ok(rec.some((x) => x.ev === 'start' && x.botId === 'botA') && rec.some((x) => x.ev === 'end'), 'starts and ends are recorded');
  });
} catch (e) { fail++; failed.push('start'); console.log('  FAIL ' + (e.message || e)); }
proc.kill('SIGTERM'); await new Promise((r) => { proc.once('exit', r); setTimeout(r, 6000); });
console.log(fail ? `\nFAILED — ${pass}/${pass + fail}\n  ` + failed.join('\n  ') : `\nALL PASS — ${pass}/${pass}`);
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
