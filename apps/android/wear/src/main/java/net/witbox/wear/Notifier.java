package net.witbox.wear;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.util.Log;

import com.google.android.gms.tasks.Tasks;
import com.google.android.gms.wearable.MessageEvent;
import com.google.android.gms.wearable.Node;
import com.google.android.gms.wearable.Wearable;
import com.google.android.gms.wearable.WearableListenerService;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

/**
 * The bots' notifications on the watch.
 *
 * With its phone: the phone app passes each notification on as it arrives (/witbox/notify, Link below); nothing
 * runs on the watch in between. Away from its phone: the watch looks by itself every quarter of an hour (Check
 * below): it brings its own connection up (Wi-Fi, else mobile data), asks the server what is new, shows it, and
 * closes the connection again. No connection is kept open in the background.
 */
final class Notifier {
    private static final String TAG = "WitBoxWear", CH = "bots", PREFS = "notify";
    private static final int JOB = 4107;

    private Notifier() {
    }

    private static SharedPreferences sp(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** Shows one notification, once (the same one may come from the phone and from the watch's own look). */
    static synchronized void show(Context c, JSONObject n) {
        try {
            String id = n.optString("id");
            if (id.isEmpty()) return;
            SharedPreferences p = sp(c);
            String seen = p.getString("seen", "");
            if ((" " + seen + " ").contains(" " + id + " ")) return;
            String[] ids = (seen + " " + id).trim().split(" ");
            StringBuilder keep = new StringBuilder();
            for (int i = Math.max(0, ids.length - 60); i < ids.length; i++) keep.append(ids[i]).append(' ');
            p.edit().putString("seen", keep.toString().trim()).apply();

            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (nm == null || !nm.areNotificationsEnabled()) return;
            boolean he = !"en".equals(c.getSharedPreferences("wear", Context.MODE_PRIVATE).getString("lang", "he"));
            if (nm.getNotificationChannel(CH) == null) {
                NotificationChannel ch = new NotificationChannel(CH, he ? "הודעות מהבוטים" : "Messages from the bots", NotificationManager.IMPORTANCE_HIGH);
                ch.enableVibration(true);
                nm.createNotificationChannel(ch);
            }
            String bot = n.optString("bot"), title = n.optString("title"), body = n.optString("body"), botId = n.optString("botId");
            if (title.isEmpty()) title = bot.isEmpty() ? "WitBox" : bot;
            Intent open = new Intent(c, MainActivity.class).setAction(Intent.ACTION_MAIN).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    .setData(android.net.Uri.parse("witbox://notification/" + android.net.Uri.encode(id)));
            if (!botId.isEmpty()) open.putExtra("bot_id", botId);
            Notification.Builder b = new Notification.Builder(c, CH)
                    .setSmallIcon(R.drawable.ic_wb)
                    .setColor(0xFFD97757)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(new Notification.BigTextStyle().bigText(body))
                    .setAutoCancel(true)
                    .setCategory(Notification.CATEGORY_MESSAGE)
                    .setWhen(n.optLong("ts", System.currentTimeMillis()))
                    .setShowWhen(true)
                    .setContentIntent(PendingIntent.getActivity(c, 60, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
            if (!bot.isEmpty() && !bot.equals(title)) b.setSubText(bot);
            nm.notify(id, 61, b.build());
        } catch (Throwable t) {
            Log.w(TAG, "notification: " + t);
        }
    }

    /** From the phone app, while the watch is with it. */
    public static class Link extends WearableListenerService {
        @Override
        public void onMessageReceived(MessageEvent e) {
            if (!"/witbox/notify".equals(e.getPath())) return;
            try {
                byte[] d = e.getData();
                show(getApplicationContext(), new JSONObject(new String(d == null ? new byte[0] : d, StandardCharsets.UTF_8)));
                schedule(getApplicationContext());
            } catch (Throwable t) {
                Log.w(TAG, "notify: " + t);
            }
        }
    }

    /** The look every quarter of an hour (the system's shortest period), kept across restarts. */
    static void schedule(Context c) {
        try {
            JobScheduler js = c.getSystemService(JobScheduler.class);
            if (js == null || js.getPendingJob(JOB) != null) return;
            js.schedule(new JobInfo.Builder(JOB, new ComponentName(c, Check.class)).setPeriodic(15 * 60_000L).setPersisted(true).build());
        } catch (Throwable t) {
            Log.w(TAG, "notify schedule: " + t);
        }
    }

    public static class Check extends JobService {
        @Override
        public boolean onStartJob(final JobParameters params) {
            new Thread(() -> {
                try {
                    look(getApplicationContext());
                } catch (Throwable t) {
                    Log.w(TAG, "notify check: " + t);
                }
                jobFinished(params, false);
            }, "witbox-notify-check").start();
            return true;
        }

        @Override
        public boolean onStopJob(JobParameters params) {
            return false;
        }
    }

    private static boolean phoneHere(Context c) {
        try {
            for (Node n : Tasks.await(Wearable.getNodeClient(c).getConnectedNodes(), 5, TimeUnit.SECONDS)) if (n.isNearby()) return true;
        } catch (Throwable ignored) {
        }
        return false;
    }

    /** Worker thread. One look: only away from the phone, only with the watch's own connection set up, and not while the app itself is open. */
    static void look(Context c) throws Exception {
        if (!DirectTransport.ready(c) || Update.ui != null || phoneHere(c)) return;
        final ConnectivityManager cm = c.getSystemService(ConnectivityManager.class);
        if (cm == null) return;
        Network net = null;
        ConnectivityManager.NetworkCallback held = null;
        Network now = cm.getActiveNetwork();
        NetworkCapabilities caps = now == null ? null : cm.getNetworkCapabilities(now);
        boolean online = caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
        if (!online) {      // the radios are off to save the battery: Wi-Fi is asked for, then mobile data
            for (int[] t : new int[][]{{NetworkCapabilities.TRANSPORT_WIFI, 9_000}, {NetworkCapabilities.TRANSPORT_CELLULAR, 30_000}}) {
                final CompletableFuture<Network> f = new CompletableFuture<>();
                ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
                    @Override
                    public void onAvailable(Network n) {
                        f.complete(n);
                    }

                    @Override
                    public void onUnavailable() {
                        f.complete(null);
                    }
                };
                try {
                    cm.requestNetwork(new NetworkRequest.Builder().addTransportType(t[0]).addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build(), cb, t[1]);
                    net = f.get(t[1] + 3000L, TimeUnit.MILLISECONDS);
                } catch (Throwable ignored) {
                }
                if (net != null) {
                    held = cb;
                    break;
                }
                try {
                    cm.unregisterNetworkCallback(cb);
                } catch (Throwable ignored) {
                }
            }
            if (net == null) return;    // no network at all: the next look tries again
        }
        String[] node = null;
        try {
            node = DirectTransport.open(c, net, 60_000);
            SharedPreferences p = sp(c);
            long since = p.getLong("since", 0);
            JSONObject r = DirectTransport.fetchJson(c, "/api/mobile/inbox?since=" + (since > 0 ? since : 9_000_000_000_000L));   // the first look only learns the time: nothing old is shown
            JSONArray list = r.optJSONArray("notifications");
            for (int i = 0; list != null && i < list.length(); i++) show(c, list.getJSONObject(i));
            if (r.optLong("now") > 0) p.edit().putLong("since", r.optLong("now")).apply();
            try {       // the tiles and the face, while the connection is up
                JSONObject view = DirectTransport.fetchJson(c, "/api/mobile/watch");
                if (view.optString("error").isEmpty()) WatchData.store(c, view);
            } catch (Throwable ignored) {
            }
            Log.i(TAG, "notify check: " + (list == null ? 0 : list.length()) + " new");
        } finally {
            if (node != null) DirectTransport.release(c, "1".equals(node[1]));
            else DirectTransport.release(c, false);
            if (held != null) try {
                cm.unregisterNetworkCallback(held);
            } catch (Throwable ignored) {
            }
        }
    }
}
