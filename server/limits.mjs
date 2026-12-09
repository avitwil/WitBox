// Which accounts have a used-up quota right now, so automatic mode sends work to an account that still has some.
//
// An account is the Claude sign-in of the server ('claude') or a connection ('p:<id>'). What is known about it comes
// from two places: its own quota report (the vendor's numbers: a 5-hour window, a weekly one, sometimes separate ones
// per group of models — asked in the background, never while a turn waits), and a turn that failed with a quota
// error. A window that is full blocks the models it covers until ITS reset time: a full weekly window blocks until
// the week resets, a full 5-hour one only until those hours pass, and a group's window blocks only that group's
// models (the other models of the same account stay usable). A quota error with no full window behind it (a
// per-minute limit, a report that lags) blocks for a few minutes only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as providers from './providers/store.mjs';
import { providerOf } from './engine/index.mjs';

const LIVE = process.env.WITBOX_NO_SCHEDULER !== '1'; // an instance that runs nothing by itself asks no vendor either
const FULL = 99.5, STALE = 10 * 60000, SHORT_SUB = 10 * 60000, SHORT_KEY = 60000;
const snap = new Map();     // account -> { t, windows: [{ group, minutes, period, used, resetsAt }] }
const reactive = new Map(); // account -> [{ groups: [names] (empty: the whole account), until }]
const told = new Map();     // block key -> Set of bot ids that were told about it
let last = 0, running = null;
export const _test = { usage: null, quotas: null, now: () => Date.now(), reset() { snap.clear(); reactive.clear(); told.clear(); last = 0; running = null; this.usage = null; this.quotas = null; this.now = () => Date.now(); } };
const now = () => _test.now();

// ---- the Claude sign-in's own usage report (also what the Usage screen shows)
let usageCache = { t: 0, v: null };
export async function claudeUsage() {
  if (_test.usage) return _test.usage();
  if (Date.now() - usageCache.t < 60000 && usageCache.v) return usageCache.v;
  let cred = null; try { cred = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude/.credentials.json'), 'utf8')).claudeAiOauth; } catch {}
  if (!cred?.accessToken) return null; // no claude.ai sign-in on this server
  const r = await fetch('https://api.anthropic.com/api/oauth/usage', { headers: { authorization: 'Bearer ' + cred.accessToken, 'anthropic-beta': 'oauth-2025-04-20' } });
  if (!r.ok) throw new Error('usage HTTP ' + r.status);
  const j = await r.json();
  const v = { plan: cred.subscriptionType, tier: cred.rateLimitTier, five_hour: j.five_hour, seven_day: j.seven_day, seven_day_opus: j.seven_day_opus, seven_day_sonnet: j.seven_day_sonnet, extra_usage: j.extra_usage, limits: j.limits, fetched: Date.now() };
  usageCache = { t: Date.now(), v };
  return v;
}
const claudeWindows = (u) => [['five_hour', '', 300], ['seven_day', '', 10080], ['seven_day_opus', 'Opus', 10080], ['seven_day_sonnet', 'Sonnet', 10080]]
  .map(([k, group, minutes]) => (u?.[k] && typeof u[k].utilization === 'number' ? { group, minutes, period: '', used: u[k].utilization, resetsAt: Date.parse(u[k].resets_at) || null } : null)).filter(Boolean);

// ---- who a model belongs to
export function accountOf(modelId) {
  let p = null; try { p = providerOf(modelId); } catch { return null; }
  const r = /^p:/.test(p.provider || '') ? providers.resolve(modelId) : null;
  if (r) return { id: p.provider, label: r.conn.label, sub: r.conn.kind === 'subscription', conn: r.conn.id };
  if (p.provider === 'claude') return { id: 'claude', label: 'Claude', sub: true };
  return { id: p.provider || String(modelId), label: p.engineName || String(modelId), sub: false };
}
// A window that names a group of models ("Gemini Models", "Claude and GPT models", "Opus") covers the models whose
// name carries one of its words; a window with no group covers every model of the account.
const words = (s) => String(s || '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3 && !['models', 'model', 'and', 'the'].includes(w));
const bare = (id) => String(id || '').replace(/^p:[^:]+:/, '');
const covers = (group, modelId) => !group || words(group).some((w) => words(bare(modelId)).includes(w));

const kindOf = (w) => (/month/i.test(w.period || '') || w.minutes >= 20 * 1440 ? 'month' : /week/i.test(w.period || '') || w.minutes >= 6 * 1440 ? 'week' : w.minutes ? 'hours' : 'other');

/** The limit that keeps this model from being used now, or null: { account, label, sub, group, kind, hours, until }. */
export function blockOf(modelId) {
  const a = accountOf(modelId); if (!a) return null;
  const t = now(); let hit = null;
  for (const w of snap.get(a.id)?.windows || []) {
    if (!(w.used >= FULL) || !covers(w.group, modelId)) continue;
    // a full window with no reset time (the vendor did not say): held until the next report, which is asked soon
    const until = w.resetsAt && w.resetsAt > t ? w.resetsAt : !w.resetsAt ? (snap.get(a.id).t || t) + STALE : 0;
    if (until > t && (!hit || until > hit.until)) hit = { account: a.id, label: a.label, sub: a.sub, group: w.group || '', kind: kindOf(w), hours: w.minutes ? Math.round(w.minutes / 6) / 10 : 0, until };
  }
  const rs = (reactive.get(a.id) || []).filter((r) => r.until > t); if (rs.length) reactive.set(a.id, rs); else reactive.delete(a.id);
  for (const r of rs) if (!hit && (!r.groups.length || r.groups.some((g) => covers(g, modelId)))) hit = { account: a.id, label: a.label, sub: a.sub, group: r.groups.length === 1 ? r.groups[0] : '', kind: 'short', hours: 0, until: r.until };
  return hit;
}

/** Reads every account's quota report again (in the background; `only` = that connection alone is asked afresh). */
export function refresh({ force = false, only = null } = {}) {
  if (running && !force) return running;
  const p = (async () => {
    const t = Date.now();
    const [c, subs] = await Promise.all([
      !LIVE && !_test.usage ? null : claudeUsage().catch(() => null),
      !LIVE && !_test.quotas ? [] : (_test.quotas ? _test.quotas() : providers.quotas(force, only)).catch(() => []),
    ]);
    if (c && !c.error) snap.set('claude', { t, windows: claudeWindows(c) });
    for (const q of subs || []) if (!q.error && Array.isArray(q.windows)) snap.set('p:' + q.id, { t: q.fetched || t, windows: q.windows });
    last = Date.now();
    for (const k of told.keys()) if (Number(k.split('|').pop()) < now()) told.delete(k);
  })().catch((e) => console.error('limits', e.message)).finally(() => { if (running === p) running = null; });
  running = p; return p;
}
/** Called when a turn starts: the reports are read again when they are old. Never waited for. */
export function kick() { if (Date.now() - last > STALE && !running) refresh(); }

/**
 * A turn on this model failed with a quota error. The account's report is read again (waited for a few seconds at
 * most): a full window then says until when; otherwise the model's part of the account rests for a few minutes.
 */
export async function hit(modelId, { waitMs = 7000 } = {}) {
  const a = accountOf(modelId); if (!a) return null;
  await Promise.race([refresh({ force: true, only: a.conn || null }), new Promise((r) => setTimeout(r, waitMs))]);
  let b = blockOf(modelId);
  if (!b || b.kind === 'short') {
    const groups = [...new Set((snap.get(a.id)?.windows || []).map((w) => w.group).filter((g) => g && covers(g, modelId)))];
    reactive.set(a.id, [...(reactive.get(a.id) || []), { groups, until: now() + (a.sub ? SHORT_SUB : SHORT_KEY) }]);
    b = blockOf(modelId);
  }
  return b;
}

const keyOf = (b) => [b.account, b.group, b.kind, b.until].join('|');
/** True the first time this bot's chat hears of this limit (so the chat says it once, not on every message). */
export function firstTime(botId, b) { const k = keyOf(b); const s = told.get(k) || new Set(); if (s.has(botId)) return false; s.add(botId); told.set(k, s); return true; }
/** What the chat shows: the limit, and who carries on. */
export function note(b, toModel) {
  const to = accountOf(toModel);
  return { label: b.label, sub: b.sub, group: b.group, kind: b.kind, hours: b.hours, until: b.until, to: to?.label || '', toSub: !!to?.sub, toModel, same: !!to && to.id === b.account };
}
