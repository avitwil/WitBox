// The Claude engine: the Claude Agent SDK (Claude Code on the local Claude subscription) behind the engine interface.
// Nothing else in the server talks to the SDK. A run takes a neutral description (see run) and gives back a handle that
// yields neutral events, so the turn code does not know which engine it is on.
import { createRequire } from 'node:module';
import { dumpSdk } from './debug.mjs';
import { FILE_TOOLS } from './filegate.mjs';
import { fileTools } from './tools.mjs';

// The SDK costs ~55 ms of evaluation, and most of the time a server starts without needing it yet: it is loaded on the
// first run (or a little after start-up, when nothing else is waiting). sdkNow() is the same module read synchronously,
// for the code that builds options and cannot wait (and for the tests) — it only runs once the module is there, or loads it.
let loading = null, loaded = null;
const loadSdk = () => (loading ||= import('@anthropic-ai/claude-agent-sdk').then((m) => (loaded = m), (e) => { loading = null; throw e; }));
const sdkNow = () => loaded || (loaded = createRequire(import.meta.url)('@anthropic-ai/claude-agent-sdk'));
setTimeout(() => loadSdk().catch(() => {}), 2000).unref();

const FILE_NAMES = ['Read', 'Write', 'Edit', 'Glob', 'Grep'];

const userMsg = (text) => ({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '' });
const usageOf = (u) => (u ? { in: u.input_tokens || 0, out: u.output_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0 } : null);
// a registry entry becomes an SDK tool; something that already is one (an add-on written against the SDK) passes through
const sdkTool = (t) => (t.shape || !t.inputSchema ? sdkNow().tool(t.name, t.description, t.shape || {}, t.handler) : t);

export const QUIET = { DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };

// Only what the caller set is passed on: an option that is left out keeps the SDK's own default, as before.
function sdkOptions(s) {
  const o = { model: s.model, settingSources: [] };
  if (s.effort) o.effort = s.effort;
  if (s.cwd) o.cwd = s.cwd;
  if (s.addDirs) o.additionalDirectories = s.addDirs;
  // Claude Code's own opt-outs are always set: no usage telemetry, no error reports, no auto-update or other
  // non-essential traffic. What remains is the traffic of the run itself (the model, sign-in, the account's connectors).
  o.env = { ...process.env, ...QUIET, ...s.env, ...(s.toolTimeoutMs ? { MCP_TOOL_TIMEOUT: String(s.toolTimeoutMs) } : {}), ...(s.toolSearch != null ? { ENABLE_TOOL_SEARCH: s.toolSearch ? 'true' : 'false' } : {}) };
  if (s.system != null) o.systemPrompt = s.freshSystem ? { type: 'custom', prompt: s.system, snapshot: false } : s.system;
  // The file tools (Read, Write, Edit, Glob, Grep) are never the SDK's own: those resolve the path again when they open
  // it, after the permission gate checked it — and the bot's computer can re-point a link in its shared folders in
  // between. WitBox's own tools (builtins.mjs) open exactly the path the gate approved (engine/filegate.mjs); they are
  // served on the bot's tool server (mcp__bot__Read …) and reported back under their plain names.
  const files = (s.fileTools || s.builtins || []).filter((n) => FILE_NAMES.includes(n)); // a caller that asked for "Read" among the built-ins gets ours
  if (s.builtins) o.tools = s.builtins.filter((n) => !FILE_TOOLS[n]);
  if (s.tools || files.length) { const name = s.toolServer || 'bot', all = [...(s.tools || []).map(sdkTool), ...(files.length ? fileTools(s, files).map(sdkTool) : [])]; o.mcpServers = all.length ? { [name]: sdkNow().createSdkMcpServer({ name, version: '1.0.0', tools: all, alwaysLoad: true }) } : {}; }
  // the SDK's own file tools are refused by name as well, whatever list of built-ins was asked for
  o.disallowedTools = [...new Set([...(s.disallowed || []), ...Object.keys(FILE_TOOLS)])];
  if (s.gate) { o.permissionMode = 'default'; o.canUseTool = async (name, input) => { const d = await s.gate(name, input); return d.behavior === 'allow' ? { behavior: 'allow', updatedInput: d.updatedInput ?? input } : { behavior: 'deny', message: d.message || 'This action is not allowed.' }; }; }
  if (s.partial) o.includePartialMessages = true;
  if (s.abort) o.abortController = s.abort;
  if (s.maxTurns) o.maxTurns = s.maxTurns;
  if (s.persist != null) o.persistSession = s.persist;
  if (s.resume) o.resume = s.resume;
  if (s.strictMcp) o.strictMcpConfig = true;
  // preTool(name, input) → a sentence when the call must not run. It is asked before EVERY tool call, also the ones the
  // SDK would let through without asking the gate (a read inside the working directory): the file rules of the server
  // (real paths, files the server keeps) hold there too.
  const hooks = {};
  if (s.preTool) hooks.PreToolUse = [{ hooks: [async (h) => { let no = null; try { no = s.preTool(h?.tool_name, h?.tool_input || {}); } catch (e) { no = 'This call could not be checked: ' + (e.message || e); } return no ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: no } } : {}; }] }];
  if (s.afterTool) hooks.PostToolUse = [{ hooks: [async () => { const t = s.afterTool(); return t ? { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: t } } : {}; }] }];
  if (Object.keys(hooks).length) o.hooks = hooks;
  return o;
}

// mcp__<server>__Read (our own file tool on the bot's tool server) is reported as Read, as on every other engine
const plain = (n) => { const m = /^mcp__bot__(Read|Write|Edit|Glob|Grep)$/.exec(n || ''); return m ? m[1] : n; };
// One SDK message → the neutral events it stands for. What a sub-agent of the SDK says stays inside the engine.
function* neutral(m) {
  if (m.type === 'result') yield { type: 'result', ok: m.subtype === 'success' && !m.is_error, subtype: m.subtype, isError: !!m.is_error, text: typeof m.result === 'string' ? m.result : '', errors: m.errors || [], usage: usageOf(m.usage), costUsd: m.total_cost_usd || 0, ms: m.duration_ms, turns: m.num_turns };
  else if (m.type === 'system' && m.subtype === 'init') yield { type: 'init', sessionId: m.session_id };
  else if (m.parent_tool_use_id) return;
  else if (m.type === 'stream_event') {
    const e = m.event;
    if (e.type === 'content_block_start' && e.content_block?.type === 'text') yield { type: 'text_start' };
    else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') yield { type: 'text_delta', text: e.delta.text };
    else if (e.type === 'content_block_start' && e.content_block?.type === 'thinking') yield { type: 'thinking' };
  } else if (m.type === 'assistant') {
    if (m.message.usage) yield { type: 'usage', usage: usageOf(m.message.usage) }; // of this model step: its input side is the size of the context now
    for (const c of m.message.content || []) {
      if (c.type === 'text') yield { type: 'assistant', text: c.text };
      else if (c.type === 'tool_use') yield { type: 'tool_use', id: c.id, name: plain(c.name), input: c.input };
    }
  } else if (m.type === 'user' && Array.isArray(m.message?.content)) {
    for (const c of m.message.content) {
      if (c.type !== 'tool_result') continue;
      const parts = Array.isArray(c.content) ? c.content : null;
      yield { type: 'tool_result', id: c.tool_use_id, isError: !!c.is_error, text: parts ? parts.filter((x) => x.type === 'text').map((x) => x.text).join('\n') : String(c.content || ''), hasImage: !!parts?.some((x) => x.type === 'image') };
    }
  }
}

/**
 * Start a run. spec: model, effort, cwd, addDirs, env (extra variables of the provider), toolSearch, toolTimeoutMs,
 * system (+ freshSystem: it changes every turn, never record it), builtins (names of the engine's built-in tools),
 * tools (registry entries, see tools.mjs) + toolServer, disallowed, gate(name, input) → { behavior: 'allow',
 * updatedInput } | { behavior: 'deny', message }, afterTool() → text handed to the model with its next tool result,
 * partial (stream text as it is written), abort (AbortController), maxTurns, persist, resume (session id), strictMcp.
 * The message: `prompt` (a string), or `promptStream` — an async iterable of message texts, or true for a live session
 * fed with handle.push(text) and closed with handle.end().
 * The handle is an async iterator of events: init{sessionId} · text_start · text_delta{text} · thinking ·
 * usage{usage} · assistant{text} · tool_use{id,name,input} · tool_result{id,isError,text,hasImage} ·
 * result{ok,subtype,isError,text,errors,usage{in,out,cacheRead,cacheWrite},costUsd,ms,turns}.
 */
export function run(spec) {
  let prompt = spec.prompt, push, end;
  if (spec.promptStream === true) {
    const queue = []; let wake = null, ended = false;
    prompt = (async function* () { for (;;) { while (!queue.length && !ended) await new Promise((r) => (wake = r)); if (!queue.length) return; yield userMsg(queue.shift()); } })();
    push = (p) => { queue.push(p); wake?.(); }; end = () => { ended = true; wake?.(); };
  } else if (spec.promptStream) { const src = spec.promptStream; prompt = (async function* () { for await (const t of src) yield userMsg(t); })(); }
  // with the SDK in memory the run starts right here, as always; the very first run waits for the load (the handle is returned at once)
  let q = null;
  const begin = () => { const options = sdkOptions(spec); dumpSdk({ prompt, options }); q = loaded.query({ prompt, options }); return q; };
  const ready = loaded ? (begin(), null) : loadSdk().then(begin); ready?.catch(() => {}); // a failed load is thrown to whoever uses the handle
  const events = (async function* () { if (!q) await ready; for await (const m of q) yield* neutral(m); })();
  return {
    [Symbol.asyncIterator]: () => events, push, end,
    interrupt: async () => { if (!q) await ready; return q.interrupt(); },
    // the connectors (MCP servers) attached to this run: [{ name, status, error, tools: [{ name, readOnly }] }]
    connectors: async () => { if (!q) await ready; return (await q.mcpServerStatus()).map((sv) => ({ name: sv.name, status: sv.status, error: sv.error, tools: (sv.tools || []).map((t) => ({ name: t.name, readOnly: !!t.annotations?.readOnly })) })); },
  };
}
export const _test = { sdkOptions, neutral };
