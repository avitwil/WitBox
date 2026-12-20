// The one-time connect page of a one-click (Docker) install, e.g. on a VPS: the server's own Tailscale node (NET_MODE=
// builtin) has to be signed in to the owner's tailnet once, and until then nothing of WitBox can be reached at all —
// so for that one step, and only for it, a page is served on a public port.
//
// It opens only when ALL of these hold: the built-in network (NET_MODE=builtin), a setup code chosen by the owner in
// the deploy form (SETUP_CODE, at least 10 characters), and the connect step not finished yet (data/connect.json).
// What protects it:
//   • the Tailscale sign-in link is never sent to the page: whoever opens it first decides which tailnet this server
//     joins, and the first login on that tailnet becomes WitBox's owner (index.mjs ownerSeen) — the link is the whole
//     server, and this page travels over plain HTTP, where anyone on the way can read it. The link is written only to
//     the server's own log and shown by `witbox net` (both need access to the machine); the page says where to read it
//   • nothing is shown before the code
//   • 5 wrong codes lock the page for good; it opens again only with a NEW code (another SETUP_CODE and a restart),
//     which only someone with access to the deploy settings can do. Every wrong code also waits 2 s
//   • the code is exchanged for an HttpOnly, SameSite=Strict cookie for one hour; changes are POSTs with the X-CB
//     header and, from a browser, a matching Origin
//   • only this page and its four calls are served: no bot, chat, file, vault, desktop or websocket, whatever the path
//   • when the owner presses "Done" (or 30 minutes after the server is fully reachable on the tailnet) the step is
//     recorded and the port is closed; it never opens again on this data folder, whatever the settings say
// The page itself is self-contained (no file of the app, no outside script), with a strict content policy.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA, CONFIG, state, save } from './store.mjs';
import * as netw from './net.mjs';

const FILE = path.join(DATA, 'connect.json');
const cfg = (k) => process.env[k] || CONFIG[k] || '';
const MAX_FAILS = 5, SESSION_MS = 60 * 60e3, READY_CLOSE_MS = 30 * 60e3, WRONG_WAIT_MS = 2000, MIN_CODE = 10;
const log = (s) => console.log('[connect] ' + s);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();

let rec = (() => { try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; } })();
const persist = () => { const tmp = FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 }); fs.renameSync(tmp, FILE); };

let server = null, readySince = 0, closeTimer = null, busy = false, shownLink = '';
const sessions = new Map(); // cookie token -> expiry

/** Why the page is not opened, or '' when it is to be opened. */
export function closedBecause(code = cfg('SETUP_CODE')) {
  if (netw.MODE !== 'builtin') return 'not the built-in network';
  if (rec.done) return 'already connected';
  if (!code) return 'no SETUP_CODE';
  if (code.length < MIN_CODE || /^(.)\1*$/.test(code) || /^(change.?me|password|123456|setup.?code|witbox)/i.test(code)) return 'weak code';
  if (rec.lockedFor && rec.lockedFor === sha(code).toString('hex')) return 'locked';
  return '';
}

/** Called once the server listens. Opens the page if (and only if) it is wanted; quietly does nothing otherwise. */
export function start() {
  const code = cfg('SETUP_CODE');
  const why = closedBecause(code);
  if (why === 'weak code') return log(`SETUP_CODE is too weak (at least ${MIN_CODE} characters, not a common word): the connect page is not opened. Choose a better one and restart.`);
  if (why === 'locked') return log('the connect page is locked after too many wrong codes. To open it again, set a NEW SETUP_CODE and restart.');
  if (why) { if (why === 'already connected' && code) log('the connect step is done; the page stays closed (SETUP_CODE can be removed)'); return; }
  if (rec.lockedFor) { delete rec.lockedFor; rec.fails = 0; persist(); } // a new code was set: a fresh start
  const want = sha(code);
  const port = Number(cfg('SETUP_PORT') || 8080), host = cfg('SETUP_BIND') || '0.0.0.0';
  server = http.createServer((req, res) => handle(req, res, want).catch((e) => { log('error: ' + (e?.message || e)); send(res, 500, { error: 'internal' }); }));
  server.headersTimeout = 10000; server.requestTimeout = 15000; server.maxHeadersCount = 40; server.maxConnections = 64;
  server.on('error', (e) => { log(`could not open port ${port}: ${e.message}`); server = null; });
  server.listen(port, host, () => log(`the one-time connect page is open on port ${port}: open http://<this server's address>:${port} and enter your setup code`));
  const tick = setInterval(() => watch(), 2000); tick.unref?.();
}

// once the server is fully reachable on the tailnet the page closes by itself after a while, even if nobody presses "Done"
function watch() {
  if (!server) return;
  const s = netw.status();
  // the sign-in link: to the log only (a new one each time Tailscale hands one out), never to the page
  if (s.state === 'running') shownLink = '';
  else if (s.authUrl && s.authUrl !== shownLink) { shownLink = s.authUrl; log('Tailscale sign-in link (open it in your own browser and sign in; it is shown only here and by "witbox net", never on the connect page): ' + s.authUrl); }
  if (s.state === 'running' && s.httpsReady && state.settings.allowedLogins?.length) { readySince ||= Date.now(); if (Date.now() - readySince > READY_CLOSE_MS) finish('closed by itself 30 minutes after the server became reachable'); }
  else readySince = 0;
}

function finish(why) {
  rec = { done: true, doneAt: Date.now() }; persist(); sessions.clear();
  log('the connect step is done (' + why + '); the page is closed for good');
  clearTimeout(closeTimer); const s = server; server = null;
  if (s) { closeTimer = setTimeout(() => { s.close(); s.closeAllConnections?.(); }, 1500); closeTimer.unref?.(); }
}

const HDR = (nonce) => ({
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
});
function send(res, code, body, extra = {}) {
  if (res.headersSent) return;
  const b = Buffer.from(JSON.stringify(body));
  res.writeHead(code, { ...HDR('x'), 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': b.length, ...extra }); res.end(b);
}
const cookieOf = (req) => (/(?:^|;\s*)wbc=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie || '') || [])[1] || '';
function hasSession(req) {
  const t = cookieOf(req); if (!t) return false;
  const exp = sessions.get(t); if (!exp) return false;
  if (exp < Date.now()) { sessions.delete(t); return false; }
  return true;
}
function body(req, max = 2048) {
  return new Promise((resolve, reject) => { let n = 0; const c = [];
    req.on('data', (d) => { n += d.length; if (n > max) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else c.push(d); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(c).toString('utf8') || '{}')); } catch { reject(Object.assign(new Error('bad json'), { status: 400 })); } });
    req.on('error', reject); });
}
// a change: POST, the X-CB header (a plain form of another site cannot send it), and, from a browser, this page's own origin
function writeOk(req) {
  if (req.method !== 'POST' || req.headers['x-cb'] !== '1') return false;
  const o = req.headers.origin; if (o && o !== 'http://' + req.headers.host && o !== 'https://' + req.headers.host) return false;
  return true;
}

/** What the page needs, and nothing more: that a sign-in link exists, never the link itself (see the top of the file). */
function view() {
  const s = netw.status();
  return { state: s.state, hasLink: !!s.authUrl, waitingApproval: !!s.waitingApproval, error: s.error || '', unreachable: !!s.unreachable,
    owner: s.state === 'running' ? s.ownerLogin || '' : '', dnsName: s.dnsName || '', magicDNS: !!s.magicDNS, httpsOn: (s.certDomains || []).length > 0, httpsReady: !!s.httpsReady,
    url: s.state === 'running' && s.httpsReady && s.dnsName ? 'https://' + s.dnsName : '' };
}

async function handle(req, res, want) {
  if (!server) return send(res, 410, { error: 'closed' });
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/' && (req.method === 'GET' || req.method === 'HEAD')) return page(req, res);
  if (url.pathname === '/api/unlock') {
    if (!writeOk(req)) return send(res, 403, { error: 'forbidden' });
    if (rec.lockedFor) return send(res, 423, { error: 'locked' });
    if (busy) return send(res, 429, { error: 'busy' }); // one guess at a time, each wrong one waits: no fast guessing
    busy = true;
    try {
      const { code } = await body(req);
      const ok = typeof code === 'string' && code.length <= 256 && crypto.timingSafeEqual(sha(code), want);
      if (!ok) {
        await new Promise((r) => setTimeout(r, WRONG_WAIT_MS));
        rec.fails = (rec.fails || 0) + 1;
        if (rec.fails >= MAX_FAILS) { rec.lockedFor = want.toString('hex'); sessions.clear(); log(`${MAX_FAILS} wrong codes: the connect page is locked. To open it again, set a NEW SETUP_CODE and restart.`); }
        else log(`a wrong setup code (${rec.fails} of ${MAX_FAILS})`);
        persist();
        return send(res, rec.lockedFor ? 423 : 401, { error: rec.lockedFor ? 'locked' : 'wrong', left: Math.max(0, MAX_FAILS - rec.fails) });
      }
      if (rec.fails) { rec.fails = 0; persist(); }
      const t = crypto.randomBytes(32).toString('base64url'); sessions.set(t, Date.now() + SESSION_MS);
      log('the setup code was entered; the connect steps are shown');
      return send(res, 200, view(), { 'Set-Cookie': `wbc=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}` });
    } finally { busy = false; }
  }
  if (!url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });
  if (rec.lockedFor) return send(res, 423, { error: 'locked' });
  if (!hasSession(req)) return send(res, 401, { error: 'code' });
  if (url.pathname === '/api/state' && req.method === 'GET') return send(res, 200, view());
  if (url.pathname === '/api/wrong-account') { // signed in with another account: leave that tailnet and start over
    if (!writeOk(req)) return send(res, 403, { error: 'forbidden' });
    state.settings.allowedLogins = []; save();
    await netw.logout(); log('signed out of the tailnet at the owner\'s request (another account); a new sign-in link follows');
    return send(res, 200, view());
  }
  if (url.pathname === '/api/done') {
    if (!writeOk(req)) return send(res, 403, { error: 'forbidden' });
    const v = view(); if (!v.url) return send(res, 409, { error: 'not ready', ...v });
    send(res, 200, { done: true, url: v.url }); finish('the owner pressed Done'); return;
  }
  return send(res, 404, { error: 'not found' });
}

function page(req, res) {
  const nonce = crypto.randomBytes(16).toString('base64');
  const lang = cfg('WITBOX_LANG') === 'en' || (!cfg('WITBOX_LANG') && !/^he|,\s*he/i.test(req.headers['accept-language'] || '')) ? 'en' : 'he';
  const html = HTML.replaceAll('%NONCE%', nonce).replace('%LANG%', lang);
  const b = Buffer.from(html);
  res.writeHead(200, { ...HDR(nonce), 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': b.length });
  res.end(req.method === 'HEAD' ? undefined : b);
}

const HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>WitBox · Connect</title>
<style nonce="%NONCE%">
:root{--bg:#f6f4f1;--card:#fff;--fg:#1d1b1a;--mut:#6b6560;--acc:#d97757;--ok:#2e8b57;--bad:#c0392b;--line:#e6e1dc}
@media (prefers-color-scheme:dark){:root{--bg:#141213;--card:#1e1b1c;--fg:#f1ede9;--mut:#a39c96;--line:#332e2c}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Arial,sans-serif}
main{max-width:620px;margin:0 auto;padding:28px 16px 60px}h1{font-size:26px;margin:0 0 4px}h2{font-size:19px;margin:0 0 8px}
.sub{color:var(--mut);margin:0 0 22px}.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px;margin:0 0 14px}
.steps{display:flex;gap:6px;margin:0 0 18px}.steps i{flex:1;height:5px;border-radius:3px;background:var(--line)}.steps i.on{background:var(--acc)}
input{width:100%;font:inherit;padding:12px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--fg)}
button,a.btn{display:inline-block;font:inherit;font-weight:600;padding:11px 18px;border-radius:10px;border:0;background:var(--acc);color:#fff;cursor:pointer;text-decoration:none;margin-top:10px}
button.sec,a.sec{background:transparent;color:var(--fg);border:1px solid var(--line)}button:disabled{opacity:.5;cursor:default}
.two{display:grid;grid-template-columns:1fr 1fr;gap:12px}@media (max-width:520px){.two{grid-template-columns:1fr}}
.opt{border:1px solid var(--line);border-radius:12px;padding:14px}.opt p{margin:6px 0 0;color:var(--mut);font-size:14px}
.chk{list-style:none;padding:0;margin:10px 0}.chk li{padding:6px 0}.chk b{display:inline-block;width:1.6em}.y{color:var(--ok)}.n{color:var(--mut)}
.err{color:var(--bad)}.mut{color:var(--mut);font-size:14px}code{background:var(--bg);padding:2px 6px;border-radius:6px;word-break:break-all}
.lang{float:inline-end;background:none;border:1px solid var(--line);color:var(--fg);padding:4px 10px;margin:0;font-weight:500}
.hide{display:none}.gap{margin-top:22px}
</style></head><body><main>
<button class="lang" id="lang"></button>
<h1>WitBox</h1><p class="sub" id="sub"></p>
<div class="steps" id="steps"><i></i><i></i><i></i><i></i></div>
<section id="v-code" class="card hide"><h2 id="t-code"></h2><p id="p-code"></p>
 <input id="code" type="password" autocomplete="off" autofocus><div><button id="go"></button></div><p id="code-err" class="err"></p></section>
<section id="v-sign" class="card hide"><h2 id="t-sign"></h2><p id="p-sign"></p>
 <div class="opt hide" id="o-link"><b id="o-link-t"></b><p id="o-link-p"></p><p><code dir="ltr">docker exec witbox witbox net</code></p><p id="o-link-log"></p></div>
 <p id="o-acct" class="mut"></p>
 <p id="sign-wait" class="mut"></p><p id="sign-err" class="err"></p></section>
<section id="v-dns" class="card hide"><h2 id="t-dns"></h2><p id="who"></p><p id="p-dns"></p>
 <a class="btn" href="https://login.tailscale.com/admin/dns" target="_blank" rel="noopener noreferrer" id="a-dns"></a>
 <ul class="chk"><li id="c-magic"></li><li id="c-https"></li><li id="c-cert"></li></ul><p id="dns-err" class="err"></p>
 <button class="sec" id="wrong"></button></section>
<section id="v-apps" class="card hide"><h2 id="t-apps"></h2><p id="p-apps"></p>
 <a class="btn sec" href="https://tailscale.com/download" target="_blank" rel="noopener noreferrer" id="a-apps"></a>
 <h2 id="t-addr" class="gap"></h2><p id="p-addr"></p><p><code id="addr"></code></p>
 <button id="done"></button><p id="done-err" class="err"></p></section>
<section id="v-fin" class="card hide"><h2 id="t-fin"></h2><p id="p-fin"></p><p><a class="btn" id="a-fin"></a></p></section>
<section id="v-lock" class="card hide"><h2 id="t-lock"></h2><p id="p-lock"></p></section>
</main><script nonce="%NONCE%">
const T={he:{dir:'rtl',other:'English',sub:'חיבור השרת לרשת הפרטית שלך — פעם אחת בלבד',
code:'קוד ההגדרה',pcode:'הקוד שבחרת בטופס ההתקנה (SETUP_CODE). בלעדיו הדף לא מציג כלום.',go:'המשך',wrong:'קוד שגוי. נותרו ניסיונות: ',
sign:'חיבור לחשבון Tailscale',psign:'השרת יצטרף לרשת הפרטית שלך ב-Tailscale. רק מכשירים ברשת הזאת יוכלו להגיע אליו — אין לו שום פורט פתוח לאינטרנט.',
linkt:'קישור ההתחברות נמצא בשרת עצמו',linkp:'מי שפותח את הקישור ראשון קובע לאיזו רשת השרת מצטרף, והדף הזה לא מוצפן. לכן הקישור לא מוצג כאן. הרץ בטרמינל של השרת:',
linklog:'או קרא אותו ביומן של הקונטיינר (בלוח בקרה של Docker: Logs), בשורה "Tailscale sign-in link". פתח את הקישור בדפדפן שלך.',
acct:'יש לך חשבון Tailscale? התחבר עם אותו חשבון (Google, Microsoft, GitHub, Apple…). אין לך? בחר שם ספק כניסה: בכניסה הראשונה Tailscale יוצרת לך חשבון ורשת חדשים, בחינם.',
wait:'הדף מתעדכן לבד אחרי ההתחברות. WitBox לא רואה את הסיסמה שלך — ההתחברות כולה באתר של Tailscale.',
link:'מחכה לקישור ההתחברות מ-Tailscale…',appr:'השרת מחכה לאישור בניהול של Tailscale: Machines ← אשר את המכשיר witbox.',
dns:'הפעלת MagicDNS ו-HTTPS',who:'מחובר לחשבון: ',pdns:'פעם אחת ברשת: פתח את דף ה-DNS של Tailscale, ודא ש-MagicDNS מופעל ולחץ על "Enable HTTPS". בלי זה הדפדפן והאפליקציות לא יתחברו (מיקרופון, התראות).',
adns:'פתח את דף ה-DNS',magic:'MagicDNS מופעל',https:'HTTPS מופעל ברשת',cert:'התעודה של השרת מוכנה (עד דקה אחרי ההפעלה)',
wrongb:'זה לא החשבון שלי — התחבר מחדש',wrongq:'לנתק את השרת מהחשבון הזה ולהתחבר עם חשבון אחר?',
apps:'התקנת Tailscale במכשירים שלך',papps:'בטלפון ובמחשב שמהם תשתמש ב-WitBox: התקן את Tailscale והתחבר עם אותו חשבון בדיוק. בלי זה הכתובת של השרת לא תיפתח.',aapps:'הורדת Tailscale',
addr:'הכתובת של WitBox',paddr:'פתח אותה ממכשיר שמחובר לרשת. בכניסה הראשונה ממשיכים באשף ההגדרה.',doneb:'סיימתי — סגור את הדף הזה לתמיד',
notready:'עדיין לא מוכן.',fin:'השרת מחובר',pfin:'דף החיבור נסגר לתמיד. מעכשיו WitBox זמין רק ברשת הפרטית שלך:',afin:'פתח את WitBox',
lock:'הדף נעול',plock:'הוזנו יותר מדי קודים שגויים. כדי לפתוח אותו שוב, קבע SETUP_CODE חדש בהגדרות ההתקנה והפעל מחדש את הקונטיינר.',
closed:'דף החיבור כבר נסגר.',neterr:'שגיאה: '},
en:{dir:'ltr',other:'עברית',sub:'Connect the server to your private network, once',
code:'Setup code',pcode:'The code you chose in the deploy form (SETUP_CODE). Without it this page shows nothing.',go:'Continue',wrong:'Wrong code. Tries left: ',
sign:'Connect to Tailscale',psign:'The server joins your private Tailscale network. Only devices on that network can reach it: it has no port open to the internet.',
linkt:'The sign-in link is on the server itself',linkp:'Whoever opens the link first decides which network the server joins, and this page is not encrypted. So the link is not shown here. Run in the server\\'s terminal:',
linklog:'Or read it in the container\\'s log (in a Docker control panel: Logs), on the line "Tailscale sign-in link". Open the link in your own browser.',
acct:'Have a Tailscale account? Sign in with the same account (Google, Microsoft, GitHub, Apple…). No account? Pick a sign-in provider there: on the first sign-in Tailscale creates a new account and network for you, free.',
wait:'This page updates by itself after you sign in. WitBox never sees your password: the whole sign-in happens on Tailscale\\'s site.',
link:'Waiting for the sign-in link from Tailscale…',appr:'The server waits for approval in the Tailscale admin console: Machines → approve the witbox device.',
dns:'Turn on MagicDNS and HTTPS',who:'Connected to the account: ',pdns:'Once per network: open Tailscale\\'s DNS page, make sure MagicDNS is on and press "Enable HTTPS". Without it browsers and the apps cannot connect (microphone, notifications).',
adns:'Open the DNS page',magic:'MagicDNS is on',https:'HTTPS is on for the network',cert:'The server\\'s certificate is ready (up to a minute after turning it on)',
wrongb:'This is not my account: sign in again',wrongq:'Disconnect the server from this account and sign in with another one?',
apps:'Install Tailscale on your devices',papps:'On the phone and computer you will use WitBox from: install Tailscale and sign in with exactly the same account. Without it the server\\'s address will not open.',aapps:'Download Tailscale',
addr:'WitBox\\'s address',paddr:'Open it from a device on your network. On the first visit the setup wizard continues.',doneb:'Done: close this page for good',
notready:'Not ready yet.',fin:'The server is connected',pfin:'This connect page is closed for good. From now on WitBox is reachable only on your private network:',afin:'Open WitBox',
lock:'This page is locked',plock:'Too many wrong codes were entered. To open it again, set a new SETUP_CODE in the deploy settings and restart the container.',
closed:'The connect page is already closed.',neterr:'Error: '}};
let L=document.documentElement.lang='%LANG%',S=null,timer=0;const $=id=>document.getElementById(id);
const api=(p,b)=>fetch(p,b===undefined?{credentials:'same-origin'}:{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-CB':'1'},body:JSON.stringify(b)}).then(async r=>({status:r.status,j:await r.json().catch(()=>({}))}));
function txt(){const t=T[L];document.documentElement.dir=t.dir;document.documentElement.lang=L;$('lang').textContent=t.other;$('sub').textContent=t.sub;
for(const[k,id]of[['code','t-code'],['pcode','p-code'],['go','go'],['sign','t-sign'],['psign','p-sign'],['linkt','o-link-t'],['linkp','o-link-p'],['linklog','o-link-log'],['acct','o-acct'],['dns','t-dns'],['pdns','p-dns'],['adns','a-dns'],['wrongb','wrong'],['apps','t-apps'],['papps','p-apps'],['aapps','a-apps'],['addr','t-addr'],['paddr','p-addr'],['doneb','done'],['fin','t-fin'],['pfin','p-fin'],['afin','a-fin'],['lock','t-lock'],['plock','p-lock']])$(id).textContent=t[k];draw();}
function show(v,step){for(const s of['code','sign','dns','apps','fin','lock'])$('v-'+s).classList.toggle('hide',s!==v);[...$('steps').children].forEach((e,i)=>e.classList.toggle('on',i<step));}
function draw(){const t=T[L];if(!S)return;if(S.lock)return show('lock',0);if(S.fin)return show('fin',4);if(!S.in)return show('code',0);
 const s=S.v;if(s.state!=='running'){show('sign',1);const has=!!s.hasLink;for(const a of['o-link','o-acct'])$(a).classList.toggle('hide',!has||!!s.waitingApproval);
  $('sign-wait').textContent=s.waitingApproval?t.appr:has?t.wait:t.link;$('sign-err').textContent=s.error?t.neterr+s.error:'';return;}
 if(!s.url){show('dns',2);$('who').textContent=t.who+(s.owner||'?')+(s.dnsName?' · '+s.dnsName:'');
  const c=(id,ok,l)=>{$(id).innerHTML='';const b=document.createElement('b');b.className=ok?'y':'n';b.textContent=ok?'✓':'○';$(id).append(b,document.createTextNode(l));};
  c('c-magic',s.magicDNS,t.magic);c('c-https',s.httpsOn,t.https);c('c-cert',s.httpsReady,t.cert);$('dns-err').textContent=s.error&&s.magicDNS&&s.httpsOn?t.neterr+s.error:'';return;}
 show('apps',3);$('addr').textContent=s.url;}
async function poll(){clearTimeout(timer);const r=await api('/api/state').catch(()=>null);if(r){if(r.status===200){S={in:true,v:r.j};}else if(r.status===410){S={fin:true};}else if(r.status===423){S={lock:true};}else if(r.status===401&&!(S&&S.in)){S={in:false};}else if(r.status===401){S={in:false};}}draw();if(!(S&&S.fin))timer=setTimeout(poll,2500);}
$('go').onclick=async()=>{const t=T[L];$('go').disabled=true;$('code-err').textContent='';const r=await api('/api/unlock',{code:$('code').value}).catch(()=>null);$('go').disabled=false;
 if(!r)return;if(r.status===200){S={in:true,v:r.j};$('code').value='';draw();poll();}else if(r.status===423){S={lock:true};draw();}else if(r.status===401){$('code-err').textContent=t.wrong+r.j.left;}else if(r.status===410){S={fin:true};draw();}else $('code-err').textContent=t.neterr+(r.j.error||r.status);};
$('code').onkeydown=e=>{if(e.key==='Enter')$('go').click();};
$('wrong').onclick=async()=>{if(!confirm(T[L].wrongq))return;const r=await api('/api/wrong-account',{});if(r.status===200){S.v=r.j;draw();}};
$('done').onclick=async()=>{const r=await api('/api/done',{});if(r.status===200){S={fin:true};$('a-fin').href=r.j.url;$('a-fin').textContent=T[L].afin+' · '+r.j.url;draw();}else $('done-err').textContent=T[L].notready;};
$('lang').onclick=()=>{L=L==='he'?'en':'he';txt();};
S={in:false};txt();poll();
</script></body></html>`;
