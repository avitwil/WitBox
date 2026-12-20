#!/usr/bin/env bash
# WitBox installer for Linux — created by Avi Twil.  https://witbox.avitwil.io
#
# Installs the WitBox SERVER on this machine (reachable only over your own Tailscale network), the WitBox desktop
# APP (the window that connects to a server), or both. Run it as your normal user:
#
#     ./install.sh                  asks what to install and where
#     ./install.sh --server-only    the server            (this is also what --yes without a mode installs,
#     ./install.sh --app-only       the desktop app        so `witbox update` and scripts written for earlier
#     ./install.sh --all            both                   versions keep doing what they did)
#
# Put it next to witbox-linux-x86_64.tar.gz (and witbox-linux-x86_64 for the app) to install from those files;
# without them the latest release is downloaded from GitHub and verified against its SHA256SUMS (a download that cannot
# be verified is not used; files placed next to the script are used as they are — there is nothing to compare them with).
# Supported: x86_64 Linux — Debian/Ubuntu/Kali/Mint (apt), Fedora/RHEL family (dnf), Arch/Manjaro (pacman),
# openSUSE (zypper). The app install needs no root at all. Running it again over an existing install upgrades it:
# data is kept, and the choices made before (network, the bots' computer) stay unless a flag changes them.
#
# ROOT. Everything that needs root is ONE block, the function root_steps below: system packages, the install folder,
# Tailscale (only with --net system), what containers need (--pc containers), the two systemd units, one sudoers
# rule (start/stop the WitBox services, nothing else) and the `witbox` command. It runs once, before anything else is
# installed; nothing after it needs a password. In a terminal the script runs it through sudo. A graphical caller
# elevates once by itself and then tells this script that it is done:
#     pkexec /path/install.sh --root-steps user=<login> dir=<dir> net=builtin|system pc=vm|containers|none service=systemd|process|none
#     /path/install.sh --server-only --root-done --progress-json …the same choices as flags…
# or it sets WITBOX_ELEVATE to its elevation program (for example /usr/bin/pkexec): the root block is then run as
#     $WITBOX_ELEVATE /bin/bash /path/install.sh --root-steps user=… dir=… net=… pc=… service=… stt=…      (one call)
# (with neither, and without a terminal, the script tries `sudo -n`, then pkexec, by itself).
#
# PROGRESS FOR A GRAPHICAL CALLER (--progress-json). One JSON object per line, on file descriptor 3 when the caller
# opened it, otherwise on stdout as lines that start with "@@WB ":
#     {"type":"plan","steps":[{"id":"packages","title":{"he":"…","en":"…"}},…]}        first
#     {"type":"step","id":"…","state":"running"|"done"|"failed"|"skipped","message":"…"}
#                                    "skipped" with "pending":"net-login"|"tailscale-login": the step is over but the
#                                    sign-in it showed has not happened yet (the link stays valid); never "done" then
#     {"type":"log","text":"…"}
#     {"type":"need","what":"claude-login"|"tailscale-login"|"net-login","url":"…","code":"…"}   the user must open a link;
#                                                              the script keeps waiting (--net-wait) and then ends the step
#     {"type":"done","url":"https://…","setupUrl":"http://127.0.0.1:<port>/setup?t=<token>"}   last ("" when not known:
#                                    no address before the network is signed in; no setupUrl on an upgrade or app-only)
#     {"type":"error","step":"…","message":"…"}                                                 last, instead of done
# With this flag nothing is ever asked on the terminal: answers come from the flags, and what is missing takes the
# recommended default. The readable output still goes to stdout/stderr.
set -euo pipefail

REPO="${WITBOX_REPO:-avitwil/WitBox}"
PKG_NAME="witbox-linux-x86_64.tar.gz"; APP_NAME="witbox-linux-x86_64"
NODE_MAJOR=24
NOVNC_VERSION=1.6.0
WHISPER_VER=v1.9.6   # whisper.cpp release tag; the same one live/win-setup/whisper.sh builds for the Windows tool
DIR=""; APP_DIR=""; LANG_UI=""; USER_NAME=""; VM_RAM=""; VM_CPU=""; MODE=""; NET_OPT=""; PC_OPT=""; SERVICE=""; NET_WAIT=""
PC_BUILD=1; WITH_VOICE=""; BUG_REPORTS=""; WITH_STT=0; ASSUME_YES=0; DEPS_ONLY=0; DO_UNINSTALL=0; SKIP_CLAUDE=0; PROGRESS=0; ROOT_DONE=0; AUTOSTART=""; ALLOW_DOWNGRADE=0; PRINT_ROOT_ARGS=0

usage() { cat <<'USAGE'
WitBox installer

  ./install.sh [--server-only | --app-only | --all] [options]

What to install (asked when none is given; with --yes: --server-only)
  --server-only      the WitBox server
  --app-only         the WitBox desktop app (no root needed)
  --all              both

Where
  --dir DIR          the server's folder (default /opt/witbox). With --app-only: the app's folder
  --app-dir DIR      the app's folder (default ~/.local/opt/witbox)
  --autostart        start the app when you log in        --no-autostart   do not (default)

Server choices (each is asked, with a recommendation from a check of this machine, unless given)
  --net builtin|system     builtin: WitBox joins your Tailscale network by itself, nothing else to install
                           system:  uses the Tailscale installed on this machine (installed if missing)
  --pc vm|containers|none  the bots' computer: one shared virtual machine (needs /dev/kvm and 7 GB RAM),
                           a small container per bot (podman), or none. auto = the best this machine can run
  --no-vm            keep the choice but do not build the bots' computer now (later: witbox setup computer)
  --vm-ram GB        memory for the shared computer (default: half of the RAM, 4-16 GB)
  --vm-cpus N        CPU cores for the shared computer (default: half of the cores, 2-6)
  --lang he|en       interface language (default: asked; Hebrew if the system locale is Hebrew)
  --name NAME        how the bots should call you
  --skip-claude      do not offer the Claude sign-in now (providers are connected in the setup wizard afterwards)
  --voice | --no-voice     the local voices for voice chat, Hebrew and English (default when the language is Hebrew; ~2.2 GB)
  --stt              build whisper.cpp for server-side speech recognition (~600 MB)
  --bug-reports | --no-bug-reports   allow (or not) bug reports with no personal information and no chat history.
                           Asked on a new install with a terminal (default: no); a report is only ever sent after you
                           read and approve it. Can be changed later in Settings → Bug reports

How
  --yes              ask nothing, take the recommended defaults; do not wait for sign-ins
  --net-wait SEC     how long to wait for the network sign-in before going on (default 900; 0 with --yes)
  --service systemd|process|none   systemd: a service that starts with the machine (default where systemd runs)
                           process: start the server now as a plain background process (containers, WSL without systemd)
                           none:    install only, start nothing            (--no-service = --service none)
  --progress-json    machine-readable progress for a graphical caller (see the top of this file)
  --root-steps …     run only the root block (as root); --root-done: the caller has already run it
  --deps-only        only run the root block (system packages and so on), then stop
  --allow-downgrade  install a release that is OLDER than the one installed (refused otherwise)
  --print-root-args  print the arguments the root block would get, and stop (for a caller that runs the root block itself)
  --uninstall        remove WitBox (with --app-only: only the app). Data is kept unless you confirm deleting it
  -h, --help
USAGE
}
ROOT_ARGS=()
while [ $# -gt 0 ]; do case "$1" in
  --server-only) MODE=server; shift;; --app-only) MODE=app; shift;; --all) MODE=all; shift;;
  --dir) DIR="$2"; shift 2;; --app-dir) APP_DIR="$2"; shift 2;; --autostart) AUTOSTART=1; shift;; --no-autostart) AUTOSTART=0; shift;;
  --net) NET_OPT="$2"; shift 2;; --pc) PC_OPT="$2"; shift 2;; --no-vm) PC_BUILD=0; shift;;
  --lang) LANG_UI="$2"; shift 2;; --name) USER_NAME="$2"; shift 2;;
  --vm-ram) VM_RAM="$2"; shift 2;; --vm-cpus) VM_CPU="$2"; shift 2;;
  --voice) WITH_VOICE=1; shift;; --no-voice) WITH_VOICE=0; shift;; --bug-reports) BUG_REPORTS=1; shift;; --no-bug-reports) BUG_REPORTS=0; shift;; --stt) WITH_STT=1; shift;; --skip-claude) SKIP_CLAUDE=1; shift;;
  --yes|-y) ASSUME_YES=1; shift;; --net-wait) NET_WAIT="$2"; shift 2;; --service) SERVICE="$2"; shift 2;; --no-service) SERVICE=none; shift;;
  --progress-json) PROGRESS=1; shift;; --root-done) ROOT_DONE=1; shift;; --root-steps) shift; ROOT_ARGS=("$@"); MODE=root; break;;
  --deps-only) DEPS_ONLY=1; shift;; --allow-downgrade) ALLOW_DOWNGRADE=1; shift;; --print-root-args) PRINT_ROOT_ARGS=1; shift;; --uninstall) DO_UNINSTALL=1; shift;;
  -h|--help) usage; exit 0;; *) echo "unknown option: $1" >&2; usage; exit 2;;
esac; done
case "$NET_OPT" in ""|builtin|system) ;; *) echo "--net takes builtin or system" >&2; exit 2;; esac
case "$PC_OPT" in ""|vm|containers|none) ;; auto) PC_OPT="";; *) echo "--pc takes vm, containers, none or auto" >&2; exit 2;; esac
case "$SERVICE" in ""|systemd|process|none) ;; *) echo "--service takes systemd, process or none" >&2; exit 2;; esac
case "$NET_WAIT" in ""|*[!0-9]*) [ -z "$NET_WAIT" ] || { echo "--net-wait takes a number of seconds" >&2; exit 2; };; esac

# ====================================================================================================================
# THE ROOT BLOCK. Self-contained (it is also sent to `sudo bash -c` as text): uses nothing defined outside it.
# Arguments, all key=value: user dir net pc service stt. Safe to run again; never touches data.
# ====================================================================================================================
root_steps() {
  local a RUSER="" RDIR="/opt/witbox" RNET=builtin RPC=none RSVC=systemd RSTT=0
  for a in "$@"; do case "$a" in user=*) RUSER="${a#user=}";; dir=*) RDIR="${a#dir=}";; net=*) RNET="${a#net=}";; pc=*) RPC="${a#pc=}";; service=*) RSVC="${a#service=}";; stt=*) RSTT="${a#stt=}";; *) echo "root steps: unknown argument $a" >&2; return 2;; esac; done
  say() { printf '  [root] %s\n' "$*"; }
  [ "$(id -u)" = 0 ] || { echo "the root steps must run as root" >&2; return 1; }
  # who and where: a real, non-root account, and a folder that is WitBox's own
  [ -n "$RUSER" ] && id "$RUSER" >/dev/null 2>&1 && [ "$(id -u "$RUSER")" != 0 ] || { echo "root steps: user=<your login> is required (an existing account that is not root)" >&2; return 2; }
  case "$RDIR" in /*) ;; *) echo "root steps: dir must be an absolute path" >&2; return 2;; esac
  case "$RDIR" in *[!A-Za-z0-9._/-]*|*/../*|*/..) echo "root steps: dir may hold only letters, digits, . _ - and /" >&2; return 2;; esac
  case "${RDIR%/}" in ""|/bin|/boot|/dev|/etc|/home|/lib|/lib64|/opt|/proc|/root|/run|/sbin|/srv|/sys|/tmp|/usr|/usr/local|/var) echo "root steps: $RDIR is a system folder; choose a folder for WitBox alone" >&2; return 2;; esac
  if [ -d "$RDIR" ] && [ -n "$(ls -A "$RDIR" 2>/dev/null)" ] && [ ! -f "$RDIR/VERSION" ] && [ ! -d "$RDIR/data" ]; then echo "root steps: $RDIR exists and is not a WitBox folder; choose an empty one" >&2; return 2; fi
  case "$RNET" in builtin|system) ;; *) echo "root steps: net=builtin|system" >&2; return 2;; esac
  case "$RPC" in vm|containers|none) ;; *) echo "root steps: pc=vm|containers|none" >&2; return 2;; esac
  case "$RSVC" in systemd|process|none) ;; *) echo "root steps: service=systemd|process|none" >&2; return 2;; esac
  local RGROUP RHOME RUID; RGROUP="$(id -gn "$RUSER")"; RUID="$(id -u "$RUSER")"; RHOME="$(getent passwd "$RUSER" | cut -d: -f6)"
  has() { command -v "$1" >/dev/null 2>&1; }

  # ---- 1. system packages: what every server needs, plus what the chosen computer for the bots needs
  local PM="" p BASE VMP CTP
  for p in apt-get dnf pacman zypper; do has "$p" && { PM="$p"; break; }; done
  [ -n "$PM" ] || { echo "no supported package manager found (apt, dnf, pacman or zypper)" >&2; return 1; }
  case "$PM" in
    apt-get) BASE="ca-certificates curl tar xz-utils openssl socat openssh-client ffmpeg procps python3 bubblewrap"
             VMP="xorriso qemu-system-x86 qemu-utils xvfb x11vnc xdotool xclip imagemagick"; CTP="podman passt uidmap slirp4netns nftables"
             inst() { env DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends "$@"; }; apt-get update -q >/dev/null 2>&1 || say "apt-get update failed; continuing";;
    dnf)     BASE="ca-certificates curl tar xz openssl socat openssh-clients procps-ng python3 bubblewrap"
             VMP="xorriso qemu-kvm qemu-img xorg-x11-server-Xvfb x11vnc xdotool xclip ImageMagick freerdp"; CTP="podman passt shadow-utils nftables"
             inst() { dnf install -y -q "$@"; };;
    pacman)  BASE="ca-certificates curl tar xz openssl socat openssh ffmpeg procps-ng python bubblewrap"
             VMP="libisoburn qemu-base xorg-server-xvfb x11vnc xdotool xclip imagemagick freerdp"; CTP="podman passt nftables"
             # no "pacman -Sy" up front: refreshing the package lists without upgrading leaves Arch half-updated. The lists are
             # refreshed only when a package cannot be found with the ones the system has
             inst() { pacman -S --noconfirm --needed "$@" || { pacman -Sy --noconfirm >/dev/null 2>&1; pacman -S --noconfirm --needed "$@"; }; };;
    zypper)  BASE="ca-certificates curl tar xz openssl socat openssh-clients ffmpeg procps python3 bubblewrap"
             VMP="xorriso qemu-x86 qemu-tools xorg-x11-server-Xvfb x11vnc xdotool xclip ImageMagick freerdp"; CTP="podman passt nftables"
             inst() { zypper --non-interactive install --no-recommends "$@"; };;
  esac
  local PKGS="$BASE"; [ "$RPC" = vm ] && PKGS="$PKGS $VMP"; [ "$RPC" = containers ] && PKGS="$PKGS $CTP"
  [ "$RSTT" = 1 ] && case "$PM" in apt-get) PKGS="$PKGS git cmake g++ make";; pacman) PKGS="$PKGS git cmake gcc make";; *) PKGS="$PKGS git cmake gcc-c++ make";; esac
  say "system packages ($PM): $PKGS"
  # shellcheck disable=SC2086
  inst $PKGS >/dev/null 2>&1 || { say "installing everything at once failed; installing package by package"; for p in $PKGS; do inst "$p" >/dev/null 2>&1 || say "could not install $p"; done; }
  case "$PM" in
    apt-get) [ "$RPC" != vm ] || has xfreerdp3 || has xfreerdp || inst freerdp3-x11 >/dev/null 2>&1 || inst freerdp2-x11 >/dev/null 2>&1 || true;;
    dnf)     has ffmpeg || inst ffmpeg-free >/dev/null 2>&1 || inst ffmpeg >/dev/null 2>&1 || true;;
    zypper)  [ "$RPC" != vm ] || has Xvfb || inst xorg-x11-server-extra >/dev/null 2>&1 || true;;
  esac
  for p in curl tar xz openssl; do has "$p" || { echo "$p could not be installed, and nothing works without it$([ "$PM" = pacman ] && echo '. On Arch, update the system first (sudo pacman -Syu) and run the installer again')" >&2; return 1; }; done

  # ---- 2. the install folder, owned by the user the server runs as
  mkdir -p "$RDIR"; chown "$RUSER:$RGROUP" "$RDIR"; say "folder $RDIR (owner $RUSER)"

  local SD=0; has systemctl && [ -d /run/systemd/system ] && SD=1
  # ---- 3. Tailscale, only when the server uses the machine's own (net=system); the user may then run it without root
  if [ "$RNET" = system ]; then
    if ! has tailscale; then say "installing Tailscale"; curl -fsSL https://tailscale.com/install.sh | sh >/dev/null 2>&1 || { echo "could not install Tailscale — install it from https://tailscale.com/download and run the installer again" >&2; return 1; }; fi
    [ "$SD" = 1 ] && systemctl enable --now tailscaled >/dev/null 2>&1 || true
    tailscale set --operator="$RUSER" >/dev/null 2>&1 || say "could not make $RUSER the Tailscale operator yet (after signing in: sudo tailscale set --operator=$RUSER)"
  fi

  # ---- 4. what rootless containers need: id ranges for the user, and a user session that outlives logins
  if [ "$RPC" = containers ]; then
    local f next
    for f in /etc/subuid /etc/subgid; do
      touch "$f"
      if ! grep -q "^$RUSER:" "$f"; then next="$(awk -F: 'BEGIN{m=100000} {e=$2+$3; if (e>m) m=e} END{print m}' "$f")"; echo "$RUSER:$next:65536" >> "$f"; say "$f: 65536 ids for $RUSER from $next"; fi
    done
    [ "$SD" = 1 ] && has loginctl && { loginctl enable-linger "$RUSER" >/dev/null 2>&1 && say "the user session of $RUSER stays up without a login (linger)" || say "could not enable linger for $RUSER"; }
    has podman || say "podman is missing: the bots' computers will not start until it is installed"
  fi
  # ---- 5. the virtual machine: the user may open /dev/kvm
  [ "$RPC" = vm ] && getent group kvm >/dev/null && usermod -aG kvm "$RUSER" || true

  # ---- 6. the services, the one sudoers rule, and the `witbox` command
  if [ "$RSVC" = systemd ]; then
    [ "$SD" = 1 ] || { echo "systemd is not running here: use --service process (or none)" >&2; return 1; }
    local XDG="" AFTER="network-online.target"; [ "$RNET" = system ] && AFTER="$AFTER tailscaled.service"
    [ "$RPC" = containers ] && { XDG=" XDG_RUNTIME_DIR=/run/user/$RUID"; AFTER="$AFTER user@$RUID.service"; } # rootless podman keeps its state in the user's runtime folder
    cat > /etc/systemd/system/witbox.service <<UNIT
[Unit]
Description=WitBox server (reachable only over your tailnet)
After=$AFTER witbox-vm.service
Wants=network-online.target
[Service]
User=$RUSER
WorkingDirectory=$RDIR/server
Environment=HOME=$RHOME PATH=$RDIR/runtime/node/bin:$RHOME/.local/bin:/usr/local/bin:/usr/bin:/bin$XDG
ExecStart=$RDIR/runtime/node/bin/node index.mjs
Restart=always
RestartSec=3
KillMode=control-group
[Install]
WantedBy=multi-user.target
UNIT
    cat > /etc/systemd/system/witbox-vm.service <<UNIT
[Unit]
Description=WitBox shared computer for the bots (Ubuntu under QEMU/KVM)
After=network.target
ConditionPathExists=$RDIR/data/vm_ready
[Service]
User=$RUSER
ExecStart=$RDIR/vm/run-vm.sh
ExecStop=/bin/sh -c 'echo system_powerdown | socat - unix:$RDIR/vm/monitor.sock; sleep 40'
TimeoutStopSec=90
Restart=on-failure
[Install]
WantedBy=multi-user.target
UNIT
    # the user may start and stop these two services — and nothing else — without a password: the installer and
    # `witbox restart` after it, and the server itself for the shared computer (snapshot and reset from Settings)
    local SC="" v u b
    for b in /usr/bin/systemctl /bin/systemctl; do for v in start stop restart; do for u in witbox witbox-vm; do SC="$SC${SC:+, }$b $v $u"; done; done; done
    mkdir -p /etc/sudoers.d; printf '%s ALL=(root) NOPASSWD: %s\n' "$RUSER" "$SC" > /etc/sudoers.d/witbox; chmod 440 /etc/sudoers.d/witbox
    if has visudo && ! visudo -cf /etc/sudoers.d/witbox >/dev/null 2>&1; then rm -f /etc/sudoers.d/witbox; say "the sudoers rule was rejected: starting the services will ask for the password"; fi
    systemctl daemon-reload; systemctl enable witbox witbox-vm >/dev/null 2>&1 || true
    say "services witbox and witbox-vm are registered (started by the installer when the files are in place)"
  fi
  mkdir -p /usr/local/bin
  printf '#!/bin/sh\n# WitBox control command: the real one lives in the install folder, so an update never leaves this one behind\nexec "%s/bin/witbox" "$@"\n' "$RDIR" > /usr/local/bin/witbox; chmod 755 /usr/local/bin/witbox
  say "done"
}

if [ "$MODE" = root ]; then root_steps "${ROOT_ARGS[@]}"; exit $?; fi

# ====================================================================================================================
# output: people on stdout/stderr, a graphical caller on fd 3 (or "@@WB " lines)
# ====================================================================================================================
c_b=$'\033[1m'; c_c=$'\033[1;36m'; c_g=$'\033[1;32m'; c_y=$'\033[1;33m'; c_r=$'\033[1;31m'; c_0=$'\033[0m'
[ -t 1 ] || { c_b=""; c_c=""; c_g=""; c_y=""; c_r=""; c_0=""; }
PFD=1; if [ "$PROGRESS" = 1 ] && { true >&3; } 2>/dev/null; then PFD=3; fi
jesc() { local s="$1"; s="${s//\\/\\\\}"; s="${s//\"/\\\"}"; s="${s//$'\n'/\\n}"; s="${s//$'\t'/ }"; printf '%s' "$s" | LC_ALL=C tr -d '\000-\037'; }
emit() { [ "$PROGRESS" = 1 ] || return 0; if [ "$PFD" = 3 ]; then printf '%s\n' "$1" >&3; else printf '@@WB %s\n' "$1"; fi; }
CUR=""; CUR_OPEN=0; STEP_N=0; STEP_TOTAL=0
plog() { emit "{\"type\":\"log\",\"text\":\"$(jesc "$1")\"}"; }
ok()   { printf '%s  ✓ %s%s\n' "$c_g" "$*" "$c_0"; plog "$*"; }
warn() { printf '%s  ! %s%s\n' "$c_y" "$*" "$c_0"; plog "! $*"; }
info() { printf '  %s\n' "$*"; plog "$*"; }
sbegin() { CUR="$1"; CUR_OPEN=1; STEP_N=$((STEP_N + 1)); printf '\n%s==> %s/%s  %s%s\n' "$c_c" "$STEP_N" "$STEP_TOTAL" "$2" "$c_0"; emit "{\"type\":\"step\",\"id\":\"$1\",\"state\":\"running\",\"message\":\"\"}"; }
send() { [ "$CUR_OPEN" = 1 ] || return 0; CUR_OPEN=0; emit "{\"type\":\"step\",\"id\":\"$CUR\",\"state\":\"$1\",\"message\":\"$(jesc "${2:-}")\"}"; }   # send done|skipped "message"
# send_pending WHAT "message": the step ends while a sign-in it asked for has not happened yet. "skipped" (a state every
# caller knows) plus "pending": what is still waited for — never "done" while the user still has to sign in.
send_pending() { [ "$CUR_OPEN" = 1 ] || return 0; CUR_OPEN=0; emit "{\"type\":\"step\",\"id\":\"$CUR\",\"state\":\"skipped\",\"pending\":\"$1\",\"message\":\"$(jesc "${2:-}")\"}"; }
die()  { trap - ERR; printf '%s  ✗ %s%s\n' "$c_r" "$*" "$c_0" >&2; send failed "$*"; emit "{\"type\":\"error\",\"step\":\"$CUR\",\"message\":\"$(jesc "$*")\"}"; exit 1; }
trap 'die "the installer stopped unexpectedly (line $LINENO). The output above says where."' ERR
have() { command -v "$1" >/dev/null 2>&1; }
# Questions: never with --yes or --progress-json. When the script itself came through a pipe (curl … | bash) the
# answers are read from the terminal directly.
ASK_FD=""; if [ "$ASSUME_YES" = 0 ] && [ "$PROGRESS" = 0 ]; then if [ -t 0 ]; then ASK_FD=0; elif [ -t 1 ] && { exec 9</dev/tty; } 2>/dev/null; then ASK_FD=9; fi; fi
ask()  { # ask "question" default -> answer in REPLY
  if [ -z "$ASK_FD" ]; then REPLY="$2"; return 0; fi
  read -r -u "$ASK_FD" -p "$1 [$2]: " REPLY || true; REPLY="${REPLY:-$2}"; }
yesno() { ask "$1 (y/n)" "$2"; case "$REPLY" in y|Y|yes|כן) return 0;; *) return 1;; esac; }

printf '%s\n' "$c_b" '  __        ___ _   ____' ' \ \      / (_) |_| __ )  _____  __' '  \ \ /\ / /| | __|  _ \ / _ \ \/ /' '   \ V  V / | | |_| |_) | (_) >  <' '    \_/\_/  |_|\__|____/ \___/_/\_\   by Avi Twil' "$c_0"

[ "$(uname -s)" = Linux ] || die "this installer is for Linux. On Windows: irm https://witbox.avitwil.io/install.ps1 | iex   (or run WitBox-Setup.exe)."
[ "$(uname -m)" = x86_64 ] || die "only x86_64 is supported (this machine is $(uname -m))."
[ "$(id -u)" != 0 ] || die "run this as your normal user, not as root — the bots run under your account. Root is asked for once, when needed."
RUN_USER="$(id -un)"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
SYSTEMD=0; have systemctl && [ -d /run/systemd/system ] && SYSTEMD=1

# Run the root block: sudo when it needs no password or there is a terminal to type one into, else pkexec (a
# graphical password prompt). The block is handed over as text, so this works when the script itself came through a pipe.
run_root() {
  [ "$ROOT_DONE" = 1 ] && { info "the root steps were run by the caller (--root-done)"; return 0; }
  local body; body="$(declare -f root_steps); root_steps \"\$@\""
  # a graphical caller names its own way to become root (pkexec's path): ONE call, everything it needs as arguments,
  # since pkexec resets the environment and the working folder. The script file itself is run when there is one.
  if [ -n "${WITBOX_ELEVATE:-}" ]; then
    if [ -f "$SRC_DIR/$(basename "${BASH_SOURCE[0]:-$0}")" ]; then "$WITBOX_ELEVATE" /bin/bash "$SRC_DIR/$(basename "${BASH_SOURCE[0]:-$0}")" --root-steps "$@"; else "$WITBOX_ELEVATE" /bin/bash -c "$body" witbox-root "$@"; fi
    return
  fi
  if have sudo && sudo -n true 2>/dev/null; then sudo bash -c "$body" witbox-root "$@"
  elif have sudo && [ "$PROGRESS" = 0 ] && { [ -t 0 ] || [ -n "$ASK_FD" ]; }; then info "administrator rights are needed once (system packages, the service): sudo may ask for your password"; sudo bash -c "$body" witbox-root "$@"
  elif have pkexec && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then pkexec bash -c "$body" witbox-root "$@"
  else die "administrator rights are needed once and there is no way to ask for them here. Run:  sudo bash $SRC_DIR/install.sh --root-steps $*   and then this installer again with --root-done"; fi
}

# ---------------------------------------------------------------- what to install
if [ -z "$MODE" ]; then
  if [ "$DO_UNINSTALL" = 1 ] || [ "$DEPS_ONLY" = 1 ] || [ -z "$ASK_FD" ]; then MODE=server
  else
    printf '\n  What would you like to install?\n    1) the WitBox server   — the bots live here; one machine that stays on\n    2) the WitBox app      — a window on this computer that connects to a server\n    3) both\n'
    ask "Choose 1, 2 or 3" 1; case "$REPLY" in 2|app) MODE=app;; 3|both|all) MODE=all;; *) MODE=server;; esac
  fi
fi
if [ "$MODE" = app ]; then [ -n "$APP_DIR" ] || APP_DIR="$DIR"; DIR=""; fi
[ -n "$APP_DIR" ] || APP_DIR="$HOME/.local/opt/witbox"
[ -n "$DIR" ] || DIR="/opt/witbox"
case "$DIR" in /*) ;; *) DIR="$PWD/$DIR";; esac; case "$APP_DIR" in /*) ;; *) APP_DIR="$PWD/$APP_DIR";; esac
if [ -n "$ASK_FD" ] && [ "$DO_UNINSTALL" = 0 ]; then
  [ "$MODE" = app ] || { ask "Folder for the server" "$DIR"; DIR="$REPLY"; }
  [ "$MODE" = server ] || { ask "Folder for the app" "$APP_DIR"; APP_DIR="$REPLY"; }
fi
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"; CONF_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"

# ---------------------------------------------------------------- uninstall
if [ "$DO_UNINSTALL" = 1 ]; then
  if [ "$MODE" != server ]; then
    rm -f "$DATA_HOME/applications/witbox.desktop" "$CONF_HOME/autostart/witbox.desktop" "$DATA_HOME"/icons/hicolor/*/apps/witbox.png "$HOME/.local/bin/witbox-app"
    [ -f "$APP_DIR/witbox" ] && rm -f "$APP_DIR/witbox" "$APP_DIR/witbox-net" "$APP_DIR/witbox-net-linux-x86_64" "$APP_DIR/witbox.png" && rmdir "$APP_DIR" 2>/dev/null || true
    ok "the WitBox app was removed (its settings stay in $CONF_HOME/witbox)"
  fi
  if [ "$MODE" != app ]; then
    printf '\n%s==> Removing the WitBox server%s\n' "$c_c" "$c_0"
    [ -f "$DIR/data/server.pid" ] && kill "$(cat "$DIR/data/server.pid")" 2>/dev/null || true
    have sudo || die "sudo is required to remove the services."
    sudo systemctl disable --now witbox witbox-vm 2>/dev/null || true
    sudo rm -f /etc/systemd/system/witbox.service /etc/systemd/system/witbox-vm.service /etc/sudoers.d/witbox /usr/local/bin/witbox
    sudo systemctl daemon-reload 2>/dev/null || true
    if [ "$(sed -n 's/^NET_MODE=//p' "$DIR/data/config.env" 2>/dev/null | tail -n1)" != builtin ] && have tailscale; then sudo tailscale serve reset 2>/dev/null || true; fi
    if [ -d "$DIR" ]; then
      if yesno "Delete $DIR including all bots, chats, the Brain and the bots' computer? This cannot be undone" n; then sudo rm -rf "$DIR"; ok "deleted $DIR"; else ok "kept $DIR (your data is in $DIR/data)"; fi
    fi
    ok "WitBox was removed. Tailscale and the system packages were left installed."
    [ "$(sed -n 's/^NET_MODE=//p' "$DIR/data/config.env" 2>/dev/null | tail -n1)" = builtin ] && info "The server's device may still be listed at https://login.tailscale.com/admin/machines — remove it there." || true
  fi
  exit 0
fi

# ---------------------------------------------------------------- the desktop app (no root)
ICON48='iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAATVUlEQVR4nH2aaZAd13Xff3fpfuu82QDMYCG2GQIguGghEYLgYopkJJMOCUgW4sSJU04QqcyYKsuOq2R/8VLlKrnssl2VKudLosimI1RM0TZsMpFIy6YoBZBogqYoEJtEgABBAJwZzP6W3u49/tD9FkCQX9WbftOv+76z3//5n1Zc/zKAA1i3bt19WvOzoB8GtqKoKZQCUPnhxx5RoFAo1buD7ldwk3uK60GKa5WAtFDqglbqm0rpw2fOnPnOjTL2Vxv4Yu3atdNKqS8qpQ4opeygdj9e8EJIFEr3hBgQdlC54tyAIoPriPSV0kqhlcZ5n6E5YlP366fOnXuHgwcNX/2qA9CDwo+Pjz+llDqulPo0iBURJyLSVaD/6eYvuc4mg8p171Xdi37Ma8BTAt6LOO8cYI0yn/ZBcHznzp1P8dWvuoMHD5rur3SFf9IYfQSUBjLA/rOhohTeebRWaK1v+B6Uuv4cSvVVG1jHe4e1trB81wxd70nPkyKSaa2tUspnmRx4552zLwBGA35iYmKbMforAkoQB1wXOjcYCaXAZSmVSgltNJnLUEoh/4yL1E1OZFlGuVwmiuLi/u6Vg17sKWtFxAHKWvWVHTt2bAO8BsQ59wcoNYTgEMyPE0JEUCiSNGXNmjX84jPP8PQv/AKVcgXnXN/aA3EixeeuciKC1pqV5RU++9nP8vLLL/PYY4/SarXQWv9ImA4aRSmMiHda6yEUfwCIHh8f3wPsFyeenuWFmwarCOI9URTRGG5QKVeZXL+B/fv30+l0CgXyEOj98MAy3nu01ly7do19++7jM5/5DBs3bGT37t0kSdozQPdepW7mUWWdc16h9u/YsWOPFpGfV0ppuUmKDlqtK0vmHYG1vPW9tzhx4gTLyyvs2bOHvfftpdlsYozN4131K0y3nGqtcuUbQ3zhC1+gVCpx/I3jfPnLf8LwcAPn3Y0i3Gg/BEFERGutlVI/r7XWHyssPhCmRewNBm4hgHeeJElotzs8//xzrKwss7yyyv6n9jMyMkKr1SJLU9I0JUkSkiQhiiI6UUy702F+fp5nnnmG6elpVldX+b3f/z0uX76Mcw6XZRiji6LQTeYbtQCllCpC82NWRLYUAuveNeJzd0pRj7UmTRM6nQ71ep3x8Y0Ya1heXuHtEyf4iYfHGR4b4+DBgxw5coR6vYYXwWiNMRalFFopWu02H/vYw+zff4A4jnntte9y8cJF7r7nbtIkZXFxkbm5OcJSiWqlgve+kFlQ1yujxQsiskWNj49Jr+RBf6Mp4llrQxRFjI4M88gjjzF9606qtSreO7LMkSYJCkjSmE4U0Wm30Tq34vj4GFs2b2HN2rXUajXK5TLVahURTxCEeO8plUKU0ogIKysrvH78dZ7902f54Q9/QKMx3FOiXyC47v/ryuWg0wTQStPpdFi/fpJf+eVfZfOWrSRJzNLyCstLy4jESGDJshRjDdZobGBpNVtYYzCFIogwNFSnUq5ggwBrDdZarLWFsgprLRMT69g+NcUTjz/Bb/3Wb/LXf/03jI6O4py7mRdyRcbHRwsPDGKS/JVlGZVqmc//0q+wfWoacZ7jx/+B4/94nJWVZbwTvDiQPNGdy0jTlA/feSftdouL713i1qlt3HXXXRw79h2MMWhtUFpBsfl5BO+Feq3Gg/ffz1P7D1CtDQHC00//F7773e9Qq9Xx3l/vhUJWm8d8ETnSrduCUpo4iXnooYcAzbXZGb7+/17kyAsv5kFocuxDgV/yPwrvPdNT27h85QPeOnGSpeUlglKZr3/jFYzR+F55/dG699xzf8FfPf88/+NL/4vxifV8/vO/xM/93Bv9XOjmZgFJRAm2B4eke15AIE0T6rUaE5OTLC0ucurtt/j6yy8zMjI8AB3oL0Yu0PLKMmnmMMZijMGYgDhOGW40qNfruEKYXtiKIN6ROY9zjr//9jH+6I/+kN/+nS8yNTXN3Xd/lGPHvkN9qIb3ueI9T3hBgyf/eZ/Xe8n/z7KMer2OeEeSdDj37rsEYUgYlvJQMAalDEpplNYYYwisIbQWqw0KwRjNyPAQGzeuxwQWj/RyQymFMXk4OS948bmlleLZ/32Y9y+9x9DQELt23Uaapih0L1R7m6RSg+bvH0UE7xxaa5IkRYBWu0UniojimDhOcM5hgyBPXmvwKDqZJ8o8W6Zv5Y6PfJQkSRkeH+e+ffczXK9SMZp2nCAKSqWQOIkx2rBh43o2bdzAxg3r2XzLJrZv38bi4iLaaGr1Wk+mbvCLSC/UB6pQIbzPP3kRnHfEcUScRBz86U/RGKrhsny3XF1d5dz5C5TCEDGG4dAyNlylvKbG3cOa0Y3jbPrkw+y9Y5qdrbM8/8wB1k5v58XjZ/ndZ19kYWmFO2/fye5dO2k1mzjnceLxIowMNfDek2UO7/x1hu3BDS+gwA4mcDe7xfexkMscaZwyNztDYC1KQacTsXv3Lu7ft5dvvHqUoLnErz36EbaMVdm+dgRoUy6l/Ksn9yBZRqIi1u+aQpVCnn7iHvZsm+RLr7zN/R//Kf77H/8xb37/JGEYkmYpaZJitfDTn/7XeOfxN8CL65QQsCCI9PF37qkumFIorUHBN/7+Fd5++ySVSgXvhRPff5tDnznEf336P9N5+Xk+MmS50k7wKMYaNaI0Y2W1BUGIHx2lFLXwaYRzIffsWM89d+3kL75xnB++c57R8TE0edmOopgk6eC8w4tHem+5QYnc2hr6kLfrAS+Cc75nAe895UqVer1OrVajXquSeuHIn/8foldf4KGJKp0oIsscb12c4/LMEohHjKVtQoKsTaBAh2VsEBClCZ3lDziwd5rDv/FZKoFBJIcsSmnCIEChSNM0t7INimo1qEQuuR6ML1AkccLk5CRPPfUkGzduJM2yvDpIr87SjlPqpYB/d/sWblEJb3ywwom5Ntc6KU5b2hguzreZXU2oWk01CPFe4bMEQ943xAnML6zyL+/axr6dW+mkjsAGGKOxxiDe0el0GBsb47HHHmH37bf9CFoVAS2ic9AmAiJEUYc7br+dz33uc+zbd19eurzHZRkAmfeMVkL+/Ud2UFGa80sRG8oht9QCjMsIfMaw9YzWyoho5uabLC+t4JMEJ4o4FVbnmxDFaJ+QLjV54LYtLC8t0myu0my1WFleIY1joiiiVq1y6D8d4pMHDmCswRdltBtStm/9/KT3wvT0NDt27ORv//YlrFF9dK0gdRm7JtZQUrC7LGythsRK+N5qwq0VRSpCnGbUFIzZAGdLLLUzhoYCdOqJoibVehljFKvLGenSHI/eMc1/+8Pf59SpU5w6dZKpzZsxxpKmKZevvM/HP/EJhkfHCKwljhO0MT0lbFcTX8SYNpqZmRnefPNNxHuGRxqUwhLtTockSci88IMPZtlVt7yehaRAU1mMyzBWsRAlIB5rDItRwvJiE6csNizTGBumFUWUSgqfaaQd4aKEyZEK7vwFzl24SJqlzM7N0ok6tFotLl28yNLCAtu3T7Fp0yZOnz5NpVIh34B7WCiPceccYRBw6b1LHDt2DJRidHQM5xwfuutOVpaWKZXLTI6P4aJZaq7Nt/0o9dDxIROz7DRREPMPl5dRfokQYTxUrClbwqsxQTxKOahw5doyplJm1AOxo9Rsc/57r/PS1/4/xmjEeR559ONUhkaYvzbPhXffBW1I0qSXr92iZPt7GqRpxtjYKLV6laNHv82WLZuZnFiP0QEf/fBHwXusDSiXK1w4+neMuzaTSrHEMIuuyVVlONe6xq6q5paqZU0loEFISZeIfJm5mSVWkgWCapV4sc18HHPr2DDlLGTfrVv4UuP7aMBnCfMLC5SuXiWKE75y+DCbNm+m2WwVvQMDOVBIL14wVrPaXGVldZUojlhdWWXDhlsol8v86Z89y+kzZwmsxQYBd29ci7IBcafNggsJlWfOlFkvLUYiT0qJeV/h3Y6wII6JOGDbeIPtwyXeXVhl2CpGGnXOLTfZFlhmUo0TwSiFNoZmu8Xy8hKiFCdPn2S13cIMxH63c9GDDITWmna7Ta1a4yc/8ZN4hLAUUioFOfYxliAI6HQiPmhFXMwssxloHCelThnPOjqseM/3OpqvzcWcXmgy4trcbmJuIWZmYYV3mynLDuZW2qzEKX93/irjex7gU/ufpNlqgVKsNpt02m3K5RLbtm0l6rS5NjdXkGDSKzy2hyFUnhfWBpw4cYKZmatUKlXCIKBUKhGGJazNIXIpDLl0bZFKYysjQ2PMzs4xNV5mysQkLkeWFR1zqyTUUodtVTi7ELDUVDSjhK3VEEoWXQ0xYcD//Nb3Ofu113hw372sXz/J0tISaZoSxRFJknH2zGnCUrnoC1QPThRQgrw++rwPMFozd22e999/n927dxMEIcYEdIoqlNOBnjiOseUyQ+smefX4WySZZ/uGKhvwBJIxnCVkaM45wwcdgVabjbWU+6se07RUSNB+iMOn3udbZ86RJQnn3l1HYC3NZoskTok6EWma8v7lq4yNjaK0RiNQ9NCKASJLKVA6Z4OLPa0XZ95lPPrIw3zz1W/hnMN7odVqMdwY5szZH6C15vLCPN+qV1hXqjCpM9aEmvMRzHvL7arFmIpZTsZJSkLJWuZSz5UkoP7he6m8fZ5MG4Ig5Lbdu5ia2o7zWU6WFb1Gvwuj19QIghXJSSfRCo0H0QPdQQHqtGL9hkl27JjOO6pid75y5SoX3ruEsYYoShnbtBkxhr889hqNepW5pRXGGjU2TTbY4NssivDNpmZlKebS6iJxcI1/+x/v58EHHuDFF/8vb7zxJnv3/gs2btjAymor9zhCEARF69oFcQUAVWrAA6IQpdH0kV/3BhG4/P4Vjh//R+I4KViknHGYnFhHHKdonffIp06dIUoS4sUUhTC3sMxr5TK14ZBhn/HibMQ7710CoBQGnP7N3+aJJ55g//4nefPNNzl58jTOORqNEdrtNmmSYnQPsvUqUD4DAdsfTnRja5AOVzjnEZ+wfds2HnroQaKCA/Xe51BbpGg8HKfOnOXatXlq1Sre5z0uZLw3M8cb4XoeHoJbGjXeswHlMCyYDM8LL7zI3r33snfvvaRpyvj4OFevzJBlGV58zmJ0Y+K65lFyBbrQVCEFGVeEFXlracKAL//Jn3Hu3HnKlUqOz73vAdQiLDHGUqtV8V7QWiFoLJY0S/nhzDwj9Rq2HFCtVHpJqI3Bi+fVV7/dI8vCUsgTjz9OqVSi26d00WdP+j6xlbtD6Mf+IH/kvIOMvGkPw14dVv15UOGw/ihGa4VI3vA75VAKsszx+vn3KJXKPVaj29tq0dTrOfcTJzFaKSqVMvWhIeYXFsjRvAzQKl0SRaG7UHNQORFBK0271SKKIqwJ2LJ1W+4NrYtpWJ7cqqjC3VWK4Q1a529rchauXCoR2rBPnBWcqy54054RBGr1OusmJhmqNei02zlWo2ef6+UUpC3duin9q6y1XLt2LU+kNOWeu++hVqsTJwlBmLMRRhuMMdjiaExQ8EEWrfO3NQFBEGADiw1sj302XeG17a0D0Ol02HvvvWzbuo1Kpczs7Ewx+PC90JA+eGhbhIsKbhPwXZolb+MMrVab06fP8OADawjDkEOHDvHcc3+eL6oUch2TOjgW6pNeqnBRzlDnhUKhEPF43+1B8soXhgFPPvlTPP74E4RhyKlTJ5mbm6NcLufJDIBGKeVRokW4aMG/gtK3ITKgWL5dB0HI0aNHuePOOxgfG2d0dJRDhw5x8uRJVldXeyw0RTgBeOd7QmUu6wlHgV+U1hidh1UYBhhrUSiCIGB6+lampqaw1nL16lVeeumlnvX7aZkPOHI+17+iGo3GHhTfLYyou0L4giCK4piJiQn+zc/8DGvWrME5R6VS6bk8CPIQUUqTZSlRFBHHMcvLSywuLdFuNUnTjDRNSOIkZ5mVIgxLjI2NMzExydq1a6hWqhhrAeHKlSscPvwVrly5SqVSug59FtxoNyn2KoBGo/GXCj4pIhla2Xx44AvrQRRFVCsV7n/gAXbdtotquYKxBa2oVJ7YWuO9J0kTok6H1dVVlpaWiDodsizLmess6/lYK02pXGFkeJTRsVGGhuo45zn7g7McO3qUJEmpFCW7P/HXCJIZra338lczMzOfUoAaHh7eKuLfUoo6eXdpRPKhXJcZzrKcOi9XytTrdayxvZAvGKVehZBiGOh9zrTl3u0WiW5dH8D0hQE6nQ5pklCt1QiDYAA69HLLKYVW0BT0h2ZmZi4oikH30NDQk1qrI4AWIRPEduNWCqFQCpc5nMvojly7iOnGz/0kVjeddvWekVDdRxQUgQ2wBfvXHYz3thfIVD589+APzMzMvwCY7rpdJZ5SimeV0sM5zS5ORDSg+lNT6c0Frp+Y3ChmscndMAPoWbQreHeCr/rnuoWh2Cl9HqUKEVkG+Q+zs/N/05V58BcN4BqNxjTIF5XiACgrxTo9ynHAJNc5Vw0ooAZUkYF/erjrem1U4ZH+Iwi9eWMXfWZK1BFR6tfn5ubeYeCJlRs92/tiaGjoPq3lZ0XUwxSP23RN2kMn0hWgUGxgUt9fWA0c1ID4Xf51UNjeHiIitJRSF4Bvau0Oz84u3vRxm38CVBoWe9trh00AAAAASUVORK5CYII='
# The release's SHA256SUMS is signed by the publisher (ECDSA P-256; SHA256SUMS.sig is the signature, DER in base64) with
# a key that is on neither GitHub nor the website: a release is WitBox's because of this key, not because of where it
# was downloaded from. The same key is in server/release-key.mjs and packaging/install.ps1. Another repository
# (WITBOX_REPO) names its own public key in WITBOX_RELEASE_KEY (a PEM file), or goes by the checksums alone.
RELEASE_KEY='-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAECjeskvRVioVZSr6q2dX8PUsfHsLK
y+6gNHY4uzDIi4NveUFfeN5rKC/uyIrB6u6vMrqpSRJdc79mVAbYsPJ8zg==
-----END PUBLIC KEY-----'
sums_signed() { # sums_signed SUMS BASE : is this SHA256SUMS the publisher's? prints why not (nothing: it is, or it cannot be checked here)
  local key="$TMP/release-key.pem"
  if [ -n "${WITBOX_RELEASE_KEY:-}" ] && [ "$REPO" != avitwil/WitBox ]; then cp "$WITBOX_RELEASE_KEY" "$key" 2>/dev/null || { echo "the key file in WITBOX_RELEASE_KEY could not be read"; return 0; }
  elif [ "$REPO" = avitwil/WitBox ]; then printf '%s\n' "$RELEASE_KEY" > "$key"
  else return 0; fi                                    # a repository with no key of its own: the checksums alone
  if ! have openssl; then
    [ -e "$TMP/.sig-noted" ] || warn "openssl is not installed: the release's signature is not checked, only its checksums" >&2
    : > "$TMP/.sig-noted"; return 0
  fi
  if ! curl -fsSL --retry 3 -o "$TMP/SHA256SUMS.sig" "$2/SHA256SUMS.sig" 2>/dev/null; then echo "the release is not signed (it has no SHA256SUMS.sig)"; return 0; fi
  if ! openssl base64 -d -A -in "$TMP/SHA256SUMS.sig" -out "$TMP/SHA256SUMS.sig.bin" 2>/dev/null \
     || ! openssl dgst -sha256 -verify "$key" -signature "$TMP/SHA256SUMS.sig.bin" "$1" >/dev/null 2>&1; then
    echo "the release's SHA256SUMS is not signed with the WitBox release key (tampered with)"
  fi
  return 0
}
fetch_release() { # fetch_release NAME DEST [optional] : the latest release's file, checked against the release's signed SHA256SUMS
  # Fails closed: a download that cannot be checked (no SHA256SUMS in the release, a list that is not signed by the
  # publisher, NAME not listed in it, or a different hash) is deleted and never used. The installer stops, or, for an
  # optional file, goes on without it.
  local base="https://github.com/$REPO/releases/latest/download" why="" want=""
  curl -fL --retry 3 --progress-bar -o "$2" "$base/$1" || return 1
  if ! curl -fsSL --retry 3 -o "$TMP/SHA256SUMS" "$base/SHA256SUMS" 2>/dev/null; then why="the release's SHA256SUMS could not be downloaded, so $1 cannot be verified"
  elif why="$(sums_signed "$TMP/SHA256SUMS" "$base")" && [ -n "$why" ]; then why="$why, so $1 cannot be verified"
  else
    want="$(awk -v n="$1" '$2 == n || $2 == "*" n {print $1}' "$TMP/SHA256SUMS" | head -n1)"
    if [ -z "$want" ]; then why="$1 is not listed in the release's SHA256SUMS, so it cannot be verified"
    elif [ "$(sha256sum "$2" | awk '{print $1}')" != "$want" ]; then why="$1: the download does not match the release's SHA256SUMS (corrupted or tampered with)"; fi
  fi
  [ -z "$why" ] && return 0
  rm -f "$2"
  [ "${3:-}" = optional ] && { warn "$why — it was not installed"; return 1; }
  die "$why. Nothing was installed from it. Download the release's files yourself, check them, put them next to install.sh and run it again."
}
local_notice() { # a file given next to the script: there is nothing to compare it with
  info "using the local file $1 as it is: files placed next to install.sh are not checked against SHA256SUMS (check them yourself: sha256sum -c SHA256SUMS)"
}
install_app() {
  local bin="" net="" icon="" f net_dl=0
  for f in "$SRC_DIR/$APP_NAME" "$SRC_DIR/downloads/$APP_NAME" "$DIR/downloads/$APP_NAME"; do [ -f "$f" ] && { bin="$f"; break; }; done
  if [ -z "$bin" ] && [ -f "$SRC_DIR/$PKG_NAME" ]; then tar -xzf "$SRC_DIR/$PKG_NAME" -C "$TMP" "witbox/downloads/$APP_NAME" 2>/dev/null && bin="$TMP/witbox/downloads/$APP_NAME" || true; fi
  if [ -z "$bin" ]; then info "downloading the WitBox app from the latest release of $REPO"; have curl || die "curl is needed to download the app"; fetch_release "$APP_NAME" "$TMP/$APP_NAME" || die "the download failed. Put $APP_NAME next to install.sh and run again."; bin="$TMP/$APP_NAME" net_dl=1
  else case "$bin" in "$DIR"/*) ;; *) local_notice "$bin";; esac; fi
  for f in "$SRC_DIR/witbox-net-linux-x86_64" "$SRC_DIR/downloads/witbox-net-linux-x86_64" "$DIR/downloads/witbox-net-linux-x86_64" "$SRC_DIR/runtime/witbox-net" "$DIR/runtime/witbox-net"; do [ -f "$f" ] && { net="$f"; break; }; done
  if [ -z "$net" ] && [ -f "$SRC_DIR/$PKG_NAME" ]; then tar -xzf "$SRC_DIR/$PKG_NAME" -C "$TMP" witbox/runtime/witbox-net 2>/dev/null && net="$TMP/witbox/runtime/witbox-net" || true; fi
  if [ -z "$net" ] && [ "$net_dl" = 1 ]; then fetch_release witbox-net-linux-x86_64 "$TMP/witbox-net" optional 2>/dev/null && net="$TMP/witbox-net" || true; fi # the app's built-in network helper; the app works without it
  for f in "$SRC_DIR/assets/icon-256.png" "$DIR/assets/icon-256.png"; do [ -f "$f" ] && { icon="$f"; break; }; done
  if [ -z "$icon" ] && [ -f "$SRC_DIR/$PKG_NAME" ]; then tar -xzf "$SRC_DIR/$PKG_NAME" -C "$TMP" witbox/assets/icon-256.png 2>/dev/null && icon="$TMP/witbox/assets/icon-256.png" || true; fi
  mkdir -p "$APP_DIR" || die "cannot create $APP_DIR"
  [ -w "$APP_DIR" ] || die "$APP_DIR is not writable by $RUN_USER. Choose a folder of your own (default: ~/.local/opt/witbox)."
  install -m 755 "$bin" "$APP_DIR/witbox.new" && mv -f "$APP_DIR/witbox.new" "$APP_DIR/witbox"   # replaced in one step: the app may be running
  [ -n "$net" ] && { install -m 755 "$net" "$APP_DIR/witbox-net-linux-x86_64.new" && mv -f "$APP_DIR/witbox-net-linux-x86_64.new" "$APP_DIR/witbox-net-linux-x86_64"; rm -f "$APP_DIR/witbox-net"; } # the name the app looks for (and updates) itself
  local size=256; if [ -n "$icon" ]; then cp "$icon" "$APP_DIR/witbox.png"; else size=48; printf '%s' "$ICON48" | base64 -d > "$APP_DIR/witbox.png"; fi
  mkdir -p "$DATA_HOME/applications" "$DATA_HOME/icons/hicolor/${size}x${size}/apps"
  cp "$APP_DIR/witbox.png" "$DATA_HOME/icons/hicolor/${size}x${size}/apps/witbox.png"
  local entry="[Desktop Entry]
Type=Application
Name=WitBox
GenericName=AI bot team
Comment=Your own team of AI bots
Comment[he]=צוות בוטים משלך
Exec=\"$APP_DIR/witbox\"
Icon=$APP_DIR/witbox.png
Terminal=false
Categories=Network;Office;Utility;
StartupWMClass=witbox
StartupNotify=true"
  printf '%s\n' "$entry" > "$DATA_HOME/applications/witbox.desktop"; chmod 644 "$DATA_HOME/applications/witbox.desktop"
  have update-desktop-database && update-desktop-database "$DATA_HOME/applications" >/dev/null 2>&1 || true
  mkdir -p "$HOME/.local/bin" && ln -sfn "$APP_DIR/witbox" "$HOME/.local/bin/witbox-app" || true
  if [ -z "$AUTOSTART" ]; then if [ -f "$CONF_HOME/autostart/witbox.desktop" ]; then AUTOSTART=1; elif yesno "Start the WitBox app when you log in?" n; then AUTOSTART=1; else AUTOSTART=0; fi; fi
  if [ "$AUTOSTART" = 1 ]; then mkdir -p "$CONF_HOME/autostart"; printf '%s\nX-GNOME-Autostart-enabled=true\n' "$entry" > "$CONF_HOME/autostart/witbox.desktop"; else rm -f "$CONF_HOME/autostart/witbox.desktop"; fi
  ok "the WitBox app is in $APP_DIR (menu entry: WitBox; command: witbox-app$([ -n "$net" ] && echo '; with its built-in network helper')$([ "$AUTOSTART" = 1 ] && echo '; starts at login'))"
  local lacking; lacking="$(ldd "$APP_DIR/witbox" 2>/dev/null | awk '/not found/ {print $1}' | tr '\n' ' ' || true)"
  [ -z "$lacking" ] || warn "the app needs system libraries that are missing here: $lacking(install GTK 3 and WebKitGTK 4.1 from your distribution)"
}
T_APP_HE="אפליקציית שולחן העבודה"; T_APP_EN="The desktop app"
if [ "$MODE" = app ]; then
  STEP_TOTAL=1; emit "{\"type\":\"plan\",\"steps\":[{\"id\":\"app\",\"title\":{\"he\":\"$T_APP_HE\",\"en\":\"$T_APP_EN\"}}]}"
  sbegin app "The WitBox app → $APP_DIR"; install_app; send done "$APP_DIR"
  printf '\n%s  The WitBox app is installed.%s  Open it from the applications menu, or run: %s\n' "$c_g" "$c_0" "$APP_DIR/witbox"
  info "It connects to a WitBox server over your Tailscale network: enter the server's address when it asks."
  emit '{"type":"done","url":"","setupUrl":""}'; exit 0
fi

# ---------------------------------------------------------------- the server: a look at this machine, then the choices
CFG="$DIR/data/config.env"
cfg_get() { [ -f "$CFG" ] && sed -n "s/^$1=//p" "$CFG" | tail -n1 | tr -d '"' || true; }
UPGRADE=0; [ -f "$DIR/data/state.json" ] && UPGRADE=1
MEM_GB=$(awk '/MemTotal/ {printf "%d", $2/1024/1024 + 0.5}' /proc/meminfo); CORES=$(nproc)
IN_CONTAINER=0; { [ -f /run/.containerenv ] || [ -f /.dockerenv ] || grep -qa 'container=' /proc/1/environ 2>/dev/null; } && IN_CONTAINER=1
[ -n "$SERVICE" ] || { if [ "$SYSTEMD" = 1 ]; then SERVICE=systemd; else SERVICE=process; fi; }
[ "$SERVICE" = systemd ] && [ "$SYSTEMD" = 0 ] && die "systemd is not running on this machine. Use --service process (start the server now, without a service) or --service none."
# the network: a flag wins; then what this install already uses; an install from before the choice existed uses the
# system Tailscale; a new one gets the built-in network unless this machine is already on a tailnet
NET_WHY=""
if [ -n "$NET_OPT" ]; then NET="$NET_OPT"
elif [ -n "$(cfg_get NET_MODE)" ]; then NET="$(cfg_get NET_MODE)"; [ "$NET" = builtin ] || NET=system
elif [ "$UPGRADE" = 1 ]; then NET=system
else
  if have tailscale && tailscale status >/dev/null 2>&1; then NET=system; NET_WHY="this machine is already connected to Tailscale"; else NET=builtin; NET_WHY="nothing else to install: WitBox joins your Tailscale network by itself"; fi
  if [ -n "$ASK_FD" ]; then
    printf '\n  How should WitBox reach your private Tailscale network?\n    builtin — WitBox joins by itself, as its own device (nothing else is installed)\n    system  — through the Tailscale app of this machine (installed if missing)\n  Recommended here: %s (%s)\n' "$NET" "$NET_WHY"
    ask "Network: builtin or system" "$NET"; [ "$REPLY" = system ] && NET=system || { [ "$REPLY" = builtin ] && NET=builtin; }
  fi
fi
[ "$NET" = builtin ] && [ ! -f "$SRC_DIR/$PKG_NAME" ] && [ -f "$SRC_DIR/server/index.mjs" ] && [ ! -f "$SRC_DIR/downloads/witbox-net-linux-x86_64" ] && [ ! -f "$SRC_DIR/runtime/witbox-net" ] && die "--net builtin needs the witbox-net program, and this source tree has none (build it: net/build.sh), or use --net system."
# the bots' computer: a flag wins; then what this install already uses; an older install keeps what it has; a new one
# gets the virtual machine where it can run, containers where they can, and nothing otherwise
kvm_ok() { [ -e /dev/kvm ]; }
containers_ok() { [ "$IN_CONTAINER" = 0 ] && [ "$MEM_GB" -ge 3 ] && [ "$(cat /proc/sys/user/max_user_namespaces 2>/dev/null || echo 0)" -gt 0 ] && [ "$(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null || echo 1)" != 0 ]; }
PC_WHY=""; PC_KEEP=0
if [ -n "$PC_OPT" ]; then PC="$PC_OPT"
elif [ -n "$(cfg_get PC_BACKEND)" ]; then PC="$(cfg_get PC_BACKEND)"; case "$PC" in vm|containers|none) ;; *) PC=vm;; esac
elif [ "$UPGRADE" = 1 ]; then PC_KEEP=1; if [ -f "$DIR/data/vm_ready" ]; then PC=vm; else PC=none; fi
else
  if kvm_ok && [ "$MEM_GB" -ge 7 ]; then PC=vm; PC_WHY="/dev/kvm is available and there is ${MEM_GB} GB of memory"
  elif containers_ok; then PC=containers; PC_WHY="$(kvm_ok && echo "only ${MEM_GB} GB of memory" || echo 'no /dev/kvm: this machine cannot run a virtual machine'), containers can run"
  else PC=none; PC_WHY="neither a virtual machine nor containers can run here ($( [ "$IN_CONTAINER" = 1 ] && echo 'this is itself a container' || echo "no /dev/kvm, ${MEM_GB} GB of memory"))"; fi
  if [ -n "$ASK_FD" ]; then
    printf '\n  The bots get a computer of their own to browse and run programs on:\n    vm         — one shared Ubuntu virtual machine (needs /dev/kvm; 20-40 minutes to build, in the background)\n    containers — a small container per bot (podman; a few minutes to build)\n    none       — no computer: the bots chat, remember and use connectors only\n  Recommended here: %s (%s)\n' "$PC" "$PC_WHY"
    ask "The bots' computer: vm, containers or none" "$PC"; case "$REPLY" in vm|containers|none) PC="$REPLY";; esac
  fi
fi
[ "$PC" = vm ] && ! kvm_ok && { warn "no /dev/kvm: hardware virtualization is off or unavailable (common on cloud servers). The virtual machine cannot be built here; --pc containers works without it."; PC_BUILD=0; }
[ -n "$VM_RAM" ] || { VM_RAM=$((MEM_GB / 2)); [ "$VM_RAM" -gt 16 ] && VM_RAM=16; [ "$VM_RAM" -lt 4 ] && VM_RAM=4; }
[ -n "$VM_CPU" ] || { VM_CPU=$((CORES / 2)); [ "$VM_CPU" -gt 6 ] && VM_CPU=6; [ "$VM_CPU" -lt 2 ] && VM_CPU=2; }
[ -n "$NET_WAIT" ] || { if [ "$ASSUME_YES" = 1 ] || { [ -z "$ASK_FD" ] && [ "$PROGRESS" = 0 ]; }; then NET_WAIT=0; else NET_WAIT=900; fi; }

# ---------------------------------------------------------------- the plan
PLAN_IDS="packages questions files runtime settings claude voice service network computer"; [ "$MODE" = all ] && PLAN_IDS="$PLAN_IDS app"
[ "$DEPS_ONLY" = 1 ] && PLAN_IDS="packages"
title() { case "$1" in
  packages) echo "חבילות מערכת והרשאות|System packages and permissions";; questions) echo "כמה שאלות|A few questions";; files) echo "הקבצים של WitBox|WitBox files";;
  runtime) echo "סביבת ההרצה ורכיבי השרת|Runtime and server modules";; settings) echo "הגדרות|Settings";; claude) echo "חשבון Claude|Claude account";;
  voice) echo "קול (לא חובה)|Voice (optional)";; service) echo "הפעלת השרת|Starting the server";; network) echo "הרשת הפרטית|The private network";;
  computer) echo "המחשב של הבוטים|The bots' computer";; app) echo "$T_APP_HE|$T_APP_EN";; esac; }
PLAN=""; for id in $PLAN_IDS; do t="$(title "$id")"; PLAN="$PLAN${PLAN:+,}{\"id\":\"$id\",\"title\":{\"he\":\"${t%%|*}\",\"en\":\"${t##*|}\"}}"; STEP_TOTAL=$((STEP_TOTAL + 1)); done
emit "{\"type\":\"plan\",\"steps\":[$PLAN]}"
printf '\n  %s: server → %s%s · network: %s · the bots'"'"' computer: %s%s\n' "$([ "$UPGRADE" = 1 ] && echo Upgrade || echo Install)" "$DIR" "$([ "$MODE" = all ] && echo ", app → $APP_DIR")" "$NET" "$PC" "$([ "$PC_KEEP" = 1 ] && echo ' (as it is)')"

# ---------------------------------------------------------------- 1. system packages and permissions (the one root step)
if [ "$PRINT_ROOT_ARGS" = 1 ]; then printf 'ROOT-ARGS: user=%s dir=%s net=%s pc=%s service=%s stt=%s\n' "$RUN_USER" "$DIR" "$NET" "$PC" "$SERVICE" "$WITH_STT"; exit 0; fi
sbegin packages "System packages and permissions (the only step that needs root)"
run_root "user=$RUN_USER" "dir=$DIR" "net=$NET" "pc=$PC" "service=$SERVICE" "stt=$WITH_STT" || die "the root steps failed (see above)"
MISSING=""; NEED="curl tar xz openssl socat ssh ssh-keygen ffmpeg"
[ "$PC" = vm ] && NEED="$NEED xorriso qemu-system-x86_64 qemu-img Xvfb x11vnc xdotool xclip import"; [ "$PC" = containers ] && NEED="$NEED podman"
for b in $NEED; do have "$b" || MISSING="$MISSING $b"; done
[ "$PC" = vm ] && { have xfreerdp3 || have xfreerdp || MISSING="$MISSING xfreerdp"; }
have bwrap || warn "bubblewrap (bwrap) is missing: other vendors' command-line agents (ChatGPT, Grok subscriptions) will run without their sandbox"
if [ -n "$MISSING" ]; then
  warn "these programs are still missing:$MISSING"
  for b in curl tar xz openssl; do case " $MISSING " in *" $b "*) die "$b is required to continue";; esac; done
  send done "missing:$MISSING"
else ok "all system programs are installed"; send done; fi
[ -w "$DIR" ] || die "$DIR is not writable by $RUN_USER (the root steps create it and hand it to you)."
if [ "$DEPS_ONLY" = 1 ]; then ok "--deps-only: stopping here"; emit '{"type":"done","url":"","setupUrl":""}'; exit 0; fi

# ---------------------------------------------------------------- 2. questions
sbegin questions "A few questions"
[ -n "$LANG_UI" ] || LANG_UI="$(cfg_get WITBOX_LANG)"
if [ -z "$LANG_UI" ]; then case "${LANG:-}${LC_ALL:-}" in he*|*he_IL*) d=he;; *) d=en;; esac; ask "Interface language — he (עברית) or en (English)" "$d"; LANG_UI="$REPLY"; fi
[ "$LANG_UI" = he ] || LANG_UI=en
if [ -z "$USER_NAME" ] && [ "$UPGRADE" = 0 ] && [ -z "$(cfg_get WITBOX_USER_NAME)" ]; then ask "Your first name (how the bots call you)" "$(getent passwd "$RUN_USER" | cut -d: -f5 | cut -d, -f1 | awk '{print $1}')"; USER_NAME="$REPLY"; fi
# Bug reports (server/bugs.mjs): asked once, on a new install with a terminal; the answer goes to config.env as
# WITBOX_BUG_REPORTS=1|0. Without a terminal (--yes, --progress-json) nothing is asked and nothing is written: the
# feature stays off, and the app asks once in Settings. Off unless the owner says yes.
bug_question() {
  if [ "$LANG_UI" = he ]; then
    printf '\n  דיווח באגים\n  כשמשהו נכשל, WitBox יכול להציע לשלוח למפתחים דיווח באג. בדיווח אין מידע אישי ואין היסטוריית שיחות,\n  ושום דבר לא נשלח לפני שקראתם את הדיווח ואישרתם אותו. דיווח שנשלח מתפרסם כ-issue ציבורי ב-GitHub.\n  מי שעונה "לא" יכול להפעיל את זה אחר כך בהגדרות › דיווח באגים.\n'
    yesno "לאפשר דיווחי באגים ושגיאות שאין בהם מידע אישי ואין בהם היסטוריית שיחות, כדי לעזור לשפר את WitBox?" n && BUG_REPORTS=1 || BUG_REPORTS=0
  else
    printf '\n  Bug reports\n  When something fails, WitBox can offer to send its developers a bug report. Reports contain no personal\n  information and no chat history, and nothing is sent until you have read the report and approved it.\n  A report that is sent becomes a public issue on GitHub.\n  If you say no, you can switch this on later in Settings → Bug reports.\n'
    yesno "Allow bug and error reports that contain no personal information and no chat history, to help improve WitBox?" n && BUG_REPORTS=1 || BUG_REPORTS=0
  fi
}
if [ -z "$BUG_REPORTS" ] && [ "$UPGRADE" = 0 ] && [ -n "$ASK_FD" ] && [ -z "$(cfg_get WITBOX_BUG_REPORTS)" ]; then bug_question; fi
if [ -z "$WITH_VOICE" ]; then if [ -x "$DIR/tts/src/.venv/bin/python" ]; then WITH_VOICE=1; elif [ "$LANG_UI" = he ] && [ "$UPGRADE" = 0 ]; then yesno "Install the natural Hebrew voice for voice chat (about 700 MB; free for non-commercial use)?" y && WITH_VOICE=1 || WITH_VOICE=0; else WITH_VOICE=0; fi; fi
ok "language: $LANG_UI · network: $NET · the bots' computer: $PC"; send done

# ---------------------------------------------------------------- 3. files
sbegin files "WitBox files → $DIR"
if [ -f "$SRC_DIR/$PKG_NAME" ]; then PKG="$SRC_DIR/$PKG_NAME"; ok "using $PKG"; local_notice "$PKG"
elif [ -f "$SRC_DIR/server/index.mjs" ] && [ -f "$SRC_DIR/VERSION" ]; then PKG=""; ok "installing from the source tree $SRC_DIR"
else
  PKG="$TMP/$PKG_NAME"; info "downloading the latest release of $REPO"
  fetch_release "$PKG_NAME" "$PKG" || die "download failed. Put $PKG_NAME next to install.sh and run again."
fi
[ "$UPGRADE" = 1 ] && ok "existing installation found — upgrading, your data is kept"
# A release older than the one installed is refused unless --allow-downgrade is given: the signature covers the list of
# checksums, not a version, so whoever can make an old signed release the "latest" could otherwise roll an install back
# to a version without later fixes.
NEW_VER=""; if [ -n "$PKG" ]; then NEW_VER="$(tar -xzOf "$PKG" witbox/VERSION 2>/dev/null | head -n1 | tr -d '[:space:]' || true)"; else NEW_VER="$(head -n1 "$SRC_DIR/VERSION" | tr -d '[:space:]')"; fi
OLD_VER="$(head -n1 "$DIR/VERSION" 2>/dev/null | tr -d '[:space:]' || true)"
if [ -n "$OLD_VER" ] && [ -n "$NEW_VER" ] && [[ "$OLD_VER" =~ ^[0-9]+(\.[0-9]+)*$ ]] && [[ "$NEW_VER" =~ ^[0-9]+(\.[0-9]+)*$ ]] && [ "$NEW_VER" != "$OLD_VER" ] && [ "$(printf '%s\n%s\n' "$NEW_VER" "$OLD_VER" | sort -V | head -n1)" = "$NEW_VER" ]; then
  if [ "$ALLOW_DOWNGRADE" = 1 ]; then warn "installing WitBox $NEW_VER over the newer $OLD_VER (--allow-downgrade)"
  else die "this release is WitBox $NEW_VER, older than the installed $OLD_VER. Nothing was changed. If you really want the older one, run again with --allow-downgrade."; fi
fi
FRESH=0; [ -f "$DIR/data/state.json" ] || [ -f "$DIR/data/setup.json" ] || FRESH=1
# stop the running server before its files change (the sudoers rule of the root step allows exactly this)
srv_ctl() { sudo -n systemctl "$1" witbox 2>/dev/null || { [ -n "$ASK_FD" ] && sudo systemctl "$1" witbox; }; }
stop_process() { local p; p="$(cat "$DIR/data/server.pid" 2>/dev/null || true)"; if [ -n "$p" ] && kill -0 "$p" 2>/dev/null && grep -qa "index.mjs" "/proc/$p/cmdline" 2>/dev/null; then kill "$p" 2>/dev/null || true; for _ in $(seq 1 50); do kill -0 "$p" 2>/dev/null || break; sleep 0.2; done; fi; rm -f "$DIR/data/server.pid"; }
if [ "$SYSTEMD" = 1 ] && systemctl is-active -q witbox 2>/dev/null; then srv_ctl stop || warn "could not stop the running WitBox service; it is restarted at the end"; fi
stop_process
if [ -n "$PKG" ]; then tar -xzf "$PKG" -C "$DIR" --strip-components=1
else for d in server web addons connectors assets vm tts docs downloads bin; do [ -e "$SRC_DIR/$d" ] && { mkdir -p "$DIR/$d"; tar -C "$SRC_DIR/$d" --exclude=node_modules --exclude='*.qcow2' --exclude='*.sock' --exclude='*.log' --exclude=models --exclude=src --exclude=.venv -cf - . | tar -C "$DIR/$d" -xf -; }; done
  cp "$SRC_DIR/VERSION" "$SRC_DIR/install.sh" "$DIR/"; cp "$SRC_DIR"/LICENSE* "$SRC_DIR"/README*.md "$DIR/" 2>/dev/null || true; fi
mkdir -p "$DIR/data" "$DIR/runtime" "$DIR/vendor" "$DIR/downloads"; chmod 700 "$DIR/data"
chmod +x "$DIR"/vm/*.sh "$DIR/vm/cb" "$DIR/vm/pcsh" "$DIR/vm/container/build.sh" "$DIR/bin/witbox" 2>/dev/null || true
ok "WitBox $(cat "$DIR/VERSION") unpacked"; send done "WitBox $(cat "$DIR/VERSION")"

# ---------------------------------------------------------------- 4. Node.js + server modules + noVNC
sbegin runtime "Node.js runtime and server modules"
NODE="$DIR/runtime/node/bin/node"
# The private runtime follows the newest patch release of NODE_MAJOR (security fixes land there): it is replaced when it is
# missing, of another major, or older than the build nodejs.org lists as the latest of this major. A runtime that cannot
# be compared (no network) is kept.
NODE_HAVE=""; [ -x "$NODE" ] && NODE_HAVE="$("$NODE" -p 'process.versions.node' 2>/dev/null || true)"
base="${WITBOX_NODE_MIRROR:-https://nodejs.org/dist}/latest-v${NODE_MAJOR}.x"
sums="$(curl -fsSL --retry 3 "$base/SHASUMS256.txt" 2>/dev/null || true)"
file="$(printf '%s\n' "$sums" | awk '/linux-x64\.tar\.xz$/ {print $2}')"; sum="$(printf '%s\n' "$sums" | awk '/linux-x64\.tar\.xz$/ {print $1}')"
NODE_WANT="$(printf '%s' "$file" | sed -n 's/^node-v\([0-9][0-9.]*\)-linux-x64\.tar\.xz$/\1/p')"
NEED_NODE=0
if [ -z "$NODE_HAVE" ] || [ "${NODE_HAVE%%.*}" != "$NODE_MAJOR" ]; then NEED_NODE=1
elif [ -n "$NODE_WANT" ] && [ "$NODE_WANT" != "$NODE_HAVE" ] && [ "$(printf '%s\n%s\n' "$NODE_HAVE" "$NODE_WANT" | sort -V | tail -n1)" = "$NODE_WANT" ]; then NEED_NODE=1; info "Node.js $NODE_HAVE → $NODE_WANT (the newest $NODE_MAJOR.x)"; fi
if [ "$NEED_NODE" = 1 ]; then
  [ -n "$sums" ] || die "could not reach nodejs.org to download Node.js $NODE_MAJOR"
  [ -n "$file" ] || die "could not find a Node.js $NODE_MAJOR build to download"
  curl -fL --retry 3 --progress-bar -o "$TMP/node.tar.xz" "$base/$file" || die "the Node.js download failed"
  echo "$sum  $TMP/node.tar.xz" | sha256sum -c - >/dev/null || die "Node.js download is corrupted (checksum mismatch)"
  rm -rf "$DIR/runtime/node.new"; mkdir -p "$DIR/runtime/node.new"; tar -xJf "$TMP/node.tar.xz" -C "$DIR/runtime/node.new" --strip-components=1 || die "could not unpack Node.js"
  rm -rf "$DIR/runtime/node"; mv "$DIR/runtime/node.new" "$DIR/runtime/node"
fi
ok "Node.js $("$NODE" --version) (private copy in $DIR/runtime/node)"
export PATH="$DIR/runtime/node/bin:$PATH"
( cd "$DIR/server" && npm ci --omit=dev --no-audit --no-fund --loglevel=error ) || die "npm could not install the server modules"
CLAUDE_BIN="$(ls "$DIR"/server/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64*/claude 2>/dev/null | head -n1 || true)"
[ -x "$CLAUDE_BIN" ] || die "the Claude Code runtime was not installed with the Agent SDK"
ok "server modules installed (Claude Agent SDK, Claude Code $("$CLAUDE_BIN" --version 2>/dev/null | awk '{print $1}'))"
if [ ! -f "$DIR/vendor/novnc/core/rfb.js" ]; then
  curl -fsSL --retry 3 -o "$TMP/novnc.tgz" "https://github.com/novnc/noVNC/archive/refs/tags/v${NOVNC_VERSION}.tar.gz" && { rm -rf "$DIR/vendor/novnc"; mkdir -p "$DIR/vendor/novnc"; tar -xzf "$TMP/novnc.tgz" -C "$DIR/vendor/novnc" --strip-components=1; ok "noVNC $NOVNC_VERSION (live view of the bots' desktops)"; } || warn "could not download noVNC; the live desktop view will not work until it is in $DIR/vendor/novnc"
fi
send done

# ---------------------------------------------------------------- 5. settings
sbegin settings "Settings"
setcfg() { touch "$CFG"; grep -q "^$1=" "$CFG" || printf '%s=%s\n' "$1" "$2" >> "$CFG"; }                                       # only when not set yet
forcecfg() { touch "$CFG"; if grep -q "^$1=" "$CFG"; then sed -i "s|^$1=.*|$1=$2|" "$CFG"; else printf '%s=%s\n' "$1" "$2" >> "$CFG"; fi; } # a choice made now
setcfg VM_CPUS "$VM_CPU"; setcfg VM_RAM_GB "$VM_RAM"; setcfg WITBOX_LANG "$LANG_UI"
[ -n "$BUG_REPORTS" ] && forcecfg WITBOX_BUG_REPORTS "$BUG_REPORTS"   # a choice made now (the question or a flag)
[ -n "$USER_NAME" ] && setcfg WITBOX_USER_NAME "$(printf '%s' "$USER_NAME" | tr -d '"\n')"
# an install from before these choices existed keeps running exactly as it did: nothing is written for it unless asked
{ [ -n "$NET_OPT" ] || [ "$UPGRADE" = 0 ]; } && forcecfg NET_MODE "$NET"
{ [ -n "$PC_OPT" ] || [ "$UPGRADE" = 0 ]; } && forcecfg PC_BACKEND "$PC"
if [ "$PC" = containers ]; then c=$((MEM_GB / 4)); [ "$c" -gt 4 ] && c=4; [ "$c" -lt 2 ] && c=2; setcfg CONTAINER_MEM_GB "$c"; setcfg CONTAINER_CPUS 2; fi
if [ "$FRESH" = 1 ]; then # a new install: the server opens the setup wizard on a local address, behind this one-time key (server/setup.mjs)
  ( umask 177; printf '{"done":false,"token":"%s"}\n' "$(openssl rand -hex 24)" > "$DIR/data/setup.json" )
fi
ok "saved $CFG"; send done

# ---------------------------------------------------------------- 6. Claude account (optional: every provider can be connected in the setup wizard)
sbegin claude "Your Claude account (optional)"
CLAUDE_ST="$("$CLAUDE_BIN" auth status 2>/dev/null || true)"
if grep -q '"loggedIn": *true' <<<"$CLAUDE_ST"; then ok "already signed in to Claude on this machine"; send done "signed in"
elif [ "$SKIP_CLAUDE" = 1 ] || [ -z "$ASK_FD" ]; then ok "skipped — connect Claude or any other provider in the setup wizard (or: witbox setup model)"; send skipped "later, in the setup wizard"
elif yesno "Sign in to your Claude subscription now? (Claude and every other provider can also be connected afterwards, in the setup wizard)" n; then
  info "A sign-in link will be shown: open it in a browser, approve, and paste the code back here."
  if "$CLAUDE_BIN" auth login <&"$ASK_FD"; then send done "signed in"; else warn "the sign-in did not finish. Later: witbox setup model  (or witbox login)"; send skipped "not finished"; fi
else ok "skipped — later: the setup wizard, or witbox setup model"; send skipped "later, in the setup wizard"; fi

# ---------------------------------------------------------------- 7. optional voice + speech models
sbegin voice "Voice (optional)"
if [ "$WITH_VOICE" = 1 ]; then
  # uv: a fixed release from GitHub, checked against a SHA-256 written here (no installer script piped into a shell)
  if ! have uv && [ ! -x "$HOME/.local/bin/uv" ]; then
    UV_VER=0.14.0; UV_SUM=5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9
    { curl -fsSL --retry 3 -o "$TMP/uv.tgz" "https://github.com/astral-sh/uv/releases/download/$UV_VER/uv-x86_64-unknown-linux-gnu.tar.gz" \
      && echo "$UV_SUM  $TMP/uv.tgz" | sha256sum -c - >/dev/null \
      && mkdir -p "$TMP/uv" "$HOME/.local/bin" && tar -xzf "$TMP/uv.tgz" -C "$TMP/uv" --strip-components=1 \
      && install -m 755 "$TMP/uv/uv" "$HOME/.local/bin/uv"; } 2>/dev/null || warn "could not install uv (the download failed or did not match its checksum)"
  fi
  UV="$(command -v uv || echo "$HOME/.local/bin/uv")"
  if [ -x "$UV" ]; then
    mkdir -p "$DIR/tts/models" "$DIR/tts/src"
    ( cd "$DIR/tts/src" && "$UV" venv -q --allow-existing --python 3.12 .venv && "$UV" pip install -q -U -p .venv "phonikud==0.4.1" "phonikud-onnx==1.0.6" "piper-onnx==1.0.6" "soundfile>=0.13.1" ) || warn "could not create the voice environment"
    # dl URL FILE [SHA256]: a file that is already there is kept; a download whose SHA-256 differs is deleted and not used
    dl() { [ -s "$DIR/tts/models/$2" ] && return 0; curl -fL --retry 3 --progress-bar -o "$DIR/tts/models/$2" "$1" || { warn "download failed: $2"; return 0; }
      if [ -n "${3:-}" ] && [ "$(sha256sum "$DIR/tts/models/$2" | awk '{print $1}')" != "$3" ]; then rm -f "$DIR/tts/models/$2"; warn "$2 does not match its checksum: not used"; fi; }
    dl https://huggingface.co/thewh1teagle/phonikud-onnx/resolve/b806189fe1fc0085b1012b7560ffb5e8ecfd72a2/phonikud-1.0.int8.onnx phonikud-1.0.int8.onnx 113afb58d3140502aa1e7691cdc6b240b56cf97e5852fc870e1a7fb5a400dd62
    dl https://huggingface.co/thewh1teagle/phonikud-tts-checkpoints/resolve/ff64ba389a3833c49a85c58fc51a7060a6984b87/shaul.onnx shaul.onnx 7bcbd364b0bc357df8ef6c7c873e48f22897df16ec6c9d8f9d7ef792f6ae03c9
    dl https://huggingface.co/thewh1teagle/phonikud-tts-checkpoints/resolve/ff64ba389a3833c49a85c58fc51a7060a6984b87/model.config.json model.config.json
    [ -s "$DIR/tts/models/shaul.onnx" ] && [ -x "$DIR/tts/src/.venv/bin/python" ] && ok "natural Hebrew voice installed (Phonikud + Piper, runs locally; non-commercial licence)" || warn "the Hebrew voice is incomplete; voice chat falls back to the device voice"
    # More voices, Hebrew and English, male and female (BlueTTS, MIT; runs locally on the CPU). Fixed versions; the
    # model bundle at a fixed revision. Only what speaking needs is fetched (about 1.5 GB).
    BLUE="$DIR/tts/models/blue"; BLUE_URL="https://huggingface.co/notmax123/BlueV3-onnx/resolve/e9fbcd90b01e0f265c176ce00533bb14fc329944"
    mkdir -p "$BLUE/bundle/onnx" "$BLUE/bundle/voices" "$BLUE/bundle/frontend/renikud" "$BLUE/bundle/frontend/polyg2p_data"
    ( cd "$BLUE" && "$UV" venv -q --allow-existing --python 3.12 .venv && "$UV" pip install -q -U -p .venv "blue-onnx==3.1.0" "renikud-plus==0.6.0" "polyg2p==0.1.0" "onnxruntime==1.29.0" "soundfile>=0.13.1" ) || warn "could not create the environment of the extra voices"
    bdl() { [ -s "$BLUE/bundle/$1" ] || curl -fL --retry 3 --progress-bar -o "$BLUE/bundle/$1" "$BLUE_URL/$1" || warn "download failed: $1"; }
    for f in LICENSES.md LICENSE.OpenRAIL-M onnx/duration_predictor_style.onnx onnx/stats.npz onnx/text_encoder.onnx onnx/tts.json onnx/uncond.npz onnx/vector_estimator.int8.onnx onnx/vocab.json onnx/vocoder.onnx \
             frontend/renikud/model.onnx frontend/renikud/LICENSE frontend/polyg2p_data/en.lex frontend/polyg2p_data/en.g2p frontend/polyg2p_data/en-large.g2p frontend/polyg2p_data/LICENSE frontend/polyg2p_data/NOTICE; do bdl "$f"; done
    for v in adam ariel daniel david emma ethan jonathan lily maya michael noa sara shira tamar yael; do bdl "voices/$v.json"; done
    [ -s "$BLUE/bundle/onnx/vocoder.onnx" ] && [ -s "$BLUE/bundle/frontend/renikud/model.onnx" ] && [ -x "$BLUE/.venv/bin/python" ] && ok "15 more voices installed, Hebrew and English (BlueTTS, runs locally)" || warn "the extra voices are incomplete; voice chat uses the Hebrew voice above"
  fi
fi
if [ "$WITH_STT" = 1 ]; then
  if ! have whisper-cli && [ ! -x "$HOME/.local/bin/whisper-cli" ]; then
    info "building whisper.cpp (a few minutes)"
    ( git clone -q --depth 1 --branch "$WHISPER_VER" https://github.com/ggml-org/whisper.cpp "$TMP/whisper" && cmake -S "$TMP/whisper" -B "$TMP/whisper/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF >/dev/null && cmake --build "$TMP/whisper/build" -j"$CORES" --target whisper-cli >/dev/null && mkdir -p "$HOME/.local/bin" && install -m 755 "$TMP/whisper/build/bin/whisper-cli" "$HOME/.local/bin/whisper-cli" ) || warn "building whisper.cpp failed"
  fi
  # the models are parsed by whisper.cpp (here and, handed on by the server, on the owner's Windows PC): each one is
  # fetched at a fixed revision of the model repository and checked against its SHA-256
  mkdir -p "$DIR/data/models"; WREV=5359861c739e955e79d9a303bcbc70fb988958b1
  wdl() { # wdl FILE-IN-REPO DEST SHA256 LABEL
    [ -s "$DIR/data/models/$2" ] && return 0
    curl -fL --retry 3 --progress-bar -o "$DIR/data/models/$2" "https://huggingface.co/ggerganov/whisper.cpp/resolve/$WREV/$1" || { warn "$4 download failed"; return 0; }
    [ "$(sha256sum "$DIR/data/models/$2" | awk '{print $1}')" = "$3" ] || { rm -f "$DIR/data/models/$2"; warn "$4 does not match its checksum: not used"; }; }
  wdl ggml-large-v3-turbo-q5_0.bin ggml-large-v3-turbo-q5_0.bin 394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2 "speech model"
  # a small model that only names the language of what was said ("auto" in voice chat): the big one then transcribes
  wdl ggml-base.bin langid-base.bin 60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe "language model"
  { have whisper-cli || [ -x "$HOME/.local/bin/whisper-cli" ]; } && ok "server-side speech recognition installed"
fi
if [ "$WITH_VOICE" = 1 ] || [ "$WITH_STT" = 1 ]; then send done; else ok "skipped — voice chat uses the device's own voice"; send skipped; fi

# ---------------------------------------------------------------- 8. start the server
SOCK="$DIR/data/server.sock"
call() { curl -sS -m 30 --unix-socket "$SOCK" -H 'X-CB: 1' "$@" 2>/dev/null; }                    # the server's own socket: local, no network involved
jget() { "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{let v=JSON.parse(s);for(const k of process.argv[1].split("."))v=v?.[k];console.log(v==null?"":typeof v==="object"?JSON.stringify(v):String(v))}catch{console.log("")}})' "$1"; }
URL=""; SETUP_URL=""; RUNNING=0
sbegin service "Starting the WitBox server"
if [ "$SERVICE" = none ]; then ok "--service none: the files are installed in $DIR; nothing was started"; send skipped "nothing was started"
else
  if [ "$SERVICE" = systemd ]; then
    srv_ctl restart || die "could not start the WitBox service (sudo systemctl restart witbox)"
  else
    ( cd "$DIR/server" || exit 1; PATH="$DIR/runtime/node/bin:$HOME/.local/bin:$PATH" setsid nohup "$NODE" index.mjs >> "$DIR/data/server.log" 2>&1 < /dev/null & echo $! > "$DIR/data/server.pid" )
    warn "started as a plain process (no systemd here): it does not start again by itself after a reboot — run: witbox start"
  fi
  for _ in $(seq 1 60); do [ -S "$SOCK" ] && [ -n "$(call http://witbox/api/setup | jget version)" ] && { RUNNING=1; break; }; sleep 0.5; done
  [ "$RUNNING" = 1 ] || die "the WitBox server did not start — see: $([ "$SERVICE" = systemd ] && echo 'journalctl -u witbox -n 50' || echo "$DIR/data/server.log")"
  ok "the WitBox server is running"; send done
fi

# ---------------------------------------------------------------- 9. the private network
sbegin network "The private network (Tailscale)"
wait_for() { # wait_for SECONDS CONDITION… : runs the condition every 2 s until it holds; with a terminal, Enter moves on
  local end=$(( $(date +%s) + $1 )) k; shift
  while [ "$(date +%s)" -lt "$end" ]; do "$@" && return 0; if [ -n "$ASK_FD" ]; then read -r -t 2 -u "$ASK_FD" k && return 1; else sleep 2; fi; done; return 1; }
if [ "$RUNNING" = 0 ]; then ok "skipped: the server is not running. Afterwards: witbox setup network"; send skipped
elif [ "$NET" = builtin ]; then
  net_get() { call http://witbox/api/net | jget "$1"; }
  net_state() { [ "$(net_get state)" = "$1" ]; }; net_has_link() { [ -n "$(net_get authUrl)" ] || net_state running; }; net_https() { [ "$(net_get httpsReady)" = true ]; }
  for _ in $(seq 1 15); do net_has_link && break; [ "$(net_get state)" = error ] && break; sleep 2; done
  if net_state running; then ok "already connected to your Tailscale network as $(net_get dnsName)"
  elif [ -n "$(net_get authUrl)" ]; then
    LINK="$(net_get authUrl)"; emit "{\"type\":\"need\",\"what\":\"net-login\",\"url\":\"$(jesc "$LINK")\",\"code\":\"\"}"
    printf '\n  %sThe one thing only you can do:%s open this link on any device and sign in to YOUR Tailscale account\n  (a free account is enough). That approves this server as a device of your network.\n\n' "$c_b" "$c_0"
    call http://witbox/api/net | WITBOX_QR="$([ -t 1 ] && echo 1 || echo 0)" "$NODE" "$DIR/bin/witbox-net.mjs" link || printf '      %s\n' "$LINK"
    if [ "$NET_WAIT" -gt 0 ]; then
      printf '\n  Waiting for the sign-in (up to %s minutes%s)…\n' "$((NET_WAIT / 60))" "$([ -n "$ASK_FD" ] && echo '; Enter = go on now and sign in later')"
      wait_for "$NET_WAIT" net_state running && ok "connected to your Tailscale network as $(net_get dnsName)" || warn "not signed in yet. The link stays valid: the setup wizard shows it, and so does: witbox net"
    else info "Not waiting (--yes). The same link is in the setup wizard and in: witbox net"; fi
  else warn "the built-in network is not ready: $(net_get error)  — see: witbox net"; fi
  if net_state running && ! net_https; then
    printf '\n  %sOne switch in Tailscale, once:%s open https://login.tailscale.com/admin/dns , turn on MagicDNS and press\n  "Enable HTTPS". Browsers need it for the microphone and notifications, and the apps need it to connect.\n' "$c_b" "$c_0"
    plog "Enable MagicDNS and HTTPS certificates at https://login.tailscale.com/admin/dns"
    if [ "$NET_WAIT" -gt 0 ]; then printf '  Waiting until it is on (WitBox notices by itself)…\n'; wait_for "$NET_WAIT" net_https && ok "HTTPS is ready" || warn "HTTPS is not on yet; WitBox picks it up by itself when it is (witbox net shows the state)"; fi
  fi
  URL="$(net_get url)"
  if net_state running; then send done "$( [ -n "$URL" ] && echo "$URL" || echo 'connected' )"
  else send_pending net-login "not signed in yet — the link stays valid: the setup wizard shows it, and so does: witbox net"; fi
else
  ts_up() { tailscale status >/dev/null 2>&1; }
  if ! have tailscale; then warn "Tailscale is not installed (the root step installs it with --net system)."
  elif ! ts_up; then
    info "Connect this machine to YOUR Tailscale network (a free account is enough)."
    ( tailscale up 2>&1 || sudo -n tailscale up --operator="$RUN_USER" 2>&1 || true ) > "$TMP/tsup.log" & TSPID=$!
    for _ in $(seq 1 20); do grep -q 'https://' "$TMP/tsup.log" 2>/dev/null && break; ts_up && break; sleep 1; done
    LINK="$(grep -o 'https://[^ ]*' "$TMP/tsup.log" 2>/dev/null | head -n1 || true)"
    if [ -n "$LINK" ]; then emit "{\"type\":\"need\",\"what\":\"tailscale-login\",\"url\":\"$(jesc "$LINK")\",\"code\":\"\"}"; printf '\n  Open this link and sign in:\n\n      %s\n\n' "$LINK"; fi
    if [ "$NET_WAIT" -gt 0 ]; then wait_for "$NET_WAIT" ts_up && ok "this machine is on your Tailscale network" || warn "Tailscale is not signed in yet. Run: sudo tailscale up   and then: witbox restart"
    else warn "not waiting for the Tailscale sign-in (--yes). Run: sudo tailscale up   and then this installer again"; fi
    kill "$TSPID" 2>/dev/null || true
  fi
  if have tailscale && ts_up; then
    if tailscale serve --bg "unix:$SOCK" >/dev/null 2>&1 || sudo -n tailscale serve --bg "unix:$SOCK" >/dev/null 2>&1 || { [ -n "$ASK_FD" ] && sudo tailscale serve --bg "unix:$SOCK" >/dev/null 2>&1; }; then ok "published to your tailnet only (tailscale serve; Funnel is NOT enabled)"
    else warn "tailscale serve failed. Enable MagicDNS and HTTPS certificates in the Tailscale admin console (DNS page), then run:  sudo tailscale serve --bg unix:$SOCK"; fi
    URL="$(tailscale status --json 2>/dev/null | jget Self.DNSName)"; URL="${URL%.}"; [ -n "$URL" ] && URL="https://$URL"
    [ "$UPGRADE" = 0 ] && [ "$SERVICE" = systemd ] && { srv_ctl restart || true; sleep 2; } # a first start before Tailscale was up could not see whose tailnet this is
  fi
  if have tailscale && ts_up; then send done "$( [ -n "$URL" ] && echo "$URL" || echo 'connected' )"
  else send_pending tailscale-login "Tailscale is not signed in yet — run: sudo tailscale up, then: witbox restart"; fi
fi

# ---------------------------------------------------------------- 10. the bots' computer: built by the server, in the background
sbegin computer "The bots' computer"
pc_ready() { case "$PC" in vm) [ -f "$DIR/data/vm_ready" ];; containers) podman image exists "$(v="$(cfg_get CONTAINER_IMAGE)"; echo "${v:-localhost/witbox-desktop:latest}")" 2>/dev/null;; *) return 1;; esac; }
if [ "$PC" = none ]; then ok "none$([ "$PC_KEEP" = 1 ] && echo ' (unchanged)' || echo ': the bots work without a computer. Add one later by running the installer with --pc vm or --pc containers')"; send skipped "none"
elif pc_ready; then [ "$PC" = vm ] && [ "$SERVICE" = systemd ] && { sudo -n systemctl start witbox-vm 2>/dev/null || true; }; ok "already built ($PC)"; send done "ready"
elif [ "$PC_BUILD" = 0 ]; then ok "not built now. Later: witbox setup computer"; send skipped "not built"
elif [ "$RUNNING" = 0 ]; then ok "not built: the server is not running. Later: witbox setup computer"; send skipped "not built"
else
  [ "$PC" = containers ] && { podman info >/dev/null 2>&1 || warn "podman does not work for $RUN_USER yet (a new login may be needed for the id ranges): $(podman info 2>&1 | tail -n1)"; }
  R="$(call -X POST -H 'content-type: application/json' -d '{}' http://witbox/api/setup/computer/build)"
  if [ "$(printf '%s' "$R" | jget computer.build.state)" = running ]; then ok "the build has started in the background ($([ "$PC" = vm ] && echo '20-40 minutes' || echo 'a few minutes')). WitBox works meanwhile; progress: the setup wizard, or witbox setup computer"; send done "building in the background"
  else warn "the build could not be started: $(printf '%s' "$R" | jget error). Later: witbox setup computer"; send skipped "not started"; fi
fi

# ---------------------------------------------------------------- 11. the desktop app (with --all)
if [ "$MODE" = all ]; then sbegin app "The WitBox app → $APP_DIR"; install_app; send done "$APP_DIR"; fi

# a new install: the address of the setup wizard (asked last: a restart above gives it a new port)
if [ "$RUNNING" = 1 ] && [ "$(call http://witbox/api/setup | jget pending)" = true ]; then for _ in $(seq 1 30); do SETUP_URL="$(call http://witbox/api/setup | jget localUrl)"; [ -n "$SETUP_URL" ] && break; sleep 0.5; done; fi

printf '\n%s  WitBox %s is installed.%s\n\n' "$c_g" "$(cat "$DIR/VERSION")" "$c_0"
[ -n "$URL" ] && printf '  Open it from any device on YOUR Tailscale network:   %s%s%s\n' "$c_b" "$URL" "$c_0" || printf '  Its address appears once the network is signed in:   witbox url\n'
if [ -n "$SETUP_URL" ]; then
  printf '\n  %sFinish the setup%s (model providers, the network, the apps) — in a browser ON THIS MACHINE:\n\n      %s\n\n' "$c_b" "$c_0" "$SETUP_URL"
  printf '  or in this terminal:   witbox setup\n  (from another computer:  ssh -L %s:127.0.0.1:%s <this machine>   and open the same link there)\n' "$(printf '%s' "$SETUP_URL" | sed 's|.*:\([0-9]*\)/.*|\1|')" "$(printf '%s' "$SETUP_URL" | sed 's|.*:\([0-9]*\)/.*|\1|')"
fi
[ -n "$URL" ] && cat <<SUMMARY
  Apps (download from that address, after connecting the device to Tailscale):
      Android   $URL/downloads/WitBox.apk
      Windows   $URL/downloads/WitBox-Setup.exe
      Linux     $URL/downloads/witbox-linux-x86_64
SUMMARY
cat <<SUMMARY

  Manage:  witbox status | setup | start | stop | restart | logs | url | net | login | allow | build-vm | update | uninstall
  A browser or the app ON THIS MACHINE is approved once: it shows a code, and  witbox allow <code>  approves it.
  WitBox is not reachable from the internet — only from devices signed in to your tailnet as you.
SUMMARY
emit "{\"type\":\"done\",\"url\":\"$(jesc "$URL")\",\"setupUrl\":\"$(jesc "$SETUP_URL")\"}"
