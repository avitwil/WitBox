#!/usr/bin/env bash
# The app on the server's own machine (server/access.mjs, "requests that come from the server machine"), with the real
# app under Xvfb, a WitBox server on a throw-away data folder, and a small front that plays the tailnet proxy: it signs
# every request with the owner's login and with an address the server counts as its own.
#  · the app's page gets the approval page, and the app's own sockets (/ws/notify, /ws/device) are refused;
#  · once the owner approves the page by its code, the app approves its sockets through that page and both connect.
# Linux only. Never reaches the internet.
#   XDISPLAY=<n> tests/local-e2e.sh      BIN=path/to/witbox (default target/release/witbox)
set -euo pipefail
cd "$(dirname "$0")/.."
BIN="${BIN:-$PWD/target/release/witbox}"; DISP="${XDISPLAY:?XDISPLAY=<free X display number>}"; ROOT="$(cd ../.. && pwd)"
[ -x "$BIN" ] || { echo "build the app first (cargo build --release)"; exit 1; }
[ -e "/tmp/.X11-unix/X$DISP" ] && { echo "display :$DISP is in use"; exit 1; }
W="$(mktemp -d "$HOME/.cache/wbla-app-XXXXXX")"; PIDS=(); trap 'kill "${PIDS[@]}" 2>/dev/null; sleep 1; rm -rf "$W"' EXIT
fail=0
check() { if eval "$2"; then echo "  [PASS] $1"; else echo "  [FAIL] $1"; fail=1; fi; }
port() { python3 -I -c "import socket; s=socket.socket(); s.bind(('127.0.0.1',0)); print(s.getsockname()[1])"; }
PS=$(port); PD=$(port); PF=$(port); SELF=100.64.0.9
mkdir -p "$W/d" "$W/home" "$W/cfg"
printf 'PC_BACKEND=containers\nWITBOX_LANG=en\n' > "$W/d/config.env"
echo '{"bots":[{"id":"botA","name":"A"}],"settings":{"language":"en","allowedLogins":["owner@example.com"]}}' > "$W/d/state.json"
( cd "$ROOT/server" && HOME="$W/home" WITBOX_DATA="$W/d" WITBOX_DEV=1 WITBOX_NO_SCHEDULER=1 PORT=$PS WITBOX_DESK_PORT=$PD WITBOX_SELF_ADDRS=$SELF exec node --import "$ROOT/tests/helpers/fake-pc-register.mjs" index.mjs ) > "$W/server.log" 2>&1 & PIDS+=($!)

cat > "$W/front.mjs" <<'JS'
// the tailnet proxy's part: whatever a client says about itself is dropped; the address and the login are set here
import http from 'node:http'; import net from 'node:net'; import fs from 'node:fs';
const [, , listen, to, self, out] = process.argv;
const sign = (h) => { const o = {}; for (const [k, v] of Object.entries(h)) if (!/^(x-forwarded-|tailscale-)/i.test(k)) o[k] = v; return { ...o, 'x-forwarded-for': self, 'x-forwarded-proto': 'http', 'tailscale-user-login': 'owner@example.com' }; };
const srv = http.createServer((req, res) => {
  const up = http.request({ host: '127.0.0.1', port: to, method: req.method, path: req.url, headers: sign(req.headers) }, (r) => {
    const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => { const b = Buffer.concat(c);
      const m = /<div class="code">([A-Z0-9]{3}) ([A-Z0-9]{3})</.exec(b.toString()); if (m) fs.writeFileSync(out, m[1] + m[2]);
      res.writeHead(r.statusCode, r.headers); res.end(b); });
  });
  up.on('error', () => { res.writeHead(502); res.end(); }); req.pipe(up);
});
srv.on('upgrade', (req, sock, head) => {
  const up = net.connect(Number(to), '127.0.0.1', () => {
    up.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries(sign(req.headers)).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n'); if (head.length) up.write(head);
    up.pipe(sock); sock.pipe(up);
  });
  up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy());
});
srv.listen(Number(listen), '127.0.0.1');
JS
node "$W/front.mjs" "$PF" "$PS" "$SELF" "$W/code" & PIDS+=($!)
api() { curl -sS -m 10 -H 'X-CB: 1' "$@"; }
for _ in $(seq 1 120); do api -o /dev/null "http://127.0.0.1:$PS/api/state" 2>/dev/null && break; sleep 0.25; done
api -o /dev/null "http://127.0.0.1:$PS/api/state" || { echo "the server did not start"; tail -5 "$W/server.log"; exit 1; }
DEV=$(python3 -I -c 'import uuid; print(uuid.uuid4())')
python3 -I -c 'import uuid,json,sys; json.dump({"serverUrl":"http://127.0.0.1:"+sys.argv[2],"deviceId":sys.argv[3],"deviceKey":uuid.uuid4().hex*2,"netMode":"system"}, open(sys.argv[1],"w"))' "$W/cfg/config.json" "$PF" "$DEV"
jq_() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(String(eval(process.argv[1])))})' "$1"; }
local_list() { api "http://127.0.0.1:$PS/api/access" | jq_ "$1"; }
online() { api "http://127.0.0.1:$PS/api/state" | jq_ "(j.devices||[]).filter(d=>d.id==='$DEV'&&d.online).length"; }

Xvfb ":$DISP" -screen 0 1280x900x24 -nolisten tcp >/dev/null 2>&1 & PIDS+=($!); sleep 1
DISPLAY=":$DISP" WITBOX_CONFIG_DIR="$W/cfg" WITBOX_RELEASE_BASE="http://127.0.0.1:9/none" NO_AT_BRIDGE=1 "$BIN" > "$W/app.log" 2>&1 & PIDS+=($!)
for _ in $(seq 1 80); do [ -s "$W/code" ] && break; sleep 0.25; done
check "the app's page gets the approval page with a code" '[ -s "$W/code" ]'
sleep 8
check "before the approval nothing of the app is approved" '[ "$(local_list "j.local.approved.length")" = 0 ]'
check "before the approval the app's own sockets are refused (the device is not connected)" '[ "$(online)" = 0 ]'
check "the app was told a code for its sockets" 'grep -q "has not approved the app" "$W/app.log"'
api -o /dev/null -X POST -H 'content-type: application/json' -d "{\"code\":\"$(cat "$W/code")\"}" "http://127.0.0.1:$PS/api/access/local"
check "the owner approved the page by its code" '[ "$(local_list "j.local.approved.filter(a=>a.how===\"browser\").length")" = 1 ]'
for _ in $(seq 1 120); do [ "$(online)" = 1 ] && break; sleep 0.5; done
check "the app approved its own sockets through the approved page" '[ "$(local_list "j.local.approved.filter(a=>a.how===\"program\"&&a.label===\"WitBox app\").length")" = 1 ]'
check "the device is connected (/ws/device)" '[ "$(online)" = 1 ]'
check "both sockets are up" '[ "$(grep -c "ws/\(notify\|device\): connected" "$W/app.log")" -ge 2 ]'
check "nothing else was approved" '[ "$(local_list "j.local.approved.length")" = 2 ]'
[ "$fail" = 0 ] || { echo "--- app log"; tail -25 "$W/app.log"; echo "--- server log"; tail -8 "$W/server.log"; }
[ "$fail" = 0 ] && echo "ALL PASS" || { echo "FAILED"; exit 1; }
