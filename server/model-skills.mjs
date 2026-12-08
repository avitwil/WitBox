// What each model is good at, so that automatic choice can give a request to the model that suits it.
//
// A model is rated on a few kinds of work (1 = weak … 5 = the best there is) and has a level (1 = small and fast …
// 4 = the strongest and costliest). The rating starts from the model's family (its name), is moved by what its own
// provider says about it (the description in the provider's model list: "our most capable model for complex
// coding", "excels at visual understanding and computer use", "fast and affordable"…), and the owner's own numbers
// (Settings → Models) win over both. These are starting points, not measurements. Where a model is found on the public
// leaderboards its scores come from there instead, and its speed is measured on this server (model-ratings.mjs).
import { state } from './store.mjs';
import * as ratings from './model-ratings.mjs';

export const KINDS = ['code', 'design', 'writing', 'reasoning', 'vision', 'video', 'computer', 'research', 'speed'];
const R = (level, code, design, writing, reasoning, vision, video, computer, research, speed) => ({ level, code, design, writing, reasoning, vision, video, computer, research, speed });
// first match wins; the name is the model's own id, without the connection it comes through
const FAMILIES = [
  [/claude.*fable/, R(4, 5, 5, 5, 5, 4, 2, 5, 5, 2)],
  [/claude.*opus/, R(3, 5, 4, 5, 5, 4, 2, 5, 4, 3)],
  [/claude.*sonnet/, R(2, 4, 4, 4, 4, 4, 2, 4, 4, 4)],
  [/claude.*haiku/, R(1, 3, 3, 3, 3, 3, 1, 3, 3, 5)],
  [/gpt.*astra/, R(4, 5, 4, 4, 5, 4, 2, 4, 4, 2)],
  [/gpt.*terra/, R(2, 3, 4, 3, 3, 5, 3, 5, 3, 4)],
  [/gpt.*luna/, R(1, 3, 3, 3, 3, 3, 1, 3, 3, 5)],
  [/gpt.*codex/, R(3, 5, 3, 3, 4, 3, 1, 4, 3, 3)],
  [/gpt.*sol|^gpt-[\d.]+$/, R(3, 4, 4, 4, 4, 4, 2, 4, 4, 4)],
  [/gemini.*orchestrator/, R(3, 4, 4, 4, 4, 5, 4, 5, 4, 3)],
  [/gemini.*(flash|hydrogen)/, R(1, 3, 3, 3, 3, 4, 4, 3, 3, 5)],
  [/gemini.*argon/, R(2, 4, 4, 4, 4, 5, 4, 4, 4, 4)],
  [/gemini/, R(3, 4, 5, 4, 4, 5, 5, 4, 4, 3)],
  [/grok|^default$/, R(3, 4, 3, 4, 4, 4, 2, 4, 5, 3)],
  [/composer/, R(2, 4, 3, 3, 3, 3, 1, 3, 3, 5)],
  [/muse/, R(2, 3, 4, 4, 3, 4, 3, 3, 3, 4)],
];
const UNKNOWN = R(2, 3, 3, 3, 3, 3, 2, 3, 3, 3);
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(n) || lo)));
/** The model's own id: "p:<connection>:gpt-6.2-sol" → "gpt-6.2-sol". */
export const bare = (id) => String(id || '').replace(/^p:[^:]+:/, '').replace(/^local:/, '').toLowerCase();
/** How new the model is within its family: "gpt-6.2-sol" → 6.2 (0 when the name carries no number). */
export const versionOf = (id) => { const m = /(\d+(?:[.-]\d+)?)/.exec(bare(id).replace(/^claude-(\w+)-/, '$1 ')); return m ? Number(m[1].replace('-', '.')) || 0 : 0; };

/** { level, code, design, … } of a model. desc: what its provider says about it, when it says anything. */
export function rate(id, desc = '', withSource = false) {
  const name = bare(id), base = { ...(FAMILIES.find(([re]) => re.test(name))?.[1] || UNKNOWN) }, d = String(desc || '').toLowerCase();
  if (d) {
    if (/most capable|complex|professional/.test(d)) { base.level = Math.max(base.level, 4); base.reasoning = Math.max(base.reasoning, 5); }
    if (/fast|affordable|efficient|easier|simpler|lightweight/.test(d)) base.speed = Math.max(base.speed, 4);
    if (/affordable|easier|simpler|lightweight/.test(d)) base.level = Math.min(base.level, 1);
    if (/visual|vision|image/.test(d)) base.vision = 5;
    if (/computer use|browser/.test(d)) base.computer = 5;
    if (/cod(e|ing)/.test(d)) base.code = Math.max(base.code, 4);
    if (/video/.test(d)) base.video = Math.max(base.video, 4);
    if (/research|search/.test(d)) base.research = Math.max(base.research, 4);
    if (/legacy/.test(d)) for (const k of KINDS) if (k !== 'speed') base[k] = Math.max(1, base[k] - 1);
  }
  const src = Object.fromEntries(['level', ...KINDS].map((k) => [k, 'estimate']));
  // how people ranked the model on the public leaderboards, for the kinds of work it was found in (model-ratings.mjs)
  for (const [k, v] of Object.entries(ratings.web(id))) { base[k] = v; src[k] = 'web'; }
  const m = ratings.measured(id); if (m?.speed) { base.speed = m.speed; src.speed = 'measured'; }
  const own = state.settings.modelSkills?.[id];
  if (own && typeof own === 'object') for (const k of ['level', ...KINDS]) if (own[k] != null) { base[k] = clamp(own[k], 1, k === 'level' ? 4 : 5); src[k] = 'owner'; }
  if (withSource) return { ...base, src };
  return base;
}

/**
 * The model of `pool` for a request. kind: one of KINDS (or anything else: general work) · complexity 1-4 ·
 * meta(id) → { desc, connectors } · needConnectors: the request needs the user's connected accounts.
 * A trivial request goes to the quickest small model. Otherwise: among the models strong enough for the request,
 * the best at this kind of work, a stronger model than needed counting for less; between equals the less costly
 * one, then the newer one.
 */
// the pool in the order pick() would choose from it: the first is pick()'s choice, the rest are the next best for the same request
export function ranked(pool, opts = {}) {
  const out = []; let rest = [...new Set(pool)];
  while (rest.length) { const h = pick(rest, opts); if (!h) break; out.push(h.id); rest = rest.filter((x) => x !== h.id); }
  return out;
}

export function pick(pool, { kind = '', complexity = 2, needConnectors = false, meta = () => ({}) } = {}) {
  let rows = pool.map((id, i) => ({ id, i, ...meta(id), r: rate(id, meta(id)?.desc), v: versionOf(id) }));
  if (!rows.length) return null;
  if (needConnectors && rows.some((x) => x.connectors)) rows = rows.filter((x) => x.connectors);
  const top = Math.max(...rows.map((x) => x.r.level)), want = Math.min(clamp(complexity, 1, 4), top);
  const able = rows.filter((x) => x.r.level >= want);
  if (complexity <= 1) return able.sort((a, b) => a.r.level - b.r.level || b.r.speed - a.r.speed || a.i - b.i)[0];
  // a model stronger (and costlier) than the request needs has to be better at the work by a full point per level to be chosen
  const k = KINDS.includes(kind) && kind !== 'speed' ? kind : null, score = (x) => (k ? x.r[k] : (x.r.reasoning + x.r.writing) / 2) - (x.r.level - want);
  return able.sort((a, b) => score(b) - score(a) || a.r.level - b.r.level || b.v - a.v || a.i - b.i)[0];
}
