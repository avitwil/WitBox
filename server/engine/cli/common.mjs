// What every vendor command-line agent needs from the host: where its program is, a home of its own inside the data
// folder, and an environment that holds nothing of WitBox or of any other provider.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { DATA } from '../../store.mjs';

export const CACHE = path.join(os.homedir(), '.cache', 'witbox-cli');
/** The adapter's program: an explicit override, our own install folder, then PATH. → absolute path or null. */
export function locate(ad) {
  const over = process.env['WITBOX_CLI_' + ad.id.toUpperCase()]; if (over) return fs.existsSync(over) ? over : null;
  if (ad.command) return ad.command().cmd;
  const dirs = [path.join(CACHE, ad.id), path.join(CACHE, ad.id, 'bin'), ...String(process.env.PATH || '').split(':'), path.join(os.homedir(), '.local', 'bin')];
  for (const d of dirs) { if (!d) continue; const f = path.join(d, ad.bin); try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch {} }
  return null;
}
const run = (cmd, args, opts = {}) => new Promise((res) => execFile(cmd, args, { timeout: 15000, maxBuffer: 4e6, ...opts }, (e, out, err) => res({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out || ''), err: String(err || '') })));
export { run as exec };
const vcache = new Map();
/** { path, version } of the installed program, or null. The version is asked once per file (path + mtime). */
export async function installed(ad) {
  const f = locate(ad); if (!f) return null;
  if (ad.command) return { path: f, version: ad.minVersion };
  let key = f; try { key += ':' + fs.statSync(f).mtimeMs; } catch {}
  if (!vcache.has(key)) { const r = await run(f, ['--version'], { env: env(ad, homeOf(ad.id)) }); vcache.set(key, (/(\d+\.\d+\.\d+)/.exec(r.out + r.err) || [])[1] || ''); }
  return { path: f, version: vcache.get(key) };
}
export const older = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); } return false; };

/** The agent's own home: data/cli/<name>, readable by the server's user only. Its sign-in lives here and nowhere else. */
export function homeOf(id) { const d = path.join(DATA, 'cli', id); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); try { fs.chmodSync(d, 0o700); } catch {} return d; }
export const sockDir = () => path.join(DATA, 'cli', 'run');

const PASS = ['LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'all_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS'];
/** The environment an agent runs in: built from nothing — no key, token or setting of the server's own environment. */
export function env(ad, home, extra = {}) {
  const e = { PATH: [...new Set([path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'])].join(':'), HOME: home, USER: os.userInfo().username, LOGNAME: os.userInfo().username, SHELL: '/bin/sh', TERM: 'dumb', NO_COLOR: '1' };
  for (const k of PASS) if (process.env[k]) e[k] = process.env[k];
  return { ...e, ...(ad.env ? ad.env(home) : {}), ...extra };
}
