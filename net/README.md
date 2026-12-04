# witbox-net — the network sidecar

One small static Go binary that puts the WitBox server on the owner's Tailscale network **without system
Tailscale**. It embeds Tailscale's `tsnet` (a complete node in userspace: no root, no TUN device, no `tailscaled`),
serves HTTPS on the tailnet and reverse-proxies every request to the Node server's private unix socket, adding the
caller's verified identity — the same job `tailscale serve` does today.

```
phone / desktop ──tailnet (WireGuard)──> witbox-net ──unix socket (mode 600)──> Node server
                                          tsnet :443 TLS, WhoIs -> Tailscale-User-Login
```

Files: `main.go` (tsnet, status file, lifecycle), `proxy.go` (reverse proxy + identity headers), `proxy_test.go`
(unit tests), `internal/testbackend` + `e2e/` (real test against a local Headscale), `build.sh`, `env.sh`.

## Usage

```
witbox-net --dir data/net --socket data/server.sock --status-file data/net-status.json [--hostname witbox]
           [--authkey tskey-...] [--control-url https://headscale.example] [--http-fallback]
```

Every flag has an environment twin: `WITBOX_NET_DIR`, `_SOCKET`, `_STATUS_FILE`, `_HOSTNAME`, `_AUTHKEY`,
`_CONTROL_URL`, `_HTTP_FALLBACK=1`. Prefer the environment for the auth key (flags show up in `ps`).

- `--dir` holds the node's keys and certificates (created/forced to mode 700). Keep it, back it up with `data/`;
  deleting it means a new login and possibly a new name (`witbox-1`).
- Tailnet `:443` — HTTPS with the tailnet's Let's Encrypt certificate, started automatically as soon as the
  tailnet has MagicDNS + HTTPS enabled (polled every second, no restart needed).
- Tailnet `:80` — redirects to HTTPS once it works; before that it answers 503 with a hint, or proxies in plain
  HTTP when `--http-fallback` is given (traffic is still WireGuard-encrypted, but browsers treat the page as
  insecure: no microphone, no service worker, no secure cookies — a stopgap only).
- Nothing listens on the machine's real interfaces. tsnet opens UDP sockets for WireGuard, and its own PeerAPI
  TCP listener bound to the loopback device only; the proxy ports exist only inside the tailnet.
- Node logs are never uploaded to Tailscale (`SetNoLogsNoSupport`).

## Contract the Node server can rely on

**Headers on every proxied request** (all client-supplied `Tailscale-*` headers, any case, `_` or `-`, are removed
first):

| Header | Value |
|---|---|
| `X-Forwarded-For` | the caller's tailnet IP — **always set**, client value discarded (the server treats requests without it as local, so this is what keeps `authorized()` honest) |
| `X-Forwarded-Host`, `X-Forwarded-Proto`, `Host` | original host, `https`/`http`, Host unchanged (for the same-origin check) |
| `Tailscale-User-Login` | login of the user who owns the calling device; **absent** for tagged nodes |
| `Tailscale-User-Name`, `Tailscale-User-Profile-Pic` | display name (RFC 2047 Q-encoded if not ASCII, exactly like `tailscale serve`) and picture URL |

A peer that tsnet cannot identify gets 403 from the sidecar and never reaches the server. WebSocket upgrades,
streaming responses (flushed on every write), range requests and large bodies pass through untouched; there are no
read/write timeouts, only a 30 s header timeout and a 2 min keep-alive idle timeout. Backend down → 502.

**Status file** (`--status-file`, mode 600, replaced atomically by rename, rewritten only when something changes):

```json
{ "state": "needs-login", "authUrl": "https://login.tailscale.com/a/1a2b3c", "hostname": "witbox",
  "dnsName": "", "tailnetIPs": [], "httpsReady": false, "certDomains": [], "error": "",
  "backendState": "NeedsLogin", "magicDNS": false, "httpFallback": false, "keyExpiry": "", "ownerLogin": "",
  "pid": 1234 }
```

| Field | Meaning |
|---|---|
| `state` | `starting` · `needs-login` (show `authUrl` as link + QR; it can be empty for a second) · `running` · `error` (see `error`; fatal ones are followed by exit code 1) · `stopped` (clean exit) |
| `authUrl` | login link while `needs-login`, `""` otherwise |
| `hostname` / `dnsName` | requested name / real MagicDNS name, e.g. `witbox.tail1234.ts.net` (no trailing dot) |
| `tailnetIPs` | `["100.x.y.z", "fd7a:…"]`, always an array |
| `certDomains` | names the tailnet can issue certificates for; non-empty = the owner enabled HTTPS |
| `httpsReady` | the certificate has actually been obtained and `:443` is serving — `https://<dnsName>/` works now |
| `error` | last problem, also non-fatal ones while `running` (e.g. certificate request failed; retried every 30 s) |
| `backendState` | raw tsnet state; `NeedsMachineAuth` = waiting for device approval in the admin console (`state` stays `starting`) |
| `magicDNS`, `httpFallback`, `keyExpiry`, `pid` | MagicDNS enabled; fallback flag; RFC 3339 key expiry or `""`; process id |
| `ownerLogin` | login of the user who signed this node in (`""` for a tagged node or before login) — on a first run the server lets exactly this identity in, as it does with the owner of the system Tailscale node |

Unknown future fields must be ignored. The file is only meaningful while process `pid` is alive.

## Supervising it from the Node server

1. Start listening on `data/server.sock` first, then `spawn(witbox-net, [...], {stdio: ['ignore','inherit','inherit']})`
   — logs go to stderr, one line per status change, so they land in the server log.
2. Delete a stale status file before spawning; then poll it (`fs.watchFile` or a 1 s timer; a failed read/parse
   just means "try again") and push changes to the wizard over the existing WebSocket.
3. On child exit: if the server is not shutting down, restart with backoff (1 s, 2 s, 5 s … max 30 s, reset after
   a minute of uptime). Exit code 0 = it received SIGTERM/SIGINT; 1 = fatal (`error` in the status file).
4. On server shutdown send SIGTERM; the sidecar closes its listeners and exits within ~5 s (SIGKILL after 10 s is
   safe: state is written by tsnet as it changes).
5. Restarts never need a new login: the node key lives in `--dir`. Only an expired key or a node deleted in the
   admin console brings back `needs-login` with a fresh `authUrl`.
6. The dev TCP port (`PORT=`) and direct local socket access keep working as today: without `X-Forwarded-For`
   a request is local. Keep `settings.allowedLogins` as the single source of authorisation.

**Implemented in `server/net.mjs`** (1.20), switched on with `NET_MODE=builtin` in `data/config.env` (default
`system`: nothing starts, `tailscale serve` as before). Other keys: `NET_HOSTNAME` (default `witbox`), `NET_BIN`
(otherwise `runtime/witbox-net`, `runtime/witbox-net-linux-<arch>`, `downloads/witbox-net-linux-<arch>`),
`NET_AUTHKEY` (passed in the environment), and for tests or a self-hosted control server `NET_CONTROL_URL`,
`NET_HTTP_FALLBACK=1`. State lives in `data/net/` (mode 700; status file `data/net/status.json`). A sidecar left
behind by a server that was killed outright is stopped before a new one starts. The login link is written to the
server log once. API, owner only: `GET /api/net` → `{mode, state, authUrl, hostname, dnsName, tailnetIPs, httpsReady,
certDomains, keyExpiry, error, url, magicDNS, httpFallback, waitingApproval, ownerLogin}` (`url` = where to open
WitBox: `https://<dnsName>` once HTTPS is ready); `POST /api/net {action: "restart"|"logout"|"refresh"}` (`logout`
deletes `data/net`, so the next start asks for a new login); the UI socket gets `{type: "net", net}` on every change.
On the server machine: `witbox net` (state, and the login link with a QR code while `needs-login`),
`witbox net logout`, `witbox net restart` — over the unix socket, so they work before anyone can reach the web app.
End-to-end test: `net/e2e/server.sh` (a real dev server behind its own sidecar, against a local Headscale).

## What the owner still has to do (and how the wizard detects it)

| Step | Where | Detected by |
|---|---|---|
| Open the login link, sign in, approve the device | link/QR from `authUrl` | `state` becomes `running` (`backendState: NeedsMachineAuth` = tailnet requires admin approval) |
| Enable MagicDNS | admin console → DNS | `magicDNS: true` |
| Enable HTTPS certificates (once per tailnet) | admin console → DNS → HTTPS Certificates | `certDomains` non-empty, then `httpsReady: true` (first certificate takes up to a minute) |
| Optional: disable key expiry for the node | admin console → Machines → witbox → ⋯ | `keyExpiry` becomes `""` (otherwise the wizard should warn before that date: the node drops to `needs-login`) |

Until HTTPS is ready the wizard can offer `http://<dnsName>/` only if the sidecar runs with `--http-fallback`.
An auth key (`--authkey`, e.g. from an OAuth client) skips the first step for unattended installs.
The ACL must allow the owner's devices to reach the node on tcp/443 (the default "allow all" policy does).

## Toolchain, build, tests

Go is not installed system-wide; everything lives in `~/.cache/witbox-go/` (no sudo):

```sh
mkdir -p ~/.cache/witbox-go/dl && cd ~/.cache/witbox-go/dl
curl -LO https://go.dev/dl/go1.27.4.linux-amd64.tar.gz
echo "7226736c2339719cda28fbf3a54d71aa63bcefe376e98cef00034268dab24840  go1.27.4.linux-amd64.tar.gz" | sha256sum -c
tar -C ~/.cache/witbox-go -xzf go1.27.4.linux-amd64.tar.gz      # checksum as published on go.dev/dl
```

- `net/build.sh` → `downloads/witbox-net-linux-x86_64` (`-trimpath`, `-ldflags "-s -w -buildid="`, CGO off;
  two builds give the same SHA-256). `net/build.sh windows amd64`, `net/build.sh linux arm64` cross-compile.
- `. net/env.sh && go test ./...` — unit tests: header stripping/injection, tagged node, unknown peer, TLS front,
  WebSocket round trip, unbuffered stream, port-80 behaviour, status file.
- `net/e2e/run.sh` — real tailnet test against a local **Headscale** (release binary in
  `~/.cache/witbox-go/headscale/`, checked against the release `checksums.txt`; v0.29.8 used). It runs Headscale on
  127.0.0.1 with a temp sqlite DB and embedded DERP, logs the sidecar in through the interactive link, joins a
  second tsnet node as user alice and a tagged node, and checks identity headers, spoofing, WebSocket, streaming,
  that nothing is reachable from outside the tailnet, and SIGTERM/restart. It never touches system Tailscale.
  **Not covered by it:** the HTTPS path — a local Headscale cannot issue Let's Encrypt certificates, so
  `ListenTLS`, certificate warm-up and `httpsReady` are covered only by the unit test with a TLS front and by code
  review. Check them once on a real tailnet before release.

Dependencies are pinned in `go.mod`/`go.sum` (`tailscale.com v1.106.3`, which requires Go ≥ 1.27.4;
`github.com/coder/websocket` is used by tests only). Licences: Tailscale client code is BSD-3-Clause, wireguard-go
MIT, gVisor netstack Apache-2.0 — ship their notices with the binary. Headscale (BSD-3) is a test tool only and is
not distributed. Update tsnet with `go get tailscale.com@vX.Y.Z && go mod tidy`, then run both test levels: tsnet
has no stable-API promise, and old clients are eventually refused by the control server, so plan a bump every few
months.

Measured sizes (Go 1.27.4, tsnet 1.106.3, stripped): linux/amd64 22.7 MB (8.9 MB gzip, 6.7 MB xz) ·
linux/arm64 21.0 MB · windows/amd64 22.9 MB · android/arm64 (plain executable) 22.1 MB · darwin/arm64 21.0 MB.
Tailscale's `ts_omit_*` build tags (ssh, taildrop, kube, aws, …) saved only 1.6 MB here, so they are not used.

## Reusing the code on other platforms

**Windows (sidecar next to the desktop app).** `main.go`/`proxy.go` compile unchanged (`build.sh windows amd64`).
Windows has AF_UNIX but Node/Tauri handle it poorly, so add a `--backend 127.0.0.1:<port>` alternative to
`--socket` (one line in the transport's `DialContext`). Because any local process can connect to a loopback port,
the app must pick a random port and a random per-launch token, pass the token to the sidecar through the
environment (not argv), and the sidecar must add it to every proxied request (e.g. `X-WitBox-Net-Token`, stripped
from client input like the `Tailscale-*` headers); the backend rejects requests without it. For the *client* role
(desktop app reaching a WitBox server without installing Tailscale) the direction is reversed: listen on
`127.0.0.1:<random>` and forward to `https://<dnsName>` through `tsnet.Server.Dial` — the same token rule applies
to that listener. Keep `--dir` under `%LOCALAPPDATA%`; no admin rights or driver (wintun) are needed in tsnet mode.
Expect Defender/SmartScreen attention for an unsigned network binary: sign it with the app's certificate.

**Android.** Two packaging options: (a) the plain `GOOS=android` executable shipped as `lib/<abi>/libwitboxnet.so`
and exec'ed from `nativeLibraryDir` (same process model as on Linux, nothing to bind), or (b) a library via
`gomobile bind` / `-buildmode=c-shared` (needs the NDK and CGO) with `Start(dir, …)`, `Stop()` and a status
callback. Known problems, both rooted in app sandboxing:
- **`net.Interfaces()` fails on Android 11+** (apps targeting SDK 30+ may not bind a `NETLINK_ROUTE` socket or send
  `RTM_GETLINK`, golang/go#40569), and tsnet's network monitor needs the interface list. tailscale-android solves
  it in `libtailscale` by asking Java instead: the app serialises `java.net.NetworkInterface` data and Go registers
  it with `netmon.RegisterInterfaceGetter`; it also reports the default interface on every connectivity change
  (`netmon.UpdateLastKnownDefaultRouteInterface`) and feeds DNS servers from `ConnectivityManager`, since there is
  no `/etc/resolv.conf`. With option (b) we do the same through a small JNI/gomobile callback. Projects that run
  tsnet without a Java side (TailSocks-style SOCKS proxies) instead replace the failing call with a netlink variant
  that still works unprivileged (`RTM_GETADDR` without `bind`, e.g. the `wlynxg/anet` package) — verify this
  against their current source before copying it; it was not tested here. Option (a) hits the same restriction, so
  the interface getter has to be solved in Go there.
- No `VpnService` is needed (userspace netstack, nothing is routed for other apps) — which also means only our own
  app can use the connection. `Dir` must be set explicitly (`context.getFilesDir()`); a foreground service is
  needed to keep the node alive in the background.
iOS is not addressed (network extensions and memory limits make tsnet in-app a separate project).
