#!/usr/bin/env bash
# The desktop app through its built-in connection, end to end, against a local Headscale (never the system
# Tailscale): net/e2e/client.sh brings up Headscale + a dummy backend behind a server-mode sidecar, then calls
# this script again as its hook. The app starts under Xvfb with a server address that this machine cannot reach
# directly, falls back to the sidecar, shows the sign-in page, is approved as user alice, and loads the page.
# The backend's request log proves what arrived: the web view and both native sockets, with alice's identity and
# without the loopback token.
#   tests/builtin-e2e.sh <screenshot dir>      BIN=path/to/witbox (default target/debug/witbox)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
if [ -z "${E2E_DIR:-}" ]; then
  OUT="${1:?screenshot directory}"; mkdir -p "$OUT"
  SHOTS="$(cd "$OUT" && pwd)" BIN="${BIN:-$HERE/../target/debug/witbox}" E2E_HOOK="$HERE/$(basename "$0")" exec "$HERE/../../../net/e2e/client.sh"
fi
W="$E2E_DIR/app"; mkdir -p "$W/cfg" "$W/home"
printf '{"serverUrl":"%s","netMode":"auto"}\n' "$E2E_TARGET" > "$W/cfg/config.json"
STATUS="$W/cfg/data/net/status.json"
cat > "$W/inner.sh" <<'INNER'
#!/usr/bin/env bash
set -u
field() { python3 -I -c "import json,sys; print(json.load(open(sys.argv[1])).get(sys.argv[2],''))" "$STATUS" "$1" 2>/dev/null || true; }
fail() { echo "  [FAIL] $*"; kill "$APP" 2>/dev/null; exit 1; }
pass() { echo "  [PASS] $*"; }
"$BIN" & APP=$!
i=0; until [ -n "$(field authUrl)" ]; do i=$((i+1)); [ $i -gt 120 ] && fail "no sign-in link (status: $(cat "$STATUS" 2>/dev/null))"; sleep 0.5; done
URL="$(field authUrl)"; pass "direct connection failed, the sidecar started and asks for a sign-in: $URL"
sleep 2; import -window root "$SHOTS/builtin-1-sign-in.png" 2>/dev/null
"$E2E_HEADSCALE" -c "$E2E_HEADSCALE_CONF" auth register --auth-id "${URL##*/}" --user alice >/dev/null || fail "headscale register"
i=0; until grep -q '"url":"/report"' "$E2E_REQUESTS" 2>/dev/null; do i=$((i+1)); [ $i -gt 160 ] && fail "the page never reported back (requests: $(cut -c1-80 "$E2E_REQUESTS" | tr '\n' ' '))"; sleep 0.5; done
i=0; until [ "$(grep -c '"url":"/ws/' "$E2E_REQUESTS")" -ge 2 ]; do i=$((i+1)); [ $i -gt 160 ] && fail "the native sockets did not connect"; sleep 0.5; done
sleep 1.5; import -window root "$SHOTS/builtin-2-page.png" 2>/dev/null
python3 -I - "$E2E_REQUESTS" "$E2E_SERVER_DNS" <<'PY' || fail "request log assertions"
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1])]; dns = sys.argv[2]; ok = True
def check(c, msg):
    global ok; ok &= bool(c); print("  [%s] %s" % ("PASS" if c else "FAIL", msg))
raw = open(sys.argv[1]).read().lower()
check("x-witbox-net-token" not in raw and "wb_net" not in raw and "__wb" not in raw, "no token header, token cookie or bootstrap URL in any of the %d requests the backend saw" % len(rows))
logins = {r["headers"].get("Tailscale-User-Login", [""])[0] for r in rows}
check(logins == {"alice@example.com"}, "every request carries the app node's tailnet identity: %s" % logins)
check(all(r["host"] == dns for r in rows), "Host is the server's name on every request")
page = [r for r in rows if r["url"] == "/"]
check(page and "WitBoxApp/" in page[0]["headers"].get("User-Agent", [""])[0], "the web view loaded / (User-Agent %s)" % (page[0]["headers"].get("User-Agent", ["?"])[0][-28:] if page else "-"))
rep = json.loads([r for r in rows if r["url"] == "/report"][-1]["body"]); print("  page report:", json.dumps(rep))
check(rep.get("login") == "alice@example.com" and rep.get("host") == dns, "same-origin fetch from the page went through")
check(rep.get("ws") == "echo:from the web view", "WebSocket from the page (Origin rewritten for the server): %r" % rep.get("ws"))
check(rep.get("origin", "").startswith("http://127.0.0.1:") and rep.get("secure") is True, "page origin %s is a secure context" % rep.get("origin"))
check(rep.get("cookie") == "", "the token cookie is HttpOnly (document.cookie is empty)")
dev = rep.get("device") or {}
check(dev.get("netMode") == "builtin" and dev.get("netAvailable") is True, "bridge getDeviceInfo.netMode = %r" % dev.get("netMode"))
ws = sorted(r["url"].split("?")[0] for r in rows if r["url"].startswith("/ws/"))
check(ws[:2] == ["/ws/device", "/ws/notify"], "native sockets arrived: %s" % ws)
sys.exit(0 if ok else 1)
PY
grep -q "ws/notify: connected" "$WITBOX_CONFIG_DIR/data/witbox.log" && grep -q "ws/device: connected" "$WITBOX_CONFIG_DIR/data/witbox.log" && pass "the app logged both native sockets as connected" || fail "native sockets not connected in the app log"
TOKEN_HITS="$(grep -c -i "x-witbox-net-token\|/__wb/enter?t=" "$WITBOX_CONFIG_DIR/data/witbox.log" "$WITBOX_CONFIG_DIR/data/witbox-net.log" | awk -F: '{s+=$2} END {print s}')"
[ "$TOKEN_HITS" = 0 ] && pass "no token in the app log or the sidecar log" || fail "token material in a log"
NET="$(pgrep -P "$APP" -f 'witbox-net client' || true)"; [ -n "$NET" ] || fail "no sidecar child process"
kill -KILL "$APP"; i=0; while kill -0 "$NET" 2>/dev/null; do i=$((i+1)); [ $i -gt 100 ] && fail "the sidecar (pid $NET) outlived the killed app"; sleep 0.1; done
pass "app killed with SIGKILL: the sidecar (pid $NET) exited by itself, no orphan"
INNER
chmod +x "$W/inner.sh"; export STATUS BIN SHOTS
env WITBOX_CONFIG_DIR="$W/cfg" HOME="$W/home" WITBOX_NET_BIN="$E2E_NET_BIN" WITBOX_NET_CONTROL_URL="$E2E_CONTROL" \
    WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1 NO_AT_BRIDGE=1 \
    xvfb-run -a -s "-screen 0 1180x800x24" "$W/inner.sh" 2> "$W/app.stderr" || { echo "--- app log"; tail -25 "$W/cfg/data/witbox.log" 2>/dev/null; echo "--- sidecar log"; tail -8 "$W/cfg/data/witbox-net.log" 2>/dev/null; exit 1; }
echo "DESKTOP BUILT-IN CONNECTION E2E PASSED"
