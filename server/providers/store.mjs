// Connections to model providers: which accounts and local servers this WitBox may use, and what is known about their
// models. Kept in data/providers.json (written atomically under a lock file); API keys are sealed with the vault key
// and never leave this module except inside the request to the provider itself.
import fs from 'node:fs';
import path from 'node:path';
import { DATA, state, save, emit, uid } from '../store.mjs';
import { seal, open } from '../vault.mjs';
import { CATALOG, provider as catalogOf, publicCatalog, readListed, knownCtx, knownPrice, priceClass, prettyName, sees, effortOf, isLocalUrl } from './registry.mjs';
import { ProviderError, classify, explain } from '../engine/errors.mjs';

const FILE = path.join(DATA, 'providers.json'), LOCK = FILE + '.lock';
export const MIN_CTX = 64000; // below this a model cannot carry a bot's prompt, tools and a working conversation
const blank = () => ({ v: 1, connections: [], aliases: {}, aux: {}, fallback: [] });
let db = blank();
try { db = { ...blank(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch (e) { if (e.code !== 'ENOENT') console.error('providers.json could not be read:', e.message); }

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
  try { const tmp = FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db, null, 1), { mode: 0o600 }); fs.renameSync(tmp, FILE); }
  finally { fs.closeSync(fd); try { fs.unlinkSync(LOCK); } catch {} }
}
const changed = () => { persist(); emit('providers'); };
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const en = () => state.settings.language === 'en';
const keyOf = (c) => { if (!c.key) return ''; try { return open(c.key); } catch { return ''; } };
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
const ctxOf = (m) => m.ctx || knownCtx(m.id) || 128000;
/** Everything the generic engine needs to call this model. The key is opened here and goes nowhere else. */
export function target(r) {
  const { conn: c, model: m } = r, p = catalogOf(c.provider) || catalogOf('custom'), local = c.kind === 'local' || isLocalUrl(c.baseUrl);
  const eff = effortOf(c.provider, c.apiMode, m.id), tier = toolTier(m);
  return {
    target: { apiMode: c.apiMode, baseUrl: c.baseUrl, apiKey: keyOf(c), model: m.id, provider: c.provider, quirks: p.quirks, label: c.label, price: m.price || null, local, ...(local ? { firstByteMs: 30 * 60000, idleMs: 10 * 60000 } : {}) },
    caps: { connectors: false, thinking: eff.efforts.length > 0, efforts: eff.efforts, cache: c.apiMode !== 'chat' || !local, images: m.images ?? sees(c.provider, m.id), toolTier: tier === 'unknown' ? 'full' : tier, ctxWindow: ctxOf(m) },
  };
}
const pubConn = (c) => ({ id: c.id, provider: c.provider, label: c.label, kind: c.kind, baseUrl: c.baseUrl, apiMode: c.apiMode, hasKey: !!c.key, status: c.status, error: c.error || null, addedAt: c.addedAt, checkedAt: c.checkedAt || 0,
  models: c.models.map((m) => ({ id: m.id, name: m.name, ctx: m.ctx || null, enabled: !!m.enabled, tier: toolTier(m), probedAt: m.probedAt || 0, price: m.price || null })), auxModel: c.auxModel || '' });
export const publicState = (claude) => ({ catalog: publicCatalog(), connections: db.connections.map(pubConn), claude, aux: auxView(), fallback: db.fallback.filter((id) => known(id)) });
/** The enabled models of every connection, as rows of the flat model list of GET /api/state. */
export const publicModels = () => db.connections.flatMap((c) => c.models.filter((m) => m.enabled).map((m) => ({ id: modelId(c, m), name: m.name, tier: priceClass(m.price, c.kind === 'local' || isLocalUrl(c.baseUrl)), provider: c.label, engine: 'generic', toolTier: toolTier(m), ctx: m.ctx || null, connectors: false, note: c.label, noteEn: c.label })));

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
  return rows.map(readListed).filter(Boolean);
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
  if (p.subscription) throw fail(en() ? 'Signing in with a subscription arrives in a later version.' : 'התחברות עם מנוי תגיע בגרסה מאוחרת יותר.');
  const kind = p.kinds.includes(b.kind) ? b.kind : p.kinds[0], baseUrl = trimUrl(b.baseUrl || p.baseUrl), key = String(b.apiKey || '').trim();
  if (!baseUrl) throw fail(en() ? 'An address (base URL) is required.' : 'חסרה כתובת (base URL).');
  try { if (!/^https?:$/.test(new URL(baseUrl).protocol)) throw 0; } catch { throw fail(en() ? 'The address is not a valid http(s) URL.' : 'הכתובת אינה כתובת http(s) תקינה.'); }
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
  if (typeof b.apiKey === 'string' && b.apiKey.trim()) { c.key = seal(b.apiKey.trim()); recheck = true; }
  if (typeof b.baseUrl === 'string' && trimUrl(b.baseUrl) && trimUrl(b.baseUrl) !== c.baseUrl) { try { if (!/^https?:$/.test(new URL(trimUrl(b.baseUrl)).protocol)) throw 0; } catch { throw fail(en() ? 'The address is not a valid http(s) URL.' : 'הכתובת אינה כתובת http(s) תקינה.'); } c.baseUrl = trimUrl(b.baseUrl); recheck = true; }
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
  const mine = (mid) => resolve(mid)?.conn.id === id, usedBy = [];
  for (const b of state.bots) { let hit = false; if (mine(b.model)) { b.model = 'claude-sonnet-5-5'; hit = true; } if (mine(b.fallbackModel)) { delete b.fallbackModel; hit = true; } if (hit) { b.sessionId = null; usedBy.push(b.id); } }
  for (const r of state.routines) if (mine(r.model)) r.model = null;
  state.settings.autoModels = (state.settings.autoModels || []).filter((x) => !mine(x));
  if (mine(state.settings.builderModel)) delete state.settings.builderModel;
  for (const k of Object.keys(db.aux)) if (mine(db.aux[k])) delete db.aux[k];
  db.fallback = db.fallback.filter((x) => !mine(x));
  for (const [k, v] of Object.entries(db.aliases)) if (v.startsWith(`p:${id}:`)) delete db.aliases[k];
  db.connections = db.connections.filter((x) => x.id !== id);
  save(); changed(); if (usedBy.length) emit('bots');
  return { ok: true, usedBy };
}
export async function refresh(id) { const c = connection(id); if (!c) throw fail('no such connection', 404); await check(c, keyOf(c), { strict: false }); changed(); return pubConn(c); }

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
  const { run } = await import('../engine/generic.mjs'), { z } = await import('zod');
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
  return { tier: small ? 'chat' : tools2, ctx, details: { tools: tools2, calls, answer: String(res?.text || '').slice(0, 200), ms: Date.now() - t0, usage: res?.usage || null, images: tg.caps.images, efforts: tg.caps.efforts, ...(small ? { reason: en() ? `The context window (${ctx} tokens) is below the ${MIN_CTX} a bot needs.` : `חלון ההקשר (${ctx} טוקנים) קטן מ-${MIN_CTX} שבוט צריך.` } : {}), ...(error ? { error: explain(error, en()) } : {}) } };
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
  const rows = db.connections.filter((c) => c.status !== 'error').flatMap((c) => c.models.filter((m) => m.enabled && (!needTools || ['full', 'unknown'].includes(toolTier(m)))).map((m) => ({ id: modelId(c, m), cls: priceClass(m.price, c.kind === 'local' || isLocalUrl(c.baseUrl)), cost: m.price ? m.price.in + m.price.out : c.kind === 'local' ? 0 : 5, aux: c.auxModel === m.id })));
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
  return n;
}
export const _test = { get db() { return db; }, reset() { db = blank(); }, mergeModels, FILE };
