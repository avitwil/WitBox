// Updates: the blue "Update" button and everything behind it. One tap brings the server to the newest GitHub release,
// then this device's app (and the watch) to the version the server now serves — nothing is downloaded by hand.
import { S, T, h, icon, api, post, toast, modal, confirmDlg, native } from './ui.js';

export const U = { app: null, watch: null, busy: false };
const nums = (v) => String(v || '').replace(/^v/, '').split(/[.\-+]/).slice(0, 3).map((x) => parseInt(x, 10) || 0);
export const newer = (a, b) => { const x = nums(a), y = nums(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
const changed = () => window.dispatchEvent(new CustomEvent('cb-update'));

export function appFile() {
  if (native.platform === 'android') return U.app?.edition === 'full' || /-full/.test(U.app?.appVersion || '') ? 'WitBox-full.apk' : 'WitBox.apk';
  return native.platform === 'windows' ? 'WitBox-windows-x64.exe' : native.platform === 'linux' ? 'witbox-linux-x86_64' : null;
}
// What is waiting: { server, app, watch, any, version }
export function pending() {
  const u = S.update || {}; const f = appFile();
  const server = !!u.available && !!u.canInstall;
  const app = !!(native.available && f && u.apps?.[f] && U.app?.appVersion && newer(u.current, U.app.appVersion) && U.app.canSelfUpdate !== false);
  const watch = !!(native.platform === 'android' && U.watch?.connected && U.watch.version && u.apps?.['WitBox-wear.apk'] && newer(u.current, U.watch.version));
  return { server, app, watch, any: server || app || watch, version: server ? u.latest : u.current };
}
// The phone tells the server what it sees of its watch, so the interfaces without a watch can show it (Settings → Watch).
export function reportWatch() {
  const w = U.watch; if (!w || native.platform !== 'android') return;
  post('/watch/status', { connected: !!w.connected, hasApp: !!w.hasApp, name: w.name || '', version: w.version || '', fetch: !!w.fetch, face: w.face || null, own: w.own || null }).catch(() => {});
}
export async function init() {
  if (native.available) {
    const i = await native.call('getDeviceInfo'); if (!i.error) U.app = i;
    changed();
    if (native.platform === 'android') { const w = await native.call('getWatchInfo'); if (!w.error) { U.watch = w; if (w.connected) reportWatch(); } }
  }
  changed();
  const after = localStorage.cbUpdated; // set just before the page reloaded onto the new server
  if (after) { delete localStorage.cbUpdated; toast(T('WitBox עודכן לגרסה ', 'WitBox was updated to ') + (S.server?.version || ''), 4000); }
  // Every part runs the server's version: an app (and a watch) that is behind is brought up by itself, once per version;
  // after that the blue button stays for a later try.
  const p = pending(), v = S.update?.current;
  if (!p.server && (p.app || p.watch) && v && (after || localStorage.cbAutoUpdate !== v)) { localStorage.cbAutoUpdate = v; updateNow(); }
}

// The blue button for the top of the sidebar; null when everything is current.
export function updateButton() {
  const p = pending(); if (!p.any && !U.busy) return null;
  const what = p.server ? T('עדכן עכשיו לגרסה ', 'Update now to version ') + p.version : p.app ? T('עדכן את האפליקציה לגרסה ', 'Update the app to version ') + p.version : T('עדכן את אפליקציית השעון', 'Update the watch app');
  return h('button', { class: 'updpill' + (U.busy ? ' busy' : ''), title: what, 'aria-label': what, onclick: () => updateNow() }, icon('dl'), h('span', {}, U.busy ? T('מעדכן…', 'Updating…') : T('עדכון', 'Update')));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let dlg = null; // the one progress dialog
function progress(title) {
  if (dlg) { dlg.title.textContent = title; return dlg; }
  const t = h('b', {}, title), line = h('div', { class: 'small muted', style: { marginTop: '6px', minHeight: '20px' } }), bar = h('i', {}), foot = h('div', { class: 'foot', hidden: true });
  const close = modal(h('div', { class: 'sheet updsheet', style: { width: 'min(420px,100%)' } }, h('div', { class: 'body' }, h('div', { class: 'row' }, h('span', { class: 'updico' }, icon('dl')), t), h('div', { class: 'updbar' }, bar), line), foot), { onclose: () => { dlg = null; } });
  dlg = { title: t, close,
    set(text, pct) { foot.hidden = true; line.className = 'small muted'; line.textContent = text; bar.style.width = (pct == null ? 100 : Math.max(3, pct)) + '%'; bar.classList.toggle('run', pct == null); },
    ask(text, btns) { line.className = 'small'; line.textContent = text; bar.style.width = '0'; bar.classList.remove('run'); foot.hidden = false; foot.style.flexWrap = 'wrap'; foot.replaceChildren(...btns.map(([label, cls, fn]) => h('button', { class: 'btn ' + cls, onclick: fn }, label))); },
    end(text, bad) { line.textContent = text; line.className = 'small ' + (bad ? 'bad' : ''); bar.style.width = bad ? '0' : '100%'; bar.classList.remove('run'); foot.hidden = false; foot.replaceChildren(h('button', { class: 'btn primary', onclick: close }, T('סגור', 'Close'))); },
  };
  return dlg;
}
const WHY = () => ({ dev: T('זה עותק פיתוח של השרת; הוא מתעדכן ידנית.', 'This server is a development copy; it is updated by hand.'), readonly: T('לשרת אין הרשאת כתיבה לתיקיית ההתקנה. הרץ במחשב השרת: witbox update', 'The server cannot write to its install folder. On the server machine run: witbox update'), docker: T('זו התקנת Docker: מעדכנים אותה מבחוץ: קובץ docker-compose.yml של הגרסה החדשה ו-docker compose up -d --build (או Redeploy בלוח הבקרה).', 'This is a Docker install: update it from outside: the new version\'s docker-compose.yml and docker compose up -d --build (or Redeploy in the control panel).') });

export async function updateNow({ only } = {}) {
  if (U.busy) return; const p = pending();
  if (!only && !p.any) { const u = S.update || {}; return toast(u.available && u.why ? WHY()[u.why] : T('הכול מעודכן', 'Everything is up to date')); }
  U.busy = true; changed();
  try {
    if (p.server && !only) return await updateServer(p.version); // the page reloads at the end and carries on with the app
    if (p.watch && (!only || only === 'watch')) { await updateWatch(); if (only) return; } // the watch first: updating the phone app closes it, and the file travels through it
    if (p.app && (!only || only === 'app')) return await updateApp();
  } catch (e) { progress(T('העדכון נכשל', 'The update failed')).end(String(e.message || e), true); }
  finally { U.busy = false; changed(); }
}

async function updateServer(version) {
  const working = S.bots.filter((b) => b.status).length;
  if (working && !await confirmDlg((working === 1 ? T('בוט אחד עובד כרגע. העדכון מפעיל את השרת מחדש ועוצר אותו. לעדכן עכשיו?', '1 bot is working right now. Updating restarts the server and stops it. Update now?') : T(`${working} בוטים עובדים כרגע. העדכון מפעיל את השרת מחדש ועוצר אותם. לעדכן עכשיו?`, `${working} bots are working right now. Updating restarts the server and stops them. Update now?`)), T('עדכן עכשיו', 'Update now'))) return;
  const d = progress(T('מעדכן את WitBox לגרסה ', 'Updating WitBox to ') + version);
  d.set(T('מוריד מ-GitHub…', 'Downloading from GitHub…'), 0);
  await post('/update', { action: 'install' });
  const label = { downloading: T('מוריד מ-GitHub…', 'Downloading from GitHub…'), verifying: T('בודק את הקובץ…', 'Checking the file…'), installing: T('מתקין…', 'Installing…'), restarting: T('מפעיל את השרת מחדש…', 'Restarting the server…') };
  const t0 = Date.now();
  while (Date.now() - t0 < 30 * 60000) {
    await sleep(1200);
    let st = null, ver = null; try { st = await api('/update'); ver = st.current; } catch { try { ver = (await api('/state')).server.version; } catch {} }
    if (ver && !newer(version, ver)) { localStorage.cbUpdated = '1'; d.set(T('עודכן. טוען מחדש…', 'Updated. Reloading…'), 100); await sleep(700); return location.reload(); }
    if (!st) { d.set(label.restarting, null); continue; }
    if (st.phase === 'failed') throw new Error(st.error || 'failed');
    if (st.phase === 'restarting') d.set(label.restarting, null); else if (label[st.phase]) d.set(label[st.phase], st.phase === 'downloading' ? st.pct : null);
  }
  throw new Error(T('השרת לא חזר. בדוק במחשב השרת: witbox status', 'The server did not come back. On the server machine check: witbox status'));
}

const ERR = () => ({ 'checksum mismatch': T('הקובץ שירד פגום. אפשר לנסות שוב.', 'The downloaded file is corrupted. Try again.'), 'wrong signature': T('הקובץ לא חתום במפתח של האפליקציה הזאת.', 'The file is not signed with this app\'s key.'), cancelled: T('העדכון בוטל.', 'The update was cancelled.'), confirmation: T('השאר את WitBox פתוח ולחץ שוב על "עדכון".', 'Keep WitBox open and tap "Update" again.'), 'transfer failed': T('ההעברה לשעון נכשלה. קרב את השעון לטלפון ונסה שוב.', 'Sending to the watch failed. Bring the watch close to the phone and try again.'), unreachable: T('השעון לא בהישג יד.', 'The watch is out of reach.'), busy: T('עדכון כבר רץ.', 'An update is already running.') });
// Asks the native app to replace itself (or the watch app) with the file this server serves; progress comes back as events.
function nativeUpdate(cmd, file, evProgress, evError, title, phases) {
  return new Promise(async (res, rej) => {
    const a = S.update.apps[file]; const d = progress(title); d.set(phases.download, 0);
    const offs = []; const done = (f, x) => { offs.forEach((o) => o()); clearTimeout(timer); f(x); };
    let timer = setTimeout(() => done(rej, new Error(T('אין תגובה מהאפליקציה', 'The app did not answer'))), 10 * 60000);
    const say = (e) => { const t = phases[e.phase]; return typeof t === 'function' ? t(e) : t || e.phase; };
    // the watch has no Wi-Fi and asks before it uses its own mobile data; no answer in forty seconds and it takes Bluetooth
    const answer = (use, always) => { native.call('watchUpdateAnswer', { use, always: !!always }); if (always) post('/watch/settings', { cell: 'always' }).catch(() => {}); d.set(say({ phase: use === 'cell' ? 'net' : 'bluetooth' }), null); };
    offs.push(native.on(evProgress, (e) => {
      if (e.phase === 'ask') return d.ask(say(e), [[T('בלוטות׳ (איטי)', 'Bluetooth (slow)'), '', () => answer('bt')], [T('תמיד סלולרי', 'Always mobile data'), '', () => answer('cell', true)], [T('סלולרי', 'Mobile data'), 'primary', () => answer('cell')]]);
      d.set(say(e), ['download', 'send', 'fetch'].includes(e.phase) ? e.pct : null); if (e.phase === 'done') { d.end(phases.done); done(res); }
    }));
    offs.push(native.on(evError, (e) => done(rej, new Error(phases[e.message] || ERR()[e.message] || e.message || 'error'))));
    // the desktop app replaces its built-in connection (witbox-net) in the same update, when this server has one for its platform
    const nf = cmd === 'updateApp' ? { 'witbox-linux-x86_64': 'witbox-net-linux-x86_64', 'WitBox-windows-x64.exe': 'witbox-net-windows-x64.exe' }[file] : null, n = nf && S.update.apps[nf];
    const r = await native.call(cmd, { url: location.origin + '/downloads/' + file, sha256: a.sha256, size: a.size, version: S.update.current, ...(n ? { net: { url: location.origin + '/downloads/' + nf, sha256: n.sha256, size: n.size } } : {}) });
    if (r.error === 'unsupported') { d.close(); done(res); return manual(file); }
    if (r.error === 'permission') { d.end(T('צריך לאשר ל-WitBox להתקין עדכונים (המסך שנפתח), ואז ללחוץ שוב על "עדכון".', 'Allow WitBox to install updates (the screen that opened), then tap "Update" again.')); return done(res); }
    if (r.error) return done(rej, new Error(ERR()[r.error] || (r.error === 'readonly' ? T('אין הרשאת כתיבה למקום שבו האפליקציה מותקנת.', 'The app cannot write to the folder it is installed in.') : r.error)));
  });
}
// An app from before self-update existed: this once, the file is downloaded the old way.
function manual(file) {
  toast(T('האפליקציה הזאת עדיין לא יודעת להתעדכן לבד. מוריד את הקובץ — התקן אותו פעם אחת, ומכאן העדכונים בלחיצה.', 'This app cannot update itself yet. Downloading the file — install it once, and from then on updates are one tap.'), 9000);
  h('a', { href: '/downloads/' + file, download: file }).click();
}
const updateApp = () => nativeUpdate('updateApp', appFile(), 'updateProgress', 'updateError', T('מעדכן את האפליקציה לגרסה ', 'Updating the app to ') + S.update.current,
  { download: T('מוריד מהשרת שלך…', 'Downloading from your server…'), verify: T('בודק את הקובץ…', 'Checking the file…'), install: native.platform === 'android' ? T('מתקין… האפליקציה תיסגר; פתח אותה שוב מההתראה. אם המערכת שואלת, אשר.', 'Installing… the app will close; reopen it from the notification. Confirm if the system asks.') : T('מתקין…', 'Installing…'), restart: T('מפעיל מחדש…', 'Restarting…'), done: T('עודכן', 'Updated') });
const updateWatch = () => nativeUpdate('updateWatch', 'WitBox-wear.apk', 'watchUpdateProgress', 'watchUpdateError', T('מעדכן את אפליקציית השעון', 'Updating the watch app'),
  { net: T('השעון מחפש רשת מהירה…', 'The watch is looking for a fast network…'),
    fetch: (e) => (e.via === 'cell' ? T('השעון מוריד ברשת הסלולרית', 'The watch is downloading over mobile data') : T('השעון מוריד ב-Wi-Fi', 'The watch is downloading over Wi-Fi')) + (e.from === 'server' ? T(' מהשרת שלך…', ' from your server…') : T(' מ-GitHub…', ' from GitHub…')),
    ask: (e) => { const mb = Math.max(1, Math.round((e.size || 0) / 1048576)); return T(`לשעון אין Wi-Fi. להוריד ${mb}MB ברשת הסלולרית של השעון?`, `The watch has no Wi-Fi. Download ${mb} MB over the watch's mobile data?`); },
    bluetooth: T('אין לשעון רשת מהירה. מעביר בבלוטות׳…', 'The watch has no fast network. Sending over Bluetooth…'),
    download: T('מוריד מהשרת שלך…', 'Downloading from your server…'), send: T('שולח לשעון בבלוטות׳…', 'Sending to the watch over Bluetooth…'), install: T('מתקין בשעון… אם השעון שואל, אשר בו.', 'Installing on the watch… confirm on the watch if it asks.'), confirm: T('פתח את WitBox בשעון ואשר את העדכון.', 'Open WitBox on the watch and approve the update.'), done: T('השעון עודכן', 'The watch was updated'), 'no watch': T('השעון לא מחובר לטלפון.', 'The watch is not connected to the phone.'), timeout: T('השעון לא ענה.', 'The watch did not answer.'), unsupported: T('השעון הזה לא מאפשר התקנה מתוך האפליקציה; את אפליקציית השעון עדכן דרך adb.', 'This watch does not allow installing from inside the app; update the watch app through adb.') })
  .then(() => native.call('getWatchInfo').then((w) => { if (!w.error) { U.watch = w; reportWatch(); } }));

export async function checkNow() { try { S.update = await post('/update', { action: 'check' }); } catch (e) { toast(String(e.message || e)); } changed(); return S.update; }
