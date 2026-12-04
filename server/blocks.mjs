// What a chat message may hold once it is stored. A tool's arguments come from the model and can be any JSON shape
// (a "file_path" that is an object with a "toString" key, a list nested a hundred deep, a megabyte of text); the chat
// shows them as labels, so a stored tool block carries plain JSON only: text where text is expected, nothing that
// pretends to be a method of the object, nothing deeper or longer than a label needs.
const STR_KEYS = new Set(['file_path', 'path', 'command', 'url', 'pattern', 'query', 'script', 'text', 'content', 'goal', 'name', 'title', 'op', 'action', 'keys', 'bot_name', 'description', 'prompt', 'old_string', 'new_string', 'glob', 'to', 'number', 'type', 'label', 'item']);
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'toJSON', 'toLocaleString', 'then']);
const MAX_DEPTH = 4, MAX_KEYS = 40, MAX_ITEMS = 40, MAX_STR = 2000;

const clip = (s, n = MAX_STR) => (s.length > n ? s.slice(0, n) + '…' : s);
/** Any value as short text, without ever calling a method of the value itself. */
export function asText(v, n = MAX_STR) {
  if (typeof v === 'string') return clip(v, n);
  if (v == null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return String(v);
  try { return clip(JSON.stringify(plain(v, 2)) ?? '', Math.min(n, 300)); } catch { return ''; }
}
/** A JSON value with only plain shapes: bounded depth, size and length; no method-like or prototype keys. */
export function plain(v, depth = MAX_DEPTH) {
  if (typeof v === 'string') return clip(v);
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean' || v == null) return v ?? null;
  if (typeof v !== 'object') return null;
  if (depth <= 0) return Array.isArray(v) ? [] : {};
  if (Array.isArray(v)) return v.slice(0, MAX_ITEMS).map((x) => plain(x, depth - 1));
  const out = {};
  let n = 0;
  for (const k of Object.keys(v)) {
    if (BAD_KEYS.has(k)) continue;
    if (++n > MAX_KEYS) break;
    out[k] = STR_KEYS.has(k) && typeof v[k] !== 'string' && !(k === 'action' && v[k] && typeof v[k] === 'object' && !Array.isArray(v[k])) ? asText(v[k]) : plain(v[k], depth - 1);
  }
  return out;
}
/** A tool call's arguments as a chat block keeps them. `clip` caps named fields further ({ content: 600 }). */
export function toolInput(input, clipTo = {}) {
  const inp = input && typeof input === 'object' && !Array.isArray(input) ? plain(input) : typeof input === 'string' && input ? { input: clip(input, 500) } : {};
  for (const [k, n] of Object.entries(clipTo)) if (typeof inp[k] === 'string') inp[k] = clip(inp[k], n);
  return inp;
}
/** A tool-use event of an engine as a chat block. */
export const toolBlock = (e, extra = {}, clipTo) => ({ type: 'tool', id: typeof e?.id === 'string' || typeof e?.id === 'number' ? e.id : '', name: asText(e?.name, 200), input: toolInput(e?.input, clipTo), ...extra });

/** A stored message made safe to send to the app: `blocks` is a list of objects with a text `type`; a text block has
 *  text; a tool block has a text name and plain input. Messages written by older versions (or edited by hand) are
 *  repaired when they are read, never dropped. */
export function cleanMessage(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const blocks = Array.isArray(m.blocks) ? m.blocks : [];
  let changed = !Array.isArray(m.blocks);
  const out = blocks.map((b) => {
    if (!b || typeof b !== 'object' || Array.isArray(b) || typeof b.type !== 'string') { changed = true; return { type: 'unknown' }; }
    if (b.type === 'text' && typeof b.text !== 'string') { changed = true; return { ...b, text: typeof b.text === 'number' && Number.isFinite(b.text) ? String(b.text) : '' }; }
    if (b.type === 'tool') {
      const c = { ...b, name: asText(b.name, 200), input: toolInput(b.input) };
      if (b.result != null && typeof b.result !== 'string') c.result = asText(b.result, 700);
      changed = true; // cheap enough to always rebuild a tool block
      return c;
    }
    return b;
  });
  return changed ? { ...m, blocks: out } : m;
}
