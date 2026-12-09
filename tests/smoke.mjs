// Scenario runner for a demo server: talks to it over HTTP (and listens on the UI socket) and checks outcomes by
// shape — models are not deterministic, so nothing here compares exact words. Every scenario spends real model
// calls; the bots are switched to the cheapest model first and each scenario runs once.
//   node tests/smoke.mjs [--port 47905] [--spawn --data <dir> [--dump <dir>]] [--out report.json] [--only plain,tool,…]
//                        [--model mock [--api chat|responses|anthropic] | --model <model id>]
// --model runs the same scenarios with the bots (and the small jobs around them) on another model: "mock" connects
// the scripted provider of tests/mock-llm.mjs (nothing is billed), "mock-cli" a subscription connection on the stand-in
// command-line agent of tests/mock-acp-agent.mjs (the CLI engine; needs --spawn), any other value is a model id the server knows.
// --spawn starts server/index.mjs itself (WITBOX_NO_SCHEDULER=1) and stops it at the end.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]?.startsWith('--') || process.argv[i + 1] == null ? true : process.argv[i + 1]; };
const PORT = Number(arg('port', 47905)), BASE = `http://127.0.0.1:${PORT}/api`, ONLY = arg('only', '') ? String(arg('only')).split(',') : null;
let CHEAP = 'claude-haiku-5-5'; const MODEL = arg('model', ''), GENERIC = !!MODEL && !/^claude-/.test(String(MODEL)), TURN_MS = Number(arg('turn-ms', 240000));
const paid = (meta) => (GENERIC ? (meta.cost === null || meta.cost >= 0) && meta.tok?.out > 0 : meta.cost > 0); // a model without a known price reports tokens and a null cost
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: { 'X-CB': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t }; }
  if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${t.slice(0, 200)}`);
  return j;
}
const msgs = async (id) => (await api('GET', `/bots/${id}/messages?limit=200`)).messages;
const botState = async (id) => (await api('GET', '/state')).bots.find((b) => b.id === id);
const textOf = (m) => (m?.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
const tools = (m, name) => (m?.blocks || []).filter((b) => b.type === 'tool' && (!name || b.name === name));

// ---- UI socket: what the web app would receive
const events = [];
function listen() {
  return new Promise((res) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/ui`);
    ws.onmessage = (e) => { try { events.push(JSON.parse(e.data)); } catch {} };
    ws.onopen = () => res(ws); ws.onerror = () => res(null);
  });
}
const evSince = (n, botId) => events.slice(n).filter((e) => !botId || e.botId === botId);

// Sends a chat message and waits for the assistant message it produces to leave "streaming". `during(msg)` is called on
// every poll while it streams (used to stop a turn or answer a card).
async function turn(botId, text, { during, body = {}, timeout = TURN_MS } = {}) {
  const known = new Set((await msgs(botId)).map((m) => m.id)), ev0 = events.length, t0 = Date.now();
  await api('POST', `/bots/${botId}/messages`, { text, ...body });
  let sawStreaming = false, m = null;
  while (Date.now() - t0 < timeout) {
    await sleep(350);
    m = (await msgs(botId)).filter((x) => x.role === 'assistant' && !known.has(x.id)).pop();
    if (!m) continue;
    if (m.status === 'streaming') { sawStreaming = true; if (during) await during(m); continue; }
    break;
  }
  if (!m || m.status === 'streaming') throw new Error('turn did not finish in time');
  await sleep(400);
  const ev = evSince(ev0, botId);
  return { msg: m, ms: Date.now() - t0, sawStreaming, statuses: [...new Set(ev.filter((e) => e.type === 'status').map((e) => String(e.status)))], streamEvents: ev.filter((e) => e.type === 'message' && e.message?.id === m.id && e.message.status === 'streaming').length, lastStatus: (ev.filter((e) => e.type === 'status').pop() || { status: 'no status event' }).status };
}

// ---- checks
const report = { startedAt: new Date().toISOString(), port: PORT, scenarios: [] };
let cur = null;
const check = (name, ok, detail) => { cur.checks.push({ name, ok: !!ok, ...(detail !== undefined ? { detail } : {}) }); if (!ok) console.log(`    ✗ ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 300) : ''}`); };
const info = (k, v) => { cur.info[k] = v; };
async function scenario(id, title, fn) {
  if (ONLY && !ONLY.includes(id)) return;
  cur = { id, title, checks: [], info: {} }; report.scenarios.push(cur);
  const t0 = Date.now();
  try { await fn(); } catch (e) { check('ran without throwing', false, String(e.message || e)); }
  cur.ms = Date.now() - t0; cur.pass = cur.checks.length > 0 && cur.checks.every((c) => c.ok);
  console.log(`${cur.pass ? 'PASS' : 'FAIL'}  ${id.padEnd(9)} ${title}  (${Math.round(cur.ms / 1000)}s, ${cur.checks.length} checks)`);
}
// what every finished assistant message must look like, whatever it says
function shape(r, { status = 'done', usage = true } = {}) {
  const m = r.msg;
  check('message status', m.status === status, m.status + (m.error ? ': ' + m.error : ''));
  check('message shape', typeof m.id === 'string' && typeof m.ts === 'number' && m.role === 'assistant' && Array.isArray(m.blocks) && m.meta && typeof m.meta === 'object');
  check('blocks have known types', m.blocks.every((b) => ['text', 'tool', 'approval', 'artifact', 'dash', 'file', 'notice', 'secret', 'takeover'].includes(b.type)), m.blocks.map((b) => b.type));
  check('tool blocks are complete', tools(m).every((b) => typeof b.id === 'string' && typeof b.name === 'string' && b.input && typeof b.input === 'object' && ['done', 'error', 'stopped'].includes(b.status)), tools(m).map((b) => [b.name, b.status]));
  check('model and effort recorded', typeof m.meta.model === 'string' && typeof m.meta.effort === 'string' && typeof m.meta.why === 'string', m.meta);
  if (usage) check('usage recorded', (GENERIC ? m.meta.cost === null || typeof m.meta.cost === 'number' : typeof m.meta.cost === 'number' && m.meta.cost > 0) && m.meta.tok?.in > 0 && m.meta.tok?.out > 0 && m.meta.ms > 0 && m.meta.turns >= 1, { cost: m.meta.cost, tok: m.meta.tok, ms: m.meta.ms, turns: m.meta.turns });
  check('bot is idle afterwards', r.lastStatus === null, r.lastStatus);
  info('meta', { model: m.meta.model, effort: m.meta.effort, why: m.meta.why, cost: m.meta.cost, tok: m.meta.tok, turns: m.meta.turns, memory: !!m.meta.memory });
  info('blocks', m.blocks.map((b) => (b.type === 'tool' ? `tool:${b.name}:${b.status}` : b.type)));
  info('statuses', r.statuses); info('streamEvents', r.streamEvents);
}

// ---- server
let child = null, mock = null, conn = null, dataDir = null;
async function up() { for (let i = 0; i < 80; i++) { try { await api('GET', '/state'); return true; } catch { await sleep(250); } } return false; }
if (arg('spawn')) {
  const here = path.dirname(fileURLToPath(import.meta.url)), data = path.resolve(String(arg('data', path.join(process.env.HOME, '.cache/wbu/data'))));
  const env = { ...process.env, WITBOX_DATA: data, WITBOX_NO_SCHEDULER: '1', PORT: String(PORT), WITBOX_DEV: '1' }; dataDir = data;
  if (MODEL === 'mock-cli') env.WITBOX_MOCK_ACP = path.join(here, 'mock-acp-agent.mjs'); // the stand-in for a vendor's command-line agent
  if (arg('dump')) env.WITBOX_DUMP_SDK = path.resolve(String(arg('dump')));
  const log = fs.openSync(String(arg('log', path.join(here, 'server.log'))), 'w');
  child = spawn(process.execPath, ['index.mjs'], { cwd: path.join(here, '../server'), env, stdio: ['ignore', log, log] });
  child.on('exit', (c) => { if (c) console.log('server exited with code', c); });
}
const stop = () => { try { child?.kill('SIGTERM'); } catch {} };
process.on('SIGINT', () => { stop(); process.exit(130); });

try {
  if (!(await up())) throw new Error('the server did not answer on port ' + PORT);
  const ws = await listen();
  const st = await api('GET', '/state');
  const pick = (id, i) => st.bots.find((b) => b.id === id) || st.bots[i];
  const A = pick('demoMax1', 0), B = pick('demoFin1', 1), C = pick('demoRsch', 2), D = pick('demoDev1', 3), E = pick('demoMail', 4);
  report.version = st.version; report.bots = { A: A.id, B: B.id, C: C.id, D: D.id, E: E.id };
  if (MODEL === 'mock') {
    const { startMock, smokeBrain } = await import('./mock-llm.mjs'), api_ = String(arg('api', 'chat'));
    mock = await startMock({ script: smokeBrain });
    conn = await api('POST', '/providers', { provider: 'custom', kind: 'custom', baseUrl: api_ === 'anthropic' ? mock.url : mock.url + '/v1', apiMode: api_, label: 'Mock (' + api_ + ')' });
    CHEAP = `p:${conn.id}:${conn.models[0].id}`; report.mock = api_;
  } else if (MODEL === 'mock-cli') {
    // a subscription connection backed by tests/mock-acp-agent.mjs: created signed out, signed in the way an owner would
    if (!dataDir) throw new Error('--model mock-cli needs --spawn (the server must be started with the stand-in agent)');
    const old = (await api('GET', '/providers')).connections.find((c) => c.provider === 'mock-cli'); if (old) await api('DELETE', '/providers/' + old.id);
    conn = await api('POST', '/providers', { provider: 'mock-cli', kind: 'subscription' });
    if (conn.status !== 'needs-login') throw new Error('a new subscription connection should need a sign-in, got ' + conn.status);
    const l = await api('POST', `/providers/${conn.id}/login`);
    if (!/^https:/.test(l.url) || !/^[A-Z0-9]{4}-/.test(l.code || '')) throw new Error('the sign-in link and code were not read: ' + JSON.stringify(l));
    fs.writeFileSync(path.join(dataDir, 'cli', 'mock', 'approve'), '1'); // "the owner finished in the browser"
    for (let i = 0; i < 60 && (await api('GET', `/providers/${conn.id}/login`)).state === 'waiting'; i++) await sleep(250);
    conn = (await api('GET', '/providers')).connections.find((c) => c.id === conn.id);
    if (conn.status !== 'ok') throw new Error('the sign-in did not finish: ' + JSON.stringify(await api('GET', `/providers/${conn.id}/login`)));
    CHEAP = `p:${conn.id}:mock-1`; report.mock = 'cli';
  } else if (MODEL) CHEAP = String(MODEL);
  if (GENERIC) { const m = st.models.find((x) => x.id === CHEAP) || (await api('GET', '/state')).models.find((x) => x.id === CHEAP); if (!m || !['generic', 'cli'].includes(m.engine)) throw new Error('not a model of a connection: ' + CHEAP); await api('PATCH', '/providers/aux', { classify: CHEAP, memory: CHEAP, draft: CHEAP, learn: CHEAP, routine: CHEAP }); }
  report.model = CHEAP;
  // cheapest model everywhere (the background learner included); every chat starts empty, so runs are comparable
  await api('PATCH', '/settings', { builderModel: CHEAP });
  for (const b of [A, B, C, D, E]) { await api('DELETE', `/bots/${b.id}/messages`); await api('PATCH', `/bots/${b.id}`, { modelMode: 'manual', model: CHEAP, effortMode: b.id === A.id ? 'auto' : 'manual', effort: 'low' }); }

  let session1 = null;
  await scenario('plain', 'a short answer streams and ends done, with usage', async () => {
    const r = await turn(A.id, 'מילת הקוד שלנו להיום היא תפוז-7391. ענה במשפט אחד קצר שקיבלת אותה.');
    shape(r);
    check('answer has text', textOf(r.msg).trim().length > 0);
    check('streamed (message events while streaming)', r.sawStreaming && r.streamEvents > 0, r.streamEvents);
    check('status went through thinking/writing', r.statuses.includes('writing') && r.statuses.includes('null'), r.statuses);
    check('effort came from the classifier', /^(low|medium|high)$/.test(r.msg.meta.effort), r.msg.meta.effort);
    const all = await msgs(A.id), u = all[all.length - 2];
    check('user message stored', u?.role === 'user' && u.blocks?.[0]?.type === 'text' && u.blocks[0].text.includes('7391'));
    const b = await botState(A.id); session1 = b.sessionId;
    check('session started', typeof b.sessionId === 'string' && b.sessionId.length > 8 && (GENERIC ? /^p:/.test(b.sessionProvider) : b.sessionProvider === 'claude') && b.ctxTokens > 0, { sessionProvider: b.sessionProvider, ctxTokens: b.ctxTokens });
  });

  await scenario('resume', 'the next message continues the same session', async () => {
    const r = await turn(A.id, 'מה הייתה מילת הקוד? ענה רק את המילה עצמה.');
    shape(r);
    check('remembers the word', textOf(r.msg).includes('7391'), textOf(r.msg).slice(0, 120));
    const b = await botState(A.id);
    check('same session id', !!session1 && b.sessionId === session1, { before: session1, after: b.sessionId });
    info('memoryChip', !!r.msg.meta.memory);
  });

  // F35: the clock is no longer in the system prompt (it would defeat the prompt cache every minute): the date is, and
  // the time rides on each message. The bot must still know both.
  await scenario('clock', 'the bot knows today\'s date and the time (the time comes with the message)', async () => {
    const zone = (await api('GET', '/state')).settings.timezone, z = !zone || zone === 'auto' ? Intl.DateTimeFormat().resolvedOptions().timeZone : zone;
    const r = await turn(A.id, 'What is the date today and what time is it now where I am? Reply with exactly one line in this form and nothing else: DATE=YYYY-MM-DD TIME=HH:MM (24-hour clock)');
    shape(r);
    const t = textOf(r.msg), m = /DATE=(\d{4}-\d{2}-\d{2})\s+TIME=(\d{1,2}):(\d{2})/.exec(t), now = Date.now();
    const local = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: z, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ms).reduce((o, p) => ((o[p.type] = p.value), o), {});
    const ok = m && [-6, -3, -2, -1, 0, 1].some((d) => { const l = local(now + d * 60000); return m[1] === `${l.year}-${l.month}-${l.day}` && Number(m[2]) === Number(l.hour) && Number(m[3]) === Number(l.minute); }) || (m && (() => { const l = local(now); const diff = Math.abs((Number(m[2]) * 60 + Number(m[3])) - (Number(l.hour) * 60 + Number(l.minute))); return m[1] === `${l.year}-${l.month}-${l.day}` && diff <= 6; })());
    check('date and time are right (within a few minutes)', !!ok, { answer: t.slice(0, 120), zone: z });
  });
  await scenario('tool', 'a mcp__bot__ tool call shows a tool block with its result', async () => {
    const r = await turn(B.id, 'הוסף לדשבורד ווידג\'ט קטן בשם "בדיקה" שמציג את המספר 42. בלי שאלות.');
    shape(r);
    const t = tools(r.msg, 'mcp__bot__dashboard_widget');
    check('dashboard_widget tool block, done, with result', t.length > 0 && t.some((b) => b.status === 'done' && typeof b.result === 'string' && b.result.length > 0), tools(r.msg).map((b) => [b.name, b.status, b.result?.slice(0, 80)]));
    check('dash block added', r.msg.blocks.some((b) => b.type === 'dash' && typeof b.widgetId === 'string' && typeof b.title === 'string'));
    check('status showed working', r.statuses.includes('working'), r.statuses);
    const d = await api('GET', '/dashboard');
    check('widget exists on the dashboard', (d.widgets || []).some((w) => w.botId === B.id));
  });

  await scenario('ui', 'a visual answer carries a ```ui block', async () => {
    const r = await turn(B.id, 'השווה בקצרה בין תה לקפה (קפאין, מחיר, זמן הכנה) כתשובה חזותית.');
    shape(r);
    check('has a ui block', /```ui\b[\s\S]+```/.test(textOf(r.msg)), textOf(r.msg).slice(0, 160));
  });

  await scenario('stop', 'stopping a running turn ends it cleanly', async () => {
    let stopped = 0;
    const r = await turn(C.id, 'כתוב חיבור מפורט של 900 מילים על ההיסטוריה של הקפה.', { during: async (m) => { if (!stopped && textOf(m).length > 40) { stopped = Date.now(); await api('POST', `/bots/${C.id}/stop`); } } });
    check('stop was sent while streaming', stopped > 0);
    shape(r, { status: 'stopped', usage: false });
    check('ended soon after the stop', stopped && Date.now() - stopped < 20000, Date.now() - stopped);
    check('kept the partial text', textOf(r.msg).length > 40);
    check('no usage on a stopped turn', r.msg.meta.cost === undefined && r.msg.meta.tok === undefined, r.msg.meta);
    check('state shows the bot idle', (await botState(C.id)).status === null);
  });

  await scenario('memory', 'the live-memory chip appears when the Brain holds something relevant', async () => {
    const r = await turn(C.id, 'מתי יום ההולדת של דנה ומה היא אוהבת?');
    shape(r);
    const mem = r.msg.meta.memory;
    check('memory chip on the message', mem && typeof mem.text === 'string' && mem.text.length > 0 && Array.isArray(mem.sources) && typeof mem.ms === 'number' && typeof mem.late === 'boolean', mem);
    check('answer uses it', /12|מרץ|קרמיקה/.test(textOf(r.msg)), textOf(r.msg).slice(0, 160));
    info('memory', mem && { late: mem.late, sources: mem.sources, history: mem.history, ms: mem.ms });
  });

  await scenario('oneshot', 'the permission-rules mapper (oneShot) returns JSON', async () => {
    const j = await api('POST', `/bots/${B.id}/rules-plan`, { rules: 'אסור לך להשתמש בכספת בשום מצב. תמיד תענה בעברית.' });
    check('shape', Array.isArray(j.changes) && Array.isArray(j.instructions), j);
    check('mapped something', j.changes.length + j.instructions.length > 0, j);
    check('vault rule became a setting', j.changes.some((c) => c.kind === 'vault' && c.level === 'never'), j.changes);
    const c = await api('GET', '/connectors');
    check('connector status is a list', Array.isArray(c.connectors) && c.connectors.every((x) => typeof x.key === 'string' && typeof x.name === 'string' && typeof x.status === 'string' && typeof x.tools === 'number'), c.connectors?.slice(0, 3));
    info('connectors', c.connectors.map((x) => `${x.name}:${x.status}:${x.tools}`));
  });

  await scenario('consult', 'one bot consults another (message_bot)', async () => {
    const before = new Set((await msgs(E.id)).map((m) => m.id));
    const r = await turn(D.id, `שאל את ${E.name} כמה זה 2 ועוד 3, וענה לי רק את התשובה שלה.`);
    shape(r);
    const t = tools(r.msg, 'mcp__bot__message_bot');
    check('message_bot tool block, done, with the reply', t.some((b) => b.status === 'done' && typeof b.result === 'string' && b.result.length > 0), tools(r.msg).map((b) => [b.name, b.status, b.result?.slice(0, 80)]));
    const fresh = (await msgs(E.id)).filter((m) => !before.has(m.id));
    check('the other bot got the message from this bot', fresh.some((m) => m.role === 'user' && m.from === D.name));
    const rep = fresh.find((m) => m.role === 'assistant');
    check('the other bot answered (source bot, done, usage)', rep?.status === 'done' && rep.meta?.source === 'bot' && paid(rep.meta), rep && { status: rep.status, meta: rep.meta });
    check('the other bot is marked unread', ((await botState(E.id)).unread || 0) > 0);
  });

  await scenario('approval', 'an approval card pauses the turn; approving continues it', async () => {
    let card = null, waiting = null;
    const r = await turn(D.id, 'לפני שאתה עונה, בקש ממני אישור בכרטיס אישור עם הכותרת "בדיקה". אחרי שאאשר ענה: אושר.', { during: async (m) => {
      const a = m.blocks.find((b) => b.type === 'approval' && b.status === 'pending');
      if (a && !card) { card = a; waiting = (await botState(D.id)).status; const ok = await api('POST', `/approvals/${a.id}`, { decision: 'allow' }); card.resolved = ok.ok; }
    } });
    check('a pending card appeared', card && typeof card.title === 'string' && card.mode === 'plain' && Array.isArray(card.items), card);
    check('bot status was waiting', waiting === 'waiting', waiting);
    check('the API accepted the decision', card?.resolved === true);
    shape(r);
    const a = r.msg.blocks.find((b) => b.type === 'approval');
    check('card ended allowed', a?.status === 'allowed', a?.status);
    check('ask_approval returned approved', tools(r.msg, 'mcp__bot__ask_approval').some((b) => b.status === 'done' && b.result === 'approved'), tools(r.msg).map((b) => [b.name, b.status, b.result]));
    check('the turn continued with text after the card', r.msg.blocks.findIndex((b) => b.type === 'text' && b.text.trim()) >= 0 && r.msg.blocks.map((b) => b.type).lastIndexOf('text') > r.msg.blocks.findIndex((b) => b.type === 'approval'), r.msg.blocks.map((b) => b.type));
  });

  await scenario('voice', 'spoken turns through the phone endpoint (warm session, two turns)', async () => {
    const ask = async (text) => {
      const { id } = await api('POST', '/mobile/ask', { botId: E.id, text });
      let rep; for (let i = 0; i < 8; i++) { rep = await api('GET', `/mobile/reply?id=${id}&wait=25000`); if (rep.done) break; }
      return rep;
    };
    const t0 = Date.now(), r1 = await ask('אמור במשפט אחד מה צבע השמיים ביום בהיר.'), ms1 = Date.now() - t0;
    check('first spoken answer', r1.done && !r1.error && typeof r1.text === 'string' && r1.text.length > 0, r1);
    const t1 = Date.now(), r2 = await ask('ואיזה צבע הזכרת עכשיו? ענה במילה אחת.'), ms2 = Date.now() - t1;
    check('second spoken answer on the same live session', r2.done && !r2.error && r2.text.length > 0, r2);
    check('it remembers the first one', /כחול|תכלת/.test(r2.text), r2.text);
    const last = (await msgs(E.id)).slice(-4).filter((m) => m.role === 'assistant');
    check('both stored as voice turns, done, with usage', last.length === 2 && last.every((m) => m.status === 'done' && m.meta.voice === true && m.meta.why === 'voice' && m.meta.effort === 'low' && paid(m.meta)), last.map((m) => ({ status: m.status, meta: m.meta, error: m.error })));
    info('ms', [ms1, ms2]); info('meta', last.map((m) => ({ cost: m.meta.cost, tok: m.meta.tok, turns: m.meta.turns })));
    const sum = await api('GET', '/mobile/summary');
    check('phone summary lists the bots', Array.isArray(sum.bots) && sum.bots.length >= 5 && sum.bots.every((b) => typeof b.path === 'string' && typeof b.last === 'string'));
    await api('POST', `/bots/${E.id}/voice`, { action: 'end' });
    await sleep(1500);
    check('idle after the conversation is closed', (await botState(E.id)).status === null);
  });

  await scenario('routine', 'a routine run is isolated; NOOP leaves no message', async () => {
    const n0 = (await msgs(B.id)).length, sess = (await botState(B.id)).sessionId;
    const r = await api('POST', '/routines', { botId: B.id, name: 'smoke', prompt: 'This is a test run. There is nothing to report: reply exactly NOOP.', trigger: { type: 'interval', minutes: 100000 } });
    await api('POST', `/routines/${r.id}/run`);
    let cur2; const t0 = Date.now();
    while (Date.now() - t0 < TURN_MS) { await sleep(700); cur2 = (await api('GET', '/state')).routines.find((x) => x.id === r.id); if (cur2?.lastStatus && cur2.lastStatus !== 'running') break; }
    check('routine finished ok', cur2?.lastStatus === 'ok', cur2 && { lastStatus: cur2.lastStatus, lastResult: cur2.lastResult });
    check('recorded as a noop run with cost', cur2?.stats?.week?.runs === 1 && cur2.stats.week.tokens > 0, cur2?.stats?.week);
    info('week', cur2?.stats?.week);
    check('no message added to the chat', (await msgs(B.id)).length === n0);
    check('the chat session was not touched', (await botState(B.id)).sessionId === sess);
    await api('DELETE', `/routines/${r.id}`);
  });

  await scenario('learn', 'the background learner runs on a conversation', async () => {
    const n0 = ((await botState(E.id)).learnLog || []).length, ev0 = events.length;
    await api('POST', '/learn', { botId: E.id });
    let b; const t0 = Date.now();
    while (Date.now() - t0 < TURN_MS) { await sleep(1500); b = await botState(E.id); if ((b.learnLog || []).length > n0) break; }
    check('learn log got a line', (b.learnLog || []).length > n0 && typeof b.learnLog[0].text === 'string' && b.learnLog[0].text.length > 0, b.learnLog?.[0]);
    info('line', b.learnLog?.[0]?.text?.slice(0, 120));
    const ev = evSince(ev0, E.id).filter((e) => e.type === 'learning').map((e) => e.on);
    check('learning on/off events', ev[0] === true && ev[ev.length - 1] === false, ev);
  });

  if (conn) await scenario('fallback', 'a rate-limited model hands the turn to the bot\'s fallback model', async () => {
    const mini = `p:${conn.id}:mock-mini`;
    await api('PATCH', `/providers/${conn.id}`, { models: { 'mock-mini': { enabled: true } } });
    const pb = await api('PATCH', `/bots/${C.id}`, { model: mini, fallbackModel: CHEAP });
    check('the bot route stores fallbackModel', pb.fallbackModel === CHEAP, pb.fallbackModel);
    const r = await turn(C.id, 'FALLBACK-TEST ענה בקצרה.');
    shape(r);
    check('the fallback model answered', /answered by mock-1/.test(textOf(r.msg)), textOf(r.msg));
    check('the message records both models', r.msg.meta.model === CHEAP && r.msg.meta.fallbackFrom === mini && r.msg.meta.failed?.[0]?.kind === 'rate_limit', r.msg.meta);
    check('the chat is told which account ran out and who carries on', r.msg.meta.quota?.length === 1 && ['short', 'hours', 'week'].includes(r.msg.meta.quota[0].kind) && r.msg.meta.quota[0].toModel === CHEAP && !!r.msg.meta.quota[0].label, r.msg.meta.quota);
    await api('PATCH', `/bots/${C.id}`, { model: CHEAP, fallbackModel: null });
    check('fallbackModel can be cleared', !('fallbackModel' in (await botState(C.id))));
  });

  if (GENERIC) await scenario('connrule', 'Claude connectors: absent off the Claude engine, and a routine that needs one says so', async () => {
    const s2 = await api('GET', '/state');
    check('every bot lists its Claude connectors', s2.bots.every((b) => Array.isArray(b.claudeConnectors)), s2.bots.map((b) => b.claudeConnectors));
    const row = s2.models.find((m) => m.id === CHEAP), cl = s2.models.find((m) => m.id === 'claude-haiku-5-5');
    check('model rows carry engine, toolTier, ctx, connectors', row?.engine === (MODEL === 'mock-cli' ? 'cli' : 'generic') && row.connectors === false && typeof row.toolTier === 'string' && [1, 2, 3].includes(row.tier) && typeof row.provider === 'string' && cl?.engine === 'claude' && typeof cl.connectors === 'boolean', { row, cl });
    const pv = await api('GET', '/providers');
    check('GET /providers shape, no secrets', Array.isArray(pv.catalog) && Array.isArray(pv.connections) && pv.claude && pv.aux && Array.isArray(pv.fallback) && !/apiKey|"key"|sealed/.test(JSON.stringify(pv.connections)), Object.keys(pv));
    const r = await api('POST', '/routines', { botId: B.id, name: 'mail check', prompt: 'Look in Gmail for new mail from the bank and tell me.', trigger: { type: 'interval', minutes: 100000 } });
    await api('POST', `/routines/${r.id}/run`);
    let cur2; const t0 = Date.now();
    while (Date.now() - t0 < 60000) { await sleep(500); cur2 = (await api('GET', '/state')).routines.find((x) => x.id === r.id); if (cur2?.lastStatus && cur2.lastStatus !== 'running') break; }
    check('the routine failed with a clear message', cur2?.lastStatus === 'error' && /Claude/.test(cur2.lastResult || '') && /Gmail/.test(cur2.lastResult || ''), cur2 && { lastStatus: cur2.lastStatus, lastResult: cur2.lastResult });
    const last = (await msgs(B.id)).pop();
    check('the user sees it in the chat', last?.status === 'error' && /Gmail/.test(last.error || ''), last && { status: last.status, error: last.error });
    await api('DELETE', `/routines/${r.id}`);
  });

  report.eventTypes = events.reduce((a, e) => { a[e.type] = (a[e.type] || 0) + 1; return a; }, {});
  try { ws?.close(); } catch {}
  if (GENERIC) await api('PATCH', '/providers/aux', { classify: null, memory: null, draft: null, learn: null, routine: null }).catch(() => {});
  if (conn) { for (const b of [A, B, C, D, E]) await api('PATCH', `/bots/${b.id}`, { model: 'claude-haiku-5-5' }).catch(() => {}); await api('PATCH', '/settings', { builderModel: 'claude-haiku-5-5' }).catch(() => {}); await api('DELETE', `/providers/${conn.id}`).catch(() => {}); }
} catch (e) { console.error('runner failed:', e.message); report.fatal = String(e.message || e); }
finally { stop(); try { await mock?.close(); } catch {} }

report.pass = !report.fatal && report.scenarios.length > 0 && report.scenarios.every((s) => s.pass);
report.cost = report.scenarios.reduce((a, s) => a + (s.info.meta?.cost || 0), 0);
const out = arg('out', '');
if (out) fs.writeFileSync(String(out), JSON.stringify(report, null, 1));
console.log(`\n${report.pass ? 'ALL PASS' : 'FAILED'} — ${report.scenarios.filter((s) => s.pass).length}/${report.scenarios.length} scenarios` + (out ? `, report: ${out}` : ''));
process.exit(report.pass ? 0 : 1);
