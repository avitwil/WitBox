package net.witbox.wear;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.UtteranceProgressListener;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.speech.tts.TextToSpeech;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Locale;
import java.util.UUID;

/**
 * The whole watch app: a bot picker and a talk screen. Speech goes to the phone app, which runs
 * the conversation with the WitBox server and sends the bot's answer back (see Transport).
 */
public class MainActivity extends Activity implements Transport.Listener {
    static final int BG = 0xFF0B0B0C, ACCENT = 0xFFD97757, TEXT = 0xFFECECEC, DIM = 0xFF9A9A9F,
            SURFACE = 0xFF1A1A1C, SURFACE_HI = 0xFF26262A, BLUE = 0xFF4C8DF6;
    private static final int LIST = 0, TALK = 1, UPDATE = 2, DASH = 3, SETTINGS = 4;
    private static final int LOADING = 0, OK = 1, ERROR = 2;
    private static final int REQ_SPEECH = 7, REQ_MIC = 8, REQ_FACE = 9;
    private static final long SUMMARY_TIMEOUT_MS = 10_000;

    private final Handler h = new Handler(Looper.getMainLooper());
    private SharedPreferences prefs;
    private Transport transport;
    private FrameLayout root;
    private boolean round;
    private S s;

    private int screen = LIST;
    private int summaryState = LOADING;
    private String summaryMsg = "";
    private boolean direct;   // this summary is being fetched by the watch itself (no phone in reach)
    private JSONArray bots = new JSONArray(), allBots = new JSONArray();   // the bots shown on the watch, and all of them (for its settings)
    private boolean netAsked;
    private int checkState;      // the settings' "check for an update": 0 not asked, 1 asking the server, 2 answered, 3 no answer
    private long checkAt;
    private int setY;      // how far the settings are scrolled: a change redraws them in place
    private JSONObject bot;                 // the chosen bot (talk screen)

    // updating the app itself (see Update)
    private String watchLatest = "";        // the newest watch app the phone knows of
    private JSONObject updState;            // the last step: {phase, pct} or {error}
    private TextView updLine;
    private boolean updHidden;              // the user left the update screen: it goes on in the background
    boolean resumed;

    // talk state
    private String heard, answer = "", note;
    private boolean noteIsError, waiting, approval;
    private String status = "", req;
    private JSONArray cards, shownCards;    // what the bot showed besides its words (see Cards); gone when a new question starts
    private int dots;
    private boolean voiceOn, ttsReady;
    // listening inside the app, and the conversation: after an answer was read aloud the watch listens again
    private SpeechRecognizer recognizer;
    private boolean listening, convo, autoListen, inlineBroken;
    // a watch that cannot recognise speech inside the app records the question, and the server writes it down
    private Recorder recorder;
    private boolean canHear, hearing;
    private String hearReq;
    private final Runnable hearTimeout = () -> {
        if (hearing) onHeard(hearReq, "", "timeout");
    };
    private String partial = "";
    private AudioManager audio;
    private FrameLayout volBox;
    private VolumeRing volRing;
    private TextView volNum;
    private ImageView volIcon;
    private float volAcc;
    private final Runnable volHide = this::hideVolume;
    private TextToSpeech tts;
    private MediaPlayer player;
    private android.media.audiofx.LoudnessEnhancer louder;   // a watch speaker is small: speech is played louder than recorded
    private static final int SPEECH_GAIN_MB = 400;           // +4 dB, heard as about 30% louder
    private String voiceReq, voiceText;

    // talk views
    private ScrollView talkScroll;
    private ImageView faceView, micBtn, speakerBtn;
    private TextView nameView, heardView, statusView, answerView;
    private LinearLayout cardsBox;
    private View bar, topScrim, bottomScrim;
    private boolean barShown = true, autoScroll;

    private final Runnable summaryTimeout = () -> {
        if (summaryState == LOADING) summaryFailed(s.noAnswer());
    };
    private final Runnable updateTimeout = () -> {
        if (screen == UPDATE && updState != null && str(updState, "error").isEmpty()) onUpdate(Update.obj("error", "timeout"));
    };
    private final Runnable replyTimeout = () -> {
        if (!waiting) return;
        endConvo();
        finishWaiting();
        note = s.timeout();
        noteIsError = true;
        renderTalk();
    };
    private final Runnable dotsTick = new Runnable() {
        @Override
        public void run() {
            if (!waiting) return;
            dots = (dots + 1) % 4;
            renderStatus();
            h.postDelayed(this, 450);
        }
    };

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        if (android.os.Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
        prefs = getSharedPreferences("wear", MODE_PRIVATE);
        round = getResources().getConfiguration().isScreenRound();
        voiceOn = prefs.getBoolean("voice", true);
        canHear = prefs.getBoolean("hear", false);
        audio = (AudioManager) getSystemService(AUDIO_SERVICE);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        String lang = prefs.getString("lang", null);
        if (lang == null) {
            String dl = Locale.getDefault().getLanguage();
            lang = ("he".equals(dl) || "iw".equals(dl)) ? "he" : "en";
        }
        s = new S("he".equals(lang));

        root = new FrameLayout(this);
        root.setBackgroundColor(BG);
        setContentView(root);
        applyDirection();

        try {
            tts = new TextToSpeech(getApplicationContext(), st -> ttsReady = st == TextToSpeech.SUCCESS);
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override
                public void onStart(String id) {
                }

                @Override
                public void onDone(String id) {
                    h.post(MainActivity.this::spoken);
                }

                @Override
                public void onError(String id) {
                }
            });
        } catch (Throwable ignored) {
        }

        transport = Env.transport(this);
        transport.start(this);

        // open straight on the bot used last time; the summary refreshes it in the background
        try {
            String saved = prefs.getString("bot", null);
            if (saved != null) bot = new JSONObject(saved);
        } catch (Exception ignored) {
        }
        if (bot != null) showTalk();
        else showList();
        loadSummary();
        Env.seedWatchView(this);                // always nothing in release builds
        openFromTile(getIntent());
        openAsAssistant(getIntent());
        WatchData.refresh(this);   // the tiles: fresh whenever the app is opened

        Update.ui = this;
        Notifier.schedule(this);
        if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED
                && !prefs.getBoolean("asked_notify", false)) {      // once: the bots' notifications on the watch
            prefs.edit().putBoolean("asked_notify", true).apply();
            requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 77);
        }
        Env.fetch(this);                        // always nothing in release builds
        Env.link(this, getIntent());            // always nothing in release builds
        final String file = Env.updateFile(getIntent());   // always null in release builds
        if (file != null) {
            onUpdate(Update.obj("phase", "install"));
            new Thread(() -> {
                try {
                    java.io.File f = new java.io.File(file);
                    Update.received(getApplicationContext(), f, Update.sha256(f));
                } catch (Throwable t) {
                    h.post(() -> onUpdate(Update.obj("error", String.valueOf(t.getMessage()))));
                }
            }).start();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String say = Env.cannedSpeech(intent);   // always null in release builds
        if (say != null && screen == TALK && !waiting) heard(say);        openFromTile(intent);
        openAsAssistant(intent);
    }

    /** Called up as the watch's assistant (the owner chose WitBox as the digital assistant): the main bot, listening. */
    private void openAsAssistant(Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_ASSIST.equals(action) && !Intent.ACTION_VOICE_COMMAND.equals(action)) return;
        intent.setAction(Intent.ACTION_MAIN);
        JSONObject main = null;
        JSONObject view = WatchData.get(this);
        JSONArray[] lists = {bots, view == null ? null : view.optJSONArray("bots")};
        for (JSONArray list : lists) {
            for (int i = 0; main == null && list != null && i < list.length(); i++) {
                JSONObject o = list.optJSONObject(i);
                if (o != null && o.optBoolean("main")) main = o;
            }
        }
        if (main == null) main = bot;                       // no list yet: the bot used last
        if (main == null) return;                           // nothing known yet: the list is shown
        if (bot == null || !str(main, "id").equals(str(bot, "id")) || screen != TALK) choose(main);
        // The microphone opens by itself only when the owner made WitBox the watch's assistant: then it is the system
        // that calls. Any other app can send the same request; for those the bot is shown, and the owner taps to talk.
        if (!chosenAssistant()) return;
        h.postDelayed(() -> {
            if (screen == TALK && !waiting && !listening && !hearing) mainButton();
        }, 350);
    }

    /** Did the owner choose WitBox as this watch's digital assistant (the system's setting)? */
    private boolean chosenAssistant() {
        try {
            android.app.role.RoleManager rm = getSystemService(android.app.role.RoleManager.class);
            if (rm != null && rm.isRoleAvailable(android.app.role.RoleManager.ROLE_ASSISTANT)) return rm.isRoleHeld(android.app.role.RoleManager.ROLE_ASSISTANT);
        } catch (Throwable ignored) {
        }
        try {   // a system without that role: the setting it keeps instead
            String a = android.provider.Settings.Secure.getString(getContentResolver(), "assistant");
            String v = android.provider.Settings.Secure.getString(getContentResolver(), "voice_interaction_service");
            return (a != null && a.startsWith(getPackageName() + "/")) || (v != null && v.startsWith(getPackageName() + "/"));
        } catch (Throwable t) {
            return false;
        }
    }

    /** A bot's tile was tapped: open the conversation with that bot. */
    private void openFromTile(Intent intent) {
        if (intent != null && intent.getBooleanExtra("dash", false)) {     // the dashboard tile: its full list
            intent.removeExtra("dash");
            showDash();
            return;
        }
        String id = intent == null ? null : intent.getStringExtra("bot_id");
        if (id == null || id.isEmpty()) return;
        intent.removeExtra("bot_id");
        JSONObject found = null;
        for (int i = 0; i < bots.length(); i++) if (id.equals(str(bots.optJSONObject(i), "id"))) found = bots.optJSONObject(i);
        if (found == null) {
            JSONObject view = WatchData.get(this);
            JSONArray known = view == null ? null : view.optJSONArray("bots");
            for (int i = 0; known != null && i < known.length(); i++) if (id.equals(str(known.optJSONObject(i), "id"))) found = known.optJSONObject(i);
        }
        if (found != null && (bot == null || !id.equals(str(bot, "id")) || screen != TALK)) choose(found);
    }

    private long lastSummaryAt;

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (Update.resumePending(this)) onUpdate(Update.obj("phase", "install"));
        // refresh the status dots when the user comes back to the app
        if (summaryState == OK && System.currentTimeMillis() - lastSummaryAt > 15_000) transport.requestSummary();
        transport.foreground();
        // the WitBox face the owner chose is on the watch: offer it once as the current face (the system asks the owner)
        if (FacePush.wantsActivation(this)) {
            FacePush.asked(this);
            if (checkSelfPermission(FacePush.PERMISSION) == android.content.pm.PackageManager.PERMISSION_GRANTED) FacePush.activate(this);
            else requestPermissions(new String[]{FacePush.PERMISSION}, REQ_FACE);
        }
    }

    @Override
    protected void onPause() {
        resumed = false;
        endConvo();
        transport.background();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        WatchData.listener = null;
        if (Update.ui == this) Update.ui = null;
        h.removeCallbacksAndMessages(null);
        dropRecognizer();
        if (transport != null) transport.stop();
        stopPlayer();
        if (tts != null) {
            try {
                tts.stop();
                tts.shutdown();
            } catch (Throwable ignored) {
            }
        }
        super.onDestroy();
    }

    // ---------------------------------------------------------------- summary

    private void loadSummary() {
        if (summaryState != OK) {
            summaryState = LOADING;
            if (screen == LIST) showList();
        }
        h.removeCallbacks(summaryTimeout);
        h.postDelayed(summaryTimeout, SUMMARY_TIMEOUT_MS);
        direct = false;
        transport.requestSummary();
    }

    private void summaryFailed(String msg) {
        h.removeCallbacks(summaryTimeout);
        if (summaryState == OK) return;       // keep showing the bots we already have
        summaryState = ERROR;
        summaryMsg = msg;
        if (screen == LIST) showList();
        else if (!waiting && heard == null) renderTalk();
    }

    @Override
    public void onSummary(JSONObject sum) {
        h.removeCallbacks(summaryTimeout);
        lastSummaryAt = System.currentTimeMillis();
        String lang = str(sum, "lang");
        boolean langChanged = false;
        if (("he".equals(lang) || "en".equals(lang)) && "he".equals(lang) != s.he) {
            s = new S("he".equals(lang));
            langChanged = true;
            applyDirection();
        }
        if ("he".equals(lang) || "en".equals(lang)) prefs.edit().putString("lang", lang).apply();

        watchLatest = str(sum, "watchLatest");
        if (str(sum, "error").isEmpty() && sum.optBoolean("hear") != canHear) {
            canHear = sum.optBoolean("hear");
            prefs.edit().putBoolean("hear", canHear).apply();
        }

        JSONArray list = sum.optJSONArray("bots");
        if (list != null) allBots = list;
        list = WatchData.visible(WatchData.get(this), list);     // without the bots the owner hid on the watch
        String err = str(sum, "error");
        if (list == null || list.length() == 0) {
            bots = new JSONArray();
            summaryState = ERROR;
            if (err.isEmpty() && bot != null && !waiting) {   // the remembered bot is gone with the rest
                bot = null;
                prefs.edit().remove("bot").apply();
                if (screen == TALK) screen = LIST;
            }
            if (err.isEmpty()) summaryMsg = s.noBots();
            else if ("direct".equals(err)) summaryMsg = s.directDown();
            else if ("new_watch".equals(err)) summaryMsg = s.newWatch();   // the phone asks its owner about this watch
            else summaryMsg = err.toLowerCase(Locale.ROOT).replace('_', ' ').contains("no server") ? s.noServer() : s.serverDown();
            if (screen == LIST) showList();
            else if (screen == UPDATE) showUpdate();
            else if (screen == DASH) showDash();
            else if (langChanged) showTalk();
            else if (!waiting && heard == null) renderTalk();
            return;
        }
        bots = list;
        summaryState = OK;
        if (bot != null) {
            JSONObject fresh = null;
            for (int i = 0; i < bots.length(); i++) {
                JSONObject o = bots.optJSONObject(i);
                if (o != null && str(o, "id").equals(str(bot, "id"))) fresh = o;
            }
            if (fresh == null) {              // the remembered bot no longer exists
                if (!waiting) {
                    bot = null;
                    prefs.edit().remove("bot").apply();
                    if (screen != UPDATE) showList();
                    return;
                }
            } else {
                bot = fresh;
                prefs.edit().putString("bot", bot.toString()).apply();
            }
        }
        if (screen == LIST) showList();
        else if (screen == UPDATE) showUpdate();
        else if (screen == DASH) showDash();
        else if (screen == SETTINGS) showSettings();
        else if (langChanged) showTalk();
        else {
            renderHeader();
            if (!waiting && heard == null) renderTalk();
        }
    }

    /**
     * The steps of finding a connection, in the owner's order (phone, Wi-Fi, mobile data), and the one that was found:
     * "try-phone" | "direct" (no phone: the watch connects by itself) | "try-wifi" | "try-cell" while looking, then
     * "phone" | "wifi" | "cell": shown for four seconds, also when a better connection turns up while the app is in use.
     */
    @Override
    public void onLink(String how) {
        if ("phone".equals(how) || "wifi".equals(how) || "cell".equals(how)) {
            linkStage = "";
            banner(s.via(how));
            return;
        }
        linkStage = how;
        if (summaryState != LOADING) {            // in the middle of a talk: the step is said in passing
            if ("try-wifi".equals(how)) banner(s.tryWifi());
            else if ("try-cell".equals(how)) banner(s.tryCell());
            return;
        }
        if (!"try-phone".equals(how)) {
            h.removeCallbacks(summaryTimeout);
            h.postDelayed(summaryTimeout, 110_000);   // Wi-Fi, then mobile data, then the node: each takes its time
            direct = true;
        }
        if (screen == LIST) showList();
    }

    private String linkStage = "";
    private TextView bannerView;
    private final Runnable bannerOff = () -> {
        if (bannerView != null) bannerView.setVisibility(View.GONE);
    };

    /** A short note over whatever is on the screen, for four seconds. */
    private void banner(String text) {
        if (bannerView == null) {
            bannerView = text("", 13, TEXT);
            bannerView.setGravity(Gravity.CENTER);
            android.graphics.drawable.GradientDrawable bg = new android.graphics.drawable.GradientDrawable();
            bg.setColor(0xF0202024);
            bg.setCornerRadius(dp(16));
            bg.setStroke(dp(1), ACCENT);
            bannerView.setBackground(bg);
            bannerView.setPadding(dp(12), dp(7), dp(12), dp(7));
            bannerView.setElevation(dp(8));
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
            int side = Math.round(getResources().getDisplayMetrics().widthPixels * 0.12f);
            lp.leftMargin = side;
            lp.rightMargin = side;
            addContentView(bannerView, lp);     // over the screens, which come and go under it
        }
        bannerView.setText(text);
        bannerView.setTextDirection(s.he ? View.TEXT_DIRECTION_RTL : View.TEXT_DIRECTION_LTR);
        bannerView.setVisibility(View.VISIBLE);
        bannerView.bringToFront();
        h.removeCallbacks(bannerOff);
        h.postDelayed(bannerOff, 4000);
    }

    @Override
    public void onSendFailed(String path, String r) {
        if (Transport.PATH_SUMMARY.equals(path)) {
            summaryFailed(s.noPhone());
        } else if (Transport.PATH_ASK.equals(path) && waiting && r != null && r.equals(req)) {
            endConvo();
            finishWaiting();
            note = s.sendFailed();
            noteIsError = true;
            renderTalk();
        } else if (Transport.PATH_HEAR.equals(path)) {
            onHeard(r, "", "unreachable");
        } else if (Transport.PATH_SAY.equals(path)) {
            onVoiceFailed(r);
        } else if (Update.PATH_UPDATE.equals(path)) {
            onUpdate(Update.obj("error", "nophone"));
        }
    }

    // ---------------------------------------------------------------- updating the app

    private boolean updateAvailable() {
        return Update.newer(watchLatest, BuildConfig.VERSION_NAME);
    }

    /** The Update chip: the phone downloads the newer watch app from the server and sends it over. */
    private void startUpdate() {
        updHidden = false;
        updState = Update.obj("phase", "start");
        showUpdate();
        h.removeCallbacks(updateTimeout);
        h.postDelayed(updateTimeout, 30_000);
        // The watch knows what the server serves (its view): it fetches the update itself, with no phone in between.
        // The phone is asked only by a watch that has no such view (an older server).
        JSONObject order = WatchData.updateOrder(this, WatchData.get(this));
        if (order != null && Update.newer(str(order, "version"), BuildConfig.VERSION_NAME)) {
            try {
                String node = getSharedPreferences("update", MODE_PRIVATE).getString("node", "");
                Fetch.start(this, node, order.put("alone", node.isEmpty()));
                return;
            } catch (Exception ignored) {
            }
        }
        transport.requestUpdate();
    }

    /** A step of the update, from the phone (download) or from this watch (receiving, installing). Main thread. */
    @Override
    public void onUpdate(JSONObject o) {
        String err = str(o, "error"), phase = str(o, "phase");
        if (err.isEmpty() && phase.isEmpty()) return;
        // an update the phone started shows up by itself, but never over an answer that is on its way
        if (screen != UPDATE && (waiting || updHidden || !err.isEmpty())) return;
        boolean same = screen == UPDATE && updLine != null && updState != null && str(updState, "error").isEmpty() && err.isEmpty()
                && !"confirm".equals(phase) && !"confirm".equals(str(updState, "phase")) && !"ask".equals(phase) && !"ask".equals(str(updState, "phase"));
        updState = o;
        h.removeCallbacks(updateTimeout);
        if (err.isEmpty() && !"confirm".equals(phase)) h.postDelayed(updateTimeout, "bluetooth".equals(phase) ? 240_000 : 150_000);
        if (same) updLine.setText(updateLine());
        else showUpdate();
    }

    private String updateLine() {
        String phase = str(updState, "phase");
        String pct = updState != null && updState.has("pct") ? " " + updState.optInt("pct") + "%" : "…";
        if ("download".equals(phase)) return s.updDownload() + pct;
        if ("send".equals(phase)) return s.updSend() + pct;
        if ("install".equals(phase)) return s.updInstall();
        if ("confirm".equals(phase)) return s.updConfirm();
        if ("net".equals(phase)) return s.updNet();
        if ("fetch".equals(phase)) return s.updFetch("cell".equals(str(updState, "via"))) + pct;
        if ("bluetooth".equals(phase)) return s.updBluetooth();
        if ("ask".equals(phase)) return s.updAsk(Math.max(1, Math.round(updState.optLong("size") / 1048576f)));
        return "";
    }

    private void showUpdate() {
        screen = UPDATE;
        stopSpeaking();
        root.removeAllViews();
        talkScroll = null;
        bar = null;
        String err = str(updState, "error");
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER);
        int side = Math.round(getResources().getDisplayMetrics().widthPixels * (round ? 0.15f : 0.06f));
        col.setPadding(side, side, side, side);
        if (err.isEmpty()) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            ProgressBar pb = new ProgressBar(this);
            pb.setIndeterminateTintList(ColorStateList.valueOf(BLUE));
            col.addView(pb, new LinearLayout.LayoutParams(dp(34), dp(34)));
            TextView t = text(s.updating(), 15, TEXT);
            t.setGravity(Gravity.CENTER);
            t.setPadding(0, dp(8), 0, 0);
            col.addView(t);
            updLine = text(updateLine(), 13, DIM);
            updLine.setGravity(Gravity.CENTER);
            updLine.setPadding(0, dp(4), 0, 0);
            col.addView(updLine, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            if ("ask".equals(str(updState, "phase")) && Fetch.asking()) {   // no Wi-Fi: the owner chooses, mobile data or Bluetooth
                pb.setVisibility(View.GONE);
                t.setVisibility(View.GONE);
                updLine.setTextColor(TEXT);
                updLine.setTextSize(13);
                updLine.setPadding(0, 0, 0, 0);
                for (final String use : new String[]{"cell", "bt"}) {
                    boolean cell = "cell".equals(use);
                    TextView b = text(cell ? s.updCell() : s.updBt(), 13, cell ? 0xFF0B1220 : TEXT);
                    b.setTypeface(Typeface.DEFAULT_BOLD);
                    b.setGravity(Gravity.CENTER);
                    b.setBackground(pill(cell ? BLUE : 0xFF2A2F3A, dp(18)));
                    b.setOnClickListener(v -> {
                        Fetch.answer(use);
                        onUpdate(Update.obj("phase", cell ? "net" : "bluetooth"));
                    });
                    LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(30));
                    lp.topMargin = dp(5);
                    col.addView(b, lp);
                }
            }
            if ("confirm".equals(str(updState, "phase"))) {   // the system's question is over this screen; if it went away unanswered, a tap brings it back
                updLine.setTextColor(BLUE);
                col.setOnClickListener(v -> Update.askAgain(getApplicationContext()));
            }
        } else {
            if (!waiting) getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            updLine = null;
            String msg = "unsupported".equals(err) ? s.updUnsupported() : "cancelled".equals(err) ? s.updCancelled() : "nophone".equals(err) ? s.noPhone()
                    : "unreachable".equals(err) ? s.serverDown() : s.updFailed() + (err.length() <= 60 && !"timeout".equals(err) ? "\n" + err : "");
            TextView t = text(msg, 14, TEXT);
            t.setGravity(Gravity.CENTER);
            col.addView(t);
            TextView r = text(s.back(), 13, ACCENT);
            r.setGravity(Gravity.CENTER);
            r.setPadding(0, dp(8), 0, 0);
            col.addView(r);
            col.setOnClickListener(v -> leaveUpdate());
        }
        root.addView(col, matchParent());
    }

    private void leaveUpdate() {
        updHidden = str(updState, "error").isEmpty();
        h.removeCallbacks(updateTimeout);
        if (!waiting) getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        updLine = null;
        backToList();
    }

    // ---------------------------------------------------------------- bot list

    private void showList() {
        screen = LIST;
        stopSpeaking();
        root.removeAllViews();
        talkScroll = null;
        bar = null;
        if (summaryState != OK) {
            root.addView(messageScreen(), matchParent());
            return;
        }
        int w = getResources().getDisplayMetrics().widthPixels, hgt = getResources().getDisplayMetrics().heightPixels;
        ScrollView sv = new ScrollView(this);
        sv.setVerticalScrollBarEnabled(false);
        sv.setOverScrollMode(View.OVER_SCROLL_NEVER);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER_HORIZONTAL);
        int side = round ? Math.round(w * 0.085f) : dp(8);
        col.setPadding(side, round ? dp(20) : dp(8), side, round ? Math.round(hgt * 0.28f) : dp(12));

        TextView title = text(s.chooseBot(), 13, DIM);
        title.setGravity(Gravity.CENTER);
        title.setPadding(0, 0, 0, dp(6));
        col.addView(title, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        if (updateAvailable()) {                 // a newer watch app is on the server: one tap brings it through the phone
            TextView chip = text(s.update(), 12, 0xFF0B1220);
            chip.setTypeface(Typeface.DEFAULT_BOLD);
            chip.setGravity(Gravity.CENTER);
            chip.setPadding(dp(14), 0, dp(14), 0);
            chip.setBackground(pill(BLUE, dp(14)));
            chip.setOnClickListener(v -> startUpdate());
            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(28));
            clp.bottomMargin = dp(4);
            col.addView(chip, clp);
        }

        for (int i = 0; i < bots.length(); i++) {
            JSONObject o = bots.optJSONObject(i);
            if (o == null) continue;
            col.addView(botRow(o), rowParams());
        }
        // under the bots: the watch's own settings
        LinearLayout gear = new LinearLayout(this);
        gear.setGravity(Gravity.CENTER);
        gear.setBackground(pill(SURFACE, dp(18)));
        ImageView gi = new ImageView(this);
        gi.setImageResource(R.drawable.ic_el_settings);
        gi.setImageTintList(ColorStateList.valueOf(DIM));
        gear.addView(gi, new LinearLayout.LayoutParams(dp(18), dp(18)));
        TextView gt = text(s.settings(), 13, DIM);
        gt.setPaddingRelative(dp(6), 0, 0, 0);
        gear.addView(gt);
        gear.setOnClickListener(v -> {
            setY = 0;
            showSettings();
        });
        LinearLayout.LayoutParams glp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(36));
        glp.topMargin = dp(10);
        gear.setPadding(dp(16), 0, dp(16), 0);
        col.addView(gear, glp);
        sv.addView(col, new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(sv, matchParent());
        rotary(sv);
    }

    // ---------------------------------------------------------------- the watch's settings

    private static final String[] FACE_STYLES = {"orbit", "minimal", "corners", "bold"}, FACE_COLORS = {"coral", "blue", "green", "purple", "yellow", "white"},
            CELL = {"ask", "always", "never"};

    private static String next(String[] all, String cur) {
        for (int i = 0; i < all.length; i++) if (all[i].equals(cur)) return all[(i + 1) % all.length];
        return all[0];
    }

    /** One line of the settings: a title, what it is now under it, and what a tap does (null: it only says something). */
    private View setRow(String title, String sub, boolean accent, Runnable tap) {
        LinearLayout r = new LinearLayout(this);
        r.setOrientation(LinearLayout.VERTICAL);
        r.setPadding(dp(14), dp(8), dp(14), dp(8));
        r.setBackground(pill(SURFACE, dp(20)));
        TextView t = text(title, 14, TEXT);
        t.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
        r.addView(t);
        if (sub != null && !sub.isEmpty()) {
            TextView u = text(sub, 12, accent ? ACCENT : DIM);
            u.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
            u.setPadding(0, dp(2), 0, 0);
            r.addView(u);
        }
        if (tap != null) r.setOnClickListener(v -> tap.run());
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(5);
        r.setLayoutParams(lp);
        return r;
    }

    private TextView setHead(String title) {
        TextView t = text(title, 12, DIM);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, dp(12), 0, dp(2));
        return t;
    }

    /** The view as it is now, for a setting to change (never null). */
    private JSONObject viewNow() {
        JSONObject v = WatchData.get(this);
        try {
            if (v == null) v = new JSONObject().put("bots", allBots);
            if (v.optJSONObject("settings") == null) v.put("settings", new JSONObject());
        } catch (Exception ignored) {
        }
        return v;
    }

    private void setFace(String style, String color, boolean on) {
        try {
            JSONObject v = viewNow();
            if (on) v.put("face", new JSONObject().put("style", style).put("color", color));
            else v.remove("face");
            WatchData.change(this, v, "/api/watch/face", on ? new JSONObject().put("style", style).put("color", color) : new JSONObject().put("off", true));
        } catch (Exception ignored) {
        }
        showSettings();
    }

    private void setSetting(String key, Object value) {
        try {
            JSONObject v = viewNow();
            v.optJSONObject("settings").put(key, value);
            WatchData.change(this, v, "/api/watch/settings", new JSONObject().put(key, value));
        } catch (Exception ignored) {
        }
        if ("hidden".equals(key)) bots = WatchData.visible(viewNow(), allBots);
        showSettings();
    }

    /**
     * The watch's own settings (the gear under the bots): the WitBox face, the bots shown, the volume, the update and
     * the watch's own connection. What is also set from the other interfaces (Settings → Watch) lives on the server
     * and is changed there from here, through the phone or over the watch's own connection.
     */
    private void showSettings() {
        if (waiting) stopAsk(false);
        endConvo();
        screen = SETTINGS;
        stopSpeaking();
        root.removeAllViews();
        talkScroll = null;
        bar = null;
        WatchData.listener = () -> h.post(() -> {
            if (screen == SETTINGS) showSettings();
        });
        final JSONObject view = viewNow();
        int w = getResources().getDisplayMetrics().widthPixels, hgt = getResources().getDisplayMetrics().heightPixels;
        final ScrollView sv = new ScrollView(this);
        sv.setVerticalScrollBarEnabled(false);
        sv.setOverScrollMode(View.OVER_SCROLL_NEVER);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        int side = round ? Math.round(w * 0.09f) : dp(8);
        col.setPadding(side, round ? dp(22) : dp(8), side, round ? Math.round(hgt * 0.28f) : dp(12));
        TextView title = text(s.settings(), 14, TEXT);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setGravity(Gravity.CENTER);
        col.addView(title);

        // the WitBox watch face
        final JSONObject face = view.optJSONObject("face");
        final String style = face == null ? "orbit" : face.optString("style", "orbit"), color = face == null ? "coral" : face.optString("color", "coral");
        col.addView(setHead(s.setFace()));
        if (!FacePush.supported()) col.addView(setRow(s.setFace(), s.setFaceNo(), false, null));
        else {
            col.addView(setRow(s.setFace(), face != null ? s.on() : s.off(), face != null, () -> setFace(style, color, face == null)));
            if (face != null) {
                col.addView(setRow(s.setStyle(), s.styleName(style), true, () -> setFace(next(FACE_STYLES, style), color, true)));
                col.addView(setRow(s.setColor(), s.colorName(color), true, () -> setFace(style, next(FACE_COLORS, color), true)));
            }
        }
        col.addView(setRow(s.setTiles(), s.setTilesHow(), false, null));

        // which bots the watch shows (its list and its tiles)
        if (allBots.length() > 1) {
            col.addView(setHead(s.setBots()));
            final java.util.Set<String> hide = WatchData.hidden(view);
            for (int i = 0; i < allBots.length(); i++) {
                JSONObject b = allBots.optJSONObject(i);
                if (b == null) continue;
                final String id = str(b, "id");
                final boolean shown = !hide.contains(id);
                col.addView(setRow(str(b, "name"), shown ? s.on() : s.off(), shown, () -> {
                    java.util.Set<String> now = new java.util.HashSet<>(hide);
                    if (shown) now.add(id);
                    else now.remove(id);
                    if (now.size() >= allBots.length()) return;      // at least one bot stays
                    setSetting("hidden", new JSONArray(now));
                }));
            }
        }

        col.addView(setHead(s.volume()));
        col.addView(setRow(s.volume(), null, false, this::openVolume));

        // the app's own update
        col.addView(setHead(s.setUpdate()));
        // The version to compare with is the server's own (the view's app.version, fresh from the server through the
        // phone or over the watch's own connection); from an older server, what the phone said in the summary.
        String fromServer = WatchData.serverVersion(view);
        final String latest = !fromServer.isEmpty() ? fromServer : watchLatest;
        if (checkState == 1 && WatchData.age(this) < System.currentTimeMillis() - checkAt + 500) checkState = fromServer.isEmpty() ? 3 : 2;   // a view newer than the question
        boolean newer = Update.newer(latest, BuildConfig.VERSION_NAME);
        col.addView(setRow("WitBox " + BuildConfig.VERSION_NAME, checkState == 1 ? s.setChecking() : checkState == 3 ? s.setCheckFail() : newer ? s.setUpdateHow() : checkState == 2 ? s.setSame(latest) : null, newer || checkState == 3, null));
        if (newer) {
            LinearLayout up = (LinearLayout) setRow(s.setUpdateTo(latest), null, false, () -> {
                watchLatest = latest;
                startUpdate();
            });
            up.setBackground(pill(BLUE, dp(20)));
            ((TextView) up.getChildAt(0)).setTextColor(0xFF0B1220);
            ((TextView) up.getChildAt(0)).setTypeface(Typeface.DEFAULT_BOLD);
            col.addView(up);
        }
        col.addView(setRow(s.setCheck(), s.setCheckHow(), false, () -> {
            checkState = 1;
            checkAt = System.currentTimeMillis();
            WatchData.refreshNow(this);
            h.postDelayed(() -> {
                if (checkState == 1) {
                    checkState = 3;
                    if (screen == SETTINGS) showSettings();
                }
            }, 45_000);
            showSettings();
        }));
        JSONObject st = view.optJSONObject("settings");
        final String cell = st == null ? "ask" : st.optString("cell", "ask");
        col.addView(setRow(s.setCell(), s.cellName(cell), true, () -> setSetting("cell", next(CELL, cell))));
        final boolean lock = st == null || st.optBoolean("lock", true);   // the elements' values on the face of a locked watch
        col.addView(setRow(s.setLock(), s.lockName(lock), true, () -> setSetting("lock", !lock)));

        // the watch's own connection to the server (Tailscale), for when the phone is away
        col.addView(setHead(s.setNet()));
        JSONObject net = DirectTransport.summary(this);
        boolean can = net.optBoolean("available"), signed = net.optBoolean("signedIn");
        col.addView(setRow(s.setNet(), !can ? s.setNetNo() : signed ? s.setNetOn() : netAsked ? s.setNetWait() : s.setNetTap(), signed || netAsked, !can || signed ? null : () -> {
            netAsked = true;
            transport.connectDirect();
            showSettings();
        }));

        sv.addView(col, new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(sv, matchParent());
        rotary(sv);
        final int y = setY;
        if (y > 0) sv.post(() -> sv.scrollTo(0, y));
        sv.setOnScrollChangeListener((v, x, ny, ox, oy) -> setY = ny);
    }

    // ---------------------------------------------------------------- the dashboard

    /**
     * The dashboard, as a list to scroll: the WitBox mark with the time and the date on top, and under them what the
     * owner keeps on the watch, one under the other: the elements a bot keeps for them first, then every dashboard
     * widget shown on the watch, drawn with the same cards as an answer. Opened from the dashboard tile.
     */
    private void showDash() {
        if (waiting) stopAsk(false);
        endConvo();
        screen = DASH;
        stopSpeaking();
        root.removeAllViews();
        talkScroll = null;
        bar = null;
        WatchData.listener = () -> h.post(() -> {
            if (screen == DASH) showDash();
        });
        if (WatchData.age(this) > 20_000) WatchData.refresh(this);
        JSONObject view = WatchData.get(this);
        int w = getResources().getDisplayMetrics().widthPixels, hgt = getResources().getDisplayMetrics().heightPixels;
        ScrollView sv = new ScrollView(this);
        sv.setVerticalScrollBarEnabled(false);
        sv.setOverScrollMode(View.OVER_SCROLL_NEVER);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER_HORIZONTAL);
        int side = round ? Math.round(w * 0.1f) : dp(8);
        col.setPadding(side, round ? dp(14) : dp(8), side, round ? Math.round(hgt * 0.3f) : dp(12));

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.ic_launcher_foreground);
        col.addView(logo, new LinearLayout.LayoutParams(dp(54), dp(54)));
        android.widget.TextClock time = new android.widget.TextClock(this);
        time.setFormat12Hour("h:mm");
        time.setFormat24Hour("HH:mm");
        time.setTextSize(34);
        time.setTextColor(TEXT);
        time.setTypeface(Typeface.DEFAULT_BOLD);
        time.setIncludeFontPadding(false);
        col.addView(time, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        TextView date = text(new java.text.SimpleDateFormat(s.he ? "EEEE, d בMMM" : "EEEE, d MMM", s.he ? new Locale("he", "IL") : Locale.US).format(new java.util.Date()), 12, ACCENT);
        date.setPadding(0, dp(2), 0, dp(8));
        col.addView(date, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        int shown = 0;
        JSONArray el = view == null ? null : view.optJSONArray("elements");
        for (int i = 0; el != null && i < el.length(); i++) {
            JSONObject e = el.optJSONObject(i);
            if (e == null || str(e, "value").isEmpty()) continue;
            JSONArray cards = new JSONArray();
            try {
                double max = e.optDouble("max", 0);
                if (max > 0) {
                    double v = Double.parseDouble(str(e, "value").replaceAll("[^0-9.\\-]", ""));
                    cards.put(new JSONObject().put("t", "progress").put("label", str(e, "label")).put("value", Math.round(Math.max(0, Math.min(100, v / max * 100)))));
                } else cards.put(new JSONObject().put("t", "stat").put("value", str(e, "value")).put("label", str(e, "label")));
            } catch (Exception x) {
                try {
                    cards = new JSONArray().put(new JSONObject().put("t", "stat").put("value", str(e, "value")).put("label", str(e, "label")));
                } catch (Exception ignored) {
                }
            }
            col.addView(dashCard(null, cards), dashParams());
            shown++;
        }
        JSONArray ws = view == null ? null : view.optJSONArray("widgets");
        for (int i = 0; ws != null && i < ws.length(); i++) {
            JSONObject wd = ws.optJSONObject(i);
            if (wd == null) continue;
            JSONArray cards = wd.optJSONArray("cards");
            if (cards == null || cards.length() == 0) {          // a widget drawn as a web page: what it says at a glance
                cards = new JSONArray();
                JSONArray g = wd.optJSONArray("glance");
                for (int k = 0; g != null && k < g.length(); k++) {
                    JSONObject x = g.optJSONObject(k);
                    try {
                        if (x != null) cards.put(new JSONObject().put("t", "stat").put("value", str(x, "value")).put("label", str(x, "label")));
                    } catch (Exception ignored) {
                    }
                }
            }
            if (cards.length() == 0) continue;
            col.addView(dashCard(str(wd, "title"), cards), dashParams());
            shown++;
        }
        if (shown == 0) {
            TextView none = text(view == null ? s.dashWaiting() : s.dashEmpty(), 12, DIM);
            none.setGravity(Gravity.CENTER);
            col.addView(none, dashParams());
        }
        sv.addView(col, new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(sv, matchParent());
        rotary(sv);
    }

    private LinearLayout.LayoutParams dashParams() {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(6);
        return lp;
    }

    /** One thing on the dashboard list: a surface like the app's cards, its title (if any) and its content. */
    private View dashCard(String title, JSONArray cards) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(10), dp(8), dp(10), dp(10));
        GradientDrawable g = new GradientDrawable();
        g.setColor(SURFACE);
        g.setCornerRadius(dp(18));
        box.setBackground(g);
        if (title != null && !title.isEmpty()) {
            TextView t = text(title, 11, DIM);
            t.setSingleLine(true);
            t.setEllipsize(TextUtils.TruncateAt.END);
            t.setGravity(Gravity.CENTER);
            t.setTextDirection(View.TEXT_DIRECTION_FIRST_STRONG);
            t.setPadding(0, 0, 0, dp(4));
            box.addView(t, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        }
        LinearLayout in = new LinearLayout(this);
        in.setOrientation(LinearLayout.VERTICAL);
        Cards.fill(in, cards, s.he, null);
        box.addView(in, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return box;
    }

    private LinearLayout.LayoutParams rowParams() {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48));
        lp.topMargin = dp(4);
        return lp;
    }

    private View botRow(JSONObject o) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPaddingRelative(dp(8), 0, dp(14), 0);
        row.setBackground(pill(SURFACE, dp(24)));

        ImageView face = new ImageView(this);
        int fs = dp(34);
        face.setImageBitmap(Faces.draw(o, fs * 2, Faces.dotFor(o.isNull("status") ? null : o.optString("status", "")), SURFACE));
        row.addView(face, new LinearLayout.LayoutParams(fs, fs));

        TextView name = text(str(o, "name"), 16, TEXT);
        name.setSingleLine(true);
        name.setEllipsize(TextUtils.TruncateAt.END);
        name.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
        LinearLayout.LayoutParams nlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1);
        nlp.setMarginStart(dp(9));
        row.addView(name, nlp);

        if (o.optBoolean("main")) {
            TextView star = text("★", 14, ACCENT);
            row.addView(star, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        }
        row.setContentDescription(str(o, "name"));
        row.setOnClickListener(v -> choose(o));
        return row;
    }

    private void choose(JSONObject o) {
        boolean same = bot != null && str(bot, "id").equals(str(o, "id"));
        if (!same) {
            if (waiting) stopAsk(false);
            heard = null;
            answer = "";
            note = null;
            cards = null;
        }
        bot = o;
        prefs.edit().putString("bot", o.toString()).apply();
        if (!same) {
            hist = null;
            histMore = false;
            histLoading = false;
            histFailed = false;
        }
        showTalk();
    }

    // ---------------------------------------------------------------- the conversation so far
    //
    // Opening a bot shows the conversation with it, as the server has it. Nothing of it is kept on the watch: it is
    // asked for each time, lives in memory while the bot is on the screen, and is dropped with it.
    private JSONArray hist;                 // [{role:"user"|"bot", ts, text}], oldest first; null: not here yet
    private boolean histMore, histLoading, histFailed;
    private LinearLayout historyBox;

    private void loadHistory(long before) {
        if (bot == null || histLoading) return;
        histLoading = true;
        histFailed = false;
        renderHistory(false);
        transport.history(str(bot, "id"), before);
    }

    @Override
    public void onHistory(String botId, JSONObject page) {
        histLoading = false;
        if (bot == null || (!botId.isEmpty() && !botId.equals(str(bot, "id")))) return;
        JSONArray got = page == null ? null : page.optJSONArray("messages");
        if (got == null) {
            histFailed = true;
            renderHistory(false);
            return;
        }
        boolean first = hist == null;
        JSONArray all = new JSONArray();
        for (int i = 0; i < got.length(); i++) all.put(got.opt(i));
        if (!first) {                                   // an earlier page: it goes in front
            long oldest = hist.length() > 0 ? hist.optJSONObject(0).optLong("ts") : Long.MAX_VALUE;
            if (got.length() > 0 && got.optJSONObject(got.length() - 1).optLong("ts") >= oldest) return;   // the same page twice
            for (int i = 0; i < hist.length(); i++) all.put(hist.opt(i));
        }
        hist = all;
        histMore = page.optBoolean("more");
        renderHistory(first);
    }

    /** The last exchange on the screen joins the conversation above when the next one starts. */
    private void keepExchange() {
        if (hist == null || heard == null || answer == null || answer.isEmpty()) return;
        try {
            long now = System.currentTimeMillis();
            hist.put(new JSONObject().put("role", "user").put("ts", now - 1).put("text", heard));
            hist.put(new JSONObject().put("role", "bot").put("ts", now).put("text", answer));
        } catch (Exception ignored) {
        }
        renderHistory(false);
    }

    private void renderHistory(boolean toEnd) {
        if (screen != TALK || historyBox == null) return;
        historyBox.removeAllViews();
        int n = hist == null ? 0 : hist.length();
        if (histLoading || histFailed || histMore) {
            TextView t = text(histLoading ? s.histLoading() : histFailed ? s.histFailed() : s.histEarlier(), 12, histLoading ? DIM : ACCENT);
            t.setGravity(Gravity.CENTER);
            t.setPadding(0, dp(4), 0, dp(8));
            if (!histLoading) t.setOnClickListener(v -> loadHistory(histFailed || n == 0 ? 0 : hist.optJSONObject(0).optLong("ts")));
            historyBox.addView(t, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        }
        for (int i = 0; i < n; i++) {
            JSONObject m = hist.optJSONObject(i);
            if (m == null) continue;
            boolean mine = "user".equals(str(m, "role"));
            TextView t = text(mine ? "“" + str(m, "text") + "”" : str(m, "text"), mine ? 12 : 13, mine ? DIM : 0xFFC9C9CE);
            t.setLineSpacing(dp(1), 1f);
            t.setTextDirection(s.he ? View.TEXT_DIRECTION_FIRST_STRONG_RTL : View.TEXT_DIRECTION_FIRST_STRONG_LTR);
            if (mine) t.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
            t.setPadding(0, 0, 0, dp(mine ? 4 : 10));
            historyBox.addView(t, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        }
        if (n > 0) {                                    // a thin line between what was said before and now
            View line = new View(this);
            line.setBackgroundColor(0x33FFFFFF);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(40), dp(1));
            lp.gravity = Gravity.CENTER_HORIZONTAL;
            lp.bottomMargin = dp(8);
            historyBox.addView(line, lp);
        }
        historyBox.setVisibility(historyBox.getChildCount() > 0 ? View.VISIBLE : View.GONE);
        if (toEnd && talkScroll != null) talkScroll.postDelayed(() -> {      // after the new lines are laid out: the newest is at the bottom
            if (talkScroll != null && screen == TALK) talkScroll.scrollTo(0, Integer.MAX_VALUE / 2);
        }, 150);
    }

    /** Loading and error states of the picker: plain words, tap anywhere to retry. */
    private View messageScreen() {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER);
        int side = Math.round(getResources().getDisplayMetrics().widthPixels * (round ? 0.15f : 0.06f));
        col.setPadding(side, side, side, side);
        if (summaryState == LOADING) {
            ProgressBar pb = new ProgressBar(this);
            pb.setIndeterminateTintList(ColorStateList.valueOf(ACCENT));
            col.addView(pb, new LinearLayout.LayoutParams(dp(34), dp(34)));
            TextView t = text("try-wifi".equals(linkStage) ? s.tryWifi() : "try-cell".equals(linkStage) ? s.tryCell() : direct ? s.connectingDirect() : "try-phone".equals(linkStage) ? s.tryPhone() : s.connecting(), 14, DIM);
            t.setGravity(Gravity.CENTER);
            t.setPadding(0, dp(8), 0, 0);
            col.addView(t);
        } else {
            TextView t = text(summaryMsg, 14, TEXT);
            t.setGravity(Gravity.CENTER);
            col.addView(t);
            TextView r = text(s.retry(), 13, ACCENT);
            r.setGravity(Gravity.CENTER);
            r.setPadding(0, dp(8), 0, 0);
            col.addView(r);
            col.setOnClickListener(v -> loadSummary());
        }
        return col;
    }

    // ---------------------------------------------------------------- talk screen

    private void showTalk() {
        screen = TALK;
        root.removeAllViews();
        int w = getResources().getDisplayMetrics().widthPixels;

        talkScroll = new ScrollView(this);
        talkScroll.setVerticalScrollBarEnabled(false);
        talkScroll.setOverScrollMode(View.OVER_SCROLL_NEVER);
        talkScroll.setFillViewport(true);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        int side = round ? Math.round(w * 0.13f) : dp(10);
        col.setPadding(side, round ? dp(10) : dp(2), side, dp(round ? 86 : 76));

        // header: the bot; a tap goes back to the list
        LinearLayout head = new LinearLayout(this);
        head.setOrientation(LinearLayout.HORIZONTAL);
        head.setGravity(Gravity.CENTER);
        head.setMinimumHeight(dp(48));
        faceView = new ImageView(this);
        head.addView(faceView, new LinearLayout.LayoutParams(dp(28), dp(28)));
        nameView = text("", 15, TEXT);
        nameView.setTypeface(Typeface.DEFAULT_BOLD);
        nameView.setSingleLine(true);
        nameView.setEllipsize(TextUtils.TruncateAt.END);
        nameView.setMaxWidth(Math.round(w * 0.42f));
        LinearLayout.LayoutParams nlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        nlp.setMarginStart(dp(7));
        head.addView(nameView, nlp);
        head.setOnClickListener(v -> backToList());
        col.addView(head, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        historyBox = new LinearLayout(this);
        historyBox.setOrientation(LinearLayout.VERTICAL);
        col.addView(historyBox, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        heardView = text("", 13, DIM);
        heardView.setTextDirection(s.he ? View.TEXT_DIRECTION_FIRST_STRONG_RTL : View.TEXT_DIRECTION_FIRST_STRONG_LTR);
        heardView.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
        heardView.setPadding(0, 0, 0, dp(6));
        col.addView(heardView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        statusView = text("", 13, ACCENT);
        statusView.setTextAlignment(View.TEXT_ALIGNMENT_CENTER);
        statusView.setPadding(0, 0, 0, dp(6));
        col.addView(statusView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        answerView = text("", 14, TEXT);
        answerView.setLineSpacing(dp(2), 1f);
        answerView.setTextAlignment(View.TEXT_ALIGNMENT_GRAVITY);
        answerView.setTextDirection(s.he ? View.TEXT_DIRECTION_FIRST_STRONG_RTL : View.TEXT_DIRECTION_FIRST_STRONG_LTR);
        col.addView(answerView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        cardsBox = new LinearLayout(this);
        cardsBox.setOrientation(LinearLayout.VERTICAL);
        cardsBox.setPadding(0, dp(8), 0, 0);
        cardsBox.setVisibility(View.GONE);
        shownCards = null;
        col.addView(cardsBox, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        talkScroll.addView(col, new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        renderHistory(false);
        if (hist == null && !histLoading && !histFailed) loadHistory(0);
        root.addView(talkScroll, matchParent());

        // the text fades out behind the buttons
        bottomScrim = new View(this);
        bottomScrim.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, new int[]{0x000B0B0C, 0xF20B0B0C, BG}));
        root.addView(bottomScrim, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(round ? 92 : 80), Gravity.BOTTOM));
        // on a round screen the top lines are cut by the bezel while scrolling: fade them instead
        topScrim = new View(this);
        topScrim.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, new int[]{BG, 0xE60B0B0C, 0x000B0B0C}));
        topScrim.setAlpha(0f);
        if (round) {                             // the same at the bottom, for when the buttons are hidden
            View lowFade = new View(this);
            lowFade.setBackground(new GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP, new int[]{BG, 0xE60B0B0C, 0x000B0B0C}));
            root.addView(lowFade, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(30), Gravity.BOTTOM));
        }
        root.addView(topScrim, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(round ? 30 : 14), Gravity.TOP));

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        ImageView listBtn = roundButton(48, 0, new Icon(Icon.LIST, DIM, s.he), 12);
        listBtn.setContentDescription(s.bots());
        listBtn.setOnClickListener(v -> backToList());
        bar.addView(listBtn);
        micBtn = roundButton(60, ACCENT, null, 15);
        micBtn.setOnClickListener(v -> mainButton());
        LinearLayout.LayoutParams mlp = (LinearLayout.LayoutParams) micBtn.getLayoutParams();
        mlp.setMarginStart(dp(2));
        mlp.setMarginEnd(dp(2));
        bar.addView(micBtn);
        speakerBtn = roundButton(48, 0, null, 12);
        speakerBtn.setContentDescription(s.speaker());
        speakerBtn.setOnClickListener(v -> openVolume());
        bar.addView(speakerBtn);
        FrameLayout.LayoutParams blp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        blp.bottomMargin = dp(round ? 8 : 4);
        root.addView(bar, blp);
        this.bar = bar;
        barShown = true;

        // While reading a long answer the buttons slide away to leave the screen to the text; they
        // come back on scrolling up, at the end of the text, or on a tap.
        col.setOnClickListener(v -> showBar(true));
        talkScroll.setOnScrollChangeListener((v, x, y, ox, oy) -> {
            topScrim.setAlpha(Math.min(1f, y / (float) dp(24)));
            if (autoScroll) return;
            if (waiting || y < oy || !v.canScrollVertically(1)) showBar(true);
            else if (y > oy) showBar(false);
        });

        rotary(talkScroll);
        renderHeader();
        renderTalk();
    }

    private void renderHeader() {
        if (screen != TALK || bot == null || faceView == null) return;
        faceView.setImageBitmap(Faces.draw(bot, dp(28) * 2, 0, BG));
        nameView.setText(str(bot, "name"));
    }

    private void showBar(boolean show) {
        if (bar == null || show == barShown) return;
        barShown = show;
        float ty = show ? 0 : dp(100);
        bar.animate().translationY(ty).setDuration(160).start();
        bottomScrim.animate().translationY(ty).setDuration(160).start();
    }

    private void renderTalk() {
        if (screen != TALK || talkScroll == null) return;
        showBar(true);
        boolean fresh = heard == null && note == null;
        heardView.setVisibility(heard == null ? View.GONE : View.VISIBLE);
        if (heard != null) heardView.setText("“" + heard + "”");

        if (note != null) {                     // a problem or a notice, in plain words
            answerView.setText(note);
            answerView.setTextColor(noteIsError ? ACCENT : DIM);
            answerView.setGravity(Gravity.CENTER_HORIZONTAL);
            answerView.setTextDirection(s.he ? View.TEXT_DIRECTION_RTL : View.TEXT_DIRECTION_LTR);
        } else if (fresh) {                     // nothing said yet
            boolean problem = summaryState == ERROR;
            if (problem) {
                android.text.SpannableString sp = new android.text.SpannableString(summaryMsg + "\n" + s.retry());
                sp.setSpan(new android.text.style.ForegroundColorSpan(ACCENT), summaryMsg.length(), sp.length(), 0);
                answerView.setText(sp);
            } else {
                answerView.setText(listening || hearing ? "" : s.hint());
            }
            answerView.setTextColor(DIM);
            answerView.setGravity(Gravity.CENTER_HORIZONTAL);
            answerView.setTextDirection(s.he ? View.TEXT_DIRECTION_RTL : View.TEXT_DIRECTION_LTR);
            answerView.setOnClickListener(problem ? v -> loadSummary() : null);
            answerView.setClickable(problem);
        } else {
            answerView.setText(answer);
            answerView.setTextColor(TEXT);
            answerView.setGravity(Gravity.START);
            answerView.setTextDirection(s.he ? View.TEXT_DIRECTION_FIRST_STRONG_RTL : View.TEXT_DIRECTION_FIRST_STRONG_LTR);
        }
        if (!fresh) {
            answerView.setOnClickListener(null);
            answerView.setClickable(false);
        }
        // an answer that is only cards has no words to show
        answerView.setVisibility(note == null && !fresh && !waiting && answer.isEmpty() && cards != null ? View.GONE : View.VISIBLE);
        if (cards != shownCards) {
            shownCards = cards;
            cardsBox.removeAllViews();
            cardsBox.setVisibility(cards == null ? View.GONE : View.VISIBLE);
            if (cards != null) Cards.fill(cardsBox, cards, s.he, this::heard); // a button's words are sent as if they were spoken
        }
        micBtn.setImageDrawable(new Icon(waiting || hearing ? Icon.STOP : Icon.MIC, waiting || hearing ? ACCENT : 0xFF1A0F0A, false));
        micBtn.setBackground(circle(waiting || hearing ? SURFACE_HI : listening ? TEXT : ACCENT));
        if (!listening) {
            micBtn.setScaleX(1f);
            micBtn.setScaleY(1f);
        }
        micBtn.setContentDescription(waiting || hearing || listening ? s.stop() : s.mic());
        speakerBtn.setImageDrawable(new Icon(volLevel() > 0 ? Icon.SPEAKER : Icon.SPEAKER_OFF, volLevel() > 0 ? TEXT : DIM, s.he));
        renderStatus();
    }

    private void renderStatus() {
        if (screen != TALK || statusView == null) return;
        if (listening || hearing) {
            statusView.setVisibility(View.VISIBLE);
            statusView.setText(listening ? s.listening() : s.moment());
            return;
        }
        if (!waiting) {
            statusView.setVisibility(View.GONE);
            return;
        }
        statusView.setVisibility(View.VISIBLE);
        String base = approval ? s.approval() : ("working".equals(status) ? s.working() : s.thinking());
        // fixed-width trail so the centred text does not jump while the dots animate
        StringBuilder sb = new StringBuilder(base);
        if (!approval) for (int i = 0; i < 3; i++) sb.append(i < dots ? '.' : ' ');
        statusView.setText(sb);
        // keep the status line clear of the stop button
        talkScroll.post(() -> {
            if (talkScroll == null || !waiting) return;
            int limit = talkScroll.getHeight() - dp(round ? 84 : 72);
            if (statusView.getBottom() - talkScroll.getScrollY() > limit && answer.isEmpty()) {
                talkScroll.scrollTo(0, statusView.getBottom() - limit);
            }
        });
    }

    private void backToList() {
        endConvo();
        hist = null;                // the conversation is not kept: it is asked for again when a bot is opened
        histMore = false;
        histFailed = false;
        histLoading = false;
        showList();
        if (summaryState == OK) transport.requestSummary();   // fresh status dots
        else loadSummary();
    }

    /** The big button: microphone (it starts a conversation), or stop while the watch listens or a bot is answering. */
    private void mainButton() {
        if (hearing) {
            endConvo();
            renderTalk();
            return;
        }
        if (listening && recorder != null) {
            if (recorder.spoke()) {
                recorder.stop();                          // enough was said: send it
            } else {
                endConvo();
                renderTalk();
            }
            return;
        }
        if (listening) {
            if (partial.trim().isEmpty()) {
                endConvo();
                renderTalk();
            } else {
                try {
                    recognizer.stopListening();          // enough was said: send it
                } catch (Throwable t) {
                    String said = partial;
                    endListening();
                    heard(said);
                }
            }
            return;
        }
        if (waiting) {
            endConvo();
            stopAsk(true);
            return;
        }
        stopSpeaking();
        String canned = Env.cannedSpeech(getIntent());        // always null in release builds
        if (canned != null) {
            heard(canned);
            return;
        }
        convo = true;
        autoListen = false;
        listen();
    }

    /** Listens inside the app, on the talk screen; the system's own speech screen only where that is not possible. */
    private void listen() {
        if (screen != TALK || bot == null || waiting || listening || hearing) return;
        boolean inline = !inlineBroken;
        try {
            inline = inline && SpeechRecognizer.isRecognitionAvailable(this);
        } catch (Throwable t) {
            inline = false;
        }
        if (!inline && !canHear) {
            systemListen();
            return;
        }
        if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            if (autoListen) endConvo();
            else requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO}, REQ_MIC);
            return;
        }
        if (!inline) {
            record();
            return;
        }
        try {
            dropRecognizer();
            recognizer = SpeechRecognizer.createSpeechRecognizer(this);
            recognizer.setRecognitionListener(new Heard(recognizer));
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, s.he ? "he-IL" : "en-US");
            i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            i.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getPackageName());
            recognizer.startListening(i);
        } catch (Throwable t) {
            dropRecognizer();
            inlineBroken = true;
            if (canHear) record();
            else if (autoListen) endConvo();
            else systemListen();
            return;
        }
        listening = true;
        partial = "";
        if (note != null && !noteIsError) note = null;
        keepOn();
        renderTalk();
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        super.onRequestPermissionsResult(code, perms, res);
        if (code == REQ_FACE) {
            if (res.length > 0 && res[0] == android.content.pm.PackageManager.PERMISSION_GRANTED) FacePush.activate(this);
            return;
        }
        if (code != REQ_MIC || screen != TALK) return;
        if (res.length > 0 && res[0] == android.content.pm.PackageManager.PERMISSION_GRANTED) {
            convo = true;
            autoListen = false;
            listen();
        } else {
            systemListen();                                   // the system's speech screen has its own access to the microphone
        }
    }

    /** What the recognizer of one listen() reports; a recognizer that was dropped meanwhile is ignored. */
    private final class Heard implements RecognitionListener {
        private final SpeechRecognizer mine;

        Heard(SpeechRecognizer r) {
            mine = r;
        }

        private boolean stale() {
            return mine != recognizer || !listening;
        }

        private String first(Bundle b) {
            ArrayList<String> r = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            return r == null || r.isEmpty() || r.get(0) == null ? "" : r.get(0).trim();
        }

        @Override
        public void onPartialResults(Bundle b) {
            if (stale()) return;
            String t = first(b);
            if (t.isEmpty() || t.equals(partial)) return;
            if (partial.isEmpty()) {                          // the first words replace the previous answer
                answer = "";
                cards = null;
                note = null;
            }
            partial = t;
            heard = t;
            renderTalk();
        }

        @Override
        public void onResults(Bundle b) {
            if (stale()) return;
            String t = first(b);
            if (t.isEmpty()) t = partial.trim();
            endListening();
            if (t.isEmpty()) nothingHeard();
            else heard(t);
        }

        @Override
        public void onError(int code) {
            if (stale()) return;
            String said = partial.trim();
            boolean auto = autoListen;
            endListening();
            if (!said.isEmpty()) {
                heard(said);
            } else if (code == SpeechRecognizer.ERROR_NO_MATCH || code == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                nothingHeard();
            } else {                                          // listening inside the app does not work on this watch
                inlineBroken = true;
                if (canHear) {
                    autoListen = auto;
                    listen();
                    return;
                }
                endConvo();
                if (auto) renderTalk();
                else systemListen();
            }
        }

        @Override
        public void onRmsChanged(float db) {
            if (stale() || micBtn == null) return;
            float k = 1f + Math.max(0f, Math.min(10f, db)) * 0.018f;
            micBtn.setScaleX(k);
            micBtn.setScaleY(k);
        }

        @Override
        public void onReadyForSpeech(Bundle b) {
        }

        @Override
        public void onBeginningOfSpeech() {
        }

        @Override
        public void onBufferReceived(byte[] b) {
        }

        @Override
        public void onEndOfSpeech() {
        }

        @Override
        public void onEvent(int t, Bundle b) {
        }
    }

    /** Records the question; the server writes it down (see Recorder, Transport.hear). */
    private void record() {
        final Recorder r = new Recorder(h, new Recorder.Listener() {
            @Override
            public void onLevel(float level) {
                if (!listening || micBtn == null) return;
                micBtn.setScaleX(1f + level * 0.18f);
                micBtn.setScaleY(1f + level * 0.18f);
            }

            @Override
            public void onDone(byte[] wav) {
                if (!listening) return;
                endListening();
                if (wav == null) {
                    nothingHeard();
                    return;
                }
                hearing = true;
                hearReq = UUID.randomUUID().toString();
                keepOn();
                h.removeCallbacks(hearTimeout);
                h.postDelayed(hearTimeout, 90_000);
                renderTalk();
                transport.hear(hearReq, wav, s.he ? "he" : "en");
            }
        }, Env.pretendSpeechMs(getIntent()));
        recorder = r;
        listening = true;
        partial = "";
        if (note != null && !noteIsError) note = null;
        keepOn();
        renderTalk();
        r.start();
    }

    @Override
    public void onHeard(String r, String text, String error) {
        if (!hearing || r == null || !r.equals(hearReq)) return;
        boolean auto = autoListen;
        hearing = false;
        hearReq = null;
        h.removeCallbacks(hearTimeout);
        text = text == null ? "" : text.trim();
        if (error != null && !error.isEmpty()) {
            if (!"timeout".equals(error) && !"unreachable".equals(error)) {   // the server cannot write speech down
                canHear = false;
                prefs.edit().putBoolean("hear", false).apply();
            }
            endConvo();
            note = "unreachable".equals(error) || "timeout".equals(error) ? s.sendFailed() : s.notHeard();
            noteIsError = true;
            renderTalk();
        } else if (text.isEmpty()) {
            autoListen = auto;
            nothingHeard();
        } else {
            keepOn();
            heard(text);
        }
    }

    private void nothingHeard() {
        boolean auto = autoListen;
        endConvo();
        if (!auto) {
            note = s.notHeard();
            noteIsError = false;
        }
        renderTalk();
    }

    private void dropRecognizer() {
        SpeechRecognizer r = recognizer;
        recognizer = null;
        if (r == null) return;
        try {
            r.cancel();
        } catch (Throwable ignored) {
        }
        try {
            r.destroy();
        } catch (Throwable ignored) {
        }
    }

    private void endListening() {
        listening = false;
        dropRecognizer();
        if (recorder != null) {
            recorder.cancel();
            recorder = null;
        }
        keepOn();
    }

    /** The conversation is over: the next question starts with a tap on the microphone. */
    private void endConvo() {
        convo = false;
        autoListen = false;
        hearing = false;
        hearReq = null;
        h.removeCallbacks(hearTimeout);
        if (listening) endListening();
        else keepOn();
    }

    /** An answer was read aloud to its end: in a conversation the watch listens for the next question. */
    private void spoken() {
        if (!convo || screen != TALK || !resumed || waiting || listening || hearing) return;
        if (volBox != null && volBox.getParent() != null) {
            endConvo();
            return;
        }
        autoListen = true;
        listen();
    }

    /** The screen stays on while the watch listens, a bot answers, or a conversation goes on. */
    private void keepOn() {
        if (waiting || listening || hearing || convo) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    /** The system's speech screen, for a watch that cannot listen inside the app. */
    private void systemListen() {
        endConvo();
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, s.he ? "he-IL" : "en-US");
        i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        try {
            startActivityForResult(i, REQ_SPEECH);
        } catch (Throwable t) {                               // no speech recognizer on this watch
            note = s.noSpeech();
            noteIsError = true;
            renderTalk();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_SPEECH || screen != TALK) return;
        if (resultCode != RESULT_OK) return;                  // cancelled: leave the screen as it was
        ArrayList<String> r = data == null ? null : data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
        String t = r == null || r.isEmpty() || r.get(0) == null ? "" : r.get(0).trim();
        if (t.isEmpty()) {
            note = s.notHeard();
            noteIsError = false;
            renderTalk();
        } else {
            heard(t);
        }
    }

    private void heard(String text) {
        text = text == null ? "" : text.trim();
        if (text.isEmpty() || bot == null || waiting) return;
        if (listening) endListening();
        stopSpeaking();
        keepExchange();
        heard = text;
        answer = "";
        note = null;
        cards = null;
        approval = false;
        status = "thinking";
        waiting = true;
        req = UUID.randomUUID().toString();
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        armReplyTimeout();
        dots = 0;
        h.removeCallbacks(dotsTick);
        h.postDelayed(dotsTick, 450);
        renderTalk();
        talkScroll.post(() -> {
            if (talkScroll != null) talkScroll.scrollTo(0, 0);
        });
        transport.ask(req, str(bot, "id"), text);
    }

    private void armReplyTimeout() {
        h.removeCallbacks(replyTimeout);
        h.postDelayed(replyTimeout, Env.replyTimeoutMs(getIntent()));
    }

    private void finishWaiting() {
        waiting = false;
        approval = false;
        req = null;
        h.removeCallbacks(replyTimeout);
        h.removeCallbacks(dotsTick);
        keepOn();
    }

    private void stopAsk(boolean show) {
        if (bot != null) transport.stopBot(str(bot, "id"));
        finishWaiting();
        if (show) {
            if (answer.isEmpty()) {
                note = s.stopped();
                noteIsError = false;
            }
            renderTalk();
        }
    }

    @Override
    public void onReply(JSONObject f) {
        if (!waiting || req == null || !req.equals(str(f, "req"))) return;
        String t = clean(str(f, "text")), err = str(f, "error");
        if (!f.optBoolean("done")) {
            if (!t.isEmpty()) answer = t;
            approval = f.optBoolean("approval");
            String st = str(f, "status");
            if (!st.isEmpty()) status = st;
            armReplyTimeout();
            renderTalk();
            return;
        }
        finishWaiting();
        if (!err.isEmpty()) {
            endConvo();
            note = s.botError() + (err.length() <= 160 ? "\n" + err : "");
            noteIsError = true;
            renderTalk();
            return;
        }
        if (!t.isEmpty()) answer = t;
        JSONArray c = f.optJSONArray("cards");
        cards = c != null && c.length() > 0 ? c : null;
        if (answer.isEmpty() && cards == null) answer = s.doneNoText();
        renderTalk();
        // bring the question to the top so as much of the answer as possible is on screen
        talkScroll.post(() -> {
            if (talkScroll != null && (cards != null ? cardsBox : answerView).getBottom() > talkScroll.getHeight() - dp(80)) {
                autoScroll = true;
                talkScroll.scrollTo(0, Math.max(0, heardView.getTop() - dp(round ? 30 : 6)));
                autoScroll = false;
                topScrim.setAlpha(1f);
            }
        });
        speak(answer);
    }

    // ---------------------------------------------------------------- voice

    private Locale voiceLocale() {
        return s.he ? new Locale("he", "IL") : Locale.US;
    }

    private boolean hasVoice() {
        if (tts == null || !ttsReady) return false;
        try {
            return tts.isLanguageAvailable(voiceLocale()) >= TextToSpeech.LANG_AVAILABLE;
        } catch (Throwable t) {
            return false;
        }
    }

    /** Reads the answer aloud: the server's voice, brought by the phone; the watch's own voice if that fails. */
    private void speak(String text) {
        stopSpeaking();
        if (!voiceOn || text == null || text.trim().isEmpty()) {
            endConvo();     // nothing is read aloud: the next question starts with a tap
            return;
        }
        final String id = UUID.randomUUID().toString();
        voiceReq = id;
        voiceText = text.length() > 1100 ? text.substring(0, 1100) : text;
        h.postDelayed(voiceTimeout, 25_000);
        transport.say(id, voiceText);
    }

    private final Runnable voiceTimeout = () -> {
        if (voiceReq != null) onVoiceFailed(voiceReq);
    };

    @Override
    public void onVoice(String id, java.io.File audio) {
        if (id == null || !id.equals(voiceReq)) return;
        h.removeCallbacks(voiceTimeout);
        voiceReq = null;
        if (!voiceOn) return;
        try {
            player = new MediaPlayer();
            player.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
            player.setDataSource(audio.getPath());
            player.setOnCompletionListener(mp -> {
                stopPlayer();
                spoken();
            });
            player.prepare();
            if (volFixed()) player.setVolume(ownGain(), ownGain());
            try {
                louder = new android.media.audiofx.LoudnessEnhancer(player.getAudioSessionId());
                louder.setTargetGain(SPEECH_GAIN_MB);
                louder.setEnabled(true);
            } catch (Throwable t) {                           // not on every watch: the answer is played as it is
                louder = null;
            }
            player.start();
        } catch (Throwable t) {
            stopPlayer();
            ownVoice(voiceText);
        }
    }

    @Override
    public void onVoiceFailed(String id) {
        if (id == null || !id.equals(voiceReq)) return;
        h.removeCallbacks(voiceTimeout);
        voiceReq = null;
        ownVoice(voiceText);
    }

    private void ownVoice(String text) {
        if (!voiceOn || text == null || !hasVoice()) {
            endConvo();                                       // nothing is read aloud: the next question starts with a tap
            return;
        }
        try {
            tts.setLanguage(voiceLocale());
            Bundle params = null;
            if (volFixed()) {
                params = new Bundle();
                params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, ownGain());
            }
            tts.speak(text, TextToSpeech.QUEUE_FLUSH, params, "answer");
        } catch (Throwable t) {
            endConvo();
        }
    }

    private void stopPlayer() {
        try {
            if (louder != null) louder.release();
        } catch (Throwable ignored) {
        }
        louder = null;
        try {
            if (player != null) player.release();
        } catch (Throwable ignored) {
        }
        player = null;
    }

    private void stopSpeaking() {
        voiceReq = null;
        h.removeCallbacks(voiceTimeout);
        stopPlayer();
        try {
            if (tts != null) tts.stop();
        } catch (Throwable ignored) {
        }
    }

    // ---------------------------------------------------------------- volume

    /** A watch whose volume cannot be changed by apps: the answers are then made quieter by the app itself. */
    private boolean volFixed() {
        try {
            return audio == null || audio.isVolumeFixed();
        } catch (Throwable t) {
            return true;
        }
    }

    private int volMax() {
        return volFixed() ? 10 : Math.max(1, audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC));
    }

    /** 0 = the answers are not read aloud. */
    private int volLevel() {
        if (!voiceOn) return 0;
        return volFixed() ? Math.max(1, Math.min(10, prefs.getInt("vol", 10))) : audio.getStreamVolume(AudioManager.STREAM_MUSIC);
    }

    private float ownGain() {
        return Math.max(1, Math.min(10, prefs.getInt("vol", 10))) / 10f;
    }

    private void setVol(int n) {
        n = Math.max(0, Math.min(volMax(), n));
        if (n == volLevel() && (n > 0) == voiceOn) return;
        if (n == 0) {
            voiceOn = false;
            stopSpeaking();
        } else {
            voiceOn = true;
            if (volFixed()) {
                prefs.edit().putInt("vol", n).apply();
                try {
                    if (player != null) player.setVolume(ownGain(), ownGain());
                } catch (Throwable ignored) {
                }
            } else {
                try {
                    audio.setStreamVolume(AudioManager.STREAM_MUSIC, n, 0);
                } catch (Throwable ignored) {       // do not disturb can refuse it
                }
            }
        }
        prefs.edit().putBoolean("voice", voiceOn).apply();
        renderVolume();
    }

    private void renderVolume() {
        if (volBox == null) return;
        int n = volLevel(), max = volMax();
        volRing.set(n / (float) max);
        volNum.setText(String.valueOf(n));
        volNum.setTextColor(n > 0 ? TEXT : DIM);
        volIcon.setImageDrawable(new Icon(n > 0 ? Icon.SPEAKER : Icon.SPEAKER_OFF, n > 0 ? TEXT : DIM, s.he));
        volBox.setContentDescription(s.volume() + " " + n + "/" + max);
    }

    private void volTouched() {
        h.removeCallbacks(volHide);
        h.postDelayed(volHide, 4000);
    }

    /** The speaker button: how loud the answers are read, set with the crown / bezel or with the two buttons. */
    private void openVolume() {
        if (screen != TALK && screen != SETTINGS) return;
        if (volBox != null && volBox.getParent() != null) {
            hideVolume();
            return;
        }
        volBox = new FrameLayout(this);
        volBox.setBackgroundColor(0xFB0B0B0C);
        volBox.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);     // quieter on the left, louder on the right, in any language
        volBox.setOnClickListener(v -> hideVolume());
        volRing = new VolumeRing(this, dp(6), SURFACE_HI, ACCENT);
        volBox.addView(volRing, matchParent());

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER_HORIZONTAL);
        volIcon = new ImageView(this);
        col.addView(volIcon, new LinearLayout.LayoutParams(dp(22), dp(22)));
        volNum = text("", 30, TEXT);
        volNum.setTypeface(Typeface.DEFAULT_BOLD);
        volNum.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams nlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        nlp.topMargin = dp(4);
        nlp.bottomMargin = dp(8);
        col.addView(volNum, nlp);
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        TextView minus = volButton("\u2212", s.quieter());
        minus.setOnClickListener(v -> {
            setVol(volLevel() - 1);
            volTouched();
        });
        row.addView(minus);
        TextView plus = volButton("+", s.louder());
        plus.setOnClickListener(v -> {
            setVol(volLevel() + 1);
            volTouched();
        });
        ((LinearLayout.LayoutParams) plus.getLayoutParams()).leftMargin = dp(14);
        row.addView(plus);
        col.addView(row, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        volBox.addView(col, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));

        volAcc = 0f;
        root.addView(volBox, matchParent());
        renderVolume();
        volTouched();
    }

    private TextView volButton(String sign, String label) {
        TextView b = text(sign, 24, TEXT);
        b.setGravity(Gravity.CENTER);
        b.setBackground(circle(SURFACE_HI));
        b.setContentDescription(label);
        b.setLayoutParams(new LinearLayout.LayoutParams(dp(46), dp(46)));
        return b;
    }

    private void hideVolume() {
        h.removeCallbacks(volHide);
        if (volBox == null) return;
        root.removeView(volBox);
        volBox = null;
        if (screen == TALK && talkScroll != null) {
            renderTalk();
        }
    }

    // ---------------------------------------------------------------- keys

    /** On the volume screen the crown / bezel sets the volume: one step for each click of turning. */
    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent ev) {
        if (volBox != null && volBox.getParent() != null && ev.getAction() == MotionEvent.ACTION_SCROLL
                && ev.isFromSource(InputDevice.SOURCE_ROTARY_ENCODER)) {
            volAcc -= ev.getAxisValue(MotionEvent.AXIS_SCROLL);
            if (Math.abs(volAcc) >= 0.25f) {     // a bezel's click is a whole unit, a crown sends small parts of one
                setVol(volLevel() + (volAcc > 0 ? 1 : -1));
                volAcc = 0f;
            }
            volTouched();
            return true;
        }
        return super.dispatchGenericMotionEvent(ev);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent e) {
        if (keyCode == KeyEvent.KEYCODE_STEM_1 || keyCode == KeyEvent.KEYCODE_STEM_2 || keyCode == KeyEvent.KEYCODE_STEM_3) {
            if (screen == TALK && e.getRepeatCount() == 0 && !waiting) mainButton();
            return true;
        }
        return super.onKeyDown(keyCode, e);
    }

    private long lastBack;
    private float downX, downY;
    private long downAt;

    /**
     * "Back": the watch's back button, the system's back gesture, or a swipe to the right. Inside the app it goes one
     * screen back (the volume, a conversation, the dashboard, the settings, an update), and only from the list of
     * bots does it leave the app.
     */
    private void goBack() {
        long now = android.os.SystemClock.uptimeMillis();
        if (now - lastBack < 400) return;                 // one press may arrive twice (the button and the gesture)
        lastBack = now;
        if (volBox != null && volBox.getParent() != null) hideVolume();
        else if (screen == TALK || screen == DASH || screen == SETTINGS) backToList();
        else if (screen == UPDATE) leaveUpdate();
        else finish();
    }

    @Override
    public void onBackPressed() {     // Wear OS 3; from Android 13 on the system calls the callback registered in onCreate
        goBack();
    }

    /** A quick swipe to the right, mostly level: the watch's way of saying "back" (the system's own would close the app). */
    @Override
    public boolean dispatchTouchEvent(MotionEvent e) {
        int a = e.getActionMasked();
        if (a == MotionEvent.ACTION_DOWN) {
            downX = e.getX();
            downY = e.getY();
            downAt = e.getEventTime();
        } else if (a == MotionEvent.ACTION_UP && (volBox == null || volBox.getParent() == null)) {
            float dx = e.getX() - downX, dy = Math.abs(e.getY() - downY);
            int w = getResources().getDisplayMetrics().widthPixels;
            if (dx > w * 0.35f && dx > dy * 2.5f && e.getEventTime() - downAt < 700) {
                MotionEvent cancel = MotionEvent.obtain(e);
                cancel.setAction(MotionEvent.ACTION_CANCEL);       // not a tap on whatever was under the finger
                super.dispatchTouchEvent(cancel);
                cancel.recycle();
                goBack();
                return true;
            }
        }
        return super.dispatchTouchEvent(e);
    }

    // ---------------------------------------------------------------- helpers

    private void applyDirection() {
        root.setLayoutDirection(s.he ? View.LAYOUT_DIRECTION_RTL : View.LAYOUT_DIRECTION_LTR);
    }

    /** Scrolling with the rotating crown / bezel. */
    private void rotary(ScrollView sv) {
        sv.setFocusable(true);
        sv.setFocusableInTouchMode(true);
        sv.setDefaultFocusHighlightEnabled(false);
        sv.setOnGenericMotionListener((v, ev) -> {
            if (ev.getAction() == MotionEvent.ACTION_SCROLL && ev.isFromSource(InputDevice.SOURCE_ROTARY_ENCODER)) {
                float d = -ev.getAxisValue(MotionEvent.AXIS_SCROLL) * ViewConfiguration.get(this).getScaledVerticalScrollFactor();
                v.scrollBy(0, Math.round(d));
                return true;
            }
            return false;
        });
        sv.requestFocus();
    }

    private ImageView roundButton(int sizeDp, int fill, Icon icon, int padDp) {
        ImageView b = new ImageView(this);
        b.setPadding(dp(padDp), dp(padDp), dp(padDp), dp(padDp));
        if (icon != null) b.setImageDrawable(icon);
        b.setBackground(circle(fill));
        b.setLayoutParams(new LinearLayout.LayoutParams(dp(sizeDp), dp(sizeDp)));
        return b;
    }

    private RippleDrawable circle(int fill) {
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.OVAL);
        g.setColor(fill);
        GradientDrawable mask = new GradientDrawable();
        mask.setShape(GradientDrawable.OVAL);
        mask.setColor(0xFFFFFFFF);
        return new RippleDrawable(ColorStateList.valueOf(0x40FFFFFF), g, mask);
    }

    private RippleDrawable pill(int fill, int radius) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadius(radius);
        GradientDrawable mask = new GradientDrawable();
        mask.setColor(0xFFFFFFFF);
        mask.setCornerRadius(radius);
        return new RippleDrawable(ColorStateList.valueOf(0x30FFFFFF), g, mask);
    }

    private TextView text(String t, int sp, int color) {
        TextView v = new TextView(this);
        v.setText(t);
        v.setTextSize(sp);
        v.setTextColor(color);
        v.setIncludeFontPadding(false);
        // our own strings are in the UI language even when they start with a Latin word ("WitBox ...")
        v.setTextDirection(s.he ? View.TEXT_DIRECTION_RTL : View.TEXT_DIRECTION_LTR);
        return v;
    }

    private FrameLayout.LayoutParams matchParent() {
        return new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
    }

    private int dp(float v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    /** optString that treats a missing key and JSON null as "". */
    static String str(JSONObject o, String key) {
        return o == null || o.isNull(key) ? "" : o.optString(key, "");
    }

    /** The bots write Markdown; a watch shows (and reads aloud) plain text. */
    static String clean(String t) {
        if (t == null || t.isEmpty()) return "";
        t = t.replaceAll("```[a-zA-Z0-9]*\\n?", "");
        t = t.replaceAll("!?\\[([^\\]]*)\\]\\([^)]*\\)", "$1");
        t = t.replaceAll("(?m)^\\s{0,3}#{1,6}\\s+", "");
        t = t.replaceAll("(?m)^(\\s*)[-*]\\s+", "$1• ");
        t = t.replace("**", "").replace("__", "").replace("`", "");
        return t.trim();
    }
}
