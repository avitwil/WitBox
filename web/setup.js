// The setup wizard: language and name, the network, model providers, the bots' computer, the apps, done.
// Every step can be skipped and re-entered; the checklist shows where things stand, read from the server
// (GET /api/setup, asked again every two seconds — the page works without the app's websocket, because on a fresh
// install it is served by the wizard's own loopback address, which has none; see server/setup.mjs).
// The same page is in the app at /setup (Settings → Setup wizard). The terminal twin is `witbox setup`.
import { S, T, h, icon, api, post, toast, applyPrefs, native } from './ui.js';
import { face, braid } from './duet.js';
import { providersView, loadProviders, modelBtn, P, connectorsWarning, connectorsHint, errText } from './providers.js';
import { qrMatrix } from './qr.mjs';

const root = document.getElementById('su');
const ORDER = ['profile', 'network', 'providers', 'computer', 'apps', 'done'];
const ADMIN = 'https://login.tailscale.com/admin/';
let V = null, cur = null, gone = false, timer = null, finished = null, nameDraft = null, limits = null, provBox = null;
let bugDraft; // the answer to the bug-report question, before Continue (undefined: not touched yet)

const names = () => ({
  profile: [T('שפה ושם', 'Language and name'), T('איך WitBox מדבר איתך', 'How WitBox talks to you')],
  network: [T('רשת', 'Network'), T('הכתובת הפרטית של WitBox', "WitBox's private address")],
  providers: [T('ספקי מודלים', 'Model providers'), T('על מה הבוטים רצים', 'What the bots run on')],
  computer: [T('המחשב של הבוטים', "The bots' computer"), T('שולחן עבודה משלהם', 'A desktop of their own')],
  apps: [T('האפליקציות', 'The apps'), T('טלפון, שעון ומחשב', 'Phone, watch and desktop')],
  done: [T('סיום', 'Finish'), T('סיכום ופתיחת WitBox', 'Summary, then open WitBox')],
});
const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
const code = (s) => h('code', {}, s);
const pill = (cls, text) => h('span', { class: 'pill ' + cls }, text);
const spin = () => h('i', { class: 'pvsp' });
const row = (title, sub, ctl) => h('div', { class: 'srow' }, h('div', { class: 'grow' }, h('div', {}, title), sub ? h('div', { class: 'tiny' }, sub) : null), ctl);
const copy = async (text) => { try { await navigator.clipboard.writeText(text); } catch { const t = h('textarea', { style: { position: 'fixed', opacity: 0 } }); t.value = text; document.body.append(t); t.select(); try { document.execCommand('copy'); } catch {} t.remove(); } toast(T('הועתק', 'Copied')); };
function qr(text) {
  const m = qrMatrix(text); if (!m) return null;
  const n = m.length, k = Math.max(2, Math.floor(440 / n)), cv = h('canvas', { class: 'su-qr', width: n * k, height: n * k, role: 'img', 'aria-label': T('קוד QR של הקישור', 'QR code of the link') }), g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, n * k, n * k); g.fillStyle = '#000';
  m.forEach((r, y) => r.forEach((on, x) => { if (on) g.fillRect(x * k, y * k, k, k); }));
  return cv;
}
const setLang = (l) => { S.lang = l; try { localStorage.cbLang = l; } catch {} document.documentElement.lang = l; document.documentElement.dir = l === 'he' ? 'rtl' : 'ltr'; document.title = 'WitBox · ' + T('הגדרה ראשונה', 'Setup'); };

// ---- talking to the server
// Inside the desktop app's Setup window (it opened this wizard on the loopback address itself): as soon as the
// server's tailnet address is known the app is told, so that from now on it connects there (docs/CLIENT_CONTRACT.md §2).
// Any other page gets {error: "unsupported"} from the app, and a browser has no bridge at all.
let toldUrl = '';
function tellApp(url) { if (!url || url === toldUrl || !native.available || !/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) return; toldUrl = url; native.call('setServerUrl', { url }).then((r) => { if (r?.error && r.error !== 'unsupported') toldUrl = ''; }).catch(() => { toldUrl = ''; }); }
function take(v) { V = v; S.models = v.models || []; S.settings = v.settings || {}; S.bots = []; tellApp(v.url); }
async function load() {
  try { take(await api('/setup')); }
  catch (e) { if (/403|404/.test(e.message) || finished) { gone = true; clearInterval(timer); if (!finished) paintGone(); } return false; }
  return true;
}
async function send(path, body) { take(await post('/setup' + path, body)); paint(); return V; }
let lastSig = '';
async function tick() {
  if (gone || finished || document.hidden) return;
  if (!await load()) return;
  const sig = JSON.stringify([V.steps, V.net, V.system, V.computer, V.providers, V.url]);
  if (sig !== lastSig) { lastSig = sig; paint({ soft: true }); }
}
window.addEventListener('cb-providers', async () => { await load(); paint({ soft: true }); });

// ---- the frame: checklist, step, bar
function go(id) { cur = id; history.replaceState(null, '', '#' + id); paint(); root.querySelector('.su-scroll')?.scrollTo(0, 0); }
const next = () => go(ORDER[Math.min(ORDER.length - 1, ORDER.indexOf(cur) + 1)]);
const stateOf = (id) => (id === 'done' ? (V.done ? 'done' : 'todo') : V.steps[id]);
function rail() {
  const N = names();
  return h('aside', { class: 'su-rail' },
    h('div', { class: 'su-brand' }, h('img', { src: '/assets/icon-96.png', alt: '' }), h('div', {}, h('b', {}, 'WitBox'), h('small', {}, T('הגדרה ראשונה', 'First-time setup')))),
    ORDER.map((id, i) => { const st = stateOf(id); return h('button', { class: 'su-step' + (id === cur ? ' on' : ''), onclick: () => go(id), 'aria-current': id === cur ? 'step' : null },
      h('span', { class: 'su-mark ' + st, title: { done: T('הושלם', 'Done'), skipped: T('דולג', 'Skipped'), running: T('בתהליך', 'In progress'), todo: T('עוד לא', 'Not yet') }[st] }, st === 'done' ? icon('check') : st === 'running' ? spin() : st === 'skipped' ? '–' : i + 1),
      h('span', { class: 'grow' }, h('b', {}, N[id][0]), h('small', {}, N[id][1]))); }),
    h('div', { class: 'su-foot' }, h('span', { class: 'grow' }, 'WitBox ' + V.version), h('button', { class: 'btn sm', onclick: () => saveLang(S.lang === 'he' ? 'en' : 'he') }, S.lang === 'he' ? 'English' : 'עברית')));
}
async function saveLang(l) { setLang(l); try { await send('/profile', { language: l, done: false }); } catch (e) { toast(errText(e.message)); paint(); } }

const PAGES = { profile, network, providers, computer, apps, done };
let pageEl = null, softFn = null, nav = null;
/** soft: the server's state changed while the step is open — only the parts that show state are redrawn, so nothing typed is lost. */
function paint({ soft = false } = {}) {
  if (!V || gone) return;
  if (finished) return paintFinished();
  if (soft && pageEl?.isConnected) { softFn?.(); root.querySelector('.su-rail')?.replaceWith(rail()); root.querySelector('.su-nav')?.replaceWith(nav()); return; }
  softFn = null; provBox = null;
  const page = PAGES[cur](), i = ORDER.indexOf(cur);
  pageEl = h('div', { class: 'su-page' }, h('div', { class: 'su-kicker' }, T(`שלב ${i + 1} מתוך ${ORDER.length}`, `Step ${i + 1} of ${ORDER.length}`)), page.body);
  // skip() is asked again whenever the state changes: a step that got done while it was open has nothing to skip
  nav = () => h('footer', { class: 'su-nav' },
    i > 0 ? h('button', { class: 'btn', onclick: () => go(ORDER[i - 1]) }, T('חזרה', 'Back')) : null, h('span', { class: 'grow' }),
    page.skip?.() ? h('button', { class: 'btn', onclick: async () => { try { await send('/step', { id: cur, state: 'skipped' }); } catch {} next(); } }, T('דלג', 'Skip')) : null,
    page.primary());
  root.replaceChildren(rail(), h('main', { class: 'su-main' }, h('div', { class: 'su-scroll' }, pageEl), nav()));
  root.querySelector('.su-step.on')?.scrollIntoView({ inline: 'center', block: 'nearest' }); // a phone shows the checklist as one scrolling row
}
const cont = (label, fn) => h('button', { class: 'btn primary', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { if (fn) await fn(); next(); } catch (er) { toast(errText(er.message), 5000); b.disabled = false; } } }, label || T('המשך', 'Continue'));

// ---- 1. language and name
function profile() {
  const name = h('input', { class: 'in', dir: 'auto', value: nameDraft ?? V.userName, maxLength: 60, autocomplete: 'given-name', placeholder: T('השם הפרטי שלך', 'Your first name'), oninput: (e) => { nameDraft = e.target.value; } });
  return { body: [
    h('div', { class: 'su-hero' }, face('idle', 104), braid('idle', 380, 60)),
    h('h1', {}, T('ברוכים הבאים ל-WitBox', 'Welcome to WitBox')),
    h('p', { class: 'lead' }, T('צוות של בוטים שרץ אצלך, על המחשב שלך, ונגיש רק לך. כמה דקות של הגדרה והוא מוכן. על שלבי הרשת, הספקים והמחשב אפשר לדלג ולחזור אליהם אחר כך.', 'A team of bots that runs on your own machine and is reachable only by you. A few minutes of setup and it is ready. The network, providers and computer steps can be skipped and picked up later.')),
    h('label', { class: 'f' }, T('שפת הממשק', 'Interface language')),
    h('div', { class: 'su-choice' }, [['he', 'עברית', 'Hebrew'], ['en', 'English', 'אנגלית']].map(([l, a, b]) => h('button', { class: S.lang === l ? 'on' : '', 'aria-pressed': S.lang === l, onclick: () => { nameDraft = name.value; saveLang(l); } }, a, h('small', {}, b)))),
    h('label', { class: 'f', style: { marginTop: '18px' } }, T('איך לקרוא לך?', 'What should the bots call you?')), name,
    h('div', { class: 'tiny', style: { marginTop: '6px' } }, T('הבוטים פונים אליך בשם הזה. אפשר לשנות בהגדרות.', 'The bots address you by this name. You can change it in Settings.')),
    bugQuestion(),
  ], primary: () => cont(null, async () => { await send('/profile', { language: S.lang, userName: name.value, ...(typeof bugDraft === 'boolean' ? { bugReports: bugDraft } : {}) }); nameDraft = null; }) };
}
// The same question as the installer's (install.sh). Not answering is fine: the app then asks once, in Settings.
function bugQuestion() {
  const br = V.bugReports || {}, val = bugDraft !== undefined ? bugDraft : br.asked ? !!br.enabled : null;
  const box = h('div', {});
  const draw = (v) => box.replaceChildren(
    h('label', { class: 'f', style: { marginTop: '18px' }, id: 'su-bug-l' }, T('דיווח באגים', 'Bug reports')),
    h('div', { class: 'tiny', style: { margin: '0 0 8px' } }, T('לאפשר דיווחי באגים ושגיאות שאין בהם מידע אישי ואין בהם היסטוריית שיחות, כדי לעזור לשפר את WitBox? שום דבר לא נשלח לפני שקראתם את הדיווח ואישרתם אותו, ודיווח שנשלח מתפרסם כ-issue ציבורי ב-GitHub. אפשר לשנות את זה אחר כך בהגדרות › דיווח באגים.', 'Allow bug and error reports that contain no personal information and no chat history, to help improve WitBox? Nothing is sent before you have read a report and approved it, and a report that is sent becomes a public issue on GitHub. You can change this later in Settings → Bug reports.')),
    h('div', { class: 'su-choice', role: 'group', 'aria-labelledby': 'su-bug-l' }, [[false, T('לא', 'No'), T('ברירת המחדל', 'The default')], [true, T('כן', 'Yes'), T('תמיד עם אישור שלכם', 'Always with your approval')]].map(([k, a, b]) => h('button', { class: v === k ? 'on' : '', 'aria-pressed': String(v === k), onclick: () => { bugDraft = k; draw(k); } }, a, h('small', {}, b)))));
  draw(val);
  return box;
}

// ---- 2. the network
function network() {
  const box = h('div', {});
  const draw = () => {
    const n = V.net, s = V.system;
    if (n.mode !== 'builtin') return box.replaceChildren(h('div', { class: 'sgroup' },
      row(T('סוג החיבור', 'Connection'), T('Tailscale שמותקן במחשב השרת (נבחר בהתקנה).', 'The Tailscale installed on the server machine (chosen at install).'), s.state === 'running' ? pill('ok', T('מחובר', 'Connected')) : s.installed ? pill('warn', T('לא מחובר', 'Not connected')) : pill('bad', T('לא מותקן', 'Not installed'))),
      s.state === 'running' ? row(T('הכתובת של WitBox', "WitBox's address"), T('פתח אותה מכל מכשיר שמחובר ל-Tailscale שלך.', 'Open it from any device signed in to your Tailscale.'), h('bdi', { class: 'small', dir: 'ltr' }, s.dnsName)) : null),
      s.state === 'running' ? null : h('div', { class: 'su-note' }, !s.installed ? [T('Tailscale לא נמצא במחשב השרת. התקן וחבר אותו (', 'Tailscale was not found on the server machine. Install and connect it ('), link('https://tailscale.com/download', 'tailscale.com/download'), T('), או עוברים לרשת המובנית: הרץ שוב את ההתקנה עם ', '), or switch to the built-in network: run the installer again with '), code('--net builtin'), '.']
        : [T('במחשב השרת הרץ ', 'On the server machine run '), code('sudo tailscale up'), T(' ופתח את הקישור שמופיע. המסך הזה יתעדכן לבד.', ' and open the link it prints. This screen updates by itself.')]));
    const st = { running: pill('ok', T('מחובר', 'Connected')), 'needs-login': pill('warn', T('מחכה להתחברות', 'Waiting for sign-in')), starting: pill('', n.waitingApproval ? T('מחכה לאישור', 'Waiting for approval') : T('מתחבר…', 'Connecting…')), error: pill('bad', T('תקלה', 'Problem')), stopped: pill('', T('כבוי', 'Stopped')) }[n.state] || pill('', n.state);
    const head = h('div', { class: 'sgroup' }, row(T('הרשת המובנית', 'The built-in network'), [T('WitBox מצטרף לרשת ה-Tailscale שלך בעצמו, כמכשיר בשם ', 'WitBox joins your Tailscale network by itself, as a device named '), h('bdi', { dir: 'ltr' }, n.hostname || 'witbox'), '.'], st));
    if (n.state === 'needs-login') return box.replaceChildren(head, h('div', { class: 'su-card su-center' },
      n.authUrl ? [h('ol', { class: 'su-ol' }, h('li', {}, T('פתח את הקישור, כאן או בטלפון (אפשר לסרוק).', 'Open the link, here or on your phone (you can scan it).')), h('li', {}, T('התחבר לחשבון Tailscale שלך (חשבון חינמי מספיק) ואשר את המכשיר.', 'Sign in to your Tailscale account (a free one is enough) and approve the device.')), h('li', {}, T('חזור לכאן. המסך יתעדכן לבד.', 'Come back here. This screen updates by itself.'))),
        h('div', { class: 'row', style: { justifyContent: 'center', flexWrap: 'wrap' } }, h('a', { class: 'btn primary', href: n.authUrl, target: '_blank', rel: 'noopener noreferrer' }, T('פתח את הקישור', 'Open the link')), h('button', { class: 'btn', onclick: () => copy(n.authUrl) }, T('העתק קישור', 'Copy link'))),
        qr(n.authUrl), h('div', { class: 'su-link' }, n.authUrl),
        h('div', { class: 'su-wait' }, spin(), T('מחכה לסיום ההתחברות בדפדפן…', 'Waiting for you to finish in the browser…')),
        h('div', { class: 'tiny' }, T('מי שפותח את הקישור הזה קובע לאיזו רשת השרת מצטרף: לא משתפים אותו.', 'Whoever opens this link decides which network the server joins: do not share it.'))]
        : h('div', { class: 'su-wait' }, spin(), T('מכין קישור התחברות…', 'Preparing a sign-in link…'))));
    if (n.state === 'error') return box.replaceChildren(head, h('div', { class: 'pverr', dir: 'auto' }, errText(n.error) || T('הרשת המובנית לא עלתה.', 'The built-in network did not start.')),
      h('button', { class: 'btn', onclick: async (e) => { e.currentTarget.disabled = true; try { await post('/net', { action: 'restart' }); } catch (er) { toast(errText(er.message)); } tick(); } }, icon('refresh'), T('נסה שוב', 'Try again')));
    if (n.state !== 'running') return box.replaceChildren(head, h('div', { class: 'su-card' }, n.waitingApproval
      ? h('div', {}, T('הרשת שלך דורשת אישור למכשירים חדשים. אשר את המכשיר ב', 'Your network asks for approval of new devices. Approve this one in the '), link(ADMIN + 'machines', T('רשימת המכשירים של Tailscale', 'Tailscale machines list')), T('. המסך יתעדכן לבד.', '. This screen updates by itself.'))
      : h('div', { class: 'su-wait' }, spin(), T('מתחבר לרשת…', 'Connecting to the network…'))));
    const when = n.keyExpiry ? new Date(n.keyExpiry) : null;
    box.replaceChildren(head, h('div', { class: 'sgroup' },
      row(T('הכתובת של WitBox', "WitBox's address"), T('פתח אותה מכל מכשיר שמחובר ל-Tailscale שלך.', 'Open it from any device signed in to your Tailscale.'), h('bdi', { class: 'small', dir: 'ltr' }, n.dnsName || n.hostname)),
      row(T('חיבור מאובטח (HTTPS)', 'Secure connection (HTTPS)'), n.httpsReady ? T('פעיל.', 'On.') : (n.certDomains || []).length ? T('התעודה בהנפקה. זה לוקח עד דקה.', 'The certificate is being issued. This takes up to a minute.') : T('עוד לא הופעל ברשת שלך.', 'Not enabled for your network yet.'), n.httpsReady ? pill('ok', T('פעיל', 'On')) : h('span', { class: 'su-wait' }, spin(), pill('warn', T('לא פעיל', 'Off')))),
      when ? row(T('תוקף החיבור', 'Connection valid until'), [when.toLocaleDateString(S.lang === 'he' ? 'he-IL' : 'en-GB') + '. ', T('כדי שהשרת לא יתנתק בתאריך הזה: ב', 'So that the server does not drop off on that date: in the '), link(ADMIN + 'machines', T('רשימת המכשירים', 'machines list')), T(', בתפריט של המכשיר, בחר Disable key expiry.', ", in this machine's menu, choose Disable key expiry.")]) : null),
      n.httpsReady ? null : h('div', { class: 'su-note' }, h('b', {}, T('פעולה חד-פעמית ב-Tailscale', 'A one-time switch in Tailscale')), h('div', {}, T('בלי HTTPS הדפדפן לא מאפשר מיקרופון והתראות, והאפליקציות לא מתחברות. פתח את ', 'Without HTTPS the browser allows no microphone and no notifications, and the apps do not connect. Open the '), link(ADMIN + 'dns', T('דף ה-DNS של Tailscale', 'Tailscale DNS page')), T(', הפעל MagicDNS ולחץ Enable HTTPS. WitBox מזהה את זה לבד וממשיך.', ', turn on MagicDNS and press Enable HTTPS. WitBox notices by itself and carries on.'))));
  };
  draw(); softFn = draw;
  return { body: [h('h1', {}, T('הרשת הפרטית שלך', 'Your private network')),
    h('p', { class: 'lead' }, T('WitBox לא פתוח לאינטרנט. מגיעים אליו רק דרך רשת Tailscale שלך, מהטלפון ומכל מחשב שמחובר אליה.', 'WitBox is not open to the internet. It is reached only through your own Tailscale network, from your phone and any computer signed in to it.')), box],
    skip: () => V.steps.network !== 'done', primary: () => cont() };
}

// ---- 3. model providers
function providers() {
  provBox = h('div', { class: 'su-prov' }); const pick = h('div', {});
  const draw = () => {
    const p = V.providers, any = p.working;
    pick.replaceChildren(
      any ? null : h('div', { class: 'su-note' }, T('צריך לפחות ספק אחד שעובד כדי שהבוטים יענו: מנוי (Claude, ChatGPT, Grok), מפתח API או מודל מקומי. "הוספת ספק" למעלה, או שורת Claude להתחברות עם המנוי.', 'At least one working provider is needed for the bots to answer: a subscription (Claude, ChatGPT, Grok), an API key or a local model. Use "Add provider" above, or the Claude row to sign in with your subscription.')),
      h('div', { class: 'sgroup' }, h('div', { class: 'srow pvaux' }, h('div', { class: 'grow' }, h('div', {}, T('המודל של הבוט הראשי', "The main bot's model")), h('div', { class: 'tiny' }, any ? T('אפשר לשנות לכל בוט בנפרד בהגדרות שלו.', "Each bot's model can be changed in its own settings.") : T('נבחר אחרי שתחבר ספק.', 'Chosen once a provider is connected.'))),
        any ? modelBtn({ sm: true, value: p.defaultModel === 'auto' ? '' : p.defaultModel, title: T('המודל של הבוט הראשי', "The main bot's model"), first: p.claude.loggedIn ? T('אוטומטי (Claude בוחר לפי המשימה)', 'Automatic (Claude picks per task)') : undefined, only: (m) => m.engine !== 'claude' || m.group !== 'Claude' || p.claude.loggedIn,
          onpick: async (v) => { // the same question as everywhere a bot's model changes: what happens to the connectors of the Claude account
            const cur = p.defaultModel && p.defaultModel !== 'auto' ? p.defaultModel : '', main = { name: T('הבוט הראשי', 'the main bot'), modelMode: cur ? 'manual' : 'auto', model: cur, claudeConnectors: [T('כל שירות שמחובר לחשבון Claude שלך (מייל, יומן ועוד)', 'every service connected to your Claude account (mail, calendar and more)')] };
            if (!await connectorsWarning(main, v || S.settings.autoModels || [])) return false;
            try { await send('/model', { model: v || 'auto' }); } catch (e) { toast(errText(e.message), 5000); return false; } } }) : pill('', T('אין עדיין', 'None yet')))),
      any && p.modelOk && connectorsHint(p.defaultModel === 'auto' ? '' : p.defaultModel, p.defaultModel === 'auto') ? h('div', { class: 'su-note', role: 'note' }, connectorsHint(p.defaultModel === 'auto' ? '' : p.defaultModel, p.defaultModel === 'auto')) : null,
      any && !p.modelOk ? h('div', { class: 'tiny', style: { margin: '2px 4px' } }, T('לא נבחר מודל: בסיום ייבחר הראשון שמתאים.', 'No model chosen: the first one that fits is picked when you finish.')) : null);
  };
  providersView(provBox); draw(); softFn = draw;
  return { body: [h('h1', {}, T('על מה הבוטים רצים', 'What the bots run on')),
    h('p', { class: 'lead' }, T('חבר מנוי קיים, מפתח API או מודל מקומי שרץ אצלך. ההתחברות למנוי נעשית ישירות מול הספק; WitBox לא רואה סיסמה. מפתחות נשמרים מוצפנים בשרת בלבד.', 'Connect an existing subscription, an API key, or a local model on your own machine. A subscription is signed in directly with its vendor; WitBox sees no password. Keys are stored encrypted on the server only.')),
    provBox, pick], skip: () => !V.providers.working, primary: () => cont() };
}

// ---- 4. the bots' computer
function computer() {
  const box = h('div', {}), c0 = V.computer;
  limits ||= { cpus: c0.cpus, memGb: c0.memGb };
  const num = (k, max) => h('input', { class: 'in', type: 'number', min: 1, max, step: 1, inputMode: 'numeric', value: limits[k], oninput: (e) => { limits[k] = e.target.value; } });
  const form = c0.choice === 'none' ? null : h('div', { class: 'su-card' }, h('h3', {}, c0.perBot ? T('משאבים לכל בוט', 'Resources per bot') : T('משאבים למחשב המשותף', 'Resources for the shared computer')),
    h('p', { class: 'tiny' }, T(`במחשב הזה: ${c0.host.cpus} ליבות, ${c0.host.memGb} GB זיכרון. `, `This machine has ${c0.host.cpus} cores and ${c0.host.memGb} GB of memory. `) + T('שינוי נכנס לתוקף בהפעלה הבאה של השרת.', 'A change takes effect the next time the server starts.')),
    h('div', { class: 'su-two', style: { marginTop: '12px' } }, h('div', {}, h('label', { class: 'f' }, T('ליבות מעבד', 'CPU cores')), num('cpus', c0.host.cpus)), h('div', {}, h('label', { class: 'f' }, T('זיכרון (GB)', 'Memory (GB)')), num('memGb', c0.host.memGb))),
    h('div', { class: 'row', style: { marginTop: '12px' } }, h('button', { class: 'btn sm', onclick: async () => { try { await send('/computer', { cpus: Number(limits.cpus), memGb: Number(limits.memGb) }); limits = null; toast(T('נשמר', 'Saved')); paint(); } catch (e) { toast(errText(e.message), 5000); } } }, T('שמור', 'Save'))));
  const draw = () => {
    const c = V.computer, b = c.build;
    const kind = { vm: [T('מכונה וירטואלית משותפת', 'One shared virtual machine'), T('מחשב Ubuntu מלא אחד, עם משתמש ושולחן עבודה לכל בוט. הבידוד החזק ביותר.', 'One full Ubuntu computer, with a user and a desktop per bot. The strongest isolation.')],
      containers: [T('מחשב קטן לכל בוט (קונטיינרים)', 'A small computer per bot (containers)'), T('לכל בוט שולחן עבודה משלו בקונטיינר. למחשבים שלא יכולים להריץ מכונה וירטואלית.', 'Each bot gets its own desktop in a container. For machines that cannot run a virtual machine.')],
      none: [T('בלי מחשב לבוטים', 'No computer for the bots'), T('הבוטים משוחחים, זוכרים ומשתמשים בקונקטורים, אבל לא גולשים ולא מריצים תוכנות.', 'The bots chat, remember and use connectors, but do not browse or run programs.')] }[c.choice];
    const st = c.choice === 'none' ? pill('', T('לא נבחר', 'Not chosen')) : c.ready ? pill('ok', T('מוכן', 'Ready')) : b.state === 'running' ? pill('acc', T('בבנייה', 'Building')) : b.state === 'failed' ? pill('bad', T('הבנייה נכשלה', 'Build failed')) : pill('warn', T('עוד לא נבנה', 'Not built yet'));
    box.replaceChildren(h('div', { class: 'sgroup' }, row(kind[0], kind[1], st)),
      c.choice === 'none' ? h('div', { class: 'su-note' }, T('כדי להוסיף מחשב לבוטים הרץ שוב את ההתקנה במחשב השרת עם ', "To add a computer for the bots, run the installer again on the server machine with "), code('--pc containers'), T(' או ', ' or '), code('--pc vm'), '.')
        : c.ready ? h('div', { class: 'su-note ok' }, T('המחשב של הבוטים מוכן לעבודה.', "The bots' computer is ready."))
        : b.state === 'running' ? h('div', { class: 'su-card' }, h('h3', {}, T('בונה ברקע', 'Building in the background') + ' · ' + b.pct + '%'), h('div', { class: 'su-bar', role: 'progressbar', 'aria-valuenow': b.pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: { width: b.pct + '%' } })), h('div', { class: 'su-line' }, b.line || '…'),
            h('p', { class: 'small muted' }, c.choice === 'vm' ? T('הבנייה לוקחת 20 עד 40 דקות. אין צורך לחכות: אפשר להמשיך ולסיים, WitBox עובד בינתיים, והמחשב יהיה זמין כשהבנייה תסתיים.', 'The build takes 20 to 40 minutes. No need to wait: carry on and finish; WitBox works meanwhile, and the computer becomes available when the build ends.') : T('הבנייה לוקחת כמה דקות. אפשר להמשיך בינתיים.', 'The build takes a few minutes. You can carry on meanwhile.')))
        : h('div', { class: 'su-card' }, b.state === 'failed' ? h('div', { class: 'pverr', dir: 'auto', style: { marginTop: 0 } }, errText(b.error) || T('הבנייה נכשלה.', 'The build failed.')) : null,
            c.canBuild ? [h('p', { class: 'small muted', style: { marginBottom: '12px' } }, c.choice === 'vm' ? T('הבנייה מורידה כ-600MB ואורכת 20 עד 40 דקות, ברקע.', 'The build downloads about 600 MB and takes 20 to 40 minutes, in the background.') : T('הבנייה מורידה כ-1.5GB ואורכת כמה דקות, ברקע.', 'The build downloads about 1.5 GB and takes a few minutes, in the background.')),
              h('button', { class: 'btn primary', onclick: async (e) => { e.currentTarget.disabled = true; try { await send('/computer/build', {}); } catch (er) { toast(errText(er.message), 6000); paint(); } } }, b.state === 'failed' ? T('נסה שוב', 'Try again') : T('בנה עכשיו', 'Build now'))]
              : h('p', { class: 'small', dir: 'auto' }, c.why === 'no-kvm' ? T('המחשב הזה לא יכול להריץ מכונה וירטואלית (אין ‎/dev/kvm). אפשר לעבור לקונטיינרים: הרץ שוב את ההתקנה עם ', 'This machine cannot run a virtual machine (no /dev/kvm). Containers work instead: run the installer again with ') : (c.problem || '') + ' ', c.why === 'no-kvm' ? code('--pc containers') : null)));
  };
  draw(); softFn = draw;
  return { body: [h('h1', {}, T('המחשב של הבוטים', "The bots' computer")),
    h('p', { class: 'lead' }, T('כדי לגלוש, להפעיל תוכנות ולעבוד עם קבצים הבוטים מקבלים מחשב משלהם, נפרד מהמחשב שלך. סוג המחשב נבחר בהתקנה.', 'To browse, run programs and work with files the bots get a computer of their own, separate from yours. Its kind was chosen at install.')), box, form],
    skip: () => V.steps.computer === 'todo', primary: () => cont() };
}

// ---- 5. the apps
function apps() {
  const box = h('div', {});
  const draw = () => {
    const u = V.apps.url, f = (name) => V.apps.files.includes(name), dl = (name) => (u || '') + '/downloads/' + name;
    box.replaceChildren(
      u ? h('div', { class: 'su-card su-center' }, h('b', {}, T('פתח את WitBox בטלפון', 'Open WitBox on your phone')), qr(u), h('div', { class: 'su-link' }, u),
          h('div', { class: 'small muted' }, T('קודם התקן בטלפון את אפליקציית Tailscale והתחבר לאותו חשבון. אחר כך סרוק, או הקלד את הכתובת באפליקציית WitBox.', 'First install the Tailscale app on the phone and sign in to the same account. Then scan, or type the address into the WitBox app.')),
          h('button', { class: 'btn sm', onclick: () => copy(u) }, T('העתק כתובת', 'Copy address')))
        : h('div', { class: 'su-note' }, T('הכתובת של WitBox תופיע כאן אחרי שהרשת מחוברת (שלב 2).', "WitBox's address appears here once the network is connected (step 2).")),
      h('h4', { class: 'sgt', style: { margin: '18px 4px 8px' } }, T('האפליקציות', 'The apps')),
      h('div', { class: 'su-apps' },
        [['WitBox.apk', 'Android', T('טלפון וטאבלט', 'Phone and tablet')], ['WitBox-wear.apk', 'Wear OS', T('שעון חכם', 'Smartwatch')], ['WitBox-Setup.exe', 'Windows', T('מתקין לאפליקציית שולחן העבודה', 'Installer of the desktop app')], ['witbox-linux-x86_64', 'Linux', T('אפליקציית שולחן העבודה', 'The desktop app')]]
          .filter(([n]) => f(n)).map(([n, t, s]) => h('a', u ? { href: dl(n), target: '_blank', rel: 'noopener noreferrer' } : { href: V.apps.site, target: '_blank', rel: 'noopener noreferrer' }, h('b', {}, t), h('small', {}, s))),
        h('a', { href: V.apps.site, target: '_blank', rel: 'noopener noreferrer' }, h('b', {}, 'witbox.avitwil.io'), h('small', {}, T('כל ההורדות וההוראות', 'All downloads and guides')))),
      h('p', { class: 'tiny', style: { margin: '10px 4px' } }, T('ההורדות מהשרת שלך עובדות ממכשיר שמחובר ל-Tailscale שלך. iPhone ו-Mac: פתח את הכתובת בדפדפן והוסף למסך הבית.', 'Downloads from your own server work from a device signed in to your Tailscale. iPhone and Mac: open the address in the browser and add it to the home screen.')));
  };
  draw(); softFn = draw;
  return { body: [h('h1', {}, T('WitBox בכל מכשיר', 'WitBox on every device')), h('p', { class: 'lead' }, T('אותו WitBox בדפדפן, בטלפון, בשעון ובמחשב. כולם מתחברים לשרת שלך דרך הרשת הפרטית.', 'The same WitBox in the browser, on the phone, the watch and the desktop. All of them connect to your server through the private network.')), box],
    primary: () => cont(null, async () => { if (V.steps.apps !== 'done') await send('/step', { id: 'apps', state: 'done' }); }) };
}

// ---- 6. done
function done() {
  const box = h('div', {}), N = names();
  const draw = () => {
    const words = { done: [T('הושלם', 'Done'), 'ok'], skipped: [T('דולג', 'Skipped'), ''], running: [T('בתהליך', 'In progress'), 'acc'], todo: [T('עוד לא', 'Not yet'), 'warn'] };
    box.replaceChildren(h('div', { class: 'sgroup su-sum' }, ORDER.slice(0, 5).map((id) => { const w = words[V.steps[id]]; return h('button', { class: 'srow', onclick: () => go(id) }, h('div', { class: 'grow' }, N[id][0]), pill(w[1], w[0]), icon('chev')); })),
      V.providers.working ? null : h('div', { class: 'su-note' }, T('עוד לא חובר ספק מודלים. בלי ספק הבוטים לא יכולים לענות, ולכן אי אפשר לסיים בלעדיו.', 'No model provider is connected yet. Without one the bots cannot answer, so setup cannot be finished without it.'), ' ', h('a', { href: '#providers', onclick: (e) => { e.preventDefault(); go('providers'); } }, T('לחיבור ספק', 'Connect a provider'))),
      V.steps.network === 'done' ? null : h('div', { class: 'su-note' }, T('הרשת עוד לא מחוברת: עד אז אפשר להגיע ל-WitBox רק ממחשב השרת.', 'The network is not connected yet: until then WitBox is reachable only from the server machine.')));
  };
  draw(); softFn = draw;
  return { body: [h('h1', {}, V.pending ? T('כמעט שם', 'Almost there') : T('ההגדרה הושלמה', 'Setup is complete')),
    h('p', { class: 'lead' }, V.pending ? T('בלחיצה על "סיום" נוצר הבוט הראשי שלך ו-WitBox נפתח. לכל שלב אפשר לחזור אחר כך מההגדרות.', 'Pressing Finish creates your main bot and opens WitBox. Every step can be revisited later from Settings.') : T('אפשר לחזור לכל שלב ולשנות. השינויים נשמרים מיד.', 'Any step can be revisited and changed. Changes are saved at once.')), box],
    primary: () => (V.pending ? h('button', { class: 'btn primary', disabled: !V.providers.working, onclick: async (e) => { e.currentTarget.disabled = true; try { finished = await post('/setup/finish', {}); clearInterval(timer); paint(); } catch (er) { toast(errText(er.message), 6000); e.currentTarget.disabled = false; } } }, T('סיום', 'Finish'))
      : h('a', { class: 'btn primary', href: '/' }, T('חזרה ל-WitBox', 'Back to WitBox'))) };
}
// After Finish. From the wizard's own loopback address the app is somewhere else (the tailnet address), and this
// address has just been closed: everything shown here came with the answer to the last request.
function paintFinished() {
  const f = finished, here = !f.url || location.origin === f.url || !/^(127\.0\.0\.1|localhost)$/.test(location.hostname);
  root.replaceChildren(h('main', { class: 'su-main', style: { gridColumn: '1/-1' } }, h('div', { class: 'su-scroll' }, h('div', { class: 'su-page su-center', style: { paddingTop: '6vh' } },
    h('div', { class: 'su-done' }, icon('check')), h('h1', {}, T('WitBox מוכן', 'WitBox is ready')),
    h('p', { class: 'lead', style: { margin: 0 } }, f.mainBot ? T(`הבוט הראשי שלך, ${f.mainBot.name}, מחכה לך.`, `Your main bot, ${f.mainBot.name}, is waiting for you.`) : ''),
    here ? h('a', { class: 'btn primary', href: '/' }, T('פתח את WitBox', 'Open WitBox'))
      : f.url ? [h('a', { class: 'btn primary', href: f.url }, T('פתח את WitBox', 'Open WitBox')), qr(f.url), h('div', { class: 'su-link' }, f.url),
          h('div', { class: 'small muted', style: { maxWidth: '52ch' } }, T('הכתובת נפתחת ממכשיר שמחובר ל-Tailscale שלך. כתובת ההגדרה המקומית נסגרה; להגדרות נוספות: הגדרות › כללי › אשף ההגדרה, או witbox setup במחשב השרת.', 'The address opens from a device signed in to your Tailscale. The local setup address is now closed; for more setup: Settings › General › Setup wizard, or witbox setup on the server machine.'))]
        : h('div', { class: 'su-note', style: { maxWidth: '56ch' } }, T('הרשת עוד לא מחוברת, ולכן אין עדיין כתובת לפתוח. במחשב השרת הרץ ', 'The network is not connected yet, so there is no address to open. On the server machine run '), code('witbox setup network'), T(' ואחר כך ', ' and then '), code('witbox url'), '.')))));
}
function paintGone() {
  document.body.append(h('div', { class: 'su-gone' }, h('div', { class: 'su-center' }, h('h1', { style: { margin: 0, fontSize: '22px' } }, T('הקישור הזה כבר לא פעיל', 'This link is no longer active')),
    h('p', { class: 'muted', style: { maxWidth: '46ch', margin: 0 } }, T('ההגדרה הסתיימה, או שהשרת הופעל מחדש. במחשב השרת הרץ witbox setup url לקישור עדכני, או פתח את WitBox בכתובת הרגילה שלו.', 'Setup was finished, or the server was restarted. On the server machine run witbox setup url for a current link, or open WitBox at its usual address.')))));
}

// ---- start
applyPrefs();
setLang(S.lang);
if (await load()) {
  let hasLang = false; try { hasLang = !!localStorage.cbLang; } catch {}
  if (!hasLang || V.pending) setLang(V.language);
  const want = location.hash.slice(1);
  cur = ORDER.includes(want) ? want : V.pending ? (ORDER.find((id) => id !== 'done' && V.steps[id] === 'todo') || 'done') : 'done';
  paint();
  timer = setInterval(tick, 2000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
} else if (!gone) root.replaceChildren(h('p', { class: 'muted', style: { padding: '40px', gridColumn: '1/-1' } }, T('השרת לא עונה. נסה שוב בעוד רגע.', 'The server is not answering. Try again in a moment.')));
