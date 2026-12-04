#!/bin/bash
# Runs as "bot" (under podman --init): the X screen, the VNC socket for the WitBox app, and the XFCE session.
# The container lives as long as the session does; the server starts it again when the desktop is needed.
export HOME=/home/bot USER=bot LOGNAME=bot SHELL=/bin/bash DISPLAY=:0 LANG="${LANG:-en_US.UTF-8}" XDG_RUNTIME_DIR=/run/user/1000
cd "$HOME" || exit 1
[ -e "$HOME/.config/google-chrome/First Run" ] || cp -rnT /etc/skel "$HOME"   # a new (empty) home folder
# leftovers of a container that was killed: the X lock, and Chrome's "profile in use" marks (nothing can be running now)
rm -f /tmp/.X0-lock /tmp/.X11-unix/X0 /run/witbox/vnc.sock "$HOME"/.config/google-chrome/Singleton* "$HOME"/.witbox/chrome/Singleton* "$HOME"/.witbox/chrome/DevToolsActivePort "$HOME"/.witbox/chrome-plain
# a home folder from before the per-bot Chrome launcher: its taskbar button still starts Chrome directly
sed -i 's#^Exec=/usr/bin/google-chrome-stable#Exec=/usr/local/bin/google-chrome#' "$HOME"/.config/xfce4/panel/launcher-*/google-chrome.desktop 2>/dev/null
Xvfb :0 -screen 0 "${WITBOX_SCREEN:-1920x1200}x24" -dpi 96 -nolisten tcp 2>/dev/null &
for _ in $(seq 100); do [ -S /tmp/.X11-unix/X0 ] && break; sleep 0.1; done
xset s off -dpms s noblank 2>/dev/null
# x11vnc: no TCP port at all (-rfbport 0 -rfbportv6 0: without the second one it still listens on [::]:5900), only a unix socket in a folder that only the server's user can enter
( umask 077; while :; do x11vnc -display :0 -rfbport 0 -rfbportv6 0 -unixsock /run/witbox/vnc.sock -forever -shared -nopw -quiet -noxdamage -repeat -xkb >/dev/null 2>&1; rm -f /run/witbox/vnc.sock; sleep 1; done ) &
exec dbus-launch --exit-with-session xfce4-session
