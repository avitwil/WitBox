// WitBox connector: Slack (the bot token of a Slack app installed in the user's workspace, xoxb-…).
import { connector, need, num, clip } from '../../server/wbconnector.mjs';

const call = async (api, method, o = {}) => { const r = await api('/' + method, o); if (!r?.ok) throw new Error('Slack: ' + clip(r?.error || 'the request failed', 120) + (r?.needed ? ` (the app needs the scope ${r.needed})` : '')); return r; };

export default connector({
  id: 'slack', name: 'Slack', nameEn: 'Slack', icon: 'chat',
  description: 'קריאת ערוצים ושליחת הודעות ב-Slack.', descriptionEn: 'Read channels and send messages in Slack.',
  tokenHelp: 'אסימון הבוט (xoxb-…) של אפליקציית Slack שהתקנתם בסביבת העבודה. הבוט רואה רק ערוצים שהוזמן אליהם.', tokenHelpEn: 'The bot token (xoxb-…) of a Slack app you installed in the workspace. It sees only the channels it was invited to.',
  base: () => 'https://slack.com/api',
  headers: (ctx) => ({ authorization: 'Bearer ' + ctx.secret('token') }),
  whoami: async (api) => { const r = await call(api, 'auth.test'); return `${r.user} @ ${r.team}`; },
  commands: {
    channels: { mode: 'read', sig: 'channels(limit?)', help: 'the channels', run: async (api, a) => (await call(api, 'conversations.list', { query: { limit: num(a.limit, 100, 200), exclude_archived: true, types: 'public_channel,private_channel' } })).channels.map((c) => ({ id: c.id, name: c.name, member: c.is_member, topic: clip(c.topic?.value, 100) })) },
    history: { mode: 'read', sig: 'history(channel, limit?)', help: 'the latest messages of a channel (channel: its id)', run: async (api, a) => (await call(api, 'conversations.history', { query: { channel: need(a, 'channel'), limit: num(a.limit, 30, 100) } })).messages.map((m) => ({ user: m.user || m.username, at: m.ts ? new Date(Number(m.ts) * 1000).toISOString() : undefined, ts: m.ts, text: clip(m.text, 1500), replies: m.reply_count })) },
    users: { mode: 'read', sig: 'users()', help: 'the people of the workspace (to tell who a user id is)', run: async (api) => (await call(api, 'users.list', { query: { limit: 200 } })).members.filter((u) => !u.deleted && !u.is_bot).map((u) => ({ id: u.id, name: u.real_name || u.name })) },
    send: { mode: 'write', sig: 'send(channel, text, thread_ts?)', help: 'post a message to a channel (or into a thread)', verb: 'post a message', item: (a) => `${a.channel}: ${clip(a.text, 220)}`, run: async (api, a) => { const r = await call(api, 'chat.postMessage', { method: 'POST', json: { channel: need(a, 'channel'), text: need(a, 'text').slice(0, 12000), ...(a.thread_ts ? { thread_ts: String(a.thread_ts) } : {}) } }); return { sent: true, ts: r.ts }; } },
  },
});
