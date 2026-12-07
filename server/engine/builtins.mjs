// The generic engine's own file and web tools: the same names and parameters the Claude engine's built-in tools have
// (Read, Write, Edit, Glob, Grep, WebFetch, TodoWrite), so prompts and the permission gate work on both engines.
// Paths resolve against the run's working directory. Which paths may be touched is decided by the permission gate,
// which hands each call the paths it resolved and approved (ctx.paths) and what may be read (ctx.access); a call that
// arrives without that — a run with no gate — may touch the working directory only. See engine/filegate.mjs.
// Every result is bounded (F6): one call can never hand the model more than about 50 KB of text.
import fs from 'node:fs';
import { untrusted } from './untrusted.mjs';
import path from 'node:path';
import { toolPaths, realOf, under, readChecked, writeChecked, statChecked, walk } from './filegate.mjs';
import { safeFetch } from '../safefetch.mjs';

const txt = (t) => ({ content: [{ type: 'text', text: String(t) }] });
const err = (t) => ({ content: [{ type: 'text', text: 'Error: ' + String(t) }], isError: true });
const IMG = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const str = { type: 'string' }, num = { type: 'number' }, bool = { type: 'boolean' };
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const htmlText = (h) => h.replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*/g, '\n\n').trim();

const OUT_MAX = 50000; // characters of text one call returns at most
// What Write and Edit refuse: a file name with control characters (a line break, a tab, an escape…) and a file larger
// than WRITE_MAX — a bigger file is made on the bot's own computer and copied with pc_copy.
export const WRITE_MAX = 2 * 1024 * 1024;
const badName = (p) => (/[\u0000-\u001f\u007f]/.test(p) ? 'the file name contains a control character (a line break, a tab…); use a plain name' : null);
const tooBig = (t) => (Buffer.byteLength(t) > WRITE_MAX ? `the content is ${Math.round(Buffer.byteLength(t) / 1024)} KB; files written here are limited to ${WRITE_MAX / 1048576} MB. Make a big file on your computer (pc_shell) and copy it with pc_copy` : null);
const stopped = (w) => (w.cut ? `\n… [the search stopped after ${w.count} files — narrow the path (a sub-folder) or the pattern]` : '');
const posix = (re) => re.replace(/\[\[:(\w+):\]\]/g, (m, c) => ({ space: '\\s', digit: '\\d', alpha: '[A-Za-z]', alnum: '[A-Za-z0-9]', upper: '[A-Z]', lower: '[a-z]', punct: '[!-\\/:-@\\[-`{-~]' }[c] || m));

export function builtins(cwd, state = { todos: [] }) {
  const home = realOf(cwd), own = { readable: (r) => under(r, home), writable: (r) => under(r, home), skip: () => false };
  // the paths of this call: the ones the gate resolved and approved, else resolved here and kept inside the working directory
  const where = (name, args, ctx) => {
    const acc = ctx?.access || own; let P = ctx?.paths;
    if (!P) { const tp = toolPaths(name, args, cwd); if (!tp.ok) throw new Error(tp.message); P = tp.paths; }
    for (const p of Object.values(P)) if (!(p.mode === 'write' ? acc.writable(p.real) : acc.readable(p.real))) throw new Error('that path is outside the folders this tool may use');
    return { P, acc };
  };
  const T = {
    Read: { safe: true, description: 'Read a file of your workspace. Text comes back with line numbers; an image (png, jpg, gif, webp) is shown to you. Use offset and limit for a long file.',
      schema: obj({ file_path: str, offset: { ...num, description: 'first line, from 1' }, limit: { ...num, description: 'number of lines (default 2000)' } }, ['file_path']),
      run: async (a, ctx) => {
        const f = where('Read', a, ctx).P.file_path, st = statChecked(f.real); if (st.isDirectory()) return err('that is a folder; use Glob to list it');
        const mt = IMG[path.extname(f.real).toLowerCase()];
        if (mt) { if (st.size > 5e6) return err('the image is larger than 5 MB'); return { content: [{ type: 'image', data: readChecked(f.real, 5e6).buf.toString('base64'), mimeType: mt }] }; }
        if (st.size > 20e6) return err('the file is larger than 20 MB; read part of it on your computer');
        const { buf } = readChecked(f.real, 20e6); if (buf.subarray(0, 8000).includes(0)) return err('this is a binary file (' + st.size + ' bytes); it cannot be read as text');
        const lines = buf.toString('utf8').split('\n'), from = Math.max(1, Math.floor(a.offset || 1)), n = Math.min(2000, Math.max(1, Math.floor(a.limit || 2000)));
        const out = []; let size = 0, i = from - 1;
        for (; i < lines.length && i < from - 1 + n; i++) { const l = `${String(i + 1).padStart(6)}\t${lines[i].length > 2000 ? lines[i].slice(0, 2000) + '…' : lines[i]}`; if (size + l.length > OUT_MAX && out.length) break; out.push(l); size += l.length + 1; }
        return txt((out.join('\n') || '(empty file)') + (i < lines.length ? `\n… [truncated: lines ${from}-${i} of ${lines.length} shown. Read the rest with offset=${i + 1} (and limit), or search it with Grep]` : ''));
      } },
    Write: { description: 'Create a file or replace its whole content.', schema: obj({ file_path: str, content: str }, ['file_path', 'content']),
      run: async (a, ctx) => { const f = where('Write', a, ctx).P.file_path; if (typeof a.content !== 'string') return err('content must be text'); const no = badName(f.abs) || tooBig(a.content); if (no) return err(no); writeChecked(f.real, a.content); return txt(`Wrote ${f.abs} (${Buffer.byteLength(a.content)} bytes).`); } },
    Edit: { description: 'Replace an exact piece of text in a file. old_string must appear exactly once, unless replace_all is true.', schema: obj({ file_path: str, old_string: str, new_string: str, replace_all: bool }, ['file_path', 'old_string', 'new_string']),
      run: async (a, ctx) => {
        const { old_string, new_string, replace_all } = a, f = where('Edit', a, ctx).P.file_path, cur = readChecked(f.real, 20e6).buf.toString('utf8'); if (!old_string) return err('old_string is empty'); if (old_string === new_string) return err('old_string and new_string are the same');
        const n = cur.split(old_string).length - 1;
        if (!n) return err('old_string was not found in the file (it must match exactly, including spaces and line breaks)');
        if (n > 1 && !replace_all) return err(`old_string appears ${n} times; add surrounding text to make it unique or set replace_all`);
        const next = replace_all ? cur.split(old_string).join(new_string) : cur.replace(old_string, () => new_string), big = tooBig(next); if (big) return err(big);
        writeChecked(f.real, next);
        return txt(`Edited ${f.abs} (${replace_all ? n : 1} replacement${replace_all && n > 1 ? 's' : ''}).`);
      } },
    Glob: { safe: true, description: 'Find files by name pattern (e.g. "**/*.md", "projects/*/README*"), newest first. path = the folder to search in (default: your workspace).', schema: obj({ pattern: str, path: str }, ['pattern']),
      run: async (a, ctx) => {
        const { P, acc } = where('Glob', a, ctx), base = P.path;
        if (!statChecked(base.real).isDirectory()) return err('path must be a folder');
        const w = walk(base.real, { allowed: acc.readable, skip: acc.skip, dirs: true }), out = [];
        for (const e of w.files) { if (!path.matchesGlob(e.rel, a.pattern)) continue; try { out.push([path.join(base.abs, e.rel) + (e.dir ? '/' : ''), fs.statSync(e.real).mtimeMs]); } catch {} if (out.length >= 2000) break; }
        out.sort((x, y) => y[1] - x[1]);
        return txt(out.length ? out.slice(0, 200).map((x) => x[0]).join('\n') + (out.length > 200 ? `\n… [truncated: ${out.length - 200}${out.length >= 2000 ? '+' : ''} more files. Narrow the pattern or the path]` : '') + stopped(w) : (w.cut ? `No files found among the first ${w.count} files: the search stopped there — narrow the path (a sub-folder) or the pattern.` : 'No files found.'));
      } },
    Grep: { safe: true, description: 'Search file contents with a regular expression. path = file or folder (default: your workspace); glob filters file names (e.g. "*.md"); output_mode: files_with_matches (default) | content (matching lines with line numbers) | count.', schema: obj({ pattern: str, path: str, glob: str, output_mode: { type: 'string', enum: ['files_with_matches', 'content', 'count'] }, '-i': bool, head_limit: num }, ['pattern']),
      run: async (a, ctx) => {
        const { P, acc } = where('Grep', a, ctx), base = P.path, mode = a.output_mode || 'files_with_matches', lim = Math.min(500, Math.max(1, Math.floor(a.head_limit || 100)));
        let re; try { re = new RegExp(posix(String(a.pattern)), a['-i'] ? 'i' : ''); } catch (e) { return err('the pattern is not a valid regular expression: ' + e.message); }
        const st = statChecked(base.real), deadline = Date.now() + 25000;
        const w = st.isDirectory() ? walk(base.real, { allowed: acc.readable, skip: acc.skip, deadline }) : { files: [{ rel: '', real: base.real }], cut: false };
        const lines = []; let more = false, size = 0, late = w.cut, looked = 0;
        for (const e of w.files) {
          if (lines.length > lim || size > OUT_MAX) { more = true; break; }
          if (Date.now() > deadline) { late = true; break; }
          if (a.glob && e.rel && !path.matchesGlob(path.basename(e.rel), a.glob) && !path.matchesGlob(e.rel, a.glob)) continue;
          looked++; let buf; try { buf = readChecked(e.real, 10e6).buf; } catch { continue; }
          if (buf.subarray(0, 8000).includes(0)) continue;
          const shown = e.rel ? path.join(base.abs, e.rel) : base.abs, text = buf.toString('utf8');
          if (mode === 'files_with_matches') { if (re.test(text)) { lines.push(shown); size += shown.length; } continue; }
          let n = 0; const rows = text.split('\n');
          for (let i = 0; i < rows.length; i++) { if (!re.test(rows[i])) continue; n++; if (mode === 'content') { const l = `${shown}:${i + 1}:${rows[i].length > 600 ? rows[i].slice(0, 600) + '…' : rows[i]}`; lines.push(l); size += l.length; if (lines.length > lim || size > OUT_MAX) break; } }
          if (mode === 'count' && n) { lines.push(`${shown}:${n}`); size += shown.length + 8; }
        }
        if (lines.length > lim) { more = true; lines.length = lim; }
        return txt(lines.length ? lines.join('\n').slice(0, OUT_MAX) + (more ? '\n… [truncated: there are more matches. Raise head_limit (up to 500) or narrow the search]' : '') + (late ? `\n… [the search stopped after ${looked} files — narrow the path (a sub-folder) or the glob]` : '') : late ? `No matches in the first ${looked} files: the search stopped there — narrow the path (a sub-folder) or the glob.` : 'No matches.');
      } },
    WebFetch: { safe: true, description: 'Fetch a public web page or API address and get its content as text (HTML is reduced to its text). prompt = what you are looking for in it.', schema: obj({ url: str, prompt: str }, ['url']),
      run: async ({ url }) => {
        let r; try { r = await safeFetch(/^https?:\/\//i.test(url) ? url : 'https://' + url, { headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) WitBox/1 (+bot)', accept: 'text/html,application/json,text/plain,*/*' }, timeoutMs: 30000, maxBytes: 2e6 }); }
        catch (e) { return err(/not on the public internet/.test(e.message) ? e.message + '; use mcp__bot__pc_shell on your own computer for it' : e.message); }
        const ct = String(r.headers['content-type'] || ''); if (!/text|json|xml|javascript|html/.test(ct) && ct) return err(`the address returned ${ct}, not text (HTTP ${r.status}); download it on your computer instead`);
        const raw = r.body.toString('utf8'), body = /html/.test(ct) || /^\s*<(!doctype|html)/i.test(raw) ? htmlText(raw) : raw;
        return { content: [{ type: 'text', text: `HTTP ${r.status} ${r.url}\n\n${untrusted('web page ' + r.url, body.slice(0, 24000))}${body.length > 24000 ? `\n… [cut: ${body.length} characters in all]` : ''}` }], isError: r.status >= 400 };
      } },
    TodoWrite: { description: 'Keep your task list for a long job: pass the whole list each time. status: pending | in_progress | completed.', schema: obj({ todos: { type: 'array', items: obj({ content: str, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] }, activeForm: str }, ['content', 'status']) } }, ['todos']),
      run: async ({ todos }) => { state.todos = Array.isArray(todos) ? todos : []; return txt('Task list saved. Continue with the task that is in progress.'); } },
  };
  for (const [name, t] of Object.entries(T)) { const run = t.run; t.name = name; t.run = async (a, ctx) => { try { return await run(a || {}, ctx); } catch (e) { return err(e.code === 'ENOENT' ? 'no such file: ' + (typeof (a?.file_path ?? a?.path) === 'string' ? a.file_path ?? a.path : '') : e.code === 'ELOOP' ? 'that path is a link; open the file it points to' : e.message || e); } }; }
  return T;
}

/**
 * Check the arguments of a call against a tool's declared schema (the JSON Schema subset the built-ins use).
 * → { ok: true, input (only the declared arguments), ignored: [names that are not arguments of this tool] } |
 *   { ok: false, message }. Unknown arguments never reach the gate or the tool.
 */
export function checkArgs(schema, input) {
  if (input == null) input = {};
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, message: 'the arguments must be a JSON object' };
  const props = schema?.properties || {}, out = {}, ignored = [];
  const bad = (v, s, at) => {
    if (s.type === 'string') { if (typeof v !== 'string') return `${at} must be text`; if (v.includes('\0')) return `${at} contains a NUL character`; if (s.enum && !s.enum.includes(v)) return `${at} must be one of: ${s.enum.join(', ')}`; }
    else if (s.type === 'number') { if (typeof v !== 'number' || !Number.isFinite(v)) return `${at} must be a number`; }
    else if (s.type === 'boolean') { if (typeof v !== 'boolean') return `${at} must be true or false`; }
    else if (s.type === 'array') { if (!Array.isArray(v)) return `${at} must be a list`; if (s.items) for (let i = 0; i < v.length; i++) { const m = bad(v[i], s.items, `${at}[${i}]`); if (m) return m; } }
    else if (s.type === 'object') { const r = checkArgs(s, v); if (!r.ok) return `${at}: ${r.message}`; }
    return null;
  };
  for (const [k, v] of Object.entries(input)) {
    if (!Object.hasOwn(props, k)) { ignored.push(k); continue; }
    if (v == null) continue;
    let x = v; // a number or a switch that arrived as text is what a weaker model often sends: taken as meant
    if (props[k].type === 'number' && typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) x = Number(v);
    if (props[k].type === 'boolean' && (v === 'true' || v === 'false')) x = v === 'true';
    const m = bad(x, props[k], k); if (m) return { ok: false, message: m };
    out[k] = x;
  }
  for (const k of schema?.required || []) if (out[k] == null) return { ok: false, message: `${k} is required` };
  return { ok: true, input: out, ignored };
}
