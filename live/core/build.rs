fn main() {
    // libatspi (the Linux accessibility tree) and the GLib pieces it hands back
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        for l in ["atspi", "gobject-2.0", "glib-2.0"] { println!("cargo:rustc-link-lib={l}"); }
    }
    println!("cargo:rerun-if-env-changed=WITBOX_LIVE_URL");
}
