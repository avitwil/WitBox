// The three wire protocols the generic engine speaks: OpenAI Chat Completions, OpenAI Responses and Anthropic Messages.
// Each one turns the engine's neutral transcript into a request and the provider's stream into the same few things:
// live { type: 'text_start' | 'text_delta' | 'thinking' } and, at the end, { type: 'done', content, usage, stop }.
// Transcript messages: { role: 'user', content: [text | image] } · { role: 'assistant', model, content: [text |
// thinking{text, sig?, raw?, wire?} | tool_use{id, name, input, bad?} | raw{wire, block}] } · { role: 'tool', id, name,
// isError, content: [text | image] }, with text = { type, text } and image = { type, data (base64), mimeType }.
import { ProviderError, noteSecret } from './errors.mjs';

const textOf = (parts) => (parts || []).filter((p) => p.type === 'text').map((p) => p.text).join('\n');
const dataUrl = (p) => `data:${p.mimeType || 'image/png'};base64,${p.data}`;
const NO_IMG = '[an image was returned here; this model cannot see images]';
const noUsage = () => ({ in: 0, out: 0, cacheRead: 0, cacheWrite: 0 });

/** Tool-call arguments as the model wrote them → an object, or null when no reading of them is valid JSON. */
export function parseArgs(s) {
  if (s && typeof s === 'object') return s;
  let t = String(s ?? '').trim(); if (!t) return {};
  const tries = [(x) => x, (x) => x.replace(/^```(?:json)?\s*|\s*```$/g, ''), (x) => x.replace(/,\s*([}\]])/g, '$1'), (x) => { const a = x.indexOf('{'), b = x.lastIndexOf('}'); return a >= 0 && b > a ? x.slice(a, b + 1) : x; }, closeOpen];
  for (const f of tries) {
    t = f(t);
    try { let v = JSON.parse(t); if (typeof v === 'string') v = JSON.parse(v); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch {}
  }
  return null;
}
// cut-off JSON: close the string and the brackets that are still open
function closeOpen(x) {
  const st = []; let str = false, esc = false;
  for (const c of x) { if (esc) { esc = false; continue; } if (str) { if (c === '\\') esc = true; else if (c === '"') str = false; continue; } if (c === '"') str = true; else if (c === '{' || c === '[') st.push(c); else if (c === '}' || c === ']') st.pop(); }
  return x + (str ? '"' : '') + st.reverse().map((c) => (c === '{' ? '}' : ']')).join('');
}

// ---- transport
// A provider that never answers is given up on quickly — FIRST_BYTE until the first byte of the answer, whether it
// withholds the response or opens it and then says nothing (a connection can set its own patience: firstByteMs). Once
// an answer has begun, a long pause inside it is allowed (idleMs): models think. A local server gets far more of both
// (providers/store.mjs: 30 min to load a model, 10 min of silence inside an answer).
// Both can be set for the whole server with WITBOX_FIRST_BYTE_MS / WITBOX_IDLE_MS (tests use short ones); set, they
// win over a connection's own values.
export const FIRST_BYTE = 45000, IDLE = 180000;
const envMs = (k) => { const v = Number(process.env[k]); return Number.isFinite(v) && v > 0 ? v : 0; };
export const patience = (t) => ({ first: envMs('WITBOX_FIRST_BYTE_MS') || t.firstByteMs || FIRST_BYTE, idle: envMs('WITBOX_IDLE_MS') || t.idleMs || IDLE });
const silent = (label) => Object.assign(new ProviderError('no answer from the provider', { kind: 'timeout', provider: label }), { firstByte: true });
// fetch() is undici, and undici has patience of its own: 300 s for the response headers and 300 s between two pieces of
// the body. That cut the long patience above short (a local model that loads for 6 minutes, a pause of 5 minutes inside
// an answer: "terminated" at 300 s). So every request carries a dispatcher whose limits lie just beyond ours — our own
// timers always decide, with our words. undici is not a package here: the class is taken from the global dispatcher
// that Node's own fetch made (a data: URL makes it without touching the network). If that ever fails, the request
// goes out on Node's default dispatcher, as before.
const agents = new Map(); let AgentClass;
async function dispatcherFor(t) {
  if (AgentClass === undefined) {
    const k = Symbol.for('undici.globalDispatcher.1');
    try { if (!globalThis[k]) await (await fetch('data:,')).text(); AgentClass = typeof globalThis[k]?.constructor === 'function' && typeof globalThis[k].dispatch === 'function' ? globalThis[k].constructor : null; } catch { AgentClass = null; }
  }
  if (!AgentClass) return undefined;
  const { first, idle } = patience(t), headersTimeout = first + 15000, bodyTimeout = Math.max(first, idle) + 15000, key = headersTimeout + ':' + bodyTimeout;
  if (!agents.has(key)) { try { agents.set(key, new AgentClass({ headersTimeout, bodyTimeout })); } catch { return undefined; } }
  return agents.get(key);
}
async function* sse(res, t) {
  const { first: firstMs, idle: idleMs } = patience(t), label = t.label || '';
  const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '', any = false;
  try {
    for (;;) {
      let timer; const idle = new Promise((_, rej) => (timer = setTimeout(() => rej(any ? new ProviderError('the model stopped sending data', { kind: 'timeout' }) : silent(label)), any ? idleMs : Math.min(idleMs, firstMs))));
      let chunk; try { chunk = await Promise.race([reader.read(), idle]); } finally { clearTimeout(timer); }
      if (chunk.done) break;
      any = true;
      buf += dec.decode(chunk.value, { stream: true });
      let i;
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        const raw = buf.slice(0, i); buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
        let event = '', data = '';
        for (const l of raw.split(/\r?\n/)) { if (l.startsWith('event:')) event = l.slice(6).trim(); else if (l.startsWith('data:')) data += (data ? '\n' : '') + l.slice(5).replace(/^ /, ''); }
        if (!data || data === '[DONE]') continue;
        let j; try { j = JSON.parse(data); } catch { continue; }
        yield { event, data: j };
      }
    }
  } finally { try { await reader.cancel(); } catch {} }
}

async function post(t, path, body, headers, signal) {
  let res; noteSecret(t.apiKey); // whatever this provider answers, our key is never repeated in an error text
  const ctl = new AbortController(), first = setTimeout(() => ctl.abort(silent(t.label)), patience(t).first), dispatcher = await dispatcherFor(t);
  const onAbort = () => ctl.abort(signal.reason); if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  try {
    res = await fetch(t.baseUrl.replace(/\/+$/, '') + path, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...headers, ...t.headers }, body: JSON.stringify(body), signal: ctl.signal, ...(dispatcher ? { dispatcher } : {}) });
  } catch (e) {
    if (signal?.aborted) { const a = new Error('aborted'); a.name = 'AbortError'; throw a; }
    if (e instanceof ProviderError) throw e;
    if (ctl.signal.reason instanceof ProviderError) throw ctl.signal.reason;
    throw new ProviderError('could not reach the provider: ' + (e.cause?.code || e.cause?.message || e.message), { kind: 'timeout', provider: t.label });
  } finally { clearTimeout(first); }
  if (!res.ok) {
    let msg = ''; try { const raw = await res.text(); try { const j = JSON.parse(raw); msg = j.error?.message || j.message || j.error?.type || (typeof j.error === 'string' ? j.error : '') || raw.slice(0, 300); } catch { msg = raw.slice(0, 300); } } catch {}
    const ra = Number(res.headers.get('retry-after')); // seconds; anything else is ignored
    throw new ProviderError(`HTTP ${res.status}: ${msg || res.statusText}`, { status: res.status, retryAfterMs: ra > 0 ? ra * 1000 : 0, provider: t.label });
  }
  return res;
}
const streamErr = (e, t) => new ProviderError(e?.message || e?.code || JSON.stringify(e || {}).slice(0, 300), { status: Number(e?.status) || 0, kind: e?.type === 'overloaded_error' ? 'overloaded' : e?.type === 'rate_limit_error' ? 'rate_limit' : undefined, provider: t.label });

// Each tool batch is followed by the images its results carried, in one user message (tool messages themselves are text).
const imagesAfter = (m, canSee) => (canSee ? (m.content || []).filter((p) => p.type === 'image') : []);
const toolText = (m, canSee, late) => { const n = (m.content || []).filter((p) => p.type === 'image').length; return (m.isError ? 'ERROR: ' : '') + (textOf(m.content) || (n ? '' : '(no output)')) + (n ? (textOf(m.content) ? '\n' : '') + (canSee ? `[${n} image(s) returned by this tool are attached${late ? ' in the next message' : ''}]` : NO_IMG) : ''); };

// ---------------------------------------------------------------- OpenAI Chat Completions
function chatBody(q) {
  const { target: t, caps } = q, messages = [];
  if (q.system) messages.push({ role: 'system', content: q.system });
  let late = [];
  const flush = () => { if (late.length) { messages.push({ role: 'user', content: late.map((p) => ({ type: 'image_url', image_url: { url: dataUrl(p) } })) }); late = []; } };
  for (const m of q.messages) {
    if (m.role === 'tool') { messages.push({ role: 'tool', tool_call_id: m.id, content: toolText(m, caps.images, true) }); late.push(...imagesAfter(m, caps.images)); continue; }
    flush();
    if (m.role === 'user') {
      const parts = m.content.map((p) => (p.type === 'image' ? (caps.images ? { type: 'image_url', image_url: { url: dataUrl(p) } } : { type: 'text', text: NO_IMG }) : { type: 'text', text: p.text }));
      messages.push({ role: 'user', content: parts.every((p) => p.type === 'text') ? parts.map((p) => p.text).join('\n') : parts });
    } else {
      const text = m.content.filter((p) => p.type === 'text').map((p) => p.text).join(''), calls = m.content.filter((p) => p.type === 'tool_use');
      const think = t.quirks.echoReasoning ? m.content.filter((p) => p.type === 'thinking').map((p) => p.text).join('') : '';
      if (text || calls.length) messages.push({ role: 'assistant', content: text || null, ...(think ? { reasoning_content: think } : {}), ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input || {}) } })) } : {}) });
    }
  }
  flush();
  const body = { model: t.model, messages, stream: true, ...(t.quirks.noStreamUsage ? {} : { stream_options: { include_usage: true } }) };
  if (q.tools.length) body.tools = q.tools.map((x) => ({ type: 'function', function: { name: x.name, description: x.description, parameters: x.schema } }));
  if (t.quirks.maxTokens) body.max_tokens = t.quirks.maxTokens;
  if (t.quirks.temperature != null) body.temperature = t.quirks.temperature;
  return { ...body, ...q.effortFields, ...t.quirks.body?.(t.model) };
}
const chatUsage = (u) => { if (!u) return null; const cached = u.prompt_tokens_details?.cached_tokens || u.prompt_cache_hit_tokens || 0; return { in: Math.max(0, (u.prompt_tokens || 0) - cached), out: u.completion_tokens || 0, cacheRead: cached, cacheWrite: 0 }; };

async function* chat(q) {
  const t = q.target, res = await post(t, '/chat/completions', chatBody(q), t.apiKey ? { authorization: 'Bearer ' + t.apiKey } : {}, q.signal);
  const calls = []; let text = '', think = '', usage = null, stop = null, open = false, inThink = false, head = '';
  const out = [];
  const say = (s) => { if (!s) return; if (!open) { open = true; out.push({ type: 'text_start' }); } text += s; out.push({ type: 'text_delta', text: s }); };
  const thought = (s) => { if (!s) return; if (!think) out.push({ type: 'thinking' }); think += s; };
  // local models often write their reasoning inline as <think>…</think> at the start of the answer
  const content = (s) => {
    if (inThink) { const k = (head + s).indexOf('</think>'); if (k < 0) { thought(s); head = (head + s).slice(-8); return; } inThink = false; const rest = (head + s).slice(k + 8); head = ''; return say(rest.replace(/^\s+/, '')); }
    if (!text && !open) { head += s; const h = head.trimStart(); if ('<think>'.startsWith(h.slice(0, 7)) && h.length < 7) return; if (h.startsWith('<think>')) { inThink = true; const r = h.slice(7); head = ''; return content(r); } s = head; head = ''; }
    say(s);
  };
  const one = (j) => {
    if (j.error) throw streamErr(j.error, t);
    if (j.usage) usage = chatUsage(j.usage);
    const c = j.choices?.[0]; if (!c) return;
    const d = c.delta || c.message || {};
    thought(d.reasoning_content || d.reasoning || '');
    if (typeof d.content === 'string') content(d.content);
    for (const tc of d.tool_calls || []) {
      const i = tc.index ?? calls.length - (tc.id ? 0 : 1), cur = (calls[i] ||= { id: '', name: '', args: '' });
      if (tc.id) cur.id = tc.id; if (tc.function?.name) cur.name += tc.function.name;
      if (tc.function?.arguments != null) cur.args += typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments);
    }
    if (c.finish_reason) stop = c.finish_reason;
  };
  if (/json/.test(res.headers.get('content-type') || '')) one(await res.json()); // a server that ignored stream: true
  else for await (const { data } of sse(res, t)) { one(data); yield* out.splice(0); }
  if (head && !inThink) say(head);
  yield* out.splice(0);
  const parts = [];
  if (think) parts.push({ type: 'thinking', text: think });
  if (text) parts.push({ type: 'text', text });
  calls.filter(Boolean).forEach((c, i) => { const input = parseArgs(c.args); parts.push({ type: 'tool_use', id: c.id || `call_${Date.now().toString(36)}${i}`, name: c.name, input: input || {}, ...(input ? {} : { bad: c.args }) }); });
  yield { type: 'done', content: parts, usage: usage || noUsage(), measured: !!usage, stop: calls.length ? 'tool_use' : stop === 'length' ? 'max_tokens' : 'end' };
}

// ---------------------------------------------------------------- OpenAI Responses
function responsesBody(q) {
  const { target: t, caps } = q, input = [];
  let late = [];
  const img = (p) => ({ type: 'input_image', image_url: dataUrl(p) });
  const flush = () => { if (late.length) { input.push({ role: 'user', content: late.map(img) }); late = []; } };
  for (const m of q.messages) {
    if (m.role === 'tool') { input.push({ type: 'function_call_output', call_id: m.id, output: toolText(m, caps.images, true) }); late.push(...imagesAfter(m, caps.images)); continue; }
    flush();
    if (m.role === 'user') input.push({ role: 'user', content: m.content.map((p) => (p.type === 'image' ? (caps.images ? img(p) : { type: 'input_text', text: NO_IMG }) : { type: 'input_text', text: p.text })) });
    else for (const p of m.content) {
      if (p.type === 'text') input.push({ role: 'assistant', content: [{ type: 'output_text', text: p.text }] });
      else if (p.type === 'tool_use') input.push({ type: 'function_call', call_id: p.id, name: p.name, arguments: JSON.stringify(p.input || {}) });
      else if (p.type === 'thinking' && p.raw && p.wire === 'responses' && m.model === t.model) input.push(p.raw); // its own reasoning items, so the model keeps its chain of thought across tool calls
    }
  }
  flush();
  const body = { model: t.model, input, stream: true, store: false, include: ['reasoning.encrypted_content'], ...(q.system ? { instructions: q.system } : {}), ...(q.sessionId ? { prompt_cache_key: q.sessionId } : {}) };
  const tools = q.tools.map((x) => ({ type: 'function', name: x.name, description: x.description, parameters: x.schema, strict: false }));
  if (q.search && t.quirks.search) tools.push({ type: 'web_search' });
  if (tools.length) body.tools = tools;
  const out = { ...body, ...q.effortFields, ...t.quirks.body?.(t.model) };
  if (!out.reasoning) delete out.include;
  return out;
}
const respUsage = (u) => { if (!u) return null; const cached = u.input_tokens_details?.cached_tokens || 0; return { in: Math.max(0, (u.input_tokens || 0) - cached), out: u.output_tokens || 0, cacheRead: cached, cacheWrite: 0 }; };

async function* responses(q) {
  const t = q.target, res = await post(t, '/responses', responsesBody(q), t.apiKey ? { authorization: 'Bearer ' + t.apiKey } : {}, q.signal);
  const parts = []; let usage = null, stop = 'end', open = false, thinking = false, searched = false;
  for await (const { data: e } of sse(res, t)) {
    const ty = e.type || '';
    if (ty === 'response.output_text.delta') { if (!open) { open = true; yield { type: 'text_start' }; } yield { type: 'text_delta', text: e.delta || '' }; }
    else if (ty === 'response.output_item.added' && e.item?.type === 'reasoning' || ty.startsWith('response.reasoning')) { if (!thinking) { thinking = true; yield { type: 'thinking' }; } }
    else if (ty === 'response.output_item.done') {
      const it = e.item || {};
      if (it.type === 'message') { const text = (it.content || []).filter((c) => c.type === 'output_text').map((c) => c.text).join(''); if (text) parts.push({ type: 'text', text }); open = false; }
      else if (it.type === 'function_call') { const input = parseArgs(it.arguments); parts.push({ type: 'tool_use', id: it.call_id || it.id, name: it.name, input: input || {}, ...(input ? {} : { bad: String(it.arguments) }) }); thinking = false; }
      else if (/web_search/.test(it.type || '')) searched = true;   // the provider's own web search ran: what it found is outside content (generic.mjs tells the server)
      else if (it.type === 'reasoning') parts.push({ type: 'thinking', text: (it.summary || []).map((s) => s.text).join('\n'), wire: 'responses', raw: { type: 'reasoning', id: it.id, summary: it.summary || [], ...(it.encrypted_content ? { encrypted_content: it.encrypted_content } : {}) } });
    } else if (ty === 'response.completed' || ty === 'response.incomplete') { usage = respUsage(e.response?.usage); if (ty === 'response.incomplete') stop = 'max_tokens'; }
    else if (ty === 'response.failed') throw streamErr(e.response?.error || { message: 'the response failed' }, t);
    else if (ty === 'error') throw streamErr(e.error || e, t);
  }
  // a reasoning item is only valid in front of the item it led to: without its encrypted body it cannot be replayed
  for (const p of parts) if (p.type === 'thinking' && !p.raw.encrypted_content) delete p.raw;
  yield { type: 'done', content: parts, usage: usage || noUsage(), measured: !!usage, searched, stop: parts.some((p) => p.type === 'tool_use') ? 'tool_use' : stop };
}

// ---------------------------------------------------------------- Anthropic Messages
function anthropicBody(q) {
  const { target: t, caps } = q, messages = [], cache = t.quirks.noCache ? null : { type: 'ephemeral' };
  const thinkOn = !!q.effortFields?.thinking;
  const push = (role, blocks) => { const last = messages[messages.length - 1]; if (last?.role === role) last.content.push(...blocks); else messages.push({ role, content: blocks }); };
  const part = (p) => (p.type === 'image' ? (caps.images ? { type: 'image', source: { type: 'base64', media_type: p.mimeType || 'image/png', data: p.data } } : { type: 'text', text: NO_IMG }) : { type: 'text', text: p.text });
  for (const m of q.messages) {
    if (m.role === 'user') push('user', m.content.map(part));
    else if (m.role === 'tool') push('user', [{ type: 'tool_result', tool_use_id: m.id, ...(m.isError ? { is_error: true } : {}), content: (m.content?.length ? m.content : [{ type: 'text', text: '(no output)' }]).map(part) }]);
    else {
      const own = m.model === t.model, blocks = [];
      for (const p of m.content) {
        if (p.type === 'text') { if (p.text) blocks.push({ type: 'text', text: p.text }); }
        else if (p.type === 'tool_use') blocks.push({ type: 'tool_use', id: p.id, name: p.name, input: p.input || {} });
        else if (p.type === 'thinking' && thinkOn && own && p.wire === 'anthropic') blocks.push(p.raw || { type: 'thinking', thinking: p.text, signature: p.sig });
        else if (p.type === 'raw' && own && p.wire === 'anthropic') blocks.push(p.block);
      }
      if (blocks.length) push('assistant', blocks);
    }
  }
  if (cache && messages.length) { const c = messages[messages.length - 1].content; const b = c[c.length - 1]; if (b.type !== 'thinking' && b.type !== 'redacted_thinking') c[c.length - 1] = { ...b, cache_control: cache }; }
  const budget = q.effortFields?.thinking?.budget_tokens || 0;
  const body = { model: t.model, max_tokens: (t.quirks.maxTokens || 8192) + budget, messages, stream: true };
  if (q.system) body.system = [{ type: 'text', text: q.system, ...(cache ? { cache_control: cache } : {}) }];
  const tools = q.tools.map((x) => ({ name: x.name, description: x.description, input_schema: x.schema }));
  if (cache && tools.length) tools[tools.length - 1] = { ...tools[tools.length - 1], cache_control: cache };
  if (q.search && t.quirks.search) tools.push({ type: 'web_search_20250305', name: 'web_search', max_uses: 5 });
  if (tools.length) body.tools = tools;
  return { ...body, ...q.effortFields, ...t.quirks.body?.(t.model) };
}

async function* anthropic(q) {
  const t = q.target, base = { ...t, baseUrl: t.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '') };
  const res = await post(base, '/v1/messages', anthropicBody(q), { 'anthropic-version': '2023-06-01', ...(t.apiKey ? { 'x-api-key': t.apiKey, ...(/anthropic\.com$/.test(new URL(base.baseUrl).hostname) ? {} : { authorization: 'Bearer ' + t.apiKey }) } : {}) }, q.signal);
  const blocks = []; const usage = noUsage(); let stop = 'end', measured = false;
  for await (const { data: e } of sse(res, t)) {
    if (e.type === 'message_start') { const u = e.message?.usage; if (u) { measured = true; usage.in = u.input_tokens || 0; usage.cacheRead = u.cache_read_input_tokens || 0; usage.cacheWrite = u.cache_creation_input_tokens || 0; usage.out = u.output_tokens || 0; } }
    else if (e.type === 'content_block_start') {
      const b = e.content_block || {}; blocks[e.index] = { ...b, _json: '' };
      if (b.type === 'text') { yield { type: 'text_start' }; if (b.text) yield { type: 'text_delta', text: b.text }; }
      else if (b.type === 'thinking' || b.type === 'redacted_thinking') yield { type: 'thinking' };
    } else if (e.type === 'content_block_delta') {
      const b = blocks[e.index], d = e.delta || {}; if (!b) continue;
      if (d.type === 'text_delta') { b.text = (b.text || '') + d.text; yield { type: 'text_delta', text: d.text }; }
      else if (d.type === 'thinking_delta') b.thinking = (b.thinking || '') + d.thinking;
      else if (d.type === 'signature_delta') b.signature = (b.signature || '') + d.signature;
      else if (d.type === 'input_json_delta') b._json += d.partial_json || '';
    } else if (e.type === 'message_delta') {
      if (e.usage) { measured = true; usage.out = e.usage.output_tokens ?? usage.out; if (e.usage.input_tokens != null) usage.in = e.usage.input_tokens; if (e.usage.cache_read_input_tokens != null) usage.cacheRead = e.usage.cache_read_input_tokens; if (e.usage.cache_creation_input_tokens != null) usage.cacheWrite = e.usage.cache_creation_input_tokens; }
      if (e.delta?.stop_reason === 'max_tokens') stop = 'max_tokens';
    } else if (e.type === 'error') throw streamErr(e.error || e, t);
  }
  const parts = [];
  for (const b of blocks.filter(Boolean)) {
    const { _json, ...raw } = b;
    if (b.type === 'text') { if (b.text) parts.push({ type: 'text', text: b.text }); }
    else if (b.type === 'thinking') parts.push({ type: 'thinking', text: b.thinking || '', sig: b.signature, wire: 'anthropic' });
    else if (b.type === 'redacted_thinking') parts.push({ type: 'thinking', text: '', wire: 'anthropic', raw });
    else if (b.type === 'tool_use') { const input = _json ? parseArgs(_json) : b.input || {}; parts.push({ type: 'tool_use', id: b.id, name: b.name, input: input || {}, ...(input ? {} : { bad: _json }) }); }
    else parts.push({ type: 'raw', wire: 'anthropic', block: _json ? { ...raw, input: parseArgs(_json) || {} } : raw }); // the provider's own tools (web search) and their results
  }
  yield { type: 'done', content: parts, usage, measured, stop: parts.some((p) => p.type === 'tool_use') ? 'tool_use' : stop };
}

const WIRES = { chat, responses, anthropic };
/**
 * One model step. q: target { apiMode, baseUrl, apiKey, model, headers, quirks, label, idleMs, firstByteMs }, caps
 * { images }, system, tools [{ name, description, schema }], messages (the transcript), effortFields (from
 * registry.effortOf), search (offer the provider's own web search), sessionId, signal.
 */
export const stream = (q) => (WIRES[q.target.apiMode] || chat)({ ...q, target: { quirks: {}, ...q.target } });
export const _test = { chatBody, responsesBody, anthropicBody, dispatcherFor };
