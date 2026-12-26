// Updates from GitHub releases. The server checks the latest release, and on request replaces its own files with it
// (the same merge-over-the-install the installer does: data/, the shared computer and the voice models are never in
// the package) and restarts. The client apps then update themselves from this server's /downloads, so the GitHub
// release is the single source and the phones and desktops still talk to nothing but this server.
import * as meshdl from './meshdl.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { ROOT, DATA, state, emit } from './store.mjs';
import * as devices from './devices.mjs';
import { guard } from './safe.mjs';
import { readJsonSafe, writeAtomic } from './persist.mjs';
import { keysFor, signedBy } from './release-key.mjs';

const REPO = process.env.WITBOX_REPO || 'avitwil/WitBox';
const KEYS = keysFor(REPO); // a release is taken only when its checksums are signed with one of these (release-key.mjs)
const trusted = () => !KEYS.length || memo.signed === true; // were the checksums in the memo checked against the signature?
const PKG = 'witbox-linux-x86_64.tar.gz';
const WORK = path.join(DATA, 'update');
const MEMO = path.join(DATA, 'update.json');
export const RELEASES = path.join(DATA, 'releases'); // <version>/SHA256SUMS[.sig]: the signed list of each release this server saw
const DOWNLOADS = path.join(ROOT, 'downloads');
const APP_FILES = ['WitBox.apk', 'WitBox-full.apk', 'WitBox-wear.apk', 'WitBox-windows-x64.exe', 'witbox-linux-x86_64',
  'witbox-net-linux-x86_64', 'witbox-net-windows-x64.exe']; // the last two: the desktop app's built-in connection, updated together with the app
export const VERSION = (() => { try { return fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim(); } catch { return 'dev'; } })();

const memo = readJsonSafe(MEMO, { fallback: () => ({}) }); // { latest, notes, url, assets, checkedAt, notified, last:{from,to,at} } — damaged: logged, kept aside, started again
for (const k of ['assets', 'notes', 'last']) if (memo[k] != null && (typeof memo[k] !== 'object' || Array.isArray(memo[k]))) delete memo[k];
for (const k of ['latest', 'url', 'notified']) if (memo[k] != null && typeof memo[k] !== 'string') delete memo[k];
const saveMemo = () => { try { writeAtomic(MEMO, JSON.stringify(memo), { mode: 0o644 }); } catch (e) { console.error('update.json could not be written:', e.message); } };
const job = { phase: 'idle', pct: 0, error: null }; // idle | checking | downloading | verifying | installing | restarting | failed

const nums = (v) => String(v || '').replace(/^v/, '').split(/[.\-+]/).slice(0, 3).map((x) => parseInt(x, 10) || 0);
export const newer = (a, b) => { const x = nums(a), y = nums(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

// Why this copy cannot replace itself, or null when it can.
function blocked() {
  if (process.env.WITBOX_IN_DOCKER === '1') return 'docker'; // a Docker install is updated by pulling the new image (docker compose)
  if (fs.existsSync(path.join(ROOT, '.git'))) return 'dev'; // a development checkout is updated by its owner, never overwritten
  try { fs.accessSync(ROOT, fs.constants.W_OK); fs.accessSync(path.join(ROOT, 'server'), fs.constants.W_OK); } catch { return 'readonly'; }
  return null;
}

const hashes = new Map(); // file -> { key, sha256, size }
function apps() {
  const out = {};
  for (const f of APP_FILES) {
    try {
      const p = path.join(DOWNLOADS, f); const s = fs.statSync(p); const key = s.size + ':' + s.mtimeMs;
      let h = hashes.get(f); if (!h || h.key !== key) { h = { key, size: s.size, sha256: crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') }; hashes.set(f, h); }
      out[f] = { sha256: h.sha256, size: h.size };
    } catch {}
  }
  return out;
}

// Where the watch may fetch its package in the public release, or '' when it must not: only when the release of this
// very version is out AND its checksum list names the same watch package this server serves. A server whose files are
// ahead of (or different from) the public release — a build that is not published yet, a development copy — would
// send the watch to download a file that fails the checksum, and then the package would travel a second time over
// Bluetooth. The release's checksums are in the memo of the last update check; when this version is newer than
// the last one seen there, the check is run again (at most every five minutes) so a fresh release is noticed.
let recheckAt = 0;
function releaseBase() {
  if (!/^\d+\.\d+\.\d+$/.test(VERSION)) return '';
  const local = apps()['WitBox-wear.apk']?.sha256;
  if (local && trusted() && memo.latest === VERSION && memo.assets?.['WitBox-wear.apk']?.sha256 === local) return `https://github.com/${REPO}/releases/download/v${VERSION}/`;
  if (memo.latest !== VERSION && Date.now() - recheckAt > 5 * 60000 && ['idle', 'failed'].includes(job.phase)) { recheckAt = Date.now(); setTimeout(() => check({ quiet: true }).catch(() => {}), 50); }
  return '';
}
export function status() {
  const why = blocked();
  const available = !!memo.latest && newer(memo.latest, VERSION);
  return {
    current: VERSION, latest: memo.latest || null, available, notes: available ? memo.notes?.[state.settings.language === 'en' ? 'en' : 'he'] || memo.notes?.en || '' : '', url: memo.url || '', checkedAt: memo.checkedAt || 0,
    auto: state.settings.updateCheck !== false, canInstall: available && !why && trusted() && !!memo.assets?.[PKG], why: available ? why : null,
    phase: job.phase, pct: job.pct, error: job.error, last: memo.last || null, apps: apps(),
    watchCell: ['always', 'never'].includes(state.settings.watchCell) ? state.settings.watchCell : 'ask', // may the watch use its own mobile data for an update (Settings → Watch)
    release: releaseBase(), // the same files, public: a watch on Wi-Fi or mobile data fetches its update there when it has no connection of its own to this server
  };
}
/** WitMesh's installers in its own latest release, as the last check found them (meshdl.mjs), and its releases page. */
export const meshDownloads = () => meshdl.view(memo.mesh);
const tell = () => emit('update', { update: status() });
const setJob = (phase, pct = 0, error = null) => { job.phase = phase; job.pct = pct; job.error = error; tell(); };

export async function check({ quiet = false } = {}) {
  if (!['idle', 'failed'].includes(job.phase)) return status();
  if (!quiet) setJob('checking');
  try {
    // The release page's redirect and fixed asset addresses, not the GitHub API: the API allows 60 anonymous calls an hour per address.
    const ua = { 'user-agent': 'WitBox/' + VERSION };
    const r = await fetch(`https://github.com/${REPO}/releases/latest`, { redirect: 'manual', headers: ua, signal: AbortSignal.timeout(20000) });
    const tag = /\/releases\/tag\/([^/?#]+)/.exec(r.headers.get('location') || '')?.[1];
    if (!tag) throw new Error('GitHub ' + r.status);
    const latest = decodeURIComponent(tag).replace(/^v/, ''); const base = `https://github.com/${REPO}/releases/download/${tag}/`;
    if (latest !== memo.latest || !memo.assets?.[PKG] || !trusted() || (KEYS.length && /^[\w.-]{1,40}$/.test(latest) && !fs.existsSync(path.join(RELEASES, latest, 'SHA256SUMS.sig')))) {
      const sums = await fetch(base + 'SHA256SUMS', { headers: ua, signal: AbortSignal.timeout(30000) }); if (!sums.ok) throw new Error('GitHub ' + sums.status + ' (checksums)');
      const list = Buffer.from(await sums.arrayBuffer());
      if (KEYS.length) { // the list of checksums has to be the publisher's: everything installed from this release is checked against it
        const sig = await fetch(base + 'SHA256SUMS.sig', { headers: ua, signal: AbortSignal.timeout(30000) });
        if (sig.status === 404) throw new Error('release ' + latest + ' is not signed, so it is not installed');
        if (!sig.ok) throw new Error('GitHub ' + sig.status + ' (signature)');
        const sigText = (await sig.text()).slice(0, 1000);
        if (!signedBy(list, sigText, KEYS)) throw new Error('release ' + latest + ' is not signed with the WitBox release key, so it is not installed');
        // kept for the client apps: the desktop app installs an update from this server only when a signed list names
        // the file, and reads the list here first (index.mjs serves it at /downloads/SHA256SUMS[.sig] for the running version)
        if (/^[\w.-]{1,40}$/.test(latest)) try { const d = path.join(RELEASES, latest); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SHA256SUMS'), list); fs.writeFileSync(path.join(d, 'SHA256SUMS.sig'), sigText); } catch {}
      }
      memo.signed = KEYS.length > 0;
      memo.assets = Object.fromEntries(list.toString('utf8').split('\n').map((l) => l.trim().split(/\s+/)).filter((l) => /^[0-9a-f]{64}$/.test(l[0]) && l[1]).map((l) => [l[1].replace(/^\*/, ''), { url: base + l[1].replace(/^\*/, ''), sha256: l[0] }]));
      memo.notes = {};
      for (const [lang, file] of [['en', 'CHANGELOG.md'], ['he', 'CHANGELOG.he.md']]) try {
        const t = await (await fetch(`https://raw.githubusercontent.com/${REPO}/${tag}/${file}`, { headers: ua, signal: AbortSignal.timeout(20000) })).text();
        const at = t.indexOf('## [' + latest + ']'); if (at >= 0) { const body = t.slice(t.indexOf('\n', at) + 1); const end = body.search(/^## \[/m); memo.notes[lang] = (end < 0 ? body : body.slice(0, end)).trim().slice(0, 6000); }
      } catch {}
    }
    memo.latest = latest; memo.url = `https://github.com/${REPO}/releases/tag/${tag}`;
    // WitMesh's latest release, for the download buttons in Settings → WitMesh; a failure here is not a failed update check
    try { memo.mesh = await meshdl.latest({ ua }); } catch (e) { if (memo.mesh && Date.now() - (memo.mesh.at || 0) > 14 * 86400000) delete memo.mesh; }
    memo.checkedAt = Date.now(); memo.checkError = null;
    if (newer(memo.latest, VERSION) && memo.notified !== memo.latest) {
      memo.notified = memo.latest; const en = state.settings.language === 'en';
      devices.notify({ botId: '', botName: 'WitBox', title: en ? `WitBox ${memo.latest} is available` : `יצאה גרסה ${memo.latest} של WitBox`, body: en ? 'Open WitBox and tap "Update".' : 'פותחים את WitBox ולוחצים על "עדכון".', priority: 'normal', url: '/#/settings/updates' });
    }
    saveMemo(); job.phase = 'idle'; job.error = null;
  } catch (e) { memo.checkedAt = Date.now(); saveMemo(); if (!quiet) { job.phase = 'failed'; job.error = 'check: ' + String(e.message || e); } }
  tell(); return status();
}

const run = (cmd, args, opts = {}) => new Promise((res, rej) => {
  const c = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], ...opts }); let err = '';
  c.stderr.on('data', (d) => { err = (err + d).slice(-2000); }); c.on('error', rej);
  c.on('close', (code) => (code === 0 ? res() : rej(new Error(`${path.basename(cmd)} ${args[0] || ''}: ${err.trim().split('\n').pop() || 'exit ' + code}`))));
});
const same = (a, b) => { try { return fs.readFileSync(a).equals(fs.readFileSync(b)); } catch { return false; } };

export async function install() {
  if (!['idle', 'failed'].includes(job.phase)) return status();
  const s = status(); if (!s.canInstall) { setJob('failed', 0, s.why || 'nothing to install'); return status(); }
  (async () => {
    fs.rmSync(WORK, { recursive: true, force: true }); fs.mkdirSync(path.join(WORK, 'stage'), { recursive: true });
    const pkg = path.join(WORK, PKG), stage = path.join(WORK, 'stage');
    setJob('downloading', 0);
    const want = memo.assets[PKG].sha256;
    // A stalled connection (no bytes for a minute) is dropped and the download started again, three times at most.
    let digest = null;
    for (let attempt = 1; !digest; attempt++) {
      const ac = new AbortController(); let dog; const feed = () => { clearTimeout(dog); dog = setTimeout(() => ac.abort(), 60000); }; feed();
      try {
        const r = await fetch(memo.assets[PKG].url, { signal: ac.signal });
        if (!r.ok || !r.body) throw new Error('download failed (' + r.status + ')');
        const total = Number(r.headers.get('content-length')) || 0; const hash = crypto.createHash('sha256'); let got = 0, shown = -1;
        await new Promise((res, rej) => {
          const out = fs.createWriteStream(pkg); out.on('error', rej).on('finish', res);
          Readable.fromWeb(r.body).on('data', (d) => { feed(); hash.update(d); got += d.length; const pct = total ? Math.min(99, Math.floor(got * 100 / total)) : 0; if (pct !== shown) { shown = pct; job.pct = pct; if (pct % 4 === 0) tell(); } }).on('error', rej).pipe(out);
        });
        digest = hash.digest('hex');
      } catch (e) { if (attempt >= 3) throw new Error(ac.signal.aborted ? 'the download from GitHub stalled' : String(e.message || e)); job.pct = 0; tell(); }
      finally { clearTimeout(dog); }
    }
    setJob('verifying', 100);
    if (digest !== want) throw new Error('the download is corrupted (checksum mismatch)');
    setJob('installing', 0);
    await run('tar', ['-xzf', pkg, '-C', stage, '--strip-components=1']);
    const got_v = fs.readFileSync(path.join(stage, 'VERSION'), 'utf8').trim();
    if (!fs.existsSync(path.join(stage, 'server/index.mjs')) || !newer(got_v, VERSION)) throw new Error('the package is not a newer WitBox (' + got_v + ')');
    // Server modules: rebuilt beside the running ones only when the lock file changed, then swapped in whole.
    const nm = path.join(ROOT, 'server/node_modules'); let fresh = false;
    if (!fs.existsSync(nm) || !same(path.join(stage, 'server/package-lock.json'), path.join(ROOT, 'server/package-lock.json'))) {
      const bin = path.dirname(process.execPath); const npm = fs.existsSync(path.join(bin, 'npm')) ? path.join(bin, 'npm') : 'npm';
      await run(npm, ['ci', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: path.join(stage, 'server'), env: { ...process.env, PATH: bin + ':' + process.env.PATH }, timeout: 20 * 60000 });
      if (!fs.readdirSync(path.join(stage, 'server/node_modules/@anthropic-ai')).some((d) => d.startsWith('claude-agent-sdk'))) throw new Error('the server modules did not install');
      fresh = true;
    }
    job.pct = 60; tell();
    if (fresh) { fs.rmSync(path.join(WORK, 'old_modules'), { recursive: true, force: true }); if (fs.existsSync(nm)) fs.renameSync(nm, path.join(WORK, 'old_modules')); fs.renameSync(path.join(stage, 'server/node_modules'), nm); }
    await run('cp', ['-a', '--remove-destination', stage + '/.', ROOT + '/']);
    for (const f of ['bin/witbox', 'vm/cb', 'vm/pcsh', 'install.sh', ...(() => { try { return fs.readdirSync(path.join(ROOT, 'vm')).filter((x) => x.endsWith('.sh')).map((x) => 'vm/' + x); } catch { return []; } })()]) try { fs.chmodSync(path.join(ROOT, f), 0o755); } catch {}
    memo.last = { from: VERSION, to: got_v, at: Date.now() }; saveMemo();
    fs.rmSync(WORK, { recursive: true, force: true });
    setJob('restarting', 100);
    setTimeout(restart, 900);
  })().catch((e) => { console.error('update failed', e); fs.rmSync(WORK, { recursive: true, force: true }); setJob('failed', 0, String(e.message || e)); });
  return status();
}

// systemd brings the service back by itself (Restart=always); a server started by hand starts its own successor.
// The successor writes to the same log as this server (N18), and waits for this one to finish: it cannot take the
// data folder's lock (persist.mjs) until this process has saved, stopped writing and exited.
/** Where this process's output goes, when that is a file (`witbox start` appends to data/server.log). */
export function logFile() {
  for (const fd of [1, 2]) { try { const p = fs.readlinkSync('/proc/self/fd/' + fd); if (p.startsWith('/') && fs.statSync(p).isFile()) return p; } catch {} }
  return path.join(DATA, 'server.log');
}
export function successorCommand() {
  return { cmd: 'sh', args: ['-c', 'sleep 1; exec "$@"', 'sh', process.execPath, ...process.execArgv, 'index.mjs'], opts: { cwd: path.join(ROOT, 'server'), detached: true, env: { ...process.env, WITBOX_LOCK_WAIT: String(Math.max(90, Number(process.env.WITBOX_LOCK_WAIT) || 0)) } } };
}
export function restart() {
  if (!process.env.INVOCATION_ID) {
    const log = logFile(); let fd = 'ignore'; try { fd = fs.openSync(log, 'a', 0o600); } catch (e) { console.error('the log file could not be opened for the restarted server:', e.message); }
    const s = successorCommand(); spawn(s.cmd, s.args, { ...s.opts, stdio: ['ignore', fd, fd] }).unref();
    if (typeof fd === 'number') try { fs.closeSync(fd); } catch {}
    console.log(`restarting: the new server writes to ${typeof fd === 'number' ? log : '(nowhere)'} and starts when this one has stopped`);
  }
  process.kill(process.pid, 'SIGTERM');
}

export function start() {
  const tick = guard('update check', () => { if (state.settings.updateCheck !== false) check({ quiet: true }).catch(() => {}); });
  setTimeout(tick, 25000); setInterval(tick, 6 * 3600000).unref?.();
}
