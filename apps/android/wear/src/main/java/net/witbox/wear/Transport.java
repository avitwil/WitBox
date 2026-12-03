package net.witbox.wear;

import org.json.JSONObject;

/**
 * The watch's only link to WitBox: the phone app. The real one (DataLayerTransport) speaks the
 * Wearable Data Layer; debug builds also have a fake one for an emulator without a phone.
 * All Listener calls arrive on the main thread.
 */
interface Transport {
    String PATH_SUMMARY = "/witbox/summary", PATH_ASK = "/witbox/ask", PATH_REPLY = "/witbox/reply",
            PATH_STOP = "/witbox/stop", PATH_SAY = "/witbox/say", PATH_VOICE = "/witbox/voice";

    interface Listener {
        /** The phone's answer to requestSummary(): {lang, bots:[...], error?}. */
        void onSummary(JSONObject summary);

        /** A progress or final frame for an ask(): {req, done, text, error?, approval?, status, cards?}
         *  (cards, in the last frame only: what the bot showed besides its words, see Cards). */
        void onReply(JSONObject frame);

        /** A message could not be handed to the phone (no phone app in reach, or the send failed). */
        void onSendFailed(String path, String req);

        /** The answer to say(): the text spoken by the server's voice, as an audio file. */
        void onVoice(String req, java.io.File audio);

        /** A step of an update of this app, from the phone: {phase:"download"|"send", pct} or {error}. */
        void onUpdate(JSONObject state);

        /** The phone has no spoken audio for say() (the watch may fall back to its own voice). */
        void onVoiceFailed(String req);
    }

    void start(Listener listener);

    void stop();

    void requestSummary();

    void ask(String req, String botId, String text);

    void stopBot(String botId);

    /** Asks the phone for the text as speech (the server's voice); answered by onVoice or onVoiceFailed. */
    void say(String req, String text);

    /** Asks the phone to bring the newer watch app (see Update); answered by onUpdate, or onSendFailed. */
    void requestUpdate();
}
