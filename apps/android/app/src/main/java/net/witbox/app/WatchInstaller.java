package net.witbox.app;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import net.witbox.net.Adb;

import org.json.JSONObject;

import java.io.File;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Installs the WitBox watch app on the owner's Wear OS watch from this phone, without a computer: the watch's
 * Wireless debugging is switched on by the owner, this phone pairs with the six-digit code the watch shows (the
 * owner types it here) and installs the package the way {@code adb install} does (net/adbw, inside libwitboxnet.so).
 * Wear OS offers no other way to put an app that is not in the Play Store on a watch.
 *
 * The watch is found on the Wi-Fi network by the two services Wireless debugging announces (pairing while its
 * dialog is open, and the debugging port itself); an address typed by the owner replaces that when the network
 * does not pass such announcements on. Every step goes to the page as the event watchInstall {phase, pct?} or
 * {error}. The phone's key stays in app-private storage and is used for nothing else.
 */
final class WatchInstaller {
    private WatchInstaller() {}

    private static final String TAG = "CBWatchInstall", PAIRING = "_adb-tls-pairing._tcp", CONNECT = "_adb-tls-connect._tcp";
    private static final ExecutorService WORK = Executors.newSingleThreadExecutor();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final AtomicBoolean busy = new AtomicBoolean();

    private static NsdManager nsd;
    private static NsdManager.DiscoveryListener pairingScan, connectScan;
    private static WifiManager.MulticastLock lock;
    private static volatile String pairHost = "", connectHost = "";
    private static volatile int pairPort, connectPort;

    private static File keys(Context c) {
        return new File(c.getNoBackupFilesDir(), "adb");
    }

    private static void emit(String phase, int pct, String error) {
        try {
            JSONObject o = new JSONObject();
            if (phase != null) o.put("phase", phase);
            if (pct >= 0) o.put("pct", pct);
            if (error != null) o.put("error", error);
            if (!pairHost.isEmpty()) o.put("pairing", true);
            MainActivity.emitToPage("watchInstall", o);
        } catch (Exception ignored) {
        }
    }

    /** From the page: {step: "start" | "pair" | "install" | "stop", code?, addr?, url?, sha256?, size?}. */
    static String handle(Context c, JSONObject a) {
        final Context app = c.getApplicationContext();
        String step = a.optString("step");
        if ("start".equals(step)) {
            look(app);
            return null;
        }
        if ("stop".equals(step)) {
            stop();
            return null;
        }
        if (!"pair".equals(step) && !"install".equals(step)) return "unsupported";
        final String code = a.optString("code").replaceAll("\\D", ""), addr = a.optString("addr").trim();
        if ("pair".equals(step) && code.length() != 6) return "bad code";
        if (!addr.isEmpty() && !addr.matches("[0-9a-fA-F.:\\[\\]]{3,64}:\\d{2,5}")) return "bad address";
        if (!addr.isEmpty() && !localAddress(addr)) return "bad address";   // a watch is on this network, never out on the internet
        final String url = a.optString("url"), sha = a.optString("sha256");
        final long size = a.optLong("size", -1);
        if (url.isEmpty() || !sha.matches("[0-9a-fA-F]{64}")) return "bad request";
        if (!busy.compareAndSet(false, true)) return "busy";
        WORK.execute(() -> {
            try {
                run(app, "pair".equals(step) ? code : null, addr, url, sha, size);
            } catch (Throwable t) {
                Log.w(TAG, "install: " + t);
                emit(null, -1, t.getMessage() == null ? "failed" : t.getMessage());
            } finally {
                busy.set(false);
            }
        });
        return null;
    }

    /** host:port whose host is an address of a local network (private, link-local, the tailnet's range) — where a watch can be. */
    static boolean localAddress(String addr) {
        try {
            String host = addr.substring(0, addr.lastIndexOf(':')).replaceAll("^\\[|\\]$", "");
            // a literal address only (four decimal numbers, or IPv6 with its colons): a name ("bad.cafe" also fits the
            // pattern above) would be looked up, and could point anywhere by the time it is used
            if (!host.matches("\\d{1,3}(\\.\\d{1,3}){3}") && !host.matches("[0-9a-fA-F]{0,4}(:[0-9a-fA-F]{0,4}){2,7}(:\\d{1,3}(\\.\\d{1,3}){3})?")) return false;
            java.net.InetAddress a = java.net.InetAddress.getByName(host);   // a literal address: no lookup happens
            if (a.isSiteLocalAddress() || a.isLinkLocalAddress() || a.isLoopbackAddress()) return true;
            byte[] b = a.getAddress();
            if (b.length == 4) return (b[0] & 255) == 100 && (b[1] & 0xC0) == 64;   // 100.64.0.0/10
            return (b[0] & 0xFE) == 0xFC;                                            // fc00::/7
        } catch (Throwable t) {
            return false;
        }
    }

    private static void run(Context c, String code, String addr, String url, String sha, long size) throws Exception {
        String host;
        if (code != null) {                       // pair first: the address is the pairing dialog's
            String at = !addr.isEmpty() ? addr : pairHost.isEmpty() ? null : join(pairHost, pairPort);
            if (at == null) throw new java.io.IOException("no watch");
            emit("pairing", -1, null);
            JSONObject r = Adb.pair(keys(c), at, code, "WitBox@" + String.valueOf(Build.MODEL).replaceAll("[^A-Za-z0-9_-]+", "-"));
            if (!r.optBoolean("ok")) throw new java.io.IOException(r.optString("error", "pairing failed"));
            host = at.substring(0, at.lastIndexOf(':'));
            emit("paired", -1, null);
        } else {
            host = !addr.isEmpty() ? addr.substring(0, addr.lastIndexOf(':')) : !connectHost.isEmpty() ? connectHost : pairHost;
            if (host.isEmpty()) throw new java.io.IOException("no watch");
        }

        // the package: the same file, from the owner's server, that an update through the watch app would use
        File apk = new File(Updater.dir(c), "WitBox-wear.apk");
        final int[] last = {-1};
        emit("download", 0, null);
        Updater.fetch(c, url, sha.toLowerCase(java.util.Locale.ROOT), size, apk, pct -> {
            if (pct >= last[0] + 5 || (pct == 100 && last[0] != 100)) emit("download", last[0] = pct, null);
        });
        String why = Updater.checkApk(c, apk);   // the watch app is this app's twin: same package name, same key
        if (why != null) throw new java.io.IOException(why);

        // the debugging port: typed with the address (no code), announced on the network, or looked for
        emit("connect", -1, null);
        int port = code == null && !addr.isEmpty() ? Integer.parseInt(addr.substring(addr.lastIndexOf(':') + 1)) : 0;
        String bare = host.replace("[", "").replace("]", "");
        for (int i = 0; port == 0 && i < 12; i++) {          // the announcement may come a moment after pairing
            if (same(connectHost, bare)) port = connectPort;
            else Thread.sleep(500);
        }
        if (port == 0) {
            JSONObject f = Adb.findPort(keys(c), bare);
            if (!f.optBoolean("ok")) throw new java.io.IOException("unauthorized".equals(f.optString("error")) ? "unauthorized" : "no port");
            port = f.optInt("port");
        }
        final String at = join(bare, port);

        emit("send", 0, null);
        final AtomicBoolean going = new AtomicBoolean(true);
        Thread ticker = new Thread(() -> {
            int shown = -1;
            while (going.get()) {
                int p = Adb.progress();
                if (p != shown) emit(p >= 100 ? "installing" : "send", p >= 100 ? -1 : (shown = p), null);
                if (p >= 100) shown = 100;
                try {
                    Thread.sleep(700);
                } catch (InterruptedException e) {
                    return;
                }
            }
        });
        ticker.start();
        JSONObject r;
        try {
            r = Adb.install(keys(c), at, apk);
        } finally {
            going.set(false);
            ticker.interrupt();
        }
        if (!r.optBoolean("ok")) throw new java.io.IOException(r.optString("error", "install failed"));
        Adb.shell(keys(c), at, "am start -n net.witbox.app/net.witbox.wear.MainActivity"); // open it, so the phone finds it at once
        stop();
        emit("done", -1, null);
    }

    private static String join(String host, int port) {
        return (host.contains(":") && !host.startsWith("[") ? "[" + host + "]" : host) + ":" + port;
    }

    private static boolean same(String a, String b) {
        return !a.isEmpty() && a.replace("[", "").replace("]", "").equalsIgnoreCase(b);
    }

    // ---------------------------------------------------------------- finding the watch on the network

    private static Set<String> mine() {
        Set<String> s = new HashSet<>();
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                for (InetAddress a : Collections.list(n.getInetAddresses())) s.add(a.getHostAddress().replaceAll("%.*", ""));
            }
        } catch (Throwable ignored) {
        }
        return s;
    }

    private static synchronized void look(Context c) {
        stop();
        pairHost = "";
        connectHost = "";
        pairPort = connectPort = 0;
        try {
            WifiManager wm = (WifiManager) c.getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                lock = wm.createMulticastLock("witbox-watch-install");
                lock.setReferenceCounted(false);
                lock.acquire();
            }
            nsd = (NsdManager) c.getSystemService(Context.NSD_SERVICE);
            pairingScan = scan(PAIRING, true);
            connectScan = scan(CONNECT, false);
            emit("looking", -1, null);
        } catch (Throwable t) {
            Log.w(TAG, "discovery: " + t);
            emit("looking", -1, null);    // the owner can still type the address
        }
        MAIN.postDelayed(WatchInstaller::stop, 15 * 60_000L);
    }

    private static NsdManager.DiscoveryListener scan(final String type, final boolean pairing) {
        NsdManager.DiscoveryListener l = new NsdManager.DiscoveryListener() {
            @Override
            public void onServiceFound(NsdServiceInfo info) {
                resolve(info, pairing, 0);
            }

            @Override
            public void onServiceLost(NsdServiceInfo info) {
            }

            @Override
            public void onDiscoveryStarted(String t) {
            }

            @Override
            public void onDiscoveryStopped(String t) {
            }

            @Override
            public void onStartDiscoveryFailed(String t, int code) {
                Log.w(TAG, "discovery of " + t + " failed: " + code);
            }

            @Override
            public void onStopDiscoveryFailed(String t, int code) {
            }
        };
        nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, l);
        return l;
    }

    @SuppressWarnings("deprecation")
    private static void resolve(final NsdServiceInfo info, final boolean pairing, final int tries) {
        final NsdManager n = nsd;
        if (n == null) return;
        try {
            n.resolveService(info, new NsdManager.ResolveListener() {
                @Override
                public void onResolveFailed(NsdServiceInfo i, int code) {    // one at a time on older Android: try again
                    if (tries < 6) MAIN.postDelayed(() -> resolve(info, pairing, tries + 1), 400);
                }

                @Override
                public void onServiceResolved(NsdServiceInfo i) {
                    InetAddress a = i.getHost();
                    if (a == null || i.getPort() <= 0) return;
                    String host = a.getHostAddress().replaceAll("%.*", "");
                    if (mine().contains(host)) return;               // this phone's own Wireless debugging
                    if (pairing) {
                        pairHost = host;
                        pairPort = i.getPort();
                        emit("found", -1, null);
                    } else if (pairHost.isEmpty() || same(pairHost, host) || connectHost.isEmpty()) {
                        connectHost = host;
                        connectPort = i.getPort();
                    }
                }
            });
        } catch (Throwable t) {
            Log.w(TAG, "resolve: " + t);
        }
    }

    static synchronized void stop() {
        MAIN.removeCallbacksAndMessages(null);
        NsdManager n = nsd;
        for (NsdManager.DiscoveryListener l : new NsdManager.DiscoveryListener[]{pairingScan, connectScan}) {
            try {
                if (n != null && l != null) n.stopServiceDiscovery(l);
            } catch (Throwable ignored) {
            }
        }
        pairingScan = connectScan = null;
        nsd = null;
        try {
            if (lock != null) lock.release();
        } catch (Throwable ignored) {
        }
        lock = null;
    }
}
