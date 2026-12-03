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
 *   --ei timeout_s 5               shorten the 3 minute reply timeout
 */
final class Env {
    private Env() {}

    static Transport transport(Activity a) {
        Intent i = a.getIntent();
        String fake = i == null ? null : i.getStringExtra("fake");
        if (BuildConfig.DEBUG && fake != null && !fake.isEmpty()) {
            return new FakeTransport(fake, i.getStringExtra("fake_lang"));
        }
        return new DataLayerTransport(a);
    }

    static String cannedSpeech(Intent i) {
        return i == null ? null : i.getStringExtra("say");
    }

    static String updateFile(Intent i) {
        return i == null ? null : i.getStringExtra("update_file");
    }

    static long replyTimeoutMs(Intent i) {
        int s = i == null ? 0 : i.getIntExtra("timeout_s", 0);
        return s > 0 ? s * 1000L : 180_000L;
    }
}
