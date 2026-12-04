// The box a vendor's command-line agent runs in. The program is the vendor's, not ours, and it runs as the server's
// user: without a box it could read the owner's home and WitBox's whole data folder (the vault, the other bots, the
// provider keys). With bubblewrap it gets a file system of its own, in which there is only: the system (read-only),
// a private /tmp, its own home under data/cli/<name>, its own program, Node and the tool shim (so the shim can run),
// the one socket of the tool endpoint, and an EMPTY folder where the bot's folder would be — the agent's own tools
// are switched off and every file is read and written by our tools, in the server, so the agent needs the folder's
// name (sessions are kept by it) and nothing of what is in it. The network stays: it has to reach its vendor.
// No $HOME, no data folder, no repo, no other agent's home, no /run/user (D-Bus, keyring), no container sockets;
// its own process, IPC and host-name spaces; and it dies with the server, whatever way the server ends.
// CLI_SANDBOX in data/config.env: auto (the default — boxed when bubblewrap works here, else unboxed as before 1.17 and the
// connection sheet says so), require (no box → no run), off.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DATA, CONFIG } from '../../store.mjs';

const SHIM = fileURLToPath(new URL('../mcp-stdio.mjs', import.meta.url));
export const MODE = (() => { const m = String(process.env.CLI_SANDBOX || CONFIG.CLI_SANDBOX || 'auto').toLowerCase(); return ['require', 'off'].includes(m) ? m : 'auto'; })();
const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
const under = (p, dir) => p === dir || p.startsWith(dir.endsWith('/') ? dir : dir + '/');
const findBwrap = () => { if (process.env.WITBOX_BWRAP) return process.env.WITBOX_BWRAP; for (const d of ['/usr/bin', '/bin', '/usr/local/bin', ...String(process.env.PATH || '').split(':')]) { const f = path.join(d || '.', 'bwrap'); try { fs.accessSync(f, fs.constants.X_OK); return f; } catch {} } return null; };

// What of /etc a program needs to resolve names, check certificates and know who and when it is. Not the whole
// folder: the rest of /etc is nothing an agent has a use for.
const ETC = ['resolv.conf', 'hosts', 'nsswitch.conf', 'gai.conf', 'host.conf', 'ssl', 'ca-certificates', 'ca-certificates.conf', 'pki', 'crypto-policies', 'localtime', 'timezone', 'ld.so.cache', 'ld.so.conf', 'ld.so.conf.d', 'alternatives'];
const ENV_PATHS = ['SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS'];

/** The fixed part of the box: the system, /proc and /dev of its own, a private /tmp, and Node with the shim. */
function base() {
  const a = ['--unshare-pid', '--unshare-ipc', '--unshare-uts', '--unshare-cgroup-try', '--hostname', 'witbox', '--die-with-parent', '--new-session', '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--dir', '/run', '--ro-bind', '/usr', '/usr'];
  for (const d of ['/bin', '/sbin', '/lib', '/lib64', '/lib32', '/libx32']) { let st; try { st = fs.lstatSync(d); } catch { continue; } if (st.isSymbolicLink()) a.push('--symlink', fs.readlinkSync(d), d); else a.push('--ro-bind', d, d); }
  if (fs.existsSync('/nix/store')) a.push('--ro-bind', '/nix/store', '/nix/store');
  for (const f of ETC) if (fs.existsSync('/etc/' + f)) a.push('--ro-bind', '/etc/' + f, '/etc/' + f); // a link (resolv.conf → /run/systemd/…) is followed: what is bound is the file it points to
  return a;
}
// a file (or folder) at the path it has outside, and at its real path when it is reached through a link
const ro = (a, p) => { const r = real(p); if (!r) return; a.push('--ro-bind', r, r); if (r !== path.resolve(p)) a.push('--ro-bind', r, path.resolve(p)); };

/** Where the program lives: our own install folder as a whole, an npm package as a whole, otherwise the one file. */
export function programOf(bin, cacheDir) {
  const r = real(bin); if (!r) return [];
  if (cacheDir && under(path.resolve(bin), cacheDir)) return [path.dirname(path.resolve(bin)), ...(under(r, cacheDir) ? [] : [r])];
  const m = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(r);
  return [...new Set([bin, m ? m[1] : r])];
}

// ---- does it work here? Asked once, when the server starts: a host may have no bubblewrap, or forbid unprivileged
// user namespaces (a kernel setting, AppArmor on Ubuntu 24.04+, a container without the right) — then bwrap fails.
// The check runs Node inside the real box, so "works" means the shim will start, not only that bwrap exists.
let state = null;
export function probe() {
  if (state) return state;
  if (MODE === 'off') return (state = { mode: MODE, sandboxed: false, bwrap: null, reason: 'switched off (CLI_SANDBOX=off)' });
  const bwrap = findBwrap(); if (!bwrap) return (state = { mode: MODE, sandboxed: false, bwrap: null, reason: 'bubblewrap (bwrap) is not installed' });
  const t0 = Date.now(), a = base(); ro(a, process.execPath); ro(a, SHIM);
  const r = spawnSync(bwrap, [...a, '--chdir', '/', '--', process.execPath, '-e', 'require("fs").accessSync(process.argv[1])', SHIM], { env: { PATH: '/usr/bin:/bin' }, timeout: 15000, encoding: 'utf8' });
  const why = r.error ? r.error.message : r.status !== 0 ? (String(r.stderr || '').trim().split('\n').pop() || `exit ${r.status ?? r.signal}`).slice(0, 300) : '';
  return (state = { mode: MODE, sandboxed: !why, bwrap, reason: why ? 'bubblewrap cannot start here: ' + why : '', ms: Date.now() - t0 });
}
/** { mode, sandboxed, reason } — for the providers API and the connection sheet. */
export const status = () => { const s = probe(); return { mode: s.mode, sandboxed: s.sandboxed, reason: s.reason }; };

// a passwd of one line: programs ask who they are (getpwuid), and the real file lists every account of the machine
function idFiles(home) {
  const dir = path.join(DATA, 'cli', 'run'); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const u = os.userInfo(), tag = path.basename(home), pw = path.join(dir, 'passwd-' + tag), gr = path.join(dir, 'group-' + tag);
  const want = `${u.username}:x:${u.uid}:${u.gid}::${home}:/bin/sh\nnobody:x:65534:65534::/:/usr/sbin/nologin\n`, wantG = `${u.username}:x:${u.gid}:\nnogroup:x:65534:\n`;
  for (const [f, w] of [[pw, want], [gr, wantG]]) { let cur = ''; try { cur = fs.readFileSync(f, 'utf8'); } catch {} if (cur !== w) fs.writeFileSync(f, w, { mode: 0o644 }); }
  return [pw, gr];
}

/**
 * How to start `cmd args` for an agent: boxed when the box works here, as it is otherwise.
 * o: { home (the agent's own home: read-write), env (the environment it will get), cwd (where it believes it runs),
 *      program: [paths it is made of, read-only], socket?: the tool endpoint's socket, ro?: [], rw?: [] }
 * → { cmd, args, cwd, sandboxed }. Throws when the owner asked for `require` and there is no box.
 */
export function wrap(cmd, args, o) {
  const s = probe(), cwd = o.cwd || o.home;
  if (!s.sandboxed) {
    if (s.mode === 'require') throw Object.assign(new Error(`CLI_SANDBOX=require, and the sandbox is not available on this server: ${s.reason}. Install bubblewrap and allow unprivileged user namespaces, or set CLI_SANDBOX=auto in data/config.env.`), { name: 'SandboxError' });
    return { cmd, args, cwd, sandboxed: false };
  }
  const a = base(), home = path.resolve(o.home), binds = [];
  const [pw, gr] = idFiles(home); a.push('--ro-bind', pw, '/etc/passwd', '--ro-bind', gr, '/etc/group');
  ro(a, process.execPath); ro(a, SHIM);
  for (const p of [cmd, ...(o.program || []), ...(o.ro || [])]) if (path.isAbsolute(String(p))) { ro(a, p); binds.push(path.resolve(p)); }
  for (const k of ENV_PATHS) { const p = o.env?.[k]; if (p && path.isAbsolute(p) && !under(p, '/usr') && !under(p, '/etc')) ro(a, p); }
  // the bot's folder: its name, and nothing in it. Mounted before the binds — the home may lie inside it.
  const rw = [home, ...(o.rw || []).map((p) => path.resolve(p)), ...(o.socket ? [path.resolve(o.socket)] : [])];
  const c = path.resolve(cwd);
  if (c !== '/' && ![...rw, ...binds].some((b) => under(c, b)) && !under(c, '/tmp')) a.unshift('--tmpfs', c); else if (under(c, '/tmp') && !rw.some((b) => under(c, b))) a.push('--dir', c);
  for (const p of rw) if (fs.existsSync(p)) a.push('--bind', p, p);
  return { cmd: s.bwrap, args: [...a, '--chdir', c, '--', cmd, ...args], cwd: home, sandboxed: true };
}
export const _test = { reset: () => { state = null; }, base };
