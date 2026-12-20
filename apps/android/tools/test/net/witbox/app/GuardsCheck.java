package net.witbox.app;

/**
 * Host-JVM checks of the app's pure guards (run by tests/android-guards.test.mjs against the compiled debug classes):
 *   MainActivity.isShell        only the app's own page gets the native bridge, and only its routes are opened from an intent
 *   WatchInstaller.localAddress the watch-install address is a literal local address, never a name to look up (AND-5)
 */
public class GuardsCheck {
    public static void main(String[] a) {
        String[] shell = {"/", "/#/bot/x", "/?a=1#/x", "/index.html", "/setup", "/setup/", "/setup.html"};
        String[] notShell = {null, "", "/api/bots/b/artifacts/a/raw", "/api/dashboard/widgets/w/raw", "/api/bots/b/artifacts/a/raw#/", "/ui-gallery.html", "/downloads/WitBox.apk", "//evil.example/", "/index.html/x", "/setupx"};
        for (String s : shell) if (!MainActivity.isShell(s)) throw new AssertionError("the app's page refused: " + s);
        for (String s : notShell) if (MainActivity.isShell(s)) throw new AssertionError("taken for the app's page: " + s);
        String[] ok = {"192.168.1.20:5555", "100.100.1.2:40000", "[fe80::1]:5555", "10.0.0.5:37000", "[fd7a:115c:a1e0::1]:5555"};
        String[] bad = {"bad.cafe:5555", "cafe:5555", "8.8.8.8:5555", "[::ffff:bad.cafe]:5555", "a.b.c.d:5555", "1.2.3:5555", "[2001:db8::1]:5555"};
        for (String s : ok) if (!WatchInstaller.localAddress(s)) throw new AssertionError("a local address refused: " + s);
        for (String s : bad) if (WatchInstaller.localAddress(s)) throw new AssertionError("taken as a local address: " + s);
        System.out.println("ok");
    }
}
