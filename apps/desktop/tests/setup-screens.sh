#!/usr/bin/env bash
# Screenshots of every screen of the Setup window (and of the built-in pages), Hebrew and English, rendered from
# the HTML that is embedded in the binary, in a headless Chromium with a stubbed bridge (tests/setup-stub.js).
#   tests/setup-screens.sh <output dir>        CHROME=/path/to/chrome-headless-shell overrides the browser
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="${1:?output directory}"; mkdir -p "$OUT"; OUT="$(cd "$OUT" && pwd)"
CHROME="${CHROME:-$(ls "$HOME"/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell 2>/dev/null | tail -1)}"
[ -x "$CHROME" ] || { echo "no headless Chromium (set CHROME=...)" >&2; exit 1; }
export PATH="$HOME/.cargo/bin:$PATH"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
WITBOX_DUMP_DIR="$TMP" cargo test --quiet -- --ignored dump_setup_html >/dev/null
python3 -I - "$TMP/setup.html" tests/setup-stub.js <<'PY'
import sys
html = open(sys.argv[1], encoding="utf-8").read(); stub = open(sys.argv[2], encoding="utf-8").read()
open(sys.argv[1], "w", encoding="utf-8").write(html.replace("</body>", "<script>" + stub + "</script></body>"))
PY
shot() { "$CHROME" --no-sandbox --hide-scrollbars --window-size=980,720 --virtual-time-budget=3000 --screenshot="$OUT/$1.png" "file://$TMP/$2" >/dev/null 2>&1; echo "$OUT/$1.png"; }
for lang in he en; do
  for scene in what what-app server server-nokvm run run-details need-claude need-tailscale failed done-server done-app terminal restart legacy; do
    shot "setup-$lang-$scene" "setup.html#$lang,$scene"
  done
done
for page in welcome settings netlogin connecting error; do shot "page-$page" "page-$page.html"; done
