// WitBox Live — "Control my computer": the button in every bot's chat (server/live.mjs).
// Pressing it asks once, in plain words, and only then tells the computer's own tool to start.
import { S, T, h, icon, api, post, toast, modal, confirmDlg } from './ui.js';
import { startDictation, stopDictation, dictating, speechSupported } from './voice.js';

const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h18v11H3zM8 20h8M12 16v4"/><path d="M11 8l5 2.6-2.2.7-.7 2.2z" fill="currentColor"/></svg>';
const sessionOf = (botId) => (S.live?.agents || []).find((a) => a.session?.botId === botId);

async function press(b) {
  const on = sessionOf(b.id);
  if (on) { await post('/live/stop', { botId: b.id }); return toast(T('השליטה במחשב הופסקה', 'Control of the computer stopped')); }
  let l; try { l = await api('/live'); } catch (e) { return toast(String(e.message || e)); }
  const here = l.agents.filter((a) => a.here);
  let target = here[0];
  if (here.length > 1) { target = await choose(here); if (!target) return; }
  // the tool is not running on the computer in front of the owner: say so (and offer it) before anything else is controlled
  if (!target) { target = await notHere(l); if (!target) return; }
  // the owner's exact wording; the computer's name is added only when it is not the one in front of them
  const text = T('האם אתה בטוח? הבוט הולך לקבל שליטה מלאה על המחשב שלך.', 'Are you sure? The bot is going to get full control of your computer.') + (target.here ? '' : ' ' + T(`(המחשב: ${target.name})`, `(Computer: ${target.name})`));
  if (!await confirmDlg(text, T('כן, לאפשר', 'Yes, allow'), true)) return;
  try { await post('/live/start', { botId: b.id, agentId: target.id, confirmed: true }); toast(T(`${b.name} שולט עכשיו במחשב ${target.name}`, `${b.name} now controls ${target.name}`)); }
  catch (e) { toast(String(e.message || e)); }
}
/** No tool on this computer. Offers the tool for this system when the server has it, and the other computers that do run it. */
const notHere = (l) => new Promise((res) => {
  const os = /Windows/i.test(navigator.userAgent) ? 'windows' : /Linux/i.test(navigator.userAgent) && !/Android/i.test(navigator.userAgent) ? 'linux' : null;
  // the tool keeps a line that carries the keyboard and the mouse: it takes a plain http address only on this computer
  // and on the tailnet (live/core link.rs server_ok; the server refuses the download too)
  const plainOutside = location.protocol === 'http:' && !/^(localhost|.*\.localhost|127(\.\d+){3}|\[::1\]|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])(\.\d+){2}|.*\.ts\.net|\[fd7a:115c:a1e0:.*\])$/i.test(location.hostname);
  const link = os && l.tool?.[os] && !plainOutside ? `/api/live/tool?os=${os}&at=${encodeURIComponent(location.origin)}` : null;
  const p = (text, style = {}) => h('p', { style: { margin: '0 0 10px', ...style } }, text);
  const small = { fontSize: '12px', opacity: 0.75, wordBreak: 'break-all' };
  const cmd = `chmod +x witbox-live-linux-x86_64 && ./witbox-live-linux-x86_64 --connect ${location.origin}`;
  const close = modal(h('div', { class: 'sheet', style: { width: 'min(460px,100%)' } }, h('div', { class: 'body' },
    h('h3', { style: { margin: '4px 0 8px' } }, T('שלוט במחשב שלי', 'Control my computer')),
    p(T('כלי השליטה (WitBox Live) לא פועל במחשב הזה.', 'The control tool (WitBox Live) is not running on this computer.')),
    ...(link && os === 'windows' ? [
      p(T('מורידים ומפעילים אותו פעם אחת. כשמופיעה בראש המסך ההודעה "מחובר ל‑WitBox", לוחצים שוב על הכפתור הזה.', 'Download and run it once. When "Connected to WitBox" shows at the top of the screen, press this button again.')),
      h('a', { class: 'btn primary', href: link, download: '', style: { display: 'inline-block', marginBottom: '10px' } }, T('הורדה ל‑Windows', 'Download for Windows')),
      p(T('Windows עשוי להזהיר מפני קובץ לא מוכר: בוחרים "מידע נוסף" ואז "הפעל בכל זאת". אחרי הפעלה מחדש של המחשב מפעילים את הקובץ שוב. אם ההורדה לא מתחילה, פותחים בדפדפן: ', 'Windows may warn about an unknown file: choose "More info", then "Run anyway". After the computer restarts, run the file again. If the download does not start, open in a browser: ') + location.origin + link, small),
    ] : link ? [
      p(T('מורידים את הכלי ומריצים אותו בטרמינל, מהתיקייה שאליה ירד. כשמופיעה בראש המסך ההודעה "מחובר ל‑WitBox", לוחצים שוב על הכפתור הזה.', 'Download the tool and run it in a terminal, from the folder it was saved to. When "Connected to WitBox" shows at the top of the screen, press this button again.')),
      h('a', { class: 'btn primary', href: link, download: '', style: { display: 'inline-block', marginBottom: '10px' } }, T('הורדה ל‑Linux', 'Download for Linux')),
      h('pre', { dir: 'ltr', style: { margin: '0 0 10px', padding: '8px 10px', fontSize: '12px', whiteSpace: 'pre-wrap', wordBreak: 'break-all', borderRadius: '8px', background: 'rgba(127,127,127,.15)', userSelect: 'all' } }, cmd),
      p(T('מתאים לשולחן עבודה של X11, וצריך את החבילות tesseract ו‑xdotool.', 'For an X11 desktop; it needs the packages tesseract and xdotool.'), small),
    ] : plainOutside && os ? [p(T('WitBox פתוח כאן בכתובת http רגילה שאינה ברשת ה‑Tailscale שלך, ו‑WitBox Live לא מתחבר לכתובת כזאת: דרך החיבור עוברים המקלדת והעכבר. פותחים את WitBox בכתובת ה‑https או ה‑Tailscale שלו ולוחצים שוב.', 'WitBox is open here at a plain http address outside your Tailscale network, and WitBox Live does not connect to such an address: the keyboard and the mouse travel over that line. Open WitBox at its https or Tailscale address and press again.'))]
    : [p(os ? T('הכלי לא נמצא בשרת הזה. מפעילים אותו במחשב שרוצים לשלוט בו, ואז לוחצים שוב.', 'This server does not have the tool. Start it on the computer you want controlled, then press again.') : T('הכלי פועל במחשבי Windows ו‑Linux. פותחים את WitBox במחשב שרוצים לשלוט בו ולוחצים שם על הכפתור.', 'The tool runs on Windows and Linux computers. Open WitBox on the computer you want controlled and press the button there.'))]),
    ...(l.agents.length ? [p(T('אפשר גם לשלוט במחשב אחר שהכלי כבר פועל בו:', 'You can also control another computer that already runs the tool:'), { marginTop: '6px' }),
      ...l.agents.map((a) => h('button', { class: 'btn', style: { width: '100%', marginBottom: '8px' }, onclick: () => { res(a); close(); } }, a.name))] : [])),
    h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => { res(null); close(); } }, T('סגור', 'Close')))), { onclose: () => res(null) });
});
const choose = (list) => new Promise((res) => {
  const close = modal(h('div', { class: 'sheet', style: { width: 'min(420px,100%)' } }, h('div', { class: 'body' },
    h('h3', { style: { margin: '4px 0 10px' } }, T('באיזה מחשב לשלוט?', 'Which computer?')),
    ...list.map((a) => h('button', { class: 'btn', style: { width: '100%', marginBottom: '8px' }, onclick: () => { res(a); close(); } }, a.name)))), { onclose: () => res(null) });
});

export function liveBtn(b) {
  const on = !!sessionOf(b.id), title = on ? T('להפסיק את השליטה במחשב שלי', 'Stop controlling my computer') : T('שלוט במחשב שלי', 'Control my computer');
  return h('button', { class: 'iconbtn livebtn' + (on ? ' on' : ''), title, 'aria-label': title, html: ICON, onclick: () => press(b) });
}

// ---- The tool's ears. When the tool on this computer asks for WitBox's own speech recognition, this page listens
// with exactly what WitBox's dictation uses here (voice.js) and passes on the text it hears; the tool treats it as
// its own hearing (a task, "stop", yes/no). One page per computer does it; the server decides which.
const PAGE = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const hereOf = new Map(), gaveUp = new Set();
let ear = null; // { agentId, key, ends, beat, wait }
const tell = (path, o) => post(path, { agentId: ear?.agentId || o.agentId, page: PAGE, ...o }).catch(() => ({}));
function hear() {
  const e = ear; if (!e) return;
  if (dictating()) { e.wait = setTimeout(hear, 1500); return; } // the owner is dictating into the chat right now
  let done = 0, last = '', open = false;
  startDictation({
    onText: (x) => { if (ear !== e) return; const t = String(x || '').slice(done).trim(); if (!t) return; last = t; open = true; tell('/live/heard', { text: t, final: false }); },
    onFinal: (t) => { if (ear !== e) return; done += String(t).length + 1; last = ''; open = false; tell('/live/heard', { text: String(t).trim(), final: true }); },
    onEnd: () => {
      if (ear !== e) return;
      if (open) tell('/live/heard', { text: last === '…' ? '' : last, final: true });
      // the recogniser stops by itself after a sentence or a silence: listen again, unless it cannot start at all
      const now = Date.now(); e.ends = e.ends.filter((x) => now - x < 4000); e.ends.push(now);
      if (e.ends.length >= 6) { gaveUp.add(e.key); return stopEar(true, 'the recogniser keeps stopping (microphone blocked?)'); }
      hear();
    },
  });
}
function stopEar(release, why) {
  const e = ear; if (!e) return; ear = null; clearTimeout(e.wait);
  try { stopDictation(); } catch {}
  if (release) post('/live/voice', { agentId: e.agentId, page: PAGE, release: true, why }).catch(() => {});
}
let syncing = false;
export async function liveSync() {
  if (syncing) return; syncing = true;
  try {
    const want = (S.live?.agents || []).filter((a) => a.session && a.voice);
    if (ear) {
      const a = want.find((x) => x.id === ear.agentId);
      if (!a || (a.voice.by && a.voice.by !== PAGE)) stopEar(false);
      else if (Date.now() - ear.beat > 20000) { ear.beat = Date.now(); const r = await tell('/live/voice', {}); if (r.ok === false) stopEar(false); }
      return;
    }
    if (!speechSupported()) return;
    for (const a of want) {
      const key = a.id + ':' + a.session.since;
      if (a.voice.by || gaveUp.has(key)) continue;
      if (!hereOf.has(a.id)) { const l = await api('/live'); for (const x of l.agents) hereOf.set(x.id, !!x.here); }
      if (!hereOf.get(a.id)) continue;
      const how = window.SpeechRecognition || window.webkitSpeechRecognition ? 'browser recogniser' : 'server stt';
      const r = await post('/live/voice', { agentId: a.id, page: PAGE, how }).catch(() => ({}));
      if (r.ok && !ear) { ear = { agentId: a.id, key, ends: [], beat: Date.now(), wait: 0 }; hear(); }
      return;
    }
  } catch {} finally { syncing = false; }
}
setInterval(liveSync, 1500);
addEventListener('pagehide', () => { if (ear) fetch('/api/live/voice', { method: 'POST', keepalive: true, headers: { 'X-CB': '1', 'content-type': 'application/json' }, body: JSON.stringify({ agentId: ear.agentId, page: PAGE, release: true, why: 'the page was closed' }) }).catch(() => {}); });

// ---- Voice control while sharing control of a bot's own computer (panel.js puts the button in the desktop's bar).
// The same hearing as above: WitBox's own speech recognition, listening on and on. Every sentence goes to the bot as a
// command for its desktop; "עצור" / "stop" stops the bot. Nothing is spoken back, and the desktop stays in view.
let dv = null; // { botId, cap, ends, wait, gone }
const isStop = (t) => { const w = String(t).replace(/[^\p{L}\p{N} ]/gu, ' ').trim().toLowerCase().split(/\s+/); return w.length <= 3 && ['עצור', 'תעצור', 'עצרי', 'תעצרי', 'סטופ', 'stop'].includes(w[0]); };
function dvSay(text) {
  const e = dv; if (!e || !text) return;
  if (isStop(text)) { e.cap.textContent = T('עוצר…', 'Stopping…'); return post(`/bots/${e.botId}/stop`).then(() => { if (dv === e) e.cap.textContent = T('נעצר. מקשיב…', 'Stopped. Listening…'); }).catch((er) => toast(er.message)); }
  e.cap.textContent = T('נשלח לבוט: ', 'Sent to the bot: ') + text;
  post('/live/desk-say', { botId: e.botId, text }).catch((er) => { toast(er.message); if (dv === e) e.cap.textContent = T('מקשיב…', 'Listening…'); });
}
function dvHear() {
  const e = dv; if (!e) return;
  if (dictating()) { e.wait = setTimeout(dvHear, 1500); return; }
  let done = 0;
  startDictation({
    onText: (x) => { if (dv !== e) return; const t = String(x || '').slice(done).trim(); if (t && t !== '…') e.cap.textContent = t; },
    onFinal: (t) => { if (dv !== e) return; done += String(t).length + 1; dvSay(String(t).trim()); },
    onEnd: () => {
      if (dv !== e) return;
      const now = Date.now(); e.ends = e.ends.filter((x) => now - x < 4000); e.ends.push(now);
      if (e.ends.length >= 6) { dvStop(); return toast(T('זיהוי הדיבור לא זמין כאן (בודקים שהמיקרופון מותר לאתר)', 'Speech recognition is not available here (check the microphone permission)'), 5000); }
      dvHear();
    },
  });
}
function dvStop() { const e = dv; if (!e) return; dv = null; clearTimeout(e.wait); try { stopDictation(); } catch {} e.cap.textContent = ''; document.querySelectorAll('.dvbtn').forEach((b) => b.classList.remove('primary')); }
/** The button and its caption, for the bar of a desktop that is in shared control. */
export function deskVoice(botId) {
  const on = dv?.botId === botId;
  const cap = on ? dv.cap : h('span', { class: 'tiny dvcap', dir: 'auto', style: { maxWidth: '260px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } });
  const btn = h('button', { class: 'btn sm dvbtn' + (on ? ' primary' : ''), title: T('מדברים, והבוט מבצע במחשב שלו. "עצור" עוצר אותו.', 'Speak, and the bot does it on its computer. "Stop" stops it.'), onclick: () => {
    if (dv?.botId === botId) return dvStop();
    if (!speechSupported()) return toast(T('זיהוי דיבור לא נתמך כאן. במחשב: Chrome או Edge; באנדרואיד: אפליקציית WitBox.', 'Speech recognition is not supported here.'), 5000);
    if (ear || dictating()) return toast(T('המיקרופון בשימוש כרגע', 'The microphone is in use right now'));
    dvStop(); dv = { botId, cap, ends: [], wait: 0, gone: 0 }; cap.textContent = T('מקשיב…', 'Listening…'); btn.classList.add('primary'); dvHear();
  } }, icon('mic'), T('שליטה בקול', 'Voice control'));
  return [cap, btn];
}
// it stops by itself when the desktop leaves shared control or its panel is closed
setInterval(() => { if (!dv) return; const d = S.bots?.find((b) => b.id === dv.botId)?.desktop; if (!d?.running || !d.shared) return dvStop(); dv.gone = dv.cap.isConnected ? 0 : dv.gone + 1; if (dv.gone >= 3) dvStop(); }, 1000);
