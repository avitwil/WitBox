// Where a bot's requests go, after it has read something from outside.
//
// A bot reads web pages, mail and messages; text in them may try to make it send the owner's data somewhere. Nothing
// here stops a bot from using the network: a bot that researches and calls APIs keeps doing so freely. One combination
// is put to the owner on an approval card: the bot has read outside content in this conversation, AND it now reaches
// an address that (a) nobody the owner trusts named — not the owner's own messages, not the bot's instructions or
// routines, not its connectors, not the list of well-known sites below, not a site the owner allowed before —
// (b) was not a link in the content itself (a page's own link carries nothing of ours), and (c) can carry data out:
// a query, a long or token-like path, a request body, or a tool that uploads.
//
// It is a judgement on what the call says (the url, the script's text), not a firewall: a script that hides its
// destination is not seen. The envelope around outside content (engine/untrusted.mjs) is the first line; this is the second.
import net from 'node:net';
import { forbiddenIp } from './safefetch.mjs';

// Sites where the destination is the service itself, never a place an outsider collects what is sent: search, the
// big references, package registries and code hosts (reading), the model providers.
const KNOWN = ['google.com', 'bing.com', 'duckduckgo.com', 'brave.com', 'startpage.com', 'yahoo.com', 'wikipedia.org', 'wikimedia.org',
  'youtube.com', 'openstreetmap.org', 'github.com', 'githubusercontent.com', 'gitlab.com', 'bitbucket.org', 'stackoverflow.com',
  'stackexchange.com', 'pypi.org', 'pythonhosted.org', 'npmjs.org', 'npmjs.com', 'crates.io', 'go.dev', 'golang.org', 'nodejs.org',
  'debian.org', 'ubuntu.com', 'docker.com', 'docker.io', 'jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com', 'mozilla.org',
  'anthropic.com', 'claude.ai', 'openai.com', 'x.ai', 'gstatic.com', 'microsoft.com', 'apple.com'];

// For a dashboard widget: the free public APIs and the libraries' hosts that widgets are commonly built on.
const WIDGET_KNOWN = ['open-meteo.com', 'met.no', '7timer.info', 'fonts.googleapis.com', 'tailwindcss.com', 'esm.sh', 'esm.run', 'skypack.dev',
  'frankfurter.app', 'coingecko.com', 'restcountries.com', 'worldtimeapi.org', 'hebcal.com', 'data.gov.il', 'thesportsdb.com'];

const sessions = new Map(); // botId -> { tainted, urls:Set, said:Set }
const of = (id) => sessions.get(id) || sessions.set(id, { tainted: false, urls: new Set(), said: new Set() }).get(id);
/** A new model session: what was read before is no longer in front of the bot. */
export function reset(botId) { sessions.delete(botId); }
export const tainted = (botId) => !!sessions.get(botId)?.tainted;

const FILE_EXT = /\.(txt|md|json|ya?ml|csv|tsv|log|py|js|mjs|ts|sh|bash|rb|pl|php|html?|css|xml|pdf|png|jpe?g|gif|svg|webp|zip|gz|tgz|tar|bz2|xz|7z|conf|cfg|ini|env|key|pem|pub|crt|sql|db|sqlite|bak|tmp|out|bin|deb|rpm|apk|exe|docx?|xlsx?|pptx?|mp[34]|wav|mov)$/i;
const URL_RE = /https?:\/\/[^\s"'<>`\\)\]}]+/gi;
/** The addresses written in a text. */
export function urlsIn(text) {
  const out = [];
  for (const m of String(text || '').match(URL_RE) || []) { try { out.push(new URL(m.replace(/[.,;:!?]+$/, ''))); } catch {} }
  return out;
}
const norm = (u) => u.origin.toLowerCase() + u.pathname + u.search;
const hostOf = (h) => String(h || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
/** Host names (with or without a scheme) named in a text the owner wrote or set up. */
export function hostsIn(text) {
  const out = new Set(), s = String(text || '');
  for (const u of urlsIn(s)) out.add(hostOf(u.hostname));
  for (const m of s.match(/\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}\b/gi) || []) out.add(hostOf(m));
  return out;
}
/** The owner's own words (typed in the chat, or the prompt of a routine they set up): the sites named there are theirs to name. */
export function userSaid(botId, text) { const s = of(botId); for (const h of hostsIn(text)) { if (s.said.size < 2000) s.said.add(h); } }
/** The bot read content from outside: from here on its destinations are looked at; the links in the content are remembered. */
export function sawOutside(botId, text) {
  const s = of(botId); s.tainted = true;
  for (const u of urlsIn(text)) { if (s.urls.size >= 6000) break; s.urls.add(norm(u)); }
}

const under = (host, list) => { for (const d of list) if (host === d || host.endsWith('.' + d)) return true; return false; };
const local = (host) => host === 'localhost' || host.endsWith('.local') || host.endsWith('.ts.net') || host.endsWith('.internal') || (net.isIP(host) ? forbiddenIp(host) : false);
// can this address carry something out by itself?
const carries = (u) => u.search.length > 1 || !!u.username || u.pathname.length > 64 || /[A-Za-z0-9_%+=-]{32,}/.test(u.pathname);

/**
 * May a dashboard widget reach this host without the owner being asked? The same trust as above (a well-known site,
 * the local network, a site the owner named in this conversation or set up), plus the hosts widgets are built on.
 */
export function widgetHostOk(botId, host, trusted = []) {
  const h = hostOf(host), s = sessions.get(botId);
  return !h || local(h) || under(h, KNOWN) || under(h, WIDGET_KNOWN) || (s ? under(h, s.said) : false) || under(h, trusted);
}

/** What a shell script reaches: the addresses written in it, the hosts of upload tools, and whether it sends a body. */
export function shellTargets(script) {
  const s = String(script || ''), urls = urlsIn(s), hosts = [];
  const body = /(^|[\s;|&(])(curl|wget|http|https|httpie|xh)\b[^\n;|&]*(\s-(d|F|T)\b|\s--(data|data-\w+|form|upload-file|post-data|post-file|json)\b|\s-X\s*(POST|PUT|PATCH)|\s--request\s*(POST|PUT|PATCH))/i.test(s)
    || /\b(requests\.(post|put|patch)|urllib\.request\.urlopen\([^)]*data=|fetch\([^)]*method\s*:\s*['"](POST|PUT|PATCH))/i.test(s);
  // tools that connect to a host given without a scheme: what goes over them is not ours to see, so they count as sending
  for (const m of s.matchAll(/(?:^|[\s;|&(])(scp|rsync|sftp|ftp|ssh|nc|ncat|netcat|telnet|socat|mail|mailx|mutt|sendmail|swaks)\b([^\n;|&]*)/gi)) {
    for (const h of m[2].match(/(?:[\w.-]+@)?((?:[a-z0-9-]+\.)+[a-z]{2,24}|\d{1,3}(?:\.\d{1,3}){3})\b/gi) || []) {
      const host = hostOf(h.replace(/^[\w.-]+@/, ''));
      if (!FILE_EXT.test(host)) hosts.push(host);     // notes.txt is a file, not a place
    }
  }
  if (/\bgit\s+push\b/i.test(s)) for (const u of urls) hosts.push(hostOf(u.hostname));
  return { urls, hosts, body };
}
/** What a piece of page script reaches: the addresses in it; `body` when it sends; `hidden` when it uses the network without a written address. */
export function jsTargets(js) {
  const s = String(js || ''), urls = urlsIn(s);
  const netUse = /\b(fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|importScripts)\b|\.src\s*=|location(\.href)?\s*=|\.submit\s*\(|window\.open/.test(s);
  return { urls: netUse ? urls : [], hosts: [], body: netUse && /\b(POST|PUT|PATCH|sendBeacon|\.send\s*\(|body\s*:)/.test(s), hidden: netUse && !urls.length && /\b(fetch|XMLHttpRequest|sendBeacon|WebSocket)\b/.test(s) };
}

/**
 * The destinations of one call that the owner should be asked about → [{ host, url }] (empty: nothing to ask).
 * trusted: hosts the owner's setup names (the bot's instructions and routines, its connectors, sites allowed before).
 */
export function suspicious(botId, { urls = [], hosts = [], body = false, hidden = false } = {}, trusted = []) {
  const s = sessions.get(botId); if (!s?.tainted) return [];
  const ok = (h) => !h || local(h) || under(h, KNOWN) || under(h, s.said) || under(h, trusted);
  const out = new Map();
  for (const u of urls) {
    const h = hostOf(u.hostname); if (ok(h)) continue;
    if (!body && (s.urls.has(norm(u)) || !carries(u))) continue;   // the page's own link, or an address that carries nothing
    if (!out.has(h)) out.set(h, { host: h, url: u.href.slice(0, 300) });
  }
  for (const h of hosts) if (!ok(h) && !out.has(h)) out.set(h, { host: h, url: h });
  if (hidden && !out.size) out.set('?', { host: '?', url: '' });
  return [...out.values()];
}
