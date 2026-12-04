<div dir="rtl">

# התקנת WitBox

ל-WitBox שני חלקים. ה**שרת** הוא המקום שבו הבוטים חיים: מחשב אחד שנשאר דלוק. ה**אפליקציה** היא חלון שמתחבר
לשרת; מתקינים אותה בכמה מכשירים שרוצים (או פשוט משתמשים בדפדפן). אפשר להתקין אחד מהם או את שניהם, בלינוקס
וב-Windows, בהתקנה גרפית או מהטרמינל.

[English](INSTALL.md)

## 1. שלושת המסלולים

### גרפי
מורידים את אפליקציית WitBox מ[הגרסה האחרונה](https://github.com/avitwil/WitBox/releases/latest) ופותחים אותה:

| מערכת | קובץ |
|---|---|
| Windows | <span dir="ltr">`WitBox-Setup.exe`</span> (למשתמש הנוכחי, בלי הרשאות מנהל). גם: <span dir="ltr">`winget install AviTwil.WitBox`</span>, אחרי שהחבילה תאושר. |
| Debian / Ubuntu / Mint / Kali | <span dir="ltr">`sudo apt install ./witbox-app_<version>_amd64.deb`</span> |
| Fedora / משפחת RHEL / openSUSE | <span dir="ltr">`sudo dnf install --nogpgcheck ./witbox-app-<version>-1.x86_64.rpm`</span> (החבילה לא חתומה) |
| כל לינוקס | <span dir="ltr">`witbox-linux-x86_64`</span> (מריצים כמו שהוא), או <span dir="ltr">`./install.sh --app-only`</span> |

באפליקציה בוחרים להקים שרת על המחשב הזה. חלון ההתקנה שלה שואל את אותן שאלות של המתקין שלמטה, מריץ אותו,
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

שתיהן שואלות מה להתקין (שרת, אפליקציה או שניהם) ואיפה, מורידות את הגרסה האחרונה מ-GitHub ובודקות כל קובץ מול
ה-`SHA256SUMS` של הגרסה לפני השימוש בו.

### ידני
מורידים את `install.sh` ואת `witbox-linux-x86_64.tar.gz` מעמוד הגרסאות לאותה תיקייה ומריצים שם `./install.sh`.
כשהחבילה לצידו המתקין לא מוריד שום דבר מ-GitHub (הוא עדיין מוריד את Node.js מ-nodejs.org ואת חבילות המערכת
מההפצה שלכם).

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
| <span dir="ltr">`--app-dir DIR`</span> | התיקייה של האפליקציה (ברירת מחדל `~/.local/opt/witbox`). `--autostart` מפעיל את האפליקציה בכניסה למחשב. |
| <span dir="ltr">`--net builtin\|system`</span> | איך השרת מצטרף לרשת ה-Tailscale שלכם (למטה). |
| <span dir="ltr">`--pc vm\|containers\|none`</span> | המחשב של הבוטים (למטה). `--no-vm` שומר על הבחירה אבל לא בונה כלום עכשיו. |
| <span dir="ltr">`--lang he\|en`, `--name NAME`</span> | שפת הממשק, ואיך הבוטים קוראים לכם. |
| <span dir="ltr">`--skip-claude`</span> | לא להציע התחברות ל-Claude בזמן ההתקנה. |
| <span dir="ltr">`--voice` / `--no-voice`, `--stt`</span> | הקול העברי המקומי (כ-700MB); זיהוי דיבור בצד השרת. |
| <span dir="ltr">`--yes`</span> | לא לשאול כלום, לקחת את ברירות המחדל המומלצות, לא לחכות להתחברויות. |
| <span dir="ltr">`--net-wait SEC`</span> | כמה זמן לחכות להתחברות לרשת (ברירת מחדל 900; 0 עם `--yes`). |
| <span dir="ltr">`--service systemd\|process\|none`</span> | שירות systemd (ברירת המחדל); תהליך רגיל ברקע כשאין systemd (קונטיינרים, WSL בלי systemd); או לא להפעיל כלום. |
| <span dir="ltr">`--uninstall`</span> | הסרת WitBox. המידע נשמר אלא אם מאשרים למחוק אותו. עם `--app-only`: רק האפליקציה. |

**root נדרש פעם אחת.** חבילות המערכת, תיקיית ההתקנה, שתי יחידות ה-systemd, כלל sudoers אחד (שמאפשר למשתמש שלכם
להפעיל ולעצור את שירותי WitBox, ושום דבר אחר) והפקודה `witbox` מרוכזים בבלוק אחד בהתחלה. בטרמינל הוא רץ דרך
`sudo`; שום דבר אחריו לא מבקש סיסמה. התקנת האפליקציה (`--app-only`) לא דורשת root.

**הרצה נוספת משדרגת.** במידע שב-`data/` לא נוגעים, והבחירות של הרשת ושל המחשב נשארות כמו שהן אלא אם מעבירים
`--net` או `--pc`. התקנה שנעשתה לפני שהבחירות האלה היו קיימות נשארת עם Tailscale של המערכת ועם המכונה
הווירטואלית שלה.

### מה מותקן, לפי הפצה

| | תמיד | עם <span dir="ltr">`--pc vm`</span> | עם <span dir="ltr">`--pc containers`</span> |
|---|---|---|---|
| Debian / Ubuntu / Kali / Mint (apt) | <span dir="ltr">curl, tar, xz-utils, openssl, socat, openssh-client, ffmpeg, procps, python3, bubblewrap</span> | <span dir="ltr">qemu-system-x86, qemu-utils, xorriso, xvfb, x11vnc, xdotool, xclip, imagemagick, freerdp</span> | <span dir="ltr">podman, passt, uidmap, slirp4netns</span> |
| Fedora / משפחת RHEL (dnf) | אותן חבילות, בשמות של Fedora | <span dir="ltr">qemu-kvm, qemu-img, xorriso, Xvfb, x11vnc, xdotool, xclip, ImageMagick, freerdp</span> | <span dir="ltr">podman, passt, shadow-utils</span> |
| Arch / Manjaro (pacman) | אותן חבילות | <span dir="ltr">qemu-base, libisoburn, xorg-server-xvfb, x11vnc, xdotool, xclip, imagemagick, freerdp</span> | <span dir="ltr">podman, passt</span> |
| openSUSE (zypper) | אותן חבילות | <span dir="ltr">qemu-x86, qemu-tools, xorriso, Xvfb, x11vnc, xdotool, xclip, ImageMagick, freerdp</span> | <span dir="ltr">podman, passt</span> |

ב-Arch מעדכנים קודם את המערכת (<span dir="ltr">`sudo pacman -Syu`</span>): המתקין לא מרענן את רשימות החבילות בעצמו,
אלא אם חבילה לא נמצאת. Node.js 24 הוא עותק פרטי בתוך תיקיית ההתקנה, בכל הפצה. `bubblewrap` הוא ארגז החול של
תוכנות שורת הפקודה של ספקים אחרים (מנויי ChatGPT ו-Grok); בלעדיו הן רצות בלי ארגז חול, והאפליקציה אומרת זאת.

## 3. הרשת: מובנית, או Tailscale של המערכת

WitBox אף פעם לא פתוח לאינטרנט. מגיעים אליו רק דרך רשת ה-[Tailscale](https://tailscale.com) שלכם.

| | <span dir="ltr">`--net builtin`</span> | <span dir="ltr">`--net system`</span> |
|---|---|---|
| מה רץ | WitBox מצטרף לרשת בעצמו, כמכשיר משלו בשם `witbox` | ה-Tailscale שמותקן במחשב, עם `tailscale serve` לפני WitBox |
| מה מותקן | כלום | Tailscale (אם חסר) |
| מומלץ | להתקנה חדשה | כשהמחשב כבר ברשת שלכם ורוצים מכשיר אחד לשניהם |
| אחר כך | <span dir="ltr">`witbox net`, `witbox net logout`</span> | <span dir="ltr">`tailscale status`, `tailscale serve status`</span> |

**מה עושים ב-Tailscale, ורק אתם יכולים לעשות:**

1. **מאשרים את המחשב.** המתקין (וגם אשף ההגדרה, וגם `witbox net`) מציג קישור התחברות עם קוד QR. פותחים אותו בכל
   מכשיר ומתחברים לחשבון ה-Tailscale שלכם; חשבון חינמי מספיק. מי שפותח את הקישור קובע לאיזו רשת השרת מצטרף, ולכן
   לא משתפים אותו. אם הרשת שלכם דורשת אישור מכשירים, מאשרים את המכשיר החדש גם ב[עמוד Machines](https://login.tailscale.com/admin/machines).
2. **מפעילים HTTPS, פעם אחת לרשת.** ב[עמוד ה-DNS](https://login.tailscale.com/admin/dns) מפעילים MagicDNS ולוחצים
   *Enable HTTPS*. הדפדפנים צריכים את זה בשביל המיקרופון וההתראות, והאפליקציות בשביל להתחבר. WitBox מזהה לבד
   כשזה מופעל.
3. **לא חובה: מבטלים את תפוגת המפתח** של השרת בעמוד Machines, כדי שלא יתנתק מהרשת אחרי כמה חודשים.

## 4. המחשב של הבוטים: מכונה וירטואלית, קונטיינרים, או בלי

| | <span dir="ltr">`--pc vm`</span> | <span dir="ltr">`--pc containers`</span> | <span dir="ltr">`--pc none`</span> |
|---|---|---|---|
| מה זה | מכונה וירטואלית משותפת אחת של Ubuntu (QEMU/KVM), משתמש ושולחן עבודה לכל בוט | קונטיינר podman בלי root לכל בוט, כל אחד עם שולחן עבודה משלו | בלי מחשב |
| דורש | <span dir="ltr">`/dev/kvm`</span> (וירטואליזציה בחומרה) ו-7GB זיכרון | podman,‏ user namespaces, כ-3GB זיכרון | — |
| בנייה | 20–40 דקות, הורדה של כ-600MB | כמה דקות, הורדה של כ-1.5GB | — |
| נבחר אוטומטית | כשהמחשב יכול להריץ אותה | כשלא (רוב שרתי ה-VPS בענן), אבל קונטיינרים כן | אחרת |

הבנייה רצה ברקע, מהמתקין או מאשף ההגדרה; WitBox עובד בינתיים, ו-<span dir="ltr">`witbox setup computer`</span> מציג
את ההתקדמות. בלי מחשב הבוטים עדיין משוחחים, זוכרים, מריצים שגרות ומשתמשים בקונקטורים; הם לא גולשים ולא מריצים
תוכנות. כדי לשנות את הבחירה אחר כך מריצים שוב את המתקין עם <span dir="ltr">`--pc …`</span>.

בקונטיינרים שלב ה-root גם נותן למשתמש שלכם טווחי sub-uid ו-sub-gid ומפעיל <span dir="ltr">`loginctl enable-linger`</span>,
כדי שהקונטיינרים ימשיכו לרוץ גם כשאתם לא מחוברים למחשב.

## 5. אחרי ההתקנה: אשף ההגדרה

שרת חדש מדפיס בסוף ההתקנה קישור כמו <span dir="ltr">`http://127.0.0.1:41873/setup?t=…`</span>. הוא נפתח רק במחשב השרת
עצמו ורק עם המפתח הזה; הכתובת נסגרת לתמיד כשמסיימים. באשף שישה שלבים, ועל כל אחד אפשר לדלג ולחזור אליו: שפה ושם,
הרשת, **ספקי מודלים**, המחשב של הבוטים, האפליקציות, סיום. כדי לסיים צריך לפחות ספק אחד שעובד:

- **מנוי**: Claude,‏ ChatGPT (דרך Codex CLI),‏ Grok — מתחברים ישירות מול הספק מקישור; WitBox לא רואה סיסמה.
  ההתחברות של Antigravity של Google מוצעת עם אזהרה: Google השעתה חשבונות בגללה, והדרך הבטוחה היא מפתח API של Gemini;
- **מפתח API** של כל ספק ברשימה, או כל שרת תואם OpenAI או Anthropic;
- **מודל מקומי** (Ollama,‏ LM Studio): הכפתור *חיפוש שרתים מקומיים* מחפש אחד.

אותו דבר בטרמינל, לשרת בלי מסך: <span dir="ltr">`witbox setup`</span> (הרשימה), או חלק אחד —
<span dir="ltr">`witbox setup model`</span>,‏ <span dir="ltr">`witbox setup network`</span>,‏ <span dir="ltr">`witbox setup computer`</span>,‏
<span dir="ltr">`witbox setup language`</span>. הפקודה <span dir="ltr">`witbox setup url`</span> מדפיסה שוב את הקישור של האשף.
ממחשב אחר מעבירים את הפורט ופותחים שם את אותו קישור: <span dir="ltr">`ssh -L 41873:127.0.0.1:41873 you@server`</span>.
אחר כך האשף נמצא באפליקציה ב**הגדרות ← אשף ההגדרה**.

## 6. Windows

האפליקציה מותקנת מ-`WitBox-Setup.exe`. השרת הוא תוכנת לינוקס ורץ בתוך WSL2:‏ `install.ps1` (או חלון ההתקנה של
האפליקציה) מקים WSL2 עם Ubuntu 24.04 ומריץ בו את המתקין של לינוקס. נדרש Windows 11 (או Windows 10 22H2) עם
וירטואליזציה מופעלת; מכונה וירטואלית לבוטים דורשת וירטואליזציה מקוננת (Windows 11), אחרת משתמשים בקונטיינרים.
המסלול הזה נבדק הרבה פחות משרת לינוקס.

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
| <span dir="ltr">`witbox url`</span> אומר שעוד לא מחובר | <span dir="ltr">`witbox net`</span> (רשת מובנית) מציג את קישור ההתחברות; עם Tailscale של המערכת: <span dir="ltr">`sudo tailscale up`</span> ואז <span dir="ltr">`witbox restart`</span>. |
| הכתובת נפתחת אבל הדפדפן מזהיר, או שהאפליקציות לא מתחברות | HTTPS לא מופעל ברשת שלכם: שלב 2 בסעיף 3. |
| "הקישור הזה כבר לא פעיל" באשף | ההגדרה הסתיימה או שהשרת הופעל מחדש: <span dir="ltr">`witbox setup url`</span>, או פותחים את WitBox בכתובת שלו. |
| המחשב של הבוטים "לא נבנה" | <span dir="ltr">`witbox setup computer`</span> בונה אותו ומסביר אם אי אפשר. אין <span dir="ltr">`/dev/kvm`</span>: מריצים את המתקין עם <span dir="ltr">`--pc containers`</span>. |
| <span dir="ltr">`podman`</span> לא עובד למשתמש מיד אחרי ההתקנה | מתנתקים ומתחברים פעם אחת (טווחי המזהים החדשים), ואז <span dir="ltr">`witbox setup computer`</span>. |
| השרת לא עולה | <span dir="ltr">`witbox logs`</span> (ב-systemd:‏ <span dir="ltr">`journalctl -u witbox -n 50`</span>; בלי systemd:‏ <span dir="ltr">`data/server.log`</span>). |
| אין systemd (קונטיינר, WSL בלי systemd) | המתקין מפעיל את השרת כתהליך רגיל; אחרי הפעלה מחדש של המחשב מריצים <span dir="ltr">`witbox start`</span>. |
| להסיר הכול | <span dir="ltr">`witbox uninstall`</span> (שואל לפני מחיקת מידע); האפליקציה: <span dir="ltr">`./install.sh --app-only --uninstall`</span>. |

</div>
