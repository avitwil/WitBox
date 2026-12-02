// Desk channel: what the chat sidebar inside a bot's desktop (vm/desktop/witbox-chat) talks to.
// It is a separate, deliberately tiny HTTP listener on the host's loopback — reachable from the shared computer through
// the VM's built-in gateway, never from the network — and it is NOT the WitBox API: a per-bot token opens exactly one
// thing, that bot's own conversation. Everything on the bot's computer runs as the bot's user, so the bot itself could
// call this too; that is why it can read only what the bot already knows, cannot answer approvals, and accepts a
// message only while the user holds the mouse and keyboard of that desktop (shared control or take-over).
import http from 'node:http';
import crypto from 'node:crypto';
import { state, save, emit, messages, CONFIG } from './store.mjs';
import * as vm from './vm.mjs';
import * as agent from './agent.mjs';
import { flatten } from './witui.mjs';

export const DESK_PORT = Number(process.env.WITBOX_DESK_PORT || CONFIG.WITBOX_DESK_PORT) || 47810;
const GATEWAY = '10.0.2.2'; // the host as the shared computer sees it (QEMU user networking)
const shq = (v) => "'" + String(v).replace(/'/g, "'\\''") + "'";

const tokenOf = (bot) => { if (!bot.deskToken) { bot.deskToken = crypto.randomBytes(24).toString('base64url'); save(); } return bot.deskToken; };
const botByToken = (t) => { if (!t || t.length < 20) return null; const a = Buffer.from(t); return state.bots.find((b) => b.deskToken && b.deskToken.length === t.length && crypto.timingSafeEqual(Buffer.from(b.deskToken), a)) || null; };

// The sidebar's settings file in the bot user's home (root writes it, the user owns it, nobody else can read it).
const written = new Map(); // botId -> signature of what is on disk
export async function writeConfig(bot) {
  if (!bot?.pcUser || bot.id === 'admin' || !listening) return;
  const cfg = JSON.stringify({ url: `http://${GATEWAY}:${DESK_PORT}`, token: tokenOf(bot), name: bot.name, lang: state.settings.language === 'en' ? 'en' : 'he' });
  if (written.get(bot.id) === cfg) return;
  const u = bot.pcUser, f = `/home/${u}/.config/witbox-chat.json`;
  const r = await vm.pcExec(`install -d -o ${u} -g ${u} /home/${u}/.config && umask 077 && printf %s ${shq(cfg)} > ${f}.new && chown ${u}:${u} ${f}.new && chmod 600 ${f}.new && mv -f ${f}.new ${f} && echo cfgok`).catch(() => ({ stdout: '' }));
  if (r.stdout.includes('cfgok')) written.set(bot.id, cfg);
}

const view = (m) => {
  const blocks = m.blocks || [];
  const text = flatten(blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n')).trim().slice(0, 6000);
  return { id: m.id, ts: m.ts, role: m.role, from: m.from || undefined, status: m.status || undefined, text, tools: blocks.filter((b) => b.type === 'tool').length || undefined, approval: blocks.some((b) => (b.type === 'approval' || b.type === 'secret' || b.type === 'takeover') && b.status === 'pending') || undefined };
};

const sent = new Map(); // botId -> timestamps of messages accepted from the sidebar
let listening = false;

export function start() {
  const srv = http.createServer(async (req, res) => {
    const json = (code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(b) }); res.end(b); };
    try {
      const bot = botByToken(/^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1]);
      if (!bot) return json(401, { error: 'unauthorized' });
      const p = (req.url || '').split('?')[0], en = state.settings.language === 'en';
      if (req.method === 'GET' && p === '/desk/messages') {
        return json(200, { bot: { name: bot.name, emoji: bot.emoji || '', color: bot.color || '', status: agent.botStatus(bot.id) }, control: vm.desktopInfo(bot.id), messages: messages(bot.id).slice(-40).map(view).filter((m) => m.text || m.tools || m.approval) });
      }
      if (req.method !== 'POST') return json(404, { error: 'not found' });
      let body = ''; for await (const c of req) { body += c; if (body.length > 20000) return json(413, { error: 'too large' }); }
      let b = {}; try { b = JSON.parse(body || '{}'); } catch {}
      const d = vm.desktopInfo(bot.id), present = d.running && (d.shared || d.takeover);
      if (p === '/desk/send') {
        const text = String(b.text || '').trim().slice(0, 4000);
        if (!text) return json(400, { error: 'empty' });
        // only a person holding this desktop's mouse and keyboard can be typing here
        if (!present) return json(403, { error: en ? 'Writing from the sidebar works while you share control of this desktop (WitBox app → the bot\'s computer → Shared control).' : 'כתיבה מהסרגל פועלת כשאתה בשליטה משותפת על שולחן העבודה (אפליקציית WitBox ← המחשב של הבוט ← שליטה משותפת).' });
        const now = Date.now(), log = (sent.get(bot.id) || []).filter((t) => now - t < 3600e3);
        if (log.length && now - log[log.length - 1] < 2000) return json(429, { error: en ? 'One moment…' : 'רגע…' });
        if (log.length >= 60) return json(429, { error: en ? 'Too many messages from the sidebar this hour.' : 'יותר מדי הודעות מהסרגל בשעה האחרונה.' });
        log.push(now); sent.set(bot.id, log);
        agent.sendMessage(bot, text, { source: 'chat', promptExtra: '\n\n[This message was typed in the chat sidebar on your own desktop, while the user shares control of it. The user is looking at your desktop right now.]' }).catch((e) => console.error('desk send', e.message));
        return json(200, { ok: true });
      }
      if (p === '/desk/stop') { agent.stopBot(bot.id); return json(200, { ok: true }); }
      if (p === '/desk/voice') { // the microphone lives in the WitBox app: ask the app that is showing this desktop to open the voice conversation
        if (!present) return json(403, { error: en ? 'Voice works while you share control of this desktop.' : 'שיחה קולית פועלת כשאתה בשליטה משותפת על שולחן העבודה.' });
        emit('desk-voice', { botId: bot.id });
        return json(200, { ok: true });
      }
      return json(404, { error: 'not found' });
    } catch (e) { try { json(500, { error: 'error' }); } catch {} }
  });
  srv.on('error', (e) => console.error('desk channel:', e.message));
  srv.listen(DESK_PORT, '127.0.0.1', () => { listening = true; console.log('desk channel on 127.0.0.1:' + DESK_PORT); });
  vm.hooks.beforeDesktop = writeConfig;
  // sessions that are already open on the shared computer get their settings without waiting for the desktop to be opened
  const all = async () => { if ((await vm.vmStatus()).ready) for (const b of state.bots) await writeConfig(b); };
  setTimeout(() => all().catch(() => {}), 20000); setInterval(() => all().catch(() => {}), 10 * 60000);
}
