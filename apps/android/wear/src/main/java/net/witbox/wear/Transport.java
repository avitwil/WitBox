package net.witbox.wear;

import org.json.JSONObject;

/**
 * The watch's link to WitBox: the phone app (DataLayerTransport, over the Wearable Data Layer), and behind it,
 * for when the phone is away, the watch's own connection (LinkTransport hands over to DirectTransport).
 * Debug builds also have a fake one for an emulator without a phone.
 * All Listener calls arrive on the main thread.
 */
interface Transport {
    String PATH_SUMMARY = "/witbox/summary", PATH_ASK = "/witbox/ask", PATH_REPLY = "/witbox/reply",
            PATH_STOP = "/witbox/stop", PATH_SAY = "/witbox/say", PATH_VOICE = "/witbox/voice", PATH_LOGIN = "/witbox/login",
            PATH_HEAR = "/witbox/hear", PATH_HEARD = "/witbox/heard", PATH_DIRECT = "/witbox/direct";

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

        /** The owner pressed "Connect the watch" on the phone: {direct: {server, control}}, or {} to switch it off. */
        default void onDirect(JSONObject cfg) {
        }

        /** The answer to hear(): what was said in the recording, or why the server could not tell. */
        default void onHeard(String req, String text, String error) {
        }

        /** The phone is out of reach and the watch is connecting to the server by itself ("direct"): that takes longer. */
        default void onLink(String how) {
        }
    }

    /** The app came to the screen / left it (the direct connection lives only while it is there). */
    default void foreground() {
    }

    default void background() {
    }

    void start(Listener listener);

    void stop();

    void requestSummary();

    void ask(String req, String botId, String text);

    void stopBot(String botId);

    /** Asks the phone for the text as speech (the server's voice); answered by onVoice or onVoiceFailed. */
    void say(String req, String text);

    /** Asks for a recording (a WAV file) to be written down by the server; answered by onHeard, or onSendFailed.
     *  Only where the summary said "hear". */
    void hear(String req, byte[] wav, String lang);

    /** Asks the phone to bring the newer watch app (see Update); answered by onUpdate, or onSendFailed. */
    void requestUpdate();

    /** "Connect to Tailscale" in the watch's settings: the phone switches the watch's own connection on and opens the sign-in. */
    void connectDirect();
}
