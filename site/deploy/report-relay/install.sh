#!/usr/bin/env bash
# Runs ON THE VPS as root (deploy.sh --relay copies this folder over and runs it with sudo).
# Installs or updates the report relay: the program, its systemd unit, the nginx zone and snippet. Never touches
# /etc/witbox-relay/token. nginx is reloaded only after `nginx -t` passes; on failure the previous files come back.
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
SITE="${WITBOX_NGINX_SITE:-/etc/nginx/sites-available/witbox}"
SNIPPET=/etc/nginx/snippets/witbox-report-relay.conf
ZONE=/etc/nginx/conf.d/witbox-report-zone.conf
STAMP="$(date +%Y%m%d%H%M%S)"

[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' || { echo "python3 3.9 or newer is needed"; exit 1; }
python3 -I -B -m py_compile "$SRC/relay.py"
[ -f "$SITE" ] || { echo "nginx site file $SITE not found (set WITBOX_NGINX_SITE)"; exit 1; }

backup() { if [ -f "$1" ]; then cp -p "$1" "$1.bak-$STAMP"; fi; }
restore() { if [ -f "$1.bak-$STAMP" ]; then mv -f "$1.bak-$STAMP" "$1"; else rm -f "$1"; fi; }

echo "== program and unit"
install -d -m 0755 /opt/witbox-relay
install -m 0644 "$SRC/relay.py" /opt/witbox-relay/relay.py
install -m 0644 "$SRC/witbox-relay.service" /etc/systemd/system/witbox-relay.service
install -d -m 0700 -o root -g root /etc/witbox-relay      # the folder only; the token file is the owner's

echo "== nginx"
backup "$SNIPPET"; backup "$ZONE"; backup "$SITE"
install -d -m 0755 /etc/nginx/snippets
install -m 0644 "$SRC/nginx-relay.conf" "$SNIPPET"
install -m 0644 "$SRC/nginx-zone.conf" "$ZONE"
# the relay only in the HTTPS block; the port-80 block answers /api/report with 403 itself; HSTS if not sent yet.
# Certbot's TLS lines are not touched.
HSTS_FLAG=""
if grep -rqis --exclude="$(basename "$SITE")*" 'strict-transport-security' /etc/nginx/nginx.conf /etc/nginx/conf.d /etc/nginx/snippets; then HSTS_FLAG="--hsts-elsewhere"; fi
if ! python3 -I -B "$SRC/nginx_site_edit.py" "$SITE" $HSTS_FLAG; then
  echo "could not place the relay in $SITE (see above): putting the previous files back"
  restore "$SNIPPET"; restore "$ZONE"; restore "$SITE"
  exit 1
fi
if ! nginx -t; then
  echo "nginx -t failed: putting the previous files back"
  restore "$SNIPPET"; restore "$ZONE"; restore "$SITE"
  exit 1
fi
rm -f "$SNIPPET.bak-$STAMP" "$ZONE.bak-$STAMP"   # keep only the site backup

echo "== service"
systemctl daemon-reload
systemctl enable witbox-relay.service >/dev/null
systemctl restart witbox-relay.service
systemctl reload nginx
sleep 1
systemctl --no-pager --lines=0 status witbox-relay.service || true
code="$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data '{}' http://127.0.0.1:8790/api/report || true)"
echo "relay answers on 127.0.0.1:8790 (an empty report gives 400 with a token, 503 without one): $code"
