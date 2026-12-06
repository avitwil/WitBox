package net.witbox.wear;

import android.content.Context;
import android.graphics.Bitmap;

import androidx.concurrent.futures.CallbackToFutureAdapter;
import androidx.wear.protolayout.ActionBuilders;
import androidx.wear.protolayout.ColorBuilders;
import androidx.wear.protolayout.DimensionBuilders;
import androidx.wear.protolayout.LayoutElementBuilders;
import androidx.wear.protolayout.LayoutElementBuilders.Box;
import androidx.wear.protolayout.LayoutElementBuilders.Column;
import androidx.wear.protolayout.LayoutElementBuilders.FontStyle;
import androidx.wear.protolayout.LayoutElementBuilders.Image;
import androidx.wear.protolayout.LayoutElementBuilders.LayoutElement;
import androidx.wear.protolayout.LayoutElementBuilders.Spacer;
import androidx.wear.protolayout.LayoutElementBuilders.Text;
import androidx.wear.protolayout.ModifiersBuilders;
import androidx.wear.protolayout.ResourceBuilders;
import androidx.wear.protolayout.TimelineBuilders;
import androidx.wear.tiles.RequestBuilders;
import androidx.wear.tiles.TileBuilders;
import androidx.wear.tiles.TileService;

import com.google.common.util.concurrent.ListenableFuture;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * The watch's tiles: one for the dashboard and one per bot. A tile is declared ahead of time, so there are
 * MAX_BOT_TILES bot tiles and WatchData offers as many of them as there are bots. Each is drawn from the last view
 * the phone sent (WatchData) and asks for a fresh one behind it; a tap opens the app (on that bot).
 */
final class Tiles {
    private Tiles() {}

    private static final int TEXT = MainActivity.TEXT, DIM = MainActivity.DIM, ACCENT = MainActivity.ACCENT;
    private static final long FRESH_MS = 5 * 60_000L;

    @SuppressWarnings("unchecked")
    static final Class<? extends TileService>[] BOTS = new Class[]{Bot1.class, Bot2.class, Bot3.class, Bot4.class, Bot5.class, Bot6.class,
            Bot7.class, Bot8.class, Bot9.class, Bot10.class, Bot11.class, Bot12.class};

    private static <T> ListenableFuture<T> now(final T v) {
        return CallbackToFutureAdapter.getFuture(done -> {
            done.set(v);
            return "tile";
        });
    }

    private static boolean he(JSONObject view, Context c) {
        String l = view == null ? c.getSharedPreferences("wear", Context.MODE_PRIVATE).getString("lang", "he") : view.optString("lang", "he");
        return !"en".equals(l);
    }

    private static Text text(String s, float sp, int color, boolean bold, int lines) {
        return new Text.Builder().setText(s == null ? "" : s)
                .setFontStyle(new FontStyle.Builder().setSize(DimensionBuilders.sp(sp)).setColor(ColorBuilders.argb(color))
                        .setWeight(bold ? LayoutElementBuilders.FONT_WEIGHT_BOLD : LayoutElementBuilders.FONT_WEIGHT_NORMAL).build())
                .setMaxLines(lines).setOverflow(LayoutElementBuilders.TEXT_OVERFLOW_ELLIPSIZE_END)
                .setMultilineAlignment(LayoutElementBuilders.TEXT_ALIGN_CENTER).build();
    }

    private static Spacer gap(float dp) {
        return new Spacer.Builder().setHeight(DimensionBuilders.dp(dp)).build();
    }

    /** The whole tile: the content in the middle of the round screen, and a tap that opens the app (on botId, if any). */
    private static LayoutElement frame(Context c, LayoutElement content, String botId) {
        ActionBuilders.AndroidActivity.Builder a = new ActionBuilders.AndroidActivity.Builder()
                .setPackageName(c.getPackageName()).setClassName(MainActivity.class.getName());
        if (botId != null && !botId.isEmpty()) a.addKeyToExtraMapping("bot_id", ActionBuilders.stringExtra(botId));
        return new Box.Builder().setWidth(DimensionBuilders.expand()).setHeight(DimensionBuilders.expand())
                .setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER).setVerticalAlignment(LayoutElementBuilders.VERTICAL_ALIGN_CENTER)
                .setModifiers(new ModifiersBuilders.Modifiers.Builder()
                        .setPadding(new ModifiersBuilders.Padding.Builder().setStart(DimensionBuilders.dp(26)).setEnd(DimensionBuilders.dp(26))
                                .setTop(DimensionBuilders.dp(18)).setBottom(DimensionBuilders.dp(18)).build())
                        .setClickable(new ModifiersBuilders.Clickable.Builder().setId("open")
                                .setOnClick(new ActionBuilders.LaunchAction.Builder().setAndroidActivity(a.build()).build()).build())
                        .build())
                .addContent(content).build();
    }

    private static TileBuilders.Tile tile(LayoutElement root, String resources) {
        return new TileBuilders.Tile.Builder().setResourcesVersion(resources).setFreshnessIntervalMillis(FRESH_MS)
                .setTileTimeline(TimelineBuilders.Timeline.fromLayoutElement(root)).build();
    }

    private static ResourceBuilders.Resources noResources(String version) {
        return new ResourceBuilders.Resources.Builder().setVersion(version).build();
    }

    private static LayoutElement empty(Context c, boolean he) {
        Column col = new Column.Builder().setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER)
                .addContent(text("WitBox", 16, TEXT, true, 1)).addContent(gap(6))
                .addContent(text(he ? "הקישו כדי לפתוח. הנתונים מגיעים מהטלפון." : "Tap to open. The data comes from the phone.", 12, DIM, false, 3)).build();
        return frame(c, col, null);
    }

    // ---------------------------------------------------------------- the dashboard

    /**
     * Up to four things worth a glance: what each dashboard widget says about itself (its "glance", worked out by
     * the server for every kind of widget), one from each widget first and then more from the first ones; after
     * them what the bots suggest.
     */
    static List<String[]> highlights(JSONObject view) {
        List<String[]> out = new ArrayList<>();
        JSONArray el = view.optJSONArray("elements");        // what the owner asked a bot to keep on the watch: first
        for (int i = 0; el != null && i < el.length() && out.size() < 4; i++) {
            JSONObject e = el.optJSONObject(i);
            if (e == null || e.optString("value").isEmpty()) continue;
            double max = e.optDouble("max", 0), v = 0;
            boolean pct = false;
            if (max > 0) {
                try {
                    v = Double.parseDouble(e.optString("value").replaceAll("[^0-9.\\-]", ""));
                    pct = true;
                } catch (Exception ignored) {
                }
            }
            out.add(new String[]{pct ? Math.round(Math.max(0, Math.min(100, v / max * 100))) + "%" : e.optString("value"), e.optString("label")});
        }
        JSONArray ws = view.optJSONArray("widgets");
        for (int round = 0; round < 3 && out.size() < 4; round++) {
            for (int i = 0; ws != null && i < ws.length() && out.size() < 4; i++) {
                JSONObject w = ws.optJSONObject(i);
                JSONArray g = w == null ? null : w.optJSONArray("glance");
                JSONObject k = g == null ? null : g.optJSONObject(round);
                if (k == null || k.optString("value").isEmpty()) continue;
                out.add(new String[]{k.optString("value"), k.optString("label").isEmpty() ? w.optString("title") : k.optString("label")});
            }
        }
        JSONArray sg = view.optJSONArray("suggestions");
        for (int i = 0; sg != null && i < sg.length() && out.size() < 4; i++) {
            JSONObject x = sg.optJSONObject(i);
            if (x != null && !x.optString("title").isEmpty()) out.add(new String[]{x.optString("title"), x.optString("bot")});
        }
        return out;
    }

    /** One element beside the clock: its value over its label, on a small surface like the app's cards. */
    private static LayoutElement chip(String[] h, float widthDp) {
        Column col = new Column.Builder().setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER)
                .addContent(text(h[0], h[0].length() <= 6 ? 14 : 11, TEXT, true, h[0].length() <= 6 ? 1 : 2))
                .addContent(text(h[1], 9, DIM, false, 1)).build();
        return new Box.Builder().setWidth(DimensionBuilders.dp(widthDp)).setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER)
                .setModifiers(new ModifiersBuilders.Modifiers.Builder()
                        .setBackground(new ModifiersBuilders.Background.Builder().setColor(ColorBuilders.argb(MainActivity.SURFACE))
                                .setCorner(new ModifiersBuilders.Corner.Builder().setRadius(DimensionBuilders.dp(12)).build()).build())
                        .setPadding(new ModifiersBuilders.Padding.Builder().setStart(DimensionBuilders.dp(4)).setEnd(DimensionBuilders.dp(4))
                                .setTop(DimensionBuilders.dp(3)).setBottom(DimensionBuilders.dp(3)).build())
                        .build())
                .addContent(col).build();
    }

    private static Spacer side(float dp) {
        return new Spacer.Builder().setWidth(DimensionBuilders.dp(dp)).build();
    }

    /**
     * The dashboard tile: the WitBox mark, the time and the date in the middle, and up to four elements around them
     * (above, on both sides, below). A tile is a still picture, so the clock is a timeline: one layout per minute.
     */
    private static LayoutElement dashLayout(Context c, JSONObject view, boolean he, long at) {
        java.util.Locale loc = he ? new java.util.Locale("he", "IL") : java.util.Locale.US;
        java.util.Date d = new java.util.Date(at);
        String time = new java.text.SimpleDateFormat(android.text.format.DateFormat.is24HourFormat(c) ? "HH:mm" : "h:mm", loc).format(d);
        String date = new java.text.SimpleDateFormat(he ? "EEE, d בMMM" : "EEE, d MMM", loc).format(d);
        List<String[]> hi = highlights(view);
        Column.Builder clock = new Column.Builder().setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER)
                .addContent(new Image.Builder().setResourceId("logo").setWidth(DimensionBuilders.dp(30)).setHeight(DimensionBuilders.dp(30)).build())
                .addContent(text(time, 26, TEXT, true, 1))
                .addContent(text(date, 10, ACCENT, false, 1));
        LayoutElementBuilders.Row.Builder mid = new LayoutElementBuilders.Row.Builder().setVerticalAlignment(LayoutElementBuilders.VERTICAL_ALIGN_CENTER);
        if (hi.size() > 1) mid.addContent(chip(hi.get(1), 50)).addContent(side(3));
        mid.addContent(clock.build());
        if (hi.size() > 2) mid.addContent(side(3)).addContent(chip(hi.get(2), 50));
        else if (hi.size() > 1) mid.addContent(side(53));          // keeps the clock in the middle
        Column.Builder col = new Column.Builder().setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER);
        if (hi.size() > 0) col.addContent(chip(hi.get(0), 92)).addContent(gap(4));
        col.addContent(mid.build());
        if (hi.size() > 3) col.addContent(gap(4)).addContent(chip(hi.get(3), 92));
        ActionBuilders.AndroidActivity open = new ActionBuilders.AndroidActivity.Builder().setPackageName(c.getPackageName()).setClassName(MainActivity.class.getName()).build();
        return new Box.Builder().setWidth(DimensionBuilders.expand()).setHeight(DimensionBuilders.expand())
                .setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER).setVerticalAlignment(LayoutElementBuilders.VERTICAL_ALIGN_CENTER)
                .setModifiers(new ModifiersBuilders.Modifiers.Builder().setClickable(new ModifiersBuilders.Clickable.Builder().setId("open")
                        .setOnClick(new ActionBuilders.LaunchAction.Builder().setAndroidActivity(open).build()).build()).build())
                .addContent(col.build()).build();
    }

    public static class Dash extends TileService {
        @Override
        protected ListenableFuture<TileBuilders.Tile> onTileRequest(RequestBuilders.TileRequest req) {
            JSONObject view = WatchData.get(this);
            if (view == null || WatchData.age(this) > 60_000) WatchData.refresh(this);
            boolean he = he(view, this);
            if (view == null) view = new JSONObject();
            long minute = 60_000L, start = System.currentTimeMillis() / minute * minute;
            TimelineBuilders.Timeline.Builder line = new TimelineBuilders.Timeline.Builder();
            for (int i = 0; i < 30; i++) {
                long from = start + i * minute, to = i == 29 ? from + 30 * minute : from + minute;
                line.addTimelineEntry(new TimelineBuilders.TimelineEntry.Builder()
                        .setLayout(new LayoutElementBuilders.Layout.Builder().setRoot(dashLayout(this, view, he, from)).build())
                        .setValidity(new TimelineBuilders.TimeInterval.Builder().setStartMillis(i == 0 ? 0 : from).setEndMillis(to).build()).build());
            }
            return now(new TileBuilders.Tile.Builder().setResourcesVersion("logo1").setFreshnessIntervalMillis(Math.min(FRESH_MS, 20 * minute))
                    .setTileTimeline(line.build()).build());
        }

        @Override
        protected ListenableFuture<ResourceBuilders.Resources> onTileResourcesRequest(RequestBuilders.ResourcesRequest req) {
            return now(new ResourceBuilders.Resources.Builder().setVersion("logo1")
                    .addIdToImageMapping("logo", new ResourceBuilders.ImageResource.Builder()
                            .setAndroidResourceByResId(new ResourceBuilders.AndroidImageResourceByResId.Builder().setResourceId(R.drawable.ic_launcher_foreground).build()).build())
                    .build());
        }
    }

    // ---------------------------------------------------------------- one bot

    abstract static class Bot extends TileService {
        abstract int index();

        private String version(JSONObject bot) {
            return bot == null ? "0" : "f" + Integer.toHexString((bot.optString("id") + bot.optString("color") + bot.optString("path") + bot.optString("status")).hashCode());
        }

        @Override
        protected ListenableFuture<TileBuilders.Tile> onTileRequest(RequestBuilders.TileRequest req) {
            JSONObject view = WatchData.get(this);
            if (view == null || WatchData.age(this) > 60_000) WatchData.refresh(this);
            boolean he = he(view, this);
            JSONObject bot = WatchData.bot(view, index());
            if (bot == null) return now(tile(empty(this, he), "0"));
            String status = bot.optString("status"), last = bot.optString("last").replace('\n', ' ').trim();
            String line = status.isEmpty() ? last : "waiting".equals(status) ? (he ? "ממתין לאישור שלך" : "Waiting for your approval") : (he ? "בעבודה…" : "Working…");
            int unread = bot.optInt("unread");
            Column.Builder col = new Column.Builder().setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER)
                    .addContent(new Image.Builder().setResourceId("face").setWidth(DimensionBuilders.dp(44)).setHeight(DimensionBuilders.dp(44)).build())
                    .addContent(gap(4))
                    .addContent(text(bot.optString("name") + (unread > 0 ? "  ·  " + unread : ""), 15, TEXT, true, 1));
            if (!line.isEmpty()) col.addContent(gap(3)).addContent(text(line, 12, status.isEmpty() ? DIM : ACCENT, false, 3));
            else col.addContent(gap(3)).addContent(text(he ? "הקישו כדי לדבר" : "Tap to talk", 12, DIM, false, 1));
            return now(tile(frame(this, col.build(), bot.optString("id")), version(bot)));
        }

        @Override
        protected ListenableFuture<ResourceBuilders.Resources> onTileResourcesRequest(RequestBuilders.ResourcesRequest req) {
            JSONObject bot = WatchData.bot(WatchData.get(this), index());
            if (bot == null) return now(noResources("0"));
            int px = Math.round(44 * getResources().getDisplayMetrics().density);
            Bitmap face = Faces.draw(bot, px, Faces.dotFor(bot.optString("status")), MainActivity.BG);
            ByteArrayOutputStream png = new ByteArrayOutputStream();
            face.compress(Bitmap.CompressFormat.PNG, 100, png);
            return now(new ResourceBuilders.Resources.Builder().setVersion(version(bot))
                    .addIdToImageMapping("face", new ResourceBuilders.ImageResource.Builder()
                            .setInlineResource(new ResourceBuilders.InlineImageResource.Builder().setData(png.toByteArray())
                                    .setWidthPx(px).setHeightPx(px).setFormat(ResourceBuilders.IMAGE_FORMAT_UNDEFINED).build()).build())
                    .build());
        }
    }

    public static class Bot1 extends Bot { int index() { return 0; } }
    public static class Bot2 extends Bot { int index() { return 1; } }
    public static class Bot3 extends Bot { int index() { return 2; } }
    public static class Bot4 extends Bot { int index() { return 3; } }
    public static class Bot5 extends Bot { int index() { return 4; } }
    public static class Bot6 extends Bot { int index() { return 5; } }
    public static class Bot7 extends Bot { int index() { return 6; } }
    public static class Bot8 extends Bot { int index() { return 7; } }
    public static class Bot9 extends Bot { int index() { return 8; } }
    public static class Bot10 extends Bot { int index() { return 9; } }
    public static class Bot11 extends Bot { int index() { return 10; } }
    public static class Bot12 extends Bot { int index() { return 11; } }
}
