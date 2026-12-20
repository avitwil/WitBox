// Storage and start-up robustness: a chat log that ends in the middle of a line, the data folder's lock, restoring a
// file from its backup, a routine after the clock went back, an add-on whose start never ends. Each case runs the
// server's own modules in a child process on a throw-away data folder (no server is started, no model is called).
//   node tests/storage.test.mjs [--only name-part]      WB_ROOT=<another copy> runs the same cases against that copy
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const ROOT = path.resolve(process.env.WB_ROOT || path.join(import.meta.dirname, '..')), S = path.join(ROOT, 'server');
const TMP = fs.mkdtempSync(path.join(os.homedir(), '.cache/wbst-')); // short: the folders stay well under the socket path limit
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
let pass = 0, fail = 0; const failed = [];
async function test(name, fn) {
  if (only && !name.includes(only)) return;
  try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.message || e).split('\n').join('\n       ')); }
}
const ok = (v, what) => { if (!v) throw new Error(what); };
const eq = (a, b, what = '') => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${what}\n  got  ${x.slice(0, 600)}\n  want ${y.slice(0, 600)}`); };

// the server's modules in a process of their own: `code` runs with S (the server folder) and P (persist.mjs) in scope;
// its last line of output, as JSON, is the answer
function child(dir, code, env = {}) {
  return new Promise((res) => {
    const c = spawn(process.execPath, ['--import', path.join(ROOT, 'tests/helpers/fake-pc-register.mjs'), '--input-type=module', '-e', `const S = ${JSON.stringify(S)}; const P = await import(S + '/persist.mjs'); ${code}; process.exit(0);`], // the modules' own timers do not keep it running
      { cwd: S, env: { ...process.env, WITBOX_DATA: dir, PC_BACKEND: 'containers', WITBOX_NO_SCHEDULER: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = ''; c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (err += d));
    const t = setTimeout(() => { err += '\n[killed: still running after 60 s]'; c.kill('SIGKILL'); }, 60000); // a start-up that never ends is a failure, not a hang
    c.on('exit', (code) => { clearTimeout(t); let j = null; try { j = JSON.parse(out.trim().split('\n').pop()); } catch {} res({ code, j, out, err }); });
  });
}
let n = 0;
const caseDir = (bots = ['botA']) => {
  const d = path.join(TMP, 'c' + ++n); fs.mkdirSync(path.join(d, 'bots'), { recursive: true });
  fs.writeFileSync(path.join(d, 'config.env'), 'WITBOX_LANG=en\n');
  fs.writeFileSync(path.join(d, 'state.json'), JSON.stringify({ bots: bots.map((id) => ({ id, name: id })), settings: { language: 'en' } }));
  for (const id of bots) fs.mkdirSync(path.join(d, 'bots', id), { recursive: true });
  return d;
};
const chat = (d, id = 'botA') => path.join(d, 'bots', id, 'messages.jsonl');
const msg = (id, role, text, extra = {}) => ({ id, ts: 1700000000000 + n * 1000 + (parseInt(String(id).replace(/\D/g, ''), 10) || 0), role, status: 'done', blocks: [{ type: 'text', text }], ...extra });
const line = (m) => JSON.stringify(m) + '\n';
const LOAD = (bot = 'botA') => `const M = await import(S + '/store.mjs'), C = (await import('node:crypto')).default; const list = M.messages(${JSON.stringify(bot)}); const SUM = (l) => ({ n: l.length, h: C.createHash('sha256').update(JSON.stringify(l)).digest('hex') });`;

// ---- 1. a line cut short
await test('torn line: a chat file that ends in the middle of a line does not swallow the next message', async () => {
  const d = caseDir(); fs.writeFileSync(chat(d), line(msg('m1', 'user', 'hello')) + JSON.stringify(msg('m2', 'assistant', 'hi there'))); // complete record, no line break
  const a = await child(d, `${LOAD()} M.addMessage('botA', { id: 'm3', role: 'user', blocks: [{ type: 'text', text: 'next' }] }); console.log(JSON.stringify(list.map((m) => m.id)));`);
  eq(a.j, ['m1', 'm2', 'm3'], 'first run: ' + a.err.slice(-300));
  const b = await child(d, `${LOAD()} console.log(JSON.stringify(list.map((m) => m.id)));`);
  eq(b.j, ['m1', 'm2', 'm3'], 'after a restart every message is there: ' + b.err.slice(-300));
});
await test('torn line: after a write that failed half-way (a full disk) the next message starts on a line of its own', async () => {
  const d = caseDir(); fs.writeFileSync(chat(d), line(msg('m1', 'user', 'hello')));
  const a = await child(d, `const fs = (await import('node:fs')).default; ${LOAD()}
    const real = fs.appendFileSync; let once = true;
    fs.appendFileSync = function (f, data, ...r) { if (once && String(f).endsWith('messages.jsonl')) { once = false; real.call(fs, f, String(data).slice(0, 25)); throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); } return real.call(fs, f, data, ...r); };
    let threw = false; try { M.addMessage('botA', { id: 'lost', role: 'user', blocks: [{ type: 'text', text: 'this one is cut' }] }); } catch { threw = true; }
    M.addMessage('botA', { id: 'm3', role: 'user', blocks: [{ type: 'text', text: 'after the disk was freed' }] });
    console.log(JSON.stringify({ threw }));`);
  eq(a.j, { threw: true }, 'the failed write is reported to the caller: ' + a.err.slice(-300));
  const b = await child(d, `${LOAD()} console.log(JSON.stringify(list.map((m) => m.role === 'notice' ? 'notice' : m.id)));`);
  eq(b.j, ['m1', 'notice', 'm3'], 'the cut line costs only itself (a marker says so), the next message is kept: ' + b.err.slice(-300));
});
await test('torn line: a server that never loaded the chat still starts its first line afresh', async () => {
  const d = caseDir(); fs.writeFileSync(chat(d), line(msg('m1', 'user', 'a')) + JSON.stringify(msg('m2', 'assistant', 'b')));
  await child(d, `const M = await import(S + '/store.mjs'); M.updateMessage('botA', { id: 'm4', ts: 5, role: 'assistant', status: 'done', blocks: [] }, { persist: true }); console.log('{}');`);
  const b = await child(d, `${LOAD()} console.log(JSON.stringify(list.map((m) => m.id)));`);
  eq(b.j, ['m1', 'm2', 'm4'], b.err.slice(-300));
});

// ---- 5. the lock
const startOf = (pid) => { const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return s.slice(s.lastIndexOf(')') + 2).split(' ')[19]; };
const BOOT = (() => { try { return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch { return ''; } })();
const TAKE = `await import(S + '/lock.mjs'); console.log(JSON.stringify({ lock: (await import('node:fs')).default.readFileSync(process.env.WITBOX_DATA + '/server.lock', 'utf8'), pid: process.pid }));`;
await test('lock: a pid reused by another node program (other start time, or other boot) does not block start-up', async () => {
  if (!BOOT) return console.log('       (no /proc here: skipped)');
  const d = caseDir(); fs.writeFileSync(path.join(d, 'server.lock'), `${process.pid}\n${BOOT}\n${Number(startOf(process.pid)) + 12345}\n`);
  const a = await child(d, TAKE, { WITBOX_LOCK_WAIT: '2' });
  ok(a.code === 0 && /taking over the data folder/.test(a.err), 'other start time: taken over at once: ' + a.code + a.err.slice(-300));
  const [lp, lb, ls] = a.j.lock.split('\n'); ok(lp === String(a.j.pid) && lb === BOOT && /^\d+$/.test(ls), 'the lock written says pid, boot, start: ' + JSON.stringify(a.j.lock));
  ok(parseInt(a.j.lock, 10) === a.j.pid, 'its first line is the pid (what an older release reads)');
  const d2 = caseDir(); fs.writeFileSync(path.join(d2, 'server.lock'), `${process.pid}\nanother-boot\n${startOf(process.pid)}\n`);
  const b = await child(d2, TAKE, { WITBOX_LOCK_WAIT: '2' });
  ok(b.code === 0 && /taking over/.test(b.err), 'other boot: taken over: ' + b.code + b.err.slice(-300));
});
await test('lock: the live server that wrote it still holds the folder (new format and an older release\'s pid-only lock)', async () => {
  const d = caseDir(); fs.writeFileSync(path.join(d, 'server.lock'), `${process.pid}\n${BOOT}\n${BOOT ? startOf(process.pid) : ''}\n`);
  const t0 = Date.now(), a = await child(d, TAKE, { WITBOX_LOCK_WAIT: '1' });
  ok(a.code === 3 && Date.now() - t0 >= 1000 && /another WitBox server/.test(a.err), 'new format, same process: refused: ' + a.code + a.err.slice(-200));
  const d2 = caseDir(); fs.writeFileSync(path.join(d2, 'server.lock'), String(process.pid));
  const b = await child(d2, TAKE, { WITBOX_LOCK_WAIT: '1' });
  ok(b.code === 3, 'old format, a live node process: refused as before: ' + b.code);
  const d3 = caseDir(); fs.writeFileSync(path.join(d3, 'server.lock'), '999999');
  const c = await child(d3, TAKE, { WITBOX_LOCK_WAIT: '1' });
  ok(c.code === 0 && /taking over/.test(c.err), 'old format, a pid that is gone: taken over as before');
});

// ---- 6. restore from the backup
await test('restore: the backup is written back in place of the damaged file, once; the damaged file is kept aside', async () => {
  const d = caseDir(), f = path.join(d, 'state.json'), good = JSON.stringify({ bots: [{ id: 'botA', name: 'From backup' }], settings: { language: 'en' } });
  fs.writeFileSync(f + '.bak', good); fs.writeFileSync(f, '{"bots": [ damaged'); fs.chmodSync(f, 0o600);
  const q = `const M = await import(S + '/store.mjs'); console.log(JSON.stringify({ name: M.state.bots[0]?.name, issues: P.listIssues().map((i) => i.kind).filter((k) => k === 'restored') }));`;
  const a = await child(d, q);
  eq(a.j, { name: 'From backup', issues: ['restored'] }, a.err.slice(-300));
  eq(fs.readFileSync(f, 'utf8'), good, 'state.json holds the backup again');
  eq(fs.statSync(f).mode & 0o777, 0o600, 'with its mode');
  ok(fs.readdirSync(d).some((x) => x.startsWith('state.json.corrupt-') && fs.readFileSync(path.join(d, x), 'utf8').includes('damaged')), 'the damaged file is kept aside');
  const b = await child(d, q);
  eq(b.j, { name: 'From backup', issues: [] }, 'the next start loads the file itself, and says nothing: ' + b.err.slice(-300));
});
await test('backup: a save inside the 10-minute window still reaches .bak, a little later', async () => {
  const d = caseDir(), f = path.join(d, 'x.json');
  const a = await child(d, `P.saveFile(${JSON.stringify(f)}, '{"v":1}'); P.saveFile(${JSON.stringify(f)}, '{"v":2}'); P.saveFile(${JSON.stringify(f)}, '{"v":3}');
    const fs = (await import('node:fs')).default, now = fs.readFileSync(${JSON.stringify(f + '.bak')}, 'utf8');
    await new Promise((r) => setTimeout(r, 2500)); console.log(JSON.stringify([now, fs.readFileSync(${JSON.stringify(f + '.bak')}, 'utf8')]));`, { WITBOX_BAK_MIN: String(1.5 / 60) });
  eq(a.j, ['{"v":1}', '{"v":3}'], a.err.slice(-300));
});

// ---- 7. routines after the clock went back
await test('routine: a last run in the future (the clock went back) does not stop an interval routine for good', async () => {
  const d = caseDir();
  const a = await child(d, `const R = await import(S + '/routines.mjs'); const now = Date.now(), H = 3600e3;
    const r = { trigger: { type: 'interval', minutes: 60 }, lastRun: now + 5 * H }, r2 = { trigger: { type: 'interval', minutes: 60 }, lastRun: now + 2 * 60000 };
    const out = [R.due(r, now), r.lastRun === now, R.due(r, now + 30 * 60000), R.due(r, now + H), R.due(r2, now), r2.lastRun === now + 2 * 60000, R.due(r2, now + 62 * 60000)];
    console.log(JSON.stringify(out));`);
  // ahead by hours: taken as "ran now", due one interval later; ahead by two minutes (drift): left as it is
  eq(a.j, [false, true, false, true, false, true, true], a.err.slice(-300));
});

// ---- 8. an add-on that never finishes starting
await test('add-on: an init() that never finishes is skipped after the limit, with a line in the log; the others load', async () => {
  const d = caseDir(), A = path.join(d, 'addons');
  const def = (id, init) => `export default { id: '${id}', name: '${id}', nameEn: '${id}', description: 'test', descriptionEn: 'test', version: '1.0.0', ${init} };\n`;
  fs.mkdirSync(path.join(A, 'stuck'), { recursive: true }); fs.writeFileSync(path.join(A, 'stuck', 'addon.mjs'), def('stuck', 'init: () => new Promise(() => {})'));
  fs.mkdirSync(path.join(A, 'fine'), { recursive: true }); fs.writeFileSync(path.join(A, 'fine', 'addon.mjs'), def('fine', 'init: async () => {}'));
  const t0 = Date.now(), a = await child(d, `const ST = await import(S + '/store.mjs'); ST.state.addons = { stuck: { enabled: true, settings: {}, secrets: {} }, fine: { enabled: true, settings: {}, secrets: {} } }; const AD = await import(S + '/addons.mjs'); await AD.loadAddons(); console.log(JSON.stringify((await AD.publicList()).map((x) => x.id).filter((x) => x === 'stuck' || x === 'fine')));`, { WITBOX_ADDON_INIT_S: '1' });
  eq(a.j, ['fine'], 'only the add-on that started: ' + a.out.slice(-200) + a.err.slice(-400));
  ok(/add-on failed to load: .*stuck.*init\(\) did not finish within 1 s/.test(a.err), 'the log says which and why: ' + a.err.slice(-300));
  ok(Date.now() - t0 < 20000, 'start-up went on');
});



console.log(fail ? `\nFAILED — ${pass}/${pass + fail}\n  ` + failed.join('\n  ') : `\nALL PASS — ${pass}/${pass}`);
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);