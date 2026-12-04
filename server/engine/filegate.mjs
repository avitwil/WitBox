// Where a file tool may go. ONE table says, for every file tool of every engine, which of its arguments are paths and
// whether the tool reads or writes there. The permission gate derives the paths from this table and from nothing else —
// never from "whichever argument looks like a path" — so an extra argument cannot stand in for the real one. A path is
// judged by its REAL location (symlinks resolved on the deepest existing ancestor), and the very same resolved path is
// what the tool then opens: folder by folder through descriptors that are checked, the last step never through a link
// (openChecked below), so a link swapped in between the check and the use is refused. Every engine's file tools are
// WitBox's own (builtins.mjs; on the Claude engine they replace Claude Code's, which would resolve the path again —
// engine/claude.mjs), and so is pc_copy (agent.mjs).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// tool → { paths: { argument: 'read' | 'write' }, optional: the path may be left out (= the working directory),
//          patterns: arguments that are glob patterns relative to the path (never absolute, never with "..") }
export const FILE_TOOLS = {
  Read: { paths: { file_path: 'read' } },
  Write: { paths: { file_path: 'write' } },
  Edit: { paths: { file_path: 'write' } },
  MultiEdit: { paths: { file_path: 'write' } },
  NotebookEdit: { paths: { notebook_path: 'write' } },
  NotebookRead: { paths: { notebook_path: 'read' } },
  Glob: { paths: { path: 'read' }, optional: true, patterns: ['pattern'] },
  Grep: { paths: { path: 'read' }, optional: true, patterns: ['glob'] },
  LS: { paths: { path: 'read' } },
};

export const under = (r, base) => r === base || r.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
/** Resolve a path the way the kernel will: symlinks followed on the deepest ancestor that exists. */
export function realOf(p) {
  let cur = path.resolve(p); const tail = [];
  for (;;) { try { return path.join(fs.realpathSync(cur), ...tail.reverse()); } catch { tail.push(path.basename(cur)); const up = path.dirname(cur); if (up === cur) return path.resolve(p); cur = up; } }
}
const badPattern = (g) => typeof g !== 'string' || g.includes('\0') || path.isAbsolute(g) || /^~/.test(g) || g.split(/[\\/]/).includes('..');

/**
 * The paths a call of a file tool touches. → { ok: true, paths: { arg: { raw, abs, real, mode } } } — or
 * { ok: false, message } when a path argument is missing, is not a plain string, or a pattern tries to leave its folder.
 * A tool that is not in the table has no paths: { ok: true, paths: {} }.
 */
export function toolPaths(name, input, cwd) {
  const t = FILE_TOOLS[name]; if (!t) return { ok: true, paths: {} };
  const inp = input && typeof input === 'object' && !Array.isArray(input) ? input : {}, out = {};
  for (const [arg, mode] of Object.entries(t.paths)) {
    let raw = inp[arg];
    if (raw == null || raw === '') { if (!t.optional) return { ok: false, message: `${name} needs ${arg} (a path).` }; raw = '.'; }
    if (typeof raw !== 'string') return { ok: false, message: `${arg} must be a path written as text.` };
    if (raw.includes('\0') || raw.length > 4096) return { ok: false, message: `${arg} is not a valid path.` };
    const abs = /^~(?=$|[\\/])/.test(raw) ? path.join(os.homedir(), raw.slice(1)) : path.resolve(cwd, raw); // "~" is judged as the home folder it may be expanded to
    out[arg] = { raw, abs, real: realOf(abs), mode };
  }
  for (const g of t.patterns || []) if (inp[g] != null && badPattern(inp[g])) return { ok: false, message: `${g} must be a pattern relative to the folder that is searched (no absolute path, no "..").` };
  return { ok: true, paths: out };
}

// ---- opening exactly what was checked -----------------------------------------------------------------------------
// Node has no openat(2) / RESOLVE_NO_SYMLINKS, so the same is done through /proc/self/fd: a folder is opened and asked
// where it really is (the descriptor's own path, which no later swap changes); the next step is then taken INSIDE that
// very folder (/proc/self/fd/<n>/<name> — the kernel continues from the open folder, it does not resolve the path again),
// and the last step never through a link (O_NOFOLLOW). So a folder or a file that is swapped for a link between the
// check and the use is never followed: the call fails instead, and nothing is read, created or written elsewhere.
const FD = (fd) => `/proc/self/fd/${fd}`;
const moved = (what = 'nothing was read or written') => Object.assign(new Error(`the path changed while it was being opened; ${what}`), { code: 'EMOVED' });
const whereIs = (fd) => { try { return fs.readlinkSync(FD(fd)); } catch { return null; } };
const HAS_PROC = (() => { try { return fs.existsSync('/proc/self/fd'); } catch { return false; } })();
/** Open a folder that must be exactly `real` (an absolute path without links). → fd */
export function openDirChecked(real) {
  const fd = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY || 0));
  const at = whereIs(fd) ?? (HAS_PROC ? null : real);
  if (at !== real) { fs.closeSync(fd); throw moved(); }
  return fd;
}
/** Make the folders down to `real` (each one created inside its checked parent). */
export function mkdirChecked(real) {
  const missing = []; let cur = real;
  for (;;) { try { const st = fs.lstatSync(cur); if (!st.isDirectory()) throw moved('nothing was written'); break; } catch (e) { if (e.code !== 'ENOENT') throw e; missing.push(path.basename(cur)); const up = path.dirname(cur); if (up === cur) throw e; cur = up; } }
  for (const name of missing.reverse()) {
    const dfd = openDirChecked(cur);
    try { try { fs.mkdirSync(`${FD(dfd)}/${name}`, { mode: 0o755 }); } catch (e) { if (e.code !== 'EEXIST') throw e; } } finally { fs.closeSync(dfd); }
    cur = path.join(cur, name);
  }
  fs.closeSync(openDirChecked(real));
}
/**
 * Open the file that was checked, and only that file: its folder is opened and checked first, the file is opened
 * inside that folder without following a link, and the descriptor is asked once more where it is.
 */
export function openChecked(real, flags = fs.constants.O_RDONLY, mode = 0o644) {
  const dfd = openDirChecked(path.dirname(real));
  let fd;
  try { fd = fs.openSync(HAS_PROC ? `${FD(dfd)}/${path.basename(real)}` : real, flags | fs.constants.O_NOFOLLOW, mode); } finally { fs.closeSync(dfd); }
  try {
    const at = whereIs(fd) ?? (HAS_PROC ? null : real);
    if (at !== real) throw moved();
    return fd;
  } catch (e) { fs.closeSync(fd); throw e; }
}
/** stat of the checked path itself (a link is never followed). */
export function statChecked(real) {
  if (fs.lstatSync(real).isDirectory()) { const fd = openDirChecked(real); try { return fs.fstatSync(fd); } finally { fs.closeSync(fd); } }
  const fd = openChecked(real); try { return fs.fstatSync(fd); } finally { fs.closeSync(fd); }
}
export function readChecked(real, max = Infinity) {
  const fd = openChecked(real);
  try { const st = fs.fstatSync(fd); if (!st.isFile()) throw Object.assign(new Error('not a file'), { code: 'EISDIR' }); if (st.size > max) throw Object.assign(new Error('too large'), { code: 'EFBIG', size: st.size }); return { buf: fs.readFileSync(fd), st }; } finally { fs.closeSync(fd); }
}
export function writeChecked(real, data, { exclusive = false } = {}) {
  mkdirChecked(path.dirname(real));
  const fd = openChecked(real, fs.constants.O_WRONLY | fs.constants.O_CREAT | (exclusive ? fs.constants.O_EXCL : 0)); // not truncated before it is known to be the right file
  try { const st = fs.fstatSync(fd); if (!st.isFile()) throw Object.assign(new Error('not a file'), { code: 'EISDIR' }); fs.ftruncateSync(fd, 0); fs.writeSync(fd, data, 0); } finally { fs.closeSync(fd); }
}
/** Like writeChecked, with the content read from an open descriptor (a file of any size, copied in pieces). */
export function writeCheckedFrom(real, src) {
  mkdirChecked(path.dirname(real));
  const fd = openChecked(real, fs.constants.O_WRONLY | fs.constants.O_CREAT);
  try {
    if (!fs.fstatSync(fd).isFile()) throw Object.assign(new Error('not a file'), { code: 'EISDIR' });
    fs.ftruncateSync(fd, 0);
    const buf = Buffer.allocUnsafe(1 << 20); let pos = 0;
    for (;;) { const n = fs.readSync(src, buf, 0, buf.length, pos); if (!n) break; let w = 0; while (w < n) w += fs.writeSync(fd, buf, w, n - w); pos += n; }
  } finally { fs.closeSync(fd); }
}
/** The entries of a checked folder (listed through its descriptor, so a swapped link is never listed instead). */
export function listChecked(real) {
  const fd = openDirChecked(real);
  try { return fs.readdirSync(HAS_PROC ? FD(fd) : real, { withFileTypes: true }); } finally { fs.closeSync(fd); }
}

export const WALK_MAX = 100000; // files looked at by one Glob or Grep at most
/**
 * Every file under a folder, for Glob and Grep. A symlink is followed only when `allowed(real)` says its target is a
 * place this caller may read (the bot's own ./projects and ./uploads are such links); every other link is passed by.
 * → [{ rel, real, dir }] with rel relative to the starting folder, logical (through the link's own name).
 */
export function walk(baseReal, { allowed = () => false, skip = () => false, max = WALK_MAX, dirs = false, deadline = Date.now() + 20000 } = {}) {
  const out = [], seen = new Set([baseReal]); let cut = false, files = 0; // the cap counts files only: a tree of many folders is not cut short by its folders
  const go = (real, rel) => {
    let list; try { list = listChecked(real); } catch { return; }
    for (const e of list) {
      if (files >= max || Date.now() > deadline) { cut = true; return; }
      if (e.name === 'node_modules' || e.name === '.git') continue;
      let r = path.join(real, e.name), isDir = e.isDirectory(), isFile = e.isFile();
      if (e.isSymbolicLink()) {
        try { r = fs.realpathSync(r); const st = fs.statSync(r); isDir = st.isDirectory(); isFile = st.isFile(); } catch { continue; }
        if (!allowed(r)) continue;
      }
      if (skip(r)) continue;
      const lr = rel ? rel + '/' + e.name : e.name;
      if (isDir) { if (seen.has(r)) continue; seen.add(r); if (dirs) out.push({ rel: lr, real: r, dir: true }); go(r, lr); }
      else if (isFile) { out.push({ rel: lr, real: r, dir: false }); files++; }
    }
  };
  go(baseReal, '');
  return { files: out, cut, count: files };
}
