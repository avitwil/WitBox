#!/usr/bin/env bash
# Builds WitBox Live, the tool behind "Control my computer", for Linux and Windows and copies both to ../downloads/:
#   witbox-live-linux-x86_64     the tool for a Linux desktop (X11)
#   WitBox-Live-Setup.exe        one file for Windows: the tool, WebView2Loader.dll and the local speech engine
# The WitBox server hands these out from its "Control my computer" button (server/live.mjs) and writes its own address
# into the Windows copy, so neither build names a server.
#
# Requirements (Debian/Ubuntu): rustup toolchain + `rustup target add x86_64-pc-windows-gnu`,
#   apt: mingw-w64 g++-mingw-w64-x86-64-win32 libwebkit2gtk-4.1-dev libgtk-3-dev libatspi2.0-dev
# The speech engine for Windows is whisper.cpp's server, built once (static, AVX2, no OpenMP) from the version the
# Linux side uses; WITBOX_LIVE_WHISPER names the file (see README.md, "Windows").
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.cargo/bin:$PATH"
OUT="${OUT:-../downloads}"; mkdir -p "$OUT"
WHISPER="${WITBOX_LIVE_WHISPER:-$HOME/.cache/wbl-win/src/whisper.cpp/build-win/bin/whisper-server.exe}"
[ -f "$WHISPER" ] || { echo "missing the Windows speech engine: $WHISPER (build whisper.cpp's whisper-server.exe, or set WITBOX_LIVE_WHISPER)" >&2; exit 1; }
T=x86_64-pc-windows-gnu

# keep the builder's home directory out of the binaries (panic messages embed source paths)
CARGO_HOME_DIR="${CARGO_HOME:-$HOME/.cargo}"
REMAP="--remap-path-prefix=$CARGO_HOME_DIR=cargo --remap-path-prefix=$PWD=witbox-live --remap-path-prefix=$(rustc --print sysroot)=rust --remap-path-prefix=$HOME=~"
HOST="$(rustc -vV | awk '/^host:/{print $2}')"
export "CARGO_TARGET_$(echo "$HOST" | tr 'a-z-' 'A-Z_')_RUSTFLAGS=$REMAP"
export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS="$REMAP"
unset WITBOX_LIVE_URL   # a release build knows no server

(cd core && cargo build --release && cargo build --release --target $T)
install -m 755 core/target/release/witbox-live "$OUT/witbox-live-linux-x86_64"; strip "$OUT/witbox-live-linux-x86_64"

pay=$(mktemp -d); trap 'rm -rf "$pay"' EXIT
cp "core/target/$T/release/witbox-live.exe" "$pay/"; x86_64-w64-mingw32-strip "$pay/witbox-live.exe"
cp "$(ls -d "$CARGO_HOME_DIR"/registry/src/*/webview2-com-sys-*/x64/WebView2Loader.dll | tail -1)" "$pay/"
cp "$WHISPER" "$pay/whisper-server.exe"; x86_64-w64-mingw32-strip "$pay/whisper-server.exe"
(cd win-setup && touch src/main.rs && WBL_PAYLOAD="$pay" cargo build --release --target $T)
# the installer usually runs from Downloads, where Windows looks for a DLL first unless it is a KnownDLL: it may import
# only those (see win-setup/src/main.rs and its Cargo.toml)
bad=$(x86_64-w64-mingw32-objdump -p "win-setup/target/$T/release/witbox-live-setup.exe" | awk '/DLL Name:/{print tolower($3)}' | grep -vxE 'kernel32\.dll|msvcrt\.dll|ntdll\.dll|user32\.dll|api-ms-win-[a-z0-9-]+\.dll' || true)
[ -z "$bad" ] || { echo "the installer imports DLLs Windows would look for beside it: $bad" >&2; exit 1; }
install -m 644 "win-setup/target/$T/release/witbox-live-setup.exe" "$OUT/WitBox-Live-Setup.exe"; x86_64-w64-mingw32-strip "$OUT/WitBox-Live-Setup.exe"
ls -la "$OUT/witbox-live-linux-x86_64" "$OUT/WitBox-Live-Setup.exe"
