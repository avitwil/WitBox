// Devices that reach WitBox over the tailnet, and the owner's switch to cut one off.
// A request that came through the tailnet proxy (`tailscale serve`, or witbox-net) carries the caller's tailnet
// address in X-Forwarded-For: the proxy sets it itself, a client cannot choose it. The owner's login decides who may
// come in (index.mjs, authorized); this file adds "but not from this device": an address in settings.blockedDevices
// is refused, and its open sockets are closed. Requests from the server machine itself carry no such header and are
// never refused here, so the owner can always undo a block from the server.
import net from 'node:net';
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
export const blocked = (req) => { const ip = clientIp(req); return !!ip && blockedList().includes(ip); };

/** Remembers that this device used WitBox (shown as "last used"); written to disk at most once a minute. */
export function seen(req) {
  const ip = clientIp(req); if (!ip) return;
  const c = (state.clients ||= {}), ua = String(req.headers['user-agent'] || ''), app = /WitBox(?:App|Wear)\/([\w.+-]+) \((\w+)\)/.exec(ua);
  const fresh = !c[ip];
  c[ip] = { last: Date.now(), app: app ? app[1] : c[ip]?.app || '', platform: app ? app[2] : c[ip]?.platform || '' };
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
  const ips = node ? node.TailscaleIPs : [ip];   // a device has an IPv4 and an IPv6 address: both go together
  const set = new Set(blockedList()); for (const x of ips) on ? set.add(x) : set.delete(x);
  state.settings.blockedDevices = [...set]; save();
  if (on) for (const x of ips) for (const ws of sockets.get(x) || []) { try { ws.close(4403, 'disconnected by the owner'); } catch {} }
  emit('settings');
  console.log(`[access] device ${ip} ${on ? 'disconnected' : 'allowed again'}`);
}
