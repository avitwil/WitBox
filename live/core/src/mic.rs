//! The microphone and the speech engine's surroundings on Linux: PipeWire (`pw-record`, `pw-dump`), and
//! `whisper-server` from the system.
use serde_json::Value;
use std::io::Read;
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

/// A child that dies with us, whatever way we go.
pub fn tied(cmd: &mut Command) -> &mut Command {
    unsafe { cmd.pre_exec(|| { libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM); Ok(()) }) }
}
pub fn adopt(_child: &Child) {}
fn runtime_env(cmd: &mut Command) {
    if std::env::var_os("XDG_RUNTIME_DIR").is_none() { cmd.env("XDG_RUNTIME_DIR", format!("/run/user/{}", unsafe { libc::getuid() })); }
}
pub fn engine() -> String { "whisper-server".into() }

/// whisper-server listens on a unix socket when its host is a path ending in ".sock" (1.8 and later); an older one gets
/// a loopback port picked for the run instead.
fn sockets() -> bool {
    static S: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *S.get_or_init(|| Command::new(engine()).arg("--help").stdin(Stdio::null()).output().map(|o| [o.stdout, o.stderr].iter().any(|t| String::from_utf8_lossy(t).contains("unix socket"))).unwrap_or(false))
}
/// The folder for the engines' sockets: a fresh name for this run, in the user's own runtime folder, open to us alone.
/// No other user can connect to a socket in it, and a web page cannot reach a unix socket at all.
fn private_dir() -> Option<PathBuf> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt};
    static D: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    let d = D.get_or_init(|| {
        let base = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from).filter(|p| p.is_dir()).unwrap_or_else(std::env::temp_dir);
        Some(base.join(format!("witbox-live-{}", crate::voice::secret()?)))
    }).clone()?;
    match std::fs::DirBuilder::new().mode(0o700).create(&d) {
        Ok(()) => Some(d),
        // ours from an earlier start of the engine in this run; anything else under that name is not used
        Err(_) => std::fs::symlink_metadata(&d).ok().filter(|m| m.is_dir() && m.uid() == unsafe { libc::getuid() } && m.mode() & 0o077 == 0).map(|_| d),
    }
}
/// The socket for one engine (`None`: a loopback port).
pub fn socket(name: &str) -> Option<String> { if !sockets() { return None; } Some(private_dir()?.join(format!("{name}.sock")).to_string_lossy().into_owned()) }
pub fn unsocket(sock: Option<&str>) {
    let Some(s) = sock else { return };
    let _ = std::fs::remove_file(s);
    if let Some(d) = std::path::Path::new(s).parent() { let _ = std::fs::remove_dir(d); } // only once it is empty
}
/// A connection to the engine whose process is `pid`, or an error when anything else answers there.
pub fn dial(sock: Option<&str>, port: u16, pid: u32) -> Result<Box<dyn crate::voice::Conn + Send>, String> {
    use std::os::fd::AsRawFd;
    let t = Some(Duration::from_secs(60));
    if let Some(p) = sock {
        let s = std::os::unix::net::UnixStream::connect(p).map_err(|e| e.to_string())?;
        // the kernel's word on who is listening at the other end
        let mut cr: libc::ucred = unsafe { std::mem::zeroed() };
        let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
        let r = unsafe { libc::getsockopt(s.as_raw_fd(), libc::SOL_SOCKET, libc::SO_PEERCRED, &mut cr as *mut _ as *mut libc::c_void, &mut len) };
        if r != 0 || cr.pid as u32 != pid { return Err("another process answers on the speech engine's socket".into()); }
        let _ = s.set_read_timeout(t); let _ = s.set_write_timeout(t);
        return Ok(Box::new(s));
    }
    let s = std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_secs(2)).map_err(|e| e.to_string())?;
    if !tcp_served_by(&s, port, pid) { return Err("another process answers on the speech engine's port".into()); }
    let _ = s.set_read_timeout(t); let _ = s.set_write_timeout(t);
    Ok(Box::new(s))
}
/// True when the engine's end of this very connection is a socket of the process `pid` (from /proc/net/tcp: the entry
/// from the engine's port to ours, which has an inode once the engine accepted it).
fn tcp_served_by(s: &std::net::TcpStream, port: u16, pid: u32) -> bool {
    let Ok(me) = s.local_addr().map(|a| a.port()) else { return false };
    let at = |a: &str| a.split_once(':').and_then(|(h, p)| Some((h.to_string(), u16::from_str_radix(p, 16).ok()?)));
    let t = Instant::now();
    let inode = loop {
        let found = std::fs::read_to_string("/proc/net/tcp").ok().and_then(|tab| tab.lines().skip(1).find_map(|l| {
            let f: Vec<&str> = l.split_whitespace().collect();
            (f.len() > 9 && at(f[1]) == Some(("0100007F".into(), port)) && at(f[2]) == Some(("0100007F".into(), me)) && f[9] != "0").then(|| f[9].to_string())
        }));
        if let Some(i) = found { break i; }
        if t.elapsed() > Duration::from_secs(2) { return false; }
        std::thread::sleep(Duration::from_millis(10));
    };
    let want = format!("socket:[{inode}]");
    std::fs::read_dir(format!("/proc/{pid}/fd")).map(|d| d.flatten().any(|e| std::fs::read_link(e.path()).is_ok_and(|l| l.to_string_lossy() == want))).unwrap_or(false)
}
pub fn threads() -> String { "12".into() }
/// The models are on this machine already (the WitBox server's own).
pub fn prepare(_models: &crate::voice::Models, _note: &dyn Fn(&str)) -> Result<(), String> { Ok(()) }

/// The microphones PipeWire knows: (node name, what the person sees).
pub fn microphones() -> Vec<(String, String)> {
    let mut c = Command::new("pw-dump"); runtime_env(&mut c);
    let Ok(out) = c.stderr(Stdio::null()).output() else { return vec![] };
    let Ok(Value::Array(nodes)) = serde_json::from_slice::<Value>(&out.stdout) else { return vec![] };
    nodes.iter().filter_map(|n| {
        let p = &n["info"]["props"];
        let class = p["media.class"].as_str()?;
        if class != "Audio/Source" && class != "Audio/Source/Virtual" { return None; }
        let name = p["node.name"].as_str()?.to_string();
        Some((name.clone(), p["node.description"].as_str().or(p["node.nick"].as_str()).unwrap_or(&name).to_string()))
    }).collect()
}

/// An open microphone: 16 kHz, one channel, 16 bit.
pub struct Mic(Child);
impl Mic {
    pub fn open(name: &str) -> Result<Self, String> {
        let mut c = Command::new("pw-record"); runtime_env(&mut c);
        c.args(["--rate", "16000", "--channels", "1", "--format", "s16", "--raw"]);
        if !name.is_empty() { c.args(["--target", name]); }
        c.arg("-").stdout(Stdio::piped()).stderr(Stdio::null());
        tied(&mut c).spawn().map(Mic).map_err(|e| format!("cannot open the microphone (pw-record): {e}"))
    }
    /// The next samples. Blocks until they are there.
    pub fn frame(&mut self, buf: &mut [i16]) -> bool {
        let mut b = vec![0u8; buf.len() * 2];
        if self.0.stdout.as_mut().map(|o| o.read_exact(&mut b).is_ok()) != Some(true) { return false; }
        for (i, s) in buf.iter_mut().enumerate() { *s = i16::from_le_bytes([b[i * 2], b[i * 2 + 1]]); }
        true
    }
}
impl Drop for Mic { fn drop(&mut self) { let _ = self.0.kill(); let _ = self.0.wait(); } }

#[cfg(test)]
mod tests {
    use super::dial;
    use std::io::{Read, Write};
    #[test]
    fn only_the_expected_process_counts_as_the_engine() {
        let me = std::process::id();
        // a unix socket: the kernel names the listening process
        let d = std::env::temp_dir().join(format!("wbl-test-{}", crate::voice::secret().unwrap()));
        std::fs::create_dir(&d).unwrap();
        let p = d.join("x.sock"); let ps = p.to_str().unwrap();
        let l = std::os::unix::net::UnixListener::bind(&p).unwrap();
        std::thread::spawn(move || for c in l.incoming().flatten() { let mut c = c; let _ = c.write_all(b"ok"); });
        let mut c = dial(Some(ps), 1, me).expect("our own listener"); let mut b = [0u8; 2]; c.read_exact(&mut b).unwrap(); assert_eq!(&b, b"ok");
        assert!(dial(Some(ps), 1, 1).is_err(), "a socket held by another process is not the engine");
        // a loopback port: the engine's end of the connection must be a socket of that process
        let l = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap(); let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || { let mut keep = vec![]; for c in l.incoming().flatten() { keep.push(c); } });
        assert!(dial(None, port, me).is_ok(), "our own listener");
        assert!(dial(None, port, 1).is_err(), "a port held by another process is not the engine");
        let _ = std::fs::remove_dir_all(&d);
    }
}
