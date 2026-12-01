package net.witbox.wear;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;

import com.google.android.gms.wearable.CapabilityClient;
import com.google.android.gms.wearable.MessageClient;
import com.google.android.gms.wearable.MessageEvent;
import com.google.android.gms.wearable.Node;
import com.google.android.gms.wearable.Wearable;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;

/** Talks to the phone app (capability "witbox_phone") with Data Layer messages. */
final class DataLayerTransport implements Transport, MessageClient.OnMessageReceivedListener {
    private static final String CAPABILITY = "witbox_phone";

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
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void stop() {
        listener = null;
        try {
            Wearable.getMessageClient(ctx).removeListener(this);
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

    @Override
    public void stopBot(String botId) {
        try {
            JSONObject o = new JSONObject().put("botId", botId);
            send(PATH_STOP, o.toString().getBytes(StandardCharsets.UTF_8), null);
        } catch (Exception ignored) {
        }
    }

    /** Finds the phone (a nearby node first) each time, so a reconnect needs no special handling. */
    private void send(String path, byte[] payload, String req) {
        try {
            Wearable.getCapabilityClient(ctx)
                    .getCapability(CAPABILITY, CapabilityClient.FILTER_REACHABLE)
                    .addOnSuccessListener(info -> {
                        Node best = null;
                        for (Node n : info.getNodes()) {
                            if (best == null || (n.isNearby() && !best.isNearby())) best = n;
                        }
                        if (best == null) {
                            failed(path, req);
                            return;
                        }
                        Wearable.getMessageClient(ctx).sendMessage(best.getId(), path, payload)
                                .addOnFailureListener(e -> failed(path, req));
                    })
                    .addOnFailureListener(e -> failed(path, req));
        } catch (Throwable t) {
            failed(path, req);
        }
    }

    private void failed(String path, String req) {
        main.post(() -> {
            if (listener != null) listener.onSendFailed(path, req);
        });
    }

    @Override
    public void onMessageReceived(MessageEvent ev) {
        String path = ev.getPath();
        if (!PATH_SUMMARY.equals(path) && !PATH_REPLY.equals(path)) return;
        JSONObject o;
        try {
            byte[] d = ev.getData();
            o = new JSONObject(new String(d == null ? new byte[0] : d, StandardCharsets.UTF_8));
        } catch (Exception e) {
            return;
        }
        main.post(() -> {
            if (listener == null) return;
            if (PATH_SUMMARY.equals(path)) listener.onSummary(o);
            else listener.onReply(o);
        });
    }
}
