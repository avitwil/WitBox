// The bug-report relay (site/deploy/report-relay/relay.py): a report becomes one GitHub issue, cleaned twice over.
// The Python relay runs as a child process on a free local port against a stand-in GitHub API written here; nothing
// leaves this machine.      node tests/relay.test.mjs          RELAY_PYTHON=<python3> to choose the interpreter
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const RELAY = path.join(ROOT, 'site/deploy/report-relay/relay.py');
const PY = process.env.RELAY_PYTHON || 'python3';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wbrelay-'));
const TOKEN_FILE = path.join(TMP, 'token'), STATE = path.join(TMP, 'state');
const TOKEN = 'github_pat_TEST' + crypto.randomBytes(24).toString('hex');
const ZW = '\u200b';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0; const failed = [];
async function test(name, fn) { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e && e.stack || e).split('\n').slice(0, 4).join('\n       ')); } }
const ok = (v, what) => { if (!v) throw new Error(what); };
const eq = (a, b, what) => {
  if (a === b) return;
  if (typeof a === 'string' && typeof b === 'string') {
    let i = 0; while (i < a.length && a[i] === b[i]) i++;
    throw new Error(`${what}: differs at ${i}\n  got:      ${JSON.stringify(a.slice(Math.max(0, i - 40), i + 80))}\n  expected: ${JSON.stringify(b.slice(Math.max(0, i - 40), i + 80))}`);
  }
  throw new Error(`${what}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);
};
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

// ---------------------------------------------------------------- the stand-in GitHub API
const gh = { mode: 'ok', delay: 0, labelsFail: false, next: 1, issues: [], labels: [], requests: [], hung: [] };
const GH_PORT = await freePort();
const ghServer = http.createServer((req, res) => {
  const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', async () => {
    const body = Buffer.concat(chunks).toString();
    gh.requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    const send = (s, obj, h = {}) => { res.writeHead(s, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(obj)); };
    if (gh.delay) await sleep(gh.delay);
    const m = req.url.match(/^\/repos\/avitwil\/WitBox\/issues(?:\/(\d+)\/labels)?$/);
    if (!m || req.method !== 'POST') return send(404, { message: 'Not Found' });
    if (m[1]) { gh.labels.push({ number: Number(m[1]), auth: req.headers.authorization, ...JSON.parse(body) }); return gh.labelsFail ? send(403, { message: 'Resource not accessible by personal access token' }) : send(200, []); }
    switch (gh.mode) {
      case '500': return send(500, { message: 'Server Error for ' + req.headers.authorization });
      case 'secondary': return send(403, { message: 'You have exceeded a secondary rate limit.' }, { 'retry-after': '30' });
      case '429': return send(429, { message: 'Too many requests' }, { 'retry-after': '7' });
      case 'hang': gh.hung.push(res); return;
      case 'redirect': res.writeHead(307, { location: `http://127.0.0.1:${GH_PORT}/steal` }); return res.end();
    }
    const n = gh.next++, issue = { number: n, html_url: `https://github.com/avitwil/WitBox/issues/${n}`, auth: req.headers.authorization, headers: req.headers, ...JSON.parse(body) };
    gh.issues.push(issue);
    send(201, { number: n, html_url: issue.html_url, id: 1000 + n });
  });
});
await new Promise((r) => ghServer.listen(GH_PORT, '127.0.0.1', r));

// ---------------------------------------------------------------- the relay
const PORT = await freePort();
let relay = null, relayOut = '';
async function startRelay() {
  const before = relayOut.length;
  relay = spawn(PY, ['-I', '-B', RELAY], { env: { PATH: process.env.PATH, RELAY_PORT: String(PORT), RELAY_TOKEN_FILE: TOKEN_FILE, RELAY_STATE_DIR: STATE, RELAY_GITHUB_API: `http://127.0.0.1:${GH_PORT}`, RELAY_REPO: 'avitwil/WitBox', RELAY_READ_TIMEOUT: '1.5', RELAY_GITHUB_TIMEOUT: '2' }, stdio: ['ignore', 'pipe', 'pipe'] });
  relay.stdout.on('data', (d) => { relayOut += d; }); relay.stderr.on('data', (d) => { relayOut += d; });
  for (let i = 0; i < 100; i++) { if (relayOut.slice(before).includes('event=start')) return; if (relay.exitCode !== null) break; await sleep(50); }
  throw new Error('the relay did not start: ' + relayOut.slice(before));
}
async function stopRelay() { if (!relay || relay.exitCode !== null) return; const p = new Promise((r) => relay.once('exit', r)); relay.kill('SIGTERM'); await p; }
const alive = () => relay && relay.exitCode === null;

const seen = [];   // every answer the relay gave, to check the token never shows
// every test address is a network of its own (the relay counts a /24, and a /16 above it): at most 30 in one /16
let ipN = 0; const nextIp = () => { ipN++; return `${20 + Math.floor(ipN / 30) % 150}.${ipN % 30}.${Math.floor(ipN / 4500)}.7`; };
function post(obj, { ip, headers = {}, method = 'POST', path: p = '/api/report', raw } = {}) {
  const data = raw !== undefined ? Buffer.from(raw) : obj === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(obj));
  const h = { 'content-type': 'application/json', 'content-length': String(data.length), 'x-real-ip': ip || nextIp(), ...headers };
  for (const k of Object.keys(h)) if (h[k] === null) delete h[k];
  return new Promise((res, rej) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: h }, (r) => {
      const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => {
        const text = Buffer.concat(c).toString(); seen.push(JSON.stringify(r.headers) + text);
        let json = null; try { json = JSON.parse(text); } catch {}
        res({ status: r.statusCode, h: r.headers, text, json });
      });
    });
    req.on('error', rej); req.end(data);
  });
}
// a request written by hand on a socket: for lengths that lie and bodies that crawl
function raw(head, parts, { gap = 0 } = {}) {
  return new Promise((res) => {
    const s = net.connect(PORT, '127.0.0.1'); let out = '', done = false;
    const finish = () => { if (done) return; done = true; seen.push(out); res({ status: Number((out.match(/^HTTP\/1\.\d (\d{3})/) || [])[1] || 0), text: out.split('\r\n\r\n').slice(1).join('\r\n\r\n') }); };
    s.on('data', (d) => { out += d; }); s.on('end', finish); s.on('close', finish); s.on('error', finish);
    s.on('connect', async () => { s.write(head); for (const p of parts) { if (done || s.destroyed) break; if (gap) await sleep(gap); try { s.write(p); } catch { break; } } });
  });
}
const headFor = (len, extra = '') => `POST /api/report HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${len}\r\nX-Real-IP: ${nextIp()}\r\n${extra}\r\n`;

const ENV = { version: '1.26.18', os: 'linux', arch: 'x64', node: 'v24.21.0', install: 'docker', backend: 'containers' };
let seq = 0;
const report = (o = {}) => { seq++; return { v: 1, kind: 'incident', title: `Crash number ${seq}`, body: `Steps for case ${seq}`, conversation: [], env: { ...ENV }, count: 1, createdAt: '2026-12-08T10:00:00Z', ...o }; };
const HEADER = (o = {}) => { const e = { ...ENV, ...(o.env || {}) }; return ['**Bug report from a WitBox installation**', '', '| | |', '|---|---|', `| Kind | ${o.kind || 'incident'} |`, `| WitBox version | ${e.version} |`, `| OS | ${e.os} |`, `| Arch | ${e.arch} |`, `| Node | ${e.node} |`, `| Install | ${e.install} |`, `| Backend | ${e.backend} |`, `| Count | ${o.count || 1} |`, `| Created | ${o.createdAt || '2026-12-08T10:00:00Z'} |`, '', '### Report', ''].join('\n') + '\n'; };
const FOOTER = "---\n_Sent with the owner's approval through WitBox's in-app bug report._";
const today = () => new Date().toISOString().slice(0, 10);

fs.writeFileSync(TOKEN_FILE, TOKEN + '\n', { mode: 0o600 });
console.log('relay tests');
try {
  await startRelay();

  await test('starts, says it listens on 127.0.0.1 only, and that a token is present (not what it is)', async () => {
    ok(/event=start listen=127\.0\.0\.1:\d+ repo=avitwil\/WitBox token=present/.test(relayOut), relayOut);
  });

  // ------------------------------------------------------------ the good path
  await test('a good report becomes exactly one issue: title, body, labels, the token in Authorization', async () => {
    const r = await post({ v: 1, kind: 'incident', title: 'App crashes when opening settings', body: 'Steps:\n1. open settings\n2. it crashes', conversation: [{ role: 'user', text: 'open settings' }, { role: 'bot', text: 'Something went wrong.' }], env: { ...ENV }, count: 3, createdAt: '2026-12-08T10:00:00Z' });
    eq(r.status, 200, 'status'); eq(r.text, JSON.stringify({ ok: true, url: 'https://github.com/avitwil/WitBox/issues/1', number: 1 }).replace(/,/g, ', ').replace(/":/g, '": '), 'answer');
    eq(gh.issues.length, 1, 'one issue');
    const i = gh.issues[0];
    eq(i.title, '[report] App crashes when opening settings', 'title');
    eq(i.body, HEADER({ count: 3 }) + 'Steps:\n1. open settings\n2. it crashes\n\n### Conversation\n\n> **User:**\n> open settings\n\n> **Bot:**\n> Something went wrong.\n\n' + FOOTER, 'body');
    eq(i.auth, 'Bearer ' + TOKEN, 'Authorization');
    eq(i.headers['x-github-api-version'], '2022-11-28', 'API version header');
    ok(i.headers['user-agent'] === 'witbox-report-relay', 'user agent');
    eq(Object.keys(i).filter((k) => !['number', 'html_url', 'auth', 'headers'].includes(k)).sort().join(','), 'body,title', 'only a title and a body are sent');
    eq(JSON.stringify(gh.labels), JSON.stringify([{ number: 1, auth: 'Bearer ' + TOKEN, labels: ['user-report', 'v1.26.18'] }]), 'labels');
  });
  await test('a "described" report with no conversation and an empty body', async () => {
    const r = await post(report({ kind: 'described', body: '' }));
    eq(r.status, 200, 'status');
    eq(gh.issues.at(-1).body, HEADER({ kind: 'described' }) + '_(no description)_\n\n' + FOOTER, 'body');
  });

  // ------------------------------------------------------------ switched off
  await test('no token file → 503 with the plain message, GitHub not called', async () => {
    const n = gh.requests.length; fs.rmSync(TOKEN_FILE);
    const r = await post(report());
    eq(r.status, 503, 'status'); eq(r.json.error, 'reports are not being accepted right now', 'message'); eq(gh.requests.length, n, 'no GitHub call');
  });
  await test('an empty token file → 503; putting the token back turns reports on again (no restart)', async () => {
    fs.writeFileSync(TOKEN_FILE, '\n', { mode: 0o600 });
    eq((await post(report())).status, 503, 'empty');
    fs.writeFileSync(TOKEN_FILE, TOKEN + '\n', { mode: 0o600 });
    eq((await post(report())).status, 200, 'back on');
  });

  // ------------------------------------------------------------ validation
  const base = gh.requests.length;
  const big = 'x'.repeat(70 * 1024);
  const cases = [
    ['GET → 405 with Allow: POST', () => post(undefined, { method: 'GET' }), 405, 'only POST'],
    ['PUT → 405', () => post(report(), { method: 'PUT' }), 405, 'only POST'],
    ['DELETE → 405', () => post(undefined, { method: 'DELETE' }), 405, 'only POST'],
    ['another path → 404', () => post(report(), { path: '/api/other' }), 404, 'not found'],
    ['content type text/plain → 415', () => post(report(), { headers: { 'content-type': 'text/plain' } }), 415, 'application/json'],
    ['no content type → 415', () => post(report(), { headers: { 'content-type': null } }), 415, 'application/json'],
    ['JSON in another charset → 415', () => post(report(), { headers: { 'content-type': 'application/json; charset=latin1' } }), 415, 'application/json'],
    ['a body over 64 KB → 413, not read', () => post(null, { raw: JSON.stringify(report({ body: big })) }), 413, 'too large'],
    ['a declared length over 64 KB → 413 at once', () => raw(headFor(65 * 1024 + 1), ['{}']), 413, 'too large'],
    ['a body larger than its declared length → 413', () => { const b = JSON.stringify(report()); return raw(headFor(Buffer.byteLength(b)), [b + 'X'.repeat(5000)]); }, 413, 'larger than its stated length'],
    ['a body that stops short of its length → 408 after the read timeout', () => raw(headFor(500), ['{"v":1,']), 408, 'too slowly'],
    ['a body that trickles in (a byte at a time, within the per-read wait) → 408 at the total deadline', () => raw(headFor(60), Array.from('{"v":1,"kind":"incident","title":"slow","body":"x","env":{}}'), { gap: 120 }), 408, 'too slowly'],
    ['chunked transfer encoding → 411', () => raw('POST /api/report HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n', ['2\r\n{}\r\n0\r\n\r\n']), 411, 'length'],
    ['no length → 411', () => raw('POST /api/report HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n', []), 411, 'length'],
    ['an empty body → 400', () => post(null, { raw: '' }), 400, 'empty'],
    ['bad JSON → 400', () => post(null, { raw: '{"v":1,' + ' '.repeat(10) }), 400, 'not valid JSON'],
    ['not UTF-8 → 400', () => post(null, { raw: Buffer.from([0x7b, 0xff, 0xfe, 0x7d]) }), 400, 'UTF-8'],
    ['nesting 30000 deep → 400, no crash', () => post(null, { raw: '['.repeat(30000) + ']'.repeat(30000) }), 400, ''],
    ['NaN → 400', () => post(null, { raw: JSON.stringify(report()).replace('"count":1', '"count":NaN') }), 400, 'not valid JSON'],
    ['a field twice → 400', () => post(null, { raw: JSON.stringify(report()).replace('{"v":1', '{"v":1,"v":1') }), 400, 'twice'],
    ['a JSON array → 400', () => post([report()]), 400, 'JSON object'],
    ['an unknown top-level field → 400', () => post({ ...report(), email: 'x' }), 400, 'unknown field: email'],
    ['a missing field → 400', () => { const r = report(); delete r.env; return post(r); }, 400, 'missing field: env'],
    ['v as a string → 400', () => post(report({ v: '1' })), 400, 'version'],
    ['v 2 → 400', () => post(report({ v: 2 })), 400, 'version'],
    ['an unknown kind → 400', () => post(report({ kind: 'feature' })), 400, 'kind'],
    ['title not text → 400', () => post(report({ title: 5 })), 400, 'title must be text'],
    ['a title of 121 characters → 400', () => post(report({ title: 'T'.repeat(121) })), 400, 'title is too long'],
    ['a blank title → 400', () => post(report({ title: ' \u0007\n ' })), 400, 'title is empty'],
    ['body null → 400', () => post(report({ body: null })), 400, 'body must be text'],
    ['a body over 40000 characters → 400', () => post(report({ body: 'b'.repeat(40001) })), 400, 'body is too long'],
    ['conversation not a list → 400', () => post(report({ conversation: 'hi' })), 400, 'conversation must be a list'],
    ['41 conversation entries → 400', () => post(report({ conversation: Array.from({ length: 41 }, () => ({ role: 'user', text: 'a' })) })), 400, 'conversation is too long'],
    ['a conversation role that is not user/bot → 400', () => post(report({ conversation: [{ role: 'admin', text: 'x' }] })), 400, 'role'],
    ['a conversation entry with an extra field → 400', () => post(report({ conversation: [{ role: 'user', text: 'x', at: 1 }] })), 400, 'exactly'],
    ['env not an object → 400', () => post(report({ env: 'linux' })), 400, 'env must be an object'],
    ['env with an unknown field → 400', () => post(report({ env: { ...ENV, host: 'x' } })), 400, 'unknown env field: host'],
    ['env with a field missing → 400', () => { const e = { ...ENV }; delete e.node; return post(report({ env: e })); }, 400, 'missing env field: node'],
    ['env field not text → 400', () => post(report({ env: { ...ENV, os: 1 } })), 400, 'env.os must be text'],
    ['env field too long → 400', () => post(report({ env: { ...ENV, os: 'o'.repeat(65) } })), 400, 'env.os is too long'],
    ['version 1.2 → 400', () => post(report({ env: { ...ENV, version: '1.2' } })), 400, 'env.version'],
    ['version 1.2.3-beta → 400', () => post(report({ env: { ...ENV, version: '1.2.3-beta' } })), 400, 'env.version'],
    ['count 0 → 400', () => post(report({ count: 0 })), 400, 'count'],
    ['count "1" → 400', () => post(report({ count: '1' })), 400, 'count'],
    ['count true → 400', () => post(report({ count: true })), 400, 'count'],
    ['count 1.5 → 400', () => post(report({ count: 1.5 })), 400, 'count'],
    ['createdAt "yesterday" → 400', () => post(report({ createdAt: 'yesterday' })), 400, 'createdAt'],
    ['createdAt month 13 → 400', () => post(report({ createdAt: '2026-13-01T00:00:00Z' })), 400, 'createdAt'],
  ];
  for (const [name, run, status, msg] of cases) {
    await test('validation: ' + name, async () => {
      const r = await run();
      eq(r.status, status, 'status (' + r.text.slice(0, 120) + ')');
      if (msg) ok((r.json ? r.json.error : r.text).includes(msg), 'message: ' + r.text.slice(0, 200));
      if (status === 405) ok(!r.h || r.h.allow === 'POST', 'Allow header');
    });
  }
  await test('validation: none of the refused requests reached GitHub, and the relay is still up', async () => {
    eq(gh.requests.length, base, 'GitHub calls'); ok(alive(), 'relay running');
    eq((await post(report())).status, 200, 'a good report after them');
  });

  // ------------------------------------------------------------ HTTPS only (nginx sets X-Forwarded-Proto)
  await test('X-Forwarded-Proto http → 403 "must be sent over HTTPS", GitHub not called', async () => {
    const n = gh.requests.length;
    for (const proto of ['http', 'HTTP', '', 'https, http']) {
      const r = await post(report(), { headers: { 'x-forwarded-proto': proto } });
      eq(r.status, 403, 'status for ' + JSON.stringify(proto)); eq(r.json.error, 'reports must be sent over HTTPS', 'message');
    }
    eq(gh.requests.length, n, 'no GitHub call');
  });
  await test('X-Forwarded-Proto given twice (https and http) → 403', async () => {
    const b = JSON.stringify(report());
    const r = await raw(headFor(Buffer.byteLength(b), 'X-Forwarded-Proto: https\r\nX-Forwarded-Proto: http\r\n'), [b]);
    eq(r.status, 403, 'status');
  });
  await test('X-Forwarded-Proto https → accepted; without the header (direct local call) → accepted', async () => {
    eq((await post(report(), { headers: { 'x-forwarded-proto': 'https' } })).status, 200, 'https');
    eq((await post(report())).status, 200, 'no header');
  });

  // ------------------------------------------------------------ cleaning
  await test('cleaning: personal data and secrets are replaced; mentions, references, HTML, links and images are inert (exact body)', async () => {
    const body = [
      'Contact: avi.twil@example.com, +972 54-123-4567',
      'Hosts: 192.168.1.20, 2001:db8::1, fe80::1ff:fe23:4567:890a, 00:1A:2B:3C:4D:5E, mybox.tail1234.ts.net',
      'Auth: Bearer abcDEF123456789xyz; jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl',
      'Keys: ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123 github_pat_11ABCDEFG0123456789_abcdefghijk sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUV sk-proj-ABCDEFGHIJKLMNOPQRST xai-ABCDEFGHIJKLMNOPQRST AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ0123456',
      'Runs: 0123456789abcdef0123456789abcdef0123 QWxhZGRpbjpvcGVuIHNlc2FtZQ0123456789ABCDEFxyz== password=hunter22',
      'Paths: /home/avi/.config/witbox /Users/dana/Library C:\\Users\\avi\\AppData',
      'Kept: 1.26.18 2026-12-08 12:30:45 node_modules/express/lib/router/index.js',
      'Hi @avitwil, see #12 and avitwil/WitBox#3 and GH-4',
      '<script>alert(1)</script> <img src=x onerror=y> <!-- c --> <https://evil.example>',
      '![pic](https://evil.example/x.png) [click](http://evil.example/a?b=1) www.evil.example.',
      '[ref]: https://evil.example',
      'Tricks: &#64;user \\@user a\u200bb \u202Eevil',
    ].join('\n');
    const r = await post(report({ title: 'Crash for bob@example.com, ping @admin about #7', body, conversation: [{ role: 'user', text: 'my box 10.0.0.7 at http://10.0.0.7:3000/x\n<b>bold</b> @someone' }, { role: 'bot', text: 'ok' }], env: { ...ENV, install: 'host /home/avi/witbox' } }));
    eq(r.status, 200, 'status ' + r.text);
    const i = gh.issues.at(-1);
    eq(i.title, `[report] Crash for <email>, ping @${ZW}admin about #${ZW}7`, 'title');
    const expected = HEADER({ env: { install: 'host ~/witbox' } }) + [
      'Contact: &lt;email&gt;, &lt;phone&gt;',
      'Hosts: &lt;ip&gt;, &lt;ip&gt;, &lt;ip&gt;, &lt;mac&gt;, &lt;tailnet-host&gt;',
      'Auth: Bearer &lt;token&gt;; jwt &lt;jwt&gt;',
      'Keys: &lt;github-token&gt; &lt;github-token&gt; &lt;api-key&gt; &lt;api-key&gt; &lt;api-key&gt; &lt;api-key&gt;',
      'Runs: &lt;hex&gt; &lt;secret&gt; password=&lt;secret&gt;',
      'Paths: ~/.config/witbox ~/Library ~\\\\AppData',
      'Kept: 1.26.18 2026-12-08 12:30:45 node_modules/express/lib/router/index.js',
      `Hi @${ZW}avitwil, see #${ZW}12 and avitwil/WitBox#${ZW}3 and GH${ZW}-4`,
      '&lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=y&gt; &lt;!-- c --&gt; &lt;`https://evil.example`&gt;',
      `!${ZW}[pic]${ZW}(\`https://evil.example/x.png\`) [click]${ZW}(\`http://evil.example/a?b=1\`) \`www.evil.example\`.`,
      `[ref]${ZW}: \`https://evil.example\``,
      `Tricks: &amp;#${ZW}64;user \\\\@${ZW}user ab evil`,
      '', '### Conversation', '',
      '> **User:**', '> my box &lt;ip&gt; at `http://<ip>:3000/x`', `> &lt;b&gt;bold&lt;/b&gt; @${ZW}someone`, '',
      '> **Bot:**', '> ok', '', FOOTER].join('\n');
    eq(i.body, expected, 'body');
    for (const secret of ['avi.twil', 'example.com,', '192.168', 'db8', '1A:2B', 'tail1234', 'abcDEF1234', 'eyJ', 'ghp_', 'github_pat_11', 'sk-ant', 'sk-proj', 'xai-', 'AIza', '0123456789abcdef', 'QWxh', 'hunter22', '/home/avi', 'dana', 'Users\\avi', '54-123', '10.0.0.7', '<script', '<img', '<b>'])
      ok(!(i.title + i.body).includes(secret), 'still there: ' + secret);
  });
  await test('cleaning: code blocks are re-fenced by the relay (any ``` or ~~~), kept verbatim inside, and always closed', async () => {
    const r = await post(report({ body: 'before <b>\n~~~js\n<b>@x #5</b> `tick` ```\n~~~\nafter @y\n```html\n<script>open()</script>' }));
    eq(r.status, 200, 'status');
    eq(gh.issues.at(-1).body, HEADER() + 'before &lt;b&gt;\n````js\n<b>@x #5</b> `tick` ```\n````\nafter @' + ZW + 'y\n```\n<script>open()</script>\n```\n\n' + FOOTER, 'body');
  });
  await test('cleaning: a URL is wrapped in more backticks than the text uses, so user backticks cannot pair with ours', async () => {
    const r = await post(report({ body: 'a `x http://evil.example y` and `` z http://two.example' }));
    eq(r.status, 200, 'status');
    eq(gh.issues.at(-1).body, HEADER() + 'a `x ```http://evil.example``` y` and `` z ```http://two.example```\n\n' + FOOTER, 'body');
  });
  await test('cleaning: long lines and many lines are capped (and a cut code block is closed)', async () => {
    const lines = ['L'.repeat(1500), '```', ...Array.from({ length: 450 }, (_, k) => 'row ' + k)];
    const r = await post(report({ body: lines.join('\n') }));
    eq(r.status, 200, 'status');
    const b = gh.issues.at(-1).body, rep = b.slice(HEADER().length, b.indexOf('\n\n' + FOOTER)).split('\n');
    eq(rep[0], 'L'.repeat(1000) + ' …', 'first line capped');
    eq(rep.length, 402, 'lines kept: 400 + a closing fence + the note');
    eq(rep.at(-2), '```', 'the code block is closed'); eq(rep.at(-1), '_(cut: the report was longer)_', 'the note');
    ok(b.length < 65536, 'fits in a GitHub issue');
  });

  // ------------------------------------------------------------ dedupe
  let dupUrl;
  await test('dedupe: the same title and body again → 200 with the existing issue, nothing new opened', async () => {
    const a = report(); const r1 = await post(a); eq(r1.status, 200, 'first');
    const n = gh.issues.length, calls = gh.requests.length;
    const r2 = await post({ ...a, count: 9, env: { ...ENV, os: 'darwin' } });
    eq(r2.status, 200, 'second'); eq(r2.json.url, r1.json.url, 'same url'); eq(r2.json.number, r1.json.number, 'same number');
    eq(gh.issues.length, n, 'no new issue'); eq(gh.requests.length, calls, 'GitHub not called');
    const r3 = await post({ ...a, body: a.body + '!' }); eq(r3.status, 200, 'a different body'); ok(r3.json.number !== r1.json.number, 'a new issue');
    dupUrl = { report: a, url: r1.json.url };
  });

  // ------------------------------------------------------------ limits
  await test('per client: 5 reports an hour from one address, the 6th → 429 with Retry-After; another address still passes', async () => {
    const ip = '203.0.113.5';
    for (let k = 0; k < 5; k++) eq((await post(report(), { ip })).status, 200, 'report ' + (k + 1));
    const r = await post(report(), { ip });
    eq(r.status, 429, 'the 6th'); ok(/from this address/.test(r.json.error), r.text);
    const ra = Number(r.h['retry-after']); ok(ra >= 3500 && ra <= 3601, 'Retry-After ' + ra);
    eq((await post(report(), { ip: '203.0.113.6' })).status, 429, 'another address of the same network (/24) is the same client');
    eq((await post(report(), { ip: '203.0.114.6' })).status, 200, 'another network');
  });
  await test('per client: the count survives a restart of the relay', async () => {
    const ip = '203.0.115.7';
    for (let k = 0; k < 5; k++) eq((await post(report(), { ip })).status, 200, 'report ' + (k + 1));
    await stopRelay(); await startRelay();
    eq((await post(report(), { ip })).status, 429, 'still limited after the restart');
    eq((await post(dupUrl.report)).json.url, dupUrl.url, 'dedupe also survives the restart');
  });
  await test('per client: 15 a day (earlier reports in the state file, 2-20 hours old) → the 16th of the day is refused', async () => {
    await stopRelay();
    const ip = '198.51.100.9', st = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'));
    const h = crypto.createHash('sha256').update(st.salts[today()] + 'net:198.51.100.0/24').digest('hex').slice(0, 32);
    const now = Date.now() / 1000; st.clients[h] = Array.from({ length: 13 }, (_, k) => now - 7200 - k * 4000);
    fs.writeFileSync(path.join(STATE, 'state.json'), JSON.stringify(st));
    await startRelay();
    eq((await post(report(), { ip })).status, 200, '14th'); eq((await post(report(), { ip })).status, 200, '15th');
    const r = await post(report(), { ip }); eq(r.status, 429, '16th'); ok(/today/.test(r.json.error), r.text);
  });
  await test('the state file holds no address: only salted hashes, the salt per day', async () => {
    const s = fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'), st = JSON.parse(s);
    for (const ip of ['203.0.113.5', '203.0.113.7', '198.51.100.9', '10.1.']) ok(!s.includes(ip), 'address in the state: ' + ip);
    ok(Object.keys(st.salts).every((d) => /^\d{4}-\d\d-\d\d$/.test(d)) && Object.keys(st.salts).length <= 2, 'salts: ' + Object.keys(st.salts));
    ok(Object.keys(st.clients).every((k) => /^[0-9a-f]{32}$/.test(k)), 'client keys are hashes');
    eq((fs.statSync(path.join(STATE, 'state.json')).mode & 0o777).toString(8), '600', 'file mode');
  });

  // ------------------------------------------------------------ GitHub failing
  await test('GitHub 500 → 502 plain message; the error is logged without the token; a failure does not use up the address\'s quota', async () => {
    gh.mode = '500'; const ip = '203.0.116.50', before = relayOut.length;
    for (let k = 0; k < 6; k++) { const r = await post(report(), { ip }); eq(r.status, 502, 'status'); eq(r.json.error, 'the report could not be filed right now', 'message'); }
    ok(/github_status=500 message=Server_Error_for_Bearer_<token>/.test(relayOut.slice(before)), 'logged: ' + relayOut.slice(before, before + 300));
    gh.mode = 'ok';
    eq((await post(report(), { ip })).status, 200, 'the same address can still report');
  });
  await test('GitHub secondary rate limit (403 + Retry-After) → 503 with Retry-After', async () => {
    gh.mode = 'secondary'; const r = await post(report()); gh.mode = 'ok';
    eq(r.status, 503, 'status'); eq(r.h['retry-after'], '30', 'Retry-After'); ok(/try again later/.test(r.json.error), r.text);
  });
  await test('GitHub 429 → 503', async () => {
    gh.mode = '429'; const r = await post(report()); gh.mode = 'ok';
    eq(r.status, 503, 'status'); eq(r.h['retry-after'], '7', 'Retry-After');
  });
  await test('GitHub not answering → 502 after the timeout, no crash', async () => {
    gh.mode = 'hang'; const t = Date.now(); const r = await post(report()); gh.mode = 'ok';
    eq(r.status, 502, 'status'); ok(Date.now() - t < 6000, 'took ' + (Date.now() - t)); ok(alive(), 'relay running');
  });
  await test('GitHub answering with a redirect → 502, and the redirect is not followed (the token stays put)', async () => {
    gh.mode = 'redirect'; const r = await post(report()); gh.mode = 'ok';
    eq(r.status, 502, 'status'); ok(!gh.requests.some((q) => q.url === '/steal'), 'followed the redirect');
  });
  await test('adding labels fails → the issue is still filed (200)', async () => {
    gh.labelsFail = true; const n = gh.issues.length; const r = await post(report()); gh.labelsFail = false;
    eq(r.status, 200, 'status'); eq(gh.issues.length, n + 1, 'issue opened'); ok(/event=labels-not-added github_status=403/.test(relayOut), 'logged');
  });

  // ------------------------------------------------------------ concurrency
  await test('12 reports at once → 12 issues, all different', async () => {
    const n = gh.issues.length; gh.delay = 150;
    const rs = await Promise.all(Array.from({ length: 12 }, () => post(report())));
    gh.delay = 0;
    ok(rs.every((r) => r.status === 200), 'statuses ' + rs.map((r) => r.status));
    eq(new Set(rs.map((r) => r.json.number)).size, 12, 'distinct issues'); eq(gh.issues.length, n + 12, 'issues opened');
  });
  await test('the same report 6 times at once (from 6 addresses) → one issue, all six get its url', async () => {
    const n = gh.issues.length, a = report(); gh.delay = 300;
    const rs = await Promise.all(Array.from({ length: 6 }, () => post(a)));
    gh.delay = 0;
    ok(rs.every((r) => r.status === 200), 'statuses ' + rs.map((r) => r.status + r.text));
    eq(new Set(rs.map((r) => r.json.url)).size, 1, 'one url'); eq(gh.issues.length, n + 1, 'one issue');
  });

  await test('one person with many addresses: an IPv6 /64 is one client, and a wider network (/48, /16) files 40 a day at most', async () => {
    // rotating addresses inside one /64: the 6th is refused like the 6th from one address
    for (let k = 0; k < 5; k++) eq((await post(report(), { ip: `2001:db8:1:2::${k + 1}` })).status, 200, 'report ' + (k + 1));
    const r = await post(report(), { ip: '2001:db8:1:2:aaaa:bbbb:cccc:dddd' }); eq(r.status, 429, 'the 6th, from a new address of the same /64'); ok(/from this address/.test(r.json.error), r.text);
    eq((await post(report(), { ip: '::ffff:203.0.113.99' })).status, 429, 'an IPv4 address written as IPv6 is the same IPv4 network');
    // rotating /64s inside one /48: 5 each, and the network as a whole stops at 40
    let okN = 5, last = null;
    for (let n = 3; n < 20 && okN < 45; n++) for (let k = 0; k < 5; k++) { last = await post(report(), { ip: `2001:db8:1:${n.toString(16)}::${k + 1}` }); if (last.status === 200) okN++; else break; }
    eq(okN, 40, 'reports taken from one /48'); eq(last.status, 429, 'then refused'); ok(/from this network today/.test(last.json.error), last.text);
    ok(Number(last.h['retry-after']) > 80000, 'until tomorrow: ' + last.h['retry-after']);
    eq((await post(report(), { ip: '2001:db8:2:1::1' })).status, 200, 'another /48 is not held by it');
    // the same for IPv4: many /24s of one /16
    let v4 = 0, r4 = null;
    for (let n = 0; n < 60; n++) { r4 = await post(report(), { ip: `192.88.${n}.1` }); if (r4.status === 200) v4++; else break; }
    eq(v4, 40, 'reports taken from one /16'); ok(/from this network today/.test(r4.json.error), r4.text);
    const st = fs.readFileSync(path.join(STATE, 'state.json'), 'utf8'); ok(!/2001:db8|192\.88\./.test(st), 'the state file still holds no address or network');
  });

  // ------------------------------------------------------------ the global limit (last: it closes the relay for the day)
  await test('global: 200 issues a day in all, then 429 for everyone; still so after a restart', async () => {
    let k = 0;
    while (gh.issues.length < 200) {
      const batch = Math.min(10, 200 - gh.issues.length);
      const rs = await Promise.all(Array.from({ length: batch }, () => post(report(), { ip: `${170 + Math.floor(k / 30)}.${k % 30}.${k++ % 4}.9` })));
      ok(rs.every((r) => r.status === 200), 'filling: ' + rs.map((r) => r.status + ' ' + r.text).find((x) => !x.startsWith('200')));
    }
    eq(gh.issues.length, 200, 'issues filed');
    const r = await post(report(), { ip: '192.0.2.200' });
    eq(r.status, 429, 'the 201st'); eq(r.json.error, 'too many reports today; try again later', 'message');
    await stopRelay(); await startRelay();
    eq((await post(report(), { ip: '192.0.2.201' })).status, 429, 'after the restart');
    eq(gh.issues.length, 200, 'nothing more filed');
  });

  // ------------------------------------------------------------ what never leaks
  await test('the token appears in no answer and nowhere in the relay\'s output; the log has no body and no address', async () => {
    ok(!seen.some((s) => s.includes(TOKEN)), 'an answer carried the token');
    ok(!relayOut.includes(TOKEN), 'the output carried the token');
    for (const s of ['open settings', 'Steps for case', 'avi.twil', '203.0.113.5', '198.51.100.9', '10.1.0.', 'Crash number']) ok(!relayOut.includes(s), 'in the log: ' + s);
    ok(relayOut.split('\n').filter((l) => / status=\d{3} outcome=/.test(l)).length >= seen.length - 5, 'one line per request');
    ok(/status=200 outcome=filed kind=incident version=1\.26\.18 bytes=\d+ title=\d+ body=\d+ turns=\d+ ms=\d+/.test(relayOut), 'line format');
  });
  // ------------------------------------------------------------ the live nginx site file (nginx_site_edit.py)
  const EDIT = path.join(ROOT, 'site/deploy/report-relay/nginx_site_edit.py');
  const runEdit = (text, ...args) => { const f = path.join(TMP, 'site-' + crypto.randomBytes(4).toString('hex')); fs.writeFileSync(f, text); const r = spawnSync(PY, ['-I', '-B', EDIT, f, ...args], { encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr, text: fs.readFileSync(f, 'utf8') }; };
  const CERTBOT = [
    'server {', '    server_name witbox.avitwil.io;', '    root /var/www/witbox;', '    add_header X-Frame-Options DENY always;', '', '    listen [::]:443 ssl ipv6only=on; # managed by Certbot', '    listen 443 ssl; # managed by Certbot', '    ssl_certificate /etc/letsencrypt/live/witbox.avitwil.io/fullchain.pem; # managed by Certbot', '}',
    'server {', '    if ($host = witbox.avitwil.io) {', '        return 301 https://$host$request_uri;', '    } # managed by Certbot', '', '    listen 80;', '    server_name witbox.avitwil.io;', '    return 404; # managed by Certbot', '}', ''].join('\n');
  const INC = 'include /etc/nginx/snippets/witbox-report-relay.conf;';
  const GUARD = ['    # witbox report relay: a report sent in clear is refused here, never redirected or proxied', '    if ($uri = /api/report) { break; }', '    location = /api/report { access_log off; default_type application/json; return 403 \'{"error":"reports must be sent over HTTPS"}\'; }'];
  await test('site file: the relay goes in the HTTPS block only, port 80 answers /api/report with 403 before Certbot\'s redirect, HSTS added once; TLS lines untouched (exact file)', async () => {
    const r = runEdit(CERTBOT); eq(r.code, 0, 'exit ' + r.out);
    const L = CERTBOT.split('\n');
    eq(r.text, ['server {', '    ' + INC + '   # witbox report relay (HTTPS only)', '    add_header Strict-Transport-Security "max-age=31536000" always;', ...L.slice(1, 10), ...GUARD, ...L.slice(10)].join('\n'), 'file');
    const again = runEdit(r.text); eq(again.text, r.text, 'a second run changes nothing'); ok(/already up to date/.test(again.out), again.out);
  });
  await test('site file: HSTS already sent (in the file, or elsewhere in nginx) is not added again; a stray include in the port-80 block is removed', async () => {
    const withHsts = CERTBOT.replace('    add_header X-Frame', '    add_header Strict-Transport-Security "max-age=63072000" always;\n    add_header X-Frame');
    eq(runEdit(withHsts).text.match(/strict-transport-security/gi).length, 1, 'once (in the file)');
    ok(!/Strict-Transport/.test(runEdit(CERTBOT, '--hsts-elsewhere').text), 'not added when sent elsewhere');
    const stray = CERTBOT.replace('    listen 80;', '    ' + INC + '\n    listen 80;');
    const t = runEdit(stray).text, plain = t.slice(t.lastIndexOf('server {'));
    ok(!plain.includes(INC), 'include left in the port-80 block'); eq(t.split(INC).length - 1, 1, 'one include, in the HTTPS block');
  });
  await test('site file: no HTTPS block → exit 2 and the file is left as it was', async () => {
    const only80 = CERTBOT.slice(CERTBOT.lastIndexOf('server {'));
    const r = runEdit(only80); eq(r.code, 2, 'exit'); eq(r.text, only80, 'unchanged'); ok(/run certbot first/.test(r.out), r.out);
  });
  await test('site file: the repository\'s nginx-witbox.conf is already in the final shape (the editor changes nothing)', async () => {
    const repo = fs.readFileSync(path.join(ROOT, 'site/deploy/nginx-witbox.conf'), 'utf8');
    eq(runEdit(repo).text, repo, 'unchanged');
  });
} finally {
  await stopRelay();
  for (const r of gh.hung) r.destroy();
  ghServer.close();
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('failed: ' + failed.join(' | ')); process.exitCode = 1; }
