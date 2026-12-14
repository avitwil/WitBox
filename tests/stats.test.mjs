// The stats page (site/deploy/stats/witbox_stats.py): visits from sample nginx logs, downloads from a stand-in GitHub
// written here, over three made-up days with log rotation. Nothing leaves this machine.
//      node tests/stats.test.mjs          STATS_PYTHON=<python3> to choose the interpreter
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const STATS = path.join(ROOT, 'site/deploy/stats/witbox_stats.py');
const EDIT = path.join(ROOT, 'site/deploy/stats/nginx_stats_edit.py');
const PY = process.env.STATS_PYTHON || 'python3';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wbstats-'));
const LOGS = path.join(TMP, 'logs'), STATE = path.join(TMP, 'state');
fs.mkdirSync(LOGS);

let pass = 0, fail = 0; const failed = [];
async function test(name, fn) { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e && e.stack || e).split('\n').slice(0, 4).join('\n       ')); } }
const ok = (v, what) => { if (!v) throw new Error(what); };
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x));
const eq = (a, b, what) => { if (canon(a) !== canon(b)) throw new Error(`${what}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`); };

// ---------------------------------------------------------------- the stand-in GitHub
const gh = { mode: 'ok', counts: { 'v1.0.0': [10, 4], 'v1.0.1': [3, 1] }, pulls: '1,234', requests: [] };
const ghServer = http.createServer((req, res) => {
  gh.requests.push({ url: req.url, ua: req.headers['user-agent'] });
  if (gh.mode === 'down') { res.writeHead(500); return res.end('{"message":"Server Error"}'); }
  if (req.url.startsWith('/repos/avitwil/WitBox/releases')) {
    const rel = Object.entries(gh.counts).reverse().map(([tag, [exe, deb]], i) => ({
      tag_name: tag, published_at: `2026-12-0${i + 1}T10:00:00Z`,
      assets: [{ name: 'WitBox-Setup.exe', download_count: exe }, { name: `witbox-app_${tag.slice(1)}_amd64.deb`, download_count: deb }],
    }));
    res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(rel));
  }
  if (req.url === '/pkg') {
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(`<html><div><span class="d-block color-fg-muted">Total downloads</span>\n<h3 title="${gh.pulls}">1.2K</h3></div></html>`);
  }
  res.writeHead(404); res.end();
});
await new Promise((r) => ghServer.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${ghServer.address().port}`;

// async: the stand-in GitHub runs in this same process, so a blocking spawn would never let it answer
async function run(now, extra = []) {
  const p = spawn(PY, ['-I', '-B', STATS, '--logs', path.join(LOGS, 'access.log*'), '--state', STATE, '--now', now, ...extra], {
    env: { ...process.env, WITBOX_STATS_GITHUB_API: BASE, WITBOX_STATS_GHCR_URL: BASE + '/pkg' },
  });
  let out = '', err = '';
  p.stdout.on('data', (c) => { out += c; }); p.stderr.on('data', (c) => { err += c; });
  const status = await new Promise((r) => p.on('close', r));
  if (status !== 0) throw new Error('stats exited ' + status + ': ' + err);
  return { out, err, state: JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8')),
    page: fs.readFileSync(path.join(STATE, 'www/index.html'), 'utf8') };
}

// ---------------------------------------------------------------- sample logs (UTC times; Israel is UTC+2 in December)
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1';
const line = (ip, when, req, status, ref, ua) => `${ip} - - [${when} +0000] "${req} HTTP/2.0" ${status} 512 "${ref}" "${ua}"`;
function day13() {
  return [
    line('203.0.113.5', '12/Dec/2026:22:00:30', 'GET /', 200, 'https://www.facebook.com/groups/x?y=1', CHROME),      // 00:00 Israel
    line('203.0.113.5', '13/Dec/2026:08:01:02', 'GET /', 200, 'https://www.facebook.com/groups/x?y=1', CHROME),      // 10:01 Israel
    line('203.0.113.5', '13/Dec/2026:08:01:03', 'GET /style.css?v=1', 200, 'https://witbox.avitwil.io/', CHROME),
    line('203.0.113.5', '13/Dec/2026:08:02:10', 'GET /download.html', 200, 'https://witbox.avitwil.io/', CHROME),
    line('198.51.100.7', '13/Dec/2026:19:30:00', 'GET /he/', 200, 'https://t.co/abc', IPHONE),                        // 21:30 Israel
    line('198.51.100.7', '13/Dec/2026:19:31:00', 'GET /he/download.html?os=linux', 304, '-', IPHONE),
    line('66.249.66.1', '13/Dec/2026:10:00:00', 'GET /', 200, '-', 'Mozilla/5.0 (compatible; Googlebot/2.1)'),
    line('192.0.2.9', '13/Dec/2026:11:00:00', 'GET /wp-login.php', 404, '-', CHROME),
    line('192.0.2.9', '13/Dec/2026:11:00:01', 'GET /', 200, '-', CHROME),                                            // the prober's own page view
    line('192.0.2.10', '13/Dec/2026:11:10:00', 'GET /robots.txt', 200, '-', CHROME),
    line('192.0.2.10', '13/Dec/2026:11:10:01', 'GET /sdk.html', 200, '-', CHROME),
    line('198.51.100.8', '13/Dec/2026:12:00:00', 'GET /install.sh', 200, '-', 'curl/8.5.0'),
    line('198.51.100.9', '13/Dec/2026:12:05:00', 'GET /docker-compose.yml', 200, '-', 'Wget/1.21'),
    line('198.51.100.9', '13/Dec/2026:12:06:00', 'GET /', 200, '-', 'curl/8.5.0'),                                   // a script, not a view
    line('198.51.100.10', '13/Dec/2026:13:00:00', 'GET /nothere', 404, '-', CHROME),
    line('198.51.100.11', '13/Dec/2026:13:00:00', 'POST /api/report', 200, '-', 'WitBox/1.26'),
    line('198.51.100.12', '13/Dec/2026:13:30:00', 'GET /stats/', 200, '-', CHROME),
    'garbage line that is not a log line',
  ].join('\n') + '\n';
}
const day14 = (from = 0) => [
  line('203.0.113.20', '13/Dec/2026:22:30:00', 'GET /', 200, 'https://news.ycombinator.com/item?id=1', CHROME),      // 00:30 Israel, Dec 14
  line('203.0.113.21', '14/Dec/2026:06:00:00', 'GET /mobile.html', 200, '-', IPHONE),
  line('203.0.113.22', '14/Dec/2026:10:00:00', 'GET /', 200, '-', CHROME),
  line('203.0.113.22', '14/Dec/2026:10:00:05', 'GET /whatsnew', 200, '-', CHROME),
].slice(from).join('\n') + '\n';

// ---------------------------------------------------------------- the tests
await test('day one: views, visitors, robots, hours in Israel time, pages, referrers, site files', async () => {
  fs.writeFileSync(path.join(LOGS, 'access.log'), day13());
  const { state, page } = await run('2026-12-13T23:30:00+02:00');
  const d = state.days['2026-12-13'];
  ok(d, 'Dec 13 is there');
  eq(d.views, 5, 'page views (00:00 and 10:01 home, download, /he/, /he/download)');
  eq(d.visitors, 2, 'two people');
  eq(d.hours[0] + d.hours[10] + d.hours[21], 5, 'hours shifted to Israel time');
  eq(d.pages, { '/': 2, '/download': 1, '/he/': 1, '/he/download': 1 }, 'pages');
  eq(d.referrers, { 'facebook.com': 2, 't.co': 1 }, 'referring sites, host only');
  eq(d.lang, { en: 3, he: 2 }, 'languages');
  eq(d.files, { 'install.sh': 1, 'docker-compose.yml': 1 }, 'site files');
  ok(d.bots >= 4, 'robots, probers and scripts left out: ' + d.bots);
  ok(!state.days['2026-12-12'], 'a 22:00 UTC line belongs to the next Israel day');
  eq(d.partial, false, 'a day the logs cover from midnight is complete');
});

await test('nothing personal is written: no addresses, user agents or full referrers', async () => {
  const all = fs.readFileSync(path.join(STATE, 'state.json'), 'utf8') + fs.readFileSync(path.join(STATE, 'www/index.html'), 'utf8');
  for (const s of ['203.0.113', '198.51.100', '192.0.2', '66.249', 'Chrome/131', 'iPhone OS', 'groups/x', 'curl/8', '/abc']) ok(!all.includes(s), 'found ' + s);
  const mode = fs.statSync(path.join(STATE, 'state.json')).mode & 0o777;
  eq(mode, 0o640, 'state file mode');
});

await test('downloads: GitHub totals per release and per file, image pulls from the package page', async () => {
  const { state, page } = await run('2026-12-13T23:40:00+02:00');
  const s = state.downloads['2026-12-13'];
  eq(s.total, 18, 'total');
  eq(s.by_release, { 'v1.0.0': 14, 'v1.0.1': 4 }, 'per release');
  eq(s.by_kind, { 'WitBox-Setup.exe': 13, 'witbox-app_amd64.deb': 5 }, 'per file across releases');
  eq(s.ghcr, 1234, 'image pulls');
  ok(page.includes('1,234') && page.includes('v1.0.1') && page.includes('witbox-app_amd64.deb'), 'on the page');
  ok(gh.requests.every((r) => /^witbox-stats/.test(r.ua)), 'own user agent');
});

await test('day two: rotated .gz is read, downloads per day appear, visits do not double', async () => {
  fs.writeFileSync(path.join(LOGS, 'access.log.1.gz'), zlib.gzipSync(day13()));
  fs.writeFileSync(path.join(LOGS, 'access.log'), day14());
  gh.counts = { 'v1.0.0': [12, 4], 'v1.0.1': [6, 2] }; gh.pulls = '1,300';
  const { state, page } = await run('2026-12-14T23:30:00+02:00');
  eq(state.days['2026-12-13'].views, 5, 'Dec 13 unchanged');
  eq(state.days['2026-12-14'].views, 4, 'Dec 14');
  eq(state.days['2026-12-14'].referrers, { 'news.ycombinator.com': 1 }, 'referrer');
  eq(state.downloads['2026-12-14'].total - state.downloads['2026-12-13'].total, 6, 'downloads that day');
  ok(page.includes('<title>הורדות מ-GitHub ליום') || page.includes('12-14: 6'), 'daily bar for Dec 14');
});

await test('day three: days rotated out keep their totals; a partly rotated day is not shrunk', async () => {
  fs.rmSync(path.join(LOGS, 'access.log.1.gz'));
  fs.writeFileSync(path.join(LOGS, 'access.log.1.gz'), zlib.gzipSync(day14(2)));       // only the end of Dec 14 is left
  fs.writeFileSync(path.join(LOGS, 'access.log'), line('203.0.113.30', '15/Dec/2026:09:00:00', 'GET /', 200, '-', CHROME) + '\n');
  const { state } = await run('2026-12-15T12:00:00+02:00');
  eq(state.days['2026-12-13'].views, 5, 'Dec 13 kept');
  eq(state.days['2026-12-14'].views, 4, 'Dec 14 kept whole');
  eq(state.days['2026-12-15'].views, 1, 'Dec 15 so far');
});

await test('GitHub down: the page says so and the last numbers stay', async () => {
  gh.mode = 'down';
  const { state, page, err } = await run('2026-12-15T13:00:00+02:00');
  gh.mode = 'ok';
  ok(page.includes('לא עודכן היום'), 'warning on the page');
  ok(/GitHub releases/.test(err), 'logged');
  eq(state.downloads['2026-12-14'].total, 24, 'yesterday kept');
  ok(page.includes('24'), 'last total still shown');
});

await test('--no-network asks nobody', async () => {
  const before = gh.requests.length;
  await run('2026-12-15T14:00:00+02:00', ['--no-network']);
  eq(gh.requests.length, before, 'no requests');
});

await test('a broken state file starts over instead of failing', async () => {
  fs.writeFileSync(path.join(STATE, 'state.json'), '{not json');
  const { state } = await run('2026-12-15T15:00:00+02:00', ['--no-network']);
  eq(state.version, 1, 'fresh state');
});

await test('nginx site edit: include only in the HTTPS block, idempotent, removable', async () => {
  const conf = fs.readFileSync(path.join(ROOT, 'site/deploy/nginx-witbox.conf'), 'utf8').replace(/^\s*include \/etc\/nginx\/snippets\/witbox-stats\.conf;[^\n]*\n/m, '');
  const file = path.join(TMP, 'site.conf'); fs.writeFileSync(file, conf);
  const ed = (...a) => spawnSync(PY, ['-I', '-B', EDIT, file, ...a], { encoding: 'utf8' });
  eq(ed().status, 0, 'first edit');
  const once = fs.readFileSync(file, 'utf8');
  eq(once.split('witbox-stats.conf;').length - 1, 1, 'one include');
  const https = once.indexOf('listen 443'), inc = once.indexOf('witbox-stats.conf;'), plain = once.indexOf('listen 80;');
  ok(inc < https && inc < plain, 'include sits in the first (HTTPS) block');
  ok(ed().stdout.includes('already up to date'), 'second run changes nothing');
  eq(ed('--remove').status, 0, 'remove');
  eq(fs.readFileSync(file, 'utf8'), conf, 'back to the original');
  fs.writeFileSync(file, 'server {\n    listen 80;\n    server_name witbox.avitwil.io;\n}\n');
  eq(ed().status, 2, 'no HTTPS block: refused');
});

ghServer.close();
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed${fail ? ': ' + failed.join('; ') : ''}`);
process.exit(fail ? 1 : 0);
