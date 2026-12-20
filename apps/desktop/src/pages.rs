//! Built-in pages (loading, "server unreachable", "server URL" settings), rendered with
//! `load_html`. They talk to the native side with private `_…` bridge commands that are
//! only accepted while one of these pages is showing.

use serde_json::json;

use base64::Engine;

use crate::app::{CREDIT, SERVER_URL_EXAMPLE};

pub enum Page<'a> {
    Loading,
    /// Waiting for the built-in connection; the string is a status line.
    Connecting(&'a str),
    /// Server unreachable; the string is a technical detail line.
    Error(&'a str),
    /// Server URL editor; `can_cancel` = there is a working page to go back to.
    Settings,
    /// First run: connect to an existing server, or install one on this computer.
    Welcome,
    /// The built-in connection needs a sign-in: link (+ QR code) and a live status line.
    NetLogin { auth_url: &'a str, status: &'a str },
}

/// What the pages need to know about the app besides the page itself.
pub struct Ctx<'a> {
    pub server_url: &'a str,
    /// "auto" | "system" | "builtin"
    pub net_mode: &'a str,
    /// The sidecar binary is installed (next to the app or downloaded).
    pub net_available: bool,
}

const TEMPLATE: &str = r##"<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>WitBox</title>
<style>
:root{--bg:#0B0B0C;--panel:#151517;--line:#2a2a2e;--text:#ECEAE6;--muted:#9a9790;--accent:#D97757;--accent-ink:#1a0e09}
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{background:var(--bg);color:var(--text);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif;
display:flex;align-items:center;justify-content:center;padding:24px;-webkit-user-select:none;user-select:none}
main{width:100%;max-width:440px;text-align:center}
.logo{width:84px;height:84px;margin:0 auto 20px;border-radius:20px;background:#101011;border:1px solid var(--line);
display:flex;align-items:center;justify-content:center;overflow:hidden}
.logo img{width:100%;height:100%;display:block}
.credit{margin-top:28px;font-size:12px;color:#77746e}
input::placeholder{color:#6b6862}
h1{font-size:22px;font-weight:650;margin:0 0 8px;letter-spacing:-.01em;text-wrap:balance}
p{margin:0 0 6px;color:var(--muted);text-wrap:pretty}
.detail{font:12px/1.5 ui-monospace,"Cascadia Mono",Consolas,monospace;color:#77746e;margin-top:12px;overflow-wrap:anywhere;min-height:18px}
.detail.bad{color:#e58a6c}
form{margin:22px 0 0;text-align:left}
label{display:block;font-size:12px;color:var(--muted);margin:0 0 6px 2px}
input{width:100%;padding:11px 12px;border-radius:10px;border:1px solid var(--line);background:var(--panel);color:var(--text);
font:14px ui-monospace,"Cascadia Mono",Consolas,monospace;outline:none;-webkit-user-select:text;user-select:text}
input:focus{border-color:var(--accent)}
.row{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:22px}
button{font:inherit;font-weight:600;padding:10px 18px;border-radius:10px;border:1px solid var(--line);background:var(--panel);
color:var(--text);cursor:pointer}
button:hover{border-color:#44444a}
button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
button.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
button.primary:hover{filter:brightness(1.07)}
button.link{background:none;border-color:transparent;color:var(--muted);font-weight:500}
.modes{margin:16px 0 0;text-align:left;display:grid;gap:8px}
.modes label{display:flex;gap:10px;align-items:flex-start;margin:0;padding:10px 12px;border:1px solid var(--line);border-radius:10px;
background:var(--panel);font-size:13px;color:var(--text);cursor:pointer}
.modes label:has(input:checked){border-color:var(--accent)}
.modes input{width:auto;margin:3px 0 0;accent-color:var(--accent)}
.modes small{display:block;color:var(--muted);font-size:12px}
.qr{width:168px;height:168px;margin:18px auto 0;border-radius:12px;overflow:hidden;background:#fff}
.qr svg{display:block;width:100%;height:100%}
.bar{height:6px;border-radius:3px;background:var(--line);margin:18px auto 0;max-width:260px;overflow:hidden}
.bar i{display:block;height:100%;width:0;background:var(--accent);transition:width .2s}
.spin{width:26px;height:26px;margin:22px auto 0;border-radius:50%;border:3px solid var(--line);border-top-color:var(--accent);
animation:r .9s linear infinite}
@keyframes r{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.spin{animation-duration:3s}}
[hidden]{display:none!important}
</style></head><body><main>
<div class="logo"><img alt="" src="data:image/png;base64,/*ICON*/"></div>
<h1 id="h"></h1><p id="p"></p>
<div id="spin" class="spin" hidden></div>
<form id="f" hidden><label for="url">Server address</label>
<input id="url" type="text" inputmode="url" spellcheck="false" autocomplete="off" autocapitalize="off">
<div class="modes" id="modes">
<label><input type="radio" name="m" value="auto"><span>Automatic<small>This computer&#8217;s Tailscale when it is connected, otherwise WitBox&#8217;s built-in connection.</small></span></label>
<label><input type="radio" name="m" value="system"><span>Use this computer&#8217;s Tailscale<small>Tailscale is installed and signed in on this computer.</small></span></label>
<label><input type="radio" name="m" value="builtin"><span>Built-in connection<small>WitBox joins your Tailscale network by itself. Nothing is installed on this computer.</small></span></label>
</div></form>
<div id="qr" class="qr" hidden></div>
<div id="bar" class="bar" hidden><i></i></div>
<div id="detail" class="detail"></div>
<div class="row" id="row"></div>
<div class="credit" id="credit"></div>
</main><script>
var D = /*DATA*/;
// pageKey: this page's own key, filled in when it is shown (main.rs `load_local`); the app takes `_…` commands only with it
function send(cmd, args){ window.ipc.postMessage(JSON.stringify({id: 1, cmd: cmd, args: args || {}, pageKey: "/*PAGEKEY*/"})); }
var $ = function(id){ return document.getElementById(id); };
window.cbNative = {
  resolve: function(id, res){ if (res && res.error){ $("detail").textContent = res.error; $("detail").className = "detail bad"; } },
  emit: function(){}
};
function btn(label, cls, fn){ var b = document.createElement("button"); b.type = "button"; b.textContent = label;
  if (cls) b.className = cls; b.onclick = fn; $("row").appendChild(b); return b; }
$("credit").textContent = D.credit;
function detail(text, bad){ $("detail").textContent = text || ""; $("detail").className = bad ? "detail bad" : "detail"; }
function copy(text){ var t = document.createElement("textarea"); t.value = text; document.body.appendChild(t); t.select();
  try { document.execCommand("copy"); } catch (e) {} t.remove(); }
// live updates from the native side while the page stays up
window.wbPage = { update: function(u){
  if ("detail" in u) detail(u.detail, u.bad);
  if ("progress" in u) { $("bar").hidden = false; $("bar").firstChild.style.width = u.progress + "%"; }
  if ("authUrl" in u) { D.authUrl = u.authUrl; }
  if ("qr" in u) { $("qr").innerHTML = u.qr; $("qr").hidden = !u.qr; }
}};
if (D.mode === "loading" || D.mode === "connecting") {
  $("h").textContent = "Connecting…"; $("p").textContent = D.url; $("spin").hidden = false; detail(D.detail);
  if (D.mode === "connecting") btn("Change server", "link", function(){ send("_changeServer"); });
} else if (D.mode === "error") {
  $("h").textContent = "Can’t reach WitBox";
  $("p").textContent = (D.netMode === "builtin" ? "The built-in connection could not reach " : "Is Tailscale connected? The server at ") + D.url + (D.netMode === "builtin" ? "." : " did not answer.");
  detail(D.detail);
  btn("Retry", "primary", function(){ send("_retry"); }).focus();
  if (D.netMode !== "builtin" && D.netAvailable) btn("Use the built-in connection", "", function(){ send("_useBuiltin"); });
  if (D.netMode !== "system" && !D.netAvailable) var dl = btn("Download the built-in connection (≈23 MB)", "", function(){
    dl.disabled = true; detail("Downloading…"); send("_downloadNet"); });
  btn("Change server", "", function(){ send("_changeServer"); });
} else if (D.mode === "welcome") {
  $("h").textContent = "Welcome to WitBox";
  $("p").textContent = "WitBox is your own team of AI bots, running on a server that belongs to you.";
  btn("Connect to an existing server", "primary", function(){ send("_changeServer"); }).focus();
  btn("Install a server on this computer", "", function(){ send("_openSetup"); });
} else if (D.mode === "netlogin") {
  $("h").textContent = "Sign in to your Tailscale network";
  $("p").textContent = "WitBox connects with its own built-in Tailscale connection; nothing is installed on this computer. Sign in once with the same Tailscale account as your server (or scan the code with your phone).";
  window.wbPage.update({qr: D.qr, detail: D.detail});
  btn("Open the sign-in page", "primary", function(){ send("_openLogin"); }).focus();
  btn("Copy the link", "", function(){ copy(D.authUrl); detail("Link copied"); });
  btn("Change server", "link", function(){ send("_changeServer"); });
} else {
  $("h").textContent = D.url ? "Server address" : "Connect to your server";
  $("p").textContent = "WitBox runs on your own server and is reachable only over your Tailscale network. Enter your server\u2019s address.";
  $("f").hidden = false; $("url").value = D.url; $("url").placeholder = D.example;
  var radios = document.getElementsByName("m");
  for (var i = 0; i < radios.length; i++) radios[i].checked = radios[i].value === D.netMode;
  var save = function(){ var m = "auto"; for (var i = 0; i < radios.length; i++) if (radios[i].checked) m = radios[i].value;
    send("_saveServer", {url: $("url").value, netMode: m}); };
  $("f").onsubmit = function(e){ e.preventDefault(); save(); };
  btn("Save & connect", "primary", save);
  btn(D.url ? "Cancel" : "Back", "link", function(){ send("_cancel"); });
  $("url").focus(); $("url").select();
}
</script></body></html>
"##;

pub fn render(page: Page<'_>, ctx: &Ctx<'_>) -> String {
    let (mode, detail, auth_url) = match page {
        Page::Loading => ("loading", "", ""),
        Page::Connecting(d) => ("connecting", d, ""),
        Page::Error(d) => ("error", d, ""),
        Page::Settings => ("settings", "", ""),
        Page::Welcome => ("welcome", "", ""),
        Page::NetLogin { auth_url, status } => ("netlogin", status, auth_url),
    };
    let data = json!({
        "mode": mode,
        "url": ctx.server_url,
        "detail": detail,
        "authUrl": auth_url,
        "qr": if auth_url.is_empty() { String::new() } else { crate::qr::svg(auth_url) },
        "netMode": ctx.net_mode,
        "netAvailable": ctx.net_available,
        "example": SERVER_URL_EXAMPLE,
        "credit": CREDIT,
    });
    TEMPLATE.replace("/*ICON*/", &icon_base64()).replace("/*DATA*/", &script_json(&data))
}

/// JSON that is safe inside a `<script>` element (never lets data close it).
pub fn script_json(data: &serde_json::Value) -> String {
    data.to_string().replace("</", "<\\/")
}

pub fn icon_base64() -> String {
    base64::engine::general_purpose::STANDARD.encode(include_bytes!("../assets/icon-64.png"))
}

/// The "WitBox Setup" window (see setup.rs); `data` = platform, defaults, pre-flight, auto.
pub fn render_setup(data: &serde_json::Value) -> String {
    include_str!("setup.html")
        .replace("/*ICON*/", &icon_base64())
        .replace("/*DATA*/", &script_json(data))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_cannot_close_the_script() {
        let ctx = Ctx { server_url: "https://x</script><script>alert(1)//", net_mode: "auto", net_available: false };
        let html = render(Page::Error("</script>"), &ctx);
        assert_eq!(html.matches("</script>").count(), 1);
        let html = render(Page::NetLogin { auth_url: "https://login.tailscale.com/a/abc", status: "" }, &ctx);
        assert!(html.contains("<svg") && html.contains("netlogin"));
        assert_eq!(render_setup(&json!({"x": "</script>"})).matches("</script>").count(), 1);
    }

    /// `WITBOX_DUMP_DIR=<dir> cargo test -- --ignored dump_setup_html`: the Setup window's
    /// HTML as a file, for tests/setup-screens.sh (screenshots in a headless browser).
    #[test]
    #[ignore = "writes a file; used by tests/setup-screens.sh"]
    fn dump_setup_html() {
        let dir = std::path::PathBuf::from(std::env::var("WITBOX_DUMP_DIR").expect("WITBOX_DUMP_DIR"));
        let data = json!({
            "platform": "linux", "lang": "en", "credit": CREDIT, "preset": {"what": "all"},
            "defaults": {"app": "/home/dana/.local/opt/witbox", "server": "/opt/witbox", "all": "/opt/witbox"},
            "preflight": {"platform": "linux", "kvm": true, "podman": true, "ramGb": 16, "diskGb": 350, "recommendPc": "vm", "reason": "kvm-ok", "canElevate": true},
            "qrSample": crate::qr::svg("https://claude.ai/oauth/authorize?code=true&client_id=fake-0000"),
        });
        std::fs::write(dir.join("setup.html"), render_setup(&data)).unwrap();
        let ctx = Ctx { server_url: "https://witbox.tail1234.ts.net", net_mode: "auto", net_available: true };
        let none = Ctx { server_url: "", net_mode: "auto", net_available: false };
        let missing = Ctx { net_available: false, ..Ctx { server_url: ctx.server_url, net_mode: "auto", net_available: false } };
        for (name, html) in [
            ("page-welcome", render(Page::Welcome, &none)),
            ("page-settings", render(Page::Settings, &ctx)),
            ("page-netlogin", render(Page::NetLogin { auth_url: "https://login.tailscale.com/a/1a2b3c4d5e6f", status: "Waiting for you to sign in…" }, &ctx)),
            ("page-connecting", render(Page::Connecting("On your network; reaching the server…"), &ctx)),
            ("page-error", render(Page::Error("cannot resolve witbox.tail1234.ts.net: failed to lookup address information"), &missing)),
        ] {
            std::fs::write(dir.join(format!("{name}.html")), html).unwrap();
        }
    }
}
