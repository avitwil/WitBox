// The app's own files: a validator (ETag, "not changed" without the body), compressed copies for a client that reads
// them, and none of that for a bot's file. A server is started on a throw-away data folder; no model is called.
//   node tests/static.test.mjs        WB_TEST_PORT=<port> to choose the port
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..'), PORT = Number(process.env.WB_TEST_PORT || 47955), BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.homedir(), '.cache/wbsf-')), DATA = path.join(TMP, 'd');
let pass = 0, fail = 0; const failed = [];
async function test(name, fn) { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.message || e)); } }
const ok = (v, what) => { if (!v) throw new Error(what); };
// a plain request: fetch() would hide the encoding and decode the body
const get = (p, headers = {}, method = 'GET') => new Promise((res, rej) => { http.request(BASE + p, { method, headers }, (r) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => res({ status: r.statusCode, h: r.headers, body: Buffer.concat(c) })); }).on('error', rej).end(); });

fs.mkdirSync(path.join(DATA, 'bots', 'botA', 'files'), { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.env'), 'PC_BACKEND=containers\nWITBOX_LANG=en\n');
fs.writeFileSync(path.join(DATA, 'state.json'), JSON.stringify({ bots: [{ id: 'botA', name: 'A' }], settings: { language: 'en' } }));
fs.writeFileSync(path.join(DATA, 'bots', 'botA', 'files', 'page.html'), '<p>' + 'a bot wrote this. '.repeat(400) + '</p>');
const proc = spawn(process.execPath, ['--import', path.join(ROOT, 'tests/helpers/fake-pc-register.mjs'), 'index.mjs'], { cwd: path.join(ROOT, 'server'), env: { ...process.env, WITBOX_DATA: DATA, PORT: String(PORT), WITBOX_DEV: '1', PC_BACKEND: 'containers', WITBOX_NO_SCHEDULER: '1', WITBOX_DESK_PORT: String(PORT + 2) }, stdio: ['ignore', fs.openSync(path.join(TMP, 'server.log'), 'w'), fs.openSync(path.join(TMP, 'server.log'), 'a')] });
try {
  let up = false; for (let i = 0; i < 120 && !up; i++) { try { up = (await get('/api/state')).status === 200; } catch {} if (!up) await new Promise((r) => setTimeout(r, 250)); }
  if (!up) throw new Error('the server did not start: ' + fs.readFileSync(path.join(TMP, 'server.log'), 'utf8').slice(-600));
  const file = fs.readFileSync(path.join(ROOT, 'web/views.js'));

  await test('a file of the app carries a validator, and is still asked for every time', async () => {
    const r = await get('/views.js');
    ok(r.status === 200 && r.body.equals(file), 'the file as it is');
    ok(/^W\/"/.test(r.h.etag || '') && r.h['last-modified'], 'ETag and Last-Modified: ' + JSON.stringify(r.h));
    ok(r.h['cache-control'] === 'no-cache', 'no-cache stays, so an update shows at once');
    ok(r.h['content-security-policy'] && r.h['x-content-type-options'] === 'nosniff', 'the same policy headers');
  });
  await test('"not changed" is answered without the body, with the policy headers; another tag gets the file', async () => {
    const tag = (await get('/views.js')).h.etag;
    const r = await get('/views.js', { 'if-none-match': tag });
    ok(r.status === 304 && r.body.length === 0 && r.h.etag === tag && r.h['content-security-policy'], '304: ' + r.status + ' ' + r.body.length);
    const other = await get('/views.js', { 'if-none-match': 'W/"something-else"' });
    ok(other.status === 200 && other.body.equals(file), 'a tag of another version gets the file');
    ok((await get('/', { 'if-none-match': (await get('/')).h.etag })).status === 304, 'the page itself too');
  });
  await test('compressed for a client that reads it — the same bytes, again and again', async () => {
    for (let i = 0; i < 4; i++) {
      const br = await get('/views.js', { 'accept-encoding': 'gzip, deflate, br' });
      ok(br.status === 200 && br.h['content-encoding'] === 'br' && /accept-encoding/i.test(br.h.vary || ''), `br, request ${i + 1}: ${br.status} ${br.h['content-encoding']}`);
      ok(zlib.brotliDecompressSync(br.body).equals(file) && br.body.length < file.length / 2 && Number(br.h['content-length']) === br.body.length, 'br: the same file, smaller');
      const gz = await get('/app.css', { 'accept-encoding': 'gzip' });
      ok(gz.status === 200 && gz.h['content-encoding'] === 'gzip' && zlib.gunzipSync(gz.body).equals(fs.readFileSync(path.join(ROOT, 'web/app.css'))), `gzip, request ${i + 1}`);
    }
    const no = await get('/views.js', { 'accept-encoding': 'br;q=0, identity' });
    ok(no.status === 200 && !no.h['content-encoding'] && no.body.equals(file), 'q=0 means no');
    const head = await get('/views.js', { 'accept-encoding': 'br' }, 'HEAD');
    ok(head.status === 200 && head.body.length === 0 && head.h['content-encoding'] === 'br', 'HEAD: headers only');
  });
  await test('a part of a file is never compressed; pictures are sent as they are', async () => {
    const part = await get('/views.js', { 'accept-encoding': 'br', range: 'bytes=10-109' });
    ok(part.status === 206 && !part.h['content-encoding'] && part.body.equals(file.subarray(10, 110)), 'a range: ' + part.status);
    const png = fs.readdirSync(path.join(ROOT, 'web')).find((n) => n.endsWith('.png'));
    if (png) { const r = await get('/' + png, { 'accept-encoding': 'br, gzip' }); ok(r.status === 200 && !r.h['content-encoding'] && r.h.etag, 'a picture: validator, no compression'); }
  });
  await test('a bot\'s file gets none of this: no validator, no compression, its sandbox policy', async () => {
    const r = await get('/api/bots/botA/view/files/page.html', { 'accept-encoding': 'gzip, br' });
    ok(r.status === 200, 'served: ' + r.status + ' ' + r.body.toString().slice(0, 120));
    ok(!r.h.etag && !r.h['last-modified'] && !r.h['content-encoding'], 'no validator, not compressed: ' + JSON.stringify(r.h));
    ok(/sandbox/.test(r.h['content-security-policy'] || '') && /private/.test(r.h['cache-control'] || ''), 'sandboxed and private');
  });
} catch (e) { fail++; failed.push('start'); console.log('  FAIL ' + (e.message || e)); }
proc.kill('SIGTERM'); await new Promise((r) => { proc.once('exit', r); setTimeout(r, 6000); });
console.log(fail ? `\nFAILED — ${pass}/${pass + fail}\n  ` + failed.join('\n  ') : `\nALL PASS — ${pass}/${pass}`);
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
