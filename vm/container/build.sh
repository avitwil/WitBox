#!/bin/bash
# Builds the bots' computer image with rootless podman. Usage: build.sh [--no-cache] [EXTRAS="pkg pkg…"]
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
IMAGE="${WITBOX_IMAGE:-localhost/witbox-desktop:latest}"
command -v podman >/dev/null || { echo "podman is not installed" >&2; exit 1; }
args=(); for a in "$@"; do case "$a" in --no-cache) args+=(--no-cache);; EXTRAS=*) args+=(--build-arg "$a");; esac; done
# a small build context of its own: vm/ may also hold the virtual machine's disk (tens of GB)
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir "$T/container"; cp -r "$HERE/../desktop" "$T/desktop"; cp "$HERE/provision.sh" "$HERE/entrypoint.sh" "$T/container/"
podman build "${args[@]}" -t "$IMAGE" -f "$HERE/Dockerfile" "$T"
