// Small UI toolkit: DOM helper, icons, markdown, API client, toasts, modals, native bridge.
export const S = { dashboard: { widgets: [], suggestions: [] }, bots: [], routines: [], settings: {}, models: [], efforts: [], devices: [], inbox: [], vm: {}, lang: localStorage.cbLang || 'he' };
export const T = (he, en) => (S.lang === 'he' ? he : en ?? he);

for (const m of ['replaceChildren', 'append']) { const o = Element.prototype[m]; Element.prototype[m] = function (...k) { return o.apply(this, k.flat(Infinity).filter((x) => x != null && x !== false)); }; }
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && k !== 'list') { try { el[k] = v; } catch { el.setAttribute(k, v); } }
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}
const P = {
  hangup: 'M3 15c5-5.5 13-5.5 18 0l-2.6 2.4-3.4-2v-2.6c-2-.6-4-.6-6 0v2.6l-3.4 2z', micoff: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3M4 3l16 18',
  plus: 'M12 5v14M5 12h14', back: 'M15 6l-6 6 6 6', send: 'M12 19V5M5 12l7-7 7 7', stop: 'M7 7h10v10H7z', mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3', clip: 'M21 11l-9 9a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8-8',
  monitor: 'M3 5h18v11H3zM8 20h8M12 16v4', mypc: 'M3 5h18v11H3zM8 20h8M12 16v4M9 13c.5-1.500 1.600-2.200 3-2.200s2.500.700 3 2.200M12 7.200a1.600 1.600 0 1 0 0 3.200 1.600 1.600 0 0 0 0-3.200z', gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 12a7 7 0 0 0-.1-1.3l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2.2-1.3L14 3h-4l-.4 2.5a7 7 0 0 0-2.2 1.3l-2.3-1-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .9.1 1.3l-2 1.5 2 3.4 2.3-1c.6.6 1.4 1 2.2 1.3L10 21h4l.4-2.5c.8-.3 1.6-.7 2.2-1.3l2.3 1 2-3.4-2-1.5c.1-.4.1-.9.1-1.3z',
  brain: 'M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 0V7a3 3 0 0 0-3-3zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 0', clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2', bell: 'M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7zM10 20a2 2 0 0 0 4 0', devices: 'M3 5h13v9H3zM1 17h17M19 8h3v11h-5', watch: 'M12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM12 9.500v2.500l1.500 1.500M9 6.800l.700-3.800h4.600l.700 3.800M9 17.200l.700 3.800h4.600l.700-3.800', x: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12l5 5 9-10', file: 'M6 3h8l4 4v14H6zM14 3v4h4', spark: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z', hand: 'M8 12V5a1.5 1.5 0 0 1 3 0v6V4a1.5 1.5 0 0 1 3 0v7V6a1.5 1.5 0 0 1 3 0v8c0 4-2 7-6 7s-5-2-7-6l-1-2a1.5 1.5 0 0 1 2.600-1.500z', rec: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z', wave: 'M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4',
  star: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 17l-5.2 2.700 1-5.900-4.300-4.100 5.900-.800z', pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7', eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', eyeoff: 'M4 4l16 16M10 6a9 9 0 0 1 2-.2c6 0 10 6.200 10 6.200a17 17 0 0 1-3 3.500M6.500 7.500A17 17 0 0 0 2 12s4 7 10 7c1.500 0 2.900-.400 4.100-1', folder: 'M3 6h6l2 2h10v11H3z', side: 'M3 5h18v14H3zM9 5v14', chev: 'M9 6l6 6-6 6', unread: 'M4 6h16v12H4zM4 7l8 6 8-6',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z', chat: 'M4 5h16v11H10l-5 4v-4H4z',
  up: 'M6 15l6-6 6 6', down: 'M6 9l6 6 6-6', plug: 'M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v3',
  vault: 'M4 5h16v14H4zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM7 19v2M17 19v2', usage: 'M5 20V10M12 20V4M19 20v-7', bug: 'M9 6.5a3 3 0 0 1 6 0M8 9h8v5a4 4 0 0 1-8 0zM12 11v7M4 12h4M16 12h4M5 7.5l3 2M19 7.5l-3 2M5 18l3-2M19 18l-3-2',
  dots: 'M5 12h.01M12 12h.01M19 12h.01', bare: 'M3 5h18v14H3zM9 9H7v2M15 9h2v2M9 15H7v-2M15 15h2v-2', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', play: 'M7 5l12 7-12 7z', dl: 'M12 4v11M7 11l5 5 5-5M5 20h14', search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4', edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4', refresh: 'M4 12a8 8 0 0 1 14-5l2-2v6h-6l2-2a5.500 5.500 0 0 0-9.500 3M20 12a8 8 0 0 1-14 5l-2 2v-6h6l-2 2a5.500 5.500 0 0 0 9.500-3', kbd: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10', expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5', shield: 'M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6z', cloud: 'M7 18a4 4 0 0 1 0-8 5 5 0 0 1 9.600-1.500A4.500 4.500 0 0 1 17 18z',
};
export const icon = (n, s) => h('span', { class: 'ic', html: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"${s ? ` style="width:${s}px;height:${s}px"` : ''}><path d="${P[n] || P.dots}"/></svg>` }).firstChild;
export const ibtn = (n, title, onclick, cls = '') => h('button', { class: 'iconbtn ' + cls, title, 'aria-label': title, onclick }, icon(n));

// ---- API
export async function api(path, { method = 'GET', body, raw } = {}) {
  const r = await fetch('/api' + path, { method, headers: { 'X-CB': '1', ...(body && !raw ? { 'content-type': 'application/json' } : {}) }, body: raw ? body : body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
  return j;
}
export const post = (p, body) => api(p, { method: 'POST', body: body || {} });
export const patch = (p, body) => api(p, { method: 'PATCH', body });
export const del = (p) => api(p, { method: 'DELETE' });

export function toast(text, ms = 2600) {
  const t = h('div', { class: 'toast' }, text);
  document.getElementById('toasts').append(t);
  setTimeout(() => t.remove(), ms);
}
// A sheet over the page. It is a dialog for assistive technology: named by its title, focus moves into it and stays in
// it (Tab cycles), Esc closes it, and on close focus returns to the control that opened it.
const openModals = [];
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
const focusables = (el) => [...el.querySelectorAll(FOCUSABLE)].filter((x) => x.offsetParent !== null || x === document.activeElement);
let dlgN = 0;
export function modal(content, { onclose } = {}) {
  const root = document.getElementById('modal-root');
  const opener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
  const m = h('div', { class: 'modal', onmousedown: (e) => { if (e.target === m) close(); } }, content);
  let shut = false;
  const close = () => { if (shut) return; shut = true; obs?.disconnect(); const i = openModals.indexOf(entry); if (i >= 0) openModals.splice(i, 1); m.remove(); onclose?.(); if (opener?.isConnected) try { opener.focus({ preventScroll: true }); } catch {} };
  const entry = { m, close };
  const name = () => { // the sheet's own title names the dialog; sheets redraw themselves, so this is redone on every redraw
    const t = content.querySelector?.('.head .ttl b, .head b, h2, h3, .body > p, .body p');
    if (t) { if (!t.id) t.id = 'dlg-t' + ++dlgN; content.setAttribute('aria-labelledby', t.id); } else content.removeAttribute?.('aria-labelledby');
    if (openModals.at(-1) === entry && !m.contains(document.activeElement)) try { content.focus({ preventScroll: true }); } catch {}
  };
  let obs = null;
  if (content.setAttribute) {
    content.setAttribute('role', 'dialog'); content.setAttribute('aria-modal', 'true'); content.tabIndex = -1;
    obs = new MutationObserver(name); obs.observe(content, { childList: true });
  }
  root.append(m); openModals.push(entry);
  if (content.setAttribute) { name(); setTimeout(() => { if (!shut && !m.contains(document.activeElement)) name(); }, 60); }
  return close;
}
document.addEventListener('keydown', (e) => {
  const top = openModals.at(-1); if (!top || e.defaultPrevented) return;
  if (document.querySelector('.popmenu-back')) return; // a menu above the sheet handles its own keys
  if (e.key === 'Escape') { e.preventDefault(); top.close(); return; }
  if (e.key !== 'Tab') return;
  const f = focusables(top.m); if (!f.length) { e.preventDefault(); return; }
  const first = f[0], last = f.at(-1), cur = document.activeElement;
  if (!top.m.contains(cur) || cur === top.m.firstElementChild) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
  else if (e.shiftKey && cur === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && cur === last) { e.preventDefault(); first.focus(); }
});
// Names for controls that are drawn without one, in one place: a switch takes the title of its row, an icon-only button
// takes its tooltip, and a field takes the label drawn above it. Runs after every change to the page.
let a11yT = 0, a11yN = 0;
function a11yPass() {
  a11yT = 0;
  const idOf = (el) => el.id || (el.id = 'lb' + ++a11yN);
  for (const el of document.querySelectorAll('[role=switch]:not([aria-label]):not([aria-labelledby])')) {
    const rowEl = el.closest('.srow, .prow, .mprow, .row, label, .card'); const t = rowEl?.querySelector('.grow > div:first-child, .grow > b, .grow, b, span');
    if (t && t !== el && !t.contains(el) && t.textContent.trim()) el.setAttribute('aria-labelledby', idOf(t)); else if (el.title) el.setAttribute('aria-label', el.title);
  }
  for (const el of document.querySelectorAll('button:not([aria-label]):not([aria-labelledby]):not([role=switch])')) { if (!el.textContent.trim() && el.title) el.setAttribute('aria-label', el.title); }
  for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=file]):not([aria-label]):not([aria-labelledby]), select:not([aria-label]):not([aria-labelledby]), textarea:not([aria-label]):not([aria-labelledby])')) {
    if (el.closest('label')) continue;
    let t = el.previousElementSibling; if (!t?.matches?.('label.f')) t = el.parentElement?.previousElementSibling?.matches?.('label.f') ? el.parentElement.previousElementSibling : null;
    if (!t) { const r = el.closest('.srow'); t = r?.querySelector('.grow > div:first-child, .grow'); if (t && (t.contains(el) || !t.textContent.trim())) t = null; }
    if (t) el.setAttribute('aria-labelledby', idOf(t)); else if (el.title && !el.placeholder) el.setAttribute('aria-label', el.title);
  }
}
if (typeof MutationObserver !== 'undefined') new MutationObserver(() => { if (!a11yT) a11yT = setTimeout(a11yPass, 120); }).observe(document.documentElement, { childList: true, subtree: true });
// A switch: says its state to assistive technology (the look comes from the "on" class).
export function setSwitch(b, on) { b.classList.toggle('on', !!on); b.setAttribute('aria-checked', on ? 'true' : 'false'); return b; }
export function confirmDlg(text, okLabel = T('אישור', 'OK'), danger) {
  return new Promise((res) => {
    const close = modal(h('div', { class: 'sheet', style: { width: 'min(420px,100%)' } }, h('div', { class: 'body' }, h('p', { style: { margin: '6px 0 0', fontSize: '16px' } }, text)),
      h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => { res(false); close(); } }, T('ביטול', 'Cancel')), h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => { res(true); close(); } }, okLabel))), { onclose: () => res(false) });
  });
}

// Per-device look & feel (stored on this device only): theme, accent colour.
export function applyPrefs(botColor) {
  const root = document.documentElement, th = localStorage.cbTheme || 'dark';
  root.dataset.theme = th === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : th;
  if (botColor !== undefined) applyPrefs.bot = botColor;
  const acc = localStorage.cbAccent || '#d97757', c = acc === 'bot' ? applyPrefs.bot || '#d97757' : acc;
  root.style.setProperty('--acc', /^#fff|^#f2f2f3/i.test(c) ? '#d97757' : c); root.style.setProperty('--acc2', c);
}
matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => applyPrefs());
export function promptDlg(title, value = '', okLabel = T('שמור', 'Save')) {
  return new Promise((res) => {
    const inp = h('input', { class: 'in', value, dir: 'auto', onkeydown: (e) => { if (e.key === 'Enter') { res(inp.value.trim()); close(); } } });
    const close = modal(h('div', { class: 'sheet', style: { width: 'min(420px,100%)' } }, h('div', { class: 'body' }, h('p', { style: { margin: '4px 0 10px', fontSize: '16px', fontWeight: 600 } }, title), inp),
      h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => { res(null); close(); } }, T('ביטול', 'Cancel')), h('button', { class: 'btn primary', onclick: () => { res(inp.value.trim()); close(); } }, okLabel))), { onclose: () => res(null) });
    setTimeout(() => inp.focus(), 30);
  });
}
// Small popup menu at a screen position. items: [{icon, label, onclick, danger}] or null for a divider.
// A menu opened by a long-press appears while the finger is still down: lifting it (and the right-click / mouse events
// the browser makes up for a long-press) must not count as "pressed outside", so the backdrop starts closing the menu
// only after that finger is up.
let fingers = 0, lastTouch = 0;
addEventListener('touchstart', (e) => { fingers = e.touches.length; lastTouch = Date.now(); }, { capture: true, passive: true });
for (const ev of ['touchend', 'touchcancel']) addEventListener(ev, (e) => { fingers = e.touches.length; lastTouch = Date.now(); }, { capture: true, passive: true });
export function popMenu(x, y, items) {
  document.querySelector('.popmenu-back')?.remove();
  let armed = fingers === 0 && Date.now() - lastTouch > 700; // opened with a mouse: an outside press closes at once
  const arm = () => setTimeout(() => { armed = true; }, 350);
  const out = (e) => { if (e.target !== back) return; e.preventDefault(); if (armed) back.remove(); };
  const back = h('div', { class: 'popmenu-back', onmousedown: (e) => { if (Date.now() - lastTouch > 700) out(e); }, onclick: out, oncontextmenu: out });
  if (!armed) { if (fingers === 0) arm(); else { const up = () => { if (fingers === 0) { removeEventListener('touchend', up); removeEventListener('touchcancel', up); arm(); } }; addEventListener('touchend', up); addEventListener('touchcancel', up); } }
  const m = h('div', { class: 'popmenu' }, items.map((it) => (it ? h('button', { class: it.danger ? 'danger' : '', onclick: () => { if (!armed) return; back.remove(); it.onclick(); } }, icon(it.icon), h('span', {}, it.label)) : h('hr'))));
  back.append(m); document.body.append(back);
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px'; m.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
}
// Right-click, long-press (touch) -> open(x, y). On a phone both our own timer and the browser's "contextmenu" fire for
// the same long-press: whichever comes first opens the menu, the other is ignored.
export function onMenu(el, open) {
  let t = null, at = 0, sx = 0, sy = 0;
  const go = (x, y) => { if (Date.now() - at < 1200) return; at = Date.now(); open(x, y); };
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); clearTimeout(t); t = null; if (Date.now() - lastTouch < 1500 || fingers) el._held = true; go(e.clientX, e.clientY); });
  el.addEventListener('touchstart', (e) => {
    el._held = false; clearTimeout(t);
    if (e.touches.length !== 1) return;
    const p = e.touches[0]; sx = p.clientX; sy = p.clientY;
    t = setTimeout(() => { t = null; el._held = true; go(sx, sy); }, 480);
  }, { passive: true });
  el.addEventListener('touchmove', (e) => { const p = e.touches[0]; if (!p || Math.hypot(p.clientX - sx, p.clientY - sy) > 10) { clearTimeout(t); t = null; } }, { passive: true }); // a finger always trembles a little
  for (const ev of ['touchend', 'touchcancel']) el.addEventListener(ev, () => { clearTimeout(t); t = null; }, { passive: true });
  el.addEventListener('click', (e) => { if (el._held) { el._held = false; e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  el.style.webkitTouchCallout = 'none';
  return el;
}

// ---- helpers
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmtSize = (n) => (n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n > 1e3 ? Math.round(n / 1e3) + ' KB' : n + ' B');
export function fmtTime(ts) {
  const d = new Date(ts), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(S.lang === 'he' ? 'he-IL' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  if (now - d < 6 * 864e5) return d.toLocaleDateString(S.lang === 'he' ? 'he-IL' : 'en-GB', { weekday: 'short' });
  return d.toLocaleDateString(S.lang === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'numeric' });
}
// ---- bot faces: a coloured shape with two eyes that blinks, perks up on hover and moves while the bot works
const wavy = (n, amp, r = 41, rot = 0) => { let d = ''; for (let i = 0; i < 72; i++) { const t = (i / 72) * Math.PI * 2; const rr = r + amp * Math.cos(n * t + rot); d += (i ? 'L' : 'M') + (50 + rr * Math.sin(t)).toFixed(1) + ' ' + (50 - rr * Math.cos(t)).toFixed(1); } return d + 'z'; };
export const SHAPES = [
  ['circle', 'M50 6a44 44 0 1 0 0 88a44 44 0 1 0 0-88z'],
  ['squircle', 'M50 6C84 6 94 16 94 50S84 94 50 94 6 84 6 50 16 6 50 6z'],
  ['flower', wavy(8, 4.5)],
  ['star', wavy(5, 7, 40)],
  ['clover', wavy(4, 6.5, 40, Math.PI)],
  ['pick', 'M50 8C63 8 93 60 89 77S65 94 50 94 15 93 11 77 37 8 50 8z'],
  ['blob', 'M53 6C77 4 97 25 93 51S77 96 49 94 7 81 6 54 27 8 53 6z'],
  ['egg', 'M50 5C73 5 90 31 90 57S72 95 50 95 10 83 10 57 27 5 50 5z'],
];
const hashOf = (s) => { let x = 7; for (const c of String(s || '')) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x; };
export const shapeOf = (bot) => { const i = SHAPES.findIndex((q) => q[0] === bot.shape); return i >= 0 ? i : hashOf(bot.id || bot.name) % SHAPES.length; };
// a colour moved toward white (t > 0) or toward black (t < 0); a colour that is not #rrggbb stays as it is
const tone = (hex, t) => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return esc(hex || '#d97757'); const n = parseInt(m[1], 16), to = t > 0 ? 255 : 0, k = Math.abs(t); return '#' + [n >> 16, (n >> 8) & 255, n & 255].map((c) => Math.round(c + (to - c) * k).toString(16).padStart(2, '0')).join(''); };
let faceN = 0;
const workKind = new Map(); // bot id -> 0 typing | 1 hammer | 2 wrench, while it works
// The hands of a working bot (in the bot's own colour, lit like the body) and the tool they hold.
function workHands(gid, wv) {
  const hand = (cls, cx, cy) => `<g class="${cls}"><circle cx="${cx}" cy="${cy}" r="9.5" fill="url(#${gid}b)"/><circle cx="${cx}" cy="${cy}" r="9.5" fill="url(#${gid}h)"/></g>`;
  const metal = `<linearGradient id="${gid}m" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#eef1f5"/><stop offset=".5" stop-color="#aab0ba"/><stop offset="1" stop-color="#6d727c"/></linearGradient><linearGradient id="${gid}w" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#d79a55"/><stop offset="1" stop-color="#8f5a24"/></linearGradient>`;
  if (wv === 1) return `<defs>${metal}</defs><g class="fhands">${hand('fhandl', 24, 88)}` +
    `<g class="fswing"><rect x="74.5" y="50" width="7" height="34" rx="3.5" fill="url(#${gid}w)"/><rect x="64" y="40" width="28" height="14" rx="4" fill="url(#${gid}m)"/><rect x="64" y="40" width="28" height="4.5" rx="2.2" fill="#fff" opacity=".35"/>${hand('', 78, 80)}</g>` +
    `<g class="fspark" stroke="#ffd166" stroke-width="3" stroke-linecap="round" fill="none"><path d="M108 66l5 -6M112 76h7M108 87l5 5"/></g></g>`;
  if (wv === 2) return `<defs>${metal}</defs><g class="fhands">${hand('fhandl', 24, 88)}` +
    `<path d="M97 80l6.5 3.7v7.6l-6.5 3.7-6.5-3.7v-7.6z" fill="url(#${gid}m)"/><circle cx="97" cy="87.5" r="2.6" fill="#4b4f57"/>` +
    `<g class="fturn"><path d="M60 82.5h27a9 9 0 1 1 0 10H60a5 5 0 0 1 0-10z" fill="url(#${gid}m)"/><circle cx="97" cy="87.5" r="5.2" fill="#2b2d33"/>${hand('', 64, 87.5)}</g></g>`;
  return `<g class="fhands">${hand('ftapl', 27, 90)}${hand('ftapr', 73, 90)}<g class="fkeys" fill="#fff"><circle cx="20" cy="104" r="1.8"/><circle cx="34" cy="105" r="1.8"/><circle cx="66" cy="105" r="1.8"/><circle cx="80" cy="104" r="1.8"/></g></g>`;
}
const darkColor = (hex) => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return false; const n = parseInt(m[1], 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 < 0.3; };
export const statusText = (s) => ({ thinking: T('חושב…', 'Thinking…'), writing: T('כותב…', 'Writing…'), working: T('עובד…', 'Working…'), computer: T('משתמש במחשב…', 'Using the computer…'), device: T('שולט במכשיר…', 'Controlling a device…'), waiting: T('ממתין לך', 'Waiting for you'), provider: T('ממתין לספק המודל…', 'Waiting for the model provider…') }[s] || '');
// One construction for every bot: a shape and two leaning eyes. At rest it only blinks and lets its gaze drift;
// its motion changes with what the bot is doing (thinking / working / waiting for you / just finished).
export function avatar(bot, cls = '', status) {
  const color = bot.color || '#d97757', hsh = hashOf(bot.id || bot.name), eye = darkColor(color) ? '#fff' : '#17171a';
  const [rx, ry] = [[5, -5], [0, -3], [-4, -4], [4, -1], [0, -6]][hsh % 5]; // each bot rests its gaze somewhere else
  const st = status === 'waiting' ? 'wait' : status === 'thinking' ? 'think' : status ? 'work' : bot._doneAt && Date.now() - bot._doneAt < 2600 && status !== undefined ? 'done' : '';
  const gid = 'fa' + (++faceN).toString(36), d = SHAPES[shapeOf(bot)][1];
  // what a working bot does with its hands is picked once per stretch of work: typing in the air, hammering, or turning a wrench
  const key = bot.id || bot.name; let wv = 0;
  if (st === 'work') { if (!workKind.has(key)) workKind.set(key, Math.floor(Math.random() * 3)); wv = workKind.get(key); } else if (status !== undefined) workKind.delete(key);
  const a = h('div', { class: 'avatar face ' + cls + (st ? ' ' + st + (st === 'work' ? ' wv' + wv : '') : ''), title: status ? statusText(status) : null, style: { '--d': -(hsh % 50) / 10 + 's', '--now': -(Date.now() % 600000) / 1000 + 's' }, html:
    // a solid body: lit from the upper left (a light tint there, the bot's colour, a darker shade at the lower right),
    // a soft highlight, a shade along the bottom, and a shadow on the ground under it. Gradients only, no filters.
    `<svg viewBox="-7 -7 114 114" aria-hidden="true"><defs>` +
    `<radialGradient id="${gid}b" cx="34%" cy="26%" r="82%"><stop offset="0" stop-color="${tone(color, 0.38)}"/><stop offset=".45" stop-color="${esc(color)}"/><stop offset="1" stop-color="${tone(color, -0.42)}"/></radialGradient>` +
    `<radialGradient id="${gid}h" cx="33%" cy="22%" r="36%"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>` +
    `<linearGradient id="${gid}s" x1="0" y1="0" x2="0" y2="1"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".3"/></linearGradient>` +
    `<radialGradient id="${gid}g"><stop offset="0" stop-color="#000" stop-opacity=".5"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient></defs>` +
    `<ellipse class="fshadow" cx="50" cy="99" rx="34" ry="6.5" fill="url(#${gid}g)"/>` +
    `<g class="fbody"><path d="${d}" fill="url(#${gid}b)"/><path d="${d}" fill="url(#${gid}s)"/><path d="${d}" fill="url(#${gid}h)"/><g class="fgaze" style="transform:translate(${rx}px,${ry}px)" data-rx="${rx}" data-ry="${ry}"><g class="feyes" fill="${eye}" stroke="${eye}">` +
    `<g class="fpair"><g transform="rotate(-20 39 46)"><rect class="feye" x="35" y="36.5" width="8" height="19" rx="4" stroke="none"/></g><g transform="rotate(-20 60 46)"><rect class="feye" x="55" y="34" width="10" height="24" rx="5" stroke="none"/></g></g>` +
    `<g class="fhappy" fill="none" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"><path d="M32 51q7-11 14 0"/><path d="M54 51q7-11 14 0"/></g>` +
    `<g class="fbang" stroke="none"><path d="M45.5 27h9l-1.8 30h-5.4z"/><circle cx="50" cy="67" r="5.2"/></g></g></g></g>` +
    (st === 'work' ? workHands(gid, wv) : '') + `</svg>` });
  if (status !== undefined) a.append(h('i', { class: 'dot ' + (status === 'waiting' ? 'wait' : status ? 'busy' : 'idle') }));
  return a;
}
// On hover the eyes follow the pointer.
let gazeEl = null;
document.addEventListener('mousemove', (e) => {
  const host = e.target.closest?.('.botrow, .tile, .pillbot, .dhero, .shapes button, .avatar.face');
  const g = host?.querySelector('.fgaze') || null;
  if (gazeEl && gazeEl !== g) gazeEl.style.transform = `translate(${gazeEl.dataset.rx}px,${gazeEl.dataset.ry}px)`;
  gazeEl = g; if (!g) return;
  const r = g.ownerSVGElement.getBoundingClientRect(), dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2), len = Math.hypot(dx, dy) || 1, k = Math.min(1, len / 60) * 9;
  g.style.transform = `translate(${((dx / len) * k).toFixed(1)}px,${((dy / len) * k).toFixed(1)}px)`;
}, { passive: true });

// ---- text direction. A line is laid out by what it is written in, not by its first word: a Hebrew sentence that opens
// with an English name is still a right-to-left line. null = no letters at all (the surrounding direction applies).
const RTL_RE = /[֐-ࣿיִ-﷿ﹰ-ﻼ]/g, LTR_RE = /[A-Za-zÀ-ɏͰ-ԯ]/g;
export function dirOf(text) {
  const t = String(text || '').replace(/`[^`\n]*`|https?:\/\/\S+|[\w.+-]+@[\w-]+\.[\w.-]+/g, ' '); // code and addresses are Latin by nature and say nothing about the sentence
  const r = (t.match(RTL_RE) || []).length, l = (t.match(LTR_RE) || []).length;
  if (!r && !l) return null;
  if (!r) return 'ltr'; if (!l) return 'rtl';
  const first = /[֐-ࣿיִ-﷿ﹰ-ﻼA-Za-zÀ-ɏͰ-ԯ]/.exec(t)[0];
  return /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(first) || r >= l ? 'rtl' : 'ltr';
}
const dirAttr = (text) => { const d = dirOf(text); return d ? ` dir="${d}"` : ''; };
// #tag / @name: kept in one piece, with the sign on the side it was typed on ("#S09" never shows as "S09#").
const TAG_RE = /(^|[\s(\[{>])([#@][\p{L}\p{N}_][\p{L}\p{N}_.\-]*)/gu;
/** Plain text as nodes, one block per line, each with its own direction. For text the user typed. */
export function plainEl(text, cls = '') {
  const el = h('div', { class: cls });
  const d = dirOf(text); if (d) el.dir = d;
  for (const line of String(text ?? '').split('\n')) {
    const ln = h('div', { class: 'ln' }); const ld = dirOf(line); if (ld) ln.dir = ld;
    let i = 0; TAG_RE.lastIndex = 0; let m;
    while ((m = TAG_RE.exec(line))) { const at = m.index + m[1].length; if (at > i) ln.append(line.slice(i, at)); ln.append(h('bdi', {}, m[2])); i = at + m[2].length; }
    if (i < line.length) ln.append(line.slice(i));
    if (!line) ln.append(h('br'));
    el.append(ln);
  }
  return el;
}

// ---- markdown (safe: everything is escaped first)
// Links: http(s) and mailto open in a new tab with no referrer and no handle on this window. An address inside the app
// ("/api/bots/…/file…") is never a navigation: it is handed to the app (app.js: openInternal), which shows the file in
// the side panel. Every other scheme (javascript:, data:, vbscript:, file:, …) is dropped and only the text stays.
// Images: an address on this server is shown; any other becomes a placeholder that loads on a press (WitUI.image).
const safeHref = (u) => (/^(https?:\/\/|mailto:)/i.test(u) ? 'ext' : /^\/(?!\/)/.test(u) ? 'int' : '');
function inline(s) {
  const codes = [], keep = [];
  const hold = (html) => { keep.push(html); return `\u0002${keep.length - 1}\u0002`; };
  s = String(s).replace(/[\u0001\u0002]/g, ''); // the markers below are ours alone: one inside an attribute (a link's address) would be replaced with held HTML — so none comes from the text, and no address takes one in
  s = s.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(c); return `\u0001${codes.length - 1}\u0001`; });
  s = esc(s)
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, u) => (/^(https?:\/\/|\/(?!\/)|data:image\/(png|jpe?g|gif|webp);)/i.test(u) ? hold(`<span class="ximg-slot" data-u="${u}" data-alt="${alt}"></span>`) : alt))
    .replace(/\[([^\]]+)\]\(([^)\s\u0002]+)\)/g, (m, t, u) => { const k = safeHref(u); return k === 'ext' ? `<a href="${u}" target="_blank" rel="noopener noreferrer" dir="auto">${t}</a>` : k === 'int' ? `<a class="ilink" role="link" tabindex="0" data-href="${u}" dir="auto">${t}</a>` : /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(u) ? t : m; })
    .replace(/\[\[([^\]|\u0002]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => hold(`<span class="wl" data-note="${a}">`) + `${b || a}</span>`)
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<i>$2</i>').replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1<i>$2</i>').replace(/~~([^~\n]+)~~/g, '<s>$1</s>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)\u0002]*[^\s<).,;:!?\u0002])/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer" dir="ltr">$2</a>')
    .replace(TAG_RE, (m, pre, tag) => `${pre}<bdi>${tag}</bdi>`);
  return s.replace(/\u0002(\d+)\u0002/g, (_, i) => keep[i]).replace(/\u0001(\d+)\u0001/g, (_, i) => `<code>${esc(codes[i])}</code>`);
}
// `slots` (optional) collects the source of every ```ui block; the block itself becomes a placeholder that mdEl fills.
// a list item (or one line of a longer paragraph): isolated, in its own direction, without moving the bullet
const bi = (t) => `<span class="bi"${dirAttr(t)}>${inline(t)}</span>`;
export function md(src, slots) {
  const lines = String(src || '').replace(/\r/g, '').split('\n');
  let out = '', i = 0;
  const listStack = [];
  const closeLists = (to = 0) => { while (listStack.length > to) out += `</li></${listStack.pop().t}>`; };
  while (i < lines.length) {
    let l = lines[i];
    const fence = l.match(/^\s*```(\w*)/);
    if (fence) {
      closeLists(); const buf = []; i++; while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]); const closed = i < lines.length; i++;
      if (fence[1] === 'ui' && slots && window.WitUI) { slots.push({ src: buf.join('\n'), closed }); out += `<div class="wu-slot" data-i="${slots.length - 1}"></div>`; continue; }
      out += `<pre><code>${esc(buf.join('\n'))}</code></pre>`; continue;
    }
    if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      closeLists();
      const row = (x) => x.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      let t = '<table><thead><tr>' + row(l).map((c) => `<th>${bi(c)}</th>`).join('') + '</tr></thead><tbody>'; i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) t += '<tr>' + row(lines[i++]).map((c) => `<td>${bi(c)}</td>`).join('') + '</tr>';
      out += t + '</tbody></table>'; continue;
    }
    const hd = l.match(/^(#{1,4})\s+(.*)/);
    if (hd) { closeLists(); out += `<h${hd[1].length}${dirAttr(hd[2])}>${inline(hd[2])}</h${hd[1].length}>`; i++; continue; }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(l)) { closeLists(); out += '<hr>'; i++; continue; }
    const li = l.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)/);
    if (li) {
      const depth = Math.floor(li[1].replace(/\t/g, '  ').length / 2), t = /\d/.test(li[2]) ? 'ol' : 'ul';
      while (listStack.length > depth + 1) out += `</li></${listStack.pop().t}>`;
      if (listStack.length === depth + 1) out += '</li><li>'; else { while (listStack.length < depth + 1) { out += `<${t}><li>`; listStack.push({ t }); } }
      const cb = li[3].match(/^\[( |x|X)\]\s+(.*)/);
      out += cb ? `<input type="checkbox" disabled ${cb[1] !== ' ' ? 'checked' : ''}> ${bi(cb[2])}` : bi(li[3]); i++; continue;
    }
    if (/^\s*>/.test(l)) { closeLists(); const buf = []; while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, '')); out += `<blockquote>${md(buf.join('\n'))}</blockquote>`; continue; }
    if (!l.trim()) { closeLists(); i++; continue; }
    if (listStack.length && /^\s{2,}\S/.test(l)) { out += '<br>' + bi(l.trim()); i++; continue; }
    closeLists();
    const buf = [l]; i++;
    while (i < lines.length && lines[i].trim() && !/^(\s*```|#{1,4}\s|\s*([-*+]|\d+[.)])\s|\s*>|\s*\|.*\|\s*$)/.test(lines[i])) buf.push(lines[i++]);
    out += `<p${dirAttr(buf.join(' '))}>${buf.length > 1 ? buf.map(bi).join('<br>') : inline(buf[0])}</p>`;
  }
  closeLists();
  return out;
}
// opts: { key, streaming, onAction } — with a key, the interface blocks in the text keep their state between redraws.
export function mdEl(text, opts = {}) {
  const slots = [], el = h('div', { class: 'md', dir: dirOf(String(text || '').replace(/```[\s\S]*?(```|$)/g, ' ')) || 'auto', html: md(text, slots) });
  el.querySelectorAll('.ximg-slot').forEach((x) => { // an image: shown when it is on this server, a press-to-load placeholder otherwise
    const u = x.dataset.u, alt = x.dataset.alt || '';
    if (window.WitUI?.image) x.replaceWith(window.WitUI.image(u, { alt }));
    else if (/^(\/(?!\/)|data:image\/)/.test(u)) x.replaceWith(h('img', { src: u, alt }));
    else x.replaceWith(h('span', { class: 'tiny' }, alt || T('תמונה', 'image')));
  });
  if (slots.length) el.querySelectorAll('.wu-slot').forEach((slot) => {
    const s = slots[Number(slot.dataset.i)]; if (!s) return;
    try {
      const o = { streaming: !!opts.streaming && !s.closed, onAction: opts.onAction, readonly: !opts.onAction, dir: S.lang === 'he' ? 'rtl' : 'ltr' };
      slot.replaceWith(opts.key ? window.WitUI.mount(opts.key + ':' + slot.dataset.i, s.src, o) : window.WitUI.render(s.src, o));
    } catch (e) { console.error('ui block', e); slot.replaceWith(h('pre', {}, h('code', {}, s.src))); }
  });
  return el;
}

// ---- native bridge (Android app / desktop app). See docs/CLIENT_CONTRACT.md
let nid = 1; const waits = new Map(); const listeners = new Map();
const channel = window.WitBoxNative ? (s) => window.WitBoxNative.postMessage(s) : window.ipc ? (s) => window.ipc.postMessage(s) : null;
// The app hands this page a key, into the page itself (cbNative.key, which only the app can call here): a frame inside
// the page (a widget, an artifact) never sees it, and the app takes commands only with it. An app from before this
// answers "_hello" with an error or not at all, and is then talked to as before.
let bridgeKey = null, greeted = null;
const hello = () => greeted ||= new Promise((res) => { const id = nid++; waits.set(id, () => res()); setTimeout(() => { if (waits.delete(id)) res(); }, 3000); channel(JSON.stringify({ id, cmd: '_hello', args: {} })); });
window.cbNative = {
  key(k) { bridgeKey = String(k); },
  resolve(id, obj) { const w = waits.get(id); if (w) { waits.delete(id); w(obj || {}); } },
  emit(ev, data) { for (const f of listeners.get(ev) || []) try { f(data || {}); } catch (e) { console.error(e); } },
};
export const native = {
  available: !!channel,
  platform: /WitBoxApp\/[\w.+-]+ \((\w+)\)/.exec(navigator.userAgent)?.[1] || null, // the version may carry an edition (1.22.0-full)
  call(cmd, args = {}) {
    if (!channel) return Promise.resolve({ error: 'unsupported' });
    return hello().then(() => new Promise((res) => { const id = nid++; waits.set(id, res); setTimeout(() => { if (waits.delete(id)) res({ error: 'timeout' }); }, ['setPermission', 'setTool', 'setHideCodes'].includes(cmd) ? 180000 : 15000); channel(JSON.stringify({ id, cmd, args, ...(bridgeKey ? { key: bridgeKey } : {}) })); }));
  },
  on(ev, f) { (listeners.get(ev) || listeners.set(ev, new Set()).get(ev)).add(f); return () => listeners.get(ev).delete(f); },
};
// Android app: ask the phone's launcher to put one of the app's widgets on the home screen (the launcher confirms with the user).
export const canPinWidgets = () => native.platform === 'android';
export async function pinWidget(args) {
  const r = await native.call('pinWidget', args);
  if (!r.error) return;
  toast(r.error === 'unsupported' ? T('צריך לעדכן את אפליקציית WitBox בטלפון (גרסה 1.11 ומעלה).', 'Update the WitBox app on this phone first (version 1.11 or later).')
    : T('מסך הבית הזה לא מאפשר הוספה מתוך האפליקציה. לחיצה ארוכה על מסך הבית › וידג׳טים › WitBox.', 'This home screen cannot add widgets from inside the app. Long-press the home screen → Widgets → WitBox.'));
}
