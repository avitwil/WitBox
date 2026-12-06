package net.witbox.wear;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Handler;

import java.io.ByteArrayOutputStream;

/**
 * Records one spoken question for the server to write down, on a watch that cannot recognise speech inside the
 * app: it waits for speech, and ends by itself when the speaker has been quiet for a moment. 16 kHz mono WAV.
 */
final class Recorder {
    interface Listener {
        /** How loud the microphone hears right now, 0..1 (main thread). */
        void onLevel(float level);

        /** The recording ended (main thread): the WAV file, or null when nothing was said or the microphone failed. */
        void onDone(byte[] wav);
    }

    private static final int RATE = 16000, FRAME = 320;         // 20 ms
    private static final int QUIET_MS = 1500, NO_SPEECH_MS = 7000, MAX_MS = 30000;

    private final Handler main;
    private final Listener listener;
    private final int pretendMs;                                 // debug builds: take silence as speech for this long
    private volatile boolean cancelled, finish, spoke;

    Recorder(Handler main, Listener l, int pretendMs) {
        this.main = main;
        this.listener = l;
        this.pretendMs = pretendMs;
    }

    boolean spoke() {
        return spoke;
    }

    void start() {
        new Thread(this::run, "witbox-rec").start();
    }

    /** Enough was said: end now and hand over what was recorded. */
    void stop() {
        finish = true;
    }

    /** Ends without a result: the listener is not called again. */
    void cancel() {
        cancelled = true;
    }

    private void run() {
        AudioRecord rec = null;
        byte[] wav = null;
        try {
            int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT, Math.max(min, FRAME * 2 * 10));
            rec.startRecording();
            ByteArrayOutputStream pcm = new ByteArrayOutputStream(RATE * 2 * 8);
            short[] buf = new short[FRAME];
            byte[] bytes = new byte[FRAME * 2];
            double floor = 0;
            int frames = 0, loudRun = 0, ms = 0, lastLoud = 0;
            while (!cancelled && !finish) {
                int n = rec.read(buf, 0, FRAME);
                if (n <= 0) break;
                double sum = 0;
                for (int i = 0; i < n; i++) {
                    sum += (double) buf[i] * buf[i];
                    bytes[i * 2] = (byte) buf[i];
                    bytes[i * 2 + 1] = (byte) (buf[i] >> 8);
                }
                pcm.write(bytes, 0, n * 2);
                double rms = Math.sqrt(sum / n);
                frames++;
                ms = frames * 20;
                // the room's own noise, from the first moments and from every quiet frame after them
                if (frames <= 10) floor = Math.max(floor, rms);
                else if (rms < floor) floor = floor * 0.95 + rms * 0.05;
                double gate = Math.max(500, floor * 3);
                boolean loud = frames > 10 && rms > gate;
                loudRun = loud ? loudRun + 1 : 0;
                if (loudRun >= 4) spoke = true;
                if (loud) lastLoud = ms;
                if (pretendMs > 0) {
                    spoke = true;
                    lastLoud = Math.min(ms, pretendMs);
                }
                if (frames % 3 == 0) {
                    final float level = (float) Math.max(0, Math.min(1, (rms - gate / 2) / 6000));
                    main.post(() -> {
                        if (!cancelled) listener.onLevel(level);
                    });
                }
                if (spoke && ms - lastLoud > QUIET_MS) break;
                if (!spoke && ms > NO_SPEECH_MS) break;
                if (ms > MAX_MS) break;
            }
            if (spoke && pcm.size() > RATE) wav = wav(pcm.toByteArray());
        } catch (Throwable ignored) {
        } finally {
            try {
                if (rec != null) {
                    rec.stop();
                    rec.release();
                }
            } catch (Throwable ignored) {
            }
        }
        final byte[] out = wav;
        main.post(() -> {
            if (!cancelled) listener.onDone(out);
        });
    }

    private static byte[] wav(byte[] pcm) {
        byte[] out = new byte[44 + pcm.length];
        byte[] head = {'R', 'I', 'F', 'F', 0, 0, 0, 0, 'W', 'A', 'V', 'E', 'f', 'm', 't', ' ', 16, 0, 0, 0, 1, 0, 1, 0,
                0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 16, 0, 'd', 'a', 't', 'a', 0, 0, 0, 0};
        System.arraycopy(head, 0, out, 0, 44);
        le(out, 4, 36 + pcm.length);
        le(out, 24, RATE);
        le(out, 28, RATE * 2);
        le(out, 40, pcm.length);
        System.arraycopy(pcm, 0, out, 44, pcm.length);
        return out;
    }

    private static void le(byte[] b, int at, int v) {
        b[at] = (byte) v;
        b[at + 1] = (byte) (v >> 8);
        b[at + 2] = (byte) (v >> 16);
        b[at + 3] = (byte) (v >> 24);
    }
}
