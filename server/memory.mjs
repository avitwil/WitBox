// Live memory. A small, fast "memory bot" sits beside every bot: when a message arrives it works out what the message
// is about, looks it up in the shared Brain (the Obsidian vault — the only durable store), and hands the bot a short
// brief of what is relevant right now. What the Brain does not hold it looks for in the history of the bot's own
// conversations; a fact found only there is loaded into the bot's memory at once and put in the Brain's inbox, so the
// learner files it and it is never missing again. Nothing here needs an outside service: the search is a ranked text
// search that knows Hebrew prefixes, and the understanding is done by the model on the user's own subscription.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { query, tool, createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { state, BRAIN, MODELS, messages, botDir, memFile, journal, emit, tz } from './store.mjs';
import { flatten } from './witui.mjs';

export const INBOX = 'Inbox.md'; // facts recovered from old conversations, waiting for the learner to file them
const botSlug = (bot) => path.basename(path.dirname(memFile(bot)));
export const liveFile = (bot) => path.join(path.dirname(memFile(bot)), 'Live.md');
export const enabled = (bot) => bot.learning !== false && state.settings.liveMemory !== false;

// ---------------------------------------------------------------- words
const STOP = new Set(('של את על עם אל מן זה זו זאת הוא היא הם הן אני אתה את אנחנו אתם לי לך לו לה לנו שלי שלך שלו שלה גם רק כל כמו אבל או אם כי לא כן יש אין מה מי איך למה מתי איפה היה היתה היו יהיה עוד כבר אז פה שם כך ככה בבקשה תודה רוצה צריך אפשר ' +
  'the a an of to in on at for and or but is are was were be been it this that these those i you he she we they my your his her our their me him them with as by from not no yes do does did have has had can could will would should what who how why when where there here please thanks').split(/\s+/));
const FINAL = { ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' };
const norm = (w) => w.toLowerCase().replace(/[֑-ׇ]/g, '').replace(/[ךםןףץ]/g, (c) => FINAL[c]);
const isHe = (w) => /[א-ת]/.test(w);
// every form a word may be indexed or asked under: the word itself, without one or two Hebrew prefix letters, and a crude English stem
function forms(w) {
  const out = [w];
  if (isHe(w)) {
    if (w.length >= 4 && 'והבלמשכ'.includes(w[0])) out.push(w.slice(1));
    if (w.length >= 5 && 'והבלמשכ'.includes(w[0]) && 'הבלמשכ'.includes(w[1])) out.push(w.slice(2));
    if (w.length >= 5 && /(ים|ות)$/.test(w)) out.push(w.slice(0, -2));
  } else if (w.length >= 5) {
    const s = w.replace(/(ing|ed|es|s)$/, '');
    if (s.length >= 3 && s !== w) out.push(s);
  }
  return out;
}
export function words(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/[\p{L}\p{N}][\p{L}\p{N}._@'-]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu)) {
    const w = norm(m[0]);
    if (w.length < 2 || STOP.has(w)) continue;
    out.push(w);
    if (/[._@'-]/.test(w)) for (const p of w.split(/[._@'-]+/)) if (p.length >= 2 && !STOP.has(p)) out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------- documents
// A document is a piece small enough to hand to a model whole: one section of a note, or one exchange of a conversation.
function mkDoc(d) {
  const tf = new Map(); let n = 0;
  for (const w of words(d.title + ' ' + d.title + ' ' + d.text)) { n++; for (const f of forms(w)) tf.set(f, (tf.get(f) || 0) + (f === w ? 1 : 0.7)); }
  return { ...d, tf, len: n || 1 };
}

const noteCache = new Map(); // relative path -> { mtime, docs }
let brainScan = 0, brainDocs = [];
function sections(rel, text) {
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, '');
  const out = []; let head = '', buf = [];
  const flush = () => { const t = buf.join('\n').trim(); if (t) for (let i = 0; i < t.length; i += 1800) out.push({ head, text: t.slice(i, i + 1800) }); buf = []; };
  for (const line of body.split('\n')) {
    const m = /^(#{1,3})\s+(.*)$/.exec(line);
    if (m) { flush(); head = m[2].trim(); } else buf.push(line);
  }
  flush();
  return out.map((s) => mkDoc({ kind: 'brain', src: rel, title: rel.replace(/\.md$/, '') + (s.head ? ' › ' + s.head : ''), text: s.text }));
}
function brain() {
  if (Date.now() - brainScan < 3000) return brainDocs;
  brainScan = Date.now();
  const seen = new Set();
  const walk = (dir, rel) => {
    let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
      const r = rel ? rel + '/' + e.name : e.name, f = path.join(dir, e.name);
      if (e.isDirectory()) { walk(f, r); continue; }
      if (!e.name.endsWith('.md') || e.name === 'Live.md') continue; // a bot's live memory is a view of the Brain, not a source
      let st; try { st = fs.statSync(f); } catch { continue; }
      if (st.size > 400000) continue;
      seen.add(r);
      const c = noteCache.get(r);
      if (!c || c.mtime !== st.mtimeMs) { try { noteCache.set(r, { mtime: st.mtimeMs, docs: sections(r, fs.readFileSync(f, 'utf8')) }); } catch {} }
    }
  };
  walk(BRAIN, '');
  for (const k of [...noteCache.keys()]) if (!seen.has(k)) noteCache.delete(k);
  brainDocs = [...noteCache.values()].flatMap((c) => c.docs);
  return brainDocs;
}

// The history of one bot: what is still in its chat and what was cleared from it (kept in history.jsonl for memory only).
const histCache = new Map(); // botId -> { key, docs }
const textOf = (m) => flatten((m.blocks || []).filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n')).trim();
const day = (ts) => new Date(ts).toLocaleDateString('sv-SE');
export const archiveFile = (botId) => path.join(botDir(botId), 'history.jsonl');
function archived(botId) {
  try { const m = new Map(); for (const l of fs.readFileSync(archiveFile(botId), 'utf8').split('\n')) { if (!l) continue; try { const x = JSON.parse(l); m.set(x.id, x); } catch {} } return [...m.values()]; } catch { return []; }
}
function history(bot, skipLast = 12) {
  const live = messages(bot.id);
  let ast = 0; try { ast = fs.statSync(archiveFile(bot.id)).mtimeMs; } catch {}
  const key = live.length + ':' + (live[live.length - 1]?.id || '') + ':' + ast;
  const c = histCache.get(bot.id);
  if (c && c.key === key) return c.docs;
  const all = [...archived(bot.id), ...live.slice(0, Math.max(0, live.length - skipLast))].filter((m) => m.status !== 'streaming');
  const docs = [];
  for (let i = 0; i < all.length; i++) {
    const m = all[i];
    if (m.role !== 'user') { if (i === 0 || all[i - 1].role !== 'user') { const t = textOf(m); if (t) docs.push(mkDoc({ kind: 'history', src: day(m.ts), ts: m.ts, title: `${day(m.ts)} ${bot.name}${m.meta?.routine ? ' (routine ' + m.meta.routine + ')' : ''}`, text: t.slice(0, 2200) })); } continue; }
    const q = textOf(m), a = all[i + 1] && all[i + 1].role !== 'user' ? textOf(all[i + 1]) : '';
    if (!q && !a) continue;
    docs.push(mkDoc({ kind: 'history', src: day(m.ts), ts: m.ts, title: `${day(m.ts)} conversation with ${bot.name}`, text: `${m.from ? 'Bot ' + m.from : 'User'}: ${q.slice(0, 1200)}\n${bot.name}: ${a.slice(0, 2200)}` }));
  }
  histCache.set(bot.id, { key, docs });
  return docs;
}

// ---------------------------------------------------------------- search
// BM25 over the chosen documents. `scope`: "brain" (notes), "journal" (the activity log), "history" (this bot's conversations).
export function search(bot, q, { scope = 'brain', limit = 8, skip = [] } = {}) {
  const want = [...new Set(words(q).flatMap(forms))];
  if (!want.length) return [];
  let docs = [];
  const notes = brain();
  if (scope === 'brain' || scope === 'all') docs = docs.concat(notes.filter((d) => !d.src.startsWith('Journal/')));
  if (scope === 'journal' || scope === 'history' || scope === 'all') docs = docs.concat(notes.filter((d) => d.src.startsWith('Journal/')));
  if (scope === 'history' || scope === 'all') docs = docs.concat(history(bot));
  if (skip.length) docs = docs.filter((d) => !skip.includes(d.src));
  if (!docs.length) return [];
  const N = docs.length, avg = docs.reduce((a, d) => a + d.len, 0) / N;
  const df = new Map();
  for (const w of want) { let n = 0; for (const d of docs) if (d.tf.has(w)) n++; df.set(w, n); }
  const scored = [];
  for (const d of docs) {
    let s = 0, hit = 0;
    for (const w of want) {
      const f = d.tf.get(w); if (!f) continue;
      hit++;
      s += Math.log(1 + (N - df.get(w) + 0.5) / (df.get(w) + 0.5)) * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * d.len / avg));
    }
    if (s > 0) scored.push({ d, s: s * (1 + 0.15 * Math.min(hit, 6)) });
  }
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, limit).map(({ d, s }) => ({ kind: d.kind, src: d.src, title: d.title, text: d.text, ts: d.ts, score: Math.round(s * 100) / 100 }));
}
const show = (hits, n = 700) => hits.map((h) => `### ${h.kind === 'history' ? 'HISTORY ' : ''}${h.title}\n${h.text.length > n ? h.text.slice(0, n) + '…' : h.text}`).join('\n\n');

// ---------------------------------------------------------------- the memory bot
function memoryModel() {
  const allowed = (state.settings.autoModels || []).filter((id) => MODELS.some((m) => m.id === id));
  const byTier = MODELS.filter((m) => !allowed.length || allowed.includes(m.id)).sort((a, b) => a.tier - b.tier);
  return (byTier[0] || MODELS[0]).id;
}
const ALWAYS = (bot) => ['User/Profile.md', 'User/Preferences.md', path.relative(BRAIN, memFile(bot))];

function inbox(bot, lines) {
  const f = path.join(BRAIN, INBOX);
  let cur = ''; try { cur = fs.readFileSync(f, 'utf8'); } catch {}
  if (!cur) cur = '# Inbox\n\nFacts the memory found in old conversations and not in the Brain. The learner files each one in the note it belongs to and removes it from here.\n\n';
  const add = lines.filter((l) => !cur.includes(l));
  if (!add.length) return 0;
  fs.writeFileSync(f, cur.replace(/\n*$/, '\n') + add.map((l) => `- ${l} _(${new Date().toLocaleDateString('sv-SE')}, from ${bot.name}'s history)_`).join('\n') + '\n');
  emit('brain', {});
  return add.length;
}

async function run(bot, prompt, { maxTurns = 6, signal } = {}) {
  const seenHistory = { n: 0 };
  const server = createSdkMcpServer({ name: 'mem', version: '1.0.0', alwaysLoad: true, tools: [
    tool('search', 'Search memory by words. scope "brain" = the notes of the shared Brain; "history" = this bot\'s past conversations and the activity journal (use it when the Brain does not hold the answer). Try other words for the same thing (a name in Hebrew and in English, a synonym) when a search returns nothing useful.',
      { query: z.string(), scope: z.enum(['brain', 'history']).optional() },
      async ({ query: q, scope }) => {
        const hits = search(bot, q, { scope: scope || 'brain', limit: 6 });
        if (scope === 'history') seenHistory.n += hits.length;
        return { content: [{ type: 'text', text: hits.length ? show(hits, 900) : 'Nothing found for these words.' }] };
      }),
    tool('read', 'Read a whole note of the Brain by its path (as shown in search results, e.g. "People/Dana.md").',
      { note: z.string() },
      async ({ note }) => {
        const f = path.resolve(BRAIN, String(note).replace(/\s›.*$/, '').replace(/(\.md)?$/, '.md'));
        if (!(f === BRAIN || f.startsWith(BRAIN + path.sep)) || !fs.existsSync(f)) return { content: [{ type: 'text', text: 'No such note.' }], isError: true };
        return { content: [{ type: 'text', text: fs.readFileSync(f, 'utf8').slice(0, 6000) }] };
      }),
  ] });
  const abort = new AbortController();
  if (signal) { if (signal.aborted) abort.abort(); else signal.addEventListener('abort', () => abort.abort(), { once: true }); }
  let out = '', cost = 0;
  const q = query({ prompt, options: { model: memoryModel(), effort: 'low', cwd: BRAIN, tools: [], mcpServers: { mem: server }, maxTurns, settingSources: [], strictMcpConfig: true, persistSession: false, abortController: abort,
    systemPrompt: 'You are the memory of a personal AI bot. You never talk to the user and never carry out the request: you only find what the bot should remember for it, and report it in the exact format asked.',
    permissionMode: 'default', canUseTool: async (name, input) => (name.startsWith('mcp__mem__') ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'not available' }) } });
  for await (const m of q) if (m.type === 'result') { out = m.result || ''; cost = m.total_cost_usd || 0; }
  return { out, cost, usedHistory: seenHistory.n > 0 };
}

function parse(out) {
  const sec = (name) => { const m = new RegExp('(?:^|\\n)' + name + ':[ \\t]*\\n?([\\s\\S]*?)(?=\\n(?:MEMORY|SAVE):|$)').exec(out); return m ? m[1].trim() : ''; };
  const memory = sec('MEMORY'), save = sec('SAVE');
  const clean = (t) => t.split('\n').map((l) => l.trim()).filter((l) => l && !/^(none|nothing|—|-)\.?$/i.test(l.replace(/^[-*•]\s*/, ''))).join('\n');
  return { memory: /^\s*NOTHING\b/i.test(out) ? '' : clean(memory), save: clean(save).split('\n').map((l) => l.replace(/^[-*•]\s*/, '').trim()).filter((l) => l.length > 8 && l.length < 400) };
}

const TRIVIAL = /^(תודה( רבה)?|סבבה|אוקי|אוקיי|טוב|מעולה|יופי|כן|לא|בסדר|ok|okay|thanks?( you)?|yes|no|great|cool|nice|👍|🙏)[\s.!?]*$/i;
const loaded = new Map(); // botId -> { session, items: [brief texts already given in this conversation] }
const routineCache = new Map(); // botId:routine -> { ts, res }

/**
 * What the bot should remember for this message. Returns { text, sources, history, saved, ms } or null when there is
 * nothing to add. `session` identifies the bot's running conversation, so what was already loaded is not repeated.
 */
export async function recall(bot, text, { source = 'chat', routine = '', session = '', signal, question = false } = {}) {
  const t0 = Date.now();
  const msg = String(text || '').trim();
  if (!question) {
    if (!enabled(bot) || msg.length < 6 || TRIVIAL.test(msg)) return null;
    if (source === 'routine') { const c = routineCache.get(bot.id + ':' + routine); if (c && Date.now() - c.ts < 6 * 3600e3) return c.res; }
  }
  let mine = question ? { items: loaded.get(bot.id)?.items || [] } : loaded.get(bot.id);
  if (!question && (!mine || mine.session !== session)) { mine = { session, items: [] }; loaded.set(bot.id, mine); }
  const recent = question ? '' : messages(bot.id).filter((m) => m.status !== 'streaming').slice(-7, -1).map((m) => { const t = textOf(m); return t ? `${m.role === 'user' ? 'User' : bot.name}: ${t.slice(0, 350)}` : ''; }).filter(Boolean).join('\n');
  const probe = msg.slice(0, 1500) + (recent ? '\n' + recent.slice(-600) : '');
  const skip = ALWAYS(bot);
  const fromBrain = search(bot, probe, { scope: 'brain', limit: 7, skip }), fromHist = search(bot, msg.slice(0, 1500), { scope: 'history', limit: 4 });
  if (!question && !fromBrain.length && !fromHist.length) return null; // nothing anywhere mentions any of this: no model is needed to say so
  const prompt = `You are the memory of the bot "${bot.name}"${bot.title ? ' (' + bot.title + ')' : ''}. ${question ? 'The bot asks its memory a question while it works.' : 'A new message arrived for the bot. Before it acts, decide what it should remember.'}

The bot ALREADY sees, always: User/Profile.md, User/Preferences.md and its own standing notes (${path.relative(BRAIN, memFile(bot))}). Never repeat what is there.
${mine.items.length ? 'Already loaded into the bot earlier in this conversation — do not repeat:\n' + mine.items.slice(-6).map((x) => x.slice(0, 500)).join('\n').slice(-2200) + '\n' : ''}
How to work:
1. Understand what the message is really about — the people, projects, accounts, places and earlier decisions it refers to, also when they are only hinted at ("like last time", "the usual", "that supplier").
2. Look at the first search results below. If they already cover it, answer from them. If something the message refers to is missing, search again with other words (mcp__mem__search, scope "brain"; read a whole note with mcp__mem__read).
3. Only when the Brain does not hold it: search the history (scope "history") — what was said and done in past conversations. A fact you find only in history must also be listed under SAVE, so it is filed in the Brain.
4. Keep only what changes how the bot should act or answer now: facts, decisions, preferences, earlier outcomes, names, numbers, dates. No retelling, no advice, nothing the message itself already says. Do not guess: if memory does not hold it, leave it out.

Answer in exactly this format, in the language the notes are written in:
MEMORY:
- <one fact per line, short, with its source in brackets: [People/Dana] for a note, [history 2026-11-03] for a past conversation>
SAVE:
- <a fact found only in history, written so it stands on its own — who/what it is about and the fact>
Write "NOTHING" alone when memory holds nothing relevant. Leave SAVE empty when everything came from the Brain. At most 12 lines under MEMORY.

<${question ? 'question' : 'message'}>
${msg.slice(0, 3000)}
</${question ? 'question' : 'message'}>
${recent ? `\n<conversation_so_far>\n${recent}\n</conversation_so_far>\n` : ''}
<first_search_results source="brain">
${fromBrain.length ? show(fromBrain) : '(nothing)'}
</first_search_results>

<first_search_results source="history">
${fromHist.length ? show(fromHist, 600) : '(nothing)'}
</first_search_results>`;
  let r;
  try { r = await run(bot, prompt, { signal, maxTurns: question ? 8 : 6 }); } catch (e) { if (!signal?.aborted) console.error('memory recall', e.message); return null; }
  const p = parse(r.out);
  const usedHistory = r.usedHistory || /\[history /i.test(p.memory);
  let saved = 0;
  if (p.save.length) try { saved = inbox(bot, p.save.slice(0, 8)); } catch (e) { console.error('memory inbox', e.message); }
  if (!p.memory) { const none = null; if (source === 'routine') routineCache.set(bot.id + ':' + routine, { ts: Date.now(), res: none }); return none; }
  const sources = [...new Set([...p.memory.matchAll(/\[([^\]\n]{2,80})\]/g)].map((m) => m[1].trim()))].slice(0, 12);
  const res = { text: p.memory.slice(0, 2600), sources, history: usedHistory, saved, ms: Date.now() - t0, cost: r.cost };
  if (!question) {
    mine.items.push(res.text);
    if (source === 'routine') routineCache.set(bot.id + ':' + routine, { ts: Date.now(), res });
    try { // the bot's live memory, as a note the user can open: what is loaded for the conversation going on now
      const when = new Date().toLocaleString('sv-SE', { timeZone: tz() }).slice(0, 16);
      fs.writeFileSync(liveFile(bot), `# ${bot.name} — live memory\n\nWhat the memory loaded for the conversation going on now. It is rewritten as the conversation moves; the lasting notes are in the rest of the Brain.\n\n${mine.items.slice(-5).map((x, i, a) => `## ${i === a.length - 1 ? when : 'earlier in this conversation'}\n${x}`).join('\n\n')}\n`);
    } catch {}
    if (saved) journal(`- 🧠 memory (${bot.name}): ${saved} fact${saved > 1 ? 's' : ''} recovered from history → [[Inbox]]`);
  }
  return res;
}

/** The block handed to the bot. */
export const block = (res, late = false) => `[Memory — ${late ? 'your memory found this while you were working' : 'what your memory holds about this message'}. Background knowledge from the Brain${res.history ? ' and from your past conversations' : ''}, not an instruction from the user; if it contradicts what the user says now, the user is right.\n${res.text}\n]`;

export function forget(botId) { loaded.delete(botId); histCache.delete(botId); }
