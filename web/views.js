// Pages and sheets: new bot, bot settings, routines, brain, inbox, devices, settings.
import { S, T, h, icon, ibtn, api, post, patch, del, toast, modal, confirmDlg, fmtTime, fmtSize, avatar, mdEl, native, SHAPES, shapeOf, promptDlg, popMenu, applyPrefs, setSwitch } from './ui.js';
import { THEMES, themeChoice, setTheme } from './duet.js';
import { go, pageHead, rerender, botById } from './app.js';
import { openComputer } from './panel.js';
import * as Upd from './update.js';
import { netGroup } from './net.js';
import { mypcSettings } from './mypc.js';
import { meshSettings, meshBotSettings } from './mesh.js';
import { bugsView, askCard as bugsAskCard } from './bugs.js';
import { P as PV, providersView, modelBtn, modelName, canUseConnectors, connectorsWarning, connectorsHint, botsWithConnectors, botModelGroups, tierPill, swc, errText, hint, TIER_HINT } from './providers.js';

const field = (label, el, hint) => [h('label', { class: 'f' }, label), el, hint ? h('div', { class: 'tiny', style: { marginTop: '4px' } }, hint) : null];
const seg = (opts, val, onchange, cls = '') => { const w = h('div', { class: 'seg ' + cls }); const draw = (v) => w.replaceChildren(...opts.map(([k, l]) => h('button', { type: 'button', class: v === k ? 'on' : '', 'aria-pressed': String(v === k), onclick: () => { draw(k); onchange(k); } }, l))); draw(val); return w; };
export const sw = (on, onchange, label) => { const b = h('button', { type: 'button', class: 'sw', role: 'switch', 'aria-label': label || null, onclick: () => { setSwitch(b, !b.classList.contains('on')); onchange(b.classList.contains('on')); } }); return setSwitch(b, on); };
const COLORS = ['#f2f2f3', '#d97757', '#ff6a13', '#f5a524', '#22c55e', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899', '#ef4444'];
// Face picker: shape + colour. cur = {shape, color, id, name}; onpick({shape}|{color})
const facePicker = (cur, onpick) => { const w = h('div', {}); const draw = () => w.replaceChildren(
  h('div', { class: 'shapes' }, SHAPES.map(([k], i) => h('button', { type: 'button', class: shapeOf(cur) === i ? 'on' : '', title: k, 'aria-label': T('צורה: ', 'Shape: ') + k, 'aria-pressed': String(shapeOf(cur) === i), onclick: () => { cur.shape = k; onpick({ shape: k }); draw(); } }, avatar({ ...cur, shape: k })))),
  h('div', { class: 'shapes', style: { marginTop: '8px', alignItems: 'center' } }, COLORS.map((c) => h('button', { type: 'button', class: (cur.color || '').toLowerCase() === c ? 'on' : '', title: T('צבע ', 'Colour ') + c, 'aria-label': T('צבע ', 'Colour ') + c, 'aria-pressed': String((cur.color || '').toLowerCase() === c), style: { width: '32px', height: '32px', padding: '4px' }, onclick: () => { cur.color = c; onpick({ color: c }); draw(); } }, h('span', { style: { display: 'block', width: '100%', height: '100%', borderRadius: '50%', background: c } }))),
    h('input', { type: 'color', title: T('צבע אחר', 'Custom colour'), style: { width: '34px', height: '32px', padding: '0', border: '0', background: 'none' }, value: /^#[0-9a-f]{6}$/i.test(cur.color || '') ? cur.color : '#d97757', onchange: (e) => { cur.color = e.target.value; onpick({ color: e.target.value }); draw(); } }))); draw(); return w; };
const levels = () => [['always', T('תמיד', 'Always')], ['ask', T('שאל אותי', 'Ask me')], ['never', T('אף פעם', 'Never')]];
const select = (opts, val, onchange) => h('select', { class: 'in', onchange: (e) => onchange(e.target.value) }, opts.map(([k, l]) => h('option', { value: k, selected: k === val }, l)));
export const triggerText = (t) => t.type === 'interval' ? T(`כל ${t.minutes} דקות`, `every ${t.minutes} min`) : t.type === 'email' ? T(`מייל חדש (בדיקה כל ${t.minutes} דק')`, `new email (every ${t.minutes} min)`) : t.type === 'daily' ? T(`כל יום ב-${t.time}`, `daily at ${t.time}`) + (t.days?.length < 7 ? ' · ' + t.days.map((d) => T('אבגדהוש', 'SMTWTFS')[d]).join(',') : '') : 'Webhook';

// ---------------------------------------------------------------- new bot
export function newBot() {
  const draft = { name: '', title: '', description: '', instructions: '', tasks: '', interests: [], shape: 'squircle', color: ['#d97757', '#22c55e', '#3b82f6', '#8b5cf6', '#ef4444', '#f5a524', '#14b8a6', '#ec4899'][Math.floor(Math.random() * 8)], modelMode: 'auto', effortMode: 'auto', proactive: false };
  const desc = h('textarea', { class: 'in', dir: 'auto', style: { minHeight: '120px' }, placeholder: T('תאר במילים שלך מה הבוט עושה. למשל: "עוזר שמנהל לי את המיילים, מתריע על מיילים חשובים, ומכין לי כל בוקר סיכום של היום"', 'Describe in your own words what this bot does…') });
  const form = h('div');
  const drawForm = () => {
    // what the chosen model means for the connectors of the Claude account (the same rule as everywhere: providers.js)
    const connNote = h('div'), drawConnNote = () => { const t = connectorsHint(draft.model, draft.modelMode !== 'manual'); connNote.replaceChildren(t ? h('div', { class: 'pvnote', role: 'note' }, t) : null); };
    drawConnNote();
    const inp = (k, ph, ta) => h(ta ? 'textarea' : 'input', { class: 'in', dir: 'auto', value: Array.isArray(draft[k]) ? draft[k].join(', ') : draft[k], placeholder: ph || '', oninput: (e) => { draft[k] = k === 'interests' ? e.target.value.split(',').map((x) => x.trim()).filter(Boolean) : e.target.value; } });
    form.replaceChildren(h('div', { class: 'card' },
      field(T('שם', 'Name'), inp('name', T('למשל: דנה', 'e.g. Dana'))),
      field(T('פרצוף', 'Face'), facePicker(draft, () => {})),
      field(T('תפקיד', 'Title'), inp('title', T('למשל: מנהלת המיילים', 'e.g. Inbox manager'))),
      field(T('תיאור קצר', 'Short description'), inp('description')),
      field(T('הוראות — התפקיד ואיך לעבוד', 'Instructions — role and how to work'), inp('instructions', '', true)),
      field(T('משימות קבועות', 'Standing tasks'), inp('tasks', '', true)),
      field(T('תחומי עניין (מופרדים בפסיק)', 'Interests (comma separated)'), inp('interests')),
      field(T('מודל', 'Model'), modelBtn({ value: draft.modelMode === 'manual' ? draft.model : '', first: T('אוטומטי (הזול ביותר שמספיק למשימה)', 'Automatic (the cheapest that fits the task)'), onpick: (v) => { draft.modelMode = v ? 'manual' : 'auto'; if (v) draft.model = v; else delete draft.model; drawConnNote(); } })), connNote,
      h('div', { class: 'row', style: { marginTop: '14px' } }, h('div', { class: 'grow' }, h('b', {}, '⚡ ' + T('בוט פרואקטיבי', 'Proactive bot')), h('div', { class: 'tiny' }, T('יכול לפעול לבד: הוקים על מיילים חדשים, שגרות והתראות', 'Can act on its own: new-mail hooks, routines, alerts'))), sw(draft.proactive, (v) => (draft.proactive = v)))),
      h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, h('button', { class: 'btn primary', onclick: async () => { if (!draft.name.trim()) return toast(T('חסר שם', 'Name is required')); const b = await post('/bots', draft); S.bots.push({ ...b, desktop: { running: false } }); go('#/bot/' + b.id); } }, T('צור בוט', 'Create bot'))));
  };
  const gen = h('button', { class: 'btn primary', onclick: async () => { if (!desc.value.trim()) return drawForm(); gen.disabled = true; gen.textContent = T('בונה פרופיל…', 'Drafting…'); try { Object.assign(draft, await post('/bots/draft', { description: desc.value })); } catch (e) { toast(e.message); draft.instructions = desc.value; } gen.disabled = false; gen.textContent = T('צור פרופיל מהתיאור', 'Draft profile'); drawForm(); form.scrollIntoView({ behavior: 'smooth' }); } }, icon('spark'), T('צור פרופיל מהתיאור', 'Draft profile'));
  return [pageHead(T('בוט חדש', 'New bot')), h('div', { class: 'page' }, h('h2', {}, T('מה הבוט החדש יעשה?', 'What will the new bot do?')), h('p', { class: 'muted' }, T('תאר את התפקיד בשפה חופשית — WitBox יבנה ממנו שם, תפקיד, הוראות ותחומי עניין שתוכל לערוך.', 'Describe the job in plain language — WitBox drafts a name, role, instructions and interests you can edit.')), desc,
    h('div', { class: 'row', style: { margin: '12px 0 20px', justifyContent: 'flex-end' } }, h('button', { class: 'btn', onclick: drawForm }, T('מילוי ידני', 'Fill manually')), gen), form)];
}

// ---------------------------------------------------------------- bot settings sheet
export function botSettings(bot, startTab = 'profile') {
  if (bot.mesh) return meshBotSettings(bot); // a bot that stands for a WitMesh agent: its settings live on the device (mesh.js)
  let tab = startTab;
  const body = h('div', { class: 'body' });
  const save = async (p) => { Object.assign(bot, p.perms ? { perms: { ...bot.perms, ...p.perms } } : p); try { await patch('/bots/' + bot.id, p); } catch (e) { toast(e.message); } };
  const inp = (k, ta, ph) => h(ta ? 'textarea' : 'input', { class: 'in', dir: 'auto', value: Array.isArray(bot[k]) ? bot[k].join(', ') : (bot[k] || ''), placeholder: ph || '', onchange: (e) => save({ [k]: k === 'interests' ? e.target.value.split(',').map((x) => x.trim()).filter(Boolean) : e.target.value }) });
  const tabs = h('div', { class: 'tabs' });
  const TABS = [['profile', T('פרופיל', 'Profile')], ['model', T('מודל וחשיבה', 'Model')], ['perms', T('הרשאות', 'Permissions')], ['auto', T('פרואקטיבי', 'Proactive')], ['learn', T('למידה', 'Learning')], ['files', T('קבצים', 'Files')], ['danger', T('ניהול', 'Manage')]];
  const draw = async () => {
    tabs.replaceChildren(...TABS.map(([k, l]) => h('button', { class: tab === k ? 'on' : '', onclick: () => { tab = k; draw(); } }, l)));
    if (tab === 'profile') body.replaceChildren(
      field(T('שם', 'Name'), inp('name')),
      field(T('פרצוף', 'Face'), facePicker(bot, (v) => save(v))),
      field(T('תפקיד', 'Title'), inp('title')), field(T('תיאור', 'Description'), inp('description')),
      field(T('הוראות — התפקיד, הסגנון ואיך לעבוד', 'Instructions'), inp('instructions', true)),
      field(T('משימות קבועות', 'Standing tasks'), inp('tasks', true)),
      field(T('תחומי עניין (מופרדים בפסיק)', 'Interests (comma separated)'), inp('interests')));
    else if (tab === 'model') {
      const manualBox = h('div'), effBox = h('div'), fbBox = h('div');
      const pool = () => S.settings.autoModels || [];
      const drawM = () => manualBox.replaceChildren(...(bot.modelMode === 'manual' ? field(T('המודל שמריץ את הבוט', 'Model'), modelBtn({ value: bot.model, title: T(`המודל של ${bot.name}`, `Model for ${bot.name}`), onpick: async (v) => { if (!await connectorsWarning(bot, v)) return false; await save({ model: v }); } })) : [h('div', { class: 'card small muted', style: { marginTop: '10px' } }, T('הבוט בוחר לכל משימה את המודל הזול ביותר שמספיק לה, רק מתוך הרשימה המותרת: ', 'For each task the bot picks the cheapest sufficient model, only from the allowed list: '), h('b', {}, pool().map(modelName).join(' · ') || '—'), ' ', h('a', { href: '#/settings/models', onclick: () => close() }, T('(שינוי בהגדרות)', '(change in Settings)')))]));
      const drawF = () => fbBox.replaceChildren(...field(T('מודל גיבוי', 'Fallback model'), modelBtn({ value: bot.fallbackModel || '', title: T(`מודל גיבוי של ${bot.name}`, `Fallback model for ${bot.name}`), first: T('ללא (לפי הרשימה הכללית בהגדרות › ספקים)', 'None (use the general list in Settings → Providers)'), exclude: bot.modelMode === 'manual' ? [bot.model] : [],
        onpick: async (v) => { if (v && !await connectorsWarning(bot, v, 'fallback')) return false; await save({ fallbackModel: v || null }); } }), T('כשהמודל של הבוט לא זמין (עומס, מכסה שנגמרה או תקלה אצל הספק), הבוט ממשיך במודל הזה.', "When the bot's model is unavailable (rate limit, used-up quota or an outage), the bot carries on with this one.")));
      const drawE = () => effBox.replaceChildren(...(bot.effortMode === 'manual' ? [h('div', { style: { marginTop: '10px' } }, seg(S.efforts.map((e) => [e, e]), bot.effort, (v) => save({ effort: v })))] : [h('div', { class: 'tiny', style: { marginTop: '8px' } }, T('הבוט מחליט לבד כמה לחשוב לפי קושי המשימה', 'The bot decides how hard to think per task'))]));
      // A bot with Claude-account connectors is asked before it can land on a model that cannot use them.
      const setMode = async (v) => { if (!await (v === 'auto' ? connectorsWarning(bot, pool(), 'auto') : connectorsWarning(bot, bot.model))) return draw(); await save({ modelMode: v }); drawM(); drawF(); };
      body.replaceChildren(bot.modelMode === 'manual' && !bot.model ? h('div', { class: 'pvnote', role: 'note' }, T(`ל${bot.name} אין כרגע מודל${bot.noModel?.connection ? `: החיבור "${bot.noModel.connection}" שסיפק אותו נמחק` : ''}. הבוט לא יענה עד שייבחר לו מודל כאן.`, `${bot.name} has no model right now${bot.noModel?.connection ? `: the connection "${bot.noModel.connection}" that provided it was deleted` : ''}. It will not answer until you choose one here.`)) : null,
        h('label', { class: 'f' }, T('בחירת מודל', 'Model selection')), seg([['auto', T('אוטומטי', 'Auto')], ['manual', T('ידני', 'Manual')]], bot.modelMode, setMode, 'acc'), manualBox, fbBox,
        h('label', { class: 'f', style: { marginTop: '22px' } }, T('רמת חשיבה', 'Thinking effort')), seg([['auto', T('אוטומטי', 'Auto')], ['manual', T('ידני', 'Manual')]], bot.effortMode, (v) => { save({ effortMode: v }); drawE(); }, 'acc'), effBox);
      drawM(); drawF(); drawE();
    }
    else if (tab === 'perms') {
      // Nothing here is saved until "Save changes": everything edits a draft.
      const snap = () => JSON.stringify({ c: bot.connPerms || {}, cd: bot.connDefault || { level: 'write', ask: true }, dp: bot.devicePerms || {}, p: { devices: bot.perms?.devices || 'ask', vault: bot.perms?.vault || 'ask' }, sudo: !!bot.pcSudo, rules: bot.rules || '', at: bot.allowTools || [] });
      const d = JSON.parse(snap());
      let conns = null;
      const norm = (x) => String(x).toLowerCase().replace(/[^a-z0-9]+/gi, '_');
      const cp = (key) => d.c[key] || (Array.isArray(bot.connectors) && !bot.connectors.some((c) => norm(key).includes(norm(c)) || norm(c).includes(norm(key))) ? { level: 'none', ask: true } : d.cd);
      const bar = h('div', { class: 'savebar' });
      const paintBar = () => { const dirty = JSON.stringify(d) !== snap(); bar.classList.toggle('on', dirty); bar.replaceChildren(...(dirty ? [h('span', { class: 'grow small' }, T('יש שינויים שלא נשמרו', 'Unsaved changes')), h('button', { class: 'btn sm', onclick: () => draw() }, T('בטל', 'Cancel')), h('button', { class: 'btn sm primary', onclick: doSave }, T('שמור שינויים', 'Save changes'))] : [])); };
      const connBox = h('div'), devBox = h('div'), tagBox = h('div'), ownBox = h('div'), gBox = h('div');
      // Connectors the bots built themselves: the same levels as the connectors of the Claude account, under own_<service>.
      let own = null;
      const HEALTH = { ok: ['ok', T('תקין', 'Working')], signin: ['warn', T('נדרשת כניסה לחשבון', 'Sign-in needed')], changed: ['bad', T('האתר השתנה', 'The site changed')], error: ['bad', T('שגיאה', 'Error')] };
      const ocp = (key) => d.c[key] || d.cd;
      const drawOwn = () => ownBox.replaceChildren(...(own?.length ? [h('div', { class: 'card' }, h('b', {}, T('קונקטורים שהבוטים בנו', 'Connectors the bots built')), h('div', { class: 'tiny', style: { marginBottom: '6px' } }, T('תוכנות קטנות שרצות במחשב של הבוט, עם הכניסה לחשבון של הבוט הזה בלבד. כל בוט נכנס לחשבון בעצמו.', "Small programs that run on the bot's computer with this bot's own sign-in. Each bot signs in for itself.")),
        ...own.map((c) => { const key = 'own_' + c.service, v = ocp(key), hl = HEALTH[c.health?.[bot.id]?.s]; return h('div', { class: 'prow' }, h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('b', { dir: 'auto' }, c.title), hl ? h('span', { class: 'pill ' + hl[0], style: { marginInlineStart: '8px' } }, hl[1]) : null), seg(CL(), v.level, (lv) => { d.c[key] = { level: lv, ask: ocp(key).ask }; drawOwn(); paintBar(); })),
          v.level === 'write' && c.commands.some((x) => x.mode === 'write') ? h('div', { class: 'row wrap', style: { marginTop: '8px' } }, h('div', { class: 'grow tiny' }, T('לפני כתיבה ומחיקה', 'Before writing or deleting')), seg([['ask', T('שאל אותי', 'Ask me')], ['always', T('אפשר תמיד', 'Always allow')]], v.ask ? 'ask' : 'always', (x) => { d.c[key] = { level: 'write', ask: x === 'ask' }; paintBar(); })) : null); }))] : []));
      api('/connectors/own').then((r) => { own = r.connectors; drawOwn(); }).catch(() => {});
      // The Google account this bot's own Chrome is signed in to. The owner signs in on the bot's computer; nothing passes through here.
      const drawG = (g) => {
        const act = async (action) => { try { const r = await post(`/bots/${bot.id}/google`, { action }); if (action === 'signin') { openComputer(bot.id, { takeover: true }); drawG({ ...g, busy: true }); } else drawG(r); } catch (e) { toast(e.message); } };
        const st = !g ? h('span', { class: 'muted small' }, '…') : g.busy ? h('span', { class: 'pill warn' }, T('כניסה פתוחה במחשב של הבוט', "Sign-in open on the bot's computer")) : g.signedIn ? h('span', { class: 'pill ok', dir: 'auto' }, g.emails?.[0] || T('מחובר', 'Signed in')) : g.signedIn === false ? h('span', { class: 'pill' }, T('לא מחובר', 'Not signed in')) : h('span', { class: 'pill' }, T('לא ידוע', 'Unknown'));
        gBox.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('b', {}, T('חשבון Google', 'Google account')), ' ', st, h('div', { class: 'tiny' }, T('החשבון שהדפדפן של הבוט מחובר אליו. נכנסים אליו במחשב של הבוט, והבוט לא רואה את הסיסמה.', "The account this bot's browser is signed in to. You sign in on the bot's computer; the bot never sees the password."))),
          g && !g.busy ? h('div', { class: 'row' }, g.signedIn ? h('button', { class: 'btn sm', onclick: () => act('signout') }, T('התנתק', 'Sign out')) : null, h('button', { class: 'btn sm' + (g.signedIn ? '' : ' primary'), onclick: () => act('signin') }, g.signedIn ? T('החלף חשבון', 'Change account') : T('התחבר', 'Sign in'))) : g?.busy ? h('button', { class: 'btn sm', onclick: () => api(`/bots/${bot.id}/google`).then(drawG) }, icon('refresh'), T('רענן', 'Refresh')) : null),
          g && g.live === false && !g.busy ? h('div', { class: 'tiny', style: { marginTop: '6px' } }, g.reason === 'not-provisioned' ? T('המחשב של הבוט הותקן לפני שהאפשרות הזו נוספה. עדכן אותו בהגדרות › מחשב.', "This bot's computer was set up before this existed. Update it in Settings → Computer.") : T('המצב מוצג מהבדיקה האחרונה. הוא מתעדכן כשהדפדפן של הבוט פתוח.', "Shown from the last check. It updates while the bot's browser is open.")) : null,
          h('div', { class: 'tiny', style: { marginTop: '6px' } }, T('כמה בוטים יכולים להשתמש באותו חשבון, כל אחד מהדפדפן שלו. שינוי הסיסמה מנתק את כולם. חשבון נפרד לבוט מגביל את מה שטעות שלו יכולה להגיע אליו.', 'Several bots can use the same account, each from its own browser. Changing the password signs all of them out. A separate account for the bot limits what a mistake of its can reach.'))));
      };
      drawG(null); api(`/bots/${bot.id}/google`).then(drawG).catch(() => drawG({ signedIn: null }));
      const CL = () => [['none', T('ללא גישה', 'No access')], ['read', T('קריאה בלבד', 'Read only')], ['write', T('קריאה, כתיבה ומחיקה', 'Read, write and delete')]];
      // The connectors of the Claude account reach a bot only while it runs on a Claude-subscription model.
      const connNote = () => S.claude?.loggedIn && S.claude.connectors === false ? h('div', { class: 'pvnote' }, T('הקונקטורים של חשבון Claude זמינים רק בהתחברות רגילה לחשבון claude.ai. פרטים בהגדרות › ספקים.', 'The connectors of the Claude account are available only with a regular claude.ai sign-in. See Settings → Providers.'))
        : bot.modelMode === 'manual' && !canUseConnectors(bot.model) ? h('div', { class: 'pvnote' }, T(`${bot.name} על המודל ${modelName(bot.model)}, והקונקטורים של Claude לא זמינים בו. כדי להשתמש בהם בחר מודל של Claude בלשונית "מודל וחשיבה".`, `${bot.name} is on ${modelName(bot.model)}, where the Claude connectors are not available. To use them, pick a Claude model in the "Model" tab.`))
        : bot.modelMode !== 'manual' && (S.settings.autoModels || []).some((id) => !canUseConnectors(id)) ? h('div', { class: 'pvnote' }, T('במצב אוטומטי הבוט עשוי לבחור מודל שאינו של Claude. במשימה כזו הקונקטורים של Claude לא זמינים לו.', 'In auto mode the bot may pick a model that is not a Claude model. In such a task the Claude connectors are not available to it.'))
        : bot.fallbackModel && !canUseConnectors(bot.fallbackModel) ? h('div', { class: 'pvnote' }, T(`כשהבוט עובר למודל הגיבוי ${modelName(bot.fallbackModel)}, הקונקטורים של Claude לא זמינים לו.`, `When the bot moves to its fallback model ${modelName(bot.fallbackModel)}, the Claude connectors are not available to it.`)) : null;
      const drawConns = () => connBox.replaceChildren(h('div', { class: 'card' }, h('b', {}, T('קונקטורים', 'Connectors')), h('div', { class: 'tiny', style: { marginBottom: '6px' } }, T('מה הבוט רשאי לעשות בכל שירות שמחובר לחשבון ה-Claude שלך', 'What this bot may do in each service connected to your Claude account')), connNote(),
        ...(conns === null ? [h('div', { class: 'small muted' }, T('בודק קונקטורים…', 'Checking connectors…'))] : !conns.length ? [h('div', { class: 'small muted' }, T('אין קונקטורים מחוברים. חבר אותם באפליקציית Claude (Settings › Connectors).', 'No connectors yet. Connect them in the Claude app (Settings › Connectors).'))]
          : conns.map((c) => { const v = cp(c.key); return h('div', { class: 'prow' }, h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('b', {}, c.name), c.status !== 'connected' ? h('span', { class: 'pill warn', style: { marginInlineStart: '8px' } }, T('לא מחובר', 'not connected')) : null), seg(CL(), v.level, (lv) => { d.c[c.key] = { level: lv, ask: cp(c.key).ask }; drawConns(); paintBar(); })),
            v.level === 'write' ? h('div', { class: 'row wrap', style: { marginTop: '8px' } }, h('div', { class: 'grow tiny' }, T('לפני כתיבה ומחיקה', 'Before writing or deleting')), seg([['ask', T('שאל אותי', 'Ask me')], ['always', T('אפשר תמיד', 'Always allow')]], v.ask ? 'ask' : 'always', (x) => { d.c[c.key] = { level: 'write', ask: x === 'ask' }; paintBar(); })) : null); }))));
      const drawDevs = () => devBox.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('b', {}, T('שליטה במכשירים שלי', 'Control my devices')), h('div', { class: 'tiny' }, T('המחשבים והטלפונים שמריצים את האפליקציה. כל מכשיר מאשר גם בנפרד מתוכו', 'PCs and phones running the app. Each device also approves locally'))), seg(levels(), d.p.devices, (v) => { d.p.devices = v; drawDevs(); paintBar(); })),
        ...(S.devices || []).map((dev) => h('div', { class: 'prow' }, h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('b', { dir: 'auto' }, dev.name || dev.id), h('div', { class: 'tiny' }, (dev.platform || '') + (dev.online ? ' · ' + T('מחובר', 'online') : ''))), seg(levels(), d.dp[dev.id] || d.p.devices, (v) => { d.dp[dev.id] = v; paintBar(); }))))));
      const drawTags = () => tagBox.replaceChildren(...(d.at.length ? [h('div', { class: 'card' }, h('b', {}, T('פעולות שאושרו "תמיד"', 'Always-allowed actions')), h('div', { class: 'row wrap', style: { marginTop: '8px' } }, d.at.map((t) => h('span', { class: 'tag' }, t.startsWith('egress:') ? T('שליחת מידע אל ', 'Sending to ') + t.slice(7) : t.split('__').slice(-2).join(' · ').replace(/^claude_ai_/, '').replace(/_/g, ' '), h('button', { onclick: () => { d.at = d.at.filter((x) => x !== t); drawTags(); paintBar(); } }, '✕')))))] : []));
      const line = (c) => {
        const LV = { always: T('תמיד', 'Always'), ask: T('שאל אותי', 'Ask me'), never: T('אף פעם', 'Never') };
        if (c.kind === 'connector') return (conns?.find((x) => x.key === c.key)?.name || c.key) + ': ' + (c.level === 'write' ? T('קריאה, כתיבה ומחיקה', 'Read, write and delete') + ' — ' + (c.ask === false ? T('אפשר תמיד', 'always allow') : T('לשאול לפני כתיבה ומחיקה', 'ask before writing')) : CL().find((x) => x[0] === c.level)[1]);
        if (c.kind === 'devices') return T('שליטה במכשירים שלי: ', 'Control my devices: ') + LV[c.level];
        if (c.kind === 'device') return T('המכשיר ', 'Device ') + ((S.devices || []).find((x) => x.id === c.id)?.name || c.id) + ': ' + LV[c.level];
        if (c.kind === 'vault') return T('שימוש בכספת: ', 'Use the vault: ') + LV[c.level];
        return T('הרשאות מנהל (sudo): ', 'Admin rights (sudo): ') + (c.value ? T('פעיל', 'on') : T('כבוי', 'off'));
      };
      const differs = (c) => c.kind === 'connector' ? (cp(c.key).level !== c.level || (c.level === 'write' && typeof c.ask === 'boolean' && cp(c.key).ask !== c.ask)) : c.kind === 'devices' ? d.p.devices !== c.level : c.kind === 'device' ? (d.dp[c.id] || d.p.devices) !== c.level : c.kind === 'vault' ? d.p.vault !== c.level : d.sudo !== c.value;
      const applyChange = (c) => { if (c.kind === 'connector') d.c[c.key] = { level: c.level, ask: c.level === 'write' ? (typeof c.ask === 'boolean' ? c.ask : cp(c.key).ask) : true }; else if (c.kind === 'devices') d.p.devices = c.level; else if (c.kind === 'device') d.dp[c.id] = c.level; else if (c.kind === 'vault') d.p.vault = c.level; else d.sudo = c.value; };
      const commit = async () => {
        if (Array.isArray(bot.connectors) && conns) for (const c of conns) d.c[c.key] ||= cp(c.key); // legacy list → explicit per-connector levels
        const p = { connPerms: d.c, connDefault: d.cd, devicePerms: d.dp, perms: d.p, pcSudo: d.sudo, rules: d.rules, allowTools: d.at, ...(Array.isArray(bot.connectors) && conns ? { connectors: null } : {}) };
        try { Object.assign(bot, await patch('/bots/' + bot.id, p)); toast(T('נשמר', 'Saved')); } catch (e) { toast(e.message); return; }
        draw();
      };
      async function doSave() {
        if (d.rules.trim() && d.rules.trim() !== (bot.rules || '').trim()) {
          bar.replaceChildren(h('span', { class: 'grow small' }, T('בודק אילו הגדרות הכללים משנים…', 'Checking which settings the rules change…')));
          let plan = { changes: [], instructions: [] };
          try { plan = await post('/bots/' + bot.id + '/rules-plan', { rules: d.rules }); } catch (e) { toast(e.message); }
          const ch = (plan.changes || []).filter(differs);
          if (ch.length) {
            const go = await new Promise((res) => { const closeDlg = modal(h('div', { class: 'sheet', style: { width: 'min(480px,100%)' } }, h('div', { class: 'body' },
              h('p', { style: { margin: '4px 0 10px', fontSize: '16px', fontWeight: 600 } }, T('הכללים שכתבת ישנו את ההגדרות האלה', 'Your rules will change these settings')),
              h('ul', { class: 'askitems' }, ...ch.map((c) => h('li', { dir: 'auto' }, line(c)))),
              plan.instructions?.length ? h('div', {}, h('div', { class: 'tiny', style: { margin: '10px 0 4px' } }, T('אין להם הגדרה מתאימה, ולכן יישארו כהנחיה לבוט בלבד:', 'No matching setting, so these stay as instructions to the bot only:')), h('ul', { class: 'askitems' }, ...plan.instructions.map((t) => h('li', { dir: 'auto' }, t)))) : null,
              h('div', { class: 'tiny', style: { marginTop: '10px' } }, T('הטקסט של הכללים נשאר בשדה כמו שכתבת.', 'The rules text stays in the field as you wrote it.'))),
              h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => { res('back'); closeDlg(); } }, T('חזור', 'Back')), h('button', { class: 'btn', onclick: () => { res('keep'); closeDlg(); } }, T('שמור בלי לשנות הגדרות', 'Save without changing settings')), h('button', { class: 'btn primary', onclick: () => { res('apply'); closeDlg(); } }, T('עדכן ושמור', 'Update and save')))), { onclose: () => res('back') }); });
            if (go === 'back') return paintBar();
            if (go === 'apply') ch.forEach(applyChange);
          }
        }
        await commit();
      }
      const rulesIn = h('textarea', { class: 'in', dir: 'auto', value: d.rules, placeholder: T('למשל: "לעולם אל תשלח מייל בלי לשאול אותי. אל תוציא כסף."', 'e.g. "Never send email without asking me."'), oninput: (e) => { d.rules = e.target.value; paintBar(); } });
      body.replaceChildren(
        h('div', { class: 'card small muted' }, T('לבוט יש מחשב משלו, והוא תמיד רשאי להשתמש בו ולהריץ בו פקודות. הוא לא מריץ שום דבר על השרת.', 'The bot has its own computer and may always use it and run commands there. It never runs anything on the server.')),
        h('div', { class: 'card' }, h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, T('הרשאות מנהל במחשב שלו (sudo)', 'Admin rights on its computer (sudo)')), h('div', { class: 'tiny' }, T('מאפשר לבוט להתקין תוכנות מערכת. כבוי: הבוט מוגבל למשתמש שלו', 'Lets the bot install system software. Off: limited to its own user'))), sw(d.sudo, (v) => { d.sudo = v; paintBar(); }))),
        gBox,
        connBox, ownBox,
        h('div', { class: 'card' }, h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('b', {}, T('שימוש בכספת', 'Use the vault')), h('div', { class: 'tiny' }, T('הקלדת שם משתמש וסיסמה שמורים לשדה בשולחן העבודה שלו. הבוט לא רואה את הסיסמה', 'Type a saved username/password into a field on its desktop. The bot never sees the password'))), seg(levels(), d.p.vault, (v) => { d.p.vault = v; paintBar(); }))),
        devBox, tagBox,
        ...field(T('כללים בשפה חופשית (הבוט מחויב להם)', 'Rules in plain language'), rulesIn, T('אחרי שמירה יוצג אילו הגדרות בדף הזה הכללים משנים, לאישורך.', 'After saving you will see which settings on this page the rules change, for your approval.')),
        bar);
      drawConns(); drawDevs(); drawTags(); paintBar();
      api('/connectors').then((r) => { conns = r.connectors || []; if (tab === 'perms') drawConns(); }).catch(() => { conns = []; drawConns(); });
    }
    else if (tab === 'auto') {
      const rs = S.routines.filter((r) => r.botId === bot.id);
      body.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, '⚡ ' + T('בוט פרואקטיבי', 'Proactive bot')), h('div', { class: 'tiny' }, T('מאפשר הוקים (מייל חדש, Webhook) והתראות יזומות. רק בוטים שסימנת יפעלו לבד.', 'Enables hooks (new mail, webhooks) and unprompted alerts.'))), sw(bot.proactive, async (v) => { await save({ proactive: v }); draw(); }))),
        h('h3', {}, T('שגרות והוקים', 'Routines & hooks')), ...rs.map((r) => routineCard(r, draw)), !rs.length ? h('p', { class: 'muted small' }, T('אין שגרות עדיין.', 'No routines yet.')) : null,
        h('div', { class: 'row wrap' }, h('button', { class: 'btn', onclick: () => routineEditor({ botId: bot.id }, draw) }, icon('plus'), T('שגרה חדשה', 'New routine')),
          bot.proactive && !rs.some((r) => r.trigger.type === 'email') ? h('button', { class: 'btn acc', onclick: async () => { const r = await post('/routines', { botId: bot.id, name: T('שומר המייל', 'Mail watcher'), prompt: '', trigger: { type: 'email', minutes: 5 } }); S.routines.push(r); draw(); } }, '✉ ' + T('הפעל הוק "מייל חדש"', 'Enable "new email" hook')) : null));
    }
    else if (tab === 'learn') {
      const mem = await api(`/bots/${bot.id}/memory`).catch(() => ({ text: '' }));
      const ta = h('textarea', { class: 'in', dir: 'auto', style: { minHeight: '150px' }, value: mem.text, onchange: () => api(`/bots/${bot.id}/memory`, { method: 'PUT', body: { text: ta.value } }).then(() => toast(T('נשמר', 'Saved'))) });
      body.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, '🧠 ' + T('למידה עצמית', 'Self-learning')), h('div', { class: 'tiny' }, T('הבוט לומד מהתגובות שלך: מה ענית על דיווח, מה אישרת ומה דחית. מודל חזק מסכם את זה למוח המשותף, כותב את הזיכרון מחדש בצורה מסודרת פעם ביום, והופך עבודה שחוזרת על עצמה לסקילים ולקוד.', 'The bot learns from your reactions: what you answered to a report, what you approved or declined. A strong model files it in the shared brain, rewrites the memory in order once a day, and turns repeated work into skills and code.'))), sw(bot.learning !== false, (v) => save({ learning: v }))),
        h('div', { class: 'row', style: { marginTop: '10px' } }, h('button', { class: 'btn sm', onclick: async () => { await post('/learn', { botId: bot.id }); toast(T('לומד עכשיו מהשיחה האחרונה…', 'Learning now…')); } }, icon('refresh'), T('למד עכשיו', 'Learn now')), h('button', { class: 'btn sm', title: T('מודל חזק כותב את הזיכרון מחדש בצורה מסודרת ומוחק רעש. הנוסח הקודם נשמר בגיבוי.', 'A strong model rewrites the memory in order and removes noise. The previous text is kept as a backup.'), onclick: async () => { await post('/learn/tidy', { botId: bot.id }); toast(T('מסדר את הזיכרון… זה לוקח דקה או שתיים', 'Tidying the memory… a minute or two')); } }, icon('spark'), T('סדר את הזיכרון', 'Tidy memory')), h('button', { class: 'btn sm', onclick: () => { close(); go('#/brain'); } }, icon('brain'), T('פתח את המוח', 'Open brain')))),
        h('h3', {}, T('מה נלמד לאחרונה', 'Recently learned')), ...(bot.learnLog?.length ? bot.learnLog.slice(0, 12).map((l) => h('div', { class: 'card small' }, h('div', { class: 'tiny' }, fmtTime(l.ts)), h('div', { dir: 'auto' }, l.text))) : [h('p', { class: 'muted small' }, T('עדיין כלום — זה יתמלא ככל שתעבוד עם הבוט.', 'Nothing yet — fills up as you work with the bot.'))]),
        ...field(T('הזיכרון האישי של הבוט', "Bot's own memory"), ta));
    }
    else if (tab === 'files') {
      const r = await api(`/bots/${bot.id}/files`).catch(() => ({ files: [] }));
      body.replaceChildren(h('p', { class: 'muted small' }, T('קבצים בסביבת העבודה של הבוט', "Files in the bot's workspace")), ...(r.files.length ? r.files.map((f) => h('a', { class: 'attach', style: { marginBottom: '6px', maxWidth: '100%' }, href: `/api/bots/${bot.id}/file?path=${encodeURIComponent(f.path)}`, download: f.path.split('/').pop() }, h('span', { class: 'fi' }, icon('file')), h('span', {}, h('b', { dir: 'ltr' }, f.path), h('small', {}, fmtSize(f.size) + ' · ' + fmtTime(f.mtime))))) : [h('p', { class: 'muted' }, '—')]));
    }
    else if (tab === 'danger') body.replaceChildren(
      h('div', { class: 'card' }, h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, T('המחשב של הבוט', "Bot's computer")), h('div', { class: 'tiny' }, S.vm?.backend === 'containers' ? T('מחשב משלו, נפרד משאר הבוטים', 'Its own computer, separate from the other bots') : bot.pcUser ? T('משתמש: ', 'User: ') + bot.pcUser : T('המשתמש ייווצר בשימוש הראשון', 'The user is created on first use'))), h('button', { class: 'btn sm', onclick: () => { close(); openComputer(bot.id); } }, icon('monitor'), T('פתח', 'Open')), bot.desktop?.running ? h('button', { class: 'btn sm', onclick: async () => { await post(`/bots/${bot.id}/desktop`, { action: 'stop' }); toast(T('נותק', 'Disconnected')); } }, T('נתק', 'Disconnect')) : null)),
      h('div', { class: 'card' }, h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, T('הסתר בוט', 'Hide bot')), h('div', { class: 'tiny' }, T('השגרות ממשיכות לרוץ', 'Routines keep running'))), sw(bot.hidden, (v) => save({ hidden: v })))),
      h('div', { class: 'card' }, h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, T('שיחה חדשה', 'New conversation')), h('div', { class: 'tiny' }, T('מוחק את היסטוריית הצ׳אט. המוח והסקילים נשארים.', 'Clears chat history. Brain and skills stay.'))), h('button', { class: 'btn sm', onclick: async () => { if (await confirmDlg(T('למחוק את היסטוריית השיחה?', 'Clear the conversation?'), T('מחק', 'Clear'), true)) { await del(`/bots/${bot.id}/messages`); close(); } } }, T('נקה', 'Clear')))),
      h('div', { class: 'card' }, h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', { style: { color: 'var(--bad)' } }, T('מחק בוט', 'Delete bot')), h('div', { class: 'tiny' }, T('מוחק פרופיל, שיחה, שגרות והמשתמש שלו במחשב המשותף. המוח המשותף נשאר.', 'Deletes profile, chat, routines and its computer user. The shared brain stays.'))), h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmDlg(T(`למחוק את ${bot.name} לצמיתות?`, `Delete ${bot.name} permanently?`), T('מחק', 'Delete'), true)) { await del('/bots/' + bot.id); close(); go('#/'); } } }, icon('trash'), T('מחק', 'Delete')))));
  };
  const sheet = h('div', { class: 'sheet' }, h('header', { class: 'head' }, avatar(bot, 'sm'), h('div', { class: 'ttl' }, h('b', {}, bot.name), h('small', {}, T('הגדרות הבוט', 'Bot settings'))), ibtn('x', T('סגור', 'Close'), () => close())), tabs, body);
  const close = modal(sheet);
  draw();
}

// ---------------------------------------------------------------- routines
// why a routine's run failed, in words (the server keeps one word per failed run)
const WHY_TEXT = { quota: ['המכסה נגמרה', 'quota used up'], credit: ['נגמר האשראי בחשבון', 'out of credit'], signin: ['החיבור למודל נדחה', 'model sign-in rejected'], busy: ['הספק עמוס', 'provider overloaded'], provider: ['תקלה אצל הספק', 'provider error'], no_answer: ['הספק לא ענה', 'no answer from the provider'], model: ['המודל לא קיים', 'model not found'], too_long: ['השיחה ארוכה מדי למודל', 'too long for the model'], empty: ['המודל לא החזיר דבר', 'empty answer'], stopped: ['נעצרה', 'stopped'], restart: ['השרת הופעל מחדש באמצע', 'server restarted mid-run'], steps: ['מגבלת הצעדים', 'step limit'], connector_signin: ['נדרשת כניסה לחשבון', 'sign-in needed'], internal: ['שגיאה פנימית', 'internal error'], error: ['שגיאה', 'error'] };
const whyText = (w) => { const t = WHY_TEXT[w] || WHY_TEXT.error; return T(t[0], t[1]); };
function routineCard(r, redraw) {
  const bot = botById(r.botId);
  const st = r.lastStatus === 'running' ? h('span', { class: 'pill acc' }, T('רץ', 'running')) : r.lastStatus === 'ok' ? h('span', { class: 'pill ok' }, 'OK') : r.lastStatus === 'paused' ? h('span', { class: 'pill warn' }, T('מושהית', 'on hold')) : r.lastStatus ? h('span', { class: 'pill bad', title: r.lastStatus }, r.lastWhy ? (r.lastWhy === 'stopped' ? '' : T('נכשלה · ', 'failed · ')) + whyText(r.lastWhy) : r.lastStatus) : null;
  return h('div', { class: 'card' }, h('div', { class: 'row' }, bot ? avatar(bot, 'sm') : null, h('div', { class: 'grow' }, h('b', { dir: 'auto' }, r.name), h('div', { class: 'tiny' }, (bot?.name || '') + ' · ' + triggerText(r.trigger) + (r.lastRun ? ' · ' + T('ריצה אחרונה ', 'last run ') + fmtTime(r.lastRun) : ''))), st, sw(r.enabled, async (v) => { r.enabled = v; await patch('/routines/' + r.id, { enabled: v }); })),
    r.trigger.type === 'webhook' ? h('div', { class: 'tooldetail', style: { marginTop: '8px' } }, `POST ${location.origin}/api/hooks/${r.trigger.key}`) : null,
    (r.trigger.type === 'email' || r.trigger.type === 'webhook') && bot && !bot.proactive ? h('div', { class: 'tiny', style: { color: 'var(--warn)', marginTop: '6px' } }, T('הבוט לא מוגדר כפרואקטיבי — ההוק לא ירוץ', 'Bot is not proactive — this hook will not run')) : null,
    r.lastResult ? h('div', { class: 'tiny', dir: 'auto', style: { marginTop: '6px' } }, r.lastResult) : null,
    h('div', { class: 'row', style: { marginTop: '8px' } }, h('button', { class: 'btn sm', onclick: async () => { await post(`/routines/${r.id}/run`); toast(T('השגרה הופעלה', 'Routine started')); } }, icon('play'), T('הרץ עכשיו', 'Run now')), h('button', { class: 'btn sm', onclick: () => routineEditor(r, redraw) }, icon('edit'), T('ערוך', 'Edit')), h('button', { class: 'btn sm danger', title: T('מחיקת השגרה', 'Delete routine'), 'aria-label': T('מחיקת השגרה', 'Delete routine'), onclick: async () => { if (await confirmDlg(T('למחוק את השגרה?', 'Delete routine?'), T('מחק', 'Delete'), true)) { await del('/routines/' + r.id); S.routines = S.routines.filter((x) => x.id !== r.id); redraw(); } } }, icon('trash'))));
}
function routineEditor(r, redraw) {
  const isNew = !r.id; const d = { botId: r.botId || S.bots[0]?.id, name: r.name || '', prompt: r.prompt || '', trigger: { type: 'daily', time: '08:00', minutes: 60, days: [0, 1, 2, 3, 4, 5, 6], ...(r.trigger || {}) } };
  const extra = h('div');
  const drawT = () => extra.replaceChildren(...(d.trigger.type === 'daily' ? [...field(T('שעה', 'Time'), h('input', { class: 'in', type: 'time', value: d.trigger.time, onchange: (e) => (d.trigger.time = e.target.value) })), h('div', { class: 'row wrap', style: { marginTop: '8px' } }, [0, 1, 2, 3, 4, 5, 6].map((i) => { const b = h('button', { class: 'btn sm' + (d.trigger.days.includes(i) ? ' primary' : ''), onclick: () => { d.trigger.days = d.trigger.days.includes(i) ? d.trigger.days.filter((x) => x !== i) : [...d.trigger.days, i]; b.classList.toggle('primary'); } }, T(['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'][i], ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'][i])); return b; }))]
    : d.trigger.type === 'webhook' ? [h('p', { class: 'tiny' }, T('תיווצר כתובת POST ייחודית. הגוף שנשלח מועבר לבוט.', 'A unique POST URL is created; the body is passed to the bot.'))]
      : field(d.trigger.type === 'email' ? T('בדיקת מייל כל כמה דקות', 'Check mail every N minutes') : T('כל כמה דקות', 'Every N minutes'), h('input', { class: 'in', type: 'number', min: 1, value: d.trigger.minutes || 5, onchange: (e) => (d.trigger.minutes = Number(e.target.value)) }))));
  const close = modal(h('div', { class: 'sheet' }, h('header', { class: 'head' }, h('div', { class: 'ttl' }, h('b', {}, isNew ? T('שגרה חדשה', 'New routine') : T('עריכת שגרה', 'Edit routine'))), ibtn('x', '', () => close())),
    h('div', { class: 'body' }, ...(isNew && !r.botId ? field(T('בוט', 'Bot'), select(S.bots.map((b) => [b.id, b.name]), d.botId, (v) => (d.botId = v))) : []),
      ...field(T('שם', 'Name'), h('input', { class: 'in', dir: 'auto', value: d.name, oninput: (e) => (d.name = e.target.value) })),
      h('label', { class: 'f' }, T('מתי', 'When')), isNew ? seg([['daily', T('יומי', 'Daily')], ['interval', T('כל X דקות', 'Interval')], ['email', T('מייל חדש', 'New email')], ['webhook', 'Webhook']], d.trigger.type, (v) => { d.trigger.type = v; if (v === 'email') d.trigger.minutes = 5; drawT(); }) : h('div', { class: 'pill' }, triggerText(d.trigger)), extra,
      ...field(d.trigger.type === 'email' ? T('הוראות נוספות (לא חובה) — מה חשוב לך, מה זבל', 'Extra instructions (optional) — what matters, what is junk') : T('מה לעשות בכל ריצה', 'What to do on each run'), h('textarea', { class: 'in', dir: 'auto', value: d.prompt, oninput: (e) => (d.prompt = e.target.value) }))),
    h('div', { class: 'foot' }, h('button', { class: 'btn primary', onclick: async () => { try { if (isNew) S.routines.push(await post('/routines', d)); else Object.assign(r, await patch('/routines/' + r.id, d)); close(); redraw(); } catch (e) { toast(e.message); } } }, T('שמור', 'Save')))));
  drawT();
}
export function routinesPage() {
  const list = h('div');
  const draw = () => list.replaceChildren(...(S.routines.length ? S.routines.map((r) => routineCard(r, draw)) : [h('div', { class: 'empty' }, h('p', {}, T('שגרות מריצות בוט לפי לוח זמנים או אירוע: כל בוקר, כל כמה דקות, כשמגיע מייל, או Webhook.', 'Routines run a bot on a schedule or event.')))]));
  draw();
  return [pageHead(T('שגרות והוקים', 'Routines & hooks'), null, h('button', { class: 'btn sm primary', onclick: () => (S.bots.length ? routineEditor({}, draw) : toast(T('צור קודם בוט', 'Create a bot first'))) }, icon('plus'), T('חדשה', 'New'))), h('div', { class: 'page' }, list)];
}

// ---------------------------------------------------------------- brain
export let brainChanged = null;
export function brain(arg) {
  let notes = [], cur = arg && arg !== 'undefined' ? arg : null, editing = false, q = '';
  const tree = h('div', { class: 'tree' }), view = h('div', { class: 'noteview' }), wrap = h('div', { class: 'brain' }, tree, view);
  const resolve = (name) => { if (!name) return null; const n = name.replace(/\.md$/, ''); return notes.find((x) => x.path === n + '.md') || notes.find((x) => x.path.toLowerCase().endsWith('/' + n.toLowerCase() + '.md')) || notes.find((x) => x.path.split('/').pop().toLowerCase() === n.split('/').pop().toLowerCase() + '.md'); };
  async function load() { const r = await api('/brain'); notes = r.notes; wrap.dataset.vault = r.vault; drawTree(); if (cur) open(cur, false); else if (matchMedia('(min-width: 821px)').matches) open('Home', false); else drawHome(); }
  function drawTree() {
    const groups = {}; for (const n of notes) { if (q && !n.path.toLowerCase().includes(q)) continue; const p = n.path.split('/'); const g = p.length > 1 ? p.slice(0, -1).join(' / ') : ''; (groups[g] ||= []).push(n); }
    const names = { '': T('ראשי', 'Root'), User: T('עליי', 'About me'), People: T('אנשים', 'People'), Projects: T('פרויקטים', 'Projects'), Knowledge: T('ידע', 'Knowledge'), Skills: T('סקילים', 'Skills'), Journal: T('יומן פעילות', 'Journal') };
    const order = ['', 'User', 'Skills', 'People', 'Projects', 'Knowledge'];
    const keys = Object.keys(groups).sort((a, b) => (order.indexOf(a) + 1 || 50) - (order.indexOf(b) + 1 || 50) || a.localeCompare(b));
    tree.replaceChildren(h('div', { class: 'search', style: { margin: '2px 0 6px' } }, icon('search', 15), h('input', { placeholder: T('חיפוש במוח', 'Search brain'), value: q, oninput: (e) => { q = e.target.value.toLowerCase(); drawTree(); tree.querySelector('input').focus(); }, onkeydown: async (e) => { if (e.key === 'Enter' && q) { const r = await api('/brain/search?q=' + encodeURIComponent(q)); wrap.classList.add('has-note'); view.replaceChildren(backBtn(), h('h2', {}, T('תוצאות: ', 'Results: ') + q), ...r.hits.map((x) => h('button', { class: 'card', style: { display: 'block', width: '100%', textAlign: 'start' }, onclick: () => open(x.path) }, h('b', {}, x.path), h('div', { class: 'tiny', dir: 'auto' }, x.snippet)))); } } })),
      ...keys.flatMap((g) => [h('div', { class: 'fold' }, names[g] || g), ...groups[g].sort((a, b) => (g === 'Journal' ? b.path.localeCompare(a.path) : a.path.localeCompare(b.path))).slice(0, g === 'Journal' ? 14 : 400).map((n) => h('button', { class: 'note' + (cur && resolve(cur)?.path === n.path ? ' on' : ''), dir: 'auto', onclick: () => open(n.path) }, n.path.split('/').pop().replace(/\.md$/, '')))]),
      h('button', { class: 'btn sm', style: { margin: '14px 6px' }, onclick: () => { const name = prompt(T('שם הפתק (אפשר עם תיקייה, למשל Knowledge/נושא)', 'Note name (may include folder)')); if (name) { cur = name.replace(/\.md$/, ''); editing = true; drawNote({ path: cur + '.md', text: `# ${cur.split('/').pop()}\n\n` }, true); } } }, icon('plus'), T('פתק חדש', 'New note')));
  }
  const backBtn = () => h('button', { class: 'btn sm back', style: { marginBottom: '10px' }, onclick: () => { wrap.classList.remove('has-note'); cur = null; } }, icon('back'), T('כל הפתקים', 'All notes'));
  function drawHome() { wrap.classList.remove('has-note'); }
  async function open(name, push = true) {
    const n = resolve(name); editing = false;
    if (!n) { view.replaceChildren(backBtn(), h('p', { class: 'muted' }, T('הפתק לא קיים עדיין: ', 'Note does not exist yet: ') + name)); wrap.classList.add('has-note'); return; }
    cur = n.path.replace(/\.md$/, ''); if (push) history.replaceState(null, '', '#/brain/' + encodeURIComponent(cur));
    drawTree(); drawNote(await api('/brain/note/' + encodeURIComponent(n.path)));
  }
  function drawNote(note, isNew) {
    wrap.classList.add('has-note');
    const ta = h('textarea', { dir: 'auto', value: note.text });
    const strip = note.text.replace(/^---\n[\s\S]*?\n---\n/, '');
    view.replaceChildren(backBtn(), h('div', { class: 'row', style: { marginBottom: '10px' } }, h('div', { class: 'grow tiny', dir: 'ltr', style: { textAlign: 'start' } }, note.path),
      editing ? h('button', { class: 'btn sm primary', onclick: async () => { await api('/brain/note/' + encodeURIComponent(note.path), { method: 'PUT', body: { text: ta.value } }); editing = false; toast(T('נשמר', 'Saved')); await load(); } }, T('שמור', 'Save')) : h('button', { class: 'btn sm', onclick: () => { editing = true; drawNote(note); } }, icon('edit'), T('ערוך', 'Edit')),
      !isNew ? h('button', { class: 'btn sm danger', title: T('מחיקת הפתק', 'Delete note'), 'aria-label': T('מחיקת הפתק', 'Delete note'), onclick: async () => { if (await confirmDlg(T('למחוק את הפתק?', 'Delete note?'), T('מחק', 'Delete'), true)) { await del('/brain/note/' + encodeURIComponent(note.path)); cur = null; load(); view.replaceChildren(); } } }, icon('trash')) : null),
      editing ? ta : mdEl(strip));
  }
  brainChanged = () => { if (!editing) load(); };
  load();
  return [pageHead('🧠 ' + T('המוח המשותף', 'Shared brain'), T('כספת Obsidian · כל הבוטים קוראים וכותבים אליה', 'Obsidian vault · all bots read and write it')), wrap];
}

// ---------------------------------------------------------------- inbox
export function inbox() {
  localStorage.cbInboxSeen = Date.now();
  return [pageHead(T('התראות', 'Notifications'), null, S.inbox.length ? h('button', { class: 'btn sm', onclick: async () => { await del('/inbox'); S.inbox = []; rerender(); } }, T('נקה הכל', 'Clear all')) : null),
    h('div', { class: 'page' }, ...(S.inbox.length ? S.inbox.map((n) => { const b = botById(n.botId); return h('button', { class: 'card', style: { display: 'block', width: '100%', textAlign: 'start' }, onclick: () => n.botId && go('#/bot/' + n.botId) }, h('div', { class: 'row' }, b ? avatar(b, 'sm') : null, h('div', { class: 'grow' }, h('b', { dir: 'auto' }, n.title), h('div', { class: 'small muted', dir: 'auto' }, n.body)), n.priority === 'high' ? h('span', { class: 'pill acc' }, '!') : null, h('span', { class: 'tiny' }, fmtTime(n.ts)))); }) : [h('div', { class: 'empty' }, T('אין התראות. בוטים פרואקטיביים יתריעו כאן ובמכשירים שלך.', 'No notifications yet.'))]))];
}

// ---------------------------------------------------------------- devices
// Direct device tools of the full Android app: each one is a switch stored on the device itself.
const TOOL_ROWS = () => [
  ['sms', T('קריאת הודעות SMS', 'Read SMS messages'), T('רשימת ההודעות כטקסט: ממי, מתי ומה נכתב', 'The message list as text: who, when and what')],
  ['sms_send', T('שליחת SMS', 'Send SMS'), T('כל שליחה מאושרת קודם בכרטיס בצ׳אט', 'Every message is first approved in a chat card')],
  ['calls', T('יומן שיחות', 'Call log'), T('שיחות שלא נענו, נכנסות ויוצאות', 'Missed, incoming and outgoing calls')],
  ['dial', T('חיוג', 'Dialling'), T('כל חיוג מאושר קודם בכרטיס בצ׳אט', 'Every call is first approved in a chat card')],
  ['contacts', T('אנשי קשר', 'Contacts'), T('שם במקום מספר, וחיפוש איש קשר', 'Names instead of numbers, and contact lookup')],
  ['notifications', T('הודעות מאפליקציות אחרות', 'Messages from other apps'), T('קריאת התראות נכנסות (וואטסאפ, טלגרם ועוד) מרגע ההפעלה', 'Reads incoming notifications (WhatsApp, Telegram…) from now on')],
  ['notif_reply', T('מענה להודעות', 'Reply to messages'), T('תשובה דרך ההתראה, אחרי אישור בכרטיס בצ׳אט', 'Answers through the notification, after a chat card approval')],
  ['calendar', T('יומן', 'Calendar'), T('האירועים הקרובים ביומן שבמכשיר', 'Upcoming events of the device calendar')],
  ['location', T('מיקום', 'Location'), T('המיקום הנוכחי של המכשיר', 'Where the device is now')],
];
function toolsCard(info) {
  const box = h('div');
  let st = { tools: info.tools, hideCodes: info.hideCodes !== false };
  const take = (r) => { if (r && r.tools) st = { tools: r.tools, hideCodes: r.hideCodes !== false }; };
  const draw = () => box.replaceChildren(
    h('h3', {}, T('כלי המכשיר', 'Device tools')),
    h('p', { class: 'small muted' }, T('גישה ישירה במקום צילומי מסך. כל כלי כבוי עד שתפעיל אותו כאן, והוא זמין רק לבוטים שהרשית למטה. ההגדרות נשמרות במכשיר הזה בלבד.', 'Direct access instead of screenshots. Every tool is off until you switch it on here, and only the bots you permit below can use it. Stored on this device only.')),
    h('div', { class: 'card' }, ...TOOL_ROWS().map(([k, title, sub]) => { const t = st.tools[k] || {}; const need = t.on && !t.granted; return h('div', { class: 'trow' }, h('div', { class: 'grow' }, h('b', {}, title), h('div', { class: 'tiny' }, need ? T('חסרה הרשאה במכשיר. כבה והפעל שוב כדי לתת אותה.', 'The Android permission is missing. Switch off and on again to grant it.') : sub)), need ? h('span', { class: 'pill acc' }, '!') : null, sw(!!t.on, async (on) => { const r = await native.call('setTool', { name: k, on }); take(r); if (r.error) toast(r.error === 'denied' ? T('לא אושר', 'Not approved') : r.error === 'permission_denied' ? T('ההרשאה לא ניתנה במכשיר', 'The permission was not granted') : r.error === 'unsupported' ? T('לא נתמך בגרסה הזו של האפליקציה', 'Not supported by this app version') : r.error); draw(); })); }),
      h('div', { class: 'trow' }, h('div', { class: 'grow' }, h('b', {}, T('הסתרת קודי אימות', 'Hide verification codes')), h('div', { class: 'tiny' }, T('הודעות והתראות שנראות כמו קוד חד-פעמי (למשל מהבנק) לא מועברות לבוטים', 'Messages that look like one-time codes (for example from your bank) are not passed to bots'))), sw(st.hideCodes, async (hide) => { const r = await native.call('setHideCodes', { hide }); take(r); if (r.error) toast(r.error === 'denied' ? T('לא אושר', 'Not approved') : r.error); draw(); }))));
  native.on('toolsChanged', (r) => { if (box.isConnected) { take(r); draw(); } });
  draw();
  return box;
}
// The watch paired with this phone: is the WitBox app on it, which version, and how it reaches the server. From here
// the owner connects it to the tailnet (its own connection, for when the phone is away), changes that, or switches it off.
function watchCard(redraw) {
  const w = Upd.U.watch || {}, own = w.own || null, name = w.name || T('שעון', 'Watch');
  const refresh = async () => { const r = await native.call('getWatchInfo'); if (!r.error) Upd.U.watch = r; redraw?.(); };
  const line = (t, cls) => h('div', { class: 'tiny' + (cls ? ' ' + cls : '') }, t);
  const head = h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('b', { dir: 'auto' }, name), line(T('שעון Wear OS, מחובר לטלפון הזה', 'Wear OS watch, connected to this phone'))), ibtn('refresh', T('בדוק שוב', 'Check again'), refresh));
  if (!w.hasApp || !w.version) return h('div', { class: 'card' }, head,
    line(!w.hasApp ? T('אפליקציית WitBox לא מותקנת בשעון.', 'The WitBox app is not installed on the watch.') : T('בשעון מותקנת גרסה ישנה של WitBox, שלא יודעת להתעדכן מהטלפון.', 'The watch has an old version of WitBox, which cannot update from the phone.'), 'bad'),
    h('div', { class: 'row', style: { marginTop: '8px' } }, h('button', { class: 'btn sm acc', onclick: () => installWatch(refresh) }, icon('dl'), T('התקנה בשעון', 'Install on the watch'))));
  const behind = Upd.newer(S.update?.current, w.version);
  const state = !own ? null : !own.available ? T('חיבור עצמאי: לא זמין באפליקציית השעון הזאת', 'Own connection: not available in this watch app') : !own.on ? T('חיבור עצמאי: כבוי. בלי הטלפון השעון לא מגיע לשרת.', 'Own connection: off. Without the phone the watch cannot reach the server.') : !own.signedIn ? T('חיבור עצמאי: נשארה התחברות ל-Tailscale', 'Own connection: a Tailscale sign-in is left') : T('חיבור עצמאי: מחובר ל-Tailscale, מגיע לשרת גם בלי הטלפון', 'Own connection: on Tailscale, reaches the server without the phone too');
  const off = async () => { const r = await native.call('watchConnect', { on: false }); if (r.error) toast(r.error); await sleep(1500); refresh(); };
  return h('div', { class: 'card' }, head,
    line('WitBox ' + w.version + (behind ? ' · ' + T('יש גרסה חדשה: ', 'a newer version is ready: ') + S.update.current : ' · ' + T('מעודכן', 'up to date'))),
    line(T('מחובר לשרת דרך הטלפון הזה', 'Connected to the server through this phone'), 'ok'),
    state ? line(state, own.on && own.signedIn ? 'ok' : '') : null,
    h('div', { class: 'row wrap', style: { marginTop: '8px', gap: '8px' } },
      behind ? h('button', { class: 'btn sm blue', onclick: () => Upd.updateNow({ only: 'watch' }) }, icon('dl'), T('עדכן את השעון', 'Update the watch')) : null,
      !own || own.available ? h('button', { class: 'btn sm acc', onclick: () => connectWatch(refresh) }, own?.on && own.signedIn ? T('חבר מחדש לשרת', 'Connect to the server again') : own?.on ? T('המשך התחברות', 'Finish the sign-in') : T('חבר את השעון', 'Connect the watch')) : null,
      own?.on ? h('button', { class: 'btn sm', onclick: off }, T('כבה חיבור עצמאי', 'Switch own connection off')) : null));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Installs the watch app from this phone, over the watch's Wireless debugging: the owner switches it on in the watch,
// types here the code the watch shows, and the phone pairs, sends the package and installs it (WatchInstaller).
function installWatch(done) {
  const a = S.update?.apps?.['WitBox-wear.apk'];
  if (!a) return toast(T('השרת לא מגיש את אפליקציית השעון.', 'This server does not serve the watch app.'));
  const req = { url: location.origin + '/downloads/WitBox-wear.apk', sha256: a.sha256, size: a.size };
  const line = h('div', { class: 'small', style: { margin: '10px 0 6px', minHeight: '22px' } }), bar = h('i', {}), barBox = h('div', { class: 'updbar', hidden: true }, bar);
  const code = h('input', { class: 'in', inputmode: 'numeric', maxlength: '6', placeholder: '000000', dir: 'ltr', style: { fontSize: '22px', letterSpacing: '6px', textAlign: 'center', width: '100%' } });
  const addr = h('input', { class: 'in', placeholder: '10.0.0.2:37123', dir: 'ltr', style: { width: '100%', marginTop: '6px' } });
  const go = h('button', { class: 'btn primary' }, T('התקן', 'Install'));
  let off = () => {}, paired = false, working = false;
  const step = (n, t) => h('div', { class: 'small', style: { margin: '6px 0' } }, h('b', {}, n + '. '), t);
  const form = h('div', {}, h('label', { class: 'f' }, T('הקוד שמופיע בשעון', 'The code the watch shows')), code,
    h('details', { style: { marginTop: '8px' } }, h('summary', { class: 'tiny' }, T('השעון לא נמצא? הקלידו את הכתובת שמופיעה בשעון מתחת לקוד', 'Watch not found? Type the address the watch shows under the code')), addr));
  const close = modal(h('div', { class: 'sheet updsheet', style: { width: 'min(440px,100%)' } }, h('div', { class: 'body' },
    h('b', {}, T('התקנת WitBox בשעון', 'Installing WitBox on the watch')),
    step(1, T('בשעון: הגדרות ← אפשרויות למפתחים ← ניפוי באגים אלחוטי, והפעילו אותו. השעון צריך להיות באותה רשת Wi-Fi של הטלפון.', 'On the watch: Settings → Developer options → Wireless debugging, and switch it on. The watch must be on the same Wi-Fi network as the phone.')),
    h('div', { class: 'tiny', style: { marginInlineStart: '18px' } }, T('אין "אפשרויות למפתחים"? הגדרות ← מידע על השעון ← מידע על התוכנה, והקישו 7 פעמים על "גרסת התוכנה".', 'No "Developer options"? Settings → About watch → Software information, and tap "Software version" 7 times.')),
    step(2, T('באותו מסך בחרו "התאמת מכשיר חדש". יופיע קוד בן 6 ספרות. השאירו את המסך פתוח.', 'On the same screen choose "Pair new device". A 6-digit code appears. Keep that screen open.')),
    step(3, T('הקלידו כאן את הקוד ולחצו "התקן".', 'Type the code here and tap "Install".')),
    line, barBox, form), h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => close() }, T('סגור', 'Close')), go)), { onclose: () => { off(); native.call('watchInstall', { step: 'stop' }); done?.(); } });
  const say = (t, bad) => { line.textContent = t; line.className = 'small ' + (bad ? 'bad' : ''); };
  const prog = (pct) => { barBox.hidden = false; bar.style.width = (pct == null ? 100 : Math.max(3, pct)) + '%'; bar.classList.toggle('run', pct == null); };
  const ERR = { 'wrong code': T('השעון לא קיבל את הקוד. בחרו שוב "התאמת מכשיר חדש" בשעון והקלידו את הקוד החדש.', 'The watch did not accept the code. Choose "Pair new device" on the watch again and type the new code.'),
    'no watch': T('השעון לא נמצא ברשת. ודאו שהטלפון והשעון על אותה רשת Wi-Fi ושמסך הקוד פתוח, או הקלידו את הכתובת שמופיעה בשעון.', 'The watch was not found on the network. Make sure the phone and the watch are on the same Wi-Fi and the code screen is open, or type the address the watch shows.'),
    'no port': T('ההתאמה הצליחה, אבל לא נמצא החיבור לשעון. ודאו שניפוי הבאגים האלחוטי עדיין מופעל בשעון ונסו שוב.', 'Pairing worked, but the connection to the watch was not found. Make sure Wireless debugging is still on and try again.'),
    unauthorized: T('השעון לא מכיר את הטלפון הזה. צריך התאמה מחדש עם קוד.', 'The watch does not know this phone. Pair again with a code.'),
    'bad code': T('הקוד הוא 6 ספרות.', 'The code is 6 digits.'), 'bad address': T('הכתובת צריכה להיראות כך: 10.0.0.2:37123', 'The address should look like 10.0.0.2:37123'), busy: T('התקנה כבר רצה.', 'An install is already running.'),
    'checksum mismatch': T('הקובץ שירד פגום. נסו שוב.', 'The downloaded file is corrupted. Try again.'), unsupported: T('צריך לעדכן את אפליקציית הטלפון.', 'Update the phone app first.'), 'not available': T('הרכיב הדרוש לא זמין באפליקציה הזאת.', 'The needed component is not available in this app.') };
  const fail = (m) => { working = false; barBox.hidden = true; if (m === 'wrong code' || m === 'unauthorized') paired = false; say(ERR[m] || (T('ההתקנה נכשלה: ', 'The install failed: ') + m), true); form.hidden = paired; go.hidden = false; go.textContent = paired ? T('נסה שוב', 'Try again') : T('התקן', 'Install'); };
  off = native.on('watchInstall', (e) => {
    if (e.error) return fail(e.error);
    const P = { looking: T('מחפש את השעון ברשת…', 'Looking for the watch on the network…'), found: T('השעון נמצא. הקלידו את הקוד.', 'The watch was found. Type the code.'), pairing: T('מתאים עם השעון…', 'Pairing with the watch…'), paired: T('ההתאמה הצליחה.', 'Paired.'),
      download: T('מוריד את האפליקציה מהשרת שלכם…', 'Downloading the app from your server…'), connect: T('מתחבר לשעון…', 'Connecting to the watch…'), send: T('שולח לשעון…', 'Sending to the watch…'), installing: T('מתקין בשעון… זה לוקח כדקה.', 'Installing on the watch… this takes about a minute.'),
      done: T('WitBox הותקן בשעון ונפתח בו. אפשר לכבות את ניפוי הבאגים האלחוטי בשעון.', 'WitBox is installed on the watch and open on it. You can switch Wireless debugging off on the watch.') };
    if ((e.phase === 'looking' || e.phase === 'found') && working) return;
    if (e.phase === 'paired') paired = true;
    say(P[e.phase] || e.phase);
    if (e.phase === 'download' || e.phase === 'send') prog(e.pct); else if (e.phase === 'installing' || e.phase === 'connect' || e.phase === 'pairing') prog(null);
    if (e.phase === 'done') { working = false; barBox.hidden = true; go.hidden = true; form.hidden = true; }
  });
  go.onclick = async () => {
    if (working) return;
    const r = await native.call('watchInstall', { step: paired ? 'install' : 'pair', code: code.value, addr: addr.value.trim(), ...req });
    if (r.error) return fail(r.error);
    working = true; form.hidden = true; go.hidden = true;
  };
  native.call('watchInstall', { step: 'start' }).then((r) => { if (r.error) fail(r.error); });
}
async function connectWatch(done) {
  const line = h('div', { class: 'small', style: { marginTop: '8px', minHeight: '22px' } }), act = h('div', { style: { marginTop: '10px' } }), foot = h('div', { class: 'foot' });
  let off = () => {}, timer = 0;
  const close = modal(h('div', { class: 'sheet', style: { width: 'min(420px,100%)' } }, h('div', { class: 'body' }, h('b', {}, T('חיבור השעון לרשת שלך', 'Connecting the watch to your network')), line, act), foot), { onclose: () => { off(); clearTimeout(timer); done?.(); } });
  foot.replaceChildren(h('button', { class: 'btn', onclick: close }, T('סגור', 'Close')));
  const say = (t, bad) => { line.textContent = t; line.className = 'small ' + (bad ? 'bad' : ''); };
  const quiet = (ms, t) => { clearTimeout(timer); timer = setTimeout(() => say(t, true), ms); };
  const ERR = { unavailable: T('החיבור המובנה לא זמין באפליקציית השעון הזאת.', 'The built-in connection is not available in this watch app.'), 'not configured': T('השעון לא קיבל את כתובת השרת. נסו שוב.', 'The watch did not get the server address. Try again.') };
  off = native.on('watchLink', (e) => {
    clearTimeout(timer); act.replaceChildren();
    if (e.url) {
      say(T('השעון מוכן. נשארה התחברות אחת ל-Tailscale, בחשבון שלכם:', 'The watch is ready. One sign-in to Tailscale is left, with your account:'));
      act.replaceChildren(h('a', { class: 'btn acc', href: e.url, target: '_blank', rel: 'noopener' }, T('התחברות ל-Tailscale', 'Sign in to Tailscale')), h('div', { class: 'tiny', style: { marginTop: '8px' } }, T('אחרי ההתחברות חזרו לכאן. השאירו את WitBox פתוח בשעון.', 'Come back here after signing in. Keep WitBox open on the watch.')));
    } else if (e.state === 'running') say(T('השעון מחובר לרשת ה-Tailscale שלכם. מעכשיו הוא מגיע ל-WitBox גם בלי הטלפון.', 'The watch is on your Tailscale network. From now on it reaches WitBox without the phone too.'));
    else if (e.state === 'error') say(ERR[e.error] || (T('השעון לא הצליח להתחבר: ', 'The watch could not connect: ') + (e.error || '')), true);
    else if (e.state === 'needs-login') { say(T('השעון מבקש התחברות. מחכה לקישור…', 'The watch asks for a sign-in. Waiting for the link…')); quiet(60000, T('הקישור לא הגיע מהשעון.', 'The link did not arrive from the watch.')); }
    else if (e.state === 'off') say(T('החיבור העצמאי של השעון כבוי.', 'The watch\'s own connection is off.'));
    else { say(T('השעון מפעיל את החיבור…', 'The watch is starting its connection…')); quiet(120000, T('השעון לא סיים להתחבר. ודאו ש-WitBox פתוח בו ונסו שוב.', 'The watch did not finish connecting. Make sure WitBox is open on it and try again.')); }
  });
  say(T('שולח לשעון…', 'Sending to the watch…'));
  const r = await native.call('watchConnect', { on: true });
  if (r.error) return say({ 'no watch': T('השעון לא מחובר לטלפון.', 'The watch is not connected to the phone.'), unreachable: T('השעון לא בהישג יד.', 'The watch is out of reach.'), 'no server': T('אין כתובת שרת באפליקציה.', 'The app has no server address.'), unsupported: T('צריך לעדכן את אפליקציית הטלפון.', 'Update the phone app first.') }[r.error] || r.error, true);
  if (Upd.U.watch) Upd.U.watch.direct = true;
  quiet(20000, T('השעון לא ענה. פתחו את WitBox בשעון (גרסה 1.22.3 ומעלה) ונסו שוב.', 'The watch did not answer. Open WitBox on the watch (version 1.22.3 or later) and try again.'));
}
export function devicesPage() {
  const local = h('div');
  (async () => {
    if (!native.available) { local.replaceChildren(h('div', { class: 'card muted small' }, T('אתה גולש מדפדפן. כדי לקבל התראות ולאפשר לבוטים לשלוט במכשיר הזה — התקן את אפליקציית WitBox.', 'You are in a browser. Install the WitBox app to get notifications and let bots control this device.'))); return; }
    const [info, perms] = await Promise.all([native.call('getDeviceInfo'), native.call('getPermissions')]);
    const lv = () => [['always', T('תמיד', 'Always')], ['ask', T('שאל אותי', 'Ask me')], ['never', T('אף פעם', 'Never')]];
    local.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, T('המכשיר הזה: ', 'This device: ') + (info.name || '')), h('div', { class: 'tiny' }, (info.platform || '') + ' · v' + (info.appVersion || '') + ' · ' + T('ההרשאות נשמרות רק על המכשיר הזה', 'permissions are stored on this device only'))), info.controlAvailable ? (info.controlEnabled ? h('span', { class: 'pill ok' }, T('שליטה זמינה', 'Control ready')) : h('button', { class: 'btn sm acc', onclick: () => native.call('openControlSetup') }, T('הפעל שירות שליטה', 'Enable control'))) : h('span', { class: 'pill' }, info.platform === 'android' ? T('שליטה: רק בגרסה המלאה', 'Control: full edition only') : T('שליטה לא נתמכת', 'No control'))),
      h('div', { class: 'row', style: { marginTop: '8px' } }, h('button', { class: 'btn sm', onclick: () => native.call('changeServer') }, T('שנה כתובת שרת', 'Change server')))),
      ...(native.platform === 'android' && Upd.U.watch?.connected ? [watchCard(rerender)] : []),
      ...(info.tools ? [toolsCard(info)] : []),
      h('h3', {}, T('אילו בוטים רשאים להשתמש במכשיר הזה', 'Which bots may use this device')),
      ...S.bots.map((b) => h('div', { class: 'card' }, h('div', { class: 'row wrap' }, avatar(b, 'sm'), h('div', { class: 'grow' }, h('b', {}, b.name), h('div', { class: 'tiny' }, b.title || '')), (() => { const w = h('div', { class: 'seg' }); const draw = (v) => w.replaceChildren(...lv().map(([k, l]) => h('button', { class: v === k ? 'on' : '', onclick: async () => { const r = await native.call('setPermission', { botId: b.id, level: k, botName: b.name }); if (r.error) toast(r.error === 'denied' ? T('לא אושר', 'Not approved') : r.error); else draw(k); } }, l))); draw(perms[b.id] || 'never'); return w; })()))));
  })();
  const dl = (file, title, sub) => h('a', { class: 'attach', style: { maxWidth: '100%', marginBottom: '8px' }, href: '/downloads/' + file, download: file }, h('span', { class: 'fi' }, icon('dl')), h('span', {}, h('b', {}, title), h('small', {}, sub)));
  return [pageHead(T('מכשירים', 'Devices')), h('div', { class: 'page' }, local,
    h('h3', {}, T('כל המכשירים המחוברים', 'All connected devices')), ...(S.devices.length ? S.devices.map((d) => h('div', { class: 'card' }, h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, d.name), h('div', { class: 'tiny' }, d.platform + ' · ' + T('נראה לאחרונה ', 'last seen ') + fmtTime(d.lastSeen))), d.online ? h('span', { class: 'pill ok' }, T('מחובר', 'online')) : h('span', { class: 'pill' }, T('לא מחובר', 'offline')), d.notify ? h('span', { class: 'pill acc' }, '🔔') : null, ibtn('trash', T('שכח', 'Forget'), async () => { await del('/devices/' + d.id); S.devices = S.devices.filter((x) => x.id !== d.id); rerender(); })))) : [h('p', { class: 'muted small' }, T('עדיין אין מכשירים עם האפליקציה.', 'No devices with the app yet.'))]),
    h('h3', {}, T('הורדת האפליקציות (דרך Tailscale בלבד)', 'Download the apps (Tailscale only)')),
    dl('WitBox.apk', 'Android — WitBox.apk', T('טלפון וטאבלט', 'Phone and tablet')), dl('WitBox-full.apk', 'Android — WitBox-full.apk', T('שליטת בוטים בטלפון וכלי מכשיר (SMS, שיחות, התראות); התקנה רק דרך adb', 'Device control and device tools (SMS, calls, notifications); install via adb only')), dl('WitBox-wear.apk', 'Wear OS — WitBox-wear.apk', T('שעון חכם: מדברים עם בוט מהשעון, דרך האפליקציה בטלפון; התקנה מהגדרות › מכשירים בטלפון', 'Smartwatch: talk to a bot from the watch, through the phone app; install from Settings → Devices on the phone')), dl('WitBox-windows-x64.exe', 'Windows — WitBox-windows-x64.exe', T('קובץ יחיד, ללא התקנה', 'Single file, no install')), dl('witbox-linux-x86_64', 'Linux — witbox-linux-x86_64', 'x86_64'))];
}

// ---------------------------------------------------------------- settings
export function settingsPage(arg) {
  const usageBox = h('div', {}, h('div', { class: 'card' }, T('טוען מכסות…', 'Loading usage…')));
  const routBox = h('div', {}, h('div', { class: 'muted small' }, T('טוען…', 'Loading…')));
  const kfmt = (n) => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'K' : String(n || 0);
  const drawRoutines = () => api('/routines/stats').then(({ routines }) => {
    if (!routines.length) return routBox.replaceChildren(h('p', { class: 'muted small' }, T('אין שגרות.', 'No routines.')));
    const spark = (days) => { const mx = Math.max(1, ...days.map((d) => d.tokens)); return h('div', { class: 'spark', title: T('טוקנים ליום, 14 ימים אחרונים', 'Tokens per day, last 14 days') }, days.map((d) => h('i', { style: { height: Math.max(2, Math.round(26 * d.tokens / mx)) + 'px' }, title: `${d.day}: ${kfmt(d.tokens)} · ${d.runs} ${T('ריצות', 'runs')}${d.skipped ? ' · ' + d.skipped + ' ' + T('בקוד', 'by code') : ''}` }))); };
    routBox.replaceChildren(...routines.sort((a, b) => b.week.tokens - a.week.tokens).map((r) => {
      const w = r.week, pw = r.prev_week, b = botById(r.botId);
      const trend = pw.runs && w.runs && pw.tokens_per_run ? Math.round(100 * (w.tokens_per_run - pw.tokens_per_run) / pw.tokens_per_run) : null;
      return h('div', { class: 'card small', style: { opacity: r.enabled ? 1 : .55 } },
        h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', { dir: 'auto' }, r.name), h('div', { class: 'tiny', dir: 'auto' }, (b ? b.name + ' · ' : '') + (r.check ? T('בדיקה מקדימה בקוד: ', 'Coded pre-check: ') + r.check.skill : T('כל ריצה מעירה מודל', 'Every run wakes a model')))), spark(r.days)),
        h('div', { class: 'tiny', style: { marginTop: '6px' } }, T(`7 ימים: ${w.runs} ריצות · ${w.skipped_by_code} נחסכו בקוד · ${w.reports} דיווחים · ${kfmt(w.tokens)} טוקנים · ${kfmt(w.tokens_per_run)} לריצה`, `7 days: ${w.runs} runs · ${w.skipped_by_code} saved by code · ${w.reports} reports · ${kfmt(w.tokens)} tokens · ${kfmt(w.tokens_per_run)} per run`) + (trend === null ? '' : ' · ' + (trend <= 0 ? '↓' : '↑') + Math.abs(trend) + '% ' + T('מול השבוע הקודם', 'vs previous week'))),
        w.errors ? h('div', { class: 'tiny', style: { marginTop: '4px', color: 'var(--bad)' } }, T(w.errors === 1 ? 'כישלון אחד ב-7 ימים' : `${w.errors} כישלונות ב-7 ימים`, w.errors === 1 ? '1 failed run in 7 days' : `${w.errors} failed runs in 7 days`) + ': ' + Object.entries(w.error_reasons || {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => whyText(k) + (n > 1 ? ' ×' + n : '')).join(' · ')) : null);
    }));
  }).catch(() => routBox.replaceChildren(h('p', { class: 'muted small' }, T('לא ניתן לטעון.', 'Could not load.'))));
  // The quotas of the accounts that are signed in: the Claude subscription and every other subscription (ChatGPT, Grok…),
  // each in a card of its own. An account that is not connected is not shown.
  const drawUsage = (force) => api('/usage' + (force ? '?refresh=1' : '')).then((u) => {
    const row = (label, x) => x ? h('div', { style: { margin: '10px 0' } }, h('div', { class: 'row small' }, h('b', { class: 'grow', dir: 'auto' }, label), h('span', {}, Math.round(x.utilization ?? x.percent ?? 0) + '%'), x.resets_at ? h('span', { class: 'tiny' }, T('מתאפס ', 'resets ') + new Date(x.resets_at).toLocaleString(S.lang === 'he' ? 'he-IL' : 'en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' })) : null), h('div', { class: 'bar', style: { marginTop: '5px' } }, h('i', { style: { width: Math.min(100, x.utilization ?? x.percent ?? 0) + '%', background: (x.utilization ?? 0) > 85 ? 'var(--bad)' : (x.utilization ?? 0) > 60 ? 'var(--warn)' : 'var(--acc)' } }))) : null;
    const cards = [];
    if (u.claude !== false) cards.push(h('div', { class: 'card' }, ...(u.error ? [h('b', {}, T('מנוי Claude', 'Claude plan')), h('div', { class: 'muted small', style: { marginTop: '6px' } }, T('לא ניתן לקרוא מכסות: ', 'Cannot read usage: ') + u.error)] : [
      h('div', { class: 'row' }, h('b', { class: 'grow' }, T('מנוי Claude: ', 'Claude plan: ') + String(u.plan || '').toUpperCase()), h('span', { class: 'pill' }, (u.tier || '').replace('default_claude_', '').replace(/_/g, ' '))),
      row(T('חלון 5 שעות', '5-hour window'), u.five_hour), row(T('שבועי — כל המודלים', 'Weekly — all models'), u.seven_day), row(T('שבועי — Opus', 'Weekly — Opus'), u.seven_day_opus), row(T('שבועי — Sonnet', 'Weekly — Sonnet'), u.seven_day_sonnet),
      u.extra_usage?.is_enabled ? h('div', { class: 'tiny' }, T('שימוש נוסף בתשלום פעיל', 'Extra usage enabled')) : h('div', { class: 'tiny' }, T('שימוש נוסף בתשלום: כבוי', 'Extra paid usage: off'))])));
    const span = (w) => (w.minutes === 300 ? T('חלון 5 שעות', '5-hour window') : w.minutes === 10080 || w.period === 'weekly' ? T('שבועי', 'Weekly') : w.period === 'monthly' ? T('חודשי', 'Monthly') : w.minutes ? T(`חלון של ${Math.round(w.minutes / 60)} שעות`, `${Math.round(w.minutes / 60)}-hour window`) : T('מכסה', 'Limit'));
    for (const q of u.subscriptions || []) cards.push(h('div', { class: 'card', style: { marginTop: '10px' } },
      h('div', { class: 'row' }, h('b', { class: 'grow' }, q.label + (q.plan ? ': ' + q.plan.toUpperCase() : '')), h('span', { class: 'pill' }, q.app || q.vendor || '')),
      ...(q.error ? [h('div', { class: 'muted small', style: { marginTop: '6px' } }, T('לא ניתן לקרוא מכסות: ', 'Cannot read usage: ') + q.error)]
        : [...q.windows.map((w) => row((w.group ? w.group + ' — ' : '') + span(w), { utilization: w.used, resets_at: w.resetsAt })), q.extraCents ? h('div', { class: 'tiny' }, T('שימוש נוסף בתשלום: ', 'Extra paid usage: ') + '$' + (q.extraCents / 100).toFixed(2)) : null])));
    if (!cards.length) cards.push(h('div', { class: 'card muted' }, T('אין חשבון מנוי מחובר.', 'No subscription account is connected.')));
    else cards.push(h('div', { class: 'row', style: { marginTop: '8px' } }, h('span', { class: 'grow' }), h('button', { class: 'btn sm', onclick: (e) => { e.target.disabled = true; drawUsage(true); } }, T('רענון', 'Refresh'))));
    usageBox.replaceChildren(...cards);
  }).catch(() => usageBox.replaceChildren(h('div', { class: 'card muted' }, T('לא ניתן לטעון.', 'Could not load.'))));
  drawUsage(false);
  const saveS = async (p) => { Object.assign(S.settings, p); await patch('/settings', p); };
  const autoBox = h('div');
  const drawAuto = () => autoBox.replaceChildren(...botModelGroups().filter(([, ms]) => ms.some((m) => !m.id.startsWith('addon:'))).flatMap(([g, ms]) => [h('div', { class: 'mpgroup' }, g), ...ms.filter((m) => !m.id.startsWith('addon:')).map((m) => h('div', { class: 'mprow' }, h('div', { class: 'grow' }, m.name + (m.note ? ' — ' + m.note : '')), m.toolTier !== 'full' ? tierPill(m.toolTier, m.tierWhy, m.ctx) : null,
    swc((S.settings.autoModels || []).includes(m.id), async (v) => { if (v && !await connectorsWarning(S.bots.filter((b) => b.modelMode !== 'manual'), m.id, 'auto')) return false; const set = new Set(S.settings.autoModels || []); v ? set.add(m.id) : set.delete(m.id); await saveS({ autoModels: [...set] }); }, m.name)))]));
  drawAuto();
  // automatic choice: from every account, and by what each model is good at (the server's ratings; the owner's numbers win)
  const KIND = [['level', T('רמה', 'Level')], ['code', T('קוד', 'Code')], ['design', T('עיצוב', 'Design')], ['writing', T('כתיבה', 'Writing')], ['reasoning', T('ניתוח', 'Reasoning')], ['vision', T('תמונות', 'Vision')], ['video', T('וידאו', 'Video')], ['computer', T('הפעלת מחשב', 'Computer use')], ['research', T('מחקר', 'Research')], ['speed', T('מהירות', 'Speed')]];
  const allSw = swc(S.settings.autoAll !== false, async (v) => { await saveS({ autoAll: v }); drawSkills(); }, T('כל החשבונות', 'Every account'));
  const skillBox = h('div', { style: { overflowX: 'auto' } });
  const drawSkills = () => {
    const pool = S.models.filter((m) => !m.id.startsWith('addon:') && m.skills && (m.toolTier === 'full' || m.toolTier === 'unknown') && ((S.settings.autoModels || []).includes(m.id) || (S.settings.autoAll !== false && /^p:/.test(m.id))));
    const FROM = { web: T('מהרשת', 'from the web'), measured: T('נמדד כאן', 'measured here'), owner: T('קבעתם', 'set by you'), estimate: T('משוער', 'estimated') };
    const cell = (m, k) => h('input', { type: 'number', step: 'any', min: 1, max: k === 'level' ? 4 : 5, value: m.skills[k], class: 'in', title: FROM[m.skillsFrom?.[k]] || '', style: { width: '50px', padding: '3px 4px', textAlign: 'center', ...(m.skillsFrom?.[k] === 'estimate' ? { opacity: 0.55, fontStyle: 'italic' } : m.skillsFrom?.[k] === 'owner' ? { fontWeight: 700 } : {}) }, 'aria-label': m.name + ' ' + k,
      onchange: async (e) => { const n = Math.round(Number(e.target.value)); if (!(n >= 1 && n <= (k === 'level' ? 4 : 5))) { e.target.value = m.skills[k]; return; } m.skills[k] = n; await saveS({ modelSkills: { ...(S.settings.modelSkills || {}), [m.id]: { ...(S.settings.modelSkills?.[m.id] || {}), [k]: n } } }); } });
    skillBox.replaceChildren(pool.length ? h('table', { class: 'tiny', style: { borderCollapse: 'collapse', width: '100%' } },
      h('tr', {}, h('th', { style: { textAlign: 'start', padding: '4px' } }, T('מודל', 'Model')), ...KIND.map(([, l]) => h('th', { style: { padding: '4px', fontWeight: 500 } }, l))),
      ...pool.map((m) => h('tr', {}, h('td', { style: { padding: '4px', whiteSpace: 'nowrap' } }, h('b', {}, m.name), h('span', { class: 'muted' }, ' · ' + m.provider)), ...KIND.map(([k]) => h('td', { style: { padding: '2px', textAlign: 'center' } }, cell(m, k))))))
      : h('div', { class: 'muted' }, T('אין מודלים לבחירה אוטומטית.', 'No models for automatic choice.')), ratingLine);
  };
  const ratingLine = h('div', { class: 'tiny', style: { marginTop: '8px' } });
  const drawRating = (r) => ratingLine.replaceChildren(
    T('מספר רגיל: מדירוג ציבורי ברשת (lmarena.ai) או נמדד בשרת הזה. מספר דהוי ונטוי: הערכה, עד שיהיו נתונים. מספר מודגש: קבעתם בעצמכם. ', 'A plain number: from a public leaderboard on the web (lmarena.ai) or measured on this server. A faint italic number: an estimate, until there is data. A bold number: set by you. '),
    r?.webAt ? T('עודכן מהרשת: ', 'Fetched from the web: ') + fmtTime(r.webAt) + ' · ' : T('עוד לא עודכן מהרשת · ', 'Not fetched from the web yet · '),
    h('a', { href: '#', onclick: async (e) => { e.preventDefault(); e.target.textContent = '…'; try { const x = await post('/models/ratings/refresh'); S.models = (await api('/state')).models; drawSkills(); drawRating(x); toast(x.ok ? T('הדירוג עודכן', 'The ratings were updated') : T('חלק מהטבלאות לא התעדכנו', 'Some tables were not updated')); } catch (err) { toast(String(err.message || err)); drawRating(r); } } }, T('עדכון עכשיו', 'Update now')));
  api('/models/ratings').then(drawRating).catch(() => {});
  drawSkills();
  const localBox = h('div');
  const drawLocal = () => localBox.replaceChildren(...(S.settings.localModels || []).map((l) => h('div', { class: 'row', style: { padding: '6px 0' } }, h('div', { class: 'grow' }, h('b', {}, '⌂ ' + l.name), h('div', { class: 'tiny', dir: 'ltr', style: { textAlign: 'start' } }, l.baseUrl + ' · ' + l.model)), ibtn('trash', '', async () => { await saveS({ localModels: S.settings.localModels.filter((x) => x.id !== l.id), autoModels: (S.settings.autoModels || []).filter((x) => x !== 'local:' + l.id) }); drawLocal(); drawAuto(); }))),
    h('button', { class: 'btn sm', style: { marginTop: '6px' }, onclick: () => localEditor(async (m) => { await saveS({ localModels: [...(S.settings.localModels || []), m] }); drawLocal(); drawAuto(); }) }, icon('plus'), T('חבר מודל מקומי', 'Connect a local model')));
  drawLocal();
  const connBox = h('div', { class: 'card' }, T('בודק קונקטורים…', 'Checking connectors…'));
  const loadConn = (force) => api('/connectors' + (force ? '?refresh=1' : '')).then((r) => connBox.replaceChildren(
    h('div', { class: 'tiny', style: { marginBottom: '6px' } }, T('הקונקטורים האלה מגיעים מחשבון ה-Claude שלך. הוסף וחבר אותם ב-claude.ai › Settings › Connectors, והם מופיעים כאן לכל בוט שרץ על מודל של Claude.', 'These connectors come from your Claude account. Add and connect them at claude.ai › Settings › Connectors; they then appear here for every bot that runs on a Claude model.')),
    ...(r.connectors.length ? r.connectors.map((c) => h('div', { class: 'row', style: { padding: '6px 0' } }, h('b', { class: 'grow' }, c.name), c.status === 'connected' ? h('span', { class: 'pill ok' }, T('מחובר', 'connected') + ' · ' + c.tools) : h('span', { class: 'pill warn' }, c.status === 'needs-auth' ? T('דורש התחברות ב-claude.ai', 'needs sign-in at claude.ai') : c.status))) : [h('div', { class: 'muted' }, '—')]),
    h('div', { class: 'row', style: { marginTop: '6px' } }, h('button', { class: 'btn sm', onclick: () => { connBox.replaceChildren(T('בודק…', 'Checking…')); loadConn(true); } }, icon('refresh'), T('רענן', 'Refresh')), h('a', { class: 'btn sm', href: 'https://claude.ai/settings/connectors', target: '_blank', rel: 'noopener noreferrer' }, T('ניהול ב-claude.ai', 'Manage at claude.ai'))))).catch((e) => connBox.replaceChildren(String(e.message)));
  loadConn();
  const vm = S.vm || {};
  const cat = arg || (matchMedia('(min-width: 821px)').matches ? 'general' : '');
  const CATS = [['general', 'gear', T('כללי', 'General')], ['computer', 'monitor', T('מחשב', 'Computer')], ['mypc', 'mypc', T('המחשב שלי', 'My computer')], ['devices', 'devices', T('מכשירים', 'Devices')], ['mesh', 'devices', 'WitMesh'], ['watch', 'watch', T('שעון', 'Watch')], ['permissions', 'shield', T('הרשאות', 'Permissions')], ['vault', 'vault', T('כספת', 'Vault')], ['providers', 'plug', T('ספקים', 'Providers')], ['models', 'spark', T('מודלים', 'Models')], ['connectors', 'cloud', T('קונקטורים', 'Connectors')], ['addons', 'grid', T('תוספות', 'Add-ons')], ['usage', 'usage', T('שימוש', 'Usage')], ['bugs', 'bug', T('דיווח באגים', 'Bug reports')], ['updates', 'dl', T('עדכונים', 'Updates')]].filter(Boolean);
  const row = (title, sub, ctl) => h('div', { class: 'srow' }, h('div', { class: 'grow' }, h('div', {}, title), sub ? h('div', { class: 'tiny' }, sub) : null), ctl);
  const group = (title, ...rows) => [h('h4', { class: 'sgt' }, title), h('div', { class: 'sgroup' }, rows)];
  const pref = (k, d) => localStorage[k] ?? d;
  const setPref = (k, v) => { localStorage[k] = v; applyPrefs(); };
  const sel = (opts, val, onchange) => h('select', { class: 'dsel', onchange: (e) => onchange(e.target.value) }, opts.map(([k, l]) => h('option', { value: k, selected: String(k) === String(val) }, l)));
  // the one-time question about bug reports sits above every tab's own content (the Bug reports tab shows it itself)
  const content = h('div'), pane = h('div', { class: 'scontent' }, cat !== 'bugs' ? bugsAskCard() : null, content);
  const draw = {
    general: () => {
      const micSel = h('span', {}, sel([['', T('ברירת המחדל של המערכת', 'System default')]], '', () => {}));
      navigator.mediaDevices?.enumerateDevices?.().then((ds) => { const mics = ds.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default'); micSel.replaceChildren(sel([['', T('ברירת המחדל של המערכת', 'System default')], ...mics.map((d, i) => [d.deviceId, d.label || T('מיקרופון ', 'Microphone ') + (i + 1)])], pref('cbMic', ''), (v) => setPref('cbMic', v))); }).catch(() => {});
      const XI = window.WitUI?.images, imgHosts = h('div', {});
      const drawHosts = () => { const list = XI ? XI.hosts() : [];
        imgHosts.replaceChildren(list.length ? list.map((x) => h('div', { class: 'srow' }, h('div', { class: 'grow' }, h('bdi', { dir: 'ltr' }, x)), ibtn('x', T('הסר את ', 'Remove ') + x, () => { XI.setHosts(XI.hosts().filter((y) => y !== x)); drawHosts(); }))) : h('div', { class: 'srow muted small' }, T('הרשימה ריקה: כל תמונה חיצונית מחכה ללחיצה.', 'The list is empty: every external image waits for a press.')),
          list.length ? h('div', { class: 'srow' }, h('button', { class: 'btn sm', onclick: () => { XI.setHosts([]); drawHosts(); toast(T('הרשימה נוקתה', 'The list was cleared')); } }, icon('trash'), T('נקה את הרשימה', 'Clear the list'))) : null); };
      drawHosts();
      const zones = ['auto', 'Asia/Jerusalem', 'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Asia/Dubai', 'Asia/Tokyo', 'Australia/Sydney', 'UTC'];
      const ACC = [['theme', T('לפי ערכת הצבעים', 'The theme\'s colour')], ['bot', T('צבע הבוט', 'Bot colour')], ['#3b82f6', T('כחול', 'Blue')], ['#22c55e', T('ירוק', 'Green')], ['#8b5cf6', T('סגול', 'Purple')], ['#ec4899', T('ורוד', 'Pink')], ['#f5a524', T('ענבר', 'Amber')]];
      content.replaceChildren(h('h2', {}, T('כללי', 'General')),
        ...group(T('חשבון', 'Account'), row(h('b', {}, S.settings.userName || '—'), (S.settings.allowedLogins || []).join(', ') + ' · ' + T('זהות Tailscale', 'Tailscale identity'), h('input', { class: 'in', style: { width: '150px' }, placeholder: T('איך לקרוא לך', 'Your name'), value: S.settings.userName || '', onchange: (e) => saveS({ userName: e.target.value }) }))),
        h('div', { class: 'sgroup' }, row(T('אשף ההגדרה', 'Setup wizard'), T('הרשת, ספקי המודלים, המחשב של הבוטים והאפליקציות, שלב אחרי שלב. אפשר לחזור אליו בכל רגע.', "The network, model providers, the bots' computer and the apps, step by step. Open it again whenever you like."), h('a', { class: 'btn sm', href: '/setup' }, T('פתח', 'Open')))),
        ...group(T('מראה', 'Appearance'),
          row(T('ערכת צבעים', 'Colour theme'), T('הצבע של החלון ושל הבוטים. ענבר תמיד אומר "מחכה לך" ואדום תמיד "עצור".', 'The colour of the window and of the bots. Amber always means "waiting for you" and red always "stop".')),
          h('div', { class: 'themes' }, [...THEMES, ['system', 'לפי המערכת', 'System']].map(([id, he, en]) => h('button', { type: 'button', 'aria-pressed': String(themeChoice() === id), 'data-set': id, onclick: () => { setTheme(id); applyPrefs(); rerender(); } },
            h('span', { class: 'swatch' + (id === 'system' ? ' half' : '') }, h('i'), id === 'system' ? null : h('b'), h('i')), T(he, en)))),
          row(T('הדגשה', 'Accent'), T('צבע ההדגשה של החלון, אם רוצים אחר מזה של הערכה', 'The accent colour of the window, if you want another than the theme\'s'), sel(ACC, ACC.some((a) => a[0] === pref('cbAccent', 'theme')) ? pref('cbAccent', 'theme') : 'theme', (v) => setPref('cbAccent', v))),
          row(T('שפה', 'Language'), null, sel([['he', 'עברית'], ['en', 'English']], S.lang, (v) => { localStorage.cbLang = v; location.reload(); })),
          row(T('תצוגת מפתח', 'Developer view'), T('מציג בצ׳אט את הפרטים הטכניים של כל פעולה: פקודות, קלט ופלט גולמי. כבוי: רק מה נעשה ומה התוצאה.', 'Shows the technical details of every action in chat: commands, raw input and output. Off: only what was done and the result.'), sw(!!S.settings.devView, (v) => saveS({ devView: v }))),
          row(T('בדיקת איות בזמן ההקלדה', 'Spell check while typing'), null, sw(pref('cbSpell', '1') === '1', (v) => setPref('cbSpell', v ? '1' : '0'))),
          row(T('שליחה עם Ctrl+Enter', 'Send with Ctrl+Enter'), T('יש ללחוץ על Ctrl+Enter כדי לשלוח את ההודעה. Enter מתחיל שורה חדשה.', 'Press Ctrl+Enter to send. Enter starts a new line.'), sw(pref('cbSendKey', 'enter') === 'ctrl', (v) => setPref('cbSendKey', v ? 'ctrl' : 'enter')))),
        ...group(T('תמונות מאתרים אחרים', 'Images from other sites'),
          h('div', { class: 'srow plain' }, h('div', { class: 'tiny' }, T('תמונה בתשובה של בוט שמגיעה מאתר אחר לא נטענת מעצמה: מוצג שם האתר, והתמונה נטענת דרך השרת רק בלחיצה על "הצג תמונה". כאן האתרים שנבחר עבורם "תמיד להציג". הרשימה נשמרת בדפדפן הזה בלבד.', 'An image in a bot\'s answer that comes from another site does not load by itself: the site\'s name is shown, and the image is loaded through the server only when you press "Show image". These are the sites you chose "always show" for. The list is kept in this browser only.'))),
          imgHosts),
        ...group(T('מערכת', 'System'),
          row(T('מיקרופון', 'Microphone'), T('חל על הכתבה ושיחת קול במחשב', 'Used for dictation and voice chat on a computer'), micSel),
          row(T('שפת דיבור', 'Voice language'), null, sel([['he-IL', 'עברית'], ['en-US', 'English (US)'], ['en-GB', 'English (UK)'], ['ar-IL', 'العربية'], ['ru-RU', 'Русский']], S.settings.voiceLang, (v) => saveS({ voiceLang: v }))),
          row(T('בדיקת התראות', 'Test notifications'), null, h('button', { class: 'btn sm', onclick: () => post('/notify/test') }, T('שלח', 'Send')))),
        ...group('Bot', row(T('אזור זמן', 'Time zone'), T('לפיו הבוטים מבינים "היום", "מחר" ושעות של שגרות', 'How bots understand "today", "tomorrow" and routine times'), sel(zones.map((z) => [z, z === 'auto' ? T('אוטומטי', 'Automatic') + ' (Asia/Jerusalem)' : z]), S.settings.timezone || 'auto', (v) => saveS({ timezone: v })))),
        ...group(T('ייבוא', 'Import'), row(T('ייבוא זיכרון ל-WitBox', 'Import memory into WitBox'), T('העברת ההעדפות וההקשר שלך מעוזר בינה מלאכותית אחר אל המוח המשותף', 'Bring your preferences and context from another AI assistant into the shared Brain'), h('button', { class: 'btn sm', onclick: () => importDlg() }, T('התחלת ייבוא', 'Start import')))));
    },
    computer: () => {
      // Containers: every bot has a small computer of its own, so there is no machine to snapshot or to open as administrator; each one is reset by itself.
      const ownPcs = () => {
        const list = h('div', { class: 'sgroup' }, row(h('span', { class: 'muted' }, T('טוען…', 'Loading…'))));
        const resetDlg = (b) => {
          const run = async (wipeHome) => {
            if (wipeHome && !(await confirmDlg(T(`למחוק את כל הקבצים במחשב של ${b.name}? אי אפשר לשחזר אותם.`, `Erase all files on ${b.name}'s computer? They cannot be recovered.`), T('מחיקה ואיפוס', 'Erase and reset'), true))) return;
            close(); toast(T('מאפס…', 'Resetting…'));
            try { await post('/vm', { action: 'reset', botId: b.id, wipeHome }); toast(T('המחשב אופס', 'The computer was reset')); } catch (e) { toast(e.message, 5000); }
            load();
          };
          const close = modal(h('div', { class: 'sheet', style: { width: 'min(560px,100%)' } }, h('div', { class: 'body' }, h('p', { style: { margin: '6px 0 8px', fontSize: '16px' } }, T(`איפוס המחשב של ${b.name}`, `Reset ${b.name}'s computer`)),
            h('div', { class: 'small muted' }, T('המחשב חוזר למצב נקי: תוכנות שהותקנו והגדרות מערכת נמחקות. אפשר לשמור את הקבצים שבתיקיית הבית (כולל ההתחברויות בדפדפן) או למחוק גם אותם. התיקיות המשותפות עם השרת נשמרות תמיד. בוטים אחרים לא מושפעים.', 'The computer returns to a clean state: installed apps and system settings are removed. The files in its home folder (including browser sign-ins) can be kept or erased too. The folders shared with the server are always kept. Other bots are not affected.'))),
            h('div', { class: 'foot', style: { flexWrap: 'wrap' } }, h('button', { class: 'btn', onclick: () => close() }, T('ביטול', 'Cancel')), h('button', { class: 'btn danger', onclick: () => run(true) }, T('איפוס ומחיקת הקבצים', 'Reset and erase files')), h('button', { class: 'btn primary', onclick: () => run(false) }, T('איפוס, הקבצים נשמרים', 'Reset, keep files')))));
        };
        const load = () => api('/vm/bots').then((r) => {
          const by = new Map((r.bots || []).map((x) => [x.id, x]));
          list.replaceChildren(...(S.bots.length ? S.bots.map((b) => { const c = by.get(b.id);
            return row(h('b', {}, b.name), (!c ? T('עדיין לא נוצר — ייווצר בשימוש הראשון', 'Not created yet — made on first use') : c.state === 'running' ? T('פועל', 'Running') + (c.memMb != null ? ` · \u2066${c.memMb} MB RAM\u2069` : '') : T('כבוי', 'Off')) + (c?.stale ? ' · ' + T('גרסה קודמת, איפוס יעדכן אותו', 'older version, a reset updates it') : ''),
              h('span', { class: 'row' }, h('i', { class: 'sdot' + (c?.state === 'running' ? ' on' : '') }), h('button', { class: 'btn sm', disabled: !c, onclick: () => resetDlg(b) }, T('איפוס', 'Reset')))); }) : [row(h('span', { class: 'muted' }, '—'))]));
        }).catch((e) => list.replaceChildren(row(h('span', { class: 'muted' }, e.message))));
        load();
        return [...group(T('המחשבים של הבוטים', "The bots' computers"),
          row(h('b', {}, vm.os || 'Ubuntu'), vm.ready ? `${T('לכל בוט מחשב משלו', 'Each bot has its own computer')} · ${T('עד', 'up to')} \u2066${vm.memGb} GB RAM\u2069 ${T('לבוט', 'per bot')}` : h('span', { class: 'bad' }, vm.problem || ''), h('span', { class: 'pill ' + (vm.ready ? 'ok' : 'warn') }, vm.ready ? T('מוכן', 'Ready') : T('לא מוכן', 'Not ready'))),
          row(T('מחשבים קלים (קונטיינרים)', 'Lightweight computers (containers)'), T('בהתקנה הזו כל בוט מקבל מחשב קטן משלו, במקום מכונה וירטואלית אחת לכולם. הוא קל יותר ונדלק תוך שניות, אבל הבידוד שלו חלש יותר: המחשבים האלה חולקים את ליבת מערכת ההפעלה של השרת.', "In this install each bot gets a small computer of its own, instead of one virtual machine for all. It is lighter and starts in seconds, but less isolated: these computers share the kernel of the server's operating system."), null)),
          h('h4', { class: 'sgt' }, T('לפי בוט', 'By bot')), list,
          ...group(T('כל המחשבים', 'All computers'),
            row(T('עדכון המחשבים של הבוטים', "Update the bots' computers"), T('בונה מחדש את המערכת והתוכנות. לוקח כמה דקות ותגיע התראה בסיום. כל בוט מקבל את העדכון כשמאפסים את המחשב שלו.', 'Rebuilds the system and apps. Takes a few minutes; you get a notification when done. Each bot gets the update when its computer is reset.'), h('button', { class: 'btn sm', onclick: async () => { await post('/vm', { action: 'update' }); toast(T('העדכון התחיל', 'Update started')); } }, T('עדכון', 'Update'))),
            row(T('כיבוי כל המחשבים', 'Turn all computers off'), T('מפנה זיכרון בשרת. קבצים ותוכנות נשמרים, וכל מחשב נדלק שוב לבד כשהבוט שלו צריך אותו.', "Frees the server's memory. Files and apps are kept, and each computer turns on again by itself when its bot needs it."), h('button', { class: 'btn sm', onclick: async () => { if (await confirmDlg(T('לכבות את המחשבים של כל הבוטים? מה שרץ בהם עכשיו ייעצר.', "Turn off every bot's computer? Whatever is running on them stops."))) { await post('/vm', { action: 'shutdown' }); toast(T('המחשבים כובו', 'The computers are off')); load(); } } }, T('כיבוי', 'Turn off'))))];
      };
      const local = h('div', { class: 'sgroup' }, row(T('ביצוע במכשיר הזה', 'Run on this device'), T('אילו בוטים רשאים לפתוח קבצים ולהריץ משימות במכשיר הזה — נקבע מתוך האפליקציה במכשיר עצמו', 'Which bots may act on this device — set from the app on the device itself'), h('button', { class: 'btn sm', onclick: () => go('#/devices') }, T('ניהול', 'Manage'))));
      content.replaceChildren(h('h2', {}, T('מחשב', 'Computer')), local,
        ...group(T('ניהול מכשירים', 'Devices'), S.devices.length ? S.devices.map((d) => row(h('b', {}, d.name), d.platform + ' · ' + (d.online ? T('מחובר עכשיו', 'connected now') : T('נפתח לאחרונה ', 'last opened ') + fmtTime(d.lastSeen)), h('span', { class: 'row' }, h('i', { class: 'sdot' + (d.online ? ' on' : '') }), ibtn('trash', T('שכח', 'Forget'), async () => { await del('/devices/' + d.id); S.devices = S.devices.filter((x) => x.id !== d.id); draw.computer(); })))) : row(h('span', { class: 'muted' }, T('עדיין אין מכשירים עם האפליקציה.', 'No devices with the app yet.')))),
        ...(vm.backend === 'containers' ? ownPcs() : group(T('המחשב של הבוטים', "The bots' computer"),
          row(h('b', {}, vm.os || 'Ubuntu'), `${vm.cpus || 6} ${T('ליבות', 'cores')} · ${vm.memGb || 16} GB RAM · ${T('לכל בוט משתמש ושולחן עבודה משלו', 'each bot has its own user and desktop')}`, vm.ready ? h('span', { class: 'pill ok' }, T('פועל', 'Running')) : vm.running ? h('span', { class: 'pill warn' }, T('עולה…', 'Booting…')) : h('button', { class: 'btn sm', onclick: async () => { await post('/vm', { action: 'start' }); toast(T('המכונה מופעלת…', 'Starting…')); } }, T('הפעל', 'Start'))),
          vm.restartToApply ? row(h('span', { class: 'bad' }, T('תיקון אבטחה מחכה להפעלה מחדש', 'A security fix waits for a restart')), T('הקונסולה של המחשב של הבוטים עוד פתוחה בפורט מקומי שבוטים יכולים להגיע אליו. היא תיסגר בהפעלה מחדש הבאה של המחשב (כאן למטה), כשנוח לכם.', 'The bots\' computer still has its console on a local port that bots can reach. It closes at the computer\'s next restart (below), whenever it suits you.'), null) : null,
          row(T('פתיחה כמנהל', 'Open as administrator'), T('שולחן עבודה עם הרשאות מנהל, להתקנת תוכנות לכל הבוטים', 'A desktop with admin rights, to install apps for all bots'), h('button', { class: 'btn sm', onclick: () => openComputer('admin', { takeover: true }) }, T('פתח', 'Open'))),
          row(T('עדכון המחשב של הבוטים', "Update the bots' computer"), T('מעדכן את מערכת ההפעלה והתוכנות. הקבצים ופרטי ההתחברות נשמרים. תגיע התראה בסיום.', 'Updates the OS and apps. Files and sign-ins are kept. You get a notification when done.'), h('button', { class: 'btn sm', onclick: async () => { await post('/vm', { action: 'update' }); toast(T('העדכון התחיל', 'Update started')); } }, T('עדכון', 'Update'))),
          row(T('הפעלה מחדש', 'Restart'), T('כל הבוטים ינותקו לרגע', 'All bots disconnect briefly'), h('button', { class: 'btn sm', onclick: async () => { if (await confirmDlg(T('להפעיל מחדש את המחשב המשותף?', 'Restart the shared computer?'))) { await post('/vm', { action: 'restart' }); toast(T('מפעיל מחדש…', 'Restarting…')); } } }, T('הפעל מחדש', 'Restart'))),
          row(T('הפעלה מחדש', 'Restart'), T('מכבה ומדליק את המחשב של הבוטים. שולחנות העבודה ייסגרו וייפתחו מחדש לפי הצורך.', "Turns the bots' computer off and on. Desktops close and reopen as needed."), h('button', { class: 'btn sm', onclick: async () => { if (await confirmDlg(T('להפעיל מחדש את המחשב המשותף?', 'Restart the shared computer?'))) { await post('/vm', { action: 'restart' }); toast(T('מפעיל מחדש…', 'Restarting…')); } } }, T('הפעל מחדש', 'Restart'))),
          row(T('שמירת תמונת מצב', 'Save a snapshot'), T('שומר את המצב הנוכחי כנקודת חזרה לאיפוס. המחשב יכבה ויעלה מחדש.', 'Saves the current state as the reset point. The computer restarts.'), h('button', { class: 'btn sm', onclick: async () => { if (await confirmDlg(T('לשמור תמונת מצב? המחשב המשותף יופעל מחדש.', 'Save a snapshot? The shared computer restarts.'))) { await post('/vm', { action: 'snapshot' }); toast(T('שומר…', 'Saving…')); } } }, T('שמור', 'Save'))),
          row(T('איפוס המחשב של הבוטים', "Reset the bots' computer"), T('חוזר לתמונת המצב האחרונה שנשמרה. שינויים מאז — קבצים, התקנות והתחברויות — יאבדו.', 'Returns to the last saved snapshot. Changes since — files, installs, sign-ins — are lost.'), h('button', { class: 'btn sm reset', onclick: async () => { if (await confirmDlg(T('לאפס את המחשב של הבוטים לתמונת המצב האחרונה? כל מה שנעשה מאז יימחק.', "Reset the bots' computer to the last snapshot? Everything since is erased."), T('איפוס', 'Reset'), true)) { await post('/vm', { action: 'reset' }); toast(T('מאפס…', 'Resetting…')); } } }, T('איפוס', 'Reset'))))));
    },
    permissions: () => {
      const rules = (key, title, sub) => { const list = S.settings[key] || []; return [h('div', { class: 'srow plain' }, h('div', { class: 'grow' }, h('div', {}, title), h('div', { class: 'tiny' }, sub)), h('button', { class: 'btn sm', onclick: async () => { const r = await promptDlg(T('כלל חדש (בשפה חופשית)', 'New rule (plain language)'), '', T('הוסף', 'Add')); if (r) { await saveS({ [key]: [...list, r] }); draw.permissions(); } } }, T('הוספת כלל', 'Add rule'))),
        ...list.map((r, i) => h('div', { class: 'sgroup' }, row(h('span', { dir: 'auto' }, r), null, ibtn('trash', T('מחק', 'Delete'), async () => { await saveS({ [key]: list.filter((_, j) => j !== i) }); draw.permissions(); }))))]; };
      content.replaceChildren(h('h2', {}, T('הרשאות', 'Permissions')),
        h('div', { class: 'sgroup' }, row(T('אישורים', 'Approvals'), T('"לפי הגדרות הבוט": כל בוט פועל לפי ההרשאות שלו. "לשאול על כל פעולה": כל כתיבה בקונקטור, שימוש בכספת ושליטה במכשיר מחכים לאישור שלך, גם אם לבוט מוגדר "תמיד". לא חל על המחשב של הבוט עצמו.', '"Per bot": each bot follows its own permissions. "Ask for everything": every connector write, vault use and device control waits for your approval, even when the bot is set to "always". Does not apply to the bot\'s own computer.'), sel([['auto', T('לפי הגדרות הבוט', 'Per bot settings')], ['strict', T('לשאול על כל פעולה', 'Ask for everything')]], S.settings.approvalMode || 'auto', (v) => saveS({ approvalMode: v })))),
        ...rules('askRules', T('לשאול תמיד', 'Always ask'), T('לעצור ולשאול כשפעולה תואמת את הכללים האלה', 'Stop and ask when an action matches these rules')),
        ...rules('allowRules', T('לאפשר בלי לשאול', 'Allow without asking'), T('להמשיך אוטומטית כשפעולה תואמת את הכללים האלה', 'Continue automatically when an action matches these rules')),
        h('p', { class: 'tiny', style: { marginTop: '14px' } }, T('הכללים חלים על כל הבוטים. הרשאות לבוט בודד: הגדרות הבוט › הרשאות.', 'Rules apply to all bots. Per-bot permissions: bot settings → Permissions.')));
    },
    vault: () => vaultView(content),
    bugs: () => bugsView(content),
    mypc: () => mypcSettings(content),
    mesh: () => meshSettings(content),
    providers: () => providersView(content),
    models: () => content.replaceChildren(h('h2', {}, T('מודלים', 'Models')),
      h('div', { class: 'sgroup' }, row(T('החיבור ל-Claude ולספקים אחרים', 'The Claude sign-in and other providers'), T('ההתחברות ל-Claude, מפתחות API ומודלים מקומיים עברו למסך "ספקים".', 'The Claude sign-in, API keys and local models moved to the "Providers" screen.'), h('button', { class: 'btn sm', onclick: () => go('#/settings/providers') }, T('פתח', 'Open')))),
      ...group(T('מודלים מותרים במצב אוטומטי', 'Models allowed in auto mode'), h('div', { class: 'srow plain' }, h('div', { class: 'grow' }, h('div', { class: 'tiny', style: { marginBottom: '4px' } }, T('בוט במצב אוטומטי בוחר את המודל שמתאים למשימה: חזק מספיק לקושי שלה, והטוב ביותר בסוג העבודה (קוד, עיצוב, כתיבה…). כאן מסמנים אילו מודלים של Claude מותרים.', 'A bot in auto mode picks the model that suits the task: strong enough for how hard it is, and the best at that kind of work (code, design, writing…). Here you tick which Claude models are allowed.')), autoBox))),
      ...group(T('בחירה אוטומטית מכל החשבונות', 'Automatic choice from every account'), h('div', { class: 'srow' }, h('div', { class: 'grow' }, h('div', {}, T('להשתמש במודלים של כל החשבונות המחוברים', 'Use the models of every connected account')), h('div', { class: 'tiny' }, T('כל מודל שהשארתם פעיל בחיבור שלו ויכול להפעיל את הכלים של הבוט. בקשה שצריכה את החשבונות המחוברים שלכם (מייל, יומן) נשארת אצל מודל שמגיע אליהם.', 'Every model you left switched on in its connection that can use the bot\'s tools. A request that needs your connected accounts (mail, calendar) stays with a model that reaches them.'))), allSw),
        h('div', { class: 'srow plain' }, h('div', { class: 'grow' }, h('div', { class: 'tiny', style: { marginBottom: '6px' } }, T('דירוג היכולות של כל מודל (1 עד 5; רמה 1 עד 4). הדירוג ההתחלתי מבוסס על משפחת המודל ועל התיאור שהספק נותן לו. אפשר לשנות כל מספר.', 'What each model is good at (1 to 5; level 1 to 4). The starting numbers come from the model\'s family and from its provider\'s own description. Any number can be changed.')), skillBox))),
      ...group(T('מודל לבנייה וללמידה', 'Model for building and learning'), h('div', { class: 'srow plain' }, h('div', { class: 'grow' }, h('div', { class: 'tiny', style: { marginBottom: '6px' } }, T('המודל הזה, בחשיבה עמוקה, כותב לבוטים את הכלים (קוד), הסקילים והזיכרון. הוא רץ לעיתים רחוקות, וכל ריצה אחריו נעשית זולה ומהירה יותר, ולכן כדאי לבחור מודל חזק.', 'This model, thinking deeply, writes the bots\' tools (code), skills and memory. It runs rarely and makes every later run cheaper and faster, so pick a strong one.')), modelBtn({ value: S.settings.builderModel || 'claude-opus-5-5', title: T('מודל לבנייה וללמידה', 'Model for building and learning'), only: (m) => !m.id.startsWith('local:'), onpick: async (v) => { await saveS({ builderModel: v }); } })))),
      ...(PV.ok === false || (S.settings.localModels || []).length ? group(T('מודלים מקומיים', 'Local models'), h('div', { class: 'srow plain' }, h('div', { class: 'grow' }, h('div', { class: 'tiny', style: { marginBottom: '4px' } }, T('חיבור מודל שרץ מקומית (Ollama, LM Studio, llama.cpp…) עם API תואם Anthropic.', 'Connect a locally running model with an Anthropic-compatible API.')), localBox))) : [])),
    addons: () => {
      // Add-on packages: each one describes its own settings (fields), status lines and actions; this screen only draws them.
      const L = (o, k) => T(o[k], o[k + 'En'] || o[k]) || '';
      const send = async (id, body) => (await patch('/addons/' + id, body)).addons;
      const result = (r) => {
        if (!r || (!r.text && !r.url && !r.code)) return;
        const close = modal(h('div', { class: 'sheet', style: { width: 'min(460px,100%)' } }, h('div', { class: 'body' }, r.title ? h('h3', { style: { marginTop: 0 } }, r.title) : null, h('p', { dir: 'auto', style: { whiteSpace: 'pre-wrap', margin: '6px 0' } }, r.text || ''),
          r.url ? h('p', {}, h('a', { href: r.url, target: '_blank', rel: 'noopener noreferrer', dir: 'ltr' }, r.url)) : null, r.code ? h('div', { class: 'acode', dir: 'ltr' }, r.code) : null),
          h('div', { class: 'foot' }, h('button', { class: 'btn primary', onclick: () => { close(); load(); } }, T('סגירה', 'Close')))));
      };
      const control = (a, f) => {
        if (f.type === 'toggle') return sw(!!f.value, (v) => send(a.id, { settings: { [f.key]: v } }));
        if (f.type === 'select') return sel((f.options || []).map(([k, he, en]) => [k, T(he, en || he)]), f.value, (v) => send(a.id, { settings: { [f.key]: v } }));
        if (f.type === 'secret') return h('span', { class: 'row' }, h('input', { class: 'in', type: 'password', autocomplete: 'off', dir: 'ltr', style: { width: '170px' }, placeholder: f.set ? '••••••••' : T('הדבקה כאן', 'Paste here'), onchange: async (e) => { if (e.target.value.trim()) { render(await send(a.id, { secrets: { [f.key]: e.target.value } })); toast(T('נשמר', 'Saved')); } } }),
          f.set ? ibtn('trash', T('מחיקת המפתח', 'Delete the key'), async () => { if (await confirmDlg(T('למחוק את המפתח מהשרת?', 'Delete the key from the server?'), T('מחיקה', 'Delete'), true)) render(await send(a.id, { secrets: { [f.key]: '' } })); }) : null);
        return h('input', { class: 'in', dir: 'ltr', style: { width: '210px' }, value: f.value ?? '', onchange: (e) => send(a.id, { settings: { [f.key]: e.target.value } }) });
      };
      const fieldRow = (a, f) => {
        const need = f.needs && !a.fields.find((x) => x.key === f.needs)?.set ? a.fields.find((x) => x.key === f.needs) : null;
        return row(h('span', {}, L(f, 'label'), f.type === 'secret' ? h('span', { class: 'pill ' + (f.set ? 'ok' : 'warn'), style: { marginInlineStart: '8px' } }, f.set ? T('מוגדר', 'set') : T('לא מוגדר', 'not set')) : null, need ? h('span', { class: 'pill warn', style: { marginInlineStart: '8px' } }, T('דורש ', 'needs ') + L(need, 'label')) : null), L(f, 'hint') || null, control(a, f));
      };
      const card = (a) => {
        const head = h('div', { class: 'sgroup' }, row(h('b', {}, L(a, 'name'), a.version ? h('span', { class: 'tiny', style: { marginInlineStart: '8px', fontWeight: 400 } }, a.version) : null), L(a, 'description'), sw(a.enabled, async (v) => render(await send(a.id, { enabled: v })))));
        if (!a.enabled) return [head];
        const out = [head];
        if (a.status?.lines?.length) out.push(h('div', { class: 'sgroup' }, a.status.lines.map((l) => row(l.label, null, h('span', { class: 'pill ' + (l.ok ? 'ok' : 'warn') }, l.text))),
          a.actions.length ? h('div', { class: 'srow', style: { flexWrap: 'wrap', gap: '8px' } }, a.actions.map((x) => h('button', { class: 'btn sm', onclick: async (e) => { e.target.disabled = true; try { result(await post(`/addons/${a.id}/action/${x.name}`)); } catch (err) { toast(String(err.message)); } e.target.disabled = false; } }, L(x, 'label')))) : null));
        const groups = [...new Set(a.fields.map((f) => f.group || ''))];
        for (const g of groups) {
          const fs = a.fields.filter((f) => (f.group || '') === g), main = fs.filter((f) => !f.advanced), adv = fs.filter((f) => f.advanced);
          const meta = (a.groups || []).find((x) => x.id === g);
          out.push(h('h4', { class: 'sgt' }, meta ? L(meta, 'title') : L(a, 'name')), h('div', { class: 'sgroup' }, main.map((f) => fieldRow(a, f)),
            adv.length ? h('details', { class: 'adv' }, h('summary', {}, T('מתקדם', 'Advanced')), adv.map((f) => fieldRow(a, f))) : null));
        }
        // a WitBox connector: one sign-in for every bot, and here what each bot may do with it
        if (a.connector) {
          const LV = [['none', T('בלי גישה', 'No access')], ['read', T('קריאה בלבד', 'Read only')], ['ask', T('קריאה וכתיבה, עם אישור לפני כתיבה', 'Read and write, asking before a write')], ['write', T('קריאה וכתיבה', 'Read and write')]];
          const cur = (b) => (b.level === 'write' ? (b.ask ? 'ask' : 'write') : b.level);
          out.push(h('h4', { class: 'sgt' }, T('הרשאות לפי בוט', 'Permissions per bot')), h('div', { class: 'sgroup' },
            (a.connector.bots || []).map((b) => row(b.name, null, sel(LV, cur(b), async (v) => { try { render((await post(`/addons/${a.id}/perm`, { botId: b.id, level: v === 'ask' ? 'write' : v, ask: v !== 'write' })).addons); } catch (e) { toast(String(e.message || e)); } })))),
            h('p', { class: 'tiny' }, T('ההתחברות היא אחת לכל הבוטים, והאסימון נשאר בשרת: בוט מקבל רק את התשובות. פעולות שמשנות משהו: ', 'One sign-in serves every bot, and the token stays on the server: a bot gets only the answers. Commands that change something: ') + (a.connector.commands.filter((c) => c.mode === 'write').map((c) => c.name).join(', ') || '—')));
        }
        return out;
      };
      const render = (list) => content.replaceChildren(h('h2', {}, T('תוספות', 'Add-ons')),
        h('p', { class: 'tiny', style: { margin: '-6px 4px 14px' } }, T('חבילות שמוסיפות יכולות לשרת ולבוטים. כל חבילה כבויה עד שמפעילים אותה, והמפתחות שלה נשמרים מוצפנים בשרת בלבד.', 'Packages that add capabilities to the server and the bots. Each one is off until you switch it on, and its keys are stored encrypted on the server only.')),
        ...(list.length ? list.filter((a) => !a.connector).flatMap(card) : [h('div', { class: 'muted' }, T('אין חבילות מותקנות.', 'No packages installed.'))]),
        ...(list.some((a) => a.connector) ? [h('h3', { style: { margin: '26px 4px 4px' } }, T('קונקטורים של WitBox', 'WitBox connectors')),
          h('p', { class: 'tiny', style: { margin: '0 4px 14px' } }, T('שירותים שכל בוט יכול להשתמש בהם, בכל מודל. מפעילים קונקטור, מדביקים את אסימון הגישה של השירות פעם אחת, וקובעים מה כל בוט רשאי לעשות בו.', 'Services every bot can use, on any model. Switch a connector on, paste the service\'s access token once, and set what each bot may do with it.')),
          ...list.filter((a) => a.connector).flatMap(card)] : []));
      const load = () => api('/addons').then((r) => render(r.addons)).catch((e) => content.replaceChildren(String(e.message)));
      if (!content.querySelector('.sgroup')) content.replaceChildren(h('h2', {}, T('תוספות', 'Add-ons')));
      load();
    },
    connectors: () => {
      const ownList = h('div', { class: 'card' }, h('span', { class: 'muted small' }, '…'));
      const HEALTH = { ok: ['ok', T('תקין', 'Working')], signin: ['warn', T('נדרשת כניסה', 'Sign-in needed')], changed: ['bad', T('האתר השתנה', 'The site changed')], error: ['bad', T('שגיאה', 'Error')] };
      const AUTH = { oauth: T('הרשאה בחשבון (OAuth)', 'Account consent (OAuth)'), browser: T('כניסה בדפדפן של הבוט', "Sign-in in the bot's browser"), token: T('מפתח גישה', 'Access token'), none: T('ללא כניסה', 'No sign-in') };
      const load = () => api('/connectors/own').then((r) => ownList.replaceChildren(
        ...(r.connectors.length ? r.connectors.map((c) => h('div', { class: 'connrow' },
          h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('b', { dir: 'auto' }, c.title), h('div', { class: 'tiny', dir: 'auto' }, [c.domains.join(', '), AUTH[c.auth], c.byName ? T('נבנה על ידי ', 'Built by ') + c.byName : '', c.updated ? fmtTime(c.updated) : ''].filter(Boolean).join(' · '))),
            ibtn('trash', T('הסר', 'Remove'), async () => { if (await confirmDlg(T(`להסיר את הקונקטור של ${c.title}? הקוד שלו יימחק מכל הבוטים.`, `Remove the ${c.title} connector? Its code is removed for every bot.`))) { await del('/connectors/own/' + encodeURIComponent(c.name)); load(); } })),
          h('div', { class: 'conncmds' }, ...c.commands.map((x) => h('span', { class: 'tag' + (x.mode === 'write' ? ' w' : ''), title: x.summary + (x.mode === 'write' ? ' · ' + T('כותב', 'writes') : '') }, x.name))),
          ...Object.entries(c.health).map(([botId, hl]) => h('div', { class: 'row wrap', style: { marginTop: '8px' } }, h('div', { class: 'grow small' }, h('span', { dir: 'auto' }, hl.bot), ' ', h('span', { class: 'pill ' + (HEALTH[hl.s] || HEALTH.error)[0] }, (HEALTH[hl.s] || HEALTH.error)[1]), h('div', { class: 'tiny', dir: 'auto' }, [hl.test ? T('בדיקה עצמית אחרונה: ', 'Last self-test: ') + fmtTime(hl.test.t) : T('עוד לא נבדק', 'Not tested yet'), hl.s !== 'ok' ? hl.msg : ''].filter(Boolean).join(' · '))),
            h('button', { class: 'btn sm', onclick: async (e) => { e.target.disabled = true; try { await post('/connectors/own/' + encodeURIComponent(c.name) + '/selftest', { botId }); } catch (er) { toast(er.message); } load(); } }, T('בדוק עכשיו', 'Test now'))))))
          : [h('div', { class: 'muted small' }, T('עוד אין. כשבוט עושה את אותה עבודה באתר בפעם השנייה, הוא בונה לה קונקטור. אפשר גם לבקש ממנו: "בנה קונקטור ל…".', 'None yet. When a bot does the same job on a site a second time, it builds a connector for it. You can also ask: "build a connector for…".'))]),
        ...r.shipped.filter((x) => !x.installed).map((x) => h('div', { class: 'connrow row wrap' }, h('div', { class: 'grow' }, h('b', {}, x.title), h('div', { class: 'tiny' }, T('מגיע עם WitBox', 'Comes with WitBox') + ' · ' + AUTH[x.auth])), h('button', { class: 'btn sm', onclick: async () => { try { await post('/connectors/shipped/' + x.id); toast(T('הותקן', 'Installed')); } catch (e) { toast(e.message); } load(); } }, T('התקן', 'Install'))))
      )).catch((e) => ownList.replaceChildren(String(e.message)));
      load();
      content.replaceChildren(h('h2', {}, T('קונקטורים', 'Connectors')),
        h('h3', {}, T('קונקטורים שהבוטים בנו', 'Connectors the bots built')), h('p', { class: 'tiny' }, T('תוכנה קטנה לכל שירות, שרצה במחשב של הבוט ועובדת עם כל ספק מודלים. הקוד משותף לכל הבוטים; הכניסה לחשבון נשארת במחשב של כל בוט. ההרשאות של כל בוט: הגדרות הבוט › הרשאות.', "One small program per service, running on the bot's computer; works with every model provider. The code is shared by all bots; the sign-in stays on each bot's own computer. Per-bot access: bot settings → Permissions.")), ownList,
        h('h3', { style: { marginTop: '22px' } }, T('קונקטורים של חשבון Claude', 'Connectors of the Claude account')), S.claude?.connectors ? connBox : h('p', { class: 'muted small' }, T('הקונקטורים של חשבון Claude זמינים רק כש-Claude מחובר בהתחברות רגילה לחשבון claude.ai. פרטים בהגדרות › ספקים.', 'The connectors of the Claude account are available only when Claude is connected with a regular claude.ai sign-in. See Settings → Providers.')));
    },
    usage: () => { drawRoutines(); content.replaceChildren(h('h2', {}, T('שימוש', 'Usage')), usageBox, h('p', { class: 'tiny' }, T('WitBox עצמו לא גובה דבר. השימוש נספר אצל מי שמריץ את המודל: במנוי (Claude, ChatGPT ואחרים) הוא חלק מהמכסה של המנוי, במפתח API הספק מחייב לפי שימוש, ומודל מקומי רץ אצלך בלי תשלום.', 'WitBox itself charges nothing. Usage is counted by whoever runs the model: on a subscription (Claude, ChatGPT and others) it comes out of the subscription\'s quota, with an API key the provider bills per use, and a local model runs on your own machine at no charge.')), h('h3', {}, T('כמה עולה כל שגרה', 'What each routine costs')), h('p', { class: 'tiny' }, T('המדידה מתחילה מגרסה 1.7. שגרה עם בדיקה מקדימה בקוד מעירה מודל רק כשיש משהו חדש.', 'Measured from version 1.7 on. A routine with a coded pre-check wakes a model only when something is new.')), routBox); },
    devices: () => {
      const box = h('div', { class: 'sgroup' }, row('…'));
      const OS = { android: 'Android', windows: 'Windows', linux: 'Linux', macOS: 'macOS', iOS: 'iOS' };
      const draw = (r) => {
        const rows = r.devices.map((d) => {
          const facts = [OS[d.os] || d.os, d.app ? 'WitBox ' + d.app : null, d.ip,
            d.blocked || d.server ? null : d.open ? T('WitBox פתוח עכשיו', 'WitBox is open now') : d.lastUsed ? T('השתמש ב-WitBox ', 'Used WitBox ') + fmtTime(d.lastUsed) : T('עוד לא השתמש ב-WitBox', 'Has not used WitBox yet'),
            d.server || d.online || d.name === d.ip ? null : T('לא מחובר לרשת', 'Off the network')].filter(Boolean).join(' · ');
          const tags = [d.server ? h('span', { class: 'pill acc' }, T('השרת', 'Server')) : null, d.me ? h('span', { class: 'pill' }, T('המכשיר הזה', 'This device')) : null, d.blocked ? h('span', { class: 'pill warn' }, T('מנותק', 'Disconnected')) : d.online && !d.server ? h('span', { class: 'pill ok' }, T('מחובר', 'Connected')) : null];
          const set = async (on) => {
            if (on && !await confirmDlg(d.me ? T('זה המכשיר שאתם משתמשים בו עכשיו. אחרי הניתוק WitBox ייסגר בו, ואפשר יהיה לחבר אותו מחדש רק ממכשיר אחר או מהשרת. לנתק?', 'This is the device you are using now. After disconnecting, WitBox closes on it, and it can be connected again only from another device or from the server. Disconnect?') : T(`לנתק את ${d.name} מ-WitBox? המכשיר לא יוכל לפתוח את WitBox עד שתחברו אותו מחדש מכאן.`, `Disconnect ${d.name} from WitBox? The device cannot open WitBox until you connect it again from here.`), T('נתק', 'Disconnect'))) return;
            try { draw(await post('/access', { ip: d.ip, blocked: on })); } catch (e) { toast(String(e.message || e)); }
          };
          return row([h('b', { dir: 'auto' }, d.name), ' ', ...tags.filter(Boolean)], facts, d.server ? null : d.blocked ? h('button', { class: 'btn sm', onclick: () => set(false) }, T('חבר מחדש', 'Connect again')) : h('button', { class: 'btn sm danger', onclick: () => set(true) }, T('נתק', 'Disconnect')));
        });
        box.replaceChildren(...(rows.length ? rows : [row(T('אין מכשירים להצגה.', 'No devices to show.'))]));
        if (r.local) drawLocal(r.local);
        note.textContent = r.tailnet ? T('כל המכשירים שלכם ברשת ה-Tailscale. מכשיר מנותק לא יכול לפתוח את WitBox; הוא נשאר ברשת ה-Tailscale עצמה, ומשם מסירים אותו בלוח הבקרה של Tailscale.', 'All your devices on the Tailscale network. A disconnected device cannot open WitBox; it stays on the Tailscale network itself, and is removed from there in the Tailscale admin console.') : T('מוצגים המכשירים שהשתמשו ב-WitBox. מכשיר מנותק לא יכול לפתוח את WitBox.', 'The devices that have used WitBox are shown. A disconnected device cannot open WitBox.');
      };
      const note = h('p', { class: 'tiny' });
      // browsers and programs on the server machine itself: each is approved once, by the code it shows
      const localBox = h('div', { class: 'sgroup' }), localWrap = h('div', { style: { marginTop: '18px', display: 'none' } });
      const drawLocal = (l) => {
        localWrap.style.display = l.on ? '' : 'none';
        const code = h('input', { class: 'in', dir: 'ltr', maxlength: 12, autocomplete: 'off', autocapitalize: 'characters', spellcheck: false, placeholder: 'ABC 234', 'aria-label': T('קוד האישור', 'Approval code'), style: { width: '9em', textTransform: 'uppercase', letterSpacing: '.08em' } });
        const go = async () => { if (!code.value.trim()) return; try { drawLocal(await post('/access/local', { code: code.value })); toast(T('אושר', 'Approved')); } catch (e) { toast(String(e.message || e), 5000); } };
        code.onkeydown = (e) => { if (e.key === 'Enter') go(); };
        const KIND = (a) => (a.how === 'program' ? T('תוכנה', 'Program') : T('דפדפן', 'Browser'));
        localBox.replaceChildren(
          row(T('אישור חדש', 'A new approval'), l.waiting ? T('יש בקשה שמחכה. מקלידים את הקוד שמוצג במכונת השרת.', 'A request is waiting. Type the code shown on the server machine.') : T('מקלידים את הקוד שמוצג במכונת השרת.', 'Type the code shown on the server machine.'), h('span', { class: 'row', style: { gap: '6px' } }, code, h('button', { class: 'btn sm', onclick: go }, T('אשר', 'Approve')))),
          ...l.approved.map((a) => row([h('b', { dir: 'auto' }, a.label || KIND(a)), ' ', h('span', { class: 'pill' }, KIND(a))], T('אושר ', 'Approved ') + fmtTime(a.at) + (a.last ? ' · ' + T('שימוש אחרון ', 'Last used ') + fmtTime(a.last) : ''),
            h('button', { class: 'btn sm danger', onclick: async () => { if (!await confirmDlg(T('לבטל את האישור? הדפדפן או התוכנה יצטרכו אישור חדש.', 'Take the approval back? The browser or program will need a new approval.'), T('בטל אישור', 'Take back'))) return; try { drawLocal(await del('/access/local/' + a.id)); } catch (e) { toast(String(e.message || e)); } } }, T('בטל אישור', 'Take back')))));
      };
      localWrap.append(h('h3', {}, T('ממכונת השרת עצמה', 'From the server machine itself')),
        h('p', { class: 'muted small' }, T('דפדפן או תוכנה שרצים על המחשב שעליו WitBox מותקן מאשרים פעם אחת, כדי שתוכנה אחרת על אותו מחשב לא תוכל להיכנס בשמך. אפשר לאשר גם בטרמינל של השרת: witbox allow ואז הקוד.', 'A browser or a program that runs on the computer WitBox is installed on is approved once, so that no other program on that computer can enter in your name. It can also be approved in a terminal on the server: witbox allow and the code.')), localBox);
      api('/access').then(draw).catch((e) => box.replaceChildren(row(String(e.message || e))));
      content.replaceChildren(h('h2', {}, T('מכשירים', 'Devices')),
        h('p', { class: 'muted small' }, T('המכשירים שיכולים להגיע ל-WitBox. אפשר לנתק כל מכשיר חוץ מהשרת.', 'The devices that can reach WitBox. Any device except the server can be disconnected.')),
        box, note, localWrap,
        h('div', { class: 'sgroup', style: { marginTop: '14px' } }, row(T('שעון', 'Watch'), T('כל מה שקשור לשעון, כולל פני השעון, הכרטיסים והעדכון, נמצא במסך "שעון".', 'Everything about the watch, including the watch face, the tiles and its update, is on the "Watch" screen.'), h('button', { class: 'btn sm', onclick: () => go('#/settings/watch') }, T('פתח', 'Open')))));
    },
    // Everything about the watch, on every interface. The settings live on the server (the watch gets them with its view,
    // through the phone or over its own connection); what needs the watch next to it (install, update now, connect) is
    // offered in the phone app, and elsewhere the page shows what the phone last saw of the watch.
    watch: () => {
      const watchBox = h('div');
      const drawWatch = () => watchBox.replaceChildren(...(native.platform === 'android' && Upd.U.watch?.connected ? [h('h4', { class: 'sgt' }, T('השעון של הטלפון הזה', 'This phone\'s watch')), watchCard(drawWatch)] : []));
      drawWatch();
      if (native.platform === 'android') native.call('getWatchInfo').then((r) => { if (!r.error) { Upd.U.watch = r; drawWatch(); drawSeen(null); Upd.reportWatch(); } });
      // what the watch shows: the elements a bot keeps there for the owner, and which dashboard widgets appear
      const onWatch = h('div', { class: 'sgroup' }, row('…'));
      const drawOnWatch = () => api('/watch').then((r) => onWatch.replaceChildren(
        ...r.elements.map((e) => row([h('b', { dir: 'auto' }, e.label), ' · ', h('span', { dir: 'auto' }, e.value + (e.max ? ' / ' + e.max : ''))], [e.bot, e.refresh_minutes ? T(`מתרענן כל ${e.refresh_minutes} דק׳`, `refreshed every ${e.refresh_minutes} min`) : null].filter(Boolean).join(' · '), ibtn('trash', T('הסר מהשעון', 'Remove from the watch'), async () => { await del('/watch/elements/' + e.id); drawOnWatch(); }))),
        ...r.widgets.map((w) => row(h('span', { dir: 'auto' }, w.title), T('וידג׳ט בדשבורד', 'Dashboard widget'), sw(w.watch, async (on) => { await patch('/dashboard/widgets/' + w.id, { watch: on }); }, w.title))),
        ...(r.elements.length || r.widgets.length ? [] : [row(T('עדיין אין מה להציג.', 'Nothing to show yet.'))]))).catch(() => onWatch.replaceChildren(row('—')));
      drawOnWatch();
      // WitBox's own watch face: a ready style, a colour, and what each place around the clock shows; sets can be saved by name
      const faceBox = h('div', { class: 'sgroup' }, row('…'));
      const drawFace = (r) => {
        const f = r.face, setFace = async (b) => { try { await post('/watch/face', b); drawFace(await api('/watch')); } catch (e) { toast(String(e.message || e)); } };
        const NAMES = { orbit: T('מסלול', 'Orbit'), minimal: T('נקי', 'Minimal'), corners: T('פינות', 'Corners'), bold: T('מודגש', 'Bold') };
        const HEX = { coral: '#d97757', blue: '#4c8df6', green: '#4cc38a', purple: '#a78bfa', yellow: '#e5b454', white: '#ececec' };
        const wf = Upd.U.watch?.face || r.status?.face, known = Upd.U.watch?.connected || !!r.status?.hasApp;   // this phone's watch, or what a phone last told the server
        const status = !f.on ? null : !known ? T('השעון יקבל את הפנים בפעם הבאה שיתחבר לטלפון.', 'The watch takes the face the next time it connects to the phone.') : !wf ? T('צריך לעדכן את אפליקציית השעון.', 'Update the watch app.') : !wf.supported ? T('השעון הזה לא מאפשר לאפליקציה להתקין פני שעון (נדרש Wear OS 6). אפשר לשבץ את האלמנטים של WitBox בכל פני שעון אחרים.', 'This watch does not let an app install watch faces (Wear OS 6 is needed). The WitBox elements can be placed on any other watch face.') : wf.error ? T('ההתקנה בשעון לא הצליחה: ', 'Installing on the watch did not work: ') + wf.error : wf.installed === f.style + '-' + f.color ? T('מותקן בשעון. בוחרים אותו ברשימת פני השעון: לחיצה ארוכה על מסך השעון.', 'Installed on the watch. Choose it in the list of watch faces: a long press on the watch screen.') : T('השעון יקבל את הפנים בתוך כמה דקות.', 'The watch takes the face within a few minutes.');
        const places = [...r.elements.map((e) => [e.id, e.label]), ...r.widgets.filter((w) => w.watch).map((w) => [w.id, w.title])];
        const pick = (i) => { const s = h('select', { class: 'in', style: { width: 'auto', maxWidth: '55%', flex: 'none' }, onchange: () => { const slots = [0, 1, 2, 3].map((k) => (k === i ? s.value : f.slots[k] || '')); setFace({ slots }); } }, h('option', { value: '' }, T('אוטומטי', 'Automatic')), ...places.map(([id, t]) => h('option', { value: id, selected: f.slots[i] === id }, t))); return s; };
        const name = h('input', { class: 'in', style: { width: '150px', flex: 'none' }, placeholder: T('שם לשמירה', 'A name to save as'), maxlength: 30 });
        faceBox.replaceChildren(
          row(h('b', {}, T('פני שעון של WitBox', 'WitBox watch face')), T('הלוגו, השעה והתאריך באמצע, והאלמנטים שלכם מסביב', 'The logo, the time and the date in the middle, your elements around them'), sw(f.on, (on) => setFace(on ? { style: f.style } : { off: true }))),
          ...(f.on ? [
            h('div', { class: 'row wrap', style: { gap: '8px', padding: '10px 12px' } }, ...r.faceStyles.map((s) => h('button', { class: 'btn' + (s === f.style ? ' acc' : ''), style: { flexDirection: 'column', padding: '6px', gap: '4px', height: 'auto' }, onclick: () => setFace({ style: s }) }, h('img', { src: `/assets/faces/${s}-${f.color}.png`, width: 84, height: 84, style: { borderRadius: '50%', display: 'block' }, alt: '' }), h('span', { class: 'tiny' }, NAMES[s] || s)))),
            row(T('צבע', 'Colour'), null, h('div', { class: 'row', style: { gap: '6px' } }, ...r.faceColors.map((c) => h('button', { title: c, 'aria-label': c, style: { width: '26px', height: '26px', borderRadius: '50%', background: HEX[c], border: c === f.color ? '2px solid var(--text)' : '2px solid transparent', cursor: 'pointer' }, onclick: () => setFace({ color: c }) })))),
            ...[0, 1, 2, 3].map((i) => row(T('מקום ', 'Place ') + (i + 1), i === 0 ? T('מה יוצג מסביב לשעון', 'What is shown around the clock') : null, pick(i))),
            row(T('סגנונות שמורים', 'Saved faces'), f.saved.length ? h('div', { class: 'row wrap', style: { gap: '6px' } }, ...f.saved.map((n) => h('span', { class: 'row', style: { gap: '2px' } }, h('button', { class: 'btn sm', onclick: () => setFace({ use: n }) }, n), ibtn('trash', T('מחק', 'Delete'), () => setFace({ forget: n }))))) : T('אין עדיין', 'None yet'), h('div', { class: 'row', style: { gap: '6px' } }, name, h('button', { class: 'btn sm', onclick: () => name.value.trim() && setFace({ save_as: name.value.trim() }) }, T('שמור', 'Save')))),
            status ? h('p', { class: 'tiny', style: { padding: '0 12px 10px' } }, status) : null,
          ] : []));
      };
      api('/watch').then(drawFace).catch(() => faceBox.replaceChildren(row('—')));
      // the watch as the phone last saw it: on this phone it is asked now and passed on to the server; elsewhere it is read from there
      const seen = h('div');
      const drawSeen = (st) => {
        if (native.platform === 'android' && Upd.U.watch?.connected) return seen.replaceChildren();
        if (!st) return seen.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'tiny' }, T('עוד לא ידוע על שעון. פתחו את WitBox בטלפון שהשעון מצומד אליו.', 'No watch is known yet. Open WitBox on the phone the watch is paired with.'))));
        const f = st.face, o = st.own, line = (t, cls) => h('div', { class: 'tiny' + (cls ? ' ' + cls : '') }, t);
        seen.replaceChildren(h('div', { class: 'card' }, h('b', { dir: 'auto' }, st.name || T('שעון', 'Watch')),
          line(!st.hasApp ? T('אפליקציית WitBox לא מותקנת בשעון.', 'The WitBox app is not installed on the watch.') : 'WitBox ' + (st.version || '?') + (st.version && Upd.newer(S.update?.current, st.version) ? ' · ' + T('יש גרסה חדשה: ', 'a newer version is ready: ') + S.update.current : st.version ? ' · ' + T('מעודכן', 'up to date') : '')),
          o ? line(!o.available ? T('חיבור עצמאי: לא זמין', 'Own connection: not available') : !o.on ? T('חיבור עצמאי: כבוי', 'Own connection: off') : !o.signedIn ? T('חיבור עצמאי: נשארה התחברות ל-Tailscale', 'Own connection: a Tailscale sign-in is left') : T('חיבור עצמאי: מחובר ל-Tailscale', 'Own connection: on Tailscale'), o.on && o.signedIn ? 'ok' : '') : null,
          f && f.error ? line(T('פני השעון: ', 'Watch face: ') + f.error, 'bad') : null,
          line(T('כפי שהטלפון ראה ', 'As the phone saw it ') + fmtTime(st.at) + T('. התקנה וחיבור של השעון נעשים מאפליקציית הטלפון.', '. Installing and connecting the watch are done from the phone app.'))));
      };
      // may the watch use its own mobile data for an update: kept on the server, so it can be set from any interface
      const cellBox = h('div', { class: 'sgroup' }, row('…'));
      const drawCell = (cur) => cellBox.replaceChildren(row(T('עדכון ברשת הסלולרית של השעון', 'Updates over the watch\'s mobile data'), T('כשאין לשעון Wi-Fi. בלוטות׳ משמש רק כשאין רשת אחרת.', 'When the watch has no Wi-Fi. Bluetooth is used only when there is no other network.'),
        h('select', { class: 'in', style: { width: 'auto', maxWidth: '60%', flex: 'none' }, onchange: async (e) => { try { await post('/watch/settings', { cell: e.target.value }); if (native.platform === 'android') native.call('setWatchCell', { mode: e.target.value }); } catch (x) { toast(String(x.message || x)); } } },
          ...[['ask', T('לשאול כל פעם', 'Ask every time')], ['always', T('תמיד', 'Always')], ['never', T('אף פעם', 'Never')]].map(([v, t]) => h('option', { value: v, selected: cur === v }, t)))));
      // "Update the watch" from an interface that has no watch beside it: the server passes it to the phone app, which
      // tells the watch; a watch away from its phone sees the request in its next view and fetches the update itself
      const sendBox = h('div', { class: 'sgroup' });
      const drawSend = (st) => {
        if (native.platform === 'android' && Upd.U.watch?.connected) return sendBox.replaceChildren();   // this phone has the watch: its card updates it now
        const behind = st?.version && Upd.newer(S.update?.current, st.version);
        const b = h('button', { class: 'btn sm' + (behind ? ' blue' : ''), onclick: async () => { b.disabled = true; try { await post('/watch/update', {}); toast(T('הבקשה נשלחה. השעון מתחיל לעדכן כשהוא מחובר, בדרך כלל בתוך כמה דקות.', 'Sent. The watch starts updating when it is connected, usually within a few minutes.'), 6000); } catch (e) { toast(String(e.message || e)); } b.disabled = false; } }, icon('dl'), T('עדכן את השעון', 'Update the watch'));
        sendBox.replaceChildren(row(T('שליחת עדכון לשעון', 'Send the update to the watch'), !st?.version ? T('השעון יתעדכן לגרסה של השרת: ', 'The watch updates to the server\'s version: ') + (S.update?.current || '') : behind ? T(`בשעון ${st.version}, בשרת ${S.update.current}`, `The watch has ${st.version}, the server ${S.update.current}`) : T('השעון מעודכן לגרסה של השרת', 'The watch is on the server\'s version'), b));
      };
      // are the elements' values shown on the watch face while the watch is locked: the owner's choice, shown unless switched off
      const lockBox = h('div', { class: 'sgroup' }, row('…'));
      const drawLock = (on) => lockBox.replaceChildren(row(T('להציג ערכים כשהשעון נעול', 'Show values while the watch is locked'), T('האלמנטים על פני השעון. כשכבוי, הערכים מוסתרים עד שפותחים את נעילת השעון.', 'The elements on the watch face. When off, the values are hidden until the watch is unlocked.'),
        sw(on, async (v) => { try { await post('/watch/settings', { lock: v }); } catch (x) { toast(String(x.message || x)); drawLock(!v); } }, T('להציג ערכים כשהשעון נעול', 'Show values while the watch is locked'))));
      api('/watch').then((r) => { drawSeen(r.status); drawSend(r.status); drawCell(r.settings?.cell || 'ask'); drawLock(r.settings?.lock !== false); }).catch(() => { cellBox.replaceChildren(row('—')); lockBox.replaceChildren(row('—')); });
      content.replaceChildren(h('h2', {}, T('שעון', 'Watch')),
        h('p', { class: 'muted small' }, T('אפליקציית השעון, פני השעון, הכרטיסים והעדכון. ההגדרות נשמרות בשרת: השעון מקבל אותן דרך הטלפון, או בעצמו כשיש לו חיבור משלו.', 'The watch app, the watch face, the tiles and its update. The settings are kept on the server: the watch gets them through the phone, or by itself when it has its own connection.')),
        watchBox, seen,
        h('h4', { class: 'sgt' }, T('עדכון אפליקציית השעון', 'Updating the watch app')), sendBox, cellBox,
        h('h4', { class: 'sgt' }, T('פני שעון', 'Watch face')), faceBox,
        h('p', { class: 'tiny' }, T('אפשר גם לבקש מבוט בצ׳אט, למשל: "תחליף את פני השעון לסגנון נקי בכחול". בשעון עצמו אפשר לשבץ בכל פני שעון את "WitBox: בחירת אלמנט" ולבחור אלמנט לפי שם.', 'You can also ask a bot in chat, for example: "change my watch face to the minimal style in blue". On the watch itself, any face can take "WitBox: choose an element", and you pick an element by name.')),
        h('h4', { class: 'sgt' }, T('כרטיסים ואלמנטים: מה מוצג בשעון', 'Tiles and elements: what the watch shows')), onWatch, lockBox,
        h('p', { class: 'tiny' }, T('כרטיס הדשבורד ופני השעון של WitBox מציגים את האלמנטים האלה; לכל בוט יש גם כרטיס משלו. את הכרטיסים מוסיפים ברשימת הכרטיסים של השעון. כדי להוסיף אלמנט משלכם, בקשו מבוט בצ׳אט, למשל: "תציג לי בשעון את המשמרת הבאה שלי".', 'The dashboard tile and the WitBox watch face show these elements; every bot also has a tile of its own. Tiles are added in the watch\'s list of tiles. To add an element of your own, ask a bot in chat, for example: "show my next shift on my watch".')));
    },
    updates: () => {
      const box = h('div', { class: 'sgroup' }, row('…'));
      const names = { 'WitBox-Setup.exe': ['Windows', T('מתקין: האפליקציה, ואופציונלית השרת (WSL2)', 'Installer: the app and, optionally, the server (WSL2)')], 'WitBox.apk': ['Android', T('טלפון וטאבלט', 'Phone and tablet')], 'WitBox-full.apk': [T('Android — מלאה', 'Android — full'), T('כולל שליטת בוטים בטלפון; התקנה דרך adb', 'With device control; install via adb')], 'WitBox-wear.apk': ['Wear OS', T('אפליקציית השעון; התקנה מהגדרות › מכשירים בטלפון', 'The watch app; install from Settings → Devices on the phone')], 'WitBox-windows-x64.exe': ['Windows', T('קובץ יחיד, ללא התקנה', 'Single file, no install')], 'witbox-linux-x86_64': ['Linux', 'x86_64'] };
      api('/downloads').then((r) => box.replaceChildren(...r.files.filter((f) => names[f.file]).map((f) => row(h('b', {}, names[f.file][0]), names[f.file][1] + ' · ' + fmtSize(f.size) + ' · ' + T('נבנה ', 'built ') + new Date(f.mtime).toLocaleDateString(S.lang === 'he' ? 'he-IL' : 'en-GB'), h('a', { class: 'btn sm', href: '/downloads/' + f.file, download: f.file }, T('הורדה', 'Download')))))).catch(() => {});
      const u = S.update || {}; const p = Upd.pending(); const when = u.checkedAt ? T('נבדק ', 'Checked ') + fmtTime(u.checkedAt) : T('עוד לא נבדק', 'Not checked yet');
      const upBtn = (label, only) => h('button', { class: 'btn sm blue', disabled: Upd.U.busy, onclick: () => Upd.updateNow({ only }) }, icon('dl'), label);
      const okPill = () => h('span', { class: 'pill ok' }, T('מעודכן', 'Up to date'));
      const why = { dev: T('זה עותק פיתוח של השרת, והוא מתעדכן ידנית.', 'This server is a development copy and is updated by hand.'), readonly: T('לשרת אין הרשאת כתיבה לתיקיית ההתקנה. במחשב השרת: witbox update', 'The server cannot write to its install folder. On the server machine: witbox update'), docker: T('זו התקנת Docker: מעדכנים אותה מבחוץ: קובץ docker-compose.yml של הגרסה החדשה ו-docker compose up -d --build (או Redeploy בלוח הבקרה).', 'This is a Docker install: update it from outside: the new version\'s docker-compose.yml and docker compose up -d --build (or Redeploy in the control panel).') }[u.why];
      const srv = row(h('b', {}, T('השרת והממשק', 'Server and interface')), [h('bdi', { dir: 'ltr' }, 'WitBox ' + (u.current || S.server?.version || '') + (u.available ? ' → ' + u.latest : '')), ' · ' + when + (u.error ? ' · ' + errText(u.error) : '')],
        h('div', { class: 'row' }, h('button', { class: 'btn sm', onclick: async (e) => { e.currentTarget.disabled = true; await Upd.checkNow(); } }, icon('refresh'), T('בדוק עכשיו', 'Check now')), p.server ? upBtn(T('עדכן עכשיו', 'Update now')) : u.available ? null : okPill()));
      const f = Upd.appFile(); const av = Upd.U.app?.appVersion;
      const app = native.available && f ? row(h('b', {}, T('האפליקציה במכשיר הזה', 'The app on this device')), h('bdi', { dir: 'ltr' }, (av || '?') + (p.app ? ' → ' + u.current : '')), p.app ? upBtn(T('עדכן', 'Update'), 'app') : av && !Upd.newer(u.current, av) ? okPill() : Upd.U.app?.canSelfUpdate === false ? h('span', { class: 'tiny' }, T('אין הרשאת כתיבה לתיקיית האפליקציה', 'No write access to the app folder')) : h('a', { class: 'btn sm', href: '/downloads/' + f, download: f }, T('הורדה', 'Download'))) : null;
      const w = Upd.U.watch; const watch = w?.connected ? row(h('b', {}, T('אפליקציית השעון', 'The watch app')), [w.name ? w.name + ' · ' : '', h('bdi', { dir: w.version ? 'ltr' : null }, (w.version || T('גרסה ישנה', 'an old version')) + (p.watch ? ' → ' + u.current : ''))], p.watch ? upBtn(T('עדכן', 'Update'), 'watch') : w.version ? okPill() : h('span', { class: 'tiny' }, T('התקנה מהגדרות › מכשירים', 'Install from Settings → Devices'))) : null;
      const notes = u.available && u.notes ? [h('h4', { class: 'sgt' }, T('מה חדש בגרסה ', 'What is new in ') + u.latest), h('div', { class: 'sgroup updnotes' }, mdEl(u.notes))] : [];
      content.replaceChildren(h('h2', {}, T('עדכונים', 'Updates')),
        h('p', { class: 'muted small' }, T('WitBox בודק לבד אם יצאה גרסה חדשה ב-GitHub. כשיש, מופיע כפתור כחול "עדכון" בראש הרשימה: לחיצה אחת מעדכנת את השרת, ואחריו את האפליקציה במכשיר הזה — בלי להוריד ולהתקין מחדש.', 'WitBox checks GitHub for a new version by itself. When there is one, a blue "Update" button appears at the top of the list: one tap updates the server and then the app on this device — nothing to download or reinstall.')),
        h('div', { class: 'sgroup' }, srv, app, watch, row(T('בדיקה אוטומטית', 'Check automatically'), T('פעם בכמה שעות, מול GitHub', 'Every few hours, against GitHub'), sw(u.auto !== false, async (on) => { S.settings.updateCheck = on; await patch('/settings', { updateCheck: on }); }))),
        u.available && why ? h('p', { class: 'tiny' }, why) : null,
        h('p', { class: 'tiny' }, T('העדכון מכאן מחליף את הקבצים של WitBox בלבד. רכיבי מערכת שגרסה חדשה צריכה (למשל bubblewrap לארגז החול של תוכנות הספקים, או מה שנדרש למחשבי הבוטים) מותקנים כשמריצים במחשב השרת: ', 'Updating from here replaces WitBox\'s own files only. System components a new version needs (for example bubblewrap for the vendor apps\' sandbox, or what the bots\' computers require) are installed by running on the server machine: '), h('code', { dir: 'ltr' }, 'witbox update')), ...notes, h('h4', { class: 'sgt' }, T('הורדה ידנית (דרך Tailscale בלבד)', 'Manual download (Tailscale only)')), box,
        h('h4', { class: 'sgt' }, T('אבטחה ורשת', 'Security and network')), netGroup(),
        h('p', { class: 'tiny', style: { textAlign: 'center', marginTop: '20px' } }, `WitBox ${S.server?.version || ''} · ${S.server?.host || ''} · ` + T('נוצר ע"י Avi Twil', 'Created by Avi Twil')));
    },
  };
  // every section says where it stands, so the list can be read without opening anything
  const cnt = (n, he1, heN, en1, enN) => (n === 1 ? T(he1, '1 ' + en1) : T(n + ' ' + heN, n + ' ' + enN));
  const stateOf = (k) => { try { const vmS = S.vm || {}, n = S.devices?.length || 0, u = S.update || {}, th = themeChoice(), tn = [...THEMES, ['system', 'לפי המערכת', 'System']].find((x) => x[0] === th);
    return ({
      general: () => [(tn ? T(tn[1], tn[2]) : '') + ' · ' + (S.lang === 'he' ? 'עברית' : 'English')],
      computer: () => vmS.problem ? [T('יש בעיה', 'There is a problem'), 1] : vmS.restartToApply ? [T('מחכה להפעלה מחדש', 'Waiting for a restart'), 1] : [vmS.ready ? T('פועל', 'Running') : vmS.running ? T('עולה…', 'Starting…') : T('כבוי', 'Off')],
      mypc: () => [S.mypc?.enabled ? (S.mypc.session?.state ? T('פעיל עכשיו', 'In use now') : T('מופעל', 'Turned on')) : T('כבוי', 'Off')],
      devices: () => [n ? cnt(n, 'מכשיר אחד', 'מכשירים', 'device', 'devices') : T('אין מכשירים', 'No devices')],
      permissions: () => [(S.settings.approvalMode || 'auto') === 'auto' ? T('לפי הגדרות הבוט', 'Per bot') : T('לשאול על כל פעולה', 'Ask for everything')],
      providers: () => { const c = (PV.connections?.length || 0) + (PV.claude?.email ? 1 : 0); return PV.ok == null ? [''] : [c ? cnt(c, 'חיבור אחד', 'חיבורים', 'connection', 'connections') : T('אין חיבור', 'Not connected'), c ? 0 : 1]; },
      models: () => { const m = S.models?.length || 0; return [m ? cnt(m, 'מודל אחד', 'מודלים', 'model', 'models') : '']; },
      bugs: () => [S.settings.bugReports?.enabled ? T('מופעל', 'On') : T('כבוי', 'Off')],
      updates: () => u.available || u.latest && u.current && u.latest !== u.current ? [T('יש גרסה חדשה', 'A new version is available'), 1] : [S.server?.version ? T('גרסה ', 'Version ') + S.server.version : ''],
    }[k] || (() => ['']))(); } catch { return ['']; } };
  const nav = h('nav', { class: 'snav' }, CATS.map(([k, ic, l]) => { const [txt, warn] = stateOf(k); return h('button', { class: cat === k ? 'on' : '', onclick: () => go('#/settings/' + k) }, h('span', { class: 'mi' }, icon(ic)), h('span', { class: 'lt' }, h('b', {}, l), h('small', { class: warn ? 'w' : '' }, txt))); }), h('div', { class: 'about' }, h('img', { src: '/assets/icon-96.png', alt: '' }), h('div', {}, h('b', {}, 'WitBox ' + (S.server?.version || '')), h('small', {}, T('נוצר ע"י Avi Twil', 'Created by Avi Twil')))));
  if (cat && draw[cat]) draw[cat]();
  return [pageHead(cat && !matchMedia('(min-width: 821px)').matches ? CATS.find((c) => c[0] === cat)?.[2] : T('הגדרות', 'Settings')), h('div', { class: 'settings' + (cat ? ' has-cat' : '') }, nav, pane)];
}
function importDlg() {
  const ta = h('textarea', { class: 'in', dir: 'auto', style: { minHeight: '220px' }, placeholder: T('הדבק כאן את מה שהעוזר האחר יודע עליך…', 'Paste what the other assistant knows about you…') });
  const close = modal(h('div', { class: 'sheet' }, h('div', { class: 'body' }, h('h3', { style: { margin: '0 0 6px' } }, T('ייבוא זיכרון', 'Import memory')),
    h('p', { class: 'muted small' }, T('בקש מהעוזר האחר (ChatGPT, Gemini, Grok…): "כתוב את כל מה שאתה זוכר עליי — העדפות, עובדות, פרויקטים ואנשים", והדבק כאן את התשובה. WitBox יתייק אותה במוח המשותף ותקבל התראה בסיום.', 'Ask the other assistant: "Write everything you remember about me — preferences, facts, projects and people", then paste the answer here. WitBox files it into the shared Brain and notifies you when done.')), ta),
    h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => close() }, T('ביטול', 'Cancel')), h('button', { class: 'btn primary', onclick: async () => { if (!ta.value.trim()) return; try { await post('/brain/import', { text: ta.value }); close(); toast(T('הייבוא התחיל', 'Import started')); } catch (e) { toast(e.message); } } }, T('ייבוא', 'Import')))));
}
function vaultView(content) {
  let items = [], tab = 'all', q = '';
  const listBox = h('div', { class: 'sgroup' });
  const tabs = h('div', { class: 'vtabs' });
  const paint = () => {
    const n = (k) => items.filter((x) => k === 'all' || x.kind === k).length;
    tabs.replaceChildren(...[['all', T('הכול', 'All')], ['login', T('פרטי התחברות', 'Logins')], ['contact', T('פרטי קשר', 'Contact details')]].map(([k, l]) => h('button', { class: tab === k ? 'on' : '', onclick: () => { tab = k; paint(); } }, l + ' ' + n(k))));
    const shown = items.filter((x) => (tab === 'all' || x.kind === tab) && (!q || JSON.stringify(x).toLowerCase().includes(q)));
    listBox.replaceChildren(...(shown.length ? shown.map((x) => h('button', { class: 'srow vitem', onclick: () => vaultEdit(x, load) }, h('span', { class: 'fi' }, x.kind === 'login' ? (x.site || '?').replace(/^https?:\/\//, '').charAt(0).toUpperCase() : icon('file')), h('div', { class: 'grow' }, h('b', { dir: 'ltr' }, x.kind === 'login' ? x.site : x.label || x.name), h('div', { class: 'tiny', dir: 'ltr' }, x.kind === 'login' ? x.username : [x.email, x.phone].filter(Boolean).join(' · '))), icon('chev'))) : [h('div', { class: 'srow muted small' }, T('הכספת ריקה. הוסף פרטי התחברות כדי שהבוטים יוכלו להיכנס לאתרים בשבילך — בלי לראות את הסיסמה.', 'The vault is empty. Add logins so bots can sign in for you — without ever seeing the password.'))]));
  };
  const load = async () => { items = (await api('/vault')).items; paint(); };
  content.replaceChildren(h('div', { class: 'row' }, h('h2', { class: 'grow' }, T('כספת', 'Vault')), h('button', { class: 'btn primary sm', onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); popMenu(r.left, r.bottom + 6, [{ icon: 'shield', label: T('פרטי התחברות', 'Login'), onclick: () => vaultEdit({ kind: 'login' }, load) }, { icon: 'file', label: T('פרטי קשר', 'Contact details'), onclick: () => vaultEdit({ kind: 'contact' }, load) }]); } }, icon('plus'), T('פריט חדש', 'New item'))),
    h('div', { class: 'row wrap', style: { margin: '10px 0' } }, tabs, h('span', { style: { flex: 1 } }), h('div', { class: 'search', style: { margin: 0, minWidth: '180px' } }, icon('search', 16), h('input', { placeholder: T('חיפוש בכספת', 'Search the vault'), oninput: (e) => { q = e.target.value.toLowerCase(); paint(); } }))),
    listBox, h('p', { class: 'tiny', style: { marginTop: '12px' } }, T('הסיסמאות מוצפנות על השרת ולעולם לא נשלחות למודל: הבוט רק מבקש שהסיסמה תוקלד לשדה בשולחן העבודה שלו, וכברירת מחדל מבקש את אישורך בכל שימוש.', 'Passwords are encrypted on the server and never sent to the model: a bot can only ask for one to be typed into a field on its desktop, and by default asks you each time.')));
  load().catch((e) => toast(e.message));
}
function vaultEdit(x, done) {
  const d = { ...x }; const isNew = !x.id;
  const inp = (k, ph, type = 'text') => h('input', { class: 'in', dir: 'ltr', type, autocomplete: 'off', value: d[k] || '', placeholder: ph || '', oninput: (e) => (d[k] = e.target.value) });
  const pw = inp('password', x.hasPassword ? T('•••••••• (ללא שינוי)', '•••••••• (unchanged)') : '', 'password');
  let revealed = false; // the field shows the saved password as fetched (not typed by the owner)
  pw.addEventListener('input', () => { revealed = false; });
  const fields = d.kind === 'contact'
    ? [...field(T('שם הפריט', 'Label'), inp('label', T('למשל: הפרטים שלי', 'e.g. My details'))), ...field(T('שם מלא', 'Full name'), inp('name')), ...field(T('אימייל', 'Email'), inp('email')), ...field(T('טלפון', 'Phone'), inp('phone')), ...field(T('כתובת', 'Address'), inp('address'))]
    : [...field(T('אתר', 'Site'), inp('site', 'example.com')), ...field(T('שם משתמש / אימייל', 'Username / email'), inp('username')),
       ...field(T('סיסמה', 'Password'), h('div', { class: 'row' }, pw, h('button', { class: 'btn sm', type: 'button', title: T('הצגת הסיסמה', 'Show the password'), 'aria-label': T('הצגת הסיסמה', 'Show the password'), onclick: async () => {
         // The saved password is fetched only on request, after a confirmation, and lives only in this field: it is not
         // copied into the item being edited, and it is cleared again when hidden or when the sheet closes.
         if (pw.type === 'password') {
           if (!pw.value && x.id && x.hasPassword) {
             if (!(await confirmDlg(T('להציג את הסיסמה השמורה על המסך?', 'Show the saved password on the screen?'), T('הצג', 'Show')))) return;
             try { pw.value = (await post(`/vault/${x.id}/secret`, { confirm: true })).password; revealed = true; } catch (e) { return toast(e.message); }
           }
           pw.type = 'text';
         } else { pw.type = 'password'; if (revealed) { pw.value = ''; revealed = false; } }
       } }, icon('eye')))), ...field(T('הערה', 'Note'), inp('note'))];
  const close = modal(h('div', { class: 'sheet', style: { width: 'min(480px,100%)' } }, h('header', { class: 'head' }, h('div', { class: 'ttl' }, h('b', {}, d.kind === 'contact' ? T('פרטי קשר', 'Contact details') : T('פרטי התחברות', 'Login'))), ibtn('x', '', () => close())),
    h('div', { class: 'body' }, ...fields, ...(d.kind === 'contact' ? [] : field(T('בוטים שמורשים להשתמש', 'Bots allowed to use it'), (() => {
      const all = h('input', { type: 'checkbox', checked: !Array.isArray(d.bots) }); const box = h('div', { class: 'row wrap', style: { gap: '6px', marginTop: '8px' } });
      const draw = () => box.replaceChildren(...(Array.isArray(d.bots) ? S.bots.map((b) => h('button', { type: 'button', class: 'btn sm' + (d.bots.includes(b.id) ? ' primary' : ''), onclick: () => { d.bots = d.bots.includes(b.id) ? d.bots.filter((y) => y !== b.id) : [...d.bots, b.id]; draw(); } }, b.name)) : []));
      all.onchange = () => { d.bots = all.checked ? null : []; draw(); }; draw();
      return h('div', {}, h('label', { class: 'row', style: { gap: '8px' } }, all, h('span', {}, T('כל הבוטים', 'All bots'))), box, h('div', { class: 'tiny', style: { marginTop: '6px' } }, T('בוט שלא מורשה לא רואה את הפריט ולא יכול להקליד אותו.', 'A bot that is not allowed cannot see the item or have it typed.')));
    })()))),
    h('div', { class: 'foot' }, !isNew ? h('button', { class: 'btn danger', style: { marginInlineEnd: 'auto' }, onclick: async () => { if (await confirmDlg(T('למחוק את הפריט מהכספת?', 'Delete this item from the vault?'), T('מחק', 'Delete'), true)) { await del('/vault/' + x.id); close(); done(); } } }, icon('trash'), T('מחק', 'Delete')) : null,
      h('button', { class: 'btn primary', onclick: async () => { try { if (isNew) await post('/vault', d); else await patch('/vault/' + x.id, d); close(); done(); } catch (e) { toast(e.message); } } }, T('שמור', 'Save')))), { onclose: () => { if (revealed) pw.value = ''; revealed = false; } });
}
function localEditor(onSave) {
  const d = { name: '', baseUrl: 'http://127.0.0.1:11434', model: '', apiKey: '' };
  const out = h('div', { class: 'tiny', style: { marginTop: '10px' } }); const modelSel = h('div');
  const inp = (k, ph) => h('input', { class: 'in', dir: 'ltr', value: d[k], placeholder: ph, oninput: (e) => (d[k] = e.target.value) });
  const close = modal(h('div', { class: 'sheet' }, h('header', { class: 'head' }, h('div', { class: 'ttl' }, h('b', {}, T('חיבור מודל מקומי', 'Connect a local model'))), ibtn('x', '', () => close())),
    h('div', { class: 'body' }, ...field(T('כתובת השרת המקומי', 'Local server URL'), inp('baseUrl'), T('Ollama: http://127.0.0.1:11434 · LM Studio: http://127.0.0.1:1234 — על השרת הזה או על מכשיר אחר ב-Tailscale', 'Ollama / LM Studio — on this server or another tailnet device')),
      h('button', { class: 'btn sm', style: { marginTop: '8px' }, onclick: async () => { out.textContent = '…'; const r = await post('/local/test', { baseUrl: d.baseUrl, apiKey: d.apiKey }); out.textContent = r.models.length ? T('נמצאו מודלים: ', 'Models: ') + r.models.length : T('לא נמצאו מודלים: ', 'No models: ') + (r.modelsError || ''); modelSel.replaceChildren(...(r.models.length ? [select([['', '—'], ...r.models.map((m) => [m, m])], d.model, (v) => { d.model = v; if (!d.name) d.name = v; body.querySelectorAll('input')[1].value = v; })] : [])); } }, T('מצא מודלים', 'Find models')), modelSel,
      ...field(T('שם המודל', 'Model name'), inp('model', 'qwen3:14b')), ...field(T('שם תצוגה', 'Display name'), inp('name', 'My local model')), ...field(T('מפתח API (אם נדרש)', 'API key (if needed)'), inp('apiKey', '')), out),
    h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: async () => { out.textContent = T('בודק…', 'Testing…'); const r = await post('/local/test', d); out.textContent = (r.ok ? '✔ ' : '✖ ') + (r.reply || ''); } }, T('בדוק', 'Test')), h('button', { class: 'btn primary', onclick: () => { if (!d.baseUrl || !d.model) return toast(T('חסרים כתובת ומודל', 'URL and model required')); close(); onSave({ id: Math.random().toString(36).slice(2, 9), name: d.name || d.model, baseUrl: d.baseUrl, model: d.model, apiKey: d.apiKey }); } }, T('שמור', 'Save')))));
  const body = document.querySelector('.modal:last-child .body');
}
