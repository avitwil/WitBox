// The small model calls around the bots — one place decides which model each of them runs on, and runs it.
// Roles: classify (how hard is this request) · memory (the live memory) · draft (one-off writing for the app: a bot
// profile, a permission plan) · learn (the background learner; it follows the builder model) · routine (the model of
// a routine run, null = the bot's own choice) · probe (starting a process only to ask it something; no model call).
import { state, MODELS } from '../store.mjs';
import * as addons from '../addons.mjs';
import { engineFor, providerOf, resolveLocal } from './index.mjs';
import * as providers from '../providers/store.mjs';
import * as claudeauth from '../claudeauth.mjs';

const generic = (id) => { const r = /^p:/.test(id || '') ? providers.resolve(id) : null; return r?.model.enabled ? providers.publicModels().find((m) => m.id === r.id) : null; };
export const tierOf = (id) => MODELS.find((m) => m.id === id)?.tier ?? generic(id)?.tier ?? 0;

// The models automatic choice may use, cheapest first. With "every account" on (the default), that is every model the
// owner left switched on in every connected account that can carry the bots' tools, next to the allowed Claude
// models; with it off, only the models the owner ticked for automatic choice.
export function autoPool() {
  const picked = state.settings.autoModels || [];
  const allowed = picked.filter((id) => MODELS.some((m) => m.id === id) || resolveLocal(id));
  const capable = (id) => ['full', 'unknown'].includes(generic(id)?.toolTier);
  const others = state.settings.autoAll !== false ? providers.publicModels().map((m) => m.id).filter(capable) : picked.filter(capable);
  const main = [...new Set([...allowed.filter((id) => !id.startsWith('local:')), ...others])].sort((a, b) => tierOf(a) - tierOf(b));
  return main.length ? main : allowed;
}
/** What automatic choice needs to know about a model of the pool: what its provider says of it, and whether it reaches the user's connected accounts. */
export const modelMeta = (id) => ({ desc: generic(id)?.desc || '', connectors: MODELS.some((m) => m.id === id) });

// Building is a one-time investment that makes every later run cheaper, so it gets the best model and deep thinking.
export function builderModel() {
  const want = state.settings.builderModel || 'claude-opus-5-5';
  if (MODELS.some((m) => m.id === want) || generic(want)) return want;
  if (want.startsWith('addon:')) { try { if (addons.provider(want)) return want; } catch {} }
  if (want.startsWith('local:') && (state.settings.localModels || []).some((l) => 'local:' + l.id === want)) return want;
  return [...MODELS].sort((a, b) => b.tier - a.tier).find((m) => m.tier <= 3)?.id || MODELS[MODELS.length - 1].id;
}

const ROLES = {
  classify: () => autoPool()[0],
  memory: () => {
    const allowed = (state.settings.autoModels || []).filter((id) => MODELS.some((m) => m.id === id));
    const byTier = MODELS.filter((m) => !allowed.length || allowed.includes(m.id)).sort((a, b) => a.tier - b.tier);
    return (byTier[0] || MODELS[0]).id;
  },
  draft: ({ model = 'claude-sonnet-5-5' } = {}) => {
    const allowed = state.settings.autoModels.filter((id) => !id.startsWith('local:'));
    if (allowed.length && !allowed.includes(model)) model = allowed.sort((a, b) => tierOf(a) - tierOf(b)).find((id) => tierOf(id) >= 2) || allowed[allowed.length - 1];
    return model;
  },
  // writing memory and skills is done by the builder model, when it is one of Claude's
  learn: () => { const m = builderModel(); return MODELS.some((x) => x.id === m) ? m : 'claude-opus-5-5'; },
  routine: ({ routine: r }) => {
    if (r.model || r.trigger.type !== 'email') return r.model || null;
    const a = (state.settings.autoModels || []).filter((id) => MODELS.some((m) => m.id === id)).sort((x, y) => tierOf(x) - tierOf(y));
    return a[0] || 'claude-haiku-5-5';
  },
  probe: () => 'claude-haiku-5-5',
};
// Which model a role runs on: the owner's choice (Settings → Providers), else the default above — and when the Claude
// subscription is not signed in at all, the cheapest capable model of the other connections.
const noClaude = () => claudeauth.current().loggedIn === false;
const fallbackModel = (role) => (noClaude() ? providers.cheapest({ needTools: role !== 'classify' && role !== 'draft' }) : null);
export function auxModel(role, o) {
  if (role === 'probe') return ROLES.probe();
  if (role === 'routine') { const r = o?.routine; if (r && (r.model || r.trigger.type !== 'email')) return r.model || null; return providers.auxChoice('routine') || fallbackModel(role) || ROLES.routine(o); }
  return providers.auxChoice(role) || fallbackModel(role) || ROLES[role](o);
}
providers.setAuxDefault((role) => fallbackModel(role) || (role === 'routine' ? ROLES.routine({ routine: { trigger: { type: 'email' } } }) : ROLES[role]()));

/** Run one auxiliary call to its end: spec as for engine.run (model optional — the role decides). → { text, costUsd }. */
export async function auxRun(role, { model = auxModel(role), ...spec }) {
  const prov = providerOf(model);
  const env = Object.keys(prov.env || {}).length || spec.env ? { ...prov.env, ...spec.env } : undefined;
  let res = null;
  for await (const e of engineFor(prov).run({ ...spec, model: prov.model, env })) if (e.type === 'result') res = e;
  return { text: res?.text || '', costUsd: res?.costUsd || 0 };
}
