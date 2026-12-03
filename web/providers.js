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
const statusPill = (c) => c.status === 'needs-login' ? h('span', { class: 'pill warn' }, T('נדרשת התחברות', 'Sign-in needed')) : c.status === 'ok' ? h('span', { class: 'pill ok' }, T('מחובר', 'Connected')) : c.status === 'error' ? h('span', { class: 'pill bad' }, T('שגיאה', 'Error')) : h('span', { class: 'pill' }, T('לא נבדק', 'Not checked'));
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

export function providersView(content) { live = content; paintPage(content); loadProviders().then(deepLink); }
// /?pv=add:<provider> | login:<connection> | conn:<connection> opens that sheet once (links from guides, and the screenshots)
let linked = false;
function deepLink() { if (linked || !P.ok) return; linked = true; const [k, v] = (new URLSearchParams(location.search).get('pv') || '').split(':'); if (k === 'add') addProvider(v); else if (k === 'login' && v) loginSheet(v); else if (k === 'conn' && v) connSheet(v); }

function paintPage(content) {
  const head = h('div', { class: 'row' }, h('h2', { class: 'grow' }, T('ספקים', 'Providers')), P.ok ? h('button', { class: 'btn primary sm', onclick: () => addProvider() }, icon('plus'), T('הוספת ספק', 'Add provider')) : null);
  if (!P.ok) return content.replaceChildren(head, h('p', { class: 'muted small' }, P.ok === null ? T('טוען…', 'Loading…') : T('השרת הזה עדיין לא תומך בחיבור ספקים. מעדכנים את WitBox בהגדרות ← עדכונים.', 'This server does not support providers yet. Update WitBox in Settings → Updates.')));
  const c = claudeNow(), nClaude = allModels().filter((m) => m.engine === 'claude').length;
  const claudeRow = c.loggedIn == null ? null : h('button', { class: 'srow vitem', onclick: claudeSheet }, h('span', { class: 'pvtile', style: { background: '#d97757' } }, 'C'),
    h('div', { class: 'grow' }, h('div', { class: 'pvname' }, h('b', {}, 'Claude'), h('span', { class: 'pill' }, c.mode === 'apikey' ? KIND().apikey : T('מנוי Claude', 'Claude subscription'))),
      h('div', { class: 'tiny' }, !c.loggedIn ? T('לא מחובר', 'Not signed in') : [c.email ? h('bdi', { dir: 'ltr' }, c.email) : null, T(`${nClaude} מודלים`, `${nClaude} models`), c.expiresAt ? T('בתוקף עד ', 'valid until ') + dateOf(c.expiresAt) : null].filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x])))),
    claudePill(c), icon('chev'));
  const connRow = (x) => { const on = x.models.filter((m) => m.enabled).length; return h('button', { class: 'srow vitem', onclick: () => (x.kind === 'subscription' && x.status === 'needs-login' ? loginSheet(x.id) : connSheet(x.id)) }, tile(x.label, x.provider),
    h('div', { class: 'grow' }, h('div', { class: 'pvname' }, h('b', { dir: 'auto' }, x.label), h('span', { class: 'pill' }, KIND()[x.kind] || x.kind)),
      h('div', { class: 'tiny' }, x.kind === 'subscription' ? [T('דרך ', 'through ') + (subOf(x).app || x.cli), x.account?.email ? [' · ', h('bdi', { dir: 'ltr' }, x.account.email)] : null, x.status === 'ok' ? ' · ' + T(`${on} מודלים פעילים`, `${on} models enabled`) : null] : T(`${x.models.length} מודלים, ${on} פעילים`, `${x.models.length} models, ${on} enabled`)),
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
      !P.connections.length ? h('div', { class: 'srow muted small' }, T('עוד לא חיברת ספק נוסף. "הוספת ספק" מחברת מפתח API, מנוי של ספק אחר או מודל מקומי.', 'No other provider yet. "Add provider" connects an API key, another vendor\'s subscription or a local model.')) : null),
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
function addProvider(open) {
  let q = '';
  const sheet = h('div', { class: 'sheet', style: { width: 'min(600px,100%)' } });
  const close = modal(sheet);
  const soon = (c, k) => k === 'subscription' && !c.subscription?.cli; // a server from before 1.16 lists subscriptions it cannot connect yet
  const usable = (c) => c.kinds.filter((k) => !soon(c, k));
  const done = (conn) => { P.connections = [...P.connections.filter((x) => x.id !== conn.id), conn]; close(); toast(T('הספק חובר', 'Provider connected')); changed(); connSheet(conn.id); };
  const grid = () => {
    const box = h('div', { class: 'pvgrid' });
    const draw = () => { const list = P.catalog.filter((c) => !q || (c.name + ' ' + c.id).toLowerCase().includes(q));
      box.replaceChildren(list.map((c) => { const ok = usable(c).length > 0; return h('button', { disabled: !ok, onclick: () => form(c) }, tile(c.name, c.id), h('div', { class: 'grow' }, h('b', { dir: 'auto' }, c.id === 'custom' ? T('שרת אחר', 'Custom server') : c.name.replace(/\s*\(.*\)$/, '')), h('div', { class: 'tiny' }, !ok ? T('בגרסה הבאה', 'In the next version') : c.id === 'custom' ? T('כל שרת תואם', 'Any compatible server') : usable(c).map((k) => KIND()[k] || k).join(' · ') + (c.subscription?.experimental ? ' · ' + T('ניסיוני', 'experimental') : '')))); }),
        !list.length ? h('div', { class: 'muted small', style: { gridColumn: '1/-1', padding: '10px 2px' } }, T('לא נמצא ספק כזה. כל שרת תואם אפשר לחבר דרך "שרת אחר".', 'No such provider. Any compatible server can be connected through "Custom server".')) : null); };
    sheet.replaceChildren(h('header', { class: 'head' }, h('div', { class: 'ttl' }, h('b', {}, T('הוספת ספק', 'Add provider'))), ibtn('x', T('סגור', 'Close'), () => close())),
      h('div', { class: 'body' }, h('div', { class: 'search', style: { margin: 0 } }, icon('search', 16), h('input', { placeholder: T('חיפוש ספק', 'Search providers'), value: q, oninput: (e) => { q = e.target.value.trim().toLowerCase(); draw(); } })), box));
    draw();
  };
  // A subscription: WitBox runs the vendor's own app on this server, and the owner signs in with the vendor directly.
  const subForm = (c, accepted) => {
    const sub = c.subscription || {}, app = sub.app || c.name, title = c.name.replace(/\s*\(.*\)$/, ''), vendor = sub.vendor || title, err = h('div', { class: 'pverr', hidden: true, dir: 'auto' });
    const head = h('header', { class: 'head' }, tile(c.name, c.id), h('div', { class: 'ttl' }, h('b', {}, title), h('small', {}, KIND().subscription + (sub.experimental ? ' · ' + T('ניסיוני', 'experimental') : ''))), ibtn('x', T('סגור', 'Close'), () => close()));
    const back = h('button', { class: 'btn', style: { marginInlineEnd: 'auto' }, onclick: grid }, T('חזרה', 'Back'));
    if (sub.experimental && !accepted) { // the risk first, in plain words, and an explicit choice
      const go = h('button', { class: 'btn primary', disabled: true, onclick: () => subForm(c, true) }, T('המשך', 'Continue')), safe = P.catalog.find((x) => x.id === sub.safer);
      return sheet.replaceChildren(head, h('div', { class: 'body' },
        h('div', { class: 'pvwarn' }, h('b', {}, T('לפני שמתחברים: יש כאן סיכון לחשבון Google שלך', 'Before you connect: this puts your Google account at risk')),
          h('p', {}, T('Google השעתה חשבונות, גם של מנויים משלמים, אחרי שתוכנות אחרות השתמשו בהתחברות של Antigravity. חלק מההשעיות היו אוטומטיות וחלק מהמשתמשים לא קיבלו תשובה לערעור.', 'Google has suspended accounts, paying subscribers among them, after other programs used the Antigravity sign-in. Some suspensions were automatic, and some users got no answer to their appeal.')),
          h('p', {}, T('WitBox מפעיל את Antigravity CLI הרשמי בלי לשנות אותו, והתנאים הנוכחיים של Google מתירים את זה. אבל אין לנו דרך להבטיח ש-Google לא תחסום את החשבון.', 'WitBox runs the official Antigravity CLI unmodified, which Google\'s current terms allow. Still, nobody can promise that Google will not block the account.')),
          h('p', {}, T('הדרך הבטוחה להשתמש במודלים של Google היא מפתח API: חיוב לפי שימוש, בלי שום סיכון לחשבון.', 'The safe way to use Google\'s models is an API key: billed per use, with no risk to the account.'))),
        safe ? h('button', { class: 'btn', style: { margin: '4px 0 12px' }, onclick: () => form(safe) }, T('לחבר מפתח API של Google במקום', 'Connect a Google API key instead')) : null,
        h('label', { class: 'pvack' }, h('input', { type: 'checkbox', onchange: (e) => { go.disabled = !e.target.checked; } }), h('span', {}, T('הבנתי שהחשבון עלול להיחסם, ואני רוצה להמשיך בכל זאת.', 'I understand that the account may be blocked, and I want to continue anyway.')))),
        h('div', { class: 'foot' }, back, go));
    }
    const go = h('button', { class: 'btn primary' }, T('המשך להתחברות', 'Continue to sign-in'));
    go.onclick = async () => {
      err.hidden = true; go.disabled = true; go.replaceChildren(spinner(), T('מכין…', 'Preparing…'));
      try { const conn = await post('/providers', { provider: c.id, kind: 'subscription', ...(sub.experimental ? { acceptRisk: true } : {}) }); P.connections = [...P.connections.filter((x) => x.id !== conn.id), conn]; close(); changed(); if (conn.status === 'needs-login') loginSheet(conn.id); else { toast(T('הספק חובר', 'Provider connected')); connSheet(conn.id); } }
      catch (e) { err.textContent = e.message; err.hidden = false; go.disabled = false; go.replaceChildren(T('המשך להתחברות', 'Continue to sign-in')); }
    };
    const again = h('button', { class: 'btn primary', onclick: async () => { again.disabled = true; again.replaceChildren(spinner(), T('בודק…', 'Checking…')); await loadProviders(); const now = P.catalog.find((x) => x.id === c.id) || c; if (!now.subscription?.installed || now.subscription?.tooOld) toast(T(`${app} עדיין לא נמצא בשרת`, `${app} was not found on the server yet`)); if (sheet.isConnected) subForm(now, accepted); } }, T('בדוק שוב', 'Check again'));
    const missing = !sub.installed || sub.tooOld, cmd = sub.installHint?.command || '';
    sheet.replaceChildren(head, h('div', { class: 'body' },
      h('p', { style: { margin: '0 0 6px', lineHeight: 1.55 } }, T(`WitBox מפעיל על השרת שלך את ${app}, התוכנה הרשמית של ${vendor}, והבוטים עובדים דרכה עם הכלים של WitBox.`, `WitBox runs ${app}, ${vendor}'s official app, on your server, and the bots work through it with WitBox's tools.`)),
      h('p', { class: 'small muted', style: { margin: '0 0 12px', lineHeight: 1.55 } }, T(`ההתחברות היא ישירות מול ${vendor}, בדפדפן שלך. הסיסמה לא עוברת דרך WitBox, והשימוש נספר במנוי שלך.`, `You sign in directly with ${vendor}, in your browser. Your password never passes through WitBox, and usage counts against your subscription.`)),
      T(c.note?.he, c.note?.en) ? h('p', { class: 'tiny', style: { margin: '0 0 12px' } }, T(c.note.he, c.note.en)) : null,
      missing ? h('div', { class: 'pvstep' }, h('b', {}, sub.tooOld ? T(`צריך לעדכן את ${app}`, `${app} needs an update`) : T(`קודם מתקינים את ${app} בשרת`, `First install ${app} on the server`)),
        h('div', { class: 'small muted', style: { margin: '4px 0 8px' } }, sub.tooOld ? T(`בשרת מותקנת גרסה ${sub.version}; נדרשת ${sub.minVersion} ומעלה. מריצים במחשב השרת:`, `The server has version ${sub.version}; ${sub.minVersion} or newer is needed. Run on the server machine:`) : T('מריצים את הפקודה הזאת במחשב השרת (ההתקנה הרשמית של הספק):', 'Run this command on the server machine (the vendor\'s official installer):')),
        h('div', { class: 'pvcmd' }, h('code', { dir: 'ltr' }, cmd), copyBtn(cmd)),
        sub.installHint?.url ? h('a', { class: 'small', href: sub.installHint.url, target: '_blank', rel: 'noopener' }, T('הוראות ההתקנה של הספק', 'The vendor\'s install guide')) : null)
        : h('div', { class: 'pvstep ok' }, icon('check', 18), h('span', {}, T(`${app} מותקן בשרת`, `${app} is installed on the server`) + (sub.version ? ` (${sub.version})` : ''))),
      err),
      h('div', { class: 'foot' }, back, missing ? again : go));
  };
  const form = (c) => {
    if (usable(c)[0] === 'subscription' && usable(c).length === 1) return subForm(c);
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
  const first = open && P.catalog.find((c) => c.id === open);
  if (first && usable(first).length) form(first); else grid();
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
    const sub = c.kind === 'subscription', app = subOf(c).app || c.cli;
    const price = (m) => sub ? T('כלול במנוי', 'Included in the subscription') : m.price ? T(`$${m.price.in} קלט · $${m.price.out} פלט, למיליון טוקנים`, `$${m.price.in} in · $${m.price.out} out per million tokens`) : c.kind === 'local' ? T('רץ אצלך, בלי תשלום', 'Runs on your machine, no charge') : T('מחיר לא ידוע', 'Price unknown');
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
      sub && c.status === 'needs-login' ? h('div', { class: 'pvstep' }, h('b', {}, T('החשבון לא מחובר', 'The account is not signed in')), h('div', { class: 'small muted', style: { margin: '4px 0 8px' } }, T(`מתחברים ישירות מול הספק; ${app} שומר את ההתחברות בשרת.`, `You sign in directly with the vendor; ${app} keeps the sign-in on the server.`)), h('button', { class: 'btn primary', onclick: () => { close(); loginSheet(id); } }, T('התחברות', 'Sign in'))) : null,
      note ? h('div', { class: note.bad ? 'pverr' : 'small muted', dir: 'auto', style: { marginBottom: '8px' } }, note.text) : null,
      h('div', { class: 'row' }, h('h4', { class: 'sgt grow', style: { margin: '6px 4px' } }, T('מודלים', 'Models')), h('button', { class: 'btn sm', disabled: busy, onclick: async () => { busy = true; draw(); try { const r = await post(`/providers/${id}/refresh`); note = null; if (r?.id) set(r); } catch (e) { note = { text: e.message, bad: true }; } busy = false; draw(); } }, busy ? spinner() : icon('refresh'), T('רענון מודלים', 'Refresh models'))),
      h('div', { class: 'sgroup', style: { marginTop: '8px' } }, c.models.length ? c.models.map(mrow) : h('div', { class: 'srow muted small' }, T('הספק לא החזיר מודלים. נסו "רענון מודלים".', 'The provider returned no models. Try "Refresh models".'))),
      h('p', { class: 'tiny', style: { margin: '6px 4px 0' } }, T((sub ? 'אלה המודלים שהמנוי נותן. ' : '') + '"בדיקה" מריצה משימה קצרה עם כלים (כמה שניות, כמה מאות טוקנים). כלים מלאים: מתאים לבוטים. כלים מוגבלים: עובד, אבל עלול להיתקע במשימות ארוכות. שיחה בלבד: רק למשימות עזר, לא לבוטים.', '"Test" runs a short task with tools (a few seconds, a few hundred tokens). Full tools: fits bots. Limited tools: works, but may get stuck on long tasks. Chat only: for helper jobs only, not for bots.')),
      sub ? [h('h4', { class: 'sgt' }, T('מה שונה במנוי הזה', 'What is different on this subscription')), h('ul', { class: 'pvlim' },
        h('li', {}, T(`הבוט רץ בתוך ${app}, עם הכלים של WitBox בלבד. הכלים של ${app} עצמו כבויים.`, `The bot runs inside ${app}, with WitBox's tools only. ${app}'s own tools are switched off.`)),
        h('li', {}, T('אין מחיר לשימוש: בשיחה מוצגים טוקנים בלי סכום, והמכסה היא של המנוי.', 'No per-use price: the chat shows tokens without an amount, and the quota is the subscription\'s.')),
        h('li', {}, T('הקונקטורים של חשבון Claude לא זמינים, וחיפוש באינטרנט נעשה דרך המחשב של הבוט.', 'The Claude-account connectors are not available, and web search goes through the bot\'s computer.'))) ] : null,
      h('h4', { class: 'sgt' }, T('החיבור', 'Connection')),
      sub ? h('div', { class: 'sgroup' },
        h('div', { class: 'srow pvfield' }, h('div', { class: 'grow' }, T('שם', 'Name')), h('input', { class: 'in', dir: 'auto', 'data-k': 'label', value: c.label, onchange: (e) => { const v = e.target.value.trim(); if (v && v !== c.label) send({ label: v }); } })),
        row(T('חשבון', 'Account'), c.status === 'ok' ? [c.account?.email ? h('bdi', { dir: 'ltr' }, c.account.email) : T('מחובר', 'Signed in'), c.account?.plan ? ' · ' + c.account.plan : ''] : T('לא מחובר', 'Not signed in'),
          c.status === 'ok' ? h('button', { class: 'btn sm', onclick: async () => { if (!await confirmDlg(T(`להתנתק מ-${c.label}? בוטים שרצים עליו לא יוכלו לענות עד שתתחבר שוב.`, `Sign out of ${c.label}? Bots that run on it cannot answer until you sign in again.`), T('התנתק', 'Sign out'), true)) return; try { const r = await post(`/providers/${id}/logout`); if (r?.id) set(r); } catch (e) { say(e.message, true); } } }, T('התנתק', 'Sign out')) : h('button', { class: 'btn sm primary', onclick: () => { close(); loginSheet(id); } }, T('התחברות', 'Sign in'))),
        row(T('התוכנה', 'The app'), T(`${app} רץ בשרת, בתיקייה משלו, בלי גישה להגדרות האישיות שלך.`, `${app} runs on the server, in a folder of its own, without access to your personal settings.`), null))
      : h('div', { class: 'sgroup' },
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

// ---------------------------------------------------------------- subscriptions: sign in with the vendor
// The styles of these screens live here (the rest of the app's are in app.css).
document.head.append(h('style', {}, `
.pvwarn{background:#e0a03018;border:1px solid #e0a03066;border-radius:14px;padding:12px 14px;margin-bottom:10px;line-height:1.55} .pvwarn b{display:block;font-size:15.5px;margin-bottom:4px} .pvwarn p{margin:6px 0 0;font-size:13.5px}
.pvack{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-radius:12px;background:var(--bg3);font-size:14px;line-height:1.45;cursor:pointer} .pvack input{margin-top:3px;flex:none;width:17px;height:17px;accent-color:var(--acc)}
.pvstep{background:var(--bg3);border:1px solid var(--line);border-radius:14px;padding:12px 14px;margin:6px 0} .pvstep.ok{display:flex;gap:8px;align-items:center;color:var(--ok);font-size:14px} .pvstep.ok .ic{flex:none;display:inline-flex} .pvstep a{display:inline-block;margin-top:8px}
.pvcmd{display:flex;gap:8px;align-items:center;background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:8px 10px} .pvcmd code{flex:1;min-width:0;overflow-x:auto;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;text-align:start;unicode-bidi:isolate}
.pvlim{margin:0 4px 6px;padding-inline-start:18px;font-size:13.5px;line-height:1.55;color:var(--tx2)} .pvlim li{margin:3px 0}
.pvlogin{display:flex;flex-direction:column;align-items:center;gap:12px;text-align:center} .pvlogin .pvlink{display:block;max-width:100%;padding:11px 14px;border-radius:12px;background:var(--bg3);border:1px solid var(--line);font-size:14px;overflow-wrap:anywhere;unicode-bidi:isolate;direction:ltr}
.pvlogin .pvcode{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:34px;font-weight:700;letter-spacing:.08em;direction:ltr;unicode-bidi:isolate;line-height:1.2;user-select:all}
.pvlogin canvas{background:#fff;border-radius:12px;padding:10px;image-rendering:pixelated;width:min(220px,62vw);height:auto;box-sizing:content-box}
.pvlogin ol{margin:0;padding-inline-start:20px;text-align:start;font-size:14px;line-height:1.6;align-self:stretch} .pvwait{display:flex;gap:8px;align-items:center;color:var(--tx2);font-size:13.5px}
.pvdone{width:56px;height:56px;border-radius:50%;display:grid;place-items:center;background:#4cc38a22;color:var(--ok)} .pvdone .ic svg{width:30px;height:30px}
`));
const subOf = (c) => P.catalog.find((x) => x.id === c.provider)?.subscription || {};
const copyText = async (text) => { try { await navigator.clipboard.writeText(text); } catch { const t = h('textarea', { style: { position: 'fixed', opacity: 0 } }); t.value = text; document.body.append(t); t.select(); try { document.execCommand('copy'); } catch {} t.remove(); } toast(T('הועתק', 'Copied')); };
const copyBtn = (text, label) => h('button', { class: 'btn sm', type: 'button', onclick: () => copyText(text) }, label || T('העתק', 'Copy'));
function qrCanvas(text) {
  const m = qrMatrix(text); if (!m) return null;
  const n = m.length, k = Math.max(2, Math.floor(440 / n)), cv = h('canvas', { width: n * k, height: n * k, role: 'img', 'aria-label': T('קוד QR של הקישור', 'QR code of the link') }), g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, n * k, n * k); g.fillStyle = '#000';
  m.forEach((r, y) => r.forEach((on, x) => { if (on) g.fillRect(x * k, y * k, k, k); }));
  return cv;
}
// The sign-in sheet: the vendor's app has printed a link (and perhaps a code); the owner opens it on any device,
// finishes there, and this sheet sees the result by asking the server every two seconds.
function loginSheet(id) {
  let st = null, error = null, timer = null, shut = false, sent = false, codeDraft = '';
  const sheet = h('div', { class: 'sheet', style: { width: 'min(480px,100%)' } }), body = h('div', { class: 'body' });
  const conn = () => P.connections.find((x) => x.id === id);
  const stop = () => { clearTimeout(timer); timer = null; };
  const poll = async () => {
    if (shut) return;
    try { const r = await api(`/providers/${id}/login`); if (r.state !== 'idle') st = { ...st, ...r }; } catch {}
    if (st?.state === 'waiting') timer = setTimeout(poll, 2000); else { if (st?.state === 'done') await loadProviders(), changed(); }
    draw();
  };
  const begin = async () => {
    stop(); st = null; error = null; sent = false; draw();
    try { st = await post(`/providers/${id}/login`); if (st.state === 'waiting') timer = setTimeout(poll, 2000); } catch (e) { error = e.message; }
    draw();
  };
  const draw = () => {
    const c = conn(); if (!c) return close();
    const app = subOf(c).app || c.cli, mins = st?.expiresAt ? Math.max(1, Math.round((st.expiresAt - Date.now()) / 60000)) : 0;
    sheet.replaceChildren(h('header', { class: 'head' }, tile(c.label, c.provider), h('div', { class: 'ttl' }, h('b', {}, T('התחברות ל-', 'Sign in to ') + c.label), h('small', {}, T('ישירות מול הספק, דרך ', 'Directly with the vendor, through ') + app)), ibtn('x', T('סגור', 'Close'), () => close())), body);
    if (error || st?.state === 'failed' || st?.state === 'expired') return body.replaceChildren(h('div', { class: 'pvlogin' },
      h('div', { class: 'pverr', dir: 'auto', style: { alignSelf: 'stretch', textAlign: 'start' } }, st?.state === 'expired' ? T('הזמן להתחברות עבר. מתחילים שוב ומקבלים קישור חדש.', 'The sign-in timed out. Start again to get a new link.') : (T('ההתחברות לא הושלמה', 'The sign-in was not completed') + (error || st?.error ? ': ' + (error || st.error) : '.'))),
      h('button', { class: 'btn primary', onclick: begin }, T('נסה שוב', 'Try again'))));
    if (!st) return body.replaceChildren(h('div', { class: 'pvlogin', style: { padding: '26px 0' } }, h('div', { class: 'pvwait' }, spinner(), T(`מבקש קישור התחברות מ-${app}…`, `Asking ${app} for a sign-in link…`))));
    if (st.state === 'done') return body.replaceChildren(h('div', { class: 'pvlogin', style: { padding: '10px 0' } }, h('div', { class: 'pvdone' }, icon('check')),
      h('b', { style: { fontSize: '17px' } }, T('מחובר', 'Signed in')), c.account?.email ? h('div', { class: 'small muted', dir: 'ltr' }, c.account.email + (c.account.plan ? ' · ' + c.account.plan : '')) : null,
      h('div', { class: 'small muted' }, T('המודלים של המנוי זמינים עכשיו לבוטים. בוחרים מודל בהגדרות של כל בוט.', 'The subscription\'s models are now available to your bots. Choose a model in each bot\'s settings.')),
      h('button', { class: 'btn primary', onclick: () => { close(); connSheet(id); } }, T('למודלים של החיבור', 'See the models'))));
    const codeIn = st.needsCode ? h('input', { class: 'in', dir: 'ltr', 'data-k': 'code', autocomplete: 'off', spellcheck: false, value: codeDraft, placeholder: T('הקוד שהדף הציג', 'The code the page showed'), oninput: (e) => { codeDraft = e.target.value; } }) : null;
    const submit = async () => { const v = codeIn.value.trim(); if (!v) return; try { await post(`/providers/${id}/login/code`, { code: v }); sent = true; codeDraft = ''; draw(); } catch (e) { toast(e.message); } };
    const had = document.activeElement?.dataset?.k === 'code';
    body.replaceChildren(h('div', { class: 'pvlogin' },
      h('ol', {}, h('li', {}, T('פותחים את הקישור, במחשב הזה או בטלפון (אפשר לסרוק את הקוד).', 'Open the link, on this computer or on your phone (you can scan the code).')),
        h('li', {}, st.code ? T('מתחברים לחשבון ומקלידים שם את הקוד שמופיע כאן.', 'Sign in to your account and type the code shown here.') : T('מתחברים לחשבון ומאשרים.', 'Sign in to your account and approve.')),
        st.needsCode ? h('li', {}, T('הדף יציג קוד אישור. מדביקים אותו כאן למטה.', 'The page will show an authorization code. Paste it below.')) : h('li', {}, T('חוזרים לכאן. המסך יתעדכן לבד.', 'Come back here. This screen updates by itself.'))),
      h('a', { class: 'pvlink', href: st.url, target: '_blank', rel: 'noopener noreferrer' }, st.url.length > 90 ? st.url.slice(0, 64) + '…' : st.url),
      h('div', { class: 'row', style: { gap: '8px', justifyContent: 'center' } }, h('a', { class: 'btn primary', href: st.url, target: '_blank', rel: 'noopener noreferrer' }, T('פתח את הקישור', 'Open the link')), copyBtn(st.url, T('העתק קישור', 'Copy link'))),
      st.code ? [h('div', { class: 'tiny' }, T('הקוד שלך', 'Your code')), h('div', { class: 'pvcode' }, st.code), copyBtn(st.code, T('העתק קוד', 'Copy code'))] : null,
      qrCanvas(st.url),
      st.needsCode ? h('div', { class: 'row', style: { gap: '8px', alignSelf: 'stretch' } }, codeIn, h('button', { class: 'btn primary', onclick: submit }, T('שלח', 'Send'))) : null,
      h('div', { class: 'pvwait' }, spinner(), sent ? T('בודק את הקוד…', 'Checking the code…') : T('מחכה שתסיים בדפדפן…', 'Waiting for you to finish in the browser…'), mins ? h('span', { class: 'tiny' }, T(`(הקישור בתוקף עוד כ-${mins} דקות)`, `(the link is valid for about ${mins} more minutes)`)) : null)));
    if (had) body.querySelector('[data-k="code"]')?.focus();
  };
  const close = modal(sheet, { onclose: () => { shut = true; stop(); } });
  begin();
}

// ---------------------------------------------------------------- a small QR code generator
// Byte mode, error-correction level L, versions 1–40 — enough for any sign-in link. The algorithm follows the QR
// standard the way Project Nayuki's reference implementation lays it out (MIT). → a square matrix of booleans, or null
// when the text is too long.
const QR_ECC = [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30];
const QR_BLK = [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25];
function qrMatrix(text, forceMask = -1) {
  const data = [...new TextEncoder().encode(String(text))];
  const rawBits = (v) => { let r = (16 * v + 128) * v + 64; if (v >= 2) { const n = Math.floor(v / 7) + 2; r -= (25 * n - 10) * n - 55; if (v >= 7) r -= 36; } return r; };
  const dataCw = (v) => Math.floor(rawBits(v) / 8) - QR_ECC[v - 1] * QR_BLK[v - 1];
  let v = 1; while (v <= 40 && 4 + (v < 10 ? 8 : 16) + data.length * 8 > dataCw(v) * 8) v++;
  if (v > 40) return null;
  // the data codewords: mode, length, bytes, terminator, padding
  const bits = [], put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(4, 4); put(data.length, v < 10 ? 8 : 16); for (const b of data) put(b, 8);
  const cap = dataCw(v) * 8; put(0, Math.min(4, cap - bits.length)); put(0, (8 - bits.length % 8) % 8);
  for (let pad = 0xEC; bits.length < cap; pad ^= 0xEC ^ 0x11) put(pad, 8);
  const cw = []; for (let i = 0; i < bits.length; i += 8) cw.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  // Reed–Solomon error correction per block, then the blocks interleaved
  const mul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; } return z; };
  const ecl = QR_ECC[v - 1], nb = QR_BLK[v - 1], raw = Math.floor(rawBits(v) / 8), nShort = nb - raw % nb, shortLen = Math.floor(raw / nb);
  const div = Array(ecl).fill(0); div[ecl - 1] = 1;
  for (let i = 0, root = 1; i < ecl; i++, root = mul(root, 2)) for (let j = 0; j < ecl; j++) { div[j] = mul(div[j], root); if (j + 1 < ecl) div[j] ^= div[j + 1]; }
  const blocks = [];
  for (let i = 0, k = 0; i < nb; i++) {
    const d = cw.slice(k, k + shortLen - ecl + (i < nShort ? 0 : 1)), r = Array(ecl).fill(0); k += d.length;
    for (const b of d) { const f = b ^ r.shift(); r.push(0); div.forEach((c, x) => { r[x] ^= mul(c, f); }); }
    if (i < nShort) d.push(0); blocks.push(d.concat(r));
  }
  const all = []; for (let i = 0; i < blocks[0].length; i++) blocks.forEach((b, j) => { if (i !== shortLen - ecl || j >= nShort) all.push(b[i]); });
  // the fixed patterns: timing, finders, alignment, version
  const size = v * 4 + 17, M = Array.from({ length: size }, () => Array(size).fill(false)), F = Array.from({ length: size }, () => Array(size).fill(false));
  const fn = (x, y, dark) => { if (x >= 0 && x < size && y >= 0 && y < size) { M[y][x] = !!dark; F[y][x] = true; } };
  for (let i = 0; i < size; i++) { fn(6, i, i % 2 === 0); fn(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)); fn(cx + dx, cy + dy, d !== 2 && d !== 4); }
  const al = []; if (v > 1) { const n = Math.floor(v / 7) + 2, step = v === 32 ? 26 : Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2; al.push(6); for (let p = size - 7; al.length < n; p -= step) al.splice(1, 0, p); }
  al.forEach((ax, i) => al.forEach((ay, j) => { if (i === 0 && j === 0 || i === 0 && j === al.length - 1 || i === al.length - 1 && j === 0) return; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) fn(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }));
  if (v >= 7) { let rem = v; for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25); const vb = (v << 12) | rem; for (let i = 0; i < 18; i++) { const a = size - 11 + i % 3, b = Math.floor(i / 3), c = (vb >>> i) & 1; fn(a, b, c); fn(b, a, c); } }
  const format = (mask) => {
    const d = (1 << 3) | mask; let rem = d; for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const fb = ((d << 10) | rem) ^ 0x5412, bit = (i) => (fb >>> i) & 1;
    for (let i = 0; i <= 5; i++) fn(8, i, bit(i)); fn(8, 7, bit(6)); fn(8, 8, bit(7)); fn(7, 8, bit(8)); for (let i = 9; i < 15; i++) fn(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) fn(size - 1 - i, 8, bit(i)); for (let i = 8; i < 15; i++) fn(8, size - 15 + i, bit(i)); fn(8, size - 8, 1);
  };
  format(0);
  // the codewords, in the zigzag from the bottom right
  for (let right = size - 1, i = 0; right >= 1; right -= 2) { if (right === 6) right = 5; for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) { const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert; if (!F[y][x] && i < all.length * 8) { M[y][x] = ((all[i >>> 3] >>> (7 - (i & 7))) & 1) === 1; i++; } } }
  const MASK = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => x * y % 2 + x * y % 3 === 0, (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0];
  const flip = (m) => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!F[y][x] && MASK[m](x, y)) M[y][x] = !M[y][x]; };
  // the mask that leaves the calmest picture: long runs, 2×2 blocks and an uneven dark share are counted against it
  const penalty = () => {
    let p = 0, dark = 0;
    for (let y = 0; y < size; y++) { let rx = 1, ry = 1; for (let x = 0; x < size; x++) { if (M[y][x]) dark++; if (x) { if (M[y][x] === M[y][x - 1]) { rx++; if (rx === 5) p += 3; else if (rx > 5) p++; } else rx = 1; if (M[x][y] === M[x - 1][y]) { ry++; if (ry === 5) p += 3; else if (ry > 5) p++; } else ry = 1; } if (x && y && M[y][x] === M[y][x - 1] && M[y][x] === M[y - 1][x] && M[y][x] === M[y - 1][x - 1]) p += 3; } }
    return p + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
  };
  let best = forceMask, low = Infinity;
  if (best < 0) for (let m = 0; m < 8; m++) { flip(m); format(m); const p = penalty(); if (p < low) { low = p; best = m; } flip(m); }
  flip(best); format(best);
  return M;
}
