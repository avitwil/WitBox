// The bot's own browser: one Google Chrome profile per bot (~/.witbox/chrome on its computer) and a channel to it that
// only that bot's computer user can reach (Chrome's debugging port on loopback — a container's loopback is its own; on
// the shared machine a firewall rule per user, see vm/pc-setup.sh). The server never opens that port itself: every
// request is run on the bot's computer, as the bot, by the helper vm/desktop/witbox.py (witbox-cdp rpc).
// What is read here — the address of the focused tab — is the trusted source for every "where would this be typed"
// check (vault, secure form, sign-in hand-off): it comes from the browser process, never from the model.
// A computer that was set up before this exists has no helper: every call then answers { ok: false, reason:
// 'not-provisioned' } and callers fall back to what they did before (typing through the desktop, approval cards that
// say the destination could not be verified).
//
// ---- Secrets typed into a page (vault_fill, secure_input): what is guaranteed, and what is not ------------------------
// GUARANTEED by WitBox: the value is never sent to a model, never written to a chat log, a session file or the server
// log, and never stored (a vault item stays sealed in the vault; a secure-form value lives in memory for the one
// request). A vault fill is approved by the owner per use (unless the owner chose "always" for that bot), is typed only
// into the site the item is saved for — the address is read from the browser by the server, never taken from the
// model — and only a bot the item belongs to can ask for it.
// REDUCED, not eliminated: reading the value back out of the page. From the moment the server types a secret the tab
// "holds" it (see "tabs that hold a typed secret" below for exactly when that ends): while any tab of the bot's browser
// holds one, the bot's browser tool and the helper on the bot's computer (witbox-cdp, and the connector library) refuse
// to return or script page content of any tab, and screenshots are withheld. The server itself submits the form right
// after typing (Enter, or a button the bot named); when the page does not move on, it empties the fields it typed and
// lets the tab go only when the value is nowhere in the browser — otherwise the owner is asked (release / keep
// protecting). Typing through the desktop (the destination could not be read) holds the tabs that turn out to carry the
// value, or the whole browser when nothing can be looked at. Chrome's password manager is off by policy (no "Save
// password?" bubble). On top of that every tool result is filtered for the values and their trivial encodings (mask.mjs).
// NOT GUARANTEED: a bot controls its own computer. A bot that deliberately attacks its own browser between the typing
// and the submit — talking to Chrome's debugging port directly, replacing the helper, installing an extension, reading
// process memory — can obtain what was typed into ITS browser; so can a malicious or compromised page (its own scripts
// see their own form), and so can the site after the submit. The hold stops accidental and casual read-back (a model
// that "just checks the field", an injected instruction that asks for .value) and shrinks the window to moments.
// Give a bot only the logins it needs, and keep the vault level at "ask".
import crypto from 'node:crypto';
import path from 'node:path';
import * as vm from './pc.mjs';
import { DATA } from './store.mjs';
import { writeAtomic, readJsonSafe } from './persist.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WHY = { 'pc-off': 'the computer is off', 'not-provisioned': 'this computer was set up before the browser channel existed (the owner updates it in Settings → Computer)', 'no-browser': 'Chrome is not running', 'no-channel': 'Chrome is running without the channel (it was started before the update, or the owner is signing in)', 'no-focus': 'no browser tab holds the keyboard focus' };
export const why = (r) => WHY[r?.reason] || r?.error || r?.reason || 'the browser could not be reached';

// ---- tabs that hold a typed secret ---------------------------------------------------------------------------------
// The hold is a property of the TAB, set by the server at the moment it types (and of the whole browser while any tab
// has one: a page of the same site can reach another tab — window.opener, BroadcastChannel, storage). It ends only
//   · when the top document of the tab goes elsewhere (another address or a new document) and none of the values the
//     server typed for this bot is in any field or the text of any frame of it (the helper looks: vm/desktop/witbox.py);
//   · right after the typing, when the page did not move on: the server empties the fields it typed into (the very
//     elements, kept by reference in the page's private script world, frame by frame) and finds the value nowhere —
//     a field the PAGE emptied, a copy elsewhere, a frame or a closed shadow root that cannot be read: still held;
//   · when the owner releases it from the chat card, or the tab is closed (the server closes it when wiping fails).
// A field that is merely empty never ends it. A "keep" the owner approved expires after holdOpts.keepMs (10 minutes).
// The server's key (per bot, random) and its records are kept in DATA (mode 600), never given to the bot: a request
// of the server carries the key (auth); a request made for the bot (its browser tool) does not, nor anything it runs.
export const holdOpts = { keepMs: 10 * 60000 }; // how long a "keep" the owner approved lasts
const HOLD_FILE = path.join(DATA, 'browser-holds.json');
const saved = readJsonSafe(HOLD_FILE, { fallback: null }) || {};
const keys = new Map(Object.entries(saved.keys || {})); // bot id → key
const holds = new Map(Object.entries(saved.holds || {}).map(([b, m]) => [b, new Map(Object.entries(m || {}))])); // bot id → Map(tab id | '*' → record)
const persistHolds = () => { try { writeAtomic(HOLD_FILE, JSON.stringify({ keys: Object.fromEntries(keys), holds: Object.fromEntries([...holds].filter(([, m]) => m.size).map(([b, m]) => [b, Object.fromEntries(m)])) })); } catch (e) { console.error('browser holds', e.message); } };
const keyOf = (bot) => { let k = keys.get(bot.id); if (!k) { keys.set(bot.id, (k = crypto.randomBytes(32).toString('base64url'))); persistHolds(); } return k; };
const markOf = (bot) => crypto.createHash('sha256').update(keyOf(bot)).digest('hex');
export const HELD_MSG = 'Your browser holds a secret that was typed for you, so no page content can be read or scripted and no screenshot is given until the page moves on. Submit the form (op click on its button), or open another page; if it stays, the user is asked to release it.';
// what the server typed for each bot (kept in memory by agent.mjs): the helper looks for these values
let valuesOf = () => [];
export const useValues = (fn) => { valuesOf = fn; };
let onRelease = () => {}; // (bot, record, why) — the chat card says what happened
export const onHoldEnd = (fn) => { onRelease = fn; };
/** Might a tab of this bot hold a typed secret? (the server's own record; cheap) */
export const holding = (bot) => (holds.get(bot.id)?.size || 0) > 0;
export const holdsOf = (bot) => [...(holds.get(bot.id) || new Map())].map(([id, h]) => ({ id, ...h }));
function noteHold(bot, id, rec) {
  let m = holds.get(bot.id); if (!m) holds.set(bot.id, (m = new Map()));
  m.set(id, { since: Date.now(), ...m.get(id), ...rec }); persistHolds();
  return m.get(id);
}
function endHold(bot, id, why) {
  const m = holds.get(bot.id), rec = m?.get(id); if (!rec) return;
  m.delete(id); persistHolds();
  try { onRelease(bot, { id, ...rec }, why); } catch (e) { console.error('hold card', e.message); }
}
/** Attach the chat card to a hold (so that it can say how the hold ended). */
export const setCard = (bot, id, card) => { const r = holds.get(bot.id)?.get(id); if (r) { r.card = card; persistHolds(); } };
const gone = (r) => !r.ok && (r.reason === 'pc-off' || r.reason === 'no-browser');
/** The tabs that still hold a secret, asked of the browser now (see the rule above). → [tab id | '*'] */
export async function heldTabs(bot) {
  const m = holds.get(bot.id); if (!m?.size) return [];
  const vals = valuesOf(bot);
  for (const [id, h] of [...m]) {
    if (id === '*') { // typed where the server could not see: hold the whole browser until a look finds the value nowhere
      const r = await rpc(bot, { op: 'scan', values: vals, mark: true, hold: markOf(bot) });
      if (r.ok && r.v >= 2) { for (const t of r.marked || []) noteHold(bot, t.id, { url: t.url, loader: t.loader, state: 'held', why: 'echo', site: h.site, card: h.card }); if (!r.pages.length && !r.unknown) endHold(bot, '*', 'verified'); else if (r.pages.length && !r.unknown) { m.delete('*'); persistHolds(); } }
      else if (gone(r)) endHold(bot, '*', 'closed');
      continue;
    }
    if (h.legacy) { const t = (await tabs(bot)).find((x) => x.id === id); if (!t || t.url !== h.url) endHold(bot, id, 'navigated'); continue; }
    if (h.state === 'kept' && Date.now() - (h.since || 0) > holdOpts.keepMs) { // the owner's "keep" is over: take the value back
      const r = await rpc(bot, { op: 'release', target: id, values: vals, hold: markOf(bot) });
      if (r.ok && r.clean) endHold(bot, id, 'expired'); else if (gone(r)) endHold(bot, id, 'closed'); else noteHold(bot, id, { state: 'held', why: 'expired' });
      continue;
    }
    const r = await rpc(bot, { op: 'held', target: id, url: h.url, loader: h.loader, values: vals, hold: markOf(bot) });
    if (r.ok && r.v >= 2) { if (!r.held) endHold(bot, id, r.gone ? 'closed' : 'navigated'); else if (r.why === 'echo' && (r.url !== h.url || r.loader !== h.loader)) noteHold(bot, id, { url: r.url, loader: r.loader, why: 'echo' }); }
    else if (gone(r) || /no tab is open/.test(r.error || '')) endHold(bot, id, 'closed');
  }
  return [...m.keys()];
}
/**
 * Take back what was typed into a tab: the fields are emptied, the browser is looked at again, and the tab is let go
 * when the value is nowhere — otherwise (close) the tab is closed. → 'released' | 'closed' | 'still'
 */
export async function release(bot, id, { close = true } = {}) {
  const h = holds.get(bot.id)?.get(id); if (!h) return 'released';
  if (id === '*') { const t = await heldTabs(bot); if (!t.includes('*')) return 'released'; endHold(bot, '*', 'owner'); return 'released'; }
  if (h.legacy) { await rpc(bot, { op: 'cdp', target: id, method: 'Runtime.evaluate', params: { expression: WIPE_PW } }); endHold(bot, id, 'owner'); return 'released'; }
  const r = await rpc(bot, { op: 'release', target: id, values: valuesOf(bot), hold: markOf(bot), close });
  if ((r.ok && r.clean) || gone(r)) { endHold(bot, id, r.released === 'closed' ? 'closed' : 'owner'); return r.released === 'closed' ? 'closed' : 'released'; }
  return 'still';
}
/** The owner's "release" on the chat card: every hold of this bot. → [{ id, result }] */
export async function releaseAll(bot) { const out = []; for (const { id } of holdsOf(bot)) out.push({ id, result: await release(bot, id, { close: true }) }); return out; }
/** The owner's "keep protecting": the holds stay; a kept one no longer expires on its own. */
export function keepAll(bot) { for (const { id, state } of holdsOf(bot)) if (state === 'kept') noteHold(bot, id, { state: 'held', why: 'owner' }); }
/**
 * After a value was typed through the desktop (the destination could not be read): look at every tab for it and hold
 * the ones that carry it; when the browser cannot be looked at, or a frame cannot be read, hold the whole browser.
 * → { held: bool, tabs: [id] }
 */
export async function blindHold(bot, values, site = '') {
  const r = await rpc(bot, { op: 'scan', values, mark: true, hold: markOf(bot) });
  if (r.ok && r.v >= 2) {
    for (const t of r.marked || []) noteHold(bot, t.id, { url: t.url, loader: t.loader, state: 'held', why: 'unverified', site });
    if (r.unknown || (r.pages.length && !(r.marked || []).length)) noteHold(bot, '*', { state: 'blind', why: 'unverified', site });
    return { held: !!(r.pages.length || r.unknown), tabs: (r.marked || []).map((t) => t.id) };
  }
  noteHold(bot, '*', { state: 'blind', why: r.reason || 'unverified', site });
  return { held: true, tabs: ['*'] };
}
const WIPE_PW = '(() => { for (const e of document.querySelectorAll("input[type=password]")) { e.value = ""; e.dispatchEvent(new Event("input", {bubbles: true})); } const a = document.activeElement; if (a && "value" in a) { a.value = ""; a.dispatchEvent(new Event("input", {bubbles: true})); } })()';

/**
 * One request to the helper on the bot's computer → its answer ({ ok, … } | { ok: false, reason | error }). Never throws.
 * asBot: the request is made for the bot (its browser tool): it goes without the server's key, so the helper refuses
 * it on a page that holds a typed secret.
 */
export async function rpc(bot, req, { timeout = 45000, asBot = false } = {}) {
  try {
    if (!bot?.pcUser || !(await vm.pcOn(bot))) return { ok: false, reason: 'pc-off' };
    if (asBot) { req = { ...req }; delete req.auth; delete req.hold; } else req = { ...req, auth: keyOf(bot) };
    const b64 = Buffer.from(JSON.stringify(req)).toString('base64').replace(/(.{76})/g, '$1\n');
    const r = await vm.pcExec(`command -v witbox-cdp >/dev/null 2>&1 || { echo '{"ok":false,"reason":"not-provisioned"}'; exit 0; }\nbase64 -d <<'WITBOX_REQ' | witbox-cdp rpc\n${b64}\nWITBOX_REQ`, { user: bot.pcUser, bot, timeout });
    const line = (r.stdout || '').trim().split('\n').pop();
    return JSON.parse(line);
  } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 200) }; }
}

/** A raw DevTools call, for server code only. */
export const cdp = async (bot, method, params = {}, target = null) => { const r = await rpc(bot, { op: 'cdp', method, params, ...(target ? { target } : {}) }); if (!r.ok) throw new Error(why(r)); return r.result; };
export const tabs = async (bot) => { const r = await rpc(bot, { op: 'tabs' }); return r.ok ? r.tabs : []; };

const parse = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x : null; } catch { return null; } };
/**
 * The tab that holds the keyboard focus on the bot's desktop → { ok: true, url, origin, host, title, id } — or
 * { ok: false, reason } when there is none (another program has the focus, the address bar does, Chrome is not running).
 */
export async function pageInfo(bot, { probe = false } = {}) {
  const r = await rpc(bot, { op: 'info', ...(probe ? { probe: true } : {}) });
  if (!r.ok) return r;
  const u = r.focused && parse(r.focused.url);
  if (!u) return { ok: false, reason: 'no-focus' };
  return { ok: true, url: u.href, origin: u.origin, host: u.hostname, title: String(r.focused.title || '').slice(0, 160), id: r.focused.id, held: !!r.held || !!holds.get(bot.id)?.has(r.focused.id), ...(probe ? { passwordField: !!r.password_field } : {}) };
}

// ---- which site is a saved login for? ---------------------------------------------------------------------------------
// The rule: the page's host must be the saved site's host or a subdomain of it ("www." of the saved site is ignored),
// over https — http only when the saved site itself says http:// — and on the saved port when it names one. A saved
// site that is not a host name ("my bank"), or that is a whole public suffix ("co.il", "github.io"), verifies nothing.
const SUFFIX = /^(?:[a-z]{2,24}|(?:co|com|org|net|gov|edu|ac|or|ne|go|gob|nom|mil|muni|k12|ltd|plc|me)\.[a-z]{2}|github\.io|gitlab\.io|herokuapp\.com|appspot\.com|web\.app|firebaseapp\.com|pages\.dev|workers\.dev|netlify\.app|vercel\.app|blogspot\.com|azurewebsites\.net|cloudfront\.net|amazonaws\.com|ngrok\.io|ngrok-free\.app|wixsite\.com|wordpress\.com)$/;
export function siteOf(site) {
  const s = String(site || '').trim().toLowerCase();
  if (!s || /\s/.test(s)) return null;
  const u = parse(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : 'https://' + s);
  if (!u) return null;
  const host = u.hostname.replace(/^www\./, '');
  const local = host === 'localhost' || /^[\d.]+$/.test(host) || host.includes(':');
  if (!local && (!host.includes('.') || SUFFIX.test(host))) return null;
  return { host, http: s.startsWith('http://'), port: u.port || '' };
}
/** → 'match' | 'mismatch' | 'unknown' (the saved site verifies nothing). */
export function siteMatch(site, pageUrl) {
  const s = siteOf(site), u = parse(pageUrl);
  if (!s || !u) return 'unknown';
  const h = u.hostname;
  if (!(h === s.host || h === 'www.' + s.host || h.endsWith('.' + s.host))) return 'mismatch';
  if (u.protocol !== 'https:' && !s.http) return 'mismatch';
  if (s.port && u.port !== s.port) return 'mismatch';
  return 'match';
}
/** What "save to vault" stores as the site of a page: its host (and scheme/port when they are not plain https). */
export const siteFor = (pageUrl) => { const u = parse(pageUrl); return !u ? '' : u.protocol === 'https:' && !u.port ? u.hostname.replace(/^www\./, '') : u.origin; };

// ---- starting and restarting Chrome ------------------------------------------------------------------------------------
const shq = (v) => "'" + String(v).replace(/'/g, "'\\''") + "'";
const sh = (bot, script, timeout = 40000) => vm.pcExec(script, { user: bot.pcUser, bot, timeout });
const START = (url) => `setsid google-chrome ${url ? shq(url) : ''} >/dev/null 2>&1 </dev/null &`;
// Asked to close through its own channel when it has one (a clean exit); otherwise SIGTERM, on which the browser
// process ends by itself and writes its cookies; only a hung one is killed.
const STOP = 'if pgrep -u "$(id -u)" -x chrome >/dev/null; then echo \'{"op":"cdp","method":"Browser.close"}\' | witbox-cdp rpc >/dev/null 2>&1; for i in $(seq 25); do pgrep -u "$(id -u)" -x chrome >/dev/null || break; sleep 0.2; done; fi; if pgrep -u "$(id -u)" -x chrome >/dev/null; then pkill -TERM -u "$(id -u)" -o -x chrome; for i in $(seq 60); do pgrep -u "$(id -u)" -x chrome >/dev/null || break; sleep 0.2; done; pkill -KILL -u "$(id -u)" -x chrome 2>/dev/null; sleep 0.3; fi; rm -f "$HOME/.witbox/chrome/DevToolsActivePort" "$HOME"/.witbox/chrome/Singleton*';
async function waitChannel(bot, secs = 25) {
  let r = { ok: false, reason: 'no-browser' };
  for (const t0 = Date.now(); Date.now() - t0 < secs * 1000; await sleep(600)) { r = await rpc(bot, { op: 'tabs' }); if (r.ok || r.reason === 'not-provisioned' || r.reason === 'pc-off') break; }
  return r;
}
/** Chrome is running with the bot's channel (started, or restarted when it runs without it). → { ok } | { ok: false, reason }. */
export async function ensure(bot, url = '') {
  await vm.ensureDesktop(bot);
  let r = await rpc(bot, { op: 'tabs' });
  if (r.ok || r.reason === 'not-provisioned') return r;
  if (r.reason === 'no-channel') await sh(bot, 'rm -f "$HOME/.witbox/chrome-plain"; ' + STOP + '\n' + START(url));
  else await sh(bot, 'rm -f "$HOME/.witbox/chrome-plain"\n' + START(url));
  return waitChannel(bot);
}

// ---- the sign-in hand-off ----------------------------------------------------------------------------------------------
// Google refuses a sign-in in a browser that is being driven: so for its pages Chrome is restarted WITHOUT the channel
// for as long as the owner signs in ("plain"), and with it again afterwards — the session lives in the profile.
const PLAIN = /(^|\.)(google\.[a-z.]{2,6}|youtube\.com|gmail\.com)$/;
export const plainFor = (url) => { const u = parse(url); return !!u && PLAIN.test(u.hostname); };
/** Open the page the owner will sign in on. → { plain, url, info } (info: what the server read from the browser, if it could). */
export async function handoffStart(bot, url) {
  await vm.ensureDesktop(bot);
  const u = url && parse(url) ? parse(url).href : '';
  if (u && plainFor(u)) {
    const r = await sh(bot, 'command -v witbox-cdp >/dev/null 2>&1 && { mkdir -p "$HOME/.witbox"; : > "$HOME/.witbox/chrome-plain"; }\n' + STOP + '\n' + START(u));
    return { plain: r.code === 0, url: u, info: { ok: false, reason: 'no-channel' } };
  }
  if (u) {
    const e = await ensure(bot, u);
    if (e.ok) await rpc(bot, { op: 'open', url: u, new: !(e.tabs || []).some((t) => t.url === u), wait: 12 }); else if (e.reason === 'not-provisioned') await sh(bot, START(u));
    if (!e.ok) await sleep(2500);
  }
  return { plain: false, url: u, info: await pageInfo(bot) };
}
/** The owner is done: bring the channel back if it was off, and read where the browser is now. Never a screenshot. */
export async function handoffEnd(bot, h) {
  if (h.plain) { await sh(bot, 'rm -f "$HOME/.witbox/chrome-plain"; ' + STOP + '\n' + START(h.url)); await waitChannel(bot); await sleep(2500); }
  const info = await pageInfo(bot, { probe: true });
  let hint = null;
  if (info.ok) hint = !info.passwordField && !/(log-?in|sign-?in|signup|auth|sso|challenge)/i.test(new URL(info.url).pathname);
  return { info, origin: info.ok ? info.origin : null, title: info.ok ? info.title : null, loggedInHint: hint };
}

// ---- typing values the model never sees -------------------------------------------------------------------------------
/**
 * Type into the focused tab through the browser itself (Input.insertText — real input, no clipboard), field after
 * field: a field with a selector is focused first, otherwise the first value goes to the focused field and each next
 * one follows a Tab. `expect` is the tab the destination was verified on. → { ok, typed, url } | { ok: false, error }.
 */
export async function type(bot, fields, expect, { secret = [], submit = false, keep = false, wait = 8, site = '' } = {}) {
  const values = secret.map((i) => String(fields[i]?.value ?? '')).filter(Boolean);
  const hold = secret.length ? { h: markOf(bot), secret, values: [...new Set([...values, ...valuesOf(bot)])], submit, keep, wait } : null;
  const r = await rpc(bot, { op: 'type', fields: fields.map((f) => ({ value: String(f.value), ...(f.selector ? { selector: String(f.selector) } : {}) })), ...(expect ? { expect } : {}), ...(hold ? { hold } : {}) }, { timeout: 60000 });
  if (!r.ok || !hold) return r;
  if (r.v >= 2) {
    if (r.hold === 'kept') noteHold(bot, r.id, { url: r.url0, loader: r.loader0, state: 'kept', site });
    else if (r.hold === 'held') noteHold(bot, r.id, { url: r.url || r.url0, loader: r.loader || r.loader0, state: 'held', why: r.why || 'still', site });
  } else if (r.hold === 'kept' || r.hold === 'cleared') { r.hold = r.hold === 'cleared' ? 'held' : r.hold; noteHold(bot, r.id, { url: r.url, state: r.hold, why: 'moved', site, legacy: true }); } // an older helper: an emptied field is not a release
  else if (r.hold === undefined) await settleLegacy(bot, r, hold); // a computer whose helper predates the hold: the server does what it can from here
  return r;
}
// The same steps with a helper that knows nothing of holds (a computer that was not updated yet): Enter through a raw
// DevTools call, a wait for the address to change, and password fields emptied when it did not. The tab is then held
// by the server's own record only — the bot's browser tool honours it; a shell on that computer does not.
async function settleLegacy(bot, r, hold) {
  const id = r.id, url0 = r.url; r.legacy = true; r.submitted = false;
  if (hold.submit === true) { for (const t of ['keyDown', 'keyUp']) await rpc(bot, { op: 'cdp', target: id, method: 'Input.dispatchKeyEvent', params: { type: t, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, ...(t === 'keyDown' ? { text: '\r' } : {}) } }); r.submitted = true; }
  for (const t0 = Date.now(); r.submitted && Date.now() - t0 < hold.wait * 1000; await sleep(500)) { const t = (await tabs(bot)).find((x) => x.id === id); if (!t || t.url !== url0) { r.hold = 'navigated'; r.url = t?.url || ''; return; } }
  if (hold.keep) { r.hold = 'kept'; noteHold(bot, id, { url: url0, state: 'kept', legacy: true }); return; }
  await rpc(bot, { op: 'cdp', target: id, method: 'Runtime.evaluate', params: { expression: WIPE_PW } }); r.hold = 'wiped';
}

// ---- typing that is checked -------------------------------------------------------------------------------------------
// Keys sent to the desktop (xdotool, or a paste for text that is not plain ASCII) are not looked at again: a wrong
// keyboard layout, a paste that did not land or a field that lost the focus leave a text nobody compared. When the
// keyboard focus is in a text field of a page in the bot's Chrome, the text is put in through Chrome itself — at the
// cursor, in place of the selection, exactly where the keys would have gone — and the field is read back and compared.
// Never for: a password field (it is not read back, so the old route types it), a page that holds a typed secret, text
// with Enter or Tab in it (those are keys, not text), and anything that is not an input or a textarea.
const TYPE_JS = `(t => { try {
  if (!document.hasFocus()) return { no: 'focus' };
  const e = document.activeElement; if (!e) return { no: 'focus' };
  const tag = e.tagName, ty = String(e.type || 'text').toLowerCase();
  if (tag !== 'INPUT' && tag !== 'TEXTAREA') return { no: 'kind' };
  if (tag === 'INPUT' && ty === 'password') return { no: 'password' };
  if (tag === 'INPUT' && !['text', 'search', 'email', 'url', 'tel', 'number'].includes(ty)) return { no: 'kind' };
  if (/password|one-time-code|cc-/.test(String(e.autocomplete || ''))) return { no: 'password' };
  if (e.readOnly || e.disabled) return { no: 'readonly' };
  const before = String(e.value); let a = null, b = null; try { a = e.selectionStart; b = e.selectionEnd; } catch (_) {}
  let done = false; try { done = document.execCommand('insertText', false, t); } catch (_) {}
  const after = String(e.value);
  if (!done && after === before) return { no: 'refused' };
  const want = a == null || b == null ? null : before.slice(0, a) + t + before.slice(b);
  const same = want == null ? after.includes(t) : after === want;
  return same ? { same: true } : { same: false, now: after.slice(0, 300), more: after.length > 300 };
} catch (x) { return { no: 'error' }; } })`;
/** → { ok: true, same, now } when the text went in through Chrome and was compared; { ok: false, reason } when this route does not apply (the caller types the old way). */
export async function typeChecked(bot, text) {
  text = String(text ?? '');
  if (!text || /[\n\r\t]/.test(text) || text.length > 20000) return { ok: false, reason: 'text' };
  const p = await pageInfo(bot); if (!p.ok || p.held) return { ok: false, reason: p.held ? 'held' : p.reason || 'no-focus' };
  let v; try { v = (await cdp(bot, 'Runtime.evaluate', { expression: `${TYPE_JS}(${JSON.stringify(text)})`, returnByValue: true, userGesture: true }, p.id))?.result?.value; } catch { return { ok: false, reason: 'cdp' }; }
  if (!v || v.no) return { ok: false, reason: v?.no || 'eval' };
  return { ok: true, same: v.same === true, now: v.same ? '' : String(v.now || ''), more: !!v.more, url: p.url };
}

// ---- the Google account of a bot's browser ------------------------------------------------------------------------------
/** { known: true, signedIn, emails[] } read from the profile's cookie jar (presence only), or { known: false, reason }. */
export async function google(bot) {
  const r = await rpc(bot, { op: 'google', emails: true });
  return r.ok ? { known: true, signedIn: !!r.signed_in, emails: r.emails || [] } : { known: false, reason: r.reason || 'error' };
}
