package net.witbox.app;

import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

import androidx.core.app.NotificationCompat;

/** Starts the notification service after boot / app update. */
public class BootReceiver extends BroadcastReceiver {
    private static final int NOTIF_UPDATED = 1002;

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        switch (intent.getAction()) {
            case Intent.ACTION_MY_PACKAGE_REPLACED:
                updated(context);
                // fall through: the update stopped the app, and bot notifications must go on without reopening it
            case Intent.ACTION_BOOT_COMPLETED:
            case "android.intent.action.QUICKBOOT_POWERON":
                NotifyService.start(context);
                break;
            default:
                break;
        }
    }

    /** Tells the user the app replaced itself (the screen they were on is gone); a tap opens the app again. */
    private static void updated(Context c) {
        Updater.clean(c);
        try {
            boolean he = Widgets.he(Widgets.cached(c));
            String v = BuildConfig.VERSION_NAME.replace("-full", "");
            PendingIntent pi = PendingIntent.getActivity(c, 3, new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP),
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (nm != null) nm.notify(NOTIF_UPDATED, new NotificationCompat.Builder(c, App.CH_STATUS)
                    .setSmallIcon(R.drawable.ic_stat)
                    .setColor(0xFFD97757)
                    .setContentTitle(Widgets.L(he, "WitBox עודכן לגרסה " + v, "WitBox was updated to " + v))
                    .setContentText(Widgets.L(he, "הקישו כדי לפתוח", "Tap to open"))
                    .setAutoCancel(true)
                    .setContentIntent(pi)
                    .build());
        } catch (Throwable t) {
            Log.w("CBUpdate", "updated notification: " + t);
        }
    }
}
