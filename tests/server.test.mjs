// The server as a whole, started for real on a throw-away data folder (port 47935, mock model, nothing billed):
// what it serves and with which headers, what it refuses to store, and what survives being stopped or fed a broken
// state file. Reproductions of the 1.18 findings F3, F4, F8, F11, F13, F14, F18, F21, F23, F24, F27.
//   node tests/server.test.mjs [--only name-part]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { startMock } from './mock-llm.mjs';

const ROOT = path.resolve(import.meta.dirname, '..'), PORT = 47935, CDP = 47936, BASE = `http://127.0.0.1:${PORT}`;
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
  proc = spawn(process.execPath, ['--import', path.join(ROOT, 'tests/helpers/fake-pc-register.mjs'), 'index.mjs'], { cwd: path.join(ROOT, 'server'), env: { ...process.env, WITBOX_DATA: DATA, PORT: String(PORT), PC_BACKEND: 'containers', WITBOX_DESK_PORT: '47937', ...env }, stdio: ['ignore', fs.openSync(LOG, 'a'), fs.openSync(LOG, 'a')] });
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
  await sleep(400); eq(JSON.parse(fs.readFileSync(f, 'utf8')).settings.localModels[0].apiKey, 'LOCAL-KEY-SECRET', 'saving the list back does not lose the key the client never saw');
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
