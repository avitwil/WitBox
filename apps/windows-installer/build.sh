#!/usr/bin/env bash
# Builds the WitBox Windows installer -> <repo>/downloads/WitBox-Setup.exe
#
# Needs: makensis (NSIS 3), python3 + Pillow, and the Windows app already built
# (apps/desktop/build.sh -> downloads/WitBox-windows-x64.exe).
#
# The built-in Tailscale connection (net/build.sh -> downloads/witbox-net-windows-x64.exe) is placed next to the
# app when it exists; without it the installed app offers to download it on first need.
# Installing a server is not this installer's job any more: its "Set up a server on this computer" component only
# starts "WitBox.exe --setup --server" at the end (the app's own Setup window does WSL2 + the Linux installer).
#
# Environment: OUT (output dir), APP_EXE, NET_EXE, ARCH (x86-unicode | amd64-unicode),
#              OUTFILE (full output path).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
OUT="${OUT:-$ROOT/downloads}"
APP_EXE="${APP_EXE:-$OUT/WitBox-windows-x64.exe}"
NET_EXE="${NET_EXE:-$OUT/witbox-net-windows-x64.exe}"
ARCH="${ARCH:-x86-unicode}"
OUTFILE="${OUTFILE:-$OUT/WitBox-Setup.exe}"
BUILD="$HERE/build"
ICON="$ROOT/assets/icon.ico"
# Same version as the app reports (apps/desktop/build.rs): the release in <repo>/VERSION,
# else the crate version. VERSION=... overrides it.
VERSION="${VERSION:-$(tr -d ' \t\r\n' < "$ROOT/VERSION" 2>/dev/null || true)}"
[ -n "$VERSION" ] || VERSION="$(sed -n 's/^version *= *"\(.*\)"/\1/p' "$ROOT/apps/desktop/Cargo.toml" | head -n1)"

command -v makensis >/dev/null || { echo "makensis not found (apt install nsis)" >&2; exit 1; }
[ -f "$APP_EXE" ] || { echo "missing $APP_EXE - run apps/desktop/build.sh first" >&2; exit 1; }
[ -f "$ICON" ] || { echo "missing $ICON" >&2; exit 1; }
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "bad version '$VERSION' (need X.Y.Z from $ROOT/VERSION)" >&2; exit 1; }

mkdir -p "$BUILD" "$(dirname "$OUTFILE")"
python3 "$HERE/make_bitmaps.py" "$BUILD"

args=(-V2 -INPUTCHARSET UTF8
  "-DVERSION=$VERSION" "-DARCH=$ARCH" "-DAPP_EXE=$APP_EXE" "-DICON=$ICON"
  "-DWELCOME_BMP=$BUILD/welcome.bmp" "-DHEADER_BMP=$BUILD/header.bmp" "-DOUTFILE=$OUTFILE")

if [ -f "$NET_EXE" ]; then
  args+=("-DNET_EXE=$NET_EXE")
  echo "built-in connection: included ($NET_EXE)"
else
  echo "built-in connection: NOT included (missing $NET_EXE - run net/build.sh)"
fi

rm -f "$OUTFILE"
makensis "${args[@]}" "$HERE/witbox.nsi"
[ -s "$OUTFILE" ] || { echo "makensis produced no output" >&2; exit 1; }
echo "built $OUTFILE ($(stat -c %s "$OUTFILE") bytes, $(du -h "$OUTFILE" | cut -f1)) - WitBox $VERSION, $ARCH"
