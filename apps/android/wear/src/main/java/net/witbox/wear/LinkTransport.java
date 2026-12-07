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
        if (ui != null) ui.onSummary(sum);
    }

    @Override
    public void onSendFailed(String path, String req) {
        if (ui == null) return;
        if (direct.usable()) {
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
