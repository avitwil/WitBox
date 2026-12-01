package net.witbox.wear;

import org.json.JSONObject;

/**
 * The watch's only link to WitBox: the phone app. The real one (DataLayerTransport) speaks the
 * Wearable Data Layer; debug builds also have a fake one for an emulator without a phone.
 * All Listener calls arrive on the main thread.
 */
interface Transport {
    String PATH_SUMMARY = "/witbox/summary", PATH_ASK = "/witbox/ask", PATH_REPLY = "/witbox/reply",
            PATH_STOP = "/witbox/stop";

    interface Listener {
        /** The phone's answer to requestSummary(): {lang, bots:[...], error?}. */
        void onSummary(JSONObject summary);

        /** A progress or final frame for an ask(): {req, done, text, error?, approval?, status}. */
        void onReply(JSONObject frame);

        /** A message could not be handed to the phone (no phone app in reach, or the send failed). */
        void onSendFailed(String path, String req);
    }

    void start(Listener listener);

    void stop();

    void requestSummary();

    void ask(String req, String botId, String text);

    void stopBot(String botId);
}
