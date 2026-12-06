package net.witbox.wear;

import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;

import androidx.wear.watchface.complications.data.ComplicationData;
import androidx.wear.watchface.complications.data.ComplicationType;
import androidx.wear.watchface.complications.data.LongTextComplicationData;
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
 * (Tiles.highlights). Drawn from the last view the phone sent; a request also asks for a fresh one.
 */
public abstract class Comp extends ComplicationDataSourceService {
    abstract int index();

    @SuppressWarnings("unchecked")
    static final Class<? extends Comp>[] ALL = new Class[]{S1.class, S2.class, S3.class, S4.class};

    /** {value, label} for the n-th place (0-based), or null. */
    static String[] item(Context c, int n) {
        JSONObject view = WatchData.get(c);
        if (view == null) return null;
        List<String[]> auto = Tiles.highlights(view);
        JSONObject face = view.optJSONObject("face");
        JSONArray items = face == null ? null : face.optJSONArray("items");
        if (items == null) return n < auto.size() ? auto.get(n) : null;
        int free = 0;                                   // a place the owner left open takes the next automatic one
        for (int i = 0; i <= n; i++) {
            JSONObject o = items.optJSONObject(i);
            if (o != null && !o.optString("value").isEmpty()) {
                if (i == n) return new String[]{o.optString("value"), o.optString("label")};
            } else if (i == n) return free < auto.size() ? auto.get(free) : null;
            else free++;
        }
        return null;
    }

    private ComplicationData data(ComplicationType type, String[] it, boolean tap) {
        if (it == null) return new NoDataComplicationData();
        PlainComplicationText value = new PlainComplicationText.Builder(it[0]).build(), label = new PlainComplicationText.Builder(it[1]).build();
        PlainComplicationText say = new PlainComplicationText.Builder(it[1] + ": " + it[0]).build();
        PendingIntent open = !tap ? null : PendingIntent.getActivity(this, 40, new Intent(this, MainActivity.class).putExtra("dash", true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        if (type == ComplicationType.LONG_TEXT) return new LongTextComplicationData.Builder(value, say).setTitle(label).setTapAction(open).build();
        if (type == ComplicationType.SHORT_TEXT) {
            String v = it[0].length() <= 7 ? it[0] : it[0].substring(0, 6) + "…";
            return new ShortTextComplicationData.Builder(new PlainComplicationText.Builder(v).build(), say).setTitle(label).setTapAction(open).build();
        }
        return new NoDataComplicationData();
    }

    @Override
    public void onComplicationRequest(ComplicationRequest request, ComplicationRequestListener listener) {
        if (WatchData.age(this) > 4 * 60_000L) WatchData.refresh(this);
        try {
            listener.onComplicationData(data(request.getComplicationType(), item(this, index()), true));
        } catch (Throwable t) {
            android.util.Log.w("CBComp", "request: " + t);
        }
    }

    @Override
    public ComplicationData getPreviewData(ComplicationType type) {
        String[][] demo = {{"12", "Done"}, {"3", "Open"}, {"62%", "Research"}, {"14:00", "Next"}};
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
}
