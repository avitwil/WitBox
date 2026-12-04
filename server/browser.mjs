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
// REDUCED, not eliminated: reading the value back out of the page. From the moment the server types a secret until
// the page moves on, the tab "holds" it: the bot's browser tool and the helper on the bot's computer (witbox-cdp, and
// the connector library) refuse to return or script that page's content, screenshots are withheld, and the server
// itself submits the form (Enter, or a button the bot named) right after typing. If the page then still has the
// value, the server empties the fields it typed — unless the owner approved, on a card, leaving it there. On top of
// that every tool result is filtered for the value and its trivial encodings (mask.mjs).
// NOT GUARANTEED: a bot controls its own computer. A bot that deliberately attacks its own browser between the typing
// and the submit — talking to Chrome's debugging port directly, replacing the helper, installing an extension, reading
// process memory — can obtain what was typed into ITS browser; so can a malicious or compromised page (its own scripts
// see their own form), and so can the site after the submit. The hold stops accidental and casual read-back (a model
// that "just checks the field", an injected instruction that asks for .value) and shrinks the window to moments.
// Give a bot only the logins it needs, and keep the vault level at "ask".
import crypto from 'node:crypto';
import * as vm from './pc.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WHY = { 'pc-off': 'the computer is off', 'not-provisioned': 'this computer was set up before the browser channel existed (the owner updates it in Settings → Computer)', 'no-browser': 'Chrome is not running', 'no-channel': 'Chrome is running without the channel (it was started before the update, or the owner is signing in)', 'no-focus': 'no browser tab holds the keyboard focus' };
export const why = (r) => WHY[r?.reason] || r?.error || r?.reason || 'the browser could not be reached';

// ---- tabs that hold a typed secret ---------------------------------------------------------------------------------
// The server's key for a bot's hold markers: random, in memory only, never given to the bot. A request of the server
// carries it (auth); a request made for the bot (its browser tool) does not, and neither can anything the bot runs.
const keys = new Map(), holds = new Map(); // bot id → key · bot id → Map(tab id → { url, since, legacy })
const keyOf = (bot) => { let k = keys.get(bot.id); if (!k) keys.set(bot.id, (k = crypto.randomBytes(32).toString('base64url'))); return k; };
const markOf = (bot) => crypto.createHash('sha256').update(keyOf(bot)).digest('hex');
export const HELD_MSG = 'This page holds a secret that was typed for you, so its content cannot be read or scripted and no screenshot is given until the form is submitted. Submit it (op click on its button), or open another page.';
/** Might a tab of this bot hold a typed secret? (the server's own record; cheap) */
export const holding = (bot) => (holds.get(bot.id)?.size || 0) > 0;
const noteHold = (bot, id, url, legacy = false) => { let m = holds.get(bot.id); if (!m) holds.set(bot.id, (m = new Map())); m.set(id, { url, since: Date.now(), legacy }); };
/** The tabs that still hold a secret, asked of the browser now (a page that moved on, or whose fields are empty, is let go). → [tab id] */
export async function heldTabs(bot) {
  const m = holds.get(bot.id); if (!m?.size) return [];
  for (const [id, h] of [...m]) {
    if (h.legacy) { const t = (await tabs(bot)).find((x) => x.id === id); if (!t || t.url !== h.url || Date.now() - h.since > 10 * 60000) m.delete(id); continue; }
    const r = await rpc(bot, { op: 'held', target: id });
    if (r.ok ? !r.held : r.reason === 'pc-off' || r.reason === 'no-browser' || /no tab is open/.test(r.error || '')) m.delete(id);
  }
  return [...m.keys()];
}
/** Take back what was typed into a tab (the fields are emptied) and let the tab go. */
export async function release(bot, id) {
  const h = holds.get(bot.id)?.get(id); if (!h) return;
  if (h.legacy) await rpc(bot, { op: 'cdp', target: id, method: 'Runtime.evaluate', params: { expression: WIPE_PW } }); else await rpc(bot, { op: 'release', target: id });
  holds.get(bot.id)?.delete(id);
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
export async function type(bot, fields, expect, { secret = [], submit = false, keep = false, wait = 8 } = {}) {
  const hold = secret.length ? { h: markOf(bot), secret, submit, keep, wait } : null;
  const r = await rpc(bot, { op: 'type', fields: fields.map((f) => ({ value: String(f.value), ...(f.selector ? { selector: String(f.selector) } : {}) })), ...(expect ? { expect } : {}), ...(hold ? { hold } : {}) }, { timeout: 60000 });
  if (!r.ok || !hold) return r;
  if (r.hold === 'kept') noteHold(bot, r.id, r.url);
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
  if (hold.keep) { r.hold = 'kept'; noteHold(bot, id, url0, true); return; }
  await rpc(bot, { op: 'cdp', target: id, method: 'Runtime.evaluate', params: { expression: WIPE_PW } }); r.hold = 'wiped';
}

// ---- the Google account of a bot's browser ------------------------------------------------------------------------------
/** { known: true, signedIn, emails[] } read from the profile's cookie jar (presence only), or { known: false, reason }. */
export async function google(bot) {
  const r = await rpc(bot, { op: 'google', emails: true });
  return r.ok ? { known: true, signedIn: !!r.signed_in, emails: r.emails || [] } : { known: false, reason: r.reason || 'error' };
}
