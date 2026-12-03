# Source this to use the private Go toolchain (see README.md). No system install, no sudo.
export WITBOX_GO_HOME="${WITBOX_GO_HOME:-$HOME/.cache/witbox-go}"
export GOROOT="$WITBOX_GO_HOME/go" GOPATH="$WITBOX_GO_HOME/gopath" GOCACHE="$WITBOX_GO_HOME/gocache" GOMODCACHE="$WITBOX_GO_HOME/gomodcache"
export GOTOOLCHAIN=local GOFLAGS=-mod=mod CGO_ENABLED=0
export PATH="$GOROOT/bin:$PATH"
