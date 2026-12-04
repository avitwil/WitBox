#!/bin/sh
# Builds the built-in connection for the Android apps: libwitboxnet.so (package ./lib: tsnet + the loopback proxy
# behind JNI) for every ABI, into apps/android/netlib/jniLibs/<abi>/ (git-ignored; Gradle packages the ABIs each
# app asks for). Toolchain, all pinned and none system-wide: Go from ../env.sh (go.mod pins tsnet) and the
# Android NDK $NDK_VERSION under $ANDROID_HOME/ndk (install: sdkmanager "ndk;$NDK_VERSION"). The NDK is only the C
# compiler and linker for cgo; no gomobile, no Gradle plugin.
#   net/mobile/build.sh [abi ...]        default: arm64-v8a armeabi-v7a x86_64
# Reproducible: -trimpath, no build id, no VCS stamp; two builds give the same SHA-256.
set -eu
cd "$(dirname "$0")/.."
. ./env.sh
NDK_VERSION="${NDK_VERSION:-29.0.14206865}"
ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
BIN="$ANDROID_HOME/ndk/$NDK_VERSION/toolchains/llvm/prebuilt/linux-x86_64/bin"
[ -x "$BIN/clang" ] || { echo "Android NDK $NDK_VERSION not found in $ANDROID_HOME/ndk (sdkmanager \"ndk;$NDK_VERSION\")" >&2; exit 1; }
OUT="${OUT:-../apps/android/netlib/jniLibs}"
API=26   # the phone app's minSdk; the watch app (minSdk 30) loads the same file
# Parts of the Tailscale client a phone app that only dials its own server never uses, left out with tailscale's
# ts_omit_* build tags (22.1 -> 18.3 MB on arm64). Everything a tsnet client needs stays: netstack, DERP, NAT
# traversal, DNS, port mapping, the control client and its c2n/debug/metrics plumbing.
OMIT="ace acme appconnectors aws advertiseexitnode advertiseroutes bird capture cli colorable cliconndiag clientupdate
completion completion_scripts conn25 cloud dbus debugeventbus debugportmapper desktop_sessions doctor drive
flashappliance hujsonconf identityfederation iptables kube linuxdnsfight linkspeed netlog networkmanager oauthkey
outboundproxy osrouter portlist posture qrcodes relayserver remoteconfig resolved sdnotify serve ssh synology syslog
syspolicy systray taildrop tailnetlock tap tpm tundevstats useexitnode useproxy wakeonlan webbrowser webclient logtail
captiveportal peerapiserver"
TAGS="$(for t in $OMIT; do printf 'ts_omit_%s,' "$t"; done)"; TAGS="${TAGS%,}"
[ $# -gt 0 ] || set -- arm64-v8a armeabi-v7a x86_64
for abi in "$@"; do
  case "$abi" in
    arm64-v8a)   arch=arm64; cc=aarch64-linux-android$API-clang; extra= ;;
    armeabi-v7a) arch=arm;   cc=armv7a-linux-androideabi$API-clang; extra=GOARM=7 ;;
    x86_64)      arch=amd64; cc=x86_64-linux-android$API-clang; extra= ;;
    *) echo "unknown ABI $abi" >&2; exit 1 ;;
  esac
  mkdir -p "$OUT/$abi"
  # -z max-page-size=16384: loadable on 16 KB-page devices (Android 15+); a no-op for the 32-bit ABI
  env $extra CGO_ENABLED=1 GOOS=android GOARCH=$arch CC="$BIN/$cc" CGO_CFLAGS="-O2 -ffile-prefix-map=$(pwd)=." \
    go build -buildmode=c-shared -trimpath -buildvcs=false -tags "$TAGS" \
      -ldflags "-s -w -buildid= -extldflags '-Wl,-z,max-page-size=16384 -Wl,--build-id=none -Wl,-soname,libwitboxnet.so'" \
      -o "$OUT/$abi/libwitboxnet.so" ./mobile/lib
  rm -f "$OUT/$abi/libwitboxnet.h"
  printf '%-12s %s bytes  sha256 %s\n' "$abi" "$(stat -c %s "$OUT/$abi/libwitboxnet.so")" "$(sha256sum "$OUT/$abi/libwitboxnet.so" | cut -c1-64)"
done
