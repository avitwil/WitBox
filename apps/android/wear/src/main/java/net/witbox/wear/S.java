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
    String connectingDirect() { return t("No phone nearby. Connecting directly…", "אין טלפון בקרבת מקום. מתחבר ישירות…"); }
    String directDown() { return t("No phone nearby, and the watch couldn't reach your WitBox server by itself.", "אין טלפון בקרבת מקום, והשעון לא הצליח להגיע לבד לשרת ה-WitBox."); }
    String noPhone() { return t("Can't reach the phone. Keep it nearby, with WitBox installed on it.", "אין חיבור לטלפון. ודאו שהוא קרוב ושמותקן בו WitBox."); }
    String noAnswer() { return t("WitBox on the phone isn't answering. Open it once on the phone.", "WitBox בטלפון לא עונה. פתחו אותו פעם אחת בטלפון."); }
    String noServer() { return t("WitBox on the phone isn't connected to your server.", "WitBox בטלפון לא מחובר לשרת שלכם."); }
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
    String louder() { return t("Louder", "הגברה"); }
}
