//! "WitBox Setup": the graphical installer inside the app (`witbox --setup`).
//!
//! The window is a built-in page (setup.html). This module is the engine behind it: it
//! runs the installer and keeps the state the page renders (steps, log tail, a pending
//! sign-in, the result). The state lives here, not in the page, so a reloaded page or a
//! resumed setup (Windows, after the restart that enabling WSL needs) shows the same thing.
//!
//! Linux: the engine is `install.sh --progress-json` (see `parse_line` for the protocol),
//! run as the user; the script elevates its root steps through `$WITBOX_ELEVATE` (pkexec).
//! Windows: WSL2 + Ubuntu are set up first (setup_win.rs), then the same script runs
//! inside WSL and its progress is relayed.

#![cfg_attr(windows, allow(dead_code, unused_imports))]

use std::{
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
};

use serde::Serialize;
use serde_json::{json, Value};

use crate::app::{self, lock, Shared, UserEvent};

/// Prefix of a protocol line on stdout (the script uses it when fd 3 is not open, which is
/// how this app always runs it: one pipe works the same on Linux and through wsl.exe).
pub const MARK: &str = "@@WB ";
const LOG_TAIL: usize = 200;
const LOG_MAX: usize = 5000;
/// The script-side bootstrap: fetches install.sh + the server package of this release,
/// checks them against SHA256SUMS and hands over to install.sh. Shared by Linux and WSL.
pub const BOOTSTRAP: &str = include_str!("setup_bootstrap.sh");

// ---------------------------------------------------------------------------------------
// choices

#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize)]
pub struct Choices {
    /// "app" | "server" | "all"
    pub what: String,
    /// Install folder (on Windows: of the app; the server lives inside WSL).
    pub dir: String,
    /// "he" | "en"
    pub lang: String,
    /// "builtin" | "system"
    pub net: String,
    /// "vm" | "containers" | "none"
    pub pc: String,
    pub voice: bool,
}

impl Choices {
    pub fn from_json(v: &Value) -> Result<Self, String> {
        let s = |k: &str| v[k].as_str().unwrap_or("").trim().to_string();
        let c = Choices { what: s("what"), dir: s("dir"), lang: s("lang"), net: s("net"), pc: s("pc"), voice: v["voice"].as_bool().unwrap_or(false) };
        let one_of = |value: &str, allowed: &[&str], name: &str| {
            if allowed.contains(&value) { Ok(()) } else { Err(format!("{name}: unexpected value {value:?}")) }
        };
        one_of(&c.what, &["app", "server", "all"], "what")?;
        one_of(&c.lang, &["he", "en"], "lang")?;
        if c.what != "app" {
            one_of(&c.net, &["builtin", "system"], "net")?;
            one_of(&c.pc, &["vm", "containers", "none"], "pc")?;
        }
        if c.dir.is_empty() || c.dir.contains(['\n', '\r', '\0']) || !Path::new(&c.dir).is_absolute() {
            return Err("the install folder must be a full path".into());
        }
        Ok(c)
    }

    pub fn wants_server(&self) -> bool {
        self.what != "app"
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn wants_app(&self) -> bool {
        self.what != "server"
    }

    /// Arguments for `install.sh` (the contract since 1.18). `dir` is the folder on the
    /// machine that runs the script (inside WSL that is not the Windows app folder).
    pub fn install_args(&self, dir: &str) -> Vec<String> {
        let mut a: Vec<String> = vec![
            match self.what.as_str() {
                "app" => "--app-only",
                "server" => "--server-only",
                _ => "--all",
            }
            .into(),
            "--dir".into(),
            dir.into(),
            "--lang".into(),
            self.lang.clone(),
        ];
        if self.wants_server() {
            a.extend(["--net".into(), self.net.clone(), "--pc".into(), self.pc.clone()]);
            a.push(if self.voice { "--voice" } else { "--no-voice" }.into());
        }
        a.extend(["--yes".into(), "--progress-json".into()]);
        a
    }

    /// Arguments an installer from before 1.18 understands (no modes, no progress).
    pub fn legacy_args(&self, dir: &str) -> Vec<String> {
        let mut a: Vec<String> = vec!["--dir".into(), dir.into(), "--lang".into(), self.lang.clone(), "--yes".into()];
        a.push(if self.voice { "--voice" } else { "--no-voice" }.into());
        if self.pc == "none" {
            a.push("--no-vm".into());
        }
        a
    }
}

/// Does this install.sh speak the progress protocol?
pub fn script_supports_progress(text: &str) -> bool {
    text.contains("--progress-json")
}

/// `'…'` quoting for /bin/sh.
pub fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// What to type in a terminal when the window cannot ask for administrator rights.
pub fn terminal_command(script: Option<&Path>, release_base: &str, args: &[String]) -> String {
    let args: Vec<String> = args.iter().filter(|a| *a != "--progress-json").map(|a| sh_quote(a)).collect();
    match script {
        Some(p) => format!("bash {} {}", sh_quote(&p.to_string_lossy()), args.join(" ")),
        None => format!("curl -fLO {release_base}/install.sh && bash install.sh {}", args.join(" ")),
    }
}

// ---------------------------------------------------------------------------------------
// protocol

#[derive(Debug, Clone, PartialEq)]
pub enum Msg {
    /// `{"type":"plan","steps":[{"id","title":{"he","en"}}]}`
    Plan(Vec<Step>),
    /// `{"type":"step","id","state":"running"|"done"|"failed"|"skipped","message"}`
    Step { id: String, state: String, message: String },
    /// `{"type":"log","text"}`
    Log(String),
    /// `{"type":"need","what":"claude-login"|"tailscale-login","url","code"}`; `reply: true`
    /// (extension) asks for a line typed by the user, sent to the script's stdin.
    Need(Need),
    /// `{"type":"done","url","setupUrl"}`
    Done { url: String, setup_url: String },
    /// Anything else the script printed.
    Raw(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
pub struct Need {
    pub what: String,
    pub url: String,
    pub code: String,
    pub reply: bool,
    /// QR code of `url` (SVG), filled in by the engine.
    pub qr: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Step {
    pub id: String,
    pub title: Value,
    /// waiting | running | done | failed | skipped
    pub state: String,
    pub message: String,
}

impl Step {
    pub fn new(id: &str, he: &str, en: &str) -> Self {
        Step { id: id.into(), title: json!({"he": he, "en": en}), state: "waiting".into(), message: String::new() }
    }
}

/// Removes terminal colour sequences (older installers print them).
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            for c in chars.by_ref() {
                if ('@'..='~').contains(&c) {
                    break;
                }
            }
        } else if c != '\r' {
            out.push(c);
        }
    }
    out
}

/// One line of the installer's output. Protocol lines are JSON after `MARK`; a line that
/// does not parse (or of an unknown type) is shown as plain output, never dropped.
pub fn parse_line(line: &str) -> Msg {
    let clean = strip_ansi(line);
    let Some(rest) = clean.trim_start().strip_prefix(MARK) else {
        return Msg::Raw(clean);
    };
    let Ok(v) = serde_json::from_str::<Value>(rest) else {
        return Msg::Raw(clean);
    };
    let s = |k: &str| v[k].as_str().unwrap_or("").to_string();
    match v["type"].as_str().unwrap_or("") {
        "plan" => Msg::Plan(
            v["steps"]
                .as_array()
                .map(|a| a.as_slice())
                .unwrap_or_default()
                .iter()
                .filter_map(|st| {
                    let id = st["id"].as_str()?.to_string();
                    let title = match &st["title"] {
                        Value::String(t) => json!({"he": t, "en": t}),
                        Value::Object(_) => st["title"].clone(),
                        _ => json!({"he": id, "en": id}),
                    };
                    Some(Step { id, title, state: "waiting".into(), message: String::new() })
                })
                .collect(),
        ),
        "step" if matches!(v["state"].as_str(), Some("running" | "done" | "failed" | "skipped")) && v["id"].is_string() => {
            Msg::Step { id: s("id"), state: s("state"), message: s("message") }
        }
        "log" => Msg::Log(s("text")),
        "need" => Msg::Need(Need { what: s("what"), url: s("url"), code: s("code"), reply: v["reply"].as_bool().unwrap_or(false), qr: String::new() }),
        "done" => Msg::Done { url: s("url"), setup_url: s("setupUrl") },
        _ => Msg::Raw(clean),
    }
}

/// Only an http(s) link may be opened / shown as a QR code.
pub fn is_web_url(url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|u| matches!(u.scheme(), "http" | "https") && u.host_str().is_some())
}

/// The first-run wizard of a server installed on this computer: plain http on loopback.
pub fn is_local_setup_url(url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|u| {
        u.scheme() == "http" && matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")) && u.username().is_empty()
    })
}

// ---------------------------------------------------------------------------------------
// state

/// Everything the page renders.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Run {
    /// idle | running | need | failed | done | terminal | restart
    pub phase: String,
    pub steps: Vec<Step>,
    /// The last lines of output (the page's details view).
    pub log: Vec<String>,
    pub need: Option<Need>,
    pub error: String,
    pub url: String,
    #[serde(rename = "setupUrl")]
    pub setup_url: String,
    /// phase "terminal": the command to run by hand.
    pub command: String,
    /// The installer does not report progress (older script): raw output only.
    pub legacy: bool,
    pub what: String,
    #[serde(skip)]
    full_log: Vec<String>,
    #[serde(skip)]
    saw_done: bool,
}

impl Run {
    pub fn log_line(&mut self, line: &str) {
        for l in line.split('\n') {
            if self.full_log.len() >= LOG_MAX {
                self.full_log.remove(0);
            }
            self.full_log.push(l.to_string());
            if self.log.len() >= LOG_TAIL {
                self.log.remove(0);
            }
            self.log.push(l.to_string());
        }
    }

    pub fn full_log(&self) -> String {
        self.full_log.join("\n")
    }

    pub fn set_step(&mut self, id: &str, state: &str, message: &str) {
        // a pending sign-in is over as soon as the script moves on
        if self.phase == "need" {
            self.phase = "running".into();
            self.need = None;
        }
        match self.steps.iter_mut().find(|s| s.id == id) {
            Some(st) => {
                st.state = state.into();
                if !message.is_empty() || state != "running" {
                    st.message = message.into();
                }
            }
            // a step that was not in the plan: show it anyway
            None => self.steps.push(Step { id: id.into(), title: json!({"he": id, "en": id}), state: state.into(), message: message.into() }),
        }
        if state == "failed" && self.error.is_empty() {
            self.error = message.into();
        }
    }

    pub fn apply(&mut self, msg: Msg) {
        match msg {
            Msg::Plan(steps) => {
                // keep the steps this app added itself (WSL, download …) in front
                for st in steps {
                    if !self.steps.iter().any(|s| s.id == st.id) {
                        self.steps.push(st);
                    }
                }
            }
            Msg::Step { id, state, message } => {
                if !message.is_empty() {
                    self.log_line(&format!("[{id}] {message}"));
                }
                self.set_step(&id, &state, &message);
            }
            Msg::Log(text) | Msg::Raw(text) => self.log_line(&text),
            Msg::Need(mut need) => {
                if !is_web_url(&need.url) {
                    need.url.clear();
                }
                need.qr = if need.url.is_empty() { String::new() } else { crate::qr::svg(&need.url) };
                self.phase = "need".into();
                self.need = Some(need);
            }
            Msg::Done { url, setup_url } => {
                self.saw_done = true;
                self.url = if is_web_url(&url) { url } else { String::new() };
                self.setup_url = if is_local_setup_url(&setup_url) { setup_url } else { String::new() };
            }
        }
    }

    /// The installer exited. Success needs exit code 0; with the protocol also a `done`.
    pub fn finish(&mut self, exit_code: Option<i32>) {
        self.need = None;
        let ok = exit_code == Some(0) && (self.legacy || self.saw_done || !self.steps.iter().any(|s| s.state == "failed"));
        if ok && !self.steps.iter().any(|s| s.state == "failed") {
            for st in &mut self.steps {
                if st.state == "running" {
                    st.state = "done".into();
                }
            }
            self.phase = "done".into();
            return;
        }
        if self.error.is_empty() {
            self.error = match exit_code {
                Some(c) => format!("the installer stopped with exit code {c}"),
                None => "the installer was stopped".into(),
            };
        }
        let mut marked = self.steps.iter().any(|s| s.state == "failed");
        for st in &mut self.steps {
            if st.state == "running" {
                st.state = if marked { "waiting".into() } else { "failed".into() };
                marked = true;
            }
        }
        self.phase = "failed".into();
    }

    pub fn fail(&mut self, step: &str, message: &str) {
        self.log_line(message);
        self.set_step(step, "failed", message);
        self.error = message.into();
        self.phase = "failed".into();
    }
}

struct Engine {
    run: Run,
    choices: Option<Choices>,
    stdin: Option<ChildStdin>,
    child_pid: Option<u32>,
    busy: bool,
}

static ENGINE: Mutex<Engine> = Mutex::new(Engine {
    run: Run {
        phase: String::new(),
        steps: Vec::new(),
        log: Vec::new(),
        need: None,
        error: String::new(),
        url: String::new(),
        setup_url: String::new(),
        command: String::new(),
        legacy: false,
        what: String::new(),
        full_log: Vec::new(),
        saw_done: false,
    },
    choices: None,
    stdin: None,
    child_pid: None,
    busy: false,
});
static DIRTY: AtomicBool = AtomicBool::new(false);

/// Changes the run and tells the UI thread (coalesced: one event per burst of changes).
pub(crate) fn update(shared: &Shared, f: impl FnOnce(&mut Run)) {
    f(&mut lock(&ENGINE).run);
    if !DIRTY.swap(true, Ordering::SeqCst) {
        shared.send(UserEvent::SetupChanged);
    }
}

/// The current state for the page (called on the UI thread for every `SetupChanged`).
pub fn snapshot() -> Value {
    DIRTY.store(false, Ordering::SeqCst);
    let e = lock(&ENGINE);
    let mut v = serde_json::to_value(&e.run).unwrap_or_default();
    if v["phase"] == "" {
        v["phase"] = "idle".into();
    }
    v
}

pub fn full_log() -> String {
    lock(&ENGINE).run.full_log()
}

pub fn phase() -> String {
    lock(&ENGINE).run.phase.clone()
}

/// (server URL, first-run wizard URL) of a finished run.
pub fn result() -> (String, String) {
    let e = lock(&ENGINE);
    (e.run.url.clone(), e.run.setup_url.clone())
}

/// Back to the chooser (nothing may be running).
pub fn reset() {
    let mut e = lock(&ENGINE);
    if !e.busy {
        e.run = Run::default();
    }
}

pub fn choices() -> Option<Choices> {
    lock(&ENGINE).choices.clone()
}

/// The link of the pending sign-in (the only thing `_setupOpen` may open besides the result).
pub fn pending_url() -> Option<String> {
    lock(&ENGINE).run.need.as_ref().map(|n| n.url.clone()).filter(|u| !u.is_empty())
}

/// A line typed by the user for the installer (sign-in code).
pub fn reply(text: &str) -> bool {
    let line = text.replace(['\n', '\r'], " ");
    let mut e = lock(&ENGINE);
    match e.stdin.as_mut() {
        Some(stdin) => writeln!(stdin, "{line}").and_then(|_| stdin.flush()).is_ok(),
        None => false,
    }
}

/// Stops a running installer (the window's Cancel).
pub fn cancel() {
    let pid = lock(&ENGINE).child_pid;
    if let Some(pid) = pid {
        crate::log!("setup: cancelling the installer (pid {pid})");
        #[cfg(unix)]
        {
            // the script runs in its own process group: stop everything it started
            let _ = Command::new("kill").arg("-TERM").arg(format!("-{pid}")).status();
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let _ = Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).creation_flags(0x0800_0000).status();
        }
    }
}

// ---------------------------------------------------------------------------------------
// running a child and relaying its output

/// Runs `cmd`, feeding every output line through the protocol parser. `stdin_data` is
/// written first (a script for `sh -s`); otherwise stdin stays open for `reply`.
pub(crate) fn run_child(shared: &Arc<Shared>, mut cmd: Command, stdin_data: Option<&[u8]>, protocol: bool) -> Result<Option<i32>, String> {
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child: Child = cmd.spawn().map_err(|e| format!("cannot start {:?}: {e}", cmd.get_program()))?;
    let mut stdin = child.stdin.take();
    if let (Some(data), Some(mut pipe)) = (stdin_data, stdin.take()) {
        let data = data.to_vec();
        std::thread::spawn(move || {
            let _ = pipe.write_all(&data); // dropping the pipe closes it: end of the script
        });
    }
    {
        let mut e = lock(&ENGINE);
        e.stdin = stdin;
        e.child_pid = Some(child.id());
    }
    let (tx, rx) = mpsc::channel::<String>();
    let mut readers = Vec::new();
    let streams: [Option<Box<dyn std::io::Read + Send>>; 2] = [
        child.stdout.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>),
        child.stderr.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>),
    ];
    for stream in streams.into_iter().flatten() {
        let tx = tx.clone();
        readers.push(std::thread::spawn(move || {
            let mut reader = BufReader::new(stream);
            let mut buf = Vec::new();
            // read_until + lossy: the output of wsl.exe is not always valid UTF-8
            while reader.read_until(b'\n', &mut buf).is_ok_and(|n| n > 0) {
                let line = crate::setup_win::decode_output(&buf);
                for l in line.lines() {
                    let _ = tx.send(l.to_string());
                }
                buf.clear();
            }
        }));
    }
    drop(tx);
    for line in rx {
        let msg = if protocol { parse_line(&line) } else { Msg::Raw(strip_ansi(&line)) };
        if let Msg::Step { id, state, .. } = &msg {
            crate::log!("setup: step {id} {state}");
        }
        update(shared, |run| run.apply(msg));
    }
    for r in readers {
        let _ = r.join();
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    {
        let mut e = lock(&ENGINE);
        e.stdin = None;
        e.child_pid = None;
    }
    Ok(status.code())
}

// ---------------------------------------------------------------------------------------
// pre-flight

/// Which "bots' computer" to suggest, and why (the page has the texts for the reason).
pub fn recommend_pc(kvm: bool, ram_gb: u64, disk_gb: u64) -> (&'static str, &'static str) {
    if ram_gb < 4 || disk_gb < 15 {
        ("none", if ram_gb < 4 { "low-ram" } else { "low-disk" })
    } else if !kvm {
        ("containers", "no-kvm")
    } else if ram_gb < 8 {
        ("containers", "low-ram")
    } else if disk_gb < 40 {
        ("containers", "low-disk")
    } else {
        ("vm", "kvm-ok")
    }
}

/// MemTotal of /proc/meminfo in GB (rounded).
pub fn parse_meminfo_gb(text: &str) -> Option<u64> {
    let kb: u64 = text.lines().find(|l| l.starts_with("MemTotal:"))?.split_whitespace().nth(1)?.parse().ok()?;
    Some((kb + 512 * 1024) / (1024 * 1024))
}

/// Free space in GB from `df -Pk <path>` (second line, 4th column = available KiB).
pub fn parse_df_gb(text: &str) -> Option<u64> {
    let kb: u64 = text.lines().nth(1)?.split_whitespace().nth(3)?.parse().ok()?;
    Some(kb / (1024 * 1024))
}

/// The closest existing ancestor of `path` (the folder may not exist yet).
pub fn existing_ancestor(path: &Path) -> PathBuf {
    let mut p = path;
    loop {
        if p.exists() {
            return p.to_path_buf();
        }
        match p.parent() {
            Some(parent) => p = parent,
            None => return PathBuf::from(if cfg!(windows) { "C:\\" } else { "/" }),
        }
    }
}

/// A graphical polkit agent is what shows the password prompt for pkexec.
pub fn has_polkit_agent(process_names: &[String]) -> bool {
    process_names.iter().any(|n| {
        let n = n.trim();
        n.contains("polkit") && n.contains("agent")
            || n.starts_with("polkit-gnome-au")
            || n.starts_with("polkit-kde-auth")
            || n.starts_with("polkit-mate-aut")
            || matches!(n, "lxpolkit" | "lxqt-policykit" | "lxqt-policykit-" | "gnome-shell" | "cosmic-osd" | "xfce-polkit" | "hyprpolkitagent" | "cinnamon" | "budgie-polkit-di" | "ukui-polkit")
    })
}

fn in_path(program: &str) -> Option<PathBuf> {
    std::env::var_os("PATH").and_then(|paths| std::env::split_paths(&paths).map(|d| d.join(program)).find(|p| p.is_file()))
}

/// The command prefix that gets administrator rights with a graphical prompt, if there is
/// one. `WITBOX_SETUP_ELEVATE` overrides it (tests; "none" = there is no way).
pub fn elevate_command() -> Option<String> {
    if let Ok(v) = std::env::var("WITBOX_SETUP_ELEVATE") {
        return (!v.is_empty() && v != "none").then_some(v);
    }
    #[cfg(target_os = "linux")]
    {
        let display = ["DISPLAY", "WAYLAND_DISPLAY"].iter().any(|k| std::env::var_os(k).is_some_and(|v| !v.is_empty()));
        let names: Vec<String> = std::fs::read_dir("/proc")
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| std::fs::read_to_string(e.path().join("comm")).ok())
            .collect();
        if display && has_polkit_agent(&names) {
            return in_path("pkexec").map(|p| p.to_string_lossy().into_owned());
        }
    }
    None
}

pub fn default_dirs() -> Value {
    #[cfg(windows)]
    {
        let app = dirs::data_local_dir().map(|d| d.join("Programs").join("WitBox")).unwrap_or_else(|| PathBuf::from("C:\\WitBox"));
        json!({"app": app, "server": app, "all": app})
    }
    #[cfg(not(windows))]
    {
        let app = dirs::home_dir().map(|h| h.join(".local/opt/witbox")).unwrap_or_else(|| PathBuf::from("/opt/witbox"));
        json!({"app": app, "server": "/opt/witbox", "all": "/opt/witbox"})
    }
}

/// What the window needs before it asks anything: platform, defaults, what this machine
/// can do. `dir` is the folder whose disk is measured.
pub fn preflight(dir: &str) -> Value {
    #[cfg(target_os = "linux")]
    {
        let kvm = std::fs::OpenOptions::new().read(true).write(true).open("/dev/kvm").is_ok();
        let kvm_present = Path::new("/dev/kvm").exists();
        let podman = in_path("podman").is_some();
        let ram = std::fs::read_to_string("/proc/meminfo").ok().and_then(|t| parse_meminfo_gb(&t)).unwrap_or(0);
        let where_ = existing_ancestor(Path::new(if dir.is_empty() { "/opt" } else { dir }));
        let disk = Command::new("df").arg("-Pk").arg(&where_).output().ok().and_then(|o| parse_df_gb(&String::from_utf8_lossy(&o.stdout))).unwrap_or(0);
        let (pc, reason) = recommend_pc(kvm, ram, disk);
        json!({
            "platform": "linux", "kvm": kvm, "kvmPresent": kvm_present, "podman": podman, "ramGb": ram, "diskGb": disk,
            "recommendPc": pc, "reason": reason, "canElevate": elevate_command().is_some(),
        })
    }
    #[cfg(windows)]
    {
        let _ = dir;
        // the bots' computer runs inside WSL, which may not exist yet: containers work
        // everywhere there; the page explains that a VM needs nested virtualization
        json!({"platform": "windows", "kvm": null, "podman": null, "ramGb": null, "diskGb": null,
               "recommendPc": "containers", "reason": "windows", "canElevate": true,
               "wsl": crate::setup_win::wsl_ready()})
    }
}

// ---------------------------------------------------------------------------------------
// the app itself (no installer script: copy this executable and add a launcher)

#[cfg(target_os = "linux")]
pub fn desktop_entry(exe: &Path) -> String {
    format!(
        "[Desktop Entry]\nType=Application\nName=WitBox\nComment=Your own team of AI bots\nExec=\"{}\"\nIcon=witbox\nTerminal=false\nCategories=Network;Utility;\nStartupWMClass=witbox\n",
        exe.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"")
    )
}

/// Copies the running app (and the built-in connection, when present) into `dir` and adds
/// a launcher for the current user. No administrator rights when `dir` is the user's own.
pub fn install_app_native(dir: &Path) -> Result<Vec<String>, String> {
    let mut notes = Vec::new();
    let exe = crate::updater::exe_path().ok_or("cannot locate the running executable")?;
    std::fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    let dest = dir.join(if cfg!(windows) { "WitBox.exe" } else { "witbox" });
    let same = dest.canonicalize().ok().zip(exe.canonicalize().ok()).is_some_and(|(a, b)| a == b);
    if same {
        notes.push(format!("{} is already in place", dest.display()));
    } else {
        std::fs::copy(&exe, &dest).map_err(|e| format!("cannot copy the app to {}: {e}", dest.display()))?;
        notes.push(format!("copied the app to {}", dest.display()));
    }
    match crate::sidecar::find_binary() {
        Some(net) => {
            let net_dest = dir.join(crate::sidecar::NET_NAME);
            if net.canonicalize().ok() != net_dest.canonicalize().ok() {
                std::fs::copy(&net, &net_dest).map_err(|e| format!("cannot copy the built-in connection: {e}"))?;
            }
            notes.push(format!("built-in connection: {}", net_dest.display()));
        }
        None => notes.push("the built-in connection is not next to this app; the app offers to download it when it is needed".into()),
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o755));
        if let Some(data) = dirs::data_dir() {
            let icons = data.join("icons/hicolor/64x64/apps");
            let apps = data.join("applications");
            let _ = std::fs::create_dir_all(&icons);
            let _ = std::fs::create_dir_all(&apps);
            let _ = std::fs::write(icons.join("witbox.png"), include_bytes!("../assets/icon-64.png"));
            std::fs::write(apps.join("witbox.desktop"), desktop_entry(&dest)).map_err(|e| format!("cannot write the launcher: {e}"))?;
            notes.push(format!("launcher: {}", apps.join("witbox.desktop").display()));
        }
    }
    #[cfg(windows)]
    notes.push(crate::setup_win::create_start_menu_shortcut(&dest)?);
    Ok(notes)
}

// ---------------------------------------------------------------------------------------
// the run

/// install.sh next to the app (release folder, source tree), or `WITBOX_INSTALL_SH` (tests).
pub fn locate_script() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("WITBOX_INSTALL_SH").filter(|p| !p.is_empty()) {
        return Some(PathBuf::from(p)).filter(|p| p.is_file());
    }
    let exe = crate::updater::exe_path()?;
    let dir = exe.parent()?;
    [dir.join("install.sh"), dir.join("server").join("install.sh"), dir.join("..").join("install.sh")]
        .into_iter()
        .find(|p| p.is_file())
}

/// Bridge command `_setupStart`: validate, decide how to run, start the engine thread.
pub fn start(shared: &Arc<Shared>, choices: Choices) -> Value {
    {
        let mut e = lock(&ENGINE);
        if e.busy {
            return json!({"error": "busy"});
        }
        e.busy = true;
        e.choices = Some(choices.clone());
        e.run = Run { phase: "running".into(), what: choices.what.clone(), ..Default::default() };
    }
    crate::log!("setup: starting ({}, {})", choices.what, choices.dir);
    let shared2 = shared.clone();
    let spawned = std::thread::Builder::new().name("setup".into()).spawn(move || {
        let res = drive(&shared2, &choices);
        update(&shared2, |run| {
            if let Err(e) = res {
                if run.phase != "failed" {
                    let step = run.steps.iter().find(|s| s.state == "running").map(|s| s.id.clone()).unwrap_or_else(|| "setup".into());
                    run.fail(&step, &e);
                }
            }
            crate::log!("setup: finished: {}", run.phase);
        });
        lock(&ENGINE).busy = false;
    });
    if spawned.is_err() {
        lock(&ENGINE).busy = false;
        return json!({"error": "cannot start the setup"});
    }
    update(shared, |_| {});
    json!({"ok": true})
}

#[cfg(target_os = "linux")]
fn drive(shared: &Arc<Shared>, c: &Choices) -> Result<(), String> {
    let script = locate_script();
    // the app alone, with no installer at hand: nothing needs a script or root
    if c.what == "app" && script.is_none() {
        update(shared, |run| {
            run.steps = vec![Step::new("app", "התקנת האפליקציה", "Installing the app")];
            run.set_step("app", "running", "");
        });
        let notes = install_app_native(Path::new(&c.dir))?;
        update(shared, |run| {
            for n in &notes {
                run.log_line(n);
            }
            run.set_step("app", "done", "");
            run.finish(Some(0));
        });
        return Ok(());
    }
    let legacy = script.as_ref().is_some_and(|p| !std::fs::read_to_string(p).is_ok_and(|t| script_supports_progress(&t)));
    let args = if legacy { c.legacy_args(&c.dir) } else { c.install_args(&c.dir) };
    let elevate = elevate_command();
    let needs_root = c.wants_server() || !crate::updater::dir_writable(&existing_ancestor(Path::new(&c.dir)));
    if needs_root && elevate.is_none() {
        // no way to show a password prompt from here: the user runs it in a terminal
        let command = terminal_command(script.as_deref(), &crate::sidecar::release_base(), &args);
        update(shared, |run| {
            run.command = command;
            run.phase = "terminal".into();
        });
        return Ok(());
    }
    let mut cmd;
    match &script {
        Some(path) => {
            cmd = Command::new("bash");
            cmd.arg(path).args(&args);
            if let Some(dir) = path.parent() {
                cmd.current_dir(dir);
            }
            if legacy {
                update(shared, |run| {
                    run.legacy = true;
                    run.steps = vec![Step::new("install", "התקנה (פלט המתקין מוצג למטה)", "Installing (the installer's output is shown below)")];
                    run.set_step("install", "running", "");
                });
            }
        }
        None => {
            let stage = app::data_dir().join("setup");
            std::fs::create_dir_all(&stage).map_err(|e| format!("cannot create {}: {e}", stage.display()))?;
            let boot = stage.join("bootstrap.sh");
            std::fs::write(&boot, BOOTSTRAP).map_err(|e| format!("cannot write {}: {e}", boot.display()))?;
            update(shared, |run| run.steps = vec![Step::new("fetch", "הורדת WitBox", "Downloading WitBox")]);
            cmd = Command::new("sh");
            cmd.arg(&boot).arg(&stage).arg(crate::sidecar::release_base()).arg("").arg("--").args(&args);
            // The release's checksum list is checked here, so the script needs no openssl for it (without one it
            // refuses). When this fails the script checks by itself and says why in its own words.
            match verified_sums(&crate::sidecar::release_base(), &stage) {
                Ok(()) => cmd.env("WITBOX_SUMS_VERIFIED", "1"),
                Err(e) => {
                    crate::log!("setup: {e}");
                    cmd.env_remove("WITBOX_SUMS_VERIFIED")
                }
            };
        }
    }
    match &elevate {
        Some(e) => cmd.env("WITBOX_ELEVATE", e),
        None => cmd.env_remove("WITBOX_ELEVATE"),
    };
    let code = run_child(shared, cmd, None, !legacy)?;
    update(shared, |run| run.finish(code));
    Ok(())
}

/// The publisher's key for Setup: `WITBOX_RELEASE_KEY` (a PEM file, another publisher: tests) or the built-in one,
/// as `setup_bootstrap.sh` takes it.
#[cfg(target_os = "linux")]
fn setup_release_key() -> Option<Vec<u8>> {
    match std::env::var_os("WITBOX_RELEASE_KEY").filter(|p| !p.is_empty() && Path::new(p).is_file()) {
        Some(pem) => {
            let pem = std::fs::read_to_string(pem).ok()?;
            crate::release_key::point(&pem.lines().filter(|l| !l.starts_with("-----")).collect::<String>())
        }
        None => crate::release_key::point(crate::release_key::RELEASE_KEY),
    }
}

/// Puts the release's `SHA256SUMS` into `stage` only when it carries the publisher's signature.
#[cfg(target_os = "linux")]
pub fn verified_sums(base: &str, stage: &Path) -> Result<(), String> {
    let key = setup_release_key().ok_or("the release key is unreadable")?;
    let base = base.trim_end_matches('/');
    let (sums, sig, dest) = (stage.join("SHA256SUMS.app"), stage.join("SHA256SUMS.sig.app"), stage.join("SHA256SUMS"));
    let _ = std::fs::remove_file(&dest);
    let parse = |u: String| url::Url::parse(&u).map_err(|e| format!("bad release address {u}: {e}"));
    let res = (|| {
        crate::updater::download_follow(&parse(format!("{base}/SHA256SUMS"))?, &sums, 1024 * 1024, &mut |_| {})?;
        crate::updater::download_follow(&parse(format!("{base}/SHA256SUMS.sig"))?, &sig, 4096, &mut |_| {})?;
        let list = std::fs::read(&sums).map_err(|e| e.to_string())?;
        if !crate::release_key::signed_with(&list, &std::fs::read_to_string(&sig).unwrap_or_default(), &key) {
            return Err("the release's SHA256SUMS is not signed with the WitBox release key".to_string());
        }
        std::fs::write(&dest, list).map_err(|e| e.to_string())
    })();
    let _ = std::fs::remove_file(&sums);
    let _ = std::fs::remove_file(&sig);
    res
}

#[cfg(windows)]
fn drive(shared: &Arc<Shared>, c: &Choices) -> Result<(), String> {
    crate::setup_win::drive(shared, c)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn choices(what: &str) -> Choices {
        Choices { what: what.into(), dir: "/opt/witbox".into(), lang: "he".into(), net: "builtin".into(), pc: "containers".into(), voice: true }
    }

    #[test]
    fn installer_arguments() {
        assert_eq!(
            choices("all").install_args("/opt/witbox"),
            ["--all", "--dir", "/opt/witbox", "--lang", "he", "--net", "builtin", "--pc", "containers", "--voice", "--yes", "--progress-json"]
        );
        let mut c = choices("server");
        c.voice = false;
        c.pc = "none".into();
        assert_eq!(c.install_args("/srv/w b")[..3], ["--server-only", "--dir", "/srv/w b"]);
        assert!(c.install_args("/x").contains(&"--no-voice".to_string()));
        assert_eq!(choices("app").install_args("/home/me/app"), ["--app-only", "--dir", "/home/me/app", "--lang", "he", "--yes", "--progress-json"]);
        assert_eq!(c.legacy_args("/x"), ["--dir", "/x", "--lang", "he", "--yes", "--no-voice", "--no-vm"]);
        assert!(script_supports_progress("case $1 in --progress-json) ;; esac"));
        assert!(!script_supports_progress("--dir) DIR=$2"));
    }

    #[test]
    fn choices_are_validated() {
        let ok = json!({"what": "all", "dir": if cfg!(windows) { "C:\\WitBox" } else { "/opt/witbox" }, "lang": "en", "net": "system", "pc": "vm", "voice": true});
        assert!(Choices::from_json(&ok).is_ok());
        for (k, v) in [("what", "everything"), ("lang", "fr"), ("net", "wifi"), ("pc", "cloud"), ("dir", "relative/path"), ("dir", "")] {
            let mut bad = ok.clone();
            bad[k] = v.into();
            assert!(Choices::from_json(&bad).is_err(), "{k}={v}");
        }
        // app only: the server choices are not needed
        let mut app = ok.clone();
        app["what"] = "app".into();
        app["net"] = "".into();
        app["pc"] = "".into();
        assert!(Choices::from_json(&app).is_ok());
    }

    #[test]
    fn terminal_command_is_quoted() {
        let args = choices("all").install_args("/opt/my box");
        let cmd = terminal_command(Some(Path::new("/tmp/it's/install.sh")), "https://x/v1", &args);
        assert_eq!(cmd, "bash '/tmp/it'\\''s/install.sh' '--all' '--dir' '/opt/my box' '--lang' 'he' '--net' 'builtin' '--pc' 'containers' '--voice' '--yes'");
        assert!(terminal_command(None, "https://x/v1", &args).starts_with("curl -fLO https://x/v1/install.sh && bash install.sh '--all'"));
    }

    #[test]
    fn protocol_lines() {
        let plan = parse_line(r#"@@WB {"type":"plan","steps":[{"id":"packages","title":{"he":"חבילות","en":"Packages"}},{"id":"files","title":"Files"},{"bad":1}]}"#);
        let Msg::Plan(steps) = plan else { panic!("not a plan") };
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0].title["he"], "חבילות");
        assert_eq!(steps[1].title["en"], "Files");
        assert_eq!(
            parse_line("\u{1b}[1;36m@@WB {\"type\":\"step\",\"id\":\"packages\",\"state\":\"running\",\"message\":\"apt\"}\r"),
            Msg::Step { id: "packages".into(), state: "running".into(), message: "apt".into() }
        );
        assert_eq!(parse_line(r#"@@WB {"type":"log","text":"hello"}"#), Msg::Log("hello".into()));
        assert_eq!(
            parse_line(r#"@@WB {"type":"done","url":"https://witbox.t.ts.net","setupUrl":"http://127.0.0.1:8090/setup?t=abc"}"#),
            Msg::Done { url: "https://witbox.t.ts.net".into(), setup_url: "http://127.0.0.1:8090/setup?t=abc".into() }
        );
        let Msg::Need(n) = parse_line(r#"@@WB {"type":"need","what":"claude-login","url":"https://claude.ai/x","code":"AB-12"}"#) else { panic!() };
        assert_eq!((n.what.as_str(), n.url.as_str(), n.code.as_str(), n.reply), ("claude-login", "https://claude.ai/x", "AB-12", false));
        // not protocol, broken JSON, unknown type, unknown state: shown as plain output
        assert_eq!(parse_line("\u{1b}[1;32m  ✓ done\u{1b}[0m"), Msg::Raw("  ✓ done".into()));
        assert!(matches!(parse_line("@@WB {not json"), Msg::Raw(_)));
        assert!(matches!(parse_line(r#"@@WB {"type":"future"}"#), Msg::Raw(_)));
        assert!(matches!(parse_line(r#"@@WB {"type":"step","id":"x","state":"exploded"}"#), Msg::Raw(_)));
    }

    fn feed(run: &mut Run, lines: &[&str]) {
        for l in lines {
            run.apply(parse_line(l));
        }
    }

    #[test]
    fn a_successful_run() {
        let mut run = Run { phase: "running".into(), ..Default::default() };
        run.steps.push(Step::new("fetch", "הורדה", "Download"));
        feed(&mut run, &[
            r#"@@WB {"type":"step","id":"fetch","state":"done"}"#,
            r#"@@WB {"type":"plan","steps":[{"id":"fetch","title":"x"},{"id":"packages","title":{"he":"א","en":"A"}},{"id":"login","title":{"he":"ב","en":"B"}}]}"#,
            r#"@@WB {"type":"step","id":"packages","state":"running","message":"apt"}"#,
            "Reading package lists...",
            r#"@@WB {"type":"step","id":"packages","state":"done"}"#,
            r#"@@WB {"type":"step","id":"login","state":"running"}"#,
            r#"@@WB {"type":"need","what":"claude-login","url":"https://claude.ai/login?x=1","code":"WXYZ"}"#,
        ]);
        assert_eq!(run.steps.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["fetch", "packages", "login"]);
        assert_eq!(run.steps[0].title["en"], "Download", "the app's own step keeps its title");
        assert_eq!(run.phase, "need");
        assert!(run.need.as_ref().unwrap().qr.starts_with("<svg"));
        feed(&mut run, &[
            r#"@@WB {"type":"step","id":"login","state":"done"}"#,
            r#"@@WB {"type":"done","url":"https://w.t.ts.net","setupUrl":"http://127.0.0.1:9/setup?t=1"}"#,
        ]);
        assert_eq!(run.phase, "running");
        assert!(run.need.is_none());
        run.finish(Some(0));
        assert_eq!(run.phase, "done");
        assert_eq!(run.setup_url, "http://127.0.0.1:9/setup?t=1");
        assert!(run.log.iter().any(|l| l == "Reading package lists..."));
        assert!(run.steps.iter().all(|s| s.state == "done"));
    }

    #[test]
    fn failures() {
        // a step reported as failed
        let mut run = Run { phase: "running".into(), ..Default::default() };
        feed(&mut run, &[
            r#"@@WB {"type":"plan","steps":[{"id":"a","title":"A"},{"id":"b","title":"B"}]}"#,
            r#"@@WB {"type":"step","id":"a","state":"done"}"#,
            r#"@@WB {"type":"step","id":"b","state":"failed","message":"no network"}"#,
        ]);
        run.finish(Some(1));
        assert_eq!((run.phase.as_str(), run.error.as_str(), run.steps[1].state.as_str()), ("failed", "no network", "failed"));
        // the script dies in the middle of a step
        let mut run = Run { phase: "running".into(), ..Default::default() };
        feed(&mut run, &[r#"@@WB {"type":"plan","steps":[{"id":"a","title":"A"},{"id":"b","title":"B"}]}"#, r#"@@WB {"type":"step","id":"a","state":"running"}"#]);
        run.finish(Some(2));
        assert_eq!((run.phase.as_str(), run.steps[0].state.as_str(), run.steps[1].state.as_str()), ("failed", "failed", "waiting"));
        assert!(run.error.contains("exit code 2"));
        // exit code 0 but a failed step is still a failure; killed = failure
        let mut run = Run { phase: "running".into(), ..Default::default() };
        feed(&mut run, &[r#"@@WB {"type":"step","id":"a","state":"failed","message":"x"}"#]);
        run.finish(Some(0));
        assert_eq!(run.phase, "failed");
        let mut run = Run { phase: "running".into(), ..Default::default() };
        run.finish(None);
        assert_eq!(run.phase, "failed");
        // an older script: no protocol at all, exit code decides
        let mut run = Run { phase: "running".into(), legacy: true, ..Default::default() };
        run.steps.push(Step::new("install", "ה", "I"));
        run.set_step("install", "running", "");
        feed(&mut run, &["==> 1/9  System packages", "  ✓ ok"]);
        run.finish(Some(0));
        assert_eq!((run.phase.as_str(), run.steps[0].state.as_str(), run.log.len()), ("done", "done", 2));
    }

    #[test]
    fn urls_from_the_script_are_checked() {
        let mut run = Run::default();
        run.apply(Msg::Done { url: "javascript:alert(1)".into(), setup_url: "https://evil.example/setup".into() });
        assert_eq!((run.url.as_str(), run.setup_url.as_str()), ("", ""));
        run.apply(Msg::Need(Need { what: "x".into(), url: "file:///etc/passwd".into(), ..Default::default() }));
        assert_eq!(run.need.as_ref().unwrap().url, "");
        assert!(is_local_setup_url("http://127.0.0.1:8090/setup?t=1") && is_local_setup_url("http://localhost:1/"));
        assert!(!is_local_setup_url("http://127.0.0.1.evil.example/") && !is_local_setup_url("http://u@127.0.0.1/"));
    }

    #[test]
    fn log_is_bounded() {
        let mut run = Run::default();
        for i in 0..LOG_MAX + 50 {
            run.log_line(&format!("line {i}"));
        }
        assert_eq!(run.log.len(), LOG_TAIL);
        assert_eq!(run.full_log().lines().count(), LOG_MAX);
        assert_eq!(run.log.last().unwrap(), &format!("line {}", LOG_MAX + 49));
    }

    #[test]
    fn preflight_logic() {
        assert_eq!(recommend_pc(true, 16, 200), ("vm", "kvm-ok"));
        assert_eq!(recommend_pc(false, 16, 200), ("containers", "no-kvm"));
        assert_eq!(recommend_pc(true, 6, 200), ("containers", "low-ram"));
        assert_eq!(recommend_pc(true, 16, 20), ("containers", "low-disk"));
        assert_eq!(recommend_pc(true, 2, 200), ("none", "low-ram"));
        assert_eq!(recommend_pc(false, 8, 5), ("none", "low-disk"));
        assert_eq!(parse_meminfo_gb("MemTotal:       16303452 kB\nMemFree: 1 kB\n"), Some(16));
        assert_eq!(parse_meminfo_gb("nothing"), None);
        assert_eq!(parse_df_gb("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 490000000 100000000 367001600 22% /\n"), Some(350));
        assert_eq!(parse_df_gb("garbage"), None);
        let names = |v: &[&str]| v.iter().map(|s| format!("{s}\n")).collect::<Vec<_>>();
        assert!(has_polkit_agent(&names(&["bash", "polkit-gnome-au"])));
        assert!(has_polkit_agent(&names(&["gnome-shell"])));
        assert!(has_polkit_agent(&names(&["lxqt-policykit-"])));
        assert!(!has_polkit_agent(&names(&["bash", "polkitd", "sshd"])));
        assert_eq!(strip_ansi("\u{1b}[1;31m  ✗ no\u{1b}[0m\r"), "  ✗ no");
        assert_eq!(sh_quote("a'b c"), "'a'\\''b c'");
    }

    #[test]
    fn ancestor_of_a_new_folder() {
        let tmp = std::env::temp_dir();
        assert_eq!(existing_ancestor(&tmp.join("witbox-nope-1/a/b")), tmp);
    }
}
