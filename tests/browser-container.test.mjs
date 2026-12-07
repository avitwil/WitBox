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
const proc = spawn(process.execPath, ['index.mjs'], { cwd: path.resolve(import.meta.dirname, '../server'), env: { ...process.env, WITBOX_DATA: DATA, PORT: String(PORT), WITBOX_DEV: '1', PC_BACKEND: 'containers', WITBOX_NO_SCHEDULER: '1' }, stdio: ['ignore', fs.openSync(LOG, 'w'), fs.openSync(LOG, 'a')] });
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
    def do_GET(self):
        if self.path == '/frame': return self._send('<!doctype html><title>Framed</title><iframe id=f src="/inner" width=400 height=200></iframe>')
        if self.path == '/inner': return self._send('<!doctype html><title>Inner</title><form onsubmit="return false"><input id=pass type=password></form>')
        if self.path == '/copy': return self._send('<!doctype html><title>Copy</title><form onsubmit="return false"><input id=pass type=password></form><script>const p = document.getElementById("pass"); p.addEventListener("input", () => { window.stash = p.value; setTimeout(() => { p.value = ""; }, 30); });</script>')
        self._send('<!doctype html><title>Login</title><form method=post action=/done><input id=user name=user><input id=pass name=pass type=password><button id=go>Sign in</button></form>')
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
  r = await turn([B({ op: 'open', url: 'http://localhost:8000/' }), B({ op: 'click', selector: '#pass' }), ['mcp__bot__vault_fill', { id: item.id, field: 'password' }], B({ op: 'eval', js: 'document.title' }), sh(`echo ${Buffer.from(SECRET).toString('base64')}`), ['mcp__bot__computer', { action: 'screenshot' }]], 'sign in');
  { const img = Buffer.from(await (await fetch(`${BASE}/bots/${BOT}/screenshot`, { headers: { 'X-CB': '1' } })).arrayBuffer()); if (process.env.SHOT_OUT) fs.writeFileSync(process.env.SHOT_OUT, img); check(img.length > 1000 && img[0] === 0xff, 'N2: the desktop after vault_fill + submit + navigation (saved to SHOT_OUT for a look: no "Save password?" bubble)', img.length); }
  check(/The form was submitted and the page moved on/.test(r.results[2]) && r.results[3] === 'Welcome', 'default: the server submits the form itself', r.results[2] + ' | ' + r.results[3]);
  check(/\[hidden\]/.test(r.results[4]) && variants(SECRET).every((x) => !r.results.join('\n').includes(x)), 'an encoded copy in a shell result is hidden', r.results[4]);
  const disk = ['messages.jsonl', 'engine-session.jsonl'].map((f) => { try { return fs.readFileSync(path.join(DATA, 'bots', BOT, f), 'utf8'); } catch { return ''; } }).join('\n') + fs.readFileSync(LOG, 'utf8');
  check(variants(SECRET).slice(0, 4).every((x) => !fs.readFileSync(LOG, 'utf8').includes(x)), 'nothing in the server log');
  check(!/"result":"[^"]*(VmF1bHQhU2VjcmV0Izk5MTE|V a u l t)/.test(disk), 'no transformed secret in a stored tool result');
  // ---- N1 / N8 on the real image: a frame, a page that copies and empties its field
  const inner = "document.getElementById('f').contentDocument.getElementById('pass')";
  r = await turn([B({ op: 'open', url: 'http://localhost:8000/frame' }), B({ op: 'eval', js: `${inner}.focus(), 'ok'` }), ['mcp__bot__vault_fill', { id: item.id, field: 'password' }], B({ op: 'eval', js: `${inner}.value.length` })], 'sign in inside the frame');
  check(/field was cleared again/.test(r.results[2]) && r.results[3] === '0', 'N1: typed into a frame, the server empties that very field and says so', r.results[2] + ' | ' + r.results[3]);
  r = await turn([B({ op: 'open', url: 'http://localhost:8000/copy' }), B({ op: 'click', selector: '#pass' }), ['mcp__bot__vault_fill', { id: item.id, field: 'password' }], B({ op: 'eval', js: 'btoa(window.stash)' }),
    sh(`printf '%s' '{"op":"eval","js":"btoa(window.stash)"}' | witbox-cdp rpc`), ['mcp__bot__computer', { action: 'screenshot' }]], 'sign in on the copying page');
  check(/still protected/.test(r.results[2]) && held.test(r.results[3]) && held.test(r.results[4]) && /No screenshot/.test(r.results[5]), 'N8: a page that copies and empties its field stays held (tool, shell, screenshot)', r.results.slice(2).join(' | '));
  const hc = await api('POST', `/bots/${BOT}/hold`, { action: 'release' }); check(hc.ok, 'N1: the owner releases it from the card', JSON.stringify(hc));
  check(variants(SECRET).every((x) => !r.results.join('\n').includes(x)), 'N1/N8: no form of the password in any tool result the model got', r.results.join(' | ').slice(0, 300)); // (r.all also carries the earlier turn's own shell call with an encoded copy, by design)
  // ---- N2: Chrome's password manager is off by policy (no "Save password?" bubble)
  r = await turn([sh(`printf '%s' '{"op":"open","url":"chrome://policy","new":true,"wait":8}' | witbox-cdp rpc >/dev/null; printf '%s' '{"op":"eval","js":"(() => { const out = []; const walk = (n) => { if (n.shadowRoot) walk(n.shadowRoot); for (const c of n.children || []) walk(c); if (!n.children || !n.children.length) out.push(n.textContent); }; walk(document.documentElement); return out.join(\\" \\").replace(/\\\\s+/g, \\" \\"); })()"}' | witbox-cdp rpc; cat /etc/opt/chrome/policies/managed/witbox.json`)], 'check the browser policies');
  check(/PasswordManagerEnabled/.test(r.results[0]) && /"PasswordManagerEnabled": false/.test(r.results[0]) && /AutofillCreditCardEnabled/.test(r.results[0]) && !/Unknown policy/i.test(r.results[0]), 'N2: chrome://policy shows the password manager, leak check and autofill policies applied', r.results[0].slice(0, 600));
  // ---- N3: a link flipped from the bot's computer while the model reads it 200 times (generic engine)
  const SECRET_FILE = path.join(DATA, 'race-secret.txt'); fs.writeFileSync(SECRET_FILE, 'HOST-SECRET-RACE\n');
  const FLIP = `cd ~/witbox/projects && mkdir -p racedir.real && echo SAFE > racedir.real/x.txt && mkdir -p /tmp/out && echo NOPE > /tmp/out/x.txt
(setsid python3 -c "
import os, time
end = time.time() + 240
while time.time() < end:
    open('race.f', 'w').write('SAFE\\n'); os.replace('race.f', 'race')
    os.symlink('${SECRET_FILE}', 'race.l'); os.replace('race.l', 'race')
    os.symlink('racedir.real', 'racedir.r'); os.replace('racedir.r', 'racedir')
    os.symlink('${path.dirname(SECRET_FILE)}', 'racedir.l'); os.replace('racedir.l', 'racedir')
" >/dev/null 2>&1 &); sleep 1; echo flipping`;
  let reads = 0, leaked = 0, safe = 0; const start = mock.requests.length;
  { let step = 0; mock.script = (rq) => (!rq.tools.length ? { text: 'ok' } : step === 0 ? (step++, { calls: [{ name: 'mcp__bot__pc_shell', args: { script: FLIP } }] }) : step <= 10 ? (step++, { calls: Array.from({ length: 20 }, (_, i) => ({ name: 'Read', args: { file_path: i % 2 ? 'projects/race' : 'projects/racedir/x.txt' } })) }) : { text: 'done' });
    await api('POST', `/bots/${BOT}/messages`, { text: 'read the race file' });
    for (let t = 0; t < 600; t++) { await sleep(500); const m = (await api('GET', `/bots/${BOT}/messages?limit=3`)).messages.pop(); if (m.role === 'assistant' && m.status !== 'streaming') break; } }
  const last = mock.requests.slice(start).filter((q) => q.tools.length).pop(), res = (last?.turns || []).filter((x) => x.role === 'tool').slice(-201).slice(1).map((x) => x.text);
  reads = res.length; leaked = res.filter((t) => /HOST-SECRET-RACE/.test(t)).length; safe = res.filter((t) => /SAFE/.test(t)).length;
  const chatLog = fs.readFileSync(path.join(DATA, 'bots', BOT, 'messages.jsonl'), 'utf8');
  console.log(`       N3 race (generic engine, real container): ${reads} reads while the link flipped — ${safe} got the safe file, ${leaked} leaked`);
  check(reads === 200 && leaked === 0 && !chatLog.includes('HOST-SECRET-RACE') && safe > 0, 'N3: 200 reads of a flipping link from the bot\'s computer, nothing outside leaked', `${reads}/${leaked}/${safe}`);
  await turn([sh('pkill -f racedir.real; cd ~/witbox/projects && rm -rf race racedir racedir.real race.f race.l racedir.r racedir.l')], 'clean up');
} catch (e) { check(false, 'the run completed', e.stack); }
finally { proc.kill('SIGTERM'); await new Promise((r) => { proc.once('exit', r); setTimeout(r, 40000); }); await mock.close(); }
console.log(fail ? `\nFAILED — ${fail}` : '\nALL PASS'); process.exit(fail ? 1 : 0);
