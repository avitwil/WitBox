package net.witbox.app;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.CookieManager;

import net.witbox.net.NetNode;

import org.json.JSONObject;

import java.io.File;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.Locale;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * How the app reaches the server right now (CLIENT_CONTRACT §1, same strategy as the desktop app):
 * the configured address directly when the phone's own Tailscale is connected, otherwise through the built-in
 * connection — this app as its own tailnet node (NetNode) with a proxy on 127.0.0.1 that wants a token.
 * Everything that talks to the server asks here for the base URL and the token: the web view, Api, the
 * sockets, the updater, the watch bridge and the widgets.
 *
 * The node costs battery (a userspace WireGuard node holds its own keep-alives), so it runs only while someone
 * needs it: the notification service, the visible activity, or a request in the last minute and a half.
 */
final class Net {
    private static final String TAG = "CBNet";
    static final String MODE_AUTO = "auto", MODE_SYSTEM = "system", MODE_BUILTIN = "builtin";
    private static final String KEY_MODE = "net_mode", KEY_CONTROL = "net_control_url", KEY_SIGNED_IN = "net_signed_in", KEY_WATCH = "net_watch_direct";
    private static final int PROBE_MS = 3000;
    private static final long LINGER_MS = 90_000;

    /** Where to send a request: base URL (no trailing slash) and, through the built-in connection, the token. */
    static final class Route {
        final String base, token;

        Route(String base, String token) {
            this.base = base;
            this.token = token;
        }
    }

    interface Listener {
        /** Main thread: the route or the state of the built-in connection changed. */
        void onNet();
    }

    private static final Object LOCK = new Object();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final CopyOnWriteArrayList<Listener> LISTENERS = new CopyOnWriteArrayList<>();
    private static final java.util.Set<String> HOLDERS = new java.util.HashSet<>();

    private static volatile boolean builtin;        // requests go through the node (it may still be signing in)
    private static volatile String loopback;        // http://127.0.0.1:<port>[/base path] once the node is up
    private static volatile JSONObject status = new JSONObject();
    private static volatile boolean decided, stale; // set from the main thread too: never under LOCK (a probe holds it for seconds)
    private static String nodeTarget;               // what the running node points at
    private static volatile long lastUse;
    private static boolean netCallback;

    private Net() {}

    // ---- settings ----

    static String mode(Context c) {
        String m = Prefs.sp(c).getString(KEY_MODE, MODE_AUTO);
        return MODE_SYSTEM.equals(m) || MODE_BUILTIN.equals(m) ? m : MODE_AUTO;
    }

    /** An own control server (Headscale) instead of Tailscale's; "" = Tailscale. */
    static String controlUrl(Context c) {
        return Prefs.sp(c).getString(KEY_CONTROL, "");
    }

    /** Main thread, from the server screen. */
    static void configure(Context c, String mode, String controlUrl) {
        boolean restart = !controlUrl.equals(controlUrl(c));
        Prefs.sp(c).edit().putString(KEY_MODE, mode).putString(KEY_CONTROL, controlUrl).apply();
        reset(restart);
    }

    /** The owner lets the watch connect to the server by itself when this phone is away (WearBridge tells it how). */
    static boolean watchDirect(Context c) {
        return Prefs.sp(c).getBoolean(KEY_WATCH, false);
    }

    static void setWatchDirect(Context c, boolean on) {
        Prefs.sp(c).edit().putBoolean(KEY_WATCH, on).apply();
    }

    static boolean available(Context c) {
        return NetNode.available(c);
    }

    /** The node's keys: app-private, and in the directory Android never backs up or transfers to a new phone. */
    static File dir(Context c) {
        return new File(c.getNoBackupFilesDir(), "net");
    }

    /** This phone's node has been signed in to the tailnet (and not signed out since). */
    static boolean signedIn(Context c) {
        return Prefs.sp(c).getBoolean(KEY_SIGNED_IN, false);
    }

    // ---- what the rest of the app asks ----

    static boolean builtin() {
        return builtin;
    }

    /** Status of the built-in connection: {state, authUrl, reachable, targetError, backendState, error, …}. */
    static JSONObject status() {
        return status;
    }

    static boolean ready() {
        return builtin && loopback != null && "running".equals(status.optString("state")) && status.optBoolean("reachable");
    }

    /**
     * The origin the app treats as "the server": pages there may use the bridge, the microphone and the
     * updater. Through the built-in connection that is the loopback proxy and nothing else.
     */
    static String origin(Context c) {
        if (!builtin) return Prefs.serverUrl(c);
        String l = loopback;
        return l == null ? "" : l;
    }

    /** Base URL for links the app builds itself right now (not blocking; see route for requests). */
    static String base(Context c) {
        String l = loopback;
        return builtin && l != null ? l : Prefs.serverUrl(c);
    }

    /** What the web view loads to open {@code path} ("/…") of the server. Only when ready(). */
    static String enterUrl(Context c, String path) {
        return NetNode.enterUrl(basePath(Prefs.serverUrl(c)) + path);
    }

    static void addListener(Listener l) {
        LISTENERS.addIfAbsent(l);
    }

    static void removeListener(Listener l) {
        LISTENERS.remove(l);
    }

    /** Keeps the node up (when it is the route) for as long as the holder lives. Any thread. */
    static void hold(Context c, String who) {
        synchronized (HOLDERS) {
            HOLDERS.add(who);
        }
        watchNetwork(c);
    }

    static void release(Context c, String who) {
        synchronized (HOLDERS) {
            HOLDERS.remove(who);
        }
        final Context app = c.getApplicationContext();
        MAIN.postDelayed(() -> idleCheck(app), LINGER_MS + 1000);
        // A sign-in screen the user walked away from (automatic mode, never signed in): do not leave the node
        // waiting for it in the background; the next look at the app starts it again.
        if ("ui".equals(who)) MAIN.postDelayed(() -> {
            synchronized (HOLDERS) {
                if (HOLDERS.contains("ui")) return;
            }
            if (builtin && MODE_AUTO.equals(mode(app)) && !signedIn(app)) reset(true);
        }, LINGER_MS);
    }

    /** A request failed or the network changed: look again at the next request which way works. */
    static void invalidate() {
        stale = true;
    }

    /** The settings changed (mode, server, control server, sign-out): forget the decision. */
    static void reset(boolean stopNode) {
        decided = false;
        if (stopNode) new Thread(() -> {
            boolean was;
            synchronized (LOCK) {
                was = builtin;
                builtin = false;
                loopback = null;
                nodeTarget = null;
                decided = false;
                NetNode.stop();
            }
            if (was) fire();
        }, "cb-net-stop").start();
    }

    /**
     * Worker thread. Decides the route (probing the direct address when the mode is automatic and the last
     * answer is in doubt), starts the built-in connection when it is the way, and waits up to waitMs for it to
     * reach the server. Null: no server, offline, or the built-in connection is not there yet (signing in).
     */
    static Route route(Context ctx, long waitMs) {
        return route(ctx, waitMs, false);
    }

    /**
     * @param ui the user is looking at the app. In automatic mode a node that was never signed in is started
     *           only then: a server that is merely down must not make the background service of someone who
     *           uses the phone's own Tailscale start asking for a sign-in.
     */
    static Route route(Context ctx, long waitMs, boolean ui) {
        final Context c = ctx.getApplicationContext();
        final String server = Prefs.serverUrl(c);
        if (server.isEmpty()) return null;
        final String mode = mode(c);
        boolean changed = false;
        synchronized (LOCK) {
            lastUse = System.currentTimeMillis();
            boolean direct;
            if (MODE_SYSTEM.equals(mode) || !NetNode.available(c)) direct = true;
            else if (MODE_BUILTIN.equals(mode)) direct = false;
            else if (decided && !stale) direct = !builtin;
            else if (!online(c)) return builtin && ready() ? new Route(loopback, NetNode.token()) : builtin ? null : new Route(server, null);
            else direct = probe(server) || !(ui || signedIn(c) || (builtin && NetNode.started()));
            decided = true;
            stale = false;
            if (direct) {
                if (builtin || NetNode.started()) {
                    builtin = false;
                    loopback = null;
                    nodeTarget = null;
                    NetNode.stop();
                    changed = true;
                    Log.i(TAG, "direct route (this phone's Tailscale)");
                }
            } else {
                String target = target(server);
                if (target == null) return null;
                if (NetNode.started() && !target.equals(nodeTarget)) NetNode.stop(); // the server address changed
                if (!builtin) changed = true;
                builtin = true;
                if (!NetNode.started()) {
                    NetNode.setListener(st -> onStatus(c, st));
                    String err = NetNode.start(c, dir(c), nodeName(Prefs.deviceName(c)), controlUrl(c), target);
                    if (err != null) {
                        Log.w(TAG, "the built-in connection did not start: " + err);
                        status = put(new JSONObject(), "state", "error", "error", err);
                        fire();
                        return null;
                    }
                    nodeTarget = target;
                    Log.i(TAG, "built-in connection started");
                    onStatus(c, NetNode.status());
                }
            }
        }
        if (changed) fire();
        if (!builtin) return new Route(server, null);
        long end = System.currentTimeMillis() + waitMs;
        while (!ready()) {
            String st = status.optString("state");
            // signing in takes a person; an error will not go away by waiting here
            if ("needs-login".equals(st) || "error".equals(st) || "stopped".equals(st) || System.currentTimeMillis() >= end) return null;
            try {
                Thread.sleep(150);
            } catch (InterruptedException e) {
                return null;
            }
        }
        String l = loopback;
        return l == null ? null : new Route(l, NetNode.token());
    }

    /** Signs the node out of the tailnet and deletes its keys. Worker thread. */
    static void signOut(Context c) {
        synchronized (LOCK) {
            if (NetNode.started()) {
                String err = NetNode.logout();
                if (err != null) Log.w(TAG, "logout: " + err);
            }
            builtin = false;
            loopback = null;
            nodeTarget = null;
            decided = false;
            Prefs.sp(c).edit().putBoolean(KEY_SIGNED_IN, false).apply();
            File[] files = dir(c).listFiles();
            if (files != null) for (File f : files) deleteAll(f);
        }
        fire();
    }

    private static void deleteAll(File f) {
        File[] in = f.listFiles();
        if (in != null) for (File x : in) deleteAll(x);
        f.delete();
    }

    // ---- inside ----

    private static void onStatus(Context c, JSONObject st) {
        boolean was = ready();
        String addr = st.optString("addr");
        status = st;
        if ("running".equals(st.optString("state")) && !signedIn(c)) Prefs.sp(c).edit().putBoolean(KEY_SIGNED_IN, true).apply();
        if (builtin && !addr.isEmpty()) loopback = "http://" + addr + basePath(Prefs.serverUrl(c));
        if (!was && ready()) {
            // The widget pictures are drawn by a web view of their own, which shares the cookie store: give it
            // the same HttpOnly cookie the bootstrap URL sets, so it needs no token in a URL.
            final String origin = "http://" + addr, token = NetNode.token();
            MAIN.post(() -> {
                try {
                    CookieManager.getInstance().setCookie(origin, NetNode.TOKEN_COOKIE + "=" + token + "; Path=/; HttpOnly; SameSite=Strict");
                } catch (Throwable t) {
                    Log.w(TAG, "cookie: " + t);
                }
            });
        }
        fire();
    }

    private static void fire() {
        MAIN.post(() -> {
            for (Listener l : LISTENERS) {
                try {
                    l.onNet();
                } catch (Throwable t) {
                    Log.w(TAG, "listener: " + t);
                }
            }
        });
    }

    /** Nobody needs the server any more (no service, no screen, no recent request): take the node down. */
    private static void idleCheck(Context c) {
        synchronized (HOLDERS) {
            if (!HOLDERS.isEmpty()) return;
        }
        long idle = System.currentTimeMillis() - lastUse;
        if (idle < LINGER_MS) {
            MAIN.postDelayed(() -> idleCheck(c), LINGER_MS - idle + 1000);
            return;
        }
        if (NetNode.started()) {
            Log.i(TAG, "idle: stopping the built-in connection");
            reset(true);
        }
    }

    /** On a change of the default network (Wi-Fi, mobile data, a VPN such as Tailscale going up or down). */
    private static void watchNetwork(Context c) {
        synchronized (LOCK) {
            if (netCallback) return;
            netCallback = true;
        }
        try {
            ConnectivityManager cm = c.getApplicationContext().getSystemService(ConnectivityManager.class);
            cm.registerDefaultNetworkCallback(new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(android.net.Network n) {
                    invalidate();
                }

                @Override
                public void onLost(android.net.Network n) {
                    invalidate();
                }
            });
        } catch (Throwable t) {
            Log.w(TAG, "network callback: " + t);
        }
    }

    private static boolean online(Context c) {
        try {
            ConnectivityManager cm = c.getSystemService(ConnectivityManager.class);
            return cm == null || cm.getActiveNetwork() != null;
        } catch (Throwable t) {
            return true;
        }
    }

    /** A TCP connection to the configured address within PROBE_MS, name lookup included. */
    private static boolean probe(String server) {
        final Uri u = Uri.parse(server);
        final String host = u.getHost();
        final int port = u.getPort() > 0 ? u.getPort() : "https".equalsIgnoreCase(u.getScheme()) ? 443 : 80;
        if (host == null) return false;
        final boolean[] ok = {false};
        Thread t = new Thread(() -> { // the lookup has no timeout of its own
            try {
                for (InetAddress a : InetAddress.getAllByName(host)) {
                    try (Socket s = new Socket()) {
                        s.connect(new InetSocketAddress(a, port), PROBE_MS);
                        ok[0] = true;
                        return;
                    } catch (Throwable ignored) {
                    }
                }
            } catch (Throwable ignored) {
            }
        }, "cb-probe");
        t.setDaemon(true);
        t.start();
        try {
            t.join(PROBE_MS + 300);
        } catch (InterruptedException ignored) {
        }
        return ok[0];
    }

    /** scheme://host[:port] of the configured server: what the node's proxy forwards to. */
    static String target(String server) {
        Uri u = Uri.parse(server);
        String scheme = u.getScheme(), host = u.getHost();
        if (scheme == null || host == null) return null;
        if (host.contains(":")) host = "[" + host + "]";
        return scheme.toLowerCase(Locale.ROOT) + "://" + host + (u.getPort() > 0 ? ":" + u.getPort() : "");
    }

    /** The path part of a server address such as https://host/witbox ("" for none). */
    static String basePath(String server) {
        String p = Uri.parse(server).getEncodedPath();
        if (p == null) return "";
        while (p.endsWith("/")) p = p.substring(0, p.length() - 1);
        return p;
    }

    /** The node's name on the tailnet: "witbox-app-<device>", a valid DNS label (as the desktop app does). */
    static String nodeName(String device) {
        StringBuilder sb = new StringBuilder("witbox-app-");
        for (char ch : device.toLowerCase(Locale.ROOT).toCharArray()) {
            boolean ok = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
            if (ok) sb.append(ch);
            else if (sb.charAt(sb.length() - 1) != '-') sb.append('-');
        }
        String s = sb.length() > 63 ? sb.substring(0, 63) : sb.toString();
        while (s.endsWith("-")) s = s.substring(0, s.length() - 1);
        return s;
    }

    private static JSONObject put(JSONObject o, String... kv) {
        try {
            for (int i = 0; i + 1 < kv.length; i += 2) o.put(kv[i], kv[i + 1]);
        } catch (Throwable ignored) {
        }
        return o;
    }
}
