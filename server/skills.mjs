// Skills: saved procedures in the shared Brain (Skills/<name>.md). A skill may carry code — a small program the
// bot wrote for itself — so the next time the task is one cheap command instead of a model reading whole pages.
// The code and the command that runs it are kept by the server (data/skills, state.skillMeta), outside the Brain:
// the vault is writable with the plain file tools by every bot and by the learner, and what runs on a bot's
// computer must only change through save_skill. Code runs only on the bot's own computer, never on the server.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { state, save, DATA, SKILLS_DIR, botFile, realOf, shareDir } from './store.mjs';
import * as vm from './pc.mjs';

export const CODE_DIR = path.join(DATA, 'skills', 'code');
const SKIP = new Set(['node_modules', '.venv', 'venv', '__pycache__', '.git', '.cache', 'dist', 'build']);
const MAX_FILES = 60, MAX_BYTES = 1.5 * 1024 * 1024;

const RESERVED = new Set(['__proto__', 'constructor', 'prototype', 'Skills', 'code']);
export const slugOf = (name) => { const s = String(name || '').replace(/[\\/:*?"<>|#^\[\]\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[. ]+|[. ]+$/g, '').slice(0, 60).trim(); return !s || RESERVED.has(s) ? 'skill ' + (s || 'x') : s; };
const meta = (slug) => (Object.hasOwn(state.skillMeta || {}, slug) ? state.skillMeta[slug] : null);
const keyOf = (slug) => 's' + crypto.createHash('sha1').update(slug).digest('hex').slice(0, 14); // folder name on the bot's computer (skill names may be in any language)
const mdFile = (slug) => path.join(SKILLS_DIR, slug + '.md');
const codeDir = (slug) => path.join(CODE_DIR, slug);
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
    out.push({ name: slug, scope: 'shared', file: path.join(SKILLS_DIR, f), description: desc.slice(0, 200), uses: Number(fm(txt, 'uses') || 0), origin: fm(txt, 'origin'), coded: !!run && fs.existsSync(codeDir(slug)), run, runs: st.runs || 0, fails: st.fails || 0, lastRun: st.lastRun || null });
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
export function saveSkill(bot, { name, description, content, code_dir, run, setup }) {
  const slug = slugOf(name), f = mdFile(slug);
  const prev = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  const old = meta(slug);
  const one = (v) => String(v || '').replace(/\s*[\r\n]+\s*/g, ' ; ').trim().slice(0, 600);
  let files = null;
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
    const dst = codeDir(slug);
    fs.rmSync(dst, { recursive: true, force: true });
    for (const [r, b] of bufs) { const to = path.join(dst, r); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, b); }
  }
  const hasCode = fs.existsSync(codeDir(slug));
  const runCmd = one(run) || old?.run || '', setupCmd = setup !== undefined ? one(setup) : old?.setup || '';
  if (hasCode && runCmd) { (state.skillMeta ||= {})[slug] = { run: runCmd, setup: setupCmd, by: bot.id, updated: Date.now() }; save(); }
  fs.mkdirSync(SKILLS_DIR, { recursive: true });
  fs.writeFileSync(f, `---\nname: ${slug}\ndescription: ${String(description || fm(prev, 'description')).replace(/[\r\n]+/g, ' ')}\norigin: ${fm(prev, 'origin') || bot.name}\nupdated: ${new Date().toISOString().slice(0, 10)}\nuses: ${Number(fm(prev, 'uses') || 0)}\ntags: [skill${hasCode && runCmd ? ', coded' : ''}]\n---\n\n${hasCode && runCmd ? `> Coded skill: run it with the skill_run tool. Command: \`${runCmd.replace(/`/g, "'")}\`\n\n` : ''}${content}\n`);
  return { slug, file: f, coded: hasCode && !!runCmd, files };
}

const synced = new Map(); // pcUser:key -> hash that is known to be on that user's computer

// Run a coded skill on the bot's own computer. Returns { code, stdout, stderr }.
// Exit 213/214 are ours: 213 = the code on the computer is stale (handled here), 214 = installing it failed.
export async function runSkill(bot, name, { args = [], input = '', timeout = 120 } = {}) {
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
export WITBOX_STATE_DIR="$S" WITBOX_SKILL=${shq(slug)}
${input ? `base64 -d <<'WITBOX_IN' | { ${run} ${args.map(shq).join(' ')}\n}\n${Buffer.from(String(input)).toString('base64')}\nWITBOX_IN` : `${run} ${args.map(shq).join(' ')} </dev/null`}
`;
  const ms = Math.max(5, Math.min(900, Number(timeout) || 120)) * 1000;
  let r = synced.get(tag) === hash ? await vm.pcExec(script(false), { user: bot.pcUser, bot, timeout: ms }) : { code: 213 };
  if (r.code === 213) {
    const t = await vm.run('tar', ['-czf', '-', '-C', dir, '.'], { encoding: 'buffer', timeout: 30000 });
    if (t.code !== 0) throw new Error('could not pack the skill code');
    r = await vm.pcExec(script(true, Buffer.from(t.stdout).toString('base64').replace(/(.{76})/g, '$1\n')), { user: bot.pcUser, bot, timeout: ms + 120000 });
  }
  if (r.code !== 213 && r.code !== 214) synced.set(tag, hash); else synced.delete(tag);
  const stats = (state.skillStats ||= {}); if (!Object.hasOwn(stats, slug)) stats[slug] = { runs: 0, fails: 0 };
  const st = stats[slug];
  st.runs++; st.lastRun = Date.now(); if (r.code !== 0) st.fails++; save();
  return { slug, code: r.code, stdout: r.stdout || '', stderr: r.stderr || '' };
}

// Called when a skill note is deleted in the Brain: its code and statistics go with it.
export function forgetSkill(slug) {
  if (slugOf(slug) !== slug) return;
  fs.rmSync(codeDir(slug), { recursive: true, force: true });
  for (const k of ['skillMeta', 'skillStats']) if (Object.hasOwn(state[k] || {}, slug)) delete state[k][slug];
  save();
}
