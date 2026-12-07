// WitBox connectors: a service every bot can use, on any model, through one sign-in.
//
// A connector is an add-on package (addons/<id>/addon.mjs, Settings → Add-ons) made with connector() below. The owner
// switches it on and pastes the service's own access token once; the token is kept encrypted on the server (the
// add-on's secrets) and never reaches a bot or a model: the server makes the calls itself, to the service's own
// addresses only, and hands the bot the answer. What each bot may do with a connector is the owner's choice per bot,
// in the connector's card: no access · read · read and write (asking before a write, or not) — the same model as
// every other connector (agent.mjs connPerm / connectorGate), under the key own_wb_<id>.
//
// To a bot a connector is ONE tool, wb_<id>, taking { command, args }: the commands are listed in the tool's
// description, so a connector costs a bot a few lines however many commands it has. Whatever a connector brings back
// is outside content: it reaches the bot marked as information, never as an instruction (engine/untrusted.mjs).
//
// spec: { id, name, nameEn, description, descriptionEn, icon?, tokenHelp?, tokenHelpEn?,
//         fields?: [{ key, type, label, labelEn, hint?, hintEn? }]   (default: one secret, "token")
//         base(ctx) → 'https://api…'            the address every call goes to
//         headers(ctx) → { authorization: … }   how the token is shown to the service
//         whoami(api) → 'name'                  a read that proves the token works (the card's status line)
//         commands: { name: { mode: 'read'|'write', sig: 'name(a, b?)', help: 'what it does', verb?, item?(args), run(api, args, ctx) } } }
import { assertNotLinkLocal } from './safefetch.mjs';

export const keyOf = (id) => 'own_wb_' + id;
const MAX_OUT = 14000, MAX_BODY = 3_000_000;

/** A bot's access to a connector, read from the bot itself (as agent.mjs connPerm does for an own_ key). */
export function permOf(bot, id) {
  const own = bot?.connPerms?.[keyOf(id)], d = bot?.connDefault || {};
  return own ? { level: own.level || 'write', ask: own.ask !== false } : { level: d.level || 'write', ask: d.ask !== false };
}

/** The caller a connector's commands use: api(path, { method, query, json, form, headers }) → the parsed answer. */
export function makeApi(spec, ctx, { base: over } = {}) {
  const base = String(over || spec.base(ctx) || '').replace(/\/+$/, '');
  const api = async (p, { method = 'GET', query, json, form, headers, raw = false, timeout = 30000 } = {}) => {
    if (!/^https?:\/\//i.test(base)) throw new Error(`${spec.nameEn || spec.name}: no address is set`);
    const u = new URL(base + (String(p).startsWith('/') ? '' : '/') + p);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
    if (u.origin !== new URL(base).origin) throw new Error('a connector calls its own service only');
    await assertNotLinkLocal(u);
    let r;
    try {
      r = await fetch(u, { method, redirect: 'error', signal: AbortSignal.timeout(timeout),
        headers: { accept: 'application/json', 'user-agent': 'WitBox', ...(spec.headers?.(ctx) || {}), ...(json !== undefined ? { 'content-type': 'application/json' } : form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...(headers || {}) },
        body: json !== undefined ? JSON.stringify(json) : form ? new URLSearchParams(form).toString() : undefined });
    } catch (e) { throw new Error(`${spec.nameEn || spec.name}: the service could not be reached (${e.name === 'TimeoutError' ? 'no answer in time' : e.cause?.code || e.name})`); }   // never the address: it can carry the token
    const buf = Buffer.from(await r.arrayBuffer()).subarray(0, MAX_BODY), text = buf.toString('utf8');
    let body = null; try { body = text ? JSON.parse(text) : null; } catch {}
    if (!r.ok) {
      const why = body && (body.message || body.error_description || body.description || (typeof body.error === 'string' ? body.error : body.error?.message) || body.errorMessages?.join('; ') || body.errors?.[0]?.message);
      const e = new Error(`${spec.nameEn || spec.name} answered ${r.status}${why ? ': ' + String(why).slice(0, 300) : ''}${r.status === 401 || r.status === 403 ? '. The access token may be wrong, expired, or without permission for this (the owner sets it in Settings → Add-ons).' : ''}`);
      e.status = r.status; throw e;
    }
    return raw ? text : body ?? text;
  };
  api.base = base;
  return api;
}

const short = (v, n = 300) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > n ? s.slice(0, n) + '…' : s; };
/** A text cut to what a bot should read of one field. */
export const clip = (s, n = 600) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; };

export function connector(spec) {
  const id = spec.id, key = keyOf(id), title = spec.nameEn || spec.name, names = Object.keys(spec.commands);
  const fields = spec.fields || [{ key: 'token', type: 'secret', label: 'אסימון גישה', labelEn: 'Access token', hint: spec.tokenHelp || '', hintEn: spec.tokenHelpEn || spec.tokenHelp || '' }];
  const ready = (ctx) => fields.filter((f) => f.type === 'secret' && !f.optional).every((f) => ctx.hasSecret(f.key)) && fields.filter((f) => f.type !== 'secret' && f.required).every((f) => String(ctx.settings[f.key] || '').trim());
  let seen = { at: 0, sig: '', lines: null };
  const listing = names.map((n) => `${spec.commands[n].sig || n}${spec.commands[n].mode === 'write' ? ' ✎' : ''}: ${spec.commands[n].help}`).join(' · ');
  return {
    id, name: spec.name, nameEn: spec.nameEn, description: spec.description, descriptionEn: spec.descriptionEn, version: spec.version || '1.0.0', icon: spec.icon || 'plug',
    connector: { key, commands: names.map((n) => ({ name: n, mode: spec.commands[n].mode })) }, _spec: spec,
    fields,
    async status(ctx) {
      if (!ready(ctx)) return { lines: [{ ok: false, label: ctx.language() === 'en' ? 'Account' : 'חשבון', text: ctx.language() === 'en' ? 'not connected yet' : 'עוד לא מחובר' }] };
      const sig = JSON.stringify(ctx.settings) + fields.filter((f) => f.type === 'secret').map((f) => ctx.hasSecret(f.key)).join();
      if (seen.lines && seen.sig === sig && Date.now() - seen.at < 60000) return { lines: seen.lines };
      let lines;
      try { const who = spec.whoami ? await spec.whoami(makeApi(spec, ctx), ctx) : ''; lines = [{ ok: true, label: ctx.language() === 'en' ? 'Account' : 'חשבון', text: (ctx.language() === 'en' ? 'connected' : 'מחובר') + (who ? ': ' + clip(who, 60) : '') }]; }
      catch (e) { lines = [{ ok: false, label: ctx.language() === 'en' ? 'Account' : 'חשבון', text: clip(String(e.message || e), 160) }]; }
      seen = { at: Date.now(), sig, lines };
      return { lines };
    },
    changed() { seen = { at: 0, sig: '', lines: null }; },
    prompt(ctx, bot) {
      if (!ready(ctx) || permOf(bot, id).level === 'none') return '';
      return `- ${title}: the user's ${title} account, through the tool mcp__bot__wb_${id} (see its description for the commands).\n`;
    },
    tools(ctx, turn, kit) {
      if (!ready(ctx) || !kit.conn || kit.conn.perm(key).level === 'none') return [];
      const { tool, z, errOut, safe } = kit;
      return [tool('wb_' + id, `${title}, the user's account (shared by the bots the user allowed). Call with command and args (an object). Commands — ${listing}. ✎ = changes something: the user may be asked first.`,
        { command: z.string(), args: z.record(z.any()).optional() },
        safe(async (a) => {
          const name = String(a.command || '').trim(), cmd = Object.hasOwn(spec.commands, name) ? spec.commands[name] : null, args = a.args && typeof a.args === 'object' ? a.args : {};
          if (!cmd) return errOut(`${title} has no command "${short(name, 40)}". Commands: ${names.join(', ')}.`);
          const cp = kit.conn.perm(key);
          if (cp.level === 'none') return errOut(`${title} is turned off for this bot. Tell the user they can change it in Settings → Add-ons → ${title}.`);
          if (cmd.mode === 'write') {
            if (cp.level === 'read') return errOut(`This bot has read-only access to ${title}. Do not retry. Tell the user they can allow writing in Settings → Add-ons → ${title}.`);
            const item = clip(cmd.item ? cmd.item(args) : Object.entries(args).map(([k, v]) => `${k}: ${short(v, 120)}`).join(' · '), 300);
            if (!(await kit.conn.gate(key, `own:wb_${id}:${name}`, { label: `${title} · ${cmd.verb || name.replace(/_/g, ' ')}`, item }))) return errOut('The user did not approve this action. Do not retry it or similar actions in this turn; tell the user briefly.');
          }
          let out;
          try { out = await cmd.run(makeApi(spec, ctx), args, ctx); }
          catch (e) { return errOut(clip(String(e.message || e), 600)); }
          const text = typeof out === 'string' ? out : JSON.stringify(out, null, 1);
          return kit.conn.out(title, text.length > MAX_OUT ? text.slice(0, MAX_OUT) + `\n…[cut: ${text.length} characters. Ask for less (a limit, a narrower query)]` : text || '(nothing)');
        }))];
    },
  };
}

/** A required argument, as text; the error names it for the bot. */
export function need(args, name) { const v = args?.[name]; if (v === undefined || v === null || String(v).trim() === '') throw new Error(`"${name}" is required`); return String(v).trim(); }
export const num = (v, d, max) => Math.max(1, Math.min(max, Number(v) || d));
