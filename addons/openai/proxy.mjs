// A small translator that lets the bot engine (which speaks the Anthropic Messages API) run on OpenAI chat models:
// it listens on a random loopback port, accepts /v1/messages and answers from <base>/chat/completions.
// Every request must carry the random token of this process, so nothing else on the machine can use the key.
import http from 'node:http';
import crypto from 'node:crypto';

const rid = (p) => p + crypto.randomBytes(9).toString('base64url');
const textOf = (c) => (typeof c === 'string' ? c : (c || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'));
const image = (b) => ({ type: 'image_url', image_url: { url: b.source?.type === 'url' ? b.source.url : `data:${b.source?.media_type || 'image/png'};base64,${b.source?.data || ''}` } });

export function toOpenAI(body, model, quirks = {}) {
  const messages = [];
  let system = textOf(body.system);
  const tools = [], longDocs = [];
  for (const t of body.tools || []) {
    if (t.type && t.type !== 'custom') continue; // Anthropic server-side tools have no equivalent here
    let d = String(t.description || '');
    if (d.length > 1000) { longDocs.push(`## ${t.name}\n${d}`); d = d.slice(0, 900).replace(/\s+\S*$/, '') + ' … (the full documentation of this tool is at the end of the system message)'; }
    tools.push({ type: 'function', function: { name: t.name, description: d, parameters: t.input_schema || { type: 'object', properties: {} } } });
  }
  if (longDocs.length) system += '\n\n# Full documentation of tools with long descriptions\n' + longDocs.join('\n\n');
  if (system) messages.push({ role: 'system', content: system });
  for (const m of body.messages || []) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content || [];
    if (m.role === 'assistant') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
      const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) } }));
      if (text || calls.length) messages.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    const parts = [], late = [];
    for (const b of blocks) {
      if (b.type === 'tool_result') {
        const inner = typeof b.content === 'string' ? [{ type: 'text', text: b.content }] : b.content || [];
        let t = inner.filter((x) => x.type === 'text').map((x) => x.text).join('\n');
        const imgs = inner.filter((x) => x.type === 'image');
        if (imgs.length) { t += (t ? '\n' : '') + `[${imgs.length} image(s) returned by this tool are attached in the next message]`; late.push(...imgs.map(image)); }
        messages.push({ role: 'tool', tool_call_id: b.tool_use_id, content: (b.is_error ? 'ERROR: ' : '') + (t || '(no output)') });
      } else if (b.type === 'text') parts.push({ type: 'text', text: b.text });
      else if (b.type === 'image') parts.push(image(b));
      else if (b.type === 'document') parts.push({ type: 'text', text: '[an attached document was omitted: this model cannot read it directly]' });
    }
    const all = [...late, ...parts];
    if (all.length) messages.push({ role: 'user', content: all.every((p) => p.type === 'text') ? all.map((p) => p.text).join('\n') : all });
  }
  const out = { model, messages, stream: !!body.stream };
  if (body.max_tokens) out[quirks.max_tokens ? 'max_tokens' : 'max_completion_tokens'] = body.max_tokens;
  if (tools.length) {
    out.tools = tools;
    const c = body.tool_choice;
    if (c?.type === 'any') out.tool_choice = 'required'; else if (c?.type === 'tool') out.tool_choice = { type: 'function', function: { name: c.name } }; else if (c?.type === 'none') out.tool_choice = 'none';
  }
  const eff = body.output_config?.effort || body.effort;
  if (eff && !quirks.reasoning_effort) out.reasoning_effort = ['low', 'medium', 'high'].includes(eff) ? eff : 'high';
  if (out.stream && !quirks.stream_options) out.stream_options = { include_usage: true };
  return out;
}

const stopOf = (r, hasCalls) => (hasCalls || r === 'tool_calls' ? 'tool_use' : r === 'length' ? 'max_tokens' : 'end_turn');
const usageOf = (u) => ({ input_tokens: u?.prompt_tokens || 0, output_tokens: u?.completion_tokens || 0, cache_read_input_tokens: u?.prompt_tokens_details?.cached_tokens || 0, cache_creation_input_tokens: 0 });
const parseArgs = (s) => { try { const v = JSON.parse(s || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };

function fromOpenAI(j, model) {
  const m = j.choices?.[0]?.message || {}, content = [];
  if (m.content) content.push({ type: 'text', text: m.content });
  for (const c of m.tool_calls || []) content.push({ type: 'tool_use', id: c.id || rid('call_'), name: c.function?.name || '', input: parseArgs(c.function?.arguments) });
  return { id: rid('msg_'), type: 'message', role: 'assistant', model, content, stop_reason: stopOf(j.choices?.[0]?.finish_reason, (m.tool_calls || []).length > 0), stop_sequence: null, usage: usageOf(j.usage) };
}

async function pipeStream(up, res, model) {
  const send = (ev, data) => res.write(`event: ${ev}\ndata: ${JSON.stringify({ type: ev, ...data })}\n\n`);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  send('message_start', { message: { id: rid('msg_'), type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: usageOf(null) } });
  const ping = setInterval(() => { try { send('ping', {}); } catch {} }, 15000);
  let idx = -1, textOpen = false, finish = null, usage = null; const calls = [];
  const closeText = () => { if (textOpen) { send('content_block_stop', { index: idx }); textOpen = false; } };
  try {
    const dec = new TextDecoder(); let buf = '';
    for await (const chunk of up.body) {
      buf += dec.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim(); if (!data || data === '[DONE]') continue;
        let j; try { j = JSON.parse(data); } catch { continue; }
        if (j.error) throw new Error(j.error.message || 'upstream error');
        if (j.usage) usage = j.usage;
        const ch = j.choices?.[0]; if (!ch) continue;
        const d = ch.delta || {};
        if (d.content) {
          if (!textOpen) { idx++; textOpen = true; send('content_block_start', { index: idx, content_block: { type: 'text', text: '' } }); }
          send('content_block_delta', { index: idx, delta: { type: 'text_delta', text: d.content } });
        }
        // tool calls are collected whole and emitted at the end: their pieces may arrive interleaved
        for (const tc of d.tool_calls || []) { const c = (calls[tc.index ?? 0] ||= { id: '', name: '', args: '' }); if (tc.id) c.id = tc.id; if (tc.function?.name) c.name += tc.function.name; if (tc.function?.arguments) c.args += tc.function.arguments; }
        if (ch.finish_reason) finish = ch.finish_reason;
      }
    }
    closeText();
    const real = calls.filter((c) => c && c.name);
    for (const c of real) {
      idx++;
      send('content_block_start', { index: idx, content_block: { type: 'tool_use', id: c.id || rid('call_'), name: c.name, input: {} } });
      send('content_block_delta', { index: idx, delta: { type: 'input_json_delta', partial_json: JSON.stringify(parseArgs(c.args)) } });
      send('content_block_stop', { index: idx });
    }
    send('message_delta', { delta: { stop_reason: stopOf(finish, real.length > 0), stop_sequence: null }, usage: usageOf(usage) });
    send('message_stop', {});
  } catch (e) {
    closeText();
    send('error', { error: { type: 'api_error', message: 'OpenAI stream failed: ' + (e.message || e) } });
  } finally { clearInterval(ping); res.end(); }
}

// upstream(): { baseUrl, apiKey, fallbackModel } — read on every request, so a changed key applies at once.
export function startProxy(upstream) {
  const token = crypto.randomBytes(24).toString('base64url');
  const quirks = new Map(); // model -> request fields it rejected
  const fail = (res, status, message) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type: status === 401 ? 'authentication_error' : status === 429 ? 'rate_limit_error' : status === 404 ? 'not_found_error' : status === 400 ? 'invalid_request_error' : 'api_error', message } })); };
  const server = http.createServer(async (req, res) => {
    try {
      const same = (v) => { v = String(v || ''); return v.length === token.length && crypto.timingSafeEqual(Buffer.from(v), Buffer.from(token)); };
      if (process.env.WITBOX_ADDON_DEBUG) console.log('[openai proxy]', req.method, req.url, Object.entries(req.headers).filter(([k]) => /auth|key/i.test(k)).map(([k, v]) => `${k}:${String(v).length}`).join(' '));
      if (!same(String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')) && !same(req.headers['x-api-key'])) return fail(res, 401, 'unauthorized');
      const url = new URL(req.url, 'http://x');
      if (req.method !== 'POST') return fail(res, 404, 'not found');
      const chunks = []; for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      if (url.pathname.endsWith('/messages/count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ input_tokens: Math.ceil(JSON.stringify(body).length / 4) })); }
      if (!url.pathname.endsWith('/messages')) return fail(res, 404, 'not found');
      const up = upstream();
      if (!up.apiKey) return fail(res, 401, 'No OpenAI API key is set (Settings → Add-ons → OpenAI).');
      const model = !body.model || /^claude/i.test(body.model) ? up.fallbackModel : body.model; // the engine's own helper calls name a Claude model
      if (!model) return fail(res, 400, 'No OpenAI model is configured for bots (Settings → Add-ons → OpenAI).');
      const q = quirks.get(model) || {};
      const ac = new AbortController(); res.on('close', () => { if (!res.writableEnded) ac.abort(); });
      let r, err = '';
      for (let attempt = 0; attempt < 4; attempt++) {
        r = await fetch(up.baseUrl + '/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + up.apiKey }, body: JSON.stringify(toOpenAI(body, model, q)), signal: ac.signal });
        if (r.ok) break;
        try { const j = await r.json(); err = j.error?.message || JSON.stringify(j).slice(0, 400); } catch { err = r.statusText; }
        // a model that does not know one of the optional fields: drop it and remember
        const bad = r.status === 400 && ['reasoning_effort', 'stream_options', 'max_completion_tokens'].find((k) => err.includes(k) && !q[k === 'max_completion_tokens' ? 'max_tokens' : k]);
        if (!bad) break;
        q[bad === 'max_completion_tokens' ? 'max_tokens' : bad] = true; quirks.set(model, q);
      }
      if (!r.ok) return fail(res, r.status, `OpenAI (${model}): ${err}`);
      if (body.stream) return await pipeStream(r, res, model);
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(fromOpenAI(await r.json(), model)));
    } catch (e) { if (!res.headersSent) fail(res, 502, 'OpenAI add-on: ' + (e.message || e)); else try { res.end(); } catch {} }
  });
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, token, close: () => server.close() })); });
}
