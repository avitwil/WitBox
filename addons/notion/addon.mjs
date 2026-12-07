// WitBox connector: Notion (an internal integration's token; the pages it sees are the ones shared with it in Notion).
import { connector, need, num, clip } from '../../server/wbconnector.mjs';

const plain = (rt) => (rt || []).map((t) => t.plain_text || '').join('');
const titleOf = (p) => { for (const v of Object.values(p.properties || {})) if (v?.type === 'title') return plain(v.title); return plain(p.title) || ''; };
const item = (p) => ({ id: p.id, type: p.object, title: clip(titleOf(p), 160), edited: p.last_edited_time, url: p.url });
const blockText = (b) => { const d = b[b.type] || {}; const t = plain(d.rich_text); const pre = { heading_1: '# ', heading_2: '## ', heading_3: '### ', bulleted_list_item: '- ', numbered_list_item: '1. ', to_do: d.checked ? '[x] ' : '[ ] ', quote: '> ' }[b.type] || ''; return b.type === 'child_page' ? `[page: ${d.title}]` : t ? pre + t : ''; };
const para = (text) => String(text).split(/\n+/).filter((l) => l.trim()).slice(0, 90).map((l) => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: l.slice(0, 1900) } }] } }));
const cell = (v) => { const t = v?.type, x = v?.[t]; return t === 'title' || t === 'rich_text' ? plain(x) : t === 'select' || t === 'status' ? x?.name : t === 'multi_select' ? (x || []).map((o) => o.name) : t === 'date' ? x?.start : t === 'people' ? (x || []).map((o) => o.name) : ['number', 'checkbox', 'url', 'email', 'phone_number'].includes(t) ? x : undefined; };

export default connector({
  id: 'notion', name: 'Notion', nameEn: 'Notion', icon: 'file',
  description: 'חיפוש, קריאה וכתיבה של דפים ומסדי נתונים ב-Notion.', descriptionEn: 'Search, read and write pages and databases in Notion.',
  tokenHelp: 'אסימון של אינטגרציה פנימית (notion.so/my-integrations). ב-Notion שתפו עם האינטגרציה רק את הדפים שהבוטים צריכים.', tokenHelpEn: 'The token of an internal integration (notion.so/my-integrations). In Notion, share with the integration only the pages the bots need.',
  base: () => 'https://api.notion.com/v1',
  headers: (ctx) => ({ authorization: 'Bearer ' + ctx.secret('token'), 'notion-version': '2022-06-28' }),
  whoami: async (api) => { const u = await api('/users/me'); return u.name || u.bot?.workspace_name || 'integration'; },
  commands: {
    search: { mode: 'read', sig: 'search(query?, limit?)', help: 'pages and databases by title', run: async (api, a) => (await api('/search', { method: 'POST', json: { query: String(a.query || ''), page_size: num(a.limit, 20, 50) } })).results.map(item) },
    page: { mode: 'read', sig: 'page(id)', help: 'a page: its properties and text', run: async (api, a) => { const id = need(a, 'id'), p = await api('/pages/' + encodeURIComponent(id)), b = await api(`/blocks/${encodeURIComponent(id)}/children`, { query: { page_size: 100 } }); return { ...item(p), properties: Object.fromEntries(Object.entries(p.properties || {}).map(([k, v]) => [k, cell(v)]).filter(([, v]) => v !== undefined && v !== '')), text: clip(b.results.map(blockText).filter(Boolean).join('\n'), 9000), more: b.has_more }; } },
    database: { mode: 'read', sig: 'database(id, limit?)', help: 'the rows of a database', run: async (api, a) => (await api(`/databases/${encodeURIComponent(need(a, 'id'))}/query`, { method: 'POST', json: { page_size: num(a.limit, 30, 100) } })).results.map((p) => ({ id: p.id, url: p.url, ...Object.fromEntries(Object.entries(p.properties || {}).map(([k, v]) => [k, cell(v)]).filter(([, v]) => v !== undefined && v !== '')) })) },
    create_page: { mode: 'write', sig: 'create_page(parent, title, text?)', help: 'a new page under a page (parent: the id of a page)', verb: 'create a page', item: (a) => String(a.title || ''), run: async (api, a) => { const p = await api('/pages', { method: 'POST', json: { parent: { page_id: need(a, 'parent') }, properties: { title: { title: [{ type: 'text', text: { content: need(a, 'title').slice(0, 300) } }] } }, children: a.text ? para(a.text) : [] } }); return { id: p.id, url: p.url }; } },
    append: { mode: 'write', sig: 'append(page, text)', help: 'add text at the end of a page', verb: 'add to a page', item: (a) => clip(a.text, 200), run: async (api, a) => { await api(`/blocks/${encodeURIComponent(need(a, 'page'))}/children`, { method: 'PATCH', json: { children: para(need(a, 'text')) } }); return { ok: true }; } },
  },
});
