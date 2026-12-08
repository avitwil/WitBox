#!/usr/bin/env python3
"""Adds the report relay to the live nginx site file, which Certbot manages. Run by install.sh; idempotent.

usage: nginx_site_edit.py <site file> [--hsts-elsewhere]

For each server block whose server_name includes witbox.avitwil.io:
  - HTTPS block (a listen with 443 or ssl): includes the relay snippet; adds Strict-Transport-Security unless the file
    (or, with --hsts-elsewhere, another nginx file) already sends it. TLS lines are left exactly as Certbot wrote them.
  - port-80 block: answers /api/report itself with 403 JSON: never proxied, never redirected (a redirected POST could
    make a client send the report again in clear). The `if ... break` comes first so Certbot's server-level
    `if ($host = ...) { return 301 ...; }` and `return 404;` are skipped for that one path; everything else still
    redirects. Any relay include found in a port-80 block is removed.
Writes the file only if something changed; prints what it did. Exit 2 if there is no HTTPS block.
"""
import re
import sys

NAME = 'witbox.avitwil.io'
INCLUDE = 'include /etc/nginx/snippets/witbox-report-relay.conf;'
HSTS = 'add_header Strict-Transport-Security "max-age=31536000" always;'
PLAIN_GUARD = ('    # witbox report relay: a report sent in clear is refused here, never redirected or proxied\n'
               '    if ($uri = /api/report) { break; }\n'
               '    location = /api/report { access_log off; default_type application/json; '
               'return 403 \'{"error":"reports must be sent over HTTPS"}\'; }\n')


def server_blocks(text):
    """(start of 'server', index of '{', index of matching '}') for each top-level server block; skips comments and
    quoted strings while matching braces."""
    out = []
    for m in re.finditer(r'(?m)^[ \t]*server\s*\{', text):
        if any(s <= m.start() < e for s, _, e in out):
            continue
        i, depth, q = m.end() - 1, 0, None
        while i < len(text):
            c = text[i]
            if q:
                if c == '\\':
                    i += 1
                elif c == q:
                    q = None
            elif c == '#':
                i = text.find('\n', i)
                if i < 0:
                    break
            elif c in '"\'':
                q = c
            elif c == '{':
                depth += 1
            elif c == '}':
                depth -= 1
                if depth == 0:
                    out.append((m.start(), m.end() - 1, i))
                    break
            i += 1
    return out


def strip_comments(s):
    return re.sub(r'#[^\n]*', '', s)


def edit(text, hsts_elsewhere=False):
    notes = []
    blocks = server_blocks(text)
    mine = []
    for start, ob, cb in blocks:
        body = strip_comments(text[ob + 1:cb])
        names = ' '.join(re.findall(r'(?m)^\s*server_name\s+([^;]+);', body)).split()
        if NAME not in names:
            continue
        listens = re.findall(r'(?m)^\s*listen\s+([^;]+);', body)
        tls = any(re.search(r'(^|[\s:])443(\s|$)|\bssl\b', l) for l in listens)
        mine.append((ob, cb, tls))
    if not any(tls for _, _, tls in mine):
        return text, ['no HTTPS server block for ' + NAME + ' (run certbot first)'], False
    has_hsts = hsts_elsewhere or 'strict-transport-security' in strip_comments(text).lower()
    for ob, cb, tls in sorted(mine, reverse=True):        # from the end, so earlier offsets stay valid
        body = text[ob + 1:cb]
        if tls:
            add = ''
            if INCLUDE not in body:
                add += '    ' + INCLUDE + '   # witbox report relay (HTTPS only)\n'
                notes.append('HTTPS block: relay included')
            if not has_hsts:
                add += '    ' + HSTS + '\n'
                notes.append('HTTPS block: Strict-Transport-Security added')
                has_hsts = True
            if add:
                text = text[:ob + 1] + '\n' + add + text[ob + 1:].lstrip(' \t').removeprefix('\n')
        else:
            new = re.sub(r'(?m)^[ \t]*' + re.escape(INCLUDE) + r'[^\n]*\n', '', body)
            if new != body:
                notes.append('port-80 block: relay include removed')
            if 'location = /api/report' not in new:
                new = '\n' + PLAIN_GUARD + new.lstrip(' \t').removeprefix('\n')
                notes.append('port-80 block: /api/report answers 403, not redirected')
            text = text[:ob + 1] + new + text[cb:]
    return text, notes, True


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    path = sys.argv[1]
    with open(path, encoding='utf-8') as f:
        old = f.read()
    new, notes, ok = edit(old, '--hsts-elsewhere' in sys.argv[2:])
    for n in notes:
        print('  ' + n)
    if not ok:
        sys.exit(2)
    if new != old:
        with open(path, 'w', encoding='utf-8') as f:
            f.write(new)
    else:
        print('  site file already up to date')


if __name__ == '__main__':
    main()
