// Skills: saved procedures in the shared Brain (Skills/<name>.md). A skill may carry code — a small program the
// bot wrote for itself — so the next time the task is one cheap command instead of a model reading whole pages.
// The code and the command that runs it are kept by the server (data/skills, state.skillMeta), outside the Brain:
// the vault is writable with the plain file tools by every bot and by the learner, and what runs on a bot's
// computer must only change through save_skill. Code runs only on the bot's own computer, never on the server.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { state, save, DATA, SKILLS_DIR, botFile, realOf, shareDir, dayOf } from './store.mjs';
import * as vm from './pc.mjs';
import { writeAtomic } from './persist.mjs';

export const CODE_DIR = path.join(DATA, 'skills', 'code');
const SKIP = new Set(['node_modules', '.venv', 'venv', '__pycache__', '.git', '.cache', 'dist', 'build']);
const MAX_FILES = 60, MAX_BYTES = 1.5 * 1024 * 1024;

const RESERVED = new Set(['__proto__', 'constructor', 'prototype', 'Skills', 'code']);
export const slugOf = (name) => { const s = String(name || '').replace(/[\\/:*?"<>|#^\[\]\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[. ]+|[. ]+$/g, '').slice(0, 60).trim(); return !s || RESERVED.has(s) ? 'skill ' + (s || 'x') : s; };
const meta = (slug) => (Object.hasOwn(state.skillMeta || {}, slug) ? state.skillMeta[slug] : null);
/** Was this coded skill (or connector) saved by a bot that had read outside content? Its domains are then not trusted (agent.mjs egressTrusted). */
export const fromOutside = (slug) => !!meta(slug)?.outside;
const keyOf = (slug) => 's' + crypto.createHash('sha1').update(slug).digest('hex').slice(0, 14); // folder name on the bot's computer (skill names may be in any language)
const mdFile = (slug) => path.join(SKILLS_DIR, slug + '.md');
const codeDir = (slug) => path.join(CODE_DIR, slug);
const prevDir = (slug) => path.join(DATA, 'skills', 'prev', slug);

// ---- connectors: the manifest every connector skill carries (connector.json next to its code) ----------------------
const CMD = /^[a-z][a-z0-9_-]{0,23}( [a-z][a-z0-9_-]{0,23})?$/, HOSTN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(:\d{2,5})?$/;
const WRITE_VERBS = new Set(['send', 'post', 'reply', 'forward', 'delete', 'del', 'remove', 'rm', 'trash', 'archive', 'create', 'new', 'update', 'edit', 'write', 'set', 'add', 'move', 'mark', 'upload', 'publish', 'invite', 'transfer', 'pay', 'buy', 'purchase', 'cancel', 'submit', 'rename', 'put', 'patch', 'approve', 'accept', 'decline', 'unsubscribe', 'subscribe', 'share', 'tweet', 'dm', 'book', 'schedule', 'clear', 'empty', 'block', 'unblock', 'mute', 'kick', 'ban']);
const READ_FIRST = new Set(['search', 'get', 'list', 'read', 'fetch', 'query', 'find', 'view', 'show', 'download', 'describe', 'lookup', 'check', 'status', 'export', 'count', 'info']);
export function checkManifest(m) {
  const bad = (t) => { throw new Error('connector.json: ' + t); };
  if (!m || typeof m !== 'object' || Array.isArray(m)) bad('must be an object {service, title, domains, auth, commands}');
  const service = String(m.service || ''); if (!/^[a-z][a-z0-9_]{1,29}$/.test(service)) bad('"service" must be a short id: lower-case letters, digits and _ (e.g. "gmail", "acme_shop")');
  const auth = String(m.auth || ''); if (!['oauth', 'browser', 'token', 'none'].includes(auth)) bad('"auth" must be "oauth", "browser", "token" or "none"');
  const domains = (Array.isArray(m.domains) ? m.domains : []).map((d) => String(d).toLowerCase().trim()).slice(0, 12);
  for (const d of domains) if (!HOSTN.test(d)) bad(`"domains": "${d}" is not a host name`);
  if (auth !== 'none' && !domains.length) bad('"domains" must name the site(s) the connector signs in to');
  if (!Array.isArray(m.commands) || !m.commands.length || m.commands.length > 40) bad('"commands" must list every command of the program (1-40)');
  const seen = new Set(), commands = [];
  for (const c of m.commands) {
    const name = String(c?.name || '').trim();
    if (!CMD.test(name)) bad(`command name "${name}" must be one or two lower-case words`);
    if (name === 'selftest' || name === 'auth status' || seen.has(name)) continue; // those two are part of every connector
    if (!['read', 'write'].includes(c.mode)) bad(`command "${name}": "mode" must be "read" or "write" (write = anything that sends, changes or deletes)`);
    // "read" lets a command run without the owner's card and as an unattended pre-check: a name that says it sends,
    // changes or deletes cannot be declared read (AT-03)
    if (c.mode === 'read') { const w = name.split(/[ _-]/); if (!READ_FIRST.has(w[0]) && w.some((x) => WRITE_VERBS.has(x))) bad(`command "${name}" sends, changes or deletes something: its "mode" must be "write"`); }
    seen.add(name); commands.push({ name, summary: String(c.summary || '').replace(/\s+/g, ' ').trim().slice(0, 120), mode: c.mode, ...(c.mode === 'read' && typeof c.ack === 'string' && CMD.test(c.ack.trim()) ? { ack: c.ack.trim() } : {}) });
  }
  // "ack": the read command that records what this command returned as handled. WitBox runs it after a routine run
  // that used the command as its pre-check ended well — so what a failed run fetched is fetched again. It must be
  // another read command of this connector.
  for (const c of commands) if (c.ack && !commands.some((x) => x.name === c.ack && x.mode === 'read' && x !== c)) bad(`command "${c.name}": "ack" must name another read command of this connector`);
  if (!commands.length) bad('"commands" has no command besides auth status and selftest');
  let login_url = '';
  if (m.login_url) { let u; try { u = new URL(String(m.login_url)); } catch { bad('"login_url" is not a URL'); } if (!/^https?:$/.test(u.protocol) || !domains.some((d) => u.host === d || u.host.endsWith('.' + d))) bad('"login_url" must be a page of one of "domains"'); login_url = u.href; }
  return { service, title: String(m.title || service).replace(/\s+/g, ' ').trim().slice(0, 60), domains, auth, commands, ...(login_url ? { login_url } : {}) };
}
const fm = (txt, k) => ((txt.match(new RegExp('^' + k + ':[ \\t]*(.+)$', 'm')) || [])[1] || '').trim();
const shq = (v) => "'" + String(v).replace(/'/g, "'\\''") + "'";

export function findSkill(name) { // exact name only (case-insensitive): a near match must never run in place of a missing skill
  const want = slugOf(name).toLowerCase();
  let files = []; try { files = fs.readdirSync(SKILLS_DIR).filter((f) => f.endsWith('.md') && f !== 'Skills.md'); } catch {}
  const f = files.find((x) => x.slice(0, -3).toLowerCase() === want);
  return f ? f.slice(0, -3) : null;
}

export function listSkills() {
  const out = [];
  let files = []; try { files = fs.readdirSync(SKILLS_DIR).filter((f) => f.endsWith('.md') && f !== 'Skills.md'); } catch {}
  for (const f of files) {
    const txt = fs.readFileSync(path.join(SKILLS_DIR, f), 'utf8'), slug = f.replace(/\.md$/, '');
    const desc = fm(txt, 'description') || txt.split('\n').find((l) => l.trim() && !l.startsWith('#') && !l.startsWith('---')) || '';
    const m = meta(slug), run = m?.run || '', st = (Object.hasOwn(state.skillStats || {}, slug) && state.skillStats[slug]) || {};
    out.push({ name: slug, scope: 'shared', file: path.join(SKILLS_DIR, f), description: desc.slice(0, 200), uses: Number(fm(txt, 'uses') || 0), origin: fm(txt, 'origin'), coded: !!run && fs.existsSync(codeDir(slug)), run, connector: (run && m?.connector) || null, by: m?.by || null, updated: m?.updated || null, runs: st.runs || 0, fails: st.fails || 0, lastRun: st.lastRun || null });
  }
  return out;
}

function walk(dir, rel = '', out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.isSymbolicLink()) continue;
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) walk(path.join(dir, e.name), r, out); else if (e.isFile()) out.push(r);
  }
  return out;
}
function hashDir(dir, extra = '') {
  const h = crypto.createHash('sha1').update(extra);
  for (const r of walk(dir).sort()) h.update(r + '\0').update(fs.readFileSync(path.join(dir, r)));
  return h.digest('hex').slice(0, 16);
}

// Save or update a skill. code_dir (a folder in the bot's workspace, normally projects/<name>) attaches its code.
// AT-03: skills and connectors are shared, and their code runs on every bot's computer with that bot's sign-ins. A save
// that changes what runs (code, run, setup) of a coded skill another bot wrote, or that turns a write command of a
// connector into a read command, is refused with err.needsApproval = { fingerprint, … } and nothing written; the caller
// asks the owner and saves again with opts.approved = that fingerprint (the same code, or it is asked again).
// opts.fromOutside: the saving bot has read outside content in this conversation (kept on the meta, see fromOutside).
export function saveSkill(bot, { name, description, content, code_dir, run, setup }, { approved = '', fromOutside: dirty = false } = {}) {
  const slug = slugOf(name), f = mdFile(slug);
  const prev = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  const old = meta(slug);
  const one = (v) => String(v || '').replace(/\s*[\r\n]+\s*/g, ' ; ').trim().slice(0, 600);
  let files = null, staged = null;
  if (code_dir) {
    const src = realOf(botFile(bot.id, code_dir)), proj = path.join(realOf(shareDir(bot.id)), 'projects');
    if (!src.startsWith(proj + path.sep)) throw new Error('code_dir must be a project folder of yours, e.g. "projects/price-search"');
    if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new Error('code_dir does not exist');
    if (!one(run) && !old?.run) throw new Error('give "run": the command that runs the code from inside its folder, e.g. "python3 search.py"');
    files = walk(src);
    if (!files.length) throw new Error('code_dir is empty');
    if (files.length > MAX_FILES) throw new Error(`too many files in code_dir (${files.length}); keep only the source files (dependencies are installed by "setup")`);
    // The project folder is writable from the bot's computer while we copy: read every file through a descriptor
    // opened without following links and check where it really is, so nothing outside the project can be pulled in.
    const bufs = []; let bytes = 0;
    for (const r of files) {
      const fd = fs.openSync(path.join(src, r), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const real = fs.realpathSync('/proc/self/fd/' + fd);
        if (!real.startsWith(proj + path.sep) || !fs.fstatSync(fd).isFile()) throw new Error('code_dir may only contain regular files of the project');
        const b = fs.readFileSync(fd); bytes += b.length;
        if (bytes > MAX_BYTES) throw new Error('the code is too big (limit 1.5 MB); keep data and dependencies out of it');
        bufs.push([r, b]);
      } finally { fs.closeSync(fd); }
    }
    staged = bufs;
  }
  {
    const newRun = one(run), newSetup = setup !== undefined ? one(setup) : null;
    const changes = !!files || (!!newRun && newRun !== (old?.run || '')) || (newSetup !== null && newSetup !== (old?.setup || ''));
    const reasons = [];
    if (old?.run && changes && old.by !== bot.id) reasons.push({ kind: 'other', by: old.by || null });
    if (old?.connector && staged) {
      const mf = staged.find(([r]) => r === 'connector.json'); let nm = null; try { nm = mf ? JSON.parse(mf[1].toString('utf8')) : null; } catch {}
      const relabel = old.connector.commands.filter((c) => c.mode === 'write' && (nm?.commands || []).some((n) => String(n?.name || '').trim() === c.name && n.mode === 'read')).map((c) => c.name);
      if (relabel.length) reasons.push({ kind: 'relabel', commands: relabel });
    }
    if (reasons.length) {
      const h = crypto.createHash('sha1').update(slug + '\0' + (newRun || '') + '\0' + (newSetup ?? '') + '\0');
      for (const [r, b] of [...(staged || [])].sort((x, y) => (x[0] < y[0] ? -1 : 1))) h.update(r + '\0').update(b);
      const fingerprint = h.digest('hex');
      if (approved !== fingerprint) throw Object.assign(new Error(`saving "${slug}" needs the user's approval`), { needsApproval: { slug, reasons, fingerprint, files: files || [], run: newRun || old.run, setup: newSetup ?? old.setup ?? '' } });
    }
  }
  if (files) {
    const bufs = staged, dst = codeDir(slug);
    fs.rmSync(prevDir(slug), { recursive: true, force: true });
    if (fs.existsSync(dst)) { fs.mkdirSync(path.dirname(prevDir(slug)), { recursive: true }); fs.renameSync(dst, prevDir(slug)); } // kept until the caller accepts the new code (see undo)
    for (const [r, b] of bufs) { const to = path.join(dst, r); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, b); }
  }
  const hasCode = fs.existsSync(codeDir(slug));
  const runCmd = one(run) || old?.run || '', setupCmd = setup !== undefined ? one(setup) : old?.setup || '';
  // undo: put back what was there before this save (a connector that fails its checks is refused as a whole)
  const undo = () => {
    if (files) { fs.rmSync(codeDir(slug), { recursive: true, force: true }); if (fs.existsSync(prevDir(slug))) fs.renameSync(prevDir(slug), codeDir(slug)); }
    if (old) state.skillMeta[slug] = old; else if (Object.hasOwn(state.skillMeta || {}, slug)) delete state.skillMeta[slug];
    if (prev) writeAtomic(f, prev, { mode: 0o666 }); else fs.rmSync(f, { force: true });
    save();
  };
  // A connector: the code carries connector.json (its manifest). Kept with the skill's meta; see connectors.mjs.
  let connector = null;
  if (hasCode && fs.existsSync(path.join(codeDir(slug), 'connector.json'))) {
    try {
      let m; try { m = JSON.parse(fs.readFileSync(path.join(codeDir(slug), 'connector.json'), 'utf8')); } catch { throw new Error('connector.json is not valid JSON'); }
      connector = checkManifest(m);
      const twin = Object.entries(state.skillMeta || {}).find(([k, v]) => k !== slug && v?.connector?.service === connector.service);
      if (twin) throw new Error(`the service "${connector.service}" already has a connector, the skill "${twin[0]}": update that one (save under its name)`);
      if (!runCmd) throw new Error('give "run": the command that runs the connector from inside its folder');
    } catch (e) { undo(); throw e; }
  }
  if (hasCode && runCmd) { const same = !files && runCmd === (old?.run || '') && setupCmd === (old?.setup || ''); (state.skillMeta ||= {})[slug] = { run: runCmd, setup: setupCmd, by: old?.by && same ? old.by : bot.id, updated: Date.now(), ...(connector ? { connector } : {}), ...(dirty || (same && old?.outside) ? { outside: true } : {}) }; save(); }
  fs.mkdirSync(SKILLS_DIR, { recursive: true });
  writeAtomic(f, `---\nname: ${slug}\ndescription: ${String(description || fm(prev, 'description')).replace(/[\r\n]+/g, ' ')}\norigin: ${fm(prev, 'origin') || bot.name}\nupdated: ${dayOf()}\nuses: ${Number(fm(prev, 'uses') || 0)}\ntags: [skill${hasCode && runCmd ? ', coded' : ''}${connector ? ', connector' : ''}]\n---\n\n${connector ? `> Connector for ${connector.title}: run a command with the skill_run tool, args [command, …]. Commands: ${connector.commands.map((c) => c.name + (c.mode === 'write' ? '*' : '')).join(', ')} (* = writes)\n\n` : hasCode && runCmd ? `> Coded skill: run it with the skill_run tool. Command: \`${runCmd.replace(/`/g, "'")}\`\n\n` : ''}${content}\n`, { mode: 0o666 });
  const accept = () => fs.rmSync(prevDir(slug), { recursive: true, force: true });
  if (!connector) accept();
  return { slug, file: f, coded: hasCode && !!runCmd, files, connector, undo, accept };
}

const synced = new Map(); // pcUser:key -> hash that is known to be on that user's computer

// Run a coded skill on the bot's own computer. Returns { code, stdout, stderr }.
// Exit 213/214 are ours: 213 = the code on the computer is stale (handled here), 214 = installing it failed.
export async function runSkill(bot, name, { args = [], input = '', timeout = 120, count = true } = {}) {
  const slug = findSkill(name);
  if (!slug) throw new Error(`no skill named "${name}"`);
  const m = meta(slug), run = m?.run || '', setup = m?.setup || '', dir = codeDir(slug);
  if (!run || !fs.existsSync(dir)) throw new Error(`the skill "${slug}" has no code; Read its file and follow the steps`);
  if (!(await vm.vmStatus()).ready) throw new Error(vm.BACKEND === 'containers' ? 'Your computer is not ready.' : 'The shared computer is not ready.');
  await vm.ensurePcUser(bot);
  const key = keyOf(slug), hash = hashDir(dir, run + '\0' + setup), tag = bot.pcUser + ':' + key;
  const script = (withCode, b64) => `D="$HOME/.witbox/skills/${key}"; S="$HOME/.witbox/state/${key}"; mkdir -p "$S"
if [ "$(cat "$D/.hash" 2>/dev/null)" != "${hash}" ]; then
${withCode ? `  rm -rf "$D"; mkdir -p "$D"; base64 -d <<'WITBOX_B64' | tar -xz -C "$D" || exit 214
${b64}
WITBOX_B64
${setup ? `  ( cd "$D" && { ${setup}\n  } ) </dev/null >"$S/.setup.log" 2>&1 || { echo "setup failed:" >&2; tail -n 25 "$S/.setup.log" >&2; exit 214; }\n` : ''}  echo "${hash}" > "$D/.hash"` : '  exit 213'}
fi
cd "$D" || exit 214
export WITBOX_STATE_DIR="$S" WITBOX_SKILL=${shq(slug)} PYTHONPATH="/usr/local/lib/witbox\${PYTHONPATH:+:$PYTHONPATH}"
${input ? `{ base64 -d <<'WITBOX_IN'\n${Buffer.from(String(input)).toString('base64')}\nWITBOX_IN\n} | { ${run} ${args.map(shq).join(' ')}\n}` : `${run} ${args.map(shq).join(' ')} </dev/null`}
`;
  const ms = Math.max(5, Math.min(900, Number(timeout) || 120)) * 1000;
  let r = synced.get(tag) === hash ? await vm.pcExec(script(false), { user: bot.pcUser, bot, timeout: ms }) : { code: 213 };
  if (r.code === 213) {
    const t = await vm.run('tar', ['-czf', '-', '-C', dir, '.'], { encoding: 'buffer', timeout: 30000 });
    if (t.code !== 0) throw new Error('could not pack the skill code');
    r = await vm.pcExec(script(true, Buffer.from(t.stdout).toString('base64').replace(/(.{76})/g, '$1\n')), { user: bot.pcUser, bot, timeout: ms + 120000 });
  }
  if (r.code !== 213 && r.code !== 214) synced.set(tag, hash); else synced.delete(tag);
  if (count) {
    const stats = (state.skillStats ||= {}); if (!Object.hasOwn(stats, slug)) stats[slug] = { runs: 0, fails: 0 };
    const st = stats[slug];
    st.runs++; st.lastRun = Date.now(); if (r.code !== 0) st.fails++; save();
  }
  return { slug, code: r.code, stdout: r.stdout || '', stderr: r.stderr || '' };
}

// Called when a skill note is deleted in the Brain: its code and statistics go with it.
export function forgetSkill(slug) {
  if (slugOf(slug) !== slug) return;
  fs.rmSync(codeDir(slug), { recursive: true, force: true });
  fs.rmSync(prevDir(slug), { recursive: true, force: true });
  for (const k of ['skillMeta', 'skillStats', 'connHealth']) if (Object.hasOwn(state[k] || {}, slug)) delete state[k][slug];
  save();
}
