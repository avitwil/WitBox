// WitBox connector: Trello (the API key and token of the user's account).
import { connector, need, clip } from '../../server/wbconnector.mjs';

const card = (c) => ({ id: c.id, name: clip(c.name, 200), list: c.idList, due: c.due, labels: (c.labels || []).map((l) => l.name || l.color), description: clip(c.desc, 600), url: c.shortUrl });

export default connector({
  id: 'trello', name: 'Trello', nameEn: 'Trello', icon: 'layout',
  description: 'לוחות, רשימות וכרטיסים ב-Trello.', descriptionEn: 'Boards, lists and cards in Trello.',
  fields: [
    { key: 'key', type: 'secret', label: 'מפתח API', labelEn: 'API key', hint: 'מ-trello.com/power-ups/admin (API key של ה-Power-Up שלכם).', hintEn: 'From trello.com/power-ups/admin (the API key of your Power-Up).' },
    { key: 'token', type: 'secret', label: 'אסימון', labelEn: 'Token', hint: 'האסימון שנוצר מאותו דף ("Token").', hintEn: 'The token generated from the same page ("Token").' },
  ],
  base: () => 'https://api.trello.com/1',
  headers: (ctx) => ({ authorization: `OAuth oauth_consumer_key="${ctx.secret('key')}", oauth_token="${ctx.secret('token')}"` }),   // in a header, never in the address
  whoami: async (api) => (await api('/members/me', { query: { fields: 'username' } })).username,
  commands: {
    boards: { mode: 'read', sig: 'boards()', help: 'my open boards', run: async (api) => (await api('/members/me/boards', { query: { filter: 'open', fields: 'name,url' } })).map((b) => ({ id: b.id, name: b.name, url: b.url })) },
    lists: { mode: 'read', sig: 'lists(board)', help: 'the lists of a board (board: its id)', run: async (api, a) => (await api(`/boards/${encodeURIComponent(need(a, 'board'))}/lists`, { query: { filter: 'open', fields: 'name' } })).map((l) => ({ id: l.id, name: l.name })) },
    cards: { mode: 'read', sig: 'cards(board?, list?)', help: 'the open cards of a board or of one list', run: async (api, a) => (await api(a.list ? `/lists/${encodeURIComponent(String(a.list))}/cards` : `/boards/${encodeURIComponent(need(a, 'board'))}/cards`, { query: { filter: 'open', fields: 'name,idList,due,labels,desc,shortUrl' } })).slice(0, 150).map(card) },
    add_card: { mode: 'write', sig: 'add_card(list, name, description?, due?)', help: 'a new card in a list', verb: 'add a card', item: (a) => clip(a.name, 200), run: async (api, a) => card(await api('/cards', { method: 'POST', json: { idList: need(a, 'list'), name: need(a, 'name'), ...(a.description ? { desc: String(a.description) } : {}), ...(a.due ? { due: String(a.due) } : {}) } })) },
    move_card: { mode: 'write', sig: 'move_card(card, list)', help: 'move a card to another list', verb: 'move a card', run: async (api, a) => card(await api(`/cards/${encodeURIComponent(need(a, 'card'))}`, { method: 'PUT', json: { idList: need(a, 'list') } })) },
    comment: { mode: 'write', sig: 'comment(card, text)', help: 'comment on a card', verb: 'comment on a card', item: (a) => clip(a.text, 220), run: async (api, a) => { await api(`/cards/${encodeURIComponent(need(a, 'card'))}/actions/comments`, { method: 'POST', json: { text: need(a, 'text') } }); return { ok: true }; } },
  },
});
