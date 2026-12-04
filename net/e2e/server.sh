#!/bin/sh
# End-to-end test of the server's built-in network mode (server/net.mjs + bin/witbox net) against a local Headscale:
# a real WitBox dev server with NET_MODE=builtin and NO dev TCP port, reached only through its own sidecar.
# Like run.sh it never touches the system Tailscale or a real tailnet; everything runs on 127.0.0.1 from temp dirs
# and is killed on exit. Needs the Go toolchain (../env.sh), a Headscale binary and demo data:
#   HEADSCALE=... DEMO_DATA=~/.cache/wbd-qa net/e2e/server.sh        KEEP=1 keeps the temp dirs
# Not covered (a local Headscale cannot issue certificates): the HTTPS path — the server runs with
# NET_HTTP_FALLBACK=1 and is reached in plain HTTP inside the tailnet.
set -eu
cd "$(dirname "$0")/.."
. ./env.sh
REPO="$(cd .. && pwd)"
HEADSCALE="${HEADSCALE:-$(ls "$WITBOX_GO_HOME"/headscale/headscale_*_linux_amd64 2>/dev/null | tail -1)}"
[ -x "$HEADSCALE" ] || { echo "no Headscale binary (set HEADSCALE=...)"; exit 1; }
DEMO="${DEMO_DATA:-$HOME/.cache/wbd-qa}"; [ -f "$DEMO/state.json" ] || { echo "no demo data in $DEMO (set DEMO_DATA=...)"; exit 1; }
NODE="${NODE:-node}"; PORT="${E2E_PORT:-18090}"; CONTROL="http://127.0.0.1:$PORT"; DESK="${E2E_DESK_PORT:-47833}"
W="$(mktemp -d "$WITBOX_GO_HOME/e2es.XXXXXX")"; D="$(mktemp -d /tmp/wbn.XXXXXX)"; DATA="$D/data"; PIDS=""; SRV=""   # the data on a short path: unix sockets
cleanup() {
  trap - EXIT INT TERM
  for p in $SRV $PIDS; do kill "$p" 2>/dev/null || true; done
  i=0; while [ $i -lt 80 ] && for p in $SRV $PIDS; do kill -0 "$p" 2>/dev/null && break; done; do i=$((i+1)); sleep 0.1; done
  for p in $SRV $PIDS; do kill -KILL "$p" 2>/dev/null || true; done
  pkill -KILL -f "witbox-net --dir $DATA/net" 2>/dev/null || true
  if [ -n "${KEEP:-}" ]; then echo "kept $W and $D"; else rm -rf "${W:?}" "${D:?}"; fi
}
trap cleanup EXIT INT TERM
say() { printf '\n== %s\n' "$*"; }
pass() { echo "  [PASS] $*"; }
die() { echo "E2E FAILED: $*"; echo "--- server log"; tail -40 "$W/server.log" 2>/dev/null || true; echo "--- headscale log"; tail -8 "$W/headscale.log" 2>/dev/null || true; exit 1; }
hs() { "$HEADSCALE" -c "$W/headscale.yaml" "$@"; }
local_api() { curl -sS -m 20 --unix-socket "$DATA/server.sock" -H 'X-CB: 1' "$@"; }                      # what bin/witbox does: local, trusted
net() { local_api http://witbox/api/net | python3 -I -c "import json,sys; j=json.load(sys.stdin); v=j.get(sys.argv[1],''); print(v[0] if isinstance(v,list) and v else ('' if isinstance(v,list) else v))" "$1" 2>/dev/null || true; }
wait_net() { i=0; while [ "$(net state)" != "$1" ] || { [ -n "${2:-}" ] && [ -z "$(net "$2")" ]; }; do i=$((i+1)); [ $i -gt 120 ] && die "the network never became $1 (is: $(local_api http://witbox/api/net 2>&1))"; sleep 0.5; done; }
sidecar() { pgrep -f "witbox-net --dir $DATA/net" | head -1; }
witbox() { WITBOX_DATA="$DATA" PATH="$(dirname "$(command -v "$NODE")"):$PATH" "$REPO/bin/witbox" "$@"; }

curl -s -m 2 -o /dev/null "$CONTROL/health" && { echo "port $PORT is already in use (set E2E_PORT)"; exit 1; }
say "build"
go build -o "$W/witbox-net" . && go build -o "$W/client" ./e2e/client

say "headscale on $CONTROL (embedded DERP, temp sqlite)"
cat > "$W/headscale.yaml" <<YAML
server_url: $CONTROL
listen_addr: 127.0.0.1:$PORT
metrics_listen_addr: 127.0.0.1:$((PORT+1))
grpc_listen_addr: 127.0.0.1:$((PORT+2))
grpc_allow_insecure: true
noise: { private_key_path: $W/noise.key }
prefixes: { v4: 100.127.78.0/24, v6: "fd7a:115c:a1e0:78::/64", allocation: sequential }
derp:
  server:
    enabled: true
    region_id: 999
    region_code: e2e
    region_name: e2e
    verify_clients: false
    stun_listen_addr: 127.0.0.1:$((PORT+3))
    private_key_path: $W/derp.key
    automatically_add_embedded_derp_region: true
    ipv4: 127.0.0.1
  urls: []
  paths: []
  auto_update_enabled: false
disable_check_updates: true
database: { type: sqlite, sqlite: { path: $W/db.sqlite, write_ahead_log: true } }
log: { level: info }
policy: { mode: file, path: "" }
dns: { magic_dns: true, base_domain: e2e.witbox.test, override_local_dns: false, nameservers: { global: [] } }
unix_socket: $W/headscale.sock
unix_socket_permission: "0700"
logtail: { enabled: false }
YAML
"$HEADSCALE" -c "$W/headscale.yaml" serve > "$W/headscale.log" 2>&1 & PIDS="$PIDS $!"
i=0; until curl -fsS "$CONTROL/health" >/dev/null 2>&1; do i=$((i+1)); [ $i -gt 60 ] && die "headscale did not start"; sleep 0.5; done
for u in owner alice mallory; do hs users create $u --email $u@example.com >/dev/null; done
uid() { hs users list -o json | python3 -I -c "import json,sys; print([u['id'] for u in json.load(sys.stdin) if u['name']==sys.argv[1]][0])" "$1"; }
key() { hs preauthkeys create "$@" -o json | python3 -I -c "import json,sys; print(json.load(sys.stdin)['key'])"; }
ALICE_KEY="$(key --user "$(uid alice)")"; MALLORY_KEY="$(key --user "$(uid mallory)")"; TAG_KEY="$(key --tags tag:server)"

say "a WitBox dev server: NET_MODE=builtin, no PORT (demo data copied to $DATA)"
cp -a "$DEMO" "$DATA"; find "$DATA" -maxdepth 1 -name '*.sock' -delete
[ ! -e "$DATA/net" ] || die "the demo data already holds a node's keys (data/net)"
python3 -I - "$DATA/state.json" <<'PY'
import json, sys
f = sys.argv[1]; s = json.load(open(f)); s['settings']['allowedLogins'] = list(s['settings'].get('allowedLogins') or []) + ['Alice@Example.com']   # case must not matter
json.dump(s, open(f, 'w'), ensure_ascii=False, indent=1)
PY
echo "WITBOX_DESK_PORT=$DESK" >> "$DATA/config.env"
listeners() { ss -H -ltnp 2>/dev/null | grep "pid=$1," | awk '{print $4}' | sed 's/:[0-9]*$//' | sort | tr '\n' ' '; }
cat >> "$DATA/config.env" <<CFG
NET_MODE=builtin
NET_HOSTNAME=witbox
NET_CONTROL_URL=$CONTROL
NET_HTTP_FALLBACK=1
NET_BIN=$W/witbox-net
CFG
start_server() { ( cd "$REPO/server" && exec env -u PORT -u NET_MODE WITBOX_DATA="$DATA" WITBOX_NO_SCHEDULER=1 "$NODE" index.mjs >> "$W/server.log" 2>&1 ) & SRV=$!; i=0; until [ -S "$DATA/server.sock" ] && local_api -o /dev/null http://witbox/api/net 2>/dev/null; do i=$((i+1)); [ $i -gt 120 ] && die "the server did not start"; sleep 0.25; done; }
# first the same server in the default mode: nothing of the network starts, and its TCP listeners are the baseline
( cd "$REPO/server" && exec env -u PORT WITBOX_DATA="$DATA" WITBOX_NO_SCHEDULER=1 NET_MODE=system "$NODE" index.mjs > "$W/server0.log" 2>&1 ) & SRV=$!
i=0; until [ -S "$DATA/server.sock" ] && local_api -o /dev/null http://witbox/api/net 2>/dev/null; do i=$((i+1)); [ $i -gt 120 ] && die "the server did not start"; sleep 0.25; done; sleep 2
BASE="$(listeners "$SRV")"
[ "$(net mode)" = system ] && [ -z "$(sidecar)" ] && [ ! -e "$DATA/net" ] && pass "NET_MODE=system (the default): no sidecar, no data/net, GET /api/net says mode system; TCP listeners: $BASE" || die "the default mode started something"
kill -TERM "$SRV"; i=0; while kill -0 "$SRV" 2>/dev/null; do i=$((i+1)); [ $i -gt 100 ] && die "baseline server did not stop"; sleep 0.1; done
start_server
[ "$(net mode)" = builtin ] && pass "GET /api/net over the unix socket (local, no identity needed): mode builtin" || die "mode is $(net mode)"

say "witbox net -> the login link, obtainable locally before anyone can reach the UI"
wait_net needs-login authUrl
OUT="$(witbox net)"; echo "$OUT" | sed 's/^/  | /'
URL="$(net authUrl)"
echo "$OUT" | grep -qF "$URL" && pass "witbox net prints the login link" || die "witbox net did not print $URL"
WITBOX_DATA="$DATA" script -qec "'$REPO/bin/witbox' net" /dev/null < /dev/null > "$W/qr.txt" 2>&1 || true
[ "$(grep -c '[█▀▄]' "$W/qr.txt")" -ge 12 ] && pass "on a terminal it also draws the QR code ($(grep -c '[█▀▄]' "$W/qr.txt") lines)" || die "no QR code on a terminal"
[ "$(stat -c %a "$DATA/net")" = 700 ] && [ "$(stat -c %a "$DATA/net/status.json")" = 600 ] && pass "data/net is mode 700, status.json 600" || die "modes: $(stat -c %a "$DATA/net" "$DATA/net/status.json")"
sleep 3; N="$(grep -cF "$URL" "$W/server.log" || true)"; [ "$N" -le 1 ] && pass "the login link is in the server log $N time(s)" || die "the login link was logged $N times"

say "approve the login in Headscale (what the owner does in the browser) -> running"
hs auth register --auth-id "${URL##*/}" --user owner >/dev/null
wait_net running dnsName
IP="$(net tailnetIPs)"; DNS="$(net dnsName)"; NET1="$(sidecar)"
witbox net | sed 's/^/  | /'
[ "$(net url)" = "http://$DNS" ] && pass "url = http://$DNS (plain-HTTP fallback: this control server issues no certificates)" || die "url is $(net url)"
[ -z "$(net authUrl)" ] && pass "authUrl is gone once connected" || die "authUrl still shown"
[ "$(net ownerLogin)" = owner@example.com ] && pass "the node knows whose it is: $(net ownerLogin) (a first run lets exactly this login in)" || die "ownerLogin is '$(net ownerLogin)'"

say "alice (in allowedLogins) uses WitBox through the tailnet"
"$W/client" --dir "$W/alice" --control-url "$CONTROL" --authkey "$ALICE_KEY" --hostname alice-phone --targets "$IP,$DNS" --witbox allowed 2> "$W/alice.log" || die "alice checks failed ($(tail -3 "$W/alice.log"))"

say "mallory (a tailnet user who is not in allowedLogins) is refused, whatever she forges"
"$W/client" --dir "$W/mallory" --control-url "$CONTROL" --authkey "$MALLORY_KEY" --hostname mallory-pc --targets "$IP" --witbox refused --spoof-login alice@example.com 2> "$W/mallory.log" || die "mallory checks failed ($(tail -3 "$W/mallory.log"))"

say "a tagged node (no user identity) is refused by the server"
"$W/client" --dir "$W/tagged" --control-url "$CONTROL" --authkey "$TAG_KEY" --hostname ci-runner --targets "$IP" --witbox refused --spoof-login alice@example.com 2> "$W/tagged.log" || die "tagged-node checks failed ($(tail -3 "$W/tagged.log"))"

say "local requests keep working, and nothing new listens on TCP"
[ "$(local_api -o /dev/null -w '%{http_code}' http://witbox/api/state)" = 200 ] && pass "unix socket, no headers: 200 (bin/witbox)" || die "local request refused"
[ "$(local_api -o /dev/null -w '%{http_code}' -H 'X-Forwarded-For: 100.64.0.9' http://witbox/api/state)" = 403 ] && pass "unix socket with X-Forwarded-For and no login: 403 (a forwarded request is never local)" || die "forwarded request without a login was let in"
[ "$(local_api -o /dev/null -w '%{http_code}' -H 'X-Forwarded-For: 100.64.0.9' -H 'Tailscale-User-Login: mallory@example.com' http://witbox/api/state)" = 403 ] && pass "…and with a login that is not allowed: 403" || die "an unknown login was let in"
NOW="$(listeners "$SRV")"; echo "  TCP listeners of the server (pid $SRV): $(ss -H -ltnp 2>/dev/null | grep "pid=$SRV," | awk '{print $4}' | tr '\n' ' ')"
[ "$NOW" = "$BASE" ] && [ -z "$(echo "$NOW" | tr ' ' '\n' | grep -v '^127\.0\.0\.1$' | grep . || true)" ] && pass "the same loopback-only TCP listeners as in the default mode (the bots' desktops channel, an add-on's local proxy): the feature opens none" || die "TCP listeners changed: '$BASE' -> '$NOW'"
LN="$(ss -H -ltnp 2>/dev/null | grep "pid=$NET1," || true)"; echo "  TCP listeners of the sidecar (pid $NET1): $(echo "$LN" | awk '{print $4}' | tr '\n' ' ')"
[ -z "$(echo "$LN" | grep -v '%lo:' || true)" ] && pass "the sidecar listens on no real interface (tsnet's PeerAPI is bound to the loopback device)" || die "the sidecar listens outside loopback"
for port in 80 443 $(echo "$LN" | sed -n 's/.*%lo:\([0-9]*\) .*/\1/p'); do
  code="$(curl -s -m 3 -o "$W/out" -w '%{http_code}' "http://127.0.0.1:$port/api/state" || true)"; grep -qs '"bots"' "$W/out" && die "the UI is reachable from the host on port $port"; done
pass "from the host (outside the tailnet) no port serves the UI"

say "the sidecar is killed -> the server starts it again, no new login"
kill -KILL "$NET1"; sleep 0.5
i=0; while NET2="$(sidecar)"; [ -z "$NET2" ] || [ "$NET2" = "$NET1" ] || [ "$(net state)" != running ]; do i=$((i+1)); [ $i -gt 80 ] && die "the sidecar was not restarted (state $(net state))"; sleep 0.5; done
[ "$(net dnsName)" = "$DNS" ] && pass "new sidecar pid $NET2 (was $NET1), running as $DNS again" || die "came back as $(net dnsName)"
"$W/client" --dir "$W/alice2" --control-url "$CONTROL" --authkey "$(key --user "$(uid alice)")" --hostname alice-tablet --targets "$IP" --witbox allowed 2>> "$W/alice.log" || die "alice could not use WitBox after the sidecar came back"

say "POST /api/net {action: restart}"
local_api -o /dev/null -X POST -H 'content-type: application/json' -d '{"action":"restart"}' http://witbox/api/net
wait_net running dnsName; NET3="$(sidecar)"; [ "$NET3" != "$NET2" ] && pass "restarted on request (pid $NET3)" || die "same pid after restart"

say "SIGTERM to the server -> the sidecar goes with it; start again -> running without a login"
kill -TERM "$SRV"; i=0; while kill -0 "$SRV" 2>/dev/null || [ -n "$(sidecar)" ]; do i=$((i+1)); [ $i -gt 150 ] && die "still alive after SIGTERM: sidecar $(sidecar)"; sleep 0.1; done
pass "server and sidecar gone after $((i/10)).$((i%10)) s"
start_server; wait_net running dnsName
[ "$(net dnsName)" = "$DNS" ] && [ -z "$(net authUrl)" ] && pass "running again as $DNS, no login needed" || die "came back as $(net dnsName)"

say "the server is killed outright (SIGKILL) -> the next start replaces the orphaned sidecar"
ORPH="$(sidecar)"; kill -KILL "$SRV"; sleep 1
kill -0 "$ORPH" 2>/dev/null && echo "  (the sidecar $ORPH outlives a SIGKILLed server: nothing of ours runs to stop it)"
start_server; wait_net running dnsName
kill -0 "$ORPH" 2>/dev/null && die "the orphaned sidecar $ORPH is still alive"
[ "$(pgrep -fc "witbox-net --dir $DATA/net")" = 1 ] && pass "one sidecar, the orphan was stopped first" || die "sidecars: $(pgrep -f "witbox-net --dir $DATA/net" | tr '\n' ' ')"

say "witbox net logout -> the node's keys are wiped, a new login link is offered"
echo y | witbox net logout | sed 's/^/  | /'
wait_net needs-login authUrl
URL2="$(net authUrl)"; [ -n "$URL2" ] && [ "$URL2" != "$URL" ] && pass "a new login link" || die "no new link after logout"
sleep 3; N="$(grep -cF "$URL2" "$W/server.log" || true)"; [ "$N" -le 1 ] && pass "the new link is in the server log $N time(s)" || die "the new link was logged $N times"

say "stop"
kill -TERM "$SRV"; i=0; while kill -0 "$SRV" 2>/dev/null || [ -n "$(sidecar)" ]; do i=$((i+1)); [ $i -gt 150 ] && die "not stopped"; sleep 0.1; done; SRV=""
pass "everything stopped"
grep "\[net\]" "$W/server.log" | cut -c1-170 | head -40 | sed 's/^/  log: /'
printf '\nE2E PASSED\n'
