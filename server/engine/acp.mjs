// The CLI engine: a bot runs on another vendor's subscription by driving that vendor's own command-line agent as an
// external runtime. The agent's built-in tools are switched off and the bot's tools are handed to it through our MCP
// endpoint (mcp.mjs), so what the bot can do — and what the permission gate decides — is the same as on the other
// engines. The owner signs in inside the vendor's program, in a home of its own under data/cli; WitBox never sees or
// handles the vendor's credentials. It takes the same run description and yields the same neutral events as the other
// engines (see run in claude.mjs). On top of the common description a run here takes: target { cli, model, label,
// idleMs?, startMs? } and caps.
// Most agents speak the Agent Client Protocol (https://agentclientprotocol.com) — the driver below; Codex speaks its
// own app-server protocol (cli/codex.mjs). A driver is { start(resume) → sessionId, prompt(text) → { stop, usage? },
// cancel(), onNotify(msg), onRequest(msg) }.
import fs from 'node:fs';
import { toolset } from './tools.mjs';
import * as mcp from './mcp.mjs';
import { ProviderError, classify } from './errors.mjs';
import { VERSION } from '../store.mjs';
import { start as startRpc, RpcError } from './cli/rpc.mjs';
import { adapter } from './cli/index.mjs';
import { installed, older, homeOf, sockDir, env as cleanEnv, launch } from './cli/common.mjs';

const abortErr = () => { const e = new Error('aborted'); e.name = 'AbortError'; return e; };
const ZERO = () => ({ in: 0, out: 0, cacheRead: 0, cacheWrite: 0 });
const add = (a, b) => { a.in += b.in || 0; a.out += b.out || 0; a.cacheRead += b.cacheRead || 0; a.cacheWrite += b.cacheWrite || 0; return a; };

// ---- failures, in the server's terms and in words for the owner
const WHY = {
  login: ['auth', (a) => [`לא מחוברים ל-${a.vendor}. מתחברים בהגדרות ← ספקים.`, `Not signed in to ${a.vendor}. Sign in under Settings → Providers.`]],
  plan: ['billing', (a) => [`המנוי של החשבון ב-${a.vendor} לא כולל את ${a.name}, או שהוא לא פעיל.`, `This account's ${a.vendor} plan does not include ${a.name}, or it is not active.`]],
  rate: ['rate_limit', (a) => [`הגענו למכסת השימוש של המנוי ב-${a.vendor}.`, `The usage limit of the ${a.vendor} subscription was reached.`]],
  down: ['overloaded', (a) => [`השירות של ${a.vendor} לא זמין כרגע.`, `${a.vendor}'s service is unavailable right now.`]],
  missing: ['model_not_found', (a) => [`${a.name} לא מותקן בשרת הזה. ההוראות בהגדרות ← ספקים.`, `${a.name} is not installed on this server. See Settings → Providers.`]],
  old: ['model_not_found', (a) => [`הגרסה של ${a.name} בשרת ישנה מדי (נדרשת ${a.minVersion} ומעלה).`, `${a.name} on this server is too old (${a.minVersion} or newer is needed).`]],
  crash: ['server_error', (a) => [`${a.name} נסגר באמצע העבודה.`, `${a.name} stopped in the middle of the work.`]],
  hang: ['timeout', (a) => [`${a.name} הפסיק להגיב.`, `${a.name} stopped responding.`]],
};
const RX = [
  ['login', /authentication required|not (logged|signed) in|please (log|sign) in|unauthori[sz]ed|\b401\b|invalid.{0,12}(token|credential)|login required/i],
  ['plan', /not eligible|subscription required|plan (does not|doesn't) include|not included in your plan|upgrade your plan|payment required|\b402\b|out of credits|service has been disabled in this account/i],
  ['rate', /rate.?limit|usage limit|quota|too many requests|\b429\b|resource.?exhausted|limit reached|hit your .{0,20}limit/i],
  ['down', /overloaded|capacity|service unavailable|\b503\b|\b529\b/i],
];
/** A failure of the agent as a ProviderError: why = login | plan | rate | down | missing | old | crash | hang, or null to classify the text. */
export function cliError(ad, why, detail = '') {
  detail = String(detail || '').trim();
  if (!why) why = ad.errorOf?.(detail) || (RX.find(([, re]) => re.test(detail)) || [])[0] || null;
  const [kind, words] = WHY[why] || [classify(detail), null];
  const e = new ProviderError(detail || why || 'error', { kind, provider: ad.name });
  if (words) { const [he, en] = words(ad); e.hint = { he, en }; }
  e.why = why || kind;
  return e;
}

// ---- the Agent Client Protocol driver
export function acpDriver(c) {
  const { ad, spec, t } = c; let rpc = null, sid = null, replay = false, init = null;
  const servers = () => (c.mcp ? [{ name: c.mcp.name, command: c.mcp.command, args: c.mcp.args, env: Object.entries(c.mcp.env).map(([name, value]) => ({ name, value })) }] : []);
  const authed = async (fn) => {
    try { return await fn(); } catch (e) {
      if (!(e instanceof RpcError) || !/auth/i.test(e.message + ' ' + (typeof e.data === 'string' ? e.data : ''))) throw e;
      // a stored sign-in is taken up by naming its method; a method that would open a browser and wait is not one of them
      for (const m of ad.authMethods?.(init) || []) { try { await rpc.request('authenticate', { methodId: m, _meta: { headless: true } }, 12000); return await fn(); } catch {} }
      throw cliError(ad, 'login', e.message);
    }
  };
  return {
    async start(resume) {
      const cleanup = await ad.prepare?.(c); if (cleanup) c.onEnd(cleanup);
      rpc = c.spawn(ad.args(c));
      try { init = await rpc.request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'witbox', title: 'WitBox', version: VERSION } }, t.startMs || 60000); }
      catch (e) { throw e instanceof RpcError ? cliError(ad, null, e.message) : e; }
      const caps = init?.agentCapabilities || {}, meta = ad.sessionMeta?.(c), base = { cwd: spec.cwd || process.cwd(), mcpServers: servers(), ...(meta ? { _meta: meta } : {}) };
      let r;
      if (resume) {
        const how = caps.sessionCapabilities?.resume ? 'session/resume' : caps.loadSession ? 'session/load' : null;
        if (!how) throw new Error('no such session');
        replay = true; // session/load plays the old conversation back as updates: not part of this turn
        try { r = await authed(() => rpc.request(how, { sessionId: resume, ...base }, t.startMs || 60000)); } catch (e) { if (e instanceof ProviderError) throw e; throw new Error('no such session'); } finally { replay = false; }
        sid = resume;
      } else {
        try { r = await authed(() => rpc.request('session/new', base, t.startMs || 60000)); } catch (e) { throw e instanceof RpcError ? cliError(ad, null, e.message + (typeof e.data === 'string' ? ': ' + e.data : '')) : e; }
        sid = r.sessionId;
      }
      try { if (ad.select) await ad.select(rpc, sid, c, r); else if (t.model && t.model !== 'default' && r?.models?.currentModelId !== t.model) await rpc.request('session/set_model', { sessionId: sid, modelId: t.model }, 15000); }
      catch (e) { if (e instanceof RpcError) throw cliError(ad, null, 'model ' + t.model + ': ' + e.message); throw e; }
      return sid;
    },
    async prompt(text) {
      let r;
      try { r = await rpc.request('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: String(text) }] }); }
      catch (e) { if (e instanceof RpcError) throw cliError(ad, null, [e.message, typeof e.data === 'string' ? e.data : e.data?.message].filter(Boolean).join(': ')); throw e; }
      return { stop: r?.stopReason || 'end_turn', usage: ad.usage?.(r) || null, calls: ad.modelCalls?.(r) || 0 };
    },
    cancel() { if (sid) rpc?.notify('session/cancel', { sessionId: sid }); },
    onNotify(m) {
      if (m.method !== 'session/update' || replay || (m.params?.sessionId && sid && m.params.sessionId !== sid)) return;
      const u = m.params?.update || {};
      if (u.sessionUpdate === 'agent_message_chunk') { if (u.content?.type === 'text' && u.content.text) c.text(u.content.text); }
      else if (u.sessionUpdate === 'agent_thought_chunk') c.thinking();
      else if (u.sessionUpdate === 'usage_update' && Number(u.used) > 0) c.context(Number(u.used));
    },
    async onRequest(m) {
      if (m.method !== 'session/request_permission') throw new RpcError({ code: -32601, message: 'Method not found' }); // no file system, no terminal: the agent has only our tools
      // Only our own tools are approved here (whether a call may really run is decided by the permission gate, inside
      // the tool endpoint). Anything else is one of the agent's built-in tools: refused.
      const opts = m.params?.options || [], ours = !!ad.ours?.(m.params?.toolCall || {}, c.mcp?.name || 'bot', c.tools || []);
      const pick = opts.find((o) => o.kind === (ours ? 'allow_once' : 'reject_once')) || (ours ? opts.find((o) => o.kind === 'allow_always') : opts.find((o) => o.kind === 'reject_always'));
      if (!ours) c.refused(m.params?.toolCall?.title || m.params?.toolCall?.name || 'tool');
      return pick ? { outcome: { outcome: 'selected', optionId: pick.optionId } } : { outcome: { outcome: 'cancelled' } };
    },
  };
}

/** Ask an ACP agent, outside any bot turn, whether it is signed in and which models it offers. → { signedIn, models: [{ id, name }], error? } */
export async function acpProbe(ad, { ms = 45000 } = {}) {
  const home = homeOf(ad.id), where = await installed(ad); if (!where) return { signedIn: false, models: [], error: 'missing' };
  const c = { ad, home, system: '', spec: { cwd: home }, t: { startMs: ms }, mcp: null, tools: [] }, cmd = ad.command ? ad.command() : { cmd: where.path, args: [] };
  let rpc = null, cleanup = null; const timer = setTimeout(() => rpc?.kill(), ms);
  try {
    cleanup = await ad.prepare?.(c);
    rpc = startRpc(launch(ad, cmd.cmd, [...cmd.args, ...ad.args(c)], { home }));
    const init = await rpc.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'witbox', version: VERSION } }, ms);
    const fresh = () => rpc.request('session/new', { cwd: home, mcpServers: [] }, ms);
    let r = null;
    try { r = await fresh(); } catch (e) {
      for (const m of ad.authMethods?.(init) || []) { try { await rpc.request('authenticate', { methodId: m, _meta: { headless: true } }, 12000); r = await fresh(); break; } catch {} }
      if (!r) return { signedIn: false, models: [], error: String(e.message || e) };
    }
    return { signedIn: true, models: (r?.models?.availableModels || []).map((m) => ({ id: m.modelId, name: m.name || m.modelId })).filter((m) => m.id) };
  } catch (e) { return { signedIn: false, models: [], error: String(e.message || e) }; }
  finally { clearTimeout(timer); rpc?.kill(); try { cleanup?.(); } catch {} }
}

// ---- the run
export function run(spec) {
  const t = spec.target || {}, ad = adapter(t.cli); if (!ad) throw new Error('unknown agent: ' + t.cli);
  const signal = spec.abort?.signal, t0 = Date.now(), server = spec.toolServer || 'bot';
  const set = toolset(spec), pre = `mcp__${server}__`;
  // over MCP a tool carries its short name (the agent adds its own prefix); the events and the gate see the usual one
  const short = (n) => (n.startsWith(pre) ? n.slice(pre.length) : n), byShort = new Map([...set.tools.keys()].map((n) => [short(n), n]));
  const listed = () => set.defs.map((d) => ({ name: short(d.name), description: d.description, inputSchema: d.schema }));

  // events wait in a queue: they come from the agent's notifications and from the tool endpoint, the consumer pulls
  const queue = [], seen = []; let wake = null;
  const emit = (e) => { queue.push(e); wake?.(); };
  // resolves once the consumer has handled everything emitted so far (a tool starts only after its tool_use was seen,
  // as on the other engines — what the tool does to the turn's status must come after it)
  const handled = () => new Promise((r) => { seen.push(r); wake?.(); });
  const drained = () => { for (const f of seen.splice(0)) f(); };
  let seg = null, last = '', inTurn = false, toolsOpen = 0, nCalls = 0, lastSeen = Date.now(), refused = 0, refusedName = '', turnAbort = null, maxed = false;
  const flush = (final) => { if (seg == null && final == null) return; const text = final ?? seg; seg = null; if (!String(text).trim()) return; last = text; emit({ type: 'assistant', text }); };
  const ends = [];
  let hub = null, rpc = null, driver = null, sessionId = null, total = null, measured = false, ctxNow = 0, dead = null, exitWatch = null;
  const racing = (p) => new Promise((res, rej) => { const s = turnAbort.signal; if (s.aborted) return rej(abortErr()); const on = () => rej(abortErr()); s.addEventListener('abort', on, { once: true }); Promise.resolve(p).then(res, rej).finally(() => s.removeEventListener('abort', on)); });
  let chain = Promise.resolve(); // a tool that changes something runs alone; tools that only read may overlap
  const inOrder = (safe, fn) => { if (safe) return fn(); const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

  const c = {
    ad, spec, t, home: homeOf(ad.id), mcp: null, tools: [],
    // the prompt is the one the generic engine gets; an agent that shows the tools under other names has it say so
    system: spec.system && ad.system ? ad.system(spec.system, server) : spec.system || '',
    onEnd: (f) => ends.push(f),
    spawn(args, extraEnv) {
      const cmd = ad.command ? ad.command() : { cmd: c.bin, args: [] };
      rpc = startRpc(launch(ad, cmd.cmd, [...cmd.args, ...args], { home: c.home, cwd: spec.cwd || process.cwd(), env: cleanEnv(ad, c.home, { ...extraEnv, ...t.env }), socket: c.mcp?.env?.WITBOX_MCP_SOCK }), { onNotify: (m) => driver.onNotify(m), onRequest: (m) => driver.onRequest(m), onActivity: () => { lastSeen = Date.now(); } });
      exitWatch = rpc.exited.then((x) => { dead = x; wake?.(); });
      return rpc;
    },
    text(delta) { if (!inTurn) return; if (seg == null) { seg = ''; if (spec.partial) emit({ type: 'text_start' }); } seg += delta; if (spec.partial) emit({ type: 'text_delta', text: delta }); },
    message(text) { if (inTurn) flush(text); },
    thinking() { if (inTurn) emit({ type: 'thinking' }); },
    usage(u) { if (!inTurn || !u) return; measured = true; add(total, u); ctxNow = u.in + u.cacheRead + u.cacheWrite; emit({ type: 'usage', usage: u }); },
    context(n) { if (inTurn) { ctxNow = n; emit({ type: 'usage', usage: { in: n, out: 0, cacheRead: 0, cacheWrite: 0 } }); } },
    refused(name) { refused++; refusedName = String(name || 'tool').slice(0, 80); },
  };

  async function callTool(mcpName, args) {
    const name = byShort.get(mcpName) || mcpName, tool = set.tools.get(name);
    if (!inTurn || turnAbort.signal.aborted) return { isError: true, content: [{ type: 'text', text: 'No turn is running: this call was not carried out.' }] };
    if (spec.maxTurns && nCalls >= spec.maxTurns) { maxed = true; driver.cancel(); return { isError: true, content: [{ type: 'text', text: 'The step limit of this turn was reached.' }] }; }
    const id = 'c' + t0.toString(36) + (++nCalls);
    flush(); emit({ type: 'tool_use', id, name, input: args }); toolsOpen++;
    try {
      await handled();
      const out = await inOrder(!!tool?.safe, () => set.call(name, args, { racing }));
      emit({ type: 'tool_result', id, isError: out.isError, text: out.text, hasImage: out.hasImage });
      return out;
    } catch (e) { emit({ type: 'tool_result', id, isError: true, text: 'stopped', hasImage: false }); throw e; }
    finally { toolsOpen--; lastSeen = Date.now(); }
  }

  async function open(resume) {
    const where = await installed(ad); if (!where) throw cliError(ad, 'missing');
    if (where.version && ad.minVersion && older(where.version, ad.minVersion)) throw cliError(ad, 'old', `found ${where.version}`);
    c.bin = where.path;
    hub = await mcp.open({ name: server, dir: sockDir(), list: listed, call: callTool });
    c.mcp = hub.server; c.tools = listed().map((x) => x.name);
    driver = (ad.driver || acpDriver)(c);
    try { sessionId = await watch(driver.start(resume)); }
    catch (e) { if (e?.name === 'ExitError' || e?.name === 'TimeoutError') throw cliError(ad, /ExitError/.test(e.name) && /ENOENT|not found/i.test(rpc?.stderr() || '') ? 'missing' : null, tail() || e.message); throw e; }
  }
  const crashed = () => { const tl = tail(), auto = ad.errorOf?.(tl) || (RX.find(([, re]) => re.test(tl)) || [])[0]; return cliError(ad, auto || 'crash', tl || `exit ${dead?.code ?? dead?.signal ?? ''}`); };
  const tail = () => String(rpc?.stderr() || '').trim().split('\n').filter(Boolean).slice(-3).join(' ').slice(-400);
  // a promise of the driver, cut short when the process ends or the run is aborted
  const watch = (p) => Promise.race([p, new Promise((_, rej) => { exitWatch?.then(() => rej(Object.assign(new Error('the process ended'), { name: 'ExitError' }))); signal?.addEventListener('abort', () => rej(abortErr()), { once: true }); })]);
  function close() { try { hub?.close(); } catch {} try { rpc?.kill(); } catch {} for (const f of ends.splice(0)) { try { f(); } catch {} } hub = null; rpc = null; driver = null; }

  async function* turn(text, first) {
    turnAbort = new AbortController(); total = ZERO(); measured = false; nCalls = 0; refused = 0; refusedName = ''; maxed = false; seg = null; last = ''; queue.length = 0;
    const onAbort = () => { turnAbort.abort(); wake?.(); }; if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
    const done = (o) => ({ type: 'result', ok: false, subtype: 'success', isError: false, text: last, errors: [], usage: measured ? total : null, costUsd: null, ms: Date.now() - t0, turns: nCalls + 1, ...o });
    const idleMs = t.idleMs || 300000; let timer = null, outcome = null;
    try {
      if (signal?.aborted) throw abortErr();
      if (!driver || dead) { close(); dead = null; await open(first ? spec.resume : sessionId || undefined); yield { type: 'init', sessionId }; }
      inTurn = true; lastSeen = Date.now();
      const p = driver.prompt(text).then((r) => { outcome = { r }; }, (e) => { outcome = { e }; }).finally(() => wake?.());
      // the watchdog: an agent that says nothing for too long, while none of our tools is running, has hung
      timer = setInterval(() => { if (!toolsOpen && Date.now() - lastSeen > idleMs) { outcome ||= { e: cliError(ad, 'hang', `no sign of life for ${Math.round(idleMs / 1000)} s`) }; wake?.(); } }, Math.min(1000, Math.max(50, idleMs / 4)));
      let stopping = null;
      for (;;) {
        while (queue.length) yield queue.shift();
        drained();
        if (signal?.aborted) throw abortErr();
        if (outcome) break;
        if (dead) { outcome = { e: crashed() }; break; }
        if (turnAbort.signal.aborted && !stopping) { driver.cancel(); stopping = setTimeout(() => { outcome ||= { r: { stop: 'cancelled' } }; try { rpc?.kill(); } catch {} wake?.(); }, 4000); } // interrupt(): asked to stop, then made to
        await new Promise((r) => { wake = r; }); wake = null;
      }
      clearTimeout(stopping); void p;
      if (outcome.e?.name === 'ExitError' || outcome.e?.name === 'TimeoutError') outcome.e = crashed();
      while (queue.length) yield queue.shift();
      if (outcome.e) { if (turnAbort.signal.aborted && !signal?.aborted) { flush(); while (queue.length) yield queue.shift(); yield done({ subtype: 'interrupted', isError: true }); return; } throw outcome.e; }
      const r = outcome.r;
      if (r.usage && !measured) { measured = true; add(total, r.usage); const n = Math.max(1, r.calls || 1); yield { type: 'usage', usage: ctxNow ? { in: ctxNow, out: 0, cacheRead: 0, cacheWrite: 0 } : { in: Math.round(r.usage.in / n), out: r.usage.out, cacheRead: Math.round(r.usage.cacheRead / n), cacheWrite: Math.round(r.usage.cacheWrite / n) } }; }
      const bad = ad.textError?.(seg ?? last); // an agent that reports its own failure as if it were an answer
      flush(); while (queue.length) yield queue.shift();
      // an agent that stops with no answer after one of its built-in tools was refused (agy ends the whole turn on a
      // refusal): said as what it is, and the next model of the chain is tried
      if (refused && !nCalls && !maxed && !turnAbort.signal.aborted && !r.error && !String(last || '').trim()) throw new ProviderError(`the model stopped without an answer after WitBox refused a tool it does not allow (${refusedName})`, { kind: 'empty', provider: ad.name });
      if (maxed) yield done({ subtype: 'error_max_turns', isError: true });
      else if (r.stop === 'cancelled' || turnAbort.signal.aborted) { if (signal?.aborted) throw abortErr(); yield done({ subtype: 'interrupted', isError: true }); }
      else if (r.error) throw r.error;
      else if (bad) throw cliError(ad, null, bad);
      else if (r.stop === 'refusal') yield done({ subtype: 'error_during_execution', isError: true, errors: ['the model refused to answer'] });
      else if (r.stop === 'max_tokens' && !last) yield done({ subtype: 'error_during_execution', isError: true, errors: ['the model ran out of output tokens before answering'] });
      else yield done({ ok: true, ...(r.turns ? { turns: r.turns } : {}) });
    } catch (e) {
      close();
      if (e?.name === 'AbortError' || signal?.aborted) throw abortErr();
      if (e instanceof ProviderError && e.why === 'login') { try { t.onNeedsLogin?.(); } catch {} }
      throw e;
    } finally { inTurn = false; drained(); clearInterval(timer); signal?.removeEventListener('abort', onAbort); }
  }

  let more = null, ended = false; const prompts = [];
  const events = (async function* () {
    try {
      let first = true;
      if (spec.promptStream === true) for (;;) { while (!prompts.length && !ended) await new Promise((r) => (more = r)); if (!prompts.length) return; yield* turn(prompts.shift(), first); first = false; }
      else if (spec.promptStream) for await (const p of spec.promptStream) { yield* turn(p, first); first = false; }
      else yield* turn(spec.prompt, true);
    } finally { close(); }
  })();
  return {
    [Symbol.asyncIterator]: () => events,
    push: spec.promptStream === true ? (p) => { prompts.push(p); more?.(); } : undefined,
    end: spec.promptStream === true ? () => { ended = true; more?.(); } : undefined,
    interrupt: () => { turnAbort?.abort(); wake?.(); },
    connectors: async () => [], // the Claude account's connectors exist only on the Claude engine
    get todos() { return set.todo.todos; },
  };
}
export const _test = { cliError, RX };
