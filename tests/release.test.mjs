// The release's signature: the updater's check (server/release-key.mjs), the Linux installer's (install.sh) and the
// Windows installer's (packaging/install.ps1). Run: node tests/release.test.mjs
// The installers' own code is taken out of the scripts and run against a small local "release" (curl and
// Invoke-WebRequest are replaced by a copy from a folder), with a key made for the test: the real key is never used.
// The PowerShell part runs when a `pwsh` is found (in PATH, or the one named in PWSH); else it is skipped.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RELEASE_KEYS, FIRST_SIGNED, signedBy, keysFor } from '../server/release-key.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-release-'));
let pass = 0, fail = 0, skipped = 0; const failed = [];
function test(name, fn) { try { const r = fn(); if (r === 'skip') { skipped++; console.log('  - ' + name + ' (skipped)'); return; } pass++; console.log('  ✓ ' + name); } catch (e) { fail++; failed.push(name); console.log('  ✗ ' + name + '\n      ' + String(e.message || e).split('\n').join('\n      ')); } }
const eq = (a, b, what = '') => { if (a !== b) throw new Error(`${what} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };

// a key for the test, and another one (somebody else's)
const mk = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256', publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const mine = mk(), other = mk();
const sign = (bytes, key) => crypto.sign('sha256', bytes, { key, dsaEncoding: 'der' }).toString('base64') + '\n';
const b64 = (pem) => pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
const LIST = Buffer.from('a'.repeat(64) + '  witbox-linux-x86_64.tar.gz\n' + 'b'.repeat(64) + '  WitBox-Setup.exe\n');

// the kinds of release an installer can meet: name -> the folder the "download" comes from
function release(name, { list = LIST, sig } = {}) {
  const d = path.join(TMP, name); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'SHA256SUMS'), list);
  if (sig != null) fs.writeFileSync(path.join(d, 'SHA256SUMS.sig'), sig);
  return d;
}
const R = {
  good: release('good', { sig: sign(LIST, mine.privateKey) }),
  changed: release('changed', { list: Buffer.concat([LIST, Buffer.from('c'.repeat(64) + '  extra\n')]), sig: sign(LIST, mine.privateKey) }),
  stranger: release('stranger', { sig: sign(LIST, other.privateKey) }),
  unsigned: release('unsigned'),
  garbage: release('garbage', { sig: 'not a signature\n' }),
  empty: release('empty', { sig: '' }),
};

console.log('the updater (server/release-key.mjs)');
test('a list signed with the key is taken', () => eq(signedBy(LIST, sign(LIST, mine.privateKey), [mine.publicKey]), true));
test('a changed list is refused', () => eq(signedBy(Buffer.concat([LIST, Buffer.from('x')]), sign(LIST, mine.privateKey), [mine.publicKey]), false));
test("somebody else's signature is refused", () => eq(signedBy(LIST, sign(LIST, other.privateKey), [mine.publicKey]), false));
test('no signature, an empty one, text that is not one: refused', () => { for (const s of [undefined, '', 'hello', '<html>404</html>', 'A'.repeat(5000)]) eq(signedBy(LIST, s, [mine.publicKey]), false, JSON.stringify(String(s).slice(0, 20))); });
test('any of several keys will do; no key, no release', () => { eq(signedBy(LIST, sign(LIST, other.privateKey), [mine.publicKey, other.publicKey]), true); eq(signedBy(LIST, sign(LIST, mine.privateKey), []), false); });
test("WitBox's own releases need WitBox's key; another repository names its own or goes by the checksums", () => {
  eq(keysFor('avitwil/WitBox', {}), RELEASE_KEYS); eq(keysFor('avitwil/WitBox', { WITBOX_RELEASE_KEY: '/nonexistent' }), RELEASE_KEYS, 'the variable does not replace the key of the own repository:');
  eq(keysFor('someone/fork', {}).length, 0);
  const f = path.join(TMP, 'fork.pem'); fs.writeFileSync(f, other.publicKey); eq(keysFor('someone/fork', { WITBOX_RELEASE_KEY: f })[0], other.publicKey);
});

console.log('the same key everywhere');
const sh = fs.readFileSync(path.join(ROOT, 'install.sh'), 'utf8'), ps = fs.readFileSync(path.join(ROOT, 'packaging/install.ps1'), 'utf8');
const shKey = /^RELEASE_KEY='(-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----)'$/m.exec(sh)?.[1], psKey = /^\s*\$releaseKey = '([A-Za-z0-9+/=]+)'$/m.exec(ps)?.[1];
test('install.sh, install.ps1 and the server hold one public key', () => { eq(RELEASE_KEYS.length, 1); eq(b64(shKey || ''), b64(RELEASE_KEYS[0]), 'install.sh:'); eq(psKey, b64(RELEASE_KEYS[0]), 'install.ps1:'); });
test("the desktop app holds it too (its own downloads, and the server setup's bootstrap)", () => {
  const rs = fs.readFileSync(path.join(ROOT, 'apps/desktop/src/release_key.rs'), 'utf8'), boot = fs.readFileSync(path.join(ROOT, 'apps/desktop/src/setup_bootstrap.sh'), 'utf8');
  eq(/^pub const RELEASE_KEY: &str = "([A-Za-z0-9+/=]+)";$/m.exec(rs)?.[1], b64(RELEASE_KEYS[0]), 'release_key.rs:');
  eq(b64(/-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/.exec(boot)?.[0] || ''), b64(RELEASE_KEYS[0]), 'setup_bootstrap.sh:');
});
test('the site serves the same installers', () => { for (const [a, b] of [['install.sh', 'site/install.sh'], ['packaging/install.ps1', 'site/install.ps1']]) eq(fs.readFileSync(path.join(ROOT, a), 'utf8'), fs.readFileSync(path.join(ROOT, b), 'utf8'), b + ':'); });
test('the first signed release is named alike', () => { if (!ps.includes(`[version]'${FIRST_SIGNED}'`)) throw new Error('install.ps1 does not name ' + FIRST_SIGNED); });

console.log('the Linux installer (install.sh)');
const shFn = /^sums_signed\(\) \{[\s\S]*?^\}$/m.exec(sh)?.[0];
function runSh(dir, { repo = 'avitwil/WitBox', openssl = true, env = {} } = {}) {
  const tmp = fs.mkdtempSync(path.join(TMP, 'sh-'));
  const script = `set -u
REPO='${repo}'; TMP='${tmp}'
RELEASE_KEY='${mine.publicKey.trim()}'
have() { ${openssl ? 'command -v "$1" >/dev/null 2>&1' : '[ "$1" != openssl ] && command -v "$1" >/dev/null 2>&1'}; }
warn() { echo "WARN $*"; }
curl() { local out="" url=""; while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift;; http*) url="$1";; esac; shift; done; cp "${dir}/\${url##*/}" "$out" 2>/dev/null; }
${shFn}
sums_signed '${dir}/SHA256SUMS' 'https://example.invalid/base'
`;
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, ...env } });
  return { out: r.stdout.trim(), err: r.stderr.trim(), code: r.status };
}
test('the check is in the script', () => { if (!shFn) throw new Error('sums_signed not found in install.sh'); if (!/elif why="\$\(sums_signed "\$TMP\/SHA256SUMS" "\$base"\)" && \[ -n "\$why" \]/.test(sh)) throw new Error('fetch_release does not ask sums_signed'); });
test('a signed release is taken, silently', () => { const r = runSh(R.good); eq(r.out, ''); eq(r.err, ''); eq(r.code, 0); });
test('a changed list is refused', () => { if (!/not signed with the WitBox release key/.test(runSh(R.changed).out)) throw new Error('taken'); });
test("somebody else's signature is refused", () => { if (!/not signed with the WitBox release key/.test(runSh(R.stranger).out)) throw new Error('taken'); });
test('a release with no signature is refused', () => { if (!/is not signed/.test(runSh(R.unsigned).out)) throw new Error('taken'); });
test('a signature that is not one, or empty, is refused', () => { for (const k of ['garbage', 'empty']) if (!/not signed with the WitBox release key/.test(runSh(R[k]).out)) throw new Error(k + ' taken'); });
test('another repository: by the checksums alone, or by its own key', () => {
  eq(runSh(R.unsigned, { repo: 'someone/fork' }).out, '');
  const f = path.join(TMP, 'fork2.pem'); fs.writeFileSync(f, other.publicKey);
  eq(runSh(R.stranger, { repo: 'someone/fork', env: { WITBOX_RELEASE_KEY: f } }).out, '');
  if (!/not signed/.test(runSh(R.good, { repo: 'someone/fork', env: { WITBOX_RELEASE_KEY: f } }).out)) throw new Error("the fork's key did not count");
});
test('without openssl the installer says so and goes by the checksums', () => { const r = runSh(R.unsigned, { openssl: false }); eq(r.out, ''); if (!/WARN openssl is not installed/.test(r.err)) throw new Error('no notice: ' + r.err); });

console.log('the Windows installer (packaging/install.ps1)');
const pwsh = [process.env.PWSH, 'pwsh'].filter(Boolean).find((p) => { try { return spawnSync(p, ['-NoLogo', '-NoProfile', '-Command', '1'], { encoding: 'utf8' }).status === 0; } catch { return false; } });
const psBlock = /^  \$releaseKey = '[\s\S]*?^  \}\n(?=  \$sums = @\{\})/m.exec(ps)?.[0];
function runPs(dir, { repo = 'avitwil/WitBox', version = '' } = {}) {
  const work = fs.mkdtempSync(path.join(TMP, 'ps-'));
  fs.copyFileSync(path.join(dir, 'SHA256SUMS'), path.join(work, 'SHA256SUMS'));
  const script = `$ErrorActionPreference = 'Stop'
function Invoke-WebRequest { param([switch]$UseBasicParsing, [string]$Uri, [string]$OutFile) Copy-Item -LiteralPath (Join-Path '${dir}' ($Uri -replace '^.*/', '')) -Destination $OutFile }
$Repo = '${repo}'; $Version = '${version}'; $base = 'https://example.invalid/base'; $work = '${work}'; $sumsFile = Join-Path $work 'SHA256SUMS'
try {
${psBlock.replace(psKey, b64(mine.publicKey))}
  Write-Output 'TAKEN'
} catch { Write-Output ('REFUSED ' + $_.Exception.Message) }
`;
  const f = path.join(work, 't.ps1'); fs.writeFileSync(f, script);
  const r = spawnSync(pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', f], { encoding: 'utf8' });
  return (r.stdout + r.stderr).trim();
}
const P = (name, fn) => test(name, () => (pwsh ? fn() : 'skip'));
test('the check is in the script', () => { if (!psBlock) throw new Error('the signature block was not found in install.ps1'); });
P('the whole script parses', () => {
  const r = spawnSync(pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${path.join(ROOT, 'packaging/install.ps1')}', [ref]$null, [ref]$e); if ($e.Count) { $e | ForEach-Object { $_.ToString() }; exit 1 }`], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stdout + r.stderr);
});
P('a signed release is taken', () => eq(runPs(R.good), 'TAKEN'));
P('a changed list is refused', () => { if (!/^REFUSED .*not signed with the WitBox release key/.test(runPs(R.changed))) throw new Error(runPs(R.changed)); });
P("somebody else's signature is refused", () => { if (!/^REFUSED .*not signed with the WitBox release key/.test(runPs(R.stranger))) throw new Error(runPs(R.stranger)); });
P('a release with no signature is refused', () => { if (!/^REFUSED .*not signed \(it has no SHA256SUMS.sig\)/.test(runPs(R.unsigned))) throw new Error(runPs(R.unsigned)); });
P('a signature that is not one, or empty, is refused', () => { for (const k of ['garbage', 'empty']) { const o = runPs(R[k]); if (!/^REFUSED .*not signed with the WitBox release key/.test(o)) throw new Error(k + ': ' + o); } });
P('many signatures of one list all verify (short and long numbers alike)', () => {
  for (let i = 0; i < 12; i++) { const d = release('n' + i, { sig: sign(LIST, mine.privateKey) }); eq(runPs(d), 'TAKEN', 'signature ' + i + ':'); }
});
P('a release from before signing, asked for by its number, goes by the checksums', () => { eq(runPs(R.unsigned, { version: '1.26.7' }), 'TAKEN'); if (!/^REFUSED/.test(runPs(R.unsigned, { version: FIRST_SIGNED }))) throw new Error('an unsigned ' + FIRST_SIGNED + ' was taken'); });
P('another repository goes by the checksums', () => eq(runPs(R.unsigned, { repo: 'someone/fork' }), 'TAKEN'));

console.log('install hardening');
const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
test('the copy of Mermaid that is part of WitBox is the pinned file, and a diagram page names no outside address', () => {
  const lib = fs.readFileSync(path.join(ROOT, 'server/vendor/mermaid.min.js'));
  eq(crypto.createHash('sha256').update(lib).digest('hex'), '581ed7d74bd9048d0e3a91363927d72ef22942d7722546b27f7cc29e35390eb8', 'server/vendor/mermaid.min.js (see server/vendor/README.md):');
  if (!rd('server/vendor/README.md').includes('581ed7d74bd9048d0e3a91363927d72ef22942d7722546b27f7cc29e35390eb8')) throw new Error('server/vendor/README.md does not name the hash');
  const idx = rd('server/index.mjs'); if (/cdn\.jsdelivr\.net\/npm\/mermaid/.test(idx)) throw new Error('server/index.mjs still loads Mermaid from a CDN');
  if (!/const MERMAID_CSP = "sandbox [^"]*";/.test(idx) || /https?:/.test(/const MERMAID_CSP = "([^"]*)"/.exec(idx)[1])) throw new Error('the diagram page policy allows an outside address');
});
const srv = rd('packaging/install-server.ps1'), wb = rd('bin/witbox'), ng = rd('site/deploy/nginx-witbox.conf');
test('install-server.ps1 holds the same release key and checks the files itself', () => {
  eq(/\$releaseKey = '([A-Za-z0-9+/=]+)'/.exec(srv)?.[1], b64(RELEASE_KEYS[0]), 'install-server.ps1:');
  for (const w of ['SHA256SUMS.sig', 'VerifyData', 'does not match SHA256SUMS', 'is not listed in SHA256SUMS']) if (!srv.includes(w)) throw new Error('install-server.ps1 lacks: ' + w);
});
test('the server account in WSL gets no blanket sudo rule, and the root step runs from the checked copy', () => {
  if (/NOPASSWD:ALL/.test(srv.replace(/^\s*#.*$/gm, '').replace(/The blanket rule[^\n]*/g, '')) && /echo '\$LinuxUser ALL=\(ALL\) NOPASSWD:ALL'/.test(srv)) throw new Error('install-server.ps1 still writes NOPASSWD:ALL');
  if (/useradd[^\n]*-G sudo/.test(srv)) throw new Error('the user is put in the sudo group');
  if (!/rm -f \/etc\/sudoers\.d\/90-\$LinuxUser/.test(srv)) throw new Error('an older blanket rule is not removed');
  if (!/-u root -- bash -c "bash '\$wslHere\/install\.sh' --root-steps/.test(srv) || !/--root-done/.test(srv)) throw new Error('the root step is not run separately');
});
test('install.ps1 elevates through a command that copies and checks install-server.ps1 in an administrators-only folder', () => {
  for (const w of ['-EncodedCommand', "[Environment]::GetFolderPath('ProgramFiles')", 'Get-FileHash -LiteralPath $f', "-Verb RunAs"]) if (!ps.includes(w)) throw new Error('install.ps1 lacks: ' + w);
  if (/Start-Process -FilePath 'powershell.exe' -ArgumentList \$args2/.test(ps)) throw new Error('the unchecked path launch is still there');
});
test('the installers and `witbox update` refuse an older release unless told', () => {
  for (const [n, t] of [['install.sh', sh], ['bin/witbox', wb]]) if (!/--allow-downgrade/.test(t) || !/sort -V/.test(t)) throw new Error(n + ' has no downgrade check');
  if (!/AllowDowngrade/.test(ps) || !/\[version\]\$newV -lt \[version\]\$have/.test(ps)) throw new Error('install.ps1 has no downgrade check');
});
test('the downgrade comparison itself', () => {
  const cmp = (n, o) => spawnSync('bash', ['-c', `N=${n} O=${o}; [ "$N" != "$O" ] && [ "$(printf '%s\\n%s\\n' "$N" "$O" | sort -V | head -n1)" = "$N" ]`]).status === 0;
  eq(cmp('1.26.8', '1.27.0'), true); eq(cmp('1.9.0', '1.10.0'), true); eq(cmp('1.27.0', '1.27.0'), false); eq(cmp('1.27.1', '1.27.0'), false);
});
test('Node.js is refreshed for a newer patch release, not only a new major', () => {
  if (!/NODE_WANT/.test(sh) || !/sort -V \| tail -n1/.test(sh)) throw new Error('no patch-level comparison');
  if (!/sha256sum -c/.test(sh.slice(sh.indexOf('NEED_NODE=0')))) throw new Error('the checksum check is gone');
});
test('voice and speech downloads are pinned and checked', () => {
  if (/git clone[^\n]*whisper\.cpp[^\n]*/.test(sh) && !/--branch "\$WHISPER_VER"/.test(sh)) throw new Error('whisper.cpp is cloned unpinned');
  const pinned = /^WHISPER_VER=(v\d+\.\d+\.\d+)/m.exec(sh)?.[1], win = /VER=(v\d+\.\d+\.\d+)/.exec(rd('live/win-setup/whisper.sh'))?.[1];
  eq(pinned, win, 'whisper.cpp tag, Linux vs Windows tool:');
  if (/astral\.sh\/uv\/install\.sh/.test(sh)) throw new Error('uv is piped into a shell');
  if (/resolve\/main\//.test(sh)) throw new Error('a model is fetched from a moving branch');
  eq((sh.match(/pip install -q -U /g) || []).length, 2, '-U on the voice environments:');
});
test('the website repeats its security headers on the static files', () => {
  const loc = /location ~\* [^{]*\{([^}]*)\}/.exec(ng)?.[1] || '';
  for (const h of ['Strict-Transport-Security', 'X-Content-Type-Options', 'X-Frame-Options', 'Content-Security-Policy']) if (!loc.includes(h)) throw new Error('the static location lacks ' + h);
});
test('dependency floors: Go 1.27.5, x/net 0.64, serde_json 1.0.157, url 2.5.9', () => {
  const gm = rd('net/go.mod'); if (!/^go 1\.27\.([5-9]|\d\d)$/m.test(gm)) throw new Error('go.mod go line');
  const nv = /golang\.org\/x\/net v0\.(\d+)\./.exec(gm)?.[1]; if (!(Number(nv) >= 64)) throw new Error('x/net v0.' + nv);
  const cl = rd('apps/desktop/Cargo.lock'), ver = (n) => new RegExp(`name = "${n}"\\nversion = "([^"]+)"`).exec(cl)?.[1].split('.').map(Number) || [0];
  const ge = (a, b) => { for (let i = 0; i < b.length; i++) { if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i]; } return true; };
  if (!ge(ver('serde_json'), [1, 0, 157])) throw new Error('serde_json'); if (!ge(ver('url'), [2, 5, 9])) throw new Error('url');
});

console.log(`\n${fail ? 'FAILED' : 'ALL PASS'} — ${pass}/${pass + fail}${skipped ? ` (${skipped} skipped)` : ''}` + (fail ? '\n  ' + failed.join('\n  ') : ''));
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
process.exit(fail ? 1 : 0);
