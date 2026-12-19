//! The microphone and the speech engine's surroundings on Linux: PipeWire (`pw-record`, `pw-dump`), and
//! `whisper-server` from the system.
use serde_json::Value;
use std::io::Read;
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};

/// A child that dies with us, whatever way we go.
pub fn tied(cmd: &mut Command) -> &mut Command {
    unsafe { cmd.pre_exec(|| { libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM); Ok(()) }) }
}
pub fn adopt(_child: &Child) {}
fn runtime_env(cmd: &mut Command) {
    if std::env::var_os("XDG_RUNTIME_DIR").is_none() { cmd.env("XDG_RUNTIME_DIR", format!("/run/user/{}", unsafe { libc::getuid() })); }
}
pub fn engine() -> String { "whisper-server".into() }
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
