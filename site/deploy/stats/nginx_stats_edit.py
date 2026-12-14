#!/usr/bin/env python3
"""Adds (or with --remove takes out) the statistics page in the live nginx site file, which Certbot manages.
Run by install.sh; idempotent. Uses the block finder of ../report-relay/nginx_site_edit.py (copied beside this file).

usage: nginx_stats_edit.py <site file> [--remove]

The include goes only into the HTTPS server block of witbox.avitwil.io; any copy found in a port-80 block is taken
out. Certbot's lines are not touched. Writes the file only if something changed. Exit 2 if there is no HTTPS block.
"""
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, '..', 'report-relay')]   # on the VPS a copy sits beside this file
from nginx_site_edit import NAME, server_blocks, strip_comments  # noqa: E402

INCLUDE = 'include /etc/nginx/snippets/witbox-stats.conf;'
LINE = re.compile(r'(?m)^[ \t]*' + re.escape(INCLUDE) + r'[^\n]*\n')


def edit(text, remove=False):
    notes, mine = [], []
    for start, ob, cb in server_blocks(text):
        body = strip_comments(text[ob + 1:cb])
        names = ' '.join(re.findall(r'(?m)^\s*server_name\s+([^;]+);', body)).split()
        if NAME not in names:
            continue
        listens = re.findall(r'(?m)^\s*listen\s+([^;]+);', body)
        mine.append((ob, cb, any(re.search(r'(^|[\s:])443(\s|$)|\bssl\b', l) for l in listens)))
    if not any(tls for _, _, tls in mine):
        return text, ['no HTTPS server block for ' + NAME], False
    for ob, cb, tls in sorted(mine, reverse=True):
        body = text[ob + 1:cb]
        if tls and not remove:
            if INCLUDE not in body:
                text = text[:ob + 1] + '\n    ' + INCLUDE + '   # witbox stats page (HTTPS only, password)\n' + \
                    text[ob + 1:].lstrip(' \t').removeprefix('\n')
                notes.append('HTTPS block: stats page included')
        else:
            new = LINE.sub('', body)
            if new != body:
                text = text[:ob + 1] + new + text[cb:]
                notes.append(('HTTPS' if tls else 'port-80') + ' block: stats include removed')
    return text, notes, True


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    path = sys.argv[1]
    with open(path, encoding='utf-8') as f:
        old = f.read()
    new, notes, ok = edit(old, '--remove' in sys.argv[2:])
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
