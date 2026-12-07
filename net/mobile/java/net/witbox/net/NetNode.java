package net.witbox.net;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.RouteInfo;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

/**
 * The built-in connection: this app as its own node on the owner's Tailscale network (userspace, no VPN, nothing
 * is routed for other apps), with a reverse proxy to the WitBox server on 127.0.0.1 that only this app can use
 * (per-process token). One node per process; shared by the phone app and the watch app.
 *
 * Android does not let an app list network interfaces or watch them the way the Go code inside does (netlink is
 * closed since Android 11), so this class tells it: the interfaces, the default network's interface, gateway and
 * resolvers, once before the start and again whenever ConnectivityManager reports a change.
 */
public final class NetNode {
    private static final String TAG = "WitBoxNet";

    public interface Listener {
        /** A new status (the fields of net/README.md's client status file). Called on a background thread. */
        void onStatus(JSONObject status);
    }

    private static Boolean loaded;
    private static boolean started;
    private static int run;                 // bumped on every start/stop: an older watcher thread ends
    private static volatile Listener listener;
    private static ConnectivityManager.NetworkCallback callback;
    private static ConnectivityManager cm;
    private static volatile Network bound;  // the network the node goes out on instead of the default one (bind)

    private NetNode() {}

    /**
     * Sends the node out on this network instead of the default one; null goes back to the default. For a watch
     * next to its phone: its default network is Bluetooth, and a download wants the Wi-Fi or the mobile data the
     * app asked Android for. Takes effect for sockets opened from now on; a running node is told the network
     * changed, which makes it open its sockets again.
     */
    public static void bind(Context c, Network n) {
        if (!load()) return;
        bound = n;
        Native.bindNetwork(n == null ? 0 : n.getNetworkHandle());
        boolean up;
        synchronized (NetNode.class) {
            up = started;
        }
        if (up) pushNetwork(c.getApplicationContext());
    }

    /**
     * Whether this build carries the library for this device's CPU (the app works without it, less one mode).
     * Only looks for the file: the library itself (a Go runtime) is loaded when the node is first started, so an
     * app that reaches its server directly never pays for it.
     */
    public static boolean available(Context c) {
        try {
            return loaded != null ? loaded : new File(c.getApplicationInfo().nativeLibraryDir, "libwitboxnet.so").exists();
        } catch (Throwable t) {
            return false;
        }
    }

    /** Loads the library for a caller that is not the node (Adb). */
    static boolean ensureLoaded() {
        return load();
    }

    private static synchronized boolean load() {
        if (loaded == null) {
            try {
                System.loadLibrary("witboxnet");
                loaded = true;
            } catch (Throwable t) {
                Log.w(TAG, "the built-in connection cannot be loaded: " + t.getMessage());
                loaded = false;
            }
        }
        return loaded;
    }

    public static void setListener(Listener l) {
        listener = l;
    }

    public static synchronized boolean started() {
        return started;
    }

    /**
     * Starts the node (keys in {@code dir}, which must be app-private and outside backups) and the proxy to
     * {@code target} (scheme://host[:port]). Returns null, or why it could not start. Does not block on the
     * network: progress arrives through the listener.
     */
    public static synchronized String start(Context c, File dir, String hostname, String controlUrl, String target) {
        if (!load()) return "not available";
        if (started) return null;
        final Context app = c.getApplicationContext();
        dir.mkdirs();
        pushNetwork(app);
        String err = str(Native.start(dir.getPath(), hostname, controlUrl == null ? "" : controlUrl, target));
        if (err != null) return err;
        started = true;
        final int mine = ++run;
        try {
            callback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network n) {
                    changed(app, mine);
                }

                @Override
                public void onLost(Network n) {
                    changed(app, mine);
                }

                @Override
                public void onLinkPropertiesChanged(Network n, LinkProperties lp) {
                    changed(app, mine);
                }
            };
            cm.registerDefaultNetworkCallback(callback);
        } catch (Throwable t) {
            Log.w(TAG, "network callback: " + t);
        }
        Thread w = new Thread(() -> {
            long seq = 0;
            while (true) {
                synchronized (NetNode.class) {
                    if (run != mine) return;
                }
                // sits in native code until something changes: no polling from Java
                JSONObject st = parse(Native.waitStatus(seq, 60_000));
                long now = st.optLong("seq");
                Listener l = listener;
                if (now != seq && l != null) {
                    try {
                        l.onStatus(st);
                    } catch (Throwable t) {
                        Log.w(TAG, "listener: " + t);
                    }
                }
                seq = now;
            }
        }, "witbox-net-status");
        w.setDaemon(true);
        w.start();
        return null;
    }

    /** Stops the node; the keys stay, so the next start needs no sign-in. */
    public static void stop() {
        synchronized (NetNode.class) {
            if (!started) return;
            started = false;
            run++;
            unregister();
        }
        Native.stop();
        Listener l = listener;
        if (l != null) l.onStatus(status());
    }

    /** Signs the node out of the tailnet and stops it. Returns null or the error (the node is stopped either way). */
    public static String logout() {
        synchronized (NetNode.class) {
            if (!started) return "not started";
            started = false;
            run++;
            unregister();
        }
        String err = str(Native.logout());
        Listener l = listener;
        if (l != null) l.onStatus(status());
        return err;
    }

    private static void unregister() {
        try {
            if (callback != null) cm.unregisterNetworkCallback(callback);
        } catch (Throwable ignored) {
        }
        callback = null;
    }

    public static JSONObject status() {
        return Boolean.TRUE.equals(loaded) ? parse(Native.status()) : new JSONObject();
    }

    /** What the web view loads first: stores the access token as a cookie and redirects to {@code next}. */
    public static String enterUrl(String next) {
        return Boolean.TRUE.equals(loaded) ? str(Native.enterUrl(next == null ? "" : next)) : null;
    }

    /** The access token for native requests (header X-WitBox-Net-Token). Never log it. */
    public static String token() {
        return Boolean.TRUE.equals(loaded) ? str(Native.token()) : null;
    }

    public static final String TOKEN_HEADER = "X-WitBox-Net-Token";
    public static final String TOKEN_COOKIE = "wb_net";

    // ---- what Android knows about the network, for the Go side ----

    private static void changed(final Context app, final int mine) {
        new Thread(() -> {
            synchronized (NetNode.class) {
                if (run != mine) return;
            }
            pushNetwork(app);
        }, "witbox-net-change").start();
    }

    private static void pushNetwork(Context app) {
        try {
            if (cm == null) cm = app.getSystemService(ConnectivityManager.class);
            String err = str(Native.setNetwork(network(cm).toString()));
            if (err != null) Log.w(TAG, "setNetwork: " + err);
        } catch (Throwable t) {
            Log.w(TAG, "setNetwork: " + t);
        }
    }

    /** {ifaces:[{name,index,mtu,up,broadcast,loopback,p2p,multicast,addrs:["ip/prefix"]}], default, gateway, dns:[]} */
    static JSONObject network(ConnectivityManager cm) throws Exception {
        JSONArray ifaces = new JSONArray();
        java.util.Enumeration<NetworkInterface> all = NetworkInterface.getNetworkInterfaces();
        for (NetworkInterface ni : all == null ? Collections.<NetworkInterface>emptyList() : Collections.list(all)) {
            try {
                JSONArray addrs = new JSONArray();
                boolean broadcast = false;
                for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
                    InetAddress a = ia.getAddress();
                    if (a == null) continue;
                    String host = a.getHostAddress();
                    int zone = host == null ? -1 : host.indexOf('%'); // fe80::1%wlan0
                    if (host == null) continue;
                    addrs.put((zone >= 0 ? host.substring(0, zone) : host) + "/" + ia.getNetworkPrefixLength());
                    if (ia.getBroadcast() != null) broadcast = true;
                }
                ifaces.put(new JSONObject().put("name", ni.getName()).put("index", ni.getIndex()).put("mtu", ni.getMTU())
                        .put("up", ni.isUp()).put("broadcast", broadcast).put("loopback", ni.isLoopback())
                        .put("p2p", ni.isPointToPoint()).put("multicast", ni.supportsMulticast()).put("addrs", addrs));
            } catch (Throwable ignored) { // an interface that went away while we were looking
            }
        }
        String def = "", gateway = "";
        JSONArray dns = new JSONArray();
        Network chosen = bound;
        Network active = cm == null ? null : chosen != null ? chosen : cm.getActiveNetwork();
        LinkProperties lp = active == null ? null : cm.getLinkProperties(active);
        NetworkCapabilities caps = active == null ? null : cm.getNetworkCapabilities(active);
        if (lp != null && caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
            if (lp.getInterfaceName() != null) def = lp.getInterfaceName();
            for (RouteInfo r : lp.getRoutes()) {
                if (r.isDefaultRoute() && r.getGateway() instanceof Inet4Address && !r.getGateway().isAnyLocalAddress()) {
                    gateway = r.getGateway().getHostAddress();
                    break;
                }
            }
            for (InetAddress d : lp.getDnsServers()) dns.put(d.getHostAddress());
        }
        return new JSONObject().put("ifaces", ifaces).put("default", def).put("gateway", gateway).put("dns", dns);
    }

    private static String str(byte[] b) {
        return b == null ? null : new String(b, StandardCharsets.UTF_8);
    }

    private static JSONObject parse(byte[] b) {
        try {
            return b == null ? new JSONObject() : new JSONObject(new String(b, StandardCharsets.UTF_8));
        } catch (Throwable t) {
            return new JSONObject();
        }
    }
}
