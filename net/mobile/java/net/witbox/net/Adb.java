package net.witbox.net;

import org.json.JSONObject;

import java.io.File;
import java.nio.charset.StandardCharsets;

/**
 * A small adb client inside libwitboxnet.so (net/adbw), for one job: the phone app installs the WitBox watch app
 * over the watch's Wireless debugging. Every call blocks (worker thread) and answers {"ok":true,...} or
 * {"error":"..."}; "wrong code" and "unauthorized" (this phone is not paired with the watch) are the errors with a
 * meaning of their own. The key lives in {@code dir}, which must be app-private and outside backups.
 */
public final class Adb {
    private Adb() {}

    private static JSONObject json(byte[] b) {
        try {
            return new JSONObject(b == null ? "{}" : new String(b, StandardCharsets.UTF_8));
        } catch (Exception e) {
            return err("bad answer");
        }
    }

    private static JSONObject err(String m) {
        try {
            return new JSONObject().put("error", m);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    public static JSONObject pair(File dir, String addr, String code, String name) {
        return NetNode.ensureLoaded() ? json(Native.adbPair(dir.getPath(), addr, code, name)) : err("not available");
    }

    public static JSONObject shell(File dir, String addr, String cmd) {
        return NetNode.ensureLoaded() ? json(Native.adbShell(dir.getPath(), addr, cmd)) : err("not available");
    }

    public static JSONObject install(File dir, String addr, File apk) {
        return NetNode.ensureLoaded() ? json(Native.adbInstall(dir.getPath(), addr, apk.getPath())) : err("not available");
    }

    /** 0..100 of the running install's file. */
    public static int progress() {
        if (!NetNode.ensureLoaded()) return 0;
        try {
            String[] p = new String(Native.adbProgress(), StandardCharsets.UTF_8).split("/");
            long total = Long.parseLong(p[1]);
            return total <= 0 ? 0 : (int) Math.min(100, Long.parseLong(p[0]) * 100 / total);
        } catch (Throwable t) {
            return 0;
        }
    }

    /** Wireless debugging's port on host, found by asking the open ports: {"port": n}. */
    public static JSONObject findPort(File dir, String host) {
        return NetNode.ensureLoaded() ? json(Native.adbFindPort(dir.getPath(), host)) : err("not available");
    }
}
