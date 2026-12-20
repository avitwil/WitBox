//! The line to the WitBox server (`/ws/live`): text frames of JSON, both ways. What goes up is the screen map (text)
//! and what comes down is the model's actions. The line is kept open and re-opened when it drops.
use serde_json::Value;
use std::sync::mpsc::{channel, Sender};
use std::time::Duration;
use tungstenite::{stream::MaybeTlsStream, Message};

pub enum Net { Up, Down(String), Msg(Value) }

fn enc(s: &str) -> String { s.bytes().map(|b| if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.' { (b as char).to_string() } else { format!("%{b:02X}") }).collect() }

/// This computer's own id for the server (made once, kept beside the settings) and its name.
pub fn identity(dir: &std::path::Path) -> (String, String) {
    let f = dir.join("id");
    let id = std::fs::read_to_string(&f).ok().map(|s| s.trim().to_string()).filter(|s| s.len() >= 16).unwrap_or_else(|| {
        let mut b = [0u8; 16];
        let mut got = false;
        if let Ok(mut r) = std::fs::File::open("/dev/urandom") { use std::io::Read; got = r.read_exact(&mut b).is_ok(); }
        if !got { // no such file on Windows: the standard library's own random seeds
            use std::hash::{BuildHasher, Hasher};
            for c in b.chunks_mut(8) { let mut h = std::collections::hash_map::RandomState::new().build_hasher(); h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)); c.copy_from_slice(&h.finish().to_le_bytes()[..c.len()]); }
        }
        let id: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let _ = std::fs::create_dir_all(dir); let _ = std::fs::write(&f, &id); id
    });
    let name = std::fs::read_to_string("/etc/hostname").ok().or_else(|| std::env::var("COMPUTERNAME").ok()).or_else(|| std::env::var("HOSTNAME").ok()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| "computer".into());
    (id, name)
}

/// The key this copy of the tool shows a WitBox server that runs on this same computer (made once, kept beside the
/// settings, readable by this user only). Such a server serves a program on its own machine only once the owner
/// approved that program's key (server/access.mjs); on any other computer the key is simply not looked at.
pub fn local_key(dir: &std::path::Path) -> String {
    let f = dir.join("local-key");
    if let Some(k) = std::fs::read_to_string(&f).ok().map(|s| s.trim().to_string()).filter(|s| s.len() >= 32 && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric())) { return k; }
    let mut b = [0u8; 24];
    if getrandom::getrandom(&mut b).is_err() { return String::new(); } // no key: such a server will not take this tool
    let k: String = b.iter().map(|x| format!("{x:02x}")).collect();
    let _ = std::fs::create_dir_all(dir);
    #[cfg(unix)]
    { use std::io::Write; use std::os::unix::fs::OpenOptionsExt; if let Ok(mut o) = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&f) { let _ = o.write_all(k.as_bytes()); } }
    #[cfg(not(unix))]
    { let _ = std::fs::write(&f, &k); }
    k
}

/// `server` is the address the WitBox app uses (https://host, or http://127.0.0.1:port on the server itself).
pub fn start(server: &str, id: &str, name: &str, key: &str, on: impl Fn(Net) + Send + 'static) -> Sender<String> {
    let base = server.trim_end_matches('/').replacen("https://", "wss://", 1).replacen("http://", "ws://", 1);
    let url = format!("{base}/ws/live?id={}&name={}&platform={}", enc(id), enc(name), std::env::consts::OS);
    let _ = rustls::crypto::ring::default_provider().install_default();
    let (tx, rx) = channel::<String>();
    let key = key.to_string();
    std::thread::spawn(move || {
        let mut told = String::new();
        loop {
            use tungstenite::client::IntoClientRequest;
            let req = url.as_str().into_client_request().map(|mut r| { if let Ok(v) = tungstenite::http::HeaderValue::from_str(&key) { r.headers_mut().insert("x-witbox-local", v); } r });
            match req.and_then(tungstenite::connect) {
                Ok((mut ws, _)) => {
                    let t = Some(Duration::from_millis(40));
                    match ws.get_ref() { MaybeTlsStream::Plain(s) => { let _ = s.set_read_timeout(t); } MaybeTlsStream::Rustls(s) => { let _ = s.get_ref().set_read_timeout(t); } _ => {} }
                    while rx.try_recv().is_ok() {} // what was written for a line that is gone means nothing now
                    told.clear(); on(Net::Up);
                    let why = 'line: loop {
                        while let Ok(s) = rx.try_recv() { if let Err(e) = ws.send(Message::Text(s.into())) { break 'line e.to_string(); } }
                        match ws.read() {
                            Ok(Message::Text(t)) => { if let Ok(v) = serde_json::from_str::<Value>(t.as_str()) { on(Net::Msg(v)); } }
                            Ok(Message::Close(_)) => break "the server closed the line".to_string(),
                            Ok(_) => {}
                            Err(tungstenite::Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
                            Err(e) => break e.to_string(),
                        }
                    };
                    on(Net::Down(why));
                }
                Err(e) => {
                    // a server on this same computer that has not approved this tool yet names the code to approve it by
                    let code = match &e { tungstenite::Error::Http(r) => r.headers().get("x-witbox-local-code").and_then(|v| v.to_str().ok()).filter(|c| c.len() <= 12 && c.bytes().all(|b| b.is_ascii_alphanumeric())).map(String::from), _ => None };
                    let why = match code { Some(c) => format!("approve:{c}"), None => e.to_string() };
                    if told != why { told = why.clone(); on(Net::Down(why)); }
                }
            }
            std::thread::sleep(Duration::from_secs(3));
        }
    });
    tx
}
