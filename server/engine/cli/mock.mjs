// A stand-in agent for the tests (tests/mock-acp-agent.mjs): it exists only when WITBOX_MOCK_ACP names that script.
import fs from 'node:fs';
import path from 'node:path';
import { homeOf, launch } from './common.mjs';
import { commandLogin } from './login.mjs';
import { acpProbe } from '../acp.mjs';

const script = () => process.env.WITBOX_MOCK_ACP || '';
export default {
  id: 'mock', name: 'Mock CLI', vendor: 'Mock', bin: 'mock-acp-agent', minVersion: '1.0.0',
  install: { command: 'npm install -g mock-acp-agent', url: 'https://example.test/install' },
  command: () => ({ cmd: process.execPath, args: [script()] }),
  env: () => Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('MOCK_ACP_'))),
  // in the box it needs what a real agent carries inside its program: the stand-in's own folder, its script, its log
  sandbox(e) { const log = e.MOCK_ACP_LOG; if (log) { try { fs.closeSync(fs.openSync(log, 'a')); } catch {} } return { ro: [path.dirname(script()), e.MOCK_ACP_SCRIPT].filter(Boolean), rw: [log].filter(Boolean) }; },
  caps: { usage: true, thinking: true, images: true, warm: true },
  args: (c) => ['acp', ...(c.t?.mockMode ? ['--mode', c.t.mockMode] : [])],
  sessionMeta: (c) => ({ systemPrompt: c.system }),
  authMethods: () => ['cached'],
  ours: (tc, server) => String(tc.title || '').startsWith(`mcp_${server}_`),
  usage: (r) => (r?.usage ? { in: r.usage.inputTokens || 0, out: r.usage.outputTokens || 0, cacheRead: 0, cacheWrite: 0 } : null),
  curated: [{ id: 'mock-1', name: 'Mock One' }],
  async quota() { return { plan: 'Mock Pro', windows: [{ minutes: 300, used: 12.4, resetsAt: Date.now() + 3600e3 }, { minutes: 10080, used: 91, resetsAt: Date.now() + 5 * 86400e3 }] }; },
  async status() { const p = await acpProbe(this, { ms: 15000 }); return { signedIn: p.signedIn, email: p.signedIn ? 'owner@example.test' : '', plan: p.signedIn ? 'Mock Pro' : '' }; },
  async listModels() { const p = await acpProbe(this, { ms: 15000 }); return p.signedIn && p.models.length ? p.models : null; },
  async login() { const home = homeOf(this.id); return commandLogin(launch(this, process.execPath, [script(), 'login'], { home }), { needsCode: process.env.MOCK_ACP_LOGIN === 'paste', expiresMs: Number(process.env.MOCK_ACP_EXPIRES) || 15 * 60000 }); },
  async logout() { try { fs.unlinkSync(path.join(homeOf(this.id), 'auth.json')); } catch {} },
};
