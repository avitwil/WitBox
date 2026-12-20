//! WitBox desktop client (Windows x64 / Linux x86_64).
//!
//! A thin native shell around the WitBox web UI: full-window WebView, JS⇄native bridge,
//! tray icon, native notifications (`/ws/notify`) and the device-control agent
//! (`/ws/device`) with its on-device permission gate. See docs/CLIENT_CONTRACT.md.

#![cfg_attr(windows, windows_subsystem = "windows")]

mod app;
mod control;
mod dialog;
mod net;
mod notify;
mod pages;
mod platform;
mod qr;
mod release_key;
mod screen;
mod setup;
mod setup_win;
mod sidecar;
mod updater;
#[cfg(target_os = "linux")]
mod webkit_ext;
#[cfg(windows)]
mod webview2_ext;

use std::{
    path::PathBuf,
    sync::{atomic::Ordering, Arc},
    time::Instant,
};

use serde_json::{json, Value};
use tao::{
    dpi::LogicalSize,
    event::{Event, StartCause, WindowEvent},
    event_loop::{ControlFlow, EventLoop, EventLoopBuilder},
    window::{Fullscreen, Window, WindowBuilder},
};
use tray_icon::{
    menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem},
    MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent,
};
use wry::{NewWindowResponse, PermissionKind, PermissionResponse, WebContext, WebView, WebViewBuilder};

use app::{
    level_rank, lock, normalize_server_url, Config, ControlStatus, Link, Shared, UserEvent, APP_NAME,
    PLATFORM, VERSION,
};
use notify::{Notifier, Target};
use pages::Page;

static ICON_PNG: &[u8] = include_bytes!("../assets/icon-64.png");

// ---------------------------------------------------------------------------------------
// navigation policy

pub enum NavDecision {
    /// Load inside the app.
    Allow,
    /// Hand over to the system browser / mail client.
    External,
    Block,
    /// The configured server's own address while the app reaches it another way (built-in
    /// connection, local first-run wizard): reconnect and open this path there.
    Home(String),
}

fn same_origin(url: &url::Url, server_url: &str) -> bool {
    url::Url::parse(server_url)
        .map(|s| s.origin() == url.origin())
        .unwrap_or(false)
}

/// Only the configured server origin (and the built-in pages) live inside the WebView.
pub fn nav_decision(url: &str, server_url: &str) -> NavDecision {
    let Ok(u) = url::Url::parse(url) else {
        return NavDecision::Block;
    };
    match u.scheme() {
        "about" | "data" | "blob" => NavDecision::Allow,
        "http" | "https" => {
            if same_origin(&u, server_url) {
                NavDecision::Allow
            } else {
                NavDecision::External
            }
        }
        "mailto" | "tel" => NavDecision::External,
        _ => NavDecision::Block,
    }
}

/// The policy for the current connection: `nav_decision` against where the app actually
/// talks to (`Shared::base_url`), plus the way back to the configured server.
pub fn decide(shared: &Shared, url: &str) -> NavDecision {
    let base = shared.base_url();
    match nav_decision(url, &base) {
        NavDecision::External => {
            let server = shared.server_url();
            match url::Url::parse(url) {
                Ok(u) if server != base && same_origin(&u, &server) => {
                    let mut path = u.path().to_string();
                    if let Some(q) = u.query() {
                        path = format!("{path}?{q}");
                    }
                    if let Some(f) = u.fragment() {
                        path = format!("{path}#{f}");
                    }
                    NavDecision::Home(path)
                }
                _ => NavDecision::External,
            }
        }
        d => d,
    }
}

/// URL reported for pages rendered with `load_html`.
fn is_builtin_page_url(url: &str) -> bool {
    url.is_empty() || url.starts_with("about:") || url.starts_with("data:")
}

/// The app shell: the server's own pages, the only ones that talk to the bridge and the only ones the main view
/// shows ("/" with its #routes, the first-run "/setup"; under the server's base path). Everything else on the
/// origin — artifacts, widgets, files (`/api/**`) — may be content a bot wrote: as the top page it would get the
/// bridge (and on WebKitGTK the bridge sees the top page's address, not the sender's).
fn is_app_shell(url: &str, base: &str) -> bool {
    let (Ok(u), Ok(b)) = (url::Url::parse(url), url::Url::parse(base)) else { return false };
    if !matches!(u.scheme(), "http" | "https") || u.origin() != b.origin() {
        return false;
    }
    let rest = u.path().strip_prefix(b.path().trim_end_matches('/')).unwrap_or("-");
    matches!(rest, "" | "/" | "/index.html" | "/setup" | "/setup/")
}

// ---------------------------------------------------------------------------------------
// UI state

struct Ui {
    window: Window,
    webview: WebView,
    /// A built-in page (loading / error / settings) is showing instead of the server UI.
    local_page: bool,
    /// Which built-in page ("netlogin", "connecting", "setup", …), for in-place updates.
    local_kind: &'static str,
    /// Deep-link path to open once the connection is up.
    pending_path: Option<String>,
    fullscreen: bool,
}

/// `witbox --setup …`
#[derive(Default, Clone)]
struct SetupArgs {
    open: bool,
    /// "app" | "server" | "all" preselected (`--server`, `--app`).
    preset: Option<&'static str>,
    lang: Option<String>,
    /// Continue after the restart that enabling WSL needed (Windows).
    resume: bool,
    /// Tests only: `--auto <json>` drives the window (choices, then start) and can end the
    /// process when the run is over.
    auto: Option<Value>,
}

struct Tray {
    icon: TrayIcon,
    status: MenuItem,
    stop: MenuItem,
}

struct State {
    shared: Arc<Shared>,
    ui: Option<Ui>,
    tray: Option<Tray>,
    notifier: Option<Notifier>,
    last_active: Option<String>,
    /// Bumped on every `go_home`; a connection result with an older value is ignored.
    conn_gen: u64,
    /// Waiting for the built-in connection to come up for this `conn_gen`.
    net_wait: Option<u64>,
    setup: SetupArgs,
    setup_exit_armed: bool,
    /// The key the server page was handed for the bridge (see `handle_ipc`); `None` until it asks.
    bridge_key: Option<String>,
    bridge_key_in_use: bool,
    /// The key of the built-in page that is showing (see `load_local`); empty before the first one.
    page_key: String,
}

fn decode_icon() -> (Vec<u8>, u32, u32) {
    let img = image::load_from_memory(ICON_PNG)
        .expect("embedded icon")
        .to_rgba8();
    let (w, h) = img.dimensions();
    (img.into_raw(), w, h)
}

/// The user's Downloads folder (XDG user dir / known folder), else ~/Downloads.
fn downloads_dir() -> Option<PathBuf> {
    dirs::download_dir().or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
}

fn unique_path(dir: &std::path::Path, file_name: &std::ffi::OsStr) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let p = std::path::Path::new(file_name);
    let stem = p.file_stem().unwrap_or(file_name).to_string_lossy().into_owned();
    let ext = p
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    (1..10_000)
        .map(|i| dir.join(format!("{stem} ({i}){ext}")))
        .find(|c| !c.exists())
        .unwrap_or(candidate)
}

fn render_page(shared: &Shared, page: Page<'_>) -> String {
    let (server_url, net_mode) = (shared.server_url(), shared.net_mode());
    pages::render(page, &pages::Ctx { server_url: &server_url, net_mode: &net_mode, net_available: sidecar::find_binary().is_some() })
}

fn create_ui(
    event_loop: &EventLoop<UserEvent>,
    shared: &Arc<Shared>,
    start_hidden: bool,
    setup: bool,
) -> Result<Ui, String> {
    let (rgba, w, h) = decode_icon();
    let window_icon = tao::window::Icon::from_rgba(rgba, w, h).ok();
    let window = WindowBuilder::new()
        .with_title(if setup { "WitBox Setup" } else { APP_NAME })
        .with_inner_size(if setup { LogicalSize::new(980.0, 720.0) } else { LogicalSize::new(1180.0, 800.0) })
        .with_min_inner_size(LogicalSize::new(360.0, 520.0))
        .with_window_icon(window_icon)
        .with_theme(Some(tao::window::Theme::Dark))
        .with_background_color((11, 11, 12, 255))
        .with_visible(!start_hidden)
        .build(event_loop)
        .map_err(|e| format!("cannot create the window: {e}"))?;

    // Persistent web profile (cookies, localStorage) in the user's data dir. The context
    // must outlive the WebView, which lives until the process exits.
    let profile = app::data_dir().join(if cfg!(windows) { "WebView2" } else { "webkit" });
    let _ = std::fs::create_dir_all(&profile);
    let context: &'static mut WebContext = Box::leak(Box::new(WebContext::new(Some(profile))));

    let mut builder = WebViewBuilder::new_with_web_context(context)
        .with_html(render_page(shared, Page::Loading))
        .with_background_color((11, 11, 12, 255))
        .with_autoplay(true)
        .with_clipboard(true);

    // web → native bridge
    let s = shared.clone();
    builder = builder.with_ipc_handler(move |req| {
        s.send(UserEvent::Ipc(req.body().clone(), req.uri().to_string()));
    });

    // window.open / target=_blank: never open a second in-app window. The main view takes only the app shell: a
    // widget or artifact frame (they may open windows) must not make itself, or other bot content, the top page.
    // Anything else on the server opens in the system browser (when the browser can reach it) or not at all.
    let s = shared.clone();
    builder = builder.with_new_window_req_handler(move |url, _features| {
        match decide(&s, &url) {
            NavDecision::Allow if url.starts_with("http") && is_app_shell(&url, &s.base_url()) => s.send(UserEvent::Navigate(url)),
            NavDecision::Allow if url.starts_with("http") && matches!(s.link(), Link::Direct) => platform::open_external(&url),
            NavDecision::Allow if url.starts_with("http") => log!("webview: not opening {url} in the app (not a page of the app)"),
            NavDecision::External => platform::open_external(&url),
            NavDecision::Home(path) => s.send(UserEvent::Reconnect(path)),
            _ => {}
        }
        NewWindowResponse::Deny
    });

    // Microphone / camera for the server page (voice input). Only the server origin and
    // the built-in pages are ever loaded as top-level documents.
    builder = builder.with_permission_handler(|kind| match kind {
        PermissionKind::Microphone | PermissionKind::Camera => PermissionResponse::Allow,
        _ => PermissionResponse::Default,
    });

    // Downloads go to the user's Downloads folder, then a notification is shown.
    builder = builder.with_download_started_handler(|_url, path| {
        if let Some(dir) = downloads_dir() {
            let _ = std::fs::create_dir_all(&dir);
            if path.parent() != Some(dir.as_path()) {
                let name = path
                    .file_name()
                    .map(|n| n.to_os_string())
                    .unwrap_or_else(|| "download".into());
                *path = unique_path(&dir, &name);
            }
        }
        true
    });
    let s = shared.clone();
    builder = builder.with_download_completed_handler(move |_url, path, ok| {
        s.send(UserEvent::Downloaded { path, ok });
    });

    // External links → system browser. (WebView2 raises this for the main frame only; on
    // Linux webkit_ext installs a frame-aware policy handler instead.)
    #[cfg(windows)]
    {
        let s = shared.clone();
        builder = builder.with_navigation_handler(move |url| {
            match decide(&s, &url) {
                NavDecision::Allow => true,
                NavDecision::External => {
                    platform::open_external(&url);
                    false
                }
                NavDecision::Home(path) => {
                    s.send(UserEvent::Reconnect(path));
                    false
                }
                NavDecision::Block => false,
            }
        });
    }

    #[cfg(target_os = "linux")]
    let webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        let vbox = window.default_vbox().ok_or("window has no GTK container")?;
        builder.build_gtk(vbox)
    };
    #[cfg(windows)]
    let webview = builder.build(&window);
    let webview = webview.map_err(|e| {
        if cfg!(windows) {
            format!(
                "Cannot start the Microsoft Edge WebView2 runtime ({e}).\n\n\
                 It ships with Windows 10/11; if it was removed, install the \"WebView2 \
                 Evergreen Runtime\" from Microsoft and start WitBox again."
            )
        } else {
            format!("cannot create the WebKitGTK web view: {e}")
        }
    })?;

    #[cfg(target_os = "linux")]
    webkit_ext::setup(&webview, shared.clone());
    #[cfg(windows)]
    if let Err(e) = webview2_ext::setup(&webview, shared.clone()) {
        log!("webview: optional WebView2 setup failed: {e}");
    }

    Ok(Ui {
        window,
        webview,
        local_page: true,
        local_kind: "loading",
        pending_path: None,
        fullscreen: false,
    })
}

/// libayatana-appindicator / libappindicator is loaded at runtime by the tray crate, which
/// panics if neither exists; check first and run without a tray in that case.
#[cfg(target_os = "linux")]
fn tray_supported() -> bool {
    [
        "libayatana-appindicator3.so.1",
        "libappindicator3.so.1",
        "libayatana-appindicator3.so",
        "libappindicator3.so",
    ]
    .iter()
    .any(|name| unsafe { libloading::Library::new(name).is_ok() })
}
#[cfg(windows)]
fn tray_supported() -> bool {
    true
}

impl State {
    fn init_tray(&mut self) {
        if !tray_supported() {
            log!("tray: no appindicator library found; running without a tray icon");
            return;
        }
        let status = MenuItem::with_id("status", APP_NAME, false, None);
        let open = MenuItem::with_id("open", "Open WitBox", true, None);
        let reload = MenuItem::with_id("reload", "Reload", true, None);
        let server = MenuItem::with_id("server", "Change server…", true, None);
        let stop = MenuItem::with_id("stop", "Stop bot control", false, None);
        let quit = MenuItem::with_id("quit", "Quit", true, None);
        let about = MenuItem::with_id("about", app::CREDIT, false, None);
        let menu = Menu::new();
        let has_ui = self.ui.is_some();
        let mut res = menu
            .append(&status)
            .and_then(|_| menu.append(&PredefinedMenuItem::separator()))
            .and_then(|_| menu.append(&open));
        if has_ui {
            res = res
                .and_then(|_| menu.append(&reload))
                .and_then(|_| menu.append(&server));
        }
        res = res
            .and_then(|_| menu.append(&PredefinedMenuItem::separator()))
            .and_then(|_| menu.append(&stop))
            .and_then(|_| menu.append(&PredefinedMenuItem::separator()))
            .and_then(|_| menu.append(&about))
            .and_then(|_| menu.append(&quit));
        if let Err(e) = res {
            log!("tray: cannot build the menu: {e}");
        }

        let (rgba, w, h) = decode_icon();
        let mut builder = TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_tooltip(APP_NAME)
            .with_menu_on_left_click(false);
        if let Ok(icon) = tray_icon::Icon::from_rgba(rgba, w, h) {
            builder = builder.with_icon(icon);
        }
        #[cfg(target_os = "linux")]
        {
            // appindicator loads the icon from a file; keep it in our own data dir
            builder = builder.with_temp_dir_path(app::data_dir().join("tray"));
            let _ = std::fs::create_dir_all(app::data_dir().join("tray"));
        }
        match builder.build() {
            Ok(icon) => {
                let s = self.shared.clone();
                MenuEvent::set_event_handler(Some(move |e: MenuEvent| {
                    s.send(UserEvent::Menu(e.id.0.clone()));
                }));
                let s = self.shared.clone();
                TrayIconEvent::set_event_handler(Some(move |e: TrayIconEvent| match e {
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                    | TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } => s.send(UserEvent::TrayClick),
                    _ => {}
                }));
                self.tray = Some(Tray { icon, status, stop });
            }
            Err(e) => log!("tray: cannot create the tray icon: {e}"),
        }
    }

    fn notify(&self, title: &str, body: &str, target: Target, urgent: bool) {
        if let Some(n) = &self.notifier {
            n.show(title, body, target, urgent);
        }
    }

    fn show_window(&mut self) {
        match &self.ui {
            Some(ui) => {
                ui.window.set_visible(true);
                ui.window.set_minimized(false);
                ui.window.set_focus();
            }
            // headless agent mode: "open" means the web UI in the browser
            None if self.shared.has_server() => platform::open_external(&self.shared.server_url()),
            None => log!("no server configured; start WitBox without --no-ui once to set it"),
        }
    }

    fn hide_window(&mut self) {
        if let Some(ui) = &self.ui {
            if self.tray.is_some() {
                ui.window.set_visible(false);
            } else {
                // without a tray there would be no way back, so only minimize
                ui.window.set_minimized(true);
            }
        }
    }

    fn show_local(&mut self, page: Page<'_>) {
        let kind = match page {
            Page::Loading => "loading",
            Page::Connecting(_) => "connecting",
            Page::Error(_) => "error",
            Page::Settings => "settings",
            Page::Welcome => "welcome",
            Page::NetLogin { .. } => "netlogin",
        };
        let html = render_page(&self.shared, page);
        self.load_local(kind, &html);
    }

    fn load_local(&mut self, kind: &'static str, html: &str) {
        // A fresh key for every built-in page, written into the page itself: its private `_…` commands carry it.
        // The address the bridge sees is no proof (WebKitGTK reports the top page's address at the moment the
        // message is handled, which turns "about:blank" as soon as `load_html` starts, while the page it replaces
        // still runs and can still send).
        self.page_key = uuid::Uuid::new_v4().simple().to_string();
        let html = html.replace("/*PAGEKEY*/", &self.page_key);
        if self.ui.is_none() && kind == "error" {
            // agent mode has no "Retry" button: try again by itself
            let (shared, gen) = (self.shared.clone(), self.conn_gen);
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(30));
                shared.send(UserEvent::RetryConnect { gen });
            });
        }
        if let Some(ui) = &mut self.ui {
            ui.local_page = true;
            ui.local_kind = kind;
            if let Err(e) = ui.webview.load_html(&html) {
                log!("webview: cannot show built-in page: {e}");
            }
        }
    }

    /// Changes the built-in page that is showing without reloading it.
    fn update_local(&self, data: Value) {
        self.eval(&format!("window.wbPage && window.wbPage.update({})", pages::script_json(&data)));
    }

    /// (Re)connect and load the server UI, optionally at a deep-link path such as
    /// "/#/bot/<id>". Strategy (see `Config::net_mode`): the configured URL directly (this
    /// computer's Tailscale) with a short timeout; if that fails and the built-in
    /// connection is installed, through it. Works without a window too (`--no-ui`): the
    /// native sockets follow `Shared::base_url`.
    fn go_home(&mut self, path: Option<String>) {
        self.conn_gen += 1;
        self.net_wait = None;
        let gen = self.conn_gen;
        // deep links (notifications, links to the configured server) open pages of the app only
        let base = self.shared.base_url();
        let path = path.filter(|p| {
            let ok = is_app_shell(&format!("{base}{p}"), &base);
            if !ok {
                log!("webview: not opening {p:?} in the app (not a page of the app)");
            }
            ok
        });
        if let Some(ui) = &mut self.ui {
            ui.pending_path = path;
        }
        if matches!(self.shared.link(), Link::Local { .. }) {
            self.shared.set_link(Link::Direct);
        }
        if !self.shared.has_server() {
            // first run: nothing to connect to yet
            self.show_local(Page::Welcome);
            return;
        }
        self.show_local(Page::Loading);
        let shared = self.shared.clone();
        let url = shared.server_url();
        let mode = shared.net_mode();
        std::thread::spawn(move || {
            let mut detail = String::new();
            if mode != "builtin" {
                let timeout = std::time::Duration::from_secs(if mode == "system" { 6 } else { 3 });
                match probe_with_deadline(url, timeout) {
                    Ok(()) => return shared.send(UserEvent::Probe { gen, ok: true, detail }),
                    Err(e) if mode == "system" || sidecar::find_binary().is_none() => {
                        return shared.send(UserEvent::Probe { gen, ok: false, detail: e });
                    }
                    Err(e) => detail = e,
                }
            }
            match sidecar::ensure(&shared) {
                Ok(()) => shared.send(UserEvent::NetStarted { gen }),
                Err(e) => {
                    let detail = if detail.is_empty() { e } else { format!("{detail}; {e}") };
                    shared.send(UserEvent::Probe { gen, ok: false, detail });
                }
            }
        });
    }

    /// The built-in connection reported a state while we wait for it (or while connected).
    fn on_net(&mut self, st: sidecar::Status) {
        let builtin = matches!(self.shared.link(), Link::Builtin { .. });
        if self.net_wait.is_none() {
            // connected through it: only losing it matters
            if builtin && matches!(st.state.as_str(), "exited" | "needs-login" | "error") {
                log!("net: the built-in connection is {}; reconnecting", st.state);
                self.shared.set_link(Link::Direct);
                self.go_home(None);
            }
            return;
        }
        match st.state.as_str() {
            "running" if st.reachable && !st.addr.is_empty() => {
                self.net_wait = None;
                log!("net: connected through the built-in connection ({})", st.addr);
                let base_path = url::Url::parse(&self.shared.server_url())
                    .map(|u| u.path().trim_end_matches('/').to_string())
                    .unwrap_or_default();
                let path = self.ui.as_mut().and_then(|ui| ui.pending_path.take()).unwrap_or_else(|| "/".to_string());
                let enter = sidecar::enter_url(&st.addr, &st.token, &base_path, &path);
                self.shared.set_link(Link::Builtin { addr: st.addr, token: st.token });
                if let Some(ui) = &mut self.ui {
                    ui.local_page = false;
                    if let Err(e) = ui.webview.load_url(&enter) {
                        log!("webview: load_url failed: {e}");
                    }
                }
            }
            "needs-login" => {
                let status = if st.auth_url.is_empty() { "Preparing the sign-in link…" } else { "Waiting for you to sign in…" };
                if self.ui.is_none() {
                    if !st.auth_url.is_empty() {
                        log!("net: sign in to your Tailscale network to connect this app: {}", st.auth_url);
                        self.notify("WitBox needs a sign-in", "Start WitBox with its window once to connect it to your Tailscale network.", Target::Show, false);
                    }
                } else if self.ui.as_ref().is_some_and(|ui| ui.local_page && ui.local_kind == "netlogin") {
                    self.update_local(json!({"authUrl": st.auth_url, "qr": qr::svg(&st.auth_url), "detail": status}));
                } else {
                    self.show_local(Page::NetLogin { auth_url: &st.auth_url, status });
                }
            }
            "error" | "exited" => {
                self.net_wait = None;
                let detail = if st.error.is_empty() { "the built-in connection stopped".to_string() } else { st.error };
                self.show_local(Page::Error(&detail));
            }
            _ => {
                let status = if st.backend_state == "NeedsMachineAuth" {
                    "Waiting for this device to be approved in the Tailscale admin console…".to_string()
                } else if st.state == "running" && !st.target_error.is_empty() {
                    format!("On your network; reaching the server… ({})", st.target_error)
                } else if st.state == "running" {
                    "On your network; reaching the server…".to_string()
                } else {
                    "Starting the built-in connection…".to_string()
                };
                if self.ui.as_ref().is_some_and(|ui| ui.local_page && ui.local_kind == "connecting") {
                    self.update_local(json!({"detail": status}));
                } else {
                    self.show_local(Page::Connecting(&status));
                }
            }
        }
    }

    // ---- WitBox Setup -------------------------------------------------------------------

    fn show_setup(&mut self) {
        let args = self.setup.clone();
        let lang = args.lang.clone().unwrap_or_else(system_lang);
        let defaults = setup::default_dirs();
        let preset = args.preset.unwrap_or("all");
        #[cfg(windows)]
        if args.resume && setup::phase().is_empty() {
            if let Some(choices) = setup_win::load_resume() {
                log!("setup: continuing after the restart");
                setup::start(&self.shared, choices);
            }
        }
        let data = json!({
            "platform": PLATFORM,
            "lang": lang,
            "defaults": defaults,
            "preflight": setup::preflight(defaults[preset].as_str().unwrap_or("")),
            "credit": app::CREDIT,
            "preset": {"what": preset},
            "auto": args.auto,
            "state": setup::snapshot(),
        });
        if let Some(ui) = &self.ui {
            ui.window.set_title("WitBox Setup");
        }
        self.conn_gen += 1; // a pending connection attempt must not replace the window
        self.net_wait = None;
        self.load_local("setup", &pages::render_setup(&data));
        self.show_window();
    }

    /// The Setup window is done (or was closed): on to the first-run wizard of the new
    /// server, the server-address screen, or the normal start.
    fn leave_setup(&mut self, finished: bool) {
        if let Some(ui) = &self.ui {
            ui.window.set_title(APP_NAME);
        }
        let (url, setup_url) = if finished { setup::result() } else { Default::default() };
        let what = setup::choices().map(|c| c.what).unwrap_or_default();
        let was_done = setup::phase() == "done";
        setup::reset();
        if finished && was_done && what != "app" {
            if let Some(u) = normalize_server_url(&url) {
                self.shared.set_server_url(&u);
            }
            let origin = url::Url::parse(&setup_url)
                .ok()
                .filter(|_| setup::is_local_setup_url(&setup_url))
                .map(|u| u.origin().ascii_serialization());
            if let Some(origin) = origin {
                log!("setup: opening the first-run wizard at {origin}");
                self.conn_gen += 1;
                self.shared.set_link(Link::Local { base: origin });
                if let Some(ui) = &mut self.ui {
                    ui.local_page = false;
                    if let Err(e) = ui.webview.load_url(&setup_url) {
                        log!("webview: load_url failed: {e}");
                    }
                }
                return;
            }
        }
        if finished && !self.shared.has_server() {
            self.show_local(Page::Settings);
        } else {
            self.go_home(None);
        }
    }

    fn setup_ipc(&mut self, cmd: &str, args: &Value) -> Value {
        match cmd {
            "_setupPreflight" => setup::preflight(args["dir"].as_str().unwrap_or("")),
            "_setupPickFolder" => match self.ui.as_ref().and_then(|ui| pick_folder(&ui.window, args["current"].as_str().unwrap_or(""))) {
                Some(path) => json!({"path": path}),
                None => json!({"cancelled": true}),
            },
            "_setupStart" => match setup::Choices::from_json(args) {
                Ok(c) => setup::start(&self.shared, c),
                Err(e) => json!({"error": e}),
            },
            "_setupRetry" => match setup::choices() {
                Some(c) => setup::start(&self.shared, c),
                None => json!({"error": "nothing to retry"}),
            },
            "_setupCancel" => {
                setup::cancel();
                json!({"ok": true})
            }
            "_setupReset" => {
                setup::reset();
                self.shared.send(UserEvent::SetupChanged);
                json!({"ok": true})
            }
            "_setupLog" => json!({"log": setup::full_log()}),
            "_setupOpen" => {
                if let Some(url) = setup::pending_url() {
                    platform::open_external(&url);
                }
                json!({"ok": true})
            }
            "_setupReply" => json!({"ok": setup::reply(args["text"].as_str().unwrap_or(""))}),
            "_setupFinish" => {
                self.leave_setup(true);
                json!({"ok": true})
            }
            "_setupClose" => {
                self.leave_setup(false);
                json!({"ok": true})
            }
            #[cfg(windows)]
            "_setupRestartWindows" => {
                setup_win::restart_windows();
                json!({"ok": true})
            }
            _ => json!({"error": "unsupported"}),
        }
    }

    /// `--setup --auto {…,"exit":true}` (tests): end the process once the run is over.
    fn setup_auto_exit(&mut self, snapshot: &Value) {
        let Some(auto) = self.setup.auto.clone().filter(|a| a["exit"] == true) else { return };
        if self.setup_exit_armed || !matches!(snapshot["phase"].as_str(), Some("done" | "failed" | "terminal" | "restart")) {
            return;
        }
        self.setup_exit_armed = true;
        if let Some(path) = auto["result"].as_str() {
            let _ = std::fs::write(path, snapshot.to_string());
        }
        let linger = auto["linger"].as_u64().unwrap_or(1500);
        let finish = auto["finish"] == true;
        let shared = self.shared.clone();
        let page_key = self.page_key.clone(); // the Setup page's: taken only while that page is still showing
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(linger));
            if finish {
                // what the button on the last screen does, then a moment for the page to load
                shared.send(UserEvent::Ipc(json!({"id": 0, "cmd": "_setupFinish", "args": {}, "pageKey": page_key}).to_string(), String::new()));
                std::thread::sleep(std::time::Duration::from_millis(linger.max(2500)));
            }
            shared.send(UserEvent::Menu("quit".into()));
        });
    }

    /// Turns a notification / deep-link target into a full URL on the server origin.
    fn server_target(&self, path: &str) -> Option<String> {
        let server = self.shared.base_url();
        if server.is_empty() {
            return None;
        }
        if path.starts_with('/') && !path.starts_with("//") {
            return Some(format!("{server}{path}"));
        }
        let u = url::Url::parse(path).ok()?;
        (matches!(u.scheme(), "http" | "https") && same_origin(&u, &server)).then(|| path.to_string())
    }

    fn open_path(&mut self, path: &str) {
        let target = self.server_target(path);
        self.show_window();
        let Some(target) = target else { return };
        let server = self.shared.base_url();
        match &self.ui {
            Some(ui) if ui.local_page => {
                let rel = target.strip_prefix(&server).unwrap_or("/").to_string();
                self.go_home(Some(rel));
            }
            Some(_) if !is_app_shell(&target, &server) => log!("webview: not opening {target} in the app (not a page of the app)"),
            Some(ui) => {
                if let Err(e) = ui.webview.load_url(&target) {
                    log!("webview: cannot open {target}: {e}");
                }
            }
            None => platform::open_external(&target),
        }
    }

    fn eval(&self, js: &str) {
        if let Some(ui) = &self.ui {
            if let Err(e) = ui.webview.evaluate_script(js) {
                log!("webview: evaluate_script failed: {e}");
            }
        }
    }

    fn emit(&self, event: &str, data: Value) {
        if self.ui.as_ref().is_some_and(|ui| !ui.local_page) {
            self.eval(&format!(
                "window.cbNative && window.cbNative.emit({}, {})",
                Value::from(event),
                data
            ));
        }
    }

    fn permissions_json(&self) -> Value {
        json!(lock(&self.shared.cfg).permissions)
    }

    /// JS → native bridge (contract §2) plus the private commands of the built-in pages.
    fn handle_ipc(&mut self, body: &str, page_url: &str) {
        let Ok(msg) = serde_json::from_str::<Value>(body) else {
            log!("bridge: ignoring malformed message");
            return;
        };
        let id = msg["id"].clone();
        let cmd = msg["cmd"].as_str().unwrap_or("").to_string();
        let args = &msg["args"];

        // a built-in page: one is showing, and the message carries its key (see `load_local`)
        let local = self.ui.as_ref().is_some_and(|ui| ui.local_page)
            && is_builtin_page_url(page_url)
            && !self.page_key.is_empty()
            && msg["pageKey"].as_str() == Some(self.page_key.as_str());
        // the server page: the app shell of the server the app talks to, never other (bot-written) pages of it
        let from_server = is_app_shell(page_url, &self.shared.base_url());
        let in_setup = local && self.ui.as_ref().is_some_and(|ui| ui.local_kind == "setup");

        // The bridge can be reached from every frame of the page, and `page_url` is the top page's address. So the
        // server page itself gets a key: it is handed over by running script in the top page (which a frame inside
        // it — a widget, an artifact — cannot read), and once handed over, a command from the server page without
        // it is ignored. The built-in pages have no frames; a page of an older server never asks and is served as before.
        // Enforced from the hand-over itself: the app shell asks before its first command (ui.js), and a frame must
        // not get a window between the two.
        if cmd == "_hello" && from_server && !local {
            let key = self
                .bridge_key
                .get_or_insert_with(|| uuid::Uuid::new_v4().simple().to_string())
                .clone();
            self.bridge_key_in_use = true;
            self.eval(&format!(
                "window.cbNative && window.cbNative.key && window.cbNative.key({})",
                json!(key)
            ));
            self.resolve(&id, &json!({"ok": true}));
            return;
        }
        // (enforced from the hand-over above, and from the first command that carries the key)
        if from_server && !local {
            let has_key = self.bridge_key.as_deref().is_some_and(|k| msg["key"].as_str() == Some(k));
            if has_key {
                self.bridge_key_in_use = true;
            } else if self.bridge_key_in_use {
                log!("bridge: ignoring {cmd:?} without the page's key");
                return;
            }
        }

        let result: Option<Value> = if !(local || from_server) {
            log!("bridge: rejected {cmd:?} from untrusted page {page_url:?}");
            Some(json!({"error": "forbidden"}))
        } else if cmd == "setPermission" {
            // `None` = the reply is sent later (after a native confirmation)
            self.set_permission_cmd(id.clone(), args)
        } else if cmd.starts_with("_setup") {
            // the Setup window's private commands
            Some(if in_setup { self.setup_ipc(&cmd, args) } else { json!({"error": "forbidden"}) })
        } else {
            Some(match cmd.as_str() {
                "getDeviceInfo" => json!({
                    "deviceId": self.shared.device_id(),
                    "name": app::device_name(),
                    "platform": PLATFORM,
                    "appVersion": VERSION,
                    "controlAvailable": self.shared.control_available,
                    // desktop has no separate "enable" step (Android: accessibility service)
                    "controlEnabled": self.shared.control_available,
                    // false when the directory of the executable is not writable
                    "canSelfUpdate": updater::can_self_update(),
                    // how the app reaches the server right now: this computer's Tailscale, or
                    // the built-in connection (then `location.origin` is a loopback address)
                    "netMode": self.shared.net_mode_now(),
                    // the built-in connection is installed (updateApp can update it too)
                    "netAvailable": sidecar::find_binary().is_some(),
                }),
                // `{url, sha256, version, size}`: replace this executable with the server's
                // build and restart (events `updateProgress` / `updateError`). Server page only.
                "updateApp" if from_server && !local => updater::start(&self.shared, args),
                "getPermissions" => self.permissions_json(),
                "openControlSetup" => json!({"ok": true}),
                "startListening" | "speak" => json!({"error": "unsupported"}),
                "stopListening" | "stopSpeaking" => json!({"ok": true}),
                "getServerUrl" => json!({"url": self.shared.server_url()}),
                "changeServer" => {
                    self.show_local(Page::Settings);
                    json!({"ok": true})
                }
                // First-run wizard of a server that Setup installed on this computer: it
                // tells the app where the server will be reachable from now on.
                "setServerUrl" if from_server && matches!(self.shared.link(), Link::Local { .. }) => {
                    match normalize_server_url(args["url"].as_str().unwrap_or("")) {
                        Some(url) => {
                            log!("server URL set by the first-run wizard: {url}");
                            self.shared.set_server_url(&url);
                            json!({"ok": true})
                        }
                        None => json!({"error": "invalid url"}),
                    }
                }
                // ---- built-in pages only ----
                "_retry" | "_cancel" if local => {
                    self.go_home(None);
                    json!({"ok": true})
                }
                "_changeServer" if local => {
                    self.show_local(Page::Settings);
                    json!({"ok": true})
                }
                "_useBuiltin" if local => {
                    self.shared.set_net_mode("builtin");
                    self.go_home(None);
                    json!({"ok": true})
                }
                "_downloadNet" if local => {
                    sidecar::start_download(&self.shared);
                    json!({"ok": true})
                }
                // only ever the sign-in link the built-in connection reported
                "_openLogin" if local => {
                    if let Some(url) = sidecar::status().map(|s| s.auth_url).filter(|u| !u.is_empty()) {
                        platform::open_external(&url);
                    }
                    json!({"ok": true})
                }
                "_openSetup" if local => {
                    self.setup.open = true;
                    self.show_setup();
                    json!({"ok": true})
                }
                "_saveServer" if local => match normalize_server_url(args["url"].as_str().unwrap_or("")) {
                    Some(url) => {
                        if let Some(mode) = args["netMode"].as_str() {
                            self.shared.set_net_mode(mode);
                        }
                        if url != self.shared.server_url() {
                            log!("server URL changed to {url}");
                            // the WebSocket threads notice the new URL and reconnect
                            self.shared.set_server_url(&url);
                        }
                        self.go_home(None);
                        json!({"ok": true})
                    }
                    None => json!({"error": "Please enter a valid http(s) address, e.g. https://my-server.my-tailnet.ts.net"}),
                },
                _ => json!({"error": "unsupported"}),
            })
        };
        if let Some(result) = result {
            self.resolve(&id, &result);
        }
    }

    fn resolve(&self, id: &Value, result: &Value) {
        self.eval(&format!(
            "window.cbNative && window.cbNative.resolve({id}, {result})"
        ));
    }

    /// `setPermission {botId, level, botName?}`. Lowering applies at once; raising
    /// (never→ask, never→always, ask→always) needs a native confirmation first.
    fn set_permission_cmd(&mut self, id: Value, args: &Value) -> Option<Value> {
        let bot = args["botId"].as_str().unwrap_or("").to_string();
        let level = args["level"].as_str().unwrap_or("").to_string();
        if bot.is_empty() {
            return Some(json!({"error": "botId is required"}));
        }
        if !matches!(level.as_str(), "always" | "ask" | "never") {
            return Some(json!({"error": "level must be always, ask or never"}));
        }
        if level_rank(&level) <= level_rank(&self.shared.level(&bot)) {
            self.shared.set_permission(&bot, &level);
            return Some(json!({"ok": true}));
        }
        // Raising must be confirmed natively: the bridge cannot tell the server page from
        // (bot-generated) content framed inside it, so the page alone is not trusted here.
        if lock(&self.shared.raise_denied_until).is_some_and(|t| t > Instant::now()) {
            log!("bridge: raise of {bot:?} to {level} refused (cooldown after a refusal)");
            return Some(json!({"error": "denied"}));
        }
        if self.shared.confirm_busy.swap(true, Ordering::SeqCst) {
            log!("bridge: raise of {bot:?} to {level} refused (another confirmation is open)");
            return Some(json!({"error": "denied"}));
        }
        let name = args["botName"].as_str().unwrap_or("").to_string();
        log!("bridge: asking the user to confirm {bot:?} -> {level}");
        let shared = self.shared.clone();
        std::thread::spawn(move || {
            let allowed = dialog::confirm_raise(&shared, &name, &bot, &level);
            shared.send(UserEvent::RaiseDecided { id, bot_id: bot, level, allowed });
        });
        None
    }

    fn on_control_status(&mut self, st: ControlStatus) {
        let label = match &st.active {
            Some(bot) => format!("{bot} is controlling this device"),
            None => APP_NAME.to_string(),
        };
        if let Some(tray) = &self.tray {
            tray.status.set_text(&label);
            tray.stop.set_enabled(st.stoppable);
            let tip = match &st.active {
                Some(_) => format!("{APP_NAME} — {label}"),
                None => APP_NAME.to_string(),
            };
            let _ = tray.icon.set_tooltip(Some(tip));
        }
        if st.active != self.last_active {
            if let Some(bot) = &st.active {
                let how = if self.tray.is_some() {
                    "Use “Stop bot control” in the tray menu to revoke access."
                } else {
                    "Set the bot to “never” in WitBox to revoke access."
                };
                self.notify(&format!("{bot} is controlling this device"), how, Target::Show, true);
            }
            self.last_active = st.active;
        }
    }

    fn on_event(&mut self, ev: UserEvent, control_flow: &mut ControlFlow) {
        match ev {
            UserEvent::Ipc(body, url) => self.handle_ipc(&body, &url),
            UserEvent::ShowWindow | UserEvent::TrayClick => self.show_window(),
            UserEvent::OpenPath(path) => self.open_path(&path),
            UserEvent::Navigate(url) => {
                if let Some(ui) = &self.ui {
                    if !ui.local_page && matches!(decide(&self.shared, &url), NavDecision::Allow) && is_app_shell(&url, &self.shared.base_url()) {
                        let _ = ui.webview.load_url(&url);
                    }
                }
            }
            UserEvent::Notify { title, body, path, urgent } => {
                let target = path.map(Target::Path).unwrap_or(Target::Show);
                self.notify(&title, &body, target, urgent);
            }
            UserEvent::Prompt { prompt, reply } => {
                #[cfg(target_os = "linux")]
                dialog::show_gtk(prompt, reply);
                #[cfg(not(target_os = "linux"))]
                {
                    // Windows shows its dialogs on the worker thread and never sends this
                    drop((prompt, reply));
                }
            }
            UserEvent::RaiseDecided { id, bot_id, level, allowed } => {
                self.shared.confirm_busy.store(false, Ordering::SeqCst);
                log!("bridge: raise of {bot_id:?} to {level}: {}", if allowed { "confirmed" } else { "refused" });
                if allowed {
                    self.shared.set_permission(&bot_id, &level);
                    self.resolve(&id, &json!({"ok": true}));
                    self.emit("permissionsChanged", self.permissions_json());
                } else {
                    *lock(&self.shared.raise_denied_until) = Some(Instant::now() + app::RAISE_COOLDOWN);
                    self.resolve(&id, &json!({"error": "denied"}));
                }
            }
            UserEvent::ControlStatus(st) => self.on_control_status(st),
            UserEvent::PermissionsChanged => self.emit("permissionsChanged", self.permissions_json()),
            UserEvent::Probe { gen, ok, detail } => {
                if gen != self.conn_gen {
                    return; // superseded by a newer navigation
                }
                if ok {
                    self.shared.set_link(Link::Direct);
                    if sidecar::is_running() {
                        // this computer's Tailscale is back: the built-in connection can rest
                        std::thread::spawn(sidecar::stop);
                    }
                    let base = self.shared.base_url();
                    if let Some(ui) = &mut self.ui {
                        let path = ui.pending_path.take().unwrap_or_else(|| "/".to_string());
                        ui.local_page = false;
                        if let Err(e) = ui.webview.load_url(&format!("{base}{path}")) {
                            log!("webview: load_url failed: {e}");
                        }
                    }
                } else {
                    log!("server unreachable: {detail}");
                    self.show_local(Page::Error(&detail));
                }
            }
            UserEvent::NetStarted { gen } => {
                if gen != self.conn_gen {
                    return;
                }
                self.net_wait = Some(gen);
                if let Some(st) = sidecar::status() {
                    self.on_net(st);
                }
                // "on the network but the server does not answer" must not wait forever
                let shared = self.shared.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(40));
                    shared.send(UserEvent::NetTimeout { gen });
                });
            }
            UserEvent::NetTimeout { gen } => {
                if self.net_wait != Some(gen) {
                    return;
                }
                if let Some(st) = sidecar::status().filter(|st| st.state == "running" && !st.reachable) {
                    self.net_wait = None;
                    let detail = if st.target_error.is_empty() { "the server did not answer".to_string() } else { st.target_error };
                    log!("server unreachable through the built-in connection: {detail}");
                    self.show_local(Page::Error(&detail));
                }
            }
            UserEvent::Net(st) => self.on_net(st),
            UserEvent::NetDownload(res) => match res {
                Ok(pct) if pct <= 100 => self.update_local(json!({"progress": pct, "detail": format!("Downloading… {pct}%")})),
                Ok(_) => self.go_home(None),
                Err(e) => self.update_local(json!({"detail": e, "bad": true})),
            },
            UserEvent::Reconnect(path) => self.go_home(Some(path)),
            UserEvent::RetryConnect { gen } => {
                if gen == self.conn_gen {
                    self.go_home(None);
                }
            }
            UserEvent::ShowSetup => {
                self.setup.open = true;
                self.setup.resume = true;
                self.show_setup();
            }
            UserEvent::SetupChanged => {
                let snapshot = setup::snapshot();
                if self.ui.as_ref().is_some_and(|ui| ui.local_page && ui.local_kind == "setup") {
                    self.eval(&format!("window.wbSetup && window.wbSetup.state({})", pages::script_json(&snapshot)));
                }
                self.setup_auto_exit(&snapshot);
            }
            UserEvent::LocalCode(code) => {
                // Only the app's own page on the server does this, and only with a code the server itself named for
                // this app's key: a page the owner has not approved is refused by the server, and it is tried again.
                let at = self.ui.as_ref().and_then(|ui| ui.webview.url().ok()).unwrap_or_default();
                if code.bytes().all(|b| b.is_ascii_alphanumeric()) && is_app_shell(&at, &self.shared.base_url()) {
                    self.eval(&format!("fetch('/api/access/local',{{method:'POST',headers:{{'X-CB':'1','content-type':'application/json'}},body:JSON.stringify({{code:'{code}'}})}}).catch(()=>{{}})"));
                }
            }
            UserEvent::LoadFailed(detail) => {
                if self.ui.as_ref().is_some_and(|ui| !ui.local_page) {
                    self.show_local(Page::Error(&detail));
                }
            }
            UserEvent::Fullscreen(on) => {
                if let Some(ui) = &mut self.ui {
                    if ui.fullscreen != on {
                        ui.fullscreen = on;
                        ui.window
                            .set_fullscreen(on.then_some(Fullscreen::Borderless(None)));
                    }
                }
            }
            UserEvent::Downloaded { path, ok } => {
                let name = path
                    .as_ref()
                    .and_then(|p| p.file_name())
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "file".to_string());
                if ok {
                    let target = path
                        .as_ref()
                        .and_then(|p| p.parent())
                        .map(|d| Target::Folder(d.to_path_buf()))
                        .unwrap_or(Target::Show);
                    self.notify("Download complete", &format!("{name} saved to Downloads"), target, false);
                } else {
                    self.notify("Download failed", &name, Target::Show, false);
                }
            }
            UserEvent::UpdateEvent(event, data) => self.emit(event, data),
            UserEvent::UpdateReady(swapped) => {
                log!("update: restarting into {:?} ({})", swapped.version, swapped.exe.display());
                self.tray = None; // removes the tray icon
                match updater::restart(&swapped) {
                    // Windows: the new process waits for this one (single-instance lock)
                    Ok(()) => *control_flow = ControlFlow::Exit,
                    Err(e) => {
                        log!("update: {e}");
                        self.init_tray();
                        self.emit("updateError", json!({"message": e}));
                    }
                }
            }
            UserEvent::Menu(id) => match id.as_str() {
                "open" => self.show_window(),
                "reload" => {
                    self.show_window();
                    self.go_home(None);
                }
                "server" => {
                    self.show_window();
                    self.show_local(Page::Settings);
                }
                "stop" => self.shared.stop_control(),
                "quit" => {
                    log!("quit requested");
                    self.tray = None; // removes the tray icon
                    *control_flow = ControlFlow::Exit;
                }
                _ => {}
            },
        }
    }
}

fn probe_with_deadline(url: String, timeout: std::time::Duration) -> Result<(), String> {
    // the name lookup has no timeout of its own (and takes long without Tailscale's DNS)
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(net::probe(&url, timeout));
    });
    rx.recv_timeout(timeout + std::time::Duration::from_millis(500))
        .unwrap_or_else(|_| Err("no answer (name lookup timed out)".into()))
}

/// "he" when the system speaks Hebrew, else "en".
fn system_lang() -> String {
    let he = ["LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"]
        .iter()
        .filter_map(|k| std::env::var(k).ok())
        .find(|v| !v.is_empty())
        .is_some_and(|v| v.to_ascii_lowercase().starts_with("he"));
    if he { "he" } else { "en" }.to_string()
}

#[cfg(target_os = "linux")]
fn pick_folder(window: &Window, current: &str) -> Option<String> {
    use gtk::prelude::*;
    use tao::platform::unix::WindowExtUnix;
    let dialog = gtk::FileChooserNative::new(
        Some("WitBox"),
        Some(window.gtk_window()),
        gtk::FileChooserAction::SelectFolder,
        None,
        None,
    );
    let start = setup::existing_ancestor(std::path::Path::new(current));
    dialog.set_current_folder(start);
    let accepted = dialog.run() == gtk::ResponseType::Accept;
    let path = dialog.filename().filter(|_| accepted).map(|p| p.to_string_lossy().into_owned());
    dialog.destroy();
    path
}

#[cfg(windows)]
fn pick_folder(window: &Window, _current: &str) -> Option<String> {
    use tao::platform::windows::WindowExtWindows;
    setup_win::pick_folder(window.hwnd() as isize, "WitBox")
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let has = |flag: &str| args.iter().any(|a| a == flag);
    if has("--version") || has("-V") {
        println!("{APP_NAME} {VERSION} ({PLATFORM})");
        return;
    }
    if has("--help") || has("-h") {
        println!(
            "{APP_NAME} {VERSION}\n\nUsage: witbox [--hidden] [--no-ui] [--setup [--server|--app] [--lang he|en]]\n\n  \
             --hidden   start minimized to the tray\n  \
             --no-ui    agent only: tray, notifications and device control, no window\n  \
             --setup    open WitBox Setup: install the app and/or a server on this computer\n  \
             --version  print the version"
        );
        return;
    }
    let value_of = |flag: &str| args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned();
    let setup_args = SetupArgs {
        open: has("--setup"),
        preset: if has("--server") { Some("server") } else if has("--app") { Some("app") } else { None },
        lang: value_of("--lang").filter(|l| l == "he" || l == "en"),
        resume: has("--resume"),
        auto: value_of("--auto").and_then(|j| serde_json::from_str(&j).ok()),
    };
    let no_ui = has("--no-ui") && !setup_args.open;
    let start_hidden = has("--hidden") && !setup_args.open;

    app::init_log();
    log!("{APP_NAME} {VERSION} ({PLATFORM}) starting");

    // WebKitGTK's DMA-BUF renderer shows a blank window with the proprietary NVIDIA driver;
    // use the (slightly slower) fallback there unless the user decided otherwise.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none()
        && std::path::Path::new("/proc/driver/nvidia/version").exists()
    {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    // Started by the previous version after a self-update: it is still on its way out and
    // holds the single-instance lock (and, on Windows, its renamed executable).
    if let Some(pid) = args
        .iter()
        .position(|a| a == "--wait-pid")
        .and_then(|i| args.get(i + 1))
        .and_then(|p| p.parse::<u32>().ok())
    {
        platform::wait_for_exit(pid, std::time::Duration::from_secs(20));
    }

    {
        let proxy = std::sync::Mutex::new(proxy.clone());
        let first = platform::single_instance(setup_args.open, move |setup| {
            let _ = lock(&proxy).send_event(if setup { UserEvent::ShowSetup } else { UserEvent::ShowWindow });
        });
        if !first {
            log!("another instance is already running; asked it to show its window");
            return;
        }
    }

    updater::startup_cleanup();

    let cfg = Config::load();
    let control_available = screen::available();
    log!(
        "server {} · device {} · control available: {control_available}",
        if cfg.server_url.is_empty() { "(not configured)" } else { &cfg.server_url },
        cfg.device_id
    );
    let shared = Shared::new(cfg, proxy, control_available);

    let ui = if no_ui {
        None
    } else {
        match create_ui(&event_loop, &shared, start_hidden, setup_args.open) {
            Ok(ui) => Some(ui),
            Err(e) => platform::fatal(&e),
        }
    };

    net::spawn_notify(shared.clone());
    net::spawn_device(shared.clone());

    let mut state = State {
        shared,
        ui,
        tray: None,
        notifier: None,
        last_active: None,
        conn_gen: 0,
        net_wait: None,
        setup: setup_args,
        setup_exit_armed: false,
        bridge_key: None,
        bridge_key_in_use: false,
        page_key: String::new(),
    };
    #[cfg(windows)]
    if let Some(distro) = lock(&state.shared.cfg).server_distro.clone() {
        // a server that Setup installed inside WSL runs only while its distribution does
        std::thread::spawn(move || setup_win::keep_distro_alive(&distro));
    }

    event_loop.run(move |event, _target, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::NewEvents(StartCause::Init) => {
                state.init_tray();
                let notifier = Notifier::new(state.shared.clone());
                #[cfg(windows)]
                if let Some(tray) = &state.tray {
                    notifier.attach_tray(tray.icon.window_handle() as isize);
                }
                state.notifier = Some(notifier);
                if state.setup.open {
                    state.show_setup();
                } else {
                    state.go_home(None);
                }
                #[cfg(feature = "update-selftest")]
                if let Some(args) = std::env::var("WITBOX_SELFTEST_UPDATE")
                    .ok()
                    .and_then(|v| serde_json::from_str::<Value>(&v).ok())
                {
                    log!("selftest: updateApp -> {}", updater::start(&state.shared, &args));
                }
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => state.hide_window(),
            Event::UserEvent(ev) => state.on_event(ev, control_flow),
            // leaving for any reason: the built-in connection goes with the app (it also
            // stops by itself when this process dies, see sidecar.rs)
            Event::LoopDestroyed => sidecar::stop(),
            _ => {}
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Only the app shell talks to the bridge and becomes the main page; bot content on
    /// the same origin (artifacts, widgets, files) does not.
    #[test]
    fn only_the_app_shell_is_the_server_page() {
        let base = "https://box.tail1234.ts.net";
        for u in ["https://box.tail1234.ts.net", "https://box.tail1234.ts.net/", "https://box.tail1234.ts.net/#/bot/x",
                  "https://box.tail1234.ts.net/?lang=en#/settings", "https://box.tail1234.ts.net/index.html", "https://box.tail1234.ts.net/setup"] {
            assert!(is_app_shell(u, base), "{u}");
        }
        for u in ["https://box.tail1234.ts.net/api/bots/b/artifacts/a/raw", "https://box.tail1234.ts.net/api/bots/b/widgets/w/raw",
                  "https://box.tail1234.ts.net/api/bots/b/file?path=x.html", "https://box.tail1234.ts.net/downloads/x",
                  "http://box.tail1234.ts.net/", "https://box.tail1234.ts.net:444/", "https://evil.example/", "about:blank", "",
                  "data:text/html,x", "https://box.tail1234.ts.net/setup/../api/x/raw#"] {
            assert!(!is_app_shell(u, base), "{u}");
        }
        // a server under a base path; the built-in connection's loopback address
        assert!(is_app_shell("https://h.ts.net/witbox/#/x", "https://h.ts.net/witbox"));
        assert!(!is_app_shell("https://h.ts.net/witboxx/", "https://h.ts.net/witbox"));
        assert!(!is_app_shell("https://h.ts.net/", "https://h.ts.net/witbox"));
        assert!(is_app_shell("http://127.0.0.1:41234/", "http://127.0.0.1:41234"));
        assert!(!is_app_shell("http://127.0.0.1:41234/api/a/raw", "http://127.0.0.1:41234"));
    }

    /// Every built-in page carries the placeholder of its key in the command it sends (main.rs `load_local`).
    #[test]
    fn built_in_pages_send_their_key() {
        let ctx = pages::Ctx { server_url: "", net_mode: "auto", net_available: false };
        assert!(pages::render(Page::Settings, &ctx).contains(r#"pageKey: "/*PAGEKEY*/""#));
        assert!(pages::render_setup(&json!({})).contains(r#"pageKey: "/*PAGEKEY*/""#));
    }
}
