// Vault: logins and contact details the bots may use. Secrets are encrypted at rest (AES-256-GCM, key in
// data/vault.key, mode 600) and are never sent to the model — a bot can only ask for one to be typed into its desktop.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA, uid } from './store.mjs';
import * as persist from './persist.mjs';

const FILE = path.join(DATA, 'vault.json'), KEYF = path.join(DATA, 'vault.key');
// The key is made once and never replaced: a new key over an existing one would make every sealed password and API key
// unreadable. It is created complete or not at all (a temporary file, linked into place only when no key exists).
// A key file that is there but damaged (not 32 bytes) is never "repaired" — the owner is told and can put it back.
let keyBuf = null;
const keyFail = (why) => Object.assign(new Error(`data/vault.key ${why}: saved passwords and API keys cannot be opened. Put the key file back from a backup (the app's banner says more).`), { status: 409 });
function key() {
  if (keyBuf) return keyBuf;
  let k = null; try { k = fs.readFileSync(KEYF); } catch (e) { if (e.code !== 'ENOENT') throw keyFail('cannot be read (' + e.code + ')'); }
  if (k && k.length !== 32) { if (!persist.issue('vault-key')) persist.addIssue({ id: 'vault-key', file: 'vault.key', kind: 'missing-key', frozen: true, error: `the key file is damaged (${k.length} bytes instead of 32)` }); throw keyFail('is damaged'); }
  if (!k) {
    if (persist.isFrozen('vault-key')) throw keyFail('is missing');
    const tmp = KEYF + '.' + process.pid + '.new'; fs.writeFileSync(tmp, crypto.randomBytes(32), { mode: 0o600 });
    try { fs.linkSync(tmp, KEYF); } catch (e) { if (e.code !== 'EEXIST') throw e; } finally { fs.rmSync(tmp, { force: true }); }
    k = fs.readFileSync(KEYF); if (k.length !== 32) throw keyFail('is damaged');
  }
  return (keyBuf = k);
}
export const seal = (s) => { const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', key(), iv); const d = Buffer.concat([c.update(String(s), 'utf8'), c.final()]); return [iv, c.getAuthTag(), d].map((b) => b.toString('base64')).join('.'); };
export const open = (s) => { const [iv, tag, d] = String(s).split('.').map((x) => Buffer.from(x, 'base64')); const c = crypto.createDecipheriv('aes-256-gcm', key(), iv); c.setAuthTag(tag); return Buffer.concat([c.update(d), c.final()]).toString('utf8'); };
// vault.json: a list of items. A damaged file is never replaced by an empty vault (persist.mjs: backups, recovery);
// one damaged item is left out with a notice, the others stay usable.
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
export const validVault = (v) => (Array.isArray(v) ? true : 'the top level is not a list');
const goodItem = (it) => isObj(it) && typeof it.id === 'string' && !!it.id && ['login', 'contact'].includes(it.kind) && (it.secret == null || (isObj(it.secret) && Object.values(it.secret).every((x) => typeof x === 'string')));
let items = [];
{
  const r = persist.loadFile(FILE, { id: 'vault', validate: validVault });
  if (r.value) {
    items = r.value.filter(goodItem);
    for (const it of items) for (const k of ['site', 'username', 'note', 'label', 'name', 'email', 'phone', 'address']) if (it[k] != null && typeof it[k] !== 'string') it[k] = String(it[k]).slice(0, 500);
    const bad = r.value.length - items.length;
    if (bad) { const copy = persist.copyAside(FILE, 'before-repair'); console.error(`[start-up] vault.json: ${bad} damaged item(s) were left out${copy ? ' (the file as it was is kept as ' + copy + ')' : ''}`); persist.addIssue({ id: 'vault-repaired', file: 'vault.json', kind: 'repaired', detail: bad + ' item(s)', copy }); }
  }
  // sealed secrets with no key to open them: a new key would silently orphan them — the owner decides
  if (!fs.existsSync(KEYF) && items.some((it) => it.secret && Object.keys(it.secret).length)) { console.error('[start-up] data/vault.key is missing but vault.json holds sealed passwords; no new key is made until the owner chooses'); persist.addIssue({ id: 'vault-key', file: 'vault.key', kind: 'missing-key', frozen: true, error: 'the key file is missing' }); }
}
persist.guard(FILE);
const save = () => persist.saveFile(FILE, JSON.stringify(items, null, 1), { id: 'vault' });
/** The owner chose to start without the old key: a new one may be made (what was sealed with the old one stays unreadable). */
export const forgetKey = () => { keyBuf = null; };
export const recovery = { file: FILE, keyFile: KEYF, validate: validVault, write: () => save() };

// kinds: login {site, username, password, note} · contact {label, name, email, phone, address}
const SECRET = ['password'];
const pub = (it) => { const { secret, ...rest } = it; return { ...rest, hasPassword: !!secret?.password }; };
export const list = () => items.map(pub);
export const get = (id) => items.find((x) => x.id === id);
export function upsert(id, body) {
  if (persist.isFrozen('vault')) return save(); // throws the recovery error before anything is changed in memory
  let it = id ? get(id) : null;
  if (!it) { it = { id: uid(10), kind: body.kind === 'contact' ? 'contact' : 'login', created: Date.now(), secret: {} }; items.push(it); }
  for (const k of ['site', 'username', 'note', 'label', 'name', 'email', 'phone', 'address']) if (k in body) it[k] = String(body[k] ?? '').slice(0, 500);
  if ('bots' in body) it.bots = Array.isArray(body.bots) ? body.bots.map(String).slice(0, 200) : null; // null: every bot may use it
  for (const k of SECRET) if (typeof body[k] === 'string' && body[k] !== '') (it.secret ||= {})[k] = seal(body[k]);
  it.updated = Date.now(); save();
  return pub(it);
}
export function remove(id) { const next = items.filter((x) => x.id !== id); persist.saveFile(FILE, JSON.stringify(next, null, 1), { id: 'vault' }); items = next; }
export function reveal(id, field = 'password') { const it = get(id); if (!it?.secret?.[field]) return null; return open(it.secret[field]); }
// A bot may use an item when the item is open to all bots (no list) or names that bot.
export const allowed = (it, botId) => !Array.isArray(it?.bots) || it.bots.includes(botId);
// What a bot may see: its own items, without secrets.
export const forBot = (botId) => items.filter((it) => allowed(it, botId)).map((it) => (it.kind === 'login' ? { id: it.id, kind: 'login', site: it.site, username: it.username, note: it.note, has_password: !!it.secret?.password } : { id: it.id, kind: 'contact', label: it.label, name: it.name, email: it.email, phone: it.phone, address: it.address }));
