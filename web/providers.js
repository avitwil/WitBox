// Providers: the AI services the bots run on (the Claude subscription, API keys of other providers, local models),
// the one model picker every screen uses, and the warning shown before a bot that uses the Claude-account connectors
// is moved to a model that cannot reach them. Contract: docs/PROVIDERS_API.md
import { S, T, h, icon, ibtn, api, post, patch, del, toast, modal, confirmDlg, setSwitch } from './ui.js';
import { qrMatrix } from './qr.mjs'; // shared with the server's `witbox net`

export const P = { ok: null, catalog: [], connections: [], claude: null, claudeModels: null, aux: {}, fallback: [] };
let live = null;              // the settings page element currently showing the providers screen
const sheets = new Set();     // redraw functions of the open sheets
export async function loadProviders() {
  try { const r = await api('/providers'); Object.assign(P, { catalog: [], connections: [], claude: null, claudeModels: null, aux: {}, fallback: [] }, r, { ok: true }); }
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
const TIER_TIP = () => ({ full: T('המודל מפעיל היטב את כל הכלים של הבוט (מחשב, קבצים, זיכרון).', "The model handles all of a bot's tools well (computer, files, memory)."), limited: T('המודל עובד עם כלים, אבל עלול להיתקע במשימות ארוכות.', 'The model works with tools, but may get stuck on long tasks.'), chat: T('המודל עונה בטקסט בלי כלים. מתאים רק למשימות עזר, לא לבוטים.', 'The model answers in text without tools. For helper jobs only, not for bots.'), unknown: T('עוד לא נבדק מה המודל יודע לעשות עם כלים. "בדיקה" במסך החיבור בודקת.', 'What this model can do with tools was not tested yet. "Test" on the connection screen checks it.') });
// N19: why a model is "chat only", in words — on the pill's tip and under the model on the connection screen
export const tierWhyText = (why, ctx) => why === 'ctx' ? T(`חלון ההקשר שלו (${ctx ? kfmt(ctx) : '?'} טוקנים) קטן מ-64K שבוט צריך בשביל ההנחיות והכלים, ולכן בוט על המודל הזה רק משוחח, בלי כלים.`, `Its context window (${ctx ? kfmt(ctx) : '?'} tokens) is below the 64K a bot needs for its prompt and tools, so a bot on this model only talks, without tools.`)
  : why === 'probe' ? T('בבדיקת הכלים המודל לא הפעיל כלים, ולכן בוט על המודל הזה רק משוחח, בלי כלים.', 'In the tool test the model did not call tools, so a bot on this model only talks, without tools.') : '';
export const tierPill = (t, why, ctx) => { const k = TIER()[t] ? t : 'unknown', x = TIER()[k]; return h('span', { class: 'pill ' + x[1], title: k === 'chat' && why ? tierWhyText(why, ctx) : TIER_TIP()[k] }, x[0]); };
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
        groupsOf(shown).map(([g, ms]) => [h('h4', { class: 'sgt' }, g), ms.map((m) => item(m.id, m.name, m.note, m.toolTier !== 'full' ? tierPill(m.toolTier, m.tierWhy, m.ctx) : null))]),
        !shown.length ? h('div', { class: 'muted small', style: { padding: '14px 11px' } }, q ? T('לא נמצא מודל כזה.', 'No such model.') : T('אין מודלים זמינים. חבר ספק בהגדרות › ספקים.', 'No models available. Connect a provider in Settings → Providers.')) : null);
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
  const paint = () => { const m = cur ? modelInfo(cur) : null; b.replaceChildren(h('span', {}, m ? m.name + (!sm && m.group && m.group !== 'Claude' ? ' · ' + m.group : '') : opts.first || '—'), m && !sm && m.toolTier !== 'full' && !m.missing ? tierPill(m.toolTier, m.tierWhy, m.ctx) : null, icon('chev')); };
  paint();
  return b;
}
// A switch whose change can be refused: onchange(on) returning false puts it back.
export function swc(on, onchange, label) {
  const b = h('button', { type: 'button', class: 'sw', role: 'switch', 'aria-label': label || null, onclick: async () => { const v = !b.classList.contains('on'); setSwitch(b, v); let ok = true; try { ok = await onchange(v); } catch (e) { ok = false; toast(errText(e.message)); } if (ok === false) setSwitch(b, !v); } });
  return setSwitch(b, on);
}

// ---------------------------------------------------------------- the Claude-connectors rule
// The connectors of the Claude account reach a bot only while it runs on a model of the Claude subscription. ONE
// function decides what a change does about that, for every screen that can change the model a bot lands on (the
// bot's model and mode, its fallback, the general fallback list, the auto pool, the new-bot form, the setup wizard,
// deleting a connection): connectorsEffect() says who loses the connectors and who newly GETS them; connectorsWarning()
// asks the owner before the change in either direction.
export const canUseConnectors = (id) => !!modelInfo(id).connectors;
export const botsWithConnectors = (bots = S.bots) => bots.filter((b) => b.claudeConnectors?.length);
const accountHasConnectors = () => { const c = claudeNowSafe(); return c.loggedIn !== false && c.connectors !== false; };
const claudeNowSafe = () => S.claude || P.claude || {};
// the models a bot answers with today (not its fallback): its own model, or the auto pool
const runsOn = (b) => (b.modelMode === 'manual' ? [b.model] : S.settings?.autoModels || []).filter(Boolean);
export const reachesConnectors = (b) => accountHasConnectors() && runsOn(b).some(canUseConnectors);
/** bots: one bot or a list (each with claudeConnectors: the names it may use). ids: the model(s) the change lets them
 *  land on. → { off: models among ids that cannot use the connectors, on: those that can,
 *               lose: bots that use the connectors today and would be on a model without them,
 *               gain: bots that cannot reach the connectors today and would be on a model that has them } */
export function connectorsEffect(bots, ids) {
  const all = [ids].flat().filter(Boolean), off = all.filter((id) => !canUseConnectors(id)), on = all.filter(canUseConnectors), mine = botsWithConnectors([bots].flat());
  return { off, on, lose: off.length ? mine.filter((b) => b._new || reachesConnectors(b)) : [], gain: on.length && accountHasConnectors() ? mine.filter((b) => !b._new && !reachesConnectors(b)) : [] };
}
// A sheet with a title, a sentence and a list, and two buttons. Resolves true on the primary button.
export function listDlg({ title, text, items = [], note, ok = T('אישור', 'OK'), cancel = T('ביטול', 'Cancel'), danger = false }) {
  return new Promise((res) => {
    const close = modal(h('div', { class: 'sheet', style: { width: 'min(480px,100%)' } }, h('div', { class: 'body' },
      h('p', { style: { margin: '4px 0 8px', fontSize: '16px', fontWeight: 600 } }, title),
      text ? h('p', { class: 'small muted', style: { margin: '0 0 8px' } }, text) : null,
      items.length ? h('ul', { class: 'askitems' }, items.map((x) => h('li', { dir: 'auto' }, x))) : null,
      note ? h('p', { class: 'small muted', style: { margin: '8px 0 0' } }, note) : null),
      h('div', { class: 'foot' }, cancel === null ? null : h('button', { class: 'btn', onclick: () => { res(false); close(); } }, cancel), h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => { res(true); close(); } }, ok))), { onclose: () => res(false) });
  });
}
const perBot = (list) => (list.length === 1 ? list[0].claudeConnectors.map((c) => h('span', { dir: 'auto' }, c)) : list.map((b) => [h('b', {}, h('bdi', {}, b.name)), ': ' + b.claudeConnectors.join(', ')]));
// Asked BEFORE a change. why: 'model' (the bot's own model or mode), 'fallback' (a fallback model), 'auto' (the pool
// auto-mode bots choose from). Resolves true when there is nothing to say or the owner chose to go on.
export async function connectorsWarning(bots, modelIds, why = 'model') {
  const e = connectorsEffect(bots, modelIds);
  if (e.lose.length) {
    const names = e.off.map(modelName).join(', '), one = e.lose.length === 1 ? e.lose[0] : null;
    const text = why === 'fallback' ? T(`הקונקטורים של חשבון Claude עובדים רק על מודל של Claude. בכל פעם ש${one ? one.name : 'בוט'} יעבור למודל הגיבוי ${names}, אלה לא יהיו זמינים:`, `The connectors of the Claude account work only on a Claude model. Whenever ${one ? one.name : 'a bot'} moves to the fallback model ${names}, these will not be available:`)
      : why === 'auto' ? T(`הקונקטורים של חשבון Claude עובדים רק על מודל של Claude. במשימות שבהן ${one ? one.name : 'בוט במצב אוטומטי'} יבחר ב-${names}, אלה לא יהיו זמינים:`, `The connectors of the Claude account work only on a Claude model. In tasks where ${one ? one.name : 'an auto-mode bot'} picks ${names}, these will not be available:`)
      : T(`הקונקטורים של חשבון Claude עובדים רק על מודל של Claude. כל עוד ${one ? one.name : 'הבוט'} על ${names}, אלה לא יהיו זמינים:`, `The connectors of the Claude account work only on a Claude model. While ${one ? one.name : 'the bot'} is on ${names}, these will not be available:`);
    if (!await listDlg({ title: T('הקונקטורים של Claude לא יעבדו עם המודל הזה', 'The Claude connectors will not work with this model'), text, items: perBot(e.lose), ok: T('החלף בכל זאת', 'Switch anyway') })) return false;
  }
  if (e.gain.length) {
    const names = e.on.map(modelName).join(', '), one = e.gain.length === 1 ? e.gain[0] : null;
    const text = why === 'fallback' ? T(`${names} הוא מודל של Claude. בכל פעם ש${one ? one.name : 'בוט'} יעבור אליו כמודל גיבוי, תהיה לו גישה לשירותים שמחוברים לחשבון Claude שלך:`, `${names} is a Claude model. Whenever ${one ? one.name : 'a bot'} falls back to it, the bot can reach the services connected to your Claude account:`)
      : why === 'auto' ? T(`${names} הוא מודל של Claude. במשימות שבהן ${one ? one.name : 'בוט במצב אוטומטי'} יבחר בו, תהיה לו גישה לשירותים שמחוברים לחשבון Claude שלך:`, `${names} is a Claude model. In tasks where ${one ? one.name : 'an auto-mode bot'} picks it, the bot can reach the services connected to your Claude account:`)
      : T(`על מודל של Claude (${names}) ל${one ? one.name : 'בוט'} תהיה גישה לשירותים שמחוברים לחשבון Claude שלך, שעד עכשיו לא היו זמינים לו:`, `On a Claude model (${names}), ${one ? one.name : 'the bot'} can reach the services connected to your Claude account, which it could not use until now:`);
    if (!await listDlg({ title: T('הבוט יקבל גישה לקונקטורים של חשבון Claude', 'The bot will get access to the Claude-account connectors'), text, items: perBot(e.gain), note: T('מה מותר לבוט בכל שירות קובעים בהגדרות הבוט › הרשאות.', "What the bot may do in each service is set in the bot's settings › Permissions."), ok: T('המשך', 'Continue') })) return false;
  }
  return true;
}
/** One line about the connectors for a place that has no bot yet (the new-bot form, the setup wizard), or null. */
export function connectorsHint(modelId, auto = false) {
  if (!accountHasConnectors()) return null;
  const ids = auto ? S.settings?.autoModels || [] : [modelId].filter(Boolean); if (!ids.length) return null;
  const on = ids.filter(canUseConnectors), off = ids.filter((id) => !canUseConnectors(id));
  if (!on.length) return T(`על ${off.map(modelName).join(', ')} הבוט לא יוכל להשתמש בקונקטורים של חשבון Claude (השירותים שמחוברים לחשבון, כמו מייל ויומן). הם עובדים רק על מודל של Claude.`, `On ${off.map(modelName).join(', ')} the bot cannot use the connectors of the Claude account (the services connected to it, such as mail and calendar). They work only on a Claude model.`);
  return (off.length ? T('במשימות שבהן ייבחר מודל שאינו של Claude, הקונקטורים של חשבון Claude לא יהיו זמינים לבוט. ', 'In tasks where a non-Claude model is picked, the Claude-account connectors are not available to the bot. ') : '')
    + T('על מודל של Claude לבוט יש גישה לשירותים שמחוברים לחשבון Claude שלך (קריאה וכתיבה, עם אישור שלך לפני כל כתיבה). אפשר לשנות בהגדרות הבוט › הרשאות.', 'On a Claude model the bot can reach the services connected to your Claude account (read and write, asking you before each write). Change it in the bot\'s settings › Permissions.');
}

// ---------------------------------------------------------------- server messages
// The server answers some errors in English only. The known ones are said here in the language of the screen; an
// unknown one is shown as it came.
const ERRS = [
  [/^no such connection$/i, () => T('החיבור הזה כבר לא קיים. ייתכן שנמחק ממכשיר אחר.', 'This connection no longer exists. It may have been deleted from another device.')],
  [/^models must be a list$/i, () => T('רשימת המודלים שנשלחה אינה תקינה.', 'The list of models that was sent is not valid.')],
  [/^(fallbackModel|builderModel|model): unknown model$/i, () => T('המודל הזה כבר לא זמין. בחר מודל אחר.', 'This model is no longer available. Choose another one.')],
  [/^mainBotId: no such bot$|^no such bot$/i, () => T('הבוט הזה כבר לא קיים.', 'This bot no longer exists.')],
  [/^no such connector$/i, () => T('הקונקטור הזה כבר לא קיים.', 'This connector no longer exists.')],
  [/^not found$/i, () => T('הפעולה הזאת לא קיימת בשרת הזה. ייתכן שצריך לעדכן את WitBox.', 'This server does not have this action. WitBox may need an update.')],
  [/^missing X-CB header$|^forbidden$/i, () => T('השרת דחה את הבקשה. טען מחדש את הדף ונסה שוב.', 'The server refused the request. Reload the page and try again.')],
  [/^cpus must be 1-(\d+)$/i, (m) => T(`מספר הליבות צריך להיות בין 1 ל-${m[1]}.`, `The number of CPU cores must be between 1 and ${m[1]}.`)],
  [/^memGb must be 1-(\d+)$/i, (m) => T(`הזיכרון צריך להיות בין 1 ל-${m[1]} GB.`, `The memory must be between 1 and ${m[1]} GB.`)],
  [/^this machine cannot run a virtual machine/i, () => T('המחשב הזה לא יכול להריץ מכונה וירטואלית (אין בו KVM).', 'This machine cannot run a virtual machine (it has no KVM).')],
  [/^no computer for the bots was chosen at install$/i, () => T('בהתקנה לא נבחר מחשב לבוטים. הרץ שוב את ההתקנה ובחר מחשב.', 'No computer for the bots was chosen at install. Run the installer again and choose one.')],
  [/^the network is run by the system Tailscale$/i, () => T('הרשת מנוהלת על ידי Tailscale של המערכת, ולא מכאן.', "The network is run by the system's Tailscale, not from here.")],
  [/^witbox-net is not installed/i, () => T('רכיב הרשת המובנית (witbox-net) לא מותקן בשרת. הרץ שוב את ההתקנה.', 'The built-in network component (witbox-net) is not installed on the server. Run the installer again.')],
  [/^unknown (step|agent|action)$/i, () => T('הפעולה הזאת לא מוכרת לשרת. ייתכן שצריך לעדכן את WitBox.', 'The server does not know this action. WitBox may need an update.')],
  [/^the request body (must be a JSON object|is not valid JSON)$/i, () => T('הבקשה שנשלחה לשרת אינה תקינה.', 'The request sent to the server was not valid.')],
  [/^the request body is too large$|^the message is too long$/i, () => T('ההודעה ארוכה מדי.', 'The message is too long.')],
  [/^there are too many bots$/i, () => T('יש כבר יותר מדי בוטים.', 'There are too many bots already.')],
  [/^Failed to fetch$|^NetworkError|^Load failed$/i, () => T('אין תשובה מהשרת. בדוק את החיבור ונסה שוב.', 'No answer from the server. Check the connection and try again.')],
  [/^HTTP (5\d\d)$/i, (m) => T(`תקלה בשרת (${m[1]}). נסה שוב בעוד רגע.`, `A server error (${m[1]}). Try again in a moment.`)],
  [/^HTTP (4\d\d)$/i, (m) => T(`השרת דחה את הבקשה (${m[1]}).`, `The server refused the request (${m[1]}).`)],
];
export function errText(msg) {
  const t = String(msg ?? '').trim();
  for (const [re, f] of ERRS) { const m = re.exec(t); if (m) return f(m); }
  return t.replace(/\s*\(acceptRisk\)/g, ''); // a field name of the API is not something to read
}
// 1 → "מודל אחד" / "1 model"; n → "n מודלים" / "n models"
export const count = (n, oneHe, manyHe, oneEn, manyEn) => (Number(n) === 1 ? T(oneHe, '1 ' + oneEn) : T(`${n} ${manyHe}`, `${n} ${manyEn}`));
const nModels = (n) => count(n, 'מודל אחד', 'מודלים', 'model', 'models');
// A small "?" that explains a word on first sight (hover, focus or tap).
export const hint = (text) => h('button', { type: 'button', class: 'hint', title: text, 'aria-label': text, onclick: (e) => { e.preventDefault(); e.stopPropagation(); toast(text, 6000); } }, '?');
export const TOKENS_HINT = () => T('טוקן הוא יחידת הטקסט שהמודל קורא וכותב: בערך מילה קצרה או חלק ממילה. לפי מספר הטוקנים נקבעים המחיר והזיכרון של המודל.', 'A token is the unit of text a model reads and writes: roughly a short word or a piece of one. Price and memory are counted in tokens.');
export const TIER_HINT = () => T('כלים מלאים: המודל מפעיל היטב את כל הכלים של הבוט (מחשב, קבצים, זיכרון). כלים מוגבלים: עובד, אבל עלול להיתקע במשימות ארוכות. שיחה בלבד: עונה בטקסט בלי כלים, ומתאים רק למשימות עזר.', "Full tools: the model handles all of a bot's tools well (computer, files, memory). Limited tools: works, but may get stuck on long tasks. Chat only: answers in text without tools, fit for helper jobs only.");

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
const claudePill = (c) => !c.loggedIn ? h('span', { class: 'pill bad' }, T('מנותק', 'Signed out')) : c.daysLeft != null && c.daysLeft <= 10 ? h('span', { class: 'pill warn' }, (c.daysLeft === 1 ? T('עוד יום אחד', '1 day left') : c.daysLeft <= 0 ? T('פג היום', 'Expires today') : T(`עוד ${c.daysLeft} ימים`, `${c.daysLeft} days left`))) : h('span', { class: 'pill ok' }, T('מחובר', 'Signed in'));
const dateOf = (ts) => (ts ? new Date(ts).toLocaleDateString(S.lang === 'he' ? 'he-IL' : 'en-GB') : '');
const AUX = () => [
  ['memory', T('זיכרון', 'Memory'), T('שולף ושומר זיכרונות תוך כדי שיחה', 'Recalls and saves memories during a conversation')],
  ['learn', T('למידה', 'Learning'), T('מסכם מה נלמד מהשיחות וכותב סקילים', 'Sums up what was learned and writes skills')],
  ['classify', T('סיווג מהיר', 'Quick classification'), T('מחליט כמה המשימה קשה ואיזה מודל מתאים לה', 'Decides how hard a task is and which model fits it')],
  ['draft', T('טיוטות', 'Drafts'), T('מנסח פרופיל של בוט חדש, כותרות ותקצירים', 'Drafts new-bot profiles, titles and summaries')],
  ['routine', T('שגרות', 'Routines'), T('בדיקות רקע קטנות של שגרות', 'Small background checks of routines')],
];

// ---- "Update model list": the provider is asked which models it offers now. One function per kind of provider does
// the asking and says what came of it; the button on a provider's card and the one inside its sheet both use it.
const UPDATE = () => T('עדכן רשימת מודלים', 'Update model list');
const namesOf = (list) => list.slice(0, 4).join(', ') + (list.length > 4 ? T(` ועוד ${list.length - 4}`, ` and ${list.length - 4} more`) : '');
async function updateConn(id) {
  const before = new Set((P.connections.find((x) => x.id === id)?.models || []).map((m) => m.id));
  const r = await post(`/providers/${id}/refresh`); if (!r?.id) return T('רשימת המודלים עודכנה.', 'The model list was updated.');
  P.connections = P.connections.map((x) => (x.id === r.id ? r : x)); changed();
  const fresh = r.models.filter((m) => !before.has(m.id)).map((m) => m.name || m.id);
  return fresh.length ? T(`נוספו ${fresh.length === 1 ? 'מודל אחד' : fresh.length + ' מודלים'}: ${namesOf(fresh)}. מודל חדש נכנס כבוי; מפעילים אותו בכרטיס של הספק.`, `${fresh.length === 1 ? '1 model was' : fresh.length + ' models were'} added: ${namesOf(fresh)}. A new model arrives switched off; switch it on in the provider's card.`) : T('הרשימה מעודכנת, אין מודלים חדשים.', 'The list is up to date, no new models.');
}
async function updateClaude() {
  const r = await post('/providers/claude/refresh'); if (!r?.models) throw new Error(T('השרת הזה עדיין לא תומך בעדכון הרשימה של Claude.', 'This server cannot update the Claude list yet.'));
  P.claudeModels = { at: r.at, models: r.models }; changed();
  const on = r.enabled || [], off = (r.added || []).filter((n) => !on.includes(n));
  if (!on.length && !off.length) return T('הרשימה מעודכנת, אין מודלים חדשים.', 'The list is up to date, no new models.');
  return [on.length ? T(`מודלים חדשים, זמינים לבחירה בבוטים: ${namesOf(on)}.`, `New models, ready to choose for bots: ${namesOf(on)}.`) : null,
    off.length ? T(`נוספו כבויים ${off.length === 1 ? 'מודל ותיק אחד' : off.length + ' מודלים ותיקים יותר'}; מפעילים אותם בכרטיס של Claude.`, `${off.length === 1 ? '1 older model was' : off.length + ' older models were'} added switched off; switch them on in the Claude card.`) : null].filter(Boolean).join(' ');
}
// The button on a card of the providers list. The card itself is a button (it opens the provider), so this one sits beside it.
function updateBtn(run, disabled) {
  const b = h('button', { type: 'button', class: 'btn sm pvupd', title: UPDATE(), 'aria-label': UPDATE(), disabled: !!disabled, onclick: async () => {
    if (b.disabled) return; b.disabled = true; b.replaceChildren(spinner(), h('span', {}, UPDATE()));
    try { toast(await run()); } catch (e) { toast(errText(e.message)); }
    if (b.isConnected) { b.disabled = false; b.replaceChildren(icon('refresh'), h('span', {}, UPDATE())); }
  } }, icon('refresh'), h('span', {}, UPDATE()));
  return b;
}
const card = (rowBtn, upd) => h('div', { class: 'pvcard' }, rowBtn, upd);

export function providersView(content) { live = content; paintPage(content); loadProviders().then(deepLink); }
// /?pv=add:<provider> | login:<connection> | conn:<connection> opens that sheet once (links from guides, and the screenshots)
let linked = false;
function deepLink() { if (linked || !P.ok) return; linked = true; const [k, v] = (new URLSearchParams(location.search).get('pv') || '').split(':'); if (k === 'add') addProvider(v); else if (k === 'login' && v) loginSheet(v); else if (k === 'conn' && v) connSheet(v); }

function paintPage(content) {
  const head = h('div', { class: 'row' }, h('h2', { class: 'grow' }, T('ספקים', 'Providers')), P.ok ? h('button', { class: 'btn primary sm', onclick: () => addProvider() }, icon('plus'), T('הוספת ספק', 'Add provider')) : null);
  if (!P.ok) return content.replaceChildren(head, h('p', { class: 'muted small' }, P.ok === null ? T('טוען…', 'Loading…') : T('השרת הזה עדיין לא תומך בחיבור ספקים. עדכן את WitBox בהגדרות › עדכונים.', 'This server does not support providers yet. Update WitBox in Settings → Updates.')));
  const c = claudeNow(), nClaude = allModels().filter((m) => m.engine === 'claude').length;
  const claudeRow = c.loggedIn == null ? null : card(h('button', { class: 'srow vitem', onclick: claudeSheet }, h('span', { class: 'pvtile', style: { background: '#d97757' } }, 'C'),
    h('div', { class: 'grow' }, h('div', { class: 'pvname' }, h('b', {}, 'Claude'), h('span', { class: 'pill' }, c.mode === 'apikey' ? KIND().apikey : T('מנוי Claude', 'Claude subscription'))),
      h('div', { class: 'tiny' }, !c.loggedIn ? T('לא מחובר', 'Not signed in') : [c.email ? h('bdi', { dir: 'ltr' }, c.email) : null, nModels(nClaude), c.expiresAt ? T('בתוקף עד ', 'valid until ') + dateOf(c.expiresAt) : null].filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x])))),
    claudePill(c), icon('chev')), P.claudeModels ? updateBtn(updateClaude, !c.loggedIn) : null);
  const connRow = (x) => { const on = x.models.filter((m) => m.enabled).length; return card(h('button', { class: 'srow vitem', onclick: () => (x.kind === 'subscription' && x.status === 'needs-login' ? loginSheet(x.id) : connSheet(x.id)) }, tile(x.label, x.provider),
    h('div', { class: 'grow' }, h('div', { class: 'pvname' }, h('b', { dir: 'auto' }, x.label), h('span', { class: 'pill' }, KIND()[x.kind] || x.kind)),
      h('div', { class: 'tiny' }, x.kind === 'subscription' ? [T('דרך ', 'through ') + (subOf(x).app || x.cli), x.account?.email ? [' · ', h('bdi', { dir: 'ltr' }, x.account.email)] : null, x.status === 'ok' ? ' · ' + (on === 1 ? T('מודל פעיל אחד', '1 model enabled') : T(`${on} מודלים פעילים`, `${on} models enabled`)) : null] : (x.models.length === 1 ? T(`מודל אחד, ${on ? 'פעיל' : 'כבוי'}`, `1 model, ${on ? 'enabled' : 'off'}`) : T(`${x.models.length} מודלים, ${on} פעילים`, `${x.models.length} models, ${on} enabled`))),
      x.status === 'error' && x.error ? h('div', { class: 'tiny bad', dir: 'auto' }, errText(x.error)) : null),
    statusPill(x), icon('chev')), updateBtn(() => updateConn(x.id), x.kind === 'subscription' && x.status === 'needs-login')); };
  const auxRow = ([k, name, sub]) => h('div', { class: 'srow pvaux' }, h('div', { class: 'grow' }, h('div', {}, name), h('div', { class: 'tiny' }, sub)), modelBtn({ sm: true, value: P.aux?.[k] || '', title: name, chat: true, first: T('אוטומטי (הזול ביותר שמתאים)', 'Automatic (cheapest that fits)'),
    onpick: async (v) => { try { const r = await patch('/providers/aux', { [k]: v || null }); P.aux = r?.aux || (r && !r.error && typeof r === 'object' ? r : { ...P.aux, [k]: v || null }); changed(); } catch (e) { toast(errText(e.message)); return false; } } }));
  const saveFb = async (models) => { try { const r = await patch('/providers/fallback', { models }); P.fallback = Array.isArray(r) ? r : r?.fallback || models; } catch (e) { toast(errText(e.message)); } changed(); };
  const fb = P.fallback || [];
  const move = (i, d) => { const a = [...fb]; [a[i], a[i + d]] = [a[i + d], a[i]]; saveFb(a); };
  const fbRow = (id, i) => { const m = modelInfo(id); return h('div', { class: 'srow' }, h('span', { class: 'pvnum' }, i + 1), h('div', { class: 'grow' }, h('div', {}, m.name), m.group ? h('div', { class: 'tiny' }, m.group) : null),
    m.toolTier !== 'full' && !m.missing ? tierPill(m.toolTier, m.tierWhy, m.ctx) : null,
    h('span', { class: 'pvctl' }, h('button', { class: 'iconbtn', disabled: i === 0, title: T('העלה', 'Move up'), 'aria-label': T('העלה', 'Move up'), onclick: () => move(i, -1) }, icon('up')), h('button', { class: 'iconbtn', disabled: i === fb.length - 1, title: T('הורד', 'Move down'), 'aria-label': T('הורד', 'Move down'), onclick: () => move(i, 1) }, icon('down')), ibtn('x', T('הסר', 'Remove'), () => saveFb(fb.filter((_, j) => j !== i))))); };
  const addFb = async () => { const v = await pickModel({ title: T('הוספת מודל גיבוי', 'Add a fallback model'), exclude: fb }); if (!v) return; if (!await connectorsWarning(S.bots, v, 'fallback')) return; saveFb([...fb, v]); };
  content.replaceChildren(head,
    h('p', { class: 'tiny', style: { margin: '-6px 4px 14px' } }, T('השירותים שהבוטים רצים עליהם: מנוי Claude, מפתח API של ספק אחר, או מודל מקומי שרץ אצלך. המפתחות נשמרים מוצפנים בשרת בלבד ואינם מוצגים שוב. אם משהו לא עובד עם ספק מסוים, אפשר להעביר את הבוט למודל של ספק אחר בהגדרות הבוט.', 'The services your bots run on: the Claude subscription, an API key of another provider, or a local model on your own machine. Keys are stored encrypted on the server only and are never shown again. If something does not work with one provider, move the bot to a model of another provider in the bot\'s settings.')),
    h('div', { class: 'sgroup' }, claudeRow, P.connections.map(connRow),
      !P.connections.length ? h('div', { class: 'srow muted small' }, T('עדיין לא חובר ספק נוסף. "הוספת ספק" מחברת מפתח API, מנוי של ספק אחר או מודל מקומי.', 'No other provider yet. "Add provider" connects an API key, another vendor\'s subscription or a local model.')) : null),
    ...group(T('מודלים למשימות עזר', 'Helper models'), h('div', { class: 'srow plain' }, h('div', { class: 'tiny' }, T('עבודות קטנות שרצות מאחורי הקלעים. מודל קטן וזול מספיק לרובן.', 'Small jobs that run behind the scenes. A small, cheap model is enough for most of them.'))), AUX().map(auxRow)),
    ...group(T('כשמודל לא זמין', 'When a model is unavailable'), h('div', { class: 'srow plain' }, h('div', { class: 'tiny' }, T('כשהמודל של בוט לא עונה (עומס, מכסה שנגמרה או תקלה אצל הספק), WitBox מנסה את המודלים האלה לפי הסדר.', "When a bot's model does not answer (rate limit, used-up quota or an outage), WitBox tries these models in order."))),
      fb.map(fbRow), !fb.length ? h('div', { class: 'srow muted small' }, T('הרשימה ריקה: כשמודל לא זמין, הבוט ידווח על שגיאה.', 'The list is empty: when a model is unavailable the bot reports an error.')) : null,
      h('div', { class: 'srow' }, h('button', { class: 'btn sm', onclick: addFb }, icon('plus'), T('הוספת מודל', 'Add a model')))));
}

// The Claude sign-in (shown on the Models page until 1.15).
function claudeSheet() {
  const code = (s) => h('code', { dir: 'ltr' }, s);
  let busy = false, note = null;
  const sheet = h('div', { class: 'sheet', style: { width: 'min(560px,100%)' } }), body = h('div', { class: 'body' });
  const draw = () => {
    const c = claudeNow(), cm = P.claudeModels, keep = body.scrollTop;
    const how = !c.loggedIn ? [T('במחשב השרת הרץ: ', 'On the server machine run: '), code('witbox login')]
      : c.mode === 'token' ? [T('מחובר באסימון לשנה. לחזרה להתחברות רגילה (עם הקונקטורים): ', 'Signed in with a one-year token. To go back to a regular sign-in (with the connectors): '), code('witbox login')]
      : c.mode === 'apikey' ? [T('מחובר במפתח API.', 'Signed in with an API key.')]
      : [T('מחדשים במחשב השרת עם ', 'Renew on the server machine with '), code('witbox login'), T('. להתחברות לשנה בלי חידוש (ובלי הקונקטורים של Claude): ', '. For a one-year sign-in with no renewal (and without the Claude connectors): '), code('witbox login --year')];
    const update = async () => { busy = true; draw(); try { note = { text: await updateClaude() }; } catch (e) { note = { text: errText(e.message), bad: true }; } busy = false; draw(); };
    const toggle = async (m, v) => { try { const r = await patch('/providers/claude', { models: { [m.id]: { enabled: v } } }); if (r?.models) P.claudeModels = r; note = null; changed(); return true; } catch (e) { note = { text: errText(e.message), bad: true }; draw(); return false; } };
    const mrow = (m) => h('div', { class: 'srow pvmodel' }, h('div', { class: 'grow' }, h('b', { dir: 'ltr' }, m.name), h('div', { class: 'tiny', dir: 'ltr', style: { textAlign: 'start' } }, m.id),
        m.gone ? h('div', { class: 'tiny', style: { color: 'var(--warn)' } }, T('החשבון כבר לא מציע את המודל הזה.', 'The account no longer offers this model.')) : null),
      h('span', { class: 'pvctl' }, m.base ? h('span', { class: 'pill ok' }, T('פעיל', 'Enabled')) : swc(m.enabled, (v) => toggle(m, v), T('המודל פעיל: ', 'Model enabled: ') + m.name)));
    body.replaceChildren(h('div', { class: 'sgroup' },
        row(T('מצב', 'Status'), null, claudePill(c)),
        c.loggedIn && c.email ? row(T('מחובר כ', 'Signed in as'), null, h('span', { class: 'small', dir: 'ltr' }, c.email + (c.plan ? ' (' + c.plan + ')' : ''))) : null,
        c.loggedIn && c.expiresAt ? row(T('ההתחברות בתוקף עד', 'The sign-in is valid until'), null, h('span', { class: 'small' }, dateOf(c.expiresAt))) : null,
        c.loggedIn ? row(T('הקונקטורים של חשבון Claude', 'The Claude-account connectors'), c.connectors ? T('זמינים לבוטים שרצים על מודל של Claude.', 'Available to bots that run on a Claude model.') : T('זמינים רק בהתחברות רגילה לחשבון claude.ai.', 'Available only with a regular claude.ai sign-in.'), h('span', { class: 'pill ' + (c.connectors ? 'ok' : '') }, c.connectors ? T('זמינים', 'Available') : T('לא זמינים', 'Not available'))) : null),
      h('p', { class: 'small muted pvhow' }, how),
      c.mode === 'apikey' ? null : h('div', { class: 'row', style: { margin: '12px 4px 0' } }, h('button', { class: 'btn ' + (c.loggedIn ? '' : 'primary'), onclick: () => { close(); claudeLoginSheet(); } }, c.loggedIn ? T('התחברות מחדש מכאן', 'Sign in again from here') : T('התחברות מכאן', 'Sign in from here'))),
      cm ? [ // a server from before the list could be updated sends no claudeModels
        h('div', { class: 'row', style: { marginTop: '16px' } }, h('h4', { class: 'sgt grow', style: { margin: '6px 4px' } }, T('מודלים', 'Models')), h('button', { class: 'btn sm', disabled: busy || !c.loggedIn, onclick: update }, busy ? spinner() : icon('refresh'), UPDATE())),
        note ? h('div', { class: note.bad ? 'pverr' : 'small muted', dir: 'auto', style: { margin: '6px 4px' } }, note.text) : null,
        h('div', { class: 'sgroup', style: { marginTop: '8px' } }, cm.models.map(mrow)),
        h('p', { class: 'tiny', style: { margin: '6px 4px 0' } }, T('"עדכן רשימת מודלים" שואל את חשבון Claude אילו מודלים הוא מציע עכשיו. מודל חדש שיצא נכנס פעיל וזמין לבחירה בבוטים; מודלים ותיקים יותר נכנסים כבויים. המצב האוטומטי ממשיך לבחור רק מהמודלים שסימנת לו בהגדרות › מודלים.', '"Update model list" asks the Claude account which models it offers now. A newly released model arrives enabled and ready to choose for bots; older models arrive switched off. Automatic mode keeps choosing only from the models you ticked for it in Settings → Models.')
          + (cm.at ? ' ' + T('עודכן לאחרונה: ', 'Last updated: ') + dateOf(cm.at) + '.' : '')) ] : null);
    body.scrollTop = keep;
  };
  sheet.replaceChildren(h('header', { class: 'head' }, h('span', { class: 'pvtile', style: { background: '#d97757' } }, 'C'), h('div', { class: 'ttl' }, h('b', {}, 'Claude'), h('small', {}, T('החיבור ל-Claude', 'The Claude sign-in'))), ibtn('x', T('סגור', 'Close'), () => close())), body);
  draw(); sheets.add(draw);
  const close = modal(sheet, { onclose: () => sheets.delete(draw) });
}
// The Claude sign-in without a terminal (server/claudeauth.mjs relays `claude auth login`): the link is opened on any
// device, Claude's page then shows a code, and the code is pasted here.
export function claudeLoginSheet() {
  let st = null, error = null, timer = null, shut = false, draft = '';
  const sheet = h('div', { class: 'sheet', style: { width: 'min(480px,100%)' } }), body = h('div', { class: 'body' });
  const stop = () => { clearTimeout(timer); timer = null; };
  const poll = async () => { if (shut) return; try { const r = await api('/claude/login'); if (r.state !== 'idle') st = { ...st, ...r }; } catch {} if (st?.state === 'waiting') timer = setTimeout(poll, 2000); else if (st?.state === 'done') { await loadProviders(); changed(); } draw(); };
  const begin = async () => { stop(); st = null; error = null; draw(); try { st = await post('/claude/login'); if (st.state === 'waiting') timer = setTimeout(poll, 2000); } catch (e) { error = errText(e.message); } draw(); };
  const draw = () => {
    sheet.replaceChildren(h('header', { class: 'head' }, h('span', { class: 'pvtile', style: { background: '#d97757' } }, 'C'), h('div', { class: 'ttl' }, h('b', {}, T('התחברות ל-Claude', 'Sign in to Claude')), h('small', {}, T('ישירות מול Anthropic, עם המנוי שלך', 'Directly with Anthropic, with your subscription'))), ibtn('x', T('סגור', 'Close'), () => close())), body);
    if (error || st?.state === 'failed' || st?.state === 'expired') return body.replaceChildren(h('div', { class: 'pvlogin' },
      h('div', { class: 'pverr', dir: 'auto', style: { alignSelf: 'stretch', textAlign: 'start' } }, st?.state === 'expired' ? T('הזמן להתחברות עבר. מתחילים שוב ומקבלים קישור חדש.', 'The sign-in timed out. Start again to get a new link.') : (T('ההתחברות לא הושלמה', 'The sign-in was not completed') + (error || st?.error ? ': ' + errText(error || st.error) : '.'))),
      h('button', { class: 'btn primary', onclick: begin }, T('נסה שוב', 'Try again')),
      h('div', { class: 'tiny' }, T('אפשר גם במחשב השרת: ', 'Also possible on the server machine: '), h('code', { dir: 'ltr' }, 'witbox login'))));
    if (!st) return body.replaceChildren(h('div', { class: 'pvlogin', style: { padding: '26px 0' } }, h('div', { class: 'pvwait' }, spinner(), T('מבקש קישור התחברות…', 'Asking for a sign-in link…'))));
    if (st.state === 'done') return body.replaceChildren(h('div', { class: 'pvlogin', style: { padding: '10px 0' } }, h('div', { class: 'pvdone' }, icon('check')), h('b', { style: { fontSize: '17px' } }, T('מחובר', 'Signed in')),
      P.claude?.email ? h('div', { class: 'small muted', dir: 'ltr' }, P.claude.email) : null, h('button', { class: 'btn primary', onclick: () => close() }, T('סגור', 'Close'))));
    const codeIn = h('input', { class: 'in', dir: 'ltr', 'data-k': 'code', autocomplete: 'off', spellcheck: false, value: draft, placeholder: T('הקוד שהדף הציג', 'The code the page showed'), oninput: (e) => { draft = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') submit(); } });
    const submit = async () => { const v = codeIn.value.trim(); if (!v) return; try { st = { ...st, ...(await post('/claude/login/code', { code: v })) }; draft = ''; draw(); } catch (e) { toast(errText(e.message)); } };
    const had = document.activeElement?.dataset?.k === 'code', mins = st.expiresAt ? Math.max(1, Math.round((st.expiresAt - Date.now()) / 60000)) : 0;
    body.replaceChildren(h('div', { class: 'pvlogin' },
      h('ol', {}, h('li', {}, T('פתח את הקישור, במחשב הזה או בטלפון (אפשר לסרוק את הקוד).', 'Open the link, on this computer or on your phone (you can scan the code).')), h('li', {}, T('התחבר לחשבון Claude ואשר.', 'Sign in to your Claude account and approve.')), h('li', {}, T('הדף יציג קוד אישור. הדבק אותו כאן למטה.', 'The page will show an authorization code. Paste it below.'))),
      h('div', { class: 'row', style: { gap: '8px', justifyContent: 'center' } }, h('a', { class: 'btn primary', href: st.url, target: '_blank', rel: 'noopener noreferrer' }, T('פתח את הקישור', 'Open the link')), copyBtn(st.url, T('העתק קישור', 'Copy link'))),
      qrCanvas(st.url),
      h('div', { class: 'row', style: { gap: '8px', alignSelf: 'stretch' } }, codeIn, h('button', { class: 'btn primary', onclick: submit }, T('שלח', 'Send'))),
      h('div', { class: 'pvwait' }, spinner(), st.sent ? T('בודק את הקוד…', 'Checking the code…') : T('מחכה לקוד…', 'Waiting for the code…'), mins ? h('span', { class: 'tiny' }, (mins === 1 ? T('(הקישור בתוקף עוד כדקה)', '(the link is valid for about one more minute)') : T(`(הקישור בתוקף עוד כ-${mins} דקות)`, `(the link is valid for about ${mins} more minutes)`))) : null)));
    if (had) body.querySelector('[data-k="code"]')?.focus();
  };
  const close = modal(sheet, { onclose: () => { shut = true; stop(); if (st?.state === 'waiting') api('/claude/login', { method: 'DELETE' }).catch(() => {}); } });
  begin();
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
      catch (e) { err.textContent = errText(e.message); err.hidden = false; go.disabled = false; go.replaceChildren(T('המשך להתחברות', 'Continue to sign-in')); }
    };
    const again = h('button', { class: 'btn primary', onclick: async () => { again.disabled = true; again.replaceChildren(spinner(), T('בודק…', 'Checking…')); await loadProviders(); const now = P.catalog.find((x) => x.id === c.id) || c; if (!now.subscription?.installed || now.subscription?.tooOld) toast(T(`${app} עדיין לא נמצא בשרת`, `${app} was not found on the server yet`)); if (sheet.isConnected) subForm(now, accepted); } }, T('בדוק שוב', 'Check again'));
    const missing = !sub.installed || sub.tooOld, cmd = sub.installHint?.command || '';
    sheet.replaceChildren(head, h('div', { class: 'body' },
      h('p', { style: { margin: '0 0 6px', lineHeight: 1.55 } }, T(`WitBox מפעיל על השרת שלך את ${app}, התוכנה הרשמית של ${vendor}, והבוטים עובדים דרכה עם הכלים של WitBox.`, `WitBox runs ${app}, ${vendor}'s official app, on your server, and the bots work through it with WitBox's tools.`)),
      h('p', { class: 'small muted', style: { margin: '0 0 12px', lineHeight: 1.55 } }, T(`ההתחברות היא ישירות מול ${vendor}, בדפדפן שלך. הסיסמה לא עוברת דרך WitBox, והשימוש נספר במנוי שלך.`, `You sign in directly with ${vendor}, in your browser. Your password never passes through WitBox, and usage counts against your subscription.`)),
      T(c.note?.he, c.note?.en) ? h('p', { class: 'tiny', style: { margin: '0 0 12px' } }, T(c.note.he, c.note.en)) : null,
      missing ? h('div', { class: 'pvstep' }, h('b', {}, sub.tooOld ? T(`צריך לעדכן את ${app}`, `${app} needs an update`) : T(`קודם התקן את ${app} בשרת`, `First install ${app} on the server`)),
        h('div', { class: 'small muted', style: { margin: '4px 0 8px' } }, sub.tooOld ? T(`בשרת מותקנת גרסה ${sub.version}; נדרשת ${sub.minVersion} ומעלה. הרץ במחשב השרת:`, `The server has version ${sub.version}; ${sub.minVersion} or newer is needed. Run on the server machine:`) : T('הרץ את הפקודה הזאת במחשב השרת (ההתקנה הרשמית של הספק):', 'Run this command on the server machine (the vendor\'s official installer):')),
        h('div', { class: 'pvcmd' }, h('code', { dir: 'ltr' }, cmd), copyBtn(cmd)),
        sub.installHint?.url ? h('a', { class: 'small', href: sub.installHint.url, target: '_blank', rel: 'noopener noreferrer' }, T('הוראות ההתקנה של הספק', 'The vendor\'s install guide')) : null)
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
      catch (e) { err.textContent = errText(e.message); err.hidden = false; go.disabled = false; go.replaceChildren(T('חבר', 'Connect')); }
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
        found.replaceChildren(list.length ? h('div', { class: 'sgroup', style: { marginTop: '10px' } }, list.map((f) => { const cat = P.catalog.find((x) => x.id === f.provider); return h('div', { class: 'srow' }, tile(cat?.name || f.provider, f.provider), h('div', { class: 'grow' }, h('b', {}, cat?.name || f.provider), h('div', { class: 'tiny', dir: 'ltr', style: { textAlign: 'start' } }, f.baseUrl), h('div', { class: 'tiny' }, nModels((f.models || []).length))), h('button', { class: 'btn sm primary', onclick: () => connect({ provider: f.provider, kind: 'local', baseUrl: f.baseUrl }) }, T('חבר', 'Connect'))); }))
          : h('div', { class: 'small muted', style: { marginTop: '10px' } }, T('לא נמצא שרת מקומי פעיל. הפעל את Ollama או LM Studio ונסה שוב, או הזן כתובת ידנית.', 'No running local server was found. Start Ollama or LM Studio and try again, or enter the address by hand.')));
      } catch (x) { found.replaceChildren(h('div', { class: 'pverr', dir: 'auto' }, errText(x.message))); }
      b.disabled = false;
    };
    const drawFields = () => fields.replaceChildren(
      ...(d.kind === 'apikey' ? [...field(T('מפתח API', 'API key'), inp('apiKey', T('הדבקה כאן', 'Paste here'), 'password'), c.keyUrl ? h('a', { href: c.keyUrl, target: '_blank', rel: 'noopener noreferrer' }, T('איפה משיגים מפתח?', 'Where do I get a key?')) : null),
          h('details', { class: 'adv' }, h('summary', {}, T('אפשרויות נוספות', 'More options')), ...field(T('כתובת השרת', 'Server address'), inp('baseUrl', c.baseUrl || 'https://…'), T('משנים רק אם קיבלת מהספק כתובת אחרת.', 'Change only if the provider gave you a different address.')), ...field(T('שם לתצוגה', 'Display name'), inp('label', c.name)))]
        : d.kind === 'local' ? [h('button', { class: 'btn', style: { marginTop: '6px' }, onclick: detect }, icon('search'), T('חיפוש שרתים מקומיים', 'Find local servers')), found,
          ...field(T('או כתובת השרת', 'Or the server address'), inp('baseUrl', 'http://127.0.0.1:11434/v1'), T('על המחשב הזה או על מחשב אחר ברשת שלך.', 'On this machine or on another machine in your network.')), ...field(T('שם לתצוגה', 'Display name'), inp('label', c.name))]
        : [...field(T('כתובת השרת', 'Server address'), inp('baseUrl', 'https://example.com/v1')),
          h('label', { class: 'f' }, T('סוג החיבור', 'Protocol')), h('div', { class: 'seg pvseg' }, [['chat', 'Chat Completions'], ['responses', 'Responses'], ['anthropic', 'Anthropic']].map(([k, l]) => h('button', { type: 'button', class: d.apiMode === k ? 'on' : '', onclick: () => { d.apiMode = k; drawFields(); } }, l))),
          h('div', { class: 'tiny', style: { marginTop: '4px' } }, T('אם לא ברור איזה: רוב השרתים עובדים עם Chat Completions.', 'Not sure? Most servers work with Chat Completions.')),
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
  const send = async (b) => { try { const c = await patch('/providers/' + id, b); if (c?.id) set(c); return true; } catch (e) { say(errText(e.message), true); return false; } };
  const draw = () => {
    const c = P.connections.find((x) => x.id === id); if (!c) return close();
    const keep = body.scrollTop, act = sheet.contains(document.activeElement) ? document.activeElement : null, focus = act?.dataset?.k, typed = act?.value;
    const probe = async (m) => {
      state.set(m.id, 'run'); draw();
      try { const r = await post(`/providers/${id}/probe`, { model: m.id }); state.set(m.id, { ok: true, reason: r.reason || '' }); const cur = P.connections.find((x) => x.id === id); if (cur) set({ ...cur, models: cur.models.map((x) => (x.id === m.id ? { ...x, tier: r.tier || x.tier, tierWhy: r.tierWhy || null, ctx: r.ctx || x.ctx, probedAt: Date.now() } : x)) }); }
      catch (e) { state.set(m.id, { error: errText(e.message) }); draw(); }
    };
    const sub = c.kind === 'subscription', app = subOf(c).app || c.cli;
    const price = (m) => sub ? T('כלול במנוי', 'Included in the subscription') : m.price ? T(`$${m.price.in} קלט · $${m.price.out} פלט, למיליון טוקנים`, `$${m.price.in} in · $${m.price.out} out per million tokens`) : c.kind === 'local' ? T('רץ אצלך, בלי תשלום', 'Runs on your machine, no charge') : T('מחיר לא ידוע', 'Price unknown');
    const mrow = (m) => { const st = state.get(m.id);
      return h('div', { class: 'srow pvmodel' }, h('div', { class: 'grow' }, h('b', { dir: 'ltr' }, m.name || m.id), h('div', { class: 'tiny' }, [m.ctx ? T(`זוכר עד ${kfmt(m.ctx)} טוקנים בשיחה`, `remembers up to ${kfmt(m.ctx)} tokens per conversation`) : null, price(m)].filter(Boolean).join(' · ')),
          st?.error ? h('div', { class: 'tiny bad', dir: 'auto' }, T('הבדיקה נכשלה: ', 'The test failed: ') + st.error) : st?.ok ? h('div', { class: 'tiny', style: { color: 'var(--ok)' } }, T('נבדק עכשיו', 'Tested just now')) : null,
          m.tier === 'chat' && (m.tierWhy || st?.reason) ? h('div', { class: 'tiny', dir: 'auto', style: { color: 'var(--warn)' }, 'data-why': m.tierWhy || 'probe' }, T('שיחה בלבד — ', 'Chat only — ') + tierWhyText(m.tierWhy, m.ctx)) : null),
        h('span', { class: 'pvctl' }, tierPill(m.tier, m.tierWhy, m.ctx), h('button', { class: 'btn sm', disabled: st === 'run', onclick: () => probe(m) }, st === 'run' ? [spinner(), T('בודק…', 'Testing…')] : T('בדיקה', 'Test')),
          swc(m.enabled, (v) => send({ models: { [m.id]: { enabled: v } } }), T('המודל פעיל: ', 'Model enabled: ') + (m.name || m.id)))); };
    const keyIn = h('input', { class: 'in', dir: 'ltr', type: 'password', autocomplete: 'new-password', 'data-k': 'key', value: keyDraft, oninput: (e) => { keyDraft = e.target.value; }, placeholder: c.hasKey ? T('•••••••• (ללא שינוי)', '•••••••• (unchanged)') : T('הדבקה כאן', 'Paste here') });
    const saveKey = async () => { const v = keyIn.value.trim(); if (!v) return; keyIn.value = keyDraft = ''; if (await send({ apiKey: v })) { toast(T('המפתח הוחלף', 'The key was replaced')); say(null); } };
    sheet.replaceChildren(
      h('header', { class: 'head' }, tile(c.label, c.provider), h('div', { class: 'ttl' }, h('b', {}, c.label), h('small', {}, KIND()[c.kind] || c.kind)), statusPill(c), ibtn('x', T('סגור', 'Close'), () => close())),
      body,
      h('div', { class: 'foot' }, h('button', { class: 'btn danger', style: { marginInlineEnd: 'auto' }, onclick: remove }, icon('trash'), T('מחיקת החיבור', 'Delete connection')), h('button', { class: 'btn', onclick: () => close() }, T('סגור', 'Close'))));
    body.replaceChildren(
      c.status === 'error' && c.error ? h('div', { class: 'pverr', dir: 'auto' }, errText(c.error)) : null,
      sub && c.status === 'needs-login' ? h('div', { class: 'pvstep' }, h('b', {}, T('החשבון לא מחובר', 'The account is not signed in')), h('div', { class: 'small muted', style: { margin: '4px 0 8px' } }, T(`התחבר ישירות מול הספק; ${app} שומר את ההתחברות בשרת.`, `You sign in directly with the vendor; ${app} keeps the sign-in on the server.`)), h('button', { class: 'btn primary', onclick: () => { close(); loginSheet(id); } }, T('התחברות', 'Sign in'))) : null,
      note ? h('div', { class: note.bad ? 'pverr' : 'small muted', dir: 'auto', style: { marginBottom: '8px' } }, note.text) : null,
      h('div', { class: 'row' }, h('h4', { class: 'sgt grow', style: { margin: '6px 4px' } }, T('מודלים', 'Models'), hint(TOKENS_HINT() + ' ' + TIER_HINT())), h('button', { class: 'btn sm', disabled: busy, onclick: async () => { busy = true; draw(); try { note = { text: await updateConn(id) }; } catch (e) { note = { text: errText(e.message), bad: true }; } busy = false; draw(); } }, busy ? spinner() : icon('refresh'), UPDATE())),
      h('div', { class: 'sgroup', style: { marginTop: '8px' } }, c.models.length ? c.models.map(mrow) : h('div', { class: 'srow muted small' }, T('הספק לא החזיר מודלים. אפשר לנסות "עדכן רשימת מודלים".', 'The provider returned no models. Try "Update model list".'))),
      h('p', { class: 'tiny', style: { margin: '6px 4px 0' } }, (sub ? T('אלה המודלים שהמנוי נותן. ', 'These are the models the subscription gives. ') : '') + T('"בדיקה" מריצה משימה קצרה עם כלים (כמה שניות, כמה מאות טוקנים). כלים מלאים: מתאים לבוטים. כלים מוגבלים: עובד, אבל עלול להיתקע במשימות ארוכות. שיחה בלבד: רק למשימות עזר, לא לבוטים.', '"Test" runs a short task with tools (a few seconds, a few hundred tokens). Full tools: fits bots. Limited tools: works, but may get stuck on long tasks. Chat only: for helper jobs only, not for bots.')),
      sub ? [h('h4', { class: 'sgt' }, T('מה שונה במנוי הזה', 'What is different on this subscription')), h('ul', { class: 'pvlim' },
        h('li', {}, T(`הבוט רץ בתוך ${app}, עם הכלים של WitBox בלבד. הכלים של ${app} עצמו כבויים.`, `The bot runs inside ${app}, with WitBox's tools only. ${app}'s own tools are switched off.`)),
        h('li', {}, T('אין מחיר לשימוש: בשיחה מוצגים טוקנים בלי סכום, והמכסה היא של המנוי.', 'No per-use price: the chat shows tokens without an amount, and the quota is the subscription\'s.')),
        h('li', {}, T('הקונקטורים של חשבון Claude לא זמינים, וחיפוש באינטרנט נעשה דרך המחשב של הבוט.', 'The Claude-account connectors are not available, and web search goes through the bot\'s computer.'))) ] : null,
      h('h4', { class: 'sgt' }, T('החיבור', 'Connection')),
      sub ? h('div', { class: 'sgroup' },
        h('div', { class: 'srow pvfield' }, h('div', { class: 'grow' }, T('שם', 'Name')), h('input', { class: 'in', dir: 'auto', 'data-k': 'label', value: c.label, onchange: (e) => { const v = e.target.value.trim(); if (v && v !== c.label) send({ label: v }); } })),
        row(T('חשבון', 'Account'), c.status === 'ok' ? [c.account?.email ? h('bdi', { dir: 'ltr' }, c.account.email) : T('מחובר', 'Signed in'), c.account?.plan ? ' · ' + c.account.plan : ''] : T('לא מחובר', 'Not signed in'),
          c.status === 'ok' ? h('button', { class: 'btn sm', onclick: async () => { if (!await confirmDlg(T(`להתנתק מ-${c.label}? בוטים שרצים עליו לא יוכלו לענות עד שתתחבר שוב.`, `Sign out of ${c.label}? Bots that run on it cannot answer until you sign in again.`), T('התנתק', 'Sign out'), true)) return; try { const r = await post(`/providers/${id}/logout`); if (r?.id) set(r); } catch (e) { say(errText(e.message), true); } } }, T('התנתק', 'Sign out')) : h('button', { class: 'btn sm primary', onclick: () => { close(); loginSheet(id); } }, T('התחברות', 'Sign in'))),
        row(T('התוכנה', 'The app'), c.sandboxed ? T(`${app} רץ בשרת בתוך ארגז חול: הוא רואה רק את התיקייה שלו, לא את הקבצים שלך ולא את הנתונים של WitBox.`, `${app} runs on the server in a sandbox: it sees only its own folder, not your files and not WitBox's data.`) : T(`${app} רץ בשרת, בתיקייה משלו, בלי גישה להגדרות האישיות שלך.`, `${app} runs on the server, in a folder of its own, without access to your personal settings.`) + (c.sandboxed === false ? T(' בשרת הזה הוא לא רץ בארגז חול (אין bubblewrap פעיל), כך שהוא רץ בהרשאות של השרת. כדי לחייב ארגז חול: התקן bubblewrap והגדר CLI_SANDBOX=require בקובץ data/config.env.', ' On this host it is not sandboxed (no working bubblewrap), so it runs with the server\'s permissions. To require the sandbox: install bubblewrap and set CLI_SANDBOX=require in data/config.env.') : ''), null)) // sandboxed is undefined on a server before 1.17
      : h('div', { class: 'sgroup' },
        h('div', { class: 'srow pvfield' }, h('div', { class: 'grow' }, T('שם', 'Name')), h('input', { class: 'in', dir: 'auto', 'data-k': 'label', value: c.label, onchange: (e) => { const v = e.target.value.trim(); if (v && v !== c.label) send({ label: v }); } })),
        c.kind !== 'apikey' || c.baseUrl ? h('div', { class: 'srow pvfield' }, h('div', { class: 'grow' }, T('כתובת השרת', 'Server address')), h('input', { class: 'in', dir: 'ltr', 'data-k': 'url', value: c.baseUrl || '', spellcheck: false, onchange: (e) => { const v = e.target.value.trim(); if (v && v !== c.baseUrl) send({ baseUrl: v }); } })) : null,
        c.kind !== 'local' ? h('div', { class: 'srow pvfield' }, h('div', { class: 'grow' }, T('מפתח API', 'API key'), h('div', { class: 'tiny' }, c.hasKey ? T('שמור מוצפן בשרת ואינו מוצג.', 'Stored encrypted on the server and never shown.') : T('לא הוגדר מפתח.', 'No key set.'))), h('span', { class: 'row' }, keyIn, h('button', { class: 'btn sm', onclick: saveKey }, c.hasKey ? T('החלף', 'Replace') : T('שמור', 'Save')))) : null,
        c.models.length > 1 ? row(T('המודל הקל של הספק הזה', "This provider's light model"), T('למשימות עזר קטנות של בוטים שרצים על הספק הזה', 'For small helper jobs of bots that run on this provider'), h('select', { class: 'dsel', onchange: (e) => send({ auxModel: e.target.value || null }) }, [['', T('אוטומטי', 'Automatic')], ...c.models.map((m) => [m.id, m.name || m.id])].map(([k, l]) => h('option', { value: k, selected: k === (c.auxModel || '') }, l)))) : null));
    body.scrollTop = keep; if (focus) { const el = body.querySelector(`[data-k="${focus}"]`); if (el) { if (typed != null) el.value = typed; el.focus(); } }
  };
  async function remove() {
    const c = P.connections.find((x) => x.id === id); if (!c) return;
    const pre = `p:${id}:`, on = (m) => (m || '').startsWith(pre);
    // What is known before asking: who uses the connection, and for what. What the server then does to each bot is
    // shown from its answer (it never moves a bot onto a Claude model by itself).
    const users = S.bots.filter((b) => on(b.model) || on(b.fallbackModel));
    const lines = users.map((b) => [h('b', {}, h('bdi', {}, b.name)), ': ' + [on(b.model) ? T(`רץ על ${modelName(b.model)}`, `runs on ${modelName(b.model)}`) + (b.modelMode !== 'manual' ? T(' (כשהוא במצב ידני)', ' (when in manual mode)') : '') : null, on(b.fallbackModel) ? T(`מודל הגיבוי שלו ${modelName(b.fallbackModel)}`, `its fallback model is ${modelName(b.fallbackModel)}`) : null].filter(Boolean).join(' · ')]);
    const also = [(S.settings.autoModels || []).some(on) ? T('רשימת המודלים של המצב האוטומטי', 'the auto-mode model list') : null, (P.fallback || []).some(on) ? T('רשימת הגיבוי הכללית', 'the general fallback list') : null, Object.values(P.aux || {}).some(on) ? T('מודלים למשימות עזר', 'helper models') : null, on(S.settings.builderModel) ? T('המודל שבונה כלים', 'the model that builds tools') : null].filter(Boolean);
    const others = P.connections.some((x) => x.id !== id && x.status !== 'error' && x.models.some((m) => m.enabled && m.tier !== 'chat'));
    const ok = await listDlg({ danger: true, ok: T('מחק', 'Delete'), title: T(`למחוק את החיבור ל-${c.label}?`, `Delete the connection to ${c.label}?`),
      text: users.length ? T('הבוטים האלה משתמשים בו:', 'These bots use it:') : T('אף בוט לא רץ על החיבור הזה.', 'No bot runs on this connection.'), items: lines,
      note: [users.some((b) => on(b.model)) ? (others ? T('בוט שרץ על החיבור הזה יועבר למודל של ספק אחר שחיברת. הוא לא יועבר ל-Claude מעצמו; אם לא יימצא מודל מתאים הוא יישאר בלי מודל ולא יענה עד שייבחר לו אחד. ', 'A bot that runs on this connection is moved to a model of another provider you connected. It is never moved to Claude by itself; if no suitable model is found it is left without a model and will not answer until you choose one. ')
        : T('אין ספק אחר להעביר אליו את הבוטים: בוט שרץ על החיבור הזה יישאר בלי מודל ולא יענה עד שייבחר לו מודל בהגדרות הבוט. הוא לא יועבר ל-Claude מעצמו. ', 'There is no other provider to move the bots to: a bot that runs on this connection is left without a model and will not answer until you choose one in its settings. It is never moved to Claude by itself. ')) : '',
        users.some((b) => on(b.fallbackModel)) ? T('מודל גיבוי מהחיבור הזה יוסר מהבוט. ', 'A fallback model from this connection is removed from the bot. ') : '',
        also.length ? T('המודלים שלו יוסרו גם מ: ', 'Its models are also removed from: ') + also.join(', ') + '. ' : '',
        users.length ? T('אחרי המחיקה יוצג מה קרה לכל בוט.', 'After the deletion you will see what happened to each bot.') : ''].join('').trim() || null });
    if (!ok) return;
    try {
      const had = new Map(S.bots.map((b) => [b.id, { name: b.name, reach: reachesConnectors(b), conns: b.claudeConnectors || [] }]));
      const r = await del('/providers/' + id);
      P.connections = P.connections.filter((x) => x.id !== id); P.fallback = (P.fallback || []).filter((m) => !m.startsWith(pre));
      close(); changed();
      // what the server did to each bot: its own report (bots: [{ id, name, action: moved | none | kept, model, modelName, fallbackCleared }]);
      // an older server sends only usedBy, and then the bots are read again to see where they ended up
      let done = Array.isArray(r.bots) ? r.bots : null;
      if (!done && (r.usedBy || []).length) { let now = []; try { now = (await api('/state')).bots || []; } catch {} done = r.usedBy.map((bid) => { const b = now.find((x) => x.id === bid); return { id: bid, name: b?.name || had.get(bid)?.name || bid, action: b && b.model ? 'moved' : 'none', model: b?.model || null, modelName: null, fallbackCleared: false }; }); }
      if (!done?.length) return toast(T('החיבור נמחק', 'The connection was deleted'));
      const line = (e) => { const was = had.get(e.id) || {}, gets = e.action === 'moved' && e.model && canUseConnectors(e.model) && !was.reach && (was.conns || []).length;
        return [h('b', {}, h('bdi', {}, e.name || was.name || e.id)), ': ' + [e.action === 'moved' ? T(`עבר למודל ${e.modelName || modelName(e.model)}`, `moved to ${e.modelName || modelName(e.model)}`) : e.action === 'none' ? T('נשאר בלי מודל ולא יענה עד שייבחר לו מודל בהגדרות הבוט', 'left without a model; it will not answer until you choose one in its settings') : null,
          e.fallbackCleared ? T('מודל הגיבוי שלו הוסר', 'its fallback model was removed') : null,
          gets ? T(`על המודל הזה יש לו עכשיו גישה לקונקטורים של חשבון Claude (${was.conns.join(', ')})`, `on this model it can now reach the Claude-account connectors (${was.conns.join(', ')})`) : null,
          e.action === 'moved' && was.reach && e.model && !canUseConnectors(e.model) ? T('הקונקטורים של חשבון Claude לא זמינים לו על המודל הזה', 'the Claude-account connectors are not available to it on this model') : null].filter(Boolean).join(' · ')]; };
      await listDlg({ title: T('החיבור נמחק', 'The connection was deleted'), text: T('מה קרה לבוטים שהשתמשו בו:', 'What happened to the bots that used it:'), items: done.map(line), cancel: null, ok: T('הבנתי', 'Got it') });
    } catch (e) { say(errText(e.message), true); }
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
    try { st = await post(`/providers/${id}/login`); if (st.state === 'waiting') timer = setTimeout(poll, 2000); } catch (e) { error = errText(e.message); }
    draw();
  };
  const draw = () => {
    const c = conn(); if (!c) return close();
    const app = subOf(c).app || c.cli, mins = st?.expiresAt ? Math.max(1, Math.round((st.expiresAt - Date.now()) / 60000)) : 0;
    sheet.replaceChildren(h('header', { class: 'head' }, tile(c.label, c.provider), h('div', { class: 'ttl' }, h('b', {}, T('התחברות ל-', 'Sign in to ') + c.label), h('small', {}, T('ישירות מול הספק, דרך ', 'Directly with the vendor, through ') + app)), ibtn('x', T('סגור', 'Close'), () => close())), body);
    if (error || st?.state === 'failed' || st?.state === 'expired') return body.replaceChildren(h('div', { class: 'pvlogin' },
      h('div', { class: 'pverr', dir: 'auto', style: { alignSelf: 'stretch', textAlign: 'start' } }, st?.state === 'expired' ? T('הזמן להתחברות עבר. מתחילים שוב ומקבלים קישור חדש.', 'The sign-in timed out. Start again to get a new link.') : (T('ההתחברות לא הושלמה', 'The sign-in was not completed') + (error || st?.error ? ': ' + errText(error || st.error) : '.'))),
      h('button', { class: 'btn primary', onclick: begin }, T('נסה שוב', 'Try again'))));
    if (!st) return body.replaceChildren(h('div', { class: 'pvlogin', style: { padding: '26px 0' } }, h('div', { class: 'pvwait' }, spinner(), T(`מבקש קישור התחברות מ-${app}…`, `Asking ${app} for a sign-in link…`))));
    if (st.state === 'done') return body.replaceChildren(h('div', { class: 'pvlogin', style: { padding: '10px 0' } }, h('div', { class: 'pvdone' }, icon('check')),
      h('b', { style: { fontSize: '17px' } }, T('מחובר', 'Signed in')), c.account?.email ? h('div', { class: 'small muted', dir: 'ltr' }, c.account.email + (c.account.plan ? ' · ' + c.account.plan : '')) : null,
      h('div', { class: 'small muted' }, T('המודלים של המנוי זמינים עכשיו לבוטים. בחר מודל בהגדרות של כל בוט.', 'The subscription\'s models are now available to your bots. Choose a model in each bot\'s settings.')),
      h('button', { class: 'btn primary', onclick: () => { close(); connSheet(id); } }, T('למודלים של החיבור', 'See the models'))));
    const codeIn = st.needsCode ? h('input', { class: 'in', dir: 'ltr', 'data-k': 'code', autocomplete: 'off', spellcheck: false, value: codeDraft, placeholder: T('הקוד שהדף הציג', 'The code the page showed'), oninput: (e) => { codeDraft = e.target.value; } }) : null;
    const submit = async () => { const v = codeIn.value.trim(); if (!v) return; try { await post(`/providers/${id}/login/code`, { code: v }); sent = true; codeDraft = ''; draw(); } catch (e) { toast(errText(e.message)); } };
    const had = document.activeElement?.dataset?.k === 'code';
    body.replaceChildren(h('div', { class: 'pvlogin' },
      h('ol', {}, h('li', {}, T('פתח את הקישור, במחשב הזה או בטלפון (אפשר לסרוק את הקוד).', 'Open the link, on this computer or on your phone (you can scan the code).')),
        h('li', {}, st.code ? T('התחבר לחשבון והקלד שם את הקוד שמופיע כאן.', 'Sign in to your account and type the code shown here.') : T('התחבר לחשבון ואשר.', 'Sign in to your account and approve.')),
        st.needsCode ? h('li', {}, T('הדף יציג קוד אישור. הדבק אותו כאן למטה.', 'The page will show an authorization code. Paste it below.')) : h('li', {}, T('חזור לכאן. המסך יתעדכן לבד.', 'Come back here. This screen updates by itself.'))),
      h('a', { class: 'pvlink', href: st.url, target: '_blank', rel: 'noopener noreferrer' }, st.url.length > 90 ? st.url.slice(0, 64) + '…' : st.url),
      h('div', { class: 'row', style: { gap: '8px', justifyContent: 'center' } }, h('a', { class: 'btn primary', href: st.url, target: '_blank', rel: 'noopener noreferrer' }, T('פתח את הקישור', 'Open the link')), copyBtn(st.url, T('העתק קישור', 'Copy link'))),
      st.code ? [h('div', { class: 'tiny' }, T('הקוד שלך', 'Your code')), h('div', { class: 'pvcode' }, st.code), copyBtn(st.code, T('העתק קוד', 'Copy code'))] : null,
      qrCanvas(st.url),
      st.needsCode ? h('div', { class: 'row', style: { gap: '8px', alignSelf: 'stretch' } }, codeIn, h('button', { class: 'btn primary', onclick: submit }, T('שלח', 'Send'))) : null,
      h('div', { class: 'pvwait' }, spinner(), sent ? T('בודק את הקוד…', 'Checking the code…') : T('מחכה לסיום ההתחברות בדפדפן…', 'Waiting for you to finish in the browser…'), mins ? h('span', { class: 'tiny' }, (mins === 1 ? T('(הקישור בתוקף עוד כדקה)', '(the link is valid for about one more minute)') : T(`(הקישור בתוקף עוד כ-${mins} דקות)`, `(the link is valid for about ${mins} more minutes)`))) : null)));
    if (had) body.querySelector('[data-k="code"]')?.focus();
  };
  const close = modal(sheet, { onclose: () => { shut = true; stop(); } });
  begin();
}
