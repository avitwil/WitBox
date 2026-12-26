#!/usr/bin/env python3
"""WitBox bug-report relay.

Receives a bug report that a WitBox owner approved (POST /api/report, JSON) and opens an issue for it in the public
GitHub repository. Python 3 standard library only; listens on 127.0.0.1 only, behind nginx.

Configuration (environment):
  RELAY_PORT            port on 127.0.0.1 (default 8790)
  RELAY_REPO            owner/repo (default avitwil/WitBox)
  RELAY_GITHUB_API      API base (default https://api.github.com; plain http only for 127.0.0.1/localhost, for tests)
  RELAY_TOKEN_FILE      token file (default $CREDENTIALS_DIRECTORY/token, else /etc/witbox-relay/token)
  RELAY_STATE_DIR       state folder (default $STATE_DIRECTORY, else /var/lib/witbox-relay)
  RELAY_READ_TIMEOUT    seconds to receive the whole body (default 10)
  RELAY_GITHUB_TIMEOUT  seconds for each GitHub call (default 15)

The token is read from its file on every request: an empty or missing file means "reports are switched off" (503).
It is never printed, logged or returned.
"""
import hashlib
import http.server
import ipaddress
import json
import math
import os
import re
import secrets
import signal
import socket
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

# ---------------------------------------------------------------- configuration

def _env(name, default):
    v = os.environ.get(name, '').strip()
    return v if v else default

PORT = int(_env('RELAY_PORT', '8790'))
REPO = _env('RELAY_REPO', 'avitwil/WitBox')
API = _env('RELAY_GITHUB_API', 'https://api.github.com').rstrip('/')
_cred = os.environ.get('CREDENTIALS_DIRECTORY', '')
TOKEN_FILE = _env('RELAY_TOKEN_FILE', os.path.join(_cred, 'token') if _cred else '/etc/witbox-relay/token')
STATE_DIR = _env('RELAY_STATE_DIR', (os.environ.get('STATE_DIRECTORY', '').split(':')[0]) or '/var/lib/witbox-relay')
READ_TIMEOUT = float(_env('RELAY_READ_TIMEOUT', '10'))
GITHUB_TIMEOUT = float(_env('RELAY_GITHUB_TIMEOUT', '15'))

if not re.fullmatch(r'[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}', REPO):
    sys.exit('RELAY_REPO must be owner/repo')
if not (API.startswith('https://') or re.match(r'http://(127\.0\.0\.1|localhost)(:\d+)?$', API)):
    sys.exit('RELAY_GITHUB_API must be https (plain http only for 127.0.0.1)')

MAX_BODY = 64 * 1024
MAX_TITLE = 120
MAX_TEXT = 40000            # report body, characters
MAX_TURNS = 40
MAX_TURN_TEXT = 8000
MAX_ENV = 64
PER_HOUR, PER_DAY, GLOBAL_DAY = 5, 15, 200
# One person holds many addresses (a home line is a whole IPv6 /64, often a /56 or /48; a provider hands out IPv4
# addresses from one block), so a "client" is the network, not the single address: /64 and /24 for the hourly and daily
# limits, and the wider /48 and /16 may file WIDE_DAY a day, a fifth of what the relay takes from everyone.
WIDE_DAY = 40
DEDUPE_DAYS = 7
MAX_LINE = 1000             # characters per published line
MAX_BODY_LINES = 400
MAX_TURN_LINES = 60
MAX_CONCURRENT = 16
LABEL = 'user-report'

OFF = 'reports are not being accepted right now'
FAILED = 'the report could not be filed right now'

# ---------------------------------------------------------------- logging (one line per request; never a body, never an address)

_log_lock = threading.Lock()

def log(**fields):
    ts = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    line = ts + ' ' + ' '.join(f'{k}={v}' for k, v in fields.items())
    with _log_lock:
        sys.stdout.write(line + '\n')
        sys.stdout.flush()

def read_token():
    try:
        with open(TOKEN_FILE, 'rb') as f:
            raw = f.read(4096)
    except OSError:
        return None
    t = raw.decode('ascii', 'ignore').strip()
    return t if re.fullmatch(r'[A-Za-z0-9_.-]{20,255}', t) else None

# ---------------------------------------------------------------- state: limits and dedupe, persisted in a small file

def networks(addr):
    """The two networks an address is counted under: (near, wide) = (/64, /48) for IPv6 and (/24, /16) for IPv4.
    An IPv4 address written inside IPv6 (::ffff:a.b.c.d) counts as that IPv4 address; anything unreadable counts as itself."""
    try:
        ip = ipaddress.ip_address(addr.split('%')[0])
        if ip.version == 6 and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        near, wide = (24, 16) if ip.version == 4 else (64, 48)
        return ('net:' + str(ipaddress.ip_network((ip, near), strict=False)), 'wide:' + str(ipaddress.ip_network((ip, wide), strict=False)))
    except ValueError:
        return ('net:' + addr, 'wide:' + addr)


def _day(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime('%Y-%m-%d')

class Store:
    """Per-client and global counters (rolling 1 h / 24 h windows) and the dedupe table.

    A client is known only by sha256(daily salt + address); the salt is random, made per UTC day, and dropped after
    two days, so stored hashes cannot be tied back to an address once the salt is gone."""

    def __init__(self, folder):
        self.lock = threading.Lock()
        self.path = os.path.join(folder, 'state.json')
        os.makedirs(folder, mode=0o700, exist_ok=True)
        self.salts, self.clients, self.glob, self.dedupe = {}, {}, [], {}
        self.inflight = {}
        try:
            with open(self.path, encoding='utf-8') as f:
                s = json.load(f)
            self.salts = {k: v for k, v in s.get('salts', {}).items() if isinstance(v, str)}
            self.clients = {k: [float(t) for t in v] for k, v in s.get('clients', {}).items()}
            self.glob = [float(t) for t in s.get('global', [])]
            self.dedupe = {k: v for k, v in s.get('dedupe', {}).items() if isinstance(v, list) and len(v) == 3}
        except FileNotFoundError:
            pass
        except Exception as e:  # a damaged file: keep it aside, start empty
            log(event='state-unreadable', error=type(e).__name__)
            try:
                os.replace(self.path, self.path + '.bad')
            except OSError:
                pass

    def _save(self):
        tmp = self.path + '.tmp'
        data = json.dumps({'salts': self.salts, 'clients': self.clients, 'global': self.glob, 'dedupe': self.dedupe})
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.path)

    def _prune(self, now):
        keep = {_day(now), _day(now - 86400)}
        self.salts = {d: s for d, s in self.salts.items() if d in keep}
        for k in list(self.clients):
            v = [t for t in self.clients[k] if t > now - 86400]
            if v:
                self.clients[k] = v
            else:
                del self.clients[k]
        self.glob = [t for t in self.glob if t > now - 86400]
        old = now - DEDUPE_DAYS * 86400
        self.dedupe = {k: v for k, v in self.dedupe.items() if v[0] > old}
        if len(self.dedupe) > 5000:
            self.dedupe = dict(sorted(self.dedupe.items(), key=lambda kv: kv[1][0])[-5000:])

    def _hashes(self, key, now):
        today = _day(now)
        if today not in self.salts:
            self.salts[today] = secrets.token_hex(16)
        out = [hashlib.sha256((self.salts[today] + key).encode()).hexdigest()[:32]]
        y = self.salts.get(_day(now - 86400))
        if y:
            out.append(hashlib.sha256((y + key).encode()).hexdigest()[:32])
        return out

    def reserve(self, addr, now):
        """Counts one report for this client; returns (ticket, None) or (None, (message, retry_after))."""
        with self.lock:
            self._prune(now)
            near, wide = networks(addr)
            hs, ws = self._hashes(near, now), self._hashes(wide, now)
            times = sorted(t for h in hs for t in self.clients.get(h, []))
            hour = [t for t in times if t > now - 3600]
            if len(hour) >= PER_HOUR:
                return None, ('too many reports from this address; try again later', hour[-PER_HOUR] + 3600 - now)
            if len(times) >= PER_DAY:
                return None, ('too many reports from this address today; try again later', times[-PER_DAY] + 86400 - now)
            around = sorted(t for h in ws for t in self.clients.get(h, []))
            if len(around) >= WIDE_DAY:
                return None, ('too many reports from this network today; try again later', around[-WIDE_DAY] + 86400 - now)
            if len(self.glob) >= GLOBAL_DAY:
                return None, ('too many reports today; try again later', sorted(self.glob)[-GLOBAL_DAY] + 86400 - now)
            self.clients.setdefault(hs[0], []).append(now)
            self.clients.setdefault(ws[0], []).append(now)
            self.glob.append(now)
            self._save()
            return ((hs[0], ws[0]), now), None

    def refund(self, ticket):
        keys, t = ticket
        with self.lock:
            for h in keys:
                if t in self.clients.get(h, []):
                    self.clients[h].remove(t)
            if t in self.glob:
                self.glob.remove(t)
            self._save()

    def known(self, key, now):
        with self.lock:
            v = self.dedupe.get(key)
            return (v[1], v[2]) if v and v[0] > now - DEDUPE_DAYS * 86400 else None

    def remember(self, key, url, number, now):
        with self.lock:
            self.dedupe[key] = [now, url, number]
            self._save()

    def claim(self, key):
        """Only one request files a given report at a time; others wait for it. Returns an Event to wait on, or None."""
        with self.lock:
            ev = self.inflight.get(key)
            if ev:
                return ev
            self.inflight[key] = threading.Event()
            return None

    def release(self, key):
        with self.lock:
            ev = self.inflight.pop(key, None)
        if ev:
            ev.set()

# ---------------------------------------------------------------- validation

TOP = {'v', 'kind', 'title', 'body', 'conversation', 'env', 'count', 'createdAt'}
REQUIRED = TOP - {'conversation'}
ENV_KEYS = ('version', 'os', 'arch', 'node', 'install', 'backend')
VERSION_RE = re.compile(r'[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}')
DATE_RE = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,9})?)?(Z|[+-][0-9]{2}:[0-9]{2})')
_CTL = re.compile('[\x00-\x08\x0b-\x1f\x7f-\x9f​-‏‪-‮⁠-⁤⁦-⁩﻿\ud800-\udfff]')

def strip_ctl(s):
    """Control characters out (\\n and \\t stay); zero-width and direction overrides out too, so nothing can hide
    inside a word from the cleaning below."""
    return _CTL.sub('', s.replace('\r\n', '\n').replace('\r', '\n'))

class Invalid(ValueError):
    pass

def _field_name(k):
    return re.sub(r'[^A-Za-z0-9_]', '?', str(k))[:40]

def _no_dupes(pairs):
    d = {}
    for k, v in pairs:
        if k in d:
            raise Invalid('a field appears twice: ' + _field_name(k))
        d[k] = v
    return d

def _bad_const(_):
    raise Invalid('the report is not valid JSON')

def parse(raw):
    try:
        text = raw.decode('utf-8')
    except UnicodeDecodeError:
        raise Invalid('the report is not valid UTF-8')
    try:
        return json.loads(text, object_pairs_hook=_no_dupes, parse_constant=_bad_const)
    except Invalid:
        raise
    except (ValueError, RecursionError):
        raise Invalid('the report is not valid JSON')

def _str(v, what, maximum, allow_empty=True):
    if not isinstance(v, str):
        raise Invalid(what + ' must be text')
    if len(v) > maximum:
        raise Invalid(f'{what} is too long (at most {maximum} characters)')
    v = strip_ctl(v)
    if not allow_empty and not v.strip():
        raise Invalid(what + ' is empty')
    return v

def validate(o):
    if not isinstance(o, dict):
        raise Invalid('the report must be a JSON object')
    extra = sorted(set(o) - TOP)
    if extra:
        raise Invalid('unknown field: ' + _field_name(extra[0]))
    missing = sorted(REQUIRED - set(o))
    if missing:
        raise Invalid('missing field: ' + missing[0])
    if type(o['v']) is not int or o['v'] != 1:
        raise Invalid('unsupported report format version')
    if o['kind'] not in ('incident', 'described'):
        raise Invalid('kind must be "incident" or "described"')
    title = ' '.join(_str(o['title'], 'title', MAX_TITLE, allow_empty=False).split())
    body = _str(o['body'], 'body', MAX_TEXT)
    conv = o.get('conversation', [])
    if not isinstance(conv, list):
        raise Invalid('conversation must be a list')
    if len(conv) > MAX_TURNS:
        raise Invalid(f'conversation is too long (at most {MAX_TURNS} entries)')
    turns = []
    for t in conv:
        if not isinstance(t, dict) or set(t) != {'role', 'text'}:
            raise Invalid('each conversation entry must have exactly "role" and "text"')
        if t['role'] not in ('user', 'bot'):
            raise Invalid('conversation role must be "user" or "bot"')
        turns.append((t['role'], _str(t['text'], 'conversation text', MAX_TURN_TEXT)))
    env = o['env']
    if not isinstance(env, dict):
        raise Invalid('env must be an object')
    if set(env) - set(ENV_KEYS):
        raise Invalid('unknown env field: ' + _field_name(sorted(set(env) - set(ENV_KEYS))[0]))
    if set(ENV_KEYS) - set(env):
        raise Invalid('missing env field: ' + sorted(set(ENV_KEYS) - set(env))[0])
    envc = {k: ' '.join(_str(env[k], 'env.' + k, MAX_ENV).split()) for k in ENV_KEYS}
    if not VERSION_RE.fullmatch(envc['version']):
        raise Invalid('env.version must look like 1.2.3')
    count = o['count']
    if type(count) is not int or not 1 <= count <= 1_000_000:
        raise Invalid('count must be a whole number from 1')
    created = o['createdAt']
    if not isinstance(created, str) or len(created) > 40 or not DATE_RE.fullmatch(created):
        raise Invalid('createdAt must be an ISO date-time')
    try:
        datetime.fromisoformat(created[:19] if len(created) >= 19 else created[:16])
    except ValueError:
        raise Invalid('createdAt must be an ISO date-time')
    return {'kind': o['kind'], 'title': title, 'body': body, 'turns': turns, 'env': envc, 'count': count,
            'created': created}

# ---------------------------------------------------------------- cleaning (the backstop: the issue is public)

def PH(name):
    return '\x00' + name + '\x00'

_PH_RE = re.compile('\x00([a-z-]+)\x00')

def _entropy(s):
    n = len(s)
    return -sum(c / n * math.log2(c / n) for c in (s.count(ch) for ch in set(s)))

def _b64(m):
    s = m.group(0)
    if not (re.search('[0-9]', s) and re.search('[A-Z]', s) and re.search('[a-z]', s)):
        return s
    if '/' in s and _entropy(s) < 4.2:     # a path, not a secret
        return s
    return PH('secret')

def _phone(m):
    s = m.group(0)
    digits = re.sub('[^0-9]', '', s)
    if not 9 <= len(digits) <= 15 or re.search(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', s):   # dates are not phones
        return s
    if s.startswith('+') or re.search(r'[ ()-]', s.strip()) or (s.startswith('0') and len(digits) <= 11):
        return PH('phone')
    return s

def _ipv6(m):
    s = m.group(0)
    if len(s) < 6:
        return s
    try:
        ipaddress.IPv6Address(s.split('%')[0])
    except ValueError:
        return s
    return PH('ip')

_OCTET = r'(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
SCRUB = [
    (re.compile(r'(?i)\b([a-z][a-z0-9+.-]{1,15}://)[^\s/@:]+:[^\s/@]+@'), lambda m: m.group(1) + PH('credentials') + '@'),
    (re.compile(r'(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{6,}'), 'Bearer ' + PH('token')),
    (re.compile(r'\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}'), PH('jwt')),
    (re.compile(r'\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})'), PH('github-token')),
    (re.compile(r'\bsk-ant-[A-Za-z0-9_-]{10,}'), PH('api-key')),
    (re.compile(r'\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{16,}'), PH('api-key')),
    (re.compile(r'\bxai-[A-Za-z0-9_-]{16,}'), PH('api-key')),
    (re.compile(r'\bAIza[0-9A-Za-z_-]{30,}'), PH('api-key')),
    (re.compile(r'\bya29\.[0-9A-Za-z_-]{10,}'), PH('api-key')),
    (re.compile(r'\bxox[abposr]-[A-Za-z0-9-]{10,}'), PH('api-key')),
    (re.compile(r'\b(?:AKIA|ASIA)[0-9A-Z]{16}\b'), PH('api-key')),
    (re.compile(r'(?i)\b(api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|passwd)(\s*[:=]\s*)(["\']?)[^\s"\']{4,}\3'),
     lambda m: m.group(1) + m.group(2) + PH('secret')),
    (re.compile(r'[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}'), PH('email')),
    (re.compile(r'(?i)\b(?:[a-z0-9-]+\.)+ts\.net\b'), PH('tailnet-host')),
    (re.compile(r'(?<![0-9A-Fa-f:-])[0-9A-Fa-f]{2}([:-])[0-9A-Fa-f]{2}(?:\1[0-9A-Fa-f]{2}){4}(?![0-9A-Fa-f:-])'), PH('mac')),
    (re.compile(r'(?<![\w.])(?:' + _OCTET + r'\.){3}' + _OCTET + r'(?!\w|\.[0-9])'), PH('ip')),
    (re.compile(r'(?<![\w:.])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?:%[\w.-]+)?(?![\w:])'), _ipv6),
    (re.compile(r'(?:(?<![\w.-])|(?<=/var))/(?:home|Users)/[^/\s\\:*?"<>|\x00]+'), '~'),
    (re.compile(r'(?i)(?<!\w)[a-z]:(?:\\{1,2}|/)Users(?:\\{1,2}|/)[^\\/\s:*?"<>|\x00]+'), '~'),
    (re.compile(r'(?<![A-Za-z0-9])[0-9a-fA-F]{32,}(?![A-Za-z0-9])'), PH('hex')),
    (re.compile(r'(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/_-]{32,}={0,2}(?![A-Za-z0-9+/=_-])'), _b64),
    (re.compile(r'(?<![\w+.:])\+?[0-9][0-9 ()-]{6,}[0-9](?!\w|[.:][0-9])'), _phone),
]

def scrub(s):
    for rx, rep in SCRUB:
        s = rx.sub(rep, s)
    return s

_URL_RE = re.compile(r'(?i)\b(?:[a-z][a-z0-9+.-]{1,15}://|www\.)[^\s<>`\'"]*')

def _ph_plain(s):
    return _PH_RE.sub(lambda m: '&lt;' + m.group(1) + '&gt;', s).replace('\x00', '')

def _ph_code(s):
    return _PH_RE.sub(lambda m: '<' + m.group(1) + '>', s).replace('\x00', '')

def _neutral(s):
    """Plain markdown text, made inert: no HTML, no entity or backslash tricks, no mentions, no issue references,
    no images or links."""
    s = s.replace('\\', '\\\\').replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
    s = s.replace('@', '@​')
    s = re.sub(r'#(?=[^\s#])', '#​', s)
    s = re.sub(r'(?i)\bGH-(?=[0-9])', lambda m: m.group(0)[:2] + '​-', s)
    s = s.replace('![', '!​[').replace('](', ']​(').replace(']:', ']​:').replace('][', ']​[')
    return _ph_plain(s)

def inline(s, tick):
    """One line of user text as inert markdown; URLs become code spans (`tick` backticks, longer than any run of
    backticks in the user's text, so a user's backtick can never pair with ours)."""
    out, pos = [], 0
    for m in _URL_RE.finditer(s):
        url = m.group(0)
        while url and (url[-1] in '.,;:!?)]}*_~'):
            url = url[:-1]
        if len(url) < 5 or url.lower() in ('www.',) or url.endswith('://'):
            continue
        out.append(_neutral(s[pos:m.start()]))
        out.append(tick + _ph_code(url) + tick)
        pos = m.start() + len(url)
    out.append(_neutral(s[pos:]))
    return ''.join(out)

def _cap_line(line):
    if len(line) > MAX_LINE:
        line = line[:MAX_LINE]
        if line.count('\x00') % 2:
            line = line[:line.rindex('\x00')]
        line += ' …'
    return line

def _max_run(s, ch='`'):
    return max((len(m) for m in re.findall(re.escape(ch) + '+', s)), default=0)

_FENCE_RE = re.compile(r' {0,3}(`{3,}|~{3,})(.*)')
_INFO_OK = re.compile(r'[A-Za-z0-9_+-]{1,20}')
_INFO_BAD = {'mermaid', 'geojson', 'topojson', 'stl', 'math', 'html', 'svg'}

def body_lines(text, tick):
    """The report body as a list of (markdown line, closing fence if a code block is open after it).

    Code blocks are recognised generously (any line of 0-3 spaces then ``` or ~~~) and always re-written with our
    own fence, longer than any backtick run inside, so GitHub's idea of where code starts and ends is ours."""
    lines = [_cap_line(l) for l in text.split('\n')]
    out, i = [], 0
    while i < len(lines):
        m = _FENCE_RE.fullmatch(lines[i])
        if not m:
            out.append((inline(lines[i], tick), None))
            i += 1
            continue
        ch, n = m.group(1)[0], len(m.group(1))
        j = i + 1
        while j < len(lines) and not re.fullmatch(r' {0,3}' + re.escape(ch) + '{' + str(n) + r',}\s*', lines[j]):
            j += 1
        content = [_ph_code(l) for l in lines[i + 1:j]]
        fence = '`' * max(3, _max_run('\n'.join(content)) + 1)
        info = m.group(2).strip()
        info = info if _INFO_OK.fullmatch(info) and info.lower() not in _INFO_BAD else ''
        out.append((fence + info, fence))
        out.extend((c, fence) for c in content)
        out.append((fence, None))
        i = j + 1
    return out

def take(rendered, max_lines, max_chars):
    """Keeps whole lines within the limits; closes an open code block and says so if it had to cut."""
    out, size = [], 0
    for k, (line, open_fence) in enumerate(rendered):
        if k >= max_lines or size + len(line) + 1 > max_chars:
            prev = rendered[k - 1][1] if k else None
            if prev:
                out.append(prev)
            out.append('_(cut: the report was longer)_')
            break
        out.append(line)
        size += len(line) + 1
    return out

def clean_title(s):
    s = scrub(s)
    s = s.replace('@', '@​')
    s = re.sub(r'#(?=[^\s#])', '#​', s)
    s = _ph_code(s).strip()
    return (s or '(no title)')[:160]

def build_issue(r):
    """Returns (title, markdown body). Every piece of user text is scrubbed, then made inert."""
    title = clean_title(r['title'])
    body = scrub(r['body'])
    turns = [(role, scrub(t)) for role, t in r['turns']]
    env = {k: scrub(v) for k, v in r['env'].items()}
    everything = '\n'.join([l for l in body.split('\n') if not _FENCE_RE.fullmatch(l)]
                           + [t for _, t in turns] + list(env.values()))
    tick = '`' * (_max_run(everything) + 1)   # fence lines are re-written by us, so they do not count

    def cell(v):
        return inline(_cap_line(v), tick).replace('|', '\\|') if v else '-'

    rows = [('Kind', r['kind']), ('WitBox version', r['env']['version']), ('OS', env['os']), ('Arch', env['arch']),
            ('Node', env['node']), ('Install', env['install']), ('Backend', env['backend'])]
    md = ['**Bug report from a WitBox installation**', '', '| | |', '|---|---|']
    md += [f'| {k} | {v if k in ("Kind", "WitBox version") else cell(v)} |' for k, v in rows]
    md += [f'| Count | {r["count"]} |', f'| Created | {cell(r["created"])} |', '', '### Report', '']
    if body.strip():
        md += take(body_lines(body, tick), MAX_BODY_LINES, 42000)
    else:
        md.append('_(no description)_')
    if turns:
        md += ['', '### Conversation', '']
        conv, size = [], 0
        for role, text in turns:
            lines = [_cap_line(l) for l in text.split('\n')]
            cut = len(lines) > MAX_TURN_LINES
            block = ['> **' + ('User' if role == 'user' else 'Bot') + ':**']
            block += [('> ' + inline(l, tick)) if l.strip() else '>' for l in lines[:MAX_TURN_LINES]]
            if cut:
                block.append('> _(cut)_')
            block.append('')
            n = sum(len(b) + 1 for b in block)
            if size + n > 18000:
                conv.append('_(the rest of the conversation was cut)_')
                conv.append('')
                break
            conv += block
            size += n
        md += conv
    else:
        md.append('')
    md += ['---', "_Sent with the owner's approval through WitBox's in-app bug report._"]
    return title, '\n'.join(md)

# ---------------------------------------------------------------- GitHub

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None   # never follow: a redirect could carry the token elsewhere

_OPENER = urllib.request.build_opener(_NoRedirect, urllib.request.ProxyHandler({}))

def github(path, payload, token):
    req = urllib.request.Request(API + path, data=json.dumps(payload).encode(), method='POST', headers={
        'Authorization': 'Bearer ' + token, 'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'witbox-report-relay',
        'Content-Type': 'application/json'})
    try:
        with _OPENER.open(req, timeout=GITHUB_TIMEOUT) as r:
            return r.status, r.headers, r.read(1_000_000)
    except urllib.error.HTTPError as e:
        try:
            body = e.read(65536)
        except Exception:
            body = b''
        return e.code, e.headers, body

def _gh_message(body, token):
    try:
        msg = str(json.loads(body).get('message', ''))
    except Exception:
        msg = ''
    msg = re.sub(r'[^\x20-\x7e]', '', msg).replace(token, '<token>')[:160]
    return msg.replace(' ', '_') or '-'

# ---------------------------------------------------------------- HTTP

_sem = threading.BoundedSemaphore(MAX_CONCURRENT)
STORE = None

class Handler(http.server.BaseHTTPRequestHandler):
    server_version = 'witbox-relay'
    sys_version = ''
    protocol_version = 'HTTP/1.1'
    timeout = 15                       # per socket read while the request line and headers arrive

    def log_message(self, *a):         # the default would print the client address
        pass

    def log_request(self, *a):
        pass

    def send_error(self, code, message=None, explain=None):   # malformed requests found by the base class
        self.reply(code, {'error': 'bad request' if code < 500 else 'not supported'}, 'malformed')

    def reply(self, status, obj, outcome, extra_headers=(), info=None):
        data = json.dumps(obj).encode()
        try:
            self.connection.settimeout(10)
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Connection', 'close')
            for k, v in extra_headers:
                self.send_header(k, v)
            self.end_headers()
            if getattr(self, 'command', None) != 'HEAD':
                self.wfile.write(data)
        except OSError:
            pass
        self.close_connection = True
        info = info or {}
        log(status=status, outcome=outcome, kind=info.get('kind', '-'), version=info.get('version', '-'),
            bytes=info.get('bytes', 0), title=info.get('title', 0), body=info.get('body', 0),
            turns=info.get('turns', 0), ms=int((time.monotonic() - getattr(self, 't0', time.monotonic())) * 1000))

    def _not_post(self):
        self.t0 = time.monotonic()
        if self.path.split('?', 1)[0] != '/api/report':
            return self.reply(404, {'error': 'not found'}, 'not-found')
        self.reply(405, {'error': 'only POST is accepted here'}, 'method', [('Allow', 'POST')])

    do_GET = do_HEAD = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = do_TRACE = do_CONNECT = _not_post

    def do_POST(self):
        self.t0 = time.monotonic()
        if self.path.split('?', 1)[0] != '/api/report':
            return self.reply(404, {'error': 'not found'}, 'not-found')
        # nginx sets X-Forwarded-Proto; a report that came in clear is refused (when the header is there at all)
        proto = self.headers.get_all('X-Forwarded-Proto')
        if proto is not None and (len(proto) != 1 or proto[0].strip().lower() != 'https'):
            return self.reply(403, {'error': 'reports must be sent over HTTPS'}, 'not-https')
        if not _sem.acquire(blocking=False):
            return self.reply(503, {'error': 'busy; try again later'}, 'busy', [('Retry-After', '10')])
        info = {}
        try:
            self.handle_report(info)
        except Exception as e:
            self.reply(500, {'error': 'something went wrong'}, 'error-' + type(e).__name__, info=info)
        finally:
            _sem.release()

    def read_body(self, n):
        deadline = time.monotonic() + READ_TIMEOUT
        buf = bytearray()
        try:
            while len(buf) < n:
                left = deadline - time.monotonic()
                if left <= 0:
                    return 'slow'
                self.connection.settimeout(left)
                chunk = self.rfile.read1(min(65536, n - len(buf)))
                if not chunk:
                    return 'short'
                buf += chunk
        except (socket.timeout, TimeoutError):
            return 'slow'
        except OSError:
            return 'short'
        # more than declared? (a client that sends the length of a small body and then keeps going)
        try:
            self.connection.settimeout(0.1)
            if self.rfile.peek(1):
                return 'long'
        except (socket.timeout, TimeoutError, OSError):
            pass
        return bytes(buf)

    def handle_report(self, info):
        token = read_token()
        if not token:
            return self.reply(503, {'error': OFF}, 'off')
        ctype = self.headers.get('Content-Type', '')
        parts = [p.strip().lower() for p in ctype.split(';')]
        if parts[0] != 'application/json' or any(p and p not in ('charset=utf-8', 'charset="utf-8"') for p in parts[1:]):
            return self.reply(415, {'error': 'the report must be sent as application/json'}, 'content-type')
        if self.headers.get('Transfer-Encoding'):
            return self.reply(411, {'error': 'the length of the report must be given'}, 'chunked')
        lengths = self.headers.get_all('Content-Length') or []
        if len(lengths) != 1:
            return self.reply(411, {'error': 'the length of the report must be given'}, 'no-length')
        if not re.fullmatch(r'[0-9]{1,9}', lengths[0].strip()):
            return self.reply(400, {'error': 'the length of the report is not valid'}, 'bad-length')
        n = int(lengths[0])
        info['bytes'] = n
        if n > MAX_BODY:
            return self.reply(413, {'error': 'the report is too large'}, 'too-large', info=info)
        if n == 0:
            return self.reply(400, {'error': 'the report is empty'}, 'empty', info=info)
        raw = self.read_body(n)
        if raw == 'slow':
            return self.reply(408, {'error': 'the report arrived too slowly'}, 'slow', info=info)
        if raw == 'short':
            return self.reply(400, {'error': 'the report was cut short'}, 'short', info=info)
        if raw == 'long':
            return self.reply(413, {'error': 'the report is larger than its stated length'}, 'too-long', info=info)
        try:
            r = validate(parse(raw))
        except Invalid as e:
            return self.reply(400, {'error': str(e)}, 'invalid', info=info)
        info.update(kind=r['kind'], version=r['env']['version'], title=len(r['title']), body=len(r['body']),
                    turns=len(r['turns']))
        now = time.time()
        key = hashlib.sha256((r['title'] + '\x00' + r['body']).encode('utf-8')).hexdigest()
        hit = STORE.known(key, now)
        if hit:
            return self.reply(200, {'ok': True, 'url': hit[0], 'number': hit[1]}, 'duplicate', info=info)
        addr = (self.headers.get('X-Real-IP') or self.client_address[0]).strip()[:64]
        ticket, refused = STORE.reserve(addr, now)
        if refused:
            msg, retry = refused
            return self.reply(429, {'error': msg}, 'limited', [('Retry-After', str(max(1, int(retry) + 1)))], info)
        filed = False
        try:
            waiting = STORE.claim(key)
            while waiting:                      # the same report is being filed by another request right now
                waiting.wait(GITHUB_TIMEOUT * 2 + 5)
                hit = STORE.known(key, time.time())
                if hit:
                    return self.reply(200, {'ok': True, 'url': hit[0], 'number': hit[1]}, 'duplicate', info=info)
                waiting = STORE.claim(key)
            try:
                filed = self.file_issue(r, key, token, info)
            finally:
                STORE.release(key)
        finally:
            if not filed:
                STORE.refund(ticket)

    def file_issue(self, r, key, token, info):
        title, body = build_issue(r)
        try:
            status, headers, resp = github(f'/repos/{REPO}/issues', {'title': '[report] ' + title, 'body': body}, token)
        except Exception as e:
            log(event='github-unreachable', error=type(e).__name__)
            self.reply(502, {'error': FAILED}, 'github-unreachable', info=info)
            return False
        if status == 201:
            try:
                issue = json.loads(resp)
                url, number = str(issue['html_url']), int(issue['number'])
            except Exception:
                self.reply(502, {'error': FAILED}, 'github-bad-answer', info=info)
                return False
            STORE.remember(key, url, number, time.time())
            try:
                ls, _, lr = github(f'/repos/{REPO}/issues/{number}/labels',
                                   {'labels': [LABEL, 'v' + r['env']['version']]}, token)
                if ls != 200:
                    log(event='labels-not-added', github_status=ls, message=_gh_message(lr, token))
            except Exception as e:
                log(event='labels-not-added', error=type(e).__name__)
            self.reply(200, {'ok': True, 'url': url, 'number': number}, 'filed', info=info)
            return True
        log(event='github-error', github_status=status, message=_gh_message(resp, token))
        retry = headers.get('Retry-After', '') if headers else ''
        limited = status in (403, 429) and (retry or (headers and headers.get('X-RateLimit-Remaining') == '0')
                                            or 'rate limit' in _gh_message(resp, token).lower())
        if limited:
            secs = int(retry) if retry.isdigit() else 60
            self.reply(503, {'error': 'too many reports are being filed right now; try again later'}, 'github-limited',
                       [('Retry-After', str(min(max(secs, 1), 3600)))], info)
        else:
            self.reply(502, {'error': FAILED}, 'github-error', info=info)
        return False

class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 32

def main():
    global STORE
    STORE = Store(STATE_DIR)
    srv = Server(('127.0.0.1', PORT), Handler)

    def stop(*_):
        threading.Thread(target=srv.shutdown, daemon=True).start()
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    log(event='start', listen=f'127.0.0.1:{PORT}', repo=REPO, token='present' if read_token() else 'absent')
    srv.serve_forever()
    log(event='stop')

if __name__ == '__main__':
    main()
