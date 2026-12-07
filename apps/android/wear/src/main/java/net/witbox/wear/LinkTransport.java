package net.witbox.wear;

import android.content.Context;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;

/**
 * The watch's link as the app uses it: the phone (DataLayerTransport), exactly as before — and, only when a
 * message could not be handed to the phone at all, the same request sent by the watch itself (DirectTransport),
 * if the owner switched that on in the phone app and signed the watch in.
 */
final class LinkTransport implements Transport, Transport.Listener {
    private final Context ctx;
    private final DataLayerTransport phone;
    private final DirectTransport direct;
    private Listener ui;
    // what was last sent, to send it again the other way
    private String askReq, askBot, askText, sayReq, sayText, stopBot, hearReq, hearLang;
    private byte[] hearWav;
    boolean signInOnStart;   // debug builds: there is no phone whose answer would start the sign-in
    // Which way the watch is connected now: "" not known yet, "phone", or "direct" (by itself: Wi-Fi or mobile data,
    // DirectTransport says which). The order of preference is phone, Wi-Fi, mobile data; each step and each change is
    // shown on the screen (Listener.onLink). While the watch is on its own, the phone is tried again every so often.
    private String link = "";
    private boolean probing, front;
    private final android.os.Handler h = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable probe = new Runnable() {
        @Override
        public void run() {
            if (ui == null || !front || !"direct".equals(link)) return;
            probing = true;
            phone.requestSummary();
            h.postDelayed(this, PROBE_MS);
        }
    };
    private static final long PROBE_MS = 20_000;

    private void viaPhone() {
        h.removeCallbacks(probe);
        probing = false;
        if ("phone".equals(link)) return;
        boolean was = "direct".equals(link);
        link = "phone";
        if (was) direct.rest();
        if (ui != null) ui.onLink("phone");
    }

    LinkTransport(Context c) {
        ctx = c.getApplicationContext();
        phone = new DataLayerTransport(c);
        direct = new DirectTransport(c);
    }

    @Override
    public void start(Listener l) {
        ui = l;
        phone.start(this);
        direct.start(l, st -> { // the watch's sign-in link and the steps of connecting: the phone shows them
            phone.send(PATH_LOGIN, st.toString().getBytes(StandardCharsets.UTF_8));
        });
        if (signInOnStart) direct.signInIfNeeded();
    }

    @Override
    public void stop() {
        ui = null;
        h.removeCallbacksAndMessages(null);
        phone.stop();
        direct.stop();
    }

    @Override
    public void foreground() {
        front = true;
        direct.foreground();
        h.removeCallbacks(probe);
        if ("direct".equals(link)) h.postDelayed(probe, PROBE_MS);
    }

    @Override
    public void background() {
        front = false;
        h.removeCallbacks(probe);
        direct.background();
    }

    @Override
    public void requestSummary() {
        probing = false;
        if (link.isEmpty() && ui != null) ui.onLink("try-phone");
        phone.requestSummary();
    }

    @Override
    public void ask(String req, String botId, String text) {
        askReq = req;
        askBot = botId;
        askText = text;
        phone.ask(req, botId, text);
    }

    @Override
    public void stopBot(String botId) {
        stopBot = botId;
        phone.stopBot(botId);
    }

    @Override
    public void say(String req, String text) {
        sayReq = req;
        sayText = text;
        phone.say(req, text);
    }

    @Override
    public void hear(String req, byte[] wav, String lang) {
        hearReq = req;
        hearWav = wav;
        hearLang = lang;
        phone.hear(req, wav, lang);
    }

    @Override
    public void requestUpdate() {
        phone.requestUpdate(); // through the phone; when it is out of reach, the watch asks the server itself (onSendFailed)
    }

    @Override
    public void connectDirect() {
        phone.connectDirect();
    }

    // ---- from the phone ----

    @Override
    public void onSummary(JSONObject sum) {
        // The phone is in reach. It also says whether the watch may connect by itself, and where to.
        DirectTransport.configure(ctx, sum.optJSONObject("direct"));
        direct.signInIfNeeded();
        if (sum.optString("error").isEmpty() || sum.optJSONArray("bots") != null && sum.optJSONArray("bots").length() > 0) viaPhone();
        if (ui != null) ui.onSummary(sum);
    }

    @Override
    public void onSendFailed(String path, String req) {
        if (ui == null) return;
        if (PATH_SUMMARY.equals(path) && probing) {   // only asking whether the phone is back: it is not
            probing = false;
            return;
        }
        if (direct.usable()) {
            if (!"direct".equals(link)) {
                link = "direct";
                h.removeCallbacks(probe);
                if (front) h.postDelayed(probe, PROBE_MS);
            }
            if (PATH_SUMMARY.equals(path)) {
                ui.onLink("direct");
                direct.requestSummary();
                return;
            }
            if (PATH_ASK.equals(path) && req != null && req.equals(askReq)) {
                direct.ask(askReq, askBot, askText);
                return;
            }
            if (PATH_SAY.equals(path) && req != null && req.equals(sayReq)) {
                direct.say(sayReq, sayText);
                return;
            }
            if (PATH_HEAR.equals(path)) {
                if (req == null || !req.equals(hearReq) || hearWav == null) return;   // every lost part reports: once is enough
                byte[] wav = hearWav;
                hearWav = null;
                direct.hear(hearReq, wav, hearLang);
                return;
            }
            if (Update.PATH_UPDATE.equals(path)) {
                direct.requestUpdate();
                return;
            }
            if (PATH_STOP.equals(path) && stopBot != null) {
                direct.stopBot(stopBot);
                return;
            }
        }
        ui.onSendFailed(path, req);
    }

    @Override
    public void onReply(JSONObject frame) {
        viaPhone();   // an answer that came through the phone
        if (ui != null) ui.onReply(frame);
    }

    @Override
    public void onVoice(String req, java.io.File audio) {
        if (ui != null) ui.onVoice(req, audio);
    }

    @Override
    public void onUpdate(JSONObject state) {
        if (ui != null) ui.onUpdate(state);
    }

    @Override
    public void onVoiceFailed(String req) {
        if (ui != null) ui.onVoiceFailed(req);
    }

    /** "Connect the watch" on the phone: take the address it sent and bring the watch's own connection up now. */
    @Override
    public void onDirect(JSONObject cfg) {
        JSONObject d = cfg == null ? null : cfg.optJSONObject("direct");
        DirectTransport.configure(ctx, d);
        direct.connectNow(d != null);
    }

    @Override
    public void onHeard(String req, String text, String error) {
        hearWav = null;
        if (ui != null) ui.onHeard(req, text, error);
    }
}
