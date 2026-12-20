package net.witbox.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The home-screen widgets: everything they show comes from one small document of the server
 * (GET /api/mobile/summary), kept in preferences so the widgets can be drawn at any moment,
 * also when the server is out of reach.
 *   Dashboard  - greeting, the team with status and unread marks, what the bots suggest
 *   Talk       - pick a bot at the top, speak or write to it, see its last answer
 *   Board      - one dashboard widget that a bot built, as a picture (see BoardRenderer)
 */
final class Widgets {
    private static final String TAG = "CBWidgets";
    private static final String FILE = "widgets";
    static final String ACTION_SELECT = "net.witbox.app.widget.SELECT";
    static final String ACTION_PAGE = "net.witbox.app.widget.PAGE";
    static final String ACTION_REFRESH = "net.witbox.app.widget.REFRESH";
    static final String ACTION_PINNED = "net.witbox.app.widget.PINNED";
    static final String EXTRA_BOT = "bot";

    static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static boolean running, again;
    private static long lastFetch;

    private Widgets() {}

    static SharedPreferences sp(Context c) {
        return c.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    /** The last summary that was fetched, or null. */
    static JSONObject cached(Context c) {
        try {
            String s = sp(c).getString("summary", null);
            return s == null ? null : new JSONObject(s);
        } catch (Throwable t) {
            return null;
        }
    }

    static boolean he(JSONObject sum) {
        return sum == null ? Locale.getDefault().getLanguage().matches("iw|he") : !"en".equals(sum.optString("lang"));
    }

    static String L(boolean he, String h, String e) {
        return he ? h : e;
    }

    static boolean any(Context c) {
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        return ids(c, m, DashWidget.class).length + ids(c, m, TalkWidget.class).length + ids(c, m, BoardWidget.class).length > 0;
    }

    static int[] ids(Context c, AppWidgetManager m, Class<?> k) {
        try {
            return m.getAppWidgetIds(new ComponentName(c, k));
        } catch (Throwable t) {
            return new int[0];
        }
    }

    /** Fetch the summary and redraw every widget. Safe to call often and from any thread. */
    static void refresh(Context ctx) {
        refresh(ctx, null);
    }

    static void refresh(Context ctx, Runnable done) {
        final Context c = ctx.getApplicationContext();
        synchronized (Widgets.class) {
            if (running) {
                again = true;
                if (done != null) MAIN.postDelayed(done, 4000);
                return;
            }
            running = true;
        }
        IO.execute(() -> {
            boolean changed = false;
            try {
                if (Prefs.hasServer(c) && any(c)) {
                    JSONObject s = Api.get(c, "/api/mobile/summary");
                    sp(c).edit().putString("summary", s.toString()).putLong("at", System.currentTimeMillis()).putString("error", "").apply();
                    changed = true;
                }
            } catch (Throwable t) {
                Log.w(TAG, "summary: " + t);
                sp(c).edit().putString("error", String.valueOf(t.getMessage())).apply();
            }
            lastFetch = System.currentTimeMillis();
            final boolean boards = changed;
            MAIN.post(() -> {
                updateAll(c, boards);
                if (done != null) done.run();
                boolean more;
                synchronized (Widgets.class) {
                    running = false;
                    more = again;
                    again = false;
                }
                if (more) MAIN.postDelayed(() -> refresh(c), 1500);
            });
        });
    }

    /** Redraw from what is cached (main thread). */
    static void updateAll(Context c, boolean boards) {
        try {
            AppWidgetManager m = AppWidgetManager.getInstance(c);
            JSONObject sum = cached(c);
            for (int id : ids(c, m, DashWidget.class)) m.updateAppWidget(id, dash(c, m, id, sum));
            for (int id : ids(c, m, TalkWidget.class)) m.updateAppWidget(id, talk(c, m, id, sum));
            for (int id : ids(c, m, BoardWidget.class)) BoardWidget.draw(c, m, id, sum, boards);
        } catch (Throwable t) {
            Log.w(TAG, "update: " + t);
        }
    }

    // ---- shared pieces -------------------------------------------------------------------

    static int dp(Context c, float v) {
        return Math.round(v * c.getResources().getDisplayMetrics().density);
    }

    /** {width, height} of a placed widget in dp (portrait). */
    static int[] size(AppWidgetManager m, int id) {
        Bundle o = m.getAppWidgetOptions(id);
        int w = o == null ? 0 : o.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0);
        int h = o == null ? 0 : o.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0);
        return new int[]{w <= 0 ? 300 : w, h <= 0 ? 180 : h};
    }

    /** Opens the app at a route of the web app, e.g. "/#/bot/abc". */
    static PendingIntent open(Context c, String path) {
        Intent i = new Intent(c, MainActivity.class)
                .setAction(Intent.ACTION_VIEW)
                .setData(Uri.parse("witbox://widget" + path.replace("#", "")))
                .putExtra(MainActivity.EXTRA_URL, path)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static final String EXTRA_TOKEN = "t";

    /**
     * The widgets' receivers must be open to the system (it sends them their updates), so any app can send them the
     * app's own actions too. The taps the app sets up carry this random value of this installation, which no other app
     * knows; an action without it changes nothing (see fromUs).
     */
    static synchronized String token(Context c) {
        String t = sp(c).getString("action_token", "");
        if (t.isEmpty()) {
            byte[] b = new byte[18];
            new java.security.SecureRandom().nextBytes(b);
            t = android.util.Base64.encodeToString(b, android.util.Base64.URL_SAFE | android.util.Base64.NO_WRAP | android.util.Base64.NO_PADDING);
            sp(c).edit().putString("action_token", t).apply();
        }
        return t;
    }

    /** Whether an action came from a tap the app set up (it carries token). Else the widgets are drawn again: a widget
     *  placed before an update still has taps without the value, and gets new ones. */
    static boolean fromUs(Context c, Intent i) {
        String t = i.getStringExtra(EXTRA_TOKEN);
        if (t != null && java.security.MessageDigest.isEqual(t.getBytes(java.nio.charset.StandardCharsets.UTF_8), token(c).getBytes(java.nio.charset.StandardCharsets.UTF_8))) return true;
        Log.w(TAG, "widget action without the app's value ignored");
        updateAll(c, false);
        return false;
    }

    static PendingIntent broadcast(Context c, Class<?> to, String action, int widgetId, String arg) {
        Intent i = new Intent(c, to).setAction(action)
                .setData(Uri.parse("witbox://w/" + widgetId + "/" + action + "/" + Uri.encode(arg == null ? "" : arg)))
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId).putExtra(EXTRA_BOT, arg).putExtra(EXTRA_TOKEN, token(c));
        return PendingIntent.getBroadcast(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static PendingIntent talk(Context c, String botId, boolean voice) {
        Intent i = new Intent(c, TalkActivity.class)
                .setData(Uri.parse("witbox://talk/" + Uri.encode(botId) + "/" + (voice ? "v" : "t")))
                .putExtra(TalkActivity.EXTRA_BOT, botId).putExtra(TalkActivity.EXTRA_VOICE, voice)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static List<JSONObject> bots(JSONObject sum) {
        List<JSONObject> out = new ArrayList<>();
        JSONArray a = sum == null ? null : sum.optJSONArray("bots");
        for (int i = 0; a != null && i < a.length(); i++) {
            JSONObject b = a.optJSONObject(i);
            if (b != null) out.add(b);
        }
        return out;
    }

    static JSONObject bot(JSONObject sum, String id) {
        for (JSONObject b : bots(sum)) if (b.optString("id").equals(id)) return b;
        return null;
    }

    /** The bot the talk widget speaks to: the one that was picked, else the main bot. */
    static String selected(Context c, JSONObject sum) {
        String id = sp(c).getString("talk_bot", "");
        if (!id.isEmpty() && bot(sum, id) != null) return id;
        List<JSONObject> bs = bots(sum);
        return bs.isEmpty() ? "" : bs.get(0).optString("id");
    }

    private static Bitmap face(Context c, JSONObject bot, int sizeDp, boolean dot, int ring, boolean he) {
        return Faces.draw(bot, dp(c, sizeDp), dot ? Faces.dotFor(bot.optString("status")) : 0, ring, he);
    }

    /** What to show when there is nothing to draw yet. */
    private static String blank(Context c, JSONObject sum) {
        boolean he = he(sum);
        if (!Prefs.hasServer(c)) return L(he, "פתח את WitBox וחבר אותו לשרת שלך", "Open WitBox and connect it to your server");
        if (sum == null) return L(he, "מתחבר ל-WitBox…", "Connecting to WitBox…");
        return L(he, "אין עדיין בוטים", "No bots yet");
    }

    // ---- Dashboard ----------------------------------------------------------------------

    static RemoteViews dash(Context c, AppWidgetManager m, int id, JSONObject sum) {
        RemoteViews rv = new RemoteViews(c.getPackageName(), R.layout.widget_dash);
        boolean he = he(sum);
        int[] sz = size(m, id);
        rv.setInt(R.id.root, "setLayoutDirection", he ? View.LAYOUT_DIRECTION_RTL : View.LAYOUT_DIRECTION_LTR);
        rv.setOnClickPendingIntent(R.id.root, open(c, "/#/dashboard"));
        rv.removeAllViews(R.id.faces);
        rv.removeAllViews(R.id.list);

        int hr = Calendar.getInstance().get(Calendar.HOUR_OF_DAY);
        String hello = hr < 5 ? L(he, "לילה טוב", "Good night") : hr < 12 ? L(he, "בוקר טוב", "Good morning")
                : hr < 17 ? L(he, "צהריים טובים", "Good afternoon") : hr < 21 ? L(he, "ערב טוב", "Good evening") : L(he, "לילה טוב", "Good night");
        String user = sum == null ? "" : sum.optString("user");
        rv.setTextViewText(R.id.greet, hello + (user.isEmpty() ? "" : ", " + user));
        rv.setTextViewText(R.id.date, new SimpleDateFormat("EEEE, d MMMM", he ? new Locale("he", "IL") : Locale.UK).format(new Date()));

        List<JSONObject> bs = bots(sum);
        if (bs.isEmpty()) {
            RemoteViews row = new RemoteViews(c.getPackageName(), R.layout.item_sug);
            row.setViewVisibility(R.id.who, View.GONE);
            row.setViewVisibility(R.id.text, View.GONE);
            row.setTextViewText(R.id.title, blank(c, sum));
            rv.addView(R.id.list, row);
            rv.setViewVisibility(R.id.unread, View.GONE);
            return rv;
        }
        int unread = sum.optInt("unread");
        rv.setViewVisibility(R.id.unread, unread > 0 ? View.VISIBLE : View.GONE);
        rv.setTextViewText(R.id.unread, String.valueOf(unread));

        int fit = Math.max(1, (sz[0] - 28) / 54);
        for (int i = 0; i < bs.size() && i < fit; i++) {
            JSONObject b = bs.get(i);
            RemoteViews f = new RemoteViews(c.getPackageName(), R.layout.item_face);
            f.setImageViewBitmap(R.id.face, face(c, b, 42, true, 0xFF111113, he));
            f.setContentDescription(R.id.face, b.optString("name"));
            int u = b.optInt("unread");
            f.setViewVisibility(R.id.badge, u > 0 ? View.VISIBLE : View.GONE);
            f.setTextViewText(R.id.badge, String.valueOf(u));
            f.setOnClickPendingIntent(R.id.cell, open(c, "/#/bot/" + b.optString("id")));
            rv.addView(R.id.faces, f);
        }

        // what is left under the header and the faces is shared by cards: a suggestion with its text needs about
        // 90dp, a bot's latest words about 66dp
        int room = sz[1] - 106;
        JSONArray sg = sum.optJSONArray("suggestions");
        for (int i = 0; sg != null && i < sg.length(); i++) {
            JSONObject s = sg.optJSONObject(i);
            String t = s.optString("text");
            int need = t.isEmpty() ? 50 : t.length() < 45 ? 68 : 84;
            if (room < need) break;
            room -= need;
            RemoteViews row = new RemoteViews(c.getPackageName(), R.layout.item_sug);
            row.setTextViewText(R.id.who, s.optString("bot"));
            row.setTextViewText(R.id.title, s.optString("title"));
            row.setViewVisibility(R.id.text, t.isEmpty() ? View.GONE : View.VISIBLE);
            row.setTextViewText(R.id.text, t);
            rv.addView(R.id.list, row);
        }
        // room left: the latest words of the bots that spoke last
        List<JSONObject> recent = new ArrayList<>(bs);
        recent.sort((a, b) -> Long.compare(b.optLong("lastActivity"), a.optLong("lastActivity")));
        for (int i = 0; i < recent.size(); i++) {
            JSONObject b = recent.get(i);
            String last = b.optString("last").replace('\n', ' ');
            if (last.isEmpty()) continue;
            int need = last.length() < 45 ? 48 : 64;
            if (room < need) break;
            room -= need;
            RemoteViews row = new RemoteViews(c.getPackageName(), R.layout.item_sug);
            row.setTextViewText(R.id.who, b.optString("name"));
            row.setViewVisibility(R.id.title, View.GONE);
            row.setTextViewText(R.id.text, last);
            row.setOnClickPendingIntent(R.id.row, open(c, "/#/bot/" + b.optString("id")));
            rv.addView(R.id.list, row);
        }
        return rv;
    }

    // ---- Talk -----------------------------------------------------------------------------

    static RemoteViews talk(Context c, AppWidgetManager m, int id, JSONObject sum) {
        RemoteViews rv = new RemoteViews(c.getPackageName(), R.layout.widget_talk);
        boolean he = he(sum);
        int[] sz = size(m, id);
        rv.setInt(R.id.root, "setLayoutDirection", he ? View.LAYOUT_DIRECTION_RTL : View.LAYOUT_DIRECTION_LTR);
        rv.removeAllViews(R.id.chips);
        List<JSONObject> bs = bots(sum);
        if (bs.isEmpty()) {
            rv.setTextViewText(R.id.last, blank(c, sum));
            rv.setViewVisibility(R.id.bar, View.GONE);
            rv.setOnClickPendingIntent(R.id.root, open(c, "/"));
            return rv;
        }
        rv.setViewVisibility(R.id.bar, View.VISIBLE);
        String sel = selected(c, sum);
        JSONObject cur = bot(sum, sel);

        // as many chips as fit; a round "+N" button turns the page when there are more bots
        int avail = sz[0] - 24;
        int per = Math.max(1, avail / 96);
        boolean paged = bs.size() > per;
        if (paged) per = Math.max(1, (avail - 44) / 96);
        int pages = (bs.size() + per - 1) / per;
        int page = paged ? Math.min(sp(c).getInt("page_" + id, 0), pages - 1) : 0;
        for (int i = page * per; i < bs.size() && i < (page + 1) * per; i++) {
            JSONObject b = bs.get(i);
            boolean on = b.optString("id").equals(sel);
            RemoteViews chip = new RemoteViews(c.getPackageName(), R.layout.item_chip);
            chip.setImageViewBitmap(R.id.face, face(c, b, 28, true, on ? 0xFF2A211D : 0xFF1B1B1F, he));
            chip.setTextViewText(R.id.name, b.optString("name"));
            chip.setViewVisibility(R.id.star, b.optBoolean("main") ? View.VISIBLE : View.GONE);
            chip.setInt(R.id.chip, "setBackgroundResource", on ? R.drawable.chip_bg_sel : R.drawable.chip_bg);
            chip.setOnClickPendingIntent(R.id.chip, broadcast(c, TalkWidget.class, ACTION_SELECT, id, b.optString("id")));
            rv.addView(R.id.chips, chip);
        }
        if (paged) {
            RemoteViews more = new RemoteViews(c.getPackageName(), R.layout.item_more);
            more.setTextViewText(R.id.more, "\u200E+" + (bs.size() - per));
            more.setOnClickPendingIntent(R.id.more, broadcast(c, TalkWidget.class, ACTION_PAGE, id, String.valueOf((page + 1) % pages)));
            rv.addView(R.id.chips, more);
        }

        String name = cur.optString("name"), status = cur.optString("status"), last = cur.optString("last");
        String busy = "waiting".equals(status) ? L(he, name + " מחכה לאישור שלך", name + " is waiting for your approval")
                : !status.isEmpty() ? L(he, name + " עובד על זה…", name + " is working on it…") : "";
        rv.setTextViewText(R.id.last, !busy.isEmpty() ? busy : last.isEmpty() ? L(he, "מה תרצה לבקש מ" + name + "?", "What would you like to ask " + name + "?") : last);
        rv.setInt(R.id.last, "setMaxLines", Math.max(1, (sz[1] - 124) / 19));
        rv.setTextViewText(R.id.hint, L(he, "דבר עם " + name, "Talk to " + name));
        rv.setOnClickPendingIntent(R.id.last, open(c, "/#/bot/" + sel));
        rv.setOnClickPendingIntent(R.id.mic, talk(c, sel, true));
        rv.setOnClickPendingIntent(R.id.hint, talk(c, sel, true));
        rv.setOnClickPendingIntent(R.id.kbd, talk(c, sel, false));
        return rv;
    }
}
