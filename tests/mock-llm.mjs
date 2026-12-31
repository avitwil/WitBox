// A scripted stand-in for a model provider, speaking the three wire protocols the generic engine uses: OpenAI Chat
// Completions (POST …/chat/completions), OpenAI Responses (POST …/responses) and Anthropic Messages (POST …/v1/messages),
// all streamed, plus GET …/models. A script decides every answer: script(req) → reply, where
//   req   = { wire, body, n (request number), system, user (last user text), results (tool results since the last
//             assistant message: [{ id, text }]), history (all text of the conversation), tools (names), headers }
//   reply = { text?, thinking?, calls?: [{ name, args (object, or a string sent as is — for broken JSON) }],
//             usage?: { in, out, cacheRead, cacheWrite }, status?: 401|429|500…, error?, retryAfter?, hang?: true
//             (never answers), stall?: true (stops mid-stream), stallEnd?: true (sends all its text, then stays open and silent),
//             chunkMs? (pause between text chunks), headMs? (pause before the response headers) }
// Used by tests/engine.test.mjs (a script per test) and by tests/smoke.mjs --model mock (smokeBrain below).
import http from 'node:http';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pieces = (s, n = 12) => { const out = []; for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n)); return out; };
const flat = (c) => (typeof c === 'string' ? c : (c || []).map((p) => p.text ?? p.content ?? (typeof p.output === 'string' ? p.output : '') ?? '').filter((x) => typeof x === 'string').join('\n'));

// what a request says, whichever protocol it came in
function digest(wire, body) {
  let system = '', turns = []; // turns: { role: user|assistant|tool, text, id? }
  if (wire === 'chat') for (const m of body.messages || []) { if (m.role === 'system') system = flat(m.content); else turns.push({ role: m.role, text: flat(m.content) + (m.tool_calls ? ' ' + JSON.stringify(m.tool_calls) : ''), id: m.tool_call_id }); }
  else if (wire === 'responses') { system = body.instructions || ''; for (const it of body.input || []) { if (it.type === 'function_call_output') turns.push({ role: 'tool', text: String(it.output), id: it.call_id }); else if (it.type === 'function_call') turns.push({ role: 'assistant', text: JSON.stringify(it) }); else if (it.role) turns.push({ role: it.role, text: flat(it.content) }); } }
  else { system = flat(body.system); for (const m of body.messages || []) for (const b of typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content) { if (b.type === 'tool_result') turns.push({ role: 'tool', text: flat(b.content), id: b.tool_use_id }); else if (b.type === 'text') turns.push({ role: m.role, text: b.text }); else if (b.type === 'tool_use') turns.push({ role: 'assistant', text: JSON.stringify(b) }); } }
  const lastA = turns.map((t) => t.role).lastIndexOf('assistant'), lastU = turns.map((t) => t.role).lastIndexOf('user');
  return { system, turns, user: lastU >= 0 ? turns[lastU].text : '', results: turns.slice(lastA + 1).filter((t) => t.role === 'tool'), history: turns.map((t) => t.text).join('\n'),
    tools: (body.tools || []).map((t) => t.name || t.function?.name).filter(Boolean) };
}

const ENC = {
  async chat(send, r, body, u) {
    const ch = (delta, extra = {}) => send(null, { id: 'c1', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason: null, ...extra }] });
    ch({ role: 'assistant' });
    if (r.thinking) ch({ reasoning_content: r.thinking });
    for (const p of pieces(r.text || '')) { ch({ content: p }); if (r.chunkMs) await sleep(r.chunkMs); if (r.stall) return false; }
    if (r.stallEnd) return false;
    (r.calls || []).forEach((c, i) => { const a = typeof c.args === 'string' ? c.args : JSON.stringify(c.args || {}), h = Math.ceil(a.length / 2); ch({ tool_calls: [{ index: i, id: c.id || `call_${Date.now().toString(36)}_${i}`, type: 'function', function: { name: c.name, arguments: a.slice(0, h) } }] }); ch({ tool_calls: [{ index: i, function: { arguments: a.slice(h) } }] }); });
    send(null, { id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: r.calls?.length ? 'tool_calls' : 'stop' }] });
    if (body.stream_options?.include_usage) send(null, { id: 'c1', choices: [], usage: { prompt_tokens: u.in + u.cacheRead, completion_tokens: u.out, prompt_tokens_details: { cached_tokens: u.cacheRead } } });
    send(null, '[DONE]');
  },
  async responses(send, r, body, u) {
    const ev = (type, d) => send(type, { type, ...d }); let i = 0;
    ev('response.created', { response: { id: 'resp_1', status: 'in_progress' } });
    if (r.thinking) { const item = { type: 'reasoning', id: 'rs_' + Date.now().toString(36), summary: [{ type: 'summary_text', text: r.thinking }], encrypted_content: 'ENC(' + r.thinking.length + ')' }; ev('response.output_item.added', { output_index: i, item: { ...item, summary: [] } }); ev('response.reasoning_summary_text.delta', { delta: r.thinking }); ev('response.output_item.done', { output_index: i++, item }); }
    if (r.text) {
      ev('response.output_item.added', { output_index: i, item: { type: 'message', role: 'assistant', content: [] } });
      for (const p of pieces(r.text)) { ev('response.output_text.delta', { output_index: i, delta: p }); if (r.chunkMs) await sleep(r.chunkMs); if (r.stall) return false; }
      if (r.stallEnd) return false;
      ev('response.output_item.done', { output_index: i++, item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: r.text }] } });
    }
    for (const [k, c] of (r.calls || []).entries()) { const a = typeof c.args === 'string' ? c.args : JSON.stringify(c.args || {}), item = { type: 'function_call', id: 'fc_' + k, call_id: c.id || `call_${Date.now().toString(36)}_${k}`, name: c.name, arguments: a }; ev('response.output_item.added', { output_index: i, item: { ...item, arguments: '' } }); ev('response.function_call_arguments.delta', { delta: a }); ev('response.output_item.done', { output_index: i++, item }); }
    ev('response.completed', { response: { id: 'resp_1', status: 'completed', usage: { input_tokens: u.in + u.cacheRead, output_tokens: u.out, input_tokens_details: { cached_tokens: u.cacheRead } } } });
  },
  async anthropic(send, r, body, u) {
    const ev = (type, d) => send(type, { type, ...d }); let i = 0;
    ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [], usage: { input_tokens: u.in, cache_read_input_tokens: u.cacheRead, cache_creation_input_tokens: u.cacheWrite, output_tokens: 1 } } });
    if (r.thinking) { ev('content_block_start', { index: i, content_block: { type: 'thinking', thinking: '' } }); ev('content_block_delta', { index: i, delta: { type: 'thinking_delta', thinking: r.thinking } }); ev('content_block_delta', { index: i, delta: { type: 'signature_delta', signature: 'SIG' + r.thinking.length } }); ev('content_block_stop', { index: i++ }); }
    if (r.text) {
      ev('content_block_start', { index: i, content_block: { type: 'text', text: '' } });
      for (const p of pieces(r.text)) { ev('content_block_delta', { index: i, delta: { type: 'text_delta', text: p } }); if (r.chunkMs) await sleep(r.chunkMs); if (r.stall) return false; }
      if (r.stallEnd) return false;
      ev('content_block_stop', { index: i++ });
    }
    for (const [k, c] of (r.calls || []).entries()) { const a = typeof c.args === 'string' ? c.args : JSON.stringify(c.args || {}); ev('content_block_start', { index: i, content_block: { type: 'tool_use', id: c.id || `toolu_${Date.now().toString(36)}_${k}`, name: c.name, input: {} } }); for (const p of pieces(a, 20)) ev('content_block_delta', { index: i, delta: { type: 'input_json_delta', partial_json: p } }); ev('content_block_stop', { index: i++ }); }
    ev('message_delta', { delta: { stop_reason: r.calls?.length ? 'tool_use' : 'end_turn' }, usage: { output_tokens: u.out } });
    ev('message_stop', {});
  },
};

/** Start the mock. → { url (base for chat/responses: url + '/v1'; for anthropic: url), port, requests, script (settable), models, close() } */
export async function startMock({ script = () => ({ text: 'ok' }), models = ['mock-1', 'mock-mini'] } = {}) {
  const mock = { requests: [], script, models, n: 0 };
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const url = new URL(req.url, 'http://x'), p = url.pathname.replace(/^\/v1/, '');
    if (req.method === 'GET' && p === '/models') { if (mock.modelsStatus) { res.writeHead(mock.modelsStatus, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } })); } res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ object: 'list', data: mock.models.map((m) => (typeof m === 'string' ? { id: m, object: 'model', context_length: 128000 } : m)) })); }
    const wire = p === '/chat/completions' ? 'chat' : p === '/responses' ? 'responses' : p === '/messages' ? 'anthropic' : null;
    if (req.method !== 'POST' || !wire) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"error":{"message":"not found"}}'); }
    let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch {}
    const rq = { wire, body, n: ++mock.n, headers: req.headers, ...digest(wire, body) }; mock.requests.push(rq);
    let r; try { r = await mock.script(rq); } catch (e) { r = { status: 500, error: 'mock script failed: ' + e.message }; }
    r ||= { text: '' };
    if (r.hang) return; // the client's timeout or abort ends it
    if (r.status && r.status >= 400) { res.writeHead(r.status, { 'content-type': 'application/json', ...(r.retryAfter ? { 'retry-after': String(r.retryAfter) } : {}) }); return res.end(JSON.stringify(wire === 'anthropic' ? { type: 'error', error: { type: 'api_error', message: r.error || 'error' } } : { error: { message: r.error || 'error', type: 'api_error' } })); }
    if (r.headMs) await sleep(r.headMs);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const send = (event, data) => { if (!res.writableEnded) res.write((event ? `event: ${event}\n` : '') + `data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`); };
    const out = (r.text || '').length + JSON.stringify(r.calls || []).length + (r.thinking || '').length;
    const u = { in: Math.ceil(JSON.stringify(body).length / 4), out: Math.max(1, Math.ceil(out / 4)), cacheRead: 0, cacheWrite: 0, ...r.usage };
    const done = await ENC[wire](send, r, body, u);
    if (done === false) return; // stalled on purpose: the connection stays open and silent
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  mock.port = server.address().port; mock.url = `http://127.0.0.1:${mock.port}`;
  mock.close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); });
  return mock;
}

// ---- plausible answers for the scenarios of tests/smoke.mjs, decided from what the request says
export function smokeBrain(rq) {
  const { system, user, results, history, tools } = rq, has = (n) => tools.includes(n);
  if (/strict JSON classifier/.test(system)) return { text: '{"complexity":1,"effort":"low"}' };
  if (/You compress the earlier part/.test(system)) return { text: 'Summary: the user and the bot talked; nothing is open.' };
  if (/You are the memory of a personal AI bot/.test(system)) {
    if (!results.length && has('mcp__mem__search')) return { calls: [{ name: 'mcp__mem__search', args: { query: /דנה/.test(user) ? 'דנה' : (user.match(/[\u0590-\u05ff]{3,}/) || ['user'])[0] } }] };
    const found = results.map((x) => x.text).join('\n').replace(/\s+/g, ' ').slice(0, 500);
    return { text: /\S/.test(found) && !/no (match|result)|nothing/i.test(found.slice(0, 60)) ? `MEMORY:\n- ${found}\nSAVE:\nnone` : 'MEMORY:\nnone\nSAVE:\nnone' };
  }
  if (/You maintain a personal knowledge vault/.test(system)) return { text: 'NOTHING' };
  if (/precise assistant inside the WitBox server/.test(system)) {
    if (/permission SETTINGS/.test(user)) return { text: '{"changes":[{"kind":"vault","level":"never"}],"instructions":["תמיד תענה בעברית"]}' };
    return { text: '{"name":"בוט","title":"עוזר","description":"עוזר כללי","instructions":"עוזר למשתמש.","tasks":"- לעזור","interests":["כללי"],"emoji":"🤖"}' };
  }
  // ---- a bot's turn
  if (/FALLBACK-TEST/.test(user) && rq.body.model === 'mock-mini') return { status: 429, error: 'Rate limit reached for mock-mini' };
  if (/FALLBACK-TEST/.test(user)) return { text: 'answered by ' + rq.body.model };
  const code = (history.match(/[֐-׿]+-\d{4}/g) || []).pop();
  if (/DATE=YYYY-MM-DD TIME=HH:MM/.test(user)) { // answers only from what it was given: the date line of the prompt, the time on the message
    const d = new Date(Date.parse(((system.match(/Today is \w+,? (\d{1,2} \w+ \d{4})/) || [])[1] || '') + ' 12:00Z')), t = (user.match(/\[Time now: (\d{1,2}:\d{2})[,\]]/) || [])[1];
    return { text: isNaN(d) || !t ? 'I do not know.' : `DATE=${d.toISOString().slice(0, 10)} TIME=${t.padStart(5, '0')}` };
  }
  if (/reply exactly NOOP/.test(user)) return { text: 'NOOP' };
  if (/sent to you by another bot/.test(system)) return { text: '5' };
  if (/LIVE VOICE CONVERSATION/.test(system)) return { text: /איזה צבע הזכרת/.test(user) ? (/כחול/.test(history.replace(user, '')) ? 'כחול' : 'לא זוכר') : 'השמיים כחולים ביום בהיר.' };
  if (/מילת הקוד שלנו להיום/.test(user)) return { text: `קיבלתי את מילת הקוד ${code}.`, thinking: 'The user gave a code word; acknowledge it.', chunkMs: 250 };
  if (/מה הייתה מילת הקוד/.test(user)) return { text: code || 'לא יודע' };
  if (/ווידג'ט/.test(user)) return results.length ? { text: 'הוספתי את הווידג\'ט "בדיקה" לדשבורד.' } : { calls: [{ name: 'mcp__bot__dashboard_widget', args: { title: 'בדיקה', ui: 'stat "42" "בדיקה"', size: 'small' } }] };
  if (/כתשובה חזותית/.test(user)) return { text: 'הנה השוואה קצרה:\n```ui\ncompare ["","תה","קפה"] [["קפאין","נמוך","גבוה"],["מחיר","₪8","₪12"],["זמן הכנה","3 דק׳","2 דק׳"]]\n```' };
  if (/900 מילים/.test(user)) return { text: 'ההיסטוריה של הקפה מתחילה באתיופיה. '.repeat(120), chunkMs: 25 };
  if (/יום ההולדת של דנה/.test(user)) { const mem = (user.match(/\[Memory —[\s\S]*/) || [''])[0]; return { text: mem ? 'לפי מה שאני זוכר: ' + mem.replace(/^\[Memory —[^\n]*\n?/, '').replace(/\]\s*$/, '').slice(0, 400) : 'אין לי מידע על דנה.' }; }
  if (/^שאל את /.test(user) || /שאל את .* כמה זה/.test(user)) { if (results.length) return { text: results[0].text.trim() }; const name = (user.match(/שאל את (\S+)/) || [])[1] || ''; return { calls: [{ name: 'mcp__bot__message_bot', args: { bot_name: name, message: 'כמה זה 2 ועוד 3?' } }] }; }
  if (/בקש ממני אישור/.test(user)) return results.length ? { text: /approved/.test(results[0].text) ? 'אושר.' : 'לא אושר.' } : { calls: [{ name: 'mcp__bot__ask_approval', args: { title: 'בדיקה' } }] };
  return { text: 'בסדר.' };
}
