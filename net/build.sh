#!/bin/sh
# Builds the network sidecar reproducibly (static, no CGO, no paths or build IDs in the binary).
# Usage: net/build.sh                 the two release binaries: downloads/witbox-net-linux-x86_64 (server sidecar +
#                                     desktop client) and downloads/witbox-net-windows-x64.exe (desktop client)
#        net/build.sh GOOS GOARCH     one other target, e.g. linux arm64 -> downloads/witbox-net-linux-aarch64
set -eu
cd "$(dirname "$0")"
. ./env.sh
[ -x "$GOROOT/bin/go" ] || { echo "Go toolchain missing in $GOROOT - see net/README.md (Toolchain)"; exit 1; }
export GOFLAGS=-mod=readonly
mkdir -p ../downloads
build() {
  case "$2" in amd64) arch=x86_64 ;; arm64) arch=aarch64 ;; *) arch="$2" ;; esac
  ext=""; if [ "$1" = windows ]; then ext=.exe; [ "$2" = amd64 ] && arch=x64; fi   # named like WitBox-windows-x64.exe
  out="../downloads/witbox-net-$1-$arch$ext"
  GOOS="$1" GOARCH="$2" go build -trimpath -buildvcs=false -ldflags "-s -w -buildid=" -o "$out" .
  echo "$(basename "$out"): $(wc -c < "$out") bytes ($(du -h "$out" | cut -f1)), sha256 $(sha256sum "$out" | cut -d' ' -f1)"
}
if [ $# -eq 0 ]; then build linux amd64; build windows amd64; else build "$1" "${2:-amd64}"; fi
