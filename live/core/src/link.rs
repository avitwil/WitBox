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

/// Is this an address the tool agrees to keep a line to? The line carries the keyboard and the mouse of this computer,
/// and the server is known only by its address, so plain http is taken only where the network itself protects it:
/// this computer (loopback) and the owner's tailnet (100.64.0.0/10, fd7a:115c:a1e0::/48, a *.ts.net name). Anywhere
/// else the address must be https. → why not, when it is refused.
pub fn server_ok(u: &str) -> Result<(), &'static str> {
    let (plain, rest) = if let Some(r) = u.strip_prefix("https://") { (false, r) } else if let Some(r) = u.strip_prefix("http://") { (true, r) } else { return Err("not an http(s) address") };
    let auth = rest.split(['/', '?', '#']).next().unwrap_or("");
    if auth.is_empty() || auth.contains('@') || u.len() >= 300 || u.contains(char::is_whitespace) { return Err("not a server address"); }
    if !plain { return Ok(()); }
    let host = if let Some(r) = auth.strip_prefix('[') { r.split(']').next().unwrap_or("") } else { auth.rsplit_once(':').map_or(auth, |(h, p)| if p.chars().all(|c| c.is_ascii_digit()) { h } else { auth }) };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    let private = match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(a)) => { let o = a.octets(); a.is_loopback() || (o[0] == 100 && (o[1] & 0xc0) == 64) }
        Ok(std::net::IpAddr::V6(a)) => { let g = a.segments(); a.is_loopback() || (g[0] == 0xfd7a && g[1] == 0x115c && g[2] == 0xa1e0) }
        Err(_) => host == "localhost" || host.ends_with(".localhost") || host.ends_with(".ts.net"),
    };
    if private { Ok(()) } else { Err("plain http outside this computer and the tailnet") }
}
#[cfg(test)]
mod tests {
    use super::server_ok;
    #[test] fn addresses() {
        for u in ["https://example.com", "https://box.tail1234.ts.net", "https://192.168.1.5:8443/x", "http://127.0.0.1:8787", "http://localhost:3000", "http://[::1]:8787", "http://100.64.0.1", "http://100.127.255.254:8080",
            "http://box.tail1234.ts.net", "http://BOX.Tail1234.TS.NET.", "http://[fd7a:115c:a1e0::5]:80"] { assert!(server_ok(u).is_ok(), "{u}"); }
        for u in ["http://192.168.1.5", "http://192.168.1.5:8787", "http://10.0.0.2", "http://example.com", "http://100.63.255.255", "http://100.128.0.1", "http://ts.net.evil.example", "http://evil.example/.ts.net", "http://x.ts.net@evil.example",
            "http://[fd00::1]", "http://127.0.0.1.evil.example", "ftp://127.0.0.1", "127.0.0.1", "http://", "https://", "http://a b.ts.net"] { assert!(server_ok(u).is_err(), "{u}"); }
    }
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
