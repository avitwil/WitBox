#!/usr/bin/env python3
"""witbox — the helper on a WitBox bot's computer for its own browser and its own connectors.

It talks to the bot's Chrome (profile ~/.witbox/chrome) over Chrome's debugging channel, which is private to this
bot: with containers the loopback interface belongs to this bot's computer alone; on the shared machine a firewall
rule lets only this Linux user reach its port (see vm/pc-setup.sh), and this file refuses a port that another user
listens on. Nothing here reads cookies or saved passwords out of the profile.

A tab into which the WitBox server typed a secret (a vault password, a value from the secure form) "holds" it: the
server leaves a marker in a private script world of that tab's page (and of every frame the value went into), and
while ANY tab holds one this helper refuses every request that would return or script page content (text, eval, fill,
scan, raw DevTools calls, the connector library's eval) unless the request carries the server's own key. The hold is a
property of the tab, not of a field: a page that empties its field, or copies the value elsewhere, does not end it.
It ends when the server sees the top document go somewhere else (a new document or another address) with none of the
typed values left in any field of any frame, after the server wiped what it typed and found it nowhere, when the owner
releases it, or when the tab is closed. This stops a bot from reading the value back by accident or in passing; it is
not a wall against a bot that sets out to attack its own browser, nor against a page that is itself malicious.

For connector programs (Python 3, standard library only):

    import witbox
    c = witbox.Connector(service="acme", title="Acme", domains=["acme.example"], auth="browser")

    @c.auth_status                       # exit 0 = signed in, 3 = sign-in needed
    def status():
        r = witbox.browser.fetch("https://acme.example/api/me")
        if r.status in (401, 403): witbox.need_login()
        return {"user": r.json()["name"]}

    @c.command("list", "Unread items", mode="read")
    def list_(args):                     # args: what followed the command on the command line
        r = witbox.browser.fetch("https://acme.example/api/items")
        if r.status in (401, 403): witbox.need_login()
        if r.status != 200 or "items" not in r.json(): witbox.changed("unexpected answer from /api/items")
        return r.json()["items"][:20]

    @c.selftest                          # read-only; must pass before the connector is saved
    def selftest(): return {"items": len(list_([]))}

    c.main()

Exit codes: 0 ok · 3 sign-in needed · 4 the site or API changed · anything else = error. Results are printed as JSON.
browser.fetch runs INSIDE the signed-in page of that site (the cookies never leave Chrome); keep tokens of an API in
$WITBOX_STATE_DIR (witbox.state_dir()), never in the code.
"""
import base64, hashlib, json, os, socket, struct, subprocess, sys, time

HELPER_VERSION = 2   # 2: holds are per tab and over all frames (the server reads it from every answer as "v")
from urllib.parse import urlsplit

EXIT_OK, EXIT_ERROR, EXIT_AUTH, EXIT_CHANGED = 0, 1, 3, 4
PROFILE = os.path.expanduser('~/.witbox/chrome')
PLAIN = os.path.expanduser('~/.witbox/chrome-plain')


class NoChannel(Exception):
    """reason: not-provisioned | no-browser | no-channel | foreign-listener"""


def channel_port():
    """The port of this bot's own debugging channel, or None when this computer may not have one."""
    if os.path.exists('/etc/witbox/cdp-private'):      # a container: loopback is this bot's alone
        return 9222
    if os.path.exists('/run/witbox-cdp/ok'):           # the shared machine: the firewall rules are loaded
        return 20000 + os.getuid()
    return None


def _chrome_running():
    return subprocess.run(['pgrep', '-u', str(os.getuid()), '-x', 'chrome'], stdout=subprocess.DEVNULL).returncode == 0


def _listener_is_mine(port):
    """On a machine with several users: the socket that listens on my port must be my own Chrome."""
    hexp, found = '%04X' % port, False
    for f in ('/proc/net/tcp', '/proc/net/tcp6'):
        try:
            rows = open(f).read().split('\n')[1:]
        except OSError:
            continue
        for row in rows:
            p = row.split()
            if len(p) > 7 and p[3] == '0A' and p[1].endswith(':' + hexp):
                if int(p[7]) != os.getuid():
                    return False
                found = True
    return found


def _endpoint():
    port = channel_port()
    if not port:
        raise NoChannel('not-provisioned')
    if not _listener_is_mine(port):
        raise NoChannel('no-channel' if _chrome_running() else 'no-browser')
    try:
        import http.client
        h = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
        h.request('GET', '/json/version')
        path = urlsplit(json.loads(h.getresponse().read())['webSocketDebuggerUrl']).path
        h.close()
    except Exception:
        raise NoChannel('no-channel' if _chrome_running() else 'no-browser')
    return port, path


class CDP:
    """A minimal client of the Chrome DevTools Protocol over a WebSocket on loopback."""

    def __init__(self, timeout=30):
        port, path = _endpoint()
        self.timeout, self.n, self.buf = timeout, 0, b''
        try:
            self.s = socket.create_connection(('127.0.0.1', port), timeout=timeout)
        except OSError:
            raise NoChannel('no-browser')
        key = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall(('GET %s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n' % (path, port, key)).encode())
        head = b''
        while b'\r\n\r\n' not in head:
            d = self.s.recv(4096)
            if not d:
                raise NoChannel('no-browser')
            head += d
        head, self.buf = head.split(b'\r\n\r\n', 1)
        if b' 101 ' not in head.split(b'\r\n')[0]:
            raise NoChannel('no-channel')

    def close(self):
        try:
            self.s.close()
        except OSError:
            pass

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.close()

    def _need(self, n):
        while len(self.buf) < n:
            d = self.s.recv(65536)
            if not d:
                raise ConnectionError('the browser closed the channel')
            self.buf += d
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def _send(self, data, op=1):
        mask, n = os.urandom(4), len(data)
        head = bytes([0x80 | op]) + (bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + struct.pack('>H', n) if n < 65536 else bytes([0x80 | 127]) + struct.pack('>Q', n))
        body = (int.from_bytes(data, 'big') ^ int.from_bytes((mask * (n // 4 + 1))[:n], 'big')).to_bytes(n, 'big') if n else b''
        self.s.sendall(head + mask + body)

    def _recv(self):
        msg = b''
        while True:
            b0, b1 = self._need(2)
            n = b1 & 0x7f
            if n == 126:
                n = struct.unpack('>H', self._need(2))[0]
            elif n == 127:
                n = struct.unpack('>Q', self._need(8))[0]
            data = self._need(n)
            op = b0 & 0x0f
            if op == 8:
                raise ConnectionError('the browser closed the channel')
            if op == 9:
                self._send(data, 10)
                continue
            if op == 10:
                continue
            msg += data
            if b0 & 0x80:
                return msg

    def call(self, method, params=None, session=None, timeout=None):
        self.n += 1
        m = {'id': self.n, 'method': method, 'params': params or {}}
        if session:
            m['sessionId'] = session
        self.s.settimeout(timeout or self.timeout)
        self._send(json.dumps(m).encode())
        while True:
            r = json.loads(self._recv())
            if r.get('id') == self.n:
                if 'error' in r:
                    raise RuntimeError('%s: %s' % (method, r['error'].get('message', r['error'])))
                return r.get('result', {})

    def contexts(self, session):
        """The JavaScript worlds that exist in a page right now (its own, and isolated ones such as the hold marker's)."""
        self.n += 1
        self.s.settimeout(self.timeout)
        self._send(json.dumps({'id': self.n, 'method': 'Runtime.enable', 'params': {}, 'sessionId': session}).encode())
        out = []
        while True:
            r = json.loads(self._recv())
            if r.get('method') == 'Runtime.executionContextCreated' and r.get('sessionId') == session:
                out.append(r['params']['context'])
            if r.get('id') == self.n:
                break
        try:
            self.call('Runtime.disable', session=session)
        except Exception:
            pass
        return out

    def hold(self, session):
        """(context id, {'h', 'n'}) when a frame of this page carries a hold marker, else (None, None)."""
        try:
            for x in self.contexts(session):
                if x.get('name') == HOLD_WORLD and (x.get('auxData') or {}).get('type') == 'isolated':
                    try:
                        v = self.evaluate(session, _JS_HOLD, x['id'], timeout=5)
                    except Exception:
                        continue
                    if v:
                        return x['id'], v
        except Exception:
            pass
        return None, None

    def worlds(self, session):
        """{frame id: context id} of the hold worlds that exist in this session."""
        w = {}
        for x in self.contexts(session):
            aux = x.get('auxData') or {}
            if x.get('name') == HOLD_WORLD and aux.get('type') == 'isolated' and aux.get('frameId') not in w:
                w[aux.get('frameId')] = x['id']
        return w

    def top(self, session):
        """The top frame of a page: (frame id, url, loader id)."""
        f = self.call('Page.getFrameTree', session=session)['frameTree']['frame']
        return f['id'], f.get('url', ''), f.get('loaderId', '')

    # ---- pages
    def pages(self):
        return [t for t in self.call('Target.getTargets')['targetInfos'] if t['type'] == 'page' and not t['url'].startswith(('devtools://', 'chrome-extension://'))]

    def attach(self, target_id):
        return self.call('Target.attachToTarget', {'targetId': target_id, 'flatten': True})['sessionId']

    def world(self, session):
        """An isolated JavaScript world in the page: it sees the document, but nothing the page's own scripts changed."""
        fid = self.call('Page.getFrameTree', session=session)['frameTree']['frame']['id']
        return self.call('Page.createIsolatedWorld', {'frameId': fid, 'worldName': 'witbox'}, session)['executionContextId']

    def evaluate(self, session, expr, ctx=None, timeout=None, gesture=False):
        p = {'expression': expr, 'returnByValue': True, 'awaitPromise': True, 'userGesture': gesture}
        if ctx:
            p['contextId'] = ctx
        r = self.call('Runtime.evaluate', p, session, timeout)
        if r.get('exceptionDetails'):
            e = r['exceptionDetails']
            raise RuntimeError('page script error: ' + str((e.get('exception') or {}).get('description') or e.get('text'))[:500])
        return r['result'].get('value')

    def state(self):
        """Every tab with whether it is visible and whether it holds the keyboard focus (read in an isolated world)."""
        out = []
        for t in self.pages():
            v = [None, False]
            try:
                s = self.attach(t['targetId'])
                try:
                    v = self.evaluate(s, '[document.visibilityState, document.hasFocus()]', self.world(s), timeout=5)
                finally:
                    self.call('Target.detachFromTarget', {'sessionId': s})
            except Exception:
                pass
            out.append({'id': t['targetId'], 'url': t['url'], 'title': t.get('title', ''), 'visible': v[0] == 'visible', 'focused': bool(v[1])})
        return out

    def current(self, target=None):
        """The tab to work in: the given one, else the focused one, else the visible one, else the first."""
        st = self.state()
        if target:
            st = [t for t in st if t['id'] == target]
        for k in ('focused', 'visible'):
            for t in st:
                if t[k]:
                    return t
        if not st:
            raise RuntimeError('no tab is open in the browser')
        return st[0]

    def wait_load(self, session, secs=20):
        end = time.time() + secs
        while time.time() < end:
            try:
                if self.evaluate(session, 'document.readyState', timeout=5) == 'complete':
                    return True
            except Exception:
                pass
            time.sleep(0.25)
        return False


_JS_EL = '''(sel => { const e = document.querySelector(sel); if (!e) return null; e.scrollIntoView({block: "center", inline: "center"}); const r = e.getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height}; })(%s)'''
_JS_FOCUS = '''(sel => { const e = sel ? document.querySelector(sel) : document.activeElement; if (!e || e === document.body) return false; e.focus(); if (e.select) try { e.select(); } catch (_) {} return document.activeElement === e; })(%s)'''
_JS_PW = '''[...document.querySelectorAll("input[type=password]")].map(e => e.value).filter(v => v && v.length >= 4)'''


HOLD_WORLD = 'witbox-hold'
HELD = 'this page holds a secret that was typed for you, so its content cannot be read or scripted until the form is submitted: submit it (click its button), or open another page'
# the marker lives in a script world of its own: the page's scripts cannot see it, and it disappears with the page
_JS_HOLD = '''(() => { const H = globalThis.__hold; return H ? {h: H.h, n: H.els.length} : null; })()'''
# One frame, in its hold world: look for the typed values in every field (open shadow roots too) and in the text;
# mode 'tab' puts the tab's marker here, 'mark' keeps a reference to every field that carries a value (the element
# itself, held in this private world: the page cannot swap it), 'wipe' empties the fields that were kept, 'unmark' ends.
_JS_SCAN = r'''((vals, h, mode) => {
  const has = (t) => typeof t === "string" && t !== "" && vals.some((v) => v && t.includes(v));
  const valOf = (e) => ("value" in e && (e.tagName === "INPUT" || e.tagName === "TEXTAREA" || e.tagName === "SELECT") ? e.value : e.textContent);
  let H = globalThis.__hold || null; const out = {hit: 0, text: false, refs: 0, still: 0, wiped: 0, held: !!H, tags: []};
  if (mode === "wipe" && H) for (const e of H.els) { try { if (!e.isConnected) continue; if ("value" in e && e.tagName !== "DIV") { const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value"); if (d && d.set) d.set.call(e, ""); else e.value = ""; } else e.textContent = ""; e.dispatchEvent(new Event("input", {bubbles: true})); e.dispatchEvent(new Event("change", {bubbles: true})); out.wiped++; } catch (_) {} }
  if (H) { out.refs = H.els.length; out.still = H.els.filter((e) => e.isConnected && has(valOf(e))).length; }
  const found = [];
  const walk = (root) => { for (const e of root.querySelectorAll("*")) { if (e.shadowRoot) walk(e.shadowRoot); if (e.tagName === "INPUT" || e.tagName === "TEXTAREA") { if (has(e.value)) found.push(e); } else if (e.isContentEditable && !(e.parentElement && e.parentElement.isContentEditable) && has(e.textContent)) found.push(e); } };
  try { walk(document); } catch (_) {}
  out.hit = found.length; out.tags = found.map((e) => e.tagName);
  try { const t = document.documentElement ? document.documentElement.textContent : ""; out.text = vals.some((v) => v && v.length >= 6 && t.includes(v)); } catch (_) {} // short values ("2026") occur in any text: only fields count for them
  if (mode === "tab") { H = globalThis.__hold || (globalThis.__hold = {h, els: []}); H.h = h; H.tab = true; out.held = true; }
  if (mode === "mark" && found.length) { H = globalThis.__hold || (globalThis.__hold = {h, els: []}); H.h = h; for (const e of found) if (!H.els.includes(e)) H.els.push(e); out.refs = H.els.length; out.held = true; }
  if (mode === "unmark") { delete globalThis.__hold; out.held = false; }
  return out;
})(%s, %s, %s)'''


def _may(req, info):
    """Is this request the server's own, for a page that holds a secret? (it carries the key whose hash the marker keeps)"""
    a = req.get('auth') if req else None
    return bool(a) and isinstance(a, str) and hashlib.sha256(a.encode()).hexdigest() == info.get('h')


def held_page(c, req=None, only=None):
    """The first open tab that holds a typed secret and that this request has no key for -> its target id, else None."""
    for t in c.pages():
        if only and t['targetId'] != only:
            continue
        try:
            s = c.attach(t['targetId'])
            try:
                _, info = c.hold(s)
            finally:
                c.call('Target.detachFromTarget', {'sessionId': s})
        except Exception:
            continue
        if info and not (req is not None and _may(req, info)):
            return t['targetId']
    return None


def _frames(tree):
    out = [tree['frame']]
    for ch in tree.get('childFrames') or []:
        out += _frames(ch)
    return out


def _closed_inputs(c, s):
    """Fields inside closed shadow roots of this session's documents (they cannot be read from a script world)."""
    n = 0
    try:
        root = c.call('DOM.getDocument', {'depth': -1, 'pierce': True}, s, timeout=10)['root']
    except Exception:
        return 0
    stack = [(root, False)]
    while stack:
        node, closed = stack.pop()
        if closed and node.get('nodeName') in ('INPUT', 'TEXTAREA'):
            n += 1
        for sr in node.get('shadowRoots') or []:
            stack.append((sr, closed or sr.get('shadowRootType') == 'closed'))
        for ch in node.get('children') or []:
            stack.append((ch, closed))
        if node.get('contentDocument'):
            stack.append((node['contentDocument'], closed))
    try:
        c.call('DOM.disable', session=s)
    except Exception:
        pass
    return n


def scan(c, page_ids, vals, h='', mode='scan'):
    """Every frame of these tabs (and every out-of-process frame of the browser), in its hold world: where are the
    typed values? mode: scan | mark | wipe | unmark (see _JS_SCAN). -> totals, and per tab id whether a value was found.
    Frames that cannot be scripted, and fields in closed shadow roots, are counted as `unknown` (never as clean)."""
    tot = {'hit': 0, 'text': 0, 'refs': 0, 'still': 0, 'wiped': 0, 'unknown': 0, 'pages': [], 'tags': []}
    sessions = []
    for tid in page_ids:
        try:
            sessions.append((c.attach(tid), tid))
        except Exception:
            pass
    try:
        for t in c.call('Target.getTargets')['targetInfos']:
            if t['type'] == 'iframe':
                try:
                    sessions.append((c.attach(t['targetId']), None))
                except Exception:
                    tot['unknown'] += 1
    except Exception:
        pass
    listed, done = set(), set()
    try:
        for s, tid in sessions:
            try:
                frames = _frames(c.call('Page.getFrameTree', session=s)['frameTree'])
            except Exception:
                tot['unknown'] += 1
                continue
            worlds = c.worlds(s)
            for f in frames:
                listed.add(f['id'])
                if f['id'] in done:
                    continue
                try:
                    ctx = worlds.get(f['id']) or c.call('Page.createIsolatedWorld', {'frameId': f['id'], 'worldName': HOLD_WORLD}, s)['executionContextId']
                    r = c.evaluate(s, _JS_SCAN % (json.dumps(vals), json.dumps(h), json.dumps(mode)), ctx, timeout=10)
                except Exception:
                    continue
                done.add(f['id'])
                for k in ('hit', 'refs', 'still', 'wiped'):
                    tot[k] += r.get(k) or 0
                tot['text'] += 1 if r.get('text') else 0
                tot['tags'] += r.get('tags') or []
                if tid and (r.get('hit') or r.get('text')) and tid not in tot['pages']:
                    tot['pages'].append(tid)
            if mode in ('scan', 'mark'):
                tot['unknown'] += _closed_inputs(c, s)
    finally:
        for s, _ in sessions:
            try:
                c.call('Target.detachFromTarget', {'sessionId': s})
            except Exception:
                pass
    tot['unknown'] += len(listed - done)
    return tot


def _top_mark(c, s, h, mode='tab'):
    """The tab's own marker, in the hold world of its top frame (or its removal: mode 'unmark')."""
    fid = c.top(s)[0]
    ctx = c.worlds(s).get(fid) or c.call('Page.createIsolatedWorld', {'frameId': fid, 'worldName': HOLD_WORLD}, s)['executionContextId']
    c.evaluate(s, _JS_SCAN % ('[]', json.dumps(h), json.dumps(mode)), ctx, timeout=5)


def _clean(r):
    return not r['hit'] and not r['text'] and not r['unknown']


def _hide(text, secrets):
    for v in sorted(set(secrets), key=len, reverse=True):
        text = text.replace(v, '[hidden]')
    return text


def _key(c, s, key, code, vk):
    for typ in ('keyDown', 'keyUp'):
        c.call('Input.dispatchKeyEvent', {'type': typ, 'key': key, 'code': code, 'windowsVirtualKeyCode': vk, 'nativeVirtualKeyCode': vk}, s)


def _where(c, tid, s):
    """(url without its #fragment, loader id) of a tab's top document, or (None, None) when the tab is gone."""
    if not any(p['targetId'] == tid for p in c.pages()):
        return None, None
    try:
        _, url, loader = c.top(s)
        return url.split('#')[0], loader
    except Exception:
        return None, None


def _after_nav(c, tid, vals, h):
    """The top document went elsewhere: let the tab go when none of the typed values is anywhere; otherwise hold it again."""
    if not any(p['targetId'] == tid for p in c.pages()):
        return {'hold': 'navigated', 'gone': True}
    r = scan(c, [tid], vals)
    if _clean(r):
        s = c.attach(tid)
        try:
            _top_mark(c, s, h, 'unmark')
        except Exception:
            pass
        return {'hold': 'navigated'}
    s = c.attach(tid)
    try:
        _top_mark(c, s, h)
        scan(c, [tid], vals, h, 'mark')
    except Exception:
        pass
    return {'hold': 'held', 'why': 'echo'}


def _settle(c, s, tid, hold, url0, loader0, refs):
    """After a secret was typed: submit the form if asked, wait for the page to move on, otherwise take the value back.
    -> {'hold': 'navigated' | 'wiped' | 'kept' | 'held', 'submitted': bool, 'why': …}"""
    submit, sent, vals, h = hold.get('submit'), False, hold.get('values') or [], hold['h']
    try:
        if isinstance(submit, str) and submit:
            r = c.evaluate(s, _JS_EL % json.dumps(submit), c.world(s))
            if r and r['w'] and r['h']:
                for typ in ('mousePressed', 'mouseReleased'):
                    c.call('Input.dispatchMouseEvent', {'type': typ, 'x': r['x'], 'y': r['y'], 'button': 'left', 'clickCount': 1}, s)
                sent = True
        elif submit and 'INPUT' in refs.get('tags', []):     # Enter goes to the focused field, in whatever frame it is
            for typ in ('keyDown', 'keyUp'):
                c.call('Input.dispatchKeyEvent', {'type': typ, 'key': 'Enter', 'code': 'Enter', 'windowsVirtualKeyCode': 13, 'nativeVirtualKeyCode': 13, **({'text': '\r'} if typ == 'keyDown' else {})}, s)
            sent = True
    except Exception:
        pass
    end = time.time() + (float(hold.get('wait', 8)) if sent else 0)
    while True:
        url, loader = _where(c, tid, s)
        if url is None or url != url0 or loader != loader0:
            time.sleep(0.5)
            try:
                c.wait_load(c.attach(tid), 8)
            except Exception:
                pass
            return dict(_after_nav(c, tid, vals, h), submitted=sent)
        if time.time() >= end:
            break
        time.sleep(0.25)
    if hold.get('keep'):
        return {'hold': 'kept', 'submitted': sent}
    # the page did not move on: empty what was typed — but only a value that is still where it was typed counts as
    # taken back; a field that the page emptied itself, a copy elsewhere, a frame that cannot be read: still held
    before = scan(c, [tid], vals)
    moved = refs['refs'] == 0 or before['still'] < before['refs'] or before['hit'] > before['still']
    scan(c, [tid], vals, h, 'wipe')
    after = scan(c, [tid], vals)
    if not moved and _clean(after):
        scan(c, [tid], vals, h, 'unmark')
        return {'hold': 'wiped', 'submitted': sent}
    return {'hold': 'held', 'submitted': sent, 'why': 'moved' if moved else 'unverified' if after['unknown'] else 'still'}


CONTENT_OPS = ('text', 'fill', 'eval', 'scan', 'cdp')


def rpc(req):
    """One request of the WitBox server or of the bot's browser tool -> a JSON-able answer."""
    op = req.get('op')
    with CDP(timeout=req.get('timeout', 30)) as c:
        # while ANY tab holds a typed secret, nothing that returns or scripts page content runs without the server's key:
        # a page of the same site can reach another tab of the same browser (window.opener, BroadcastChannel, storage)
        if op in CONTENT_OPS and held_page(c, req):
            return {'error': HELD, 'held': True}
        if op == 'cdp':                                  # raw call, for the server
            s = c.attach(req['target']) if req.get('target') else None
            return {'result': c.call(req['method'], req.get('params'), s)}
        if op == 'tabs':
            return {'tabs': c.state()}
        if op == 'info':                                 # the tab that holds the keyboard focus, if exactly one does
            st = c.state()
            f = [t for t in st if t['focused']]
            out = {'tabs': len(st), 'focused': f[0] if len(f) == 1 else None, 'v': HELPER_VERSION}
            if out['focused']:
                out['held'] = bool(held_page(c, None))
            if req.get('probe') and out['focused'] and not out.get('held'):      # is a password field showing? (a sign-in page)
                s = c.attach(f[0]['id'])
                out['password_field'] = bool(c.evaluate(s, '!![...document.querySelectorAll("input[type=password]")].find(e => e.offsetParent !== null)', c.world(s), timeout=5))
            return out
        if op == 'google':                               # is a Google account signed in in this profile? never returns a cookie
            ck = c.call('Storage.getCookies').get('cookies', [])
            signed = any(k['name'] in ('SID', '__Secure-1PSID') and k['domain'].endswith('google.com') and k.get('value') for k in ck)
            emails = []
            if signed and req.get('emails') and not held_page(c, req):
                t = next((p for p in c.pages() if (urlsplit(p['url']).hostname or '').endswith('.google.com')), None)
                if t:
                    try:
                        s = c.attach(t['targetId'])
                        txt = c.evaluate(s, 'fetch("https://accounts.google.com/ListAccounts?gpsia=1&source=ChromiumBrowser&json=standard", {method: "POST", credentials: "include"}).then(r => r.text())', c.world(s), timeout=15)
                        import re
                        emails = sorted(set(re.findall(r'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', txt or '')))[:5]
                    except Exception:
                        pass
            return {'signed_in': signed, 'emails': emails}
        if op == 'open':
            if req.get('new'):
                tid = c.call('Target.createTarget', {'url': req['url']})['targetId']
                s = c.attach(tid)
            else:
                t = c.current(req.get('target'))
                tid, s = t['id'], c.attach(t['id'])
                c.call('Page.navigate', {'url': req['url']}, s)
                time.sleep(0.3)
            c.wait_load(s, req.get('wait', 20))
            c.call('Target.activateTarget', {'targetId': tid})
            try:
                c.call('Page.bringToFront', session=s)
            except Exception:
                pass
            info = next((p for p in c.pages() if p['targetId'] == tid), {})
            return {'id': tid, 'url': info.get('url', ''), 'title': info.get('title', '')}
        if op == 'scan':                                 # the server: which tabs carry one of these values? (mark: hold them)
            pages = [p['targetId'] for p in c.pages()]
            r = scan(c, pages, req.get('values') or [])
            if req.get('mark') and req.get('hold'):
                for tid in r['pages']:
                    try:
                        s = c.attach(tid)
                        _top_mark(c, s, req['hold'])
                        scan(c, [tid], req.get('values') or [], req['hold'], 'mark')
                        r.setdefault('marked', []).append({'id': tid, 'url': _where(c, tid, s)[0], 'loader': _where(c, tid, s)[1]})
                    except Exception:
                        pass
            return dict(r, v=HELPER_VERSION)
        if op == 'held':                                 # the server: does this tab still hold what was typed? (see _after_nav)
            tid = req.get('target')
            if not any(p['targetId'] == tid for p in c.pages()):
                return {'held': False, 'gone': True, 'v': HELPER_VERSION}
            s = c.attach(tid)
            url, loader = _where(c, tid, s)
            if url != (req.get('url') or '').split('#')[0] or loader != req.get('loader'):
                r = _after_nav(c, tid, req.get('values') or [], req.get('hold') or '')
                return {'held': r['hold'] == 'held', 'why': r.get('why') or 'navigated', 'url': url, 'loader': loader, 'v': HELPER_VERSION}
            try:
                if not c.hold(s)[1] and req.get('hold'):
                    _top_mark(c, s, req['hold'])          # the server still holds it: the helper refuses too
            except Exception:
                pass
            return {'held': True, 'why': 'same-page', 'url': url, 'loader': loader, 'v': HELPER_VERSION}
        if op == 'release':                              # the server takes back what it typed: wipe, look again, unmark
            tid, vals, h = req.get('target'), req.get('values') or [], req.get('hold') or ''
            if not any(p['targetId'] == tid for p in c.pages()):
                return {'released': 'gone', 'clean': True, 'v': HELPER_VERSION}
            w = scan(c, [tid], vals, h, 'wipe')
            after = scan(c, [tid], vals)
            clean = _clean(after) or not vals
            if clean or req.get('force'):
                scan(c, [tid], vals, h, 'unmark')
                try:
                    _top_mark(c, c.attach(tid), h, 'unmark')
                except Exception:
                    pass
            if not clean and req.get('close'):
                c.call('Target.closeTarget', {'targetId': tid})
                return {'released': 'closed', 'clean': True, 'fields': w['wiped'], 'v': HELPER_VERSION}
            return {'released': 'wiped' if clean else 'still', 'clean': clean, 'fields': w['wiped'], 'v': HELPER_VERSION}
        t = c.current(req.get('target'))
        s = c.attach(t['id'])
        w = c.world(s)
        if op == 'type':                                 # the server types values the model never sees (vault, the secure form)
            if req.get('expect') and t['id'] != req['expect']:
                return {'error': 'the tab changed'}
            hold = req.get('hold') or None               # {'h': sha256 of the server's key, 'secret': [field numbers], 'values': [what the server typed], 'submit': true | selector, 'wait': seconds, 'keep': bool}
            if hold and held_page(c, req):
                return {'error': 'a tab already holds a typed value from before; the owner must release it first', 'held': True}
            url0, loader0, marked, done = None, None, False, 0
            if hold:                                     # the tab is marked BEFORE any value is in the page
                _, u, loader0 = c.top(s)
                url0 = u.split('#')[0]
                _top_mark(c, s, hold['h'])
                marked = True
            for i, f in enumerate(req['fields']):
                if f.get('selector'):
                    if not c.evaluate(s, _JS_FOCUS % json.dumps(f['selector']), w):
                        out = {'error': 'field %d: nothing matches its selector' % (i + 1), 'typed': done}
                        if marked and done == 0:
                            _top_mark(c, s, hold['h'], 'unmark')
                        return out
                elif i:
                    _key(c, s, 'Tab', 'Tab', 9)
                    time.sleep(0.15)
                elif not c.evaluate(s, _JS_FOCUS % 'null', w):
                    if marked:
                        _top_mark(c, s, hold['h'], 'unmark')
                    return {'error': 'no field is focused on the page', 'typed': done}
                c.call('Input.insertText', {'text': f['value']}, s)
                done += 1
                time.sleep(0.1)
            out = {'typed': done, 'id': t['id'], 'v': HELPER_VERSION}
            if marked:
                vals = hold.get('values') or [req['fields'][i]['value'] for i in hold.get('secret') or []]
                hold['values'] = vals
                refs = scan(c, [t['id']], vals, hold['h'], 'mark')    # a reference to every field the values went into, frame by frame
                out.update(_settle(c, s, t['id'], hold, url0, loader0, refs))
                out['url0'], out['loader0'] = url0, loader0
            url, loader = _where(c, t['id'], s)
            out['url'], out['loader'] = url or '', loader or ''
            return out
        secrets = c.evaluate(s, _JS_PW, w, timeout=5) or []
        if op == 'text':
            sel = req.get('selector')
            txt = c.evaluate(s, '(sel => { const e = sel ? document.querySelector(sel) : document.body; return e ? e.innerText : null; })(%s)' % json.dumps(sel), w)
            if txt is None:
                return {'error': 'nothing matches the selector'}
            n = int(req.get('max', 8000))
            return {'url': t['url'], 'title': t['title'], 'text': _hide(txt, secrets)[:n], 'cut': len(txt) > n}
        if op == 'click':
            r = c.evaluate(s, _JS_EL % json.dumps(req['selector']), w)
            if not r or not r['w'] or not r['h']:
                return {'error': 'nothing visible matches the selector'}
            for typ in ('mousePressed', 'mouseReleased'):
                c.call('Input.dispatchMouseEvent', {'type': typ, 'x': r['x'], 'y': r['y'], 'button': 'left', 'clickCount': 1}, s)
            time.sleep(0.4)
            c.wait_load(s, 10)
            now = next((p for p in c.pages() if p['targetId'] == t['id']), t)
            return {'clicked': True, 'url': now['url'], 'title': now.get('title', '')}
        if op == 'fill':
            if not c.evaluate(s, _JS_FOCUS % json.dumps(req['selector']), w):
                return {'error': 'nothing matches the selector'}
            c.call('Input.insertText', {'text': str(req.get('text', ''))}, s)
            return {'filled': True}
        if op == 'eval':                                 # in the page's own world, as the page's own script would run
            v = c.evaluate(s, req['js'], None, timeout=req.get('timeout', 30), gesture=True)
            out = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
            n = int(req.get('max', 8000))
            return {'value': _hide(out if out is not None else 'undefined', secrets)[:n], 'cut': out is not None and len(out) > n}
        return {'error': 'unknown op'}


# ---------------------------------------------------------------- for connector programs
class Response:
    def __init__(self, d):
        self.status, self.url, self.headers, self.text = d['status'], d['url'], d['headers'], d['body']

    def json(self):
        try:
            return json.loads(self.text)
        except ValueError:
            changed('the site did not answer with JSON (%s, HTTP %s)' % (self.url[:120], self.status))


class browser:
    """The bot's own Chrome. Start it when it is not running: witbox.browser.ensure()."""

    @staticmethod
    def ensure(url='about:blank', secs=25):
        try:
            CDP(timeout=5).close()
            return
        except NoChannel as e:
            if str(e) != 'no-browser':
                fail('the browser channel is not available on this computer (%s)' % e)
        subprocess.Popen(['setsid', 'google-chrome', url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
        end = time.time() + secs
        while time.time() < end:
            time.sleep(0.5)
            try:
                CDP(timeout=5).close()
                return
            except NoChannel:
                pass
        fail('the browser did not start')

    @staticmethod
    def _page(c, origin, start=None):
        """A tab that is on `origin` (opened in the background when none is) -> (session, opened target id or None)."""
        for p in c.pages():
            u = urlsplit(p['url'])
            if u.scheme + '://' + u.netloc == origin:
                return c.attach(p['targetId']), None
        tid = c.call('Target.createTarget', {'url': start or origin + '/', 'background': True})['targetId']
        s = c.attach(tid)
        c.wait_load(s, 25)
        u = urlsplit(next((p['url'] for p in c.pages() if p['targetId'] == tid), ''))
        if u.scheme + '://' + u.netloc != origin:       # the site sent us elsewhere: normally its sign-in page
            c.call('Target.closeTarget', {'targetId': tid})
            need_login('the site redirects to %s' % (u.netloc or 'another page'))
        return s, tid

    @staticmethod
    def fetch(url, method='GET', headers=None, body=None, json_body=None, origin=None, timeout=60):
        """fetch() run inside a page of the site, with the session the user signed in to. Returns a Response."""
        browser.ensure()
        u = urlsplit(url)
        origin = origin or (u.scheme + '://' + u.netloc)
        opts = {'method': method, 'headers': dict(headers or {}), 'credentials': 'include', 'redirect': 'follow'}
        if json_body is not None:
            opts['body'] = json.dumps(json_body)
            opts['headers'].setdefault('content-type', 'application/json')
        elif body is not None:
            opts['body'] = body
        js = '''(async (u, o) => { const r = await fetch(u, o); const t = await r.text(); return {status: r.status, url: r.url, headers: Object.fromEntries([...r.headers].slice(0, 40)), body: t.slice(0, 4000000)}; })(%s, %s)''' % (json.dumps(url), json.dumps(opts))
        with CDP(timeout=timeout) as c:
            s, opened = browser._page(c, origin)
            try:
                return Response(c.evaluate(s, js, c.world(s), timeout=timeout))
            except RuntimeError as e:
                fail('fetch failed: %s' % e)
            finally:
                if opened:
                    c.call('Target.closeTarget', {'targetId': opened})

    @staticmethod
    def eval(js, origin, timeout=60):
        """Run a script in a page of `origin` (e.g. "https://acme.example") and return its JSON-able value."""
        browser.ensure()
        with CDP(timeout=timeout) as c:
            s, opened = browser._page(c, origin)
            if held_page(c):
                fail(HELD)
            try:
                return c.evaluate(s, js, None, timeout=timeout)
            finally:
                if opened:
                    c.call('Target.closeTarget', {'targetId': opened})

    @staticmethod
    def open(url):
        """Show a page to the user in the bot's browser (for a sign-in they must do themselves)."""
        browser.ensure(url)
        try:
            rpc({'op': 'open', 'url': url, 'new': True, 'wait': 5})
        except Exception:
            pass


def state_dir():
    d = os.environ.get('WITBOX_STATE_DIR') or os.path.expanduser('~/.witbox/state/manual')
    os.makedirs(d, mode=0o700, exist_ok=True)
    return d


def out(value=None):
    if value is not None:
        print(json.dumps(value, ensure_ascii=False) if not isinstance(value, str) else value)
    sys.exit(EXIT_OK)


def _stop(code, kind, msg):
    print(json.dumps({'error': kind, 'message': str(msg)}, ensure_ascii=False))
    print(str(msg), file=sys.stderr)
    sys.exit(code)


def need_login(msg='sign-in needed'):
    _stop(EXIT_AUTH, 'sign_in_needed', msg)


def changed(msg='the site or API changed'):
    _stop(EXIT_CHANGED, 'site_changed', msg)


def fail(msg):
    _stop(EXIT_ERROR, 'error', msg)


class Connector:
    """The command line every WitBox connector has: --help, --json, `auth status`, `selftest`, and its own commands."""

    def __init__(self, service, title=None, domains=(), auth='none'):
        self.m = {'service': service, 'title': title or service, 'domains': list(domains), 'auth': auth, 'commands': []}
        self.fn = {}
        self._auth = self._selftest = None

    def command(self, name, summary='', mode='read'):
        def deco(fn):
            self.m['commands'].append({'name': name, 'summary': summary, 'mode': 'write' if mode == 'write' else 'read'})
            self.fn[name] = fn
            return fn
        return deco

    def auth_status(self, fn):
        self._auth = fn
        return fn

    def selftest(self, fn):
        self._selftest = fn
        return fn

    def help(self):
        m = self.m
        return '%s — %s connector (auth: %s)\nusage: <program> <command> [arguments] [--json]\n\ncommands:\n%s\n  auth status          is this bot signed in? (exit 0 yes, 3 no)\n  selftest             read-only check that the connector still works\n\nexit codes: 0 ok, 3 sign-in needed, 4 the site/API changed, other = error\n' % (
            m['service'], m['title'], m['auth'], '\n'.join('  %-20s %s%s' % (c['name'], c['summary'], '  [write]' if c['mode'] == 'write' else '') for c in m['commands']))

    def main(self, argv=None):
        argv = [a for a in (sys.argv[1:] if argv is None else argv) if a != '--json']
        if not argv or argv[0] in ('--help', '-h', 'help'):
            print(self.help())
            sys.exit(0)
        if argv[0] == '--manifest':
            out(self.m)
        names = dict(self.fn)
        names['auth status'] = lambda a: (self._auth() if self._auth else None) or {'signed_in': True}
        names['selftest'] = lambda a: (self._selftest() if self._selftest else None) or {'ok': True}
        for n in (2, 1):
            k = ' '.join(argv[:n])
            if len(argv) >= n and k in names:
                try:
                    out(names[k](argv[n:]))
                except SystemExit:
                    raise
                except NoChannel as e:
                    fail('the browser channel is not available (%s)' % e)
                except Exception as e:
                    fail('%s: %s' % (type(e).__name__, e))
        print('unknown command: %s\n\n%s' % (' '.join(argv[:2]), self.help()), file=sys.stderr)
        sys.exit(2)


def main():
    a = sys.argv[1:]
    if a[:1] == ['port']:
        p = channel_port()
        if not p:
            sys.exit(1)
        print(p)
        return
    if a[:1] == ['rpc']:
        try:
            r = rpc(json.load(sys.stdin))
            r.setdefault('ok', 'error' not in r)
        except NoChannel as e:
            r = {'ok': False, 'reason': str(e)}
        except Exception as e:
            r = {'ok': False, 'error': '%s: %s' % (type(e).__name__, str(e)[:400])}
        print(json.dumps(r, ensure_ascii=False))
        return
    print('usage: witbox-cdp port | rpc  (JSON request on stdin)', file=sys.stderr)
    sys.exit(2)


if __name__ == '__main__':
    main()
