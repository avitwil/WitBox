// Bug reports, the owner's side (web/bugs.js) in a real browser: the one-time question, switching on, the model choice,
// an incident turned into a report, the readable preview (every field of `payload`, so nothing unseen is sent), the raw
// JSON, a body rendered inert, a change asked of the report, save → send all saved → sent, a failed send and "send
// again", delete, switching off. Nothing real is called: a throw-away HOME (no Claude sign-in), the scripted model of
// tests/mock-llm.mjs and a stand-in relay of this test. Needs a Chromium (headless shell) for the DevTools protocol:
//   node tests/bugs-ui.test.mjs          WB_TEST_PORT=<port> WB_TEST_CDP_PORT=<port> WB_CHROME=<chromium binary>
// Without a browser it says so and exits 0 (skipped).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { startMock } from './mock-llm.mjs';

const ROOT = path.resolve(import.meta.dirname, '..'), PORT = Number(process.env.WB_TEST_PORT || 47985), CDP = Number(process.env.WB_TEST_CDP_PORT || PORT + 1);
const B = `http://127.0.0.1:${PORT}`;
const CHROME = [process.env.WB_CHROME, ...(() => { try { const d = path.join(os.homedir(), '.cache/ms-playwright'); return fs.readdirSync(d).sort().reverse().flatMap((x) => [path.join(d, x, 'chrome-headless-shell-linux64/chrome-headless-shell'), path.join(d, x, 'chrome-linux/chrome')]); } catch { return []; } })(), '/usr/bin/chromium', '/usr/bin/google-chrome']
  .find((p) => p && fs.existsSync(p));
if (!CHROME) { console.log('bugs-ui: SKIPPED — no Chromium found (set WB_CHROME to a Chromium or headless-shell binary)'); process.exit(0); }

const SCR = path.join(os.homedir(), '.cache/wbl/bugsui'); fs.mkdirSync(SCR, { recursive: true });
const TMP = fs.mkdtempSync(path.join(SCR, 't-')), DATA = path.join(TMP, 'd');
let pass = 0, fail = 0; const failed = [];
async function test(name, fn) { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.message || e)); } }
const ok = (v, what) => { if (!v) throw new Error(what); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body) { const r = await fetch(B + '/api' + p, { method, headers: { 'X-CB': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); if (r.status !== 200) throw new Error(`${method} ${p} → ${r.status} ${t.slice(0, 300)}`); return JSON.parse(t); }

// ---- the stand-ins: relay and model
const relay = { fail: false, n: 0, got: [] };
const relaySrv = http.createServer(async (req, res) => {
  const c = []; for await (const x of req) c.push(x); relay.got.push(JSON.parse(Buffer.concat(c).toString() || 'null')); relay.n++;
  if (relay.fail) { res.writeHead(503, { 'content-type': 'application/json' }); return res.end('{"error":"relay is down"}'); }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, url: `https://github.com/avitwil/WitBox/issues/${relay.n}`, number: relay.n }));
});
await new Promise((r) => relaySrv.listen(0, '127.0.0.1', r));
let evil = false;
const EVIL = 'It fails. <script>window.__pwned=1</script> ![logo](https://evil.example/x.png) [click here](https://evil.example/a) <img src=x onerror="window.__pwned=2"> <a href="https://evil.example/b">x</a> <iframe src="https://evil.example/c"></iframe> **bold** `code`';
const mock = await startMock({ script: (rq) => {
  if (/You write bug reports for WitBox/.test(rq.system)) {
    const u = rq.user;
    if (/The owner asks for this change/.test(u)) { const body = (u.match(/<body>\n([\s\S]*?)\n<\/body>/) || [])[1] || ''; return { text: JSON.stringify({ title: 'Chat turn fails (revised)', body: body.replace(/## Expected[\s\S]*?(?=## Evidence)/, ''), reply: 'Removed the expected section.' }) }; }
    const asked = Number((u.match(/You have asked (\d+) of/) || [])[1]);
    if (/You have asked/.test(u) && asked < 1) return { text: JSON.stringify({ question: 'When did it start?' }) };
    return { text: JSON.stringify({ title: evil ? 'Dashboard <script>alert(1)</script> empty' : 'Chat turn fails with HTTP 500', what: evil ? EVIL : 'The turn ended with HTTP 500.', where: 'chat turn', when: 'today', steps: ['Send a message', 'Wait'], expected: 'An answer' }) };
  }
  if (/strict JSON classifier/.test(rq.system)) return { text: '{"complexity":1,"effort":"low"}' };
  if (/You are the memory of a personal AI bot/.test(rq.system)) return { text: 'MEMORY:\nnone\nSAVE:\nnone' };
  if (/PUMPKIN/.test(rq.user)) return { status: 500, error: 'upstream exploded' };
  return { text: 'ok' };
} });

// ---- the server
fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.env'), 'PC_BACKEND=containers\nWITBOX_LANG=en\n');
const env = { ...process.env, HOME: TMP, WITBOX_DATA: DATA, PORT: String(PORT), WITBOX_DEV: '1', PC_BACKEND: 'containers', WITBOX_NO_SCHEDULER: '1', WITBOX_DESK_PORT: String(Number(process.env.WB_TEST_DESK_PORT || PORT + 10)), WITBOX_REPORT_URL: `http://127.0.0.1:${relaySrv.address().port}/api/report` };
for (const k of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'INVOCATION_ID', 'JOURNAL_STREAM']) delete env[k];
const LOG = path.join(TMP, 'server.log');
const srv = spawn(process.execPath, ['--import', path.join(ROOT, 'tests/helpers/fake-pc-register.mjs'), 'index.mjs'], { cwd: path.join(ROOT, 'server'), env, stdio: ['ignore', fs.openSync(LOG, 'w'), fs.openSync(LOG, 'a')] });

// ---- the browser, over the DevTools protocol
let chrome = null, ws = null;
const pend = new Map(), errors = []; let seq = 0;
const cmd = (method, params = {}) => new Promise((r) => { const i = ++seq; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
async function ev(expression) { const r = await cmd('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error((r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text || 'error').slice(0, 400)); return r.result?.result?.value; }
async function until(expr, what, ms = 30000) { const t0 = Date.now(); let last = ''; for (;;) { try { const v = await ev(expr); if (v) return v; } catch (e) { last = e.message; } if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what + (last ? ' (' + last + ')' : '')); await sleep(150); } }
const click = (sel, text) => ev(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => ${text ? `x.textContent.includes(${JSON.stringify(text)})` : 'true'}); if (!el) throw new Error('nothing to click: ' + ${JSON.stringify(sel + ' ' + (text || ''))}); el.click(); return true; })()`);
const type = (sel, text) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const choose = (v) => ev(`(() => { const s = document.querySelector('.scontent select'); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change')); return true; })()`);
const settingsAre = (cond) => until(`fetch('/api/bugs', { headers: { 'X-CB': '1' } }).then((r) => r.json()).then((j) => (${cond})(j.settings))`, 'settings ' + cond);
const statusIs = (s) => until(`document.querySelector('.scontent h3') && document.querySelector('.scontent .pill[data-status="${s}"]')`, 'status ' + s, 40000);

// Every leaf of `payload` must be on the page, field by field: [data-k=<path>] carrying exactly the value (data-v) and
// showing it; the body's every line; and the raw JSON equal to the payload. Returns what is missing.
const CHECK_PREVIEW = `(async () => {
  const id = ${'${ID}'}; const p = (await (await fetch('/api/bugs/reports/' + id, { headers: { 'X-CB': '1' } })).json()).payload;
  const prev = document.querySelector('.bugprev'), miss = [];
  if (!prev) return ['no preview'];
  const leaves = []; (function walk(v, k) { if (v && typeof v === 'object' && !Array.isArray(v)) for (const [a, b] of Object.entries(v)) walk(b, k ? k + '.' + a : a); else if (Array.isArray(v)) v.forEach((b, i) => walk(b, k + '.' + i)); else leaves.push([k, v]); })(p, '');
  for (const [k, v] of leaves) {
    const el = prev.querySelector('[data-k="' + k + '"]');
    if (!el) { miss.push('no field ' + k); continue; }
    if (el.dataset.v !== (typeof v === 'string' ? v : JSON.stringify(v))) miss.push('value of ' + k + ': ' + el.dataset.v);
    if (k !== 'body' && !el.textContent.includes(typeof v === 'string' ? v : JSON.stringify(v))) miss.push('not shown: ' + k);
  }
  const body = prev.querySelector('[data-k="body"]').textContent.replace(/\\s+/g, ' ');
  for (const line of p.body.split('\\n')) { const t = line.replace(/^\\s*(#{1,6}\\s+|\\d+[.)]\\s+|[-*+]\\s+|>\\s?)/, '').replace(/\\*\\*([^*]+)\\*\\*/g, '$1').replace(/(^|[^\\w])_([^_]+)_(?!\\w)/g, '$1$2').replace(/\`([^\`]+)\`/g, '$1').replace(/^\\s*(\`{3,}|~{3,}).*$/, '').replace(/\\s+/g, ' ').trim(); if (t && !body.includes(t)) miss.push('body line not shown: ' + t.slice(0, 80)); }
  return miss;
})()`;

try {
  // the server, then the browser
  for (let i = 0; ; i++) { try { await api('GET', '/state'); break; } catch { if (i > 160) throw new Error('the server did not start: ' + fs.readFileSync(LOG, 'utf8').slice(-800)); await sleep(250); } }
  const dir = fs.mkdtempSync(path.join(TMP, 'chr-'));
  chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--remote-debugging-port=' + CDP, '--user-data-dir=' + dir, '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });
  let target = null; for (let i = 0; i < 80 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${CDP}/json`)).json()).find((x) => x.type === 'page'); } catch {} if (!target) await sleep(150); }
  if (!target) { console.log('bugs-ui: SKIPPED — the browser did not start (' + CHROME + ')'); process.exitCode = 0; throw Object.assign(new Error('skip'), { skip: true }); }
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && pend.has(j.id)) { pend.get(j.id)(j); pend.delete(j.id); } if (j.method === 'Runtime.exceptionThrown') errors.push(j.params.exceptionDetails?.exception?.description || j.params.exceptionDetails?.text); };
  await cmd('Runtime.enable'); await cmd('Page.enable');
  await cmd('Page.navigate', { url: B + '/assets/icon-96.png' }); await sleep(300);
  await ev(`localStorage.cbLang = 'en'; localStorage.cbSplash = '1'; localStorage.cbSplashSeen = '1'; true`);
  // a bot on the scripted model, whose turns can be made to fail
  const conn = await api('POST', '/providers', { provider: 'custom', kind: 'custom', baseUrl: mock.url + '/v1', apiMode: 'chat', label: 'Mock' });
  const MODEL = `p:${conn.id}:${conn.models[0].id}`;
  const bot = await api('POST', '/bots', { name: 'Tester', modelMode: 'manual', model: MODEL });
  let ID = '';

  await test('the one-time question shows above another settings tab; "Not now" answers it and leaves the feature off', async () => {
    await cmd('Page.navigate', { url: B + '/#/settings/general' });
    await until(`!!document.querySelector('.bugask')`, 'the question card');
    ok(await ev(`/public issue/.test(document.querySelector('.bugask').textContent) && /no chat history/.test(document.querySelector('.bugask').textContent)`), 'the card says what is and is not sent');
    await click('.bugask .btn', 'Not now');
    await settingsAre('(s) => s.asked === true && s.enabled === false');
    await until(`!document.querySelector('.bugask')`, 'the card to go');
    await cmd('Page.reload'); await until(`!!document.querySelector('.snav')`, 'settings again'); await sleep(500);
    ok(!(await ev(`!!document.querySelector('.bugask')`)), 'asked once: not shown again');
  });
  await test('the tab: switched on from its switch; it says plainly that a report becomes public', async () => {
    await cmd('Page.navigate', { url: B + '/#/settings/bugs' });
    await until(`!!document.querySelector('.scontent .sw')`, 'the switch');
    ok(await ev(`/is public/.test(document.querySelector('.scontent .pvnote').textContent) && document.querySelector('.scontent .pvnote').textContent.includes('github.com/avitwil/WitBox')`), 'the public note');
    await click('.scontent .sw'); await settingsAre('(s) => s.enabled === true');
    await until(`!!document.querySelector('.scontent select')`, 'the model choice');
  });
  await test('the model: automatic — the best, a specific model (the app\'s picker), automatic — the cheapest', async () => {
    await choose('auto-best'); await settingsAre(`(s) => s.model === 'auto-best'`);
    await choose('specific'); await until(`!!document.querySelector('.scontent .mpick')`, 'the model button');
    await click('.scontent .mpick'); await until(`!!document.querySelector('.modal .menurow')`, 'the picker');
    await ev(`[...document.querySelectorAll('.modal .menurow')].find((x) => !/Choose a model/.test(x.textContent)).click()`);
    await settingsAre(`(s) => s.model === ${JSON.stringify(MODEL)}`);
    await choose('auto-cheap'); await settingsAre(`(s) => s.model === 'auto-cheap'`);
  });
  await test('a failed turn shows as an incident; "Make a report" writes one; the preview shows every field of payload', async () => {
    await api('POST', `/bots/${bot.id}/messages`, { text: 'my PUMPKIN soup' });
    await until(`!!document.querySelector('.bugrow')`, 'the incident row', 40000);
    await click('.bugrow .btn.primary', 'Make a report');
    await statusIs('draft');
    ID = (await api('GET', '/bugs')).reports[0].id;
    const miss = await ev(CHECK_PREVIEW.replace('${ID}', JSON.stringify(ID)));
    ok(miss.length === 0, miss.join('; '));
    ok(await ev(`document.querySelector('.bugprev').textContent.includes('none is sent with this report')`), 'says that no conversation is sent');
  });
  await test('"Show exactly what is sent": the raw JSON is the payload, byte for byte', async () => {
    await click('.bugprev .btn', 'Show exactly what is sent'); await until(`!!document.querySelector('.bugraw')`, 'the raw JSON');
    const shown = await ev(`document.querySelector('.bugraw').textContent`), p = (await api('GET', '/bugs/reports/' + ID)).payload;
    ok(shown === JSON.stringify(p, null, 2), 'the raw JSON differs from the payload');
  });
  await test('asking for a change: the report comes back revised, and the conversation is then shown as sent', async () => {
    await type('[data-comp^="r:"]', 'remove the expected section');
    await click('.scontent .btn.primary', 'Ask for the change');
    await until(`/revised/.test(document.querySelector('.scontent h3')?.textContent || '') && document.querySelector('.scontent .pill[data-status="draft"]')`, 'the revised report', 40000);
    const miss = await ev(CHECK_PREVIEW.replace('${ID}', JSON.stringify(ID)));
    ok(miss.length === 0, miss.join('; '));
    ok(await ev(`!!document.querySelector('.bugprev [data-k="conversation.0.text"]')`), 'the conversation is in the preview');
  });
  await test('save → "Send all saved" (after a confirmation that says it becomes public) → sent, with the link to the issue', async () => {
    await click('.bugacts .btn', 'Save to send later'); await statusIs('saved');
    await click('.scontent .back'); await until(`!!document.querySelector('.bugrep')`, 'the list');
    await click('.scontent .btn.primary', 'Send all saved');
    await until(`!!document.querySelector('.modal .bugdlg')`, 'the confirmation');
    ok(await ev(`/published on GitHub and stay visible to everyone/.test(document.querySelector('.modal .bugdlg').textContent) && /filter can miss/.test(document.querySelector('.modal .bugdlg').textContent)`), 'the confirmation says it is published for everyone to see, and that the filter can miss details');
    ok(relay.n === 0, 'nothing was sent before the confirmation');
    await click('.modal .btn.primary');
    await until(`document.querySelector('.bugrep .pill[data-status="sent"]')`, 'sent', 30000);
    ok(relay.n === 1, 'one report reached the relay');
    const p = (await api('GET', '/bugs/reports/' + ID)).payload;
    ok(JSON.stringify(relay.got[0]) === JSON.stringify(p), 'what the relay got is exactly the payload that was shown');
    await click('.bugrep'); await until(`document.querySelector('.bugissue')`, 'the issue link');
    ok(await ev(`document.querySelector('.bugissue').href === 'https://github.com/avitwil/WitBox/issues/1'`), 'the link');
    await click('.scontent .back');
  });
  await test('a described problem: the bot asks, the owner answers; the body is rendered inert (no script, image, link or frame)', async () => {
    evil = true;
    await click('.scontent .btn', 'Describe a problem');
    ok(await ev(`/sent with the report and becomes public/.test(document.querySelector('.scontent .card').textContent)`), 'says, where the owner types, that the conversation is sent');
    await type('[data-comp="new"]', 'The dashboard stays empty');
    await click('.scontent .btn.primary', 'Start');
    await statusIs('question');
    await type('[data-comp^="r:"]', 'Since this morning'); await click('.scontent .btn.primary', 'Answer');
    await statusIs('draft');
    ID = (await api('GET', '/bugs')).reports.find((r) => r.kind === 'described').id;
    const r = await api('GET', '/bugs/reports/' + ID);
    ok(/<script>/.test(r.payload.body) && /evil|<host>/.test(r.payload.body), 'the stand-in really put the nasty text in the body: ' + r.payload.body.slice(0, 200));
    const bad = await ev(`[...document.querySelectorAll('.scontent script, .scontent img, .scontent iframe, .scontent object, .scontent embed, .scontent svg image, .bugprev a, .bugprev [data-k] svg, .bugprev [data-k] [src], .bugprev [data-k] [href], .bugconv a')].map((e) => e.outerHTML.slice(0, 80))`);
    ok(bad.length === 0, 'live elements from the report: ' + bad.join(' | '));
    const onattr = await ev(`[...document.querySelectorAll('.scontent *')].flatMap((e) => [...e.attributes].filter((a) => /^on/i.test(a.name)).map((a) => e.tagName + ' ' + a.name))`);
    ok(onattr.length === 0, 'event attributes: ' + onattr.join(', '));
    ok(await ev(`document.querySelector('.bugprev [data-k="body"]').textContent.includes('<script>window.__pwned=1</script>')`), 'the HTML is visible as the text it is');
    ok(await ev(`document.querySelector('.bugprev [data-k="title"]').textContent.includes('<script>')`), 'the title too');
    ok(await ev(`window.__pwned === undefined`), 'nothing in the report ran');
    const miss = await ev(CHECK_PREVIEW.replace('${ID}', JSON.stringify(ID)));
    ok(miss.length === 0, miss.join('; '));
  });
  await test('a failed send shows the reason; "Send again" sends it', async () => {
    relay.fail = true;
    await click('.bugacts .btn.primary', 'Send now'); await until(`!!document.querySelector('.modal .bugdlg')`, 'the confirmation');
    ok(await ev(`/conversation with the bug-report bot is published/.test(document.querySelector('.modal .bugdlg').textContent)`), 'the confirmation says the conversation goes with it');
    await click('.modal .btn.primary'); await statusIs('failed');
    ok(await ev(`/relay is down|HTTP 503/.test(document.querySelector('.scontent .pverr').textContent)`), 'the reason');
    relay.fail = false;
    await click('.bugacts .btn.primary', 'Send again'); await until(`!!document.querySelector('.modal .bugdlg')`, 'the confirmation');
    await click('.modal .btn.primary'); await statusIs('sent');
  });
  await test('cancelling the confirmation sends nothing; delete removes the report', async () => {
    const before = relay.n;
    const r = await api('POST', '/bugs/reports', { text: 'another problem' }); await until(`fetch('/api/bugs/reports/${r.id}', { headers: { 'X-CB': '1' } }).then((x) => x.json()).then((j) => j.status === 'question' || j.status === 'draft')`, 'the third report', 40000);
    await api('POST', `/bugs/reports/${r.id}/chat`, { text: 'today' });
    await until(`fetch('/api/bugs/reports/${r.id}', { headers: { 'X-CB': '1' } }).then((x) => x.json()).then((j) => j.status === 'draft')`, 'its draft', 40000);
    await click('.scontent .back'); await until(`!!document.querySelector('.bugrep[data-id="${r.id}"]')`, 'it in the list');
    await click(`.bugrep[data-id="${r.id}"]`); await statusIs('draft');
    await click('.bugacts .btn.primary', 'Send now'); await until(`!!document.querySelector('.modal .bugdlg')`, 'the confirmation');
    await click('.modal .btn', 'Back to editing'); await sleep(600);
    ok(relay.n === before, 'a cancelled send sent nothing');
    await click('.bugacts .btn.danger'); await until(`!!document.querySelector('.modal .bugdlg')`, 'the delete confirmation');
    await click('.modal .btn.danger');
    await until(`!document.querySelector('.scontent .back') && !document.querySelector('.bugrep[data-id="${r.id}"]')`, 'the report gone');
    ok(!(await api('GET', '/bugs')).reports.some((x) => x.id === r.id), 'deleted on the server');
  });
  await test('switched off from the tab: the switch, the server and the buttons agree', async () => {
    await click('.scontent .sw'); await settingsAre('(s) => s.enabled === false');
    await until(`!document.querySelector('.scontent select') && /Off\\./.test(document.querySelector('.scontent .sgroup').textContent)`, 'the off state');
    ok(await ev(`[...document.querySelectorAll('.bugrow .btn.primary')].every((b) => b.disabled)`), 'no report can be made while off');
  });
  if (errors.length) { fail++; failed.push('page errors'); console.log('  FAIL page errors\n       ' + errors.join('\n       ')); }
} catch (e) {
  if (!e.skip) { fail++; failed.push('setup'); console.log('  FAIL ' + (e.stack || e.message)); }
} finally {
  try { ws?.close(); } catch {}
  chrome?.kill('SIGKILL');
  srv.kill('SIGTERM'); await new Promise((r) => { srv.once('exit', r); setTimeout(r, 8000); });
  relaySrv.close(); mock.close?.();
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\nbugs-ui: ${pass} passed, ${fail} failed${failed.length ? ' — ' + failed.join(', ') : ''}`);
process.exit(fail ? 1 : 0);
