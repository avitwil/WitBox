// WitBox connector: Todoist (the API token of the user's account).
import { connector, need, clip } from '../../server/wbconnector.mjs';

const task = (t) => ({ id: t.id, content: clip(t.content, 300), due: t.due?.string || t.due?.date, priority: t.priority, project_id: t.project_id, labels: t.labels, url: t.url });

export default connector({
  id: 'todoist', name: 'Todoist', nameEn: 'Todoist', icon: 'check',
  description: 'המשימות והפרויקטים שלכם ב-Todoist.', descriptionEn: 'Your tasks and projects in Todoist.',
  tokenHelp: 'אסימון ה-API מ-Todoist › Settings › Integrations › Developer.', tokenHelpEn: 'The API token from Todoist → Settings → Integrations → Developer.',
  base: () => 'https://api.todoist.com/rest/v2',
  headers: (ctx) => ({ authorization: 'Bearer ' + ctx.secret('token') }),
  whoami: async (api) => `${(await api('/projects')).length} projects`,
  commands: {
    tasks: { mode: 'read', sig: 'tasks(filter?, project_id?)', help: 'open tasks (filter: Todoist filter text such as "today | overdue")', run: async (api, a) => (await api('/tasks', { query: { filter: a.filter, project_id: a.project_id } })).slice(0, 100).map(task) },
    projects: { mode: 'read', sig: 'projects()', help: 'the projects', run: async (api) => (await api('/projects')).map((p) => ({ id: p.id, name: p.name })) },
    add: { mode: 'write', sig: 'add(content, due?, project_id?, priority?)', help: 'a new task (due: plain words such as "tomorrow 9am")', verb: 'add a task', item: (a) => clip(a.content, 200) + (a.due ? ' · ' + a.due : ''), run: async (api, a) => task(await api('/tasks', { method: 'POST', json: { content: need(a, 'content'), ...(a.due ? { due_string: String(a.due) } : {}), ...(a.project_id ? { project_id: String(a.project_id) } : {}), ...(a.priority ? { priority: Math.max(1, Math.min(4, Number(a.priority) || 1)) } : {}) } })) },
    done: { mode: 'write', sig: 'done(id)', help: 'mark a task as done', verb: 'complete a task', run: async (api, a) => { await api(`/tasks/${encodeURIComponent(need(a, 'id'))}/close`, { method: 'POST' }); return { done: true }; } },
  },
});
