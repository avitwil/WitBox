#!/usr/bin/env bash
# Stand-in for install.sh that plays the --progress-json protocol of WitBox Setup (docs: apps/desktop/src/setup.rs).
# Used by tests/setup-e2e.sh and for developing the Setup window; it installs nothing.
#   FAKE_MODE=ok|fail|need   what to play (default ok)      FAKE_DELAY=0.4   seconds per step
#   FAKE_SETUP_URL=http://127.0.0.1:PORT/setup?t=…           the "first-run wizard" address reported at the end
#   FAKE_ARGS_OUT=file       the arguments it was called with, one per line (for assertions)
set -euo pipefail
MODE="${FAKE_MODE:-ok}"; DELAY="${FAKE_DELAY:-0.4}"
WHAT=""; DIR=""; LANG_UI=""; NET=""; PC=""; VOICE=""; YES=0; PROGRESS=0
[ -n "${FAKE_ARGS_OUT:-}" ] && printf '%s\n' "$@" > "$FAKE_ARGS_OUT"
while [ $# -gt 0 ]; do case "$1" in
  --app-only) WHAT=app; shift;; --server-only) WHAT=server; shift;; --all) WHAT=all; shift;;
  --dir) DIR="$2"; shift 2;; --lang) LANG_UI="$2"; shift 2;; --net) NET="$2"; shift 2;; --pc) PC="$2"; shift 2;;
  --voice) VOICE=1; shift;; --no-voice) VOICE=0; shift;; --yes) YES=1; shift;; --progress-json) PROGRESS=1; shift;;
  *) echo "unknown option: $1" >&2; exit 2;;
esac; done
[ "$PROGRESS" = 1 ] || { echo "this fake only speaks --progress-json" >&2; exit 2; }
# one JSON object per line: on fd 3 when the caller opened it, else on stdout with a prefix
if { : >&3; } 2>/dev/null; then emit() { printf '%s\n' "$1" >&3; }; else emit() { printf '@@WB %s\n' "$1"; }; fi
step() { emit "{\"type\":\"step\",\"id\":\"$1\",\"state\":\"$2\"${3:+,\"message\":\"$3\"}}"; }

STEPS='{"id":"files","title":{"he":"קובצי WitBox","en":"WitBox files"}}'
[ "$WHAT" = app ] || STEPS='{"id":"packages","title":{"he":"חבילות מערכת","en":"System packages"}},'"$STEPS"',{"id":"node","title":{"he":"סביבת ההרצה ומודולי השרת","en":"Runtime and server modules"}},{"id":"claude","title":{"he":"חשבון Claude","en":"Claude account"}},{"id":"voice","title":{"he":"קול עברי","en":"Hebrew voice"}},{"id":"pc","title":{"he":"המחשב של הבוטים","en":"The bots'"'"' computer"}},{"id":"service","title":{"he":"שירות ורשת","en":"Service and network"}}'
[ "$WHAT" = server ] || STEPS="$STEPS"',{"id":"app","title":{"he":"האפליקציה","en":"The app"}}'
emit "{\"type\":\"plan\",\"steps\":[$STEPS]}"
echo "fake installer: what=$WHAT dir=$DIR lang=$LANG_UI net=$NET pc=$PC voice=$VOICE"

if [ "$WHAT" != app ]; then
  step packages running "apt-get install"
  if [ -n "${WITBOX_ELEVATE:-}" ]; then echo "root steps through: $WITBOX_ELEVATE"; $WITBOX_ELEVATE /bin/sh -c 'echo "elevated helper ran as uid $(id -u)"'; else echo "root steps through: sudo"; fi
  for p in curl socat qemu-utils ffmpeg; do echo "  Setting up $p ..."; sleep "$(echo "$DELAY / 4" | bc -l)"; done
  step packages done
fi
step files running "$DIR"; sleep "$DELAY"; emit '{"type":"log","text":"WitBox 1.20.0 unpacked"}'; step files done
if [ "$WHAT" != app ]; then
  step node running "Node.js 24"; sleep "$DELAY"
  if [ "$MODE" = fail ]; then
    echo "npm error code ENOTFOUND" >&2; echo "npm error network request to https://registry.npmjs.org/ failed" >&2
    step node failed "npm could not install the server modules (no internet connection?)"; exit 1
  fi
  step node done
  step claude running
  if [ "$MODE" = need ]; then
    emit '{"type":"need","what":"claude-login","url":"https://claude.ai/oauth/authorize?code=true&client_id=fake-0000","code":"WXYZ-1234"}'
    sleep "$(echo "$DELAY * ${FAKE_NEED_FACTOR:-8}" | bc -l)"
  fi
  sleep "$DELAY"; step claude done "signed in"
  if [ "$VOICE" = 1 ]; then step voice running "700 MB"; sleep "$DELAY"; step voice done; else step voice skipped; fi
  if [ "$PC" = none ]; then step pc skipped; else step pc running "$PC"; sleep "$DELAY"; step pc done; fi
  step service running "$NET"; sleep "$DELAY"; step service done
fi
if [ "$WHAT" != server ]; then step app running; sleep "$DELAY"; step app done; fi
if [ "$WHAT" = app ]; then emit '{"type":"done"}'
else emit "{\"type\":\"done\",\"url\":\"${FAKE_URL:-}\",\"setupUrl\":\"${FAKE_SETUP_URL:-http://127.0.0.1:8090/setup?t=fake}\"}"; fi
