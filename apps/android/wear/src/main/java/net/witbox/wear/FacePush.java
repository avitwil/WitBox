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
import kotlin.coroutines.CoroutineContext;
import kotlin.coroutines.EmptyCoroutineContext;
import kotlin.coroutines.intrinsics.IntrinsicsKt;

/**
 * WitBox's own watch face, installed by the watch app itself (Watch Face Push, Wear OS 6 and up). The faces are small
 * packages without code that the app carries (assets/faces, built by apps/android/wear/faces/build.py, one per style
 * and colour). The watch lets an app keep one face of its own: the one the owner chose in WitBox (the watch view's
 * "face") replaces the one before it. Making it the watch's current face is allowed once, with the owner's permission
 * (MainActivity asks); after that it is chosen in the watch's own list of faces like any other.
 *
 * The library is written for Kotlin; its calls are made from here with a hand-written continuation.
 */
final class FacePush {
    private FacePush() {}

    private static final String TAG = "CBFace";
    static final String PERMISSION = "com.google.wear.permission.SET_PUSHED_WATCH_FACE_AS_ACTIVE";
    private static volatile boolean busy;

    interface Done<T> {
        void done(T value, Throwable error);
    }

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

    private static <T> Continuation<T> then(final Done<T> d) {
        return new Continuation<T>() {
            @Override
            public CoroutineContext getContext() {
                return EmptyCoroutineContext.INSTANCE;
            }

            @Override
            @SuppressWarnings("unchecked")
            public void resumeWith(Object r) {
                if (r instanceof kotlin.Result.Failure) d.done(null, ((kotlin.Result.Failure) r).exception);
                else d.done((T) r, null);
            }
        };
    }

    /** A Kotlin suspend call either answers at once (its return value) or later (the continuation). */
    @SuppressWarnings("unchecked")
    private static <T> void settle(Object returned, Done<T> d) {
        if (returned != IntrinsicsKt.getCOROUTINE_SUSPENDED()) d.done((T) returned, null);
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
            final WatchFacePushManager m = WatchFacePushManagerFactory.createWatchFacePushManager(c);
            Done<WatchFacePushManager.ListWatchFacesResponse> listed = (list, e) -> {
                if (e != null) { fail(c, "list", e); return; }
                try {
                    List<WatchFacePushManager.WatchFaceDetails> have = list.getInstalledWatchFaceDetails();
                    String slot = have.isEmpty() ? null : have.get(0).getSlotId();
                    if (want.isEmpty()) {
                        if (slot == null) { p.edit().putString("key", "").putString("id", "").putString("error", "").apply(); busy = false; return; }
                        Done<kotlin.Unit> removed = (u, e2) -> {
                            if (e2 != null) { fail(c, "remove", e2); return; }
                            p.edit().putString("key", "").putString("id", "").putString("slot", "").putString("error", "").putBoolean("active", false).apply();
                            busy = false;
                        };
                        settle(m.removeWatchFace(slot, then(removed)), removed);
                        return;
                    }
                    final ParcelFileDescriptor fd = open(c, want);
                    Done<WatchFacePushManager.WatchFaceDetails> put = (d, e2) -> {
                        try { fd.close(); } catch (Exception ignored) { }
                        if (e2 != null) { fail(c, slot == null ? "add" : "update", e2); return; }
                        p.edit().putString("key", key).putString("id", want).putString("slot", d.getSlotId()).putString("pkg", d.getPackageName()).putString("error", "").apply();
                        busy = false;
                        Log.i(TAG, "face " + want + " in slot " + d.getSlotId());
                    };
                    String token = meta.optString("token");
                    if (slot == null) settle(m.addWatchFace(fd, token, then(put)), put);
                    else settle(m.updateWatchFace(slot, fd, token, then(put)), put);
                } catch (Throwable t) {
                    fail(c, "install", t);
                }
            };
            settle(m.listWatchFaces(then(listed)), listed);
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
        try {
            WatchFacePushManager m = WatchFacePushManagerFactory.createWatchFacePushManager(c);
            Done<kotlin.Unit> done = (u, e) -> {
                if (e != null) Log.w(TAG, "activate: " + e);
                else p.edit().putBoolean("active", true).apply();
            };
            settle(m.setWatchFaceAsActive(p.getString("slot", ""), then(done)), done);
        } catch (Throwable t) {
            Log.w(TAG, "activate: " + t);
        }
    }
}
