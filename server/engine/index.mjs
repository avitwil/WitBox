// Engines: what actually runs a bot's agent loop. Three exist — Claude Code through the Claude Agent SDK (the Claude
// subscription), the generic engine (our own loop) for models reached with an API key or on a local server, and the
// CLI engine (another vendor's own command-line agent, on the owner's subscription with that vendor). The
// rest of the server asks for an engine by model and uses only the interface: run(spec) → handle of neutral events, and caps.
import { state } from '../store.mjs';
import * as addons from '../addons.mjs';
import * as claude from './claude.mjs';
import * as generic from './generic.mjs';
import * as cli from './acp.mjs';
import * as providers from '../providers/store.mjs';
import * as claudeauth from '../claudeauth.mjs';
import { classify, failsOver } from './errors.mjs';

export function resolveLocal(modelId) {
  if (!modelId?.startsWith('local:')) return null;
  return state.settings.localModels.find((l) => 'local:' + l.id === modelId) || null;
}
// Where a model id leads: { model, env, provider, engine?, engineName?, dropTools?, target?, caps? }.
export function providerOf(modelId) {
  // The translating paths of earlier versions (an add-on's proxy, a local server spoken to as if it were Anthropic)
  // stay as a fallback behind settings.legacyTranslate; without it those models run on the generic engine.
  const legacy = !!state.settings.legacyTranslate && /^(addon|local):/.test(modelId || '');
  const r = legacy ? null : providers.resolve(modelId);
  if (r) return { model: r.model.id, env: {}, provider: 'p:' + r.conn.id, engine: 'generic', engineName: r.model.name === r.conn.label ? r.model.name : `${r.model.name} (${r.conn.label})`, id: r.id, ...providers.target(r) }; // a subscription connection's target says engine: 'cli'
  if (/^p:/.test(modelId || '')) throw new Error(state.settings.language === 'en' ? 'The connection that provides this bot\'s model was removed. Choose another model in the bot\'s settings.' : 'החיבור שמספק את המודל של הבוט הזה הוסר. בוחרים מודל אחר בהגדרות הבוט.');
  const ad = addons.provider(modelId); // a model that an add-on provides: { model, env, provider, engineName, dropTools }
  if (ad) return ad;
  const lm = resolveLocal(modelId);
  if (!lm) return { model: modelId, env: {}, provider: 'claude' };
  return { model: lm.model, provider: 'local:' + lm.id, env: { ANTHROPIC_BASE_URL: lm.baseUrl.replace(/\/+$/, ''), ANTHROPIC_AUTH_TOKEN: lm.apiKey || 'local', ANTHROPIC_API_KEY: '', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1' } };
}

// caps: connectors = the user's Claude connectors attach to the run (and tool search finds them) · thinking, cache,
// images = the model side supports them · efforts = the effort levels the model tells apart (absent: all) ·
// toolTier = how much of the tool set the model can carry (full | limited | chat) · ctxWindow in tokens.
const CAPS = { connectors: true, thinking: true, cache: true, images: true, toolTier: 'full', ctxWindow: 200000 };
// The connectors of the Claude account exist only with a claude.ai sign-in (not with a long-lived token or an API key).
const claudeEngine = { id: 'claude', get caps() { return claudeauth.current().connectors === false ? { ...CAPS, connectors: false } : CAPS; }, run: claude.run };
const foreign = { ...claudeEngine, caps: { ...CAPS, connectors: false } }; // another vendor's model on the Claude engine: no Claude connectors

/** The engine for a model id or for what providerOf returned. */
export function engineFor(x) {
  const prov = typeof x === 'string' ? (x === 'claude' ? { provider: 'claude' } : providerOf(x)) : x || { provider: 'claude' };
  // a vendor's own command-line agent on the owner's subscription, with our tools (engine/acp.mjs)
  if (prov.engine === 'cli') return { id: 'cli', caps: prov.caps, run: (spec) => cli.run({ ...spec, target: prov.target, caps: prov.caps }) };
  if (prov.engine === 'generic') return { id: 'generic', caps: prov.caps, run: (spec) => generic.run({ ...spec, target: prov.target, caps: prov.caps }) };
  return (prov.provider || 'claude') === 'claude' ? claudeEngine : foreign;
}
// A session is continued only while it is small next to the model's window (90k tokens on a 200k window).
export const freshLimit = (caps) => Math.min(90000, Math.round((caps?.ctxWindow || 200000) * 0.45));

/**
 * Try models in order. attempt(modelId, i) resolves to a run's result (or throws); the next model is tried only when
 * the failure is one another model can cure (rate limit, quota, outage — never a rejected key) and produced() says
 * nothing has reached the user yet. → { result, model, tried: [{ model, kind, error }] }; throws the last error.
 */
export async function tryChain(models, attempt, { produced = () => false } = {}) {
  const tried = [];
  for (let i = 0; i < models.length; i++) {
    const more = i < models.length - 1;
    try {
      const result = await attempt(models[i], i);
      const bad = result && (result.isError || result.subtype !== 'success') && result.subtype !== 'interrupted' && result.subtype !== 'error_max_turns' ? classify([result.text, ...(result.errors || [])].join(' ')) : null;
      if (bad && more && failsOver(bad) && !produced()) { tried.push({ model: models[i], kind: bad, error: String(result.text || result.errors?.[0] || bad).slice(0, 200) }); continue; }
      return { result, model: models[i], tried };
    } catch (e) {
      const kind = classify(e);
      if (!more || !failsOver(kind) || produced()) { e.tried = tried; throw e; }
      tried.push({ model: models[i], kind, error: String(e.message || e).slice(0, 200) });
    }
  }
}
