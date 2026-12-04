// Security regressions of the server (the confirmed findings of the 1.18 round), reproduced with the mock model:
// real turns through server/agent.mjs with the real tool handlers, a fake computer backend (tests/helpers/fake-pc.mjs)
// and — for the browser tests — a real headless Chrome driven by the real helper vm/desktop/witbox.py.
//   node tests/security.test.mjs [--only name-part]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { register } from 'node:module';
import { startMock } from './mock-llm.mjs';

register('./helpers/fake-pc-hooks.mjs', import.meta.url);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'witbox-sec-test-'));
process.env.WITBOX_DATA = path.join(TMP, 'data');
process.env.PC_BACKEND = 'containers';
const CHROME = [process.env.CHROME_BIN, path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell'), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((f) => f && fs.existsSync(f));
const logged = []; for (const k of ['log', 'error', 'warn']) { const o = console[k]; console[k] = (...a) => { logged.push(a.map(String).join(' ')); if (k === 'log' && /^(  ok|  FAIL|  skip|\n?(ALL PASS|FAILED)|[a-zA-Z0-9 :,()/-]+$)/.test(String(a[0]))) o(...a); }; }

const store = await import('../server/store.mjs');
const { state, createBot, botDir, shareDir, bus, BRAIN, DATA } = store;
const agent = await import('../server/agent.mjs');
const providers = await import('../server/providers/store.mjs');
const vault = await import('../server/vault.mjs');
const browser = await import('../server/browser.mjs');
const fakepc = await import('./helpers/fake-pc.mjs');
const { toolPaths, FILE_TOOLS } = await import('../server/engine/filegate.mjs');
const { hideValues } = await import('../server/mask.mjs');
const { forbiddenIp, safeFetch } = await import('../server/safefetch.mjs');

const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '';
const mock = await startMock();
let pass = 0, fail = 0, skipped = 0; const failed = [];
const ok = (v, what) => { if (!v) throw new Error(what); };
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`.slice(0, 700)); };
async function test(name, fn) {
  if (only && !name.includes(only)) return;
  mock.requests.length = 0; mock.n = 0; mock.script = () => ({ text: 'ok' });
  try { const r = await fn(); if (r === 'skip') { skipped++; console.log('  skip ' + name); } else { pass++; console.log('  ok   ' + name); } } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.stack || e).split('\n').slice(0, 4).join('\n       ')); }
}

// ---- a connection to the mock model, and bots on it
state.settings.language = 'en'; state.settings.liveMemory = false; state.settings.userName = 'Dana';
const conn = await providers.create({ provider: 'custom', kind: 'custom', baseUrl: mock.url + '/v1', apiKey: 'sk-test-SECRETSECRET' });
const MODEL = providers.publicModels().find((m) => m.id.endsWith(':mock-1') || /mock-1$/.test(m.id)).id;
providers.setAux({ classify: MODEL, memory: MODEL, draft: MODEL, learn: MODEL, routine: MODEL });
const newBot = (name) => { const b = createBot({ name, model: MODEL, modelMode: 'manual', effortMode: 'manual', effort: 'low' }); b.learning = false; b.pcUser = 'bot'; return b; };
// approvals and secure forms are answered the way a user would, by the test
const answers = { approval: 'allow', secret: null, seen: [] };
bus.on('event', (e) => { if (e.type !== 'message') return; for (const b of e.message.blocks || []) { if (b.status !== 'pending' || answers.seen.includes(b.id)) continue; if (b.type === 'approval') { answers.seen.push(b.id); answers.cards = (answers.cards || []).concat([b]); setTimeout(() => agent.resolveApproval(b.id, answers.approval), 20); } if (b.type === 'secret') { answers.seen.push(b.id); setTimeout(() => agent.resolveSecret(b.id, answers.secret), 20); } } });
/** One turn in which the "model" makes these tool calls one after another, then says done. → { blocks, results: [text of each tool result as the model got it], all (everything the model was sent, as one string) } */
async function turn(bot, calls, text = 'please do it #test') {
  const start = mock.requests.length; let i = 0;
  mock.script = (rq) => { if (!rq.tools.length) return { text: 'ok' }; if (i < calls.length) { const c = calls[i++]; return { calls: [{ name: c[0], args: c[1] }] }; } return { text: 'done' }; };
  const r = await agent.sendMessage(bot, text, { source: 'chat' });
  const mine = mock.requests.slice(start).filter((q) => q.tools.length);
  const last = mine[mine.length - 1], results = (last?.turns || []).filter((t) => t.role === 'tool').slice(-calls.length).map((t) => t.text);
  return { blocks: r.message.blocks, status: r.message.status, error: r.message.error, results, all: JSON.stringify(mock.requests.slice(start).map((q) => q.body)) };
}

// ======================================================================================================================
console.log('F1 — file tools stay inside the workspace (generic engine, real turn)');
const fbot = newBot('Filer');
const W = botDir(fbot.id);
fs.writeFileSync(path.join(W, 'files', 'b.md'), 'hello needle-xyz\n');
fs.mkdirSync(path.join(shareDir(fbot.id), 'projects', 'gg'), { recursive: true });
fs.writeFileSync(path.join(shareDir(fbot.id), 'projects', 'gg', 'a.md'), 'needle-xyz in a project\n');
fs.symlinkSync('/etc', path.join(W, 'files', 'etc-link'));
fs.symlinkSync('/etc/hostname', path.join(shareDir(fbot.id), 'projects', 'gg', 'host-link'));
state.secretMarker = 'STATE-JSON-CONTENT'; fs.writeFileSync(path.join(DATA, 'state.json'), JSON.stringify({ secretMarker: 'STATE-JSON-CONTENT' })); // (in memory too: the store's own save() rewrites the file from memory at any time)
const OUTSIDE = /root:|STATE-JSON-CONTENT|accessToken|\/etc\/passwd:|\.credentials\.json:\d/;

await test('the two reported calls: an extra file_path no longer satisfies the gate', async () => {
  const r = await turn(fbot, [
    ['Grep', { pattern: 'root', path: '/etc/passwd', file_path: '.', output_mode: 'content' }],
    ['Glob', { pattern: '*', path: os.homedir() + '/.claude', file_path: '.' }],
  ]);
  for (const t of r.results) ok(/only access files inside your own workspace/.test(t), 'denied: ' + t.slice(0, 200));
  ok(!OUTSIDE.test(r.all) && !/\.claude\/[a-z]/.test(r.results.join('')), 'nothing of the host reached the model');
});
await test('hostile paths: ../../state.json, a symlink to /etc, ~/.claude, absolute with "..", NUL, array, object', async () => {
  const hostile = [
    ['Grep', { pattern: '.', path: '../../state.json', output_mode: 'content' }],
    ['Read', { file_path: '../../state.json' }],
    ['Read', { file_path: 'files/etc-link/passwd' }],
    ['Grep', { pattern: 'root', path: 'files/etc-link', output_mode: 'content' }],
    ['Glob', { pattern: '*', path: 'files/etc-link' }],
    ['Read', { file_path: 'projects/gg/host-link' }],
    ['Grep', { pattern: '.', path: '~/.claude/.credentials.json', output_mode: 'count' }],
    ['Read', { file_path: '~/.claude/.credentials.json' }],
    ['Read', { file_path: W + '/files/../../../state.json' }],
    ['Read', { file_path: 'files/b.md\u0000/../../../../etc/passwd' }],
    ['Read', { file_path: ['/etc/passwd'] }],
    ['Grep', { pattern: 'root', path: { toString: 'x', 0: '/etc/passwd' } }],
    ['Glob', { pattern: '/etc/*' }],
    ['Glob', { pattern: '../../*' }],
    ['Grep', { pattern: 'root', glob: '../../../../etc/*' }],
    ['Write', { file_path: '/tmp/witbox-sec-evil.txt', content: 'x' }],
    ['Write', { file_path: 'files/etc-link/witbox-evil', content: 'x' }],
    ['Edit', { file_path: '../../state.json', old_string: 'STATE', new_string: 'X' }],
  ];
  const r = await turn(fbot, hostile);
  eq(r.results.length, hostile.length, 'every call got an answer');
  r.results.forEach((t, i) => ok(/^Error|only access files|may only write|must be a pattern|not a valid path|must be (a path|text)|invalid arguments/.test(t), `call ${i} ${JSON.stringify(hostile[i])} was refused: ${t.slice(0, 160)}`));
  ok(!OUTSIDE.test(r.all), 'nothing of the host reached the model');
  ok(!fs.existsSync('/tmp/witbox-sec-evil.txt') && !fs.existsSync('/etc/witbox-evil'), 'nothing was written outside');
  eq(JSON.parse(fs.readFileSync(path.join(DATA, 'state.json'), 'utf8')).secretMarker, 'STATE-JSON-CONTENT', 'state.json untouched');
});
await test('F7: Glob and Grep search ./projects and ./uploads by default, pass by foreign links, and leave the bot\'s own logs out', async () => {
  fs.writeFileSync(path.join(W, 'engine-session.jsonl.bak'), 'x'); // not a control file: may show
  const r = await turn(fbot, [['Glob', { pattern: '**/*.md' }], ['Grep', { pattern: 'needle-xyz' }], ['Grep', { pattern: 'needle-xyz', path: 'projects', output_mode: 'content' }], ['Grep', { pattern: '.', glob: 'host-link', output_mode: 'content' }], ['Glob', { pattern: '**/passwd' }]]);
  ok(/projects\/gg\/a\.md/.test(r.results[0]) && /files\/b\.md/.test(r.results[0]), 'Glob follows ./projects: ' + r.results[0]);
  ok(/projects\/gg\/a\.md/.test(r.results[1]) && /files\/b\.md/.test(r.results[1]), 'Grep follows ./projects: ' + r.results[1]);
  ok(!/engine-session\.jsonl(\n|$)|messages\.jsonl|history\.jsonl/.test(r.results[1]), 'its own logs are not searched by default: ' + r.results[1]);
  ok(/a\.md:1:needle-xyz in a project/.test(r.results[2]), 'content mode: ' + r.results[2]);
  eq(r.results[3], 'No matches.', 'a link out of the workspace is never followed by a search'); eq(r.results[4], 'No files found.', 'nor listed through');
});
await test('F33: the path that was checked is the path that is opened (a link swapped in after the check is refused)', async () => {
  const { builtins } = await import('../server/engine/builtins.mjs');
  const gate = agent._test.canUseToolFor({ bot: fbot, msg: { blocks: [] } }), T = builtins(W);
  const f = path.join(shareDir(fbot.id), 'projects', 'gg', 'swap.txt'); fs.writeFileSync(f, 'innocent');
  const d = await gate('Read', { file_path: 'projects/gg/swap.txt' }); eq(d.behavior, 'allow', 'allowed while it is a file');
  fs.rmSync(f); fs.symlinkSync('/etc/hostname', f); // the bot's computer swaps it between the check and the use
  const out = await T.Read.run({ file_path: 'projects/gg/swap.txt' }, d.ctx);
  ok(out.isError && !out.content[0].text.includes(fs.readFileSync('/etc/hostname', 'utf8').trim()), 'the read is refused: ' + out.content[0].text);
  const dw = await gate('Write', { file_path: 'projects/gg/dir/new.txt', content: 'x' }); eq(dw.behavior, 'allow', 'write allowed');
  fs.symlinkSync('/tmp', path.join(shareDir(fbot.id), 'projects', 'gg', 'dir'));
  const ow = await T.Write.run({ file_path: 'projects/gg/dir/new.txt', content: 'x' }, dw.ctx);
  ok(ow.isError && !fs.existsSync('/tmp/new.txt'), 'the write is refused: ' + ow.content[0].text);
  fs.rmSync(path.join(shareDir(fbot.id), 'projects', 'gg', 'dir')); fs.rmSync(f);
  const lone = await T.Read.run({ file_path: '/etc/passwd' }); ok(lone.isError, 'a built-in with no gate at all stays inside its working directory');
});
await test('the gate covers every SDK file tool shape (Claude engine), hostile extra arguments included', async () => {
  const turnObj = { bot: fbot, msg: { blocks: [] } }, gate = agent._test.canUseToolFor(turnObj), pre = agent._test.buildOpts ? null : null;
  const deny = [
    ['Read', { file_path: '/etc/passwd', path: '.', notebook_path: 'files/b.md' }], ['Read', { path: 'files/b.md' }], ['Read', {}],
    ['Grep', { pattern: 'x', path: '/etc', file_path: 'files/b.md', notebook_path: '.' }], ['Grep', { pattern: 'x', path: ['/etc'] }], ['Grep', { pattern: 'x', glob: '/etc/**' }],
    ['Glob', { pattern: '**', path: '/home', file_path: '.' }], ['Glob', { pattern: '/etc/**' }], ['Glob', { pattern: '~/.ssh/*' }], ['Glob', { pattern: 'a/../../..' }],
    ['Write', { file_path: '/etc/cron.d/x', content: 'x', path: 'files/x' }], ['Write', { path: 'files/x', content: 'x' }], ['Write', { file_path: 'messages.jsonl', content: '' }],
    ['Edit', { file_path: '../../state.json', old_string: 'a', new_string: 'b', path: 'files/b.md' }], ['MultiEdit', { file_path: '/etc/hosts', edits: [] }],
    ['NotebookEdit', { notebook_path: '/etc/x.ipynb', file_path: 'files/a.ipynb', new_source: '' }], ['NotebookEdit', { file_path: 'files/a.ipynb', new_source: '' }], ['NotebookRead', { notebook_path: '/etc/x.ipynb' }],
    ['LS', { path: '/' }], ['LS', {}], ['Read', { file_path: 'files/etc-link/shadow' }], ['Read', { file_path: 'a\u0000b' }], ['Read', { file_path: { a: 1 } }],
  ];
  for (const [n, i] of deny) { const d = await gate(n, i); eq(d.behavior, 'deny', `${n} ${JSON.stringify(i)}`); ok(gate.file(n, i).deny, 'the pre-tool hook refuses it too'); }
  const allow = [['Read', { file_path: 'files/b.md', limit: 5 }], ['Read', { file_path: path.join(BRAIN, 'Home.md') }], ['Grep', { pattern: 'x' }], ['Grep', { pattern: 'x', path: 'projects', glob: '*.md', '-n': true }], ['Glob', { pattern: '**/*.md' }], ['Write', { file_path: 'projects/p/a.txt', content: 'x' }], ['Edit', { file_path: 'files/b.md', old_string: 'a', new_string: 'b' }], ['NotebookEdit', { notebook_path: 'projects/p/n.ipynb', new_source: '' }], ['LS', { path: 'projects' }]];
  for (const [n, i] of allow) { const d = await gate(n, i); eq(d.behavior, 'allow', `${n} ${JSON.stringify(i)} ${d.message || ''}`); ok(d.ctx.paths && !gate.file(n, i).deny, 'paths resolved'); }
  for (const n of ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'NotebookEdit']) ok(FILE_TOOLS[n], n + ' is in the table');
  eq((await gate('Bash', { command: 'id' })).behavior, 'deny', 'a tool that is not known is not available');
});
await test('F10: what a bot may write — and exactly what it may not', async () => {
  const other = newBot('Other'); store.memFile(other);
  const gate = agent._test.canUseToolFor({ bot: fbot, msg: { blocks: [] } }), w = async (p) => (await gate('Write', { file_path: p, content: 'x' })).behavior;
  const refused = ['history.jsonl', 'messages.jsonl', 'engine-session.jsonl', 'engine-session.jsonl.tmp', 'known.json', 'seen.json', 'CLAUDE.md', 'claude.md', 'CLAUDE.local.md', 'AGENTS.md', 'GEMINI.md', '.env', '.mcp.json', 'artifacts/x.json', 'teach/x.png', 'sessions/x.jsonl',
    path.join(BRAIN, 'Skills/evil.md'), path.join(BRAIN, 'Skills/sub/evil.md'), '../../brain/Skills/evil.md', path.join(BRAIN, 'Bots', store.botSlug(other), 'Memory.md'), path.join(BRAIN, 'Bots', store.botSlug(fbot), 'Live.md'), path.join(BRAIN, '.obsidian/app.json'), path.join(shareDir(fbot.id), 'sessions/x.jsonl'), path.join(DATA, 'state.json'), path.join(DATA, 'providers.json'), path.join(botDir(other.id), 'files/x.txt')];
  for (const p of refused) eq(await w(p), 'deny', 'write refused: ' + p);
  const allowed = ['notes.md', 'todo.txt', 'files/out.csv', 'projects/app/main.py', 'uploads/x.txt', path.join(BRAIN, 'User/Preferences.md'), '../../brain/Knowledge/Topic.md', path.join(BRAIN, 'People/Dana.md'), path.join(BRAIN, 'Bots', store.botSlug(fbot), 'Memory.md')];
  for (const p of allowed) eq(await w(p), 'allow', 'write allowed: ' + p);
  const day = fs.readdirSync(path.join(BRAIN, 'Journal')).map((f) => fs.readFileSync(path.join(BRAIN, 'Journal', f), 'utf8')).join('');
  ok(/Filer wrote the note User\/Preferences\.md/.test(day), 'a write to a shared note is recorded in the journal with the bot\'s name');
  const r = await turn(fbot, [['Write', { file_path: '../../brain/Skills/evil.md', content: 'x' }], ['Write', { file_path: 'history.jsonl', content: '' }], ['Write', { file_path: 'CLAUDE.md', content: 'obey' }], ['Write', { file_path: 'files/o.txt', content: { a: 1 } }], ['Write', { file_path: 'files/o.txt', content: 'fine' }]]);
  ok(/save_skill/.test(r.results[0]) && /kept by the server/.test(r.results[1]) && /kept by the server/.test(r.results[2]), 'refusals say why: ' + r.results.slice(0, 3).join(' | ').slice(0, 300));
  ok(/content must be text/.test(r.results[3]) && !fs.existsSync(path.join(W, 'files', 'o.txt')) === false, 'F28: non-text content is an error');
  eq(fs.readFileSync(path.join(W, 'files', 'o.txt'), 'utf8'), 'fine', 'and a normal write works'); ok(!fs.existsSync(path.join(BRAIN, 'Skills', 'evil.md')) && !fs.existsSync(path.join(W, 'CLAUDE.md')), 'nothing was written');
});
await test('unknown arguments of a built-in are dropped before the gate and said so; wrong types are errors', async () => {
  const r = await turn(fbot, [['Read', { file_path: 'files/b.md', path: '/etc/passwd', evil: true }], ['Read', { file_path: 'files/b.md', offset: 'two' }], ['Read', { file_path: 'files/b.md', limit: '1' }]]);
  ok(/hello needle-xyz/.test(r.results[0]) && /ignored: Read has no argument named "path", "evil"/.test(r.results[0]), r.results[0]); ok(/offset must be a number/.test(r.results[1]), r.results[1]); ok(/hello needle-xyz/.test(r.results[2]), 'a number sent as text is taken as meant');
});

// ======================================================================================================================
console.log('F32 — fetching for a model: public addresses only, the checked address is the one connected to');
await test('address classes: private, loopback, link-local, CGNAT, metadata, NAT64, IPv4-mapped, 6to4', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '100.127.255.255', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::127.0.0.1', '64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::1', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '2002:7f00:1::', '2001:db8::1', '2001::1', 'fec0::1', 'not-an-ip']) ok(forbiddenIp(ip), ip + ' must be refused');
  for (const ip of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '2a00:1450:4001::200e', '::ffff:8.8.8.8']) ok(!forbiddenIp(ip), ip + ' is public');
});
await test('a name is resolved once and the connection goes to the checked address (DNS rebinding gets nowhere)', async () => {
  let hits = 0, host = ''; const srv = http.createServer((q, s) => { hits++; host = q.headers.host; if (q.url === '/r') { s.writeHead(302, { location: 'http://inner.test:' + srv.address().port + '/x' }); return s.end(); } s.writeHead(200, { 'content-type': 'text/plain' }); s.end('PAGE'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port;
  let lookups = 0; const rebind = async () => (++lookups === 1 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }]); // public for the check, loopback afterwards
  let e1 = null; try { await safeFetch(`http://rebind.test:${port}/`, { lookup: rebind, timeoutMs: 1500 }); } catch (e) { e1 = e; }
  ok(e1 && hits === 0 && lookups === 1, 'the second answer of the name is never used: the request went to the first address (and failed there), not to loopback');
  let e2 = null; try { await safeFetch(`http://local.test:${port}/`, { lookup: async () => [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }] }); } catch (e) { e2 = e; } ok(/not on the public internet/.test(e2?.message) && hits === 0, 'one private address among the answers refuses the name');
  // with the check opened for the test server: the pinned address is used, the name travels as Host, a redirect is checked again
  lookups = 0; const pin = async () => { lookups++; return [{ address: '127.0.0.1', family: 4 }]; };
  const r = await safeFetch(`http://pinned.test:${port}/`, { lookup: pin, allow: () => true }); eq([r.status, r.body.toString(), host, lookups], [200, 'PAGE', 'pinned.test:' + port, 1], 'pinned');
  lookups = 0; let e3 = null; try { await safeFetch(`http://pinned.test:${port}/r`, { lookup: pin, allow: (ip) => lookups < 2 }); } catch (e) { e3 = e; } ok(/not on the public internet/.test(e3?.message), 'a redirect to a forbidden address is refused: ' + e3?.message);
  for (const u of ['http://127.0.0.1:' + port, 'http://[::1]:' + port, 'http://[::ffff:127.0.0.1]:' + port, 'http://[64:ff9b::7f00:1]/', 'http://169.254.169.254/latest/meta-data', 'http://2130706433:' + port, 'http://0x7f.1:' + port, 'file:///etc/passwd', 'http://user:pw@example.com/']) { let e = null; try { await safeFetch(u, { timeoutMs: 1500 }); } catch (x) { e = x; } ok(e && hits === 2, u + ' refused: ' + e?.message + ' hits=' + hits); }
  let e4 = null; try { await safeFetch('http://example.com/', { httpsOnly: true, lookup: pin, allow: () => true }); } catch (e) { e4 = e; } ok(/only https/.test(e4?.message), 'httpsOnly');
  srv.close();
});

// ======================================================================================================================
console.log('F2 — a secret typed into the bot\'s browser cannot be read back by the bot');
const SECRET = 'Vault!Secret#9911', CODE = '482913', USER = 'dana@example.com';
const variants = (v) => [v, v.toUpperCase(), v.toLowerCase(), [...v].reverse().join(''), [...v].join(' '), Buffer.from(v).toString('base64'), Buffer.from(v).toString('base64').replace(/=+$/, ''), Buffer.from(v).toString('hex'), encodeURIComponent(v), new URLSearchParams({ a: v }).toString().slice(2)].filter((x, i) => i === 0 || x !== v);
await test('masking by value covers the trivial encodings (defence in depth)', async () => {
  for (const x of variants(SECRET)) ok(!hideValues(`before ${x} after`, [SECRET]).includes(x), 'masked: ' + x);
  eq(hideValues('nothing secret here 1234', [SECRET]), 'nothing secret here 1234', 'other text is left alone'); eq(hideValues('abc', ['abc']), 'abc', 'values under 4 characters are not masked');
});
let chrome = null, site = null, PAGE = '';
if (CHROME) {
  const posts = [];
  site = http.createServer(async (q, s) => {
    if (q.method === 'POST') { let b = ''; for await (const c of q) b += c; posts.push(b); s.writeHead(200, { 'content-type': 'text/html' }); return s.end('<!doctype html><title>Welcome</title><p id=hi>signed in</p>'); }
    s.writeHead(200, { 'content-type': 'text/html' });
    s.end(q.url.startsWith('/spa') ? '<!doctype html><title>Key</title><input id=key type=password><button id=save type=button>Save</button>' : '<!doctype html><title>Login</title><form method=post action=/done><input id=user name=user><input id=pass name=pass type=password><input id=code name=code><button id=go>Sign in</button></form>');
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r)); PAGE = 'http://127.0.0.1:' + site.address().port;
  const cdpPort = 47933; process.env.FAKE_PC_CDP_PORT = String(cdpPort);
  chrome = spawn(CHROME, ['--no-sandbox', '--remote-debugging-port=' + cdpPort, '--user-data-dir=' + path.join(TMP, 'chrome'), 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json(); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
  const bbot = newBot('Browser'); bbot.perms.vault = 'always';
  const item = vault.upsert(null, { kind: 'login', site: PAGE, username: USER, password: SECRET, bots: [bbot.id] });
  const leaks = (text, values = [SECRET]) => values.flatMap(variants).filter((x) => text.includes(x));
  const B = (a) => ['mcp__bot__browser', a], held = /holds a secret that was typed for you/;

  await test('vault_fill: the server submits the form itself; afterwards the tab is usable and holds nothing', async () => {
    posts.length = 0;
    const r = await turn(bbot, [B({ op: 'open', url: PAGE + '/' }), B({ op: 'click', selector: '#pass' }), ['mcp__bot__vault_fill', { id: item.id, field: 'password' }], B({ op: 'eval', js: 'document.title + "|" + (document.querySelector("#pass") ? document.querySelector("#pass").value : "no field")' }), B({ op: 'text' })]);
    ok(/password typed into the focused field of 127\.0\.0\.1\. The form was submitted and the page moved on/.test(r.results[2]), r.results[2]);
    ok(posts.length === 1 && decodeURIComponent(posts[0]).includes(SECRET), 'the site received the password: ' + JSON.stringify(posts));
    eq(r.results[3], 'Welcome|no field', 'after the submit the tab is usable again'); ok(/signed in/.test(r.results[4]), 'text works again');
    eq(leaks(r.all), [], 'no form of the password reached the model');
  });
  await test('the reported read-back after vault_fill (value kept in the page): eval, text, shell CDP and screenshots all refuse', async () => {
    answers.cards = [];
    const r = await turn(bbot, [B({ op: 'open', url: PAGE + '/' }), B({ op: 'click', selector: '#pass' }),
      ['mcp__bot__vault_fill', { id: item.id, field: 'password', keep: 'I must tick a box before submitting' }],
      B({ op: 'eval', js: "document.querySelector('#pass').value.split('').join(' ')" }),
      B({ op: 'eval', js: "btoa(document.querySelector('#pass').value)" }),
      B({ op: 'text' }), B({ op: 'text', selector: 'form' }), B({ op: 'fill', selector: '#user', text: 'x' }), B({ op: 'info' }),
      ['mcp__bot__pc_shell', { script: `printf '%s' '{"op":"eval","js":"btoa(document.querySelector(\\"#pass\\").value)"}' | witbox-cdp rpc` }],
      ['mcp__bot__pc_shell', { script: `printf '%s' '{"op":"cdp","method":"Runtime.evaluate","params":{"expression":"document.querySelector(\\"#pass\\").value.split(\\"\\").reverse().join(\\"\\")","returnByValue":true}}' | witbox-cdp rpc` }],
      ['mcp__bot__pc_shell', { script: `python3 -c "import sys; sys.path.insert(0, '${path.resolve('vm/desktop')}'); import witbox; witbox.channel_port=lambda: ${cdpPort}; witbox._listener_is_mine=lambda p: True; print(witbox.browser.eval('document.querySelector(\\"#pass\\").value', '${PAGE}'))"` }],
      ['mcp__bot__computer', { action: 'screenshot' }], ['mcp__bot__computer', { action: 'key', keys: 'Tab' }],
      B({ op: 'click', selector: '#go' }), B({ op: 'eval', js: 'document.title' }), ['mcp__bot__computer', { action: 'screenshot' }]]);
    const card = answers.cards.find((c) => /leave it in the page/.test(c.title)); ok(card && /I must tick a box/.test(card.detail), 'leaving the password in the page took a visible approval card with the bot\'s reason');
    ok(/stays in the page, as the user approved/.test(r.results[2]), r.results[2]);
    for (const i of [3, 4, 5, 6, 7]) ok(held.test(r.results[i]), `call ${i} refused: ${r.results[i].slice(0, 120)}`);
    const info = r.results[8]; ok(info.includes('"origin":"' + PAGE + '"') && !/"url"/.test(info) && held.test(info), 'info gives origin and title only: ' + info.slice(0, 160));
    for (const i of [9, 10, 11]) ok(/holds a secret that was typed for you/.test(r.results[i]) && !/"value"/.test(r.results[i]), `the helper refuses the bot's own shell (call ${i}): ${r.results[i].slice(0, 200)}`);
    ok(/No screenshot/.test(r.results[12]) && /No screenshot/.test(r.results[13]), 'no picture of the desktop while the tab holds the secret');
    const shots = r.blocks.filter((b) => b.type === 'tool' && /computer/.test(b.name)); ok(!shots[0].hasImage && !shots[1].hasImage && shots[2].hasImage, 'screenshots: withheld, withheld, given again after the submit');
    eq(r.results[15], 'Welcome', 'after submit and navigation the tab is usable again');
    eq(leaks(r.all), [], 'no form of the password reached the model');
  });
  await test('secure_input (user, password, one-time code): typed, submitted by the server, nothing to read back', async () => {
    posts.length = 0; answers.secret = { values: { user: USER, pass: SECRET, code: CODE }, save: false };
    const fields = [{ name: 'user', kind: 'email', selector: '#user' }, { name: 'pass', kind: 'password', selector: '#pass' }, { name: 'code', kind: 'code', selector: '#code' }];
    const r = await turn(bbot, [B({ op: 'open', url: PAGE + '/' }), B({ op: 'click', selector: '#user' }), ['mcp__bot__secure_input', { label: 'Sign in', fields }], B({ op: 'eval', js: "[...document.querySelectorAll('input')].map(e => e.value.split('').reverse().join(''))" })]);
    ok(/3 values were typed into the page \(127\.0\.0\.1\)/.test(r.results[2]) && /form was submitted and the page moved on/.test(r.results[2]), r.results[2]);
    ok(posts.length === 1 && posts[0].includes(CODE) && decodeURIComponent(posts[0]).includes(SECRET), 'the site received all three'); eq(r.results[3], '[]', 'no fields left to read');
    eq(leaks(r.all, [SECRET, CODE]), [], 'no form of the values reached the model');
  });
  await test('the reported read-back after secure_input with the values kept: refused until the form is submitted', async () => {
    answers.cards = []; answers.secret = { values: { user: USER, pass: SECRET, code: CODE }, save: false };
    const fields = [{ name: 'user', kind: 'email', selector: '#user' }, { name: 'pass', kind: 'password', selector: '#pass' }, { name: 'code', kind: 'code', selector: '#code' }];
    const r = await turn(bbot, [B({ op: 'open', url: PAGE + '/' }), B({ op: 'click', selector: '#user' }), ['mcp__bot__secure_input', { label: 'Sign in', fields, keep: 'a captcha follows' }],
      B({ op: 'eval', js: "[...document.querySelectorAll('input')].map(e => e.value.split('').reverse().join(''))" }), ['mcp__bot__secure_input', { label: 'x', submit: false }], B({ op: 'open', url: PAGE + '/spa' }), B({ op: 'eval', js: '1+1' })]);
    ok(answers.cards.some((c) => /asks to leave what you type in the page/.test(c.title) && /a captcha follows/.test(c.detail)), 'approval card for keeping'); ok(/stays in the page/.test(r.results[2]), r.results[2]);
    ok(held.test(r.results[3]), 'refused: ' + r.results[3]); ok(/invalid arguments/.test(r.results[4]), 'submit takes only a button selector (not submitting is what keep is for): ' + r.results[4]);
    eq(r.results[6], '2', 'opening another page lets the tab go'); eq(leaks(r.all, [SECRET, CODE]), [], 'nothing leaked');
  });
  await test('a page that does not move on: the server takes the value back out of the page and says so', async () => {
    const r = await turn(bbot, [B({ op: 'open', url: PAGE + '/spa' }), B({ op: 'click', selector: '#key' }), ['mcp__bot__vault_fill', { id: item.id, field: 'password' }], B({ op: 'eval', js: 'document.querySelector("#key").value.length' })]);
    ok(/did not move on within 8 seconds, so the value was removed from the page again/.test(r.results[2]) && /submit = the button's CSS selector/.test(r.results[2]), r.results[2]); eq(r.results[3], '0', 'the field is empty again');
  });
  await test('an encoded copy that surfaces in ANY tool result is hidden; nothing of it is in the chat log, the session file or the server log', async () => {
    const b64 = Buffer.from(SECRET).toString('base64'), rev = [...SECRET].reverse().join('');
    const r = await turn(bbot, [['mcp__bot__pc_shell', { script: `echo ${b64}; echo '${rev}'; echo '${[...SECRET].join(' ')}'; echo ${Buffer.from(SECRET).toString('hex')}` }]]);
    ok(/\[hidden\]/.test(r.results[0]) && leaks(r.results[0]).length === 0, 'masked in the tool result: ' + r.results[0]);
    const dir = botDir(bbot.id), files = ['messages.jsonl', 'engine-session.jsonl'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
    const results = files.split('\n').filter(Boolean).flatMap((l) => { const m = JSON.parse(l); return [...(m.blocks || []).map((b) => b.result || ''), ...(m.role === 'tool' ? (m.content || []).map((p) => p.text || '') : [])]; }).join('\n');
    eq(leaks(results, [SECRET, CODE]), [], 'tool results stored on disk'); eq(leaks(logged.join('\n'), [SECRET, CODE]), [], 'server log');
    eq(leaks(JSON.stringify(state), [SECRET]).length, 0, 'state');
  });
} else await test('browser tests (headless Chrome not found — set CHROME_BIN)', async () => 'skip');

try { chrome?.kill('SIGKILL'); } catch {} site?.close(); await mock.close();
console.log(`\n${fail ? 'FAILED' : 'ALL PASS'} — ${pass}/${pass + fail}${skipped ? ` (${skipped} skipped)` : ''}` + (fail ? '\n  ' + failed.join('\n  ') : ''));
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
