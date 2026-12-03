//! Build script: takes the app version from the WitBox release (`<repo>/VERSION`) and
//! embeds the Windows resources (icon, manifest, version info).

use std::path::Path;

/// "1.13.0" (also "v1.13.0-beta 2") -> "1.13.0"; None if it does not start with a number.
fn clean_version(raw: &str) -> Option<String> {
    let s = raw.trim().trim_start_matches(['v', 'V']);
    let v: String = s
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
        .collect();
    v.starts_with(|c: char| c.is_ascii_digit()).then_some(v)
}

/// "1.13.0-beta" -> "1,13,0,0" for the VERSIONINFO resource.
fn numeric_quad(version: &str) -> String {
    let mut parts: Vec<u16> = version
        .split(['-', '+'])
        .next()
        .unwrap_or("")
        .split('.')
        .map(|p| p.parse().unwrap_or(0))
        .collect();
    parts.resize(4, 0);
    parts.iter().map(u16::to_string).collect::<Vec<_>>().join(",")
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=resources/app.rc");
    println!("cargo:rerun-if-changed=resources/app.manifest");
    println!("cargo:rerun-if-changed=assets/icon.ico");
    println!("cargo:rerun-if-changed=../../VERSION");
    println!("cargo:rerun-if-env-changed=WITBOX_VERSION_OVERRIDE");

    // Release version of WitBox: <repo>/VERSION. WITBOX_VERSION_OVERRIDE exists for tests
    // (building a binary that reports another version); the crate version is the fallback
    // when the app is built outside the repository.
    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").unwrap_or_else(|_| ".".into());
    let version = std::env::var("WITBOX_VERSION_OVERRIDE")
        .ok()
        .and_then(|v| clean_version(&v))
        .or_else(|| {
            std::fs::read_to_string(Path::new(&manifest_dir).join("../../VERSION"))
                .ok()
                .and_then(|v| clean_version(&v))
        })
        .unwrap_or_else(|| std::env::var("CARGO_PKG_VERSION").unwrap_or_else(|_| "0.0.0".into()));
    println!("cargo:rustc-env=WITBOX_VERSION={version}");

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let quad = format!("WB_VERSION_QUAD={}", numeric_quad(&version));
        let text = format!("WB_VERSION={version}");
        embed_resource::compile("resources/app.rc", [quad.as_str(), text.as_str()])
            .manifest_required()
            .unwrap();
    }
}
