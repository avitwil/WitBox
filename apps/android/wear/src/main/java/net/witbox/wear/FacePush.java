package net.witbox.wear;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.util.Log;

import androidx.wear.watchfacepush.WatchFacePushManager;
import androidx.wear.watchfacepush.WatchFacePushManagerFactory;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.List;

import kotlin.coroutines.Continuation;
import kotlinx.coroutines.BuildersKt;
import kotlinx.coroutines.Dispatchers;

/**
 * WitBox's own watch face, installed by the watch app itself (Watch Face Push, Wear OS 6 and up). The faces are small
 * packages without code that the app carries (assets/faces, built by apps/android/wear/faces/build.py, one per style
 * and colour). The watch lets an app keep one face of its own: the one the owner chose in WitBox (the watch view's
 * "face") replaces the one before it. Making it the watch's current face is allowed once, with the owner's permission
 * (MainActivity asks); after that it is chosen in the watch's own list of faces like any other.
 *
 * The library is written for Kotlin; its suspend calls are made from here inside runBlocking, on a worker thread.
 */
final class FacePush {
    private FacePush() {}

    private static final String TAG = "CBFace";
    static final String PERMISSION = "com.google.wear.permission.SET_PUSHED_WATCH_FACE_AS_ACTIVE";
    private static volatile boolean busy;

    static boolean supported() {
        try {
            return Build.VERSION.SDK_INT >= 36 && WatchFacePushManagerFactory.isSupported();
        } catch (Throwable t) {
            return false;
        }
    }

    private static SharedPreferences sp(Context c) {
        return c.getApplicationContext().getSharedPreferences("face", Context.MODE_PRIVATE);
    }

    /** For the phone app's Devices screen: can this watch take the face, which one it has, and what went wrong. */
    static JSONObject summary(Context c) {
        JSONObject o = new JSONObject();
        try {
            SharedPreferences p = sp(c);
            o.put("supported", supported()).put("installed", p.getString("id", "")).put("error", p.getString("error", "")).put("active", p.getBoolean("active", false));
        } catch (Exception ignored) {
        }
        return o;
    }

    private interface Call {
        Object run(Continuation<Object> k) throws Exception;
    }

    /**
     * Worker thread. A Kotlin suspend call, waited for. It runs as a real coroutine (runBlocking on the IO
     * dispatcher): the library takes the dispatcher out of the caller's context, and a bare hand-written
     * continuation has none ("null cannot be cast to non-null type CoroutineDispatcher").
     */
    @SuppressWarnings("unchecked")
    private static <T> T await(final Call call) throws Exception {
        final Throwable[] thrown = new Throwable[1];
        Object r = BuildersKt.runBlocking(Dispatchers.getIO(), (scope, k) -> {
            try {
                return call.run((Continuation<Object>) k);
            } catch (Throwable t) {   // thrown before the call suspended
                thrown[0] = t;
                return null;
            }
        });
        if (thrown[0] instanceof Exception) throw (Exception) thrown[0];
        if (thrown[0] != null) throw new RuntimeException(thrown[0]);
        return (T) r;
    }

    /** Debug builds (Env): the way suspend calls are made here, tried on one that needs no watch (a short delay). */
    static void selfTest() {
        new Thread(() -> {
            try {
                Object r = await(k -> kotlinx.coroutines.DelayKt.delay(150, (Continuation) k));
                Log.i(TAG, "await: ok " + r);
            } catch (Throwable t) {
                Log.w(TAG, "await: " + t);
            }
        }, "face-test").start();
    }

    private static JSONObject index(Context c) throws Exception {
        try (InputStream in = c.getAssets().open("faces/faces.json")) {
            java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
            return new JSONObject(b.toString("UTF-8"));
        }
    }

    private static ParcelFileDescriptor open(Context c, String id) throws Exception {
        File f = new File(c.getCacheDir(), "face.apk");
        try (InputStream in = c.getAssets().open("faces/" + id + ".apk"); FileOutputStream out = new FileOutputStream(f)) {
            byte[] buf = new byte[65536];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
        }
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    private static void fail(Context c, String what, Throwable t) {
        Log.w(TAG, what + ": " + t);
        sp(c).edit().putString("error", what + ": " + (t == null ? "" : String.valueOf(t.getMessage()))).apply();
        busy = false;
    }

    /** Brings the watch's WitBox face in line with what the owner chose (the view's "face"; none = no face of ours). */
    static void sync(Context ctx, JSONObject view) {
        if (view == null || busy || !supported()) return;
        final Context c = ctx.getApplicationContext();
        final JSONObject face = view.optJSONObject("face");
        final SharedPreferences p = sp(c);
        final String want = face == null ? "" : face.optString("style") + "-" + face.optString("color");
        try {
            final JSONObject idx = index(c);
            final JSONObject meta = want.isEmpty() ? null : idx.getJSONObject("faces").optJSONObject(want);
            if (!want.isEmpty() && meta == null) return;                        // a style this watch app does not carry yet
            final String key = want.isEmpty() ? "" : want + "@" + idx.optInt("version");
            if (key.equals(p.getString("key", "")) && p.getString("error", "").isEmpty()) return;
            busy = true;
            new Thread(() -> {
                String step = "list";
                try {
                    final WatchFacePushManager m = WatchFacePushManagerFactory.createWatchFacePushManager(c);
                    WatchFacePushManager.ListWatchFacesResponse list = await(k -> m.listWatchFaces((Continuation) k));
                    List<WatchFacePushManager.WatchFaceDetails> have = list.getInstalledWatchFaceDetails();
                    final String slot = have.isEmpty() ? null : have.get(0).getSlotId();
                    if (want.isEmpty()) {
                        if (slot != null) {
                            step = "remove";
                            await(k -> m.removeWatchFace(slot, (Continuation) k));
                        }
                        p.edit().putString("key", "").putString("id", "").putString("slot", "").putString("error", "").putBoolean("active", false).apply();
                        return;
                    }
                    step = slot == null ? "add" : "update";
                    final String token = meta.optString("token");
                    WatchFacePushManager.WatchFaceDetails d;
                    try (ParcelFileDescriptor fd = open(c, want)) {
                        d = slot == null ? await(k -> m.addWatchFace(fd, token, (Continuation) k)) : await(k -> m.updateWatchFace(slot, fd, token, (Continuation) k));
                    }
                    p.edit().putString("key", key).putString("id", want).putString("slot", d.getSlotId()).putString("pkg", d.getPackageName()).putString("error", "").apply();
                    Log.i(TAG, "face " + want + " in slot " + d.getSlotId());
                } catch (Throwable t) {
                    fail(c, step, t);
                } finally {
                    busy = false;
                }
            }, "face-push").start();
        } catch (Throwable t) {
            fail(c, "sync", t);
        }
    }

    /** The owner's WitBox face is on the watch but was never offered as the current one: MainActivity asks once. */
    static boolean wantsActivation(Context c) {
        SharedPreferences p = sp(c);
        return supported() && !p.getString("slot", "").isEmpty() && !p.getBoolean("asked", false);
    }

    static void asked(Context c) {
        sp(c).edit().putBoolean("asked", true).apply();
    }

    /** Makes the WitBox face the watch's current one (the system allows it once, with the permission granted). */
    static void activate(Context ctx) {
        final Context c = ctx.getApplicationContext();
        final SharedPreferences p = sp(c);
        new Thread(() -> {
            try {
                final WatchFacePushManager m = WatchFacePushManagerFactory.createWatchFacePushManager(c);
                final String slot = p.getString("slot", "");
                await(k -> m.setWatchFaceAsActive(slot, (Continuation) k));
                p.edit().putBoolean("active", true).apply();
            } catch (Throwable t) {
                Log.w(TAG, "activate: " + t);
            }
        }, "face-active").start();
    }
}
