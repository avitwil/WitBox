// Devices that reach WitBox over the tailnet, and the owner's switch to cut one off.
// A request that came through the tailnet proxy (`tailscale serve`, or witbox-net) carries the caller's tailnet
// address in X-Forwarded-For: the proxy sets it itself, a client cannot choose it. The owner's login decides who may
// come in (index.mjs, authorized); this file adds "but not from this device": an address in settings.blockedDevices
// is refused, and its open sockets are closed. Requests from the server machine itself carry no such header and are
// never refused here, so the owner can always undo a block from the server.
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { state, save, emit } from './store.mjs';
import * as vm from './vm.mjs';
import * as netw from './net.mjs';

// the service's PATH has no sbin, where some systems keep the tailscale program
const TAILSCALE = () => ['/usr/bin/tailscale', '/usr/sbin/tailscale', '/usr/local/bin/tailscale', '/sbin/tailscale', '/bin/tailscale'].find((f) => fs.existsSync(f)) || 'tailscale';
const sockets = new Map();   // tailnet address -> Set of open web sockets
let lastSave = 0;

/** The caller's tailnet address, or '' for a request made on the server machine itself. */
export function clientIp(req) {
  // the front proxy (tailscale serve, or the built-in node) writes the peer it saw as the LAST address; anything
  // before it came with the request and proves nothing
  const ip = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
  return net.isIP(ip) ? ip : '';
}
const blockedList = () => Array.isArray(state.settings.blockedDevices) ? state.settings.blockedDevices : [];
// A device has two tailnet addresses (IPv4 and IPv6), and MagicDNS gives both: blocking one must block the other. In
// system mode they come from `tailscale status`; the built-in node has no such list, so its proxy names all the addresses
// of the device a request came from, in Tailscale-Node-Addrs (net/proxy.go, from WhoIs; the proxy drops every
// Tailscale-* header a client sends, so only the proxy can set it). Trusted in the built-in mode only.
const nodeAddrs = (req) => (netw.MODE !== 'builtin' ? [] : String(req.headers['tailscale-node-addrs'] || '').split(',').map((x) => x.trim().replace(/\/\d+$/, '')).filter((x) => net.isIP(x)).slice(0, 8));
export const blocked = (req) => { const ip = clientIp(req); if (!ip) return false; const bl = blockedList(); return bl.includes(ip) || nodeAddrs(req).some((x) => bl.includes(x)); };

/** Remembers that this device used WitBox (shown as "last used"); written to disk at most once a minute. */
export function seen(req) {
  const ip = clientIp(req); if (!ip) return;
  const c = (state.clients ||= {}), ua = String(req.headers['user-agent'] || ''), app = /WitBox(?:App|Wear)\/([\w.+-]+) \((\w+)\)/.exec(ua);
  const fresh = !c[ip];
  const addrs = nodeAddrs(req).filter((x) => x !== ip), sib = addrs.length ? addrs : c[ip]?.addrs; // the device's other addresses (built-in mode)
  c[ip] = { last: Date.now(), app: app ? app[1] : c[ip]?.app || '', platform: app ? app[2] : c[ip]?.platform || '', ...(sib?.length ? { addrs: sib } : {}) };
  if (fresh || Date.now() - lastSave > 60000) { lastSave = Date.now(); save(); }
}
export function track(ws, req) {
  const ip = clientIp(req); if (!ip) return;
  (sockets.get(ip) || sockets.set(ip, new Set()).get(ip)).add(ws);
  ws.on('close', () => { const s = sockets.get(ip); if (s) { s.delete(ws); if (!s.size) sockets.delete(ip); } });
}

async function tailnet() {
  if (netw.MODE === 'builtin') return null;   // the built-in node has no list of the tailnet's devices to offer
  try { const r = await vm.run(TAILSCALE(), ['status', '--json'], { timeout: 8000 }); return r.code === 0 ? JSON.parse(r.stdout) : null; } catch { return null; }
}

/** Every device of the owner on the tailnet, and every address that used WitBox: { devices, me }. */
export async function list(req) {
  const t = await tailnet(), me = clientIp(req), rows = new Map(), bl = blockedList(), c = state.clients || {};
  const allowed = (state.settings.allowedLogins || []).map((x) => String(x).toLowerCase());
  const add = (n, self) => {
    const ips = n.TailscaleIPs || [], ip = ips.find((x) => net.isIPv4(x)) || ips[0]; if (!ip) return;
    const login = String(t.User?.[n.UserID]?.LoginName || '').toLowerCase();
    if (!self && !allowed.includes(login)) return;   // another person's device shared into the tailnet: it cannot come in anyway
    const used = ips.map((x) => c[x]).filter(Boolean).sort((a, b) => b.last - a.last)[0];
    rows.set(ip, { ip, ips, name: n.HostName || String(n.DNSName || '').split('.')[0] || ip, os: n.OS || '', server: !!self, online: self ? true : !!n.Online,
      lastSeen: n.LastSeen && !/^0001/.test(n.LastSeen) ? Date.parse(n.LastSeen) : 0, lastUsed: used?.last || 0, app: used?.app || '', platform: used?.platform || '',
      open: ips.some((x) => sockets.has(x)), blocked: ips.some((x) => bl.includes(x)), me: !!me && ips.includes(me) });
  };
  if (t) { if (t.Self) add(t.Self, true); for (const n of Object.values(t.Peer || {})) add(n, false); }
  const known = new Set([...rows.values()].flatMap((r) => r.ips));
  for (const ip of new Set([...Object.keys(c), ...bl])) if (!known.has(ip)) rows.set(ip, { ip, ips: [ip], name: ip, os: c[ip]?.platform || '', server: false, online: sockets.has(ip), lastSeen: 0, lastUsed: c[ip]?.last || 0, app: c[ip]?.app || '', platform: c[ip]?.platform || '', open: sockets.has(ip), blocked: bl.includes(ip), me: ip === me });
  const devices = [...rows.values()].sort((a, b) => (b.server - a.server) || (b.me - a.me) || (b.online - a.online) || (Math.max(b.lastUsed, b.lastSeen) - Math.max(a.lastUsed, a.lastSeen)));
  return { devices, me, tailnet: !!t };
}

/** Cuts a device off (or lets it back in). The server itself cannot be cut off. */
export async function setBlocked(ip, on) {
  if (!net.isIP(String(ip))) throw new Error('bad address');
  const t = await tailnet(), self = t?.Self?.TailscaleIPs || [];
  if (on && self.includes(ip)) throw new Error('the server cannot be disconnected');
  const node = t ? [t.Self, ...Object.values(t.Peer || {})].find((n) => (n?.TailscaleIPs || []).includes(ip)) : null;
  // a device has an IPv4 and an IPv6 address: both go together (built-in mode: the ones its proxy named, see nodeAddrs)
  const ips = node ? node.TailscaleIPs : [ip, ...(Array.isArray(state.clients?.[ip]?.addrs) ? state.clients[ip].addrs.filter((x) => net.isIP(x)) : [])];
  const set = new Set(blockedList()); for (const x of ips) on ? set.add(x) : set.delete(x);
  state.settings.blockedDevices = [...set]; save();
  if (on) for (const x of ips) for (const ws of sockets.get(x) || []) { try { ws.close(4403, 'disconnected by the owner'); } catch {} }
  emit('settings');
  console.log(`[access] device ${ip} ${on ? 'disconnected' : 'allowed again'}`);
}

// ---- requests that come from the server machine itself, through the tailnet front -------------------------------
// The front (`tailscale serve`, or the built-in node) names the tailnet device a connection came from and signs it
// with that device's owner. A connection that starts on the server machine itself (to the server's own tailnet
// address) is therefore signed with the owner's login, whoever on the machine made it: also a program inside a bot's
// computer, whose traffic leaves through this machine's network (NAT). The bots' firewalls refuse those addresses;
// this is the second wall, in the server: such a request is served only when it carries a key the owner approved
// once. A browser gets its key as a cookie from the page that asks for the approval; a program (the WitBox Live tool)
// sends its own in X-WitBox-Local. The owner approves by the code shown there, from another device (Settings →
// Devices) or in a terminal on the server (`witbox allow CODE`, over the server's own socket). Nothing inside a bot's
// computer can read the owner's browser profile or the server's socket, so it cannot get an approved key.
// Requests on the server's own socket (no front) are not touched: only this machine's own user reaches it.
const GATE_OFF = /^(off|0|false|no)$/i.test(String(process.env.WITBOX_LOCAL_GATE || ''));
const EXTRA_SELF = String(process.env.WITBOX_SELF_ADDRS || '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => net.isIP(x));
let selfAt = 0, selfSet = new Set();
const self = () => { if (Date.now() - selfAt > 60000) { selfAt = Date.now(); try { selfSet = new Set([...vm.serverAddrs(), ...EXTRA_SELF].map((x) => x.toLowerCase())); } catch {} } return selfSet; };
export function fromThisMachine(req) {
  if (GATE_OFF) return false;
  const ip = clientIp(req).toLowerCase(); if (!ip) return false;
  const s = self(); return s.has(ip) || nodeAddrs(req).some((x) => s.has(x.toLowerCase()));
}
const KEY_RE = /^[A-Za-z0-9_-]{32,64}$/;
const hashOf = (key) => crypto.createHash('sha256').update('witbox-local:' + key).digest('hex');
/** The key a request carries: { key, how } — a program's header, else the browser's cookie. */
export function localKey(req) {
  const hv = String(req.headers['x-witbox-local'] || '');
  if (KEY_RE.test(hv)) return { key: hv, how: 'program' };
  const m = /(?:^|;\s*)wb_local=([A-Za-z0-9_-]{32,64})(?:;|$)/.exec(String(req.headers.cookie || ''));
  return m ? { key: m[1], how: 'browser' } : null;
}
const approvedList = () => (Array.isArray(state.localAccess) ? state.localAccess : (state.localAccess = []));
const pending = new Map();           // hash -> { code, at, label, how }
const PENDING_MS = 15 * 60000, PENDING_MAX = 24;
const CODE_ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
const newCode = () => { let c; do { c = Array.from(crypto.randomBytes(6), (b) => CODE_ABC[b % 32]).join(''); } while ([...pending.values()].some((p) => p.code === c)); return c; };
const labelOf = (req, how) => {
  const ua = String(req.headers['user-agent'] || '');
  if (how === 'program') return String(req.url || '').startsWith('/ws/live') ? 'WitBox Live' : req.headers['x-witbox-device-key'] ? 'WitBox app' : (/^([\w-]{1,30})\//.exec(ua)?.[1] || 'program').slice(0, 40);
  const b = /(Edg|OPR|Firefox|Chrome|Safari)\/[\d.]+/.exec(ua)?.[1]; const app = /WitBoxApp\//.test(ua);
  return app ? 'WitBox app' : ({ Edg: 'Edge', OPR: 'Opera' })[b] || b || 'browser';
};
/** May this request be served? Always, unless it came from the server machine through the front without an approved key. */
export function localOk(req) {
  if (!fromThisMachine(req)) return true;
  const k = localKey(req); if (!k) return false;
  const row = approvedList().find((r) => r.h === hashOf(k.key)); if (!row) return false;
  if (Date.now() - (row.last || 0) > 3600000) { row.last = Date.now(); save(); }
  return true;
}
/** The code under which a key waits for the owner's approval (made on first sight, kept for 15 minutes). */
export function localAsk(req, key, how) {
  const h = hashOf(key), now = Date.now();
  for (const [k, p] of pending) if (now - p.at > PENDING_MS) pending.delete(k);
  let p = pending.get(h);
  if (!p) {
    while (pending.size >= PENDING_MAX) pending.delete(pending.keys().next().value); // the oldest goes
    p = { code: newCode(), at: now, label: labelOf(req, how), how }; pending.set(h, p);
    console.log(`[access] a ${how} on the server machine (${p.label}) asks for access; it shows an approval code`);
    emit('local-access', { waiting: pending.size });
  }
  return p.code;
}
export const newLocalKey = () => crypto.randomBytes(32).toString('base64url');
/** The owner typed the code shown on the server machine's screen. */
export function localApprove(code) {
  const c = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const hit = [...pending].find(([, p]) => p.code === c && Date.now() - p.at <= PENDING_MS);
  if (!hit) throw new Error(state.settings.language === 'en' ? 'No request is waiting with this code. The code is shown on the server machine and is good for 15 minutes.' : 'אין בקשה שמחכה עם הקוד הזה. הקוד מוצג במכונת השרת ותקף ל‑15 דקות.');
  const [h, p] = hit; pending.delete(h);
  const list = approvedList(); if (!list.some((r) => r.h === h)) list.push({ h, at: Date.now(), last: Date.now(), label: p.label, how: p.how });
  if (list.length > 50) list.splice(0, list.length - 50);
  save(); emit('local-access', { waiting: pending.size });
  console.log(`[access] approved: ${p.how} on the server machine (${p.label})`);
  return { ok: true, label: p.label };
}
export const localList = () => ({ on: !GATE_OFF, waiting: [...pending.values()].filter((p) => Date.now() - p.at <= PENDING_MS).length, approved: approvedList().map((r) => ({ id: r.h.slice(0, 16), at: r.at, last: r.last || 0, label: r.label || '', how: r.how || 'browser' })) });
export function localRevoke(id) {
  const list = approvedList(), i = list.findIndex((r) => r.h.slice(0, 16) === String(id)); if (i < 0) return { ok: false };
  const [r] = list.splice(i, 1); save(); console.log(`[access] taken back: ${r.how || 'browser'} on the server machine (${r.label || ''})`);
  // its open sockets go too: they were opened under the key that is no longer good
  for (const ip of self()) for (const ws of sockets.get(ip) || []) if (ws.wbLocal === r.h) { try { ws.close(4403, 'approval taken back'); } catch {} }
  return { ok: true };
}
/** Marks a socket with the key it was opened under, so taking the approval back closes it. */
export function localMark(ws, req) { const k = fromThisMachine(req) ? localKey(req) : null; if (k) ws.wbLocal = hashOf(k.key); }
