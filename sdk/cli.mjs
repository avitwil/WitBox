#!/usr/bin/env node
// The add-on developer's command line.
//   witbox-addon new <id> [--connector] [--dir <folder>]    a starter add-on: <folder>/<id>/addon.mjs
//   witbox-addon check <path/to/addon.mjs>                   is it well-formed? (the file is loaded, so its top-level code runs;
//                                                            none of its commands, tools or hooks is called)
//   witbox-addon run <path/to/addon.mjs> <command> ['{"json":"args"}'] [--write]
//                                                            one command of a connector against the real service, from your
//                                                            own terminal: its settings and secrets are read from the
//                                                            environment (WB_<KEY>, e.g. WB_TOKEN). A command that changes
//                                                            something runs only with --write.
// Run it with node: `node sdk/cli.mjs …` from a WitBox folder.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, report } from './check.mjs';
import { makeApi } from '../server/wbconnector.mjs';

const [cmd, ...rest] = process.argv.slice(2), flags = new Set(rest.filter((a) => a.startsWith('--'))), args = rest.filter((a) => !a.startsWith('--'));
const fail = (m) => { console.error(m); process.exit(1); };
const load = async (f) => { const p = path.resolve(f || ''); if (!fs.existsSync(p)) fail('no such file: ' + p); return (await import(pathToFileURL(p).href)).default; };

const CONNECTOR = (id, title) => `// WitBox connector: ${title}.
import { connector, need, num, clip } from 'witbox-sdk';

export default connector({
  id: '${id}', name: '${title}', nameEn: '${title}',
  description: 'מה הקונקטור נותן לבוטים, במשפט אחד.', descriptionEn: 'What the connector gives the bots, in one sentence.',
  tokenHelp: 'מאיפה מקבלים את האסימון.', tokenHelpEn: 'Where the token comes from.',
  base: () => 'https://api.example.com/v1',                                   // every call goes to this address only
  headers: (ctx) => ({ authorization: 'Bearer ' + ctx.secret('token') }),      // how the token is shown to the service
  whoami: async (api) => (await api('/me')).name,                               // a read that proves the token works
  commands: {
    // mode 'read': never asks the owner. Return only what a bot needs: few fields, long texts cut with clip().
    items: { mode: 'read', sig: 'items(limit?)', help: 'the items, newest first',
      run: async (api, a) => (await api('/items', { query: { limit: num(a.limit, 20, 100) } })).map((x) => ({ id: x.id, name: clip(x.name, 120) })) },
    // mode 'write': anything that sends, changes or deletes. The owner is asked first, unless they chose otherwise for a bot.
    add: { mode: 'write', sig: 'add(name)', help: 'a new item', verb: 'add an item', item: (a) => String(a.name || ''),
      run: async (api, a) => { const x = await api('/items', { method: 'POST', json: { name: need(a, 'name') } }); return { id: x.id }; } },
  },
});
`;
const ADDON = (id, title) => `// WitBox add-on: ${title}.
import { defineAddon } from 'witbox-sdk';

export default defineAddon({
  id: '${id}', name: '${title}', nameEn: '${title}', version: '1.0.0',
  description: 'מה התוספת עושה, במשפט אחד.', descriptionEn: 'What the add-on does, in one sentence.',
  fields: [
    { key: 'greeting', type: 'text', label: 'ברכה', labelEn: 'Greeting', default: 'Hello' },
    // { key: 'apiKey', type: 'secret', label: 'מפתח API', labelEn: 'API key' },   // kept encrypted; read with ctx.secret('apiKey')
  ],
  status: (ctx) => ({ lines: [{ ok: true, label: 'Greeting', text: String(ctx.settings.greeting) }] }),
  // one tool for every bot. Name it <id>_…; describe it in one or two lines (every word is paid for on every request).
  tools(ctx, turn, kit) {
    const { tool, z, txt, safe } = kit;
    return [tool('${id.replace(/-/g, '_')}_greet', 'Greet somebody by name.', { name: z.string() }, safe(async (a) => txt(\`\${ctx.settings.greeting}, \${a.name}!\`)))];
  },
});
`;

if (cmd === 'new') {
  const id = args[0] || '', dirAt = rest.indexOf('--dir'), base = path.resolve(dirAt >= 0 && rest[dirAt + 1] ? rest[dirAt + 1] : 'addons');
  if (!/^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/.test(id)) fail('the id is small letters, digits and dashes, 2 to 32 characters');
  const dir = path.join(base, id), file = path.join(dir, 'addon.mjs'); if (fs.existsSync(file)) fail('there is already ' + file);
  const title = id.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, (flags.has('--connector') ? CONNECTOR : ADDON)(id, title));
  console.log(`${file}\nEdit it, then: node ${path.relative(process.cwd(), new URL(import.meta.url).pathname)} check ${path.relative(process.cwd(), file)}`);
} else if (cmd === 'check') {
  const def = await load(args[0]), problems = check(def);
  console.log(problems.length ? report(problems) : `${def.id}: well-formed` + (def.connector ? ` · a connector with ${def.connector.commands.length} commands, ${def.connector.commands.filter((c) => c.mode === "write").length} of them changing something` : ''));
  process.exit(problems.some((p) => p.level === 'error') ? 1 : 0);
} else if (cmd === 'run') {
  const def = await load(args[0]); if (!def?.connector) fail('"run" is for a connector');
  const sp = def._spec, name = args[1], c = sp.commands[name]; if (!c) fail('commands: ' + Object.keys(sp.commands).join(', '));
  if (c.mode === 'write' && !flags.has('--write')) fail(`"${name}" changes something on the real service: add --write to run it`);
  const env = (k) => process.env['WB_' + k.toUpperCase()] || '';
  const ctx = { settings: Object.fromEntries(def.fields.filter((f) => f.type !== 'secret').map((f) => [f.key, env(f.key) || f.default || ''])), secret: env, hasSecret: (k) => !!env(k), language: () => 'en' };
  const missing = def.fields.filter((f) => f.type === 'secret' && !f.optional && !env(f.key)).map((f) => 'WB_' + f.key.toUpperCase()); if (missing.length) fail('set in the environment: ' + missing.join(', '));
  let a = {}; try { a = args[2] ? JSON.parse(args[2]) : {}; } catch { fail('the arguments are one JSON object, e.g. \'{"limit":5}\''); }
  try { console.log(JSON.stringify(await c.run(makeApi(sp, ctx), a, ctx), null, 1)); } catch (e) { fail(String(e.message || e)); }
} else {
  console.log('witbox-addon new <id> [--connector] [--dir <folder>]\nwitbox-addon check <addon.mjs>\nwitbox-addon run <addon.mjs> <command> [\'{"json":"args"}\'] [--write]');
  process.exit(cmd ? 1 : 0);
}
