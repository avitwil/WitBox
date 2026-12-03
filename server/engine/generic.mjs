// The generic engine: an agent loop of our own for models reached with an API key or on a local server. It takes the
// same run description as the Claude engine and yields the same neutral events (see run in engine/claude.mjs), so the
// rest of the server does not know which engine a turn is on. Three wire protocols (engine/wire.mjs) carry the model
// calls; the session is our own transcript file; the tools are the neutral registry plus the file tools of
// engine/builtins.mjs under the names the Claude engine's built-in tools have.
// On top of the common description a run here takes: target { apiMode, baseUrl, apiKey, model, provider, quirks, label,
// price, local }, caps (engineFor's), sessionFile, summarize(text) → summary (for compaction; default: the model itself).
import fs from 'node:fs';
import crypto from 'node:crypto';
import { z } from 'zod';
import { schemaOf } from './tools.mjs';
import { builtins as makeBuiltins } from './builtins.mjs';
import { stream } from './wire.mjs';
import { ProviderError, classify, transient } from './errors.mjs';
import { costOf, effortOf } from '../providers/registry.mjs';

const sleep = (ms, signal) => new Promise((res) => { const t = setTimeout(res, ms); signal?.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true }); });
const abortErr = () => { const e = new Error('aborted'); e.name = 'AbortError'; return e; };
const add = (a, b) => { a.in += b.in; a.out += b.out; a.cacheRead += b.cacheRead; a.cacheWrite += b.cacheWrite; return a; };
const textOf = (parts) => (parts || []).filter((p) => p.type === 'text').map((p) => p.text).join('\n');
// rough size in tokens of what a request carries (only used where the provider reports no usage, and to plan compaction)
const sizeOf = (m) => (m.content || []).reduce((n, p) => n + (p.type === 'image' ? 1200 : Math.ceil(((p.text || '').length + (p.type === 'tool_use' ? JSON.stringify(p.input || {}).length + 40 : 0) + (p.raw ? JSON.stringify(p.raw).length : 0)) / 3.6)), 6);
export const estimate = (system, tools, messages) => Math.ceil(((system || '').length + JSON.stringify(tools || []).length) / 3.6) + messages.reduce((n, m) => n + sizeOf(m), 0);

// ---- the session: a transcript file, one JSON line per message after a header line
function loadSession(file, id) {
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  if (lines[0]?.id !== id) throw new Error('no such session');
  return lines.slice(1);
}
const saveSession = (file, id, messages) => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, [JSON.stringify({ v: 1, id, created: Date.now() }), ...messages.map((m) => JSON.stringify(m))].join('\n') + '\n', { mode: 0o600 }); fs.renameSync(tmp, file); };
// A transcript must always be one a provider accepts: every tool call answered, in order. (A stopped turn leaves holes.)
function mend(messages) {
  const out = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]; if (m.role === 'tool') continue; out.push(m);
    if (m.role !== 'assistant') continue;
    for (const c of m.content.filter((p) => p.type === 'tool_use')) out.push(messages.slice(i + 1).find((x) => x.role === 'tool' && x.id === c.id) || { role: 'tool', id: c.id, name: c.name, isError: true, content: [{ type: 'text', text: 'This call was interrupted before it finished; its outcome is unknown.' }] });
  }
  return out;
}

const SUMMARY_SYS = 'You compress the earlier part of a conversation between a user and an AI agent so the agent can continue it. Write a faithful summary: what the user asked for, decisions and facts established, what was done (files, commands, results that still matter), what is still open. Plain text, at most 400 words. No preamble.';
const NOTE = '[Summary of the earlier part of this conversation — it was compressed to save space]\n';

export function run(spec) {
  const t = { quirks: {}, ...spec.target }, caps = spec.caps || {}, ctxWindow = caps.ctxWindow || 128000;
  const signal = spec.abort?.signal, t0 = Date.now();
  const eff = effortOf(t.provider, t.apiMode, t.model), effortFields = eff.fields(eff.efforts.includes(spec.effort) || ['xhigh', 'max'].includes(spec.effort) && eff.efforts.length ? spec.effort : null);
  const file = spec.persist === false ? null : spec.sessionFile || null;
  let sessionId = spec.resume || 'g' + crypto.randomBytes(9).toString('base64url'), messages = [];
  if (spec.resume) { if (!file) throw new Error('no such session'); messages = mend(loadSession(file, spec.resume)); }
  const record = (m) => { messages.push(m); if (file) { try { fs.appendFileSync(file, JSON.stringify(m) + '\n'); } catch {} } };
  const rewrite = () => { if (file) saveSession(file, sessionId, messages); };

  // ---- tools: the registry under mcp__<server>__<name>, the file tools under their own names
  const todo = { todos: [] }, tools = new Map();
  const own = makeBuiltins(spec.cwd || process.cwd(), todo);
  for (const n of spec.builtins || []) if (own[n]) tools.set(n, own[n]);
  for (const r of spec.tools || []) {
    const shape = r.shape || r.inputSchema || {}, name = `mcp__${spec.toolServer || 'bot'}__${r.name}`, zo = z.object(shape);
    tools.set(name, { name, description: r.description, schema: (() => { const s = schemaOf({ shape }); delete s.$schema; return s; })(), safe: !!r.safe,
      run: async (input) => { const p = zo.safeParse(input); if (!p.success) return { isError: true, content: [{ type: 'text', text: 'Error: invalid arguments — ' + p.error.issues.slice(0, 4).map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ') }] }; return r.handler(p.data, {}); } });
  }
  const toolDefs = [...tools.values()].map((x) => ({ name: x.name, description: x.description, schema: x.schema }));
  const search = (spec.builtins || []).includes('WebSearch') && !!t.quirks.search;

  let turnAbort = null, total, steps, lastCtx = 0, repaired = false;
  const live = () => turnAbort.signal;
  const racing = (p) => new Promise((res, rej) => { const s = live(); if (s.aborted) return rej(abortErr()); const on = () => rej(abortErr()); s.addEventListener('abort', on, { once: true }); Promise.resolve(p).then(res, rej).finally(() => s.removeEventListener('abort', on)); });

  async function summarize(text) {
    if (spec.summarize) return spec.summarize(text);
    let out = '';
    for await (const e of stream({ target: t, caps, system: SUMMARY_SYS, tools: [], messages: [{ role: 'user', content: [{ type: 'text', text }] }], effortFields: {}, signal: live() })) if (e.type === 'done') { out = textOf(e.content); add(total, e.usage); }
    return out;
  }
  // Keep the request inside the model's window: first shorten old tool output (free), then replace the older part of
  // the conversation with a summary. `force` = the provider itself said the request is too long.
  async function* compact(force) {
    const limit = Math.floor(ctxWindow * (force ? 0.5 : 0.75)), size = () => Math.max(force ? 0 : lastCtx, estimate(spec.system, toolDefs, messages));
    if (size() <= limit) return;
    const keepFrom = messages.map((m, i) => (m.role === 'tool' ? i : -1)).filter((i) => i >= 0).slice(-4)[0] ?? messages.length;
    let changed = false;
    messages.forEach((m, i) => { if (m.role !== 'tool' || i >= keepFrom) return; const before = sizeOf(m); if (before < 220) return; m.content = [{ type: 'text', text: textOf(m.content).slice(0, 300) + '\n… [older tool output shortened]' }]; changed = true; });
    lastCtx = 0;
    if (size() > Math.floor(ctxWindow * 0.6)) {
      // the tail that stays as it is: from the start of a user message, at most about a third of the window
      let cut = messages.length, kept = 0;
      for (let i = messages.length - 1; i > 0; i--) { kept += sizeOf(messages[i]); if (kept > ctxWindow * 0.3) break; if (messages[i].role === 'user') cut = i; }
      if (cut === messages.length) cut = Math.max(0, messages.map((m) => m.role).lastIndexOf('user'));
      const head = messages.slice(0, cut);
      if (head.length) {
        const flat = head.map((m) => (m.role === 'user' ? 'USER: ' + textOf(m.content) : m.role === 'tool' ? `TOOL RESULT (${m.name}): ` + textOf(m.content).slice(0, 600) : 'AGENT: ' + m.content.map((p) => (p.type === 'text' ? p.text : p.type === 'tool_use' ? `[called ${p.name} ${JSON.stringify(p.input).slice(0, 300)}]` : '')).filter(Boolean).join(' '))).join('\n').slice(-Math.floor(ctxWindow * 1.5));
        let sum = ''; try { sum = String(await racing(summarize(flat)) || '').trim(); } catch (e) { if (live().aborted) throw e; }
        messages = [{ role: 'user', content: [{ type: 'text', text: NOTE + (sum || flat.slice(-2000)) }] }, ...(messages[cut]?.role === 'user' ? [{ role: 'assistant', model: t.model, content: [{ type: 'text', text: 'Understood. Continuing from there.' }] }] : []), ...messages.slice(cut)];
        changed = true;
      }
    }
    if (changed) { rewrite(); yield { type: 'compact', tokens: estimate(spec.system, toolDefs, messages) }; }
  }

  // One model step, with what belongs to a single request: short retries for passing faults, one compaction when the
  // provider says the request is too long. Nothing is repeated once text has reached the user.
  async function* step(extra) {
    for (let attempt = 0, squeezed = false; ; attempt++) {
      let shown = false;
      try {
        for await (const e of stream({ target: t, caps, system: spec.system, tools: toolDefs, messages: extra ? [...messages, extra] : messages, effortFields, search, sessionId, signal: live() })) {
          if (e.type === 'done') return e;
          shown = true; if (spec.partial || e.type === 'thinking') yield e;
        }
        throw new ProviderError('the model ended its answer without finishing it', { kind: 'server_error', provider: t.label });
      } catch (e) {
        if (live().aborted || e.name === 'AbortError') throw abortErr();
        const kind = classify(e);
        if (kind === 'context_overflow' && !squeezed && !shown) { squeezed = true; yield* compact(true); continue; }
        if (!shown && attempt < 2 && (transient(kind) || kind === 'rate_limit' && e.retryAfterMs > 0 && e.retryAfterMs <= 8000) && !t.noRetry) { await sleep(e.retryAfterMs || 700 * (attempt + 1), live()); if (live().aborted) throw abortErr(); continue; }
        throw e instanceof ProviderError ? e : new ProviderError(e.message || String(e), { kind, provider: t.label });
      }
    }
  }

  async function* callTool(c) {
    yield { type: 'tool_use', id: c.id, name: c.name, input: c.input };
    let out, tool = tools.get(c.name);
    if (c.bad != null) out = { isError: true, content: [{ type: 'text', text: 'Error: the arguments of this call were not valid JSON, so it did not run. Send the call again with a complete, valid JSON object.' }] };
    else if (!tool) out = { isError: true, content: [{ type: 'text', text: `Error: there is no tool named ${c.name}.` }] };
    else {
      let input = c.input;
      const d = spec.gate ? await racing(spec.gate(c.name, input)) : { behavior: 'allow', updatedInput: input };
      if (d.behavior !== 'allow') out = { isError: true, content: [{ type: 'text', text: d.message || 'This action is not allowed.' }] };
      else { input = d.updatedInput ?? input; try { out = await racing(tool.run(input)); } catch (e) { if (live().aborted) throw abortErr(); out = { isError: true, content: [{ type: 'text', text: 'Error: ' + (e.message || e) }] }; } }
    }
    const content = (out?.content || []).filter((p) => p.type === 'text' || p.type === 'image').map((p) => (p.type === 'image' ? { type: 'image', data: p.data, mimeType: p.mimeType } : { type: 'text', text: String(p.text) }));
    const late = spec.afterTool?.(); if (late) content.push({ type: 'text', text: late }); // what the memory found meanwhile rides on this result
    record({ role: 'tool', id: c.id, name: c.name, isError: !!out?.isError, content });
    yield { type: 'tool_result', id: c.id, isError: !!out?.isError, text: textOf((out?.content || []).filter((p) => p.type === 'text')), hasImage: content.some((p) => p.type === 'image') };
  }

  async function* turn(text) {
    turnAbort = new AbortController(); total = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }; steps = 0; repaired = false;
    const onAbort = () => turnAbort.abort(); if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
    const done = (o) => ({ type: 'result', ok: false, subtype: 'success', isError: false, text: '', errors: [], usage: total, costUsd: costOf(t.price, total), ms: Date.now() - t0, turns: steps, ...o });
    let last = '', measuredAll = true;
    try {
      record({ role: 'user', content: [{ type: 'text', text: String(text) }] });
      for (;;) {
        if (spec.maxTurns && steps >= spec.maxTurns) { yield done({ subtype: 'error_max_turns', isError: true, text: last }); return; }
        yield* compact(false);
        let r = yield* step();
        // arguments that are not JSON: ask the model once more for the same step before anything is shown or stored
        if (!repaired && r.content.some((p) => p.type === 'tool_use' && p.bad != null)) {
          repaired = true; add(total, r.usage);
          const again = yield* step({ role: 'user', content: [{ type: 'text', text: 'Your last tool call could not be read: its arguments were not valid JSON. Make the same call again with a complete, valid JSON object as arguments.' }] });
          if (again.content.some((p) => p.type === 'tool_use')) r = again; else r = { ...r, usage: add({ ...again.usage }, { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }) };
        }
        steps++;
        const sent = estimate(spec.system, toolDefs, messages);
        if (!r.measured) { measuredAll = false; r.usage = { in: sent, out: Math.ceil(r.content.reduce((n, p) => n + (p.text || '').length + (p.type === 'tool_use' ? JSON.stringify(p.input).length : 0), 0) / 3.6), cacheRead: 0, cacheWrite: 0 }; }
        add(total, r.usage); lastCtx = r.usage.in + r.usage.cacheRead + r.usage.cacheWrite + r.usage.out;
        yield { type: 'usage', usage: r.usage };
        const content = r.content.filter((p) => p.type !== 'text' || p.text);
        if (content.length) record({ role: 'assistant', model: t.model, content });
        for (const p of content) if (p.type === 'text') { last = p.text; yield { type: 'assistant', text: p.text }; }
        const calls = content.filter((p) => p.type === 'tool_use');
        if (!calls.length) {
          if (r.stop === 'max_tokens' && !last) { yield done({ subtype: 'error_during_execution', isError: true, errors: ['the model ran out of output tokens before answering'] }); return; }
          break;
        }
        // several calls in one step run one after another, unless every one of them only reads
        if (calls.length > 1 && calls.every((c) => c.bad == null && tools.get(c.name)?.safe)) {
          const evs = await Promise.all(calls.map(async (c) => { const out = []; for await (const e of callTool(c)) out.push(e); return out; }));
          for (const c of calls) yield evs[calls.indexOf(c)][0]; for (const c of calls) yield* evs[calls.indexOf(c)].slice(1);
          messages = mend(messages); // results are stored in the order of the calls
        } else for (const c of calls) yield* callTool(c);
      }
      yield done({ ok: true, text: last, ...(measuredAll ? {} : { estimated: true }) });
    } catch (e) {
      const stopped = turnAbort.signal.aborted || e.name === 'AbortError';
      if (stopped) { messages = mend(messages); rewrite(); if (signal?.aborted) throw abortErr(); yield done({ subtype: 'interrupted', isError: true, text: last }); return; } // interrupt(): this turn ends, the session lives on
      throw e;
    } finally { signal?.removeEventListener('abort', onAbort); }
  }

  let wake = null, ended = false; const queue = [];
  const events = (async function* () {
    if (file && !spec.resume) saveSession(file, sessionId, []);
    yield { type: 'init', sessionId };
    if (spec.promptStream === true) for (;;) { while (!queue.length && !ended) await new Promise((r) => (wake = r)); if (!queue.length) return; yield* turn(queue.shift()); }
    else if (spec.promptStream) for await (const p of spec.promptStream) yield* turn(p);
    else yield* turn(spec.prompt);
  })();
  return {
    [Symbol.asyncIterator]: () => events,
    push: spec.promptStream === true ? (p) => { queue.push(p); wake?.(); } : undefined,
    end: spec.promptStream === true ? () => { ended = true; wake?.(); } : undefined,
    interrupt: () => { turnAbort?.abort(); },
    connectors: async () => [], // the Claude account's connectors exist only on the Claude engine
    get messages() { return messages; }, get todos() { return todo.todos; },
  };
}
export const _test = { mend, estimate };
