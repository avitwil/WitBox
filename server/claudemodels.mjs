// The model list of the Claude sign-in, brought up to date when the owner asks for it (Settings → Providers → Claude →
// "Update model list"). The account itself is asked which models it offers; what it offers beyond the models every
// install starts with (store.mjs BASE_MODELS) is kept in state.claudeModels, each with a switch. A model that is newer
// than everything known so far arrives switched on, so that a model Anthropic has just released can be chosen for a
// bot right away; an older one arrives switched off. Automatic choice is not touched: it keeps to the models the owner
// ticked for it. When the account cannot be asked, nothing changes: the list stays as it was.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { state, save, emit, MODELS, BASE_MODELS, CLAUDE_ID, claudeFamily, applyClaudeModels } from './store.mjs';
import * as claudeauth from './claudeauth.mjs';

const en = () => state.settings.language === 'en';
const fail = (he, eng, status = 400) => Object.assign(new Error(en() ? eng : he), { status });
const isBase = (id) => BASE_MODELS.some((m) => m.id === id);
const extras = () => state.claudeModels?.list || [];
export const _test = { fetch: null };

// How this server is signed in decides how the account is asked: a regular sign-in and the one-year token are OAuth
// tokens, an API key is a key. The value goes to api.anthropic.com in a header and nowhere else.
function auth() {
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN) return { authorization: 'Bearer ' + process.env.CLAUDE_CODE_OAUTH_TOKEN, 'anthropic-beta': 'oauth-2025-04-20' };
  if (process.env.ANTHROPIC_API_KEY) return { 'x-api-key': process.env.ANTHROPIC_API_KEY };
  let cred = null; try { cred = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude/.credentials.json'), 'utf8')).claudeAiOauth; } catch {}
  return cred?.accessToken ? { authorization: 'Bearer ' + cred.accessToken, 'anthropic-beta': 'oauth-2025-04-20' } : null;
}
async function ask() {
  const h = auth(); if (!h) throw fail('השרת לא מחובר לחשבון Claude.', 'This server is not signed in to a Claude account.');
  const out = []; let after = '';
  for (let page = 0; page < 5; page++) {
    const r = await (_test.fetch || fetch)('https://api.anthropic.com/v1/models?limit=1000' + (after ? '&after_id=' + encodeURIComponent(after) : ''), { headers: { ...h, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { http: r.status });
    const j = await r.json(); if (!Array.isArray(j?.data)) throw new Error('unexpected answer');
    out.push(...j.data); if (!j.has_more || !j.last_id) break; after = j.last_id;
  }
  return out;
}
// One model of the account's answer in our shape, or null for an entry that is not a usable Claude model.
function shape(m) {
  if (!m || typeof m.id !== 'string' || !CLAUDE_ID.test(m.id) || (m.type && m.type !== 'model')) return null;
  if (m.lifecycle && m.lifecycle !== 'active') return null; // a model on its way out is not offered as a new choice
  const name = String(m.display_name || m.id).replace(/^Claude\s+/i, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim().slice(0, 80) || m.id;
  const line = typeof m.line === 'string' ? m.line.slice(0, 20) : '';
  return { id: m.id, name, line, tier: claudeFamily(m.id, line).tier, created: Date.parse(m.created_at) || 0 };
}

let running = null;
/** Ask the account and bring the list up to date. → { ...view(), added: [names], enabled: [names] } */
export function refresh() { return (running ||= doRefresh().finally(() => { running = null; })); }
async function doRefresh() {
  let raw;
  try { raw = await ask(); }
  catch (e) {
    if (e.status) throw e;
    if (e.http === 401 || e.http === 403) { // the kept sign-in may have just been renewed by the runtime: look once more
      await claudeauth.status({ fresh: true }).catch(() => {});
      try { raw = await ask(); } catch (e2) { if (e2.status) throw e2; throw fail('חשבון Claude לא אישר את הבקשה (ייתכן שההתחברות פגה). הרשימה נשארה כפי שהייתה.', 'The Claude account refused the request (the sign-in may have ended). The list was left as it was.', 502); }
    } else throw fail('לא הצלחתי לקבל את רשימת המודלים מ-Claude (' + String(e.message || e).slice(0, 80) + '). הרשימה נשארה כפי שהייתה.', 'Could not get the model list from Claude (' + String(e.message || e).slice(0, 80) + '). The list was left as it was.', 502);
  }
  const got = raw.map(shape).filter(Boolean);
  if (!got.length) throw fail('Claude החזיר רשימה ריקה. הרשימה נשארה כפי שהייתה.', 'Claude returned an empty list. The list was left as it was.', 502);
  const old = new Map(extras().map((m) => [m.id, m])), offered = new Set(got.map((m) => m.id));
  // "newer than everything known so far": the base models (by the date the account gives them, else our own) and the models already added
  const date = (id) => got.find((m) => m.id === id)?.created || BASE_MODELS.find((m) => m.id === id)?.created || 0;
  const newest = Math.max(0, ...BASE_MODELS.map((m) => date(m.id)), ...[...old.values()].map((m) => m.created || 0));
  const list = [], added = [], enabled = [];
  for (const m of got) {
    if (isBase(m.id)) continue;
    const was = old.get(m.id);
    if (was) { list.push({ ...m, on: was.on }); continue; }
    const on = m.created > newest; list.push({ ...m, on }); added.push(m.name); if (on) enabled.push(m.name);
  }
  // a model the account no longer lists: kept (and marked) while it is switched on, so nothing that runs on it changes; dropped otherwise
  for (const m of old.values()) if (!offered.has(m.id) && m.on) list.push({ ...m, gone: true });
  list.sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
  state.claudeModels = { at: Date.now(), list };
  applyClaudeModels(); save(); emit('providers');
  return { ...view(), added, enabled };
}

/** Switch added models on or off: { [id]: { enabled } }. A base model has no switch. */
export function patch(b = {}) {
  const want = b.models; if (!want || typeof want !== 'object' || Array.isArray(want)) throw fail('models must be an object', 'models must be an object');
  for (const [id, v] of Object.entries(want)) {
    const m = extras().find((x) => x.id === id); if (!m) throw fail('מודל לא מוכר: ' + String(id).slice(0, 80), 'Unknown model: ' + String(id).slice(0, 80), 404);
    const on = v?.enabled === true;
    if (!on && m.on) {
      const users = state.bots.filter((x) => x.model === id || x.fallbackModel === id).map((x) => x.name);
      if (users.length) throw fail(`הבוטים האלה מוגדרים על המודל הזה: ${users.join(', ')}. מעבירים אותם למודל אחר ואז מכבים.`, `These bots are set to this model: ${users.join(', ')}. Move them to another model first.`, 409);
      state.settings.autoModels = (state.settings.autoModels || []).filter((x) => x !== id);
    }
    m.on = on;
  }
  applyClaudeModels(); save(); emit('providers'); emit('settings');
  return view();
}

/** What the app shows in the Claude card: every model of the sign-in, the base ones first marked as such. */
export function view() {
  const on = new Set(MODELS.map((m) => m.id));
  return { at: state.claudeModels?.at || null, models: [
    ...BASE_MODELS.map((m) => ({ id: m.id, name: m.name, tier: m.tier, base: true, enabled: true })),
    ...extras().map((m) => ({ id: m.id, name: m.name, tier: m.tier, base: false, enabled: on.has(m.id), created: m.created || null, gone: !!m.gone })),
  ] };
}
