#!/usr/bin/env bash
# Drives the real Setup window (the app under Xvfb, `--setup --auto <json>`) against tests/fake-install.sh:
# success, a failing step, a sign-in pause, an older installer, no way to elevate, app only without an installer.
# Asserts on the result the app writes and on the arguments the installer received; saves screenshots.
#   tests/setup-e2e.sh <output dir>      BIN=path/to/witbox (default target/debug/witbox)
#   XDISPLAY=<n> runs Xvfb on that display number instead of the first free one
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="${1:?output directory}"; mkdir -p "$OUT"; OUT="$(cd "$OUT" && pwd)"
BIN="${BIN:-$PWD/target/debug/witbox}"; HERE="$PWD/tests"
[ -x "$BIN" ] || { echo "build the app first (cargo build)"; exit 1; }
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
fail=0
check() { if eval "$2"; then echo "  [PASS] $1"; else echo "  [FAIL] $1"; fail=1; fi; }
field() { python3 -I -c "import json,sys; v=json.load(open(sys.argv[1]))
for k in sys.argv[2].split('.'): v=v[int(k)] if isinstance(v,list) else v.get(k,'')
print(v)" "$1" "$2" 2>/dev/null || true; }

run() { # run <name> <lang> <auto json fields> [env…]
  local name="$1" lang="$2" auto="$3"; shift 3
  local d="$W/$name"; mkdir -p "$d/cfg" "$d/home"
  cat > "$d/inner.sh" <<INNER
#!/bin/sh
"\$@" &
app=\$!
i=0
while kill -0 \$app 2>/dev/null; do
  sleep 0.7; i=\$((i+1))
  import -window root "$OUT/app-$name-\$(printf %02d \$i).png" 2>/dev/null || true
  [ \$i -gt 60 ] && kill \$app
done
wait \$app
INNER
  chmod +x "$d/inner.sh"
  # a fixed display: the previous run's Xvfb may still be letting it go
  if [ -n "${XDISPLAY:-}" ]; then for _ in $(seq 50); do [ -e "/tmp/.X$XDISPLAY-lock" ] || break; sleep 0.2; done; fi
  env WITBOX_CONFIG_DIR="$d/cfg" HOME="$d/home" XDG_DATA_HOME="$d/home/.local/share" FAKE_ARGS_OUT="$d/args" FAKE_DELAY="${FAKE_DELAY:-0.5}" \
      WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1 NO_AT_BRIDGE=1 "$@" \
      xvfb-run $([ -n "${XDISPLAY:-}" ] && echo "-n $XDISPLAY" || echo -a) -s "-screen 0 980x720x24" "$d/inner.sh" "$BIN" --setup --lang "$lang" \
      --auto "{$auto,\"pause\":900,\"exit\":true,\"linger\":1500,\"result\":\"$d/result.json\"}" > "$d/app.log" 2>&1 || true
  R="$d/result.json"; D="$d"
}

echo "== success: server and app, Hebrew"
run ok he '"what":"all","dir":"/opt/witbox-test","net":"builtin","pc":"containers","voice":true' WITBOX_INSTALL_SH="$HERE/fake-install.sh" WITBOX_SETUP_ELEVATE="/usr/bin/env"
check "phase done" '[ "$(field "$R" phase)" = done ]'
check "installer arguments follow the contract" '[ "$(tr "\n" " " < "$D/args")" = "--all --dir /opt/witbox-test --lang he --net builtin --pc containers --voice --yes --progress-json " ]'
check "8 steps, all done" '[ "$(python3 -I -c "import json,sys; s=json.load(open(sys.argv[1]))[\"steps\"]; print(len(s), all(x[\"state\"]==\"done\" for x in s))" "$R")" = "8 True" ]'
check "the first-run wizard address was taken from the installer" '[ "$(field "$R" setupUrl)" = "http://127.0.0.1:8090/setup?t=fake" ]'
check "root steps went through the elevation command" 'grep -q "root steps through: /usr/bin/env" "$R" && grep -q "elevated helper ran" "$R"'

echo "== a step fails, English"
run fail en '"what":"server","dir":"/opt/witbox-test","net":"system","pc":"vm","voice":false' WITBOX_INSTALL_SH="$HERE/fake-install.sh" WITBOX_SETUP_ELEVATE="/usr/bin/env" FAKE_MODE=fail
check "phase failed" '[ "$(field "$R" phase)" = failed ]'
check "the failing step and its message" '[ "$(field "$R" steps.2.id)/$(field "$R" steps.2.state)" = node/failed ] && field "$R" error | grep -q "npm could not install"'
check "stderr of the installer is in the log" 'grep -q "ENOTFOUND" "$R"'
check "arguments: --server-only … --no-voice" 'grep -qx -- "--server-only" "$D/args" && grep -qx -- "--no-voice" "$D/args" && grep -qx -- "vm" "$D/args"'

echo "== a sign-in pause, Hebrew"
run need he '"what":"all","dir":"/opt/witbox-test","net":"builtin","pc":"none","voice":true' WITBOX_INSTALL_SH="$HERE/fake-install.sh" WITBOX_SETUP_ELEVATE="/usr/bin/env" FAKE_MODE=need
check "phase done after the pause" '[ "$(field "$R" phase)" = done ]'
check "bots computer skipped" '[ "$(field "$R" steps.5.state)" = skipped ]'

echo "== an installer from before 1.20: raw output, English"
run legacy en '"what":"server","dir":"/opt/witbox-test","net":"builtin","pc":"none","voice":false' WITBOX_INSTALL_SH="$HERE/fake-install-legacy.sh" WITBOX_SETUP_ELEVATE="/usr/bin/env"
check "phase done, legacy mode" '[ "$(field "$R" phase)/$(field "$R" legacy)" = done/True ]'
check "only arguments the old script knows" '[ "$(tr "\n" " " < "$D/args")" = "--dir /opt/witbox-test --lang en --yes --no-voice --no-vm " ]'
check "its output is shown without colour codes" 'grep -q "1/9  System packages" "$R" && ! grep -q "\\\\u001b" "$R"'

echo "== no way to ask for administrator rights: the terminal command, Hebrew"
run terminal he '"what":"all","dir":"/opt/witbox-test","net":"builtin","pc":"vm","voice":true' WITBOX_INSTALL_SH="$HERE/fake-install.sh" WITBOX_SETUP_ELEVATE=none
check "phase terminal" '[ "$(field "$R" phase)" = terminal ]'
check "the exact command" 'field "$R" command | grep -q "^bash .*/tests/fake-install.sh. .--all. .--dir. ./opt/witbox-test. .--lang. .he. .--net. .builtin. .--pc. .vm. .--voice. .--yes.$"'
check "the installer was not run" '[ ! -e "$D/args" ]'

echo "== app only, no installer at hand: copied by the app itself, English"
run app en "\"what\":\"app\",\"dir\":\"$W/app/home/apps/witbox\"" WITBOX_INSTALL_SH="$W/missing" WITBOX_SETUP_ELEVATE=none
check "phase done" '[ "$(field "$R" phase)" = done ]'
check "the app was copied and is executable" '[ -x "$D/home/apps/witbox/witbox" ] && cmp -s "$BIN" "$D/home/apps/witbox/witbox"'
check "launcher written" 'grep -q "^Exec=\"$D/home/apps/witbox/witbox\"" "$D/home/.local/share/applications/witbox.desktop"'

echo "== no installer next to the app: downloaded from the release and checked against SHA256SUMS, Hebrew"
REL="$W/release"; mkdir -p "$REL/v"; cp "$HERE/fake-install.sh" "$REL/v/install.sh"; head -c 20000 /dev/urandom > "$REL/v/witbox-linux-x86_64.tar.gz"
( cd "$REL/v" && sha256sum install.sh witbox-linux-x86_64.tar.gz > SHA256SUMS )
# this test's own publisher: the bootstrap takes the key from WITBOX_RELEASE_KEY instead of the built-in one
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$W/pub.key" 2>/dev/null; openssl pkey -in "$W/pub.key" -pubout -out "$W/pub.pem"
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$W/other.key" 2>/dev/null
signrel() { openssl dgst -sha256 -sign "$1" "$REL/v/SHA256SUMS" | openssl base64 -A > "$REL/v/SHA256SUMS.sig"; }
signrel "$W/pub.key"
PORT=$(python3 -I -c "import socket; s=socket.socket(); s.bind(('127.0.0.1',0)); print(s.getsockname()[1])")
python3 -I -m http.server "$PORT" --bind 127.0.0.1 --directory "$REL" >/dev/null 2>&1 & HTTP=$!; sleep 0.7
run fetch he '"what":"server","dir":"/opt/witbox-test","net":"builtin","pc":"containers","voice":false' WITBOX_INSTALL_SH="$W/missing" WITBOX_SETUP_ELEVATE="/usr/bin/env" WITBOX_RELEASE_BASE="http://127.0.0.1:$PORT/v" WITBOX_RELEASE_KEY="$W/pub.pem"
check "phase done" '[ "$(field "$R" phase)" = done ]'
check "first step is the download, then the installer's own plan" '[ "$(field "$R" steps.0.id)/$(field "$R" steps.0.state)/$(field "$R" steps.1.id)" = fetch/done/packages ]'
check "the release's signature was verified" 'grep -q "signature ok: SHA256SUMS" "$R"'
check "both files were verified" 'grep -q "checksum ok: install.sh" "$R" && grep -q "checksum ok: witbox-linux-x86_64.tar.gz" "$R"'
check "the downloaded installer ran with the contract arguments" 'grep -qx -- "--server-only" "$D/args" && grep -qx -- "--progress-json" "$D/args"'
# a computer without openssl: the app checks the signature itself; when it cannot, nothing runs
NOSSL="$W/nossl"; mkdir -p "$NOSSL"; for f in /usr/bin/* /bin/*; do n="${f##*/}"; [ "$n" = openssl ] || [ -e "$NOSSL/$n" ] || ln -s "$f" "$NOSSL/$n"; done
run nossl en '"what":"server","dir":"/opt/witbox-test","net":"builtin","pc":"containers","voice":false' PATH="$NOSSL" WITBOX_INSTALL_SH="$W/missing" WITBOX_SETUP_ELEVATE="/usr/bin/env" WITBOX_RELEASE_BASE="http://127.0.0.1:$PORT/v" WITBOX_RELEASE_KEY="$W/pub.pem"
check "without openssl: the app checked the signature and the setup went on" '[ "$(field "$R" phase)" = done ] && grep -q "checked by the app" "$R" && [ -e "$D/args" ]'
echo "tampered" >> "$REL/v/witbox-linux-x86_64.tar.gz"
run tampered en '"what":"server","dir":"/opt/witbox-test","net":"builtin","pc":"containers","voice":false' WITBOX_INSTALL_SH="$W/missing" WITBOX_SETUP_ELEVATE="/usr/bin/env" WITBOX_RELEASE_BASE="http://127.0.0.1:$PORT/v" WITBOX_RELEASE_KEY="$W/pub.pem"
check "a package that does not match SHA256SUMS stops the setup" '[ "$(field "$R" phase)/$(field "$R" steps.0.state)" = failed/failed ] && field "$R" error | grep -q "checksum"'
check "the installer was not run" '[ ! -e "$D/args" ]'
( cd "$REL/v" && sha256sum install.sh witbox-linux-x86_64.tar.gz > SHA256SUMS )   # the changed package, listed: but the list is no longer the signed one
run relisted en '"what":"server","dir":"/opt/witbox-test","net":"builtin","pc":"containers","voice":false' WITBOX_INSTALL_SH="$W/missing" WITBOX_SETUP_ELEVATE="/usr/bin/env" WITBOX_RELEASE_BASE="http://127.0.0.1:$PORT/v" WITBOX_RELEASE_KEY="$W/pub.pem"
check "a list that was changed after it was signed stops the setup" '[ "$(field "$R" phase)/$(field "$R" steps.0.state)" = failed/failed ] && field "$R" error | grep -q "not signed by WitBox"'
check "the installer was not run" '[ ! -e "$D/args" ]'
signrel "$W/other.key"
run stranger en '"what":"server","dir":"/opt/witbox-test","net":"builtin","pc":"containers","voice":false' WITBOX_INSTALL_SH="$W/missing" WITBOX_SETUP_ELEVATE="/usr/bin/env" WITBOX_RELEASE_BASE="http://127.0.0.1:$PORT/v" WITBOX_RELEASE_KEY="$W/pub.pem"
check "a release signed by somebody else stops the setup" '[ "$(field "$R" phase)" = failed ] && field "$R" error | grep -q "not signed by WitBox" && [ ! -e "$D/args" ]'
rm -f "$REL/v/SHA256SUMS.sig"
run unsigned en '"what":"server","dir":"/opt/witbox-test","net":"builtin","pc":"containers","voice":false' WITBOX_INSTALL_SH="$W/missing" WITBOX_SETUP_ELEVATE="/usr/bin/env" WITBOX_RELEASE_BASE="http://127.0.0.1:$PORT/v" WITBOX_RELEASE_KEY="$W/pub.pem"
check "a release with no signature stops the setup" '[ "$(field "$R" phase)" = failed ] && field "$R" error | grep -q "not signed" && [ ! -e "$D/args" ]'
run nossl-unsigned en '"what":"server","dir":"/opt/witbox-test","net":"builtin","pc":"containers","voice":false' PATH="$NOSSL" WITBOX_INSTALL_SH="$W/missing" WITBOX_SETUP_ELEVATE="/usr/bin/env" WITBOX_RELEASE_BASE="http://127.0.0.1:$PORT/v" WITBOX_RELEASE_KEY="$W/pub.pem"
check "without openssl an unsigned release (whose checksums match) stops the setup" '[ "$(field "$R" phase)" = failed ] && field "$R" error | grep -q "openssl" && [ ! -e "$D/args" ]'
kill "$HTTP" 2>/dev/null || true

[ "$fail" = 0 ] && echo "SETUP E2E PASSED ($(ls "$OUT"/app-*.png 2>/dev/null | wc -l) screenshots in $OUT)" || { echo "SETUP E2E FAILED"; for f in "$W"/*/app.log; do echo "--- $f"; tail -15 "$f"; done; exit 1; }
