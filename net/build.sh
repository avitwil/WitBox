#!/bin/sh
# Builds downloads/witbox-net-<os>-<arch> reproducibly (static, no CGO, no paths or build IDs in the binary).
# Usage: net/build.sh [GOOS GOARCH]      default: linux amd64
set -eu
cd "$(dirname "$0")"
. ./env.sh
[ -x "$GOROOT/bin/go" ] || { echo "Go toolchain missing in $GOROOT - see net/README.md (Toolchain)"; exit 1; }
export GOOS="${1:-linux}" GOARCH="${2:-amd64}" GOFLAGS=-mod=readonly
case "$GOARCH" in amd64) arch=x86_64 ;; arm64) arch=aarch64 ;; *) arch="$GOARCH" ;; esac
ext=""; [ "$GOOS" = windows ] && ext=.exe
out="../downloads/witbox-net-$GOOS-$arch$ext"
mkdir -p ../downloads
go build -trimpath -buildvcs=false -ldflags "-s -w -buildid=" -o "$out" .
echo "$(basename "$out"): $(wc -c < "$out") bytes ($(du -h "$out" | cut -f1)), sha256 $(sha256sum "$out" | cut -d' ' -f1)"
