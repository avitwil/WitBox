#!/bin/sh
# End-to-end test of witbox-net against a local Headscale (open-source Tailscale control server) - never touches
# the system Tailscale or a real tailnet. Needs: the Go toolchain (../env.sh) and a Headscale binary:
#   HEADSCALE=/path/to/headscale net/e2e/run.sh        (default: ~/.cache/witbox-go/headscale/headscale_*_linux_amd64)
# Everything it starts runs on 127.0.0.1 from a temp dir and is killed on exit. KEEP=1 keeps the temp dir.
set -eu
cd "$(dirname "$0")/.."
. ./env.sh
HEADSCALE="${HEADSCALE:-$(ls "$WITBOX_GO_HOME"/headscale/headscale_*_linux_amd64 2>/dev/null | tail -1)}"
[ -x "$HEADSCALE" ] || { echo "no Headscale binary (set HEADSCALE=...)"; exit 1; }
PORT="${E2E_PORT:-18080}"; CONTROL="http://127.0.0.1:$PORT"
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
die() { echo "E2E FAILED: $*"; echo "--- witbox-net log"; tail -30 "$W/net.log" 2>/dev/null || true; echo "--- headscale log"; tail -15 "$W/headscale.log" 2>/dev/null || true; exit 1; }
status() { python3 -I -c "import json,sys; print(json.load(open(sys.argv[1])).get(sys.argv[2],''))" "$W/status.json" "$1" 2>/dev/null || true; }
wait_state() { i=0; while [ "$(status state)" != "$1" ] || { [ -n "${2:-}" ] && [ -z "$(status "$2")" ]; }; do i=$((i+1)); [ $i -gt 120 ] && die "status never became $1 (is: $(cat "$W/status.json" 2>/dev/null))"; sleep 0.5; done; }
hs() { "$HEADSCALE" -c "$W/headscale.yaml" "$@"; }

curl -s -m 2 -o /dev/null "$CONTROL/health" && { echo "port $PORT is already in use (set E2E_PORT)"; exit 1; }
say "build"
go build -o "$W/witbox-net" . && go build -o "$W/backend" ./e2e/backend && go build -o "$W/client" ./e2e/client

say "headscale on $CONTROL (embedded DERP, temp sqlite)"
cat > "$W/headscale.yaml" <<YAML
server_url: $CONTROL
listen_addr: 127.0.0.1:$PORT
metrics_listen_addr: 127.0.0.1:$((PORT+1))
grpc_listen_addr: 127.0.0.1:$((PORT+2))
grpc_allow_insecure: true
noise: { private_key_path: $W/noise.key }
prefixes: { v4: 100.127.77.0/24, v6: "fd7a:115c:a1e0:77::/64", allocation: sequential }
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
ALICE_KEY="$(hs preauthkeys create --user "$(uid alice)" -o json | python3 -I -c "import json,sys; print(json.load(sys.stdin)['key'])")"
TAG_KEY="$(hs preauthkeys create --tags tag:server -o json | python3 -I -c "import json,sys; print(json.load(sys.stdin)['key'])")"

say "dummy backend on a unix socket (mode 600)"
"$W/backend" "$W/server.sock" > "$W/backend.log" 2>&1 & PIDS="$PIDS $!"

say "witbox-net, no key -> needs-login with an auth URL"
start_net() { "$W/witbox-net" --dir "$W/state" --hostname witbox --socket "$W/server.sock" --control-url "$CONTROL" --status-file "$W/status.json" --http-fallback >> "$W/net.log" 2>&1 & NET=$!; PIDS="$PIDS $NET"; }
start_net
wait_state needs-login authUrl
URL="$(status authUrl)"; echo "authUrl: $URL"; cat "$W/status.json"
[ "$(stat -c %a "$W/state")" = 700 ] || die "state dir is not mode 700"
[ "$(stat -c %a "$W/status.json")" = 600 ] || die "status file is not mode 600"

say "approve the login (what the owner does in the browser) -> running"
hs auth register --auth-id "${URL##*/}" --user owner
wait_state running dnsName
cat "$W/status.json"
[ -z "$(status authUrl)" ] || die "authUrl not cleared after login"
IP="$(python3 -I -c "import json,sys; print(json.load(open(sys.argv[1]))['tailnetIPs'][0])" "$W/status.json")"; DNS="$(status dnsName)"

say "alice (a user's device) calls the node over the tailnet: by IP and by MagicDNS name"
"$W/client" --dir "$W/alice" --control-url "$CONTROL" --authkey "$ALICE_KEY" --hostname alice-laptop --targets "$IP,$DNS" --want-login alice@example.com 2> "$W/alice.log" || die "alice checks failed (see above; $(tail -3 "$W/alice.log"))"

say "a tagged node (no user) gets no identity headers"
"$W/client" --dir "$W/tagged" --control-url "$CONTROL" --authkey "$TAG_KEY" --hostname ci-runner --targets "$IP" --want-login "" 2> "$W/tagged.log" || die "tagged-node checks failed ($(tail -3 "$W/tagged.log"))"

say "not reachable from outside the tailnet"
# tsnet's own sockets: UDP for WireGuard (magicsock), and its PeerAPI on TCP bound to the loopback device only
# (SO_BINDTODEVICE lo, shown by ss as "%lo"; PeerAPI authenticates tailnet peers itself). Nothing else may listen.
LISTEN="$(ss -H -ltnp 2>/dev/null | grep "pid=$NET," || true)"
echo "TCP listeners of witbox-net (pid $NET): ${LISTEN:-none}"; echo "UDP sockets: $(ss -H -lunp 2>/dev/null | grep -c "pid=$NET,") (WireGuard/magicsock)"
[ -z "$(echo "$LISTEN" | grep -v '%lo:' || true)" ] && echo "  [PASS] no TCP listener on a non-loopback interface" || die "witbox-net listens on TCP outside loopback"
PORTS="80 443 $(echo "$LISTEN" | sed -n 's/.*%lo:\([0-9]*\) .*/\1/p')"
# Host addresses that belong to a system Tailscale (100.64/10, fd7a:115c:a1e0::/48) are skipped: this test must not
# talk to a real tailnet. The test node's own tailnet IP is probed only when no system Tailscale would route it.
ADDRS="127.0.0.1 $(hostname -I 2>/dev/null | tr ' ' '\n' | grep -Ev '^(100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.|fd7a:115c:a1e0:)' | tr '\n' ' ')"
ip -o link show 2>/dev/null | grep -q tailscale || ADDRS="$ADDRS $IP"
for a in $ADDRS; do for port in $PORTS; do
  case "$a" in *:*) u="http://[$a]:$port/headers" ;; *) u="http://$a:$port/headers" ;; esac
  rm -f "$W/out"; code="$(curl -s -m 3 -o "$W/out" -w '%{http_code}' "$u" || true)"
  if grep -qs X-Forwarded "$W/out"; then die "backend reachable from outside the tailnet via $u"; else echo "  [PASS] $u from the host: no access to the backend (http $code)"; fi
done; done

say "SIGTERM -> clean exit; restart -> running again without a new login"
kill -TERM "$NET"; wait "$NET" && echo "  [PASS] exit code 0" || die "exit code $? on SIGTERM"
[ "$(status state)" = stopped ] && echo "  [PASS] status file says stopped" || die "status after stop: $(status state)"
start_net
wait_state running dnsName
[ "$(status dnsName)" = "$DNS" ] && echo "  [PASS] running again as $DNS, no login needed" || die "came back as $(status dnsName)"
hs nodes list -o json | python3 -I -c "import json,sys; [print('  node', n['name'], n.get('user',{}).get('name',''), n.get('tags',[]), n['ip_addresses']) for n in json.load(sys.stdin)]" || true
printf '\nE2E PASSED\n'
