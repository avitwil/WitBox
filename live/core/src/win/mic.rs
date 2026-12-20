//! The microphone and the speech engine's surroundings on Windows. The microphone is read through the system's wave
//! input (which converts whatever the device gives to 16 kHz, one channel). The speech engine is whisper.cpp's
//! `whisper-server.exe` beside this program; the two model files are fetched once from the owner's own WitBox server
//! and kept in %LOCALAPPDATA%\WitBoxLive\models. Nothing that is said leaves the computer.
use std::io::{Read, Write};
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command};
use std::time::{Duration, Instant};
use windows::core::PCWSTR;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::Media::Audio::*;
use windows::Win32::System::JobObjects::*;

/// A helper process never opens a console window of its own.
pub fn tied(cmd: &mut Command) -> &mut Command { cmd.creation_flags(0x0800_0000) }
/// A helper process dies with us, whatever way we go: it is put in a job that closes when this program does.
pub fn adopt(child: &Child) {
    static JOB: std::sync::OnceLock<isize> = std::sync::OnceLock::new();
    unsafe {
        let job = *JOB.get_or_init(|| {
            let Ok(j) = CreateJobObjectW(None, PCWSTR::null()) else { return 0 };
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let _ = SetInformationJobObject(j, JobObjectExtendedLimitInformation, &info as *const _ as *const _, std::mem::size_of_val(&info) as u32);
            j.0 as isize
        });
        if job != 0 { let _ = AssignProcessToJobObject(HANDLE(job as *mut _), HANDLE(child.as_raw_handle() as *mut _)); }
    }
}
fn home() -> PathBuf { std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf())).unwrap_or_else(|| PathBuf::from(".")) }
pub fn engine() -> String { home().join("whisper-server.exe").to_string_lossy().into_owned() }
/// No unix sockets here: each engine gets a loopback port picked for the run.
pub fn socket(_name: &str) -> Option<String> { None }
pub fn unsocket(_sock: Option<&str>) {}
/// A connection to the engine whose process is `pid`, or an error when anything else answers on its port (another
/// user's program that took the port can bind it beside ours on Windows, so each connection is checked).
pub fn dial(_sock: Option<&str>, port: u16, pid: u32) -> Result<Box<dyn crate::voice::Conn + Send>, String> {
    let s = std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_secs(2)).map_err(|e| e.to_string())?;
    let me = s.local_addr().map_err(|e| e.to_string())?.port();
    let t = Instant::now();
    while !served_by(port, me, pid) { if t.elapsed() > Duration::from_secs(2) { return Err("another process answers on the speech engine's port".into()); } std::thread::sleep(Duration::from_millis(10)); }
    let _ = s.set_read_timeout(Some(Duration::from_secs(60))); let _ = s.set_write_timeout(Some(Duration::from_secs(60)));
    Ok(Box::new(s))
}
/// True when the system's table of connections says the engine's end of ours (from its port to ours) belongs to `pid`.
fn served_by(port: u16, me: u16, pid: u32) -> bool {
    #[link(name = "iphlpapi")]
    extern "system" { fn GetExtendedTcpTable(table: *mut core::ffi::c_void, size: *mut u32, order: i32, af: u32, class: i32, reserved: u32) -> u32; }
    const AF_INET: u32 = 2; const TCP_TABLE_OWNER_PID_CONNECTIONS: i32 = 4; const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
    let (mut buf, mut size) = (vec![0u32; 1024], 4096u32);
    loop {
        let r = unsafe { GetExtendedTcpTable(buf.as_mut_ptr() as *mut _, &mut size, 0, AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS, 0) };
        if r == 0 { break; }
        if r != ERROR_INSUFFICIENT_BUFFER || size as usize > 64 << 20 { return false; }
        buf = vec![0u32; size as usize / 4 + 64];
    }
    // MIB_TCPTABLE_OWNER_PID: the count, then rows of six numbers: state, local address, local port, remote address,
    // remote port, owning process. Ports are in network order in the low 16 bits; 127.0.0.1 reads as 0x0100007f.
    let port_of = |d: u32| u16::from_be(d as u16);
    let n = (buf[0] as usize).min((buf.len() - 1) / 6);
    buf[1..1 + n * 6].chunks_exact(6).any(|r| r[1] == 0x0100_007f && port_of(r[2]) == port && r[3] == 0x0100_007f && port_of(r[4]) == me && r[5] == pid)
}
pub fn models_dir() -> String { PathBuf::from(std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into())).join("WitBoxLive").join("models").to_string_lossy().into_owned() }
/// Most of the processor, not all of it: the rest of the computer keeps working while a sentence is read.
pub fn threads() -> String { let n = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4); (n * 3 / 4).clamp(2, 12).to_string() }

/// One file from the owner's server into the models folder, with a word about the progress.
fn fetch(source: &str, file: &std::path::Path, what: &str, note: &dyn Fn(&str)) -> Result<(), String> {
    let name = file.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let url = format!("{}/api/live/tool?os=windows&part={name}", source.trim_end_matches('/'));
    let agent = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(15)).timeout_read(Duration::from_secs(40)).build();
    let res = agent.get(&url).call().map_err(|e| match e { ureq::Error::Status(c, _) => crate::trf!("השרת ענה {c} ל‑{name}", "The server answered {c} for {name}"), e => crate::trf!("אין חיבור לשרת WitBox: {e}", "No connection to the WitBox server: {e}") })?;
    let total: u64 = res.header("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    let part = file.with_extension("part");
    let mut out = std::fs::File::create(&part).map_err(|e| format!("{}: {e}", part.display()))?;
    let (mut r, mut buf, mut got, mut last) = (res.into_reader(), vec![0u8; 1 << 16], 0u64, Instant::now() - Duration::from_secs(1));
    loop {
        let n = r.read(&mut buf).map_err(|e| crate::trf!("ההורדה נקטעה: {e}", "The download was cut off: {e}"))?;
        if n == 0 { break; }
        out.write_all(&buf[..n]).map_err(|e| crate::trf!("אין מקום או אין גישה לדיסק: {e}", "No space on the disk, or no access to it: {e}"))?;
        got += n as u64;
        if last.elapsed() > Duration::from_millis(400) {
            last = Instant::now();
            note(&if total > 0 { crate::trf!("מוריד את {what} (פעם אחת): {}% מתוך {} MB", "Downloading the {what} (only once): {}% of {} MB", got * 100 / total, total >> 20) } else { crate::trf!("מוריד את {what} (פעם אחת): {} MB", "Downloading the {what} (only once): {} MB", got >> 20) });
        }
    }
    drop(out);
    if total > 0 && got != total { let _ = std::fs::remove_file(&part); return Err(crate::tr("ההורדה נקטעה באמצע. לוחצים שוב על המיקרופון.", "The download stopped halfway. Press the microphone again.").into()); }
    std::fs::rename(&part, file).map_err(|e| format!("{}: {e}", file.display()))
}
/// The engine and the models must be on this computer before the first word is heard.
pub fn prepare(models: &crate::voice::Models, note: &dyn Fn(&str)) -> Result<(), String> {
    if !std::path::Path::new(&engine()).exists() { return Err(crate::tr("מנוע הדיבור חסר (whisper-server.exe). מריצים שוב את קובץ ההתקנה מ‑WitBox.", "The speech engine is missing (whisper-server.exe). Run the setup file from WitBox again.").into()); }
    for (path, what) in [(Some(&models.fin), crate::tr("מודל הדיבור", "speech model")), (models.fast.as_ref(), crate::tr("המודל המהיר", "fast model"))] {
        let Some(path) = path else { continue };
        let file = std::path::Path::new(path);
        if std::fs::metadata(file).map(|m| m.len() > 1_000_000).unwrap_or(false) { continue; }
        let Some(source) = models.source.as_deref() else { return Err(crate::trf!("חסר קובץ מודל הדיבור: {path}", "The speech model file is missing: {path}")) };
        if let Some(d) = file.parent() { let _ = std::fs::create_dir_all(d); }
        crate::diag(&format!("voice: fetching {} from the owner's server", file.file_name().and_then(|n| n.to_str()).unwrap_or("")));
        fetch(source, file, what, note)?;
    }
    Ok(())
}

fn devices() -> Vec<String> {
    unsafe {
        (0..waveInGetNumDevs()).map(|i| {
            let mut c = WAVEINCAPSW::default();
            if waveInGetDevCapsW(i as usize, &mut c, std::mem::size_of::<WAVEINCAPSW>() as u32) != 0 { return String::new(); }
            let n = c.szPname; let end = n.iter().position(|&u| u == 0).unwrap_or(n.len());
            String::from_utf16_lossy(&n[..end])
        }).collect()
    }
}
/// The microphones Windows knows: (name, what the person sees). The system's default is the empty choice.
pub fn microphones() -> Vec<(String, String)> { devices().into_iter().filter(|n| !n.is_empty()).map(|n| (n.clone(), n)).collect() }

/// A header's flags, which the driver writes behind our back: read volatile, byte by byte (the struct is packed, so
/// the field need not be aligned).
fn flags(h: &WAVEHDR) -> u32 { let p = std::ptr::addr_of!(h.dwFlags) as *const u8; u32::from_le_bytes(std::array::from_fn(|i| unsafe { p.add(i).read_volatile() })) }
const BUFS: usize = 32;
const LEN: usize = 320; // 20 ms each: together a little over half a second of slack
/// An open microphone: 16 kHz, one channel, 16 bit.
pub struct Mic { h: HWAVEIN, hdrs: Box<[WAVEHDR; BUFS]>, _data: Box<[[i16; LEN]; BUFS]>, next: usize, at: usize }
unsafe impl Send for Mic {}
impl Mic {
    pub fn open(name: &str) -> Result<Self, String> {
        unsafe {
            let id = if name.is_empty() { WAVE_MAPPER } else { devices().iter().position(|d| d == name).map(|i| i as u32).unwrap_or(WAVE_MAPPER) };
            let fmt = WAVEFORMATEX { wFormatTag: WAVE_FORMAT_PCM as u16, nChannels: 1, nSamplesPerSec: 16000, nAvgBytesPerSec: 32000, nBlockAlign: 2, wBitsPerSample: 16, cbSize: 0 };
            let mut h = HWAVEIN::default();
            let e = waveInOpen(Some(&mut h), id, &fmt, None, None, CALLBACK_NULL);
            if e != 0 { return Err(crate::trf!("אי אפשר לפתוח את המיקרופון (קוד {e}). בודקים שמיקרופון מחובר, ושבהגדרות Windows ← פרטיות ואבטחה ← מיקרופון מותרת גישה לאפליקציות שולחן עבודה.", "Cannot open the microphone (code {e}). Check that a microphone is connected, and that Windows Settings → Privacy & security → Microphone lets desktop apps use it.")); }
            let mut data: Box<[[i16; LEN]; BUFS]> = Box::new([[0; LEN]; BUFS]);
            let mut hdrs: Box<[WAVEHDR; BUFS]> = Box::new([WAVEHDR::default(); BUFS]);
            for i in 0..BUFS {
                hdrs[i].lpData = windows::core::PSTR(data[i].as_mut_ptr() as *mut u8);
                hdrs[i].dwBufferLength = (LEN * 2) as u32;
                waveInPrepareHeader(h, &mut hdrs[i], std::mem::size_of::<WAVEHDR>() as u32);
                waveInAddBuffer(h, &mut hdrs[i], std::mem::size_of::<WAVEHDR>() as u32);
            }
            let e = waveInStart(h);
            if e != 0 { waveInClose(h); return Err(crate::trf!("המיקרופון לא התחיל להקליט (קוד {e})", "The microphone did not start recording (code {e})")); }
            Ok(Self { h, hdrs, _data: data, next: 0, at: 0 })
        }
    }
    /// The next samples. Blocks until they are there; false when the device went away.
    pub fn frame(&mut self, buf: &mut [i16]) -> bool {
        let mut filled = 0;
        while filled < buf.len() {
            let t = Instant::now();
            // the system fills the buffers in the order they were given
            while flags(&self.hdrs[self.next]) & WHDR_DONE == 0 {
                if t.elapsed() > Duration::from_secs(3) { return false; }
                std::thread::sleep(Duration::from_millis(4));
            }
            let got = (self.hdrs[self.next].dwBytesRecorded as usize / 2).min(LEN);
            if got == 0 { return false; } // the device was closed under us
            let take = (got - self.at).min(buf.len() - filled);
            buf[filled..filled + take].copy_from_slice(&self._data[self.next][self.at..self.at + take]);
            filled += take; self.at += take;
            if self.at >= got {
                self.at = 0;
                unsafe { self.hdrs[self.next].dwFlags &= !WHDR_DONE; self.hdrs[self.next].dwBytesRecorded = 0; if waveInAddBuffer(self.h, &mut self.hdrs[self.next], std::mem::size_of::<WAVEHDR>() as u32) != 0 { return false; } }
                self.next = (self.next + 1) % BUFS;
            }
        }
        true
    }
}
impl Drop for Mic {
    fn drop(&mut self) {
        unsafe { waveInReset(self.h); for i in 0..BUFS { waveInUnprepareHeader(self.h, &mut self.hdrs[i], std::mem::size_of::<WAVEHDR>() as u32); } waveInClose(self.h); }
    }
}
