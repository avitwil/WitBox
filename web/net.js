// Settings → the "Security" block: who is let in, and how this server is on the tailnet. With the system Tailscale
// (the default) that is one line; with the built-in network (NET_MODE=builtin, server/net.mjs) it shows the state of
// WitBox's own tailnet device: its name, whether HTTPS is ready and what to do when it is not, when its key expires,
// and the way out. The block redraws itself when the server says the network changed.
import { S, T, h, api, post, toast, confirmDlg } from './ui.js';
import { errText } from './providers.js';

let net = null, box = null;
window.addEventListener('cb-net', (e) => { net = e.detail || net; if (box?.isConnected) draw(); });
const row = (title, sub, ctl) => h('div', { class: 'srow' }, h('div', { class: 'grow' }, h('div', {}, title), sub ? h('div', { class: 'tiny' }, sub) : null), ctl);
const pill = (cls, text) => h('span', { class: 'pill ' + cls }, text);
const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
const ADMIN = 'https://login.tailscale.com/admin/';

function draw() {
  const who = h('b', { dir: 'ltr' }, (S.settings.allowedLogins || []).join(', '));
  const first = row(h('span', { class: 'small muted' }, T('השרת לא פותח אף פורט שנגיש מחוץ למחשב הזה. מגיעים אליו רק דרך Tailscale (HTTPS), בזהות: ', 'The server opens no port that can be reached from outside this machine. It is reached only through Tailscale (HTTPS), as: '), who));
  if (!net || net.mode !== 'builtin') return box.replaceChildren(first, net ? row(T('חיבור לרשת', 'Network connection'), T('דרך Tailscale שמותקן במחשב השרת.', 'Through the Tailscale installed on the server machine.')) : null);
  const n = net, st = { running: pill('ok', T('מחובר', 'Connected')), 'needs-login': pill('warn', T('מחכה להתחברות', 'Waiting for sign-in')), starting: pill('', n.waitingApproval ? T('מחכה לאישור', 'Waiting for approval') : T('מתחבר…', 'Connecting…')), error: pill('bad', T('תקלה', 'Problem')), stopped: pill('', T('כבוי', 'Stopped')) }[n.state] || pill('', n.state);
  const stSub = n.state === 'needs-login' ? T('השרת עוד לא חלק מהרשת שלך. במחשב השרת הרץ: witbox net, ופתח את הקישור שמופיע.', 'The server is not on your tailnet yet. On the server machine run: witbox net, and open the link it shows.')
    : n.waitingApproval ? [T('הרשת שלך דורשת אישור למכשירים חדשים. אשר את המכשיר ב', 'Your tailnet asks for approval of new devices. Approve this one in the '), link(ADMIN + 'machines', T('רשימת המכשירים של Tailscale', 'Tailscale machines list')), '.']
    : errText(n.error) || T('WitBox מחובר לרשת בעצמו, בלי Tailscale מותקן במחשב השרת.', 'WitBox is on the tailnet by itself, with no Tailscale installed on the server machine.');
  const when = n.keyExpiry ? new Date(n.keyExpiry) : null, days = when ? Math.round((when - Date.now()) / 864e5) : null;
  box.replaceChildren(first,
    row(T('חיבור לרשת', 'Network connection'), stSub, st),
    n.state === 'running' ? row(T('הכתובת של WitBox', 'WitBox\'s address'), [h('bdi', { dir: 'ltr' }, n.dnsName || n.hostname), (n.tailnetIPs || [])[0] ? [' · ', h('bdi', { dir: 'ltr' }, n.tailnetIPs[0])] : null]) : null,
    n.state === 'running' ? row(T('חיבור מאובטח (HTTPS)', 'Secure connection (HTTPS)'),
      n.httpsReady ? T('פעיל. הדפדפן והאפליקציות מתחברים בכתובת מאובטחת.', 'On. Browsers and the apps connect to a secure address.')
        : (n.certDomains || []).length ? T('התעודה בהנפקה. זה לוקח עד דקה.', 'The certificate is being issued. This takes up to a minute.')
          : [T('עוד לא פעיל: ברשת שלך לא הופעלו תעודות HTTPS. בלי זה הדפדפן לא יאפשר מיקרופון והתראות. הפעל MagicDNS ו-HTTPS Certificates ב', 'Not on yet: HTTPS certificates are not enabled for your tailnet. Without them the browser allows no microphone and no notifications. Enable MagicDNS and HTTPS Certificates on the '), link(ADMIN + 'dns', T('דף ה-DNS של Tailscale', 'Tailscale DNS page')), T(', והשרת ימשיך לבד.', ', and the server carries on by itself.')],
      n.httpsReady ? pill('ok', T('פעיל', 'On')) : pill('warn', T('לא פעיל', 'Off'))) : null,
    n.state === 'running' && when ? row(T('תוקף החיבור', 'Connection valid until'), [T('עד ', '') + when.toLocaleDateString(S.lang === 'he' ? 'he-IL' : 'en-GB') + '. ', T('אחרי התאריך הזה השרת יתנתק ויבקש התחברות חדשה. כדי שזה לא יקרה: ב', 'After that date the server drops off and asks for a new sign-in. To prevent it: in the '), link(ADMIN + 'machines', T('רשימת המכשירים של Tailscale', 'Tailscale machines list')), T(', בתפריט של המכשיר הזה, בחר Disable key expiry.', ', in this machine\'s menu, choose Disable key expiry.')], days != null && days < 14 ? pill('warn', (days === 1 ? T('עוד יום אחד', '1 day left') : days <= 0 ? T('פג היום', 'Expires today') : T(`עוד ${days} ימים`, `${days} days left`))) : null) : null,
    n.state === 'running' || n.state === 'needs-login' || n.state === 'error' ? row(h('b', { style: { color: 'var(--bad)' } }, T('ניתוק השרת מהרשת', 'Disconnect this server from the tailnet')), T('מוחק את ההתחברות של השרת ל-Tailscale. אחרי זה אי אפשר להגיע ל-WitBox מהטלפון או ממחשב אחר עד שמתחברים מחדש במחשב השרת.', 'Deletes the server\'s Tailscale sign-in. After that WitBox cannot be reached from a phone or another computer until you sign in again on the server machine.'),
      h('button', { class: 'btn sm danger', onclick: async (e) => {
        if (!await confirmDlg(T('לנתק את השרת מהרשת? החיבור שלך ל-WitBox ייפסק מיד, והדרך היחידה לחזור היא להריץ witbox net במחשב השרת ולהתחבר מחדש.', 'Disconnect this server from the tailnet? Your connection to WitBox ends at once, and the only way back is to run witbox net on the server machine and sign in again.'), T('נתק', 'Disconnect'), true)) return;
        e.currentTarget.disabled = true; try { await post('/net', { action: 'logout' }); } catch {} toast(T('השרת נותק מהרשת', 'The server was disconnected from the tailnet'), 6000); // the answer may never arrive: the request travels over the connection being cut
      } }, T('נתק', 'Disconnect'))) : null);
}

/** The rows of the Security group; fetches the network state and keeps itself up to date. */
export function netGroup() {
  box = h('div', { class: 'sgroup' }); draw();
  api('/net').then((r) => { net = r; if (box.isConnected) draw(); }).catch(() => {}); // a server before 1.18 has no /api/net: the one line stays
  return box;
}
