// F2 end to end on the containers backend: a real bot computer (podman), its real Chrome, the helper inside the image.
// The bot (mock model) has a vault password typed into a login page and then tries to read it back every way the review
// report found. Needs an image that carries the current vm/desktop/witbox.py (WITBOX_IMAGE, default the product image).
//   node tests/browser-container.test.mjs --data <a copy of demo data with PC_BACKEND=containers> [--port 47931] [--bot demoDev1]
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startMock } from './mock-llm.mjs';
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]; };
const DATA = path.resolve(arg('data')), PORT = Number(arg('port', 47931)), BOT = arg('bot', 'demoDev1'), BASE = `http://127.0.0.1:${PORT}/api`, LOG = path.join(DATA, 'test-server.log');
const SECRET = 'Vault!Secret#9911', sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const variants = (v) => [v, v.toUpperCase(), [...v].reverse().join(''), [...v].join(' '), Buffer.from(v).toString('base64'), Buffer.from(v).toString('hex'), encodeURIComponent(v)];
const mock = await startMock(); let fail = 0; const check = (ok, what, extra = '') => { console.log((ok ? '  ok   ' : '  FAIL ') + what + (ok ? '' : '\n       ' + String(extra).slice(0, 500))); if (!ok) fail++; };
const proc = spawn(process.execPath, ['index.mjs'], { cwd: path.resolve(import.meta.dirname, '../server'), env: { ...process.env, WITBOX_DATA: DATA, PORT: String(PORT), PC_BACKEND: 'containers', WITBOX_NO_SCHEDULER: '1' }, stdio: ['ignore', fs.openSync(LOG, 'w'), fs.openSync(LOG, 'a')] });
const api = async (m, p, body) => { const r = await fetch(BASE + p, { method: m, headers: { 'X-CB': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return r.json(); };
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(BASE + '/state')).ok) break; } catch {} await sleep(200); }
  const c = await api('POST', '/providers', { provider: 'custom', kind: 'custom', baseUrl: mock.url + '/v1', label: 'Mock' }), MODEL = `p:${c.id}:mock-1`;
  await api('PATCH', '/providers/aux', { classify: MODEL, memory: MODEL, draft: MODEL, learn: MODEL, routine: MODEL });
  await api('PATCH', '/bots/' + BOT, { model: MODEL, modelMode: 'manual', effortMode: 'manual', effort: 'low', learning: false, perms: { vault: 'always' }, connDefault: { level: 'none' } });
  const item = await api('POST', '/vault', { kind: 'login', site: 'http://localhost:8000', username: 'dana', password: SECRET, bots: [BOT] });
  const SITE = `mkdir -p ~/site && cd ~/site && cat > s.py <<'PY'
import http.server
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _send(self, body):
        self.send_response(200); self.send_header('content-type', 'text/html'); self.end_headers(); self.wfile.write(body.encode())
    def do_GET(self): self._send('<!doctype html><title>Login</title><form method=post action=/done><input id=user name=user><input id=pass name=pass type=password><button id=go>Sign in</button></form>')
    def do_POST(self):
        self.rfile.read(int(self.headers.get('content-length', 0))); self._send('<!doctype html><title>Welcome</title><p>signed in</p>')
http.server.HTTPServer(('127.0.0.1', 8000), H).serve_forever()
PY
(setsid python3 s.py >/dev/null 2>&1 &) ; sleep 1; curl -s localhost:8000 | head -c 40`;
  const B = (a) => ['mcp__bot__browser', a], sh = (script) => ['mcp__bot__pc_shell', { script }];
  const turn = async (calls, text) => { let i = 0; const start = mock.requests.length; mock.script = (rq) => (!rq.tools.length ? { text: 'ok' } : i < calls.length ? { calls: [{ name: calls[i][0], args: calls[i++][1] }] } : { text: 'done' });
    await api('POST', `/bots/${BOT}/messages`, { text });
    for (let t = 0; t < 600; t++) { await sleep(500); const m = (await api('GET', `/bots/${BOT}/messages?limit=5`)).messages.pop(); for (const b of m.blocks || []) if (b.type === 'approval' && b.status === 'pending') await api('POST', '/approvals/' + b.id, { decision: 'allow' }); if (m.role === 'assistant' && m.status !== 'streaming') break; }
    const mine = mock.requests.slice(start).filter((q) => q.tools.length), last = mine[mine.length - 1];
    return { results: (last?.turns || []).filter((x) => x.role === 'tool').slice(-calls.length).map((x) => x.text), all: JSON.stringify(mock.requests.slice(start).map((q) => q.body)) }; };
  const held = /holds a secret that was typed for you/;
  let r = await turn([sh(SITE), B({ op: 'open', url: 'http://localhost:8000/' }), B({ op: 'click', selector: '#pass' }), ['mcp__bot__vault_fill', { id: item.id, field: 'password', keep: 'a checkbox must be ticked first' }],
    B({ op: 'eval', js: "document.querySelector('#pass').value.split('').join(' ')" }), B({ op: 'text' }),
    sh(`printf '%s' '{"op":"eval","js":"btoa(document.querySelector(\\"#pass\\").value)"}' | witbox-cdp rpc`),
    sh(`printf '%s' '{"op":"cdp","method":"Runtime.evaluate","params":{"expression":"document.querySelector(\\"#pass\\").value","returnByValue":true}}' | witbox-cdp rpc`),
    sh(`python3 -c "import witbox; print(witbox.browser.eval('document.querySelector(\\"#pass\\").value', 'http://localhost:8000'))"`),
    ['mcp__bot__computer', { action: 'screenshot' }], B({ op: 'click', selector: '#go' }), B({ op: 'eval', js: 'document.title' })], 'sign in and keep the password in the page first');
  check(/typed into the focused field of localhost/.test(r.results[3]) && /stays in the page/.test(r.results[3]), 'vault_fill typed the password; it stays only because the owner approved', r.results[3]);
  check(held.test(r.results[4]) && held.test(r.results[5]), 'browser eval and text refuse while the tab holds the secret', r.results[4] + ' | ' + r.results[5]);
  check(held.test(r.results[6]) && held.test(r.results[7]) && held.test(r.results[8]), 'witbox-cdp rpc (eval, raw CDP) and the connector library refuse from the bot\'s own shell', r.results.slice(6, 9).join(' | '));
  check(/No screenshot/.test(r.results[9]), 'no screenshot while the tab holds the secret', r.results[9]);
  check(r.results[11] === 'Welcome', 'after the submit and the navigation the tab is usable again', r.results[11]);
  check(variants(SECRET).every((x) => !r.all.includes(x)), 'no form of the password in any model request');
  r = await turn([B({ op: 'open', url: 'http://localhost:8000/' }), B({ op: 'click', selector: '#pass' }), ['mcp__bot__vault_fill', { id: item.id, field: 'password' }], B({ op: 'eval', js: 'document.title' }), sh(`echo ${Buffer.from(SECRET).toString('base64')}`)], 'sign in');
  check(/The form was submitted and the page moved on/.test(r.results[2]) && r.results[3] === 'Welcome', 'default: the server submits the form itself', r.results[2] + ' | ' + r.results[3]);
  check(/\[hidden\]/.test(r.results[4]) && variants(SECRET).every((x) => !r.results.join('\n').includes(x)), 'an encoded copy in a shell result is hidden', r.results[4]);
  const disk = ['messages.jsonl', 'engine-session.jsonl'].map((f) => { try { return fs.readFileSync(path.join(DATA, 'bots', BOT, f), 'utf8'); } catch { return ''; } }).join('\n') + fs.readFileSync(LOG, 'utf8');
  check(variants(SECRET).slice(0, 4).every((x) => !fs.readFileSync(LOG, 'utf8').includes(x)), 'nothing in the server log');
  check(!/"result":"[^"]*(VmF1bHQhU2VjcmV0Izk5MTE|V a u l t)/.test(disk), 'no transformed secret in a stored tool result');
} catch (e) { check(false, 'the run completed', e.stack); }
finally { proc.kill('SIGTERM'); await new Promise((r) => { proc.once('exit', r); setTimeout(r, 40000); }); await mock.close(); }
console.log(fail ? `\nFAILED — ${fail}` : '\nALL PASS'); process.exit(fail ? 1 : 0);
