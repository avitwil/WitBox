// WitBox connector: Telegram, through a bot of the user's own (the token BotFather gives). The Telegram bot can read
// what is written to it and answer; it sees a chat only after somebody wrote to it there.
import { connector, need, num, clip } from '../../server/wbconnector.mjs';

const msg = (m) => ({ chat_id: m.chat?.id, chat: m.chat?.title || [m.chat?.first_name, m.chat?.last_name].filter(Boolean).join(' ') || m.chat?.username, from: m.from?.username || m.from?.first_name, at: m.date ? new Date(m.date * 1000).toISOString() : undefined, text: clip(m.text || m.caption || '', 1500) });
const call = async (api, method, json) => { const r = await api('/' + method, json ? { method: 'POST', json } : {}); if (!r?.ok) throw new Error('Telegram: ' + clip(r?.description || 'the request failed', 200)); return r.result; };

export default connector({
  id: 'telegram', name: 'Telegram', nameEn: 'Telegram', icon: 'send',
  description: 'שליחה וקריאה של הודעות דרך בוט Telegram משלכם.', descriptionEn: 'Send and read messages through a Telegram bot of your own.',
  fields: [
    { key: 'token', type: 'secret', label: 'אסימון הבוט', labelEn: 'Bot token', hint: 'מ-@BotFather ב-Telegram (/newbot).', hintEn: 'From @BotFather in Telegram (/newbot).' },
    { key: 'chat', type: 'text', label: 'צ׳אט ברירת מחדל', labelEn: 'Default chat', hint: 'מזהה הצ׳אט שאליו נשלחות הודעות כשלא צוין אחר. כתבו לבוט ב-Telegram, ואז בקשו מבוט WitBox את ההודעות האחרונות כדי לראות את המזהה.', hintEn: 'The id of the chat messages go to when none is named. Write to the bot in Telegram, then ask a WitBox bot for the latest messages to see the id.' },
  ],
  base: (ctx) => 'https://api.telegram.org/bot' + ctx.secret('token'),   // Telegram's API carries the token in the path
  whoami: async (api) => '@' + (await call(api, 'getMe')).username,
  commands: {
    me: { mode: 'read', sig: 'me()', help: 'the Telegram bot', run: async (api) => { const u = await call(api, 'getMe'); return { username: u.username, name: u.first_name }; } },
    updates: { mode: 'read', sig: 'updates(limit?)', help: 'the latest messages written to the Telegram bot (with each chat_id)', run: async (api, a) => (await call(api, 'getUpdates', { limit: num(a.limit, 20, 100), allowed_updates: ['message', 'channel_post'] })).map((u) => msg(u.message || u.channel_post || {})).filter((m) => m.chat_id) },
    send: { mode: 'write', sig: 'send(text, chat_id?)', help: 'send a message (to the default chat when chat_id is not given)', verb: 'send a message', item: (a) => clip(a.text, 240), run: async (api, a, ctx) => { const chat = String(a.chat_id || ctx.settings.chat || '').trim(); if (!chat) throw new Error('no chat: give chat_id, or the user sets a default chat in Settings → Add-ons → Telegram'); const m = await call(api, 'sendMessage', { chat_id: /^-?\d+$/.test(chat) ? Number(chat) : chat, text: need(a, 'text').slice(0, 4000) }); return { sent: true, message_id: m.message_id }; } },
  },
});
