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

/// `server` is the address the WitBox app uses (https://host, or http://127.0.0.1:port on the server itself).
pub fn start(server: &str, id: &str, name: &str, on: impl Fn(Net) + Send + 'static) -> Sender<String> {
    let base = server.trim_end_matches('/').replacen("https://", "wss://", 1).replacen("http://", "ws://", 1);
    let url = format!("{base}/ws/live?id={}&name={}&platform={}", enc(id), enc(name), std::env::consts::OS);
    let _ = rustls::crypto::ring::default_provider().install_default();
    let (tx, rx) = channel::<String>();
    std::thread::spawn(move || {
        let mut told = false;
        loop {
            match tungstenite::connect(url.as_str()) {
                Ok((mut ws, _)) => {
                    let t = Some(Duration::from_millis(40));
                    match ws.get_ref() { MaybeTlsStream::Plain(s) => { let _ = s.set_read_timeout(t); } MaybeTlsStream::Rustls(s) => { let _ = s.get_ref().set_read_timeout(t); } _ => {} }
                    while rx.try_recv().is_ok() {} // what was written for a line that is gone means nothing now
                    told = false; on(Net::Up);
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
                Err(e) => { if !told { told = true; on(Net::Down(e.to_string())); } }
            }
            std::thread::sleep(Duration::from_secs(3));
        }
    });
    tx
}
