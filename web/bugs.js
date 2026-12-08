// Settings → Bug reports (server/bugs.mjs, /api/bugs). The owner switches the feature on, sees the failures the server
// noticed, turns one (or a problem described in plain words) into a report with a small conversation, reads EXACTLY
// what a send transmits (the server's `payload`: shown field by field, and as the raw JSON), and sends it now or later.
// A report becomes a public GitHub issue, so the page says so before every send.
// Nothing here renders HTML from a report: the body is drawn by inertMd below, as text nodes only (no links, no images).
// Changes come from the UI socket ({type:'bugs'} → the 'cb-bugs' window event, web/app.js), never from polling.
import { S, T, h, icon, ibtn, api, post, patch, del, toast, modal, fmtTime, setSwitch } from './ui.js';
import { modelBtn, modelName } from './providers.js';

const ISSUES = 'github.com/avitwil/WitBox';
const row = (title, sub, ctl) => h('div', { class: 'srow' }, h('div', { class: 'grow' }, h('div', {}, title), sub ? h('div', { class: 'tiny' }, sub) : null), ctl);
const group = (title, ...rows) => [h('h4', { class: 'sgt' }, title), h('div', { class: 'sgroup' }, rows)];
const sw = (on, onchange, label) => { const b = h('button', { type: 'button', class: 'sw', role: 'switch', 'aria-label': label || null, onclick: () => { setSwitch(b, !b.classList.contains('on')); onchange(b.classList.contains('on')); } }); return setSwitch(b, on); };
const spin = () => h('i', { class: 'pvsp', 'aria-hidden': 'true' });

// ---- state of the tab (kept across redraws: the settings page is rebuilt when the settings change)
const st = { over: null, loadErr: null, openId: null, rep: null, raw: false, describing: false, drafts: {}, specific: false, busy: new Set() };
let root = null; // the element the tab draws into while it is shown

const STATUS = () => ({
  working: ['acc', T('בעבודה', 'Working')], question: ['warn', T('שואל שאלה', 'Asking a question')], draft: ['', T('מוכן', 'Ready')],
  saved: ['', T('שמור לשליחה', 'Saved')], sent: ['ok', T('נשלח', 'Sent')], failed: ['bad', T('השליחה נכשלה', 'Failed')],
});
const statusPill = (s) => { const [cls, l] = STATUS()[s] || ['', s]; return h('span', { class: 'pill ' + cls, 'data-status': s }, l); };
const WHERE = () => ({ 'chat turn': T('שיחה', 'Chat'), routine: T('שגרה', 'Routine'), server: T('שרת', 'Server'), 'add-on': T('תוסף', 'Add-on') });
const KIND = () => ({ incident: T('תקלה שהשרת זיהה', 'A failure the server noticed'), described: T('בעיה שתיארת', 'A problem you described') });
const WHY = () => ({ 'no-model': T('אין מודל מחובר', 'no model is connected'), 'bad-format': T('המודל לא ענה במבנה המבוקש', 'the model did not answer in the asked format'), 'model-error': T('לא הייתה גישה למודל', 'the model could not be reached'), restart: T('השרת הופעל מחדש באמצע הכתיבה', 'the server restarted while it was written') });
const when = (t) => (t ? new Date(t).toLocaleString(S.lang === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

// ---- talking to the server
async function load() {
  try { st.over = await api('/bugs'); st.loadErr = null; } catch (e) { st.loadErr = e.message; }
  if (st.openId) {
    try { st.rep = await api('/bugs/reports/' + st.openId); } catch (e) { if (/no such report|404/.test(e.message)) { st.openId = null; st.rep = null; st.raw = false; } }
  }
}
/** Runs one action with its button disabled; an error is shown, never thrown. */
async function act(key, fn) {
  if (st.busy.has(key)) return; st.busy.add(key); draw();
  try { return await fn(); } catch (e) { toast(String(e.message || e), 5000); } finally { st.busy.delete(key); await load(); draw(); }
}
const busy = (key) => st.busy.has(key);
const setBugs = (body) => act('settings', async () => { await patch('/bugs/settings', body); Object.assign(S.settings.bugReports ||= {}, { ...('enabled' in body ? { enabled: body.enabled } : {}), asked: true }); });
const open = (id) => { st.openId = id; st.rep = null; st.raw = false; st.describing = false; load().then(draw); root?.closest('.scontent')?.scrollTo(0, 0); };
const back = () => { st.openId = null; st.rep = null; st.raw = false; draw(); };

window.addEventListener('cb-bugs', async () => { if (!root?.isConnected) return; await load(); draw(); });

// ---- the one-time question (top of the Settings screen while settings.bugReports.asked is false)
export function askCard() {
  const b = S.settings?.bugReports;
  if (!b || b.asked !== false) return null;
  const answer = async (enabled, btn) => {
    btn.disabled = true;
    try { await patch('/bugs/settings', enabled ? { enabled: true, asked: true } : { asked: true }); S.settings.bugReports = { ...b, enabled: enabled || b.enabled, asked: true }; card.remove(); toast(enabled ? T('דיווח באגים הופעל', 'Bug reports are on') : T('אפשר להפעיל אחר כך בהגדרות › דיווח באגים', 'You can switch it on later in Settings → Bug reports')); }
    catch (e) { btn.disabled = false; toast(e.message); }
  };
  const card = h('section', { class: 'card bugask', 'aria-labelledby': 'bugask-t' },
    h('b', { id: 'bugask-t' }, T('לעזור לשפר את WitBox?', 'Help improve WitBox?')),
    h('p', { class: 'small', style: { margin: '6px 0' } }, T('כשמשהו נכשל, WitBox יכול להציע לכתוב דיווח באג למפתחים. אתם קוראים כל דיווח לפני שהוא נשלח, ושום דבר לא נשלח בלי אישור שלכם.', 'When something fails, WitBox can offer to write a bug report for its developers. You read every report before it is sent, and nothing is sent without your approval.')),
    h('p', { class: 'tiny', style: { margin: '0 0 10px' } }, T(`דיווח שנשלח מתפרסם כ-issue ציבורי ב-${ISSUES}. הוא כולל תיאור של הבעיה, שורות מנוקות מהיומן של השרת, גרסאות ומערכת הפעלה. הוא לא כולל היסטוריית שיחות ולא פרטים אישיים: שמות, כתובות, מיילים, מפתחות ושמות קבצים מוסרים.`, `A report that is sent becomes a public issue at ${ISSUES}. It holds a description of the problem, cleaned lines from the server's log, versions and the operating system. It holds no chat history and no personal details: names, addresses, e-mails, keys and file names are removed.`)),
    h('div', { class: 'row wrap' }, h('button', { class: 'btn sm primary', onclick: (e) => answer(true, e.currentTarget) }, T('להפעיל', 'Switch on')), h('button', { class: 'btn sm', onclick: (e) => answer(false, e.currentTarget) }, T('לא עכשיו', 'Not now')),
      h('a', { class: 'tiny', href: '#/settings/bugs' }, T('פרטים', 'Details'))));
  return card;
}

// ---- the tab
export function bugsView(content) {
  root = content;
  content.replaceChildren(h('h2', {}, T('דיווח באגים', 'Bug reports')), h('div', { class: 'muted small' }, T('טוען…', 'Loading…')));
  load().then(draw);
}

function draw() {
  if (!root?.isConnected) return;
  // keep what is being typed, and where: the composer is rebuilt on every change of the report
  const a = document.activeElement, key = a?.dataset?.comp, sel = key ? [a.selectionStart, a.selectionEnd] : null;
  root.replaceChildren(h('h2', {}, T('דיווח באגים', 'Bug reports')), ...(st.loadErr && !st.over ? [h('div', { class: 'pverr' }, st.loadErr)] : !st.over ? [h('div', { class: 'muted small' }, T('טוען…', 'Loading…'))] : st.openId ? reportPage() : mainPage()));
  if (key) { const c = root.querySelector(`[data-comp="${key}"]`); if (c) { c.focus(); try { c.setSelectionRange(...sel); } catch {} } }
}

const publicNote = () => h('div', { class: 'pvnote', role: 'note' }, h('b', {}, T('דיווח שנשלח הוא ציבורי. ', 'A report that is sent is public. ')),
  T(`הוא נשלח מוצפן (HTTPS) לאתר של WitBox ‏(witbox.avitwil.io), ומתפרסם שם כ-issue ציבורי ב-${ISSUES} שכל אחד יכול לקרוא. אחרי השליחה האפליקציה לא יכולה למחוק אותו.`, `It is sent encrypted (HTTPS) to WitBox's site (witbox.avitwil.io) and filed as a public issue at ${ISSUES} that anyone can read. Once it is sent, the app cannot take it back.`));

function whatIsSent() {
  return h('details', { class: 'adv bugwhat' }, h('summary', {}, T('מה נשלח בדיווח, ומה לא', 'What a report contains, and what it never contains')),
    h('ul', { class: 'small bugul' },
      h('li', {}, T('נשלח: תיאור הבעיה, שורות מנוקות מהיומן של השרת, גרסת WitBox, מערכת ההפעלה, הארכיטקטורה, גרסת Node, אופן ההתקנה, סוג הספק והמודל שהיו מעורבים, וכמה פעמים זה קרה. בבעיה שתיארתם: גם השיחה שלכם עם בוט הדיווח.', 'Sent: a description of the problem, cleaned lines from the server\'s log, the WitBox version, the operating system, the architecture, the Node version, how WitBox is installed, the kind of provider and model involved, and how often it happened. For a problem you describe: also your conversation with the bug-report bot.')),
      h('li', {}, T('היסטוריית השיחות, המוח (הזיכרון) וקבצים אינם מצורפים לדיווח. שמות, כתובות מייל, כתובות IP, שמות מחשבים, מפתחות וטוקנים מסוננים אוטומטית פעמיים, בשרת שלכם ושוב בצד שמקבל את הדיווח, אבל הסינון עלול לפספס, ולכן אתם עוברים על כל דיווח לפני שהוא נשלח.', 'Chat history, the Brain (memory) and files are not attached to a report. Names, e-mail addresses, IP addresses, host names, keys and tokens are filtered out automatically twice, on your server and again on the receiving side, but the filter can miss some, which is why you review every report before it is sent.')),
      h('li', {}, T('לדיווח לא מצורפים חשבון, מזהה התקנה או כתובת. הצד המקבל לא שומר כתובות: רק גיבוב עם מלח שמשתנה כל יום, כדי להגביל כמות.', 'No account, installation id or address is attached to a report. The receiving side keeps no addresses: only a salted hash that changes daily, to limit how many reports arrive.')),
      h('li', {}, T('מה המודל מקבל: כשאתם מבקשים דיווח, או כותבים לבוט הדיווח, המודל שבחרתם מקבל את שורות היומן של השרת אחרי הסינון, את נתוני הסביבה (גרסאות, מערכת הפעלה, אופן ההתקנה) ואת מה שכתבתם בעצמכם בשיחת הדיווח. הוא לא מקבל את היסטוריית השיחות, את המוח או קבצים. זה קורה לפני שאישרתם את הפרסום, מול ספק המודל שלכם ובחשבון שלכם (טוקנים).', 'What the model receives: when you ask for a report, or write to the bug-report bot, the model you chose receives the server\'s log lines after filtering, the environment details (versions, operating system, how WitBox is installed) and what you wrote yourself in the report conversation. It does not receive your chat history, the Brain or files. This happens before you approve publication, with your own model provider and on your own account (tokens).')),
      h('li', {}, T(`כדי להסיר issue שנשלח: כתבו תגובה עליו, או פתחו issue חדש ב-${ISSUES}, ובקשו להסיר אותו.`, `To have a sent issue removed: comment on it, or open a new issue at ${ISSUES}, and ask for it to be removed.`))));
}

function modelChoice(s) {
  const auto = s.model === 'auto-cheap' || s.model === 'auto-best';
  const mode = auto && !st.specific ? s.model : 'specific';
  const now = st.over.resolvedModel;
  return h('div', { class: 'srow plain', style: { display: 'block' } },
    h('div', {}, T('המודל שכותב את הדיווחים', 'The model that writes reports')),
    h('div', { class: 'tiny' }, T('המודל מקבל את שורות היומן אחרי הסינון, את נתוני הסביבה ואת מה שכתבתם לבוט הדיווח, בחשבון המודל שלכם (טוקנים). מודל רץ רק כשמבקשים דיווח.', 'The model receives the log lines after filtering, the environment details and what you wrote to the bug-report bot, on your own model account (tokens). A model runs only when you ask for a report.')),
    h('div', { class: 'row wrap', style: { marginTop: '8px' } },
      h('select', { class: 'in', style: { width: 'auto', maxWidth: '100%' }, 'aria-label': T('המודל שכותב את הדיווחים', 'The model that writes reports'), disabled: busy('settings'),
        onchange: (e) => { const v = e.target.value; if (v === 'specific') { st.specific = true; draw(); } else { st.specific = false; setBugs({ model: v }); } } },
        [['auto-cheap', T('אוטומטי — הזול ביותר', 'Automatic — the cheapest')], ['auto-best', T('אוטומטי — הטוב ביותר', 'Automatic — the best')], ['specific', T('מודל מסוים', 'A specific model')]].map(([k, l]) => h('option', { value: k, selected: k === mode }, l))),
      mode === 'specific' ? modelBtn({ value: auto ? '' : s.model, first: T('בחירת מודל…', 'Choose a model…'), title: T('המודל שכותב את הדיווחים', 'The model that writes reports'), only: (m) => /^p:/.test(m.id) || (!/^(addon|local):/.test(m.id) && !!S.claude?.loggedIn), // what the server can run a report on
        onpick: async (v) => { if (!v) return false; st.specific = false; await setBugs({ model: v }); } }) : null),
    h('div', { class: 'tiny', style: { marginTop: '8px' } }, now ? [mode === 'specific' && !auto && now !== s.model ? T('המודל שנבחר לא זמין כרגע. ', 'The chosen model is not available right now. ') : null, T('דיווח ייכתב עכשיו ב: ', 'A report would now be written by: '), h('b', {}, modelName(now))]
      : T('אין מודל מחובר. דיווח יורכב מהעובדות בלי מודל, ואפשר לקרוא אותו ולשלוח אותו כרגיל.', 'No model is connected. A report is put together from the facts without a model; you can read and send it as usual.')));
}

function mainPage() {
  const o = st.over, s = o.settings, on = s.enabled;
  const saved = o.reports.filter((r) => r.status === 'saved');
  const out = [
    h('p', { class: 'tiny', style: { margin: '-6px 4px 14px' } }, T('כשמשהו ב-WitBox נכשל, אפשר לשלוח למפתחים דיווח באג. שום דבר לא נשלח לפני שקראתם את הדיווח ואישרתם אותו.', 'When something in WitBox fails, you can send its developers a bug report. Nothing is sent before you have read the report and approved it.')),
    askCard(),
    h('div', { class: 'sgroup' },
      row(h('b', {}, T('הצעה לדווח על תקלות', 'Offer bug reports')), on ? T('פועל. כשמשהו נכשל תגיע התראה עם הצעה לכתוב דיווח. מודל רץ רק כשמבקשים.', 'On. When something fails you get a notification offering a report. A model runs only when you ask.') : T('כבוי. לא מוצע דיווח ושום דבר לא נשלח.', 'Off. No report is offered and nothing is sent.'),
        sw(on, (v) => setBugs(v ? { enabled: true } : { enabled: false, asked: true }), T('הצעה לדווח על תקלות', 'Offer bug reports'))),
      on ? modelChoice(s) : null),
    publicNote(), whatIsSent(),
    o.relayProblem ? h('div', { class: 'pverr', role: 'alert' }, T('אי אפשר לשלוח דיווחים כרגע: ', 'Reports cannot be sent right now: ') + o.relayProblem) : null,
  ];
  if (on) out.push(describeBox());
  // the failures the server noticed
  out.push(...group(T('תקלות שהשרת זיהה', 'Failures the server noticed'), o.incidents.length ? o.incidents.map((i) => h('div', { class: 'srow bugrow', 'data-sig': i.sig },
    h('div', { class: 'grow' }, h('div', { class: 'bugsum', dir: 'auto' }, i.summary), h('div', { class: 'tiny' }, [WHERE()[i.where] || i.where, i.count > 1 ? T(`${i.count} פעמים`, `${i.count} times`) : T('פעם אחת', 'once'), T('לאחרונה ', 'last ') + when(i.at)].join(' · '))),
    h('div', { class: 'row' },
      // one report per failure until it is sent; after that a recurrence can be reported again
      i.reported && o.reports.find((r) => r.id === i.reported)?.status !== 'sent' ? h('button', { class: 'btn sm', onclick: () => open(i.reported) }, T('פתיחת הדיווח', 'Open the report'))
        : h('button', { class: 'btn sm primary', disabled: !on || busy('inc:' + i.sig), title: on ? null : T('הפעילו דיווח באגים כדי לכתוב דיווח', 'Switch bug reports on to make a report'), onclick: () => act('inc:' + i.sig, async () => { const r = await post('/bugs/reports', { incident: i.sig }); open(r.id); }) }, busy('inc:' + i.sig) ? spin() : null, T('לכתוב דיווח', 'Make a report')),
      ibtn('x', T('הסרה מהרשימה', 'Dismiss'), () => act('dis:' + i.sig, () => del('/bugs/incidents/' + i.sig)))))) : [h('div', { class: 'srow muted small' }, T('לא נרשמו תקלות.', 'No failures were recorded.'))]));
  // the reports
  out.push(h('div', { class: 'row', style: { margin: '22px 4px 8px', alignItems: 'center' } }, h('h4', { class: 'sgt grow', style: { margin: 0 } }, T('הדיווחים', 'Reports')),
    saved.length ? h('button', { class: 'btn sm primary', disabled: !on || busy('send-saved') || !!o.relayProblem, onclick: () => sendSaved(saved.length) }, busy('send-saved') ? spin() : icon('send'), T(`שליחת כל השמורים (${saved.length})`, `Send all saved (${saved.length})`)) : null),
  h('div', { class: 'sgroup' }, o.reports.length ? o.reports.map((r) => h('button', { class: 'srow bugrep', 'data-id': r.id, onclick: () => open(r.id) },
    h('div', { class: 'grow' }, h('div', { dir: 'auto', class: 'bugsum' }, r.title || (r.status === 'working' ? T('הדיווח נכתב…', 'The report is being written…') : '—')),
      h('div', { class: 'tiny' }, [KIND()[r.kind] || r.kind, when(r.createdAt), r.status === 'sent' && r.sentAt ? T('נשלח ', 'sent ') + when(r.sentAt) : null].filter(Boolean).join(' · ')),
      r.status === 'failed' && r.error ? h('div', { class: 'tiny bad', dir: 'auto' }, r.error) : null),
    r.status === 'working' ? spin() : null, statusPill(r.status))) : [h('div', { class: 'srow muted small' }, T('אין דיווחים עדיין.', 'No reports yet.'))]));
  if (!on) out.push(h('p', { class: 'tiny', style: { marginTop: '10px' } }, T('כשהדיווח כבוי אפשר לקרוא ולמחוק דיווחים קיימים, אבל לא לכתוב או לשלוח.', 'While bug reports are off you can read and delete reports, but not write or send them.')));
  return out;
}

function describeBox() {
  if (!st.describing) return h('div', { class: 'row', style: { margin: '14px 0 4px' } }, h('button', { class: 'btn', onclick: () => { st.describing = true; draw(); root.querySelector('[data-comp="new"]')?.focus(); } }, icon('edit'), T('תיאור בעיה', 'Describe a problem')));
  const ta = h('textarea', { class: 'in', dir: 'auto', 'data-comp': 'new', maxLength: 4000, value: st.drafts.new || '', 'aria-labelledby': 'bugdesc-l', placeholder: T('למשל: הדשבורד נשאר ריק מאז העדכון של אתמול, במחשב ובטלפון', 'For example: the dashboard stays empty since yesterday\'s update, on the computer and on the phone'),
    oninput: (e) => { st.drafts.new = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) start(); } });
  const start = () => { const t = (st.drafts.new || '').trim(); if (!t) return ta.focus(); act('describe', async () => { const r = await post('/bugs/reports', { text: t }); st.drafts.new = ''; open(r.id); }); };
  return h('div', { class: 'card', style: { marginTop: '14px' } },
    h('label', { class: 'f', id: 'bugdesc-l', style: { marginTop: 0 } }, T('מה השתבש?', 'What went wrong?')),
    h('div', { class: 'tiny', style: { marginBottom: '8px' } }, T('כתבו במילים פשוטות מה קרה, איפה ומתי. בוט הדיווח עשוי לשאול כמה שאלות, אחת בכל פעם, ואז יכתוב דיווח מסודר.', 'Write in plain words what happened, where and when. The bug-report bot may ask a few questions, one at a time, and then writes an ordered report.')),
    ta,
    h('div', { class: 'pvnote', role: 'note' }, T('השיחה הזו עם בוט הדיווח נשלחת יחד עם הדיווח ותתפרסם. אל תכתבו בה פרטים אישיים.', 'This conversation with the bug-report bot is sent with the report and becomes public. Do not write personal details in it.')),
    h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '10px' } }, h('button', { class: 'btn sm', onclick: () => { st.describing = false; draw(); } }, T('ביטול', 'Cancel')),
      h('button', { class: 'btn sm primary', disabled: busy('describe'), onclick: start }, busy('describe') ? spin() : null, T('התחלה', 'Start'))));
}

// ---- one report
function reportPage() {
  const r = st.rep, o = st.over, on = o.settings.enabled;
  const head = h('button', { class: 'btn sm back', onclick: back, style: { marginBottom: '12px' } }, icon('back'), T('כל הדיווחים', 'All bug reports'));
  if (!r) return [head, h('div', { class: 'muted small' }, T('טוען…', 'Loading…'))];
  const editable = ['draft', 'saved', 'failed', 'question'].includes(r.status) && on;
  const out = [head,
    h('div', { class: 'row', style: { alignItems: 'flex-start', gap: '10px' } }, h('h3', { class: 'grow', dir: 'auto', style: { margin: '0 0 4px', fontSize: '17px', overflowWrap: 'anywhere' } }, r.title || T('דיווח חדש', 'A new report')), statusPill(r.status)),
    h('div', { class: 'tiny', style: { marginBottom: '10px' } }, [KIND()[r.kind], when(r.createdAt), r.usedModel ? T('נכתב ב: ', 'written by: ') + modelName(r.usedModel) : null].filter(Boolean).join(' · ')),
  ];
  if (r.status === 'sent') out.push(h('div', { class: 'card small', role: 'status' }, T('נשלח ', 'Sent ') + when(r.sentAt) + '. ', T('ה-issue הציבורי: ', 'The public issue: '),
    r.issueUrl ? h('a', { href: r.issueUrl, target: '_blank', rel: 'noopener noreferrer', dir: 'ltr', class: 'bugissue' }, r.issueNumber ? '#' + r.issueNumber : r.issueUrl) : '—',
    h('div', { class: 'tiny', style: { marginTop: '6px' } }, T(`כדי להסיר אותו: כתבו תגובה על ה-issue, או פתחו issue חדש ב-${ISSUES}, ובקשו להסיר אותו.`, `To have it removed: comment on the issue, or open a new issue at ${ISSUES}, and ask for it to be removed.`))));
  if (r.status === 'failed') out.push(h('div', { class: 'pverr', role: 'alert', dir: 'auto' }, T('השליחה נכשלה: ', 'The send failed: ') + (r.error || '')));
  else if (r.error) out.push(h('div', { class: 'pvnote', role: 'note', dir: 'auto' }, r.error));
  if (r.fallback) out.push(h('div', { class: 'pvnote', role: 'note' }, T('הדיווח הורכב בלי מודל', 'This report was put together without a model') + (r.fallbackReason ? ` (${WHY()[r.fallbackReason] || r.fallbackReason})` : '') + T('. הוא כולל את העובדות בלבד.', '. It holds the facts only.')));
  // the conversation: the bot's questions, the owner's answers and change requests
  if (r.conversation.length || editable || r.status === 'working') out.push(...group(T('השיחה עם בוט הדיווח', 'The conversation with the bug-report bot'), h('div', { class: 'srow plain', style: { display: 'block' } }, conversation(r), composer(r, editable))));
  if (r.status !== 'working' && r.status !== 'question' && (r.title || r.body)) out.push(...preview(r));
  out.push(actions(r, on));
  return out;
}

function conversation(r) {
  return h('div', { class: 'bugconv', role: 'log', 'aria-live': 'polite' },
    r.conversation.map((c) => h('div', { class: 'bugturn' + (c.role === 'user' ? ' you' : '') }, h('div', { class: 'tiny' }, c.role === 'user' ? T('אתם', 'You') : T('בוט הדיווח', 'Bug-report bot')), h('div', { dir: 'auto', class: 'bugtext' }, c.text))),
    r.status === 'working' ? h('div', { class: 'row small muted', role: 'status' }, spin(), r.body ? T('משנה את הדיווח…', 'Changing the report…') : T('כותב את הדיווח…', 'Writing the report…')) : null);
}

function composer(r, editable) {
  if (!editable) return r.status === 'working' ? null : r.status === 'sent' ? null : h('div', { class: 'tiny' }, T('הפעילו דיווח באגים כדי להמשיך את השיחה.', 'Switch bug reports on to continue the conversation.'));
  const q = r.status === 'question', key = 'r:' + r.id, b = 'chat:' + r.id;
  const go = () => { const t = (st.drafts[key] || '').trim(); if (!t) return; act(b, async () => { st.rep = await post(`/bugs/reports/${r.id}/chat`, { text: t }); st.drafts[key] = ''; }); };
  const id = 'bugc-' + r.id;
  return h('div', { style: { marginTop: '10px' } },
    h('label', { class: 'f', for: id, style: { marginTop: 0 } }, q ? T('התשובה שלכם', 'Your answer') : T('לבקש שינוי בדיווח', 'Ask for a change to the report')),
    h('textarea', { class: 'in', id, dir: 'auto', 'data-comp': key, maxLength: 4000, style: { minHeight: '64px' }, value: st.drafts[key] || '',
      placeholder: q ? T('התשובה במילים שלכם', 'Your answer, in your own words') : T('למשל: "תוריד את השורה על…"', 'For example: "remove the line about …"'),
      oninput: (e) => { st.drafts[key] = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) go(); } }),
    h('div', { class: 'row wrap', style: { marginTop: '8px' } }, h('div', { class: 'tiny grow' }, T('מה שכותבים כאן נשלח יחד עם הדיווח ויתפרסם.', 'What you write here is sent with the report and becomes public.')),
      h('button', { class: 'btn sm primary', disabled: busy(b), onclick: go }, busy(b) ? spin() : null, q ? T('תשובה', 'Answer') : T('בקשת שינוי', 'Ask for the change'))));
}

// ---- exactly what a send transmits: every field of payload, readable; and the raw JSON
const FIELD = () => ({ v: T('גרסת המבנה', 'Format version'), kind: T('סוג', 'Kind'), count: T('כמה פעמים', 'How often'), createdAt: T('נוצר', 'Created'),
  'env.version': 'WitBox', 'env.os': T('מערכת הפעלה', 'Operating system'), 'env.arch': T('ארכיטקטורה', 'Architecture'), 'env.node': 'Node.js', 'env.install': T('אופן ההתקנה', 'Installed as'), 'env.backend': T('המחשב של הבוטים', "The bots' computer") });
const GLOSS = () => ({ kind: KIND(), 'env.install': { systemd: T('שירות systemd', 'a systemd service'), plain: T('תהליך רגיל', 'a plain process') } });
const raw = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
function preview(r) {
  const p = r.payload || {}, F = FIELD(), G = GLOSS(), rows = [];
  const cell = (k, v) => { const g = k === 'createdAt' ? when(v) : G[k]?.[v]; rows.push(h('tr', {}, h('th', { scope: 'row' }, F[k] || k), h('td', { 'data-k': k, 'data-v': raw(v) }, h('bdi', { dir: 'ltr' }, raw(v)), g ? h('span', { class: 'muted' }, ' · ' + g) : null))); };
  // the known fields in a fixed order, then anything else the payload carries (nothing that is sent goes unseen)
  for (const k of ['kind', 'count', 'createdAt']) if (k in p) cell(k, p[k]);
  for (const [k, v] of Object.entries(p.env || {})) cell('env.' + k, v);
  if ('v' in p) cell('v', p.v);
  for (const [k, v] of Object.entries(p)) if (!['kind', 'count', 'createdAt', 'env', 'v', 'title', 'body', 'conversation'].includes(k)) cell(k, v);
  const conv = Array.isArray(p.conversation) ? p.conversation : [];
  const sentLabel = r.status === 'sent' ? T('מה שנשלח', 'What was sent') : T('מה שיישלח', 'What will be sent');
  return [h('h4', { class: 'sgt', id: 'bugprev-h' }, sentLabel),
    h('section', { class: 'sgroup bugprev', 'aria-labelledby': 'bugprev-h' },
      r.status === 'sent' ? null : h('div', { class: 'tiny', style: { padding: '12px 0 0' } }, T(`זה הדיווח כולו, בדיוק כפי שיישלח ויתפרסם כ-issue ציבורי ב-${ISSUES}. מה שלא מופיע כאן לא נשלח.`, `This is the whole report, exactly as it will be sent and published as a public issue at ${ISSUES}. Nothing that is not shown here is sent.`)),
      h('div', { class: 'bugfield' }, h('div', { class: 'tiny' }, T('כותרת', 'Title')), h('div', { class: 'bugtitle', dir: 'auto', 'data-k': 'title', 'data-v': p.title ?? '' }, p.title ?? '')),
      h('div', { class: 'bugfield' }, h('div', { class: 'tiny' }, T('תוכן', 'Body')), inertMd(p.body ?? '')),
      h('div', { class: 'bugfield' }, h('div', { class: 'tiny' }, T('פרטים', 'Details')), h('table', { class: 'bugenv' }, h('tbody', {}, rows))),
      h('div', { class: 'bugfield' }, h('div', { class: 'tiny' }, conv.length ? T('השיחה עם בוט הדיווח (נשלחת עם הדיווח)', 'The conversation with the bug-report bot (sent with the report)') : T('שיחה: לא נשלחת שיחה עם הדיווח הזה.', 'Conversation: none is sent with this report.')),
        conv.length ? h('div', { class: 'bugconv', 'data-k': 'conversation' }, conv.map((c, i) => h('div', { class: 'bugturn' + (c.role === 'user' ? ' you' : '') }, h('div', { class: 'tiny', 'data-k': `conversation.${i}.role`, 'data-v': c.role }, c.role === 'user' ? T('אתם', 'You') + ' (user)' : T('בוט הדיווח', 'Bug-report bot') + ' (bot)'), h('div', { class: 'bugtext', dir: 'auto', 'data-k': `conversation.${i}.text`, 'data-v': c.text }, c.text)))) : null),
      h('div', { class: 'bugfield' }, h('button', { class: 'btn sm', 'aria-expanded': String(st.raw), 'aria-controls': 'bugraw', onclick: () => { st.raw = !st.raw; draw(); } }, icon(st.raw ? 'eyeoff' : 'eye'), st.raw ? T('הסתרת הנתונים הגולמיים', 'Hide the raw data') : T('להציג בדיוק מה נשלח', 'Show exactly what is sent')),
        st.raw ? h('pre', { class: 'tooldetail bugraw', id: 'bugraw', tabindex: '0', 'aria-label': T('הנתונים שנשלחים, כפי שהם (JSON)', 'The data that is sent, as it is (JSON)') }, JSON.stringify(p, null, 2)) : null))];
}

function actions(r, on) {
  const b = [], canSend = on && ['draft', 'saved', 'failed'].includes(r.status) && !st.over.relayProblem;
  if (['draft', 'saved', 'failed'].includes(r.status)) {
    b.push(h('button', { class: 'btn primary', disabled: !canSend || busy('send:' + r.id), onclick: () => sendOne(r) }, busy('send:' + r.id) ? spin() : icon('send'), r.status === 'failed' ? T('שליחה שוב', 'Send again') : T('שליחה עכשיו', 'Send now')));
    if (r.status !== 'saved') b.push(h('button', { class: 'btn', disabled: busy('save:' + r.id), onclick: () => act('save:' + r.id, async () => { st.rep = await post(`/bugs/reports/${r.id}/save`); toast(T('נשמר. אפשר לשלוח אותו אחר כך עם "שליחת כל השמורים".', 'Saved. You can send it later with "Send all saved".')); }) }, T('שמירה לשליחה אחר כך', 'Save to send later')));
  }
  b.push(h('button', { class: 'btn danger', disabled: busy('del:' + r.id), onclick: () => removeReport(r) }, icon('trash'), T('מחיקה', 'Delete')));
  return h('div', { class: 'row wrap bugacts' }, b, !on && r.status !== 'sent' ? h('div', { class: 'tiny', style: { flexBasis: '100%' } }, T('הפעילו דיווח באגים כדי לשלוח.', 'Switch bug reports on to send.')) : null);
}

// a confirmation: a sheet (web/ui.js modal) that assistive technology announces as an alert dialog
const alertDlg = (sheet, o) => { const close = modal(sheet, o); sheet.setAttribute('role', 'alertdialog'); return close; };
/** The send confirmation: says plainly, before anything leaves, that the report becomes public. */
function confirmSend({ count = 1, conversation = false } = {}) {
  return new Promise((res) => {
    let done = false; const fin = (v) => { if (!done) { done = true; res(v); } close(); };
    const close = alertDlg(h('div', { class: 'sheet bugdlg', style: { width: 'min(500px,100%)' } }, h('div', { class: 'body' },
      h('h3', { style: { margin: '0 0 8px' } }, count > 1 ? T(`בדיקת ${count} הדיווחים לפני פרסום`, `Check the ${count} reports before publishing`) : T('בדיקת הדיווח לפני פרסום', 'Check the report before publishing')),
      h('p', { style: { margin: '0 0 8px' } }, count > 1
        ? T('אלה הדיווחים שיישלחו אם תאשר. הם יפורסמו ב־GitHub ויישארו גלויים לכולם גם לאחר סגירתם.', 'These are the reports that will be sent if you approve. They will be published on GitHub and stay visible to everyone, also after they are closed.')
        : T('זהו הדיווח שיישלח אם תאשר. הוא יפורסם ב־GitHub ויישאר גלוי לכולם גם לאחר סגירתו.', 'This is the report that will be sent if you approve. It will be published on GitHub and stay visible to everyone, also after it is closed.')),
      h('p', { class: 'small', style: { margin: '0 0 8px' } }, count > 1
        ? T('WitBox מסנן פרטים אישיים ורגישים, אבל הסינון עלול לפספס פרטים. לפני הפרסום, עבור על הדיווחים והסר כל מידע שאינך רוצה שיהיה פומבי. אם לא תאשר, דבר לא יישלח.', 'WitBox filters out personal and sensitive details, but the filter can miss some. Before publishing, go over the reports and remove anything you do not want to be public. If you do not approve, nothing is sent.')
        : T('WitBox מסנן פרטים אישיים ורגישים, אבל הסינון עלול לפספס פרטים. לפני הפרסום, עבור על הדיווח והסר כל מידע שאינך רוצה שיהיה פומבי. אם לא תאשר, דבר לא יישלח.', 'WitBox filters out personal and sensitive details, but the filter can miss some. Before publishing, go over the report and remove anything you do not want to be public. If you do not approve, nothing is sent.')),
      conversation ? h('p', { class: 'small', style: { margin: 0 } }, T('השיחה שלך עם בוט דיווח הבאגים מתפרסמת יחד עם הדיווח.', 'Your conversation with the bug-report bot is published with the report.')) : null),
      h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => fin(false) }, T('חזור לעריכה', 'Back to editing')), h('button', { class: 'btn primary', onclick: () => fin(true) }, T('פרסם דיווח פומבי', 'Publish a public report')))), { onclose: () => fin(false) });
  });
}
async function sendOne(r) {
  if (!await confirmSend({ conversation: (r.payload?.conversation || []).length > 0 })) return;
  await act('send:' + r.id, async () => {
    const v = await post(`/bugs/reports/${r.id}/send`); st.rep = v;
    if (v.ok) toast(T('נשלח. ה-issue הציבורי: ', 'Sent. The public issue: ') + (v.issueNumber ? '#' + v.issueNumber : v.issueUrl), 5000);
    else toast(T('לא נשלח: ', 'Not sent: ') + (v.error || ''), 6000);
  });
}
async function sendSaved(n) {
  const list = st.over.reports.filter((r) => r.status === 'saved');
  let withConv = false;
  try { withConv = (await Promise.all(list.map((r) => api('/bugs/reports/' + r.id)))).some((x) => (x.payload?.conversation || []).length); } catch {}
  if (!await confirmSend({ count: n, conversation: withConv })) return;
  await act('send-saved', async () => {
    const { results } = await post('/bugs/send-saved'), okN = results.filter((x) => x.ok).length;
    toast(okN === results.length ? T(`נשלחו ${okN} דיווחים`, `${okN} report(s) sent`) : T(`נשלחו ${okN} מתוך ${results.length}. השאר מסומנים "השליחה נכשלה".`, `${okN} of ${results.length} sent. The rest are marked "Failed".`), 6000);
  });
}
async function removeReport(r) {
  const ok = await new Promise((res) => { let done = false; const fin = (v) => { if (!done) { done = true; res(v); } close(); };
    const close = alertDlg(h('div', { class: 'sheet bugdlg', style: { width: 'min(440px,100%)' } }, h('div', { class: 'body' },
      h('p', { style: { margin: '4px 0 8px', fontSize: '16px' } }, T('למחוק את הדיווח מהשרת?', 'Delete this report from the server?')),
      r.status === 'sent' ? h('p', { class: 'small muted', style: { margin: 0 } }, T(`ה-issue הציבורי ב-GitHub נשאר. כדי להסיר אותו, כתבו תגובה עליו או פתחו issue חדש ב-${ISSUES}.`, `The public issue on GitHub stays. To have it removed, comment on it or open a new issue at ${ISSUES}.`)) : null),
      h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => fin(false) }, T('ביטול', 'Cancel')), h('button', { class: 'btn danger', onclick: () => fin(true) }, T('מחיקה', 'Delete')))), { onclose: () => fin(false) }); });
  if (!ok) return;
  await act('del:' + r.id, async () => { await del('/bugs/reports/' + r.id); if (st.openId === r.id) { st.openId = null; st.rep = null; } });
}

// ---- the report's markdown, drawn inert: text nodes only. A link, an image or HTML in it stays visible as the text it is.
export function inertMd(src) {
  const out = h('div', { class: 'bugmd', 'data-k': 'body', 'data-v': String(src) });
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  let para = null, list = null;
  const end = () => { para = null; list = null; };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], f = /^\s*(`{3,}|~{3,})(.*)$/.exec(l);
    if (f) { // a fenced block: everything up to the closing fence, as it is
      end(); const buf = [];
      while (++i < lines.length && !new RegExp('^\\s*' + f[1][0] + '{' + f[1].length + ',}\\s*$').test(lines[i])) buf.push(lines[i]);
      out.append(h('pre', { dir: 'ltr' }, h('code', {}, buf.join('\n'))));
      continue;
    }
    if (!l.trim()) { end(); continue; }
    let m;
    if ((m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l))) { end(); out.append(h(m[1].length <= 2 ? 'h4' : 'h5', { dir: 'auto' }, inline(m[2]))); continue; }
    if ((m = /^\s*(\d{1,3})[.)]\s+(.*)$/.exec(l)) || (m = /^\s*([-*+])\s+(.*)$/.exec(l))) {
      const ordered = /\d/.test(m[1]); para = null;
      if (!list || list.ordered !== ordered) { list = h(ordered ? 'ol' : 'ul', ordered && m[1] !== '1' ? { start: Number(m[1]) } : {}); list.ordered = ordered; out.append(list); }
      list.append(h('li', { dir: 'auto' }, inline(m[2]))); continue;
    }
    if ((m = /^\s*>\s?(.*)$/.exec(l))) { end(); out.append(h('blockquote', { dir: 'auto' }, inline(m[1]))); continue; }
    list = null;
    if (!para) { para = h('p', { dir: 'auto' }); out.append(para); } else para.append(h('br'));
    para.append(...inline(l));
  }
  return out;
}
// `code`, **bold** and _emphasis_ only; every piece is a text node
function inline(s) {
  const out = [], rx = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(?<![\w])_([^_\n]+)_(?![\w])/g;
  let at = 0, m;
  while ((m = rx.exec(s))) {
    if (m.index > at) out.push(s.slice(at, m.index));
    out.push(m[1] != null ? h('code', {}, m[1]) : m[2] != null ? h('b', {}, m[2]) : h('em', {}, m[3]));
    at = rx.lastIndex;
  }
  if (at < s.length) out.push(s.slice(at));
  return out;
}
