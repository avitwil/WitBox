// Hiding a known secret value in text that goes to a model, a chat log or the server log — by VALUE, in the plain form
// and in the trivial re-encodings a script (or a provider echoing a request) produces: other letter case, reversed,
// with separators between the characters, base64, hex, URL-encoding, JSON-escaped, a list of character codes.
// This is defence in depth and is never sufficient on its own: anything that really transforms the value (a hash, a
// cipher, one character per call) passes. What keeps a typed secret from a bot is that the bot cannot read the page
// while it holds one (browser.mjs); what keeps an API key out of a message is that it is never put into one.
const esc = (c) => c.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&');
const SEP = '[\\s,;:._|/\\\\-]{0,3}';
const cache = new Map(); // value → [RegExp]

function patterns(v) {
  let p = cache.get(v); if (p) return p;
  const chars = [...v], bytes = Buffer.from(v, 'utf8');
  const loose = (cs) => cs.map(esc).join(SEP);
  const b64 = bytes.toString('base64').replace(/=+$/, ''), hex = [...bytes].map((b) => b.toString(16).padStart(2, '0'));
  const alts = new Set([
    loose(chars), loose([...chars].reverse()),                                  // plain, any case, spaced, reversed
    esc(b64) + '={0,2}', esc(b64.replace(/\+/g, '-').replace(/\//g, '_')),                 // base64, base64url (case-sensitive by nature; matched loosely here)
    hex.join('(?:[\\s:,-]|\\\\x|0x|%){0,2}'),                                    // hex, also "56 61", "\x56\x61", "%56%61"
    esc(encodeURIComponent(v)), esc(encodeURIComponent(v).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())), esc(JSON.stringify(v).slice(1, -1)),             // URL-encoded, JSON-escaped
    [...bytes].join('[\\s,;]{1,3}'),                                            // character codes: 86,97,117,…
  ]);
  if (cache.size > 500) cache.clear();
  p = [new RegExp([...alts].filter(Boolean).sort((a, b) => b.length - a.length).join('|'), 'gi')];
  cache.set(v, p); return p;
}
// Which typed values are masked at all: at least MIN_MASK characters and not a common token — a short or common value
// ("2026", "pass", "123456", "password") also appears in ordinary text, and masking it there mangles unrelated output
// (and WitBox's own sentences: "[hidden]word typed"). Such values still get every other protection of a typed secret.
export const MIN_MASK = 6;
const COMMON = new Set(['password', 'passw0rd', 'password1', '123456', '1234567', '12345678', '123456789', '1234567890', '654321', '111111', '000000', '123123', 'qwerty', 'qwertyuiop', 'abc123', 'abcdef', 'letmein', 'welcome', 'admin123', 'iloveyou', 'secret', 'changeme', 'monkey', 'dragon', 'football', 'baseball', 'sunshine', 'master', 'shadow', 'default', 'username', 'example', 'localhost', 'undefined', 'function']);
export const maskable = (v) => { const s = String(v ?? ''); return s.length >= MIN_MASK && !COMMON.has(s.toLowerCase()) && !/^(.)\1+$/.test(s); };
/**
 * text with every form of every maskable value replaced by `mark`. keep: fixed sentences of WitBox's own that are
 * never altered (a value that happens to occur inside one is left there: the sentence carries no data).
 */
export function hideValues(text, values, mark = '[hidden]', { keep = [] } = {}) {
  let o = String(text ?? '');
  const vs = [...new Set([...(values || [])].map(String))].filter(maskable).sort((a, b) => b.length - a.length);
  if (!vs.length) return o;
  const held = []; // WitBox's own sentences are set aside while masking, and put back unchanged
  for (const k of keep) if (k && o.includes(k)) o = o.split(k).join(`\u0000${held.push(k) - 1}\u0000`);
  for (const v of vs) for (const re of patterns(v)) { re.lastIndex = 0; o = o.replace(re, mark); }
  return held.length ? o.replace(/\u0000(\d+)\u0000/g, (m, i) => held[Number(i)] ?? m) : o;
}
