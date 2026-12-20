//! In-place self-update (bridge command `updateApp`).
//!
//! The server page hands over `{url, sha256, version, size}`. The new executable is
//! downloaded next to the running one (same directory ⇒ the final rename is atomic),
//! checked (listed with its SHA-256 in a release's signed SHA256SUMS, see `signed_listing`;
//! size, SHA-256, executable format of this OS), swapped in and started:
//!
//! - Linux: the new file is renamed over the running executable and the process re-execs
//!   itself with the same arguments.
//! - Windows: a running exe cannot be overwritten but can be renamed, so it is moved to
//!   `<name>.old`, the new file takes its place and is started with `--wait-pid <pid>`;
//!   the new process waits for this one to exit (single-instance mutex, file lock) and
//!   deletes the `.old` file.
//!
//! A backup of the previous executable (`<name>.old`) exists until the new one has
//! started, so a failed swap / start is rolled back.

use std::{
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use serde_json::{json, Value};

use crate::app::{Shared, UserEvent, PLATFORM, VERSION};

/// File name of this platform's binary under `<server>/downloads/`.
pub const DOWNLOAD_NAME: &str = if cfg!(windows) {
    "WitBox-windows-x64.exe"
} else {
    "witbox-linux-x86_64"
};
/// Upper bound for a download (the binaries are ~10 MB).
const MAX_SIZE: u64 = 200 * 1024 * 1024;
const IO_TIMEOUT: Duration = Duration::from_secs(30);

static BUSY: AtomicBool = AtomicBool::new(false);

/// The executable was replaced on disk; the main thread restarts into it.
#[derive(Debug)]
pub struct Swapped {
    pub exe: PathBuf,
    /// The previous executable, kept until the new one runs.
    pub backup: Option<PathBuf>,
    pub version: String,
}

// ---------------------------------------------------------------------------------------
// pure checks

/// The update may only come from the configured server, and only from the place where
/// the server publishes this platform's binary: `<server>/downloads/<DOWNLOAD_NAME>`
/// (a query string is allowed). The bridge cannot tell the server page from content
/// framed inside it, so "any file on the server origin" would not be enough.
pub fn check_url(url: &str, server_url: &str, file_name: &str) -> Result<url::Url, String> {
    let u = url::Url::parse(url).map_err(|_| "invalid url".to_string())?;
    let server = url::Url::parse(server_url).map_err(|_| "no server configured".to_string())?;
    if !matches!(u.scheme(), "http" | "https") || u.host_str().is_none() {
        return Err("invalid url".into());
    }
    if u.origin() != server.origin() || !u.username().is_empty() || u.password().is_some() {
        return Err("url is not on the configured server".into());
    }
    let expected = format!("{}/downloads/{file_name}", server.path().trim_end_matches('/'));
    if u.path() != expected {
        return Err(format!("url must be {expected} on the configured server"));
    }
    Ok(u)
}

/// 64 hex digits → 32 bytes.
pub fn parse_sha256(hex: &str) -> Option<[u8; 32]> {
    let hex = hex.trim().as_bytes();
    if hex.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, pair) in hex.chunks(2).enumerate() {
        let hi = (pair[0] as char).to_digit(16)?;
        let lo = (pair[1] as char).to_digit(16)?;
        out[i] = (hi * 16 + lo) as u8;
    }
    Some(out)
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Size and SHA-256 of what was downloaded against what the server announced.
pub fn verify(got_size: u64, got_hash: &[u8], want_size: Option<u64>, want_hash: &[u8; 32]) -> Result<(), String> {
    if let Some(want) = want_size {
        if got_size != want {
            return Err(format!("size mismatch: got {got_size} bytes, expected {want}"));
        }
    }
    if got_hash != want_hash {
        return Err(format!(
            "SHA-256 mismatch: got {}, expected {}",
            to_hex(got_hash),
            to_hex(want_hash)
        ));
    }
    Ok(())
}

/// 64-bit ELF (Linux binary).
pub fn is_elf64(head: &[u8]) -> bool {
    head.len() >= 20 && head[..4] == *b"\x7fELF" && head[4] == 2
}

/// "MZ" stub whose e_lfanew points at a "PE\0\0" signature (Windows exe).
pub fn is_pe(head: &[u8]) -> bool {
    if head.len() < 0x40 || head[..2] != *b"MZ" {
        return false;
    }
    let off = u32::from_le_bytes([head[0x3c], head[0x3d], head[0x3e], head[0x3f]]) as usize;
    head.get(off..off + 4) == Some(b"PE\0\0".as_slice())
}

/// The file starts like an executable of the OS this build runs on.
pub fn is_native_executable(head: &[u8]) -> bool {
    if cfg!(windows) {
        is_pe(head)
    } else {
        is_elf64(head)
    }
}

// ---------------------------------------------------------------------------------------
// paths

/// The running executable (symlinks resolved on Linux).
pub fn exe_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    // Windows: keep the plain path (canonicalize would turn it into a \\?\ path)
    #[cfg(not(windows))]
    let exe = exe.canonicalize().unwrap_or(exe);
    (exe.is_file() && exe.parent().is_some()).then_some(exe)
}

fn sibling(exe: &Path, suffix: &str) -> PathBuf {
    let mut name = exe.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    exe.with_file_name(name)
}

fn backup_path(exe: &Path) -> PathBuf {
    sibling(exe, ".old")
}

fn download_path(exe: &Path) -> PathBuf {
    sibling(exe, ".download")
}

/// Can this user create files in `dir`? (false e.g. for /usr/bin when not root)
pub fn dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".witbox-write-test-{}", std::process::id()));
    let ok = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .is_ok();
    if ok {
        let _ = std::fs::remove_file(&probe);
    }
    ok
}

/// `getDeviceInfo.canSelfUpdate`: the directory of the running executable is writable.
pub fn can_self_update() -> bool {
    exe_path()
        .and_then(|exe| exe.parent().map(dir_writable))
        .unwrap_or(false)
}

// ---------------------------------------------------------------------------------------
// swap / rollback (plain file operations, exercised by the tests on temp directories)

/// Linux: keep a backup (hard link, else copy; best effort) and rename `new` over `exe`.
/// On error `exe` is untouched.
pub fn swap_over(exe: &Path, new: &Path, backup: &Path) -> Result<Option<PathBuf>, String> {
    let _ = std::fs::remove_file(backup);
    let have_backup = std::fs::hard_link(exe, backup).is_ok() || std::fs::copy(exe, backup).is_ok();
    if let Err(e) = std::fs::rename(new, exe) {
        if have_backup {
            let _ = std::fs::remove_file(backup);
        }
        return Err(format!("cannot replace {}: {e}", exe.display()));
    }
    Ok(have_backup.then(|| backup.to_path_buf()))
}

/// Windows: move the (running) `exe` aside to `backup`, then move `new` into its place.
/// If the second step fails the first one is undone, so `exe` stays usable.
pub fn swap_aside(exe: &Path, new: &Path, backup: &Path) -> Result<Option<PathBuf>, String> {
    if backup.exists() {
        std::fs::remove_file(backup)
            .map_err(|e| format!("cannot remove the previous {}: {e}", backup.display()))?;
    }
    std::fs::rename(exe, backup).map_err(|e| format!("cannot move {} aside: {e}", exe.display()))?;
    if let Err(e) = std::fs::rename(new, exe) {
        return match std::fs::rename(backup, exe) {
            Ok(()) => Err(format!("cannot put the new file in place: {e}")),
            Err(e2) => Err(format!(
                "cannot put the new file in place: {e}; restoring the old one failed too: {e2} (it is at {})",
                backup.display()
            )),
        };
    }
    Ok(Some(backup.to_path_buf()))
}

/// Put the previous executable back (the new one could not be started).
pub fn rollback(exe: &Path, backup: &Path) -> Result<(), String> {
    if std::fs::rename(backup, exe).is_ok() {
        return Ok(());
    }
    // Windows does not rename over an existing file in every case: remove, then rename
    let _ = std::fs::remove_file(exe);
    std::fs::rename(backup, exe).map_err(|e| format!("cannot restore {}: {e}", exe.display()))
}

// ---------------------------------------------------------------------------------------
// download (blocking HTTP/1.1 GET over std TCP + rustls; no redirects)

enum Stream {
    Plain(std::net::TcpStream),
    Tls(Box<rustls::StreamOwned<rustls::ClientConnection, std::net::TcpStream>>),
}

impl Read for Stream {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match self {
            Stream::Plain(s) => s.read(buf),
            Stream::Tls(s) => s.read(buf),
        }
    }
}

impl Write for Stream {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match self {
            Stream::Plain(s) => s.write(buf),
            Stream::Tls(s) => s.write(buf),
        }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            Stream::Plain(s) => s.flush(),
            Stream::Tls(s) => s.flush(),
        }
    }
}

fn open_stream(url: &url::Url) -> Result<Stream, String> {
    wrap_stream(url, crate::net::tcp_connect(url, Duration::from_secs(10))?)
}

/// TLS (certificate checked against the URL's host name) for https, plain TCP otherwise.
fn wrap_stream(url: &url::Url, tcp: std::net::TcpStream) -> Result<Stream, String> {
    let _ = tcp.set_read_timeout(Some(IO_TIMEOUT));
    let _ = tcp.set_write_timeout(Some(IO_TIMEOUT));
    if url.scheme() != "https" {
        return Ok(Stream::Plain(tcp));
    }
    let host = url.host_str().unwrap_or_default();
    let host = host.trim_start_matches('[').trim_end_matches(']').to_string();
    let name = rustls::pki_types::ServerName::try_from(host).map_err(|e| format!("bad host name: {e}"))?;
    let conn = rustls::ClientConnection::new(crate::net::tls_config(), name)
        .map_err(|e| format!("TLS setup failed: {e}"))?;
    Ok(Stream::Tls(Box::new(rustls::StreamOwned::new(conn, tcp))))
}

fn read_line(r: &mut impl BufRead) -> Result<String, String> {
    let mut line = Vec::new();
    r.take(8192)
        .read_until(b'\n', &mut line)
        .map_err(|e| format!("download failed: {e}"))?;
    if line.last() != Some(&b'\n') {
        return Err("download failed: bad response from the server".into());
    }
    Ok(String::from_utf8_lossy(&line).trim_end().to_string())
}

/// Streams `url` into `dest`, hashing on the way. Returns (bytes written, SHA-256).
/// `progress` gets a percentage (0–100) whenever the total size is known. `headers` are
/// extra request header lines, each ending in CRLF (the built-in connection's token).
/// Redirects are not followed.
pub fn download(
    url: &url::Url,
    dest: &Path,
    expect_size: Option<u64>,
    headers: &str,
    progress: &mut dyn FnMut(u8),
) -> Result<(u64, Vec<u8>), String> {
    download_via(open_stream(url)?, url, dest, expect_size, headers, progress)
}

fn download_via(
    stream: Stream,
    url: &url::Url,
    dest: &Path,
    expect_size: Option<u64>,
    headers: &str,
    progress: &mut dyn FnMut(u8),
) -> Result<(u64, Vec<u8>), String> {
    match fetch(stream, url, dest, expect_size, MAX_SIZE, headers, progress)? {
        Fetched::Done(size, hash) => Ok((size, hash)),
        Fetched::Redirect(status, _) => Err(format!("the server answered {status:?}")),
    }
}

/// For release assets on GitHub (which redirect to a storage host): follows up to five
/// redirects, https only unless the first URL is plain http (tests). What arrives is not
/// trusted by where it came from; the caller checks it against a SHA-256.
pub fn download_follow(
    url: &url::Url,
    dest: &Path,
    max_size: u64,
    progress: &mut dyn FnMut(u8),
) -> Result<(u64, Vec<u8>), String> {
    let allow_http = url.scheme() == "http";
    let mut url = url.clone();
    for _ in 0..6 {
        match fetch(open_stream(&url)?, &url, dest, None, max_size, "", progress)? {
            Fetched::Done(size, hash) => return Ok((size, hash)),
            Fetched::Redirect(_, location) => {
                let next = url.join(&location).map_err(|_| "download failed: bad redirect".to_string())?;
                if next.scheme() != "https" && !(allow_http && next.scheme() == "http") {
                    return Err(format!("download failed: redirect to {}:// refused", next.scheme()));
                }
                url = next;
            }
        }
    }
    Err("download failed: too many redirects".into())
}

enum Fetched {
    Done(u64, Vec<u8>),
    /// (status line, Location)
    Redirect(String, String),
}

fn fetch(
    mut stream: Stream,
    url: &url::Url,
    dest: &Path,
    expect_size: Option<u64>,
    max_size: u64,
    headers: &str,
    progress: &mut dyn FnMut(u8),
) -> Result<Fetched, String> {
    let host = match (url.host_str().unwrap_or_default(), url.port()) {
        (h, Some(p)) => format!("{h}:{p}"),
        (h, None) => h.to_string(),
    };
    let target = match url.query() {
        Some(q) => format!("{}?{q}", url.path()),
        None => url.path().to_string(),
    };
    let request = format!(
        "GET {target} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: WitBoxApp/{VERSION} ({PLATFORM})\r\n\
         Accept: */*\r\nAccept-Encoding: identity\r\n{headers}Connection: close\r\n\r\n"
    );
    stream
        .write_all(request.as_bytes())
        .and_then(|_| stream.flush())
        .map_err(|e| format!("download failed: {e}"))?;

    let mut reader = BufReader::with_capacity(64 * 1024, stream);
    let status = read_line(&mut reader)?;
    let code = status.split_whitespace().nth(1).unwrap_or("").to_string();
    let redirect = matches!(code.as_str(), "301" | "302" | "303" | "307" | "308");
    if !status.starts_with("HTTP/1.") || !(code == "200" || redirect) {
        return Err(format!("the server answered {status:?}"));
    }
    let mut content_length: Option<u64> = None;
    let mut chunked = false;
    let mut location = String::new();
    for _ in 0..100 {
        let line = read_line(&mut reader)?;
        if line.is_empty() {
            break;
        }
        let Some((name, value)) = line.split_once(':') else { continue };
        let value = value.trim();
        if name.eq_ignore_ascii_case("content-length") {
            content_length = value.parse().ok();
        } else if name.eq_ignore_ascii_case("transfer-encoding") {
            chunked = value.to_ascii_lowercase().contains("chunked");
        } else if name.eq_ignore_ascii_case("location") {
            location = value.to_string();
        }
    }
    if redirect {
        return Ok(Fetched::Redirect(status, location));
    }
    if let (Some(len), Some(want), false) = (content_length, expect_size, chunked) {
        if len != want {
            return Err(format!("size mismatch: the server sends {len} bytes, expected {want}"));
        }
    }
    let limit = expect_size.unwrap_or(max_size).min(max_size);
    let total = expect_size.or(if chunked { None } else { content_length });

    let mut file = std::fs::File::create(dest).map_err(|e| format!("cannot write {}: {e}", dest.display()))?;
    let mut hasher = ring::digest::Context::new(&ring::digest::SHA256);
    let mut written = 0u64;
    let mut buf = vec![0u8; 64 * 1024];
    let mut last_pct = None;
    let mut last_emit = Instant::now();
    let mut sink = |data: &[u8], written: &mut u64| -> Result<(), String> {
        *written += data.len() as u64;
        if *written > limit {
            return Err("download failed: the file is larger than announced".into());
        }
        hasher.update(data);
        file.write_all(data).map_err(|e| format!("cannot write the update: {e}"))?;
        if let Some(total) = total.filter(|t| *t > 0) {
            let pct = (*written * 100 / total).min(100) as u8;
            let due = last_emit.elapsed() >= Duration::from_millis(250) || pct == 100;
            if last_pct != Some(pct) && due {
                last_pct = Some(pct);
                last_emit = Instant::now();
                progress(pct);
            }
        }
        Ok(())
    };
    let io_err = |e: std::io::Error| format!("download failed: {e}");

    if chunked {
        loop {
            let line = read_line(&mut reader)?;
            let size = u64::from_str_radix(line.split(';').next().unwrap_or("").trim(), 16)
                .map_err(|_| "download failed: bad chunk from the server".to_string())?;
            if size == 0 {
                break;
            }
            let mut left = size;
            while left > 0 {
                let want = left.min(buf.len() as u64) as usize;
                reader.read_exact(&mut buf[..want]).map_err(io_err)?;
                sink(&buf[..want], &mut written)?;
                left -= want as u64;
            }
            read_line(&mut reader)?; // CRLF after the chunk
        }
    } else {
        let mut left = content_length;
        while left != Some(0) {
            let want = left.map_or(buf.len(), |l| l.min(buf.len() as u64) as usize);
            let n = match reader.read(&mut buf[..want]) {
                Ok(0) if left.is_none() => break,
                Ok(0) => return Err("download failed: the connection closed early".into()),
                Ok(n) => n,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                // without Content-Length the body ends when the server closes
                Err(e) if left.is_none() && e.kind() == std::io::ErrorKind::UnexpectedEof => break,
                Err(e) => return Err(io_err(e)),
            };
            sink(&buf[..n], &mut written)?;
            if let Some(l) = &mut left {
                *l -= n as u64;
            }
        }
    }
    drop(sink);
    file.sync_all().map_err(|e| format!("cannot write the update: {e}"))?;
    Ok(Fetched::Done(written, hasher.finish().as_ref().to_vec()))
}

// ---------------------------------------------------------------------------------------
// the update itself

/// The file is an executable of this OS; on unix it also gets mode 755.
pub fn make_executable(path: &Path) -> Result<(), String> {
    let mut head = [0u8; 4096];
    let n = std::fs::File::open(path)
        .and_then(|mut f| f.read(&mut head))
        .map_err(|e| format!("cannot read the update: {e}"))?;
    if !is_native_executable(&head[..n]) {
        return Err(format!("the downloaded file is not a {PLATFORM} executable"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| format!("cannot make the update executable: {e}"))?;
    }
    Ok(())
}

/// Download + verify into `<exe>.download`. Removes the temp file on every failure.
pub fn fetch_verified(
    url: &url::Url,
    want_hash: &[u8; 32],
    want_size: Option<u64>,
    exe: &Path,
    headers: &str,
    on_phase: &mut dyn FnMut(&str, Option<u8>),
) -> Result<PathBuf, String> {
    let tmp = download_path(exe);
    let res = (|| {
        on_phase("download", Some(0));
        let (size, hash) = download(url, &tmp, want_size, headers, &mut |pct| on_phase("download", Some(pct)))?;
        on_phase("verify", None);
        verify(size, &hash, want_size, want_hash)?;
        make_executable(&tmp)
    })();
    match res {
        Ok(()) => Ok(tmp),
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(e)
        }
    }
}

/// Puts a verified download in the place of `exe` (which may be running), keeping a backup.
pub fn swap_in(exe: &Path, tmp: &Path) -> Result<Option<PathBuf>, String> {
    let backup = backup_path(exe);
    let res = if cfg!(windows) { swap_aside(exe, tmp, &backup) } else { swap_over(exe, tmp, &backup) };
    if res.is_err() {
        let _ = std::fs::remove_file(tmp);
    }
    res
}

/// Download + verify + swap. Removes the temp file on every failure.
pub fn fetch_and_swap(
    url: &url::Url,
    want_hash: &[u8; 32],
    want_size: Option<u64>,
    exe: &Path,
    headers: &str,
    on_phase: &mut dyn FnMut(&str, Option<u8>),
) -> Result<Option<PathBuf>, String> {
    let tmp = fetch_verified(url, want_hash, want_size, exe, headers, on_phase)?;
    swap_in(exe, &tmp)
}

/// SHA-256 of a file on disk.
pub fn file_sha256(path: &Path) -> Option<Vec<u8>> {
    let mut f = std::fs::File::open(path).ok()?;
    let mut hasher = ring::digest::Context::new(&ring::digest::SHA256);
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        match f.read(&mut buf) {
            Ok(0) => return Some(hasher.finish().as_ref().to_vec()),
            Ok(n) => hasher.update(&buf[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    }
}

/// The optional `net` part of `updateApp`: the server's build of the built-in connection.
/// `None` when nothing has to be done (not given, no sidecar installed, same hash, its
/// directory is read-only); an error only when the arguments themselves are wrong.
fn net_job(args: &Value, base: &str) -> Result<Option<(url::Url, [u8; 32], Option<u64>, PathBuf)>, String> {
    let net = &args["net"];
    if !net.is_object() {
        return Ok(None);
    }
    let url = check_url(net["url"].as_str().unwrap_or(""), base, crate::sidecar::NET_NAME)?;
    let hash = parse_sha256(net["sha256"].as_str().unwrap_or("")).ok_or("net.sha256 must be 64 hex digits")?;
    let size = net["size"].as_u64().filter(|s| *s > 0);
    let Some(path) = crate::sidecar::find_binary() else { return Ok(None) };
    if file_sha256(&path).is_some_and(|h| h == hash) || !path.parent().is_some_and(dir_writable) {
        return Ok(None);
    }
    Ok(Some((url, hash, size, path)))
}

/// The release's checksum list, taken only with the publisher's signature (see release_key.rs). What `updateApp`
/// is asked to install has to be in it: the bridge cannot be sure who is asking (a page of a server the app was
/// pointed at by somebody else, bot content), so "the configured server offers this file and this hash" is not
/// enough to replace the app. Looked for first next to the file (`<server>/downloads/SHA256SUMS[.sig]`, a server
/// that hands out its release's list), then in the publisher's release of the announced version (`release_for`).
/// Which of them answered does not matter, only the signature does.
pub fn signed_listing(base: &str, headers: &str, release: Result<String, String>, dir: &Path, key: &[u8]) -> Result<String, String> {
    let sums = dir.join(".witbox-SHA256SUMS.download");
    let sig = dir.join(".witbox-SHA256SUMS.sig.download");
    let mut errors = Vec::new();
    let mut try_at = |at: &str, follow: bool| -> Option<String> {
        let get = |name: &str, dest: &Path, max: u64| -> Result<(), String> {
            let u = url::Url::parse(&format!("{at}/{name}")).map_err(|_| format!("bad address {at}/{name}"))?;
            if follow { download_follow(&u, dest, max, &mut |_| {}) } else { download(&u, dest, None, headers, &mut |_| {}) }.map(|_| ())
        };
        let res = get("SHA256SUMS", &sums, 1024 * 1024).and_then(|_| get("SHA256SUMS.sig", &sig, 4096)).and_then(|_| {
            let list = std::fs::read(&sums).map_err(|e| e.to_string())?;
            let s = std::fs::read_to_string(&sig).unwrap_or_default();
            if !crate::release_key::signed_with(&list, &s, key) {
                return Err("SHA256SUMS is not signed with the WitBox release key".into());
            }
            String::from_utf8(list).map_err(|e| e.to_string())
        });
        let _ = std::fs::remove_file(&sums);
        let _ = std::fs::remove_file(&sig);
        res.map_err(|e| errors.push(format!("{at}: {e}"))).ok()
    };
    if let Some(l) = try_at(&format!("{}/downloads", base.trim_end_matches('/')), false) {
        return Ok(l);
    }
    match release {
        Ok(at) => {
            if let Some(l) = try_at(at.trim_end_matches('/'), true) {
                return Ok(l);
            }
        }
        Err(e) => errors.push(e),
    }
    Err(format!("no signed release lists this update ({})", errors.join("; ")))
}

/// The publisher's release of `version` (`WITBOX_RELEASE_BASE` replaces its address: tests, mirrors).
pub fn release_for(version: &str) -> Result<String, String> {
    // a version is a path segment of the release address: digits first, then [0-9A-Za-z.+-] only
    let plain = version.len() < 40
        && version.starts_with(|c: char| c.is_ascii_digit())
        && version.chars().all(|c| c.is_ascii_alphanumeric() || ".+-".contains(c));
    if !plain {
        return Err(format!("version {version:?} is not a release version"));
    }
    Ok(std::env::var("WITBOX_RELEASE_BASE")
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| format!("https://github.com/avitwil/WitBox/releases/download/v{version}")))
}

/// The update's files are the ones of a signed release: `(file name, announced SHA-256)` each listed with that hash.
pub fn check_listed(listing: &str, files: &[(&str, &[u8; 32])]) -> Result<(), String> {
    for (name, hash) in files {
        match crate::sidecar::sum_for(listing, name) {
            Some(want) if want == **hash => {}
            Some(_) => return Err(format!("{name} is not the file of the signed release")),
            None => return Err(format!("the signed release does not list {name}")),
        }
    }
    Ok(())
}

/// Bridge command `updateApp {url, sha256, version, size, net?}`. Returns the immediate
/// reply; the work continues on a background thread (events `updateProgress` /
/// `updateError`). With the built-in connection the "server" is its loopback address, and
/// the download carries its access token. `net: {url, sha256, size}` also replaces the
/// sidecar when its hash differs.
pub fn start(shared: &Arc<Shared>, args: &Value) -> Value {
    let base = shared.base_url();
    let headers = shared.net_headers();
    let url = match check_url(args["url"].as_str().unwrap_or(""), &base, DOWNLOAD_NAME) {
        Ok(u) => u,
        Err(e) => return json!({"error": e}),
    };
    let net = match net_job(args, &base) {
        Ok(n) => n,
        Err(e) => return json!({"error": e}),
    };
    let Some(hash) = parse_sha256(args["sha256"].as_str().unwrap_or("")) else {
        return json!({"error": "sha256 must be 64 hex digits"});
    };
    let size = args["size"].as_u64().filter(|s| *s > 0);
    if size.is_some_and(|s| s > MAX_SIZE) {
        return json!({"error": "size is too large"});
    }
    let version = args["version"].as_str().unwrap_or("").to_string();
    let Some(exe) = exe_path() else {
        return json!({"error": "cannot locate the running executable"});
    };
    if !exe.parent().is_some_and(dir_writable) {
        return json!({"error": "readonly"});
    }
    if BUSY.swap(true, Ordering::SeqCst) {
        return json!({"error": "busy"});
    }
    crate::log!("update: {VERSION} -> {version:?} from {url}");
    let shared = shared.clone();
    let spawned = std::thread::Builder::new().name("updater".into()).spawn(move || {
        let emit = |event: &'static str, data: Value| shared.send(UserEvent::UpdateEvent(event, data));
        let on_phase = |phase: &str, pct: Option<u8>| match pct {
            Some(pct) => emit("updateProgress", json!({"phase": phase, "pct": pct})),
            None => emit("updateProgress", json!({"phase": phase})),
        };
        // the sidecar first (it carries the app's own download in built-in mode): both files
        // are downloaded and verified before anything is replaced
        let result = (|| {
            // nothing is downloaded that a signed release does not list with exactly this hash
            let key = crate::release_key::point(crate::release_key::RELEASE_KEY).ok_or("the release key is unreadable")?;
            let dir = exe.parent().ok_or("cannot locate the running executable")?;
            let listing = signed_listing(&base, &headers, release_for(&version), dir, &key)?;
            let mut files = vec![(DOWNLOAD_NAME, &hash)];
            if let Some((_, net_hash, _, _)) = &net {
                files.push((crate::sidecar::NET_NAME, net_hash));
            }
            check_listed(&listing, &files)?;
            let net_tmp = match &net {
                Some((net_url, net_hash, net_size, net_exe)) => {
                    let mut scaled = |phase: &str, pct: Option<u8>| on_phase(phase, pct.map(|p| p / 2));
                    Some((fetch_verified(net_url, net_hash, *net_size, net_exe, &headers, &mut scaled)?, net_exe))
                }
                None => None,
            };
            let half = net_tmp.is_some();
            let mut scaled = |phase: &str, pct: Option<u8>| on_phase(phase, pct.map(|p| if half { 50 + p / 2 } else { p }));
            let backup = match fetch_and_swap(&url, &hash, size, &exe, &headers, &mut scaled) {
                Ok(b) => b,
                Err(e) => {
                    if let Some((tmp, _)) = &net_tmp {
                        let _ = std::fs::remove_file(tmp);
                    }
                    return Err(e);
                }
            };
            if let Some((tmp, net_exe)) = net_tmp {
                match swap_in(net_exe, &tmp) {
                    Ok(_) => crate::log!("update: {} replaced", net_exe.display()),
                    Err(e) => crate::log!("update: the built-in connection was not updated: {e}"),
                }
            }
            Ok(backup)
        })();
        match result {
            Ok(backup) => {
                crate::log!("update: {} replaced, restarting", exe.display());
                emit("updateProgress", json!({"phase": "restart"}));
                // let the page see the event before the process goes away
                std::thread::sleep(Duration::from_millis(400));
                shared.send(UserEvent::UpdateReady(Swapped { exe, backup, version }));
            }
            Err(e) => {
                crate::log!("update: failed: {e}");
                BUSY.store(false, Ordering::SeqCst);
                emit("updateError", json!({"message": e}));
            }
        }
    });
    if spawned.is_err() {
        BUSY.store(false, Ordering::SeqCst);
        return json!({"error": "cannot start the update"});
    }
    json!({"ok": true})
}

/// Arguments for the restarted process: the current ones without an earlier `--wait-pid`.
pub fn restart_args(args: impl IntoIterator<Item = std::ffi::OsString>) -> Vec<std::ffi::OsString> {
    let mut out = Vec::new();
    let mut skip = false;
    for a in args {
        if skip {
            skip = false;
        } else if a == "--wait-pid" {
            skip = true;
        } else {
            out.push(a);
        }
    }
    out
}

/// Start the new executable (main thread, after the tray icon is gone).
/// Linux: replaces this process and only returns on failure. Windows: spawns the new
/// process, which waits for this one to exit; the caller then leaves the event loop.
/// On failure the previous executable is restored.
pub fn restart(swapped: &Swapped) -> Result<(), String> {
    let args = restart_args(std::env::args_os().skip(1));
    let mut cmd = std::process::Command::new(&swapped.exe);
    cmd.args(args);
    #[cfg(unix)]
    let err = {
        use std::os::unix::process::CommandExt;
        cmd.exec().to_string()
    };
    #[cfg(not(unix))]
    let err = {
        cmd.arg("--wait-pid").arg(std::process::id().to_string());
        match cmd.spawn() {
            Ok(_) => return Ok(()),
            Err(e) => e.to_string(),
        }
    };
    BUSY.store(false, Ordering::SeqCst);
    let restored = match &swapped.backup {
        Some(backup) => rollback(&swapped.exe, backup),
        None => Err("no backup of the previous version".into()),
    };
    Err(match restored {
        Ok(()) => format!("cannot start the new version ({err}); the previous one was restored"),
        Err(e) => format!("cannot start the new version ({err}); {e}"),
    })
}

/// Called on every start (after the single-instance check): removes what an update left
/// behind (`<exe>.old`, an unfinished `<exe>.download`) and, for an installed copy on
/// Windows, makes "Apps & features" show the running version.
pub fn startup_cleanup() {
    let Some(exe) = exe_path() else { return };
    let _ = std::fs::remove_file(download_path(&exe));
    let old = backup_path(&exe);
    if old.exists() {
        std::thread::spawn(move || {
            // the previous process may still be exiting (Windows keeps its exe locked)
            for _ in 0..40 {
                if std::fs::remove_file(&old).is_ok() || !old.exists() {
                    crate::log!("update: removed {}", old.display());
                    return;
                }
                std::thread::sleep(Duration::from_millis(500));
            }
            crate::log!("update: cannot remove {}", old.display());
        });
    }
    // the sidecar's leftovers (it is updated together with the app)
    if let Some(net) = crate::sidecar::find_binary() {
        let _ = std::fs::remove_file(download_path(&net));
        let old = backup_path(&net);
        if old.exists() {
            std::thread::spawn(move || {
                for _ in 0..40 {
                    if std::fs::remove_file(&old).is_ok() || !old.exists() {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(500));
                }
            });
        }
    }
    #[cfg(windows)]
    refresh_uninstall_entry(&exe);
}

/// Same directory, ignoring case and a trailing separator.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn same_windows_dir(a: &str, b: &str) -> bool {
    let norm = |s: &str| s.trim().trim_matches('"').replace('/', "\\").trim_end_matches('\\').to_lowercase();
    !norm(a).is_empty() && norm(a) == norm(b)
}

/// The NSIS installer registers a per-user uninstall entry with a DisplayVersion; keep
/// it in step with the binary, but only when that entry belongs to this copy.
#[cfg(windows)]
fn refresh_uninstall_entry(exe: &Path) {
    const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\WitBox";
    let Some(dir) = exe.parent().and_then(|d| d.to_str()) else { return };
    let Ok(key) = windows_registry::CURRENT_USER.options().read().write().open(KEY) else {
        return; // portable copy: nothing registered
    };
    let Ok(location) = key.get_string("InstallLocation") else { return };
    if !same_windows_dir(&location, dir) {
        return;
    }
    if key.get_string("DisplayVersion").is_ok_and(|v| v == VERSION) {
        return;
    }
    match key.set_string("DisplayVersion", VERSION) {
        Ok(()) => crate::log!("update: uninstall entry now shows {VERSION}"),
        Err(e) => crate::log!("update: cannot refresh the uninstall entry: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("witbox-updater-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sha256(data: &[u8]) -> [u8; 32] {
        let mut out = [0u8; 32];
        out.copy_from_slice(ring::digest::digest(&ring::digest::SHA256, data).as_ref());
        out
    }

    /// Bytes that pass `is_native_executable` on the platform running the tests.
    fn fake_exe(tag: &str) -> Vec<u8> {
        let mut v = vec![0u8; 0x80];
        if cfg!(windows) {
            v[..2].copy_from_slice(b"MZ");
            v[0x3c] = 0x40;
            v[0x40..0x44].copy_from_slice(b"PE\0\0");
        } else {
            v[..4].copy_from_slice(b"\x7fELF");
            v[4] = 2;
        }
        v.extend_from_slice(tag.as_bytes());
        v
    }

    /// One-shot HTTP server on 127.0.0.1 answering every request with `response`.
    fn serve(response: Vec<u8>) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for mut conn in listener.incoming().flatten() {
                let mut reader = BufReader::new(conn.try_clone().unwrap());
                let mut line = String::new();
                while reader.read_line(&mut line).is_ok_and(|n| n > 0) && line != "\r\n" {
                    line.clear();
                }
                let _ = conn.write_all(&response);
            }
        });
        format!("http://127.0.0.1:{port}")
    }

    fn ok_response(body: &[u8]) -> Vec<u8> {
        let mut r = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", body.len()).into_bytes();
        r.extend_from_slice(body);
        r
    }

    #[test]
    fn url_must_be_the_servers_download() {
        let server = "https://box.tail1234.ts.net";
        let name = "witbox-linux-x86_64";
        let ok = |u: &str| check_url(u, server, name).is_ok();
        assert!(ok("https://box.tail1234.ts.net/downloads/witbox-linux-x86_64"));
        assert!(ok("https://box.tail1234.ts.net:443/downloads/witbox-linux-x86_64?v=1.13.0"));
        // other origin: host, scheme, port
        assert!(!ok("https://evil.example/downloads/witbox-linux-x86_64"));
        assert!(!ok("http://box.tail1234.ts.net/downloads/witbox-linux-x86_64"));
        assert!(!ok("https://box.tail1234.ts.net:8443/downloads/witbox-linux-x86_64"));
        assert!(!ok("https://box.tail1234.ts.net.evil.example/downloads/witbox-linux-x86_64"));
        assert!(!ok("https://box.tail1234.ts.net@evil.example/downloads/witbox-linux-x86_64"));
        assert!(!ok("https://user:pw@box.tail1234.ts.net/downloads/witbox-linux-x86_64"));
        // same origin, but not the published binary of this platform
        assert!(!ok("https://box.tail1234.ts.net/files/bot/witbox-linux-x86_64"));
        assert!(!ok("https://box.tail1234.ts.net/downloads/WitBox-windows-x64.exe"));
        assert!(!ok("https://box.tail1234.ts.net/downloads/../files/witbox-linux-x86_64"));
        assert!(!ok("https://box.tail1234.ts.net/downloads/x/..%2fwitbox-linux-x86_64"));
        assert!(!ok("file:///downloads/witbox-linux-x86_64"));
        assert!(!ok("/downloads/witbox-linux-x86_64"));
        assert!(!ok(""));
        // no server configured
        assert!(check_url("https://box.tail1234.ts.net/downloads/witbox-linux-x86_64", "", name).is_err());
        // server below a base path
        assert!(check_url("https://h.example/wb/downloads/a.exe", "https://h.example/wb", "a.exe").is_ok());
        assert!(check_url("https://h.example/downloads/a.exe", "https://h.example/wb", "a.exe").is_err());
    }

    #[test]
    fn sha256_parsing_and_verify() {
        let data = b"hello";
        let hex = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
        let want = parse_sha256(hex).unwrap();
        assert_eq!(want, sha256(data));
        assert_eq!(parse_sha256(&hex.to_uppercase()), Some(want));
        assert_eq!(parse_sha256(&hex[..63]), None);
        assert_eq!(parse_sha256(&format!("{}g", &hex[..63])), None);
        assert_eq!(parse_sha256(""), None);

        assert!(verify(5, &sha256(data), Some(5), &want).is_ok());
        assert!(verify(5, &sha256(data), None, &want).is_ok());
        assert!(verify(5, &sha256(data), Some(6), &want).unwrap_err().contains("size"));
        assert!(verify(5, &sha256(b"hellO"), Some(5), &want).unwrap_err().contains("SHA-256"));
    }

    #[test]
    fn magic_bytes() {
        let mut elf = vec![0u8; 64];
        elf[..4].copy_from_slice(b"\x7fELF");
        elf[4] = 2;
        assert!(is_elf64(&elf));
        assert!(!is_pe(&elf));
        elf[4] = 1; // 32-bit
        assert!(!is_elf64(&elf));

        let mut pe = vec![0u8; 0x100];
        pe[..2].copy_from_slice(b"MZ");
        pe[0x3c] = 0x80;
        pe[0x80..0x84].copy_from_slice(b"PE\0\0");
        assert!(is_pe(&pe));
        assert!(!is_elf64(&pe));
        pe[0x80] = b'X';
        assert!(!is_pe(&pe));
        pe[0x3c..0x40].copy_from_slice(&u32::MAX.to_le_bytes()); // offset far outside
        assert!(!is_pe(&pe));

        assert!(!is_pe(b"MZ"));
        assert!(!is_elf64(b"\x7fELF"));
        assert!(!is_native_executable(b"<!doctype html><html>not found</html>"));
        assert!(!is_native_executable(b"#!/bin/sh\necho hi\n"));
        assert!(is_native_executable(&fake_exe("x")));
    }

    #[test]
    fn swap_over_replaces_and_rolls_back() {
        let dir = temp_dir("over");
        let (exe, new, backup) = (dir.join("witbox"), dir.join("witbox.download"), dir.join("witbox.old"));
        std::fs::write(&exe, b"old").unwrap();
        std::fs::write(&new, b"new").unwrap();
        let kept = swap_over(&exe, &new, &backup).unwrap();
        assert_eq!(kept.as_deref(), Some(backup.as_path()));
        assert_eq!(std::fs::read(&exe).unwrap(), b"new");
        assert_eq!(std::fs::read(&backup).unwrap(), b"old");
        assert!(!new.exists());

        rollback(&exe, &backup).unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), b"old");
        assert!(!backup.exists());

        // the new file is missing: nothing changes, no backup is left behind
        assert!(swap_over(&exe, &new, &backup).is_err());
        assert_eq!(std::fs::read(&exe).unwrap(), b"old");
        assert!(!backup.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn swap_aside_replaces_and_rolls_back() {
        let dir = temp_dir("aside");
        let (exe, new, backup) = (dir.join("WitBox.exe"), dir.join("WitBox.exe.download"), dir.join("WitBox.exe.old"));
        std::fs::write(&exe, b"old").unwrap();
        std::fs::write(&new, b"new").unwrap();
        std::fs::write(&backup, b"stale backup of an earlier update").unwrap();
        let kept = swap_aside(&exe, &new, &backup).unwrap();
        assert_eq!(kept.as_deref(), Some(backup.as_path()));
        assert_eq!(std::fs::read(&exe).unwrap(), b"new");
        assert_eq!(std::fs::read(&backup).unwrap(), b"old");
        assert!(!new.exists());

        rollback(&exe, &backup).unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), b"old");
        assert!(!backup.exists());

        // second rename fails (no new file): the exe is moved back into place
        let err = swap_aside(&exe, &new, &backup).unwrap_err();
        assert!(err.contains("cannot put the new file in place"), "{err}");
        assert_eq!(std::fs::read(&exe).unwrap(), b"old");
        assert!(!backup.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn restart_args_drop_the_handshake() {
        let args = ["--hidden", "--wait-pid", "1234", "--no-ui"].map(std::ffi::OsString::from);
        assert_eq!(restart_args(args), ["--hidden", "--no-ui"].map(std::ffi::OsString::from));
        assert!(restart_args(["--wait-pid".into()]).is_empty());
    }

    #[test]
    fn windows_dir_compare() {
        assert!(same_windows_dir(r"C:\Users\me\AppData\Local\Programs\WitBox", r"c:\users\me\appdata\local\programs\witbox\"));
        assert!(!same_windows_dir(r"C:\Programs\WitBox", r"C:\Programs\WitBox2"));
        assert!(!same_windows_dir("", ""));
    }

    #[test]
    fn writable_dir_probe() {
        let dir = temp_dir("probe");
        assert!(dir_writable(&dir));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0, "the probe file must be removed");
        assert!(!dir_writable(&dir.join("does-not-exist")));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn download_verify_swap_end_to_end() {
        let dir = temp_dir("e2e");
        let exe = dir.join("witbox");
        std::fs::write(&exe, b"old version").unwrap();
        let body = fake_exe("new version");
        let base = serve(ok_response(&body));
        let url = url::Url::parse(&format!("{base}/downloads/witbox")).unwrap();

        let mut phases = Vec::new();
        let backup = fetch_and_swap(&url, &sha256(&body), Some(body.len() as u64), &exe, "", &mut |p, pct| {
            phases.push((p.to_string(), pct))
        })
        .unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), body);
        assert_eq!(std::fs::read(backup.unwrap()).unwrap(), b"old version");
        assert!(!download_path(&exe).exists());
        assert_eq!(phases.first(), Some(&("download".to_string(), Some(0))));
        assert!(phases.contains(&("download".to_string(), Some(100))));
        assert_eq!(phases.last(), Some(&("verify".to_string(), None)));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&exe).unwrap().permissions().mode() & 0o777, 0o755);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn bad_downloads_leave_the_exe_alone() {
        let dir = temp_dir("bad");
        let exe = dir.join("witbox");
        std::fs::write(&exe, b"old version").unwrap();
        let body = fake_exe("new version");
        let good = sha256(&body);
        let len = Some(body.len() as u64);
        let run = |response: Vec<u8>, hash: &[u8; 32], size: Option<u64>| {
            let url = url::Url::parse(&format!("{}/downloads/witbox", serve(response))).unwrap();
            let err = fetch_and_swap(&url, hash, size, &exe, "", &mut |_, _| {}).unwrap_err();
            assert_eq!(std::fs::read(&exe).unwrap(), b"old version", "{err}");
            assert!(!download_path(&exe).exists(), "temp file left behind after: {err}");
            assert!(!backup_path(&exe).exists(), "backup left behind after: {err}");
            err
        };
        // wrong hash
        assert!(run(ok_response(&body), &sha256(b"something else"), len).contains("SHA-256"));
        // wrong announced size
        assert!(run(ok_response(&body), &good, Some(5)).contains("size mismatch"));
        // right hash, but not an executable (e.g. an HTML error page)
        let html = b"<html>login</html>".to_vec();
        assert!(run(ok_response(&html), &sha256(&html), None).contains("not a"));
        // HTTP errors and redirects are not followed
        assert!(run(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_vec(), &good, len).contains("404"));
        assert!(run(b"HTTP/1.1 302 Found\r\nLocation: http://evil.example/x\r\n\r\n".to_vec(), &good, len).contains("302"));
        // connection closed in the middle of the body
        let mut cut = ok_response(&body);
        cut.truncate(cut.len() - 10);
        assert!(run(cut, &good, len).contains("download failed"));
        // body longer than announced by the page (no Content-Length)
        let mut long = b"HTTP/1.1 200 OK\r\n\r\n".to_vec();
        long.extend_from_slice(&body);
        long.extend_from_slice(&[0u8; 100]);
        assert!(run(long, &good, len).contains("larger than announced"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Real TLS download, e.g.
    /// `WITBOX_TEST_URL=https://<server>/downloads/witbox-linux-x86_64 cargo test --release -- --ignored --nocapture`
    #[test]
    #[ignore = "needs WITBOX_TEST_URL (a reachable https URL)"]
    fn https_download() {
        let url = url::Url::parse(&std::env::var("WITBOX_TEST_URL").expect("WITBOX_TEST_URL")).unwrap();
        let dir = temp_dir("https");
        let dest = dir.join("out");
        let mut last = 0;
        // WITBOX_TEST_CONNECT=ip:port skips DNS (the certificate is still checked
        // against the URL's host name)
        let stream = match std::env::var("WITBOX_TEST_CONNECT") {
            Ok(addr) => wrap_stream(&url, std::net::TcpStream::connect(addr).unwrap()),
            Err(_) => open_stream(&url),
        }
        .unwrap();
        let (n, hash) = download_via(stream, &url, &dest, None, "", &mut |pct| last = pct).unwrap();
        assert_eq!(std::fs::metadata(&dest).unwrap().len(), n);
        assert_eq!(hash, sha256(&std::fs::read(&dest).unwrap()));
        println!("downloaded {n} bytes, sha256 {}, last pct {last}", to_hex(&hash));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// HTTP server on 127.0.0.1 that answers by request path and records the request heads.
    fn serve_paths(routes: Vec<(&'static str, Vec<u8>)>) -> (String, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for mut conn in listener.incoming().flatten() {
                let mut reader = BufReader::new(conn.try_clone().unwrap());
                let (mut head, mut line) = (String::new(), String::new());
                while reader.read_line(&mut line).is_ok_and(|n| n > 0) && line != "\r\n" {
                    head.push_str(&line);
                    line.clear();
                }
                let path = head.split_whitespace().nth(1).unwrap_or("").to_string();
                log.lock().unwrap().push(head);
                let body = routes.iter().find(|(p, _)| *p == path).map(|(_, b)| b.clone());
                let _ = conn.write_all(&body.unwrap_or_else(|| b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_vec()));
            }
        });
        (format!("http://127.0.0.1:{port}"), seen)
    }

    #[test]
    fn extra_headers_are_sent() {
        let dir = temp_dir("headers");
        let (base, seen) = serve_paths(vec![("/downloads/x", ok_response(b"data"))]);
        let url = url::Url::parse(&format!("{base}/downloads/x")).unwrap();
        download(&url, &dir.join("out"), None, "X-WitBox-Net-Token: secret\r\n", &mut |_| {}).unwrap();
        assert!(seen.lock().unwrap()[0].contains("X-WitBox-Net-Token: secret\r\n"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn release_download_follows_redirects_and_checks_the_signature_and_the_sum() {
        use crate::sidecar::{download_into_signed, NET_NAME};
        use ring::signature::KeyPair;
        // the publisher of this test's releases, and somebody else
        let rng = ring::rand::SystemRandom::new();
        let pair = |rng: &ring::rand::SystemRandom| {
            let doc = ring::signature::EcdsaKeyPair::generate_pkcs8(&ring::signature::ECDSA_P256_SHA256_ASN1_SIGNING, rng).unwrap();
            ring::signature::EcdsaKeyPair::from_pkcs8(&ring::signature::ECDSA_P256_SHA256_ASN1_SIGNING, doc.as_ref(), rng).unwrap()
        };
        let (mine, other) = (pair(&rng), pair(&rng));
        let key = mine.public_key().as_ref().to_vec();
        let sign = |k: &ring::signature::EcdsaKeyPair, list: &[u8]| -> Vec<u8> {
            use base64::Engine;
            format!("{}\n", base64::engine::general_purpose::STANDARD.encode(k.sign(&rng, list).unwrap().as_ref())).into_bytes()
        };
        let dir = temp_dir("release");
        let body = fake_exe("sidecar");
        let sums = format!("{}  other-file\n{}  {NET_NAME}\n", to_hex(&sha256(b"x")), to_hex(&sha256(&body)));
        let sig = sign(&mine, sums.as_bytes());
        let asset: &'static str = Box::leak(format!("/v1/{NET_NAME}").into_boxed_str());
        let redirect = |to: &str| format!("HTTP/1.1 302 Found\r\nLocation: {to}\r\nContent-Length: 0\r\n\r\n").into_bytes();
        let (base, _) = serve_paths(vec![
            ("/v1/SHA256SUMS", ok_response(sums.as_bytes())),
            ("/v1/SHA256SUMS.sig", ok_response(&sig)),
            (asset, redirect("/storage/hop")),
            ("/storage/hop", redirect("/storage/blob")),
            ("/storage/blob", ok_response(&body)),
        ]);
        let mut last = 0;
        let path = download_into_signed(&format!("{base}/v1"), &dir, &key, &mut |pct| last = pct).unwrap();
        assert_eq!(path, dir.join(NET_NAME));
        assert_eq!(std::fs::read(&path).unwrap(), body);
        assert_eq!(last, 100);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "temp files left behind");
        assert_eq!(file_sha256(&path).unwrap(), sha256(&body));

        // a file that does not match the release's checksum is not installed
        let dir2 = temp_dir("release-bad");
        let (base, _) = serve_paths(vec![("/v1/SHA256SUMS", ok_response(sums.as_bytes())), ("/v1/SHA256SUMS.sig", ok_response(&sig)), (asset, ok_response(&fake_exe("tampered")))]);
        let err = download_into_signed(&format!("{base}/v1"), &dir2, &key, &mut |_| {}).unwrap_err();
        assert!(err.contains("SHA-256 mismatch"), "{err}");
        assert_eq!(std::fs::read_dir(&dir2).unwrap().count(), 0);
        // a release with no signature, with somebody else's, or whose list was changed after it was signed: nothing is installed
        let (base, _) = serve_paths(vec![("/v1/SHA256SUMS", ok_response(sums.as_bytes())), (asset, ok_response(&body))]);
        assert!(download_into_signed(&format!("{base}/v1"), &dir2, &key, &mut |_| {}).unwrap_err().contains("not signed"));
        let (base, _) = serve_paths(vec![("/v1/SHA256SUMS", ok_response(sums.as_bytes())), ("/v1/SHA256SUMS.sig", ok_response(&sign(&other, sums.as_bytes()))), (asset, ok_response(&body))]);
        assert!(download_into_signed(&format!("{base}/v1"), &dir2, &key, &mut |_| {}).unwrap_err().contains("not signed with the WitBox release key"));
        let evil = fake_exe("evil");
        let changed = format!("{}  {NET_NAME}\n", to_hex(&sha256(&evil)));
        let (base, _) = serve_paths(vec![("/v1/SHA256SUMS", ok_response(changed.as_bytes())), ("/v1/SHA256SUMS.sig", ok_response(&sig)), (asset, ok_response(&evil))]);
        assert!(download_into_signed(&format!("{base}/v1"), &dir2, &key, &mut |_| {}).unwrap_err().contains("not signed with the WitBox release key"));
        assert_eq!(std::fs::read_dir(&dir2).unwrap().count(), 0);
        // not listed in SHA256SUMS / no SHA256SUMS at all
        let short = b"abc  nothing\n";
        let (base, _) = serve_paths(vec![("/v1/SHA256SUMS", ok_response(short)), ("/v1/SHA256SUMS.sig", ok_response(&sign(&mine, short))), (asset, ok_response(&body))]);
        assert!(download_into_signed(&format!("{base}/v1"), &dir2, &key, &mut |_| {}).unwrap_err().contains("does not list"));
        let (base, _) = serve_paths(vec![(asset, ok_response(&body))]);
        assert!(download_into_signed(&format!("{base}/v1"), &dir2, &key, &mut |_| {}).unwrap_err().contains("404"));
        // an https download never follows a redirect down to http
        let https = url::Url::parse("https://example.com/a").unwrap();
        assert_eq!(https.join("http://example.com/b").unwrap().scheme(), "http");
        // redirect loops end
        let (base, _) = serve_paths(vec![("/loop", redirect("/loop"))]);
        let err = download_follow(&url::Url::parse(&format!("{base}/loop")).unwrap(), &dir2.join("x"), 10, &mut |_| {}).unwrap_err();
        assert!(err.contains("too many redirects"), "{err}");
        std::fs::remove_dir_all(dir).unwrap();
        std::fs::remove_dir_all(dir2).unwrap();
    }

    /// `updateApp` installs only what a signed release lists, whoever asks and whatever server
    /// the app was pointed at.
    #[test]
    fn update_must_be_listed_in_a_signed_release() {
        use crate::sidecar::NET_NAME;
        use ring::signature::KeyPair;
        let rng = ring::rand::SystemRandom::new();
        let pair = |rng: &ring::rand::SystemRandom| {
            let doc = ring::signature::EcdsaKeyPair::generate_pkcs8(&ring::signature::ECDSA_P256_SHA256_ASN1_SIGNING, rng).unwrap();
            ring::signature::EcdsaKeyPair::from_pkcs8(&ring::signature::ECDSA_P256_SHA256_ASN1_SIGNING, doc.as_ref(), rng).unwrap()
        };
        let (mine, other) = (pair(&rng), pair(&rng));
        let key = mine.public_key().as_ref().to_vec();
        let sign = |k: &ring::signature::EcdsaKeyPair, list: &[u8]| -> Vec<u8> {
            use base64::Engine;
            format!("{}\n", base64::engine::general_purpose::STANDARD.encode(k.sign(&rng, list).unwrap().as_ref())).into_bytes()
        };
        let dir = temp_dir("listed");
        let (app, net) = (fake_exe("app"), fake_exe("net"));
        let sums = format!("{}  {DOWNLOAD_NAME}\n{}  {NET_NAME}\n", to_hex(&sha256(&app)), to_hex(&sha256(&net)));
        let sig = sign(&mine, sums.as_bytes());
        // the server hands out its release's signed list next to the file
        let (base, seen) = serve_paths(vec![("/downloads/SHA256SUMS", ok_response(sums.as_bytes())), ("/downloads/SHA256SUMS.sig", ok_response(&sig))]);
        let listing = signed_listing(&base, "X-T: 1\r\n", Err("no release".into()), &dir, &key).unwrap();
        assert!(seen.lock().unwrap()[0].contains("X-T: 1\r\n"), "the built-in connection's token goes along");
        check_listed(&listing, &[(DOWNLOAD_NAME, &sha256(&app)), (NET_NAME, &sha256(&net))]).unwrap();
        assert!(check_listed(&listing, &[(DOWNLOAD_NAME, &sha256(b"attacker payload"))]).unwrap_err().contains("not the file"));
        assert!(check_listed("", &[(DOWNLOAD_NAME, &sha256(&app))]).unwrap_err().contains("does not list"));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0, "temp files left behind");
        // an attacker's server: no list, its own list, a list signed by somebody else; and no release for its version
        let none = || Ok("http://127.0.0.1:9/none".to_string());
        for routes in [
            vec![],
            vec![("/downloads/SHA256SUMS", ok_response(sums.as_bytes()))],
            vec![("/downloads/SHA256SUMS", ok_response(sums.as_bytes())), ("/downloads/SHA256SUMS.sig", ok_response(&sign(&other, sums.as_bytes())))],
        ] {
            let (base, _) = serve_paths(routes);
            let err = signed_listing(&base, "", none(), &dir, &key).unwrap_err();
            assert!(err.contains("no signed release"), "{err}");
        }
        // the publisher's release of the announced version
        let (rel, _) = serve_paths(vec![("/v9/SHA256SUMS", ok_response(sums.as_bytes())), ("/v9/SHA256SUMS.sig", ok_response(&sig))]);
        let (base, _) = serve_paths(vec![]);
        assert!(signed_listing(&base, "", Ok(format!("{rel}/v9")), &dir, &key).is_ok());
        for v in ["../x", "", "1.0/../../evil", "v1.0", "1.0?x"] {
            assert!(release_for(v).is_err(), "{v:?}");
        }
        if std::env::var_os("WITBOX_RELEASE_BASE").is_none() {
            assert_eq!(release_for("1.27.1").unwrap(), "https://github.com/avitwil/WitBox/releases/download/v1.27.1");
        }
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0, "temp files left behind");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn chunked_and_unsized_downloads() {
        let dir = temp_dir("chunked");
        let body = fake_exe("chunked body");
        let (a, b) = body.split_at(50);
        let mut resp = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n".to_vec();
        for part in [a, b] {
            resp.extend_from_slice(format!("{:x}\r\n", part.len()).as_bytes());
            resp.extend_from_slice(part);
            resp.extend_from_slice(b"\r\n");
        }
        resp.extend_from_slice(b"0\r\n\r\n");
        let mut eof = b"HTTP/1.0 200 OK\r\n\r\n".to_vec();
        eof.extend_from_slice(&body);
        for (i, response) in [resp, eof].into_iter().enumerate() {
            let dest = dir.join(format!("out{i}"));
            let url = url::Url::parse(&format!("{}/x", serve(response))).unwrap();
            let (n, hash) = download(&url, &dest, None, "", &mut |_| {}).unwrap();
            assert_eq!(n, body.len() as u64);
            assert_eq!(hash, sha256(&body));
            assert_eq!(std::fs::read(&dest).unwrap(), body);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
