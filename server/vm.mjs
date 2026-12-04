// Shared computer (Ubuntu Server VM under QEMU/KVM) + per-bot desktops.
// Each bot = its own Linux user + its own XFCE desktop session (xrdp), rendered into a private
// headless X display (Xvfb) on the host by xfreerdp. The bot drives it with xdotool/screenshots,
// the user watches / takes over through x11vnc -> WebSocket -> noVNC in the UI.
import { spawn, execFile } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA, ROOT, CONFIG, state, save, emit, botDir, shareDir } from './store.mjs';

const onPath = (bin) => (process.env.PATH || '').split(':').some((d) => d && fs.existsSync(path.join(d, bin)));
const XFREERDP = ['xfreerdp3', 'xfreerdp'].find(onPath) || 'xfreerdp'; // FreeRDP 3 is the default on newer distributions
export const VM_CPUS = Number(CONFIG.VM_CPUS) || 6, VM_RAM_GB = Number(CONFIG.VM_RAM_GB) || 16;

const RDP_PORT = 13389, SSH_PORT = 10022;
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
    if (input != null) { c.stdin.write(input); c.stdin.end(); }
  });
}

let vmCache = { t: 0, v: null };
export async function vmStatus() {
  if (Date.now() - vmCache.t < 4000 && vmCache.v) return vmCache.v;
  const running = (await run('pgrep', ['-f', 'name witbox-pc'])).code === 0;
  const [rdp, ssh] = await Promise.all([portOpen(RDP_PORT), portOpen(SSH_PORT)]);
  const ready = running && rdp && ssh && fs.existsSync(path.join(DATA, 'vm_ready'));
  vmCache = { t: Date.now(), v: { running, rdp, ssh, ready, cpus: VM_CPUS, memGb: VM_RAM_GB, os: OS_NAME } };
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
    const ver = crypto.createHash('sha1').update(src).update(assets).digest('hex').slice(0, 12);
    const head = `export WITBOX_SETUP_VERSION=${ver}${force ? ' WITBOX_SETUP_FORCE=1' : ''}\n` + (assets.length ? `if [ -n "$WITBOX_SETUP_FORCE" ] || [ "$(cat /var/lib/witbox/pc-setup.version 2>/dev/null)" != "${ver}" ]; then export WITBOX_DESKTOP_IN=/usr/share/witbox/desktop.in.$$; trap 'rm -rf "$WITBOX_DESKTOP_IN"' EXIT; mkdir -p "$WITBOX_DESKTOP_IN"; base64 -d <<'WITBOX_ASSETS' | tar -x -C "$WITBOX_DESKTOP_IN"\n${assets.toString('base64').replace(/(.{76})/g, '$1\n')}\nWITBOX_ASSETS\nfi\n` : '');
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
  (async () => { await ensurePcSetup(); const h = await health({ force: true }); if (!h.ok) console.log('shared computer health:', h.problems.join('; ')); })().catch(() => {});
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
  if (ok) shared.set(bot.id, Date.now()); else { shared.delete(bot.id); if (!/noshare/.test(r.stdout)) console.error('shared folder', bot.id, (r.stdout + r.stderr).trim().slice(-300)); }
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

function spawnLogged(name, cmd, args, env) {
  const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stderr.on('data', () => {}); p.stdout.on('data', () => {});
  p.on('error', (e) => console.error(name, e.message));
  return p;
}

export function desktopInfo(botId) {
  const d = desks.get(botId);
  return d ? { running: true, takeover: !!d.takeover, shared: !!d.shared, teaching: !!d.teach, width: W, height: H, vncPort: 5900 + d.n } : { running: false };
}

export const hooks = { beforeDesktop: null }; // set by desk.mjs: writes the chat sidebar's settings into the bot user's home
export async function ensureDesktop(bot) {
  let d = desks.get(bot.id);
  if (d && d.procs.rdp.exitCode === null && d.procs.xvfb.exitCode === null) return d;
  if (d) stopDesktop(bot.id);
  const vm = await vmStatus();
  if (!vm.ready) throw new Error('The shared computer is not ready yet (VM ' + (vm.running ? 'is still starting' : 'is off') + ').');
  if (bot.id !== 'admin') { await ensurePcUser(bot); await ensureShare(bot).catch(() => false); await hooks.beforeDesktop?.(bot)?.catch?.(() => {}); }
  let n = 100; const used = usedDisplays();
  while (used.has(n) || fs.existsSync(`/tmp/.X11-unix/X${n}`)) n++;
  const disp = ':' + n;
  const xvfb = spawnLogged('xvfb', 'Xvfb', [disp, '-screen', '0', `${W}x${H}x24`, '-nolisten', 'tcp', '-ac']);
  await new Promise((r) => setTimeout(r, 700));
  const startRdp = () => spawnLogged('rdp', XFREERDP, [`/v:127.0.0.1:${RDP_PORT}`, `/u:${bot.pcUser}`, `/p:${bot.pcPass}`, '/cert:ignore',
    `/size:${W}x${H}`, '/f', '/bpp:24', '+clipboard', '/network:lan', '/auto-reconnect', '/auto-reconnect-max-retries:20', '-grab-keyboard',
    '/audio-mode:2'], { DISPLAY: disp });
  const rdp = startRdp();
  const vnc = spawnLogged('vnc', 'x11vnc', ['-display', disp, '-localhost', '-rfbport', String(5900 + n), '-forever', '-shared', '-nopw', '-quiet', '-noxdamage', '-repeat', '-xkb']);
  d = { n, disp, procs: { xvfb, rdp, vnc }, takeover: false, teach: null };
  desks.set(bot.id, d);
  rdp.on('exit', () => { if (desks.get(bot.id) === d) { stopDesktop(bot.id); } });
  await new Promise((r) => setTimeout(r, 6000));
  // the session may have just changed size (or be brand new): let the desktop look and the sidebar settle for it
  if (bot.id !== 'admin' && bot.pcUser) pcExec(`[ -x /usr/local/sbin/witbox-sessions ] && /usr/local/sbin/witbox-sessions ${bot.pcUser}`, { timeout: 200000 }).catch(() => {});
  emit('desktop', { botId: bot.id, desktop: desktopInfo(bot.id) });
  return d;
}

export function stopDesktop(botId) {
  const d = desks.get(botId);
  if (!d) return;
  desks.delete(botId);
  for (const p of Object.values(d.procs)) { try { p.kill('SIGTERM'); } catch {} }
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
    case 'click': case 'left_click': await xdo(d, ['mousemove', ...xy(a.x, a.y), 'click', btn[a.button] || '1']); break;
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
