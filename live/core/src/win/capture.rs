//! Continuous screen capture through GDI and tile change detection (Windows). Frames live in memory only:
//! nothing here writes a frame to disk or hands one to the network.
use std::time::{Duration, Instant};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN};

const TILE: usize = 32;

pub struct Capture {
    screen: HDC,
    mem: HDC,
    ptr: *const u8,
    /// Where the captured area starts on the desktop: a monitor left of or above the main one has negative positions.
    pub ox: i32,
    pub oy: i32,
    pub w: usize,
    pub h: usize,
    prev: Vec<u8>,
    pub frames: u64,
    /// A rectangle left out of change detection: the island itself (x, y, w, h), in desktop positions.
    pub ignore: (i32, i32, i32, i32),
}
unsafe impl Send for Capture {}

impl Capture {
    pub fn new() -> Result<Self, String> {
        unsafe {
            let (ox, oy) = (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN));
            let (w, h) = (GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1) as usize, GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1) as usize);
            let screen = GetDC(None);
            if screen.is_invalid() { return Err("cannot open the screen".into()); }
            let mem = CreateCompatibleDC(Some(screen));
            let mut bi = BITMAPINFO::default();
            bi.bmiHeader = BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w as i32, biHeight: -(h as i32), biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() };
            let mut bits = std::ptr::null_mut();
            let bmp = CreateDIBSection(Some(mem), &bi, DIB_RGB_COLORS, &mut bits, None, 0).map_err(|e| format!("cannot make the capture buffer: {e}"))?;
            if bits.is_null() { return Err("cannot make the capture buffer".into()); }
            SelectObject(mem, bmp.into());
            Ok(Self { screen, mem, ptr: bits as *const u8, ox, oy, w, h, prev: vec![0; w * h * 4], frames: 0, ignore: (0, 0, 0, 0) })
        }
    }

    fn cur(&self) -> &[u8] { unsafe { std::slice::from_raw_parts(self.ptr, self.w * self.h * 4) } }

    /// Grab one frame. Returns the share of tiles that changed since the previous one (0.0 – 1.0).
    pub fn grab(&mut self) -> f32 {
        let ok = unsafe { BitBlt(self.mem, 0, 0, self.w as i32, self.h as i32, Some(self.screen), self.ox, self.oy, SRCCOPY).is_ok() };
        if !ok { return 0.0; } // the secure desktop (a lock screen, an elevation prompt) cannot be read
        unsafe { let _ = GdiFlush(); }
        self.frames += 1;
        let (w, h) = (self.w, self.h);
        let cur = unsafe { std::slice::from_raw_parts(self.ptr, w * h * 4) };
        let (tw, th) = (w.div_ceil(TILE), h.div_ceil(TILE));
        let mut n = 0usize;
        let ig = (self.ignore.0 - self.ox, self.ignore.1 - self.oy, self.ignore.2, self.ignore.3);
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

    /// A region of the current frame as BGRA bytes, for the local OCR only. Returns (pixels, x, y, w, h) in desktop positions.
    pub fn region_bgra(&mut self, x: i32, y: i32, w: i32, h: i32) -> (Vec<u8>, i32, i32, i32, i32) {
        self.grab();
        let (x, y) = ((x - self.ox).clamp(0, self.w as i32 - 1), (y - self.oy).clamp(0, self.h as i32 - 1));
        let (w, h) = (w.min(self.w as i32 - x).max(1), h.min(self.h as i32 - y).max(1));
        let mut out = Vec::with_capacity((w * h * 4) as usize);
        let cur = self.cur();
        for yy in y..y + h {
            let a = (yy as usize * self.w + x as usize) * 4;
            out.extend_from_slice(&cur[a..a + w as usize * 4]);
        }
        for p in out.chunks_exact_mut(4) { p[3] = 255; }
        (out, x + self.ox, y + self.oy, w, h)
    }
}
