// Where a model's ratings come from, beyond the starting estimate (model-skills.mjs):
//
//  · the web: once a week the public leaderboards of LMArena (the dataset lmarena-ai/leaderboard-dataset, read through
//    Hugging Face's dataset server) are fetched: how people ranked the models in blind comparisons, per kind of work.
//    A model found there gets its score from there. Nothing about this server or its owner is sent: it is a plain
//    read of a public table.
//  · measured here: when a model is first seen switched on in a connection, its speed is measured once (the time the
//    built-in tool-use check takes), and whether it can use the bots' tools at all. A model that is no longer in its
//    provider's list loses what was measured for it.
//
// The owner's own numbers (Settings → Models) still win over all of it. A model that is nowhere yet keeps the estimate.
import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './store.mjs';
import { writeAtomic } from './persist.mjs';

const FILE = path.join(DATA, 'model-ratings.json');
const HOST = 'https://datasets-server.huggingface.co', DATASET = 'lmarena-ai/leaderboard-dataset';
// our kind of work ← [table, category, the column that holds the score]
export const SOURCES = {
  code: ['text', 'coding', 'rating'], writing: ['text', 'creative_writing', 'rating'], reasoning: ['text', 'hard_prompts', 'rating'],
  design: ['webdev', 'overall', 'rating'], vision: ['vision', 'overall', 'rating'], research: ['search', 'overall', 'rating'], computer: ['agent_capability', 'overall', 'index_score'],
};
const WEEK = 7 * 24 * 3600e3;
let db = (() => { try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; } })();
db.web ||= {}; db.measured ||= {};
const persist = () => { try { writeAtomic(FILE, JSON.stringify(db), { mode: 0o600 }); } catch (e) { console.error('model-ratings.json could not be written:', e.message); } };

/** The name a model goes by in both places: "GPT-6.2 Astra (Max)" and "p:x:gpt-6.2-astra" → "gpt62astra". */
export const norm = (name) => String(name || '').replace(/^p:[^:]+:/, '').toLowerCase().replace(/\([^)]*\)/g, '').replace(/[-_ ](\d{8}|preview|latest|thinking|search)\b/g, '').replace(/[^a-z0-9]+/g, '');

/**
 * A table's rows → { normalised name: score 1..5 }. The score is the model's place among all the models of the table
 * (the tables' rating scales differ from one another, a model's place in them does not): the best is 5, and the
 * steps are widest at the top, where today's models are: the top tenth is above 3.9, the top fifth above 3, the
 * middle of the table is 1.5.
 */
export function scores(rows, col) {
  const best = new Map();
  for (const r of rows) { const n = norm(r.model_name), v = Number(r[col]); if (n && Number.isFinite(v)) best.set(n, Math.max(best.get(n) ?? -Infinity, v)); }   // "(High)", "(Max)"… are one model: its best showing counts
  const order = [...best].sort((x, y) => y[1] - x[1]), last = Math.max(1, order.length - 1);
  return Object.fromEntries(order.map(([n], i) => [n, Math.round((1 + 4 * (1 - i / last) ** 3) * 10) / 10]));
}

async function table(config, category, fetcher) {
  const rows = [];
  for (let offset = 0; offset < 3000; offset += 100) {
    const u = `${HOST}/filter?dataset=${encodeURIComponent(DATASET)}&config=${config}&split=latest&where=${encodeURIComponent(`"category"='${category}'`)}&offset=${offset}&length=100`;
    const r = await fetcher(u, { headers: { accept: 'application/json', 'user-agent': 'WitBox' }, signal: AbortSignal.timeout(40000) });
    if (!r.ok) throw new Error(`${config}/${category}: ${r.status}`);
    const j = await r.json(), got = (j.rows || []).map((x) => x.row);
    rows.push(...got);
    if (!got.length || rows.length >= (j.num_rows_total || 0)) break;
  }
  return rows;
}

/** Fetch the leaderboards now. → { ok, kinds: { code: n models, … }, at } ; what could not be fetched keeps its last numbers. */
export async function fetchWeb({ fetcher = fetch } = {}) {
  const kinds = {}, errors = [];
  for (const [kind, [config, category, col]] of Object.entries(SOURCES)) {
    try { const rows = await table(config, category, fetcher); if (rows.length < 5) throw new Error(`${config}/${category}: only ${rows.length} rows`); db.web[kind] = scores(rows, col); kinds[kind] = Object.keys(db.web[kind]).length; }
    catch (e) { errors.push(String(e.message || e)); }
  }
  db.webAt = Date.now(); if (Object.keys(kinds).length) db.webOk = db.webAt; db.webError = errors.join('; ').slice(0, 400) || null;
  persist();
  if (errors.length) console.error('model ratings from the web:', db.webError);
  return { ok: !errors.length, kinds, at: db.webAt, error: db.webError };
}
/** Once a week (called daily; it does nothing until the last fetch is a week old). */
export async function weekly(o) { if (Date.now() - (db.webAt || 0) < WEEK) return null; return fetchWeb(o); }

/** What the web says of a model: { code: 4.6, … } for the kinds it was found in. */
export function web(id) { const n = norm(id), out = {}; for (const k of Object.keys(SOURCES)) { const v = db.web[k]?.[n]; if (v != null) out[k] = v; } return out; }
/** What was measured here for a model: { speed, ms, tools, at } or null. */
export const measured = (id) => db.measured[id] || null;
/** The time a tool-use check took → a speed score (the check is two tool calls and a one-word answer). */
export const speedOf = (ms) => (ms < 8000 ? 5 : ms < 15000 ? 4 : ms < 30000 ? 3 : ms < 60000 ? 2 : 1);
export function setMeasured(id, { ms, tools }) { db.measured[id] = { speed: speedOf(ms), ms: Math.round(ms), tools, at: Date.now() }; persist(); return db.measured[id]; }
/** Models that are gone from their provider's list lose what was measured for them. */
export function forget(ids) { let n = 0; for (const id of ids) if (db.measured[id]) { delete db.measured[id]; n++; } if (n) persist(); return n; }
export const info = () => ({ webAt: db.webOk || 0, error: db.webError || null, models: Object.fromEntries(Object.entries(db.web).map(([k, v]) => [k, Object.keys(v).length])), measured: Object.keys(db.measured).length, source: 'lmarena.ai' });
export const _test = { reset: () => { db = { web: {}, measured: {} }; } };
