// The bots' computer, whichever way this install runs it. The rest of the server imports only this file.
//   PC_BACKEND=vm (default)   vm.mjs  — one shared Ubuntu virtual machine (QEMU/KVM), a Linux user and a desktop per bot
//   PC_BACKEND=containers     vmc.mjs — one rootless podman container per bot, for hosts that cannot run the machine
// Set in data/config.env at install time. Importing a backend has side effects (timers, folders), so exactly one is
// loaded, here, once. Whatever only one backend has by nature is given to the other below, so callers never ask which
// one is active — except to choose words (BACKEND) for people and for the bots.
//
// The interface (same contract on both backends):
//   BACKEND                         'vm' | 'containers'
//   DESKTOP_SIZE {W,H}              the size of the screenshots a bot works from
//   DESK_HOST                       the address at which a bot's computer reaches the desk channel of desk.mjs
//   run(cmd, args, opts)            run a program on the server -> {code, stdout, stderr}; never throws
//   vmStatus()                      {backend, ready, running, cpus, memGb, os, problem?}; cached a few seconds
//   vmStart()                       bring the backend up (boot the machine / check that containers can run)
//   health({force}) / lastHealth()  {ok, checkedAt, problems[]} in sentences a bot can act on; never throws
//   ensurePcSetup({force})          apply the setup of the computer(s) (VM: pc-setup.sh; containers: build the image)
//   ensurePcUser(bot)               the bot has its place on the computer and its sudo switch is applied; sets bot.pcUser
//   ensureShare(bot)                the bot's shared folders and their desktop shortcuts are in place -> boolean
//   forgetShares()                  the shared folders must be verified again
//   removePcUser(bot)              the bot was deleted: its user / container and home folder go
//   pcExec(script, {user, bot, timeout})   bash on the bot's computer as the bot ({user: bot.pcUser, bot}) -> {code, stdout, stderr}
//   copyFile(bot, 'from_pc'|'to_pc', pcPath, localPath)   one file, as the bot -> {code, stderr}
//   writeDeskConfig(bot, json)      write the chat sidebar's settings into the bot's home -> boolean
//   pcOn(bot)                       can this bot's computer be reached right now without starting anything -> boolean
//   pcList()                        per-bot computers [{id, state, memMb, stale}] where each bot has its own, else null
//   sudoChanged(bot)                bot.pcSudo was just changed: apply it now if the backend can
//   resetPc(bot, {wipeHome})        reset ONE bot's computer (containers only; the VM is reset as a whole machine)
//   machine(action, {bot, wipeHome, notify})   the buttons of Settings -> Computer: start | restart | shutdown | update | snapshot | reset
//   desktopInfo(botId)              {running, takeover, shared, teaching, width, height, vncPort | vncSocket} | {running:false}
//   vncTarget(botId)                what net.connect() takes to reach that desktop's VNC server, or null
//   ensureDesktop(bot) / stopDesktop(botId) / stopAllDesktops()   the server's connection to a bot's desktop
//   adminDesktop(action)            the administrator's desktop of the shared machine (VM only) -> desktopInfo
//   hooks.beforeDesktop(bot)        called before a desktop is shown; hooks.pcReset(bot): the bot's home may be new
//   setTakeover / setShared / waitTakeoverEnd / screenshot / desktopAction / typeSecret / teachStart / teachStop
//   shutdown()                      the server is exiting: let go of the desktops (containers: turn the computers off)
import fs from 'node:fs';
import path from 'node:path';
import { DATA, ROOT, CONFIG, state, save } from './store.mjs';

export const BACKEND = (process.env.PC_BACKEND || CONFIG.PC_BACKEND || 'vm').toLowerCase() === 'containers' ? 'containers' : 'vm';
const m = await import(BACKEND === 'containers' ? './vmc.mjs' : './vm.mjs');
const C = BACKEND === 'containers';

export const { DESKTOP_SIZE, hooks, run, vmStart, health, lastHealth, ensurePcSetup, ensurePcUser, ensureShare, forgetShares, removePcUser, pcExec,
  desktopInfo, ensureDesktop, stopDesktop, stopAllDesktops, setTakeover, setShared, waitTakeoverEnd, screenshot, desktopAction, typeSecret, teachStart, teachStop } = m;

export const vmStatus = async () => ({ backend: BACKEND, ...(await m.vmStatus()) });
// "My computer" (mypc.mjs): the owner's own user / container and desktop; restarting the machine itself (VM only).
export const owner = m.owner, IMAGE = m.IMAGE || null;
export const vmRestart = m.vmRestart || (async () => { await m.stopAll(); });
export const vmName = m.vmName || (() => null);
export const DESK_HOST = m.DESK_HOST || '10.0.2.2'; // the host as the virtual machine sees it (QEMU user networking)
export const vncTarget = (botId) => { const d = m.desktopInfo(botId); return !d.running ? null : d.vncSocket || { port: d.vncPort, host: '127.0.0.1' }; };

const shq = (v) => "'" + String(v).replace(/'/g, "'\\''") + "'";
const NA = (what) => Object.assign(new Error(what), { status: 400 });

export const copyFile = m.copyFile || (async (bot, direction, pcPath, local) => {
  const remote = `${bot.pcUser}@127.0.0.1:${pcPath}`;
  const r = await m.run('scp', direction === 'from_pc' ? [...m.scpArgs(), remote, local] : [...m.scpArgs(), local, remote], { timeout: 300000 });
  return { code: r.code, stderr: r.stderr };
});
// VM: root writes it, the bot's user owns it, nobody else can read it.
export const writeDeskConfig = m.writeDeskConfig || (async (bot, cfg) => {
  const u = bot.pcUser, f = `/home/${u}/.config/witbox-chat.json`;
  const r = await m.pcExec(`install -d -o ${u} -g ${u} /home/${u}/.config && umask 077 && printf %s ${shq(cfg)} > ${f}.new && chown ${u}:${u} ${f}.new && chmod 600 ${f}.new && mv -f ${f}.new ${f} && echo cfgok`).catch(() => ({ stdout: '' }));
  return r.stdout.includes('cfgok');
});
export const pcOn = m.pcOn || (async () => (await m.vmStatus()).ready); // one machine: every bot's place in it is reachable while it runs
export const pcList = m.pcList || (async () => null);
// The VM applies the switch at the bot's next shell command (ensurePcUser); a container that is on gets it right away.
export const sudoChanged = async (bot) => { if (C && await m.pcOn(bot)) await m.ensurePcUser(bot); };
export const resetPc = m.resetPc || (() => { throw NA('One bot\'s computer cannot be reset by itself here: all bots share one machine (Settings → Computer resets it to its snapshot)'); });

const adminBot = () => ({ id: 'admin', name: 'Administrator', pcUser: m.ADMIN_USER, pcPass: fs.readFileSync(path.join(DATA, 'vm_admin_pass'), 'utf8').trim() });
export async function adminDesktop(action) {
  if (C) throw NA('There is no administrator desktop with containers: each bot has its own computer (give the bot admin rights in its settings instead)');
  if (action === 'start' || action === 'takeover') { await m.ensureDesktop(adminBot()); m.setTakeover('admin', true); }
  else if (action === 'stop') m.stopDesktop('admin');
  return m.desktopInfo('admin');
}

// notify(title, body): tells the user how a long action ended. Returns {started:true} for actions that go on in the background, else the status.
export async function machine(action, { bot = null, wipeHome = false, notify = () => {} } = {}) {
  if (C) {
    if (action === 'start') await m.vmStart();
    else if (action === 'restart' || action === 'shutdown') await m.stopAll(); // nothing to boot: each computer starts again when its bot needs it
    else if (action === 'update') {
      const T = (he, en) => (state.settings.language === 'en' ? en : he);
      m.ensurePcSetup({ force: true }).then((r) => notify(r.ok ? T('המחשבים של הבוטים עודכנו', 'The bots\' computers were updated') : T('עדכון המחשבים של הבוטים נכשל', 'Updating the bots\' computers failed'), r.ok ? T('כל בוט מקבל את העדכון כשמאפסים את המחשב שלו (הגדרות ← מחשב).', 'Each bot gets the update when its computer is reset (Settings → Computer).') : String(r.error || '').slice(-300)));
      return { started: true };
    } else if (action === 'reset') {
      if (!bot) throw NA('Which bot? With containers each bot\'s computer is reset by itself');
      await m.resetPc(bot, { wipeHome });
    } else if (action === 'snapshot') throw NA('There are no snapshots with containers: a reset returns a bot\'s computer to the clean image');
    return vmStatus();
  }
  if (bot) return resetPc(bot);
  const svc = (verb, timeout) => (m.VM_SERVICE ? m.run('sudo', ['-n', 'systemctl', verb, m.VM_SERVICE], { timeout }) : verb === 'start' ? m.vmStart() : m.pcExec('systemctl poweroff', { timeout: 15000 }).catch(() => {}));
  if (action === 'start') await m.vmStart();
  if (action === 'restart') { m.vmRestart().catch((e) => console.error('restart of the shared computer:', e.message)); return { started: true }; }
  if (action === 'update') { m.pcExec('apt-get update -q && apt-get -y -q dist-upgrade && apt-get -y -q autoremove', { timeout: 40 * 60000 }).then((r) => notify(r.code === 0 ? 'המחשב המשותף עודכן' : 'עדכון המחשב המשותף נכשל', r.code === 0 ? 'כל החבילות מעודכנות.' : (r.stderr || '').slice(-300))); return { started: true }; }
  if (action === 'snapshot' || action === 'reset') {
    const reset = action === 'reset'; m.stopAllDesktops(); m.forgetShares();
    (async () => {
      const img = path.join(ROOT, 'vm/ubuntu.qcow2');
      await svc('stop', 120000);
      const r = await m.run('qemu-img', ['snapshot', reset ? '-a' : '-c', 'clean', img], { timeout: 300000 });
      if (reset && r.code === 0) { for (const bt of state.bots) bt.pcSudoApplied = null; save(); }
      await svc('start', 60000);
      notify(r.code === 0 ? (reset ? 'המחשב המשותף אופס' : 'נשמרה תמונת מצב של המחשב המשותף') : 'הפעולה על המחשב המשותף נכשלה', r.code === 0 ? 'המחשב עולה מחדש.' : (r.stderr || '').slice(-300));
    })();
    return { started: true };
  }
  if (action === 'shutdown') { m.stopAllDesktops(); await m.pcExec('systemctl poweroff').catch(() => {}); }
  return vmStatus();
}

// The VM outlives the server (the bots' programs keep running); containers are the server's own children and are turned off with it.
export async function shutdown() { if (C) await Promise.race([m.stopAll().catch(() => {}), new Promise((r) => setTimeout(r, 25000))]); else m.stopAllDesktops(); }
