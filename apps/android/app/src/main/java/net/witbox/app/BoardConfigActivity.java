package net.witbox.app;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.graphics.Typeface;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

/** Asks which of the dashboard widgets (built by the bots) a home-screen widget should show. */
public class BoardConfigActivity extends Activity {
    private int id;
    private LinearLayout list;
    private boolean he;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        id = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        setResult(RESULT_CANCELED, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id));
        if (id == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish();
            return;
        }
        he = Widgets.he(Widgets.cached(this));
        int p = Widgets.dp(this, 20);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(p, p * 2, p, p);
        root.setBackgroundColor(0xFF0B0B0C);
        root.setLayoutDirection(he ? View.LAYOUT_DIRECTION_RTL : View.LAYOUT_DIRECTION_LTR);
        root.setFitsSystemWindows(true);
        TextView h = text(Widgets.L(he, "מה להציג במסך הבית?", "What should the home screen show?"), 21, 0xFFF2F2F3, true);
        root.addView(h);
        TextView sub = text(Widgets.L(he, "אלה הווידג׳טים שהבוטים שלך בנו בדשבורד. כדי לקבל חדש, בקש מבוט: \"תבנה לי ווידג׳ט של…\"",
                "These are the widgets your bots built on the dashboard. For a new one, ask a bot: \"build me a widget of…\""), 14, 0xFFA3A3AB, false);
        sub.setPadding(0, Widgets.dp(this, 6), 0, Widgets.dp(this, 14));
        root.addView(sub);
        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        ScrollView sv = new ScrollView(this);
        sv.addView(list);
        root.addView(sv, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(root);
        fill(Widgets.cached(this), true);
        Widgets.IO.execute(() -> {
            JSONObject s = null;
            try {
                s = Api.get(this, "/api/mobile/summary");
                Widgets.sp(this).edit().putString("summary", s.toString()).apply();
            } catch (Throwable ignored) {
            }
            final JSONObject got = s;
            runOnUiThread(() -> fill(got == null ? Widgets.cached(this) : got, false));
        });
    }

    private TextView text(String s, float sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(color);
        t.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private void fill(JSONObject sum, boolean loading) {
        if (isFinishing()) return;
        list.removeAllViews();
        JSONArray a = sum == null ? null : sum.optJSONArray("widgets");
        if (a == null || a.length() == 0) {
            TextView t = text(loading ? Widgets.L(he, "טוען…", "Loading…")
                    : !Prefs.hasServer(this) ? Widgets.L(he, "קודם פתח את WitBox וחבר אותו לשרת שלך.", "First open WitBox and connect it to your server.")
                    : Widgets.L(he, "עדיין אין ווידג׳טים בדשבורד.", "There are no widgets on the dashboard yet."), 15, 0xFFA3A3AB, false);
            t.setGravity(Gravity.CENTER);
            t.setPadding(0, Widgets.dp(this, 40), 0, 0);
            list.addView(t);
            return;
        }
        for (int i = 0; i < a.length(); i++) {
            final JSONObject w = a.optJSONObject(i);
            if (w == null) continue;
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.VERTICAL);
            row.setBackgroundResource(R.drawable.widget_card);
            int p = Widgets.dp(this, 14);
            row.setPadding(p, p, p, p);
            row.addView(text(w.optString("title"), 16, 0xFFF2F2F3, true));
            row.addView(text(w.optString("bot"), 13, 0xFFD97757, false));
            row.setOnClickListener(v -> pick(w.optString("id")));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
            lp.bottomMargin = Widgets.dp(this, 8);
            list.addView(row, lp);
        }
    }

    private void pick(String wid) {
        Widgets.sp(this).edit().putString("board_" + id, wid).remove("board_key_" + id).apply();
        BoardWidget.file(this, id).delete();
        BoardWidget.draw(getApplicationContext(), AppWidgetManager.getInstance(this), id, Widgets.cached(this), true);
        setResult(RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id));
        finish();
    }
}
