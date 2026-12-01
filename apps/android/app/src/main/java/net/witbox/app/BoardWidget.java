package net.witbox.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;

/**
 * Home-screen widget that shows one dashboard widget built by a bot. The bots build these as
 * small web pages, so here it is shown as a picture of that page (BoardRenderer), redrawn when
 * the bot updates it. Tapping opens the live dashboard in the app.
 */
public class BoardWidget extends AppWidgetProvider {
    @Override
    public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
        Widgets.updateAll(c, false);
        final PendingResult pr = goAsync();
        Widgets.refresh(c, () -> {
            try {
                pr.finish();
            } catch (Throwable ignored) {
            }
        });
    }

    @Override
    public void onAppWidgetOptionsChanged(Context c, AppWidgetManager m, int id, Bundle o) {
        draw(c, m, id, Widgets.cached(c), true);
    }

    @Override
    public void onDeleted(Context c, int[] ids) {
        for (int id : ids) {
            Widgets.sp(c).edit().remove("board_" + id).remove("board_key_" + id).apply();
            file(c, id).delete();
        }
    }

    @Override
    public void onReceive(Context c, Intent i) {
        if (Widgets.ACTION_REFRESH.equals(i.getAction())) {
            int id = i.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, 0);
            Widgets.sp(c).edit().remove("board_key_" + id).apply(); // draw it again even if nothing changed
            final PendingResult pr = goAsync();
            Widgets.refresh(c, () -> {
                try {
                    pr.finish();
                } catch (Throwable ignored) {
                }
            });
            return;
        }
        if (Widgets.ACTION_PINNED.equals(i.getAction())) { // placed from inside the app, with the dashboard widget already chosen
            int id = i.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, 0);
            String wid = i.getStringExtra(Widgets.EXTRA_BOT);
            if (id != 0 && wid != null) {
                Widgets.sp(c).edit().putString("board_" + id, wid).remove("board_key_" + id).apply();
                final PendingResult pr = goAsync();
                Widgets.refresh(c, () -> {
                    try {
                        pr.finish();
                    } catch (Throwable ignored) {
                    }
                });
            }
            return;
        }
        super.onReceive(c, i);
    }

    static File file(Context c, int id) {
        return new File(c.getCacheDir(), "board_" + id + ".png");
    }

    static JSONObject find(JSONObject sum, String wid) {
        JSONArray a = sum == null ? null : sum.optJSONArray("widgets");
        for (int i = 0; a != null && i < a.length(); i++) {
            JSONObject w = a.optJSONObject(i);
            if (w != null && w.optString("id").equals(wid)) return w;
        }
        return null;
    }

    private static PendingIntent choose(Context c, int id) {
        Intent i = new Intent(c, BoardConfigActivity.class)
                .setData(Uri.parse("witbox://board/" + id))
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** @param reload also load the page again when the bot changed it or the size changed */
    static void draw(final Context c, final AppWidgetManager m, final int id, JSONObject sum, boolean reload) {
        final boolean he = Widgets.he(sum);
        final String wid = Widgets.sp(c).getString("board_" + id, "");
        final JSONObject w = find(sum, wid);
        final RemoteViews rv = new RemoteViews(c.getPackageName(), R.layout.widget_board);
        rv.setInt(R.id.root, "setLayoutDirection", he ? View.LAYOUT_DIRECTION_RTL : View.LAYOUT_DIRECTION_LTR);
        rv.setOnClickPendingIntent(R.id.refresh, Widgets.broadcast(c, BoardWidget.class, Widgets.ACTION_REFRESH, id, ""));
        if (w == null) {
            rv.setTextViewText(R.id.title, "WitBox");
            rv.setTextViewText(R.id.bot, "");
            rv.setImageViewBitmap(R.id.img, null);
            rv.setViewVisibility(R.id.msg, View.VISIBLE);
            rv.setTextViewText(R.id.msg, !Prefs.hasServer(c) ? Widgets.L(he, "פתח את WitBox וחבר אותו לשרת שלך", "Open WitBox and connect it to your server")
                    : sum == null ? Widgets.L(he, "מתחבר ל-WitBox…", "Connecting to WitBox…")
                    : wid.isEmpty() ? Widgets.L(he, "הקש כדי לבחור מה להציג כאן", "Tap to choose what to show here")
                    : Widgets.L(he, "הווידג׳ט הזה נמחק מהדשבורד. הקש כדי לבחור אחר", "This widget was removed from the dashboard. Tap to choose another"));
            rv.setOnClickPendingIntent(R.id.root, Prefs.hasServer(c) ? choose(c, id) : Widgets.open(c, "/"));
            m.updateAppWidget(id, rv);
            return;
        }
        rv.setTextViewText(R.id.title, w.optString("title"));
        rv.setTextViewText(R.id.bot, w.optString("bot"));
        rv.setOnClickPendingIntent(R.id.root, Widgets.open(c, "/#/dashboard"));

        int[] sz = Widgets.size(m, id);
        final int pw = Widgets.dp(c, sz[0]), ph = Widgets.dp(c, Math.max(40, sz[1] - 44));
        final String key = "2:" + wid + ":" + w.optInt("v") + ":" + w.optLong("updated") + ":" + pw + "x" + ph;
        final boolean fresh = key.equals(Widgets.sp(c).getString("board_key_" + id, ""));
        Bitmap have = null;
        try {
            if (file(c, id).exists()) have = BitmapFactory.decodeFile(file(c, id).getPath());
        } catch (Throwable ignored) {
        }
        if (have != null) {
            rv.setImageViewBitmap(R.id.img, have);
            rv.setViewVisibility(R.id.msg, View.GONE);
        } else {
            rv.setViewVisibility(R.id.msg, View.VISIBLE);
            rv.setTextViewText(R.id.msg, Widgets.L(he, "טוען…", "Loading…"));
        }
        m.updateAppWidget(id, rv);
        if (have != null && (fresh || !reload)) return; // nothing new to draw

        String url = Prefs.serverUrl(c) + "/api/dashboard/widgets/" + Uri.encode(wid) + "/raw?theme=dark&lang=" + (he ? "he" : "en") + "&acc=%23d97757&v=" + w.optInt("v");
        String size = w.optString("size");
        int minCss = "small".equals(size) || "tall".equals(size) ? 300 : "full".equals(size) ? 760 : 540; // what the bot designed it for
        BoardRenderer.render(c, url, pw, ph, minCss, bmp -> {
            if (bmp == null) {
                if (!file(c, id).exists()) {
                    rv.setTextViewText(R.id.msg, Widgets.L(he, "לא הצלחתי לטעון. הקש על הרענון כדי לנסות שוב", "Could not load. Tap refresh to try again"));
                    m.updateAppWidget(id, rv);
                }
                return;
            }
            try (FileOutputStream o = new FileOutputStream(file(c, id))) {
                bmp.compress(Bitmap.CompressFormat.PNG, 100, o);
            } catch (Throwable ignored) {
            }
            Widgets.sp(c).edit().putString("board_key_" + id, key).apply();
            rv.setImageViewBitmap(R.id.img, bmp);
            rv.setViewVisibility(R.id.msg, View.GONE);
            m.updateAppWidget(id, rv);
        });
    }
}
