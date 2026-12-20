package net.witbox.app;

import android.net.Uri;
import android.util.Log;

import com.google.android.gms.tasks.Tasks;
import com.google.android.gms.wearable.ChannelClient;

import com.google.android.gms.wearable.CapabilityClient;
import com.google.android.gms.wearable.MessageEvent;
import com.google.android.gms.wearable.Node;
import com.google.android.gms.wearable.Wearable;
import com.google.android.gms.wearable.WearableListenerService;

import org.json.JSONArray;
import org.json.JSONObject;

import android.content.Context;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import androidx.core.app.NotificationCompat;
import android.os.Handler;
import android.os.Looper;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * The phone's side of the watch app. A watch cannot reach the user's server (it is not on the
 * tailnet), so the watch app talks only to this service through the Wearable Data Layer and the
 * phone does the talking to the server:
 *   /witbox/summary  ->  /witbox/summary  {lang, bots:[...]} or {error}
 *   /witbox/ask {req, botId, text}  ->  /witbox/reply {req, done, text, error?, approval?, status, cards?}  (several; the last has done:true;
 *                                       cards: what the bot showed besides its words, as a few small things a watch can draw)
 *   /witbox/stop {botId}
 *   /witbox/say {req, text}  ->  the answer spoken by the server's own voice, as a file on the channel /witbox/voice/<req>
 *                                (a watch rarely has a voice for Hebrew); or the message /witbox/voice {req, error} when there is none
 * and it brings the watch app its updates (the summary carries watchLatest, the newest watch app the server has):
 *   phone: /witbox/version  ->  watch: /witbox/version {version, code}        (a watch app before 1.13.1 does not answer)
 *   watch: /witbox/update   "bring me the update" (or the app's page asks: bridge command updateWatch)
 *   a watch app that can (1.26.1 on; its version answer says fetch:true) fetches the package itself, over Wi-Fi or mobile data:
 *   phone: /witbox/fetch {version, sha256, size, release, cell}     release: the package in the public release; cell: ask | always | never
 *   watch: /witbox/update/state {phase:"net"} | {phase:"ask", size} | {phase:"fetch", pct, via, from} | {phase:"bluetooth"}
 *   phone: /witbox/fetch/answer {use:"cell"|"bt"}                   the owner's answer to "ask" (bridge command watchUpdateAnswer)
 *   on {phase:"bluetooth"}, and for an older watch app, the package goes over Bluetooth:
 *   phone: /witbox/update {phase:"download", pct} | {error}   then the package on the channel /witbox/update/<version>/<sha256>/<size>
 *   watch: /witbox/update/state {phase:"send", pct} | {phase:"install"} | {phase:"confirm"} | {phase:"done", version} | {error}
 * Only a watch the owner knows is answered: the watch that was here first, and any later one the owner allowed on this phone (Watches).
 * Every step also goes to the app's page as the event watchUpdateProgress {phase, pct?, version?} or watchUpdateError {message}.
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
                // Only a watch the owner knows is answered (Watches). An answer to what this phone itself started is always taken.
                // (update steps only from a known watch: updates go to no other — watch(c, true))
                boolean answer = PATH_VERSION.equals(path) || (PATH_UPDATE_STATE.equals(path) && updating.get() && Watches.known(getApplicationContext(), node));
                if (!answer && !Watches.allowed(getApplicationContext(), node)) {
                    refuse(node, path, data);
                    return;
                }
                if ("/witbox/summary".equals(path)) summary(getApplicationContext(), node);
                else if ("/witbox/ask".equals(path)) ask(node, new JSONObject(new String(data, StandardCharsets.UTF_8)));
                else if ("/witbox/say".equals(path)) say(node, new JSONObject(new String(data, StandardCharsets.UTF_8)));
                else if (path != null && path.startsWith("/witbox/hear/")) hear(node, path, data);
                else if ("/witbox/watchview".equals(path)) watchView(node);
                else if ("/witbox/history".equals(path)) history(node, new JSONObject(new String(data, StandardCharsets.UTF_8)));
                else if ("/witbox/watchset".equals(path)) watchSet(node, new JSONObject(new String(data, StandardCharsets.UTF_8)));
                else if ("/witbox/connect".equals(path)) connectWatch(getApplicationContext(), true);   // "Connect to Tailscale" in the watch's own settings
                else if ("/witbox/login".equals(path)) watchLink(new JSONObject(new String(data, StandardCharsets.UTF_8)));
                else if (PATH_VERSION.equals(path)) {
                    CompletableFuture<JSONObject> w = VERSION_WAIT.remove(node);
                    if (w != null) w.complete(new JSONObject(new String(data, StandardCharsets.UTF_8)));
                } else if (PATH_UPDATE.equals(path)) updateFromWatch(node, data != null && data.length > 0 && new JSONObject(new String(data, StandardCharsets.UTF_8)).optBoolean("fetch"));
                else if (PATH_UPDATE_STATE.equals(path)) watchState(node, new JSONObject(new String(data, StandardCharsets.UTF_8)));
                else if ("/witbox/stop".equals(path)) Api.post(getApplicationContext(), "/api/mobile/stop", new JSONObject().put("botId", new JSONObject(new String(data, StandardCharsets.UTF_8)).optString("botId")));
            } catch (Throwable t) {
                Log.w(TAG, path + ": " + t);
            }
        });
    }

    private void send(String node, String path, JSONObject o) {
        sendTo(getApplicationContext(), node, path, o);
    }

    private static void sendTo(Context c, String node, String path, JSONObject o) {
        try {
            Wearable.getMessageClient(c).sendMessage(node, path, o.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Throwable t) {
            Log.w(TAG, "send " + path + ": " + t);
        }
    }

    /** A watch the owner has not allowed yet: it is told so (its screen says "approve this watch on the phone") and gets nothing else. */
    private void refuse(String node, String path, byte[] data) throws Exception {
        boolean he = Widgets.he(Widgets.cached(this));
        if ("/witbox/summary".equals(path)) {
            send(node, "/witbox/summary", new JSONObject().put("lang", he ? "he" : "en").put("bots", new JSONArray()).put("error", "new_watch"));
        } else if ("/witbox/watchview".equals(path)) {
            send(node, "/witbox/watchview", new JSONObject().put("error", "new_watch"));
        } else if ("/witbox/ask".equals(path)) {
            send(node, "/witbox/reply", new JSONObject().put("req", new JSONObject(new String(data, StandardCharsets.UTF_8)).optString("req")).put("done", true)
                    .put("text", "").put("status", "").put("error", Widgets.L(he, "אשרו את השעון הזה ב-WitBox בטלפון.", "Approve this watch in WitBox on your phone.")));
        }
    }

    /**
     * A notification for the owner, passed on to the watch app while the watch is with this phone (the watch app shows
     * it itself; away from the phone it looks for new ones by itself every quarter of an hour). Any thread but the
     * main one. True when a watch took it: the phone then keeps its own copy off the watch, so it is not shown twice.
     */
    static boolean pushNotify(Context c, JSONObject n) {
        boolean sent = false;
        try {
            byte[] data = new JSONObject().put("id", n.optString("id")).put("botId", n.optString("botId")).put("bot", n.optString("botName"))
                    .put("title", n.optString("title")).put("body", n.optString("body")).put("ts", n.optLong("ts", System.currentTimeMillis()))
                    .put("high", "high".equals(n.optString("priority"))).toString().getBytes(StandardCharsets.UTF_8);
            if (data.length > 60_000) return false;
            for (Node node : Tasks.await(Wearable.getCapabilityClient(c).getCapability(WEAR_CAPABILITY, CapabilityClient.FILTER_REACHABLE), 3, TimeUnit.SECONDS).getNodes()) {
                if (!Watches.known(c, node.getId())) continue;      // a watch the owner has not allowed gets nothing
                try {
                    Tasks.await(Wearable.getMessageClient(c).sendMessage(node.getId(), "/witbox/notify", data), 4, TimeUnit.SECONDS);
                    sent = true;
                } catch (Throwable t) {
                    Log.w(TAG, "notify the watch: " + t);
                }
            }
        } catch (Throwable t) {      // no Google Play services, no watch
            Log.w(TAG, "notify the watch: " + t);
        }
        return sent;
    }

    /** The owner allowed a new watch (or not), in the app: an allowed watch gets its bots now. */
    static void watchAnswer(Context c, String node, boolean allow) {
        final Context app = c.getApplicationContext();
        Watches.answer(app, node, allow);
        if (allow) POOL.execute(() -> {
            try {
                summary(app, node);
            } catch (Throwable t) {
                Log.w(TAG, "welcome: " + t);
            }
        });
    }

    private static void summary(Context c, String node) throws Exception {
        JSONObject out = new JSONObject();
        JSONObject s = null;
        String err = "";
        if (!Prefs.hasServer(c)) err = "no_server";
        else {
            try {
                s = Api.get(c, "/api/mobile/summary");
                Widgets.sp(c).edit().putString("summary", s.toString()).apply();
            } catch (Throwable t) {
                err = "unreachable";
                s = Widgets.cached(c); // the list of bots rarely changes: show the last known one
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
        out.put("hear", true);   // c phone app passes recordings on to the server (see hear)
        if (err.isEmpty()) {
            String latest = watchLatest(c);
            if (!latest.isEmpty()) out.put("watchLatest", latest);
        }
        if (!err.isEmpty() && bots.length() == 0) out.put("error", err);
        // The watch has no settings of its own: whether it may reach the server by itself when c phone is away,
        // and where the server is, it learns here (absent = switched off; the watch then forgets it).
        String target = Net.watchDirect(c) && Prefs.hasServer(c) ? Net.target(Prefs.serverUrl(c)) : null;
        if (target != null) out.put("direct", new JSONObject().put("server", target).put("control", Net.controlUrl(c)));
        sendTo(c, node, "/witbox/summary", out);
    }

    /**
     * The watch's own node wants a sign-in to the tailnet: the link is opened here, on the phone, from a
     * notification. Only a link to the sign-in service is taken (Tailscale's, or the configured control
     * server's), and only while the owner has the watch's own connection switched on.
     */
    /** The watch's tiles ask for the bots and the dashboard as a watch can draw them (the server's /api/mobile/watch). */
    private void watchView(String node) throws Exception {
        JSONObject o;
        try {
            o = Prefs.hasServer(this) ? Api.get(this, "/api/mobile/watch") : new JSONObject().put("error", "no_server");
        } catch (Throwable t) {
            o = new JSONObject().put("error", "unreachable");
        }
        byte[] b = o.toString().getBytes(StandardCharsets.UTF_8);
        if (b.length > 90_000) {                       // a message holds about 100 KB: the widgets go first
            o.put("widgets", new JSONArray());
        }
        send(node, "/witbox/watchview", o);
    }

    /** The conversation with a bot, a page of it, for a watch that has no connection of its own (the server's /api/mobile/history). */
    private void history(String node, JSONObject q) throws Exception {
        String botId = q.optString("botId");
        long before = q.optLong("before");
        JSONObject o;
        try {
            o = Api.get(this, "/api/mobile/history?limit=30&botId=" + Uri.encode(botId) + (before > 0 ? "&before=" + before : ""));
            JSONArray m = o.optJSONArray("messages");
            while (m != null && m.length() > 4 && o.toString().getBytes(StandardCharsets.UTF_8).length > 80_000) m.remove(0);   // a message holds about 100 KB
        } catch (Throwable t) {
            o = new JSONObject().put("error", "unreachable");
        }
        send(node, "/witbox/history", o.put("botId", botId));
    }

    /**
     * A setting changed on the watch itself (its Settings screen): passed on to the server, where the watch's settings
     * live, and answered with the fresh view. Only the watch's own two settings calls are taken.
     */
    private void watchSet(String node, JSONObject o) throws Exception {
        String path = o.optString("path");
        if (!"/api/watch/settings".equals(path) && !"/api/watch/face".equals(path)) return;
        JSONObject body = o.optJSONObject("body");
        try {
            Api.post(this, path, body == null ? new JSONObject() : body);
        } catch (Throwable t) {
            Log.w(TAG, "watch setting: " + t);
        }
        watchView(node);
    }

    private void watchLink(JSONObject o) throws Exception {
        String url = o.optString("url");
        if (!url.isEmpty() && !watchLogin(url)) o.remove("url");
        emit("watchLink", o);   // the page shows the steps of "Connect the watch"
    }

    /** "Connect the watch" (or switching it off): the watch gets the server's address now, and answers with /witbox/login. Worker thread. */
    static String connectWatch(Context c, boolean on) {
        try {
            Net.setWatchDirect(c, on);
            Object[] w = watch(c, true);
            if (w == null) return "no watch";
            JSONObject o = new JSONObject();
            String target = on && Prefs.hasServer(c) ? Net.target(Prefs.serverUrl(c)) : null;
            if (on && target == null) return "no server";
            if (target != null) o.put("direct", new JSONObject().put("server", target).put("control", Net.controlUrl(c)));
            Tasks.await(Wearable.getMessageClient(c).sendMessage(((Node) w[0]).getId(), "/witbox/direct", o.toString().getBytes(StandardCharsets.UTF_8)), 8, TimeUnit.SECONDS);
            return null;
        } catch (Throwable t) {
            Log.w(TAG, "connect watch: " + t);
            return "unreachable";
        }
    }

    private boolean watchLogin(String url) {
        if (!Net.watchDirect(this) || url == null) return false;
        String control = Net.controlUrl(this);
        boolean ok = control.isEmpty() ? url.startsWith("https://login.tailscale.com/") : Prefs.sameOrigin(url, control);
        if (!ok) {
            Log.w(TAG, "watch sign-in link refused");
            return false;
        }
        boolean he = Widgets.he(Widgets.cached(this));
        PendingIntent pi = PendingIntent.getActivity(this, 5, new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        try {   // straight to the sign-in page when Android lets this app open a screen now (it is in front); else the notification below
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Throwable ignored) {
        }
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.notify(NOTIF_WATCH_LOGIN, new NotificationCompat.Builder(this, App.CH_MESSAGES)
                .setSmallIcon(R.drawable.ic_stat)
                .setColor(0xFFD97757)
                .setContentTitle(Widgets.L(he, "חיבור השעון לרשת ה-Tailscale שלך", "Connect your watch to your Tailscale network"))
                .setContentText(Widgets.L(he, "הקישו כדי להתחבר פעם אחת. אחר כך השעון יגיע ל-WitBox גם כשהטלפון רחוק.", "Tap to sign in once. After that the watch reaches WitBox even when the phone is away."))
                .setStyle(new NotificationCompat.BigTextStyle().bigText(Widgets.L(he, "הקישו כדי להתחבר פעם אחת. אחר כך השעון יגיע ל-WitBox גם כשהטלפון רחוק.", "Tap to sign in once. After that the watch reaches WitBox even when the phone is away.")))
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build());
        return true;
    }

    private static final int NOTIF_WATCH_LOGIN = 1003;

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
        JSONArray cards = last.optJSONArray("cards");
        if (cards != null && cards.length() > 0) {
            out.put("cards", cards);
            // a message to the watch has to stay small (the Data Layer takes about 100 KB): the words matter more
            if (out.toString().getBytes(StandardCharsets.UTF_8).length > 60_000) out.remove("cards");
        }
        send(node, "/witbox/reply", out);
        Widgets.refresh(getApplicationContext());
    }

    /**
     * A question recorded on the watch, for the server to write down. It arrives in parts
     * (/witbox/hear/<req>/<lang>/<part>/<parts>, a message is too small for a recording) and is answered with
     * /witbox/heard {req, text} or {req, error}.
     */
    private static final ConcurrentHashMap<String, byte[][]> HEAR = new ConcurrentHashMap<>();

    private void hear(String node, String path, byte[] data) throws Exception {
        String[] p = path.split("/");
        if (p.length != 7 || data == null || data.length == 0 || data.length > 100_000) return;
        final String req = p[3], lang = "en".equals(p[4]) ? "en" : "he";
        if (!req.matches("[A-Za-z0-9-]{1,64}") || !p[5].matches("\\d{1,2}") || !p[6].matches("\\d{1,2}")) return;
        final int i = Integer.parseInt(p[5]), n = Integer.parseInt(p[6]);
        if (n < 1 || n > 40 || i >= n) return;
        if (HEAR.size() > 3 && !HEAR.containsKey(req)) HEAR.clear();   // recordings that never arrived whole
        byte[][] parts = HEAR.computeIfAbsent(req, k -> new byte[n][]);
        if (parts.length != n) return;
        byte[] all;
        synchronized (parts) {
            parts[i] = data;
            int size = 0;
            for (byte[] part : parts) {
                if (part == null) return;
                size += part.length;
            }
            if (HEAR.remove(req) == null) return;
            all = new byte[size];
            int at = 0;
            for (byte[] part : parts) {
                System.arraycopy(part, 0, all, at, part.length);
                at += part.length;
            }
        }
        JSONObject out = new JSONObject().put("req", req);
        try {
            JSONObject r = Api.postBytes(getApplicationContext(), "/api/stt?lang=" + lang, all, "audio/wav");
            out.put("text", r.optString("text")).put("error", r.optString("error"));
        } catch (Throwable t) {
            Log.w(TAG, "hear: " + t);
            out.put("error", "unreachable");
        }
        send(node, "/witbox/heard", out);
    }

    private void say(String node, JSONObject q) throws Exception {
        final String req = q.optString("req"), text = q.optString("text").trim();
        if (req.isEmpty() || !req.matches("[A-Za-z0-9-]{1,64}")) return;
        try {
            if (text.isEmpty()) throw new IllegalArgumentException("empty");
            byte[] audio = Api.postRaw(getApplicationContext(), "/api/tts", new JSONObject().put("text", text.length() > 1100 ? text.substring(0, 1100) : text).put("compact", true));
            if (audio.length < 100) throw new IllegalStateException("no audio");
            File dir = new File(getCacheDir(), "wear-voice");
            dir.mkdirs();
            File[] old = dir.listFiles();
            if (old != null) for (File f : old) if (System.currentTimeMillis() - f.lastModified() > 10 * 60_000L) f.delete();
            File f = new File(dir, req);
            try (FileOutputStream o = new FileOutputStream(f)) {
                o.write(audio);
            }
            ChannelClient cc = Wearable.getChannelClient(getApplicationContext());
            ChannelClient.Channel ch = Tasks.await(cc.openChannel(node, "/witbox/voice/" + req), 15, TimeUnit.SECONDS);
            Tasks.await(cc.sendFile(ch, Uri.fromFile(f)), 15, TimeUnit.SECONDS); // the watch closes the channel when it has the whole file
        } catch (Throwable t) {
            Log.w(TAG, "say: " + t);
            send(node, "/witbox/voice", new JSONObject().put("req", req).put("error", true));
        }
    }

    // ---------------------------------------------------------------- the watch app's updates

    private static final String PATH_FETCH = "/witbox/fetch", PATH_FETCH_ANSWER = "/witbox/fetch/answer", KEY_CELL = "watch_update_cell";
    private static final String PATH_VERSION = "/witbox/version", PATH_UPDATE = "/witbox/update", PATH_UPDATE_STATE = "/witbox/update/state",
            WEAR_APK = "WitBox-wear.apk", WEAR_CAPABILITY = "witbox_wear";
    private static final ConcurrentHashMap<String, CompletableFuture<JSONObject>> VERSION_WAIT = new ConcurrentHashMap<>();
    private static final AtomicBoolean updating = new AtomicBoolean();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final Runnable WATCHDOG = () -> {
        if (updating.get()) watchError(null, null, "timeout");
    };
    private static volatile String latest = "";
    private static volatile long latestAt;

    interface Reply {
        void on(JSONObject o);
    }

    /** The version of the watch app that the server has now ("" when unknown); asked at most every ten minutes. */
    private static String watchLatest(Context c) {
        if (System.currentTimeMillis() - latestAt > 60_000L) {
            latestAt = System.currentTimeMillis();
            try {
                JSONObject u = Api.get(c, "/api/update"), apps = u.optJSONObject("apps");
                latest = apps != null && apps.has(WEAR_APK) ? u.optString("current") : "";
            } catch (Throwable t) { // an older server, or a hiccup: keep what we knew
                Log.w(TAG, "update info: " + t);
            }
        }
        return latest;
    }

    /** Worker thread. {node, hasApp}: the watch with the WitBox app, a nearby one first; else any connected watch; else null. */
    private static Object[] watch(Context c) {
        return watch(c, false);
    }

    /**
     * Worker thread. knownOnly: only a watch the owner knows (Watches), never a new one or one without the app — for
     * everything that sends the watch something (the server's address, update steps): a watch the owner has not
     * allowed gets nothing. The first watch of an installation is taken here as Watches.allowed takes it.
     */
    private static Object[] watch(Context c, boolean knownOnly) {
        try {
            if (knownOnly) Watches.seed(c);
            Node best = null;
            for (Node n : Tasks.await(Wearable.getCapabilityClient(c).getCapability(WEAR_CAPABILITY, CapabilityClient.FILTER_REACHABLE), 5, TimeUnit.SECONDS).getNodes()) {
                if (knownOnly && !Watches.known(c, n.getId())) continue;
                if (best == null || (Watches.known(c, n.getId()) && !Watches.known(c, best.getId()))     // a watch the owner knows, before a new one
                        || (Watches.known(c, n.getId()) == Watches.known(c, best.getId()) && n.isNearby() && !best.isNearby())) best = n;
            }
            if (best != null) return new Object[]{best, true};
            if (knownOnly) return null;
            List<Node> all = Tasks.await(Wearable.getNodeClient(c).getConnectedNodes(), 5, TimeUnit.SECONDS);
            for (Node n : all) if (best == null || (n.isNearby() && !best.isNearby())) best = n;
            return best == null ? null : new Object[]{best, false};
        } catch (Throwable t) { // no Google Play services, no watch ever paired
            Log.w(TAG, "watch lookup: " + t);
            return null;
        }
    }

    /** Bridge command getWatchInfo: {connected, name, version, hasApp}; version is null when the watch app is too old to say. */
    static void watchInfo(final Context c, final Reply cb) {
        POOL.execute(() -> {
            JSONObject o = new JSONObject();
            try {
                Object[] w = watch(c);
                o.put("cell", cellMode(c)).put("direct", Net.watchDirect(c)).put("connected", w != null).put("name", JSONObject.NULL).put("version", JSONObject.NULL).put("hasApp", w != null && (Boolean) w[1]);
                if (w != null) {
                    Node n = (Node) w[0];
                    o.put("name", n.getDisplayName());
                    CompletableFuture<JSONObject> f = new CompletableFuture<>();
                    VERSION_WAIT.put(n.getId(), f);
                    try {
                        Tasks.await(Wearable.getMessageClient(c).sendMessage(n.getId(), PATH_VERSION, new byte[0]), 5, TimeUnit.SECONDS);
                        JSONObject a = f.get(4, TimeUnit.SECONDS);
                        String v = a.optString("version");
                        if (!v.isEmpty()) o.put("version", v).put("hasApp", true);
                        o.put("fetch", a.optBoolean("fetch"));   // this watch app downloads its updates itself
                        if (a.optJSONObject("face") != null) o.put("face", a.optJSONObject("face")); // WitBox's watch face: {supported, installed, active, error}
                        if (a.optJSONObject("direct") != null) o.put("own", a.optJSONObject("direct")); // the watch's own connection: {on, signedIn, server, available}
                    } catch (Throwable t) { // an old watch app, or none at all: no answer
                        VERSION_WAIT.remove(n.getId(), f);
                    }
                }
            } catch (Throwable t) {
                Log.w(TAG, "watch info: " + t);
            }
            cb.on(o);
        });
    }

    /** May the watch download an update over its own mobile data when it has no Wi-Fi: "ask" (default), "always", "never". */
    static String cellMode(Context c) {
        String m = Prefs.sp(c).getString(KEY_CELL, "ask");
        return "always".equals(m) || "never".equals(m) ? m : "ask";
    }

    /** Bridge command setWatchCell {mode}. */
    static void setCellMode(Context c, String mode) {
        Prefs.sp(c).edit().putString(KEY_CELL, "always".equals(mode) || "never".equals(mode) ? mode : "ask").apply();
    }

    /** Bridge command watchUpdateAnswer {use:"cell"|"bt", always}: the owner's answer to the watch's "mobile data or Bluetooth?". */
    static void answer(final Context c, final String use, boolean always) {
        if (always && "cell".equals(use)) setCellMode(c, "always");
        POOL.execute(() -> {
            try {
                Object[] w = watch(c, true);
                if (w != null) Wearable.getMessageClient(c).sendMessage(((Node) w[0]).getId(), PATH_FETCH_ANSWER,
                        new JSONObject().put("use", "cell".equals(use) ? "cell" : "bt").toString().getBytes(StandardCharsets.UTF_8));
            } catch (Throwable t) {
                Log.w(TAG, "answer: " + t);
            }
        });
    }

    /** Worker thread. Whether the watch app on this node fetches its updates itself (it says so with its version). */
    private static boolean canFetch(Context c, String node) {
        CompletableFuture<JSONObject> f = new CompletableFuture<>();
        VERSION_WAIT.put(node, f);
        try {
            Tasks.await(Wearable.getMessageClient(c).sendMessage(node, PATH_VERSION, new byte[0]), 5, TimeUnit.SECONDS);
            return f.get(4, TimeUnit.SECONDS).optBoolean("fetch");
        } catch (Throwable t) {
            VERSION_WAIT.remove(node, f);
            return false;
        }
    }

    /**
     * Worker thread. Tells the watch to fetch the package itself; true when the instruction went out. What the
     * watch needs comes from the server: the checksum of the package it serves, and where the same package is in
     * the public release (for a watch without its own connection to the server).
     */
    private static boolean tellFetch(Context c, String node) {
        try {
            JSONObject u = Api.get(c, "/api/update"), f = u.getJSONObject("apps").getJSONObject(WEAR_APK);
            String release = u.optString("release");
            JSONObject o = new JSONObject().put("version", u.optString("current")).put("sha256", f.getString("sha256")).put("size", f.optLong("size", 0))
                    .put("release", release.startsWith("https://github.com/") ? release + WEAR_APK : "")
                    .put("cell", u.optString("watchCell").matches("ask|always|never") ? u.optString("watchCell") : cellMode(c));   // the setting lives on the server (Settings → Watch); an older server: this phone's copy
            try {
                Tasks.await(Wearable.getMessageClient(c).sendMessage(node, PATH_FETCH, o.toString().getBytes(StandardCharsets.UTF_8)), 8, TimeUnit.SECONDS);
            } catch (java.util.concurrent.TimeoutException slow) {
                // Not confirmed in time, but it may still arrive: the instruction counts as sent. Falling back to
                // Bluetooth here would send the package a second time while the watch fetches it. A watch that
                // never got it stays silent, and the watchdog below says so.
                Log.w(TAG, "fetch instruction: not confirmed yet");
            }
            arm(2 * 60_000L);
            watchProgress(c, null, "net", -1);
            return true;
        } catch (Throwable t) {
            Log.w(TAG, "fetch instruction: " + t);
            return false;
        }
    }

    /** Bridge command updateWatch {url, sha256, version, size}. Returns null when it started, else the error. */
    static String updateWatch(final Context c, JSONObject args) {
        final String url = args.optString("url"), sha = args.optString("sha256"), version = args.optString("version");
        final long size = args.optLong("size", 0);
        String bad = Updater.badRequest(c, url, sha);
        if (bad != null) return bad;
        if (!updating.compareAndSet(false, true)) return "busy";
        POOL.execute(() -> {
            Object[] w = watch(c, true);
            if (w == null) {
                watchError(c, null, "no watch");
                return;
            }
            String node = ((Node) w[0]).getId();
            if (canFetch(c, node) && tellFetch(c, node)) return;   // from here the watch reports (watchState)
            transfer(c, node, url, sha, version, size);
        });
        return null;
    }

    /** a is a newer version than b ("1.26.5" against "1.26.4"); false when either is not a version. */
    private static boolean newer(String a, String b) {
        try {
            String[] x = a.trim().split("[.\\-+]"), y = b.trim().split("[.\\-+]");
            for (int i = 0; i < 3; i++) {
                int p = Integer.parseInt(x[i]), q = Integer.parseInt(y[i]);
                if (p != q) return p > q;
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    /**
     * "Update the watch" pressed on another interface (the server passes it on to every phone app): this phone, if a
     * watch with WitBox is connected to it and behind the server, tells it to fetch the update; nothing otherwise.
     */
    static void pushUpdate(final Context c) {
        POOL.execute(() -> {
            try {
                Object[] w = watch(c, true);
                if (w == null || !(Boolean) w[1] || !Prefs.hasServer(c)) return;
                String node = ((Node) w[0]).getId();
                CompletableFuture<JSONObject> f = new CompletableFuture<>();
                VERSION_WAIT.put(node, f);
                JSONObject v;
                try {
                    Tasks.await(Wearable.getMessageClient(c).sendMessage(node, PATH_VERSION, new byte[0]), 5, TimeUnit.SECONDS);
                    v = f.get(4, TimeUnit.SECONDS);
                } catch (Throwable t) {
                    VERSION_WAIT.remove(node, f);
                    return;
                }
                String server = Api.get(c, "/api/update").optString("current");
                if (!newer(server, v.optString("version"))) return;
                if (!updating.compareAndSet(false, true)) return;
                if (v.optBoolean("fetch") && tellFetch(c, node)) return;
                bluetooth(c, node);
            } catch (Throwable t) {
                Log.w(TAG, "pushed update: " + t);
            }
        });
    }

    /** The watch's Update chip: the same, with what the server says it has. */
    private void updateFromWatch(String node, boolean fetches) {
        Context c = getApplicationContext();
        if (!updating.compareAndSet(false, true)) return; // one is on its way already; its steps reach the watch too
        if (fetches && Prefs.hasServer(c) && tellFetch(c, node)) return;
        bluetooth(c, node);
    }

    /** Worker thread. The package over Bluetooth: for a watch app that cannot fetch it, and when the watch asks for it. */
    private static void bluetooth(Context c, String node) {
        try {
            if (!Prefs.hasServer(c)) throw new IllegalStateException("no server");
            JSONObject u = Api.get(c, "/api/update"), f = u.getJSONObject("apps").getJSONObject(WEAR_APK);
            transfer(c, node, Net.base(c) + "/downloads/" + WEAR_APK, f.getString("sha256"), u.optString("current"), f.optLong("size", 0));
        } catch (Throwable t) {
            Log.w(TAG, "update for the watch: " + t);
            watchError(c, node, "unreachable");
        }
    }

    /** Worker thread: server -> this phone -> the watch. The watch checks the package again and installs it. */
    private static void transfer(final Context c, final String node, String url, String sha, String version, long size) {
        try {
            sha = sha.toLowerCase(java.util.Locale.ROOT);
            if (!version.matches("[0-9A-Za-z.-]{1,32}")) version = "0";
            File apk = new File(Updater.dir(c), WEAR_APK);
            final int[] last = {-1};
            watchProgress(c, node, "download", 0);
            Updater.fetch(c, url, sha, size, apk, pct -> {
                if (pct >= last[0] + 5 || (pct == 100 && last[0] != 100)) watchProgress(c, node, "download", last[0] = pct);
            });
            String why = Updater.checkApk(c, apk); // the watch app is this app's twin: same package name, same key
            if (why != null) throw new java.io.IOException(why);
            emit("watchUpdateProgress", new JSONObject().put("phase", "send").put("pct", 0));
            ChannelClient cc = Wearable.getChannelClient(c);
            ChannelClient.Channel ch = Tasks.await(cc.openChannel(node, PATH_UPDATE + "/" + version + "/" + sha + "/" + apk.length()), 20, TimeUnit.SECONDS);
            arm(10 * 60_000L);
            // the watch closes the channel when it has the whole file; from here on it reports the steps itself (watchState)
            Tasks.await(cc.sendFile(ch, Uri.fromFile(apk)), 10, TimeUnit.MINUTES);
        } catch (Throwable t) {
            Log.w(TAG, "watch update: " + t);
            String m = t instanceof java.io.IOException && t.getMessage() != null ? t.getMessage() : "transfer failed";
            watchError(c, node, m);
        }
    }

    private static void arm(long ms) {
        MAIN.removeCallbacks(WATCHDOG);
        if (ms > 0) MAIN.postDelayed(WATCHDOG, ms);
    }

    private static void emit(String event, JSONObject o) {
        MainActivity.emitToPage(event, o);
    }

    private static void tell(Context c, String node, JSONObject o) {
        if (c == null || node == null) return;
        try {
            Wearable.getMessageClient(c).sendMessage(node, PATH_UPDATE, o.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Throwable t) {
            Log.w(TAG, "send update step: " + t);
        }
    }

    /** A step done on the phone: to the page, and to the watch's own "Updating" screen. */
    private static void watchProgress(Context c, String node, String phase, int pct) {
        try {
            JSONObject o = new JSONObject().put("phase", phase);
            if (pct >= 0) o.put("pct", pct);
            emit("watchUpdateProgress", o);
            tell(c, node, o);
        } catch (Throwable ignored) {
        }
    }

    private static void watchError(Context c, String node, String message) {
        updating.set(false);
        arm(0);
        try {
            emit("watchUpdateError", new JSONObject().put("message", message));
            tell(c, node, new JSONObject().put("error", message));
        } catch (Throwable ignored) {
        }
    }

    /** What the watch reports while it fetches (or receives) and installs. */
    private void watchState(String node, JSONObject o) throws Exception {
        String err = o.optString("error"), phase = o.optString("phase");
        if (!err.isEmpty()) {
            watchError(null, null, err);
            return;
        }
        if (!phase.matches("net|ask|fetch|bluetooth|send|install|confirm|done")) return;
        boolean done = "done".equals(phase);
        if (done) {
            updating.set(false);
            new File(Updater.dir(getApplicationContext()), WEAR_APK).delete();
        }
        arm(done ? 0 : "confirm".equals(phase) ? 30 * 60_000L : "bluetooth".equals(phase) ? 15 * 60_000L : 5 * 60_000L);
        JSONObject e = new JSONObject().put("phase", phase);
        if (o.has("pct")) e.put("pct", o.optInt("pct"));
        if (o.has("size")) e.put("size", o.optLong("size"));
        if (!o.optString("via").isEmpty()) e.put("via", o.optString("via").equals("cell") ? "cell" : "wifi");
        if (!o.optString("from").isEmpty()) e.put("from", o.optString("from").equals("server") ? "server" : "release");
        if (done) e.put("version", o.optString("version"));
        emit("watchUpdateProgress", e);
        // the watch found no fast network (or the owner chose Bluetooth): the package goes the old way
        if ("bluetooth".equals(phase)) {
            updating.set(true);
            bluetooth(getApplicationContext(), node);
        }
    }
}
