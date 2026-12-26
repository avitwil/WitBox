#!/bin/bash
# End-to-end test on a private virtual display: the user's real screen is never touched.
#   run.sh "<task>" [extra witbox-live args]      → timeline on stderr, screenshots in $OUT
here=$(cd "$(dirname "$0")" && pwd); bin="$here/../core/target/release/witbox-live"
D=${TEST_DISPLAY:-:$((400 + RANDOM % 400))}; [ -e /tmp/.X11-unix/X${D#:} ] && { echo "display $D is in use"; exit 1; }; OUT=${OUT:-${TMPDIR:-/tmp}/witbox-live-test}; mkdir -p "$OUT"; tmp=$(mktemp -d)
Xvfb $D -screen 0 1600x1000x24 -nolisten tcp >/dev/null 2>&1 & XV=$!
sleep 1; kill -0 $XV 2>/dev/null || { echo "the test display did not start"; exit 1; }
export DISPLAY=$D NO_AT_BRIDGE=0 GTK_MODULES=gail:atk-bridge QT_ACCESSIBILITY=1 QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1 MOZ_ACCESSIBILITY=1 GNOME_ACCESSIBILITY=1
export XDG_CONFIG_HOME="$tmp/config" TASK="$1" BIN="$bin" OUT TMPD="$tmp" PAGE="${PAGE:-file://$here/form.html}"; shift; export EXTRA="$*"
dbus-run-session -- bash -c '
  /usr/libexec/at-spi-bus-launcher --launch-immediately >/dev/null 2>&1 &
  sleep 1; xfwm4 >/dev/null 2>&1 &
  mkdir -p "$TMPD/ff"; firefox --no-remote --profile "$TMPD/ff" --width 1200 --height 800 "$PAGE" >/dev/null 2>&1 &
  sleep ${WAIT:-18}
  echo "=== screen map before"; "$BIN" --map
  if [ -n "$TASK$NO_TASK" ]; then
    ( sleep ${SHOT_AT:-9}; import -window root "$OUT/during.png" ) &
    [ -n "$MOVE_AT" ] && ( sleep $MOVE_AT; xdotool mousemove 900 700 ) &
    [ -n "$CLICKS" ] && ( eval "$CLICKS" ) &
    echo "=== task"; case " $EXTRA " in *" --connect "*) L=;; *) L=--local;; esac; if [ -n "$NO_TASK" ]; then timeout ${RUN_FOR:-150} "$BIN" $L $EXTRA; else timeout ${RUN_FOR:-150} "$BIN" $L --task "$TASK" --once $EXTRA; fi
    echo "exit code $?"
    import -window root "$OUT/after.png"
    echo "=== screen map after"; "$BIN" --map 2>/dev/null
  fi
  pkill -P $$; sleep 1
' 2>&1 | grep -vE "WARNING|CRITICAL|GVFS|^$|bus can.t be made"
kill $XV 2>/dev/null; rm -rf "$tmp"
