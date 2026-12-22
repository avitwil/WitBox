#!/usr/bin/env node
// End-to-end test of the container backend (server/vmc.mjs) with rootless podman: two bots, each with its own computer.
// It never talks to a running WitBox: its data folder is a scratch folder and its "desk channel" is a stand-in.
// Usage: node vm/container/test.mjs [scratch-folder]      (the image must be built: vm/container/build.sh)
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const OUT = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'witbox-vmc-test-')));
process.env.WITBOX_DATA = path.join(OUT, 'data');
// unix socket paths are short: the VNC sockets of the test go to the user's runtime folder
const RUN = path.join(process.env.XDG_RUNTIME_DIR && fs.existsSync(process.env.XDG_RUNTIME_DIR) ? process.env.XDG_RUNTIME_DIR : os.tmpdir(), 'witbox-vmc-test'); process.env.WITBOX_RUN_DIR = RUN; process.env.WITBOX_DESK_PORT = process.env.WITBOX_DESK_PORT || '47999';
fs.mkdirSync(OUT, { recursive: true });
const { state, shareDir, ensureBotDirs } = await import('../../server/store.mjs');
const vmc = await import('../../server/vmc.mjs');

const results = [], nums = {};
const ok = (name, cond, extra = '') => { results.push({ name, ok: !!cond }); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); return !!cond; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const timed = async (fn) => { const t = Date.now(); const v = await fn(); return [Date.now() - t, v]; };
const podman = (...a) => { try { return execFileSync('podman', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch (e) { return ('' + (e.stdout || '') + (e.stderr || '')).trim(); } };
const memMb = (id) => { const s = podman('stats', '--no-stream', '--format', '{{.MemUsage}}', vmc.containerName(id)).split('/')[0].trim(); const m = /([\d.]+)\s*([kMG])i?B/.exec(s); return m ? Math.round(Number(m[1]) * { k: 1 / 1024, M: 1, G: 1024 }[m[2]]) : -1; };
const shot = async (id, name) => { const f = path.join(OUT, name); fs.writeFileSync(f, await vmc.screenshot(id, { quality: 80 })); return f; };

state.settings.language = 'en';
const A = { id: 'testa1', name: 'Alpha', pcSudo: false }, B = { id: 'testb2', name: 'Beta', pcSudo: true };
state.bots.push(A, B); for (const b of [A, B]) ensureBotDirs(b.id);
for (const b of [A, B]) await vmc.removePcUser(b); // leftovers of an earlier run

// stand-ins on the host's loopback: the desk channel (must be reachable from a container) and "some other service" (must not be)
const deskHits = [];
const desk = http.createServer((q, r) => { deskHits.push(q.headers.authorization || ''); r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ bot: { name: 'x', status: 'idle' }, control: {}, messages: [] })); }).listen(vmc.DESK_PORT, '127.0.0.1');
const other = http.createServer((q, r) => r.end('private')).listen(Number(vmc.DESK_PORT) - 1, '127.0.0.1');
const open0 = http.createServer((q, r) => r.end('lan')).listen(Number(vmc.DESK_PORT) - 2, '0.0.0.0'); // a host service that listens on every address
vmc.hooks.beforeDesktop = (bot) => vmc.writeDeskConfig(bot, { url: `http://${vmc.DESK_HOST}:${vmc.DESK_PORT}`, token: 'tok-' + bot.id + '-0123456789abcdef', name: bot.name, lang: 'en' });

try {
  const st = await vmc.vmStatus(); ok('backend ready (podman, image, seccomp profile)', st.ready, JSON.stringify(st));
  const [hMs, h] = await timed(() => vmc.health({ force: true })); ok('health check', h.ok, `${hMs} ms ${JSON.stringify(h.problems)}`);
  try { await vmc.ensureDesktop({ id: 'admin' }); ok('admin desktop refuses', false); } catch (e) { ok('admin desktop: clear "not available" error', /not available with containers/.test(e.message), e.message); }
  try { vmc.snapshotPc(); ok('snapshot refuses', false); } catch (e) { ok('snapshot: clear "not available" error', /not available with containers/.test(e.message)); }

  // ---- cold start (container does not exist yet), both bots
  for (const b of [A, B]) { const [ms] = await timed(() => vmc.ensureDesktop(b)); nums['coldStartMs_' + b.id] = ms; ok(`cold start ${b.name}`, vmc.desktopInfo(b.id).running, `${ms} ms`); }
  const di = vmc.desktopInfo(A.id); ok('desktopInfo shape', di.width === 1920 && di.height === 1200 && di.vncSocket && di.takeover === false && di.shared === false, JSON.stringify(di));
  ok('DESKTOP_SIZE matches the VM backend (1280x800)', vmc.DESKTOP_SIZE.W === 1280 && vmc.DESKTOP_SIZE.H === 800);
  await sleep(4000);
  for (const b of [A, B]) { const f = await shot(b.id, `${b.id}-1-desktop.jpg`); const dim = execFileSync('identify', ['-format', '%wx%h', f], { encoding: 'utf8' }); ok(`screenshot ${b.name}`, dim === '1280x800', `${dim} ${f}`); }
  await sleep(6000);
  for (const b of [A, B]) nums['idleMb_' + b.id] = memMb(b.id);
  console.log('idle RAM (MB):', nums.idleMb_testa1, nums.idleMb_testb2);
  const dpi = await vmc.pcExec('xrdb -query | grep -i dpi; xfconf-query -c xsettings -p /Xft/DPI; xdotool getdisplaygeometry; locale -a | grep -i he_IL; fc-list :lang=he family | sort -u | head -3', { user: A.pcUser });
  ok('screen 1920x1200, 150% (DPI 144), Hebrew locale and fonts', /1920 1200/.test(dpi.stdout) && /144/.test(dpi.stdout) && /he_IL/i.test(dpi.stdout), dpi.stdout.replace(/\n/g, ' | '));
  ok('chat sidebar reached the desk channel through the one forwarded port', deskHits.some((a) => a.includes('tok-testa1')) && deskHits.some((a) => a.includes('tok-testb2')), `${deskHits.length} requests`);

  // ---- pcExec
  const who = await vmc.pcExec('id -un; id -u; pwd; echo $DISPLAY; hostname', { user: A.pcUser });
  ok('pcExec as the bot', who.code === 0 && who.stdout.split('\n').slice(0, 4).join(',') === 'bot,1000,/home/bot,:0', who.stdout.replace(/\n/g, ','));
  const rootA = await vmc.pcExec('id -u; touch /opt/root-marker', { bot: A }); ok('pcExec as root of that bot\'s container', rootA.stdout.trim() === '0');
  const to = await timed(() => vmc.pcExec('sleep 30', { user: A.pcUser, timeout: 2000 })); ok('pcExec timeout stops the command inside too', to[1].code === 124 && to[0] < 9000 && (await vmc.pcExec('pgrep -x sleep | wc -l', { user: A.pcUser })).stdout.trim() === '0', `code ${to[1].code} after ${to[0]} ms`);
  try { await vmc.pcExec('id'); ok('pcExec without a bot refuses', false); } catch (e) { ok('pcExec without a bot: clear "not available" error', /not available with containers/.test(e.message)); }

  // ---- Chrome: open a page, click, type, clipboard, secret
  const page = 'data:text/html,<title>t</title><textarea id=a autofocus style="width:100%;height:55vh;font-size:40px"></textarea><input id=p type=password style="font-size:40px" oninput="document.title=\'PW:\'+this.value">';
  for (const b of [A, B]) {
    const tag = b.name;
    await vmc.pcExec(`setsid -f google-chrome --window-position=0,0 --window-size=1100,620 ${JSON.stringify(page)} >/dev/null 2>&1`, { user: b.pcUser });
    let up = false; for (let i = 0; i < 40 && !up; i++) { await sleep(500); up = (await vmc.pcExec('xdotool search --onlyvisible --class google-chrome | head -1', { user: b.pcUser })).stdout.trim() !== ''; }
    ok(`${tag}: Chrome window opened`, up); await sleep(2500);
    const [clickMs] = await timed(() => vmc.act(b.id, { action: 'click', x: 400, y: 300 })); nums.clickMs = clickMs;
    await vmc.act(b.id, { action: 'type', text: 'hello from ' + tag + ' 123' });
    await vmc.act(b.id, { action: 'key', keys: 'ctrl+a' }); await vmc.act(b.id, { action: 'key', keys: 'ctrl+c' }); await sleep(400);
    const c1 = await vmc.getClipboard(b.id); ok(`${tag}: click + type through act, read back through the clipboard`, c1 === 'hello from ' + tag + ' 123', JSON.stringify(c1));
    await vmc.act(b.id, { action: 'key', keys: 'Delete' });
    await vmc.act(b.id, { action: 'type', text: 'שלום עולם — ' + tag }); await sleep(500); // unicode goes through the clipboard paste path
    await vmc.act(b.id, { action: 'key', keys: 'ctrl+a' }); await vmc.act(b.id, { action: 'key', keys: 'ctrl+c' }); await sleep(400);
    const c2 = await vmc.getClipboard(b.id); ok(`${tag}: Hebrew text typed and read back`, c2 === 'שלום עולם — ' + tag, JSON.stringify(c2));
    await vmc.setClipboard(b.id, 'set by server'); ok(`${tag}: setClipboard / getClipboard`, (await vmc.getClipboard(b.id)) === 'set by server');
    await vmc.act(b.id, { action: 'key', keys: 'Tab' });
    const secret = 'S3cr3t-' + tag + '!$x "q"';
    await vmc.typeSecret(b.id, secret); await sleep(500);
    const title = (await vmc.pcExec('for w in $(xdotool search --name "PW:"); do xdotool getwindowname $w; done', { user: b.pcUser })).stdout;
    ok(`${tag}: typeSecret arrived in the password field`, title.includes('PW:' + secret), title.trim().slice(0, 80));
    ok(`${tag}: the secret is not in the clipboard`, !(await vmc.getClipboard(b.id)).includes('S3cr3t'));
    await vmc.act(b.id, { action: 'move', x: 100, y: 100 }); await vmc.act(b.id, { action: 'scroll', x: 400, y: 300, direction: 'down', amount: 2 });
    await vmc.act(b.id, { action: 'drag', x: 300, y: 200, x2: 500, y2: 260 }); await vmc.act(b.id, { action: 'double_click', x: 400, y: 300 }); await vmc.act(b.id, { action: 'right_click', x: 400, y: 300 }); await vmc.act(b.id, { action: 'key', keys: 'esc' }); await vmc.act(b.id, { action: 'wait', seconds: 0.2 });
    const loc = (await vmc.pcExec('xdotool getmouselocation', { user: b.pcUser })).stdout; ok(`${tag}: pointer where the bot's coordinates say (400,300 → 600,450 on the real screen)`, /x:600 y:450/.test(loc), loc.trim());
    await shot(b.id, `${b.id}-2-chrome-typed.jpg`);
  }
  // ---- Chrome's sandbox is on (no --no-sandbox anywhere; renderers are in their own user + pid namespaces under seccomp)
  const sb = await vmc.pcExec(`
    echo "nosandbox_flags=$(pgrep -af /opt/google/chrome/chrome | grep -c -- --no-sandbox)"
    r=$(pgrep -f -- '--type=renderer' | head -1); echo "renderer=$r"
    echo "seccomp=$(awk '/^Seccomp:/{print $2}' /proc/$r/status)"; echo "nspid=$(awk '/^NSpid:/{print NF-1}' /proc/$r/status)"
    echo "userns_differs=$([ "$(readlink /proc/$r/ns/user)" != "$(readlink /proc/self/ns/user)" ] && echo yes || echo no)"
    echo "netns_differs=$([ "$(readlink /proc/$r/ns/net)" != "$(readlink /proc/self/ns/net)" ] && echo yes || echo no)"
    echo "nnp=$(awk '/^NoNewPrivs:/{print $2}' /proc/$r/status)"`, { user: A.pcUser });
  ok('Chrome sandbox ON: no --no-sandbox, renderer under seccomp-bpf in its own user/pid/net namespaces', /nosandbox_flags=0/.test(sb.stdout) && /seccomp=2/.test(sb.stdout) && /nspid=[23]/.test(sb.stdout) && /userns_differs=yes/.test(sb.stdout) && /netns_differs=yes/.test(sb.stdout), sb.stdout.trim().replace(/\n\s*/g, ' '));
  await vmc.act(A.id, { action: 'key', keys: 'ctrl+t' }); await sleep(800); await vmc.act(A.id, { action: 'type', text: 'chrome://sandbox\n' }); await sleep(3000); // internal pages open only from the address bar
  await vmc.act(A.id, { action: 'key', keys: 'ctrl+a' }); await vmc.act(A.id, { action: 'key', keys: 'ctrl+c' }); await sleep(500);
  const sbPage = (await vmc.getClipboard(A.id)).replace(/\s+/g, ' '); ok('chrome://sandbox says the sandbox is adequate', /You are adequately sandboxed/i.test(sbPage), sbPage.slice(0, 400));
  console.log('chrome://sandbox screenshot:', await shot(A.id, 'testa1-3-chrome-sandbox.jpg'));
  await vmc.pcExec('setsid -f google-chrome https://www.wikipedia.org >/dev/null 2>&1', { user: B.pcUser }); await sleep(8000);
  console.log('web page screenshot:', await shot(B.id, 'testb2-3-chrome-web.jpg'));
  for (const b of [A, B]) nums['chromeMb_' + b.id] = memMb(b.id);
  console.log('RAM with Chrome open (MB):', nums.chromeMb_testa1, nums.chromeMb_testb2);
  const [shotMs] = await timed(() => vmc.screenshot(A.id)); nums.screenshotMs = shotMs;

  // ---- shared folder, both directions; sessions is read-only
  for (const b of [A, B]) {
    await vmc.pcExec(`echo "from pc ${b.id}" > ~/witbox/projects/from-pc.txt; echo "home secret ${b.id}" > ~/home-marker-${b.id}.txt`, { user: b.pcUser });
    const f = path.join(shareDir(b.id), 'projects', 'from-pc.txt');
    ok(`${b.name}: file written inside appears on the host, owned by the server's user`, fs.existsSync(f) && fs.readFileSync(f, 'utf8').trim() === 'from pc ' + b.id && fs.statSync(f).uid === process.getuid());
    fs.writeFileSync(path.join(shareDir(b.id), 'user-files', 'from-host.txt'), 'from host ' + b.id + '\n'); fs.writeFileSync(path.join(shareDir(b.id), 'sessions', 's.jsonl'), '{}\n');
    const r = await vmc.pcExec('cat ~/witbox/user-files/from-host.txt; cat ~/witbox/sessions/s.jsonl; touch ~/witbox/sessions/x 2>&1; ls ~/Desktop', { user: b.pcUser });
    ok(`${b.name}: file written on the host is read inside; sessions is read-only; desktop shortcuts exist`, r.stdout.includes('from host ' + b.id) && /Read-only file system/.test(r.stdout) && /User files/.test(r.stdout) && /Projects/.test(r.stdout), r.stdout.trim().replace(/\n/g, ' | ').slice(0, 200));
  }
  fs.writeFileSync(path.join(OUT, 'copy-src.bin'), Buffer.alloc(3 * 1024 * 1024, 7));
  const cp1 = await vmc.copyFile(A, 'to_pc', '/home/bot/Documents-copy.bin', path.join(OUT, 'copy-src.bin')), cp2 = await vmc.copyFile(A, 'from_pc', '/home/bot/Documents-copy.bin', path.join(OUT, 'copy-back.bin'));
  ok('copyFile to_pc and from_pc', cp1.code === 0 && cp2.code === 0 && fs.statSync(path.join(OUT, 'copy-back.bin')).size === 3 * 1024 * 1024, JSON.stringify([cp1, cp2]));
  ok('copyFile of a missing file fails cleanly', (await vmc.copyFile(A, 'from_pc', '/nope', path.join(OUT, 'nope'))).code !== 0 && !fs.existsSync(path.join(OUT, 'nope')));

  // ---- isolation: A looks for B (files, mounts, processes, network) — as the bot and as root of A's container
  const iso = await vmc.pcExec(`
    echo "found=$(find / -xdev \\( -name 'home-marker-testb2*' -o -name 'from-pc.txt' \\) 2>/dev/null | xargs -r grep -l testb2 2>/dev/null | wc -l)"
    echo "mounts_of_b=$(grep -c testb2 /proc/self/mountinfo)"; echo "procs=$(ps -e --no-headers | wc -l)"; echo "host_home=$(ls /home | tr '\\n' ' ')"
    echo "desk=$(curl -s -m 4 -o /dev/null -w '%{http_code}' http://127.0.0.1:${vmc.DESK_PORT}/desk/messages)"
    for h in 127.0.0.1 host.containers.internal 169.254.1.1 $(ip -4 -o addr 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | grep -v 127.0.0.1) ; do echo "other_$h=$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://$h:${Number(vmc.DESK_PORT) - 1}/)"; done
    echo "lan_service=$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://host.containers.internal:${Number(vmc.DESK_PORT) - 2}/)"
    echo "tcp_listeners=$(python3 -c "print(','.join(sorted({str(int(l.split()[1].rsplit(':',1)[1],16))+('L' if l.split()[1].rsplit(':',1)[0] in ('0100007F','00000000000000000000000001000000','0000000000000000FFFF00000100007F') else '') for f in ('/proc/net/tcp','/proc/net/tcp6') for l in open(f).readlines()[1:] if l.split()[3]=='0A'})))")"`, { bot: A });
  nums.hostServiceOnAllAddressesReachable = /lan_service=200/.test(iso.stdout);
  console.log(iso.stdout.trim().replace(/\n\s*/g, ' | '));
  ok('A (even as root of its container) finds none of B\'s files or mounts and sees only its own processes', /found=0/.test(iso.stdout) && /mounts_of_b=0/.test(iso.stdout) && /host_home=bot /.test(iso.stdout));
  ok('from a container: the desk channel answers, another service on the host\'s loopback does not', /desk=200/.test(iso.stdout) && !/other_\S+=200/.test(iso.stdout));
  ok('from a container: a service of this machine that listens on every address is not reachable through the host alias', /lan_service=000/.test(iso.stdout), (/lan_service=\S*/.exec(iso.stdout) || [''])[0]);

  // ---- sudo switch
  const sA = await vmc.pcExec('sudo -n id -u 2>&1', { user: A.pcUser }), sB = await vmc.pcExec('sudo -n id -u 2>&1', { user: B.pcUser });
  ok('sudo: off for Alpha, on for Beta', sA.code !== 0 && sB.stdout.trim() === '0', `A: ${sA.stdout.trim().slice(0, 60)} | B: ${sB.stdout.trim()}`);
  const rootShare = await vmc.pcExec('sudo -n sh -c "echo r > ~bot/witbox/projects/by-root.txt"; sudo -n cat /proc/self/uid_map', { user: B.pcUser });
  const br = path.join(shareDir(B.id), 'projects', 'by-root.txt'); nums.rootUidOnHost = fs.existsSync(br) ? fs.statSync(br).uid : null;
  ok('root inside a container is an unprivileged sub-uid on the host (not root, not the server\'s user)', nums.rootUidOnHost > 65535 && nums.rootUidOnHost !== process.getuid(), `file made by root inside is owned by uid ${nums.rootUidOnHost} on the host; uid_map: ${rootShare.stdout.trim().replace(/\s+/g, ' ')}`);
  podman('unshare', 'rm', '-f', br);
  B.pcSudo = false; await vmc.ensurePcUser(B);
  ok('sudo: switched off for Beta without restarting its computer', (await vmc.pcExec('sudo -n id -u 2>&1', { user: B.pcUser })).code !== 0 && B.pcSudoApplied === false);

  // ---- VNC: a unix socket only the server's user can reach; no TCP port anywhere
  const banner = await new Promise((res) => { const s = net.connect(vmc.desktopInfo(A.id).vncSocket); s.once('data', (d) => { s.destroy(); res(d.toString()); }); s.on('error', (e) => res('ERR ' + e.message)); setTimeout(() => res('timeout'), 4000); });
  const sockSt = fs.statSync(vmc.desktopInfo(A.id).vncSocket), dirSt = fs.statSync(path.dirname(vmc.desktopInfo(A.id).vncSocket));
  ok('VNC answers on the unix socket', /^RFB 003/.test(banner), banner.trim());
  ok('VNC socket is private (folder 0700, owned by the server\'s user)', (dirSt.mode & 0o077) === 0 && dirSt.uid === process.getuid() && sockSt.uid === process.getuid(), `dir ${(dirSt.mode & 0o777).toString(8)} sock ${(sockSt.mode & 0o777).toString(8)}`);
  ok('no published ports, and no TCP listener in the container on an outside address except the forwarded desk port (L = its own loopback only)', podman('port', vmc.containerName(A.id)) === '' && ((/tcp_listeners=(.*)/.exec(iso.stdout) || ['', 'x'])[1].split(',').every((x) => /^\d+L$/.test(x) || x === String(vmc.DESK_PORT))), `podman port: "${podman('port', vmc.containerName(A.id))}" ${/tcp_listeners=.*/.exec(iso.stdout)?.[0]}`);
  const insp = JSON.parse(podman('inspect', vmc.containerName(A.id)))[0].HostConfig;
  // ---- the server's own addresses are closed to a bot's computer (a firewall loaded from outside)
  { const addrs = [...new Set(Object.values(os.networkInterfaces()).flat().filter((a) => a && !a.internal && a.family === 'IPv4').map((a) => a.address))];
    const fw = podman('unshare', 'nsenter', '-U', '-n', '-t', podman('inspect', '-f', '{{.State.Pid}}', vmc.containerName(A.id)).trim(), ['/usr/sbin/nft', '/sbin/nft', '/usr/bin/nft'].find((f) => fs.existsSync(f)) || 'nft', 'list', 'table', 'inet', 'witbox_host');
    ok('the firewall of the server\'s addresses is loaded in the bot\'s computer and names every address', addrs.length > 0 && addrs.every((a) => fw.includes(a)), fw.slice(0, 300));
    const out = (await vmc.pcExec(`for a in ${addrs.join(' ')}; do timeout 4 bash -c "</dev/tcp/$a/443" 2>/dev/null && echo "open $a"; done; nft flush ruleset 2>&1 | head -1; echo done`, { bot: A })).stdout || '';
    ok('no address of the server answers from inside, and root inside cannot drop the firewall', !/open /.test(out) && /done/.test(out) && podman('unshare', 'nsenter', '-U', '-n', '-t', podman('inspect', '-f', '{{.State.Pid}}', vmc.containerName(A.id)).trim(), ['/usr/sbin/nft', '/sbin/nft', '/usr/bin/nft'].find((f) => fs.existsSync(f)) || 'nft', 'list', 'table', 'inet', 'witbox_host').includes('reject'), out.slice(0, 300)); }
  ok('shipped configuration: not privileged, no added capabilities, seccomp profile set, not host network', insp.Privileged === false && !(insp.CapAdd || []).length && insp.SecurityOpt.some((s) => /^seccomp=.*seccomp-chrome\.json$/.test(s)) && !insp.SecurityOpt.includes('seccomp=unconfined') && insp.NetworkMode !== 'host', JSON.stringify({ SecurityOpt: insp.SecurityOpt, NetworkMode: insp.NetworkMode, Memory: insp.Memory, PidsLimit: insp.PidsLimit, ShmSize: insp.ShmSize, NanoCpus: insp.NanoCpus }));

  // ---- take-over state, teach recording
  vmc.setTakeover(A.id, true); const w = vmc.waitTakeoverEnd(A.id, 5000); setTimeout(() => vmc.setTakeover(A.id, false), 300); const [wMs] = await timed(() => w);
  vmc.setShared(A.id, true); const shr = vmc.desktopInfo(A.id).shared; vmc.setShared(A.id, false);
  ok('take-over / shared control state', wMs < 2000 && shr && !vmc.desktopInfo(A.id).shared);
  vmc.teachStart(A); await sleep(3500); const t = vmc.teachStop(A.id); ok('teach recording captures frames', t.total >= 1 && fs.existsSync(t.frames[0]), `${t.total} frames`);

  // ---- disconnect / reconnect keeps the programs; reset one bot; the other is untouched
  const idB = podman('inspect', '-f', '{{.Id}} {{.State.StartedAt}}', vmc.containerName(B.id));
  vmc.stopDesktop(B.id); ok('stopDesktop only disconnects (Chrome keeps running)', !vmc.desktopInfo(B.id).running && podman('exec', vmc.containerName(B.id), 'pgrep', '-c', '-f', '/opt/google/chrome/chrome') > 0);
  const [reMs] = await timed(() => vmc.ensureDesktop(B)); nums.reconnectMs = reMs; ok('ensureDesktop adopts the running computer', vmc.desktopInfo(B.id).running, `${reMs} ms`);
  const [resetMs, rs] = await timed(() => vmc.resetPc(A)); nums.resetMs = resetMs;
  ok('reset Alpha (keep home): desktop reported off', rs.ok && !vmc.desktopInfo(A.id).running, `${resetMs} ms`);
  const [warmMs] = await timed(() => vmc.ensureDesktop(A)); nums.startAfterResetMs = warmMs;
  const afterA = await vmc.pcExec('cat ~/home-marker-testa1.txt; ls /opt/root-marker 2>&1; cat ~/witbox/projects/from-pc.txt', { user: A.pcUser });
  ok('after reset: home folder and shared folder kept, changes outside the home folder gone', /home secret testa1/.test(afterA.stdout) && /No such file/.test(afterA.stdout) && /from pc testa1/.test(afterA.stdout), `start after reset ${warmMs} ms`);
  ok('Beta untouched by Alpha\'s reset (same container, same start time, Chrome still running, its files there)', podman('inspect', '-f', '{{.Id}} {{.State.StartedAt}}', vmc.containerName(B.id)) === idB && (await vmc.pcExec('pgrep -c -f /opt/google/chrome/chrome; cat ~/home-marker-testb2.txt', { user: B.pcUser })).stdout.includes('home secret testb2'));
  await vmc.resetPc(A, { wipeHome: true }); await vmc.ensureDesktop(A);
  ok('reset with wipeHome: home folder is new, shared folder still there', /No such file/.test((await vmc.pcExec('ls ~/home-marker-testa1.txt 2>&1; ', { user: A.pcUser })).stdout) && (await vmc.pcExec('cat ~/witbox/projects/from-pc.txt', { user: A.pcUser })).stdout.includes('from pc testa1'));
  await sleep(3000); await shot(A.id, 'testa1-4-after-wipe.jpg');

  // ---- a computer that dies is noticed; stop / start keeps installed things; stopAll
  podman('kill', vmc.containerName(A.id)); await sleep(2500); ok('a container that dies is noticed (desktop reported off)', !vmc.desktopInfo(A.id).running);
  await vmc.pcExec('touch /opt/installed-by-root', { bot: B }); await vmc.stopPc(B.id);
  const [restartMs] = await timed(() => vmc.ensureDesktop(B)); nums.restartMs = restartMs;
  ok('stopPc + ensureDesktop: the same computer comes back (system changes kept)', (await vmc.pcExec('ls /opt/installed-by-root', { user: B.pcUser })).code === 0, `${restartMs} ms`);
  const n = await vmc.stopAll(); ok('stopAll turns every bot computer off', n >= 1 && podman('ps', '-q', '--filter', 'label=witbox.bot') === '', `${n} stopped`);
} catch (e) { ok('test run completed without an exception', false, e.stack); }
finally {
  if (!process.env.KEEP) for (const b of [A, B]) await vmc.removePcUser(b).catch(() => {});
  ok('clean-up: no test containers or volumes left', process.env.KEEP || (!/witbox-bot-test/.test(podman('ps', '-a', '--format', '{{.Names}}')) && !/witbox-home-test/.test(podman('volume', 'ls', '-q'))));
  desk.close(); other.close(); open0.close(); fs.rmSync(RUN, { recursive: true, force: true });
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ nums, results }, null, 1));
  const failed = results.filter((r) => !r.ok);
  console.log('\nnumbers:', JSON.stringify(nums)); console.log(`${results.length - failed.length}/${results.length} passed` + (failed.length ? '; FAILED: ' + failed.map((f) => f.name).join('; ') : ''));
  process.exit(failed.length ? 1 : 0);
}
