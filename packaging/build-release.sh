#!/usr/bin/env bash
# Builds the release files into dist/ (or $WITBOX_DIST):
#   witbox-linux-x86_64.tar.gz   the whole server + web UI + the client apps, one file
#   install.sh                   Linux installer: server, desktop app or both (run it next to the tarball, or alone)
#   install.ps1                  Windows one-line installer (the site serves it: irm https://witbox.avitwil.io/install.ps1 | iex)
#   install-server.ps1           Windows (WSL2) server installer, the command-line route (install.ps1 runs it)
#   WitBox-Setup.exe             Windows installer for the app
#   WitBox.apk  WitBox-full.apk  WitBox-wear.apk  WitBox-windows-x64.exe  witbox-linux-x86_64   the client apps on their own
#   witbox-net-linux-x86_64  witbox-net-windows-x64.exe   the built-in connection of the desktop apps (net/build.sh);
#                                the server's own copy is runtime/witbox-net inside the tarball
#   witbox-app_<ver>_amd64.deb   witbox-app-<ver>-1.x86_64.rpm   the Linux desktop app as packages (the .rpm needs rpmbuild)
#   winget/…                     the winget manifest of this version, ready to submit (not a release asset)
#   SHA256SUMS                   of every file above; the installers check their downloads against it
#   SHA256SUMS.sig               the publisher's signature of SHA256SUMS (see below)
#   witbox-live-linux-x86_64  WitBox-Live-Setup.exe   WitBox Live, the tool behind "Control my computer" (live/build.sh);
#                                the server hands them out from its own downloads/
# Build the apps first: apps/android/build.sh, apps/desktop/build.sh, net/build.sh, live/build.sh
# WITBOX_SKIP_WININST=1 keeps the WitBox-Setup.exe that is already in downloads/ instead of building it again.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
VER="$(cat VERSION)"; DIST="${WITBOX_DIST:-$ROOT/dist}"; STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
# the Docker install builds from this version's tag and signed package: both files must name it
grep -q "#v$VER:packaging/docker" packaging/docker/docker-compose.yml && grep -q "WITBOX_VERSION: \"$VER\"" packaging/docker/docker-compose.yml && grep -q "^ARG WITBOX_VERSION=$VER\$" packaging/docker/Dockerfile && grep -q "ghcr.io/avitwil/witbox:$VER" packaging/docker/hostinger/docker-compose.yml && grep -q "ghcr.io/avitwil/witbox:$VER" docker-compose.yml || { echo "packaging/docker: set the version to $VER in docker-compose.yml (context tag, WITBOX_VERSION, image) and in the Dockerfile" >&2; exit 1; }
rm -rf "$DIST"; mkdir -p "$DIST" "$STAGE/witbox/downloads"
APPS="WitBox.apk WitBox-full.apk WitBox-wear.apk WitBox-windows-x64.exe witbox-linux-x86_64 witbox-net-linux-x86_64 witbox-net-windows-x64.exe witbox-live-linux-x86_64 WitBox-Live-Setup.exe"
for f in $APPS; do [ -f "downloads/$f" ] || { echo "missing downloads/$f — build the apps first (apps/android/build.sh, apps/desktop/build.sh, net/build.sh, live/build.sh)" >&2; exit 1; }; done

# WitBox-Setup.exe: the app and its built-in connection (it carries no server files any more: the app's own Setup
# window installs a server). Built before the tarball, which serves it from the server's /downloads too.
if [ -n "${WITBOX_SKIP_WININST:-}" ] && [ -f downloads/WitBox-Setup.exe ]; then echo "keeping the existing downloads/WitBox-Setup.exe"
else apps/windows-installer/build.sh >/dev/null; fi
tar -cf - --exclude=node_modules --exclude='*.qcow2' --exclude='*.img' --exclude='*.iso' --exclude='*.sock' --exclude='*.log' --exclude='*.ppm' \
    server web addons sdk connectors assets vm bin docs tts/server.py tts/blue_server.py VERSION LICENSE README.md README.he.md CHANGELOG.md CHANGELOG.he.md install.sh | tar -xf - -C "$STAGE/witbox"
for f in $APPS WitBox-Setup.exe; do cp "downloads/$f" "$STAGE/witbox/downloads/"; done
mkdir -p "$STAGE/witbox/runtime"; install -m 755 downloads/witbox-net-linux-x86_64 "$STAGE/witbox/runtime/witbox-net" # the server's own copy (NET_MODE=builtin)
tar -C "$STAGE" --owner=0 --group=0 --numeric-owner -czf "$DIST/witbox-linux-x86_64.tar.gz" witbox
cp install.sh packaging/install-server.ps1 packaging/install.ps1 "$DIST/"
for f in $APPS WitBox-Setup.exe; do cp "downloads/$f" "$DIST/"; done
packaging/linux-packages.sh downloads/witbox-linux-x86_64 downloads/witbox-net-linux-x86_64 assets/icon-256.png "$VER" "$DIST"
# WitMesh's installers go out as files of this release when they are given (WITMESH_DIST: a folder with
# WitMesh-Setup-<version>.exe and/or WitMesh-<version>.apk): named in the signed list, they turn on the
# "Download WitMesh" buttons in Settings → WitMesh (server/meshdl.mjs). Without them the buttons say "soon".
if [ -n "${WITMESH_DIST:-}" ]; then for f in "$WITMESH_DIST"/WitMesh-Setup*.exe "$WITMESH_DIST"/WitMesh*.apk; do [ -f "$f" ] && cp "$f" "$DIST/" && echo "WitMesh: $(basename "$f")"; done; fi
( cd "$DIST" && rm -f SHA256SUMS SHA256SUMS.sig && sha256sum -- * > SHA256SUMS )
# The publisher's signature of the checksums (ECDSA P-256, DER in base64): the server's updater and the installers
# take a release only with it (server/release-key.mjs holds the public key). The private key is kept outside the
# repository, on neither GitHub nor the website. Without it the build is not signed: fine for a build of your own
# (a fork signs with its own key, WITBOX_SIGNING_KEY, and names the public one in WITBOX_RELEASE_KEY), not for a release.
SIGN_KEY="${WITBOX_SIGNING_KEY:-$HOME/.config/witbox-release/signing-key.pem}"
if [ -f "$SIGN_KEY" ]; then
  openssl dgst -sha256 -sign "$SIGN_KEY" "$DIST/SHA256SUMS" | openssl base64 -A > "$DIST/SHA256SUMS.sig"; echo >> "$DIST/SHA256SUMS.sig"
  if [ -z "${WITBOX_SIGNING_KEY:-}" ]; then   # the publisher's key: the signature has to be one the released code accepts
    node --input-type=module -e 'import fs from "node:fs"; import { signedBy } from "./server/release-key.mjs"; process.exit(signedBy(fs.readFileSync(process.argv[1]), fs.readFileSync(process.argv[2], "utf8")) ? 0 : 1)' "$DIST/SHA256SUMS" "$DIST/SHA256SUMS.sig" \
      || { echo "SHA256SUMS.sig does not verify with the key in server/release-key.mjs — not a release" >&2; exit 1; }
  fi
  echo "signed: SHA256SUMS.sig"
else echo "NOT SIGNED: no signing key at $SIGN_KEY (the updater and the installers refuse an unsigned release)" >&2; fi
# the winget manifest of this version (submit the three files to microsoft/winget-pkgs under manifests/a/AviTwil/WitBox/<version>/)
WG="$DIST/winget/manifests/a/AviTwil/WitBox/$VER"; mkdir -p "$WG"
SHA="$(sha256sum "$DIST/WitBox-Setup.exe" | awk '{print toupper($1)}')"
# placeholders are filled on the manifest's lines only: comment lines keep their literal text ("{{VERSION}} … is filled")
for f in packaging/winget/*.yaml; do sed -e "/^[[:space:]]*#/!{s/{{VERSION}}/$VER/g;s/{{SHA256}}/$SHA/g;s/{{DATE}}/$(date -u +%F)/g}" "$f" > "$WG/$(basename "$f")"; done
echo "WitBox $VER release files:"; ls -la "$DIST"
