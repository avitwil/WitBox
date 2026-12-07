// WitBox connectors (server/wbconnector.mjs and addons/<id>/addon.mjs): the rules every connector follows — a bot's
// access level, the approval before a write, the token kept on the server, calls to the service's own address only,
// the answer marked as outside content — and every command of every shipped connector, run against a stand-in
// service (the real services are never called, and no account is needed).  Run: node tests/wbconnector.test.mjs
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from '../server/node_modules/zod/index.js';
import { connector, makeApi, keyOf, permOf } from '../server/wbconnector.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0; const failed = [];
async function test(name, fn) { try { await fn(); pass++; console.log('  ✓ ' + name); } catch (e) { fail++; failed.push(name); console.log('  ✗ ' + name + '\n      ' + String(e.message || e)); } }
const ok = (v, what) => { if (!v) throw new Error(what); };
const eq = (a, b, what = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };

// a stand-in service: remembers what it was asked, answers with what the test set
const seen = []; let answer = () => ({ status: 200, body: {} });
const srv = http.createServer((q, s) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => { const r = { method: q.method, url: q.url, headers: q.headers, body: b }; seen.push(r); const a = answer(r); s.writeHead(a.status || 200, { 'content-type': 'application/json', ...(a.headers || {}) }); s.end(typeof a.body === 'string' ? a.body : JSON.stringify(a.body ?? {})); }); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:' + srv.address().port;

const SECRET = 'tok_SECRET_do_not_leak_123';
const ctxOf = (settings = {}, secrets = { token: SECRET }) => ({ settings, secret: (k) => secrets[k] || '', hasSecret: (k) => !!secrets[k], language: () => 'en' });
// what agent.mjs hands an add-on's tools
function kitOf({ level = 'write', gate = true } = {}) {
  const log = { gates: [], outs: [] };
  return { log, z, tool: (name, description, shape, handler) => ({ name, description, shape, handler }), txt: (t) => ({ text: t }), errOut: (t) => ({ error: t }), safe: (f) => f,
    conn: { perm: () => ({ level, ask: true }), gate: async (key, toolKey, d) => { log.gates.push({ key, toolKey, ...d }); return gate; }, out: (title, text) => { log.outs.push({ title, text }); return { outside: title, text }; } } };
}
const spec = { id: 'demo', name: 'Demo', nameEn: 'Demo', description: 'd', descriptionEn: 'd', base: () => BASE + '/api', headers: (ctx) => ({ authorization: 'Bearer ' + ctx.secret('token') }), whoami: async (api) => (await api('/me')).name,
  commands: { list: { mode: 'read', sig: 'list()', help: 'the things', run: async (api) => api('/things', { query: { n: 2 } }) }, add: { mode: 'write', sig: 'add(name)', help: 'a new thing', run: async (api, a) => api('/things', { method: 'POST', json: { name: a.name } }) },
    away: { mode: 'read', sig: 'away()', help: 'x', run: async (api) => api('//evil.example/x') } } };
const def = connector(spec);
const toolOf = (kit, ctx = ctxOf()) => def.tools(ctx, {}, kit)[0];

console.log('the rules of every connector');
await test('one tool for the whole connector, its commands in the description; none without a token or for a bot with no access', async () => {
  const t = toolOf(kitOf()); eq(t.name, 'wb_demo'); ok(/list\(\): the things/.test(t.description) && /add\(name\) ✎/.test(t.description), t.description);
  eq(def.tools(ctxOf({}, {}), {}, kitOf()).length, 0, 'no token:'); eq(def.tools(ctxOf(), {}, kitOf({ level: 'none' })).length, 0, 'no access:');
  eq(def.connector.key, keyOf('demo')); eq(keyOf('demo'), 'own_wb_demo');
});
await test('a read goes out with the token in its header, and comes back marked as outside content', async () => {
  seen.length = 0; answer = () => ({ body: [{ id: 1 }] }); const kit = kitOf({ level: 'read' });
  const r = await toolOf(kit).handler({ command: 'list' });
  eq(seen[0].url, '/api/things?n=2'); eq(seen[0].headers.authorization, 'Bearer ' + SECRET); eq(r.outside, 'Demo'); ok(/"id": 1/.test(r.text), r.text); eq(kit.log.gates.length, 0, 'a read asks nobody:');
});
await test('a write: refused for a read-only bot, asked about otherwise, and not sent when the owner says no', async () => {
  seen.length = 0; let kit = kitOf({ level: 'read' });
  ok(/read-only access/.test((await toolOf(kit).handler({ command: 'add', args: { name: 'x' } })).error), 'read-only'); eq(seen.length, 0, 'nothing was sent:');
  kit = kitOf({ gate: false }); ok(/did not approve/.test((await toolOf(kit).handler({ command: 'add', args: { name: 'x' } })).error), 'denied'); eq(seen.length, 0, 'nothing was sent:');
  eq(kit.log.gates[0].key, 'own_wb_demo'); eq(kit.log.gates[0].toolKey, 'own:wb_demo:add'); ok(/^Demo · /.test(kit.log.gates[0].label) && /name: x/.test(kit.log.gates[0].item), JSON.stringify(kit.log.gates[0]));
  kit = kitOf(); answer = () => ({ body: { id: 9 } }); await toolOf(kit).handler({ command: 'add', args: { name: 'x' } }); eq(seen.length, 1); eq(seen[0].method, 'POST'); eq(JSON.parse(seen[0].body), { name: 'x' });
});
await test('a command that does not exist, and names from the object\'s own machinery, are refused', async () => {
  for (const c of ['nope', 'constructor', '__proto__', 'toString', '']) ok(/has no command/.test((await toolOf(kitOf()).handler({ command: c })).error), c);
});
await test('a connector calls its own service only, and follows no redirect', async () => {
  seen.length = 0; answer = () => ({ body: {} }); await toolOf(kitOf()).handler({ command: 'away' }); eq(seen.length, 1, 'a path that looks like another host:'); ok(seen[0].url.startsWith('/api//evil.example/'), 'it stayed a path on the service itself: ' + seen[0].url);
  await makeApi({ ...spec, base: () => 'https://service.example' }, ctxOf())('@evil.example/x').then(() => { throw new Error('went out'); }, (e) => ok(!/went out/.test(e.message) && /could not be reached|its own service only/.test(e.message), e.message));
  answer = () => ({ status: 302, headers: { location: 'http://evil.example/' }, body: {} }); ok(/could not be reached/.test((await toolOf(kitOf()).handler({ command: 'list' })).error), 'redirect');
});
await test('the token is in no error a bot sees', async () => {
  for (const a of [() => ({ status: 401, body: { message: 'Bad credentials' } }), () => ({ status: 500, body: 'oops ' + SECRET.slice(0, 0) }), () => ({ status: 404, body: { error: 'x' } })]) {
    answer = a; const r = await toolOf(kitOf()).handler({ command: 'list' }); ok(r.error && !r.error.includes(SECRET), r.error);
  }
  const dead = connector({ ...spec, id: 'dead', base: () => 'http://127.0.0.1:1/' + SECRET });
  const r = await dead.tools(ctxOf(), {}, kitOf())[0].handler({ command: 'list' }); ok(r.error && !r.error.includes(SECRET), r.error);
  ok(/may be wrong, expired/.test((answer = () => ({ status: 401, body: {} }), (await toolOf(kitOf()).handler({ command: 'list' })).error)), 'a 401 says what to do');
});
await test('the card: "not connected yet" without a token, the account when the token works, the reason when it does not', async () => {
  eq((await def.status(ctxOf({}, {}))).lines[0].ok, false);
  answer = () => ({ body: { name: 'avi' } }); const fresh = connector({ ...spec, id: 'demo2' }); const s = await fresh.status(ctxOf()); ok(s.lines[0].ok && /avi/.test(s.lines[0].text), JSON.stringify(s));
  answer = () => ({ status: 401, body: { message: 'Bad credentials' } }); const bad = connector({ ...spec, id: 'demo3' }); const b = await bad.status(ctxOf()); ok(!b.lines[0].ok && !b.lines[0].text.includes(SECRET), JSON.stringify(b));
});
await test('a bot\'s own setting for a connector wins over its default', () => {
  eq(permOf({ connDefault: { level: 'read' } }, 'demo'), { level: 'read', ask: true }); eq(permOf({ connPerms: { own_wb_demo: { level: 'none' } }, connDefault: { level: 'write' } }, 'demo'), { level: 'none', ask: true });
  eq(permOf({ connPerms: { own_wb_demo: { level: 'write', ask: false } } }, 'demo'), { level: 'write', ask: false }); eq(permOf({}, 'demo'), { level: 'write', ask: true });
  eq(def.prompt(ctxOf(), { connPerms: { own_wb_demo: { level: 'none' } } }), ''); ok(/mcp__bot__wb_demo/.test(def.prompt(ctxOf(), {})), 'the prompt names the tool');
});

console.log('the connectors that ship with WitBox');
// arguments that satisfy every command, and answers loose enough for every connector to read
const ARGS = { repo: 'me/proj', number: 7, q: 'bug', path: 'README.md', title: 'T', body: 'B', id: 'ABC-1', query: 'x', parent: 'p1', page: 'p1', text: 'hello', channel: 'C1', content: 'do it', board: 'b1', list: 'l1', card: 'c1', name: 'N', team: 't1', domain: 'light', service: 'turn_on', entity: 'light.kitchen', jql: 'project = ABC', key: 'ABC-1', project: 'ABC', summary: 'S', chat_id: '5' };
const LOOSE = new Proxy({}, { get: () => undefined });
const reply = (r) => {
  const u = r.url;
  if (/graphql/.test(u)) return { body: { data: { viewer: { name: 'me', assignedIssues: { nodes: [] } }, issues: { nodes: [] }, issue: { id: 'i1', identifier: 'ABC-1', title: 't', comments: { nodes: [] } }, teams: { nodes: [] }, issueCreate: { success: true, issue: { identifier: 'ABC-2', url: 'u' } }, commentCreate: { success: true } } } };
  if (/\/bot[^/]*\/(getMe|sendMessage)/.test(u)) return { body: { ok: true, result: { username: 'wb_bot', first_name: 'WB', message_id: 3 } } };
  if (/getUpdates/.test(u)) return { body: { ok: true, result: [{ message: { chat: { id: 5, first_name: 'A' }, from: { first_name: 'A' }, date: 1, text: 'hi' } }] } };
  if (/slack|auth\.test|conversations|users\.list|chat\.postMessage/.test(u)) return { body: { ok: true, user: 'u', team: 't', channels: [], messages: [], members: [], ts: '1.2' } };
  if (/\/search\/issues/.test(u)) return { body: { items: [] } };
  if (/\/search\/jql/.test(u)) return { body: { issues: [] } };
  if (/\/project\/search/.test(u)) return { body: { values: [] } };
  if (/\/v1\/search|\/query$/.test(u)) return { body: { results: [] } };
  if (/\/blocks\//.test(u)) return { body: { results: [], has_more: false } };
  if (/\/contents\//.test(u)) return { body: { path: 'README.md', size: 2, content: Buffer.from('hi').toString('base64') } };
  if (/\/api\/states$|\/user\/repos|\/issues(\?|$)|\/pulls|\/notifications|\/comments(\?|$)|\/boards(\?|$)|\/lists(\?|$)|\/cards(\?|$)|\/tasks(\?|$)|\/projects(\?|$)|\/api\/services\//.test(u) && r.method !== 'POST' || /\/api\/services\//.test(u)) return { body: [] };
  return { body: { id: 'x1', key: 'ABC-2', number: 7, login: 'me', name: 'me', username: 'me', displayName: 'me', location_name: 'Home', url: 'u', html_url: 'u', shortUrl: 'u', entity_id: 'light.kitchen', state: 'on', attributes: {}, fields: {}, properties: {}, content: 'do it' } };
};
const ids = fs.readdirSync(path.join(ROOT, 'addons')).filter((d) => fs.existsSync(path.join(ROOT, 'addons', d, 'addon.mjs')));
const conns = [];
for (const id of ids) { const d = (await import(pathToFileURL(path.join(ROOT, 'addons', id, 'addon.mjs')).href)).default; if (d.connector) conns.push(d); }
await test('they are all here, each with a card, a status and at least one read command', () => {
  ok(conns.length >= 9, 'found ' + conns.map((c) => c.id).join(', '));
  for (const c of conns) { ok(/^[a-z0-9-]{2,32}$/.test(c.id) && c.name && c.nameEn && c.description && c.descriptionEn, c.id + ': names'); ok(c.fields.some((f) => f.type === 'secret'), c.id + ': a secret'); ok(c.connector.commands.some((x) => x.mode === 'read'), c.id + ': a read'); for (const x of Object.values(c._spec.commands)) ok(['read', 'write'].includes(x.mode) && x.sig && x.help && typeof x.run === 'function', c.id + ': a command is incomplete'); }
});
for (const c of conns) {
  const sp = c._spec, secrets = Object.fromEntries(c.fields.filter((f) => f.type === 'secret').map((f) => [f.key, SECRET])), settings = { url: BASE, email: 'me@example.com', chat: '5' };
  const ctx = ctxOf(settings, secrets), realBase = sp.base(ctxOf({ url: 'https://x.example', email: 'e', chat: '5' }, secrets));
  await test(`${c.id}: its address is https, and every command runs (${Object.keys(sp.commands).length}) with the token shown and nothing thrown`, async () => {
    ok(/^https:\/\//.test(realBase) || c.id === 'homeassistant', 'base: ' + realBase.replace(SECRET, '…'));
    const tail = c.id === 'telegram' ? '/bot' + SECRET : new URL(realBase).pathname.replace(/\/$/, '');   // the stand-in takes the place of the service's host; the path stays the connector's own
    const api = makeApi(sp, ctx, { base: BASE + tail });
    for (const [name, cmd] of Object.entries(sp.commands)) {
      seen.length = 0; answer = reply;
      let out; try { out = await cmd.run(api, ARGS, ctx); } catch (e) { throw new Error(`${name}: ${e.message}`); }
      ok(seen.length >= 1, name + ': no call was made'); ok(out !== undefined, name + ': no answer');
      const h = seen[0].headers, shown = (h.authorization || '') + seen[0].url;
      ok(shown.includes(SECRET) || (h.authorization || '').startsWith('Basic '), `${name}: the call carried no token`);
      if (c.id !== 'telegram') ok(!seen.some((r) => r.url.includes(SECRET)), `${name}: the token is in the address`);
      if (cmd.mode === 'write') ok(seen.some((r) => r.method !== 'GET'), name + ': a write that only reads');
      else ok(seen.every((r) => r.method === 'GET' || /search|query|graphql|getUpdates/.test(r.url)), `${name}: a read that sends ${seen.map((r) => r.method + ' ' + r.url).join(', ')}`);
      ok(!JSON.stringify(out).includes(SECRET), name + ': the token is in the answer');
    }
    seen.length = 0; answer = reply; const who = await sp.whoami(api, ctx); ok(typeof who === 'string' && who.length > 0, 'whoami');
  });
}

srv.close();
console.log(`\n${fail ? 'FAILED' : 'ALL PASS'} — ${pass}/${pass + fail}` + (fail ? '\n  ' + failed.join('\n  ') : ''));
process.exit(fail ? 1 : 0);
