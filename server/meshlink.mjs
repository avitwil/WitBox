// The link to WitMesh: WitBox's side of the connection between the two.
//
// WitMesh is one agent installed on a device itself. A WitMesh agent that is linked here treats this server as the
// main one: the central memory is here, and work can be handed from here to the agent on the device. Each agent keeps
// its own memory and goes on working when this server is off; memory is ASKED for when it is needed and never copied
// as a whole, and where two answers differ nothing is overwritten: the owner chooses.
//
//   · the device always calls OUT to this server (JSON over HTTP under /mesh/v1, on the address WitBox already has on
//     the owner's tailnet); this server never dials a device, so nothing new listens anywhere. A WitMesh on the server
//     machine itself may use the server's own socket instead: that is one computer, not a network.
//   · linking happens only after the user said yes on the device. On the same machine (the server's own socket, which
//     only this machine's user reaches) that yes is enough; from another computer the owner also approves here.
//   · a linked agent is shown in WitBox as one more bot: a message to that bot is work for the agent on the device.
//   · its settings can be changed from here. This server only passes the change on: the device applies it, and a
//     change of permissions is confirmed THERE, in the agent's own window, by the same proof WitMesh asks for when the
//     change is made on the device (the computer's password or fingerprint, or the authenticator code and a second
//     device). The computer's password never passes through this server.
//   · a lost device is cut off here: its key stops working, its tailnet addresses are refused by the whole server,
//     and the other linked devices are told.
//
// Protocol "link v1" (docs/MESH_LINK.md). Device side: hello · link/request · link/status · link/poll · link/result ·
// link/leave · link/chat · memory/query · memory/release · memory/decision. "link v1.1" (sections 7 and 8 there): a task
// can be stopped, its answer is shown while it is written, and the bot's chat here and the device's conversation with
// this server are one conversation.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { state, save, emit, uid, plainKey, VERSION, DATA, BRAIN, getBot, createBot, addMessage, updateMessage, messages, clearMessages } from './store.mjs';
import { toolBlock } from './blocks.mjs';
import * as memory from './memory.mjs';
import { notify } from './devices.mjs';
import { guard } from './safe.mjs';

export const PROTO = 1;
const CAPS = ['cancel', 'progress', 'chat', 'bots']; // "link v1.1": what a side must name before it is sent that part
const en = () => state.settings.language === 'en';
const T = (he, e) => (en() ? e : he);
const fail = (status, message, code) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const label = (s, n) => String(s ?? '').replace(/\p{C}/gu, ' ').trim().slice(0, n);
const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(id) && plainKey(id);
const OS_NAMES = ['windows', 'linux', 'android', 'macos'];

// ---- what is kept (state.mesh, in state.json) ----------------------------------------------------------------------
// devices: deviceId -> { id, name, role, kind, os, version, state: waiting|linked|revoked|left, how: local|tailnet,
//                        key (sha256 of the device's key), addrs [tailnet addresses it is pinned to], botId, linkId,
//                        askedAt, linkedAt, lastSeen, settings (the snapshot the device last sent; no secrets) }
// items:   key -> a memory item in WitMesh's shape { key, text, scope:'user', topics, sensitive, at, device, deviceName }
// conflicts: [{ id, key, peer, peerName, at, mine, theirs, topics, sensitive, resolved? }]
function M() {
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (!obj(state.mesh)) state.mesh = {};
  const m = state.mesh;
  if (typeof m.serverId !== 'string' || !/^wb_[a-f0-9]{16}$/.test(m.serverId)) m.serverId = 'wb_' + crypto.randomBytes(8).toString('hex');
  if (!obj(m.devices)) m.devices = {};
  if (!obj(m.items)) m.items = {};
  if (!Array.isArray(m.conflicts)) m.conflicts = [];
  for (const [id, d] of Object.entries(m.devices)) if (!validId(id) || !obj(d)) delete m.devices[id];
  return m;
}
const dev = (id) => (validId(id) && Object.hasOwn(M().devices, id) ? M().devices[id] : null);
const linked = () => Object.values(M().devices).filter((d) => d.state === 'linked');
const serverName = () => label(state.settings.serverName || os.hostname(), 60) || 'WitBox';

// ---- being found by a WitMesh on the same machine -------------------------------------------------------------------
// One small file in the user's own configuration folder says "a WitBox server works here" and where its socket is.
// It holds no secret: the socket itself is what only this machine's user can open.
const ADVERT = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'witbox', 'server.json');
let advertised = '';
let tailnetUrl = '';
async function findUrl() {
  const s = (await import('./net.mjs')).status(); // loaded when first needed: net.mjs reads its mode when it loads
  if (s.mode === 'builtin') return s.url || '';
  try {
    const vm = await import('./vm.mjs'), bin = ['/usr/bin/tailscale', '/usr/sbin/tailscale', '/usr/local/bin/tailscale'].find((f) => fs.existsSync(f)) || 'tailscale';
    const r = await vm.run(bin, ['status', '--json'], { timeout: 8000 }); if (r.code !== 0) return '';
    const dns = String(JSON.parse(r.stdout).Self?.DNSName || '').replace(/\.$/, '');
    return /^[a-z0-9.-]+$/i.test(dns) ? 'https://' + dns : '';
  } catch { return ''; }
}
export const hello = () => ({ proto: PROTO, kind: 'witbox', version: VERSION, serverId: M().serverId, name: serverName(), caps: ['memory', 'task', 'settings', ...CAPS], url: tailnetUrl });
function advertise() {
  if (/^(off|0|false|no)$/i.test(String(process.env.WITBOX_MESH_ADVERTISE || ''))) return;
  const body = JSON.stringify({ product: 'witbox', proto: PROTO, version: VERSION, serverId: M().serverId, name: serverName(), socket: path.join(DATA, 'server.sock'), url: tailnetUrl }, null, 1);
  if (body === advertised) return;
  try {
    const f = ADVERT(); fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.chmodSync(path.dirname(f), 0o700);
    const tmp = f + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, body, { mode: 0o600 }); fs.renameSync(tmp, f); advertised = body;
  } catch (e) { console.error('[mesh] the file that tells a local WitMesh about this server could not be written:', e.message); }
}
// access.mjs (who may reach the server, and the switch that refuses a tailnet address) is handed in by index.mjs and
// not imported here: it loads the network module, which reads its mode once, when it is first loaded.
let access = { clientIp: () => '', setBlocked: () => { throw fail(503, 'the server is still starting'); } };
export function start(acc) {
  if (acc) access = acc;
  M(); advertise();
  const look = guard('mesh link address', async () => { const u = await findUrl(); if (u !== tailnetUrl) { tailnetUrl = u; advertise(); } });
  look(); const t = setInterval(look, 5 * 60000); t.unref?.();
  const sweep = setInterval(guard('mesh link sweep', expire), 60000); sweep.unref?.();
}

// ---- the bot that stands for a linked agent ---------------------------------------------------------------------------
const OS_LABEL = { windows: 'Windows', linux: 'Linux', android: 'Android', macos: 'macOS' };
function ensureBot(d) {
  let bot = d.botId ? getBot(d.botId) : null;
  if (!bot) {
    bot = createBot({ name: label(d.name, 40) || 'WitMesh', title: 'WitMesh · ' + (OS_LABEL[d.os] || d.os || ''), description: T('סוכן WitMesh שמותקן על המכשיר עצמו. הודעה כאן היא עבודה בשביל הסוכן שעל המכשיר.', 'A WitMesh agent installed on the device itself. A message here is work for the agent on the device.') });
    bot.mesh = { deviceId: d.id }; bot.learning = false; bot.modelMode = 'manual'; bot.model = '';
    d.botId = bot.id;
  }
  bot.mesh = { deviceId: d.id }; bot.hidden = false;
  if (d.name && bot.name !== label(d.name, 40)) bot.name = label(d.name, 40);
  bot.title = 'WitMesh · ' + (OS_LABEL[d.os] || d.os || '');
  save(); emit('bots');
  return bot;
}
export const isMeshBot = (bot) => !!bot?.mesh?.deviceId;
export const botOnline = (bot) => { const d = deviceOf(bot); return !!d && d.state === 'linked' && isOnline(d.id); };
export const deviceOf = (bot) => (isMeshBot(bot) ? dev(bot.mesh.deviceId) : null);

// ---- the channel: the device asks "anything for me?" and waits; what is queued goes out with the answer -----------------
const queues = new Map();   // deviceId -> [{ id, type, … }] not yet handed to the device
const pollers = new Map();  // deviceId -> { finish(items), timer }
const waiting = new Map();  // item id -> { deviceId, resolve, reject, timer, onWorking }
const online = new Map();   // deviceId -> last poll (ms)
const fresh = new Map();    // linkId -> the key to hand over once
export const isOnline = (id) => pollers.has(id) || Date.now() - (online.get(id) || 0) < 45000;
function push(deviceId, item) {
  const q = queues.get(deviceId) || queues.set(deviceId, []).get(deviceId); q.push(item);
  const p = pollers.get(deviceId); if (p) p.finish();
}
// News a device must hear even if it is off now (a decision about memory, a device that was cut off): kept with the
// device's record until it next asks.
function tell(d, item) {
  if (!Array.isArray(d.outbox)) d.outbox = [];
  d.outbox.push({ id: 'i_' + uid(12), ...item }); if (d.outbox.length > 200) d.outbox.splice(0, d.outbox.length - 200);
  save(); const p = pollers.get(d.id); if (p) p.finish();
}
/** Hand an item to the device and wait for its answer. */
function ask(deviceId, item, { timeoutMs = 60000, onWorking, onId, replyId, chain = [], depth = 0 } = {}) {
  const d = dev(deviceId);
  if (!d || d.state !== 'linked') return Promise.reject(fail(409, T('המכשיר הזה לא מחובר ל‑WitBox', 'this device is not linked to WitBox')));
  if (!isOnline(deviceId)) return Promise.reject(fail(503, T(`${d.name} לא מחובר כרגע. הסוכן שעליו ממשיך לעבוד לבד; אפשר לנסות שוב כשהמכשיר יחזור.`, `${d.name} is offline right now. Its agent goes on working by itself; try again when the device is back.`), 'offline'));
  const id = 'i_' + uid(12);
  return new Promise((resolve, reject) => {
    // a task that timed out here is stopped on the device too: nobody waits for its answer any more
    const timer = setTimeout(() => { const handed = waiting.get(id)?.handed; waiting.delete(id); unqueue(deviceId, id); stopAsksOf(id); if (handed && item.type === 'task' && can(dev(deviceId), 'cancel')) push(deviceId, { type: 'cancel', id, reason: 'timeout' }); reject(fail(504, T('המכשיר לא ענה בזמן', 'the device did not answer in time'), 'timeout')); }, timeoutMs);
    timer.unref?.();
    waiting.set(id, { deviceId, type: item.type, resolve, reject, timer, onWorking, handed: false, replyId, chain, depth });
    onId?.(id);
    push(deviceId, { id, ...item });
  });
}
const unqueue = (deviceId, id) => { const q = queues.get(deviceId); if (!q) return false; const i = q.findIndex((x) => x.id === id); if (i >= 0) q.splice(i, 1); return i >= 0; };
/** Stop a task that waits for a device's answer: whoever waits gets { state: 'stopped' } now, and the device is told
 *  to stop it (a task that was not handed over yet never leaves). An answer that comes later finds nobody waiting. */
function cancel(id, reason = 'user') {
  const w = waiting.get(id); if (!w || w.type !== 'task') return false;
  clearTimeout(w.timer); waiting.delete(id); stopAsksOf(id); // what the agent asked of the bots for this task stops with it
  if (!unqueue(w.deviceId, id) && w.handed && can(dev(w.deviceId), 'cancel')) push(w.deviceId, { type: 'cancel', id, reason });
  w.resolve({ state: 'stopped', result: '', by: 'witbox' });
  return true;
}
function dropWaiting(deviceId, why) {
  for (const a of asks.values()) if (a.deviceId === deviceId) stopAsk(a);
  for (const [id, w] of waiting) if (w.deviceId === deviceId) { clearTimeout(w.timer); waiting.delete(id); w.reject(fail(409, why)); }
  queues.delete(deviceId);
}

// ---- who is calling ---------------------------------------------------------------------------------------------------
const bearer = (req) => /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(String(req.headers.authorization || ''))?.[1] || '';
/** The linked device a request comes from, or an error: its key, and (over the tailnet) the address it is pinned to. */
function caller(req) {
  const key = bearer(req); if (!key) throw fail(401, 'this device is not linked', 'not-linked');
  const h = sha(key), d = Object.values(M().devices).find((x) => x.key && eq(x.key, h));
  if (!d || d.state !== 'linked') throw fail(401, 'this device is not linked', 'not-linked');
  const ip = access.clientIp(req);
  if (ip) {
    if (!Array.isArray(d.addrs)) d.addrs = [];
    if (!d.addrs.length) { d.addrs = [ip]; save(); }              // the first call over the tailnet says where the device lives there
    else if (!d.addrs.includes(ip)) throw fail(403, 'this key belongs to a device at another tailnet address', 'address');
  } else if (d.how !== 'local') throw fail(403, 'this device is linked over the tailnet', 'address'); // the server's own socket is for the agent of this machine only
  d.lastSeen = Date.now();
  return d;
}

// ---- linking ---------------------------------------------------------------------------------------------------------------
const MODES = ['basic', 'full', 'custom'], LEVELS = ['user', 'admin', 'root'], INBOUND = ['ask', 'allow', 'deny'], ASKS = ['delete', 'send', 'pay', 'install', 'system'];
const O = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const strList = (v, n, len) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, n).map((x) => label(x, len)).filter(Boolean) : []);
/** What the server keeps of the settings a device sends: the fields it knows, cut to size. Anything else is dropped. */
const snapshot = (s) => {
  const str = (v, n = 80) => (typeof v === 'string' ? label(v, n) : '');
  const p = O(s?.permissions), c = O(p.custom), d = O(s?.device), m = O(s?.models), lv = O(s?.levels);
  return { device: { id: str(d.id), name: str(d.name, 60), role: str(d.role, 30), kind: str(d.kind, 20), os: str(d.os, 20) }, version: str(s?.version, 30), lang: s?.lang === 'en' ? 'en' : 'he',
    permissions: { mode: MODES.includes(p.mode) ? p.mode : 'basic', custom: { osLevel: LEVELS.includes(c.osLevel) ? c.osLevel : 'user', ask: Object.fromEntries(ASKS.map((k) => [k, O(c.ask)[k] !== false])), tools: strList(c.tools, 100, 60), apps: strList(c.apps, 200, 120), folders: strList(c.folders, 100, 400) } },
    inbound: { memory: O(s?.inbound).memory !== false, tasks: INBOUND.includes(O(s?.inbound).tasks) ? s.inbound.tasks : 'ask' },
    models: { mode: m.mode === 'manual' ? 'manual' : 'auto', current: str(m.current, 200), accounts: (Array.isArray(m.accounts) ? m.accounts : []).slice(0, 20).map((a) => ({ id: str(O(a).id, 80), kind: str(O(a).kind, 40), name: str(O(a).name, 80), models: strList(O(a).models, 80, 160) })).filter((a) => a.id) },
    levels: { user: true, admin: lv.admin === true, root: lv.root === true },
    tools: (Array.isArray(s?.tools) ? s.tools : []).slice(0, 100).map((t) => ({ name: str(O(t).name, 60), description: str(O(t).description, 200) })).filter((t) => t.name),
    authMethods: strList(s?.authMethods, 6, 20), manyDevices: !!s?.manyDevices, totp: !!s?.totp, managed: !!s?.managed, at: Date.now() };
};
// A device says who it is as { proto, kind, version, caps, device: { id, name, role, os } } (WitMesh's hello()); the
// flat form { deviceId, name, role, kind, os } is read too.
const idOf = (h) => (typeof h?.deviceId === 'string' ? h.deviceId : typeof h?.device?.id === 'string' ? h.device.id : '');
function describe(d, body) {
  const h = O(body?.device), n = O(h.device), pick = (k) => (typeof n[k] === 'string' ? n[k] : h[k]);
  d.name = label(pick('name'), 60) || d.name || d.id; d.role = label(pick('role'), 30) || d.role || 'personal'; d.kind = label(h.kind ?? n.kind, 20) || d.kind || 'desktop';
  d.os = OS_NAMES.includes(pick('os')) ? pick('os') : d.os || 'linux'; d.version = label(h.version, 30) || d.version || '';
  if (body?.settings) d.settings = snapshot(body.settings);
  if (Array.isArray(h.caps)) d.caps = capsOf(h.caps);
}
const capsOf = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && CAPS.includes(x)))] : []);
const can = (d, cap) => Array.isArray(d?.caps) && d.caps.includes(cap);
function approveRecord(d) {
  const key = crypto.randomBytes(32).toString('base64url');
  d.key = sha(key); d.state = 'linked'; d.linkedAt = Date.now(); d.lastSeen = Date.now(); d.outbox = [];
  if (d.linkId) fresh.set(d.linkId, { key, at: Date.now() });
  ensureBot(d); save(); emit('mesh');
  console.log(`[mesh] linked: ${JSON.stringify(d.name)} (${d.os}, ${d.how === 'local' ? 'on this machine' : 'over the tailnet'})`);
  return key;
}
function request(req, body) {
  const h = body?.device, hid = idOf(h);
  if (!h || !validId(hid) || h.proto !== PROTO) throw fail(400, 'bad request');
  const m = M(), ip = access.clientIp(req), local = !ip;
  let d = dev(hid);
  if (d?.state === 'revoked' || (ip && Object.values(m.devices).some((x) => x.state === 'revoked' && (x.addrs || []).includes(ip)))) throw fail(403, 'this device was cut off', 'revoked');
  // a device that is linked and shows its key is only saying hello again; without it, it is asking anew
  if (d?.state === 'linked' && bearer(req)) { const c = caller(req); if (c.id === d.id) { describe(d, body); save(); return { state: 'approved', linkId: d.linkId, serverId: m.serverId, url: tailnetUrl }; } }
  if (!d) {
    if (Object.keys(m.devices).length >= 60) throw fail(429, 'too many devices');
    d = m.devices[hid] = { id: hid, firstSeen: Date.now() };
  }
  if (d.state === 'linked' && !local) {
    // a linked device's name on another tailnet address: not it
    if ((d.addrs || []).length && !d.addrs.includes(ip)) throw fail(403, 'that device is already linked from another tailnet address', 'address');
  }
  describe(d, body);
  const linkId = 'l_' + uid(14);
  if (local) { d.linkId = linkId; d.how = 'local'; d.askAddr = ''; delete d.pending; dropWaiting(d.id, 'the device was linked anew'); const key = approveRecord(d); fresh.delete(linkId); return { state: 'approved', linkId, deviceKey: key, serverId: m.serverId, url: tailnetUrl }; }
  // over the tailnet: the owner approves here as well. A device that was linked stays so (with its old key) until then.
  if (d.state !== 'linked') d.state = 'waiting';
  d.pending = { linkId, addr: ip, at: Date.now() };
  save(); emit('mesh');
  notify({ botId: '', botName: 'WitBox', title: T('מכשיר WitMesh מבקש להתחבר', 'A WitMesh device asks to connect'), body: T(`${d.name} (${OS_LABEL[d.os] || d.os}) מבקש להתחבר לשרת. מאשרים בהגדרות ← WitMesh.`, `${d.name} (${OS_LABEL[d.os] || d.os}) asks to connect to this server. Approve in Settings → WitMesh.`), url: '/#/settings/mesh', tag: 'mesh-link-' + d.id });
  return { state: 'waiting', linkId };
}
function linkStatus(req, id) {
  const ip = access.clientIp(req) || '', d = Object.values(M().devices).find((x) => x.linkId === id || x.pending?.linkId === id || x.denied === id);
  if (!d || !id) throw fail(404, 'unknown');
  if (d.pending?.linkId === id) { if (d.pending.addr !== ip) throw fail(404, 'unknown'); return { state: 'waiting' }; }
  if ((d.askAddr || '') !== ip) throw fail(404, 'unknown');
  if (d.state !== 'linked' || d.linkId !== id) return { state: 'denied' };
  const f = fresh.get(id); fresh.delete(id);
  return { state: 'approved', serverId: M().serverId, url: tailnetUrl, ...(f ? { deviceKey: f.key } : {}) };
}
/** The owner's answer to a device that asked over the tailnet. */
export function decide(deviceId, allow) {
  const d = dev(deviceId); if (!d || !d.pending) throw fail(404, T('אין בקשה שמחכה מהמכשיר הזה', 'no request is waiting from this device'));
  const p = d.pending; delete d.pending;
  if (!allow) { d.denied = p.linkId; d.askAddr = p.addr; if (d.state === 'waiting') d.state = 'left'; save(); emit('mesh'); return { ok: true }; }
  d.addrs = p.addr ? [p.addr] : []; d.linkId = p.linkId; d.how = 'tailnet'; d.askAddr = p.addr;
  dropWaiting(d.id, 'the device was linked anew');
  approveRecord(d);
  return { ok: true, botId: d.botId };
}
function expire() {
  const now = Date.now(); let changed = false;
  for (const d of Object.values(M().devices)) if (d.pending && now - d.pending.at > 15 * 60000) { d.denied = d.pending.linkId; d.askAddr = d.pending.addr; delete d.pending; if (d.state === 'waiting') d.state = 'left'; changed = true; }
  for (const [k, f] of fresh) if (now - f.at > 15 * 60000) fresh.delete(k);
  for (const [k, t] of tickets) if (t.until < now) tickets.delete(k);
  sweepAsks();
  if (changed) { save(); emit('mesh'); }
}

// ---- a lost device --------------------------------------------------------------------------------------------------------
/** Cut a device off: its key is gone, its tailnet addresses are refused by the whole server, the others are told. */
export async function revoke(deviceId) {
  const d = dev(deviceId); if (!d) throw fail(404, T('אין מכשיר כזה', 'no such device'));
  const was = d.state; d.state = 'revoked'; d.revokedAt = Date.now(); delete d.key; delete d.pending;
  const p = pollers.get(d.id); if (p) p.finish([{ type: 'unlinked' }]);
  dropWaiting(d.id, T('המכשיר נותק', 'the device was cut off')); online.delete(d.id);
  const blockedAddrs = [];
  for (const ip of d.addrs || []) { try { await access.setBlocked(ip, true); blockedAddrs.push(ip); } catch (e) { console.error('[mesh] the address of the cut-off device could not be refused:', e.message); } }
  const bot = d.botId ? getBot(d.botId) : null; if (bot) { bot.hidden = true; emit('bots'); }
  for (const o of linked()) tell(o, { type: 'revoked', deviceId: d.id, node: null, name: d.name });
  save(); emit('mesh');
  console.log(`[mesh] cut off: ${JSON.stringify(d.name)}`);
  return { ok: true, was, blocked: blockedAddrs.length };
}
/** Let a cut-off device ask again (it is not linked by this: it has to ask, and be approved, anew). */
export async function unrevoke(deviceId) {
  const d = dev(deviceId); if (!d || d.state !== 'revoked') throw fail(404, T('המכשיר הזה לא מנותק', 'this device is not cut off'));
  for (const ip of d.addrs || []) { try { await access.setBlocked(ip, false); } catch {} }
  d.state = 'left'; d.addrs = []; delete d.revokedAt; save(); emit('mesh');
  return { ok: true };
}
/** Forget a device that is not linked any more (its bot stays, for the conversation; the owner deletes it like any bot). */
export function forget(deviceId) {
  const d = dev(deviceId); if (!d) return { ok: false };
  if (d.state === 'linked') throw fail(409, T('המכשיר מחובר: קודם מנתקים אותו', 'the device is linked: cut it off first'));
  if (d.state === 'revoked') throw fail(409, T('מכשיר שנותק נשאר ברשימה כדי שלא יוכל לחזור. כדי לאפשר לו לבקש שוב בוחרים "לאפשר שוב".', 'A cut-off device stays listed so that it cannot come back. To let it ask again choose "allow again".'));
  delete M().devices[d.id]; save(); emit('mesh'); return { ok: true };
}
/** A bot that stood for a device was deleted: the device is unlinked with it. */
export function botDeleted(bot) {
  const d = deviceOf(bot); if (!d) return;
  if (d.state === 'linked') { const p = pollers.get(d.id); if (p) p.finish([{ type: 'unlinked' }]); dropWaiting(d.id, 'unlinked'); d.state = 'left'; delete d.key; }
  delete d.botId; save(); emit('mesh');
}

// ---- work for the agent on the device ---------------------------------------------------------------------------------------
const running = new Map(); // botId -> { itemId, replyId, msg, tools, text, ending }
/** Hand a task to a linked device's agent → its answer (text). */
export async function task(deviceId, text, { localOnly = false, from = 'WitBox', onWorking, onId, replyId, chat = null, fromBot = null, chain = [], depth = 0, timeoutMs = 30 * 60000 } = {}) {
  const d = dev(deviceId);
  const r = await ask(deviceId, { type: 'task', text: String(text).slice(0, 8000), localOnly: !!localOnly, from: label(from, 60), ...(chat && can(d, 'chat') ? { conv: 'witbox', msgId: chat.msgId, at: chat.at, source: chat.source } : {}), ...(fromBot && can(d, 'bots') ? { source: 'bot', fromBot, depth } : {}) }, { timeoutMs, onWorking, onId, replyId, chain, depth });
  if (r.state === 'stopped') throw Object.assign(fail(409, T('נעצר', 'Stopped'), 'stopped'), { partial: typeof r.result === 'string' ? r.result.slice(0, 400000) : '', by: r.by || 'device' });
  if (r.state === 'refused') throw fail(409, T('הסוכן שעל המכשיר לא קיבל את המשימה: ', 'The agent on the device did not take the task: ') + label(r.result, 400), 'refused');
  if (r.state === 'error') throw fail(502, label(r.result, 600) || 'the device reported an error');
  return typeof r.result === 'string' ? r.result : JSON.stringify(r.result ?? '');
}
const TOOL_STATE = { run: 'running', done: 'done', error: 'error' };
/** A message to the bot that stands for a device (agent.mjs sendMessage hands it here instead of to a model). */
export async function turn(bot, text, ctx = {}) {
  const d = deviceOf(bot), source = ctx.source || 'chat';
  let asked = null;
  if (source === 'chat') asked = addMessage(bot.id, { role: 'user', blocks: [{ type: 'text', text }] });
  else if (source === 'bot') asked = addMessage(bot.id, { role: 'user', from: ctx.fromBot, blocks: [{ type: 'text', text }] });
  const run = { itemId: '', replyId: uid(12), msg: null, tools: [], text: '', ending: '', status: 'thinking', callId: ctx.callId || '' };
  const meta = { source, mesh: true, routine: ctx.routineName, voice: !!ctx.voice };
  running.set(bot.id, run); emit('status', { botId: bot.id, status: 'thinking' });
  const blocks = () => [...run.tools, ...(run.text ? [{ type: 'text', text: run.text }] : [])];
  // the answer while it is written on the device: its text so far and its actions, as the device reports them
  const show = (res) => {
    const txt = typeof res?.text === 'string' ? res.text.slice(0, 400000) : null, tools = Array.isArray(res?.tools) ? res.tools.slice(0, 40) : null;
    if (tools) run.tools = tools.map((t) => toolBlock({ id: label(O(t).id, 60), name: label(O(t).name, 60) || 'tool', input: { title: label(O(t).title, 200) } }, { status: TOOL_STATE[O(t).state] || 'running', mesh: true }));
    if (txt != null) run.text = txt;
    run.status = run.tools.some((t) => t.status === 'running') || !run.text ? 'working' : 'writing'; emit('status', { botId: bot.id, status: run.status });
    if (txt == null && !tools) return;
    if (run.msg) { run.msg.blocks = blocks(); updateMessage(bot.id, run.msg); }
    else if (run.tools.length || run.text) run.msg = addMessage(bot.id, { id: run.replyId, role: 'assistant', status: 'streaming', blocks: blocks(), meta });
  };
  let out = '', error = '', stopped = false;
  try {
    if (!d || d.state !== 'linked') throw fail(409, T('המכשיר הזה כבר לא מחובר ל‑WitBox.', 'This device is no longer linked to WitBox.'));
    if ((ctx.attachments || []).length) throw fail(400, T('קבצים לא עוברים למכשיר דרך הקישור הזה. אפשר לכתוב לסוכן איפה הקובץ נמצא במכשיר.', 'Files do not travel to the device over this link. Tell the agent where the file is on the device.'));
    out = await task(d.id, text, { from: source === 'bot' ? ctx.fromBot || 'a WitBox bot' : source === 'routine' ? 'WitBox (scheduled)' : 'WitBox', onWorking: show, onId: (id) => { run.itemId = id; }, replyId: run.replyId,
      chat: { msgId: asked?.id || '', at: asked?.ts || Date.now(), source: ctx.voice ? 'voice' : source },
      // a teammate bot asked (message_bot): the device is told who, and the request keeps the list of bots it passed through
      fromBot: source === 'bot' ? { id: (ctx.chain || []).at(-1) || '', name: label(ctx.fromBot, 60) } : null, chain: ctx.chain || [], depth: ctx.depth || 0 });
  } catch (e) {
    if (e.code === 'stopped') { stopped = true; if (e.partial) run.text = e.partial; }
    else error = String(e.message || e);
  }
  running.delete(bot.id);
  const live = getBot(bot.id);
  let msg = null;
  // the chat was emptied while the task ran (that also stops it): nothing is written into the empty chat
  const emptied = stopped && asked && !messages(bot.id).some((m) => m.id === asked.id);
  if (live && !emptied) {
    // what the device was in the middle of is closed: an action that was running did not end here
    for (const t of run.tools) if (t.status === 'running') t.status = stopped || error ? 'stopped' : 'done';
    if (!stopped && !error) run.text = out || T('(בוצע; בלי טקסט)', '(done; no text)');
    const note = run.ending ? T('הופסק בגלל הפעלה מחדש של השרת. מה שנכתב עד כה נשמר; שולחים את הבקשה שוב כדי להמשיך.', 'Interrupted by a server restart. What was written so far is kept; send the request again to continue.') : '';
    const end = { status: note || error ? 'error' : stopped ? 'stopped' : 'done', blocks: [...blocks(), ...(error && !note ? [{ type: 'text', text: '⚠️ ' + error }] : [])], ...(note ? { error: note } : {}), meta: { ...meta, ...(note ? { interrupted: 'restart' } : {}) } };
    if (run.msg) { Object.assign(run.msg, end); updateMessage(bot.id, run.msg, { persist: true }); msg = run.msg; }
    else msg = addMessage(bot.id, { id: run.replyId, role: 'assistant', ...end });
    live.lastActivity = Date.now(); if (source !== 'chat') live.unread = (live.unread || 0) + 1; save(); emit('bots');
  }
  emit('status', { botId: bot.id, status: null });
  if (error && source !== 'chat') throw new Error(error);
  return { text: error || stopped ? '' : out, message: msg, noop: false, ...(stopped ? { stopped: true } : {}) };
}
/** Stop pressed in the bot's chat: the turn ends here now, and the device is told to stop the task. → was one running */
export function stop(botId, reason = 'user', callId = '') {
  const r = running.get(botId); if (!r) return false;
  if (callId && r.callId !== callId) return false; // asked to stop one handed-over request, and the bot is busy with another
  if (reason === 'restart') r.ending = reason;
  if (r.itemId) cancel(r.itemId, reason);
  return true;
}
/** The server is going down on purpose: every task that is with a device ends now, with a note in its chat. */
export function stopAll(reason = 'restart') { const ids = [...running.keys()]; for (const id of ids) stop(id, reason); return ids.length; }
export const isRunning = (botId) => running.has(botId);
export const statusOf = (botId) => running.get(botId)?.status || null; // what the app shows for the bot while its task is with the device

// ---- the agent and the bots work together ("link v1.2", docs/MESH_LINK.md section 9) --------------------------------------------
// A linked agent is one of the bot team. A bot reaches it with its own message_bot (agent.mjs → turn() above → a task
// item). The agent reaches a bot here: its question becomes the same teammate message a WitBox bot sends (agent.mjs
// sendMessage, source 'bot'), so the bot works under its own permissions and approvals and the message never carries
// the owner's authority. Stop goes with the work, and a request never returns to a bot it already passed through.
let team = { send: () => Promise.reject(fail(503, 'the server is still starting')), stopCall: () => {}, busy: () => false };
export const setTeam = (t) => { team = t; };
const asks = new Map(); // askId -> { id, deviceId, botId, botName, task, callId, state, text, at, endAt, waiters }
function botsFor(d) {
  return state.bots.filter((b) => !b.hidden && b.id !== d.botId).map((b) => { const od = deviceOf(b);
    return { id: b.id, name: label(b.name, 60), title: label(b.title, 120), description: label(b.description, 300), kind: od ? 'witmesh' : 'witbox', main: state.settings.mainBotId === b.id, busy: !!team.busy(b.id), online: od ? od.state === 'linked' && isOnline(od.id) : true }; });
}
function endAsk(a, st, text) {
  if (a.state !== 'working') return;
  a.state = st; a.text = String(text || '').slice(0, 400000); a.endAt = Date.now();
  for (const w of a.waiters.splice(0)) w();
}
function askBot(d, body) {
  const me = botOf(d), want = typeof body.bot === 'string' ? body.bot.trim().slice(0, 80) : '', text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) throw fail(400, 'the message is empty'); if (text.length > 20000) throw fail(413, 'the message is too long');
  const mates = state.bots.filter((b) => !b.hidden && b.id !== me.id), low = want.toLowerCase();
  const target = want ? mates.find((b) => b.id === want) || mates.find((b) => b.name.toLowerCase() === low) || mates.find((b) => b.name.toLowerCase().includes(low)) : null;
  if (!target) throw fail(404, 'no such bot', 'no-bot');
  // the request this question is part of: a task this server handed to the device (it knows which bots it passed through)
  let chain = [], depth = 0;
  if (body.task != null) { const w = typeof body.task === 'string' ? waiting.get(body.task) : null; if (!w || w.deviceId !== d.id || w.type !== 'task') throw fail(409, 'that task is not running any more', 'no-task'); chain = w.chain || []; depth = w.depth || 0; }
  if (depth >= 2) throw fail(409, 'this request already passed between bots twice', 'depth');
  chain = [...chain, me.id];
  if (chain.includes(target.id)) throw fail(409, `${target.name} is already part of this request: it is waiting for this agent's answer`, 'loop');
  let open = 0; for (const a of asks.values()) if (a.deviceId === d.id && a.state === 'working') open++;
  if (open >= 4) throw fail(429, 'this device already has 4 questions open', 'busy');
  const a = { id: 'q_' + uid(14), deviceId: d.id, botId: target.id, botName: target.name, task: typeof body.task === 'string' ? body.task : '', callId: uid(10), state: 'working', text: '', at: Date.now(), endAt: 0, waiters: [] };
  asks.set(a.id, a);
  const limit = setTimeout(() => { if (a.state === 'working') { team.stopCall(a.callId, a.botId); endAsk(a, 'error', 'the bot did not answer in time'); } }, 30 * 60000); limit.unref?.();
  // what a device's agent writes may come from anywhere it read: the bot treats it as outside content (egress.mjs)
  Promise.resolve().then(() => team.send(target, text, { source: 'bot', fromBot: me.name, depth: depth + 1, chain, callId: a.callId, outside: true }))
    .then((r) => endAsk(a, r?.stopped ? 'stopped' : 'done', r?.text || (r?.stopped ? '' : '(no reply)')), (e) => endAsk(a, 'error', String(e?.message || e)))
    .finally(() => clearTimeout(limit));
  console.log(`[mesh] ${JSON.stringify(d.name)} asks the bot ${JSON.stringify(target.name)}`);
  return { askId: a.id, state: 'working', bot: { id: target.id, name: target.name } };
}
const askOf = (d, id) => { const a = asks.get(id); if (!a || a.deviceId !== d.id) throw fail(404, 'unknown question'); return a; };
const askView = (a) => ({ state: a.state, text: a.text, bot: { id: a.botId, name: a.botName } });
async function askState(d, req, id, wait) {
  const a = askOf(d, id), ms = Math.min(50, Math.max(0, wait)) * 1000;
  if (a.state === 'working' && ms) await new Promise((done) => { const t = setTimeout(go, ms); function go() { clearTimeout(t); const i = a.waiters.indexOf(go); if (i >= 0) a.waiters.splice(i, 1); done(); } a.waiters.push(go); req.on('close', go); });
  return askView(a);
}
function stopAsk(a) { if (a.state !== 'working') return false; team.stopCall(a.callId, a.botId); endAsk(a, 'stopped', ''); return true; }
function askStop(d, id) { return { ok: stopAsk(askOf(d, id)) }; }
/** A task ended or was stopped: the questions the agent asked for it stop with it. */
function stopAsksOf(taskId) { for (const a of asks.values()) if (a.task === taskId) stopAsk(a); }
function sweepAsks() { const now = Date.now(); for (const [id, a] of asks) if (a.endAt && now - a.endAt > 10 * 60000) asks.delete(id); }

// ---- one conversation on both sides ---------------------------------------------------------------------------------------------
// The bot's chat here and the device's conversation with this server are the same conversation. Each side keeps its
// own copy: a task carries the id and time of the owner's message here; the device reports the turns of that same
// conversation that were written on the device; and it can ask for what was said here while it was away. Only that
// one conversation crosses: the device's other conversations stay on the device.
const textOf = (m) => (m.blocks || []).filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
const botOf = (d) => { const bot = d.botId ? getBot(d.botId) : null; if (!bot) throw fail(409, 'this device has no bot here', 'no-bot'); return bot; };
function chatIn(d, body) {
  const bot = botOf(d);
  if (body.cleared === true) { stop(bot.id); clearMessages(bot.id); return { ok: true, taken: 0 }; } // emptied on the device: emptied here (the bot's memory still finds what was said)
  const have = new Set(messages(bot.id).map((m) => m.meta?.deviceMsgId).filter(Boolean));
  let taken = 0, answers = 0;
  for (const m of (Array.isArray(body.messages) ? body.messages : []).slice(0, 50)) {
    if (!m || !validId(m.id) || !['user', 'assistant'].includes(m.role) || typeof m.text !== 'string' || !m.text.trim() || have.has(m.id)) continue;
    have.add(m.id);
    const at = Number(m.at), now = Date.now();
    addMessage(bot.id, { role: m.role, ...(m.role === 'assistant' ? { status: 'done' } : {}), ts: at > 0 && at <= now ? at : now, blocks: [{ type: 'text', text: m.text.slice(0, 20000) }], meta: { mesh: true, onDevice: true, deviceMsgId: m.id, source: m.source === 'voice' ? 'voice' : 'chat' } });
    taken++; if (m.role === 'assistant') answers++;
  }
  if (taken) { bot.lastActivity = Date.now(); if (answers) bot.unread = (bot.unread || 0) + answers; save(); emit('bots'); }
  return { ok: true, taken };
}
function chatOut(d, url) {
  const bot = botOf(d), after = Number(url.searchParams.get('after')) || 0, limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));
  const all = messages(bot.id).filter((m) => (m.role === 'user' || m.role === 'assistant') && m.status !== 'streaming' && (m.ts || 0) > after)
    .map((m) => ({ id: m.id, role: m.role, text: textOf(m).slice(0, 20000), at: m.ts || 0, from: m.meta?.onDevice ? 'device' : 'witbox', ...(m.meta?.deviceMsgId ? { deviceMsgId: m.meta.deviceMsgId } : {}) }))
    .filter((m) => m.text).sort((a, b) => a.at - b.at);
  return { messages: all.slice(0, limit), more: all.length > limit };
}
/** The owner emptied the bot's chat here: the device empties its copy of that conversation. */
export function chatCleared(bot) { const d = deviceOf(bot); if (d && d.state === 'linked' && can(d, 'chat')) tell(d, { type: 'chat-cleared' }); }

// ---- settings of the agent, changed from here -------------------------------------------------------------------------------
// The device owns its settings; this server only passes a change on. A change of permissions (or of what other
// devices may ask, the agent's role or kind) is NOT decided here and no proof for it is typed here: the device shows
// a card in its own window, and the owner confirms it there by the device's own rule — the computer's password or
// fingerprint on one device; the authenticator code and a yes from a second device when there are several. The
// computer's password never travels through this server. Only an authenticator code may be passed along (it is used
// for the code part there); it is not kept and not logged.
/** Checks a change before it is sent → { patch, protected: bool }. Unknown fields are refused, not dropped silently. */
export function cleanPatch(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw fail(400, 'bad settings');
  const only = (o, keys, where) => { if (!o || typeof o !== 'object' || Array.isArray(o)) throw fail(400, where + ' must be an object'); for (const k of Object.keys(o)) if (!keys.includes(k)) throw fail(400, 'unknown setting: ' + label(where ? where + '.' + k : k, 60)); return o; };
  const strs = (v, n, len, what) => { if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw fail(400, what + ' must be a list of text'); return v.slice(0, n).map((x) => label(x, len)).filter(Boolean); };
  only(b, ['device', 'lang', 'models', 'permissions', 'inbound'], '');
  const p = {}; let prot = false;
  if ('device' in b) { const d = only(b.device, ['name', 'role', 'kind'], 'device'); p.device = {};
    if ('name' in d) { p.device.name = label(d.name, 40); if (!p.device.name) throw fail(400, 'the name is empty'); }
    if ('role' in d) { if (typeof d.role !== 'string' || !/^[a-z]{2,30}$/.test(d.role)) throw fail(400, 'unknown role'); p.device.role = d.role; prot = true; }
    if ('kind' in d) { if (!['desktop', 'server'].includes(d.kind)) throw fail(400, 'unknown kind'); p.device.kind = d.kind; prot = true; }
    if (!Object.keys(p.device).length) delete p.device; }
  if ('lang' in b) { if (!['he', 'en'].includes(b.lang)) throw fail(400, 'unknown language'); p.lang = b.lang; }
  if ('models' in b) { const m = only(b.models, ['mode', 'current'], 'models'); p.models = {};
    if ('mode' in m) { if (!['auto', 'manual'].includes(m.mode)) throw fail(400, 'unknown model mode'); p.models.mode = m.mode; }
    if ('current' in m) { if (typeof m.current !== 'string' || m.current.length > 200 || /\p{C}/u.test(m.current)) throw fail(400, 'unknown model'); p.models.current = m.current; }
    if (!Object.keys(p.models).length) delete p.models; }
  if ('permissions' in b) { const q = only(b.permissions, ['mode', 'custom'], 'permissions'); if (!MODES.includes(q.mode)) throw fail(400, 'unknown permission mode');
    p.permissions = { mode: q.mode }; prot = true;
    if ('custom' in q) { const c = only(q.custom, ['osLevel', 'ask', 'tools', 'apps', 'folders'], 'permissions.custom'), a = only(c.ask ?? {}, ASKS, 'permissions.custom.ask');
      if (!LEVELS.includes(c.osLevel)) throw fail(400, 'unknown level');
      for (const k of Object.keys(a)) if (typeof a[k] !== 'boolean') throw fail(400, 'permissions.custom.ask.' + k + ' must be true or false');
      p.permissions.custom = { osLevel: c.osLevel, ask: Object.fromEntries(ASKS.map((k) => [k, a[k] !== false])), tools: strs(c.tools ?? [], 100, 60, 'tools'), apps: strs(c.apps ?? [], 200, 120, 'apps'), folders: strs(c.folders ?? [], 100, 400, 'folders') }; }
    else if (q.mode === 'custom') throw fail(400, 'a custom permission mode needs its choices'); }
  if ('inbound' in b) { const i = only(b.inbound, ['memory', 'tasks'], 'inbound'); if (!INBOUND.includes(i.tasks) || typeof i.memory !== 'boolean') throw fail(400, 'unknown choice for what other devices may ask'); p.inbound = { memory: i.memory, tasks: i.tasks }; prot = true; }
  if (!Object.keys(p).length) throw fail(400, 'nothing to change');
  return { patch: p, protected: prot };
}
// the only proof that may pass through this server: a code from the authenticator app
const cleanAuth = (a) => { const code = typeof a?.code === 'string' ? a.code.replace(/\s/g, '') : ''; return /^\d{6,8}$/.test(code) ? { method: 'totp', code } : null; };
const approving = new Map(); // deviceId -> since (ms): a change waits for the owner's approval on the device
/** Change the agent's settings from WitBox. Resolves when the device applied it (for permissions: after the owner
 *  confirmed on the device, up to ten minutes) → { ok, settings }. */
export async function changeSettings(deviceId, body) {
  const d = dev(deviceId); if (!d || d.state !== 'linked') throw fail(409, T('המכשיר הזה לא מחובר ל‑WitBox', 'this device is not linked to WitBox'));
  if (body?.auth && typeof body.auth === 'object' && ('password' in body.auth || body.auth.method === 'password')) throw fail(400, T('סיסמת המחשב לא עוברת דרך השרת. את השינוי מאשרים במכשיר עצמו.', 'The computer\'s password does not travel through the server. The change is confirmed on the device itself.'), 'no-password');
  const { patch, protected: prot } = cleanPatch(body?.patch), auth = prot ? cleanAuth(body?.auth) : null;
  if (prot && approving.has(d.id)) throw fail(409, T('שינוי קודם עדיין מחכה לאישור במכשיר', 'an earlier change still waits for approval on the device'), 'waiting');
  let r;
  try {
    r = await ask(d.id, { type: 'settings', patch, auth }, { timeoutMs: prot ? 11 * 60000 : 60000, onWorking: (res) => { if (res?.needs === 'local-approval' && !approving.has(d.id)) { approving.set(d.id, Date.now()); emit('mesh'); } } });
  } finally { if (approving.delete(d.id)) emit('mesh'); }
  if (r.state !== 'done') {
    const res = O(r.result), reason = label(res.reason ?? res.error ?? (typeof r.result === 'string' ? r.result : ''), 300);
    const said = reason === 'timeout' ? T('אף אחד לא אישר את השינוי במכשיר בזמן.', 'Nobody confirmed the change on the device in time.') : /^unknown:/.test(reason) ? T('המכשיר לא מכיר את ההגדרה: ', 'The device does not know this setting: ') + reason.slice(8) : reason || T('המכשיר לא קיבל את השינוי', 'the device did not accept the change');
    throw fail(r.state === 'refused' ? 403 : 502, said, reason === 'timeout' ? 'timeout' : 'refused');
  }
  if (O(r.result).settings) { d.settings = snapshot(r.result.settings); describe(d, { device: { device: r.result.settings.device, kind: O(r.result.settings.device).kind } }); ensureBot(d); }
  save(); emit('mesh');
  return { ok: true, settings: d.settings };
}

// ---- memory: asked when needed, never copied whole; a difference is the owner's to settle -----------------------------------
// Topics a role is handed without asking (WitMesh core/memory.mjs ROLES): the same rule on both sides.
const COMMON = ['identity', 'preferences'];
const ROLE_TOPICS = { personal: [...COMMON, 'personal', 'family', 'calendar', 'contacts', 'home', 'shopping', 'media'], work: [...COMMON, 'work', 'projects', 'clients', 'calendar', 'contacts', 'code'],
  developer: [...COMMON, 'code', 'projects', 'work', 'ops'], home: [...COMMON, 'home', 'media', 'family', 'shopping'], server: [...COMMON, 'ops', 'code', 'projects'] };
const TOPICS = new Set(Object.values(ROLE_TOPICS).flat().concat(['health', 'finance']));
export const normKey = (k) => String(k || '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '.').replace(/^\.+|\.+$/g, '').slice(0, 80);
const sameText = (a, b) => String(a).trim().replace(/\s+/g, ' ').toLowerCase() === String(b).trim().replace(/\s+/g, ' ').toLowerCase();
const hashOf = (key, text) => sha(key + '\n' + String(text).trim().replace(/\s+/g, ' ').toLowerCase()).slice(0, 24);
const pub = (i) => ({ id: 'wb_' + sha(i.key).slice(0, 12), key: i.key, text: i.text, scope: 'user', topics: i.topics || [], sensitive: !!i.sensitive, at: i.at, device: i.device, deviceName: i.deviceName });
function cleanItem(r, fallback = {}) {
  const key = normKey(r?.key), text = typeof r?.text === 'string' ? r.text.trim().slice(0, 4000) : '';
  if (!key || !text || r.scope === 'device' || !plainKey(key)) return null;
  const topics = [...new Set((Array.isArray(r.topics) ? r.topics : []).filter((t) => typeof t === 'string' && TOPICS.has(t)))];
  return { key, text, topics: topics.length ? topics : ['personal'], sensitive: !!r.sensitive, at: Number(r.at) > 0 ? Number(r.at) : Date.now(), device: label(r.device, 80) || fallback.device || M().serverId, deviceName: label(r.deviceName, 60) || fallback.deviceName || serverName() };
}
// the central items are also a note in the shared brain, so the bots' own memory finds them like any other note
const NOTE = () => path.join(BRAIN, 'Knowledge', 'WitMesh.md');
function writeNote() {
  try {
    const items = Object.values(M().items).sort((a, b) => a.key.localeCompare(b.key));
    const body = '---\ntags: [witmesh]\n---\n# WitMesh\n\n' + T('מה שהסוכנים שעל המכשירים והשרת יודעים במשותף על המשתמש. נכתב על ידי WitBox; שינוי כאן לא משנה את הזיכרון.', 'What the agents on the devices and this server know in common about the user. Written by WitBox; an edit here does not change the memory.') + '\n\n'
      + items.filter((i) => !i.sensitive).map((i) => `- **${i.key}**: ${i.text.replace(/\s*\n\s*/g, ' ')} _(${new Date(i.at).toISOString().slice(0, 10)}, ${i.deviceName})_`).join('\n') + '\n';
    fs.mkdirSync(path.dirname(NOTE()), { recursive: true }); fs.writeFileSync(NOTE(), body); emit('brain', {});
  } catch (e) { console.error('[mesh] the WitMesh note could not be written:', e.message); }
}
function put(item) { M().items[item.key] = item; save(); writeNote(); emit('mesh'); return item; }
const words = (t) => new Set(memory.words(String(t || '')));
function searchItems(q, limit = 12) {
  const qs = words(q); if (!qs.size) return [];
  return Object.values(M().items).map((i) => { const ws = words(i.key.replace(/\./g, ' ') + ' ' + i.text + ' ' + (i.topics || []).join(' ')); let s = 0; for (const w of qs) if (ws.has(w)) s++; return { i, s }; })
    .filter((x) => x.s > 0).sort((a, b) => b.s - a.s || b.i.at - a.i.at).slice(0, limit).map((x) => x.i);
}
const tickets = new Map(); // ticket -> { deviceId, keys:Set, until }
/** What this server answers a device that asks (by words, or for exact keys). Sensitive items, and ones outside the
 *  asking agent's role, are named without their text: they move only when the user approves on the asking device. */
function answer(d, body) {
  const role = ROLE_TOPICS[body?.role] ? body.role : ROLE_TOPICS[d.role] ? d.role : 'personal', allowed = new Set(ROLE_TOPICS[role]);
  const q = typeof body?.q === 'string' ? body.q.slice(0, 500) : '', keys = (Array.isArray(body?.keys) ? body.keys : []).slice(0, 50).map(normKey).filter(Boolean);
  const m = M(), found = new Map();
  for (const k of keys) if (Object.hasOwn(m.items, k)) found.set(k, m.items[k]);
  if (q) for (const i of searchItems(q)) found.set(i.key, i);
  const items = [], held = [];
  for (const i of found.values()) {
    const why = i.sensitive ? 'sensitive' : !(i.topics || []).some((t) => allowed.has(t)) ? 'outside-role' : '';
    if (why) held.push({ id: pub(i).id, key: i.key, topics: i.topics || [], why, at: i.at, hash: hashOf(i.key, i.text) }); else items.push(pub(i));
  }
  let ticket = '';
  if (held.length) { ticket = uid(16); tickets.set(ticket, { deviceId: d.id, keys: new Set(held.map((h) => h.key)), ids: new Map(held.map((h) => [h.id, h.key])), until: Date.now() + 10 * 60000 }); }
  // notes of the shared brain that fit the question: background to read, not items to keep (they have no key)
  let notes = [];
  const bot = d.botId ? getBot(d.botId) : null;
  if (q && bot && body?.notes !== false) { try { notes = memory.search(bot, q, { scope: 'brain', limit: 4, skip: ['Knowledge/WitMesh.md'] }).map((h) => ({ title: label(h.title, 120), src: h.src, text: String(h.text).slice(0, 1200), at: h.ts || 0 })); } catch {} }
  return { items, held, ticket, notes };
}
function release(d, body) {
  const t = tickets.get(body?.ticket); if (!t || t.deviceId !== d.id || t.until < Date.now()) throw fail(403, 'the request expired');
  tickets.delete(body.ticket);
  const m = M(), items = (Array.isArray(body.ids) ? body.ids : []).map((id) => t.ids.get(id)).filter((k) => k && Object.hasOwn(m.items, k)).map((k) => pub(m.items[k]));
  console.log(`[mesh] ${items.length} held memory item(s) were given to ${JSON.stringify(d.name)} after the user's approval there`);
  return { items };
}
function raise(mine, theirs, d) {
  const m = M(), open = m.conflicts.find((c) => !c.resolved && c.key === mine.key && c.peer === d.id);
  const c = { id: open?.id || 'c_' + uid(8), key: mine.key, peer: d.id, peerName: d.name, at: Date.now(),
    mine: { text: mine.text, at: mine.at, device: mine.device, deviceName: mine.deviceName }, theirs: { text: theirs.text || '', at: theirs.at || 0, device: theirs.device || d.id, deviceName: theirs.deviceName || d.name, hidden: !theirs.text },
    topics: mine.topics || [], sensitive: !!(mine.sensitive || theirs.sensitive) };
  if (open) Object.assign(open, c); else m.conflicts.push(c);
  if (m.conflicts.length > 300) m.conflicts.splice(0, m.conflicts.length - 300);
  return c;
}
/** Take in what a device answered: what is new is adopted; where the two differ a conflict waits for the owner. */
function takeIn(remote, d) {
  const adopted = [], conflicts = [], m = M();
  for (const r of Array.isArray(remote) ? remote.slice(0, 60) : []) {
    const item = cleanItem(r, { device: d.id, deviceName: d.name }); if (!item) continue;
    const mine = Object.hasOwn(m.items, item.key) ? m.items[item.key] : null;
    if (!mine) { m.items[item.key] = item; adopted.push(item); continue; }
    if (sameText(mine.text, item.text)) continue;
    conflicts.push(raise(mine, item, d));
  }
  if (adopted.length || conflicts.length) { save(); if (adopted.length) writeNote(); emit('mesh'); }
  return { adopted, conflicts };
}
/** "Check with the devices": ask every linked device that is online what it knows about q (or exact keys). */
export async function askDevices(q, keys = [], only = null) {
  const out = { asked: 0, adopted: 0, conflicts: 0, held: 0, offline: [] };
  for (const d of linked()) {
    if (only && d.id !== only) continue;
    if (!isOnline(d.id)) { out.offline.push(d.name); continue; }
    const r = await ask(d.id, { type: 'memory-query', q: String(q || '').slice(0, 500), keys: keys.slice(0, 50).map(normKey).filter(Boolean), role: 'server' }, { timeoutMs: 30000 }).catch(() => null);
    if (!r || r.state !== 'done' || !r.result || typeof r.result !== 'object') continue;
    out.asked++;
    const t = takeIn(r.result.items, d); out.adopted += t.adopted.length; out.conflicts += t.conflicts.length;
    // items the device holds back: a different answer there (known by its hash only) is a conflict too, with the text hidden
    const m = M();
    for (const h of Array.isArray(r.result.held) ? r.result.held.slice(0, 60) : []) {
      const k = normKey(h?.key), mine = k && Object.hasOwn(m.items, k) ? m.items[k] : null;
      if (!mine) { out.held++; continue; }
      if (typeof h.hash === 'string' && h.hash !== hashOf(mine.key, mine.text)) { raise(mine, { text: '', at: Number(h.at) || 0, sensitive: true }, d); out.conflicts++; save(); emit('mesh'); }
    }
  }
  return out;
}
/** The owner settled a conflict here: mine | theirs | text. Every linked device is told what was decided. */
export function resolveConflict(id, choice, text) {
  const m = M(), c = m.conflicts.find((x) => x.id === id && !x.resolved); if (!c) throw fail(404, T('אין סתירה פתוחה כזאת', 'no such open conflict'));
  if (choice === 'theirs' && !c.theirs.text) throw fail(400, T('המכשיר לא שיתף את התשובה שלו (היא מסומנת שם כרגישה). אפשר לכתוב את התשובה הנכונה.', 'The device did not share its answer (it is marked sensitive there). Type the right answer instead.'));
  const chosen = choice === 'mine' ? c.mine.text : choice === 'theirs' ? c.theirs.text : String(text || '').trim().slice(0, 4000);
  if (!chosen) throw fail(400, T('לא נבחרה תשובה', 'nothing chosen'));
  const item = put({ key: c.key, text: chosen, topics: c.topics, sensitive: c.sensitive, at: Date.now(), device: m.serverId, deviceName: serverName() });
  for (const x of m.conflicts) if (!x.resolved && x.key === c.key) Object.assign(x, { resolved: true, resolvedAt: item.at, choice: x.id === id ? choice : 'settled' });
  save(); emit('mesh');
  // the device the other answer came from always hears the decision; the rest only when the item is not sensitive
  const told = []; for (const d of linked()) if (!item.sensitive || d.id === c.peer) { tell(d, { type: 'memory-decision', item: pub(item) }); told.push(d.name); }
  return { item: pub(item), told };
}
/** A device tells what the user decided there. */
function decision(d, body) {
  const item = cleanItem(body?.item, { device: d.id, deviceName: d.name }); if (!item) throw fail(400, 'bad item');
  put(item);
  for (const c of M().conflicts) if (!c.resolved && c.key === item.key) Object.assign(c, { resolved: true, resolvedAt: item.at, choice: 'remote' });
  // the other linked devices hear it from here (each goes on holding its own memory). A sensitive item is not passed
  // around: a device that needs it asks, and gets it only after the user approves there.
  if (!item.sensitive) for (const o of linked()) if (o.id !== d.id) tell(o, { type: 'memory-decision', item: pub(item) });
  save(); emit('mesh');
  return { ok: true };
}
export function forgetItem(key) { const k = normKey(key), m = M(); if (!Object.hasOwn(m.items, k)) return { ok: false }; delete m.items[k]; save(); writeNote(); emit('mesh'); return { ok: true }; }

// ---- what the app shows ------------------------------------------------------------------------------------------------------
export function list() {
  const m = M();
  return { serverId: m.serverId, url: tailnetUrl,
    devices: Object.values(m.devices).map((d) => ({ id: d.id, name: d.name, role: d.role, kind: d.kind, os: d.os, version: d.version || '', state: d.state, how: d.how || '', botId: d.botId && getBot(d.botId) ? d.botId : '',
      pending: !!d.pending, online: d.state === 'linked' && isOnline(d.id), approving: approving.has(d.id), linkedAt: d.linkedAt || 0, lastSeen: d.lastSeen || 0, revokedAt: d.revokedAt || 0, addrs: d.addrs || [], settings: d.settings || null }))
      .sort((a, b) => (b.pending - a.pending) || (b.online - a.online) || (b.lastSeen - a.lastSeen)),
    items: Object.values(m.items).map(pub).sort((a, b) => b.at - a.at), conflicts: m.conflicts.filter((c) => !c.resolved) };
}
export const forBot = (bot) => { const d = deviceOf(bot); return d ? list().devices.find((x) => x.id === d.id) || null : null; };

// ---- the device's door: /mesh/v1/… -----------------------------------------------------------------------------------------------
const send = (res, status, obj) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
const readBody = (req, max = 2e6) => new Promise((resolve, reject) => { const chunks = []; let n = 0; req.on('data', (c) => { n += c.length; if (n > max) { reject(fail(413, 'too large')); req.destroy(); } else chunks.push(c); }); req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject); });
/** Serves one request of a device (index.mjs calls it after its own checks: host name, the owner's tailnet identity). */
export async function http(req, res, url) {
  try {
    const p = url.pathname, m = req.method;
    // a page of some site is never a device: a browser says where a request comes from, a device's agent does not
    if (req.headers.origin || /^(cross-site|same-site|same-origin)$/.test(String(req.headers['sec-fetch-site'] || ''))) throw fail(403, 'not for web pages');
    if (m === 'GET' && p === '/mesh/v1/hello') return send(res, 200, hello());
    let body = null;
    if (m === 'POST') {
      if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) throw fail(415, 'JSON only');
      const raw = (await readBody(req)).toString('utf8'); try { body = raw ? JSON.parse(raw) : {}; } catch { throw fail(400, 'bad json'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'bad json');
    } else if (m !== 'GET') throw fail(405, 'GET or POST');
    if (m === 'POST' && p === '/mesh/v1/link/request') return send(res, 200, request(req, body));
    if (m === 'GET' && p === '/mesh/v1/link/status') return send(res, 200, linkStatus(req, String(url.searchParams.get('id') || '')));

    const d = caller(req);
    if (m === 'POST' && p === '/mesh/v1/link/poll') {
      if (body.settings) { d.settings = snapshot(body.settings); describe(d, { device: { device: body.settings.device, kind: O(body.settings.device).kind } }); const bot = d.botId ? getBot(d.botId) : null; if (!bot || bot.name !== label(d.name, 40)) ensureBot(d); }
      if (Array.isArray(body.caps)) d.caps = capsOf(body.caps);
      const was = isOnline(d.id); online.set(d.id, Date.now()); if (!was) emit('mesh');
      const old = pollers.get(d.id); if (old) old.finish([]);
      const wait = Math.min(50, Math.max(0, Number(body.wait) || 0)) * 1000;
      const take = () => { const q = [...(Array.isArray(d.outbox) ? d.outbox : []), ...(queues.get(d.id) || [])]; queues.delete(d.id); if (d.outbox?.length) { d.outbox = []; save(); } for (const i of q) { const w = waiting.get(i.id); if (w) w.handed = true; } return q; };
      const ready = take(); if (ready.length || !wait) return send(res, 200, { items: ready });
      await new Promise((done) => {
        let over = false;
        const finish = (items) => { if (over) return; over = true; clearTimeout(timer); if (pollers.get(d.id) === me) pollers.delete(d.id); online.set(d.id, Date.now()); if (!res.writableEnded) send(res, 200, { items: items || take() }); done(); };
        const timer = setTimeout(() => finish([]), wait), me = { finish };
        pollers.set(d.id, me);
        req.on('close', () => { if (over) return; over = true; clearTimeout(timer); if (pollers.get(d.id) === me) pollers.delete(d.id); done(); });
      });
      return;
    }
    if (m === 'POST' && p === '/mesh/v1/link/result') {
      const w = waiting.get(body.id); if (!w || w.deviceId !== d.id) return send(res, 200, { ok: false });
      if (body.state === 'working') { try { w.onWorking?.(O(body.result)); } catch {} return send(res, 200, { ok: true }); }
      if (!['done', 'refused', 'error', 'stopped'].includes(body.state)) throw fail(400, 'unknown state');
      clearTimeout(w.timer); waiting.delete(body.id); if (w.type === 'task') stopAsksOf(body.id); w.resolve({ state: body.state, result: body.result });
      return send(res, 200, { ok: true, ...(body.state === 'done' && w.replyId ? { msgId: w.replyId } : {}) }); // msgId: the answer's id in the bot's chat here
    }
    if (m === 'POST' && p === '/mesh/v1/link/leave') {
      const pl = pollers.get(d.id); if (pl) pl.finish([]);
      dropWaiting(d.id, T('המכשיר התנתק', 'the device left')); d.state = 'left'; delete d.key; online.delete(d.id); save(); emit('mesh');
      console.log(`[mesh] ${JSON.stringify(d.name)} left`);
      return send(res, 200, { ok: true });
    }
    if (m === 'GET' && p === '/mesh/v1/bots') { const me = botOf(d); return send(res, 200, { me: { id: me.id, name: label(me.name, 60) }, bots: botsFor(d) }); }
    if (m === 'POST' && p === '/mesh/v1/bots/ask') return send(res, 200, askBot(d, body));
    if (m === 'GET' && p === '/mesh/v1/bots/ask') return send(res, 200, await askState(d, req, String(url.searchParams.get('id') || ''), Number(url.searchParams.get('wait')) || 0));
    if (m === 'POST' && p === '/mesh/v1/bots/ask/stop') return send(res, 200, askStop(d, String(body.id || '')));
    if (m === 'POST' && p === '/mesh/v1/link/chat') return send(res, 200, chatIn(d, body));
    if (m === 'GET' && p === '/mesh/v1/link/chat') return send(res, 200, chatOut(d, url));
    if (m === 'POST' && p === '/mesh/v1/memory/query') return send(res, 200, answer(d, body));
    if (m === 'POST' && p === '/mesh/v1/memory/release') return send(res, 200, release(d, body));
    if (m === 'POST' && p === '/mesh/v1/memory/decision') return send(res, 200, decision(d, body));
    throw fail(404, 'not found');
  } catch (e) {
    const status = e?.status || 500; if (status >= 500) console.error('[mesh]', req.method, String(req.url).slice(0, 200), e);
    if (!res.headersSent) send(res, status, { error: status >= 500 ? 'internal error' : String(e.message || e).slice(0, 300), ...(e?.code ? { code: e.code } : {}) });
  }
}
export const _test = { M, snapshot, cleanItem, answer, takeIn, pub, hashOf, waiting, queues, asks };
