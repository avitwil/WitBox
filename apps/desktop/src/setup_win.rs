//! WitBox Setup on Windows: the server is a Linux program, so it runs inside WSL2.
//!
//!   wsl      is WSL usable?  no → enable it (the only step that needs administrator rights:
//!            `wsl.exe --install --no-distribution`, elevated on its own through the UAC
//!            prompt) → still not usable → Windows must restart: the choices are saved, a
//!            RunOnce entry reopens `WitBox.exe --setup --resume`, and the run continues here
//!   distro   Ubuntu present?  no → `wsl.exe --install -d Ubuntu-24.04 --no-launch`
//!   prepare  a Linux user with sudo, systemd on, as root inside the distribution
//!   fetch …  the bootstrap script + `install.sh --progress-json` inside WSL, relayed
//!   app      copy WitBox.exe into the chosen folder + Start-menu shortcut ("server and app")
//!
//! The decisions and the parsing of wsl.exe's output are plain functions (tested on every
//! platform); only the code that starts processes / touches the registry is Windows-only.

#![cfg_attr(not(windows), allow(dead_code))]

use serde::{Deserialize, Serialize};

use crate::setup::{sh_quote, Choices};

pub const DISTRO: &str = "Ubuntu-24.04";
pub const LINUX_USER: &str = "witbox";
/// Where the server goes inside WSL (the folder chosen in the window is for the Windows app).
pub const LINUX_DIR: &str = "/opt/witbox";
const STAGE: &str = "/home/witbox/witbox-setup";
#[cfg_attr(not(windows), allow(dead_code))]
const RESUME_FILE: &str = "setup-resume.json";

/// wsl.exe prints UTF-16LE unless `WSL_UTF8=1` is honoured (newer versions); programs
/// running inside WSL print UTF-8. Decides per chunk and never fails.
pub fn decode_output(bytes: &[u8]) -> String {
    let mut body = bytes.strip_prefix(&[0xff, 0xfe]).unwrap_or(bytes);
    let had_bom = body.len() != bytes.len();
    // read line by line, a UTF-16 stream is cut after the 0x0A of "\n\0": the next chunk
    // starts with the orphaned high byte
    if !had_bom && body.first() == Some(&0) {
        body = &body[1..];
    }
    // text never contains NUL in UTF-8, and UTF-16 text always does (at least in its CR/LF)
    let text = if had_bom || body.contains(&0) {
        let units: Vec<u16> = body.chunks(2).filter(|c| c.len() == 2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(body.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(body)).into_owned()
    };
    text.replace(['\0', '\r', '\u{feff}'], "")
}

/// Names from `wsl.exe -l -q` (one per line).
pub fn parse_distros(text: &str) -> Vec<String> {
    text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.contains(' ')).map(str::to_string).collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DistroInfo {
    pub name: String,
    pub running: bool,
    pub version: u8,
    pub default: bool,
}

/// Rows of `wsl.exe -l -v` ("  NAME  STATE  VERSION", the default one marked with `*`).
/// The header is localized, so rows are recognized by their shape, not by words.
pub fn parse_list_verbose(text: &str) -> Vec<DistroInfo> {
    text.lines()
        .filter_map(|line| {
            let default = line.trim_start().starts_with('*');
            let cols: Vec<&str> = line.trim_start().trim_start_matches('*').split_whitespace().collect();
            let version: u8 = cols.last()?.parse().ok()?;
            (cols.len() >= 3).then(|| DistroInfo {
                name: cols[0].to_string(),
                running: cols[1].eq_ignore_ascii_case("running"),
                version,
                default,
            })
        })
        .collect()
}

/// What to do about WSL itself, from `wsl.exe --status` and whether this run already
/// enabled it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WslAction {
    /// Usable: go on.
    Ready,
    /// Not there: enable it (elevated).
    Enable,
    /// Enabled just now but not usable yet: Windows has to restart.
    Restart,
}

pub fn wsl_action(status_ok: bool, enabled_this_run: bool) -> WslAction {
    match (status_ok, enabled_this_run) {
        (true, _) => WslAction::Ready,
        (false, false) => WslAction::Enable,
        (false, true) => WslAction::Restart,
    }
}

/// Exit code of the elevated `wsl --install`: 0 = done, 3010 = done, restart required
/// (the code Windows installers use); anything else is a failure.
pub fn enable_result(exit_code: u32) -> Result<bool, String> {
    match exit_code {
        0 => Ok(false),
        3010 | 1641 => Ok(true),
        1223 => Err("the administrator prompt was declined".into()),
        c => Err(format!("enabling WSL failed (exit code {c})")),
    }
}

/// `C:\Users\me\x` → `/mnt/c/Users/me/x` (drive paths only).
pub fn to_wsl_path(windows: &str) -> Option<String> {
    let mut chars = windows.chars();
    let drive = chars.next().filter(char::is_ascii_alphabetic)?;
    if chars.next() != Some(':') {
        return None;
    }
    let rest = chars.as_str().replace('\\', "/");
    Some(format!("/mnt/{}/{}", drive.to_ascii_lowercase(), rest.trim_matches('/')).trim_end_matches('/').to_string())
}

/// What is saved across the restart.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Resume {
    pub version: String,
    pub choices: Choices,
    /// Seconds since the epoch; a stale file (older than two days) is ignored.
    pub saved_at: u64,
}

impl Resume {
    pub fn usable(&self, now: u64, version: &str) -> bool {
        self.version == version && now.saturating_sub(self.saved_at) < 2 * 24 * 3600
    }
}

/// The RunOnce command line: the app, quoted, reopening the setup.
pub fn runonce_command(exe: &str) -> String {
    format!("\"{}\" --setup --resume", exe.trim_matches('"'))
}

/// Root script that prepares the distribution (stdin of `bash -s`): the Linux user with
/// password-less sudo (the installer asks for root through sudo), systemd, default user.
pub fn prepare_script() -> String {
    format!(
        "set -e\n\
         id {u} >/dev/null 2>&1 || useradd -m -s /bin/bash -G sudo {u}\n\
         echo '{u} ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/90-{u}; chmod 440 /etc/sudoers.d/90-{u}\n\
         printf '[boot]\\nsystemd=true\\n[user]\\ndefault={u}\\n[network]\\nhostname=witbox\\ngenerateHosts=true\\n' > /etc/wsl.conf\n\
         mkdir -p {stage}; chown {u}: {stage}\n\
         echo prepared\n",
        u = LINUX_USER,
        stage = STAGE
    )
}

/// The script that runs the installer inside WSL. Every argument is quoted here, so the
/// wsl.exe command line itself carries only fixed, quote-free words.
pub fn run_script(release_base: &str, local_dir: Option<&str>, args: &[String]) -> String {
    let args: Vec<String> = args.iter().map(|a| sh_quote(a)).collect();
    format!(
        "#!/bin/sh\nexec sh {stage}/bootstrap.sh {stage} {base} {local} -- {args}\n",
        stage = STAGE,
        base = sh_quote(release_base),
        local = sh_quote(local_dir.unwrap_or("")),
        args = args.join(" ")
    )
}

#[cfg(windows)]
pub use imp::*;

#[cfg(windows)]
mod imp {
    use std::{
        os::windows::process::CommandExt,
        path::{Path, PathBuf},
        process::{Command, Stdio},
        sync::Arc,
    };

    use windows::{
        core::{w, HSTRING, PCWSTR},
        Win32::{
            Foundation::{CloseHandle, HWND},
            System::Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE},
            UI::{
                Shell::{
                    SHBrowseForFolderW, SHGetPathFromIDListW, ShellExecuteExW, BIF_NEWDIALOGSTYLE, BIF_RETURNONLYFSDIRS, BROWSEINFOW,
                    SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
                },
                WindowsAndMessaging::SW_HIDE,
            },
        },
    };

    use super::*;
    use crate::{
        app::{self, Shared},
        setup::{self, Step},
    };

    const NO_WINDOW: u32 = 0x0800_0000;
    const RUNONCE: &str = r"Software\Microsoft\Windows\CurrentVersion\RunOnce";

    fn wsl_exe() -> PathBuf {
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
        PathBuf::from(root).join("System32").join("wsl.exe")
    }

    fn wsl(args: &[&str]) -> Command {
        let mut cmd = Command::new(wsl_exe());
        cmd.args(args).env("WSL_UTF8", "1").creation_flags(NO_WINDOW);
        cmd
    }

    /// Runs wsl.exe to the end; (exit code 0?, decoded stdout + stderr).
    fn wsl_capture(args: &[&str], stdin: Option<&[u8]>) -> (bool, String) {
        let mut cmd = wsl(args);
        cmd.stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped());
        let Ok(mut child) = cmd.spawn() else { return (false, "cannot start wsl.exe".into()) };
        if let (Some(data), Some(mut pipe)) = (stdin, child.stdin.take()) {
            use std::io::Write;
            let _ = pipe.write_all(data);
        }
        match child.wait_with_output() {
            Ok(out) => (out.status.success(), format!("{}{}", decode_output(&out.stdout), decode_output(&out.stderr))),
            Err(e) => (false, e.to_string()),
        }
    }

    /// `wsl.exe --status` works: the feature is on and the kernel is installed.
    pub fn wsl_ready() -> bool {
        wsl_exe().is_file() && wsl_capture(&["--status"], None).0
    }

    /// Starts `file params` elevated (UAC prompt) without a window and waits for it.
    fn run_elevated(file: &Path, params: &str) -> Result<u32, String> {
        let file = HSTRING::from(file.as_os_str());
        let params = HSTRING::from(params);
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS,
            lpVerb: w!("runas"),
            lpFile: PCWSTR(file.as_ptr()),
            lpParameters: PCWSTR(params.as_ptr()),
            nShow: SW_HIDE.0,
            ..Default::default()
        };
        unsafe {
            ShellExecuteExW(&mut info).map_err(|e| {
                if e.code().0 as u32 == 0x8007_04C7 {
                    "the administrator prompt was declined".to_string()
                } else {
                    format!("cannot ask for administrator rights: {e}")
                }
            })?;
            if info.hProcess.is_invalid() {
                return Err("the elevated helper did not start".into());
            }
            WaitForSingleObject(info.hProcess, INFINITE);
            let mut code = 1u32;
            let got = GetExitCodeProcess(info.hProcess, &mut code);
            let _ = CloseHandle(info.hProcess);
            got.map_err(|e| e.to_string())?;
            Ok(code)
        }
    }

    fn resume_path() -> PathBuf {
        app::config_dir().join(RESUME_FILE)
    }

    fn now() -> u64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
    }

    fn save_resume(c: &Choices) -> Result<(), String> {
        let state = Resume { version: app::VERSION.into(), choices: c.clone(), saved_at: now() };
        let _ = std::fs::create_dir_all(app::config_dir());
        std::fs::write(resume_path(), serde_json::to_string_pretty(&state).unwrap_or_default()).map_err(|e| format!("cannot save the setup state: {e}"))?;
        let exe = crate::updater::exe_path().ok_or("cannot locate the running executable")?;
        let key = windows_registry::CURRENT_USER.create(RUNONCE).map_err(|e| format!("cannot register the restart entry: {e}"))?;
        key.set_string("WitBoxSetup", &runonce_command(&exe.to_string_lossy())).map_err(|e| format!("cannot register the restart entry: {e}"))
    }

    fn clear_resume() {
        let _ = std::fs::remove_file(resume_path());
        if let Ok(key) = windows_registry::CURRENT_USER.options().read().write().open(RUNONCE) {
            let _ = key.remove_value("WitBoxSetup");
        }
    }

    /// `--setup --resume`: the choices saved before the restart, if they are still valid.
    pub fn load_resume() -> Option<Choices> {
        let state: Resume = serde_json::from_str(&std::fs::read_to_string(resume_path()).ok()?).ok()?;
        state.usable(now(), app::VERSION).then_some(state.choices)
    }

    /// "Restart now" on the restart screen.
    pub fn restart_windows() {
        let _ = Command::new("shutdown.exe").args(["/r", "/t", "5"]).creation_flags(NO_WINDOW).spawn();
    }

    /// Start-menu shortcut through the Windows Script Host object (no COM code in the app).
    pub fn create_start_menu_shortcut(exe: &Path) -> Result<String, String> {
        let programs = dirs::data_dir().ok_or("no Start menu folder")?.join("Microsoft\\Windows\\Start Menu\\Programs");
        let lnk = programs.join("WitBox.lnk");
        let ps = |s: &Path| s.to_string_lossy().replace('\'', "''");
        let script = format!(
            "$s=(New-Object -ComObject WScript.Shell).CreateShortcut('{}');$s.TargetPath='{}';$s.WorkingDirectory='{}';$s.Save()",
            ps(&lnk),
            ps(exe),
            ps(exe.parent().unwrap_or(exe))
        );
        let ok = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script])
            .creation_flags(NO_WINDOW)
            .status()
            .is_ok_and(|s| s.success());
        if ok { Ok(format!("shortcut: {}", lnk.display())) } else { Err("cannot create the Start-menu shortcut".into()) }
    }

    /// Native "choose a folder" dialog.
    pub fn pick_folder(owner: isize, title: &str) -> Option<String> {
        let title = HSTRING::from(title);
        let info = BROWSEINFOW {
            hwndOwner: HWND(owner as *mut core::ffi::c_void),
            lpszTitle: PCWSTR(title.as_ptr()),
            ulFlags: BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE,
            ..Default::default()
        };
        unsafe {
            let pidl = SHBrowseForFolderW(&info);
            if pidl.is_null() {
                return None;
            }
            let mut buf = [0u16; 260];
            let ok = SHGetPathFromIDListW(pidl, &mut buf).as_bool();
            windows::Win32::System::Com::CoTaskMemFree(Some(pidl as *const core::ffi::c_void));
            let len = buf.iter().position(|c| *c == 0).unwrap_or(0);
            (ok && len > 0).then(|| String::from_utf16_lossy(&buf[..len]))
        }
    }

    /// Keeps the server's distribution (and so the server) running while the app is open:
    /// WSL stops a distribution when nothing runs in it.
    pub fn keep_distro_alive(distro: &str) {
        match wsl(&["-d", distro, "--exec", "sleep", "infinity"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() {
            Ok(_) => crate::log!("setup: keeping the WSL distribution {distro} running"),
            Err(e) => crate::log!("setup: cannot start wsl.exe for {distro}: {e}"),
        }
    }

    fn fail(step: &str, message: String, output: &str) -> Result<(), String> {
        Err(format!("{message}{}", if output.trim().is_empty() { String::new() } else { format!("\n{}", output.trim()) })).inspect_err(|_| {
            crate::log!("setup: {step} failed: {message}");
        })
    }

    pub fn drive(shared: &Arc<Shared>, c: &Choices) -> Result<(), String> {
        let step = |id: &str, state: &str, message: &str| setup::update(shared, |run| run.set_step(id, state, message));
        let log = |text: &str| setup::update(shared, |run| run.log_line(text));
        setup::update(shared, |run| {
            if c.wants_server() {
                run.steps = vec![
                    Step::new("wsl", "‏Windows Subsystem for Linux‏ (WSL2)", "Windows Subsystem for Linux (WSL2)"),
                    Step::new("distro", "‏Ubuntu‏ בתוך WSL", "Ubuntu inside WSL"),
                    Step::new("prepare", "הכנת סביבת הלינוקס", "Preparing the Linux environment"),
                    Step::new("fetch", "הורדת WitBox", "Downloading WitBox"),
                ];
            }
            if c.wants_app() {
                run.steps.push(Step::new("app", "התקנת האפליקציה", "Installing the app"));
            }
        });

        if c.wants_server() {
            // ---- WSL itself
            step("wsl", "running", "");
            let mut enabled = false;
            loop {
                match wsl_action(wsl_ready(), enabled) {
                    WslAction::Ready => break,
                    WslAction::Enable => {
                        log("WSL is not enabled yet: asking for administrator rights to enable it");
                        save_resume(c)?; // before the UAC prompt: the installer may restart Windows itself
                        let code = run_elevated(&wsl_exe(), "--install --no-distribution").inspect_err(|_| clear_resume())?;
                        let restart = enable_result(code).inspect_err(|_| clear_resume())?;
                        log(&format!("wsl --install finished (exit code {code})"));
                        enabled = true;
                        if restart {
                            setup::update(shared, |run| run.phase = "restart".into());
                            return Ok(());
                        }
                    }
                    WslAction::Restart => {
                        setup::update(shared, |run| {
                            run.set_step("wsl", "running", "restart");
                            run.phase = "restart".into();
                        });
                        return Ok(());
                    }
                }
            }
            clear_resume();
            let _ = wsl_capture(&["--set-default-version", "2"], None);
            step("wsl", "done", "");

            // ---- the distribution
            step("distro", "running", "");
            let (_, list) = wsl_capture(&["-l", "-q"], None);
            if !parse_distros(&list).iter().any(|d| d == DISTRO) {
                log(&format!("installing {DISTRO} (a download of about 500 MB)"));
                let code = setup::run_child(shared, wsl(&["--install", "-d", DISTRO, "--no-launch"]), None, false)?;
                let (_, list) = wsl_capture(&["-l", "-q"], None);
                if code != Some(0) || !parse_distros(&list).iter().any(|d| d == DISTRO) {
                    return fail("distro", format!("could not install {DISTRO}; install it from the Microsoft Store and try again"), &list);
                }
            }
            // a distribution left over from WSL 1 cannot run systemd
            let (_, verbose) = wsl_capture(&["-l", "-v"], None);
            if parse_list_verbose(&verbose).iter().any(|d| d.name == DISTRO && d.version == 1) {
                log(&format!("converting {DISTRO} to WSL 2"));
                let _ = setup::run_child(shared, wsl(&["--set-version", DISTRO, "2"]), None, false)?;
            }
            step("distro", "done", "");

            // ---- user, sudo, systemd
            step("prepare", "running", "");
            let (ok, out) = wsl_capture(&["-d", DISTRO, "-u", "root", "--exec", "bash", "-s"], Some(prepare_script().as_bytes()));
            if !ok {
                return fail("prepare", "could not prepare the Linux user inside WSL".into(), &out);
            }
            let _ = wsl_capture(&["--terminate", DISTRO], None); // wsl.conf (systemd, default user) applies on the next start
            std::thread::sleep(std::time::Duration::from_secs(3));
            // offline bundle next to the app (install.sh + package in <app dir>\server)
            let local = crate::updater::exe_path()
                .and_then(|e| e.parent().map(|d| d.join("server")))
                .filter(|d| d.join("install.sh").is_file() && d.join("witbox-linux-x86_64.tar.gz").is_file())
                .and_then(|d| to_wsl_path(&d.to_string_lossy()));
            let run_sh = run_script(&crate::sidecar::release_base(), local.as_deref(), &c.install_args(LINUX_DIR));
            for (name, data) in [("bootstrap.sh", setup::BOOTSTRAP.replace("\r\n", "\n")), ("run.sh", run_sh)] {
                let target = format!("{STAGE}/{name}");
                let (ok, out) = wsl_capture(&["-d", DISTRO, "-u", LINUX_USER, "--exec", "dd", &format!("of={target}"), "status=none"], Some(data.as_bytes()));
                if !ok {
                    return fail("prepare", format!("could not write {target} inside WSL"), &out);
                }
            }
            step("prepare", "done", "");

            // ---- the Linux installer, relayed
            let code = setup::run_child(shared, wsl(&["-d", DISTRO, "-u", LINUX_USER, "--cd", "~", "--exec", "sh", &format!("{STAGE}/run.sh")]), None, true)?;
            let mut failed = false;
            setup::update(shared, |run| {
                if code != Some(0) || run.steps.iter().any(|s| s.state == "failed") {
                    run.finish(code.or(Some(1)));
                    failed = true;
                }
            });
            if failed {
                return Ok(());
            }
            {
                let mut cfg = app::lock(&shared.cfg);
                cfg.server_distro = Some(DISTRO.to_string());
                cfg.save();
            }
            keep_distro_alive(DISTRO);
        }
        if c.wants_app() {
            step("app", "running", "");
            let notes = setup::install_app_native(Path::new(&c.dir))?;
            for n in &notes {
                log(n);
            }
            step("app", "done", "");
        }
        setup::update(shared, |run| run.finish(Some(0)));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utf16(s: &str, bom: bool) -> Vec<u8> {
        let mut out = if bom { vec![0xff, 0xfe] } else { Vec::new() };
        out.extend(s.encode_utf16().flat_map(u16::to_le_bytes));
        out
    }

    #[test]
    fn wsl_output_decoding() {
        // what wsl.exe prints by default: UTF-16LE without a BOM, CRLF
        assert_eq!(decode_output(&utf16("Ubuntu-24.04\r\ndocker-desktop\r\n", false)), "Ubuntu-24.04\ndocker-desktop\n");
        assert_eq!(decode_output(&utf16("Ubuntu\r\n", true)), "Ubuntu\n");
        // localized (Hebrew) UTF-16: few NULs per character pair, still UTF-16 because of the ASCII parts
        let he = "גירסת ברירת מחדל: 2\r\n";
        assert_eq!(decode_output(&utf16(he, false)), he.replace('\r', ""));
        // WSL_UTF8=1, and output of Linux programs: UTF-8, also with a BOM
        assert_eq!(decode_output("Ubuntu-24.04\r\n".as_bytes()), "Ubuntu-24.04\n");
        assert_eq!(decode_output("\u{feff}שלום\n".as_bytes()), "שלום\n");
        assert_eq!(decode_output(b"@@WB {\"type\":\"log\",\"text\":\"x\"}\n"), "@@WB {\"type\":\"log\",\"text\":\"x\"}\n");
        // read line by line: the chunk after a UTF-16 newline starts with its orphaned high byte
        let stream = utf16("one\r\nשתיים\r\n", false);
        let cut = stream.iter().position(|b| *b == b'\n').unwrap() + 1;
        assert_eq!(decode_output(&stream[..cut]), "one");
        assert_eq!(decode_output(&stream[cut..]), "שתיים\n");
        // garbage never panics
        assert!(!decode_output(&[0xff, 0xfe, 0x41]).contains('\0'));
        assert_eq!(decode_output(&[]), "");
        assert_eq!(decode_output(&[0x80, 0x41]), "\u{fffd}A");
    }

    #[test]
    fn distro_lists() {
        let quiet = decode_output(&utf16("Ubuntu-24.04\r\nUbuntu\r\n\r\n", false));
        assert_eq!(parse_distros(&quiet), ["Ubuntu-24.04", "Ubuntu"]);
        // "no distributions" is a sentence, not a name
        assert!(parse_distros("Windows Subsystem for Linux has no installed distributions.\nUse 'wsl.exe --list --online' …\n").is_empty());
        let verbose = "  NAME            STATE           VERSION\n* Ubuntu-24.04    Running         2\n  Debian          Stopped         1\n";
        let rows = parse_list_verbose(verbose);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0], DistroInfo { name: "Ubuntu-24.04".into(), running: true, version: 2, default: true });
        assert_eq!(rows[1], DistroInfo { name: "Debian".into(), running: false, version: 1, default: false });
        // a localized header is not a row
        assert!(parse_list_verbose("  שם      מצב     גירסה\n").is_empty());
    }

    #[test]
    fn wsl_state_machine() {
        assert_eq!(wsl_action(true, false), WslAction::Ready);
        assert_eq!(wsl_action(true, true), WslAction::Ready, "enabled and usable at once: no restart");
        assert_eq!(wsl_action(false, false), WslAction::Enable);
        assert_eq!(wsl_action(false, true), WslAction::Restart, "never asks for administrator rights twice in one run");
        assert_eq!(enable_result(0), Ok(false));
        assert_eq!(enable_result(3010), Ok(true));
        assert!(enable_result(1223).unwrap_err().contains("declined"));
        assert!(enable_result(1).unwrap_err().contains("exit code 1"));
    }

    #[test]
    fn resume_state() {
        let choices = Choices { what: "all".into(), dir: "C:\\Users\\me\\AppData\\Local\\Programs\\WitBox".into(), lang: "he".into(), net: "builtin".into(), pc: "containers".into(), voice: true };
        let state = Resume { version: "1.20.0".into(), choices: choices.clone(), saved_at: 1_000_000 };
        let back: Resume = serde_json::from_str(&serde_json::to_string(&state).unwrap()).unwrap();
        assert_eq!(back, state);
        assert!(back.usable(1_000_000 + 600, "1.20.0"));
        assert!(!back.usable(1_000_000 + 3 * 24 * 3600, "1.20.0"), "stale");
        assert!(!back.usable(1_000_000 + 600, "1.21.0"), "another version of the app");
        assert!(serde_json::from_str::<Resume>("{\"version\":1}").is_err());
        assert_eq!(runonce_command("C:\\Program Files\\WitBox\\WitBox.exe"), "\"C:\\Program Files\\WitBox\\WitBox.exe\" --setup --resume");
    }

    #[test]
    fn paths_and_scripts() {
        assert_eq!(to_wsl_path("C:\\Users\\Me\\App Data\\WitBox\\server").as_deref(), Some("/mnt/c/Users/Me/App Data/WitBox/server"));
        assert_eq!(to_wsl_path("D:\\").as_deref(), Some("/mnt/d"));
        assert_eq!(to_wsl_path("\\\\server\\share"), None);
        assert_eq!(to_wsl_path("relative"), None);
        let args = vec!["--all".to_string(), "--dir".into(), "/opt/witbox".into(), "--lang".into(), "he".into()];
        let script = run_script("https://github.com/avitwil/WitBox/releases/download/v1.20.0", Some("/mnt/c/it's here"), &args);
        assert_eq!(
            script,
            "#!/bin/sh\nexec sh /home/witbox/witbox-setup/bootstrap.sh /home/witbox/witbox-setup 'https://github.com/avitwil/WitBox/releases/download/v1.20.0' '/mnt/c/it'\\''s here' -- '--all' '--dir' '/opt/witbox' '--lang' 'he'\n"
        );
        assert!(!script.contains('\r'));
        let prep = prepare_script();
        assert!(prep.contains("useradd -m -s /bin/bash -G sudo witbox") && prep.contains("systemd=true") && prep.contains("default=witbox"));
        assert!(!prep.contains('\r'));
    }
}
