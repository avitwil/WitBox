package net.witbox.wear;

import android.content.Context;
import android.net.Uri;
import android.os.Handler;
import android.util.Log;
import android.os.Looper;

import com.google.android.gms.wearable.CapabilityClient;
import com.google.android.gms.wearable.ChannelClient;
import com.google.android.gms.wearable.MessageClient;
import com.google.android.gms.wearable.MessageEvent;
import com.google.android.gms.wearable.Node;
import com.google.android.gms.wearable.Wearable;

import org.json.JSONObject;

import java.io.File;
import java.nio.charset.StandardCharsets;

/** Talks to the phone app (capability "witbox_phone") with Data Layer messages. */
final class DataLayerTransport implements Transport, MessageClient.OnMessageReceivedListener {
    private static final String CAPABILITY = "witbox_phone";
    private static final String TAG = "WitBoxWear";

    private final Context ctx;
    private final Handler main = new Handler(Looper.getMainLooper());
    private Listener listener;

    DataLayerTransport(Context context) {
        ctx = context.getApplicationContext();
    }

    @Override
    public void start(Listener l) {
        listener = l;
        try {
            Wearable.getMessageClient(ctx).addListener(this);
            Wearable.getChannelClient(ctx).registerChannelCallback(voiceChannels);
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void stop() {
        listener = null;
        try {
            Wearable.getMessageClient(ctx).removeListener(this);
            Wearable.getChannelClient(ctx).unregisterChannelCallback(voiceChannels);
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void requestSummary() {
        send(PATH_SUMMARY, new byte[0], null);
    }

    @Override
    public void ask(String req, String botId, String text) {
        try {
            JSONObject o = new JSONObject().put("req", req).put("botId", botId).put("text", text);
            send(PATH_ASK, o.toString().getBytes(StandardCharsets.UTF_8), req);
        } catch (Exception e) {
            failed(PATH_ASK, req);
        }
    }

    /** A message for the phone that nobody waits for (a failure is not reported). */
    void send(String path, byte[] payload) {
        send(path, payload, "-");
    }

    @Override
    public void stopBot(String botId) {
        try {
            JSONObject o = new JSONObject().put("botId", botId);
            send(PATH_STOP, o.toString().getBytes(StandardCharsets.UTF_8), null);
        } catch (Exception ignored) {
        }
    }

    @Override
    public void say(String req, String text) {
        try {
            JSONObject o = new JSONObject().put("req", req).put("text", text);
            send(PATH_SAY, o.toString().getBytes(StandardCharsets.UTF_8), req);
        } catch (Exception e) {
            failed(PATH_SAY, req);
        }
    }

    /** A recording is too big for one message: it goes in parts, /witbox/hear/<req>/<lang>/<part>/<parts>. */
    @Override
    public void hear(String req, byte[] wav, String lang) {
        final int size = 80_000, n = Math.max(1, (wav.length + size - 1) / size);
        for (int i = 0; i < n; i++) {
            byte[] part = java.util.Arrays.copyOfRange(wav, i * size, Math.min(wav.length, (i + 1) * size));
            send(PATH_HEAR + "/" + req + "/" + lang + "/" + i + "/" + n, part, req);
        }
    }

    @Override
    public void requestUpdate() {
        send(Update.PATH_UPDATE, "{\"fetch\":true}".getBytes(java.nio.charset.StandardCharsets.UTF_8), null);   // "I can fetch it myself" (Fetch)
    }

    @Override
    public void history(String botId, long before) {
        try {
            send(PATH_HISTORY, new JSONObject().put("botId", botId).put("before", before).toString().getBytes(java.nio.charset.StandardCharsets.UTF_8), null);
        } catch (Exception ignored) {
        }
    }

    @Override
    public void connectDirect() {
        send("/witbox/connect", new byte[0], null);
    }

    /** Spoken answers arrive as a file on a channel named /witbox/voice/<req> (too big for a message). */
    private final ChannelClient.ChannelCallback voiceChannels = new ChannelClient.ChannelCallback() {
        @Override
        public void onChannelOpened(ChannelClient.Channel ch) {
            String req = reqOf(ch);
            if (req == null) return;
            try {
                File dir = new File(ctx.getCacheDir(), "voice");
                dir.mkdirs();
                File[] old = dir.listFiles();
                if (old != null) for (File f : old) if (System.currentTimeMillis() - f.lastModified() > 5 * 60_000L) f.delete();
                Wearable.getChannelClient(ctx).receiveFile(ch, Uri.fromFile(new File(dir, req)), false)
                        .addOnFailureListener(e -> voiceFailed(req, "receive: " + e));
            } catch (Throwable t) {
                voiceFailed(req, "receive: " + t);
            }
        }

        @Override
        public void onInputClosed(ChannelClient.Channel ch, int closeReason, int appError) {
            String req = reqOf(ch);
            if (req == null) return;
            try {
                Wearable.getChannelClient(ctx).close(ch);
            } catch (Throwable ignored) {
            }
            File f = new File(new File(ctx.getCacheDir(), "voice"), req);
            if (closeReason != ChannelClient.ChannelCallback.CLOSE_REASON_NORMAL || f.length() < 100) {
                voiceFailed(req, "closed with " + closeReason + ", " + f.length() + " bytes");
                return;
            }
            main.post(() -> {
                if (listener != null) listener.onVoice(req, f);
            });
        }
    };

    private static String reqOf(ChannelClient.Channel ch) {
        String p = ch.getPath(), pre = PATH_VOICE + "/";
        if (p == null || !p.startsWith(pre)) return null;
        String req = p.substring(pre.length());
        return req.matches("[A-Za-z0-9-]{1,64}") ? req : null;
    }

    private void voiceFailed(String req, String why) {
        Log.w(TAG, "voice " + why);
        main.post(() -> {
            if (listener != null) listener.onVoiceFailed(req);
        });
    }

    /**
     * Finds the phone each time, so a reconnect needs no special handling: the node that announces the WitBox phone
     * app, a nearby one first. The announcement can lag behind a fresh install or an update of the phone app, so with
     * none in sight the message goes to the connected phone anyway (only the WitBox app there can receive it).
     */
    private void send(String path, byte[] payload, String req) {
        try {
            Wearable.getCapabilityClient(ctx)
                    .getCapability(CAPABILITY, CapabilityClient.FILTER_REACHABLE)
                    .addOnSuccessListener(info -> {
                        Node best = null;
                        for (Node n : info.getNodes()) {
                            if (best == null || (n.isNearby() && !best.isNearby())) best = n;
                        }
                        if (best != null) deliver(best.getId(), path, payload, req);
                        else {
                            Log.w(TAG, "no node announces " + CAPABILITY + "; trying the connected nodes");
                            sendToConnected(path, payload, req);
                        }
                    })
                    .addOnFailureListener(e -> {
                        Log.w(TAG, "capability lookup: " + e);
                        sendToConnected(path, payload, req);
                    });
        } catch (Throwable t) {
            Log.w(TAG, "send " + path + ": " + t);
            failed(path, req);
        }
    }

    private void sendToConnected(String path, byte[] payload, String req) {
        Wearable.getNodeClient(ctx).getConnectedNodes()
                .addOnSuccessListener(nodes -> {
                    Node best = null;
                    for (Node n : nodes) {
                        if (best == null || (n.isNearby() && !best.isNearby())) best = n;
                    }
                    if (best == null) {
                        Log.w(TAG, "no connected node");
                        failed(path, req);
                    } else deliver(best.getId(), path, payload, req);
                })
                .addOnFailureListener(e -> {
                    Log.w(TAG, "connected nodes: " + e);
                    failed(path, req);
                });
    }

    private void deliver(String node, String path, byte[] payload, String req) {
        Wearable.getMessageClient(ctx).sendMessage(node, path, payload)
                .addOnFailureListener(e -> {
                    Log.w(TAG, "send " + path + " to " + node + ": " + e);
                    failed(path, req);
                });
    }

    private void failed(String p, String req) {
        final String path = p.startsWith(PATH_HEAR + "/") ? PATH_HEAR : p;
        main.post(() -> {
            if (listener != null) listener.onSendFailed(path, req);
        });
    }

    @Override
    public void onMessageReceived(MessageEvent ev) {
        String path = ev.getPath();
        if (!PATH_SUMMARY.equals(path) && !PATH_REPLY.equals(path) && !PATH_VOICE.equals(path) && !PATH_HEARD.equals(path) && !PATH_DIRECT.equals(path) && !PATH_HISTORY.equals(path) && !Update.PATH_UPDATE.equals(path)) return;
        JSONObject o;
        try {
            byte[] d = ev.getData();
            o = new JSONObject(new String(d == null ? new byte[0] : d, StandardCharsets.UTF_8));
        } catch (Exception e) {
            return;
        }
        main.post(() -> {
            if (listener == null) return;
            if (Update.PATH_UPDATE.equals(path)) listener.onUpdate(o);
            else if (PATH_VOICE.equals(path)) listener.onVoiceFailed(o.optString("req"));
            else if (PATH_DIRECT.equals(path)) listener.onDirect(o);
            else if (PATH_HISTORY.equals(path)) listener.onHistory(o.optString("botId"), o);
            else if (PATH_HEARD.equals(path)) listener.onHeard(o.optString("req"), o.optString("text"), o.optString("error"));
            else if (PATH_SUMMARY.equals(path)) listener.onSummary(o);
            else listener.onReply(o);
        });
    }
}
