#!/usr/bin/env node
// `witbox setup` — the setup wizard in the terminal. The same sections as the web wizard (web/setup.js) and the same
// API (server/setup.mjs and the providers API), reached over the server's own unix socket, so both always agree.
//   witbox setup              the checklist; pick a section, or finish
//   witbox setup model        providers: a subscription sign-in (link, code, QR), an API key (typed hidden), a local
//                             server; the main bot's model; the helper models
//   witbox setup network      the private network: state, the sign-in link, HTTPS
//   witbox setup computer     the bots' computer: state, build, limits
//   witbox setup language     interface language and your name
//   witbox setup url          the link of the web wizard (a fresh install), or WitBox's address
// Every section can be run again; it shows the current value, and Enter keeps it.
// Without a terminal (a pipe, a script) every question reads one line from standard input: the number or the name of
// a choice, a value, or an empty line for the default. Secrets are never echoed and never written to any output.
import http from 'node:http';
import path from 'node:path';
import { qrMatrix } from '../web/qr.mjs';

const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf('--' + k); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const SOCK = opt('socket') || path.join(process.env.WITBOX_DATA || path.resolve(import.meta.dirname, '..', 'data'), 'server.sock');
const SECTION = argv[0] || 'all';
const TTY = !!process.stdin.isTTY && !!process.stdout.isTTY;
const out = (s = '') => process.stdout.write(s + '\n');
const C = TTY && process.env.TERM !== 'dumb' && !process.env.NO_COLOR;
const sty = (n) => (s) => (C ? `\x1b[${n}m${s}\x1b[0m` : String(s));
const bold = sty(1), dim = sty(2), green = sty(32), yellow = sty(33), red = sty(31), cyan = sty(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the server
function call(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const r = http.request({ socketPath: SOCK, method, path: '/api' + p, headers: { 'X-CB': '1', ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) }, timeout: 120000 }, (res) => {
      const ch = []; res.on('data', (c) => ch.push(c)); res.on('end', () => { let j = {}; try { j = JSON.parse(Buffer.concat(ch).toString()); } catch {} if (res.statusCode >= 400) reject(new Error(j.error || 'HTTP ' + res.statusCode)); else resolve(j); });
    });
    r.on('error', (e) => reject(e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? new Error('The WitBox server is not running (no answer on ' + SOCK + '). Start it: witbox start') : e));
    r.on('timeout', () => r.destroy(new Error('the server did not answer in time')));
    r.end(data || undefined);
  });
}
const get = (p) => call('GET', p), post = (p, b = {}) => call('POST', p, b), patch = (p, b) => call('PATCH', p, b);

// ---- prompts: a select with the arrow keys, text, hidden text, yes/no, a spinner. No dependencies.
class Cancel extends Error {}
let keyWait = null, lineBuf = '', lineWait = null, ended = false;
const keys = [];
if (TTY) {
  process.stdin.setRawMode(true); process.stdin.setEncoding('utf8'); process.stdin.resume();
  process.stdin.on('data', (d) => { for (const k of split(d)) { if (k === '\x03') { cleanup(); out(); process.exit(130); } if (keyWait) { const f = keyWait; keyWait = null; f(k); } else keys.push(k); } });
} else {
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { lineBuf += d; pump(); }); process.stdin.on('end', () => { ended = true; pump(); });
}
function pump() { if (!lineWait) return; const i = lineBuf.indexOf('\n'); if (i >= 0) { const l = lineBuf.slice(0, i).replace(/\r$/, ''); lineBuf = lineBuf.slice(i + 1); const f = lineWait; lineWait = null; f(l); } else if (ended) { const l = lineBuf; lineBuf = ''; const f = lineWait; lineWait = null; f(l || null); } }
const readLine = () => new Promise((r) => { lineWait = r; pump(); });
// one key press per item; an escape sequence (an arrow) stays whole, pasted text comes apart into its characters
function split(d) { const o = []; for (let i = 0; i < d.length;) { if (d[i] === '\x1b' && d[i + 1] === '[') { let j = i + 2; while (j < d.length && !/[A-Za-z~]/.test(d[j])) j++; o.push(d.slice(i, j + 1)); i = j + 1; } else { const cp = String.fromCodePoint(d.codePointAt(i)); o.push(cp); i += cp.length; } } return o; }
const key = () => (keys.length ? Promise.resolve(keys.shift()) : new Promise((r) => { keyWait = r; }));
const cleanup = () => { if (TTY) { try { process.stdin.setRawMode(false); } catch {} process.stdout.write('\x1b[?25h'); } };
process.on('exit', cleanup);

/** items: [{label, hint?, value}] → the value; null when cancelled (q / Esc). initial: the value to start on. */
async function select(title, items, { initial, cancel = true } = {}) {
  let at = Math.max(0, items.findIndex((x) => x.value === initial));
  if (!TTY) {
    out(title); items.forEach((x, i) => out(`  ${i + 1}) ${x.label}${x.hint ? '  — ' + x.hint : ''}${i === at && initial !== undefined ? '  [current]' : ''}`));
    process.stdout.write(`Choose 1-${items.length}${initial !== undefined ? ' (Enter keeps the current)' : ''}: `);
    const l = await readLine(); out();
    if (l == null || l.trim() === '') return initial !== undefined ? items[at].value : cancel ? null : items[0].value;
    const t = l.trim().toLowerCase(), n = Number(t);
    const hit = Number.isInteger(n) && n >= 1 && n <= items.length ? items[n - 1] : items.find((x) => String(x.value).toLowerCase() === t) || items.find((x) => x.label.toLowerCase().startsWith(t));
    return hit ? hit.value : cancel ? null : items[at].value;
  }
  const rows = Math.min(items.length, Math.max(5, (process.stdout.rows || 24) - 6));
  let top = 0, drawn = 0;
  const draw = () => {
    if (at < top) top = at; if (at >= top + rows) top = at - rows + 1;
    let s = drawn ? `\x1b[${drawn}A` : '';
    s += `\x1b[2K${bold(title)}\n`;
    for (let i = top; i < top + rows; i++) { const x = items[i]; s += `\x1b[2K${i === at ? cyan('❯ ') + bold(x.label) : '  ' + x.label}${x.hint ? dim('  ' + x.hint) : ''}\n`; }
    s += `\x1b[2K${dim(`↑↓ move · Enter choose${cancel ? ' · q back' : ''}${items.length > rows ? ` · ${at + 1}/${items.length}` : ''}`)}\n`;
    drawn = rows + 2; process.stdout.write('\x1b[?25l' + s);
  };
  for (;;) {
    draw(); const k = await key();
    if (k === '\x1b[A' || k === 'k') at = (at - 1 + items.length) % items.length;
    else if (k === '\x1b[B' || k === 'j') at = (at + 1) % items.length;
    else if (k === '\r' || k === '\n') { process.stdout.write(`\x1b[${drawn}A\x1b[J${bold(title)} ${cyan(items[at].label)}\n\x1b[?25h`); return items[at].value; }
    else if (cancel && (k === 'q' || k === '\x1b')) { process.stdout.write(`\x1b[${drawn}A\x1b[J\x1b[?25h`); return null; }
    else if (/^[1-9]$/.test(k) && Number(k) <= items.length) at = Number(k) - 1;
  }
}
/** A line of text. hidden: nothing typed is shown (a dot per character), and nothing of it is ever printed. */
async function text(label, { def = '', hidden = false } = {}) {
  process.stdout.write(`${bold(label)}${def && !hidden ? dim(` [${def}]`) : ''}: `);
  if (!TTY) { const l = await readLine(); out(hidden && l ? '(hidden)' : ''); return l == null || l === '' ? def : l.trim(); }
  let v = '';
  for (;;) {
    const k = await key();
    if (k === '\r' || k === '\n') { out(); return v === '' ? def : v.trim(); }
    if (k === '\x1b') { out(); throw new Cancel(); }
    if (k === '\x7f' || k === '\b') { if (v) { v = [...v].slice(0, -1).join(''); process.stdout.write('\b \b'); } continue; }
    if (k === '\x15') { process.stdout.write('\b \b'.repeat([...v].length)); v = ''; continue; } // Ctrl-U
    if (k.length > 1 && k[0] === '\x1b') continue;
    if (k < ' ') continue;
    v += k; process.stdout.write(hidden ? '•' : k);
  }
}
const secret = (label) => text(label, { hidden: true });
async function confirm(label, def = true) {
  process.stdout.write(`${bold(label)} ${dim(def ? '[Y/n]' : '[y/N]')} `);
  if (!TTY) { const l = await readLine(); out(); return l == null || l.trim() === '' ? def : /^y/i.test(l.trim()); }
  for (;;) { const k = (await key()).toLowerCase(); if (k === '\r' || k === '\n') { out(def ? 'yes' : 'no'); return def; } if (k === 'y') { out('yes'); return true; } if (k === 'n' || k === '\x1b') { out('no'); return false; } }
}
function spinner(label) {
  if (!TTY) { out(label + '…'); return { set() {}, stop(s) { if (s) out(s); } }; }
  const F = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'; let i = 0, t = label;
  const paint = () => process.stdout.write(`\r\x1b[2K${cyan(F[i++ % F.length])} ${t}`);
  const iv = setInterval(paint, 90); paint(); process.stdout.write('\x1b[?25l');
  return { set(s) { t = s; }, stop(s) { clearInterval(iv); process.stdout.write('\r\x1b[2K\x1b[?25h' + (s ? s + '\n' : '')); } };
}
/** Poll fn() every 2 s under a spinner until it returns something; any key stops the waiting (→ null). */
async function waitFor(label, fn, { ms = 15 * 60000 } = {}) {
  if (!TTY) { const v = await fn(); if (v) return v; out(label + ' (not waiting without a terminal; run this section again to see the state)'); return null; }
  const sp = spinner(label + dim('  (any key: stop waiting)')); const end = Date.now() + ms; let stop = false;
  keys.length = 0; keyWait = () => { stop = true; };
  try { while (!stop && Date.now() < end) { const v = await fn(sp); if (v) { sp.stop(); return v; } for (let i = 0; i < 20 && !stop; i++) await sleep(100); } sp.stop(); return null; } finally { if (!stop) keyWait = null; }
}
function qr(url) {
  const m = TTY && process.env.TERM !== 'dumb' ? qrMatrix(url) : null; if (!m) return;
  const q = 2, on = (x, y) => y >= 0 && y < m.length && x >= 0 && x < m.length && m[y][x];
  for (let y = -q; y < m.length + q; y += 2) { let l = '  \x1b[30;47m'; for (let x = -q; x < m.length + q; x++) { const a = on(x, y), b = on(x, y + 1); l += a && b ? '█' : a ? '▀' : b ? '▄' : ' '; } out(l + '\x1b[0m'); }
  out();
}
const okLine = (s) => out(green('✓ ') + s), warnLine = (s) => out(yellow('! ') + s), badLine = (s) => out(red('✗ ') + s);
const head = (s) => out('\n' + bold(cyan('── ' + s + ' ')) + dim('─'.repeat(Math.max(4, 56 - s.length))));
const row = (k, v) => out('  ' + dim((k + ':').padEnd(18)) + v);

// ---- sections
const NAMES = { profile: 'Language and name', network: 'Network', providers: 'Model providers', computer: "The bots' computer", apps: 'The apps' };
const MARK = { done: green('✓'), running: cyan('…'), skipped: dim('–'), todo: yellow('○') };
const modelName = (v, id) => (id === 'auto' ? 'Automatic (Claude picks per task)' : (v.models.find((m) => m.id === id) || {}).name || id || 'not chosen');
function summary(v) {
  const n = v.net, c = v.computer, p = v.providers;
  return {
    profile: `${v.language === 'he' ? 'Hebrew' : 'English'}${v.userName ? ' · ' + v.userName : ''}`,
    network: n.mode === 'builtin' ? `built in — ${{ running: 'connected' + (n.httpsReady ? '' : ', HTTPS not on yet'), 'needs-login': 'waiting for sign-in', starting: n.waitingApproval ? 'waiting for approval' : 'connecting', error: 'problem' }[n.state] || n.state}` : `system Tailscale — ${v.system.state === 'running' ? 'connected' : v.system.installed ? 'not connected' : 'not installed'}`,
    providers: p.working ? `${[p.claude.loggedIn ? 'Claude' : null, ...p.connections.filter((x) => x.status === 'ok').map((x) => x.label)].filter(Boolean).join(', ')} · model: ${modelName(v, p.defaultModel)}` : 'none connected',
    computer: c.choice === 'none' ? 'none' : `${c.choice === 'vm' ? 'virtual machine' : 'containers'} — ${c.ready ? 'ready' : c.build.state === 'running' ? `building ${c.build.pct}%` : c.build.state === 'failed' ? 'build failed' : 'not built'}`,
    apps: v.url || 'address not known yet',
  };
}
function checklist(v) {
  const s = summary(v);
  out('\n' + bold('WitBox setup') + dim(`   WitBox ${v.version}${v.pending ? ' · not finished yet' : ''}`) + '\n');
  for (const id of Object.keys(NAMES)) out(`  ${MARK[v.steps[id]]} ${NAMES[id].padEnd(20)} ${dim(s[id])}`);
  out();
}

async function language() {
  const v = await get('/setup'); head('Language and name');
  const lang = await select('Interface language', [{ label: 'עברית (Hebrew)', value: 'he' }, { label: 'English', value: 'en' }], { initial: v.language, cancel: false });
  const name = await text('Your first name (how the bots call you)', { def: v.userName });
  await post('/setup/profile', { language: lang, userName: name });
  okLine(`saved: ${lang === 'he' ? 'Hebrew' : 'English'}${name ? ', ' + name : ''}`);
}

async function network() {
  let v = await get('/setup'); const ADMIN = 'https://login.tailscale.com/admin/';
  head('Network');
  if (v.net.mode !== 'builtin') {
    row('connection', 'the Tailscale installed on this machine');
    row('state', v.system.state === 'running' ? green('connected') : v.system.installed ? yellow('not connected — run: sudo tailscale up') : red('Tailscale is not installed (https://tailscale.com/download), or run the installer with --net builtin'));
    if (v.system.url) row('open WitBox', v.system.url);
    return;
  }
  row('connection', 'built in (WitBox is its own device on your Tailscale network)');
  let n = v.net;
  if (n.state === 'starting' && !n.waitingApproval) n = (await waitFor('Starting the network', async () => { const x = await get('/net'); return x.state !== 'starting' || x.waitingApproval ? x : null; }, { ms: 30000 })) || await get('/net');
  if (n.state === 'error') { badLine(n.error || 'the built-in network did not start'); if (await confirm('Start it again?', true)) { await post('/net', { action: 'restart' }); okLine('restarted; run this again in a few seconds'); } return; }
  if (n.state === 'needs-login') {
    if (!n.authUrl) { warnLine('The sign-in link is not ready yet. Run this again in a few seconds.'); return; }
    out('\nOpen this link on any device and sign in to YOUR Tailscale account (a free one is enough):\n\n  ' + n.authUrl + '\n'); qr(n.authUrl);
    out(dim('Whoever opens this link decides which network the server joins: do not share it.'));
    n = (await waitFor('Waiting for the sign-in', async () => { const x = await get('/net'); return x.state === 'running' ? x : null; })) || await get('/net');
    if (n.state !== 'running') { warnLine('Not signed in yet. The link stays valid; run this again to check.'); return; }
  }
  if (n.waitingApproval) { warnLine(`Your network asks for approval of new devices: approve this one at ${ADMIN}machines , then run this again.`); return; }
  if (n.state !== 'running') { row('state', n.state); return; }
  okLine('connected as ' + (n.dnsName || n.hostname)); row('addresses', (n.tailnetIPs || []).join(', '));
  if (!n.httpsReady) {
    out(`\n${bold('One switch in Tailscale, once:')} open ${ADMIN}dns , turn on MagicDNS and press "Enable HTTPS".\nBrowsers need it for the microphone and notifications, and the apps need it to connect.`);
    n = (await waitFor('Waiting until HTTPS is on (WitBox notices by itself)', async () => { const x = await get('/net'); return x.httpsReady ? x : null; })) || await get('/net');
  }
  if (n.httpsReady) okLine('HTTPS is ready'); else warnLine('HTTPS is not on yet');
  row('open WitBox', n.url || '(after HTTPS is on)');
  if (n.keyExpiry) row('key expires', n.keyExpiry.slice(0, 10) + dim(`  — to keep the server connected: ${ADMIN}machines → this machine → Disable key expiry`));
}

async function signIn(start, state, sendCode, label) { // a subscription sign-in: the link (and code) out, the result in
  let l; const sp = spinner('Asking for a sign-in link'); try { l = await start(); } catch (e) { sp.stop(); badLine(e.message); return false; } sp.stop();
  if (l.state === 'done') { okLine(label + ': signed in'); return true; }
  out('\nOpen this link, on this computer or on your phone, and sign in:\n\n  ' + l.url + '\n'); qr(l.url);
  if (l.code) out(`Type this code there:  ${bold(l.code)}\n`);
  if (l.needsCode) { const c = await secret('The page will show a code. Paste it here (it is not shown)'); if (!c) { warnLine('no code given; the sign-in was left waiting'); return false; } await sendCode(c); }
  const r = await waitFor('Waiting for the sign-in to finish', async () => { const x = await state(); return x.state === 'waiting' ? null : x; }, { ms: 10 * 60000 });
  if (!r) { warnLine('still waiting; run this section again to see the result'); return false; }
  if (r.state === 'done') { okLine(label + ': signed in'); return true; }
  badLine(`${label}: the sign-in was not completed${r.error ? ' — ' + r.error : r.state === 'expired' ? ' (it timed out)' : ''}`); return false;
}
async function addProvider(pv) {
  const KIND = { apikey: 'API key', local: 'local', custom: 'any compatible server', subscription: 'subscription' };
  const items = pv.catalog.filter((p) => !p.subscription?.soon).map((p) => ({ label: p.name, hint: p.kinds.map((k) => KIND[k] || k).join(' / ') + (p.subscription && !p.subscription.installed ? ' — its program is not installed' : ''), value: p.id }));
  items.push({ label: 'Find local servers (Ollama, LM Studio)', hint: 'looks on this machine', value: '#detect' });
  const id = await select('Which provider?', items); if (!id) return;
  if (id === '#detect') {
    const sp = spinner('Looking for local model servers'); const d = await post('/providers/detect-local').catch((e) => ({ found: [], error: e.message })); sp.stop();
    if (!d.found?.length) { warnLine('No local server answered (Ollama on 11434, LM Studio on 1234).'); return; }
    const f = await select('Found', d.found.map((x, i) => ({ label: `${x.provider} at ${x.baseUrl}`, hint: `${x.models.length} models`, value: i }))); if (f == null) return;
    return create({ provider: d.found[f].provider, kind: 'local', baseUrl: d.found[f].baseUrl });
  }
  const p = pv.catalog.find((x) => x.id === id), kind = p.kinds.length > 1 ? await select('How?', p.kinds.map((k) => ({ label: KIND[k] || k, value: k }))) : p.kinds[0]; if (!kind) return;
  if (kind === 'subscription') {
    const s = p.subscription || {};
    if (!s.installed) { badLine(`${s.app || p.name} is not installed on this server.${s.installHint?.command ? ' Install it:  ' + s.installHint.command : ''}`); return; }
    if (s.experimental) { warnLine(`${p.name} is experimental: the vendor has suspended accounts over third-party use of this sign-in. The safe route is an API key.`); if (!await confirm('Connect it anyway?', false)) return; }
    let c; try { c = await post('/providers', { provider: id, kind, ...(s.experimental ? { acceptRisk: true } : {}) }); } catch (e) { badLine(e.message); return; }
    if (c.status === 'ok') { okLine(`${c.label}: already signed in, ${c.models.length} models`); return; }
    if (c.sandboxed === false) warnLine(`${s.app || p.name} will run without its sandbox on this server (bubblewrap is missing or blocked).`);
    await signIn(() => post(`/providers/${c.id}/login`), () => get(`/providers/${c.id}/login`), (code) => post(`/providers/${c.id}/login/code`, { code }), c.label);
    return;
  }
  const body = { provider: id, kind };
  if (kind === 'custom' || kind === 'local') {
    body.baseUrl = await text('Base URL', { def: p.baseUrl || (kind === 'local' ? 'http://127.0.0.1:11434/v1' : '') }); if (!body.baseUrl) return;
    if (kind === 'custom') { body.apiMode = await select('Which API does it speak?', [{ label: 'OpenAI Chat Completions', value: 'chat' }, { label: 'OpenAI Responses', value: 'responses' }, { label: 'Anthropic Messages', value: 'anthropic' }], { initial: 'chat', cancel: false }); body.label = await text('A name for it', { def: 'Custom' }); }
  }
  if (kind === 'apikey' || kind === 'custom') {
    if (p.keyUrl) out(dim('Get a key at ' + p.keyUrl));
    const k = await secret(kind === 'custom' ? 'API key (not shown; Enter for none)' : 'API key (typed hidden, stored encrypted on the server)');
    if (k) body.apiKey = k; else if (kind === 'apikey') { warnLine('no key given'); return; }
  }
  return create(body);
}
async function create(body) {
  const sp = spinner('Connecting and listing the models');
  try { const c = await post('/providers', body); sp.stop(); okLine(`${c.label}: connected, ${c.models.length} models (${c.models.filter((m) => m.enabled).length} enabled)`); return c; }
  catch (e) { sp.stop(); badLine(e.message); return null; }
}
async function pickModel(v, title, { auto, current } = {}) {
  const claude = v.providers.claude.loggedIn;
  const ms = v.models.filter((m) => m.toolTier !== 'chat' && (m.provider !== 'Claude' || claude));
  if (!ms.length) { warnLine('No model is available yet: connect a provider first.'); return undefined; }
  return select(title, [...(auto ? [{ label: auto, value: 'auto' }] : []), ...ms.map((m) => ({ label: m.name, hint: m.provider + (m.toolTier && m.toolTier !== 'full' ? ` · ${m.toolTier} tools` : ''), value: m.id }))], { initial: current });
}
async function model() {
  for (;;) {
    const [v, pv] = await Promise.all([get('/setup'), get('/providers')]);
    head('Model providers');
    row('Claude', pv.claude?.loggedIn ? green('signed in') + (pv.claude.email ? ' ' + dim(pv.claude.email) : '') + (pv.claude.daysLeft != null ? dim(` · ${pv.claude.daysLeft} days left`) : '') : dim('not signed in'));
    for (const c of pv.connections) row(c.label, (c.status === 'ok' ? green('connected') : c.status === 'needs-login' ? yellow('sign-in needed') : red(c.status)) + dim(` · ${c.kind} · ${c.models.filter((m) => m.enabled).length}/${c.models.length} models`) + (c.error ? ' ' + red(c.error) : ''));
    row("main bot's model", modelName(v, v.providers.defaultModel));
    if (!v.providers.working) warnLine('No working provider yet: the bots cannot answer until one is connected.');
    out();
    const needs = pv.connections.filter((c) => c.kind === 'subscription' && c.status === 'needs-login');
    const a = await select('What next?', [
      { label: 'Add a provider', hint: 'subscription, API key or local model', value: 'add' },
      { label: pv.claude?.loggedIn ? 'Sign in to Claude again' : 'Sign in to Claude', hint: 'your Claude subscription', value: 'claude' },
      ...needs.map((c) => ({ label: 'Sign in to ' + c.label, value: 'login:' + c.id })),
      { label: "Choose the main bot's model", hint: modelName(v, v.providers.defaultModel), value: 'model' },
      { label: 'Helper models', hint: 'small background jobs', value: 'aux' },
      ...(pv.connections.length ? [{ label: 'Remove a provider', value: 'remove' }] : []),
      { label: 'Done', value: 'back' }], { initial: v.providers.working ? (v.providers.modelOk ? 'back' : 'model') : 'add' });
    if (!a || a === 'back') return;
    if (a === 'add') await addProvider(pv);
    else if (a === 'claude') await signIn(() => post('/claude/login'), () => get('/claude/login'), (code) => post('/claude/login/code', { code }), 'Claude');
    else if (a.startsWith('login:')) { const c = pv.connections.find((x) => x.id === a.slice(6)); await signIn(() => post(`/providers/${c.id}/login`), () => get(`/providers/${c.id}/login`), (code) => post(`/providers/${c.id}/login/code`, { code }), c.label); }
    else if (a === 'model') { const m = await pickModel(v, "The main bot's model", { auto: v.providers.claude.loggedIn ? 'Automatic (Claude picks per task)' : null, current: v.providers.defaultModel || undefined }); if (m) { try { await post('/setup/model', { model: m }); okLine("the main bot's model: " + modelName(v, m)); } catch (e) { badLine(e.message); } } }
    else if (a === 'aux') {
      const ROLES = { classify: 'Sorting requests', memory: 'Memory', draft: 'Drafting bots and routines', learn: 'Learning', routine: 'Routine checks' };
      const r = await select('Which job?', Object.entries(ROLES).map(([k, l]) => ({ label: l, hint: pv.aux?.[k] ? modelName(v, pv.aux[k]) : 'automatic', value: k }))); if (!r) continue;
      const ms = v.models.filter((m) => m.provider !== 'Claude' || v.providers.claude.loggedIn);
      const m = await select(ROLES[r], [{ label: 'Automatic (the cheapest that fits)', value: '' }, ...ms.map((x) => ({ label: x.name, hint: x.provider, value: x.id }))], { initial: pv.aux?.[r] || '' });
      if (m != null) { try { await patch('/providers/aux', { [r]: m || null }); okLine(`${ROLES[r]}: ${m ? modelName(v, m) : 'automatic'}`); } catch (e) { badLine(e.message); } }
    } else if (a === 'remove') {
      const id = await select('Remove which?', pv.connections.map((c) => ({ label: c.label, hint: c.kind, value: c.id }))); if (!id) continue;
      if (await confirm('Remove it? Bots on its models go back to the default model.', false)) { try { await call('DELETE', '/providers/' + id); okLine('removed'); } catch (e) { badLine(e.message); } }
    }
    if (!TTY && ended && !lineBuf) return; // a script ran out of answers
  }
}

async function computer() {
  let v = await get('/setup'), c = v.computer; head("The bots' computer");
  row('kind', { vm: 'one shared virtual machine (QEMU/KVM)', containers: 'a small container per bot (podman)', none: 'none' }[c.choice]);
  if (c.choice === 'none') { out(dim('  The bots chat, remember and use connectors, but do not browse or run programs.\n  To add a computer: run the installer again with --pc vm or --pc containers.')); return; }
  row('state', c.ready ? green('ready') : c.build.state === 'running' ? cyan(`building — ${c.build.pct}%`) : c.build.state === 'failed' ? red('the build failed: ' + (c.build.error || '')) : yellow('not built yet') + (c.problem ? dim('  ' + c.problem) : ''));
  row(c.perBot ? 'limits per bot' : 'size', `${c.cpus} CPU cores, ${c.memGb} GB memory` + dim(`   (this machine: ${c.host.cpus} cores, ${c.host.memGb} GB)`));
  if (!c.ready && c.build.state !== 'running') {
    if (!c.canBuild) warnLine(c.why === 'no-kvm' ? 'This machine cannot run a virtual machine (no /dev/kvm). Run the installer again with --pc containers.' : 'It cannot be built here.');
    else if (await confirm(`Build it now? (${c.choice === 'vm' ? '20-40 minutes' : 'a few minutes'}, in the background; WitBox works meanwhile)`, true)) { try { c = (await post('/setup/computer/build')).computer; } catch (e) { badLine(e.message); } }
  }
  if (c.build.state === 'running') {
    const bar = (p) => '[' + '█'.repeat(Math.round(p / 4)) + '░'.repeat(25 - Math.round(p / 4)) + `] ${String(p).padStart(3)}%`;
    const r = await waitFor('Building', async (sp) => { const x = (await get('/setup')).computer; sp?.set(`${bar(x.build.pct)}  ${dim((x.build.line || '').slice(0, 50))}${dim('  (any key: stop watching — the build goes on)')}`); return x.build.state !== 'running' ? x : null; }, { ms: 90 * 60000 });
    if (r) { if (r.ready) okLine("the bots' computer is ready"); else badLine('the build failed: ' + (r.build.error || 'see data/pc-build.log')); } else out(dim('  The build continues in the background. See it again: witbox setup computer'));
  }
  if (TTY ? await confirm('Change the CPU / memory limits?', false) : false) {
    const cpus = Number(await text('CPU cores', { def: String(c.cpus) })), memGb = Number(await text('Memory (GB)', { def: String(c.memGb) }));
    try { await post('/setup/computer', { cpus, memGb }); okLine(`saved: ${cpus} cores, ${memGb} GB (takes effect the next time the server starts: witbox restart)`); } catch (e) { badLine(e.message); }
  }
}

async function url() {
  const v = await get('/setup');
  if (v.localUrl) { out('The setup wizard, in a browser on this machine (the link is a key: do not share it):\n\n  ' + v.localUrl + '\n'); return; }
  out(v.url ? v.url : '(the network is not connected yet — witbox setup network)');
}

async function finish(v) {
  if (!v.providers.working) { badLine('Connect at least one model provider first (witbox setup model): without one the bots cannot answer.'); return false; }
  const r = await post('/setup/finish');
  okLine(`Setup is finished.${r.mainBot ? ' Your main bot: ' + r.mainBot.name + '.' : ''}`);
  out(r.url ? `\nOpen WitBox from a device on your Tailscale network:\n\n  ${bold(r.url)}\n` : '\nThe network is not connected yet: witbox setup network, then: witbox url');
  if (r.url) qr(r.url);
  return true;
}

async function all() {
  for (;;) {
    const v = await get('/setup'); checklist(v);
    const next = Object.keys(NAMES).find((id) => v.steps[id] === 'todo');
    const a = await select('Open a section', [
      { label: 'Language and name', value: 'profile' }, { label: 'Network', value: 'network' }, { label: 'Model providers', value: 'providers' }, { label: "The bots' computer", value: 'computer' }, { label: 'The apps', value: 'apps' },
      ...(v.pending ? [{ label: 'Finish setup', hint: 'creates your main bot and opens WitBox', value: 'finish' }] : []), { label: 'Quit', value: 'quit' }], { initial: next || (v.pending ? 'finish' : 'quit') });
    if (!a || a === 'quit') return;
    if (a === 'profile') await language(); else if (a === 'network') await network(); else if (a === 'providers') await model(); else if (a === 'computer') await computer();
    else if (a === 'apps') { head('The apps'); out(v.url ? `  Open WitBox on your phone (first install the Tailscale app there and sign in to the same account):\n\n  ${v.url}\n` : '  The address appears once the network is connected.'); if (v.url) qr(v.url); out(`  The apps on this server${v.url ? '' : ' (their links appear once the network is connected)'}:\n${v.apps.files.map((f) => '    ' + (v.url ? v.url + '/downloads/' + f : f)).join('\n')}\n  All downloads and guides: ${v.apps.site}`); await post('/setup/step', { id: 'apps', state: 'done' }); }
    else if (a === 'finish' && await finish(v)) return;
    if (!TTY && ended && !lineBuf) return;
  }
}

const RUN = { all, model, providers: model, network, computer, language, profile: language, url };
try {
  const HELP = SECTION === '-h' || SECTION === '--help';
  if (HELP || !RUN[SECTION]) { out('usage: witbox setup [model|network|computer|language|url]'); process.exitCode = HELP ? 0 : 2; }
  else await RUN[SECTION]();
} catch (e) { if (!(e instanceof Cancel)) { badLine(e.message); process.exitCode = 1; } }
cleanup(); process.exit();
