package net.witbox.wear;

import android.app.Activity;
import android.content.Intent;

/**
 * Debug build only (the release source set has its own Env without any of this). Intent extras:
 *   --es fake 1|error|empty|none|update   use FakeTransport (canned bots / phone has no server / no bots /
 *                                  no phone / canned bots and a newer watch app to update to) instead of the Data Layer
 *   --es fake_lang en|he           language of the canned summary (default he)
 *   --es say "text"                skip speech recognition: the mic (or this intent, when the app
 *                                  is already open on the talk screen) "hears" this text
 *   --es update_file /path.apk     install this package as an update of the app, as if the phone had sent it
 *                                  (the file must be readable by the app, e.g. in its cache directory)
 *   --es fetch '{"version","sha256","size","release","cell"}'   what the phone would send for "fetch the update yourself" (Fetch)
 *   --es fetch_net nowifi|none     with it: pretend the watch has no Wi-Fi but has mobile data / has no fast network at all
 *   --ei timeout_s 5               shorten the 3 minute reply timeout
 *   --es direct_server http://witbox.example [--es direct_control http://127.0.0.1:18480]
 *                                  what the phone would send to switch the watch's own connection on ("" = off);
 *                                  the node's sign-in link is then written to the log (an emulator has no phone)
 */
final class Env {
    private Env() {}

    static Transport transport(Activity a) {
        Intent i = a.getIntent();
        String fake = i == null ? null : i.getStringExtra("fake");
        if (BuildConfig.DEBUG && fake != null && !fake.isEmpty()) {
            return new FakeTransport(fake, i.getStringExtra("fake_lang"));
        }
        // an emulator has no phone to bring the server's address or to open the sign-in link on
        String server = i == null ? null : i.getStringExtra("direct_server");
        if (BuildConfig.DEBUG && server != null) {
            try {
                DirectTransport.logLoginUrl = true;
                DirectTransport.configure(a, server.isEmpty() ? null : new org.json.JSONObject().put("server", server).put("control", String.valueOf(i.getStringExtra("direct_control")).replace("null", "")));
            } catch (Exception ignored) {
            }
            LinkTransport t = new LinkTransport(a);
            t.signInOnStart = true;
            return t;
        }
        return new LinkTransport(a);
    }

    static String cannedSpeech(Intent i) {
        return i == null ? null : i.getStringExtra("say");
    }

    /** --ei speak_ms 2000: the recorder takes silence as speech for this long (an emulator has nobody to speak). */
    static int pretendSpeechMs(Intent i) {
        return i == null ? 0 : i.getIntExtra("speak_ms", 0);
    }

    /** --es watch_view /path.json: what the phone would send for the tiles (an emulator has no phone). */
    static void seedWatchView(Activity a) {
        String f = a.getIntent() == null ? null : a.getIntent().getStringExtra("watch_view");
        if (f == null) return;
        try {
            byte[] b = java.nio.file.Files.readAllBytes(new java.io.File(f).toPath());
            WatchData.store(a, new org.json.JSONObject(new String(b, java.nio.charset.StandardCharsets.UTF_8)));
        } catch (Throwable t) {
            android.util.Log.w("CBWatchData", "seed: " + t);
        }
    }

    static void fetch(Activity a) {
        if (a.getIntent() != null && a.getIntent().getBooleanExtra("await_test", false)) FacePush.selfTest();   // --ez await_test true
        String f = a.getIntent() == null ? null : a.getIntent().getStringExtra("fetch");
        if (f == null) return;
        try {
            Fetch.pretend = a.getIntent().getStringExtra("fetch_net");
            Fetch.start(a, "", new org.json.JSONObject(f));
        } catch (Throwable t) {
            android.util.Log.w("WitBoxWear", "fetch: " + t);
        }
    }

    static String updateFile(Intent i) {
        return i == null ? null : i.getStringExtra("update_file");
    }

    static long replyTimeoutMs(Intent i) {
        int s = i == null ? 0 : i.getIntExtra("timeout_s", 0);
        return s > 0 ? s * 1000L : 180_000L;
    }

    /** --es link "try-wifi,try-cell,cell,phone": the steps of the connection check, one every five seconds, as the screen shows them. */
    static void link(final Transport.Listener l, Intent i) {
        String note = i == null ? null : i.getStringExtra("notify");     // --es notify "title|body": a notification, as the phone would pass one on
        if (note != null && l instanceof Activity) try {
            String[] x = note.split("\\|", 2);
            Notifier.show((Activity) l, new org.json.JSONObject().put("id", "t" + System.currentTimeMillis()).put("bot", "Max").put("title", x[0]).put("body", x.length > 1 ? x[1] : ""));
        } catch (Exception ignored) {
        }
        String v = i == null ? null : i.getStringExtra("link");
        if (v == null) return;
        android.os.Handler h = new android.os.Handler(android.os.Looper.getMainLooper());
        long at = 2500;
        for (final String how : v.split(",")) {
            h.postDelayed(() -> l.onLink(how), at);
            at += 5000;
        }
    }
}
