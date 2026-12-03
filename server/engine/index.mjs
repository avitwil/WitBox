// Engines: what actually runs a bot's agent loop. Today there is one — Claude Code through the Claude Agent SDK — and
// models of other vendors reach it through an Anthropic-compatible endpoint (a local model, an add-on's proxy). The rest
// of the server asks for an engine by model and uses only the interface: run(spec) → handle of neutral events, and caps.
import { state } from '../store.mjs';
import * as addons from '../addons.mjs';
import * as claude from './claude.mjs';

export function resolveLocal(modelId) {
  if (!modelId?.startsWith('local:')) return null;
  return state.settings.localModels.find((l) => 'local:' + l.id === modelId) || null;
}
// Where a model id leads: { model, env, provider, engineName?, dropTools? }.
export function providerOf(modelId) {
  const ad = addons.provider(modelId); // a model that an add-on provides: { model, env, provider, engineName, dropTools }
  if (ad) return ad;
  const lm = resolveLocal(modelId);
  if (!lm) return { model: modelId, env: {}, provider: 'claude' };
  return { model: lm.model, provider: 'local:' + lm.id, env: { ANTHROPIC_BASE_URL: lm.baseUrl.replace(/\/+$/, ''), ANTHROPIC_AUTH_TOKEN: lm.apiKey || 'local', ANTHROPIC_API_KEY: '', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1' } };
}

// caps: connectors = the user's Claude connectors attach to the run (and tool search finds them) · thinking, cache,
// images = the model side supports them · toolTier = how much of the tool set the engine can carry · ctxWindow in tokens.
const CAPS = { connectors: true, thinking: true, cache: true, images: true, toolTier: 'full', ctxWindow: 200000 };
const claudeEngine = { id: 'claude', caps: CAPS, run: claude.run };
const foreign = { ...claudeEngine, caps: { ...CAPS, connectors: false } }; // another vendor's model on the Claude engine: no Claude connectors

/** The engine for a model id or for what providerOf returned. For now always the Claude engine. */
export function engineFor(x) {
  const provider = typeof x === 'string' ? (/^(local|addon):/.test(x) ? x : 'claude') : x?.provider || 'claude';
  return provider === 'claude' ? claudeEngine : foreign;
}
