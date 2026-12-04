# WitBox — client app contract (Android / Windows / Linux)

WitBox is a self-hosted multi-bot agent system (Grok-Bot-like) running on the user's Kali
machine. The server serves a responsive web UI (phone / tablet / desktop layouts) and is reachable
**only over Tailscale** at:

    DEFAULT_SERVER_URL = (none — the user enters the address of their own server on first run, e.g. https://my-server.my-tailnet.ts.net)

(HTTPS with a valid Let's Encrypt cert from `tailscale serve`; MagicDNS name; tailnet IP 100.108.194.41.)
The native apps are thin shells: a full-window WebView that loads the server URL, plus native
services the web page cannot do itself. Server URL must be user-editable (first-run / settings
screen, persisted), defaulting to DEFAULT_SERVER_URL. If the server is unreachable show a friendly
native/HTML error page ("Is Tailscale connected?") with Retry and "Change server" buttons.

App name: **WitBox**. Package / id: `net.witbox.app`. Accent colour #D97757 on near-black
#0B0B0C. Icon: `assets/icon.svg` (+ pre-rendered PNGs in the same folder).

## 1. WebView shell
- Load `SERVER_URL/` . Enable JS, DOM storage, media (mic/camera permission grant for that origin),
  file upload (`<input type=file>`), file downloads (links with `download` attr or
  `Content-Disposition: attachment` → save to Downloads and tell the user), fullscreen video.
- External links (other origins) open in the system browser.
- Append ` WitBoxApp/<version> (<platform>)` to the User-Agent. platform ∈ android|windows|linux.
- Deep link: a notification tap opens `SERVER_URL/#/bot/<botId>`.
- **Desktop, built-in connection (1.20).** When the computer has no Tailscale of its own, the desktop app reaches
  the server through its own tailnet node (`witbox-net client`, a sidecar process; see `net/README.md`) and loads
  the UI from a loopback address instead: `location.origin` is then `http://127.0.0.1:<port>` (a secure context;
  the port is kept from one launch to the next, so localStorage survives). The server still sees the real host:
  `Host`, `Origin` and `Referer` are rewritten to the server's address, and the identity headers are those of the
  app's node. The page must therefore build URLs relative to `location` (never from a stored server address), and
  `getServerUrl` keeps returning the configured address (for display), not the origin. Connection mode is chosen
  on the native "server address" screen: Automatic (this computer's Tailscale, else built-in) / this computer's
  Tailscale / built-in. A link to the configured server address itself makes the app reconnect and open that path.

## 2. JS ⇄ native bridge
Web → native: one async message channel carrying a JSON string
`{"id": <number>, "cmd": "<name>", "args": {...}}`:
- Android: `window.WitBoxNative.postMessage(jsonString)` (`@JavascriptInterface`)
- Desktop (wry): `window.ipc.postMessage(jsonString)`

Native → web (evaluate JS in the page):
- reply:  `window.cbNative && window.cbNative.resolve(<id>, <resultObject>)`
  (on failure the result object is `{"error": "message"}`)
- event:  `window.cbNative && window.cbNative.emit("<event>", <dataObject>)`

Commands (every platform must answer every command; unsupported → `{"error":"unsupported"}`):

| cmd | args | result |
|---|---|---|
| `getDeviceInfo` | – | `{deviceId, name, platform, appVersion, controlAvailable:boolean, controlEnabled:boolean}` — deviceId is a random UUID persisted on first run; name = device/host name; controlAvailable = this build can be remote-controlled; controlEnabled = prerequisites satisfied (Android: accessibility service on) |
| `getPermissions` | – | `{ "<botId>": "always" | "ask" | "never", ... }` (missing ⇒ `never`) |
| `setPermission` | `{botId, level}` | `{ok:true}` — persisted locally on the device only |
| `openControlSetup` | – | Android: open Accessibility settings. Desktop: `{ok:true}` no-op |
| `startListening` | `{lang}` e.g. `he-IL` | `{ok:true}`; then events `speechPartial {text}`, `speechFinal {text}`, `speechEnd {}`, `speechError {message}` (Android SpeechRecognizer). Desktop: unsupported |
| `stopListening` | – | `{ok:true}` |
| `speak` | `{text, lang}` | `{ok:true}`; event `speakEnd {}` when finished (Android TextToSpeech). Desktop: unsupported |
| `stopSpeaking` | – | `{ok:true}` |
| `getServerUrl` | – | `{url}` |
| `changeServer` | – | opens the native "server URL" screen/dialog |
| `updateApp` | `{url, sha256, version, size}` | The app replaces itself with the file the server serves (`<server>/downloads/<file for this platform>`; any other origin is refused). `{ok:true}` at once, or `{error}`: `permission` (Android opened "Install unknown apps" for WitBox — the user allows it and taps again), `readonly` (desktop: the folder of the executable is not writable), `busy`, `foreign url`. Then events `updateProgress {phase:"download", pct}` → `{phase:"verify"}` → `{phase:"install"}` (Android; the process ends when the system replaces the app) or `{phase:"restart"}` (desktop; the app comes back by itself), or `updateError {message}`. The file is checked before anything is replaced: SHA-256, and on Android the package name and signing certificate, on desktop the executable format. |
| `getWatchInfo` | – | Android only: `{connected, name, version, hasApp}`; `version` is null for a watch app from before 1.14 |
| `updateWatch` | `{url, sha256, version, size}` | Android only: downloads `WitBox-wear.apk` from the server and sends it to the watch over Bluetooth; the watch checks hash, package and signature and installs it. Events `watchUpdateProgress {phase:"download"|"send"|"install"|"confirm"|"done", pct}` (`confirm` = the user has to open WitBox on the watch and approve), `watchUpdateError {message}` |

`getDeviceInfo` also returns `canSelfUpdate` (false when the desktop executable sits in a folder the user cannot write to) and, on Android, `edition: "standard" | "full"`.
Desktop (1.20): `getDeviceInfo` adds `netMode: "system" | "builtin"` (how the app reaches the server right now: this computer's Tailscale, or the built-in connection) and `netAvailable: boolean` (the built-in connection's binary is installed next to the app or was downloaded).
`updateApp` on desktop accepts an optional `net: {url, sha256, size}` — the server's build of the built-in connection, `<origin>/downloads/witbox-net-linux-x86_64` or `…/witbox-net-windows-x64.exe` (take `sha256`/`size` from `apps` of `/api/update`). The app replaces its sidecar too when one is installed and its hash differs; both files are downloaded and verified before either is replaced, and `updateProgress.pct` covers both. In built-in mode "the server" for the origin check is the loopback origin, so `new URL("/downloads/<file>", location).href` is the right URL in both modes.
| Command (desktop, 1.20) | Args | Result |
|---|---|---|
| `setServerUrl` | `{url}` | Only for the first-run wizard of a server that WitBox Setup installed on this computer (the app opened the wizard's `http://127.0.0.1:…/setup?t=…` itself; any other page gets `{error:"unsupported"}`). Saves where the server is reachable from now on (`https://witbox.<tailnet>.ts.net`), `{ok:true}` or `{error:"invalid url"}`. Afterwards navigate to that address (or call `changeServer`): the app connects to it the normal way. |
The page learns what to install from `GET /api/update` → `{current, latest, available, canInstall, why, phase, pct, error, notes, apps: {"<file>": {sha256, size}}}`; `POST /api/update {action: "check" | "install"}` checks GitHub or updates the server itself.

## 3. Notifications channel (native, must work with the UI closed / in background)
WebSocket: `wss://<host>/ws/notify?deviceId=<id>&name=<name>&platform=<platform>`
Server → client JSON text frames:
`{"type":"notification","id":"...","botId":"...","botName":"...","title":"...","body":"...","url":"/#/bot/<botId>","priority":"high"|"normal"}`
and `{"type":"ping"}` every 25 s (reply `{"type":"pong"}`). Reconnect with backoff (2s→60s) forever.
Show an OS notification (Android: notification channel "WitBox alerts", high importance,
POST_NOTIFICATIONS runtime permission, foreground service with a low-priority persistent
"WitBox connected" notification so the socket survives; start on boot. Desktop: native toast +
tray icon; app keeps running in tray when the window is closed, tray menu Open / Quit).
Tapping opens the app at `url`.

## 4. Device-control agent (bots controlling THIS device)
WebSocket: `wss://<host>/ws/device?deviceId=<id>&name=<name>&platform=<platform>`
(same reconnect policy; may be the same connection logic as §3 but it is a separate socket.)

Server → device: `{"type":"request","id":"<rid>","botId":"...","botName":"...","action":{...}}`
Device → server: `{"type":"response","id":"<rid>","ok":true,"result":{...}}` or
`{"type":"response","id":"<rid>","ok":false,"error":"denied"|"not_enabled"|"<message>"}`
Also `{"type":"ping"}` / `{"type":"pong"}` as above.

**Permission gate (enforced on the device, never on the server):** per botId level
- `never` (default) → respond `denied` immediately
- `always` → execute
- `ask` → show a native modal dialog "‹botName› wants to control this device" with
  **Allow once (5 min)** / **Always allow** / **Deny**; "Allow once" grants a 5-minute window for
  that bot; no answer in 60 s ⇒ denied.
While a bot is controlling the device show a visible indicator (Android: ongoing notification
"‹botName› is controlling this device — tap to stop"; desktop: tray tooltip/notification), and a
"Stop" action that revokes the current window and sets that bot to `ask`.

Actions (coordinates are in pixels of the returned screenshot):
- `{"type":"screenshot"}` → result `{image:"<base64 JPEG, quality ~70, longest side ≤ 1568 px>", width, height}`
  (width/height = size of the encoded image; the agent maps coordinates back to real screen pixels)
- `{"type":"click","x":..,"y":..,"button":"left"|"right"|"middle","double":false}`
- `{"type":"move","x":..,"y":..}`
- `{"type":"drag","x1":..,"y1":..,"x2":..,"y2":..}`
- `{"type":"scroll","x":..,"y":..,"dx":0,"dy":-3}` (dy<0 = scroll up, in wheel notches)
- `{"type":"type","text":"..."}` (unicode text)
- `{"type":"key","keys":"ctrl+c"}` (xdotool-style names: ctrl alt shift super, Return, Tab, Escape, BackSpace, Delete, Up/Down/Left/Right, Home, End, Page_Up, Page_Down, F1..F12, single chars)
- Android only: `{"type":"tap","x","y"}`, `{"type":"swipe","x1","y1","x2","y2","ms":300}`,
  `{"type":"global","name":"back"|"home"|"recents"|"notifications"}`, `{"type":"open_app","package":"..."}`;
  on Android `click` = tap, `drag` = swipe, `type` = set text on focused node (ACTION_SET_TEXT / paste),
  `key` with Return = IME enter action if possible.
Every non-screenshot action returns `{ok:true}`.
- Android full edition, screen as text (accessibility service): `{"type":"read_screen"}` → `{app, width, height, elements, screen}`
  where `screen` is one line per visible element: `[x,y] role[ tappable]: text` (coordinates in screenshot pixels);
  `{"type":"click_text","text":"...","index":0}` taps the n-th visible element containing the text.
- Android full edition, direct tools (no accessibility service needed). Each tool has its own switch on the device
  (off by default) plus its Android permission; errors `tool_off: ...` / `permission_missing: ...`:
  `capabilities` → `{tools_on, tools_off, screen_control, hide_codes}` ·
  `sms_list {limit, box: inbox|sent|all, from, query, since_hours, unread}` · `sms_send {to, text}` ·
  `call_log {limit, kind: all|missed|incoming|outgoing, since_hours}` · `call {number}` · `contacts {query, limit}` ·
  `notifications {limit, app, query, since_hours}` (other apps' notifications, kept in memory only) ·
  `notification_reply {key, text}` (key = `reply_key` of a listed notification) · `calendar {days, back_days, limit}` · `location`.
  Messages that look like verification codes are replaced by a placeholder unless the user switched that off on the device.
  The server shows an approval card in chat before every `sms_send`, `call` and `notification_reply`.
  Bridge commands for the settings page: `getDeviceInfo` adds `tools: {name: {on, granted}}` and `hideCodes`;
  `setTool {name, on}` and `setHideCodes {hide}` (raising is confirmed in a native dialog); event `toolsChanged`.
Android implementation: AccessibilityService (`takeScreenshot` API 30+, `dispatchGesture`,
`performGlobalAction`). Desktop: native screen capture + input injection (Windows: GDI/SendInput;
Linux: X11).

## 4b. Home-screen widgets and the watch (Android)
Server (`server/mobile.mjs`):
- `GET /api/mobile/summary` → `{version, lang, user, mainId, unread, bots:[{id,name,title,main,status,unread,lastActivity,last,color,path,eye,gaze}], suggestions:[…], widgets:[{id,title,size,botId,bot,v,updated}]}`.
  `path` is the bot's face as an SVG path in a 100×100 box, so native code draws it without knowing the shapes.
- `POST /api/mobile/ask {botId,text,voice?,from:"phone"|"watch"}` → `{id}`; `GET /api/mobile/reply?id=&wait=25000`
  long-polls → `{done,text,error?,status,approval?}`; `POST /api/mobile/stop {botId}`.
- `/ws/notify` also carries `{"type":"changed"}` (throttled) when the dashboard, the bots or a status changed: the
  app then fetches the summary again and redraws its widgets.
Bridge: `pinWidget {kind:"dash"|"talk"|"board", botId?, widgetId?}` asks the launcher to place a widget;
`getDeviceInfo` adds `widgets: true`.
Watch (`apps/android/wear`, same applicationId and signing key as the phone app) talks only to the phone app over the
Wearable Data Layer; the phone advertises capability `witbox_phone` and answers in `WearBridge`:
`/witbox/summary` → `/witbox/summary {lang,bots:[…]}` or `{error:"no_server"|"unreachable"}`;
`/witbox/ask {req,botId,text}` → `/witbox/reply {req,done,text,error?,approval?,status}` (progress frames, then
`done:true`); the final `/witbox/reply` frame may carry `cards` (a short list of native items taken from the answer's interface block: title, stat, kv, progress, item, note, bars, button with `say`; see `server/witui.mjs`); `/witbox/stop {botId}`; `/witbox/say {req, text}` → the text spoken by the server's voice (`POST /api/tts {text, compact:true}`, which returns Ogg/Opus instead of WAV), sent as a file on the channel `/witbox/voice/<req>`, or the message `/witbox/voice {req, error}` when there is none (the watch then uses its own voice).

## 5. Deliverables (put final binaries in `downloads/`)
- Android: `WitBox.apk` — debug-signed or self-signed release, minSdk 26, targetSdk 34/35, installable on
  Samsung S24 (phone) and Tab S9 Ultra (tablet; allow all orientations, resizable, the web UI is responsive).
- Wear OS: `WitBox-wear.apk` — minSdk 30, not standalone (needs the phone app).
- Windows: `WitBox-windows-x64.exe` — single portable exe, no installer, no runtime deps beyond the
  WebView2 runtime that ships with Windows 10/11.
- Linux: `witbox-linux-x86_64` — single binary for Kali/Debian (may dynamically link libwebkit2gtk-4.1 / gtk3,
  which Kali ships by default; nothing else).
- Built-in connection for the desktop apps (1.20): `witbox-net-linux-x86_64` and `witbox-net-windows-x64.exe`
  (`net/build.sh`), published in the release and under `<server>/downloads/` next to the app binaries. The app
  looks for it next to its own executable, then in its data directory (where "Download the built-in connection"
  puts it after checking it against the release's `SHA256SUMS`).
- WitBox Setup (1.20): `witbox --setup [--server|--app] [--lang he|en]` opens the graphical installer inside the
  desktop app (app only / server only / both). It runs `install.sh --progress-json` (Linux; inside WSL2 on
  Windows) and renders its progress; the protocol is documented at the top of `apps/desktop/src/setup.rs`.
Source lives in `apps/<android|desktop>/`.
