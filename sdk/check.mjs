// Is this a well-formed add-on? → a list of problems, each { level: 'error' | 'warning', text }. An empty list: it is.
// Used by the server when it loads an add-on (an add-on with an error is not loaded), by `witbox-addon check`, and by
// the tests. It looks at the description only and calls nothing of the add-on. Whoever calls it has already loaded
// the add-on's file (an import), so the file's top-level code has run by then: `witbox-addon check` is for an add-on
// whose code you trust.
const ID = /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/, KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/, TYPES = ['text', 'secret', 'toggle', 'select'];

export function check(def) {
  const out = [], err = (text) => out.push({ level: 'error', text }), warn = (text) => out.push({ level: 'warning', text });
  if (!def || typeof def !== 'object') return [{ level: 'error', text: 'the file has no default export that describes the add-on' }];
  if (typeof def.id !== 'string' || !ID.test(def.id)) err('id: small letters, digits and dashes, 2 to 32 characters');
  for (const k of ['name', 'description']) if (typeof def[k] !== 'string' || !def[k].trim()) err(`${k}: a text is needed`);
  for (const k of ['nameEn', 'descriptionEn']) if (typeof def[k] !== 'string' || !def[k].trim()) warn(`${k}: without it the English interface shows the Hebrew text`);
  if (def.version != null && !/^\d+\.\d+\.\d+$/.test(String(def.version))) warn('version: written as 1.0.0');
  const fields = def.fields == null ? [] : def.fields;
  if (!Array.isArray(fields)) err('fields: a list'); else {
    const seen = new Set();
    for (const f of fields) {
      if (!f || typeof f !== 'object') { err('fields: every field is an object'); continue; }
      if (typeof f.key !== 'string' || !KEY.test(f.key)) err(`field ${JSON.stringify(f.key)}: key is letters, digits and _`);
      else if (seen.has(f.key)) err(`field ${f.key}: the key is used twice`); else seen.add(f.key);
      if (!TYPES.includes(f.type)) err(`field ${f.key}: type is one of ${TYPES.join(', ')}`);
      if (typeof f.label !== 'string' || !f.label.trim()) err(`field ${f.key}: label is needed`);
      if (f.type === 'select' && !(Array.isArray(f.options) && f.options.length && f.options.every((o) => Array.isArray(o) && typeof o[0] === 'string'))) err(`field ${f.key}: options is a list of [value, hebrew, english]`);
      if (f.type === 'secret' && 'default' in f) err(`field ${f.key}: a secret has no default`);
      if (/token|key|secret|password/i.test(f.key) && f.type !== 'secret') warn(`field ${f.key}: it sounds like a secret but is not of type "secret" (it would be kept and shown as plain text)`);
    }
  }
  for (const k of ['init', 'changed', 'status', 'tools', 'prompt', 'models', 'provider', 'voice']) if (def[k] != null && typeof def[k] !== 'function') err(`${k}: a function`);
  if (def.actions != null) { if (!Array.isArray(def.actions)) err('actions: a list'); else for (const a of def.actions) if (!a || !KEY.test(String(a.name || '')) || typeof a.run !== 'function' || !a.label) err('actions: each has name, label and run()'); }
  // a connector (made with connector()): its commands
  if (def.connector) {
    const sp = def._spec;
    if (!sp || typeof sp.base !== 'function') err('a connector is made with connector() and has base()');
    else {
      const names = Object.keys(sp.commands || {});
      if (!names.length) err('a connector has at least one command');
      if (!names.some((n) => sp.commands[n].mode === 'read')) warn('a connector with no read command: a bot cannot look before it acts');
      for (const n of names) {
        const c = sp.commands[n];
        if (!KEY.test(n)) err(`command ${n}: its name is letters, digits and _`);
        if (!['read', 'write'].includes(c.mode)) err(`command ${n}: mode is "read" or "write" ("write" for anything that sends, changes or deletes: it is what makes the owner be asked)`);
        if (typeof c.run !== 'function') err(`command ${n}: run(api, args, ctx) is needed`);
        if (!c.help) err(`command ${n}: help (one line for the bot) is needed`);
        if (!c.sig) warn(`command ${n}: sig, such as "${n}(a, b?)", tells the bot its arguments`);
        if (c.mode === 'read' && /^(send|create|add|delete|remove|update|post|write|set|move|close|done|comment)(_|$)/i.test(n)) warn(`command ${n}: its name says it changes something, yet its mode is "read"`);
      }
      if (typeof sp.whoami !== 'function') warn('whoami(api): without it the card cannot say whether the token works');
      if (!fields.some((f) => f.type === 'secret')) warn('a connector with no secret field: is the service really open to everybody?');
    }
  }
  return out;
}
/** The problems as lines of text, errors first. */
export const report = (problems) => [...problems].sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1)).map((p) => `${p.level === 'error' ? 'ERROR  ' : 'warning'}  ${p.text}`).join('\n');
