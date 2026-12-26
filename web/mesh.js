// WitMesh in the app: Settings → WitMesh (the agents linked to this server, requests that wait, a lost device, the
// memory the server and the agents hold in common and its conflicts) and the settings sheet of a bot that stands for
// a WitMesh agent. The server only passes a change on (server/meshlink.mjs): the device applies it, and a change of
// permissions is confirmed on the device itself, in WitMesh's own window.
import { S, T, h, ibtn, api, post, del, toast, modal, confirmDlg, promptDlg, fmtTime, avatar, setSwitch } from './ui.js';

let data = null, box = null;
const load = async () => { data = await api('/mesh'); return data; };
window.addEventListener('cb-mesh', () => { if (box?.isConnected) load().then(draw).catch(() => {}); });
const OSN = { windows: 'Windows', linux: 'Linux', android: 'Android', macos: 'macOS' };
const pill = (cls, text) => h('span', { class: 'pill ' + cls }, text);
const seg = (opts, val, onchange) => { const w = h('div', { class: 'seg' }); const d = (v) => w.replaceChildren(...opts.map(([k, l]) => h('button', { type: 'button', class: v === k ? 'on' : '', 'aria-pressed': String(v === k), onclick: () => { d(k); onchange(k); } }, l))); d(val); return w; };
const sw = (on, onchange, label) => { const b = h('button', { type: 'button', class: 'sw', role: 'switch', 'aria-label': label || null, onclick: () => { setSwitch(b, !b.classList.contains('on')); onchange(b.classList.contains('on')); } }); return setSwitch(b, on); };
const field = (label, el, hint) => [h('label', { class: 'f' }, label), el, hint ? h('div', { class: 'tiny', style: { marginTop: '4px' } }, hint) : null];
const act = async (fn, okText) => { try { const r = await fn(); if (okText) toast(okText); await load(); draw(); return r; } catch (e) { toast(e.message); return null; } };

function deviceCard(d) {
  const sub = [OSN[d.os] || d.os, d.version ? 'WitMesh ' + d.version : '', d.how === 'local' ? T('על מחשב השרת', 'on the server machine') : (d.addrs || [])[0] || '', d.lastSeen ? T('נראה לאחרונה ', 'last seen ') + fmtTime(d.lastSeen) : ''].filter(Boolean).join(' · ');
  const btns = [];
  if (d.pending) btns.push(h('button', { class: 'btn sm primary', onclick: () => act(() => post(`/mesh/devices/${encodeURIComponent(d.id)}/approve`), T('המכשיר חובר', 'The device is linked')) }, T('אישור', 'Approve')),
    h('button', { class: 'btn sm', onclick: () => act(() => post(`/mesh/devices/${encodeURIComponent(d.id)}/deny`)) }, T('דחייה', 'Decline')));
  if (d.state === 'linked') {
    const bot = S.bots.find((b) => b.id === d.botId);
    if (bot) btns.push(h('button', { class: 'btn sm', onclick: () => { location.hash = '#/bot/' + bot.id; } }, T('שיחה', 'Chat')), h('button', { class: 'btn sm', onclick: () => meshBotSettings(bot) }, T('הגדרות', 'Settings')));
    btns.push(h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmDlg(T(`לנתק את ${d.name}? המפתח שלו יפסיק לעבוד, הכתובת שלו ב‑Tailscale תיחסם בכל השרת, ושאר המכשירים יקבלו הודעה. משתמשים בזה כשמכשיר אבד.`, `Cut off ${d.name}? Its key stops working, its Tailscale address is refused by the whole server, and the other devices are told. Use this when a device is lost.`), T('ניתוק', 'Cut off'), true)) act(() => post(`/mesh/devices/${encodeURIComponent(d.id)}/revoke`), T('המכשיר נותק', 'The device was cut off')); } }, T('ניתוק מכשיר', 'Cut off')));
  }
  if (d.state === 'revoked') btns.push(h('button', { class: 'btn sm', onclick: async () => { if (await confirmDlg(T(`לאפשר ל‑${d.name} לבקש להתחבר שוב? הוא לא מתחבר מזה: צריך לבקש מהמכשיר ולאשר כאן מחדש.`, `Let ${d.name} ask to connect again? This does not link it: it has to ask from the device and be approved here anew.`), T('לאפשר שוב', 'Allow again'))) act(() => post(`/mesh/devices/${encodeURIComponent(d.id)}/unrevoke`)); } }, T('לאפשר שוב', 'Allow again')));
  if (d.state === 'left' && !d.pending) btns.push(ibtn('trash', T('הסר מהרשימה', 'Remove from the list'), () => act(() => post(`/mesh/devices/${encodeURIComponent(d.id)}/forget`))));
  const st = d.pending ? pill('warn', T('מחכה לאישור', 'Waiting for approval')) : d.state === 'linked' ? (d.approving ? pill('warn', T('מחכה לאישור במכשיר', 'Waiting for approval on the device')) : d.online ? pill('ok', T('מחובר', 'Online')) : pill('', T('לא מחובר כרגע', 'Offline now'))) : d.state === 'revoked' ? pill('bad', T('נותק', 'Cut off')) : pill('', T('לא מקושר', 'Not linked'));
  return h('div', { class: 'card' }, h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('b', { dir: 'auto' }, d.name), h('div', { class: 'tiny', dir: 'auto' }, sub)), st), btns.length ? h('div', { class: 'row wrap', style: { marginTop: '10px', gap: '8px' } }, btns) : null);
}
function conflictCard(c) {
  const side = (title, x) => h('div', { style: { margin: '8px 0' } }, h('div', { class: 'tiny' }, title + (x.at ? ' · ' + fmtTime(x.at) : '')), h('div', { dir: 'auto' }, x.text || h('span', { class: 'muted' }, T('(המכשיר לא שיתף את התשובה: היא מסומנת שם כרגישה)', '(the device did not share its answer: it is marked sensitive there)'))));
  const settle = (choice, text) => act(() => post('/mesh/conflicts/' + encodeURIComponent(c.id), { choice, text }), T('נשמר, והמכשירים יקבלו את ההחלטה', 'Saved; the devices will be told'));
  return h('div', { class: 'card' }, h('b', { dir: 'ltr' }, c.key), side(T('בשרת', 'On the server'), c.mine), side(c.peerName, c.theirs),
    h('div', { class: 'row wrap', style: { gap: '8px', marginTop: '8px' } }, h('button', { class: 'btn sm', onclick: () => settle('mine') }, T('של השרת', "The server's")), c.theirs.text ? h('button', { class: 'btn sm', onclick: () => settle('theirs') }, T('של המכשיר', "The device's")) : null,
      h('button', { class: 'btn sm', onclick: async () => { const t = await promptDlg(T('התשובה הנכונה', 'The right answer'), c.mine.text); if (t) settle('text', t); } }, T('לכתוב אחרת', 'Write another'))));
}
function draw() {
  if (!box || !data) return;
  const D = data.devices, waiting = D.filter((d) => d.pending), linked = D.filter((d) => d.state === 'linked' && !d.pending), cut = D.filter((d) => d.state === 'revoked'), rest = D.filter((d) => d.state !== 'linked' && d.state !== 'revoked' && !d.pending);
  const q = h('input', { class: 'in', dir: 'auto', placeholder: T('על מה לשאול את המכשירים', 'What to ask the devices about') });
  const check = async () => { const r = await act(() => post('/mesh/memory/check', { q: q.value.trim() })); if (r) toast(T(`נשאלו ${r.asked} מכשירים · ${r.adopted} פריטים חדשים · ${r.conflicts} סתירות`, `${r.asked} device(s) asked · ${r.adopted} new item(s) · ${r.conflicts} conflict(s)`) + (r.offline.length ? ' · ' + T('לא מחוברים: ', 'offline: ') + r.offline.join(', ') : '')); };
  box.replaceChildren(h('h2', {}, 'WitMesh'),
    h('p', { class: 'muted small' }, T('WitMesh הוא סוכן שמותקן על המכשיר עצמו. סוכן שמחובר לכאן מופיע כבוט נוסף: הודעה אליו היא עבודה בשביל הסוכן שעל המכשיר. כל סוכן שומר זיכרון משלו וממשיך לעבוד גם כשהשרת כבוי. מכשיר מבקש להתחבר מתוך WitMesh, אחרי שאישרת שם.', 'WitMesh is an agent installed on the device itself. An agent linked here appears as one more bot: a message to it is work for the agent on the device. Each agent keeps its own memory and goes on working when the server is off. A device asks to connect from inside WitMesh, after you said yes there.')),
    // WitMesh itself: a direct download from the releases of its own repository (server/meshdl.mjs). When the server
    // has not looked the latest release up, the button opens the releases page.
    h('h4', { class: 'sgt' }, T('הורדת WitMesh', 'Download WitMesh')),
    h('div', { class: 'sgroup' }, [['windows', 'Windows', T('אשף התקנה למחשב', 'A setup wizard for a computer'), false], ['android', 'Android', T('קובץ התקנה (APK) לטלפון או לטאבלט. גרסת בטא.', 'An install file (APK) for a phone or a tablet. A beta version.'), true]].map(([k, name, sub, beta]) => { const f = data.download?.[k], page = data.download?.page;
      return h('div', { class: 'srow' }, h('div', { class: 'grow' }, h('div', {}, 'WitMesh · ' + name + (f?.version ? ' ' + f.version : ''), beta ? h('span', { class: 'pill', style: { marginInlineStart: '8px' } }, T('בטא', 'Beta')) : null), h('div', { class: 'tiny' }, sub), f?.sha256 ? h('div', { class: 'tiny', dir: 'ltr', style: { wordBreak: 'break-all', opacity: 0.7 } }, 'SHA-256 ' + f.sha256) : null),
        f ? h('a', { class: 'btn sm primary', href: f.url, download: f.name, rel: 'noopener' }, T('הורדה', 'Download')) : page ? h('a', { class: 'btn sm', href: page, target: '_blank', rel: 'noopener noreferrer' }, T('לדף ההורדות', 'Downloads page')) : null); })),
    h('p', { class: 'tiny' }, T('הורדה ישירה בלבד, מדף הגרסאות של WitMesh ב‑GitHub. אחרי ההתקנה מחברים את המכשיר מתוך WitMesh (הגדרות › WitBox), ומאשרים אותו כאן.', 'Direct download only, from WitMesh\'s releases page on GitHub. After installing, link the device from inside WitMesh (Settings › WitBox) and approve it here.')),
    waiting.length ? [h('h4', { class: 'sgt' }, T('מבקשים להתחבר', 'Asking to connect')), h('p', { class: 'tiny' }, T('מאשרים רק מכשיר שביקשת ממנו בעצמך להתחבר לפני רגע.', 'Approve only a device you yourself just asked to connect.')), ...waiting.map(deviceCard)] : null,
    h('h4', { class: 'sgt' }, T('מכשירים מחוברים', 'Linked devices')), linked.length ? linked.map(deviceCard) : h('div', { class: 'card muted small' }, T('אין עדיין מכשיר מחובר.', 'No device is linked yet.')),
    cut.length ? [h('h4', { class: 'sgt' }, T('מכשירים שנותקו', 'Cut-off devices')), ...cut.map(deviceCard)] : null,
    rest.length ? [h('h4', { class: 'sgt' }, T('מכשירים שהתנתקו', 'Devices that left')), ...rest.map(deviceCard)] : null,
    data.conflicts.length ? [h('h4', { class: 'sgt' }, T('סתירות בזיכרון', 'Memory conflicts')), h('p', { class: 'tiny' }, T('לשרת ולמכשיר יש תשובות שונות לאותו דבר. שום דבר לא נדרס: בוחרים, וכולם מתעדכנים.', 'The server and a device hold different answers for the same thing. Nothing is overwritten: you choose, and everyone is updated.')), ...data.conflicts.map(conflictCard)] : null,
    h('h4', { class: 'sgt' }, T('זיכרון משותף', 'Shared memory')),
    h('p', { class: 'tiny' }, T('הזיכרון לא מסתנכרן: השרת שואל מכשיר רק כשמבקשים, והמכשירים שואלים את השרת כשהם צריכים. פריט רגיש עובר למכשיר רק אחרי אישור שלך באותו מכשיר.', 'Memory is not synchronised: the server asks a device only when told to, and the devices ask the server when they need to. A sensitive item moves to a device only after you approve on that device.')),
    h('div', { class: 'row', style: { gap: '8px', marginBottom: '10px' } }, h('div', { class: 'grow' }, q), h('button', { class: 'btn sm', disabled: linked.length ? null : true, onclick: check }, T('לשאול את המכשירים', 'Ask the devices'))),
    data.items.length ? h('div', { class: 'sgroup' }, data.items.map((i) => h('div', { class: 'srow' }, h('div', { class: 'grow' }, h('div', { dir: 'auto' }, h('b', { dir: 'ltr' }, i.key), ' · ', i.sensitive ? h('span', { class: 'muted' }, T('(רגיש)', '(sensitive)')) : i.text), h('div', { class: 'tiny' }, i.deviceName + ' · ' + fmtTime(i.at))), ibtn('trash', T('מחק מהשרת', 'Delete from the server'), () => act(() => post('/mesh/items/forget', { key: i.key })))))) : h('div', { class: 'card muted small' }, T('השרת עוד לא מחזיק פריטים משותפים.', 'The server holds no shared items yet.')));
}
/** Settings → WitMesh. */
export function meshSettings(content) {
  box = content; content.replaceChildren(h('h2', {}, 'WitMesh'), h('p', { class: 'muted small' }, T('טוען…', 'Loading…')));
  load().then(draw).catch((e) => content.replaceChildren(h('h2', {}, 'WitMesh'), h('p', { class: 'muted small' }, e.message)));
}

// ---- a change of permissions -------------------------------------------------------------------------------------------
// It is confirmed on the device itself, in WitMesh's own window, by the device's own rule (the computer's password or
// fingerprint; with several devices the authenticator code and a second device). Nothing of that is typed here, with
// one exception: when the agent uses an authenticator, its code may be typed here and is passed along.
function askCode(name) {
  return new Promise((res) => {
    const inp = h('input', { class: 'in', inputmode: 'numeric', autocomplete: 'one-time-code', dir: 'ltr', maxlength: 9, placeholder: '000000' });
    const done = (skip) => { const v = skip ? '' : inp.value.replace(/\s/g, ''); inp.value = ''; res({ code: v }); close(); };
    inp.onkeydown = (e) => { if (e.key === 'Enter') done(false); };
    const close = modal(h('div', { class: 'sheet', style: { width: 'min(440px,100%)' } }, h('div', { class: 'body' },
      h('p', { style: { margin: '4px 0 8px', fontSize: '16px', fontWeight: 600 } }, T('שינוי הרשאות ב‑', 'Changing permissions on ') + name),
      h('p', { class: 'small muted', style: { margin: '0 0 10px' } }, T('אפשר להקליד כאן את הקוד מאפליקציית האימות של WitMesh. את השינוי עצמו מאשרים במכשיר, ומכשיר נוסף שלך יתבקש לאשר, כמו בשינוי שנעשה במכשיר עצמו.', 'You may type the code from WitMesh\'s authenticator app here. The change itself is confirmed on the device, and another device of yours is asked to approve, as for a change made on the device itself.')), inp),
      h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => { res(null); close(); } }, T('ביטול', 'Cancel')), h('button', { class: 'btn', onclick: () => done(true) }, T('בלי קוד', 'Without a code')), h('button', { class: 'btn primary', onclick: () => done(false) }, T('המשך', 'Continue')))), { onclose: () => res(null) });
    setTimeout(() => inp.focus(), 30);
  });
}

/** The settings sheet of a bot that stands for a WitMesh agent. */
export async function meshBotSettings(bot) {
  const body = h('div', { class: 'body' }, h('p', { class: 'muted small' }, T('טוען…', 'Loading…')));
  const sheet = h('div', { class: 'sheet' }, h('header', { class: 'head' }, avatar(bot, 'sm'), h('div', { class: 'ttl' }, h('b', {}, bot.name), h('small', {}, T('סוכן WitMesh', 'WitMesh agent'))), ibtn('x', T('סגור', 'Close'), () => close())), body);
  const close = modal(sheet);
  let d = null, busy = false;
  const render = () => {
    if (!d) return body.replaceChildren(h('p', { class: 'muted' }, T('המכשיר הזה כבר לא ברשימה של WitMesh. אפשר למחוק את הבוט.', 'This device is no longer on the WitMesh list. The bot can be deleted.')), delBtn());
    const s = d.settings, live = d.state === 'linked';
    if (!s || !live) return body.replaceChildren(h('p', { class: 'muted' }, live ? T('המכשיר עוד לא שלח את ההגדרות שלו. הן יופיעו כשהוא יתחבר.', 'The device has not sent its settings yet. They appear once it is online.') : d.state === 'revoked' ? T('המכשיר הזה נותק.', 'This device was cut off.') : T('המכשיר הזה לא מחובר לשרת.', 'This device is not linked to the server.')), delBtn());
    const p = JSON.parse(JSON.stringify({ permissions: s.permissions, inbound: s.inbound, role: s.device.role, kind: s.device.kind })), was = JSON.stringify(p), lines = (v) => v.split('\n').map((x) => x.trim()).filter(Boolean);
    const send = async (patch, auth) => { try { const r = await post(`/mesh/devices/${encodeURIComponent(d.id)}/settings`, { patch, ...(auth ? { auth } : {}) }); d.settings = r.settings; toast(T('נשמר במכשיר', 'Saved on the device')); render(); return true; } catch (e) { toast(e.message, 5000); return false; } };
    const c = p.permissions.custom, customBox = h('div');
    const ASK = [['delete', T('מחיקה', 'Deleting')], ['send', T('שליחה החוצה', 'Sending out')], ['pay', T('תשלום', 'Paying')], ['install', T('התקנה', 'Installing')], ['system', T('הגדרות מערכת', 'System settings')]];
    const lv = [['user', T('משתמש', 'User')], ...(s.levels.admin || c.osLevel === 'admin' ? [['admin', T('מנהל', 'Administrator')]] : []), ...(s.levels.root || c.osLevel === 'root' ? [['root', 'root']] : [])];
    const drawCustom = () => customBox.replaceChildren(...(p.permissions.mode !== 'custom' ? [] : [
      ...field(T('רמה במערכת ההפעלה', 'Level in the operating system'), seg(lv, c.osLevel, (v) => { c.osLevel = v; }), lv.length < 3 ? T('מוצגות רק הרמות שיש למשתמש של המחשב הזה.', 'Only the levels this computer\'s user has are shown.') : null),
      h('label', { class: 'f' }, T('לשאול אותי לפני', 'Ask me before')), h('div', { class: 'sgroup' }, ASK.map(([k, l]) => h('div', { class: 'srow' }, h('div', { class: 'grow' }, l), sw(c.ask[k] !== false, (v) => { c.ask[k] = v; }, l)))),
      ...field(T('כלים מותרים', 'Allowed tools'), h('textarea', { class: 'in', dir: 'ltr', rows: 3, value: c.tools.join('\n'), onchange: (e) => { c.tools = lines(e.target.value); } }), T('אחד בשורה. ריק: כל הכלים.', 'One per line. Empty: every tool.') + ((s.tools || []).length ? ' ' + T('הכלים של הסוכן: ', 'The agent\'s tools: ') + s.tools.map((t) => t.name).join(', ') : '')),
      ...field(T('תוכנות מותרות', 'Allowed programs'), h('textarea', { class: 'in', dir: 'ltr', rows: 3, value: c.apps.join('\n'), onchange: (e) => { c.apps = lines(e.target.value); } }), T('אחת בשורה. ריק: כל התוכנות.', 'One per line. Empty: every program.')),
      ...field(T('תיקיות מותרות', 'Allowed folders'), h('textarea', { class: 'in', dir: 'ltr', rows: 3, value: c.folders.join('\n'), onchange: (e) => { c.folders = lines(e.target.value); } }), T('אחת בשורה. ריק: כל התיקיות.', 'One per line. Empty: every folder.'))]));
    drawCustom();
    const ROLE = { personal: T('עוזר אישי', 'Personal assistant'), work: T('עבודה', 'Work'), developer: T('פיתוח', 'Development'), home: T('בית ומדיה', 'Home and media'), server: T('שרת', 'Server') };
    const roles = [...new Set([...Object.keys(ROLE), p.role])];
    const models = s.models.accounts.flatMap((a) => a.models.map((m) => [a.id + ':' + m, (a.name || a.id) + ' · ' + m]));
    if (s.models.current && !models.some(([k]) => k === s.models.current)) models.unshift([s.models.current, s.models.current]);
    const savePerms = async () => {
      if (busy) return; if (JSON.stringify(p) === was) return toast(T('אין שינוי', 'Nothing changed'));
      const o = JSON.parse(was), patch = {};
      if (JSON.stringify(p.permissions) !== JSON.stringify(o.permissions)) patch.permissions = p.permissions.mode === 'custom' ? p.permissions : { mode: p.permissions.mode };
      if (JSON.stringify(p.inbound) !== JSON.stringify(o.inbound)) patch.inbound = p.inbound;
      if (p.role !== o.role || p.kind !== o.kind) patch.device = { ...(p.role !== o.role ? { role: p.role } : {}), ...(p.kind !== o.kind ? { kind: p.kind } : {}) };
      let auth = null; if (s.manyDevices && s.totp) { const a = await askCode(d.name); if (!a) return; if (a.code) auth = a; }
      busy = true; note.replaceChildren(pill('warn', T('ממתין לאישור במכשיר', 'Waiting for approval on the device')), h('div', { class: 'small', style: { marginTop: '6px' } }, T(`עכשיו מאשרים את השינוי בחלון של WitMesh ב‑${d.name}. הבקשה מחכה שם עד עשר דקות.`, `Now confirm the change in the WitMesh window on ${d.name}. The request waits there for up to ten minutes.`)));
      const ok = await send(patch, auth); busy = false; if (!ok) render();
    };
    const note = h('div', { style: { marginTop: '12px' } });
    body.replaceChildren(
      h('div', { class: 'row wrap', style: { gap: '8px', marginBottom: '6px' } }, d.online ? pill('ok', T('מחובר', 'Online')) : pill('', T('לא מחובר כרגע', 'Offline now')), h('span', { class: 'tiny' }, [OSN[d.os] || d.os, s.version ? 'WitMesh ' + s.version : ''].filter(Boolean).join(' · '))),
      d.online ? null : h('p', { class: 'small muted' }, T('המכשיר לא מחובר כרגע, ולכן אי אפשר לשנות את ההגדרות שלו מכאן. הסוכן ממשיך לעבוד לבד.', 'The device is offline now, so its settings cannot be changed from here. The agent goes on working by itself.')),
      s.managed ? h('p', { class: 'small muted' }, T('המחשב הזה שייך לארגון. ייתכן שחלק מההגדרות נעולות שם.', 'This computer belongs to an organisation. Some settings may be locked there.')) : null,
      ...field(T('שם המכשיר', 'Device name'), h('input', { class: 'in', dir: 'auto', value: s.device.name, onchange: (e) => { const v = e.target.value.trim(); if (v && v !== s.device.name) send({ device: { name: v } }); } })),
      ...field(T('שפת הממשק במכשיר', 'Interface language on the device'), seg([['he', 'עברית'], ['en', 'English']], s.lang, (v) => send({ lang: v }))),
      ...field(T('מודל', 'Model'), seg([['auto', T('אוטומטי', 'Automatic')], ['manual', T('ידני', 'Manual')]], s.models.mode, (v) => send({ models: { mode: v } }))),
      s.models.mode === 'manual' && models.length ? h('select', { class: 'in', style: { marginTop: '8px' }, onchange: (e) => send({ models: { current: e.target.value } }) }, models.map(([k, l]) => h('option', { value: k, selected: k === s.models.current ? '' : null }, l))) : null,
      !models.length ? h('div', { class: 'tiny', style: { marginTop: '4px' } }, T('עוד לא חובר במכשיר חשבון של ספק מודלים. מחברים אותו במכשיר עצמו.', 'No model provider account is connected on the device yet. It is connected on the device itself.')) : null,
      h('h3', { style: { marginTop: '22px' } }, T('הרשאות', 'Permissions')),
      h('p', { class: 'tiny' }, T('שינוי כאן נשלח למכשיר ומחכה שם לאישור שלך, באותו אימות ש‑WitMesh דורש כשמשנים במכשיר עצמו (סיסמת המחשב או טביעת אצבע; עם כמה מכשירים: קוד מאפליקציית האימות ואישור ממכשיר נוסף). סיסמת המחשב לא מוקלדת כאן ולא עוברת דרך השרת.', 'A change here is sent to the device and waits there for your approval, with the same proof WitMesh asks for when the change is made on the device (the computer\'s password or fingerprint; with several devices: the authenticator code and a second device). The computer\'s password is not typed here and does not pass through the server.')),
      ...field(T('מצב הרשאות', 'Permission mode'), seg([['basic', T('בסיסי', 'Basic')], ['full', T('מלא', 'Full')], ['custom', T('מותאם', 'Custom')]], p.permissions.mode, (v) => { p.permissions.mode = v; drawCustom(); }), T('בסיסי: הסוכן שואל לפני פעולות רגישות. מלא: פועל בלי לשאול. מותאם: בוחרים מה מותר ועל מה לשאול.', 'Basic: the agent asks before sensitive actions. Full: it acts without asking. Custom: you choose what is allowed and what to ask about.')),
      customBox,
      ...field(T('משימות מהשרת וממכשירים אחרים', 'Work from the server and from other devices'), seg([['ask', T('לשאול אותי', 'Ask me')], ['allow', T('לאשר תמיד', 'Always allow')], ['deny', T('לא לקבל', 'Refuse')]], p.inbound.tasks, (v) => { p.inbound.tasks = v; })),
      h('div', { class: 'srow', style: { marginTop: '10px' } }, h('div', { class: 'grow' }, T('לענות לשאלות זיכרון מהשרת וממכשירים אחרים', 'Answer memory questions from the server and other devices')), sw(p.inbound.memory, (v) => { p.inbound.memory = v; })),
      ...field(T('תפקיד הסוכן', 'The agent\'s role'), h('select', { class: 'in', onchange: (e) => { p.role = e.target.value; } }, roles.map((r) => h('option', { value: r, selected: r === p.role ? '' : null }, ROLE[r] || r))), T('התפקיד קובע אילו נושאים מהזיכרון מגיעים לסוכן בלי לשאול.', 'The role decides which memory topics reach the agent without asking.')),
      ...field(T('סוג המכשיר', 'Kind of device'), seg([['desktop', T('מחשב עבודה', 'Desktop')], ['server', T('שרת (רק מקבל עבודה)', 'Server (only receives work)')]], p.kind, (v) => { p.kind = v; })),
      h('div', { class: 'row', style: { marginTop: '14px' } }, h('span', { class: 'grow' }), h('button', { class: 'btn primary', disabled: d.online ? null : true, onclick: savePerms }, T('שליחה לאישור במכשיר', 'Send for approval on the device'))),
      note,
      h('h3', { style: { marginTop: '22px' } }, T('ניהול', 'Manage')),
      h('div', { class: 'row wrap', style: { gap: '8px' } }, h('button', { class: 'btn danger', onclick: async () => { if (await confirmDlg(T(`לנתק את ${d.name}? משתמשים בזה כשמכשיר אבד: המפתח שלו יפסיק לעבוד והכתובת שלו תיחסם בכל השרת.`, `Cut off ${d.name}? Use this when a device is lost: its key stops working and its address is refused by the whole server.`), T('ניתוק', 'Cut off'), true)) { try { await post(`/mesh/devices/${encodeURIComponent(d.id)}/revoke`); toast(T('המכשיר נותק', 'The device was cut off')); close(); } catch (e) { toast(e.message); } } } }, T('ניתוק מכשיר שאבד', 'Cut off a lost device')), delBtn()));
    if (d.approving && !busy) note.replaceChildren(pill('warn', T('שינוי מחכה לאישור במכשיר', 'A change waits for approval on the device')));
  };
  const delBtn = () => h('button', { class: 'btn', style: { marginTop: '4px' }, onclick: async () => { if (await confirmDlg(T('למחוק את הבוט ואת השיחה איתו? אם המכשיר מחובר, הקישור שלו לשרת יבוטל. הסוכן שעל המכשיר והזיכרון שלו לא נמחקים.', 'Delete this bot and its conversation? If the device is linked, its link to the server ends. The agent on the device and its memory are not deleted.'), T('מחיקה', 'Delete'), true)) { try { await del('/bots/' + bot.id); close(); location.hash = '#/'; } catch (e) { toast(e.message); } } } }, T('מחיקת הבוט', 'Delete the bot'));
  try { d = (await api('/mesh')).devices.find((x) => x.id === bot.mesh?.deviceId) || null; } catch (e) { body.replaceChildren(h('p', { class: 'muted' }, e.message)); return; }
  render();
}
