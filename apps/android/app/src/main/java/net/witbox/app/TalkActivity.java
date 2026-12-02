package net.witbox.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.util.ArrayList;
import java.util.Locale;

/**
 * The small sheet that opens from the Talk widget: speak (or write) one thing to a bot and get
 * the answer, without opening the whole app. The conversation itself is the bot's normal chat,
 * so everything said here is also there.
 */
public class TalkActivity extends Activity {
    static final String EXTRA_BOT = "bot";
    static final String EXTRA_VOICE = "voice";
    /** Words to send to the bot at once: a button of a dashboard widget on the home screen was tapped (BoardWidget). */
    static final String EXTRA_SAY = "say";

    private String botId = "";
    private boolean he = true, voice, alive, busy, listening;
    private int turn; // answers of an older question are ignored
    private JSONObject bot;

    private ImageView face, mic, kbd, stop;
    private TextView name, heard, reply, status;
    private EditText input;
    private LinearLayout inputRow;
    private ScrollView scroll;

    private SpeechRecognizer recognizer;
    private MediaPlayer player;
    private TextToSpeech tts;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        alive = true;
        if (b != null) getIntent().removeExtra(EXTRA_SAY); // the sheet is being rebuilt: those words were sent already
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        build();
        start(getIntent());
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        start(i);
    }

    private int dp(float v) {
        return Widgets.dp(this, v);
    }

    private String L(String h, String e) {
        return he ? h : e;
    }

    private ImageView button(int icon, int bg, int sizeDp, int padDp, String label) {
        ImageView v = new ImageView(this);
        v.setImageResource(icon);
        if (bg != 0) v.setBackgroundResource(bg);
        v.setPadding(dp(padDp), dp(padDp), dp(padDp), dp(padDp));
        v.setContentDescription(label);
        v.setLayoutParams(new LinearLayout.LayoutParams(dp(sizeDp), dp(sizeDp)));
        return v;
    }

    private void build() {
        FrameLayout root = new FrameLayout(this);
        root.setOnClickListener(v -> finish());
        root.setFitsSystemWindows(true);

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackgroundResource(R.drawable.sheet_bg);
        card.setPadding(dp(18), dp(16), dp(18), dp(16));
        card.setClickable(true);
        FrameLayout.LayoutParams clp = new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM);
        clp.setMargins(dp(10), dp(10), dp(10), dp(14));
        root.addView(card, clp);

        LinearLayout head = new LinearLayout(this);
        head.setGravity(Gravity.CENTER_VERTICAL);
        face = new ImageView(this);
        head.addView(face, new LinearLayout.LayoutParams(dp(40), dp(40)));
        name = new TextView(this);
        name.setTextSize(17);
        name.setTextColor(0xFFF2F2F3);
        name.setTypeface(Typeface.DEFAULT_BOLD);
        name.setPadding(dp(10), 0, dp(10), 0);
        name.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
        head.addView(name, new LinearLayout.LayoutParams(0, -2, 1));
        ImageView chat = button(R.drawable.ic_chat, 0, 40, 9, "chat");
        chat.setOnClickListener(v -> {
            startActivity(new Intent(this, MainActivity.class).setAction(Intent.ACTION_VIEW)
                    .putExtra(MainActivity.EXTRA_URL, "/#/bot/" + botId)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP));
            finish();
        });
        head.addView(chat);
        ImageView close = button(R.drawable.ic_close, 0, 40, 9, "close");
        close.setOnClickListener(v -> finish());
        head.addView(close);
        card.addView(head);

        heard = new TextView(this);
        heard.setTextSize(14);
        heard.setTextColor(0xFFA3A3AB);
        heard.setPadding(0, dp(12), 0, 0);
        heard.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
        heard.setTextDirection(View.TEXT_DIRECTION_FIRST_STRONG_LTR); // "12 × 12 = 144" reads left to right also in a Hebrew sheet
        heard.setVisibility(View.GONE);
        card.addView(heard);

        reply = new TextView(this);
        reply.setTextSize(16);
        reply.setTextColor(0xFFF2F2F3);
        reply.setLineSpacing(0, 1.15f);
        reply.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
        reply.setTextDirection(View.TEXT_DIRECTION_FIRST_STRONG_LTR); // "12 × 12 = 144" reads left to right also in a Hebrew sheet
        reply.setTextIsSelectable(true);
        scroll = new ScrollView(this) {
            @Override
            protected void onMeasure(int w, int h) { // grows with the answer up to a third of the screen
                super.onMeasure(w, MeasureSpec.makeMeasureSpec(getResources().getDisplayMetrics().heightPixels / 3, MeasureSpec.AT_MOST));
            }
        };
        scroll.addView(reply);
        scroll.setPadding(0, dp(8), 0, 0);
        scroll.setVisibility(View.GONE);
        card.addView(scroll, new LinearLayout.LayoutParams(-1, -2));

        status = new TextView(this);
        status.setTextSize(13.5f);
        status.setTextColor(0xFF8C8C98);
        status.setPadding(0, dp(12), 0, dp(4));
        status.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
        card.addView(status);

        inputRow = new LinearLayout(this);
        inputRow.setGravity(Gravity.CENTER_VERTICAL);
        input = new EditText(this);
        input.setTextSize(16);
        input.setTextColor(0xFFF2F2F3);
        input.setHintTextColor(0xFF6D6D76);
        input.setBackgroundResource(R.drawable.widget_card);
        input.setPadding(dp(14), dp(11), dp(14), dp(11));
        input.setMaxLines(4);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.setImeOptions(EditorInfo.IME_ACTION_SEND);
        input.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
        inputRow.addView(input, new LinearLayout.LayoutParams(0, -2, 1));
        ImageView send = button(R.drawable.ic_send, R.drawable.mic_bg, 46, 12, "send");
        ((LinearLayout.LayoutParams) send.getLayoutParams()).setMarginStart(dp(8));
        send.setOnClickListener(v -> sendTyped());
        inputRow.addView(send);
        inputRow.setVisibility(View.GONE);
        card.addView(inputRow);

        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER);
        bar.setPadding(0, dp(12), 0, dp(6));
        bar.setClipChildren(false); // the microphone grows a little while it listens
        bar.setClipToPadding(false);
        card.setClipChildren(false);
        card.setClipToPadding(false);
        kbd = button(R.drawable.ic_keyboard, R.drawable.round_btn, 46, 11, "write");
        kbd.setOnClickListener(v -> typeMode());
        bar.addView(kbd);
        mic = button(R.drawable.ic_mic, R.drawable.mic_bg, 66, 17, "speak");
        LinearLayout.LayoutParams mlp = (LinearLayout.LayoutParams) mic.getLayoutParams();
        mlp.setMarginStart(dp(22));
        mlp.setMarginEnd(dp(22));
        mic.setOnClickListener(v -> {
            if (listening) stopListening(true);
            else listen();
        });
        bar.addView(mic);
        stop = button(R.drawable.ic_stop, R.drawable.round_btn, 46, 13, "stop");
        stop.setOnClickListener(v -> stopTurn());
        stop.setVisibility(View.INVISIBLE);
        bar.addView(stop);
        card.addView(bar);

        setContentView(root, new ViewGroup.LayoutParams(-1, -1));
    }

    private void start(Intent i) {
        stopAudio();
        stopListening(false);
        turn++;
        busy = false;
        JSONObject sum = Widgets.cached(this);
        he = Widgets.he(sum);
        String id = i == null ? null : i.getStringExtra(EXTRA_BOT);
        botId = id == null || id.isEmpty() ? Widgets.selected(this, sum) : id;
        voice = i == null || i.getBooleanExtra(EXTRA_VOICE, true);
        bot = Widgets.bot(sum, botId);
        ((View) name.getParent().getParent().getParent()).setLayoutDirection(he ? View.LAYOUT_DIRECTION_RTL : View.LAYOUT_DIRECTION_LTR);
        if (bot == null) {
            name.setText("WitBox");
            status.setText(L("פתח את WitBox פעם אחת כדי שהווידג׳ט יכיר את הבוטים שלך.", "Open WitBox once so the widget knows your bots."));
            mic.setEnabled(false);
            kbd.setEnabled(false);
            return;
        }
        face.setImageBitmap(Faces.draw(bot, dp(40), 0, 0));
        name.setText(bot.optString("name"));
        input.setHint(L("כתוב ל" + bot.optString("name") + "…", "Write to " + bot.optString("name") + "…"));
        heard.setVisibility(View.GONE);
        scroll.setVisibility(View.GONE);
        stop.setVisibility(View.INVISIBLE);
        String say = i == null ? null : i.getStringExtra(EXTRA_SAY);
        if (say != null && !say.trim().isEmpty()) { // from a button on the home screen: nothing to ask the user, the words go out as they are
            i.removeExtra(EXTRA_SAY);
            inputRow.setVisibility(View.GONE);
            hideKeyboard();
            send(say.trim(), false, true);
        } else if (voice) listen();
        else typeMode();
    }

    // ---- writing --------------------------------------------------------------------------

    private void typeMode() {
        stopListening(false);
        stopAudio();
        inputRow.setVisibility(View.VISIBLE);
        if (!busy) status.setText("");
        input.requestFocus();
        input.postDelayed(() -> {
            InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            if (imm != null && alive) imm.showSoftInput(input, 0);
        }, 150);
    }

    private void sendTyped() {
        String t = input.getText().toString().trim();
        if (t.isEmpty() || busy) return;
        input.setText("");
        send(t, false);
    }

    // ---- listening ------------------------------------------------------------------------

    private void listen() {
        if (busy || bot == null) return;
        stopAudio();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 7);
            return;
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            status.setText(L("במכשיר הזה אין זיהוי דיבור. אפשר לכתוב.", "This device has no speech recognition. You can write instead."));
            typeMode();
            return;
        }
        inputRow.setVisibility(View.GONE);
        hideKeyboard();
        try {
            if (recognizer == null) {
                recognizer = SpeechRecognizer.createSpeechRecognizer(this);
                recognizer.setRecognitionListener(new Listener());
            }
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE, he ? "he-IL" : "en-US")
                    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getPackageName());
            recognizer.startListening(i);
            listening = true;
            mic.setScaleX(1.1f);
            mic.setScaleY(1.1f);
            heard.setVisibility(View.GONE);
            status.setText(L("מקשיב…", "Listening…"));
        } catch (Throwable t) {
            listening = false;
            status.setText(L("לא הצלחתי להפעיל את המיקרופון. אפשר לכתוב.", "Could not start the microphone. You can write instead."));
            typeMode();
        }
    }

    private void micIdle() {
        if (mic == null) return;
        mic.setScaleX(1f);
        mic.setScaleY(1f);
    }

    private void stopListening(boolean say) {
        if (recognizer != null && listening) {
            try {
                recognizer.cancel();
            } catch (Throwable ignored) {
            }
        }
        listening = false;
        micIdle();
        if (say && !busy) status.setText(L("הקש על המיקרופון כדי לדבר", "Tap the microphone to speak"));
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        if (code != 7) return;
        if (res.length > 0 && res[0] == PackageManager.PERMISSION_GRANTED) listen();
        else {
            status.setText(L("בלי הרשאת מיקרופון אפשר רק לכתוב.", "Without the microphone permission you can only write."));
            typeMode();
        }
    }

    private final class Listener implements RecognitionListener {
        @Override
        public void onPartialResults(Bundle b) {
            String t = first(b);
            if (!t.isEmpty() && listening) {
                heard.setVisibility(View.VISIBLE);
                heard.setText(t);
            }
        }

        @Override
        public void onResults(Bundle b) {
            String t = first(b);
            listening = false;
            micIdle();
            if (t.isEmpty()) status.setText(L("לא שמעתי. הקש על המיקרופון ונסה שוב.", "I did not catch that. Tap the microphone and try again."));
            else send(t, true);
        }

        @Override
        public void onError(int e) {
            if (!listening) return;
            listening = false;
            micIdle();
            status.setText(e == SpeechRecognizer.ERROR_NETWORK || e == SpeechRecognizer.ERROR_NETWORK_TIMEOUT || e == SpeechRecognizer.ERROR_SERVER
                    ? L("זיהוי הדיבור לא זמין כרגע. אפשר לכתוב.", "Speech recognition is not available right now. You can write instead.")
                    : L("לא שמעתי. הקש על המיקרופון ונסה שוב.", "I did not catch that. Tap the microphone and try again."));
        }

        private String first(Bundle b) {
            ArrayList<String> l = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            return l == null || l.isEmpty() || l.get(0) == null ? "" : l.get(0).trim();
        }

        @Override public void onReadyForSpeech(Bundle b) {}
        @Override public void onBeginningOfSpeech() {}
        @Override public void onRmsChanged(float v) {}
        @Override public void onBufferReceived(byte[] b) {}
        @Override public void onEndOfSpeech() {}
        @Override public void onEvent(int t, Bundle b) {}
    }

    // ---- asking ---------------------------------------------------------------------------

    private void send(final String text, final boolean spoken) {
        send(text, spoken, false);
    }

    /** @param button the words of a button on the home screen: its widget is redrawn when the bot is done, also if this sheet was closed meanwhile */
    private void send(final String text, final boolean spoken, final boolean button) {
        if (busy || bot == null) return;
        busy = true;
        final int my = ++turn;
        final String who = bot.optString("name");
        heard.setVisibility(View.VISIBLE);
        heard.setText(text);
        scroll.setVisibility(View.GONE);
        reply.setText("");
        status.setText(L(who + " חושב…", who + " is thinking…"));
        stop.setVisibility(View.VISIBLE);
        hideKeyboard();
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        new Thread(() -> {
            JSONObject r;
            try {
                r = Api.ask(getApplicationContext(), botId, text, spoken, "phone", f -> {
                    if (my != turn) return false;
                    if (!alive) return button;
                    runOnUiThread(() -> {
                        if (my != turn) return;
                        if (f.optBoolean("approval")) status.setText(L(who + " מחכה לאישור שלך. פתח את הצ׳אט כדי לאשר.", who + " is waiting for your approval. Open the chat to answer."));
                        else if ("working".equals(f.optString("status"))) status.setText(L(who + " עובד על זה…", who + " is working on it…"));
                    });
                    return true;
                });
            } catch (Throwable t) {
                r = new JSONObject();
                try {
                    r.put("error", String.valueOf(t.getMessage()));
                } catch (Throwable ignored) {
                }
            }
            final JSONObject res = r;
            if (button && !alive) Widgets.refresh(getApplicationContext());
            runOnUiThread(() -> {
                if (!alive || my != turn) return;
                busy = false;
                stop.setVisibility(View.INVISIBLE);
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                String err = res.optString("error"), ans = res.optString("text");
                if (!err.isEmpty() && ans.isEmpty()) {
                    status.setText("no server".equals(err) ? L("WitBox לא מחובר לשרת.", "WitBox is not connected to a server.")
                            : L("לא הצלחתי להגיע לשרת (" + err + "). האם Tailscale מחובר?", "Could not reach the server (" + err + "). Is Tailscale connected?"));
                    return;
                }
                if (ans.isEmpty()) {
                    status.setText(L(who + " סיים בלי תשובה. הפרטים בצ׳אט.", who + " finished without an answer. The details are in the chat."));
                } else {
                    scroll.setVisibility(View.VISIBLE);
                    reply.setText(ans);
                    scroll.scrollTo(0, 0);
                    status.setText("");
                    if (spoken) speak(ans);
                }
                Widgets.refresh(this);
            });
        }, "witbox-ask").start();
    }

    private void stopTurn() {
        if (!busy) return;
        turn++;
        busy = false;
        stop.setVisibility(View.INVISIBLE);
        status.setText(L("נעצר.", "Stopped."));
        final String id = botId;
        Widgets.IO.execute(() -> {
            try {
                Api.post(getApplicationContext(), "/api/mobile/stop", new JSONObject().put("botId", id));
            } catch (Throwable ignored) {
            }
        });
    }

    // ---- speaking the answer: the server's own voice, else the phone's --------------------------

    private void speak(final String text) {
        final int my = turn;
        final String say = text.length() > 1100 ? text.substring(0, 1100) : text;
        new Thread(() -> {
            try {
                byte[] audio = Api.postRaw(getApplicationContext(), "/api/tts", new JSONObject().put("text", say));
                final File f = new File(getCacheDir(), "talk-voice");
                try (FileOutputStream o = new FileOutputStream(f)) {
                    o.write(audio);
                }
                runOnUiThread(() -> {
                    if (!alive || my != turn || busy || listening) return;
                    try {
                        stopAudio();
                        player = new MediaPlayer();
                        player.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
                        player.setDataSource(f.getPath());
                        player.prepare();
                        player.start();
                    } catch (Throwable t) {
                        phoneVoice(say, my);
                    }
                });
            } catch (Throwable t) {
                runOnUiThread(() -> phoneVoice(say, my));
            }
        }, "witbox-tts").start();
    }

    private void phoneVoice(final String text, final int my) {
        if (!alive || my != turn || busy || listening) return;
        try {
            if (tts != null) {
                tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "a");
                return;
            }
            tts = new TextToSpeech(getApplicationContext(), st -> {
                if (st != TextToSpeech.SUCCESS || tts == null || !alive || my != turn) return;
                try {
                    Locale l = he ? new Locale("he", "IL") : Locale.US;
                    if (tts.isLanguageAvailable(l) >= TextToSpeech.LANG_AVAILABLE) {
                        tts.setLanguage(l);
                        tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "a");
                    }
                } catch (Throwable ignored) {
                }
            });
        } catch (Throwable ignored) {
        }
    }

    private void stopAudio() {
        try {
            if (player != null) {
                player.release();
                player = null;
            }
        } catch (Throwable ignored) {
        }
        try {
            if (tts != null) tts.stop();
        } catch (Throwable ignored) {
        }
    }

    private void hideKeyboard() {
        InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
        if (imm != null) imm.hideSoftInputFromWindow(input.getWindowToken(), 0);
    }

    @Override
    protected void onDestroy() {
        alive = false;
        stopAudio();
        try {
            if (recognizer != null) recognizer.destroy();
        } catch (Throwable ignored) {
        }
        try {
            if (tts != null) tts.shutdown();
        } catch (Throwable ignored) {
        }
        tts = null;
        super.onDestroy();
    }
}
