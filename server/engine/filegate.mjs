// Where a file tool may go. ONE table says, for every file tool of every engine (our own built-ins and the Claude
// SDK's), which of its arguments are paths and whether the tool reads or writes there. The permission gate derives
// the paths from this table and from nothing else — never from "whichever argument looks like a path" — so an extra
// argument cannot stand in for the real one. A path is judged by its REAL location (symlinks resolved on the deepest
// existing ancestor), and the very same resolved path is what the tool then opens: with O_NOFOLLOW, and after opening
// the file descriptor is asked where it really is, so a link swapped in between the check and the use is refused.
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

/**
 * Open the file that was checked, and only that file: no symlink at the last step, and where the descriptor really
 * points must be the path that was approved (a folder on the way may have been swapped for a link meanwhile).
 */
export function openChecked(real, flags = fs.constants.O_RDONLY, mode = 0o644) {
  const fd = fs.openSync(real, flags | fs.constants.O_NOFOLLOW, mode);
  try {
    let at; try { at = fs.readlinkSync(`/proc/self/fd/${fd}`); } catch { at = fs.realpathSync(real); }
    if (at !== real) throw Object.assign(new Error('the path changed while it was being opened; nothing was read or written'), { code: 'EMOVED' });
    return fd;
  } catch (e) { fs.closeSync(fd); throw e; }
}
export function readChecked(real, max = Infinity) {
  const fd = openChecked(real);
  try { const st = fs.fstatSync(fd); if (!st.isFile()) throw Object.assign(new Error('not a file'), { code: 'EISDIR' }); if (st.size > max) throw Object.assign(new Error('too large'), { code: 'EFBIG', size: st.size }); return { buf: fs.readFileSync(fd), st }; } finally { fs.closeSync(fd); }
}
export function writeChecked(real, data) {
  const dir = path.dirname(real);
  fs.mkdirSync(dir, { recursive: true });
  if (fs.realpathSync(dir) !== dir) throw Object.assign(new Error('the path changed while it was being opened; nothing was written'), { code: 'EMOVED' });
  const fd = openChecked(real, fs.constants.O_WRONLY | fs.constants.O_CREAT); // not truncated before it is known to be the right file
  try { fs.ftruncateSync(fd, 0); fs.writeSync(fd, data, 0); } finally { fs.closeSync(fd); }
}

/**
 * Every file under a folder, for Glob and Grep. A symlink is followed only when `allowed(real)` says its target is a
 * place this caller may read (the bot's own ./projects and ./uploads are such links); every other link is passed by.
 * → [{ rel, real, dir }] with rel relative to the starting folder, logical (through the link's own name).
 */
export function walk(baseReal, { allowed = () => false, skip = () => false, max = 20000, dirs = false, deadline = Date.now() + 20000 } = {}) {
  const out = [], seen = new Set([baseReal]); let cut = false;
  const go = (real, rel) => {
    let list; try { list = fs.readdirSync(real, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (out.length >= max || Date.now() > deadline) { cut = true; return; }
      if (e.name === 'node_modules' || e.name === '.git') continue;
      let r = path.join(real, e.name), isDir = e.isDirectory(), isFile = e.isFile();
      if (e.isSymbolicLink()) {
        try { r = fs.realpathSync(r); const st = fs.statSync(r); isDir = st.isDirectory(); isFile = st.isFile(); } catch { continue; }
        if (!allowed(r)) continue;
      }
      if (skip(r)) continue;
      const lr = rel ? rel + '/' + e.name : e.name;
      if (isDir) { if (seen.has(r)) continue; seen.add(r); if (dirs) out.push({ rel: lr, real: r, dir: true }); go(r, lr); }
      else if (isFile) out.push({ rel: lr, real: r, dir: false });
    }
  };
  go(baseReal, '');
  return { files: out, cut };
}
