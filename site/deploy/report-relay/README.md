# WitBox report relay

A small service on the website's VPS. When a WitBox owner approves a bug report, the installation POSTs it to
`https://witbox.avitwil.io/api/report`; the relay checks it, cleans it a second time and opens an issue in the public
repository `avitwil/WitBox` with a GitHub token that lives only on the VPS.

- `relay.py`: the service (Python 3 standard library, one file, listens on 127.0.0.1:8790)
- `witbox-relay.service`: systemd unit (DynamicUser, sandboxed, token by `LoadCredential=`)
- `nginx-relay.conf` / `nginx-zone.conf`: the nginx snippet (only `POST /api/report`, 64 KB, rate zone) and its zone
- `install.sh`: runs on the VPS as root; called by `site/deploy/deploy.sh --relay user@host`
- tests: `node tests/relay.test.mjs` (a stand-in GitHub API; nothing leaves the machine)

## Threat model

A public, unauthenticated endpoint that writes to a public tracker.

What stops spam: nginx `limit_req` (10/min per address), then the relay's own limits: 5 an hour and 15 a day per
network (an IPv6 /64 or an IPv4 /24: one person holds many addresses), 40 a day per wider network (/48, /16), 200 a
day in all, kept across restarts; the same title and body within 7 days returns the existing issue.
Only well-formed version-1 reports are accepted (strict JSON shape, sizes, types; unknown fields refused).

What stops leaks and abuse of GitHub: the installation cleans the report first; the relay cleans again (e-mail, IP and
MAC addresses, tailnet names, bearer tokens, JWTs, vendor API keys, long hex/base64 runs, home folders, phone numbers),
and makes the text inert: no raw HTML, no @mentions, no #references, no links or images (URLs appear as code), lines and
length capped. The token is never logged or returned; the log has no report text and no client address; limits store
only salted hashes of the address's network, with a new salt each day.

What it does not stop: someone who reads WitBox's source can send made-up reports within the limits, from many
addresses (up to 200 a day). Cleaning is pattern-based and can miss personal data written in an unusual form. If that
happens, turn reports off (below) and delete the issues.

## HTTPS only

Reports must only ever arrive encrypted.
- `location = /api/report` (the relay snippet) is included only in the 443 server block.
- The port-80 block answers `/api/report` itself with 403 `{"error":"reports must be sent over HTTPS"}`. It is never
  proxied and never redirected: a redirected POST could make a client send the report again, still in clear. Its
  `if ($uri = /api/report) { break; }` comes before Certbot's `if ($host = ...) { return 301 ...; }`, so every other
  path keeps that redirect.
- The HTTPS block sends `Strict-Transport-Security: max-age=31536000` (added only if nginx does not send it yet).
- nginx passes `X-Forwarded-Proto $scheme`; the relay refuses (403) any request where that header is present and is
  not exactly `https`.
- `install.sh` applies this to the live site file with `nginx_site_edit.py`. The script never changes Certbot's TLS
  lines and running it again changes nothing. It backs up the file and puts the old one back if `nginx -t` fails.

## Token

A fine-grained token: resource owner avitwil, only the repository avitwil/WitBox, permission **Issues: Read and write**,
nothing else, with an expiry date.

    sudo install -d -m 0700 /etc/witbox-relay
    sudo sh -c 'umask 077; cat > /etc/witbox-relay/token'    # paste, Enter, Ctrl-D
    sudo systemctl restart witbox-relay

Rotate: create the new token, write it over the same file the same way, restart, then revoke the old one on GitHub.
Optional: create the label `user-report` in the repository; a failure to add labels never stops an issue.

## Switch reports off

    sudo rm /etc/witbox-relay/token && sudo systemctl restart witbox-relay

The relay keeps running and answers 503 "reports are not being accepted right now". To stop it entirely:
`sudo systemctl disable --now witbox-relay` (nginx then answers the same 503).

## Logs

    journalctl -u witbox-relay -f

One line per request: time, status, outcome, kind, version, sizes, duration. GitHub's own errors appear as
`event=github-error github_status=... message=...`.
