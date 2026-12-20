# witbox-net — the network sidecar

One small static Go binary that puts the WitBox server on the owner's Tailscale network **without system
Tailscale**. It embeds Tailscale's `tsnet` (a complete node in userspace: no root, no TUN device, no `tailscaled`),
serves HTTPS on the tailnet and reverse-proxies every request to the Node server's private unix socket, adding the
caller's verified identity — the same job `tailscale serve` does today.

```
phone / desktop ──tailnet (WireGuard)──> witbox-net ──unix socket (mode 600)──> Node server
                                          tsnet :443 TLS, WhoIs -> Tailscale-User-Login
```

The same binary has a second role, **client mode** (`witbox-net client …`, see below): the desktop app runs it to
reach that server from a computer that has no Tailscale either.

Files: `main.go` (tsnet, status file, lifecycle), `proxy.go` (reverse proxy + identity headers), `proxy_test.go`
(unit tests), `client_cmd.go` + `client/` (client mode: the reusable package and its tests), `internal/testbackend`
+ `e2e/` (real tests against a local Headscale), `build.sh`, `env.sh`.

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
6. The dev TCP port (`PORT=` with `WITBOX_DEV=1`) and direct local socket access keep working as today: without `X-Forwarded-For`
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

## Client mode — the desktop app's built-in connection

```
web view / native sockets ──127.0.0.1:<port>, token──> witbox-net client ──tailnet──> https://witbox.<tailnet>.ts.net
                                                        own tsnet node (userspace)      (TLS checked against that name)
```

```
WITBOX_NET_TOKEN=<64 hex> witbox-net client --dir <state> --target https://witbox.example.ts.net
        --status-file <file> [--hostname witbox-app-<pc>] [--parent-stdin] [--listen 127.0.0.1:0]
        [--control-url …] [--authkey …]
```

- Joins the tailnet as **its own node** (keys in `--dir`, mode 700; interactive login link in the status file when
  there is no key). Userspace only: no TUN device, no routes, no DNS change, no administrator rights.
- Serves a reverse proxy on **loopback only** (`127.0.0.1`, random port; with port 0 the port of the previous run is
  reused when free — the file `loopback-port` in `--dir` — so the web view keeps its origin and with it
  localStorage). Everything is forwarded to `--target` through tsnet: WebSocket upgrades, streams (flushed on every
  write), uploads, no read/write timeouts. For an `https` target the certificate is verified against the target's
  host name with the system roots; a failure is a 502, never a silent downgrade.
- **Token gate** (any local program can connect to a loopback port): every request needs the per-launch token,
  compared in constant time, as
  - header `X-WitBox-Net-Token: <token>` (native clients: sockets, downloads), or
  - cookie `wb_net`, set by the bootstrap URL `GET /__wb/enter?t=<token>[&next=/path]` → `Set-Cookie: wb_net=…;
    Path=/; HttpOnly; SameSite=Strict` + `303` to `next` (a local path only; default `/`).
  Anything else gets `403` — including the token in a query string of another path, and a request whose `Host` is
  not a loopback name (DNS rebinding). `/__wb/…` is the proxy's own namespace and is never forwarded
  (`/__wb/ping` → 204 with a valid token).
- **What the server sees**: `Host` = the target's host; `Origin` / `Referer` of the loopback origin rewritten to
  the target's (so the server's same-origin check holds; a foreign Origin passes unchanged and is refused there);
  the token header, the `wb_net` cookie, a `Referer` that points at the bootstrap URL, every client-supplied
  `Tailscale-*` header and `X-Forwarded-*` are removed. The identity the server acts on is the one its own
  sidecar derives from the tailnet connection: the **user who signed this node in**.
- Responses: `Location` on the target's origin becomes a loopback URL; `Strict-Transport-Security` is dropped;
  `Secure`, `Domain=` and `SameSite=None` are removed from `Set-Cookie` (the loopback origin is plain HTTP).
- The token comes in the environment (`WITBOX_NET_TOKEN`, ≥ 32 characters; removed from the process environment
  at start), never argv, and is never logged or written to the status file. Without it (manual use) a random one
  is written to `--token-file` (default `<dir>/token`, mode 600).
- `--parent-stdin`: exit when stdin reaches EOF. The app keeps the other end of that pipe, so the sidecar stops
  when the app exits **for any reason** (quit, crash, kill, self-update) — the same mechanism on Linux and Windows.
  SIGTERM/SIGINT also stop it cleanly (exit code 0, status `stopped`).

**Status file** (same rules as in server mode: mode 600, atomic, rewritten on change):

```json
{ "mode": "client", "state": "running", "authUrl": "", "addr": "127.0.0.1:41873",
  "target": "https://witbox.tail1234.ts.net", "reachable": true, "targetError": "",
  "hostname": "witbox-app-laptop", "dnsName": "witbox-app-laptop.tail1234.ts.net", "tailnetIPs": ["100.x.y.z"],
  "backendState": "Running", "keyExpiry": "", "ownerLogin": "me@example.com", "error": "", "pid": 1234 }
```

`state`: `starting` · `needs-login` (+ `authUrl`) · `running` · `error` · `stopped`. `addr` is known from the first
write (the port is bound before the login). `reachable` = the last TCP connection to the target over the tailnet
worked (checked every 2 s until it does, then every 30 s; `targetError` says why not) — `running` alone only means
"on the tailnet". The first check after a login can take ~10 s while the direct path is negotiated.

**Package `client/`** — the reusable part (no `main`, no flags, no files besides the state directory), for an
in-process binding on Android later:

```go
c, err := client.Start(client.Options{Dir, Hostname, ControlURL, AuthKey, Target,
                                      Listen, Token, OnStatus func(client.Status), Logf})
c.Status() client.Status      // current state (fields as in the status file)
c.Updates() <-chan Status     // latest status after every change (alternative to OnStatus)
c.Addr() string               // "127.0.0.1:41873"
c.Token() string              // the access token (generated when Options.Token is empty)
c.EnterURL(next) string       // http://<addr>/__wb/enter?t=<token>&next=…  — what a web view loads first
c.Close()                     // stop the proxy and the node; the state stays in Dir
```

`client.CookieName`, `client.HeaderName`, `client.EnterPath` are the names above. `Start` returns once the loopback
port is bound; everything else arrives through the status. For the in-process Android binding (`mobile/`, at the end
of this file) there are also `c.NetworkChanged()`, `c.Logout(ctx)` and the options `IdlePoll` / `FastProbe`.

**How the desktop app uses it** (`apps/desktop/src/sidecar.rs`): binary next to the app executable
(`witbox-net-linux-x86_64` / `witbox-net-windows-x64.exe`, or `witbox-net[.exe]`), else the copy it downloaded to
its data directory; state in `<data dir>/net`; log in `<data dir>/witbox-net.log`; stdin pipe held for the
process's lifetime. Tests: `client/proxy_test.go` (gate, what the server sees, TLS name check, WebSocket, stream,
rewrites), `e2e/client.sh` (both modes against Headscale) and `apps/desktop/tests/builtin-e2e.sh` (the real app).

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
curl -LO https://go.dev/dl/go1.27.5.linux-amd64.tar.gz
echo "174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91  go1.27.5.linux-amd64.tar.gz" | sha256sum -c
tar -C ~/.cache/witbox-go -xzf go1.27.5.linux-amd64.tar.gz      # checksum as published on go.dev/dl
```

- `net/build.sh` → `downloads/witbox-net-linux-x86_64` and `downloads/witbox-net-windows-x64.exe` (`-trimpath`,
  `-ldflags "-s -w -buildid="`, CGO off; two builds give the same SHA-256). `net/build.sh linux arm64` (or any
  `GOOS GOARCH`) cross-compiles one other target.
- `. net/env.sh && go test ./...` — unit tests: header stripping/injection, tagged node, unknown peer, TLS front,
  WebSocket round trip, unbuffered stream, port-80 behaviour, status file.
- `net/e2e/run.sh` — real tailnet test against a local **Headscale** (release binary in
  `~/.cache/witbox-go/headscale/`, checked against the release `checksums.txt`; v0.29.8 used). It runs Headscale on
  127.0.0.1 with a temp sqlite DB and embedded DERP, logs the sidecar in through the interactive link, joins a
  second tsnet node as user alice and a tagged node, and checks identity headers, spoofing, WebSocket, streaming,
  that nothing is reachable from outside the tailnet, and SIGTERM/restart. It never touches system Tailscale.
  `net/e2e/client.sh` does the same for client mode: server-mode sidecar (user owner) in front of the dummy
  backend, client-mode sidecar logged in as alice through the interactive link, then requests through the
  loopback port: refused without the token, alice's identity and tailnet IP at the backend, the token nowhere in
  the backend's log / the sidecar's log / argv, WebSocket, streaming, loopback-only listeners, exit when the
  parent dies, restart on the same port without a login. `E2E_HOOK=<script>` runs a script against that setup
  (used by the desktop app's test).
  **Not covered by it:** the HTTPS path — a local Headscale cannot issue Let's Encrypt certificates, so
  `ListenTLS`, certificate warm-up and `httpsReady` are covered only by the unit test with a TLS front and by code
  review. Check them once on a real tailnet before release.

Dependencies are pinned in `go.mod`/`go.sum` (`tailscale.com v1.106.3`, which needs Go ≥ 1.27.4; go.mod asks for Go 1.27.5 and `golang.org/x/net v0.64.0`, which close GO-2026-7037/7038/7039/7049/7051/7052;
`github.com/coder/websocket` is used by tests only). Licences: Tailscale client code is BSD-3-Clause, wireguard-go
MIT, gVisor netstack Apache-2.0 — ship their notices with the binary. Headscale (BSD-3) is a test tool only and is
not distributed. Update tsnet with `go get tailscale.com@vX.Y.Z && go mod tidy`, then run both test levels: tsnet
has no stable-API promise, and old clients are eventually refused by the control server, so plan a bump every few
months.

Measured sizes (Go 1.27.4 at the time, tsnet 1.106.3, stripped, both modes in one binary): linux/amd64 22.7 MB (22 720 636
bytes; 8.9 MB gzip, 6.7 MB xz) · linux/arm64 21.0 MB · windows/amd64 23.0 MB (22 979 584 bytes) · android/arm64 (plain executable) 22.1 MB · darwin/arm64 21.0 MB.
Tailscale's `ts_omit_*` build tags (ssh, taildrop, kube, aws, …) saved only 1.6 MB here, so they are not used.

## Reusing the code on other platforms

**Windows (sidecar next to the desktop app).** Done for the client role: see "Client mode" above
(`downloads/witbox-net-windows-x64.exe`; no admin rights, no wintun driver in tsnet mode; state under
`%LOCALAPPDATA%\WitBox\net`). Expect Defender/SmartScreen attention for an unsigned network binary: sign it with
the app's certificate. The *server* role on Windows is not needed: the server runs inside WSL2, where the Linux
binary and the unix socket work as they are.

**Android (done, 1.20): `mobile/`.** The phone and watch apps load the client role as a library,
`libwitboxnet.so`: package `mobile` (one node per process: `Start(dir, hostname, controlURL, target)`, `Status()` /
`WaitStatus(seq, ms)` as JSON with the fields of the client status file, `EnterURL(next)`, `Token()`, `Stop()`,
`Logout()`, `SetNetwork(json)`) behind a thin JNI layer (`mobile/lib`: cgo exports + `jni.c`), and the Java side
`mobile/java/net/witbox/net/NetNode.java`, compiled into both apps.
- Toolchain: `go build -buildmode=c-shared` with the NDK's clang as the C compiler (`mobile/build.sh`; Go from
  `env.sh`, NDK 29.0.14206865 under `$ANDROID_HOME/ndk`, no gomobile — nothing to generate, no extra Go module, and
  the only calls from Java are eight static natives). ABIs arm64-v8a, armeabi-v7a, x86_64 →
  `apps/android/netlib/jniLibs/<abi>/` (git-ignored). `-trimpath`, no build id: two builds give the same SHA-256.
  Tailscale's `ts_omit_*` tags for what a client that only dials its server never uses take the library from 22.1 to
  18.3 MB (arm64; 6.5 MB compressed in the APK). 16 KB page alignment for Android 15+.
- **`net.Interfaces()` fails on Android 11+** (apps may not open a `NETLINK_ROUTE` socket, golang/go#40569), and
  without an interface list tsnet's monitor sees no network. Solved the way tailscale-android does: Java collects
  the interfaces (`java.net.NetworkInterface`) and the default network's interface, IPv4 gateway and resolvers
  (`ConnectivityManager` / `LinkProperties`) and passes them down (`SetNetwork`) before the start and on every
  change of the default network; Go serves them through `netmon.RegisterInterfaceGetter`, sets
  `netmon.UpdateLastKnownDefaultRouteInterface` / `UpdateLastKnownDefaultGateway` (`/proc/net/route` is closed
  too), and wakes the monitor (`client.NetworkChanged` → `Monitor.InjectEvent`; netmon polls only every 10 minutes
  on Android). `feature/androidbin`'s synthetic single interface is the pure-Go alternative for binaries without a
  Java side; it is not used here.
- DNS: the library is built with cgo, so Go's resolver is bionic's `getaddrinfo` (the system resolver, Private DNS
  included) for the control plane and DERP; names on the tailnet (the target) are resolved inside tsnet from the
  netmap (MagicDNS), nothing is changed on the device.
- No `VpnService`: userspace netstack, nothing is routed for other apps, only this app can use the connection (the
  loopback proxy wants the per-process token). `Dir` is `getNoBackupFilesDir()/net` (app-private, mode 700, outside
  backups and device transfers). For a phone the client package has `Options.IdlePoll` (status every 10 s instead
  of 1 s once the server is reachable) and `Options.FastProbe` (short attempts at first, a pause that grows to a
  minute while the server stays unreachable); the desktop sidecar uses neither.
- Measured on the emulators: see `docs/CLIENT_CONTRACT.md` §1 and `apps/android/wear/BUILTIN_NET.md`.
iOS is not addressed (network extensions and memory limits make tsnet in-app a separate project).
