// The bots' computers as containers (rootless podman) — the backend for hosts that cannot run the virtual machine of
// vm.mjs. Same exported names and return shapes as vm.mjs, so the rest of the server can use either one.
// One container per bot (witbox-bot-<botId>) from the image built by vm/container/build.sh: its own XFCE desktop on
// an Xvfb screen inside the container, driven with xdotool / ImageMagick / xclip through "podman exec", watched through
// x11vnc on a unix socket (no TCP port anywhere). The Linux user inside is always "bot" (uid 1000, mapped to the
// server's own user); bot.pcUser stays the per-bot name vm.mjs uses, only as the handle callers pass to pcExec.
import { spawn, execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import crypto from 'node:crypto';
import { DATA, ROOT, CONFIG, state, save, emit, botDir, shareDir } from './store.mjs';

export const BACKEND = 'containers';
const NA = (what) => { throw new Error(`${what} is not available with containers (each bot has its own small computer; there is no shared machine)`); };
const num = (v, d) => (Number(v) > 0 ? Number(v) : d);
// Limits are per bot here (in vm.mjs they are the size of the one shared machine).
export const VM_CPUS = num(CONFIG.CONTAINER_CPUS, 2), VM_RAM_GB = num(CONFIG.CONTAINER_MEM_GB, 4);
const PIDS = num(CONFIG.CONTAINER_PIDS, 4096), SHM_MB = num(CONFIG.CONTAINER_SHM_MB, 1024);
export const IMAGE = CONFIG.CONTAINER_IMAGE || process.env.WITBOX_IMAGE || 'localhost/witbox-desktop:latest';
const SECCOMP = path.join(ROOT, 'vm', 'container', 'seccomp-chrome.json');
const HOMES = CONFIG.CONTAINER_HOMES || ''; // a folder for bind-mounted home folders; empty = one named volume per bot
// One private folder per bot for its VNC socket. A unix socket's path is limited to about 100 characters: set CONTAINER_RUN_DIR when the data folder's path is long.
const RUN_DIR = CONFIG.CONTAINER_RUN_DIR || process.env.WITBOX_RUN_DIR || path.join(DATA, 'containers');
export const ADMIN_USER = 'bot', OS_NAME = 'Ubuntu 24.04 (container)';
// The chat sidebar reaches the desk channel (desk.mjs, host loopback) at the container's OWN loopback: pasta forwards
// exactly that one port to the host (-T), and nothing else on the host's loopback is reachable from a container.
export const DESK_PORT = Number(process.env.WITBOX_DESK_PORT || CONFIG.WITBOX_DESK_PORT) || 47810, DESK_HOST = '127.0.0.1';
// Same screen as vm.mjs: drawn at 1920x1200 (150%), the bot works from pictures scaled down to BW x BH.
const W = Number(CONFIG.DESKTOP_WIDTH) || 1920, H = Number(CONFIG.DESKTOP_HEIGHT) || 1200;
const BW = Math.min(W, 1280), BH = Math.round(H * BW / W), SX = W / BW;
const HOME = '/home/bot';

export function run(cmd, args, { input, timeout = 60000, env, maxBuffer = 32 * 1024 * 1024, encoding = 'utf8' } = {}) {
  return new Promise((resolve) => {
    const c = execFile(cmd, args, { timeout, env: { ...process.env, ...(env || {}) }, maxBuffer, encoding }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr, err });
    });
    if (input != null) { c.stdin.on('error', () => {}); c.stdin.write(input); c.stdin.end(); }
  });
}
const pm = (args, o) => run('podman', args, o);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// ---- the server is not the containers' to reach ----------------------------------------------------------------------
// pasta gives a container the internet through the server's own network stack, so every address the server has (its
// tailnet address above all: there `tailscale serve` takes a connection from this machine for the owner and signs it
// with the owner's login) is one connect away. After each start the server loads a small firewall into the container's
// network namespace from outside (the host's nft, entered through the container's process); nothing inside can remove
// it: no container has CAP_NET_ADMIN, root inside included. Loaded again when the server's addresses change.
// pasta also hands every container a link-local alias of this machine (169.254.1.2, host.containers.internal), which
// it turns into the machine's own address outside the container, where no rule on the real addresses sees it; and on a
// cloud machine the provider's metadata service is link-local too. So all of 169.254.0.0/16 is closed, except DNS
// (pasta's resolver is 169.254.1.1).
const LINK_LOCAL = '  ip daddr 169.254.1.2 reject\n  ip daddr 169.254.0.0/16 meta l4proto { tcp, udp } th dport 53 accept\n  ip daddr 169.254.0.0/16 reject\n';
function serverAddrs() {
  const all = [];
  try { for (const m of execFileSync('ip', ['-o', 'addr', 'show'], { encoding: 'utf8', timeout: 5000 }).matchAll(/\binet6? ([0-9a-fA-F:.]+)\//g)) all.push(m[1]); } catch {}
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) all.push(String(a.address || '').split('%')[0]);
  return [...new Set(all.filter((ip) => net.isIP(ip) && !/^fe80:/i.test(ip) && !/^127\./.test(ip) && ip !== '::1'))].sort();
}
const NFT = ['/usr/sbin/nft', '/sbin/nft', '/usr/bin/nft'].find((f) => fs.existsSync(f)) || 'nft'; // a service's PATH often has no sbin
const fenced = new Map(); // container name → the list it was fenced with
let fenceWarned = false;
export async function fence(name, { force = false } = {}) {
  const list = serverAddrs(), key = list.join(' ');
  if (!force && fenced.get(name) === key) return true;
  const pid = ((await pm(['inspect', '-f', '{{.State.Pid}}', name], { timeout: 15000 })).stdout || '').trim();
  if (!/^[1-9]\d*$/.test(pid)) return false;
  const v4 = list.filter((a) => net.isIPv4(a)), v6 = list.filter((a) => net.isIPv6(a));
  const rules = `table inet witbox_host\ndelete table inet witbox_host\ntable inet witbox_host {\n chain out {\n  type filter hook output priority 0; policy accept;\n${v4.length ? `  ip daddr { ${v4.join(', ')} } reject\n` : ''}${v6.length ? `  ip6 daddr { ${v6.join(', ')} } reject\n` : ''}${LINK_LOCAL} }\n}\n`;
  // rootless: through podman's user namespace into the container's; as root (a rootful podman): straight in
  let r = await pm(['unshare', 'nsenter', '-U', '-n', '-t', pid, NFT, '-f', '-'], { timeout: 20000, input: rules });
  if (r.code !== 0) r = await run('nsenter', ['-n', '-t', pid, NFT, '-f', '-'], { timeout: 20000, input: rules });
  if (r.code !== 0) { if (!fenceWarned) { fenceWarned = true; console.error('WARNING: the firewall that keeps the bots\' computers off this server\'s own addresses could not be loaded (is nftables installed?):', (r.stderr || String(r.err?.message || '')).trim().slice(-200)); } return false; }
  fenced.set(name, key); return true;
}
setInterval(async () => { for (const name of [...fenced.keys()]) { try { if (!(await fence(name))) fenced.delete(name); } catch {} } }, 5 * 60000).unref();
const shq = (v) => "'" + String(v).replace(/'/g, "'\\''") + "'";
const safeId = (id) => { if (!/^[A-Za-z0-9_-]{1,40}$/.test(String(id)) || id === 'admin') throw new Error('bad bot id'); return id; };
export const containerName = (id) => 'witbox-bot-' + safeId(id);
const volName = (id) => 'witbox-home-' + safeId(id);
const runDir = (id) => path.join(RUN_DIR, safeId(id));
const vncSock = (id) => path.join(runDir(id), 'vnc.sock');
const mkRun = (id) => { fs.mkdirSync(runDir(id), { recursive: true, mode: 0o700 }); fs.chmodSync(RUN_DIR, 0o700); fs.chmodSync(runDir(id), 0o700); };
const cstate = async (id) => { const r = await pm(['inspect', '--type', 'container', '-f', '{{.State.Status}}', containerName(id)], { timeout: 20000 }); return r.code === 0 ? r.stdout.trim() : 'absent'; };
// one thing at a time per bot (create / start / reset / remove)
const locks = new Map();
const locked = (id, fn) => { const p = (locks.get(id) || Promise.resolve()).catch(() => {}).then(fn); locks.set(id, p); p.catch(() => {}).finally(() => { if (locks.get(id) === p) locks.delete(id); }); return p; };
// Run a program inside a bot's container: as "bot" on its desktop, or as root of that container only.
const cx = (id, args, { root = false, ...o } = {}) => pm(['exec', ...(o.input != null ? ['-i'] : []), '--user', root ? '0' : 'bot', '--workdir', root ? '/' : HOME, '-e', 'DISPLAY=:0', containerName(id), ...args], o);

// ---- status of the backend -----------------------------------------------------------------------------------------
let info = null; // what this host's podman can do; asked once
async function podmanInfo() {
  if (info) return info;
  const r = await pm(['info', '--format', '{{.Host.Security.Rootless}} {{json .Host.CgroupControllers}}'], { timeout: 30000 });
  if (r.code !== 0) return { ok: false, error: r.err?.code === 'ENOENT' ? 'podman is not installed' : 'podman does not work: ' + (r.stderr || '').trim().slice(-200) };
  const [rootless, ctl] = r.stdout.trim().split(' ');
  let controllers = []; try { controllers = JSON.parse(ctl) || []; } catch {}
  return (info = { ok: true, rootless: rootless === 'true', controllers });
}
let vmCache = { t: 0, v: null }, pcChecked = false;
export async function vmStatus() {
  if (Date.now() - vmCache.t < 4000 && vmCache.v) return vmCache.v;
  const pi = await podmanInfo();
  const [img, ps] = pi.ok ? await Promise.all([pm(['image', 'exists', IMAGE], { timeout: 20000 }), pm(['ps', '--filter', 'label=witbox.bot', '--format', '{{.Names}}'], { timeout: 20000 })]) : [{ code: 1 }, { stdout: '' }];
  const containers = (ps.stdout || '').split('\n').filter(Boolean).length;
  const ready = pi.ok && img.code === 0 && fs.existsSync(SECCOMP);
  vmCache = { t: Date.now(), v: { running: ready, rdp: false, ssh: false, ready, cpus: VM_CPUS, memGb: VM_RAM_GB, os: OS_NAME, backend: BACKEND, containers, ...(ready ? {} : { problem: !pi.ok ? pi.error : img.code !== 0 ? `The image ${IMAGE} is not built yet (vm/container/build.sh)` : 'vm/container/seccomp-chrome.json is missing' }) } };
  if (ready && !pcChecked) { pcChecked = true; health({ force: true }).then((h) => { if (!h.ok) console.log('bots\' computers health:', h.problems.join('; ')); }).catch(() => {}); }
  return vmCache.v;
}
// Nothing to boot: a container starts when its bot needs it. Kept for the callers of vm.mjs.
export async function vmStart() { vmCache.t = 0; const s = await vmStatus(); if (!s.ready) throw new Error(s.problem); }
export const scpArgs = () => NA('Copying with scp (use copyFile)');

// The image is the "setup" of every bot's computer. force = build it again (new Chrome, changed desktop files); the
// containers that exist keep running on the old image until they are reset.
let building = null;
export function buildImage() {
  return (building ||= run(path.join(ROOT, 'vm', 'container', 'build.sh'), [], { timeout: 60 * 60000 }).then((r) => { vmCache.t = 0; return { ok: r.code === 0, log: (r.stdout + r.stderr).slice(-2000) }; }).finally(() => { building = null; }));
}
export async function ensurePcSetup({ force = false } = {}) {
  try {
    vmCache.t = 0;
    if (!force && (await vmStatus()).ready) return { ok: true, changed: false };
    const pi = await podmanInfo(); if (!pi.ok) return { ok: false, changed: false, error: pi.error };
    const b = await buildImage();
    return b.ok ? { ok: true, changed: true } : { ok: false, changed: false, error: 'building the image failed: ' + b.log.slice(-300) };
  } catch (e) { return { ok: false, changed: false, error: e.message }; }
}

// ---- one container per bot -----------------------------------------------------------------------------------------
function createArgs(bot) {
  const id = bot.id, share = shareDir(id);
  for (const d of ['user-files', 'projects', 'sessions']) fs.mkdirSync(path.join(share, d), { recursive: true });
  if (vncSock(id).length > 100) throw new Error('the path of the VNC socket is too long (' + vncSock(id) + '); set CONTAINER_RUN_DIR to a short folder');
  mkRun(id);
  let home = volName(id);
  if (HOMES) { home = path.join(path.resolve(HOMES), id); for (const d of ['', 'witbox', 'witbox/user-files', 'witbox/projects', 'witbox/sessions']) fs.mkdirSync(path.join(home, d), { recursive: true, mode: 0o700 }); }
  return ['create', '--name', containerName(id), '--hostname', 'witbox-pc', '--label', 'witbox.bot=' + id, '--init', '--tz=local', '--stop-timeout', '5',
    '--userns=keep-id:uid=1000,gid=1000',                      // "bot" inside = the server's user outside; root inside = an unprivileged sub-uid
    '--security-opt', 'seccomp=' + SECCOMP,                    // Chrome's own sandbox needs user namespaces; never unconfined
    '--network', `pasta:-T,${DESK_PORT}`,                      // internet through NAT; of the host's loopback only the desk channel
    '--shm-size', SHM_MB + 'm', '--memory', VM_RAM_GB + 'g', '--pids-limit', String(PIDS),
    ...(info?.controllers.includes('cpu') ? ['--cpus', String(VM_CPUS)] : []), // rootless: only when systemd delegates the cpu controller to the user
    '-e', `WITBOX_SCREEN=${W}x${H}`,
    '-v', `${home}:${HOME}`, '-v', `${runDir(id)}:/run/witbox`,
    '-v', `${path.join(share, 'user-files')}:${HOME}/witbox/user-files`, '-v', `${path.join(share, 'projects')}:${HOME}/witbox/projects`, '-v', `${path.join(share, 'sessions')}:${HOME}/witbox/sessions:ro`,
    ...ownerShareArgs(id), // only after the owner created a folder to share with the bots (My computer); closed by default
    IMAGE];
}
async function ensureContainer(bot) {
  let st = await cstate(bot.id);
  if (st !== 'absent') return st;
  const s = await vmStatus(); if (!s.ready) throw new Error('The bots\' computers are not ready: ' + s.problem);
  const r = await pm(createArgs(bot), { timeout: 120000 });
  if (r.code !== 0) throw new Error('failed to create the bot\'s computer: ' + (r.stderr || '').trim().slice(-300));
  bot.pcSudoApplied = false; save();
  return 'created';
}
async function startContainer(bot) {
  const st = await ensureContainer(bot);
  if (st === 'running') { await fence(containerName(bot.id)); return; } // one that outlived a restart of the server gets its firewall again
  mkRun(bot.id); try { fs.rmSync(vncSock(bot.id), { force: true }); } catch {} // the mounted folder must exist; a socket left by a killed container is not the new one
  if (st === 'paused') await pm(['unpause', containerName(bot.id)]);
  else { const r = await pm(['start', containerName(bot.id)], { timeout: 120000 }); if (r.code !== 0) throw new Error('the bot\'s computer did not start: ' + (r.stderr || '').trim().slice(-300)); }
  vmCache.t = 0; await fence(containerName(bot.id), { force: true });
  for (let i = 0; i < 150; i++) { // the X screen and the VNC socket: normally within a second or two
    if (fs.existsSync(vncSock(bot.id)) && (await cx(bot.id, ['test', '-S', '/tmp/.X11-unix/X0'], { timeout: 10000 })).code === 0) return;
    if (i % 10 === 9 && (await cstate(bot.id)) !== 'running') throw new Error('the bot\'s computer stopped right after starting');
    await sleep(200);
  }
  throw new Error('the desktop of the bot\'s computer did not come up');
}

// The sudo switch: root inside this bot's own container only (an unprivileged sub-uid on the host).
async function applySudo(bot) {
  const want = !!bot.pcSudo;
  if (bot.pcSudoApplied === want) return;
  const r = await cx(bot.id, ['sh', '-c', want ? "echo 'bot ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/bot && chmod 440 /etc/sudoers.d/bot && echo ok" : 'rm -f /etc/sudoers.d/bot && echo ok'], { root: true, timeout: 20000 });
  if (!r.stdout.includes('ok')) throw new Error('failed to set administrator rights on the bot\'s computer: ' + (r.stderr || r.stdout));
  bot.pcSudoApplied = want; save();
}
// Makes sure the bot has its computer (created, not necessarily running) and that the sudo switch is applied to it.
export function ensurePcUser(bot) {
  return locked(bot.id, async () => {
    if (!bot.pcUser) { bot.pcUser = 'bot_' + bot.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10).toLowerCase(); save(); }
    if ((await ensureContainer(bot)) === 'running') await applySudo(bot);
  });
}
const byUser = (user) => state.bots.find((b) => b.pcUser === user);
export const pcOn = async (bot) => (await cstate(bot.id)) === 'running';
// For Settings → Computer: every bot's computer that exists — on or off, its memory, and whether it was created from an image older than the current one.
export async function pcList() {
  const [ps, st, img] = await Promise.all([pm(['ps', '-a', '--filter', 'label=witbox.bot', '--format', '{{index .Labels "witbox.bot"}} {{.State}} {{.ImageID}}'], { timeout: 20000 }), pm(['stats', '--no-stream', '--format', '{{.Name}} {{.MemUsageBytes}}'], { timeout: 20000 }), pm(['image', 'inspect', '-f', '{{.Id}}', IMAGE], { timeout: 20000 })]);
  const mem = new Map(st.stdout.split('\n').map((l) => l.trim().split(/\s+/)).filter((p) => p[0]?.startsWith('witbox-bot-')).map((p) => { const x = /^([\d.]+)([kKMGT]?)i?B$/.exec(p[1] || ''); return [p[0].slice(11), x ? Math.round(Number(x[1]) * ({ '': 1 / 1048576, k: 1 / 1024, K: 1 / 1024, M: 1, G: 1024, T: 1048576 })[x[2]]) : null]; }));
  const cur = img.stdout.trim();
  return ps.stdout.split('\n').filter(Boolean).map((l) => { const [id, state, image] = l.trim().split(/\s+/); return { id, state: state === 'running' ? 'running' : 'off', memMb: mem.get(id) ?? null, stale: !!cur && !!image && !cur.startsWith(image) && !image.startsWith(cur) }; });
}

// Run a bash script inside a bot's computer. {user: bot.pcUser} -> as the bot, on its desktop (starts the computer when
// it is off); {bot} without user -> as root of that bot's container. There is no machine-wide administrator.
export async function pcExec(script, { user = null, bot = null, timeout = 120000 } = {}) {
  const b = bot || (user && byUser(user));
  if (!b) NA('Running a command as the administrator of a shared computer');
  if ((await cstate(b.id)) !== 'running') await ensureDesktop(b);
  const asRoot = !user, secs = Math.ceil(timeout / 1000);
  const pre = asRoot ? 'export DEBIAN_FRONTEND=noninteractive\n' : 'export DISPLAY=:0 XDG_RUNTIME_DIR=/run/user/1000; cd "$HOME"\n';
  // "timeout" inside as well: stopping the podman client does not stop what it started in the container
  const r = await cx(b.id, ['timeout', '-k', '5', String(secs), 'bash', '-s'], { root: asRoot, timeout: timeout + 8000, input: pre + script + '\n' });
  return { code: r.code, stdout: r.stdout, stderr: r.stderr || '' };
}

// Copy one file between the host and a bot's computer, as the bot user (what scp does with the virtual machine).
export async function copyFile(bot, direction, pcPath, local) {
  if ((await cstate(bot.id)) !== 'running') await ensureDesktop(bot);
  const from = direction === 'from_pc';
  return new Promise((resolve) => {
    const c = spawn('podman', ['exec', '-i', '--user', 'bot', '--workdir', HOME, containerName(bot.id), 'sh', '-c', from ? 'cat -- "$1"' : 'cat > "$1"', 'sh', pcPath], { stdio: ['pipe', 'pipe', 'pipe'] });
    let err = ''; c.stderr.on('data', (d) => { err = (err + d).slice(-500); }); c.on('error', (e) => resolve({ code: 1, stderr: e.message }));
    const tmp = from ? local + '.part' + process.pid : null;
    if (from) { c.stdin.end(); c.stdout.pipe(fs.createWriteStream(tmp)); } else { c.stdin.on('error', () => {}); fs.createReadStream(local).on('error', (e) => { err = e.message; c.kill(); }).pipe(c.stdin); c.stdout.resume(); }
    c.on('close', (code) => { if (from) { try { code === 0 ? fs.renameSync(tmp, local) : fs.rmSync(tmp, { force: true }); } catch (e) { code = 1; err = e.message; } } resolve({ code: code ?? 1, stderr: err.trim() }); });
  });
}

// ---- health ----------------------------------------------------------------------------------------------------------
// Same sentences as vm.mjs. Checked in a throw-away container of the same image and network, so it does not depend on
// any bot's computer being on (and proves that a container can start at all).
const HEALTH_SH = `
p() { echo "P:$*"; }
dns=0; for h in www.google.com github.com pypi.org; do timeout 4 getent ahostsv4 $h >/dev/null 2>&1 && { dns=1; break; }; done
if [ $dns = 0 ]; then
  if timeout 8 curl -sk -o /dev/null -m 6 https://1.1.1.1; then p "Web addresses do not resolve in the bots' computers (DNS lookup failed), although the internet is reachable by IP address"
  else p "No internet access from the bots' computers (DNS lookup failed and no connection to the internet)"; fi
elif ! timeout 12 curl -sS -o /dev/null -m 10 https://www.google.com/generate_204 2>/dev/null; then p "No internet access from the bots' computers (an HTTPS request to www.google.com failed)"; fi
if ! command -v google-chrome >/dev/null; then p "Google Chrome is not installed in the bots' computers"
elif ! timeout 20 google-chrome --version >/dev/null 2>&1; then p "Google Chrome is installed in the bots' computers but does not start (google-chrome --version failed)"; fi
for t in python3 node git; do command -v $t >/dev/null || p "$t is not installed in the bots' computers"; done
free=$(df -Pm / | awk 'NR==2 {print $4}'); [ "$free" -ge 2048 ] 2>/dev/null || p "The server is almost out of disk space for the bots' computers (only $free MB free)"
echo HEALTH-DONE`;
let lastH = null, lastReal = 0, hRun = null;
export const lastHealth = () => lastH;
export function health({ force = false } = {}) {
  if (!force && lastH && Date.now() - lastReal < 10 * 60000) return Promise.resolve(lastH);
  if (hRun) return hRun;
  const done = (problems, real) => { lastReal = real ? Date.now() : 0; return (lastH = { ok: !problems.length, checkedAt: Date.now(), problems }); };
  hRun = (async () => {
    try {
      const s = await vmStatus();
      if (!s.ready) return done([s.problem], false);
      const r = await pm(['run', '--rm', '-i', '--network', 'pasta', '--security-opt', 'seccomp=' + SECCOMP, '--userns=keep-id:uid=1000,gid=1000', '--entrypoint', 'bash', IMAGE, '-s'], { timeout: 90000, input: HEALTH_SH });
      if (!r.stdout.includes('HEALTH-DONE')) return done(['A bot\'s computer could not be started for the health check: ' + (r.stderr || '').trim().slice(-200)], false);
      const problems = r.stdout.split('\n').filter((l) => l.startsWith('P:')).map((l) => l.slice(2).trim());
      if (!info.rootless && process.env.WITBOX_IN_DOCKER !== '1') problems.push('podman runs as root here; the bots\' computers are meant to run with rootless podman'); // in the Docker install root podman is the design: the bots' ids are mapped away from the server's
      return done(problems, true);
    } catch (e) { return done(['The health check of the bots\' computers failed: ' + e.message], false); }
    finally { hRun = null; }
  })();
  return hRun;
}

// ---- the bot's shared folder -----------------------------------------------------------------------------------------
// data/pcshare/<botId>/{user-files,projects,sessions} is mounted straight into that bot's container (and no other) when
// the container is created; "bot" inside is the server's user outside, so no bindfs is needed. Here: the desktop shortcuts.
const SHARE_NAMES = () => (state.settings.language === 'en' ? ['User files', 'Projects', 'Claude Code sessions'] : ['קבצי משתמש', 'פרויקטים', 'סשנים של Claude Code']);
const shared = new Map(); // botId -> last time the shortcuts were verified
export async function ensureShare(bot) {
  if (!bot.pcUser || bot.id === 'admin') return false;
  if (Date.now() - (shared.get(bot.id) || 0) < 5 * 60000) return true;
  if ((await cstate(bot.id)) !== 'running') return false;
  const [n1, n2, n3] = SHARE_NAMES();
  const r = await cx(bot.id, ['sh', '-c', `mountpoint -q ~/witbox/projects || { echo noshare; exit 0; }; mkdir -p ~/Desktop && ln -sfn ~/witbox/user-files ~/Desktop/${shq(n1)} && ln -sfn ~/witbox/projects ~/Desktop/${shq(n2)} && ln -sfn ~/witbox/sessions ~/Desktop/${shq(n3)} && echo shareok`], { timeout: 20000 });
  const ok = r.stdout.includes('shareok');
  if (ok) shared.set(bot.id, Date.now()); else { shared.delete(bot.id); console.error('shared folder', bot.id, (r.stdout + r.stderr).trim().slice(-300)); }
  return ok;
}
export const forgetShares = () => shared.clear();
export const sharePath = (bot) => ({ host: shareDir(bot.id), pc: HOME + '/witbox' });

const rmContainer = async (id) => { await pm(['rm', '-f', '-t', '3', containerName(id)], { timeout: 60000 }); vmCache.t = 0; };
const rmHome = async (id) => {
  if (HOMES) fs.rmSync(path.join(path.resolve(HOMES), safeId(id)), { recursive: true, force: true }); // the shared folders are mounts of a container that no longer exists
  else await pm(['volume', 'rm', '-f', volName(id)], { timeout: 60000 });
};
// The bot is deleted: its computer and its home folder go; the shared folder on the server is not touched here.
export function removePcUser(bot) {
  return locked(bot.id, async () => {
    stopDesktop(bot.id); shared.delete(bot.id);
    await rmContainer(bot.id); await rmHome(bot.id);
    fs.rmSync(runDir(bot.id), { recursive: true, force: true });
  });
}
// Reset one bot's computer to the clean image: everything outside the home folder (installed programs, system
// settings, a planted root shell) is gone; the home folder is kept unless wipeHome. No other bot is touched.
export function resetPc(bot, { wipeHome = false } = {}) {
  return locked(bot.id, async () => {
    stopDesktop(bot.id); shared.delete(bot.id);
    await rmContainer(bot.id);
    if (wipeHome) await rmHome(bot.id);
    hooks.pcReset?.(bot);
    await ensureContainer(bot);
    return { ok: true, wipedHome: !!wipeHome };
  });
}
export const snapshotPc = () => NA('A snapshot of the whole computer');

// ---- desktops ----------------------------------------------------------------------------------------------------------
const desks = new Map(); // botId -> {watch, takeover, shared, teach}

export function desktopInfo(botId) {
  const d = desks.get(botId);
  // vncSocket instead of vm.mjs' vncPort: the WebSocket proxy connects to this unix socket
  return d ? { running: true, takeover: !!d.takeover, shared: !!d.shared, teaching: !!d.teach, width: W, height: H, vncSocket: vncSock(botId), vncPort: null } : { running: false };
}

export const hooks = { beforeDesktop: null, pcReset: null, ownerShareHost: null, botPcReady: null }; // set by desk.mjs: beforeDesktop writes the chat sidebar's settings (see writeDeskConfig); pcReset: the home folder may be a new one
// The sidebar's settings file in the bot's home; only that bot's container can see it.
export async function writeDeskConfig(bot, cfg) {
  const r = await cx(bot.id, ['sh', '-c', 'mkdir -p ~/.config && umask 077 && cat > ~/.config/witbox-chat.json.new && mv -f ~/.config/witbox-chat.json.new ~/.config/witbox-chat.json && echo cfgok'], { input: typeof cfg === 'string' ? cfg : JSON.stringify(cfg), timeout: 20000 });
  return r.stdout.includes('cfgok');
}

export function ensureDesktop(bot) {
  if (bot.id === 'admin') NA('An administrator desktop');
  const cur = desks.get(bot.id);
  if (cur && cur.watch.exitCode === null) return Promise.resolve(cur);
  return locked(bot.id, async () => {
    let d = desks.get(bot.id);
    if (d && d.watch.exitCode === null) return d;
    if (d) stopDesktop(bot.id);
    if (!bot.pcUser) { bot.pcUser = 'bot_' + bot.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10).toLowerCase(); save(); }
    await podmanInfo();
    const fresh = (await cstate(bot.id)) !== 'running'; // a computer that is already on (the server restarted) is taken as it is
    await startContainer(bot);
    await applySudo(bot);
    await ensureShare(bot).catch(() => false);
    hooks.botPcReady?.(bot);
    await hooks.beforeDesktop?.(bot)?.catch?.(() => {});
    // "podman wait" ends when the container does (the session was closed, it crashed, it was reset): the desktop is then off
    const watch = spawn('podman', ['wait', containerName(bot.id)], { stdio: 'ignore' });
    watch.on('error', () => {});
    d = { watch, takeover: false, teach: null };
    desks.set(bot.id, d);
    watch.on('exit', () => { if (desks.get(bot.id) === d) stopDesktop(bot.id); });
    if (fresh) for (let i = 0; i < 40; i++) { if ((await cx(bot.id, ['sh', '-c', 'xdotool search --onlyvisible --class xfce4-panel >/dev/null 2>&1 && test -f ~/.config/witbox-desktop.version'], { timeout: 10000 })).code === 0) break; await sleep(500); } // the taskbar is drawn
    emit('desktop', { botId: bot.id, desktop: desktopInfo(bot.id) });
    return d;
  });
}

// Like vm.mjs: this ends the server's connection to the desktop, the bot's programs keep running. stopPc turns the computer off.
export function stopDesktop(botId) {
  const d = desks.get(botId);
  if (!d) return;
  desks.delete(botId);
  try { d.watch.kill('SIGTERM'); } catch {}
  if (d.teach?.timer) clearInterval(d.teach.timer);
  emit('desktop', { botId, desktop: desktopInfo(botId) });
}
export function stopAllDesktops() { for (const id of [...desks.keys()]) stopDesktop(id); }
export function stopPc(botId) { return locked(botId, async () => { stopDesktop(botId); await pm(['stop', '-t', '5', containerName(botId)], { timeout: 60000 }); vmCache.t = 0; }); }
// Turn every bot's computer off (frees their memory; home folders and installed programs stay).
export async function stopAll() {
  stopAllDesktops();
  const r = await pm(['ps', '-q', '--filter', 'label=witbox.bot'], { timeout: 20000 }), ids = r.stdout.split('\n').filter(Boolean);
  if (ids.length) await pm(['stop', '-t', '5', ...ids], { timeout: 120000 });
  vmCache.t = 0; return ids.length;
}

export function setTakeover(botId, on) {
  const d = desks.get(botId); if (!d) return;
  d.takeover = !!on; if (on) d.shared = false;
  if (!on && d.takeoverWaiters) { for (const w of d.takeoverWaiters) w(); d.takeoverWaiters = []; }
  emit('desktop', { botId, desktop: desktopInfo(botId) });
}
export function setShared(botId, on) {
  const d = desks.get(botId); if (!d) return;
  d.shared = !!on;
  if (on && d.takeover) { d.takeover = false; if (d.takeoverWaiters) { for (const w of d.takeoverWaiters) w(); d.takeoverWaiters = []; } }
  emit('desktop', { botId, desktop: desktopInfo(botId) });
}
export function waitTakeoverEnd(botId, timeoutMs = 15 * 60000) {
  const d = desks.get(botId); if (!d || !d.takeover) return Promise.resolve();
  return new Promise((res) => { (d.takeoverWaiters ||= []).push(res); setTimeout(res, timeoutMs); });
}

const need = (botId) => { if (!desks.get(botId)) throw new Error('desktop not running'); };
export async function screenshot(botId, { quality = 72 } = {}) {
  need(botId);
  const r = await cx(botId, ['import', '-display', ':0', '-window', 'root', ...(SX !== 1 ? ['-resize', `${BW}x${BH}!`] : []), '-quality', String(quality), 'jpg:-'], { encoding: 'buffer', timeout: 15000 });
  if (r.code !== 0 || !r.stdout?.length) throw new Error('screenshot failed');
  return r.stdout;
}

const xdo = (id, args, o = {}) => cx(id, ['xdotool', ...args], { timeout: 30000, ...o });
const KEYMAP = { ctrl: 'ctrl', control: 'ctrl', alt: 'alt', shift: 'shift', win: 'super', super: 'super', cmd: 'super', meta: 'super', enter: 'Return', return: 'Return', esc: 'Escape', escape: 'Escape', tab: 'Tab', backspace: 'BackSpace', delete: 'Delete', del: 'Delete', space: 'space', up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pageup: 'Page_Up', pagedown: 'Page_Down', page_up: 'Page_Up', page_down: 'Page_Down', insert: 'Insert', printscreen: 'Print' };
const normKeys = (k) => k.split('+').map((p) => { const t = p.trim(); return KEYMAP[t.toLowerCase()] || (/^f\d+$/i.test(t) ? t.toUpperCase() : t); }).join('+');
// Text goes in through stdin ("xdotool type --file -"), never as an argument: arguments of running programs are
// readable by every user of the host.
const typeText = (id, text) => xdo(id, ['type', '--delay', '14', '--file', '-'], { input: text });

// xclip stays alive inside the container to serve the clipboard (it puts itself in the background once it has the text).
export async function setClipboard(botId, text) { need(botId); await cx(botId, ['sh', '-c', 'xclip -selection clipboard >/dev/null 2>&1'], { input: String(text), timeout: 5000 }); }
export async function getClipboard(botId) { need(botId); const r = await cx(botId, ['timeout', '3', 'xclip', '-selection', 'clipboard', '-o'], { timeout: 8000 }); return r.code === 0 ? r.stdout : ''; }

export async function desktopAction(botId, a) {
  need(botId);
  const xy = (x, y) => [String(Math.round(Math.max(0, Math.min(W - 1, x * SX)))), String(Math.round(Math.max(0, Math.min(H - 1, y * SX))))]; // the bot's coordinates are in its scaled-down picture
  const btn = { left: '1', middle: '2', right: '3' };
  switch (a.action) {
    case 'click': case 'left_click': await xdo(botId, ['mousemove', ...xy(a.x, a.y), 'click', (Object.hasOwn(btn, a.button) && btn[a.button]) || '1']); break;
    case 'double_click': await xdo(botId, ['mousemove', ...xy(a.x, a.y), 'click', '--repeat', '2', '--delay', '90', '1']); break;
    case 'right_click': await xdo(botId, ['mousemove', ...xy(a.x, a.y), 'click', '3']); break;
    case 'move': await xdo(botId, ['mousemove', ...xy(a.x, a.y)]); break;
    case 'drag': await xdo(botId, ['mousemove', ...xy(a.x, a.y), 'mousedown', '1', 'mousemove', ...xy(a.x2, a.y2), 'mouseup', '1']); break;
    case 'scroll': {
      const n = Math.max(1, Math.min(30, Math.abs(a.amount || 3)));
      const b = a.direction === 'up' ? '4' : a.direction === 'left' ? '6' : a.direction === 'right' ? '7' : '5';
      await xdo(botId, [...(a.x != null ? ['mousemove', ...xy(a.x, a.y)] : []), 'click', '--repeat', String(n), '--delay', '40', b]); break;
    }
    case 'type': {
      const text = String(a.text ?? '');
      if (/^[\x20-\x7e\n\t]*$/.test(text) && text.length < 400) await typeText(botId, text);
      else { await setClipboard(botId, text); await sleep(300); await xdo(botId, ['key', 'ctrl+v']); } // unicode / long text: paste
      break;
    }
    case 'key': await xdo(botId, ['key', '--', normKeys(String(a.keys || a.key))]); break;
    case 'wait': await sleep(Math.min(15, a.seconds || 1) * 1000); break;
    default: throw new Error('unknown action ' + a.action);
  }
}
export const act = desktopAction;

// Type a secret straight into the desktop (never shown to the model).
export async function typeSecret(botId, text) {
  need(botId);
  text = String(text);
  // Plain keystrokes whenever possible: the value never sits in a clipboard that other programs on the desktop can read.
  if (/^[\x20-\x7e]*$/.test(text) && text.length < 400) return void await typeText(botId, text);
  await setClipboard(botId, text);
  try { await sleep(400); await xdo(botId, ['key', 'ctrl+v']); await sleep(300); }
  finally { await setClipboard(botId, ''); }
}

// ---- teach a task: record frames while the user demonstrates ---------------------------------------------------------
export function teachStart(bot) {
  const d = desks.get(bot.id); if (!d) throw new Error('desktop not running');
  const dir = path.join(botDir(bot.id), 'teach', String(Date.now()));
  fs.mkdirSync(dir, { recursive: true });
  const t = { dir, n: 0, last: '', started: Date.now() };
  t.timer = setInterval(async () => {
    if (t.n >= 240 || Date.now() - t.started > 10 * 60000) return;
    try {
      const img = await screenshot(bot.id, { quality: 60 });
      const h = crypto.createHash('md5').update(img).digest('hex');
      if (h === t.last) return;
      t.last = h;
      fs.writeFileSync(path.join(dir, String(++t.n).padStart(3, '0') + '.jpg'), img);
    } catch {}
  }, 1500);
  d.teach = t; d.takeover = true;
  emit('desktop', { botId: bot.id, desktop: desktopInfo(bot.id) });
}
export function teachStop(botId) {
  const d = desks.get(botId); if (!d?.teach) return null;
  const t = d.teach; clearInterval(t.timer); d.teach = null; d.takeover = false;
  emit('desktop', { botId, desktop: desktopInfo(botId) });
  const files = fs.readdirSync(t.dir).sort();
  const max = 24, step = Math.max(1, Math.ceil(files.length / max));
  const picked = files.filter((_, i) => i % step === 0 || i === files.length - 1).map((f) => path.join(t.dir, f));
  return { dir: t.dir, frames: picked, total: files.length, seconds: Math.round((Date.now() - t.started) / 1000) };
}

export const DESKTOP_SIZE = { W: BW, H: BH }; // what the bot sees

// ---- "My computer": the owner's own container ----------------------------------------------------------------------
// server/mypc.mjs decides; this does it. One container, witbox-mypc, from the same image as the bots' (the same XFCE
// desktop), labelled witbox.mypc (never witbox.bot: the bots' lists and "turn all computers off" leave it alone, and it
// outlives a restart of the server like the session on the VM does). Its home is the volume witbox-mypc-home. No route
// to the server: plain pasta (no forwarded port), no chat sidebar (its autostart entry is hidden in the owner's home),
// no browser channel (~/.witbox/chrome-plain). Its X server's socket folder is mounted from the server (run/mypc/x11),
// so the owner's H.264 stream can capture the screen from outside. The container is created again (home kept) when it
// is off and the screen size, the graphics device or the shared folder changed.
const OWNER_C = 'witbox-mypc', OWNER_VOL = 'witbox-mypc-home', OWNER_RUN = path.join(RUN_DIR, 'mypc');
const OWNER_MEM = num(CONFIG.MYPC_MEM_GB, 4);
const ownerSock = () => path.join(OWNER_RUN, 'vnc.sock'), ownerX = () => path.join(OWNER_RUN, 'x11');
const oexec = (args, { root = false, ...o } = {}) => pm(['exec', ...(o.input != null ? ['-i'] : []), '--user', root ? '0' : 'bot', '--workdir', root ? '/' : HOME, '-e', 'DISPLAY=:0', OWNER_C, ...args], o);
const ostate = async () => { const r = await pm(['inspect', '--type', 'container', '-f', '{{.State.Status}} {{index .Config.Labels "witbox.mypc"}}', OWNER_C], { timeout: 20000 }); return r.code === 0 ? r.stdout.trim().split(' ') : ['absent', '']; };
let odesk = null; // {watch, w, h}
let imageId = '';
const cfgOf = (size, gpu, share) => crypto.createHash('sha1').update(JSON.stringify([size.w, size.h, gpu || null, share?.host || null, share?.name || null, imageId])).digest('hex').slice(0, 12);
function ownerCreate(size, gpu, share) {
  for (const d of [OWNER_RUN, ownerX()]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  fs.chmodSync(RUN_DIR, 0o700); fs.chmodSync(OWNER_RUN, 0o700); fs.chmodSync(ownerX(), 0o700);
  if (ownerSock().length > 100) throw new Error('the path of the VNC socket is too long (' + ownerSock() + '); set CONTAINER_RUN_DIR to a short folder');
  return ['create', '--name', OWNER_C, '--hostname', 'my-computer', '--label', 'witbox.mypc=' + cfgOf(size, gpu, share), '--init', '--tz=local', '--stop-timeout', '5',
    '--userns=keep-id:uid=1000,gid=1000', '--security-opt', 'seccomp=' + SECCOMP,
    '--network', 'pasta',                                        // the internet, and nothing of the server: no port of its loopback is forwarded
    '--shm-size', SHM_MB + 'm', '--memory', OWNER_MEM + 'g', '--pids-limit', String(PIDS),
    ...(info?.controllers.includes('cpu') ? ['--cpus', String(VM_CPUS)] : []),
    '-e', `WITBOX_SCREEN=${size.w}x${size.h}`, '-e', 'WITBOX_OWNER=1', ...(gpu ? ['--device', gpu] : []),
    '-v', `${OWNER_VOL}:${HOME}`, '-v', `${OWNER_RUN}:/run/witbox`, '-v', `${ownerX()}:/tmp/.X11-unix`,
    ...(share ? ['-v', `${share.host}:${HOME}/${share.name}`] : []),
    IMAGE];
}
// files put into the owner's home before the first start: no chat sidebar, no browser channel
async function ownerSeed() {
  const t = fs.mkdtempSync(path.join(OWNER_RUN, 'seed-'));
  try {
    fs.mkdirSync(path.join(t, '.config/autostart'), { recursive: true }); fs.mkdirSync(path.join(t, '.witbox'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(t, '.config/autostart/witbox-chat.desktop'), '[Desktop Entry]\nType=Application\nName=WitBox chat\nHidden=true\n');
    const r = await pm(['cp', t + '/.', `${OWNER_C}:${HOME}/`], { timeout: 60000 });
    if (r.code !== 0) console.error('my computer: seeding the home folder:', (r.stderr || '').trim().slice(-200));
  } finally { fs.rmSync(t, { recursive: true, force: true }); }
}
async function ownerApplySudo(on) {
  const r = await oexec(['sh', '-c', on ? "echo 'bot ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/bot && chmod 440 /etc/sudoers.d/bot && echo ok" : 'rm -f /etc/sudoers.d/bot && echo ok'], { root: true, timeout: 20000 });
  if (!r.stdout.includes('ok')) throw new Error('the administrator switch could not be applied: ' + (r.stderr || r.stdout).slice(-200));
}
// the size the owner's X server really has (an older image cannot change it while it runs)
const ownerGeom = async (size) => { const r = await oexec(['xdotool', 'getdisplaygeometry'], { timeout: 10000 }).catch(() => ({ stdout: '' })); const m = /^(\d+) (\d+)/.exec(r.stdout || ''); return m ? { w: Number(m[1]), h: Number(m[2]) } : size; };
function ownerWatch(size) {
  try { odesk?.watch.kill('SIGTERM'); } catch {}
  const watch = spawn('podman', ['wait', OWNER_C], { stdio: 'ignore' }); watch.on('error', () => {});
  const d = { watch, w: size.w, h: size.h }; odesk = d;
  watch.on('exit', () => { if (odesk === d) { odesk = null; emit('desktop', { botId: 'mypc', desktop: owner.info() }); } });
}
// gates of the folder shared with the bots: data/mypc/gates/<botId> is mounted at /mnt/witbox-owner in that bot's
// container and the shared folder below it. The gate belongs to the container's root (podman unshare), so the bot
// cannot change it; mode 755 = open, 700 = closed — at once, for every new access.
const GATES = () => path.join(DATA, 'mypc', 'gates');
const gateDir = (id) => path.join(GATES(), safeId(id));
// A new gate is made closed, before any container can see it; it is opened by shareGate when the owner allows that bot.
function newGate(id) {
  const g = gateDir(id); if (fs.existsSync(g)) return g;
  fs.mkdirSync(path.join(g, 'share'), { recursive: true });
  for (const a of [['chown', '1:1', g], ['chmod', '700', g]]) execFileSync('podman', ['unshare', ...a], { timeout: 30000, stdio: 'ignore' });
  return g;
}
function ownerShareArgs(id) {
  const host = hooks.ownerShareHost?.(); if (!host) return [];
  newGate(id);
  return ['-v', `${gateDir(id)}:/mnt/witbox-owner`, '-v', `${host}:/mnt/witbox-owner/share`];
}
const unshare = (args) => pm(['unshare', ...args], { timeout: 30000 });
export const owner = {
  user: 'bot',
  async prepare() {
    const s = await vmStatus(); if (!s.ready) return { ok: false, error: s.problem };
    const v = await pm(['volume', 'create', '--ignore', OWNER_VOL], { timeout: 30000 });
    return v.code === 0 ? { ok: true } : { ok: false, error: (v.stderr || '').trim().slice(-200) };
  },
  installStart: async () => ({ ok: true }), // the same desktop as the bots': nothing to install
  installStatus: async () => ({ state: 'done', pct: 100, msg: '' }),
  sudo: async () => {}, // applied when the container starts (open), from the switch
  async alive() { return (await ostate())[0] === 'running'; },
  async open(pass, size, { sudo = false, gpu = null, share = null } = {}) {
    return locked('mypc', async () => {
      await podmanInfo();
      imageId = (await pm(['image', 'inspect', '-f', '{{.Id}}', IMAGE], { timeout: 20000 })).stdout.trim(); // a new image (an update) is taken at the next start
      const [st, cfg] = await ostate(), want = cfgOf(size, gpu, share);
      if (st === 'running') {
        if (!odesk) ownerWatch(await ownerGeom(size));
        if (odesk.w !== size.w || odesk.h !== size.h) await owner._live(size).catch(() => {});
        return owner.info();
      }
      if (st !== 'absent' && cfg !== want) await pm(['rm', '-f', '-t', '3', OWNER_C], { timeout: 60000 });
      if (st === 'absent' || cfg !== want) {
        const r = await pm(ownerCreate(size, gpu, share), { timeout: 120000 });
        if (r.code !== 0) throw new Error('my computer could not be created: ' + (r.stderr || '').trim().slice(-300));
        await ownerSeed();
      }
      try { fs.rmSync(ownerSock(), { force: true }); } catch {}
      const r = await pm(['start', OWNER_C], { timeout: 120000 });
      if (r.code !== 0) throw new Error('my computer did not start: ' + (r.stderr || '').trim().slice(-300));
      await fence(OWNER_C, { force: true });
      for (let i = 0; i < 150 && !fs.existsSync(ownerSock()); i++) await sleep(200);
      if (!fs.existsSync(ownerSock())) throw new Error('the desktop of my computer did not come up');
      await ownerApplySudo(sudo);
      // no browser channel on the owner's desktop (vm/desktop/witbox-chrome reads this file); Chrome is not running yet
      await oexec(['sh', '-c', 'mkdir -p ~/.witbox && chmod 700 ~/.witbox && echo "WitBox: no browser channel on the owner\'s desktop" > ~/.witbox/chrome-plain'], { timeout: 20000 });
      ownerWatch(size);
      for (let i = 0; i < 40; i++) { if ((await oexec(['sh', '-c', 'xdotool search --onlyvisible --class xfce4-panel >/dev/null 2>&1'], { timeout: 10000 })).code === 0) break; await sleep(500); }
      emit('desktop', { botId: 'mypc', desktop: owner.info() });
      return owner.info();
    });
  },
  /** A new size while it runs: an X server that can change size (Xvnc in newer images) changes; otherwise it stays and is scaled. */
  async resize(pass, size) { if (odesk) await owner._live(size).catch(() => {}); return owner.info(); },
  async _live(size) {
    const r = await oexec(['sh', '-c', `pgrep -x Xvnc >/dev/null || exit 3; m=${size.w}x${size.h}; xrandr --newmode $m 0 ${size.w} 0 0 0 ${size.h} 0 0 0 2>/dev/null; xrandr --addmode VNC-0 $m 2>/dev/null; xrandr --output VNC-0 --mode $m`], { timeout: 20000 });
    if (odesk) { const g = await ownerGeom({ w: odesk.w, h: odesk.h }); odesk.w = g.w; odesk.h = g.h; }
    void r;
  },
  info: () => (odesk ? { running: true, width: odesk.w, height: odesk.h, vncSocket: ownerSock(), vncPort: null } : { running: false }),
  display: () => (odesk && fs.existsSync(path.join(ownerX(), 'X0')) ? path.join(ownerX(), 'X0') : null),
  vnc: () => (odesk ? ownerSock() : null),
  async logout() { try { odesk?.watch.kill('SIGTERM'); } catch {} odesk = null; await pm(['stop', '-t', '5', OWNER_C], { timeout: 60000 }); emit('desktop', { botId: 'mypc', desktop: owner.info() }); },
  async remove({ files }) {
    await owner.logout().catch(() => {});
    await pm(['rm', '-f', '-t', '3', OWNER_C], { timeout: 60000 });
    if (files) { await pm(['volume', 'rm', '-f', OWNER_VOL], { timeout: 60000 }); await unshare(['rm', '-rf', path.join(DATA, 'mypc')]); }
    fs.rmSync(OWNER_RUN, { recursive: true, force: true });
  },
  share: async () => ({ ok: true }), // containers: see shareGate
  /**
   * Open or close the shared folder for one bot. → {ok, needsRestart}: needsRestart when the bot's computer was created
   * before the folder existed (it gets the folder when it is reset), or when closing had to take the folder out of a
   * running computer of a bot with administrator rights (it comes back when that computer starts again).
   */
  async shareGate(bot, open, { host } = {}) {
    if (!bot?.id || bot.id === 'admin') return { ok: true };
    const g = newGate(bot.id);
    await unshare(['chmod', open ? '755' : '700', g]);
    const st = await cstate(bot.id); if (st === 'absent') return { ok: true };
    const mnt = await pm(['inspect', '-f', '{{range .Mounts}}{{.Destination}} {{end}}', containerName(bot.id)], { timeout: 20000 });
    const has = /\/mnt\/witbox-owner\/share\b/.test(mnt.stdout || '');
    if (st !== 'running') return { ok: true, needsRestart: open && !has };
    if (open) {
      if (!has) return { ok: true, needsRestart: true };
      const r = await cx(bot.id, ['sh', '-c', 'grep -q " /mnt/witbox-owner/share " /proc/self/mounts && mkdir -p ~/witbox && ln -sfn /mnt/witbox-owner/share ~/witbox/owner-share && echo ok || echo gone'], { timeout: 20000 });
      return { ok: true, needsRestart: !r.stdout.includes('ok') }; // "gone": an administrator bot's computer had it taken out
    }
    // closing: the gate is shut (above); a program that is inside the folder right now (its folder, an open file, or a
    // file mapped into its memory — a mapping outlives the file's descriptor) is stopped; the link goes
    await cx(bot.id, ['sh', '-c', 'rm -f ~/witbox/owner-share; for p in /proc/[0-9]*; do k=""; case "$(readlink $p/cwd 2>/dev/null)" in /mnt/witbox-owner/share*) k=1;; esac; [ -z "$k" ] && for f in $p/fd/*; do case "$(readlink $f 2>/dev/null)" in /mnt/witbox-owner/share*) k=1; break;; esac; done; [ -z "$k" ] && grep -q " /mnt/witbox-owner/share" $p/maps 2>/dev/null && k=1; [ -n "$k" ] && kill -KILL ${p#/proc/} 2>/dev/null; done; true'], { timeout: 30000 });
    // root inside (a bot with administrator rights) could open the gate again: take the folder out of its computer
    if (bot.pcSudoApplied) { await pm(['exec', '--privileged', '--user', '0', containerName(bot.id), 'umount', '-l', '/mnt/witbox-owner/share'], { timeout: 20000 }); return { ok: true, needsRestart: false }; }
    return { ok: true };
  },
  async setClipboard(text) { await oexec(['sh', '-c', 'xclip -selection clipboard >/dev/null 2>&1'], { input: String(text), timeout: 5000 }); },
  async getClipboard() { const r = await oexec(['timeout', '3', 'xclip', '-selection', 'clipboard', '-o'], { timeout: 8000 }); return r.code === 0 ? r.stdout : ''; },
  async type(text) {
    text = String(text);
    if (/^[\x20-\x7e\n\t]*$/.test(text) && text.length < 400) await oexec(['xdotool', 'type', '--delay', '14', '--file', '-'], { input: text, timeout: 30000 });
    else { await owner.setClipboard(text); await sleep(300); await oexec(['xdotool', 'key', 'ctrl+v'], { timeout: 10000 }); }
  },
};
