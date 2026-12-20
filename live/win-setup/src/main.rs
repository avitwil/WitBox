//! WitBox Live for Windows in one file. The tool needs one library beside it (WebView2Loader.dll) and, for voice,
//! the local speech engine (whisper-server.exe), so this small program carries them, puts them in the user's own folder (%LOCALAPPDATA%\WitBoxLive) and starts the tool.
//! Running it again replaces an older copy (the running tool is closed first) and starts the new one.
#![windows_subsystem = "windows"]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

const FILES: [(&str, &[u8]); 3] = [
    // the local speech engine (whisper.cpp); it is held by the tool while that runs, so it goes first after a close
    ("whisper-server.exe", include_bytes!(concat!(env!("WBL_PAYLOAD"), "/whisper-server.exe"))),
    ("witbox-live.exe", include_bytes!(concat!(env!("WBL_PAYLOAD"), "/witbox-live.exe"))),
    ("WebView2Loader.dll", include_bytes!(concat!(env!("WBL_PAYLOAD"), "/WebView2Loader.dll"))),
];

// This file is usually run from the Downloads folder, where a page can drop a file of any name: nothing may be loaded or
// run from beside it. Its own imports are only DLLs the system always takes from System32 (KnownDLLs; build.sh checks
// the import table), libraries loaded later come from System32 only, and taskkill is run by its full path.
#[link(name = "kernel32")]
extern "system" { fn SetDefaultDllDirectories(flags: u32) -> i32; fn GetSystemDirectoryW(buf: *mut u16, size: u32) -> u32; }
const LOAD_LIBRARY_SEARCH_SYSTEM32: u32 = 0x800;
fn system32(exe: &str) -> PathBuf {
    let mut b = [0u16; 260];
    let n = unsafe { GetSystemDirectoryW(b.as_mut_ptr(), b.len() as u32) } as usize;
    PathBuf::from(if n > 0 && n < b.len() { String::from_utf16_lossy(&b[..n]) } else { r"C:\Windows\System32".into() }).join(exe)
}

#[link(name = "user32")]
extern "system" { fn MessageBoxW(hwnd: *mut core::ffi::c_void, text: *const u16, caption: *const u16, kind: u32) -> i32; }
fn alert(text: &str) {
    let w = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    unsafe { MessageBoxW(std::ptr::null_mut(), w(text).as_ptr(), w("WitBox Live").as_ptr(), 0x40 | 0x10000 | 0x40000); }
}
fn same(p: &Path, bytes: &[u8]) -> bool { std::fs::metadata(p).map(|m| m.len() == bytes.len() as u64).unwrap_or(false) && std::fs::read(p).map(|b| b == bytes).unwrap_or(false) }

/// The address in the trailer of this file, if the server put one there.
fn server_of(bytes: &[u8]) -> Option<String> {
    const MARK: &[u8] = b"\nWITBOX-SERVER:";
    let tail = &bytes[bytes.len().saturating_sub(400)..];
    let at = tail.windows(MARK.len()).rposition(|w| w == MARK)?;
    let u = std::str::from_utf8(&tail[at + MARK.len()..]).ok()?.trim().to_string();
    ((u.starts_with("https://") || u.starts_with("http://")) && !u.contains(char::is_whitespace) && u.chars().all(|c| c.is_ascii_graphic())).then_some(u)
}

fn main() {
    unsafe { SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32); }
    let dir = Path::new(&std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into())).join("WitBoxLive");
    if let Err(e) = std::fs::create_dir_all(&dir) { return alert(&format!("Cannot create the folder {0}: {e}\n\nאי אפשר ליצור את התיקייה {0}: {e}", dir.display())); }
    let mut closed = false;
    for (name, bytes) in FILES {
        let p = dir.join(name);
        if same(&p, bytes) { continue; }
        if std::fs::write(&p, bytes).is_ok() { continue; }
        // the older copy is running and holds its file: close it, then write
        if !closed { let _ = Command::new(system32("taskkill.exe")).args(["/IM", "witbox-live.exe", "/IM", "whisper-server.exe", "/F"]).creation_flags(0x0800_0000).status(); closed = true; }
        let mut done = false;
        for _ in 0..20 { std::thread::sleep(std::time::Duration::from_millis(150)); if std::fs::write(&p, bytes).is_ok() { done = true; break; } }
        if !done { return alert(&format!("Cannot write the file {0}.\n\nאי אפשר לכתוב את הקובץ {0}.", p.display())); }
    }
    // The WitBox server that handed this file out wrote its own address after the program's last byte
    // ("\nWITBOX-SERVER:<address>\n"); the tool reads it from server.txt beside it. A copy without one keeps the file it has.
    if let Some(u) = std::env::current_exe().ok().and_then(|p| std::fs::read(p).ok()).and_then(|b| server_of(&b)) { let _ = std::fs::write(dir.join("server.txt"), u); }
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Err(e) = Command::new(dir.join("witbox-live.exe")).args(args).current_dir(&dir).spawn() { alert(&format!("WitBox Live could not start: {e}\n\nWitBox Live לא הצליח לעלות: {e}")); }
}
