// "My computer": the owner's own desktop inside the bots' computer — the full-screen viewer and its Settings screen.
// Viewer: the desktop at the size of this screen (it follows rotation and window size), through the desktop path the
// bots' desktops use (noVNC over /ws/vnc/mypc) or, in smooth mode on a browser with WebCodecs, as H.264 video
// (/ws/mypc/stream; input then goes over the same socket to the desktop's VNC path). Touch: tap = click, long press =
// right click, two fingers = scroll, pinch = zoom (Ctrl+wheel), a key bar (Esc, Tab, Ctrl, Alt, arrows) and the
// on-screen keyboard. Leaving asks "Close" or "Sleep"; an app that just goes away counts as sleep (server side).
import { S, T, h, icon, ibtn, api, post, patch, toast, modal, confirmDlg } from './ui.js';
import { go } from './app.js';

export const MP = () => S.mypc || { enabled: false };
const hhmm = (t) => new Date(t).toLocaleTimeString(S.lang === 'he' ? 'he-IL' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
const wsUrl = (p) => (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + p;
const KS = { Escape: 0xff1b, Tab: 0xff09, Enter: 0xff0d, Backspace: 0xff08, Delete: 0xffff, Ctrl: 0xffe3, Alt: 0xffe9, Shift: 0xffe1, Super: 0xffeb, Left: 0xff51, Up: 0xff52, Right: 0xff53, Down: 0xff54, Home: 0xff50, End: 0xff57 };
const touchDevice = () => navigator.maxTouchPoints > 0 && matchMedia('(pointer: coarse)').matches;
/** Can this browser show the H.264 stream? (the server decides whether there is one) */
export const canStream = () => typeof window.VideoDecoder === 'function' && typeof window.EncodedVideoChunk === 'function';

// ---------------------------------------------------------------- the viewer
let V = null; // {root, screen, over, conn, ...}
export const viewerOpen = () => !!V;
/** What the viewer shows right now (for tests and the a11y name): {kind: 'vnc'|'stream', encoder} */
export const viewerInfo = () => (V ? { kind: V.conn?.kind || null, encoder: V.encoder || null, fallback: V.noStream || null } : null);

/** Close the viewer without a choice (the route changed, the app goes away): the server counts it as sleep after a minute. */
export function closeViewer() { if (!V) return; const v = V; V = null; v.teardown(); }

export async function openViewer() {
  if (V) return;
  const m = MP(); if (!m.enabled) return go('#/settings/mypc');
  const screen = h('div', { class: 'mpscreen', tabindex: '0' }), over = h('div', { class: 'mpover' }, h('div', { class: 'mpspin' }), h('div', {}, T('פותח את המחשב שלי…', 'Opening My computer…')));
  const keybar = h('div', { class: 'mpkeys', hidden: !touchDevice() });
  const kbd = h('input', { class: 'mpkbd', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', spellcheck: false, 'aria-label': T('הקלדה למחשב שלי', 'Typing to My computer') });
  const tools = h('div', { class: 'mptools' });
  const root = h('div', { class: 'mypc', dir: 'ltr', role: 'application', 'aria-label': T('המחשב שלי', 'My computer') }, screen, over, tools, keybar, kbd);
  document.body.append(root); document.body.classList.add('mypc-on');
  const v = V = { root, screen, over, conn: null, mods: new Set(), retries: 0, timers: new Set(), listeners: [] };
  const later = (fn, ms) => { const t = setTimeout(() => { v.timers.delete(t); if (V === v) fn(); }, ms); v.timers.add(t); return t; };
  const on = (el, ev, fn, o) => { el.addEventListener(ev, fn, o); v.listeners.push(() => el.removeEventListener(ev, fn, o)); };
  v.teardown = () => { for (const t of v.timers) clearTimeout(t); for (const off of v.listeners) off(); v.conn?.close(); root.remove(); document.body.classList.remove('mypc-on'); if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {}); };
  const say = (...kids) => { over.hidden = false; over.replaceChildren(...kids); };
  const size = () => ({ w: Math.round(innerWidth), h: Math.round(innerHeight), dpr: devicePixelRatio || 1 });

  // ---- input, the same for both paths: key(sym, down), pointer(x, y, buttons) in desktop pixels; text that has no key goes as a paste
  const input = {
    key: (sym, down) => v.conn?.key(sym, down),
    tap(sym) { const mods = [...v.mods]; for (const k of mods) input.key(KS[k], true); input.key(sym, true); input.key(sym, false); for (const k of mods.reverse()) input.key(KS[k], false); if (mods.length) { v.mods.clear(); drawKeys(); } },
    text: (text) => post('/mypc', { action: 'type', text }).catch((e) => toast(e.message)),
  };
  // Hebrew (any non-Latin letter): its key codes do not survive the way to the desktop; collected and pasted there.
  let tbuf = '', tT = null;
  const flushText = () => { clearTimeout(tT); const t = tbuf; tbuf = ''; if (t) input.text(t); };
  on(screen, 'keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const one = [...e.key].length === 1, wide = one && e.key.codePointAt(0) > 0x7f;
    if (wide || (one && tbuf)) { e.preventDefault(); e.stopImmediatePropagation(); tbuf += e.key; clearTimeout(tT); tT = setTimeout(flushText, 260); }
    else if (tbuf && !['Shift', 'CapsLock'].includes(e.key)) { flushText(); }
  }, true);
  // the on-screen keyboard: what is typed in the hidden field is sent as it is typed (Latin as keys, the rest pasted)
  let sentVal = '';
  const syncKbd = () => {
    const val = kbd.value; let p = 0; while (p < sentVal.length && p < val.length && sentVal[p] === val[p]) p++;
    const erase = [...sentVal.slice(p)].length, add = val.slice(p); sentVal = val;
    for (let i = 0; i < erase; i++) input.tap(KS.Backspace);
    if (!add) return;
    if (/[^\x20-\x7e]/.test(add)) input.text(add); else for (const ch of add) input.tap(ch.codePointAt(0));
    if (sentVal.length > 200) { kbd.value = ''; sentVal = ''; }
  };
  on(kbd, 'input', syncKbd);
  on(kbd, 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.tap(KS.Enter); kbd.value = ''; sentVal = ''; } else if (e.key === 'Backspace' && !kbd.value) { e.preventDefault(); input.tap(KS.Backspace); } });

  // ---- the key bar (phones and tablets; a button shows it elsewhere)
  const kb = (label, title, fn, cls = '') => h('button', { type: 'button', class: cls, title, 'aria-label': title, onpointerdown: (e) => e.preventDefault(), onclick: fn }, label);
  const sticky = (name, label) => kb(label, name, () => { v.mods.has(name) ? v.mods.delete(name) : v.mods.add(name); drawKeys(); }, v.mods.has(name) ? 'on' : '');
  const drawKeys = () => keybar.replaceChildren(
    kb('Esc', 'Esc', () => input.tap(KS.Escape)), kb('Tab', 'Tab', () => input.tap(KS.Tab)), sticky('Ctrl', 'Ctrl'), sticky('Alt', 'Alt'),
    kb('←', T('שמאלה', 'Left'), () => input.tap(KS.Left)), kb('↑', T('למעלה', 'Up'), () => input.tap(KS.Up)), kb('↓', T('למטה', 'Down'), () => input.tap(KS.Down)), kb('→', T('ימינה', 'Right'), () => input.tap(KS.Right)),
    kb(icon('kbd'), T('מקלדת', 'Keyboard'), () => { kbd.focus(); }, 'wide'));
  drawKeys();

  // ---- the floating tools: keyboard, key bar, clipboard, full screen, leave
  const clip = async () => {
    const ta = h('textarea', { class: 'in', dir: 'auto', rows: 5, placeholder: T('טקסט להדבקה במחשב שלי', 'Text to paste on My computer') });
    try { ta.value = (await navigator.clipboard?.readText?.()) || ''; } catch {}
    const close = modal(h('div', { class: 'sheet', style: { width: 'min(460px,100%)' } }, h('div', { class: 'body' }, h('h3', { style: { margin: '0 0 8px' } }, T('לוח העתקה', 'Clipboard')), ta),
      h('div', { class: 'foot' },
        h('button', { class: 'btn', onclick: async () => { try { const r = await api('/mypc/clipboard'); ta.value = r.text || ''; try { await navigator.clipboard.writeText(ta.value); toast(T('הועתק מהמחשב שלי', 'Copied from My computer')); } catch { ta.select(); } } catch (e) { toast(e.message); } } }, T('העתק מהמחשב שלי', 'Copy from My computer')),
        h('button', { class: 'btn primary', onclick: async () => { try { await post('/mypc', { action: 'clipboard', text: ta.value }); close(); toast(T('בלוח ההעתקה של המחשב שלי. הדביקו שם עם Ctrl+V', 'On My computer\'s clipboard. Paste there with Ctrl+V')); } catch (e) { toast(e.message); } } }, T('שלח למחשב שלי', 'Send to My computer')))));
  };
  const fs = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }))?.catch?.(() => toast(T('מסך מלא לא זמין כאן', 'Full screen is not available here')));
  // full screen with nothing of ours over the desktop (a tablet with a keyboard and a mouse needs no controls); Back or Esc leaves it
  const bare = async () => {
    try { if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); } catch { return toast(T('מסך מלא לא זמין כאן', 'Full screen is not available here')); }
    root.classList.add('bare'); tools.classList.remove('open'); fold.setAttribute('aria-expanded', 'false'); screen.focus();
    toast(touchDevice() ? T('מסך מלא בלי פקדים. יציאה: כפתור החזרה', 'Full screen without controls. Leave it with Back') : T('מסך מלא בלי פקדים. יציאה: Esc', 'Full screen without controls. Leave it with Esc'));
  };
  // the tools sit folded at the edge, out of the way of the desktop's own bars; one tap unfolds them
  const fold = ibtn('dots', T('כלים', 'Tools'), () => { tools.classList.toggle('open'); fold.setAttribute('aria-expanded', String(tools.classList.contains('open'))); }, 'mpfold');
  fold.setAttribute('aria-expanded', 'false');
  tools.append(fold,
    ibtn('kbd', T('מקלדת', 'Keyboard'), () => kbd.focus()),
    ibtn('grid', T('סרגל מקשים', 'Key bar'), () => { keybar.hidden = !keybar.hidden; }),
    ibtn('clip', T('לוח העתקה', 'Clipboard'), clip),
    ibtn('expand', T('מסך מלא', 'Full screen'), fs),
    ibtn('bare', T('מסך מלא בלי פקדים', 'Full screen without controls'), bare),
    ibtn('x', T('יציאה', 'Leave'), () => leaveDialog()));

  // ---- the two ways to show the desktop
  const vnc = () => new Promise((resolve) => {
    import('/novnc/core/rfb.js').then(({ default: RFB }) => {
      if (V !== v) return;
      screen.replaceChildren();
      const rfb = new RFB(screen, wsUrl('/ws/vnc/mypc'));
      rfb.scaleViewport = true; rfb.resizeSession = false; rfb.background = '#000'; rfb.focusOnClick = true; rfb.showDotCursor = touchDevice();
      const conn = { kind: 'vnc', key: (s, d) => rfb.sendKey(s, null, d), close: () => { conn.closed = true; try { rfb.disconnect(); } catch {} } };
      rfb.addEventListener('connect', () => { if (V === v) { over.hidden = true; v.retries = 0; rfb.focus?.(); } resolve(true); });
      rfb.addEventListener('disconnect', () => { if (!conn.closed && V === v && v.conn === conn) lost(); resolve(false); });
      v.conn = conn;
    }).catch((e) => { toast('noVNC: ' + e.message); resolve(false); });
  });
  const stream = () => new Promise((resolve) => {
    const canvas = h('canvas', { class: 'mpcanvas', tabindex: '0' }), ctx = canvas.getContext('2d', { alpha: false });
    screen.replaceChildren(canvas);
    const ws = new WebSocket(wsUrl('/ws/mypc/stream')); ws.binaryType = 'arraybuffer';
    let dec = null, ready = false, waiting = null, ts = 0, buttons = 0, dw = 0, dh = 0, decided = false;
    const send = (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
    const conn = { kind: 'stream', key: (s, d) => send({ t: 'k', s, d: d ? 1 : 0 }), close: () => { conn.closed = true; try { ws.close(); } catch {} try { dec?.close(); } catch {} kb?.ungrab?.(); gh?.detach?.(); } };
    v.conn = conn;
    const giveUp = (why) => { if (conn.closed) return; conn.close(); if (!decided) { decided = true; resolve(false); } v.noStream = why || true; if (V === v) { toast(T('הווידאו לא זמין, עוברים לתצוגה הרגילה', 'Video is not available; using the regular view'), 3500); vnc(); } };
    const codecOf = (au) => { for (let i = 0; i + 7 < au.length; i++) if (au[i] === 0 && au[i + 1] === 0 && au[i + 2] === 1 && (au[i + 3] & 0x1f) === 7) return 'avc1.' + [au[i + 4], au[i + 5], au[i + 6]].map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase(); return null; };
    const decode = (au, key) => { try { dec.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: (ts += 33333), data: au })); } catch (e) { giveUp(e.message); } };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.type === 'hello') { dw = m.width; dh = m.height; canvas.width = dw; canvas.height = dh; ready = false; waiting = null; v.encoder = m.encoder; }
        else if (m.type === 'unavailable') giveUp(m.reason);
        return;
      }
      const b = new Uint8Array(ev.data), key = b[0] === 1, au = b.subarray(1);
      if (ready) { if (dec.decodeQueueSize > 8 && !key) return; return decode(au, key); }
      if (waiting) { waiting.push([au, key]); return; }
      if (!key) return;
      const codec = codecOf(au); if (!codec) return;
      waiting = [[au, key]];
      const cfg = { codec, optimizeForLatency: true };
      VideoDecoder.isConfigSupported(cfg).then((r) => {
        if (conn.closed) return;
        if (!r.supported) return giveUp('codec ' + codec);
        dec = new VideoDecoder({ output: (f) => { try { ctx.drawImage(f, 0, 0, dw, dh); } finally { f.close(); } if (!decided) { decided = true; over.hidden = true; v.retries = 0; resolve(true); } }, error: (e) => giveUp(e.message) });
        dec.configure(cfg); ready = true; const q = waiting; waiting = null; for (const [a, k] of q) decode(a, k);
      }).catch((e) => giveUp(e.message));
    };
    ws.onclose = () => { if (!conn.closed && V === v && v.conn === conn) { if (!decided) { giveUp('closed'); return; } lost(); } };
    // pointer: desktop pixels from the position on the picture
    const at = (cx, cy) => { const r = canvas.getBoundingClientRect(); return [Math.round((cx - r.left) * dw / r.width), Math.round((cy - r.top) * dh / r.height)]; };
    const ptr = (cx, cy, b = buttons) => { const [x, y] = at(cx, cy); send({ t: 'p', x, y, b }); };
    const BTN = [1, 2, 4];
    canvas.addEventListener('mousemove', (e) => ptr(e.clientX, e.clientY));
    canvas.addEventListener('mousedown', (e) => { e.preventDefault(); canvas.focus(); buttons |= BTN[e.button] || 0; ptr(e.clientX, e.clientY); });
    canvas.addEventListener('mouseup', (e) => { buttons &= ~(BTN[e.button] || 0); ptr(e.clientX, e.clientY); });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); const bit = e.deltaY < 0 ? 8 : e.deltaY > 0 ? 16 : e.deltaX < 0 ? 32 : 64; ptr(e.clientX, e.clientY, buttons | bit); ptr(e.clientX, e.clientY, buttons); }, { passive: false });
    const click = (cx, cy, bit) => { ptr(cx, cy, bit); ptr(cx, cy, 0); };
    let kb = null, gh = null;
    import('/novnc/core/input/keyboard.js').then(({ default: Keyboard }) => { if (conn.closed) return; kb = new Keyboard(canvas); kb.onkeyevent = (sym, code, down) => { if (sym > 0xff && sym < 0xfe00) return; conn.key(sym, down); }; kb.grab(); }).catch(() => {});
    import('/novnc/core/input/gesturehandler.js').then(({ default: GH }) => {
      if (conn.closed) return; gh = new GH(); gh.attach(canvas); let last = 0, lx = 0, ly = 0;
      const G = (e) => { const d = e.detail; switch (e.type + ':' + d.type) {
        case 'gesturestart:onetap': click(d.clientX, d.clientY, 1); break;
        case 'gesturestart:twotap': click(d.clientX, d.clientY, 4); break;
        case 'gesturestart:longpress': click(d.clientX, d.clientY, 4); break; // long press = right click
        case 'gesturestart:drag': ptr(d.clientX, d.clientY, 0); ptr(d.clientX, d.clientY, 1); break;
        case 'gesturemove:drag': ptr(d.clientX, d.clientY, 1); break;
        case 'gestureend:drag': ptr(d.clientX, d.clientY, 0); break;
        case 'gesturestart:twodrag': lx = d.magnitudeX; ly = d.magnitudeY; ptr(d.clientX, d.clientY, 0); break;
        case 'gesturemove:twodrag': while (d.magnitudeY - ly > 50) { click(d.clientX, d.clientY, 8); ly += 50; } while (d.magnitudeY - ly < -50) { click(d.clientX, d.clientY, 16); ly -= 50; } while (d.magnitudeX - lx > 50) { click(d.clientX, d.clientY, 32); lx += 50; } while (d.magnitudeX - lx < -50) { click(d.clientX, d.clientY, 64); lx -= 50; } break;
        case 'gesturestart:pinch': last = Math.hypot(d.magnitudeX, d.magnitudeY); break;
        case 'gesturemove:pinch': { const mag = Math.hypot(d.magnitudeX, d.magnitudeY); if (Math.abs(mag - last) > 75) { conn.key(KS.Ctrl, true); while (mag - last > 75) { click(d.clientX, d.clientY, 8); last += 75; } while (mag - last < -75) { click(d.clientX, d.clientY, 16); last -= 75; } conn.key(KS.Ctrl, false); } break; }
      } };
      for (const ev of ['gesturestart', 'gesturemove', 'gestureend']) canvas.addEventListener(ev, G);
    }).catch(() => {});
    setTimeout(() => { if (!decided && !conn.closed) giveUp('no picture'); }, 15000);
  });
  const connect = async () => { if (V !== v) return; say(h('div', { class: 'mpspin' }), h('div', {}, T('מתחבר…', 'Connecting…'))); return MP().smooth?.on && canStream() && !v.noStream ? stream() : vnc(); };
  // the connection dropped: the desktop may be changing size, or the server restarted — try again, re-opening it
  const lost = async () => {
    v.conn = null;
    // closed or put to sleep on purpose (here or on another device): never opened again by itself
    if (!v.retries) { try { S.mypc = await api('/mypc'); } catch {} if (V !== v) return; }
    const st = MP().session || {};
    if (st.state === 'closed' || (st.state === 'sleep' && st.reason === 'chosen')) {
      return say(h('div', {}, st.state === 'closed' ? T('המחשב שלי נסגר', 'My computer was closed') : T(`המחשב שלי ישן עד ${hhmm(st.closeAt)}`, `My computer is asleep until ${hhmm(st.closeAt)}`)),
        h('div', { class: 'row', style: { justifyContent: 'center', marginTop: '12px' } }, h('button', { class: 'btn primary', onclick: async () => { v.retries = 0; try { S.mypc = await post('/mypc', { action: 'open', ...size() }); } catch (e) { return toast(e.message); } connect(); } }, st.state === 'closed' ? T('פתח שוב', 'Open again') : T('חזור למחשב', 'Back to the desktop')), h('button', { class: 'btn', onclick: () => { closeViewer(); go('#/'); } }, T('חזרה', 'Back'))));
    }
    if (v.retries++ < 8) { say(h('div', { class: 'mpspin' }), h('div', {}, T('מתחבר מחדש…', 'Reconnecting…'))); later(async () => { try { S.mypc = await post('/mypc', { action: 'open', ...size() }); } catch {} connect(); }, 900 + 600 * v.retries); }
    else say(h('div', {}, T('החיבור למחשב שלי נותק', 'The connection to My computer was lost')), h('div', { class: 'row', style: { justifyContent: 'center', marginTop: '12px' } }, h('button', { class: 'btn primary', onclick: () => { v.retries = 0; lost(); } }, T('התחבר מחדש', 'Reconnect')), h('button', { class: 'btn', onclick: () => { closeViewer(); go('#/'); } }, T('חזרה', 'Back'))));
  };
  // the screen changed (rotation, a resized window): the desktop follows it
  let rT = null, lastSize = '';
  const onResize = () => { clearTimeout(rT); rT = later(async () => { const s = size(), k = s.w + 'x' + s.h; if (k === lastSize) return; lastSize = k; try { S.mypc = await post('/mypc', { action: 'size', ...s }); } catch (e) { toast(e.message); } }, 800); };
  on(window, 'resize', onResize); if (window.screen?.orientation) on(window.screen.orientation, 'change', onResize);
  on(document, 'fullscreenchange', () => { if (!document.fullscreenElement) root.classList.remove('bare'); onResize(); });

  try { S.mypc = await post('/mypc', { action: 'open', ...size() }); lastSize = size().w + 'x' + size().h; }
  catch (e) { if (V !== v) return; say(h('div', {}, '⚠ ' + e.message), h('div', { style: { marginTop: '12px' } }, h('button', { class: 'btn', onclick: () => { closeViewer(); go('#/settings/mypc'); } }, T('להגדרות', 'Settings')))); return; }
  connect();
}

/** "Close" or "Sleep" — the default one first; Esc / cancel stays on the desktop. */
export function leaveDialog() {
  const m = MP(), def = m.leave === 'close' ? 'close' : 'sleep';
  const choose = async (choice) => {
    close(); closeViewer(); go('#/'); // first: the server ends this view as it carries out the choice
    try { S.mypc = await post('/mypc', { action: 'leave', choice }); } catch (e) { return toast(e.message); }
    toast(choice === 'close' ? T('המחשב שלי נסגר. כל התוכנות נסגרו.', 'My computer is closed. All programs were closed.') : T(`המחשב שלי ישן ונשאר פתוח עד ${hhmm(S.mypc.session.closeAt)}. נשלח תזכורת 5 דקות לפני.`, `My computer is asleep and stays open until ${hhmm(S.mypc.session.closeAt)}. You get a reminder 5 minutes before.`), 6000);
  };
  const b = { sleep: h('button', { class: 'mpchoice' + (def === 'sleep' ? ' def' : ''), onclick: () => choose('sleep') }, h('b', {}, T('שינה', 'Sleep')), h('span', {}, T(`הכל נשאר פתוח ונסגר אחרי ${m.sleepMin} דקות`, `Everything stays open and closes after ${m.sleepMin} minutes`))),
    close: h('button', { class: 'mpchoice' + (def === 'close' ? ' def' : ''), onclick: () => choose('close') }, h('b', {}, T('סגירה', 'Close')), h('span', {}, T('יציאה מהמשתמש עכשיו. כל התוכנות נסגרות והזיכרון חוזר לבוטים', 'Log out now. All programs close and the memory goes back to the bots'))) };
  const close = modal(h('div', { class: 'sheet', style: { width: 'min(440px,100%)' } }, h('div', { class: 'body' }, h('h3', { style: { margin: '0 0 12px' } }, T('לצאת מהמחשב שלי?', 'Leave My computer?')), h('div', { class: 'mpchoices' }, def === 'close' ? [b.close, b.sleep] : [b.sleep, b.close])),
    h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => close() }, T('ביטול, להישאר', 'Cancel, stay')))));
  setTimeout(() => b[def].focus(), 50);
}

// ---------------------------------------------------------------- the page (#/mypc, #/mypc/keep)
export function mypcPage(arg) {
  const m = MP();
  const box = h('div', { class: 'empty mppage' });
  const draw = () => {
    const x = MP();
    if (!x.enabled) return box.replaceChildren(h('span', { class: 'fi' }, icon('monitor')), h('h2', {}, T('המחשב שלי', 'My computer')), h('p', {}, T('שולחן עבודה משלך בתוך המחשב של הבוטים. מפעילים אותו פעם אחת בהגדרות.', 'A desktop of your own inside the bots\' computer. Switch it on once in Settings.')), h('button', { class: 'btn primary', onclick: () => go('#/settings/mypc') }, T('להגדרות', 'Settings')));
    const s = x.session, busy = x.install.state !== 'done';
    box.replaceChildren(h('span', { class: 'fi' }, icon('monitor')), h('h2', {}, T('המחשב שלי', 'My computer')),
      h('p', {}, busy ? (x.install.state === 'failed' ? T('ההתקנה נכשלה: ', 'The installation failed: ') + x.install.msg : T(`שולחן העבודה מותקן… ${x.install.pct}%`, `Installing the desktop… ${x.install.pct}%`))
        : s.state === 'sleep' ? T(`ישן. נסגר ב-${hhmm(s.closeAt)}.`, `Asleep. Closes at ${hhmm(s.closeAt)}.`) : s.state === 'open' ? T('פתוח.', 'Open.') : T('סגור.', 'Closed.')),
      h('div', { class: 'chips' }, h('button', { class: 'btn primary', disabled: busy, onclick: () => openViewer() }, icon('monitor'), s.state === 'closed' ? T('פתח', 'Open') : T('חזור למחשב', 'Back to the desktop')),
        s.state === 'sleep' ? h('button', { class: 'btn', onclick: async () => { S.mypc = await post('/mypc', { action: 'keep' }); toast(T(`נשאר פתוח עד ${hhmm(S.mypc.session.closeAt)}`, `Stays open until ${hhmm(S.mypc.session.closeAt)}`)); draw(); } }, T('השאר פתוח', 'Keep open')) : null,
        s.state !== 'closed' ? h('button', { class: 'btn', onclick: async () => { if (await confirmDlg(T('לסגור את המחשב שלי? כל התוכנות שפתוחות בו ייסגרו.', 'Close My computer? Every program open on it closes.'), T('סגירה', 'Close'), true)) { S.mypc = await post('/mypc', { action: 'leave', choice: 'close' }); draw(); } } }, T('סגור עכשיו', 'Close now')) : null),
      h('p', { class: 'tiny' }, h('a', { href: '#/settings/mypc' }, T('הגדרות המחשב שלי', 'My computer settings'))));
  };
  mypcPage.redraw = draw;
  draw();
  if (arg === 'keep') post('/mypc', { action: 'keep' }).then((r) => { S.mypc = r; draw(); toast(r.session.state === 'sleep' ? T(`נשאר פתוח עד ${hhmm(r.session.closeAt)}`, `Stays open until ${hhmm(r.session.closeAt)}`) : T('המחשב שלי פתוח', 'My computer is open'), 5000); }).catch((e) => toast(e.message));
  else if (m.enabled && m.install?.state === 'done') setTimeout(() => { if (location.hash.startsWith('#/mypc')) openViewer(); }, 0);
  return [h('header', { class: 'head' }, ibtn('back', T('חזרה', 'Back'), () => go('#/'), 'back'), h('div', { class: 'ttl' }, h('b', {}, T('המחשב שלי', 'My computer')))), box];
}

// ---------------------------------------------------------------- Settings → My computer
const row = (title, sub, ctl) => h('div', { class: 'srow' }, h('div', { class: 'grow' }, h('div', {}, title), sub ? h('div', { class: 'tiny' }, sub) : null), ctl);
const group = (title, ...rows) => [h('h4', { class: 'sgt' }, title), h('div', { class: 'sgroup' }, rows)];
const swb = (on, onchange, { disabled = false, label } = {}) => { const b = h('button', { type: 'button', class: 'sw' + (on ? ' on' : ''), role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': label || null, disabled, onclick: () => { const v = !b.classList.contains('on'); b.classList.toggle('on', v); b.setAttribute('aria-checked', String(v)); onchange(v, b); } }); return b; };
const seg = (opts, val, onchange) => h('div', { class: 'seg' }, opts.map(([k, l]) => h('button', { type: 'button', class: val === k ? 'on' : '', 'aria-pressed': String(val === k), onclick: () => onchange(k) }, l)));

export function mypcSettings(content) {
  const redraw = () => mypcSettings(content);
  mypcSettings.redraw = () => { if (content.isConnected) redraw(); };
  const set = async (body) => { try { S.mypc = await patch('/mypc', body); } catch (e) { toast(e.message, 6000); } redraw(); };
  const act = async (action, extra = {}) => { try { S.mypc = await post('/mypc', { action, ...extra }); } catch (e) { toast(e.message, 6000); } redraw(); };
  const m = MP(), vmB = (S.vm?.backend || m.backend) !== 'containers';
  const head = h('h2', {}, T('המחשב שלי', 'My computer'));
  if (!m.enabled) {
    return content.replaceChildren(head,
      h('p', { class: 'muted small' }, vmB
        ? T('שולחן עבודה מלא של Ubuntu בשבילך, בתוך המחשב של הבוטים, שנפתח מכל אפליקציה של WitBox. יש לו משתמש משלו: הבוטים לא רואים את הקבצים שלך, והוא לא רואה את שלהם. ההפעלה הראשונה מתקינה את שולחן העבודה ברקע (10–20 דקות, כ-3GB). כשהוא פתוח הוא תופס כ-1.5–2GB זיכרון.', 'A full Ubuntu desktop for you, inside the bots\' computer, opened from any WitBox app. It has a user of its own: the bots do not see your files and it does not see theirs. The first time installs the desktop in the background (10–20 minutes, about 3 GB). While open it takes about 1.5–2 GB of memory.')
        : T('שולחן עבודה משלך — אותו שולחן כמו של הבוטים — במחשב קטן נפרד, שנפתח מכל אפליקציה של WitBox. הבוטים לא רואים את הקבצים שלך, והוא לא רואה את שלהם.', 'A desktop of your own — the same desktop as the bots\' — in a separate small computer, opened from any WitBox app. The bots do not see your files and it does not see theirs.')),
      h('div', { class: 'sgroup' }, row(h('b', {}, T('הפעלת המחשב שלי', 'Turn on My computer')), m.keptFiles ? T('הקבצים מהפעם הקודמת נשמרו ויחזרו.', 'Your files from last time were kept and come back.') : null, h('button', { class: 'btn sm primary', onclick: () => act('enable') }, T('הפעל', 'Turn on')))));
  }
  const s = m.session, inst = m.install, closed = s.state === 'closed';
  const status = inst.state === 'running' ? h('div', { style: { minWidth: '140px' } }, h('div', { class: 'tiny' }, T('מתקין את שולחן העבודה… ', 'Installing the desktop… ') + inst.pct + '%'), h('div', { class: 'bar', style: { marginTop: '5px' } }, h('i', { style: { width: Math.max(3, inst.pct) + '%' } })))
    : inst.state === 'failed' ? h('span', { class: 'row' }, h('span', { class: 'pill bad' }, T('נכשל', 'Failed')), h('button', { class: 'btn sm', onclick: () => act('retry') }, T('נסה שוב', 'Try again')))
      : h('span', { class: 'pill ' + (s.state === 'open' ? 'ok' : s.state === 'sleep' ? 'warn' : '') }, s.state === 'open' ? T('פתוח', 'Open') : s.state === 'sleep' ? T('ישן עד ', 'Asleep until ') + hhmm(s.closeAt) : T('סגור', 'Closed'));
  const working = S.bots.filter((b) => b.status).map((b) => b.name);
  const sm = m.smooth, gpus = m.gpus;
  const shareRows = !m.share.created ? [row(T('תיקייה משותפת', 'Shared folder'), T(`תיקייה אחת בבית שלך ("${T('קבצים לבוטים', 'Files for bots')}") שבוטים שתבחר רואים במחשב שלהם.`, `One folder in your home ("${T('קבצים לבוטים', 'Files for bots')}") that the bots you choose see on their computer.`), h('button', { class: 'btn sm', onclick: () => act('share-create') }, T('צור תיקייה', 'Create folder')))]
    : [row(h('b', {}, T('התיקייה ', 'The folder ') + '"' + m.share.name + '"'), [T('פתוחה לבוטים שמסומנים כאן, במחשב שלהם בתיקייה ', 'Open to the bots switched on here, on their computer at '), h('bdi', { dir: 'ltr' }, '~/witbox/owner-share'), T('. סגירה חלה מיד, גם על בוט באמצע משימה.', '. Closing applies at once, also to a bot in the middle of a task.')], swb(m.share.on, (v) => set({ share: { on: v } }), { label: T('שיתוף עם הבוטים', 'Share with the bots') })),
      ...S.bots.map((b) => row(h('span', { dir: 'auto' }, b.name), m.share.needsRestart?.[b.id] ? T('יקבל את התיקייה אחרי איפוס המחשב שלו (הגדרות ← מחשב)', 'Gets the folder after its computer is reset (Settings → Computer)') : null, swb(!!m.share.bots[b.id], (v) => set({ share: { bots: { [b.id]: v } } }), { disabled: !m.share.on, label: b.name })))];
  const gpuRows = !gpus ? [row(T('כרטיסי המסך של השרת', 'The server\'s graphics cards'), T('הבדיקה מריצה כל כרטיס באמת, כמו שמצב חלק ישתמש בו.', 'The test really runs each card the way smooth mode will use it.'), h('button', { class: 'btn sm', onclick: (e) => { e.currentTarget.disabled = true; e.currentTarget.textContent = T('בודק…', 'Testing…'); act('gpu-test'); } }, T('בדוק', 'Test')))]
    : [...gpus.map((g) => row(h('span', {}, g.name, ' ', h('span', { class: 'pill ' + (g.ok ? 'ok' : 'bad') }, g.ok ? T('נבדק ועובד', 'Tested and works') : T('לא נתמך', 'Not supported'))),
      g.ok ? (g.encode?.ok ? T('וידאו H.264 מקודד בכרטיס', 'H.264 video is encoded on the card') : T('הווידאו יקודד בתוכנה: ', 'Video will be encoded in software: ') + (g.encode?.why || '')) : g.why,
      g.ok ? h('input', { type: 'radio', name: 'mpgpu', checked: sm.card === g.id, 'aria-label': g.name, onchange: () => set({ smooth: { on: true, card: g.id } }) }) : null)),
      row(T('בדיקה חוזרת', 'Test again'), null, h('button', { class: 'btn sm', onclick: (e) => { e.currentTarget.disabled = true; act('gpu-test'); } }, T('בדוק', 'Test')))];
  const pending = vmB && sm.pending;
  content.replaceChildren(head,
    h('div', { class: 'sgroup' },
      row(h('b', {}, T('המחשב שלי', 'My computer')), inst.state === 'failed' && inst.msg ? h('span', { class: 'bad', dir: 'auto' }, inst.msg) : vmB ? T('Ubuntu עם שולחן העבודה הרגיל שלו · משתמש: ', 'Ubuntu with its standard desktop · user: ') + m.user : T('אותו שולחן עבודה כמו של הבוטים, במחשב קטן נפרד', 'The same desktop as the bots\', in a separate small computer'), status),
      row(T('פתיחה', 'Open'), T('נפתח גם מהרשימה הראשית', 'Also opens from the main list'), h('span', { class: 'row' }, h('button', { class: 'btn sm primary', disabled: inst.state !== 'done', onclick: () => { go('#/mypc'); } }, T('פתח', 'Open')), !closed ? h('button', { class: 'btn sm', onclick: async () => { if (await confirmDlg(T('לסגור את המחשב שלי? כל התוכנות שפתוחות בו ייסגרו.', 'Close My computer? Every program open on it closes.'), T('סגירה', 'Close'), true)) act('leave', { choice: 'close' }); } }, T('סגור', 'Close')) : null))),
    ...group(T('יציאה', 'Leaving'),
      row(T('ברירת המחדל ביציאה', 'Default when leaving'), T('מה מודגש בחלון שנפתח ביציאה', 'What the dialog shown when leaving offers first'), seg([['sleep', T('שינה', 'Sleep')], ['close', T('סגירה', 'Close')]], m.leave, (v) => set({ leave: v }))),
      row(T('זמן שינה', 'Sleep time'), T('אחרי הזמן הזה המחשב שלי נסגר עם כל התוכנות. 5 דקות לפני מגיעה התראה עם "השאר פתוח".', 'After this time My computer closes with all its programs. 5 minutes before, a notification offers "Keep open".'),
        h('select', { class: 'dsel', onchange: (e) => set({ sleepMin: Number(e.target.value) }) }, [10, 15, 30, 45, 60, 90, 120, 180, 240, 480].concat([m.sleepMin]).filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b).map((n) => h('option', { value: n, selected: n === m.sleepMin }, n < 60 ? n + ' ' + T('דקות', 'minutes') : (n / 60) + ' ' + T('שעות', 'hours')))))),
    ...group(T('הרשאות', 'Rights'),
      row(T('הרשאות מנהל (sudo)', 'Administrator rights (sudo)'), (closed ? '' : T('אפשר לשנות רק כשהמחשב שלי סגור. ', 'Can be changed only while My computer is closed. ')) + (m.sudoPending ? T('השינוי יחול בפתיחה הבאה.', 'The change applies at the next open.') : T('מאפשר להתקין תוכנות. כבוי כברירת מחדל.', 'Lets you install programs. Off by default.')), swb(m.sudo, (v) => set({ sudo: v }), { disabled: !closed }))),
    ...group(T('תיקייה משותפת עם הבוטים', 'Folder shared with the bots'), ...shareRows),
    ...group(T('מצב חלק', 'Smooth mode'),
      row(h('span', {}, T('מצב חלק', 'Smooth mode'), ' ', h('span', { class: 'pill' }, T('אופציונלי', 'Optional'))), vmB ? T('משתף את כרטיס המסך של השרת עם המחשב שלך בלבד (שולחנות הבוטים לא משתנים), ומזרים את שולחן העבודה כווידאו H.264. דורש הפעלה מחדש של מחשב הבוטים.', 'Shares the server\'s graphics card with your desktop only (the bots\' desktops do not change), and streams the desktop as H.264 video. Needs a restart of the bots\' computer.') : T('נותן לשולחן העבודה שלך את כרטיס המסך של השרת ומזרים אותו כווידאו H.264. חל בפתיחה הבאה.', 'Gives your desktop the server\'s graphics card and streams it as H.264 video. Applies at the next open.'),
        swb(sm.on, (v) => { if (v && !(gpus || []).some((g) => g.ok)) { toast(T('קודם בודקים את כרטיסי המסך ובוחרים אחד שעובד', 'First test the graphics cards and pick one that works'), 5000); return redraw(); } set({ smooth: { on: v, card: v ? sm.card || gpus.find((g) => g.ok).id : sm.card } }); })),
      ...gpuRows,
      sm.failed ? row(h('span', { class: 'bad' }, T('מצב חלק לא הופעל', 'Smooth mode did not start')), h('span', { dir: 'ltr' }, sm.failed), null) : null,
      pending ? h('div', { class: 'srow' }, h('div', { class: 'grow' }, h('b', {}, T('צריך להפעיל מחדש את מחשב הבוטים', 'The bots\' computer must restart')), h('div', { class: 'tiny' }, (working.length ? T('עובדים עכשיו: ', 'Working now: ') + working.join(', ') + T('. כדאי לחכות שיסיימו. ', '. Better wait until they finish. ') : T('אף בוט לא עובד עכשיו. ', 'No bot is working now. ')) + T('כל שולחנות העבודה ייסגרו לכמה דקות. אם המחשב לא יעלה עם הכרטיס, הוא יעלה בלעדיו ותגיע הודעה.', 'Every desktop closes for a few minutes. If the computer does not start with the card, it starts without it and you are told.'))),
        h('button', { class: 'btn sm acc', onclick: async () => { if (await confirmDlg(T('להפעיל מחדש את מחשב הבוטים עכשיו?', 'Restart the bots\' computer now?') + (working.length ? ' ' + T('בוטים באמצע עבודה ייעצרו.', 'Bots in the middle of work are interrupted.') : ''), T('הפעל מחדש', 'Restart'), true)) act('smooth-apply'); } }, T('הפעל מחדש', 'Restart'))) : null,
      !canStream() ? row(T('הדפדפן הזה', 'This browser'), T('לא מציג וידאו H.264 (אין בו WebCodecs). כאן המחשב שלי יוצג בדרך הרגילה.', 'Cannot show H.264 video (no WebCodecs). Here My computer is shown the regular way.'), null) : null),
    ...group(T('כיבוי', 'Turn off'),
      row(T('כיבוי המחשב שלי', 'Turn off My computer'), T('המשתמש שלך נמחק ממחשב הבוטים. אפשר לשמור את הקבצים לפעם הבאה.', 'Your user is removed from the bots\' computer. Your files can be kept for next time.'), h('button', { class: 'btn sm danger', onclick: () => offDialog(act) }, T('כיבוי', 'Turn off')))));
}
function offDialog(act) {
  const cb = h('input', { type: 'checkbox', id: 'mpdel' });
  const close = modal(h('div', { class: 'sheet', style: { width: 'min(440px,100%)' } }, h('div', { class: 'body' }, h('h3', { style: { margin: '0 0 8px' } }, T('לכבות את המחשב שלי?', 'Turn off My computer?')), h('p', { class: 'muted small' }, T('אם הוא פתוח, כל התוכנות בו ייסגרו.', 'If it is open, all its programs close.')),
    h('label', { class: 'row', for: 'mpdel', style: { gap: '8px', cursor: 'pointer' } }, cb, h('span', {}, T('למחוק גם את הקבצים שלי (אי אפשר לבטל)', 'Also delete my files (cannot be undone)')))),
    h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => close() }, T('ביטול', 'Cancel')), h('button', { class: 'btn danger', onclick: () => { close(); act('disable', { files: cb.checked }); } }, T('כיבוי', 'Turn off')))));
}
/** A 'mypc' event from the server: what is on screen follows it. */
export function onMypcEvent() { mypcSettings.redraw?.(); if (location.hash.startsWith('#/mypc') && !V) mypcPage.redraw?.(); }
