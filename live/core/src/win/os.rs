//! What the program needs from Windows itself: true pixel positions, one running copy, a log file, a plain message box.
use std::io::Write;
use std::sync::Mutex;
use windows::core::{w, HSTRING};
use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
use windows::Win32::System::Threading::CreateMutexW;
use windows::Win32::UI::HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
use windows::Win32::UI::WindowsAndMessaging::*;

static LOG: Mutex<Option<std::fs::File>> = Mutex::new(None);

pub fn config_dir() -> std::path::PathBuf { std::path::PathBuf::from(std::env::var("APPDATA").unwrap_or_else(|_| ".".into())).join("witbox-live") }

/// `waiting`: this copy is the one that sits and waits for the button. Only one of those runs at a time.
pub fn setup(waiting: bool) {
    unsafe {
        // positions from the screen, from the accessibility tree and for the mouse must all be the same real pixels
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        if waiting {
            // a copy that restarts itself hands over to us: give it a moment to go
            let mut tries = if std::env::var_os("WBL_RESTART").is_some() { 40 } else { 1 };
            loop {
                let h = CreateMutexW(None, false, w!("Local\\WitBoxLiveWaiting"));
                tries -= 1;
                if GetLastError() != ERROR_ALREADY_EXISTS || tries == 0 { break; }
                if let Ok(h) = h { let _ = windows::Win32::Foundation::CloseHandle(h); }
                std::thread::sleep(std::time::Duration::from_millis(250));
            }
            if GetLastError() == ERROR_ALREADY_EXISTS { alert(crate::tr("WitBox Live כבר פועל במחשב הזה.\nלוחצים \"שלוט במחשב שלי\" בצ'אט של בוט ב‑WitBox.", "WitBox Live is already running on this computer.\nPress \"Control my computer\" in a bot's chat in WitBox.")); std::process::exit(0); }
        }
    }
    let dir = config_dir();
    let _ = std::fs::create_dir_all(&dir);
    let f = dir.join("live.log");
    if std::fs::metadata(&f).map(|m| m.len() > 1_000_000).unwrap_or(false) { let _ = std::fs::rename(&f, dir.join("live.old.log")); }
    *LOG.lock().unwrap() = std::fs::OpenOptions::new().create(true).append(true).open(f).ok();
}
/// A line for the log file beside the settings (there is no console to print to).
pub fn note(line: &str) { if let Ok(mut l) = LOG.lock() { if let Some(f) = l.as_mut() { let _ = writeln!(f, "{line}"); } } }
pub fn alert(text: &str) { unsafe { MessageBoxW(None, &HSTRING::from(text), w!("WitBox Live"), MB_OK | MB_ICONINFORMATION | MB_SETFOREGROUND | MB_TOPMOST); } }
pub fn info() -> String {
    unsafe { format!("screen {}x{} at {},{}, main display {}x{}", GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN), GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN), GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) }
}
