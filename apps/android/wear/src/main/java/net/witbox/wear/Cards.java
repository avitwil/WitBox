package net.witbox.wear;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * What a bot showed besides its words (a number, a few rows, a small chart, buttons), drawn for a small round
 * screen under the answer. The server turns the bot's UI block into a short flat list (server/witui.mjs, watchCards):
 *   {t:"title",text,sub} {t:"stat",value,label,delta} {t:"kv",k,v} {t:"progress",value 0-100,label,text}
 *   {t:"item",text,sub,value,done} {t:"note",text,tone} {t:"bars",values:[..],label} {t:"button",label,say}
 * Rows follow the language of the UI (right to left in Hebrew); numbers always read left to right.
 */
final class Cards {
    static final int GOOD = 0xFF57B894, BAD = 0xFFE5686B, WARN = 0xFFE5B454, INFO = 0xFF6FA8DC;
    private static final int TEXT = MainActivity.TEXT, DIM = MainActivity.DIM, ACCENT = MainActivity.ACCENT,
            SURFACE = MainActivity.SURFACE, SURFACE_HI = MainActivity.SURFACE_HI;
    private static final int MAX = 14, MAX_BUTTONS = 3;

    interface Say {
        /** A button was tapped: its words go to the bot as if they were spoken. */
        void say(String text);
    }

    private Cards() {}

    static void fill(LinearLayout box, JSONArray cards, boolean he, Say say) {
        Context c = box.getContext();
        int buttons = 0;
        for (int i = 0; cards != null && i < cards.length() && i < MAX; i++) {
            JSONObject o = cards.optJSONObject(i);
            if (o == null) continue;
            View v = null;
            int gap = 10;
            switch (MainActivity.str(o, "t")) {
                case "title": v = title(c, o); gap = 12; break;
                case "stat": v = stat(c, o); gap = 12; break;
                case "kv": v = kv(c, o); gap = 7; break;
                case "progress": v = progress(c, o, he); break;
                case "item": v = item(c, o); gap = 8; break;
                case "note": v = note(c, o); break;
                case "bars": v = bars(c, o); gap = 12; break;
                case "button": if (buttons++ < MAX_BUTTONS) v = button(c, o, say); gap = buttons == 1 ? 14 : 6; break;
                default: break;
            }
            if (v == null) continue;
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.topMargin = dp(c, box.getChildCount() == 0 ? 2 : gap);
            box.addView(v, lp);
        }
    }

    // ---------------------------------------------------------------- the cards

    private static View title(Context c, JSONObject o) {
        String t = MainActivity.str(o, "text"), sub = MainActivity.str(o, "sub");
        if (t.isEmpty()) return null;
        LinearLayout col = col(c);
        TextView a = text(c, t, 15, TEXT, View.TEXT_ALIGNMENT_CENTER);
        a.setTypeface(Typeface.DEFAULT_BOLD);
        a.setMaxLines(2);
        a.setEllipsize(TextUtils.TruncateAt.END);
        col.addView(a, wide());
        if (!sub.isEmpty()) {
            TextView b = text(c, sub, 12, DIM, View.TEXT_ALIGNMENT_CENTER);
            b.setMaxLines(2);
            b.setPadding(0, dp(c, 1), 0, 0);
            col.addView(b, wide());
        }
        return col;
    }

    /** One big number with what it is under it, and how it moved. */
    private static View stat(Context c, JSONObject o) {
        String value = MainActivity.str(o, "value"), label = MainActivity.str(o, "label"), delta = MainActivity.str(o, "delta").trim();
        if (value.isEmpty() && label.isEmpty()) return null;
        LinearLayout col = col(c);
        TextView v = text(c, value, value.length() <= 6 ? 38 : value.length() <= 9 ? 30 : 22, TEXT, View.TEXT_ALIGNMENT_CENTER);
        v.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        v.setMaxLines(2);
        col.addView(v, wide());
        if (!label.isEmpty()) {
            TextView l = text(c, label, 12, DIM, View.TEXT_ALIGNMENT_CENTER);
            l.setMaxLines(2);
            col.addView(l, wide());
        }
        if (!delta.isEmpty()) {
            boolean down = delta.matches("^[-−▼↓].*"), up = !down && (delta.matches("^[+▲↑].*") || number(delta) > 0);
            if (!down && number(delta) < 0) down = true;
            TextView d = text(c, (up ? "▲ " : down ? "▼ " : "") + delta.replaceFirst("^[+\\-−▲▼↑↓]\\s*", ""), 13, up ? GOOD : down ? BAD : DIM, View.TEXT_ALIGNMENT_CENTER);
            d.setTextDirection(View.TEXT_DIRECTION_LTR);
            d.setPadding(0, dp(c, 3), 0, 0);
            col.addView(d, wide());
        }
        return col;
    }

    private static View kv(Context c, JSONObject o) {
        String k = MainActivity.str(o, "k"), val = MainActivity.str(o, "v");
        if (k.isEmpty() && val.isEmpty()) return null;
        LinearLayout row = row(c);
        TextView a = text(c, k, 13, DIM, View.TEXT_ALIGNMENT_VIEW_START);
        a.setMaxLines(2);
        a.setEllipsize(TextUtils.TruncateAt.END);
        row.addView(a, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        TextView b = text(c, val, 14, TEXT, View.TEXT_ALIGNMENT_VIEW_END);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setMaxLines(2);
        b.setMaxWidth(Math.round(c.getResources().getDisplayMetrics().widthPixels * 0.42f));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMarginStart(dp(c, 8));
        row.addView(b, lp);
        return row;
    }

    private static View progress(Context c, JSONObject o, boolean he) {
        int pct = Math.max(0, Math.min(100, o.optInt("value", 0)));
        String label = MainActivity.str(o, "label"), txt = MainActivity.str(o, "text");
        LinearLayout col = col(c);
        LinearLayout row = row(c);
        TextView a = text(c, label, 13, TEXT, View.TEXT_ALIGNMENT_VIEW_START);
        a.setMaxLines(3);
        row.addView(a, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        TextView b = text(c, txt.isEmpty() ? pct + "%" : txt, 13, DIM, View.TEXT_ALIGNMENT_VIEW_END);
        b.setTextDirection(View.TEXT_DIRECTION_LTR);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMarginStart(dp(c, 8));
        row.addView(b, lp);
        col.addView(row, wide());
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(c, 6));
        blp.topMargin = dp(c, 5);
        col.addView(new Bar(c, pct / 100f, he), blp);
        return col;
    }

    /** A line of a list: a mark (ticked when done), the words, and a value at the far side. */
    private static View item(Context c, JSONObject o) {
        String t = MainActivity.str(o, "text"), sub = MainActivity.str(o, "sub"), val = MainActivity.str(o, "value");
        if (t.isEmpty()) return null;
        boolean done = o.optBoolean("done");
        LinearLayout row = row(c);
        row.setGravity(Gravity.TOP);
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(dp(c, 16), dp(c, 16));
        mlp.topMargin = dp(c, 1);
        row.addView(new Mark(c, done), mlp);
        // the words and the value share the first line; what is under them gets the whole width
        LinearLayout col = col(c), top = row(c);
        top.setGravity(Gravity.TOP);
        TextView a = text(c, t, 14, done ? DIM : TEXT, View.TEXT_ALIGNMENT_VIEW_START);
        a.setMaxLines(3);
        a.setEllipsize(TextUtils.TruncateAt.END);
        top.addView(a, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        if (!val.isEmpty()) {
            TextView v = text(c, val, 13, DIM, View.TEXT_ALIGNMENT_VIEW_END);
            v.setMaxLines(1);
            v.setMaxWidth(Math.round(c.getResources().getDisplayMetrics().widthPixels * 0.3f));
            LinearLayout.LayoutParams vlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            vlp.setMarginStart(dp(c, 6));
            top.addView(v, vlp);
        }
        col.addView(top, wide());
        if (!sub.isEmpty()) {
            TextView b = text(c, sub, 12, DIM, View.TEXT_ALIGNMENT_VIEW_START);
            b.setMaxLines(2);
            b.setPadding(0, dp(c, 1), 0, 0);
            col.addView(b, wide());
        }
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1);
        clp.setMarginStart(dp(c, 7));
        row.addView(col, clp);
        return row;
    }

    /** A remark on a quiet surface; the stripe at its start says what kind (fine, careful, wrong). */
    private static View note(Context c, JSONObject o) {
        String t = MainActivity.str(o, "text");
        if (t.isEmpty()) return null;
        LinearLayout row = row(c);
        row.setGravity(Gravity.TOP);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(SURFACE);
        bg.setCornerRadius(dp(c, 12));
        row.setBackground(bg);
        row.setPadding(dp(c, 8), dp(c, 8), dp(c, 10), dp(c, 8));
        View stripe = new View(c);
        GradientDrawable sd = new GradientDrawable();
        sd.setColor(tone(MainActivity.str(o, "tone")));
        sd.setCornerRadius(dp(c, 2));
        stripe.setBackground(sd);
        row.addView(stripe, new LinearLayout.LayoutParams(dp(c, 3), ViewGroup.LayoutParams.MATCH_PARENT));
        TextView a = text(c, t, 13, TEXT, View.TEXT_ALIGNMENT_VIEW_START);
        a.setLineSpacing(dp(c, 1), 1f);
        a.setMaxLines(6);
        a.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1);
        lp.setMarginStart(dp(c, 8));
        row.addView(a, lp);
        return row;
    }

    private static View bars(Context c, JSONObject o) {
        JSONArray a = o.optJSONArray("values");
        if (a == null || a.length() < 2) return null;
        int n = Math.min(7, a.length());
        float[] vals = new float[n];
        for (int i = 0; i < n; i++) vals[i] = (float) a.optDouble(a.length() - n + i, 0); // the latest ones
        LinearLayout col = col(c);
        col.addView(new Bars(c, vals), new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(c, 44)));
        String label = MainActivity.str(o, "label");
        if (!label.isEmpty()) {
            TextView l = text(c, label, 12, DIM, View.TEXT_ALIGNMENT_CENTER);
            l.setMaxLines(1);
            l.setEllipsize(TextUtils.TruncateAt.END);
            l.setPadding(0, dp(c, 4), 0, 0);
            col.addView(l, wide());
        }
        return col;
    }

    private static View button(Context c, JSONObject o, Say say) {
        final String label = MainActivity.str(o, "label"), words = MainActivity.str(o, "say").trim();
        if (label.isEmpty() || words.isEmpty()) return null;
        TextView b = text(c, label, 14, ACCENT, View.TEXT_ALIGNMENT_CENTER);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setGravity(Gravity.CENTER);
        b.setMaxLines(2);
        b.setEllipsize(TextUtils.TruncateAt.END);
        b.setMinHeight(dp(c, 48));
        b.setMinimumHeight(dp(c, 48));
        b.setPadding(dp(c, 14), dp(c, 6), dp(c, 14), dp(c, 6));
        GradientDrawable g = new GradientDrawable(), mask = new GradientDrawable();
        g.setColor(0xFF2A211D);
        g.setCornerRadius(dp(c, 24));
        mask.setColor(0xFFFFFFFF);
        mask.setCornerRadius(dp(c, 24));
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(0x40FFFFFF), g, mask));
        b.setContentDescription(label);
        b.setOnClickListener(v -> say.say(words));
        return b;
    }

    // ---------------------------------------------------------------- small drawn pieces

    /** A thin track filled from the start side. */
    private static final class Bar extends View {
        private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final float part;
        private final boolean rtl;

        Bar(Context c, float part, boolean rtl) {
            super(c);
            this.part = part;
            this.rtl = rtl;
        }

        @Override
        protected void onDraw(Canvas cv) {
            float w = getWidth(), h = getHeight(), r = h / 2, f = Math.max(part > 0 ? h : 0, w * part);
            p.setColor(SURFACE_HI);
            cv.drawRoundRect(0, 0, w, h, r, r, p);
            p.setColor(ACCENT);
            if (rtl) cv.drawRoundRect(w - f, 0, w, h, r, r, p);
            else cv.drawRoundRect(0, 0, f, h, r, r, p);
        }
    }

    /** A few bars of a small chart, oldest on the left as on every chart; the latest one stands out. */
    private static final class Bars extends View {
        private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final float[] vals;

        Bars(Context c, float[] vals) {
            super(c);
            this.vals = vals;
        }

        @Override
        protected void onDraw(Canvas cv) {
            float max = 0;
            for (float v : vals) max = Math.max(max, v);
            if (max <= 0) max = 1;
            int n = vals.length;
            float w = getWidth(), h = getHeight(), gap = w * 0.06f, bw = Math.min((w - gap * (n - 1)) / n, h * 0.5f);
            float x = (w - (bw * n + gap * (n - 1))) / 2, r = Math.min(bw / 2, h * 0.09f);
            for (int i = 0; i < n; i++) {
                float bh = Math.max(r * 2, h * Math.max(0, vals[i]) / max);
                p.setColor(i == n - 1 ? ACCENT : 0xFF4A4A52);
                cv.drawRoundRect(x, h - bh, x + bw, h, r, r, p);
                x += bw + gap;
            }
        }
    }

    /** The mark before a line of a list: a tick in a green disc when it is done, an empty ring when not. */
    private static final class Mark extends View {
        private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final boolean done;

        Mark(Context c, boolean done) {
            super(c);
            this.done = done;
        }

        @Override
        protected void onDraw(Canvas cv) {
            float s = Math.min(getWidth(), getHeight()), cx = getWidth() / 2f, cy = getHeight() / 2f;
            if (!done) {
                p.setStyle(Paint.Style.STROKE);
                p.setStrokeWidth(s * 0.1f);
                p.setColor(0xFF5C5C64);
                cv.drawCircle(cx, cy, s * 0.36f, p);
                return;
            }
            p.setStyle(Paint.Style.FILL);
            p.setColor(GOOD);
            cv.drawCircle(cx, cy, s * 0.46f, p);
            p.setStyle(Paint.Style.STROKE);
            p.setStrokeWidth(s * 0.12f);
            p.setStrokeCap(Paint.Cap.ROUND);
            p.setStrokeJoin(Paint.Join.ROUND);
            p.setColor(0xFF0B0B0C);
            Path k = new Path();
            k.moveTo(cx - s * 0.2f, cy + s * 0.02f);
            k.lineTo(cx - s * 0.05f, cy + s * 0.17f);
            k.lineTo(cx + s * 0.22f, cy - s * 0.14f);
            cv.drawPath(k, p);
        }
    }

    // ---------------------------------------------------------------- helpers

    private static int tone(String t) {
        switch (t == null ? "" : t.toLowerCase(java.util.Locale.ROOT)) {
            case "ok": case "good": case "success": case "green": case "up": case "done": return GOOD;
            case "warn": case "warning": case "amber": case "yellow": return WARN;
            case "bad": case "error": case "danger": case "red": case "down": return BAD;
            case "info": case "blue": return INFO;
            case "muted": case "gray": case "grey": return 0xFF5C5C64;
            default: return ACCENT;
        }
    }

    /** The number a text starts with ("-3.5%" is -3.5), or 0. */
    private static float number(String t) {
        try {
            java.util.regex.Matcher m = java.util.regex.Pattern.compile("[-+−]?\\d+(?:[.,]\\d+)?").matcher(t);
            return m.find() ? Float.parseFloat(m.group().replace('−', '-').replace(',', '.')) : 0;
        } catch (Throwable e) {
            return 0;
        }
    }

    /** Text that holds Hebrew or Arabic reads right to left; numbers, units and Latin words left to right. */
    private static boolean rtl(String t) {
        for (int i = 0; i < t.length(); i++) {
            char ch = t.charAt(i);
            if (ch >= 0x0590 && ch <= 0x08FF) return true;
        }
        return false;
    }

    /** @param align where the text sits in its row (start and end follow the language of the UI, whatever the text itself is) */
    private static TextView text(Context c, String t, int sp, int color, int align) {
        TextView v = new TextView(c);
        v.setText(t);
        v.setTextSize(sp);
        v.setTextColor(color);
        v.setIncludeFontPadding(false);
        v.setTextDirection(rtl(t) ? View.TEXT_DIRECTION_RTL : View.TEXT_DIRECTION_LTR);
        v.setTextAlignment(align);
        return v;
    }

    private static LinearLayout col(Context c) {
        LinearLayout l = new LinearLayout(c);
        l.setOrientation(LinearLayout.VERTICAL);
        return l;
    }

    private static LinearLayout row(Context c) {
        LinearLayout l = new LinearLayout(c);
        l.setOrientation(LinearLayout.HORIZONTAL);
        l.setGravity(Gravity.CENTER_VERTICAL);
        return l;
    }

    private static LinearLayout.LayoutParams wide() {
        return new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    private static int dp(Context c, float v) {
        return Math.round(v * c.getResources().getDisplayMetrics().density);
    }
}
