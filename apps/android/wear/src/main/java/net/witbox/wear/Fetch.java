package net.witbox.wear;

import android.content.Context;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.PowerManager;
import android.telephony.TelephonyManager;
import android.util.Log;

import net.witbox.net.NetNode;

import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The watch fetching its own update, so that only the instructions travel over Bluetooth and the package (tens of
 * megabytes) comes over a fast network:
 *   phone -> /witbox/fetch {version, sha256, size, release, cell}     "there is a new version; get it yourself"
 *            release: the package's address in the public release ("" = none); cell: ask | always | never
 *   watch -> /witbox/update/state {phase:"net"}                       looking for a fast network
 *                                 {phase:"ask", size}                 no Wi-Fi: mobile data, or Bluetooth?
 *   phone -> /witbox/fetch/answer {use:"cell"|"bt"}                   (or the buttons on the watch's own screen)
 *   watch -> /witbox/update/state {phase:"fetch", pct, via:"wifi"|"cell", from:"server"|"release"}
 *                                 {phase:"bluetooth"}                 "send it over Bluetooth after all" (Update.Link)
 * then the steps of Update (install, confirm, done).
 *
 * Networks, in this order: Wi-Fi; mobile data, only when the owner allows it (the setting, or the question, which
 * goes unanswered for forty seconds = no); Bluetooth last. Next to its phone a watch keeps Wi-Fi and mobile data
 * off and sends everything through the phone, so each is asked of the system for the length of the download.
 * Sources: the owner's server through the watch's own Tailscale connection, when it has one; else, or when that is
 * slow or fails, the public release. Either way the package is installed only with the SHA-256 the phone announced
 * (it has it from the server) and this app's own signing key (Update.received).
 */
final class Fetch {
    static final String PATH = "/witbox/fetch", PATH_ANSWER = "/witbox/fetch/answer";
    private static final String TAG = "WitBoxWear";
    private static final long MAX_SIZE = 200L * 1024 * 1024, ASK_MS = 40_000;
    private static final AtomicBoolean running = new AtomicBoolean();
    private static volatile CompletableFuture<String> answer;
    static String pretend;   // debug builds only (Env): "nowifi" = this watch has no Wi-Fi and has mobile data; "none" = no fast network at all

    private Fetch() {}

    /** The address of this app's package in a public GitHub release, and nothing else. */
    static boolean releaseUrl(String u) {
        return u != null && u.matches("https://github\\.com/[A-Za-z0-9_.-]{1,60}/[A-Za-z0-9_.-]{1,100}/releases/download/v[0-9A-Za-z.-]{1,32}/WitBox-wear\\.apk");
    }

    /** The owner's choice, from the phone's screen or from the watch's. */
    static void answer(String use) {
        CompletableFuture<String> a = answer;
        if (a != null) a.complete("cell".equals(use) ? "cell" : "bt");
    }

    static boolean asking() {
        CompletableFuture<String> a = answer;
        return a != null && !a.isDone();
    }

    /** The phone's instruction. Returns at once; the work is on its own thread. */
    static void start(final Context ctx, final String node, final JSONObject o) {
        final Context c = ctx.getApplicationContext();
        final String sha = o.optString("sha256").toLowerCase(java.util.Locale.ROOT), version = o.optString("version"), cell = o.optString("cell", "ask");
        final String release = releaseUrl(o.optString("release")) ? o.optString("release") : "";
        final long size = o.optLong("size", 0);
        if (!sha.matches("[0-9a-f]{64}") || size <= 0 || size > MAX_SIZE || !version.matches("[0-9A-Za-z.-]{1,32}")) return;
        if (!running.compareAndSet(false, true)) return;
        alone = o.optBoolean("alone");
        android.content.SharedPreferences.Editor ed = c.getSharedPreferences("update", Context.MODE_PRIVATE).edit().remove("pending").remove("sha");
        if (node != null && !node.isEmpty()) ed.putString("node", node);      // who to report to; an order the watch took by itself keeps the phone it knows
        ed.apply();
        new Thread(() -> {
            PowerManager.WakeLock wl = null;
            try {
                PowerManager pm = c.getSystemService(PowerManager.class);
                if (pm != null) {
                    wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "witbox:update");
                    wl.acquire(20 * 60_000L);
                }
            } catch (Throwable ignored) {
            }
            try {
                if (run(c, sha, size, release, cell)) Update.received(c, Update.file(c), sha);
                else bluetooth(c);
            } catch (Throwable t) {
                Log.w(TAG, "fetch: " + t);
                bluetooth(c);
            } finally {
                running.set(false);
                try {
                    if (wl != null && wl.isHeld()) wl.release();
                } catch (Throwable ignored) {
                }
            }
        }, "update-fetch").start();
    }

    /** The watch is downloading the package itself right now: a copy that starts to arrive over Bluetooth meanwhile is not taken (Update.Link). */
    static volatile boolean downloading;
    private static volatile boolean alone;   // the phone is out of reach (the watch asked the server itself): there is no Bluetooth to fall back on

    private static void bluetooth(Context c) {
        Update.state(c, alone ? Update.obj("error", "no network") : Update.obj("phase", "bluetooth"));
    }

    private static JSONObject step(String phase, int pct, String via, String from) {
        try {
            JSONObject o = new JSONObject().put("phase", phase);
            if (pct >= 0) o.put("pct", pct);
            if (via != null) o.put("via", via);
            if (from != null) o.put("from", from);
            return o;
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    // ---------------------------------------------------------------- the network

    /** A network the system holds for this app until close(). */
    private static final class Held {
        final ConnectivityManager cm;
        final Network net;
        final ConnectivityManager.NetworkCallback cb;   // null: the default network, nothing to give back
        volatile boolean lost;

        Held(ConnectivityManager cm, Network net, ConnectivityManager.NetworkCallback cb) {
            this.cm = cm;
            this.net = net;
            this.cb = cb;
        }

        void close() {
            try {
                if (cb != null) cm.unregisterNetworkCallback(cb);
            } catch (Throwable ignored) {
            }
        }
    }

    /** Asks the system to bring up a network of this kind (it is off while the phone is near). Null when there is none. */
    private static Held request(final ConnectivityManager cm, int transport, int timeoutMs) {
        final CompletableFuture<Network> f = new CompletableFuture<>();
        final Held[] held = new Held[1];
        ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network n) {
                f.complete(n);
            }

            @Override
            public void onUnavailable() {
                f.complete(null);
            }

            @Override
            public void onLost(Network n) {
                Held h = held[0];
                if (h != null) h.lost = true;
            }
        };
        try {
            cm.requestNetwork(new NetworkRequest.Builder().addTransportType(transport).addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build(), cb, timeoutMs);
            Network n = f.get(timeoutMs + 3000L, TimeUnit.MILLISECONDS);
            if (n != null) return held[0] = new Held(cm, n, cb);
        } catch (Throwable t) {
            Log.w(TAG, "fetch: network " + transport + ": " + t);
        }
        try {
            cm.unregisterNetworkCallback(cb);
        } catch (Throwable ignored) {
        }
        return null;
    }

    /** The network the watch is on already, when it is a fast one that costs nothing (a watch away from its phone, on Wi-Fi). */
    private static Held current(ConnectivityManager cm) {
        try {
            Network n = cm.getActiveNetwork();
            NetworkCapabilities caps = n == null ? null : cm.getNetworkCapabilities(n);
            if (caps == null || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) || caps.hasTransport(NetworkCapabilities.TRANSPORT_BLUETOOTH)) return null;
            boolean fast = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET);
            return fast && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) ? new Held(cm, n, null) : null;
        } catch (Throwable t) {
            return null;
        }
    }

    /** The watch has mobile data of its own (a SIM or an eSIM that is ready). */
    private static boolean hasCell(Context c) {
        try {
            if (!c.getPackageManager().hasSystemFeature(PackageManager.FEATURE_TELEPHONY)) return false;
            TelephonyManager tm = c.getSystemService(TelephonyManager.class);
            return tm != null && tm.getSimState() == TelephonyManager.SIM_STATE_READY;
        } catch (Throwable t) {
            return false;
        }
    }

    /** Worker thread. True when the whole package is in Update.file(c); false = it has to come over Bluetooth. */
    private static boolean run(Context c, String sha, long size, String release, String cell) {
        ConnectivityManager cm = c.getSystemService(ConnectivityManager.class);
        if (cm == null) return false;
        if (release.isEmpty() && !DirectTransport.ready(c)) return false;   // nowhere to fetch from
        try {   // the package is kept once while it is checked and once more by the installer: without room for both, not started
            if (c.getCacheDir().getUsableSpace() < size * 2 + 16L * 1024 * 1024) {
                Log.w(TAG, "fetch: not enough free space for " + size + " bytes");
                return false;
            }
        } catch (Throwable ignored) {
        }
        Log.i(TAG, "fetch: looking for a network (mobile data: " + cell + ")");
        Update.state(c, step("net", -1, null, null));
        String via = "wifi";
        Held held = pretend != null ? null : current(cm);
        if (held == null && pretend == null) held = request(cm, NetworkCapabilities.TRANSPORT_WIFI, 15_000);
        if (held == null && !"none".equals(pretend) && (pretend != null || hasCell(c)) && !"never".equals(cell)) {
            boolean yes = "always".equals(cell);
            if (!yes) {
                CompletableFuture<String> a = answer = new CompletableFuture<>();
                try {
                    Update.state(c, new JSONObject().put("phase", "ask").put("size", size));
                    yes = "cell".equals(a.get(ASK_MS, TimeUnit.MILLISECONDS));
                } catch (Throwable t) {   // nobody answered: mobile data is never used without a yes
                    yes = false;
                } finally {
                    answer = null;
                }
            }
            if (yes) {
                Update.state(c, step("net", -1, null, null));
                held = request(cm, NetworkCapabilities.TRANSPORT_CELLULAR, 20_000);
                via = "cell";
            }
        }
        Log.i(TAG, "fetch: " + (held == null ? "no fast network, Bluetooth" : "over " + via));
        if (held == null) return false;
        downloading = true;
        try {
            return download(c, held, via, sha, size, release);
        } finally {
            downloading = false;
            held.close();
        }
    }

    // ---------------------------------------------------------------- the download

    private static final class Slow extends IOException {
        Slow() {
            super("slow");
        }
    }

    private static boolean download(Context c, Held held, String via, String sha, long size, String release) {
        File f = Update.file(c);
        f.delete();
        List<String> sources = new ArrayList<>();
        if (DirectTransport.ready(c)) sources.add("server");
        if (!release.isEmpty()) sources.add("release");
        for (int i = 0; i < sources.size(); i++) {
            String from = sources.get(i);
            boolean last = i == sources.size() - 1;
            // Twice at most from one source: a file begun from another source and finished here is one file only when
            // both served the same bytes; when the checksum says otherwise it is fetched again, whole, from this one.
            for (int attempt = 0; attempt < 2; attempt++) {
                long before = f.length();
                try {
                    if ("server".equals(from)) fromServer(c, held, via, f, size, !last);
                    else stream(c, (HttpURLConnection) held.net.openConnection(new URL(release)), null, via, from, f, size, false);
                    if (f.length() == size && sha.equalsIgnoreCase(Update.sha256(f))) {
                        Log.i(TAG, "fetch: the package arrived from " + from);
                        return true;
                    }
                    Log.w(TAG, "fetch: " + from + ": the file is not the announced one");
                    boolean mixed = attempt == 0 && i > 0;
                    f.delete();
                    if (!mixed) break;
                } catch (Throwable t) {
                    Log.w(TAG, "fetch: " + from + ": " + t);
                    if (held.lost) return false;
                    // a connection that dropped after it brought something is taken up once more where it stopped;
                    // otherwise what arrived so far stays, and the next source carries on from there
                    if (t instanceof Slow || attempt > 0 || f.length() <= before) break;
                }
            }
        }
        f.delete();
        return false;
    }

    private static void fromServer(Context c, Held held, String via, File f, long size, boolean giveUpWhenSlow) throws Exception {
        String[] node = DirectTransport.open(c, held.net, 45_000);
        try {
            HttpURLConnection h = (HttpURLConnection) new URL(node[0] + "/downloads/WitBox-wear.apk").openConnection();
            stream(c, h, NetNode.token(), via, "server", f, size, giveUpWhenSlow);
        } finally {
            DirectTransport.release(c, "1".equals(node[1]));
        }
    }

    /** Appends to f from where it ends (Range), or starts it again when the source does not take up from there. */
    private static void stream(Context c, HttpURLConnection h, String token, String via, String from, File f, long size, boolean giveUpWhenSlow) throws Exception {
        long have = f.length() < size ? f.length() : 0;
        try {
            h.setConnectTimeout(15_000);
            h.setReadTimeout(30_000);
            h.setRequestProperty("User-Agent", "WitBoxWear/" + BuildConfig.VERSION_NAME + " (android)");
            if (token != null) h.setRequestProperty(NetNode.TOKEN_HEADER, token);
            if (have > 0) h.setRequestProperty("Range", "bytes=" + have + "-");
            int code = h.getResponseCode();
            if (code != 200 && code != 206) throw new IOException("HTTP " + code);
            if (code == 200) have = 0;
            long started = System.currentTimeMillis(), got = 0;
            int shown = -1;
            try (InputStream in = h.getInputStream(); RandomAccessFile out = new RandomAccessFile(f, "rw")) {
                out.setLength(have);
                out.seek(have);
                byte[] buf = new byte[65536];
                for (int n; (n = in.read(buf)) > 0; ) {
                    out.write(buf, 0, n);
                    got += n;
                    if (have + got > size) throw new IOException("too large");
                    int pct = (int) ((have + got) * 100 / size);
                    if (pct >= shown + 5 || (pct == 100 && shown != 100)) Update.state(c, step("fetch", shown = pct, via, from));
                    // The owner's server through a relay can be slower than the public release: after twelve seconds
                    // under 80 KB a second, and with more than a minute still to go at that pace, the release takes over.
                    long ms = System.currentTimeMillis() - started;
                    if (giveUpWhenSlow && ms > 12_000 && got * 1000 / ms < 80_000 && (size - have - got) > got * 60_000 / ms) throw new Slow();
                }
            }
        } finally {
            h.disconnect();
        }
    }
}
