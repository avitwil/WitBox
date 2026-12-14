#!/usr/bin/env python3
"""WitBox site and download statistics: one private HTML page, rebuilt once a day on the website's VPS.

Visits come from the access logs nginx already writes; downloads come from GitHub's public numbers (release asset
download counts, and the container image's total downloads from its package page). Nothing is added to the website:
no tracking script, no cookies, and nothing inside installed WitBox.

What is kept: per-day totals only (page views, approximate visitors, views by hour, pages, referring sites, site
files fetched, and the download totals). No IP address, user agent or full referrer address is ever written: unique
visitors are counted in memory from the logs and only the number is saved.

usage: witbox_stats.py [--logs GLOB]... [--state DIR] [--out DIR] [--tz ZONE] [--no-network] [--now ISO-TIME]

  --logs GLOB    nginx access logs in the "combined" format; plain or .gz (default /var/log/nginx/access.log*)
  --state DIR    where the per-day totals are kept (default /var/lib/witbox-stats)
  --out DIR      where index.html is written (default <state>/www)
  --tz ZONE      time zone for days and hours (default Asia/Jerusalem)
  --no-network   do not ask GitHub; keep the last download numbers
  --now TIME     pretend it is this time (tests)
Environment (tests): WITBOX_STATS_GITHUB_API, WITBOX_STATS_GHCR_URL override the two addresses read.
"""
import argparse
import datetime as dt
import glob
import gzip
import html
import json
import os
import re
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request

REPO = 'avitwil/WitBox'
SITE_HOST = 'witbox.avitwil.io'
GITHUB_API = os.environ.get('WITBOX_STATS_GITHUB_API', 'https://api.github.com').rstrip('/')
GHCR_URL = os.environ.get('WITBOX_STATS_GHCR_URL', 'https://github.com/avitwil/WitBox/pkgs/container/witbox')
USER_AGENT = 'witbox-stats (+https://witbox.avitwil.io)'
STATE_VERSION = 1

LINE = re.compile(r'^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+)(?: [^"]*)?" (\d{3}) \S+ "([^"]*)" "([^"]*)"')
# crawlers, link previews, monitors and scripts; curl/wget are not here because the install command uses them
BOT_UA = re.compile(r'bot|crawl|spider|slurp|scrap|archiver|facebookexternalhit|embedly|preview|whatsapp|telegram|'
                    r'skypeuripreview|vkshare|pinterest|bitly|monitor|uptime|pingdom|statuscake|headless|phantom|'
                    r'lighthouse|python|java/|okhttp|go-http|httpclient|libwww|axios|node-fetch|undici|aiohttp|'
                    r'scan|nmap|masscan|zgrab|censys|nuclei|feed|rss', re.I)
TOOL_UA = re.compile(r'^(curl|wget|powershell|winhttp|microsoft-cryptoapi)|windowspowershell', re.I)
PROBE = re.compile(r'(^/wp-|\.php\b|/\.env|/\.git|/cgi-bin|/admin|/xmlrpc|/vendor/|/actuator|/boaform|\.aspx?\b)', re.I)
ASSET = re.compile(r'\.(css|js|mjs|map|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|txt|xml|json|webmanifest|ps1|sh|yml|'
                   r'ya?ml|zip|gz|exe|deb|apk)$', re.I)
SITE_FILES = ('/install.sh', '/install.ps1', '/docker-compose.yml')
SKIP_PREFIX = ('/api/', '/stats/')


# ---------------------------------------------------------------------------------------------------- the logs
def open_log(path):
    if path.endswith('.gz'):
        return gzip.open(path, 'rt', encoding='utf-8', errors='replace')
    return open(path, encoding='utf-8', errors='replace')


def page_path(raw):
    """The page a request is for ('/' , '/download', '/he/'), or None if it is not a page."""
    path = urllib.parse.unquote(raw.split('?', 1)[0].split('#', 1)[0])
    if not path.startswith('/') or path.startswith(SKIP_PREFIX) or ASSET.search(path):
        return None
    if path.endswith('.html'):
        path = path[:-5]
    if path.endswith('/index'):
        path = path[:-5]
    if len(path) > 1 and not path.endswith('/') and '.' in path.rsplit('/', 1)[-1]:
        return None
    return path[:120] or '/'


def referrer_site(ref):
    if not ref or ref == '-':
        return None
    try:
        host = (urllib.parse.urlsplit(ref).hostname or '').lower()
    except ValueError:
        return None
    if not host or host == SITE_HOST or host.endswith('.' + SITE_HOST):
        return None
    return host[4:] if host.startswith('www.') else host


def new_day():
    return {'views': 0, 'visitors': 0, 'bots': 0, 'hours': [0] * 24, 'pages': {}, 'referrers': {},
            'lang': {'en': 0, 'he': 0}, 'files': {}}


def bump(d, key, n=1):
    d[key] = d.get(key, 0) + n


def read_logs(patterns, tz):
    """Per-day totals from the logs, and the first moment the logs cover (local time), or (None, {}) if empty."""
    paths = sorted({p for pat in patterns for p in glob.glob(pat) if os.path.isfile(p)})
    days, people, bots, first = {}, {}, {}, None
    rows = []
    for path in paths:
        try:
            f = open_log(path)
        except OSError as e:
            print(f'skipped {path}: {e}', file=sys.stderr)
            continue
        with f:
            try:
                for line in f:
                    m = LINE.match(line)
                    if not m:
                        continue
                    ip, when, method, target, status, ref, ua = m.groups()
                    try:
                        t = dt.datetime.strptime(when, '%d/%b/%Y:%H:%M:%S %z').astimezone(tz)
                    except ValueError:
                        continue
                    if first is None or t < first:
                        first = t
                    rows.append((t, ip, method, target, int(status), ref, ua))
            except (OSError, EOFError) as e:          # a half-written .gz still gives what it read
                print(f'stopped early in {path}: {e}', file=sys.stderr)
    # an address that looks for robots.txt or probes for weaknesses is a robot for that whole day
    for t, ip, method, target, status, ref, ua in rows:
        day = t.date().isoformat()
        path = target.split('?', 1)[0]
        if path == '/robots.txt' or PROBE.search(path) or BOT_UA.search(ua) or ua in ('', '-'):
            bots.setdefault(day, set()).add(ip)
    seen = set()
    for t, ip, method, target, status, ref, ua in sorted(rows, key=lambda r: r[0]):
        key = (t, ip, target, ua)
        if key in seen:                               # the same line in two rotated files
            continue
        seen.add(key)
        day = t.date().isoformat()
        d = days.setdefault(day, new_day())
        if method not in ('GET', 'HEAD') or status not in (200, 206, 304):
            continue
        path = target.split('?', 1)[0]
        if path in SITE_FILES and method == 'GET' and status in (200, 206) and not BOT_UA.search(ua):
            bump(d['files'], path.lstrip('/'))
            continue
        page = page_path(target)
        if page is None or method != 'GET':
            continue
        if ip in bots.get(day, ()) or TOOL_UA.search(ua):
            d['bots'] += 1
            continue
        d['views'] += 1
        d['hours'][t.hour] += 1
        bump(d['pages'], page)
        bump(d['lang'], 'he' if page == '/he' or page.startswith('/he/') else 'en')
        site = referrer_site(ref)
        if site:
            bump(d['referrers'], site)
        people.setdefault(day, set()).add((ip, ua))
    for day, who in people.items():
        days[day]['visitors'] = len(who)
    return first, days


def merge_days(state, first, fresh):
    """Days the logs cover from start to end replace what was kept; the first, partly rotated-away day is used only
    if nothing was kept for it. Days no longer in the logs keep their saved totals."""
    kept = state.setdefault('days', {})
    first_day = first.date().isoformat() if first else None
    for day, d in fresh.items():
        partial = day == first_day and (first.hour, first.minute) > (0, 5)
        if partial and day in kept and not kept[day].get('partial'):
            continue
        if partial and day in kept and kept[day].get('views', 0) > d['views']:
            continue
        d['partial'] = partial
        kept[day] = d


# ---------------------------------------------------------------------------------------------------- downloads
def fetch(url, accept='application/json'):
    req = urllib.request.Request(url, headers={'User-Agent': USER_AGENT, 'Accept': accept})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read(4 * 1024 * 1024).decode('utf-8', 'replace')


def asset_kind(name):
    """'witbox-app_1.26.26_amd64.deb' -> 'witbox-app_amd64.deb': the same file across releases."""
    return re.sub(r'[_-]?v?\d+\.\d+\.\d+(?:[-.][0-9A-Za-z]+)?(?=[_.-]|$)', '', name) or name


def github_downloads():
    by_release, by_kind, published = {}, {}, {}
    for page in range(1, 51):
        data = json.loads(fetch(f'{GITHUB_API}/repos/{REPO}/releases?per_page=100&page={page}',
                                'application/vnd.github+json'))
        if not isinstance(data, list):
            raise ValueError('unexpected answer from GitHub')
        for rel in data:
            tag = str(rel.get('tag_name') or rel.get('name') or rel.get('id'))
            n = 0
            for a in rel.get('assets') or []:
                c = int(a.get('download_count') or 0)
                n += c
                bump(by_kind, asset_kind(str(a.get('name', '?'))), c)
            by_release[tag] = n
            published[tag] = (rel.get('published_at') or rel.get('created_at') or '')[:10]
        if len(data) < 100:
            break
    return {'total': sum(by_release.values()), 'by_release': by_release, 'by_kind': by_kind, 'published': published}


def parse_count(s):
    s = s.strip().replace(',', '')
    m = re.fullmatch(r'(\d+(?:\.\d+)?)\s*([kKmM]?)', s)
    if not m:
        return None
    return int(round(float(m.group(1)) * {'': 1, 'k': 1000, 'm': 1000000}[m.group(2).lower()]))


def ghcr_downloads():
    page = fetch(GHCR_URL, 'text/html')
    i = page.find('Total downloads')
    if i < 0:
        return None
    near = page[i:i + 600]
    m = re.search(r'title="([\d,]+)"', near)
    if m:
        return parse_count(m.group(1))
    m = re.search(r'>\s*([\d.,]+\s*[kKmM]?)\s*<', near)
    return parse_count(m.group(1)) if m else None


def update_downloads(state, today, now_iso, network):
    snaps = state.setdefault('downloads', {})
    if not network:
        return []
    errors, snap = [], {}
    try:
        snap.update(github_downloads())
    except (OSError, ValueError, urllib.error.URLError) as e:
        errors.append(f'GitHub releases: {e}')
    try:
        snap['ghcr'] = ghcr_downloads()
        if snap['ghcr'] is None:
            errors.append('container image: the number was not found on the package page')
    except (OSError, ValueError, urllib.error.URLError) as e:
        errors.append(f'container image: {e}')
    if snap:
        old = snaps.get(today, {})
        merged = {**old, **{k: v for k, v in snap.items() if v is not None}}
        merged['taken'] = now_iso
        snaps[today] = merged
    return errors


# ---------------------------------------------------------------------------------------------------- the page
def esc(s):
    return html.escape(str(s), quote=True)


def num(n):
    return '—' if n is None else f'{n:,}'


def bars(values, labels, height=150, color='#6d5dfc', label_every=1, title=''):
    """A small SVG bar chart; values may hold None (no data)."""
    w = max(len(values), 1)
    top = max([v for v in values if v] + [1])
    bw = 100.0 / w
    out = [f'<svg viewBox="0 0 100 {height / 3:.0f}" preserveAspectRatio="none" class="chart" role="img" '
           f'aria-label="{esc(title)}">']
    for i, v in enumerate(values):
        if not v:
            continue
        h = (v / top) * (height / 3 - 2)
        out.append(f'<rect x="{i * bw + bw * 0.12:.3f}" y="{height / 3 - h:.3f}" width="{bw * 0.76:.3f}" '
                   f'height="{h:.3f}" fill="{color}"><title>{esc(labels[i])}: {v:,}</title></rect>')
    out.append('</svg><div class="axis">')
    for i, lab in enumerate(labels):
        out.append(f'<span>{esc(lab) if i % label_every == 0 else ""}</span>')
    out.append('</div>')
    return ''.join(out)


def top_table(counts, head, limit=12):
    rows = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:limit]
    if not rows:
        return '<p class="muted">אין עדיין נתונים.</p>'
    total = sum(counts.values()) or 1
    body = ''.join(f'<tr><td dir="ltr">{esc(k)}</td><td>{v:,}</td><td class="muted">{v * 100 / total:.0f}%</td></tr>'
                   for k, v in rows)
    return f'<table><tr><th>{esc(head)}</th><th>מספר</th><th></th></tr>{body}</table>'


def add_counts(days, key):
    out = {}
    for d in days:
        for k, v in d.get(key, {}).items():
            bump(out, k, v)
    return out


def render(state, today, now, errors):
    days = state.get('days', {})
    t = dt.date.fromisoformat(today)
    span = lambda n: [(t - dt.timedelta(days=i)).isoformat() for i in range(n - 1, -1, -1)]
    last30, last7 = span(30), span(7)
    yday = (t - dt.timedelta(days=1)).isoformat()
    get = lambda day, k: days.get(day, {}).get(k)
    week = [days[d] for d in last7 if d in days]
    month = [days[d] for d in last30 if d in days]
    hours = [sum(d['hours'][h] for d in week) for h in range(24)]

    snaps = state.get('downloads', {})
    snap_days = sorted(snaps)
    latest = snaps[snap_days[-1]] if snap_days else {}

    def delta(key, a, b):
        sa, sb = snaps.get(a, {}).get(key), snaps.get(b, {}).get(key)
        return None if sa is None or sb is None else max(sb - sa, 0)

    daily_dl, daily_pull = [], []
    for day in last30:
        prev = (dt.date.fromisoformat(day) - dt.timedelta(days=1)).isoformat()
        daily_dl.append(delta('total', prev, day))
        daily_pull.append(delta('ghcr', prev, day))

    def since(days_back, key):
        base = (t - dt.timedelta(days=days_back)).isoformat()
        older = [d for d in snap_days if d <= base and snaps[d].get(key) is not None]
        if not older or latest.get(key) is None:
            return None
        return max(latest[key] - snaps[older[-1]][key], 0)

    releases = latest.get('by_release', {})
    published = latest.get('published', {})
    rel_rows = sorted(releases.items(), key=lambda kv: (published.get(kv[0], ''), kv[0]), reverse=True)[:15]
    rel_table = ''.join(f'<tr><td dir="ltr">{esc(k)}</td><td class="muted">{esc(published.get(k, ""))}</td>'
                        f'<td>{v:,}</td></tr>' for k, v in rel_rows) or '<tr><td colspan="3" class="muted">אין עדיין נתונים.</td></tr>'
    partial_note = ''
    covered = sorted(days)
    if covered:
        partial_note = f'הנתונים על כניסות מתחילים ב-{esc(covered[0])}.'

    cards = [
        ('כניסות היום', num(get(today, 'views') or 0), 'עד עכשיו'),
        ('כניסות אתמול', num(get(yday, 'views')), ''),
        ('כניסות ב-7 ימים', num(sum(d['views'] for d in week)), f'סכום המבקרים היומיים: {num(sum(d["visitors"] for d in week))}'),
        ('כניסות ב-30 יום', num(sum(d['views'] for d in month)), ''),
        ('הורדות מ-GitHub', num(latest.get('total')), f'{num(since(7, "total"))} ב-7 ימים'),
        ('הורדות image ב-Docker', num(latest.get('ghcr')), f'{num(since(7, "ghcr"))} ב-7 ימים'),
    ]
    card_html = ''.join(f'<div class="card"><div class="k">{esc(a)}</div><div class="v">{b}</div>'
                        f'<div class="muted">{esc(c)}</div></div>' for a, b, c in cards)
    err_html = ''.join(f'<p class="warn">לא עודכן היום: {esc(e)}</p>' for e in errors)
    short = [d[5:] for d in last30]
    views30 = [get(d, 'views') for d in last30]
    visitors30 = [get(d, 'visitors') for d in last30]
    files = add_counts(week, 'files')
    lang = add_counts(week, 'lang')

    return f'''<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>WitBox: כניסות והורדות</title>
<style>
body{{font-family:system-ui,-apple-system,"Segoe UI",Arial,sans-serif;margin:0;background:#0f1117;color:#e7e9ee;line-height:1.5}}
main{{max-width:1000px;margin:0 auto;padding:24px 16px 48px}}
h1{{font-size:24px;margin:0 0 4px}} h2{{font-size:17px;margin:32px 0 10px}}
.muted{{color:#9097a6;font-size:13px}} .warn{{color:#ffb454;font-size:14px;margin:6px 0}}
.cards{{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin-top:18px}}
.card{{background:#181b24;border:1px solid #262a36;border-radius:10px;padding:12px}}
.card .k{{font-size:13px;color:#b5bccb}} .card .v{{font-size:26px;font-weight:700;margin:2px 0}}
.panel{{background:#181b24;border:1px solid #262a36;border-radius:10px;padding:14px}}
.chart{{width:100%;height:150px;display:block}}
.axis{{display:flex;direction:ltr;font-size:10px;color:#7d8494}} .axis span{{flex:1;text-align:center;overflow:hidden;white-space:nowrap}}
.grid2{{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px}}
table{{width:100%;border-collapse:collapse;font-size:14px}} th,td{{text-align:start;padding:5px 6px;border-bottom:1px solid #262a36}}
th{{color:#9097a6;font-weight:500}} .legend span{{display:inline-block;width:10px;height:10px;border-radius:2px;margin-inline-end:4px}}
</style></head><body><main>
<h1>WitBox: כניסות לאתר והורדות</h1>
<div class="muted">עודכן {esc(now.strftime("%d.%m.%Y %H:%M"))} (שעון ישראל). מתעדכן פעם ביום.</div>
{err_html}
<div class="cards">{card_html}</div>

<h2>כניסות לאתר ב-30 הימים האחרונים</h2>
<div class="panel">{bars(views30, short, label_every=3, title="כניסות ליום")}
<div class="muted legend"><span style="background:#6d5dfc"></span>צפיות בדפים ביום</div></div>
<div class="panel" style="margin-top:10px">{bars(visitors30, short, color="#2bb3a3", label_every=3, title="מבקרים ליום")}
<div class="muted legend"><span style="background:#2bb3a3"></span>מבקרים שונים ביום (בקירוב)</div></div>

<h2>באילו שעות נכנסים (7 ימים, שעון ישראל)</h2>
<div class="panel">{bars(hours, [f"{h:02d}" for h in range(24)], color="#e0a030", label_every=2, title="כניסות לפי שעה")}</div>

<div class="grid2">
<div><h2>דפים (7 ימים)</h2><div class="panel">{top_table(add_counts(week, "pages"), "דף")}</div></div>
<div><h2>מאיפה הגיעו (7 ימים)</h2><div class="panel">{top_table(add_counts(week, "referrers"), "אתר מפנה")}
<p class="muted">רק כניסות שהגיעו מקישור באתר אחר. השאר נכנסו ישירות או שהדפדפן לא מסר מאיפה.</p></div></div>
</div>
<div class="grid2">
<div><h2>שפה (7 ימים)</h2><div class="panel"><table><tr><th>שפה</th><th>צפיות</th></tr>
<tr><td>אנגלית</td><td>{lang.get("en", 0):,}</td></tr><tr><td>עברית</td><td>{lang.get("he", 0):,}</td></tr></table></div></div>
<div><h2>קבצים שהאתר עצמו מגיש (7 ימים)</h2><div class="panel">{top_table(files, "קובץ")}
<p class="muted">install.sh נטען בפקודת ההתקנה, ו-docker-compose.yml בהתקנה עם Docker.</p></div></div>
</div>

<h2>הורדות ב-30 הימים האחרונים</h2>
<div class="panel">{bars(daily_dl, short, color="#5aa0ff", label_every=3, title="הורדות מ-GitHub ליום")}
<div class="muted legend"><span style="background:#5aa0ff"></span>הורדות קבצים מ-GitHub ביום (מתחיל אחרי יומיים של ספירה)</div></div>
<div class="panel" style="margin-top:10px">{bars(daily_pull, short, color="#c36bff", label_every=3, title="הורדות image ליום")}
<div class="muted legend"><span style="background:#c36bff"></span>הורדות ה-image של Docker ביום</div></div>

<div class="grid2">
<div><h2>הורדות לפי גרסה (מתחילת הגרסה)</h2><div class="panel"><table><tr><th>גרסה</th><th>פורסמה</th><th>הורדות</th></tr>{rel_table}</table></div></div>
<div><h2>הורדות לפי קובץ (כל הגרסאות)</h2><div class="panel">{top_table(latest.get("by_kind", {}), "קובץ", limit=20)}</div></div>
</div>

<h2>איך זה נספר</h2>
<div class="panel muted">
<p>כניסות: מיומני השרת שה-nginx כבר כותב. נספרות רק צפיות בדפים, בלי תמונות וקבצים. רובוטים, סורקים ותצוגות מקדימות של קישורים
לא נספרים, לפי השם שהם מציגים ולפי בקשות אופייניות להם, ולכן המספרים בקירוב. מבקר שונה הוא כתובת ודפדפן שונים באותו יום.</p>
<p>הורדות: מהמספרים הציבוריים של GitHub לכל קובץ בכל גרסה, ומדף החבילה של ה-image. הורדות ישירות מ-GitHub לא עוברות באתר, ולכן הן לא ביומני השרת.</p>
<p>לא נשמרות כתובות IP, פרטי דפדפן או כתובות מלאות של אתרים מפנים. נשמרים רק סיכומים לכל יום. באתר אין קוד מעקב או עוגיות, ו-WitBox שמותקן אצל אנשים לא שולח כלום.</p>
<p>{partial_note}</p>
</div>
</main></body></html>
'''


# ---------------------------------------------------------------------------------------------------- main
def write_atomic(path, text, mode=0o644):
    d = os.path.dirname(path)
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix='.tmp-')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            f.write(text)
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def load_state(path):
    try:
        with open(path, encoding='utf-8') as f:
            s = json.load(f)
        if isinstance(s, dict) and s.get('version') == STATE_VERSION:
            return s
        print(f'{path}: unknown format, starting over', file=sys.stderr)
    except FileNotFoundError:
        pass
    except (OSError, ValueError) as e:
        print(f'{path}: unreadable ({e}), starting over', file=sys.stderr)
    return {'version': STATE_VERSION, 'days': {}, 'downloads': {}}


def zone(name):
    try:
        from zoneinfo import ZoneInfo
        return ZoneInfo(name)
    except Exception:                                  # no tz database: fall back to Israel standard time
        print(f'time zone {name} not available; using UTC+2', file=sys.stderr)
        return dt.timezone(dt.timedelta(hours=2))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('--logs', action='append')
    ap.add_argument('--state', default='/var/lib/witbox-stats')
    ap.add_argument('--out')
    ap.add_argument('--tz', default='Asia/Jerusalem')
    ap.add_argument('--no-network', action='store_true')
    ap.add_argument('--now')
    a = ap.parse_args(argv)
    tz = zone(a.tz)
    now = dt.datetime.fromisoformat(a.now).astimezone(tz) if a.now else dt.datetime.now(tz)
    today = now.date().isoformat()
    state_file = os.path.join(a.state, 'state.json')
    out_dir = a.out or os.path.join(a.state, 'www')

    state = load_state(state_file)
    first, fresh = read_logs(a.logs or ['/var/log/nginx/access.log*'], tz)
    fresh = {d: v for d, v in fresh.items() if d <= today}
    merge_days(state, first, fresh)
    errors = update_downloads(state, today, now.isoformat(timespec='seconds'), not a.no_network)
    for e in errors:
        print(e, file=sys.stderr)

    write_atomic(state_file, json.dumps(state, ensure_ascii=False, sort_keys=True, separators=(',', ':')), 0o640)
    write_atomic(os.path.join(out_dir, 'index.html'), render(state, today, now, errors))
    week = sum(state['days'].get((now.date() - dt.timedelta(days=i)).isoformat(), {}).get('views', 0) for i in range(7))
    print(f'page views in the last 7 days: {week}; downloads from GitHub: '
          f'{num(state["downloads"].get(today, {}).get("total"))}; page: {os.path.join(out_dir, "index.html")}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
