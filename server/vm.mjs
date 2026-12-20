// Shared computer (Ubuntu Server VM under QEMU/KVM) + per-bot desktops.
// Each bot = its own Linux user + its own XFCE desktop session (xrdp), rendered into a private
// headless X display (Xvfb) on the host by xfreerdp. The bot drives it with xdotool/screenshots,
// the user watches / takes over through x11vnc -> WebSocket -> noVNC in the UI.
import { spawn, execFile, execFileSync } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { DATA, ROOT, CONFIG, state, save, emit, botDir, shareDir } from './store.mjs';

const onPath = (bin) => (process.env.PATH || '').split(':').some((d) => d && fs.existsSync(path.join(d, bin)));
const XFREERDP = ['xfreerdp3', 'xfreerdp'].find(onPath) || 'xfreerdp'; // FreeRDP 3 is the default on newer distributions
export const VM_CPUS = Number(CONFIG.VM_CPUS) || 6, VM_RAM_GB = Number(CONFIG.VM_RAM_GB) || 16;

// A second machine for development or testing sets its own name and ports in its data/config.env (vm/run-vm.sh reads the same).
const RDP_PORT = Number(CONFIG.VM_RDP_PORT) || 13389, SSH_PORT = Number(CONFIG.VM_SSH_PORT) || 10022, VM_NAME = /^[\w.-]{1,40}$/.test(CONFIG.VM_NAME || '') ? CONFIG.VM_NAME : 'witbox-pc';
export const VM_SERVICE = CONFIG.VM_SERVICE === 'none' ? null : /^[\w.@-]{1,60}$/.test(CONFIG.VM_SERVICE || '') ? CONFIG.VM_SERVICE : 'witbox-vm';
// the chat sidebar's channel (desk.mjs): the one port of the server that the bots' accounts may reach (vm/pc-setup.sh)
const DESK_PORT = Number(process.env.WITBOX_DESK_PORT || CONFIG.WITBOX_DESK_PORT) || 47810;
export const ADMIN_USER = 'cbadmin', OS_NAME = 'Ubuntu Server 24.04';
const KEY = path.join(DATA, 'vm_key');
// The desktop is drawn large (sharp for the person watching it) and at 150%; the bot works from pictures scaled down to
// BW x BH, and its click positions are scaled back up — so what the bot sees is the size it always was.
const W = Number(CONFIG.DESKTOP_WIDTH) || 1920, H = Number(CONFIG.DESKTOP_HEIGHT) || 1200;
const BW = Math.min(W, 1280), BH = Math.round(H * BW / W), SX = W / BW;
const adminPass = () => fs.readFileSync(path.join(DATA, 'vm_admin_pass'), 'utf8').trim();

const portOpen = (port, timeout = 1500) => new Promise((res) => {
  const s = net.connect({ port, host: '127.0.0.1' });
  const done = (v) => { s.destroy(); res(v); };
  s.setTimeout(timeout, () => done(false));
  s.on('connect', () => done(true)); s.on('error', () => done(false));
});

export function run(cmd, args, { input, timeout = 60000, env, maxBuffer = 32 * 1024 * 1024, encoding = 'utf8' } = {}) {
  return new Promise((resolve) => {
    const c = execFile(cmd, args, { timeout, env: { ...process.env, ...(env || {}) }, maxBuffer, encoding }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr, err });
    });
    if (input != null) { c.stdin.on('error', () => {}); c.stdin.write(input); c.stdin.end(); } // a program that exits at once (ssh to a machine still booting) closes its stdin
  });
}

let vmCache = { t: 0, v: null };
export async function vmStatus() {
  if (Date.now() - vmCache.t < 4000 && vmCache.v) return vmCache.v;
  const pg = await run('pgrep', ['-a', '-f', `name ${VM_NAME}( |,|$)`]), running = pg.code === 0;
  // a machine started by an older WitBox still has its console on a loopback TCP port (reachable from inside it):
  // the fix applies at its next start, which the owner chooses (Settings → Computer → Restart; `witbox status` says so)
  const consoleTcp = running && /\s-vnc\s+(?!unix:|none\b)\S/.test(String(pg.stdout || ''));
  const [rdp, ssh] = await Promise.all([portOpen(RDP_PORT), portOpen(SSH_PORT)]);
  const ready = running && rdp && ssh && fs.existsSync(path.join(DATA, 'vm_ready'));
  vmCache = { t: Date.now(), v: { running, rdp, ssh, ready, cpus: VM_CPUS, memGb: VM_RAM_GB, os: OS_NAME, ...(consoleTcp ? { restartToApply: 'console' } : {}) } };
  if (ready) onVmReady(); else pcChecked = setupDone = false; // a VM that comes (back) up gets the setup + health check again
  return vmCache.v;
}

export async function vmStart() {
  if ((await vmStatus()).running) return;
  spawn('setsid', [path.join(ROOT, 'vm', 'run-vm.sh')], { detached: true, stdio: 'ignore' }).unref();
  vmCache.t = 0; shared.clear(); pcChecked = setupDone = false;
  const t0 = Date.now(), iv = setInterval(() => vmStatus().then((s) => { if (s.ready || Date.now() - t0 > 15 * 60000) clearInterval(iv); }).catch(() => {}), 10000); iv.unref(); // notice "ready" even if nobody asks
}

const SSH_OPTS = ['-i', KEY, '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=8', '-o', 'BatchMode=yes'];
export const scpArgs = () => [...SSH_OPTS, '-P', String(SSH_PORT)];

// Run a bash script inside the shared computer over SSH. No user -> administrator (root through sudo).
// A bot user's script gets DISPLAY of that bot's desktop session, so it can also start GUI apps.
export async function pcExec(script, { user = null, timeout = 120000 } = {}) {
  const asRoot = !user;
  const pre = asRoot ? 'export DEBIAN_FRONTEND=noninteractive\n' : 'export DISPLAY="$(cb-display)"; export XAUTHORITY="$HOME/.Xauthority"; cd "$HOME"\n';
  const r = await run('ssh', [...SSH_OPTS, '-p', String(SSH_PORT), `${user || ADMIN_USER}@127.0.0.1`, asRoot ? 'sudo -n bash -s' : 'bash -s'], { timeout, input: pre + script + '\n' });
  return { code: r.code, stdout: r.stdout, stderr: r.stderr || '' };
}

// ---- setup + health of the shared computer -----------------------------------------------------------------------
// ensurePcSetup applies vm/pc-setup.sh (Chrome sandbox profile, policies and no-first-run defaults for every bot user).
// The script's version is kept inside the VM, so a repeat costs one SSH round trip. health() checks what bots stumble on
// (DNS, internet, Chrome, tools, disk) and answers with plain sentences a bot can act on; cached 10 minutes, never throws.
// Both run by themselves once whenever the server sees the VM ready (start-up, vmStart, after a reboot it noticed).
const SETUP_SH = path.join(ROOT, 'vm', 'pc-setup.sh');
let setupDone = false, pcChecked = false;
let setupRun = null; // one run at a time: two start-up paths may ask for it at the same moment
export function ensurePcSetup(o = {}) { if (setupRun && !o.force) return setupRun; const p = doPcSetup(o).finally(() => { if (setupRun === p) setupRun = null; }); return (setupRun = p); }
async function doPcSetup({ force = false } = {}) {
  try {
    if (setupDone && !force) return { ok: true, changed: false };
    if (!(await vmStatus()).ready) return { ok: false, changed: false, error: 'The shared computer is not running' };
    // the setup script plus the desktop files (vm/desktop: wallpaper, start icon, the per-user look script), sent as one script
    const src = fs.readFileSync(SETUP_SH), tar = await run('tar', ['-cf', '-', '--owner=0', '--group=0', '--numeric-owner', '--sort=name', '--mtime=2026-01-01', '-C', path.join(ROOT, 'vm', 'desktop'), '.'], { encoding: 'buffer', timeout: 30000 });
    const assets = tar.code === 0 ? Buffer.from(tar.stdout) : Buffer.alloc(0);
    const ver = crypto.createHash('sha1').update(src).update(assets).update(String(DESK_PORT)).digest('hex').slice(0, 12);
    const head = `export WITBOX_SETUP_VERSION=${ver} WITBOX_DESK_PORT=${DESK_PORT}${force ? ' WITBOX_SETUP_FORCE=1' : ''}\n` + (assets.length ? `if [ -n "$WITBOX_SETUP_FORCE" ] || [ "$(cat /var/lib/witbox/pc-setup.version 2>/dev/null)" != "${ver}" ]; then export WITBOX_DESKTOP_IN=/usr/share/witbox/desktop.in.$$; trap 'rm -rf "$WITBOX_DESKTOP_IN"' EXIT; mkdir -p "$WITBOX_DESKTOP_IN"; base64 -d <<'WITBOX_ASSETS' | tar -x -C "$WITBOX_DESKTOP_IN"\n${assets.toString('base64').replace(/(.{76})/g, '$1\n')}\nWITBOX_ASSETS\nfi\n` : '');
    const r = await pcExec(head + src.toString('utf8'), { timeout: 600000 });
    const ok = /^setup-(ok|current|busy)$/m.test(r.stdout); // setup-partial (a package could not be installed) is not ok: the next start tries again
    if (ok) setupDone = true; else console.error('shared computer setup failed:', (r.stdout + r.stderr).trim().slice(-300));
    return { ok, changed: /^setup-ok$/m.test(r.stdout) };
  } catch (e) { return { ok: false, changed: false, error: e.message }; }
}

// One root script, about 2 s when all is well. A problem = one "P:" line. Several names are tried because a home router
// may refuse single domains (it answered NXDOMAIN for example.com), which is not an outage.
const HEALTH_SH = `
p() { echo "P:$*"; }
dns=0; for h in www.google.com github.com pypi.org; do timeout 4 getent ahostsv4 $h >/dev/null 2>&1 && { dns=1; break; }; done
if [ $dns = 0 ]; then
  if timeout 8 curl -sk -o /dev/null -m 6 https://1.1.1.1; then p "Web addresses do not resolve in the shared computer (DNS lookup failed), although the internet is reachable by IP address"
  else p "No internet access from the shared computer (DNS lookup failed and no connection to the internet)"; fi
elif ! timeout 12 curl -sS -o /dev/null -m 10 https://www.google.com/generate_204 2>/dev/null; then p "No internet access from the shared computer (an HTTPS request to www.google.com failed)"; fi
if ! command -v google-chrome >/dev/null; then p "Google Chrome is not installed in the shared computer"
elif ! timeout 20 google-chrome --version >/dev/null 2>&1; then p "Google Chrome is installed in the shared computer but does not start (google-chrome --version failed)"; fi
for t in python3 node git; do command -v $t >/dev/null || p "$t is not installed in the shared computer"; done
free=$(df -Pm / | awk 'NR==2 {print $4}'); [ "$free" -ge 1024 ] 2>/dev/null || p "The shared computer is almost out of disk space (only $free MB free on /)"
echo HEALTH-DONE`;
let lastH = null, lastReal = 0, hRun = null;
export const lastHealth = () => lastH;
export function health({ force = false } = {}) {
  if (!force && lastH && Date.now() - lastReal < 10 * 60000) return Promise.resolve(lastH);
  if (hRun) return hRun;
  const done = (problems, real) => { lastReal = real ? Date.now() : 0; return (lastH = { ok: !problems.length, checkedAt: Date.now(), problems }); };
  hRun = (async () => {
    try {
      if (!(await vmStatus()).ready) return done(['The shared computer is not running'], false);
      const r = await pcExec(HEALTH_SH, { timeout: 90000 });
      if (!r.stdout.includes('HEALTH-DONE')) return done(['The shared computer did not answer the health check'], false);
      return done(r.stdout.split('\n').filter((l) => l.startsWith('P:')).map((l) => l.slice(2).trim()), true);
    } catch (e) { return done(['The health check of the shared computer failed: ' + e.message], false); }
    finally { hRun = null; }
  })();
  return hRun;
}
function onVmReady() {
  if (pcChecked) return; pcChecked = true;
  (async () => { await ensurePcSetup(); await fenceBots({ force: true }).catch(() => {}); const h = await health({ force: true }); if (!h.ok) console.log('shared computer health:', h.problems.join('; ')); hooks.vmReady?.(); })().catch(() => {});
}
setTimeout(() => vmStatus().catch(() => {}), 15000).unref(); // a VM that is already up when the server starts

const shq = (v) => "'" + String(v).replace(/'/g, "'\\''") + "'";
export async function ensurePcUser(bot) {
  const want = !!bot.pcSudo;
  if (bot.pcUser && bot.pcPass && bot.pcSudoApplied === want) return;
  const user = bot.pcUser || 'bot_' + bot.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10).toLowerCase();
  const pass = bot.pcPass || 'Cb' + crypto.randomBytes(9).toString('hex');
  const pub = fs.readFileSync(KEY + '.pub', 'utf8').trim();
  const r = await pcExec(`
    set -e
    id ${user} >/dev/null 2>&1 || useradd -m -s /bin/bash -G bots -c ${shq((bot.name || 'Bot').replace(/[:,\n]/g, ' '))} ${user}
    echo ${shq(user + ':' + pass)} | chpasswd
    install -d -m 700 -o ${user} -g ${user} /home/${user}/.ssh
    echo ${shq(pub)} > /home/${user}/.ssh/authorized_keys; chown ${user}:${user} /home/${user}/.ssh/authorized_keys; chmod 600 /home/${user}/.ssh/authorized_keys
    [ -f /home/${user}/.xsession ] || { cp /etc/skel/.xsession /home/${user}/.xsession; chown ${user}:${user} /home/${user}/.xsession; }
    ${want ? `echo '${user} ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/${user}; chmod 440 /etc/sudoers.d/${user}` : `rm -f /etc/sudoers.d/${user}`}
    [ -x /usr/local/sbin/witbox-cdp-fw ] && /usr/local/sbin/witbox-cdp-fw >/dev/null 2>&1 || true   # the new user's browser channel becomes reachable to it (and only to it): see vm/pc-setup.sh
    echo ok`);
  if (!r.stdout.includes('ok')) throw new Error('failed to create the bot user: ' + (r.stderr || r.stdout));
  bot.pcUser = user; bot.pcPass = pass; bot.pcSudoApplied = want; save();
  shared.delete(bot.id);
}

// ---- the bot's shared folder ------------------------------------------------
// The host folder data/pcshare is exported to the VM over virtio-9p (see vm/run-vm.sh) and mounted under a root-only folder.
// Each bot gets just its own sub-folder, re-exposed with bindfs as its own user: ~/witbox/{user-files,projects,sessions}
// plus shortcuts on its desktop. Returns false when the VM has no shared folder yet (it was started before 1.4).
const SHARE_NAMES = () => (state.settings.language === 'en' ? ['User files', 'Projects', 'Claude Code sessions'] : ['קבצי משתמש', 'פרויקטים', 'סשנים של Claude Code']);
const shared = new Map(); // botId -> last time the mounts were verified
export async function ensureShare(bot) {
  if (!bot.pcUser || bot.id === 'admin') return false;
  if (Date.now() - (shared.get(bot.id) || 0) < 5 * 60000) return true;
  const u = bot.pcUser, H = `/home/${u}`, B = `/var/lib/witbox/share/${bot.id}`, [n1, n2, n3] = SHARE_NAMES();
  const r = await pcExec(`
    command -v bindfs >/dev/null || apt-get install -y -q bindfs >/dev/null 2>&1 || { echo nobindfs; exit 0; }
    install -d -m 700 -o root -g root /var/lib/witbox; mkdir -p /var/lib/witbox/share   # root-only parent: host uids show through 9p, so no bot user may reach the export itself
    mountpoint -q /var/lib/witbox/share || mount -t 9p -o trans=virtio,version=9p2000.L,msize=512000 witbox /var/lib/witbox/share 2>/dev/null || { echo noshare; exit 0; }
    [ -d ${shq(B)} ] || { echo nodir; exit 0; }
    install -d -o ${u} -g ${u} ${H}/witbox ${H}/Desktop
    for d in user-files projects sessions; do
      install -d -o ${u} -g ${u} ${H}/witbox/$d
      mountpoint -q ${H}/witbox/$d && continue
      ro=""; [ $d = sessions ] && ro="-r"
      bindfs $ro -o attr_timeout=1,entry_timeout=1 --force-user=${u} --force-group=${u} --perms=u=rwX:go= --chown-ignore --chgrp-ignore ${shq(B)}/$d ${H}/witbox/$d || { echo mountfail; exit 0; }
    done
    ln -sfn ${H}/witbox/user-files ${shq(H + '/Desktop/' + n1)}; ln -sfn ${H}/witbox/projects ${shq(H + '/Desktop/' + n2)}; ln -sfn ${H}/witbox/sessions ${shq(H + '/Desktop/' + n3)}
    chown -h ${u}:${u} ${shq(H + '/Desktop/' + n1)} ${shq(H + '/Desktop/' + n2)} ${shq(H + '/Desktop/' + n3)}
    echo shareok`, { timeout: 180000 });
  const ok = r.stdout.includes('shareok');
  if (/noshare/.test(r.stdout) && !ensureShare.told) { ensureShare.told = true; emit('share-missing'); }
  if (ok) { shared.set(bot.id, Date.now()); hooks.botPcReady?.(bot); } else { shared.delete(bot.id); if (!/noshare/.test(r.stdout)) console.error('shared folder', bot.id, (r.stdout + r.stderr).trim().slice(-300)); }
  return ok;
}
export const forgetShares = () => shared.clear();

export async function removePcUser(bot) {
  if (!bot.pcUser) return;
  shared.delete(bot.id);
  // unmount the shared folders first: "userdel -r" must never reach into them
  await pcExec(`pkill -KILL -u ${bot.pcUser}; sleep 1
    for d in user-files projects sessions; do umount -l /home/${bot.pcUser}/witbox/$d 2>/dev/null; done
    if mount | grep -q " /home/${bot.pcUser}/witbox/"; then echo "still mounted, keeping the home folder"; userdel ${bot.pcUser}; else userdel -r ${bot.pcUser}; fi
    rm -f /etc/sudoers.d/${bot.pcUser}; true`).catch(() => {});
}

// ---- desktops ---------------------------------------------------------------
const desks = new Map(); // botId -> {n, procs:{xvfb,rdp,vnc}, takeover, teach}
const usedDisplays = () => new Set([...desks.values()].map((d) => d.n));

function spawnLogged(name, cmd, args, env, input = null) {
  const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  p.stderr.on('data', () => {}); p.stdout.on('data', () => {});
  if (input != null) { p.stdin.on('error', () => {}); p.stdin.end(input); }
  p.on('error', (e) => console.error(name, e.message));
  return p;
}

export function desktopInfo(botId) {
  const d = desks.get(botId);
  return d ? { running: true, takeover: !!d.takeover, shared: !!d.shared, teaching: !!d.teach, width: d.w || W, height: d.h || H, vncSocket: d.sock, vncPort: null } : { running: false };
}
// Not a bot: the administrator's desktop and the owner's own one ("mypc", server/mypc.mjs) have no bot user to set up.
const notBot = (id) => id === 'admin' || id === 'mypc';

export const hooks = { beforeDesktop: null, vmReady: null, botPcReady: null }; // beforeDesktop (desk.mjs): writes the chat sidebar's settings into the bot user's home; vmReady (mypc.mjs): the machine (re)started
// size {w, h}: the owner's desktop follows the screen of the device that shows it (a different size = the connection is
// made again at that size; the session inside the machine stays, xrdp fits it to the new size). Bots: always W x H.
export async function ensureDesktop(bot, size = null) {
  let d = desks.get(bot.id);
  const w = size?.w || d?.w || W, h = size?.h || d?.h || H;
  if (d && d.procs.rdp.exitCode === null && d.procs.xvfb.exitCode === null && d.w === w && d.h === h) return d;
  if (d) stopDesktop(bot.id);
  const vm = await vmStatus();
  if (!vm.ready) throw new Error('The shared computer is not ready yet (VM ' + (vm.running ? 'is still starting' : 'is off') + ').');
  if (!notBot(bot.id)) { await ensurePcUser(bot); await ensureShare(bot).catch(() => false); await hooks.beforeDesktop?.(bot)?.catch?.(() => {}); }
  let n = 100; const used = usedDisplays();
  while (used.has(n) || fs.existsSync(`/tmp/.X11-unix/X${n}`)) n++;
  const disp = ':' + n;
  const xvfb = spawnLogged('xvfb', 'Xvfb', [disp, '-screen', '0', `${w}x${h}x24`, '-nolisten', 'tcp', '-ac']);
  await new Promise((r) => setTimeout(r, 700));
  // The owner's password is handed over on stdin, not as an argument: arguments of running programs are readable by every user of the server.
  const secret = bot.id === 'mypc';
  const rdp = spawnLogged('rdp', XFREERDP, [`/v:127.0.0.1:${RDP_PORT}`, `/u:${bot.pcUser}`, secret ? '/from-stdin:force' : `/p:${bot.pcPass}`, '/cert:ignore',
    `/size:${w}x${h}`, '/f', '/bpp:24', '+clipboard', '/network:lan', '/auto-reconnect', '/auto-reconnect-max-retries:20', '-grab-keyboard',
    '/audio-mode:2'], { DISPLAY: disp }, secret ? bot.pcPass + '\n' : null);
  // No desktop's VNC is ever on a TCP port: every loopback port of this server is reachable from inside the machine
  // (QEMU's NAT presents it as 10.0.2.2 / fec0::2), so a bot could watch and drive another bot's, the administrator's
  // or the owner's desktop. Each one is a unix socket in data/run, a folder only the server's user can enter
  // (-rfbport 0 -rfbportv6 0: no TCP at all, also not on [::]).
  const sock = vncSockPath(n);
  const vnc = spawnLogged('vnc', 'x11vnc', ['-display', disp, '-rfbport', '0', '-rfbportv6', '0', '-unixsock', sock, '-forever', '-shared', '-nopw', '-quiet', '-noxdamage', '-repeat', '-xkb']);
  d = { n, disp, w, h, sock, procs: { xvfb, rdp, vnc }, takeover: false, teach: null };
  desks.set(bot.id, d);
  rdp.on('exit', () => { if (desks.get(bot.id) === d) { stopDesktop(bot.id); } });
  await new Promise((r) => setTimeout(r, secret ? 3500 : 6000));
  // the session may have just changed size (or be brand new): let the desktop look and the sidebar settle for it
  if (!notBot(bot.id) && bot.pcUser) pcExec(`[ -x /usr/local/sbin/witbox-sessions ] && /usr/local/sbin/witbox-sessions ${bot.pcUser}`, { timeout: 200000 }).catch(() => {});
  emit('desktop', { botId: bot.id, desktop: desktopInfo(bot.id) });
  return d;
}
/** data/run: private sockets of the server (0700, also when it existed with other rights). */
export function runDir() { const dir = path.join(DATA, 'run'); fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.chmodSync(dir, 0o700); return dir; }
function vncSockPath(n) {
  const f = path.join(runDir(), `vnc-${n}.sock`);
  if (f.length > 100) throw new Error('the path of a desktop\'s VNC socket is too long (' + f + '); move the data folder to a shorter path');
  fs.rmSync(f, { force: true }); return f;
}
/** The X display on this server that shows a desktop (the owner's stream captures it), or null. */
export const displayOf = (id) => desks.get(id)?.disp || null;

export function stopDesktop(botId) {
  const d = desks.get(botId);
  if (!d) return;
  desks.delete(botId);
  for (const p of Object.values(d.procs)) { try { p.kill('SIGTERM'); } catch {} }
  if (d.sock) fs.rmSync(d.sock, { force: true }); // now, not later: a new desktop may soon take the same display number
  if (d.teach?.timer) clearInterval(d.teach.timer);
  emit('desktop', { botId, desktop: desktopInfo(botId) });
}
export function stopAllDesktops() { for (const id of [...desks.keys()]) stopDesktop(id); }

export function setTakeover(botId, on) {
  const d = desks.get(botId); if (!d) return;
  d.takeover = !!on; if (on) d.shared = false;
  if (!on && d.takeoverWaiters) { for (const w of d.takeoverWaiters) w(); d.takeoverWaiters = []; }
  emit('desktop', { botId, desktop: desktopInfo(botId) });
}
// Shared control: the user's mouse and keyboard work on the desktop while the bot keeps working on it too.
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

export async function screenshot(botId, { quality = 72 } = {}) {
  const d = desks.get(botId); if (!d) throw new Error('desktop not running');
  const r = await run('import', ['-display', d.disp, '-window', 'root', ...(SX !== 1 ? ['-resize', `${BW}x${BH}!`] : []), '-quality', String(quality), 'jpg:-'], { encoding: 'buffer', timeout: 15000 });
  if (r.code !== 0 || !r.stdout?.length) throw new Error('screenshot failed');
  return r.stdout;
}

const xdo = (d, args) => run('xdotool', args, { env: { DISPLAY: d.disp }, timeout: 30000 });
const KEYMAP = { ctrl: 'ctrl', control: 'ctrl', alt: 'alt', shift: 'shift', win: 'super', super: 'super', cmd: 'super', meta: 'super', enter: 'Return', return: 'Return', esc: 'Escape', escape: 'Escape', tab: 'Tab', backspace: 'BackSpace', delete: 'Delete', del: 'Delete', space: 'space', up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pageup: 'Page_Up', pagedown: 'Page_Down', page_up: 'Page_Up', page_down: 'Page_Down', insert: 'Insert', printscreen: 'Print' };
const normKeys = (k) => k.split('+').map((p) => { const t = p.trim(); return KEYMAP[t.toLowerCase()] || (/^f\d+$/i.test(t) ? t.toUpperCase() : t); }).join('+');

// xclip stays alive in the background to serve the clipboard. Waiting for it to "finish" (as a normal command run does,
// through its output pipes) meant every pasted text cost the full five-second timeout; hand it the text and move on.
function setClipboard(disp, text) {
  return new Promise((resolve) => {
    let done = false; const fin = () => { if (!done) { done = true; resolve(); } };
    try {
      const c = spawn('xclip', ['-selection', 'clipboard', '-display', disp], { stdio: ['pipe', 'ignore', 'ignore'], detached: true });
      c.on('error', fin); c.stdin.on('error', fin);
      c.stdin.end(text, () => setTimeout(fin, 120)); c.unref();
    } catch { fin(); }
    setTimeout(fin, 2000);
  });
}

export async function desktopAction(botId, a) {
  const d = desks.get(botId); if (!d) throw new Error('desktop not running');
  const xy = (x, y) => [String(Math.round(Math.max(0, Math.min(W - 1, x * SX)))), String(Math.round(Math.max(0, Math.min(H - 1, y * SX))))]; // the bot's coordinates are in its scaled-down picture
  const btn = { left: '1', middle: '2', right: '3' };
  switch (a.action) {
    case 'click': case 'left_click': await xdo(d, ['mousemove', ...xy(a.x, a.y), 'click', (Object.hasOwn(btn, a.button) && btn[a.button]) || '1']); break;
    case 'double_click': await xdo(d, ['mousemove', ...xy(a.x, a.y), 'click', '--repeat', '2', '--delay', '90', '1']); break;
    case 'right_click': await xdo(d, ['mousemove', ...xy(a.x, a.y), 'click', '3']); break;
    case 'move': await xdo(d, ['mousemove', ...xy(a.x, a.y)]); break;
    case 'drag': await xdo(d, ['mousemove', ...xy(a.x, a.y), 'mousedown', '1', 'mousemove', ...xy(a.x2, a.y2), 'mouseup', '1']); break;
    case 'scroll': {
      const n = Math.max(1, Math.min(30, Math.abs(a.amount || 3)));
      const b = a.direction === 'up' ? '4' : a.direction === 'left' ? '6' : a.direction === 'right' ? '7' : '5';
      await xdo(d, [...(a.x != null ? ['mousemove', ...xy(a.x, a.y)] : []), 'click', '--repeat', String(n), '--delay', '40', b]); break;
    }
    case 'type': {
      const text = String(a.text ?? '');
      if (/^[\x20-\x7e\n\t]*$/.test(text) && text.length < 400) {
        await xdo(d, ['type', '--delay', '14', '--', text]);
      } else { // unicode / long text: paste through the RDP clipboard
        await setClipboard(d.disp, text);
        await new Promise((r) => setTimeout(r, 300));
        await xdo(d, ['key', 'ctrl+v']);
      }
      break;
    }
    case 'key': await xdo(d, ['key', '--', normKeys(String(a.keys || a.key))]); break;
    case 'wait': await new Promise((r) => setTimeout(r, Math.min(15, a.seconds || 1) * 1000)); break;
    default: throw new Error('unknown action ' + a.action);
  }
}

// Type a secret straight into the desktop (never shown to the model).
export async function typeSecret(botId, text) {
  const d = desks.get(botId); if (!d) throw new Error('desktop not running');
  text = String(text);
  // Plain keystrokes whenever possible: the value never sits in a clipboard that other programs on the desktop can read.
  if (/^[\x20-\x7e]*$/.test(text) && text.length < 400) return void await xdo(d, ['type', '--delay', '14', '--', text]);
  await run('xclip', ['-selection', 'clipboard', '-display', d.disp], { input: text, timeout: 5000 });
  try { await new Promise((r) => setTimeout(r, 400)); await xdo(d, ['key', 'ctrl+v']); await new Promise((r) => setTimeout(r, 300)); }
  finally { await run('xclip', ['-selection', 'clipboard', '-display', d.disp], { input: '', timeout: 5000 }); }
}

// ---- teach a task: record frames while the user demonstrates -----------------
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

// ---- "My computer": the owner's own user and desktop on this machine ----------------------------------------------------
// server/mypc.mjs decides what should be; this makes it so. The owner is the Linux user "owner": not in the bots' group,
// home folder 700 (no bot can read it, and the owner cannot read a bot's), no route to the server (the host as QEMU's
// NAT presents it, 10.0.2.2, is refused for this user by a firewall rule), no browser channel, and — with smooth mode —
// the only user who may open the machine's graphics device. Its desktop is the standard Ubuntu (GNOME) session, reached
// through xrdp exactly like the bots' desktops; it is installed once, in the background (installStart / installStatus).
const OWNER = 'owner';
const OWNER_DESKTOP_PKGS = 'ubuntu-session gnome-shell gnome-session-bin gnome-settings-daemon gnome-shell-extension-ubuntu-dock gnome-shell-extension-appindicator gnome-shell-extension-desktop-icons-ng yaru-theme-gnome-shell yaru-theme-gtk yaru-theme-icon yaru-theme-sound fonts-ubuntu ubuntu-wallpapers gnome-terminal nautilus gnome-control-center gnome-text-editor gnome-system-monitor gnome-calculator eog evince file-roller xdg-desktop-portal-gnome xdg-user-dirs-gtk dbus-user-session at-spi2-core language-pack-gnome-he';
const OWNER_PREP = (pass, fence = serverAddrs()) => `
set -e
U=${OWNER}
getent group witbox-gpu >/dev/null || groupadd -r witbox-gpu
id $U >/dev/null 2>&1 || useradd -m -s /bin/bash -c 'WitBox owner' $U
# a home kept from an earlier "turn off, keep my files": the user is new and may have another number — the files that
# belonged to the old one are its own again (no link is followed; hard links to others' files are refused by the kernel)
old="$(stat -c %u /home/$U)"; [ "$old" = "$(id -u $U)" ] || chown -R -h --from="$old" $U:$U /home/$U
usermod -aG witbox-gpu $U; gpasswd -d $U bots >/dev/null 2>&1 || true; chmod 700 /home/$U
echo ${shq(OWNER + ':' + pass)} | chpasswd
install -d -m 755 /etc/witbox; echo $U > /etc/witbox/owner-user
# the bots' places stay theirs: their shared folder and their homes are closed to this user
[ -d /srv/shared ] && { setfacl -m u:$U:--- /srv/shared 2>/dev/null || chmod o-rwx /srv/shared; }
for h in /home/*; do [ "$h" = /home/$U ] || [ ! -d "$h" ] || chmod o-rwx "$h"; done
# Chrome without the bots' browser channel
install -d -o $U -g $U -m 700 /home/$U/.witbox; [ -e /home/$U/.witbox/chrome-plain ] || { : > /home/$U/.witbox/chrome-plain; chown $U:$U /home/$U/.witbox/chrome-plain; }
# no route from the owner's session to the server: not its QEMU aliases (10.0.2.2, fec0::2: the server's loopback),
# and not any address the server has (its LAN, tailnet, container bridges, public IPv6 — QEMU's NAT reaches them all)
printf '%s\n' ${fence.map(shq).join(' ')} > /etc/witbox/owner-fence
cat > /usr/local/sbin/witbox-owner-fw <<'FW'
#!/bin/sh
# WitBox: the owner's user may not reach the server (QEMU's aliases for the host and the host's own addresses, in
# /etc/witbox/owner-fence, written by the server); see server/vm.mjs
u="$(cat /etc/witbox/owner-user 2>/dev/null)"; uid="$(id -u "$u" 2>/dev/null)" || exit 0
command -v nft >/dev/null 2>&1 || exit 1
v4="10.0.2.2"; v6="fec0::2"
for a in $(cat /etc/witbox/owner-fence 2>/dev/null); do case "$a" in *:*) v6="$v6, $a";; *.*) v4="$v4, $a";; esac; done
printf 'table inet witbox_owner\\ndelete table inet witbox_owner\\ntable inet witbox_owner {\\n chain out { type filter hook output priority 0; policy accept; ct state established,related accept; meta skuid %s ip daddr { %s } reject; meta skuid %s ip6 daddr { %s } reject; }\\n}\\n' "$uid" "$v4" "$uid" "$v6" | nft -f -
FW
chmod 755 /usr/local/sbin/witbox-owner-fw
command -v nft >/dev/null 2>&1 || apt-get -o DPkg::Lock::Timeout=180 -y -q install nftables >/dev/null 2>&1 || true
printf '[Unit]\\nDescription=WitBox: the owner'"'"'s user cannot reach the server\\nAfter=local-fs.target\\n\\n[Service]\\nType=oneshot\\nRemainAfterExit=yes\\nExecStart=/usr/local/sbin/witbox-owner-fw\\n\\n[Install]\\nWantedBy=multi-user.target\\n' > /etc/systemd/system/witbox-owner-fw.service
systemctl daemon-reload; systemctl enable witbox-owner-fw.service >/dev/null 2>&1 || true
/usr/local/sbin/witbox-owner-fw
nft list table inet witbox_owner >/dev/null 2>&1 || { echo "nofw"; exit 1; }
# the graphics device (smooth mode): its group only, and only the owner is in that group
printf 'SUBSYSTEM=="drm", KERNEL=="renderD*|card*", GROUP="witbox-gpu", MODE="0660", TAG-="uaccess"\\n' > /etc/udev/rules.d/71-witbox-gpu.rules
udevadm control --reload 2>/dev/null; udevadm trigger -s drm 2>/dev/null || true
# the session: Ubuntu's GNOME when it is installed, else the bots' XFCE until it is
cat > /home/$U/.xsession <<'XS'
#!/bin/sh
if [ -x /usr/bin/gnome-shell ] && [ -f /usr/share/gnome-session/sessions/ubuntu.session ]; then
  export XDG_SESSION_TYPE=x11 XDG_CURRENT_DESKTOP=ubuntu:GNOME XDG_SESSION_DESKTOP=ubuntu DESKTOP_SESSION=ubuntu GNOME_SHELL_SESSION_MODE=ubuntu
  exec gnome-session --session=ubuntu
fi
exec xfce4-session
XS
chown $U:$U /home/$U/.xsession; chmod 755 /home/$U/.xsession
cat > /usr/local/bin/witbox-owner-session <<'OS'
#!/bin/sh
# WitBox: every login of the owner's GNOME session — no lock screen (the owner never types this user's password),
# English + Hebrew keyboard (Alt+Shift), Chrome in the dock, animations only in smooth mode (/etc/witbox/owner.conf)
SMOOTH=0; [ -f /etc/witbox/owner.conf ] && . /etc/witbox/owner.conf
g() { gsettings set "$@" 2>/dev/null; }
[ "$SMOOTH" = 1 ] && g org.gnome.desktop.interface enable-animations true || g org.gnome.desktop.interface enable-animations false
g org.gnome.desktop.screensaver lock-enabled false; g org.gnome.desktop.lockdown disable-lock-screen true; g org.gnome.desktop.session idle-delay 0
g org.gnome.desktop.input-sources sources "[('xkb', 'us'), ('xkb', 'il')]"; g org.gnome.desktop.input-sources xkb-options "['grp:alt_shift_toggle']"
if [ ! -e "$HOME/.config/witbox-owner.first" ]; then
  g org.gnome.shell favorite-apps "['google-chrome.desktop', 'org.gnome.Nautilus.desktop', 'org.gnome.Terminal.desktop', 'org.gnome.TextEditor.desktop']"
  g org.gnome.desktop.interface color-scheme prefer-dark; mkdir -p "$HOME/.config" && : > "$HOME/.config/witbox-owner.first"
fi
# the default wallpaper is the WitBox logo; set once, so a wallpaper the owner chooses later stays
W=/usr/share/witbox/desktop/wallpaper-dark.jpg
if [ ! -e "$HOME/.config/witbox-owner.wall" ] && [ -f "$W" ]; then
  g org.gnome.desktop.background picture-uri "file://$W"; g org.gnome.desktop.background picture-uri-dark "file://$W"
  g org.gnome.desktop.background picture-options zoom; g org.gnome.desktop.background primary-color '#0f0f10'
  mkdir -p "$HOME/.config" && : > "$HOME/.config/witbox-owner.wall"
fi
OS
chmod 755 /usr/local/bin/witbox-owner-session
printf '[Desktop Entry]\\nType=Application\\nName=WitBox owner session\\nExec=/usr/local/bin/witbox-owner-session\\nOnlyShowIn=GNOME;\\nNoDisplay=true\\nX-GNOME-Autostart-Phase=Initialization\\n' > /etc/xdg/autostart/witbox-owner-session.desktop
echo prepared`;
const OWNER_INSTALL = `#!/bin/bash
# WitBox: installs Ubuntu's desktop (GNOME) for the owner. Started by the server with systemd-run; progress in $P.
P=/var/lib/witbox/owner-desktop.state; say() { printf '%s %s %s\\n' "$1" "$2" "$3" > $P.tmp && mv -f $P.tmp $P; }
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 NEEDRESTART_MODE=l
# the bots work on this disk too: never fill it (the desktop takes about 3 GB; 2 GB more stay free for them)
free=$(df -Pm / | awk 'NR==2 {print $4}'); [ "\${free:-0}" -ge 5120 ] || { say failed 0 "Not enough free disk space in the bots' computer: \${free:-0} MB free, 5120 MB needed"; exit 1; }
dpkg --configure -a >/dev/null 2>&1 || true   # an install cut by a restart of the machine left dpkg half-done
say running 1 "Updating the package lists"
apt-get -o DPkg::Lock::Timeout=900 update -q >/dev/null 2>&1 || { say failed 0 "The package lists could not be updated (no internet?)"; exit 1; }
want=""; for p in ${OWNER_DESKTOP_PKGS}; do apt-cache show "$p" >/dev/null 2>&1 && want="$want $p"; done
apt-get -o DPkg::Lock::Timeout=900 -y -q --no-install-recommends -o APT::Status-Fd=3 install $want 3> >(while IFS=: read -r k _ pct msg; do pct="\${pct%%.*}"; case "$k" in dlstatus) say running $(( 2 + pct * 38 / 100 )) "Downloading";; pmstatus) say running $(( 40 + pct * 58 / 100 )) "Installing";; esac; done) >/var/lib/witbox/owner-desktop.log 2>&1 || { dpkg --configure -a >>/var/lib/witbox/owner-desktop.log 2>&1; apt-get clean; say failed 0 "Installing the desktop failed: $(tail -n 2 /var/lib/witbox/owner-desktop.log | tr '\\n' ' ' | cut -c1-200)"; exit 1; }
# never a login screen on the machine's own display: the owner's desktop is reached through xrdp, like the bots' ones
systemctl disable --now gdm3 >/dev/null 2>&1; systemctl set-default multi-user.target >/dev/null 2>&1
[ -x /usr/bin/gnome-shell ] && [ -f /usr/share/gnome-session/sessions/ubuntu.session ] || { say failed 0 "The desktop was installed but its session is missing"; exit 1; }
say done 100 ok`;
/** Every address of this server (but loopback and link-local): the owner's firewall refuses them all. */
export function serverAddrs() {
  // `ip` lists every address, also of an interface that is down (a container bridge without containers): the kernel
  // still answers on it; Node's own list leaves those out
  const all = [];
  try { for (const m of execFileSync('ip', ['-o', 'addr', 'show'], { encoding: 'utf8', timeout: 5000 }).matchAll(/\binet6? ([0-9a-fA-F:.]+)\//g)) all.push(m[1]); } catch {}
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) all.push(String(a.address || '').split('%')[0]);
  return [...new Set(all.filter((ip) => net.isIP(ip) && !/^fe80:/i.test(ip) && !/^127\./.test(ip) && ip !== '::1'))].sort();
}
// The server's addresses change (another network, a new tailnet address): the owner's firewall is set again at every
// open from closed, so it never lags more than one session behind.
const OWNER_FENCE = (fence = serverAddrs()) => `[ -x /usr/local/sbin/witbox-owner-fw ] || exit 0; printf '%s\n' ${fence.map(shq).join(' ')} > /etc/witbox/owner-fence.new && mv -f /etc/witbox/owner-fence.new /etc/witbox/owner-fence && /usr/local/sbin/witbox-owner-fw && nft list table inet witbox_owner >/dev/null && echo fenced`;
// The same list for the bots' accounts (vm/pc-setup.sh, witbox-bots-fw). Without it a bot's program reaches the server's
// tailnet address through QEMU's NAT, where `tailscale serve` sees a connection from the server's own node and signs
// it with the owner's login: the whole API, no card. Set whenever the VM is seen ready and again when the list changes.
const BOTS_FENCE = (fence = serverAddrs()) => `[ -x /usr/local/sbin/witbox-bots-fw ] || { echo nofw; exit 0; }; install -d -m 755 /etc/witbox; printf '%s\n' ${fence.map(shq).join(' ')} > /etc/witbox/bots-fence.new && mv -f /etc/witbox/bots-fence.new /etc/witbox/bots-fence && /usr/local/sbin/witbox-bots-fw && nft list table inet witbox_bots | grep -q 'daddr {' && echo fenced`;
let botsFenced = '';
export async function fenceBots({ force = false } = {}) {
  const list = serverAddrs(), key = list.join(' ');
  if (!list.length || (key === botsFenced && !force)) return { ok: true, changed: false };
  const r = await pcExec(BOTS_FENCE(list), { timeout: 30000 });
  if (!r.stdout.includes('fenced')) { console.error('the bots\' firewall could not be set:', (r.stdout + r.stderr).trim().slice(-200)); return { ok: false }; }
  botsFenced = key; return { ok: true, changed: true };
}
setInterval(() => { if (pcChecked) fenceBots().catch(() => {}); }, 5 * 60000).unref(); // another network, a new tailnet address
const ownerDesk = (pass) => ({ id: 'mypc', name: 'My computer', pcUser: OWNER, pcPass: pass });
export const owner = {
  user: OWNER,
  /** The owner's user exists, is isolated, and has this password (idempotent). */
  async prepare({ pass }) {
    const r = await pcExec(OWNER_PREP(pass), { timeout: 300000 });
    return r.stdout.includes('prepared') ? { ok: true } : { ok: false, error: (r.stdout + r.stderr).trim().slice(-300) || 'no answer from the bots\' computer' };
  },
  /** Ubuntu's desktop: start installing it in the background (no-op when it is there). */
  async installStart() {
    const r = await pcExec(`[ -x /usr/bin/gnome-shell ] && [ -f /usr/share/gnome-session/sessions/ubuntu.session ] && { echo "done 100 ok" > /var/lib/witbox/owner-desktop.state; echo already; exit 0; }
      systemctl is-active --quiet witbox-owner-desktop && { echo busy; exit 0; }
      install -d -m 700 /var/lib/witbox; cat > /var/lib/witbox/owner-desktop.sh <<'WBI'\n${OWNER_INSTALL}\nWBI
      echo "running 0 Starting" > /var/lib/witbox/owner-desktop.state
      systemd-run --unit=witbox-owner-desktop --collect --quiet bash /var/lib/witbox/owner-desktop.sh && echo started`, { timeout: 60000 });
    return { ok: /already|busy|started/.test(r.stdout), error: r.stderr.trim().slice(-200) };
  },
  /** → {state: 'none'|'running'|'done'|'failed', pct, msg} */
  async installStatus() {
    const r = await pcExec(`cat /var/lib/witbox/owner-desktop.state 2>/dev/null || echo "none 0 -"; systemctl is-active witbox-owner-desktop 2>/dev/null | head -n1`, { timeout: 30000 });
    const [line, unit] = r.stdout.trim().split('\n'), m = /^(\w+) (\d+) (.*)$/.exec(line || '');
    if (!m) return { state: 'none', pct: 0, msg: '' };
    const st = m[1] === 'running' && unit !== 'active' && unit !== 'activating' ? 'failed' : m[1]; // the machine restarted in the middle
    return { state: st, pct: Number(m[2]), msg: st === 'failed' && m[1] === 'running' ? 'The installation was interrupted' : m[3] };
  },
  /** Administrator rights for the owner (applied by mypc.mjs only while the desktop is closed). */
  async sudo(on) {
    const r = await pcExec(on ? `echo '${OWNER} ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/witbox-owner && chmod 440 /etc/sudoers.d/witbox-owner && echo ok` : 'rm -f /etc/sudoers.d/witbox-owner && echo ok', { timeout: 30000 });
    if (!r.stdout.includes('ok')) throw new Error('the administrator switch could not be applied: ' + (r.stderr || r.stdout).slice(-200));
  },
  /** The owner's firewall with the server's current addresses (VM: at every open from closed). */
  async fence() { const r = await pcExec(OWNER_FENCE(), { timeout: 30000 }); if (!r.stdout.includes('fenced')) throw new Error('the owner\'s firewall could not be set: ' + (r.stderr || r.stdout).trim().slice(-200)); },
  /** Animations of the desktop (smooth mode), read at each login. */
  async look({ smooth }) { await pcExec(`install -d -m 755 /etc/witbox && echo SMOOTH=${smooth ? 1 : 0} > /etc/witbox/owner.conf`, { timeout: 30000 }); },
  /** Is anything of the owner running on the machine (an open or sleeping session)? */
  // No answer is not "no": callers treat a throw as unknown (the clock keeps the session; the sudo switch stays locked)
  async alive() { const r = await pcExec(`pgrep -u ${OWNER} -c >/dev/null 2>&1 && echo alive-yes || echo alive-no`, { timeout: 30000 }); if (!/alive-(yes|no)/.test(r.stdout)) throw Object.assign(new Error('the bots\' computer did not answer'), { status: 503 }); return r.stdout.includes('alive-yes'); },
  async open(pass, size) { await ensureDesktop(ownerDesk(pass), size); return desktopInfo('mypc'); },
  info: () => desktopInfo('mypc'),
  display: () => displayOf('mypc'),
  /** Log the owner out: every program closed, the memory is the bots' again. */
  async logout() {
    stopDesktop('mypc');
    await pcExec(`loginctl terminate-user ${OWNER} >/dev/null 2>&1; sleep 1; pkill -KILL -u ${OWNER} >/dev/null 2>&1; true`, { timeout: 60000 }).catch(() => {});
  },
  /** The owner's user and (files: true) its home folder go. */
  async remove({ files }) {
    await owner.logout();
    await pcExec(`rm -f /etc/sudoers.d/witbox-owner /etc/witbox/owner-user /etc/witbox/owner.conf; nft delete table inet witbox_owner 2>/dev/null; systemctl disable witbox-owner-fw.service >/dev/null 2>&1
      for m in $(awk '$2 ~ /\\/witbox\\/owner-share$/ { print $2 }' /proc/mounts); do pkill -KILL -f -- " $m\\$" ; umount -l "$m"; rmdir "$m"; done 2>/dev/null
      ${files ? `userdel -r ${OWNER} 2>/dev/null` : `userdel ${OWNER} 2>/dev/null`}; true`, { timeout: 120000 }).catch(() => {});
  },
  /**
   * The folder shared with the bots: "name" in the owner's home; each bot in openTo sees it at ~/witbox/owner-share
   * (bindfs as that bot, files created there belong to the owner), every other bot does not. Closing kills that bot's
   * bindfs process: at that moment every access through it fails, also of a program that is inside the folder right now.
   */
  async share({ name, openTo }) {
    const src = '/home/' + OWNER + '/' + name, users = state.bots.filter((b) => b.pcUser).map((b) => [b.pcUser, openTo.has(b.id)]);
    const r = await pcExec(`
      S=${shq(src)}; id ${OWNER} >/dev/null 2>&1 || { echo noowner; exit 0; }
      install -d -o ${OWNER} -g ${OWNER} -m 700 "$S"
      command -v bindfs >/dev/null || apt-get install -y -q bindfs >/dev/null 2>&1 || { echo nobindfs; exit 0; }
      close() { m=/home/$1/witbox/owner-share; pkill -KILL -f -- "bindfs.* $m\\$" 2>/dev/null; mountpoint -q "$m" 2>/dev/null || grep -q " $m " /proc/mounts && umount -l "$m" 2>/dev/null; [ -d "$m" ] && rmdir "$m" 2>/dev/null; true; }
      open() { id "$1" >/dev/null 2>&1 || return 0; m=/home/$1/witbox/owner-share; mountpoint -q "$m" && return 0; grep -q " $m " /proc/mounts && umount -l "$m"
        install -d -o "$1" -g "$1" /home/$1/witbox "$m" && bindfs -o attr_timeout=0,entry_timeout=0,negative_timeout=0 --force-user="$1" --force-group="$1" --create-for-user=${OWNER} --create-for-group=${OWNER} --perms=u=rwX:go= --chown-ignore --chgrp-ignore "$S" "$m" || echo "mountfail $1"; }
      ${users.map(([u, o]) => `${o ? 'open' : 'close'} ${u}`).join('\n      ')}
      echo shared`, { timeout: 120000 });
    return r.stdout.includes('shared') ? { ok: !/mountfail/.test(r.stdout) } : { ok: false, error: (r.stdout + r.stderr).trim().slice(-200) };
  },
  async setClipboard(text) { const d = desks.get('mypc'); if (!d) throw new Error('desktop not running'); await setClipboard(d.disp, String(text)); },
  async getClipboard() { const d = desks.get('mypc'); if (!d) throw new Error('desktop not running'); const r = await run('xclip', ['-selection', 'clipboard', '-o', '-display', d.disp], { timeout: 5000 }); return r.code === 0 ? r.stdout : ''; },
  async type(text) { await desktopAction('mypc', { action: 'type', text }); },
};
// ---- restarting the machine itself (smooth mode changes its graphics device) --------------------------------------
/** Turn the machine off and on again: through its service, or — a development machine without one — by itself. */
export async function vmRestart() {
  stopAllDesktops(); forgetShares();
  if (VM_SERVICE) { await run('sudo', ['-n', 'systemctl', 'stop', VM_SERVICE], { timeout: 180000 }); await run('sudo', ['-n', 'systemctl', 'start', VM_SERVICE], { timeout: 60000 }); }
  else {
    await pcExec('systemctl poweroff', { timeout: 15000 }).catch(() => {});
    for (let i = 0; i < 90 && (await run('pgrep', ['-f', `name ${VM_NAME}( |,|$)`])).code === 0; i++) await new Promise((r) => setTimeout(r, 2000));
    vmCache.t = 0; await vmStart();
  }
  vmCache.t = 0; pcChecked = setupDone = false;
}
export const vmName = () => VM_NAME;
