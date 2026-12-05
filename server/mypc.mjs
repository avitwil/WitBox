// "My computer": the owner's own desktop inside the bots' computer, opened from the WitBox apps (docs/GUIDE.he.md).
// This file decides WHAT should be (state.myPc, persisted); the backend (pc.mjs → vm.mjs / vmc.mjs `owner`) makes it so.
//   · Enabled once in Settings → My computer: a Linux user of its own (VM) or a container of its own (containers), with a
//     random password the server keeps sealed (vault.seal) — the owner never types it.
//   · Opened on demand at the size of the device's screen; shown through the existing desktop path (/ws/vnc/mypc) or,
//     in smooth mode, as an H.264 stream (stream.mjs). The owner's identity guards both like every other route.
//   · Leaving: "close" (logged out now, memory freed) or "sleep" (closed after N minutes). The countdown lives here, in
//     state.json, so it survives a restart of the server; an app that vanished without choosing counts as sleep.
//   · sudo: a switch that changes only while the desktop is closed and applies at the next open.
//   · A folder shared with the bots: a global switch and one per bot, applied at once (backend `share`); a bot learns
//     about it only while it is open to it (promptLine — one line, nothing when closed).
//   · Smooth mode (gpu.mjs): the server's graphics card shared with the machine, only for the owner's desktop, and the
//     H.264 stream. Bots' desktops never change.
// Upgrading from 1.20: there is no state.myPc, and nothing here does anything until the owner enables it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA, state, save, emit, getBot } from './store.mjs';
import * as pc from './pc.mjs';
import * as vault from './vault.mjs';
import * as devices from './devices.mjs';
import * as gpu from './gpu.mjs';

const T = (he, en) => (state.settings.language === 'en' ? en : he);
const C = pc.BACKEND === 'containers';
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const now = () => Date.now();
export const VANISH_MS = Number(process.env.WITBOX_MYPC_VANISH_MS) || 60000; // the app went away without choosing: sleep after this
export const WARN_MS = 5 * 60000;                                             // the "closing in 5 minutes" notification
const TICK_MS = Number(process.env.WITBOX_MYPC_TICK_MS) || 15000;

export const M = () => (state.myPc?.enabled ? state.myPc : null);
const changed = () => { save(); emit('mypc', { mypc: pub() }); };

// One operation at a time (open, close, sudo, share, enable, disable…): they touch the same user and desktop.
let chain = Promise.resolve();
const locked = (fn) => { const p = chain.catch(() => {}).then(fn); chain = p.catch(() => {}); return p; };

// ---- what the app sees ---------------------------------------------------------------------------------------------
export function pub() {
  const m = state.myPc;
  if (!m?.enabled) return { enabled: false, backend: pc.BACKEND, keptFiles: !!m?.keptFiles };
  const d = pc.owner.info();
  return {
    enabled: true, backend: pc.BACKEND, user: m.user, sudo: !!m.sudo, sudoApplied: !!m.sudoApplied, sudoPending: !!m.sudo !== !!m.sudoApplied,
    sleepMin: m.sleepMin, leave: m.leave, install: m.install, session: { state: m.session.state, closeAt: m.session.closeAt, since: m.session.since, reason: m.session.reason || null },
    share: { created: !!m.share.created, name: m.share.name, on: !!m.share.on, bots: m.share.bots, needsRestart: m.share.needsRestart || {} },
    smooth: { on: !!m.smooth.on, card: m.smooth.card, applied: m.smooth.applied ?? null, failed: m.smooth.failed || null, pending: m.smooth.pending || null },
    gpus: m.gpus || null, desktop: { running: !!d.running, width: d.width, height: d.height }, viewers,
  };
}

// ---- enable / disable ------------------------------------------------------------------------------------------------
const newState = (kept) => ({
  enabled: true, user: pc.owner.user, pass: vault.seal(crypto.randomBytes(18).toString('base64url')), createdAt: now(), kept: !!kept,
  sudo: false, sudoApplied: false, sleepMin: 30, leave: 'sleep',
  install: { state: 'running', pct: 0, msg: '' }, session: { state: 'closed', closeAt: null, since: now(), warned: false },
  share: { created: false, name: null, on: false, bots: {} }, smooth: { on: false, card: null, applied: null }, gpus: null, size: null,
});
const pass = () => vault.open(M().pass);

export function enable() {
  return locked(async () => {
    if (M()) return pub();
    const kept = state.myPc?.keptFiles;
    state.myPc = newState(kept); changed();
    setup().catch((e) => { const m = M(); if (m) { m.install = { state: 'failed', pct: 0, msg: String(e.message || e).slice(0, 300) }; changed(); } });
    return pub();
  });
}
// The user (or container) and, on the VM, Ubuntu's desktop — in the background; the app shows the progress.
async function setup() {
  const st = await pc.vmStatus(); if (!st.ready) throw new Error(T('מחשב הבוטים לא פועל עכשיו', 'The bots\' computer is not running right now') + (st.problem ? ': ' + st.problem : ''));
  const r = await pc.owner.prepare({ pass: pass(), sudo: false });
  if (!r.ok) throw new Error(r.error || 'prepare failed');
  const m = M(); if (!m) return;
  const s = await pc.owner.installStart();
  if (!s.ok) throw new Error(s.error || 'install failed to start');
  const now0 = await pc.owner.installStatus().catch(() => null);
  m.install = now0?.state === 'done' ? now0 : { state: 'running', pct: 1, msg: '' }; changed();
  if (m.install.state === 'running') pollInstall();
}
// The machine (re)started — possibly reset to its snapshot, which takes the owner's user and desktop with it: they are
// put back (idempotent: a quick check when all is there), and the desktop is installed again when it is missing.
async function reprepare() {
  const m = M(); if (!m || C || m.install.state === 'running') return;
  const r = await pc.owner.prepare({ pass: pass() }); if (!r.ok) return console.error('my computer: the owner\'s user could not be checked:', r.error);
  const s = await pc.owner.installStatus().catch(() => null);
  if (s && s.state !== 'done') { const st = await pc.owner.installStart(); if (st.ok && M()) { M().install = { state: 'running', pct: 0, msg: '' }; changed(); pollInstall(); } }
}
let installT = null;
function pollInstall() {
  clearTimeout(installT);
  installT = setTimeout(async () => {
    const m = M(); if (!m || m.install.state !== 'running') return;
    try { const s = await pc.owner.installStatus(); if (M() && (s.state !== m.install.state || s.pct !== m.install.pct || s.msg !== m.install.msg)) { m.install = s.state === 'none' ? m.install : s; changed(); } } catch {}
    if (M()?.install.state === 'running') pollInstall();
    else if (M()?.install.state === 'done') devices.notify({ botId: '', botName: 'WitBox', title: T('המחשב שלי מוכן', 'My computer is ready'), body: T('אפשר לפתוח אותו מהרשימה הראשית.', 'Open it from the main list.'), url: '/#/mypc', priority: 'normal' });
  }, Number(process.env.WITBOX_MYPC_POLL_MS) || 5000);
  installT.unref?.();
}
/** Retry a failed installation. */
export const retryInstall = () => locked(async () => { const m = M(); if (!m) throw bad('not enabled'); m.install = { state: 'running', pct: 0, msg: '' }; changed(); setup().catch((e) => { if (M()) { M().install = { state: 'failed', pct: 0, msg: String(e.message || e).slice(0, 300) }; changed(); } }); return pub(); });

/** Turn the feature off. files: also delete the owner's files (the home folder / volume). */
export function disable({ files = false } = {}) {
  return locked(async () => {
    const m = M(); if (!m) return pub();
    stopStreams();
    if (m.share.created) await pc.owner.share({ name: m.share.name, openTo: new Set() }).catch(() => {});
    if (C) for (const b of state.bots) await pc.owner.shareGate?.(b, false).catch(() => {});
    await pc.owner.remove({ files });
    if (m.smooth.applied && !C) { gpu.setVmGpu(null); } // the card leaves the machine at its next start
    state.myPc = { enabled: false, keptFiles: !files };
    changed(); emit('bots'); // the bots' prompts lose the shared-folder line
    return pub();
  });
}

// ---- the desktop: open, size, leave ----------------------------------------------------------------------------------
// The size of the desktop from the device's screen: CSS pixels, scaled so the short side is at least 720 (a phone gets
// a usable desktop, shown smaller), never more than the device's real pixels or 3840x2400; even numbers (video).
export function fitSize({ w, h, dpr = 1 } = {}) {
  w = Math.round(Number(w)); h = Math.round(Number(h)); dpr = Math.max(1, Math.min(4, Number(dpr) || 1));
  if (!(w >= 200 && h >= 200 && w <= 10000 && h <= 10000)) return null;
  let f = Math.max(1, 720 / Math.min(w, h)); f = Math.min(f, dpr, 3840 / Math.max(w, h), 2400 / Math.min(w, h));
  f = Math.max(f, Math.min(1, 3840 / Math.max(w, h)));
  const ev = (x) => Math.max(480, Math.round(x / 8) * 8);
  return { w: Math.min(3840, ev(w * f)), h: Math.min(2400, ev(h * f)) };
}

export function open({ w, h, dpr } = {}) {
  return locked(async () => {
    const m = M(); if (!m) throw bad(T('המחשב שלי לא מופעל (הגדרות ← המחשב שלי)', 'My computer is not enabled (Settings → My computer)'));
    if (m.install.state !== 'done') throw bad(m.install.state === 'failed' ? T('ההתקנה של שולחן העבודה נכשלה: ', 'Installing the desktop failed: ') + m.install.msg : T('שולחן העבודה עוד מותקן', 'The desktop is still being installed'), 409);
    const size = fitSize({ w, h, dpr }) || m.size || { w: 1920, h: 1080 };
    const wasClosed = m.session.state === 'closed' && !(await pc.owner.alive());
    if (wasClosed) await pc.owner.fence?.(); // VM: the firewall gets the server's current addresses (fails closed: no desktop without it)
    if (wasClosed) { await pc.owner.sudo(!!m.sudo); m.sudoApplied = !!m.sudo; } // applied at every open from closed (idempotent; also right after the machine was reset)
    if (wasClosed) await pc.owner.look?.({ smooth: !!(m.smooth.on && m.smooth.applied) }).catch(() => {});
    const info = await pc.owner.open(pass(), size, { sudo: !!m.sudoApplied, gpu: C && m.smooth.on && m.smooth.card ? m.gpuNode : null, share: shareMount() });
    m.size = size; m.session = { state: 'open', closeAt: null, since: now(), warned: false }; goneAt = viewers ? null : now();
    changed();
    return { ...pub(), desktop: { running: true, width: info.width, height: info.height } };
  });
}
/** The device's screen changed (rotation, a resized window): the desktop follows it. */
export function resize({ w, h, dpr } = {}) {
  return locked(async () => {
    const m = M(); if (!m || m.session.state !== 'open') return pub();
    const size = fitSize({ w, h, dpr }); if (!size) throw bad('bad size');
    const d = pc.owner.info(); if (d.running && d.width === size.w && d.height === size.h) return pub();
    if (pc.owner.resize) await pc.owner.resize(pass(), size); else await pc.owner.open(pass(), size, { sudo: !!m.sudoApplied, share: shareMount() });
    m.size = size; restartStreams(); changed(); return pub();
  });
}

/** Leaving: 'close' = log out now; 'sleep' = closed after sleepMin minutes unless the owner comes back. */
export async function leave(choice) {
  if (choice === 'close') return close('chosen');
  if (choice === 'sleep') return sleep('chosen');
  throw bad('choice must be close or sleep');
}
export function close(reason = 'chosen') {
  return locked(async () => {
    const m = M(); if (!m) return pub();
    // the state first: a viewer that loses its connection now asks for it, and must see "closed" (not reopen it)
    m.session = { state: 'closed', closeAt: null, since: now(), warned: false, reason };
    stopStreams();
    try { await pc.owner.logout(); } finally { changed(); }
    return pub();
  });
}
export function sleep(reason = 'chosen') {
  return locked(async () => {
    const m = M(); if (!m || m.session.state === 'closed') return pub();
    if (m.session.state === 'sleep') return pub();
    m.session = { state: 'sleep', closeAt: now() + m.sleepMin * 60000, since: now(), warned: false, reason };
    stopStreams(); changed();
    if (reason === 'vanished') devices.notify({ botId: '', botName: 'WitBox', tag: 'mypc', title: T('המחשב שלי נכנס לשינה', 'My computer is asleep'), body: T(`האפליקציה התנתקה בלי לבחור. כל מה שפתוח נשאר פתוח עד ${hhmm(m.session.closeAt)}, ואז נסגר.`, `The app disconnected without a choice. Everything stays open until ${hhmm(m.session.closeAt)}, then it closes.`), url: '/#/mypc', priority: 'normal' });
    return pub();
  });
}
/** "Keep open": one more period of sleep (from the later of now and the planned close). */
export function keep() {
  return locked(async () => {
    const m = M(); if (!m) throw bad('not enabled');
    if (m.session.state !== 'sleep') return pub();
    m.session.closeAt = Math.max(m.session.closeAt || 0, now()) + m.sleepMin * 60000; m.session.warned = false;
    changed(); return pub();
  });
}
const hhmm = (t) => new Date(t).toLocaleTimeString(state.settings.language === 'en' ? 'en-GB' : 'he-IL', { hour: '2-digit', minute: '2-digit', timeZone: tzOf() });
const tzOf = () => { try { const z = state.settings.timezone; if (z && z !== 'auto') { new Intl.DateTimeFormat('en', { timeZone: z }); return z; } } catch {} return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; };

// ---- who is looking: the desktop viewers and streams of the app -----------------------------------------------------
let viewers = 0, goneAt = null;
/** A viewer connected (/ws/vnc/mypc or the stream). Coming back during sleep cancels the countdown. → release() */
export function viewerJoin() {
  viewers++; goneAt = null;
  const m = M();
  if (m && m.session.state === 'sleep') { m.session = { state: 'open', closeAt: null, since: now(), warned: false }; changed(); }
  let done = false;
  return () => { if (done) return; done = true; viewers = Math.max(0, viewers - 1); if (!viewers) goneAt = now(); emit('mypc', { mypc: pub() }); };
}

// ---- the clock: warnings, closing, vanished apps (every 15 s; also right after a restart of the server) ------------
let lastAlive = 0;
export async function tick(t = now()) {
  const m = M(); if (!m) return;
  const s = m.session;
  if (s.state === 'open' && !viewers && goneAt != null && t - goneAt >= VANISH_MS) return sleep('vanished');
  if (s.state === 'sleep' && s.closeAt) {
    if (t >= s.closeAt) {
      await close('timeout');
      devices.notify({ botId: '', botName: 'WitBox', tag: 'mypc', title: T('המחשב שלי נסגר', 'My computer was closed'), body: T('זמן השינה נגמר. כל התוכנות נסגרו והזיכרון חזר לבוטים.', 'The sleep time ended. All programs were closed and the memory went back to the bots.'), url: '/#/mypc', priority: 'normal' });
      return;
    }
    if (!s.warned && s.closeAt - t <= WARN_MS) {
      s.warned = true; changed();
      devices.notify({ botId: '', botName: 'WitBox', tag: 'mypc', priority: 'high', url: '/#/mypc/keep',
        title: T('המחשב שלי ייסגר בעוד 5 דקות', 'My computer closes in 5 minutes'),
        body: T(`כל התוכנות שפתוחות בו ייסגרו ב-${hhmm(s.closeAt)}. "השאר פתוח" מאריך ב-${m.sleepMin} דקות.`, `Every program open on it closes at ${hhmm(s.closeAt)}. "Keep open" adds ${m.sleepMin} minutes.`),
        actions: [{ id: 'keep', label: T('השאר פתוח', 'Keep open'), url: '/#/mypc/keep' }] });
    }
  }
  // the machine restarted (or the container stopped) under an open or sleeping desktop: it is closed now
  if (s.state !== 'closed' && t - lastAlive > 120000) {
    lastAlive = t;
    if ((await pc.vmStatus()).ready && !(await pc.owner.alive().catch(() => true))) { m.session = { state: 'closed', closeAt: null, since: t, warned: false, reason: 'gone' }; changed(); }
  }
}
let ticker = null;
export function start() {
  const m = M();
  if (m?.session.state === 'open') goneAt = now(); // nobody can be looking right after a start: open counts as vanished from now
  if (m?.install.state === 'running') pollInstall();
  if (m?.smooth?.pending) setTimeout(() => smoothCheck().catch(() => {}), 20000).unref?.();
  pc.hooks.vmReady = () => { reprepare().then(() => reshare('vm ready')).catch(() => {}); smoothCheck().catch(() => {}); };
  pc.hooks.botPcReady = (bot) => botPcReady(bot);
  pc.hooks.ownerShareHost = () => (C && M()?.share.created ? hostShareDir() : null);
  ticker = setInterval(() => tick().catch((e) => console.error('my computer:', e.message)), TICK_MS); ticker.unref?.();
  const rs = setInterval(() => { if (M()?.share.created) reshare('periodic').catch(() => {}); }, 10 * 60000); rs.unref?.();
}
export function stop() { clearInterval(ticker); clearTimeout(installT); }
/** A bot was deleted: its switch goes. */
export function forgetBot(id) { const m = M(); if (m?.share.bots[id] != null) { delete m.share.bots[id]; delete m.share.needsRestart?.[id]; save(); } }

// ---- settings ---------------------------------------------------------------------------------------------------------
/**
 * {sleepMin, leave, sudo, share: {on, bots: {id: bool}}, smooth: {on, card}}. sudo changes only while the desktop is
 * closed (409 otherwise) and applies at the next open.
 */
export function setSettings(b) {
  return locked(async () => {
    const m = M(); if (!m) throw bad('not enabled');
    if (b.sleepMin != null) { const n = Math.round(Number(b.sleepMin)); if (!(n >= 5 && n <= 24 * 60)) throw bad('sleepMin: 5 to 1440 minutes'); m.sleepMin = n; }
    if (b.leave != null) { if (!['close', 'sleep'].includes(b.leave)) throw bad('leave: close or sleep'); m.leave = b.leave; }
    if (b.sudo != null) {
      if (typeof b.sudo !== 'boolean') throw bad('sudo: true or false');
      if (b.sudo !== !!m.sudo) {
        if (m.session.state !== 'closed' || (await pc.owner.alive())) throw bad(T('אפשר לשנות הרשאות מנהל רק כשהמחשב שלי סגור. סגרו אותו וחזרו לכאן.', 'Administrator rights can be changed only while My computer is closed. Close it, then come back here.'), 409);
        m.sudo = b.sudo; // applied at the next open
      }
    }
    let share = false;
    if (b.share && typeof b.share === 'object') {
      if (!m.share.created) throw bad('create the shared folder first');
      if (b.share.on != null) { m.share.on = !!b.share.on; share = true; }
      if (b.share.bots && typeof b.share.bots === 'object') for (const [id, v] of Object.entries(b.share.bots)) { if (!getBot(id)) continue; m.share.bots[id] = !!v; share = true; }
    }
    if (b.smooth && typeof b.smooth === 'object') smoothWant(m, b.smooth);
    changed();
    if (share) { await applyShare(); emit('bots'); }
    return pub();
  });
}

// ---- the folder shared with the bots ----------------------------------------------------------------------------------
export const SHARE_PATH = '~/witbox/owner-share'; // where an allowed bot finds it on its computer
const shareName = () => T('קבצים לבוטים', 'Files for bots');
/** The host folder of the shared files (containers keep it on the server; the VM keeps it in the owner's home). */
export const hostShareDir = () => path.join(DATA, 'mypc', 'share');
const shareMount = () => { const m = M(); return C && m?.share.created ? { host: hostShareDir(), name: m.share.name } : null; };
export const isOpenFor = (bot) => { const m = M(); return !!(m && m.share.created && m.share.on && bot && m.share.bots[bot.id]); };
export function createShare() {
  return locked(async () => {
    const m = M(); if (!m) throw bad('not enabled');
    if (!m.share.created) {
      m.share = { created: true, name: shareName(), on: true, bots: {} };
      if (C) fs.mkdirSync(hostShareDir(), { recursive: true, mode: 0o700 });
      changed();
    }
    await applyShare(); return pub();
  });
}
async function applyShare() {
  const m = M(); if (!m?.share.created) return;
  const openTo = new Set(state.bots.filter((b) => isOpenFor(b)).map((b) => b.id));
  if (C) {
    m.share.needsRestart = {};
    for (const b of state.bots) { const r = await pc.owner.shareGate(b, openTo.has(b.id), { host: hostShareDir() }).catch((e) => ({ ok: false, error: e.message })); if (r?.needsRestart) m.share.needsRestart[b.id] = true; }
    save(); return;
  }
  if ((await pc.vmStatus()).ready) { const r = await pc.owner.share({ name: m.share.name, openTo }); if (!r.ok) console.error('my computer: shared folder:', r.error || 'a mount failed'); }
}
const reshare = (why) => locked(async () => { if (M()?.share.created) await applyShare(); void why; });
/** A bot's computer was (re)started: its view of the shared folder is set again (containers: the gate; VM: the mount). */
export const botPcReady = (bot) => { if (M()?.share.created) reshare('bot ' + bot.id).catch(() => {}); };
/** The one prompt line a bot gets while the folder is open to it; '' otherwise (no tokens when closed). */
export const promptLine = (bot) => (isOpenFor(bot) ? `- The user shared a folder with you: ${SHARE_PATH} on your computer (read and write; it is the user's, keep it tidy). Access may be closed at any moment.\n` : '');
/** The real host path a bot's host-side file tools may use while the folder is open to it (containers only), else null. */
export const hostShareFor = (bot) => (C && isOpenFor(bot) ? hostShareDir() : null);

// ---- smooth mode -------------------------------------------------------------------------------------------------------
/** Test the server's cards for this backend (real tests, gpu.mjs). Kept as the last result. */
export function testGpus() {
  return locked(async () => {
    const m = M(); if (!m) throw bad('not enabled');
    m.gpus = await gpu.testAll({ backend: pc.BACKEND, image: pc.IMAGE }); changed(); return pub();
  });
}
function smoothWant(m, s) {
  const on = s.on != null ? !!s.on : !!m.smooth.on, card = s.card !== undefined ? s.card : m.smooth.card;
  if (on && card) { const g = (m.gpus || []).find((x) => x.id === card); if (!g || !g.ok) throw bad(T('אפשר לבחור רק כרטיס שעבר בדיקה', 'Only a card that passed the test can be chosen')); m.gpuNode = g.render; }
  m.smooth.on = on; m.smooth.card = on ? card || null : m.smooth.card;
  // containers: the device is given to the owner's container when it is next created (at the next open)
  if (C) { m.smooth.applied = on && !!card; return; }
  // VM: the machine must restart with (or without) the card; the owner confirms that separately (smoothApply)
  const want = on && card ? m.gpuNode : null;
  m.smooth.pending = want === (gpu.vmGpuWanted() || null) ? null : { node: want, at: now() };
}
/** VM: restart the bots' computer now with the chosen card (or without one). The app warned and asked first. */
export function smoothApply() {
  return locked(async () => {
    const m = M(); if (!m) throw bad('not enabled');
    if (C) return pub();
    const p = m.smooth.pending; if (!p) return pub();
    stopStreams();
    if (m.session.state !== 'closed') { await pc.owner.logout().catch(() => {}); m.session = { state: 'closed', closeAt: null, since: now(), warned: false, reason: 'restart' }; }
    gpu.setVmGpu(p.node); m.smooth.restartAt = now(); m.smooth.failed = null; changed();
    pc.vmRestart().then(() => smoothCheck()).catch((e) => console.error('my computer: restart', e.message));
    return pub();
  });
}
/** After a restart: did the machine come up with the card? If not: without it, and the owner is told. */
async function smoothCheck(force = false) {
  const m = M(); if (!m || (C && !force)) return;
  const failed = gpu.vmGpuFailed(), wanted = gpu.vmGpuWanted(), st = await pc.vmStatus();
  if (failed && wanted) {
    gpu.setVmGpu(null); gpu.clearVmGpuFailed();
    m.smooth = { ...m.smooth, on: false, applied: false, pending: null, failed: failed.slice(0, 400) };
    changed();
    devices.notify({ botId: '', botName: 'WitBox', title: T('מצב חלק לא הופעל', 'Smooth mode did not start'), body: T('מחשב הבוטים לא עלה עם כרטיס המסך, ולכן הוא פועל בלעדיו, כמו קודם. הפרטים בהגדרות ← המחשב שלי.', 'The bots\' computer did not start with the graphics card, so it runs without it, as before. Details in Settings → My computer.'), url: '/#/settings/mypc', priority: 'normal' });
    return;
  }
  if (!st.ready) {
    // still booting; give up on the card after 8 minutes without a machine
    if (wanted && m.smooth.restartAt && now() - m.smooth.restartAt > 8 * 60000) { fs.writeFileSync(path.join(DATA, 'vm-gpu.failed'), 'The machine did not become ready within 8 minutes with the graphics card'); return smoothApplyFallback(); }
    setTimeout(() => smoothCheck().catch(() => {}), 20000).unref?.(); return;
  }
  const active = await gpu.vmGpuActive(pc.vmName?.() || 'witbox-pc');
  if (wanted && !active) { fs.writeFileSync(path.join(DATA, 'vm-gpu.failed'), 'The machine started without the graphics card'); return smoothCheck(force); }
  m.smooth.applied = active; m.smooth.pending = null; changed();
  await pc.owner.look?.({ smooth: active && m.smooth.on }).catch(() => {});
}
export const _smoothCheckForTest = () => smoothCheck(true);
async function smoothApplyFallback() { gpu.setVmGpu(null); await pc.vmRestart().catch(() => {}); return smoothCheck(); }

// ---- the H.264 stream (stream.mjs) ---------------------------------------------------------------------------------
// Which encoder the owner's stream uses: the chosen card's when it passed the encode test, else software.
export function encoder() {
  const m = M(); if (!m?.smooth.on) return null; // the stream belongs to smooth mode; without it the app uses the image path
  const g = (m.gpus || []).find((x) => x.id === m.smooth.card);
  return g?.encode?.ok ? { codec: g.encode.encoder, device: g.render } : { codec: 'libx264' };
}
const streams = new Set();
export const addStream = (s) => { streams.add(s); return () => streams.delete(s); };
function stopStreams() { for (const s of [...streams]) try { s.stop('closed'); } catch {} }
function restartStreams() { for (const s of [...streams]) try { s.restart?.(); } catch {} }
export const captureTarget = () => pc.owner.display();
export const vncTarget = () => pc.owner.vnc?.() || pc.vncTarget('mypc');

// ---- small things the viewer needs -------------------------------------------------------------------------------------
export async function clipboard(text) { if (M()?.session.state !== 'open') throw bad('not open', 409); if (text == null) return { text: await pc.owner.getClipboard() }; await pc.owner.setClipboard(String(text).slice(0, 100000)); return { ok: true }; }
export async function type(text) { if (M()?.session.state !== 'open') throw bad('not open', 409); await pc.owner.type(String(text).slice(0, 2000)); return { ok: true }; }
export const _test = { get viewers() { return viewers; }, get goneAt() { return goneAt; }, set goneAt(v) { goneAt = v; }, reset() { viewers = 0; goneAt = null; lastAlive = 0; } };
