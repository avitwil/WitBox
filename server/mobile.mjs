// Small, stable views of the team for the places that are not the web app: the home-screen widgets of the Android
// app and the watch app (which talks through the phone). They draw natively, so everything they need comes ready:
// the face of each bot as a path, the dashboard as plain fields, and a conversation as "ask, then wait for the answer".
import { flatten, watchCards, widgetCards } from './witui.mjs';
import { state, bus, messages, getBot } from './store.mjs';
import * as agent from './agent.mjs';
import * as dash from './dashboard.mjs';
import * as devices from './devices.mjs';
import * as update from './update.mjs';

// ---- bot faces (the same shapes the web app draws; see web/ui.js)
const wavy = (n, amp, r = 41, rot = 0) => { let d = ''; for (let i = 0; i < 72; i++) { const t = (i / 72) * Math.PI * 2; const rr = r + amp * Math.cos(n * t + rot); d += (i ? 'L' : 'M') + (50 + rr * Math.sin(t)).toFixed(1) + ' ' + (50 - rr * Math.cos(t)).toFixed(1); } return d + 'z'; };
const SHAPES = [
  ['circle', 'M50 6a44 44 0 1 0 0 88a44 44 0 1 0 0-88z'], ['squircle', 'M50 6C84 6 94 16 94 50S84 94 50 94 6 84 6 50 16 6 50 6z'],
  ['flower', wavy(8, 4.5)], ['star', wavy(5, 7, 40)], ['clover', wavy(4, 6.5, 40, Math.PI)],
  ['pick', 'M50 8C63 8 93 60 89 77S65 94 50 94 15 93 11 77 37 8 50 8z'], ['blob', 'M53 6C77 4 97 25 93 51S77 96 49 94 7 81 6 54 27 8 53 6z'], ['egg', 'M50 5C73 5 90 31 90 57S72 95 50 95 10 83 10 57 27 5 50 5z'],
];
const hashOf = (s) => { let x = 7; for (const c of String(s || '')) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x; };
const dark = (hex) => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return false; const n = parseInt(m[1], 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 < 0.3; };
const tone = (hex, t) => { const n = parseInt(hex.slice(1), 16), to = t > 0 ? 255 : 0, k = Math.abs(t); return '#' + [n >> 16, (n >> 8) & 255, n & 255].map((c) => Math.round(c + (to - c) * k).toString(16).padStart(2, '0')).join(''); };
/** The bot's face as a still SVG picture, shaded as in the web app (web/ui.js avatar()): for places that cannot run the app's own drawing, such as the chat sidebar on the bot's desktop. */
export function faceSvg(bot) {
  const f = face(bot), [gx, gy] = f.gaze;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-7 -7 114 114"><defs>` +
    `<radialGradient id="b" cx="34%" cy="26%" r="82%"><stop offset="0" stop-color="${tone(f.color, 0.38)}"/><stop offset=".45" stop-color="${f.color}"/><stop offset="1" stop-color="${tone(f.color, -0.42)}"/></radialGradient>` +
    `<radialGradient id="h" cx="33%" cy="22%" r="36%"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>` +
    `<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".3"/></linearGradient>` +
    `<radialGradient id="g"><stop offset="0" stop-color="#000" stop-opacity=".5"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient></defs>` +
    `<ellipse cx="50" cy="99" rx="34" ry="6.5" fill="url(#g)"/><path d="${f.path}" fill="url(#b)"/><path d="${f.path}" fill="url(#s)"/><path d="${f.path}" fill="url(#h)"/>` +
    `<g transform="translate(${gx} ${gy})" fill="${f.eye}"><rect x="35" y="36.5" width="8" height="19" rx="4" transform="rotate(-20 39 46)"/><rect x="55" y="34" width="10" height="24" rx="5" transform="rotate(-20 60 46)"/></g></svg>`;
}
function face(bot) {
  const i = SHAPES.findIndex((q) => q[0] === bot.shape), h = hashOf(bot.id || bot.name);
  const color = /^#[0-9a-f]{6}$/i.test(bot.color || '') ? bot.color : '#d97757';
  return { color, path: SHAPES[i >= 0 ? i : h % SHAPES.length][1], eye: dark(color) ? '#ffffff' : '#17171a', gaze: [[5, -5], [0, -3], [-4, -4], [4, -1], [0, -6]][h % 5] };
}

const textOf = (m) => (m?.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
// what a small screen can show of a reply: no markdown marks, no code fences
export const plain = (s) => flatten(s).replace(/```[\s\S]*?```/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^\s{0,3}#{1,6}\s+/gm, '').replace(/(\*\*|__|`)/g, '').replace(/^\s*[-*]\s+/gm, '• ').replace(/\n{3,}/g, '\n\n').trim();

export function summary() {
  const s = state.settings, mainId = s.mainBotId || state.bots[0]?.id || '';
  const d = dash.publicState();
  const name = (id) => getBot(id)?.name || '';
  const bots = state.bots.filter((b) => !b.hidden).map((b) => {
    const last = [...messages(b.id)].reverse().find((m) => m.role === 'assistant' && m.status !== 'streaming' && textOf(m));
    return { id: b.id, name: b.name, title: b.title || '', main: b.id === mainId, status: agent.botStatus(b.id) || '', unread: b.unread || 0, lastActivity: b.lastActivity || 0, last: plain(textOf(last)).slice(0, 400), ...face(b) };
  }).sort((a, b) => (b.main - a.main) || (b.lastActivity - a.lastActivity));
  return {
    lang: s.language === 'en' ? 'en' : 'he', user: s.userName || '', mainId, bots,
    suggestions: d.suggestions.slice(0, 6).map((x) => ({ id: x.id, botId: x.botId, bot: name(x.botId), title: x.title, text: x.text, priority: x.priority, ts: x.ts })),
    // hosts: the sites this widget may reach (dashboard.mjs); a link on the home-screen widget opens only one of them
    widgets: d.widgets.map((w) => ({ id: w.id, title: w.title, size: w.size, botId: w.botId, bot: name(w.botId), v: w.v || 0, updated: w.updatedAt, hosts: (() => { try { const full = dash.getWidget(w.id); return full ? dash.widgetHosts(full) : []; } catch { return []; } })() })),
    unread: state.bots.reduce((n, b) => n + (b.hidden ? 0 : b.unread || 0), 0),
  };
}

// What the watch shows outside a conversation (its tiles and watch faces): the summary, and every dashboard widget as
// the short flat list a round screen can draw (witui.mjs, widgetCards). A widget written as a web page has no such
// list: it comes with its title only.
// The watch app this server serves, for a watch to compare itself with: its version, where the package is and its
// checksum; updateAt is when the owner last asked, from any interface, to bring the watch up to date (0 = never).
function watchApp() {
  const u = update.status(), f = u.apps?.['WitBox-wear.apk'];
  return f ? { version: u.current, sha256: f.sha256, size: f.size, release: u.release ? u.release + 'WitBox-wear.apk' : '', updateAt: Number(state.settings.watchUpdateAt) || 0 } : null;
}
export function watch() {
  const sum = summary();
  // the widgets the owner keeps on the watch (all, until one is switched off), each at a glance (dashboard.mjs, glanceOf)
  const widgets = dash.publicState().widgets.filter((w) => w.watch !== false).map((w) => {
    let cards = [], glance = [];
    try { const src = dash.widgetSource(w.id); let data = null; try { data = JSON.parse(src.data); } catch {} cards = widgetCards(src.ui, data).filter((c) => c.t !== 'button').slice(0, 6); } catch {}
    try { glance = dash.glanceOf(w, cards); } catch {}
    return { id: w.id, title: w.title, bot: getBot(w.botId)?.name || '', botId: w.botId, updated: w.updatedAt, glance, cards };
  });
  const order = state.bots.map((b) => b.id);
  // what the owner asked to see on the watch that is not a widget (dashboard.mjs, watch elements): they come first
  const elements = dash.watchElements().map((e) => ({ id: e.id, label: e.label, value: e.value, icon: e.icon, max: e.max, bot: getBot(e.botId)?.name || '' }));
  // the watch face the owner chose (dashboard.mjs): its style and colour, and what each place around the clock says
  const wf = dash.watchFace(); let face = null;
  if (wf.on) {
    const pct = (e) => { const v = parseFloat(String(e.value).replace(/[^0-9.\-]/g, '')); return e.max > 0 && !isNaN(v) ? Math.round(Math.max(0, Math.min(100, (v / e.max) * 100))) + '%' : e.value; };
    const of = (id) => { const e = elements.find((x) => x.id === id); if (e) return { value: pct(e), label: e.label, icon: e.icon }; const w = widgets.find((x) => x.id === id); const g = w?.glance?.[0]; return g ? { value: g.value, label: g.label || w.title } : null; };
    face = { style: wf.style, color: wf.color, items: wf.slots.some(Boolean) ? [0, 1, 2, 3].map((i) => (wf.slots[i] ? of(wf.slots[i]) : null)) : null };
  }
  return { lang: sum.lang, user: sum.user, mainId: sum.mainId, unread: sum.unread, ts: Date.now(), elements, face, settings: dash.watchSettings(), app: watchApp(),
    // the bots in their own fixed order (the main one first), not by last activity: each has a tile of its own on the watch
    bots: sum.bots.map((b) => ({ ...b, last: b.last.slice(0, 160) })).sort((a, b) => (b.main - a.main) || (order.indexOf(a.id) - order.indexOf(b.id))), suggestions: sum.suggestions.slice(0, 4), widgets };
}

// ---- ask a bot and wait for the answer, for clients that cannot keep a socket open (a widget, a watch)
const asks = new Map(); // askId -> { botId, done, text, error, ts }
const sweep = () => { const now = Date.now(); for (const [k, v] of asks) if (now - v.ts > 30 * 60000) asks.delete(k); };
export function ask(bot, text, { voice = true, from = 'phone' } = {}) {
  sweep();
  const id = Math.random().toString(36).slice(2, 12) + Date.now().toString(36), a = { botId: bot.id, done: false, text: '', error: '', ts: Date.now() };
  asks.set(id, a);
  const where = from === 'watch' ? 'spoke this to you through their smartwatch; the answer is shown on the tiny watch screen and may be read aloud, so keep it to one to three short plain sentences without markdown, lists or links. When numbers, a short list or a choice would help, you may add ONE small ui block after the sentence, using only these elements, at most 6 lines: stat, kv, progress, item, note, chart bar, btn with say= (at most 3). The watch draws them natively; the sentence is what gets read aloud' : 'sent this from the WitBox widget on their phone\'s home screen; the answer is shown in a small widget, so keep it short and plain (no markdown tables or long lists)';
  agent.sendMessage(bot, text, { source: 'chat', voice: !!voice, promptExtra: `\n\n[The user ${where}. If the full answer is long, give the gist and say the details are in the chat.]` })
    .then((r) => { a.text = plain(r?.text || ''); a.cards = from === 'watch' ? watchCards(r?.text || '') : []; a.done = true; a.ts = Date.now(); bus.emit('ask:' + id); })
    .catch((e) => { a.error = String(e?.message || e).slice(0, 300); a.done = true; a.ts = Date.now(); bus.emit('ask:' + id); });
  return id;
}
// The conversation with a bot as a watch can show it: the words only, newest last, a page at a time (the watch keeps
// none of it: it asks again every time the bot is opened). before: the ts of the oldest message already shown.
export function history(botId, { before = 0, limit = 30 } = {}) {
  const all = messages(botId).filter((m) => (m.role === 'user' || m.role === 'assistant') && textOf(m));
  const upTo = before > 0 ? all.filter((m) => (m.ts || 0) < before) : all;
  const n = Math.max(1, Math.min(60, limit | 0 || 30)), page = upTo.slice(-n);
  return { more: upTo.length > page.length, messages: page.map((m) => ({ role: m.role === 'user' ? 'user' : 'bot', ts: m.ts || 0, text: plain(textOf(m)).slice(0, 1200) })) };
}
// What a watch that was away missed: the notifications after `since`, oldest first (it checks every quarter of an
// hour when its phone is not there to pass them on). now: the time to ask from next.
export function inboxSince(since = 0) {
  const now = Date.now();
  const list = state.inbox.filter((n) => n.type === 'notification' && n.ts > since && n.ts > now - 24 * 3600e3).slice(0, 20).reverse();
  return { now, notifications: list.map((n) => ({ id: n.id, botId: n.botId || '', bot: n.botName || '', title: String(n.title || '').slice(0, 120), body: plain(String(n.body || '')).slice(0, 300), ts: n.ts })) };
}
// Long poll: resolves when the answer is ready or after `wait` ms, with what there is so far.
export async function reply(id, wait = 25000) {
  const a = asks.get(id); if (!a) return null;
  if (!a.done) await new Promise((res) => { const t = setTimeout(done, Math.max(0, Math.min(55000, wait))); function done() { clearTimeout(t); bus.off('ask:' + id, done); res(); } bus.once('ask:' + id, done); });
  const msgs = messages(a.botId), m = msgs[msgs.length - 1];
  const waiting = !a.done && (m?.blocks || []).some((b) => (b.type === 'approval' || b.type === 'secret' || b.type === 'takeover') && b.status === 'pending');
  return { done: a.done, text: a.done ? a.text : plain(textOf(m?.role === 'assistant' ? m : null)).slice(0, 2000), error: a.error || undefined, status: agent.botStatus(a.botId) || '', approval: waiting || undefined, cards: a.done && a.cards?.length ? a.cards : undefined };
}

// ---- tell the phones that something they show has changed (they then fetch the summary again)
let timer = null, last = 0;
function changed() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; last = Date.now(); devices.pushAll({ type: 'changed', ts: last }); }, Math.max(300, 4000 - (Date.now() - last)));
}
export function start() {
  bus.on('event', (e) => { if (e.type === 'dashboard' || e.type === 'bots' || e.type === 'status' || e.type === 'notification') changed(); });
}
