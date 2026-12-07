package net.witbox.wear;

import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import com.google.android.gms.wearable.ChannelClient;
import com.google.android.gms.wearable.MessageEvent;
import com.google.android.gms.wearable.Wearable;
import com.google.android.gms.wearable.WearableListenerService;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Set;

/**
 * The watch app updating itself. Since 1.26.1 the watch fetches the package itself over Wi-Fi or mobile data (Fetch)
 * and only the instructions come over Bluetooth; when it cannot, and for a watch app older than that, the phone app
 * brings the package over the Data Layer:
 *   phone -> /witbox/version                         watch -> /witbox/version {version, code}
 *   watch -> /witbox/update                          "start an update" (the Update chip); the phone may also start one itself
 *   phone -> /witbox/update {phase, pct} | {error}   what the phone is doing meanwhile (download)
 *   phone -> channel /witbox/update/<version>/<sha256>/<size>   the package
 *   watch -> /witbox/update/state {phase:"send", pct} | {phase:"install"} | {phase:"confirm"} | {phase:"done", version} | {error}
 * The file is installed only when its SHA-256 is the announced one and it is this very app signed with this
 * very key. Errors: "checksum mismatch", "wrong package", "wrong signature", "cancelled", "unsupported" (this
 * watch does not let an app install a package), or the system's own message.
 */
final class Update {
    static final String PATH_VERSION = "/witbox/version", PATH_UPDATE = "/witbox/update", PATH_STATE = "/witbox/update/state";
    private static final String TAG = "WitBoxWear", ACTION_STATUS = "net.witbox.wear.UPDATE_STATUS";
    private static final Handler main = new Handler(Looper.getMainLooper());

    /** The activity while it is on screen: it shows the progress, and only it can open the system's confirmation. */
    static volatile MainActivity ui;
    private static volatile boolean receiving;
    private static volatile int asking = -1;    // the install whose confirmation was opened
    private static final Set<Integer> dropped = java.util.concurrent.ConcurrentHashMap.newKeySet(); // installs given up: their end is no news

    private Update() {}

    /** a newer than b ("1.13.1" vs "1.13.0"; anything after the numbers is ignored). */
    static boolean newer(String a, String b) {
        int[] x = nums(a), y = nums(b);
        if (x == null || y == null) return false;
        for (int i = 0; i < 3; i++) if (x[i] != y[i]) return x[i] > y[i];
        return false;
    }

    private static int[] nums(String v) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("^(\\d{1,5})\\.(\\d{1,5})(?:\\.(\\d{1,5}))?").matcher(v == null ? "" : v.trim());
        if (!m.find()) return null;
        return new int[]{Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)), m.group(3) == null ? 0 : Integer.parseInt(m.group(3))};
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("update", Context.MODE_PRIVATE);
    }

    static File file(Context c) {
        File d = new File(c.getCacheDir(), "update");
        d.mkdirs();
        return new File(d, "WitBox-wear.apk");
    }

    static JSONObject obj(String k, Object v) {
        try {
            return new JSONObject().put(k, v);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    /** Shows a step on the watch (when the app is open) and tells the phone, which shows it in the app there. */
    static void state(Context c, JSONObject o) {
        main.post(() -> {
            MainActivity a = ui;
            if (a != null) a.onUpdate(o);
        });
        String node = prefs(c).getString("node", null);
        if (node == null) return;
        try {
            Wearable.getMessageClient(c.getApplicationContext()).sendMessage(node, PATH_STATE, o.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Throwable t) {
            Log.w(TAG, "update state: " + t);
        }
    }

    private static void fail(Context c, String message) {
        Log.w(TAG, "update: " + message);
        prefs(c).edit().remove("pending").apply();
        file(c).delete();
        state(c, obj("error", message));
    }

    static String sha256(File f) throws Exception {
        try (InputStream in = new FileInputStream(f)) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[65536];
            for (int n; (n = in.read(buf)) > 0; ) md.update(buf, 0, n);
            StringBuilder sb = new StringBuilder();
            for (byte b : md.digest()) sb.append(String.format("%02x", b));
            return sb.toString();
        }
    }

    private static Set<String> signers(PackageInfo pi) {
        Set<String> out = new HashSet<>();
        Signature[] sigs = null;
        if (pi.signingInfo != null) {
            boolean many = pi.signingInfo.hasMultipleSigners();
            sigs = many ? pi.signingInfo.getApkContentsSigners() : pi.signingInfo.getSigningCertificateHistory();
            if (sigs != null && sigs.length > 1 && !many) sigs = new Signature[]{sigs[sigs.length - 1]}; // rotated key: the last is the current one
        }
        if (sigs == null) sigs = pi.signatures;
        if (sigs != null) for (Signature s : sigs) out.add(s.toCharsString());
        return out;
    }

    /** null when the file is this app (same package, same signing key). */
    @SuppressWarnings("deprecation")
    static String checkApk(Context c, File apk) {
        try {
            PackageManager pm = c.getPackageManager();
            int flag = PackageManager.GET_SIGNING_CERTIFICATES;
            PackageInfo theirs = pm.getPackageArchiveInfo(apk.getPath(), flag);
            if (theirs == null) return "not a package";
            if (!c.getPackageName().equals(theirs.packageName)) return "wrong package";
            if (theirs.getLongVersionCode() < BuildConfig.VERSION_CODE) return "older version";   // an update never goes back
            Set<String> a = signers(theirs);
            if (a.isEmpty()) {
                PackageInfo t2 = pm.getPackageArchiveInfo(apk.getPath(), flag = PackageManager.GET_SIGNATURES);
                if (t2 != null) a = signers(t2);
            }
            if (a.isEmpty() || !a.equals(signers(pm.getPackageInfo(c.getPackageName(), flag)))) return "wrong signature";
            return null;
        } catch (Throwable t) {
            return "cannot read package";
        }
    }

    /** Worker thread: the whole package is here. Checks it and hands it to the system. */
    static void received(Context c, File apk, String sha) {
        try {
            if (sha == null || !sha.equalsIgnoreCase(sha256(apk))) {
                fail(c, "checksum mismatch");
                return;
            }
            String why = checkApk(c, apk);
            if (why != null) {
                fail(c, why);
                return;
            }
            prefs(c).edit().putString("sha", sha.toLowerCase()).apply();
            state(c, obj("phase", "install"));
            install(c, apk);
        } catch (Throwable t) {
            fail(c, t.getMessage() == null ? "failed" : t.getMessage());
        }
    }

    private static void install(Context c, File apk) throws Exception {
        PackageInstaller pi = c.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        sp.setAppPackageName(c.getPackageName());
        sp.setSize(apk.length());
        sp.setInstallReason(PackageManager.INSTALL_REASON_USER);
        if (Build.VERSION.SDK_INT >= 31) sp.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        if (Build.VERSION.SDK_INT >= 33) sp.setPackageSource(PackageInstaller.PACKAGE_SOURCE_STORE);
        int id = pi.createSession(sp);
        try (PackageInstaller.Session s = pi.openSession(id)) {
            try (InputStream in = new FileInputStream(apk); OutputStream out = s.openWrite("base.apk", 0, apk.length())) {
                byte[] buf = new byte[65536];
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
                s.fsync(out);
            }
            Intent cb = new Intent(c, Status.class).setAction(ACTION_STATUS);
            PendingIntent done = PendingIntent.getBroadcast(c, id, cb,
                    PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0));
            s.commit(done.getIntentSender());
        } catch (Throwable t) {
            try {
                pi.abandonSession(id);
            } catch (Throwable ignored) {
            }
            throw t;
        }
    }

    /**
     * The activity came to the screen: a package that arrived while the app was closed and needs the
     * user's confirmation is installed now (only an app on screen may open that confirmation).
     */
    static boolean resumePending(final Context c) {
        final SharedPreferences p = prefs(c);
        if (!p.getBoolean("pending", false)) return false;
        p.edit().remove("pending").apply();
        final File apk = file(c);
        final String sha = p.getString("sha", null);
        if (!apk.isFile() || sha == null) return false;
        new Thread(() -> received(c.getApplicationContext(), apk, sha), "update").start();
        return true;
    }

    /**
     * The user is back in the app and the confirmation is neither answered nor on screen (it was dismissed,
     * or the system did not let it open): ask again.
     */
    static void askAgain(final Context c) {
        final int id = asking;
        final File apk = file(c);
        final String sha = prefs(c).getString("sha", null);
        if (id < 0 || sha == null || !apk.isFile()) return;
        asking = -1;
        abandon(c, id);
        new Thread(() -> received(c.getApplicationContext(), apk, sha), "update").start();
    }

    /** The system's answer to install(). */
    public static class Status extends BroadcastReceiver {
        @Override
        public void onReceive(Context c, Intent i) {
            if (i == null || !ACTION_STATUS.equals(i.getAction())) return;
            int st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            String msg = i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
            if (dropped.contains(i.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1))) return;
            if (st != PackageInstaller.STATUS_PENDING_USER_ACTION) asking = -1;
            Log.i(TAG, "install status " + st + " " + msg);
            if (st == PackageInstaller.STATUS_SUCCESS) return; // the Replaced receiver of the new version reports it
            if (st != PackageInstaller.STATUS_PENDING_USER_ACTION) {
                fail(c, st == PackageInstaller.STATUS_FAILURE_ABORTED ? "cancelled" : st == PackageInstaller.STATUS_FAILURE_BLOCKED ? "unsupported"
                        : msg == null || msg.isEmpty() ? "install failed (" + st + ")" : msg);
                return;
            }
            Intent confirm = Build.VERSION.SDK_INT >= 33 ? i.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class) : i.getParcelableExtra(Intent.EXTRA_INTENT);
            MainActivity a = ui;
            int session = i.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
            if (confirm != null && a != null && a.resumed) {
                try {
                    a.startActivity(confirm);
                    asking = session;
                    state(c, obj("phase", "confirm"));
                    return;
                } catch (ActivityNotFoundException e) { // this watch has no screen for confirming an install
                    abandon(c, session);
                    fail(c, "unsupported");
                    return;
                } catch (Throwable t) {
                    Log.w(TAG, "confirm: " + t);
                }
            }
            // the app is not on screen: keep the package, and ask again when the user opens the app
            abandon(c, session);
            if (confirm == null) {
                fail(c, "unsupported");
                return;
            }
            prefs(c).edit().putBoolean("pending", true).apply();
            state(c, obj("phase", "confirm"));
        }
    }

    private static void abandon(Context c, int session) {
        try {
            dropped.add(session);
            if (session >= 0) c.getPackageManager().getPackageInstaller().abandonSession(session);
        } catch (Throwable ignored) {
        }
    }

    /** Runs in the new version right after the update: tells the phone it worked. */
    public static class Replaced extends BroadcastReceiver {
        @Override
        public void onReceive(Context c, Intent i) {
            if (i == null || !Intent.ACTION_MY_PACKAGE_REPLACED.equals(i.getAction())) return;
            SharedPreferences p = prefs(c);
            String node = p.getString("node", null);
            boolean ours = p.contains("sha"); // not for an install with adb
            p.edit().remove("pending").remove("sha").apply();
            file(c).delete();
            if (node == null || !ours) return;
            final PendingResult r = goAsync();
            try {
                JSONObject o = new JSONObject().put("phase", "done").put("version", BuildConfig.VERSION_NAME);
                Wearable.getMessageClient(c.getApplicationContext()).sendMessage(node, PATH_STATE, o.toString().getBytes(StandardCharsets.UTF_8))
                        .addOnCompleteListener(t -> r.finish());
            } catch (Throwable t) {
                r.finish();
            }
        }
    }

    /** The phone's side of an update reaches the watch here even when the app is closed. */
    public static class Link extends WearableListenerService {
        @Override
        public void onMessageReceived(MessageEvent e) {
            if (Fetch.PATH.equals(e.getPath()) || Fetch.PATH_ANSWER.equals(e.getPath())) {   // the watch brings the package itself
                try {
                    JSONObject o = new JSONObject(new String(e.getData(), StandardCharsets.UTF_8));
                    if (Fetch.PATH.equals(e.getPath())) Fetch.start(getApplicationContext(), e.getSourceNodeId(), o);
                    else Fetch.answer(o.optString("use"));
                } catch (Throwable t) {
                    Log.w(TAG, "fetch: " + t);
                }
                return;
            }
            if (!PATH_VERSION.equals(e.getPath())) return;
            try {
                JSONObject o = new JSONObject().put("version", BuildConfig.VERSION_NAME).put("code", BuildConfig.VERSION_CODE).put("fetch", true).put("direct", DirectTransport.summary(getApplicationContext())).put("face", FacePush.summary(getApplicationContext()));
                Wearable.getMessageClient(getApplicationContext()).sendMessage(e.getSourceNodeId(), PATH_VERSION, o.toString().getBytes(StandardCharsets.UTF_8));
            } catch (Throwable t) {
                Log.w(TAG, "version: " + t);
            }
        }

        /** {version, sha256, size} of a channel path /witbox/update/<version>/<sha256>/<size>, or null. */
        private static String[] parts(ChannelClient.Channel ch) {
            String p = ch.getPath(), pre = PATH_UPDATE + "/";
            if (p == null || !p.startsWith(pre)) return null;
            String[] a = p.substring(pre.length()).split("/");
            return a.length == 3 && a[0].matches("[0-9A-Za-z.-]{1,32}") && a[1].matches("[0-9a-fA-F]{64}") && a[2].matches("\\d{1,10}") ? a : null;
        }

        @Override
        public void onChannelOpened(ChannelClient.Channel ch) {
            final String[] a = parts(ch);
            if (a == null) return;
            final Context c = getApplicationContext();
            if (Fetch.downloading) {     // the watch is fetching the same package itself: one download, the fast one
                try {
                    Wearable.getChannelClient(c).close(ch);
                } catch (Throwable ignored) {
                }
                return;
            }
            final File f = file(c);
            f.delete();
            prefs(c).edit().putString("node", ch.getNodeId()).remove("pending").remove("sha").apply();
            receiving = true;
            state(c, progress(0));
            try {
                Wearable.getChannelClient(c).receiveFile(ch, Uri.fromFile(f), false).addOnFailureListener(t -> {
                    receiving = false;
                    fail(c, "transfer failed");
                });
            } catch (Throwable t) {
                receiving = false;
                fail(c, "transfer failed");
                return;
            }
            // Bluetooth is slow: say how far the file is, on the watch and (through the phone) in the app
            final long size = Math.max(1, Long.parseLong(a[2]));
            new Thread(() -> {
                int last = 0;
                while (receiving) {
                    try {
                        Thread.sleep(1000);
                    } catch (InterruptedException e) {
                        return;
                    }
                    int pct = (int) Math.min(100, f.length() * 100 / size);
                    if (receiving && pct >= last + 5) state(c, progress(last = pct));
                }
            }, "update-progress").start();
        }

        private static JSONObject progress(int pct) {
            try {
                return new JSONObject().put("phase", "send").put("pct", pct);
            } catch (Exception e) {
                return new JSONObject();
            }
        }

        @Override
        public void onInputClosed(ChannelClient.Channel ch, int closeReason, int appError) {
            final String[] a = parts(ch);
            if (a == null || !receiving) return;      // (a channel this watch turned down is no news)
            receiving = false;
            final Context c = getApplicationContext();
            try {
                Wearable.getChannelClient(c).close(ch);
            } catch (Throwable ignored) {
            }
            if (closeReason != ChannelClient.ChannelCallback.CLOSE_REASON_NORMAL) {
                fail(c, "transfer failed");
                return;
            }
            new Thread(() -> received(c, file(c), a[1]), "update").start();
        }
    }
}
