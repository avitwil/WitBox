#!/bin/sh
# End-to-end test of BOTH modes of witbox-net against a local Headscale - never touches the system Tailscale or a
# real tailnet:
#   dummy backend (unix socket) <- witbox-net (server mode, user owner) <-tailnet-> witbox-net client (user alice)
#                                                                                    <- 127.0.0.1:<port>, token
# Needs the Go toolchain (../env.sh) and a Headscale binary (HEADSCALE=..., default as in run.sh).
# E2E_HOOK=<script>: after the checks, run it with the environment the desktop-app test needs (see the end);
# everything is torn down when it returns. KEEP=1 keeps the temp dir.
set -eu
cd "$(dirname "$0")/.."
. ./env.sh
HEADSCALE="${HEADSCALE:-$(ls "$WITBOX_GO_HOME"/headscale/headscale_*_linux_amd64 2>/dev/null | tail -1)}"
[ -x "$HEADSCALE" ] || { echo "no Headscale binary (set HEADSCALE=...)"; exit 1; }
PORT="${E2E_PORT:-18180}"; CONTROL="http://127.0.0.1:$PORT"
W="$(mktemp -d "$WITBOX_GO_HOME/e2e.XXXXXX")"; PIDS=""
cleanup() {
  trap - EXIT INT TERM
  for p in $PIDS; do kill "$p" 2>/dev/null || true; done
  i=0; while [ $i -lt 50 ] && for p in $PIDS; do kill -0 "$p" 2>/dev/null && break; done; do i=$((i+1)); sleep 0.1; done
  for p in $PIDS; do kill -KILL "$p" 2>/dev/null || true; done
  [ -n "${KEEP:-}" ] && echo "kept $W" || rm -rf "$W";
}
trap cleanup EXIT INT TERM
say() { printf '\n== %s\n' "$*"; }
die() { echo "E2E FAILED: $*"; for f in net client headscale; do echo "--- $f log"; tail -20 "$W/$f.log" 2>/dev/null || true; done; exit 1; }
field() { python3 -I -c "import json,sys; v=json.load(open(sys.argv[1])).get(sys.argv[2],''); print(v[0] if isinstance(v,list) and v else ('' if isinstance(v,list) else v))" "$1" "$2" 2>/dev/null || true; }
wait_for() { # wait_for <status file> <field> <value> [other field that must be non-empty]
  i=0; while [ "$(field "$1" "$2")" != "$3" ] || { [ -n "${4:-}" ] && [ -z "$(field "$1" "$4")" ]; }; do i=$((i+1)); [ $i -gt 120 ] && die "$1: $2 never became $3 (is: $(cat "$1" 2>/dev/null))"; sleep 0.5; done; }
hs() { "$HEADSCALE" -c "$W/headscale.yaml" "$@"; }

curl -s -m 2 -o /dev/null "$CONTROL/health" && { echo "port $PORT is already in use (set E2E_PORT)"; exit 1; }
say "build"
go build -o "$W/witbox-net" . && go build -o "$W/backend" ./e2e/backend && go build -o "$W/loopcheck" ./e2e/loopcheck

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
hs users create owner --email owner@example.com >/dev/null
hs users create alice --email alice@example.com >/dev/null
uid() { hs users list -o json | python3 -I -c "import json,sys; print([u['id'] for u in json.load(sys.stdin) if u['name']==sys.argv[1]][0])" "$1"; }
OWNER_KEY="$(hs preauthkeys create --user "$(uid owner)" -o json | python3 -I -c "import json,sys; print(json.load(sys.stdin)['key'])")"

say "dummy backend (unix socket, request log) behind witbox-net in server mode (HTTP fallback, user owner)"
"$W/backend" "$W/server.sock" "$W/requests.jsonl" > "$W/backend.log" 2>&1 & PIDS="$PIDS $!"
WITBOX_NET_AUTHKEY="$OWNER_KEY" "$W/witbox-net" --dir "$W/state" --hostname witbox --socket "$W/server.sock" --control-url "$CONTROL" --status-file "$W/status.json" --http-fallback >> "$W/net.log" 2>&1 & PIDS="$PIDS $!"
wait_for "$W/status.json" state running dnsName
DNS="$(field "$W/status.json" dnsName)"; TARGET="http://$DNS"; echo "server node: $DNS ($(field "$W/status.json" tailnetIPs))"

say "witbox-net client, no key -> needs-login with an auth URL; the proxy already refuses strangers"
TOKEN="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"; export WITBOX_NET_TOKEN="$TOKEN"
mkfifo "$W/stdin"
start_client() { # the "parent" is a sleep holding the write end of the sidecar's stdin
  sleep 100000 > "$W/stdin" & HOLD=$!; PIDS="$PIDS $HOLD"
  "$W/witbox-net" client --dir "$W/cstate" --hostname alice-desktop --target "$TARGET" --control-url "$CONTROL" --status-file "$W/cstatus.json" --parent-stdin < "$W/stdin" >> "$W/client.log" 2>&1 & CLIENT=$!; PIDS="$PIDS $CLIENT"; }
start_client
wait_for "$W/cstatus.json" state needs-login authUrl
URL="$(field "$W/cstatus.json" authUrl)"; ADDR="$(field "$W/cstatus.json" addr)"; cat "$W/cstatus.json"
[ "$(stat -c %a "$W/cstate")" = 700 ] || die "state dir is not mode 700"
[ "$(stat -c %a "$W/cstatus.json")" = 600 ] || die "status file is not mode 600"
case "$ADDR" in 127.0.0.1:*) ;; *) die "proxy address is $ADDR";; esac
[ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "http://$ADDR/")" = 403 ] && echo "  [PASS] before login: no token -> 403" || die "no 403 before login"

say "approve the login as alice (what the user does in the browser) -> running, target reachable"
hs auth register --auth-id "${URL##*/}" --user alice
wait_for "$W/cstatus.json" state running dnsName
wait_for "$W/cstatus.json" reachable True
cat "$W/cstatus.json"
CIP="$(field "$W/cstatus.json" tailnetIPs)"

say "through the loopback proxy: token gate, identity at the backend, WebSocket, streaming"
"$W/loopcheck" --addr "$ADDR" --want-login alice@example.com --want-host "$DNS" --want-ip "$CIP" || die "loopback checks failed"
grep -q "$TOKEN" "$W/requests.jsonl" && die "the token appears in the backend's request log"; echo "  [PASS] the token is nowhere in the backend's request log ($(wc -l < "$W/requests.jsonl") requests)"
grep -q "$TOKEN" "$W/client.log" "$W/cstatus.json" && die "the token appears in the sidecar's log or status file"; echo "  [PASS] the token is not in the sidecar's log or status file"
tr '\0' '\n' < "/proc/$CLIENT/cmdline" | grep -q "$TOKEN" && die "the token is in the sidecar's argv"; echo "  [PASS] the token is not in the sidecar's argv"

say "the client listens on loopback only"
LISTEN="$(ss -H -ltnp 2>/dev/null | grep "pid=$CLIENT," || true)"; echo "$LISTEN"
[ -z "$(echo "$LISTEN" | grep -v -e '%lo:' -e '127\.0\.0\.1:' || true)" ] && echo "  [PASS] no TCP listener outside loopback" || die "client listens outside loopback"

say "the parent dies (stdin closes) -> the sidecar exits by itself; restart -> same port, no new login"
kill -KILL "$HOLD"; i=0; while kill -0 "$CLIENT" 2>/dev/null; do i=$((i+1)); [ $i -gt 100 ] && die "sidecar still alive 10 s after its parent died"; sleep 0.1; done
wait "$CLIENT" && echo "  [PASS] exited with code 0" || die "exit code $?"
[ "$(field "$W/cstatus.json" state)" = stopped ] && echo "  [PASS] status file says stopped" || die "status after stop: $(field "$W/cstatus.json" state)"
start_client
wait_for "$W/cstatus.json" state running dnsName
wait_for "$W/cstatus.json" reachable True
[ "$(field "$W/cstatus.json" addr)" = "$ADDR" ] && echo "  [PASS] running again on $ADDR without a login" || die "came back on $(field "$W/cstatus.json" addr), was $ADDR"
[ "$(curl -s -m 10 -o /dev/null -w '%{http_code}' -H "X-WitBox-Net-Token: $TOKEN" "http://$ADDR/headers")" = 200 ] && echo "  [PASS] proxy works after the restart" || die "proxy broken after restart"
kill "$CLIENT" "$HOLD" 2>/dev/null || true
hs nodes list -o json | python3 -I -c "import json,sys; [print('  node', n['name'], n.get('user',{}).get('name',''), n['ip_addresses']) for n in json.load(sys.stdin)]" || true
printf '\nE2E PASSED (server mode + client mode)\n'

if [ -n "${E2E_HOOK:-}" ]; then
  say "hook: $E2E_HOOK"
  unset WITBOX_NET_TOKEN
  export E2E_DIR="$W" E2E_CONTROL="$CONTROL" E2E_TARGET="$TARGET" E2E_REQUESTS="$W/requests.jsonl" E2E_NET_BIN="$W/witbox-net" E2E_HEADSCALE="$HEADSCALE" E2E_HEADSCALE_CONF="$W/headscale.yaml" E2E_SERVER_DNS="$DNS"
  : > "$W/requests.jsonl"
  "$E2E_HOOK" || die "hook failed"
fi
