#!/usr/bin/env bash
# Runs ON THE VPS as root (deploy.sh --stats copies this folder over and runs it with sudo).
# Installs or updates the statistics page: the program, a system user, the daily systemd timer, and the nginx snippet
# for https://witbox.avitwil.io/stats/ (password protected). Never touches the password file
# /etc/nginx/witbox-stats.htpasswd, and keeps /etc/default/witbox-stats once it exists. nginx is reloaded only after
# `nginx -t` passes; on failure the previous files come back. Nothing on the public website changes.
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
SITE="${WITBOX_NGINX_SITE:-/etc/nginx/sites-available/witbox}"
SNIPPET=/etc/nginx/snippets/witbox-stats.conf
STAMP="$(date +%Y%m%d%H%M%S)"

[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' || { echo "python3 3.9 or newer is needed"; exit 1; }
for f in witbox_stats.py nginx_stats_edit.py nginx_site_edit.py; do python3 -I -B -m py_compile "$SRC/$f"; done
[ -f "$SITE" ] || { echo "nginx site file $SITE not found (set WITBOX_NGINX_SITE)"; exit 1; }

backup() { if [ -f "$1" ]; then cp -p "$1" "$1.bak-$STAMP"; fi; }
restore() { if [ -f "$1.bak-$STAMP" ]; then mv -f "$1.bak-$STAMP" "$1"; else rm -f "$1"; fi; }

echo "== program, user and timer"
getent group adm >/dev/null || { echo "group adm not found: who can read /var/log/nginx here?"; exit 1; }
id witbox-stats >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin witbox-stats
install -d -m 0755 /opt/witbox-stats
install -m 0644 "$SRC/witbox_stats.py" /opt/witbox-stats/witbox_stats.py
install -m 0644 "$SRC/witbox-stats.service" /etc/systemd/system/witbox-stats.service
install -m 0644 "$SRC/witbox-stats.timer" /etc/systemd/system/witbox-stats.timer
[ -f /etc/default/witbox-stats ] || install -m 0644 "$SRC/witbox-stats.default" /etc/default/witbox-stats

echo "== nginx"
others="$(grep -rhoE '^\s*server_name\s+[^;]+' /etc/nginx/sites-enabled 2>/dev/null | sed -E 's/^\s*server_name\s+//' | tr ' ' '\n' | grep -v -e '^witbox\.avitwil\.io$' -e '^_$' -e '^$' | sort -u || true)"
if [ -n "$others" ]; then
  echo "note: this nginx also serves: $(echo $others). If they share /var/log/nginx/access.log, their visits are counted too;"
  echo "      give witbox its own access_log and set WITBOX_STATS_LOGS in /etc/default/witbox-stats."
fi
backup "$SNIPPET"; backup "$SITE"
install -d -m 0755 /etc/nginx/snippets
install -m 0644 "$SRC/nginx-stats.conf" "$SNIPPET"
if ! python3 -I -B "$SRC/nginx_stats_edit.py" "$SITE"; then
  echo "could not place the stats page in $SITE (see above): putting the previous files back"
  restore "$SNIPPET"; restore "$SITE"; exit 1
fi
if ! nginx -t; then
  echo "nginx -t failed: putting the previous files back"
  restore "$SNIPPET"; restore "$SITE"; exit 1
fi
rm -f "$SNIPPET.bak-$STAMP"   # keep only the site backup

echo "== first run"
systemctl daemon-reload
systemctl enable --now witbox-stats.timer >/dev/null
systemctl reload nginx
systemctl start witbox-stats.service || { echo "the first run failed: journalctl -u witbox-stats"; exit 1; }
journalctl -u witbox-stats --no-pager -n 3 -o cat || true
systemctl list-timers witbox-stats.timer --no-pager | head -2 || true
if [ -f /etc/nginx/witbox-stats.htpasswd ]; then
  echo "page: https://witbox.avitwil.io/stats/ (your existing password)"
else
  echo "page: https://witbox.avitwil.io/stats/ answers 500 until you set a password (see below)"
fi
