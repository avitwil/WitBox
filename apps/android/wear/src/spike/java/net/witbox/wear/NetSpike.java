package net.witbox.wear;

import android.app.Activity;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.widget.TextView;

import net.witbox.net.NetNode;

import java.io.File;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Spike (never shipped): does the built-in connection run inside a Wear OS app, and what does it cost?
 *   adb shell am start -n net.witbox.app/net.witbox.wear.NetSpike --es target http://witbox.example --es control http://127.0.0.1:18480
 * Logs (tag WitBoxSpike) the time from start to each state and then fetches /api/mobile/summary through the
 * node, the call the phone's WearBridge makes for the watch today.
 */
public class NetSpike extends Activity {
    private static final String TAG = "WitBoxSpike";

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        final TextView tv = new TextView(this);
        tv.setPadding(40, 60, 40, 40);
        setContentView(tv);
        final String target = getIntent().getStringExtra("target"), control = getIntent().getStringExtra("control");
        final long t0 = SystemClock.elapsedRealtime();
        final boolean[] fetched = {false};
        final String[] last = {""};
        NetNode.setListener(st -> {
            long ms = SystemClock.elapsedRealtime() - t0;
            String line = st.optString("state") + (st.optBoolean("reachable") ? "+reachable" : "") + (st.optString("authUrl").isEmpty() ? "" : " auth=" + st.optString("authUrl"))
                    + (st.optString("targetError").isEmpty() ? "" : " err=" + st.optString("targetError"));
            if (!line.equals(last[0])) Log.i(TAG, ms + " ms: " + (last[0] = line));
            runOnUiThread(() -> tv.setText(ms + " ms\n" + st.optString("state") + (st.optBoolean("reachable") ? "\nreachable" : "")));
            if ("running".equals(st.optString("state")) && st.optBoolean("reachable") && !fetched[0]) {
                fetched[0] = true;
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL("http://" + st.optString("addr") + "/api/mobile/summary").openConnection();
                    c.setRequestProperty(NetNode.TOKEN_HEADER, NetNode.token());
                    c.setRequestProperty("X-CB", "1");
                    int code = c.getResponseCode(), n = 0;
                    try (InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream()) {
                        byte[] buf = new byte[8192];
                        for (int r; in != null && (r = in.read(buf)) > 0; ) n += r;
                    }
                    Log.i(TAG, (SystemClock.elapsedRealtime() - t0) + " ms: GET /api/mobile/summary -> " + code + ", " + n + " bytes");
                } catch (Throwable t) {
                    Log.w(TAG, "summary: " + t);
                }
            }
        });
        new Thread(() -> {
            Log.i(TAG, "library present: " + NetNode.available(this));
            String err = NetNode.start(this, new File(getNoBackupFilesDir(), "net"), "witbox-watch-spike", control, target);
            Log.i(TAG, (SystemClock.elapsedRealtime() - t0) + " ms: start returned " + (err == null ? "ok" : err));
        }).start();
    }
}
