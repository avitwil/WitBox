package net.witbox.wear;

import android.app.Activity;
import android.content.Intent;

/** Release build: always the real link (the phone; without it the watch's own connection), real speech, the real timeout. */
final class Env {
    private Env() {}

    static Transport transport(Activity a) {
        return new LinkTransport(a);
    }

    static String cannedSpeech(Intent i) {
        return null;
    }

    static int pretendSpeechMs(Intent i) {
        return 0;
    }

    static void seedWatchView(Activity a) {
    }

    static void fetch(Activity a) {
    }

    static void link(Transport.Listener l, Intent i) {
    }

    static String updateFile(Intent i) {
        return null;
    }

    static long replyTimeoutMs(Intent i) {
        return 180_000L;
    }
}
