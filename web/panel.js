// Side panel: the bot's live Windows desktop (watch / take over / teach) and artifacts.
import { S, T, h, icon, ibtn, api, post, toast, mdEl, esc, modal, fmtSize, dirOf } from './ui.js';
import { deskVoice } from './live.js';
import { voiceMode } from './voice.js';

const $app = document.getElementById('app'), $panel = document.getElementById('panel');
export const panelState = { kind: null, botId: null };
let rfb = null, redraw = null;

export function closePanel() {
  if (rfb) { try { rfb.disconnect(); } catch {} rfb = null; }
  const { kind, botId } = panelState;
  if (kind === 'computer' && botId && (deskInfo(botId).takeover || deskInfo(botId).shared) && !deskInfo(botId).teaching) post(`/bots/${botId}/desktop`, { action: 'release' }).catch(() => {});
  panelState.kind = null; panelState.botId = null; redraw = null;
  $panel.hidden = true; $panel.replaceChildren(); $app.classList.remove('with-panel');
  document.querySelector('.head .iconbtn.on')?.classList.remove('on');
}
function showPanel(kind, botId, ...children) {
  if (rfb) { try { rfb.disconnect(); } catch {} rfb = null; }
  panelState.kind = kind; panelState.botId = botId;
  $panel.hidden = false; $app.classList.add('with-panel'); $panel.replaceChildren(...children);
}
const deskInfo = (botId) => (botId === 'admin' ? S.adminDesktop : S.bots.find((b) => b.id === botId)?.desktop) || { running: false };
export function onDesktopEvent(botId) { if (panelState.kind === 'computer' && panelState.botId === botId) redraw?.(); }

const KS = { Escape: 0xff1b, Tab: 0xff09, Enter: 0xff0d, Backspace: 0xff08, Delete: 0xffff, Win: 0xffeb, Ctrl: 0xffe3, Alt: 0xffe9, Shift: 0xffe1, Up: 0xff52, Down: 0xff54, Left: 0xff51, Right: 0xff53, F5: 0xffc2, F11: 0xffc8 };

export async function openComputer(botId, { takeover = false } = {}) {
  if (panelState.kind === 'computer' && panelState.botId === botId && !takeover) return closePanel();
  const bot = botId === 'admin' ? { id: 'admin', name: 'Administrator' } : S.bots.find((b) => b.id === botId);
  const screen = h('div', { class: 'screen' });
  const overlay = h('div', { class: 'overlay' });
  const bar = h('div', { class: 'screenbar' });
  const keys = h('div', { class: 'keys', hidden: true });
  const wrap = h('div', { class: 'screenwrap' }, screen, overlay);
  showPanel('computer', botId,
    h('header', { class: 'head' }, h('div', { class: 'ttl' }, h('b', {}, T('המחשב של ', 'Computer of ') + bot.name), h('small', {}, 'Ubuntu · ' + (botId === 'admin' ? T('מנהל המערכת', 'administrator') : T('שולחן עבודה פרטי', 'private desktop')))),
      ibtn('expand', T('מסך מלא', 'Fullscreen'), () => (document.fullscreenElement ? document.exitFullscreen() : wrap.requestFullscreen?.())), ibtn('x', T('סגור', 'Close'), closePanel)),
    wrap, keys, bar);

  const act = async (action, extra) => { try { const info = await post(`/bots/${botId}/desktop`, { action, ...extra }); if (botId === 'admin') S.adminDesktop = info; else if (S.bots.find((b) => b.id === botId)) S.bots.find((b) => b.id === botId).desktop = info; redraw(); } catch (e) { toast(e.message, 5000); overlay.hidden = false; overlay.replaceChildren(h('div', {}, '⚠ ' + e.message)); } };

  let connecting = false, retries = 0, retryT = null;
  function connectVnc() {
    if (rfb || connecting) return;
    connecting = true;
    import('/novnc/core/rfb.js').then(({ default: RFB }) => {
      connecting = false;
      if (panelState.botId !== botId || panelState.kind !== 'computer' || rfb) return;
      screen.replaceChildren();
      const mine = rfb = new RFB(screen, (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws/vnc/' + botId);
      rfb.scaleViewport = true; rfb.resizeSession = false; rfb.background = '#000'; rfb.viewOnly = !(deskInfo(botId).takeover || deskInfo(botId).shared); rfb.focusOnClick = true;
      rfb.addEventListener('connect', () => { if (rfb === mine) { overlay.hidden = true; retries = 0; } });
      // A stale instance (replaced by a newer connection) must not touch the current one.
      rfb.addEventListener('disconnect', () => {
        if (rfb !== mine) return;
        rfb = null; if (panelState.botId !== botId || panelState.kind !== 'computer') return;
        overlay.hidden = false;
        const again = () => { overlay.replaceChildren(h('div', {}, T('מתחבר מחדש…', 'Reconnecting…'))); act('start'); };
        if (retries < 4) { overlay.replaceChildren(h('div', {}, T('מתחבר מחדש…', 'Reconnecting…'))); clearTimeout(retryT); retryT = setTimeout(() => { if (panelState.botId === botId && panelState.kind === 'computer' && !rfb) again(); }, 1200 + 1500 * retries++); }
        else overlay.replaceChildren(h('div', {}, T('המסך מנותק', 'Screen disconnected'), h('br'), h('button', { class: 'btn sm', style: { marginTop: '10px' }, onclick: () => { retries = 0; again(); } }, T('חבר מחדש', 'Reconnect'))));
      });
    }).catch((e) => toast('noVNC: ' + e.message));
  }
  // Typing in Hebrew (or any non-Latin script): key codes of such letters do not survive the way to the bot's computer,
  // so they are collected for a moment and pasted there as text. Latin typing and shortcuts go through untouched.
  let tbuf = '', tT = null, tBusy = Promise.resolve();
  const AFTER = { Enter: 0xff0d, Backspace: 0xff08, Tab: 0xff09 };
  const flushText = () => { clearTimeout(tT); const text = tbuf; tbuf = ''; if (!text) return tBusy; return (tBusy = tBusy.then(() => post(`/bots/${botId}/desktop`, { action: 'type', text }).catch((e) => toast(e.message)))); };
  screen.addEventListener('keydown', (e) => {
    const d = deskInfo(botId); if (!(d.takeover || d.shared) || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const one = [...e.key].length === 1, wide = one && e.key.codePointAt(0) > 0x7f;
    if (wide || (one && tbuf)) { e.preventDefault(); e.stopImmediatePropagation(); tbuf += e.key; clearTimeout(tT); tT = setTimeout(flushText, 260); }
    else if (tbuf && !['Shift', 'CapsLock'].includes(e.key)) { // a control key right after such text: keep the order
      e.preventDefault(); e.stopImmediatePropagation(); const ks = AFTER[e.key];
      flushText().then(() => { if (ks && rfb) { rfb.sendKey(ks, null, true); rfb.sendKey(ks, null, false); } });
    }
  }, true);
  // Phones and tablets do not draw a mouse pointer over the bot's desktop — not for a finger, and in the Android app
  // not for a connected mouse either. Draw one ourselves, at the last touch or mouse position, which is where the
  // pointer on the bot's desktop is.
  if (navigator.maxTouchPoints > 0) {
    const tptr = h('div', { class: 'touchptr', hidden: true }); wrap.append(tptr);
    const at = (x, y) => { const r = wrap.getBoundingClientRect(); tptr.hidden = false; tptr.style.left = (x - r.left) + 'px'; tptr.style.top = (y - r.top) + 'px'; };
    for (const ev of ['touchstart', 'touchmove', 'touchend']) screen.addEventListener(ev, (e) => { const t = e.touches[0] || e.changedTouches[0]; if (t) at(t.clientX, t.clientY); }, { capture: true, passive: true });
    for (const ev of ['pointermove', 'pointerdown', 'mousemove']) screen.addEventListener(ev, (e) => { if (e.pointerType !== 'touch') at(e.clientX, e.clientY); }, { capture: true, passive: true });
  }
  const sendKey = (...names) => { if (!rfb) return; for (const n of names) rfb.sendKey(KS[n] ?? n.charCodeAt(0), null, true); for (const n of [...names].reverse()) rfb.sendKey(KS[n] ?? n.charCodeAt(0), null, false); };

  redraw = () => {
    const d = deskInfo(botId);
    if (!d.running) {
      overlay.hidden = false;
      overlay.replaceChildren(h('div', {}, S.vm.ready ? h('div', {}, T('שולחן העבודה כבוי', 'Desktop is off'), h('br'), h('button', { class: 'btn primary', style: { marginTop: '12px' }, onclick: async (e) => { e.target.disabled = true; e.target.textContent = T('מתחבר…', 'Connecting…'); await act('start'); } }, T('הפעל שולחן עבודה', 'Start desktop'))) : S.vm.backend === 'containers' ? h('div', {}, T('המחשב של הבוט לא מוכן', "The bot's computer is not ready"), h('br'), h('span', { class: 'tiny', dir: 'auto' }, S.vm.problem || '')) : h('div', {}, T('המחשב המשותף לא מוכן', 'The shared computer is not ready'), h('br'), h('span', { class: 'tiny' }, S.vm.running ? T('המכונה עולה…', 'VM is booting…') : T('המכונה כבויה (הגדרות → מחשב)', 'VM is off (Settings → Computer)')))));
      bar.replaceChildren(); keys.hidden = true; return;
    }
    connectVnc();
    const mine = d.takeover || d.shared;
    if (rfb) rfb.viewOnly = !mine;
    keys.hidden = !mine;
    if (mine && !keys.childElementCount) {
      // "Type here": what you write appears on the bot's desktop as you write it (on a phone this is the keyboard).
      // The field is compared with what was already sent: new characters are typed, removed ones are erased, in order.
      let sentVal = '', chain = Promise.resolve(), pend = '', pendT = null;
      const tapKey = (ks, n = 1) => { for (let k = 0; k < n; k++) { rfb?.sendKey(ks, null, true); rfb?.sendKey(ks, null, false); } };
      const flushPend = () => { clearTimeout(pendT); const text = pend; pend = ''; if (text) chain = chain.then(() => (/[^\x00-\x7f]/.test(text) ? post(`/bots/${botId}/desktop`, { action: 'type', text }).catch((er) => toast(er.message)) : [...text].forEach((ch) => tapKey(ch.codePointAt(0))))); return chain; };
      const sync = () => {
        const v = ti.value; let p = 0; while (p < sentVal.length && p < v.length && sentVal[p] === v[p]) p++;
        const erase = [...sentVal.slice(p)].length, add = v.slice(p); sentVal = v;
        if (erase) { flushPend(); chain = chain.then(() => tapKey(KS.Backspace, erase)); }
        if (add) { pend += add; clearTimeout(pendT); pendT = setTimeout(flushPend, /[^\x00-\x7f]/.test(pend) ? 350 : 0); }
      };
      const ti = h('input', { class: 'in', style: { width: '170px', padding: '4px 8px', flex: 'none' }, placeholder: T('הקלד כאן…', 'Type here…'), autocapitalize: 'off', autocomplete: 'off', spellcheck: false,
        oninput: () => sync(), oncompositionend: () => sync(),
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); sync(); flushPend().then(() => tapKey(KS.Enter)); ti.value = ''; sentVal = ''; } else if (e.key === 'Backspace' && !ti.value) tapKey(KS.Backspace); } });
      keys.append(ti, ...[['Esc', ['Escape']], ['Tab', ['Tab']], ['Enter', ['Enter']], ['⌫', ['Backspace']], ['Win', ['Win']], ['Ctrl+C', ['Ctrl', 'c']], ['Ctrl+V', ['Ctrl', 'v']], ['Ctrl+A', ['Ctrl', 'a']], ['Alt+Tab', ['Alt', 'Tab']], ['Alt+F4', ['Alt', 0xffc1]], ['Ctrl+Alt+Del', null]].map(([l, k]) => h('button', { onclick: () => (k ? (typeof k[1] === 'number' ? (rfb?.sendKey(KS.Alt, null, true), rfb?.sendKey(k[1], null, true), rfb?.sendKey(k[1], null, false), rfb?.sendKey(KS.Alt, null, false)) : sendKey(...k)) : rfb?.sendCtrlAltDel()) }, l)));
    }
    const live = h('span', { class: 'live' + (d.takeover ? ' you' : '') }, h('i'), d.teaching ? T('מקליט הדגמה', 'Recording demo') : d.takeover ? T('אתה בשליטה, הבוט ממתין', 'You are in control, the bot waits') : d.shared ? T('שליטה משותפת: אתה והבוט יחד', 'Shared control: you and the bot together') : T('שידור חי · צפייה בלבד', 'Live · view only'));
    const btns = [];
    if (d.teaching) btns.push(h('button', { class: 'btn acc sm', onclick: () => teachDone(botId, act) }, icon('check'), T('סיים הדגמה', 'Finish demo')), h('button', { class: 'btn sm', onclick: () => act('teach_stop', { cancel: true }) }, T('בטל', 'Cancel')));
    else if (d.takeover) btns.push(h('button', { class: 'btn primary sm', onclick: () => act('release') }, icon('check'), botId === 'admin' ? T('סיימתי', 'Done') : T('החזר שליטה לבוט', 'Hand back to bot')));
    else if (d.shared) btns.push(h('button', { class: 'btn sm', onclick: () => act('release') }, T('צפייה בלבד', 'View only')), h('button', { class: 'btn sm', title: T('הבוט ימתין עד שתחזיר לו את השליטה', 'The bot waits until you hand control back'), onclick: () => act('takeover') }, icon('hand'), T('השתלט', 'Take over')));
    else btns.push(...(botId === 'admin' ? [] : [h('button', { class: 'btn primary sm', title: T('העכבר והמקלדת שלך פועלים על שולחן העבודה בזמן שהבוט ממשיך לעבוד', 'Your mouse and keyboard work on the desktop while the bot keeps working'), onclick: () => act('share') }, icon('hand'), T('שליטה משותפת', 'Shared control'))]), h('button', { class: 'btn sm' + (botId === 'admin' ? ' primary' : ''), title: T('הבוט ימתין עד שתחזיר לו את השליטה', 'The bot waits until you hand control back'), onclick: () => act('takeover') }, botId === 'admin' ? icon('hand') : null, T('השתלט', 'Take over')));
    if (botId !== 'admin' && !d.teaching) btns.unshift(h('button', { class: 'btn sm', title: T('שיחה קולית עם הבוט בזמן העבודה', 'Talk to the bot while working'), onclick: () => voiceMode(bot) }, icon('mic'), T('דבר', 'Talk')));
    if (!d.teaching && botId !== 'admin') btns.push(h('button', { class: 'btn sm', onclick: () => act('teach_start') }, icon('rec'), T('למד משימה', 'Teach a task')));
    if (d.shared && botId !== 'admin' && !d.teaching) btns.unshift(...deskVoice(botId)); // voice control of the bot's computer (live.js)
    bar.replaceChildren(live, h('span', { style: { flex: 1 } }), ...btns);
  };
  redraw();
  const d = deskInfo(botId);
  if (!d.running && S.vm.ready) await act('start');
  if (takeover) await act('takeover');
}

function teachDone(botId, act) {
  const ta = h('textarea', { class: 'in', dir: 'auto', placeholder: T('מה הדגמת? (למשל: "כך מפיקים חשבונית חודשית באתר X")', 'What did you demonstrate?') });
  const close = modal(h('div', { class: 'sheet', style: { width: 'min(480px,100%)' } }, h('div', { class: 'body' }, h('h3', { style: { margin: '0 0 8px' } }, '📼 ' + T('למד משימה', 'Teach a task')), h('p', { class: 'muted small' }, T('הבוט יעבור על ההקלטה, ישמור אותה כסקיל במוח המשותף ויוכל לחזור עליה.', 'The bot reviews the recording, saves it as a skill in the shared brain and can repeat it.')), ta),
    h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => close() }, T('המשך להקליט', 'Keep recording')), h('button', { class: 'btn primary', onclick: () => { close(); act('teach_stop', { description: ta.value }); toast(T('ההדגמה נשלחה לבוט', 'Demo sent to the bot')); } }, T('שמור כסקיל', 'Save as skill')))));
  ta.focus();
}

// ---------------------------------------------------------------- artifacts
function parseCSV(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"' && cur === '') q = true; else if (c === ',') { row.push(cur); cur = ''; } else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; } else if (c !== '\r') cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
const download = (name, text, type) => { const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }); document.body.append(a); a.click(); a.remove(); };

export async function openArtifact(botId, id) {
  let a; try { a = await api(`/bots/${botId}/artifacts/${id}`); } catch (e) { return toast(e.message); }
  const raw = `/api/bots/${botId}/artifacts/${id}/raw`;
  let body, extra = [];
  if (a.type === 'html' || a.type === 'svg') { body = h('iframe', { class: 'artframe', sandbox: 'allow-scripts allow-forms allow-popups allow-modals allow-downloads', src: raw, /* sandboxed twice: this attribute and the CSP header the server sends with the artifact (a proxy that drops the header leaves this one) */ style: a.type === 'svg' ? { background: '#fff' } : {} }); extra.push(h('a', { class: 'iconbtn', href: raw, target: '_blank', rel: 'noopener noreferrer', title: T('פתח בלשונית', 'Open in tab'), 'aria-label': T('פתח בלשונית', 'Open in tab') }, icon('expand'))); }
  else if (a.type === 'mermaid' && a.renderable) body = h('iframe', { class: 'artframe', sandbox: 'allow-scripts allow-forms allow-popups allow-modals allow-downloads', src: raw }); // a server that draws the diagram itself (its own sandboxed page), so nothing from another site runs under the app's policy
  else if (a.type === 'mermaid') body = h('div', { class: 'artbody filetext' }, h('p', { class: 'small muted' }, T('השרת הזה לא מצייר תרשימים. זה קוד התרשים.', 'This server does not draw diagrams. This is the diagram source.')), h('pre', { dir: 'ltr' }, a.content)); // no script from another site is ever loaded here
  else if (a.type === 'markdown') { body = h('div', { class: 'artbody' }, mdEl(a.content)); extra.push(ibtn('dl', T('הורד', 'Download'), () => download(a.title + '.md', a.content, 'text/markdown'))); }
  else if (a.type === 'sheet') {
    const rows = parseCSV(a.content); const head = rows[0] || []; let data = rows.slice(1); let sortCol = -1, dir = 1;
    const tbl = h('table', { class: 'grid' });
    const draw = () => tbl.replaceChildren(h('thead', {}, h('tr', {}, h('th', { class: 'rn' }, ''), head.map((c, i) => h('th', { onclick: () => { dir = sortCol === i ? -dir : 1; sortCol = i; data = [...data].sort((x, y) => { const a1 = x[i] ?? '', b1 = y[i] ?? ''; const n1 = parseFloat(String(a1).replace(/[,₪$€%\s]/g, '')), n2 = parseFloat(String(b1).replace(/[,₪$€%\s]/g, '')); return (!isNaN(n1) && !isNaN(n2) ? n1 - n2 : String(a1).localeCompare(String(b1), 'he')) * dir; }); draw(); } }, c + (sortCol === i ? (dir > 0 ? ' ▲' : ' ▼') : ''))))),
      h('tbody', {}, data.map((r, ri) => h('tr', {}, h('td', { class: 'rn' }, ri + 1), head.map((_, ci) => h('td', {}, r[ci] ?? ''))))));
    draw();
    body = h('div', { class: 'artbody', style: { padding: '0' } }, tbl);
    extra.push(ibtn('dl', T('הורד CSV (נפתח ב-Excel)', 'Download CSV (opens in Excel)'), () => download(a.title + '.csv', '﻿' + a.content, 'text/csv')));
  }
  showPanel('artifact', botId, h('header', { class: 'head' }, h('div', { class: 'ttl' }, h('b', { dir: 'auto' }, a.title), h('small', {}, a.type)), ...extra, ibtn('x', T('סגור', 'Close'), closePanel)), body);
}

// ---------------------------------------------------------------- a bot's file, opened from a link or a picture in the chat
// The file is never opened as a page of the app: an image is shown as an image, text is shown as text, an .html file is
// shown as a preview in a sandboxed frame (no script, an origin of its own; it may load only its own pictures and style
// sheets from the bot's folder — see previewCsp in server/index.mjs) or, on request, as its source; anything else is
// offered as a download.
const TEXT_EXT = /\.(txt|md|markdown|log|json|jsonl|csv|tsv|ya?ml|toml|ini|conf|env|xml|html?|svg|css|js|mjs|cjs|ts|tsx|jsx|py|sh|bash|zsh|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sql|tex|srt|vtt)$/i;
export async function openFile(botId, filePath, { source = false } = {}) {
  const name = String(filePath).split('/').pop() || 'file', url = `/api/bots/${encodeURIComponent(botId)}/file?path=${encodeURIComponent(filePath)}`;
  const dl = h('a', { class: 'iconbtn', href: url, download: name, title: T('הורד', 'Download'), 'aria-label': T('הורד', 'Download') }, icon('dl'));
  const page = /\.html?$/i.test(name);
  const flip = page ? (source ? ibtn('eye', T('הצג תצוגה מקדימה', 'Show the preview'), () => openFile(botId, filePath)) : ibtn('kbd', T('הצג את קוד המקור', 'Show the source'), () => openFile(botId, filePath, { source: true }))) : null;
  const head = (sub) => h('header', { class: 'head' }, h('div', { class: 'ttl' }, h('b', { dir: 'ltr' }, name), h('small', {}, sub || T('קובץ של הבוט', "The bot's file"))), flip, dl, ibtn('x', T('סגור', 'Close'), closePanel));
  const show = (body, sub) => showPanel('file', botId, head(sub), body);
  const only = (text) => h('div', { class: 'artbody' }, h('div', { class: 'empty', style: { height: 'auto', padding: '40px 0' } }, h('span', { class: 'fi' }, icon('file')), h('p', {}, text), h('a', { class: 'btn primary', href: url, download: name }, icon('dl'), T('הורד את הקובץ', 'Download the file'))));
  if (/\.(png|jpe?g|gif|webp)$/i.test(name)) return show(h('div', { class: 'artbody fileimg' }, h('img', { src: url + '&inline=1', alt: name })), T('תמונה', 'Image'));
  if (!TEXT_EXT.test(name)) return show(only(T('אי אפשר להציג קובץ מהסוג הזה כאן.', 'This kind of file cannot be shown here.')));
  if (page && !source) { // the report as it looks: a frame with every sandbox restriction (no script, no forms, no navigation of the app)
    const frame = h('iframe', { class: 'artframe fileframe', title: name, src: `/api/bots/${encodeURIComponent(botId)}/view/${String(filePath).split('/').map(encodeURIComponent).join('/')}` });
    frame.setAttribute('sandbox', ''); frame.setAttribute('referrerpolicy', 'no-referrer');
    return show(frame, T('תצוגה מקדימה מוגנת · סקריפטים לא רצים', 'Safe preview · scripts do not run'));
  }
  show(h('div', { class: 'artbody muted small' }, T('טוען…', 'Loading…')));
  try {
    const r = await fetch(url, { headers: { 'X-CB': '1' } });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
    const size = Number(r.headers.get('content-length') || 0);
    if (size > 1.5e6) return show(only(T(`הקובץ גדול מדי להצגה (${fmtSize(size)}).`, `The file is too large to show (${fmtSize(size)}).`)));
    const text = await r.text();
    if (panelState.kind !== 'file') return;
    if (/\.(md|markdown)$/i.test(name)) return show(h('div', { class: 'artbody' }, mdEl(text)), T('מסמך', 'Document'));
    const isHtml = /\.(html?|svg)$/i.test(name);
    show(h('div', { class: 'artbody filetext' }, h('pre', { dir: /\.(txt|log)$/i.test(name) ? dirOf(text.slice(0, 2000)) || 'ltr' : 'ltr' }, text.length > 400000 ? text.slice(0, 400000) + '\n…' : text)), isHtml ? T('קוד המקור של הקובץ. הוא לא מופעל כאן.', 'The source of the file. It is not run here.') : T('קובץ טקסט', 'Text file'));
  } catch (e) { if (panelState.kind === 'file') show(only(T('לא ניתן לפתוח את הקובץ: ', 'The file could not be opened: ') + e.message)); }
}
