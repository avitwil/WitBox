// WitBox server. Listens on 127.0.0.1 only; exposed to the tailnet exclusively through `tailscale serve`.
import './lock.mjs'; // first: the data folder is this server's before anything reads it
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { WebSocketServer } from 'ws';
import { ROOT, DATA, SHARED_DIR, BRAIN, SKILLS_DIR, memFile, state, save, saveNow, bus, emit, uid, plainKey, botDir, getBot, createBot, publicBot, messages, clearMessages, MODELS, EFFORTS, inside, realOf, shareDir, botFile, botSlug, hooks as storeHooks, tz, noteRename } from './store.mjs';
import * as safe from './safe.mjs';
import { V, pick, bad } from './validate.mjs';
import { safeFetch, assertNotLinkLocal } from './safefetch.mjs';
safe.install(); // from here on a stray exception is logged and counted, not fatal (after start-up)
import * as vm from './pc.mjs';
import * as agent from './agent.mjs';
import * as routines from './routines.mjs';
import * as devices from './devices.mjs';
import * as access from './access.mjs';
import * as vault from './vault.mjs';
import * as browser from './browser.mjs';
import * as connectors from './connectors.mjs';
const googleBusy = new Set(); // bots whose owner is signing in to Google on their computer right now
import * as learn from './learn.mjs';
import * as dash from './dashboard.mjs';
import * as mobile from './mobile.mjs';
import * as mskills from './model-skills.mjs';
import * as mratings from './model-ratings.mjs';
import * as addons from './addons.mjs';
import * as desk from './desk.mjs';
import * as update from './update.mjs';
import * as claudeauth from './claudeauth.mjs';
import * as claudemodels from './claudemodels.mjs';
import * as providers from './providers/store.mjs';
import * as limits from './limits.mjs';
import * as netw from './net.mjs';
import * as firstconnect from './firstconnect.mjs';
import * as setup from './setup.mjs';
import * as persist from './persist.mjs';
import * as mypc from './mypc.mjs';
import * as live from './live.mjs';
import * as stream from './stream.mjs';
import * as meshlink from './meshlink.mjs';
import * as bugs from './bugs.mjs'; // before the add-ons load: an add-on that fails to load is an incident
import { inRecovery, STATE_PATH, validState } from './store.mjs';
import { openChecked, writeChecked } from './engine/filegate.mjs';

await addons.loadAddons();
try { providers.migrate(); } catch (e) { console.error('provider migration failed:', e.message); } // local models and the OpenAI add-on's key become connections

const VERSION = (() => { try { return fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim(); } catch { return 'dev'; } })();
const WEB = path.join(ROOT, 'web');
const DOWNLOADS = path.join(ROOT, 'downloads');
const NOVNC = [path.join(ROOT, 'vendor/novnc'), '/usr/share/novnc', '/usr/share/webapps/novnc', '/usr/share/noVNC'].find((d) => fs.existsSync(path.join(d, 'core/rfb.js'))) || '/usr/share/novnc';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.apk': 'application/vnd.android.package-archive', '.exe': 'application/vnd.microsoft.portable-executable', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.webmanifest': 'application/manifest+json', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.webm': 'video/webm', '.wav': 'audio/wav' };

const json = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(b); };
// What a client says it can read, compressed (an Accept-Encoding header; q=0 means no).
const accepts = (ae, enc) => new RegExp('(^|,)\\s*' + enc + '\\s*(;\\s*q=(1|0?\\.[1-9]\\d*)[^,]*)?\\s*(,|$)', 'i').test(String(ae || ''));
// The app's own files, compressed once per version of the file and kept in memory (never a bot's file, never a part of a file).
const TEXTY = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.map', '.webmanifest']);
const packed = new Map(); let packedBytes = 0; // file|size|mtime|encoding -> Buffer (or a promise of it)
function pack(file, st, enc) {
  const key = file + '|' + st.size + '|' + st.mtimeMs + '|' + enc; let v = packed.get(key);
  if (!v) {
    v = fs.promises.readFile(file).then((buf) => new Promise((ok, no) => (enc === 'br' ? zlib.brotliCompress(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 7, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } }, (e, z) => (e ? no(e) : ok(z))) : zlib.gzip(buf, { level: 7 }, (e, z) => (e ? no(e) : ok(z))))))
      .then((z) => { packed.set(key, z); packedBytes += z.length; if (packedBytes > 40e6) { packed.clear(); packedBytes = 0; } return z; }, (e) => { packed.delete(key); throw e; });
    packed.set(key, v);
  }
  return Promise.resolve(v); // the cache holds the finished copy itself once it is made
}
// A page made per request (a dashboard widget: ~115 KB, most of it the same UI runtime every time): compressed, and the
// last few results kept by content, since a dashboard asks for the same pages again and again.
const packedPages = new Map();
function packPage(text, enc) {
  const key = crypto.createHash('sha1').update(text).digest('hex') + enc; let v = packedPages.get(key);
  if (!v) {
    v = new Promise((ok, no) => (enc === 'br' ? zlib.brotliCompress(text, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }, (e, z) => (e ? no(e) : ok(z))) : zlib.gzip(text, { level: 6 }, (e, z) => (e ? no(e) : ok(z)))));
    v.catch(() => packedPages.delete(key));
    packedPages.set(key, v); if (packedPages.size > 32) packedPages.delete(packedPages.keys().next().value);
  }
  return v;
}
// over the limit: the rest of the body is read and thrown away, so the client still gets its answer (413) instead of a broken connection
const readBody = (req, limit = 200 * 1024 * 1024) => new Promise((resolve, reject) => { const chunks = []; let n = 0, over = false; req.on('data', (c) => { n += c.length; if (over) return; if (n > limit) { over = true; chunks.length = 0; reject(Object.assign(new Error('the request body is too large'), { status: 413 })); } else chunks.push(c); }); req.on('end', () => { if (!over) resolve(Buffer.concat(chunks)); }); req.on('error', reject); });
// A JSON body: an object, of a sane size. Anything else is the client's mistake (400/413), said in plain words.
const readJson = async (req, limit = 2 * 1024 * 1024) => {
  const b = await readBody(req, limit);
  if (!b.length) return {};
  let j; try { j = JSON.parse(b.toString()); } catch { throw bad('the request body is not valid JSON'); }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw bad('the request body must be a JSON object');
  return j;
};

// ---- serving files -----------------------------------------------------------------------------------------------------
// Two kinds of bytes leave this server. Our own (the app, its assets, the desktop viewer, the downloads) are served as
// what they are. Everything a bot or a user put there (`untrusted`: workspace files, uploads) is NEVER active content
// in the app's origin — a page from this origin can call the whole API:
//   · a known inert type (pictures, sound, video, PDF, plain text) may be shown in place; text is always text/plain;
//   · HTML and SVG, when a preview is asked for (inline), are sent with a sandbox policy: the browser gives the page an
//     origin of its own, runs no script in it and lets it load nothing from the network;
//   · anything else is a download.
// Every response says nosniff, so a browser never second-guesses the type.
const INERT = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.webm': 'video/webm', '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.csv': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8', '.json': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf' }; // a style sheet or a font is never a page or a script
const PREVIEW = { '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.svg': 'image/svg+xml' };
// A page a bot wrote (an artifact), shown in its own sandbox. It may bring in the libraries it is built from (scripts,
// their style sheets and fonts) from the public library CDNs only, and nothing else
// from outside: no picture, style sheet, font or media of another site, since the address of such a request is itself a
// way out (<img src="https://x/?d=…"> sends as it is drawn). Its script cannot make requests of its own (fetch, XHR,
// sockets, beacons) and its forms cannot post anywhere: what the page shows must not be a way to send the owner's data out.
const ARTIFACT_LIBS = 'https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com';
const ARTIFACT_CSP = `sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: data: ${ARTIFACT_LIBS}; style-src 'unsafe-inline' ${ARTIFACT_LIBS}; img-src data: blob:; font-src data: ${ARTIFACT_LIBS}; media-src data: blob:; worker-src blob:; connect-src 'none'; form-action 'none'; base-uri 'none'`;
// A diagram (artifact type "mermaid") is drawn by the copy of Mermaid that is part of WitBox (server/vendor, version and
// hash in its README), written into the diagram's own sandboxed page: nothing is asked of another site, so the page's
// policy allows no outside address at all.
const MERMAID_CSP = "sandbox allow-scripts allow-popups allow-downloads; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";
let mermaidLib; // the library's text; '' when this install has no usable copy (the panel then shows the diagram's source)
function mermaidJs() {
  if (mermaidLib === undefined) { try { const t = fs.readFileSync(path.join(import.meta.dirname, 'vendor', 'mermaid.min.js'), 'utf8'); mermaidLib = /<\/?script/i.test(t) ? '' : t; } catch { mermaidLib = ''; } } // a text that could close its own <script> is never written into a page
  return mermaidLib;
}
const SANDBOX_CSP = "sandbox; default-src 'none'; img-src data: blob:; media-src data: blob:; style-src 'unsafe-inline'";
// An HTML report opened through the bot's view route (/api/bots/<id>/view/<path>) may also load its own pictures, style
// sheets, fonts and media from that bot's folder — through that route only (a CSP source path that ends in "/" matches
// by prefix; the browser resolves "../" before it is checked, and the route itself never leaves the bot's folder).
// Still no script, no form, no frame, no connection, and an origin of its own (sandbox without allow-same-origin).
function previewCsp(req, botId) {
  const host = String(req?.headers.host || '');
  if (!/^(?:[\w.-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i.test(host)) return SANDBOX_CSP;
  const src = `${req.socket?.encrypted || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${host}/api/bots/${encodeURIComponent(botId)}/view/`;
  return `sandbox; default-src 'none'; style-src ${src} 'unsafe-inline'; img-src ${src} data: blob:; font-src ${src}; media-src ${src} data: blob:; form-action 'none'; base-uri 'none'`;
}
function sendFile(res, file, { download, req, untrusted = false, csp = null, previewFor = null } = {}) {
  // A bot's file (untrusted) lies in a folder the bot's computer can write: it is opened exactly where it was checked
  // (engine/filegate.mjs — a link swapped in meanwhile is refused), and the open descriptor is what is sent.
  let st, fd = null;
  try { if (untrusted) { fd = openChecked(file); st = fs.fstatSync(fd); } else st = fs.statSync(file); } catch { if (fd != null) fs.closeSync(fd); res.writeHead(404); return res.end('not found'); }
  if (st.isDirectory() || (untrusted && !st.isFile())) { if (fd != null) fs.closeSync(fd); res.writeHead(404); return res.end('not found'); }
  const stream = (o = {}) => (fd != null ? fs.createReadStream(null, { fd, ...o }) : fs.createReadStream(file, o));
  const ext = path.extname(file).toLowerCase();
  const h = { 'content-type': MIME[ext] || 'application/octet-stream', 'content-length': st.size, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' };
  // The app's own files carry a validator: the browser still asks every time (no-cache: an update shows at once), and
  // is answered "not changed" without the body when it already holds this version.
  const own = !untrusted && !download && !!req;
  if (own) { h.etag = `W/"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`; h['last-modified'] = new Date(st.mtimeMs).toUTCString(); }
  if (untrusted) {
    h['cache-control'] = 'private, no-cache';
    if (INERT[ext]) { h['content-type'] = INERT[ext]; if (ext !== '.pdf') h['content-security-policy'] = SANDBOX_CSP; }
    else if (PREVIEW[ext] && !download) { h['content-type'] = PREVIEW[ext]; h['content-security-policy'] = previewFor && ext !== '.svg' ? previewCsp(req, previewFor) : SANDBOX_CSP; }
    else { h['content-type'] = 'application/octet-stream'; download = true; }
  } else if (csp) h['content-security-policy'] = csp;
  if (download) h['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`;
  const rg = /^bytes=(\d*)-(\d*)$/.exec(req?.headers.range || ''); // byte ranges: needed by Safari/iOS to play video
  h['accept-ranges'] = 'bytes';
  if (rg && (rg[1] || rg[2])) {
    const start = rg[1] ? Number(rg[1]) : Math.max(0, st.size - Number(rg[2])), end = rg[1] && rg[2] ? Math.min(Number(rg[2]), st.size - 1) : st.size - 1;
    if (start > end || start >= st.size) { if (fd != null) fs.closeSync(fd); res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
    h['content-length'] = end - start + 1; h['content-range'] = `bytes ${start}-${end}/${st.size}`;
    res.writeHead(206, h); return stream({ start, end }).pipe(res);
  }
  if (own) {
    const csp = h['content-security-policy'];
    if (String(req.headers['if-none-match'] || '').split(',').some((t) => t.trim() === h.etag)) { res.writeHead(304, { etag: h.etag, 'last-modified': h['last-modified'], 'cache-control': h['cache-control'], ...(csp ? { 'content-security-policy': csp } : {}), ...(TEXTY.has(ext) ? { vary: 'Accept-Encoding' } : {}) }); return res.end(); }
    const enc = TEXTY.has(ext) && st.size > 1024 && st.size < 8e6 ? (accepts(req.headers['accept-encoding'], 'br') ? 'br' : accepts(req.headers['accept-encoding'], 'gzip') ? 'gzip' : '') : '';
    if (TEXTY.has(ext)) h.vary = 'Accept-Encoding';
    if (enc) {
      delete h['accept-ranges'];
      return void pack(file, st, enc).then((z) => { res.writeHead(200, { ...h, 'content-encoding': enc, 'content-length': z.length }); res.end(req.method === 'HEAD' ? undefined : z); },
        () => { res.writeHead(200, h); if (req.method === 'HEAD') return res.end(); stream().pipe(res); });
    }
  }
  res.writeHead(200, h);
  if (req?.method === 'HEAD') { if (fd != null) fs.closeSync(fd); return res.end(); }
  stream().pipe(res);
}
// The policy of the app's own pages: scripts only as files from this server (no inline script, no eval), styles from
// this server (inline style attributes allowed), no plugins, no framing by another site; pictures from this server,
// data: and blob: — an external picture is fetched through /api/img, never straight from the page. Frames: our own
// sandboxed pages (artifacts, widgets, file previews, the desktop viewer) and blob:/data: documents. The web app is
// written for exactly this string; a change here is a change there (docs/SECURITY.md).
function appCsp(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().replace(/[^\w.:[\]-]/g, ''), ws = host ? ` ws://${host} wss://${host}` : '';
  return `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'${ws}; frame-src 'self' blob: data:; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'`;
}

// --- access control: tailnet identity (added by `tailscale serve`) -----------
function authorized(req) {
  const viaProxy = !!req.headers['x-forwarded-for'];
  if (!viaProxy) return true; // direct loopback (local machine only; the socket is bound to 127.0.0.1)
  if (access.blocked(req)) return false; // a device the owner disconnected (Settings → Devices)
  const login = String(req.headers['tailscale-user-login'] || '').toLowerCase();
  return !!login && state.settings.allowedLogins.map((x) => x.toLowerCase()).includes(login);
}
// The name the request was addressed to (Host, and X-Forwarded-Host behind a proxy) must be one of this server's: an
// address (an IP literal: a browser sends what is in the address bar), a name on the tailnet (*.ts.net, MagicDNS's short
// name — a single label), localhost, a .local name, or one the owner lists in WITBOX_HOSTS (comma-separated, for a
// front of their own). A page of another site that made its own name point at this server (DNS rebinding — e.g.
// through the built-in network's plain-HTTP fallback) arrives with its own name in Host, and is refused here.
const EXTRA_HOSTS = String(process.env.WITBOX_HOSTS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
let hostSaid = 0;
function hostOk(req) {
  for (const v of [req.headers.host, ...String(req.headers['x-forwarded-host'] || '').split(',')]) {
    const hv = String(v ?? '').trim().toLowerCase(); if (!hv) continue;
    const m = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::\d{1,5})?$/.exec(hv); if (!m) return false;
    const n = m[1].replace(/\.$/, ''), bare = n.replace(/^\[|\]$/g, '');
    if (net.isIP(bare) || !n.includes('.') || n === 'localhost' || /\.(localhost|local|ts\.net|beta\.tailscale\.net)$/.test(n) || n === String(netw.status?.()?.dnsName || '').replace(/\.$/, '').toLowerCase() || EXTRA_HOSTS.includes(n)) continue;
    if (Date.now() - hostSaid > 60000) { hostSaid = Date.now(); console.error(`[http] a request for the host ${JSON.stringify(n.slice(0, 100))} was refused (not a name of this server; WITBOX_HOSTS=<name> allows one)`); }
    return false;
  }
  return true;
}
// A request from the server machine itself that has no approved key (access.mjs, "requests that come from the server
// machine"). A page that is opened gets the approval page: it gives the browser its key (a cookie), shows the code, and
// looks again every few seconds, with no script. Everything else is refused; a program that sent its own key is told
// its code in X-WitBox-Local-Code. Webhooks are not held here: each has its own secret key.
function localGate(req, res) {
  const en = state.settings.language === 'en', https = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() !== 'http';
  let k = access.localKey(req);
  const page = req.method === 'GET' && !String(req.url).startsWith('/api/') && /text\/html/.test(String(req.headers.accept || '')) && k?.how !== 'program';
  const head = { 'cache-control': 'no-store' };
  if (page && !k) { k = { key: access.newLocalKey(), how: 'browser' }; head['set-cookie'] = `wb_local=${k.key}; Path=/; Max-Age=31536000; HttpOnly; ${https ? 'Secure; SameSite=None' : 'SameSite=Lax'}`; }
  const code = k ? access.localAsk(req, k.key, k.how) : '';
  if (!page) { res.writeHead(403, { ...head, 'content-type': 'application/json', ...(code && k.how === 'program' ? { 'x-witbox-local-code': code } : {}) }); return res.end(JSON.stringify({ error: en ? 'This request comes from the server machine itself and was not approved yet.' : 'הבקשה מגיעה ממכונת השרת עצמה ועוד לא אושרה.', code: 'local-approval' })); }
  const T2 = (he, e) => (en ? e : he), shown = code.slice(0, 3) + ' ' + code.slice(3);
  const html = `<!doctype html><html lang="${en ? 'en' : 'he'}" dir="${en ? 'ltr' : 'rtl'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="4"><title>WitBox</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#111114;color:#ececf1;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Hebrew",sans-serif}main{max-width:520px;padding:28px}h1{font-size:21px;margin:0 0 10px}.code{font:600 34px/1.2 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.12em;background:#1d1d23;border:1px solid #34343d;border-radius:12px;padding:14px 18px;margin:18px 0;text-align:center;direction:ltr}code{background:#1d1d23;border-radius:6px;padding:2px 7px;direction:ltr;display:inline-block}p{margin:10px 0;color:#c9c9d1}small{color:#8e8e99}</style></head><body><main>
<h1>${T2('הדפדפן הזה רץ על מכונת השרת', 'This browser runs on the server machine')}</h1>
<p>${T2('כדי שתוכנה אחרת על המכונה הזאת לא תוכל להיכנס ל‑WitBox בשמך, דפדפן שרץ כאן מאשרים פעם אחת.', 'So that no other program on this machine can enter WitBox in your name, a browser that runs here is approved once.')}</p>
<div class="code">${shown}</div>
<p>${T2('מאשרים באחת משתי דרכים:', 'Approve it in one of two ways:')}</p>
<p>1. ${T2('ב‑WitBox במכשיר אחר (טלפון או מחשב אחר): הגדרות ← מכשירים ← מקלידים את הקוד.', 'In WitBox on another device (a phone or another computer): Settings → Devices → type the code.')}</p>
<p>2. ${T2('בטרמינל של המכונה הזאת:', 'In a terminal on this machine:')} <code>witbox allow ${code}</code></p>
<p><small>${T2('הדף ממשיך לבד אחרי האישור. הקוד תקף ל‑15 דקות.', 'This page goes on by itself once approved. The code is good for 15 minutes.')}</small></p>
</main></body></html>`;
  res.writeHead(403, { ...head, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" });
  res.end(html);
}
// The browser's Origin must be the host the request was addressed to. Behind `tailscale serve` the original host
// arrives in X-Forwarded-Host (the Host header may be rewritten for the unix-socket backend).
const sameOrigin = (req) => { const o = req.headers.origin; if (!o) return true; try { const h = new URL(o).host; return h === req.headers.host || h === String(req.headers['x-forwarded-host'] || '').split(',')[0].trim(); } catch { return false; } };

// where the server itself reaches a desktop (a socket path, a port) is the server's business, not the app's
const pubDesk = (d) => { const { vncSocket, vncPort, ...rest } = d || {}; return rest; };
async function fullState() {
  return {
    bots: state.bots.map((b) => ({ ...publicBot(b), status: agent.botStatus(b.id), waitingFor: agent.botWaitingFor(b.id) || '', job: agent.jobOf(b.id), desktop: pubDesk(vm.desktopInfo(b.id)), claudeConnectors: agent.claudeConnectorsFor(b) })),
    routines: state.routines.map(({ history, ...r }) => ({ ...r, stats: routines.routineStats({ history }) })),
    settings: publicSettings(),
    models: allModels(), efforts: EFFORTS,
    devices: devices.listDevices(),
    inbox: state.inbox.slice(0, 50),
    dashboard: dash.publicState(),
    vm: await vm.vmStatus(),
    adminDesktop: pubDesk(vm.desktopInfo('admin')),
    live: live.pub(), // WitBox Live: the computers that run the tool and what each is doing
    mypc: mypc.pub(), // "My computer": the owner's own desktop ({enabled:false} until it is switched on)
    server: { host: os.hostname(), version: VERSION, faults: safe.faults }, // faults: { count, last: { where, message, at } } — internal errors the server recovered from since it started
    update: update.status(),
    claude: claudeauth.current(),
    setup: setup.brief(), // {pending}: a fresh install whose setup wizard was not finished; the app then opens /setup
    recovery: persist.listIssues(), // damaged data files: what was loaded instead, or what waits for the owner (persist.mjs; the app shows a banner)
  };
}

// Settings as a client sees them: the key of a local model (the pre-1.15 list) stays on the server.
const publicSettings = () => ({ ...state.settings, bugReports: bugs.flag(), localModels: (state.settings.localModels || []).map(({ apiKey, ...m }) => ({ ...m, apiKey: '', hasKey: !!apiKey || !!providers.resolve('local:' + m.id)?.conn.key })) });
// The flat model list of the app: Claude through the subscription, then every enabled model of every connection.
// A model of an add-on that became a connection is listed once, as the connection's (unless the old path is switched on).
function allModels() {
  const conn = claudeauth.current().connectors !== false, legacy = !!state.settings.legacyTranslate;
  // skills: what the model is good at (model-skills.mjs), which is what automatic choice goes by
  return rawModels(conn, legacy).map((m) => { const { src, ...skills } = mskills.rate(m.id, m.desc, true); return { ...m, skills, skillsFrom: src }; });
}
function rawModels(conn, legacy) {
  return [
    ...MODELS.map((m) => ({ ...m, provider: 'Claude', engine: 'claude', toolTier: 'full', ctx: 200000, connectors: conn })),
    ...addons.models().filter((m) => legacy || !providers.isAlias(m.id)).map((m) => ({ ...m, provider: m.addon, engine: 'claude', toolTier: 'full', ctx: null, connectors: false })),
    ...providers.publicModels(),
  ];
}
// What the Usage screen shows: the quota of every account that is signed in — the Claude subscription (its fields at the
// top level, as always; claude: false when this server has no claude.ai sign-in) and the other subscriptions
// (subscriptions: providers/store.mjs quotas). An account that is not connected is simply not there.
async function usage(force = false) {
  const [c, subscriptions] = await Promise.all([claudeUsage().catch((e) => ({ error: String(e.message || e) })), providers.quotas(force).catch((e) => { console.error('quotas', e.message); return []; })]);
  return { ...(c || {}), claude: !!c, subscriptions };
}
const claudeUsage = limits.claudeUsage; // the Claude sign-in's own report (limits.mjs also steers automatic mode by it)

// ---- what a client may set, and in which shape (validate.mjs) ----------------------------------------------------------
const knownModel = (id) => typeof id === 'string' && allModels().some((m) => m.id === id);
const zone = V.test((z) => z === 'auto' || (() => { try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; } })(), 'must be "auto" or a time zone name such as Asia/Jerusalem');
const SETTINGS_SPEC = {
  autoAll: V.bool(),
  // the owner's own ratings of models: { [modelId]: { level?: 1-4, code?: 1-5, … } }; an empty object for a model takes it back to the built-in rating
  modelSkills: (v, k) => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad(k + ' must be an object'); const out = {}; for (const [id, r] of Object.entries(v).slice(0, 300)) { if (!plainKey(id) || id.length > 200 || !r || typeof r !== 'object') continue; const one = {}; for (const f of ['level', ...mskills.KINDS]) if (r[f] != null) { const n = Math.round(Number(r[f])); if (n >= 1 && n <= (f === 'level' ? 4 : 5)) one[f] = n; } if (Object.keys(one).length) out[id] = one; } return out; },
  autoModels: V.list(V.str(200), 60), localModels: V.list(V.obj({ id: V.str(80), name: V.str(120), baseUrl: V.str(500), model: V.str(200), apiKey: V.str(500), hasKey: V.bool() }), 30),
  language: V.oneOf(['he', 'en']), userName: V.str(80, { line: true }), voiceLang: V.str(20), voiceRate: V.num(0.25, 4), voiceName: V.nullable(V.str(120)), ttsVoice: V.str(60), mainBotId: V.nullable(V.str(40)), builderModel: V.nullable(V.str(200)),
  groups: V.list(V.str(60, { line: true }), 60), timezone: V.all(V.str(80), zone), approvalMode: V.oneOf(['auto', 'normal', 'strict']), askRules: V.list(V.str(600), 60), allowRules: V.list(V.str(600), 60),
  devView: V.bool(), updateCheck: V.bool(), legacyTranslate: V.bool(),
};
const BOT_SPEC = {
  name: V.str(60, { min: 1, line: true }), title: V.str(120, { line: true }), description: V.str(2000), instructions: V.str(30000), interests: V.list(V.str(80), 30), tasks: V.str(12000), emoji: V.str(16), shape: V.nullable(V.str(30)), color: V.all(V.str(40), (v, k) => { if (v && !/^[#a-zA-Z0-9(),.%\s-]{1,40}$/.test(v)) throw bad(`${k} must be a colour`); return v; }),
  modelMode: V.oneOf(['auto', 'manual']), model: V.str(200), effortMode: V.oneOf(['auto', 'manual']), effort: V.oneOf(EFFORTS), proactive: V.bool(), connectors: V.nullable(V.list(V.str(120), 200)), rules: V.str(12000),
  hidden: V.bool(), allowTools: V.list(V.str(300), 400), learning: V.bool(), pcSudo: V.bool(), pinned: V.bool(), group: V.nullable(V.str(60, { line: true })), perms: V.obj({ devices: V.oneOf(['always', 'ask', 'never']), vault: V.oneOf(['always', 'ask', 'never']) }),
};
const VAULT_SPEC = { kind: V.oneOf(['login', 'contact']), site: V.str(500), username: V.str(500), password: V.str(2000), note: V.str(500), label: V.str(500), name: V.str(500), phone: V.str(500), email: V.str(500), address: V.str(500), bots: V.nullable(V.list(V.str(40), 200)) };
// A bot's model is changed: what that does to its access to the connectors of the Claude account — the app warns with it.
// → { from, to, losesConnectors: [names it could use and will not have], gainsConnectors: [names it will newly reach] }
function modelChange(bot, to) {
  const conn = (id) => !!id && allModels().find((m) => m.id === id)?.connectors === true;
  const names = agent.claudeConnectorNames(bot), had = bot.modelMode === 'manual' ? conn(bot.model) : true, will = conn(to);
  return { from: bot.model || null, to: to || null, losesConnectors: had && !will ? names : [], gainsConnectors: !had && will ? names : [] };
}
// A bot that is created without a model runs where the team already runs — the main bot's model — and only on the
// Claude subscription when that is where the team is (or nothing else exists): never there by accident.
storeHooks.defaultModel = () => {
  const main = getBot(state.settings.mainBotId);
  if (main?.modelMode === 'manual' && main.model && knownModel(main.model)) return main.model;
  if (claudeauth.current().loggedIn !== false) return 'claude-sonnet-5-5';
  return providers.publicModels().find((m) => m.toolTier !== 'chat')?.id || 'claude-sonnet-5-5';
};

// --- API ---------------------------------------------------------------------
async function api(req, res, url) {
  const p = url.pathname.replace(/^\/api/, '');
  const seg = p.split('/').filter(Boolean);
  const M = req.method;
  if (M !== 'GET' && M !== 'HEAD' && req.headers['x-cb'] !== '1' && seg[0] !== 'hooks') return json(res, 403, { error: 'missing X-CB header' });
  // a webhook is called by a service, not by a page: a browser that says the call comes from another site is refused
  if (seg[0] === 'hooks' && (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && !sameOrigin(req)))) return json(res, 403, { error: 'webhooks are not called from a web page' });
  // ---- damaged data files (persist.mjs): what happened, and the owner's choice
  if (p === '/recovery' && M === 'GET') return json(res, 200, { issues: persist.listIssues() });
  if (p === '/recovery' && M === 'POST') return json(res, 200, await recoveryAction(await readJson(req)));
  // state.json could not be read and nothing was loaded: nothing may change (it would be lost, or written over the
  // owner's file) until the owner chooses — start fresh, or put the file back and reload
  if (M !== 'GET' && M !== 'HEAD' && inRecovery()) return json(res, 409, { error: state.settings.language === 'en' ? 'WitBox is in recovery: state.json could not be read, so nothing is saved until you choose what to do (see the banner at the top of the app).' : 'WitBox במצב שחזור: לא ניתן היה לקרוא את state.json, ולכן שום דבר לא נשמר עד שתבחרו מה לעשות (ראו את ההודעה בראש האפליקציה).', recovery: true });

  if (p === '/state' && M === 'GET') return json(res, 200, await fullState());
  // ---- the built-in network (server/net.mjs): its state, and for the owner: start it again, or leave the tailnet
  if (p === '/net' && M === 'GET') return json(res, 200, netw.status());
  if (p === '/net' && M === 'POST') {
    const a = String((await readJson(req)).action || '');
    if (!['restart', 'logout', 'refresh'].includes(a)) return json(res, 400, { error: 'unknown action' });
    try { return json(res, 200, a === 'refresh' ? netw.refresh() : await netw[a]()); } catch (e) { return json(res, 400, { error: String(e.message || e) }); }
  }
  // ---- home-screen widgets and the watch app (server/mobile.mjs)
  if (seg[0] === 'mobile') {
    if (seg[1] === 'summary' && M === 'GET') return json(res, 200, { version: VERSION, ...mobile.summary() });
    if (seg[1] === 'watch' && M === 'GET') return json(res, 200, { version: VERSION, ...mobile.watch() });
    if (seg[1] === 'ask' && M === 'POST') {
      const b = await readJson(req), bot = getBot(String(b.botId || '')), text = String(b.text || '').trim().slice(0, 4000);
      if (!bot) return json(res, 404, { error: 'no such bot' });
      if (!text) return json(res, 400, { error: 'empty' });
      return json(res, 200, { id: mobile.ask(bot, text, { voice: b.voice !== false, from: b.from === 'watch' ? 'watch' : 'phone' }) });
    }
    if (seg[1] === 'reply' && M === 'GET') { const r = await mobile.reply(String(url.searchParams.get('id') || ''), Number(url.searchParams.get('wait')) || 25000); return r ? json(res, 200, r) : json(res, 404, { error: 'not found' }); }
    if (seg[1] === 'stop' && M === 'POST') { const b = await readJson(req); agent.stopBot(String(b.botId || '')); return json(res, 200, { ok: true }); }
    if (seg[1] === 'history' && M === 'GET') { const bot = getBot(String(url.searchParams.get('botId') || '')); if (!bot) return json(res, 404, { error: 'no such bot' }); return json(res, 200, mobile.history(bot.id, { before: Number(url.searchParams.get('before')) || 0, limit: Number(url.searchParams.get('limit')) || 30 })); }
    if (seg[1] === 'inbox' && M === 'GET') return json(res, 200, mobile.inboxSince(Number(url.searchParams.get('since')) || 0));
    return json(res, 404, { error: 'not found' });
  }
  // ---- an external picture, fetched by the server for the page (click-to-load in the chat): https only, a public
  // address only (the rules of WebFetch: safefetch.mjs), a picture only, at most 8 MB. The page never talks to the
  // other site, so nothing about the viewer leaves with the request.
  if (p === '/img' && M === 'GET') {
    const u = String(url.searchParams.get('u') || '');
    if (!u || u.length > 2000 || !/^https:\/\//i.test(u)) return json(res, 400, { error: 'u must be an https address' });
    let r; try { r = await safeFetch(u, { httpsOnly: true, timeoutMs: 15000, maxBytes: 8 * 1024 * 1024, headers: { accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8', 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) WitBox/1' } }); }
    catch (e) { const m = String(e.message || e); return json(res, /not on the public internet|only https|user name or a password/.test(m) ? 403 : 502, { error: /not on the public internet|only https|redirects|in time|password/.test(m) ? m : 'the picture could not be fetched' }); }
    const ct = String(r.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (r.status !== 200) return json(res, 502, { error: 'the site answered HTTP ' + r.status });
    if (!/^image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml|x-icon|vnd\.microsoft\.icon)$/.test(ct)) return json(res, 415, { error: 'that address is not a picture' });
    if (r.truncated) return json(res, 413, { error: 'the picture is larger than 8 MB' });
    // a picture is inert inside <img>; the sandbox policy keeps an SVG inert even when the address is opened by itself
    res.writeHead(200, { 'content-type': ct, 'content-length': r.body.length, 'x-content-type-options': 'nosniff', 'content-security-policy': SANDBOX_CSP, 'cache-control': 'private, max-age=86400', 'content-disposition': 'inline' });
    return res.end(r.body);
  }
  if (p === '/usage' && M === 'GET') { try { return json(res, 200, await usage(url.searchParams.get('refresh') === '1')); } catch (e) { return json(res, 200, { error: String(e.message), subscriptions: [] }); } }

  if (p === '/tts/voices' && M === 'GET') return json(res, 200, { voices: ttsVoices(), current: state.settings.ttsVoice || defaultVoice() });
  if (p === '/tts' && M === 'POST') { // local neural Hebrew voice for voice chat (tts/server.py)
    const b = await readJson(req); const text = String(b.text || '').slice(0, 1200);
    if (!text.trim()) return json(res, 400, { error: 'empty' });
    const av = addons.voice(); // an add-on that took over speech for voice chat; on failure the local voice answers
    if (av?.tts) try { const a = await av.tts(text); res.writeHead(200, { 'content-type': a.type, 'content-length': a.buf.length, 'cache-control': 'no-store' }); return res.end(a.buf); } catch (e) { console.error('add-on tts', e.message); }
    try {
      let wav = await ttsRequest({ text, rate: Number(b.rate) || 1, voice: typeof b.voice === 'string' ? b.voice.slice(0, 60) : '' }), type = 'audio/wav';
      if (b.compact) try { wav = await compactAudio(wav); type = 'audio/ogg'; } catch (e) { console.error('tts compact', e.message); } // a watch gets it over Bluetooth: a twentieth of the size
      res.writeHead(200, { 'content-type': type, 'content-length': wav.length, 'cache-control': 'no-store' }); return res.end(wav);
    }
    catch (e) { return json(res, 503, { error: 'tts unavailable: ' + e.message }); }
  }
  // The speech model sometimes writes one sentence two to four times over (it loops on a short clip). A text that is
  // nothing but the same run of three words or more, repeated, is that sentence once.
  const onceOnly = (text) => { const w = text.split(' '); for (let n = 3; n * 2 <= w.length; n++) { if (w.length % n) continue; let same = true; for (let i = n; i < w.length && same; i++) same = w[i] === w[i % n]; if (same) return w.slice(0, n).join(' '); } return text; };
  if (p === '/stt' && M === 'POST') { // server-side speech-to-text (whisper.cpp) for clients without a speech API
    const audio = await readBody(req, 30 * 1024 * 1024);
    const av = addons.voice();
    if (av?.stt) try { const ql = url.searchParams.get('lang') || 'he'; return json(res, 200, { text: await av.stt(audio, ql === 'auto' ? 'auto' : ql.slice(0, 2)) }); } catch (e) { console.error('add-on stt', e.message); }
    const mdir = path.join(DATA, 'models'); let model = null; try { const f = fs.readdirSync(mdir).filter((x) => /^ggml-.*\.bin$/.test(x)).sort()[0]; if (f) model = path.join(mdir, f); } catch {}
    if (!model) return json(res, 200, { error: 'speech model not installed' });
    const id = uid(8), src = path.join(os.tmpdir(), `cb-stt-${id}.bin`), wav = path.join(os.tmpdir(), `cb-stt-${id}.wav`);
    fs.writeFileSync(src, audio);
    try {
      const f = await vm.run('ffmpeg', ['-y', '-loglevel', 'error', '-i', src, '-ar', '16000', '-ac', '1', wav], { timeout: 30000 });
      if (f.code !== 0) return json(res, 200, { error: 'audio decode failed' });
      // Whisper works on a 30-second window whatever the clip's length; a short clip gets a window of its own length
      // (-ac), which is several times faster. "auto": a small model (models/langid-*.bin) names the language first,
      // because the detection needs the whole window; without it the main model detects, slowly.
      const ql = url.searchParams.get('lang') || 'he', threads = String(Math.max(2, Math.min(12, os.cpus().length)));
      let lang = ql === 'auto' ? 'auto' : ql.slice(0, 2), secs = 30; try { secs = (fs.statSync(wav).size - 44) / 32000; } catch {}
      const ac = Math.ceil(secs * 50) + 72;
      if (lang === 'auto') {
        let det = null; try { const f = fs.readdirSync(mdir).filter((x) => /^langid-.*\.bin$/.test(x)).sort()[0]; if (f) det = path.join(mdir, f); } catch {}
        if (det) { const d = await vm.run('whisper-cli', ['-m', det, '-dl', '-t', threads, '-f', wav], { timeout: 60000 }); const m = /auto-detected language: ([a-z]{2,3})/.exec((d.stderr || '') + (d.stdout || '')); lang = m && ['he', 'en'].includes(m[1]) ? m[1] : state.settings.language === 'en' ? 'en' : 'he'; }
      }
      const w = await vm.run('whisper-cli', ['-m', model, '-l', lang, ...(lang !== 'auto' && ac < 1400 ? ['-ac', String(Math.max(256, ac))] : []), '-nt', '-np', '-t', threads, '-f', wav], { timeout: 120000 });
      return json(res, 200, { text: onceOnly((w.stdout || '').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim()) });
    } finally { fs.rmSync(src, { force: true }); fs.rmSync(wav, { force: true }); }
  }
  // ---- add-on packages (Settings → Add-ons)
  // where the models' ratings come from (model-ratings.mjs): when the public leaderboards were last fetched; "fetch now"
  if (p === '/models/ratings' && M === 'GET') return json(res, 200, mratings.info());
  if (p === '/models/ratings/refresh' && M === 'POST') { const r = await mratings.fetchWeb(); emit('settings'); return json(res, 200, { ...mratings.info(), ok: r.ok }); }
  // a WitBox connector's card also says what each bot may do with it (the owner sets it there)
  const withPerms = async () => (await addons.publicList()).map((a) => (a.connector ? { ...a, connector: { ...a.connector, bots: state.bots.filter((b) => !b.hidden).map((b) => ({ id: b.id, name: b.name, ...agent.connPerm(b, a.connector.key) })) } } : a));
  if (p === '/addons' && M === 'GET') return json(res, 200, { addons: await withPerms() });
  if (seg[0] === 'addons' && seg[1]) {
    try {
      if (!seg[2] && M === 'PATCH') { await addons.update(seg[1], await readJson(req)); try { providers.migrate(); } catch {} return json(res, 200, { addons: await withPerms() }); }
      if (seg[2] === 'perm' && M === 'POST') {   // one bot's access to this connector: { botId, level: none | read | write, ask }
        const c = addons.connectorOf(seg[1]), b = await readJson(req), bot = getBot(String(b.botId || ''));
        if (!c) return json(res, 404, { error: 'not a connector' }); if (!bot) return json(res, 404, { error: 'no such bot' });
        if (!['none', 'read', 'write'].includes(b.level)) return json(res, 400, { error: 'level: none, read or write' });
        (bot.connPerms ||= {})[c.key] = { level: b.level, ask: b.ask !== false }; save(); emit('bots');
        return json(res, 200, { addons: await withPerms() });
      }
      if (seg[2] === 'action' && seg[3] && M === 'POST') return json(res, 200, (await addons.action(seg[1], seg[3], await readJson(req))) || {});
    } catch (e) { return json(res, 400, { error: String(e.message || e) }); }
  }
  // ---- connectors the bots built themselves (connectors.mjs)
  if (p === '/connectors/own' && M === 'GET') return json(res, 200, { connectors: connectors.list().map((c) => ({ ...c, byName: getBot(c.by)?.name || (c.by ? '' : 'WitBox'), health: Object.fromEntries(Object.entries(c.health).filter(([id]) => getBot(id)).map(([id, h]) => [id, { ...h, bot: getBot(id).name }])) })), shipped: connectors.shipped() });
  if (seg[0] === 'connectors' && seg[1] === 'shipped' && seg[2] && M === 'POST') { try { return json(res, 200, connectors.install(seg[2])); } catch (e) { return json(res, 400, { error: e.message }); } }
  if (seg[0] === 'connectors' && seg[1] === 'own' && seg[2]) {
    const c = connectors.find(decodeURIComponent(seg[2])); if (!c) return json(res, 404, { error: 'no such connector' });
    if (M === 'DELETE') { connectors.remove(c.name); return json(res, 200, { ok: true }); }
    if (seg[3] === 'selftest' && M === 'POST') {
      const bot = getBot((await readJson(req)).botId); if (!bot) return json(res, 404, { error: 'no such bot' });
      try { const r = await connectors.selftest(bot, c); return json(res, 200, { status: r.status, code: r.code, message: (r.stderr || r.stdout || '').trim().slice(-300) }); } catch (e) { return json(res, 400, { error: e.message }); }
    }
  }
  if (p === '/connectors' && M === 'GET') return json(res, 200, { connectors: await agent.connectorStatus(url.searchParams.get('refresh') === '1') });
  if (p === '/settings' && M === 'PATCH') {
    const b = pick(await readJson(req), SETTINGS_SPEC);
    // Docs item 9: an API key never stays in state.json. A key sent with a (pre-1.15) local model is sealed into that
    // model's provider connection by migrate(), which drops the plain copy; when that cannot happen it is not kept.
    if ('localModels' in b) { const old = state.settings.localModels || []; b.localModels = b.localModels.map(({ hasKey, apiKey, ...m }) => (apiKey && apiKey !== 'local' && !old.some((o) => o.id === m.id && providers.resolve('local:' + o.id)?.conn.key) ? { ...m, apiKey } : m)); }
    if (b.mainBotId != null && !getBot(b.mainBotId)) throw bad('mainBotId: no such bot');
    if (b.builderModel != null && !knownModel(b.builderModel)) throw bad('builderModel: unknown model');
    Object.assign(state.settings, b);
    if ('localModels' in b) {
      let err = null; try { providers.migrate(); } catch (e) { err = e; }
      for (const l of state.settings.localModels) delete l.apiKey; // whatever happened, no plain key is written
      if (err) { save(); throw Object.assign(new Error('the local model was saved without its API key: ' + String(err.message || err)), { status: err.status || 500 }); }
    }
    save(); emit('settings');
    return json(res, 200, publicSettings());
  }
  // ---- bug reports (bugs.mjs): failures the server recorded, and reports the owner reads before anything is sent
  if (seg[0] === 'bugs') {
    const id = seg[2] ? decodeURIComponent(seg[2]) : '';
    if (!seg[1] && M === 'GET') return json(res, 200, bugs.overview());
    if (seg[1] === 'settings' && !seg[2] && M === 'PATCH') return json(res, 200, bugs.setSettings(await readJson(req), knownModel));
    if (seg[1] === 'send-saved' && !seg[2] && M === 'POST') return json(res, 200, await bugs.sendSaved());
    if (seg[1] === 'incidents' && id && !seg[3] && M === 'DELETE') return json(res, 200, bugs.dismiss(id));
    if (seg[1] === 'reports' && !seg[2] && M === 'POST') return json(res, 200, bugs.create(await readJson(req)));
    if (seg[1] === 'reports' && id && !seg[4]) {
      if (!seg[3] && M === 'GET') return json(res, 200, bugs.get(id));
      if (!seg[3] && M === 'DELETE') return json(res, 200, bugs.remove(id));
      if (seg[3] === 'chat' && M === 'POST') return json(res, 200, bugs.chat(id, await readJson(req)));
      if (seg[3] === 'save' && M === 'POST') return json(res, 200, bugs.saveReport(id));
      if (seg[3] === 'send' && M === 'POST') return json(res, 200, await bugs.send(id));
    }
    return json(res, 404, { error: 'not found' });
  }
  // ---- model providers (docs/PROVIDERS_API.md). No answer here ever carries a key.
  if (seg[0] === 'providers') {
    try {
      const view = async () => ({ ...providers.publicState(await claudeauth.status(), await providers.subscriptions()), claudeModels: claudemodels.view() });
      // the Claude sign-in's own model list (claudemodels.mjs); "claude" is never the id of a connection
      if (seg[1] === 'claude' && seg[2] === 'refresh' && !seg[3] && M === 'POST') return json(res, 200, await claudemodels.refresh());
      if (seg[1] === 'claude' && !seg[2] && M === 'PATCH') return json(res, 200, claudemodels.patch(await readJson(req)));
      if (!seg[1] && M === 'GET') return json(res, 200, await view());
      if (!seg[1] && M === 'POST') return json(res, 200, await providers.create(await readJson(req)));
      if (seg[1] === 'detect-local' && M === 'POST') return json(res, 200, await providers.detectLocal());
      if (seg[1] === 'aux' && M === 'PATCH') return json(res, 200, providers.setAux(await readJson(req)));
      if (seg[1] === 'fallback' && M === 'PATCH') return json(res, 200, providers.setFallback(await readJson(req)));
      if (seg[1] && !seg[2] && M === 'PATCH') return json(res, 200, await providers.patch(seg[1], await readJson(req)));
      if (seg[1] && !seg[2] && M === 'DELETE') return json(res, 200, providers.remove(seg[1]));
      if (seg[2] === 'refresh' && M === 'POST') return json(res, 200, await providers.refresh(seg[1]));
      if (seg[2] === 'login' && !seg[3] && M === 'POST') return json(res, 200, await providers.login(seg[1]));
      if (seg[2] === 'login' && !seg[3] && M === 'GET') return json(res, 200, providers.loginState(seg[1]));
      if (seg[2] === 'login' && seg[3] === 'code' && M === 'POST') return json(res, 200, providers.loginCode(seg[1], (await readJson(req)).code));
      if (seg[2] === 'logout' && M === 'POST') return json(res, 200, await providers.logout(seg[1]));
      if (seg[2] === 'probe' && M === 'POST') return json(res, 200, await providers.probe(seg[1], String((await readJson(req)).model || '')));
    } catch (e) { if (e.status) return json(res, e.status, { error: String(e.message) }); throw e; }
    return json(res, 404, { error: 'not found' });
  }
  if (p === '/local/test' && M === 'POST') {
    const b = await readJson(req); const base = String(b.baseUrl || '').replace(/\/+$/, '');
    const out = { models: [] };
    try { await assertNotLinkLocal(base); } catch (e) { return json(res, 400, { error: String(e.message) }); }
    try { const r = await fetch(base + '/v1/models', { headers: { authorization: 'Bearer ' + (b.apiKey || 'local'), 'x-api-key': b.apiKey || 'local' }, signal: AbortSignal.timeout(6000) }); const j = await r.json(); out.models = (j.data || j.models || []).map((m) => m.id || m.name).filter(Boolean); } catch (e) { out.modelsError = String(e.message); }
    if (b.model) {
      try {
        const r = await fetch(base + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', authorization: 'Bearer ' + (b.apiKey || 'local'), 'x-api-key': b.apiKey || 'local' }, body: JSON.stringify({ model: b.model, max_tokens: 30, messages: [{ role: 'user', content: 'Say OK' }] }), signal: AbortSignal.timeout(60000) });
        const j = await r.json(); out.ok = r.ok;
        // what a model provider says, never the raw body of whatever answered at that address
        const said = j.content?.[0]?.text ?? j.error?.message ?? j.message ?? (typeof j.error === 'string' ? j.error : null);
        out.reply = typeof said === 'string' ? said.slice(0, 300) : `HTTP ${r.status}: not a model provider's answer`;
      } catch (e) { out.ok = false; out.reply = String(e.message); }
    }
    return json(res, 200, out);
  }

  // ---- WitMesh agents linked to this server (meshlink.mjs)
  if (p === '/mesh' && M === 'GET') return json(res, 200, { ...meshlink.list(), download: update.meshDownloads() });
  if (p === '/mesh/memory/check' && M === 'POST') { const b = await readJson(req); return json(res, 200, await meshlink.askDevices(V.str(500)(b.q ?? '', 'q'), Array.isArray(b.keys) ? b.keys.filter((k) => typeof k === 'string') : [], typeof b.deviceId === 'string' ? b.deviceId : null)); }
  if (p === '/mesh/items/forget' && M === 'POST') return json(res, 200, meshlink.forgetItem(String((await readJson(req)).key || '')));
  if (seg[0] === 'mesh' && seg[1] === 'conflicts' && seg[2] && M === 'POST') { const b = await readJson(req); return json(res, 200, meshlink.resolveConflict(seg[2], V.oneOf(['mine', 'theirs', 'text'])(b.choice, 'choice'), typeof b.text === 'string' ? b.text : '')); }
  if (seg[0] === 'mesh' && seg[1] === 'devices' && seg[2] && seg[3] && M === 'POST') {
    const id = seg[2], b = await readJson(req);
    try {
      if (seg[3] === 'approve') return json(res, 200, meshlink.decide(id, true));
      if (seg[3] === 'deny') return json(res, 200, meshlink.decide(id, false));
      if (seg[3] === 'revoke') return json(res, 200, await meshlink.revoke(id));
      if (seg[3] === 'unrevoke') return json(res, 200, await meshlink.unrevoke(id));
      if (seg[3] === 'forget') return json(res, 200, meshlink.forget(id));
      if (seg[3] === 'settings') return json(res, 200, await meshlink.changeSettings(id, b));
    } catch (e) { if (e.status && e.status < 500) return json(res, e.status, { error: e.message, ...(e.code ? { code: e.code } : {}) }); throw e; }
  }

  // ---- bots
  if (p === '/bots' && M === 'POST') {
    const b = pick(await readJson(req), BOT_SPEC);
    if (b.model && !knownModel(b.model)) throw bad('model: unknown model');
    if (state.bots.length >= 200) throw bad('there are too many bots');
    return json(res, 200, publicBot(createBot(b)));
  }
  if (p === '/bots/draft' && M === 'POST') {
    const { description } = await readJson(req);
    const out = await agent.oneShot(`A user wants to create a personal AI bot (agent) and described it like this:\n<description>\n${String(description).slice(0, 4000)}\n</description>\nWrite the bot profile in the same language as the description. Return ONLY a JSON object with keys: name (short, friendly, 1-2 words), title (job title, 2-5 words), description (one sentence), instructions (the bot's role, how it should work, tone; 4-10 lines), tasks (standing responsibilities as a short bullet list in one string, lines starting with "- "), interests (array of 3-8 short topics), emoji (one emoji).`);
    try { return json(res, 200, JSON.parse((out.match(/\{[\s\S]*\}/) || ['{}'])[0])); } catch { return json(res, 200, { name: '', instructions: String(description) }); }
  }
  if (seg[0] === 'bots' && seg[1]) {
    const bot = getBot(seg[1]);
    const sub = seg[2];
    if (seg[1] === 'admin' && sub === 'desktop' && M === 'POST') {
      try { return json(res, 200, pubDesk(await vm.adminDesktop((await readJson(req)).action))); } catch (e) { if (e.status) return json(res, e.status, { error: e.message }); throw e; }
    }
    if (!bot) return json(res, 404, { error: 'no such bot' });
    if (!sub && M === 'PATCH') {
      const raw = await readJson(req), b = { ...raw, ...pick(raw, BOT_SPEC) }, sudo = !!bot.pcSudo, was = bot.model;
      if ('model' in b && b.model !== bot.model && b.model !== '' && !knownModel(b.model)) throw bad('model: unknown model');
      if (b.fallbackModel && b.fallbackModel !== 'auto' && (typeof b.fallbackModel !== 'string' || !knownModel(b.fallbackModel))) throw bad('fallbackModel: unknown model');
      const change = 'model' in b && b.model !== was ? modelChange(bot, b.model) : null; // what the bot gains or loses with the new model (Claude-account connectors)
      if (typeof b.name === 'string') noteRename(bot, b.name);
      for (const k of Object.keys(BOT_SPEC)) if (k in b && k !== 'perms') bot[k] = b[k];
      if ('fallbackModel' in b) { if (b.fallbackModel && typeof b.fallbackModel === 'string' && b.fallbackModel !== 'auto') bot.fallbackModel = b.fallbackModel.slice(0, 200); else delete bot.fallbackModel; }
      const LV = ['always', 'ask', 'never'];
      if (b.perms) for (const k of ['devices', 'vault']) if (LV.includes(b.perms[k])) bot.perms[k] = b.perms[k];
      if (b.connPerms && typeof b.connPerms === 'object') { bot.connPerms = {}; for (const [k, v] of Object.entries(b.connPerms)) if (/^[\w-]{1,80}$/.test(k) && plainKey(k) && v && ['none', 'read', 'write'].includes(v.level)) bot.connPerms[k] = { level: v.level, ask: v.ask !== false }; }
      if (b.connDefault && ['none', 'read', 'write'].includes(b.connDefault.level)) bot.connDefault = { level: b.connDefault.level, ask: b.connDefault.ask !== false };
      if (b.devicePerms && typeof b.devicePerms === 'object') { bot.devicePerms = {}; for (const [k, v] of Object.entries(b.devicePerms)) if (plainKey(k) && Object.hasOwn(state.devices, k) && LV.includes(v)) bot.devicePerms[k] = v; }
      if ('unread' in b) bot.unread = Math.max(0, Number(b.unread) || 0);
      if (change) { bot.sessionId = null; delete bot.noModel; }
      save(); emit('bots');
      if (!!bot.pcSudo !== sudo) vm.sudoChanged(bot).catch((e) => console.error('sudo switch', bot.id, e.message));
      return json(res, 200, { ...publicBot(bot), ...(change ? { modelChange: change } : {}) });
    }
    if (sub === 'rules-plan' && M === 'POST') { // which permission settings do the free-text rules imply? (the user confirms before anything changes)
      const b = await readJson(req); const rules = String(b.rules || '').slice(0, 4000);
      const conns = (await agent.connectorStatus()).map((c) => ({ key: c.key, name: c.name }));
      const devs = devices.listDevices().map((d) => ({ id: d.id, name: d.name, platform: d.platform }));
      if (!rules.trim()) return json(res, 200, { changes: [], instructions: [] });
      const out = await agent.oneShot(`The user wrote rules in plain language for one of their AI bots. Decide which of the bot's permission SETTINGS these rules clearly imply. Only map a rule when it clearly and fully corresponds to a setting; everything else stays a plain instruction.\n<rules>\n${rules}\n</rules>\nSettings that exist:\n- connector access, per connector: level "none" (no access) | "read" (read only) | "write" (read, write and delete); with "write" also ask: true (ask before writing/deleting) | false (always allowed). Connectors: ${JSON.stringify(conns)}\n- control of the user's devices: general level "always" | "ask" | "never", and per device the same levels. Devices: ${JSON.stringify(devs)}\n- vault (typing saved logins): "always" | "ask" | "never"\n- sudo (admin rights on the bot's own computer): true | false\nReturn ONLY JSON: {"changes":[{"kind":"connector","key":"<connector key>","level":"none|read|write","ask":true|false} | {"kind":"devices","level":"..."} | {"kind":"device","id":"<device id>","level":"..."} | {"kind":"vault","level":"..."} | {"kind":"sudo","value":true|false}],"instructions":["<each rule or part of a rule that has no matching setting, quoted briefly in its original language>"]}`);
      let j = {}; try { j = JSON.parse((out.match(/\{[\s\S]*\}/) || ['{}'])[0]); } catch {}
      const LV = ['always', 'ask', 'never'];
      const changes = (Array.isArray(j.changes) ? j.changes : []).filter((c) => c && (
        (c.kind === 'connector' && conns.some((x) => x.key === c.key) && ['none', 'read', 'write'].includes(c.level)) ||
        (c.kind === 'devices' && LV.includes(c.level)) || (c.kind === 'device' && devs.some((x) => x.id === c.id) && LV.includes(c.level)) ||
        (c.kind === 'vault' && LV.includes(c.level)) || (c.kind === 'sudo' && typeof c.value === 'boolean'))).slice(0, 40);
      return json(res, 200, { changes, instructions: (Array.isArray(j.instructions) ? j.instructions : []).filter((x) => typeof x === 'string').slice(0, 30) });
    }
    if (!sub && M === 'DELETE') {
      // a running turn is stopped first and given a moment to end: it must not write into a folder that is gone
      state.bots = state.bots.filter((x) => x.id !== bot.id); state.routines = state.routines.filter((r) => r.botId !== bot.id);
      if (state.settings.mainBotId === bot.id) state.settings.mainBotId = null;
      meshlink.botDeleted(bot); // a bot that stands for a WitMesh agent: the device is unlinked with it
      await agent.stopAndWait(bot.id, 6000); vm.stopDesktop(bot.id); mypc.forgetBot(bot.id);
      vm.removePcUser(bot).catch(() => {});
      await dash.removeBot(bot.id);
      fs.rmSync(botDir(bot.id), { recursive: true, force: true });
      // "The shared brain stays" — what all bots know is not touched. The deleted bot's OWN folder (its standing rules and
      // its live memory) leaves the note index: it is moved to the vault's hidden trash, where the owner can still find it.
      try { const own = path.join(BRAIN, 'Bots', botSlug(bot)); if (fs.existsSync(own)) { const bin = path.join(BRAIN, '.trash', 'Bots'); fs.mkdirSync(bin, { recursive: true }); fs.renameSync(own, path.join(bin, botSlug(bot) + ' ' + new Date().toISOString().slice(0, 10) + ' ' + uid(4))); emit('brain', {}); } } catch (e) { console.error('bot memory folder', bot.id, e.message); }
      setTimeout(() => fs.rmSync(shareDir(bot.id), { recursive: true, force: true }), 8000); // after its mounts on the shared computer are gone
      save(); emit('bots'); emit('routines');
      return json(res, 200, { ok: true });
    }
    if (sub === 'messages' && M === 'GET') {
      const all = messages(bot.id); const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 60)); const before = Number(url.searchParams.get('before') || Infinity);
      const f = all.filter((m) => m.ts < before);
      return json(res, 200, { messages: f.slice(-limit), more: f.length > limit });
    }
    if (sub === 'messages' && M === 'POST') {
      const b = await readJson(req);
      if (b.text != null && typeof b.text !== 'string') throw bad('text must be text');
      if ((b.text || '').length > 400000) throw bad('the message is too long');
      // attachments name files of this bot's workspace (what an upload returned): anything else is refused
      const att = b.attachments == null ? [] : V.list(V.obj({ name: V.str(300), path: V.str(600), size: V.num(0, 1e12) }), 40)(b.attachments, 'attachments').filter((a) => a.path);
      for (const a of att) botFile(bot.id, a.path);
      if (!String(b.text || '').trim() && !att.length) return json(res, 400, { error: 'empty' });
      agent.sendMessage(bot, String(b.text || ''), { source: 'chat', attachments: att, voice: !!b.voice, ...(b.voice && (b.over === 'think' || b.over === 'speak') ? { over: b.over } : {}), dashboard: !!b.dashboard, ...(['button', 'widget'].includes(b.via) ? { via: b.via } : {}) }).catch((e) => console.error(e));
      return json(res, 200, { ok: true });
    }
    if (sub === 'messages' && M === 'DELETE') { agent.stopBot(bot.id); clearMessages(bot.id); bot.sessionId = null; save(); meshlink.chatCleared(bot); return json(res, 200, { ok: true }); }
    // the transcript of a voice conversation: a log of its own beside the chat (voice-log.jsonl in the bot's folder)
    if (sub === 'voice' && seg[3] === 'log' && M === 'GET') { let out = []; try { out = fs.readFileSync(path.join(botDir(bot.id), 'voice-log.jsonl'), 'utf8').split('\n').filter(Boolean).slice(-500).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch {} return json(res, 200, { lines: out }); }
    if (sub === 'voice' && M === 'POST') { const b = await readJson(req);
      if (b.action === 'log') { const text = String(b.text || '').slice(0, 4000).trim(); if (text) fs.appendFileSync(path.join(botDir(bot.id), 'voice-log.jsonl'), JSON.stringify({ ts: Date.now(), session: String(b.session || '').replace(/[^a-z0-9]/gi, '').slice(0, 20), role: b.role === 'user' ? 'user' : 'bot', text }) + '\n', { mode: 0o600 }); return json(res, 200, { ok: true }); }
      if (b.action === 'diag') { console.log('[voice]', bot.id.slice(0, 6), String(b.session || '').replace(/[^\w-]/g, '').slice(0, 12), String(b.text || '').replace(/[^\x20-\x7e]/g, '?').slice(0, 220)); return json(res, 200, { ok: true }); } // which listening path the app took (voice.js): for finding out why it does not hear
      if (b.action === 'end') agent.closeWarm(bot.id); else agent.openWarm(bot).catch((e) => console.error('voice warm-up failed', e.message)); return json(res, 200, { ok: true }); }
    if (sub === 'stop' && M === 'POST') { // the voice screen stops only the spoken turn (?lane=chat): a background task goes on
      const lane = url.searchParams.get('lane'); agent.stopBot(bot.id, lane === 'chat' || lane === 'job' ? lane : undefined); return json(res, 200, { ok: true }); }
    if (sub === 'job' && M === 'POST') { const b = await readJson(req); if (b.action !== 'stop') return json(res, 400, { error: 'unknown action' }); return json(res, 200, { ok: true, stopped: agent.stopJob(bot.id) }); }
    // the owner's answer on the card "the bot's browser still holds the password you typed": release | keep
    if (sub === 'hold' && M === 'POST') { const b = await readJson(req); return json(res, 200, await agent.holdAction(bot, V.oneOf(['release', 'keep'])(b.action, 'action'))); }
    if (sub === 'upload' && M === 'POST') {
      const name = path.basename(url.searchParams.get('name') || 'file').replace(/[^\p{L}\p{N}._ -]/gu, '_');
      const rel = path.join('uploads', Date.now() + '-' + name);
      const buf = await readBody(req);
      writeChecked(botFile(bot.id, rel), buf, { exclusive: true }); // ./uploads is the shared folder: never written through a link planted there
      if (bot.pcUser) vm.vmStatus().then((s) => s.ready && vm.ensureShare(bot)).catch(() => {}); // make sure the folder is on the bot's desktop
      return json(res, 200, { name, path: rel, size: buf.length });
    }
    if (sub === 'file' && M === 'GET') {
      inside(botDir(bot.id), url.searchParams.get('path') || '');
      const f = botFile(bot.id, url.searchParams.get('path') || '');
      return sendFile(res, f, { download: url.searchParams.get('inline') !== '1', untrusted: true, req }); // a bot's file is never active content of this origin (see sendFile)
    }
    if (sub === 'view' && seg.length > 3 && (M === 'GET' || M === 'HEAD')) { // the same file by path, for an HTML preview whose relative links (style.css, pic.png) resolve here
      let rel; try { rel = seg.slice(3).map(decodeURIComponent).join('/'); } catch { return json(res, 400, { error: 'bad path' }); }
      inside(botDir(bot.id), rel);
      return sendFile(res, botFile(bot.id, rel), { download: false, untrusted: true, req, previewFor: bot.id });
    }
    if (sub === 'artifacts' && !seg[3] && M === 'GET') {
      const dir = path.join(botDir(bot.id), 'artifacts'); const out = [];
      try { for (const f of fs.readdirSync(dir)) if (f.endsWith('.json')) { try { const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); out.push({ id: m.id, title: m.title, type: m.type, ts: m.updated }); } catch {} } } catch {}
      return json(res, 200, { artifacts: out.sort((x, y) => (y.ts || 0) - (x.ts || 0)) });
    }
    if (sub === 'artifacts' && seg[3] && M === 'GET') {
      const aid = seg[3].replace(/[^\w-]/g, ''); const dir = path.join(botDir(bot.id), 'artifacts');
      let meta, content; try { meta = JSON.parse(fs.readFileSync(path.join(dir, aid + '.json'), 'utf8')); content = fs.readFileSync(path.join(dir, aid + '.content'), 'utf8'); } catch { return json(res, 404, { error: 'not found' }); }
      if (seg[4] === 'raw') {
        // An artifact is a page the bot wrote: it runs, but in a sandbox — an origin of its own, without this app's API.
        if (meta.type === 'mermaid') { // the diagram's text is escaped; the library is WitBox's own copy
          const lib = mermaidJs(); if (!lib) return json(res, 404, { error: 'no diagram library' });
          const page = `<!doctype html><meta charset="utf-8"><body style="margin:16px;font-family:sans-serif"><pre class="mermaid">${content.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</pre><script>${lib}</script><script>mermaid.initialize({startOnLoad:true,securityLevel:'strict'});</script>`;
          const enc = accepts(req.headers['accept-encoding'], 'br') ? 'br' : accepts(req.headers['accept-encoding'], 'gzip') ? 'gzip' : '';
          const body = enc ? await packPage(page, enc) : page;
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': MERMAID_CSP, 'x-content-type-options': 'nosniff', 'x-dns-prefetch-control': 'off', 'cache-control': 'no-store', vary: 'Accept-Encoding', ...(enc ? { 'content-encoding': enc } : {}) });
          return res.end(body);
        }
        res.writeHead(200, { 'content-type': meta.type === 'svg' ? 'image/svg+xml' : 'text/html; charset=utf-8', 'content-security-policy': ARTIFACT_CSP, 'x-content-type-options': 'nosniff', 'x-dns-prefetch-control': 'off', 'cache-control': 'no-store' });
        return res.end(content);
      }
      return json(res, 200, { ...meta, content, ...(meta.type === 'mermaid' && mermaidJs() ? { renderable: true } : {}) }); // renderable: /raw draws a diagram in its own sandboxed page
    }
    if (sub === 'memory') {
      const f = memFile(bot);
      if (M === 'GET') return json(res, 200, { text: fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '' });
      if (M === 'PUT') { persist.writeAtomic(f, V.str(200000)((await readJson(req)).text ?? '', 'text'), { mode: 0o666 }); return json(res, 200, { ok: true }); }
    }
    if (sub === 'files' && M === 'GET') {
      const out = []; const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (rel === '' && ['artifacts', 'teach'].includes(e.name)) continue; if (e.name === 'messages.jsonl' || e.name.startsWith('.')) continue; const r = path.join(rel, e.name); if (e.isSymbolicLink() && !(rel === '' && ['uploads', 'projects'].includes(e.name))) continue; if (['node_modules', '.git', '__pycache__', '.venv', 'venv'].includes(e.name)) continue; if (out.length > 3000) return; if (e.isDirectory() || e.isSymbolicLink()) walk(path.join(d, e.name), r); else { const st = fs.statSync(path.join(d, e.name)); out.push({ path: r, size: st.size, mtime: st.mtimeMs }); } } };
      try { walk(botDir(bot.id), ''); } catch {}
      return json(res, 200, { files: out.sort((a, b) => b.mtime - a.mtime).slice(0, 300) });
    }
    if (sub === 'desktop' && M === 'POST') {
      const b = await readJson(req);
      if (b.action === 'start') await vm.ensureDesktop(bot);
      else if (b.action === 'stop') vm.stopDesktop(bot.id);
      else if (b.action === 'takeover') { await vm.ensureDesktop(bot); vm.setTakeover(bot.id, true); }
      else if (b.action === 'type') { // text the user typed that cannot travel as key codes (Hebrew…): pasted on the desktop, only while the user holds control
        const di = vm.desktopInfo(bot.id); if (!di.running || !(di.takeover || di.shared)) return json(res, 409, { error: 'not in control' });
        await vm.desktopAction(bot.id, { action: 'type', text: String(b.text || '').slice(0, 2000) });
      }
      else if (b.action === 'share') { await vm.ensureDesktop(bot); vm.setShared(bot.id, true); }
      else if (b.action === 'release') { vm.setShared(bot.id, false); vm.setTakeover(bot.id, false); }
      else if (b.action === 'teach_start') { await vm.ensureDesktop(bot); vm.teachStart(bot); }
      else if (b.action === 'teach_stop') {
        const t = vm.teachStop(bot.id);
        if (t && t.frames.length && !b.cancel) {
          const desc = String(b.description || '').trim();
          const rel = t.frames.map((f) => path.relative(botDir(bot.id), f));
          agent.sendMessage(bot, `📼 לימדתי אותך משימה${desc ? ': ' + desc : ''} (${t.seconds} שניות הדגמה)`, { source: 'chat', promptExtra: `\n\n[SYSTEM: The user just demonstrated a task on your desktop ("teach a task"). ${t.total} screenshots were recorded; these ${rel.length} frames are in order in your workspace:\n${rel.join('\n')}\nRead the frames in order with the Read tool, work out exactly what the user did (apps, clicks, typed values, decisions, the end result), then save it as a reusable skill with save_skill: when to use it, prerequisites, numbered steps, what varies between runs (inputs), how to verify success, and where to stop and ask. Then tell the user in 2-4 lines what you learned and ask about anything ambiguous.]` }).catch(() => {});
        }
      }
      return json(res, 200, pubDesk(vm.desktopInfo(bot.id)));
    }
    if (sub === 'google') { // the Google account this bot's own Chrome is signed in to (read from its profile; the server never handles the credentials)
      const read = async () => { const g = await browser.google(bot); if (g.known) { bot.google = { signedIn: g.signedIn, emails: g.emails.length || !g.signedIn ? g.emails : bot.google?.emails || [], t: Date.now() }; save(); } return { ...(bot.google || { signedIn: null, emails: [] }), live: g.known, reason: g.known ? undefined : g.reason, busy: googleBusy.has(bot.id) }; };
      if (M === 'GET') return json(res, 200, await read());
      if (M === 'POST') {
        const b = await readJson(req);
        if (googleBusy.has(bot.id)) return json(res, 409, { error: 'a sign-in is already open on this bot\'s computer' });
        if (b.action === 'signin') {
          // the hand-off: Chrome is restarted without its channel on Google's sign-in page, the owner takes the desktop
          // over and signs in, and when they hand it back Chrome returns with the channel and the status is read again
          googleBusy.add(bot.id);
          try { const h = await browser.handoffStart(bot, 'https://accounts.google.com/'); vm.setTakeover(bot.id, true); (async () => { try { await vm.waitTakeoverEnd(bot.id, 30 * 60000); vm.setTakeover(bot.id, false); await browser.handoffEnd(bot, h); await read(); } catch (e) { console.error('google sign-in', bot.id, e.message); } finally { googleBusy.delete(bot.id); emit('bots'); } })(); }
          catch (e) { googleBusy.delete(bot.id); throw e; }
          return json(res, 200, { ...pubDesk(vm.desktopInfo(bot.id)), busy: true });
        }
        if (b.action === 'signout') {
          const e = await browser.ensure(bot, 'https://accounts.google.com/Logout');
          if (!e.ok) return json(res, 409, { error: browser.why(e) });
          await browser.rpc(bot, { op: 'open', url: 'https://accounts.google.com/Logout', wait: 15 });
          return json(res, 200, await read());
        }
      }
    }
    if (sub === 'screenshot' && M === 'GET') {
      try { const img = await vm.screenshot(bot.id, { quality: 55 }); res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' }); return res.end(img); } catch { res.writeHead(404); return res.end(); }
    }
  }

  // ---- brain (Obsidian vault) & skills
  if (seg[0] === 'brain') {
    if (p === '/brain' && M === 'GET') {
      const out = []; const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name.startsWith('.')) continue; const r = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else if (e.name.endsWith('.md')) { const st = fs.statSync(path.join(d, e.name)); out.push({ path: r, size: st.size, mtime: st.mtimeMs }); } } };
      walk(BRAIN, '');
      return json(res, 200, { notes: out, vault: BRAIN });
    }
    const rel = decodeURIComponent(p.slice('/brain/note/'.length));
    if (p.startsWith('/brain/note/') && rel.endsWith('.md')) {
      const f = inside(BRAIN, rel);
      { const real = realOf(f), base = realOf(BRAIN); if (real !== base && !real.startsWith(base + path.sep)) return json(res, 403, { error: 'path outside the vault' }); } // a link inside the vault must not lead out of it
      if (M === 'GET') return fs.existsSync(f) ? json(res, 200, { path: rel, text: fs.readFileSync(f, 'utf8') }) : json(res, 404, { error: 'not found' });
      if (M === 'PUT') { fs.mkdirSync(path.dirname(f), { recursive: true }); persist.writeAtomic(f, V.str(2000000)((await readJson(req)).text ?? '', 'text'), { mode: 0o666 }); emit('brain', {}); return json(res, 200, { ok: true }); }
      if (M === 'DELETE') { fs.rmSync(f, { force: true }); if (/^Skills\/[^/]+\.md$/.test(rel)) (await import('./skills.mjs')).forgetSkill(path.basename(rel, '.md')); emit('brain', {}); return json(res, 200, { ok: true }); }
    }
    if (p === '/brain/search' && M === 'GET') {
      const q = (url.searchParams.get('q') || '').toLowerCase(); const hits = [];
      const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name.startsWith('.')) continue; const r = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else if (e.name.endsWith('.md')) { const t = fs.readFileSync(path.join(d, e.name), 'utf8'); const i = t.toLowerCase().indexOf(q); if (i >= 0 || r.toLowerCase().includes(q)) hits.push({ path: r, snippet: i >= 0 ? t.slice(Math.max(0, i - 60), i + 140) : '' }); } } };
      if (q) walk(BRAIN, '');
      return json(res, 200, { hits: hits.slice(0, 60) });
    }
  }
  if (p === '/skills' && M === 'GET') return json(res, 200, { skills: agent.listSkills().map((s) => ({ ...s, path: 'Skills/' + s.name + '.md', file: undefined })) });
  if (p === '/learn/tidy' && M === 'POST') { const b = await readJson(req); const bot = getBot(b.botId); if (bot) learn.consolidate(bot).catch((e) => console.error('tidy', e.message)); return json(res, 200, { ok: !!bot }); }
  if (p === '/learn' && M === 'POST') { const b = await readJson(req); const bot = getBot(b.botId); if (bot) (await import('./learn.mjs')).reflect(bot, { force: true }); return json(res, 200, { ok: !!bot }); }

  // ---- approvals / secrets
  if (seg[0] === 'approvals' && seg[1] && M === 'POST') { const b = await readJson(req); return json(res, 200, { ok: agent.resolveApproval(seg[1], V.oneOf(['allow', 'deny', 'always', 'task'])(b.decision, 'decision')) }); }
  if (seg[0] === 'secrets' && seg[1] && M === 'POST') { const b = await readJson(req); return json(res, 200, { ok: agent.resolveSecret(seg[1], b.cancel ? null : { values: b.values && typeof b.values === 'object' && !Array.isArray(b.values) ? Object.fromEntries(Object.entries(b.values).slice(0, 12).map(([k, v]) => [k, String(v ?? '').slice(0, 4000)])) : { value: String(b.value ?? '').slice(0, 4000) }, save: b.save === true }) }); } // the values go straight to the bot's computer: never stored, never logged

  // ---- routines
  if (p === '/routines/stats' && M === 'GET') { // what every routine costs, per day, so the user can see the bots getting cheaper
    const dayOf = (t) => new Date(t).toLocaleDateString('sv-SE', { timeZone: state.settings.timezone && state.settings.timezone !== 'auto' ? state.settings.timezone : undefined });
    return json(res, 200, { routines: state.routines.map((r) => {
      const days = {};
      for (const x of r.history || []) { const d = (days[dayOf(x.t)] ||= { runs: 0, skipped: 0, tokens: 0, cost: 0 }); d.runs++; if (x.k === 'skip') d.skipped++; d.tokens += (x.i || 0) + (x.o || 0); d.cost += x.c || 0; }
      return { id: r.id, name: r.name, botId: r.botId, enabled: r.enabled, trigger: r.trigger, check: r.check || null, ...routines.routineStats(r), days: Object.entries(days).sort().slice(-14).map(([day, v]) => ({ day, ...v, cost: Math.round(v.cost * 1000) / 1000 })) };
    }) });
  }
  if (p === '/routines' && M === 'POST') return json(res, 200, routines.createRoutine(await readJson(req)));
  if (seg[0] === 'routines' && seg[1]) {
    const r = state.routines.find((x) => x.id === seg[1]); if (!r) return json(res, 404, { error: 'not found' });
    if (M === 'PATCH') { const b = await readJson(req); if (b.model && !knownModel(b.model)) throw bad('model: unknown model'); return json(res, 200, routines.patchRoutine(r, 'check' in b && b.check ? (({ check, ...x }) => x)(b) : b)); } // every field is checked; a bad one is a 400 and changes nothing
    if (M === 'DELETE') { routines.deleteRoutine(r.id); return json(res, 200, { ok: true }); }
    if (seg[2] === 'run' && M === 'POST') { routines.runRoutine(r, '', { manual: true }).catch((e) => safe.report('routine ' + r.id, e)); return json(res, 200, { ok: true }); }
  }
  if (seg[0] === 'hooks' && seg[1] && M === 'POST') { const body = (await readBody(req, 1024 * 1024)).toString(); return json(res, routines.webhook(seg[1], body) ? 200 : 404, { accepted: true }); }

  // ---- devices / inbox / vm
  if (p === '/access' && M === 'GET') return json(res, 200, { ...(await access.list(req)), local: access.localList() });
  // a browser or a program on the server machine itself, approved once by the code it shows (access.mjs)
  if (p === '/access/local' && M === 'POST') { const b = await readJson(req); try { access.localApprove(b.code); } catch (e) { throw bad(e.message); } return json(res, 200, access.localList()); }
  if (seg[0] === 'access' && seg[1] === 'local' && seg[2] && M === 'DELETE') { access.localRevoke(seg[2]); return json(res, 200, access.localList()); }
  if (p === '/access' && M === 'POST') { const b = await readJson(req); try { await access.setBlocked(String(b.ip || ''), !!b.blocked); } catch (e) { throw bad(e.message); } return json(res, 200, { ...(await access.list(req)), local: access.localList() }); }
  if (p === '/watch/face' && M === 'POST') { const b = await readJson(req); try { return json(res, 200, dash.setWatchFace(b)); } catch (e) { throw bad(e.message); } }
  if (p === '/watch/settings' && M === 'POST') { const b = await readJson(req); try { return json(res, 200, dash.setWatchSettings(b)); } catch (e) { throw bad(e.message); } }
  if (p === '/watch/update' && M === 'POST') { const r = dash.requestWatchUpdate(); devices.pushAll({ type: 'watchUpdate', ts: r.at }); return json(res, 200, { ...r, version: update.VERSION }); }
  if (p === '/watch/status' && M === 'POST') return json(res, 200, dash.setWatchStatus(await readJson(req, 20000)));
  if (p === '/watch' && M === 'GET') return json(res, 200, { settings: dash.watchSettings(), status: dash.watchStatus(), face: dash.watchFace(), faceStyles: dash.FACE_STYLES, faceColors: dash.FACE_COLORS, elements: dash.watchElements().map((e) => ({ ...e, bot: getBot(e.botId)?.name || '' })), widgets: dash.publicState().widgets.map((w) => ({ id: w.id, title: w.title, watch: w.watch !== false })) });
  if (seg[0] === 'watch' && seg[1] === 'elements' && seg[2] && M === 'DELETE') return json(res, (await dash.removeWatchElement(seg[2])) ? 200 : 404, { ok: true });
  if (seg[0] === 'devices' && seg[1] && M === 'DELETE') { devices.forgetDevice(seg[1]); return json(res, 200, { ok: true }); }
  if (p === '/inbox' && M === 'DELETE') { state.inbox = []; save(); emit('inbox'); return json(res, 200, { ok: true }); }
  if (p === '/notify/test' && M === 'POST') { devices.notify({ botId: state.bots[0]?.id || '', botName: 'WitBox', title: 'בדיקת התראה', body: 'ההתראות עובדות ✔', priority: 'high' }); return json(res, 200, { ok: true }); }
  // ---- vault
  // ---- dashboard: widgets and suggestions made by the bots
  if (seg[0] === 'dashboard') {
    if (!seg[1] && M === 'GET') return json(res, 200, dash.publicState());
    if (seg[1] === 'widgets' && seg[2]) {
      const w = dash.getWidget(seg[2]); if (!w) return json(res, 404, { error: 'not found' });
      if (seg[3] === 'raw' && M === 'GET') {
        // the page may load from and talk to the widget's own sites only (dashboard.mjs widgetCsp); pictures also from this server
        const host = String(req.headers.host || ''), self = /^(?:[\w.-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i.test(host) ? `${req.socket?.encrypted || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${host}/api/` : '';
        const page = dash.renderWidget(w.id, { theme: url.searchParams.get('theme'), accent: url.searchParams.get('acc'), lang: url.searchParams.get('lang') });
        const h = { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': dash.widgetCsp(w, self), 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', vary: 'Accept-Encoding' };
        const enc = accepts(req.headers['accept-encoding'], 'br') ? 'br' : accepts(req.headers['accept-encoding'], 'gzip') ? 'gzip' : '';
        const z = enc ? await packPage(page, enc).catch(() => null) : null;
        res.writeHead(200, z ? { ...h, 'content-encoding': enc, 'content-length': z.length } : h);
        return res.end(z || page);
      }
      if (seg[3] === 'refresh' && M === 'POST') return json(res, 200, { ok: await dash.refreshWidget(w.id) });
      if (!seg[3] && M === 'PATCH') return json(res, 200, await dash.patchWidget(w.id, await readJson(req)));
      if (!seg[3] && M === 'DELETE') return json(res, 200, { ok: await dash.removeWidget(w.id) });
    }
    if (seg[1] === 'order' && M === 'POST') { const b = await readJson(req); const first = dash.publicState().widgets[0]; if (first) await dash.patchWidget(first.id, { order: b.order || [] }); return json(res, 200, { ok: true }); }
    if (seg[1] === 'suggestions' && seg[2]) {
      const sg = dash.getSuggestion(seg[2]); if (!sg) return json(res, 404, { error: 'not found' });
      if (seg[3] === 'act' && M === 'POST') { // run one of the proposed actions: it becomes a chat message to the bot that suggested it
        const b = await readJson(req); const a = sg.actions[Number(b.index) || 0]; const bot = getBot(sg.botId);
        if (!a || !bot) return json(res, 400, { error: 'no such action' });
        agent.sendMessage(bot, `${a.prompt}\n\n↳ ${sg.title}${sg.text ? ' — ' + sg.text : ''}`, { source: 'chat', via: 'suggestion' }).catch((e) => console.error(e));
        dash.removeSuggestion(sg.id);
        return json(res, 200, { ok: true, botId: bot.id });
      }
      if (!seg[3] && M === 'DELETE') return json(res, 200, { ok: dash.removeSuggestion(sg.id) });
    }
    return json(res, 404, { error: 'not found' });
  }
  if (p === '/vault' && M === 'GET') return json(res, 200, { items: vault.list() });
  if (p === '/vault' && M === 'POST') return json(res, 200, vault.upsert(null, pick(await readJson(req), VAULT_SPEC)));
  if (seg[0] === 'vault' && seg[1]) {
    if (!vault.get(seg[1])) return json(res, 404, { error: 'not found' });
    // The saved password, for the owner's own Settings › Vault (the eye button, after a confirmation there). Only a POST
    // that says so explicitly gets it, never a plain GET; the answer is no-store (json() always is).
    if (seg[2] === 'secret') {
      if (M !== 'POST') return json(res, 405, { error: 'use POST with {"confirm":true}' });
      if ((await readJson(req))?.confirm !== true) return json(res, 400, { error: 'confirm is required' });
      return json(res, 200, { password: vault.reveal(seg[1]) || '' });
    }
    if (M === 'PATCH') return json(res, 200, vault.upsert(seg[1], pick(await readJson(req), VAULT_SPEC)));
    if (M === 'DELETE') { vault.remove(seg[1]); return json(res, 200, { ok: true }); }
  }
  if (p === '/brain/import' && M === 'POST') {
    const b = await readJson(req); if (!String(b.text || '').trim()) return json(res, 400, { error: 'empty' });
    learn.importMemory(b.text).then((line) => devices.notify({ botId: '', botName: 'WitBox', title: 'ייבוא הזיכרון הסתיים', body: line, priority: 'normal' })).catch((e) => devices.notify({ botId: '', botName: 'WitBox', title: 'ייבוא הזיכרון נכשל', body: String(e.message), priority: 'normal' }));
    return json(res, 200, { started: true });
  }
  if (p === '/claude' && M === 'GET') return json(res, 200, await claudeauth.status({ fresh: true }));
  // ---- the Claude sign-in from the app: the link out, the code the approval page shows in (claudeauth.mjs)
  if (seg[0] === 'claude' && seg[1] === 'login') {
    try {
      if (!seg[2] && M === 'POST') return json(res, 200, await claudeauth.login());
      if (!seg[2] && M === 'GET') return json(res, 200, claudeauth.loginState());
      if (!seg[2] && M === 'DELETE') return json(res, 200, claudeauth.loginCancel());
      if (seg[2] === 'code' && M === 'POST') return json(res, 200, claudeauth.loginCode((await readJson(req)).code));
    } catch (e) { if (e.status) return json(res, e.status, { error: String(e.message) }); throw e; }
  }
  if (seg[0] === 'setup') return setup.api(req, res, url, { json, readJson }); // the setup wizard and `witbox setup` (setup.mjs)
  if (p === '/update' && M === 'GET') return json(res, 200, update.status());
  if (p === '/update' && M === 'POST') { const b = await readJson(req); return json(res, 200, b.action === 'install' ? await update.install() : await update.check()); }
  if (p === '/downloads' && M === 'GET') {
    const dir = path.join(ROOT, 'downloads'); const out = [];
    try { for (const f of fs.readdirSync(dir)) { const st = fs.statSync(path.join(dir, f)); out.push({ file: f, size: st.size, mtime: st.mtimeMs }); } } catch {}
    return json(res, 200, { files: out });
  }
  if (p === '/vm' && M === 'POST') {
    const b = await readJson(req), bot = b.botId ? getBot(b.botId) : null;
    if (b.botId && !bot) return json(res, 404, { error: 'no such bot' });
    try { return json(res, 200, await vm.machine(b.action, { bot, wipeHome: !!b.wipeHome, notify: (title, body) => devices.notify({ botId: '', botName: 'WitBox', title, body, priority: 'normal' }) })); }
    catch (e) { if (e.status) return json(res, e.status, { error: e.message }); throw e; }
  }
  if (p === '/vm/bots' && M === 'GET') return json(res, 200, { bots: await vm.pcList() });
  // ---- "My computer": the owner's own desktop inside the bots' computer (mypc.mjs)
  if (seg[0] === 'live') { // WitBox Live: "Control my computer" (live.mjs)
    try {
      if (!seg[1] && M === 'GET') return json(res, 200, live.list(req));
      // every login in allowedLogins is an owner, also here: who started or stopped a session is said in the log
      const who = () => String(req.headers['tailscale-user-login'] || '').replace(/[^\w.@+-]/g, '').slice(0, 120) || (access.clientIp(req) ? 'unknown login' : 'this server');
      if (seg[1] === 'start' && M === 'POST') { const b = await readJson(req), r = live.start(b, req); console.log(`[live] ${who()} (${access.clientIp(req) || 'local'}) started a session of bot ${String(b.botId || '').replace(/[^\w-]/g, '').slice(0, 40)} on ${JSON.stringify(String(r.computer || ''))}`); return json(res, 200, r); }
      if (seg[1] === 'stop' && M === 'POST') { const b = await readJson(req); console.log(`[live] ${who()} (${access.clientIp(req) || 'local'}) stopped ${b.agentId || b.botId ? 'a session' : 'every session'}`); return json(res, 200, live.stop(b)); }
      if (seg[1] === 'voice' && M === 'POST') return json(res, 200, live.voice(await readJson(req), req));
      if (seg[1] === 'heard' && M === 'POST') return json(res, 200, live.heard(await readJson(req), req));
      if (seg[1] === 'desk-say' && M === 'POST') return json(res, 200, live.deskSay(await readJson(req)));
      if (seg[1] === 'tool' && M === 'GET') return live.sendTool(req, res, url.searchParams.get('os'), url.searchParams.get('part'), url.searchParams.get('at')) || json(res, 404, { error: 'not on this server' });
    } catch (e) { return json(res, e.status || 400, { error: String(e.message || e) }); }
  }
  if (seg[0] === 'mypc') {
    try {
      if (!seg[1] && M === 'GET') return json(res, 200, mypc.pub());
      if (!seg[1] && M === 'PATCH') return json(res, 200, await mypc.setSettings(await readJson(req)));
      if (seg[1] === 'clipboard' && M === 'GET') return json(res, 200, await mypc.clipboard(null));
      if (!seg[1] && M === 'POST') {
        const b = await readJson(req), size = { w: b.w, h: b.h, dpr: b.dpr };
        const A = Object.assign(Object.create(null), {
          enable: () => mypc.enable(), disable: () => mypc.disable({ files: b.files === true }), retry: () => mypc.retryInstall(),
          open: () => mypc.open(size), size: () => mypc.resize(size), leave: () => mypc.leave(String(b.choice || '')), keep: () => mypc.keep(),
          clipboard: () => mypc.clipboard(String(b.text ?? '')), type: () => mypc.type(String(b.text ?? '')),
          'share-create': () => mypc.createShare(), 'gpu-test': () => mypc.testGpus(), 'smooth-apply': () => mypc.smoothApply(),
        })[String(b.action || '')]; // no prototype: "constructor" or "toString" is not an action
        if (!A) return json(res, 400, { error: 'unknown action' });
        return json(res, 200, await A());
      }
    } catch (e) { if (e.status) return json(res, e.status, { error: String(e.message) }); throw e; }
    return json(res, 404, { error: 'not found' });
  }
  return json(res, 404, { error: 'not found' });
}

// --- HTTP --------------------------------------------------------------------
// WAV speech -> Ogg/Opus, for clients on a slow link (the watch app, through the phone)
function compactAudio(wav) {
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', ['-loglevel', 'error', '-f', 'wav', '-i', 'pipe:0', '-ac', '1', '-c:a', 'libopus', '-b:a', '24k', '-application', 'voip', '-f', 'ogg', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const out = []; const t = setTimeout(() => ff.kill('SIGKILL'), 20000);
    ff.stdout.on('data', (c) => out.push(c));
    ff.on('error', (e) => { clearTimeout(t); reject(e); });
    ff.on('close', (code) => { clearTimeout(t); const b = Buffer.concat(out); code === 0 && b.length > 200 ? resolve(b) : reject(new Error('ffmpeg exit ' + code)); });
    ff.stdin.on('error', () => {}); ff.stdin.end(wav);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    // on every response: the type that is declared is the type, and no address of this app leaks to another site
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    if (!hostOk(req)) { res.writeHead(421, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('WitBox: this address is not a name of this server. / WitBox: הכתובת הזאת אינה שם של השרת הזה.'); }
    // a WitMesh device that was cut off is told so in the link's own words (its agent then drops its key)
    if (String(req.url).startsWith('/mesh/v1/') && access.blocked(req)) return json(res, 401, { error: 'this device was cut off', code: 'revoked' });
    if (!authorized(req)) { res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }); return res.end(access.blocked(req) ? 'WitBox: this device was disconnected by the owner.' : 'WitBox: access is limited to the owner\'s tailnet identity.'); }
    if (!access.localOk(req) && !/^\/api\/hooks\//.test(String(req.url))) return localGate(req, res);
    access.seen(req);
    let url, pathname; try { url = new URL(req.url, 'http://x'); pathname = decodeURIComponent(url.pathname); } catch { return json(res, 400, { error: 'the address is not valid' }); }
    if (pathname.includes('\0')) return json(res, 400, { error: 'the address is not valid' });
    if (url.pathname.startsWith('/mesh/v1/')) return await meshlink.http(req, res, url); // the door of linked WitMesh agents (meshlink.mjs)
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (pathname === '/downloads/SHA256SUMS' || pathname === '/downloads/SHA256SUMS.sig') return sendFile(res, path.join(update.RELEASES, VERSION, pathname.slice(11)), { download: true }); // the signed list of the release this server runs
    if (pathname.startsWith('/downloads/')) return sendFile(res, inside(DOWNLOADS, pathname.slice(11)), { download: true });
    // the desktop viewer needs noVNC's modules only (core/ and the vendor/ code they import): its own pages (vnc.html,
    // vnc_lite.html…) read a host and a password from the address and are never served on the app's origin
    if (pathname.startsWith('/novnc/')) { const rel = path.posix.normalize(pathname.slice(7)); if (!/^(core|vendor)\/[\w./-]+\.js$/.test(rel)) { res.writeHead(404); return res.end('not found'); } return sendFile(res, inside(NOVNC, rel), { req, csp: appCsp(req) }); }
    if (pathname.startsWith('/assets/')) return sendFile(res, inside(path.join(ROOT, 'assets'), pathname.slice(8)), { req });
    const f = inside(WEB, pathname === '/' ? 'index.html' : pathname.replace(/\/+$/, '') === '/setup' ? 'setup.html' : pathname.slice(1));
    return sendFile(res, f, { csp: appCsp(req), req });
  } catch (e) {
    // the client's mistake is a 4xx with its reason; a fault of ours is logged with its stack and answered without internals
    const status = e?.status || (e?.message === 'path outside workspace' ? 403 : e instanceof URIError ? 400 : e?.code === 'ENOENT' ? 404 : 500);
    if (status >= 500) console.error(req.method, String(req.url).slice(0, 300), e);
    const generic = status >= 500 && (e instanceof TypeError || e instanceof RangeError || e instanceof ReferenceError || e instanceof SyntaxError || e?.code);
    if (!res.headersSent) json(res, status, { error: generic ? 'internal error (see the server log)' : String(e?.message || e).slice(0, 500) }); else res.end();
  }
});

// --- WebSockets --------------------------------------------------------------
// ---- local TTS workers (python, kept loaded; restarted if they die): Piper (Hebrew) and, where it is installed,
// BlueTTS (Hebrew and English, more voices). A voice id names its worker: "piper:shaul", "blue:noa".
const TTS = {
  piper: { sock: path.join(DATA, 'tts.sock'), py: path.join(ROOT, 'tts/src/.venv/bin/python'), args: [path.join(ROOT, 'tts/server.py')], proc: null, ready: false },
  blue: { sock: path.join(DATA, 'tts-blue.sock'), py: path.join(ROOT, 'tts/models/blue/.venv/bin/python'), args: [path.join(ROOT, 'tts/blue_server.py')], tail: [path.join(ROOT, 'tts/models/blue/bundle')], proc: null, ready: false },
};
function startTts(name = 'piper') {
  const w = TTS[name];
  if (!fs.existsSync(w.py) || !fs.existsSync(w.args[0]) || (w.tail && !fs.existsSync(w.tail[0]))) return;
  w.ready = false;
  w.proc = spawn(w.py, [...w.args, w.sock, ...(w.tail || [])], { stdio: ['ignore', 'pipe', 'pipe'] });
  w.proc.stdout.on('data', (d) => { if (String(d).includes('tts ready')) { w.ready = true; console.log(name === 'piper' ? 'TTS worker ready' : `TTS worker ready (${name})`); } });
  w.proc.stderr.on('data', (d) => { const t = String(d).trim(); if (t && !/Warning/i.test(t)) console.error(`tts${name === 'piper' ? '' : ' ' + name}:`, t.slice(0, 300)); });
  w.proc.on('exit', () => { w.ready = false; w.proc = null; setTimeout(() => startTts(name), 5000); });
}
// The voices that are installed here: [{ id, name, nameHe, gender: m | f | '', engine, langs }].
const VOICE_INFO = { shaul: ['Shaul', 'שאול', 'm'], michael: ['Michael', 'מיכאל', 'm'], noa: ['Noa', 'נועה', 'f'], maya: ['Maya', 'מאיה', 'f'], lily: ['Lily', 'לילי', 'f'], tamar: ['Tamar', 'תמר', 'f'], shira: ['Shira', 'שירה', 'f'], yael: ['Yael', 'יעל', 'f'], emma: ['Emma', 'אמה', 'f'], sara: ['Sara', 'שרה', 'f'],
  adam: ['Adam', 'אדם', 'm'], daniel: ['Daniel', 'דניאל', 'm'], david: ['David', 'דוד', 'm'], jonathan: ['Jonathan', 'יונתן', 'm'], ethan: ['Ethan', 'איתן', 'm'], ariel: ['Ariel', 'אריאל', 'm'] };
function ttsVoices() {
  const ls = (dir, ext) => { try { return fs.readdirSync(dir).filter((f) => f.endsWith(ext) && /^[a-z0-9_-]{1,40}$/.test(f.slice(0, -ext.length))).map((f) => f.slice(0, -ext.length)).sort(); } catch { return []; } };
  const row = (engine, n, langs) => { const i = VOICE_INFO[n] || [n[0].toUpperCase() + n.slice(1), n, '']; return { id: engine + ':' + n, name: i[0], nameHe: i[1], gender: i[2], engine, langs }; };
  return [...(TTS.piper.proc ? ls(path.join(ROOT, 'tts/models'), '.onnx').map((n) => row('piper', n, ['he'])) : []), ...(TTS.blue.proc ? ls(path.join(ROOT, 'tts/models/blue/bundle/voices'), '.json').map((n) => row('blue', n, ['he', 'en'])) : [])];
}
const defaultVoice = () => (TTS.blue.proc && fs.existsSync(path.join(ROOT, 'tts/models/blue/bundle/voices/ethan.json')) ? 'blue:ethan' : 'piper:shaul'); // Eitan where the Blue voices are installed
function ttsRequest(body) {
  // the voice asked for, else the one chosen in the settings; a worker that is not up leaves the turn to Piper's Shaul
  let [engine, voice] = String(body.voice || state.settings.ttsVoice || defaultVoice()).split(':');
  if (!Object.hasOwn(TTS, engine) || !TTS[engine].ready || !voice) { engine = 'piper'; voice = 'shaul'; }
  const w = TTS[engine];
  return new Promise((resolve, reject) => {
    if (!w.ready) return reject(new Error('starting'));
    const data = Buffer.from(JSON.stringify({ text: body.text, rate: body.rate, voice }));
    const r = http.request({ socketPath: w.sock, method: 'POST', path: '/', headers: { 'content-type': 'application/json', 'content-length': data.length }, timeout: 30000 }, (resp) => {
      const chunks = []; resp.on('data', (c) => chunks.push(c)); resp.on('end', () => (resp.statusCode === 200 ? resolve(Buffer.concat(chunks)) : reject(new Error(Buffer.concat(chunks).toString().slice(0, 200)))));
    });
    r.on('error', reject); r.on('timeout', () => r.destroy(new Error('timeout'))); r.end(data);
  });
}
startTts('piper'); startTts('blue');
process.on('exit', () => { for (const w of Object.values(TTS)) try { w.proc?.kill(); } catch {} });

const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
const vncViewers = new Map(); // botId -> open desktop viewers
const uiClients = new Set();
bus.on('event', (e) => { const s = JSON.stringify(e.type === 'desktop' && e.desktop ? { ...e, desktop: pubDesk(e.desktop) } : e); for (const ws of uiClients) if (ws.readyState === 1 && ws.bufferedAmount < 8e6) ws.send(s); });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  if (!hostOk(req) || !authorized(req) || !sameOrigin(req)) { console.log(`[ws] rejected ${url.pathname} auth=${authorized(req)} origin=${req.headers.origin || '-'} host=${req.headers.host} xfh=${req.headers['x-forwarded-host'] || '-'}`); socket.destroy(); return; }
  if (!access.localOk(req)) { // from the server machine itself, not approved: a program that sent its own key is told its code
    const k = access.localKey(req), code = k?.how === 'program' ? access.localAsk(req, k.key, k.how) : '';
    try { socket.end(`HTTP/1.1 403 Forbidden\r\n${code ? `X-WitBox-Local-Code: ${code}\r\n` : ''}Content-Length: 0\r\nConnection: close\r\n\r\n`); } catch { socket.destroy(); }
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const p = url.pathname;
    access.track(ws, req); access.localMark(ws, req);
    if (p === '/ws/ui') {
      uiClients.add(ws);
      const t0 = Date.now(); const ua = /Android/.test(req.headers['user-agent'] || '') ? 'android' : 'other';
      ws.on('close', (code) => console.log(`[ui-ws] closed code=${code} after ${Math.round((Date.now() - t0) / 1000)}s (${ua})`));
      const t = setInterval(() => { try { ws.ping(); } catch {} }, 25000);
      ws.on('close', () => { uiClients.delete(ws); clearInterval(t); }); ws.on('error', () => {});
    } else if (p === '/ws/notify') devices.attachNotify(ws, url.searchParams, req.headers);
    else if (p === '/ws/device') devices.attachDevice(ws, url.searchParams, req.headers);
    else if (p === '/ws/live') live.attach(ws, url.searchParams, req); // the tool on the owner's own computer (live.mjs)
    else if (p === '/ws/vnc/mypc') { // the owner's own desktop: no take-over or shared control, only presence (leaving without a choice = sleep)
      const target = mypc.vncTarget(); if (!target) return ws.close();
      const release = mypc.viewerJoin();
      let tcp; try { tcp = net.connect(target); } catch { release(); return ws.close(); }
      // a choice made on another device (close, sleep) ends this view too, like the stream's
      const unreg = mypc.addStream({ stop: () => { try { ws.close(4000, 'left'); } catch {} } });
      tcp.on('data', (d) => { if (ws.readyState === 1) ws.send(d); });
      tcp.on('close', () => ws.close()); tcp.on('error', () => ws.close());
      ws.on('message', (d) => tcp.write(d)); ws.on('close', () => { tcp.destroy(); unreg(); release(); }); ws.on('error', () => tcp.destroy());
    } else if (p === '/ws/mypc/stream') { // smooth mode: the same desktop as H.264 video (stream.mjs)
      const release = mypc.viewerJoin();
      stream.serve(ws, { display: mypc.captureTarget, size: () => { const d = vm.owner.info(); return d.running ? { w: d.width, h: d.height } : null; }, encoder: mypc.encoder, vnc: mypc.vncTarget }, { register: mypc.addStream, onEnd: release });
    } else if (p.startsWith('/ws/vnc/')) {
      const bid = p.slice(8), target = vm.vncTarget(bid);
      if (!target) return ws.close();
      // when the last viewer of a desktop goes away (tab closed, reload, network), the user's control goes with it:
      // a desktop is never left in shared control or taken over with nobody there
      vncViewers.set(bid, (vncViewers.get(bid) || 0) + 1);
      ws.on('close', () => { const n = (vncViewers.get(bid) || 1) - 1; vncViewers.set(bid, n); if (n <= 0) setTimeout(() => { if ((vncViewers.get(bid) || 0) <= 0 && !vm.desktopInfo(bid).teaching) { vm.setShared(bid, false); vm.setTakeover(bid, false); } }, 4000); });
      let tcp; try { tcp = net.connect(target); } catch { return ws.close(); } // a TCP port on loopback (VM) or a private unix socket (containers)
      tcp.on('data', (d) => { if (ws.readyState === 1) ws.send(d); });
      tcp.on('close', () => ws.close()); tcp.on('error', () => ws.close());
      ws.on('message', (d) => tcp.write(d)); ws.on('close', () => tcp.destroy()); ws.on('error', () => tcp.destroy());
    } else ws.close();
  });
});

// ---- damaged data files (persist.mjs): the owner is told — a banner in the app (state.recovery) and a notification —
// and chooses: "fresh" (start that file again; the damaged one stays beside it as <file>.corrupt-<time>), "reload" (the
// owner put a good file back: it is checked, then the server restarts to load it) or "dismiss" (an issue that only informs).
const RECOVERY = {
  state: { file: STATE_PATH, validate: validState, write: () => { saveNow(); if (!setup.pending()) setup.seedMainBot(); emit('bots'); emit('settings'); } },
  providers: providers.recovery, vault: vault.recovery, setup: setup.recovery,
  'vault-key': { file: vault.recovery.keyFile, check: () => { let k; try { k = fs.readFileSync(vault.recovery.keyFile); } catch { return 'the key file is still missing'; } return k.length === 32 ? null : 'the key file is still damaged'; },
    write: () => { const f = vault.recovery.keyFile; if (fs.existsSync(f)) fs.renameSync(f, f + '.corrupt-' + new Date().toISOString().replace(/[:.]/g, '-')); vault.forgetKey(); } },
};
async function recoveryAction(b) {
  const id = String(b.id || ''), action = String(b.action || ''), it = persist.issue(id);
  if (!it) throw bad('no such recovery notice');
  if (action === 'dismiss') { if (it.frozen) throw bad('this one needs a choice: start fresh, or put the file back and reload'); persist.clearIssue(id); emit('recovery', { issues: persist.listIssues() }); return { issues: persist.listIssues() }; }
  const r = Object.hasOwn(RECOVERY, id) ? RECOVERY[id] : null; if (!r || !it.frozen) throw bad('nothing to do for this notice; dismiss it');
  if (action === 'fresh') {
    persist.clearIssue(id);
    try { r.write(); } catch (e) { persist.addIssue(it); throw e; }
    console.log(`[recovery] the owner chose to start ${it.file} fresh (the damaged file is kept as ${it.copy || 'the original'})`);
    emit('recovery', { issues: persist.listIssues() }); return { issues: persist.listIssues() };
  }
  if (action === 'reload') {
    const why = r.check ? r.check() : persist.checkFile(r.file, { validate: r.validate });
    if (why) throw bad((state.settings.language === 'en' ? `${it.file} still cannot be read: ` : `עדיין לא ניתן לקרוא את ${it.file}: `) + why);
    console.log(`[recovery] ${it.file} reads well now; restarting to load it`);
    setTimeout(() => update.restart(), 400);
    return { restarting: true, issues: persist.listIssues() };
  }
  throw bad('action must be one of: fresh, reload, dismiss');
}
function tellRecovery(it) {
  const en = state.settings.language === 'en', when = it.fromAt ? new Date(it.fromAt).toLocaleString(en ? 'en-GB' : 'he-IL', { timeZone: tz() }) : '';
  const t = {
    restored: [`${it.file} was damaged — the backup from ${when} was loaded`, `${it.file} נפגם — נטען הגיבוי מ-${when}`, `Changes made after that backup are missing. The damaged file is kept as ${it.copy}.`, `שינויים שנעשו אחרי הגיבוי חסרים. הקובץ הפגום נשמר בשם ${it.copy}.`],
    recovery: [`${it.file} could not be read — WitBox is in recovery`, `לא ניתן לקרוא את ${it.file} — WitBox במצב שחזור`, `No backup could be loaded, and nothing is saved over the file. Open WitBox to choose: start fresh, or put the file back and reload. The damaged file: ${it.copy}.`, `אף גיבוי לא נטען, ושום דבר לא נשמר על הקובץ. פותחים את WitBox ובוחרים: להתחיל מחדש, או להחזיר את הקובץ ולטעון שוב. הקובץ הפגום: ${it.copy}.`],
    repaired: [`${it.file}: damaged entries were left out`, `${it.file}: רשומות פגומות הושמטו`, `${it.detail}. The file as it was is kept as ${it.copy}.`, `${it.detail}. הקובץ כפי שהיה נשמר בשם ${it.copy}.`],
    'missing-key': [`The vault key (vault.key) is ${/damaged/.test(it.error) ? 'damaged' : 'missing'}`, `מפתח הכספת (vault.key) ${/damaged/.test(it.error) ? 'פגום' : 'חסר'}`, 'Saved passwords and API keys cannot be opened. Put the key file back and reload, or start with a new key (what was sealed with the old one is lost).', 'לא ניתן לפתוח סיסמאות ומפתחות API שמורים. מחזירים את קובץ המפתח וטוענים שוב, או מתחילים עם מפתח חדש (מה שנחתם במפתח הישן יאבד).'],
  }[it.kind];
  if (!t) return;
  try { devices.notify({ botId: '', botName: 'WitBox', title: en ? t[0] : t[1], body: en ? t[2] : t[3], priority: it.frozen ? 'high' : 'normal', url: '/#/' }); } catch (e) { console.error('recovery notice', e.message); }
  emit('recovery', { issues: persist.listIssues() });
}
for (const it of persist.listIssues()) tellRecovery(it);
persist.onIssue(tellRecovery);

// First run: start with one main bot so the dashboard and chat are usable right away — unless the setup wizard of a
// fresh install is still open: then its last step creates the bot, in the language chosen there (setup.mjs).
try { routines.sanitize(); } catch (e) { console.error('routines could not be checked at start-up:', e); state.routines = []; }
try { agent.closeInterrupted(); } catch (e) { console.error('interrupted turns could not be closed:', e); }
if (!setup.pending() && !inRecovery()) setup.seedMainBot(); // (before the socket's restrictive umask below, which would make the new bot's folders unusable)
// Listen on a private unix socket only (mode 600): nothing on the network — not even other local users or the
// shared-computer VM (whose NAT can reach the host's loopback TCP ports) — can connect. `tailscale serve` proxies the
// tailnet HTTPS endpoint to this socket. Set PORT together with WITBOX_DEV=1 to additionally open a loopback TCP port for development.
const SOCK = path.join(DATA, 'server.sock');
try { fs.unlinkSync(SOCK); } catch {}
const prevMask = process.umask(0o177);
bus.on('event', (e) => { if (e.type === 'share-missing') devices.notify({ botId: '', botName: 'WitBox', title: state.settings.language === 'en' ? 'Restart the shared computer' : 'צריך להפעיל מחדש את המחשב המשותף', body: state.settings.language === 'en' ? 'The folders shared between each bot and its computer start working after one restart: Settings → Computer → Restart.' : 'התיקיות המשותפות בין כל בוט למחשב שלו יתחילו לעבוד אחרי הפעלה מחדש אחת: הגדרות ← מחשב ← הפעלה מחדש.', priority: 'normal', url: '/#/settings/computer' }); });
server.listen(SOCK, () => {
  process.umask(prevMask); fs.chmodSync(SOCK, 0o600); console.log('WitBox server on unix:' + SOCK);
  safe.markStarted();
  // without systemd the pid file is how `witbox status|stop|start` find the server: a server that started itself (the
  // in-app update restarts in its own process) says where it is (F34). Under systemd the unit is the record.
  if (!process.env.INVOCATION_ID) try { fs.writeFileSync(path.join(DATA, 'server.pid'), String(process.pid)); } catch {}
  // NET_MODE=builtin: our own tailnet node in front of the socket (nothing starts in the default mode). On a first
  // run the identity let in is the user the node was signed in as — and nobody else.
  netw.start({ ownerSeen: (login) => { if (!state.settings.allowedLogins?.length) { state.settings.allowedLogins = [login]; save(); console.log('access granted to the tailnet owner: ' + login); } } });
  meshlink.start(access);     // the link to WitMesh agents: says where this server is to a WitMesh on this machine
  firstconnect.start(); // a one-click (Docker) install: the one-time page that connects the server to the owner's tailnet
});
// The port answers as the owner to anything on this machine's loopback, so it opens only when asked for twice: PORT and WITBOX_DEV=1.
if (process.env.PORT && process.env.WITBOX_DEV !== '1') console.error('PORT is set, but the development port is opened only together with WITBOX_DEV=1 (it answers as the owner to every local program). Not opened.');
const devServer = !process.env.PORT || process.env.WITBOX_DEV !== '1' ? null : http.createServer((q, s) => server.emit('request', q, s)).on('upgrade', (q, s, h) => server.emit('upgrade', q, s, h)).listen(Number(process.env.PORT), '127.0.0.1', () => console.log('dev TCP port ' + process.env.PORT));
setup.start({ api, allModels }); // a fresh install: the wizard's own loopback address (nothing opens on an existing install)
mobile.start(); desk.start(); update.start(); claudeauth.start(); mypc.start(); // the chat sidebar inside the bots' desktops talks to this (loopback only, per-bot token)
if (!process.env.WITBOX_NO_SCHEDULER) { routines.startScheduler(); learn.startDaily(); connectors.startDaily(); providers.startDaily(); } // WITBOX_NO_SCHEDULER=1: demo / development instance, never runs routines on its own
// First run: nobody is allowed in yet — let in the tailnet user who owns this machine (and nobody else).
if (!state.settings.allowedLogins?.length && netw.MODE !== 'builtin') vm.run('tailscale', ['status', '--json'], { timeout: 8000 }).then((r) => { try { const j = JSON.parse(r.stdout); const login = j.User?.[j.Self?.UserID]?.LoginName; if (login) { state.settings.allowedLogins = [login]; save(); console.log('access granted to the tailnet owner: ' + login); } else console.log('could not detect the tailnet owner; add it to settings.allowedLogins in data/state.json'); } catch { console.log('tailscale is not running: nobody can connect until it is, then restart witbox'); } });
// A planned stop (the service is restarted, an update was installed, ctrl-c): running turns are ended cleanly first —
// each chat says that the server restarted — and the state is on disk before the process goes.
// Then the hand-over (N18): the last save, the listeners closed, and only then the data folder's lock is released — a
// successor (an in-app update without systemd) waits for that lock and for this process to exit before it starts.
const handOver = () => { saveNow(); try { server.close(); devServer?.close(); } catch {} persist.releaseLock(); process.exit(0); };
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { const hard = setTimeout(handOver, 40000); hard.unref?.(); agent.stopAll('restart', 8000).catch(() => {}).then(() => { saveNow(); return vm.shutdown(); }).catch(() => {}).finally(handOver); });
