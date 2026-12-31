// WitBox web UI — shell, sidebar, chat.
import { S, T, h, icon, ibtn, api, post, patch, del, toast, modal, confirmDlg, promptDlg, popMenu, onMenu, fmtTime, fmtSize, avatar, mdEl, plainEl, native, esc, statusText, applyPrefs, canPinWidgets, pinWidget } from './ui.js';
import { syncDetails, toggleDetails, detailsShown } from './details.js';
import { openComputer, openArtifact, openFile, closePanel, panelState, onDesktopEvent } from './panel.js';
import * as V from './views.js';
import * as Dash from './dashboard.js';
import * as Upd from './update.js';
import * as Prov from './providers.js';
import * as MyPc from './mypc.js';
import { liveBtn, liveSync } from './live.js';
import { startDictation, stopDictation, voiceMode, dictating } from './voice.js';

const $app = document.getElementById('app'), $side = document.getElementById('sidebar'), $main = document.getElementById('main');
const msgs = new Map();      // botId -> [messages]
const loaded = new Set();
export const statusOf = (id) => S.bots.find((b) => b.id === id)?.status || null;
export const botById = (id) => S.bots.find((b) => b.id === id);
let route = { name: 'home' };
let filter = '';

// ---------------------------------------------------------------- data
async function refresh() {
  const st = await api('/state');
  if (st.setup?.pending && location.pathname !== '/setup') { location.replace('/setup'); return new Promise(() => {}); } // a fresh install: first the setup wizard, which creates the main bot
  Object.assign(S, st);
  if (!localStorage.cbLang && st.settings.language) S.lang = st.settings.language;
  document.documentElement.lang = S.lang; document.documentElement.dir = S.lang === 'he' ? 'rtl' : 'ltr';
  renderRecovery();
}
// Damaged data files (server/persist.mjs): a banner over the app until the owner acts — what happened, what was loaded,
// where the damaged file is, and the choices. A file in recovery blocks every change until it is resolved.
function renderRecovery() {
  let el = document.getElementById('recovery');
  const list = Array.isArray(S.recovery) ? S.recovery : [];
  if (!list.length) { el?.remove(); return; }
  if (!el) { el = h('div', { id: 'recovery', class: 'recovery', role: 'alert' }); document.body.prepend(el); }
  const when = (t) => (t ? new Date(t).toLocaleString(S.lang === 'he' ? 'he-IL' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '');
  const act = (it, action) => async () => {
    if (action === 'fresh' && !(await confirmDlg(T(`להתחיל את ${it.file} מחדש? מה שהיה בו לא ייטען (הקובץ הפגום נשאר שמור בשם ${it.copy || '—'}).`, `Start ${it.file} fresh? What it held is not loaded (the damaged file stays kept as ${it.copy || '—'}).`)))) return;
    try { const r = await post('/recovery', { id: it.id, action }); if (r.restarting) toast(T('הקובץ תקין. השרת עולה מחדש…', 'The file reads well. The server is restarting…')); S.recovery = r.issues; renderRecovery(); if (action === 'fresh') { await refresh(); render(); } } catch (e) { toast(e.message); }
  };
  el.replaceChildren(...list.map((it) => {
    const file = h('bdi', { dir: 'ltr' }, it.file), copy = it.copy ? h('bdi', { dir: 'ltr', class: 'path' }, it.copy) : null;
    const text = {
      restored: [T('נפגם — נטען הגיבוי מ-', 'was damaged — loaded the backup from ') + when(it.fromAt) + '.', T(' שינויים מאוחרים יותר חסרים. הקובץ הפגום נשמר בשם ', ' Later changes are missing. The damaged file is kept as ')],
      recovery: [T('לא ניתן לקרוא ואין גיבוי תקין — WitBox במצב שחזור ושום דבר לא נשמר עליו.', 'could not be read and no backup works — WitBox is in recovery and saves nothing over it.'), T(' הקובץ הפגום: ', ' The damaged file: ')],
      repaired: [T('הכיל רשומות פגומות שהושמטו: ', 'had damaged entries that were left out: ') + (it.detail || ''), T('. הקובץ כפי שהיה נשמר בשם ', '. The file as it was is kept as ')],
      'missing-key': [T('מפתח הכספת חסר או פגום — סיסמאות ומפתחות API שמורים לא נפתחים.', 'The vault key is missing or damaged — saved passwords and API keys cannot be opened.'), ''],
      reset: [T('לא ניתן היה לקרוא; התחלנו בלעדיו.', 'could not be read; started without it.'), T(' הקובץ הפגום: ', ' The damaged file: ')],
    }[it.kind] || [it.error || '', ''];
    const btns = it.frozen
      ? [h('button', { class: 'btn sm primary', onclick: act(it, 'reload') }, T('החזרתי את הקובץ — טען מחדש', 'I put the file back — reload')), h('button', { class: 'btn sm', onclick: act(it, 'fresh') }, T('להתחיל מחדש', 'Start fresh'))]
      : [h('button', { class: 'btn sm', onclick: act(it, 'dismiss') }, T('הבנתי', 'Got it'))];
    return h('div', { class: 'recov ' + (it.frozen ? 'bad' : 'warn') }, h('span', { class: 'grow' }, '⚠ ', h('b', {}, file), ' ', text[0], copy ? text[1] : '', copy), ...btns);
  }));
}
function connect() {
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws/ui');
  ws.onmessage = (e) => onEvent(JSON.parse(e.data));
  ws.onclose = () => setTimeout(async () => { try { await refresh(); render(); if (panelState.kind === 'computer') onDesktopEvent(panelState.botId); if (route.name === 'bot') { loaded.delete(route.id); await loadMsgs(route.id); renderMsgList(); } } catch {} connect(); }, 1500);
}
let refreshT = null;
const softRefresh = () => { clearTimeout(refreshT); refreshT = setTimeout(async () => { await refresh(); renderSidebar(); if (route.name !== 'bot') renderMain(); else { if (!botById(route.id)) return go('#/'); renderChatHead(); syncDetails(botById(route.id)); } }, 120); };

// Providers changed (here or on another device): the model lists everywhere come from the state. The providers screen
// repaints itself, so it is not rebuilt (it would lose its scroll position).
let provT = null;
const provSync = () => { clearTimeout(provT); provT = setTimeout(async () => { try { await refresh(); } catch { return; } renderSidebar(); if (route.name === 'bot') { if (!botById(route.id)) return go('#/'); renderChatHead(); syncDetails(botById(route.id)); } else if (route.name !== 'settings' || route.arg !== 'providers') renderMain(); }, 150); };
window.addEventListener('cb-providers', provSync);

function onEvent(e) {
  switch (e.type) {
    case 'desk-voice': { // the 🎤 button of the chat sidebar inside the bot's desktop: the microphone is here, in the app that shows that desktop
      const b = botById(e.botId); if (b && panelState.kind === 'computer' && panelState.botId === e.botId && !document.querySelector('.voice')) voiceMode(b);
      break;
    }
    case 'message': {
      if (!e.message || typeof e.message !== 'object') break;
      const arr = msgs.get(e.botId) || msgs.set(e.botId, []).get(e.botId);
      const i = arr.findIndex((m) => m.id === e.message.id);
      if (i >= 0) arr[i] = e.message; else arr.push(e.message);
      if (route.name === 'bot' && route.id === e.botId) upsertMsg(e.message, i < 0);
      else if (i < 0 && e.message.role === 'assistant') { const b = botById(e.botId); if (b) b.unread = (b.unread || 0) + 0; }
      const b = botById(e.botId); if (b) { b.lastActivity = Date.now(); b._pv = preview(e.message); renderSidebarSoon(); }
      if (e.message.role === 'assistant') window.dispatchEvent(new CustomEvent('cb-stream', { detail: { botId: e.botId, message: e.message } }));
      if (e.message.role === 'assistant' && e.message.status === 'done') window.dispatchEvent(new CustomEvent('cb-reply', { detail: { botId: e.botId, message: e.message } }));
      break;
    }
    case 'claude': S.claude = e.claude; if (route.name === 'settings') renderMain(); break;
    case 'providers': Prov.loadProviders(); provSync(); break;
    case 'recovery': S.recovery = e.issues; renderRecovery(); break;
    case 'update': S.update = e.update; window.dispatchEvent(new CustomEvent('cb-update')); break;
    case 'mesh': window.dispatchEvent(new CustomEvent('cb-mesh')); break; // WitMesh agents linked to this server changed (web/mesh.js)
    case 'net': window.dispatchEvent(new CustomEvent('cb-net', { detail: e.net })); break; // the built-in network changed state (web/net.js)
    case 'status': { const b = botById(e.botId); if (b) { const was = b.status; b.status = e.status; b.statusText = e.statusText || e.detail || ''; b.waitingFor = e.waitingFor || e.provider || ''; if (e.status !== was) b._since = Date.now(); if (was && !e.status) { b._doneAt = Date.now(); setTimeout(() => { renderSidebar(); if (route.name === 'bot' && route.id === b.id) renderChatHead(); }, 2700); } renderSidebarSoon(); if (route.name === 'dashboard') Dash.update(); if (route.name === 'bot' && route.id === e.botId) { renderStatus(); if (was !== e.status) renderChatHead(); } } break; }
    case 'job': { const b = botById(e.botId); if (b) { b.job = e.job; window.dispatchEvent(new CustomEvent('cb-job', { detail: { botId: e.botId, job: e.job } })); } break; } // the background task of a voice conversation (voice.js)
    case 'cleared': msgs.set(e.botId, []); if (route.name === 'bot' && route.id === e.botId) renderChat(); break;
    case 'desktop': { const b = botById(e.botId); if (b) b.desktop = e.desktop; else if (e.botId === 'admin') S.adminDesktop = e.desktop; onDesktopEvent(e.botId, e.desktop); if (route.name === 'bot' && route.id === e.botId) syncDetails(botById(route.id)); break; }
    case 'notification': S.inbox.unshift(e.notification); renderSidebarSoon(); webNotify(e.notification); if (route.name === 'inbox') renderMain(); break;
    case 'learning': { const b = botById(e.botId); if (b) { b._learning = e.on; if (route.name === 'bot' && route.id === e.botId) renderStatus(); } break; }
    case 'bots': case 'routines': case 'settings': case 'devices': case 'inbox': case 'dashboard': softRefresh(); break;
    case 'bugs': window.dispatchEvent(new CustomEvent('cb-bugs', { detail: e })); break; // bug reports changed (web/bugs.js redraws its tab)
    case 'brain': case 'skills': if (route.name === 'brain') V.brainChanged?.(); break;
    case 'live': S.live = e.live; liveSync(); if (route.name === 'bot') renderChatHead(); break; // WitBox Live: a computer connected, started or stopped
    case 'mypc': S.mypc = e.mypc; MyPc.onMypcEvent(); renderSidebarSoon(); if (route.name === 'dashboard') Dash.update(); break;
  }
}
function webNotify(n) {
  if (native.available) return; // native apps show OS notifications themselves
  toast(`${n.botName}: ${n.title}`, 5000);
  if (document.hidden && window.Notification?.permission === 'granted') { const x = new Notification(`${n.botName} — ${n.title}`, { body: n.body, icon: '/assets/icon-192.png' }); x.onclick = () => { window.focus(); location.hash = n.url.replace(/^\/#/, '#'); }; }
}
const preview = (m) => { try { return preview0(m); } catch { return ''; } }; // a message that cannot be summarised never breaks the sidebar
const preview0 = (m) => { const t = (window.WitUI ? window.WitUI.flatten : String)((Array.isArray(m.blocks) ? m.blocks : []).filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join(' ')).replace(/\s+/g, ' ').trim(); if (t) return (m.role === 'user' ? T('את/ה: ', 'You: ') : '') + t.slice(0, 80); const last = (m.blocks || []).at(-1); return last?.type === 'tool' ? T('עובד…', 'Working…') : last?.type === 'artifact' ? '▣ ' + last.title : last?.type === 'file' ? '📎 ' + last.name : ''; };
async function loadMsgs(id) {
  if (loaded.has(id)) return;
  const r = await api(`/bots/${id}/messages?limit=120`);
  msgs.set(id, (Array.isArray(r.messages) ? r.messages : []).filter((m) => m && typeof m === 'object')); loaded.add(id);
}

// ---------------------------------------------------------------- router
export function go(hash) { if (location.hash === hash) onRoute(); else location.hash = hash; }
function parse() {
  const p = location.hash.replace(/^#\/?/, '').split('/');
  if (p[0] === 'bot' && p[1]) return { name: 'bot', id: p[1] };
  if (p[0] === 'dashboard') return { name: 'dashboard' };
  if (['brain', 'routines', 'inbox', 'devices', 'settings', 'new', 'mypc'].includes(p[0])) return { name: p[0], arg: decodeURIComponent(p.slice(1).join('/')) };
  return { name: 'home' };
}
async function onRoute() {
  route = parse();
  if (route.name !== 'mypc' && MyPc.viewerOpen()) MyPc.closeViewer(); // left without choosing: the server counts it as sleep after a minute
  if (route.name === 'bot' && !botById(route.id)) route = { name: 'home' };
  if (route.name === 'home' && matchMedia('(min-width: 821px)').matches && botById(S.settings.mainBotId)) route = { name: 'bot', id: S.settings.mainBotId }; // desktop opens on the main bot
  $app.classList.toggle('in-main', route.name !== 'home');
  $app.classList.toggle('dash-mode', route.name === 'dashboard');
  if (panelState.kind && (route.name !== 'bot' || panelState.botId !== route.id) && panelState.botId !== 'admin') closePanel();
  renderSidebar();
  if (route.name === 'bot') {
    await loadMsgs(route.id);
    const b = botById(route.id); if (b?.unread) { b.unread = 0; patch(`/bots/${b.id}`, { unread: 0 }).catch(() => {}); renderSidebar(); }
  }
  applyPrefs(route.name === 'bot' ? botById(route.id)?.color || null : null);
  renderMain();
  syncDetails(route.name === 'bot' ? botById(route.id) : null);
}
window.addEventListener('hashchange', onRoute);

// ---------------------------------------------------------------- sidebar
let sbT = null; const renderSidebarSoon = () => { clearTimeout(sbT); sbT = setTimeout(renderSidebar, 60); };
const collapsed = () => { try { return { hidden: true, ...JSON.parse(localStorage.cbCollapsed || '{}') }; } catch { return { hidden: true }; } };
const toggleCollapsed = (k) => { const c = collapsed(); c[k] = !c[k]; localStorage.cbCollapsed = JSON.stringify(c); renderSidebar(); };
const saveBot = async (b, body) => { Object.assign(b, body); renderSidebar(); try { await patch('/bots/' + b.id, body); } catch (e) { toast(e.message); } };
const saveSettings = async (body) => { Object.assign(S.settings, body); renderSidebar(); syncDetails(route.name === 'bot' ? botById(route.id) : null); try { await patch('/settings', body); } catch (e) { toast(e.message); } };
const groupNames = () => [...new Set([...(S.settings.groups || []), ...S.bots.map((b) => b.group).filter(Boolean)])];

async function pickGroup(b) {
  const names = groupNames();
  const close = modal(h('div', { class: 'sheet', style: { width: 'min(420px,100%)' } }, h('div', { class: 'body' }, h('p', { style: { margin: '4px 0 10px', fontSize: '16px', fontWeight: 600 } }, T(`קבוצה עבור ${b.name}`, `Group for ${b.name}`)),
    ...names.map((n) => h('button', { class: 'menurow' + (b.group === n ? ' on' : ''), onclick: () => { close(); saveBot(b, { group: n }); } }, icon('folder'), h('span', { dir: 'auto' }, n))),
    b.group ? h('button', { class: 'menurow', onclick: () => { close(); saveBot(b, { group: '' }); } }, icon('x'), h('span', {}, T('הוצא מהקבוצה', 'Remove from group'))) : null,
    h('button', { class: 'menurow', onclick: async () => { close(); const n = await promptDlg(T('שם הקבוצה החדשה', 'New group name')); if (n) { await saveSettings({ groups: [...new Set([...(S.settings.groups || []), n])] }); saveBot(b, { group: n }); } } }, icon('plus'), h('span', {}, T('קבוצה חדשה…', 'New group…'))))));
}
function botMenu(b, x, y) {
  const isMain = S.settings.mainBotId === b.id;
  popMenu(x, y, [
    { icon: 'pin', label: b.pinned ? T('ביטול הצמדה', 'Unpin') : T('הצמד למעלה', 'Pin to top'), onclick: () => saveBot(b, { pinned: !b.pinned }) },
    { icon: 'star', label: isMain ? T('בטל בוט ראשי', 'Unset main bot') : T('הגדר כבוט ראשי', 'Set as main bot'), onclick: () => saveSettings({ mainBotId: isMain ? null : b.id }) },
    { icon: 'folder', label: T('העבר לקבוצה…', 'Move to group…'), onclick: () => pickGroup(b) },
    { icon: 'unread', label: T('סימון כלא נקרא', 'Mark as unread'), onclick: () => saveBot(b, { unread: Math.max(1, b.unread || 0) }) },
    null,
    { icon: 'gear', label: T('הגדרות הבוט', 'Bot settings'), onclick: () => V.botSettings(b) },
    canPinWidgets() ? { icon: 'pin', label: T('וידג׳ט שיחה במסך הבית', 'Talk widget on the home screen'), onclick: () => pinWidget({ kind: 'talk', botId: b.id }) } : false,
    { icon: b.hidden ? 'eye' : 'eyeoff', label: b.hidden ? T('החזר לסרגל הצד', 'Show in sidebar') : T('הסתרה מסרגל הצד', 'Hide from sidebar'), onclick: () => saveBot(b, { hidden: !b.hidden }) },
    { icon: 'trash', label: T('מחיקה', 'Delete'), danger: true, onclick: async () => { if (await confirmDlg(T(`למחוק את ${b.name} לצמיתות?`, `Delete ${b.name} permanently?`), T('מחק', 'Delete'), true)) { await del('/bots/' + b.id); if (route.name === 'bot' && route.id === b.id) go('#/'); } } },
  ].filter((x) => x !== false));
}
function groupMenu(name, x, y) {
  popMenu(x, y, [
    { icon: 'edit', label: T('שינוי שם', 'Rename'), onclick: async () => { const n = await promptDlg(T('שם הקבוצה', 'Group name'), name); if (!n || n === name) return; for (const b of S.bots.filter((q) => q.group === name)) saveBot(b, { group: n }); saveSettings({ groups: (S.settings.groups || []).map((g) => (g === name ? n : g)) }); } },
    { icon: 'trash', label: T('פירוק הקבוצה', 'Remove group'), danger: true, onclick: () => { for (const b of S.bots.filter((q) => q.group === name)) saveBot(b, { group: '' }); saveSettings({ groups: (S.settings.groups || []).filter((g) => g !== name) }); } },
  ]);
}
// "My computer" at the top of the main list: the owner's own desktop (web/mypc.js), with its state
function myPcRow() {
  const m = S.mypc, s = m.session?.state, inst = m.install?.state;
  const sub = inst === 'running' ? T(`מותקן… ${m.install.pct}%`, `Installing… ${m.install.pct}%`) : inst === 'failed' ? T('ההתקנה נכשלה', 'The installation failed') : s === 'open' ? T('פתוח', 'Open') : s === 'sleep' ? T('ישן', 'Asleep') : T('שולחן העבודה שלך', 'Your own desktop');
  return h('button', { class: 'botrow mypcrow' + (route.name === 'mypc' ? ' active' : ''), 'data-nav': 'mypc', onclick: () => go('#/mypc') },
    h('span', { class: 'mpico' + (s === 'open' ? ' on' : s === 'sleep' ? ' zz' : '') }, icon('mypc')),
    h('div', { class: 'meta' }, h('div', { class: 'nm' }, h('b', {}, T('המחשב שלי', 'My computer'))), h('div', { class: 'pv' }, sub)));
}
function renderSidebar() {
  const unread = S.inbox.filter((n) => n.ts > Number(localStorage.cbInboxSeen || 0)).length;
  const mainId = S.settings.mainBotId;
  const match = (b) => !filter || (b.name + ' ' + (b.title || '')).toLowerCase().includes(filter);
  const byAct = (a, b) => (b.lastActivity || 0) - (a.lastActivity || 0);
  const all = S.bots.filter(match);
  const isTop = (b) => !b.hidden && (b.id === mainId || b.pinned);
  const tiles = all.filter(isTop).sort((a, b) => (b.id === mainId) - (a.id === mainId) || byAct(a, b));
  const rest = all.filter((b) => !b.hidden && !isTop(b)).sort(byAct);
  const hidden = all.filter((b) => b.hidden).sort(byAct);
  const col = collapsed();
  const navBtn = (name, ic, label, badge) => h('button', { class: route.name === name ? 'active' : '', 'data-nav': name, onclick: () => go('#/' + name) }, icon(ic), h('span', {}, label), badge ? h('i', { class: 'badge' }, badge) : null);
  const keepFocus = document.activeElement?.id === 'botsearch';
  const active = (b) => (route.name === 'bot' && route.id === b.id ? ' active' : '');
  const row = (b) => onMenu(h('button', { class: 'botrow' + active(b), onclick: () => go('#/bot/' + b.id) },
    avatar(b, '', b.status || null),
    h('div', { class: 'meta' }, h('div', { class: 'nm' }, h('b', {}, b.name), b.proactive ? h('span', { class: 'tiny', title: T('פרואקטיבי', 'Proactive') }, '⚡') : null, h('time', {}, b.lastActivity ? fmtTime(b.lastActivity) : '')),
      h('div', { class: 'pv' }, b.status ? statusText(b.status) : (b._pv || b.title || b.description || ''))),
    b.unread ? h('i', { class: 'badge' }, b.unread) : null,
    h('span', { class: 'more', role: 'button', title: T('עוד', 'More'), onclick: (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); botMenu(b, r.left, r.bottom + 4); } }, icon('dots'))), (x, y) => botMenu(b, x, y));
  const tile = (b) => onMenu(h('button', { class: 'tile' + active(b), title: b.title || b.name, onclick: () => go('#/bot/' + b.id) },
    h('div', { class: 'tilewrap' }, avatar(b, 'xl', b.status || null), b.id === mainId ? h('i', { class: 'star', title: T('בוט ראשי', 'Main bot') }, '★') : null, b.unread ? h('i', { class: 'badge' }, b.unread) : null),
    h('span', { dir: 'auto' }, b.name)), (x, y) => botMenu(b, x, y));
  const section = (key, title, bots, menu) => { const shut = !!col[key] && !filter; return [
    onMenu(h('button', { class: 'ghead' + (shut ? ' shut' : ''), onclick: () => toggleCollapsed(key) }, icon('chev'), h('span', { dir: 'auto' }, title), h('i', {}, bots.length), menu ? h('span', { class: 'more', role: 'button', onclick: (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); menu(r.left, r.bottom + 4); } }, icon('dots')) : null), (x, y) => menu?.(x, y)),
    shut ? null : bots.map(row)]; };
  const groups = groupNames();
  $side.replaceChildren(
    h('div', { class: 'brand' }, h('img', { src: '/assets/icon-96.png', alt: '', title: T('WitBox · נוצר ע"י Avi Twil', 'WitBox · created by Avi Twil') }), h('b', {}, 'WitBox'), Upd.updateButton(), ibtn('grid', T('דשבורד', 'Dashboard'), () => go('#/dashboard')), ibtn('plus', T('בוט חדש', 'New bot'), () => go('#/new'))),
    h('div', { class: 'search' }, icon('search', 16), h('input', { id: 'botsearch', placeholder: T('חיפוש', 'Search'), value: filter, oninput: (e) => { filter = e.target.value.toLowerCase(); renderSidebar(); } })),
    h('div', { class: 'botlist' },
      S.mypc?.enabled && !filter ? myPcRow() : null,
      tiles.length ? h('div', { class: 'tiles' }, tiles.map(tile)) : null,
      rest.filter((b) => !b.group).map(row),
      groups.map((g) => { const bots = rest.filter((b) => b.group === g); return bots.length || !filter ? section('g:' + g, g, bots, (x, y) => groupMenu(g, x, y)) : null; }),
      !S.bots.length ? h('button', { class: 'newbot', onclick: () => go('#/new') }, icon('plus', 18), h('span', {}, T('בוט חדש', 'New bot'))) : null,
      hidden.length ? section('hidden', T('בוטים מוסתרים', 'Hidden bots'), hidden) : null),
    h('nav', { class: 'nav' }, navBtn('brain', 'brain', T('מוח', 'Brain')), navBtn('routines', 'clock', T('שגרות', 'Routines')), navBtn('inbox', 'bell', T('התראות', 'Inbox'), unread || null), navBtn('devices', 'devices', T('מכשירים', 'Devices')), navBtn('settings', 'gear', T('הגדרות', 'Settings'))),
  );
  if (keepFocus) { const i = document.getElementById('botsearch'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
}

// ---------------------------------------------------------------- main
export function pageHead(title, sub, ...actions) {
  return h('header', { class: 'head' }, ibtn('back', T('חזרה', 'Back'), () => go('#/'), 'back'), h('div', { class: 'ttl' }, h('b', {}, title), sub ? h('small', {}, sub) : null), ...actions);
}
function renderMain() {
  if (route.name === 'bot') return renderChat();
  if (route.name === 'dashboard') { if ($main.firstChild !== Dash.root || $main.childNodes.length !== 1) $main.replaceChildren(Dash.root); return Dash.update(); } // the same node is kept so widget iframes do not reload
  if (route.name === 'home') return $main.replaceChildren(h('div', { class: 'empty' }, h('img', { src: '/assets/icon-192.png', style: { width: '74px', borderRadius: '20px', marginBottom: '14px' } }), h('h2', { style: { margin: '0 0 6px', color: 'var(--tx)' } }, 'WitBox'), h('p', {}, T('צוות הבוטים האישי שלך. בחר בוט או צור חדש.', 'Your personal team of bots. Pick one or create a new one.')), h('div', { class: 'chips' }, h('button', { class: 'btn primary', onclick: () => go('#/new') }, icon('plus'), T('בוט חדש', 'New bot')))));
  const view = { brain: V.brain, routines: V.routinesPage, inbox: V.inbox, devices: V.devicesPage, settings: V.settingsPage, new: V.newBot, mypc: MyPc.mypcPage }[route.name];
  $main.replaceChildren(...[view(route.arg)].flat());
}
export const rerender = () => renderMain();

// ---------------------------------------------------------------- chat
let $msgs, $inner, $status, pendingFiles = [], stick = true;
function renderChatHead() {
  const b = botById(route.id); const head = $main.querySelector('.head'); if (!b || !head) return;
  head.replaceWith(chatHead(b));
}
function chatHead(b) {
  const narrow = !matchMedia('(min-width: 1181px)').matches;
  return h('header', { class: 'head chathead' },
    h('div', { class: 'hside' }, ibtn('back', T('חזרה', 'Back'), () => go('#/'), 'back')),
    h('button', { class: 'pillbot', title: [b.title, modelLabel(b)].filter(Boolean).join(' · '), onclick: () => { toggleDetails(); renderChatHead(); } }, avatar(b, '', b.status || null), h('b', { dir: 'auto' }, b.name), S.settings.mainBotId === b.id ? h('span', { class: 'mainstar', title: T('בוט ראשי', 'Main bot') }, '★') : null, h('span', { class: 'pchev' + (detailsShown() ? ' open' : '') }, icon('chev'))),
    h('div', { class: 'hside end' },
      b.mesh ? null : liveBtn(b), // "Control my computer" (live.js)
      b.mesh ? null : ibtn('monitor', T('המחשב של הבוט', "Bot's computer"), () => openComputer(b.id), panelState.kind === 'computer' ? 'on' : ''), // a WitMesh agent works on its own device: it has no computer here
      ibtn('gear', T('הגדרות הבוט', 'Bot settings'), () => V.botSettings(b))));
}
const modelLabel = (b) => b.modelMode === 'auto' ? T('מודל אוטומטי', 'Auto model') : Prov.modelName(b.model);

function renderChat() {
  const b = botById(route.id); if (!b) return;
  pendingFiles = [];
  $inner = h('div', { class: 'msgs-inner' });
  $msgs = h('div', { class: 'msgs', onscroll: () => { stick = $msgs.scrollHeight - $msgs.scrollTop - $msgs.clientHeight < 80; } }, $inner);
  $status = h('div', { class: 'statusline' });
  const ta = h('textarea', { rows: 1, placeholder: T(`הודעה ל${b.name}…`, `Message ${b.name}…`), dir: 'auto', oninput: () => { ta.style.height = 'auto'; ta.style.height = Math.min(180, ta.scrollHeight) + 'px'; updSend(); },
    spellcheck: localStorage.cbSpell !== '0',
    onkeydown: (e) => { if (e.key !== 'Enter' || e.isComposing) return; const ctrl = e.ctrlKey || e.metaKey; if (localStorage.cbSendKey === 'ctrl' ? ctrl : (ctrl || (!e.shiftKey && matchMedia('(min-width: 821px)').matches))) { e.preventDefault(); send(); } } });
  ta.value = sessionStorage['draft' + b.id] || '';
  const fileIn = h('input', { type: 'file', multiple: true, hidden: true, onchange: async () => { for (const f of fileIn.files) { try { const r = await api(`/bots/${b.id}/upload?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f, raw: true }); pendingFiles.push(r); } catch (e) { toast(e.message); } } fileIn.value = ''; drawPF(); updSend(); } });
  const pf = h('div', { class: 'pending-files' });
  const drawPF = () => pf.replaceChildren(...pendingFiles.map((f, i) => h('span', { class: 'pf' }, '📎 ' + f.name, h('button', { onclick: () => { pendingFiles.splice(i, 1); drawPF(); updSend(); } }, '✕'))));
  const sendBtn = h('button', { class: 'iconbtn send', title: T('שלח', 'Send'), onclick: () => { const has = ta.value.trim() || pendingFiles.length; if (statusOf(b.id) && !has) post(`/bots/${b.id}/stop`); else if (!has) voiceMode(b); else send(); } }, icon('wave'));
  const micBtn = h('button', { class: 'iconbtn mic', title: T('הכתבה', 'Dictate'), onclick: () => { if (dictating()) { stopDictation(); micBtn.classList.remove('rec'); } else { micBtn.classList.add('rec'); const base = ta.value ? ta.value + ' ' : ''; startDictation({ onText: (t) => { ta.value = base + t; ta.dispatchEvent(new Event('input')); }, onEnd: () => micBtn.classList.remove('rec') }); } } }, icon('mic'));
  function updSend() {
    sessionStorage['draft' + b.id] = ta.value;
    const busy = !!statusOf(b.id), has = ta.value.trim() || pendingFiles.length;
    sendBtn.classList.toggle('stop', busy && !has); sendBtn.replaceChildren(icon(busy && !has ? 'stop' : has ? 'send' : 'wave')); sendBtn.title = busy && !has ? T('עצור', 'Stop') : has ? T('שלח', 'Send') : T('שיחה קולית', 'Voice chat');
  }
  async function send() {
    const text = ta.value.trim(); if (!text && !pendingFiles.length) return;
    const att = pendingFiles; pendingFiles = []; drawPF(); ta.value = ''; ta.style.height = 'auto'; updSend(); stick = true;
    try { await post(`/bots/${b.id}/messages`, { text, attachments: att }); } catch (e) { toast(e.message); ta.value = text; }
  }
  $main._updSend = updSend;
  $main.replaceChildren(chatHead(b), $msgs, $status, h('div', { class: 'composer', 'data-bot': b.id }, pf, h('div', { class: 'cbox' }, ibtn('plus', T('צרף קובץ', 'Attach'), () => fileIn.click(), 'attachbtn'), fileIn, ta, micBtn, sendBtn)));
  $main._fill = (t) => { ta.value = t; ta.dispatchEvent(new Event('input')); ta.focus(); };
  renderMsgList(); updSend();
  requestAnimationFrame(() => { $msgs.scrollTop = $msgs.scrollHeight; });
  if (matchMedia('(min-width: 821px)').matches) ta.focus();
}
// Redraws only the message list of the open chat; the composer (and its focus / keyboard) is left alone.
function renderMsgList() {
  const b = botById(route.id); if (!b || !$inner || !$inner.isConnected) return renderChat();
  const list = msgs.get(b.id) || [];
  $inner.replaceChildren(...(list.length ? list.map((m) => safeMsgEl(m)) : [emptyState(b, (t) => $main._fill?.(t))]));
  renderStatus(); $main._updSend?.();
  if (stick) requestAnimationFrame(() => { $msgs.scrollTop = $msgs.scrollHeight; });
}
// A question to the user, in the same shape every time: what the bot stopped before (and where), the question, what
// exactly, whether it can be undone, and the answers. A card that was already answered shows how it ended.
function askCard({ pending, eyebrow, tag, title, what = [], undo, note, buttons, done }) {
  const body = what.filter(Boolean);
  return h('div', { class: 'ask duet' + (pending ? ' pending' : '') },
    h('div', { class: 'ask-eb' }, h('i'), eyebrow, tag ? h('span', { class: 'tag', dir: 'auto' }, tag) : null),
    title,
    body.length ? h('div', { class: 'what' }, body) : null,
    undo ? h('div', { class: 'undo' }, icon('alert', 15), h('span', { dir: 'auto' }, undo)) : null,
    buttons ? h('div', { class: 'ask-b' }, buttons) : null,
    note ? h('div', { class: 'tiny ask-note', dir: 'auto' }, note) : null,
    done ? h('div', { class: 'ask-done' }, done) : null);
}
function emptyState(b, fill) {
  const sug = [T('מה אתה יודע לעשות?', 'What can you do?'), T('פתח את הדפדפן במחשב שלך וחפש חדשות טכנולוגיה', 'Open the browser on your computer and find tech news'), T('בנה לי לוח מחוונים לדוגמה', 'Build me a sample dashboard'), T('מה חדש במייל שלי?', "What's new in my email?")];
  return h('div', { class: 'empty', id: 'emptystate' }, avatar(b, 'lg'), h('h2', { style: { margin: '0 0 4px', color: 'var(--tx)' } }, b.name), h('div', {}, b.title || b.description || ''), h('div', { class: 'chips' }, sug.map((s) => h('button', { class: 'chip', onclick: () => fill(s) }, s))));
}
function renderStatus() {
  if (!$status || route.name !== 'bot') return;
  const b = botById(route.id); const s = b?.status;
  clearTimeout(renderStatus.t);
  $status.replaceChildren(...(s ? [h('i', { class: 'sp' }), h('span', { dir: 'auto' }, waitText(b) || statusText(s) || T('עובד…', 'Working…'))] : b?._learning ? ['🧠 ', T('לומד מהשיחה…', 'Learning from the conversation…')] : []));
  if (s && !waitText(b) && ['thinking', 'working'].includes(s)) renderStatus.t = setTimeout(renderStatus, 4000); // "waiting for <provider>" appears by itself when the model is slow to start
  $main._updSend?.();
}
// While the model has not started answering: "Waiting for <provider>…". The server's own words are used when it sends
// them with the status (statusText, or waitingFor = the provider's name); otherwise, after ten quiet seconds, the
// provider of the model that is answering is named.
function waitText(b) {
  if (!b?.status) return '';
  if (b.statusText) return b.statusText;
  if (b.waitingFor) return T(`ממתין ל-${b.waitingFor}…`, `Waiting for ${b.waitingFor}…`);
  if (!['thinking', 'working'].includes(b.status)) return '';
  const last = (msgs.get(b.id) || []).at(-1);
  if (!last || last.role !== 'assistant' || last.status !== 'streaming' || (Array.isArray(last.blocks) ? last.blocks : []).some((x) => (x?.type === 'text' && x.text) || x?.type === 'tool')) return '';
  const quiet = Date.now() - Math.max(last.ts || 0, b._since || 0); if (quiet < 10000) return '';
  const id = last.meta?.model || (b.modelMode === 'manual' ? b.model : ''), info = id ? Prov.modelInfo(id) : null, who = info ? info.group || info.name : '';
  return who ? T(`ממתין ל-${who}…`, `Waiting for ${who}…`) : T('ממתין לספק המודל…', 'Waiting for the model provider…');
}
function upsertMsg(m, isNew) {
  if (!$inner) return;
  document.getElementById('emptystate')?.remove();
  const old = $inner.querySelector(`[data-id="${m.id}"]`);
  const open = old ? [...old.querySelectorAll('.tooldetail')].map((d) => d.dataset.k) : [];
  const el = safeMsgEl(m, open);
  if (old) old.replaceWith(el); else $inner.append(el);
  if (stick) $msgs.scrollTop = $msgs.scrollHeight;
}

const toolLabel = (b) => {
  const n = b.name, i = b.input || {};
  if (b.mesh) return ['spark', String(i.title || n || '').slice(0, 120)]; // an action of a WitMesh agent on its device: the device says what it is (meshlink.mjs)
  if (n === 'mcp__bot__computer') return ['monitor', ({ screenshot: T('מצלם מסך', 'Screenshot'), click: T('לוחץ', 'Click'), double_click: T('לחיצה כפולה', 'Double click'), right_click: T('קליק ימני', 'Right click'), type: T('מקליד', 'Type') + (i.text ? `: ${String(i.text).slice(0, 40)}` : ''), key: T('מקש', 'Key') + ` ${i.keys || ''}`, scroll: T('גולל', 'Scroll'), move: T('מזיז עכבר', 'Move'), drag: T('גורר', 'Drag'), wait: T('ממתין', 'Wait') })[i.action] || i.action];
  if (n === 'mcp__bot__pc_shell' || n === 'mcp__bot__windows_shell') return ['kbd', S.settings.devView ? T('טרמינל: ', 'Terminal: ') + String(i.script || '').split('\n')[0].slice(0, 60) : T('מריץ פקודה במחשב שלו', 'Running a command on its computer')];
  if (n === 'mcp__bot__pc_copy' || n === 'mcp__bot__windows_copy') return ['file', T('מעתיק קובץ', 'Copy file')];
  if (n === 'mcp__bot__remember') return ['brain', T('זוכר', 'Remember') + ': ' + String(i.text || '').slice(0, 50)];
  if (n === 'mcp__bot__save_skill') return ['spark', T('שומר סקיל', 'Save skill') + ': ' + (i.name || '')];
  if (n === 'mcp__bot__routine') return ['clock', T('שגרה', 'Routine') + ' ' + (i.op || '')];
  if (n === 'mcp__bot__build') return ['spark', T('בונה כלי: ', 'Building a tool: ') + String(i.goal || '').slice(0, 60)];
  if (n === 'mcp__bot__skill_run') return ['spark', T('מריץ את הסקיל ', 'Running the skill ') + (i.name || '')];
  if (n === 'mcp__bot__seen') return ['clock', T('בודק מה כבר טופל', 'Checking what was already handled')];
  if (n === 'mcp__bot__team') return ['devices', i.op === 'create' ? T('יוצר את הבוט ', 'Creating the bot ') + (i.name || '') : i.op === 'update' ? T('מעדכן את הבוט ', 'Updating the bot ') + (i.bot_name || '') : T('בודק את הצוות', 'Checking the team')];
  if (n === 'mcp__bot__message_bot') return ['devices', T('פונה ל', 'Asking ') + (i.bot_name || '')];
  if (n === 'mcp__bot__list_devices') return ['devices', T('בודק מכשירים מחוברים', 'Checking connected devices')];
  if (n === 'mcp__bot__device_control') { const a = i.action || {}; const m = { screenshot: T('מצלם את מסך המכשיר', 'Device screenshot'), read_screen: T('קורא את מסך המכשיר', 'Reading the device screen'), click_text: T('לוחץ במכשיר על', 'Tapping on') + ` "${String(a.text || '').slice(0, 40)}"`, click: T('לוחץ במכשיר', 'Tapping on the device'), tap: T('לוחץ במכשיר', 'Tapping on the device'), swipe: T('מחליק במכשיר', 'Swiping'), drag: T('גורר במכשיר', 'Dragging'), scroll: T('גולל במכשיר', 'Scrolling'), type: T('מקליד במכשיר', 'Typing on the device'), key: T('מקש במכשיר', 'Key on the device'), global: T('ניווט במכשיר', 'Navigating the device'), open_app: T('פותח אפליקציה במכשיר', 'Opening an app'), sms_list: T('קורא הודעות SMS', 'Reading SMS'), sms_send: T('שולח SMS אל ', 'Sending an SMS to ') + (a.to || ''), call_log: T('בודק את יומן השיחות', 'Checking the call log'), call: T('מחייג אל ', 'Calling ') + (a.number || ''), contacts: T('מחפש באנשי הקשר', 'Looking up contacts') + (a.query ? `: ${String(a.query).slice(0, 40)}` : ''), notifications: T('קורא התראות והודעות נכנסות', 'Reading notifications'), notification_reply: T('עונה להודעה', 'Replying to a message'), calendar: T('בודק את היומן במכשיר', 'Checking the device calendar'), location: T('בודק את מיקום המכשיר', 'Getting the device location'), capabilities: T('בודק אילו כלים מופעלים במכשיר', 'Checking device tools') }; return ['devices', m[a.type] || T('מכשיר', 'Device') + ' ' + (a.type || '')]; }
  if (n === 'mcp__bot__dashboard_widget') return ['grid', T('וידג׳ט בדשבורד', 'Dashboard widget') + (i.title ? ': ' + i.title : '')];
  if (n === 'mcp__bot__watch') return ['devices', i.op === 'remove' ? T('מסיר אלמנט מהשעון', 'Removing a watch element') : i.op === 'list' ? T('בודק מה מוצג בשעון', 'Checking what the watch shows') : T('מעדכן את השעון', 'Updating the watch') + (i.label ? ': ' + i.label : '')];
  if (n === 'mcp__bot__dashboard_suggest') return ['grid', T('המלצה בדשבורד', 'Dashboard suggestion') + ': ' + (i.title || '')];
  if (n === 'mcp__bot__dashboard') return ['grid', T('דשבורד', 'Dashboard') + ' ' + (i.op || '').replace(/_/g, ' ')];
  if (n.startsWith('mcp__bot__')) return ['spark', n.slice(10).replace(/_/g, ' ')];
  if (b.label) return ['cloud', b.label + (b.item ? ': ' + b.item : '')];
  if (n.startsWith('mcp__')) { const p = n.split('__'); return ['cloud', p[1].replace(/^claude_ai_/, '').replace(/_/g, ' ') + ' · ' + p.slice(2).join(' ').replace(/_/g, ' ')]; }
  if (n === 'WebSearch') return ['search', T('מחפש', 'Search') + ': ' + (i.query || '')];
  if (n === 'WebFetch') return ['cloud', T('קורא', 'Reading') + ' ' + String(i.url || '').replace(/^https?:\/\//, '').slice(0, 50)];
  if (['Read', 'Write', 'Edit', 'Glob', 'Grep'].includes(n)) { const p = String(i.file_path || i.path || i.pattern || ''); return [p.includes('/brain/') ? 'brain' : 'file', ({ Read: T('קורא', 'Read'), Write: T('כותב', 'Write'), Edit: T('עורך', 'Edit'), Glob: T('מחפש קבצים', 'Find'), Grep: T('מחפש', 'Search') })[n] + ' ' + p.split('/').slice(-2).join('/')]; }
  return ['spark', n];
};

// A button, choice or form inside an answer: what it "says" is sent to the bot as the user's next message.
function uiAction(a) {
  if (a.type !== 'say' || !a.value || route.name !== 'bot') return;
  post(`/bots/${route.id}/messages`, { text: String(a.value).slice(0, 4000), via: 'button' }).catch((e) => toast(e.message));
}

// What a turn used: tokens when the server recorded them (old messages have none), and money only when the model that
// answered is paid per use and has a known price — a subscription or a local model shows tokens only.
function turnUsage(meta) {
  const n = (meta.tok?.in || 0) + (meta.tok?.out || 0), parts = [];
  if (n) parts.push((n >= 1e6 ? +(n / 1e6).toFixed(1) + 'M' : n >= 1000 ? +(n / 1000).toFixed(n < 1e4 ? 1 : 0) + 'K' : n) + ' ' + T('טוקנים', 'tokens'));
  if (meta.cost > 0 && Prov.priceKnown(meta.model)) parts.push(h('bdi', { dir: 'ltr' }, '$' + (meta.cost < 0.01 ? meta.cost.toFixed(4) : meta.cost.toFixed(2))));
  return parts.length ? h('span', {}, parts.flatMap((x, i) => (i ? [' · ', x] : [x]))) : null;
}

// One item of the chat that cannot be drawn (a block of an unexpected shape) is replaced by a short note; the rest of
// the message, and every other message, is drawn as usual.
const brokenEl = (what) => h('div', { class: 'tiny brokenblk', role: 'note', style: { padding: '2px 6px', opacity: '.75' } }, '⚠ ' + (what === 'msg' ? T('לא ניתן להציג את ההודעה הזו', 'Could not display this message') : T('לא ניתן להציג את הפריט הזה', 'Could not display this item')));
function safeMsgEl(m, openKeys) {
  try { return msgEl(m, openKeys); } catch (err) { console.warn('message not drawn', m?.id, err); return h('div', { class: 'msg ' + (m?.role === 'user' ? 'user' : 'bot'), 'data-id': typeof m?.id === 'string' ? m.id : '' }, brokenEl('msg')); }
}
// A used-up quota, and who carries on (server/limits.mjs): "the 5-hour quota of your Claude subscription ran out
// (resets at 18:40). Moving to your ChatGPT subscription."
function quotaText(q) {
  const he = S.lang === 'he', acct = (label, sub) => (he ? (sub ? 'מנוי ' : 'חשבון ') + label : label + (sub ? ' subscription' : ' account'));
  const d = new Date(Number(q.until) || 0), soon = d.getTime() - Date.now() < 20 * 3600e3, loc = he ? 'he-IL' : 'en-GB';
  const when = !q.until ? '' : soon ? d.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString(loc, { weekday: 'long' }) + ' ' + d.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' });
  const hrs = Number(q.hours) || 0, grp = q.group ? (he ? ` של ${q.group}` : ` for ${q.group}`) : '';
  const what = q.kind === 'short'
    ? (he ? `${acct(q.label, q.sub)}${q.group ? ' (' + q.group + ')' : ''} הגיע למגבלת השימוש שלו` : `Your ${acct(q.label, q.sub)}${q.group ? ' (' + q.group + ')' : ''} reached its usage limit`)
    : he ? `נגמרה ${q.kind === 'week' ? 'המכסה השבועית' : q.kind === 'month' ? 'המכסה החודשית' : hrs ? `המכסה של ${hrs} שעות` : 'המכסה'}${grp} ב${acct(q.label, q.sub)} שלך`
      : `The ${q.kind === 'week' ? 'weekly' : q.kind === 'month' ? 'monthly' : hrs ? hrs + '-hour' : ''} quota${grp} of your ${acct(q.label, q.sub)} ran out`.replace('The  quota', 'The quota');
  const reset = when && q.kind !== 'short' ? (he ? ` (מתאפסת ${soon ? 'ב-' : 'ב'}${when})` : ` (resets ${soon ? 'at' : 'on'} ${when})`) : '';
  const name = q.toModel ? Prov.modelName(q.toModel) : '';
  const next = q.same ? (he ? `ממשיך עם ${name} באותו מנוי.` : `Carrying on with ${name} on the same subscription.`) : q.to ? (he ? `עובר ל${acct(q.to, q.toSub)}.` : `Moving to your ${acct(q.to, q.toSub)}.`) : '';
  return `${what}${reset}. ${next}`.trim();
}
function msgEl(m, openKeys = []) {
  const bot = botById(route.id);
  const el = h('div', { class: 'msg ' + (m.role === 'user' ? 'user' : 'bot'), 'data-id': m.id });
  // a marker the server puts where it could not read part of the chat (N5): said in the owner's language
  if (m.role === 'notice') {
    const n = Number(m.meta?.damaged) || 0;
    el.className = 'msg notice';
    el.append(h('div', { class: 'cutchip', role: 'note' }, '⚠ ', m.meta?.sessionDamaged
      ? T('השיחה השמורה של הבוט נפגמה; התחילה שיחה חדשה עם סיכום ההודעות האחרונות.', "The bot's saved conversation was damaged; a fresh one started with a recap of the latest messages.")
      : n === 1 ? T('שורה פגומה אחת ביומן הצ׳אט דולגה.', 'One damaged line of the chat log was skipped.') : T(`${n} שורות פגומות ביומן הצ׳אט דולגו.`, `${n} damaged lines of the chat log were skipped.`)));
    return el;
  }
  { const list = msgs.get(route.id) || [], i = list.findIndex((x) => x?.id === m.id), prev = i > 0 ? list[i - 1] : i < 0 ? list[list.length - 1] : null;
    if (!prev || m.ts - prev.ts > 20 * 60000) { const d = new Date(m.ts), today = d.toDateString() === new Date().toDateString(); el.append(h('div', { class: 'tsep' }, (today ? T('היום', 'Today') : d.toLocaleDateString(S.lang === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short' })) + ' ' + d.toLocaleTimeString(S.lang === 'he' ? 'he-IL' : 'en-GB', { hour: '2-digit', minute: '2-digit' }))); } }
  if (m.from) { const fb = S.bots.find((q) => q.name === m.from); el.append(h('div', { class: 'from' }, T('הודעה מאת', 'Message from'), fb ? avatar(fb) : null, h('b', { dir: 'auto' }, m.from))); }
  if (m.meta?.onDevice) el.append(h('div', { class: 'from' }, T('נכתב במכשיר', 'Written on the device'))); // a turn of this conversation that happened in the WitMesh window
  if (m.meta?.routine) el.append(h('div', { class: 'from' }, '⚡ ' + T('שגרה', 'Routine') + ': ' + m.meta.routine));
  if (m.meta?.job) el.append(h('div', { class: 'from' }, '🎙 ' + T('משימה מהשיחה הקולית', 'Task from the voice conversation') + ': ' + m.meta.job.title));
  for (const q of Array.isArray(m.meta?.quota) ? m.meta.quota.slice(0, 4) : []) { try { el.append(h('div', { class: 'cutchip quotachip', role: 'status' }, icon('refresh', 14), h('span', { dir: 'auto' }, quotaText(q)))); } catch {} }
  let group = null;
  const blocks = Array.isArray(m.blocks) ? m.blocks : [];
  // a turn cut off by a server restart: the server marks the message (status "interrupted", or meta.interrupted); nothing in it is still waiting for an answer
  const cut = m.status === 'interrupted' || !!m.meta?.interrupted;
  const shownFrom = el.childNodes.length;
  blocks.forEach((b0, idx) => { try { drawBlock(b0, idx); } catch (err) { console.warn('chat item not drawn', err); group = null; el.append(brokenEl('item')); } });
  function drawBlock(b0, idx) {
    if (!b0 || typeof b0 !== 'object') throw new TypeError('not a block');
    const b = cut && b0.status === 'pending' ? { ...b0, status: 'cancelled' } : b0;
    if (b.type !== 'tool') group = null;
    if (b.type === 'text') { if (!b.text?.trim()) return; el.append(m.role === 'user' ? plainEl(b.text, 'bubble') : h('div', { class: 'bubble' + (/```ui/.test(b.text) ? ' hasui' : '') }, mdEl(b.text, { key: m.id + ':' + idx, streaming: m.status === 'streaming', onAction: uiAction }))); }
    else if (b.type === 'tool') {
      if (['mcp__bot__show_artifact', 'mcp__bot__send_file', 'mcp__bot__notify', 'mcp__bot__request_takeover', 'mcp__bot__secure_input', 'TodoWrite', 'ToolSearch'].includes(b.name) && b.status !== 'error') return;
      if (!group) { group = h('div', { class: 'toolgroup' }); el.append(group); }
      const dev = !!S.settings.devView, k = b.id;
      // identical connector actions in a row ("move to trash" ×12) collapse into one line that opens to the list
      if (b.label && !dev && group._run?.label === b.label) { group._run.add(b); return; }
      group._run = null;
      const [ic, lbl] = toolLabel(b);
      const items = [b];
      const state = () => (items.some((x) => x.status === 'running') ? 'run' : items.some((x) => x.status === 'error') ? 'err' : '');
      const icEl = h('span', { class: 'ic' }), lblEl = h('span', { class: 'lbl', dir: b.label ? (S.lang === 'he' ? 'rtl' : 'ltr') : 'auto' });
      const canOpen = () => dev || items.length > 1 || b.status === 'error';
      const detail = () => dev ? h('div', { class: 'tooldetail', 'data-k': k }, JSON.stringify(b.input, null, 1) + (b.result ? '\n→ ' + b.result : ''))
        : items.length > 1 ? h('div', { class: 'tooldetail plain', 'data-k': k, dir: 'auto' }, ...items.map((x) => h('div', { class: x.status === 'error' ? 'bad' : '', dir: 'auto' }, (x.status === 'error' ? '✕ ' : x.status === 'running' ? '… ' : '✓ ') + (x.item || T('פריט ללא פרטים', 'item without details')))))
        : h('div', { class: 'tooldetail plain', 'data-k': k, dir: 'auto' }, T('הפעולה נכשלה', 'The action failed') + (b.result && !/^\s*[[{]/.test(b.result) ? ': ' + b.result.slice(0, 300) : ''));
      const row = h('button', { class: 'tool', onclick: () => { const d = row.nextSibling; if (d?.classList?.contains('tooldetail')) d.remove(); else if (canOpen()) row.after(detail()); } }, icEl, lblEl);
      const paint = () => { const st = state(); row.className = 'tool ' + st + (canOpen() ? '' : ' flat'); icEl.replaceChildren(st === 'run' ? icon('refresh', 14) : icon(ic, 15)); lblEl.textContent = items.length > 1 ? `${b.label} ×${items.length}` : lbl; const d = row.nextSibling; if (d?.classList?.contains('tooldetail')) d.replaceWith(detail()); };
      if (b.label && !dev) group._run = { label: b.label, add: (x) => { items.push(x); paint(); } };
      group.append(row); paint(); if (openKeys.includes(k) && canOpen()) row.after(detail());
    }
    else if (b.type === 'artifact') el.append(h('button', { class: 'artcard', onclick: () => openArtifact(route.id, b.id) }, h('span', { class: 'fi' }, icon(b.kind === 'sheet' ? 'kbd' : 'spark')), h('span', {}, h('b', { dir: 'auto' }, b.title), h('small', {}, ({ html: T('אפליקציה / לוח', 'App / board'), sheet: T('גיליון', 'Sheet'), markdown: T('מסמך', 'Document'), svg: T('תרשים', 'Diagram'), mermaid: T('תרשים', 'Diagram') })[b.kind] + ' · ' + T('לחץ לפתיחה', 'tap to open')))));
    else if (b.type === 'dash') el.append(h('button', { class: 'artcard', onclick: () => go('#/dashboard') }, h('span', { class: 'fi' }, icon('grid')), h('span', {}, h('b', { dir: 'auto' }, b.title), h('small', {}, T('נוסף לדשבורד · לחץ לפתיחה', 'On the dashboard · tap to open')))));
    else if (b.type === 'file') {
      const url = `/api/bots/${route.id}/file?path=${encodeURIComponent(b.path)}`;
      if (/\.(png|jpe?g|gif|webp)$/i.test(b.name)) el.append(h('button', { class: 'imgbtn', title: T('פתח את התמונה', 'Open the image'), 'aria-label': T('פתח את התמונה', 'Open the image') + ': ' + b.name, onclick: () => openFile(route.id, b.path) }, h('img', { src: url + '&inline=1', alt: b.caption || b.name, style: { maxWidth: 'min(320px,80%)', borderRadius: '16px', display: 'block' } })));
      else el.append(h('a', { class: 'attach', href: url, download: b.name }, h('span', { class: 'fi' }, icon('file')), h('span', {}, h('b', { dir: 'auto' }, b.name), h('small', {}, fmtSize(b.size || 0) + (b.caption ? ' · ' + b.caption : '')))));
    }
    else if (b.type === 'notice') el.append(h('div', { class: 'notice' }, '🔔', h('div', {}, h('b', { dir: 'auto' }, b.title), h('div', { class: 'small muted', dir: 'auto' }, b.body))));
    else if (b.type === 'approval') {
      const pend = b.status === 'pending';
      const act = (d) => post('/approvals/' + b.id, { decision: d }).catch((e) => toast(e.message));
      const task = b.mode === 'task';
      el.append(askCard({ pending: pend, eyebrow: pend ? (b.later ? T('מחכה לאישור שלך', 'Waiting for your approval') : T('עצרתי לפני הפעולה', 'I stopped before this action')) : T('בקשת אישור', 'Approval request'), tag: b.connector || null,
        title: h('b', { class: 'ask-t', dir: task ? (S.lang === 'he' ? 'rtl' : 'ltr') : 'auto' }, task ? T('נדרש אישור: ', 'Approval needed: ') + b.title : b.title),
        what: [b.items?.length ? h('ul', { class: 'askitems' }, ...b.items.map((t) => h('li', { dir: 'auto' }, t))) : null, b.detail ? h('div', { class: 'askdetail', dir: 'auto' }, b.detail) : null],
        undo: pend ? (b.later ? T('הפעולה לא בוצעה. אחרי "כן" תתבצע רק הפעולה הזאת, ולא תמיד אפשר לבטל אותה מכאן. הבקשה נשמרת 24 שעות.', 'The action was not carried out. After "Yes" only this action runs, and it cannot always be undone from here. The request is kept for 24 hours.') : T('אחרי "כן" הפעולה מתבצעת מיד, ולא תמיד אפשר לבטל אותה מכאן.', 'After "Yes" the action runs at once, and it cannot always be undone from here.')) : null,
        note: task && pend && (b.always ?? b.canAlways ?? true) ? T(`"אפשר תמיד" מבטל את השאלה לכל פעולות הכתיבה ב-${b.connector} של הבוט הזה. אפשר לשנות בהגדרות הבוט › הרשאות.`, `"Always allow" stops asking for every write to ${b.connector} by this bot. Change it in bot settings → Permissions.`) : null,
        buttons: pend ? [
          h('button', { class: 'yes', onclick: () => act(task ? 'task' : 'allow') }, task ? T('כן, לכל הפעולה', 'Yes, for this action') : T('כן', 'Yes')),
          h('button', { class: 'no', onclick: () => act('deny') }, T('לא', 'No')),
          (b.always ?? b.canAlways ?? (task || !!b.toolKey)) ? h('button', { class: 'alt', onclick: () => act('always') }, T('אפשר תמיד', 'Always allow')) : null] : null, // "always" only where the server remembers it (block.always; older servers: a connector task or a tool key)
        done: pend ? null : h('span', { class: 'pill ' + (['allowed', 'always', 'task'].includes(b.status) ? 'ok' : 'bad') }, ({ allowed: T('אושר', 'Allowed'), task: T('אושר לכל הפעולה', 'Allowed for this action'), always: T('אושר תמיד', 'Always allowed'), denied: T('נדחה', 'Denied'), timeout: T('לא נענה', 'Not answered'), cancelled: T('בוטל', 'Cancelled') })[b.status] || b.status) }));
    }
    else if (b.type === 'takeover') el.append(askCard({ pending: b.status === 'pending', eyebrow: T('מחכה לך במחשב של הבוט', "Waiting for you at the bot's computer"),
      title: h('b', { class: 'ask-t' }, T('הבוט צריך אותך במחשב', 'The bot needs you at the computer')), what: [b.reason ? h('div', { class: 'askdetail', dir: 'auto' }, b.reason) : null],
      buttons: b.status === 'pending' ? [h('button', { class: 'yes', onclick: () => openComputer(route.id, { takeover: true }) }, T('השתלט על המחשב', 'Take over'))] : null,
      done: b.status === 'pending' ? null : h('span', { class: 'pill ok' }, T('הוחזר לבוט', 'Handed back')) }));
    else if (b.type === 'login') {
      // sign-in hand-off: the site is what the server read from the bot's browser; the user signs in on the bot's computer
      const pend = b.status === 'pending';
      const done = () => post(`/bots/${route.id}/desktop`, { action: 'release' }).catch((e) => toast(e.message));
      el.append(askCard({ pending: pend, eyebrow: T('עצרתי לפני כניסה לחשבון', 'I stopped before a sign-in'),
        title: h('b', { class: 'ask-t' }, T('כניסה לחשבון במחשב של הבוט', "Sign in on the bot's computer")),
        what: [b.site ? h('div', { class: 'asksite' }, icon('shield', 14), h('bdi', { dir: 'ltr' }, b.origin || b.site), b.verified ? null : h('span', { class: 'tiny' }, T('הכתובת שנפתחה', 'the address that was opened'))) : null,
          b.reason ? h('div', { class: 'askdetail', dir: 'auto' }, b.reason) : null],
        undo: pend ? T('פתח את המחשב של הבוט, היכנס לחשבון שם, וחזור לכאן. הבוט לא רואה את המסך בזמן הזה.', "Open the bot's computer, sign in there, and come back. The bot does not see the screen meanwhile.") : null,
        buttons: pend ? [h('button', { class: 'yes', onclick: () => openComputer(route.id, { takeover: true }) }, T('פתח והמשך שם', 'Open and continue there')), h('button', { class: 'no', onclick: done }, T('סיימתי', "I'm done"))] : null,
        done: pend ? null : h('span', { class: 'pill ' + (b.status === 'done' ? 'ok' : 'bad') }, b.status === 'done' ? T('הוחזר לבוט', 'Handed back') : T('בוטל', 'Cancelled')) }));
    }
    else if (b.type === 'hold') {
      // a tab of the bot's browser still holds a secret that was typed for it: the owner releases it or keeps protecting
      const live = ['pending', 'kept', 'protect'].includes(b.status);
      const act = (a) => post(`/bots/${route.id}/hold`, { action: a }).then((r) => { if (a === 'release' && !r.ok) toast(T('הערך עדיין בדף; הלשונית תיסגר בבדיקה הבאה', 'The value is still in the page; the tab is closed at the next check')); }).catch((e) => toast(e.message));
      const why = { kept: T('אישרת להשאיר את הערך בדף. ההגנה נגמרת כשהדף ממשיך הלאה, או אחרי 10 דקות (אז הערך מוסר מהדף).', 'You approved leaving the value in the page. The protection ends when the page moves on, or after 10 minutes (the value is then removed from the page).'),
        unverified: T('לא ניתן היה לבדוק לאן זה הוקלד, ולכן כל הדפדפן של הבוט מוגן.', 'Where it was typed could not be verified, so the whole browser of the bot is protected.'),
        echo: T('הדף החדש מציג שוב את הערך שהוקלד.', 'The new page shows the typed value again.'),
        moved: T('הדף לא המשיך הלאה, והשדה שהוקלד בו התרוקן או הועתק על ידי הדף עצמו.', 'The page did not move on, and the field it was typed into was emptied or copied by the page itself.'),
        expired: T('הערך נשאר בדף 10 דקות ולא ניתן היה לוודא שהוסר.', 'The value stayed in the page for 10 minutes and could not be verified as removed.') }[b.why] || T('הדף לא המשיך הלאה ולא ניתן היה לוודא שהערך הוסר ממנו.', 'The page did not move on and the value could not be verified as removed from it.');
      const done = { navigated: T('הדף המשיך הלאה; ההגנה הסתיימה', 'The page moved on; protection ended'), closed: T('הלשונית נסגרה', 'The tab was closed'), owner: T('שוחרר', 'Released'), expired: T('הוסר מהדף אחרי 10 דקות', 'Removed from the page after 10 minutes'), verified: T('הערך לא נמצא בדפדפן; ההגנה הסתיימה', 'The value is nowhere in the browser; protection ended') }[b.status];
      el.append(askCard({ pending: b.status === 'pending', eyebrow: T('הדפדפן של הבוט מוגן', "The bot's browser is protected"),
        title: h('b', { class: 'ask-t', dir: 'auto' }, b.status === 'kept' ? T('הסיסמה שהוקלדה נשארת בדף בדפדפן של הבוט', "The typed password stays in a page of the bot's browser") : T('לשונית בדפדפן של הבוט עדיין מחזיקה את הסיסמה שהוקלדה', "The bot's browser tab still holds the password you typed")),
        what: [b.site && b.why !== 'unverified' ? h('div', { class: 'asksite' }, icon('shield', 14), h('bdi', { dir: 'ltr' }, b.site)) : h('div', { class: 'asksite unk' }, T('היעד לא אומת', 'The destination could not be verified') + (b.site ? ' · ' + T('נשמר עבור ', 'saved for ') + b.site : '')),
          h('div', { class: 'askdetail', dir: 'auto' }, why)],
        undo: live ? T('עד שתחליט, הבוט לא יכול לקרוא אף דף בדפדפן שלו ולא לראות את המסך.', 'Until it ends, the bot cannot read any page of its browser or see the screen.') : null,
        buttons: live ? [h('button', { class: 'yes', title: T('השדות מתרוקנים; אם הערך עדיין בדף, הלשונית נסגרת', 'The fields are emptied; if the value is still in the page, the tab is closed'), onclick: () => act('release') }, T('שחרר', 'Release')), b.status !== 'protect' ? h('button', { class: 'no', onclick: () => act('keep') }, T('המשך להגן', 'Keep protecting')) : h('span', { class: 'pill' }, T('מוגן', 'Protected'))] : null,
        done: live ? null : h('span', { class: 'pill ' + (b.status === 'owner' || b.status === 'navigated' || b.status === 'verified' ? 'ok' : '') }, done || b.status) }));
    }
    else if (b.type === 'warn') el.append(h('div', { class: 'ask warnblk' }, h('div', { class: 'ask-eb' }, h('i', { style: { background: 'var(--warn)' } }), T('לתשומת לבך', 'Please note')), h('b', { class: 'ask-t', dir: 'auto' }, b.title), h('div', { class: 'small', dir: 'auto', style: { marginTop: '6px' } }, b.body)));
    else if (b.type === 'secret') {
      const fields = b.fields?.length ? b.fields : [{ name: 'value', label: b.label, kind: 'password' }], multi = fields.length > 1;
      if (b.status === 'pending') {
        const TYPES = { password: 'password', email: 'email', code: 'text', text: 'text' };
        const ins = fields.map((f) => h('input', { class: 'in', type: TYPES[f.kind] || 'password', autocomplete: f.kind === 'code' ? 'one-time-code' : 'off', inputmode: f.kind === 'code' ? 'numeric' : null, dir: 'auto', placeholder: multi ? '' : f.label }));
        const send = (save) => post('/secrets/' + b.id, { values: Object.fromEntries(fields.map((f, i) => [f.name, ins[i].value])), save }).catch((e) => toast(e.message));
        ins.forEach((inp, i) => inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (ins[i + 1]) ins[i + 1].focus(); else send(false); } }));
        el.append(askCard({ pending: true, eyebrow: T('עצרתי לפני הקלדת פרטים', 'I stopped before typing details'), title: h('b', { class: 'ask-t', dir: 'auto' }, b.label),
          what: [b.site ? h('div', { class: 'asksite' }, icon('shield', 14), h('bdi', { dir: 'ltr' }, b.origin || b.site), h('span', { class: 'tiny' }, T('הדף הפתוח בדפדפן של הבוט', "the page open in the bot's browser")))
            : h('div', { class: 'asksite unk' }, T('לא ניתן לאמת לאן זה יוקלד: הערכים יוקלדו בחלון הפעיל במחשב של הבוט', 'Where this will be typed could not be verified: the values go to the active window on the bot\'s computer')),
            ...fields.map((f, i) => (multi ? h('label', { class: 'askfield' }, h('span', { class: 'tiny', dir: 'auto' }, f.label), ins[i]) : ins[i]))],
          undo: T('הערכים מוקלדים ישירות בדף במחשב של הבוט. הבוט לא רואה אותם.', "The values are typed straight into the page on the bot's computer. The bot never sees them."),
          buttons: [h('button', { class: 'yes', onclick: () => send(false) }, multi || b.fields ? T('המשך', 'Continue') : T('שלח', 'Submit')),
            b.canSave ? h('button', { class: 'alt', title: T('הפרטים נשמרים בכספת לבוט הזה בלבד. קוד חד-פעמי לא נשמר.', 'Saved in the vault for this bot only. A one-time code is never saved.'), onclick: () => send(true) }, T('המשך ושמור בכספת', 'Continue and save to vault')) : null,
            h('button', { class: 'no', onclick: () => post('/secrets/' + b.id, { cancel: true }) }, T('ביטול', 'Cancel'))] }));
      }
      else el.append(h('div', { class: 'tool' }, '🔒 ', b.label, b.site ? ' · ' : '', b.site ? h('bdi', { dir: 'ltr' }, b.origin || b.site) : null, ' — ', b.status === 'done' ? T('הוזן', 'entered') + (b.saved ? ' · ' + T('נשמר בכספת', 'saved to vault') : '') : b.status === 'failed' ? T('לא הוקלד', 'not typed') : T('בוטל', 'cancelled')));
    }
  }
  if (m.role === 'assistant') {
    if (m.status === 'streaming' && !blocks.some((b) => b?.type === 'text' && b.text) && !blocks.some((b) => b?.type === 'tool' && b.status === 'running')) el.append(h('div', { class: 'typing' }, h('i'), h('i'), h('i')));
    if (m.status === 'error' && !cut) el.append(h('div', { class: 'err', dir: 'auto' }, '⚠ ' + (m.error || T('שגיאה', 'Error'))));
    if (m.status === 'stopped') el.append(h('div', { class: 'tiny', style: { padding: '0 6px' } }, T('נעצר', 'Stopped')));
    if (cut) el.append(h('div', { class: 'cutchip', role: 'status' }, icon('refresh', 14), T('נקטע בהפעלה מחדש של השרת', 'Interrupted by a server restart')), h('div', { class: 'tiny', style: { padding: '0 6px' } }, T('מה שנכתב עד כה נשמר. כדי להמשיך שלח את הבקשה שוב.', 'What was written so far is kept. Send the request again to continue.')));
    // a turn that ended with nothing to show (the model returned an empty answer): say so instead of an empty bubble
    else if (el.childNodes.length === shownFrom && ['done', 'empty'].includes(m.status)) el.append(h('div', { class: 'emptyans', role: 'status' }, h('b', {}, T('הבוט לא החזיר תשובה', 'The bot returned no answer')), h('div', { class: 'tiny' }, T('המודל סיים בלי לכתוב דבר. אפשר לשלוח שוב את ההודעה או לנסח אותה אחרת.', 'The model finished without writing anything. Send the message again or word it differently.'))));
    if (m.meta?.memory?.text) { // what the bot's live memory loaded for this message
      const mm = m.meta.memory, n = mm.text.split('\n').filter((l) => l.trim()).length;
      const body = h('div', { class: 'memtext', dir: 'auto', style: { display: 'none' } }, mm.text, mm.saved ? h('div', { class: 'tiny', style: { marginTop: '6px' } }, T(`${mm.saved} מהם נמצאו רק בשיחות ישנות ונשמרו במוח.`, `${mm.saved} of these were found only in old conversations and were saved to the Brain.`)) : null);
      el.append(h('button', { class: 'memchip', onclick: () => { body.style.display = body.style.display === 'none' ? '' : 'none'; } }, '🧠 ' + (n === 1 ? T('נזכרתי בדבר אחד', 'Remembered 1 thing') : T(`נזכרתי ב־${n} דברים`, `Remembered ${n} things`)) + (mm.history ? T(' · גם מההיסטוריה', ' · also from history') : '') + (mm.late ? T(' · תוך כדי עבודה', ' · while working') : '')), body);
    }
    if (m.status !== 'streaming' && m.meta?.model) { // meta.model is the model that answered; after a fallback it is not the bot's own model, and that is said
      const fb = !!m.meta.fallbackFrom || /^fallback/.test(m.meta.why || '');
      el.append(h('div', { class: 'msgmeta' }, h('span', {}, fmtTime(m.ts)), h('span', { title: fb && m.meta.fallbackFrom ? T('המודל של הבוט לא היה זמין: ', "The bot's model was unavailable: ") + Prov.modelName(m.meta.fallbackFrom) : null }, (fb ? T('ענה מודל הגיבוי ', 'Answered by the fallback model ') : '') + Prov.modelName(m.meta.model) + (m.meta.effort ? ' · ' + m.meta.effort : '')), m.meta.why?.startsWith('auto') ? h('span', {}, T('אוטומטי', 'auto')) : null, turnUsage(m.meta)));
    }
  }
  return el;
}

// ---------------------------------------------------------------- boot
const hideSplash = () => { const el = document.getElementById('splash'); if (!el) return; (window.__intro || Promise.resolve()).then(() => { el.classList.add('out'); setTimeout(() => el.remove(), 750); }); }; // the intro film plays, then the app appears
(async function boot() {
  try { await refresh(); } catch (e) { hideSplash(); document.body.append(h('div', { class: 'empty' }, T('לא ניתן להתחבר לשרת', 'Cannot reach the server'), h('br'), String(e.message))); return; }
  window.addEventListener('cb-update', () => { renderSidebar(); if (route.name === 'settings' && route.id === 'updates') renderMain(); });
  Upd.init();
  Prov.loadProviders();
  hideSplash();
  connect();
  render();
  if (/^#?\/?$/.test(location.hash)) history.replaceState(null, '', '#/dashboard'); // the app opens on the dashboard
  onRoute();
  if (!native.available && window.Notification && Notification.permission === 'default') document.addEventListener('click', () => Notification.requestPermission(), { once: true });
  document.addEventListener('click', (e) => { const n = e.target.closest?.('.wl'); if (n) go('#/brain/' + encodeURIComponent(n.dataset.note)); });
  // a link in a bot's text that points inside the app is never a navigation of this window (see openInternal)
  const inner = (e) => { const a = e.target.closest?.('a.ilink'); if (!a || (e.type === 'keydown' && e.key !== 'Enter')) return; e.preventDefault(); openInternal(a.dataset.href || ''); };
  document.addEventListener('click', inner); document.addEventListener('keydown', inner);
})();
function render() { renderSidebar(); }
// Where a link that points inside the app leads. A bot's file opens in the side panel (as text, an image or a
// download, never as a live page of the app); an artifact opens in its viewer; a screen of the app is just shown.
function openInternal(href) {
  let u; try { u = new URL(href, location.origin); } catch { return; }
  if (u.origin !== location.origin) return;
  const file = /^\/api\/bots\/([^/]+)\/file$/.exec(u.pathname), art = /^\/api\/bots\/([^/]+)\/artifacts\/([\w-]+)(?:\/raw)?$/.exec(u.pathname);
  if (file && u.searchParams.get('path')) return openFile(decodeURIComponent(file[1]), u.searchParams.get('path'));
  if (art) return openArtifact(decodeURIComponent(art[1]), art[2]);
  if (u.pathname === '/' && /^#\//.test(u.hash)) return go(u.hash);
  if (u.pathname.startsWith('/downloads/')) { const a = h('a', { href: u.pathname, download: u.pathname.split('/').pop() }); document.body.append(a); a.click(); a.remove(); return; }
  toast(T('הקישור הזה לא נפתח מתוך שיחה.', 'This link cannot be opened from a conversation.'));
}
