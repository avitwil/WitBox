// WitBox server. Listens on 127.0.0.1 only; exposed to the tailnet exclusively through `tailscale serve`.
import http from 'node:http';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { WebSocketServer } from 'ws';
import { ROOT, DATA, SHARED_DIR, BRAIN, SKILLS_DIR, memFile, state, save, bus, emit, uid, botDir, getBot, createBot, publicBot, messages, clearMessages, MODELS, EFFORTS, inside, shareDir, botFile } from './store.mjs';
import * as vm from './pc.mjs';
import * as agent from './agent.mjs';
import * as routines from './routines.mjs';
import * as devices from './devices.mjs';
import * as vault from './vault.mjs';
import * as browser from './browser.mjs';
import * as connectors from './connectors.mjs';
const googleBusy = new Set(); // bots whose owner is signing in to Google on their computer right now
import * as learn from './learn.mjs';
import * as dash from './dashboard.mjs';
import * as mobile from './mobile.mjs';
import * as addons from './addons.mjs';
import * as desk from './desk.mjs';
import * as update from './update.mjs';
import * as claudeauth from './claudeauth.mjs';
import * as providers from './providers/store.mjs';
import * as netw from './net.mjs';
import * as setup from './setup.mjs';

await addons.loadAddons();
try { providers.migrate(); } catch (e) { console.error('provider migration failed:', e.message); } // local models and the OpenAI add-on's key become connections

const VERSION = (() => { try { return fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim(); } catch { return 'dev'; } })();
const WEB = path.join(ROOT, 'web');
const DOWNLOADS = path.join(ROOT, 'downloads');
const NOVNC = [path.join(ROOT, 'vendor/novnc'), '/usr/share/novnc', '/usr/share/webapps/novnc', '/usr/share/noVNC'].find((d) => fs.existsSync(path.join(d, 'core/rfb.js'))) || '/usr/share/novnc';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.apk': 'application/vnd.android.package-archive', '.exe': 'application/vnd.microsoft.portable-executable', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.webmanifest': 'application/manifest+json', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.webm': 'video/webm', '.wav': 'audio/wav' };

const json = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(b); };
const readBody = (req, limit = 200 * 1024 * 1024) => new Promise((resolve, reject) => { const chunks = []; let n = 0; req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); }); req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject); });
const readJson = async (req) => { const b = await readBody(req, 8 * 1024 * 1024); return b.length ? JSON.parse(b.toString()) : {}; };

function sendFile(res, file, { download, req } = {}) {
  let st; try { st = fs.statSync(file); } catch { res.writeHead(404); return res.end('not found'); }
  if (st.isDirectory()) { res.writeHead(404); return res.end('not found'); }
  const h = { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, 'cache-control': 'no-cache' };
  if (download) h['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`;
  const rg = /^bytes=(\d*)-(\d*)$/.exec(req?.headers.range || ''); // byte ranges: needed by Safari/iOS to play video
  h['accept-ranges'] = 'bytes';
  if (rg && (rg[1] || rg[2])) {
    const start = rg[1] ? Number(rg[1]) : Math.max(0, st.size - Number(rg[2])), end = rg[1] && rg[2] ? Math.min(Number(rg[2]), st.size - 1) : st.size - 1;
    if (start > end || start >= st.size) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
    h['content-length'] = end - start + 1; h['content-range'] = `bytes ${start}-${end}/${st.size}`;
    res.writeHead(206, h); return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, h);
  fs.createReadStream(file).pipe(res);
}

// --- access control: tailnet identity (added by `tailscale serve`) -----------
function authorized(req) {
  const viaProxy = !!req.headers['x-forwarded-for'];
  if (!viaProxy) return true; // direct loopback (local machine only; the socket is bound to 127.0.0.1)
  const login = String(req.headers['tailscale-user-login'] || '').toLowerCase();
  return !!login && state.settings.allowedLogins.map((x) => x.toLowerCase()).includes(login);
}
// The browser's Origin must be the host the request was addressed to. Behind `tailscale serve` the original host
// arrives in X-Forwarded-Host (the Host header may be rewritten for the unix-socket backend).
const sameOrigin = (req) => { const o = req.headers.origin; if (!o) return true; try { const h = new URL(o).host; return h === req.headers.host || h === String(req.headers['x-forwarded-host'] || '').split(',')[0].trim(); } catch { return false; } };

async function fullState() {
  return {
    bots: state.bots.map((b) => ({ ...publicBot(b), status: agent.botStatus(b.id), desktop: vm.desktopInfo(b.id), claudeConnectors: agent.claudeConnectorsFor(b) })),
    routines: state.routines.map(({ history, ...r }) => ({ ...r, stats: routines.routineStats({ history }) })),
    settings: state.settings,
    models: allModels(), efforts: EFFORTS,
    devices: devices.listDevices(),
    inbox: state.inbox.slice(0, 50),
    dashboard: dash.publicState(),
    vm: await vm.vmStatus(),
    adminDesktop: vm.desktopInfo('admin'),
    server: { host: os.hostname(), version: VERSION },
    update: update.status(),
    claude: claudeauth.current(),
    setup: setup.brief(), // {pending}: a fresh install whose setup wizard was not finished; the app then opens /setup
  };
}

// The flat model list of the app: Claude through the subscription, then every enabled model of every connection.
// A model of an add-on that became a connection is listed once, as the connection's (unless the old path is switched on).
function allModels() {
  const conn = claudeauth.current().connectors !== false, legacy = !!state.settings.legacyTranslate;
  return [
    ...MODELS.map((m) => ({ ...m, provider: 'Claude', engine: 'claude', toolTier: 'full', ctx: 200000, connectors: conn })),
    ...addons.models().filter((m) => legacy || !providers.isAlias(m.id)).map((m) => ({ ...m, provider: m.addon, engine: 'claude', toolTier: 'full', ctx: null, connectors: false })),
    ...providers.publicModels(),
  ];
}
let usageCache = { t: 0, v: null };
async function usage() {
  if (Date.now() - usageCache.t < 60000 && usageCache.v) return usageCache.v;
  const cred = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude/.credentials.json'), 'utf8')).claudeAiOauth;
  const r = await fetch('https://api.anthropic.com/api/oauth/usage', { headers: { authorization: 'Bearer ' + cred.accessToken, 'anthropic-beta': 'oauth-2025-04-20' } });
  if (!r.ok) throw new Error('usage HTTP ' + r.status);
  const j = await r.json();
  const v = { plan: cred.subscriptionType, tier: cred.rateLimitTier, five_hour: j.five_hour, seven_day: j.seven_day, seven_day_opus: j.seven_day_opus, seven_day_sonnet: j.seven_day_sonnet, extra_usage: j.extra_usage, limits: j.limits, fetched: Date.now() };
  usageCache = { t: Date.now(), v };
  return v;
}

// --- API ---------------------------------------------------------------------
async function api(req, res, url) {
  const p = url.pathname.replace(/^\/api/, '');
  const seg = p.split('/').filter(Boolean);
  const M = req.method;
  if (M !== 'GET' && M !== 'HEAD' && req.headers['x-cb'] !== '1' && seg[0] !== 'hooks') return json(res, 403, { error: 'missing X-CB header' });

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
    if (seg[1] === 'ask' && M === 'POST') {
      const b = await readJson(req), bot = getBot(String(b.botId || '')), text = String(b.text || '').trim().slice(0, 4000);
      if (!bot) return json(res, 404, { error: 'no such bot' });
      if (!text) return json(res, 400, { error: 'empty' });
      return json(res, 200, { id: mobile.ask(bot, text, { voice: b.voice !== false, from: b.from === 'watch' ? 'watch' : 'phone' }) });
    }
    if (seg[1] === 'reply' && M === 'GET') { const r = await mobile.reply(String(url.searchParams.get('id') || ''), Number(url.searchParams.get('wait')) || 25000); return r ? json(res, 200, r) : json(res, 404, { error: 'not found' }); }
    if (seg[1] === 'stop' && M === 'POST') { const b = await readJson(req); agent.stopBot(String(b.botId || '')); return json(res, 200, { ok: true }); }
    return json(res, 404, { error: 'not found' });
  }
  if (p === '/usage' && M === 'GET') { try { return json(res, 200, await usage()); } catch (e) { return json(res, 200, { error: String(e.message) }); } }

  if (p === '/tts' && M === 'POST') { // local neural Hebrew voice for voice chat (tts/server.py)
    const b = await readJson(req); const text = String(b.text || '').slice(0, 1200);
    if (!text.trim()) return json(res, 400, { error: 'empty' });
    const av = addons.voice(); // an add-on that took over speech for voice chat; on failure the local voice answers
    if (av?.tts) try { const a = await av.tts(text); res.writeHead(200, { 'content-type': a.type, 'content-length': a.buf.length, 'cache-control': 'no-store' }); return res.end(a.buf); } catch (e) { console.error('add-on tts', e.message); }
    try {
      let wav = await ttsRequest({ text, rate: Number(b.rate) || 1 }), type = 'audio/wav';
      if (b.compact) try { wav = await compactAudio(wav); type = 'audio/ogg'; } catch (e) { console.error('tts compact', e.message); } // a watch gets it over Bluetooth: a twentieth of the size
      res.writeHead(200, { 'content-type': type, 'content-length': wav.length, 'cache-control': 'no-store' }); return res.end(wav);
    }
    catch (e) { return json(res, 503, { error: 'tts unavailable: ' + e.message }); }
  }
  if (p === '/stt' && M === 'POST') { // server-side speech-to-text (whisper.cpp) for clients without a speech API
    const audio = await readBody(req, 30 * 1024 * 1024);
    const av = addons.voice();
    if (av?.stt) try { return json(res, 200, { text: await av.stt(audio, (url.searchParams.get('lang') || 'he').slice(0, 2)) }); } catch (e) { console.error('add-on stt', e.message); }
    const mdir = path.join(DATA, 'models'); let model = null; try { const f = fs.readdirSync(mdir).filter((x) => /^ggml-.*\.bin$/.test(x)).sort()[0]; if (f) model = path.join(mdir, f); } catch {}
    if (!model) return json(res, 200, { error: 'speech model not installed' });
    const id = uid(8), src = path.join(os.tmpdir(), `cb-stt-${id}.bin`), wav = path.join(os.tmpdir(), `cb-stt-${id}.wav`);
    fs.writeFileSync(src, audio);
    try {
      const f = await vm.run('ffmpeg', ['-y', '-loglevel', 'error', '-i', src, '-ar', '16000', '-ac', '1', wav], { timeout: 30000 });
      if (f.code !== 0) return json(res, 200, { error: 'audio decode failed' });
      const lang = (url.searchParams.get('lang') || 'he').slice(0, 2);
      const w = await vm.run('whisper-cli', ['-m', model, '-l', lang, '-nt', '-np', '-t', String(Math.max(2, Math.min(8, os.cpus().length))), '-f', wav], { timeout: 120000 });
      return json(res, 200, { text: (w.stdout || '').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim() });
    } finally { fs.rmSync(src, { force: true }); fs.rmSync(wav, { force: true }); }
  }
  // ---- add-on packages (Settings → Add-ons)
  if (p === '/addons' && M === 'GET') return json(res, 200, { addons: await addons.publicList() });
  if (seg[0] === 'addons' && seg[1]) {
    try {
      if (!seg[2] && M === 'PATCH') { await addons.update(seg[1], await readJson(req)); try { providers.migrate(); } catch {} return json(res, 200, { addons: await addons.publicList() }); }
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
    const b = await readJson(req);
    for (const k of ['autoModels', 'localModels', 'language', 'userName', 'voiceLang', 'voiceRate', 'voiceName', 'mainBotId', 'builderModel', 'groups', 'timezone', 'approvalMode', 'askRules', 'allowRules', 'devView', 'updateCheck', 'legacyTranslate']) if (k in b) state.settings[k] = b[k];
    if ('localModels' in b) { try { providers.migrate(); } catch {} }
    save(); emit('settings');
    return json(res, 200, state.settings);
  }
  // ---- model providers (docs/PROVIDERS_API.md). No answer here ever carries a key.
  if (seg[0] === 'providers') {
    try {
      const view = async () => providers.publicState(await claudeauth.status(), await providers.subscriptions());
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
    try { const r = await fetch(base + '/v1/models', { headers: { authorization: 'Bearer ' + (b.apiKey || 'local'), 'x-api-key': b.apiKey || 'local' }, signal: AbortSignal.timeout(6000) }); const j = await r.json(); out.models = (j.data || j.models || []).map((m) => m.id || m.name).filter(Boolean); } catch (e) { out.modelsError = String(e.message); }
    if (b.model) {
      try {
        const r = await fetch(base + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', authorization: 'Bearer ' + (b.apiKey || 'local'), 'x-api-key': b.apiKey || 'local' }, body: JSON.stringify({ model: b.model, max_tokens: 30, messages: [{ role: 'user', content: 'Say OK' }] }), signal: AbortSignal.timeout(60000) });
        const j = await r.json(); out.ok = r.ok; out.reply = j.content?.[0]?.text || JSON.stringify(j).slice(0, 300);
      } catch (e) { out.ok = false; out.reply = String(e.message); }
    }
    return json(res, 200, out);
  }

  // ---- bots
  if (p === '/bots' && M === 'POST') return json(res, 200, publicBot(createBot(await readJson(req))));
  if (p === '/bots/draft' && M === 'POST') {
    const { description } = await readJson(req);
    const out = await agent.oneShot(`A user wants to create a personal AI bot (agent) and described it like this:\n<description>\n${String(description).slice(0, 4000)}\n</description>\nWrite the bot profile in the same language as the description. Return ONLY a JSON object with keys: name (short, friendly, 1-2 words), title (job title, 2-5 words), description (one sentence), instructions (the bot's role, how it should work, tone; 4-10 lines), tasks (standing responsibilities as a short bullet list in one string, lines starting with "- "), interests (array of 3-8 short topics), emoji (one emoji).`);
    try { return json(res, 200, JSON.parse((out.match(/\{[\s\S]*\}/) || ['{}'])[0])); } catch { return json(res, 200, { name: '', instructions: String(description) }); }
  }
  if (seg[0] === 'bots' && seg[1]) {
    const bot = getBot(seg[1]);
    const sub = seg[2];
    if (seg[1] === 'admin' && sub === 'desktop' && M === 'POST') {
      try { return json(res, 200, await vm.adminDesktop((await readJson(req)).action)); } catch (e) { if (e.status) return json(res, e.status, { error: e.message }); throw e; }
    }
    if (!bot) return json(res, 404, { error: 'no such bot' });
    if (!sub && M === 'PATCH') {
      const b = await readJson(req), sudo = !!bot.pcSudo;
      for (const k of ['name', 'title', 'description', 'instructions', 'interests', 'tasks', 'emoji', 'shape', 'color', 'modelMode', 'model', 'effortMode', 'effort', 'proactive', 'connectors', 'rules', 'hidden', 'allowTools', 'learning', 'pcSudo', 'pinned', 'group']) if (k in b) bot[k] = b[k];
      if ('fallbackModel' in b) { if (b.fallbackModel && typeof b.fallbackModel === 'string' && b.fallbackModel !== 'auto') bot.fallbackModel = b.fallbackModel.slice(0, 200); else delete bot.fallbackModel; }
      const LV = ['always', 'ask', 'never'];
      if (b.perms) for (const k of ['devices', 'vault']) if (LV.includes(b.perms[k])) bot.perms[k] = b.perms[k];
      if (b.connPerms && typeof b.connPerms === 'object') { bot.connPerms = {}; for (const [k, v] of Object.entries(b.connPerms)) if (/^[\w-]{1,80}$/.test(k) && v && ['none', 'read', 'write'].includes(v.level)) bot.connPerms[k] = { level: v.level, ask: v.ask !== false }; }
      if (b.connDefault && ['none', 'read', 'write'].includes(b.connDefault.level)) bot.connDefault = { level: b.connDefault.level, ask: b.connDefault.ask !== false };
      if (b.devicePerms && typeof b.devicePerms === 'object') { bot.devicePerms = {}; for (const [k, v] of Object.entries(b.devicePerms)) if (state.devices[k] && LV.includes(v)) bot.devicePerms[k] = v; }
      if ('unread' in b) bot.unread = Math.max(0, Number(b.unread) || 0);
      save(); emit('bots');
      if (!!bot.pcSudo !== sudo) vm.sudoChanged(bot).catch((e) => console.error('sudo switch', bot.id, e.message));
      return json(res, 200, publicBot(bot));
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
      agent.stopBot(bot.id); vm.stopDesktop(bot.id);
      vm.removePcUser(bot).catch(() => {});
      if (state.settings.mainBotId === bot.id) state.settings.mainBotId = null;
      await dash.removeBot(bot.id);
      state.bots = state.bots.filter((x) => x.id !== bot.id); state.routines = state.routines.filter((r) => r.botId !== bot.id);
      fs.rmSync(botDir(bot.id), { recursive: true, force: true });
      setTimeout(() => fs.rmSync(shareDir(bot.id), { recursive: true, force: true }), 8000); // after its mounts on the shared computer are gone
      save(); emit('bots'); emit('routines');
      return json(res, 200, { ok: true });
    }
    if (sub === 'messages' && M === 'GET') {
      const all = messages(bot.id); const limit = Number(url.searchParams.get('limit') || 60); const before = Number(url.searchParams.get('before') || Infinity);
      const f = all.filter((m) => m.ts < before);
      return json(res, 200, { messages: f.slice(-limit), more: f.length > limit });
    }
    if (sub === 'messages' && M === 'POST') {
      const b = await readJson(req);
      if (!String(b.text || '').trim() && !b.attachments?.length) return json(res, 400, { error: 'empty' });
      agent.sendMessage(bot, String(b.text || ''), { source: 'chat', attachments: b.attachments || [], voice: !!b.voice, dashboard: !!b.dashboard }).catch((e) => console.error(e));
      return json(res, 200, { ok: true });
    }
    if (sub === 'messages' && M === 'DELETE') { agent.stopBot(bot.id); clearMessages(bot.id); bot.sessionId = null; save(); return json(res, 200, { ok: true }); }
    if (sub === 'voice' && M === 'POST') { const b = await readJson(req); if (b.action === 'end') agent.closeWarm(bot.id); else agent.openWarm(bot).catch((e) => console.error('voice warm-up failed', e.message)); return json(res, 200, { ok: true }); }
    if (sub === 'stop' && M === 'POST') { agent.stopBot(bot.id); return json(res, 200, { ok: true }); }
    if (sub === 'upload' && M === 'POST') {
      const name = path.basename(url.searchParams.get('name') || 'file').replace(/[^\p{L}\p{N}._ -]/gu, '_');
      const rel = path.join('uploads', Date.now() + '-' + name);
      const buf = await readBody(req);
      fs.writeFileSync(botFile(bot.id, rel), buf);
      if (bot.pcUser) vm.vmStatus().then((s) => s.ready && vm.ensureShare(bot)).catch(() => {}); // make sure the folder is on the bot's desktop
      return json(res, 200, { name, path: rel, size: buf.length });
    }
    if (sub === 'file' && M === 'GET') {
      inside(botDir(bot.id), url.searchParams.get('path') || '');
      const f = botFile(bot.id, url.searchParams.get('path') || '');
      return sendFile(res, f, { download: url.searchParams.get('inline') !== '1' });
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
        res.writeHead(200, { 'content-type': meta.type === 'svg' ? 'image/svg+xml' : 'text/html; charset=utf-8', 'content-security-policy': 'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads', 'cache-control': 'no-store' });
        return res.end(content);
      }
      return json(res, 200, { ...meta, content });
    }
    if (sub === 'memory') {
      const f = memFile(bot);
      if (M === 'GET') return json(res, 200, { text: fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '' });
      if (M === 'PUT') { fs.writeFileSync(f, String((await readJson(req)).text || '')); return json(res, 200, { ok: true }); }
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
      return json(res, 200, vm.desktopInfo(bot.id));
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
          return json(res, 200, { ...vm.desktopInfo(bot.id), busy: true });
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
      if (M === 'GET') return fs.existsSync(f) ? json(res, 200, { path: rel, text: fs.readFileSync(f, 'utf8') }) : json(res, 404, { error: 'not found' });
      if (M === 'PUT') { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, String((await readJson(req)).text ?? '')); emit('brain', {}); return json(res, 200, { ok: true }); }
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
  if (seg[0] === 'approvals' && seg[1] && M === 'POST') { const b = await readJson(req); return json(res, 200, { ok: agent.resolveApproval(seg[1], b.decision) }); }
  if (seg[0] === 'secrets' && seg[1] && M === 'POST') { const b = await readJson(req); return json(res, 200, { ok: agent.resolveSecret(seg[1], b.cancel ? null : { values: b.values && typeof b.values === 'object' ? b.values : { value: String(b.value ?? '') }, save: b.save === true }) }); } // the values go straight to the bot's computer: never stored, never logged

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
    if (M === 'PATCH') { const b = await readJson(req); for (const k of ['name', 'prompt', 'enabled', 'model']) if (k in b) r[k] = b[k]; if (b.trigger) r.trigger = { ...r.trigger, ...b.trigger }; if ('check' in b && !b.check) r.check = null; save(); emit('routines'); return json(res, 200, r); }
    if (M === 'DELETE') { routines.deleteRoutine(r.id); return json(res, 200, { ok: true }); }
    if (seg[2] === 'run' && M === 'POST') { routines.runRoutine(r); return json(res, 200, { ok: true }); }
  }
  if (seg[0] === 'hooks' && seg[1] && M === 'POST') { const body = (await readBody(req, 1024 * 1024)).toString(); return json(res, routines.webhook(seg[1], body) ? 200 : 404, { accepted: true }); }

  // ---- devices / inbox / vm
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
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': 'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals', 'cache-control': 'no-store' });
        return res.end(dash.renderWidget(w.id, { theme: url.searchParams.get('theme'), accent: url.searchParams.get('acc'), lang: url.searchParams.get('lang') }));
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
        agent.sendMessage(bot, `${a.prompt}\n\n↳ ${sg.title}${sg.text ? ' — ' + sg.text : ''}`, { source: 'chat' }).catch((e) => console.error(e));
        dash.removeSuggestion(sg.id);
        return json(res, 200, { ok: true, botId: bot.id });
      }
      if (!seg[3] && M === 'DELETE') return json(res, 200, { ok: dash.removeSuggestion(sg.id) });
    }
    return json(res, 404, { error: 'not found' });
  }
  if (p === '/vault' && M === 'GET') return json(res, 200, { items: vault.list() });
  if (p === '/vault' && M === 'POST') return json(res, 200, vault.upsert(null, await readJson(req)));
  if (seg[0] === 'vault' && seg[1]) {
    if (!vault.get(seg[1])) return json(res, 404, { error: 'not found' });
    if (seg[2] === 'secret' && M === 'GET') return json(res, 200, { password: vault.reveal(seg[1]) || '' });
    if (M === 'PATCH') return json(res, 200, vault.upsert(seg[1], await readJson(req)));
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
    if (!authorized(req)) { res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('WitBox: access is limited to the owner\'s tailnet identity.'); }
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname.startsWith('/downloads/')) return sendFile(res, inside(DOWNLOADS, decodeURIComponent(url.pathname.slice(11))), { download: true });
    if (url.pathname.startsWith('/novnc/')) return sendFile(res, inside(NOVNC, decodeURIComponent(url.pathname.slice(7))));
    if (url.pathname.startsWith('/assets/')) return sendFile(res, inside(path.join(ROOT, 'assets'), decodeURIComponent(url.pathname.slice(8))), { req });
    let f = url.pathname === '/' ? 'index.html' : url.pathname === '/setup' ? 'setup.html' : decodeURIComponent(url.pathname.slice(1));
    return sendFile(res, inside(WEB, f));
  } catch (e) {
    console.error(req.method, req.url, e);
    if (!res.headersSent) json(res, 500, { error: String(e.message || e) }); else res.end();
  }
});

// --- WebSockets --------------------------------------------------------------
// ---- local TTS worker (python, kept loaded; restarted if it dies)
const TTS_SOCK = path.join(DATA, 'tts.sock'); let ttsProc = null, ttsReady = false;
function startTts() {
  const py = path.join(ROOT, 'tts/src/.venv/bin/python'), script = path.join(ROOT, 'tts/server.py');
  if (!fs.existsSync(py) || !fs.existsSync(script)) return;
  ttsReady = false;
  ttsProc = spawn(py, [script, TTS_SOCK], { stdio: ['ignore', 'pipe', 'pipe'] });
  ttsProc.stdout.on('data', (d) => { if (String(d).includes('tts ready')) { ttsReady = true; console.log('TTS worker ready'); } });
  ttsProc.stderr.on('data', (d) => { const t = String(d).trim(); if (t && !/Warning/i.test(t)) console.error('tts:', t.slice(0, 300)); });
  ttsProc.on('exit', () => { ttsReady = false; ttsProc = null; setTimeout(startTts, 5000); });
}
function ttsRequest(body) {
  return new Promise((resolve, reject) => {
    if (!ttsReady) return reject(new Error('starting'));
    const data = Buffer.from(JSON.stringify(body));
    const r = http.request({ socketPath: TTS_SOCK, method: 'POST', path: '/', headers: { 'content-type': 'application/json', 'content-length': data.length }, timeout: 30000 }, (resp) => {
      const chunks = []; resp.on('data', (c) => chunks.push(c)); resp.on('end', () => (resp.statusCode === 200 ? resolve(Buffer.concat(chunks)) : reject(new Error(Buffer.concat(chunks).toString().slice(0, 200)))));
    });
    r.on('error', reject); r.on('timeout', () => r.destroy(new Error('timeout'))); r.end(data);
  });
}
startTts();
process.on('exit', () => { try { ttsProc?.kill(); } catch {} });

const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
const vncViewers = new Map(); // botId -> open desktop viewers
const uiClients = new Set();
bus.on('event', (e) => { const s = JSON.stringify(e); for (const ws of uiClients) if (ws.readyState === 1 && ws.bufferedAmount < 8e6) ws.send(s); });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  if (!authorized(req) || !sameOrigin(req)) { console.log(`[ws] rejected ${url.pathname} auth=${authorized(req)} origin=${req.headers.origin || '-'} host=${req.headers.host} xfh=${req.headers['x-forwarded-host'] || '-'}`); socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const p = url.pathname;
    if (p === '/ws/ui') {
      uiClients.add(ws);
      const t0 = Date.now(); const ua = /Android/.test(req.headers['user-agent'] || '') ? 'android' : 'other';
      ws.on('close', (code) => console.log(`[ui-ws] closed code=${code} after ${Math.round((Date.now() - t0) / 1000)}s (${ua})`));
      const t = setInterval(() => { try { ws.ping(); } catch {} }, 25000);
      ws.on('close', () => { uiClients.delete(ws); clearInterval(t); }); ws.on('error', () => {});
    } else if (p === '/ws/notify') devices.attachNotify(ws, url.searchParams);
    else if (p === '/ws/device') devices.attachDevice(ws, url.searchParams);
    else if (p.startsWith('/ws/vnc/')) {
      const bid = p.slice(8), target = vm.vncTarget(bid);
      if (!target) return ws.close();
      // when the last viewer of a desktop goes away (tab closed, reload, network), the user's control goes with it:
      // a desktop is never left in shared control or taken over with nobody there
      vncViewers.set(bid, (vncViewers.get(bid) || 0) + 1);
      ws.on('close', () => { const n = (vncViewers.get(bid) || 1) - 1; vncViewers.set(bid, n); if (n <= 0) setTimeout(() => { if ((vncViewers.get(bid) || 0) <= 0 && !vm.desktopInfo(bid).teaching) { vm.setShared(bid, false); vm.setTakeover(bid, false); } }, 4000); });
      const tcp = net.connect(target); // a TCP port on loopback (VM) or a private unix socket (containers)
      tcp.on('data', (d) => { if (ws.readyState === 1) ws.send(d); });
      tcp.on('close', () => ws.close()); tcp.on('error', () => ws.close());
      ws.on('message', (d) => tcp.write(d)); ws.on('close', () => tcp.destroy()); ws.on('error', () => tcp.destroy());
    } else ws.close();
  });
});

// First run: start with one main bot so the dashboard and chat are usable right away — unless the setup wizard of a
// fresh install is still open: then its last step creates the bot, in the language chosen there (setup.mjs).
if (!setup.pending()) setup.seedMainBot(); // (before the socket's restrictive umask below, which would make the new bot's folders unusable)
// Listen on a private unix socket only (mode 600): nothing on the network — not even other local users or the
// shared-computer VM (whose NAT can reach the host's loopback TCP ports) — can connect. `tailscale serve` proxies the
// tailnet HTTPS endpoint to this socket. Set PORT to additionally open a loopback TCP port for development.
const SOCK = path.join(DATA, 'server.sock');
try { fs.unlinkSync(SOCK); } catch {}
const prevMask = process.umask(0o177);
bus.on('event', (e) => { if (e.type === 'share-missing') devices.notify({ botId: '', botName: 'WitBox', title: state.settings.language === 'en' ? 'Restart the shared computer' : 'צריך להפעיל מחדש את המחשב המשותף', body: state.settings.language === 'en' ? 'The folders shared between each bot and its computer start working after one restart: Settings → Computer → Restart.' : 'התיקיות המשותפות בין כל בוט למחשב שלו יתחילו לעבוד אחרי הפעלה מחדש אחת: הגדרות ← מחשב ← הפעלה מחדש.', priority: 'normal', url: '/#/settings/computer' }); });
server.listen(SOCK, () => {
  process.umask(prevMask); fs.chmodSync(SOCK, 0o600); console.log('WitBox server on unix:' + SOCK);
  // NET_MODE=builtin: our own tailnet node in front of the socket (nothing starts in the default mode). On a first
  // run the identity let in is the user the node was signed in as — and nobody else.
  netw.start({ ownerSeen: (login) => { if (!state.settings.allowedLogins?.length) { state.settings.allowedLogins = [login]; save(); console.log('access granted to the tailnet owner: ' + login); } } });
});
if (process.env.PORT) http.createServer((q, s) => server.emit('request', q, s)).on('upgrade', (q, s, h) => server.emit('upgrade', q, s, h)).listen(Number(process.env.PORT), '127.0.0.1', () => console.log('dev TCP port ' + process.env.PORT));
setup.start({ api, allModels }); // a fresh install: the wizard's own loopback address (nothing opens on an existing install)
mobile.start(); desk.start(); update.start(); claudeauth.start(); // the chat sidebar inside the bots' desktops talks to this (loopback only, per-bot token)
if (!process.env.WITBOX_NO_SCHEDULER) { routines.startScheduler(); learn.startDaily(); connectors.startDaily(); } // WITBOX_NO_SCHEDULER=1: demo / development instance, never runs routines on its own
// First run: nobody is allowed in yet — let in the tailnet user who owns this machine (and nobody else).
if (!state.settings.allowedLogins?.length && netw.MODE !== 'builtin') vm.run('tailscale', ['status', '--json'], { timeout: 8000 }).then((r) => { try { const j = JSON.parse(r.stdout); const login = j.User?.[j.Self?.UserID]?.LoginName; if (login) { state.settings.allowedLogins = [login]; save(); console.log('access granted to the tailnet owner: ' + login); } else console.log('could not detect the tailnet owner; add it to settings.allowedLogins in data/state.json'); } catch { console.log('tailscale is not running: nobody can connect until it is, then restart witbox'); } });
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => vm.shutdown().finally(() => process.exit(0)));
process.on('unhandledRejection', (e) => console.error('unhandledRejection', e));
