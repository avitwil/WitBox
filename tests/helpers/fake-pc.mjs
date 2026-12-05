// A bot "computer" for tests: commands run in a local bash, and `witbox-cdp` on its PATH is the real helper
// (vm/desktop/witbox.py) pointed at a headless Chrome the test started (FAKE_PC_CDP_PORT). Everything a test may want
// to look at afterwards is recorded in `log`.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const log = { exec: [], actions: [], typed: [], shots: 0 };
export const DESKTOP_SIZE = { W: 1280, H: 800 }, hooks = {}, DESK_HOST = '127.0.0.1';
const BIN = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-fakepc-'));
const HELPER = path.resolve(import.meta.dirname, '../../vm/desktop');
fs.writeFileSync(path.join(BIN, 'witbox-cdp'), `#!/bin/sh\nexec python3 -c "import sys; sys.path.insert(0,'${HELPER}'); import witbox; witbox.channel_port=lambda: int('$FAKE_PC_CDP_PORT'); witbox._listener_is_mine=lambda p: True; sys.argv=['witbox-cdp']+sys.argv[1:]; witbox.main()" "$@"\n`, { mode: 0o755 });
export const run = (cmd, args, { timeout = 60000, input } = {}) => new Promise((res) => {
  const p = spawn(cmd, args, { env: { ...process.env, PATH: BIN + ':' + process.env.PATH }, stdio: ['pipe', 'pipe', 'pipe'] }); let o = '', e = '';
  const t = setTimeout(() => p.kill('SIGKILL'), timeout);
  p.stdout.on('data', (d) => (o += d)); p.stderr.on('data', (d) => (e += d)); p.on('error', () => { clearTimeout(t); res({ code: 127, stdout: o, stderr: e }); });
  p.on('close', (code) => { clearTimeout(t); res({ code: code ?? 1, stdout: o, stderr: e }); }); p.stdin.on('error', () => {}); p.stdin.end(input || '');
});
export const pcExec = async (script, { timeout } = {}) => { log.exec.push(script); return run('bash', ['-s'], { timeout, input: script + '\n' }); };
export const vmStatus = async () => ({ ready: true, running: true, cpus: 2, memGb: 2, os: 'test' });
export const vmStart = async () => {}, health = async () => ({ ok: true, checkedAt: Date.now(), problems: [] }), lastHealth = () => null, ensurePcSetup = async () => {};
export const ensurePcUser = async (bot) => { bot.pcUser ||= 'bot'; }, ensureShare = async () => true, forgetShares = () => {}, removePcUser = async () => {};
export const pcOn = async () => true, pcList = async () => [];
const desks = new Map();
export const desktopInfo = (id) => (desks.has(id) ? { running: true, takeover: false, shared: false, teaching: false, width: 1280, height: 800 } : { running: false });
export const ensureDesktop = async (bot) => { bot.pcUser ||= 'bot'; desks.set(bot.id, {}); }, stopDesktop = (id) => desks.delete(id), stopAllDesktops = () => desks.clear(), stopAll = async () => {};
export const setTakeover = () => {}, setShared = () => {}, waitTakeoverEnd = async () => {};
export const screenshot = async () => { log.shots++; return Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AN//Z', 'base64'); };
export const desktopAction = async (id, a) => { log.actions.push(a); }, typeSecret = async (id, text) => { log.typed.push(text); };
export const teachStart = () => {}, teachStop = () => null, shutdown = async () => {}, scpArgs = () => [], ADMIN_USER = 'admin';
export const copyFile = async (bot, dir, pcPath, local) => { try { if (dir === 'from_pc') fs.copyFileSync(pcPath, local); else fs.copyFileSync(local, pcPath); return { code: 0, stderr: '' }; } catch (e) { return { code: 1, stderr: e.message }; } }; export const writeDeskConfig = async () => true; export const resetPc = async () => {};
// "My computer" (server/mypc.mjs) on the stand-in: every call is recorded in owner.log; FAKE_OWNER_ALIVE (a file) says
// whether a session of the owner is still running (a server restarted in a test sees the same answer).
const ownerDesk = { running: false };
export const owner = {
  user: 'bot', log: [], openTo: new Set(), gates: {}, sudoOn: false,
  prepare: async (o) => { owner.log.push(['prepare']); return { ok: !!o.pass }; },
  installStart: async () => ({ ok: true }), installStatus: async () => ({ state: 'done', pct: 100, msg: '' }),
  sudo: async (on) => { owner.log.push(['sudo', on]); owner.sudoOn = on; },
  look: async (o) => { owner.log.push(['look', o]); },
  alive: async () => (process.env.FAKE_OWNER_ALIVE ? fs.existsSync(process.env.FAKE_OWNER_ALIVE) : ownerDesk.running),
  open: async (pass, size, o = {}) => { owner.log.push(['open', size, o]); Object.assign(ownerDesk, { running: true, width: size.w, height: size.h }); if (process.env.FAKE_OWNER_ALIVE) fs.writeFileSync(process.env.FAKE_OWNER_ALIVE, '1'); if (o.sudo !== undefined) owner.sudoOn = o.sudo; return { ...ownerDesk }; },
  resize: async (pass, size) => { owner.log.push(['resize', size]); Object.assign(ownerDesk, { width: size.w, height: size.h }); return { ...ownerDesk }; },
  info: () => ({ ...ownerDesk }), display: () => (ownerDesk.running ? process.env.FAKE_OWNER_DISPLAY || null : null), vnc: () => (ownerDesk.running ? process.env.FAKE_OWNER_VNC || null : null),
  logout: async () => { owner.log.push(['logout']); await new Promise((r) => setTimeout(r, Number(process.env.FAKE_OWNER_LOGOUT_MS) || 0)); ownerDesk.running = false; if (process.env.FAKE_OWNER_ALIVE) fs.rmSync(process.env.FAKE_OWNER_ALIVE, { force: true }); },
  remove: async (o) => { owner.log.push(['remove', o]); ownerDesk.running = false; },
  share: async ({ openTo }) => { owner.openTo = new Set(openTo); owner.log.push(['share', [...openTo]]); return { ok: true }; },
  shareGate: async (bot, open) => { owner.gates[bot.id] = open; return { ok: true }; },
  setClipboard: async (t) => { owner.log.push(['clip', t]); }, getClipboard: async () => 'from the desktop', type: async (t) => { owner.log.push(['type', t]); },
};
export const vmRestart = async () => { owner.log.push(['vmRestart']); };
export const IMAGE = 'fake-image';
