// Add-on packages: optional capabilities that plug into the server without touching its core.
// A package is a folder with an addon.mjs whose default export describes it (see docs/ADDONS.md):
//   <install>/addons/<id>/addon.mjs   packages that ship with WitBox
//   <data>/addons/<id>/addon.mjs      packages the owner of the server added
// A package is off until the user switches it on in Settings → Add-ons. Its secrets (API keys) are
// encrypted at rest with the vault key and never leave the server.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, DATA, state, save, emit, bus } from './store.mjs';
import { seal, open } from './vault.mjs';
import { check as checkAddon } from '../sdk/check.mjs';

const loaded = new Map(); // id -> { def, dir, ctx }
const INIT_S = Number(process.env.WITBOX_ADDON_INIT_S ?? 15);
const rec = (id) => ((state.addons ||= {})[id] ||= { enabled: false, settings: {}, secrets: {} });
const defaultsOf = (def) => Object.fromEntries((def.fields || []).filter((f) => f.type !== 'secret' && 'default' in f).map((f) => [f.key, f.default]));

function makeCtx(def) {
  const id = def.id;
  return {
    id,
    get dataDir() { const d = path.join(DATA, 'addon-data', id); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); return d; },
    get enabled() { return !!rec(id).enabled; },
    get settings() { return { ...defaultsOf(def), ...rec(id).settings }; },
    setSettings(p) { Object.assign(rec(id).settings, p); save(); emit('settings'); },
    secret(k) { const v = rec(id).secrets?.[k]; if (!v) return ''; try { return open(v); } catch { return ''; } },
    hasSecret(k) { return !!rec(id).secrets?.[k]; },
    language: () => (state.settings.language === 'en' ? 'en' : 'he'),
    log: (...a) => console.log(`[addon ${id}]`, ...a),
  };
}

// the server listens only after every switched-on add-on started: one whose init() never finishes is left out, not waited for
async function start(a) {
  if (a.inited) return; a.inited = true;
  let timer; const limit = INIT_S * 1000;
  try { await Promise.race([Promise.resolve().then(() => a.def.init?.(a.ctx)), new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error(`init() did not finish within ${INIT_S} s; the add-on is skipped`), { slow: true })), limit); })]); }
  catch (e) { if (e.slow) loaded.delete(a.def.id); throw e; } finally { clearTimeout(timer); }
}

export async function loadAddons() {
  for (const base of [path.join(ROOT, 'addons'), path.join(DATA, 'addons')]) {
    let names = []; try { names = fs.readdirSync(base); } catch {}
    // an add-on imports 'witbox-sdk' (sdk/): made reachable from this folder, wherever the folder is
    if (names.length) try { const nm = path.join(base, 'node_modules'), link = path.join(nm, 'witbox-sdk'), want = path.join(ROOT, 'sdk'); fs.mkdirSync(nm, { recursive: true }); let cur = ''; try { cur = fs.readlinkSync(link); } catch {} if (cur !== want) { fs.rmSync(link, { recursive: true, force: true }); fs.symlinkSync(want, link, 'dir'); } } catch (e) { if (base.startsWith(DATA)) console.error('add-ons: witbox-sdk could not be linked into', base, e.message); }
    for (const n of names) {
      if (n === 'node_modules') continue;
      const file = path.join(base, n, 'addon.mjs');
      if (!fs.existsSync(file)) continue;
      try {
        const def = (await import(pathToFileURL(file).href)).default;
        if (!def?.id || !/^[a-z0-9-]{2,32}$/.test(def.id) || loaded.has(def.id)) { console.error('add-on skipped (bad or duplicate id):', file); continue; }
        // a malformed add-on is not loaded, and says why (sdk/check.mjs; the same check as `node sdk/cli.mjs check`)
        const problems = checkAddon(def), errors = problems.filter((p) => p.level === 'error');
        if (errors.length) { console.error(`add-on skipped (${file}): ` + errors.map((p) => p.text).join('; ')); bus.emit('incident', { where: 'add-on', text: `add-on skipped (${file}): ` + errors.map((p) => p.text).join('; ') }); continue; }
        if (base.startsWith(DATA)) for (const p of problems) console.log(`[addon ${def.id}] ${p.text}`);
        const a = { def, dir: path.dirname(file), ctx: makeCtx(def), inited: false };
        loaded.set(def.id, a);
        // init() runs for an add-on that is switched on (AT-10): one that is off is listed in the settings and does
        // nothing until the owner switches it on (update() starts it then, once)
        if (a.ctx.enabled) await start(a);
        console.log(`add-on loaded: ${def.id} ${def.version || ''}${a.ctx.enabled ? ' (on)' : ''}`);
      } catch (e) { console.error('add-on failed to load:', file, e.message); bus.emit('incident', { where: 'add-on', text: `add-on failed to load: ${file}: ${e.message}` }); }
    }
  }
}

const active = () => [...loaded.values()].filter((a) => a.ctx.enabled);
const quiet = (fn, fallback) => { try { return fn(); } catch (e) { console.error('add-on error', e.message); return fallback; } };

// What the settings screen shows. Secrets are reported only as "set / not set".
export async function publicList() {
  const out = [];
  for (const { def, ctx } of loaded.values()) {
    let status = null; try { status = await def.status?.(ctx); } catch (e) { status = { lines: [{ ok: false, label: 'status', text: String(e.message) }] }; }
    out.push({
      id: def.id, name: def.name, nameEn: def.nameEn, description: def.description, descriptionEn: def.descriptionEn, version: def.version || '', icon: def.icon || 'plus',
      enabled: ctx.enabled, status, groups: def.groups || [], ...(def.connector ? { connector: def.connector } : {}),
      fields: (def.fields || []).map((f) => ({ ...f, value: f.type === 'secret' ? undefined : ctx.settings[f.key], set: f.type === 'secret' ? ctx.hasSecret(f.key) : undefined })),
      actions: (def.actions || []).map(({ run, ...a }) => a),
    });
  }
  return out;
}

export async function update(id, body = {}) {
  const a = loaded.get(id); if (!a) throw new Error('no such add-on');
  const r = rec(id), fields = a.def.fields || [];
  if ('enabled' in body) r.enabled = !!body.enabled;
  for (const [k, v] of Object.entries(body.settings || {})) {
    const f = fields.find((x) => x.key === k && x.type !== 'secret'); if (!f) continue;
    r.settings[k] = f.type === 'toggle' ? !!v : String(v ?? '').slice(0, 2000);
  }
  for (const [k, v] of Object.entries(body.secrets || {})) {
    if (!fields.some((x) => x.key === k && x.type === 'secret')) continue;
    if (v === '' || v == null) delete r.secrets[k]; else (r.secrets ||= {})[k] = seal(String(v).trim());
  }
  save();
  if (r.enabled && !a.inited) try { await start(a); } catch (e) { console.error('add-on init()', id, e.message); bus.emit('incident', { where: 'add-on', text: `add-on ${id}: ${e.message}` }); }
  try { await a.def.changed?.(a.ctx, body); } catch (e) { console.error('add-on changed()', id, e.message); }
  emit('settings');
}

export async function action(id, name, body) {
  const a = loaded.get(id); if (!a) throw new Error('no such add-on');
  const act = (a.def.actions || []).find((x) => x.name === name); if (!act) throw new Error('no such action');
  return act.run(a.ctx, body || {});
}

// ---- what add-ons contribute to the bots --------------------------------------
// Tools (added to every bot's own tool server). `kit` is the server's tool kit: { tool, z, txt, errOut, … }.
export const tools = (turn, kit) => active().flatMap((a) => quiet(() => a.def.tools?.(a.ctx, turn, kit) || [], []));
export const promptSections = (bot) => active().map((a) => quiet(() => a.def.prompt?.(a.ctx, bot) || '', '')).filter(Boolean).join('\n');
// Models a bot can run on, ids "addon:<addon>:<model>".
export const models = () => active().flatMap((a) => quiet(() => (a.def.models?.(a.ctx) || []).map((m) => ({ ...m, id: `addon:${a.def.id}:${m.id}`, addon: a.def.id })), []));
export function provider(modelId) {
  const m = /^addon:([a-z0-9-]+):(.+)$/.exec(modelId || ''); if (!m) return null;
  const a = loaded.get(m[1]);
  if (!a?.ctx.enabled || !a.def.provider) throw new Error(state.settings.language === 'en' ? `The add-on "${a?.def.nameEn || m[1]}" that provides this bot's model is switched off. Switch it on in Settings → Add-ons, or choose another model in the bot's settings.` : `התוספת "${a?.def.name || m[1]}" שמספקת את המודל של הבוט הזה כבויה. מפעילים אותה בהגדרות ← תוספות, או בוחרים מודל אחר בהגדרות הבוט.`);
  return { provider: 'addon:' + m[1], ...a.def.provider(a.ctx, m[2]) };
}
// Speech engines for voice chat: the first active add-on that offers one.
export function voice() { for (const a of active()) { const v = quiet(() => a.def.voice?.(a.ctx), null); if (v) return v; } return null; }

/** A WitBox connector (wbconnector.mjs) by its add-on id, or null. */
export const connectorOf = (id) => loaded.get(id)?.def.connector || null;
