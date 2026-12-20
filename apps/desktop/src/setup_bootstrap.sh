#!/bin/sh
# WitBox Setup bootstrap (written and run by the desktop app; Linux and WSL).
# Gets install.sh and the server package of this release into <stage>, checks both against the release's
# signed SHA256SUMS, then hands over to install.sh. Progress lines for the app start with "@@WB ".
#   bootstrap.sh <stage dir> <release base url> <local dir or ""> -- <install.sh arguments…>
set -u
STAGE="$1"; BASE="${2%/}"; LOCAL="$3"; shift 3; [ "${1:-}" = "--" ] && shift
PKG=witbox-linux-x86_64.tar.gz
emit() { printf '@@WB %s\n' "$1"; }
fail() { echo "$1"; emit '{"type":"step","id":"fetch","state":"failed","message":"'"$2"'"}'; exit 1; }
emit '{"type":"step","id":"fetch","state":"running"}'
mkdir -p "$STAGE" && cd "$STAGE" || fail "cannot use $STAGE" "cannot create the download folder"
if [ -n "$LOCAL" ] && [ -f "$LOCAL/install.sh" ] && [ -f "$LOCAL/$PKG" ]; then
  echo "using the files in $LOCAL"
  cp "$LOCAL/install.sh" "$LOCAL/$PKG" . || fail "copy failed" "cannot copy the installer files"
else
  get() { # get <name>: curl, else wget, else python3
    if command -v curl >/dev/null 2>&1; then curl -fL --retry 3 -sS -o "$1" "$BASE/$1"
    elif command -v wget >/dev/null 2>&1; then wget -q -O "$1" "$BASE/$1"
    elif command -v python3 >/dev/null 2>&1; then python3 -c 'import sys,urllib.request; urllib.request.urlretrieve(sys.argv[1], sys.argv[2])' "$BASE/$1" "$1"
    else echo "curl, wget or python3 is needed to download WitBox"; return 1; fi
  }
  # WITBOX_SUMS_VERIFIED: the app (release_key.rs) has put the release's SHA256SUMS here after checking its signature
  [ -n "${WITBOX_SUMS_VERIFIED:-}" ] && [ -f SHA256SUMS ] && SUMS_OK=1 || SUMS_OK=
  for f in SHA256SUMS install.sh "$PKG"; do
    [ "$f" = SHA256SUMS ] && [ -n "$SUMS_OK" ] && continue
    echo "downloading $BASE/$f"
    get "$f" || fail "download of $f failed" "download failed - check the internet connection"
  done
  # The list of checksums has to be the publisher's: it is signed (ECDSA P-256; SHA256SUMS.sig is the signature, DER
  # in base64) with a key that is on neither GitHub nor the website. The same key is in release_key.rs, install.sh,
  # packaging/install.ps1 and server/release-key.mjs. WITBOX_RELEASE_KEY (a PEM file) names another publisher's key.
  if [ -n "$SUMS_OK" ]; then echo "signature ok: SHA256SUMS (checked by the app)"
  elif command -v openssl >/dev/null 2>&1; then
    if [ -n "${WITBOX_RELEASE_KEY:-}" ] && [ -f "$WITBOX_RELEASE_KEY" ]; then cp "$WITBOX_RELEASE_KEY" release-key.pem
    else cat > release-key.pem <<'KEY'
-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAECjeskvRVioVZSr6q2dX8PUsfHsLK
y+6gNHY4uzDIi4NveUFfeN5rKC/uyIrB6u6vMrqpSRJdc79mVAbYsPJ8zg==
-----END PUBLIC KEY-----
KEY
    fi
    get SHA256SUMS.sig 2>/dev/null || { rm -f install.sh "$PKG"; fail "the release has no SHA256SUMS.sig" "this release is not signed - nothing was installed"; }
    openssl base64 -d -A -in SHA256SUMS.sig -out SHA256SUMS.sig.bin 2>/dev/null \
      && openssl dgst -sha256 -verify release-key.pem -signature SHA256SUMS.sig.bin SHA256SUMS >/dev/null 2>&1 \
      || { rm -f install.sh "$PKG"; fail "SHA256SUMS is not signed with the WitBox release key" "the release is not signed by WitBox - nothing was installed"; }
    echo "signature ok: SHA256SUMS"
  else # without the signature the checksums prove nothing: nothing unsigned is run
    rm -f install.sh "$PKG"; fail "openssl is needed to check the release's signature (install it, e.g. sudo apt install openssl)" "openssl is not installed, so the release's signature cannot be checked - install openssl and try again"
  fi
  for f in install.sh "$PKG"; do
    want="$(awk -v f="$f" '{ n=$2; sub(/^\*/, "", n); if (n == f) print $1 }' SHA256SUMS | head -n1)"
    got="$(sha256sum "$f" | cut -d' ' -f1)"
    [ -n "$want" ] && [ "$want" = "$got" ] || { rm -f "$f"; fail "checksum mismatch for $f (expected ${want:-nothing listed}, got $got)" "the download is damaged (checksum mismatch)"; }
    echo "checksum ok: $f"
  done
fi
sed -i 's/\r$//' install.sh 2>/dev/null || true
emit '{"type":"step","id":"fetch","state":"done"}'
exec bash ./install.sh "$@"
