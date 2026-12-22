<div dir="rtl">

# התקנת WitBox

ל-WitBox שני חלקים. ה**שרת** הוא המקום שבו הבוטים חיים: מחשב אחד שנשאר דלוק. ה**אפליקציה** היא חלון שמתחבר
לשרת; מתקינים אותה בכמה מכשירים שרוצים (או פשוט משתמשים בדפדפן). אפשר להתקין אחד מהם או את שניהם, בלינוקס
וב-Windows, בהתקנה גרפית או מהטרמינל.

[English](INSTALL.md)

## 1. המסלולים

### גרפי
מורידים את אפליקציית WitBox מ[הגרסה האחרונה](https://github.com/avitwil/WitBox/releases/latest) ופותחים אותה:

| מערכת | קובץ |
|---|---|
| Windows | <span dir="ltr">`WitBox-Setup.exe`</span> (למשתמש הנוכחי, בלי הרשאות מנהל). גם: <span dir="ltr">`winget install AviTwil.WitBox`</span>, אחרי שהחבילה תאושר. |
| Debian / Ubuntu / Mint / Kali | <span dir="ltr">`sudo apt install ./witbox-app_<version>_amd64.deb`</span> |
| Fedora | <span dir="ltr">`sudo dnf install --nogpgcheck ./witbox-app-<version>-1.x86_64.rpm`</span> (החבילה לא חתומה) |
| openSUSE | אותו קובץ: <span dir="ltr">`sudo zypper install --allow-unsigned-rpm ./witbox-app-<version>-1.x86_64.rpm`</span> |
| כל לינוקס | <span dir="ltr">`witbox-linux-x86_64`</span> (מריצים כמו שהוא; דורש GTK 3 ו-WebKitGTK 4.1), או <span dir="ltr">`./install.sh --app-only`</span> |

חבילת ה-`.rpm` מציינת את התלויות שלה בשמות של Fedora (<span dir="ltr">`gtk3`, `webkit2gtk4.1`</span>). היא נוסתה רק
ב-Fedora; ב-openSUSE ובמשפחת RHEL ייתכן שהשמות האלה לא יימצאו. אם מנהל החבילות מסרב להתקין אותה, משתמשים
ב-<span dir="ltr">`./install.sh --app-only`</span> או בקובץ <span dir="ltr">`witbox-linux-x86_64`</span>, ומתקינים GTK 3 ו-WebKitGTK 4.1
מההפצה. חבילת ה-`.rpm` נבנית רק כשבמחשב שבונה את הגרסה יש `rpmbuild`, ולכן ייתכן שגרסה תצא בלעדיה.

באפליקציה בוחרים להקים שרת על המחשב הזה (או פותחים את חלון ההתקנה ישירות: בלינוקס <span dir="ltr">`witbox-app --setup`</span>
אחרי התקנה מחבילה או עם <span dir="ltr">`--app-only`</span>, <span dir="ltr">`./witbox-linux-x86_64 --setup`</span> לקובץ הבודד,
וב-Windows <span dir="ltr">`WitBox.exe --setup`</span>). חלון ההתקנה שואל את אותן שאלות של המתקין שלמטה, מריץ אותו,
מציג כל שלב, מבקש את סיסמת המנהל פעם אחת, ואז פותח את אשף ההגדרה.

### שורה אחת בטרמינל

<div dir="ltr">

```bash
# Linux
curl -fsSL https://witbox.avitwil.io/install.sh -o install.sh && bash install.sh
```
```powershell
# Windows (PowerShell)
irm https://witbox.avitwil.io/install.ps1 | iex
```

</div>

שתיהן שואלות מה להתקין (שרת, אפליקציה או שניהם) ואיפה, מורידות את הגרסה האחרונה מ-GitHub ובודקות כל קובץ שהן
מורידות ממנה מול ה-`SHA256SUMS` של הגרסה לפני השימוש בו. הבדיקה נכשלת בצורה סגורה: קובץ שאינו תואם, שאינו ברשימה,
או שבא מגרסה בלי `SHA256SUMS` נמחק וההתקנה נעצרת (רק רכיב הרשת האופציונלי של האפליקציה פשוט לא מותקן במקרה כזה).
<span dir="ltr">`witbox update`</span> בודקת את <span dir="ltr">`install.sh`</span> שהיא מורידה מול ה-`SHA256SUMS` של אותה גרסה לפני שהיא מריצה אותו.

החל מ-1.26.8 ה-`SHA256SUMS` של הגרסה חתום בעצמו על ידי המפרסם (<span dir="ltr">`SHA256SUMS.sig`</span>, <span dir="ltr">ECDSA P-256</span>), במפתח שאינו נשמר
ב-GitHub ולא באתר. המתקינים, <span dir="ltr">`witbox update`</span> וה"עדכון" של השרת עצמו מקבלים גרסה רק כשהחתימה נכונה, כך שגרסה
נחשבת של WitBox בזכות המפתח ולא בזכות המקום שממנו הורדה. המפתח הציבורי נמצא במתקינים וב-<span dir="ltr">`server/release-key.mjs`</span>.
בדיקה ידנית:
<span dir="ltr">`openssl base64 -d -A -in SHA256SUMS.sig -out sig.bin && openssl dgst -sha256 -verify release-key.pem -signature sig.bin SHA256SUMS`</span>.
עותק שעוקב אחרי ריפו אחר (<span dir="ltr">`WITBOX_REPO`</span>) מציין את המפתח הציבורי שלו ב-<span dir="ltr">`WITBOX_RELEASE_KEY`</span> (קובץ PEM), או
מסתמך על ה-checksums בלבד.

### ידני
מורידים את `install.sh` ואת `witbox-linux-x86_64.tar.gz` מעמוד הגרסאות לאותה תיקייה ומריצים שם `./install.sh`.
כשהחבילה לצידו המתקין לא מוריד את WitBox עצמו. הוא עדיין צריך אינטרנט; בהתקנת שרת יורדים:

| מה | מאיפה | מתי |
|---|---|---|
| חבילות המערכת (בטבלה למטה) | המאגרים של ההפצה שלכם | תמיד |
| Node.js 24, עותק פרטי | nodejs.org (נבדק מול <span dir="ltr">`SHASUMS256.txt`</span>) | כשאין עותק בתיקייה |
| המודולים של השרת (<span dir="ltr">`npm ci`</span>) | מאגר npm | תמיד; החבילה לא כוללת את <span dir="ltr">`node_modules`</span> |
| noVNC (הצפייה החיה בשולחנות העבודה של הבוטים) | github.com/novnc | כשחסר |
| Codex CLI (למנוי ChatGPT) | registry.npmjs.org (נבדק מול ה-SHA-512 שהמאגר מפרסם) | על ידי השרת, לא המתקין, כשמחובר מנוי ChatGPT |
| המתקין של Tailscale | tailscale.com | רק עם <span dir="ltr">`--net system`</span>, כש-Tailscale לא מותקן |
| `uv` ומודלי הקול (הקול העברי, ו-15 קולות בעברית ובאנגלית) | astral.sh,‏ PyPI,‏ huggingface.co | רק עם הקולות המקומיים (<span dir="ltr">`--voice`</span>; ברירת המחדל כשהשפה עברית) |
| whisper.cpp (קוד מקור) ומודל הדיבור שלו | github.com,‏ huggingface.co | רק עם <span dir="ltr">`--stt`</span> |
| המחשב של הבוטים: תמונת Ubuntu והתוכנות שבה | cloud-images.ubuntu.com (מכונה וירטואלית) או docker.io (קונטיינרים), ואחר כך מאגרי החבילות של Ubuntu והאתרים של התוכנות עצמן (Chrome מ-Google, ערכת האייקונים מ-GitHub) | כשבונים את המחשב (סעיף 4) |

מה נבדק: הקבצים של WitBox עצמו (מול ה-`SHA256SUMS` של הגרסה, כמו למעלה), Node.js (מול <span dir="ltr">`SHASUMS256.txt`</span> של
nodejs.org), המודולים של Node (npm בודק אותם מול הגיבובים שב-<span dir="ltr">`package-lock.json`</span>) וחבילות המערכת (מנהל החבילות
שלכם). **לא נבדקים מעבר ל-HTTPS:** noVNC (הגרסה הקבועה 1.6.0, מארכיון הקוד ב-GitHub), סקריפטי ההתקנה של Tailscale
ושל `uv` (מורצים כמו שהורדו), חבילות ה-Python של הקול (גרסאות קבועות, מ-PyPI), מודלי הקול והדיבור מ-huggingface.co,
וקוד המקור של whisper.cpp. קבצים שמניחים בעצמכם ליד <span dir="ltr">`install.sh`</span> משמשים כמו שהם — אין מול מה להשוות אותם, והמתקין
אומר זאת. בודקים אותם קודם: <span dir="ltr">`sha256sum -c --ignore-missing SHA256SUMS`</span> באותה תיקייה.

לכן התקנה על מחשב בלי גישה לאינטרנט לא עובדת. את Codex CLI (למנוי ChatGPT) השרת מוריד ומעדכן בעצמו ממאגר npm, אחרי
בדיקת סכום הביקורת. את Grok Build ואת Antigravity ‏WitBox **לא** מתקין: כשמחברים מנוי כזה, מסך הספקים מציג את פקודת
ההתקנה של הספק, ומריצים אותה לבד.

### Docker

לשרת שמריץ Docker, למשל VPS. קונטיינר אחד מכיל את שרת WitBox, את החיבור שלו ל-Tailscale (הרשת המובנית) ואת המחשבים
של הבוטים, שרצים כקונטיינרים בתוכו. שום דבר של הבוטים לא מופיע ב-`docker ps` של המארח, ו-<span dir="ltr">`docker compose down -v`</span> מסיר הכול.

1. מורידים את [`docker-compose.yml`](../docker-compose.yml) (אותו קובץ באתר:
   <span dir="ltr"><https://witbox.avitwil.io/docker-compose.yml></span>).
2. בוחרים **קוד הגדרה**: לפחות 10 תווים, לא סיסמה שמשמשת במקום אחר. משתמשים בו פעם אחת.
3. מפעילים. בטרמינל: <span dir="ltr">`SETUP_CODE='choose-a-long-code' docker compose up -d`</span>. בלוח בקרה של Docker: מדביקים
   את הקובץ ומגדירים את `SETUP_CODE` במשתני הסביבה שלו.
4. פותחים את <span dir="ltr">`http://<server address>:8080`</span> ומזינים את הקוד. הדף אז:
   - מסביר איפה קוראים את קישור ההתחברות החד־פעמי ל-Tailscale: בשרת עצמו (<span dir="ltr">`docker exec witbox witbox net`</span>,
     או ביומן של הקונטיינר). פותחים את הקישור ומתחברים לחשבון קיים, או יוצרים חשבון חדש בחינם (בכניסה הראשונה Tailscale
     יוצרת את החשבון ואת הרשת שלו). WitBox לא רואה את הסיסמה;
   - מראה לאיזה חשבון השרת הצטרף (עם "זה לא החשבון שלי" כדי להתחיל מחדש);
   - מדריך להפעיל MagicDNS ו-HTTPS בדף ה-DNS של Tailscale, ובודק בעצמו עד שהתעודה של השרת מוכנה;
   - מזכיר להתקין Tailscale בטלפון ובמחשב עם אותו חשבון;
   - נותן את הכתובת של WitBox (<span dir="ltr">`https://witbox.<your tailnet>.ts.net`</span>), וכשלוחצים "סיימתי" הוא נסגר לתמיד.

**איך הדף מוגן.** מי שמחבר את השרת ראשון קובע לאיזו רשת הוא מצטרף, והחשבון הראשון ברשת הזאת הופך לבעלים של WitBox,
והדף עובר ב-HTTP רגיל. לכן קישור ההתחברות עצמו לא נשלח אליו אף פעם: הוא נכתב רק ליומן של הקונטיינר ומוצג ב-<span dir="ltr">`witbox net`</span>,
שדורשים גישה לשרת. הדף לא מציג כלום לפני הקוד. כל קוד שגוי ממתין שתי שניות, נבדק רק קוד אחד בכל פעם, ואחרי 5 קודים שגויים הדף
ננעל; הוא נפתח שוב רק עם `SETUP_CODE` חדש והפעלה מחדש. אחרי "סיימתי" (או 30 דקות אחרי שהשרת זמין לגמרי ברשת שלכם)
שום דבר כבר לא מאזין בפורט 8080, והדף לא ייפתח שוב על הנתונים האלה, מה שלא יהיה כתוב בהגדרות. אם לספק יש חומת
אש, פותחים בה את פורט 8080 לשלב החיבור בלבד, וסוגרים אחריו.

**בלי הדף.** מפתח הרשאה של Tailscale ב-`TS_AUTHKEY`: השרת מצטרף לרשת לבד.

**הרשאות.** כדי להריץ בתוכו את המחשבים של הבוטים (כל אחד במרחב משתמשים משלו, עם מגבלת זיכרון משלו וה-sandbox של
Chrome פעיל), הקונטיינר צריך <span dir="ltr">`SYS_ADMIN`, `/dev/net/tun`, `seccomp=unconfined`, `systempaths=unconfined`</span> ו-<span dir="ltr">`apparmor=unconfined`</span>.
הוא אינו `privileged` ולא מקבל את ה-socket של Docker של המארח. המזהים בתוך הקונטיינרים של הבוטים ממופים למזהים
שאף אחד לא משתמש בהם (100000 ומעלה), אף פעם לא למשתמש של המארח. כמו בהתקנת לינוקס רגילה, השרת וה-podman שלו
רצים כמשתמש רגיל (בלי root), כאן משתמש בתוך הקונטיינר; root משמש רק בזמן שהקונטיינר עולה.

**הפעלה ראשונה.** התמונה מתקינה את החבילה החתומה של הגרסה (אותן בדיקות כמו `install.sh`; קובץ שלא עובר את הבדיקה
עוצר את הבנייה). אחר כך תמונת המחשב של הבוטים נבנית בתוך הקונטיינר, ברקע, כ-10 דקות; הגדרות ← מחשב מראה מתי היא מוכנה.

**עדכון.** לוקחים את `docker-compose.yml` של הגרסה החדשה ומריצים <span dir="ltr">`docker compose up -d --build`</span> (או Redeploy
בלוח הבקרה). כפתור העדכון של האפליקציה לא חל על התקנת Docker. **הסרה:** <span dir="ltr">`docker compose down -v`</span> מסיר את
הקונטיינר, את המחשבים של הבוטים ואת כל הנתונים.

## 2. המתקין של לינוקס

מריצים כמשתמש רגיל, אף פעם לא כ-root: הבוטים רצים תחת החשבון שלכם.

<div dir="ltr">

```
./install.sh [--server-only | --app-only | --all] [options]        ./install.sh --help
```

</div>

| אפשרות | משמעות |
|---|---|
| <span dir="ltr">`--server-only`, `--app-only`, `--all`</span> | מה להתקין. נשאלים אם לא צוין. עם `--yes` ובלי מצב: השרת (כך `witbox update` וסקריפטים ישנים ממשיכים לעבוד). |
| <span dir="ltr">`--dir DIR`</span> | התיקייה של השרת (ברירת מחדל `/opt/witbox`). עם `--app-only`: התיקייה של האפליקציה. |
| <span dir="ltr">`--app-dir DIR`</span> | התיקייה של האפליקציה (ברירת מחדל `~/.local/opt/witbox`). `--autostart` מפעיל את האפליקציה בכניסה למחשב; `--no-autostart` לא (ברירת המחדל). |
| <span dir="ltr">`--net builtin\|system`</span> | איך השרת מצטרף לרשת ה-Tailscale שלכם (למטה). |
| <span dir="ltr">`--pc vm\|containers\|none\|auto`</span> | המחשב של הבוטים (למטה). `auto`: הטוב ביותר שהמחשב יכול להריץ. `--no-vm` שומר על הבחירה אבל לא בונה כלום עכשיו (בונים אחר כך עם <span dir="ltr">`witbox setup computer`</span>). |
| <span dir="ltr">`--vm-ram GB`, `--vm-cpus N`</span> | זיכרון וליבות למכונה הווירטואלית המשותפת (ברירת מחדל: חצי ממה שיש במחשב, 4–16GB ו-2–6 ליבות). |
| <span dir="ltr">`--lang he\|en`, `--name NAME`</span> | שפת הממשק, ואיך הבוטים קוראים לכם. |
| <span dir="ltr">`--skip-claude`</span> | לא להציע התחברות ל-Claude בזמן ההתקנה. |
| <span dir="ltr">`--voice` / `--no-voice`, `--stt`</span> | הקולות המקומיים לשיחת קול, בעברית ובאנגלית (כ-2.2GB); זיהוי דיבור בצד השרת. כדי להוסיף את הקולות להתקנה קיימת מריצים שוב את המתקין עם <span dir="ltr">`--voice`</span>. |
| <span dir="ltr">`--bug-reports` / `--no-bug-reports`</span> | לאפשר דיווח באגים או לא (נכתב ל-<span dir="ltr">`data/config.env`</span> כ-<span dir="ltr">`WITBOX_BUG_REPORTS=1`</span> או `0`). התקנה חדשה עם טרמינל שואלת (ברירת מחדל: לא); בלי טרמינל לא נשאל כלום, והדיווח כבוי עד שמפעילים אותו בהגדרות › דיווח באגים. דיווח נשלח רק אחרי שקראתם ואישרתם אותו. |
| <span dir="ltr">`--yes`</span> | לא לשאול כלום, לקחת את ברירות המחדל המומלצות, לא לחכות להתחברויות. |
| <span dir="ltr">`--net-wait SEC`</span> | כמה זמן לחכות להתחברות לרשת (ברירת מחדל 900; 0 עם `--yes`). |
| <span dir="ltr">`--service systemd\|process\|none`</span> | שירות systemd (ברירת המחדל); תהליך רגיל ברקע כשאין systemd (קונטיינרים, WSL בלי systemd); או לא להפעיל כלום (`--no-service` זהה ל-`none`). |
| <span dir="ltr">`--deps-only`</span> | להריץ רק את בלוק ה-root (חבילות מערכת, שירותים, הפקודה `witbox`) ולעצור. |
| <span dir="ltr">`--root-steps …`, `--root-done`</span> | להריץ את בלוק ה-root בנפרד, כ-root, ולהודיע למתקין שהוא כבר רץ (ראו פתרון תקלות). |
| <span dir="ltr">`--progress-json`</span> | התקדמות בפורמט שתוכנה קוראת, לחלון התקנה גרפי. |
| <span dir="ltr">`--uninstall`</span> | הסרת WitBox. המידע נשמר אלא אם מאשרים למחוק אותו. עם `--app-only`: רק האפליקציה. |

**root נדרש פעם אחת במהלך ההתקנה.** חבילות המערכת, תיקיית ההתקנה, שתי יחידות ה-systemd, כלל sudoers אחד
והפקודה `witbox` מרוכזים בבלוק אחד בהתחלה. בטרמינל הוא רץ דרך `sudo`. התקנת האפליקציה (`--app-only`) לא דורשת root.

כלל ה-sudoers מאפשר למשתמש שלכם להריץ בלי סיסמה בדיוק את אלה, ושום דבר אחר: <span dir="ltr">`systemctl start`</span>,‏
`stop` ו-`restart` של `witbox`, ואותן שלוש של <span dir="ltr">`witbox-vm`</span>, שירות אחד בכל פקודה. זה מכסה את רוב פקודות
השירות: ההפעלה מחדש שהמתקין עושה, <span dir="ltr">`witbox restart`</span>,‏ <span dir="ltr">`witbox login`</span>, ותמונת המצב והאיפוס של
המחשב המשותף מההגדרות. אלה עדיין עשויות לבקש סיסמה:

- <span dir="ltr">`witbox start`</span> ו-<span dir="ltr">`witbox stop`</span>: הן מעבירות את שני השירותים בפקודת `systemctl` אחת, והכלל לא חל עליה;
- <span dir="ltr">`witbox uninstall`</span>, וגם <span dir="ltr">`witbox update`</span> (היא מריצה את המתקין, כולל בלוק ה-root);
- עם <span dir="ltr">`--net system`</span>:‏ <span dir="ltr">`sudo tailscale up`</span>, ובחלק מהמחשבים גם הפרסום עם <span dir="ltr">`tailscale serve`</span>.

כל השאלות של המתקין, של <span dir="ltr">`witbox setup`</span> ושל <span dir="ltr">`witbox net`</span> הן באנגלית, גם עם <span dir="ltr">`--lang he`</span>;
האפשרות הזאת קובעת את שפת האפליקציה.

**הרצה נוספת משדרגת.** במידע שב-`data/` לא נוגעים, והבחירות של הרשת ושל המחשב נשארות כמו שהן אלא אם מעבירים
`--net` או `--pc`. התקנה שנעשתה לפני שהבחירות האלה היו קיימות נשארת עם Tailscale של המערכת ועם המכונה
הווירטואלית שלה.

**כפתור העדכון אינו המתקין.** הכפתור הכחול "עדכון" באפליקציה (וגם הגדרות › עדכונים) מחליף את הקבצים של WitBox
ואת המודולים של השרת, ומפעיל את השרת מחדש. הוא לא מריץ את בלוק ה-root, ולכן לא מתקין חבילות מערכת ולא נוגע
בשירותים או בפקודה `witbox` שב-<span dir="ltr">`/usr/local/bin`</span>. במקרים הבאים מריצים את המתקין פעם נוספת. הפקודה
<span dir="ltr">`witbox update`</span> עושה זאת: היא מורידה את <span dir="ltr">`install.sh`</span> העדכני, בודקת אותו מול ה-`SHA256SUMS` של אותה גרסה
ומריצה אותו על ההתקנה שלכם, והמידע והבחירות נשמרים.

- **שרת שהותקן לראשונה לפני 1.18.** הפקודה `witbox` שלו היא עותק ישן, בלי <span dir="ltr">`witbox setup`</span> ובלי
  <span dir="ltr">`witbox net`</span>, ו-`bubblewrap` לא היה בין החבילות. לכן אין בו ארגז חול לתוכנות שורת הפקודה של ספקים
  אחרים, אלא אם bubblewrap היה מותקן במקרה. אחרי <span dir="ltr">`witbox update`</span>, ב**הגדרות › ספקים** רואים לכל מנוי אם
  התוכנה שלו רצה בארגז חול.
- **שינוי של הרשת או של המחשב של הבוטים.** <span dir="ltr">`./install.sh --net builtin`</span> או <span dir="ltr">`--pc containers`</span>
  (מתיקיית ההתקנה, ועם <span dir="ltr">`--dir`</span> כשהיא אינה <span dir="ltr">`/opt/witbox`</span>). עריכה ידנית של `NET_MODE` או של
  `PC_BACKEND` ב-<span dir="ltr">`data/config.env`</span> לא מספיקה: קונטיינרים צריכים podman,‏ passt, טווחי sub-uid ו-sub-gid
  ו-linger, ורק בלוק ה-root מגדיר אותם; ומעבר לרשת המובנית בעריכה ידנית משאיר את הכלל הישן של <span dir="ltr">`tailscale serve`</span>.
- **גרסה שבהערות שלה כתוב שהיא דורשת חבילות מערכת חדשות.**

### מה מותקן, לפי הפצה

| | תמיד | עם <span dir="ltr">`--pc vm`</span> | עם <span dir="ltr">`--pc containers`</span> |
|---|---|---|---|
| Debian / Ubuntu / Kali / Mint (apt) | <span dir="ltr">ca-certificates, curl, tar, xz-utils, openssl, socat, openssh-client, ffmpeg, procps, python3, bubblewrap</span> | <span dir="ltr">qemu-system-x86, qemu-utils, xorriso, xvfb, x11vnc, xdotool, xclip, imagemagick</span>, ו-FreeRDP בשם <span dir="ltr">`freerdp3-x11`</span> (או <span dir="ltr">`freerdp2-x11`</span>, לפי מה שיש בהפצה) | <span dir="ltr">podman, passt, uidmap, slirp4netns</span> |
| Fedora / משפחת RHEL (dnf) | <span dir="ltr">ca-certificates, curl, tar, xz, openssl, socat, openssh-clients, procps-ng, python3, bubblewrap</span>; ffmpeg בשם <span dir="ltr">`ffmpeg-free`</span> (או `ffmpeg`) | <span dir="ltr">qemu-kvm, qemu-img, xorriso, xorg-x11-server-Xvfb, x11vnc, xdotool, xclip, ImageMagick, freerdp</span> | <span dir="ltr">podman, passt, shadow-utils</span> |
| Arch / Manjaro (pacman) | <span dir="ltr">ca-certificates, curl, tar, xz, openssl, socat, openssh, ffmpeg, procps-ng, python, bubblewrap</span> | <span dir="ltr">qemu-base, libisoburn, xorg-server-xvfb, x11vnc, xdotool, xclip, imagemagick, freerdp</span> | <span dir="ltr">podman, passt</span> |
| openSUSE (zypper) | <span dir="ltr">ca-certificates, curl, tar, xz, openssl, socat, openssh-clients, ffmpeg, procps, python3, bubblewrap</span> | <span dir="ltr">qemu-x86, qemu-tools, xorriso, xorg-x11-server-Xvfb (או xorg-x11-server-extra), x11vnc, xdotool, xclip, ImageMagick, freerdp</span> | <span dir="ltr">podman, passt</span> |

ב-Arch מעדכנים קודם את המערכת (<span dir="ltr">`sudo pacman -Syu`</span>): המתקין לא מרענן את רשימות החבילות בעצמו,
אלא אם חבילה לא נמצאת. Node.js 24 הוא עותק פרטי בתוך תיקיית ההתקנה, בכל הפצה. עם <span dir="ltr">`--stt`</span> המתקין מוסיף גם
git,‏ cmake,‏ make ומהדר ++C. על חבילה שלא הצליחה להתקין מדווח וההתקנה ממשיכה; רק curl,‏ tar,‏ xz ו-openssl הכרחיות.

`bubblewrap` הוא ארגז החול של תוכנות שורת הפקודה של ספקים אחרים (מנויי ChatGPT,‏ Grok ו-Google). הן רצות בו רק
במקום שבו הוא עובד: הוא צריך להיות מותקן, והמערכת צריכה לאפשר user namespaces למשתמש רגיל (בחלק מהמערכות
המוקשחות, וב-Ubuntu 24.04 ומעלה עם הגבלת ברירת המחדל של AppArmor, ייתכן שלא). במקום שבו הוא לא עובד התוכנה רצה
כמשתמש של השרת, עם הגישה שלו לקבצים. איך בודקים: **הגדרות › ספקים**, פותחים את המנוי, והשורה "התוכנה" אומרת
אם היא רצה בארגז חול (ב-API זה השדה `sandboxed`). כדי שתוכנה כזאת לא תרוץ בכלל בלי ארגז חול, כותבים
<span dir="ltr">`CLI_SANDBOX=require`</span> ב-<span dir="ltr">`data/config.env`</span> ומריצים <span dir="ltr">`witbox restart`</span>.

## 3. הרשת: מובנית, או Tailscale של המערכת

WitBox אף פעם לא פתוח לאינטרנט. מגיעים אליו רק דרך רשת ה-[Tailscale](https://tailscale.com) שלכם.

| | <span dir="ltr">`--net builtin`</span> (ניסיוני) | <span dir="ltr">`--net system`</span> |
|---|---|---|
| מה רץ | WitBox מצטרף לרשת בעצמו, כמכשיר משלו בשם `witbox`: תוכנה קטנה שלו (<span dir="ltr">`witbox-net`</span>) מחזיקה את החיבור | ה-Tailscale שמותקן במחשב, עם <span dir="ltr">`tailscale serve`</span> לפני WitBox |
| מה מותקן | כלום | Tailscale (אם חסר) |
| מה המתקין מציע | כשבמחשב אין Tailscale מחובר | כשהמחשב כבר ברשת שלכם |
| אחר כך | <span dir="ltr">`witbox net`, `witbox net restart`, `witbox net logout`</span> | <span dir="ltr">`tailscale status`, `tailscale serve status`</span> |

הרשת המובנית חדשה ב-1.18 ועדיין מסומנת **ניסיונית**: היא נוסתה הרבה פחות מ-Tailscale של המערכת, שהוא המסלול
הוותיק. אם במחשב כבר רץ Tailscale, הבחירה השמרנית היא להישאר עם `system`.

**מה מאזין ואיפה.** השרת עצמו מאזין על unix socket פרטי (<span dir="ltr">`data/server.sock`</span>, הרשאות 600) ולא על
ממשק רשת. לצידו יש כמה מאזינים על כתובת ה-loopback (127.0.0.1), שאפשר להגיע אליהם רק ממחשב השרת עצמו — וגם
מהמכונה הווירטואלית של הבוטים, שמגיעה לכל ה-loopback של השרת דרך הרשת הווירטואלית שלה (<span dir="ltr">`10.0.2.2`</span>), ולכן כל
מאזין דורש מפתח משלו (קונטיינרים מגיעים רק לפורט של סרגל השיחה; ראו [SECURITY.he.md](SECURITY.he.md), סעיף 6): הערוץ של
סרגל השיחה שבתוך שולחנות העבודה של הבוטים (פורט 47810; פותח רק את השיחה של בוט אחד, לפי מפתח של אותו בוט), אשף
ההגדרה של התקנה חדשה (פורט אקראי, נפתח במפתח שבקישור שלו, נסגר כשמסיימים את ההגדרה), ועם המכונה הווירטואלית גם ההעברות שלה ל-RDP
ול-SSH (ה-VNC של שולחנות העבודה והקונסולה של המכונה הם sockets מקומיים). במצב `system`,‏ <span dir="ltr">`tailscale serve`</span> מעביר את ה-HTTPS של הרשת שלכם ל-socket; במצב `builtin`,‏
<span dir="ltr">`witbox-net`</span> מאזין על כתובת ה-Tailscale של המכשיר שלו ועושה את אותו דבר. אין פורט שאפשר להגיע אליו
מהרשת המקומית או מהאינטרנט.

**מה עושים ב-Tailscale, ורק אתם יכולים לעשות:**

1. **מאשרים את המחשב.** המתקין (וגם אשף ההגדרה, וגם `witbox net`) מציג קישור התחברות; ברשת המובנית הוא מוצג
   גם כקוד QR, ועם <span dir="ltr">`--net system`</span> המתקין מדפיס את הקישור ש-<span dir="ltr">`tailscale up`</span> נותן.
   פותחים אותו בכל מכשיר ומתחברים לחשבון ה-Tailscale שלכם; חשבון חינמי מספיק. מי שפותח את הקישור קובע לאיזו רשת השרת מצטרף, ולכן
   לא משתפים אותו. אם הרשת שלכם דורשת אישור מכשירים, מאשרים את המכשיר החדש גם ב[עמוד Machines](https://login.tailscale.com/admin/machines).
2. **מפעילים HTTPS, פעם אחת לרשת.** ב[עמוד ה-DNS](https://login.tailscale.com/admin/dns) מפעילים MagicDNS ולוחצים
   *Enable HTTPS*. הדפדפנים צריכים את זה בשביל המיקרופון וההתראות, והאפליקציות בשביל להתחבר. WitBox מזהה לבד
   כשזה מופעל.
3. **לא חובה: מבטלים את תפוגת המפתח** של השרת בעמוד Machines, כדי שלא יתנתק מהרשת אחרי כמה חודשים.

## 4. המחשב של הבוטים: מכונה וירטואלית, קונטיינרים, או בלי

| | <span dir="ltr">`--pc vm`</span> | <span dir="ltr">`--pc containers`</span> (ניסיוני) | <span dir="ltr">`--pc none`</span> |
|---|---|---|---|
| מה זה | מכונה וירטואלית משותפת אחת של Ubuntu (QEMU/KVM), משתמש ושולחן עבודה לכל בוט | קונטיינר podman בלי root לכל בוט, כל אחד עם שולחן עבודה משלו | בלי מחשב |
| בידוד מהשרת | מחשב נפרד עם ליבה (kernel) משלו | חולק את הליבה של השרת: בידוד חלש יותר ממכונה וירטואלית | — |
| דורש | <span dir="ltr">`/dev/kvm`</span> (וירטואליזציה בחומרה) ו-7GB זיכרון | podman,‏ user namespaces, כ-3GB זיכרון | — |
| בנייה | 20–40 דקות, הורדה של כ-600MB | כמה דקות, הורדה של כ-1.5GB | — |
| נבחר אוטומטית | כשהמחשב יכול להריץ אותה | כשלא (רוב שרתי ה-VPS בענן), אבל קונטיינרים כן | אחרת |

הבנייה רצה ברקע, מהמתקין או מאשף ההגדרה; WitBox עובד בינתיים, ו-<span dir="ltr">`witbox setup computer`</span> מציג
את ההתקדמות. בלי מחשב הבוטים עדיין משוחחים, זוכרים, מריצים שגרות ומשתמשים בקונקטורים; הם לא גולשים ולא מריצים
תוכנות. כדי לשנות את הבחירה אחר כך מריצים שוב את המתקין עם <span dir="ltr">`--pc …`</span>.

בקונטיינרים שלב ה-root גם נותן למשתמש שלכם טווחי sub-uid ו-sub-gid ומפעיל <span dir="ltr">`loginctl enable-linger`</span>,
כדי שהקונטיינרים ימשיכו לרוץ גם כשאתם לא מחוברים למחשב. הקונטיינרים **ניסיוניים** (מגרסה 1.16). קונטיינר אינו
מכונה וירטואלית: התוכנות של הבוטים רצות על הליבה של השרת עצמו, כמשתמש בלי הרשאות ובמרחבי שמות נפרדים, ולכן
פרצה בליבה משמעותית יותר מאשר עם מכונה וירטואלית. מה כל אפשרות מבודדת מתואר ב-[SECURITY.he.md](SECURITY.he.md).
כשהמחשב יכול להריץ מכונה וירטואלית, עדיף לבחור בה.

### שולחן העבודה שלכם ("המחשב שלי") ומצב חלק

לא צריך להתקין דבר מראש: מפעילים אותו אחר כך בהגדרות › המחשב שלי. במכונה הווירטואלית, הפעם הראשונה מורידה ומתקינה
בתוכה את שולחן העבודה של Ubuntu (10–20 דקות, כ-3GB מהדיסק של המכונה).

מצב חלק (אופציונלי) משתף כרטיס מסך של השרת עם המכונה הווירטואלית. הוא צריך את רכיב ה-OpenGL של QEMU — בדביאן,
אובונטו וקאלי החבילה <span dir="ltr">`qemu-system-modules-opengl`</span>, בפדורה <span dir="ltr">`qemu-device-display-virtio-gpu-gl`</span>
ו-<span dir="ltr">`qemu-ui-egl-headless`</span> — וכרטיס שהדרייבר שלו טעון, עם התקן ציור (<span dir="ltr">`/dev/dri/renderD128`</span>) שהחשבון
ש-WitBox רץ תחתיו רשאי להשתמש בו (הקבוצה render). המתקין לא מוסיף את כל אלה; הגדרות › המחשב שלי בודקות כל כרטיס
ואומרות מה חסר.

## 5. אחרי ההתקנה: אשף ההגדרה

שרת חדש מדפיס בסוף ההתקנה קישור כמו <span dir="ltr">`http://127.0.0.1:41873/setup?t=…`</span>. הוא נפתח רק במחשב השרת
עצמו ורק עם המפתח הזה; הכתובת נסגרת לתמיד כשמסיימים. המפתח נשאר אותו מפתח עד אז, גם אחרי הפעלה מחדש, ולכן לא
משתפים את הקישור. הפורט (כאן 41873) הוא רק דוגמה: הוא נבחר באקראי ומשתנה
בכל הפעלה של השרת, ולכן משתמשים בקישור האחרון שהודפס (<span dir="ltr">`witbox setup url`</span> מדפיסה את הנוכחי).

באשף שישה שלבים: שפה ושם, הרשת, **ספקי מודלים**, המחשב של הבוטים, האפליקציות, סיום. עוברים ביניהם בחופשיות
מהרשימה שבצד, ואפשר לחזור לכל אחד מהם אחר כך. כפתור **דלג** מופיע בשלושת השלבים שאפשר להשאיר לא גמורים: הרשת
(עד שהיא מחוברת), הספקים (כל עוד אף ספק לא עובד) והמחשב של הבוטים (כל עוד לא נבנה ולא נבחר כלום). את שאר השלבים
פשוט עוברים עם **המשך**. כדי לסיים צריך לפחות ספק אחד שעובד:

- **מנוי**: Claude,‏ ChatGPT (דרך Codex CLI),‏ Grok — מתחברים ישירות מול הספק מקישור; WitBox לא רואה סיסמה.
  ההתחברות של Antigravity של Google מוצעת עם אזהרה: Google השעתה חשבונות בגללה, והדרך הבטוחה היא מפתח API של Gemini;
- **מפתח API** של כל ספק ברשימה, או כל שרת תואם OpenAI או Anthropic;
- **מודל מקומי** (Ollama,‏ LM Studio): הכפתור *חיפוש שרתים מקומיים* מחפש אחד.

אותו דבר בטרמינל, לשרת בלי מסך: <span dir="ltr">`witbox setup`</span> (הרשימה), או חלק אחד —
<span dir="ltr">`witbox setup model`</span>,‏ <span dir="ltr">`witbox setup network`</span>,‏ <span dir="ltr">`witbox setup computer`</span>,‏
<span dir="ltr">`witbox setup language`</span>. האשף בטרמינל הוא באנגלית בלבד. הפקודה <span dir="ltr">`witbox setup url`</span>
מדפיסה שוב את הקישור של האשף. ממחשב אחר מעבירים את הפורט שבקישור ופותחים שם את אותו קישור:
<span dir="ltr">`ssh -L 41873:127.0.0.1:41873 you@server`</span>. אחר כך האשף נמצא באפליקציה: **הגדרות › כללי**, השורה **אשף ההגדרה**.

## 6. Windows

האפליקציה מותקנת מ-`WitBox-Setup.exe`. השרת הוא תוכנת לינוקס ורץ בתוך WSL2:‏ `install.ps1` (או חלון ההתקנה של
האפליקציה) מקים WSL2 עם Ubuntu 24.04 ומריץ בו את המתקין של לינוקס. נדרש Windows 11 (או Windows 10 22H2) עם
וירטואליזציה מופעלת; מכונה וירטואלית לבוטים דורשת וירטואליזציה מקוננת (Windows 11), אחרת משתמשים בקונטיינרים.


**השרת על Windows ניסיוני.** הסקריפטים נכתבו ונבדקו חלק אחר חלק, אבל נכון לגרסה 1.18 המסלול כולו עוד לא הורץ
מתחילתו ועד סופו על מחשב Windows אמיתי, והוא נבדק הרבה פחות משרת לינוקס. לשרת שסומכים עליו עדיף לינוקס.
ה*אפליקציה* ל-Windows אינה מושפעת מכך.

ל-`install.ps1` אין דגלים בסגנון <span dir="ltr">`--app-only`</span>. קובעים את התשובות כמשתני סביבה לפני פקודת השורה האחת
(<span dir="ltr">`WITBOX_MODE`</span> = <span dir="ltr">`app` | `server` | `both`</span>,‏ <span dir="ltr">`WITBOX_DIR`</span>,‏ <span dir="ltr">`WITBOX_NET`</span> = <span dir="ltr">`builtin` | `system`</span>,‏
<span dir="ltr">`WITBOX_PC`</span> = <span dir="ltr">`auto` | `vm` | `containers` | `none`</span>,‏ <span dir="ltr">`WITBOX_LANG`</span> = <span dir="ltr">`he` | `en`</span>,‏
<span dir="ltr">`WITBOX_VERSION`</span> לגרסה מסוימת), או שומרים את הקובץ ומריצים אותו עם פרמטרים:
<span dir="ltr">`.\install.ps1 -Mode both -Dir D:\Apps\WitBox -Net builtin -Pc auto -Lang he`</span>.

<div dir="ltr">

```powershell
$env:WITBOX_MODE = 'both'; $env:WITBOX_DIR = 'D:\Apps\WitBox'; $env:WITBOX_NET = 'builtin'; $env:WITBOX_PC = 'auto'
irm https://witbox.avitwil.io/install.ps1 | iex
```

</div>

## 7. פתרון תקלות

| מה רואים | מה עושים |
|---|---|
| המתקין אומר שנדרשות הרשאות root ואין דרך לבקש אותן | אין טרמינל ואין חלון סיסמה גרפי: מריצים <span dir="ltr">`sudo bash install.sh --root-steps user=$USER dir=/opt/witbox net=… pc=… service=systemd`</span>, ואז שוב את המתקין עם <span dir="ltr">`--root-done`</span>. |
| <span dir="ltr">`witbox url`</span> עונה <span dir="ltr">"(not connected yet — run: witbox net)"</span> (רשת מובנית) או <span dir="ltr">"(Tailscale is not connected)"</span> (Tailscale של המערכת) | ברשת המובנית: <span dir="ltr">`witbox net`</span> מציג את קישור ההתחברות. עם Tailscale של המערכת: <span dir="ltr">`sudo tailscale up`</span> ואז <span dir="ltr">`witbox restart`</span>. |
| הכתובת נפתחת אבל הדפדפן מזהיר, או שהאפליקציות לא מתחברות | HTTPS לא מופעל ברשת שלכם: שלב 2 בסעיף 3. |
| "הקישור הזה כבר לא פעיל" באשף | ההגדרה הסתיימה (פותחים את WitBox בכתובת שלו), או שהשרת דחה את המפתח של הדף: <span dir="ltr">`witbox setup url`</span> מדפיסה את הקישור הנוכחי. |
| האשף אומר "השרת לא עונה", או מפסיק להתעדכן | השרת עצור, או שהופעל מחדש ולאשף יש עכשיו פורט אחר, ולכן הקישור הישן לא מתחבר. <span dir="ltr">`witbox status`</span>; ואז <span dir="ltr">`witbox setup url`</span> מדפיסה את הקישור החדש (המפתח לא משתנה). |
| דף פשוט באנגלית (403): <span dir="ltr">"WitBox setup: this link is not valid…"</span> או <span dir="ltr">"…open the link the installer printed…"</span> | הקישור נפתח בלי החלק <span dir="ltr">`?t=…`</span>, או עם מפתח שאינו של השרת הזה (טעות הקלדה, קישור מהתקנה קודמת), או שהדף נפתח בדפדפן אחר בלי הקישור המלא. הפעלה מחדש לא משנה את המפתח. מריצים בשרת <span dir="ltr">`witbox setup url`</span> ופותחים את הקישור שמודפס. |
| תוכנות של ספקים אחרים רצות "לא בארגז חול" (הגדרות › ספקים) | bubblewrap חסר או לא מצליח לעלות כאן. מריצים <span dir="ltr">`witbox update`</span> (מתקין אותו) ואז <span dir="ltr">`witbox restart`</span>. ראו סעיף 2. |
| <span dir="ltr">`witbox setup`</span> או <span dir="ltr">`witbox net`</span> עונות <span dir="ltr">"usage: …"</span> | הפקודה `witbox` היא מלפני 1.18: מריצים פעם אחת <span dir="ltr">`witbox update`</span>. |
| המחשב של הבוטים "לא נבנה" | <span dir="ltr">`witbox setup computer`</span> בונה אותו ומסביר אם אי אפשר. אין <span dir="ltr">`/dev/kvm`</span>: מריצים את המתקין עם <span dir="ltr">`--pc containers`</span>. (<span dir="ltr">`witbox build-vm`</span> בונה רק את המכונה הווירטואלית, ולא מתאימה לקונטיינרים.) |
| <span dir="ltr">`podman`</span> לא עובד למשתמש מיד אחרי ההתקנה | מתנתקים ומתחברים פעם אחת (טווחי המזהים החדשים), ואז <span dir="ltr">`witbox setup computer`</span>. |
| השרת לא עולה | <span dir="ltr">`witbox logs`</span> (ב-systemd:‏ <span dir="ltr">`journalctl -u witbox -n 50`</span>; בלי systemd:‏ <span dir="ltr">`data/server.log`</span>). |
| אין systemd (קונטיינר, WSL בלי systemd) | המתקין מפעיל את השרת כתהליך רגיל; אחרי הפעלה מחדש של המחשב מריצים <span dir="ltr">`witbox start`</span>. |
| להסיר הכול | <span dir="ltr">`witbox uninstall`</span> (שואל לפני מחיקת מידע); האפליקציה: <span dir="ltr">`./install.sh --app-only --uninstall`</span>. |

</div>
