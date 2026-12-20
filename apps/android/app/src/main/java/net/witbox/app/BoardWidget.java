package net.witbox.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.util.SizeF;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;

/**
 * Home-screen widget that shows one dashboard widget built by a bot. The bots build these as
 * small web pages, so here it is shown as a picture of that page (BoardRenderer), redrawn when
 * the bot updates it. Tapping opens the live dashboard in the app; when the bot wrote the widget in the
 * built-in UI language its buttons work here too: over each one lies an unseen tappable box (item_hit.xml)
 * that sends the button's words to the bot (the Talk sheet shows the answer) or opens its link.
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
            Widgets.sp(c).edit().remove("board_" + id).remove("board_key_" + id).remove("board_hits_" + id).apply();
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
            if (!Widgets.fromUs(c, i)) return;   // another app's (a refresh above only draws again: no value needed)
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
        if (w == null) {
            final RemoteViews rv = new RemoteViews(c.getPackageName(), R.layout.widget_board);
            rv.setInt(R.id.root, "setLayoutDirection", he ? View.LAYOUT_DIRECTION_RTL : View.LAYOUT_DIRECTION_LTR);
            rv.setOnClickPendingIntent(R.id.refresh, Widgets.broadcast(c, BoardWidget.class, Widgets.ACTION_REFRESH, id, ""));
            rv.removeAllViews(R.id.hits);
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

        int[] sz = Widgets.size(m, id);
        final int pw = Widgets.dp(c, sz[0]), ph = Widgets.dp(c, Math.max(40, sz[1] - HEAD));
        final String key = "3:" + wid + ":" + w.optInt("v") + ":" + w.optLong("updated") + ":" + pw + "x" + ph;
        final boolean fresh = key.equals(Widgets.sp(c).getString("board_key_" + id, ""));
        Bitmap have = null;
        try {
            if (file(c, id).exists()) have = BitmapFactory.decodeFile(file(c, id).getPath());
        } catch (Throwable ignored) {
        }
        m.updateAppWidget(id, views(c, m, id, he, w, have, have == null ? "[]" : Widgets.sp(c).getString("board_hits_" + id, "[]"), have == null ? Widgets.L(he, "טוען…", "Loading…") : null));
        if (have != null && (fresh || !reload)) return; // nothing new to draw

        // still=1: as it looks once it has settled, without the entrance animation
        String url = Net.base(c) + "/api/dashboard/widgets/" + Uri.encode(wid) + "/raw?theme=dark&lang=" + (he ? "he" : "en") + "&acc=%23d97757&v=" + w.optInt("v") + "&still=1";
        String size = w.optString("size");
        int minCss = "small".equals(size) || "tall".equals(size) ? 300 : "full".equals(size) ? 760 : 540; // what the bot designed it for
        BoardRenderer.render(c, url, pw, ph, minCss, (bmp, hits) -> {
            if (bmp == null) {
                if (!file(c, id).exists()) m.updateAppWidget(id, views(c, m, id, he, w, null, "[]", Widgets.L(he, "לא הצלחתי לטעון. הקש על הרענון כדי לנסות שוב", "Could not load. Tap refresh to try again")));
                return;
            }
            try (FileOutputStream o = new FileOutputStream(file(c, id))) {
                bmp.compress(Bitmap.CompressFormat.PNG, 100, o);
            } catch (Throwable ignored) {
            }
            Widgets.sp(c).edit().putString("board_key_" + id, key).putString("board_hits_" + id, hits).apply();
            m.updateAppWidget(id, views(c, m, id, he, w, bmp, hits, null));
        });
    }

    private static final int HEAD = 44;  // dp around the picture: the padding of the widget and its title row
    private static final int MAX_HITS = 12, MIN_HIT = 40; // tappable places; none smaller than a fingertip (dp)

    /**
     * The widget as the launcher gets it. The tappable places are put in pixels, so they depend on the size the
     * widget really has: where the launcher tells every size it may use (Android 12+, upright and on its side) each
     * gets its own layout; elsewhere the size of the way the phone is held now.
     */
    private static RemoteViews views(Context c, AppWidgetManager m, int id, boolean he, JSONObject w, Bitmap bmp, String hits, String msg) {
        Bundle o = m.getAppWidgetOptions(id);
        if (Build.VERSION.SDK_INT >= 31 && o != null && bmp != null) {
            try {
                ArrayList<SizeF> all = o.getParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES);
                if (all != null && !all.isEmpty()) {
                    Map<SizeF, RemoteViews> by = new HashMap<>();
                    for (SizeF s : all) by.put(s, one(c, id, he, w, bmp, hits, msg, s.getWidth(), s.getHeight()));
                    return new RemoteViews(by);
                }
            } catch (Throwable ignored) {
            }
        }
        boolean land = c.getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE;
        int wd = o == null ? 0 : o.getInt(land ? AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH : AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0);
        int hd = o == null ? 0 : o.getInt(land ? AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT : AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0);
        return one(c, id, he, w, bmp, hits, msg, wd <= 0 ? 300 : wd, hd <= 0 ? 180 : hd);
    }

    /** @param wDp,hDp the whole widget, in dp */
    private static RemoteViews one(Context c, int id, boolean he, JSONObject w, Bitmap bmp, String hits, String msg, float wDp, float hDp) {
        RemoteViews rv = new RemoteViews(c.getPackageName(), R.layout.widget_board);
        rv.setInt(R.id.root, "setLayoutDirection", he ? View.LAYOUT_DIRECTION_RTL : View.LAYOUT_DIRECTION_LTR);
        rv.setOnClickPendingIntent(R.id.refresh, Widgets.broadcast(c, BoardWidget.class, Widgets.ACTION_REFRESH, id, ""));
        rv.setTextViewText(R.id.title, w.optString("title"));
        rv.setTextViewText(R.id.bot, w.optString("bot"));
        rv.setOnClickPendingIntent(R.id.root, Widgets.open(c, "/#/dashboard"));
        rv.removeAllViews(R.id.hits);
        if (bmp != null) rv.setImageViewBitmap(R.id.img, bmp);
        rv.setViewVisibility(R.id.msg, msg == null ? View.GONE : View.VISIBLE);
        if (msg != null) rv.setTextViewText(R.id.msg, msg);
        if (bmp == null || msg != null) return rv;
        try {
            // the picture is fitted into the box under the title and centred there (fitCenter)
            float bw = Widgets.dp(c, wDp), bh = Widgets.dp(c, Math.max(40, hDp - HEAD)), k = Math.min(bw / bmp.getWidth(), bh / bmp.getHeight());
            float iw = bmp.getWidth() * k, ih = bmp.getHeight() * k, ox = (bw - iw) / 2, oy = (bh - ih) / 2;
            float min = Widgets.dp(c, MIN_HIT);
            JSONArray a = new JSONArray(hits == null ? "[]" : hits);
            for (int i = 0, n = 0; i < a.length() && n < MAX_HITS; i++) {
                JSONObject h = a.optJSONObject(i);
                if (h == null) continue;
                float cx = (float) (h.optDouble("x", -1) + h.optDouble("w", 0) / 2), cy = (float) (h.optDouble("y", -1) + h.optDouble("h", 0) / 2);
                if (!(cx >= 0 && cx <= 1 && cy >= 0 && cy <= 1)) continue; // on a part of the page that the picture does not show
                PendingIntent tap = tap(c, id, n, h.optString("act"), h.optString("value"), w.optString("botId"), w.optJSONArray("hosts"));
                if (tap == null) continue;
                float hw = Math.max((float) h.optDouble("w", 0) * iw, min) / 2, hh = Math.max((float) h.optDouble("h", 0) * ih, min) / 2;
                float px = ox + cx * iw, py = oy + cy * ih;
                RemoteViews hv = new RemoteViews(c.getPackageName(), R.layout.item_hit);
                hv.setViewPadding(R.id.pad, Math.round(Math.max(0, px - hw)), Math.round(Math.max(0, py - hh)), Math.round(Math.max(0, bw - px - hw)), Math.round(Math.max(0, bh - py - hh)));
                hv.setOnClickPendingIntent(R.id.hit, tap);
                rv.addView(R.id.hits, hv);
                n++;
            }
        } catch (Throwable ignored) { // the picture alone is still worth showing
        }
        return rv;
    }

    /**
     * What a tap on a button in the picture does: "say" hands its words to the widget's bot, "open" opens a web link.
     * A link opens only when it leads to one of the widget's own sites (hosts: the ones the server lists for it, which
     * the owner's request named or the owner approved) or to the server itself; any other link opens WitBox instead.
     * A server from before this lists no sites (hosts == null): its links open as they always did.
     */
    private static PendingIntent tap(Context c, int id, int n, String act, String value, String botId, JSONArray hosts) {
        value = value == null ? "" : value.trim();
        if (value.isEmpty()) return null;
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        if ("say".equals(act) && !botId.isEmpty()) {
            Intent i = new Intent(c, TalkActivity.class)
                    .setData(Uri.parse("witbox://say/" + id + "/" + n)) // one pending intent per button
                    .putExtra(TalkActivity.EXTRA_BOT, botId).putExtra(TalkActivity.EXTRA_VOICE, false)
                    .putExtra(TalkActivity.EXTRA_SAY, value.length() > 2000 ? value.substring(0, 2000) : value)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            return PendingIntent.getActivity(c, 0, i, flags);
        }
        if ("open".equals(act) && value.matches("(?i)https?://\\S+")) {
            if (hosts == null || ownSite(c, value, hosts))
                return PendingIntent.getActivity(c, 0, new Intent(Intent.ACTION_VIEW, Uri.parse(value)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags);
            Intent i = new Intent(c, MainActivity.class).setData(Uri.parse("witbox://board/open/" + id + "/" + n)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            return PendingIntent.getActivity(c, 0, i, flags);
        }
        return null;
    }

    private static boolean ownSite(Context c, String url, JSONArray hosts) {
        try {
            String host = Uri.parse(url).getHost();
            if (host == null) return false;
            host = host.toLowerCase(java.util.Locale.ROOT);
            String server = Uri.parse(Net.base(c)).getHost();
            if (server != null && host.equals(server.toLowerCase(java.util.Locale.ROOT))) return true;
            for (int i = 0; i < hosts.length(); i++) if (host.equals(hosts.optString(i))) return true;
        } catch (Throwable ignored) {
        }
        return false;
    }
}
