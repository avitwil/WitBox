// WitBox connector: GitHub (a personal access token of the user's account).
import { connector, need, num, clip } from '../../server/wbconnector.mjs';

const issue = (i) => ({ number: i.number, title: i.title, state: i.state, by: i.user?.login, labels: (i.labels || []).map((l) => l.name), comments: i.comments, updated: i.updated_at, url: i.html_url, ...(i.pull_request ? { pull_request: true } : {}) });
const repo = (a) => { const r = need(a, 'repo'); if (!/^[\w.-]+\/[\w.-]+$/.test(r) || r.split('/').some((p) => p === '.' || p === '..')) throw new Error('"repo" is written owner/name'); return r; };

export default connector({
  id: 'github', name: 'GitHub', nameEn: 'GitHub', icon: 'code',
  description: 'מאגרים, issues, pull requests והתראות בחשבון ה-GitHub שלכם.', descriptionEn: 'Repositories, issues, pull requests and notifications of your GitHub account.',
  tokenHelp: 'אסימון אישי (Personal access token) מ-GitHub › Settings › Developer settings. תנו לו רק את ההרשאות שאתם רוצים שהבוטים יקבלו.', tokenHelpEn: 'A personal access token from GitHub → Settings → Developer settings. Give it only the permissions you want the bots to have.',
  base: () => 'https://api.github.com',
  headers: (ctx) => ({ authorization: 'Bearer ' + ctx.secret('token'), accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }),
  whoami: async (api) => (await api('/user')).login,
  commands: {
    me: { mode: 'read', sig: 'me()', help: 'the account', run: async (api) => { const u = await api('/user'); return { login: u.login, name: u.name, public_repos: u.public_repos, private_repos: u.total_private_repos }; } },
    repos: { mode: 'read', sig: 'repos(limit?)', help: 'my repositories, newest work first', run: async (api, a) => (await api('/user/repos', { query: { sort: 'pushed', per_page: num(a.limit, 30, 100) } })).map((r) => ({ repo: r.full_name, private: r.private, description: clip(r.description, 120), pushed: r.pushed_at, open_issues: r.open_issues_count })) },
    issues: { mode: 'read', sig: 'issues(repo, state?, limit?)', help: 'issues and pull requests of a repository (state: open|closed|all)', run: async (api, a) => (await api(`/repos/${repo(a)}/issues`, { query: { state: ['open', 'closed', 'all'].includes(a.state) ? a.state : 'open', per_page: num(a.limit, 30, 100) } })).map(issue) },
    issue: { mode: 'read', sig: 'issue(repo, number)', help: 'one issue or pull request with its comments', run: async (api, a) => { const r = repo(a), n = num(need(a, 'number'), 1, 1e9), i = await api(`/repos/${r}/issues/${n}`), c = await api(`/repos/${r}/issues/${n}/comments`, { query: { per_page: 30 } }); return { ...issue(i), body: clip(i.body, 4000), comments: c.map((x) => ({ by: x.user?.login, at: x.created_at, body: clip(x.body, 1200) })) }; } },
    pulls: { mode: 'read', sig: 'pulls(repo, state?)', help: 'pull requests of a repository', run: async (api, a) => (await api(`/repos/${repo(a)}/pulls`, { query: { state: ['open', 'closed', 'all'].includes(a.state) ? a.state : 'open', per_page: 30 } })).map((p) => ({ number: p.number, title: p.title, by: p.user?.login, draft: p.draft, from: p.head?.ref, into: p.base?.ref, updated: p.updated_at, url: p.html_url })) },
    search: { mode: 'read', sig: 'search(q, limit?)', help: 'search issues and pull requests (GitHub search syntax)', run: async (api, a) => (await api('/search/issues', { query: { q: need(a, 'q'), per_page: num(a.limit, 20, 50) } })).items.map((i) => ({ repo: (i.repository_url || '').split('/').slice(-2).join('/'), ...issue(i) })) },
    notifications: { mode: 'read', sig: 'notifications()', help: 'unread notifications', run: async (api) => (await api('/notifications', { query: { per_page: 30 } })).map((n) => ({ repo: n.repository?.full_name, type: n.subject?.type, title: n.subject?.title, reason: n.reason, updated: n.updated_at })) },
    file: { mode: 'read', sig: 'file(repo, path, ref?)', help: 'a file of a repository (text, up to 12,000 characters)', run: async (api, a) => { const f = await api(`/repos/${repo(a)}/contents/${need(a, 'path').split('/').map(encodeURIComponent).join('/')}`, { query: { ref: a.ref } }); if (Array.isArray(f)) return f.map((x) => ({ name: x.name, type: x.type, size: x.size })); return { path: f.path, size: f.size, text: clip(Buffer.from(String(f.content || ''), 'base64').toString('utf8'), 12000) }; } },
    create_issue: { mode: 'write', sig: 'create_issue(repo, title, body?)', help: 'open a new issue', verb: 'open an issue', item: (a) => `${a.repo}: ${a.title}`, run: async (api, a) => { const i = await api(`/repos/${repo(a)}/issues`, { method: 'POST', json: { title: need(a, 'title'), body: a.body ? String(a.body) : undefined } }); return { number: i.number, url: i.html_url }; } },
    comment: { mode: 'write', sig: 'comment(repo, number, body)', help: 'comment on an issue or pull request', verb: 'comment', item: (a) => `${a.repo}#${a.number}: ${clip(a.body, 200)}`, run: async (api, a) => { const c = await api(`/repos/${repo(a)}/issues/${num(need(a, 'number'), 1, 1e9)}/comments`, { method: 'POST', json: { body: need(a, 'body') } }); return { url: c.html_url }; } },
  },
});
