#!/usr/bin/env python3
"""witbox — the helper on a WitBox bot's computer for its own browser and its own connectors.

It talks to the bot's Chrome (profile ~/.witbox/chrome) over Chrome's debugging channel, which is private to this
bot: with containers the loopback interface belongs to this bot's computer alone; on the shared machine a firewall
rule lets only this Linux user reach its port (see vm/pc-setup.sh), and this file refuses a port that another user
listens on. Nothing here reads cookies or saved passwords out of the profile.

A page into which the WitBox server typed a secret (a vault password, a value from the secure form) "holds" it until
the form is submitted: the server leaves a marker in a private script world of that page, and while it is there this
helper refuses every request that would return or script the page's content (text, eval, fill, raw DevTools calls)
unless the request carries the server's own key for that marker. This stops a bot from reading the value back by
accident or in passing; it is not a wall against a bot that sets out to attack its own browser.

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
        """(context id, {'h', 'n'}) when this page holds a typed secret, else (None, None). A marker whose fields are gone or empty is removed."""
        try:
            for x in self.contexts(session):
                if x.get('name') == HOLD_WORLD and (x.get('auxData') or {}).get('type') == 'isolated':
                    try:
                        v = self.evaluate(session, _JS_HOLD, x['id'], timeout=5)
                    except Exception:
                        continue
                    if v and v.get('n'):
                        return x['id'], v
        except Exception:
            pass
        return None, None

    def hold_world(self, session):
        ctx, _ = self.hold(session)
        if ctx:
            return ctx
        fid = self.call('Page.getFrameTree', session=session)['frameTree']['frame']['id']
        return self.call('Page.createIsolatedWorld', {'frameId': fid, 'worldName': HOLD_WORLD}, session)['executionContextId']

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
_JS_HOLD = '''(() => { const H = globalThis.__hold; if (!H) return null; H.els = H.els.filter(e => e && e.isConnected && String(("value" in e ? e.value : e.textContent) || "") !== ""); if (!H.els.length) { delete globalThis.__hold; return null; } return {h: H.h, n: H.els.length}; })()'''
_JS_HOLD_ADD = '''(h => { const H = globalThis.__hold || (globalThis.__hold = {els: []}); H.h = h; const e = document.activeElement; if (e && e !== document.body && !H.els.includes(e)) H.els.push(e); return H.els.length; })(%s)'''
_JS_HOLD_WIPE = '''(() => { const H = globalThis.__hold; if (!H) return 0; let n = 0; for (const e of H.els) { try { if ("value" in e) { const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value"); if (d && d.set) d.set.call(e, ""); else e.value = ""; } else e.textContent = ""; e.dispatchEvent(new Event("input", {bubbles: true})); e.dispatchEvent(new Event("change", {bubbles: true})); n++; } catch (_) {} } delete globalThis.__hold; return n; })()'''
_JS_CAN_ENTER = '''(() => { const e = document.activeElement; return !!e && e.tagName === "INPUT"; })()'''


def _may(req, info):
    """Is this request the server's own, for a page that holds a secret? (it carries the key whose hash the marker keeps)"""
    a = req.get('auth')
    return bool(a) and isinstance(a, str) and hashlib.sha256(a.encode()).hexdigest() == info.get('h')


def held_page(c, req=None, only=None):
    """The first open page that holds a typed secret and that this request has no key for -> its target id, else None."""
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


def _hide(text, secrets):
    for v in sorted(set(secrets), key=len, reverse=True):
        text = text.replace(v, '[hidden]')
    return text


def _key(c, s, key, code, vk):
    for typ in ('keyDown', 'keyUp'):
        c.call('Input.dispatchKeyEvent', {'type': typ, 'key': key, 'code': code, 'windowsVirtualKeyCode': vk, 'nativeVirtualKeyCode': vk}, s)


def _settle(c, s, tid, hctx, hold):
    """After a secret was typed: submit the form if asked, wait for the page to move on, and otherwise take the value back.
    -> {'hold': 'navigated' | 'cleared' | 'wiped' | 'kept', 'submitted': bool}"""
    submit, sent = hold.get('submit'), False
    url0 = next((p['url'] for p in c.pages() if p['targetId'] == tid), '')
    try:
        if isinstance(submit, str) and submit:
            r = c.evaluate(s, _JS_EL % json.dumps(submit), c.world(s))
            if r and r['w'] and r['h']:
                for typ in ('mousePressed', 'mouseReleased'):
                    c.call('Input.dispatchMouseEvent', {'type': typ, 'x': r['x'], 'y': r['y'], 'button': 'left', 'clickCount': 1}, s)
                sent = True
        elif submit and c.evaluate(s, _JS_CAN_ENTER, c.world(s), timeout=5):
            for typ in ('keyDown', 'keyUp'):
                c.call('Input.dispatchKeyEvent', {'type': typ, 'key': 'Enter', 'code': 'Enter', 'windowsVirtualKeyCode': 13, 'nativeVirtualKeyCode': 13, **({'text': '\r'} if typ == 'keyDown' else {})}, s)
            sent = True
    except Exception:
        pass
    end = time.time() + (float(hold.get('wait', 8)) if sent else 0)
    while True:
        gone = None
        try:
            if next((p['url'] for p in c.pages() if p['targetId'] == tid), None) != url0:
                gone = 'navigated'
            elif not c.evaluate(s, _JS_HOLD, hctx, timeout=5):
                gone = 'cleared'
        except Exception:
            gone = 'navigated'                           # the marker's world went with the page
        if gone:
            return {'hold': gone, 'submitted': sent}
        if time.time() >= end:
            break
        time.sleep(0.25)
    if hold.get('keep'):
        return {'hold': 'kept', 'submitted': sent}
    try:
        c.evaluate(s, _JS_HOLD_WIPE, hctx, timeout=5)
    except Exception:
        pass
    return {'hold': 'wiped', 'submitted': sent}


def rpc(req):
    """One request of the WitBox server or of the bot's browser tool -> a JSON-able answer."""
    op = req.get('op')
    with CDP(timeout=req.get('timeout', 30)) as c:
        if op == 'cdp':                                  # raw call, for the server
            if held_page(c, req):
                return {'error': HELD, 'held': True}
            s = c.attach(req['target']) if req.get('target') else None
            return {'result': c.call(req['method'], req.get('params'), s)}
        if op == 'tabs':
            return {'tabs': c.state()}
        if op == 'info':                                 # the tab that holds the keyboard focus, if exactly one does
            st = c.state()
            f = [t for t in st if t['focused']]
            out = {'tabs': len(st), 'focused': f[0] if len(f) == 1 else None}
            if out['focused']:
                out['held'] = bool(held_page(c, None, f[0]['id']))
            if req.get('probe') and out['focused']:      # is a password field showing? (a sign-in page)
                s = c.attach(f[0]['id'])
                out['password_field'] = bool(c.evaluate(s, '!![...document.querySelectorAll("input[type=password]")].find(e => e.offsetParent !== null)', c.world(s), timeout=5))
            return out
        if op == 'google':                               # is a Google account signed in in this profile? never returns a cookie
            ck = c.call('Storage.getCookies').get('cookies', [])
            signed = any(k['name'] in ('SID', '__Secure-1PSID') and k['domain'].endswith('google.com') and k.get('value') for k in ck)
            emails = []
            if signed and req.get('emails'):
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
        t = c.current(req.get('target'))
        s = c.attach(t['id'])
        w = c.world(s)
        hctx, hinfo = c.hold(s)
        mine = bool(hinfo) and _may(req, hinfo)
        if op == 'held':                                 # does this tab still hold a typed secret?
            return {'held': bool(hinfo), 'id': t['id'], 'url': t['url']}
        if op == 'release':                              # the server takes back what it typed: the fields are emptied, the marker goes
            if hinfo and not mine:
                return {'error': HELD, 'held': True}
            return {'released': 'wiped' if hinfo else 'none', 'fields': c.evaluate(s, _JS_HOLD_WIPE, hctx, timeout=5) if hinfo else 0}
        if op == 'type':                                 # the server types values the model never sees (vault, the secure form)
            if req.get('expect') and t['id'] != req['expect']:
                return {'error': 'the tab changed'}
            hold = req.get('hold') or None               # {'h': sha256 of the server's key, 'secret': [field numbers], 'submit': true | selector, 'wait': seconds, 'keep': bool}
            if hinfo and hold and not mine:
                return {'error': 'the page already holds a typed value from before; reload the page and click the field again', 'held': True}
            done, marked = 0, False
            for i, f in enumerate(req['fields']):
                if f.get('selector'):
                    if not c.evaluate(s, _JS_FOCUS % json.dumps(f['selector']), w):
                        return {'error': 'field %d: nothing matches its selector' % (i + 1), 'typed': done}
                elif i:
                    _key(c, s, 'Tab', 'Tab', 9)
                    time.sleep(0.15)
                elif not c.evaluate(s, _JS_FOCUS % 'null', w):
                    return {'error': 'no field is focused on the page', 'typed': done}
                if hold and i in (hold.get('secret') or []):     # marked BEFORE the value is in the page
                    hctx = hctx or c.hold_world(s)
                    c.evaluate(s, _JS_HOLD_ADD % json.dumps(hold['h']), hctx, timeout=5)
                    marked = True
                c.call('Input.insertText', {'text': f['value']}, s)
                done += 1
                time.sleep(0.1)
            out = {'typed': done, 'id': t['id']}
            if marked:
                out.update(_settle(c, s, t['id'], hctx, hold))
            now = next((p for p in c.pages() if p['targetId'] == t['id']), {})
            out['url'] = now.get('url', '')
            return out
        if hinfo and not mine and op in ('text', 'fill', 'eval'):
            return {'error': HELD, 'held': True}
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
            if c.hold(s)[1]:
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
