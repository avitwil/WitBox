// Checking what a client sent before it is stored. A wrong type, an unknown choice or an over-long value is a 400
// with a sentence a person can read — never a stored surprise that breaks a later request, and never a raw JS error.
export const CTL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
export const bad = (message, status = 400) => Object.assign(new Error(message), { status });
export const V = {
  // line: a name or a label — one line of visible text: no control characters (NUL, newline, escape…; N14)
  str: (max, { min = 0, line = false } = {}) => (v, k) => { if (typeof v !== 'string') throw bad(`${k} must be text`); if (v.length > max) throw bad(`${k} is too long (at most ${max} characters)`); if (v.trim().length < min) throw bad(`${k} cannot be empty`); if (line && CTL.test(v)) throw bad(`${k} cannot contain control characters (such as NUL, a line break or a tab)`); return v; },
  bool: () => (v, k) => { if (typeof v !== 'boolean') throw bad(`${k} must be true or false`); return v; },
  num: (min, max) => (v, k) => { const n = typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : v; if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) throw bad(`${k} must be a number from ${min} to ${max}`); return n; },
  oneOf: (list) => (v, k) => { if (!list.includes(v)) throw bad(`${k} must be one of: ${list.filter((x) => x != null).join(', ')}`); return v; },
  list: (item, max) => (v, k) => { if (!Array.isArray(v)) throw bad(`${k} must be a list`); if (v.length > max) throw bad(`${k} is too long (at most ${max} items)`); return v.map((x, i) => item(x, `${k}[${i}]`)); },
  obj: (spec) => (v, k) => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad(`${k} must be an object`); return pick(v, spec, k + '.'); },
  nullable: (inner) => (v, k) => (v == null || v === '' ? null : inner(v, k)),
  test: (fn, what) => (v, k) => { if (!fn(v)) throw bad(`${k} ${what}`); return v; },
  all: (...fs) => (v, k) => fs.reduce((x, f) => f(x, k), v),
};
/** The fields of `body` that `spec` knows, each checked (fields that are absent stay absent; unknown fields are ignored). */
export function pick(body, spec, prefix = '') {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('the request body must be a JSON object');
  const out = {};
  for (const [k, f] of Object.entries(spec)) if (Object.hasOwn(body, k) && body[k] !== undefined) out[k] = f(body[k], prefix + k);
  return out;
}
