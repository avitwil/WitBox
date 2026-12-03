// Debug only — never on unless WITBOX_DUMP_SDK=<dir> is set. Writes, once per kind of run, exactly what the Claude
// Agent SDK is handed (system prompt, options, every tool definition as its MCP server lists it), so a refactor can be
// checked for byte-identical prompts and tools: dump before, dump after, diff.
import fs from 'node:fs';
import path from 'node:path';

const DIR = process.env.WITBOX_DUMP_SDK;
const seen = new Set();
const sorted = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));

function tagOf(o) {
  const sp = o.systemPrompt;
  if (sp && typeof sp === 'object') {
    const p = sp.prompt || '';
    const kind = o.maxTurns === 150 ? 'build' : /THIS IS A LIVE VOICE/.test(p) ? 'voice' : /started automatically by your routine/.test(p) ? 'routine' : /sent to you by another bot/.test(p) ? 'frombot' : 'chat';
    return `bot-${path.basename(o.cwd || '')}-${kind}`;
  }
  return 'aux-' + String(sp ?? 'none').slice(0, 28).replace(/[^\w]+/g, '_');
}

// What one query() call is given, as plain data (secrets in env are masked).
export async function describeSdk({ prompt, options: o = {} }) {
  const servers = {};
  for (const [k, s] of Object.entries(o.mcpServers || {})) servers[k] = { type: s.type, name: s.name, tools: (await s.instance.server._requestHandlers.get('tools/list')({ method: 'tools/list', params: {} }, {})).tools };
  const { mcpServers, env, canUseTool, hooks, abortController, systemPrompt, resume, ...rest } = o;
  return {
    promptKind: typeof prompt === 'string' ? 'string' : 'stream', options: sorted(rest), systemPrompt,
    env: env ? sorted(Object.fromEntries(Object.entries(env).filter(([k, v]) => process.env[k] !== v).map(([k, v]) => [k, /TOKEN|KEY|SECRET/.test(k) ? '<set>' : v]))) : null,
    canUseTool: !!canUseTool, hooks: hooks ? Object.fromEntries(Object.entries(hooks).map(([k, v]) => [k, v.map((m) => m.hooks.length)])) : null, abortController: !!abortController,
    mcpServers: mcpServers ? servers : null,
  };
}

export function dumpSdk(call) {
  if (!DIR) return;
  const tag = tagOf(call.options || {}); if (seen.has(tag)) return; seen.add(tag);
  describeSdk(call).then((out) => { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(path.join(DIR, tag + '.json'), JSON.stringify(out, null, 1)); }).catch((e) => console.error('sdk dump', e.message));
}
