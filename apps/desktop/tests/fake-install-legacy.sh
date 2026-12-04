#!/usr/bin/env bash
# Stand-in for an install.sh from before 1.20: no modes, no progress protocol, coloured output. See fake-install.sh.
set -euo pipefail
[ -n "${FAKE_ARGS_OUT:-}" ] && printf '%s\n' "$@" > "$FAKE_ARGS_OUT"
while [ $# -gt 0 ]; do case "$1" in
  --dir|--lang|--name) shift 2;; --no-vm|--voice|--no-voice|--yes|-y) shift;;
  *) echo "unknown option: $1" >&2; exit 2;;
esac; done
c=$'\033[1;36m'; g=$'\033[1;32m'; z=$'\033[0m'
for s in "1/9  System packages" "2/9  A few questions" "3/9  WitBox files" "9/9  Service"; do
  printf '\n%s==> %s%s\n' "$c" "$s" "$z"; sleep "${FAKE_DELAY:-0.4}"; printf '%s  ✓ ok%s\n' "$g" "$z"
done
[ "${FAKE_MODE:-ok}" = fail ] && { echo "  ✗ sudo: a terminal is required to read the password" >&2; exit 1; }
echo "WitBox is installed."
