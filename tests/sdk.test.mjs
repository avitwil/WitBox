// The add-on SDK (sdk/): the checker, the starters, and that a third-party add-on in the data folder loads through
// 'witbox-sdk' while a malformed one is refused.  Run: node tests/sdk.test.mjs
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawnSync } from 'node:child_process'; import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-sdk-'));
process.env.WITBOX_DATA = path.join(TMP, 'data');
const { check } = await import('../sdk/check.mjs'); const sdk = await import('../sdk/index.mjs');
let pass = 0, fail = 0; const failed = [];
async function test(name, fn) { try { await fn(); pass++; console.log('  ✓ ' + name); } catch (e) { fail++; failed.push(name); console.log('  ✗ ' + name + '\n      ' + String(e.message || e)); } }
const ok = (v, what) => { if (!v) throw new Error(what); };
const errs = (def) => check(def).filter((p) => p.level === 'error').map((p) => p.text).join(' | ');
const cli = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'sdk/cli.mjs'), ...a], { encoding: 'utf8', cwd: TMP });
const good = { id: 'ok-one', name: 'א', nameEn: 'A', description: 'ב', descriptionEn: 'B', fields: [{ key: 'apiKey', type: 'secret', label: 'מפתח' }], tools: () => [] };

await test('the SDK exports what the guide names', () => { for (const k of ['connector', 'need', 'num', 'clip', 'defineAddon', 'check', 'SDK_VERSION']) ok(sdk[k] !== undefined, k); ok(sdk.defineAddon(good) === good, 'defineAddon gives the description back'); });
await test('a well-formed add-on has no problems; each kind of mistake is named', () => {
  ok(check(good).length === 0, JSON.stringify(check(good)));
  ok(/default export/.test(errs(null)) && /id:/.test(errs({ ...good, id: 'Bad_ID' })) && /name:/.test(errs({ ...good, name: '' })), 'id and name');
  ok(/type is one of/.test(errs({ ...good, fields: [{ key: 'a', type: 'password', label: 'x' }] })) && /used twice/.test(errs({ ...good, fields: [good.fields[0], good.fields[0]] })) && /label is needed/.test(errs({ ...good, fields: [{ key: 'a', type: 'text' }] })), 'fields');
  ok(/tools: a function/.test(errs({ ...good, tools: [] })), 'tools');
  ok(check({ ...good, fields: [{ key: 'token', type: 'text', label: 'x' }] }).some((p) => p.level === 'warning' && /sounds like a secret/.test(p.text)), 'a secret kept as plain text is warned about');
});
await test('a connector: a command without a mode, or a write that calls itself a read, is caught', () => {
  const mk = (commands) => sdk.connector({ id: 'c-one', name: 'C', nameEn: 'C', description: 'd', descriptionEn: 'd', base: () => 'https://x.example', whoami: async () => 'x', commands });
  ok(check(mk({ list: { mode: 'read', sig: 'list()', help: 'h', run: async () => [] } })).length === 0, 'a good one');
  ok(/mode is "read" or "write"/.test(errs(mk({ list: { sig: 'list()', help: 'h', run: async () => [] } }))), 'no mode');
  ok(/help/.test(errs(mk({ list: { mode: 'read', run: async () => [] } }))), 'no help');
  ok(check(mk({ send_mail: { mode: 'read', sig: 's()', help: 'h', run: async () => [] }, list: { mode: 'read', sig: 'l()', help: 'h', run: async () => [] } })).some((p) => /says it changes something/.test(p.text)), 'a write named as a read');
  ok(!check(mk({ updates: { mode: 'read', sig: 'u()', help: 'h', run: async () => [] } })).some((p) => /says it changes/.test(p.text)), '"updates" is a noun');
});
await test('every add-on that ships with WitBox passes the check', async () => {
  for (const d of fs.readdirSync(path.join(ROOT, 'addons'))) { const f = path.join(ROOT, 'addons', d, 'addon.mjs'); if (!fs.existsSync(f)) continue; const def = (await import(pathToFileURL(f).href)).default; ok(!errs(def), d + ': ' + errs(def)); }
});
await test('the starters are well-formed, and the command line says so', () => {
  const dir = path.join(TMP, 'mine'); fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true }); fs.symlinkSync(path.join(ROOT, 'sdk'), path.join(dir, 'node_modules', 'witbox-sdk'), 'dir');
  for (const [id, flag] of [['my-service', '--connector'], ['my-addon', '']]) {
    let r = cli('new', id, ...(flag ? [flag] : []), '--dir', dir); ok(r.status === 0, r.stderr); r = cli('check', path.join(dir, id, 'addon.mjs')); ok(r.status === 0 && /well-formed/.test(r.stdout), r.stdout + r.stderr);
  }
  ok(cli('new', 'my-service', '--dir', dir).status === 1, 'an existing add-on is not overwritten'); ok(cli('new', 'Bad Id', '--dir', dir).status === 1, 'a bad id is refused');
  const w = cli('run', path.join(dir, 'my-service', 'addon.mjs'), 'add', '{"name":"x"}'); ok(w.status === 1 && /--write/.test(w.stderr), 'a write needs --write: ' + w.stderr);
  const m = cli('run', path.join(dir, 'my-service', 'addon.mjs'), 'items'); ok(m.status === 1 && /WB_TOKEN/.test(m.stderr), 'a missing token is named: ' + m.stderr);
});
await test("the server loads an owner's add-on through 'witbox-sdk', and refuses a malformed one", async () => {
  const base = path.join(process.env.WITBOX_DATA, 'addons');
  fs.mkdirSync(path.join(base, 'third-party'), { recursive: true }); fs.mkdirSync(path.join(base, 'broken'), { recursive: true });
  fs.writeFileSync(path.join(base, 'third-party', 'addon.mjs'), `import { connector } from 'witbox-sdk';\nexport default connector({ id: 'third-party', name: 'T', nameEn: 'T', description: 'd', descriptionEn: 'd', base: () => 'https://t.example', whoami: async () => 't', commands: { list: { mode: 'read', sig: 'list()', help: 'h', run: async () => [] } } });\n`);
  fs.writeFileSync(path.join(base, 'broken', 'addon.mjs'), `export default { id: 'broken', name: 'B', description: 'd', tools: 'not a function' };\n`);
  const addons = await import('../server/addons.mjs'); await addons.loadAddons();
  const ids = (await addons.publicList()).map((a) => a.id);
  ok(ids.includes('third-party'), 'loaded: ' + ids.join(', ')); ok(!ids.includes('broken'), 'the malformed one was loaded'); ok(ids.includes('github'), 'the shipped ones are there too');
  ok(addons.connectorOf('third-party')?.key === 'own_wb_third-party', 'it is a connector'); ok((await addons.publicList()).find((a) => a.id === 'third-party').enabled === false, 'and off until switched on');
});
console.log(`\n${fail ? 'FAILED' : 'ALL PASS'} — ${pass}/${pass + fail}` + (fail ? '\n  ' + failed.join('\n  ') : ''));
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
process.exit(fail ? 1 : 0);
