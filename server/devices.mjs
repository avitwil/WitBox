// Native clients: notification sockets + device-control sockets (see docs/CLIENT_CONTRACT.md)
import crypto from 'node:crypto';
import { state, save, emit, uid, plainKey } from './store.mjs';

const notifySockets = new Map(); // deviceId -> Set<ws>
const deviceSockets = new Map(); // deviceId -> ws
const pending = new Map();       // rid -> {resolve, reject, timer}

// A device says who it is with its id, and proves it with its own key: a secret the app makes for itself and sends in
// the X-WitBox-Device-Key header of its sockets. The first key a device shows is remembered (as a hash), and from then
// on its id is answered only with that key, so one of the owner's devices cannot stand in for another. An app from
// before this sends no key: it connects as before until it is updated and shows one. "Forget" in the settings forgets
// the key with the device.
const keyHash = (k) => crypto.createHash('sha256').update(k).digest('hex');
const keyOf = (headers) => { const k = headers?.['x-witbox-device-key']; return typeof k === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(k) ? k : ''; };
// A device id is what the apps make (a UUID): letters, digits and a few signs. Anything else — "__proto__" above all,
// which as a key of state.devices is Object.prototype itself — is refused. A name and a platform are shown and logged:
// no control characters (a line break would forge a line of the server log), and of a sane length.
const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(id) && plainKey(id);
const label = (s, n) => String(s || '').replace(/\p{C}/gu, '').trim().slice(0, n);
function touchDevice(q, headers) {
  const id = q.get('deviceId'); if (!validId(id)) return null;
  const key = keyOf(headers), known = Object.hasOwn(state.devices, id) ? state.devices[id] : null;
  if (known?.key && (!key || !crypto.timingSafeEqual(Buffer.from(keyHash(key)), Buffer.from(String(known.key).padEnd(64).slice(0, 64))))) {
    console.error(`[devices] a socket for ${JSON.stringify(label(known.name, 80) || id)} without that device's key was refused`);
    return null;
  }
  if (!known) state.devices[id] = { id, firstSeen: Date.now() };
  const d = state.devices[id];
  if (!d.key && key) d.key = keyHash(key);
  d.name = label(q.get('name'), 80) || d.name || id; d.platform = label(q.get('platform'), 24).replace(/[^\w.-]/g, '') || d.platform || 'unknown'; d.lastSeen = Date.now();
  save();
  return d;
}
const keepAlive = (ws) => {
  const t = setInterval(() => { try { ws.send('{"type":"ping"}'); } catch {} }, 25000);
  ws.on('close', () => clearInterval(t));
};

export function attachNotify(ws, q, headers) {
  const d = touchDevice(q, headers); if (!d) return ws.close();
  (notifySockets.get(d.id) || notifySockets.set(d.id, new Set()).get(d.id)).add(ws);
  keepAlive(ws);
  ws.on('message', () => {});
  ws.on('close', () => notifySockets.get(d.id)?.delete(ws));
  ws.on('error', () => {});
}

export function attachDevice(ws, q, headers) {
  const d = touchDevice(q, headers); if (!d) return ws.close();
  const old = deviceSockets.get(d.id); if (old && old !== ws) try { old.close(); } catch {}
  deviceSockets.set(d.id, ws);
  keepAlive(ws);
  emit('devices');
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.type === 'response' && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id); clearTimeout(p.timer);
      m.ok ? p.resolve(m.result || {}) : p.reject(new Error(m.error || 'device error'));
    }
  });
  ws.on('close', () => { if (deviceSockets.get(d.id) === ws) { deviceSockets.delete(d.id); emit('devices'); } });
  ws.on('error', () => {});
}

export function listDevices() {
  return Object.values(state.devices).map(({ key, ...d }) => ({ ...d, online: deviceSockets.has(d.id), notify: (notifySockets.get(d.id)?.size || 0) > 0 }));
}
export function forgetDevice(id) { if (!validId(id) || !Object.hasOwn(state.devices, id)) return; delete state.devices[id]; save(); emit('devices'); }

export function deviceRequest(deviceId, bot, action, timeoutMs = 100000) {
  const ws = deviceSockets.get(deviceId);
  if (!ws) return Promise.reject(new Error('device is offline (the WitBox app must be running on it)'));
  const id = uid(12);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('device did not answer in time')); }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ type: 'request', id, botId: bot.id, botName: bot.name, action }));
  });
}

// a frame for every connected app (the home-screen widgets listen for {type:'changed'})
export function pushAll(obj) { const s = JSON.stringify(obj); for (const set of notifySockets.values()) for (const ws of set) { try { ws.send(s); } catch {} } }

// actions: optional buttons [{id, label, url}] — a client that knows them shows them, opening that address in the app;
// an older client ignores them and the notification's own address offers the same choice (docs/CLIENT_CONTRACT.md §3).
// key: what identifies the item the notification is about at its source (a mail's id, a message's id). The same key
// within 24 hours — from any bot — is the same item: the notification that is already there is brought up to date and
// nothing is pushed again. → the notification, with duplicate: true in that case. Notifications without a key, and two
// notifications with the same text and different keys, are always shown: equal text does not make two items one.
const DUP_MS = 24 * 3600000;
export function notify({ botId, botName, title, body, priority = 'normal', url, actions, tag, key, sourceTs }) {
  const k = key ? String(key).trim().slice(0, 300) : '';
  if (k) {
    const old = state.inbox.find((x) => x.key === k && Date.now() - x.ts < DUP_MS);
    if (old) {
      old.title = title; old.body = body; old.updated = Date.now(); if (priority === 'high') old.priority = 'high'; if (sourceTs) old.sourceTs = sourceTs;
      save(); emit('inbox');
      return { ...old, duplicate: true };
    }
  }
  const n = { type: 'notification', id: uid(12), botId, botName, title, body, priority, url: url || `/#/bot/${botId}`, ts: Date.now(), ...(actions?.length ? { actions } : {}), ...(tag ? { tag } : {}), ...(k ? { key: k } : {}), ...(sourceTs ? { sourceTs } : {}) };
  state.inbox.unshift(n); state.inbox = state.inbox.slice(0, 200); save();
  const s = JSON.stringify(n);
  for (const set of notifySockets.values()) for (const ws of set) { try { ws.send(s); } catch {} }
  emit('notification', { notification: n });
  return n;
}
