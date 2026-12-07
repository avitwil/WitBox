package net.witbox.app;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

/** Native "server URL" screen. RESULT_OK when the URL was saved. */
public class ServerUrlActivity extends Activity {
    private EditText input, control;
    private android.widget.CheckBox watch;
    private String mode;
    private final TextView[] modeRows = new TextView[3];
    private static final String[] MODES = {Net.MODE_AUTO, Net.MODE_SYSTEM, Net.MODE_BUILTIN};

    private int dp(float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        final int bg = getColor(R.color.bg), accent = getColor(R.color.accent);

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(bg);
        scroll.setFillViewport(true);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER_HORIZONTAL);
        col.setPadding(dp(24), dp(32), dp(24), dp(24));
        scroll.addView(col, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams boxLp = new LinearLayout.LayoutParams(
                Math.min(dp(520), getResources().getDisplayMetrics().widthPixels - dp(48)),
                ViewGroup.LayoutParams.WRAP_CONTENT);
        col.addView(box, boxLp);

        TextView title = new TextView(this);
        title.setText(R.string.server_title);
        title.setTextColor(getColor(R.color.text));
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
        box.addView(title);

        TextView help = new TextView(this);
        help.setText(R.string.server_help);
        help.setTextColor(getColor(R.color.text_dim));
        help.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        help.setPadding(0, dp(8), 0, dp(20));
        box.addView(help);

        TextView label = new TextView(this);
        label.setText(R.string.server_label);
        label.setTextColor(getColor(R.color.text_dim));
        label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        box.addView(label);

        input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI
                | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        input.setImeOptions(EditorInfo.IME_ACTION_DONE);
        input.setTextColor(getColor(R.color.text));
        input.setHintTextColor(getColor(R.color.text_dim));
        input.setHint(R.string.server_hint);
        input.setTextDirection(View.TEXT_DIRECTION_LTR);
        input.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
        input.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        input.setText(Prefs.serverUrl(this));
        input.setSelection(input.getText().length());
        GradientDrawable inBg = new GradientDrawable();
        inBg.setColor(getColor(R.color.surface));
        inBg.setCornerRadius(dp(10));
        inBg.setStroke(dp(1), 0x33FFFFFF);
        input.setBackground(inBg);
        input.setPadding(dp(14), dp(12), dp(14), dp(12));
        LinearLayout.LayoutParams inLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        inLp.topMargin = dp(6);
        box.addView(input, inLp);
        input.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_DONE) {
                save();
                return true;
            }
            return false;
        });

        // How to reach the server: this phone's own Tailscale, or the built-in connection (see Net).
        mode = Net.mode(this);
        TextView modeLabel = new TextView(this);
        modeLabel.setText(R.string.net_mode_label);
        modeLabel.setTextColor(getColor(R.color.text_dim));
        modeLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        LinearLayout.LayoutParams mlLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        mlLp.topMargin = dp(18);
        box.addView(modeLabel, mlLp);
        final boolean available = Net.available(this);
        int[] names = {R.string.net_auto, R.string.net_system, R.string.net_builtin};
        int[] descs = {R.string.net_auto_desc, R.string.net_system_desc, R.string.net_builtin_desc};
        for (int i = 0; i < MODES.length; i++) {
            final String m = MODES[i];
            TextView row = modeRows[i] = new TextView(this);
            android.text.SpannableString t = new android.text.SpannableString(getString(names[i]) + "\n" + getString(descs[i]));
            int cut = getString(names[i]).length();
            t.setSpan(new android.text.style.RelativeSizeSpan(0.8f), cut, t.length(), 0);
            t.setSpan(new android.text.style.ForegroundColorSpan(getColor(R.color.text_dim)), cut, t.length(), 0);
            row.setText(t);
            row.setTextColor(getColor(R.color.text));
            row.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            row.setPadding(dp(14), dp(10), dp(14), dp(10));
            row.setEnabled(available || Net.MODE_SYSTEM.equals(m));
            row.setAlpha(row.isEnabled() ? 1f : 0.45f);
            row.setOnClickListener(v -> {
                mode = m;
                showMode();
            });
            LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rowLp.topMargin = dp(6);
            box.addView(row, rowLp);
        }
        if (!available) {
            mode = Net.MODE_SYSTEM;
            TextView none = new TextView(this);
            none.setText(R.string.net_unavailable);
            none.setTextColor(getColor(R.color.text_dim));
            none.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            none.setPadding(0, dp(6), 0, 0);
            box.addView(none);
        }
        showMode();

        // An own control server (Headscale) for the built-in connection: rare, so behind "Advanced".
        final TextView adv = new TextView(this);
        adv.setText(R.string.net_advanced);
        adv.setTextColor(getColor(R.color.text_dim));
        adv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        adv.setPadding(0, dp(12), 0, dp(4));
        final LinearLayout advBox = new LinearLayout(this);
        advBox.setOrientation(LinearLayout.VERTICAL);
        TextView cLabel = new TextView(this);
        cLabel.setText(R.string.net_control_label);
        cLabel.setTextColor(getColor(R.color.text_dim));
        cLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        advBox.addView(cLabel);
        control = new EditText(this);
        control.setSingleLine(true);
        control.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        control.setTextColor(getColor(R.color.text));
        control.setHintTextColor(getColor(R.color.text_dim));
        control.setHint(R.string.net_control_hint);
        control.setTextDirection(View.TEXT_DIRECTION_LTR);
        control.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
        control.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        control.setText(Net.controlUrl(this));
        GradientDrawable cBg = new GradientDrawable();
        cBg.setColor(getColor(R.color.surface));
        cBg.setCornerRadius(dp(10));
        cBg.setStroke(dp(1), 0x33FFFFFF);
        control.setBackground(cBg);
        control.setPadding(dp(14), dp(12), dp(14), dp(12));
        LinearLayout.LayoutParams ctlLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ctlLp.topMargin = dp(6);
        advBox.addView(control, ctlLp);
        advBox.setVisibility(Net.controlUrl(this).isEmpty() ? View.GONE : View.VISIBLE);
        adv.setOnClickListener(v -> advBox.setVisibility(advBox.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE));
        if (available) {
            box.addView(adv);
            box.addView(advBox);
        }

        // The watch app reaching the server by itself when this phone is away (it gets the address from here).
        watch = new android.widget.CheckBox(this);
        watch.setText(R.string.net_watch);
        watch.setTextColor(getColor(R.color.text));
        watch.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        watch.setButtonTintList(android.content.res.ColorStateList.valueOf(accent));
        watch.setChecked(Net.watchDirect(this));
        watch.setPadding(dp(6), dp(8), 0, dp(8));
        LinearLayout.LayoutParams wLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        wLp.topMargin = dp(10);
        box.addView(watch, wLp);

        Button save = button(getString(R.string.save), accent, Color.WHITE);
        save.setOnClickListener(v -> save());
        LinearLayout.LayoutParams bLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        bLp.topMargin = dp(20);
        box.addView(save, bLp);

        // There is no default server to go back to: this just empties the field.
        Button reset = button(getString(R.string.clear), getColor(R.color.surface), getColor(R.color.text));
        reset.setOnClickListener(v -> {
            input.setText("");
            input.setError(null);
            input.requestFocus();
        });
        LinearLayout.LayoutParams rLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rLp.topMargin = dp(10);
        box.addView(reset, rLp);

        if (Net.signedIn(this)) { // forget this phone's own device on the tailnet (the next use asks to sign in again)
            final Button out = button(getString(R.string.net_signout), getColor(R.color.surface), getColor(R.color.text));
            out.setOnClickListener(v -> {
                out.setEnabled(false);
                final android.content.Context app = getApplicationContext();
                new Thread(() -> {
                    Net.signOut(app);
                    runOnUiThread(() -> {
                        android.widget.Toast.makeText(app, R.string.net_signed_out, android.widget.Toast.LENGTH_LONG).show();
                        out.setVisibility(View.GONE);
                        NotifyService.restartSocket();
                        DeviceLink.restart();
                    });
                }, "cb-signout").start();
            });
            LinearLayout.LayoutParams oLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            oLp.topMargin = dp(10);
            box.addView(out, oLp);
        }

        Button cancel = button(getString(R.string.cancel), Color.TRANSPARENT, getColor(R.color.text_dim));
        cancel.setOnClickListener(v -> {
            setResult(RESULT_CANCELED);
            finish();
        });
        LinearLayout.LayoutParams cLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cLp.topMargin = dp(4);
        box.addView(cancel, cLp);

        TextView credit = new TextView(this);
        credit.setText(getString(R.string.credit, BuildConfig.VERSION_NAME));
        credit.setTextColor(getColor(R.color.text_dim));
        credit.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        credit.setGravity(Gravity.CENTER);
        credit.setAlpha(0.8f);
        LinearLayout.LayoutParams crLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        crLp.topMargin = dp(28);
        box.addView(credit, crLp);

        setContentView(scroll);

        // Edge-to-edge with explicit insets so nothing hides under the bars or the keyboard.
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        ViewCompat.setOnApplyWindowInsetsListener(scroll, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            return WindowInsetsCompat.CONSUMED;
        });
    }

    private Button button(String text, int bgColor, int textColor) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(textColor);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        GradientDrawable d = new GradientDrawable();
        d.setColor(bgColor);
        d.setCornerRadius(dp(10));
        b.setBackground(d);
        b.setStateListAnimator(null);
        b.setMinHeight(dp(48));
        return b;
    }

    /** The chosen connection mode gets the accent outline. */
    private void showMode() {
        for (int i = 0; i < MODES.length; i++) {
            GradientDrawable d = new GradientDrawable();
            d.setColor(getColor(R.color.surface));
            d.setCornerRadius(dp(10));
            d.setStroke(dp(MODES[i].equals(mode) ? 2 : 1), MODES[i].equals(mode) ? getColor(R.color.accent) : 0x33FFFFFF);
            modeRows[i].setBackground(d);
            modeRows[i].setSelected(MODES[i].equals(mode));
        }
    }

    /**
     * A plain http address that is not on the Tailscale network. On a tailnet address (100.64.0.0/10, a .ts.net name)
     * plain http is fine, the network itself encrypts; so is this device, and anything reached through the built-in
     * connection. Any other http address travels in the clear on whatever network the phone is on.
     */
    private boolean plainOutsideTailnet(String url) {
        try {
            okhttp3.HttpUrl u = okhttp3.HttpUrl.parse(url);
            if (u == null || u.isHttps() || Net.MODE_BUILTIN.equals(mode)) return false;
            String h = u.host();
            if (h.equals("localhost") || h.endsWith(".ts.net")) return false;
            if (h.matches("\\d{1,3}(\\.\\d{1,3}){3}")) {
                String[] p = h.split("\\.");
                int a = Integer.parseInt(p[0]), b = Integer.parseInt(p[1]);
                return !(a == 127 || (a == 100 && b >= 64 && b <= 127));
            }
            return !h.equals("::1");
        } catch (Throwable t) {
            return false;
        }
    }

    private void save() {
        final String url = Prefs.normalizeUrl(input.getText().toString());
        if (url == null) {
            input.setError(getString(R.string.invalid_url));
            return;
        }
        String ctl = control.getText().toString().trim();
        if (!ctl.isEmpty() && (ctl = Prefs.normalizeUrl(ctl)) == null) {
            control.setError(getString(R.string.invalid_url));
            return;
        }
        // said once for each such address: the owner may well mean it (a server on the home network)
        if (plainOutsideTailnet(url) && !url.equals(Prefs.sp(this).getString("http_ok", ""))) {
            new android.app.AlertDialog.Builder(this)
                    .setTitle(R.string.http_warn_title)
                    .setMessage(R.string.http_warn_body)
                    .setPositiveButton(R.string.http_warn_go, (d, w) -> {
                        Prefs.sp(this).edit().putString("http_ok", url).apply();
                        save();
                    })
                    .setNegativeButton(R.string.cancel, null)
                    .show();
            return;
        }
        boolean changed = !url.equals(Prefs.serverUrl(this)) || !mode.equals(Net.mode(this)) || !ctl.equals(Net.controlUrl(this));
        Prefs.setServerUrl(this, url);
        Net.setWatchDirect(this, watch.isChecked());
        if (changed) Net.configure(this, mode, ctl); // before the sockets restart: they ask Net for the route
        if (changed) {
            // Sockets must follow the new server (on first run they were not started yet).
            NotifyService.restartSocket();
            DeviceLink.restart();
        }
        NotifyService.start(this);
        DeviceLink.ensureStarted(this);
        setResult(RESULT_OK);
        finish();
    }
}
