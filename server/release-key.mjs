// Whose release is it?
//
// A release's files are listed, with their SHA-256, in its SHA256SUMS. That list is signed by the publisher (ECDSA
// P-256 over the list's bytes; SHA256SUMS.sig holds the signature, DER in base64), with a key that is kept on
// neither GitHub nor the website. The updater (update.mjs) and the installers (install.sh, packaging/install.ps1)
// take a release only when the list carries that signature, so a release is WitBox's because of the key, not because
// of where it was downloaded from. The same public key is written in those three places (tests/release.test.mjs
// checks that they agree); packaging/build-release.sh signs.
//
// A copy that follows another repository (WITBOX_REPO) is not signed with this key: it names its own public key
// (WITBOX_RELEASE_KEY, a PEM file), or goes by the checksums alone.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const FIRST_SIGNED = '1.26.8'; // releases before it carry no signature
export const RELEASE_KEYS = [`-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAECjeskvRVioVZSr6q2dX8PUsfHsLK
y+6gNHY4uzDIi4NveUFfeN5rKC/uyIrB6u6vMrqpSRJdc79mVAbYsPJ8zg==
-----END PUBLIC KEY-----
`];

/** The keys a release of `repo` has to be signed with ([] = that repository's releases are not signed). */
export function keysFor(repo, env = process.env) {
  if (repo === 'avitwil/WitBox') return RELEASE_KEYS;
  if (env.WITBOX_RELEASE_KEY) try { return [fs.readFileSync(env.WITBOX_RELEASE_KEY, 'utf8')]; } catch (e) { console.error('WITBOX_RELEASE_KEY could not be read:', e.message); return RELEASE_KEYS; }
  return [];
}

/** Is `sig` (base64 of a DER ECDSA signature) a signature of `bytes` by one of `keys`? */
export function signedBy(bytes, sig, keys = RELEASE_KEYS) {
  const s = String(sig || '').trim(); if (!s || s.length > 400 || !/^[A-Za-z0-9+/=\s]+$/.test(s)) return false;
  const raw = Buffer.from(s, 'base64');
  for (const k of keys) try { if (crypto.verify('sha256', bytes, { key: k, dsaEncoding: 'der' }, raw)) return true; } catch {}
  return false;
}

// For the command line (bin/witbox update):  node release-key.mjs check <repo> <SHA256SUMS> <SHA256SUMS.sig>
// exit 0: the list is signed as that repository's releases have to be · 3: that repository's releases are not signed · 1: it is not
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === 'check') {
  const keys = keysFor(process.argv[3] || '');
  if (!keys.length) process.exit(3);
  let ok = false;
  try { ok = signedBy(fs.readFileSync(process.argv[4]), fs.readFileSync(process.argv[5], 'utf8').slice(0, 1000), keys); } catch {}
  process.exit(ok ? 0 : 1);
}
