// The server as a whole, started for real on a throw-away data folder (port 47935, mock model, nothing billed):
// what it serves and with which headers, what it refuses to store, and what survives being stopped or fed a broken
// state file. Reproductions of the 1.18 findings F3, F4, F8, F11, F13, F14, F18, F21, F23, F24, F27.
//   node tests/server.test.mjs [--only name-part]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { startMock } from './mock-llm.mjs';

const ROOT = path.resolve(import.meta.dirname, '..'), PORT = Number(process.env.WB_TEST_PORT || 47935), CDP = PORT + 1, BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.homedir(), '.cache/wbsrv-')), DATA = path.join(TMP, 'd'), LOG = path.join(TMP, 'server.log');
const CHROME = [process.env.CHROME_BIN, path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell')].find((f) => f && fs.existsSync(f));
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mock = await startMock();
let pass = 0, fail = 0, skipped = 0; const failed = [];
const ok = (v, what) => { if (!v) throw new Error(what); };
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`.slice(0, 700)); };
async function test(name, fn) {
  if (only && !name.includes(only)) return;
  try { const r = await fn(); if (r === 'skip') { skipped++; console.log('  skip ' + name); } else { pass++; console.log('  ok   ' + name); } } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.stack || e).split('\n').slice(0, 4).join('\n       ')); }
}

// ---- the server process
fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(path.join(DATA, 'config.env'), 'PC_BACKEND=containers\nWITBOX_LANG=en\n');
let proc = null;
async function start(env = {}) {
  proc = spawn(process.execPath, ['--import', path.join(ROOT, 'tests/helpers/fake-pc-register.mjs'), 'index.mjs'], { cwd: path.join(ROOT, 'server'), env: { ...process.env, WITBOX_DATA: DATA, PORT: String(PORT), WITBOX_DEV: '1', PC_BACKEND: 'containers', WITBOX_DESK_PORT: String(PORT + 2), ...env }, stdio: ['ignore', fs.openSync(LOG, 'a'), fs.openSync(LOG, 'a')] });
  proc.exited = new Promise((r) => proc.once('exit', (code, sig) => { proc.done = { code, sig }; r(); }));
  for (let i = 0; i < 100; i++) { if (proc.done) throw new Error('the server exited at start: ' + fs.readFileSync(LOG, 'utf8').slice(-1500)); try { if ((await fetch(BASE + '/api/state')).ok) return; } catch {} await sleep(150); }
  throw new Error('the server did not start');
}
const stop = async (sig = 'SIGTERM') => { if (!proc || proc.done) return; proc.kill(sig); await Promise.race([proc.exited, sleep(15000)]); if (!proc.done) { proc.kill('SIGKILL'); await proc.exited; throw new Error('the server did not exit on ' + sig); } };
const log = () => fs.readFileSync(LOG, 'utf8');
async function api(method, p, body, { raw = false, headers = {} } = {}) {
  const r = await fetch(BASE + (p.startsWith('/api') || raw ? p : '/api' + p), { method, headers: { 'X-CB': '1', ...(body !== undefined && typeof body !== 'string' ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body), redirect: 'manual' });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { status: r.status, j, t, h: r.headers };
}
const state = async () => (await api('GET', '/state')).j;
const msgs = async (id) => (await api('GET', `/bots/${id}/messages?limit=100`)).j.messages;
const waitFor = async (fn, ms = 20000, what = 'condition') => { for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(120)) { const v = await fn(); if (v) return v; } throw new Error('timed out waiting for ' + what); };
const lastAssistant = async (id) => (await msgs(id)).filter((m) => m.role === 'assistant').pop();
const turnDone = (id) => waitFor(async () => { const m = await lastAssistant(id); return m && m.status !== 'streaming' && !(await state()).bots.find((b) => b.id === id)?.status ? m : null; }, 30000, 'the turn to end');

await start();
let MODEL = '', connId = '';
const connect = async (label) => { const c = (await api('POST', '/providers', { provider: 'custom', kind: 'custom', baseUrl: mock.url + '/v1', label })).j; return c; };
{ const c = await connect('Mock'); connId = c.id; MODEL = `p:${c.id}:mock-1`; await api('PATCH', '/providers/aux', { classify: MODEL, memory: MODEL, draft: MODEL, learn: MODEL, routine: MODEL }); }
const newBot = async (name) => { const b = (await api('POST', '/bots', { name, model: MODEL, modelMode: 'manual', effortMode: 'manual', effort: 'low', learning: false })).j; ok(b?.id, 'bot created'); return b; };
const bot = await newBot('Tester');
// the scripted model: a plan per "#tag" in the user's message
const plans = {}; mock.script = (rq) => { if (!rq.tools.length && !/#\w+/.test(rq.user)) return { text: 'ok' }; const tag = ((rq.history.match(/#(\w+)/g) || []).pop() || '').slice(1); const p = plans[tag]; return p ? p(rq) : { text: 'ok' }; };
const say = (id, text) => api('POST', `/bots/${id}/messages`, { text });

console.log('validation and errors (F4, F13, F24)');
await test('F4: a malformed routine trigger is a 400 with a readable message, and nothing is stored', async () => {
  const r = (await api('POST', '/routines', { botId: bot.id, name: 'Morning', prompt: 'x', trigger: { type: 'daily', time: '08:00' } })).j; ok(r?.id, 'created');
  const bad = [[{ trigger: { time: 5 } }, /HH:MM/], [{ trigger: { time: '25:00' } }, /HH:MM/], [{ trigger: { days: [9] } }, /week days/], [{ trigger: { days: 'mon' } }, /week days/], [{ trigger: { days: [] } }, /at least one day/], [{ trigger: { type: 'bogus' } }, /trigger/], [{ trigger: 'x' }, /trigger must be an object/], [{ enabled: 'yes' }, /true or false/], [{ name: ['a'] }, /name must be text/], [{ prompt: 7 }, /prompt must be text/], [{ model: 'no-such-model' }, /unknown model/]];
  for (const [body, re] of bad) { const a = await api('PATCH', '/routines/' + r.id, body); ok(a.status === 400 && re.test(a.j?.error || ''), `${JSON.stringify(body)} → ${a.status} ${a.t.slice(0, 120)}`); }
  for (const body of [{ botId: bot.id, trigger: { type: 'interval', minutes: 'ten' } }, { botId: 'nope' }, { botId: bot.id, trigger: { type: 'interval', minutes: 0 } }]) eq((await api('POST', '/routines', body)).status, 400, JSON.stringify(body));
  const now = (await state()).routines.find((x) => x.id === r.id); eq(now.trigger, { type: 'daily', time: '08:00', days: [0, 1, 2, 3, 4, 5, 6] }, 'the routine is unchanged');
  eq((await api('PATCH', '/routines/' + r.id, { trigger: { time: '7:05', days: [1, 1, 3] } })).j.trigger, { type: 'daily', time: '07:05', days: [1, 3] }, 'a good change is stored in its normal form');
});
await test('F13: bad JSON, wrong types and oversize bodies are 4xx with a plain message — never a raw JS error, never stored', async () => {
  for (const [m, p] of [['PATCH', '/settings'], ['PATCH', '/bots/' + bot.id], ['POST', '/bots'], ['POST', '/routines'], ['POST', '/vault'], ['POST', '/providers'], ['PATCH', '/providers/aux'], ['POST', '/net'], ['POST', `/bots/${bot.id}/messages`], ['POST', '/approvals/x'], ['POST', '/vm']]) {
    for (const body of ['{"a":', 'null', '[1,2]', '"text"', '7']) { const a = await api(m, p, body, { headers: { 'content-type': 'application/json' } }); ok(a.status === 400 && a.j?.error && !/Unexpected|JSON\.parse|Cannot read|is not a function|undefined/.test(a.j.error), `${m} ${p} ${body} → ${a.status} ${a.t.slice(0, 140)}`); }
  }
  const before = JSON.stringify((await state()).settings);
  for (const body of [{ language: 5 }, { language: 'xx' }, { userName: 'x'.repeat(5000) }, { autoModels: 'all' }, { autoModels: [1] }, { timezone: 'Mars/Phobos' }, { approvalMode: {} }, { askRules: ['x'.repeat(5000)] }, { mainBotId: 'nope' }, { devView: 'yes' }, { groups: Array(500).fill('g') }, { builderModel: 'no-such' }, { voiceRate: 99 }]) eq((await api('PATCH', '/settings', body)).status, 400, 'settings ' + JSON.stringify(body).slice(0, 60));
  eq(JSON.stringify((await state()).settings), before, 'settings unchanged');
  for (const body of [{ name: ['a'] }, { name: '' }, { name: 'x'.repeat(500) }, { model: 'no-such-model' }, { modelMode: 'x' }, { effort: 'ultra' }, { interests: 'a' }, { instructions: 'x'.repeat(40000) }, { proactive: 'yes' }, { allowTools: {} }, { perms: { vault: 'sometimes' } }, { fallbackModel: 'no-such' }, { hidden: 1 }]) eq((await api('PATCH', '/bots/' + bot.id, body)).status, 400, 'bot ' + JSON.stringify(body).slice(0, 60));
  eq((await state()).bots.find((b) => b.id === bot.id).name, 'Tester', 'the bot is unchanged'); eq((await api('GET', `/bots/${bot.id}/memory`)).status, 200, 'and still works');
  eq((await api('PATCH', '/settings', JSON.stringify({ userName: 'x'.repeat(3 * 1024 * 1024) }), { headers: { 'content-type': 'application/json' } })).status, 413, 'a body over the limit is 413');
  eq((await api('PATCH', '/settings', { userName: 'Dana', timezone: 'Asia/Jerusalem', voiceRate: '1.2' })).status, 200, 'good values are stored');
  ok(fs.statSync(path.join(DATA, 'state.json')).size < 200000, 'state.json stays small');
});
await test('F24: path traversal is 403/400, a malformed address is 400, /setup/ works', async () => {
  for (const p of [`/api/bots/${bot.id}/file?path=../../state.json`, `/api/bots/${bot.id}/file?path=/etc/passwd`, '/downloads/..%2f..%2fdata%2fstate.json', '/api/brain/note/..%2f..%2fstate.json.md', '/..%2f..%2fserver%2findex.mjs', '/assets/..%2f..%2fVERSION']) { const a = await api('GET', p, undefined, { raw: true }); ok([400, 403, 404].includes(a.status) && !/secretMarker|"bots"/.test(a.t), `${p} → ${a.status}`); }
  eq((await api('GET', `/api/bots/${bot.id}/file?path=../../state.json`, undefined, { raw: true })).status, 403, 'outside the workspace is 403');
  for (const p of ['/%E0%A4%A', '/api/brain/note/%E0%A4%A.md', '/downloads/%ZZ']) eq((await api('GET', p, undefined, { raw: true })).status, 400, p);
  for (const p of ['/setup', '/setup/']) { const a = await api('GET', p, undefined, { raw: true }); ok(a.status === 200 && /<html/i.test(a.t), p + ' → ' + a.status); }
  ok(!/TypeError|URIError|path outside workspace\n\s+at/.test(log()), 'none of it was a server fault');
});

await test('F34: a server started without systemd records its own pid (an in-app update restarts it in a new process)', async () => {
  eq(fs.readFileSync(path.join(DATA, 'server.pid'), 'utf8').trim(), String(proc.pid), 'server.pid is the running server');
});
console.log('what is served, and how (F3, F23)');
const W = path.join(DATA, 'bots', bot.id);
const EVIL = `<!doctype html><title>report</title><h1 id=h>Report</h1><script>document.title='SCRIPT-RAN';fetch('/api/vault').then(r=>r.json()).then(j=>{document.title='GOT:'+JSON.stringify(j).slice(0,40)}).catch(e=>{document.title='BLOCKED'})</script>`;
fs.writeFileSync(path.join(W, 'files', 'report.html'), EVIL);
fs.writeFileSync(path.join(W, 'files', 'pic.svg'), `<svg xmlns="http://www.w3.org/2000/svg" onload="document.title='SVG-RAN'"><script>document.title='SVG-RAN'</script><text y="20">x</text></svg>`);
fs.writeFileSync(path.join(W, 'files', 'x.xhtml'), '<html xmlns="http://www.w3.org/1999/xhtml"><script>document.title="X"</script></html>');
fs.writeFileSync(path.join(W, 'files', 'note.txt'), '<script>alert(1)</script>'); fs.writeFileSync(path.join(W, 'files', 'page.md'), '<img src=x onerror=alert(1)>');
fs.writeFileSync(path.join(W, 'files', 'a.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
const file = (p, inline) => api('GET', `/bots/${bot.id}/file?path=${encodeURIComponent(p)}${inline ? '&inline=1' : ''}`);
await test('F3: a bot-written file is never active content of the app origin (headers)', async () => {
  let a = await file('files/report.html', true);
  ok(/^sandbox;/.test(a.h.get('content-security-policy') || '') && /default-src 'none'/.test(a.h.get('content-security-policy')) && a.h.get('x-content-type-options') === 'nosniff' && /text\/html/.test(a.h.get('content-type')), 'html preview: sandboxed, no scripts, no network: ' + a.h.get('content-security-policy'));
  a = await file('files/report.html', false); ok(/^attachment/.test(a.h.get('content-disposition') || '') && a.h.get('content-type') === 'application/octet-stream', 'without inline it is a download');
  a = await file('files/pic.svg', true); ok(/^sandbox;/.test(a.h.get('content-security-policy') || '') && a.h.get('content-type') === 'image/svg+xml', 'svg preview is sandboxed');
  a = await file('files/x.xhtml', true); ok(/^attachment/.test(a.h.get('content-disposition') || '') && a.h.get('content-type') === 'application/octet-stream', 'a type that is not known to be inert is always a download');
  for (const f of ['files/note.txt', 'files/page.md']) { a = await file(f, true); ok(a.h.get('content-type') === 'text/plain; charset=utf-8' && a.h.get('x-content-type-options') === 'nosniff' && !a.h.get('content-disposition'), f + ' is plain text'); }
  a = await file('files/a.png', true); ok(a.h.get('content-type') === 'image/png' && a.h.get('x-content-type-options') === 'nosniff', 'a picture is shown in place');
  const s = await api('GET', '/', undefined, { raw: true }), csp = s.h.get('content-security-policy') || '';
  ok(/default-src 'self'/.test(csp) && /script-src 'self';/.test(csp) && /frame-src 'self' blob: data:;/.test(csp) && /object-src 'none'/.test(csp) && /frame-ancestors 'self'/.test(csp) && /img-src 'self' data: blob:/.test(csp) && new RegExp(`connect-src 'self' ws://127\\.0\\.0\\.1:${PORT} wss://127\\.0\\.0\\.1:${PORT}`).test(csp), 'the app shell has a policy: ' + csp);
  ok(s.h.get('x-content-type-options') === 'nosniff' && s.h.get('referrer-policy') === 'no-referrer' && s.h.get('x-frame-options') === 'SAMEORIGIN', 'global headers');
  for (const p of ['/api/state', '/app.js', '/assets/icon-96.png']) ok((await api('GET', p, undefined, { raw: true })).h.get('x-content-type-options') === 'nosniff', 'nosniff on ' + p);
});
await test('/api/img: https only, public addresses only, pictures only', async () => {
  for (const [u, st] of [['http://example.com/a.png', 400], ['', 400], ['https://127.0.0.1/a.png', 403], ['https://[::1]/a.png', 403], ['https://[::ffff:127.0.0.1]/a.png', 403], ['https://169.254.169.254/latest/meta-data', 403], ['https://10.0.0.1/a.png', 403], ['https://[64:ff9b::7f00:1]/a.png', 403], ['https://user:pw@example.com/a.png', 403], ['https://localhost/a.png', 403], ['file:///etc/passwd', 400]]) eq((await api('GET', '/img?u=' + encodeURIComponent(u))).status, st, u);
  let a = await api('GET', '/img?u=' + encodeURIComponent('https://www.google.com/favicon.ico')).catch(() => null);
  if (!a || a.status === 502) return 'skip'; // no internet here
  ok(a.status === 200 && /^image\//.test(a.h.get('content-type')) && a.h.get('x-content-type-options') === 'nosniff' && /private/.test(a.h.get('cache-control')) && /^sandbox/.test(a.h.get('content-security-policy')), 'a public picture comes back as a picture: ' + a.status + ' ' + a.h.get('content-type'));
  a = await api('GET', '/img?u=' + encodeURIComponent('https://www.google.com/robots.txt')); eq(a.status, 415, 'a page is not a picture');
  a = await api('GET', '/img?u=' + encodeURIComponent('http://www.google.com/favicon.ico')); eq(a.status, 400, 'http is refused even for a public picture');
});
await test('F23: no credential of a bot leaves in /api/state', async () => {
  await stop(); const f = path.join(DATA, 'state.json'), s = JSON.parse(fs.readFileSync(f, 'utf8'));
  Object.assign(s.bots.find((b) => b.id === bot.id), { deskToken: 'DESK-TOKEN-SECRET-123456', pcPass: 'PC-PASS-SECRET', winPass: 'WIN-PASS-SECRET' }); s.settings.localModels = [{ id: 'lm', name: 'L', baseUrl: 'http://127.0.0.1:9/', model: 'm', apiKey: 'LOCAL-KEY-SECRET' }];
  fs.writeFileSync(f, JSON.stringify(s)); await start();
  const t = (await api('GET', '/state')).t; ok(!/DESK-TOKEN-SECRET|PC-PASS-SECRET|WIN-PASS-SECRET|LOCAL-KEY-SECRET/.test(t), 'no secret-like field in the state');
  eq((await state()).settings.localModels[0].hasKey, true, 'the UI is told a key exists');
  await api('PATCH', '/settings', { localModels: [{ id: 'lm', name: 'L2', baseUrl: 'http://127.0.0.1:9/', model: 'm', apiKey: '' }] });
  // docs item 9: the key the client never saw is not lost — it lives sealed in the model's provider connection, never in state.json
  await sleep(400); ok(!('apiKey' in JSON.parse(fs.readFileSync(f, 'utf8')).settings.localModels[0]) && (await state()).settings.localModels[0].hasKey === true, 'saving the list back does not lose the key the client never saw (sealed in its connection, not in state.json)');
  await api('PATCH', '/settings', { localModels: [] });
  for (const c of (await api('GET', '/providers')).j.connections) if (c.id !== connId) await api('DELETE', '/providers/' + c.id); // the migrated local model became a connection
});

// ---- the browser: does the reported page run script in the app origin, and does the app itself still load cleanly?
let chrome = null;
async function page(url, { waitMs = 2500, js = '' } = {}) { // → { title, violations, errors }
  const t = await (await fetch(`http://127.0.0.1:${CDP}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const wait = new Map(), errors = [], violations = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push('EXC ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 300));
    if (m.method === 'Log.entryAdded' && (m.params.entry.level === 'error' || /Content Security Policy|Refused to/.test(m.params.entry.text))) (/Content Security Policy|Refused to/.test(m.params.entry.text) ? violations : errors).push(m.params.entry.text.slice(0, 300) + ' @' + (m.params.entry.url || '').slice(0, 120));
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)); };
  const send = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  for (const d of ['Runtime', 'Log', 'Page', 'Network']) await send(d + '.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__csp = []; document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(e.violatedDirective + " " + e.blockedURI + " " + (e.sourceFile || "") + ":" + e.lineNumber));' });
  await send('Page.navigate', { url }); await sleep(waitMs);
  if (js) { await send('Runtime.evaluate', { expression: js, awaitPromise: true }); await sleep(1500); }
  const ev = async (x) => (await send('Runtime.evaluate', { expression: x, returnByValue: true })).result?.result?.value;
  const out = { title: await ev('document.title'), text: await ev('document.body ? document.body.innerText.slice(0, 400) : ""'), violations: [...violations, ...((await ev('window.__csp || []')) || [])], errors };
  ws.close(); await fetch(`http://127.0.0.1:${CDP}/json/close/${t.id}`).catch(() => {});
  return out;
}
if (CHROME) {
  chrome = spawn(CHROME, ['--no-sandbox', '--remote-debugging-port=' + CDP, '--user-data-dir=' + path.join(TMP, 'chrome'), '--window-size=1280,800', 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(); break; } catch { await sleep(150); } }
  await test('F3 in a real browser: the reported file does not run script in the app origin', async () => {
    await api('POST', '/vault', { kind: 'login', site: 'example.com', username: 'dana', password: 'Vault!Secret#9911' });
    for (const f of ['files/report.html', 'files/pic.svg']) {
      const p = await page(`${BASE}/api/bots/${bot.id}/file?path=${encodeURIComponent(f)}&inline=1`);
      ok(!/SCRIPT-RAN|GOT:|SVG-RAN|BLOCKED/.test(p.title), `${f}: no script ran (title "${p.title}")`);
    }
    const dom = execFileSync(CHROME, ['--no-sandbox', '--dump-dom', '--virtual-time-budget=4000', `${BASE}/api/bots/${bot.id}/file?path=files%2Freport.html&inline=1`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    ok(/Report<\/h1>/.test(dom) && !/<title>(GOT:|SCRIPT-RAN|BLOCKED)/.test(dom), '--dump-dom: the page is shown, its script did not run: ' + dom.slice(0, 300));
  });
  await test('the app loads with zero CSP violations: chat with a visual answer, dashboard with widgets, settings, the setup wizard, the computer panel', async () => {
    plans.ui = () => ({ text: 'Here it is:\n```ui\ncard "Flights" icon=plane\n  stats 2\n    stat "$182" "cheapest" delta=-12%\n    stat "3h" "direct"\n  chart bar [["Mon",210],["Tue",182]] unit="$"\n  btn "Book" say="Book it" primary\n```\nand a picture ![x](https://example.com/p.png) and **bold** `code`.' });
    plans.widget = (rq) => (rq.results.length ? { text: 'done' } : { calls: [{ name: 'mcp__bot__dashboard_widget', args: { title: 'W', size: 'small', html: '<div id=w style="color:var(--tx)">hi</div><script>document.getElementById("w").textContent="widget ran"</script>' } }, { name: 'mcp__bot__dashboard_widget', args: { title: 'U', size: 'small', ui: 'stat "$5" "x"' } }, { name: 'mcp__bot__show_artifact', args: { title: 'A', type: 'html', content: '<h1>art</h1><script>document.title="ART"</script>' } }] });
    await say(bot.id, 'show me #ui'); await turnDone(bot.id); await say(bot.id, 'make a #widget'); await turnDone(bot.id);
    const screens = [['chat', `${BASE}/#/bot/${bot.id}`], ['dashboard', `${BASE}/#/dashboard`], ['settings', `${BASE}/#/settings`], ['settings/providers', `${BASE}/#/settings/providers`], ['settings/computer', `${BASE}/#/settings/computer`], ['settings/permissions', `${BASE}/#/settings/approvals`], ['brain', `${BASE}/#/brain`], ['routines', `${BASE}/#/routines`], ['new bot', `${BASE}/#/new`], ['setup wizard', `${BASE}/setup`], ['ui gallery', `${BASE}/ui-gallery.html`]];
    const bad = [];
    for (const [name, url] of screens) { const p = await page(url, { waitMs: 3000, js: name === 'chat' ? '(async () => { const b = [...document.querySelectorAll("button,[role=button],a")].find((e) => /desktop|computer|מחשב|שולחן/i.test((e.title || "") + (e.getAttribute("aria-label") || "") + e.textContent)); if (b) b.click(); })()' : '' }); if (p.violations.length) bad.push(name + ': ' + p.violations.slice(0, 3).join(' | ')); ok(p.text.length > 20 || name === 'ui gallery', name + ' rendered: ' + JSON.stringify(p.text.slice(0, 80)) + ' ' + p.errors.slice(0, 2).join(' | ')); }
    eq(bad, [], 'CSP violations');
    const w = (await state()).dashboard.widgets.find((x) => x.title === 'W'), wp = await page(`${BASE}/api/dashboard/widgets/${w.id}/raw`);
    ok(/widget ran/.test(wp.text), 'a widget still runs its own script (in its sandbox): ' + wp.text);
    const sandboxed = await page(`${BASE}/api/dashboard/widgets/${w.id}/raw`, { js: 'fetch("/api/vault").then(r => r.json()).then(j => { document.title = "GOT" }).catch(() => { document.title = "NOAPI" })' });
    eq(sandboxed.title, 'NOAPI', 'and cannot read the app\'s API from there');
  });
} else await test('browser checks (headless Chrome not found — set CHROME_BIN)', async () => 'skip');

// ---- 1.19 N6 / N13 / S4: a tool block of an odd shape, the HTML-report preview, the WitUI avatar
console.log('odd chat data, report previews, avatars (N6, N13, S4)');
// a page driven over the DevTools protocol; `fulfil` answers requests whose address contains a key with that JSON
async function drive(url, { fulfil = {}, js = '', waitMs = 3000 } = {}) {
  const t = await (await fetch(`http://127.0.0.1:${CDP}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const wait = new Map(), errors = [];
  const send = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 300));
    if (m.method === 'Fetch.requestPaused') { const k = Object.keys(fulfil).find((x) => m.params.request.url.includes(x)); if (k) send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(fulfil[k])).toString('base64') }); else send('Fetch.continueRequest', { requestId: m.params.requestId }); } };
  for (const d of ['Runtime', 'Page']) await send(d + '.enable');
  if (Object.keys(fulfil).length) await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/bots/*' }] });
  await send('Page.navigate', { url }); await sleep(waitMs);
  const ev = async (x) => (await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result?.result?.value;
  const out = js ? await ev(js) : null;
  ws.close(); await fetch(`http://127.0.0.1:${CDP}/json/close/${t.id}`).catch(() => {});
  return { out, errors };
}
const deepText = (v) => JSON.stringify(v);
await test('N6: a tool call with odd arguments is stored as plain, bounded JSON (text where text is expected)', async () => {
  const odd = '{"file_path":{"toString":"x","valueOf":"y"},"__proto__":{"polluted":1},"constructor":{"prototype":1},"deep":[[[[[[[[[[1]]]]]]]]]],"big":"' + 'x'.repeat(50000) + '","n":1e999,"ok":"fine"}';
  plans.oddargs = (rq) => (rq.results.length ? { text: 'done' } : { calls: [{ name: 'Read', args: odd }, { name: 'WebFetch', args: { url: ['https://a', 'https://b'] } }, { name: 'Bash', args: { command: { toString: { toString: 1 } } } }] });
  await say(bot.id, 'odd #oddargs'); const m = await turnDone(bot.id);
  const tools = m.blocks.filter((b) => b.type === 'tool'); ok(tools.length >= 3, 'three tool blocks: ' + deepText(m.blocks).slice(0, 300));
  for (const b of tools) { ok(b.input && typeof b.input === 'object' && !Array.isArray(b.input), 'input is an object'); for (const k of ['file_path', 'url', 'command']) if (k in b.input) eq(typeof b.input[k], 'string', `${b.name}.${k} is text`); }
  const t = deepText(tools); ok(!/"toString"|"valueOf"|"__proto__"|"constructor"/.test(t), 'no method-like keys are stored: ' + t.slice(0, 300));
  ok(t.length < 8000, 'the stored input is bounded: ' + t.length);
  ok(!/\[\[\[\[\[\[/.test(t), 'deep nesting is cut');
  eq(tools[0].input.ok, 'fine', 'ordinary values are kept');
});
await test('N6: messages stored by an older version in odd shapes are repaired when read (never an empty chat)', async () => {
  const b2 = await newBot('Odd'); await stop();
  const f = path.join(DATA, 'bots', b2.id, 'messages.jsonl');
  const lines = [{ id: 'g1', role: 'user', ts: 1, blocks: [{ type: 'text', text: 'FIRST-OK' }] }, null, 5, 'str', [1], { id: 'b1', role: 'assistant', ts: 2, blocks: null }, { id: 'b2', role: 'assistant', ts: 3, status: 'done', blocks: [null, 5, 'x', [], { type: 'text', text: {} }, { type: 'text', text: { toString: 'x' } }, { type: 'tool', id: 't', name: 'Read', input: { file_path: { toString: 'x' } }, status: 'done' }, { type: 'tool', id: 't2', name: { a: 1 }, input: 'raw', result: { x: 1 } }, { type: 'zzz' }, { type: 5 }] }, { id: 'b3', role: 'assistant', ts: 4, blocks: 'nope' }, { id: 'g2', role: 'assistant', ts: 5, status: 'done', blocks: [{ type: 'text', text: 'LAST-OK' }] }];
  fs.writeFileSync(f, lines.map((x) => JSON.stringify(x)).join('\n') + '\n'); await start();
  const r = await api('GET', `/bots/${b2.id}/messages?limit=100`); eq(r.status, 200, 'messages are served');
  const ms = r.j.messages.filter((m) => m.role !== 'notice'); eq(ms.map((m) => m.id), ['g1', 'b1', 'b2', 'b3', 'g2'], 'every message object is kept, non-objects are skipped (or marked as damaged)');
  ok(ms.every((m) => Array.isArray(m.blocks) && m.blocks.every((b) => b && typeof b === 'object' && typeof b.type === 'string')), 'blocks is always a list of objects with a type');
  ok(ms.flatMap((m) => m.blocks).filter((b) => b.type === 'text').every((b) => typeof b.text === 'string'), 'text is always text');
  ok(!/"toString"/.test(r.t), 'no toString key reaches the app');
  const tl = ms.find((m) => m.id === 'b2').blocks.filter((b) => b.type === 'tool'); eq(tl.map((b) => [typeof b.name, typeof b.input.file_path ?? '']), [['string', 'string'], ['string', 'undefined']], 'tool names and paths are text');
  eq((await api('DELETE', '/bots/' + b2.id)).status, 200, 'the extra bot is removed again (later tests count the bots of a connection)');
});
if (CHROME) {
  await test('N6 in a real browser: blocks of every odd shape do not stop the chat from drawing; each shows a short note', async () => {
    const weird = { toString: 'x', valueOf: 'y' };
    const fuzz = [{ id: 'f0', role: 'user', ts: Date.now() - 5000, blocks: [{ type: 'text', text: 'FIRST-OK' }] },
      { id: 'f1', role: 'assistant', ts: Date.now() - 4000, status: 'done', blocks: [{ type: 'tool', id: 'a', name: 'Read', input: { file_path: weird }, status: 'done' }, { type: 'text', text: 'SAME-MSG-OK' }] },
      { id: 'f2', role: 'assistant', ts: Date.now() - 3900, status: 'done', blocks: [null, 5, 'str', [], { type: 'text', text: {} }, { type: 'text', text: weird }, { type: 'tool', name: null, input: null }, { type: 'tool', name: 'mcp__bot__computer', input: { action: 'type', text: weird } }, { type: 'tool', name: 'mcp__bot__device_control', input: { action: { type: 'click_text', text: weird } } }, { type: 'tool', name: 'WebFetch', input: { url: weird } }, { type: 'tool', name: 'Read', input: { file_path: 'x'.repeat(200000) } }, { type: 'artifact', title: weird }, { type: 'file', name: weird, path: weird }, { type: 'approval', status: 'pending', items: weird, title: weird }, { type: 'secret', status: 'pending', fields: weird }, { type: 'unknown-kind' }, { __proto__: { type: 'text' } }] },
      { id: 'f3', role: 'assistant', ts: Date.now() - 3800, status: 'done', blocks: null },
      { id: 'f4', role: 'assistant', ts: Date.now() - 3700, status: 'done', blocks: 'nope', from: weird },
      { id: 'f5', role: 'assistant', ts: Date.now() - 3600, status: weird, meta: { model: weird, memory: { text: weird } }, blocks: [{ type: 'text', text: 'MID-OK' }] },
      null, 7, 'x',
      { id: 'f9', role: 'assistant', ts: Date.now() - 1000, status: 'done', blocks: [{ type: 'text', text: 'LAST-OK' }] }];
    const r = await drive(`${BASE}/#/bot/${bot.id}`, { fulfil: { [`/api/bots/${bot.id}/messages`]: { messages: fuzz, more: false } }, waitMs: 3500,
      js: `(() => { const t = document.querySelector('#msgs, .msgs')?.innerText || document.body.innerText; return { t, n: document.querySelectorAll('.msg').length, broken: document.querySelectorAll('.brokenblk').length }; })()` });
    const o = r.out || {}; ok(o.t, 'the page answered: ' + JSON.stringify(r.errors.slice(0, 2)));
    for (const s of ['FIRST-OK', 'SAME-MSG-OK', 'LAST-OK']) ok(o.t.includes(s), `${s} is drawn: ` + JSON.stringify(o.t.slice(0, 300)));
    ok(o.n >= 6, 'every message object has its place: ' + o.n);
    ok(o.broken >= 2, 'items that could not be drawn say so: ' + o.broken);
    ok(/Could not display|לא ניתן להציג/.test(o.t), 'the note is in words');
    eq(r.errors, [], 'no uncaught error');
  });
  // N13: a report with its own style sheet and picture, and everything a report must not be able to do
  const R = path.join(W, 'files', 'rep'); fs.mkdirSync(R, { recursive: true });
  fs.writeFileSync(path.join(R, 'report.html'), `<!doctype html><title>rep</title><link rel=stylesheet href=style.css><link rel=stylesheet href="/api/state"><h1 id=h>Report</h1><img id=pic src=pic.png><img id=api src="/api/state"><img id=trav src="/api/bots/${bot.id}/view/..%2F..%2F..%2Fstate.json"><script>document.title='SCRIPT-RAN'</script><script src=evil.js></script><form action="/api/settings" method=post><button id=b>go</button></form>`);
  fs.writeFileSync(path.join(R, 'style.css'), 'h1{color:rgb(1, 2, 3)}');
  fs.writeFileSync(path.join(R, 'evil.js'), "document.title='EXT-RAN'");
  fs.copyFileSync(path.join(W, 'files', 'a.png'), path.join(R, 'pic.png'));
  const view = (p) => api('GET', `/bots/${bot.id}/view/${p}`);
  await test('N13: an HTML report previewed by path may load its own style sheet and pictures, nothing else (headers)', async () => {
    const a = await view('files/rep/report.html'), csp = a.h.get('content-security-policy') || '', src = `http://127.0.0.1:${PORT}/api/bots/${bot.id}/view/`;
    ok(a.status === 200 && /text\/html/.test(a.h.get('content-type')) && a.h.get('x-content-type-options') === 'nosniff' && !a.h.get('content-disposition'), 'the report is a page: ' + a.status);
    ok(/^sandbox;/.test(csp) && !/allow-same-origin|allow-scripts/.test(csp) && /default-src 'none'/.test(csp) && !/script-src|connect-src|frame-src/.test(csp), 'sandboxed, no script, no connections: ' + csp);
    ok(csp.includes(`style-src ${src} 'unsafe-inline'`) && csp.includes(`img-src ${src} data:`) && !/'self'|\*/.test(csp), 'style sheets and pictures only from this bot\'s view route: ' + csp);
    let s = await view('files/rep/style.css'); ok(s.h.get('content-type') === 'text/css; charset=utf-8' && s.h.get('x-content-type-options') === 'nosniff' && /^sandbox/.test(s.h.get('content-security-policy') || ''), 'a style sheet is text/css, nosniff: ' + s.h.get('content-type'));
    s = await view('files/rep/pic.png'); ok(s.h.get('content-type') === 'image/png' && /^sandbox/.test(s.h.get('content-security-policy') || ''), 'a picture is a picture');
    s = await view('files/rep/evil.js'); ok(s.h.get('content-type') === 'application/octet-stream' && /^attachment/.test(s.h.get('content-disposition') || ''), 'a script is only a download');
    s = await view('files/pic.svg'); ok(s.h.get('content-security-policy') === "sandbox; default-src 'none'; img-src data: blob:; media-src data: blob:; style-src 'unsafe-inline'", 'an SVG keeps the strict policy');
    for (const p of ['..%2F..%2F..%2Fstate.json', '..%2F..%2Fstate.json', '%2Fetc%2Fpasswd', 'files%2F..%2F..%2F..%2Fstate.json', '%E0%A4%A']) { const t = await view(p); ok([400, 403, 404].includes(t.status) && !/"bots"|root:/.test(t.t), `${p} → ${t.status}`); }
    eq((await api('POST', `/bots/${bot.id}/view/files/rep/report.html`, {})).status, 404, 'GET only');
    ok(/^sandbox; default-src 'none'; img-src data:/.test((await file('files/rep/report.html', true)).h.get('content-security-policy') || ''), 'the old ?path= preview keeps the strict policy');
  });
  await test('N13 in a real browser: the report renders with its own style sheet and picture; no script runs, nothing else loads', async () => {
    const r = await drive(`${BASE}/api/bots/${bot.id}/view/files/rep/report.html`, { waitMs: 2500, js: `(() => ({ title: document.title, color: getComputedStyle(document.getElementById('h')).color, pic: document.getElementById('pic').naturalWidth, api: document.getElementById('api').naturalWidth, trav: document.getElementById('trav').naturalWidth, sheets: document.styleSheets.length, origin: self.origin }))()` });
    const o = r.out || {}; ok(o.title === 'rep', 'no script ran: title ' + o.title);
    eq(o.color, 'rgb(1, 2, 3)', 'the style sheet next to the report is applied'); eq(o.pic, 1, 'the picture next to the report is shown');
    eq([o.api, o.trav], [0, 0], 'an address of the API (or a way out of the folder) is not loaded'); eq(o.origin, 'null', 'the report has an origin of its own');
    // in the app: the file panel shows the preview (not the source) in a frame with every sandbox restriction
    const a = await drive(`${BASE}/#/bot/${bot.id}`, { waitMs: 3000, js: `(async () => { const l = document.createElement('a'); l.className = 'ilink'; l.dataset.href = '/api/bots/${bot.id}/file?path=files%2Frep%2Freport.html'; l.textContent = 'r'; document.body.append(l); l.click(); await new Promise((r) => setTimeout(r, 1500)); const f = document.querySelector('iframe.fileframe'); return f ? { sandbox: f.getAttribute('sandbox'), src: f.getAttribute('src'), pre: !!document.querySelector('.filetext pre') } : { none: document.body.innerText.slice(0, 200) }; })()` });
    eq(a.out, { sandbox: '', src: `/api/bots/${bot.id}/view/files/rep/report.html`, pre: false }, 'the app shows the sandboxed preview');
  });
  await test('S4: a WitUI avatar shows an address as a picture (click-to-load), never as the name', async () => {
    const ans = 'x\n```ui\navatar "https://example.com/face.png" "Dana Levi"\navatar "Noa Cohen" "https://example.com/n.png" sub="Designer"\navatar "https://example.com/only.png"\navatar src="https://example.com/s.png" name="Avi"\navatar "Ron"\n```';
    const r = await drive(`${BASE}/ui-gallery.html?answer=${Buffer.from(ans).toString('base64url')}&lang=en`, { waitMs: 2000, js: `(() => ({ names: [...document.querySelectorAll('.wu-avrow .wu-it')].map((e) => e.textContent), avs: [...document.querySelectorAll('.wu-av')].map((e) => e.querySelector('.wu-ximg') ? 'pic' : e.textContent), ext: document.querySelectorAll('img[src^="https://example.com"]').length }))()` });
    eq(r.out, { names: ['Dana Levi', 'Noa Cohen', 'Avi', 'Ron'], avs: ['pic', 'pic', 'pic', 'pic', 'R'], ext: 0 }, 'names, pictures (placeholders until pressed) and initials');
  });
}

console.log('turns (F8, F18, F21, F27)');
await test('F21: an empty answer is a visible failure, and the fallback model is tried first', async () => {
  plans.empty = () => ({ text: '' }); await say(bot.id, 'say nothing #empty'); let m = await turnDone(bot.id);
  ok(m.status === 'error' && /returned nothing/.test(m.error), 'no fallback: the chat says the model returned nothing: ' + m.status + ' ' + m.error);
  plans.empty2 = (rq) => (rq.body.model === 'mock-1' ? { text: '' } : { text: 'from the second model' });
  await api('PATCH', '/bots/' + bot.id, { fallbackModel: `p:${connId}:mock-mini` }); await api('PATCH', `/providers/${connId}`, { models: { 'mock-mini': { enabled: true } } });
  await api('PATCH', '/bots/' + bot.id, { fallbackModel: `p:${connId}:mock-mini` });
  await say(bot.id, 'again #empty2'); m = await turnDone(bot.id);
  ok(m.status === 'done' && m.blocks.some((b) => /from the second model/.test(b.text || '')) && m.meta.fallbackFrom === MODEL, 'the fallback answered: ' + JSON.stringify([m.status, m.error, m.meta.fallbackFrom]));
  await api('PATCH', '/bots/' + bot.id, { fallbackModel: null });
});
await test('F9: a provider that never answers — the chat says whom it is waiting for, and the fallback answers after the first-byte time', async () => {
  eq((await api('PATCH', `/providers/${connId}`, { firstByteSec: 2 })).status, 400, 'firstByteSec below 5 s is refused');
  eq((await api('PATCH', `/providers/${connId}`, { firstByteSec: 12, models: { 'mock-mini': { enabled: true } } })).j.firstByteSec, 12, 'a connection keeps its own patience');
  await api('PATCH', '/bots/' + bot.id, { fallbackModel: `p:${connId}:mock-mini` });
  plans.silent = (rq) => (rq.body.model === 'mock-1' ? { hang: true } : { text: 'the fallback answered' });
  const before = mock.requests.length, t0 = Date.now(); await say(bot.id, 'hello #silent');
  const w = await waitFor(async () => (await state()).bots.find((b) => b.id === bot.id)?.waitingFor, 11000, 'the waiting status');
  ok(/Mock/.test(w) && Date.now() - t0 >= 7000, 'after ~8 s the bot shows whom it waits for: ' + JSON.stringify(w));
  const m = await turnDone(bot.id), took = Date.now() - t0;
  ok(m.status === 'done' && m.blocks.some((b) => /fallback answered/.test(b.text || '')) && took < 20000, `the fallback answered after ${took} ms: ` + JSON.stringify([m.status, m.error]));
  eq(mock.requests.slice(before).filter((r) => r.body.model === 'mock-1' && r.tools.some((n) => n.startsWith('mcp__bot__'))).length, 1, 'the silent model was asked once for the turn, not three times'); // (the memory's lookup is a request of its own)
  ok(!(await state()).bots.find((b) => b.id === bot.id).waitingFor, 'and the waiting status is gone');
  await api('PATCH', '/bots/' + bot.id, { fallbackModel: null }); await api('PATCH', `/providers/${connId}`, { firstByteSec: null });
});
// ---- 1.19 N12: a provider that stalls — before the first byte, in the middle of its text, on a later step
const isTurn = (rq) => rq.tools.some((n) => n.startsWith('mcp__bot__')); // (the memory's lookup is a request of its own)
await test('N12: a stall in the middle of the text keeps what the user saw (+ a notice) and the fallback continues — chat, responses, anthropic; after a tool call too', async () => {
  await stop(); await start({ WITBOX_IDLE_MS: '1500', WITBOX_FIRST_BYTE_MS: '1500' }); // the patience, shortened for the test (a local connection waits 10/30 min)
  const made = [], newBot0 = newBot, newBotT = async (n) => { const b = await newBot0(n); made.push(b.id); return b; };
  try {
    const conns = { chat: connId };
    for (const w of ['responses', 'anthropic']) { const c = (await api('POST', '/providers', { provider: 'custom', kind: 'custom', baseUrl: w === 'anthropic' ? mock.url : mock.url + '/v1', label: 'Mock ' + w, apiMode: w })).j; ok(c?.id && c.apiMode === w, 'a ' + w + ' connection: ' + JSON.stringify(c).slice(0, 200)); conns[w] = c.id; }
    for (const id of Object.values(conns)) await api('PATCH', `/providers/${id}`, { models: { 'mock-1': { enabled: true }, 'mock-mini': { enabled: true } } });
    for (const [w, cid] of Object.entries(conns)) {
      const b = await newBotT('Stall ' + w); await api('PATCH', '/bots/' + b.id, { model: `p:${cid}:mock-1`, fallbackModel: `p:${cid}:mock-mini` });
      // 1. mid-stream: 12 characters arrive, then silence
      let fb = null; plans['mid' + w] = (rq) => (!isTurn(rq) ? { text: 'ok' } : rq.body.model === 'mock-1' ? { text: 'SHOWN-PART-1 and the rest that never comes', stall: true } : (fb = rq, { text: 'FALLBACK-REST' }));
      const t0 = Date.now(); await say(b.id, 'write something #mid' + w); let m = await turnDone(b.id);
      const texts = m.blocks.filter((x) => x.type === 'text').map((x) => x.text), note = m.blocks.find((x) => x.type === 'notice');
      ok(m.status === 'done' && texts[0] === 'SHOWN-PART-1' && texts[texts.length - 1] === 'FALLBACK-REST', `${w}: the shown text is kept, the fallback's answer follows: ` + JSON.stringify([m.status, m.error, m.blocks.map((x) => x.type + ':' + (x.text || x.title || ''))]));
      ok(note && note.kind === 'fallback' && /stopped answering/.test(note.title) && m.blocks.indexOf(note) === 1, w + ': a notice between them says who stopped: ' + JSON.stringify(note));
      ok(m.meta.fallbackFrom === `p:${cid}:mock-1` && m.meta.model === `p:${cid}:mock-mini` && m.meta.continued, w + ': meta says so');
      ok(fb && /taking over the same turn/.test(fb.user) && fb.user.includes('SHOWN-PART-1') && /write something/.test(fb.history), w + ': the fallback is told what the user saw, in the same session: ' + (fb?.user || '').slice(0, 300));
      ok(Date.now() - t0 < 15000, w + ': within the shortened patience, not undici\'s 300 s: ' + (Date.now() - t0));
      // 2. step 2, after a tool call: the provider never answers → the fallback is tried (it was only tried on step 1)
      fb = null; plans['step' + w] = (rq) => (!isTurn(rq) ? { text: 'ok' } : rq.body.model === 'mock-1' ? (rq.results.length ? { hang: true } : { calls: [{ name: 'mcp__bot__vault_list', args: {} }] }) : (fb = rq, { text: 'FB-AFTER-TOOL' }));
      await say(b.id, 'list the vault #step' + w); m = await turnDone(b.id);
      ok(m.status === 'done' && m.blocks[0].type === 'tool' && m.blocks[0].status === 'done' && m.blocks.some((x) => x.type === 'notice') && m.blocks[m.blocks.length - 1].text === 'FB-AFTER-TOOL', `${w}: after the tool the fallback finished the turn: ` + JSON.stringify([m.status, m.error, m.blocks.map((x) => x.type + ':' + (x.status || x.text || ''))]));
      ok(fb && /vault_list/.test(fb.history) && !mock.requests.filter((r) => r.body.model === 'mock-mini' && /#step/.test(r.history) && isTurn(r) && r.results.length === 0 && r.user.includes('list the vault')).length, w + ': it continued from the tool result (same session), it did not start the turn over');
    }
    // 3. no fallback: the turn ends as an error and the text the user saw stays
    const b = await newBotT('Stall alone'); plans.alone = (rq) => (!isTurn(rq) ? { text: 'ok' } : { text: 'SEEN-TEXT-12 and more', stall: true });
    await say(b.id, 'go #alone'); const m = await turnDone(b.id);
    ok(m.status === 'error' && /did not answer|stopped sending/.test(m.error) && m.blocks.some((x) => x.text === 'SEEN-TEXT-12'), 'no fallback: an error, the shown text kept: ' + JSON.stringify([m.status, m.error, m.blocks]));
    for (const w of ['responses', 'anthropic']) await api('DELETE', '/providers/' + conns[w]);
  } finally { for (const id of made) await api('DELETE', '/bots/' + id).catch(() => {}); await stop(); await start(); }
});
// ---- 1.19 N19: a model whose window is too small for tools runs without them — and says so
await test('N19: a model with a 16K window is "chat only" with its reason (providers API, model list, probe), and the bot\'s chat says once why tools are off', async () => {
  const c = await connect('Tiny'); await api('PATCH', `/providers/${c.id}`, { models: { 'mock-1': { enabled: true, ctx: 16000 } } });
  const pm = (await api('GET', '/providers')).j.connections.find((x) => x.id === c.id).models.find((x) => x.id === 'mock-1');
  eq([pm.tier, pm.tierWhy, pm.ctx], ['chat', 'ctx', 16000], 'the connection screen gets the tier and its reason');
  const sm = (await state()).models.find((x) => x.id === `p:${c.id}:mock-1`); eq([sm.toolTier, sm.tierWhy], ['chat', 'ctx'], 'the model list too');
  const pr = (await api('POST', `/providers/${c.id}/probe`, { model: 'mock-1' })).j; ok(pr.tier === 'chat' && pr.tierWhy === 'ctx' && /context window \(16000 tokens\)/.test(pr.reason), 'the probe says chat only, and why: ' + JSON.stringify(pr).slice(0, 300));
  const b = await newBot('Small'); await api('PATCH', '/bots/' + b.id, { model: `p:${c.id}:mock-1` });
  let seen = null; plans.tiny = (rq) => { if (/#tiny/.test(rq.user)) seen = rq; return { text: 'just talking' }; };
  await say(b.id, 'read my files #tiny'); let m = await turnDone(b.id);
  const n = m.blocks.find((x) => x.type === 'notice');
  ok(m.status === 'done' && n?.kind === 'chat-only' && /Tools are off/.test(n.title) && /16K/.test(n.body) && /64K/.test(n.body), 'the first turn says why tools are off: ' + JSON.stringify([m.status, m.error, n]));
  ok(seen && seen.tools.length === 0, 'and the model got no tools, as before');
  await say(b.id, 'again #tiny'); m = await turnDone(b.id); ok(m.status === 'done' && !m.blocks.some((x) => x.type === 'notice'), 'once: the next turn does not repeat it');
  const web = fs.readFileSync(path.join(ROOT, 'web/providers.js'), 'utf8'); ok(/tierWhyText/.test(web) && /context window/.test(web) && /חלון ההקשר/.test(web), 'the app words the reason in Hebrew and English');
  await api('DELETE', '/bots/' + b.id); await api('DELETE', '/providers/' + c.id);
});
await test('F19: a fresh session (here: the model was changed) is told the earlier request whole, even after a very long answer', async () => {
  plans.longans = () => ({ text: 'LONG-ANSWER ' + 'blah '.repeat(6000) });
  const req = 'REQ-ONE-START ' + 'please plan the trip with these details '.repeat(70) + ' REQ-ONE-END #longans';
  await say(bot.id, req); eq((await turnDone(bot.id)).status, 'done', 'the long answer');
  eq((await api('PATCH', '/bots/' + bot.id, { model: `p:${connId}:mock-mini` })).status, 200, 'model changed (the session starts again)');
  let seen = ''; plans.recap = (rq) => { seen = rq.user; return { text: 'ok' }; };
  await say(bot.id, 'and now? #recap'); await turnDone(bot.id);
  ok(/Recap of the latest messages/.test(seen) && seen.includes('REQ-ONE-START') && seen.includes('REQ-ONE-END') && seen.includes('LONG-ANSWER'), 'the recap holds the earlier request whole and the start of the long answer: ' + seen.slice(0, 200));
  ok(seen.length < 20000, 'and stays bounded: ' + seen.length);
  await api('PATCH', '/bots/' + bot.id, { model: MODEL });
});
await test('F18: "always" exists only where it can be remembered; on a free-form card it counts once and the card says so', async () => {
  plans.approve = (rq) => (rq.results.length ? { text: 'result: ' + rq.results[0].text } : { calls: [{ name: 'mcp__bot__ask_approval', args: { title: 'Delete the old report?', detail: 'files/old.txt' } }] });
  for (const round of [1, 2]) {
    await say(bot.id, 'please #approve'); const card = await waitFor(async () => (await lastAssistant(bot.id))?.blocks.find((b) => b.type === 'approval' && b.status === 'pending'), 15000, 'the approval card');
    eq(card.always, false, 'the card says "always" cannot be honoured (the app hides the button)');
    eq((await api('POST', '/approvals/' + card.id, { decision: 'always' })).j.ok, true, 'answered'); const m = await turnDone(bot.id);
    eq(m.blocks.find((b) => b.type === 'approval').status, 'allowed', `round ${round}: recorded as allowed once, not as "always"`);
  }
  eq((await state()).bots.find((b) => b.id === bot.id).allowTools, [], 'nothing was remembered');
  eq((await api('POST', '/approvals/x', { decision: 'maybe' })).status, 400, 'an unknown decision is refused');
});
await test('F8: deleting a connection leaves its bots without a model (never on Claude), says what it did, and the next turn says so at once', async () => {
  const c = await connect('Temp'), mid = `p:${c.id}:mock-1`, b2 = await newBot('Mover'); await api('PATCH', '/bots/' + b2.id, { model: mid });
  const pm = (await api('PATCH', '/bots/' + b2.id, { model: 'claude-haiku-5-5' })).j; ok(pm.modelChange && pm.modelChange.from === mid && pm.modelChange.to === 'claude-haiku-5-5' && Array.isArray(pm.modelChange.gainsConnectors) && Array.isArray(pm.modelChange.losesConnectors), 'a model change tells the app what happens to the Claude connectors: ' + JSON.stringify(pm.modelChange));
  await api('PATCH', '/bots/' + b2.id, { model: mid });
  const d = (await api('DELETE', '/providers/' + c.id)).j; eq(d.bots.map((x) => [x.id, x.action, x.model]), [[b2.id, 'moved', MODEL]], 'moved to a model of the same kind: ' + JSON.stringify(d));
  const c3 = await connect('Lonely'), b3 = await newBot('Orphan'); await api('PATCH', '/bots/' + b3.id, { model: `p:${c3.id}:mock-1` });
  await api('DELETE', '/providers/' + connId); // now only "Lonely" is left: Tester and Mover go there
  const d3 = (await api('DELETE', '/providers/' + c3.id)).j; ok(d3.bots.length === 3 && d3.bots.every((x) => x.action === 'none' && x.model === null), 'no connection left: ' + JSON.stringify(d3.bots));
  const st = await state(); ok(st.bots.filter((b) => [bot.id, b2.id, b3.id].includes(b.id)).every((b) => b.model === '' && b.noModel), 'the bots have no model — and none of them is on Claude');
  const before = mock.requests.length; await say(b3.id, 'hello'); const m = await turnDone(b3.id);
  ok(m.status === 'error' && /has no model/.test(m.error) && /Lonely/.test(m.error) && mock.requests.length === before, 'the next turn fails fast with words for the owner: ' + m.error);
  const c4 = await connect('Mock'); connId = c4.id; MODEL = `p:${c4.id}:mock-1`; for (const id of [bot.id, b2.id, b3.id]) eq((await api('PATCH', '/bots/' + id, { model: MODEL })).status, 200, 'a model can be chosen again');
  await api('PATCH', '/providers/aux', { classify: MODEL, memory: MODEL, draft: MODEL, learn: MODEL, routine: MODEL });
  const nb = (await api('POST', '/bots', { name: 'Fresh' })).j; ok(nb.model === 'claude-sonnet-5-5' || nb.model === MODEL, 'a new bot gets a model that exists: ' + nb.model);
});
await test('F27: deleting a bot in the middle of a turn stops the turn first; its own Brain folder leaves the note index', async () => {
  const b = await newBot('Doomed'); plans.slow = () => ({ text: 'word '.repeat(400), chunkMs: 40 });
  await say(b.id, 'talk for a while #slow'); await waitFor(async () => (await lastAssistant(b.id))?.blocks.some((x) => (x.text || '').length > 20), 15000, 'the answer to start');
  const own = fs.readdirSync(path.join(DATA, 'brain', 'Bots')).find((d) => d.startsWith('Doomed')); ok(own, 'its Brain folder exists');
  const at = log().length; eq((await api('DELETE', '/bots/' + b.id)).status, 200, 'deleted'); await sleep(1500);
  ok(!/ENOENT|turn error|internal error/.test(log().slice(at)), 'no error in the log: ' + log().slice(at).slice(0, 300));
  ok(!fs.existsSync(path.join(DATA, 'bots', b.id)) && !fs.existsSync(path.join(DATA, 'brain', 'Bots', own)) && fs.readdirSync(path.join(DATA, 'brain', '.trash', 'Bots')).some((d) => d.startsWith('Doomed')), 'the workspace is gone and its own Brain folder moved to the vault\'s trash');
  eq((await state()).server.faults.count, 0, 'no internal error was counted');
});

console.log('stopping and starting (F4, F11, F14)');
await test('F11: kill -9 in the middle of a turn — after the restart the chat shows the partial answer, closed as interrupted', async () => {
  plans.long = () => ({ text: 'PARTIAL-ANSWER ' + 'word '.repeat(1500), chunkMs: 30 });
  await say(bot.id, 'write a long answer #long'); await waitFor(async () => (await lastAssistant(bot.id))?.blocks.some((x) => /PARTIAL-ANSWER/.test(x.text || '')), 15000, 'the answer to start'); await sleep(4500);
  await stop('SIGKILL'); await start();
  const m = await lastAssistant(bot.id); ok(m && m.status === 'error' && /server restart/i.test(m.error) && m.meta.interrupted === 'restart' && m.blocks.some((b) => /PARTIAL-ANSWER/.test(b.text || '')), 'closed with its partial text: ' + JSON.stringify([m?.status, m?.error]));
  ok(!(await state()).bots.find((b) => b.id === bot.id).status, 'the bot is not shown as working'); ok(/1 turn\(s\) that a server stop interrupted/.test(log()), 'and the log says so');
  plans.after = () => ({ text: 'back again' }); await say(bot.id, 'are you there #after'); eq((await turnDone(bot.id)).status, 'done', 'the next message works');
});
// ---- 1.19 N11: the streamed text is on disk within seconds, however fast it came; a Claude turn is completed from the SDK's record
await test('N11: kill -9 right after a fast burst of text — the whole burst is on disk (the checkpoint has a trailing edge)', async () => {
  const BURST = 'BURST-START ' + 'fast words '.repeat(300) + 'BURST-END';
  plans.burst = (rq) => (!rq.tools.some((n) => n.startsWith('mcp__bot__')) ? { text: 'ok' } : { text: BURST, stallEnd: true }); // all of it at once, then the stream stays open
  await say(bot.id, 'answer fast #burst'); await waitFor(async () => (await lastAssistant(bot.id))?.blocks.some((x) => (x.text || '').includes('BURST-END')), 15000, 'the burst to arrive');
  await sleep(2600); await stop('SIGKILL'); await start();
  const m = await lastAssistant(bot.id); ok(m && m.status === 'error' && m.meta.interrupted === 'restart' && m.blocks.some((b) => b.text === BURST), 'the whole burst survived: ' + JSON.stringify([m?.status, m?.blocks.map((b) => (b.text || '').length)]));
});
await test('N11: a Claude-engine turn cut by kill -9 is completed at start-up from the SDK session record (synthetic transcript)', async () => {
  await stop(); const CC = path.join(TMP, 'claude-config'), sid = 'sess-n11-' + Date.now().toString(36), ts = Date.now() - 60000, at = (d) => new Date(ts + d).toISOString();
  fs.mkdirSync(path.join(CC, 'projects', '-some-bot-folder'), { recursive: true });
  const line = (o) => JSON.stringify({ sessionId: sid, isSidechain: false, ...o });
  fs.writeFileSync(path.join(CC, 'projects', '-some-bot-folder', sid + '.jsonl'), [
    line({ type: 'assistant', timestamp: at(-30000), message: { id: 'old', role: 'assistant', content: [{ type: 'text', text: 'AN EARLIER TURN' }], stop_reason: 'end_turn' } }),
    line({ type: 'user', timestamp: at(3000), message: { role: 'user', content: 'tell me' } }),
    line({ type: 'assistant', timestamp: at(4000), message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'The first half of the answer, and the second half.' }], stop_reason: null } }),
    line({ type: 'assistant', timestamp: at(4000), message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'The first half of the answer, and the second half.' }], stop_reason: null } }),
    line({ type: 'assistant', timestamp: at(4500), isSidechain: true, message: { id: 's1', role: 'assistant', content: [{ type: 'text', text: 'A SUB-AGENT' }] } }),
    '{"type":"assistant","timestamp":"broken',
    line({ type: 'assistant', timestamp: at(6000), message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'Second block.' }], stop_reason: 'end_turn' } }),
  ].join('\n') + '\n');
  fs.appendFileSync(path.join(DATA, 'bots', bot.id, 'messages.jsonl'), JSON.stringify({ id: 'n11sdk', ts, role: 'assistant', status: 'streaming', blocks: [{ type: 'text', text: 'The first half' }], meta: { source: 'chat', model: 'claude-haiku-5-5', sdkSession: sid } }) + '\n');
  await start({ CLAUDE_CONFIG_DIR: CC });
  try {
    const m = (await msgs(bot.id)).find((x) => x.id === 'n11sdk');
    eq(m.blocks.filter((b) => b.type === 'text').map((b) => b.text), ['The first half of the answer, and the second half.', 'Second block.'], 'the text the SDK had, in order, without the sub-agent or the earlier turn');
    ok(m.status === 'done' && m.meta.recovered === 'sdk' && m.meta.interrupted === 'restart' && !m.error, 'the SDK finished the turn: shown as done, marked recovered: ' + JSON.stringify([m.status, m.error, m.meta.recovered]));
    const disk = fs.readFileSync(path.join(DATA, 'bots', bot.id, 'messages.jsonl'), 'utf8'); ok(disk.includes('Second block.'), 'and written to the chat log');
  } finally { await stop(); await start(); }
});
await test('F11: SIGTERM with a pending approval card — the turn is ended cleanly, the card is cancelled, the server exits by itself', async () => {
  plans.card = (rq) => (rq.results.length ? { text: 'ok' } : { calls: [{ name: 'mcp__bot__ask_approval', args: { title: 'Send the mail?' } }] });
  await say(bot.id, 'do it #card'); await waitFor(async () => (await lastAssistant(bot.id))?.blocks.find((b) => b.type === 'approval' && b.status === 'pending'), 15000, 'the card');
  const t0 = Date.now(); await stop('SIGTERM'); ok(Date.now() - t0 < 12000, 'the server exited within seconds');
  const lines = fs.readFileSync(path.join(DATA, 'bots', bot.id, 'messages.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)), onDisk = lines.filter((x) => x.role === 'assistant').pop();
  ok(onDisk.status === 'error' && /server restart/i.test(onDisk.error) && onDisk.blocks.find((b) => b.type === 'approval').status === 'cancelled' && onDisk.blocks.find((b) => b.type === 'tool').status === 'stopped', 'written before the exit: ' + JSON.stringify([onDisk.status, onDisk.error, onDisk.blocks.map((b) => b.type + ':' + b.status)]));
  await start(); const m = await lastAssistant(bot.id); ok(m.status === 'error' && m.meta.interrupted === 'restart', 'and shown after the restart');
});
await test('F4: a hand-corrupted state.json (routines, bots, settings) does not kill the server; the scheduler runs on', async () => {
  await stop(); const f = path.join(DATA, 'state.json'), s = JSON.parse(fs.readFileSync(f, 'utf8'));
  s.routines.push({ id: 'badtime1', botId: bot.id, name: 'Bad time', prompt: 'x', enabled: true, trigger: { type: 'daily', time: 5, days: null } }, { id: 'baddays1', botId: bot.id, name: 'Bad days', prompt: 'x', enabled: true, trigger: { type: 'daily', time: '08:00', days: 'all' } }, null, { id: 'notrigger', botId: bot.id, enabled: true }, { name: 'no id' }, 'text', { id: 'badmin01', botId: bot.id, enabled: true, trigger: { type: 'interval', minutes: 'soon' } });
  s.bots.push(null, { id: 'weird001', name: ['array'], model: 7, interests: 'x', allowTools: {} }, { name: 'no id' }); s.settings.autoModels = 'all'; s.settings.askRules = { a: 1 }; s.inbox = null; s.settings.mainBotId = 'gone';
  fs.writeFileSync(f, JSON.stringify(s));
  // the stale links of a data folder that was moved (F14)
  for (const n of ['uploads', 'projects']) { fs.rmSync(path.join(W, n)); fs.symlinkSync('/nonexistent/old-data/pcshare/' + bot.id + '/' + n, path.join(W, n)); }
  await start(); await sleep(23000); // the scheduler has ticked at least once
  ok(!proc.done, 'the server is alive'); const st = await state();
  const r = Object.fromEntries(st.routines.map((x) => [x.id, x]));
  ok(r.badtime1 && r.badtime1.enabled === false && /Switched off/.test(r.badtime1.lastResult) && r.baddays1.enabled === false && r.badmin01.enabled === false, 'the broken routines are switched off, with the reason where the owner sees it');
  ok(r.notrigger && st.routines.every((x) => x && x.id && x.trigger && x.trigger.type) && st.routines.length === s.routines.length - 3, 'entries that are not routines are dropped, a missing trigger gets the default');
  const wb = st.bots.find((b) => b.id === 'weird001'); ok(wb && typeof wb.name === 'string' && wb.model === '' && Array.isArray(wb.interests) && st.bots.every((b) => b && b.id), 'a damaged bot is repaired, entries without an id are dropped');
  ok(Array.isArray(st.settings.autoModels) && Array.isArray(st.inbox) && st.settings.mainBotId !== 'gone', 'settings are repaired'); eq(st.server.faults.count, 0, 'the scheduler met nothing it could not handle');
  eq((await api('GET', `/bots/weird001/memory`)).status, 200, 'the repaired bot answers'); ok(/\[start-up\]/.test(log()), 'the log says what was repaired');
  eq(fs.readlinkSync(path.join(W, 'uploads')), path.join(DATA, 'pcshare', bot.id, 'user-files'), 'F14: the workspace links point into the current data folder again');
  const up = await api('POST', `/bots/${bot.id}/upload?name=a.txt`, 'hello'); eq(up.status, 200, 'and an upload works');
  await api('DELETE', '/bots/weird001');
});
// ---- 1.19 N4/N5/N14/N15/N18 and docs item 9: damaged data files, chat logs, names, triggers, keys, the hand-over
console.log('damaged data files and the hand-over (N4, N5, N14, N15, N18, docs 9)');
// A module of the server loaded by itself on a data folder of its own: what it loaded, what it told, what is on disk.
function child(dir, code, env = {}) {
  return new Promise((res) => {
    const c = spawn(process.execPath, ['--import', path.join(ROOT, 'tests/helpers/fake-pc-register.mjs'), '--input-type=module', '-e', `const S = ${JSON.stringify(path.join(ROOT, 'server'))}; const P = await import(S + '/persist.mjs'); ${code}`],
      { cwd: path.join(ROOT, 'server'), env: { ...process.env, WITBOX_DATA: dir, PC_BACKEND: 'containers', WITBOX_NO_SCHEDULER: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = ''; c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (err += d));
    c.on('exit', (code) => { let j = null; try { j = JSON.parse(out.trim().split('\n').pop()); } catch {} res({ code, j, out, err }); });
  });
}
const GOOD = {
  state: { file: 'state.json', body: { bots: [{ id: 'keep0001', name: 'Keeper' }], routines: [], settings: { language: 'en' } }, wrong: ['[]', '"x"', '{"bots":5}'],
    load: `const M = await import(S + '/store.mjs'); M.saveNow(); console.log(JSON.stringify({ ids: M.state.bots.map((b) => b.id), issues: P.listIssues() }));`, ids: ['keep0001'] },
  providers: { file: 'providers.json', body: { v: 1, connections: [{ id: 'conn0001', provider: 'custom', label: 'C', kind: 'custom', baseUrl: 'http://127.0.0.1:9', apiMode: 'chat', key: null, models: [] }], aliases: {}, aux: {}, fallback: [] }, wrong: ['[]', '"x"', '{"connections":5}'],
    load: `const M = await import(S + '/providers/store.mjs'); let w = 'saved'; try { M.recovery.write(); } catch (e) { w = e.status; } console.log(JSON.stringify({ ids: M.connections().map((c) => c.id), w, issues: P.listIssues() }));`, ids: ['conn0001'] },
  vault: { file: 'vault.json', body: [{ id: 'item0001', kind: 'contact', label: 'Home', secret: {} }], wrong: ['{}', '"x"', '5'],
    load: `const M = await import(S + '/vault.mjs'); let w = 'saved'; try { M.upsert(null, { kind: 'contact', label: 'new' }); } catch (e) { w = e.status; } console.log(JSON.stringify({ ids: M.list().map((x) => x.id).filter((x) => x === 'item0001'), w, issues: P.listIssues() }));`, ids: ['item0001'] },
  setup: { file: 'setup.json', body: { done: false, token: 'T'.repeat(32) }, wrong: ['[]', '"x"', 'null'],
    load: `const M = await import(S + '/setup.mjs'); console.log(JSON.stringify({ ids: M.pending() ? ['pending'] : [], issues: P.listIssues() }));`, ids: ['pending'] },
};
const damage = (good) => ({ flip: good.replace(':', ';'), truncated: good.slice(0, Math.floor(good.length / 2)), empty: '', nuls: Buffer.alloc(good.length) });
let caseN = 0; const caseDir = () => { const d = path.join(TMP, 'case' + ++caseN); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'config.env'), 'WITBOX_LANG=en\n'); return d; };
await test('N4: every important file (state, providers, vault, setup), damaged in any way and with no backup → RECOVERY: never defaults, never overwritten', async () => {
  const jobs = [];
  for (const [kind, g] of Object.entries(GOOD)) {
    const good = JSON.stringify(g.body, null, 1), bads = { ...damage(good), ...Object.fromEntries(g.wrong.map((w) => ['shape ' + w, w])) };
    for (const [how, bytes] of Object.entries(bads)) jobs.push((async () => {
      const d = caseDir(), f = path.join(d, g.file); fs.writeFileSync(f, bytes);
      const r = await child(d, g.load), what = `${kind} ${how}`;
      ok(r.code === 0 && r.j, `${what}: the module loaded: ${r.code} ${r.err.slice(-300)}`);
      const it = r.j.issues.find((x) => x.file === g.file); ok(it && it.kind === 'recovery' && it.frozen, `${what}: in recovery: ${JSON.stringify(r.j.issues)}`);
      eq(r.j.ids, [], `${what}: nothing was invented`); if ('w' in r.j) eq(r.j.w, 409, `${what}: a save is refused`);
      ok(Buffer.compare(fs.readFileSync(f), Buffer.from(bytes)) === 0, `${what}: the damaged file is untouched`);
      ok(it.copy && fs.existsSync(it.copy) && Buffer.compare(fs.readFileSync(it.copy), Buffer.from(bytes)) === 0, `${what}: a copy is kept aside: ${it.copy}`);
      ok(/could not be read/.test(r.err) && /RECOVERY/.test(r.err), `${what}: the log says so`);
    })());
  }
  for (let i = 0; i < jobs.length; i += 8) await Promise.all(jobs.slice(i, i + 8));
});
await test('N4: …and with a good backup → the backup is loaded and the owner is told which one', async () => {
  await Promise.all(Object.entries(GOOD).map(async ([kind, g]) => {
    const d = caseDir(), f = path.join(d, g.file), good = JSON.stringify(g.body, null, 1);
    fs.writeFileSync(f + '.bak-2026-01-01', '{"broken'); fs.writeFileSync(f + '.bak', good); fs.writeFileSync(f, good.replace(':', ';'));
    const r = await child(d, g.load); ok(r.j, `${kind}: loaded: ${r.err.slice(-300)}`);
    eq(r.j.ids, g.ids, `${kind}: the backup's content is there`);
    const it = r.j.issues.find((x) => x.file === g.file); ok(it && it.kind === 'restored' && !it.frozen && it.from === g.file + '.bak', `${kind}: the owner is told: ${JSON.stringify(r.j.issues)}`);
  }));
});
await test('N4: one damaged record (a bot, a routine, a vault item, a connection) is left out with a notice — not the whole file', async () => {
  let d = caseDir();
  fs.writeFileSync(path.join(d, 'vault.json'), JSON.stringify([{ id: 'item0001', kind: 'contact', label: 'Home' }, null, { id: 7 }, { id: 'x', kind: 'alien' }, { id: 'item0002', kind: 'login', site: 's', secret: { password: 5 } }, { id: 'item0003', kind: 'login', site: 'ok' }]));
  let r = await child(d, `const M = await import(S + '/vault.mjs'); console.log(JSON.stringify({ ids: M.list().map((x) => x.id), issues: P.listIssues() }));`);
  eq(r.j?.ids, ['item0001', 'item0003'], 'vault: the good items stay: ' + r.err.slice(-200)); ok(r.j.issues.some((x) => x.kind === 'repaired' && x.file === 'vault.json' && fs.existsSync(x.copy)), 'vault: a notice, and the file as it was is kept');
  d = caseDir();
  fs.writeFileSync(path.join(d, 'providers.json'), JSON.stringify({ connections: [GOOD.providers.body.connections[0], null, { id: '../x', provider: 'custom' }, { label: 'no id' }, { id: 'conn0002', provider: 'openai', models: 'all' }] }));
  r = await child(d, `const M = await import(S + '/providers/store.mjs'); console.log(JSON.stringify({ ids: M.connections().map((c) => c.id), models: M.connections().map((c) => c.models.length), issues: P.listIssues() }));`);
  eq([r.j?.ids, r.j?.models], [['conn0001', 'conn0002'], [0, 0]], 'providers: the good connections stay: ' + r.err.slice(-200)); ok(r.j.issues.some((x) => x.kind === 'repaired' && x.file === 'providers.json'), 'providers: a notice');
  d = caseDir();
  fs.writeFileSync(path.join(d, 'state.json'), JSON.stringify({ bots: [{ id: 'keep0001', name: 'Keeper' }, null, { name: 'no id' }], routines: [{ id: 'r1', botId: 'keep0001', trigger: { type: 'interval', minutes: 5 } }, 'x', { name: 'no id' }] }));
  r = await child(d, `const M = await import(S + '/store.mjs'); const R = await import(S + '/routines.mjs'); R.sanitize(); console.log(JSON.stringify({ ids: M.state.bots.map((b) => b.id), rs: M.state.routines.map((x) => x.id), issues: P.listIssues().map((x) => x.id) }));`);
  eq([r.j?.ids, r.j?.rs], [['keep0001'], ['r1']], 'state: the good bot and routine stay: ' + r.err.slice(-300)); ok(r.j.issues.includes('state-repaired') && r.j.issues.includes('routines-repaired'), 'state: notices: ' + r.j.issues);
});
await test('N4: a successful save leaves good copies (.bak and one per day); the vault key is never made over an existing one', async () => {
  for (const f of ['state.json', 'providers.json']) { const b = path.join(DATA, f + '.bak'); ok(fs.existsSync(b), f + '.bak exists'); JSON.parse(fs.readFileSync(b, 'utf8')); ok(fs.readdirSync(DATA).some((n) => n.startsWith(f + '.bak-20')), f + ': a copy of the day'); }
  ok(fs.statSync(path.join(DATA, 'state.json.bak')).mode % 512 === 0o600, 'the copies are private');
  const d = caseDir(); fs.writeFileSync(path.join(d, 'vault.key'), Buffer.alloc(5, 1));
  const r = await child(d, `const M = await import(S + '/vault.mjs'); let e = null; try { M.seal('x'); } catch (x) { e = x.status; } console.log(JSON.stringify({ e, issues: P.listIssues().map((x) => x.id) }));`);
  eq([r.j?.e, r.j?.issues], [409, ['vault-key']], 'a damaged key: refused, the owner is told'); eq(fs.readFileSync(path.join(d, 'vault.key')).length, 5, 'and the file is not replaced');
  const d2 = caseDir(); fs.writeFileSync(path.join(d2, 'vault.json'), JSON.stringify([{ id: 'i1', kind: 'login', site: 's', secret: { password: 'a.b.c' } }]));
  const r2 = await child(d2, `const M = await import(S + '/vault.mjs'); let e = null; try { M.seal('x'); } catch (x) { e = x.status; } console.log(JSON.stringify({ e, issues: P.listIssues().map((x) => x.id) }));`);
  eq([r2.j?.e, r2.j?.issues, fs.existsSync(path.join(d2, 'vault.key'))], [409, ['vault-key'], false], 'a missing key while sealed secrets exist: no new key until the owner chooses');
});
await test('N4 end to end: a flipped byte in state.json → the backup is loaded; no backup → recovery (banner data, 409, file untouched), then "start fresh"', async () => {
  await stop(); const f = path.join(DATA, 'state.json'), good = fs.readFileSync(f, 'utf8'), ids = JSON.parse(good).bots.map((b) => b.id);
  fs.writeFileSync(f, good.replace('"bots"', '"bots";'));
  await start(); let st = await state();
  const it = st.recovery.find((x) => x.id === 'state'); ok(it && it.kind === 'restored' && /state\.json\.bak/.test(it.from) && fs.existsSync(it.copy), 'the app is told which backup: ' + JSON.stringify(st.recovery));
  const inBak = JSON.parse(fs.readFileSync(path.join(DATA, it.from), 'utf8')).bots.map((b) => b.id); // a backup is up to 10 minutes old (one per day besides)
  ok(inBak.length && inBak.every((id) => ids.includes(id)), 'the backup holds the owner\'s bots'); eq(st.bots.map((b) => b.id).sort(), inBak.sort(), 'the bots are back from the backup');
  ok(st.inbox.some((n) => /state\.json was damaged/.test(n.title)), 'and a notification was sent');
  eq((await api('POST', '/recovery', { id: 'state', action: 'dismiss' })).status, 200, 'the owner dismisses it'); ok(!(await state()).recovery.some((x) => x.id === 'state'), 'gone');
  await stop(); for (const n of fs.readdirSync(DATA)) if (n.startsWith('state.json.bak')) fs.renameSync(path.join(DATA, n), path.join(TMP, 'saved-' + n));
  const broken = good.slice(0, 200); fs.writeFileSync(f, broken);
  await start(); st = await state();
  const rc = st.recovery.find((x) => x.id === 'state'); ok(rc && rc.kind === 'recovery' && rc.frozen && fs.existsSync(rc.copy), 'recovery, said: ' + JSON.stringify(st.recovery));
  eq(st.bots.length, 0, 'nothing loaded'); ok(st.inbox.some((n) => /WitBox is in recovery/.test(n.title)), 'a notification says so');
  const p = await api('POST', '/bots', { name: 'Lost' }); ok(p.status === 409 && /recovery/.test(p.j.error), 'changes are refused while in recovery: ' + p.status);
  eq((await api('POST', '/recovery', { id: 'state', action: 'dismiss' })).status, 400, 'recovery cannot just be dismissed');
  eq((await api('POST', '/recovery', { id: 'state', action: 'reload' })).status, 400, 'reload with the file still damaged: refused');
  await sleep(600); eq(fs.readFileSync(f, 'utf8'), broken, 'the damaged file was not overwritten');
  eq((await api('POST', '/recovery', { id: 'state', action: 'fresh' })).status, 200, 'start fresh');
  await sleep(400); const now = JSON.parse(fs.readFileSync(f, 'utf8')); ok(Array.isArray(now.bots), 'a fresh state.json is written'); ok(fs.existsSync(rc.copy), 'the damaged file stays kept');
  eq((await api('POST', '/bots', { name: 'After' })).status, 200, 'and changes work again');
  // put the owner's real file back for the rest of the tests
  await stop(); fs.writeFileSync(f, good); for (const n of fs.readdirSync(TMP)) if (n.startsWith('saved-state.json.bak')) fs.renameSync(path.join(TMP, n), path.join(DATA, n.slice(6))); await start();
});
await test('N4 + N18: the owner puts the file back and presses reload → the server restarts itself, its successor writes to the same log and loads the file', async () => {
  await stop(); const f = path.join(DATA, 'state.json'), good = fs.readFileSync(f, 'utf8');
  for (const n of fs.readdirSync(DATA)) if (n.startsWith('state.json.bak')) fs.renameSync(path.join(DATA, n), path.join(TMP, 'saved-' + n));
  fs.writeFileSync(f, '\0'.repeat(500)); await start(); ok((await state()).recovery.some((x) => x.id === 'state' && x.frozen), 'in recovery');
  fs.writeFileSync(f, good); const old = proc.pid, mark = log().length;
  const r = await api('POST', '/recovery', { id: 'state', action: 'reload' }); ok(r.status === 200 && r.j.restarting, 'reload accepted: ' + r.t);
  await Promise.race([proc.exited, sleep(15000)]); ok(proc.done, 'the old server exited');
  const pid = await waitFor(async () => { try { const p = Number(fs.readFileSync(path.join(DATA, 'server.pid'), 'utf8')); return p && p !== old && (await fetch(BASE + '/api/state')).ok ? p : 0; } catch { return 0; } }, 30000, 'the successor to answer');
  try {
    const st = await state(); eq(st.bots.map((b) => b.id).sort(), JSON.parse(good).bots.map((b) => b.id).sort(), 'the successor loaded the file that was put back');
    ok(!st.recovery.some((x) => x.id === 'state'), 'no longer in recovery');
    const tail = log().slice(mark); ok(/WitBox server on unix/.test(tail) && /restarting: the new server writes to/.test(tail), 'the successor writes to the same log file: ' + tail.slice(-400));
  } finally { process.kill(pid, 'SIGTERM'); await waitFor(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 20000, 'the successor to stop'); }
  for (const n of fs.readdirSync(TMP)) if (n.startsWith('saved-state.json.bak')) fs.renameSync(path.join(TMP, n), path.join(DATA, n.slice(6)));
  await start();
});
await test('N18: a second server on the same data folder waits for the lock and gives up with a message; a stopping server writes nothing after it lets go', async () => {
  const t0 = Date.now(); const r = await new Promise((res) => { const c = spawn(process.execPath, ['index.mjs'], { cwd: path.join(ROOT, 'server'), env: { ...process.env, WITBOX_DATA: DATA, WITBOX_LOCK_WAIT: '2', PORT: '' }, stdio: ['ignore', 'pipe', 'pipe'] }); let e = ''; c.stderr.on('data', (d) => (e += d)); c.on('exit', (code) => res({ code, e })); });
  ok(r.code === 3 && /waiting for the WitBox server/.test(r.e) && /another WitBox server \(pid \d+\) is using the data folder/.test(r.e) && Date.now() - t0 >= 2000, 'it waited, then refused: ' + r.code + ' ' + r.e.slice(-300));
  ok((await fetch(BASE + '/api/state')).ok, 'the first server is untouched');
  const d = caseDir(); const c = await child(d, `await import(S + '/lock.mjs'); const M = await import(S + '/store.mjs'); M.state.settings.userName = 'late'; P.releaseLock(); M.saveNow(); M.save(); await new Promise((r) => setTimeout(r, 400)); console.log(JSON.stringify({ written: (await import('node:fs')).existsSync(${JSON.stringify(path.join(d, 'state.json'))}), lock: (await import('node:fs')).existsSync(${JSON.stringify(path.join(d, 'server.lock'))}) }));`);
  eq(c.j, { written: false, lock: false }, 'after letting go: the lock is gone and nothing was written: ' + c.err.slice(-200));
  const d2 = caseDir(); fs.writeFileSync(path.join(d2, 'server.lock'), '999999'); const c2 = await child(d2, `await import(S + '/lock.mjs'); const M = await import(S + '/store.mjs'); M.saveNow(); console.log(JSON.stringify({ ok: true }));`, { WITBOX_LOCK_WAIT: '2' });
  ok(c2.j?.ok && /taking over the data folder from a server that is gone/.test(c2.err), 'the lock of a server that died is taken over: ' + c2.err.slice(-200));
});
await test('N18: without systemd the restart command keeps the log file and waits for the old server (update.mjs)', async () => {
  const d = caseDir(); const logf = path.join(d, 'my.log');
  const r = await child(d, `const U = await import(S + '/update.mjs'); const s = U.successorCommand(); console.log(JSON.stringify({ log: U.logFile(), wait: s.opts.env.WITBOX_LOCK_WAIT, cmd: s.args[1] }));`, {});
  ok(r.j && /sleep 1; exec/.test(r.j.cmd) && Number(r.j.wait) >= 90, 'the successor waits for the lock: ' + JSON.stringify(r.j) + r.err.slice(-200));
  const r2 = await new Promise((res) => { const fd = fs.openSync(logf, 'a'); const c = spawn(process.execPath, ['--input-type=module', '-e', `const U = await import(${JSON.stringify(path.join(ROOT, 'server/update.mjs'))}); console.log(U.logFile());`], { cwd: path.join(ROOT, 'server'), env: { ...process.env, WITBOX_DATA: d }, stdio: ['ignore', fd, fd] }); c.on('exit', () => res(fs.readFileSync(logf, 'utf8'))); });
  ok(r2.trim().split('\n').pop() === logf, 'the log file is the one this process writes to: ' + r2.slice(-200));
});
await test('N5: damaged lines of a chat log cost those lines only, and the chat shows a marker', async () => {
  const b = await newBot('Damaged'); const f = path.join(DATA, 'bots', b.id, 'messages.jsonl');
  fs.writeFileSync(f, [JSON.stringify({ id: 'a1', role: 'user', ts: 1000, blocks: [{ type: 'text', text: 'BEFORE-OK' }] }), '{"id":"x1","role":"assi', '\0\0\0\0', 'null', '[]', JSON.stringify({ id: 'a2', role: 'assistant', ts: 2000, status: 'done', blocks: 'nope' }), JSON.stringify({ id: 'a3', role: 'user', ts: 3000, blocks: [{ type: 'text', text: 'AFTER-OK' }] }), '{garbage'].join('\n') + '\n');
  const ms = await msgs(b.id);
  eq(ms.filter((m) => m.role !== 'notice').map((m) => m.id), ['a1', 'a2', 'a3'], 'every good line is shown');
  eq(ms.filter((m) => m.role === 'notice').map((m) => m.meta.damaged), [4, 1], 'markers say how many lines were skipped, where');
  ok(ms.every((m) => Array.isArray(m.blocks)), 'blocks is always a list'); ok(fs.readdirSync(path.dirname(f)).some((n) => n.startsWith('messages.jsonl.damaged-')), 'the file as it was is kept');
  const app = fs.readFileSync(path.join(ROOT, 'web/app.js'), 'utf8'); ok(/m\.role === 'notice'/.test(app) && /damaged lines of the chat log were skipped/.test(app) && /שורות פגומות/.test(app), 'the app words the marker in Hebrew and English');
});
await test('N5: a damaged engine session starts a fresh one (with a recap), and the chat says so', async () => {
  const b = await newBot('Sess'); plans.s1 = () => ({ text: 'FIRST-ANSWER' }); await say(b.id, 'hello #s1'); eq((await turnDone(b.id)).status, 'done', 'first turn');
  const f = path.join(DATA, 'bots', b.id, 'engine-session.jsonl'); ok(fs.existsSync(f), 'a session file exists');
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n'); lines.splice(1, 0, '{"role":"user","content":[{"type":"te'); fs.writeFileSync(f, lines.join('\n') + '\n');
  let seen = ''; plans.s2 = (rq) => { seen = rq.history; return { text: 'SECOND-ANSWER' }; }; await say(b.id, 'again #s2'); const m = await turnDone(b.id);
  ok(m.status === 'done' && m.blocks.some((x) => /SECOND-ANSWER/.test(x.text || '')), 'the turn works: ' + JSON.stringify([m.status, m.error]));
  ok(/saved record of this conversation was damaged/.test(seen) && /hello/.test(seen), 'the model is told, with the latest messages: ' + seen.slice(0, 300));
  ok((await msgs(b.id)).some((x) => x.role === 'notice' && x.meta?.sessionDamaged), 'the chat shows a notice');
});
await test("a device's sockets answer only to that device's own key, once it has shown one; an app from before keys connects as before", async () => {
  const { default: WS } = await import('../server/node_modules/ws/index.js');
  // → 'open' when the socket stays open, 'closed' when the server closes it at once
  const sock = (channel, id, key) => new Promise((res) => {
    const w = new WS(`ws://127.0.0.1:${PORT}/ws/${channel}?deviceId=${id}&name=Phone&platform=android`, { headers: key ? { 'X-WitBox-Device-Key': key } : {} });
    let done = false; const end = (v) => { if (!done) { done = true; res({ v, w }); } };
    w.on('open', () => setTimeout(() => end('open'), 400)); w.on('close', () => end('closed')); w.on('error', () => end('closed'));
  });
  const K1 = 'k'.repeat(43), K2 = 'x'.repeat(43);
  // an older app: no key, and it works; another keyless socket for the same id works too (as it always did)
  let a = await sock('notify', 'dev-old'); eq(a.v, 'open', 'a keyless app connects'); a.w.close();
  // a new app shows its key on its first socket: from then on the id needs it
  a = await sock('device', 'dev-new', K1); eq(a.v, 'open', 'the first key is taken');
  let b = await sock('device', 'dev-new'); eq(b.v, 'closed', 'the same id without the key');
  b = await sock('device', 'dev-new', K2); eq(b.v, 'closed', 'the same id with another key');
  b = await sock('notify', 'dev-new', K2); eq(b.v, 'closed', 'the notify socket, with another key');
  ok(a.w.readyState === 1, 'the real device was not pushed off by the refused sockets');
  ok((await state()).devices.find((d) => d.id === 'dev-new').online, 'the real device is still the one online');
  b = await sock('notify', 'dev-new', K1); eq(b.v, 'open', 'the device itself, on its other socket'); b.w.close(); a.w.close();
  // an older app that is updated shows a key for the first time: it is taken, and binds the id
  a = await sock('notify', 'dev-old', K2); eq(a.v, 'open', 'the updated app'); a.w.close();
  a = await sock('notify', 'dev-old'); eq(a.v, 'closed', 'and from then on its id needs the key');
  // a key that is not one (too short, odd characters) counts as none
  a = await sock('notify', 'dev-odd', 'short'); eq(a.v, 'open', 'no usable key: as an app without one'); a.w.close();
  a = await sock('notify', 'dev-odd'); eq(a.v, 'open', 'which bound nothing'); a.w.close();
  // the key never leaves the server, and "forget" forgets it with the device
  const st = await state(); ok(!JSON.stringify(st.devices).includes('"key"'), 'the device list carries no key');
  const r = await api('DELETE', '/devices/dev-new'); ok(r.status === 200, 'forget → ' + r.status);
  a = await sock('notify', 'dev-new', K2); eq(a.v, 'open', 'a forgotten device starts again'); a.w.close();
  for (const id of ['dev-old', 'dev-new', 'dev-odd']) await api('DELETE', '/devices/' + id);
});

await test('N14: a bot name with control characters is a 400 (create and rename)', async () => {
  for (const name of ['a\u0000b', 'two\nlines', 'tab\there', 'esc\u001b[31m']) {
    let r = await api('POST', '/bots', { name }); ok(r.status === 400 && /control characters/.test(r.j.error), 'create ' + JSON.stringify(name) + ' → ' + r.status);
    r = await api('PATCH', '/bots/' + bot.id, { name }); ok(r.status === 400 && /control characters/.test(r.j.error), 'rename ' + JSON.stringify(name) + ' → ' + r.status);
  }
  eq((await state()).bots.find((b) => b.id === bot.id).name, 'Tester', 'the name is unchanged'); ok(!(await state()).bots.some((b) => /[\u0000-\u001f]/.test(b.name)), 'no such bot was made');
});
await test('N15: trigger.days: null (or time: null) on a routine is a 400 — never "every day"', async () => {
  const r = (await api('POST', '/routines', { botId: bot.id, name: 'Weekdays', prompt: 'x', trigger: { type: 'daily', time: '08:00', days: [1, 2, 3, 4, 5] } })).j;
  for (const trigger of [{ days: null }, { time: null }, { type: 'daily', days: null }]) { const a = await api('PATCH', '/routines/' + r.id, { trigger }); ok(a.status === 400 && /cannot be null/.test(a.j.error), JSON.stringify(trigger) + ' → ' + a.status + ' ' + a.t.slice(0, 100)); }
  eq((await api('POST', '/routines', { botId: bot.id, trigger: { type: 'daily', days: null } })).status, 400, 'create too');
  eq((await state()).routines.find((x) => x.id === r.id).trigger.days, [1, 2, 3, 4, 5], 'the routine is unchanged');
  await api('DELETE', '/routines/' + r.id);
});
await test('docs 9: a pre-1.15 plain-text API key in state.json is sealed into its connection and removed; PATCH /settings never stores one', async () => {
  await stop(); const f = path.join(DATA, 'state.json'), s = JSON.parse(fs.readFileSync(f, 'utf8'));
  s.settings.localModels = [{ id: 'old1', name: 'Old', baseUrl: 'http://127.0.0.1:9/', model: 'm1', apiKey: 'sk-PLAIN-LEGACY-1' }]; fs.writeFileSync(f, JSON.stringify(s));
  await start(); await sleep(500);
  ok(!fs.readFileSync(f, 'utf8').includes('sk-PLAIN-LEGACY-1'), 'state.json no longer holds the key');
  const pj = fs.readFileSync(path.join(DATA, 'providers.json'), 'utf8'); ok(!pj.includes('sk-PLAIN-LEGACY-1') && JSON.parse(pj).connections.some((c) => c.legacy === 'local' && c.key), 'the key is sealed in the connection');
  ok((await state()).settings.localModels.find((l) => l.id === 'old1')?.hasKey === true, 'the app still sees that the model has a key');
  await stop(); await start(); await sleep(300); ok(!fs.readFileSync(f, 'utf8').includes('sk-PLAIN'), 'and it stays gone after another start');
  const r = await api('PATCH', '/settings', { localModels: [...(await state()).settings.localModels, { id: 'new1', name: 'New', baseUrl: 'http://127.0.0.1:8/', model: 'm2', apiKey: 'sk-PLAIN-NEW-2' }] });
  eq(r.status, 200, 'a legacy client may still send a key'); await sleep(400);
  ok(!fs.readFileSync(f, 'utf8').includes('sk-PLAIN-NEW-2') && !r.t.includes('sk-PLAIN-NEW-2'), 'it is never stored in state.json, nor sent back');
  ok(JSON.parse(fs.readFileSync(path.join(DATA, 'providers.json'), 'utf8')).connections.filter((c) => c.legacy === 'local' && c.key).length >= 2, 'it went into a sealed connection');
  eq((await api('PATCH', '/settings', { localModels: [] })).status, 200, 'cleaned up');
});
await test('docs 1: a vault password comes back only on an explicit POST {confirm:true}, never on a GET, and is not cached', async () => {
  const it = await api('POST', '/vault', { kind: 'login', site: 'example.com', username: 'me', password: 'pw-SECRET-77' });
  eq(it.status, 200, 'item saved'); const id = it.j.id; ok(id && !it.t.includes('pw-SECRET-77'), 'saving does not echo the password');
  ok(!(await api('GET', '/vault')).t.includes('pw-SECRET-77'), 'the list does not carry it');
  const g = await api('GET', `/vault/${id}/secret`); eq(g.status, 405, 'a plain GET is refused'); ok(!g.t.includes('pw-SECRET-77'), 'and carries nothing');
  const n = await api('POST', `/vault/${id}/secret`, {}); eq(n.status, 400, 'a POST without confirm is refused'); ok(!n.t.includes('pw-SECRET-77'), 'and carries nothing');
  eq((await api('POST', `/vault/${id}/secret`, { confirm: 'yes' })).status, 400, 'confirm must be true itself');
  const y = await api('POST', `/vault/${id}/secret`, { confirm: true });
  eq([y.status, y.j?.password], [200, 'pw-SECRET-77'], 'confirmed: the owner gets it');
  ok(/no-store/.test(y.h.get('cache-control') || ''), 'the answer is no-store');
  eq((await api('POST', '/vault/nope0000/secret', { confirm: true })).status, 404, 'an unknown item is 404');
  await api('DELETE', '/vault/' + id);
});

await test('the scheduler: a daily routine runs once per local day, also across clock changes, and catches up within its window', async () => {
  process.env.WITBOX_DATA = path.join(TMP, 'unit'); const R = await import('../server/routines.mjs'), S = await import('../server/store.mjs');
  S.state.settings.timezone = 'Asia/Jerusalem'; S.state.settings.language = 'en';
  const at = (iso) => Date.parse(iso), mk = (time) => ({ id: 'r', botId: 'b', enabled: true, trigger: R.normTrigger({ type: 'daily', time }), lastRun: null });
  // spring forward (27 Mar 2026, 02:00 → 03:00 in Israel): 02:30 does not exist — the routine runs once, right after the jump
  let r = mk('02:30'), runs = []; for (let t = at('2026-03-26T22:00:00Z'); t < at('2026-03-27T22:00:00Z'); t += 60000) if (R.due(r, t)) { runs.push(new Date(t).toISOString()); r.lastDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(t); r.lastRun = t; }
  eq(runs, ['2026-03-27T00:00:00.000Z'], 'spring forward: once, at 03:00 local');
  // autumn (25 Oct 2026, 02:00 → 01:00): 01:30 comes twice — the routine runs once
  r = mk('01:30'); runs = []; for (let t = at('2026-10-24T21:00:00Z'); t < at('2026-10-25T21:00:00Z'); t += 60000) if (R.due(r, t)) { runs.push(new Date(t).toISOString()); r.lastDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(t); r.lastRun = t; }
  eq(runs, ['2026-10-24T22:30:00.000Z'], 'autumn: once');
  // busy at 08:00, free at 09:20 → still runs that day; free only at 12:00 → the window (3 h) has passed
  r = mk('08:00'); ok(!R.due(r, at('2026-06-01T04:59:00Z')) && R.due(r, at('2026-06-01T05:00:00Z')) && R.due(r, at('2026-06-01T06:20:00Z')) && !R.due(r, at('2026-06-01T09:00:00Z')), 'catch-up inside a bounded window');
  // a record the scheduler cannot handle never throws out of tick()
  S.state.bots.push({ id: 'b', name: 'B' }); S.state.routines.push({ id: 'x1', botId: 'b', enabled: true, trigger: { type: 'daily', time: 5, days: null } }, { id: 'x2', botId: 'b', enabled: true, trigger: null });
  R.tick(Date.now()); ok(S.state.routines.every((x) => x.enabled === false && /internal error/.test(x.lastResult)), 'a bad record is switched off, the loop goes on');
});

await test('F16: built-in network whose control server cannot be reached says so (instead of an empty sign-in screen)', async () => {
  // a stand-in for the witbox-net sidecar that never gets a sign-in link: "needs-login", no link, no error
  const bin = path.join(TMP, 'fake-net.sh'); fs.writeFileSync(bin, '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = --status-file ] && F="$2"; shift; done\nprintf \'{"pid":%s,"state":"needs-login","authUrl":"","error":""}\' $$ > "$F"\nexec sleep 120\n', { mode: 0o755 });
  process.env.WITBOX_DATA ||= path.join(TMP, 'unit'); Object.assign(process.env, { NET_MODE: 'builtin', NET_BIN: bin }); const N = await import('../server/net.mjs');
  N.start({}); await sleep(3000);
  let st = N.status(); ok(st.state === 'needs-login' && !st.unreachable, 'at first: waiting for a sign-in link: ' + JSON.stringify([st.state, st.error]));
  await sleep(19000); st = N.status();
  ok(st.unreachable === true && /Cannot reach the Tailscale service/.test(st.error), 'after ~20 s without a link: said in words: ' + JSON.stringify([st.state, st.error]));
});

await stop().catch(() => {}); try { chrome?.kill('SIGKILL'); } catch {} await mock.close();
console.log(`\n${fail ? 'FAILED' : 'ALL PASS'} — ${pass}/${pass + fail}${skipped ? ` (${skipped} skipped)` : ''}` + (fail ? '\n  ' + failed.join('\n  ') + '\n  server log: ' + LOG : ''));
if (!fail) fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
