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
/** text with every form of every value replaced by `mark`. Values shorter than 4 characters are not masked (too common). */
export function hideValues(text, values, mark = '[hidden]') {
  let o = String(text ?? '');
  for (const v of [...new Set([...(values || [])].map(String))].filter((x) => x.length >= 4).sort((a, b) => b.length - a.length)) for (const re of patterns(v)) { re.lastIndex = 0; o = o.replace(re, mark); }
  return o;
}
