// WitBox connector: Linear (a personal API key of the user's account).
import { connector, need, num, clip } from '../../server/wbconnector.mjs';

const gql = async (api, query, variables) => { const r = await api('/graphql', { method: 'POST', json: { query, variables } }); if (r?.errors?.length) throw new Error('Linear: ' + clip(r.errors[0].message, 200)); return r.data; };
const ISSUE = 'id identifier title state { name } assignee { name } priority updatedAt url';
const issue = (i) => ({ id: i.identifier, title: clip(i.title, 200), state: i.state?.name, assignee: i.assignee?.name, priority: i.priority, updated: i.updatedAt, url: i.url });

export default connector({
  id: 'linear', name: 'Linear', nameEn: 'Linear', icon: 'check',
  description: 'ה-issues והצוותים שלכם ב-Linear.', descriptionEn: 'Your issues and teams in Linear.',
  tokenHelp: 'מפתח API אישי מ-Linear › Settings › API.', tokenHelpEn: 'A personal API key from Linear → Settings → API.',
  base: () => 'https://api.linear.app',
  headers: (ctx) => ({ authorization: ctx.secret('token') }),
  whoami: async (api) => (await gql(api, '{ viewer { name } }')).viewer.name,
  commands: {
    my_issues: { mode: 'read', sig: 'my_issues(limit?)', help: 'the open issues assigned to me', run: async (api, a) => (await gql(api, `query($n:Int){ viewer { assignedIssues(first:$n, filter:{ state:{ type:{ nin:["completed","canceled"] } } }) { nodes { ${ISSUE} } } } }`, { n: num(a.limit, 30, 100) })).viewer.assignedIssues.nodes.map(issue) },
    search: { mode: 'read', sig: 'search(q, limit?)', help: 'issues whose title contains the text', run: async (api, a) => (await gql(api, `query($q:String!,$n:Int){ issues(first:$n, filter:{ title:{ containsIgnoreCase:$q } }) { nodes { ${ISSUE} } } }`, { q: need(a, 'q'), n: num(a.limit, 20, 50) })).issues.nodes.map(issue) },
    issue: { mode: 'read', sig: 'issue(id)', help: 'one issue (id such as ENG-123) with its description and comments', run: async (api, a) => { const i = (await gql(api, `query($id:String!){ issue(id:$id) { ${ISSUE} description comments(first:30) { nodes { body createdAt user { name } } } } }`, { id: need(a, 'id') })).issue; return { ...issue(i), description: clip(i.description, 4000), comments: i.comments.nodes.map((c) => ({ by: c.user?.name, at: c.createdAt, body: clip(c.body, 1000) })) }; } },
    teams: { mode: 'read', sig: 'teams()', help: 'the teams (their ids are needed to create an issue)', run: async (api) => (await gql(api, '{ teams { nodes { id key name } } }')).teams.nodes },
    create_issue: { mode: 'write', sig: 'create_issue(team, title, description?)', help: 'a new issue (team: the id of a team)', verb: 'create an issue', item: (a) => clip(a.title, 200), run: async (api, a) => { const r = (await gql(api, 'mutation($i:IssueCreateInput!){ issueCreate(input:$i) { success issue { identifier url } } }', { i: { teamId: need(a, 'team'), title: need(a, 'title'), ...(a.description ? { description: String(a.description) } : {}) } })).issueCreate; return { id: r.issue?.identifier, url: r.issue?.url }; } },
    comment: { mode: 'write', sig: 'comment(id, body)', help: 'comment on an issue', verb: 'comment on an issue', item: (a) => `${a.id}: ${clip(a.body, 200)}`, run: async (api, a) => { const i = (await gql(api, 'query($id:String!){ issue(id:$id) { id } }', { id: need(a, 'id') })).issue; await gql(api, 'mutation($i:CommentCreateInput!){ commentCreate(input:$i) { success } }', { i: { issueId: i.id, body: need(a, 'body') } }); return { ok: true }; } },
  },
});
