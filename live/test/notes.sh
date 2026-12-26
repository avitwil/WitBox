#!/bin/bash
# Variant of run.sh for a plain GTK app (Mousepad). A11Y=0 starts it with no accessibility tree, to exercise the OCR path.
here=$(cd "$(dirname "$0")" && pwd); bin="$here/../core/target/release/witbox-live"
D=:$((400 + RANDOM % 400)); [ -e /tmp/.X11-unix/X${D#:} ] && { echo "display $D is in use"; exit 1; }; OUT=${OUT:-${TMPDIR:-/tmp}/witbox-live-test}; mkdir -p "$OUT"; tmp=$(mktemp -d)
Xvfb $D -screen 0 1600x1000x24 -nolisten tcp >/dev/null 2>&1 & XV=$!
sleep 1; kill -0 $XV 2>/dev/null || { echo "the test display did not start"; exit 1; }
export DISPLAY=$D NO_AT_BRIDGE=0 GTK_MODULES=gail:atk-bridge TASK="$1" BIN="$bin" OUT TMPD="$tmp" A11Y=${A11Y:-1} NAME=${NAME:-notes}
dbus-run-session -- bash -c '
  /usr/libexec/at-spi-bus-launcher --launch-immediately >/dev/null 2>&1 &
  sleep 1; xfwm4 >/dev/null 2>&1 &
  printf "Shopping list\n" > "$TMPD/list.txt"
  if [ "$A11Y" = 0 ]; then NO_AT_BRIDGE=1 GTK_MODULES= mousepad "$TMPD/list.txt" >/dev/null 2>&1 & else mousepad "$TMPD/list.txt" >/dev/null 2>&1 & fi
  sleep ${WAIT:-10}
  echo "=== screen map before"; "$BIN" --map 2>&1 | head -${HEAD:-14}
  echo "=== task"; timeout 150 "$BIN" --local --task "$TASK" --once
  echo "exit code $?"; import -window root "$OUT/$NAME.png"
  pkill -P $$; sleep 1
' 2>&1 | grep -vE "WARNING|CRITICAL|GVFS|^$|bus can.t be made|MESA"
kill $XV 2>/dev/null; rm -rf "$tmp"
