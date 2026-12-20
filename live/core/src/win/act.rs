//! The hands: mouse and keyboard through SendInput (Windows). Every action is local and immediate.
use crate::a11y::TARGET;
use std::sync::atomic::Ordering;
use std::time::Duration;
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

pub struct Hands { last: Option<(i32, i32)> }

/// The key's virtual code and whether it is one of the "extended" keys.
fn vk(name: &str) -> Option<(u16, bool)> {
    let n = name.trim().to_lowercase();
    Some(match n.as_str() {
        "enter" | "return" => (0x0D, false), "tab" => (0x09, false), "escape" | "esc" => (0x1B, false), "backspace" => (0x08, false), "delete" | "del" => (0x2E, true),
        "left" => (0x25, true), "up" => (0x26, true), "right" => (0x27, true), "down" => (0x28, true), "home" => (0x24, true), "end" => (0x23, true),
        "pageup" => (0x21, true), "pagedown" => (0x22, true), "space" => (0x20, false), "insert" => (0x2D, true),
        "ctrl" | "control" => (0x11, false), "shift" => (0x10, false), "alt" => (0x12, false), "super" | "meta" | "win" | "cmd" => (0x5B, true),
        _ if n.len() > 1 && n.starts_with('f') && n[1..].parse::<u16>().map(|k| (1..=12).contains(&k)).unwrap_or(false) => (0x6F + n[1..].parse::<u16>().unwrap(), false),
        _ if n.len() == 1 && n.as_bytes()[0].is_ascii_alphanumeric() => (n.to_ascii_uppercase().as_bytes()[0] as u16, false),
        _ if n.chars().count() == 1 && n.is_ascii() => { let r = unsafe { VkKeyScanW(n.as_bytes()[0] as u16) }; if r == -1 { return None; } ((r & 0xff) as u16, false) }
        _ => return None,
    })
}
/// Once the person pressed ✕ or Stop nothing new goes out; only releases do, so no key or button stays held down.
fn send(inputs: &[INPUT]) {
    if crate::halted() {
        let ups: Vec<INPUT> = inputs.iter().copied().filter(|i| unsafe { if i.r#type == INPUT_KEYBOARD { i.Anonymous.ki.dwFlags.contains(KEYEVENTF_KEYUP) } else { i.Anonymous.mi.dwFlags.contains(MOUSEEVENTF_LEFTUP) } }).collect();
        if !ups.is_empty() { unsafe { SendInput(&ups, std::mem::size_of::<INPUT>() as i32); } }
        return;
    }
    unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32); }
}
fn mouse(flags: MOUSE_EVENT_FLAGS, dx: i32, dy: i32, data: i32) -> INPUT {
    INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
}
fn keyb(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
}
/// Keys go to the window with the keyboard. When that is our own island, hand the keyboard back to the window we work in.
fn ensure_focus() {
    unsafe {
        let fg = GetForegroundWindow();
        let mut pid = 0u32;
        if !fg.0.is_null() { GetWindowThreadProcessId(fg, Some(&mut pid)); }
        if fg.0.is_null() || pid == GetCurrentProcessId() {
            let t = HWND(TARGET.load(Ordering::Relaxed) as *mut _);
            if !t.0.is_null() && IsWindow(Some(t)).as_bool() { let _ = SetForegroundWindow(t); std::thread::sleep(Duration::from_millis(80)); }
        }
    }
}

impl Hands {
    pub fn new() -> Result<Self, String> { Ok(Self { last: None }) }
    fn pointer(&self) -> Option<(i32, i32)> { let mut p = POINT::default(); unsafe { GetCursorPos(&mut p).ok()?; } Some((p.x, p.y)) }
    /// True when the pointer is not where we left it: the person took the mouse.
    pub fn user_moved(&self) -> bool {
        match (self.last, self.pointer()) { (Some(a), Some(b)) => (a.0 - b.0).abs() > 4 || (a.1 - b.1).abs() > 4, _ => false }
    }
    pub fn forget_pointer(&mut self) { self.last = None; }
    fn nap(ms: u64) { std::thread::sleep(Duration::from_millis(ms)); }

    pub fn move_to(&mut self, x: i32, y: i32) {
        let (vx, vy, vw, vh) = unsafe { (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN), GetSystemMetrics(SM_CXVIRTUALSCREEN).max(2), GetSystemMetrics(SM_CYVIRTUALSCREEN).max(2)) };
        let norm = |v: i32, o: i32, size: i32| (((v - o) as i64 * 65535 + (size as i64 - 1) / 2) / (size as i64 - 1)) as i32;
        send(&[mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, norm(x, vx, vw), norm(y, vy, vh), 0)]);
        Self::nap(2);
        // where the pointer really landed (a rounding step away at most): moving off that point is the person's hand
        self.last = self.pointer().or(Some((x, y)));
    }
    pub fn click(&mut self, x: i32, y: i32, times: u8) {
        self.move_to(x, y); Self::nap(12);
        for _ in 0..times.max(1) { send(&[mouse(MOUSEEVENTF_LEFTDOWN, 0, 0, 0)]); Self::nap(8); send(&[mouse(MOUSEEVENTF_LEFTUP, 0, 0, 0)]); Self::nap(40); }
    }
    /// Press the left button at the first point, move through the others with the button held, release at the last.
    /// The release always goes out, whatever stopped the move, so the button is never left held down.
    pub fn drag(&mut self, pts: &[(i32, i32)]) -> Result<(), String> {
        let Some(&(mut cx, mut cy)) = pts.first() else { return Ok(()) };
        if crate::halted() { return Err("stopped by the user".into()); }
        self.move_to(cx, cy); Self::nap(40);
        send(&[mouse(MOUSEEVENTF_LEFTDOWN, 0, 0, 0)]); Self::nap(70);
        let mut why = None;
        'path: for &(x, y) in &pts[1..] {
            if self.user_moved() { why = Some("stopped: the user moved the mouse"); break; }
            // small steps: a drawing program joins the points it is told about, and a drop target wants to see the way
            let n = ((x - cx).abs().max((y - cy).abs()) / 6).clamp(1, 80);
            for k in 1..=n {
                if crate::halted() { why = Some("stopped by the user"); break 'path; }
                self.move_to(cx + (x - cx) * k / n, cy + (y - cy) * k / n); Self::nap(2);
            }
            (cx, cy) = (x, y); Self::nap(25); // rest on the corner, so the program sees it and does not cut it
        }
        Self::nap(50); send(&[mouse(MOUSEEVENTF_LEFTUP, 0, 0, 0)]); Self::nap(30);
        match why { Some(w) => Err(w.into()), None => Ok(()) }
    }
    pub fn scroll(&mut self, x: i32, y: i32, dy: i32) {
        self.move_to(x, y);
        for _ in 0..dy.unsigned_abs().min(20) { send(&[mouse(MOUSEEVENTF_WHEEL, 0, 0, if dy < 0 { 120 } else { -120 })]); Self::nap(10); }
    }
    /// "Enter", "ctrl+a", "alt+F4" …
    pub fn key(&mut self, combo: &str) -> Result<(), String> {
        let mut codes = vec![];
        for part in combo.split('+') { codes.push(vk(part).ok_or_else(|| format!("unknown key \"{part}\""))?); }
        ensure_focus();
        let ext = |e: bool| if e { KEYEVENTF_EXTENDEDKEY } else { KEYBD_EVENT_FLAGS(0) };
        for (c, e) in &codes { send(&[keyb(*c, 0, ext(*e))]); Self::nap(6); }
        for (c, e) in codes.iter().rev() { send(&[keyb(*c, 0, ext(*e) | KEYEVENTF_KEYUP)]); Self::nap(6); }
        Ok(())
    }
    /// Typing character by character, whatever the keyboard layout (any script).
    pub fn type_keys(&mut self, text: &str) -> Result<(), String> {
        ensure_focus();
        for (i, ch) in text.chars().enumerate() {
            if crate::halted() { return Err("stopped by the user".into()); }
            if i % 24 == 23 && self.user_moved() { return Err("stopped: the user moved the mouse".into()); }
            match ch {
                '\r' => continue,
                '\n' => send(&[keyb(0x0D, 0, KEYBD_EVENT_FLAGS(0)), keyb(0x0D, 0, KEYEVENTF_KEYUP)]),
                '\t' => send(&[keyb(0x09, 0, KEYBD_EVENT_FLAGS(0)), keyb(0x09, 0, KEYEVENTF_KEYUP)]),
                _ => { let mut b = [0u16; 2]; for u in ch.encode_utf16(&mut b) { send(&[keyb(0, *u, KEYEVENTF_UNICODE), keyb(0, *u, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)]); } }
            }
            Self::nap(5);
        }
        Ok(())
    }
}
