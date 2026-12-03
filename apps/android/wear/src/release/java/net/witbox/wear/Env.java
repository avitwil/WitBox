package net.witbox.wear;

import android.app.Activity;
import android.content.Intent;

/** Release build: always the real phone link, real speech, the real timeout. */
final class Env {
    private Env() {}

    static Transport transport(Activity a) {
        return new DataLayerTransport(a);
    }

    static String cannedSpeech(Intent i) {
        return null;
    }

    static String updateFile(Intent i) {
        return null;
    }

    static long replyTimeoutMs(Intent i) {
        return 180_000L;
    }
}
