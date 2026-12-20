//! The hands: mouse and keyboard through XTEST. Every action is local and immediate.
use std::time::Duration;
use x11rb::connection::Connection;
use x11rb::protocol::xproto::{ConnectionExt as _, Window};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::rust_connection::RustConnection;

pub struct Hands { conn: RustConnection, root: Window, min_kc: u8, per: usize, syms: Vec<u32>, last: Option<(i16, i16)> }
unsafe impl Send for Hands {}

const MOTION: u8 = 6; const BTN_DOWN: u8 = 4; const BTN_UP: u8 = 5; const KEY_DOWN: u8 = 2; const KEY_UP: u8 = 3;

fn keysym(name: &str) -> Option<u32> {
    let n = name.trim().to_lowercase();
    Some(match n.as_str() {
        "enter" | "return" => 0xff0d, "tab" => 0xff09, "escape" | "esc" => 0xff1b, "backspace" => 0xff08, "delete" | "del" => 0xffff,
        "left" => 0xff51, "up" => 0xff52, "right" => 0xff53, "down" => 0xff54, "home" => 0xff50, "end" => 0xff57,
        "pageup" => 0xff55, "pagedown" => 0xff56, "space" => 0x20, "insert" => 0xff63,
        "ctrl" | "control" => 0xffe3, "shift" => 0xffe1, "alt" => 0xffe9, "super" | "meta" | "win" | "cmd" => 0xffeb,
        _ if n.len() > 1 && n.starts_with('f') && n[1..].parse::<u32>().map(|k| (1..=12).contains(&k)).unwrap_or(false) => 0xffbd + n[1..].parse::<u32>().unwrap(),
        _ if n.chars().count() == 1 && n.is_ascii() => n.as_bytes()[0] as u32,
        _ => return None,
    })
}

impl Hands {
    pub fn new() -> Result<Self, String> {
        let (conn, sn) = x11rb::connect(None).map_err(|e| e.to_string())?;
        let (root, min, max) = { let s = conn.setup(); (s.roots[sn].root, s.min_keycode, s.max_keycode) };
        conn.xtest_get_version(2, 2).map_err(|e| e.to_string())?.reply().map_err(|_| "this display has no XTEST extension".to_string())?;
        let m = conn.get_keyboard_mapping(min, max - min + 1).map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?;
        Ok(Self { conn, root, min_kc: min, per: m.keysyms_per_keycode as usize, syms: m.keysyms, last: None })
    }
    fn pointer(&self) -> Option<(i16, i16)> { self.conn.query_pointer(self.root).ok()?.reply().ok().map(|r| (r.root_x, r.root_y)) }
    /// True when the pointer is not where we left it: the person took the mouse.
    pub fn user_moved(&self) -> bool {
        match (self.last, self.pointer()) { (Some(a), Some(b)) => (a.0 - b.0).abs() > 4 || (a.1 - b.1).abs() > 4, _ => false }
    }
    pub fn forget_pointer(&mut self) { self.last = None; }
    /// Once the person pressed ✕ or Stop nothing new goes out; only releases do, so no key or button stays held down.
    fn fake(&self, t: u8, detail: u8, x: i16, y: i16) { if crate::halted() && t != KEY_UP && t != BTN_UP { return; } let _ = self.conn.xtest_fake_input(t, detail, 0, self.root, x, y, 0); let _ = self.conn.flush(); }
    fn nap(ms: u64) { std::thread::sleep(Duration::from_millis(ms)); }

    pub fn move_to(&mut self, x: i32, y: i32) { self.fake(MOTION, 0, x as i16, y as i16); self.last = Some((x as i16, y as i16)); }
    pub fn click(&mut self, x: i32, y: i32, times: u8) {
        self.move_to(x, y); Self::nap(12);
        for _ in 0..times.max(1) { self.fake(BTN_DOWN, 1, 0, 0); Self::nap(8); self.fake(BTN_UP, 1, 0, 0); Self::nap(40); }
    }
    /// Press the left button at the first point, move through the others with the button held, release at the last.
    /// The release always goes out, whatever stopped the move, so the button is never left held down.
    pub fn drag(&mut self, pts: &[(i32, i32)]) -> Result<(), String> {
        let Some(&(mut cx, mut cy)) = pts.first() else { return Ok(()) };
        if crate::halted() { return Err("stopped by the user".into()); }
        self.move_to(cx, cy); Self::nap(40);
        self.fake(BTN_DOWN, 1, 0, 0); Self::nap(70);
        let mut why = None;
        'path: for &(x, y) in &pts[1..] {
            if self.user_moved() { why = Some("stopped: the user moved the mouse"); break; }
            // small steps: a drawing program joins the points it is told about, and a drop target wants to see the way
            let n = ((x - cx).abs().max((y - cy).abs()) / 6).clamp(1, 80);
            for k in 1..=n {
                if crate::halted() { why = Some("stopped by the user"); break 'path; }
                self.move_to(cx + (x - cx) * k / n, cy + (y - cy) * k / n); Self::nap(3);
            }
            (cx, cy) = (x, y); Self::nap(25); // rest on the corner, so the program sees it and does not cut it
        }
        Self::nap(50); self.fake(BTN_UP, 1, 0, 0); Self::nap(30);
        match why { Some(w) => Err(w.into()), None => Ok(()) }
    }
    pub fn scroll(&mut self, x: i32, y: i32, dy: i32) {
        self.move_to(x, y);
        for _ in 0..dy.unsigned_abs().min(20) { let b = if dy < 0 { 4 } else { 5 }; self.fake(BTN_DOWN, b, 0, 0); self.fake(BTN_UP, b, 0, 0); Self::nap(10); }
    }
    fn keycode(&self, sym: u32) -> Option<u8> {
        self.syms.chunks(self.per).position(|c| c.first() == Some(&sym)).or_else(|| self.syms.chunks(self.per).position(|c| c.contains(&sym))).map(|i| self.min_kc + i as u8)
    }
    /// "Enter", "ctrl+a", "alt+F4" …
    pub fn key(&mut self, combo: &str) -> Result<(), String> {
        let mut codes = vec![];
        for part in combo.split('+') {
            let sym = keysym(part).ok_or_else(|| format!("unknown key \"{part}\""))?;
            codes.push(self.keycode(sym).ok_or_else(|| format!("the keyboard has no key for \"{part}\""))?);
        }
        for c in &codes { self.fake(KEY_DOWN, *c, 0, 0); Self::nap(6); }
        for c in codes.iter().rev() { self.fake(KEY_UP, *c, 0, 0); Self::nap(6); }
        Ok(())
    }
    /// Typing key by key, for fields the accessibility interface cannot set (any script, any layout).
    pub fn type_keys(&mut self, text: &str) -> Result<(), String> {
        // a short piece at a time: ✕, Stop or the person taking the mouse ends the typing between pieces, not after the whole text
        let chars: Vec<char> = text.chars().collect();
        for piece in chars.chunks(24) {
            if crate::halted() { return Err("stopped by the user".into()); }
            if self.user_moved() { return Err("stopped: the user moved the mouse".into()); }
            let piece: String = piece.iter().collect();
            // a letter the keyboard layout does not have (Hebrew on an English layout) is typed through a key that is
            // re-mapped for the moment; typed too fast, such letters are lost or swapped
            let delay = if piece.is_ascii() { "6" } else { "30" };
            let st = std::process::Command::new("xdotool").env("LC_ALL", "C.UTF-8").args(["type", "--clearmodifiers", "--delay", delay, "--", &piece]).status().map_err(|e| format!("xdotool: {e}"))?;
            if !st.success() { return Err("typing failed".into()); }
        }
        Ok(())
    }
}
