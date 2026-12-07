package net.witbox.wear;

import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;

import androidx.wear.watchface.complications.data.ComplicationData;
import androidx.wear.watchface.complications.data.ComplicationType;
import androidx.wear.watchface.complications.data.LongTextComplicationData;
import androidx.wear.watchface.complications.data.MonochromaticImage;
import androidx.wear.watchface.complications.data.NoDataComplicationData;
import androidx.wear.watchface.complications.data.PlainComplicationText;
import androidx.wear.watchface.complications.data.ShortTextComplicationData;
import androidx.wear.watchface.complications.datasource.ComplicationDataSourceService;
import androidx.wear.watchface.complications.datasource.ComplicationDataSourceUpdateRequester;
import androidx.wear.watchface.complications.datasource.ComplicationRequest;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.List;

/**
 * What the places around the clock say on a watch face: four data sources, one per place. WitBox's own faces
 * (apps/android/wear/faces) point their places at them; any other face can use them too. A place says what the owner
 * chose for it in WitBox (the watch view's "face.items"), or, with nothing chosen, the next thing worth a glance
 * (Tiles.highlights). On the watch itself the owner can also choose, for each place on any face, one of the elements
 * the bots keep, by name (CompConfig opens when a WitBox element is placed). Drawn from the last view the phone
 * sent; a request also asks for a fresh one.
 */
public abstract class Comp extends ComplicationDataSourceService {
    abstract int index();

    @SuppressWarnings("unchecked")
    static final Class<? extends Comp>[] ALL = new Class[]{S1.class, S2.class, S3.class, S4.class, Pick.class};

    /** The icons a bot may give an element (the server's WATCH_ICONS), and the two of the chooser. */
    static int icon(String name) {
        switch (name == null ? "" : name) {
            case "check": return R.drawable.ic_el_check;
            case "clock": return R.drawable.ic_el_clock;
            case "calendar": return R.drawable.ic_el_calendar;
            case "mail": return R.drawable.ic_el_mail;
            case "bell": return R.drawable.ic_el_bell;
            case "star": return R.drawable.ic_el_star;
            case "chart": return R.drawable.ic_el_chart;
            case "list": return R.drawable.ic_el_list;
            case "heart": return R.drawable.ic_el_heart;
            case "person": return R.drawable.ic_el_person;
            case "phone": return R.drawable.ic_el_phone;
            case "alert": return R.drawable.ic_el_alert;
            case "money": return R.drawable.ic_el_money;
            case "cloud": return R.drawable.ic_el_cloud;
            case "home": return R.drawable.ic_el_home;
            case "widget": return R.drawable.ic_el_widget;
            case "auto": return R.drawable.ic_el_auto;
            default: return R.drawable.ic_wb;
        }
    }

    private static String shown(JSONObject e) {
        double max = e.optDouble("max", 0);
        if (max > 0) {
            try {
                double v = Double.parseDouble(e.optString("value").replaceAll("[^0-9.\\-]", ""));
                return Math.round(Math.max(0, Math.min(100, v / max * 100))) + "%";
            } catch (Exception ignored) {
            }
        }
        return e.optString("value");
    }

    /**
     * Everything that can stand in a place, by name: {id, label, value, icon}. The elements the bots keep on the
     * watch first, then the dashboard widgets shown on the watch (their first glance value).
     */
    static List<String[]> choices(JSONObject view) {
        List<String[]> out = new java.util.ArrayList<>();
        if (view == null) return out;
        JSONArray el = view.optJSONArray("elements");
        for (int i = 0; el != null && i < el.length(); i++) {
            JSONObject e = el.optJSONObject(i);
            if (e != null && !e.optString("id").isEmpty() && !e.optString("label").isEmpty()) out.add(new String[]{e.optString("id"), e.optString("label"), shown(e), e.optString("icon")});
        }
        JSONArray ws = view.optJSONArray("widgets");
        for (int i = 0; ws != null && i < ws.length(); i++) {
            JSONObject w = ws.optJSONObject(i);
            JSONArray g = w == null ? null : w.optJSONArray("glance");
            JSONObject k = g == null ? null : g.optJSONObject(0);
            if (k == null || k.optString("value").isEmpty() || w.optString("id").isEmpty()) continue;
            out.add(new String[]{w.optString("id"), k.optString("label").isEmpty() ? w.optString("title") : k.optString("label"), k.optString("value"), "widget"});
        }
        return out;
    }

    private static android.content.SharedPreferences chosen(Context c) {
        return c.getApplicationContext().getSharedPreferences("comp", Context.MODE_PRIVATE);
    }

    /** The owner's choice for one place on a face (CompConfig): the id of an element or a widget, "" = automatic. */
    static void choose(Context c, int instance, String id) {
        if (id == null || id.isEmpty()) chosen(c).edit().remove("i" + instance).apply();
        else chosen(c).edit().putString("i" + instance, id).apply();
    }

    static String chosenId(Context c, int instance) {
        return chosen(c).getString("i" + instance, "");
    }

    /**
     * {value, label, icon} for a place: what the owner chose for this very place on the watch (CompConfig), else
     * the n-th place (0-based) as set in WitBox or picked automatically; null when there is nothing.
     */
    static String[] item(Context c, int n, int instance) {
        JSONObject view = WatchData.get(c);
        if (view == null) return null;
        String id = chosenId(c, instance);
        if (!id.isEmpty()) for (String[] x : choices(view)) if (x[0].equals(id)) return new String[]{x[2], x[1], x[3]};
        // (a chosen element that is gone falls back to the automatic one until the owner chooses again)
        List<String[]> auto = Tiles.highlights(view);
        JSONObject face = view.optJSONObject("face");
        JSONArray items = face == null ? null : face.optJSONArray("items");
        if (items == null) return n < auto.size() ? withIcon(view, auto.get(n)) : null;
        int free = 0;                                   // a place the owner left open takes the next automatic one
        for (int i = 0; i <= n; i++) {
            JSONObject o = items.optJSONObject(i);
            if (o != null && !o.optString("value").isEmpty()) {
                if (i == n) return new String[]{o.optString("value"), o.optString("label"), o.optString("icon")};
            } else if (i == n) return free < auto.size() ? withIcon(view, auto.get(free)) : null;
            else free++;
        }
        return null;
    }

    /** An automatic pick ({value, label}) with the icon of the element it came from. */
    private static String[] withIcon(JSONObject view, String[] vl) {
        for (String[] x : choices(view)) if (x[1].equals(vl[1]) && x[2].equals(vl[0])) return new String[]{vl[0], vl[1], x[3]};
        return new String[]{vl[0], vl[1], ""};
    }

    private ComplicationData data(ComplicationType type, String[] it, boolean tap) {
        if (it == null) return new NoDataComplicationData();
        // The owner may keep the values off a locked watch (Settings → Watch, or the watch's own settings): the system then
        // shows nothing in this slot until the watch is unlocked.
        JSONObject st = WatchData.get(this) == null ? null : WatchData.get(this).optJSONObject("settings");
        int policy = st != null && !st.optBoolean("lock", true) ? androidx.wear.watchface.complications.data.ComplicationDisplayPolicies.DO_NOT_SHOW_WHEN_DEVICE_LOCKED
                : androidx.wear.watchface.complications.data.ComplicationDisplayPolicies.ALWAYS_DISPLAY;
        PlainComplicationText value = new PlainComplicationText.Builder(it[0]).build(), label = new PlainComplicationText.Builder(it[1]).build();
        PlainComplicationText say = new PlainComplicationText.Builder(it[1] + ": " + it[0]).build();
        PendingIntent open = !tap ? null : PendingIntent.getActivity(this, 40, new Intent(this, MainActivity.class).putExtra("dash", true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        MonochromaticImage image = new MonochromaticImage.Builder(android.graphics.drawable.Icon.createWithResource(this, icon(it.length > 2 ? it[2] : ""))).build();
        if (type == ComplicationType.LONG_TEXT) return new LongTextComplicationData.Builder(value, say).setTitle(label).setMonochromaticImage(image).setTapAction(open).setDisplayPolicy(policy).build();
        if (type == ComplicationType.SHORT_TEXT) {
            String v = it[0].length() <= 7 ? it[0] : it[0].substring(0, 6) + "…";
            return new ShortTextComplicationData.Builder(new PlainComplicationText.Builder(v).build(), say).setTitle(label).setMonochromaticImage(image).setTapAction(open).setDisplayPolicy(policy).build();
        }
        return new NoDataComplicationData();
    }

    @Override
    public void onComplicationRequest(ComplicationRequest request, ComplicationRequestListener listener) {
        if (WatchData.age(this) > 4 * 60_000L) WatchData.refresh(this);
        try {
            listener.onComplicationData(data(request.getComplicationType(), item(this, index(), request.getComplicationInstanceId()), true));
        } catch (Throwable t) {
            android.util.Log.w("CBComp", "request: " + t);
        }
    }

    @Override
    public ComplicationData getPreviewData(ComplicationType type) {
        String[] real = item(this, index(), -1);          // the owner's own element in the face editor, when there is one
        if (real != null) return data(type, real, false);
        String[][] demo = {{"12", "Done", "check"}, {"3", "Open", "list"}, {"62%", "Research", "chart"}, {"14:00", "Next", "clock"}};
        return data(type, demo[index() % demo.length], false);
    }

    /** A fresh view arrived: the faces showing these places draw them again. */
    static void changed(Context c) {
        for (Class<? extends Comp> k : ALL) {
            try {
                ComplicationDataSourceUpdateRequester.create(c.getApplicationContext(), new ComponentName(c, k)).requestUpdateAll();
            } catch (Throwable t) {
                android.util.Log.w("CBComp", "update: " + t);
            }
        }
    }

    public static class S1 extends Comp { int index() { return 0; } }
    public static class S2 extends Comp { int index() { return 1; } }
    public static class S3 extends Comp { int index() { return 2; } }
    public static class S4 extends Comp { int index() { return 3; } }
    /** "WitBox: choose an element": the owner picks what it shows when placing it (CompConfig); until then, the first one. */
    public static class Pick extends Comp { int index() { return 0; } }
}
