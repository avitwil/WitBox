// The one-time connect page of a one-click (Docker) install (server/firstconnect.mjs). A real server is started on a
// throw-away data folder with the built-in network, whose sidecar is a stand-in that reports whatever the test
// writes in a scenario file. No model is called and nothing joins a real tailnet.
//   node tests/connect.test.mjs        WB_TEST_PORT=<port> to choose the ports
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..'), BASEPORT = Number(process.env.WB_TEST_PORT || 47980);
const TMP = fs.mkdtempSync(path.join(os.homedir(), '.cache/wbcn-'));
let pass = 0, fail = 0; const failed = [];
async function test(name, fn) { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.message || e)); } }
const ok = (v, what) => { if (!v) throw new Error(what); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the stand-in sidecar: copies the scenario into its status file (with its own pid) every 0.3 s
const SCEN = path.join(TMP, 'scenario.json');
const BIN = path.join(TMP, 'fake-net.sh');
fs.writeFileSync(BIN, `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = --status-file ] && F="$2"; shift; done\nwhile :; do sed "s/\\"PID\\"/$$/" "${SCEN}" > "$F.tmp" && mv "$F.tmp" "$F"; sleep 0.3; done\n`, { mode: 0o755 });
const scenario = (o) => fs.writeFileSync(SCEN, JSON.stringify({ pid: 'PID', hostname: 'witbox', state: 'needs-login', authUrl: '', ...o }).replace('"PID"', '"PID"'));

let proc = null, PORT = 0, LOG = '';
async function boot(data, env = {}) {
  PORT = BASEPORT + Math.floor(Math.random() * 400) * 2; LOG = path.join(TMP, 'server-' + PORT + '.log');
  fs.mkdirSync(data, { recursive: true });
  if (!fs.existsSync(path.join(data, 'config.env'))) fs.writeFileSync(path.join(data, 'config.env'), 'PC_BACKEND=containers\nWITBOX_LANG=en\n');
  proc = spawn(process.execPath, ['--import', path.join(ROOT, 'tests/helpers/fake-pc-register.mjs'), 'index.mjs'], { cwd: path.join(ROOT, 'server'),
    env: { ...process.env, WITBOX_DATA: data, PC_BACKEND: 'containers', WITBOX_NO_SCHEDULER: '1', NET_MODE: 'builtin', NET_BIN: BIN, SETUP_PORT: String(PORT), SETUP_BIND: '127.0.0.1', WITBOX_DESK_PORT: String(PORT + 1), ...env },
    stdio: ['ignore', fs.openSync(LOG, 'w'), fs.openSync(LOG, 'a')] });
  for (let i = 0; i < 80; i++) { await sleep(250); if (/WitBox server on unix/.test(fs.readFileSync(LOG, 'utf8'))) break; }
  await sleep(800);
}
async function halt() { if (!proc) return; const p = proc; proc = null; p.kill('SIGTERM'); await new Promise((r) => { p.once('exit', r); setTimeout(r, 8000); }); }
const log = () => fs.readFileSync(LOG, 'utf8');

let jar = '';
const req = (method, p, { body, headers = {}, cookie = true } = {}) => new Promise((res, rej) => {
  const h = { ...headers }; if (cookie && jar) h.cookie = jar; let b = null;
  if (body !== undefined) { b = Buffer.from(JSON.stringify(body)); h['content-type'] = 'application/json'; h['content-length'] = b.length; }
  const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: h }, (s) => { const c = []; s.on('data', (d) => c.push(d)); s.on('end', () => {
    const t = Buffer.concat(c).toString(); let j = null; try { j = JSON.parse(t); } catch {}
    const sc = s.headers['set-cookie']; if (sc) jar = sc[0].split(';')[0];
    res({ status: s.statusCode, h: s.headers, text: t, j }); }); });
  r.on('error', rej); if (b) r.write(b); r.end();
});
const post = (p, body, headers = { 'x-cb': '1' }) => req('POST', p, { body, headers });
const refused = () => new Promise((r) => { const s = http.get({ host: '127.0.0.1', port: PORT, path: '/' }, () => r(false)); s.on('error', () => r(true)); });
const CODE = 'blue-otter-42-kettle';
const LINK = 'https://login.tailscale.com/a/secret-link-123';

try {
  // ---- 1. a weak code, or no code: the page is not opened at all
  await test('no page without a good code (none, or too weak)', async () => {
    scenario({ authUrl: LINK });
    await boot(path.join(TMP, 'd0'), { SETUP_CODE: 'short' });
    ok(await refused(), 'a weak code: nothing listens');
    ok(/SETUP_CODE is too weak/.test(log()), 'the log says why');
    await halt();
    await boot(path.join(TMP, 'd0'), { SETUP_CODE: '' });
    ok(await refused(), 'no code: nothing listens');
    await halt();
  });

  // ---- 2. the main flow
  scenario({ authUrl: LINK });
  const D1 = path.join(TMP, 'd1');
  await boot(D1, { SETUP_CODE: CODE });
  await test('the page opens, with a strict policy, and shows nothing secret before the code', async () => {
    const r = await req('GET', '/');
    ok(r.status === 200 && /WitBox/.test(r.text), 'served: ' + r.status);
    const csp = r.h['content-security-policy'] || '';
    ok(/default-src 'none'/.test(csp) && /script-src 'nonce-/.test(csp) && /frame-ancestors 'none'/.test(csp), 'CSP: ' + csp);
    ok(r.h['x-frame-options'] === 'DENY' && r.h['cache-control'] === 'no-store' && r.h['referrer-policy'] === 'no-referrer', 'headers');
    ok(!r.text.includes('secret-link'), 'no sign-in link in the page');
    const s = await req('GET', '/api/state'); ok(s.status === 401 && !s.text.includes('secret-link'), 'state without the code: 401');
    for (const p of ['/api/bots', '/api/state/../bots', '/app.css', '/views.js', '/api/vault', '/setup']) { const x = await req('GET', p); ok(x.status === 404 || x.status === 401, p + ' → ' + x.status); ok(!x.text.includes('secret-link'), p + ' leaks nothing'); }
  });
  await test('a change needs X-CB and the page\'s own origin', async () => {
    ok((await post('/api/unlock', { code: CODE }, {})).status === 403, 'without X-CB');
    ok((await post('/api/unlock', { code: CODE }, { 'x-cb': '1', origin: 'http://evil.example' })).status === 403, 'another origin');
    ok((await req('GET', '/api/unlock')).status === 403, 'GET');
  });
  await test('a wrong code: refused, slowly, and counted', async () => {
    const t = Date.now(); const r = await post('/api/unlock', { code: 'not-the-code-at-all' });
    ok(r.status === 401 && r.j.left === 4 && Date.now() - t >= 1900, 'wrong: ' + r.status + ' ' + JSON.stringify(r.j) + ' ' + (Date.now() - t) + 'ms');
    ok(!r.text.includes('secret-link'), 'no link');
  });
  await test('the right code: a session cookie; the sign-in link goes to the server log only, never to the page', async () => {
    jar = '';
    const r = await post('/api/unlock', { code: CODE });
    ok(r.status === 200 && r.j.hasLink === true && r.j.state === 'needs-login', 'unlocked: ' + JSON.stringify(r.j));
    ok(!('authUrl' in r.j) && !r.text.includes(LINK), 'the answer carries no link: ' + r.text);
    ok(/^wbc=/.test(jar) && /HttpOnly/.test(r.h['set-cookie'][0]) && /SameSite=Strict/.test(r.h['set-cookie'][0]), 'cookie: ' + r.h['set-cookie']);
    const s = await req('GET', '/api/state'); ok(s.status === 200 && s.j.hasLink === true && !s.text.includes(LINK), 'state with the cookie, no link in it: ' + s.text);
    const pg = await req('GET', '/'); ok(pg.status === 200 && !pg.text.includes(LINK) && /docker exec witbox witbox net/.test(pg.text), 'the page says where the link is, and does not hold it');
    const js = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(pg.text)?.[1] || ''; ok(js.length > 2000, 'the page has its script'); new (await import('node:vm')).Script(js); // a syntax error here would leave the page blank
    await sleep(2200); ok(log().includes('Tailscale sign-in link') && log().includes(LINK), 'the link is in the server log');
    const other = await req('GET', '/api/state', { cookie: false, headers: { cookie: 'wbc=' + 'A'.repeat(43) } }); ok(other.status === 401, 'a made-up cookie');
    ok(JSON.parse(fs.readFileSync(path.join(D1, 'connect.json'), 'utf8')).fails === 0, 'the count starts over after the right code');
  });
  await test('signed in: the account shows; not done until MagicDNS, HTTPS and the certificate are there', async () => {
    scenario({ state: 'running', backendState: 'Running', ownerLogin: 'owner@example.com', dnsName: 'witbox.tail0000.ts.net', magicDNS: false, certDomains: [], httpsReady: false });
    await sleep(2000);
    let s = (await req('GET', '/api/state')).j;
    ok(s.state === 'running' && s.owner === 'owner@example.com' && !s.hasLink && !s.url && !s.magicDNS && !s.httpsOn, 'running, nothing on yet: ' + JSON.stringify(s));
    ok((await post('/api/done', {})).status === 409, 'Done is refused before HTTPS works');
    scenario({ state: 'running', backendState: 'Running', ownerLogin: 'owner@example.com', dnsName: 'witbox.tail0000.ts.net', magicDNS: true, certDomains: ['witbox.tail0000.ts.net'], httpsReady: false });
    await sleep(1500); s = (await req('GET', '/api/state')).j;
    ok(s.magicDNS && s.httpsOn && !s.httpsReady && !s.url, 'switched on, certificate pending: ' + JSON.stringify(s));
    ok(/access granted to the tailnet owner: owner@example.com/.test(log()), 'the signed-in account became WitBox\'s owner');
  });
  await test('"not my account": signed out, the owner cleared, a new link follows', async () => {
    scenario({ authUrl: LINK + '-2' });
    const r = await post('/api/wrong-account', {});
    ok(r.status === 200, 'answered: ' + r.status);
    await sleep(1500);
    const s = (await req('GET', '/api/state')).j; ok(s.state === 'needs-login' && s.hasLink === true && !('authUrl' in s), 'a new sign-in: ' + JSON.stringify(s));
    await sleep(2200); ok(log().includes(LINK + '-2'), 'the new link is in the server log');
    await sleep(1200); const st = JSON.parse(fs.readFileSync(path.join(D1, 'state.json'), 'utf8')); ok(!(st.settings?.allowedLogins || []).length, 'no owner yet: ' + JSON.stringify(st.settings?.allowedLogins));
  });
  await test('ready: the address, Done closes the page for good', async () => {
    scenario({ state: 'running', backendState: 'Running', ownerLogin: 'me@example.com', dnsName: 'witbox.tail0000.ts.net', magicDNS: true, certDomains: ['witbox.tail0000.ts.net'], httpsReady: true });
    await sleep(2000);
    const s = (await req('GET', '/api/state')).j; ok(s.url === 'https://witbox.tail0000.ts.net' && s.owner === 'me@example.com', 'ready: ' + JSON.stringify(s));
    const d = await post('/api/done', {}); ok(d.status === 200 && d.j.url === s.url, 'done: ' + d.status);
    await sleep(2500); ok(await refused(), 'the port is closed');
    ok(JSON.parse(fs.readFileSync(path.join(D1, 'connect.json'), 'utf8')).done === true, 'recorded');
  });
  await halt();
  await test('after Done it never opens again on this data folder, even with the code still set', async () => {
    await boot(D1, { SETUP_CODE: CODE }); ok(await refused(), 'nothing listens'); ok(/connect step is done/.test(log()), 'the log says so'); await halt();
  });

  // ---- 3. locking
  const D2 = path.join(TMP, 'd2'); scenario({ authUrl: LINK });
  await boot(D2, { SETUP_CODE: CODE });
  await test('5 wrong codes lock the page; the right code no longer helps', async () => {
    jar = '';
    let r; for (let i = 0; i < 5; i++) r = await post('/api/unlock', { code: 'wrong-guess-' + i });
    ok(r.status === 423, 'locked on the 5th: ' + r.status);
    r = await post('/api/unlock', { code: CODE }); ok(r.status === 423 && !r.text.includes('secret-link'), 'the right code after the lock: ' + r.status);
    ok((await req('GET', '/api/state')).status === 423, 'state says locked');
  });
  await test('one guess at a time: parallel guesses are turned away', async () => {
    // (on a fresh folder: the lock above would answer first)
    await halt(); const D3 = path.join(TMP, 'd3'); await boot(D3, { SETUP_CODE: CODE }); jar = '';
    const rs = await Promise.all([1, 2, 3].map((i) => post('/api/unlock', { code: 'parallel-' + i })));
    ok(rs.filter((x) => x.status === 429).length === 2 && rs.filter((x) => x.status === 401).length === 1, rs.map((x) => x.status).join(','));
    await halt();
  });
  await test('a restart with the same code stays locked; a NEW code opens it again', async () => {
    await boot(D2, { SETUP_CODE: CODE }); ok(await refused(), 'same code: still closed'); ok(/locked after too many wrong codes/.test(log()), 'the log says how to open it'); await halt();
    await boot(D2, { SETUP_CODE: CODE + '-new' }); jar = '';
    ok(!(await refused()), 'a new code: open'); await sleep(1500);
    const r = await post('/api/unlock', { code: CODE + '-new' }); ok(r.status === 200 && r.j.hasLink === true, 'the new code works: ' + r.status);
    await halt();
  });
  await test('the default network (system Tailscale) never opens the page', async () => {
    await boot(path.join(TMP, 'd4'), { SETUP_CODE: CODE, NET_MODE: 'system' }); ok(await refused(), 'nothing listens'); await halt();
  });
} catch (e) { fail++; failed.push('start'); console.log('  FAIL ' + (e.stack || e)); }
await halt();
console.log(fail ? `\nFAILED — ${pass}/${pass + fail}\n  ` + failed.join('\n  ') + '\n  log: ' + LOG : `\nALL PASS — ${pass}/${pass}`);
if (!fail) fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
