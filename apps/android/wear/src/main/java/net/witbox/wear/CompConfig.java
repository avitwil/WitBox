package net.witbox.wear;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.wear.watchface.complications.datasource.ComplicationDataSourceUpdateRequester;

import java.util.List;

/**
 * "What goes here?" The watch opens this when the owner places a WitBox element on a watch face (any face): the
 * elements the bots keep on the watch and the dashboard widgets shown there, each with its icon, its name and what
 * it says now, and "Automatic" (the place follows what is set in WitBox). The choice belongs to that one place
 * (Comp.choose, by the place's id) and can be changed by placing the element again.
 */
public class CompConfig extends Activity {
    private static final String ID = "android.support.wearable.complications.EXTRA_CONFIG_COMPLICATION_ID",
            SOURCE = "android.support.wearable.complications.EXTRA_CONFIG_PROVIDER_COMPONENT";
    private int instance;

    private int dp(float v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setResult(RESULT_CANCELED);
        instance = getIntent().getIntExtra(ID, -1);
        if (instance < 0) {
            finish();
            return;
        }
        final boolean he = "he".equals(getSharedPreferences("wear", Context.MODE_PRIVATE).getString("lang", "he"));
        boolean round = getResources().getConfiguration().isScreenRound();
        int w = getResources().getDisplayMetrics().widthPixels, h = getResources().getDisplayMetrics().heightPixels;

        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(MainActivity.BG);
        sv.setVerticalScrollBarEnabled(false);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setLayoutDirection(he ? View.LAYOUT_DIRECTION_RTL : View.LAYOUT_DIRECTION_LTR);
        int side = round ? Math.round(w * 0.09f) : dp(8);
        col.setPadding(side, round ? Math.round(h * 0.13f) : dp(10), side, round ? Math.round(h * 0.25f) : dp(12));

        TextView title = new TextView(this);
        title.setText(he ? "מה להציג כאן?" : "What goes here?");
        title.setTextSize(14);
        title.setTextColor(MainActivity.DIM);
        title.setGravity(Gravity.CENTER);
        title.setPadding(0, 0, 0, dp(6));
        col.addView(title, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        String now = Comp.chosenId(this, instance);
        col.addView(row("auto", he ? "אוטומטי" : "Automatic", he ? "לפי ההגדרות" : "From Settings", "", now.isEmpty()));
        List<String[]> all = Comp.choices(WatchData.get(this));
        for (String[] x : all) col.addView(row(x[3], x[1], x[2], x[0], x[0].equals(now)));
        if (all.isEmpty()) {
            TextView none = new TextView(this);
            none.setText(WatchData.get(this) == null ? new S(he).dashWaiting() : new S(he).dashEmpty());
            none.setTextSize(12);
            none.setTextColor(MainActivity.DIM);
            none.setGravity(Gravity.CENTER);
            none.setPadding(dp(4), dp(8), dp(4), 0);
            col.addView(none);
        }
        sv.addView(col);
        setContentView(sv);
        sv.setFocusable(true);
        sv.setFocusableInTouchMode(true);
        sv.requestFocus();                 // the rotating bezel scrolls the list
        if (WatchData.age(this) > 60_000L) WatchData.refresh(this);
    }

    private View row(String icon, String name, String value, final String id, boolean current) {
        LinearLayout r = new LinearLayout(this);
        r.setOrientation(LinearLayout.HORIZONTAL);
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setPadding(dp(12), dp(8), dp(12), dp(8));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(MainActivity.SURFACE);
        bg.setCornerRadius(dp(22));
        if (current) bg.setStroke(dp(2), MainActivity.ACCENT);
        r.setBackground(bg);

        ImageView iv = new ImageView(this);
        iv.setImageResource(Comp.icon(icon));
        iv.setImageTintList(ColorStateList.valueOf(MainActivity.ACCENT));
        LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(dp(22), dp(22));
        ip.setMarginEnd(dp(10));
        r.addView(iv, ip);

        LinearLayout t = new LinearLayout(this);
        t.setOrientation(LinearLayout.VERTICAL);
        TextView n = new TextView(this);
        n.setText(name);
        n.setTextSize(14);
        n.setTextColor(MainActivity.TEXT);
        n.setSingleLine(true);
        n.setEllipsize(android.text.TextUtils.TruncateAt.END);
        n.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
        t.addView(n);
        if (value != null && !value.isEmpty()) {
            TextView v = new TextView(this);
            v.setText(value);
            v.setTextSize(12);
            v.setTextColor(MainActivity.DIM);
            v.setSingleLine(true);
            v.setEllipsize(android.text.TextUtils.TruncateAt.END);
            v.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
            t.addView(v);
        }
        r.addView(t, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));

        r.setOnClickListener(x -> {
            Comp.choose(this, instance, id);
            try {
                ComponentName source = getIntent().getParcelableExtra(SOURCE);
                if (source != null) ComplicationDataSourceUpdateRequester.create(getApplicationContext(), source).requestUpdate(instance);
            } catch (Throwable ignored) {
            }
            setResult(RESULT_OK);
            finish();
        });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(5);
        r.setLayoutParams(lp);
        return r;
    }
}
