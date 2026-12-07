package net.witbox.wear;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import net.witbox.net.NetNode;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The watch reaching the WitBox server by itself, for when the phone is away: the built-in connection (NetNode:
 * this app as its own device on the owner's Tailscale network, see net/README.md) and the same server calls the
 * phone's WearBridge makes for the watch. Used by LinkTransport only after the phone could not be reached.
 *
 * What it needs comes from the phone while it is nearby: the server's address (the watch has no settings screen)
 * and one sign-in — the watch asks for a sign-in link and hands it to the phone, where the owner opens it.
 * The node is up only while the app is on screen (it costs about 40 MB of memory and a radio that stays awake)
 * and is taken down half a minute after the app leaves it. See ../../../../../../BUILTIN_NET.md for the numbers.
 */
final class DirectTransport {
    private static final String TAG = "WitBoxWear";
    private static final String PREFS = "direct", K_SERVER = "server", K_CONTROL = "control", K_SIGNED = "signed_in";
    private static final long START_WAIT_MS = 45_000, LINGER_MS = 30_000;

    interface LoginSink {
        /** A step of connecting, for the phone to show: {state, url?, error?, name?}. With "url": the sign-in link
         *  of this watch's node (may come more than once). */
        void onState(JSONObject st);
    }

    private final Context ctx;
    private final SharedPreferences prefs;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newCachedThreadPool();
    private Transport.Listener listener;
    private LoginSink loginSink;
    private volatile JSONObject status = new JSONObject();
    private volatile boolean front = true;
    private volatile int busy;          // requests in flight: the node stays up for them even off screen
    private volatile String sentLogin = "";
    private volatile long reportUntil;  // the owner is connecting the watch from the phone: every step is reported
    private volatile String reported = "";
    static boolean logLoginUrl;         // debug builds only (Env): an emulator has no phone to hand the link to

    DirectTransport(Context c) {
        ctx = c.getApplicationContext();
        prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** What the phone says about the direct connection ({server, control}), or null when it is switched off there. */
    static void configure(Context c, JSONObject cfg) {
        SharedPreferences p = c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String server = cfg == null ? "" : cfg.optString("server"), control = cfg == null ? "" : cfg.optString("control");
        if (server.equals(p.getString(K_SERVER, "")) && control.equals(p.getString(K_CONTROL, ""))) return;
        boolean sameNet = control.equals(p.getString(K_CONTROL, "")) && !server.isEmpty();
        SharedPreferences.Editor e = p.edit().putString(K_SERVER, server).putString(K_CONTROL, control);
        if (!sameNet) e.putBoolean(K_SIGNED, false); // another network, or switched off: the old sign-in is void
        e.apply();
        // at once, not on a thread: the next thing the caller does may be to start the node again
        NetNode.stop();
        if (!sameNet) wipe(new File(c.getNoBackupFilesDir(), "net"));
    }

    /** For the phone's screen: whether this watch has its own connection set up, and to which server. */
    static JSONObject summary(Context c) {
        JSONObject o = new JSONObject();
        try {
            SharedPreferences p = c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String server = p.getString(K_SERVER, "");
            o.put("on", !server.isEmpty()).put("signedIn", !server.isEmpty() && p.getBoolean(K_SIGNED, false)).put("server", server).put("available", NetNode.available(c));
        } catch (Exception ignored) {
        }
        return o;
    }

    private static void wipe(File f) {
        File[] in = f.listFiles();
        if (in != null) for (File x : in) wipe(x);
        f.delete();
    }

    boolean configured() {
        return NetNode.available(ctx) && !prefs.getString(K_SERVER, "").isEmpty();
    }

    /** Ready to stand in for the phone: configured and signed in to the tailnet. */
    boolean usable() {
        return configured() && prefs.getBoolean(K_SIGNED, false);
    }

    void start(Transport.Listener l, LoginSink sink) {
        listener = l;
        loginSink = sink;
    }

    void stop() {
        listener = null;
        loginSink = null;
        main.removeCallbacksAndMessages(null);
        new Thread(() -> {
            NetNode.stop();
            sleep(ctx);
        }).start();
    }

    void foreground() {
        front = true;
        main.removeCallbacks(idle);
    }

    // ---------------------------------------------------------------- the network the watch goes out on by itself
    //
    // The order is the owner's: the phone first (LinkTransport), then Wi-Fi, then mobile data. Away from its phone a
    // watch keeps Wi-Fi and mobile data switched off to save the battery and brings them up by itself only after
    // minutes, so the watch's own connection asks for them: Wi-Fi first, mobile data when there is none. Each step is
    // shown on the screen (onLink: "try-wifi", "try-cell", then "wifi" or "cell" once the server answers). While on
    // mobile data it watches for Wi-Fi and moves over to it. The network is given back when the node stops.
    private static final Object NET = new Object();
    private static android.net.ConnectivityManager.NetworkCallback heldCb;    // the request that keeps `held` up
    private static android.net.ConnectivityManager.NetworkCallback wifiWatch; // on mobile data: Wi-Fi coming back
    private static volatile android.net.Network held;   // the network asked for; the node goes out on it
    private static volatile String via = "";            // "wifi" | "cell" | "" (not known)
    private volatile String told = "";                  // what the screen was last told

    private static String kind(android.net.ConnectivityManager cm, android.net.Network n) {
        try {
            android.net.NetworkCapabilities caps = n == null ? null : cm.getNetworkCapabilities(n);
            if (caps == null || !caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)) return "";
            if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_BLUETOOTH)) return "bt";
            if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR)) return "cell";
            return caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI) || caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET) ? "wifi" : "";
        } catch (Throwable t) {
            return "";
        }
    }

    private void tell(final String how) {
        told = how;
        post(() -> listener.onLink(how));
    }

    /** Worker thread. Asks the system for a network of this kind and waits for it; null when there is none. */
    private android.net.Network request(final android.net.ConnectivityManager cm, int transport, int timeoutMs) {
        final java.util.concurrent.CompletableFuture<android.net.Network> f = new java.util.concurrent.CompletableFuture<>();
        final Context app = ctx;
        android.net.ConnectivityManager.NetworkCallback cb = new android.net.ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(android.net.Network n) {
                f.complete(n);
            }

            @Override
            public void onUnavailable() {
                f.complete(null);
            }

            @Override
            public void onLost(android.net.Network n) {
                if (n.equals(held)) {       // gone: the next request looks for a network again
                    held = null;
                    via = "";
                    NetNode.bind(app, null);
                }
            }
        };
        try {
            cm.requestNetwork(new android.net.NetworkRequest.Builder().addTransportType(transport)
                    .addCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET).build(), cb, timeoutMs);
            android.net.Network n = f.get(timeoutMs + 3000L, java.util.concurrent.TimeUnit.MILLISECONDS);
            if (n != null) {
                heldCb = cb;
                return n;
            }
        } catch (Throwable t) {
            Log.w(TAG, "direct: network " + transport + ": " + t);
        }
        try {
            cm.unregisterNetworkCallback(cb);
        } catch (Throwable ignored) {
        }
        return null;
    }

    /** Worker thread. A network for the node: the one the watch is on, else Wi-Fi, else mobile data. */
    private void acquire() {
        synchronized (NET) {
            final android.net.ConnectivityManager cm = ctx.getSystemService(android.net.ConnectivityManager.class);
            if (cm == null || held != null) return;
            android.net.Network now = cm.getActiveNetwork();
            String k = kind(cm, now);
            android.net.NetworkCapabilities caps = now == null ? null : cm.getNetworkCapabilities(now);
            // The owner's order while the app is in use: Wi-Fi, then mobile data. The Bluetooth of a phone that is near
            // is a slow way out, so it is used only when neither of the two comes up.
            if (("wifi".equals(k) || "cell".equals(k)) && caps != null && caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED)) {
                via = k;                            // a working network already: nothing to ask for
                if ("cell".equals(k)) watchWifi(cm);
                return;
            }
            tell("try-wifi");
            android.net.Network n = request(cm, android.net.NetworkCapabilities.TRANSPORT_WIFI, 9_000);
            String got = "wifi";
            if (n == null) {
                tell("try-cell");
                n = request(cm, android.net.NetworkCapabilities.TRANSPORT_CELLULAR, 30_000);
                got = "cell";
            }
            if (n == null) {
                Log.i(TAG, "direct: neither Wi-Fi nor mobile data" + ("bt".equals(k) ? "; going out through the phone's Bluetooth" : ""));
                via = "";
                watchWifi(cm);
                return;
            }
            held = n;
            via = got;
            Log.i(TAG, "direct: going out on " + got);
            NetNode.bind(ctx, n);
            if ("cell".equals(got)) watchWifi(cm);
        }
    }

    /** On mobile data: when Wi-Fi turns up, the node moves over to it and the mobile data is given back. */
    private void watchWifi(final android.net.ConnectivityManager cm) {
        if (wifiWatch != null) return;
        final Context app = ctx;
        android.net.ConnectivityManager.NetworkCallback cb = new android.net.ConnectivityManager.NetworkCallback() {
            @Override
            public void onCapabilitiesChanged(android.net.Network n, android.net.NetworkCapabilities caps) {
                if (!caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED) || "wifi".equals(via)) return;
                synchronized (NET) {
                    if ("wifi".equals(via)) return;
                    try {
                        if (heldCb != null) cm.unregisterNetworkCallback(heldCb);
                    } catch (Throwable ignored) {
                    }
                    heldCb = null;
                    held = n;
                    via = "wifi";
                    Log.i(TAG, "direct: Wi-Fi is here, moving over to it");
                    NetNode.bind(app, n);
                }
                if (NetNode.started() && listener != null) tell("wifi");
            }

            @Override
            public void onLost(android.net.Network n) {
                if (n.equals(held)) {
                    held = null;
                    via = "";
                    NetNode.bind(app, null);
                }
            }
        };
        try {
            cm.registerNetworkCallback(new android.net.NetworkRequest.Builder().addTransportType(android.net.NetworkCapabilities.TRANSPORT_WIFI)
                    .addCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET).build(), cb);
            wifiWatch = cb;
        } catch (Throwable t) {
            Log.w(TAG, "direct: Wi-Fi watch: " + t);
        }
    }

    /** The server answered over the watch's own connection: the screen is told which network it is, once per change. */
    private void connected() {
        String v = via;
        if (v.isEmpty()) {
            android.net.ConnectivityManager cm = ctx.getSystemService(android.net.ConnectivityManager.class);
            v = cm == null ? "" : kind(cm, cm.getActiveNetwork());
            if ("bt".equals(v)) v = "phone";   // the phone's Bluetooth: its internet, not its app
        }
        if (!v.isEmpty() && !v.equals(told)) tell(v);
    }

    /** The phone answers again: the watch's own connection is not needed, and neither is the network it asked for. */
    void rest() {
        told = "";
        if (busy > 0 || !NetNode.started()) return;
        new Thread(() -> {
            NetNode.stop();
            sleep(ctx);
        }).start();
    }

    /** Gives the network back (the node has stopped, or the phone's connection is switched off). */
    private static void sleep(Context c) {
        synchronized (NET) {
            android.net.ConnectivityManager cm = c.getSystemService(android.net.ConnectivityManager.class);
            for (android.net.ConnectivityManager.NetworkCallback cb : new android.net.ConnectivityManager.NetworkCallback[]{heldCb, wifiWatch}) {
                try {
                    if (cb != null && cm != null) cm.unregisterNetworkCallback(cb);
                } catch (Throwable ignored) {
                }
            }
            heldCb = null;
            wifiWatch = null;
            held = null;
            via = "";
            NetNode.bind(c.getApplicationContext(), null);
        }
    }

    void background() {
        front = false;
        main.removeCallbacks(idle);
        main.postDelayed(idle, LINGER_MS);
    }

    private final Runnable idle = new Runnable() {
        @Override
        public void run() {
            if (front || !NetNode.started()) return;
            if (busy > 0 || System.currentTimeMillis() < reportUntil) main.postDelayed(this, LINGER_MS); // an answer is still on its way, or the owner is signing in
            else new Thread(() -> {
                NetNode.stop();
                sleep(ctx);
            }).start();
        }
    };

    /**
     * Configured but never signed in: bring the node up once to get its sign-in link, and hand that to the
     * phone. Called while the phone is in reach (it just answered), so the owner can finish it there.
     */
    void signInIfNeeded() {
        if (!configured() || usable()) return;
        io.execute(() -> {
            try {
                up(0);
            } catch (IOException ignored) { // needs-login: the listener below does the rest
            }
        });
    }

    // ---- the node ----

    private void onStatus(JSONObject st) {
        status = st;
        String state = st.optString("state"), url = st.optString("authUrl");
        if ("running".equals(state) && !prefs.getBoolean(K_SIGNED, false)) prefs.edit().putBoolean(K_SIGNED, true).apply();
        if ("needs-login".equals(state)) {
            if (prefs.getBoolean(K_SIGNED, false)) prefs.edit().putBoolean(K_SIGNED, false).apply(); // key expired or removed
            if (!url.isEmpty() && !url.equals(sentLogin)) {
                sentLogin = url;
                if (logLoginUrl) Log.i(TAG, "direct: sign-in link " + url);
                report("needs-login", url, null);
            }
        } else if (System.currentTimeMillis() < reportUntil && !state.isEmpty() && !state.equals(reported)) {
            report(state, null, st.optString("error"));
        }
    }

    private void report(String state, String url, String error) {
        reported = state;
        final LoginSink s = loginSink;
        if (s == null) return;
        try {
            final JSONObject o = new JSONObject().put("state", state);
            if (url != null && !url.isEmpty()) o.put("url", url);
            if (error != null && !error.isEmpty()) o.put("error", error);
            o.put("version", BuildConfig.VERSION_NAME);
            main.post(() -> s.onState(o));
        } catch (Exception ignored) {
        }
    }

    /**
     * The owner pressed "Connect the watch" on the phone (or switched it off there): bring the node up now and tell
     * the phone every step, so a watch that cannot do it says why instead of staying silent.
     */
    void connectNow(boolean on) {
        if (!on) {
            reportUntil = 0;
            report("off", null, null);
            return;
        }
        reportUntil = System.currentTimeMillis() + 10 * 60_000L;
        sentLogin = "";
        reported = "";
        io.execute(() -> {
            if (!NetNode.available(ctx)) {
                report("error", null, "unavailable");
                return;
            }
            report("starting", null, null);
            try {
                up(90_000);
                if (!prefs.getBoolean(K_SIGNED, false)) prefs.edit().putBoolean(K_SIGNED, true).apply();
                report("running", null, null);
            } catch (IOException e) {
                String why = String.valueOf(e.getMessage());
                if ("needs-login".equals(why)) {          // the link usually came through the listener already
                    String url = status.optString("authUrl");
                    if (!url.isEmpty() && !url.equals(sentLogin)) {
                        sentLogin = url;
                        report("needs-login", url, null);
                    } else if (url.isEmpty()) report("needs-login", null, null);
                } else {
                    String detail = status.optString("error");
                    report("error", null, detail.isEmpty() ? why : why + ": " + detail);
                }
            }
        });
    }

    private boolean ready() {
        return "running".equals(status.optString("state")) && status.optBoolean("reachable");
    }

    private static String nodeName() {
        String model = (Build.MODEL == null ? "watch" : Build.MODEL).toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]+", "-").replaceAll("^-+|-+$", "");
        String name = "witbox-watch" + (model.isEmpty() ? "" : "-" + model);
        return name.length() > 63 ? name.substring(0, 63) : name;
    }

    /** Starts the node when it is not up. True when this call started it. */
    private static boolean startNode(Context c, SharedPreferences p) throws IOException {
        synchronized (DirectTransport.class) {
            if (NetNode.started()) return false;
            String err = NetNode.start(c, new File(c.getNoBackupFilesDir(), "net"), nodeName(), p.getString(K_CONTROL, ""), p.getString(K_SERVER, ""));
            if (err != null) throw new IOException(err);
            Log.i(TAG, "direct: node started");
            return true;
        }
    }

    /** Worker thread. Starts the node when needed and waits for it to reach the server; returns the proxy's base URL. */
    private String up(long waitMs) throws IOException {
        if (!configured()) throw new IOException("not configured");
        NetNode.setListener(this::onStatus);
        acquire();
        startNode(ctx, prefs);
        if (!ready()) status = NetNode.status();   // also a node that an update started (Fetch): its news never came here
        long end = System.currentTimeMillis() + waitMs;
        while (!ready()) {
            String st = status.optString("state");
            if ("needs-login".equals(st)) throw new IOException("needs-login");
            if ("error".equals(st) || "stopped".equals(st) || System.currentTimeMillis() >= end) throw new IOException("unreachable");
            try {
                Thread.sleep(200);
            } catch (InterruptedException e) {
                throw new IOException("interrupted");
            }
        }
        return "http://" + status.optString("addr");
    }

    // ---- without an instance or a listener: for the app's own update (Fetch) and for the tiles' data (WatchData),
    //      which also run while the app is closed ----

    /** Worker thread. One GET from the server over the watch's own connection (the default network), as JSON. */
    static JSONObject fetchJson(Context c, String path) throws Exception {
        return fetchJson(c, path, null);
    }

    /** The same with a JSON body: a POST. */
    static JSONObject fetchJson(Context c, String path, JSONObject body) throws Exception {
        String[] node = open(c, null, 40_000);
        try {
            HttpURLConnection h = (HttpURLConnection) new URL(node[0] + path).openConnection();
            try {
                h.setConnectTimeout(10_000);
                h.setReadTimeout(20_000);
                h.setRequestProperty(NetNode.TOKEN_HEADER, NetNode.token());
                h.setRequestProperty("X-CB", "1");
                h.setRequestProperty("User-Agent", "WitBoxWear/" + BuildConfig.VERSION_NAME + " (android)");
                if (body != null) {
                    byte[] b = body.toString().getBytes(StandardCharsets.UTF_8);
                    h.setRequestMethod("POST");
                    h.setDoOutput(true);
                    h.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                    h.setFixedLengthStreamingMode(b.length);
                    try (OutputStream o = h.getOutputStream()) {
                        o.write(b);
                    }
                }
                int code = h.getResponseCode();
                if (code < 200 || code >= 300) throw new IOException("HTTP " + code);
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                try (InputStream in = h.getInputStream()) {
                    byte[] buf = new byte[16384];
                    for (int n; (n = in.read(buf)) > 0; ) {
                        out.write(buf, 0, n);
                        if (out.size() > 2 * 1024 * 1024) throw new IOException("too large");
                    }
                }
                return new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
            } finally {
                h.disconnect();
            }
        } finally {
            release(c, "1".equals(node[1]));
        }
    }


    /** The watch has its own connection to the server, signed in. */
    static boolean ready(Context c) {
        SharedPreferences p = c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        return NetNode.available(c) && !p.getString(K_SERVER, "").isEmpty() && p.getBoolean(K_SIGNED, false);
    }

    /**
     * Worker thread. The node, going out on {@code net} (Wi-Fi or mobile data, instead of the Bluetooth a watch
     * next to its phone has by default), up and reaching the server. Returns {base URL of the proxy, "1" when this
     * call started the node}; the caller ends with {@link #release}.
     */
    static String[] open(Context c, android.net.Network net, long waitMs) throws IOException {
        Context app = c.getApplicationContext();
        if (!ready(app)) throw new IOException("not configured");
        NetNode.bind(app, net);
        boolean mine = startNode(app, app.getSharedPreferences(PREFS, Context.MODE_PRIVATE));
        long end = System.currentTimeMillis() + waitMs;
        while (true) {
            JSONObject st = NetNode.status();
            String state = st.optString("state");
            if ("running".equals(state) && st.optBoolean("reachable")) return new String[]{"http://" + st.optString("addr"), mine ? "1" : ""};
            if ("needs-login".equals(state) || "error".equals(state) || "stopped".equals(state) || System.currentTimeMillis() >= end) {
                release(app, mine);
                throw new IOException("needs-login".equals(state) ? "needs-login" : "unreachable");
            }
            try {
                Thread.sleep(250);
            } catch (InterruptedException e) {
                release(app, mine);
                throw new IOException("interrupted");
            }
        }
    }

    /** The node goes back to the default network; one that open() started, with no app on screen to use it, is stopped. */
    static void release(Context c, boolean mine) {
        NetNode.bind(c.getApplicationContext(), held);   // back to the default network, or to the one the app itself asked for
        if (mine && Update.ui == null) NetNode.stop();
    }

    private byte[] call(String method, String path, JSONObject body, int readMs) throws IOException {
        return call(method, path, body == null ? null : body.toString().getBytes(StandardCharsets.UTF_8), "application/json; charset=utf-8", readMs);
    }

    private byte[] call(String method, String path, byte[] body, String type, int readMs) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(up(START_WAIT_MS) + path).openConnection();
        try {
            c.setConnectTimeout(10_000);
            c.setReadTimeout(readMs);
            c.setRequestMethod(method);
            c.setRequestProperty(NetNode.TOKEN_HEADER, NetNode.token());
            c.setRequestProperty("X-CB", "1");
            c.setRequestProperty("User-Agent", "WitBoxWear/" + BuildConfig.VERSION_NAME + " (android)");
            if (body != null) {
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", type);
                c.setFixedLengthStreamingMode(body.length);
                try (OutputStream o = c.getOutputStream()) {
                    o.write(body);
                }
            }
            int code = c.getResponseCode();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream()) {
                byte[] buf = new byte[16384];
                for (int n; in != null && (n = in.read(buf)) > 0; ) {
                    out.write(buf, 0, n);
                    if (out.size() > 8 * 1024 * 1024) throw new IOException("too large");
                }
            }
            if (code < 200 || code >= 300) throw new IOException("HTTP " + code);
            return out.toByteArray();
        } finally {
            c.disconnect();
        }
    }

    private JSONObject json(String method, String path, JSONObject body, int readMs) throws Exception {
        return new JSONObject(new String(call(method, path, body, readMs), StandardCharsets.UTF_8));
    }

    private void run(Runnable r) {
        busy++;
        io.execute(() -> {
            try {
                r.run();
            } finally {
                busy--;
            }
        });
    }

    private void post(Runnable r) {
        main.post(() -> {
            if (listener != null) r.run();
        });
    }

    private boolean he() {
        return "he".equals(ctx.getSharedPreferences("wear", Context.MODE_PRIVATE).getString("lang", "he"));
    }

    // ---- what the phone's WearBridge does for the watch, done here (same frames to the UI) ----

    void requestSummary() {
        run(() -> {
            JSONObject out = new JSONObject();
            try {
                JSONObject s = json("GET", "/api/mobile/summary", null, 20_000);
                JSONArray bots = new JSONArray(), a = s.optJSONArray("bots");
                for (int i = 0; a != null && i < a.length(); i++) {
                    JSONObject b = a.getJSONObject(i);
                    bots.put(new JSONObject().put("id", b.optString("id")).put("name", b.optString("name")).put("main", b.optBoolean("main"))
                            .put("status", b.optString("status")).put("color", b.optString("color")).put("path", b.optString("path"))
                            .put("eye", b.optString("eye")).put("gaze", b.optJSONArray("gaze")));
                }
                out.put("lang", s.optString("lang", "he")).put("bots", bots).put("hear", true);
                try {   // the newest watch app the server has: without the phone the watch can still bring it itself
                    JSONObject u = json("GET", "/api/update", null, 15_000), apps = u.optJSONObject("apps");
                    if (apps != null && apps.has("WitBox-wear.apk")) out.put("watchLatest", u.optString("current"));
                } catch (Throwable ignored) {
                }
                Log.i(TAG, "direct: summary, " + bots.length() + " bots");
                connected();
            } catch (Throwable t) {
                Log.w(TAG, "direct summary: " + t);
                try {
                    out.put("bots", new JSONArray()).put("error", "direct");
                } catch (Exception ignored) {
                }
            }
            post(() -> listener.onSummary(out));
        });
    }

    /** The conversation with a bot, a page of it (the server's /api/mobile/history); nothing of it is kept on the watch. */
    void history(final String botId, final long before) {
        run(() -> {
            JSONObject page;
            try {
                page = json("GET", "/api/mobile/history?limit=30&botId=" + java.net.URLEncoder.encode(botId, "UTF-8") + (before > 0 ? "&before=" + before : ""), null, 20_000);
            } catch (Throwable t) {
                Log.w(TAG, "direct history: " + t);
                page = Update.obj("error", "unreachable");
            }
            final JSONObject out = page;
            post(() -> listener.onHistory(botId, out));
        });
    }

    void ask(final String req, final String botId, final String text) {
        run(() -> {
            JSONObject last;
            try {
                String id = json("POST", "/api/mobile/ask", new JSONObject().put("botId", botId).put("text", text).put("voice", true).put("from", "watch"), 30_000).getString("id");
                long end = System.currentTimeMillis() + 15 * 60_000L;
                int errors = 0;
                last = new JSONObject().put("error", "timeout");
                while (System.currentTimeMillis() < end && listener != null) {
                    JSONObject r;
                    try {
                        r = json("GET", "/api/mobile/reply?wait=25000&id=" + id, null, 70_000);
                        errors = 0;
                    } catch (IOException e) {
                        if (++errors > 5) throw e; // a short drop must not lose the answer
                        Thread.sleep(2000);
                        continue;
                    }
                    if (r.optBoolean("done")) {
                        last = r;
                        break;
                    }
                    final JSONObject f = new JSONObject().put("req", req).put("done", false).put("text", r.optString("text"))
                            .put("status", r.optString("status")).put("approval", r.optBoolean("approval"));
                    post(() -> listener.onReply(f));
                }
            } catch (Throwable t) {
                Log.w(TAG, "direct ask: " + t);
                last = new JSONObject();
                try {
                    last.put("error", he() ? "השעון לא מצליח להגיע לשרת שלכם." : "The watch cannot reach your server.");
                } catch (Exception ignored) {
                }
            }
            try {
                final JSONObject out = new JSONObject().put("req", req).put("done", true).put("text", last.optString("text")).put("status", "");
                if (!last.optString("error").isEmpty()) out.put("error", last.optString("error"));
                JSONArray cards = last.optJSONArray("cards");
                if (cards != null && cards.length() > 0) out.put("cards", cards);
                post(() -> listener.onReply(out));
            } catch (Exception ignored) {
            }
        });
    }

    /** The Update chip with no phone in reach: the watch asks the server what there is and fetches it itself (Fetch). */
    void requestUpdate() {
        run(() -> {
            try {
                JSONObject u = json("GET", "/api/update", null, 20_000), f = u.getJSONObject("apps").getJSONObject("WitBox-wear.apk");
                String release = u.optString("release");
                JSONObject o = new JSONObject().put("version", u.optString("current")).put("sha256", f.getString("sha256")).put("size", f.optLong("size", 0))
                        .put("release", release.startsWith("https://github.com/") ? release + "WitBox-wear.apk" : "").put("cell", u.optString("watchCell", "ask")).put("alone", true);
                Fetch.start(ctx, "", o);
            } catch (Throwable t) {
                Log.w(TAG, "direct update: " + t);
                post(() -> listener.onUpdate(Update.obj("error", "unreachable")));
            }
        });
    }

    void stopBot(final String botId) {
        run(() -> {
            try {
                call("POST", "/api/mobile/stop", new JSONObject().put("botId", botId), 20_000);
            } catch (Throwable t) {
                Log.w(TAG, "direct stop: " + t);
            }
        });
    }

    void hear(final String req, final byte[] wav, final String lang) {
        run(() -> {
            try {
                JSONObject r = new JSONObject(new String(call("POST", "/api/stt?lang=" + ("en".equals(lang) ? "en" : "he"), wav, "audio/wav", 120_000), StandardCharsets.UTF_8));
                post(() -> listener.onHeard(req, r.optString("text"), r.optString("error")));
            } catch (Throwable t) {
                Log.w(TAG, "direct hear: " + t);
                post(() -> listener.onHeard(req, "", "unreachable"));
            }
        });
    }

    void say(final String req, final String text) {
        run(() -> {
            try {
                if (req == null || !req.matches("[A-Za-z0-9-]{1,64}")) throw new IllegalArgumentException("bad id");
                byte[] audio = call("POST", "/api/tts", new JSONObject().put("text", text.length() > 1100 ? text.substring(0, 1100) : text).put("compact", true), 60_000);
                if (audio.length < 100) throw new IllegalStateException("no audio");
                File dir = new File(ctx.getCacheDir(), "voice");
                dir.mkdirs();
                final File f = new File(dir, req);
                try (FileOutputStream o = new FileOutputStream(f)) {
                    o.write(audio);
                }
                post(() -> listener.onVoice(req, f));
            } catch (Throwable t) {
                Log.w(TAG, "direct say: " + t);
                post(() -> listener.onVoiceFailed(req));
            }
        });
    }
}
