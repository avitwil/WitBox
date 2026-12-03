// Offline identity check for what the model is shown. Without calling any model it builds, for every bot of a data
// folder and every kind of turn, exactly what the Claude engine hands the SDK — the system prompt, the options and each
// tool definition as the tool server lists it (name, description, JSON schema) — and writes one JSON file per case.
// Run it on two revisions of the code against the same copy of the data and diff the folders: any difference is a
// change in what the model reads (and pays for).
//   WITBOX_DATA=<a copy of demo data> node tests/prompt-dump.mjs <out-dir>
import fs from 'node:fs';
import path from 'node:path';

const out = path.resolve(process.argv[2] || 'prompt-dump');
if (!process.env.WITBOX_DATA) { console.error('set WITBOX_DATA to a copy of demo data (the dump switches an add-on on in memory)'); process.exit(2); }
const { state } = await import('../server/store.mjs');
const addons = await import('../server/addons.mjs');
const agent = await import('../server/agent.mjs');
const { describeSdk } = await import('../server/engine/debug.mjs');
const { seal } = await import('../server/vault.mjs');
await addons.loadAddons();

// buildOpts gives SDK options (before the engine split) or an engine spec (after it)
const toSdk = async (o) => ('system' in o ? (await import('../server/engine/claude.mjs'))._test.sdkOptions(o) : o);
const PROVS = {
  claude: { model: 'claude-haiku-5-5', env: {}, provider: 'claude' },
  local: { model: 'qwen3', provider: 'local:abc', env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9/v1', ANTHROPIC_AUTH_TOKEN: 'local', ANTHROPIC_API_KEY: '', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1' } },
  addon: { provider: 'addon:openai', model: 'gpt-x', engineName: 'OpenAI gpt-x', dropTools: ['WebSearch'], env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8' } },
};
const KINDS = {
  chat: { ctx: { source: 'chat' } }, dashboard: { ctx: { source: 'chat', dashboard: true } }, voice: { ctx: { source: 'chat', voice: true } },
  routine: { ctx: { source: 'routine', routineName: 'Morning check' }, isolated: true }, frombot: { ctx: { source: 'bot', fromBot: 'Max', depth: 1 } },
  build: { ctx: { source: 'build', voice: false, dashboard: false }, isolated: true, building: true },
};
let n = 0;
async function dump(tag, bot, kind, prov) {
  const k = KINDS[kind], turn = { bot, ctx: k.ctx, msg: { blocks: [] }, abort: new AbortController(), building: !!k.building };
  if (!k.ctx.voice) turn.lateMemory = () => '';
  const o = await toSdk(agent._test.buildOpts(bot, turn, k.ctx, PROVS[prov], 'low', turn.abort, !!k.isolated));
  const d = await describeSdk({ prompt: (async function* () {})(), options: o });
  d.systemPrompt.prompt = d.systemPrompt.prompt.replace(/- Current date\/time: .*/, '- Current date/time: <now>');
  fs.writeFileSync(path.join(out, tag + '.json'), JSON.stringify(d, null, 1)); n++;
}
fs.mkdirSync(out, { recursive: true });
for (const bot of state.bots) for (const kind of Object.keys(KINDS)) await dump(`${bot.id}-${kind}-claude`, bot, kind, 'claude');
const b = state.bots.find((x) => x.id !== state.settings.mainBotId) || state.bots[0];
for (const prov of ['local', 'addon']) await dump(`${b.id}-chat-${prov}`, b, 'chat', prov);
// connector permissions, approval rules, sudo, strict approvals — everything that changes the text or the tool list
Object.assign(b, { connPerms: { claude_ai_Gmail: { level: 'none', ask: true }, claude_ai_Google_Drive: { level: 'read', ask: true } }, pcSudo: true, rules: 'Always answer briefly.' });
Object.assign(state.settings, { askRules: ['Paying for anything'], allowRules: ['Reading mail'], approvalMode: 'strict', language: 'en' });
await dump(`${b.id}-chat-claude-perms`, b, 'chat', 'claude');
// an add-on that brings its own tools and prompt section
state.addons = { ...state.addons, openai: { enabled: true, settings: { images: true, speech: true, transcribe: true, consult: true }, secrets: { apiKey: seal('sk-test'), key: seal('sk-test') } } };
await dump(`${b.id}-chat-claude-addon`, b, 'chat', 'claude');
console.log(`${n} cases written to ${out}`);
process.exit(0);
