package net.witbox.app;

import android.util.Log;

import com.google.android.gms.wearable.MessageEvent;
import com.google.android.gms.wearable.Wearable;
import com.google.android.gms.wearable.WearableListenerService;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The phone's side of the watch app. A watch cannot reach the user's server (it is not on the
 * tailnet), so the watch app talks only to this service through the Wearable Data Layer and the
 * phone does the talking to the server:
 *   /witbox/summary  ->  /witbox/summary  {lang, bots:[...]} or {error}
 *   /witbox/ask {req, botId, text}  ->  /witbox/reply {req, done, text, error?, approval?, status}  (several; the last has done:true)
 *   /witbox/stop {botId}
 */
public class WearBridge extends WearableListenerService {
    private static final String TAG = "CBWear";
    private static final ExecutorService POOL = Executors.newCachedThreadPool();

    @Override
    public void onMessageReceived(MessageEvent e) {
        final String path = e.getPath(), node = e.getSourceNodeId();
        final byte[] data = e.getData();
        POOL.execute(() -> {
            try {
                if ("/witbox/summary".equals(path)) summary(node);
                else if ("/witbox/ask".equals(path)) ask(node, new JSONObject(new String(data, StandardCharsets.UTF_8)));
                else if ("/witbox/stop".equals(path)) Api.post(getApplicationContext(), "/api/mobile/stop", new JSONObject().put("botId", new JSONObject(new String(data, StandardCharsets.UTF_8)).optString("botId")));
            } catch (Throwable t) {
                Log.w(TAG, path + ": " + t);
            }
        });
    }

    private void send(String node, String path, JSONObject o) {
        try {
            Wearable.getMessageClient(getApplicationContext()).sendMessage(node, path, o.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Throwable t) {
            Log.w(TAG, "send " + path + ": " + t);
        }
    }

    private void summary(String node) throws Exception {
        JSONObject out = new JSONObject();
        JSONObject s = null;
        String err = "";
        if (!Prefs.hasServer(this)) err = "no_server";
        else {
            try {
                s = Api.get(this, "/api/mobile/summary");
                Widgets.sp(this).edit().putString("summary", s.toString()).apply();
            } catch (Throwable t) {
                err = "unreachable";
                s = Widgets.cached(this); // the list of bots rarely changes: show the last known one
            }
        }
        out.put("lang", s == null ? (Widgets.he(null) ? "he" : "en") : s.optString("lang", "he"));
        JSONArray bots = new JSONArray();
        JSONArray a = s == null ? null : s.optJSONArray("bots");
        for (int i = 0; a != null && i < a.length(); i++) {
            JSONObject b = a.getJSONObject(i);
            bots.put(new JSONObject().put("id", b.optString("id")).put("name", b.optString("name")).put("main", b.optBoolean("main"))
                    .put("status", b.optString("status")).put("color", b.optString("color")).put("path", b.optString("path"))
                    .put("eye", b.optString("eye")).put("gaze", b.optJSONArray("gaze")));
        }
        out.put("bots", bots);
        if (!err.isEmpty() && bots.length() == 0) out.put("error", err);
        send(node, "/witbox/summary", out);
    }

    private void ask(final String node, JSONObject q) throws Exception {
        final String req = q.optString("req"), botId = q.optString("botId"), text = q.optString("text").trim();
        JSONObject last;
        try {
            if (text.isEmpty() || botId.isEmpty()) throw new IllegalArgumentException("empty");
            last = Api.ask(getApplicationContext(), botId, text, true, "watch", f -> {
                try {
                    send(node, "/witbox/reply", new JSONObject().put("req", req).put("done", false).put("text", f.optString("text"))
                            .put("status", f.optString("status")).put("approval", f.optBoolean("approval")));
                } catch (Throwable ignored) {
                }
                return true;
            });
        } catch (Throwable t) {
            boolean he = Widgets.he(Widgets.cached(this)); // shown on the watch as it is
            last = new JSONObject().put("error", !Prefs.hasServer(this) ? Widgets.L(he, "WitBox בטלפון לא מחובר לשרת שלך.", "WitBox on the phone is not connected to your server.")
                    : Widgets.L(he, "הטלפון לא מצליח להגיע לשרת. האם Tailscale מחובר?", "The phone cannot reach your server. Is Tailscale connected?"));
        }
        JSONObject out = new JSONObject().put("req", req).put("done", true).put("text", last.optString("text")).put("status", "");
        if (!last.optString("error").isEmpty()) out.put("error", last.optString("error"));
        send(node, "/witbox/reply", out);
        Widgets.refresh(getApplicationContext());
    }
}
