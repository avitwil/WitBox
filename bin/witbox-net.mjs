// `witbox net`: reads the answer of GET /api/net on stdin (bin/witbox fetches it over the server's unix socket) and
// prints it for a person at the server's terminal — above all the login link, with a QR code to scan with a phone,
// since before the first login nobody can reach the web app.
import { qrMatrix } from '../web/qr.mjs';

let s = ''; for await (const d of process.stdin) s += d;
let n; try { n = JSON.parse(s); } catch { console.error('The WitBox server did not answer (is it running? witbox status)'); process.exit(1); }
if (n.error && !n.mode) { console.error(n.error); process.exit(1); }
const row = (k, v) => console.log((k + ':').padEnd(14) + v);
const ONLY_LINK = process.argv[2] === 'link'; // the installer shows only the link and its QR code, inside its own text
if (ONLY_LINK) { if (!n.authUrl) process.exit(1); }
else if (n.mode !== 'builtin') { console.log('network: the system Tailscale (tailscale serve). Nothing to sign in here.\nTo let WitBox join the tailnet by itself, run the installer again with --net builtin (from the install folder: ./install.sh --net builtin, with --dir when it is not /opt/witbox). Editing NET_MODE in data/config.env by hand is not enough.'); process.exit(0); }
const WORDS = { 'needs-login': 'waiting for you to sign in', starting: n.waitingApproval ? 'waiting for the device to be approved in the Tailscale admin console' : 'starting', running: 'connected', error: 'error', stopped: 'stopped' };
if (!ONLY_LINK) {
row('network', 'built in (WitBox is its own tailnet device)');
row('state', WORDS[n.state] || n.state);
if (n.error) row('problem', n.error);
}
if (n.state === 'running') {
  row('name', n.dnsName || n.hostname); row('addresses', (n.tailnetIPs || []).join(', '));
  row('open WitBox', n.url || '(not yet — see HTTPS below)');
  row('HTTPS', n.httpsReady ? 'ready' : (n.certDomains || []).length ? 'the certificate is being issued (up to a minute)' : 'not enabled for this tailnet: enable MagicDNS and HTTPS certificates at https://login.tailscale.com/admin/dns');
  if (n.keyExpiry) row('key expires', n.keyExpiry.slice(0, 10) + ' — to keep the server connected, disable key expiry for this machine in the admin console');
}
if (n.state === 'needs-login') {
  if (!n.authUrl) { console.log('\nThe login link is not ready yet. Run this again in a few seconds.'); process.exit(0); }
  console.log((ONLY_LINK ? '' : '\nOpen this link on any device and sign in to your Tailscale account:\n\n') + '  ' + n.authUrl + '\n');
  const m = (process.env.WITBOX_QR ? process.env.WITBOX_QR === '1' : process.stdout.isTTY) && process.env.TERM !== 'dumb' ? qrMatrix(n.authUrl) : null;
  if (m) { // two rows of the code per line of text; black on white whatever the terminal's colours, with the quiet zone a scanner needs
    const q = 2, at = (x, y) => y >= 0 && y < m.length && x >= 0 && x < m.length && m[y][x];
    for (let y = -q; y < m.length + q; y += 2) { let l = '  \x1b[30;47m'; for (let x = -q; x < m.length + q; x++) { const a = at(x, y), b = at(x, y + 1); l += a && b ? '█' : a ? '▀' : b ? '▄' : ' '; } console.log(l + '\x1b[0m'); }
    console.log('');
  }
  console.log('Anyone who opens this link decides which tailnet the server joins: do not share it.');
}
