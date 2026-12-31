// A real recorded Hebrew sentence is the microphone (it repeats every 16 s). It is heard while the screen listens, again
// while the bot is still thinking, and again while the bot is speaking. Each time the words must reach the bot as a message.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process';
const ROOT = process.argv[2], WAV = process.argv[3], LIVE_MODELS = process.argv[4] || path.join(ROOT, 'data/models'), PORT = 47975, CDP = 47976, B = `http://127.0.0.1:${PORT}`;
const { default: WebSocket } = await import(path.join(ROOT, 'server/node_modules/ws/wrapper.mjs'));
const { startMock } = await import(path.join(ROOT, 'tests/mock-llm.mjs'));
const d = path.join(os.homedir(), '.cache/ms-playwright');
const CHROME = fs.readdirSync(d).sort().reverse().flatMap((x) => [path.join(d, x, 'chrome-headless-shell-linux64/chrome-headless-shell'), path.join(d, x, 'chrome-linux/chrome'), path.join(d, x, 'chrome-linux64/chrome')]).find((p) => fs.existsSync(p));
const TMP = fs.mkdtempSync(path.join(os.homedir(), '.cache/wbsrv-')), DATA = path.join(TMP, 'd'), LOG = path.join(TMP, 'server.log');
fs.mkdirSync(path.join(DATA, 'models'), { recursive: true }); fs.writeFileSync(path.join(DATA, 'config.env'), 'PC_BACKEND=containers\nWITBOX_LANG=he\n');
for (const f of fs.readdirSync(LIVE_MODELS)) if (/\.bin$/.test(f)) fs.symlinkSync(path.join(LIVE_MODELS, f), path.join(DATA, 'models', f)); // the speech-to-text model, read only
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const got = []; // what the model was sent, in order
const LONG = 'בסדר גמור. הנה תשובה ארוכה במיוחד כדי שיהיה זמן לדבר מעליה. קודם כול אני בודק את הנתונים. אחר כך אני משווה אותם לשבוע שעבר. לאחר מכן אני מסכם את הממצאים העיקריים. בסוף אני מציע שלושה צעדים להמשך. זה לוקח קצת זמן להגיד את כל זה בקול רם. ועוד משפט אחד כדי להאריך. ועוד אחד אחרון לסיום.';
const mock = await startMock({ script: (rq) => {
  if (!rq.tools.length || /^You are the memory of the bot/.test(rq.user)) return { text: 'ok' };
  got.push({ at: Date.now(), user: rq.user });
  if (/OVER your spoken answer/.test(rq.user)) return { text: 'הבנתי, מתקן.' };
  if (/while you were still working on their previous message/.test(rq.user)) return { text: LONG };
  return { headMs: 40000, text: 'תשובה ראשונה שלא אמורה להישמע.' }; // the first message: a long think
} });
const srv = spawn(process.execPath, ['--import', path.join(ROOT, 'tests/helpers/fake-pc-register.mjs'), 'index.mjs'], { cwd: path.join(ROOT, 'server'), env: { ...process.env, WITBOX_DATA: DATA, PORT: String(PORT), WITBOX_DEV: '1', PC_BACKEND: 'containers', WITBOX_DESK_PORT: String(PORT + 3), WITBOX_NO_SCHEDULER: '1' }, stdio: ['ignore', fs.openSync(LOG, 'a'), fs.openSync(LOG, 'a')] });
let chrome = null; const out = { errors: [] };
const api = async (m, p, b) => (await fetch(B + '/api' + p, { method: m, headers: { 'X-CB': '1', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined })).json();
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(B + '/api/state')).ok) break; } catch {} await sleep(150); }
  const c0 = await api('POST', '/providers', { provider: 'custom', kind: 'custom', baseUrl: mock.url + '/v1', label: 'Mock' }), MODEL = `p:${c0.id}:mock-1`;
  await api('PATCH', '/providers/aux', { classify: MODEL, memory: MODEL, draft: MODEL, learn: MODEL, routine: MODEL });
  const bot = await api('POST', '/bots', { name: 'Talk', model: MODEL, modelMode: 'manual', effortMode: 'manual', effort: 'low', learning: false });
  await sleep(9000); // the speech workers
  { const r = await fetch(B + '/api/tts', { method: 'POST', headers: { 'X-CB': '1', 'content-type': 'application/json' }, body: JSON.stringify({ text: 'בדיקה אחת שתיים שלוש', rate: 1 }) }); out.tts = r.status + ' ' + (await r.arrayBuffer()).byteLength; }
  chrome = spawn(CHROME, ['--headless', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${CDP}`, `--user-data-dir=${path.join(TMP, 'c')}`, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}`, '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
  let tgt = null; for (let i = 0; i < 60 && !tgt; i++) { try { tgt = (await (await fetch(`http://127.0.0.1:${CDP}/json`)).json()).find((t) => t.type === 'page'); } catch {} await sleep(200); }
  const ws = new WebSocket(tgt.webSocketDebuggerUrl); await new Promise((r) => ws.once('open', r));
  let id = 0; const wait = new Map();
  ws.on('message', (m) => { const j = JSON.parse(m); if (j.id && wait.has(j.id)) { wait.get(j.id)(j); wait.delete(j.id); } else if (j.method === 'Runtime.exceptionThrown') out.errors.push(j.params.exceptionDetails.exception?.description || j.params.exceptionDetails.text); });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'eval failed'); return r.result.result.value; };
  await send('Runtime.enable'); await send('Page.enable'); await send('Page.addScriptToEvaluateOnNewDocument', { source: "for (const k of ['SpeechRecognition', 'webkitSpeechRecognition']) try { Object.defineProperty(window, k, { value: undefined, configurable: true }); } catch {}" }); /* like the desktop app: no speech API, the server writes the speech down */ await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const b64 = ${JSON.stringify(fs.readFileSync(path.join(path.dirname(WAV), 'say.wav')).toString('base64'))}; const f0 = window.fetch; window.fetch = (u, o) => (String(u).endsWith('/api/tts') ? Promise.resolve(new Response(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), { status: 200, headers: { 'content-type': 'audio/wav' } })) : f0(u, o)); })()` }); /* the bot's voice: a real recording of 4 s for every sentence (this server has no speech engine) */ await send('Page.navigate', { url: `${B}/#/bot/${bot.id}` }); await sleep(3500);
  const t0 = Date.now();
  out.sr = await ev(`(async () => { window.__voiceDbg = []; const u = await import('/ui.js'), v = await import('/voice.js'); const b = u.S.bots.find((x) => x.id === ${JSON.stringify(bot.id)}); v.voiceMode(b); return { speechRecognition: !!(window.SpeechRecognition || window.webkitSpeechRecognition) }; })()`);
  // until three messages reached the model, or four minutes
  for (; Date.now() - t0 < 150000 && !got.some((g) => /OVER your spoken answer/.test(g.user)); ) await sleep(1000);
  await sleep(6000);
  out.events = (await ev('window.__voiceDbg')).map((e) => `${((e.t - t0) / 1000).toFixed(1)}s [${e.state}] ${e.ev}`);
  await ev(`document.querySelector('.voice .hang')?.click()`);
  const msgs = (await api('GET', `/bots/${bot.id}/messages?limit=50`)).messages;
  out.chat = msgs.map((m) => `${m.role} ${m.status || ''} ${((m.ts - t0) / 1000).toFixed(1)}s: ${(m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join(' ').slice(0, 70)}`);
  out.model = got.map((g) => `${((g.at - t0) / 1000).toFixed(1)}s: ${g.user.replace(/\n/g, ' | ').slice(0, 260)}`);
  out.voiceLines = fs.readFileSync(LOG, 'utf8').split('\n').filter((l) => l.startsWith('[voice]')).map((l) => l.slice(0, 200));
  ws.close();
} catch (e) { out.failed = String(e.stack || e).slice(0, 600); }
finally { try { chrome?.kill('SIGKILL'); } catch {} srv.kill('SIGTERM'); await sleep(2500); try { srv.kill('SIGKILL'); } catch {} await mock.close().catch(() => {}); fs.rmSync(TMP, { recursive: true, force: true }); }
fs.writeFileSync(process.argv[4], JSON.stringify(out, null, 1)); process.exit(0);
