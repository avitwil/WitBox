// Where WitMesh is downloaded from, for the "Download WitMesh" buttons in Settings → WitMesh: the releases of
// WitMesh's own public repository. Direct download only. The server looks the latest release up together with its
// own update check (update.mjs) and hands the screen the two files; when it could not look (the check is switched
// off, GitHub did not answer, no release yet) the buttons open the releases page instead.
export const REPO = process.env.WITMESH_REPO || 'avitwil/WitMesh';
export const PAGE = `https://github.com/${REPO}/releases/latest`;
const KINDS = { windows: /^WitMesh-Setup(-[0-9][\w.]*)?\.exe$/, android: /^WitMesh(-[0-9][\w.]*)?\.apk$/ }; // the regular Android edition, not adb or root
const EARLIER = { android: 'v0.2.0' }; // the last release known to carry a platform's file, for a later release that has none
const versionOf = (name) => /-(\d+\.\d+\.\d+)\.(exe|apk)$/.exec(name)?.[1] || '';
/** assets: { <file name>: { url, sha256? } } of one release → { windows, android }, each { name, url, sha256, version }
 *  or null. Only an https address under `base` whose last part is the file's own name is handed on. */
export function pick(assets, base = `https://github.com/${REPO}/releases/download/`) {
  const out = { windows: null, android: null };
  if (!assets || typeof assets !== 'object') return out;
  for (const [kind, re] of Object.entries(KINDS)) {
    const names = Object.keys(assets).filter((n) => re.test(n) && typeof assets[n]?.url === 'string' && assets[n].url.startsWith(base) && assets[n].url.endsWith('/' + n) && (assets[n].sha256 == null || /^[0-9a-f]{64}$/.test(assets[n].sha256)))
      .sort((x, y) => versionOf(x).localeCompare(versionOf(y), 'en', { numeric: true }));
    const n = names.at(-1); if (n) out[kind] = { name: n, url: assets[n].url, sha256: assets[n].sha256 || '', version: versionOf(n) };
  }
  return out;
}
/** The latest release of WitMesh → { tag, version, windows, android, at }, or throws. Reads the release page's
 *  redirect and the release's list of checksums (no GitHub API: it allows 60 anonymous calls an hour per address).
 *  A release without a list: the two names are built from the version and each is asked for (HEAD). */
export async function latest({ fetch: f = fetch, ua = {}, now = Date.now() } = {}) {
  const r = await f(PAGE, { redirect: 'manual', headers: ua, signal: AbortSignal.timeout(20000) });
  const tag = /\/releases\/tag\/([^/?#]+)/.exec(r.headers.get('location') || '')?.[1];
  if (!tag || !/^[\w.-]{1,40}$/.test(tag)) throw new Error('WitMesh: no release (' + r.status + ')');
  const version = tag.replace(/^v/, ''), base = `https://github.com/${REPO}/releases/download/${tag}/`, assets = {};
  const sums = await f(base + 'SHA256SUMS', { headers: ua, signal: AbortSignal.timeout(30000) }).catch(() => null);
  if (sums?.ok) for (const l of (await sums.text()).slice(0, 100000).split('\n').map((x) => x.trim().split(/\s+/))) if (/^[0-9a-f]{64}$/.test(l[0]) && l[1]) { const n = l[1].replace(/^\*/, ''); if (/^[\w.-]{1,80}$/.test(n)) assets[n] = { url: base + n, sha256: l[0] }; }
  if (!Object.keys(pick(assets, base)).some((k) => pick(assets, base)[k])) for (const n of [`WitMesh-Setup-${version}.exe`, `WitMesh-${version}.apk`]) {
    const h = await f(base + n, { method: 'HEAD', redirect: 'manual', headers: ua, signal: AbortSignal.timeout(20000) }).catch(() => null);
    if (h && (h.ok || (h.status >= 300 && h.status < 400))) assets[n] = { url: base + n };
  }
  const got = pick(assets, base);
  // A release that carries one platform only (an update for Windows alone): the other platform's button keeps the
  // last release that has its file, instead of opening a release page where the file is not.
  for (const [kind, t] of Object.entries(EARLIER)) {
    if (got[kind] || t === tag) continue;
    const b2 = `https://github.com/${REPO}/releases/download/${t}/`, a2 = {};
    const s2 = await f(b2 + 'SHA256SUMS', { headers: ua, signal: AbortSignal.timeout(30000) }).catch(() => null);
    if (s2?.ok) for (const l of (await s2.text()).slice(0, 100000).split('\n').map((x) => x.trim().split(/\s+/))) if (/^[0-9a-f]{64}$/.test(l[0]) && l[1]) { const n = l[1].replace(/^\*/, ''); if (/^[\w.-]{1,80}$/.test(n)) a2[n] = { url: b2 + n, sha256: l[0] }; }
    got[kind] = pick(a2, b2)[kind];
  }
  return { tag, version, ...got, at: now };
}
/** What the screen gets: the releases page always; the two files when the last look found them. Android is a beta. */
export const view = (memo) => ({ page: PAGE, windows: memo?.windows || null, android: memo?.android ? { ...memo.android, beta: true } : null, androidBeta: true, checkedAt: memo?.at || 0 });
