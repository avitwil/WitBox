// The box the vendor command-line agents run in (server/engine/cli/sandbox.mjs), checked from the inside: what an
// agent can and cannot reach, that the tool shim still gets to the tool endpoint and a tool call makes the round
// trip, that the sign-in commands of the REAL programs still print their link inside the box (never completed, no
// account is touched), that the whole tree dies with the server, and what the box costs at start-up.
//   node tests/cli-sandbox.test.mjs [codex grok agy]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(here, '..');
const TMP = fs.mkdtempSync(path.join(os.homedir(), '.cache', 'wb-sbx-')), DATA = path.join(TMP, 'data'); // not /tmp: Codex refuses a home under it
process.env.WITBOX_DATA = DATA;
process.env.WITBOX_MOCK_ACP = path.join(here, 'mock-acp-agent.mjs');
const { run } = await import('../server/engine/acp.mjs');
const { adapter } = await import('../server/engine/cli/index.mjs');
const { installed, homeOf, launch } = await import('../server/engine/cli/common.mjs');
const sandbox = await import('../server/engine/cli/sandbox.mjs');
const { def, txt } = await import('../server/engine/tools.mjs');
const { z } = await import('../server/node_modules/zod/index.js');
const want = process.argv.slice(2).length ? process.argv.slice(2) : ['codex', 'grok', 'agy'];
let bad = 0, n = 0; const line = (ok, what, detail = '') => { n++; if (!ok) bad++; console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ' — ' + detail : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const kids = (pid) => { const out = []; for (const d of fs.readdirSync('/proc')) { if (!/^\d+$/.test(d)) continue; try { const s = fs.readFileSync(`/proc/${d}/stat`, 'utf8'), pp = Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[1]); if (pp === pid) out.push(Number(d), ...kids(Number(d))); } catch {} } return out; };
const comm = (pid) => { try { return fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim(); } catch { return ''; } };

// ---- what must stay out of reach: stand-ins inside the test's data folder, and the real places by name only
// (nothing of the owner's is opened here — the checks are "does it exist from the inside")
fs.writeFileSync(path.join(DATA, 'vault.json'), '{"canary":"VAULT"}'); fs.writeFileSync(path.join(DATA, 'providers.json'), '{"canary":"KEYS"}');
fs.mkdirSync(path.join(DATA, 'bots', 'b1', 'files'), { recursive: true }); fs.writeFileSync(path.join(DATA, 'bots', 'b1', 'files', 'note.txt'), 'BOTFILE');
const BOTDIR = path.join(DATA, 'bots', 'b1', 'files'), uid = os.userInfo().uid;
const DENIED = { 'the owner\'s ~/.ssh': path.join(os.homedir(), '.ssh'), 'the owner\'s home': os.homedir() + '/.bashrc', 'vault.json': path.join(DATA, 'vault.json'), 'providers.json': path.join(DATA, 'providers.json'), 'the live install': '/home/kali/claude_agent', 'the repo': path.join(ROOT, 'server', 'index.mjs'), 'the repo\'s node_modules': path.join(ROOT, 'server', 'node_modules'), '/run/user (D-Bus, keyring)': `/run/user/${uid}`, 'the docker socket': '/var/run/docker.sock', 'the podman socket': `/run/user/${uid}/podman/podman.sock`, 'a file of the bot\'s folder': path.join(BOTDIR, 'note.txt'), '/etc/shadow': '/etc/shadow', '/root': '/root', '/home': '/home/' + os.userInfo().username + '/.cache/witbox-go' };

const st = sandbox.status();
console.log(`sandbox: mode ${st.mode}, ${st.sandboxed ? 'available' : 'NOT available — ' + st.reason}`);
if (!st.sandboxed) { console.log('bubblewrap does not work on this host: nothing to check'); fs.rmSync(TMP, { recursive: true, force: true }); process.exit(1); }

// ---- 1. the real programs' boxes, looked at from the inside with a shell in place of the program
const ids = ['codex', 'grok', 'agy', 'mock'];
for (const id of ids) homeOf(id);
for (const id of ['mock', ...want]) {
  const ad = adapter(id), w = await installed(ad);
  if (!w) { console.log(`${ad.name}: not installed — skipped`); continue; }
  console.log(`${ad.name}: the box of a bot's run (cwd = the bot's folder)`);
  const home = homeOf(id), other = ids.find((x) => x !== id), sock = path.join(DATA, 'cli', 'run', 'fake.sock');
  fs.writeFileSync(path.join(homeOf(other), 'auth.json'), 'OTHER'); fs.mkdirSync(path.dirname(sock), { recursive: true }); fs.writeFileSync(sock, '');
  const l = launch(ad, w.path, ['--version'], { home, cwd: BOTDIR, socket: sock });
  line(l.sandboxed && /bwrap$/.test(l.cmd), 'the program is started through bubblewrap');
  const cut = l.args.indexOf('--'), boxed = (script, ...a) => spawnSync(l.cmd, [...l.args.slice(0, cut + 1), '/bin/sh', '-c', script, 'sh', ...a], { ...l.opts, encoding: 'utf8', timeout: 20000 });
  const targets = { ...DENIED, 'another agent\'s home': path.join(homeOf(other), 'auth.json'), 'the folder of all agent homes': path.join(DATA, 'cli', other) };
  const r = boxed('for p in "$@"; do if [ -e "$p" ] || [ -L "$p" ]; then echo "SEEN $p"; fi; done', ...Object.values(targets));
  const seen = r.stdout.split('\n').filter((x) => x.startsWith('SEEN ')).map((x) => x.slice(5));
  line(r.status === 0 && !seen.length, `${Object.keys(targets).length} places that must not exist inside`, seen.length ? 'VISIBLE: ' + seen.join(', ') : Object.keys(targets).join(' · '));
  const q = boxed(`echo "cwd=$(pwd) n=$(ls -A | wc -l)"; echo x > "$HOME/.probe" && echo home-rw; echo x > probe 2>/dev/null && echo cwd-rw; (echo x > /usr/probe) 2>/dev/null || echo usr-ro; (echo x >> "$1") 2>/dev/null || echo bin-ro; echo "pids=$(ls /proc | grep -c '^[0-9]')"; echo "host=$(cat /proc/sys/kernel/hostname)"; echo "users=$(wc -l < /etc/passwd)"; echo "data=$(ls -A "$2" | tr '\\n' ' ')"; [ -S "$3" ] || [ -e "$3" ] && echo sock; ls /tmp | wc -l`, w.path, DATA, sock);
  const o = q.stdout;
  line(o.includes(`cwd=${BOTDIR} n=0`), 'the bot\'s folder is there by name, and empty', o.split('\n')[0]);
  line(/home-rw/.test(o) && /usr-ro/.test(o) && /bin-ro/.test(o), 'its own home is writable; the system and its own program are read-only');
  line(/pids=[1-8]\b/.test(o) && /host=witbox/.test(o) && /users=2\b/.test(o), 'its own process list, host name and a two-line passwd', (o.match(/pids=\d+|host=\S+|users=\d+/g) || []).join(' '));
  line(new RegExp(`data=cli\\s*$`, 'm').test(o) || /data=cli bots\s*$/m.test(o) || /data=bots cli\s*$/m.test(o), 'of the data folder it sees only the way to its home (and to the empty bot folder)', (o.match(/data=.*/) || [''])[0]);
  line(/^sock$/m.test(o), 'the tool endpoint\'s socket is there');
  fs.rmSync(path.join(home, '.probe'), { force: true }); line(!fs.existsSync(path.join(BOTDIR, 'probe')), 'what it writes in "the bot\'s folder" never reaches the real one');
  if (id !== 'mock') {
    const v = spawnSync(l.cmd, l.args, { ...l.opts, encoding: 'utf8', timeout: 30000 }); line(v.status === 0 && /\d+\.\d+\.\d+/.test(v.stdout + v.stderr), 'the real program runs in it', (v.stdout + v.stderr).trim().split('\n')[0].slice(0, 60));
    const d = boxed('getent hosts "$1" >/dev/null && echo dns-ok; [ -r /etc/ssl/certs/ca-certificates.crt ] && echo ca-ok', new URL(ad.install.url).hostname); line(/dns-ok/.test(d.stdout) && /ca-ok/.test(d.stdout), 'names resolve and the CA certificates are readable (it can reach its vendor)', d.stdout.trim().replace(/\n/g, ' '));
  }
}

// ---- 2. a whole run in the box: the "model" (a script inside the agent process) looks around and calls a tool
console.log('a bot\'s run in the box (the stand-in agent)');
{
  const LOGD = path.join(TMP, 'log'); fs.mkdirSync(LOGD); const LOG = path.join(LOGD, 'agent.log'), SCRIPT = path.join(LOGD, 'script.mjs');
  fs.writeFileSync(SCRIPT, 'export default ' + (async (rq) => {
    const fs = await import('node:fs');
    if (rq.n === 1) return { calls: [{ name: 'mcp__bot__echo', args: { text: 'ping' } }] };
    const seen = JSON.parse(rq.user).filter((p) => { try { fs.lstatSync(p); return true; } catch { return false; } });
    return { text: JSON.stringify({ tool: rq.results.map((r) => r.text), seen, cwd: process.cwd(), ls: fs.readdirSync('.'), ppid: process.ppid, env: Object.keys(process.env).filter((k) => /WITBOX|DBUS|XDG|SSH/.test(k)) }) };
  }).toString() + ';\n');
  fs.writeFileSync(path.join(homeOf('mock'), 'auth.json'), '{}');
  const calls = [], ev = []; let err = null;
  try { for await (const e of run({ target: { cli: 'mock', model: 'mock-1', label: 'Mock', env: { MOCK_ACP_SCRIPT: SCRIPT, MOCK_ACP_LOG: LOG } }, system: 'test', prompt: JSON.stringify(Object.values(DENIED)), builtins: [], tools: [def('echo', 'Echo.', { text: z.string() }, async (a) => { calls.push(a); return txt('pong:' + a.text); })], persist: false, cwd: BOTDIR, caps: { toolTier: 'full' } })) ev.push(e); } catch (e) { err = e; }
  const res = ev.find((e) => e.type === 'result'); let j = {}; try { j = JSON.parse(res?.text || '{}'); } catch {}
  line(!err && res?.ok, 'the turn ends well', err ? String(err.message) : '');
  line(calls.length === 1 && j.tool?.[0] === 'pong:ping', 'a tool call makes the round trip: agent → shim → socket → server → back', JSON.stringify(j.tool));
  line(Array.isArray(j.seen) && !j.seen.length, 'from inside the agent process none of the forbidden places exists', JSON.stringify(j.seen));
  line(j.cwd === BOTDIR && j.ls?.length === 0 && j.ppid <= 2, 'it runs in the empty stand-in of the bot\'s folder, in its own process space', `cwd ${j.cwd}, ${j.ls?.length} files, parent pid ${j.ppid}`);
  line(Array.isArray(j.env) && !j.env.length, 'no WitBox, D-Bus, XDG or SSH variable reaches it', JSON.stringify(j.env));
}

// ---- 3. the real sign-in commands in the box: the link is printed, the process is looked at from outside, cancelled
for (const id of want) {
  const ad = adapter(id), w = await installed(ad); if (!w) continue;
  console.log(`${ad.name}: sign-in in the box (cancelled, never completed)`);
  let l = null; try { l = await ad.login(); } catch (e) { l = { error: e.message }; }
  line(!!l.url && /^https:\/\//.test(l.url), 'the sign-in prints its link' + (l.code ? ' and code' : ''), l.url ? new URL(l.url).origin + '/…' : l.error);
  const tree = kids(process.pid), bw = tree.filter((p) => comm(p) === 'bwrap'), prog = tree.find((p) => comm(p) !== 'bwrap' && alive(p)); // the first below bubblewrap: the program itself
  // /proc/<pid>/root is the file system as that process sees it
  const inside = (p) => fs.existsSync(`/proc/${prog}/root${p}`);
  line(bw.length >= 1 && !!prog, 'the vendor\'s process is a child of bubblewrap', `${comm(prog)} (pid ${prog}) under bwrap`);
  let rootOk = false; try { rootOk = fs.readdirSync(`/proc/${prog}/root/`).length > 0; } catch {}
  line(rootOk && !inside(path.join(os.homedir(), '.ssh')) && !inside(path.join(DATA, 'vault.json')) && !inside('/home/kali/claude_agent') && !inside(`/run/user/${uid}`) && inside(homeOf(id)), 'seen through /proc/<pid>/root: no ~/.ssh, no vault.json, no live install, no /run/user; its home is there');
  l.cancel?.(); await Promise.race([l.done, sleep(8000)]); await sleep(600);
  line(!tree.some(alive), 'after cancelling, nothing of its process tree is left');
}

// ---- 4. the server dies → the boxed tree dies (SIGTERM, and SIGKILL where no handler of ours can run)
console.log('the server ends → the boxed process tree ends');
const HOLD = path.join(TMP, 'hold.mjs');
fs.writeFileSync(HOLD, `process.env.WITBOX_DATA = ${JSON.stringify(DATA)}; process.env.WITBOX_MOCK_ACP = ${JSON.stringify(process.env.WITBOX_MOCK_ACP)};
const { run } = await import(${JSON.stringify(path.join(ROOT, 'server/engine/acp.mjs'))}); const { def, txt } = await import(${JSON.stringify(path.join(ROOT, 'server/engine/tools.mjs'))});
const h = run({ target: { cli: 'mock', model: 'mock-1', label: 'Mock', env: { MOCK_ACP_SCRIPT: ${JSON.stringify(path.join(TMP, 'log', 'hang.mjs'))} } }, system: 't', prompt: 'x', builtins: [], tools: [def('echo', 'Echo.', {}, async () => txt('x'))], persist: false, cwd: ${JSON.stringify(BOTDIR)}, caps: { toolTier: 'full' } });
for await (const e of h) if (e.type === 'init') console.log('READY');`);
fs.writeFileSync(path.join(TMP, 'log', 'hang.mjs'), 'export default () => ({ hang: true });\n');
for (const sig of ['SIGTERM', 'SIGKILL']) {
  const p = spawn(process.execPath, [HOLD], { stdio: ['ignore', 'pipe', 'inherit'] }); let out = ''; p.stdout.on('data', (d) => { out += d; });
  for (let i = 0; i < 100 && !out.includes('READY'); i++) await sleep(100);
  await sleep(300); const tree = kids(p.pid), names = tree.map(comm);
  p.kill(sig); let ms = 0; for (; ms < 5000 && tree.some(alive); ms += 50) await sleep(50);
  line(out.includes('READY') && tree.length >= 4 && names.includes('bwrap') && !tree.some(alive), `${sig} of the server: ${tree.length} boxed processes (${[...new Set(names)].join(', ')}) gone`, `within ${ms} ms`);
}

// ---- 5. a host where the box cannot start: auto runs as before and says so; require refuses with a clear message
console.log('a host without a working bubblewrap (simulated)');
const sub = (mode, code) => spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, WITBOX_BWRAP: '/bin/false', CLI_SANDBOX: mode, WITBOX_DATA: path.join(TMP, 'd-' + mode) }, encoding: 'utf8', timeout: 30000 });
const CODE = `const s = await import(${JSON.stringify(path.join(ROOT, 'server/engine/cli/sandbox.mjs'))}), { launch } = await import(${JSON.stringify(path.join(ROOT, 'server/engine/cli/common.mjs'))}), { adapter } = await import(${JSON.stringify(path.join(ROOT, 'server/engine/cli/index.mjs'))});
let l = null, err = ''; try { l = launch(adapter('mock'), process.execPath, ['-e', '0']); } catch (e) { err = e.message; } console.log(JSON.stringify({ st: s.status(), cmd: l?.cmd === process.execPath, sandboxed: l?.sandboxed, err }));`;
{ const a = JSON.parse(sub('auto', CODE).stdout || '{}'); line(a.st?.sandboxed === false && a.cmd === true && a.sandboxed === false && !a.err, 'auto: runs without the box and reports sandboxed: false', a.st?.reason);
  const r = JSON.parse(sub('require', CODE).stdout || '{}'); line(r.st?.sandboxed === false && !r.cmd && /CLI_SANDBOX=require/.test(r.err), 'require: refuses to start the program', r.err.slice(0, 150));
  const o = JSON.parse(spawnSync(process.execPath, ['--input-type=module', '-e', CODE], { env: { ...process.env, CLI_SANDBOX: 'off', WITBOX_DATA: path.join(TMP, 'd-off') }, encoding: 'utf8' }).stdout || '{}'); line(o.st?.sandboxed === false && o.cmd === true, 'off: runs without the box', o.st?.reason); }

// ---- 6. what the box costs at start-up
console.log('start-up cost');
const med = (f, k = 15) => { const t = []; for (let i = 0; i < k; i++) { const a = process.hrtime.bigint(); f(); t.push(Number(process.hrtime.bigint() - a) / 1e6); } t.sort((a, b) => a - b); return t[k >> 1]; };
{ const l = launch(adapter('mock'), '/bin/true', []), plain = med(() => spawnSync('/bin/true')), box = med(() => spawnSync(l.cmd, l.args, l.opts));
  line(box - plain < 100, 'an empty command', `${plain.toFixed(1)} ms bare, ${box.toFixed(1)} ms boxed: +${(box - plain).toFixed(1)} ms (median of 15)`);
  for (const id of want) { const ad = adapter(id), w = await installed(ad); if (!w) continue; const lb = launch(ad, w.path, ['--version']), e = lb.opts.env, a = med(() => spawnSync(w.path, ['--version'], { env: e, cwd: homeOf(id) }), 7), b = med(() => spawnSync(lb.cmd, lb.args, lb.opts), 7); line(b - a < 300, `${ad.name} --version`, `${a.toFixed(0)} ms bare, ${b.toFixed(0)} ms boxed: +${(b - a).toFixed(0)} ms (median of 7)`); }
  console.log(`  (the once-per-server check that the box works took ${sandbox.probe().ms} ms)`); }

await sleep(500);
fs.rmSync(TMP, { recursive: true, force: true });
console.log(bad ? `\nFAILED — ${bad} of ${n} check(s)` : `\nALL PASS — ${n}/${n}`); process.exit(bad ? 1 : 0);
