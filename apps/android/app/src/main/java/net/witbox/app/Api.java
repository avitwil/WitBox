package net.witbox.app;

import android.content.Context;

import org.json.JSONObject;

import java.io.IOException;
import java.util.concurrent.TimeUnit;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/**
 * Plain HTTP calls to the user's WitBox server for the parts of the app that are not the web
 * view: the home-screen widgets and the watch bridge. Blocking: call from a worker thread.
 */
final class Api {
    private static final MediaType JSON = MediaType.parse("application/json; charset=utf-8");
    private static OkHttpClient client;

    private Api() {}

    private static synchronized OkHttpClient client() {
        if (client == null) {
            client = new OkHttpClient.Builder()
                    .connectTimeout(12, TimeUnit.SECONDS)
                    .readTimeout(70, TimeUnit.SECONDS)
                    .writeTimeout(30, TimeUnit.SECONDS)
                    .build();
        }
        return client;
    }

    /** Worker thread: waits for the route (the built-in connection may have to come up first). */
    private static Request.Builder req(Context c, String path) throws IOException {
        if (!Prefs.hasServer(c)) throw new IOException("no server");
        Net.Route r = Net.route(c, 20_000);
        if (r == null) throw new IOException("unreachable");
        return auth(new Request.Builder().url(r.base + path), r)
                .header("User-Agent", "WitBoxApp/" + BuildConfig.VERSION_NAME + " (android)")
                .header("X-CB", "1");
    }

    /** The built-in connection's proxy wants its token from native callers; the direct route gets nothing extra. */
    static Request.Builder auth(Request.Builder b, Net.Route r) {
        if (r.token != null) b.header(net.witbox.net.NetNode.TOKEN_HEADER, r.token);
        return b;
    }

    private static byte[] run(Request r) throws IOException {
        Response got;
        try {
            got = client().newCall(r).execute();
        } catch (IOException e) {
            Net.invalidate(); // maybe the other way works now (Tailscale went off or on)
            throw e;
        }
        try (Response res = got) {
            byte[] body = res.body() == null ? new byte[0] : res.body().bytes();
            if (!res.isSuccessful()) {
                String msg = "HTTP " + res.code();
                try {
                    String e = new JSONObject(new String(body, "UTF-8")).optString("error");
                    if (!e.isEmpty()) msg = e;
                } catch (Throwable ignored) {
                }
                throw new IOException(msg);
            }
            return body;
        }
    }

    static JSONObject get(Context c, String path) throws Exception {
        return new JSONObject(new String(run(req(c, path).get().build()), "UTF-8"));
    }

    static JSONObject post(Context c, String path, JSONObject body) throws Exception {
        return new JSONObject(new String(run(req(c, path).post(RequestBody.create(body.toString(), JSON)).build()), "UTF-8"));
    }

    /** POST of a file (a recording for the server to write down). */
    static JSONObject postBytes(Context c, String path, byte[] body, String type) throws Exception {
        return new JSONObject(new String(run(req(c, path).post(RequestBody.create(body, MediaType.parse(type))).build()), "UTF-8"));
    }

    /** POST that returns the raw body (the server's speech audio). */
    static byte[] postRaw(Context c, String path, JSONObject body) throws Exception {
        return run(req(c, path).post(RequestBody.create(body.toString(), JSON)).build());
    }

    /**
     * Saves a file of the server (an absolute URL on it) to dest, reporting 0..100 as it comes. Redirects are
     * not followed, so the bytes come from the configured server itself.
     */
    static void download(Context c, String url, java.io.File dest, long size, Updater.Progress p) throws IOException {
        Net.Route route = Net.route(c, 20_000);
        if (route == null) throw new IOException("unreachable");
        if (!Prefs.sameOrigin(url, route.base)) throw new IOException("foreign url"); // the token goes nowhere else
        Request r = auth(new Request.Builder().url(url), route).header("User-Agent", "WitBoxApp/" + BuildConfig.VERSION_NAME + " (android)").header("X-CB", "1").build();
        try (Response res = client().newBuilder().followRedirects(false).followSslRedirects(false).build().newCall(r).execute()) {
            if (res.code() != 200 || res.body() == null) throw new IOException("HTTP " + res.code());
            long total = size > 0 ? size : res.body().contentLength(), got = 0;
            try (java.io.InputStream in = res.body().byteStream(); java.io.OutputStream out = new java.io.FileOutputStream(dest)) {
                byte[] buf = new byte[65536];
                for (int n; (n = in.read(buf)) > 0; ) {
                    out.write(buf, 0, n);
                    got += n;
                    if (got > 200L * 1024 * 1024) throw new IOException("too large");
                    if (p != null && total > 0) p.on((int) Math.min(100, got * 100 / total));
                }
            }
        }
    }

    /**
     * Sends a sentence to a bot and waits for the answer (the server keeps each poll open up to
     * 25 s). {@code onProgress} gets every intermediate frame; the final frame is returned.
     */
    interface Progress {
        /** @return false to stop waiting (the turn itself goes on; the answer lands in the chat). */
        boolean on(JSONObject frame);
    }

    static JSONObject ask(Context c, String botId, String text, boolean voice, String from, Progress onProgress) throws Exception {
        JSONObject b = new JSONObject().put("botId", botId).put("text", text).put("voice", voice).put("from", from);
        String id = post(c, "/api/mobile/ask", b).getString("id");
        long end = System.currentTimeMillis() + 15 * 60_000L;
        int errors = 0;
        while (System.currentTimeMillis() < end) {
            JSONObject r;
            try {
                r = get(c, "/api/mobile/reply?wait=25000&id=" + id);
                errors = 0;
            } catch (IOException e) {
                if (++errors > 5) throw e; // a short network drop must not lose the answer
                Thread.sleep(2000);
                continue;
            }
            if (r.optBoolean("done")) return r;
            if (onProgress != null && !onProgress.on(r)) return r;
        }
        return new JSONObject().put("done", true).put("error", "timeout");
    }
}
