//! The built-in connection: `witbox-net client` (Tailscale's tsnet in a separate process)
//! joins the owner's tailnet as its own node and serves a token-gated reverse proxy on
//! 127.0.0.1 that forwards to the WitBox server. Used when this computer has no Tailscale
//! of its own. See net/README.md ("Client mode").
//!
//! The sidecar's stdin is a pipe whose other end only this process holds: when the app
//! exits for any reason (quit, crash, kill, self-update re-exec) the pipe closes and the
//! sidecar stops by itself, so no orphan is left behind.

use std::{
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{Arc, Mutex},
    time::Duration,
};

use serde::Deserialize;

use crate::app::{self, lock, Shared, UserEvent};

/// File name of this platform's sidecar in a release / under `<server>/downloads/`.
pub const NET_NAME: &str = if cfg!(windows) {
    "witbox-net-windows-x64.exe"
} else {
    "witbox-net-linux-x86_64"
};
const SHORT_NAME: &str = if cfg!(windows) { "witbox-net.exe" } else { "witbox-net" };
/// Header that carries the access token of the loopback proxy (native requests).
pub const TOKEN_HEADER: &str = "X-WitBox-Net-Token";

/// What the sidecar writes to its status file (unknown fields are ignored), plus
/// `state == "exited"` when the process is gone.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Status {
    pub state: String,
    pub auth_url: String,
    pub addr: String,
    pub reachable: bool,
    pub target_error: String,
    pub backend_state: String,
    pub error: String,
    /// Not from the file: the access token of this run.
    #[serde(skip)]
    pub token: String,
}

struct Running {
    child: Child,
    /// Held open for the lifetime of the sidecar (see the module docs).
    _stdin: Option<ChildStdin>,
    target: String,
    status: Status,
    /// Bumped on every start; an older watcher thread stops when it changes.
    gen: u64,
}

static RUNNING: Mutex<Option<Running>> = Mutex::new(None);
static GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Where a downloaded sidecar lives (a portable app without one next to it).
pub fn download_dir() -> PathBuf {
    app::data_dir().join("bin")
}

fn candidates(exe_dir: Option<&Path>, data_bin: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(dir) = exe_dir {
        out.push(dir.join(NET_NAME));
        out.push(dir.join(SHORT_NAME));
    }
    out.push(data_bin.join(NET_NAME));
    out
}

/// The sidecar binary: next to the app (installer, release folder), else the downloaded copy.
/// `WITBOX_NET_BIN` overrides it (tests).
pub fn find_binary() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("WITBOX_NET_BIN").filter(|p| !p.is_empty()) {
        return Some(PathBuf::from(p)).filter(|p| p.is_file());
    }
    let exe = crate::updater::exe_path();
    candidates(exe.as_deref().and_then(Path::parent), &download_dir())
        .into_iter()
        .find(|p| p.is_file())
}

/// Tailnet node name for this app: "witbox-app-<computer name>", DNS-label safe.
pub fn node_name(device: &str) -> String {
    let mut label: String = device
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' })
        .collect();
    while label.contains("--") {
        label = label.replace("--", "-");
    }
    let label = label.trim_matches('-');
    let mut name = if label.is_empty() { "witbox-app".to_string() } else { format!("witbox-app-{label}") };
    name.truncate(63);
    name.trim_end_matches('-').to_string()
}

/// scheme://host[:port] of the configured server (the sidecar takes no path).
pub fn target_of(server_url: &str) -> Option<String> {
    let u = url::Url::parse(server_url).ok()?;
    let host = u.host_str()?;
    if !matches!(u.scheme(), "http" | "https") {
        return None;
    }
    Some(match u.port() {
        Some(p) => format!("{}://{host}:{p}", u.scheme()),
        None => format!("{}://{host}", u.scheme()),
    })
}

/// `http://<addr>/__wb/enter?t=<token>&next=<path>`: stores the token as a cookie in the
/// web view and redirects to `path`.
pub fn enter_url(addr: &str, token: &str, base_path: &str, path: &str) -> String {
    let next = format!("{base_path}{path}");
    let q = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("t", token)
        .append_pair("next", if next.is_empty() { "/" } else { &next })
        .finish();
    format!("http://{addr}/__wb/enter?{q}")
}

fn state_dir() -> PathBuf {
    app::data_dir().join("net")
}

fn new_token() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

/// Latest status of the running sidecar.
pub fn status() -> Option<Status> {
    lock(&RUNNING).as_ref().map(|r| r.status.clone())
}

/// Starts the sidecar for the configured server unless it is already running for it.
/// State changes arrive as `UserEvent::Net`.
pub fn ensure(shared: &Arc<Shared>) -> Result<(), String> {
    let target = target_of(&shared.server_url()).ok_or("no server configured")?;
    let mut running = lock(&RUNNING);
    if let Some(r) = running.as_mut() {
        if r.target == target && matches!(r.child.try_wait(), Ok(None)) {
            let st = r.status.clone();
            drop(running);
            shared.send(UserEvent::Net(st)); // let the caller act on the current state
            return Ok(());
        }
        let _ = r.child.kill();
        let _ = r.child.wait();
        *running = None;
    }
    let bin = find_binary().ok_or("the built-in connection is not installed")?;
    let dir = state_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    let status_file = dir.join("status.json");
    let _ = std::fs::remove_file(&status_file);
    let log_path = app::data_dir().join("witbox-net.log");
    let too_big = std::fs::metadata(&log_path).map(|m| m.len() > 512 * 1024).unwrap_or(false);
    let log = std::fs::OpenOptions::new().create(true).write(true).append(!too_big).truncate(too_big).open(&log_path);
    let token = new_token();

    let mut cmd = Command::new(&bin);
    cmd.arg("client")
        .arg("--dir").arg(&dir)
        .arg("--target").arg(&target)
        .arg("--status-file").arg(&status_file)
        .arg("--hostname").arg(node_name(&app::device_name()))
        .arg("--parent-stdin")
        // the token travels in the environment: never argv (visible to other users), never a log
        .env("WITBOX_NET_TOKEN", &token)
        .stdin(Stdio::piped());
    match log.and_then(|f| f.try_clone().map(|g| (f, g))) {
        Ok((out, err)) => {
            cmd.stdout(out).stderr(err);
        }
        Err(_) => {
            cmd.stdout(Stdio::null()).stderr(Stdio::null());
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: a console program, no console
    }
    let mut child = cmd.spawn().map_err(|e| format!("cannot start {}: {e}", bin.display()))?;
    crate::log!("net: started the built-in connection ({}, pid {}) for {target}", bin.display(), child.id());
    let stdin = child.stdin.take();
    let gen = GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let status = Status { state: "starting".into(), token: token.clone(), ..Default::default() };
    *running = Some(Running { child, _stdin: stdin, target, status, gen });
    drop(running);

    let shared = shared.clone();
    std::thread::Builder::new()
        .name("net-status".into())
        .spawn(move || watch(shared, status_file, token, gen))
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn watch(shared: Arc<Shared>, status_file: PathBuf, token: String, gen: u64) {
    loop {
        std::thread::sleep(Duration::from_millis(300));
        let mut running = lock(&RUNNING);
        let Some(r) = running.as_mut().filter(|r| r.gen == gen) else { return };
        let exited = !matches!(r.child.try_wait(), Ok(None));
        let mut st: Status = std::fs::read_to_string(&status_file)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_else(|| r.status.clone());
        st.token = token.clone();
        if exited {
            if st.error.is_empty() {
                st.error = "the built-in connection stopped unexpectedly (see witbox-net.log)".into();
            }
            st.state = "exited".into();
        }
        let changed = st != r.status;
        r.status = st.clone();
        if exited {
            *running = None;
        }
        drop(running);
        if changed {
            crate::log!(
                "net: {} (reachable: {}, login link: {}{})",
                st.state,
                st.reachable,
                !st.auth_url.is_empty(),
                if st.error.is_empty() { String::new() } else { format!(", error: {}", st.error) }
            );
            shared.send(UserEvent::Net(st));
        }
        if exited {
            return;
        }
    }
}

/// Stops the sidecar (app exit, switch back to this computer's Tailscale).
pub fn stop() {
    if let Some(mut r) = lock(&RUNNING).take() {
        drop(r._stdin.take()); // EOF: it shuts down cleanly and marks its status "stopped"
        for _ in 0..30 {
            if !matches!(r.child.try_wait(), Ok(None)) {
                crate::log!("net: the built-in connection stopped");
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = r.child.kill();
        let _ = r.child.wait();
        crate::log!("net: the built-in connection was killed");
    }
}

/// Is the sidecar running (any state)?
pub fn is_running() -> bool {
    lock(&RUNNING).is_some()
}

// ---------------------------------------------------------------------------------------
// download for a portable app (no sidecar next to it)

/// `<release base>/v<version>` on GitHub; `WITBOX_RELEASE_BASE` overrides it (tests, mirrors).
pub fn release_base() -> String {
    std::env::var("WITBOX_RELEASE_BASE")
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| format!("https://github.com/avitwil/WitBox/releases/download/v{}", app::VERSION))
}

/// The SHA-256 of `name` in a `sha256sum` listing ("<hex>  <name>" / "<hex> *<name>").
pub fn sum_for(listing: &str, name: &str) -> Option<[u8; 32]> {
    listing.lines().find_map(|line| {
        let (hex, file) = line.trim().split_once(char::is_whitespace)?;
        let file = file.trim().trim_start_matches('*');
        let file = file.rsplit('/').next().unwrap_or(file);
        (file == name).then(|| crate::updater::parse_sha256(hex)).flatten()
    })
}

/// Fetches the sidecar of this app version from the release, checks it against the
/// release's signed SHA256SUMS and installs it into `dest_dir`. Returns the installed path.
pub fn download_into(base: &str, dest_dir: &Path, progress: &mut dyn FnMut(u8)) -> Result<PathBuf, String> {
    let key = crate::release_key::point(crate::release_key::RELEASE_KEY).ok_or("the release key is unreadable")?;
    download_into_signed(base, dest_dir, &key, progress)
}

/// `download_into`, for a release signed with `key` (the publisher's; a test's own).
pub fn download_into_signed(base: &str, dest_dir: &Path, key: &[u8], progress: &mut dyn FnMut(u8)) -> Result<PathBuf, String> {
    use crate::updater;
    std::fs::create_dir_all(dest_dir).map_err(|e| format!("cannot create {}: {e}", dest_dir.display()))?;
    let base = base.trim_end_matches('/');
    let parse = |u: String| url::Url::parse(&u).map_err(|e| format!("bad release address {u}: {e}"));
    let sums_tmp = dest_dir.join("SHA256SUMS.download");
    let sig_tmp = dest_dir.join("SHA256SUMS.sig.download");
    let tmp = dest_dir.join(format!("{NET_NAME}.download"));
    let res = (|| {
        updater::download_follow(&parse(format!("{base}/SHA256SUMS"))?, &sums_tmp, 1024 * 1024, &mut |_| {})?;
        // the list has to be the publisher's: everything taken from the release is checked against it
        updater::download_follow(&parse(format!("{base}/SHA256SUMS.sig"))?, &sig_tmp, 4096, &mut |_| {})
            .map_err(|e| format!("this release is not signed (SHA256SUMS.sig: {e})"))?;
        let list = std::fs::read(&sums_tmp).map_err(|e| format!("cannot read the checksum list: {e}"))?;
        let sig = std::fs::read_to_string(&sig_tmp).unwrap_or_default();
        if !crate::release_key::signed_with(&list, &sig, key) {
            return Err("the release's SHA256SUMS is not signed with the WitBox release key".into());
        }
        let listing = String::from_utf8(list).map_err(|e| format!("cannot read the checksum list: {e}"))?;
        let want = sum_for(&listing, NET_NAME).ok_or_else(|| format!("the release's SHA256SUMS does not list {NET_NAME}"))?;
        let (size, hash) = updater::download_follow(&parse(format!("{base}/{NET_NAME}"))?, &tmp, 200 * 1024 * 1024, progress)?;
        updater::verify(size, &hash, None, &want)?;
        updater::make_executable(&tmp)?;
        let dest = dest_dir.join(NET_NAME);
        std::fs::rename(&tmp, &dest).map_err(|e| format!("cannot install {}: {e}", dest.display()))?;
        Ok(dest)
    })();
    let _ = std::fs::remove_file(&sums_tmp);
    let _ = std::fs::remove_file(&sig_tmp);
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    res
}

/// Bridge command of the built-in pages: download in the background, report through
/// `UserEvent::NetDownload`.
pub fn start_download(shared: &Arc<Shared>) {
    static BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if BUSY.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let shared = shared.clone();
    std::thread::spawn(move || {
        let base = release_base();
        crate::log!("net: downloading {NET_NAME} from {base}");
        let res = download_into(&base, &download_dir(), &mut |pct| shared.send(UserEvent::NetDownload(Ok(pct))));
        match res {
            Ok(path) => {
                crate::log!("net: installed {}", path.display());
                shared.send(UserEvent::NetDownload(Ok(101)));
            }
            Err(e) => {
                crate::log!("net: download failed: {e}");
                shared.send(UserEvent::NetDownload(Err(e)));
            }
        }
        BUSY.store(false, std::sync::atomic::Ordering::SeqCst);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_targets_and_urls() {
        assert_eq!(node_name("Avi's PC_2"), "witbox-app-avi-s-pc-2");
        assert_eq!(node_name("---"), "witbox-app");
        assert!(node_name(&"x".repeat(100)).len() <= 63);
        assert_eq!(target_of("https://witbox.tail1.ts.net").as_deref(), Some("https://witbox.tail1.ts.net"));
        assert_eq!(target_of("https://h.example:8443/wb").as_deref(), Some("https://h.example:8443"));
        assert_eq!(target_of("ftp://x"), None);
        assert_eq!(
            enter_url("127.0.0.1:4000", "abc", "", "/#/bot/1"),
            "http://127.0.0.1:4000/__wb/enter?t=abc&next=%2F%23%2Fbot%2F1"
        );
        assert_eq!(enter_url("127.0.0.1:4000", "abc", "/wb", ""), "http://127.0.0.1:4000/__wb/enter?t=abc&next=%2Fwb");
        assert_ne!(new_token(), new_token());
        assert_eq!(new_token().len(), 64);
    }

    #[test]
    fn binary_lookup_order() {
        let c = candidates(Some(Path::new("/opt/witbox")), Path::new("/data/bin"));
        assert_eq!(c[0], Path::new("/opt/witbox").join(NET_NAME));
        assert_eq!(c[1], Path::new("/opt/witbox").join(SHORT_NAME));
        assert_eq!(c[2], Path::new("/data/bin").join(NET_NAME));
    }

    #[test]
    fn status_file_parsing() {
        let st: Status = serde_json::from_str(
            r#"{"mode":"client","state":"needs-login","authUrl":"https://login.tailscale.com/a/1","addr":"127.0.0.1:5",
                "reachable":false,"tailnetIPs":[],"future":1}"#,
        )
        .unwrap();
        assert_eq!((st.state.as_str(), st.auth_url.as_str(), st.addr.as_str()), ("needs-login", "https://login.tailscale.com/a/1", "127.0.0.1:5"));
        assert!(st.token.is_empty());
    }

    #[test]
    fn checksum_listing() {
        let hex = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
        let listing = format!("{}  other\n{hex}  {NET_NAME}\n{hex} *dist/x\n", "0".repeat(64));
        assert_eq!(sum_for(&listing, NET_NAME), crate::updater::parse_sha256(hex));
        assert_eq!(sum_for(&listing, "x"), crate::updater::parse_sha256(hex));
        assert_eq!(sum_for(&listing, "missing"), None);
        assert_eq!(sum_for("garbage", NET_NAME), None);
    }
}
