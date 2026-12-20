//! Continuous screen capture through MIT-SHM and tile change detection. Frames live in memory only:
//! nothing here writes a frame to disk or hands one to the network.
use std::time::{Duration, Instant};
use x11rb::connection::Connection;
use x11rb::protocol::{shm, xproto::*};
use x11rb::rust_connection::RustConnection;

const TILE: usize = 32;

pub struct Capture {
    conn: RustConnection,
    root: Window,
    seg: shm::Seg,
    ptr: *const u8,
    pub w: usize,
    pub h: usize,
    prev: Vec<u8>,
    pub frames: u64,
    /// A rectangle left out of change detection: the island itself (x, y, w, h).
    pub ignore: (i32, i32, i32, i32),
}
unsafe impl Send for Capture {}

impl Capture {
    pub fn new() -> Result<Self, String> {
        let (conn, sn) = x11rb::connect(None).map_err(|e| format!("cannot open the display: {e}"))?;
        let s = &conn.setup().roots[sn];
        let (w, h, root) = (s.width_in_pixels as usize, s.height_in_pixels as usize, s.root);
        let size = w * h * 4;
        let id = unsafe { libc::shmget(libc::IPC_PRIVATE, size, libc::IPC_CREAT | 0o600) };
        if id < 0 { return Err("shmget failed".into()); }
        let ptr = unsafe { libc::shmat(id, std::ptr::null(), 0) } as *const u8;
        if ptr as isize == -1 { unsafe { libc::shmctl(id, libc::IPC_RMID, std::ptr::null_mut()) }; return Err("shmat failed".into()); }
        let seg = conn.generate_id().map_err(|e| e.to_string())?;
        shm::attach(&conn, seg, id as u32, false).map_err(|e| e.to_string())?.check().map_err(|e| format!("MIT-SHM: {e}"))?;
        unsafe { libc::shmctl(id, libc::IPC_RMID, std::ptr::null_mut()) };
        Ok(Self { conn, root, seg, ptr, w, h, prev: vec![0; size], frames: 0, ignore: (0, 0, 0, 0) })
    }

    fn cur(&self) -> &[u8] { unsafe { std::slice::from_raw_parts(self.ptr, self.w * self.h * 4) } }

    /// Grab one frame. Returns the share of tiles that changed since the previous one (0.0 – 1.0).
    pub fn grab(&mut self) -> f32 {
        let ok = shm::get_image(&self.conn, self.root, 0, 0, self.w as u16, self.h as u16, !0, ImageFormat::Z_PIXMAP.into(), self.seg, 0)
            .ok().and_then(|c| c.reply().ok()).is_some();
        if !ok { return 0.0; }
        self.frames += 1;
        let (w, h) = (self.w, self.h);
        let cur = unsafe { std::slice::from_raw_parts(self.ptr, w * h * 4) };
        let (tw, th) = (w.div_ceil(TILE), h.div_ceil(TILE));
        let mut n = 0usize;
        let ig = self.ignore;
        for ty in 0..th {
            for tx in 0..tw {
                let (x0, x1) = (tx * TILE, ((tx + 1) * TILE).min(w));
                let (px, py) = (x0 as i32, (ty * TILE) as i32);
                if ig.2 > 0 && px + TILE as i32 > ig.0 && px < ig.0 + ig.2 && py + TILE as i32 > ig.1 && py < ig.1 + ig.3 { continue; }
                for y in (ty * TILE)..((ty + 1) * TILE).min(h) {
                    let (a, b) = (y * w * 4 + x0 * 4, y * w * 4 + x1 * 4);
                    if cur[a..b] != self.prev[a..b] { n += 1; break; }
                }
            }
        }
        self.prev.copy_from_slice(cur);
        n as f32 / (tw * th) as f32
    }

    /// Watch at ~30 fps until the screen has been still for `quiet` (or `max` passed).
    /// Returns (whether anything changed at all, how long it took).
    pub fn settle(&mut self, quiet: Duration, max: Duration) -> (bool, Duration) {
        let t0 = Instant::now();
        let (mut any, mut still_since) = (false, Instant::now());
        loop {
            std::thread::sleep(Duration::from_millis(33));
            if self.grab() > 0.0 { any = true; still_since = Instant::now(); }
            if still_since.elapsed() >= quiet || t0.elapsed() >= max { return (any, t0.elapsed()); }
        }
    }

    /// A region of the current frame as a binary PPM, for the local OCR only.
    pub fn region_ppm(&mut self, x: i32, y: i32, w: i32, h: i32) -> (Vec<u8>, i32, i32) {
        self.grab();
        let (x, y) = (x.clamp(0, self.w as i32 - 1), y.clamp(0, self.h as i32 - 1));
        let (w, h) = (w.min(self.w as i32 - x).max(1), h.min(self.h as i32 - y).max(1));
        let mut out = format!("P6\n{w} {h}\n255\n").into_bytes();
        let cur = self.cur();
        for yy in y..y + h {
            for xx in x..x + w {
                let i = (yy as usize * self.w + xx as usize) * 4;
                out.extend_from_slice(&[cur[i + 2], cur[i + 1], cur[i]]);
            }
        }
        (out, x, y)
    }
}
