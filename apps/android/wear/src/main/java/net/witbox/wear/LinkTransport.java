package net.witbox.wear;

import android.content.Context;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;

/**
 * The watch's link as the app uses it. While the app is in use the watch talks to the server by itself
 * (DirectTransport: its own connection to the owner's Tailscale network, over Wi-Fi and, when there is none, over
 * mobile data), which is quicker than passing every message through the phone. The phone app (DataLayerTransport)
 * sets that connection up (the server's address, the sign-in), and stands in for it when it is not set up or the
 * server cannot be reached that way.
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
    // The watch's own connection could not reach the server: until the next look (requestSummary) the phone stands in.
    private boolean viaPhone;
    private boolean saidPhone;

    LinkTransport(Context c) {
        ctx = c.getApplicationContext();
        phone = new DataLayerTransport(c);
        direct = new DirectTransport(c);
    }

    /** By itself now? (Set up and signed in, and not found unreachable at the last look.) */
    private boolean own() {
        return direct.usable() && !viaPhone;
    }

    /** What the watch's own connection reports: passed on, except "the server cannot be reached", which hands over to the phone. */
    private final Listener fromDirect = new Listener() {
        @Override
        public void onSummary(JSONObject sum) {
            if (ui == null) return;
            if ("direct".equals(sum.optString("error"))) {
                viaPhone = true;
                saidPhone = false;
                ui.onLink("try-phone");
                phone.requestSummary();
                return;
            }
            ui.onSummary(sum);
        }

        @Override
        public void onReply(JSONObject frame) {
            if (ui != null) ui.onReply(frame);
        }

        @Override
        public void onSendFailed(String path, String req) {
            if (ui != null) ui.onSendFailed(path, req);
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

        @Override
        public void onHeard(String req, String text, String error) {
            if (ui != null) ui.onHeard(req, text, error);
        }

        @Override
        public void onHistory(String botId, JSONObject page) {
            if (ui != null) ui.onHistory(botId, page);
        }

        @Override
        public void onLink(String how) {
            if (ui != null) ui.onLink(how);
        }
    };

    @Override
    public void start(Listener l) {
        ui = l;
        phone.start(this);
        direct.start(fromDirect, st -> { // the watch's sign-in link and the steps of connecting: the phone shows them
            phone.send(PATH_LOGIN, st.toString().getBytes(StandardCharsets.UTF_8));
        });
        if (signInOnStart) direct.signInIfNeeded();
    }

    @Override
    public void stop() {
        ui = null;
        phone.stop();
        direct.stop();
    }

    @Override
    public void foreground() {
        direct.foreground();
    }

    @Override
    public void background() {
        direct.background();
    }

    @Override
    public void requestSummary() {
        viaPhone = false;                       // every look starts with the watch's own connection
        if (direct.usable()) {
            if (ui != null) ui.onLink("direct");
            direct.requestSummary();
            phone.requestSummary();             // quietly: the phone's answer carries the connection's settings (onSummary)
        } else {
            if (ui != null) ui.onLink("try-phone");
            phone.requestSummary();
        }
    }

    @Override
    public void history(String botId, long before) {
        if (own()) direct.history(botId, before);
        else phone.history(botId, before);
    }

    @Override
    public void ask(String req, String botId, String text) {
        askReq = req;
        askBot = botId;
        askText = text;
        if (own()) direct.ask(req, botId, text);
        else phone.ask(req, botId, text);
    }

    @Override
    public void stopBot(String botId) {
        stopBot = botId;
        if (own()) direct.stopBot(botId);
        else phone.stopBot(botId);
    }

    @Override
    public void say(String req, String text) {
        sayReq = req;
        sayText = text;
        if (own()) direct.say(req, text);
        else phone.say(req, text);
    }

    @Override
    public void hear(String req, byte[] wav, String lang) {
        hearReq = req;
        hearWav = wav;
        hearLang = lang;
        if (own()) {
            hearWav = null;
            direct.hear(req, wav, lang);
        } else phone.hear(req, wav, lang);
    }

    @Override
    public void requestUpdate() {
        if (own()) direct.requestUpdate();
        else phone.requestUpdate(); // through the phone; when it is out of reach, the watch asks the server itself (onSendFailed)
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
        if (ui == null || own()) return;        // the watch has its own answer: the phone's was asked for the settings only
        if (!saidPhone && (sum.optString("error").isEmpty() || sum.optJSONArray("bots") != null && sum.optJSONArray("bots").length() > 0)) {
            saidPhone = true;
            ui.onLink("phone");
        }
        ui.onSummary(sum);
    }

    @Override
    public void onSendFailed(String path, String req) {
        if (ui == null) return;
        if (PATH_SUMMARY.equals(path) && own()) return;   // the quiet question to the phone: the watch is on its own
        if (PATH_HISTORY.equals(path)) {
            ui.onHistory("", Update.obj("error", "unreachable"));
            return;
        }
        if (direct.usable() && !viaPhone) {     // (not reached: with its own connection the watch does not ask the phone)
            if (PATH_ASK.equals(path) && req != null && req.equals(askReq)) {
                direct.ask(askReq, askBot, askText);
                return;
            }
        }
        ui.onSendFailed(path, req);
    }

    @Override
    public void onReply(JSONObject frame) {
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

    @Override
    public void onHistory(String botId, JSONObject page) {
        if (ui != null) ui.onHistory(botId, page);
    }
}
