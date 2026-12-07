// "My computer" (server/mypc.mjs, gpu.mjs, stream.mjs): the owner's own desktop. Real code against a stand-in computer
// backend (tests/helpers/fake-pc.mjs `owner`, which records every call), real turns of a bot through the mock model for
// the shared folder and the file gate, a real second server process for "survives a restart", a fake /sys and fake
// QEMU / ffmpeg for the graphics-card tests, the real vm/run-vm.sh with a fake QEMU for its fallback, and — when Xvfb
// and ffmpeg are here — a real H.264 capture through the stream socket code.
//   node tests/mycomputer.test.mjs [--only name-part]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { register } from 'node:module';
import { EventEmitter } from 'node:events';
import { startMock } from './mock-llm.mjs';

register('./helpers/fake-pc-hooks.mjs', import.meta.url);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'witbox-mypc-test-'));
process.env.WITBOX_DATA = path.join(TMP, 'data');
process.env.PC_BACKEND = 'containers';
process.env.WITBOX_MYPC_TICK_MS = '3600000'; // the test calls tick() itself
fs.mkdirSync(process.env.WITBOX_DATA, { recursive: true });
// an install of 1.20: its state.json, without anything of "My computer"
const OLD = { bots: [{ id: 'oldbot1', name: 'Old', model: 'claude-sonnet-5-5', pcUser: 'bot_oldbot1' }], routines: [], inbox: [], devices: {}, dashboard: { widgets: [], suggestions: [] }, settings: { language: 'en', allowedLogins: ['you@github'], userName: 'Dana', mainBotId: 'oldbot1' } };
fs.writeFileSync(path.join(process.env.WITBOX_DATA, 'state.json'), JSON.stringify(OLD));
const logged = []; for (const k of ['log', 'error', 'warn']) { const o = console[k]; console[k] = (...a) => { logged.push(a.map(String).join(' ')); if (k === 'log' && /^(  ok|  FAIL|  skip|\n?(ALL PASS|FAILED)|[A-Za-z0-9])/.test(String(a[0]))) o(...a); }; }

const store = await import('../server/store.mjs');
const { state, createBot, botDir, DATA, bus, saveNow } = store;
const agent = await import('../server/agent.mjs');
const providers = await import('../server/providers/store.mjs');
const mypc = await import('../server/mypc.mjs');
const gpu = await import('../server/gpu.mjs');
const stream = await import('../server/stream.mjs');
const fakepc = await import('./helpers/fake-pc.mjs');
const devices = await import('../server/devices.mjs');

const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '';
const mock = await startMock();
let pass = 0, fail = 0, skipped = 0; const failed = [];
const ok = (v, what) => { if (!v) throw new Error(what); };
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`.slice(0, 700)); };
const rejects = async (p, re, what) => { try { await p; } catch (e) { if (re && !re.test(e.message)) throw new Error(`${what}: wrong error: ${e.message}`); return e; } throw new Error(what + ': did not fail'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function test(name, fn) {
  if (only && !name.includes(only)) return;
  mock.requests.length = 0; mock.n = 0; mock.script = () => ({ text: 'ok' });
  try { const r = await fn(); if (r === 'skip') { skipped++; console.log('  skip ' + name); } else { pass++; console.log('  ok   ' + name); } } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.stack || e).split('\n').slice(0, 4).join('\n       ')); }
}
const notes = []; bus.on('event', (e) => { if (e.type === 'notification') notes.push(e.notification); });
const lastNote = () => notes[notes.length - 1];
const O = fakepc.owner;

// ======================================================================================================================
console.log('Upgrade from 1.20');
await test('a 1.20 state file loads unchanged: no "My computer", nothing runs, nothing in the bots\' prompt', async () => {
  eq(state.myPc, undefined, 'state.myPc after loading a 1.20 file');
  eq(mypc.pub().enabled, false, 'pub().enabled');
  await mypc.tick(); mypc.start();
  eq(O.log.length, 0, 'calls to the backend');
  const bot = state.bots.find((b) => b.id === 'oldbot1');
  eq(mypc.promptLine(bot), '', 'prompt line'); eq(mypc.hostShareFor(bot), null, 'host share');
  saveNow(); const onDisk = JSON.parse(fs.readFileSync(path.join(DATA, 'state.json'), 'utf8'));
  ok(!('myPc' in onDisk), 'myPc written to state.json'); eq(onDisk.bots[0].pcUser, 'bot_oldbot1', 'the old bot');
  await rejects(mypc.open({ w: 1000, h: 800 }), /not enabled/, 'open without enabling');
});

// ---- a connection to the mock model, and bots on it
state.settings.language = 'en'; state.settings.liveMemory = false;
const conn = await providers.create({ provider: 'custom', kind: 'custom', baseUrl: mock.url + '/v1', apiKey: 'sk-test-SECRET' });
const MODEL = providers.publicModels().find((m) => /mock-1$/.test(m.id)).id;
providers.setAux({ classify: MODEL, memory: MODEL, draft: MODEL, learn: MODEL, routine: MODEL });
void conn;
const newBot = (name) => { const b = createBot({ name, model: MODEL, modelMode: 'manual', effortMode: 'manual', effort: 'low' }); b.learning = false; b.pcUser = 'bot'; return b; };
async function turn(bot, calls, between = () => {}) {
  const start = mock.requests.length; let i = 0;
  mock.script = (rq) => { if (!rq.tools.length) return { text: 'ok' }; if (i > 0) between(i); if (i < calls.length) { const c = calls[i++]; return { calls: [{ name: c[0], args: c[1] }] }; } return { text: 'done' }; };
  const r = await agent.sendMessage(bot, 'please do it #test', { source: 'chat' });
  const mine = mock.requests.slice(start).filter((q) => q.tools.length), last = mine[mine.length - 1];
  return { results: (last?.turns || []).filter((t) => t.role === 'tool').slice(-calls.length).map((t) => t.text), system: mine[0]?.system || '', status: r.message.status };
}

console.log('Enable');
await test('enable: a user of its own, the password sealed (never plain in state.json), the desktop ready', async () => {
  const r = await mypc.enable();
  eq(r.enabled, true, 'enabled');
  for (let i = 0; i < 50 && mypc.pub().install.state !== 'done'; i++) await sleep(50);
  eq(mypc.pub().install.state, 'done', 'install');
  ok(O.log.some((x) => x[0] === 'prepare'), 'prepare called');
  saveNow(); const raw = fs.readFileSync(path.join(DATA, 'state.json'), 'utf8');
  ok(/"pass": "[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+"/.test(raw), 'the password is sealed (iv.tag.data)');
  ok(!('pass' in mypc.pub()), 'the password is not in the public view');
  eq(mypc.pub().sleepMin, 30, 'sleep default'); eq(mypc.pub().leave, 'sleep', 'leave default'); eq(mypc.pub().sudo, false, 'sudo default'); eq(mypc.pub().smooth.on, false, 'smooth default');
});

console.log('Size of the desktop');
await test('the size follows the device: phones get a usable desktop, big screens are capped, numbers are even', async () => {
  eq(mypc.fitSize({ w: 390, h: 844, dpr: 3 }), { w: 720, h: 1560 }, 'phone portrait');
  eq(mypc.fitSize({ w: 844, h: 390, dpr: 3 }), { w: 1560, h: 720 }, 'phone landscape');
  eq(mypc.fitSize({ w: 1440, h: 900, dpr: 1 }), { w: 1440, h: 904 }, 'laptop');
  eq(mypc.fitSize({ w: 5120, h: 2880, dpr: 1 }), { w: 3840, h: 2160 }, 'a 5K screen is capped');
  eq(mypc.fitSize({ w: 'x', h: 800 }), null, 'bad input');
});

console.log('Open, sleep, close');
await test('open: at the device size; open state; the backend was asked with that size', async () => {
  O.log.length = 0;
  const r = await mypc.open({ w: 1280, h: 800, dpr: 1 });
  eq(r.session.state, 'open', 'state'); eq(r.desktop, { running: true, width: 1280, height: 800 }, 'desktop');
  eq(O.log.find((x) => x[0] === 'open')[1], { w: 1280, h: 800 }, 'size asked for');
});
await test('resize (rotation): the desktop follows', async () => {
  const r = await mypc.resize({ w: 800, h: 1280, dpr: 1 });
  eq(r.desktop.width, 800, 'width'); eq(r.desktop.height, 1280, 'height');
});
await test('an app that vanished without choosing: sleep after about a minute, with a notification', async () => {
  const rel = mypc.viewerJoin(); rel();
  const t0 = Date.now();
  await mypc.tick(t0 + 10000); eq(mypc.pub().session.state, 'open', 'after 10 s');
  await mypc.tick(t0 + mypc.VANISH_MS + 1000); eq(mypc.pub().session.state, 'sleep', 'after a minute');
  eq(mypc.pub().session.reason, 'vanished', 'reason'); ok(/asleep/i.test(lastNote().title), 'notification');
});
await test('coming back during sleep cancels the countdown', async () => {
  const rel = mypc.viewerJoin();
  eq(mypc.pub().session.state, 'open', 'state'); eq(mypc.pub().session.closeAt, null, 'closeAt');
  rel();
});
await test('sleep chosen: closes after N minutes; a warning 5 minutes before with "Keep open"; keep open adds a period', async () => {
  await mypc.setSettings({ sleepMin: 20 });
  const r = await mypc.leave('sleep'); const at = r.session.closeAt;
  ok(at > Date.now() + 19 * 60000 && at <= Date.now() + 20 * 60000 + 1000, 'closeAt in 20 minutes');
  const n0 = notes.length;
  await mypc.tick(at - 6 * 60000); eq(notes.length, n0, 'no warning 6 minutes before');
  await mypc.tick(at - 5 * 60000 + 1000);
  const w = lastNote(); ok(/5 minutes/.test(w.title), 'warning title'); eq(w.actions?.[0]?.id, 'keep', 'keep action'); eq(w.actions[0].url, '/#/mypc/keep', 'keep url'); eq(w.priority, 'high', 'priority');
  await mypc.tick(at - 4 * 60000); eq(notes.length, n0 + 1, 'warned once');
  const k = await mypc.keep(); eq(k.session.closeAt, at + 20 * 60000, 'kept: one more period');
  eq(k.session.state, 'sleep', 'still asleep');
  O.log.length = 0;
  await mypc.tick(k.session.closeAt + 1000);
  eq(mypc.pub().session.state, 'closed', 'closed at the end'); ok(O.log.some((x) => x[0] === 'logout'), 'logged out'); ok(/closed/.test(lastNote().title), 'closed notification');
});
await test('close chosen: logged out at once', async () => {
  await mypc.open({ w: 1280, h: 800 }); O.log.length = 0;
  const r = await mypc.leave('close'); eq(r.session.state, 'closed', 'state'); ok(O.log.some((x) => x[0] === 'logout'), 'logout');
  await rejects(mypc.leave('maybe'), /close or sleep/, 'unknown choice');
});

console.log('Administrator rights (sudo)');
await test('sudo: changes only while closed, applies at the next open', async () => {
  O.log.length = 0;
  let r = await mypc.setSettings({ sudo: true }); eq(r.sudo, true, 'wanted'); eq(r.sudoApplied, false, 'not yet applied'); eq(r.sudoPending, true, 'pending');
  ok(!O.log.some((x) => x[0] === 'sudo'), 'nothing applied while closed');
  r = await mypc.open({ w: 1280, h: 800 }); eq(r.sudoApplied, true, 'applied at open'); ok(O.log.some((x) => x[0] === 'sudo' && x[1] === true), 'backend sudo(true)');
  const e = await rejects(mypc.setSettings({ sudo: false }), /only while My computer is closed/, 'change while open'); eq(e.status, 409, 'status');
  await mypc.leave('sleep');
  await rejects(mypc.setSettings({ sudo: false }), /closed/, 'change while asleep');
  await mypc.leave('close'); await mypc.close();
  r = await mypc.setSettings({ sudo: false }); eq(r.sudoPending, true, 'off pending');
  await rejects(mypc.setSettings({ sudo: 'yes' }), /true or false/, 'type check');
});
await test('sudo: a session still running on the computer (not known as open here) blocks the change too', async () => {
  const st = mypc.pub().session.state; eq(st, 'closed', 'closed here');
  await fakepc.owner.open('x', { w: 800, h: 600 }); // something of the owner runs there
  await rejects(mypc.setSettings({ sudo: true }), /closed/, 'blocked'); await fakepc.owner.logout();
});

// ======================================================================================================================
console.log('The folder shared with the bots');
const sbot = newBot('Sharer'), obot = newBot('Other');
const SHARE = mypc.hostShareDir();
await test('closed by default: no prompt line, no host path, the gate of every bot shut', async () => {
  await mypc.createShare();
  ok(fs.existsSync(SHARE), 'folder created');
  eq(mypc.promptLine(sbot), '', 'prompt'); eq(mypc.hostShareFor(sbot), null, 'host');
  await mypc.setSettings({ share: { on: true } });
  eq(O.gates[sbot.id], false, 'gate of a bot without its switch'); eq(mypc.promptLine(sbot), '', 'global on, bot off');
});
fs.writeFileSync(path.join(SHARE, 'note.txt'), 'SHARED-NOTE-123\n');
await test('open to one bot: one prompt line for it, nothing for the other; the gate and the file gate agree', async () => {
  await mypc.setSettings({ share: { bots: { [sbot.id]: true } } });
  eq(O.gates[sbot.id], true, 'gate open'); eq(O.gates[obot.id], false, 'other gate shut');
  ok(/~\/witbox\/owner-share/.test(mypc.promptLine(sbot)), 'prompt line'); eq(mypc.promptLine(sbot).split('\n').filter(Boolean).length, 1, 'one line');
  eq(mypc.promptLine(obot), '', 'other bot');
  const a = await turn(sbot, [['Read', { file_path: path.join(SHARE, 'note.txt') }]]);
  ok(/SHARED-NOTE-123/.test(a.results[0]), 'the allowed bot reads it: ' + a.results[0]);
  ok(/owner-share/.test(a.system), 'the line is in its prompt');
  const b = await turn(obot, [['Read', { file_path: path.join(SHARE, 'note.txt') }]]);
  ok(!/SHARED-NOTE-123/.test(b.results[0]) && /only access files inside your own workspace/i.test(b.results[0]), 'the other bot is refused: ' + b.results[0]);
  ok(!/owner-share/.test(b.system), 'no line in the other bot\'s prompt');
});
await test('token cost: one line when open, nothing at all when closed', async () => {
  const open = await turn(sbot, []); await mypc.setSettings({ share: { bots: { [sbot.id]: false } } }); const closed = await turn(sbot, []);
  const d = open.system.length - closed.system.length, line = mypc.promptLine({ id: 'x' }) || '- The user shared a folder with you: ~/witbox/owner-share on your computer (read and write; it is the user\'s, keep it tidy). Access may be closed at any moment.\n';
  ok(d > 0 && d <= line.length + 2, `prompt delta ${d} chars`); ok(!/owner-share/.test(closed.system), 'closed: nothing');
  console.log(`Token cost of the shared folder: +${d} characters (≈${Math.ceil(d / 4)} tokens) in the prompt of a bot it is open to; 0 when closed`);
  await mypc.setSettings({ share: { bots: { [sbot.id]: true } } });
});
await test('closing applies in the middle of a turn: the next file call of the same turn is refused (writes too)', async () => {
  const r = await turn(sbot, [['Read', { file_path: path.join(SHARE, 'note.txt') }], ['Read', { file_path: path.join(SHARE, 'note.txt') }], ['Write', { file_path: path.join(SHARE, 'new.txt'), content: 'x' }]],
    (i) => { if (i === 1) mypc.setSettings({ share: { bots: { [sbot.id]: false } } }); });
  ok(/SHARED-NOTE-123/.test(r.results[0]), 'first call allowed');
  ok(!/SHARED-NOTE-123/.test(r.results[1]), 'second call refused: ' + r.results[1]);
  ok(!fs.existsSync(path.join(SHARE, 'new.txt')), 'nothing written');
  eq(O.gates[sbot.id], false, 'the computer\'s gate shut too');
});
await test('the global switch closes it for every bot at once', async () => {
  await mypc.setSettings({ share: { bots: { [sbot.id]: true } } }); eq(O.gates[sbot.id], true, 'open');
  await mypc.setSettings({ share: { on: false } }); eq(O.gates[sbot.id], false, 'closed by the global switch'); eq(mypc.hostShareFor(sbot), null, 'host');
  await mypc.setSettings({ share: { on: true } }); eq(O.gates[sbot.id], true, 'open again (its own switch kept)');
});
await test('links: a link in the shared folder to elsewhere, and a link to the shared folder from the workspace, are judged by where they lead', async () => {
  fs.symlinkSync(path.join(DATA, 'state.json'), path.join(SHARE, 'state-link'));
  fs.symlinkSync(botDir(obot.id), path.join(SHARE, 'other-bot'));
  fs.symlinkSync(SHARE, path.join(botDir(obot.id), 'files', 'to-share'));
  const a = await turn(sbot, [['Read', { file_path: path.join(SHARE, 'state-link') }], ['Read', { file_path: path.join(SHARE, 'other-bot', 'messages.jsonl') }]]);
  ok(!/"bots"/.test(a.results[0]) && /only access files/i.test(a.results[0]), 'state.json through a link: ' + a.results[0]);
  ok(/only access files/i.test(a.results[1]), 'another bot\'s folder through a link: ' + a.results[1]);
  const b = await turn(obot, [['Read', { file_path: 'files/to-share/note.txt' }]]);
  ok(!/SHARED-NOTE-123/.test(b.results[0]), 'a bot without access, through a link in its own workspace: ' + b.results[0]);
});
await test('a deleted bot\'s switch goes', async () => {
  const t = newBot('Temp'); await mypc.setSettings({ share: { bots: { [t.id]: true } } }); ok(mypc.pub().share.bots[t.id], 'set');
  mypc.forgetBot(t.id); ok(!(t.id in mypc.pub().share.bots), 'gone');
});

// ======================================================================================================================
console.log('Graphics cards (smooth mode)');
const SYS = path.join(TMP, 'sys'), DEV = path.join(TMP, 'dri'), BIN = path.join(TMP, 'bin');
for (const d of [SYS, DEV, BIN]) fs.mkdirSync(d, { recursive: true });
const card = (slot, cls, vendor, device, driver, render) => {
  const d = path.join(SYS, slot); fs.mkdirSync(path.join(d, 'drm'), { recursive: true });
  fs.writeFileSync(path.join(d, 'class'), cls); fs.writeFileSync(path.join(d, 'vendor'), vendor); fs.writeFileSync(path.join(d, 'device'), device);
  if (driver) { fs.mkdirSync(path.join(TMP, 'drivers', driver), { recursive: true }); fs.symlinkSync(path.join(TMP, 'drivers', driver), path.join(d, 'driver')); }
  if (render) { fs.mkdirSync(path.join(d, 'drm', render)); fs.writeFileSync(path.join(DEV, render), ''); }
};
card('0000:01:00.0', '0x030000', '0x10de', '0x1f12', null, null);          // NVIDIA without a driver
card('0000:04:00.0', '0x030000', '0x1002', '0x1636', 'amdgpu', 'renderD128'); // AMD with its render node
card('0000:00:1f.3', '0x040300', '0x8086', '0x1111', 'snd', null);          // not a display controller
const script = (name, body) => { fs.writeFileSync(path.join(BIN, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 }); return path.join(BIN, name); };
process.env.WITBOX_GPU_SYS = SYS; process.env.WITBOX_GPU_DEV = DEV;
await test('a card without a driver, a QEMU without its OpenGL part, passthrough: "not supported" with the reason', async () => {
  process.env.WITBOX_QEMU = script('qemu-noGL', 'case "$*" in *"-device help"*) echo "name \\"virtio-vga\\"";; *"-display help"*) echo none; echo curses;; esac');
  process.env.WITBOX_FFMPEG = script('ff-ok', 'head -c 5000 /dev/zero; exit 0');
  const r = await gpu.testAll({ backend: 'vm' });
  const nv = r.find((x) => x.vendor === 'nvidia'), amd = r.find((x) => x.vendor === 'amd'), pt = r.find((x) => x.passthrough);
  eq(r.length, 3, 'two cards and passthrough (the sound device is not a card)');
  ok(!nv.ok && /driver/i.test(nv.why), 'nvidia: ' + nv.why);
  ok(!amd.ok && /qemu-system-modules-opengl/.test(amd.why), 'amd: ' + amd.why); ok(amd.encode.ok, 'the encode test still ran');
  ok(!pt.ok && /Not supported yet/.test(pt.why), 'passthrough');
});
await test('the card works with QEMU (real start of a test machine): "tested and works"; the encoder test decides hardware or software video', async () => {
  process.env.WITBOX_QEMU = script('qemu-GL', 'case "$*" in *"-device help"*) echo "name \\"virtio-vga-gl\\"";; *"-display help"*) echo egl-headless;; *rendernode=*) cat >/dev/null; echo "VM status: paused (prelaunch)";; esac');
  process.env.WITBOX_FFMPEG = script('ff-bad', 'echo "Failed to initialise VAAPI connection" >&2; exit 1');
  const r = await gpu.testAll({ backend: 'vm' }), amd = r.find((x) => x.vendor === 'amd');
  ok(amd.ok, 'works: ' + amd.why); eq(amd.encode.ok, false, 'no hardware encoder'); ok(/VAAPI/.test(amd.encode.why), 'reason');
  process.env.WITBOX_QEMU = script('qemu-fail', 'case "$*" in *"-device help"*) echo "virtio-vga-gl";; *"-display help"*) echo egl-headless;; *) echo "qemu: egl: render node init failed" >&2; exit 1;; esac');
  const f = (await gpu.testAll({ backend: 'vm' })).find((x) => x.vendor === 'amd');
  ok(!f.ok && /render node init failed/.test(f.why), 'a QEMU that fails with the card: ' + f.why);
});
await test('smooth mode: only a tested card can be chosen; containers apply it at the next open; the stream encoder follows the test', async () => {
  process.env.WITBOX_QEMU = script('qemu-GL', 'case "$*" in *"-device help"*) echo "virtio-vga-gl";; *"-display help"*) echo egl-headless;; *rendernode=*) cat >/dev/null; echo "VM status: paused";; esac');
  process.env.WITBOX_FFMPEG = script('ff-ok', 'head -c 5000 /dev/zero; exit 0');
  // containers: the in-container test runs podman; a fake podman answers like a card whose driver is reachable
  const oldPath = process.env.PATH; script('podman', 'echo "DRM amdgpu"'); process.env.PATH = BIN + ':' + oldPath;
  try {
    const st = await mypc.testGpus(); const amd = st.gpus.find((x) => x.vendor === 'amd'), nv = st.gpus.find((x) => x.vendor === 'nvidia');
    ok(amd.ok, 'amd ok in a container: ' + amd.why); ok(!nv.ok, 'nvidia not');
    await rejects(mypc.setSettings({ smooth: { on: true, card: nv.id } }), /passed the test/, 'a card that failed');
    const r = await mypc.setSettings({ smooth: { on: true, card: amd.id } }); eq(r.smooth.on, true, 'on'); eq(r.smooth.applied, true, 'containers: applied (at the next open)');
    eq(mypc.encoder(), { codec: 'h264_vaapi', device: amd.render }, 'hardware encoder');
    O.log.length = 0; await mypc.open({ w: 1280, h: 800 }); eq(O.log.find((x) => x[0] === 'open')[2].gpu, amd.render, 'the render node goes to the owner\'s container');
    await mypc.close();
    await mypc.setSettings({ smooth: { on: false } }); eq(mypc.encoder(), null, 'smooth off: no stream (the image path is used)');
  } finally { process.env.PATH = oldPath; }
});
await test('VM: a machine that does not come up with the card starts without it, and the owner is told', async () => {
  // run-vm.sh itself: a fake QEMU that dies at once with the card, and runs (here: exits quietly) without it
  const D = path.join(TMP, 'vmdata'); fs.mkdirSync(D, { recursive: true });
  fs.writeFileSync(path.join(D, 'vm-gpu.env'), `VM_GPU_RENDERNODE=/dev/null\n`); // a character device that exists
  const calls = path.join(TMP, 'qemu-calls.txt');
  script('qemu-system-x86_64', `echo "$*" >> ${calls}; case "$*" in *virtio-vga-gl*) echo "qemu-system-x86_64: -device virtio-vga-gl: opengl is not available" >&2; exit 1;; esac; exit 0`);
  execFileSync('bash', [path.join(import.meta.dirname, '../vm/run-vm.sh')], { env: { ...process.env, PATH: BIN + ':' + process.env.PATH, WITBOX_DATA: D }, stdio: 'ignore', timeout: 30000 });
  const lines = fs.readFileSync(calls, 'utf8').trim().split('\n');
  eq(lines.length, 2, 'two starts'); ok(/virtio-vga-gl/.test(lines[0]) && /egl-headless,rendernode=\/dev\/null/.test(lines[0]), 'first with the card');
  ok(!/virtio-vga-gl/.test(lines[1]) && /-vga std/.test(lines[1]) && /-display none/.test(lines[1]), 'then as before, without it');
  ok(/opengl is not available/.test(fs.readFileSync(path.join(D, 'vm-gpu.failed'), 'utf8')), 'the reason is kept');
  // without vm-gpu.env the command line is the one of 1.20
  fs.rmSync(calls); fs.rmSync(path.join(D, 'vm-gpu.env'));
  execFileSync('bash', [path.join(import.meta.dirname, '../vm/run-vm.sh')], { env: { ...process.env, PATH: BIN + ':' + process.env.PATH, WITBOX_DATA: D }, stdio: 'ignore', timeout: 30000 });
  const one = fs.readFileSync(calls, 'utf8').trim().split('\n'); eq(one.length, 1, 'one start'); ok(/-vga std/.test(one[0]) && !/gl/.test(one[0].replace(/-enable-kvm/, '')), 'plain: ' + one[0]);
  // ... word for word, in the same order, as the run-vm.sh of 1.20 (git tag v1.20.0), also with extra arguments
  const old = path.join(TMP, 'run-vm-1.20.sh');
  try { fs.writeFileSync(old, execFileSync('git', ['-C', path.join(import.meta.dirname, '..'), 'show', 'v1.20.0:vm/run-vm.sh'])); } catch {}
  if (fs.existsSync(old)) for (const extra of [[], ['-drive', 'file=x.iso,media=cdrom']]) {
    fs.rmSync(calls, { force: true });
    const vmDir = path.join(import.meta.dirname, '../vm'), oldIn = path.join(vmDir, '.run-vm-1.20.test.sh'); fs.copyFileSync(old, oldIn); // same folder: it cd's there
    try {
      for (const s of [oldIn, path.join(vmDir, 'run-vm.sh')]) execFileSync('bash', [s, ...extra], { env: { ...process.env, PATH: BIN + ':' + process.env.PATH, WITBOX_DATA: D }, stdio: 'ignore', timeout: 30000 });
    } finally { fs.rmSync(oldIn, { force: true }); }
    const [a, b] = fs.readFileSync(calls, 'utf8').trim().split('\n');
    // the one deliberate difference (1.21 security fix): the machine's console is a unix socket in data/run, not a TCP port
    const console121 = `-vnc unix:${fs.realpathSync(D)}/run/vm-console.sock`;
    ok(a.includes('-vnc 127.0.0.1:50 ') && b.includes(console121 + ' '), 'the console: ' + b);
    eq(b.replace(console121, '-vnc 127.0.0.1:50'), a, 'the command line of 1.20 but for the console' + (extra.length ? ', with extra arguments' : ''));
    ok(!/-vnc (127\.0\.0\.1|\[?::|0\.0\.0\.0|:?\d)/.test(b), 'no TCP console'); eq((fs.statSync(path.join(D, 'run')).mode & 0o777).toString(8), '700', 'data/run is private');
  }
  // with the card, a QEMU that was told to stop soon after its start (a powerdown: 0; SIGTERM: 143) is not a failure:
  // the machine must stay off, not start again without the card
  for (const code of [0, 143]) {
    fs.rmSync(calls, { force: true }); fs.rmSync(path.join(D, 'vm-gpu.failed'), { force: true });
    fs.writeFileSync(path.join(D, 'vm-gpu.env'), `VM_GPU_RENDERNODE=/dev/null\n`);
    script('qemu-system-x86_64', `echo "$*" >> ${calls}; exit ${code}`);
    try { execFileSync('bash', [path.join(import.meta.dirname, '../vm/run-vm.sh')], { env: { ...process.env, PATH: BIN + ':' + process.env.PATH, WITBOX_DATA: D }, stdio: 'ignore', timeout: 30000 }); } catch (e) { eq(e.status, code, 'the script ends with QEMU\'s code'); }
    eq(fs.readFileSync(calls, 'utf8').trim().split('\n').length, 1, `exit ${code} with the card: one start only`);
    ok(!fs.existsSync(path.join(D, 'vm-gpu.failed')), `exit ${code}: not reported as a failure`);
  }
  fs.rmSync(path.join(D, 'vm-gpu.env'));
  // the server's side: what run-vm.sh left is read when the machine is up, smooth mode is switched off, the owner told
  gpu.setVmGpu(path.join(DEV, 'renderD128')); fs.writeFileSync(gpu._test.FAILED, 'QEMU exited with code 1 right after starting with the graphics card');
  const m = state.myPc; m.smooth = { on: true, card: '0000:04:00.0', applied: null, pending: { node: 'x' } };
  const n0 = notes.length; await mypc._smoothCheckForTest();
  eq(mypc.pub().smooth.on, false, 'smooth off'); ok(/right after starting/.test(mypc.pub().smooth.failed), 'reason shown');
  ok(!fs.existsSync(gpu._test.ENV), 'the card is no longer asked for'); ok(notes.length === n0 + 1 && /did not start/.test(lastNote().title), 'owner told');
});

await test('no desktop of the VM backend has a VNC TCP port; the bots\' accounts reach only the sidebar channel', async () => {
  // every loopback port of the server is reachable from inside the machine (10.0.2.2): x11vnc runs on a unix socket only
  const src = fs.readFileSync(path.join(import.meta.dirname, '../server/vm.mjs'), 'utf8');
  const calls = [...src.matchAll(/spawnLogged\('vnc', 'x11vnc', \[([^\]]*)\]/g)].map((m) => m[1]);
  ok(calls.length === 1 && /'-rfbport', '0', '-rfbportv6', '0', '-unixsock'/.test(calls[0]) && !/localhost|5900/.test(calls[0]), 'x11vnc: ' + calls.join(' | '));
  ok(!/5900/.test(src), 'no 5900 + n left in vm.mjs');
  // pc-setup.sh's firewall: only the desk port is let through, answers stay allowed, IPv6 alias refused, uid range
  const ps = fs.readFileSync(path.join(import.meta.dirname, '../vm/pc-setup.sh'), 'utf8');
  for (const re of [/ct state established,related accept/, /skuid 1000-59999 ip daddr 10\.0\.2\.2 tcp dport %s accept/, /skuid 1000-59999 ip daddr 10\.0\.2\.2 reject/, /skuid 1000-59999 ip6 daddr fec0::2 reject/]) ok(re.test(ps), 'pc-setup firewall: ' + re);
  ok(!/systemctl (re)?start xrdp|restart xrdp|systemctl restart/.test(ps.slice(ps.indexOf('the server is not the bots'))), 'the firewall section restarts nothing');
});

// ======================================================================================================================
console.log('The H.264 stream');
await test('access units are split at the delimiters and key frames are recognised', async () => {
  const AUD = [0, 0, 0, 1, 9, 0xf0], SPS = [0, 0, 0, 1, 0x67, 0x42, 0xe0, 0x1f], IDR = [0, 0, 1, 0x65, 1, 2, 3], P = [0, 0, 1, 0x41, 9, 9];
  const got = []; const split = stream.auSplitter((au, key) => got.push([au.length, key]));
  const all = Buffer.from([...AUD, ...SPS, ...IDR, ...AUD, ...P, ...AUD, ...P]);
  split(all.subarray(0, 9)); split(all.subarray(9, 20)); split(all.subarray(20));
  eq(got, [[AUD.length + SPS.length + IDR.length, true], [AUD.length + P.length, false]], 'two complete units (the last waits for the next delimiter)');
});
await test('the encoder arguments: hardware (VAAPI device before the input), software x264 otherwise, delimiters inserted', async () => {
  const hw = stream.ffmpegArgs({ display: ':101', w: 1280, h: 800, enc: { codec: 'h264_vaapi', device: '/dev/dri/renderD128' } });
  ok(hw.indexOf('-vaapi_device') < hw.indexOf('-i'), 'device first'); ok(hw.includes('h264_vaapi') && hw.includes('h264_metadata=aud=insert'), 'vaapi + aud');
  const sw = stream.ffmpegArgs({ display: ':101', w: 1280, h: 800, enc: { codec: 'libx264' } });
  ok(sw.includes('libx264') && sw.includes('zerolatency') && sw.includes('baseline') && !sw.includes('-vaapi_device'), 'x264');
});
// a fake WebSocket for stream.serve
const fakeWs = () => { const w = new EventEmitter(); w.readyState = 1; w.bufferedAmount = 0; w.sent = []; w.send = (d) => w.sent.push(d); w.close = () => { if (w.readyState !== 3) { w.readyState = 3; w.emit('close'); } }; return w; };
await test('negotiation: without smooth mode (or an open desktop) the app is told to use the image path', async () => {
  const w = fakeWs(); stream.serve(w, { display: () => ':1', size: () => ({ w: 640, h: 480 }), encoder: () => null, vnc: () => null });
  ok(JSON.parse(w.sent[0]).type === 'unavailable' && w.readyState === 3, 'unavailable + closed');
  const w2 = fakeWs(); stream.serve(w2, { display: () => null, size: () => null, encoder: () => ({ codec: 'libx264' }), vnc: () => null });
  ok(/not open/.test(JSON.parse(w2.sent[0]).reason), 'desktop not open');
});
await test('input goes to the desktop\'s VNC path: handshake, KeyEvent and PointerEvent bytes, no picture asked for', async () => {
  const got = []; let asked = false;
  const srv = net.createServer((s) => {
    s.write('RFB 003.008\n'); let phase = 0, buf = Buffer.alloc(0);
    s.on('data', (d) => { buf = Buffer.concat([buf, d]);
      if (phase === 0 && buf.length >= 12) { buf = buf.subarray(12); phase = 1; s.write(Buffer.from([1, 1])); }
      if (phase === 1 && buf.length >= 1) { buf = buf.subarray(1); phase = 2; s.write(Buffer.from([0, 0, 0, 0])); }
      if (phase === 2 && buf.length >= 1) { buf = buf.subarray(1); phase = 3; const name = Buffer.from('test'); const si = Buffer.alloc(24); si.writeUInt16BE(640, 0); si.writeUInt16BE(480, 2); si.writeUInt32BE(name.length, 20); s.write(Buffer.concat([si, name])); }
      if (phase === 3) { while (buf.length) { if (buf[0] === 4 && buf.length >= 8) { got.push(['k', buf[1], buf.readUInt32BE(4)]); buf = buf.subarray(8); } else if (buf[0] === 5 && buf.length >= 6) { got.push(['p', buf[1], buf.readUInt16BE(2), buf.readUInt16BE(4)]); buf = buf.subarray(6); } else { if (buf[0] === 3) asked = true; break; } } }
    });
  });
  const sock = path.join(TMP, 'rfb.sock'); await new Promise((r) => srv.listen(sock, r));
  const w = fakeWs(); stream.serve(w, { display: () => null, size: () => null, encoder: () => ({ codec: 'libx264' }), vnc: () => sock });
  w.readyState = 1; // serve() closed it (no desktop); input still goes through the same handler
  w.emit('message', Buffer.from(JSON.stringify({ t: 'k', s: 0x61, d: 1 })), false);
  w.emit('message', Buffer.from(JSON.stringify({ t: 'p', x: 100, y: 50, b: 1 })), false);
  for (let i = 0; i < 40 && got.length < 2; i++) await sleep(25);
  eq(got, [['k', 1, 0x61], ['p', 1, 100, 50]], 'events'); ok(!asked, 'no FramebufferUpdateRequest');
  srv.close();
});
const have = (b) => { try { execFileSync('sh', ['-c', 'command -v ' + b], { stdio: 'ignore' }); return true; } catch { return false; } };
await test('a real capture: Xvfb + ffmpeg (software x264) → hello + key frame + delta frames over the socket', async () => {
  if (!have('Xvfb') || !have('ffmpeg')) return 'skip';
  const n = 47 + Math.floor(Math.random() * 40), x = spawn('Xvfb', [':' + n, '-screen', '0', '640x480x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 40 && !fs.existsSync('/tmp/.X11-unix/X' + n); i++) await sleep(50);
    const w = fakeWs(); delete process.env.WITBOX_FFMPEG;
    const s = stream.serve(w, { display: () => ':' + n, size: () => ({ w: 640, h: 480 }), encoder: () => ({ codec: 'libx264' }), vnc: () => null });
    for (let i = 0; i < 100 && w.sent.filter((d) => typeof d !== 'string').length < 5; i++) await sleep(50);
    const hello = JSON.parse(w.sent[0]); eq([hello.type, hello.width, hello.height, hello.encoder], ['hello', 640, 480, 'libx264'], 'hello');
    const frames = w.sent.filter((d) => typeof d !== 'string'); ok(frames.length >= 5, 'frames: ' + frames.length);
    eq(frames[0][0], 1, 'the first frame is a key frame'); ok(frames.slice(1).some((f) => f[0] === 0), 'then delta frames');
    ok(frames[0].includes(Buffer.from([0, 0, 0, 1, 0x67])) || frames[0].includes(Buffer.from([0, 0, 1, 0x67])), 'the key frame carries its SPS');
    s.stop();
  } finally { x.kill(); }
});

// ======================================================================================================================
console.log('Survives a restart of the server');
await test('a real server process: sleep with a countdown, the server stops and starts again, the desktop closes on time', async () => {
  const D = path.join(TMP, 'srvdata'); fs.mkdirSync(D, { recursive: true });
  const alive = path.join(TMP, 'owner-alive');
  const PORT = 47970 + Math.floor(Math.random() * 6);
  // a stand-in for the desktop's VNC (a unix socket): it greets like an RFB server and then stays quiet
  const vncSock = path.join(TMP, 'owner-vnc.sock'), vncSrv = net.createServer((c) => { c.on('error', () => {}); c.write('RFB 003.008\n'); }).listen(vncSock);
  const start = () => { const p = spawn(process.execPath, ['--import', path.join(import.meta.dirname, 'helpers/fake-pc-register.mjs'), path.join(import.meta.dirname, '../server/index.mjs')], { env: { ...process.env, WITBOX_DATA: D, PORT: String(PORT), WITBOX_DEV: '1', WITBOX_NO_SCHEDULER: '1', PC_BACKEND: 'containers', WITBOX_MYPC_TICK_MS: '300', WITBOX_MYPC_VANISH_MS: '1500', FAKE_OWNER_ALIVE: alive, FAKE_OWNER_VNC: vncSock, FAKE_OWNER_LOGOUT_MS: '1500', WITBOX_DESK_PORT: String(PORT + 10) }, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d)); p.out = () => out; return p; };
  const call = (method, p, body) => new Promise((res, rej) => { const r = http.request({ host: '127.0.0.1', port: PORT, path: '/api' + p, method, headers: { 'x-cb': '1', 'content-type': 'application/json' } }, (rs) => { let b = ''; rs.on('data', (d) => (b += d)); rs.on('end', () => { try { res({ status: rs.statusCode, body: JSON.parse(b) }); } catch { res({ status: rs.statusCode, body: b }); } }); }); r.on('error', rej); r.end(body ? JSON.stringify(body) : undefined); });
  const up = async () => { for (let i = 0; i < 100; i++) { try { await call('GET', '/mypc'); return; } catch { await sleep(100); } } throw new Error('server did not start'); };
  let srv = start();
  try {
    await up();
    eq((await call('GET', '/state')).body.mypc.enabled, false, 'fresh: off');
    await call('POST', '/mypc', { action: 'enable' }); for (let i = 0; i < 50 && (await call('GET', '/mypc')).body.install?.state !== 'done'; i++) await sleep(100);
    let r = await call('POST', '/mypc', { action: 'open', w: 1280, h: 800 }); eq(r.body.session?.state, 'open', 'open: ' + JSON.stringify(r.body).slice(0, 200));
    // two devices look at it; one of them chooses: the other device's view ends too (it must not keep a desktop that
    // was put to sleep or closed, and must not count as "back" and cancel the choice)
    const views = await Promise.all([0, 1].map(() => new Promise((res, rej) => { const w = new WebSocket(`ws://127.0.0.1:${PORT}/ws/vnc/mypc`); w.binaryType = 'arraybuffer'; w.onmessage = () => res(w); w.onerror = () => rej(new Error('ws error')); setTimeout(() => rej(new Error('no RFB greeting through /ws/vnc/mypc')), 5000); })));
    const ended = views.map((w) => new Promise((res) => { w.onclose = (e) => res(e.code); setTimeout(() => res('still open'), 4000); }));
    r = await call('POST', '/mypc', { action: 'leave', choice: 'sleep' }); eq(r.body.session.state, 'sleep', 'asleep');
    eq(await Promise.all(ended), [4000, 4000], 'every view ended by the choice');
    await sleep(300); eq((await call('GET', '/mypc')).body.session.state, 'sleep', 'still asleep (the ended views did not count as coming back)');
    // "close" from another device: a view that is cut asks at once what happened — and must already read "closed"
    await call('POST', '/mypc', { action: 'open', w: 1280, h: 800 });
    const v3 = await new Promise((res, rej) => { const w = new WebSocket(`ws://127.0.0.1:${PORT}/ws/vnc/mypc`); w.onmessage = () => res(w); w.onerror = () => rej(new Error('ws error')); });
    const seen = new Promise((res) => { v3.onclose = () => call('GET', '/mypc').then((x) => res(x.body.session.state)); });
    await call('POST', '/mypc', { action: 'leave', choice: 'close' });
    eq(await seen, 'closed', 'the state a cut view reads right away');
    await call('POST', '/mypc', { action: 'open', w: 1280, h: 800 }); r = await call('POST', '/mypc', { action: 'leave', choice: 'sleep' }); eq(r.body.session.state, 'sleep', 'asleep again');
    const nox = await call('POST', '/mypc', { action: 'leave' }); eq(nox.status, 400, 'a leave without a choice');
    const noh = await new Promise((res) => { const q = http.request({ host: '127.0.0.1', port: PORT, path: '/api/mypc', method: 'POST', headers: { 'content-type': 'application/json' } }, (rs) => res(rs.statusCode)); q.end('{"action":"keep"}'); });
    eq(noh, 403, 'a change without X-CB');
    srv.kill('SIGTERM'); await new Promise((r2) => srv.on('exit', r2));
    // while the server is down the countdown comes close to its end
    const st = JSON.parse(fs.readFileSync(path.join(D, 'state.json'), 'utf8')); eq(st.myPc.session.state, 'sleep', 'on disk: asleep');
    st.myPc.session.closeAt = Date.now() + 2500; fs.writeFileSync(path.join(D, 'state.json'), JSON.stringify(st));
    srv = start(); await up();
    eq((await call('GET', '/mypc')).body.session.state, 'sleep', 'still asleep after the restart');
    for (let i = 0; i < 60 && (await call('GET', '/mypc')).body.session.state !== 'closed'; i++) await sleep(200);
    eq((await call('GET', '/mypc')).body.session.state, 'closed', 'closed on time by the new process');
    for (let i = 0; i < 30 && fs.existsSync(alive); i++) await sleep(100); // "closed" is said first, the logout follows
    ok(!fs.existsSync(alive), 'the owner was logged out');
    const inbox = (await call('GET', '/state')).body.inbox; ok(inbox.some((n) => /closed|נסגר/.test(n.title)), 'the owner was told');
    // open, then the server restarts: nobody can be looking — counts as sleep after the grace time
    await call('POST', '/mypc', { action: 'open', w: 1280, h: 800 });
    srv.kill('SIGTERM'); await new Promise((r2) => srv.on('exit', r2)); srv = start(); await up();
    for (let i = 0; i < 40 && (await call('GET', '/mypc')).body.session.state !== 'sleep'; i++) await sleep(200);
    eq((await call('GET', '/mypc')).body.session.state, 'sleep', 'an open desktop nobody looks at after a restart falls asleep');
  } finally { srv.kill('SIGKILL'); vncSrv.close(); }
});

// ======================================================================================================================
console.log('Turning it off');
await test('off: the user (container) goes, files kept or deleted as chosen; the bots lose the folder', async () => {
  await mypc.setSettings({ share: { on: true, bots: { [sbot.id]: true } } });
  O.log.length = 0;
  const r = await mypc.disable({ files: false });
  eq(r.enabled, false, 'off'); eq(r.keptFiles, true, 'files kept');
  eq(O.log.find((x) => x[0] === 'remove')[1], { files: false }, 'remove without files'); eq(O.gates[sbot.id], false, 'gate shut');
  eq(mypc.promptLine(sbot), '', 'no line'); eq(mypc.hostShareFor(sbot), null, 'no host path');
  const again = await mypc.enable(); eq(again.enabled, true, 'on again');
  await mypc.disable({ files: true }); eq(O.log.filter((x) => x[0] === 'remove').pop()[1], { files: true }, 'remove with files'); eq(mypc.pub().keptFiles, false, 'not kept');
});

void devices;
mock.close?.();
console.log(fail ? `\nFAILED ${fail} of ${pass + fail}: ${failed.join(', ')}` : `\nALL PASS (${pass}${skipped ? `, ${skipped} skipped` : ''})`);
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
