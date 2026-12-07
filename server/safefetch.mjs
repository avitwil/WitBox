// Fetching an address that a model (or a page a model wrote) chose, from the server: only the public internet, ever.
// The name is resolved ONCE, every address it resolves to is checked, and the connection is made to that checked
// address (the name still travels as Host and TLS server name) — so a name that answers "public" to the check and
// "127.0.0.1" to the connection (DNS rebinding) gets nowhere. Every redirect is a new address and is checked again.
// Used by the WebFetch tool (engine/builtins.mjs) and by GET /api/img (index.mjs).
import dns from 'node:dns/promises';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';

const v4 = (ip) => { const p = ip.split('.').map(Number); return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? p : null; };
function forbidden4(ip) {
  const p = v4(ip); if (!p) return true; const [a, b, c] = p;
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
}
// an IPv6 address as its eight 16-bit groups (an embedded dotted quad becomes the last two)
function groups6(ip) {
  let s = ip.toLowerCase().replace(/%.*$/, '');
  const dot = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dot) { const p = v4(dot[1]); if (!p) return null; s = s.slice(0, -dot[1].length) + ((p[0] << 8) | p[1]).toString(16) + ':' + ((p[2] << 8) | p[3]).toString(16); }
  const halves = s.split('::'); if (halves.length > 2) return null;
  const a = halves[0] ? halves[0].split(':') : [], b = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const g = halves.length === 2 ? [...a, ...Array(8 - a.length - b.length).fill('0'), ...b] : a;
  if (g.length !== 8 || g.some((x) => !/^[0-9a-f]{1,4}$/.test(x))) return null;
  return g.map((x) => parseInt(x, 16));
}
/** true when an address is NOT on the public internet: loopback, private, link-local, CGNAT, metadata, multicast,
 *  documentation ranges, and every IPv6 form that carries an IPv4 address inside it (mapped, compatible, NAT64, 6to4, Teredo). */
export function forbiddenIp(ip) {
  const v = net.isIP(String(ip)); if (!v) return true;
  if (v === 4) return forbidden4(ip);
  const g = groups6(ip); if (!g) return true;
  const quad = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return g[5] === 0xffff ? forbidden4(quad) : true; // ::ffff:a.b.c.d (mapped) · ::a.b.c.d, ::, ::1
  if (g[0] === 0x64 && g[1] === 0xff9b) return true;            // 64:ff9b::/96 and 64:ff9b:1::/48 — NAT64: an IPv4 address behind a translator
  if (g[0] === 0x2002) return true;                              // 6to4
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8)) return true; // Teredo, documentation
  if ((g[0] & 0xfe00) === 0xfc00) return true;                   // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true; // link-local, site-local
  if ((g[0] & 0xff00) === 0xff00) return true;                   // multicast
  return (g[0] & 0xe000) !== 0x2000;                             // only 2000::/3 is global unicast
}

const NOT_PUBLIC = 'that address is not on the public internet';
/** A link-local address (169.254.0.0/16, fe80::/10): where a host's or a cloud's own management service answers. */
export function linkLocalIp(ip) {
  const v = net.isIP(String(ip)); if (!v) return false;
  if (v === 4) return /^169\.254\./.test(ip);
  const g = groups6(ip); if (!g) return false;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return (g[6] >> 8) === 169 && (g[6] & 255) === 254;
  return (g[0] & 0xffc0) === 0xfe80;
}
/** For an address the owner typed for a model provider: a private or local one is fine (a model on this machine or on
 *  the home network), a link-local one never is. Throws with a plain message. */
export async function assertNotLinkLocal(u, { lookup = dns.lookup } = {}) {
  let url; try { url = new URL(String(u)); } catch { return; }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let ips = []; try { ips = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true }); } catch { return; } // a name that does not resolve fails by itself later
  if (ips.some((a) => linkLocalIp(a.address))) throw new Error('that address is not one a model provider can have');
}
/** Parse and check an address → { url, address, family }: the one IP the request will be made to. Throws otherwise. */
export async function resolvePublic(u, { httpsOnly = false, lookup = dns.lookup, allow = null } = {}) {
  const url = u instanceof URL ? u : new URL(String(u));
  if (!(httpsOnly ? /^https:$/ : /^https?:$/).test(url.protocol)) throw new Error(httpsOnly ? 'only https addresses can be fetched' : 'only http and https addresses can be fetched');
  if (url.username || url.password) throw new Error('an address with a user name or a password in it is not fetched');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const ips = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await lookup(host, { all: true });
  const bad = (ip) => (allow ? !allow(ip) : forbiddenIp(ip));
  if (!ips.length || ips.some((a) => bad(a.address))) throw new Error(NOT_PUBLIC);
  return { url, address: ips[0].address, family: ips[0].family || net.isIP(ips[0].address) };
}

function once(target, { headers, timeoutMs, maxBytes, signal }) {
  const { url, address, family } = target;
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    // the connection goes to the address that was checked; the name is used only for Host and for the certificate
    const req = mod.request(url, { method: 'GET', headers: { 'accept-encoding': 'gzip, deflate, br', ...headers }, lookup: (_h, o, cb) => (o?.all ? cb(null, [{ address, family }]) : cb(null, address, family)), agent: false, signal, timeout: timeoutMs }, (res) => {
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      const body = enc === 'gzip' ? res.pipe(zlib.createGunzip()) : enc === 'br' ? res.pipe(zlib.createBrotliDecompress()) : enc === 'deflate' ? res.pipe(zlib.createInflate()) : res;
      const chunks = []; let n = 0, truncated = false;
      const done = () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), truncated });
      body.on('data', (c) => { if (truncated) return; if (n + c.length > maxBytes) { chunks.push(c.subarray(0, maxBytes - n)); n = maxBytes; truncated = true; req.destroy(); done(); } else { chunks.push(c); n += c.length; } });
      body.on('end', () => { if (!truncated) done(); }); body.on('error', (e) => (truncated || chunks.length ? done() : reject(e)));
      if (res.statusCode >= 300 && res.statusCode < 400) { res.resume(); }
    });
    req.on('timeout', () => req.destroy(new Error('the address did not answer in time')));
    req.on('error', reject);
    req.end();
  });
}

/**
 * GET a public address. → { status, headers, url (after redirects), body: Buffer, truncated }.
 * opts: headers, timeoutMs (whole request, default 30 s), maxBytes (default 2 MB; more is cut and `truncated` set),
 * httpsOnly, maxRedirects (5), signal. `lookup` and `allow` exist for tests only.
 */
export async function safeFetch(u, opts = {}) {
  const { headers = {}, timeoutMs = 30000, maxBytes = 2e6, maxRedirects = 5 } = opts;
  const deadline = Date.now() + timeoutMs;
  let target = await resolvePublic(u, opts);
  for (let i = 0; ; i++) {
    const left = deadline - Date.now(); if (left <= 0) throw new Error('the address did not answer in time');
    const r = await once(target, { headers, timeoutMs: left, maxBytes, signal: opts.signal });
    const loc = r.headers.location;
    if (r.status < 300 || r.status >= 400 || !loc) return { ...r, url: target.url.href };
    if (i >= maxRedirects) throw new Error('too many redirects');
    target = await resolvePublic(new URL(loc, target.url), opts); // a redirect is a new address: checked like the first
  }
}
