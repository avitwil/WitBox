// What went wrong with a model call, in terms the server can act on. kind:
//   auth (bad or missing key — never retried, never failed over) · billing (out of credit) · rate_limit · overloaded ·
//   server_error · timeout (also: could not connect) · model_not_found · context_overflow (compact and retry) ·
//   bad_request · aborted · empty (an answer with nothing in it: fails over) · unknown.
// The idea of classifying before deciding what to do comes from Hermes Agent's error classifier (see THIRD_PARTY.md).
import { hideValues } from '../mask.mjs';
// Keys this server holds (every connection's own key is noted when it is read): hidden BY VALUE wherever an error text
// goes — a provider that echoes the key back in its error is the usual way one reaches a chat or a log — in plain
// form and in the common re-encodings. The prefix patterns stay for keys that are not ours (pasted into a URL, …).
const held = new Set();
export const noteSecret = (v) => { if (typeof v === 'string' && v.length >= 8) held.add(v); };
/** Any text that may reach a chat or a log, with every key this server holds (and key-shaped strings) hidden. */
export const mask = (s) => (held.size ? hideValues(s, held, '[key hidden]') : String(s || '')).replace(/\b(sk|key|pk|rk|xai|gsk|hf|or)[-_][\w-]{8,}/gi, '$1-…').replace(/\b(AIza[\w-]{6})[\w-]{20,}/g, '$1…').replace(/(bearer\s+)[\w.~+/-]{8,}/gi, '$1…').replace(/([?&](?:key|api_key|token)=)[^&\s]+/gi, '$1…');

export class ProviderError extends Error {
  constructor(message, { status = 0, kind, retryAfterMs = 0, provider = '' } = {}) {
    super(mask(message).slice(0, 600)); this.name = 'ProviderError'; this.status = status; this.provider = provider;
    this.kind = kind || classify({ status, message }); this.retryAfterMs = retryAfterMs;
  }
}

const RX = [
  ['context_overflow', /context.{0,20}(length|window|limit)|maximum context|too many tokens|prompt is too long|input is too long|exceeds? the (model'?s )?(max|context)|reduce the length|request too large for/i],
  ['billing', /insufficient.{0,12}(quota|credit|balance|funds)|billing|payment required|out of credits?|exceeded your current quota|credit balance is too low/i],
  ['rate_limit', /rate.?limit|too many requests|quota|usage limit|limit reached|hit your .{0,20}limit|resource.?exhausted|throttl/i],
  ['overloaded', /overloaded|over capacity|capacity|temporarily unavailable|service unavailable|try again later/i],
  ['auth', /invalid.{0,12}(api.?key|x-api-key|token|credential)|incorrect api key|unauthori[sz]ed|authentication|permission.?denied|forbidden|not logged in|please run \/login/i],
  ['model_not_found', /model.{0,40}(not found|does not exist|not exist|unknown|not available|not supported)|no such model|invalid model/i],
  ['timeout', /timed? ?out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|network|terminated|other side closed/i],
  ['server_error', /internal server error|bad gateway|upstream|api error: 5\d\d/i],
];
/** Classify an HTTP status + message, an Error, or the error text of a finished run. */
export function classify(x) {
  if (x instanceof ProviderError) return x.kind;
  const status = Number(x?.status) || Number((String(x?.message || x).match(/\b(?:api error|http|status)[: ]+(\d{3})\b/i) || [])[1]) || 0, msg = String(x?.message ?? x ?? '');
  if (x?.name === 'AbortError' || /\baborted\b/i.test(msg) && !status) return 'aborted';
  const byText = (RX.find(([, re]) => re.test(msg)) || [])[0];
  if (status === 401) return 'auth';
  if (status === 402) return 'billing';
  if (status === 403) return byText === 'rate_limit' || byText === 'billing' ? byText : 'auth';
  if (status === 404) return 'model_not_found';
  if (status === 408 || status === 504) return 'timeout';
  if (status === 413) return 'context_overflow';
  if (status === 429) return byText === 'billing' ? 'billing' : 'rate_limit';
  if (status === 503 || status === 529) return 'overloaded';
  if (status >= 500) return 'server_error';
  if (status === 400 || status === 422) return byText === 'context_overflow' || byText === 'model_not_found' || byText === 'billing' ? byText : 'bad_request';
  return byText || 'unknown';
}
// Worth trying another model for: the request itself was fine, this model or account cannot serve it now.
export const failsOver = (kind) => ['rate_limit', 'billing', 'overloaded', 'server_error', 'timeout', 'model_not_found', 'empty'].includes(kind);
// Worth repeating against the same model after a short pause.
export const transient = (kind) => ['overloaded', 'server_error', 'timeout'].includes(kind);

/** A message for the owner of the server, in the app's language. Never contains a key. */
export function explain(e, en, label = '') {
  const k = classify(e), who = label ? ` (${label})` : '';
  // a failure that comes with its own words for the owner (the CLI engine: not signed in, plan, agent missing…)
  if (e?.hint) { const h = en ? e.hint.en : e.hint.he, raw = mask(e.message || '').slice(0, 300); return raw && raw !== e.why && !h.includes(raw) ? `${h} — ${raw}` : h; }
  const t = {
    auth: en ? `The API key was rejected${who}. Check it in Settings → Providers.` : `מפתח ה-API נדחה${who}. בודקים אותו בהגדרות ← ספקים.`,
    billing: en ? `The account is out of credit${who}.` : `נגמר האשראי בחשבון${who}.`,
    rate_limit: en ? `The provider's rate limit or quota was reached${who}.` : `הגענו למגבלת הקצב או המכסה של הספק${who}.`,
    overloaded: en ? `The provider is overloaded right now${who}.` : `הספק עמוס כרגע${who}.`,
    server_error: en ? `The provider had an internal error${who}.` : `תקלה פנימית אצל הספק${who}.`,
    timeout: en ? `The provider did not answer${who}.` : `הספק לא ענה${who}.`,
    model_not_found: en ? `The model does not exist on this connection${who}.` : `המודל לא קיים בחיבור הזה${who}.`,
    empty: en ? `The model returned nothing${who}. Send the message again, or choose another model.` : `המודל לא החזיר דבר${who}. שולחים שוב, או בוחרים מודל אחר.`,
    context_overflow: en ? `The conversation is too long for this model${who}.` : `השיחה ארוכה מדי למודל הזה${who}.`,
  }[k];
  const raw = mask(e?.message || e).slice(0, 300);
  return t ? `${t} ${raw && !t.includes(raw) ? '— ' + raw : ''}`.trim() : raw;
}
export const _mask = mask;
