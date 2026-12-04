// The built-in network: with NET_MODE=builtin in data/config.env the server itself runs witbox-net (net/), a small
// program that joins the owner's tailnet on its own (Tailscale's tsnet, no system Tailscale) and forwards tailnet
// HTTPS to the server's private unix socket with the caller's verified identity — the job `tailscale serve` does in
// the default mode (NET_MODE=system), where nothing here starts. This file only supervises that program and reports
// what it says in its status file; it opens no port and takes no part in the traffic.
// What keeps authorized() (index.mjs) honest with the sidecar in front: every request it forwards carries
// X-Forwarded-For (its own; the client's is discarded, and headers named in Connection are removed before it is
// set), so no tailnet peer can pass for a local request; every client-sent Tailscale-* header is removed and the
// login is set from WhoIs alone; a tagged node gets no login and is refused by the server.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, DATA, CONFIG, emit, state } from './store.mjs';
const en = () => state.settings?.language === 'en';
const SYSTEM_NET = () => new Error(en() ? 'the network is run by the system Tailscale' : 'את הרשת מפעיל ה-Tailscale של המערכת');
import { guard } from './safe.mjs';

const cfg = (k) => process.env[k] || CONFIG[k] || '';
export const MODE = cfg('NET_MODE').toLowerCase() === 'builtin' ? 'builtin' : 'system';
const DIR = path.join(DATA, 'net'), STATUS = path.join(DIR, 'status.json'), SOCK = path.join(DATA, 'server.sock');
const HOSTNAME = (cfg('NET_HOSTNAME').toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '').slice(0, 63)) || 'witbox';
const ARCH = { x64: 'x86_64', arm64: 'aarch64' }[process.arch] || process.arch;
const binary = () => [cfg('NET_BIN'), path.join(ROOT, 'runtime', 'witbox-net'), path.join(ROOT, 'runtime', `witbox-net-linux-${ARCH}`), path.join(ROOT, 'downloads', `witbox-net-linux-${ARCH}`)].find((f) => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } }) || null;

let noLinkSince = 0;
let child = null, file = null, fault = '', stopping = false, timer = null, poll = null, tries = 0, upAt = 0, last = '', onOwner = null;
const shown = new Set(); // login links already written to the log: each is logged once, whatever the sidecar repeats
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const log = (s) => console.log('[net] ' + s);

/** What the app shows: { mode, state, authUrl, hostname, dnsName, tailnetIPs, httpsReady, certDomains, keyExpiry, error, url, … } */
export function status() {
  if (MODE !== 'builtin') return { mode: 'system', state: 'system', authUrl: '', hostname: '', dnsName: '', tailnetIPs: [], httpsReady: false, certDomains: [], keyExpiry: '', error: '', url: '' };
  const s = child && file && file.pid === child.pid ? file : null; // the file means something only while its writer lives
  const state = s?.state || (fault && !child ? 'error' : stopping ? 'stopped' : 'starting');
  const o = { mode: 'builtin', state, authUrl: state === 'needs-login' ? s.authUrl || '' : '', hostname: s?.hostname || HOSTNAME, dnsName: s?.dnsName || '', tailnetIPs: s?.tailnetIPs || [], httpsReady: !!s?.httpsReady, certDomains: s?.certDomains || [],
    keyExpiry: s?.keyExpiry || '', error: s?.error || (child ? '' : fault), magicDNS: !!s?.magicDNS, httpFallback: !!s?.httpFallback, waitingApproval: s?.backendState === 'NeedsMachineAuth', ownerLogin: s?.ownerLogin || '' };
  // "Sign-in needed" without a link, for more than a moment, means the Tailscale service itself cannot be reached (no
  // internet, a firewall, a wrong control-server address): said in words, instead of a sign-in screen with nothing on it.
  if (state === 'needs-login' && !o.authUrl && !o.error) { noLinkSince ||= Date.now(); if (Date.now() - noLinkSince > 20000) { o.unreachable = true; o.error = 'Cannot reach the Tailscale service to get a sign-in link. Check this computer\'s internet connection (and the control server address, if one was set). It is tried again by itself.'; } } else noLinkSince = 0;
  // the address to open WitBox at: HTTPS once the certificate is there; plain HTTP only in the fallback mode
  o.url = state === 'running' && o.dnsName ? (o.httpsReady ? 'https://' + o.dnsName : o.httpFallback ? 'http://' + o.dnsName : '') : '';
  return o;
}

function read() {
  let j = null; try { j = JSON.parse(fs.readFileSync(STATUS, 'utf8')); } catch {} // half-written or not there yet: next time
  if (j) file = j;
  const now = JSON.stringify(status()); if (now === last) return; last = now;
  const s = JSON.parse(now); emit('net', { net: s });
  if (s.state === 'running' && s.ownerLogin) onOwner?.(s.ownerLogin);
}

// The sidecar's log lands in the server's log, except that a login link is a secret for as long as it is valid
// (whoever opens it first decides which tailnet this server joins): it is written once, and after that only named.
function relay(stream) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0;) { const l = buf.slice(0, i).trimEnd(); buf = buf.slice(i + 1); if (!l) continue;
    const u = (/https?:\/\/\S+/.exec(l) || [])[0];
    if (u && (/\/(a|register)\/|[?&](key|auth)/i.test(u) || /authenticat|log ?in|visit/i.test(l))) { if (shown.has(u)) continue; shown.add(u); if (shown.size > 1) { log('a new login link is ready: run `witbox net`'); continue; } }
    log(l.replace(/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d /, '')); } });
}

function run() {
  timer = null; if (stopping || child) return;
  const bin = binary();
  if (!bin) { fault = en() ? 'witbox-net is not installed (looked in runtime/ and downloads/; NET_BIN names another place)' : 'witbox-net אינו מותקן (חיפשתי ב-runtime/ וב-downloads/; NET_BIN מצביע על מקום אחר)'; log(fault); last = ''; read(); return; } // nothing to retry: a file has to appear
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 }); fs.chmodSync(DIR, 0o700);
  // a sidecar left behind by a server that was killed outright still holds the node: it must go before a new one starts
  try { const old = JSON.parse(fs.readFileSync(STATUS, 'utf8')).pid; if (old && alive(old) && fs.readFileSync(`/proc/${old}/cmdline`, 'utf8').includes(DIR)) { log('stopping a sidecar left from an earlier run (pid ' + old + ')'); process.kill(old, 'SIGTERM'); for (let i = 0; i < 50 && alive(old); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); if (alive(old)) process.kill(old, 'SIGKILL'); } } catch {}
  try { fs.unlinkSync(STATUS); } catch {}
  file = null;
  const args = ['--dir', DIR, '--socket', SOCK, '--status-file', STATUS, '--hostname', HOSTNAME];
  if (cfg('NET_CONTROL_URL')) args.push('--control-url', cfg('NET_CONTROL_URL')); // a self-hosted control server (Headscale); the tests
  if (cfg('NET_HTTP_FALLBACK') === '1') args.push('--http-fallback');
  // its own process group, and an environment with nothing of the server's in it (an auth key, if the installer set
  // one, travels in the environment and not on the command line, where `ps` would show it)
  const env = { PATH: '/usr/bin:/bin', HOME: DIR, ...(cfg('NET_AUTHKEY') ? { WITBOX_NET_AUTHKEY: cfg('NET_AUTHKEY') } : {}) };
  for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'TZ']) if (process.env[k]) env[k] = process.env[k];
  const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env, cwd: DIR });
  child = p; upAt = Date.now(); fault = '';
  relay(p.stdout); relay(p.stderr);
  p.on('error', (e) => { fault = (en() ? 'witbox-net could not start: ' : 'witbox-net לא הצליח לעלות: ') + e.message; });
  p.on('close', (code, sig) => {
    if (child !== p) return; child = null;
    if (!stopping) {
      fault = file?.pid === p.pid && file.state === 'error' && file.error ? file.error : fault || `witbox-net ended (${sig || 'exit ' + code})`;
      if (Date.now() - upAt > 60000) tries = 0;
      const wait = [1000, 2000, 5000, 10000, 30000][Math.min(tries++, 4)];
      log(`the sidecar ended (${sig || 'exit ' + code}); starting it again in ${wait / 1000} s`);
      timer = setTimeout(run, wait);
    }
    last = ''; read();
  });
  log(`sidecar started (pid ${p.pid}, node name ${HOSTNAME})`);
}

/** Stop the sidecar and wait until it is gone (asked first; it closes its listeners within a few seconds). */
async function halt() {
  clearTimeout(timer); timer = null;
  const p = child; if (!p) return;
  const gone = new Promise((r) => p.once('close', r));
  try { process.kill(-p.pid, 'SIGTERM'); } catch {}
  const t = setTimeout(() => { try { process.kill(-p.pid, 'SIGKILL'); } catch {} }, 10000);
  await gone; clearTimeout(t);
}

/** Called once the server listens on its socket. ownerSeen(login): the user the node was signed in as. */
export function start({ ownerSeen } = {}) {
  if (MODE !== 'builtin') return;
  onOwner = ownerSeen || null;
  process.on('exit', () => { stopping = true; if (child) { try { process.kill(-child.pid, 'SIGTERM'); } catch {} } });
  poll = setInterval(guard('network status', read), 1000); poll.unref?.();
  run();
}
export async function restart() { if (MODE !== 'builtin') throw SYSTEM_NET(); stopping = true; await halt(); stopping = false; tries = 0; fault = ''; run(); last = ''; read(); return status(); }
/** Leave the tailnet: the node's keys are deleted, so the next start asks for a new login. */
export async function logout() {
  if (MODE !== 'builtin') throw SYSTEM_NET();
  stopping = true; await halt();
  fs.rmSync(DIR, { recursive: true, force: true }); file = null; shown.clear(); log('the node\'s keys were deleted; a new login is needed');
  stopping = false; tries = 0; fault = ''; run(); last = ''; read(); return status();
}
export const refresh = () => { last = ''; read(); return status(); };
