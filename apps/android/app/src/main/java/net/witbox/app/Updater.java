package net.witbox.app;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Updates this app in place from the user's own server: download to the private cache, check the
 * SHA-256 the server announced, check that the file is this very app signed with this very key, then
 * hand it to the system's PackageInstaller. Progress goes to the page as events:
 *   updateProgress {phase:"download", pct} | {phase:"verify"} | {phase:"install"}      updateError {message}
 * Also holds the checks and the download that the watch update (WearBridge) shares.
 */
public final class Updater {
    private static final String TAG = "CBUpdate";
    static final String ACTION_STATUS = "net.witbox.app.UPDATE_STATUS";
    private static final AtomicBoolean busy = new AtomicBoolean();
    private static volatile int session = -1;   // the install the system is asked for now
    private static final Set<Integer> dropped = java.util.concurrent.ConcurrentHashMap.newKeySet(); // given up: their end is no news
    private static volatile boolean asking;     // ... and the user has its confirmation in front of them (or left it there)

    private Updater() {}

    interface Progress {
        void on(int pct);
    }

    static File dir(Context c) {
        File d = new File(c.getCacheDir(), "update");
        d.mkdirs();
        return d;
    }

    /** Removes downloaded packages (after an update, and before the next download). */
    static void clean(Context c) {
        File[] old = new File(c.getCacheDir(), "update").listFiles();
        if (old != null) for (File f : old) f.delete();
    }

    /** The url must be a file on the configured server, and the hash a SHA-256 in hex; null when fine. */
    static String badRequest(Context c, String url, String sha256) {
        if (!Prefs.hasServer(c) || !Prefs.isServerOrigin(c, url)) return "foreign url";
        if (sha256 == null || !sha256.matches("[0-9a-fA-F]{64}")) return "bad sha256";
        return null;
    }

    /** Worker thread. Downloads url to dest and checks its hash; throws with a short reason. */
    static void fetch(Context c, String url, String sha256, long size, File dest, Progress p) throws IOException {
        Api.download(c, url, dest, size, p);
        if (!sha256.toLowerCase(Locale.ROOT).equals(sha256(dest))) {
            dest.delete();
            throw new IOException("checksum mismatch");
        }
    }

    static String sha256(File f) throws IOException {
        try (InputStream in = new FileInputStream(f)) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[65536];
            for (int n; (n = in.read(buf)) > 0; ) md.update(buf, 0, n);
            StringBuilder sb = new StringBuilder();
            for (byte b : md.digest()) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IOException(e);
        }
    }

    private static Set<String> signers(PackageInfo pi) {
        Set<String> out = new HashSet<>();
        Signature[] sigs = null;
        if (Build.VERSION.SDK_INT >= 28 && pi.signingInfo != null) {
            sigs = pi.signingInfo.hasMultipleSigners() ? pi.signingInfo.getApkContentsSigners() : pi.signingInfo.getSigningCertificateHistory();
            // with a rotated key the last entry is the current one
            if (sigs != null && sigs.length > 1 && !pi.signingInfo.hasMultipleSigners()) sigs = new Signature[]{sigs[sigs.length - 1]};
        }
        if (sigs == null) sigs = pi.signatures;
        if (sigs != null) for (Signature s : sigs) out.add(s.toCharsString());
        return out;
    }

    /** The file must be a package named like this app and signed with this app's own key; null when it is. */
    @SuppressWarnings("deprecation")
    static String checkApk(Context c, File apk) {
        try {
            PackageManager pm = c.getPackageManager();
            int flag = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
            PackageInfo theirs = pm.getPackageArchiveInfo(apk.getPath(), flag);
            if (theirs == null) return "not a package";
            if (!c.getPackageName().equals(theirs.packageName)) return "wrong package";
            Set<String> a = signers(theirs);
            if (a.isEmpty() && Build.VERSION.SDK_INT >= 28) { // some releases only fill the old field for a file
                PackageInfo t2 = pm.getPackageArchiveInfo(apk.getPath(), PackageManager.GET_SIGNATURES);
                if (t2 != null) a = signers(t2);
                flag = PackageManager.GET_SIGNATURES;
            }
            Set<String> b = signers(pm.getPackageInfo(c.getPackageName(), flag));
            if (a.isEmpty() || !a.equals(b)) return "wrong signature";
            return null;
        } catch (Throwable t) {
            return "cannot read package";
        }
    }

    /**
     * Main thread, from the bridge. Returns null when the update started, else the error for the page
     * ("permission": the user was sent to allow installs from this app and has to tap again).
     */
    static String start(final MainActivity a, JSONObject args) {
        final String url = args.optString("url"), sha = args.optString("sha256");
        final long size = args.optLong("size", 0);
        final Context c = a.getApplicationContext();
        String bad = badRequest(c, url, sha);
        if (bad != null) return bad;
        if (!c.getPackageManager().canRequestPackageInstalls()) {
            try {
                a.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + c.getPackageName())));
            } catch (Throwable t) {
                Log.w(TAG, "cannot open the install-permission screen: " + t);
            }
            return "permission";
        }
        if (!busy.compareAndSet(false, true)) {
            if (!asking) return "busy";
            abandon(c, session); // a confirmation the user walked away from: start over
        }
        asking = false;
        session = -1;
        new Thread(() -> {
            try {
                File apk = new File(dir(c), "WitBox.apk");
                final int[] last = {0};
                progress("download", 0);
                Api.download(c, url, apk, size, pct -> {
                    if (pct != last[0]) progress("download", last[0] = pct);
                });
                progress("verify", -1);
                String why = sha.equalsIgnoreCase(sha256(apk)) ? checkApk(c, apk) : "checksum mismatch";
                // An update replaces this app with a newer build of the SAME edition. The other edition is the same
                // package under the same key, so it would install just as quietly; it is refused here, and changing
                // edition stays what it is today: installing that file by hand.
                if (why == null) {
                    PackageInfo theirs = c.getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
                    String vn = theirs == null || theirs.versionName == null ? "" : theirs.versionName;
                    if (vn.endsWith("-full") != BuildConfig.CONTROL) why = "wrong edition";
                }
                if (why != null) {
                    apk.delete();
                    throw new IOException(why);
                }
                progress("install", -1);
                install(c, apk);
                // the answer comes to Status; on success the system has already replaced (and stopped) the app
            } catch (Throwable t) {
                Log.w(TAG, "update failed: " + t);
                error(t.getMessage() == null ? "failed" : t.getMessage());
            }
        }, "update").start();
        return null;
    }

    static void install(Context c, File apk) throws IOException {
        PackageInstaller pi = c.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        sp.setAppPackageName(c.getPackageName());
        sp.setSize(apk.length());
        sp.setInstallReason(PackageManager.INSTALL_REASON_USER);
        // an app that updates itself may do it without a dialog where the system allows (Android 12+)
        if (Build.VERSION.SDK_INT >= 31) sp.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        // not "a file the user picked": that source puts the full edition's accessibility service behind "restricted settings"
        if (Build.VERSION.SDK_INT >= 33) sp.setPackageSource(PackageInstaller.PACKAGE_SOURCE_STORE);
        final int id = session = pi.createSession(sp);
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
            throw t instanceof IOException ? (IOException) t : new IOException(String.valueOf(t.getMessage()));
        }
    }

    private static void abandon(Context c, int id) {
        try {
            dropped.add(id);
            if (id >= 0) c.getPackageManager().getPackageInstaller().abandonSession(id);
        } catch (Throwable ignored) {
        }
    }

    private static void progress(String phase, int pct) {
        try {
            JSONObject o = new JSONObject().put("phase", phase);
            if (pct >= 0) o.put("pct", pct);
            MainActivity.emitToPage("updateProgress", o);
        } catch (Throwable ignored) {
        }
    }

    private static void error(String message) {
        busy.set(false);
        try {
            MainActivity.emitToPage("updateError", new JSONObject().put("message", message));
        } catch (Throwable ignored) {
        }
    }

    /** The system's answer to install(). */
    public static class Status extends BroadcastReceiver {
        @Override
        public void onReceive(Context c, Intent i) {
            if (i == null || !ACTION_STATUS.equals(i.getAction())) return;
            int st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE), id = i.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
            if (dropped.contains(id)) return;
            if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                Intent confirm = Build.VERSION.SDK_INT >= 33 ? i.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class) : i.getParcelableExtra(Intent.EXTRA_INTENT);
                if (confirm != null && MainActivity.startFromUi(confirm)) {
                    asking = true;
                    return;
                }
                // the app left the screen meanwhile, and only an app on screen may open the system's question
                abandon(c, id);
                error("confirmation");
            } else if (st == PackageInstaller.STATUS_SUCCESS) {
                busy.set(false); // only seen when the system kept the process alive
            } else {
                Log.w(TAG, "install status " + st + ": " + i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
                String m = i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                error(st == PackageInstaller.STATUS_FAILURE_ABORTED ? "cancelled" : m == null || m.isEmpty() ? "install failed (" + st + ")" : m);
            }
        }
    }
}
