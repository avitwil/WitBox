package net.witbox.wear;

import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.util.Log;

import androidx.wear.tiles.TileService;

import com.google.android.gms.wearable.MessageEvent;
import com.google.android.gms.wearable.Node;
import com.google.android.gms.wearable.Wearable;
import com.google.android.gms.wearable.WearableListenerService;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;

/**
 * What the watch shows outside a conversation (its tiles): the bots and the dashboard, as the server's
 * /api/mobile/watch gives them. The phone fetches it when the watch asks (/witbox/watchview) and the answer is kept
 * here, so a tile is drawn at once from what was last known and refreshed behind it.
 */
final class WatchData {
    private WatchData() {}

    static final String PATH = "/witbox/watchview";
    static final int MAX_BOT_TILES = 12;
    private static final String TAG = "CBWatchData", PREFS = "watchview";
    private static volatile long asked;
    /** The open app's dashboard list: told when a fresh view arrived. */
    static volatile Runnable listener;

    private static SharedPreferences sp(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** The last view the phone sent, or null. */
    static JSONObject get(Context c) {
        try {
            String s = sp(c).getString("json", null);
            return s == null ? null : new JSONObject(s);
        } catch (Exception e) {
            return null;
        }
    }

    static long age(Context c) {
        return System.currentTimeMillis() - sp(c).getLong("at", 0);
    }

    /** The n-th bot shown on the watch (0-based) in the server's own order, or null. */
    static JSONObject bot(JSONObject view, int n) {
        JSONArray a = view == null ? null : visible(view, view.optJSONArray("bots"));
        return a == null ? null : a.optJSONObject(n);
    }

    /** The ids of the bots the owner chose not to see on the watch (the view's settings.hidden). */
    static java.util.Set<String> hidden(JSONObject view) {
        java.util.Set<String> out = new java.util.HashSet<>();
        JSONObject st = view == null ? null : view.optJSONObject("settings");
        JSONArray a = st == null ? null : st.optJSONArray("hidden");
        for (int i = 0; a != null && i < a.length(); i++) out.add(a.optString(i));
        return out;
    }

    /** A list of bots without the hidden ones; hiding every bot hides none. */
    static JSONArray visible(JSONObject view, JSONArray bots) {
        java.util.Set<String> hide = hidden(view);
        if (bots == null || hide.isEmpty()) return bots;
        JSONArray out = new JSONArray();
        for (int i = 0; i < bots.length(); i++) {
            JSONObject b = bots.optJSONObject(i);
            if (b != null && !hide.contains(b.optString("id"))) out.put(b);
        }
        return out.length() == 0 ? bots : out;
    }

    /**
     * A setting changed on the watch itself. It takes effect here at once ({@code patched}: the view as it will be),
     * and goes to the server, where the watch's settings live: through the phone, or, with no phone in reach, over
     * the watch's own connection. Either way the fresh view comes back.
     */
    static void change(Context c, JSONObject patched, final String path, final JSONObject body) {
        final Context app = c.getApplicationContext();
        if (patched != null) {
            sp(app).edit().putString("json", patched.toString()).apply();
            applied(app, patched);
        }
        final Runnable direct = () -> new Thread(() -> {
            try {
                if (!DirectTransport.ready(app)) return;
                DirectTransport.fetchJson(app, path, body);
                store(app, DirectTransport.fetchJson(app, "/api/mobile/watch"));
            } catch (Throwable t) {
                Log.w(TAG, "setting: " + t);
            }
        }, "watch-set").start();
        try {
            final byte[] msg = new JSONObject().put("path", path).put("body", body).toString().getBytes(java.nio.charset.StandardCharsets.UTF_8);
            Wearable.getNodeClient(app).getConnectedNodes().addOnSuccessListener(nodes -> {
                Node best = null;
                for (Node n : nodes) if (best == null || (n.isNearby() && !best.isNearby())) best = n;
                if (best != null) Wearable.getMessageClient(app).sendMessage(best.getId(), "/witbox/watchset", msg).addOnFailureListener(e -> direct.run());
                else direct.run();
            }).addOnFailureListener(e -> direct.run());
        } catch (Throwable t) {
            direct.run();
        }
    }

    /** Asks the phone for a fresh view (at most once in 20 s); the answer arrives at Link. */
    /** A fresh view now, whatever was asked a moment ago: the owner pressed "check" (the settings). */
    static void refreshNow(Context c) {
        asked = 0;
        askedAlone = 0;
        refresh(c);
    }

    static void refresh(Context c) {
        long now = System.currentTimeMillis();
        if (now - asked < 20_000) return;
        asked = now;
        final Context app = c.getApplicationContext();
        try {
            Wearable.getNodeClient(app).getConnectedNodes().addOnSuccessListener(nodes -> {
                Node best = null;
                for (Node n : nodes) if (best == null || (n.isNearby() && !best.isNearby())) best = n;
                if (best != null) Wearable.getMessageClient(app).sendMessage(best.getId(), PATH, new byte[0]).addOnFailureListener(e -> alone(app));
                else alone(app);
            }).addOnFailureListener(e -> alone(app));
        } catch (Throwable t) {
            Log.w(TAG, "refresh: " + t);
        }
    }

    private static volatile long askedAlone;

    /**
     * No phone in reach: a watch with its own connection asks the server itself (the same view, with the settings
     * made on any interface). Every ten minutes at most: the connection costs battery.
     */
    private static void alone(final Context app) {
        long now = System.currentTimeMillis();
        if (now - askedAlone < 10 * 60_000L || !DirectTransport.ready(app)) return;
        askedAlone = now;
        new Thread(() -> {
            try {
                store(app, DirectTransport.fetchJson(app, "/api/mobile/watch"));
            } catch (Throwable t) {
                Log.w(TAG, "direct view: " + t);
            }
        }, "watch-view").start();
    }

    static void store(Context c, JSONObject view) {
        if (view == null || view.optJSONArray("bots") == null) return;
        sp(c).edit().putString("json", view.toString()).putLong("at", System.currentTimeMillis()).apply();
        String lang = view.optString("lang");
        if ("he".equals(lang) || "en".equals(lang)) c.getSharedPreferences("wear", Context.MODE_PRIVATE).edit().putString("lang", lang).apply();
        applied(c, view);
        maybeUpdate(c, view);
    }

    /** A view took effect (a fresh one, or one a setting changed here): the tiles, the faces' places and the face follow. */
    /** The version of the watch app the server serves, as the last view said ("" = an older server, or no view yet). */
    static String serverVersion(JSONObject view) {
        JSONObject a = view == null ? null : view.optJSONObject("app");
        return a == null ? "" : a.optString("version");
    }

    /** What Fetch needs to bring the server's watch app: from the view, with the owner's setting for mobile data. Null when the view has none. */
    static JSONObject updateOrder(Context c, JSONObject view) {
        JSONObject a = view == null ? null : view.optJSONObject("app"), st = view == null ? null : view.optJSONObject("settings");
        if (a == null || a.optString("sha256").isEmpty()) return null;
        try {
            return new JSONObject().put("version", a.optString("version")).put("sha256", a.optString("sha256")).put("size", a.optLong("size"))
                    .put("release", a.optString("release")).put("cell", st == null ? "ask" : st.optString("cell", "ask"));
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * "Update the watch" was pressed on some interface (the view's app.updateAt moved on) and the server's watch app
     * is newer than this one: the watch fetches it, once per request. Usually the phone has told it already
     * (Fetch runs once at a time); this is for a watch away from its phone, on its own connection.
     */
    private static void maybeUpdate(Context c, JSONObject view) {
        JSONObject a = view.optJSONObject("app");
        long at = a == null ? 0 : a.optLong("updateAt");
        android.content.SharedPreferences p = c.getSharedPreferences("update", Context.MODE_PRIVATE);
        if (at <= p.getLong("orderAt", 0)) return;
        p.edit().putLong("orderAt", at).apply();
        if (System.currentTimeMillis() - at > 24 * 3600_000L || !Update.newer(a.optString("version"), BuildConfig.VERSION_NAME)) return;
        JSONObject o = updateOrder(c, view);
        if (o == null) return;
        try {
            String node = p.getString("node", "");
            Fetch.start(c, node, o.put("alone", node.isEmpty()));
        } catch (Exception ignored) {
        }
    }

    private static void applied(Context c, JSONObject view) {
        tilesFor(c, visible(view, view.optJSONArray("bots")).length());
        Comp.changed(c);
        FacePush.sync(c, view);
        Runnable l = listener;
        if (l != null) l.run();
        try {
            TileService.getUpdater(c).requestUpdate(Tiles.Dash.class);
            for (Class<? extends TileService> k : Tiles.BOTS) TileService.getUpdater(c).requestUpdate(k);
        } catch (Throwable t) {
            Log.w(TAG, "tile update: " + t);
        }
    }

    /** One tile per bot: the first n of the declared bot tiles are offered in the watch's tile list, the rest are not. */
    private static void tilesFor(Context c, int n) {
        PackageManager pm = c.getPackageManager();
        for (int i = 0; i < Tiles.BOTS.length; i++) {
            try {
                ComponentName cn = new ComponentName(c, Tiles.BOTS[i]);
                int want = i < Math.max(1, n) ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED : PackageManager.COMPONENT_ENABLED_STATE_DISABLED;
                if (pm.getComponentEnabledSetting(cn) != want) pm.setComponentEnabledSetting(cn, want, PackageManager.DONT_KILL_APP);
            } catch (Throwable t) {
                Log.w(TAG, "tile " + i + ": " + t);
            }
        }
    }

    /** The phone's answer reaches the watch here even when the app is closed. */
    public static class Link extends WearableListenerService {
        @Override
        public void onMessageReceived(MessageEvent e) {
            if (!PATH.equals(e.getPath())) return;
            try {
                byte[] d = e.getData();
                JSONObject o = new JSONObject(new String(d == null ? new byte[0] : d, StandardCharsets.UTF_8));
                if (o.optString("error").isEmpty()) store(getApplicationContext(), o);
            } catch (Throwable t) {
                Log.w(TAG, "view: " + t);
            }
        }
    }
}
