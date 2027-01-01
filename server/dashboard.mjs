// The dashboard: widgets (small HTML apps built by the bots) and suggestions (things a bot proposes to do next).
// Widget metadata lives in state.dashboard; the HTML and data of each widget are files in data/dashboard/.
import fs from 'node:fs';
import path from 'node:path';
import { DATA, state, save, emit, uid, getBot, plainKey } from './store.mjs';
import * as witui from './witui.mjs';
import { writeAtomic } from './persist.mjs';

const DIR = path.join(DATA, 'dashboard');
fs.mkdirSync(DIR, { recursive: true });
export const SIZES = ['small', 'wide', 'tall', 'large', 'full'];
const MAX_HTML = 300 * 1024, MAX_DATA = 200 * 1024, MAX_WIDGETS = 40, MAX_SUGGESTIONS = 20;

const D = () => (state.dashboard ||= { widgets: [], suggestions: [] });
const changed = () => { save(); emit('dashboard'); };
const file = (id, ext) => path.join(DIR, id + '.' + ext);
const readOr = (f, d) => { try { return fs.readFileSync(f, 'utf8'); } catch { return d; } };
const botName = (id) => getBot(id)?.name || '';

export const getWidget = (id) => D().widgets.find((w) => w.id === id);
export const publicState = () => ({ widgets: D().widgets.map((w) => (widgetHosts(w), w)), suggestions: D().suggestions }); // hosts: the app opens a widget's links by them
export const describe = () => ({
  widgets: D().widgets.map((w) => ({ id: w.id, title: w.title, size: w.size, owner: botName(w.botId), refresh_minutes: w.refresh?.minutes || null, refresh_prompt: w.refresh?.prompt || null, on_watch: w.watch !== false, glance: w.glance || null, updated: new Date(w.updatedAt).toISOString(), data_bytes: readOr(file(w.id, 'json'), '').length })),
  suggestions: D().suggestions.map((s) => ({ id: s.id, title: s.title, text: s.text, owner: botName(s.botId), actions: s.actions.map((a) => a.label) })),
});
// ---- a widget at a glance: one to three short values with labels, for the surfaces too small to draw the widget
// itself (the watch's tile and watch faces). The bot may say what they are ("glance" on the widget, with {path} or
// $path into the widget's data, so a data refresh keeps them current); otherwise they are read from the widget's own
// interface, and for a widget written as a web page from the shape of its data.
const cleanGlance = (g) => (Array.isArray(g) ? g : []).filter((x) => x && typeof x === 'object' && x.value != null).slice(0, 3).map((x) => ({ value: String(x.value).slice(0, 60), label: String(x.label ?? '').slice(0, 40) }));
const at = (data, p) => String(p).split('.').filter(Boolean).reduce((v, k) => (v == null || typeof v !== 'object' || !Object.hasOwn(v, k) ? undefined : v[k]), data); // own fields only (never "constructor", "__proto__")
const fill = (t, data) => { t = String(t ?? ''); const whole = /^\$([\w.]+)$/.exec(t); const v = whole ? at(data, whole[1]) : t.replace(/\{([\w.]+)\}/g, (_, p) => { const x = at(data, p); return x == null || typeof x === 'object' ? '' : String(x); }); return v == null || typeof v === 'object' ? '' : String(v).trim(); };
export function glanceOf(w, cards) {
  const src = widgetSource(w.id); let data = null; try { data = JSON.parse(src.data); } catch {}
  const out = [], push = (value, label) => { value = String(value ?? '').trim(); if (value && out.length < 3) out.push({ value: value.slice(0, 40), label: String(label || '').trim().slice(0, 40) }); };
  for (const g of w.glance || []) push(fill(g.value, data), fill(g.label, data));
  if (out.length) return out;
  for (const c of cards || []) {                       // its own interface: numbers first, then rows
    if (c.t === 'stat') push(c.value, c.label || w.title); else if (c.t === 'progress') push(c.value + '%', c.label || w.title); else if (c.t === 'kv') push(c.v, c.k);
  }
  if (!out.length) for (const c of cards || []) if ((c.t === 'item' || c.t === 'note') && c.text) push(c.text, w.title);
  if (out.length) return out;
  // a widget written as a web page: its first value with a number in it, or how many rows its first list holds
  const vals = data && typeof data === 'object' && !Array.isArray(data) ? Object.values(data) : [];
  const num = vals.find((v) => typeof v === 'number' || (typeof v === 'string' && v.length <= 16 && /\d/.test(v)));
  const list = Array.isArray(data) ? data : vals.find((v) => Array.isArray(v));
  if (num != null) push(num, w.title); else if (list) push(list.length, w.title);
  return out;
}
// ---- watch elements: short things the owner asked to see on the watch that are not a dashboard widget ("my next
// shift", "open tickets"). A bot keeps each one: a label and a value, optionally out of a maximum (drawn as progress),
// optionally refreshed on a schedule like a widget.
const MAX_WATCH = 12;
export const WATCH_ICONS = ['check', 'clock', 'calendar', 'mail', 'bell', 'star', 'chart', 'list', 'heart', 'person', 'phone', 'alert', 'money', 'cloud', 'home']; // drawn by the watch app (res/drawable/ic_el_*)
const W = () => (D().watch ||= []);
export const watchElements = () => W().map((e) => ({ id: e.id, botId: e.botId, label: e.label, value: e.value, icon: e.icon || '', max: e.max || 0, updated: e.updatedAt, refresh_minutes: e.refresh?.minutes || null }));
async function syncWatchRefresh(e) {
  const R = await import('./routines.mjs');
  const old = state.routines.find((r) => r.watchId === e.id);
  if (!e.refresh?.minutes) { if (old) R.deleteRoutine(old.id); return; }
  const prompt = `Refresh the element "${e.label}" you keep on the user's watch (id ${e.id}). ${e.refresh.prompt || 'Get its current value.'}\nThen update it with mcp__bot__watch (op "set", id "${e.id}", the new value). Do not notify the user and do not write a reply beyond one short line.`;
  if (old) { old.prompt = prompt; old.name = 'רענון לשעון: ' + e.label; old.trigger = { type: 'interval', minutes: e.refresh.minutes }; old.botId = e.botId; save(); emit('routines'); }
  else { const r = R.createRoutine({ botId: e.botId, name: 'רענון לשעון: ' + e.label, prompt, trigger: { type: 'interval', minutes: e.refresh.minutes } }); r.watchId = e.id; r.lastRun = Date.now(); save(); }
}
export async function setWatchElement(bot, a) {
  const list = W();
  let e = a.id ? list.find((x) => x.id === String(a.id)) : null;
  if (a.id && !e) throw new Error(`no watch element with id ${a.id} — call the watch tool with op "list" to see the ids`);
  if (!e) {
    if (!String(a.label || '').trim() || a.value == null || !String(a.value).trim()) throw new Error('a new watch element needs "label" and "value"');
    if (list.length >= MAX_WATCH) throw new Error('the watch already has ' + MAX_WATCH + ' elements — remove one first');
    e = { id: uid(8), botId: bot.id, label: '', value: '', createdAt: Date.now() }; list.push(e);
  }
  if (a.label != null && String(a.label).trim()) e.label = String(a.label).trim().slice(0, 24);
  if (a.value != null && String(a.value).trim()) e.value = String(a.value).trim().slice(0, 40);
  if (a.icon !== undefined) { const i = String(a.icon || '').trim().toLowerCase(); if (i && !WATCH_ICONS.includes(i)) throw new Error('unknown icon "' + i + '" — one of: ' + WATCH_ICONS.join(', ')); if (i) e.icon = i; else delete e.icon; }
  if (a.max !== undefined) { const m = Number(a.max) || 0; if (m > 0) e.max = m; else delete e.max; }
  if (a.refresh_minutes !== undefined) {
    const m = Math.round(Number(a.refresh_minutes) || 0);
    e.refresh = m > 0 ? { minutes: Math.max(5, m), prompt: String(a.refresh_prompt || e.refresh?.prompt || '').slice(0, 2000) } : null;
    await syncWatchRefresh(e);
  } else if (a.refresh_prompt && e.refresh) { e.refresh.prompt = String(a.refresh_prompt).slice(0, 2000); await syncWatchRefresh(e); }
  e.updatedAt = Date.now();
  changed();
  return e;
}
export async function removeWatchElement(id) {
  const list = W(), e = list.find((x) => x.id === id); if (!e) return false;
  D().watch = list.filter((x) => x.id !== id);
  const r = state.routines.find((x) => x.watchId === id); if (r) (await import('./routines.mjs')).deleteRoutine(r.id);
  changed();
  return true;
}
// ---- the watch's settings and its last known state. The settings live here, not in the phone app, so any interface
// can change them and the watch gets them with its view — through the phone, or by itself over its own connection.
// cell: may the watch download an update over its own mobile data when it has no Wi-Fi (ask | always | never).
// hidden: the bots the owner chose not to see on the watch (its list and its tiles).
export const watchSettings = () => ({ cell: ['always', 'never'].includes(state.settings.watchCell) ? state.settings.watchCell : 'ask', hidden: (Array.isArray(state.settings.watchHidden) ? state.settings.watchHidden : []).filter((id) => getBot(id)),
  lock: state.settings.watchLock !== false }); // lock: are the elements' values shown on the face while the watch is locked (the owner's choice; shown unless switched off)
export function setWatchSettings(a = {}) {
  if (a.cell !== undefined) { if (!['ask', 'always', 'never'].includes(a.cell)) throw new Error('cell: ask, always or never'); state.settings.watchCell = a.cell; }
  if (a.hidden !== undefined) { if (!Array.isArray(a.hidden)) throw new Error('hidden: a list of bot ids'); state.settings.watchHidden = [...new Set(a.hidden.map(String))].filter((id) => getBot(id)).slice(0, 200); }
  if (a.lock !== undefined) { if (typeof a.lock !== 'boolean') throw new Error('lock: true or false'); state.settings.watchLock = a.lock; }
  changed(); return watchSettings();
}
// "Update the watch", from any interface: the phone that has the watch is told now (it tells the watch to fetch the
// update), and a watch away from its phone sees the request in its next view and fetches it by itself.
export function requestWatchUpdate() {
  state.settings.watchUpdateAt = Date.now(); save();
  return { ok: true, at: state.settings.watchUpdateAt };
}
// What the phone app last saw of the paired watch (its name, the watch app's version, the face, its own connection):
// shown on the interfaces that have no watch of their own to ask.
const str = (v, n) => String(v ?? '').slice(0, n);
export const watchStatus = () => D().watchStatus || null;
export function setWatchStatus(a = {}) {
  const f = a.face && typeof a.face === 'object' ? a.face : null, o = a.own && typeof a.own === 'object' ? a.own : null;
  D().watchStatus = { at: Date.now(), connected: !!a.connected, hasApp: !!a.hasApp, name: str(a.name, 60), version: str(a.version, 20), fetch: !!a.fetch,
    face: f ? { supported: !!f.supported, installed: str(f.installed, 40), error: str(f.error, 200), active: !!f.active } : null,
    own: o ? { on: !!o.on, signedIn: !!o.signedIn, available: !!o.available } : null };
  save(); return watchStatus();
}
// ---- the watch face: WitBox's own faces for the watch (apps/android/wear/faces): a ready style, a colour, and what
// each place around the clock shows (a watch element or a dashboard widget; nothing chosen = the first ones by
// themselves). The owner sets it in Settings or asks a bot; a set may be saved under a name and brought back.
export const FACE_STYLES = ['orbit', 'minimal', 'corners', 'bold'], FACE_COLORS = ['coral', 'blue', 'green', 'purple', 'yellow', 'white'];
const faceClean = (f) => ({ style: FACE_STYLES.includes(f?.style) ? f.style : 'orbit', color: FACE_COLORS.includes(f?.color) ? f.color : 'coral', slots: (Array.isArray(f?.slots) ? f.slots : []).slice(0, 4).map((x) => String(x || '').slice(0, 40)) });
export const watchFace = () => { const f = D().face; return f ? { on: true, ...faceClean(f), saved: Object.keys(f.saved || {}) } : { on: false, ...faceClean(null), saved: [] }; };
export function setWatchFace(a = {}) {
  const d = D();
  if (a.off) { delete d.face; changed(); return watchFace(); }
  const f = (d.face ||= { saved: {} }); f.saved ||= {};
  if (a.use != null) { const s = Object.hasOwn(f.saved, String(a.use)) ? f.saved[String(a.use)] : null; if (!s) throw new Error(`no saved watch face named "${a.use}" — saved: ${Object.keys(f.saved).join(', ') || 'none'}`); Object.assign(f, faceClean(s)); }
  if (a.style != null) { if (!FACE_STYLES.includes(a.style)) throw new Error('style is one of: ' + FACE_STYLES.join(', ')); f.style = a.style; }
  if (a.color != null) { if (!FACE_COLORS.includes(a.color)) throw new Error('color is one of: ' + FACE_COLORS.join(', ')); f.color = a.color; }
  if (a.slots != null) {
    const known = new Set([...W().map((e) => e.id), ...d.widgets.map((w) => w.id)]);
    const bad = (Array.isArray(a.slots) ? a.slots : []).filter((x) => x && !known.has(String(x)));
    if (bad.length) throw new Error(`unknown id ${bad.join(', ')} — slots take the ids of watch elements or dashboard widgets (watch tool, op "list"); an empty string leaves a place to WitBox`);
    f.slots = faceClean({ slots: a.slots }).slots;
  }
  Object.assign(f, faceClean(f), { saved: f.saved });
  if (a.forget != null && Object.hasOwn(f.saved, String(a.forget))) delete f.saved[String(a.forget)];
  if (a.save_as != null && String(a.save_as).trim()) { if (!plainKey(String(a.save_as).trim().slice(0, 30))) throw new Error('that name cannot be used for a watch face'); if (Object.keys(f.saved).length >= 12 && !Object.hasOwn(f.saved, String(a.save_as).trim().slice(0, 30))) throw new Error('12 watch faces are saved already — forget one first'); f.saved[String(a.save_as).trim().slice(0, 30)] = faceClean(f); }
  changed();
  return watchFace();
}
export const widgetSource = (id) => ({ html: readOr(file(id, 'html'), ''), ui: readOr(file(id, 'ui'), ''), data: readOr(file(id, 'json'), 'null') });

async function syncRefresh(w) {
  const R = await import('./routines.mjs');
  const old = state.routines.find((r) => r.widgetId === w.id);
  if (!w.refresh?.minutes) { if (old) R.deleteRoutine(old.id); return; }
  const prompt = `Refresh your dashboard widget "${w.title}" (id ${w.id}). ${w.refresh.prompt || 'Get the current information it shows.'}\nThen update it with mcp__bot__dashboard_widget, passing id "${w.id}" and only the new "data" (do not resend the html unless the layout must change). Do not notify the user and do not write a chat message about a routine refresh: reply exactly NOOP when done. If the fresh information reveals something the user should act on, add a mcp__bot__dashboard_suggest card.`;
  if (old) { old.prompt = prompt; old.name = 'רענון וידג׳ט: ' + w.title; old.trigger = { type: 'interval', minutes: w.refresh.minutes }; old.botId = w.botId; save(); emit('routines'); }
  else { const r = R.createRoutine({ botId: w.botId, name: 'רענון וידג׳ט: ' + w.title, prompt, trigger: { type: 'interval', minutes: w.refresh.minutes } }); r.widgetId = w.id; r.lastRun = Date.now(); save(); }
}

// ---- the sites a widget may reach. A widget is a page a bot wrote, running in the owner's browser: it can load from
// and talk to the sites it was approved for, and no others (the policy the /raw route sends, widgetCsp). The sites are
// the ones written in the widget (its html, its ui, its data) plus the ones the bot declares for addresses its script
// builds. A site the owner did not name and that is not a well-known one is approved by the owner once, when the bot
// creates or changes the widget (agent.mjs); a widget from before this has the sites written in it.
const HOST_RE = /(?:(?:https?:|wss?:)\/\/|(?<=["'(=])\/\/)((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}|\d{1,3}(?:\.\d{1,3}){3}|localhost)(?::\d{1,5})?(?=[\/'"\s?#)\\]|$)/gi;
/** The hosts whose addresses are written in these texts, and the ones declared. */
export function hostsOf({ html, ui, data, hosts } = {}) {
  const out = new Set();
  for (const t of [html, ui, typeof data === 'string' ? data : data === undefined ? '' : JSON.stringify(data ?? null)]) for (const m of String(t || '').matchAll(HOST_RE)) out.add(m[1].toLowerCase());
  for (const h of Array.isArray(hosts) ? hosts : []) { const x = String(h || '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[\/:?#].*$/, ''); if (/^(?:[a-z0-9-]+\.)+[a-z]{2,24}$|^\d{1,3}(?:\.\d{1,3}){3}$|^localhost$/.test(x)) out.add(x); }
  return [...out].slice(0, 60);
}
/** The sites this widget may reach (a widget from before this: the ones written in it, kept from now on). */
export function widgetHosts(w) {
  if (!Array.isArray(w.hosts)) { w.hosts = hostsOf({ ...widgetSource(w.id) }); save(); }
  return w.hosts;
}
/** The sites of `a` (the arguments of a create or an update) that this widget may not reach yet. */
export function newHosts(a) {
  const w = a.id ? getWidget(String(a.id)) : null, have = new Set(w ? widgetHosts(w) : []);
  return hostsOf({ html: a.html, ui: a.ui, data: a.data, hosts: a.hosts }).filter((h) => !have.has(h));
}
/** The policy of the widget's page: what it is built from and talks to comes from its own sites only. */
export function widgetCsp(w, self = '') {
  // a host without a scheme matches https (and plain http only when the app itself is served over http, as on a tailnet address); any port
  const hs = widgetHosts(w), web = hs.map((h) => h + ':*').join(' '), ws = hs.map((h) => `wss://${h}:* ws://${h}:*`).join(' ');
  const or = (s) => s.trim() || "'none'";
  // no popups: a window a widget opened could go anywhere, with the widget's data in its address. Its links are handed to
  // the app instead (cb.open, below), which opens the widget's own sites and asks about any other.
  return ['sandbox allow-scripts allow-forms allow-modals', "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' blob: ${web}`, `style-src 'unsafe-inline' ${web}`, `img-src data: blob: ${self} ${web}`, `media-src data: blob: ${self} ${web}`,
    `font-src data: ${web}`, `connect-src ${or(web + ' ' + ws)}`, `frame-src ${or(web)}`, 'worker-src blob:', "form-action 'none'", "base-uri 'none'"].join('; ');
}

// Create (no id) or update (id) a widget. Only the fields that are passed change.
export async function upsertWidget(bot, a) {
  const d = D();
  let w = a.id ? getWidget(String(a.id)) : null;
  if (a.id && !w) throw new Error(`no widget with id ${a.id} — call the dashboard tool with op "list" to see the ids`);
  if (!w) {
    if (!a.html && !a.ui) throw new Error('a new widget needs "ui" (preferred) or "html"');
    if (d.widgets.length >= MAX_WIDGETS) throw new Error('the dashboard is full — remove a widget first');
    w = { id: uid(8), botId: bot.id, title: 'Widget', size: 'small', createdAt: Date.now(), updatedAt: 0, v: 0 };
    d.widgets.push(w);
  }
  if (a.title) w.title = String(a.title).slice(0, 80);
  if (a.size) { if (!SIZES.includes(a.size)) throw new Error('size must be one of ' + SIZES.join(', ')); w.size = a.size; }
  if (a.ui != null && String(a.ui).trim()) { // the built-in interface language: drawn natively, tappable on the phone's home screen too
    const src = String(a.ui).replace(/^\s*```ui[^\n]*\n/, '').replace(/\n```\s*$/, ''); if (src.length > 60000) throw new Error('ui is too large');
    const bad = witui.check(src); if (bad.length) throw new Error(bad.join('; '));
    writeAtomic(file(w.id, 'ui'), src, { mode: 0o644 }); fs.rmSync(file(w.id, 'html'), { force: true });
  } else if (a.html != null) fs.rmSync(file(w.id, 'ui'), { force: true });
  if (a.html != null && !(a.ui != null && String(a.ui).trim())) { const s = String(a.html); if (s.length > MAX_HTML) throw new Error('html is too large (max 300 KB)'); writeAtomic(file(w.id, 'html'), s, { mode: 0o644 }); }
  if (a.data !== undefined) {
    let v = a.data; if (typeof v === 'string') { try { v = JSON.parse(v); } catch {} }
    const s = JSON.stringify(v ?? null); if (s.length > MAX_DATA) throw new Error('data is too large (max 200 KB)');
    writeAtomic(file(w.id, 'json'), s, { mode: 0o644 });
  }
  if (a.glance !== undefined) { const g = cleanGlance(a.glance); if (g.length) w.glance = g; else delete w.glance; }
  if (typeof a.watch === 'boolean') w.watch = a.watch;
  if (a.refresh_minutes !== undefined) {
    const m = Math.round(Number(a.refresh_minutes) || 0);
    w.refresh = m > 0 ? { minutes: Math.max(5, m), prompt: String(a.refresh_prompt || w.refresh?.prompt || '').slice(0, 2000) } : null;
    await syncRefresh(w);
  } else if (a.refresh_prompt && w.refresh) { w.refresh.prompt = String(a.refresh_prompt).slice(0, 2000); await syncRefresh(w); }
  // the sites it may reach: the ones it had, the ones written in it now, and the ones the bot declared (agent.mjs asked the owner about the new ones)
  if (a.hosts !== undefined) w.declared = hostsOf({ hosts: a.hosts });
  w.hosts = [...new Set([...(Array.isArray(w.hosts) ? w.hosts : []), ...hostsOf({ ...widgetSource(w.id), hosts: w.declared })])].slice(0, 80);
  w.updatedAt = Date.now(); w.v = (w.v || 0) + 1;
  changed();
  return w;
}

export async function patchWidget(id, b) {
  const d = D(); const w = getWidget(id); if (!w) return null;
  if (SIZES.includes(b.size)) w.size = b.size;
  if (typeof b.title === 'string' && b.title.trim()) w.title = b.title.trim().slice(0, 80);
  if (typeof b.watch === 'boolean') w.watch = b.watch;
  if (b.move) { const i = d.widgets.indexOf(w), j = b.move === 'first' ? 0 : Math.max(0, Math.min(d.widgets.length - 1, i + (b.move === 'back' ? -1 : 1))); d.widgets.splice(i, 1); d.widgets.splice(j, 0, w); }
  if (Array.isArray(b.order)) d.widgets.sort((x, y) => (b.order.indexOf(x.id) + 1 || 1e6) - (b.order.indexOf(y.id) + 1 || 1e6));
  if (b.refresh_minutes !== undefined) { const m = Math.round(Number(b.refresh_minutes) || 0); w.refresh = m > 0 ? { minutes: Math.max(5, m), prompt: w.refresh?.prompt || '' } : null; await syncRefresh(w); }
  changed();
  return w;
}

export async function removeWidget(id) {
  const d = D(); const w = getWidget(id); if (!w) return false;
  d.widgets = d.widgets.filter((x) => x.id !== id);
  for (const e of ['html', 'json', 'ui']) fs.rmSync(file(id, e), { force: true });
  const r = state.routines.find((x) => x.widgetId === id); if (r) (await import('./routines.mjs')).deleteRoutine(r.id);
  changed();
  return true;
}

export async function refreshWidget(id) {
  const r = state.routines.find((x) => x.widgetId === id); if (!r) return false;
  (await import('./routines.mjs')).runRoutine(r, '', { manual: true });
  return true;
}

export function suggest(bot, a) {
  const d = D();
  const actions = (Array.isArray(a.actions) ? a.actions : []).filter((x) => x?.label && x?.prompt).slice(0, 3).map((x) => ({ label: String(x.label).slice(0, 40), prompt: String(x.prompt).slice(0, 2000) }));
  if (!String(a.title || '').trim()) throw new Error('title is required');
  let s = a.id ? d.suggestions.find((x) => x.id === a.id) : null;
  if (!s) { s = { id: uid(8), botId: bot.id }; d.suggestions.unshift(s); }
  Object.assign(s, { title: String(a.title).slice(0, 120), text: String(a.text || '').slice(0, 600), actions, priority: a.priority === 'high' ? 'high' : 'normal', ts: Date.now() });
  d.suggestions = d.suggestions.slice(0, MAX_SUGGESTIONS);
  changed();
  return s;
}
export const getSuggestion = (id) => D().suggestions.find((s) => s.id === id);
export function removeSuggestion(id) { const d = D(); const n = d.suggestions.length; d.suggestions = d.suggestions.filter((s) => s.id !== id); if (d.suggestions.length !== n) changed(); return d.suggestions.length !== n; }

export async function removeBot(botId) {
  const d = D();
  for (const w of d.widgets.filter((x) => x.botId === botId)) await removeWidget(w.id);
  for (const e of W().filter((x) => x.botId === botId)) await removeWatchElement(e.id);
  d.suggestions = d.suggestions.filter((s) => s.botId !== botId);
  changed();
}

// ---- rendering: the widget page that runs inside a sandboxed iframe on the dashboard
const THEMES = {
  dark: { tx: '#f2f2f3', tx2: '#a3a3ab', tx3: '#6d6d76', card: '#111113', card2: '#18181b', line: '#2f2f35', scheme: 'dark' },
  light: { tx: '#17171a', tx2: '#5c5c68', tx3: '#8c8c98', card: '#ffffff', card2: '#ececef', line: '#d2d2d9', scheme: 'light' },
};
export function renderWidget(id, { theme, accent, lang } = {}) {
  const w = getWidget(id); if (!w) return null;
  const { html, data, ui } = widgetSource(id);
  const t = THEMES[theme === 'light' ? 'light' : 'dark'];
  const acc = /^#[0-9a-f]{3,8}$/i.test(accent || '') ? accent : '#d97757';
  const l = lang === 'en' ? 'en' : 'he';
  const safeJson = (s) => s.replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, '');
  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>:root{color-scheme:${t.scheme};--tx:${t.tx};--tx2:${t.tx2};--tx3:${t.tx3};--card:${t.card};--card2:${t.card2};--line:${t.line};--acc:${acc};--ok:#4cc38a;--warn:#e5b454;--bad:#ef6b6b;--blue:#6c8eef}
*{box-sizing:border-box}html,body{margin:0;height:100%;background:transparent}
body{padding:4px 14px 14px;color:var(--tx);font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Hebrew",sans-serif;overflow:auto;scrollbar-width:thin}
a{color:var(--acc)}button{font:inherit;color:inherit;cursor:pointer;background:var(--card2);border:1px solid var(--line);border-radius:10px;padding:6px 12px}
button:hover{border-color:var(--acc)}h1,h2,h3{margin:0 0 6px}table{border-collapse:collapse;width:100%}td,th{padding:4px 6px;text-align:start}</style>
<script>window.DATA=${safeJson(data || 'null')};window.WIDGET=${safeJson(JSON.stringify({ id: w.id, title: w.title, size: w.size, lang: l, theme: t.scheme, updated: w.updatedAt }))};
window.cb=(function(){var o='*';try{o=new URL(location.href).origin}catch(e){}function post(m){parent.postMessage(m,o)}
return{ask:function(p){post({cb:'ask',id:WIDGET.id,prompt:String(p)})},open:function(u){var x='';try{x=new URL(String(u),location.href).href}catch(e){}if(/^(https?|mailto|tel):/i.test(x))post({cb:'open',id:WIDGET.id,url:x})}}})();
window.open=function(u){cb.open(u);return null};
window.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a||e.defaultPrevented||!/^(https?|mailto|tel):/i.test(a.href))return;try{if(new URL(a.href).origin===location.origin&&!a.target)return}catch(x){}e.preventDefault();cb.open(a.href)});</script>`;
  if (ui) { // a widget written in the interface language carries the runtime inside the page (the sandbox cannot load it from the app)
    const rt = witui.runtime();
    return `<!doctype html><html lang="${l}" dir="${l === 'he' ? 'rtl' : 'ltr'}" data-theme="${t.scheme}"><head>${head}<style>${rt.css}\nbody{padding:2px 12px 12px;scrollbar-width:none}body::-webkit-scrollbar{display:none}</style></head><body>
<script>${rt.js.replace(/<\/script/gi, '<\\/script')}</script>
<script>(function(){var el=WitUI.render(${safeJson(JSON.stringify(ui))},{data:window.DATA,dir:"${l === 'he' ? 'rtl' : 'ltr'}",lang:"${l}",fresh:!/[?&]still=1/.test(location.search),compact:${w.size === 'small' || w.size === 'wide'},onAction:function(a){if(a.type==='say')cb.ask(a.value);if(a.type==='open'){cb.open(a.value);return true}}});
el.classList.add('wu-page');document.body.appendChild(el);
// a widget has the room its tile gives it: when the content is a little too tall it is scaled down to fit instead of scrolling
function fit(){el.style.zoom='';var room=window.innerHeight-14,h=el.scrollHeight;if(h>room&&room>60)el.style.zoom=Math.max(.66,room/h).toFixed(3);}
fit();window.addEventListener('resize',fit);setTimeout(fit,400);
window.__witHits=function(){fit();return JSON.stringify(WitUI.hits(el));};})();</script></body></html>`;
  }
  if (/<head[\s>]/i.test(html)) return html.replace(/<head([^>]*)>/i, (m) => m + head);
  if (/<html[\s>]/i.test(html)) return html.replace(/<html([^>]*)>/i, (m) => m + '<head>' + head + '</head>');
  return `<!doctype html><html lang="${l}" dir="${l === 'he' ? 'rtl' : 'ltr'}"><head>${head}</head><body>${html}</body></html>`;
}
