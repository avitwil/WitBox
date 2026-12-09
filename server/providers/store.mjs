// Connections to model providers: which accounts and local servers this WitBox may use, and what is known about their
// models. Kept in data/providers.json (written atomically under a lock file); API keys are sealed with the vault key
// and never leave this module except inside the request to the provider itself.
import fs from 'node:fs';
import { assertNotLinkLocal } from '../safefetch.mjs';
import path from 'node:path';
import { DATA, state, save, emit, uid } from '../store.mjs';
import { seal, open } from '../vault.mjs';
import * as P from '../persist.mjs';
import { CATALOG, provider as catalogOf, publicCatalog, readListed, knownCtx, knownPrice, priceClass, prettyName, sees, effortOf, isLocalUrl } from './registry.mjs';
import { ProviderError, classify, explain, noteSecret, mask } from '../engine/errors.mjs';
import { adapter } from '../engine/cli/index.mjs';
import { installed as cliInstalled, older } from '../engine/cli/common.mjs';
import * as ratings from '../model-ratings.mjs';
import { status as cliSandbox } from '../engine/cli/sandbox.mjs';

const FILE = path.join(DATA, 'providers.json'), LOCK = FILE + '.lock';
export const MIN_CTX = 64000; // below this a model cannot carry a bot's prompt, tools and a working conversation
const blank = () => ({ v: 1, connections: [], aliases: {}, aux: {}, fallback: [] });
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
export function validDb(j) {
  if (!isObj(j)) return 'the top level is not an object';
  if (j.connections != null && !Array.isArray(j.connections)) return 'connections is not a list';
  for (const k of ['aliases', 'aux']) if (j[k] != null && !isObj(j[k])) return k + ' is not an object';
  if (j.fallback != null && !Array.isArray(j.fallback)) return 'fallback is not a list';
  return true;
}
// One damaged connection is left out (with a notice), not the file: the rest keep working.
function cleanDb(j) {
  const d = { ...blank(), ...j }, dropped = [];
  d.connections = (d.connections || []).filter((c) => { const good = isObj(c) && typeof c.id === 'string' && /^[\w-]{1,40}$/.test(c.id) && typeof c.provider === 'string'; if (!good) dropped.push(isObj(c) ? String(c.label || c.id || '?').slice(0, 60) : '(not a connection)'); return good; });
  for (const c of d.connections) { if (typeof c.baseUrl !== 'string') c.baseUrl = ''; if (!Array.isArray(c.models)) c.models = []; c.models = c.models.filter((m) => isObj(m) && typeof m.id === 'string'); if (c.key != null && typeof c.key !== 'string') c.key = null; }
  d.aliases = Object.fromEntries(Object.entries(d.aliases || {}).filter(([, v]) => typeof v === 'string'));
  d.aux = Object.fromEntries(Object.entries(d.aux || {}).filter(([, v]) => typeof v === 'string'));
  d.fallback = (d.fallback || []).filter((x) => typeof x === 'string');
  if (dropped.length) {
    const copy = P.copyAside(FILE, 'before-repair');
    console.error(`[start-up] providers.json: ${dropped.length} damaged connection(s) were left out: ${dropped.join(', ')}${copy ? ' (the file as it was is kept as ' + copy + ')' : ''}`);
    P.addIssue({ id: 'providers-repaired', file: 'providers.json', kind: 'repaired', detail: dropped.length + ' connection(s): ' + dropped.join(', '), copy });
  }
  return d;
}
let db = blank();
{ const r = P.loadFile(FILE, { id: 'providers', validate: validDb }); if (r.value) db = cleanDb(r.value); }
P.guard(FILE);
if (db.connections.some((c) => c.key) && !fs.existsSync(path.join(DATA, 'vault.key')) && !P.issue('vault-key')) { console.error('[start-up] data/vault.key is missing but providers.json holds sealed API keys; no new key is made until the owner chooses'); P.addIssue({ id: 'vault-key', file: 'vault.key', kind: 'missing-key', frozen: true, error: 'the key file is missing' }); }

function persist() {
  const t0 = Date.now(); let fd = null;
  while (fd == null) {
    try { fd = fs.openSync(LOCK, 'wx', 0o600); } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let age = 0; try { age = Date.now() - fs.statSync(LOCK).mtimeMs; } catch {}
      if (age > 10000 || Date.now() - t0 > 3000) { try { fs.unlinkSync(LOCK); } catch {} } // a crashed writer's lock
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try { P.saveFile(FILE, JSON.stringify(db, null, 1), { id: 'providers' }); }
  finally { fs.closeSync(fd); try { fs.unlinkSync(LOCK); } catch {} }
}
const changed = () => { persist(); emit('providers'); };
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const en = () => state.settings.language === 'en';
const keyOf = (c) => { if (!c.key) return ''; try { const k = open(c.key); noteSecret(k); return k; } catch { return ''; } };
const trimUrl = (u) => String(u || '').trim().replace(/\/+$/, '');
const rootOf = (c) => trimUrl(c.baseUrl).replace(/\/v1$/, '');
const localKind = (c) => catalogOf(c.provider)?.quirks.local || (c.kind === 'local' ? (/:1234\b/.test(c.baseUrl) ? 'lmstudio' : 'ollama') : null);

// ---- reading
export const connections = () => db.connections;
export const connection = (id) => db.connections.find((c) => c.id === id) || null;
export const modelId = (c, m) => `p:${c.id}:${m.id || m}`;
/** A model id of any generation (p:<conn>:<model>, local:<id>, addon:<addon>:<model>) → { conn, model, id } or null. */
export function resolve(id) {
  id = db.aliases[id] || id;
  const m = /^p:([^:]+):(.+)$/.exec(id || ''); if (!m) return null;
  const conn = connection(m[1]); if (!conn) return null;
  return { conn, id, model: conn.models.find((x) => x.id === m[2]) || { id: m[2], name: prettyName(m[2]), ctx: knownCtx(m[2]), enabled: false, tier: 'unknown', price: null } };
}
export const isAlias = (id) => !!db.aliases[id];
const toolTier = (m) => (m.ctx && m.ctx < MIN_CTX ? 'chat' : m.tier || 'unknown');
// N19: why a model is "chat only" — never silent. ctx: its context window is below MIN_CTX (the bot's prompt and tools
// would not fit) · probe: the tool test showed it does not call tools.
export const tierWhy = (m) => (m.ctx && m.ctx < MIN_CTX ? 'ctx' : m.tier === 'chat' ? 'probe' : null);
const chatWhy = (m) => { const w = tierWhy(m); return w ? { why: w, ctx: m.ctx || null, min: MIN_CTX } : null; };
const whyFields = (m) => (tierWhy(m) ? { tierWhy: tierWhy(m) } : {});
const ctxOf = (m) => m.ctx || knownCtx(m.id) || 128000;
/** Everything the generic engine needs to call this model. The key is opened here and goes nowhere else. */
export function target(r) {
  if (r.conn.kind === 'subscription') { // the CLI engine: no key and no address — the vendor's program holds the sign-in
    const { conn: c, model: m } = r, ad = adapter(c.cli), tier = toolTier(m);
    return { engine: 'cli', target: { cli: c.cli, model: m.id, label: c.label, onNeedsLogin: () => { if (c.status === 'ok') { c.status = 'needs-login'; changed(); } } },
      caps: { connectors: false, thinking: !!ad?.caps.thinking, efforts: m.efforts?.length ? m.efforts : ['low', 'medium', 'high'], cache: true, images: m.images ?? !!ad?.caps.images, toolTier: tier === 'unknown' ? 'full' : tier, chatWhy: chatWhy(m), ctxWindow: ctxOf(m), usage: !!ad?.caps.usage, warm: !!ad?.caps.warm } };
  }
  const { conn: c, model: m } = r, p = catalogOf(c.provider) || catalogOf('custom'), local = c.kind === 'local' || isLocalUrl(c.baseUrl);
  const eff = effortOf(c.provider, c.apiMode, m.id), tier = toolTier(m);
  return {
    target: { apiMode: c.apiMode, baseUrl: c.baseUrl, apiKey: keyOf(c), model: m.id, provider: c.provider, quirks: p.quirks, label: c.label, price: m.price || null, local, ...(local ? { firstByteMs: 30 * 60000, idleMs: 10 * 60000 } : {}), ...(c.firstByteSec ? { firstByteMs: c.firstByteSec * 1000 } : {}) }, // a local server may load the model first; firstByteSec: the owner's own patience for this connection
    caps: { connectors: false, thinking: eff.efforts.length > 0, efforts: eff.efforts, cache: c.apiMode !== 'chat' || !local, images: m.images ?? sees(c.provider, m.id), toolTier: tier === 'unknown' ? 'full' : tier, chatWhy: chatWhy(m), ctxWindow: ctxOf(m) },
  };
}
const pubConn = (c) => ({ id: c.id, provider: c.provider, label: c.label, kind: c.kind, baseUrl: c.baseUrl, apiMode: c.apiMode, hasKey: !!c.key, status: c.status, error: c.error || null, addedAt: c.addedAt, checkedAt: c.checkedAt || 0, firstByteSec: c.firstByteSec || null, ...(c.kind === 'subscription' ? { cli: c.cli, account: c.account || null, sandboxed: cliSandbox().sandboxed } : {}),
  models: c.models.map((m) => ({ id: m.id, name: m.name, ctx: m.ctx || null, enabled: !!m.enabled, tier: toolTier(m), ...whyFields(m), probedAt: m.probedAt || 0, price: m.price || null })), auxModel: c.auxModel || '' });
// What is known right now about each subscription provider's program: { cli, app, installed, version, minVersion,
// tooOld, installHint: { command, url }, login: device | link | paste, experimental? }.
export async function subscriptions() {
  const out = {};
  for (const p of CATALOG) { if (!p.subscription?.cli) continue; const ad = adapter(p.subscription.cli); if (!ad) continue; const w = await cliInstalled(ad).catch(() => null);
    out[p.id] = { ...p.subscription, installed: !!w, version: w?.version || null, minVersion: ad.minVersion, tooOld: !!(w?.version && older(w.version, ad.minVersion)), installHint: ad.install, login: ad.id === 'agy' ? 'paste' : ad.id === 'grok' ? 'link' : 'device' }; }
  return out;
}
export const publicState = (claude, subs = {}) => ({ catalog: publicCatalog().map((p) => (subs[p.id] ? { ...p, subscription: subs[p.id] } : p)), connections: db.connections.map(pubConn), claude, aux: auxView(), fallback: db.fallback.filter((id) => known(id)) });
/** The enabled models of every connection, as rows of the flat model list of GET /api/state. */
// The quota of every signed-in subscription, as its vendor's own program reports it (the adapter's quota()): asked at
// most once in five minutes per connection (each question starts that program), all of them side by side. A
// connection that is not signed in is left out; one that is signed in but did not answer says so.
const quotaCache = new Map(); // connection id -> { t, v }
export async function quotas(force = false, only = null) { // only: that connection alone is asked afresh
  const subs = db.connections.filter((c) => c.kind === 'subscription' && c.status === 'ok' && typeof adapter(c.cli)?.quota === 'function');
  for (const id of quotaCache.keys()) if (!subs.some((c) => c.id === id)) quotaCache.delete(id);
  return Promise.all(subs.map(async (c) => {
    const hit = quotaCache.get(c.id); if (hit && !(force && (!only || only === c.id)) && Date.now() - hit.t < (hit.v.error ? 60000 : 5 * 60000)) return hit.v; // a failure is asked again sooner
    const ad = adapter(c.cli), base = { id: c.id, label: c.label, provider: c.provider, vendor: ad.vendor, app: ad.name };
    let v;
    try {
      const q = await Promise.race([ad.quota(), new Promise((_, no) => setTimeout(() => no(new Error('no answer in time')), 45000).unref?.())]);
      const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? Math.max(0, Math.min(100, x)) : 0);
      const groups = [...new Set((q.windows || []).map((w) => String(w.group || '')))]; // each group's windows together, the shortest first
      v = { ...base, plan: String(q.plan || '').slice(0, 40), windows: (q.windows || []).slice(0, 12).sort((x, y) => groups.indexOf(String(x.group || '')) - groups.indexOf(String(y.group || '')) || (Number(x.minutes) || 1e9) - (Number(y.minutes) || 1e9)).map((w) => ({ group: String(w.group || '').slice(0, 60), minutes: Number(w.minutes) || 0, period: String(w.period || '').slice(0, 20), used: num(w.used), resetsAt: Number(w.resetsAt) || null })), ...(q.extraCents ? { extraCents: Number(q.extraCents) || 0 } : {}), fetched: Date.now() };
    } catch (e) { v = { ...base, error: mask(String(e.message || e)).slice(0, 200), fetched: Date.now() }; }
    quotaCache.set(c.id, { t: Date.now(), v });
    return v;
  }));
}
export const publicModels = () => db.connections.flatMap((c) => c.models.filter((m) => m.enabled).map((m) => ({ id: modelId(c, m), name: m.name, ...(m.desc ? { desc: m.desc } : {}), tier: priceClass(m.price, c.kind === 'local' || isLocalUrl(c.baseUrl)), provider: c.label, engine: c.kind === 'subscription' ? 'cli' : 'generic', toolTier: toolTier(m), ...whyFields(m), ctx: m.ctx || null, connectors: false, ...(c.kind === 'subscription' ? subNote(c) : { note: c.label, noteEn: c.label }) })));
// a model that runs through a vendor's program says so, with what it lacks, wherever models are listed
const subNote = (c) => { const ad = adapter(c.cli), nu = ad?.caps.usage ? '' : ' · בלי ספירת טוקנים', nuE = ad?.caps.usage ? '' : ' · no token counts'; return { note: `${c.label} · דרך ${ad?.name || c.cli} · במנוי, בלי מחיר לשימוש · בלי קונקטורים של Claude${nu}`, noteEn: `${c.label} · through ${ad?.name || c.cli} · on the subscription, no per-use price · no Claude connectors${nuE}`, limits: { cost: false, usage: !!ad?.caps.usage, connectors: false, webSearch: false } }; };

// ---- asking a provider what it has
async function getJson(url, headers, ms = 12000) {
  let r;
  try { r = await fetch(url, { headers, signal: AbortSignal.timeout(ms) }); } catch (e) { throw new ProviderError('could not reach ' + new URL(url).host + ': ' + (e.name === 'TimeoutError' ? 'no answer' : e.cause?.code || e.message), { kind: 'timeout' }); }
  if (!r.ok) { let m = ''; try { const j = await r.json(); m = j.error?.message || j.message || ''; } catch {} throw new ProviderError(`HTTP ${r.status}${m ? ': ' + m : ''}`, { status: r.status }); }
  return r.json();
}
async function ollamaCtx(root, name) {
  try {
    const r = await fetch(root + '/api/show', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: name }), signal: AbortSignal.timeout(5000) }); if (!r.ok) return {};
    const j = await r.json(), set = Number((/^num_ctx\s+(\d+)/m.exec(j.parameters || '') || [])[1]) || 0;
    const max = Number(Object.entries(j.model_info || {}).find(([k]) => k.endsWith('.context_length'))?.[1]) || 0;
    return { ctx: set || null, max, images: (j.capabilities || []).includes('vision'), tools: (j.capabilities || []).includes('tools') };
  } catch { return {}; }
}
/** The provider's model list: [{ id, name, ctx, price, chat, images? }]. Throws a ProviderError when it cannot be had. */
export async function listModels(c, key = keyOf(c)) {
  const base = trimUrl(c.baseUrl), root = rootOf(c), kind = localKind(c);
  if (kind === 'ollama') {
    let tags = null; try { tags = await getJson(root + '/api/tags', {}, 4000); } catch (e) { if (c.provider === 'ollama') throw e; }
    if (tags?.models) {
      // What the server will really give a request is the size it loaded the model with: known while the model is
      // loaded, or when its Modelfile sets num_ctx. The model's own maximum says nothing about it, so it is not used;
      // a probe loads the model and reads the real size.
      let ps = []; try { ps = (await getJson(root + '/api/ps', {}, 3000)).models || []; } catch {}
      return Promise.all(tags.models.slice(0, 60).map(async (m) => { const s = await ollamaCtx(root, m.name), run = ps.find((x) => x.name === m.name)?.context_length; return { id: m.name, name: m.name, ctx: run || s.ctx || null, price: null, chat: !/embed/i.test(m.name), ...(s.images != null ? { images: s.images } : {}) }; }));
    }
  }
  if (kind === 'lmstudio') {
    try { const j = await getJson(root + '/api/v0/models', {}, 4000); if (Array.isArray(j.data)) return j.data.map((m) => ({ id: m.id, name: m.id, ctx: Number(m.loaded_context_length) || Number(m.max_context_length) || null, price: null, chat: !/embed/i.test(m.type || m.id), images: m.type === 'vlm' || undefined })); } catch (e) { if (classify(e) === 'timeout') throw e; }
  }
  const anth = c.apiMode === 'anthropic', bearer = key ? { authorization: 'Bearer ' + key } : {};
  const headers = anth ? { 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key } : {}), ...(/anthropic\.com$/.test(new URL(base).hostname) ? {} : bearer) } : { ...bearer, ...catalogOf(c.provider)?.quirks.headers };
  const j = await getJson(anth ? root + '/v1/models?limit=1000' : base + '/models', headers);
  const rows = j.data || j.models || (Array.isArray(j) ? j : []);
  const seen = new Set(); // odd lists happen: holes, the same id twice, ids that are not text
  return (Array.isArray(rows) ? rows : []).map(readListed).filter((m) => m && typeof m.id === 'string' && m.id && m.id.length <= 200 && !seen.has(m.id) && seen.add(m.id));
}
// Merge a fresh listing into what is stored: the user's choices (enabled, a context size they set) and probe results stay.
function mergeModels(c, listed) {
  const p = catalogOf(c.provider), old = new Map(c.models.map((m) => [m.id, m])), first = !c.models.length;
  const chatModels = listed.filter((m) => m.chat !== false);
  const curated = new Set(p?.models || []), anyCurated = chatModels.some((m) => curated.has(m.id));
  c.models = chatModels.map((m, i) => {
    const o = old.get(m.id);
    const ctx = o?.ctxSet ? o.ctx : m.ctx || o?.ctx || (localKind(c) ? null : knownCtx(m.id)); // a local server's window is what it was started with, not what the model could take
    return { id: m.id, name: o?.name || m.name || prettyName(m.id), ctx: ctx || null, ...(o?.ctxSet ? { ctxSet: true } : {}), enabled: o ? !!o.enabled : first ? (anyCurated ? curated.has(m.id) : c.kind !== 'apikey' ? chatModels.length <= 20 || i < 6 : i < 4) : false,
      tier: o?.tier || 'unknown', probedAt: o?.probedAt || 0, price: m.price || o?.price || knownPrice(c.provider, m.id), ...(m.images != null ? { images: m.images } : o?.images != null ? { images: o.images } : {}) };
  });
  const names = new Map(); for (const m of c.models) names.set(m.name, (names.get(m.name) || 0) + 1);
  for (const m of c.models) if (names.get(m.name) > 1) m.name = m.id; // two models never carry the same display name
  if (!c.auxModel || !c.models.some((m) => m.id === c.auxModel)) c.auxModel = c.models.find((m) => m.id === p?.auxModel)?.id || '';
}
const curatedRows = (c) => (catalogOf(c.provider)?.models || []).map((id) => ({ id, name: prettyName(id), ctx: knownCtx(id), price: null, chat: true }));
async function check(c, key, { strict }) {
  try { mergeModels(c, await listModels(c, key)); c.status = 'ok'; c.error = null; }
  catch (e) {
    const kind = classify(e);
    // a provider without a model list is still usable: fall back to the models we know it has
    if (kind === 'model_not_found') { if (!c.models.length) mergeModels(c, curatedRows(c)); c.status = 'unchecked'; c.error = null; }
    else { if (strict) throw fail(explain(e, en(), c.label)); c.status = 'error'; c.error = explain(e, en()); }
  }
  c.checkedAt = Date.now();
  enrich(c);
}
// Context sizes and prices nobody told us, from the public models.dev catalogue. Never waited for.
let devCache = { t: 0, v: null };
async function enrich(c) {
  if (c.kind !== 'apikey' || !c.models.some((m) => !m.ctx || !m.price)) return;
  try {
    const f = path.join(DATA, 'models-dev.json');
    if (!devCache.v) { try { const st = fs.statSync(f); if (Date.now() - st.mtimeMs < 7 * 864e5) devCache = { t: st.mtimeMs, v: JSON.parse(fs.readFileSync(f, 'utf8')) }; } catch {} }
    if (!devCache.v) { const r = await fetch('https://models.dev/api.json', { signal: AbortSignal.timeout(6000) }); if (!r.ok) return; devCache = { t: Date.now(), v: await r.json() }; fs.writeFileSync(f, JSON.stringify(devCache.v)); }
    const src = devCache.v[{ google: 'google', moonshot: 'moonshotai', zai: 'zai', together: 'togetherai', fireworks: 'fireworks-ai', alibaba: 'alibaba' }[c.provider] || c.provider]?.models || {}; let n = 0;
    for (const m of c.models) { const d = src[m.id]; if (!d) continue; if (!m.ctx && d.limit?.context) { m.ctx = d.limit.context; n++; } if (!m.price && d.cost?.input != null) { m.price = { in: d.cost.input, out: d.cost.output, ...(d.cost.cache_read != null ? { cacheRead: d.cost.cache_read } : {}), ...(d.cost.cache_write != null ? { cacheWrite: d.cost.cache_write } : {}) }; n++; } }
    if (n && connection(c.id)) changed();
  } catch {}
}

// ---- changing
export async function create(b = {}) {
  const p = catalogOf(String(b.provider || '')); if (!p) throw fail(en() ? 'Unknown provider.' : 'ספק לא מוכר.');
  if (p.subscription) return createSub(p, b);
  const kind = p.kinds.includes(b.kind) ? b.kind : p.kinds[0], baseUrl = trimUrl(b.baseUrl || p.baseUrl), key = String(b.apiKey || '').trim();
  if (!baseUrl) throw fail(en() ? 'An address (base URL) is required.' : 'חסרה כתובת (base URL).');
  try { if (!/^https?:$/.test(new URL(baseUrl).protocol)) throw 0; } catch { throw fail(en() ? 'The address is not a valid http(s) URL.' : 'הכתובת אינה כתובת http(s) תקינה.'); }
  try { await assertNotLinkLocal(baseUrl); } catch { throw fail(en() ? 'The address is not one a model provider can have.' : 'הכתובת אינה כתובת של ספק מודלים.'); }
  if (kind === 'apikey' && !key) throw fail(en() ? 'An API key is required.' : 'חסר מפתח API.');
  const apiMode = ['chat', 'responses', 'anthropic'].includes(b.apiMode) ? b.apiMode : p.apiMode;
  const c = { id: uid(6).replace(/[^a-zA-Z0-9]/g, 'x'), provider: p.id, label: String(b.label || '').trim().slice(0, 60) || (p.id === 'custom' ? new URL(baseUrl).host : p.name), kind, baseUrl, apiMode, key: key ? seal(key) : null, status: 'unchecked', error: null, addedAt: Date.now(), checkedAt: 0, models: [], auxModel: '' };
  await check(c, key, { strict: true });
  db.connections.push(c); changed();
  return pubConn(c);
}
export async function patch(id, b = {}) {
  const c = connection(id); if (!c) throw fail('no such connection', 404);
  if (typeof b.label === 'string' && b.label.trim()) c.label = b.label.trim().slice(0, 60);
  let recheck = false;
  const sub = c.kind === 'subscription';
  if (!sub && typeof b.apiKey === 'string' && b.apiKey.trim()) { c.key = seal(b.apiKey.trim()); recheck = true; }
  if (!sub && typeof b.baseUrl === 'string' && trimUrl(b.baseUrl) && trimUrl(b.baseUrl) !== c.baseUrl) {
    try { if (!/^https?:$/.test(new URL(trimUrl(b.baseUrl)).protocol)) throw 0; } catch { throw fail(en() ? 'The address is not a valid http(s) URL.' : 'הכתובת אינה כתובת http(s) תקינה.'); }
    try { await assertNotLinkLocal(trimUrl(b.baseUrl)); } catch { throw fail(en() ? 'The address is not one a model provider can have.' : 'הכתובת אינה כתובת של ספק מודלים.'); }
    // a changed address is checked like a new connection, on a copy: when the server there does not answer as a model
    // provider the change is refused and the connection keeps working as it was (F17)
    const trial = { ...c, baseUrl: trimUrl(b.baseUrl), models: c.models.map((m) => ({ ...m })) };
    await check(trial, keyOf(c), { strict: true });
    if (trial.status !== 'ok') throw fail(en() ? 'No model list was found at that address. Check that it is the API base URL (it usually ends with /v1).' : 'לא נמצאה רשימת מודלים בכתובת הזאת. בודקים שזו כתובת הבסיס של ה-API (בדרך כלל מסתיימת ב-/v1).');
    Object.assign(c, { baseUrl: trial.baseUrl, models: trial.models, status: trial.status, error: null, checkedAt: trial.checkedAt, auxModel: trial.auxModel });
  }
  if ('firstByteSec' in b) { const n = Number(b.firstByteSec); if (b.firstByteSec == null || b.firstByteSec === '') delete c.firstByteSec; else if (Number.isFinite(n) && n >= 5 && n <= 3600) c.firstByteSec = Math.round(n); else throw fail(en() ? 'firstByteSec must be a number of seconds, 5 to 3600.' : 'firstByteSec חייב להיות מספר שניות, 5 עד 3600.'); }
  if (typeof b.auxModel === 'string') c.auxModel = c.models.some((m) => m.id === b.auxModel) ? b.auxModel : '';
  for (const [mid, v] of Object.entries(b.models && typeof b.models === 'object' ? b.models : {})) {
    let m = c.models.find((x) => x.id === mid); if (!v) continue;
    // a model the listing does not show (or a provider with no listing) can be added by naming it
    if (!m && v.enabled && /^[\w.:\/@+-]{1,120}$/.test(mid)) { m = { id: mid, name: prettyName(mid), ctx: knownCtx(mid), enabled: true, tier: 'unknown', probedAt: 0, price: knownPrice(c.provider, mid) }; c.models.push(m); }
    if (!m) continue;
    if ('enabled' in v) m.enabled = !!v.enabled;
    if ('ctx' in v) { const n = Math.floor(Number(v.ctx)); if (n >= 1000 && n <= 4e6) { m.ctx = n; m.ctxSet = true; } else if (v.ctx == null) { delete m.ctxSet; m.ctx = knownCtx(m.id); } }
  }
  if (recheck) await check(c, keyOf(c), { strict: false });
  changed();
  return pubConn(c);
}
export function remove(id) {
  const c = connection(id); if (!c) throw fail('no such connection', 404);
  const mine = (mid) => resolve(mid)?.conn.id === id, usedBy = [], moved = [];
  // A bot that ran on this connection never lands on another kind of model by itself — least of all on the Claude
  // subscription, with other billing and the connectors of the Claude account. It moves to the first enabled model of
  // another connection OF THE SAME KIND (API key, local, subscription…) that can run a bot; when there is none it is left without a model, and says so on its next turn.
  const next = db.connections.filter((x) => x.id !== id && x.kind === c.kind && x.status !== 'error').flatMap((x) => x.models.filter((m) => m.enabled && toolTier(m) !== 'chat' && ctxOf(m) >= MIN_CTX).map((m) => ({ id: modelId(x, m), name: m.name, kind: x.kind })))[0] || null; // same kind only: the same way of paying
  for (const b of state.bots) {
    let hit = false; const was = b.model, e = { id: b.id, name: b.name, action: 'kept', model: b.model || null, modelName: null, fallbackCleared: false };
    if (mine(b.model)) { hit = true; if (next) { b.model = next.id; delete b.noModel; Object.assign(e, { action: 'moved', model: next.id, modelName: next.name }); } else { b.model = ''; b.noModel = { at: Date.now(), was, connection: c.label }; Object.assign(e, { action: 'none', model: null }); } }
    if (mine(b.fallbackModel)) { delete b.fallbackModel; hit = true; e.fallbackCleared = true; }
    if (hit) { b.sessionId = null; usedBy.push(b.id); moved.push(e); }
  }
  for (const r of state.routines) if (mine(r.model)) r.model = null;
  state.settings.autoModels = (state.settings.autoModels || []).filter((x) => !mine(x));
  if (mine(state.settings.builderModel)) delete state.settings.builderModel;
  for (const k of Object.keys(db.aux)) if (mine(db.aux[k])) delete db.aux[k];
  db.fallback = db.fallback.filter((x) => !mine(x));
  for (const [k, v] of Object.entries(db.aliases)) if (v.startsWith(`p:${id}:`)) delete db.aliases[k];
  if (c.kind === 'subscription') { logins.get(id)?.handle?.cancel(); logins.delete(id); Promise.resolve().then(() => adapter(c.cli)?.logout()).catch(() => {}); } // the sign-in goes with the connection
  db.connections = db.connections.filter((x) => x.id !== id);
  save(); changed(); if (usedBy.length) emit('bots');
  return { ok: true, usedBy, bots: moved }; // bots: [{ id, name, action: moved | none | kept, model, modelName, fallbackCleared }] — what was done to each bot that used it
}
export async function refresh(id) { const c = connection(id); if (!c) throw fail('no such connection', 404); if (c.kind === 'subscription') { await syncSub(c); changed(); return pubConn(c); } await check(c, keyOf(c), { strict: false }); changed(); return pubConn(c); }

// Once a day every connection's model list is asked for again, so a model the provider added or took away shows in
// the interface by itself (the owner's choices of which models are on stay). A model that is gone loses what was
// measured for it and the owner's numbers for it; a model that is new and switched on is measured once (its speed,
// and whether it can use the tools). Once a week the public leaderboards are fetched (model-ratings.mjs). Not on a demo instance.
let daily = null, measuring = false;
const idsOf = () => db.connections.flatMap((c) => c.models.map((m) => modelId(c, m)));
export async function refreshAll() {
  const before = new Set(idsOf());
  for (const c of [...db.connections]) {
    if (c.status === 'needs-login') continue;
    try { await refresh(c.id); } catch (e) { console.error(`models of ${c.label}: ${e.message}`); }
  }
  const now = new Set(idsOf()), gone = [...before].filter((id) => !now.has(id)), fresh = [...now].filter((id) => !before.has(id));
  if (gone.length) { ratings.forget(gone); let n = 0; for (const id of gone) if (state.settings.modelSkills?.[id]) { delete state.settings.modelSkills[id]; n++; } if (n) save(); console.log('models that are gone from their provider:', gone.join(', ')); }
  if (fresh.length) console.log('new models:', fresh.join(', '));
  try { await ratings.weekly(); } catch (e) { console.error('model ratings:', e.message); }
  await measureNew();
}
/** Measure, one after another, the switched-on models that were never measured. */
export async function measureNew() {
  if (measuring) return; measuring = true;
  try {
    for (const c of [...db.connections]) {
      if (c.status !== 'ok') continue;
      for (const m of [...c.models]) {
        if (!m.enabled || ratings.measured(modelId(c, m)) || (m.ctx && m.ctx < MIN_CTX)) continue;
        try { await probe(c.id, m.id); } catch (e) { console.error(`measuring ${c.label} ${m.id}: ${e.message}`); ratings.setMeasured(modelId(c, m), { ms: 60000, tools: 'unknown' }); }   // noted, so it is not tried again every day
      }
    }
  } finally { measuring = false; }
}
export function startDaily() {
  if (daily) return;
  setTimeout(() => refreshAll().catch(() => {}), 10 * 60000).unref?.();
  daily = setInterval(() => refreshAll().catch(() => {}), 24 * 3600e3); daily.unref?.();
}

/** Local model servers that answer on this machine right now (nothing is saved). */
export async function detectLocal() {
  const cands = [['ollama', 'http://127.0.0.1:11434'], ['lmstudio', 'http://127.0.0.1:1234']];
  const oh = String(process.env.OLLAMA_HOST || '').trim(); if (oh) { const u = /^https?:\/\//.test(oh) ? oh : 'http://' + (oh.includes(':') ? oh : oh + ':11434'); if (isLocalUrl(u)) cands.unshift(['ollama', trimUrl(u).replace(/\/\/0\.0\.0\.0/, '//127.0.0.1')]); }
  const found = [];
  await Promise.all([...new Map(cands.map((x) => [x[1], x])).values()].map(async ([prov, root]) => {
    try { const models = (await listModels({ provider: prov, kind: 'local', baseUrl: root + '/v1', apiMode: 'chat', models: [] }, '')).filter((m) => m.chat !== false).map((m) => ({ id: m.id, name: m.name, ctx: m.ctx || null })); found.push({ provider: prov, baseUrl: root + '/v1', models }); } catch {}
  }));
  return { found: found.sort((a, b) => a.provider.localeCompare(b.provider)) };
}

// ---- capability probe: a scripted round trip through two tools decides how much of a bot this model can carry
export async function probe(id, model) {
  const r = resolve(`p:${id}:${model}`); if (!r) throw fail('no such connection', 404);
  const m = r.conn.models.find((x) => x.id === model); if (!m) throw fail(en() ? 'This model is not on the connection.' : 'המודל לא נמצא בחיבור.');
  const { run } = await import(r.conn.kind === 'subscription' ? '../engine/acp.mjs' : '../engine/generic.mjs'), { z } = await import('zod');
  const calls = [], t0 = Date.now(), tg = target(r), abort = new AbortController(), timer = setTimeout(() => abort.abort(), tg.target.local ? 15 * 60000 : 90000);
  const tools = [
    { name: 'add', description: 'Add two numbers and return the sum.', shape: { a: z.number(), b: z.number() }, handler: async (a) => { calls.push({ tool: 'add', args: a }); return { content: [{ type: 'text', text: String(a.a + a.b) }] }; } },
    { name: 'report', description: 'Report a result.', shape: { text: z.string() }, handler: async (a) => { calls.push({ tool: 'report', args: a }); return { content: [{ type: 'text', text: 'received' }] }; } },
  ];
  let res = null, error = null;
  try {
    for await (const e of run({ ...tg, target: { ...tg.target, noRetry: true }, caps: { ...tg.caps, ctxWindow: Math.max(tg.caps.ctxWindow, 8000) }, system: 'You are being checked for tool use. Follow the steps exactly, calling one tool at a time.', tools, toolServer: 'probe', builtins: [], maxTurns: 5, persist: false, effort: 'low', abort,
      prompt: 'Step 1: call the tool mcp__probe__add with a=17 and b=25. Step 2: call the tool mcp__probe__report with text set to the number that step 1 returned. Step 3: answer with the single word DONE.' })) if (e.type === 'result') res = e;
  } catch (e) { error = e; } finally { clearTimeout(timer); }
  if (error && !calls.length) throw fail(explain(abort.signal.aborted ? new ProviderError('the model did not finish in time', { kind: 'timeout' }) : error, en(), r.conn.label));
  const addOk = calls.some((c) => c.tool === 'add' && c.args.a === 17 && c.args.b === 25), reportOk = calls.some((c) => c.tool === 'report' && /\b42\b/.test(c.args.text));
  const tools2 = addOk && reportOk ? 'full' : calls.length ? 'limited' : 'chat';
  if (!m.ctxSet && localKind(r.conn) === 'ollama') { const s = await ollamaCtx(rootOf(r.conn), m.id); let ps = []; try { ps = (await getJson(rootOf(r.conn) + '/api/ps', {}, 3000)).models || []; } catch {} m.ctx = ps.find((x) => x.name === m.id)?.context_length || s.ctx || m.ctx; }
  const ctx = m.ctx || knownCtx(m.id) || null, small = !!ctx && ctx < MIN_CTX;
  m.tier = tools2; m.probedAt = Date.now(); changed();
  if (!error) ratings.setMeasured(`p:${id}:${model}`, { ms: Date.now() - t0, tools: tools2 });   // how quick it is, measured once (model-ratings.mjs)
  // N19: "chat only" always comes with its reason, for the connection screen to show
  const reason = small ? (en() ? `Chat only: its context window (${ctx} tokens) is below the ${MIN_CTX} a bot needs for its tools.` : `שיחה בלבד: חלון ההקשר שלו (${ctx} טוקנים) קטן מ-${MIN_CTX} שבוט צריך בשביל הכלים.`)
    : tools2 === 'chat' ? (en() ? 'Chat only: in the test the model did not call the tools.' : 'שיחה בלבד: בבדיקה המודל לא הפעיל את הכלים.') : null;
  return { tier: small ? 'chat' : tools2, ctx, ...(reason ? { tierWhy: small ? 'ctx' : 'probe', reason } : {}), details: { tools: tools2, calls, answer: String(res?.text || '').slice(0, 200), ms: Date.now() - t0, usage: res?.usage || null, images: tg.caps.images, efforts: tg.caps.efforts, ...(reason ? { reason } : {}), ...(error ? { error: explain(error, en()) } : {}) } };
}

// ---- subscription connections: the vendor's own program is signed in by the owner; here only its state is kept
const logins = new Map(); // connection id → { state, url, code, needsCode, expiresAt, error, handle }
const subWords = (ad, k) => ({
  missing: en() ? `${ad.name} is not installed on this server yet.` : `${ad.name} עדיין לא מותקן בשרת הזה.`,
  old: en() ? `${ad.name} on this server is too old; version ${ad.minVersion} or newer is needed.` : `הגרסה של ${ad.name} בשרת ישנה מדי; נדרשת ${ad.minVersion} ומעלה.`,
}[k]);
// Ask the program whether it is signed in and what models it offers; the owner's choices (enabled models) stay.
async function syncSub(c) {
  // the owner asked that no agent run outside the box, and this server has no box: said as it is, not as "not installed"
  const box = cliSandbox(); if (box.mode === 'require' && !box.sandboxed) { c.checkedAt = Date.now(); c.status = 'error'; c.error = (en() ? 'CLI_SANDBOX=require is set, and the sandbox is not available on this server: ' : 'הוגדר CLI_SANDBOX=require, וארגז החול לא זמין בשרת הזה: ') + box.reason; return; }
  const ad = adapter(c.cli);
  // the program WitBox keeps itself (Codex) is brought up to date first: its model list is only as new as the program
  let renewed = false;
  if (ad?.selfUpdate) try { renewed = !!(await ad.selfUpdate())?.updated; } catch (e) { console.error(`${ad.name}: could not be updated: ${e.message}`); }
  const w = ad && await cliInstalled(ad).catch(() => null);
  c.checkedAt = Date.now();
  if (!w) { c.status = 'error'; c.error = subWords(ad || { name: c.cli }, 'missing'); return; }
  if (w.version && older(w.version, ad.minVersion)) { c.status = 'error'; c.error = subWords(ad, 'old'); return; }
  let st; try { st = await ad.status(); } catch (e) { c.status = 'error'; c.error = explain(e, en()); return; }
  if (!st.signedIn) { c.status = 'needs-login'; c.error = null; c.account = null; return; }
  c.account = { email: st.email || '', plan: st.plan || '' };
  let rows = null; try { rows = await ad.listModels(); } catch {}
  if (!rows?.length) rows = ad.curated;
  const old = new Map(c.models.map((m) => [m.id, m])), first = !c.models.length, anyDefault = rows.some((m) => m.isDefault);
  c.models = rows.slice(0, 40).map((m, i) => { const o = old.get(m.id); return { id: m.id, name: o?.name || m.name || prettyName(m.id), ...(m.desc || o?.desc ? { desc: m.desc || o.desc } : {}), ctx: o?.ctxSet ? o.ctx : knownCtx(m.id) || 200000, ...(o?.ctxSet ? { ctxSet: true } : {}), enabled: o ? !!o.enabled : first ? (anyDefault ? !!m.isDefault : i < 2) : false, tier: o?.tier || 'unknown', probedAt: o?.probedAt || 0, price: null, ...(m.efforts?.length ? { efforts: m.efforts } : {}), ...(m.images != null ? { images: m.images } : {}) }; });
  if (!c.models.some((m) => m.enabled) && c.models[0]) c.models[0].enabled = true;
  // a new build of the program: a model that could not use the tools with the old one is looked at afresh
  if (renewed) for (const m of c.models) if (m.tier === 'chat' && !(m.ctx && m.ctx < MIN_CTX)) { m.tier = 'unknown'; m.probedAt = 0; }
  c.status = 'ok'; c.error = null;
}
async function createSub(p, b) {
  const ad = adapter(p.subscription.cli); if (!ad) throw fail('unknown agent');
  if (p.subscription.experimental && b.acceptRisk !== true) throw fail(en() ? `${p.name} is experimental: Google has suspended accounts over third-party use of the Antigravity sign-in. To connect it anyway, confirm that you accept this risk (acceptRisk). The safe route is a Google Gemini API key.` : `${p.name} הוא ניסיוני: Google השעתה חשבונות בגלל שימוש של תוכנות אחרות בהתחברות של Antigravity. כדי לחבר בכל זאת צריך לאשר שמקבלים את הסיכון (acceptRisk). הדרך הבטוחה היא מפתח API של Google Gemini.`);
  if (db.connections.some((c) => c.kind === 'subscription' && c.cli === ad.id)) throw fail(en() ? `${p.name} is already connected. One account per server.` : `${p.name} כבר מחובר. חשבון אחד לשרת.`);
  if (ad.selfUpdate) try { await ad.selfUpdate(); } catch (e) { console.error(`${ad.name}: could not be installed: ${e.message}`); }   // WitBox brings the program itself where it can
  const w = await cliInstalled(ad).catch(() => null);
  if (!w) throw fail(subWords(ad, 'missing')); if (w.version && older(w.version, ad.minVersion)) throw fail(subWords(ad, 'old'));
  const c = { id: uid(6).replace(/[^a-zA-Z0-9]/g, 'x'), provider: p.id, label: String(b.label || '').trim().slice(0, 60) || p.name.replace(/\s*\(.*\)$/, ''), kind: 'subscription', cli: ad.id, baseUrl: '', apiMode: 'cli', key: null, status: 'needs-login', error: null, addedAt: Date.now(), checkedAt: 0, models: [], auxModel: '', account: null, ...(p.subscription.experimental ? { riskAcceptedAt: Date.now() } : {}) };
  await syncSub(c); // an agent home that is already signed in (a connection removed and added again) is taken as it is
  if (c.status === 'error') throw fail(c.error);
  db.connections.push(c); changed();
  return pubConn(c);
}
const subConn = (id) => { const c = connection(id); if (!c) throw fail('no such connection', 404); if (c.kind !== 'subscription') throw fail(en() ? 'This connection is not a subscription.' : 'החיבור הזה אינו מנוי.'); return c; };
const pubLogin = (l) => (l ? { state: l.state, error: l.error || null, url: l.url, code: l.code || null, needsCode: !!l.needsCode, expiresAt: l.expiresAt } : { state: 'idle', error: null });
/** Start the program's own sign-in in its home and hand back the link (and code) it printed. It keeps waiting in the background. */
export async function login(id) {
  const c = subConn(id), ad = adapter(c.cli), prev = logins.get(id);
  if (prev?.state === 'waiting' && Date.now() < prev.expiresAt) return pubLogin(prev);
  prev?.handle?.cancel();
  let h; try { h = await ad.login(); } catch (e) { throw fail((en() ? 'The sign-in could not be started: ' : 'לא הצלחנו להתחיל את ההתחברות: ') + (e instanceof ProviderError ? explain(e, en()) : String(e.message || e).slice(0, 300))); }
  const l = { state: 'waiting', url: h.url, code: h.code || null, needsCode: !!h.needsCode, expiresAt: h.expiresAt, error: null, handle: h };
  logins.set(id, l);
  const timer = setTimeout(() => { if (l.state === 'waiting') { l.state = 'expired'; h.cancel(); } }, Math.max(1000, h.expiresAt - Date.now())); timer.unref?.();
  h.done.then(async (r) => {
    clearTimeout(timer); if (l.state !== 'waiting') return;
    if (!r.ok) { l.state = Date.now() >= l.expiresAt ? 'expired' : 'failed'; l.error = String(r.error || '').slice(0, 300) || null; return; }
    if (connection(id)) { await syncSub(c); changed(); }
    if (c.status === 'ok') l.state = 'done'; else { l.state = 'failed'; l.error = c.error || (en() ? 'The sign-in finished, but the program still reports that nobody is signed in.' : 'ההתחברות הסתיימה, אבל התוכנה עדיין מדווחת שאף אחד לא מחובר.'); }
  }).catch((e) => { l.state = 'failed'; l.error = String(e.message || e).slice(0, 300); });
  return pubLogin(l);
}
export const loginState = (id) => { subConn(id); return pubLogin(logins.get(id)); };
/** For a sign-in that ends with a code shown in the browser (Antigravity): hand that code to the waiting program. */
export function loginCode(id, code) { subConn(id); const l = logins.get(id); if (l?.state !== 'waiting' || !l.needsCode) throw fail(en() ? 'No sign-in is waiting for a code.' : 'אין התחברות שמחכה לקוד.'); const s = String(code || '').trim(); if (!s || s.length > 4000) throw fail(en() ? 'The code is missing.' : 'חסר קוד.'); l.handle.submit(s); return pubLogin(l); }
export async function logout(id) {
  const c = subConn(id); logins.get(id)?.handle?.cancel(); logins.delete(id);
  try { await adapter(c.cli).logout(); } catch (e) { throw fail((en() ? 'Signing out failed: ' : 'ההתנתקות נכשלה: ') + String(e.message || e).slice(0, 200)); }
  await syncSub(c); if (c.status === 'ok') { c.status = 'needs-login'; c.account = null; } changed();
  return pubConn(c);
}

// ---- auxiliary roles and the fallback chain
export const AUX_ROLES = ['classify', 'memory', 'draft', 'learn', 'routine'];
const known = (id) => typeof id === 'string' && (/^claude-/.test(id) || !!resolve(id)?.model.enabled);
export const auxChoice = (role) => (known(db.aux[role]) ? db.aux[role] : null);
let auxDefault = () => null; // set by engine/aux.mjs: what a role runs on when the owner did not choose
export const setAuxDefault = (f) => { auxDefault = f; };
const auxView = () => Object.fromEntries(AUX_ROLES.map((r) => [r, auxChoice(r) || auxDefault(r)]));
export function setAux(b = {}) { for (const r of AUX_ROLES) if (r in b) { if (b[r] == null || b[r] === '') delete db.aux[r]; else if (known(b[r])) db.aux[r] = b[r]; else throw fail(en() ? 'Unknown model: ' + b[r] : 'מודל לא מוכר: ' + b[r]); } changed(); return auxView(); }
export function setFallback(b = {}) { if (!Array.isArray(b.models)) throw fail('models must be a list'); const bad = b.models.find((x) => !known(x)); if (bad) throw fail(en() ? 'Unknown model: ' + bad : 'מודל לא מוכר: ' + bad); db.fallback = [...new Set(b.models)].slice(0, 8); changed(); return db.fallback; }
export const fallbackChain = () => db.fallback.filter(known);
/** The cheapest enabled model of a connection that can carry tools — what small jobs run on by default. */
export function cheapest({ needTools = true } = {}) {
  const rows = db.connections.filter((c) => c.status !== 'error' && c.status !== 'needs-login').flatMap((c) => c.models.filter((m) => m.enabled && (!needTools || ['full', 'unknown'].includes(toolTier(m)))).map((m) => ({ id: modelId(c, m), cls: priceClass(m.price, c.kind === 'local' || isLocalUrl(c.baseUrl)), cost: m.price ? m.price.in + m.price.out : c.kind === 'local' ? 0 : 5, aux: c.auxModel === m.id })));
  return rows.sort((a, b) => Number(b.aux) - Number(a.aux) || a.cost - b.cost)[0]?.id || null;
}

// ---- migration: what earlier versions kept elsewhere becomes connections; old model ids keep working as aliases
export function migrate() {
  let n = 0;
  for (const l of state.settings.localModels || []) {
    const old = 'local:' + l.id; if (!l?.id || !l.baseUrl || !l.model || db.aliases[old]) continue;
    const base = trimUrl(l.baseUrl);
    let c = db.connections.find((x) => x.legacy === 'local' && x.baseUrl === base && x.apiMode === 'anthropic');
    if (!c) { c = { id: uid(6).replace(/[^a-zA-Z0-9]/g, 'x'), provider: 'custom', label: l.name || (() => { try { return new URL(base).host; } catch { return 'local'; } })(), kind: isLocalUrl(base) ? 'local' : 'custom', baseUrl: base, apiMode: 'anthropic', key: l.apiKey && l.apiKey !== 'local' ? seal(l.apiKey) : null, status: 'unchecked', error: null, addedAt: Date.now(), checkedAt: 0, models: [], auxModel: '', legacy: 'local' }; db.connections.push(c); }
    if (!c.models.some((m) => m.id === l.model)) c.models.push({ id: l.model, name: l.name || l.model, ctx: knownCtx(l.model), enabled: true, tier: 'unknown', probedAt: 0, price: null });
    db.aliases[old] = modelId(c, l.model); n++;
  }
  const oa = state.addons?.openai;
  if (oa?.secrets?.apiKey) {
    const base = trimUrl(oa.settings?.baseUrl || 'https://api.openai.com/v1'), official = /api\.openai\.com/.test(base);
    const ids = String(oa.settings?.chatModels || '').split(/[,\s]+/).filter(Boolean);
    let c = db.connections.find((x) => x.legacy === 'addon:openai');
    if (!c && (ids.length || !db.connections.some((x) => x.provider === 'openai'))) { c = { id: uid(6).replace(/[^a-zA-Z0-9]/g, 'x'), provider: official ? 'openai' : 'custom', label: 'OpenAI', kind: official ? 'apikey' : 'custom', baseUrl: base, apiMode: official ? 'responses' : 'chat', key: oa.secrets.apiKey, status: 'unchecked', error: null, addedAt: Date.now(), checkedAt: 0, models: [], auxModel: '', legacy: 'addon:openai' }; db.connections.push(c); n++; }
    if (c) for (const id of ids) {
      if (!c.models.some((m) => m.id === id)) { c.models.push({ id, name: prettyName(id), ctx: knownCtx(id), enabled: true, tier: 'unknown', probedAt: 0, price: knownPrice(c.provider, id) }); n++; }
      if (!db.aliases['addon:openai:' + id]) { db.aliases['addon:openai:' + id] = modelId(c, id); n++; }
    }
  }
  if (n) changed();
  // Docs item 9: a pre-1.15 local model kept its API key in plain text in state.json. Once that key is sealed in the
  // connection its alias points to (and providers.json is on disk), the plain copy goes — at the migration and at every
  // start after it. A key whose connection has none yet is sealed into it first.
  let scrub = 0, sealed = 0;
  for (const l of state.settings.localModels || []) {
    if (!l || typeof l !== 'object' || !('apiKey' in l)) continue;
    const c = resolve('local:' + l.id)?.conn;
    if (l.apiKey && l.apiKey !== 'local' && c && !c.key) { c.key = seal(l.apiKey); sealed++; }
    if (!l.apiKey || l.apiKey === 'local' || c?.key) { delete l.apiKey; scrub++; }
  }
  if (sealed) changed(); // throws while providers.json is in recovery: then nothing is scrubbed (the key would be lost)
  if (scrub) { save(); console.log(`[start-up] removed ${scrub} plain-text API key(s) of local models from state.json (they are sealed in the provider connections)`); }
  return n;
}
/** Recovery (persist.mjs): the owner chose to start providers.json again from what is in memory. */
export const recovery = { file: FILE, validate: validDb, write: () => changed() };
export const _test = { get db() { return db; }, reset() { db = blank(); }, mergeModels, FILE };
