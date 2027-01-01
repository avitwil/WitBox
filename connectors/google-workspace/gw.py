#!/usr/bin/env python3
"""Google Workspace connector for WitBox: a thin, contract-shaped wrapper around Google's official command-line tool
gwscli (https://developers.google.com/workspace/guides/workspace-cli — generally available since 24 Nov 2026).

gwscli does the work and keeps its own OAuth tokens on this computer; nothing of them is in this code or leaves the
computer. This file only gives it the WitBox connector contract: fixed commands, JSON out, and the exit codes
0 ok · 3 sign-in needed · 4 the tool's interface changed · other = error.

NOT VERIFIED against a real account (none was available when this was written): Google's page documents the command
names (gmail search_threads, calendar list_events, drive search_files …) and the flags of the Drive examples only.
The flags used here for Gmail and Calendar follow the parameter names of Google's Workspace MCP tools, which the
commands mirror. `selftest` therefore checks every flag this file uses against `gwscli <service> <action> --help`
and answers "changed" (exit 4) with the exact list when one is missing — repair the FLAGS table below then.
"""
import json, os, re, shutil, subprocess, sys, time
import witbox

BIN = os.environ.get('GWSCLI') or shutil.which('gwscli') or os.path.expanduser('~/.local/bin/gwscli')
# what each of our commands calls, and the flags it relies on (checked by selftest)
FLAGS = {
    ('gmail', 'search_threads'): ['query', 'pageSize'],
    ('gmail', 'get_thread'): ['threadId', 'messageFormat'],
    ('gmail', 'list_labels'): [],
    ('gmail', 'send_message'): ['to', 'cc', 'subject', 'body'],
    ('gmail', 'label_thread'): ['threadId', 'labelIds'],
    ('gmail', 'unlabel_thread'): ['threadId', 'labelIds'],
    ('calendar', 'list_events'): ['startTime', 'endTime', 'pageSize'],
    ('calendar', 'create_event'): ['summary', 'startTime', 'endTime', 'attendees', 'location'],
    ('calendar', 'update_event'): ['eventId', 'summary', 'startTime', 'endTime', 'location'],
    ('drive', 'search_files'): ['query', 'pageSize'],
    ('drive', 'read_file_content'): ['fileId'],
    ('drive', 'create_file'): ['filePath', 'title'],
}
AUTH_WORDS = re.compile(r'not (signed|logged) in|sign in|log ?in required|unauthenticated|invalid_grant|no (valid )?(credentials|token)|auth setup|reauth|401', re.I)
IFACE_WORDS = re.compile(r'unknown (flag|command|action)|unrecognized|no such (flag|command)|invalid (flag|option)|usage:', re.I)


def cli(args, stdin=None, timeout=120, check=True):
    if not os.path.exists(BIN):
        witbox.fail('gwscli is not installed on this computer. Install it: curl -fsSL https://dl.google.com/workspace-cli/install.sh | bash')
    try:
        p = subprocess.run([BIN] + args, input=stdin, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        witbox.fail('gwscli did not answer in %d seconds: %s' % (timeout, ' '.join(args[:2])))
    if check and p.returncode != 0:
        err = (p.stderr or p.stdout or '').strip()[-600:]
        if AUTH_WORDS.search(err):
            witbox.need_login(err or 'sign-in needed')
        if IFACE_WORDS.search(err):
            witbox.changed('gwscli refused "%s": %s' % (' '.join(args[:2]), err))
        witbox.fail('gwscli %s failed (exit %d): %s' % (' '.join(args[:2]), p.returncode, err))
    return p


def call(service, action, write=False, **flags):
    """One gwscli action -> its JSON. A write is confirmed here: the owner already approved it on the WitBox card."""
    args = [service, action] + ['--%s=%s' % (k, ','.join(v) if isinstance(v, (list, tuple)) else v) for k, v in flags.items() if v not in (None, '', [])]
    out = cli(args, stdin='y\n' if write else None).stdout.strip()
    if not out:
        return {}
    try:
        return json.loads(out)
    except ValueError:
        witbox.changed('gwscli %s %s did not print JSON' % (service, action))


def opts(args, *names):
    """--name value pairs out of the argument list -> (dict, the remaining words)."""
    o, rest, i = {}, [], 0
    while i < len(args):
        a = args[i]
        if a.startswith('--') and a[2:].split('=')[0] in names:
            if '=' in a:
                k, v = a[2:].split('=', 1)
            else:
                k, v = a[2:], args[i + 1] if i + 1 < len(args) else ''
                i += 1
            o[k] = v
        else:
            rest.append(a)
        i += 1
    return o, rest


def brief(t):
    """A thread as a few useful fields (the shape gwscli prints is passed through when it is not the expected one)."""
    ms = t.get('messages') or [{}]
    m = ms[-1]
    return {'threadId': t.get('id'), 'from': m.get('sender'), 'subject': m.get('subject') or ms[0].get('subject'), 'date': m.get('date'), 'snippet': (m.get('snippet') or '')[:160], 'unread': 'UNREAD' in (m.get('labelIds') or []), 'messages': t.get('messageCount', len(ms))}


def threads(query, n):
    j = call('gmail', 'search_threads', query=query, pageSize=str(n))
    if j and not isinstance(j.get('threads', []), list):
        witbox.changed('gmail search_threads: "threads" is not a list')
    return [brief(t) for t in j.get('threads', [])]


c = witbox.Connector(service='google', title='Google Workspace', domains=['accounts.google.com', 'google.com'], auth='oauth')


@c.auth_status
def auth_status():
    p = cli(['auth', 'status'], check=False, timeout=60)
    text = (p.stdout or '') + (p.stderr or '')
    if p.returncode != 0 or AUTH_WORDS.search(text) or not re.search(r'googleapis\.com/auth/|scopes?', text, re.I):
        witbox.need_login((text.strip() or 'not signed in')[-300:])
    return {'signed_in': True, 'account': (re.findall(r'[\w.+-]+@[\w-]+\.[\w.-]+', text) or [None])[0], 'scopes': len(set(re.findall(r'https://www\.googleapis\.com/auth/[\w.]+', text)))}


@c.command('auth setup', 'Register the OAuth client file', mode='write')
def auth_setup(args):
    if not args or not os.path.isfile(os.path.expanduser(args[0])):
        witbox.fail('give the path of the client secret JSON file the owner downloaded (e.g. ~/witbox/user-files/client_secret.json)')
    cli(['auth', 'setup', '--oauth_client_file=' + os.path.expanduser(args[0])], stdin='Y\n')
    return {'registered': True, 'next': 'auth login'}


@c.command('auth login', 'Start the sign-in', mode='read')
def auth_login(args):
    """Starts `gwscli auth login` in the background (it waits for Google's redirect to 127.0.0.1 on this computer) and
    returns the consent address it printed. WitBox shows that page to the owner in this bot's browser."""
    log = os.path.join(witbox.state_dir(), 'login.log')
    open(log, 'w').close()
    subprocess.Popen(['setsid', BIN, 'auth', 'login'] + (args or ['gmail', 'calendar', 'drive']), stdin=subprocess.DEVNULL, stdout=open(log, 'a'), stderr=subprocess.STDOUT)
    for _ in range(40):
        time.sleep(0.5)
        text = open(log).read()
        m = re.search(r'https://accounts\.google\.com/\S+', text)
        if m:
            return {'url': m.group(0).rstrip('.,)')}
        if AUTH_WORDS.search(text) and 'auth setup' in text:
            witbox.fail('no OAuth client is registered yet: the owner creates one (see the skill file) and you run "auth setup <file>"')
    witbox.fail('gwscli auth login printed no address: ' + open(log).read()[-300:])


@c.command('mail search', mode='read')
def mail_search(args):
    o, rest = opts(args, 'max')
    return threads(' '.join(rest) or 'in:inbox', min(50, int(o.get('max', 15))))


def _seen(name):
    f = os.path.join(witbox.state_dir(), name)
    try:
        d = json.load(open(f))
    except (OSError, ValueError):
        d = {}
    return f, d if isinstance(d, dict) else {}


@c.command('mail new', mode='read')
def mail_new(args):
    """Unread inbox threads that were not handled yet. A thread is recorded as handled only by `mail seen` — which
    WitBox runs by itself after a routine run that used this as its pre-check ended well. A run that failed or was cut
    short therefore gets the same threads again next time, and no mail is lost."""
    f, seen = _seen('mail-seen.json')
    now = time.time()
    seen = {k: t for k, t in seen.items() if now - t < 30 * 86400}
    new = [t for t in threads('in:inbox is:unread newer_than:3d', 30) if t['threadId'] and t['threadId'] not in seen]
    json.dump(seen, open(f, 'w'))
    json.dump({t['threadId']: now for t in new}, open(os.path.join(witbox.state_dir(), 'mail-new.json'), 'w'))
    if not new:
        sys.exit(0)
    return new


@c.command('mail seen', mode='read')
def mail_seen(args):
    """Records threads as handled: the given ids, or with no id everything the last `mail new` returned. Changes
    nothing in the mailbox — only this connector's own list."""
    f, seen = _seen('mail-seen.json')
    pf, pending = _seen('mail-new.json')
    ids = [a for a in args if not a.startswith('--')] or list(pending)
    now = time.time()
    seen.update({i: now for i in ids})
    json.dump(seen, open(f, 'w'))
    json.dump({k: t for k, t in pending.items() if k not in ids}, open(pf, 'w'))
    return {'recorded': len(ids)}


@c.command('mail read', mode='read')
def mail_read(args):
    if not args:
        witbox.fail('usage: mail read <threadId>')
    j = call('gmail', 'get_thread', threadId=args[0], messageFormat='PLAIN_TEXT')
    return {'threadId': j.get('id', args[0]), 'messages': [{'id': m.get('id'), 'from': m.get('sender'), 'to': m.get('toRecipients'), 'date': m.get('date'), 'subject': m.get('subject'), 'body': (m.get('plaintextBody') or m.get('snippet') or '')[:6000]} for m in j.get('messages', [])]} if 'messages' in j else j


@c.command('mail labels', mode='read')
def mail_labels(args):
    j = call('gmail', 'list_labels')
    return [{'labelId': l.get('id') or l.get('labelId'), 'name': l.get('name')} for l in j.get('labels', [])] if isinstance(j.get('labels'), list) else j


@c.command('mail send', mode='write')
def mail_send(args):
    o, _ = opts(args, 'to', 'cc', 'subject', 'body')
    body = o.get('body') or ('' if sys.stdin.isatty() else sys.stdin.read())
    if not o.get('to') or not (o.get('subject') or body):
        witbox.fail('usage: mail send --to a@b[,c@d] --subject S [--cc …]  (the body on stdin or --body)')
    return call('gmail', 'send_message', write=True, to=o['to'], cc=o.get('cc'), subject=o.get('subject', ''), body=body)


@c.command('mail label', mode='write')
def mail_label(args):
    o, rest = opts(args, 'add', 'remove')
    if not rest or not (o.get('add') or o.get('remove')):
        witbox.fail('usage: mail label <threadId> --add ID[,ID] | --remove ID[,ID]')
    out = {}
    if o.get('add'):
        out['added'] = call('gmail', 'label_thread', write=True, threadId=rest[0], labelIds=o['add'])
    if o.get('remove'):
        out['removed'] = call('gmail', 'unlabel_thread', write=True, threadId=rest[0], labelIds=o['remove'])
    return out


@c.command('cal list', mode='read')
def cal_list(args):
    o, _ = opts(args, 'from', 'to', 'max')
    j = call('calendar', 'list_events', startTime=o.get('from') or time.strftime('%Y-%m-%dT00:00:00Z', time.gmtime()), endTime=o.get('to'), pageSize=o.get('max', '20'))
    return [{'eventId': e.get('id'), 'title': e.get('summary') or e.get('title'), 'start': e.get('startTime') or e.get('start'), 'end': e.get('endTime') or e.get('end'), 'where': e.get('location'), 'with': e.get('attendees')} for e in j.get('events', [])] if isinstance(j.get('events'), list) else j


@c.command('cal create', mode='write')
def cal_create(args):
    o, _ = opts(args, 'title', 'start', 'end', 'with', 'where')
    if not (o.get('title') and o.get('start') and o.get('end')):
        witbox.fail('usage: cal create --title T --start ISO --end ISO [--with a@b,…] [--where P]')
    return call('calendar', 'create_event', write=True, summary=o['title'], startTime=o['start'], endTime=o['end'], attendees=o.get('with'), location=o.get('where'))


@c.command('cal update', mode='write')
def cal_update(args):
    o, rest = opts(args, 'title', 'start', 'end', 'where')
    if not rest or not o:
        witbox.fail('usage: cal update <eventId> [--title T] [--start ISO] [--end ISO] [--where P]')
    return call('calendar', 'update_event', write=True, eventId=rest[0], summary=o.get('title'), startTime=o.get('start'), endTime=o.get('end'), location=o.get('where'))


@c.command('drive search', mode='read')
def drive_search(args):
    o, rest = opts(args, 'max')
    j = call('drive', 'search_files', query=' '.join(rest), pageSize=o.get('max', '15'))
    return [{'fileId': f.get('id'), 'title': f.get('title'), 'type': f.get('mimeType'), 'modified': f.get('modifiedTime')} for f in j.get('files', [])] if isinstance(j.get('files'), list) else j


@c.command('drive read', mode='read')
def drive_read(args):
    if not args:
        witbox.fail('usage: drive read <fileId>')
    j = call('drive', 'read_file_content', fileId=args[0])
    return {'fileId': args[0], 'text': j['fileContent'][:12000], 'cut': len(j['fileContent']) > 12000} if isinstance(j.get('fileContent'), str) else j


@c.command('drive upload', mode='write')
def drive_upload(args):
    o, rest = opts(args, 'title')
    if not rest or not os.path.isfile(os.path.expanduser(rest[0])):
        witbox.fail('usage: drive upload <path of a file on this computer> [--title T]')
    p = os.path.expanduser(rest[0])
    return call('drive', 'create_file', write=True, filePath=p, title=o.get('title') or os.path.basename(p))


@c.selftest
def selftest():
    auth_status()
    missing = []
    for (svc, act), flags in FLAGS.items():      # does the tool still have every command and flag this file uses?
        h = cli([svc, act, '--help'], check=False, timeout=30)
        text = (h.stdout or '') + (h.stderr or '')
        if h.returncode != 0:
            missing.append('%s %s (no such command)' % (svc, act))
        missing += ['%s %s --%s' % (svc, act, f) for f in flags if not re.search(r'--%s\b' % re.escape(f), text)]
    if missing:
        witbox.changed('gwscli no longer has: ' + '; '.join(missing[:20]))
    return {'ok': True, 'version': cli(['version'], check=False).stdout.strip()[:40], 'inbox_threads_seen': len(threads('in:inbox', 1))}


c.main()
