package net.witbox.wear;

/**
 * UI strings, picked in code: the watch UI follows the language of the WitBox server ("lang" in
 * the summary), because that is the language the bots answer in, not the watch's own locale.
 */
final class S {
    final boolean he;

    S(boolean hebrew) {
        he = hebrew;
    }

    private String t(String en, String iw) {
        return he ? iw : en;
    }

    String chooseBot() { return t("Choose a bot", "בחרו בוט"); }
    String connecting() { return t("Connecting to the phone…", "מתחבר לטלפון…"); }
    String histLoading() { return t("Loading the conversation…", "טוען את השיחה…"); }
    String histFailed() { return t("The conversation did not load. Tap to try again", "השיחה לא נטענה. הקישו כדי לנסות שוב"); }
    String histEarlier() { return t("Earlier messages", "הודעות קודמות"); }
    String tryPhone() { return t("Connecting through the phone…", "מתחבר דרך הטלפון…"); }
    String tryWifi() { return t("Connecting: Wi-Fi…", "מתחבר: Wi-Fi…"); }
    String tryCell() { return t("No Wi-Fi. Trying mobile data…", "אין Wi-Fi. מנסה רשת סלולרית…"); }
    String via(String how) { return "phone".equals(how) ? t("Connected through the phone", "מחובר כרגע דרך הטלפון") : "wifi".equals(how) ? t("Connected through Wi-Fi", "מחובר כרגע דרך Wi-Fi") : t("Connected through mobile data", "מחובר כרגע דרך רשת סלולרית"); }
    String connectingDirect() { return t("Connecting to your server…", "מתחבר לשרת שלכם…"); }
    String directDown() { return t("No phone nearby, and the watch couldn't reach your WitBox server by itself.", "אין טלפון בקרבת מקום, והשעון לא הצליח להגיע לבד לשרת ה-WitBox."); }
    String noPhone() { return t("Can't reach the phone. Keep it nearby, with WitBox installed on it.", "אין חיבור לטלפון. ודאו שהוא קרוב ושמותקן בו WitBox."); }
    String noAnswer() { return t("WitBox on the phone isn't answering. Open it once on the phone.", "WitBox בטלפון לא עונה. פתחו אותו פעם אחת בטלפון."); }
    String noServer() { return t("WitBox on the phone isn't connected to your server.", "WitBox בטלפון לא מחובר לשרת שלכם."); }
    String newWatch() { return t("Approve this watch in WitBox on your phone.", "אשרו את השעון הזה ב-WitBox בטלפון."); }
    String serverDown() { return t("The phone can't reach your WitBox server right now.", "הטלפון לא מצליח להגיע כרגע לשרת ה-WitBox."); }
    String noBots() { return t("There are no bots yet.", "אין עדיין בוטים."); }
    String retry() { return t("Tap to try again", "הקישו כדי לנסות שוב"); }
    String hint() { return t("Tap the microphone and speak", "הקישו על המיקרופון ודברו"); }
    String listening() { return t("Listening…", "מקשיב…"); }
    String moment() { return t("One moment…", "רגע…"); }
    String thinking() { return t("Thinking", "בחשיבה"); }
    String working() { return t("Working", "בעבודה"); }
    String approval() { return t("Waiting for your approval on the phone", "ממתין לאישור שלך בטלפון"); }
    String timeout() { return t("No answer yet. Check the phone.", "עדיין אין תשובה. בדקו בטלפון."); }
    String stopped() { return t("Stopped.", "נעצר."); }
    String noSpeech() { return t("Speech recognition isn't available on this watch.", "זיהוי דיבור לא זמין בשעון הזה."); }
    String notHeard() { return t("Didn't catch that. Tap the microphone and try again.", "לא שמעתי. הקישו על המיקרופון ונסו שוב."); }
    String sendFailed() { return t("Couldn't send to the phone. Keep it nearby and try again.", "השליחה לטלפון נכשלה. ודאו שהוא קרוב ונסו שוב."); }
    String botError() { return t("The bot couldn't answer.", "הבוט לא הצליח לענות."); }
    String doneNoText() { return t("Done.", "בוצע."); }
    String mic() { return t("Speak", "דיבור"); }
    String stop() { return t("Stop", "עצירה"); }
    String bots() { return t("Bots", "בוטים"); }
    String update() { return t("Update", "עדכון"); }
    String updating() { return t("Updating WitBox…", "מעדכן את WitBox…"); }
    String updDownload() { return t("The phone is downloading", "הטלפון מוריד"); }
    String updSend() { return t("Coming from the phone", "מגיע מהטלפון"); }
    String updNet() { return t("Looking for a fast network…", "מחפש רשת מהירה…"); }
    String updFetch(boolean cell) { return cell ? t("Downloading over mobile data", "מוריד ברשת הסלולרית") : t("Downloading over Wi-Fi", "מוריד ב-Wi-Fi"); }
    String updBluetooth() { return t("Coming over Bluetooth…", "מגיע בבלוטות׳…"); }
    String updAsk(long mb) { return t("No Wi-Fi. Use mobile data (" + mb + " MB)?", "אין Wi-Fi. להוריד " + mb + "MB בסלולרי?"); }
    String updCell() { return t("Mobile data", "סלולרי"); }
    String updBt() { return t("Bluetooth (slow)", "בלוטות׳ (איטי)"); }
    String updInstall() { return t("Installing… WitBox will close", "מתקין… WitBox ייסגר"); }
    String updConfirm() { return t("Tap to approve the update", "הקישו כדי לאשר את העדכון"); }
    String updFailed() { return t("The update didn't work.", "העדכון לא הצליח."); }
    String updUnsupported() { return t("This watch doesn't let WitBox update itself. Install the new version from a computer.", "השעון הזה לא מאפשר ל-WitBox לעדכן את עצמו. התקינו את הגרסה החדשה מהמחשב."); }
    String updCancelled() { return t("The update was cancelled.", "העדכון בוטל."); }
    String back() { return t("Tap to go back", "הקישו כדי לחזור"); }
    String speaker() { return t("Volume", "עוצמת קול"); }
    String volume() { return t("Volume", "עוצמת קול"); }
    String quieter() { return t("Quieter", "הנמכה"); }
    String dashWaiting() { return t("The data comes from the phone. Keep it nearby.", "הנתונים מגיעים מהטלפון. ודאו שהוא קרוב."); }
    String dashEmpty() { return t("Nothing is shown on the watch yet. Ask a bot: \"add to my watch…\"", "עדיין אין מה להציג בשעון. בקשו מבוט: \"תוסיף לשעון…\""); }
    String settings() { return t("Settings", "הגדרות"); }
    String setFace() { return t("WitBox watch face", "פני שעון של WitBox"); }
    String on() { return t("On", "פועל"); }
    String off() { return t("Off", "כבוי"); }
    String setFaceNo() { return t("This watch can't install a face from an app. Wear OS 6 is needed", "השעון הזה לא מתקין פני שעון מאפליקציה. נדרש Wear OS 6"); }
    String setStyle() { return t("Style", "סגנון"); }
    String setColor() { return t("Colour", "צבע"); }
    String styleName(String k) { return "minimal".equals(k) ? t("Minimal", "נקי") : "corners".equals(k) ? t("Corners", "פינות") : "bold".equals(k) ? t("Bold", "מודגש") : t("Orbit", "מסלול"); }
    String colorName(String k) { return "blue".equals(k) ? t("Blue", "כחול") : "green".equals(k) ? t("Green", "ירוק") : "purple".equals(k) ? t("Purple", "סגול") : "yellow".equals(k) ? t("Yellow", "צהוב") : "white".equals(k) ? t("White", "לבן") : t("Coral", "כתום"); }
    String setTiles() { return t("Tiles", "כרטיסים"); }
    String setTilesHow() { return t("Swipe from the watch face to the last tile and tap +", "החליקו מפני השעון עד הכרטיס האחרון והקישו +"); }
    String setBots() { return t("Bots shown", "בוטים מוצגים"); }
    String setUpdate() { return t("Update", "עדכון"); }
    String setCheck() { return t("Check for an update", "בדיקת עדכון"); }
    String setCheckHow() { return t("Compares with the version on your server", "משווה לגרסה שבשרת שלכם"); }
    String setChecking() { return t("Asking your server…", "שואל את השרת…"); }
    String setCheckFail() { return t("No answer from the server", "אין תשובה מהשרת"); }
    String setSame(String v) { return t("Your server has " + v + ": up to date", "בשרת שלכם " + v + ": מעודכן"); }
    String setUpdateTo(String v) { return t("Update to " + v, "עדכון לגרסה " + v); }
    String setUpdateHow() { return t("Your server has a newer version", "בשרת שלכם יש גרסה חדשה"); }
    String setUpToDate() { return t("up to date", "מעודכן"); }
    String setNewer(String v) { return t("Version " + v + " is ready. Tap to update", "גרסה " + v + " מוכנה. הקישו לעדכון"); }
    String setLock() { return t("Values on a locked watch", "ערכים כשהשעון נעול"); }
    String lockName(boolean show) { return show ? t("Shown", "מוצגים") : t("Hidden", "מוסתרים"); }
    String setCell() { return t("Update over mobile data", "עדכון בסלולרי"); }
    String cellName(String k) { return "always".equals(k) ? t("Always", "תמיד") : "never".equals(k) ? t("Never", "אף פעם") : t("Ask every time", "לשאול כל פעם"); }
    String setNet() { return t("Tailscale connection", "חיבור ל-Tailscale"); }
    String setNetOn() { return t("Connected: the watch reaches the server without the phone", "מחובר: השעון מגיע לשרת גם בלי הטלפון"); }
    String setNetTap() { return t("Tap to connect. The sign-in opens on the phone", "הקישו כדי להתחבר. ההתחברות נפתחת בטלפון"); }
    String setNetWait() { return t("Approve the sign-in on the phone", "אשרו את ההתחברות בטלפון"); }
    String setNetNo() { return t("Not available in this watch app", "לא זמין באפליקציית השעון הזאת"); }
    String louder() { return t("Louder", "הגברה"); }
}
