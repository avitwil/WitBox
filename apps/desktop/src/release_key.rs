//! Whose release is it?
//!
//! A release's files are listed, with their SHA-256, in its `SHA256SUMS`, and that list is signed by
//! the publisher (ECDSA P-256 over the list's bytes; `SHA256SUMS.sig` is the signature, DER in base64)
//! with a key that is kept on neither GitHub nor the website. What this app downloads from a release
//! (its built-in connection; the server's installer, in `setup_bootstrap.sh`) is taken only when the
//! list carries that signature. The same public key is in `server/release-key.mjs`, `install.sh`,
//! `packaging/install.ps1` and `setup_bootstrap.sh` (`tests/release.test.mjs` checks that they agree).
use base64::Engine;

/// The publisher's public key (SubjectPublicKeyInfo, base64).
pub const RELEASE_KEY: &str = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAECjeskvRVioVZSr6q2dX8PUsfHsLKy+6gNHY4uzDIi4NveUFfeN5rKC/uyIrB6u6vMrqpSRJdc79mVAbYsPJ8zg==";

/// The key as the point itself (65 bytes: 04 || X || Y), which is how a P-256 SubjectPublicKeyInfo ends.
pub fn point(spki_b64: &str) -> Option<Vec<u8>> {
    let der = base64::engine::general_purpose::STANDARD.decode(spki_b64.trim()).ok()?;
    (der.len() >= 65 && der[der.len() - 65] == 4).then(|| der[der.len() - 65..].to_vec())
}

/// Is `sig` (base64 of a DER ECDSA signature) the signature of `list` by the key `point`?
pub fn signed_with(list: &[u8], sig: &str, point: &[u8]) -> bool {
    let compact: String = sig.split_whitespace().collect();
    if compact.is_empty() || compact.len() > 400 {
        return false;
    }
    let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(compact) else { return false };
    ring::signature::UnparsedPublicKey::new(&ring::signature::ECDSA_P256_SHA256_ASN1, point).verify(list, &raw).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    // a key made for this test, and its signature of LIST (openssl dgst -sha256 -sign)
    const PUB: &str = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEa+uge9vb+ONpy1/FZXdhWw9ZIqQCXfyMPRBIGyodfo96+2t3ilzSkIiIR7KoTeH7aVhhIu0huyHKSARTk3oH6A==";
    const SIG: &str = "MEUCIQCm4tXnO/3XFFvosf2rByV1NKVQ6BCD8b/LdT0qolLuQAIgB7SzdgGz8U8FvH6KRpfnI87lTZKrgvJhex5vv11QiL4=";
    const LIST: &[u8] = b"aaaa  witbox-net\n";

    #[test]
    fn a_signed_list_is_taken_and_nothing_else() {
        let key = point(PUB).unwrap();
        assert!(signed_with(LIST, SIG, &key));
        assert!(signed_with(LIST, &format!("{SIG}\n"), &key), "the file ends with a newline");
        assert!(!signed_with(b"aaaa  witbox-net\nbbbb  extra\n", SIG, &key), "a changed list");
        assert!(!signed_with(LIST, SIG, &point(RELEASE_KEY).unwrap()), "another key");
        for s in ["", "hello", "<html>404</html>", &"A".repeat(5000)] {
            assert!(!signed_with(LIST, s, &key), "{s:?}");
        }
        assert_eq!(point(RELEASE_KEY).unwrap().len(), 65);
        assert!(point("not a key").is_none());
    }
}
