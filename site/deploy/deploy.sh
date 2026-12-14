#!/usr/bin/env bash
# Publishes the website to the VPS.        usage: site/deploy/deploy.sh user@host
# Installs or updates the report relay.    usage: site/deploy/deploy.sh --relay user@host
#   (a separate step: the relay program, its systemd unit and the nginx snippet; see site/deploy/report-relay/README.md)
# Installs or updates the private stats page.  usage: site/deploy/deploy.sh --stats user@host
#   (visits from the nginx logs and download numbers from GitHub, at /stats/ behind a password; see site/deploy/stats/README.md)
set -euo pipefail
if [ "${1:-}" = "--relay" ]; then
  HOST="${2:?usage: deploy.sh --relay user@host}"; RELAY="$(cd "$(dirname "$0")/report-relay" && pwd)"
  for f in relay.py witbox-relay.service nginx-relay.conf nginx-zone.conf nginx_site_edit.py install.sh; do [ -f "$RELAY/$f" ] || { echo "missing $RELAY/$f"; exit 1; }; done
  python3 -I -B -m py_compile "$RELAY/relay.py"
  TMPDIR_REMOTE="$(ssh -o IPQoS=none "$HOST" 'mktemp -d /tmp/witbox-relay.XXXXXX')"
  scp -q -o IPQoS=none "$RELAY/relay.py" "$RELAY/witbox-relay.service" "$RELAY/nginx-relay.conf" "$RELAY/nginx-zone.conf" "$RELAY/nginx_site_edit.py" "$RELAY/install.sh" "$HOST:$TMPDIR_REMOTE/"
  ssh -t -o IPQoS=none "$HOST" "sudo bash $TMPDIR_REMOTE/install.sh; rc=\$?; rm -rf $TMPDIR_REMOTE; exit \$rc"
  cat <<'EOF'

relay installed on the server. Still to do by the owner (once, and again to rotate):
  1. github.com -> Settings -> Developer settings -> Fine-grained tokens -> Generate new token
     Resource owner: avitwil; Repository access: Only select repositories -> avitwil/WitBox
     Repository permissions: Issues -> Read and write (nothing else). Pick an expiry and note it.
  2. on the server:
       sudo install -d -m 0700 /etc/witbox-relay
       sudo sh -c 'umask 077; cat > /etc/witbox-relay/token'     # paste the token, Enter, then Ctrl-D
       sudo chmod 0600 /etc/witbox-relay/token
       sudo systemctl restart witbox-relay
  3. optional: create the label "user-report" in avitwil/WitBox (Issues -> Labels) so it is always added.
  Switch reports off: sudo rm /etc/witbox-relay/token && sudo systemctl restart witbox-relay
  Logs: journalctl -u witbox-relay -f
EOF
  exit 0
fi
if [ "${1:-}" = "--stats" ]; then
  HOST="${2:?usage: deploy.sh --stats user@host}"; STATS="$(cd "$(dirname "$0")/stats" && pwd)"; RELAY="$(cd "$(dirname "$0")/report-relay" && pwd)"
  FILES=("$STATS/witbox_stats.py" "$STATS/nginx_stats_edit.py" "$RELAY/nginx_site_edit.py" "$STATS/witbox-stats.service" "$STATS/witbox-stats.timer" "$STATS/witbox-stats.default" "$STATS/nginx-stats.conf" "$STATS/install.sh")
  for f in "${FILES[@]}"; do [ -f "$f" ] || { echo "missing $f"; exit 1; }; done
  python3 -I -B -m py_compile "$STATS/witbox_stats.py"
  TMPDIR_REMOTE="$(ssh -o IPQoS=none "$HOST" 'mktemp -d /tmp/witbox-stats.XXXXXX')"
  scp -q -o IPQoS=none "${FILES[@]}" "$HOST:$TMPDIR_REMOTE/"
  ssh -t -o IPQoS=none "$HOST" "sudo bash $TMPDIR_REMOTE/install.sh; rc=\$?; rm -rf $TMPDIR_REMOTE; exit \$rc"
  cat <<'EOF'

stats installed on the server; the page rebuilds every night. Still to do by the owner (once, and again to change it):
  set the page's password on the server (you type it; it is never shown or sent anywhere):
       printf 'avi:%s\n' "$(openssl passwd -apr1)" | sudo tee /etc/nginx/witbox-stats.htpasswd >/dev/null
       sudo chown root:www-data /etc/nginx/witbox-stats.htpasswd && sudo chmod 0640 /etc/nginx/witbox-stats.htpasswd
  then open https://witbox.avitwil.io/stats/
  Rebuild now: sudo systemctl start witbox-stats      Logs: journalctl -u witbox-stats
  Switch off: see site/deploy/stats/README.md
EOF
  exit 0
fi
HOST="${1:?usage: deploy.sh user@host   or   deploy.sh --relay user@host   or   deploy.sh --stats user@host}"; HERE="$(cd "$(dirname "$0")/.." && pwd)"
python3 "$HERE/build.py"
rsync -az --delete -e "ssh -o IPQoS=none" --exclude build.py --exclude versions.py --exclude deploy --exclude '__pycache__' "$HERE/" "$HOST:/var/www/witbox/"
echo "published to $HOST:/var/www/witbox"
