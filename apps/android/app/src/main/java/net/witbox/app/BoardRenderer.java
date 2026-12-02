package net.witbox.app;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.View;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.util.ArrayDeque;

/**
 * Turns a dashboard widget (a small web page a bot wrote) into a picture for the home screen:
 * a web view that is never shown loads the page at the size of the home-screen widget and is
 * drawn into a bitmap. One page at a time; main thread only.
 * A page written in the built-in UI language also says where its buttons are (window.__witHits), so the
 * picture can be made tappable: those places are handed back with it.
 */
final class BoardRenderer {
    private static final String TAG = "CBBoard";

    interface Done {
        /** @param hits a JSON array of {x,y,w,h,act,value}, x,y,w,h as fractions of the picture; "[]" when the page has none */
        void on(Bitmap bmp, String hits);
    }

    // the page gives its tappable places as fractions of the whole page; the picture shows only the top of a page
    // that is taller than the widget, so they are turned into fractions of what is seen
    private static final String HITS_JS = "(function(){try{if(typeof window.__witHits!=='function')return '[]';var a=JSON.parse(window.__witHits()),d=document.documentElement,"
            + "k=Math.max(d.scrollHeight,d.clientHeight)/Math.max(1,d.clientHeight);for(var i=0;i<a.length;i++){a[i].y*=k;a[i].h*=k}return JSON.stringify(a)}catch(e){return '[]'}})()";

    private static final class Job {
        String url;
        int w, h;       // the sheet the page is laid out on
        int outW, outH; // the picture that is handed back
        Done done;
    }

    private static final ArrayDeque<Job> QUEUE = new ArrayDeque<>();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static boolean busy;

    private BoardRenderer() {}

    /**
     * @param w,h     size of the picture, in pixels
     * @param minCss  the least width, in CSS pixels, the page is laid out at: a page made for a wide dashboard
     *                tile keeps its layout and is shown smaller instead of being cut
     */
    static void render(Context c, String url, int w, int h, int minCss, Done done) {
        Job j = new Job();
        j.url = url;
        j.outW = Math.max(80, w);
        j.outH = Math.max(60, h);
        float k = Math.max(1f, minCss * c.getResources().getDisplayMetrics().density / j.outW);
        j.w = Math.round(j.outW * k);
        j.h = Math.round(j.outH * k);
        j.done = done;
        QUEUE.add(j);
        next(c.getApplicationContext());
    }

    @SuppressLint("SetJavaScriptEnabled")
    private static void next(final Context c) {
        if (busy) return;
        final Job j = QUEUE.poll();
        if (j == null) return;
        busy = true;
        final WebView wv;
        try {
            wv = new WebView(c);
        } catch (Throwable t) { // no web view on this device right now (it is being updated, for instance)
            Log.w(TAG, "no web view: " + t);
            busy = false;
            j.done.on(null, "[]");
            MAIN.post(() -> next(c));
            return;
        }
        final boolean[] finished = {false};
        final Runnable[] end = new Runnable[1];
        final String[] hits = {"[]"};
        final Runnable draw = () -> {
            if (finished[0]) return;
            Bitmap bmp = null;
            try {
                bmp = Bitmap.createBitmap(j.w, j.h, Bitmap.Config.ARGB_8888);
                wv.draw(new Canvas(bmp));
                if (j.w > j.outW) { // back to the size of the home-screen widget
                    Bitmap small = Bitmap.createScaledBitmap(bmp, j.outW, Math.max(1, Math.round(j.h * (j.outW / (float) j.w))), true);
                    bmp.recycle();
                    bmp = small;
                }
            } catch (Throwable t) {
                Log.w(TAG, "draw: " + t);
                bmp = null;
            }
            final Bitmap out = bmp;
            finished[0] = true;
            j.done.on(out, out == null ? "[]" : hits[0]);
            end[0].run();
        };
        final Runnable snap = () -> { // first where the buttons are, in the layout that is about to be drawn
            if (finished[0]) return;
            try {
                wv.evaluateJavascript(HITS_JS, r -> {
                    try {
                        Object v = new org.json.JSONTokener(r).nextValue(); // the answer arrives as a quoted string
                        if (v instanceof String) hits[0] = (String) v;
                    } catch (Throwable ignored) {
                    }
                    draw.run();
                });
            } catch (Throwable t) {
                draw.run();
            }
        };
        end[0] = () -> {
            MAIN.removeCallbacksAndMessages(j);
            try {
                wv.stopLoading();
                wv.destroy();
            } catch (Throwable ignored) {
            }
            busy = false;
            MAIN.post(() -> next(c));
        };
        wv.setLayerType(View.LAYER_TYPE_SOFTWARE, null);
        wv.setBackgroundColor(0);
        wv.getSettings().setJavaScriptEnabled(true);
        wv.getSettings().setDomStorageEnabled(false);
        wv.getSettings().setAllowFileAccess(false);
        wv.getSettings().setAllowContentAccess(false);
        wv.setVerticalScrollBarEnabled(false);
        wv.setHorizontalScrollBarEnabled(false);
        wv.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                return true; // the page stays where it is
            }

            @Override
            public void onPageFinished(WebView v, String u) {
                // give the page's own script a moment to draw (charts, fetched numbers), then see whether it fits:
                // a page made for a wide dashboard tile is laid out on a larger sheet and shown scaled down
                MAIN.postAtTime(() -> {
                    if (finished[0]) return;
                    try {
                        wv.evaluateJavascript("(function(){var d=document.documentElement,b=document.body||d;return [Math.max(d.scrollWidth,b.scrollWidth),d.clientWidth,Math.max(d.scrollHeight,b.scrollHeight),d.clientHeight].join(',')})()", r -> {
                            float k = 1;
                            try {
                                String[] n = r.replace("\"", "").split(",");
                                float kw = Float.parseFloat(n[0]) / Math.max(1, Float.parseFloat(n[1])), kh = Float.parseFloat(n[2]) / Math.max(1, Float.parseFloat(n[3]));
                                k = Math.max(1, Math.max(Math.min(kw, 2.5f), Math.min(kh, 1.6f)));
                            } catch (Throwable ignored) {
                            }
                            if (k < 1.03f || finished[0]) {
                                snap.run();
                                return;
                            }
                            j.w = Math.round(j.w * k);
                            j.h = Math.round(j.h * k);
                            wv.measure(View.MeasureSpec.makeMeasureSpec(j.w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(j.h, View.MeasureSpec.EXACTLY));
                            wv.layout(0, 0, j.w, j.h);
                            MAIN.postAtTime(snap, j, android.os.SystemClock.uptimeMillis() + 700);
                        });
                    } catch (Throwable t) {
                        snap.run();
                    }
                }, j, android.os.SystemClock.uptimeMillis() + 1300);
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r != null && r.isForMainFrame() && !finished[0]) {
                    finished[0] = true;
                    j.done.on(null, "[]");
                    end[0].run();
                }
            }
        });
        wv.measure(View.MeasureSpec.makeMeasureSpec(j.w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(j.h, View.MeasureSpec.EXACTLY));
        wv.layout(0, 0, j.w, j.h);
        wv.loadUrl(j.url);
        MAIN.postAtTime(() -> {
            if (finished[0]) return;
            finished[0] = true;
            j.done.on(null, "[]");
            end[0].run();
        }, j, android.os.SystemClock.uptimeMillis() + 15000);
    }
}
