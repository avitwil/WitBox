// The generic engine: an agent loop of our own for models reached with an API key or on a local server. It takes the
// same run description as the Claude engine and yields the same neutral events (see run in engine/claude.mjs), so the
// rest of the server does not know which engine a turn is on. Three wire protocols (engine/wire.mjs) carry the model
// calls; the session is our own transcript file; the tools are the neutral registry plus the file tools of
// engine/builtins.mjs under the names the Claude engine's built-in tools have.
// On top of the common description a run here takes: target { apiMode, baseUrl, apiKey, model, provider, quirks, label,
// price, local }, caps (engineFor's), sessionFile, summarize(text) → summary (for compaction; default: the model itself).
import fs from 'node:fs';
import crypto from 'node:crypto';
import { toolset } from './tools.mjs';
import { stream } from './wire.mjs';
import { ProviderError, classify, transient } from './errors.mjs';
import { costOf, effortOf } from '../providers/registry.mjs';
import { writeAtomic } from '../persist.mjs';

const sleep = (ms, signal) => new Promise((res) => { const t = setTimeout(res, ms); signal?.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true }); });
const abortErr = () => { const e = new Error('aborted'); e.name = 'AbortError'; return e; };
const add = (a, b) => { a.in += b.in; a.out += b.out; a.cacheRead += b.cacheRead; a.cacheWrite += b.cacheWrite; return a; };
const textOf = (parts) => (parts || []).filter((p) => p.type === 'text').map((p) => p.text).join('\n');
// rough size in tokens of what a request carries (only used where the provider reports no usage, and to plan compaction)
const sizeOf = (m) => (m.content || []).reduce((n, p) => n + (p.type === 'image' ? 1200 : Math.ceil(((p.text || '').length + (p.type === 'tool_use' ? JSON.stringify(p.input || {}).length + 40 : 0) + (p.raw ? JSON.stringify(p.raw).length : 0)) / 3.6)), 6);
export const estimate = (system, tools, messages) => Math.ceil(((system || '').length + JSON.stringify(tools || []).length) / 3.6) + messages.reduce((n, m) => n + sizeOf(m), 0);

// ---- the session: a transcript file, one JSON line per message after a header line
// A damaged transcript never crashes a turn and is never lost silently: lines that do not parse, or are not messages,
// are left out. When that leaves holes in the middle (anything but a cut-off last line), the session is not resumed:
// the error (code SESSION_DAMAGED) makes the caller start a fresh one with a recap, and say so in the chat.
const isMsg = (m) => !!m && typeof m === 'object' && !Array.isArray(m) && ['user', 'assistant', 'tool'].includes(m.role) && Array.isArray(m.content) && m.content.every((p) => p && typeof p === 'object' && typeof p.type === 'string');
function loadSession(file, id) {
  const raw = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
  const parsed = raw.map((l) => { try { return JSON.parse(l); } catch { return undefined; } });
  if (parsed[0]?.id !== id) { if (parsed[0] === undefined || !isMsg(parsed[0]) && typeof parsed[0]?.id !== 'string') throw Object.assign(new Error('the saved conversation is damaged (its first line cannot be read)'), { code: 'SESSION_DAMAGED' }); throw new Error('no such session'); }
  const body = parsed.slice(1), good = body.filter(isMsg), bad = body.length - good.length;
  if (bad && !(bad === 1 && !isMsg(body[body.length - 1]))) throw Object.assign(new Error(`the saved conversation is damaged (${bad} of ${body.length} lines cannot be read)`), { code: 'SESSION_DAMAGED', damaged: bad });
  if (bad) console.error(`session ${id}: a cut-off last line was left out`);
  return good;
}
const saveSession = (file, id, messages) => writeAtomic(file, [JSON.stringify({ v: 1, id, created: Date.now() }), ...messages.map((m) => JSON.stringify(m))].join('\n') + '\n');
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
const STEPS = '[What you already did in this turn, summarised to save space:\n';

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
  const { tools, defs: toolDefs, todo, call } = toolset(spec);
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
  // ---- keeping every request inside the model's window ------------------------------------------------------------
  // Three layers, each cheaper than the next is drastic:
  //  1. one tool result is never larger than a quarter of the window (capResult, when it is stored);
  //  2. compact(), before every step — also in the middle of a turn: old tool output and old big tool arguments become
  //     short stubs (the newest results stay whole while they fit a third of the window); if that is not enough the
  //     older part is replaced by a summary — the earlier conversation, or, in one long turn, the turn's own earlier
  //     steps (the user's request itself always stays as it was written);
  //  3. bounded(), on the copy that is sent: whatever happened above (a summary that failed, one enormous message),
  //     the request is cut to fit. A request larger than the window is never sent.
  const STUB = '\n… [older tool output removed to save space; call the tool again if you need it]';
  const resultCap = Math.max(4000, Math.min(60000, Math.floor(ctxWindow * 3.6 * 0.25)));
  function capResult(content) {
    let left = resultCap; const out = [];
    for (const p of content) {
      if (p.type !== 'text') { out.push(p); continue; }
      if (p.text.length <= left) { out.push(p); left -= p.text.length; continue; }
      out.push({ type: 'text', text: p.text.slice(0, Math.max(0, left)) + `\n… [truncated: this result was ${p.text.length} characters, more than this model can take at once. Ask for less: a narrower search, offset/limit, a selector]` }); left = 0;
    }
    return out;
  }
  const shrinkTools = (list, keepTokens) => { // → true when something was shortened
    let changed = false, kept = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (m.role === 'tool') { const sz = sizeOf(m); if (kept + sz <= keepTokens || sz < 220) { kept += sz; continue; } m.content = [{ type: 'text', text: textOf(m.content).slice(0, 300) + STUB }]; changed = true; }
      else if (m.role === 'assistant' && kept > keepTokens) for (const p of m.content) if (p.type === 'tool_use' && JSON.stringify(p.input || {}).length > 1500) { p.input = Object.fromEntries(Object.entries(p.input).map(([k, v]) => [k, typeof v === 'string' && v.length > 400 ? v.slice(0, 400) + '… [cut]' : v])); delete p.raw; changed = true; }
    }
    return changed;
  };
  async function* compact(force) {
    const limit = Math.floor(ctxWindow * (force ? 0.5 : 0.75)), size = () => Math.max(force ? 0 : lastCtx, estimate(spec.system, toolDefs, messages));
    if (size() <= limit) return;
    let changed = shrinkTools(messages, Math.floor(ctxWindow * (force ? 0.15 : 0.3)));
    lastCtx = 0;
    if (size() > Math.floor(ctxWindow * 0.6)) {
      // the tail that stays as it is: from the start of a user message, at most about a third of the window
      let cut = messages.length, kept = 0;
      for (let i = messages.length - 1; i > 0; i--) { kept += sizeOf(messages[i]); if (kept > ctxWindow * 0.3) break; if (messages[i].role === 'user') cut = i; }
      if (cut === messages.length) cut = Math.max(0, messages.map((m) => m.role).lastIndexOf('user'));
      const flatten = (list) => list.map((m) => (m.role === 'user' ? 'USER: ' + textOf(m.content) : m.role === 'tool' ? `TOOL RESULT (${m.name}): ` + textOf(m.content).slice(0, 600) : 'AGENT: ' + m.content.map((p) => (p.type === 'text' ? p.text : p.type === 'tool_use' ? `[called ${p.name} ${JSON.stringify(p.input).slice(0, 300)}]` : '')).filter(Boolean).join(' '))).join('\n').slice(-Math.floor(ctxWindow * 1.5));
      const head = messages.slice(0, cut);
      if (head.length) {
        const flat = flatten(head);
        let sum = ''; try { sum = String(await racing(summarize(flat)) || '').trim(); } catch (e) { if (live().aborted) throw e; }
        messages = [{ role: 'user', content: [{ type: 'text', text: NOTE + (sum || flat.slice(-2000)) }] }, ...(messages[cut]?.role === 'user' ? [{ role: 'assistant', model: t.model, content: [{ type: 'text', text: 'Understood. Continuing from there.' }] }] : []), ...messages.slice(cut)];
        changed = true;
      }
      // One long turn: nothing before the user's message is left to summarise, the turn's own steps are. The request
      // stays word for word; the steps between it and the recent ones become a summary attached to it.
      if (size() > Math.floor(ctxWindow * 0.6)) {
        const u = messages.map((m) => m.role).lastIndexOf('user'); let from = messages.length, keptT = 0;
        for (let i = messages.length - 1; i > u; i--) { keptT += sizeOf(messages[i]); if (keptT > ctxWindow * 0.25) break; if (messages[i].role === 'assistant') from = i; }
        const mid = u >= 0 ? messages.slice(u + 1, from) : [];
        if (mid.length >= 2) {
          const flat = flatten(mid);
          let sum = ''; try { sum = String(await racing(summarize('The user asked:\n' + textOf(messages[u].content).slice(0, 4000) + '\n\nThe agent\'s steps so far in answering it:\n' + flat)) || '').trim(); } catch (e) { if (live().aborted) throw e; }
          const base = messages[u].content.filter((p) => !(p.type === 'text' && p.text.startsWith(STEPS)));
          messages = [...messages.slice(0, u), { role: 'user', content: [...base, { type: 'text', text: STEPS + (sum || flat.slice(-3000)) + '\nContinue from there; do not repeat these steps.]' }] }, ...messages.slice(from)];
          changed = true;
        }
      }
    }
    if (changed) { rewrite(); yield { type: 'compact', tokens: estimate(spec.system, toolDefs, messages) }; }
  }
  // The last line of defence, on a copy of what is about to be sent (the stored session is not touched).
  function bounded(list) {
    const max = Math.floor(ctxWindow * 0.92), fixed = estimate(spec.system, toolDefs, []), est = (l) => fixed + l.reduce((n, m) => n + sizeOf(m), 0);
    if (est(list) <= max) return list;
    const copy = list.map((m) => ({ ...m, content: m.content.map((p) => ({ ...p })) }));
    shrinkTools(copy, Math.floor(ctxWindow * 0.1));
    for (let guard = 0; est(copy) > max && guard < 400; guard++) {
      // cut the largest piece of text in half (keeping its start and its end) until the whole fits
      let big = null; for (const m of copy) for (const p of m.content) { const len = p.type === 'text' ? p.text.length : p.type === 'tool_use' ? JSON.stringify(p.input || {}).length : 0; if (len > 400 && (!big || len > big.len)) big = { p, len }; }
      if (!big) { const i = copy.findIndex((m, k) => k > 0 && m.role !== 'user'); if (i < 0) break; copy.splice(i, 1); continue; } // nothing left to cut: the oldest step goes
      if (big.p.type === 'text') big.p.text = big.p.text.slice(0, Math.floor(big.len * 0.3)) + '\n… [cut to fit this model\'s context window] …\n' + big.p.text.slice(-Math.floor(big.len * 0.2));
      else { big.p.input = { note: 'arguments removed to fit the context window' }; delete big.p.raw; }
    }
    return mend(copy);
  }

  // One model step, with what belongs to a single request: short retries for passing faults, one compaction when the
  // provider says the request is too long. Nothing is repeated once text has reached the user.
  async function* step(extra) {
    for (let attempt = 0, squeezed = false; ; attempt++) {
      let shown = false;
      // a model that takes its time is said so (the chat shows "waiting for <provider>…") instead of looking stuck
      const slow = spec.notify ? setTimeout(() => spec.notify({ type: 'waiting', provider: t.label || t.model }), 8000) : null, heard = () => { if (slow) clearTimeout(slow); spec.notify?.({ type: 'answering' }); };
      try {
        for await (const e of stream({ target: t, caps, system: spec.system, tools: toolDefs, messages: bounded(extra ? [...messages, extra] : messages), effortFields, search, sessionId, signal: live() })) {
          if (!shown) heard();
          if (e.type === 'done') { if (e.searched || (e.content || []).some((p) => p.type === 'raw')) spec.notify?.({ type: 'outside' }); return e; }   // the provider searched the web: its results are outside content
          shown = true; if (spec.partial || e.type === 'thinking') yield e;
        }
        throw new ProviderError('the model ended its answer without finishing it', { kind: 'server_error', provider: t.label });
      } catch (e) {
        if (slow) clearTimeout(slow);
        if (live().aborted || e.name === 'AbortError') throw abortErr();
        const kind = classify(e);
        if (kind === 'context_overflow' && !squeezed && !shown) { squeezed = true; yield* compact(true); continue; }
        // A provider that said nothing at all: asking it again blindly only doubles the wait. With a fallback model
        // waiting, the turn goes there at once; without one it is asked one more time and no more.
        if (e.firstByte && (spec.hasFallback?.() || attempt >= 1)) throw e;
        if (!shown && attempt < 2 && (transient(kind) || kind === 'rate_limit' && e.retryAfterMs > 0 && e.retryAfterMs <= 8000) && !t.noRetry) { await sleep(e.retryAfterMs || 700 * (attempt + 1), live()); if (live().aborted) throw abortErr(); continue; }
        throw e instanceof ProviderError ? e : new ProviderError(e.message || String(e), { kind, provider: t.label });
      }
    }
  }

  async function* callTool(c) {
    yield { type: 'tool_use', id: c.id, name: c.name, input: c.input };
    const out = await call(c.name, c.input, { racing, bad: c.bad }), content = capResult(out.content);
    record({ role: 'tool', id: c.id, name: c.name, isError: out.isError, content });
    yield { type: 'tool_result', id: c.id, isError: out.isError, text: out.text, hasImage: out.hasImage };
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
