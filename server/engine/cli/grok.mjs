// Grok Build (xAI's `grok`; since 2.x it is the unified CLI that took in Cursor's). ACP on stdio: `grok agent stdio`.
// Verified against grok 2.0.9 without an account (handshake, tool restriction, permissions, streaming, resume — the
// model side played by a local stand-in); the path through a real subscription sign-in is not verified.
// Docs: https://docs.grok.com/build/ (headless-scripting#acp, features/permissions, features/mcp-servers, settings).
import fs from 'node:fs';
import path from 'node:path';
import { installed, homeOf, exec, launch } from './common.mjs';
import { commandLogin } from './login.mjs';
import { acpProbe } from '../acp.mjs';

const MARK = '# written by WitBox — do not edit';
// In ACP mode the command-line switches for tools and permissions are ignored; what works is an agent file that
// leaves the model only the two MCP tools (their internal ids), an allow rule for our server, and _meta on session/new.
const AGENT = `---\nname: witbox\ndescription: WitBox bot (MCP tools only)\ntools: search_tool, use_tool\n---\nYou work only through the tools of your MCP server.\n`; // without a body the file is ignored
// The deny rules are a second lock: should the agent file ever be ignored, Grok's own shell, file and web tools are
// still refused (deny wins over every mode).
const config = (servers) => `${MARK}\n[permission]\nallow = [${servers.map((s) => `"MCPTool(${s}__*)"`).join(', ')}]\ndeny = ["Bash(*)", "Read(**)", "Edit(**)", "Write(**)", "WebFetch(*)", "WebSearch(*)"]\n\n[cli]\nauto_update = false\n\n[features]\ntelemetry = false\n`;
const gh = (home) => path.join(home, '.grok');

export default {
  id: 'grok', name: 'Grok Build', vendor: 'xAI', bin: 'grok', minVersion: '2.0.9',
  install: { command: 'curl -fsSL https://x.ai/cli/unified/install.sh | bash', url: 'https://docs.grok.com/build/overview' },
  env: (home) => ({ GROK_HOME: gh(home), GROK_DISABLE_AUTOUPDATER: '1', GROK_TELEMETRY_ENABLED: '0', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', GROK_TELEMETRY_TRACE_UPLOAD: '0' }),
  caps: { usage: true, thinking: true, images: true, warm: true },
  args: () => ['agent', 'stdio'],
  prepare(c) {
    const d = gh(c.home), f = path.join(d, 'config.toml'), want = config([...new Set(['bot', 'mem', 'probe', c.mcp?.name || 'bot'])]);
    fs.mkdirSync(path.join(d, 'agents'), { recursive: true, mode: 0o700 });
    let cur = ''; try { cur = fs.readFileSync(f, 'utf8'); } catch {}
    if (cur !== want && (!cur || cur.startsWith(MARK))) fs.writeFileSync(f, want, { mode: 0o600 });
    if ((() => { try { return fs.readFileSync(path.join(d, 'agents', 'witbox.md'), 'utf8'); } catch { return ''; } })() !== AGENT) fs.writeFileSync(path.join(d, 'agents', 'witbox.md'), AGENT, { mode: 0o600 });
  },
  sessionMeta: (c) => ({ agentProfile: 'witbox', ...(c.system ? { systemPromptOverride: c.system } : {}) }),
  // a stored sign-in is taken up as "cached_token"; "grok.com" would open a browser and wait
  authMethods: (init) => ['cached_token', ...(init?.authMethods || []).map((m) => m.id).filter((id) => id === 'xai.api_key')],
  ours: (tc, server) => String(tc.rawInput?.tool_name || tc.title || '').startsWith(server + '__'),
  async select(rpc, sid, c, r) {
    const { model } = c.t, effort = c.spec.effort;
    if (model && model !== 'default' && r?.models?.currentModelId !== model) await rpc.request('session/set_model', { sessionId: sid, modelId: model }, 15000);
    const opt = (r?.configOptions || []).find((o) => o.id === 'reasoning_effort' || o.category === 'thought_level');
    if (effort && opt) { const have = (opt.options || []).map((o) => o.value ?? o.id), want = have.includes(effort) ? effort : ['xhigh', 'max'].includes(effort) && have.includes('high') ? 'high' : null; if (want) await rpc.request('session/set_config_option', { sessionId: sid, configId: opt.id, value: want }, 15000).catch(() => {}); }
  },
  usage(r) { const u = r?._meta?.usage; if (!u) return null; const cr = u.cachedReadTokens || 0, cw = u.cacheCreationTokens || 0; return { in: Math.max(0, (u.inputTokens || 0) - cr - cw), out: u.outputTokens || 0, cacheRead: cr, cacheWrite: cw }; },
  modelCalls: (r) => r?._meta?.usage?.modelCalls || 0,
  // Grok reaches MCP tools through two tools of its own and names them <server>__<tool>: the prompt names them that
  // way too and gets one sentence on how to call them (shorter names pay for the sentence: the prompt does not grow)
  system: (p, s) => p.replaceAll(`mcp__${s}__`, `${s}__`) + `\n\n# Tool calls\nA tool named ${s}__X: call CallMcpTool with server "${s}" and toolName "X" (the file tools Read, Write, Edit… too). GetMcpTools shows parameters.\n`,
  errorOf: (t) => (/SuperGrok subscription required|free usage limit|free_usage_paywall|run out of credits|credit_limit/i.test(t) ? 'plan' : /Rate limited|rate limit for your plan/i.test(t) ? 'rate' : /Authentication required|Not signed in|Not logged in/i.test(t) ? 'login' : null),
  curated: [{ id: 'default', name: 'Grok Build (Auto)' }, { id: 'grok-4.7', name: 'Grok 4.7' }, { id: 'grok-4.6', name: 'Grok 4.6' }, { id: 'grok-4.5', name: 'Grok 4.5' }],
  async status() {
    const w = await installed(this), home = homeOf(this.id), r = await exec(this, w.path, ['whoami', '--format', 'json'], { home });
    let j = {}; try { j = JSON.parse(r.out.slice(r.out.indexOf('{'))); } catch {}
    return { signedIn: !!j.isAuthenticated, email: j.email || j.user?.email || '', plan: j.subscriptionTier || j.plan || '' };
  },
  // The plan's usage limit, as `grok usage` prints it: one window (weekly or monthly), and what was spent beyond the plan.
  async quota() {
    const w = await installed(this), home = homeOf(this.id), r = await exec(this, w.path, ['usage', '--json'], { home, timeout: 40000 });
    let j = null; try { j = JSON.parse(r.out.slice(r.out.indexOf('{'))); } catch {}
    if (!j || j.status !== 'ok' || typeof j.usedPercent !== 'number') throw new Error(String(j?.message || j?.status || r.err || r.out || 'no answer').trim().slice(0, 200));
    const t = j.resetsAt ? Date.parse(j.resetsAt) : NaN, extra = Number(j.payAsYouGo?.usedCents) || 0;
    return { plan: String(j.plan || ''), windows: [{ period: String(j.period || ''), used: j.usedPercent, resetsAt: Number.isFinite(t) ? t : null }], ...(extra ? { extraCents: extra } : {}) };
  },
  async listModels() { const p = await acpProbe(this); return p.signedIn && p.models.length ? p.models.map((m) => ({ ...m, name: m.id === 'default' ? 'Grok Build (Auto)' : m.name })) : null; },
  // prints a sign-in link on cursor.com (no separate code in 2.0.9) and waits until the browser side is done
  async login() { const w = await installed(this), home = homeOf(this.id); this.prepare({ home }); return commandLogin(launch(this, w.path, ['login', '--device-auth'], { home })); },
  async logout() { const w = await installed(this), home = homeOf(this.id); await exec(this, w.path, ['logout'], { home }); },
};
