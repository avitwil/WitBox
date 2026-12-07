// WitBox connector: Jira Cloud (the site's address, the account's e-mail and an API token).
import { connector, need, num, clip } from '../../server/wbconnector.mjs';

const text = (n) => (!n ? '' : n.type === 'text' ? n.text || '' : (n.content || []).map(text).join(['paragraph', 'heading', 'listItem'].includes(n.type) ? '' : '') + (['paragraph', 'heading', 'listItem'].includes(n.type) ? '\n' : ''));
const adf = (s) => ({ type: 'doc', version: 1, content: String(s).split(/\n+/).filter((l) => l.trim()).slice(0, 80).map((l) => ({ type: 'paragraph', content: [{ type: 'text', text: l.slice(0, 3000) }] })) });
const issue = (i) => ({ key: i.key, summary: clip(i.fields?.summary, 200), status: i.fields?.status?.name, type: i.fields?.issuetype?.name, assignee: i.fields?.assignee?.displayName, priority: i.fields?.priority?.name, updated: i.fields?.updated });
const key = (a, n = 'key') => { const k = need(a, n).toUpperCase(); if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(k)) throw new Error(`"${n}" is an issue key such as ABC-123`); return k; };

export default connector({
  id: 'jira', name: 'Jira', nameEn: 'Jira', icon: 'check',
  description: 'חיפוש, קריאה ויצירה של issues ב-Jira Cloud.', descriptionEn: 'Search, read and create issues in Jira Cloud.',
  fields: [
    { key: 'url', type: 'text', required: true, label: 'כתובת האתר', labelEn: 'Site address', hint: 'למשל https://yourteam.atlassian.net', hintEn: 'For example https://yourteam.atlassian.net' },
    { key: 'email', type: 'text', required: true, label: 'אימייל החשבון', labelEn: 'Account e-mail' },
    { key: 'token', type: 'secret', label: 'אסימון API', labelEn: 'API token', hint: 'מ-id.atlassian.com › Security › API tokens.', hintEn: 'From id.atlassian.com → Security → API tokens.' },
  ],
  base: (ctx) => { const u = String(ctx.settings.url || '').trim().replace(/\/+$/, ''); return /^https:\/\//i.test(u) ? u : ''; },   // the token travels with every call: https only
  headers: (ctx) => ({ authorization: 'Basic ' + Buffer.from(String(ctx.settings.email || '').trim() + ':' + ctx.secret('token')).toString('base64') }),
  whoami: async (api) => (await api('/rest/api/3/myself')).displayName,
  commands: {
    search: { mode: 'read', sig: 'search(jql, limit?)', help: 'issues by JQL, e.g. "assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC"', run: async (api, a) => ((await api('/rest/api/3/search/jql', { query: { jql: need(a, 'jql'), maxResults: num(a.limit, 25, 100), fields: 'summary,status,issuetype,assignee,priority,updated' } })).issues || []).map(issue) },
    issue: { mode: 'read', sig: 'issue(key)', help: 'one issue with its description and comments', run: async (api, a) => { const i = await api('/rest/api/3/issue/' + key(a), { query: { fields: 'summary,status,issuetype,assignee,priority,updated,description,comment' } }); return { ...issue(i), description: clip(text(i.fields?.description).trim(), 4000), comments: (i.fields?.comment?.comments || []).slice(-20).map((c) => ({ by: c.author?.displayName, at: c.created, body: clip(text(c.body).trim(), 1000) })) }; } },
    projects: { mode: 'read', sig: 'projects()', help: 'the projects (their keys are needed to create an issue)', run: async (api) => ((await api('/rest/api/3/project/search', { query: { maxResults: 50 } })).values || []).map((p) => ({ key: p.key, name: p.name })) },
    create: { mode: 'write', sig: 'create(project, summary, description?, type?)', help: 'a new issue (project: its key; type: Task by default)', verb: 'create an issue', item: (a) => `${a.project}: ${clip(a.summary, 200)}`, run: async (api, a) => { const r = await api('/rest/api/3/issue', { method: 'POST', json: { fields: { project: { key: need(a, 'project').toUpperCase() }, summary: need(a, 'summary').slice(0, 250), issuetype: { name: String(a.type || 'Task') }, ...(a.description ? { description: adf(a.description) } : {}) } } }); return { key: r.key }; } },
    comment: { mode: 'write', sig: 'comment(key, text)', help: 'comment on an issue', verb: 'comment on an issue', item: (a) => `${a.key}: ${clip(a.text, 200)}`, run: async (api, a) => { await api(`/rest/api/3/issue/${key(a)}/comment`, { method: 'POST', json: { body: adf(need(a, 'text')) } }); return { ok: true }; } },
  },
});
