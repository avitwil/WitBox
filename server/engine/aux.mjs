// The small model calls around the bots — one place decides which model each of them runs on, and runs it.
// Roles: classify (how hard is this request) · memory (the live memory) · draft (one-off writing for the app: a bot
// profile, a permission plan) · learn (the background learner; it follows the builder model) · routine (the model of
// a routine run, null = the bot's own choice) · probe (starting a process only to ask it something; no model call).
import { state, MODELS } from '../store.mjs';
import * as addons from '../addons.mjs';
import { engineFor, providerOf, resolveLocal } from './index.mjs';

export const tierOf = (id) => MODELS.find((m) => m.id === id)?.tier ?? 0;

// The models automatic choice may use, cheapest first: the allowed Claude models, or whatever is allowed when none is.
export function autoPool() {
  const allowed = (state.settings.autoModels || []).filter((id) => MODELS.some((m) => m.id === id) || resolveLocal(id));
  const claudeAllowed = allowed.filter((id) => !id.startsWith('local:')).sort((a, b) => tierOf(a) - tierOf(b));
  return claudeAllowed.length ? claudeAllowed : allowed;
}

// Building is a one-time investment that makes every later run cheaper, so it gets the best model and deep thinking.
export function builderModel() {
  const want = state.settings.builderModel || 'claude-opus-5-5';
  if (MODELS.some((m) => m.id === want)) return want;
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
export const auxModel = (role, o) => ROLES[role](o);

/** Run one auxiliary call to its end: spec as for engine.run (model optional — the role decides). → { text, costUsd }. */
export async function auxRun(role, { model = auxModel(role), ...spec }) {
  const prov = providerOf(model);
  const env = Object.keys(prov.env || {}).length || spec.env ? { ...prov.env, ...spec.env } : undefined;
  let res = null;
  for await (const e of engineFor(prov).run({ ...spec, model: prov.model, env })) if (e.type === 'result') res = e;
  return { text: res?.text || '', costUsd: res?.costUsd || 0 };
}
