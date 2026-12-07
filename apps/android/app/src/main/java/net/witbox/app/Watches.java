package net.witbox.app;

import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.util.Log;

import androidx.core.app.NotificationCompat;

import com.google.android.gms.tasks.Tasks;
import com.google.android.gms.wearable.CapabilityClient;
import com.google.android.gms.wearable.Node;
import com.google.android.gms.wearable.Wearable;

import org.json.JSONObject;

import java.util.LinkedHashSet;
import java.util.Set;
import java.util.concurrent.TimeUnit;

/**
 * The watches this phone answers.
 *
 * The watch app talks to the bots through this phone, so the phone answers only a watch its owner knows. The watch
 * that is here when this is first looked at (the owner's own, with the WitBox app) is taken without a question, and so
 * is the first watch of a new installation. Any other watch that turns up later is put to the owner once, on the phone:
 * "A new watch asks to use WitBox". Until the owner allows it, it gets no bots and can ask nothing.
 */
final class Watches {
    private static final String TAG = "CBWatches";
    private static final String KEY_OK = "watch_ok", KEY_PENDING = "watch_pending", KEY_LATER = "watch_later";
    private static final String CAPABILITY = "witbox_wear";
    private static final int NOTIF_NEW_WATCH = 1004;
    private static final long LATER_MS = 60 * 60_000L, RENOTIFY_MS = 10 * 60_000L, PENDING_MS = 24 * 60 * 60_000L;

    private Watches() {
    }

    private static Set<String> ok(Context c) {
        Set<String> s = new LinkedHashSet<>();
        for (String id : Prefs.sp(c).getString(KEY_OK, "").split(" ")) if (!id.isEmpty()) s.add(id);
        return s;
    }

    private static void save(Context c, Set<String> s) {
        Prefs.sp(c).edit().putString(KEY_OK, String.join(" ", s)).apply();
    }

    /** The watches that have the WitBox app, connected now or not ({} without Google Play services, or with no watch). */
    private static Set<String> capable(Context c) {
        Set<String> s = new LinkedHashSet<>();
        try {
            for (Node n : Tasks.await(Wearable.getCapabilityClient(c).getCapability(CAPABILITY, CapabilityClient.FILTER_ALL), 5, TimeUnit.SECONDS).getNodes()) {
                if (valid(n.getId())) s.add(n.getId());
            }
        } catch (Throwable t) {
            Log.w(TAG, "watch lookup: " + t);
        }
        return s;
    }

    private static boolean valid(String id) {
        return id != null && id.matches("[A-Za-z0-9_.:-]{1,80}");
    }

    /** Worker thread, when the app starts: the watch that is already here is the owner's. */
    static synchronized void seed(Context c) {
        if (!ok(c).isEmpty()) return;
        Set<String> s = capable(c);
        if (!s.isEmpty()) save(c, s);
    }

    /** Known already? (Asks nobody.) */
    static boolean known(Context c, String node) {
        return node != null && ok(c).contains(node);
    }

    /** Worker thread. May this watch be answered? An unknown one is put to the owner (once in a while) and refused for now. */
    static synchronized boolean allowed(Context c, String node) {
        if (!valid(node)) return false;
        Set<String> ok = ok(c);
        if (ok.contains(node)) return true;
        if (ok.isEmpty()) {                       // the first watch of this installation
            ok = capable(c);
            ok.add(node);
            save(c, ok);
            return true;
        }
        ask(c, node);
        return false;
    }

    private static void ask(Context c, String node) {
        SharedPreferences sp = Prefs.sp(c);
        long now = System.currentTimeMillis();
        String[] later = sp.getString(KEY_LATER, "").split(" ");
        try {
            if (later.length == 2 && later[0].equals(node) && now < Long.parseLong(later[1])) return;   // "Not now" was the answer
        } catch (NumberFormatException ignored) {
        }
        JSONObject p = pending(c);
        boolean fresh = p == null || !node.equals(p.optString("id")) || now - p.optLong("at") > RENOTIFY_MS;
        String name = p == null ? "" : p.optString("name");
        if (fresh) {
            name = "";
            try {
                for (Node n : Tasks.await(Wearable.getNodeClient(c).getConnectedNodes(), 5, TimeUnit.SECONDS)) {
                    if (node.equals(n.getId())) name = n.getDisplayName();
                }
            } catch (Throwable t) {
                Log.w(TAG, "watch name: " + t);
            }
            try {
                sp.edit().putString(KEY_PENDING, new JSONObject().put("id", node).put("name", clean(name)).put("at", now).toString()).apply();
            } catch (Throwable ignored) {
                return;
            }
        }
        // the app is in front: the question is shown there now; else a notification brings the owner to it
        if (!MainActivity.askWatch() && fresh) notifyOwner(c, clean(name));
    }

    /** A watch's own name, as a short plain text. */
    private static String clean(String s) {
        if (s == null) return "";
        s = s.replaceAll("[\\p{Cntrl}\\p{Cf}]", " ").trim();
        return s.length() > 40 ? s.substring(0, 40) : s;
    }

    private static void notifyOwner(Context c, String name) {
        try {
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (nm == null) return;
            PendingIntent pi = PendingIntent.getActivity(c, 6, new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP),
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            String text = name.isEmpty() ? c.getString(R.string.watch_new_note) : c.getString(R.string.watch_new_note_named, name);
            nm.notify(NOTIF_NEW_WATCH, new NotificationCompat.Builder(c, App.CH_ALERTS)
                    .setSmallIcon(R.drawable.ic_stat)
                    .setColor(0xFFD97757)
                    .setContentTitle(c.getString(R.string.watch_new_title))
                    .setContentText(text)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                    .setAutoCancel(true)
                    .setContentIntent(pi)
                    .build());
        } catch (Throwable t) {                   // notifications are switched off: the question waits in the app
            Log.w(TAG, "new watch note: " + t);
        }
    }

    /** The watch that waits for the owner's answer → {id, name, at}, or null. */
    static JSONObject pending(Context c) {
        try {
            String s = Prefs.sp(c).getString(KEY_PENDING, "");
            if (s.isEmpty()) return null;
            JSONObject p = new JSONObject(s);
            if (!valid(p.optString("id")) || System.currentTimeMillis() - p.optLong("at") > PENDING_MS) {
                Prefs.sp(c).edit().remove(KEY_PENDING).apply();
                return null;
            }
            return p;
        } catch (Throwable t) {
            return null;
        }
    }

    /** The owner's answer, given on this phone. */
    static synchronized void answer(Context c, String node, boolean allow) {
        if (!valid(node)) return;
        SharedPreferences.Editor e = Prefs.sp(c).edit().remove(KEY_PENDING);
        if (allow) {
            Set<String> s = ok(c);
            s.add(node);
            e.putString(KEY_OK, String.join(" ", s)).remove(KEY_LATER);
        } else {
            e.putString(KEY_LATER, node + " " + (System.currentTimeMillis() + LATER_MS));
        }
        e.apply();
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm != null) nm.cancel(NOTIF_NEW_WATCH);
    }
}
