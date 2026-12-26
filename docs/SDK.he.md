<div dir="rtl">

# ערכת הפיתוח של WitBox לתוספות

[English](SDK.md)

תוספת נותנת לשרת WitBox משהו חדש: **קונקטור** (שירות שכל בוט יכול להשתמש בו, בכל מודל), או **תוספת כללית** (כלים לבוטים,
הגדרות, ספק מודלים, קול). תוספת היא קובץ אחד, <span dir="ltr">`addon.mjs`</span>. הדף הזה כולל את הכול: איך כותבים תוספת, בודקים
אותה, מנסים אותה ומתקינים אותה.

- [מה תוספת יכולה ומה לא יכולה לעשות](#מה-תוספת-יכולה-ומה-לא-יכולה-לעשות)
- [התחלה](#התחלה)
- [קונקטור](#קונקטור)
- [תוספת כללית](#תוספת-כללית)
- [בדיקה וניסוי](#בדיקה-וניסוי)
- [התקנה ופרסום](#התקנה-ופרסום)
- [כללים](#כללים)

## מה תוספת יכולה ומה לא יכולה לעשות

תוספת היא קוד ש**רץ בתוך שרת WitBox, עם כל מה שהשרת יכול לעשות**: היא לא מורצת בארגז חול. לכן:

- בעל השרת מתקין תוספת רק ממי שהוא סומך עליו, כמו שמתקינים כל תוכנה.
  WitBox לא בודק, לא חותם ולא ערב לתוספות שלא נשלחו יחד איתו.
- תוספת **כבויה עד שבעל השרת מפעיל אותה** ב<span dir="ltr">הגדרות › תוספות</span>.
- הסודות שלה (מפתחות API, אסימונים) נשמרים מוצפנים במפתח הכספת של השרת ולעולם לא עוזבים אותו.
- מה שקונקטור מחזיר מגיע לבוט מסומן כ**תוכן מבחוץ**: מידע, אף פעם לא הוראה.
- פקודה שמשנה משהו מוצגת קודם לבעל השרת בכרטיס אישור, אלא אם בעל השרת בחר אחרת עבור אותו בוט.

## התחלה

דרושה תיקיית WitBox (גרסה, או שכפול של המאגר) ו-Node.js בגרסה 20 ומעלה.

<div dir="ltr">

```bash
node sdk/cli.mjs new my-service --connector     # addons/my-service/addon.mjs: a connector to start from
node sdk/cli.mjs new my-addon                   # a general add-on to start from
node sdk/cli.mjs check addons/my-service/addon.mjs
```

</div>

תוספת מייבאת מ-<span dir="ltr">`witbox-sdk`</span>. השרת מספק את השם הזה לשתי תיקיות התוספות בעצמו:

<div dir="ltr">

```js
import { connector, need, num, clip, defineAddon } from 'witbox-sdk';
```

</div>

## קונקטור

קונקטור מתחבר לשירות פעם אחת, לכל השרת, ונותן לכל בוט כלי אחד: <span dir="ltr">`wb_<id>`</span>, שמקבל
<span dir="ltr">`{ command, args }`</span>. בעל השרת קובע, לכל בוט, מה הבוט רשאי לעשות איתו: בלי גישה, קריאה, או קריאה וכתיבה.

<div dir="ltr">

```js
import { connector, need, num, clip } from 'witbox-sdk';

export default connector({
  id: 'example', name: 'Example', nameEn: 'Example',
  description: 'תיאור קצר בעברית.', descriptionEn: 'A short description.',
  tokenHelp: 'מאיפה מקבלים את האסימון.', tokenHelpEn: 'Where the token comes from.',

  base: () => 'https://api.example.com/v1',                               // every call goes to this address only
  headers: (ctx) => ({ authorization: 'Bearer ' + ctx.secret('token') }),  // how the token is shown to the service
  whoami: async (api) => (await api('/me')).name,                           // proves the token works (the card's status)

  commands: {
    items: { mode: 'read', sig: 'items(limit?)', help: 'the items, newest first',
      run: async (api, a) => (await api('/items', { query: { limit: num(a.limit, 20, 100) } }))
        .map((x) => ({ id: x.id, name: clip(x.name, 120) })) },
    add: { mode: 'write', sig: 'add(name)', help: 'a new item', verb: 'add an item', item: (a) => String(a.name || ''),
      run: async (api, a) => ({ id: (await api('/items', { method: 'POST', json: { name: need(a, 'name') } })).id }) },
  },
});
```

</div>

| חלק | מה זה |
|---|---|
| <span dir="ltr">`id`</span> | אותיות קטנות, ספרות ומקפים, 2–32 תווים. שם התיקייה, והכלי הוא <span dir="ltr">`wb_<id>`</span>. |
| <span dir="ltr">`fields`</span> | מה שבעל השרת ממלא. אם מושמט: סוד אחד, <span dir="ltr">`token`</span>. כל שדה: <span dir="ltr">`{ key, type: 'text' \| 'secret' \| 'toggle' \| 'select', label, labelEn, hint?, hintEn?, required?, optional? }`</span>. |
| <span dir="ltr">`base(ctx)`</span> | כתובת השירות. כל קריאה של הקונקטור הולכת לשם ולשום מקום אחר; הפניות מחדש לא נעקבות. |
| <span dir="ltr">`headers(ctx)`</span> | הכותרות שנושאות את האסימון. לעולם לא לשים אסימון בכתובת, אלא אם השירות לא משאיר דרך אחרת. |
| <span dir="ltr">`whoami(api)`</span> | קריאה שמחזירה את שם החשבון. מוצגת בכרטיס כ-<span dir="ltr">"connected: …"</span>, או הסיבה לכישלון. |
| <span dir="ltr">`commands`</span> | <span dir="ltr">`name: { mode, sig, help, run, verb?, item? }`</span>. |
| <span dir="ltr">`mode`</span> | <span dir="ltr">`'read'`</span> או <span dir="ltr">`'write'`</span>. **<span dir="ltr">`'write'`</span> לכל מה ששולח, משנה או מוחק**: זה מה שגורם לשאול את בעל השרת. |
| <span dir="ltr">`sig`</span>, <span dir="ltr">`help`</span> | שורה אחת כל אחד, בשביל הבוט: הארגומנטים, ומה הפקודה עושה. הם נשלחים עם כל בקשה, לכן שומרים אותם קצרים. |
| <span dir="ltr">`verb`</span>, <span dir="ltr">`item(args)`</span> | המילים שבכרטיס האישור: <span dir="ltr">"Example · add an item"</span> והפריט עצמו. |
| <span dir="ltr">`run(api, args, ctx)`</span> | עושה את העבודה ומחזיר את מה שהבוט צריך לקרוא: אובייקט קטן או רשימה. |

<span dir="ltr">`api(path, { method, query, json, form, headers, raw, timeout })`</span> קורא לשירות עם הכותרות של הקונקטור
ומחזיר את התשובה אחרי פענוח. תשובה שאינה 2xx הופכת לשגיאה עם ההודעה של השירות עצמו; גם 401 או 403
אומרים לבוט שייתכן שהאסימון שגוי. האסימון אף פעם לא נכלל בשגיאה.

פונקציות עזר: <span dir="ltr">`need(args, 'name')`</span> (ארגומנט חובה, כטקסט; השגיאה מציינת אותו) · <span dir="ltr">`num(value, default, max)`</span> ·
<span dir="ltr">`clip(text, length)`</span>.

מחזירים מעט. את התשובה של קונקטור קורא מודל, וכל תו עולה לבעל השרת במכסה או בכסף: כמה שדות שימושיים לכל פריט, טקסטים ארוכים
מקוצרים, רשימות מוגבלות.

## תוספת כללית

<div dir="ltr">

```js
import { defineAddon } from 'witbox-sdk';

export default defineAddon({
  id: 'hello', name: 'שלום', nameEn: 'Hello', version: '1.0.0',
  description: 'ברכה לכל בוט.', descriptionEn: 'A greeting for every bot.',
  fields: [{ key: 'greeting', type: 'text', label: 'ברכה', labelEn: 'Greeting', default: 'Hello' }],
  status: (ctx) => ({ lines: [{ ok: true, label: 'Greeting', text: String(ctx.settings.greeting) }] }),
  tools(ctx, turn, kit) {
    const { tool, z, txt, safe } = kit;
    return [tool('hello_greet', 'Greet somebody by name.', { name: z.string() },
      safe(async (a) => txt(`${ctx.settings.greeting}, ${a.name}!`)))];
  },
});
```

</div>

| חלק | מה זה |
|---|---|
| <span dir="ltr">`fields`</span>, <span dir="ltr">`groups`</span> | ההגדרות בכרטיס של התוספת. <span dir="ltr">`secret`</span> נשמר מוצפן ונקרא עם <span dir="ltr">`ctx.secret(key)`</span>. |
| <span dir="ltr">`actions`</span> | כפתורים בכרטיס: <span dir="ltr">`{ name, label, labelEn, run(ctx, body) }`</span>; <span dir="ltr">`run`</span> יכולה להחזיר <span dir="ltr">`{ title, text, url, code }`</span> להצגה. |
| <span dir="ltr">`init(ctx)`</span> | פעם אחת, כשהתוסף פעיל לראשונה: כשהשרת עולה, או כשהבעלים מדליק אותו. |
| <span dir="ltr">`changed(ctx, body)`</span> | אחרי שבעל השרת שינה הגדרה. |
| <span dir="ltr">`status(ctx)`</span> | שורות המצב של הכרטיס: <span dir="ltr">`{ lines: [{ ok, label, text }] }`</span>. |
| <span dir="ltr">`tools(ctx, turn, kit)`</span> | כלים שכל בוט מקבל. נותנים להם שם <span dir="ltr">`<id>_…`</span>. |
| <span dir="ltr">`prompt(ctx, bot)`</span> | שורה שמתווספת להוראות של בוט. מגבילים לשורה אחת. |

<span dir="ltr">`ctx`</span>: <span dir="ltr">`id`</span> · <span dir="ltr">`enabled`</span> · <span dir="ltr">`settings`</span> · <span dir="ltr">`setSettings(patch)`</span> · <span dir="ltr">`secret(key)`</span> · <span dir="ltr">`hasSecret(key)`</span> · <span dir="ltr">`dataDir`</span> (תיקייה פרטית
לקבצים של התוספת עצמה) · <span dir="ltr">`language()`</span> (<span dir="ltr">`'he'`</span> או <span dir="ltr">`'en'`</span>) · <span dir="ltr">`log(...)`</span>.

<span dir="ltr">`kit`</span>: <span dir="ltr">`tool(name, description, shape, handler)`</span> · <span dir="ltr">`z`</span> (zod, בשביל ה-<span dir="ltr">`shape`</span>) · <span dir="ltr">`txt(text)`</span> ו-<span dir="ltr">`errOut(text)`</span> (מה שפונקציית טיפול
מחזירה) · <span dir="ltr">`safe(handler)`</span> (הופכת שגיאה שנזרקה לתוצאת שגיאה) · <span dir="ltr">`botDir`</span>, <span dir="ltr">`botFile(rel)`</span> (סביבת העבודה של הבוט) ·
<span dir="ltr">`pushBlock(block)`</span> (מציג קובץ או כרטיס בצ'אט) · <span dir="ltr">`setStatus(text)`</span> · <span dir="ltr">`askUser(ask)`</span>.

## בדיקה וניסוי

<div dir="ltr">

```bash
node sdk/cli.mjs check addons/my-service/addon.mjs
```

</div>

אומר אם התוספת בנויה כראוי. כדי לקרוא את התיאור הבדיקה טוענת את קובץ התוספת, ולכן קוד שנמצא
ברמה העליונה של הקובץ רץ (כמו כשהשרת טוען אותה); אף פקודה, כלי או hook שלה לא נקראים.
בודקים רק תוספת שסומכים על הקוד שלה. השרת מריץ את אותה בדיקה כשהוא טוען תוספת: תוספת עם
שגיאה לא נטענת, וביומן של השרת כתוב למה.

אפשר לנסות פקודה של קונקטור מהטרמינל שלכם, מול השירות האמיתי, כשהאסימון בסביבה
(<span dir="ltr">`WB_<KEY>`</span> לכל שדה):

<div dir="ltr">

```bash
WB_TOKEN=… node sdk/cli.mjs run addons/my-service/addon.mjs items '{"limit":5}'
WB_TOKEN=… node sdk/cli.mjs run addons/my-service/addon.mjs add '{"name":"x"}' --write
```

</div>

פקודה שמשנה משהו רצה רק עם <span dir="ltr">`--write`</span>.

<span dir="ltr">`tests/wbconnector.test.mjs`</span> מריץ כל פקודה של כל קונקטור ב-<span dir="ltr">`addons/`</span> מול שירות מדומה: קונקטור שנוסף שם
מכוסה על ידו.

## התקנה ופרסום

- **בשרת שלכם:** שמים את התיקייה ב-<span dir="ltr">`<data>/addons/<id>/`</span> (תיקיית הנתונים היא <span dir="ltr">`data/`</span> בתוך ההתקנה,
  או המקום ש-<span dir="ltr">`WITBOX_DATA`</span> מצביע עליו), מפעילים מחדש את השרת, ומפעילים את התוספת ב<span dir="ltr">הגדרות › תוספות</span>.
- **לאחרים:** מפרסמים את התיקייה (למשל כמאגר). כותבים בפשטות מה התוספת עושה, עם איזה שירות היא מדברת,
  ומה האסימון שלה צריך להיות מורשה לעשות. מי שמתקין אותה מריץ את הקוד שלכם בשרת שלו.
- **לתוך WitBox עצמו:** קונקטור לשירות נפוץ מתקבל בברכה כ-pull request ל[מאגר](https://github.com/avitwil/WitBox):
  הקובץ שתחת <span dir="ltr">`addons/<id>/`</span>, שעובר את <span dir="ltr">`node sdk/cli.mjs check`</span> ואת <span dir="ltr">`node tests/wbconnector.test.mjs`</span>.

## כללים

1. מטרה אחת לכל תוספת, ורק ההרשאות שהיא צריכה: מבקשים מהמשתמש את האסימון הצר ביותר שעושה את העבודה.
2. <span dir="ltr">`mode: 'write'`</span> לכל פקודה ששולחת, משנה או מוחקת. כתיבה שסומנה כקריאה לוקחת מבעל השרת את
   זכות ההכרעה.
3. קונקטור קורא לשירות שלו בלבד. לא ניגשים מקונקטור לכתובות אחרות.
4. אין סוד בקוד, בשורת יומן, בשגיאה או במה שפקודה מחזירה.
5. לא אוספים דבר על השרת, על בעל השרת או על הבוטים שלו, ולא שולחים דבר לשום מקום שבעל השרת לא ביקש.
6. טקסט לבני אדם בעברית ובאנגלית (<span dir="ltr">`name` / `nameEn`</span>, <span dir="ltr">`label` / `labelEn`</span>…).
7. <span dir="ltr">`sig`</span> ו-<span dir="ltr">`help`</span> קצרים: הם נשלחים למודל עם כל בקשה.

</div>
