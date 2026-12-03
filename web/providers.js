// Providers: the AI services the bots run on (the Claude subscription, API keys of other providers, local models),
// the one model picker every screen uses, and the warning shown before a bot that uses the Claude-account connectors
// is moved to a model that cannot reach them. Contract: docs/PROVIDERS_API.md
import { S, T, h, icon, ibtn, api, post, patch, del, toast, modal, confirmDlg } from './ui.js';

export const P = { ok: null, catalog: [], connections: [], claude: null, aux: {}, fallback: [] };
let live = null;              // the settings page element currently showing the providers screen
const sheets = new Set();     // redraw functions of the open sheets
export async function loadProviders() {
  try { const r = await api('/providers'); Object.assign(P, { catalog: [], connections: [], claude: null, aux: {}, fallback: [] }, r, { ok: true }); }
  catch { if (P.ok === null) P.ok = false; } // a server from before 1.15 has no providers
  repaint();
  return P;
}
function repaint() { if (live?.isConnected) paintPage(live); for (const f of sheets) f(); }
// After a change made here: the model lists of the rest of the app (S.models, the bots) come from /api/state.
const changed = () => { repaint(); window.dispatchEvent(new CustomEvent('cb-providers')); };

// ---------------------------------------------------------------- models
const kfmt = (n) => (n >= 1e6 ? +(n / 1e6).toFixed(1) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'K' : String(n || 0));
const TIER = () => ({ full: [T('כלים מלאים', 'Full tools'), 'ok'], limited: [T('כלים מוגבלים', 'Limited tools'), 'warn'], chat: [T('שיחה בלבד', 'Chat only'), ''], unknown: [T('לא נבדק', 'Not tested'), ''] });
export const tierPill = (t) => { const x = TIER()[t] || TIER().unknown; return h('span', { class: 'pill ' + x[1] }, x[0]); };
const isClaudeId = (id) => /^claude-/.test(id || '');
// Every model a bot or a helper role can be given, in one shape. Servers from before 1.15 send no engine / tool tier.
export function allModels() {
  const list = (S.models || []).map((m) => {
    const engine = m.engine || (isClaudeId(m.id) ? 'claude' : 'generic');
    return { ...m, engine, group: engine === 'claude' ? 'Claude' : m.provider || T('אחר', 'Other'), toolTier: m.toolTier || 'full', connectors: m.connectors ?? engine === 'claude', note: m.note && m.note !== m.provider ? T(m.note, m.noteEn || m.note) : '' }; // the server fills a provider model's note with the provider's name, which the group title already says
  });
  for (const l of S.settings?.localModels || []) if (!list.some((m) => m.id === 'local:' + l.id)) list.push({ id: 'local:' + l.id, name: l.name, engine: 'generic', group: T('מודלים מקומיים', 'Local models'), toolTier: 'full', connectors: false, note: '' });
  return list;
}
export function modelInfo(id) {
  const m = allModels().find((x) => x.id === id);
  if (m) return m;
  let name = String(id || ''), group = '';
  const p = /^p:([^:]+):(.+)$/.exec(name);
  if (p) { const c = P.connections.find((x) => x.id === p[1]); name = c?.models.find((x) => x.id === p[2])?.name || p[2]; group = c?.label || ''; }
  else name = name.replace(/^local:/, '⌂ ');
  return { id, name, group, engine: isClaudeId(id) ? 'claude' : 'generic', toolTier: 'unknown', connectors: isClaudeId(id) && S.claude?.connectors !== false, note: '', missing: true };
}
export const modelName = (id) => modelInfo(id).name;
// Money is shown for a turn only when the model that answered is paid per use and its price is known.
export function priceKnown(id) {
  const p = /^p:([^:]+):(.+)$/.exec(id || '');
  return !!p && !!P.connections.find((x) => x.id === p[1])?.models.find((x) => x.id === p[2])?.price;
}
const groupsOf = (models) => { const g = new Map(); for (const m of models) (g.get(m.group) || g.set(m.group, []).get(m.group)).push(m); return [...g].sort((a, b) => (b[0] === 'Claude') - (a[0] === 'Claude')); };
// For screens that draw their own rows (the auto pool): [[provider, models]], Claude first, without chat-only models.
export const botModelGroups = () => groupsOf(allModels().filter((m) => m.toolTier !== 'chat'));

// The picker: a sheet with the models grouped by provider. Resolves to the picked id ('' = the `first` row), or
// undefined when it was closed. chat:true also lists chat-only models (helper roles); bots never get those.
export function pickModel({ title, value = '', first, chat = false, exclude = [], only } = {}) {
  return new Promise((res) => {
    let q = '';
    const models = allModels().filter((m) => m.id === value || ((chat || m.toolTier !== 'chat') && !exclude.includes(m.id) && (!only || only(m))));
    const list = h('div', { class: 'mplist' });
    const item = (id, name, sub, pill) => h('button', { class: 'menurow' + (id === value ? ' on' : ''), onclick: () => { res(id); close(); } },
      h('div', { class: 'grow' }, h('div', {}, name), sub ? h('div', { class: 'tiny' }, sub) : null), pill, id === value ? icon('check') : null);
    const draw = () => {
      const shown = models.filter((m) => !q || (m.name + ' ' + m.group + ' ' + m.id).toLowerCase().includes(q));
      list.replaceChildren(first && !q ? item('', first) : null,
        groupsOf(shown).map(([g, ms]) => [h('h4', { class: 'sgt' }, g), ms.map((m) => item(m.id, m.name, m.note, m.toolTier !== 'full' ? tierPill(m.toolTier) : null))]),
        !shown.length ? h('div', { class: 'muted small', style: { padding: '14px 11px' } }, q ? T('לא נמצא מודל כזה.', 'No such model.') : T('אין מודלים זמינים. מחברים ספק בהגדרות ← ספקים.', 'No models available. Connect a provider in Settings → Providers.')) : null);
    };
    const close = modal(h('div', { class: 'sheet', style: { width: 'min(460px,100%)' } },
      h('header', { class: 'head' }, h('div', { class: 'ttl' }, h('b', {}, title || T('בחירת מודל', 'Choose a model'))), ibtn('x', T('סגור', 'Close'), () => close())),
      h('div', { class: 'body' }, models.length > 9 ? h('div', { class: 'search', style: { margin: '0 0 8px' } }, icon('search', 16), h('input', { placeholder: T('חיפוש מודל', 'Search models'), oninput: (e) => { q = e.target.value.trim().toLowerCase(); draw(); } })) : null, list)), { onclose: () => res(undefined) });
    draw();
  });
}
// A field that shows the chosen model and opens the picker. onpick(id) may return false (or a promise of it) to refuse.
export function modelBtn({ value = '', sm = false, onpick, ...opts }) {
  let cur = value || '';
  const b = h('button', { type: 'button', class: 'mpick' + (sm ? ' sm' : ''), onclick: async () => {
    const v = await pickModel({ ...opts, value: cur });
    if (v === undefined || v === cur) return;
    if ((await onpick(v)) === false) return;
    cur = v; paint();
  } });
  const paint = () => { const m = cur ? modelInfo(cur) : null; b.replaceChildren(h('span', {}, m ? m.name + (!sm && m.group && m.group !== 'Claude' ? ' · ' + m.group : '') : opts.first || '—'), m && !sm && m.toolTier !== 'full' && !m.missing ? tierPill(m.toolTier) : null, icon('chev')); };
  paint();
  return b;
}
// A switch whose change can be refused: onchange(on) returning false puts it back.
export function swc(on, onchange) {
  const b = h('button', { class: 'sw' + (on ? ' on' : ''), role: 'switch', onclick: async () => { const v = !b.classList.contains('on'); b.classList.toggle('on', v); let ok = true; try { ok = await onchange(v); } catch (e) { ok = false; toast(e.message); } if (ok === false) b.classList.toggle('on', !v); } });
  return b;
}

// ---------------------------------------------------------------- the Claude-connectors warning
export const canUseConnectors = (id) => !!modelInfo(id).connectors;
export const botsWithConnectors = (bots = S.bots) => bots.filter((b) => b.claudeConnectors?.length);
// Asked BEFORE a change that would put a bot with Claude-account connectors on a model that cannot use them.
// why: 'model' (the bot's model), 'fallback' (a fallback model), 'auto' (the pool auto-mode bots choose from).
// Resolves true when there is nothing to warn about or the user chose to go on.
export function connectorsWarning(bots, modelIds, why = 'model') {
  const hit = botsWithConnectors([bots].flat()), ids = [modelIds].flat().filter((id) => id && !canUseConnectors(id));
  if (!hit.length || !ids.length) return Promise.resolve(true);
  const names = ids.map(modelName).join(', '), one = hit.length === 1 ? hit[0] : null;
  const text = why === 'fallback' ? T(`הקונקטורים של חשבון Claude עובדים רק על מודל של Claude. בכל פעם ש${one ? one.name : 'בוט'} יעבור למודל הגיבוי ${names}, אלה לא יהיו זמינים:`, `The connectors of the Claude account work only on a Claude model. Whenever ${one ? one.name : 'a bot'} moves to the fallback model ${names}, these will not be available:`)
    : why === 'auto' ? T(`הקונקטורים של חשבון Claude עובדים רק על מודל של Claude. במשימות שבהן ${one ? one.name : 'בוט במצב אוטומטי'} יבחר ב-${names}, אלה לא יהיו זמינים:`, `The connectors of the Claude account work only on a Claude model. In tasks where ${one ? one.name : 'an auto-mode bot'} picks ${names}, these will not be available:`)
    : T(`הקונקטורים של חשבון Claude עובדים רק על מודל של Claude. כל עוד ${one ? one.name : 'הבוט'} על ${names}, אלה לא יהיו זמינים:`, `The connectors of the Claude account work only on a Claude model. While ${one ? one.name : 'the bot'} is on ${names}, these will not be available:`);
  return new Promise((res) => {
    const close = modal(h('div', { class: 'sheet', style: { width: 'min(460px,100%)' } }, h('div', { class: 'body' },
      h('p', { style: { margin: '4px 0 8px', fontSize: '16px', fontWeight: 600 } }, T('הקונקטורים של Claude לא יעבדו עם המודל הזה', 'The Claude connectors will not work with this model')),
      h('p', { class: 'small muted', style: { margin: '0 0 8px' } }, text),
      h('ul', { class: 'askitems' }, one ? one.claudeConnectors.map((c) => h('li', { dir: 'auto' }, c)) : hit.map((b) => h('li', {}, h('b', {}, h('bdi', {}, b.name)), ': ' + b.claudeConnectors.join(', '))))),
      h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => { res(false); close(); } }, T('ביטול', 'Cancel')), h('button', { class: 'btn primary', onclick: () => { res(true); close(); } }, T('החלף בכל זאת', 'Switch anyway')))), { onclose: () => res(false) });
  });
}

// ---------------------------------------------------------------- the settings screen
const row = (title, sub, ctl) => h('div', { class: 'srow' }, h('div', { class: 'grow' }, h('div', {}, title), sub ? h('div', { class: 'tiny' }, sub) : null), ctl);
const group = (title, ...rows) => [h('h4', { class: 'sgt' }, title), h('div', { class: 'sgroup' }, rows)];
const field = (label, el, hint) => [h('label', { class: 'f' }, label), el, hint ? h('div', { class: 'tiny', style: { marginTop: '4px' } }, hint) : null];
const TILE = ['#d97757', '#3b82f6', '#22a565', '#8b5cf6', '#db2777', '#c98a12', '#0d9488', '#dc4444'];
const tile = (name, key) => { let x = 7; for (const c of String(key || name)) x = (x * 31 + c.charCodeAt(0)) >>> 0; return h('span', { class: 'pvtile', style: { background: TILE[x % TILE.length] } }, String(name || '?').trim().charAt(0).toUpperCase()); };
const spinner = () => h('i', { class: 'pvsp' });
const KIND = () => ({ apikey: T('מפתח API', 'API key'), local: T('מודל מקומי', 'Local'), custom: T('שרת אחר', 'Custom'), subscription: T('מנוי', 'Subscription') });
const statusPill = (c) => c.status === 'ok' ? h('span', { class: 'pill ok' }, T('מחובר', 'Connected')) : c.status === 'error' ? h('span', { class: 'pill bad' }, T('שגיאה', 'Error')) : h('span', { class: 'pill' }, T('לא נבדק', 'Not checked'));
const claudeNow = () => S.claude || P.claude || {};
const claudePill = (c) => !c.loggedIn ? h('span', { class: 'pill bad' }, T('מנותק', 'Signed out')) : c.daysLeft != null && c.daysLeft <= 10 ? h('span', { class: 'pill warn' }, T(`עוד ${c.daysLeft} ימים`, `${c.daysLeft} days left`)) : h('span', { class: 'pill ok' }, T('מחובר', 'Signed in'));
const dateOf = (ts) => (ts ? new Date(ts).toLocaleDateString(S.lang === 'he' ? 'he-IL' : 'en-GB') : '');
const AUX = () => [
  ['memory', T('זיכרון', 'Memory'), T('שולף ושומר זיכרונות תוך כדי שיחה', 'Recalls and saves memories during a conversation')],
  ['learn', T('למידה', 'Learning'), T('מסכם מה נלמד מהשיחות וכותב סקילים', 'Sums up what was learned and writes skills')],
  ['classify', T('סיווג מהיר', 'Quick classification'), T('מחליט כמה המשימה קשה ואיזה מודל מתאים לה', 'Decides how hard a task is and which model fits it')],
  ['draft', T('טיוטות', 'Drafts'), T('מנסח פרופיל של בוט חדש, כותרות ותקצירים', 'Drafts new-bot profiles, titles and summaries')],
  ['routine', T('שגרות', 'Routines'), T('בדיקות רקע קטנות של שגרות', 'Small background checks of routines')],
];

export function providersView(content) { live = content; paintPage(content); loadProviders(); }

function paintPage(content) {
  const head = h('div', { class: 'row' }, h('h2', { class: 'grow' }, T('ספקים', 'Providers')), P.ok ? h('button', { class: 'btn primary sm', onclick: () => addProvider() }, icon('plus'), T('הוספת ספק', 'Add provider')) : null);
  if (!P.ok) return content.replaceChildren(head, h('p', { class: 'muted small' }, P.ok === null ? T('טוען…', 'Loading…') : T('השרת הזה עדיין לא תומך בחיבור ספקים. מעדכנים את WitBox בהגדרות ← עדכונים.', 'This server does not support providers yet. Update WitBox in Settings → Updates.')));
  const c = claudeNow(), nClaude = allModels().filter((m) => m.engine === 'claude').length;
  const claudeRow = c.loggedIn == null ? null : h('button', { class: 'srow vitem', onclick: claudeSheet }, h('span', { class: 'pvtile', style: { background: '#d97757' } }, 'C'),
    h('div', { class: 'grow' }, h('div', { class: 'pvname' }, h('b', {}, 'Claude'), h('span', { class: 'pill' }, c.mode === 'apikey' ? KIND().apikey : T('מנוי Claude', 'Claude subscription'))),
      h('div', { class: 'tiny' }, !c.loggedIn ? T('לא מחובר', 'Not signed in') : [c.email ? h('bdi', { dir: 'ltr' }, c.email) : null, T(`${nClaude} מודלים`, `${nClaude} models`), c.expiresAt ? T('בתוקף עד ', 'valid until ') + dateOf(c.expiresAt) : null].filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x])))),
    claudePill(c), icon('chev'));
  const connRow = (x) => { const on = x.models.filter((m) => m.enabled).length; return h('button', { class: 'srow vitem', onclick: () => connSheet(x.id) }, tile(x.label, x.provider),
    h('div', { class: 'grow' }, h('div', { class: 'pvname' }, h('b', { dir: 'auto' }, x.label), h('span', { class: 'pill' }, KIND()[x.kind] || x.kind)),
      h('div', { class: 'tiny' }, T(`${x.models.length} מודלים, ${on} פעילים`, `${x.models.length} models, ${on} enabled`)),
      x.status === 'error' && x.error ? h('div', { class: 'tiny bad', dir: 'auto' }, x.error) : null),
    statusPill(x), icon('chev')); };
  const auxRow = ([k, name, sub]) => h('div', { class: 'srow pvaux' }, h('div', { class: 'grow' }, h('div', {}, name), h('div', { class: 'tiny' }, sub)), modelBtn({ sm: true, value: P.aux?.[k] || '', title: name, chat: true, first: T('אוטומטי (הזול ביותר שמתאים)', 'Automatic (cheapest that fits)'),
    onpick: async (v) => { try { const r = await patch('/providers/aux', { [k]: v || null }); P.aux = r?.aux || (r && !r.error && typeof r === 'object' ? r : { ...P.aux, [k]: v || null }); changed(); } catch (e) { toast(e.message); return false; } } }));
  const saveFb = async (models) => { try { const r = await patch('/providers/fallback', { models }); P.fallback = Array.isArray(r) ? r : r?.fallback || models; } catch (e) { toast(e.message); } changed(); };
  const fb = P.fallback || [];
  const move = (i, d) => { const a = [...fb]; [a[i], a[i + d]] = [a[i + d], a[i]]; saveFb(a); };
  const fbRow = (id, i) => { const m = modelInfo(id); return h('div', { class: 'srow' }, h('span', { class: 'pvnum' }, i + 1), h('div', { class: 'grow' }, h('div', {}, m.name), m.group ? h('div', { class: 'tiny' }, m.group) : null),
    m.toolTier !== 'full' && !m.missing ? tierPill(m.toolTier) : null,
    h('span', { class: 'pvctl' }, h('button', { class: 'iconbtn', disabled: i === 0, title: T('העלה', 'Move up'), 'aria-label': T('העלה', 'Move up'), onclick: () => move(i, -1) }, icon('up')), h('button', { class: 'iconbtn', disabled: i === fb.length - 1, title: T('הורד', 'Move down'), 'aria-label': T('הורד', 'Move down'), onclick: () => move(i, 1) }, icon('down')), ibtn('x', T('הסר', 'Remove'), () => saveFb(fb.filter((_, j) => j !== i))))); };
  const addFb = async () => { const v = await pickModel({ title: T('הוספת מודל גיבוי', 'Add a fallback model'), exclude: fb }); if (!v) return; if (!await connectorsWarning(S.bots, v, 'fallback')) return; saveFb([...fb, v]); };
  content.replaceChildren(head,
    h('p', { class: 'tiny', style: { margin: '-6px 4px 14px' } }, T('השירותים שהבוטים רצים עליהם: מנוי Claude, מפתח API של ספק אחר, או מודל מקומי שרץ אצלך. המפתחות נשמרים מוצפנים בשרת בלבד ואינם מוצגים שוב. ספקים שאינם Claude חדשים בגרסה הזאת; אם משהו לא עובד עם ספק מסוים, אפשר תמיד להחזיר את הבוט ל-Claude.', 'The services your bots run on: the Claude subscription, an API key of another provider, or a local model on your own machine. Keys are stored encrypted on the server only and are never shown again. Providers other than Claude are new in this version; if something does not work with one of them, you can always switch the bot back to Claude.')),
    h('div', { class: 'sgroup' }, claudeRow, P.connections.map(connRow),
      !P.connections.length ? h('div', { class: 'srow muted small' }, T('עוד לא חיברת ספק נוסף. "הוספת ספק" מחברת מפתח API או מודל מקומי.', 'No other provider yet. "Add provider" connects an API key or a local model.')) : null),
    ...group(T('מודלים למשימות עזר', 'Helper models'), h('div', { class: 'srow plain' }, h('div', { class: 'tiny' }, T('עבודות קטנות שרצות מאחורי הקלעים. מודל קטן וזול מספיק לרובן.', 'Small jobs that run behind the scenes. A small, cheap model is enough for most of them.'))), AUX().map(auxRow)),
    ...group(T('כשמודל לא זמין', 'When a model is unavailable'), h('div', { class: 'srow plain' }, h('div', { class: 'tiny' }, T('כשהמודל של בוט לא עונה (עומס, מכסה שנגמרה או תקלה אצל הספק), WitBox מנסה את המודלים האלה לפי הסדר.', "When a bot's model does not answer (rate limit, used-up quota or an outage), WitBox tries these models in order."))),
      fb.map(fbRow), !fb.length ? h('div', { class: 'srow muted small' }, T('הרשימה ריקה: כשמודל לא זמין, הבוט ידווח על שגיאה.', 'The list is empty: when a model is unavailable the bot reports an error.')) : null,
      h('div', { class: 'srow' }, h('button', { class: 'btn sm', onclick: addFb }, icon('plus'), T('הוספת מודל', 'Add a model')))));
}

// The Claude sign-in (shown on the Models page until 1.15).
function claudeSheet() {
  const c = claudeNow();
  const code = (s) => h('code', { dir: 'ltr' }, s);
  const how = !c.loggedIn ? [T('במחשב השרת מריצים: ', 'On the server machine run: '), code('witbox login')]
    : c.mode === 'token' ? [T('מחובר באסימון לשנה. לחזרה להתחברות רגילה (עם הקונקטורים): ', 'Signed in with a one-year token. To go back to a regular sign-in (with the connectors): '), code('witbox login')]
    : c.mode === 'apikey' ? [T('מחובר במפתח API.', 'Signed in with an API key.')]
    : [T('מחדשים במחשב השרת עם ', 'Renew on the server machine with '), code('witbox login'), T('. להתחברות לשנה בלי חידוש (ובלי הקונקטורים של Claude): ', '. For a one-year sign-in with no renewal (and without the Claude connectors): '), code('witbox login --year')];
  const close = modal(h('div', { class: 'sheet', style: { width: 'min(520px,100%)' } },
    h('header', { class: 'head' }, h('span', { class: 'pvtile', style: { background: '#d97757' } }, 'C'), h('div', { class: 'ttl' }, h('b', {}, 'Claude'), h('small', {}, T('החיבור ל-Claude', 'The Claude sign-in'))), ibtn('x', T('סגור', 'Close'), () => close())),
    h('div', { class: 'body' }, h('div', { class: 'sgroup' },
      row(T('מצב', 'Status'), null, claudePill(c)),
      c.loggedIn && c.email ? row(T('מחובר כ', 'Signed in as'), null, h('span', { class: 'small', dir: 'ltr' }, c.email + (c.plan ? ' (' + c.plan + ')' : ''))) : null,
      c.loggedIn && c.expiresAt ? row(T('ההתחברות בתוקף עד', 'The sign-in is valid until'), null, h('span', { class: 'small' }, dateOf(c.expiresAt))) : null,
      c.loggedIn ? row(T('הקונקטורים של חשבון Claude', 'The Claude-account connectors'), c.connectors ? T('זמינים לבוטים שרצים על מודל של Claude.', 'Available to bots that run on a Claude model.') : T('זמינים רק בהתחברות רגילה לחשבון claude.ai.', 'Available only with a regular claude.ai sign-in.'), h('span', { class: 'pill ' + (c.connectors ? 'ok' : '') }, c.connectors ? T('זמינים', 'Available') : T('לא זמינים', 'Not available'))) : null),
      h('p', { class: 'small muted pvhow' }, how))));
}

// ---- add a provider: pick from the catalogue, then fill in what that kind of provider needs
function addProvider() {
  let q = '';
  const sheet = h('div', { class: 'sheet', style: { width: 'min(600px,100%)' } });
  const close = modal(sheet);
  const soon = (c, k) => k === 'subscription' && (c.subscription?.soon ?? true);
  const usable = (c) => c.kinds.filter((k) => !soon(c, k));
  const done = (conn) => { P.connections = [...P.connections.filter((x) => x.id !== conn.id), conn]; close(); toast(T('הספק חובר', 'Provider connected')); changed(); connSheet(conn.id); };
  const grid = () => {
    const box = h('div', { class: 'pvgrid' });
    const draw = () => { const list = P.catalog.filter((c) => !q || (c.name + ' ' + c.id).toLowerCase().includes(q));
      box.replaceChildren(list.map((c) => { const ok = usable(c).length > 0; return h('button', { disabled: !ok, onclick: () => form(c) }, tile(c.name, c.id), h('div', { class: 'grow' }, h('b', { dir: 'auto' }, c.id === 'custom' ? T('שרת אחר', 'Custom server') : c.name), h('div', { class: 'tiny' }, !ok ? T('בגרסה הבאה', 'In the next version') : c.id === 'custom' ? T('כל שרת תואם', 'Any compatible server') : usable(c).map((k) => KIND()[k] || k).join(' · ')))); }),
        !list.length ? h('div', { class: 'muted small', style: { gridColumn: '1/-1', padding: '10px 2px' } }, T('לא נמצא ספק כזה. כל שרת תואם אפשר לחבר דרך "שרת אחר".', 'No such provider. Any compatible server can be connected through "Custom server".')) : null); };
    sheet.replaceChildren(h('header', { class: 'head' }, h('div', { class: 'ttl' }, h('b', {}, T('הוספת ספק', 'Add provider'))), ibtn('x', T('סגור', 'Close'), () => close())),
      h('div', { class: 'body' }, h('div', { class: 'search', style: { margin: 0 } }, icon('search', 16), h('input', { placeholder: T('חיפוש ספק', 'Search providers'), value: q, oninput: (e) => { q = e.target.value.trim().toLowerCase(); draw(); } })), box));
    draw();
  };
  const form = (c) => {
    const d = { kind: usable(c)[0], apiKey: '', baseUrl: c.kinds.includes('local') ? c.baseUrl || '' : '', label: '', apiMode: c.apiMode || 'chat' };
    const err = h('div', { class: 'pverr', hidden: true, dir: 'auto' }), fields = h('div'), found = h('div');
    const inp = (k, ph, type = 'text') => h('input', { class: 'in', dir: 'ltr', type, autocomplete: type === 'password' ? 'new-password' : 'off', spellcheck: false, value: d[k], placeholder: ph || '', oninput: (e) => { d[k] = e.target.value; } });
    const go = h('button', { class: 'btn primary' }, T('חבר', 'Connect'));
    const connect = async (body) => {
      err.hidden = true; go.disabled = true; go.replaceChildren(spinner(), T('בודק…', 'Checking…'));
      try { done(await post('/providers', body)); }
      catch (e) { err.textContent = e.message; err.hidden = false; go.disabled = false; go.replaceChildren(T('חבר', 'Connect')); }
    };
    go.onclick = () => {
      const key = d.apiKey.trim(), url = d.baseUrl.trim();
      if (d.kind === 'apikey' && !key) { err.textContent = T('חסר מפתח API.', 'An API key is required.'); err.hidden = false; return; }
      if (d.kind !== 'apikey' && !url) { err.textContent = T('חסרה כתובת השרת.', 'A server address is required.'); err.hidden = false; return; }
      connect({ provider: c.id, kind: d.kind, ...(key ? { apiKey: key } : {}), ...(url ? { baseUrl: url } : {}), ...(d.kind === 'custom' ? { apiMode: d.apiMode } : {}), ...(d.label.trim() ? { label: d.label.trim() } : {}) });
    };
    const detect = async (e) => {
      const b = e.currentTarget; b.disabled = true; found.replaceChildren(h('div', { class: 'row small muted', style: { marginTop: '10px' } }, spinner(), T('מחפש שרתים מקומיים…', 'Looking for local servers…')));
      try { const r = await post('/providers/detect-local'); const list = r.found || [];
        found.replaceChildren(list.length ? h('div', { class: 'sgroup', style: { marginTop: '10px' } }, list.map((f) => { const cat = P.catalog.find((x) => x.id === f.provider); return h('div', { class: 'srow' }, tile(cat?.name || f.provider, f.provider), h('div', { class: 'grow' }, h('b', {}, cat?.name || f.provider), h('div', { class: 'tiny', dir: 'ltr', style: { textAlign: 'start' } }, f.baseUrl), h('div', { class: 'tiny' }, T(`${(f.models || []).length} מודלים`, `${(f.models || []).length} models`))), h('button', { class: 'btn sm primary', onclick: () => connect({ provider: f.provider, kind: 'local', baseUrl: f.baseUrl }) }, T('חבר', 'Connect'))); }))
          : h('div', { class: 'small muted', style: { marginTop: '10px' } }, T('לא נמצא שרת מקומי פעיל. מפעילים את Ollama או LM Studio ומנסים שוב, או מזינים כתובת ידנית.', 'No running local server was found. Start Ollama or LM Studio and try again, or enter the address by hand.')));
      } catch (x) { found.replaceChildren(h('div', { class: 'pverr', dir: 'auto' }, x.message)); }
      b.disabled = false;
    };
    const drawFields = () => fields.replaceChildren(
      ...(d.kind === 'apikey' ? [...field(T('מפתח API', 'API key'), inp('apiKey', T('הדבקה כאן', 'Paste here'), 'password'), c.keyUrl ? h('a', { href: c.keyUrl, target: '_blank', rel: 'noopener' }, T('איפה משיגים מפתח?', 'Where do I get a key?')) : null),
          h('details', { class: 'adv' }, h('summary', {}, T('אפשרויות נוספות', 'More options')), ...field(T('כתובת השרת', 'Server address'), inp('baseUrl', c.baseUrl || 'https://…'), T('משנים רק אם קיבלת מהספק כתובת אחרת.', 'Change only if the provider gave you a different address.')), ...field(T('שם לתצוגה', 'Display name'), inp('label', c.name)))]
        : d.kind === 'local' ? [h('button', { class: 'btn', style: { marginTop: '6px' }, onclick: detect }, icon('search'), T('חיפוש שרתים מקומיים', 'Find local servers')), found,
          ...field(T('או כתובת השרת', 'Or the server address'), inp('baseUrl', 'http://127.0.0.1:11434/v1'), T('על המחשב הזה או על מחשב אחר ברשת שלך.', 'On this machine or on another machine in your network.')), ...field(T('שם לתצוגה', 'Display name'), inp('label', c.name))]
        : [...field(T('כתובת השרת', 'Server address'), inp('baseUrl', 'https://example.com/v1')),
          h('label', { class: 'f' }, T('סוג החיבור', 'Protocol')), h('div', { class: 'seg pvseg' }, [['chat', 'Chat Completions'], ['responses', 'Responses'], ['anthropic', 'Anthropic']].map(([k, l]) => h('button', { type: 'button', class: d.apiMode === k ? 'on' : '', onclick: () => { d.apiMode = k; drawFields(); } }, l))),
          h('div', { class: 'tiny', style: { marginTop: '4px' } }, T('לא בטוחים? רוב השרתים עובדים עם Chat Completions.', 'Not sure? Most servers work with Chat Completions.')),
          ...field(T('מפתח API (אם השרת דורש)', 'API key (if the server needs one)'), inp('apiKey', '', 'password')), ...field(T('שם לתצוגה', 'Display name'), inp('label', T('השרת שלי', 'My server')))]));
    const note = T(c.note?.he, c.note?.en || c.note?.he);
    sheet.replaceChildren(h('header', { class: 'head' }, tile(c.name, c.id), h('div', { class: 'ttl' }, h('b', {}, c.id === 'custom' ? T('שרת אחר', 'Custom server') : c.name), c.id === 'custom' ? null : h('small', {}, KIND()[d.kind])), ibtn('x', T('סגור', 'Close'), () => close())),
      h('div', { class: 'body' }, note ? h('p', { class: 'small muted', style: { margin: '0 0 4px' } }, note) : null,
        c.kinds.length > 1 ? h('div', { class: 'seg pvseg', style: { marginTop: '6px' } }, c.kinds.map((k) => h('button', { type: 'button', class: d.kind === k ? 'on' : '', disabled: soon(c, k), onclick: () => { d.kind = k; drawFields(); } }, KIND()[k] + (soon(c, k) ? ' · ' + T('בגרסה הבאה', 'in the next version') : '')))) : null,
        fields, err),
      h('div', { class: 'foot' }, h('button', { class: 'btn', style: { marginInlineEnd: 'auto' }, onclick: grid }, T('חזרה', 'Back')), go));
    drawFields();
  };
  grid();
}

// ---- one connection: its models, its key, rename, delete
function connSheet(id) {
  const state = new Map(); // modelId -> 'run' | { ok } | { error }
  let busy = false, note = null, keyDraft = ''; // keyDraft: a key being typed survives a redraw; it never leaves this sheet except to the server
  const sheet = h('div', { class: 'sheet', style: { width: 'min(640px,100%)' } });
  const body = h('div', { class: 'body' });
  const set = (c) => { P.connections = P.connections.map((x) => (x.id === c.id ? c : x)); changed(); };
  const say = (text, bad) => { note = text ? { text, bad } : null; draw(); };
  const send = async (b) => { try { const c = await patch('/providers/' + id, b); if (c?.id) set(c); return true; } catch (e) { say(e.message, true); return false; } };
  const draw = () => {
    const c = P.connections.find((x) => x.id === id); if (!c) return close();
    const keep = body.scrollTop, act = sheet.contains(document.activeElement) ? document.activeElement : null, focus = act?.dataset?.k, typed = act?.value;
    const probe = async (m) => {
      state.set(m.id, 'run'); draw();
      try { const r = await post(`/providers/${id}/probe`, { model: m.id }); state.set(m.id, { ok: true }); const cur = P.connections.find((x) => x.id === id); if (cur) set({ ...cur, models: cur.models.map((x) => (x.id === m.id ? { ...x, tier: r.tier || x.tier, ctx: r.ctx || x.ctx, probedAt: Date.now() } : x)) }); }
      catch (e) { state.set(m.id, { error: e.message }); draw(); }
    };
    const price = (m) => m.price ? T(`$${m.price.in} קלט · $${m.price.out} פלט, למיליון טוקנים`, `$${m.price.in} in · $${m.price.out} out per million tokens`) : c.kind === 'local' ? T('רץ אצלך, בלי תשלום', 'Runs on your machine, no charge') : T('מחיר לא ידוע', 'Price unknown');
    const mrow = (m) => { const st = state.get(m.id);
      return h('div', { class: 'srow pvmodel' }, h('div', { class: 'grow' }, h('b', { dir: 'ltr' }, m.name || m.id), h('div', { class: 'tiny' }, [m.ctx ? T(`זוכר עד ${kfmt(m.ctx)} טוקנים`, `${kfmt(m.ctx)} context`) : null, price(m)].filter(Boolean).join(' · ')),
          st?.error ? h('div', { class: 'tiny bad', dir: 'auto' }, T('הבדיקה נכשלה: ', 'The test failed: ') + st.error) : st?.ok ? h('div', { class: 'tiny', style: { color: 'var(--ok)' } }, T('נבדק עכשיו', 'Tested just now')) : null),
        h('span', { class: 'pvctl' }, tierPill(m.tier), h('button', { class: 'btn sm', disabled: st === 'run', onclick: () => probe(m) }, st === 'run' ? [spinner(), T('בודק…', 'Testing…')] : T('בדיקה', 'Test')),
          swc(m.enabled, (v) => send({ models: { [m.id]: { enabled: v } } })))); };
    const keyIn = h('input', { class: 'in', dir: 'ltr', type: 'password', autocomplete: 'new-password', 'data-k': 'key', value: keyDraft, oninput: (e) => { keyDraft = e.target.value; }, placeholder: c.hasKey ? T('•••••••• (ללא שינוי)', '•••••••• (unchanged)') : T('הדבקה כאן', 'Paste here') });
    const saveKey = async () => { const v = keyIn.value.trim(); if (!v) return; keyIn.value = keyDraft = ''; if (await send({ apiKey: v })) { toast(T('המפתח הוחלף', 'The key was replaced')); say(null); } };
    sheet.replaceChildren(
      h('header', { class: 'head' }, tile(c.label, c.provider), h('div', { class: 'ttl' }, h('b', {}, c.label), h('small', {}, KIND()[c.kind] || c.kind)), statusPill(c), ibtn('x', T('סגור', 'Close'), () => close())),
      body,
      h('div', { class: 'foot' }, h('button', { class: 'btn danger', style: { marginInlineEnd: 'auto' }, onclick: remove }, icon('trash'), T('מחיקת החיבור', 'Delete connection')), h('button', { class: 'btn', onclick: () => close() }, T('סגור', 'Close'))));
    body.replaceChildren(
      c.status === 'error' && c.error ? h('div', { class: 'pverr', dir: 'auto' }, c.error) : null,
      note ? h('div', { class: note.bad ? 'pverr' : 'small muted', dir: 'auto', style: { marginBottom: '8px' } }, note.text) : null,
      h('div', { class: 'row' }, h('h4', { class: 'sgt grow', style: { margin: '6px 4px' } }, T('מודלים', 'Models')), h('button', { class: 'btn sm', disabled: busy, onclick: async () => { busy = true; draw(); try { const r = await post(`/providers/${id}/refresh`); note = null; if (r?.id) set(r); } catch (e) { note = { text: e.message, bad: true }; } busy = false; draw(); } }, busy ? spinner() : icon('refresh'), T('רענון מודלים', 'Refresh models'))),
      h('div', { class: 'sgroup', style: { marginTop: '8px' } }, c.models.length ? c.models.map(mrow) : h('div', { class: 'srow muted small' }, T('הספק לא החזיר מודלים. נסו "רענון מודלים".', 'The provider returned no models. Try "Refresh models".'))),
      h('p', { class: 'tiny', style: { margin: '6px 4px 0' } }, T('"בדיקה" מריצה משימה קצרה עם כלים (כמה שניות, כמה מאות טוקנים). כלים מלאים: מתאים לבוטים. כלים מוגבלים: עובד, אבל עלול להיתקע במשימות ארוכות. שיחה בלבד: רק למשימות עזר, לא לבוטים.', '"Test" runs a short task with tools (a few seconds, a few hundred tokens). Full tools: fits bots. Limited tools: works, but may get stuck on long tasks. Chat only: for helper jobs only, not for bots.')),
      h('h4', { class: 'sgt' }, T('החיבור', 'Connection')),
      h('div', { class: 'sgroup' },
        h('div', { class: 'srow pvfield' }, h('div', { class: 'grow' }, T('שם', 'Name')), h('input', { class: 'in', dir: 'auto', 'data-k': 'label', value: c.label, onchange: (e) => { const v = e.target.value.trim(); if (v && v !== c.label) send({ label: v }); } })),
        c.kind !== 'apikey' || c.baseUrl ? h('div', { class: 'srow pvfield' }, h('div', { class: 'grow' }, T('כתובת השרת', 'Server address')), h('input', { class: 'in', dir: 'ltr', 'data-k': 'url', value: c.baseUrl || '', spellcheck: false, onchange: (e) => { const v = e.target.value.trim(); if (v && v !== c.baseUrl) send({ baseUrl: v }); } })) : null,
        c.kind !== 'local' ? h('div', { class: 'srow pvfield' }, h('div', { class: 'grow' }, T('מפתח API', 'API key'), h('div', { class: 'tiny' }, c.hasKey ? T('שמור מוצפן בשרת ואינו מוצג.', 'Stored encrypted on the server and never shown.') : T('לא הוגדר מפתח.', 'No key set.'))), h('span', { class: 'row' }, keyIn, h('button', { class: 'btn sm', onclick: saveKey }, c.hasKey ? T('החלף', 'Replace') : T('שמור', 'Save')))) : null,
        c.models.length > 1 ? row(T('המודל הקל של הספק הזה', "This provider's light model"), T('למשימות עזר קטנות של בוטים שרצים על הספק הזה', 'For small helper jobs of bots that run on this provider'), h('select', { class: 'dsel', onchange: (e) => send({ auxModel: e.target.value || null }) }, [['', T('אוטומטי', 'Automatic')], ...c.models.map((m) => [m.id, m.name || m.id])].map(([k, l]) => h('option', { value: k, selected: k === (c.auxModel || '') }, l)))) : null));
    body.scrollTop = keep; if (focus) { const el = body.querySelector(`[data-k="${focus}"]`); if (el) { if (typed != null) el.value = typed; el.focus(); } }
  };
  async function remove() {
    const c = P.connections.find((x) => x.id === id); if (!c) return;
    const pre = `p:${id}:`, users = S.bots.filter((b) => (b.model || '').startsWith(pre) || (b.fallbackModel || '').startsWith(pre));
    if (!await confirmDlg(T(`למחוק את החיבור ל-${c.label}?`, `Delete the connection to ${c.label}?`) + (users.length ? ' ' + T(`הבוטים שרצים עליו יעברו למודל ברירת המחדל: ${users.map((b) => b.name).join(', ')}.`, `The bots that run on it will move to the default model: ${users.map((b) => b.name).join(', ')}.`) : ''), T('מחק', 'Delete'), true)) return;
    try {
      const r = await del('/providers/' + id);
      P.connections = P.connections.filter((x) => x.id !== id); P.fallback = (P.fallback || []).filter((m) => !m.startsWith(pre));
      close(); changed();
      const moved = (r.usedBy || []).map((bid) => S.bots.find((b) => b.id === bid)?.name || bid);
      if (moved.length) { const c2 = modal(h('div', { class: 'sheet', style: { width: 'min(420px,100%)' } }, h('div', { class: 'body' }, h('p', { style: { margin: '4px 0 8px', fontSize: '16px', fontWeight: 600 } }, T('החיבור נמחק', 'The connection was deleted')), h('p', { class: 'small muted', style: { margin: '0 0 8px' } }, T('הבוטים האלה רצו עליו ועברו למודל ברירת המחדל:', 'These bots ran on it and were moved to the default model:')), h('ul', { class: 'askitems' }, moved.map((n) => h('li', { dir: 'auto' }, n)))), h('div', { class: 'foot' }, h('button', { class: 'btn primary', onclick: () => c2() }, T('הבנתי', 'Got it'))))); }
      else toast(T('החיבור נמחק', 'The connection was deleted'));
    } catch (e) { say(e.message, true); }
  }
  const close = modal(sheet, { onclose: () => sheets.delete(draw) });
  sheets.add(draw); draw();
}
