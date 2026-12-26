// Where WitMesh is downloaded from, for the "Download WitMesh" buttons in Settings → WitMesh.
// WitMesh's installers are published as files of a WitBox release, so they are named in the release's signed list of
// checksums like every other file (update.mjs keeps that list after it checked the signature). The buttons work only
// when the latest release really carries them; until then the screen says "soon". Direct download only.
const KINDS = { windows: /^WitMesh-Setup(-[0-9][\w.]*)?\.exe$/, android: /^WitMesh(-[0-9][\w.]*)?\.apk$/ };
const versionOf = (name) => /-(\d+\.\d+\.\d+)\.(exe|apk)$/.exec(name)?.[1] || '';
/** assets: { <file name>: { url, sha256 } } of a release whose list was verified → { windows, android }, each
 *  { name, url, sha256, version } or null. Only an https address of the release itself is handed on. */
export function pick(assets, base = 'https://github.com/') {
  const out = { windows: null, android: null };
  if (!assets || typeof assets !== 'object') return out;
  for (const [kind, re] of Object.entries(KINDS)) {
    const names = Object.keys(assets).filter((n) => re.test(n) && typeof assets[n]?.url === 'string' && assets[n].url.startsWith(base) && assets[n].url.endsWith('/' + n) && /^[0-9a-f]{64}$/.test(assets[n].sha256 || '')).sort((x, y) => versionOf(x).localeCompare(versionOf(y), 'en', { numeric: true }));
    const n = names.at(-1); if (n) out[kind] = { name: n, url: assets[n].url, sha256: assets[n].sha256, version: versionOf(n) };
  }
  return out;
}
