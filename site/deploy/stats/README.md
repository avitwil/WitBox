# WitBox stats page

A private page at `https://witbox.avitwil.io/stats/` (password) that shows, once a day:

- **Visits to the website:** page views and approximate unique visitors per day (30 days), views by hour of day
  (Israel time), the most-viewed pages, the sites visitors came from, English vs Hebrew, and how often the site's own
  `install.sh`, `install.ps1` and `docker-compose.yml` were fetched (the install commands load them).
- **Downloads:** GitHub's public download count for every file of every release (per release, per file across
  releases, and per day from the second day on), and the container image's total downloads from its package page.

Nothing is added to the website: no tracking script and no cookies. Installed WitBox sends nothing.

## How it works

- `witbox_stats.py` (Python 3 standard library, one file) reads the access logs nginx already writes
  (`/var/log/nginx/access.log*`, plain and `.gz`, "combined" format), asks the GitHub API for the release counts and
  reads the image's package page, keeps per-day totals in `/var/lib/witbox-stats/state.json` and writes
  `/var/lib/witbox-stats/www/index.html`.
- `witbox-stats.timer` runs it every night at 01:20 UTC (03:20 Israel time in winter), after the log rotation.
  Days that have rotated out of the logs keep their saved totals, so the history grows past the logs' 14 days.
- `nginx-stats.conf` serves that folder at `/stats/` with `auth_basic`. The folder is outside `/var/www/witbox`,
  so a site deploy (`rsync --delete`) never removes it. Opening the page is not logged and not counted.
- `install.sh` runs on the VPS as root, called by `site/deploy/deploy.sh --stats user@host`. It backs up the live
  site file, adds the include to the HTTPS block only (`nginx_stats_edit.py`), and puts the old files back if
  `nginx -t` fails. Running it again changes nothing.

## Privacy

What is saved: per-day counts only. No IP address, user agent, or full referring address is ever written by this
program; unique visitors are counted in memory from the logs and only the number is kept. Referring sites are kept
as a host name only (`facebook.com`). nginx's own logs are untouched and rotate as before.

What is counted as a robot (left out): user agents that name themselves as crawlers, link previews, monitors or
scripts; any address that asked for `/robots.txt` or probed for weaknesses (`/wp-login.php`, `/.env`, ...) that day.
`curl`/`wget` count only for the install files, never as page views. The numbers are approximate.

## Password

Set once on the server (you type it at the prompt; it is not shown, logged or sent anywhere):

    printf 'avi:%s\n' "$(openssl passwd -apr1)" | sudo tee /etc/nginx/witbox-stats.htpasswd >/dev/null
    sudo chown root:www-data /etc/nginx/witbox-stats.htpasswd && sudo chmod 0640 /etc/nginx/witbox-stats.htpasswd

Until that file exists the page answers 500 (never without a password). Run the same lines again to change it.

## Settings

`/etc/default/witbox-stats` (kept on updates): `WITBOX_STATS_LOGS`, the logs to read. If this nginx serves other
websites into the same log, give the witbox server its own `access_log` and point this there.

## Run now, logs, switch off

    sudo systemctl start witbox-stats           # rebuild now
    journalctl -u witbox-stats                  # what it did
    sudo systemctl disable --now witbox-stats.timer                        # stop updating

To remove the page completely: `sudo systemctl disable --now witbox-stats.timer`, delete the include line
`include /etc/nginx/snippets/witbox-stats.conf;` from `/etc/nginx/sites-available/witbox`, `sudo nginx -t &&
sudo systemctl reload nginx`, then `sudo rm -r /var/lib/witbox-stats /opt/witbox-stats /etc/nginx/snippets/witbox-stats.conf`.

## Tests

    node tests/stats.test.mjs        # sample logs and a stand-in GitHub; nothing leaves the machine
