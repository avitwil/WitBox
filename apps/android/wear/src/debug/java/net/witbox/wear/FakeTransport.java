package net.witbox.wear;

import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Debug-only stand-in for the phone: a canned summary and canned replies after a delay.
 * What the "user" says picks the reply: text containing "אישור"/"approval" goes through an approval
 * wait, "שגיאה"/"error" ends in an error, "שקט"/"silence" never answers (to see the timeout),
 * "קצר"/"short" gives a one-line answer, "כרטיס"/"cards" a short answer with one of every card the watch
 * can draw and three buttons (the first asks for the cards again, the second for a short answer, the third
 * for an error); anything else gives a long answer.
 */
final class FakeTransport implements Transport {
    private static final String CIRCLE = "M50 6a44 44 0 1 0 0 88a44 44 0 1 0 0-88z";
    private static final String FLOWER = "M50.0 4.5L53.9 5.7L57.3 8.9L60.0 12.6L62.6 15.4L65.5 16.7L69.4 16.4L74.0 15.8L78.6 16.0L82.2 17.8L84.0 21.4L84.2 26.0L83.6 30.6L83.3 34.5L84.6 37.4L87.4 40.0L91.1 42.7L94.3 46.1L95.5 50.0L94.3 53.9L91.1 57.3L87.4 60.0L84.6 62.6L83.3 65.5L83.6 69.4L84.2 74.0L84.0 78.6L82.2 82.2L78.6 84.0L74.0 84.2L69.4 83.6L65.5 83.3L62.6 84.6L60.0 87.4L57.3 91.1L53.9 94.3L50.0 95.5L46.1 94.3L42.7 91.1L40.0 87.4L37.4 84.6L34.5 83.3L30.6 83.6L26.0 84.2L21.4 84.0L17.8 82.2L16.0 78.6L15.8 74.0L16.4 69.4L16.7 65.5L15.4 62.6L12.6 60.0L8.9 57.3L5.7 53.9L4.5 50.0L5.7 46.1L8.9 42.7L12.6 40.0L15.4 37.4L16.7 34.5L16.4 30.6L15.8 26.0L16.0 21.4L17.8 17.8L21.4 16.0L26.0 15.8L30.6 16.4L34.5 16.7L37.4 15.4L40.0 12.6L42.7 8.9L46.1 5.7z";
    private static final String SQUIRCLE = "M50 6C84 6 94 16 94 50S84 94 50 94 6 84 6 50 16 6 50 6z";
    private static final String BLOB = "M50.0 16.5L53.0 16.2L56.1 15.5L59.5 14.5L63.3 13.5L67.4 12.7L71.6 12.5L75.8 13.2L79.6 14.7L82.9 17.1L85.3 20.4L86.8 24.2L87.5 28.4L87.3 32.6L86.5 36.7L85.5 40.5L84.5 43.9L83.8 47.0L83.5 50.0L83.8 53.0L84.5 56.1L85.5 59.5L86.5 63.3L87.3 67.4L87.5 71.6L86.8 75.8L85.3 79.6L82.9 82.9L79.6 85.3L75.8 86.8L71.6 87.5L67.4 87.3L63.3 86.5L59.5 85.5L56.1 84.5L53.0 83.8L50.0 83.5L47.0 83.8L43.9 84.5L40.5 85.5L36.7 86.5L32.6 87.3L28.4 87.5L24.2 86.8L20.4 85.3L17.1 82.9L14.7 79.6L13.2 75.8L12.5 71.6L12.7 67.4L13.5 63.3L14.5 59.5L15.5 56.1L16.2 53.0L16.5 50.0L16.2 47.0L15.5 43.9L14.5 40.5L13.5 36.7L12.7 32.6L12.5 28.4L13.2 24.2L14.7 20.4L17.1 17.1L20.4 14.7L24.2 13.2L28.4 12.5L32.6 12.7L36.7 13.5L40.5 14.5L43.9 15.5L47.0 16.2z";

    private static final String LONG_HE = "בדקתי את היומן שלך למחר. יש שלוש פגישות:\n\n"
            + "• 09:30 – שיחת צוות שבועית, חצי שעה.\n"
            + "• 12:00 – ארוחת צהריים עם דנה בקפה ליד המשרד.\n"
            + "• 16:15 – רופא שיניים. כדאי לצאת עד 15:45 בגלל הפקקים.\n\n"
            + "בין 13:30 ל-16:00 היומן פנוי, אז שיבצתי שם שעה וחצי לעבודה על המצגת, כמו שביקשת. "
            + "שלחתי גם תזכורת לדנה ועדכנתי את רשימת המשימות בטלפון. "
            + "מזג האוויר מחר: 24 מעלות ובהיר, אין צורך במטרייה.\n\n"
            + "רוצה שאזמין מונית לרופא השיניים?";
    private static final String LONG_EN = "I checked your calendar for tomorrow. There are three meetings:\n\n"
            + "• 09:30 – weekly team call, half an hour.\n"
            + "• 12:00 – lunch with Dana at the cafe next to the office.\n"
            + "• 16:15 – dentist. Leave by 15:45 because of traffic.\n\n"
            + "The calendar is free between 13:30 and 16:00, so I blocked ninety minutes there for the "
            + "presentation, as you asked. I also sent Dana a reminder and updated the task list on the "
            + "phone. Weather tomorrow: 24 degrees and clear, no umbrella needed.\n\n"
            + "Should I book a taxi to the dentist?";

    private final Handler h = new Handler(Looper.getMainLooper());
    private final String mode;
    private final boolean he;
    private Listener listener;

    FakeTransport(String mode, String lang) {
        this.mode = mode;
        this.he = !"en".equals(lang);
    }

    @Override
    public void start(Listener l) {
        listener = l;
    }

    @Override
    public void stop() {
        listener = null;
        h.removeCallbacksAndMessages(null);
    }

    @Override
    public void requestSummary() {
        h.postDelayed(() -> {
            if (listener == null) return;
            if ("none".equals(mode)) {
                listener.onSendFailed(PATH_SUMMARY, null);
                return;
            }
            try {
                JSONObject s = new JSONObject().put("lang", he ? "he" : "en").put("hear", true);
                JSONArray bots = new JSONArray();
                if ("error".equals(mode)) {
                    s.put("error", "no_server");
                } else if (!"empty".equals(mode)) {
                    bots.put(bot("demoMax1", he ? "מקס" : "Max", true, "", "#f2f2f3", CIRCLE, 0, -6));
                    bots.put(bot("demoMail", he ? "מיילי" : "Maily", false, "working", "#57B894", FLOWER, 4, -1));
                    bots.put(bot("demoDev1", he ? "קודי" : "Cody", false, "waiting", "#C792EA", SQUIRCLE, -4, -4));
                    bots.put(bot("demoFin1", he ? "שקל" : "Penny", false, "", "#E5B454", BLOB, 5, -5));
                }
                s.put("bots", bots);
                if ("update".equals(mode)) s.put("watchLatest", "99.0.0");
                listener.onSummary(s);
            } catch (Exception ignored) {
            }
        }, 700);
    }

    private static JSONObject bot(String id, String name, boolean main, String status, String color,
                                  String path, int gx, int gy) throws Exception {
        return new JSONObject().put("id", id).put("name", name).put("main", main).put("status", status)
                .put("color", color).put("path", path).put("eye", "#17171a")
                .put("gaze", new JSONArray().put(gx).put(gy));
    }

    @Override
    public void history(final String botId, final long before) {
        h.postDelayed(() -> {
            if (listener == null) return;
            try {
                org.json.JSONArray m = new org.json.JSONArray();
                long t = before > 0 ? before - 100_000 : System.currentTimeMillis() - 100_000;
                String[][] he = {{"user", "מה יש לי היום?"}, {"bot", "שתי פגישות: בעשר עם דנה, ובשלוש סקירת הספרינט."}, {"user", "ומה עם המייל מהבנק?"}, {"bot", "הגיע הבוקר. הם מבקשים אישור עד יום חמישי; הכנתי טיוטת תשובה."}};
                for (String[] x : he) m.put(new org.json.JSONObject().put("role", x[0]).put("ts", t += 1000).put("text", (before > 0 ? "(קודם) " : "") + x[1]));
                listener.onHistory(botId, new org.json.JSONObject().put("messages", m).put("more", before == 0));
            } catch (Exception ignored) {
            }
        }, 500);
    }

    @Override
    public void ask(String req, String botId, String text) {
        String t = text == null ? "" : text.toLowerCase();
        String full = he ? LONG_HE : LONG_EN;
        frame(600, req, false, "", null, false, "thinking");
        if (t.contains("שקט") || t.contains("silence")) return;
        if (t.contains("שגיאה") || t.contains("error")) {
            frame(2500, req, true, "", he ? "הבוט נתקל בשגיאה ולא סיים." : "The bot hit an error and did not finish.", false, "");
            return;
        }
        if (t.contains("אישור") || t.contains("approval")) {
            frame(2000, req, false, "", null, true, "waiting");
            frame(9000, req, false, "", null, false, "working");
            frame(11000, req, true, he ? "קיבלתי את האישור ושלחתי את ההודעה." : "Got your approval and sent the message.", null, false, "");
            return;
        }
        if (t.contains("כרטיס") || t.contains("cards")) {
            frame(1500, req, false, "", null, false, "working");
            frame(3000, req, true, he ? "הנה סיכום החודש." : "Here is this month's summary.", null, false, "", sampleCards());
            return;
        }
        if (t.contains("קצר") || t.contains("short")) {
            frame(2500, req, true, he ? "כן, הכול מוכן." : "Yes, everything is ready.", null, false, "");
            return;
        }
        frame(2500, req, false, "", null, false, "working");
        frame(5000, req, false, full.substring(0, full.indexOf('\n')), null, false, "working");
        frame(7000, req, true, full, null, false, "");
    }

    /** One of every kind, as the server would send them (server/witui.mjs, watchCards). */
    private JSONArray sampleCards() {
        try {
            return new JSONArray()
                    .put(new JSONObject().put("t", "title").put("text", he ? "תקציב נובמבר" : "November budget").put("sub", he ? "מעודכן להיום" : "Updated today"))
                    .put(new JSONObject().put("t", "stat").put("value", "₪4,280").put("label", he ? "הוצאות החודש" : "Spent this month").put("delta", "-12%"))
                    .put(new JSONObject().put("t", "kv").put("k", he ? "הכנסות" : "Income").put("v", "₪11,500"))
                    .put(new JSONObject().put("t", "kv").put("k", he ? "חיסכון" : "Savings").put("v", "+₪1,200"))
                    .put(new JSONObject().put("t", "progress").put("value", 62).put("label", he ? "מהתקציב נוצל" : "Of the budget used").put("text", "4280/6900"))
                    .put(new JSONObject().put("t", "item").put("text", he ? "חשבון חשמל" : "Electricity bill").put("sub", he ? "שולם ב-3 בחודש" : "Paid on the 3rd").put("value", "₪412").put("done", true))
                    .put(new JSONObject().put("t", "item").put("text", he ? "ארנונה" : "City tax").put("sub", he ? "עד ה-15 בחודש" : "Due on the 15th").put("value", "₪690").put("done", false))
                    .put(new JSONObject().put("t", "note").put("text", he ? "ההוצאה על מסעדות גבוהה ב-18% מהחודש שעבר." : "Eating out is 18% higher than last month.").put("tone", "warn"))
                    .put(new JSONObject().put("t", "bars").put("values", new JSONArray().put(310).put(540).put(220).put(480).put(650).put(390).put(720)).put("label", he ? "הוצאות לפי יום" : "Spending by day"))
                    .put(new JSONObject().put("t", "button").put("label", he ? "רענן" : "Refresh").put("say", he ? "תראה לי שוב את הכרטיסים" : "show me the cards again"))
                    .put(new JSONObject().put("t", "button").put("label", he ? "שלם ארנונה" : "Pay city tax").put("say", he ? "תשלם את הארנונה, קצר" : "pay the city tax, short"))
                    .put(new JSONObject().put("t", "button").put("label", he ? "פירוט מלא" : "Full details").put("say", he ? "פירוט מלא (שגיאה)" : "full details (error)"));
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private void frame(long delay, String req, boolean done, String text, String error, boolean approval,
                       String status) {
        frame(delay, req, done, text, error, approval, status, null);
    }

    private void frame(long delay, String req, boolean done, String text, String error, boolean approval,
                       String status, JSONArray cards) {
        h.postDelayed(() -> {
            if (listener == null) return;
            try {
                JSONObject o = new JSONObject().put("req", req).put("done", done).put("text", text)
                        .put("status", status);
                if (error != null) o.put("error", error);
                if (approval) o.put("approval", true);
                if (cards != null) o.put("cards", cards);
                listener.onReply(o);
            } catch (Exception ignored) {
            }
        }, delay);
    }

    @Override
    public void stopBot(String botId) {
        h.removeCallbacksAndMessages(null);
    }

    @Override
    public void connectDirect() {
    }

    @Override
    public void requestUpdate() {   // the phone downloads, sends, and here the package never arrives
        for (int i = 0; i <= 4; i++) update(400 + i * 500L, "download", i * 25, null);
        for (int i = 0; i <= 4; i++) update(3000 + i * 700L, "send", i * 25, null);
        update(6500, "install", -1, null);
        update(9000, null, -1, "unsupported");
    }

    private void update(long delay, String phase, int pct, String error) {
        h.postDelayed(() -> {
            if (listener == null) return;
            try {
                JSONObject o = new JSONObject();
                if (phase != null) o.put("phase", phase);
                if (pct >= 0) o.put("pct", pct);
                if (error != null) o.put("error", error);
                listener.onUpdate(o);
            } catch (Exception ignored) {
            }
        }, delay);
    }

    @Override
    public void hear(String req, byte[] wav, String lang) {   // the "server" always writes down the same words
        h.postDelayed(() -> {
            if (listener != null) listener.onHeard(req, he ? "מה מזג האוויר היום" : "what is the weather today", "");
        }, 1200);
    }

    @Override
    public void say(String req, String text) {   // the "server's voice": a second and a half of silence
        h.postDelayed(() -> {
            if (listener == null) return;
            try {
                int n = 16000 * 3;
                java.nio.ByteBuffer b = java.nio.ByteBuffer.allocate(44 + n).order(java.nio.ByteOrder.LITTLE_ENDIAN);
                b.put("RIFF".getBytes()).putInt(36 + n).put("WAVEfmt ".getBytes()).putInt(16).putShort((short) 1).putShort((short) 1)
                        .putInt(16000).putInt(32000).putShort((short) 2).putShort((short) 16).put("data".getBytes()).putInt(n);
                java.io.File f = java.io.File.createTempFile("say", ".wav");
                try (java.io.FileOutputStream o = new java.io.FileOutputStream(f)) {
                    o.write(b.array());
                }
                listener.onVoice(req, f);
            } catch (Exception e) {
                listener.onVoiceFailed(req);
            }
        }, 300);
    }
}
