// Antigravity CLI (Google's `agy`; Google AI Pro/Ultra). EXPERIMENTAL: Google has suspended accounts over third-party
// use of the Antigravity sign-in; the connection is created only after the owner accepts that risk. ACP on stdio:
// `agy acp`. Verified against agy 1.5.23 without an account (handshake, tool restriction through a custom agent
// file, permission requests, streaming, usage, resume — the model side played by a local stand-in); the path through
// a real Google sign-in is not verified. Docs: https://antigravity.google/docs/cli/ (acp, headless, permissions,
// subagents, mcp), terms: https://antigravity.google/terms.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { installed, homeOf, launch, exec } from './common.mjs';
import { commandLogin } from './login.mjs';
import { acpProbe } from '../acp.mjs';
import { start as startRpc } from './rpc.mjs';

const gd = (home) => path.join(home, '.gemini');
// A custom agent that is the whole system prompt and whose only tools are ours (each named, loaded eagerly). A
// malformed file would make agy fall back to its default agent with every built-in tool — so the names are checked,
// and whatever the agent asks permission for that is not ours is refused anyway (see onRequest in acp.mjs).
function agentFile(name, server, tools, system) {
  const bad = [name, server, ...tools].find((x) => !/^[A-Za-z0-9_-]+$/.test(x)); if (bad) throw new Error('a tool name the agent file cannot carry: ' + bad);
  return `---\nname: ${name}\ndescription: WitBox bot.\nmainAgent: true\nsubagent: false\ntools: []\nexcludeDefaultComponents: true\nmcpServers:\n  - name: ${server}\n    tools:\n${tools.map((t) => `      ${t}:\n        eager: true\n`).join('')}---\n\n${system || 'You are a helpful assistant.'}\n`;
}

export default {
  id: 'agy', name: 'Antigravity CLI', vendor: 'Google', bin: 'agy', minVersion: '1.5.23', experimental: true,
  install: { command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash', url: 'https://antigravity.google/docs/install' },
  env: () => ({ AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }), // no DBUS / XDG_RUNTIME_DIR reaches it: it cannot touch the user's keyring
  caps: { usage: true, thinking: true, images: true, warm: true },
  args: (c) => ['acp', ...(c.agent ? ['--agent', c.agent] : []), '--gemini-dir', gd(c.home), '--disable-telemetry'],
  prepare(c) {
    if (!c.mcp) return;
    const dir = path.join(gd(c.home), 'config', 'agents'); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    c.agent = 'wb-' + crypto.randomBytes(5).toString('hex'); const f = path.join(dir, c.agent + '.md');
    fs.writeFileSync(f, agentFile(c.agent, c.mcp.name, c.tools, c.system), { mode: 0o600 });
    return () => { try { fs.unlinkSync(f); } catch {} };
  },
  authMethods: () => [], // a stored Google sign-in needs no method; "oauth-personal" would start a new one and wait
  // our tool by its own name (mcp_bot_x), or through agy's generic call_mcp_tool (it routes a tool there that it has not
  // loaded, e.g. in a resumed conversation): the server must be ours and the tool one we offer. Its built-in tools never are.
  ours(tc, server, tools = []) {
    if (String(tc.name || tc.title || '').replace(/^Run /, '').startsWith(`mcp_${server}_`)) return true;
    const ri = tc.rawInput || {}, srv = ri.ServerName ?? ri.serverName ?? ri.server_name, tool = ri.ToolName ?? ri.toolName ?? ri.tool_name;
    if (srv != null || tool != null) return srv === server && tools.includes(tool);
    const m = /^(?:Run )?(?:mcp\()?([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\)?$/.exec(String(tc.title || tc.name || '').trim()); // "bot/team", "mcp(bot/team)"
    return !!m && m[1] === server && tools.includes(m[2]);
  },
  async select(rpc, sid, c, r) {
    // a model slug carries its thinking level (gemini-4-hydrogen-high); a bare family name takes the level of the turn
    let { model } = c.t; const ids = (r?.models?.availableModels || []).map((m) => m.modelId), lv = { xhigh: ['xhigh', 'high'], max: ['xhigh', 'high'], high: ['high'], medium: ['medium'], low: ['low'] }[c.spec.effort] || [];
    if (!model || model === 'default') return;
    if (!ids.includes(model)) model = [...lv.map((l) => `${model}-${l}`), ...ids.filter((i) => i.startsWith(model + '-'))].find((i) => ids.includes(i)) || model;
    if (r?.models?.currentModelId !== model) await rpc.request('session/set_model', { sessionId: sid, modelId: model }, 15000);
  },
  usage(r) { const u = r?.usage; return u ? { in: Math.max(0, (u.inputTokens || 0) - (u.cachedReadTokens || 0) - (u.cachedWriteTokens || 0)), out: (u.outputTokens || 0) + (u.thoughtTokens || 0), cacheRead: u.cachedReadTokens || 0, cacheWrite: u.cachedWriteTokens || 0 } : null; },
  // agy shows our tools as mcp_<server>_<name>: the prompt names them that way (it does not grow)
  system: (p, s) => p.replaceAll(`mcp__${s}__`, `mcp_${s}_`),
  textError: (t) => (/^\s*⚠ /.test(String(t || '')) ? String(t).trim().slice(0, 300) : null), // agy reports its own failures as a message
  errorOf: (t) => (/not eligible for Antigravity|INELIGIBLE_ACCOUNT|service has been disabled in this account/i.test(t) ? 'plan' : /QUOTA_EXHAUSTED|Quota exhausted|quota reached|RATE_LIMIT|MODEL_RATE_LIMITED/i.test(t) ? 'rate' : /MODEL_CAPACITY_EXHAUSTED/i.test(t) ? 'down' : /Authentication required|not logged into Antigravity/i.test(t) ? 'login' : null),
  curated: [{ id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }, { id: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }, { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' }],
  async status() { const p = await acpProbe(this); return { signedIn: p.signedIn, email: '', plan: '' }; },
  // The account's quota, as `agy usage` prints it: per group of models, what is LEFT of the 5-hour and the weekly limit
  // (lines of "group <tab> limit name <tab> NN% <tab> reset time"). A reset time of zero means the limit is untouched.
  async quota() {
    const w = await installed(this), home = homeOf(this.id), r = await exec(this, w.path, ['usage', '--json'], { home, timeout: 40000 });
    let j = null; try { j = JSON.parse(r.out.slice(r.out.indexOf('{'))); } catch {}
    if (!j || j.status !== 'SUCCESS' || typeof j.response !== 'string') throw new Error(String(j?.error || j?.response || j?.status || r.err || r.out || 'no answer').trim().slice(0, 200));
    const windows = [];
    for (const line of j.response.split('\n')) {
      const [group, name, pct, at] = line.split('\t').map((x) => (x || '').trim()), m = /^(\d+(?:\.\d+)?)%$/.exec(pct || '');
      if (!group || !m) continue;
      const t = Date.parse(at), left = /remaining/i.test(name);
      windows.push({ group, minutes: /five.hour|5.hour/i.test(name) ? 300 : /week/i.test(name) ? 10080 : 0, name, used: left ? 100 - Number(m[1]) : Number(m[1]), resetsAt: Number.isFinite(t) && t > 86400000 ? t : null });
    }
    if (!windows.length) throw new Error('the quota answer was not understood');
    return { plan: '', windows };
  },
  // the slugs the agent offers, folded to their families (the thinking level is chosen per turn)
  async listModels() { const p = await acpProbe(this); if (!p.signedIn || !p.models.length) return null; const fam = new Map(); for (const m of p.models) { const id = m.id.replace(/-(low|medium|high|xhigh|max)$/, ''); if (!fam.has(id)) fam.set(id, { id, name: String(m.name || id).replace(/\s*\((low|medium|high|xhigh|max)\)$/i, '') }); } return [...fam.values()]; },
  // prints a Google sign-in link; the page then shows an authorization code that is pasted back (no device code)
  async login() { const w = await installed(this), home = homeOf(this.id); return commandLogin(launch(this, w.path, ['acp', '--login', '--gemini-dir', gd(home)], { home }), { needsCode: true, codeRx: /(?!)/ }); },
  async logout() {
    const w = await installed(this), home = homeOf(this.id), rpc = startRpc(launch(this, w.path, this.args({ home }), { home }));
    try { await rpc.request('initialize', { protocolVersion: 1, clientCapabilities: {} }, 30000); await rpc.request('logout', {}, 15000); } finally { rpc.kill(); }
  },
};
