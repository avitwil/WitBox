// Writing and reading the server's own files so that a crash, a full disk or one damaged byte never costs the owner
// their bots, routines, connections or vault.
//   writeAtomic(file, data)  — the new content is written to a temporary file in the same folder, flushed to the disk,
//                              renamed over the old one, and the folder is flushed too: a reader sees the old file or the
//                              new one, never half of one.
//   saveFile(file, data)     — the same, for an important file (state, providers, vault, setup): refused while that file
//                              is in recovery (below), and a rolling set of good copies is kept beside it:
//                              <file>.bak (refreshed at most every BAK_MIN minutes) and <file>.bak-YYYY-MM-DD (one per
//                              day, the last 7 days). Only what parsed and validated ever becomes a copy.
//   loadFile(file, opts)     — read and validate. When the file is damaged: the copies are tried newest first, the
//                              damaged file is copied aside (<file>.corrupt-<time>), and the owner is told (an "issue":
//                              a banner in the app and a notification). When no copy can be read either, the file is in
//                              RECOVERY: the server runs without it and never overwrites it until the owner chooses
//                              (start fresh, or "I put the file back — reload").
// Also the data folder's lock (server.lock): one server at a time per data folder; a new one waits for the old one to
// finish writing and exit (an in-app update starts its successor before it exits).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const BAK_MIN = Number(process.env.WITBOX_BAK_MIN ?? 10), DAYS = 7;
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const today = () => new Date().toLocaleDateString('sv-SE');

function fsyncDir(dir) { let fd; try { fd = fs.openSync(dir, 'r'); fs.fsyncSync(fd); } catch {} finally { if (fd != null) try { fs.closeSync(fd); } catch {} } }
/** Replace `file` with `data` (string or Buffer) atomically and durably. */
export function writeAtomic(file, data, { mode = 0o600 } = {}) {
  if (closed && guarded.has(path.resolve(file))) throw Object.assign(new Error('the server is stopping; nothing more is written'), { status: 503 });
  const tmp = file + '.tmp'; let fd;
  try {
    fd = fs.openSync(tmp, 'w', mode);
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    for (let off = 0; off < buf.length;) off += fs.writeSync(fd, buf, off, buf.length - off);
    fs.fsyncSync(fd);
  } catch (e) { if (fd != null) try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(tmp); } catch {} throw e; }
  fs.closeSync(fd);
  fs.renameSync(tmp, file);
  fsyncDir(path.dirname(file));
}

// ---- issues: what the owner is told about (GET /api/recovery, the banner, a notification)
//   { id, file, kind: restored | recovery | repaired | missing-key, frozen, from, copy, error, at, detail }
const issues = new Map(), frozen = new Set(), listeners = new Set();
export const listIssues = () => [...issues.values()];
export const onIssue = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
function raise(i) { const v = { at: Date.now(), frozen: false, from: null, copy: null, error: null, detail: null, ...i }; issues.set(v.id, v); if (v.frozen) frozen.add(v.id); for (const f of listeners) try { f(v); } catch {} return v; }
export const addIssue = raise;
export const isFrozen = (id) => frozen.has(id);
/** The owner acted on an issue: it goes; a frozen file may be written again. */
export function clearIssue(id) { frozen.delete(id); return issues.delete(id); }
export const issue = (id) => issues.get(id) || null;

// ---- the copies
const bakName = (file) => file + '.bak';
/** The good copies of `file`, newest first. */
export function backups(file) {
  const dir = path.dirname(file), base = path.basename(file); let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n === base + '.bak' || n.startsWith(base + '.bak-')); } catch {}
  return names.map((n) => { const p = path.join(dir, n); let t = 0; try { t = fs.statSync(p).mtimeMs; } catch {} return { p, t }; }).sort((a, b) => b.t - a.t).map((x) => x.p);
}
// A save inside the BAK_MIN window still reaches <file>.bak, later: otherwise a restore could miss changes made up to
// BAK_MIN minutes before the damage (or forever, when nothing is saved again). The latest content waits in memory.
const bakLater = new Map(); // file -> { data, timer }
function bakSoon(file, data, wait) {
  const p = bakLater.get(file); if (p) { p.data = data; return; }
  const e = { data, timer: setTimeout(() => { bakLater.delete(file); if (closed) return; try { writeAtomic(bakName(file), e.data); } catch (err) { console.error('backup of ' + path.basename(file) + ' could not be written:', err.message); } }, Math.max(1000, wait)) };
  e.timer.unref?.(); bakLater.set(file, e);
}
function keepCopies(file, data) {
  try {
    const b = bakName(file); let age = Infinity; try { age = Date.now() - fs.statSync(b).mtimeMs; } catch {}
    if (age >= BAK_MIN * 60000) { const p = bakLater.get(file); if (p) { clearTimeout(p.timer); bakLater.delete(file); } writeAtomic(b, data); }
    else bakSoon(file, data, BAK_MIN * 60000 - age);
    const d = file + '.bak-' + today();
    if (!fs.existsSync(d)) {
      writeAtomic(d, data);
      const daily = fs.readdirSync(path.dirname(file)).filter((n) => n.startsWith(path.basename(file) + '.bak-')).sort();
      for (const n of daily.slice(0, Math.max(0, daily.length - DAYS))) try { fs.unlinkSync(path.join(path.dirname(file), n)); } catch {}
    }
  } catch (e) { console.error('backup of ' + path.basename(file) + ' could not be written:', e.message); }
}
/** Save an important file: atomically, with good copies kept. Refused while it is in recovery. */
export function saveFile(file, data, { id, mode = 0o600, copies = true } = {}) {
  if (id && frozen.has(id)) throw Object.assign(new Error(`${path.basename(file)} is in recovery and is not overwritten until the owner chooses what to do (see the banner in the app)`), { status: 409, recovery: true });
  writeAtomic(file, data, { mode });
  if (copies) keepCopies(file, data);
}

/** A copy of a damaged file beside it (once per distinct content). → its path */
export function copyAside(file, tag = 'corrupt') {
  let buf; try { buf = fs.readFileSync(file); } catch { return null; }
  const h = crypto.createHash('sha1').update(buf).digest('hex'), dir = path.dirname(file), base = path.basename(file) + '.' + tag + '-';
  try { for (const n of fs.readdirSync(dir)) if (n.startsWith(base)) { const p = path.join(dir, n); try { if (fs.statSync(p).size === buf.length && crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex') === h) return p; } catch {} } } catch {}
  const p = path.join(dir, base + stamp()); try { fs.copyFileSync(file, p); fs.chmodSync(p, 0o600); return p; } catch (e) { console.error('could not keep a copy of ' + file + ':', e.message); return null; }
}

/** Parse and validate one candidate. validate(v) → true, or a reason (string), or throws. */
function tryRead(p, { parse, validate }) {
  let text; try { text = fs.readFileSync(p, 'utf8'); } catch (e) { return { err: e.code === 'ENOENT' ? 'missing' : e.message, missing: e.code === 'ENOENT' }; }
  if (!text.replace(/[\s\0]/g, '')) return { err: 'the file is empty' + (text.includes('\0') ? ' (only zero bytes)' : '') };
  let v; try { v = parse(text); } catch (e) { return { err: 'not valid: ' + String(e.message).slice(0, 200) }; }
  let ok; try { ok = validate(v); } catch (e) { ok = e.message; }
  if (ok !== true) return { err: 'not the expected shape' + (typeof ok === 'string' ? ': ' + ok : '') };
  return { v, text };
}
/**
 * Load an important file. → { value, status: missing | ok | restored | recovery }
 *   id        the issue id (state, providers, vault, setup)
 *   critical  true: when nothing can be read, the file is frozen (RECOVERY) instead of being replaced by defaults later
 */
export function loadFile(file, { id, validate = () => true, parse = JSON.parse, critical = true, copies = true } = {}) {
  const main = tryRead(file, { parse, validate });
  if (main.missing) return { value: null, status: 'missing' };
  if (!main.err) { if (copies) keepCopies(file, main.text); return { value: main.v, status: 'ok' }; }
  const name = path.basename(file), copy = copyAside(file);
  console.error(`[start-up] ${name} could not be read (${main.err}); the damaged file is kept as ${copy || '(copy failed)'}`);
  if (copies) for (const b of backups(file)) {
    const r = tryRead(b, { parse, validate });
    if (r.err) { console.error(`[start-up]   backup ${path.basename(b)} is not usable either (${r.err})`); continue; }
    console.error(`[start-up] ${name}: loaded the backup ${path.basename(b)} (from ${new Date(fs.statSync(b).mtimeMs).toISOString()})`);
    // the backup goes back in place of the damaged file (kept aside just above — never without that copy), so the next
    // start reads the file itself instead of restoring, and telling the owner, all over again
    if (copy) try { let mode = 0o600; try { mode = fs.statSync(file).mode & 0o777; } catch {} writeAtomic(file, r.text, { mode }); } catch (e) { console.error(`[start-up] ${name}: the backup could not be written back (${e.message}); it is loaded again at the next start`); }
    raise({ id, file: name, kind: 'restored', from: path.basename(b), fromAt: fs.statSync(b).mtimeMs, copy, error: main.err });
    return { value: r.v, status: 'restored' };
  }
  if (!critical) { raise({ id, file: name, kind: 'reset', copy, error: main.err }); return { value: null, status: 'reset' }; }
  console.error(`[start-up] ${name}: no usable backup — RECOVERY: the server runs without it and does not overwrite it until the owner chooses (app banner)`);
  raise({ id, file: name, kind: 'recovery', frozen: true, copy, error: main.err });
  return { value: null, status: 'recovery' };
}
/** A file the owner says is fixed: does it load now? → null when it does, else the reason */
export function checkFile(file, { validate = () => true, parse = JSON.parse } = {}) { const r = tryRead(file, { parse, validate }); return r.err && !r.missing ? r.err : null; }
/** Read a small, non-critical JSON file (a cache, a memo): damage is logged and the file copied aside, never fatal. */
export function readJsonSafe(file, { validate = (v) => !!v && typeof v === 'object' && !Array.isArray(v), fallback = null } = {}) {
  const r = tryRead(file, { parse: JSON.parse, validate });
  if (!r.err) return r.v;
  if (!r.missing) { const c = copyAside(file); console.error(`${path.basename(file)} could not be read (${r.err}); starting without it${c ? ', the damaged file is kept as ' + c : ''}`); }
  return typeof fallback === 'function' ? fallback() : fallback;
}

// ---- JSON-lines files: one record per line, a damaged line costs that line only
/** → { items, bad } — `bad` lines did not parse or were not objects. */
export function readJsonl(file) {
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch { return { items: [], bad: 0, badAt: [] }; }
  const items = [], badAt = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue; // a blank line is nothing; a line of zero bytes (a crash) is a damaged line
    let x; try { x = JSON.parse(l); } catch { badAt.push(items.length); continue; }
    if (!x || typeof x !== 'object' || Array.isArray(x)) { badAt.push(items.length); continue; }
    items.push(x);
  }
  return { items, bad: badAt.length, badAt };
}

// ---- the data folder's lock
let lockFile = null, closed = false; const guarded = new Set();
/** Files that must not be written once this server has released the data folder. */
export const guard = (...files) => { for (const f of files) guarded.add(path.resolve(f)); };
export const isClosed = () => closed;
// Which process holds the lock: its pid, and where the system says so, the boot it ran in and the moment it started —
// a pid is reused (after a reboot almost surely, by any program), the pair (boot, start) is not. The file is
// "pid\nboot\nstart\n": a release that knows only the pid still reads the first line as a number.
const procStart = (pid) => { try { const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return s.slice(s.lastIndexOf(')') + 2).split(' ')[19] || ''; } catch { return ''; } };
const bootId = (() => { let b; return () => (b ??= (() => { try { return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch { return ''; } })()); })();
const lockText = () => `${process.pid}\n${bootId()}\n${procStart(process.pid)}\n`;
const readLock = (f) => { const [p, boot = '', start = ''] = fs.readFileSync(f, 'utf8').split('\n').map((x) => x.trim()); return { pid: parseInt(p, 10) || 0, boot, start }; };
const alive = (pid, rec = {}) => {
  try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  // a lock that says who wrote it: the same pid in another boot, or started at another moment, is another program
  if (rec.boot && bootId() && rec.boot !== bootId()) return false;
  if (rec.start) { const s = procStart(pid); if (s) return s === rec.start; }
  // a lock of an older release (the pid only), or a system without /proc: any node program counts as the old server
  try { return /node|witbox|index\.mjs/.test(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8')); } catch { return true; }
};
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/**
 * Take the data folder for this process. Another live server holding it: wait for it to let go and exit (up to
 * WITBOX_LOCK_WAIT seconds, default 60), else exit with a message. A lock left by a process that died is taken over.
 */
export function acquireLock(dir) {
  const f = path.join(dir, 'server.lock'), wait = Number(process.env.WITBOX_LOCK_WAIT ?? 60) * 1000, t0 = Date.now(); let said = false, last = 0, lastRec = {};
  for (;;) {
    try { const fd = fs.openSync(f, 'wx', 0o600); fs.writeSync(fd, lockText()); fs.fsyncSync(fd); fs.closeSync(fd); lockFile = f; break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    let rec = { pid: 0 }; try { rec = readLock(f); } catch {}
    const pid = rec.pid;
    if (pid === process.pid) { lockFile = f; break; }
    if (!pid || !alive(pid, rec)) { // a crashed server's lock (or one being written this instant: give it a moment)
      if (!pid) { let age = 0; try { age = Date.now() - fs.statSync(f).mtimeMs; } catch { continue; } if (age < 2000) { nap(50); continue; } }
      console.error(`[start-up] taking over the data folder from a server that is gone (pid ${pid || '?'})`); try { fs.unlinkSync(f); } catch {} continue;
    }
    last = pid; lastRec = rec;
    if (Date.now() - t0 > wait) { console.error(`[fatal] another WitBox server (pid ${pid}) is using the data folder ${dir}; stop it first (witbox stop)`); process.exit(3); }
    if (!said) { said = true; console.error(`[start-up] waiting for the WitBox server that uses this data folder (pid ${pid}) to stop and let go of it…`); }
    nap(100);
  }
  // the server that released the lock may still be closing its sockets: wait until it has exited
  if (last) for (const t1 = Date.now(); alive(last, lastRec) && Date.now() - t1 < 15000;) nap(50);
  process.on('exit', () => releaseLock());
}
/** This process writes nothing more to the guarded files, and the next server may start. */
export function releaseLock() {
  closed = true;
  if (!lockFile) return;
  try { if (parseInt(fs.readFileSync(lockFile, 'utf8'), 10) === process.pid) fs.unlinkSync(lockFile); } catch {}
  lockFile = null;
}
