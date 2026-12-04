#!/usr/bin/env python3
"""A STAND-IN for Google's gwscli, for testing the connector without a Google account (tests only; never installed).
It imitates what Google's page documents — the command names, `auth setup/login/status`, the consent address with a
redirect to 127.0.0.1:<port>, JSON on stdout, a confirmation prompt on stderr for writes — and, for Gmail and
Calendar, the flag names this connector ASSUMES. It proves the wrapper's own logic, not Google's real behaviour."""
import http.server, json, os, sys, time
D = os.path.expanduser('~/.config/fake-gwscli'); os.makedirs(D, exist_ok=True)
CLIENT, TOKEN, BOX = D + '/client.json', D + '/token.json', D + '/mailbox.json'
FLAGS = {'gmail search_threads': 'query pageSize pageToken view', 'gmail get_thread': 'threadId messageFormat', 'gmail list_labels': '', 'gmail send_message': 'to cc bcc subject body htmlBody',
         'gmail label_thread': 'threadId labelIds', 'gmail unlabel_thread': 'threadId labelIds', 'calendar list_events': 'calendarId startTime endTime pageSize', 'calendar create_event': 'summary startTime endTime attendees location description',
         'calendar update_event': 'eventId summary startTime endTime location', 'drive search_files': 'query pageSize', 'drive read_file_content': 'fileId', 'drive create_file': 'filePath title'}
WRITES = {'gmail send_message', 'gmail label_thread', 'gmail unlabel_thread', 'calendar create_event', 'calendar update_event', 'drive create_file'}
if os.environ.get('FAKE_GWSCLI_V2') or os.path.exists(D + '/v2'):   # "a new release renamed a flag"
    FLAGS['gmail search_threads'] = 'q pageSize'
def load(f, d):
    try: return json.load(open(f))
    except (OSError, ValueError): return d
box = load(BOX, {'threads': [{'id': 't1', 'messageCount': 1, 'messages': [{'id': 'm1', 'sender': 'Dana <dana@example.com>', 'subject': 'Lunch on Thursday?', 'snippet': 'Are you free at noon', 'date': '2026-12-03T09:00:00Z', 'labelIds': ['INBOX', 'UNREAD'], 'plaintextBody': 'Are you free at noon on Thursday?'}]}], 'sent': [], 'events': [{'id': 'e1', 'summary': 'Dentist', 'startTime': '2026-12-07T08:00:00Z', 'endTime': '2026-12-07T09:00:00Z'}], 'files': [{'id': 'f1', 'title': 'Quarterly report', 'mimeType': 'application/vnd.google-apps.document', 'text': 'Revenue grew.'}]})
a = sys.argv[1:]
def die(msg, code=1): print(msg, file=sys.stderr); sys.exit(code)
if a[:1] == ['version']: print('gwscli 1.0.0 (fake)'); sys.exit(0)
if a[:2] == ['auth', 'setup']:
    f = next((x.split('=', 1)[1] for x in a if x.startswith('--oauth_client_file=')), None)
    if not f or not os.path.isfile(f): die('client file not found')
    sys.stderr.write('This removes prior tokens. Continue? [Y/n] '); sys.stdin.readline()
    json.dump({'file': f}, open(CLIENT, 'w')); os.path.exists(TOKEN) and os.remove(TOKEN); print('OAuth client registered.'); sys.exit(0)
if a[:2] == ['auth', 'status']:
    if not os.path.exists(TOKEN): die('Not signed in. Run: gwscli auth login', 1)
    print('Signed in as bot.owner@gmail.com\nGranted scopes:\n  https://www.googleapis.com/auth/gmail.modify\n  https://www.googleapis.com/auth/calendar\n  https://www.googleapis.com/auth/drive'); sys.exit(0)
if a[:2] == ['auth', 'logout']: os.path.exists(TOKEN) and os.remove(TOKEN); sys.exit(0)
if a[:2] == ['auth', 'login']:
    if not os.path.exists(CLIENT): die('No OAuth client registered. Run: gwscli auth setup')
    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            ok = 'code=' in self.path
            self.send_response(200); self.send_header('content-type', 'text/html'); self.end_headers(); self.wfile.write(b'<h1>Signed in. You can close this tab.</h1>' if ok else b'waiting')
            if ok: json.dump({'t': time.time()}, open(TOKEN, 'w')); self.server.done = True
        def log_message(self, *x): pass
    s = http.server.HTTPServer(('127.0.0.1', 0), H); s.done = False
    print('Open this URL in a browser to grant access:\nhttps://accounts.google.com/o/oauth2/v2/auth?client_id=fake.apps.googleusercontent.com&response_type=code&redirect_uri=http%%3A%%2F%%2F127.0.0.1%%3A%d%%2F&scope=%s' % (s.server_address[1], '+'.join(a[2:]) or 'all'), flush=True)
    end = time.time() + 600
    while not s.done and time.time() < end: s.timeout = 1; s.handle_request()
    print('Signed in.' if s.done else 'Timed out.'); sys.exit(0 if s.done else 1)
key = ' '.join(a[:2])
if key not in FLAGS: die('unknown command: ' + key, 2)
if '--help' in a: print('usage: gwscli %s [flags]\nflags:\n%s\n  --schema  --show-scopes' % (key, '\n'.join('  --' + f for f in FLAGS[key].split()))); sys.exit(0)
if not os.path.exists(TOKEN): die('Not signed in. Run: gwscli auth login', 1)
f = {}
for x in a[2:]:
    if not x.startswith('--') or '=' not in x: die('usage: gwscli %s --flag=value' % key, 2)
    k, v = x[2:].split('=', 1)
    if k not in FLAGS[key].split(): die('unknown flag: --' + k, 2)
    f[k] = v
if key in WRITES: sys.stderr.write('Proceed? [y/N] '); sys.stderr.flush(); (sys.stdin.readline().strip().lower() == 'y') or die('cancelled', 1)
def out(o): json.dump(box, open(BOX, 'w')); print(json.dumps(o))
if key == 'gmail search_threads': q = f.get('query', ''); out({'threads': [t for t in box['threads'] if 'is:unread' not in q or 'UNREAD' in t['messages'][-1]['labelIds']][:int(f.get('pageSize', 20))]})
elif key == 'gmail get_thread': out(next((t for t in box['threads'] if t['id'] == f.get('threadId')), None) or die('thread not found'))
elif key == 'gmail list_labels': out({'labels': [{'id': 'INBOX', 'name': 'INBOX'}, {'id': 'Label_7', 'name': 'Receipts'}]})
elif key == 'gmail send_message': m = {'id': 's%d' % (len(box['sent']) + 1), **f}; box['sent'].append(m); out({'id': m['id'], 'threadId': 'ts' + m['id']})
elif key in ('gmail label_thread', 'gmail unlabel_thread'):
    t = next((t for t in box['threads'] if t['id'] == f.get('threadId')), None) or die('thread not found')
    for m in t['messages']: m['labelIds'] = sorted((set(m['labelIds']) | set(f['labelIds'].split(','))) if key == 'gmail label_thread' else (set(m['labelIds']) - set(f['labelIds'].split(','))))
    out({'id': t['id'], 'labelIds': t['messages'][-1]['labelIds']})
elif key == 'calendar list_events': out({'events': box['events'][:int(f.get('pageSize', 20))]})
elif key == 'calendar create_event': e = {'id': 'e%d' % (len(box['events']) + 1), **f}; box['events'].append(e); out(e)
elif key == 'calendar update_event': e = next((e for e in box['events'] if e['id'] == f.get('eventId')), None) or die('event not found'); e.update({k: v for k, v in f.items() if k != 'eventId'}); out(e)
elif key == 'drive search_files': out({'files': [{k: v for k, v in x.items() if k != 'text'} for x in box['files']]})
elif key == 'drive read_file_content': x = next((x for x in box['files'] if x['id'] == f.get('fileId')), None) or die('file not found'); out({'fileContent': x.get('text', '')})
elif key == 'drive create_file': x = {'id': 'f%d' % (len(box['files']) + 1), 'title': f.get('title'), 'mimeType': 'application/octet-stream', 'text': open(f['filePath'], errors='replace').read()[:2000]}; box['files'].append(x); out({'id': x['id'], 'title': x['title']})
