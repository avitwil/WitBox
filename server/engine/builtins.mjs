// The generic engine's own file and web tools: the same names and parameters the Claude engine's built-in tools have
// (Read, Write, Edit, Glob, Grep, WebFetch, TodoWrite), so prompts and the permission gate work on both engines.
// Paths resolve against the run's working directory; whether a path may be touched is decided by the gate, not here.
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { execFile } from 'node:child_process';

const txt = (t) => ({ content: [{ type: 'text', text: String(t) }] });
const err = (t) => ({ content: [{ type: 'text', text: 'Error: ' + String(t) }], isError: true });
const IMG = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const str = { type: 'string' }, num = { type: 'number' }, bool = { type: 'boolean' };
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

// A host tool must never be a way into this machine or its network: only public http(s) addresses are fetched.
const privateIp = (ip) => { const v = net.isIP(ip); if (!v) return true; if (v === 4) return /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|22[4-9]\.|2[3-5]\d\.)/.test(ip); const l = ip.toLowerCase(); return l === '::' || l === '::1' || /^f[cdef]/.test(l) || l.startsWith('::ffff:') && privateIp(l.slice(7)); };
async function publicUrl(u) {
  const url = new URL(u); if (!/^https?:$/.test(url.protocol)) throw new Error('only http and https addresses can be fetched');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
  if (!ips.length || ips.some(privateIp)) throw new Error('that address is not on the public internet; use mcp__bot__pc_shell on your own computer for it');
  return url;
}
const htmlText = (h) => h.replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*/g, '\n\n').trim();

export function builtins(cwd, state = { todos: [] }) {
  const abs = (p) => path.resolve(cwd, String(p || '.'));
  const T = {
    Read: { safe: true, description: 'Read a file of your workspace. Text comes back with line numbers; an image (png, jpg, gif, webp) is shown to you. Use offset and limit for a long file.',
      schema: obj({ file_path: str, offset: { ...num, description: 'first line, from 1' }, limit: { ...num, description: 'number of lines (default 2000)' } }, ['file_path']),
      run: async ({ file_path, offset, limit }) => {
        const f = abs(file_path), st = fs.statSync(f); if (st.isDirectory()) return err('that is a folder; use Glob to list it');
        const mt = IMG[path.extname(f).toLowerCase()];
        if (mt) { if (st.size > 5e6) return err('the image is larger than 5 MB'); return { content: [{ type: 'image', data: fs.readFileSync(f).toString('base64'), mimeType: mt }] }; }
        if (st.size > 20e6) return err('the file is larger than 20 MB; read part of it on your computer');
        const buf = fs.readFileSync(f); if (buf.subarray(0, 8000).includes(0)) return err('this is a binary file (' + st.size + ' bytes); it cannot be read as text');
        const lines = buf.toString('utf8').split('\n'), from = Math.max(1, Math.floor(offset || 1)), n = Math.min(2000, Math.max(1, Math.floor(limit || 2000)));
        const cut = lines.slice(from - 1, from - 1 + n).map((l, i) => `${String(from + i).padStart(6)}\t${l.length > 2000 ? l.slice(0, 2000) + '…' : l}`).join('\n');
        return txt((cut || '(empty file)') + (from - 1 + n < lines.length ? `\n… ${lines.length - (from - 1 + n)} more lines (use offset)` : ''));
      } },
    Write: { description: 'Create a file or replace its whole content.', schema: obj({ file_path: str, content: str }, ['file_path', 'content']),
      run: async ({ file_path, content }) => { const f = abs(file_path); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, String(content ?? '')); return txt(`Wrote ${f} (${Buffer.byteLength(String(content ?? ''))} bytes).`); } },
    Edit: { description: 'Replace an exact piece of text in a file. old_string must appear exactly once, unless replace_all is true.', schema: obj({ file_path: str, old_string: str, new_string: str, replace_all: bool }, ['file_path', 'old_string', 'new_string']),
      run: async ({ file_path, old_string, new_string, replace_all }) => {
        const f = abs(file_path), cur = fs.readFileSync(f, 'utf8'); if (!old_string) return err('old_string is empty'); if (old_string === new_string) return err('old_string and new_string are the same');
        const n = cur.split(old_string).length - 1;
        if (!n) return err('old_string was not found in the file (it must match exactly, including spaces and line breaks)');
        if (n > 1 && !replace_all) return err(`old_string appears ${n} times; add surrounding text to make it unique or set replace_all`);
        fs.writeFileSync(f, replace_all ? cur.split(old_string).join(new_string) : cur.replace(old_string, () => new_string));
        return txt(`Edited ${f} (${replace_all ? n : 1} replacement${replace_all && n > 1 ? 's' : ''}).`);
      } },
    Glob: { safe: true, description: 'Find files by name pattern (e.g. "**/*.md", "projects/*/README*"), newest first. path = the folder to search in (default: your workspace).', schema: obj({ pattern: str, path: str }, ['pattern']),
      run: async ({ pattern, path: p }) => {
        const base = abs(p); if (path.isAbsolute(pattern) || pattern.split(/[\\/]/).includes('..')) return err('the pattern must be relative to path');
        const out = [];
        for (const e of fs.globSync(pattern, { cwd: base, exclude: (n) => n === 'node_modules' || n === '.git' })) { try { const f = path.join(base, e), st = fs.statSync(f); out.push([st.isDirectory() ? f + '/' : f, st.mtimeMs]); } catch {} if (out.length >= 2000) break; }
        out.sort((a, b) => b[1] - a[1]);
        return txt(out.length ? out.slice(0, 200).map((x) => x[0]).join('\n') + (out.length > 200 ? `\n… ${out.length - 200} more` : '') : 'No files found.');
      } },
    Grep: { safe: true, description: 'Search file contents with a regular expression. path = file or folder (default: your workspace); glob filters file names (e.g. "*.md"); output_mode: files_with_matches (default) | content (matching lines with line numbers) | count.', schema: obj({ pattern: str, path: str, glob: str, output_mode: { type: 'string', enum: ['files_with_matches', 'content', 'count'] }, '-i': bool, head_limit: num }, ['pattern']),
      run: ({ pattern, path: p, glob, output_mode, '-i': ci, head_limit }) => new Promise((res) => {
        const mode = output_mode || 'files_with_matches', lim = Math.min(500, Math.max(1, Math.floor(head_limit || 100)));
        const args = ['-rIE', '--exclude-dir=node_modules', '--exclude-dir=.git', mode === 'content' ? '-n' : mode === 'count' ? '-c' : '-l', ...(ci ? ['-i'] : []), ...(glob ? ['--include=' + glob] : []), '-e', String(pattern), '--', abs(p)];
        execFile('/usr/bin/env', ['grep', ...args], { maxBuffer: 8e6, timeout: 30000 }, (e, out, se) => {
          if (e && e.code !== 1 && !out) return res(err(String(se || e.message).slice(0, 400)));
          let lines = String(out).split('\n').filter(Boolean); if (mode === 'count') lines = lines.filter((l) => !/:0$/.test(l));
          res(txt(lines.length ? lines.slice(0, lim).map((l) => (l.length > 600 ? l.slice(0, 600) + '…' : l)).join('\n') + (lines.length > lim ? `\n… ${lines.length - lim} more (raise head_limit or narrow the search)` : '') : 'No matches.'));
        });
      }) },
    WebFetch: { safe: true, description: 'Fetch a public web page or API address and get its content as text (HTML is reduced to its text). prompt = what you are looking for in it.', schema: obj({ url: str, prompt: str }, ['url']),
      run: async ({ url }) => {
        let u = await publicUrl(/^https?:\/\//i.test(url) ? url : 'https://' + url), r;
        for (let i = 0; ; i++) {
          r = await fetch(u, { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) WitBox/1 (+bot)', accept: 'text/html,application/json,text/plain,*/*' }, signal: AbortSignal.timeout(30000) });
          if (r.status < 300 || r.status >= 400 || !r.headers.get('location')) break;
          if (i >= 5) return err('too many redirects'); u = await publicUrl(new URL(r.headers.get('location'), u));
        }
        const ct = r.headers.get('content-type') || ''; if (!/text|json|xml|javascript|html/.test(ct) && ct) return err(`the address returned ${ct}, not text (HTTP ${r.status}); download it on your computer instead`);
        const raw = (await r.text()).slice(0, 2e6), body = /html/.test(ct) || /^\s*<(!doctype|html)/i.test(raw) ? htmlText(raw) : raw;
        return { content: [{ type: 'text', text: `HTTP ${r.status} ${u}\n\n${body.slice(0, 24000)}${body.length > 24000 ? `\n… [cut: ${body.length} characters in all]` : ''}` }], isError: r.status >= 400 };
      } },
    TodoWrite: { description: 'Keep your task list for a long job: pass the whole list each time. status: pending | in_progress | completed.', schema: obj({ todos: { type: 'array', items: obj({ content: str, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] }, activeForm: str }, ['content', 'status']) } }, ['todos']),
      run: async ({ todos }) => { state.todos = Array.isArray(todos) ? todos : []; return txt('Task list saved. Continue with the task that is in progress.'); } },
  };
  for (const [name, t] of Object.entries(T)) { const run = t.run; t.name = name; t.run = async (a) => { try { return await run(a || {}); } catch (e) { return err(e.code === 'ENOENT' ? 'no such file: ' + (a?.file_path || a?.path || '') : e.message || e); } }; }
  return T;
}
