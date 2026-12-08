// Codex CLI (OpenAI; a ChatGPT Plus/Pro subscription). It is driven through its own app-server protocol — JSON-RPC
// over stdio, started with `codex app-server` — which is what OpenAI's own editor integrations use: threads, turns,
// streamed items, sign-in with a device code, the model list. (Codex has no ACP mode of its own; the ACP adapters for
// it are separate programs that wrap this same protocol.) Verified against codex-cli 0.163.0.
import fs from 'node:fs';
import path from 'node:path';
import { start as startRpc, RpcError } from './rpc.mjs';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { Readable } from 'node:stream';
import { installed, homeOf, launch, CACHE } from './common.mjs';
import { cliError } from '../acp.mjs';
import { VERSION } from '../../store.mjs';

// Every tool of Codex itself is switched off: shell, patching, images, sub-agents, web search, apps, plugins, skills…
// What is left to the model is our MCP server (and Codex's three inert MCP-resource helpers).
// One thing of Codex stays on: its tool host (code_mode_host, the program codex-code-mode-host next to codex). The
// newer models call every tool through it, ours included: without it they answer "the tool host is disabled" and a
// bot can do nothing. It runs inside the same box as Codex itself (sandbox.mjs) and reaches our tools only.
const OFF = ['shell_tool', 'unified_exec', 'view_image', 'multi_agent', 'multi_agent_v2', 'goals', 'apps', 'plugins', 'remote_plugin', 'tool_suggest', 'sleep_tool', 'memories', 'image_generation', 'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser', 'skill_search', 'hooks', 'workspace_dependencies', 'realtime_conversation'];
const ARGS = ['app-server', ...OFF.flatMap((f) => ['--disable', f]), '-c', 'web_search="disabled"', '-c', 'skills.bundled.enabled=false', '-c', 'analytics.enabled=false', '-c', 'check_for_update_on_startup=false'];
const INFO = { clientInfo: { name: 'witbox', title: 'WitBox', version: VERSION }, capabilities: { experimentalApi: true } };
const usageOf = (u) => (u ? { in: Math.max(0, (u.inputTokens || 0) - (u.cachedInputTokens || 0)), out: u.outputTokens || 0, cacheRead: u.cachedInputTokens || 0, cacheWrite: u.cacheWriteInputTokens || 0 } : null);
const WHY = { usageLimitExceeded: 'rate', rateLimitExceeded: 'rate', sessionBudgetExceeded: 'rate', serverOverloaded: 'down', unauthorized: 'login' };
function turnError(ad, err) {
  const info = err?.codexErrorInfo, key = typeof info === 'string' ? info : Object.keys(info || {})[0], status = typeof info === 'object' && info ? Object.values(info)[0]?.httpStatusCode : 0;
  const text = [err?.message, err?.additionalDetails].filter(Boolean).join(' — ');
  const why = WHY[key] || (status === 401 ? 'login' : status === 402 || status === 403 ? 'plan' : status === 429 ? 'rate' : status === 503 || status === 529 ? 'down' : null);
  if (key === 'contextWindowExceeded') return cliError(ad, null, 'context window exceeded: ' + text);
  return cliError(ad, why, text + (status && !/\b\d{3}\b/.test(text) ? ` (HTTP ${status})` : ''));
}

function driver(c) {
  const { ad, spec, t } = c; let rpc = null, tid = null, turnId = null, waiting = null, lastErr = null, began = false;
  const settle = (v) => { const w = waiting; waiting = null; turnId = null; w?.(v); };
  const thread = () => ({
    cwd: spec.cwd || process.cwd(), baseInstructions: c.system, approvalPolicy: 'never', sandbox: 'read-only',
    ...(t.model && t.model !== 'default' ? { model: t.model } : {}),
    config: { mcp_servers: { [c.mcp.name]: { command: c.mcp.command, args: c.mcp.args, env: c.mcp.env, default_tools_approval_mode: 'approve', startup_timeout_sec: 30, tool_timeout_sec: Math.round((spec.toolTimeoutMs || 1800000) / 1000) } } },
  });
  return {
    async start(resume) {
      rpc = c.spawn([...ARGS, ...(t.extraArgs || [])]);
      try {
        await rpc.request('initialize', INFO, t.startMs || 60000); rpc.notify('initialized');
        const acc = await rpc.request('account/read', { refreshToken: false }, 30000);
        if (!acc.account && acc.requiresOpenaiAuth) throw cliError(ad, 'login', 'no account is signed in');
        if (resume) { try { await rpc.request('thread/resume', { threadId: resume, ...thread() }, 60000); } catch (e) { if (e instanceof RpcError) throw new Error('no such session'); throw e; } tid = resume; }
        else tid = (await rpc.request('thread/start', { ...thread(), ephemeral: spec.persist === false }, 60000)).thread.id;
      } catch (e) { if (e instanceof RpcError) throw cliError(ad, null, e.message); throw e; }
      return tid;
    },
    async prompt(text) {
      lastErr = null; began = false;
      const done = new Promise((res) => { waiting = res; });
      try { turnId = (await rpc.request('turn/start', { threadId: tid, input: [{ type: 'text', text: String(text) }], ...(spec.effort ? { effort: spec.effort } : {}) }, 60000)).turn?.id || null; }
      catch (e) { waiting = null; if (e instanceof RpcError) throw cliError(ad, null, e.message); throw e; }
      const turn = await done;
      if (turn.status === 'failed') throw turnError(ad, turn.error || lastErr);
      return { stop: turn.status === 'interrupted' ? 'cancelled' : 'end_turn' };
    },
    cancel() { if (tid && turnId) rpc?.request('turn/interrupt', { threadId: tid, turnId }, 5000).catch(() => {}); },
    onNotify(m) {
      const p = m.params || {}; if (p.threadId && tid && p.threadId !== tid) return;
      if (m.method === 'item/started' && p.item?.type !== 'userMessage') began = true; // usage reported before the model worked in this turn belongs to an earlier one
      if (m.method === 'item/agentMessage/delta') c.text(p.delta || '');
      else if (m.method === 'item/completed' && p.item?.type === 'agentMessage') c.message(p.item.text || '');
      else if (m.method === 'item/started' && p.item?.type === 'reasoning' || /^item\/reasoning\//.test(m.method)) c.thinking();
      else if (m.method === 'thread/tokenUsage/updated') { if (began) c.usage(usageOf(p.tokenUsage?.last)); }
      else if (m.method === 'error' && !p.willRetry) lastErr = p.error;
      else if (m.method === 'turn/completed' && waiting) settle(p.turn || { status: 'completed' });
    },
    // Codex asks before it runs a command, changes a file or widens its permissions. None of that is ours: refused.
    async onRequest(m) {
      c.refused(m.method);
      if (/requestApproval$/.test(m.method)) return { decision: 'decline' };
      if (m.method === 'execCommandApproval' || m.method === 'applyPatchApproval') return { decision: 'denied' };
      if (m.method === 'mcpServer/elicitation/request') return { action: 'decline' };
      if (m.method === 'item/tool/requestUserInput') return { answers: {} };
      throw new RpcError({ code: -32601, message: 'Method not found' });
    },
  };
}

// A short conversation with the app-server outside any bot turn (sign-in state, models, sign-out).
async function ask(ad, fn, { keep = false } = {}) {
  const where = await installed(ad); if (!where) throw cliError(ad, 'missing');
  const home = homeOf(ad.id), notes = [];
  const rpc = startRpc(launch(ad, where.path, ARGS, { home }), { onNotify: (m) => notes.forEach((f) => f(m)), onRequest: async () => ({}) });
  try { await rpc.request('initialize', INFO, 30000); rpc.notify('initialized'); const r = await fn(rpc, (f) => notes.push(f)); if (keep) return { rpc, r }; return r; }
  catch (e) { rpc.kill(); throw e; }
  finally { if (!keep) rpc.kill(); }
}

// WitBox keeps its own copy of the official Codex build (the platform package of @openai/codex in the npm registry),
// in its own folder: the copy carries the tool host next to the program, and is what the model list comes from, so a
// copy that is kept current knows the current models. The package is taken only when its SHA-512 is the one the
// registry lists for it. → { version, updated } or null when there is nothing to do here (another system, no network).
const REGISTRY = 'https://registry.npmjs.org/@openai/codex/';
let updating = null;
async function selfUpdate() {
  if (process.env.WITBOX_CLI_CODEX || process.env.WITBOX_CLI_NO_UPDATE) return null;   // the owner named a program of their own, or switched this off
  const plat = process.platform === 'linux' ? (process.arch === 'x64' ? 'linux-x64' : process.arch === 'arm64' ? 'linux-arm64' : null) : null; if (!plat) return null;
  if (updating) return updating;
  return (updating = (async () => {
    const dir = path.join(CACHE, 'codex'), ua = { 'user-agent': 'WitBox/' + VERSION };
    const have = (() => { try { return fs.existsSync(path.join(dir, 'bin', 'codex')) && fs.existsSync(path.join(dir, 'bin', 'codex-code-mode-host')) ? String(JSON.parse(fs.readFileSync(path.join(dir, 'codex-package.json'), 'utf8')).version || '') : ''; } catch { return ''; } })();
    const latest = String((await (await fetch(REGISTRY + 'latest', { headers: ua, signal: AbortSignal.timeout(20000) })).json()).version || '');
    if (!/^\d+\.\d+\.\d+$/.test(latest)) throw new Error('the registry named no version');
    if (have === latest) return { version: have, updated: false };
    const meta = await (await fetch(REGISTRY + latest + '-' + plat, { headers: ua, signal: AbortSignal.timeout(20000) })).json();
    const url = String(meta.dist?.tarball || ''), want = /^sha512-([A-Za-z0-9+/=]+)$/.exec(String(meta.dist?.integrity || ''))?.[1];
    if (!url.startsWith('https://registry.npmjs.org/@openai/codex/-/') || !want) throw new Error('the registry entry is not as expected');
    fs.mkdirSync(CACHE, { recursive: true, mode: 0o700 });
    const tmp = fs.mkdtempSync(path.join(CACHE, 'codex-new-')), file = path.join(tmp, 'pkg.tgz');
    try {
      const r = await fetch(url, { headers: ua, signal: AbortSignal.timeout(15 * 60000) }); if (!r.ok || !r.body) throw new Error('download failed (' + r.status + ')');
      const hash = crypto.createHash('sha512');
      await new Promise((res, rej) => { const out = fs.createWriteStream(file, { mode: 0o600 }); out.on('error', rej).on('finish', res); Readable.fromWeb(r.body).on('data', (d) => hash.update(d)).on('error', rej).pipe(out); });
      if (hash.digest('base64') !== want) throw new Error('the package does not match the checksum the registry lists');
      await new Promise((res, rej) => execFile('tar', ['-xzf', file, '-C', tmp, '--no-same-owner'], { timeout: 5 * 60000 }, (e) => (e ? rej(e) : res())));
      const vend = path.join(tmp, 'package', 'vendor'), triple = fs.readdirSync(vend).find((d) => fs.existsSync(path.join(vend, d, 'bin', 'codex')));
      if (!triple || !fs.existsSync(path.join(vend, triple, 'bin', 'codex-code-mode-host'))) throw new Error('the package holds no codex with its tool host');
      const fresh = path.join(tmp, 'fresh'); fs.mkdirSync(path.join(fresh, 'bin'), { recursive: true });
      for (const f of ['codex', 'codex-code-mode-host']) { fs.renameSync(path.join(vend, triple, 'bin', f), path.join(fresh, 'bin', f)); fs.chmodSync(path.join(fresh, 'bin', f), 0o755); }
      fs.writeFileSync(path.join(fresh, 'codex-package.json'), JSON.stringify({ version: latest, from: url }));
      const old = dir + '.old-' + process.pid; fs.rmSync(old, { recursive: true, force: true });
      if (fs.existsSync(dir)) fs.renameSync(dir, old);
      fs.renameSync(fresh, dir); fs.rmSync(old, { recursive: true, force: true });
      console.log(`Codex CLI ${latest} is in ${dir}` + (have ? ` (was ${have})` : ''));
      return { version: latest, updated: true };
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  })().finally(() => { updating = null; }));
}

export default {
  id: 'codex',
  selfUpdate, name: 'Codex CLI', vendor: 'ChatGPT', bin: 'codex', minVersion: '0.163.0', driver,
  install: { command: 'npm install -g @openai/codex', url: 'https://developers.openai.com/codex/cli' },
  env: (home) => { const d = path.join(home, '.codex'); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); return { CODEX_HOME: d }; }, // Codex refuses a home that does not exist
  caps: { usage: true, thinking: true, images: true, warm: true },
  // Codex tells its model that the workspace is read-only (its own sandbox, which is what we want: its own file tools are
  // off). Without a word about it some models answer "the workspace is read-only" instead of writing with our tools.
  system: (s) => s + '\n\n# Where your work happens\nThe sandbox you run in is read-only on purpose, and it is not where you work. Files are read, written and changed with the file tools of the bot tool server (Read, Write, Edit, Glob, Grep), and commands run on your own computer with pc_shell. Your files folder (./files) is part of the workspace, not a folder on your computer: a file for the user is saved there with Write, never with a shell command. So never answer that the workspace is read-only or that a file could not be saved: use those tools.',
  // the model sees the tools as the group mcp__bot with the tool's name — what the prompt already calls them: no note needed
  curated: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }, { id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }, { id: 'gpt-6-astra', name: 'GPT-6-Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }],
  async status() { const a = await ask(this, (rpc) => rpc.request('account/read', { refreshToken: false }, 30000)); return { signedIn: !!a.account, email: a.account?.email || '', plan: a.account?.planType || (a.account?.type === 'apiKey' ? 'API key' : '') }; },
  async listModels() {
    const r = await ask(this, (rpc) => rpc.request('model/list', {}, 30000));
    return (r.data || []).filter((m) => !m.hidden).map((m) => ({ id: m.id, name: m.displayName || m.id, efforts: (m.supportedReasoningEfforts || []).map((e) => e.reasoningEffort).filter((e) => ['low', 'medium', 'high', 'xhigh', 'max'].includes(e)), images: (m.inputModalities || ['image']).includes('image'), isDefault: !!m.isDefault, desc: String(m.description || '').slice(0, 200) }));
  },
  /** Start the device-code sign-in. → { url, code, expiresAt, done: Promise<{ ok, error }>, cancel() } */
  async login() {
    const { rpc, r } = await ask(this, async (rpc, on) => {
      let fin; const done = new Promise((res) => { fin = res; });
      on((m) => { if (m.method === 'account/login/completed') fin({ ok: !!m.params?.success, error: m.params?.error || null }); });
      const s = await rpc.request('account/login/start', { type: 'chatgptDeviceCode' }, 30000);
      return { s, done };
    }, { keep: true });
    rpc.exited.then(() => {}); const out = r.done.finally(() => setTimeout(() => rpc.kill(), 500));
    return { url: r.s.verificationUrl, code: r.s.userCode, expiresAt: Date.now() + 15 * 60000, done: Promise.race([out, rpc.exited.then(() => ({ ok: false, error: 'the sign-in process ended' }))]), cancel: () => { rpc.request('account/login/cancel', { loginId: r.s.loginId }, 3000).catch(() => {}).finally(() => rpc.kill()); } };
  },
  async logout() { await ask(this, (rpc) => rpc.request('account/logout', undefined, 15000)); },
  // The account's limits, as Codex itself reports them (what its own /status shows): a 5-hour window and a weekly one.
  async quota() {
    const r = await ask(this, (rpc) => rpc.request('account/rateLimits/read', undefined, 30000)), l = r?.rateLimits || {};
    const win = (w) => (w && typeof w.usedPercent === 'number' ? { minutes: Number(w.windowDurationMins) || 0, used: w.usedPercent, resetsAt: w.resetsAt ? Number(w.resetsAt) * 1000 : null } : null);
    return { plan: String(l.planType || ''), windows: [win(l.primary), win(l.secondary)].filter(Boolean) };
  },
};
