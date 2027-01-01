// The link to WitMesh (server/meshlink.mjs): WitBox's side. A server is started on a throw-away data folder; the test
// plays the tailnet front (X-Forwarded-For and the login, as `tailscale serve` sets them) and plays the devices.
//   node tests/meshlink.test.mjs        WB_TEST_PORT=<port> to choose the port
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..'), PORT = Number(process.env.WB_TEST_PORT || 47981), BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.homedir(), '.cache/wbml-')), DATA = path.join(TMP, 'd'), HOME = path.join(TMP, 'home');
const LOGIN = 'owner@example.com', PHONE = '100.64.0.5', WIN = '100.64.0.21', WIN2 = '100.64.0.22', LOST = '100.64.0.31';
let pass = 0, fail = 0; const failed = [];
async function test(name, fn) { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.message || e)); } }
const ok = (v, what) => { if (!v) throw new Error(what); };
const req = (p, { method = 'GET', headers = {}, body, sock } = {}) => new Promise((res, rej) => {
  const opt = sock ? { socketPath: sock, path: p, method, headers: { host: 'localhost', ...(body ? { 'content-type': 'application/json' } : {}), ...headers } } : { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers } };
  const r = sock ? http.request(opt, done) : http.request(BASE + p, opt, done);
  function done(x) { const c = []; x.on('data', (d) => c.push(d)); x.on('end', () => { const text = Buffer.concat(c).toString(); let json = null; try { json = JSON.parse(text); } catch {} res({ status: x.statusCode, h: x.headers, text, json }); }); }
  r.on('error', rej); r.end(body ? JSON.stringify(body) : undefined);
});
const via = (ip, extra = {}) => ({ 'x-forwarded-for': ip, 'x-forwarded-proto': 'https', 'tailscale-user-login': LOGIN, ...extra });
const owner = (extra = {}) => via(PHONE, { 'X-CB': '1', ...extra });       // the owner, in the app on their phone
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SOCK = path.join(DATA, 'server.sock');
const hello = (id, name, osName = 'windows') => ({ proto: 1, version: '0.1.0', deviceId: id, name, role: 'personal', kind: 'desktop', os: osName, caps: ['memory', 'task', 'approve'] });
const snap = (id, name, over = {}) => ({ device: { id, name, role: 'personal', kind: 'desktop', os: 'windows' }, version: '0.1.0', lang: 'he', permissions: { mode: 'basic', custom: { osLevel: 'user', ask: { delete: true, send: true, pay: true, install: true, system: true }, tools: [], apps: [], folders: [] } }, inbound: { memory: true, tasks: 'ask' },
  models: { mode: 'auto', current: 'acc1:claude-sonnet-5-6', accounts: [{ id: 'acc1', kind: 'anthropic', name: 'Claude', models: ['claude-sonnet-5-6', 'claude-haiku-5-5'], keySealed: 'SECRET-MUST-NOT-BE-KEPT' }] }, levels: { user: true, admin: true, root: false }, tools: [{ name: 'run', description: 'Runs a program' }], authMethods: ['password'], manyDevices: false, totp: false, managed: false, provider: { keySealed: 'SECRET-MUST-NOT-BE-KEPT' }, ...over });
// WitMesh's own hello(): { proto, kind, version, caps, device: { id, name, role, os } }
const helloN = (id, name, osName = 'windows') => ({ proto: 1, kind: 'desktop', version: '0.1.0', caps: ['memory', 'task', 'approve'], device: { id, name, role: 'work', os: osName } });
// a device: its key, where it calls from, and the calls of the link
const device = (id, name, ip) => {
  const d = { id, name, ip, key: '' };
  const h = () => ({ ...(d.ip ? via(d.ip) : {}), ...(d.key ? { authorization: 'Bearer ' + d.key } : {}) });
  d.call = (p, body, extra = {}) => req(p, { method: body === undefined ? 'GET' : 'POST', headers: { ...h(), ...extra }, body, ...(d.ip ? {} : { sock: SOCK }) });
  d.poll = (wait = 0, s) => d.call('/mesh/v1/link/poll', { wait, online: true, ...(s ? { settings: s } : {}) });
  d.result = (itemId, state, result) => d.call('/mesh/v1/link/result', { id: itemId, state, result });
  return d;
};
const meshList = async () => (await req('/api/mesh', { headers: owner() })).json;

fs.mkdirSync(DATA, { recursive: true }); fs.mkdirSync(HOME, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.env'), 'PC_BACKEND=containers\nWITBOX_LANG=en\n');
fs.writeFileSync(path.join(DATA, 'state.json'), JSON.stringify({ bots: [{ id: 'botA', name: 'A' }], settings: { language: 'en', allowedLogins: [LOGIN] } }));
const start = () => spawn(process.execPath, ['--import', path.join(ROOT, 'tests/helpers/fake-pc-register.mjs'), 'index.mjs'], { cwd: path.join(ROOT, 'server'), env: { ...process.env, HOME, XDG_CONFIG_HOME: path.join(HOME, '.config'), WITBOX_DATA: DATA, PORT: String(PORT), WITBOX_DEV: '1', WITBOX_NO_SCHEDULER: '1', WITBOX_DESK_PORT: String(PORT + 1) }, stdio: ['ignore', fs.openSync(path.join(TMP, 'server.log'), 'a'), fs.openSync(path.join(TMP, 'server.log'), 'a')] });
const waitUp = async () => { for (let i = 0; i < 120; i++) { try { if ((await req('/api/state')).status === 200) return; } catch {} await sleep(250); } throw new Error('the server did not start: ' + fs.readFileSync(path.join(TMP, 'server.log'), 'utf8').slice(-600)); };
const stop = async (p) => { p.kill('SIGTERM'); await new Promise((r) => { p.once('exit', r); setTimeout(r, 6000); }); };
let proc = start();
try {
  await waitUp();
  const local = device('d_local0001', 'kali'), win = device('d_win00001', 'DESKTOP-WIN', WIN), lost = device('d_lost0001', 'Old laptop', LOST);
  let localBot = '', winBot = '';

  await test('a WitMesh on the same machine finds the server: the file, and hello on the socket', async () => {
    const f = path.join(HOME, '.config/witbox/server.json'); ok(fs.existsSync(f), 'the file is written');
    const j = JSON.parse(fs.readFileSync(f, 'utf8')); ok(j.product === 'witbox' && j.proto === 1 && j.socket === SOCK && /^wb_[a-f0-9]{16}$/.test(j.serverId), 'what it says: ' + JSON.stringify(j));
    ok((fs.statSync(f).mode & 0o077) === 0, 'only this user reads it');
    const h = await req('/mesh/v1/hello', { sock: SOCK }); ok(h.status === 200 && h.json.kind === 'witbox' && h.json.proto === 1 && h.json.serverId === j.serverId && h.json.caps.includes('task'), 'hello: ' + h.text);
  });

  await test('nothing is linked before a device asks; a call without a key is refused', async () => {
    ok((await meshList()).devices.length === 0, 'no devices');
    for (const p of ['/mesh/v1/link/poll', '/mesh/v1/memory/query', '/mesh/v1/link/result', '/mesh/v1/link/leave']) { const r = await win.call(p, {}); ok(r.status === 401 && r.json.code === 'not-linked', p + ': ' + r.status); }
    ok((await win.call('/mesh/v1/link/poll', {}, { authorization: 'Bearer ' + 'x'.repeat(43) })).status === 401, 'a made-up key');
  });

  await test('the door is for agents, not for web pages, and takes JSON only', async () => {
    ok((await req('/mesh/v1/hello', { headers: via(WIN, { origin: 'https://evil.example' }) })).status === 403, 'a page of another site');
    ok((await req('/mesh/v1/link/request', { method: 'POST', headers: via(WIN, { 'sec-fetch-site': 'same-origin' }), body: { device: hello('d_x', 'x') } })).status === 403, 'a page of this site');
    const r = await new Promise((res) => { const q = http.request(BASE + '/mesh/v1/link/request', { method: 'POST', headers: { ...via(WIN), 'content-type': 'text/plain' } }, (x) => { x.resume(); res(x.statusCode); }); q.end('{}'); }); ok(r === 415, 'a form post: ' + r);
    ok((await req('/mesh/v1/hello', { headers: { ...via(WIN), 'tailscale-user-login': 'someone@else.example' } })).status === 403, 'another person\'s device on the tailnet');
    ok((await win.call('/mesh/v1/link/request', { device: { ...hello('__proto__', 'x') } })).status === 400, 'a device id that is not one');
    ok((await win.call('/mesh/v1/link/request', { device: { ...hello('d_v2', 'x'), proto: 2 } })).status === 400, 'another protocol');
  });

  await test('same machine: the user said yes on WitMesh, and the link is made at once; the agent appears as a bot', async () => {
    const r = await local.call('/mesh/v1/link/request', { device: hello(local.id, 'kali', 'linux'), settings: snap(local.id, 'kali') });
    ok(r.status === 200 && r.json.state === 'approved' && /^[A-Za-z0-9_-]{40,}$/.test(r.json.deviceKey || ''), 'approved with a key: ' + r.text);
    local.key = r.json.deviceKey;
    const l = await meshList(), d = l.devices.find((x) => x.id === local.id); ok(d && d.state === 'linked' && d.how === 'local' && d.botId, 'listed as linked: ' + JSON.stringify(d));
    localBot = d.botId;
    const st = (await req('/api/state', { headers: owner() })).json, bot = st.bots.find((b) => b.id === localBot);
    ok(bot && bot.name === 'kali' && bot.mesh?.deviceId === local.id && /WitMesh/.test(bot.title), 'the bot: ' + JSON.stringify(bot && { name: bot.name, title: bot.title, mesh: bot.mesh }));
    ok(!JSON.stringify(l).includes('SECRET-MUST-NOT-BE-KEPT') && !fs.readFileSync(path.join(DATA, 'state.json'), 'utf8').includes(local.key), 'no secret of the device, and not its key, is kept');
    ok((await local.poll(0)).status === 200, 'its key works on the socket');
  });

  await test('another computer: the device waits until the owner approves in WitBox; the key is handed over once', async () => {
    const r = await win.call('/mesh/v1/link/request', { device: helloN(win.id, 'DESKTOP-WIN'), settings: snap(win.id, 'DESKTOP-WIN') });
    ok(r.status === 200 && r.json.state === 'waiting' && r.json.linkId && !r.json.deviceKey, 'waiting, no key: ' + r.text);
    const linkId = r.json.linkId;
    ok((await win.call('/mesh/v1/link/status?id=' + linkId)).json.state === 'waiting', 'still waiting');
    ok((await req('/mesh/v1/link/status?id=' + linkId, { headers: via(WIN2) })).status === 404, 'another device cannot watch (or take) this request');
    const d0 = (await meshList()).devices.find((x) => x.id === win.id); ok(d0.pending && d0.state === 'waiting' && !d0.botId, 'shown to the owner as a request');
    ok(d0.name === 'DESKTOP-WIN' && d0.os === 'windows' && d0.role === 'work' && d0.kind === 'desktop', 'WitMesh\'s own hello() is read: ' + JSON.stringify([d0.name, d0.os, d0.role, d0.kind]));
    const inbox = (await req('/api/state', { headers: owner() })).json; ok(JSON.stringify(inbox).includes('DESKTOP-WIN'), 'the owner is notified');
    const a = await req(`/api/mesh/devices/${win.id}/approve`, { method: 'POST', headers: owner(), body: {} }); ok(a.status === 200 && a.json.botId, 'approved: ' + a.text);
    winBot = a.json.botId;
    const s = await win.call('/mesh/v1/link/status?id=' + linkId); ok(s.json.state === 'approved' && s.json.deviceKey, 'the key: ' + s.text);
    win.key = s.json.deviceKey;
    const s2 = await win.call('/mesh/v1/link/status?id=' + linkId); ok(s2.json.state === 'approved' && !s2.json.deviceKey, 'the key is not given a second time');
    ok((await win.poll(0)).status === 200, 'the key works');
  });

  await test('a device\'s key works only from its own tailnet address', async () => {
    const r = await req('/mesh/v1/link/poll', { method: 'POST', headers: { ...via(WIN2), authorization: 'Bearer ' + win.key }, body: { wait: 0 } }); ok(r.status === 403 && r.json.code === 'address', 'from another address: ' + r.status);
    const s = await req('/mesh/v1/link/poll', { method: 'POST', sock: SOCK, headers: { authorization: 'Bearer ' + win.key }, body: { wait: 0 } }); ok(s.status === 403, 'not on the server\'s own socket either: ' + s.status);
  });

  await test('a request the owner declines gets no key, and one that waits too long is not approved by itself', async () => {
    const x = device('d_decline1', 'Stranger', WIN2);
    const r = await x.call('/mesh/v1/link/request', { device: hello(x.id, 'Stranger') });
    ok((await req(`/api/mesh/devices/${x.id}/deny`, { method: 'POST', headers: owner(), body: {} })).status === 200, 'declined');
    const s = await x.call('/mesh/v1/link/status?id=' + r.json.linkId); ok(s.json.state === 'denied' && !s.json.deviceKey, 'denied: ' + s.text);
    ok(!(await meshList()).devices.find((d) => d.id === x.id)?.botId, 'no bot for it');
    ok((await req(`/api/mesh/devices/${x.id}/forget`, { method: 'POST', headers: owner(), body: {} })).json.ok, 'forgotten');
  });

  await test('work goes from the server to the agent on the device: a message to its bot is a task there', async () => {
    const waitPoll = win.poll(20);
    await sleep(200);
    ok((await meshList()).devices.find((d) => d.id === win.id).online, 'the device shows as online while it waits');
    const m = await req(`/api/bots/${winBot}/messages`, { method: 'POST', headers: owner(), body: { text: 'open the report and tell me its title' } }); ok(m.status === 200, 'sent: ' + m.text);
    const p = await waitPoll; const item = p.json.items[0];
    ok(p.status === 200 && item?.type === 'task' && item.text === 'open the report and tell me its title' && item.from === 'WitBox' && item.id, 'the task reached the device: ' + p.text);
    ok((await win.result(item.id, 'working')).json.ok, 'working');
    ok((await win.result(item.id, 'done', 'The title is "Q4 plan".')).json.ok, 'done');
    await sleep(300);
    const msgs = (await req(`/api/bots/${winBot}/messages`, { headers: owner() })).json.messages;
    ok(msgs.length === 2 && msgs[0].role === 'user' && msgs[1].role === 'assistant' && msgs[1].blocks[0].text === 'The title is "Q4 plan".' && msgs[1].meta.mesh, 'the answer is in the bot\'s chat: ' + JSON.stringify(msgs.map((x) => x.blocks[0]?.text)));
    ok((await win.result(item.id, 'done', 'again')).json.ok === false, 'an answer is taken once');
    ok((await local.result(item.id, 'done', 'not mine')).json.ok === false, 'and only from the device it was given to');
  });

  await test('the device declines, or is off: the chat says so, and nothing is lost on the device', async () => {
    const waitPoll = win.poll(20); await sleep(150);
    await req(`/api/bots/${winBot}/messages`, { method: 'POST', headers: owner(), body: { text: 'delete everything' } });
    const item = (await waitPoll).json.items[0]; await win.result(item.id, 'refused', 'the user declined it there'); await sleep(300);
    let msgs = (await req(`/api/bots/${winBot}/messages`, { headers: owner() })).json.messages;
    ok(/did not take the task.*the user declined it there/.test(msgs.at(-1).blocks[0].text) && msgs.at(-1).status === 'error', 'declined: ' + msgs.at(-1).blocks[0].text);
    // the local agent never polled since its first call: after a while it counts as offline
    const off = device('d_off00001', 'Sleeping', '100.64.0.44'); const r = await off.call('/mesh/v1/link/request', { device: hello(off.id, 'Sleeping') });
    const a = await req(`/api/mesh/devices/${off.id}/approve`, { method: 'POST', headers: owner(), body: {} });
    await req(`/api/bots/${a.json.botId}/messages`, { method: 'POST', headers: owner(), body: { text: 'hello?' } }); await sleep(300);
    msgs = (await req(`/api/bots/${a.json.botId}/messages`, { headers: owner() })).json.messages;
    ok(/offline right now/.test(msgs.at(-1).blocks[0].text), 'offline: ' + msgs.at(-1).blocks[0].text);
    ok(r.json.linkId, 'x');
    await req(`/api/bots/${a.json.botId}`, { method: 'DELETE', headers: owner() });
    ok((await meshList()).devices.find((d) => d.id === off.id).state === 'left', 'deleting the bot unlinks the device');
  });

  await test('settings from WitBox: a plain setting is applied at once; the server keeps no secret of the device', async () => {
    let waitPoll = win.poll(20); await sleep(150);
    const change = req(`/api/mesh/devices/${win.id}/settings`, { method: 'POST', headers: owner(), body: { patch: { lang: 'en', device: { name: 'Office PC' }, models: { mode: 'manual', current: 'acc1:claude-haiku-5-5' } }, auth: { code: '123456' } } });
    const item = (await waitPoll).json.items[0]; ok(item.type === 'settings' && item.patch.lang === 'en' && item.patch.device.name === 'Office PC' && item.patch.models.current === 'acc1:claude-haiku-5-5' && item.auth === null, 'the change reached the device, with no proof in it: ' + JSON.stringify(item));
    await win.result(item.id, 'done', { settings: snap(win.id, 'Office PC', { lang: 'en' }) });
    const r = await change; ok(r.status === 200 && r.json.settings.lang === 'en' && r.json.settings.device.name === 'Office PC', 'applied: ' + r.text);
    const st = (await req('/api/state', { headers: owner() })).json; ok(st.bots.find((b) => b.id === winBot).name === 'Office PC', 'the bot takes the device\'s new name');
    const l = await meshList(); ok(l.devices.find((d) => d.id === win.id).settings.models.accounts[0].models.length === 2 && !JSON.stringify(l).includes('SECRET-MUST-NOT-BE-KEPT'), 'the models are listed, no sealed value is kept');
    for (const patch of [{ provider: { key: 'x' } }, { device: { id: 'other' } }, { permissions: { mode: 'god' } }, { permissions: { mode: 'custom' } }, { permissions: { mode: 'custom', custom: { osLevel: 'god' } } }, { inbound: { tasks: 'allow' } }, { models: { key: 'x' } }, {}]) {
      const x = await req(`/api/mesh/devices/${win.id}/settings`, { method: 'POST', headers: owner(), body: { patch } }); ok(x.status === 400, 'refused, not dropped silently: ' + JSON.stringify(patch) + ' -> ' + x.status); }
    ok((await win.poll(0)).json.items.length === 0, 'nothing of those was sent to the device');
  });

  await test('a change of permissions is confirmed on the device itself; the computer\'s password never passes through the server', async () => {
    const full = { mode: 'custom', custom: { osLevel: 'admin', ask: { delete: true, send: false, pay: true, install: true, system: true }, tools: ['run'], apps: [], folders: ['C:\\work'] } };
    // a password sent to the server is refused before anything reaches the device
    let r = await req(`/api/mesh/devices/${win.id}/settings`, { method: 'POST', headers: owner(), body: { patch: { permissions: full }, auth: { method: 'password', password: 'computer-pass-123' } } });
    ok(r.status === 400 && r.json.code === 'no-password', 'a password is refused: ' + r.text); ok((await win.poll(0)).json.items.length === 0, 'and nothing was sent');
    // the change goes out without proof; the device says "waiting for approval here", and the owner declines there
    let waitPoll = win.poll(20); await sleep(150);
    let change = req(`/api/mesh/devices/${win.id}/settings`, { method: 'POST', headers: owner(), body: { patch: { permissions: full } } });
    let item = (await waitPoll).json.items[0]; ok(item.patch.permissions.custom.osLevel === 'admin' && item.patch.permissions.custom.ask.send === false && item.auth === null, 'the whole permissions object, no proof: ' + JSON.stringify(item));
    await win.result(item.id, 'working', { needs: 'local-approval' }); await sleep(150);
    ok((await meshList()).devices.find((d) => d.id === win.id).approving === true, 'WitBox shows that it waits for approval on the device');
    r = await req(`/api/mesh/devices/${win.id}/settings`, { method: 'POST', headers: owner(), body: { patch: { inbound: { memory: false, tasks: 'deny' } } } }); ok(r.status === 409 && r.json.code === 'waiting', 'one change at a time: ' + r.text);
    await win.result(item.id, 'refused', { reason: 'the user declined it there' });
    r = await change; ok(r.status === 403 && /declined it there/.test(r.json.error), 'declined on the device: ' + r.text);
    let dv = (await meshList()).devices.find((d) => d.id === win.id); ok(dv.settings.permissions.mode === 'basic' && dv.approving === false, 'nothing changed here either');
    // nobody answers the card: the device says timeout
    waitPoll = win.poll(20); await sleep(150);
    change = req(`/api/mesh/devices/${win.id}/settings`, { method: 'POST', headers: owner(), body: { patch: { device: { role: 'developer' } } } });
    item = (await waitPoll).json.items[0]; ok(item.patch.device.role === 'developer', 'the role is a protected setting too');
    await win.result(item.id, 'refused', { reason: 'timeout' }); r = await change; ok(r.status === 403 && r.json.code === 'timeout', 'timeout: ' + r.text);
    // confirmed on the device; an authenticator code typed in WitBox is passed along for the code part
    waitPoll = win.poll(20); await sleep(150);
    change = req(`/api/mesh/devices/${win.id}/settings`, { method: 'POST', headers: owner(), body: { patch: { permissions: full, inbound: { memory: true, tasks: 'allow' } }, auth: { code: '654 321' } } });
    item = (await waitPoll).json.items[0]; ok(item.auth.method === 'totp' && item.auth.code === '654321', 'the code travels: ' + JSON.stringify(item.auth));
    await win.result(item.id, 'working', { needs: 'local-approval' });
    await win.result(item.id, 'done', { settings: snap(win.id, 'Office PC', { permissions: full, inbound: { memory: true, tasks: 'allow' } }) });
    r = await change; ok(r.status === 200 && r.json.settings.permissions.mode === 'custom' && r.json.settings.permissions.custom.folders[0] === 'C:\\work' && r.json.settings.inbound.tasks === 'allow', 'accepted by the device: ' + r.text);
    await sleep(300);
    const disk = fs.readFileSync(path.join(DATA, 'state.json'), 'utf8') + fs.readFileSync(path.join(TMP, 'server.log'), 'utf8');
    ok(!disk.includes('654321') && !disk.includes('computer-pass-123'), 'no proof is kept or logged');
    const u = await new Promise(async (res) => { const wp = win.poll(20); await sleep(150); const c = req(`/api/mesh/devices/${win.id}/settings`, { method: 'POST', headers: owner(), body: { patch: { lang: 'he' } } }); const it = (await wp).json.items[0]; await win.result(it.id, 'refused', { reason: 'unknown:lang' }); res(await c); });
    ok(u.status === 403 && /does not know this setting: lang/.test(u.json.error), 'a setting the device does not know: ' + u.text);
  });

  await test('memory is asked for when needed: the server learns from a device only what it asked, and answers by role', async () => {
    let waitPoll = win.poll(20); await sleep(150);
    const check = req('/api/mesh/memory/check', { method: 'POST', headers: owner(), body: { q: 'coffee', deviceId: win.id } });
    const item = (await waitPoll).json.items[0]; ok(item.type === 'memory-query' && item.q === 'coffee', 'the question: ' + JSON.stringify(item));
    await win.result(item.id, 'done', { items: [{ id: 'm_1', key: 'coffee.order', text: 'Oat milk flat white', scope: 'user', topics: ['preferences'], sensitive: false, at: 1700000000000, device: win.id, deviceName: 'DESKTOP-WIN' }, { id: 'm_2', key: 'pc.path', text: 'C:\\work', scope: 'device', topics: ['ops'] }], held: [] });
    const r = await check; ok(r.status === 200 && r.json.asked === 1 && r.json.adopted === 1 && r.json.conflicts === 0, 'adopted one: ' + r.text);
    const l = await meshList(); ok(l.items.length === 1 && l.items[0].key === 'coffee.order' && l.items[0].deviceName === 'DESKTOP-WIN', 'device-scope knowledge never comes in: ' + JSON.stringify(l.items));
    ok(/coffee\.order.*Oat milk flat white/.test(fs.readFileSync(path.join(DATA, 'brain/Knowledge/WitMesh.md'), 'utf8')), 'the bots\' shared memory sees it too');
    // the other device asks the server
    const a = await local.call('/mesh/v1/memory/query', { role: 'personal', q: 'what coffee do I order', keys: [] });
    ok(a.status === 200 && a.json.items.length === 1 && a.json.items[0].text === 'Oat milk flat white' && a.json.held.length === 0, 'answered: ' + a.text);
    const none = await local.call('/mesh/v1/memory/query', { role: 'personal', q: 'zebra', keys: [] }); ok(none.json.items.length === 0, 'only what fits the question');
    const dev = await local.call('/mesh/v1/memory/query', { role: 'developer', q: '', keys: ['coffee.order'] }); ok(dev.json.items.length === 1, 'preferences fit every role');
  });

  await test('a sensitive item is named but not handed over until the user approves on the asking device', async () => {
    await local.call('/mesh/v1/memory/decision', { item: { key: 'bank.branch', text: 'Branch 612', scope: 'user', topics: ['finance'], sensitive: true, at: Date.now(), device: local.id, deviceName: 'kali' } });
    const a = await win.call('/mesh/v1/memory/query', { role: 'personal', q: 'bank branch', keys: [] });
    ok(a.json.items.length === 0 && a.json.held.length === 1 && a.json.held[0].key === 'bank.branch' && a.json.held[0].why === 'sensitive' && !JSON.stringify(a.json).includes('Branch') && a.json.ticket, 'held without its text: ' + a.text);
    ok((await local.call('/mesh/v1/memory/release', { ticket: a.json.ticket, ids: [a.json.held[0].id] })).status === 403, 'another device cannot use the ticket');
    const rel = await win.call('/mesh/v1/memory/release', { ticket: a.json.ticket, ids: [a.json.held[0].id, 'wb_made_up'] }); ok(rel.status === 200 && rel.json.items.length === 1 && rel.json.items[0].text === 'Branch 612', 'released: ' + rel.text);
    ok((await win.call('/mesh/v1/memory/release', { ticket: a.json.ticket, ids: [a.json.held[0].id] })).status === 403, 'a ticket works once');
    ok(!fs.readFileSync(path.join(DATA, 'brain/Knowledge/WitMesh.md'), 'utf8').includes('612'), 'a sensitive item is not written into the shared note');
  });

  await test('two different answers: nothing is overwritten, the owner chooses, and every device is told', async () => {
    let waitPoll = local.poll(20); await sleep(150);
    const check = req('/api/mesh/memory/check', { method: 'POST', headers: owner(), body: { q: '', keys: ['coffee.order'], deviceId: local.id } });
    const item = (await waitPoll).json.items[0];
    await local.result(item.id, 'done', { items: [{ key: 'coffee.order', text: 'Black, no sugar', scope: 'user', topics: ['preferences'], at: 1800000000000, device: local.id, deviceName: 'kali' }], held: [] });
    const r = await check; ok(r.json.conflicts === 1 && r.json.adopted === 0, 'a conflict: ' + r.text);
    let l = await meshList(); const c = l.conflicts[0];
    ok(l.items.find((i) => i.key === 'coffee.order').text === 'Oat milk flat white' && c && c.mine.text === 'Oat milk flat white' && c.theirs.text === 'Black, no sugar' && c.peerName === 'kali', 'kept as it was, with both answers shown: ' + JSON.stringify(c));
    ok((await req(`/api/mesh/conflicts/${c.id}`, { method: 'POST', headers: owner(), body: { choice: 'nope' } })).status === 400, 'a choice that is not one');
    ok(!JSON.stringify((await win.poll(0)).json).includes('612'), 'a sensitive decision of one device is not passed to the others');
    const pw = win.poll(20), pl = local.poll(20); await sleep(150);
    const d = await req(`/api/mesh/conflicts/${c.id}`, { method: 'POST', headers: owner(), body: { choice: 'theirs' } }); ok(d.status === 200 && d.json.item.text === 'Black, no sugar' && d.json.told.length === 2, 'decided: ' + d.text);
    for (const p of [await pw, await pl]) { const it = p.json.items.find((x) => x.type === 'memory-decision' && x.item.key === 'coffee.order'); ok(it && it.item.key === 'coffee.order' && it.item.text === 'Black, no sugar', 'a device is told: ' + p.text); }
    l = await meshList(); ok(l.conflicts.length === 0 && l.items.find((i) => i.key === 'coffee.order').text === 'Black, no sugar', 'settled');
    // a decision made on a device settles it here and reaches the other device
    const pw2 = win.poll(20); await sleep(150);
    ok((await local.call('/mesh/v1/memory/decision', { item: { key: 'coffee.order', text: 'Espresso', scope: 'user', topics: ['preferences'], at: Date.now(), device: local.id, deviceName: 'kali' } })).json.ok, 'a decision from a device');
    ok((await pw2).json.items.some((x) => x.type === 'memory-decision' && x.item.text === 'Espresso'), 'the other device hears it');
    ok((await local.call('/mesh/v1/memory/decision', { item: { key: 'x', text: 'y', scope: 'device' } })).status === 400, 'device-scope knowledge is refused');
  });

  // ---- "link v1.1": Stop, the answer while it is written, and one conversation on both sides (docs/MESH_LINK.md 7, 8)
  const V11 = ['memory', 'task', 'settings', 'cancel', 'progress', 'chat'];
  const pollC = (d, wait = 0, caps = V11) => d.call('/mesh/v1/link/poll', { wait, online: true, caps });
  const chatOf = async (botId) => (await req(`/api/bots/${botId}/messages`, { headers: owner() })).json.messages;
  const say = (botId, text) => req(`/api/bots/${botId}/messages`, { method: 'POST', headers: owner(), body: { text } });
  const pressStop = (botId) => req(`/api/bots/${botId}/stop`, { method: 'POST', headers: owner(), body: {} });
  const busy = async (botId) => (await req('/api/state', { headers: owner() })).json.bots.find((b) => b.id === botId)?.status || null;
  // a task handed to the device, which keeps a call open as a real one does
  const handTask = async (d, botId, text, caps = V11) => { const open = pollC(d, 20, caps); await sleep(150); ok((await say(botId, text)).status === 200, 'sent'); const p = await open; const item = p.json.items.find((i) => i.type === 'task'); ok(item, 'the task reached the device: ' + p.text); return item; };

  await test('the server says what it knows of link v1.1, and a task names the conversation it belongs to', async () => {
    const h = await req('/mesh/v1/hello', { sock: SOCK }); ok(['cancel', 'progress', 'chat'].every((c) => h.json.caps.includes(c)), 'caps: ' + h.text);
    const item = await handTask(win, winBot, 'what is on my desktop?');
    const asked = (await chatOf(winBot)).at(-1);
    ok(item.conv === 'witbox' && item.msgId === asked.id && item.at === asked.ts && item.source === 'chat', 'the task carries the message it came from: ' + JSON.stringify(item));
    const r = await win.result(item.id, 'done', 'Three files.'); ok(r.json.ok && r.json.msgId, 'the answer\'s id in the chat comes back: ' + r.text);
    await sleep(200); ok((await chatOf(winBot)).at(-1).id === r.json.msgId, 'and it is that message');
  });

  await test('the answer is shown while the device writes it, and its actions as they run', async () => {
    const item = await handTask(win, winBot, 'tidy the downloads folder');
    ok((await win.result(item.id, 'working', { tools: [{ id: 't1', name: 'list_files', title: 'Looking at Downloads', state: 'run' }] })).json.ok, 'progress taken');
    await sleep(150); let m = (await chatOf(winBot)).at(-1);
    ok(m.role === 'assistant' && m.status === 'streaming' && m.blocks[0].type === 'tool' && m.blocks[0].status === 'running' && m.blocks[0].input.title === 'Looking at Downloads', 'the action shows as running: ' + JSON.stringify(m));
    await win.result(item.id, 'working', { text: 'I moved 4', tools: [{ id: 't1', name: 'list_files', title: 'Looking at Downloads', state: 'done' }] });
    await win.result(item.id, 'working', { text: 'I moved 4 files' });
    await sleep(150); m = (await chatOf(winBot)).at(-1);
    ok(m.status === 'streaming' && m.blocks[0].status === 'done' && m.blocks.at(-1).text === 'I moved 4 files', 'the text replaces the one before, the actions stay: ' + JSON.stringify(m.blocks));
    const n = (await chatOf(winBot)).length;
    await win.result(item.id, 'done', 'I moved 4 files to Documents.'); await sleep(200);
    const all = await chatOf(winBot); m = all.at(-1);
    ok(all.length === n && m.status === 'done' && m.blocks.at(-1).text === 'I moved 4 files to Documents.' && m.blocks[0].type === 'tool', 'the same message becomes the answer: ' + JSON.stringify(m.blocks));
    ok(JSON.parse(fs.readFileSync(path.join(DATA, 'bots', winBot, 'messages.jsonl'), 'utf8').trim().split('\n').at(-1)).status === 'done', 'and it is saved as done');
  });

  await test('Stop in the middle of an answer: the chat ends at once with what was written, and the device is told to stop', async () => {
    const item = await handTask(win, winBot, 'write me a long summary');
    await win.result(item.id, 'working', { text: 'The first part of the summ' }); await sleep(100);
    ok(await busy(winBot), 'the bot shows as busy');
    const open = pollC(win, 20); await sleep(100); // the device keeps its call open while it works
    const t0 = Date.now(); ok((await pressStop(winBot)).status === 200, 'stop pressed');
    const p = await open, took = Date.now() - t0;
    ok(p.json.items.length === 1 && p.json.items[0].type === 'cancel' && p.json.items[0].id === item.id && p.json.items[0].reason === 'user', 'the device is told to stop that task: ' + p.text);
    ok(took < 1500, 'at once, not at the end of the wait: ' + took + ' ms');
    await sleep(150); const m = (await chatOf(winBot)).at(-1);
    ok(m.status === 'stopped' && m.blocks.at(-1).text === 'The first part of the summ', 'what was written stays, marked as stopped: ' + JSON.stringify(m));
    ok(!(await busy(winBot)), 'the bot is free again');
    ok((await win.result(item.id, 'stopped', 'The first part of the summ')).json.ok === false, 'the device\'s own "stopped" finds nobody waiting');
    ok((await win.result(item.id, 'done', 'The whole summary, written after the stop.')).json.ok === false, 'an answer that comes after Stop is dropped');
    await sleep(150); const after = (await chatOf(winBot)).at(-1);
    ok(after.id === m.id && after.status === 'stopped' && !JSON.stringify(after.blocks).includes('after the stop'), 'the chat does not change after Stop');
    // the next message works as usual
    const next = await handTask(win, winBot, 'and now a short one'); await win.result(next.id, 'done', 'Short.'); await sleep(150);
    ok((await chatOf(winBot)).at(-1).blocks.at(-1).text === 'Short.', 'the bot answers the next message');
  });

  await test('Stop in the middle of an action: the action is marked as stopped, and the device is told', async () => {
    const item = await handTask(win, winBot, 'install the update');
    await win.result(item.id, 'working', { text: 'Starting.', tools: [{ id: 'a1', name: 'download', title: 'Downloading the update', state: 'done' }, { id: 'a2', name: 'run_command', title: 'Running the installer', state: 'run' }] }); await sleep(100);
    ok((await pressStop(winBot)).status === 200, 'stop pressed');
    await sleep(150); const m = (await chatOf(winBot)).at(-1);
    ok(m.status === 'stopped' && m.blocks[0].status === 'done' && m.blocks[1].status === 'stopped' && m.blocks[2].text === 'Starting.', 'the running action is closed as stopped, the finished one stays done: ' + JSON.stringify(m.blocks));
    const p = await pollC(win, 0); ok(p.json.items.some((i) => i.type === 'cancel' && i.id === item.id), 'the device gets the stop on its next call: ' + p.text);
    ok((await win.result(item.id, 'working', { tools: [{ id: 'a2', name: 'run_command', title: 'Running the installer', state: 'done' }] })).json.ok === false, 'progress after Stop is dropped too');
  });

  await test('Stop before the task reached the device: it never leaves the server', async () => {
    await pollC(win, 0); // online, but no call is open right now
    ok((await say(winBot, 'delete the old backups')).status === 200, 'sent'); await sleep(150);
    ok((await pressStop(winBot)).status === 200, 'stop pressed'); await sleep(150);
    const m = (await chatOf(winBot)).at(-1); ok(m.role === 'assistant' && m.status === 'stopped', 'the chat says it was stopped: ' + JSON.stringify(m));
    const p = await pollC(win, 0); ok(p.json.items.length === 0, 'neither the task nor a stop for it goes to the device: ' + p.text);
  });

  await test('the device stops a task itself, and a device that does not know "cancel" is not sent one', async () => {
    let item = await handTask(win, winBot, 'read the long file');
    await win.result(item.id, 'working', { text: 'So far' });
    ok((await win.result(item.id, 'stopped', 'So far: two pages')).json.ok, 'stopped on the device');
    await sleep(150); let m = (await chatOf(winBot)).at(-1);
    ok(m.status === 'stopped' && m.blocks.at(-1).text === 'So far: two pages', 'the chat ends the same way: ' + JSON.stringify(m));
    // an older WitMesh: Stop still ends the turn here, and nothing it does not know is sent to it
    item = await handTask(win, winBot, 'an old agent', ['memory', 'task']);
    ok(item.conv === undefined, 'no conversation fields for a device that did not name "chat"');
    await pressStop(winBot); await sleep(150);
    ok((await chatOf(winBot)).at(-1).status === 'stopped', 'stopped in the chat');
    ok((await pollC(win, 0, ['memory', 'task'])).json.items.length === 0, 'no cancel item');
    ok((await win.result(item.id, 'done', 'late')).json.ok === false, 'its late answer is dropped');
    await pollC(win, 0);
  });

  await test('one conversation: what was written on the device shows in the bot\'s chat, once, and the device can catch up', async () => {
    const before = (await chatOf(winBot)).length, t = Date.now();
    const r = await win.call('/mesh/v1/link/chat', { messages: [{ id: 'm_dev_1', role: 'user', text: 'what did we decide about the report?', at: t - 2000, source: 'chat' }, { id: 'm_dev_2', role: 'assistant', text: 'To send it on Sunday.', at: t - 1000, source: 'chat' },
      { id: 'bad id!', role: 'user', text: 'x', at: t }, { id: 'm_dev_3', role: 'system', text: 'x', at: t }, { id: 'm_dev_4', role: 'user', text: '   ', at: t }] });
    ok(r.status === 200 && r.json.taken === 2, 'two messages taken, the bad ones skipped: ' + r.text);
    let all = await chatOf(winBot);
    ok(all.length === before + 2 && all.at(-2).blocks[0].text === 'what did we decide about the report?' && all.at(-2).meta.onDevice && all.at(-1).role === 'assistant' && all.at(-1).status === 'done' && all.at(-1).meta.deviceMsgId === 'm_dev_2', 'they are in the bot\'s chat, marked as written on the device');
    ok((await win.call('/mesh/v1/link/chat', { messages: [{ id: 'm_dev_1', role: 'user', text: 'what did we decide about the report?', at: t - 2000 }] })).json.taken === 0, 'sent again: not taken twice');
    ok((await chatOf(winBot)).length === before + 2, 'the chat did not grow');
    ok(!(await busy(winBot)), 'a message written on the device starts no work here');
    const c = await win.call('/mesh/v1/link/chat?after=0&limit=200');
    ok(c.status === 200 && c.json.messages.length >= 4 && c.json.messages.every((m, i, a) => !i || a[i - 1].at <= m.at), 'the chat, oldest first: ' + c.json?.messages?.length);
    const mine = c.json.messages.find((m) => m.deviceMsgId === 'm_dev_2'), theirs = c.json.messages.find((m) => m.text === 'Short.');
    ok(mine?.from === 'device' && theirs?.from === 'witbox' && theirs.role === 'assistant', 'each message says where it was written');
    ok((await win.call('/mesh/v1/link/chat?after=' + (Date.now() + 1000))).json.messages.length === 0, 'nothing after now');
    const two = await win.call('/mesh/v1/link/chat?after=0&limit=2'); ok(two.json.messages.length === 2 && two.json.more === true, 'in pieces');
    ok(!(await local.call('/mesh/v1/link/chat?after=0')).json.messages.some((m) => /report|Short/.test(m.text)), 'another device sees only its own conversation');
    ok((await req('/mesh/v1/link/chat?after=0', { headers: via(WIN) })).status === 401, 'not without the key');
  });

  await test('emptying the conversation on one side empties it on the other', async () => {
    await pollC(win, 0);
    ok((await req(`/api/bots/${winBot}/messages`, { method: 'DELETE', headers: owner() })).status === 200, 'emptied in WitBox');
    const p = await pollC(win, 0); ok(p.json.items.some((i) => i.type === 'chat-cleared'), 'the device is told: ' + p.text);
    await win.call('/mesh/v1/link/chat', { messages: [{ id: 'm_dev_9', role: 'user', text: 'a new start', at: Date.now() }] });
    ok((await chatOf(winBot)).length === 1, 'one message');
    ok((await win.call('/mesh/v1/link/chat', { cleared: true })).json.ok, 'emptied on the device');
    ok((await chatOf(winBot)).length === 0, 'the bot\'s chat is empty');
    ok(!(await pollC(win, 0)).json.items.some((i) => i.type === 'chat-cleared'), 'and it is not told back what it did itself');
    // emptied in WitBox while a task is running: the task is stopped, and nothing is written into the empty chat
    const item = await handTask(win, winBot, 'a task that is cleared away'); await win.result(item.id, 'working', { text: 'Half of' }); await sleep(100);
    ok((await req(`/api/bots/${winBot}/messages`, { method: 'DELETE', headers: owner() })).status === 200, 'emptied while it runs'); await sleep(200);
    ok((await chatOf(winBot)).length === 0 && !(await busy(winBot)), 'the chat stays empty and the bot is free');
    const p2 = await pollC(win, 0); ok(p2.json.items.some((i) => i.type === 'cancel' && i.id === item.id) && p2.json.items.some((i) => i.type === 'chat-cleared'), 'the device is told to stop it and to empty its copy: ' + p2.text);
  });

  // ---- "link v1.2": the agent and the bots work together, both ways (docs/MESH_LINK.md 9)
  const V12 = [...V11, 'bots'];
  const third = device('d_third001', 'LAPTOP-3', WIN2);
  let thirdBot = '';
  const askBot = (d, bot, text, task) => d.call('/mesh/v1/bots/ask', { bot, text, ...(task ? { task } : {}) });
  const askGet = (d, id, wait = 0) => d.call(`/mesh/v1/bots/ask?id=${id}&wait=${wait}`);
  // the next task item a device is handed (it keeps a call open, as a real one does)
  const nextTask = async (d, ms = 4000) => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { const p = await pollC(d, 1, V12); const i = p.json.items.find((x) => x.type === 'task'); if (i) return i; } throw new Error('no task reached ' + d.name); };
  const drain = async (d) => (await pollC(d, 0, V12)).json.items;

  await test('the agent sees the team: WitBox\'s bots and the other agents, not itself', async () => {
    const r = await third.call('/mesh/v1/link/request', { device: { ...helloN(third.id, 'LAPTOP-3'), caps: V12 }, settings: snap(third.id, 'LAPTOP-3') }, { authorization: '' });
    ok(r.json.state === 'waiting', 'a third device asks: ' + r.text);
    thirdBot = (await req(`/api/mesh/devices/${third.id}/approve`, { method: 'POST', headers: owner(), body: {} })).json.botId;
    third.key = (await third.call('/mesh/v1/link/status?id=' + r.json.linkId, undefined, { authorization: '' })).json.deviceKey; ok(third.key && thirdBot, 'linked');
    for (const d of [local, win, third]) await drain(d);
    ok((await req('/mesh/v1/hello', { sock: SOCK })).json.caps.includes('bots'), 'the server names "bots"');
    const l = await win.call('/mesh/v1/bots'); ok(l.status === 200 && l.json.me.id === winBot && l.json.me.name === (await meshList()).devices.find((d) => d.id === win.id).name, 'who the agent is here: ' + l.text);
    const a = l.json.bots.find((b) => b.id === 'botA'), k = l.json.bots.find((b) => b.id === localBot), t = l.json.bots.find((b) => b.id === thirdBot);
    ok(a?.kind === 'witbox' && a.name === 'A' && a.online === true && a.busy === false, 'a WitBox bot: ' + JSON.stringify(a));
    ok(k?.kind === 'witmesh' && k.online === true && t?.kind === 'witmesh', 'the other agents: ' + JSON.stringify([k, t]));
    ok(!l.json.bots.some((b) => b.id === winBot), 'not itself');
    ok((await req('/mesh/v1/bots', { headers: via(WIN) })).status === 401, 'not without the key');
  });

  await test('the agent asks a bot and gets its reply; the bot gets it as a teammate\'s message, not the user\'s', async () => {
    const q = await askBot(win, localBot, 'which printer is installed there?');
    ok(q.status === 200 && q.json.askId && q.json.state === 'working' && q.json.bot.id === localBot, 'asked: ' + q.text);
    const item = await nextTask(local);
    ok(item.text === 'which printer is installed there?' && item.source === 'bot' && item.fromBot.id === winBot && item.fromBot.name && item.from === item.fromBot.name && item.depth === 1, 'the other agent gets a task from a teammate bot: ' + JSON.stringify(item));
    ok((await askGet(win, q.json.askId)).json.state === 'working', 'still working');
    const waitAns = askGet(win, q.json.askId, 20); await sleep(150);
    await local.result(item.id, 'done', 'An HP LaserJet.');
    const ans = await waitAns; ok(ans.json.state === 'done' && ans.json.text === 'An HP LaserJet.' && ans.json.bot.id === localBot, 'the reply comes back as soon as it is ready: ' + ans.text);
    const chat = await chatOf(localBot), u = chat.at(-2);
    ok(u.role === 'user' && u.from === item.fromBot.name && chat.at(-1).blocks.at(-1).text === 'An HP LaserJet.', 'the asked bot\'s chat shows who asked and what it answered');
    ok((await askGet(local, q.json.askId)).status === 404, 'a question belongs to the device that asked it');
    // by name, and the refusals
    const byName = await askBot(win, 'kali', 'hello'); ok(byName.status === 200 && byName.json.bot.id === localBot, 'by name: ' + byName.text);
    const it2 = await nextTask(local); await local.result(it2.id, 'done', 'hi');
    ok((await askBot(win, 'nobody-by-that-name', 'x')).json.code === 'no-bot', 'no such bot');
    ok((await askBot(win, winBot, 'x')).json.code === 'no-bot', 'not itself');
    ok((await askBot(win, localBot, '   ')).status === 400, 'an empty message');
    ok((await askBot(win, localBot, 'x', 'i_notatask')).json.code === 'no-task', 'a task that does not run');
  });

  await test('a WitBox bot is asked the same way: the message is in its chat as a teammate\'s, and it does not carry the owner\'s authority', async () => {
    const q = await askBot(win, 'botA', 'what is on the calendar today?'); ok(q.status === 200 && q.json.bot.name === 'A', 'asked: ' + q.text);
    let ans; for (let i = 0; i < 40; i++) { ans = (await askGet(win, q.json.askId, 1)).json; if (ans.state !== 'working') break; }
    ok(['done', 'error'].includes(ans.state), 'the bot\'s turn ended (no model is connected in this test): ' + JSON.stringify(ans));
    const u = (await chatOf('botA')).find((m) => m.role === 'user' && m.blocks[0].text === 'what is on the calendar today?');
    ok(u && u.from === (await win.call('/mesh/v1/bots')).json.me.name, 'the bot got it as a message from the agent, by name: ' + JSON.stringify(u));
  });

  await test('no loops: a bot that is already part of the request is not asked back, and a request passes between bots twice at most', async () => {
    // the owner → win; win asks local (depth 1); local may not ask win back
    const t0 = await handTask(win, winBot, 'find out which printer the other computer has', V12);
    ok(t0.depth === undefined && t0.fromBot === undefined, 'a task from the owner names no bot');
    const q1 = await askBot(win, localBot, 'which printer?', t0.id); ok(q1.status === 200, 'win asks local: ' + q1.text);
    const t1 = await nextTask(local); ok(t1.depth === 1 && t1.fromBot.id === winBot, 'local gets it at depth 1');
    const back = await askBot(local, winBot, 'and which one do you have?', t1.id);
    ok(back.status === 409 && back.json.code === 'loop', 'asking back the bot that waits is refused: ' + back.text);
    // local asks the third (depth 2); the third may not ask anyone
    const q2 = await askBot(local, thirdBot, 'do you know?', t1.id); ok(q2.status === 200, 'local asks the third: ' + q2.text);
    const t2 = await nextTask(third); ok(t2.depth === 2 && t2.fromBot.id === localBot, 'the third gets it at depth 2');
    const deep = await askBot(third, 'botA', 'one more', t2.id); ok(deep.status === 409 && deep.json.code === 'depth', 'no further: ' + deep.text);
    ok((await askBot(third, winBot, 'x', t2.id)).status === 409, 'and never back to the start of the chain');
    await third.result(t2.id, 'done', 'No.'); ok((await askGet(local, q2.json.askId, 5)).json.text === 'No.', 'the third answers local');
    await local.result(t1.id, 'done', 'An HP.'); ok((await askGet(win, q1.json.askId, 5)).json.text === 'An HP.', 'local answers win');
    await win.result(t0.id, 'done', 'The other computer has an HP.'); await sleep(150);
    ok((await chatOf(winBot)).at(-1).blocks.at(-1).text === 'The other computer has an HP.', 'and the owner gets the answer');
    // without a task (the owner asked in the device's own window) a bot may be asked, and it starts a new request
    const own = await askBot(local, winBot, 'on my own account'); ok(own.status === 200, 'asked: ' + own.text);
    const t3 = await nextTask(win); ok(t3.depth === 1, 'depth 1'); await win.result(t3.id, 'done', 'ok');
  });

  await test('Stop goes with the work: stopping a bot stops what it handed over, down the whole chain', async () => {
    for (const d of [local, win, third]) await drain(d);
    const t0 = await handTask(win, winBot, 'a long job across the computers', V12);
    const q1 = await askBot(win, localBot, 'your part of the job', t0.id); const t1 = await nextTask(local);
    await local.result(t1.id, 'working', { text: 'Working on my part' });
    const q2 = await askBot(local, thirdBot, 'and yours', t1.id); const t2 = await nextTask(third);
    ok((await pressStop(winBot)).status === 200, 'the owner presses Stop on the first bot'); await sleep(250);
    ok((await drain(win)).some((i) => i.type === 'cancel' && i.id === t0.id), 'its device is told to stop');
    ok((await drain(local)).some((i) => i.type === 'cancel' && i.id === t1.id), 'the bot it asked is stopped');
    ok((await drain(third)).some((i) => i.type === 'cancel' && i.id === t2.id), 'and the one that bot asked');
    ok((await askGet(win, q1.json.askId)).json.state === 'stopped' && (await askGet(local, q2.json.askId)).json.state === 'stopped', 'both questions say stopped');
    ok((await chatOf(winBot)).at(-1).status === 'stopped' && (await chatOf(localBot)).at(-1).status === 'stopped' && (await chatOf(thirdBot)).at(-1).status === 'stopped', 'every chat says stopped');
    ok((await chatOf(localBot)).at(-1).blocks.at(-1).text === 'Working on my part', 'what was written stays');
    ok(!(await busy(winBot)) && !(await busy(localBot)) && !(await busy(thirdBot)), 'all three are free');
    ok((await local.result(t1.id, 'done', 'late')).json.ok === false, 'a late answer is dropped');
  });

  await test('the agent stops its own question; only that work stops, and a question waiting in a busy bot\'s line never starts', async () => {
    for (const d of [local, win, third]) await drain(d);
    const q = await askBot(win, localBot, 'something long'); const t = await nextTask(local);
    ok((await win.call('/mesh/v1/bots/ask/stop', { id: q.json.askId })).json.ok, 'stopped by the asker');
    ok((await askGet(win, q.json.askId)).json.state === 'stopped', 'the question says stopped');
    await sleep(150); ok((await drain(local)).some((i) => i.type === 'cancel' && i.id === t.id) && (await chatOf(localBot)).at(-1).status === 'stopped', 'the bot\'s work for it stops');
    ok((await win.call('/mesh/v1/bots/ask/stop', { id: q.json.askId })).json.ok === false, 'once');
    // local is busy with the owner's own message; win's question waits in its line and is stopped there
    const mine = await handTask(local, localBot, 'the owner\'s own job', V12);
    const q2 = await askBot(win, localBot, 'a question that waits'); await sleep(150);
    ok((await askGet(win, q2.json.askId)).json.state === 'working', 'it waits for the bot');
    await win.call('/mesh/v1/bots/ask/stop', { id: q2.json.askId }); await sleep(150);
    ok(await busy(localBot), 'the owner\'s job is not touched');
    ok(!(await drain(local)).some((i) => i.type === 'cancel'), 'nothing is cancelled on the device');
    const n = (await chatOf(localBot)).length;
    ok((await local.result(mine.id, 'done', 'The owner\'s job is done.')).json.ok, 'the owner\'s job ends normally'); await sleep(300);
    const chat = await chatOf(localBot);
    ok(chat.at(-1).blocks.at(-1).text === 'The owner\'s job is done.' && chat.length === n + 1 && !chat.some((m) => m.blocks?.[0]?.text === 'a question that waits'), 'and the stopped question never reaches the bot');
    ok((await drain(local)).every((i) => i.type !== 'task'), 'no task for it goes to the device');
    // a task that ends takes its open questions with it
    const t0 = await handTask(win, winBot, 'ends early', V12); const q3 = await askBot(win, localBot, 'left open', t0.id); const t3 = await nextTask(local);
    await win.result(t0.id, 'done', 'Done without waiting.'); await sleep(200);
    ok((await askGet(win, q3.json.askId)).json.state === 'stopped' && (await drain(local)).some((i) => i.type === 'cancel' && i.id === t3.id), 'a question left open by a finished task is stopped');
  });

  await test('at most four questions at a time from one device', async () => {
    for (const d of [local, win, third]) await drain(d);
    const ids = []; for (let i = 0; i < 4; i++) ids.push((await askBot(win, localBot, 'q' + i)).json.askId);
    const five = await askBot(win, localBot, 'q4'); ok(five.status === 429 && five.json.code === 'busy', 'the fifth is refused: ' + five.text);
    for (const id of ids) await win.call('/mesh/v1/bots/ask/stop', { id }); await sleep(300);
    ok((await askBot(third, localBot, 'x')).status === 200, 'another device is not held by it');
    const t = await nextTask(local); await local.result(t.id, 'done', 'y'); await sleep(200);
    for (const d of [local, win, third]) await drain(d);
    ok(!(await busy(localBot)), 'the bot is free');
  });

  await test('the link survives a restart of the server; the device goes on by itself meanwhile', async () => {
    await stop(proc);
    let down = false; try { await win.poll(0); } catch { down = true; } ok(down, 'the server is off: the device gets no answer (and keeps working alone)');
    proc = start(); await waitUp();
    ok((await win.poll(0)).status === 200 && (await local.poll(0)).status === 200, 'the same keys work again');
    const l = await meshList(); ok(l.devices.filter((d) => d.state === 'linked').length === 3 && l.items.length === 2, 'devices and central memory are still there');
    // news for a device that was off waits for it, also across the restart
    await req('/api/mesh/memory/check', { method: 'POST', headers: owner(), body: { q: 'nothing' } });
    await local.call('/mesh/v1/memory/decision', { item: { key: 'tea.kind', text: 'Mint', scope: 'user', topics: ['preferences'], at: Date.now(), device: local.id, deviceName: 'kali' } });
    await sleep(400); await stop(proc); proc = start(); await waitUp();
    ok((await win.poll(0)).json.items.some((x) => x.type === 'memory-decision' && x.item.key === 'tea.kind'), 'kept for the device that was away');
    ok((await win.poll(0)).json.items.length === 0, 'and handed over once');
  });

  await test('a lost device is cut off: its key stops, its address is refused by the whole server, the others are told', async () => {
    const r = await lost.call('/mesh/v1/link/request', { device: hello(lost.id, 'Old laptop') });
    await req(`/api/mesh/devices/${lost.id}/approve`, { method: 'POST', headers: owner(), body: {} });
    lost.key = (await lost.call('/mesh/v1/link/status?id=' + r.json.linkId)).json.deviceKey;
    const hanging = lost.poll(20), pw = win.poll(20); await sleep(150);
    ok((await req('/api/state', { headers: via(LOST) })).status === 200, 'before: the lost device can open WitBox');
    const c = await req(`/api/mesh/devices/${lost.id}/revoke`, { method: 'POST', headers: owner(), body: {} }); ok(c.status === 200 && c.json.blocked === 1, 'cut off: ' + c.text);
    ok((await hanging).json.items.some((x) => x.type === 'unlinked'), 'its open call is answered "unlinked"');
    ok((await pw).json.items.some((x) => x.type === 'revoked' && x.deviceId === lost.id && x.name === 'Old laptop'), 'another linked device is told');
    const p = await lost.poll(0); ok(p.status === 401 && p.json.code === 'revoked', 'its key is refused: ' + p.status + ' ' + p.text);
    ok((await req('/api/state', { headers: via(LOST) })).status === 403, 'the whole server refuses its address');
    ok((await lost.call('/mesh/v1/link/request', { device: hello(lost.id, 'Old laptop') })).status === 401, 'it cannot ask again');
    const again = await req('/mesh/v1/link/request', { method: 'POST', headers: via(WIN2), body: { device: hello(lost.id, 'Old laptop') } }); ok(again.status === 403 && again.json.code === 'revoked', 'nor under its name from another address: ' + again.status);
    const l = await meshList(), d = l.devices.find((x) => x.id === lost.id); ok(d.state === 'revoked' && !d.botId === false, 'listed as cut off');
    const st = (await req('/api/state', { headers: owner() })).json; ok(st.bots.find((b) => b.id === d.botId)?.hidden === true, 'its bot leaves the list');
    await req(`/api/bots/${d.botId}/messages`, { method: 'POST', headers: owner(), body: { text: 'are you there' } }); await sleep(300);
    ok(/no longer linked/.test((await req(`/api/bots/${d.botId}/messages`, { headers: owner() })).json.messages.at(-1).blocks[0].text), 'no work goes to it');
    ok((await req(`/api/mesh/devices/${lost.id}/forget`, { method: 'POST', headers: owner(), body: {} })).status === 409, 'a cut-off device is not forgotten by mistake');
    ok((await win.poll(0)).status === 200, 'the other devices are not touched');
    // found again: the owner lets it ask anew; it is not linked by that
    ok((await req(`/api/mesh/devices/${lost.id}/unrevoke`, { method: 'POST', headers: owner(), body: {} })).status === 200, 'allowed again');
    ok((await lost.poll(0)).status === 401, 'the old key stays dead');
    ok((await lost.call('/mesh/v1/link/request', { device: hello(lost.id, 'Old laptop') }, { authorization: '' })).json.state === 'waiting', 'it asks, and waits for the owner');
  });

  await test('Download WitMesh: the releases page always; the files of WitMesh\'s own latest release when it was looked up; Android is a beta', async () => {
    const d = (await meshList()).download, rel = (f) => f === null || (f.url.startsWith('https://github.com/avitwil/WitMesh/releases/download/') && f.url.endsWith('/' + f.name)); // the test server may have looked the real release up by now
    ok(d && d.page === 'https://github.com/avitwil/WitMesh/releases/latest' && rel(d.windows) && rel(d.android) && d.androidBeta === true, 'the page, and a file only from WitMesh\'s releases: ' + JSON.stringify(d));
    const { pick, latest, view } = await import('../server/meshdl.mjs'), B = 'https://github.com/avitwil/WitMesh/releases/download/', b = B + 'v0.2.0/', s = 'a'.repeat(64), f = (n, url = b + n, sha256 = s) => [n, { url, sha256 }];
    const got = pick(Object.fromEntries([f('WitBox.apk'), f('WitMesh-Setup-0.2.0.exe'), f('WitMesh-0.2.0.apk'), f('WitMesh-adb-0.2.0.apk'), f('WitMesh-root-0.2.0.apk'), f('WitMesh-Setup-0.1.0.exe'), f('WitMesh-Setup-0.10.0.exe')]), B);
    ok(got.windows?.name === 'WitMesh-Setup-0.10.0.exe' && got.windows.version === '0.10.0' && got.windows.sha256 === s, 'windows, the highest version: ' + JSON.stringify(got.windows));
    ok(got.android?.name === 'WitMesh-0.2.0.apk', 'android is the regular edition, not adb or root: ' + JSON.stringify(got.android));
    const bad = pick(Object.fromEntries([f('WitMesh-Setup-0.2.0.exe', 'https://evil.example/WitMesh-Setup-0.2.0.exe'), f('WitMesh-0.2.0.apk', b + 'other.apk'), f('WitMesh-Setup-0.3.0.exe', b + 'WitMesh-Setup-0.3.0.exe', 'nothex'), f('WitMesh-0.2.0.apk.exe'), f('XWitMesh-0.2.0.apk')]), B);
    ok(bad.windows === null && bad.android === null, 'another host, another file, a bad checksum, look-alike names: ' + JSON.stringify(bad));
    for (const none of [null, undefined, {}, 'x']) { const r = pick(none, B); ok(r.windows === null && r.android === null, 'no list'); }
    // the look-up, against a stand-in for GitHub
    const hd = (o) => ({ get: (k) => o[k] || null });
    const gh = (files, sums) => async (url, opt = {}) => {
      if (url.endsWith('/releases/latest')) return { status: 302, ok: false, headers: hd({ location: 'https://github.com/avitwil/WitMesh/releases/tag/v0.2.0' }) };
      if (url === b + 'SHA256SUMS') return sums ? { status: 200, ok: true, headers: hd({}), text: async () => sums } : { status: 404, ok: false, headers: hd({}) };
      const n = url.slice(b.length); return files.includes(n) && opt.method === 'HEAD' ? { status: 302, ok: false, headers: hd({}) } : { status: 404, ok: false, headers: hd({}) };
    };
    const withSums = await latest({ fetch: gh([], `${s}  WitMesh-Setup-0.2.0.exe\n${s} *WitMesh-0.2.0.apk\n${s}  WitMesh-root-0.2.0.apk\n${s}  ../evil.exe\n`), now: 5 });
    ok(withSums.tag === 'v0.2.0' && withSums.version === '0.2.0' && withSums.windows.url === b + 'WitMesh-Setup-0.2.0.exe' && withSums.windows.sha256 === s && withSums.android.name === 'WitMesh-0.2.0.apk' && withSums.at === 5, 'with a list of checksums: ' + JSON.stringify(withSums));
    const noSums = await latest({ fetch: gh(['WitMesh-Setup-0.2.0.exe']) });
    ok(noSums.windows?.url === b + 'WitMesh-Setup-0.2.0.exe' && noSums.windows.sha256 === '' && noSums.android === null, 'no list: only a file that is really there: ' + JSON.stringify(noSums));
    // a later release for Windows alone: the Android button keeps the file of the last release that has one
    const b1 = B + 'v0.2.1/', gh2 = async (url) => (url.endsWith('/releases/latest') ? { status: 302, ok: false, headers: hd({ location: 'https://github.com/avitwil/WitMesh/releases/tag/v0.2.1' }) } : url === b1 + 'SHA256SUMS' ? { status: 200, ok: true, headers: hd({}), text: async () => `${s}  WitMesh-Setup-0.2.1.exe\n` } : url === b + 'SHA256SUMS' ? { status: 200, ok: true, headers: hd({}), text: async () => `${s}  WitMesh-Setup-0.2.0.exe\n${s}  WitMesh-0.2.0.apk\n${s}  WitMesh-adb-0.2.0.apk\n` } : { status: 404, ok: false, headers: hd({}) });
    const winOnly = await latest({ fetch: gh2 });
    ok(winOnly.version === '0.2.1' && winOnly.windows.url === b1 + 'WitMesh-Setup-0.2.1.exe' && winOnly.android?.url === b + 'WitMesh-0.2.0.apk' && winOnly.android.version === '0.2.0' && winOnly.android.sha256 === s, 'Windows from the new release, Android from the last one that has it: ' + JSON.stringify(winOnly));
    let threw = false; try { await latest({ fetch: async () => ({ status: 404, ok: false, headers: hd({}) }) }); } catch { threw = true; } ok(threw, 'no release → an error, the buttons keep opening the page');
    const v = view(withSums); ok(v.page && v.windows.name && v.android.beta === true && !v.windows.beta, 'the screen is told Android is a beta: ' + JSON.stringify(v));
  });
  await test('the device leaves by itself', async () => {
    ok((await local.call('/mesh/v1/link/leave', {})).json.ok, 'left');
    ok((await local.poll(0)).status === 401, 'its key is gone');
    ok((await meshList()).devices.find((d) => d.id === local.id).state === 'left', 'listed as left');
  });

  await test('the owner\'s side of it needs the app\'s own header, like every change', async () => {
    ok((await req(`/api/mesh/devices/${win.id}/revoke`, { method: 'POST', headers: via(PHONE), body: {} })).status === 403, 'no X-CB');
    ok((await req('/api/mesh', { headers: { ...via(PHONE), 'tailscale-user-login': 'x@y.example' } })).status === 403, 'not the owner');
  });
} catch (e) { fail++; failed.push('start'); console.log('  FAIL ' + (e.stack || e.message || e)); }
await stop(proc);
console.log(fail ? `\nFAILED — ${pass}/${pass + fail}\n  ` + failed.join('\n  ') : `\nALL PASS — ${pass}/${pass}`);
if (fail) console.log(fs.readFileSync(path.join(TMP, 'server.log'), 'utf8').split('\n').filter((l) => /mesh|Error|error/.test(l)).slice(-15).join('\n'));
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
