// Requests that come from the server machine itself through the tailnet front (server/access.mjs): served only with a
// key the owner approved once. A server is started on a throw-away data folder; the test plays the front (it sets
// X-Forwarded-For and the login, as `tailscale serve` does) and names one address as the server's own.
//   node tests/local-access.test.mjs        WB_TEST_PORT=<port> to choose the port
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const ROOT = path.resolve(import.meta.dirname, '..'), PORT = Number(process.env.WB_TEST_PORT || 47961), BASE = `http://127.0.0.1:${PORT}`;
const { WebSocket } = createRequire(path.join(ROOT, 'server/'))('ws');
const TMP = fs.mkdtempSync(path.join(os.homedir(), '.cache/wbla-')), DATA = path.join(TMP, 'd'), HOME = path.join(TMP, 'home');
const SELF = '100.64.0.9', OTHER = '100.64.0.77', LOGIN = 'owner@example.com';
let pass = 0, fail = 0; const failed = [];
async function test(name, fn) { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.message || e)); } }
const ok = (v, what) => { if (!v) throw new Error(what); };
const req = (p, { method = 'GET', headers = {}, body } = {}) => new Promise((res, rej) => { const r = http.request(BASE + p, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers } }, (x) => { const c = []; x.on('data', (d) => c.push(d)); x.on('end', () => { const text = Buffer.concat(c).toString(); let json = null; try { json = JSON.parse(text); } catch {} res({ status: x.statusCode, h: x.headers, text, json }); }); }); r.on('error', rej); r.end(body ? JSON.stringify(body) : undefined); });
const via = (ip, extra = {}) => ({ 'x-forwarded-for': ip, 'x-forwarded-proto': 'https', 'tailscale-user-login': LOGIN, 'X-CB': '1', ...extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sock = (p, headers) => new Promise((res) => { const ws = new WebSocket(`ws://127.0.0.1:${PORT}${p}`, { headers }); ws.on('open', () => res({ open: true, ws })); ws.on('unexpected-response', (_r, m) => res({ open: false, status: m.statusCode, code: m.headers['x-witbox-local-code'] })); ws.on('error', () => res({ open: false })); });
const codeIn = (html) => /<div class="code">([A-Z0-9]{3}) ([A-Z0-9]{3})<\/div>/.exec(html)?.slice(1).join('');

fs.mkdirSync(DATA, { recursive: true }); fs.mkdirSync(HOME, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.env'), 'PC_BACKEND=containers\nWITBOX_LANG=en\n');
fs.writeFileSync(path.join(DATA, 'state.json'), JSON.stringify({ bots: [{ id: 'botA', name: 'A' }], settings: { language: 'en', allowedLogins: [LOGIN] } }));
const start = () => spawn(process.execPath, ['--import', path.join(ROOT, 'tests/helpers/fake-pc-register.mjs'), 'index.mjs'], { cwd: path.join(ROOT, 'server'), env: { ...process.env, HOME, WITBOX_DATA: DATA, PORT: String(PORT), WITBOX_DEV: '1', WITBOX_NO_SCHEDULER: '1', WITBOX_DESK_PORT: String(PORT + 1), WITBOX_SELF_ADDRS: SELF }, stdio: ['ignore', fs.openSync(path.join(TMP, 'server.log'), 'a'), fs.openSync(path.join(TMP, 'server.log'), 'a')] });
const waitUp = async () => { for (let i = 0; i < 120; i++) { try { if ((await req('/api/state')).status === 200) return; } catch {} await sleep(250); } throw new Error('the server did not start: ' + fs.readFileSync(path.join(TMP, 'server.log'), 'utf8').slice(-600)); };
const stop = async (p) => { p.kill('SIGTERM'); await new Promise((r) => { p.once('exit', r); setTimeout(r, 6000); }); };
let proc = start();
try {
  await waitUp();
  let cookie = '', code = '';
  const PROGRAM = 'a'.repeat(48);

  await test('another device and the server\'s own socket are not asked for anything', async () => {
    ok((await req('/api/state', { headers: via(OTHER) })).status === 200, 'another tailnet device');
    ok((await req('/api/state')).status === 200, 'the server\'s own socket');
    ok((await req('/api/state', { headers: { ...via(OTHER), 'tailscale-user-login': 'someone@else.example' } })).status === 403, 'a login that is not the owner\'s stays out');
  });

  await test('from the server machine without a key: the API, files and sockets are refused', async () => {
    const r = await req('/api/state', { headers: via(SELF) }); ok(r.status === 403 && r.json?.code === 'local-approval', 'the API: ' + r.status);
    ok(!r.h['set-cookie'] && !r.h['x-witbox-local-code'], 'no key and no code are handed to a plain request');
    for (const p of ['/app.js', '/api/access', '/downloads/SHA256SUMS', '/api/bots/botA/messages']) ok((await req(p, { headers: via(SELF) })).status === 403, p);
    const w = await req('/api/access/local', { method: 'POST', headers: via(SELF), body: { code: 'ABCDEF' } }); ok(w.status === 403 && w.json?.code === 'local-approval', 'it cannot approve itself');
    for (const p of ['/ws/ui', '/ws/live?id=tool-aaaaaaaa&name=x&platform=linux', '/ws/notify', '/ws/device']) { const s = await sock(p, via(SELF)); ok(!s.open && s.status === 403 && !s.code, 'socket ' + p); }
    // the address also counts when the front names it among the device's addresses, and whatever came before it in the header
    ok((await req('/api/state', { headers: via('203.0.113.5, ' + SELF) })).status === 403, 'only the last address of X-Forwarded-For counts');
    ok((await req('/api/state', { headers: via(OTHER + ', ' + OTHER) })).status === 200, 'a made-up first address changes nothing');
  });

  await test('a browser on the server machine gets the approval page: a key as a cookie, a code, no app', async () => {
    const r = await req('/', { headers: via(SELF, { accept: 'text/html,*/*' }) });
    ok(r.status === 403 && /text\/html/.test(r.h['content-type']), 'the page: ' + r.status);
    const sc = String(r.h['set-cookie'] || ''); cookie = /wb_local=[A-Za-z0-9_-]{32,64}/.exec(sc)?.[0];
    ok(cookie && /HttpOnly/.test(sc) && /Secure/.test(sc), 'the key is a cookie scripts cannot read: ' + sc);
    code = codeIn(r.text); ok(code, 'the code is on the page');
    ok(/witbox allow/.test(r.text) && /http-equiv="refresh"/.test(r.text) && !/<script/i.test(r.text), 'how to approve; no script');
    ok(/default-src 'none'/.test(r.h['content-security-policy']), 'the page loads nothing');
    const again = await req('/', { headers: via(SELF, { accept: 'text/html', cookie }) });
    ok(codeIn(again.text) === code && !again.h['set-cookie'], 'the same browser keeps its code and its key');
    ok((await req('/api/state', { headers: via(SELF, { cookie }) })).status === 403, 'the key is worth nothing before the approval');
    const plain = await req('/', { headers: { ...via(SELF, { accept: 'text/html' }), 'x-forwarded-proto': 'http' } });
    ok(!/Secure/.test(String(plain.h['set-cookie'])) && /SameSite=Lax/.test(String(plain.h['set-cookie'])), 'over plain http the cookie is one the browser keeps');
  });

  await test('the code approves that browser only; a wrong code approves nothing', async () => {
    const bad = await req('/api/access/local', { method: 'POST', headers: via(OTHER), body: { code: code === 'AAAAAA' ? 'BBBBBB' : 'AAAAAA' } }); ok(bad.status === 400, 'a wrong code: ' + bad.status);
    const l0 = (await req('/api/access', { headers: via(OTHER) })).json.local; ok(l0.on && l0.waiting >= 1 && l0.approved.length === 0, 'waiting is counted, nothing approved yet');
    ok(!JSON.stringify(l0).includes(code), 'the list never shows a code that waits');
    const r = await req('/api/access/local', { method: 'POST', headers: via(OTHER), body: { code: code.toLowerCase().slice(0, 3) + ' ' + code.slice(3) } });
    ok(r.status === 200 && r.json.approved.length === 1 && r.json.approved[0].how === 'browser', 'approved from another device: ' + r.status);
    ok((await req('/api/state', { headers: via(SELF, { cookie }) })).status === 200, 'the approved browser is served');
    ok((await req('/', { headers: via(SELF, { accept: 'text/html', cookie }) })).status === 200, 'and gets the app');
    const s = await sock('/ws/ui', via(SELF, { cookie })); ok(s.open, 'and its socket opens'); s.ws.close();
    ok((await req('/api/state', { headers: via(SELF, { cookie: 'wb_local=' + 'z'.repeat(43) }) })).status === 403, 'another key is still refused');
    ok((await req('/api/state', { headers: via(SELF) })).status === 403, 'and so is no key');
    ok((await req('/api/access/local', { method: 'POST', headers: via(OTHER), body: { code } })).status === 400, 'a code works once');
  });

  await test('a program sends its own key, is told its code, and is approved over the server\'s own socket', async () => {
    const s = await sock('/ws/live?id=tool-bbbbbbbb&name=srv&platform=linux', via(SELF, { 'x-witbox-local': PROGRAM, 'user-agent': 'witbox-live/0.1' }));
    ok(!s.open && s.status === 403 && /^[A-Z0-9]{6}$/.test(s.code || ''), 'refused with a code: ' + JSON.stringify(s));
    const r = await req('/api/state', { headers: via(SELF, { 'x-witbox-local': PROGRAM }) }); ok(r.status === 403 && r.h['x-witbox-local-code'] === s.code, 'the same code on a plain request');
    const a = await req('/api/access/local', { method: 'POST', headers: { 'X-CB': '1' }, body: { code: s.code } }); ok(a.status === 200 && a.json.approved.some((x) => x.how === 'program'), 'approved as `witbox allow` does it: ' + a.status);
    const t = await sock('/ws/live?id=tool-bbbbbbbb&name=srv&platform=linux', via(SELF, { 'x-witbox-local': PROGRAM })); ok(t.open, 'the tool\'s line opens'); t.ws.close();
  });

  await test('webhooks keep their own key and are not held; a waiting list cannot grow without end', async () => {
    const h = await req('/api/hooks/nope', { method: 'POST', headers: via(SELF), body: {} }); ok(h.status !== 403 || h.json?.code !== 'local-approval', 'a webhook is answered by the webhook code: ' + h.status);
    for (let i = 0; i < 40; i++) await req('/api/state', { headers: via(SELF, { 'x-witbox-local': 'k' + String(i).padStart(3, '0') + 'x'.repeat(40) }) });
    ok((await req('/api/access', { headers: via(OTHER) })).json.local.waiting <= 24, 'at most 24 wait');
  });

  await test('approvals are kept over a restart without the keys themselves; taking one back closes it', async () => {
    await sleep(1500); await stop(proc); proc = start(); await waitUp();
    const saved = fs.readFileSync(path.join(DATA, 'state.json'), 'utf8');
    ok(!saved.includes(cookie.slice(9)) && !saved.includes(PROGRAM), 'state.json holds no key, only its digest');
    ok((await req('/api/state', { headers: via(SELF, { cookie }) })).status === 200, 'the browser is still approved');
    const s = await sock('/ws/ui', via(SELF, { cookie })); ok(s.open, 'socket open'); const closed = new Promise((r) => s.ws.on('close', (c) => r(c)));
    const l = (await req('/api/access', { headers: via(OTHER) })).json.local, b = l.approved.find((x) => x.how === 'browser');
    const d = await req('/api/access/local/' + b.id, { method: 'DELETE', headers: via(OTHER) }); ok(d.status === 200 && !d.json.approved.some((x) => x.id === b.id), 'taken back');
    ok((await req('/api/state', { headers: via(SELF, { cookie }) })).status === 403, 'refused again');
    ok(await Promise.race([closed, sleep(3000).then(() => 0)]) === 4403, 'its open socket was closed');
    ok((await req('/api/state', { headers: via(SELF, { 'x-witbox-local': PROGRAM }) })).status === 200, 'the other approval stands');
  });
} catch (e) { fail++; failed.push('start'); console.log('  FAIL ' + (e.message || e)); }
await stop(proc);
console.log(fail ? `\nFAILED — ${pass}/${pass + fail}\n  ` + failed.join('\n  ') : `\nALL PASS — ${pass}/${pass}`);
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
