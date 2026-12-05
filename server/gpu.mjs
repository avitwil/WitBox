// Graphics cards of the server, for the smooth mode of the owner's desktop (server/mypc.mjs). Every card is listed with
// a verdict that comes from a real test, not from its name: "works" only when this server could actually use it the
// way smooth mode will.
//   VM backend          the card is SHARED with the machine (virtio-gpu with OpenGL, "virgl"): QEMU is started for a
//                       moment with the card's render node and an OpenGL display; it must come up and quit cleanly.
//   containers backend  the render node is handed to a container of the bots' image (rootless podman) and the card's
//                       kernel driver must answer from inside it.
//   both                H.264 is encoded on the card for one second (VAAPI; NVENC on NVIDIA). When that fails the
//                       card can still be shared; the video stream is then encoded in software (x264).
// Full passthrough (VFIO: the card given to the machine alone) is never offered: it is listed as "not supported yet".
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { DATA, state } from './store.mjs';

const T = (he, en) => (state.settings.language === 'en' ? en : he);
const sh = (cmd, args, { timeout = 30000, input } = {}) => new Promise((resolve) => {
  const c = execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024, encoding: 'buffer' }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : err.signal === 'SIGSEGV' ? 139 : 1) : 0, out: stdout || Buffer.alloc(0), err: String(stderr || ''), missing: err?.code === 'ENOENT' }));
  if (input != null) { c.stdin.on('error', () => {}); c.stdin.end(input); }
});
// Tests may point these elsewhere (a fake /sys, a fake QEMU); real servers never set them.
const env = (k, d) => process.env[k] || d;
const SYS = () => env('WITBOX_GPU_SYS', '/sys/bus/pci/devices'), DEV = () => env('WITBOX_GPU_DEV', '/dev/dri');
const QEMU = () => env('WITBOX_QEMU', 'qemu-system-x86_64'), FFMPEG = () => env('WITBOX_FFMPEG', 'ffmpeg');
const VENDORS = { '0x1002': 'amd', '0x10de': 'nvidia', '0x8086': 'intel' };
const read = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };

/** The display controllers of the server → [{id, slot, name, vendor, driver, render}] */
export async function cards() {
  let slots = []; try { slots = fs.readdirSync(SYS()); } catch {}
  const out = [];
  for (const slot of slots.sort()) {
    const d = path.join(SYS(), slot);
    if (!read(path.join(d, 'class')).startsWith('0x03')) continue; // 0x03xxxx: display controllers
    const vendor = VENDORS[read(path.join(d, 'vendor'))] || 'other';
    let driver = ''; try { driver = path.basename(fs.readlinkSync(path.join(d, 'driver'))); } catch {}
    let render = null; try { const r = fs.readdirSync(path.join(d, 'drm')).find((n) => /^renderD\d+$/.test(n)); if (r) render = path.join(DEV(), r); } catch {}
    let name = ''; const l = await sh('lspci', ['-mm', '-s', slot], { timeout: 5000 });
    if (l.code === 0) { const q = [...String(l.out).matchAll(/"([^"]*)"/g)].map((m) => m[1]); name = [q[1], q[2]].filter(Boolean).join(' ').replace(/\s*\[AMD\/ATI\]|Corporation|Advanced Micro Devices, Inc\.\s*/g, ' ').replace(/\s+/g, ' ').trim(); }
    out.push({ id: slot, slot, name: name || `${vendor.toUpperCase()} ${read(path.join(d, 'device'))}`, vendor, driver, render });
  }
  return out;
}

// ---- the tests --------------------------------------------------------------------------------------------------------
/** Can this server's own user open the render node for reading and writing? */
function canOpen(node) { try { fs.closeSync(fs.openSync(node, fs.constants.O_RDWR)); return true; } catch { return false; } }
/**
 * Is that right a lasting one (owner, group, everyone) — or only the access list that the login manager gives whoever
 * sits at the server's screen ("uaccess"), which goes away when that session ends or is switched? A test passed on
 * such a right says nothing about the next start of the machine.
 */
function lastingAccess(node) {
  try {
    const st = fs.statSync(node), uid = process.getuid?.(), groups = process.getgroups?.() || [];
    if (uid === 0 || st.uid === uid) return (st.mode & 0o600) === 0o600;
    if (groups.includes(st.gid) && (st.mode & 0o060) === 0o060) return true;
    return (st.mode & 0o006) === 0o006;
  } catch { return false; }
}

/** One second of H.264 on the card → {ok, encoder, why} */
export async function encodeTest(card) {
  const enc = card.vendor === 'nvidia' ? ['h264_nvenc', ['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-t', '1', '-c:v', 'h264_nvenc']]
    : ['h264_vaapi', ['-vaapi_device', card.render, '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-t', '1', '-vf', 'format=nv12,hwupload', '-c:v', 'h264_vaapi']];
  const r = await sh(FFMPEG(), ['-hide_banner', '-loglevel', 'error', '-nostdin', ...enc[1], '-f', 'h264', 'pipe:1'], { timeout: 30000 });
  if (r.missing) return { ok: false, encoder: null, why: T('ffmpeg לא מותקן בשרת', 'ffmpeg is not installed on the server') };
  return r.code === 0 && r.out.length > 1000 ? { ok: true, encoder: enc[0] } : { ok: false, encoder: null, why: (r.err.trim().split('\n').pop() || 'ffmpeg ' + r.code).slice(0, 200) };
}

/** VM backend: QEMU starts with this card as an OpenGL display for a virtio-gpu, then quits. → {ok, why} */
export async function qemuTest(card) {
  const h = await sh(QEMU(), ['-device', 'help'], { timeout: 15000 }), dh = await sh(QEMU(), ['-display', 'help'], { timeout: 15000 });
  if (h.missing) return { ok: false, why: T('QEMU לא מותקן בשרת', 'QEMU is not installed on the server') };
  if (!/virtio-vga-gl/.test(String(h.out)) || !/egl-headless/.test(String(dh.out))) return { ok: false, why: T('ל-QEMU בשרת חסר רכיב ה-OpenGL שלו (בדביאן ובאובונטו: החבילה qemu-system-modules-opengl)', 'QEMU on this server lacks its OpenGL part (on Debian and Ubuntu: the package qemu-system-modules-opengl)') };
  const r = await sh(QEMU(), ['-machine', 'q35', '-accel', 'tcg', '-m', '128', '-nodefaults', '-S', '-vga', 'none', '-device', 'virtio-vga-gl', '-display', `egl-headless,rendernode=${card.render}`, '-monitor', 'stdio', '-serial', 'none', '-name', 'witbox-gpu-test'], { timeout: 40000, input: 'info status\nquit\n' });
  // Mesa's notices are not errors. Some QEMU builds crash while quitting after an OpenGL display (exit 139): the card
  // was already set up by then and the monitor answered, so that counts; a failure to set it up never gets that far.
  const err = r.err.split('\n').filter((l) => l.trim() && !/^ATTENTION:/.test(l)).join('\n').trim();
  const answered = /VM status/i.test(String(r.out)), fine = r.code === 0 || (r.code === 139 && answered);
  return fine && answered && !/error|failed|cannot|unable/i.test(err) ? { ok: true } : { ok: false, why: (err.split('\n').pop() || 'QEMU ' + r.code).slice(0, 200) };
}

// The driver of the card, asked from inside a container through the render node (DRM_IOCTL_VERSION).
const DRM_PY = `import os,sys,fcntl,ctypes
class V(ctypes.Structure): _fields_=[('a',ctypes.c_int),('b',ctypes.c_int),('c',ctypes.c_int),('nl',ctypes.c_size_t),('n',ctypes.c_char_p),('dl',ctypes.c_size_t),('d',ctypes.c_char_p),('el',ctypes.c_size_t),('e',ctypes.c_char_p)]
fd=os.open(sys.argv[1],os.O_RDWR); n=ctypes.create_string_buffer(64); v=V(0,0,0,64,ctypes.cast(n,ctypes.c_char_p),0,None,0,None)
fcntl.ioctl(fd,0xC0406400,v); print('DRM',n.value.decode())`;
/** containers backend → {ok, why} */
export async function containerTest(card, image) {
  const r = await sh('podman', ['run', '--rm', '--network', 'none', '--userns=keep-id:uid=1000,gid=1000', '--device', card.render, '--entrypoint', 'python3', image, '-c', DRM_PY, card.render], { timeout: 90000 });
  if (r.missing) return { ok: false, why: T('podman לא מותקן', 'podman is not installed') };
  const m = /DRM (\S+)/.exec(String(r.out));
  return r.code === 0 && m ? { ok: true, driver: m[1] } : { ok: false, why: T('קונטיינר בלי הרשאות מנהל לא מצליח להשתמש בכרטיס: ', 'A rootless container cannot use the card: ') + (r.err.trim().split('\n').pop() || 'podman ' + r.code).slice(0, 200) };
}

/**
 * Test every card for the given backend. → [{id, name, vendor, driver, render, ok, why, encode:{ok, encoder, why}, at}]
 * plus one entry for full passthrough, always "not supported yet". Kept in state.myPc.gpus (the last result).
 */
export async function testAll({ backend, image } = {}) {
  const list = await cards(), out = [];
  for (const c of list) {
    const r = { ...c, ok: false, why: '', encode: { ok: false }, at: Date.now() };
    if (!c.driver) r.why = c.vendor === 'nvidia' ? T('לא טעון לכרטיס דרייבר בשרת (צריך להתקין את הדרייבר של NVIDIA)', 'No driver is loaded for this card on the server (the NVIDIA driver must be installed)') : T('לא טעון לכרטיס דרייבר בשרת', 'No driver is loaded for this card on the server');
    else if (!c.render) r.why = T('לכרטיס אין התקן ציור (render node) בשרת', 'The card has no render node on the server');
    else if (!canOpen(c.render)) r.why = T(`למשתמש של השרת אין הרשאה ל-${c.render} (צריך להוסיף אותו לקבוצה render)`, `The server's user may not use ${c.render} (add it to the "render" group)`);
    else if (!lastingAccess(c.render) && !process.env.WITBOX_GPU_DEV) r.why = T(`למשתמש של השרת יש גישה ל-${c.render} רק כל עוד מישהו מחובר למסך של השרת. צריך להוסיף אותו לקבוצה render ולהפעיל מחדש את WitBox`, `The server's user can use ${c.render} only while someone is logged in at the server's screen. Add it to the "render" group, then restart WitBox`);
    else {
      const t = backend === 'containers' ? await containerTest(c, image) : await qemuTest(c);
      r.ok = t.ok; r.why = t.ok ? '' : t.why;
      r.encode = await encodeTest(c);
    }
    out.push(r);
  }
  out.push({ id: 'passthrough', name: T('מסירה מלאה של כרטיס למחשב הבוטים', 'Handing a whole card to the bots\' computer (passthrough)'), vendor: 'other', ok: false, why: T('לא נתמך עדיין: הכרטיס היה עובר כולו למחשב הבוטים ונעלם מהשרת', 'Not supported yet: the card would leave the server entirely for the bots\' computer'), passthrough: true, at: Date.now() });
  return out;
}

// ---- the VM's graphics device (read by vm/run-vm.sh at the machine's next start) -------------------------------------
const ENV = path.join(DATA, 'vm-gpu.env'), FAILED = path.join(DATA, 'vm-gpu.failed');
export function vmGpuWanted() { const m = /^VM_GPU_RENDERNODE=(\S+)$/m.exec(read(ENV)); return m ? m[1] : null; }
export function setVmGpu(node) {
  if (!node) { fs.rmSync(ENV, { force: true }); return; }
  if (!/^\/dev\/dri\/renderD\d+$/.test(node) && !process.env.WITBOX_GPU_DEV) throw new Error('not a render node: ' + node);
  fs.rmSync(FAILED, { force: true });
  fs.writeFileSync(ENV, `# written by WitBox (smooth mode of the owner's desktop); read by vm/run-vm.sh\nVM_GPU_RENDERNODE=${node}\n`, { mode: 0o644 });
}
/** Why the machine had to start without the card (vm/run-vm.sh), or null. */
export const vmGpuFailed = () => { const t = read(FAILED); return t || null; };
export const clearVmGpuFailed = () => fs.rmSync(FAILED, { force: true });
/** Is the running machine using the card? (its QEMU command line says so) */
export async function vmGpuActive(name) {
  const r = await sh('pgrep', ['-a', '-f', `name ${name}( |,|$)`], { timeout: 5000 });
  return /virtio-vga-gl/.test(String(r.out));
}
export const _test = { ENV, FAILED };
