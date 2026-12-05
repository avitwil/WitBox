// The owner's desktop as H.264 video — the smooth mode of "My computer" (mypc.mjs). ffmpeg captures the X display that
// already carries the session (VM: the server's own Xvfb that shows the RDP session; containers: the X server of the
// owner's container, through its socket folder), encodes it on the chosen graphics card (VAAPI, NVENC) or in software
// (x264), and every access unit goes to the app over this WebSocket; the app decodes it with WebCodecs.
// Input stays on the desktop's own VNC path: the server keeps a VNC connection of its own to the same desktop — one that
// never asks for pictures — and forwards the app's keys and pointer to it (RFB KeyEvent / PointerEvent).
// Wire: server → app  text {type:'hello', width, height, encoder} | {type:'unavailable', reason} (the app then uses the
//                     image path) and binary [flags(1: key frame)] + Annex-B access unit;
//       app → server  text {t:'k', s:keysym, d:0|1} | {t:'p', x, y, b:buttons} | {t:'key'} (asks for a key frame).
import net from 'node:net';
import { spawn } from 'node:child_process';


/** ffmpeg's arguments for a capture of `display` at w x h with the encoder {codec, device}. */
export function ffmpegArgs({ display, w, h, enc, fps = 30 }) {
  const input = ['-loglevel', 'error', '-nostdin', '-f', 'x11grab', '-draw_mouse', '1', '-framerate', String(fps), '-video_size', `${w}x${h}`, '-i', display];
  const gop = ['-g', String(fps * 2), '-bf', '0'];
  const codec = enc?.codec === 'h264_vaapi' ? ['-vaapi_device', enc.device, '-vf', 'format=nv12,hwupload', '-c:v', 'h264_vaapi', '-profile:v', 'main', '-rc_mode', 'VBR', '-b:v', '8M', '-maxrate', '12M', ...gop]
    : enc?.codec === 'h264_nvenc' ? ['-c:v', 'h264_nvenc', '-preset', 'p1', '-tune', 'ull', '-profile:v', 'main', '-b:v', '8M', '-maxrate', '12M', '-pix_fmt', 'yuv420p', ...gop]
    : ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p', '-b:v', '4M', '-maxrate', '6M', '-bufsize', '3M', ...gop];
  // the VAAPI device option must come before the input it is used with
  const pre = enc?.codec === 'h264_vaapi' ? codec.slice(0, 2) : [], rest = enc?.codec === 'h264_vaapi' ? codec.slice(2) : codec;
  return [...pre, ...input, ...rest, '-bsf:v', 'h264_metadata=aud=insert', '-f', 'h264', 'pipe:1'];
}

/** Splits an Annex-B byte stream into access units at the access unit delimiters (00 00 00 01 09). */
export function auSplitter(onAu) {
  let buf = Buffer.alloc(0);
  const isKey = (au) => { for (let i = 0; i + 4 < au.length; i++) if (au[i] === 0 && au[i + 1] === 0 && au[i + 2] === 1 && (au[i + 3] & 0x1f) === 5) return true; return false; };
  const find = (b, from) => { for (let i = from; i + 4 < b.length; i++) if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 0 && b[i + 3] === 1 && (b[i + 4] & 0x1f) === 9) return i; return -1; };
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    let start = find(buf, 0); if (start < 0) { if (buf.length > 32e6) buf = Buffer.alloc(0); return; }
    for (;;) {
      const next = find(buf, start + 5); if (next < 0) break;
      const au = buf.subarray(start, next); onAu(au, isKey(au)); start = next;
    }
    buf = buf.subarray(start);
  };
}

/** A VNC connection that only sends input. target: what net.connect takes. → {key(sym, down), pointer(x, y, mask), close()} */
export function rfbInput(target) {
  const s = net.connect(target); let ready = false, buf = Buffer.alloc(0), phase = 'version', q = [];
  const send = (b) => { if (ready) s.write(b); else if (q.length < 500) q.push(b); };
  s.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (phase === 'version') { if (buf.length < 12) return; buf = buf.subarray(12); s.write('RFB 003.008\n'); phase = 'sec'; }
      else if (phase === 'sec') { if (buf.length < 1 || buf.length < 1 + buf[0]) return; const n = buf[0], types = [...buf.subarray(1, 1 + n)]; buf = buf.subarray(1 + n); if (!types.includes(1)) return s.destroy(); s.write(Buffer.from([1])); phase = 'result'; }
      else if (phase === 'result') { if (buf.length < 4) return; if (buf.readUInt32BE(0) !== 0) return s.destroy(); buf = buf.subarray(4); s.write(Buffer.from([1])); phase = 'init'; } // ClientInit: shared
      else if (phase === 'init') { if (buf.length < 24) return; const nl = buf.readUInt32BE(20); if (buf.length < 24 + nl) return; buf = buf.subarray(24 + nl); phase = 'run'; ready = true; for (const b of q) s.write(b); q = []; }
      else { buf = Buffer.alloc(0); return; } // nothing is asked for, so nothing else should come; whatever does is ignored
    }
  });
  s.on('error', () => {});
  return {
    key(sym, down) { const b = Buffer.alloc(8); b[0] = 4; b[1] = down ? 1 : 0; b.writeUInt32BE(sym >>> 0, 4); send(b); },
    pointer(x, y, mask) { const b = Buffer.alloc(6); b[0] = 5; b[1] = mask & 0xff; b.writeUInt16BE(Math.max(0, Math.min(65535, x | 0)), 2); b.writeUInt16BE(Math.max(0, Math.min(65535, y | 0)), 4); send(b); },
    close() { s.destroy(); }, get ready() { return ready; }, sock: s,
  };
}

/**
 * Serve one app's stream on ws. src: {display(), size(), encoder(), vnc()} from mypc.mjs; register(s) → unregister.
 * Returns the stream object ({stop, restart}).
 */
export function serve(ws, src, { register = () => () => {}, onEnd = () => {} } = {}) {
  let ff = null, input = null, dropping = false, stopped = false, sent = 0;
  const say = (o) => { try { if (ws.readyState === 1) ws.send(JSON.stringify(o)); } catch {} };
  const startFf = () => {
    const display = src.display(), size = src.size(), enc = src.encoder();
    if (!display || !size || !enc) { say({ type: 'unavailable', reason: !enc ? 'smooth mode is off' : 'the desktop is not open' }); return ws.close(); }
    const args = ffmpegArgs({ display, w: size.w, h: size.h, enc });
    ff = spawn(process.env.WITBOX_FFMPEG || 'ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const mine = ff; let err = '';
    ff.stderr.on('data', (d) => { err = (err + d).slice(-600); });
    ff.on('error', (e) => { err = e.message; });
    ff.on('exit', (code) => {
      if (ff !== mine || stopped) return;
      // the hardware encoder failed (a busy or vanished card): once more in software, then give up
      if (enc.codec !== 'libx264' && !sent) { console.error('my computer stream: the hardware encoder failed, using software:', err.trim().split('\n').pop()); src.encoder = () => ({ codec: 'libx264' }); return startFf(); }
      say({ type: 'unavailable', reason: 'the video encoder stopped: ' + (err.trim().split('\n').pop() || 'code ' + code).slice(0, 200) }); ws.close();
    });
    const split = auSplitter((au, key) => {
      if (ws.readyState !== 1) return;
      if (ws.bufferedAmount > 4e6) { dropping = true; return; } // the network cannot keep up: skip to the next key frame
      if (dropping && !key) return; dropping = false;
      const out = Buffer.allocUnsafe(au.length + 1); out[0] = key ? 1 : 0; au.copy(out, 1); ws.send(out); sent++;
    });
    ff.stdout.on('data', split);
    say({ type: 'hello', width: size.w, height: size.h, encoder: enc.codec });
  };
  const stopFf = () => { if (ff) { const p = ff; ff = null; try { p.kill('SIGKILL'); } catch {} } };
  const self = {
    stop(why) { if (stopped) return; stopped = true; stopFf(); input?.close(); if (why) say({ type: 'unavailable', reason: why }); try { ws.close(); } catch {} },
    restart() { if (stopped) return; stopFf(); sent = 0; startFf(); input?.close(); input = null; },
  };
  const unreg = register(self);
  ws.on('message', (d, isBin) => {
    if (isBin) return; let m; try { m = JSON.parse(String(d)); } catch { return; }
    if (!input) { const t = src.vnc(); if (!t) return; input = rfbInput(t); }
    if (m.t === 'k' && Number.isFinite(m.s)) input.key(m.s, !!m.d);
    else if (m.t === 'p' && Number.isFinite(m.x) && Number.isFinite(m.y)) input.pointer(m.x, m.y, Number(m.b) || 0);
    else if (m.t === 'key') self.restart();
  });
  ws.on('close', () => { self.stop(); unreg(); onEnd(); });
  ws.on('error', () => {});
  startFf();
  return self;
}
