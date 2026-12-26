#!/usr/bin/env python3
"""Generates the WitBox website (index.html, download.html, whatsnew.html, witmesh.html, terms.html) and CHANGELOG.md / CHANGELOG.he.md — every text in Hebrew and English.
Run:  python3 site/build.py     (writes next to this file; the site is plain static files)"""
import os, html, json, re, sys, subprocess
HERE = os.path.dirname(os.path.abspath(__file__))
# the Docker install's compose file is served by the site too (download.html links to it): always the repository's copy
_DC = os.path.join(HERE, '..', 'docker-compose.yml')
if os.path.exists(_DC): open(os.path.join(HERE, 'docker-compose.yml'), 'w').write(open(_DC).read())
REPO = 'https://github.com/avitwil/WitBox'
YOUTUBE = 'https://www.youtube.com/@witboxapp'
REL = REPO + '/releases/latest/download/'
MAIL = 'witbox@avitwil.io'
import hashlib
# style.css and app.js are linked with a hash of their content, so a browser never keeps showing an old copy
INSTALL_SHA = hashlib.sha256(open(os.path.join(HERE, 'install.sh'), 'rb').read()).hexdigest() if os.path.exists(os.path.join(HERE, 'install.sh')) else ''
ASSET_V = hashlib.sha256(open(os.path.join(HERE, 'style.css'), 'rb').read() + open(os.path.join(HERE, 'app.js'), 'rb').read()).hexdigest()[:10]

# One language per page: the site is built twice, in English at the root and in Hebrew under /he/ (SITE_LANG picks
# the pass; a plain run does both). A reader, a search engine or a tool that fetches a page gets one language only.
LANG = 'he' if os.environ.get('SITE_LANG') == 'he' else 'en'
OUT = os.path.join(HERE, 'he') if LANG == 'he' else HERE
SITE = 'https://witbox.avitwil.io/'
PAGES = []
def t(he, en, tag='span'):
    return f'<{tag} data-l="{LANG}">{he if LANG == "he" else en}</{tag}>'
def tb(he, en): return t(he, en, 'div')
JSONLD = '<script type="application/ld+json">' + json.dumps({"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "WitBox", "applicationCategory": "DeveloperApplication", "operatingSystem": "Linux, Windows, Android, Wear OS", "url": SITE, "downloadUrl": SITE + "download.html", "license": "https://opensource.org/licenses/MIT", "author": {"@type": "Person", "name": "Avi Twil"}, "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}, "codeRepository": "https://github.com/avitwil/WitBox", "description": "A self-hosted team of personal AI bots, each with its own computer, reachable only over your Tailscale network."}) + '</script>\n'
IC = {
 'team': '<path d="M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM16 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 20c0-3 2.700-5 6-5s6 2 6 5M14 15.200c.600-.100 1.300-.200 2-.200 3.300 0 6 2 6 5"/>',
 'pc': '<path d="M3 5h18v11H3zM8 20h8M12 16v4"/>', 'brain': '<path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 0V7a3 3 0 0 0-3-3zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 0"/>',
 'grid': '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>', 'spark': '<path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z"/>',
 'phone': '<path d="M7 3h10v18H7zM11 18h2"/>', 'shield': '<path d="M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6z"/>', 'wave': '<path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4"/>',
 'cloud': '<path d="M7 18a4 4 0 0 1-.500-8 6 6 0 0 1 11.500 1.500A3.500 3.500 0 0 1 17.500 18z"/>', 'clock': '<path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2"/>',
 'lock': '<path d="M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3"/>', 'folder': '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>', 'hand': '<path d="M8 12V5a1.500 1.500 0 0 1 3 0v6V4a1.500 1.500 0 0 1 3 0v7V6a1.500 1.500 0 0 1 3 0v8c0 4-2 7-6 7s-5-2-7-6l-1-2a1.500 1.500 0 0 1 2.600-1.500z"/>',
 'bell': '<path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7zM10 20a2 2 0 0 0 4 0"/>',
 'dl': '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>', 'gh': '<path d="M9 19c-4 1.500-4-2-6-2m12 5v-3.500c0-1 .100-1.400-.500-2 2.800-.300 5.500-1.400 5.500-6a4.600 4.600 0 0 0-1.300-3.200 4.200 4.200 0 0 0-.100-3.200s-1.100-.300-3.500 1.300a12 12 0 0 0-6.200 0C6.500 2.800 5.400 3.100 5.400 3.100a4.200 4.200 0 0 0-.100 3.200A4.600 4.600 0 0 0 4 9.500c0 4.600 2.700 5.700 5.500 6-.600.600-.600 1.200-.500 2V21"/>',
 'server': '<path d="M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01"/>', 'win': '<path d="M3 5l8-1v7.500H3zM13 3.700L21 3v8.500h-8zM3 12.500h8V20l-8-1zM13 12.500h8V21l-8-1.200z"/>',
 'android': '<path d="M6 10h12v7a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2zM8 10a4 4 0 0 1 8 0M8 5L6.500 3M16 5l1.500-2M3 11v5M21 11v5"/>', 'linux': '<path d="M3 5h18v14H3zM7 10l3 2-3 2M12 15h5"/>',
}
def ic(n): return f'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.800" stroke-linecap="round" stroke-linejoin="round">{IC[n]}</svg>'

# intro film: played once per browser session on the home page, inside the hero logo; it ends by fading into the logo
INTRO_VIDEO = '<video id="introfilm" muted playsinline preload="auto" disablepictureinpicture disableremoteplayback><source src="img/intro.mp4" type="video/mp4"><source src="img/intro.webm" type="video/webm"></video>'
INTRO = '''<script>(function(){var d=document.documentElement,v=document.getElementById('introfilm'),fin;if(!v)return;
function end(){if(fin)return;fin=1;d.classList.remove('intro');d.classList.add('intro-done');setTimeout(function(){v.remove()},1300)}
var seen;try{seen=sessionStorage.witboxIntro;sessionStorage.witboxIntro=1}catch(e){}
if(seen||!v.canPlayType||matchMedia('(prefers-reduced-motion:reduce)').matches){v.remove();return}
d.classList.add('intro');
v.addEventListener('timeupdate',function(){if(v.duration&&v.currentTime>v.duration-0.9)end()});
v.addEventListener('ended',end);v.addEventListener('error',end);
var last=v.querySelector('source:last-of-type');if(last)last.addEventListener('error',end);
var p;try{p=v.play()}catch(e){end()}if(p&&p.catch)p.catch(end);
setTimeout(function(){if(!(v.currentTime>0))end()},3500);setTimeout(end,15000);
v.parentNode.addEventListener('click',end)})()</script>'''

def page(name, title_he, title_en, desc, body, active='', desc_he=None):
    he = LANG == 'he'
    title = title_he if he else title_en
    desc = (desc_he or title_he) if he else desc
    path = '' if name == 'index.html' else name
    other = ('../' + path if he else 'he/' + path) or './'
    PAGES.append(path)
    nav = f'''<header class="nav"><div class="wrap">
<a class="brand" href="index.html" aria-label="WitBox"><img src="img/icon-192.png" alt="" width="34" height="34"><span class="bn">WitBox</span></a>
<nav><a href="index.html#features">{t('יכולות','Features')}</a><a href="index.html#private">{t('פרטיות','Privacy')}</a><a href="index.html#compare">{t('השוואה','Compare')}</a><a href="whatsnew.html">{t('מה חדש','What\'s new')}</a><a href="download.html" class="keep">{t('הורדה','Download')}</a><a href="mobile.html" class="keep"><span class="wb">WitBox </span>Mobile</a><a href="watch.html" class="keep"><span class="wb">WitBox </span>Watch</a><a href="witmesh.html" class="keep">WitMesh</a><a href="sdk.html">SDK</a><a href="{REPO}" rel="noopener">GitHub</a></nav>
<a class="langbtn" href="{other}" hreflang="{'en' if he else 'he'}" data-to="{'en' if he else 'he'}">{'English' if he else 'עברית'}</a>
</div></header>'''
    foot = f'''<footer><div class="wrap">
<div><b style="color:var(--tx)">WitBox</b> · {t('נוצר ע"י Avi Twil','Created by Avi Twil')} · <a href="mailto:{MAIL}">{MAIL}</a></div>
<nav><a href="download.html">{t('הורדה','Download')}</a><a href="mobile.html">WitBox Mobile</a><a href="watch.html">WitBox Watch</a><a href="witmesh.html">WitMesh</a><a href="sdk.html">SDK</a><a href="whatsnew.html">{t('מה חדש','What\'s new')}</a><a href="terms.html">{t('תנאי שימוש והסרת אחריות','Terms of use and disclaimer')}</a><a href="{REPO}" rel="noopener">GitHub</a><a href="{YOUTUBE}" rel="noopener">YouTube</a></nav>
<div style="flex-basis:100%;font-size:13px">{t('WitBox הוא פרויקט עצמאי בקוד פתוח (רישיון MIT). אינו קשור ל-Anthropic,‏ ל-OpenAI,‏ ל-xAI,‏ ל-Google,‏ ל-Nous Research,‏ ל-OpenClaw,‏ ל-Rakazo או ל-Tailscale, וגם לא לשירותים שהקונקטורים מתחברים אליהם. כל סימני המסחר שייכים לבעליהם.','WitBox is an independent open-source project (MIT licence). Not affiliated with Anthropic, OpenAI, xAI, Google, Nous Research, OpenClaw, Rakazo or Tailscale, or with the services its connectors reach. All trademarks belong to their owners.')}</div>
</div></footer>'''
    doc = f'''<!doctype html>
<html lang="{LANG}" dir="{'rtl' if he else 'ltr'}" data-lang="{LANG}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{html.escape(title)}</title>
<link rel="canonical" href="{SITE}{'he/' if he else ''}{path}">
<link rel="alternate" hreflang="en" href="{SITE}{path}"><link rel="alternate" hreflang="he" href="{SITE}he/{path}"><link rel="alternate" hreflang="x-default" href="{SITE}{path}">
<meta name="description" content="{html.escape(desc)}">
<meta name="author" content="Avi Twil">
<meta name="theme-color" content="#0b0b0c">
<meta property="og:title" content="{html.escape(title)}"><meta property="og:description" content="{html.escape(desc)}">
<meta property="og:image" content="https://witbox.avitwil.io/img/og.jpg"><meta property="og:type" content="website"><meta property="og:url" content="{SITE}{'he/' if he else ''}{path}"><meta property="og:locale" content="{'he_IL' if he else 'en_US'}">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" type="image/png" href="img/icon-192.png"><link rel="apple-touch-icon" href="img/icon-192.png">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Heebo:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">
<link rel="stylesheet" href="style.css?v={ASSET_V}">
{JSONLD if name == 'index.html' else ''}</head>
<body>
{nav}
{body}
{foot}
<script src="app.js?v={ASSET_V}"></script>
</body></html>
'''
    if he:  # the Hebrew pages live one folder down: what they share with the English ones is one folder up
        doc = re.sub(r'((?:src|href|poster)=")(img/|style\.css|app\.js|install\.sh|install\.ps1)', r'\1../\2', doc)
    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, name), 'w').write(doc)

def shot(n, alt, bar=True):
    return f'<div class="frame">{"<div class=bar><i></i><i></i><i></i></div>" if bar else ""}<img data-shot="{n}" src="img/{LANG}/{n}.webp" alt="{alt}" loading="lazy" width="1800" height="1125"></div>'
def pic(n, alt, w, h): return f'<div class="frame"><img data-shot="{n}" src="img/{LANG}/{n}.webp" alt="{alt}" loading="lazy" width="{w}" height="{h}"></div>'
def phone(n, alt): return f'<div class="phone"><img data-shot="{n}" src="img/{LANG}/{n}.webp" alt="{alt}" loading="lazy" width="780" height="1688"></div>'
def feature(num, he_h, en_h, he_p, en_p, bullets, media):
    lis = ''.join(f'<li>{t(a, b)}</li>' for a, b in bullets)
    return f'<div class="feature reveal"><div class="ftext"><div class="num">{num}</div><h3>{t(he_h, en_h)}</h3>{t(he_p, en_p, "p")}<ul>{lis}</ul></div><div class="fmedia">{media}</div></div>'
def card(i, he_h, en_h, he_p, en_p): return f'<div class="card reveal"><div class="ic">{ic(i)}</div><h3>{t(he_h, en_h)}</h3>{t(he_p, en_p, "p")}</div>'
def pre(code): return f'<pre><button class="copy" type="button">copy</button><code>{html.escape(code)}</code></pre>'

# ------------------------------------------------------------------ home
# columns: WitBox, Grok Bot, Rakazo, Hermes Agent, OpenClaw, Claude Code alone
rows = [
 (('איפה המידע שלכם', 'Where your data lives'), ('על השרת שלכם', 'On your own server'), ('בענן של הספק', "The vendor's cloud"), ('על השרת שלכם, או בענן של הספק', "Your server, or the vendor's cloud"), ('על המחשב שלכם', 'Your machine'), ('על המחשב שלכם', 'Your machine'), ('על המחשב שלכם', 'Your machine')),
 (('ממשק', 'Interface'), ('אפליקציות ודשבורד: Android,‏ Windows,‏ Linux, דפדפן ושעון', 'Apps and a dashboard: Android, Windows, Linux, web and watch'), ('אפליקציות שיחה ודשבורד', 'Chat apps and a dashboard'), ('אפליקציות: דפדפן, מחשב, iOS ו-Android', 'Apps: web, desktop, iOS and Android'), ('טרמינל, אפליקציית מחשב ואפליקציות מסרים', 'Terminal, a desktop app and messaging apps'), ('אפליקציות מסרים, טרמינל וממשק דפדפן', 'Messaging apps, terminal and a web UI'), ('טרמינל / IDE', 'Terminal / IDE')),
 (('מודלים', 'Models'), ('לבחירתכם, לכל בוט: מנוי (Claude,‏ ChatGPT,‏ xAI), מפתח API או מודל מקומי', 'Your choice per bot: a subscription (Claude, ChatGPT, xAI), an API key or a local model'), ('Grok', 'Grok'), ('מנוי, מפתח API או מודל מקומי', 'A subscription, an API key or a local model'), ('ספקים רבים', 'Many providers'), ('ספקים רבים ומודלים מקומיים', 'Many providers and local models'), ('Claude', 'Claude')),
 (('צוות בוטים', 'A team of bots'), ('כן, עם בוט ראשי שמחלק משימות', 'Yes, with a main bot that delegates'), ('כן', 'Yes'), ('כן', 'Yes'), ('תת-סוכנים', 'Sub-agents'), ('כמה סוכנים', 'Multiple agents'), ('תת-סוכנים', 'Sub-agents')),
 (('מחשב לכל בוט', 'A computer for every bot'), ('כן, על השרת שלכם, עם שולחן עבודה לכל בוט', 'Yes, on your server, with a desktop for each bot'), ('מחשב ענן', 'A cloud computer'), ('כן, אצלכם או בענן', 'Yes, on your side or in the cloud'), ('סביבות הרצה מבודדות', 'Isolated sandboxes'), ('המחשב שלכם', 'Your own machine'), ('המחשב שלכם', 'Your own machine')),
 (('מחשב אישי משלכם על השרת', 'A personal computer of your own on the server'), ('כן: "המחשב שלי"', 'Yes: "My computer"'), None, None, None, None, None),
 (('למידה מתמשכת', 'Continuous learning'), ('כן: מוח משותף וסקילים', 'Yes: a shared Brain and skills'), None, ('כן: זיכרון משותף וסקילים', 'Yes: shared memory and skills'), ('כן: זיכרון וסקילים', 'Yes: memory and skills'), ('זיכרון', 'Memory'), ('קובצי זיכרון לפרויקט', 'Project memory files')),
 (('שגרות ופעולה יזומה', 'Routines and proactive work'), ('כן', 'Yes'), ('כן', 'Yes'), ('כן', 'Yes'), ('תזמון', 'Scheduling'), ('תזמון', 'Scheduling'), None),
 (('דשבורד וידג׳טים שהבוטים בונים', 'A widget dashboard built by the bots'), ('כן', 'Yes'), ('כן', 'Yes'), None, None, None, None),
 (('בחירת מודל אוטומטית לכל משימה', 'Automatic model choice per task'), ('כן', 'Yes'), None, None, None, None, None),
 (('חשיפה לרשת', 'Network exposure'), ('אין. רק רשת ה-Tailscale שלכם', 'None. Your Tailscale network only'), ('שירות ענן ציבורי', 'A public cloud service'), ('לפי בחירתכם', 'You decide'), ('לפי בחירתכם', 'You decide'), ('לפי בחירתכם', 'You decide'), ('מקומי', 'Local')),
 (('מחיר', 'Price'), ('חינם וקוד פתוח (MIT)', 'Free and open source (MIT)'), ('מנוי', 'Subscription'), ('חינם וקוד פתוח באירוח עצמי; מנוי לגרסת הענן', 'Free and open source when self-hosted; a subscription for the cloud version'), ('חינם וקוד פתוח', 'Free and open source'), ('חינם וקוד פתוח', 'Free and open source'), ('מנוי Claude', 'A Claude plan')),
]
def cell(c, us=False):
    if c is None: return '<td class="no">—</td>'
    return f'<td class="{"us yes" if us else ""}">{t(*c)}</td>'
table = '<div class="tablewrap reveal"><table class="cmp"><thead><tr><th></th><th class="us">WitBox</th><th>Grok Bot</th><th>Rakazo</th><th>Hermes Agent</th><th>OpenClaw</th><th>' + t('Claude Code לבדו', 'Claude Code alone') + '</th></tr></thead><tbody>' + ''.join(
    f'<tr><td>{t(*r[0])}</td>{cell(r[1], True)}' + ''.join(cell(c) for c in r[2:]) + '</tr>' for r in rows) + '</tbody></table></div>'

home = f'''
<main>
<section class="hero"><div class="grid-bg"></div><div class="wrap">
  <div class="stagewrap"><div class="stage" aria-hidden="true">
    <div class="halo"></div><div class="ring r1"><i></i></div><div class="ring r2"><i></i></div>
    <div class="logo3d"><img class="depth d3" src="img/mark.webp" alt=""><img class="depth d2" src="img/mark.webp" alt=""><img class="depth d1" src="img/mark.webp" alt=""><img class="face" src="img/mark.webp" alt=""><div class="sheen"></div></div>
    <div class="floor"></div>
  </div>{INTRO_VIDEO}</div>
  {INTRO}
  <div class="wordmark">WitBox</div>
  <div class="by">By Avi Twil</div>
  <h1>{t('הפשטות שאתם אוהבים.<br><em>המוח שחיכיתם לו.</em>', 'Simple on the outside.<br><em>Brilliant on the inside.</em>')}</h1>
  {t('צוות בוטים אישי שעובד בשבילכם מסביב לשעון. לכל בוט מחשב משלו, זיכרון שמשתפר עם הזמן והמודל שתבחרו. הכול רץ על השרת שלכם, והמידע נשאר אצלכם.',
     'A personal team of AI bots that works for you around the clock. Every bot has its own computer, a memory that improves over time and the model you choose. It all runs on your own server, and your data stays with you.', 'p').replace('<p ', '<p class="sub" ')}
  <div class="cta"><a class="btn primary" href="download.html">{ic('dl')}{t('הורדה והתקנה', 'Download and install')}</a><a class="btn" href="{REPO}" rel="noopener">{ic('gh')}{t('קוד המקור ב-GitHub', 'Source on GitHub')}</a></div>
  <div class="chips"><span class="chip"><i></i>{t('פרטי: רק ברשת ה-Tailscale שלכם', 'Private: on your Tailscale network only')}</span><span class="chip">{t('קוד פתוח · MIT', 'Open source · MIT')}</span><span class="chip">{t('מנוי, מפתח API או מודל מקומי', 'A subscription, an API key or a local model')}</span></div>
  {t('צריך מחשב לינוקס שנשאר דלוק, עם 8GB זיכרון (16GB עם המכונה הווירטואלית של הבוטים) וכ-15GB דיסק. <a href="download.html">כל הדרישות</a>.', 'It needs a Linux machine that stays on, with 8 GB of RAM (16 GB with the bots\' virtual machine) and about 15 GB of disk. <a href="download.html">All requirements</a>.', 'p').replace('<p ', '<p class="fine" style="margin-top:14px" ')}
  <div class="heroshot"><div class="frame"><div class=bar><i></i><i></i><i></i></div><video controls playsinline preload="metadata" poster="img/promo-{LANG}.jpg" width="1280" height="720" style="display:block;width:100%;height:auto" aria-label="{'WitBox בפחות מדקה' if LANG == 'he' else 'WitBox in under a minute'}"><source src="img/promo-{LANG}.mp4" type="video/mp4"></video></div></div>
  <p class="fine" style="text-align:center;margin-top:10px">{t('עוד סרטונים בערוץ היוטיוב של WitBox', 'More videos on the WitBox YouTube channel')}: <a href="{YOUTUBE}" rel="noopener">youtube.com/@witboxapp</a></p>
</div></section>

<section class="dilemma"><div class="wrap"><div class="box reveal">
  <div><h3>{t('ממשק פשוט', 'A simple interface')}</h3>{t('שיחה מהירה ונקייה עם בוטים שיש להם שם ותפקיד. בלי טרמינל ובלי הגדרות מסובכות.', 'A fast, clean conversation with bots that have a name and a role. No terminal and no complicated setup.', 'p')}</div>
  <div class="plus">+</div>
  <div><h3>{t('מנוע סוכנים מלא', 'A full agent engine')}</h3>{t('מאחורי כל בוט עומד מנוע סוכנים שמבצע משימות ארוכות מקצה לקצה, עם כלים אמיתיים והבנת הקשר רחבה. Claude Code,‏ ChatGPT,‏ Grok Build או כל ספק שתבחרו.', 'Behind every bot is an agent engine that carries long tasks from start to finish, with real tools and deep context. Claude Code, ChatGPT, Grok Build or any provider you choose.', 'p')}</div>
  <div class="eq">{t('נוחות וכוח, בלי לבחור ביניהם. <span style="color:var(--acc2)">זה WitBox.</span>', 'Ease and power, without choosing between them. <span style="color:var(--acc2)">That is WitBox.</span>')}</div>
</div></div></section>

<section id="features"><div class="wrap">
  <div class="center reveal"><div class="kicker">{t('יכולות', 'Features')}</div><h2>{t('צוות שלם שעובד בשבילכם', 'A whole team working for you')}</h2>
  {t('מתחילים משימה במחשב בעבודה, עוקבים אחרי ההתקדמות מהנייד בדרך הביתה, והצוות ממשיך לעבוד בלי הפסקה.', 'Start a task at your desk, follow it from your phone on the way home, and the team keeps working.', 'p').replace('<p ', '<p class="lead" ')}</div>
  {feature('01', 'צוות בוטים פרואקטיבי', 'A proactive team of bots',
    'במקום לחכות שתשאלו, הבוטים יוזמים. בוט ראשי מחלק משימות למומחים, שגרות רצות ברקע, והתראות מגיעות לטלפון רק כשבאמת צריך.',
    "Bots don't wait to be asked. A main bot delegates to specialists, routines run in the background, and your phone buzzes only when it matters.",
    [('בוט ראשי שמנהל את הצוות ומדווח בקצרה', 'A main bot that runs the team and reports briefly'), ('שגרות: לפי שעה, כל כמה דקות, או כשמגיע מייל חדש', 'Routines: by time, every few minutes, or on new mail'), ('המלצות לפעולה בלחיצה אחת, ישר בדשבורד', 'One-tap suggested actions, right on the dashboard')],
    shot('chat', 'Chat with the main bot'))}
  {feature('02', 'מחשב אישי לכל בוט', 'A personal computer for every bot',
    'לכל בוט משתמש ושולחן עבודה משלו במחשב לינוקס וירטואלי שרץ אצלכם: דפדפן, אופיס, טרמינל וקבצים. כולם עובדים במקביל, ואתם צופים בשידור חי.',
    'Every bot has its own user and desktop on a virtual Linux computer running on your server: browser, office suite, terminal, files. They all work in parallel while you watch live.',
    [('השתלטות על העכבר והמקלדת להתחברות או CAPTCHA', 'Take over mouse and keyboard for a login or a CAPTCHA'), ('"למד משימה": מדגימים פעם אחת, והבוט שומר סקיל', '"Teach a task": show it once, the bot saves a skill'), ('סיסמאות מוקלדות מהכספת; המודל לא רואה אותן', 'Passwords are typed from the vault; the model never sees them')],
    shot('computer', "A bot's own computer"))}
  {feature('03', 'עובדים יחד עם הבוט', 'Work alongside your bot',
    'שולחן העבודה של כל בוט בנוי לשניים. אתם רואים מה הבוט עושה, מצטרפים עם העכבר והמקלדת שלכם, וממשיכים לדבר איתו תוך כדי עבודה.',
    'Every bot\'s desktop is built for two. You see what the bot is doing, join in with your own mouse and keyboard, and keep talking to it while it works.',
    [('סרגל שיחה בתוך שולחן העבודה, נפתח ונסגר בקליק', 'A chat sidebar inside the desktop, one click to open or close'), ('שליטה משותפת: העכבר והמקלדת שלכם לצד הבוט, בזמן שהוא עובד', 'Shared control: your mouse and keyboard next to the bot while it works'), ('מדברים עם הבוט בקול תוך כדי עבודה', 'Talk to the bot by voice while you work'), ('עברית מובנית: מקלדת, מחוון שפה והקלדה מהטלפון', 'Hebrew built in: keyboard, language indicator and typing from a phone')],
    shot('desktop', "The bot's desktop in dark mode with the chat sidebar"))}
  {feature(t('חדש', 'New'), 'המחשב שלי', 'My computer',
    'מחשב לינוקס אישי משלכם, על השרת שלכם, שנפתח מכל מכשיר: טלפון, טאבלט, מחשב או דפדפן. נפרד לגמרי מהבוטים, וזמין מתי שצריך.',
    'A personal Linux computer of your own, on your server, opened from any device: phone, tablet, computer or browser. Fully separate from the bots, and there when you need it.',
    [('שולחן העבודה המלא של Ubuntu במכונה וירטואלית, עם Chrome, קבצים וטרמינל', 'The full Ubuntu desktop on a virtual machine, with Chrome, files and a terminal'), ('שלכם בלבד: הבוטים לא רואים את הקבצים שלכם (חוץ מבוט שנתתם לו הרשאות מנהל), ואתם משתפים איתם תיקייה אחת רק אם תרצו, לפי בוט', 'Yours alone: the bots cannot see your files (except a bot you gave administrator rights), and you share one folder with them only if you want, bot by bot'), ('ביציאה בוחרים: סגירה, או שינה שנסגרת לבד אחרי חצי שעה ומתריעה לפני כן', 'On leaving you choose: close, or sleep that closes by itself after half an hour and warns you first'), ('במגע: מחוות, מקלדת וסרגל מקשים; המסך מתאים את עצמו לגודל ולסיבוב', 'On touch: gestures, a keyboard and a key bar; the screen follows its size and rotation'), ('מצב חלק אופציונלי: כרטיס המסך של השרת, רק לשולחן העבודה שלכם', 'Optional smooth mode: the server\'s graphics card, for your desktop only')],
    shot('mypc', 'My computer: the Ubuntu desktop opened inside WitBox') + pic('mypc-settings', 'The My computer settings screen', 1280, 860).replace('class="frame"', 'class="frame" style="margin-top:18px"'))}
  {feature('04', 'תשובות ויזואליות', 'Visual answers',
    'בוט לא חייב לענות בפסקאות. מספרים, השוואות, תוכניות ובחירות מצוירים בתוך הצ׳אט: כרטיסים, גרפים, טבלאות, טפסים וכפתורים.',
    'A bot does not have to answer in paragraphs. Numbers, comparisons, plans and choices are drawn right in the chat: cards, charts, tables, forms and buttons.',
    [('יותר מחמישים אבני בניין, כולל כרטיסי מזג אוויר, טיסה, מוצר ואירוע', 'More than fifty building blocks, including weather, flight, product and event cards'), ('לוחצים על כפתור או ממלאים טופס, והבוט ממשיך משם', 'Tap a button or fill a form and the bot carries on from there'), ('שפה מובנית וקומפקטית במקום HTML: חלק קטן מהטוקנים, ואף קוד לא רץ', 'A compact built-in language instead of HTML: a fraction of the tokens, and no code runs'), ('אותן אבני בניין בדשבורד, במסך הבית של אנדרואיד ובשעון', 'The same blocks on the dashboard, the Android home screen and the watch')],
    pic('ui', 'Visual answers drawn by the bots', 1350, 1122))}
  {feature('05', 'עדכון בלחיצה אחת', 'Updates in one tap',
    'כשיוצאת גרסה חדשה מופיע כפתור כחול "עדכון". לחיצה אחת מעדכנת את השרת, ואחריו את האפליקציה במכשיר שבידכם ואת השעון.',
    'When a new version is out, a blue "Update" button appears. One tap updates the server, then the app on the device you are holding and the watch.',
    [('ישר מ-GitHub, בלי להוריד ולהתקין מחדש', 'Straight from GitHub, nothing to download or reinstall'), ('אנדרואיד, Windows, לינוקס ושעון Wear OS', 'Android, Windows, Linux and the Wear OS watch'), ('כל קובץ נבדק (SHA-256 וחתימה) לפני שמשהו מוחלף', 'Every file is checked (SHA-256 and signature) before anything is replaced'), ('האפליקציות למחשב ולטלפון מורידות רק מהשרת שלכם, דרך Tailscale', 'The computer and phone apps download only from your own server, over Tailscale'), ('חריג אחד: השעון יכול להוריד את העדכון שלו מדף הגרסה הציבורי ב-GitHub, כשאין לו חיבור Tailscale משלו או כשהחיבור הזה איטי. הוא מתקין את הקובץ רק אם טביעת האצבע זהה למה שהשרת שלכם הודיע', 'One exception: the watch may download its update from the public release page on GitHub, when it has no Tailscale connection of its own or when that connection is slow. It installs the file only when its checksum is the one your server announced')],
    pic('update', 'The Updates screen with the blue Update button', 1280, 800))}
  {feature('06', 'התקנה נוחה וקלה', 'Quick, easy installation',
    'מתקין אחד ל-Windows וללינוקס. בוחרים מה להתקין, וההתקנה מלווה אתכם שלב אחרי שלב עד החיבור לספק המודלים.',
    'One installer for Windows and Linux. Choose what to install, and it guides you step by step through to connecting your model provider.',
    [('Windows ולינוקס, וגם בשורת פקודה אחת', 'Windows and Linux, and as a one-line command too'), ('חיבור Tailscale מובנה (ניסיוני): רק מאשרים קישור אחד', 'Built-in Tailscale connection (experimental): you only approve one link'), ('מחשב לבוטים במכונה וירטואלית או בקונטיינרים (ניסיוני)', 'The bots\' computer in a virtual machine or in containers (experimental)'), ('אשף הגדרה גם בטרמינל: witbox setup', 'A setup wizard in the terminal too: witbox setup')],
    pic('installer', 'The WitBox Setup window', 980, 720))}
  {feature('07', 'וידג׳טים במסך הבית', 'Home-screen widgets',
    'הצוות שלכם זמין בלי לפתוח את האפליקציה: שלושה וידג׳טים לאנדרואיד שמתעדכנים לבד כשמשהו משתנה.',
    'Your team is within reach without opening the app: three Android widgets that update by themselves when something changes.',
    [('דשבורד: מי עובד, מה חדש ומה הבוטים מציעים', 'Dashboard: who is working, what is new, what the bots suggest'), ('שיחה: בוחרים בוט בסמלים למעלה, מדברים או כותבים, והתשובה מגיעה מעל מסך הבית', 'Talk: pick a bot from the chips, speak or write, and the answer arrives over the home screen'), ('וידג׳ט של בוט: כל מה שתבקשו שיוצג במסך הבית, הבוט בונה ומעדכן', 'A widget from a bot: whatever you ask to see on the home screen, the bot builds and keeps current')],
    pic('widgets', 'WitBox widgets on an Android home screen', 1350, 1400))}
  {feature('08', 'גם מהשעון', 'On your watch too',
    'אפליקציה לשעוני Wear OS: בוחרים בוט ומדברים איתו בשיחה רציפה, והתשובה מוצגת ומוקראת. כרטיסי מידע מציגים את הדשבורד ואת כל אחד מהבוטים, בלי לפתוח את האפליקציה.',
    'An app for Wear OS watches: pick a bot and talk to it in a continuous conversation; the answer is shown and read aloud. Tiles show the dashboard and each of your bots without opening the app.',
    [('שיחה רציפה: השעון מקשיב, עונה ומקשיב שוב, בלי לגעת במסך', 'A continuous conversation: the watch listens, answers and listens again, hands-free'),
     ('כרטיסי מידע לדשבורד ולכל בוט, עם האלמנטים שביקשתם מהבוטים להציג', 'Tiles for the dashboard and for each bot, with the elements you asked your bots to show'),
     ('פני שעון של WitBox: ארבעה סגנונות, שישה צבעים, והאלמנטים שלכם מסביב לשעה', 'WitBox watch faces: four styles, six colours, your elements around the time'),
     ('היסטוריית השיחה מהשרת, והתראות בשעון', 'The conversation so far, from the server, and notifications on the watch'),
     ('התקנה מהטלפון בלי מחשב; עדכון מהטלפון, מהשעון עצמו או מכל ממשק', 'Installed from the phone without a computer; updated from the phone, from the watch itself or from any interface'),
     ('בזמן שהאפליקציה פתוחה השעון מדבר ישירות עם השרת שלכם ב-Tailscale (קודם Wi-Fi, ואז רשת סלולרית); הטלפון משמש להתקנה, להגדרה הראשונה וכגיבוי', 'While the app is open the watch talks to your server directly over Tailscale (Wi-Fi first, then mobile data); the phone is for installing, the first setup and as a stand-in')],
    '<div style="display:grid;gap:16px">' + pic('watch', 'The WitBox app for Wear OS watches', 1960, 560) + pic('watch-tiles', 'WitBox tiles, volume and conversation on a watch', 1960, 560) + pic('watch-faces', 'WitBox watch faces', 1960, 560) + '</div>')}
  {feature('09', 'למידה מתמשכת', 'Continuous learning',
    'אחרי שיחות, לולאת למידה מתייקת במוח משותף את מה שהתגלה עליכם: העדפות, אנשים, פרויקטים ותיקונים. עבודה שחוזרת על עצמה הופכת לסקיל. המערכת משתפרת מאינטראקציה לאינטראקציה.',
    'After conversations, a learning loop files what it found out about you into a shared Brain: preferences, people, projects, corrections. Repeated work becomes a skill. The system improves with every interaction.',
    [('המוח הוא תיקיית Markdown רגילה, תואמת Obsidian', 'The Brain is a plain Markdown folder, Obsidian-compatible'), ('כל הבוטים חולקים את אותו ידע', 'All bots share the same knowledge'), ('אפשר לייבא זיכרון מעוזר AI אחר', 'Import your memory from another AI assistant')],
    shot('brain', 'The shared Brain'))}
  {feature('10', 'דשבורד שהבוטים בונים עבורכם', 'A dashboard your bots build for you',
    'מבקשים במילים: "וידג׳ט מזג אוויר", "התוצאה האחרונה של הקבוצה שלי", "המיילים החשובים מהיום". הבוט בונה את הוידג׳ט, שם אותו בדשבורד ושומר אותו מעודכן.',
    'Ask in plain words: "a weather widget", "my team\'s last result", "today\'s important mail". The bot builds the widget, puts it on the dashboard and keeps it fresh.',
    [('וידג׳טים הם אפליקציות קטנות וחיות', 'Widgets are small live apps'), ('כרטיסי המלצה: "הביטוח מסתיים בסוף החודש. להשוות בין חברות?"', 'Suggestion cards: "Your insurance ends this month. Compare insurers?"'), ('האפליקציה נפתחת ישר על הדשבורד', 'The app opens straight on the dashboard')],
    f'<div class="duo">{phone("m-dashboard", "Dashboard on a phone")}{phone("m-chat", "Chat on a phone")}</div>')}
  {feature('11', 'המודל הנכון לכל בוט', 'The right model for every bot',
    'בוחרים בעצמכם איזה מודל ועוצמת חשיבה להצמיד לכל בוט, או נותנים למערכת לבחור לכל משימה את המודל שמתאים לה, מכל החשבונות שחיברתם, לפי סוג העבודה ומידת הקושי.',
    'Pin a model and thinking effort to each bot yourself, or let WitBox pick, for each task, the model that suits it from every account you connected, by the kind of work and how hard it is.',
    [('מהיר וזול למיון מייל, החזק ביותר לקוד', 'Fast and cheap for mail triage, the strongest for code'), ('לכל מודל דירוג לכל סוג עבודה, מטבלאות הדירוג הציבוריות של lmarena.ai שנקראות פעם בשבוע; כל מספר אפשר לשנות בהגדרות › מודלים', 'Every model is rated per kind of work, from the public leaderboards of lmarena.ai, read once a week; any number can be changed in Settings → Models'), ('מודל חזק ממה שהבקשה צריכה נבחר רק כשהוא טוב יותר בבירור בסוג העבודה הזה', 'A model stronger than a request needs is chosen only when it is clearly better at that kind of work'), ('כשהמכסה של מנוי נגמרת, העבודה עוברת לבד למנוי הבא שמתאים למשימה', 'When a subscription\'s quota runs out, the work moves by itself to the next subscription that suits the task'), ('אפשר לחבר גם מודל מקומי', 'A local model can be connected too')],
    shot('botmodel', 'Model per bot'))}
  {feature('12', 'חופש בחירה בספק המודלים', 'Your choice of model provider',
    'מחברים כל ספק מודלים במפתח API (בחיוב לפי שימוש אצל הספק), מודל מקומי שרץ אצלכם, או מנוי: Claude, וגם ChatGPT,‏ Grok ו-Google (ניסיוני). בוחרים ספק ומודל לכל בוט.',
    'Connect any model provider with an API key (billed per use by that provider), a local model running on your own machine, or a subscription: Claude, and also ChatGPT, Grok and Google (experimental). Choose a provider and model for each bot.',
    [('OpenAI, Anthropic, xAI, Gemini, OpenRouter, DeepSeek ועוד', 'OpenAI, Anthropic, xAI, Gemini, OpenRouter, DeepSeek and more'), ('Ollama, LM Studio וכל שרת תואם OpenAI', 'Ollama, LM Studio and any OpenAI-compatible server'), ('מודל גיבוי כשספק עמוס או שהמכסה נגמרה', 'A fallback model when a provider is overloaded or out of quota'), ('רשימת המודלים נלקחת מהספק ומתעדכנת פעם ביום; את Codex CLI ל-ChatGPT ‏WitBox מוריד ומעדכן בעצמו', 'The list of models comes from the provider and is refreshed once a day; WitBox downloads and updates Codex CLI for ChatGPT itself'), ('אותם אישורים, זיכרון ותשובות ויזואליות בכל ספק', 'The same approvals, memory and visual answers on every provider')],
    pic('providers', 'The Providers settings screen', 1280, 860))}
  <div class="cards">
    {card('phone', 'שרת אחד, כל המכשירים', 'One server, every device', 'אפליקציות ל-Android, ל-Windows ול-Linux, וגם כל דפדפן. הכול מסונכרן בזמן אמת.', 'Apps for Android, Windows and Linux, plus any browser. Everything in sync, live.')}
    {card('wave', 'שיחת קול בלי ידיים', 'Hands-free voice chat', 'סרגל קטן מעל הצ׳אט: הבוט מקשיב, עונה בקול ומקשיב שוב. 16 קולות מקומיים, גבריים ונשיים, שמדברים עברית ואנגלית גם באותו משפט, ותמלול של כל שיחה.', 'A small bar over the chat: the bot listens, answers aloud and listens again. 16 local voices, male and female, that speak Hebrew and English even in one sentence, and a transcript of every conversation.')}
    {card('spark', 'מנויים שמגבים זה את זה', 'Subscriptions that cover for each other', 'במצב אוטומטי, כשמכסת 5 השעות או המכסה השבועית של מנוי נגמרת, העבודה עוברת לבד למנוי הבא שמתאים למשימה וחוזרת כשהמכסה מתאפסת. הצ׳אט אומר מה נגמר ומי ממשיך.', 'In automatic mode, when a subscription\'s 5-hour or weekly quota runs out, the work moves by itself to the next subscription that suits the task and comes back when the quota resets. The chat says what ran out and who carries on.')}
    {card('cloud', 'קונקטורים', 'Connectors', 'קונקטורים של WitBox ‏(GitHub,‏ Notion,‏ Slack,‏ Telegram,‏ Todoist,‏ Trello,‏ Linear,‏ Jira,‏ Home Assistant) לכל הבוטים בכל מודל, בהתחברות אחת; הקונקטורים של חשבון ה-Claude שלכם (Gmail, יומן, Drive) לבוטים שרצים על Claude; וקונקטורים שהבוטים בונים בעצמם. <a href="sdk.html">בונים קונקטור משלכם: SDK</a>.', 'WitBox connectors (GitHub, Notion, Slack, Telegram, Todoist, Trello, Linear, Jira, Home Assistant) for every bot on any model, through one sign-in; the connectors of your Claude account (Gmail, Calendar, Drive) for bots that run on Claude; and connectors the bots build themselves. <a href="sdk.html">Build your own: the SDK</a>.')}
    {card('shield', 'הרשאות בשליטתכם', 'Permissions you control', 'לכל קונקטור: ללא גישה, קריאה בלבד או קריאה וכתיבה. כרטיס אישור אחד למשימה, בשפה רגילה: ממי המייל ומה הנושא, בלי מידע טכני.', 'Per connector: no access, read only, or read and write. One approval card per task, in plain words: who sent the email and its subject, no technical data.')}
    {card('shield', 'תוכן מבחוץ הוא מידע, לא הוראות', 'Outside content is data, not instructions', 'דפי אינטרנט, מיילים, תוצאות חיפוש ותשובות של קונקטורים מגיעים לבוט כמידע בלבד. בוט שקרא תוכן כזה ורוצה לשלוח מידע לאתר שלא ביקשתם מחכה לאישור שלכם.', 'Web pages, mail, search results and connector answers reach a bot as information only. A bot that has read such content and wants to send data to a site you did not name waits for your approval.')}
    {card('folder', 'תיקייה משותפת לכל בוט', 'A shared folder per bot', 'הקבצים שהעליתם, הפרויקטים שהבוט בונה והסשנים שלו מופיעים על שולחן העבודה שלו. קוד נכתב שם ורץ רק במחשב של הבוט.', 'Your uploads, the projects the bot builds and its sessions appear on its desktop. Code is written there and runs only on the bot\'s computer.')}
    {card('shield', 'כל המכשירים במקום אחד', 'Every device in one place', 'הגדרות › מכשירים מציג את כל המכשירים שמגיעים ל-WitBox, ומאפשר לנתק כל אחד מהם בלחיצה.', 'Settings → Devices lists every device that reaches WitBox, and lets you disconnect any of them with one tap.')}
    {card('lock', 'כספת מוצפנת', 'Encrypted vault', 'פרטי התחברות נשמרים מוצפנים על השרת שלכם ומוקלדים עבור הבוט.', 'Logins are stored encrypted on your server and typed for the bot.')}
    {card('hand', 'שליטה במכשיר', 'Device control', 'אפשר לתת לבוט להפעיל את הטלפון או המחשב שבידכם, באישור מהמכשיר עצמו.', 'Let a bot operate the phone or PC in your hands, approved on that device.')}
    {card('phone', 'כלי הטלפון', 'Phone tools', 'באנדרואיד הבוט קורא SMS, שיחות, אנשי קשר, יומן והודעות נכנסות מכל אפליקציה כטקסט, בלי צילומי מסך. כל כלי הוא מתג במכשיר, וקודי אימות מוסתרים.', 'On Android a bot reads SMS, calls, contacts, the calendar and incoming messages of any app as text, without screenshots. Every tool is a switch on the device, and verification codes are hidden.')}
    {card('team', 'הבוט הראשי בונה את הצוות', 'The main bot builds the team', 'כותבים לבוט הראשי "צור בוט ש…" והוא יוצר אותו מיד, עם שם, תפקיד, הוראות ומשימות. הבוט החדש מקבל מחשב משלו והרשאות ברירת מחדל.', 'Tell the main bot "create a bot that…" and it creates it at once, with a name, a role, instructions and tasks. The new bot gets its own computer and the default permissions.')}
    {card('spark', 'בוטים שנעשים יעילים עם הזמן', 'Bots that get cheaper over time', 'עבודה שחוזרת על עצמה הופכת לקוד שהבוט כותב לעצמו: מודל חזק בונה ובודק תוכנית קטנה, ומהפעם הבאה היא רצה לבד ומחזירה רק את התוצאות. שגרה מעירה מודל רק כשיש משהו חדש, והזיכרון נכתב מחדש בצורה מסודרת.', 'Repeated work turns into code the bot writes for itself: a strong model builds and tests a small program, and from then on it runs alone and returns only the results. A routine wakes a model only when something is new, and memory is rewritten in order.')}
    {card('spark', 'עברית ואנגלית', 'Hebrew and English', 'ממשק מלא בעברית ובאנגלית, מקלדת עברית במחשבים של הבוטים, וקולות מקומיים שמדברים את שתי השפות.', 'A full interface in Hebrew and English, a Hebrew keyboard on the bots\' computers, and local voices that speak both languages.')}
  </div>
</div></section>

<section id="private" class="private"><div class="wrap">
  <div class="center reveal"><div class="kicker">{t('פרטיות', 'Privacy')}</div><h2>{t('הנוחות של ענן. המידע נשאר אצלכם.', 'The comfort of a cloud app. Your data stays home.')}</h2>
  {t('בשירותי בוטים בענן, השיחות, הקבצים והחיבורים שלכם נשמרים אצל הספק. ב-WitBox מקבלים את אותו ממשק נוח, אבל הכול נשמר על המחשב שלכם. <b style="color:var(--tx)">WitBox נועד להתקנה על גבי רשת Tailscale</b>: השרת לא פותח אף פורט לאינטרנט, ורק מכשירים שמחוברים לרשת הפרטית שלכם, בזהות שלכם, יכולים להגיע אליו.',
     'With cloud bot services, your chats, files and connections live with the vendor. WitBox gives you the same easy interface while everything is stored on your own machine. <b style="color:var(--tx)">WitBox is built to be installed on a Tailscale network</b>: the server opens no port to the internet, and only devices on your private network, signed in as you, can reach it.', 'p').replace('<p ', '<p class="lead" ')}</div>
  <div class="net reveal">
    <div class="node"><div class="ic">{ic('phone')}</div><b>{t('המכשירים שלכם', 'Your devices')}</b><small>Android · Wear OS · Windows · Linux · web</small></div>
    <div class="pipe"><span>Tailscale · HTTPS</span></div>
    <div class="node" style="border-color:#e07a5255"><div class="ic" style="color:var(--acc2)">{ic('server')}</div><b>{t('השרת שלכם', 'Your server')}</b><small>{t('בוטים · מוח · קבצים · כספת', 'bots · Brain · files · vault')}</small></div>
  </div>
  <div class="blocked reveal">{t('<b>האינטרנט הציבורי</b> — אין גישה. אין פורט שפתוח לרשת, אין שרת ביניים של WitBox, אין ענן של WitBox.', '<b>The public internet</b> — no access. No port open to any network, no WitBox relay server, no WitBox cloud.')}</div>
  {t('WitBox אינו שולח למפעיל השירות נתוני אבחון באופן אוטומטי. אם בחרת לדווח על תקלה, יוצג לך הדיווח המלא לפני השליחה. רק לאחר אישורך, הדיווח כפי שהוצג יעבור דרך שרת התיווך של WitBox ויפורסם כ־Issue פומבי ב־GitHub. אין צורך בחשבון GitHub כדי לדווח. הדיווח אינו כולל היסטוריה משיחות אחרות ב־WitBox, אך הוא עשוי לכלול פרטי אבחון וקטעים מהשיחה הייעודית עם בוט דיווח הבאגים, כפי שיופיעו בתצוגה המקדימה. הדיווח יישאר פומבי גם לאחר סגירתו. <a href="terms.html" style="color:var(--acc2)">פרטים בתנאי השימוש</a>.', 'WitBox does not send diagnostic data to the operator of the service automatically. If you choose to report a problem, the whole report is shown to you before it is sent. Only after your approval does the report, as it was shown, pass through WitBox\'s relay server and get published as a public issue on GitHub. No GitHub account is needed to report. The report does not include history from other conversations in WitBox, but it may include diagnostic details and parts of the dedicated conversation with the bug-report bot, as they appear in the preview. The report stays public also after it is closed. <a href="terms.html" style="color:var(--acc2)">Details in the terms</a>.', 'p').replace('<p ', '<p class="fine reveal" style="text-align:center" ')}
</div></section>

<section id="compare"><div class="wrap">
  <div class="center reveal"><div class="kicker">{t('השוואה', 'Comparison')}</div><h2>{t('WitBox מול כלים דומים', 'How WitBox compares')}</h2>
  {t('השוואה עניינית מול כלים דומים, לפי התיעוד הציבורי של כל אחד מהם.', 'A plain comparison with similar tools, based on the public documentation of each.', 'p').replace('<p ', '<p class="lead" ')}</div>
  {table}
  {t('ההשוואה מבוססת על התיעוד הציבורי של כל מוצר בדצמבר 2026. מוצרים משתנים, ולכן כדאי לבדוק באתרים שלהם. "—" פירושו שהיכולת אינה מוצגת כיכולת מרכזית בתיעוד של המוצר. בכל המוצרים, השימוש במודלים מחויב אצל ספק המודלים. כל שמות המוצרים הם סימני מסחר של בעליהם, ו-WitBox אינו קשור לאף אחד מהם.',
     'Based on each product\'s public documentation in December 2026. Products change, so check their sites. "—" means the feature is not presented as a headline capability in that product\'s documentation. With every product, model usage is billed by the model provider. All product names are trademarks of their owners; WitBox is not affiliated with any of them.', 'p').replace('<p ', '<p class="fine" ')}
</div></section>

<section id="install"><div class="wrap">
  <div class="center reveal"><div class="kicker">{t('התקנה', 'Install')}</div><h2>{t('מתחילים בשלושה צעדים', 'Up and running in three steps')}</h2></div>
  <div class="steps">
    <div class="step reveal"><h3>{t('מריצים את המתקין', 'Run the installer')}</h3>{t('קובץ חבילה אחד וסקריפט התקנה. הוא מתקין את כל התלויות על כל הפצת לינוקס נפוצה.', 'One package file and one install script. It installs every dependency on any common Linux distribution.', 'p')}</div>
    <div class="step reveal"><h3>{t('מתחברים', 'Sign in')}</h3>{t('לרשת ה-Tailscale שלכם ולספק המודלים שלכם (מנוי, מפתח API או מודל מקומי), באשף ההגדרה.', 'To your Tailscale network and to your model provider (a subscription, an API key or a local model), in the setup wizard.', 'p')}</div>
    <div class="step reveal"><h3>{t('פותחים את האפליקציה', 'Open the app')}</h3>{t('בטלפון או במחשב, יוצרים בוט ראשון במילים שלכם, ומתחילים לעבוד.', 'On your phone or computer, create your first bot in your own words, and get going.', 'p')}</div>
  </div>
  <div class="reveal" style="max-width:820px;margin:26px auto 0">{pre('curl -fsSL ' + REL + 'install.sh -o install.sh && bash install.sh')}</div>
</div></section>

<section class="final"><div class="wrap"><div class="box reveal">
  <img src="img/mark-256.png" alt="" width="92" height="92">
  <h2>{t('צוות הבוטים שלכם, על השרת שלכם.', 'Your team of bots, on your own server.')}</h2>
  {t('חינם, קוד פתוח, ושלכם.', 'Free, open source, and yours.', 'p').replace('<p ', '<p class="lead" style="margin-inline:auto" ')}
  <div class="cta"><a class="btn primary" href="download.html">{ic('dl')}{t('להורדה', 'Download')}</a><a class="btn" href="mailto:{MAIL}">{t('יצירת קשר', 'Contact')}</a></div>
</div></div></section>
</main>'''
page('index.html', 'WitBox — הפשטות שאתם אוהבים. המוח שחיכיתם לו.', 'WitBox — Simple on the outside. Brilliant on the inside.',
     'WitBox is a free, open-source, self-hosted team of personal AI bots: a computer for every bot, continuous learning, routines, a widget dashboard and your choice of model provider. Your data stays with you. Created by Avi Twil.', home)

# ------------------------------------------------------------------ download
# Brand marks of the platforms (Simple Icons, CC0) — only to mark which download is for which system.
BRAND = {'ios': 'M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701', 'android': 'M18.4395 5.5586c-.675 1.1664-1.352 2.3318-2.0274 3.498-.0366-.0155-.0742-.0286-.1113-.043-1.8249-.6957-3.484-.8-4.42-.787-1.8551.0185-3.3544.4643-4.2597.8203-.084-.1494-1.7526-3.021-2.0215-3.4864a1.1451 1.1451 0 0 0-.1406-.1914c-.3312-.364-.9054-.4859-1.379-.203-.475.282-.7136.9361-.3886 1.5019 1.9466 3.3696-.0966-.2158 1.9473 3.3593.0172.031-.4946.2642-1.3926 1.0177C2.8987 12.176.452 14.772 0 18.9902h24c-.119-1.1108-.3686-2.099-.7461-3.0683-.7438-1.9118-1.8435-3.2928-2.7402-4.1836a12.1048 12.1048 0 0 0-2.1309-1.6875c.6594-1.122 1.312-2.2559 1.9649-3.3848.2077-.3615.1886-.7956-.0079-1.1191a1.1001 1.1001 0 0 0-.8515-.5332c-.5225-.0536-.9392.3128-1.0488.5449zm-.0391 8.461c.3944.5926.324 1.3306-.1563 1.6503-.4799.3197-1.188.0985-1.582-.4941-.3944-.5927-.324-1.3307.1563-1.6504.4727-.315 1.1812-.1086 1.582.4941zM7.207 13.5273c.4803.3197.5506 1.0577.1563 1.6504-.394.5926-1.1038.8138-1.584.4941-.48-.3197-.5503-1.0577-.1563-1.6504.4008-.6021 1.1087-.8106 1.584-.4941z', 'windows': 'M0,0H11.377V11.372H0ZM12.623,0H24V11.372H12.623ZM0,12.623H11.377V24H0Zm12.623,0H24V24H12.623', 'linux': 'M12.504 0c-.155 0-.315.008-.48.021-4.226.333-3.105 4.807-3.17 6.298-.076 1.092-.3 1.953-1.05 3.02-.885 1.051-2.127 2.75-2.716 4.521-.278.832-.41 1.684-.287 2.489a.424.424 0 00-.11.135c-.26.268-.45.6-.663.839-.199.199-.485.267-.797.4-.313.136-.658.269-.864.68-.09.189-.136.394-.132.602 0 .199.027.4.055.536.058.399.116.728.04.97-.249.68-.28 1.145-.106 1.484.174.334.535.47.94.601.81.2 1.91.135 2.774.6.926.466 1.866.67 2.616.47.526-.116.97-.464 1.208-.946.587-.003 1.23-.269 2.26-.334.699-.058 1.574.267 2.577.2.025.134.063.198.114.333l.003.003c.391.778 1.113 1.132 1.884 1.071.771-.06 1.592-.536 2.257-1.306.631-.765 1.683-1.084 2.378-1.503.348-.199.629-.469.649-.853.023-.4-.2-.811-.714-1.376v-.097l-.003-.003c-.17-.2-.25-.535-.338-.926-.085-.401-.182-.786-.492-1.046h-.003c-.059-.054-.123-.067-.188-.135a.357.357 0 00-.19-.064c.431-1.278.264-2.55-.173-3.694-.533-1.41-1.465-2.638-2.175-3.483-.796-1.005-1.576-1.957-1.56-3.368.026-2.152.236-6.133-3.544-6.139zm.529 3.405h.013c.213 0 .396.062.584.198.19.135.33.332.438.533.105.259.158.459.166.724 0-.02.006-.04.006-.06v.105a.086.086 0 01-.004-.021l-.004-.024a1.807 1.807 0 01-.15.706.953.953 0 01-.213.335.71.71 0 00-.088-.042c-.104-.045-.198-.064-.284-.133a1.312 1.312 0 00-.22-.066c.05-.06.146-.133.183-.198.053-.128.082-.264.088-.402v-.02a1.21 1.21 0 00-.061-.4c-.045-.134-.101-.2-.183-.333-.084-.066-.167-.132-.267-.132h-.016c-.093 0-.176.03-.262.132a.8.8 0 00-.205.334 1.18 1.18 0 00-.09.4v.019c.002.089.008.179.02.267-.193-.067-.438-.135-.607-.202a1.635 1.635 0 01-.018-.2v-.02a1.772 1.772 0 01.15-.768c.082-.22.232-.406.43-.533a.985.985 0 01.594-.2zm-2.962.059h.036c.142 0 .27.048.399.135.146.129.264.288.344.465.09.199.14.4.153.667v.004c.007.134.006.2-.002.266v.08c-.03.007-.056.018-.083.024-.152.055-.274.135-.393.2.012-.09.013-.18.003-.267v-.015c-.012-.133-.04-.2-.082-.333a.613.613 0 00-.166-.267.248.248 0 00-.183-.064h-.021c-.071.006-.13.04-.186.132a.552.552 0 00-.12.27.944.944 0 00-.023.33v.015c.012.135.037.2.08.334.046.134.098.2.166.268.01.009.02.018.034.024-.07.057-.117.07-.176.136a.304.304 0 01-.131.068 2.62 2.62 0 01-.275-.402 1.772 1.772 0 01-.155-.667 1.759 1.759 0 01.08-.668 1.43 1.43 0 01.283-.535c.128-.133.26-.2.418-.2zm1.37 1.706c.332 0 .733.065 1.216.399.293.2.523.269 1.052.468h.003c.255.136.405.266.478.399v-.131a.571.571 0 01.016.47c-.123.31-.516.643-1.063.842v.002c-.268.135-.501.333-.775.465-.276.135-.588.292-1.012.267a1.139 1.139 0 01-.448-.067 3.566 3.566 0 01-.322-.198c-.195-.135-.363-.332-.612-.465v-.005h-.005c-.4-.246-.616-.512-.686-.71-.07-.268-.005-.47.193-.6.224-.135.38-.271.483-.336.104-.074.143-.102.176-.131h.002v-.003c.169-.202.436-.47.839-.601.139-.036.294-.065.466-.065zm2.8 2.142c.358 1.417 1.196 3.475 1.735 4.473.286.534.855 1.659 1.102 3.024.156-.005.33.018.513.064.646-1.671-.546-3.467-1.089-3.966-.22-.2-.232-.335-.123-.335.59.534 1.365 1.572 1.646 2.757.13.535.16 1.104.021 1.67.067.028.135.06.205.067 1.032.534 1.413.938 1.23 1.537v-.043c-.06-.003-.12 0-.18 0h-.016c.151-.467-.182-.825-1.065-1.224-.915-.4-1.646-.336-1.77.465-.008.043-.013.066-.018.135-.068.023-.139.053-.209.064-.43.268-.662.669-.793 1.187-.13.533-.17 1.156-.205 1.869v.003c-.02.334-.17.838-.319 1.35-1.5 1.072-3.58 1.538-5.348.334a2.645 2.645 0 00-.402-.533 1.45 1.45 0 00-.275-.333c.182 0 .338-.03.465-.067a.615.615 0 00.314-.334c.108-.267 0-.697-.345-1.163-.345-.467-.931-.995-1.788-1.521-.63-.4-.986-.87-1.15-1.396-.165-.534-.143-1.085-.015-1.645.245-1.07.873-2.11 1.274-2.763.107-.065.037.135-.408.974-.396.751-1.14 2.497-.122 3.854a8.123 8.123 0 01.647-2.876c.564-1.278 1.743-3.504 1.836-5.268.048.036.217.135.289.202.218.133.38.333.59.465.21.201.477.335.876.335.039.003.075.006.11.006.412 0 .73-.134.997-.268.29-.134.52-.334.74-.4h.005c.467-.135.835-.402 1.044-.7zm2.185 8.958c.037.6.343 1.245.882 1.377.588.134 1.434-.333 1.791-.765l.211-.01c.315-.007.577.01.847.268l.003.003c.208.199.305.53.391.876.085.4.154.78.409 1.066.486.527.645.906.636 1.14l.003-.007v.018l-.003-.012c-.015.262-.185.396-.498.595-.63.401-1.746.712-2.457 1.57-.618.737-1.37 1.14-2.036 1.191-.664.053-1.237-.2-1.574-.898l-.005-.003c-.21-.4-.12-1.025.056-1.69.176-.668.428-1.344.463-1.897.037-.714.076-1.335.195-1.814.12-.465.308-.797.641-.984l.045-.022zm-10.814.049h.01c.053 0 .105.005.157.014.376.055.706.333 1.023.752l.91 1.664.003.003c.243.533.754 1.064 1.189 1.637.434.598.77 1.131.729 1.57v.006c-.057.744-.48 1.148-1.125 1.294-.645.135-1.52.002-2.395-.464-.968-.536-2.118-.469-2.857-.602-.369-.066-.61-.2-.723-.4-.11-.2-.113-.602.123-1.23v-.004l.002-.003c.117-.334.03-.752-.027-1.118-.055-.401-.083-.71.043-.94.16-.334.396-.4.69-.533.294-.135.64-.202.915-.47h.002v-.002c.256-.268.445-.601.668-.838.19-.201.38-.336.663-.336zm7.159-9.074c-.435.201-.945.535-1.488.535-.542 0-.97-.267-1.28-.466-.154-.134-.28-.268-.373-.335-.164-.134-.144-.333-.074-.333.109.016.129.134.199.2.096.066.215.2.36.333.292.2.68.467 1.167.467.485 0 1.053-.267 1.398-.466.195-.135.445-.334.648-.467.156-.136.149-.267.279-.267.128.016.034.134-.147.332a8.097 8.097 0 01-.69.468zm-1.082-1.583V5.64c-.006-.02.013-.042.029-.05.074-.043.18-.027.26.004.063 0 .16.067.15.135-.006.049-.085.066-.135.066-.055 0-.092-.043-.141-.068-.052-.018-.146-.008-.163-.065zm-.551 0c-.02.058-.113.049-.166.066-.047.025-.086.068-.14.068-.05 0-.13-.02-.136-.068-.01-.066.088-.133.15-.133.08-.031.184-.047.259-.005.019.009.036.03.03.05v.02h.003z'}
BRAND['docker'] = 'M13.983 11.078h2.119a.186.186 0 00.186-.185V9.006a.186.186 0 00-.186-.186h-2.119a.185.185 0 00-.185.185v1.888c0 .102.083.185.185.185m-2.954-5.43h2.118a.186.186 0 00.186-.186V3.574a.186.186 0 00-.186-.185h-2.118a.185.185 0 00-.185.185v1.888c0 .102.082.185.185.186m0 2.716h2.118a.187.187 0 00.186-.186V6.29a.186.186 0 00-.186-.185h-2.118a.185.185 0 00-.185.185v1.887c0 .102.082.185.185.186m-2.93 0h2.12a.186.186 0 00.184-.186V6.29a.185.185 0 00-.185-.185H8.1a.185.185 0 00-.185.185v1.887c0 .102.083.185.185.186m-2.964 0h2.119a.186.186 0 00.185-.186V6.29a.185.185 0 00-.185-.185H5.136a.186.186 0 00-.186.185v1.887c0 .102.084.185.186.186m5.893 2.715h2.118a.186.186 0 00.186-.185V9.006a.186.186 0 00-.186-.186h-2.118a.185.185 0 00-.185.185v1.888c0 .102.082.185.185.185m-2.93 0h2.12a.185.185 0 00.184-.185V9.006a.185.185 0 00-.184-.186h-2.12a.185.185 0 00-.184.185v1.888c0 .102.083.185.185.185m-2.964 0h2.119a.185.185 0 00.185-.185V9.006a.185.185 0 00-.184-.186h-2.12a.186.186 0 00-.186.186v1.887c0 .102.084.185.186.185m-2.92 0h2.12a.185.185 0 00.184-.185V9.006a.185.185 0 00-.184-.186h-2.12a.185.185 0 00-.184.185v1.888c0 .102.082.185.185.185M23.763 9.89c-.065-.051-.672-.51-1.954-.51-.338.001-.676.03-1.01.087-.248-1.7-1.653-2.53-1.716-2.566l-.344-.199-.226.327c-.284.438-.49.922-.612 1.43-.23.97-.09 1.882.403 2.661-.595.332-1.55.413-1.744.42H.751a.751.751 0 00-.75.748 11.376 11.376 0 00.692 4.062c.545 1.428 1.355 2.48 2.41 3.124 1.18.723 3.1 1.137 5.275 1.137.983.003 1.963-.086 2.93-.266a12.248 12.248 0 003.823-1.389c.98-.567 1.86-1.288 2.61-2.136 1.252-1.418 1.998-2.997 2.553-4.4h.221c1.372 0 2.215-.549 2.68-1.009.309-.293.55-.65.707-1.046l.098-.288Z'
def brand(n): return '<img class="brand-ic tux" src="/img/tux.png" alt="" title="Tux: Larry Ewing, made with The GIMP">' if n == 'linux' else f'<svg class="brand-ic" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="{BRAND[n]}"/></svg>'
import sys
sys.path.insert(0, HERE)
from versions import VERSIONS
V = VERSIONS[0]['v']
DEB = f'witbox-app_{V}_amd64.deb'
TS = '<a href="#tailscale">Tailscale</a>'
def btn(lab, u, primary=False): return f'<a class="btn sm{" primary" if primary else ""}" href="{u}">{ic("dl")}{lab}</a>'
def steps(*items): return '<ol class="howto">' + ''.join(f'<li>{t(he, en, "div")}{extra}</li>' for he, en, extra in items) + '</ol>'
def more(he, en, body): return f'<details class="more"><summary>{t(he, en)}</summary><div class="morebody">{body}</div></details>'
def part(he, en, body, tag=None):
    tg = f' <span class="tag">{t(*tag)}</span>' if tag else ''
    return f'<div class="part"><h3>{t(he, en)}{tg}</h3>{body}</div>'
def panel(os_, name, he_sub, en_sub, body):
    return f'''<div class="ospanel" data-os="{os_}" id="os-{os_}" role="tabpanel">
  <div class="oshead"><div><h2>{brand(os_)}{name} <span class="tag det">{t('זוהה במכשיר שלך', 'Detected on your device')}</span></h2>{t(he_sub, en_sub, 'p')}</div></div>
  {body}
</div>'''
NEED_SERVER_FAR = t('האפליקציה מתחברת לשרת WitBox שלכם. אם עוד אין שרת, מתקינים אותו קודם: <a href="download.html?os=linux#os-linux">שרת לינוקס</a>.', 'The app connects to your own WitBox server. If you have none yet, install it first: <a href="download.html?os=linux#os-linux">Linux server</a>.', 'p').replace('<p ', '<p class="hint" ')
TS_FAR = '<a href="download.html#tailscale">Tailscale</a>'
NEED_SERVER = t('האפליקציה מתחברת לשרת WitBox שלכם. אם עוד אין שרת, מתקינים אותו קודם: <a href="?os=linux#os-linux" data-pick="linux">שרת לינוקס</a>.', 'The app connects to your own WitBox server. If you have none yet, install it first: <a href="?os=linux#os-linux" data-pick="linux">Linux server</a>.', 'p').replace('<p ', '<p class="hint" ')
ADDR = '<code>https://my-server.tailnet-name.ts.net</code>'

p_android = panel('android', 'Android', 'אפליקציה לטלפון ולטאבלט: התראות, שיחת קול, דשבורד ווידג׳טים למסך הבית.', 'The app for phone and tablet: notifications, voice chat, the dashboard and home-screen widgets.',
  NEED_SERVER_FAR + part('התקנת האפליקציה', 'Install the app', steps(
    (f'מתקינים את {TS_FAR} מ-Google Play ומתחברים לאותו חשבון שהשרת מחובר אליו. אפשר לדלג: לאפליקציה יש חיבור מובנה (ניסיוני), שמבקש בפעם הראשונה אישור בקישור.', f'Install {TS_FAR} from Google Play and sign in to the account your server is on. You may skip this: the app has a built-in connection (experimental) that asks you to approve a link the first time.', ''),
    ('מורידים את קובץ האפליקציה לטלפון:', 'Download the app file to the phone:', f'<div class="row">{btn("WitBox.apk", REL + "WitBox.apk", True)}</div>'),
    ('פותחים את הקובץ שירד. אם Android שואל, מתירים לדפדפן "התקנת אפליקציות לא מוכרות" ולוחצים "התקנה".', 'Open the downloaded file. If Android asks, allow your browser to "install unknown apps" and tap "Install".', ''),
    (f'פותחים את WitBox ומזינים את כתובת השרת, למשל {ADDR}. כתובת http רגילה מחוץ לרשת ה-Tailscale מקבלת אזהרה חד-פעמית לפני השמירה.', f'Open WitBox and enter the server address, for example {ADDR}. A plain http address outside your Tailscale network gets a one-time warning before it is saved.', ''),
    ('מאשרים התראות ומיקרופון כשהאפליקציה מבקשת.', 'Allow notifications and the microphone when the app asks.', ''),
    ('מכאן האפליקציה מתעדכנת לבד מהשרת שלכם: הגדרות › עדכונים.', 'From here on the app updates itself from your server: Settings → Updates.', '<div style="max-width:560px;margin-top:12px">' + pic('update', 'The Updates screen with the blue Update button', 1280, 800) + '</div>')))
  + more('שעון Wear OS', 'A Wear OS watch', t('את אפליקציית השעון מתקינים מהטלפון: בהגדרות › שעון לוחצים "התקנה בשעון" ומקלידים את הקוד שהשעון מציג. ההוראות המלאות ב-<a href="watch.html">WitBox Watch</a>.', 'The watch app is installed from the phone: under Settings → Watch tap "Install on the watch" and type the code the watch shows. Full instructions on <a href="watch.html">WitBox Watch</a>.', 'p') + '<div class="duo" style="margin-top:14px">' + phone('m-watch-install', 'Installing WitBox on the watch from the phone') + phone('m-watch', 'The Watch screen in Settings') + '</div>')
  + more('מהדורה מלאה: שליטה בטלפון', 'Full edition: phone control', t('מוסיפה שליטה במכשיר וכלים ישירים: SMS, שיחות, אנשי קשר, יומן, מיקום והתראות של אפליקציות אחרות. כל כלי הוא מתג בטלפון, כבוי כברירת מחדל. Android חוסם התקנה של אפליקציה כזו מהדפדפן, ולכן מתקינים אותה מהמחשב:', 'Adds device control and direct tools: SMS, calls, contacts, calendar, location and other apps\' notifications. Each tool is a switch on the phone, off by default. Android blocks installing such an app from the browser, so install it from a computer:', 'p')
      + pre('adb install -r WitBox-full.apk') + f'<div class="row">{btn("WitBox-full.apk", REL + "WitBox-full.apk")}</div>'))

p_windows = panel('windows', 'Windows', 'אפליקציה למחשב שיושבת במגש המערכת. אפשר גם להקים את השרת עצמו על Windows (ניסיוני).', 'A desktop app that lives in the system tray. The server itself can also run on Windows (experimental).',
  NEED_SERVER + part('התקנת האפליקציה', 'Install the app', steps(
    (f'מתקינים את {TS} ל-Windows ומתחברים לאותו חשבון שהשרת מחובר אליו. אפשר לדלג: אם אין Tailscale במחשב, האפליקציה מרימה חיבור מובנה (ניסיוני).', f'Install {TS} for Windows and sign in to the account your server is on. You may skip this: with no Tailscale on the computer the app brings up its own built-in connection (experimental).', ''),
    ('מורידים את המתקין:', 'Download the installer:', f'<div class="row">{btn("WitBox-Setup.exe", REL + "WitBox-Setup.exe", True)}{btn(t("קובץ נייד, בלי התקנה", "Portable, no install"), REL + "WitBox-windows-x64.exe")}</div>'),
    ('מריצים אותו. המתקין עדיין לא חתום, ולכן Windows עשוי להציג "Windows protected your PC": לוחצים More info ואז Run anyway. לא נדרשות הרשאות מנהל.', 'Run it. The installer is not code-signed yet, so Windows may show "Windows protected your PC": click More info, then Run anyway. No administrator rights are needed.', ''),
    ('בחלון "התקנת WitBox" בוחרים "האפליקציה בלבד" ואת תיקיית ההתקנה.', 'In the "WitBox Setup" window choose "the app only" and the install folder.', '<div style="max-width:560px;margin-top:12px">' + pic('installer', 'The WitBox Setup window', 980, 720) + '</div>'),
    (f'מזינים את כתובת השרת, למשל {ADDR}.', f'Enter the server address, for example {ADDR}.', '')))
  + more('התקנה בשורת פקודה (PowerShell)', 'Install from the command line (PowerShell)', pre('irm https://witbox.avitwil.io/install.ps1 | iex') + t('הסקריפט שואל מה להתקין ואיפה. אפשר גם לשמור אותו ולהריץ עם פרמטרים: <code>-Mode -Dir -Net -Pc -Lang</code>.', 'The script asks what to install and where. You can also save it and run it with parameters: <code>-Mode -Dir -Net -Pc -Lang</code>.', 'p'))
  + more('שרת על Windows (ניסיוני)', 'A server on Windows (experimental)', t('השרת הוא תוכנת לינוקס, ועל Windows הוא רץ בתוך WSL2 (Ubuntu). באותו מתקין בוחרים "שרת על המחשב הזה" או "שניהם", והחלון מקים את WSL2 ומריץ בו את התקנת השרת. דורש Windows 11 (או Windows 10 22H2) עם וירטואליזציה מופעלת. המסלול הזה נבדק פחות משרת לינוקס רגיל.', 'The server is a Linux program; on Windows it runs inside WSL2 (Ubuntu). In the same installer choose "a server on this PC" or "both", and the window sets WSL2 up and runs the server install in it. Needs Windows 11 (or Windows 10 22H2) with virtualization enabled. This path has had less testing than a native Linux server.', 'p')))

p_linux = panel('linux', 'Linux', 'השרת של WitBox רץ על לינוקס. יש גם אפליקציה למחשב שולחני.', 'The WitBox server runs on Linux. There is a desktop app too.',
  part('התקנת השרת', 'Install the server', steps(
    (f'מכינים חשבון {TS} ומפעילים בו MagicDNS ו-HTTPS (הסבר למטה).', f'Prepare a {TS} account and enable MagicDNS and HTTPS in it (explained below).', ''),
    ('מריצים בטרמינל, כמשתמש רגיל (לא root). הסיסמה מתבקשת פעם אחת, בתחילת ההתקנה:', 'Run in a terminal as your normal user (not root). The password is asked for once, at the start:', pre('curl -fsSL https://witbox.avitwil.io/install.sh -o install.sh && bash install.sh') + t(f'הסקריפט פתוח לקריאה לפני ההרצה: <a href="install.sh">install.sh</a>. טביעת SHA-256 שלו: <code dir="ltr">{INSTALL_SHA}</code> (בודקים עם <code dir="ltr">sha256sum install.sh</code>). לכל הקבצים שבגרסה יש קובץ <a href="{REL}SHA256SUMS">SHA256SUMS</a>, החתום במפתח השחרור של WitBox ‏(<a href="{REL}SHA256SUMS.sig">SHA256SUMS.sig</a>); המתקין בודק את שניהם.', f'The script is open to read before you run it: <a href="install.sh">install.sh</a>. Its SHA-256: <code>{INSTALL_SHA}</code> (check with <code>sha256sum install.sh</code>). Every file of a release is listed in <a href="{REL}SHA256SUMS">SHA256SUMS</a>, which is signed with the WitBox release key (<a href="{REL}SHA256SUMS.sig">SHA256SUMS.sig</a>); the installer checks both.', 'p').replace('<p ', '<p class="fine" ')),
    ('עונים על שאלות המתקין: מה להתקין ואיפה, איך להתחבר לרשת (Tailscale של המחשב, או חיבור מובנה ניסיוני), ומה יהיה המחשב של הבוטים (מכונה וירטואלית, קונטיינרים או בלי). לכל שאלה יש המלצה לפי המחשב שלכם. בסוף נשאלת שאלה אחת על דיווח באגים: ברירת המחדל היא לא, ואפשר לשנות אחר כך בהגדרות.', 'Answer the installer\'s questions: what to install and where, how to join the network (the machine\'s Tailscale, or the experimental built-in connection), and what the bots\' computer will be (a virtual machine, containers or none). Each question comes with a recommendation for your machine. One last question is about bug reports: the default is no, and it can be changed later in Settings.', ''),
    ('בסוף ההתקנה מודפס קישור לאשף ההגדרה. פותחים אותו בדפדפן במחשב השרת: שפה ושם, אישור החיבור לרשת, ספק המודלים (מנוי, מפתח API או מודל מקומי) והמחשב של הבוטים. אותו אשף בטרמינל: <code>witbox setup</code>.', 'The install ends by printing a link to the setup wizard. Open it in a browser on the server machine: language and name, approving the network connection, your model provider (subscription, API key or local model) and the bots\' computer. The same wizard in a terminal: <code>witbox setup</code>.', '<div style="max-width:640px;margin-top:12px">' + pic('providers', 'The Providers settings screen', 1280, 860) + '</div>'),
    ('הכתובת של השרת, שאותה מזינים באפליקציות:', 'The server address, which you enter in the apps:', pre('witbox url'))))
  + more('התקנה ידנית ואפשרויות נוספות', 'Manual install and more options', t('מורידים את שני הקבצים לאותה תיקייה ומריצים <code>./install.sh</code>. ההתקנה עדיין צריכה אינטרנט בשביל התלויות.', 'Download both files into one folder and run <code>./install.sh</code>. The install still needs the internet for its dependencies.', 'p')
      + f'<div class="row">{btn("witbox-linux-x86_64.tar.gz", REL + "witbox-linux-x86_64.tar.gz")}{btn("install.sh", REL + "install.sh")}</div>'
      + pre('./install.sh --server-only --net builtin --pc containers --yes   # a server, no questions\n./install.sh --help                                               # every option')
      + t('ניהול השרת: <code>witbox status | setup | start | stop | restart | logs | url | net | login | build-vm | update | uninstall</code>. מתאים ל-Debian, Ubuntu, Kali, Mint, Fedora, Arch, Manjaro ו-openSUSE.', 'Managing the server: <code>witbox status | setup | start | stop | restart | logs | url | net | login | build-vm | update | uninstall</code>. Works on Debian, Ubuntu, Kali, Mint, Fedora, Arch, Manjaro and openSUSE.', 'p'))
  + part('אפליקציית המחשב', 'The desktop app', steps(
    ('Debian, Ubuntu, Mint ו-Kali: מורידים את החבילה ומתקינים.', 'Debian, Ubuntu, Mint and Kali: download the package and install it.', f'<div class="row">{btn(DEB, REL + DEB, True)}</div>' + pre(f'sudo apt install ./{DEB}')),
    ('הפצות אחרות: קובץ הרצה יחיד (דורש WebKitGTK 4.1).', 'Other distributions: a single executable (needs WebKitGTK 4.1).', f'<div class="row">{btn("witbox-linux-x86_64", REL + "witbox-linux-x86_64")}</div>' + pre('chmod +x witbox-linux-x86_64 && ./witbox-linux-x86_64')),
    (f'פותחים את WitBox ומזינים את כתובת השרת, למשל {ADDR}. אם במחשב אין Tailscale, האפליקציה מרימה חיבור מובנה (ניסיוני).', f'Open WitBox and enter the server address, for example {ADDR}. With no Tailscale on the computer the app brings up its own built-in connection (experimental).', ''))))


p_docker = panel('docker', 'Docker', 'קונטיינר אחד על כל שרת עם Docker, למשל VPS. בלי פורט פתוח לאינטרנט: החיבור הוא רק דרך הרשת הפרטית שלכם ב-Tailscale.', 'One container on any server with Docker, for example a VPS. No port open to the internet: you reach it only over your private Tailscale network.',
  part('שרת ב-Docker (למשל על VPS)', 'A server with Docker (for example on a VPS)', steps(
    ('צריך שרת עם Docker, למשל VPS. חשבון Tailscale לא חייב להיות מוכן מראש: דף החיבור מאפשר גם לפתוח חשבון חדש, בחינם.', 'You need a server with Docker, for example a VPS. A Tailscale account does not have to be ready in advance: the connect page can also open a new one, free.', ''),
    ('בוחרים קוד הגדרה חד־פעמי (לפחות 10 תווים) ומפעילים. בלוח בקרה של Docker מדביקים את הקובץ ומגדירים בו את SETUP_CODE.', 'Choose a one-time setup code (at least 10 characters) and start it. In a Docker control panel, paste the file and set SETUP_CODE there.', f'<div class="row">{btn("docker-compose.yml", "/docker-compose.yml", True)}</div>' + pre("SETUP_CODE='choose-a-long-code' docker compose up -d")),
    ('פותחים בדפדפן את <code dir="ltr">http://&lt;כתובת השרת&gt;:8080</code> ומזינים את הקוד. בלעדיו הדף לא מציג כלום, ואחרי 5 קודים שגויים הוא ננעל.', 'Open <code>http://&lt;server address&gt;:8080</code> in a browser and enter the code. Without it the page shows nothing, and after 5 wrong codes it locks.', ''),
    ('הדף מסביר איפה קוראים את קישור ההתחברות החד־פעמי ל-Tailscale: בשרת עצמו, בטרמינל או ביומן של הקונטיינר. פותחים אותו, מתחברים לחשבון קיים או יוצרים חשבון חדש, והשרת מצטרף לרשת הפרטית שלכם. WitBox לא רואה את הסיסמה: ההתחברות כולה באתר של Tailscale.', 'The page tells you where to read the one-time Tailscale sign-in link: on the server itself, in its terminal or the container\'s log. Open it, sign in to an existing account or create a new one, and the server joins your private network. WitBox never sees the password: the whole sign-in happens on Tailscale\'s site.', pre('docker exec witbox witbox net')),
    ('הדף מדריך להפעיל MagicDNS ו-HTTPS ובודק בעצמו שזה עובד, מזכיר להתקין Tailscale בטלפון ובמחשב עם אותו חשבון, ונותן את הכתובת של WitBox. בסוף הוא נסגר לתמיד: מאותו רגע אין לשרת שום פורט פתוח לאינטרנט.', 'The page guides you through turning on MagicDNS and HTTPS and checks by itself that it works, reminds you to install Tailscale on your phone and computer with the same account, and gives you WitBox\'s address. Then it closes for good: from that moment the server has no port open to the internet.', ''))
    + more('פרטים: הרשאות, עדכון והסרה', 'Details: privileges, updating and removing', t('הקונטיינר מריץ בתוכו את המחשבים של הבוטים, כל אחד במרחב משתמשים משלו, עם מגבלות משלו ועם ה-sandbox של Chrome. לכן הוא צריך יותר מההרשאות הרגילות (SYS_ADMIN, ‏/dev/net/tun, ומסנן קריאות המערכת של Docker כבוי), אבל לא מקבל את ה-socket של Docker של המארח ואינו privileged. בהפעלה הראשונה נבנית ברקע תמונת המחשב של הבוטים (כ-10 דקות). אם לספק יש חומת אש, פותחים בה את פורט 8080 לשלב החיבור בלבד, וסוגרים אחריו. עדכון: קובץ docker-compose.yml של הגרסה החדשה ואז <code dir="ltr">docker compose up -d --build</code>. הסרה של הכול, כולל הנתונים: <code dir="ltr">docker compose down -v</code>. אפשר גם מפתח הרשאה של Tailscale ב-TS_AUTHKEY, ואז השרת מצטרף לרשת לבד.', 'The container runs the bots\' computers inside it, each in its own user namespace, with its own limits and Chrome\'s sandbox. So it needs more than the default privileges (SYS_ADMIN, /dev/net/tun, and Docker\'s syscall filter off), but it does not get the host\'s Docker socket and is not privileged. On the first start the bots\' computer image is built in the background (about 10 minutes). If your provider has a firewall, open port 8080 in it for the connect step only, and close it afterwards. Updating: the new version\'s docker-compose.yml, then <code>docker compose up -d --build</code>. Removing everything, data included: <code>docker compose down -v</code>. A Tailscale auth key in TS_AUTHKEY also works: the server then joins the network by itself.', 'p'))))

def ostabs(*items): return ''.join(f'<button type="button" class="ostab" role="tab" data-os="{o}">{brand(o)}<span>{n}</span></button>' for o, n in items)
OSTABS = ostabs(('windows', 'Windows'), ('linux', 'Linux'), ('docker', 'Docker'))
download = f'''
<main>
<section class="page-head"><div class="wrap">
  <div class="kicker">{t('הורדה', 'Download')}</div><h1 style="font-size:clamp(34px,5.4vw,58px);font-weight:900">{t('להתקין את WitBox', 'Install WitBox')}</h1>
  {t('WitBox בנוי משני חלקים: <b style="color:var(--tx)">שרת</b> שמותקן פעם אחת על מחשב לינוקס שנשאר דלוק, ו<b style="color:var(--tx)">אפליקציות</b> שמתחברות אליו. כאן מתקינים את השרת ואת האפליקציות למחשב. לטלפון ולטאבלט: <a href="mobile.html" style="color:var(--acc2)">WitBox Mobile</a>. לשעון: <a href="watch.html" style="color:var(--acc2)">WitBox Watch</a>.', 'WitBox has two parts: a <b style="color:var(--tx)">server</b> installed once on a Linux machine that stays on, and <b style="color:var(--tx)">apps</b> that connect to it. This page installs the server and the computer apps. For a phone or tablet: <a href="mobile.html" style="color:var(--acc2)">WitBox Mobile</a>. For a watch: <a href="watch.html" style="color:var(--acc2)">WitBox Watch</a>.', 'p').replace('<p ', '<p class="lead" ')}
</div></section>

<section style="padding-top:30px"><div class="wrap">
  <div class="note osnote" data-for="mac" hidden>{t('<b>ל-macOS אין אפליקציה.</b> אפשר להשתמש ב-WitBox מהדפדפן: מתקינים Tailscale ב-Mac, מתחברים לחשבון של השרת ופותחים את כתובת השרת. את השרת עצמו מתקינים על לינוקס.', '<b>There is no macOS app.</b> You can use WitBox from the browser: install Tailscale on the Mac, sign in to the server\'s account and open the server address. The server itself is installed on Linux.')}</div>
  <div class="note osnote" data-for="ios" hidden>{t('<b>גולשים מ-iPhone או מ-iPad?</b> האפליקציה לנייד נמצאת ב-<a href="mobile.html" style="color:var(--acc2)">WitBox Mobile</a>. גרסת iOS תגיע בקרוב.', '<b>On an iPhone or iPad?</b> The mobile app is on <a href="mobile.html" style="color:var(--acc2)">WitBox Mobile</a>. The iOS version is coming soon.')}</div>
  <div class="note osnote" data-for="android" hidden>{t('<b>גולשים מ-Android?</b> האפליקציה לטלפון ולטאבלט נמצאת ב-<a href="mobile.html" style="color:var(--acc2)">WitBox Mobile</a>.', '<b>On Android?</b> The app for phone and tablet is on <a href="mobile.html" style="color:var(--acc2)">WitBox Mobile</a>.')}</div>
  <div class="oschoose">{t('בחרו מערכת הפעלה:', 'Choose your system:')}</div>
  <div class="ostabs" role="tablist">{OSTABS}</div>
  {p_windows}
  {p_linux}
  {p_docker}

  <div class="tsbox reveal" id="tailscale">
    <h2>{t('הגדרת Tailscale', 'Setting up Tailscale')}</h2>
    {t('Tailscale היא רשת פרטית בין המכשירים שלכם. WitBox לא פותח שום פורט לאינטרנט: רק מכשירים שמחוברים לחשבון ה-Tailscale שלכם מגיעים לשרת, והשרת עונה רק לבעל החשבון.', 'Tailscale is a private network between your own devices. WitBox opens no port to the internet: only devices signed in to your Tailscale account can reach the server, and the server answers only the account owner.', 'p')}
    {steps(
      ('פותחים חשבון ב-<a href="https://tailscale.com" rel="noopener">tailscale.com</a>. חשבון חינמי מספיק.', 'Create an account at <a href="https://tailscale.com" rel="noopener">tailscale.com</a>. A free one is enough.', ''),
      ('במסוף הניהול, ב<a href="https://login.tailscale.com/admin/dns" rel="noopener">עמוד DNS</a>, מפעילים את <b>MagicDNS</b> ואת <b>HTTPS Certificates</b>. עושים זאת פעם אחת לכל הרשת.', 'In the admin console, on the <a href="https://login.tailscale.com/admin/dns" rel="noopener">DNS page</a>, enable <b>MagicDNS</b> and <b>HTTPS Certificates</b>. This is done once for the whole network.', ''),
      ('מחברים את השרת: מתקין השרת מתקין את Tailscale אם צריך ומציג קישור התחברות. פותחים את הקישור בכל מכשיר ומאשרים בחשבון שלכם.', 'Connect the server: the server installer installs Tailscale if needed and shows a sign-in link. Open the link on any device and approve it in your account.', ''),
      ('מחברים כל מכשיר שממנו תשתמשו ב-WitBox: מתקינים <a href="https://tailscale.com/download" rel="noopener">Tailscale</a> (Android,‏ Windows, לינוקס) ומתחברים לאותו חשבון.', 'Connect every device you will use WitBox from: install <a href="https://tailscale.com/download" rel="noopener">Tailscale</a> (Google Play, Windows, Linux) and sign in to the same account.', ''),
      (f'כתובת השרת נראית כך: {ADDR}. המתקין מדפיס אותה בסוף, והפקודה <code>witbox url</code> מציגה אותה שוב.', f'The server address looks like this: {ADDR}. The installer prints it at the end, and <code>witbox url</code> shows it again.', ''))}
    <div class="tsnotes">
      {t('<b>מומלץ:</b> במסוף הניהול, בעמוד Machines, לבחור במחשב השרת "Disable key expiry", אחרת החיבור שלו פג אחרי כמה חודשים וצריך לאשר אותו מחדש.', '<b>Recommended:</b> in the admin console, on the Machines page, choose "Disable key expiry" for the server machine; otherwise its connection expires after a few months and has to be approved again.', 'p')}
      {t('<b>חיבור מובנה (ניסיוני):</b> בלי להתקין את Tailscale. השרת, אפליקציית המחשב, אפליקציית Android והשעון יכולים להצטרף לרשת שלכם בעצמם, כמכשיר נפרד, ורק WitBox עובר בחיבור הזה. מאשרים קישור אחד בחשבון ה-Tailscale; שלבים 1 ו-2 עדיין נדרשים.', '<b>Built-in connection (experimental):</b> without installing Tailscale. The server, the desktop app, the Android app and the watch can join your network by themselves, as a separate device, and only WitBox travels over that connection. You approve one link in your Tailscale account; steps 1 and 2 are still needed.', 'p')}
      {t('WitBox לא מפעיל Funnel ולא חושף את השרת מחוץ לרשת שלכם.', 'WitBox never enables Funnel and never exposes the server outside your network.', 'p')}
    </div>
  </div>

  <h2 class="reveal" style="font-size:26px;margin-top:60px">{t('דרישות לשרת', 'Server requirements')}</h2>
  <div class="req reveal">
    <div><b>{t('מחשב', 'Machine')}</b><span>{t('לינוקס x86_64 (מומלץ עם systemd), 8GB זיכרון לפחות (16GB עם המכונה הווירטואלית של הבוטים), כ-15GB דיסק', 'x86_64 Linux (systemd recommended), 8 GB RAM minimum (16 GB with the bots\' virtual machine), ~15 GB disk')}</span></div>
    <div><b>{t('ספק מודלים', 'Model provider')}</b><span>{t('לפחות אחד: מנוי Claude,‏ ChatGPT או Grok, מפתח API של כל ספק (בחיוב לפי שימוש), או מודל מקומי. מחברים באשף ההגדרה', 'At least one: a Claude, ChatGPT or Grok subscription, an API key of any provider (billed per use), or a local model. Connected in the setup wizard')}</span></div>
    <div><b>Tailscale</b><span>{t('חשבון חינמי, עם MagicDNS ו-HTTPS מופעלים', 'A free account, with MagicDNS and HTTPS enabled')}</span></div>
    <div><b>{t('המחשב של הבוטים', "The bots' computer")}</b><span>{t('מכונה וירטואלית דורשת וירטואליזציה (KVM) ו-7GB זיכרון. בלעדיה: קונטיינר לכל בוט (ניסיוני), או בלי מחשב', 'A virtual machine needs virtualization (KVM) and 7 GB of RAM. Without it: a container per bot (experimental), or no computer')}</span></div>
  </div>
  {t(f'אחרי ההתקנה השרת מגיש את האפליקציות ואת העדכונים בעצמו: הגדרות › עדכונים. כל הגרסאות, קוד המקור וסכומי הביקורת (SHA256SUMS) עם החתימה שלהם (SHA256SUMS.sig): <a href="{REPO}/releases" style="color:var(--acc2)">GitHub Releases</a>. שאלות: <a href="mailto:{MAIL}" style="color:var(--acc2)">{MAIL}</a>. השימוש כפוף ל<a href="terms.html" style="color:var(--acc2)">תנאי השימוש</a>.',
     f'Once installed, the server serves the apps and their updates itself: Settings → Updates. All versions, the source code and checksums (SHA256SUMS) with their signature (SHA256SUMS.sig): <a href="{REPO}/releases" style="color:var(--acc2)">GitHub Releases</a>. Questions: <a href="mailto:{MAIL}" style="color:var(--acc2)">{MAIL}</a>. Use is subject to the <a href="terms.html" style="color:var(--acc2)">terms of use</a>.', 'p').replace('<p ', '<p class="fine reveal" style="margin-top:34px;font-size:15px" ')}
</div></section>
</main>'''
page('download.html', 'הורדה — WitBox', 'Download — WitBox', 'Download WitBox for computers: the Linux server with its install script, and the Windows and Linux apps.', download)

# ------------------------------------------------------------------ terms
def sec(he_h, en_h, he, en): return f'<h2>{t(he_h, en_h)}</h2>{tb(he, en)}'
terms = f'''
<main><section class="page-head"><div class="wrap legal">
<div class="kicker">{t('משפטי', 'Legal')}</div>
<h1>{t('תנאי שימוש והסרת אחריות', 'Terms of use and disclaimer')}</h1>
<p class="upd">{t('עודכן לאחרונה: 8 בדצמבר 2026', 'Last updated: 8 December 2026')}</p>
{tb('<p>WitBox ("התוכנה") הוא תוכנה חופשית בקוד פתוח שנוצרה ע"י Avi Twil ("היוצר"). בהורדה, בהתקנה או בשימוש בתוכנה אתם מסכימים לתנאים האלה. אם אינכם מסכימים, אל תשתמשו בתוכנה.</p>',
    '<p>WitBox (the "Software") is free, open-source software created by Avi Twil (the "Author"). By downloading, installing or using the Software you agree to these terms. If you do not agree, do not use it.</p>')}
{sec('1. הרישיון', '1. Licence', f'<p>התוכנה מופצת תחת <a href="{REPO}/blob/main/LICENSE" style="color:var(--acc2)">רישיון MIT</a>. במקרה של סתירה בין העמוד הזה לבין הרישיון, הרישיון גובר לגבי זכויות השימוש בקוד.</p>', f'<p>The Software is distributed under the <a href="{REPO}/blob/main/LICENSE" style="color:var(--acc2)">MIT licence</a>. Where this page and the licence conflict about rights to the code, the licence prevails.</p>')}
{sec('2. התוכנה ניתנת "כמות שהיא"', '2. The Software is provided "as is"', '<p>התוכנה ניתנת כמות שהיא (AS IS) וכפי שהיא זמינה, ללא אחריות מכל סוג, מפורשת או משתמעת, לרבות אחריות לסחירות, להתאמה למטרה מסוימת, לאי-הפרה, לזמינות, לדיוק או לאבטחה. היוצר אינו מתחייב שהתוכנה תפעל ללא תקלות, ללא הפרעות או ללא שגיאות.</p>', '<p>The Software is provided "AS IS" and "AS AVAILABLE", without warranty of any kind, express or implied, including warranties of merchantability, fitness for a particular purpose, non-infringement, availability, accuracy or security. The Author does not promise that the Software will run without faults, interruptions or errors.</p>')}
{sec('3. האחריות לשימוש היא שלכם בלבד', '3. You alone are responsible for your use', '''<p>WitBox מפעיל סוכני בינה מלאכותית אוטונומיים. לפי ההרשאות שתיתנו להם, הם יכולים לגלוש באינטרנט, להפעיל מחשב, להריץ קוד, לקרוא ולשלוח מיילים והודעות, לשנות ולמחוק קבצים, ולפעול בחשבונות ובשירותים שחיברתם. סוכני AI טועים, מפרשים הוראות באופן שגוי, ועלולים לפעול בצורה לא צפויה.</p>
<ul><li>האחריות המלאה והבלעדית לשימוש בתוכנה, לכל פעולה שהבוטים מבצעים ולכל תוצאה שלה, היא על המשתמש בלבד.</li><li>באחריותכם להגדיר הרשאות ואישורים, לפקח על פעולות הבוטים, ולבדוק כל תוצר לפני שמסתמכים עליו.</li><li>באחריותכם לגבות את המידע שלכם ולאבטח את השרת, את רשת ה-Tailscale ואת החשבונות שלכם.</li><li>אל תסתמכו על התוכנה בהחלטות רפואיות, משפטיות, פיננסיות או בטיחותיות, ואל תשתמשו בה במקום שבו תקלה עלולה לגרום לנזק לגוף או לרכוש.</li><li>תוספות וקונקטורים רצים בתוך השרת, בכל ההרשאות של השרת. התקינו רק חבילות שאתם סומכים עליהן; האחריות לחבילה של צד שלישי היא של מי שכתב אותה ושלכם, ולא של היוצר.</li></ul>''',
 '''<p>WitBox runs autonomous AI agents. Depending on the permissions you give them, they can browse the web, operate a computer, run code, read and send email and messages, change and delete files, and act in accounts and services you connect. AI agents make mistakes, misread instructions and may behave unexpectedly.</p>
<ul><li>Full and sole responsibility for the use of the Software, for every action the bots take and for every outcome, lies with the user.</li><li>You are responsible for configuring permissions and approvals, supervising what the bots do, and checking every output before relying on it.</li><li>You are responsible for backing up your data and for securing your server, your Tailscale network and your accounts.</li><li>Do not rely on the Software for medical, legal, financial or safety decisions, and do not use it where a failure could cause injury or damage to property.</li><li>Add-ons and connectors run inside the server with the server's full rights. Install only packages you trust; a package from a third party is the responsibility of whoever wrote it and yours, not the Author's.</li></ul>''')}
{sec('4. הגבלת אחריות', '4. Limitation of liability', '<p>במידה המרבית שהדין מתיר, היוצר והתורמים לפרויקט לא יישאו באחריות לכל נזק ישיר, עקיף, מקרי, מיוחד, תוצאתי או עונשי, לרבות אובדן מידע, אובדן רווחים, פגיעה בחשבונות, חיובים כספיים, הפרעה לעסק או פגיעה בפרטיות, הנובעים מהשימוש בתוכנה או מחוסר היכולת להשתמש בה — גם אם נמסרה הודעה על האפשרות לנזק כזה.</p>', '<p>To the maximum extent permitted by law, the Author and the project\'s contributors shall not be liable for any direct, indirect, incidental, special, consequential or punitive damages — including loss of data, loss of profits, harm to accounts, charges, business interruption or loss of privacy — arising from the use of, or inability to use, the Software, even if advised of the possibility of such damages.</p>')}
{sec('5. שירותי צד שלישי', '5. Third-party services', '<p>WitBox פועל באמצעות שירותים של אחרים: ספקי המודלים שחיברתם (מנוי או מפתח API, למשל אצל Anthropic,‏ OpenAI,‏ xAI או Google), רשת ה-Tailscale שלכם, הקונקטורים והתוספות שהפעלתם (למשל Google,‏ GitHub,‏ Notion,‏ Slack,‏ Telegram,‏ Todoist,‏ Trello,‏ Linear,‏ Jira או Home Assistant), וכל אתר שהבוטים ניגשים אליו. השרת פונה גם בעצמו לכמה שירותים: ל-GitHub, כדי לבדוק אם יצאה גרסה חדשה ולהוריד אותה; למאגר npm, כדי להוריד ולעדכן את Codex CLI של OpenAI כשמחובר מנוי ChatGPT; ול-Hugging Face, פעם בשבוע, כדי לקרוא טבלאות דירוג ציבוריות של מודלים. אם הפעלתם דיווח באגים, דיווח שאישרתם נשלח לאתר של הפרויקט, witbox.avitwil.io, ומתפרסם כ-issue ציבורי במעקב הבעיות של הפרויקט ב-GitHub (ראו סעיף 6). השימוש בשירותים האלה כפוף לתנאים ולמדיניות של כל ספק, ובאחריותכם לעמוד בהם, לרבות מגבלות השימוש והמדיניות של ספקי המודלים שלכם. WitBox הוא פרויקט עצמאי; הוא אינו קשור ל-Anthropic,‏ ל-OpenAI,‏ ל-xAI,‏ ל-Google,‏ ל-Nous Research,‏ ל-OpenClaw,‏ ל-Rakazo או ל-Tailscale, וגם לא לשירותים שהקונקטורים מתחברים אליהם, ואינו נתמך או מאושר על ידם. שמות המוצרים המוזכרים באתר הם סימני מסחר של בעליהם ומובאים לצורך תיאור והשוואה בלבד.</p>', "<p>WitBox works through other parties' services: the model providers you connected (a subscription or an API key, for example with Anthropic, OpenAI, xAI or Google), your Tailscale network, the connectors and add-ons you switch on (for example Google, GitHub, Notion, Slack, Telegram, Todoist, Trello, Linear, Jira or Home Assistant), and any website the bots visit. The server also contacts some services by itself: GitHub, to check for and download new versions; the npm registry, to download and update OpenAI's Codex CLI when a ChatGPT subscription is connected; and Hugging Face, once a week, to read public model leaderboards. If you switch bug reports on, a report you approve is sent to the project's site, witbox.avitwil.io, and published as a public issue in the project's issue tracker on GitHub (see section 6). Your use of those services is governed by each provider's terms and policies, and complying with them — including your model providers' usage limits and policies — is your responsibility. WitBox is an independent project; it is not affiliated with, endorsed by or sponsored by Anthropic, OpenAI, xAI, Google, Nous Research, OpenClaw, Rakazo or Tailscale, or by the services its connectors reach. Product names mentioned on this site are trademarks of their owners and are used for description and comparison only.</p>")}
{sec('6. פרטיות ומידע', '6. Privacy and data', f'<p>התוכנה מותקנת ורצה על המחשב שלכם. היוצר אינו מפעיל שרתים שמקבלים את השיחות, הקבצים, הזיכרון או הסיסמאות שלכם, ואינו אוסף נתוני שימוש מהתוכנה. תוכן שבוט מעבד נשלח לספק של המודל שהבוט רץ עליו (הספק שאתם חיברתם, במנוי או במפתח API; מודל מקומי נשאר במחשב שלכם), ולשירותים, לקונקטורים ולאתרים שהבוט משתמש בהם, לפי התנאים שלהם. מלבד זאת השרת פונה בעצמו: ל-GitHub (גרסאות חדשות), למאגר npm (התוכנה Codex CLI, רק עם מנוי ChatGPT), ל-Hugging Face (טבלאות דירוג ציבוריות של מודלים, פעם בשבוע), לכל ספק מודלים מחובר (רשימת המודלים שלו, פעם ביום) ולשרתים של Tailscale (הרשת). הפניות האלה אינן כוללות שיחות, קבצים או זיכרון. סיסמאות הכספת, מפתחות ה-API וטוקני הגישה של הקונקטורים נשמרים מוצפנים בשרת שלכם. האתר הזה הוא אתר סטטי; הוא טוען גופנים מ-Google Fonts, וקישורי ההורדה מובילים ל-GitHub. פנייה במייל ל-{MAIL} תשמש רק כדי להשיב לכם.</p><p><b>דיווח באגים.</b> WitBox אינו שולח למפעיל השירות נתוני אבחון באופן אוטומטי. אם בחרת לדווח על תקלה, יוצג לך הדיווח המלא לפני השליחה. רק לאחר אישורך, הדיווח כפי שהוצג יעבור דרך שרת התיווך של WitBox ויפורסם כ־Issue פומבי ב־GitHub. אין צורך בחשבון GitHub כדי לדווח. הדיווח אינו כולל היסטוריה משיחות אחרות ב־WitBox, אך הוא עשוי לכלול פרטי אבחון וקטעים מהשיחה הייעודית עם בוט דיווח הבאגים, כפי שיופיעו בתצוגה המקדימה. הדיווח יישאר פומבי גם לאחר סגירתו. דיווח באגים כבוי, אלא אם הפעלתם אותו (בהתקנה, באשף ההגדרה או בהגדרות › דיווח באגים). כשהוא פועל, WitBox מציע לכתוב דיווח כשמשהו נכשל, או כשאתם מתארים בעיה. שום דבר לא נשלח לפני שראיתם את הדיווח המדויק שיישלח ואישרתם אותו. דיווח כולל תיאור של הבעיה, שורות מנוקות מהיומן של השרת, את גרסת WitBox, מערכת ההפעלה, הארכיטקטורה, גרסת Node.js, אופן ההתקנה, סוג ספק המודלים והמודל שהיו מעורבים, וכמה פעמים הבעיה קרתה; בבעיה שתיארתם הוא כולל גם את השיחה שלכם עם בוט הדיווח. היסטוריית השיחות, המוח (הזיכרון) וקבצים אינם מצורפים לדיווח. שמות, כתובות מייל, כתובות IP, שמות מחשבים, מפתחות וטוקנים מסוננים אוטומטית פעמיים, בשרת שלכם ושוב בצד שמקבל את הדיווח, אבל הסינון עלול לפספס, ולכן אתם עוברים על כל דיווח לפני שהוא נשלח. הדיווח נשלח ב-HTTPS אל witbox.avitwil.io ומתפרסם כ-issue ציבורי ב-github.com/avitwil/WitBox, שם כל אחד יכול לקרוא אותו, והוא כפוף לתנאים של GitHub. דיווח שנשלח לא ניתן למחוק. לדיווח לא מצורפים חשבון, מזהה התקנה או כתובת, והצד המקבל לא שומר כתובות: הוא שומר רק גיבוב (hash) עם מלח שמתחלף כל יום, כדי להגביל את מספר הדיווחים. מה המודל מקבל: כשאתם מבקשים דיווח, או כותבים לבוט הדיווח, המודל שבחרתם מקבל את שורות היומן של השרת אחרי הסינון, את נתוני הסביבה (גרסאות, מערכת הפעלה, אופן ההתקנה) ואת מה שכתבתם בעצמכם בשיחת הדיווח. הוא לא מקבל את היסטוריית השיחות, את המוח או קבצים. זה קורה לפני שאישרתם את הפרסום, מול ספק המודל שלכם ובחשבון שלכם (טוקנים).</p>', f'<p>The Software is installed and runs on your own machine. The Author operates no servers that receive your chats, files, memory or passwords, and collects no usage data from the Software. Content a bot processes is sent to the provider of the model that bot runs on (the provider you connected, by subscription or API key; a local model stays on your machine), and to the services, connectors and websites the bot uses, under their terms. Besides that, the server makes requests of its own: to GitHub (new versions), to the npm registry (Codex CLI, only with a ChatGPT subscription), to Hugging Face (public model leaderboards, once a week), to each connected model provider (its list of models, once a day) and to Tailscale\'s servers (the network). These requests carry no chats, files or memory. Vault passwords, API keys and the access tokens of connectors are stored encrypted on your server. This website is static; it loads fonts from Google Fonts, and download links lead to GitHub. Email sent to {MAIL} is used only to reply to you.</p><p><b>Bug reports.</b> WitBox does not send diagnostic data to the operator of the service automatically. If you choose to report a problem, the whole report is shown to you before it is sent. Only after your approval does the report, as it was shown, pass through WitBox\'s relay server and get published as a public issue on GitHub. No GitHub account is needed to report. The report does not include history from other conversations in WitBox, but it may include diagnostic details and parts of the dedicated conversation with the bug-report bot, as they appear in the preview. The report stays public also after it is closed. Bug reports are off unless you switch them on (in the installer, the setup wizard or Settings → Bug reports). When they are on, WitBox offers to write a report when something fails, or when you describe a problem. Nothing is sent until you have seen the exact report that will be sent and approved it. A report contains a description of the problem, cleaned lines from the server\'s log, the WitBox version, the operating system, the architecture, the Node.js version, how WitBox is installed, the kind of model provider and model involved, and how often the problem happened; for a problem you describe, it also contains your conversation with the bug-report bot. Chat history, the Brain (memory) and files are not attached to a report. Names, e-mail addresses, IP addresses, host names, keys and tokens are filtered out automatically twice, on your server and again on the receiving side, but the filter can miss some, which is why you review every report before it is sent. The report is sent over HTTPS to witbox.avitwil.io and published as a public issue at github.com/avitwil/WitBox, where anyone can read it and where it is subject to GitHub\'s own terms. A report that was sent cannot be deleted. No account, installation id or address is attached to a report, and the receiving side keeps no addresses: it keeps only a salted hash, with a salt that changes every day, to limit how many reports arrive. What the model receives: when you ask for a report, or write to the bug-report bot, the model you chose receives the server\'s log lines after filtering, the environment details (versions, operating system, how WitBox is installed) and what you wrote yourself in the report conversation. It does not receive your chat history, the Brain or files. This happens before you approve publication, with your own model provider and on your own account (tokens).</p>')}
{sec('7. שימוש מותר', '7. Acceptable use', '<p>אין להשתמש בתוכנה לפעילות בלתי חוקית, לגישה למערכות או לחשבונות ללא הרשאה, להפצת ספאם, להטרדה, או לכל שימוש שמפר זכויות של אחרים או את התנאים של השירותים המחוברים.</p>', "<p>Do not use the Software for unlawful activity, for accessing systems or accounts without authorisation, for spam or harassment, or in any way that violates others' rights or the terms of the connected services.</p>")}
{sec('8. רכיבים ברישיונות אחרים', '8. Components under other licences', '<p>המתקין מוריד רכיבי צד שלישי ברישיונות משלהם (בין היתר Node.js,‏ Claude Agent SDK,‏ noVNC,‏ QEMU ו-Ubuntu), וכשמחובר מנוי ChatGPT השרת מוריד את Codex CLI של OpenAI, ברישיון משלו. הקול העברי האופציונלי משתמש במודלים Phonikud ו-Piper "shaul", שמותרים לשימוש לא מסחרי בלבד.</p>', '<p>The installer downloads third-party components under their own licences (among them Node.js, the Claude Agent SDK, noVNC, QEMU and Ubuntu), and when a ChatGPT subscription is connected the server downloads OpenAI\'s Codex CLI, under its own licence. The optional Hebrew voice uses the Phonikud and Piper "shaul" models, which are licensed for non-commercial use only.</p>')}
{sec('9. שינויים ויצירת קשר', '9. Changes and contact', f'<p>התנאים עשויים להתעדכן מעת לעת; הגרסה שבעמוד הזה היא הקובעת. לשאלות: <a href="mailto:{MAIL}" style="color:var(--acc2)">{MAIL}</a>.</p>', f'<p>These terms may be updated from time to time; the version on this page applies. Questions: <a href="mailto:{MAIL}" style="color:var(--acc2)">{MAIL}</a>.</p>')}
</div></section></main>'''
page('terms.html', 'תנאי שימוש והסרת אחריות — WitBox', 'Terms of use and disclaimer — WitBox', 'WitBox terms of use and disclaimer: the software is provided as is, and responsibility for its use lies with the user alone.', terms)
print('site built')


# ------------------------------------------------------------------ what's new (version history)
import os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from versions import VERSIONS, SITE_DOWNLOADS
MONTHS_HE = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר']
MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
def _date(d, he):
    y, m, day = (int(x) for x in d.split('-'))
    return f'{day} ב{MONTHS_HE[m - 1]} {y}' if he else f'{day} {MONTHS_EN[m - 1]} {y}'
def _ver(i, x):
    lis = lambda items: '<ul>' + ''.join(f'<li>{b}</li>' for b in items) + '</ul>'
    about = t(x['about'][0], x['about'][1], 'p').replace('<p ', '<p class="about" ') if x.get('about') else ''
    figs = ''.join(f'<figure class="vshot"><div class="frame"><img data-shot="{n}" src="img/{LANG}/{n}.webp" alt="{html.escape(en)}" loading="lazy" width="{w}" height="{h}"></div><figcaption>{t(he, en)}</figcaption></figure>' for n, w, h, he, en in x.get('show', []))
    if x.get('video'):
        n, w, h, he, en = x['video']
        figs = f'<figure class="vshot"><div class="frame"><video controls playsinline preload="metadata" poster="img/{n}-{LANG}.jpg" width="{w}" height="{h}" style="display:block;width:100%;height:auto"><source src="img/{n}-{LANG}.mp4" type="video/mp4"></video></div><figcaption>{t(he, en)}</figcaption></figure>' + figs
    tag = (f' <span class="tag">{t("הגרסה הנוכחית", "Current version")}</span>' if i == 0 else '') + (f' <span class="tag new">{t("פיצ׳ר חדש", "New feature")}</span>' if x.get('show') or x.get('video') else '')
    body = t(lis(x["he"]), lis(x["en"]), "div")
    return f'<article class="ver reveal" id="v{x["v"]}"><h2>{x["v"]}{tag}</h2><div class="when">{t(_date(x["date"], True), _date(x["date"], False))}</div><h3>{t(x["he_title"], x["en_title"])}</h3>{about}{figs + body if about else body + figs}</article>'
whatsnew = f"""
<main><section class="page-head"><div class="wrap">
  <div class="kicker">{t('מה חדש', "What's new")}</div><h1 style="font-size:clamp(34px,5.4vw,58px);font-weight:900">{t('כל הגרסאות של WitBox', 'Every version of WitBox')}</h1>
  {t('מה נוסף ומה עודכן בכל גרסה, מהאחרונה ועד הראשונה.', 'What was added and what was updated in every version, from the latest to the first.', 'p')}
</div></section>
<section style="padding-top:26px"><div class="wrap vers">
{''.join(_ver(i, x) for i, x in enumerate(VERSIONS))}
</div></section>
</main>"""
page('whatsnew.html', 'מה חדש — WitBox', "What's new — WitBox", 'What was added and updated in every version of WitBox.', whatsnew)

# CHANGELOG.md / CHANGELOG.he.md in the repository, from the same list
_md = lambda h: re.sub(r'</?b>', '**', h)
def _changelog(he):
    out = ['# ' + ('מה חדש ב-WitBox' if he else 'WitBox changelog'), '',
           ('כל הגרסאות, מהאחרונה לראשונה. את כל הגרסאות אפשר להוריד מ-[GitHub Releases](%s/releases). [English](CHANGELOG.md)' if he else 'Every version, newest first. All versions can be downloaded from [GitHub Releases](%s/releases). [עברית](CHANGELOG.he.md)') % REPO, '']
    for x in VERSIONS:
        out += [f'## [{x["v"]}]({REPO}/releases/tag/v{x["v"]}) — {_date(x["date"], he)}', '', '**' + (x['he_title'] if he else x['en_title']) + '**', ''] + ['- ' + _md(b) for b in (x['he'] if he else x['en'])] + ['']
    return '\n'.join(out)
_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if LANG == 'en':
    open(os.path.join(_root, 'CHANGELOG.md'), 'w').write(_changelog(False))
    open(os.path.join(_root, 'CHANGELOG.he.md'), 'w').write(_changelog(True))

# ------------------------------------------------------------------ WitBox Mobile and WitBox Watch: what each app does, with screenshots
def wfeat(he_h, en_h, he_p, en_p, bullets, media):
    lis = ''.join(f'<li>{t(a, b)}</li>' for a, b in bullets)
    return f'<div class="wfeat reveal"><h3>{t(he_h, en_h)}</h3>{t(he_p, en_p, "p")}<ul>{lis}</ul><div class="wshot">{media}</div></div>'
def tablet(n, alt): return f'<div class="tablet"><img data-shot="{n}" src="img/{LANG}/{n}.webp" alt="{alt}" loading="lazy" width="1600" height="1000"></div>'
def dlrow(file, he_note, en_note, anchor):
    return (f'<div class="dlrow reveal">{btn(file, REL + file, True)}<a class="btn sm" href="{anchor}">{t("הוראות התקנה", "How to install")}</a>'
            f'<span class="dlver">{t("גרסה " + V + " · " + he_note, "Version " + V + " · " + en_note)}</span></div>')

SOON = lambda: f'<span class="tag soon">{t("בקרוב", "Coming soon")}</span>'
p_ios = f"""<div class="ospanel soonpanel" data-os="ios" id="os-ios">
  <div class="oshead"><div><h2>{brand('ios')}iOS {SOON()}</h2>{t('גרסה ל-iPhone ול-iPad נמצאת בפיתוח ותגיע בקרוב.', 'A version for iPhone and iPad is in development and is coming soon.', 'p')}</div></div>
  {t(f'עד אז אפשר להשתמש ב-WitBox מהדפדפן: מתקינים {TS_FAR} מה-App Store, מתחברים לחשבון של השרת ופותחים את כתובת השרת ב-Safari.', f'Until then you can use WitBox from the browser: install {TS_FAR} from the App Store, sign in to the server&#39;s account and open the server address in Safari.', 'p').replace('<p ', '<p class="hint" ')}
</div>"""
MTABS = ostabs(('android', 'Android')) + f'<button type="button" class="ostab" disabled aria-disabled="true">{brand("ios")}<span>iOS</span>{SOON()}</button>'

m_features = ''.join([
  feature('01', 'שיחה עם כל בוט', 'Chat with every bot',
    'רשימת הבוטים, והצ׳אט עם כל אחד מהם, כמו במחשב. מה שהתחלתם במחשב ממשיך בטלפון.', 'The list of bots and the chat with each of them, as on the computer. What you started at your desk carries on here.',
    [('תשובות עם טבלאות, גרפים, טפסים וכפתורים, מצוירים בתוך הצ׳אט', 'Answers with tables, charts, forms and buttons, drawn inside the chat'),
     ('כרטיסי אישור: בוט שצריך אישור לפעולה מחכה לתשובה שלכם', 'Approval cards: a bot that needs your approval for an action waits for your answer'),
     ('הודעה קולית או הקלדה, ועצירת בוט באמצע עבודה', 'A voice message or typing, and stopping a bot in the middle of its work')],
    '<div class="duo">' + phone('m-list', 'The bot list on a phone') + phone('m-chat', 'Chat on a phone') + '</div>'),
  feature('02', 'גם בטאבלט', 'On a tablet too',
    'אותה אפליקציה מתאימה את עצמה למסך רחב: רשימת הבוטים בצד, הצ׳אט באמצע, ולוח הפעילות של הבוט לצידו.', 'The same app fits a wide screen: the list of bots on the side, the chat in the middle and the bot\'s activity panel beside it.',
    [('לאורך ולרוחב, בטלפון ובטאבלט', 'Portrait and landscape, on a phone and on a tablet'),
     ('הדשבורד נפרש על כל המסך', 'The dashboard spreads over the whole screen')],
    tablet('t-chat', 'WitBox on a tablet: the bot list, the chat and the activity panel') + '<div style="margin-top:16px">' + tablet('t-dashboard', 'The dashboard on a tablet') + '</div>'),
  feature('03', 'הדשבורד', 'The dashboard',
    'הווידג׳טים שהבוטים בנו לכם, וההצעות שלהם, במסך אחד.', 'The widgets your bots built for you, and their suggestions, on one screen.',
    [('מבקשים מבוט וידג׳ט חדש ישירות מהדשבורד', 'Ask for a new widget straight from the dashboard'),
     ('הווידג׳טים מתרעננים לבד לפי לוח הזמנים שקבעתם', 'The widgets refresh by themselves on the schedule you set'),
     ('הצעה של בוט נענית בהקשה אחת', 'A bot\'s suggestion is answered with one tap')],
    '<div class="duo">' + phone('m-dashboard', 'The dashboard on a phone') + '</div>'),
  feature('04', 'וידג׳טים למסך הבית', 'Home-screen widgets',
    'הצוות שלכם בהישג יד בלי לפתוח את האפליקציה.', 'Your team within reach without opening the app.',
    [('<b>וידג׳ט הדשבורד:</b> הבוטים, המצב שלהם וההצעות האחרונות', '<b>The dashboard widget:</b> the bots, their state and the latest suggestions'),
     ('<b>וידג׳ט שיחה:</b> שאלה לבוט בקול או בהקלדה, והתשובה מופיעה בווידג׳ט', '<b>The talk widget:</b> a question to a bot by voice or typing, and the answer appears in the widget'),
     ('<b>וידג׳ט שבוט בונה:</b> מבקשים "שים לי את המשימות של היום במסך הבית", והבוט בונה אותו ומעדכן אותו', '<b>A widget a bot builds:</b> ask to "put today\'s tasks on my home screen", and the bot builds it and keeps it up to date')],
    pic('widgets', 'WitBox widgets on an Android home screen', 1350, 1400)),
  feature('05', 'שגרות', 'Routines',
    'עבודה שהבוטים עושים לבד, לפי שעה או לפי אירוע.', 'Work the bots do by themselves, on a schedule or on an event.',
    [('מפעילים, משהים ועורכים שגרה מהטלפון', 'Start, pause and edit a routine from the phone'),
     ('"הרץ עכשיו" מריץ שגרה מיד', '"Run now" runs a routine at once'),
     ('בוט שמצא משהו חשוב שולח התראה לטלפון', 'A bot that found something important sends a notification to the phone')],
    '<div class="duo">' + phone('m-routines', 'Routines on a phone') + '</div>'),
  feature('06', 'המחשבים, מהטלפון', 'The computers, from the phone',
    'לכל בוט יש מחשב משלו על השרת, ולכם יש "המחשב שלי". את שניהם פותחים מהאפליקציה.', 'Every bot has a computer of its own on the server, and you have "My computer". Both open from the app.',
    [('צופים בבוט עובד בזמן אמת, ולוקחים שליטה כשצריך', 'Watch a bot working live, and take over when needed'),
     ('מחוות מגע: לחיצה ארוכה ללחיצה ימנית, גלילה בשתי אצבעות, הגדלה בצביטה', 'Touch gestures: a long press for a right click, two fingers to scroll, a pinch to zoom'),
     ('סרגל מקשים עם Esc,‏ Tab,‏ Ctrl,‏ Alt וחיצים', 'A key bar with Esc, Tab, Ctrl, Alt and the arrows')],
    pic('mypc', '"My computer": a personal desktop on the server', 1800, 1125)),
  feature('07', 'השעון, מהטלפון', 'The watch, from the phone',
    'בהגדרות › שעון נמצא כל מה שקשור לשעון.', 'Settings → Watch holds everything about the watch.',
    [('התקנה של אפליקציית השעון מהטלפון, בלי מחשב', 'Installing the watch app from the phone, with no computer'),
     ('פני השעון, הכרטיסים והאלמנטים שמוצגים בשעון', 'The watch face, the tiles and the elements shown on the watch'),
     ('עדכון השעון וחיבור השעון ל-Tailscale', 'Updating the watch and connecting it to Tailscale'),
     ('שעון חדש מאושר פעם אחת בטלפון; השעון שכבר מצומד ממשיך לעבוד', 'A new watch is approved once on the phone; the watch already paired keeps working'),
     ('הכול ב-<a href="watch.html">WitBox Watch</a>', 'All of it on <a href="watch.html">WitBox Watch</a>')],
    '<div class="duo">' + phone('m-watch', 'The Watch screen in Settings') + phone('m-watch-install', 'Installing WitBox on the watch from the phone') + '</div>'),
])
m_cards = '<div class="cards">' + ''.join([
  card('wave', 'שיחת קול', 'Voice chat', 'מדברים עם בוט בלי ידיים: סרגל קטן מעל הצ׳אט, הבוט מקשיב, עונה בקול ומקשיב שוב. בוחרים קול, מהירות ושפה, מתוך 16 קולות בעברית ובאנגלית שרצים בשרת שלכם, ורואים תמלול של השיחה.', 'Talk to a bot hands-free: a small bar over the chat, the bot listens, answers aloud and listens again. Choose a voice, a speed and a language, from 16 Hebrew and English voices that run on your own server, and see a transcript of the conversation.'),
  card('bell', 'התראות', 'Notifications', 'בוט שסיים משימה, שמצא משהו חשוב או שמחכה לאישור שולח התראה. ההתראות מגיעות מהשרת שלכם, וגם לשעון.', 'A bot that finished a task, found something important or waits for approval sends a notification. Notifications come from your own server, and reach the watch too.'),
  card('dl', 'עדכון בלחיצה', 'One-tap updates', 'האפליקציה מחליפה את עצמה בגרסה שהשרת שלכם מגיש. לא מורידים ולא מתקינים שום דבר ידנית.', 'The app replaces itself with the version your server serves. Nothing is downloaded or installed by hand.'),
  card('shield', 'רק ברשת שלכם', 'On your network only', 'האפליקציה מדברת רק עם השרת שלכם, דרך Tailscale. יש לה גם חיבור מובנה, לטלפון בלי אפליקציית Tailscale.', 'The app talks only to your own server, over Tailscale. It also has a built-in connection, for a phone without the Tailscale app.'),
  card('phone', 'שליטה בטלפון (מהדורה מלאה)', 'Phone control (full edition)', 'בוט שקיבל הרשאה יכול לפעול בטלפון: SMS, שיחות, אנשי קשר, יומן ומיקום. כל כלי הוא מתג בטלפון, כבוי כברירת מחדל, וכל שליחה מאושרת קודם בצ׳אט.', 'A bot with permission can act on the phone: SMS, calls, contacts, calendar and location. Each tool is a switch on the phone, off by default, and every outgoing message is approved in the chat first.'),
]) + '</div>'

mobile = f"""
<main>
<section class="page-head"><div class="wrap">
  <div class="kicker">WitBox Mobile</div><h1 style="font-size:clamp(34px,5.4vw,58px);font-weight:900">{t('הצוות שלכם, בכיס', 'Your team, in your pocket')}</h1>
  {t('האפליקציה לטלפון ולטאבלט Android: שיחה עם הבוטים, שיחת קול, הדשבורד, וידג׳טים למסך הבית, המחשבים של הבוטים ו"המחשב שלי".', 'The app for Android phones and tablets: chat with your bots, voice chat, the dashboard, home-screen widgets, the bots\' computers and "My computer".', 'p').replace('<p ', '<p class="lead" ')}
  {dlrow('WitBox.apk', 'Android 8 ומעלה · כ-16MB', 'Android 8 and up · about 16 MB', '#os-android')}
</div></section>
<section style="padding-top:10px"><div class="wrap">
  <h2 class="sech reveal">{t('מה יש באפליקציה', 'What the app does')}</h2>
  {m_features}
  {m_cards}
  <h2 class="sech reveal" id="install">{t('התקנה', 'Install')}</h2>
  <div class="oschoose">{t('בחרו מערכת הפעלה:', 'Choose your system:')}</div>
  <div class="ostabs" role="tablist">{MTABS}</div>
  {p_android}
  {p_ios}
  {t(f'מחפשים את האפליקציה לשעון? <a href="watch.html" style="color:var(--acc2)">WitBox Watch</a>. למחשב: <a href="download.html" style="color:var(--acc2)">הורדה</a>. השימוש כפוף ל<a href="terms.html" style="color:var(--acc2)">תנאי השימוש</a>.', f'Looking for the watch app? <a href="watch.html" style="color:var(--acc2)">WitBox Watch</a>. For a computer: <a href="download.html" style="color:var(--acc2)">Download</a>. Use is subject to the <a href="terms.html" style="color:var(--acc2)">terms of use</a>.', 'p').replace('<p ', '<p class="fine reveal" style="margin-top:34px;font-size:15px" ')}
</div></section>
</main>"""
page('mobile.html', 'WitBox Mobile — האפליקציה לטלפון ולטאבלט', 'WitBox Mobile — the app for phone and tablet', 'WitBox Mobile: the WitBox app for Android phones and tablets. Every feature with screenshots, the download of the latest version and install instructions. An iOS version is coming soon.', mobile)

# ------------------------------------------------------------------ WitBox Watch
w_features = ''.join([
  wfeat('שיחה בקול עם כל בוט', 'A spoken conversation with every bot',
    'פותחים את WitBox בשעון, בוחרים בוט ומקישים על המיקרופון.', 'Open WitBox on the watch, pick a bot and tap the microphone.',
    [('<b>שיחה רציפה:</b> השעון מקשיב, שולח את השאלה, מקריא את התשובה ומקשיב שוב. הקשה נוספת מסיימת.', '<b>A continuous conversation:</b> the watch listens, sends the question, reads the answer aloud and listens again. Another tap ends it.'),
     ('<b>גם בעברית:</b> ההקלטה נכתבת בשרת שלכם, והתשובה מוקראת בקול של השרת.', '<b>In Hebrew too:</b> the recording is written down on your server, and the answer is read in the server\'s own voice.'),
     ('<b>מצב הבוט בזמן אמת:</b> בחשיבה, בעבודה או ממתין לאישור שלכם. כפתור העצירה עוצר אותו.', '<b>The bot\'s state, live:</b> thinking, working or waiting for your approval. The stop button stops it.'),
     ('<b>עוצמת קול:</b> כפתור הרמקול פותח מסך עוצמה. מכוונים בכתר, בחוגה או בכפתורים שעל המסך.', '<b>Volume:</b> the speaker button opens a volume screen. Turn the crown or the bezel, or tap the buttons on the screen.')],
    pic('watch', 'The WitBox app for Wear OS: the bot list and a conversation', 1960, 560)),
  wfeat('תשובות עם כרטיסים', 'Answers with cards',
    'כשמספרים, רשימה או בחירה מסבירים טוב יותר ממשפט, הבוט מצרף לתשובה כרטיסים שהשעון מצייר בעצמו.', 'When numbers, a list or a choice say it better than a sentence, the bot adds cards to its answer, drawn natively by the watch.',
    [('נתון גדול עם מגמה, שורות של שם וערך, פס התקדמות ופריטים עם סימון', 'A big figure with its trend, rows of a name and a value, a progress bar and checked items'),
     ('כפתורים שממשיכים את השיחה בהקשה', 'Buttons that carry the conversation on with a tap'),
     ('גוללים באצבע או בחוגה', 'Scroll with a finger or with the bezel')],
    pic('watch-cards', 'An answer with cards on the watch: a figure, rows, progress and items', 1960, 560)),
  wfeat('כרטיסי מידע', 'Tiles',
    'מידע מהבוטים בהחלקה אחת מפני השעון, בלי לפתוח את האפליקציה.', 'What your bots have for you, one swipe from the watch face, without opening the app.',
    [('<b>כרטיס הדשבורד:</b> הלוגו, השעה והתאריך, והאלמנטים הראשונים שלכם. הקשה פותחת את הרשימה המלאה.', '<b>The dashboard tile:</b> the logo, the time and the date, and your first elements. A tap opens the whole list.'),
     ('<b>כרטיס לכל בוט:</b> הפנים שלו, המצב וההודעה האחרונה. הקשה פותחת את השיחה איתו.', '<b>A tile for each bot:</b> its face, its state and its last message. A tap opens the conversation with it.'),
     ('מוסיפים אותם ברשימת הכרטיסים של השעון', 'Add them in the watch\'s list of tiles')],
    pic('watch-tiles', 'WitBox tiles on a watch: the dashboard tile and a bot tile', 1960, 560)),
  wfeat('האלמנטים שלכם, שהבוטים בונים', 'Your own elements, built by the bots',
    'מבקשים מבוט בצ׳אט "תציג לי בשעון את המשמרת הבאה שלי", והוא שומר בשעון אלמנט קצר ומרענן אותו לפי לוח זמנים.', 'Ask a bot in chat to "show my next shift on my watch", and it keeps a short element on the watch and refreshes it on a schedule.',
    [('<b>הדשבורד בשעון:</b> רשימה נגללת עם כל האלמנטים וכל הווידג׳טים שבחרתם להציג', '<b>The dashboard on the watch:</b> a list that scrolls, with every element and every widget you chose to show'),
     ('<b>שם, ערך ואייקון:</b> לכל אלמנט יש שם קצר, ערך ואייקון. ערך מתוך יעד מוצג כהתקדמות.', '<b>A name, a value and an icon:</b> every element has a short name, a value and an icon. A value out of a goal is shown as progress.'),
     ('<b>בחירה לפי שם:</b> משבצים בכל פני שעון את "WitBox: בחירת אלמנט", והשעון פותח רשימה של האלמנטים עם האייקון, השם והערך', '<b>Choosing by name:</b> place "WitBox: choose an element" on any watch face, and the watch opens a list of the elements with their icon, name and value')],
    pic('watch-elements', 'The dashboard list on the watch and the list for choosing an element', 1960, 560)),
  wfeat('פני שעון של WitBox', 'WitBox watch faces',
    'ארבעה סגנונות בשישה צבעים: הלוגו, השעה והתאריך באמצע, והאלמנטים שלכם מסביב.', 'Four styles in six colours: the logo, the time and the date in the middle, your elements around them.',
    [('בוחרים סגנון, צבע ומה מוצג בכל מקום: בהגדרות › שעון, בשעון עצמו, או בבקשה מבוט בצ׳אט', 'Choose the style, the colour and what each place shows: under Settings → Watch, on the watch itself, or by asking a bot in chat'),
     ('שומרים סגנונות בשם וחוזרים אליהם', 'Save sets by name and bring them back'),
     ('ב-Wear OS 6 אפליקציית השעון מתקינה את הפנים בעצמה. בכל שעון אפשר לשבץ את האלמנטים של WitBox בפני שעון אחרים.', 'On Wear OS 6 the watch app installs the face by itself. On any watch, the WitBox elements can be placed on other faces.')],
    pic('watch-faces', 'The four WitBox watch face styles', 1960, 560)),
  wfeat('הגדרות, בשעון ובכל ממשק', 'Settings, on the watch and on every interface',
    'גלגל השיניים מתחת לרשימת הבוטים פותח את ההגדרות של השעון. אותן הגדרות נמצאות גם בהגדרות › שעון בטלפון, במחשב ובדפדפן.', 'The gear under the list of bots opens the watch\'s settings. The same settings are under Settings → Watch on the phone, on the computer and in the browser.',
    [('פני השעון: הפעלה, סגנון וצבע', 'The watch face: on or off, its style and its colour'),
     ('אילו בוטים מוצגים בשעון, ברשימה ובכרטיסים', 'Which bots the watch shows, in its list and in its tiles'),
     ('עוצמת קול, עדכון האפליקציה ועדכון ברשת הסלולרית', 'The volume, the app\'s update and updating over mobile data'),
     ('חיבור ל-Tailscale: ההתחברות נפתחת בטלפון שליד השעון', 'The Tailscale connection: the sign-in opens on the phone next to the watch'),
     ('הצגת הערכים כשהשעון נעול: האם האלמנטים בפני השעון מוצגים גם כשהשעון נעול', 'Showing values while the watch is locked: whether the elements on the watch face show while it is locked'),
     ('ההגדרות נשמרות בשרת שלכם, והשעון מקבל אותן ישירות מהשרת, או דרך הטלפון כשהחיבור הישיר לא מגיע.', 'The settings are kept on your server, and the watch gets them straight from the server, or through the phone when the direct connection cannot reach it.')],
    pic('watch-settings', 'The settings screen of the watch app', 1960, 560) + '<div style="margin-top:16px">' + pic('watch-web', 'Settings, Watch on a computer', 1280, 860) + '</div>'),
  wfeat('עדכון מהיר', 'A fast update',
    'אפליקציית השעון מתעדכנת יחד עם שאר המערכת, ומורידה את העדכון בעצמה.', 'The watch app updates together with the rest of the system, and downloads the update itself.',
    [('<b>Wi-Fi קודם:</b> מהטלפון מגיעה רק ההוראה, והשעון מוריד את הקובץ ב-Wi-Fi', '<b>Wi-Fi first:</b> only the instruction comes from the phone, and the watch downloads the file over Wi-Fi'),
     ('<b>בלי Wi-Fi:</b> השעון שואל אם להשתמש ברשת הסלולרית שלו. אפשר לקבוע: לשאול כל פעם, תמיד או אף פעם.', '<b>Without Wi-Fi:</b> the watch asks whether to use its own mobile data. You can set: ask every time, always or never.'),
     ('<b>מאיפה מעדכנים:</b> מהכפתור הכחול בטלפון, מ"בדיקת עדכון" בהגדרות של השעון (מול הגרסה שבשרת שלכם), או מ"עדכן את השעון" בהגדרות › שעון בכל ממשק', '<b>Where to update from:</b> the blue button on the phone, "Check for an update" in the watch\'s settings (against the version on your server), or "Update the watch" under Settings → Watch on any interface'),
     ('<b>Bluetooth אחרון:</b> רק כשאין רשת אחרת', '<b>Bluetooth last:</b> only when there is no other network'),
     ('הקובץ מגיע מהשרת שלכם כשלשעון יש חיבור Tailscale משלו, ואחרת מדף הגרסה ב-GitHub. הוא מותקן רק אם טביעת האצבע שלו זהה למה שהשרת שלכם הודיע.', 'The file comes from your server when the watch has its own Tailscale connection, and otherwise from the release page on GitHub. It is installed only when its checksum is the one your server announced.')],
    pic('watch-update', 'Updating the watch app: over Wi-Fi, the mobile data question, Bluetooth', 1960, 560)),
])
w_cards = '<div class="cards">' + ''.join([
  card('wave', 'עוזר דיגיטלי', 'Digital assistant', 'בשעון שמאפשר זאת, בוחרים את WitBox כעוזר הדיגיטלי. קריאה לעוזר פותחת את הבוט הראשי במצב הקשבה.', 'On a watch that allows it, choose WitBox as the digital assistant. Calling the assistant opens the main bot, listening.'),
  card('cloud', 'חיבור ישיר לשרת', 'A direct connection', 'בזמן שהאפליקציה פתוחה השעון מגיע לשרת ישירות ב-Tailscale, ב-Wi-Fi או ברשת הסלולרית, גם כשהטלפון רחוק: שיחה עם בוט, השיחה עד עכשיו, הנתונים לכרטיסים, ההגדרות והעדכון.', 'While the app is open the watch reaches the server directly over Tailscale, on Wi-Fi or mobile data, with the phone away too: a conversation with a bot, the conversation so far, the tiles\' data, the settings and the update.'),
  card('bell', 'השיחה עד עכשיו, והתראות', 'The conversation so far, and notifications', 'בחירת בוט מציגה את השיחה איתו כפי שהיא בשרת, ו"הודעות קודמות" בראשה טוען עוד; שום דבר ממנה לא נשמר בשעון. ליד הטלפון, הטלפון מעביר כל התראה לשעון. רחוק מהטלפון, השעון בודק בעצמו כל רבע שעה, מציג מה חדש וסוגר את החיבור; שום חיבור לא נשאר פתוח ברקע.', 'Choosing a bot shows the conversation with it as the server has it, and "Earlier messages" at the top loads more; nothing of it is kept on the watch. Next to the phone, the phone passes each notification on to the watch. Away from the phone, the watch checks by itself every quarter of an hour, shows what is new and closes the connection; no connection stays open in the background.'),
  card('shield', 'רק ברשת שלכם', 'On your network only', 'השיחות, הנתונים וההגדרות עוברים רק בין השעון לאפליקציה שבטלפון, או ישירות לשרת שלכם ברשת ה-Tailscale. חריג אחד: קובץ העדכון של האפליקציה, שיכול לרדת מדף הגרסה הציבורי ב-GitHub.', 'Conversations, data and settings travel only between the watch and the app on the phone, or straight to your own server on your Tailscale network. One exception: the app\'s update file, which may come from the public release page on GitHub.'),
]) + '</div>'

watch = f"""
<main>
<section class="page-head"><div class="wrap">
  <div class="kicker">WitBox Watch</div><h1 style="font-size:clamp(34px,5.4vw,58px);font-weight:900">{t('הבוטים שלכם, על פרק היד', 'Your bots, on your wrist')}</h1>
  {t('אפליקציה לשעוני Wear OS: שיחה בקול עם כל בוט, כרטיסי מידע, פני שעון, והאלמנטים שהבוטים בונים בשבילכם.', 'An app for Wear OS watches: a spoken conversation with every bot, tiles, watch faces and the elements your bots build for you.', 'p').replace('<p ', '<p class="lead" ')}
  {dlrow('WitBox-wear.apk', 'Wear OS 3 ומעלה · מתקינים מהטלפון', 'Wear OS 3 and up · installed from the phone', '#os-wear')}
</div></section>
<section style="padding-top:10px"><div class="wrap">
  <h2 class="sech reveal">{t('מה יש בשעון', 'What the watch does')}</h2>
  {w_features}
  {w_cards}
  <h2 class="sech reveal" id="install">{t('התקנה', 'Install')}</h2>
  <div class="ospanel on" data-os="android" id="os-wear" style="margin-top:26px">
    <div class="oshead"><div><h2>{brand('android')}Wear OS</h2>{t('את השעון מתקינים ומגדירים מאפליקציית WitBox בטלפון, ולכן מתקינים קודם את <a href="mobile.html">WitBox Mobile</a>. אחר כך, בזמן שהאפליקציה בשעון פתוחה, השעון מדבר ישירות עם השרת שלכם.', 'The watch is installed and set up from the WitBox app on your phone, so install <a href="mobile.html">WitBox Mobile</a> first. After that, while the app on the watch is open, the watch talks to your server directly.', 'p')}</div></div>
    {part('מה צריך', 'What you need', '<ul class="plain">' + ''.join(f'<li>{t(a, b)}</li>' for a, b in [
        ('שעון Wear OS שמצומד לטלפון Android', 'A Wear OS watch paired with an Android phone'),
        ('אפליקציית WitBox מותקנת בטלפון ומחוברת לשרת שלכם', 'The WitBox app installed on the phone and connected to your server'),
        ('הטלפון והשעון על אותה רשת Wi-Fi בזמן ההתקנה', 'The phone and the watch on the same Wi-Fi network during the install')]) + '</ul>')}
    {part('התקנה מהטלפון', 'Install from the phone', steps(
      ('בשעון: הגדרות › מידע על השעון › מידע על התוכנה, ומקישים שבע פעמים על "גרסת התוכנה" כדי לפתוח את אפשרויות המפתחים.', 'On the watch: Settings → About watch → Software information, and tap "Software version" seven times to unlock Developer options.', ''),
      ('בשעון: הגדרות › אפשרויות למפתחים › ניפוי באגים אלחוטי, ומפעילים אותו. בוחרים "התאמת מכשיר חדש": השעון מציג קוד בן 6 ספרות.', 'On the watch: Settings → Developer options → Wireless debugging, and switch it on. Choose "Pair new device": the watch shows a 6-digit code.', ''),
      ('בטלפון, ב-WitBox: הגדרות › שעון › "התקנה בשעון". מקלידים את הקוד ולוחצים "התקן".', 'On the phone, in WitBox: Settings → Watch → "Install on the watch". Type the code and tap "Install".', '<div class="duo" style="margin-top:14px">' + phone('m-watch-install', 'Installing WitBox on the watch from the phone') + phone('m-watch', 'The Watch screen in Settings') + '</div>'),
      ('הטלפון מוריד את האפליקציה מהשרת שלכם, מתקין אותה בשעון ופותח אותה. השעון מתחבר לבד לאפליקציה שבטלפון.', 'The phone downloads the app from your server, installs it on the watch and opens it. The watch connects by itself to the app on the phone.', ''),
      ('שעון שהטלפון לא מכיר מבקש אישור: מאשרים אותו פעם אחת בטלפון. שעון שכבר היה מצומד ממשיך לעבוד.', 'A watch the phone has not seen before asks to be approved: approve it once on the phone. A watch that was already paired keeps working.', ''),
      ('מומלץ לכבות אחר כך את ניפוי הבאגים האלחוטי בשעון.', 'Afterwards it is best to turn Wireless debugging off on the watch.', '')))}
    {more('התקנה ממחשב', 'Install from a computer', t('אפשר להתקין גם ממחשב עם <code>adb</code>: מורידים את הקובץ, ועם הכתובות והקוד שהשעון מציג מריצים את הפקודות האלה.', 'You can also install from a computer with <code>adb</code>: download the file, and with the addresses and the code the watch shows run these commands.', 'p') + f'<div class="row">{btn("WitBox-wear.apk", REL + "WitBox-wear.apk")}</div>' + pre('adb pair <ip>:<pairing-port>\nadb connect <ip>:<port>\nadb install -r WitBox-wear.apk'))}
    {more('החיבור הישיר לשרת', 'The direct connection to the server', t('בזמן שהאפליקציה בשעון פתוחה, השעון מדבר ישירות עם השרת שלכם ברשת ה-Tailscale: קודם ב-Wi-Fi, ואז ברשת הסלולרית. הטלפון משמש להתקנה ולהגדרה הראשונה, ומחליף את החיבור הישיר רק כשהוא לא מגיע לשרת. כדי לחבר את השעון ל-Tailscale מקישים "חיבור ל-Tailscale" בהגדרות של השעון, או "חבר את השעון" בהגדרות › שעון באפליקציית הטלפון, ומתחברים פעם אחת ל-Tailscale בטלפון. כשהשעון מתחבר מוצגת לכמה שניות הודעה "מחובר דרך…" (הטלפון, Wi-Fi או רשת סלולרית).', 'While the app on the watch is open, the watch talks to your server directly over your Tailscale network: Wi-Fi first, then mobile data. The phone is for installing and the first setup, and stands in for the direct connection only when that cannot reach the server. To connect the watch to Tailscale, tap "Tailscale connection" in the watch\'s settings, or "Connect the watch" under Settings → Watch in the phone app, and sign in to Tailscale once on the phone. When the watch connects, a note says for a few seconds what it is "Connected through…" (the phone, Wi-Fi or mobile data).', 'p'))}
    {more('עדכונים', 'Updates', t('אחרי ההתקנה הראשונה השעון מתעדכן יחד עם שאר המערכת: הכפתור הכחול "עדכון" באפליקציית הטלפון, "בדיקת עדכון" בהגדרות של השעון, או "עדכן את השעון" בהגדרות › שעון בכל ממשק.', 'After the first install the watch updates together with the rest of the system: the blue "Update" button in the phone app, "Check for an update" in the watch\'s settings, or "Update the watch" under Settings → Watch on any interface.', 'p'))}
  </div>
  {t(f'לטלפון ולטאבלט: <a href="mobile.html" style="color:var(--acc2)">WitBox Mobile</a>. למחשב: <a href="download.html" style="color:var(--acc2)">הורדה</a>. השימוש כפוף ל<a href="terms.html" style="color:var(--acc2)">תנאי השימוש</a>.', f'For a phone or tablet: <a href="mobile.html" style="color:var(--acc2)">WitBox Mobile</a>. For a computer: <a href="download.html" style="color:var(--acc2)">Download</a>. Use is subject to the <a href="terms.html" style="color:var(--acc2)">terms of use</a>.', 'p').replace('<p ', '<p class="fine reveal" style="margin-top:34px;font-size:15px" ')}
</div></section>
</main>"""
page('watch.html', 'WitBox Watch — האפליקציה לשעון', 'WitBox Watch — the app for your watch', 'WitBox Watch: the WitBox app for Wear OS watches. Every feature with screenshots, the download of the latest version and install instructions.', watch)

# ------------------------------------------------------------------ WitBox SDK: writing add-ons and connectors (from docs/SDK.md and docs/SDK.he.md)
def cd(x): return f'<code>{html.escape(x)}</code>'
def ptable(rows):
    return '<div class="tablewrap"><table class="cmp parts"><thead><tr><th>' + t('חלק', 'Part') + '</th><th>' + t('מה זה', 'What it is') + '</th></tr></thead><tbody>' + ''.join(
        f'<tr><td>{c}</td><td>{t(he, en)}</td></tr>' for c, he, en in rows) + '</tbody></table></div>'
def h2(he, en, id_): return f'<h2 id="{id_}">{t(he, en)}</h2>'
def para(he, en): return t(he, en, 'p')
def ulist(items, tag='ul'): return f'<{tag}>' + ''.join(f'<li>{t(he, en)}</li>' for he, en in items) + f'</{tag}>'
SDK_DOC = REPO + '/blob/main/docs/'
SDK_START = r'''node sdk/cli.mjs new my-service --connector     # addons/my-service/addon.mjs: a connector to start from
node sdk/cli.mjs new my-addon                   # a general add-on to start from
node sdk/cli.mjs check addons/my-service/addon.mjs'''
SDK_IMPORT = r'''import { connector, need, num, clip, defineAddon } from 'witbox-sdk';'''
SDK_CONN = r'''import { connector, need, num, clip } from 'witbox-sdk';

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
});'''
SDK_GEN = r'''import { defineAddon } from 'witbox-sdk';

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
});'''
SDK_CHECK = r'''node sdk/cli.mjs check addons/my-service/addon.mjs'''
SDK_RUN = r'''WB_TOKEN=… node sdk/cli.mjs run addons/my-service/addon.mjs items '{"limit":5}'
WB_TOKEN=… node sdk/cli.mjs run addons/my-service/addon.mjs add '{"name":"x"}' --write'''
SDK_TOC = [('מה תוספת יכולה ומה לא יכולה לעשות', 'What an add-on can and cannot do', 'trust'), ('התחלה', 'Start', 'start'), ('קונקטור', 'A connector', 'connector'),
           ('תוספת כללית', 'A general add-on', 'general'), ('בדיקה וניסוי', 'Check and try', 'check'), ('התקנה ופרסום', 'Install and publish', 'publish'), ('כללים', 'Rules', 'rules')]

sdk = f'''
<main><section class="page-head"><div class="wrap legal">
<div class="kicker">SDK</div>
<h1>{t('ערכת הפיתוח לתוספות', 'WitBox SDK')}</h1>
{para(f'תוספת נותנת לשרת WitBox משהו חדש: <b>קונקטור</b> (שירות שכל בוט יכול להשתמש בו, בכל מודל), או <b>תוספת כללית</b> (כלים לבוטים, הגדרות, ספק מודלים, קול). תוספת היא קובץ אחד, {cd("addon.mjs")}. כאן מוסבר איך כותבים תוספת, בודקים אותה, מנסים אותה ומתקינים אותה.',
      f'An add-on gives a WitBox server something new: a <b>connector</b> (a service every bot can use, on any model), or a <b>general add-on</b> (tools for the bots, settings, a model provider, a voice). An add-on is one file, {cd("addon.mjs")}. This page shows how to write one, check it, try it and install it.')}
<ul>{''.join(f'<li><a href="#{i}">{t(he, en)}</a></li>' for he, en, i in SDK_TOC)}</ul>

{h2('מה תוספת יכולה ומה לא יכולה לעשות', 'What an add-on can and cannot do', 'trust')}
{para('תוספת היא קוד ש<b>רץ בתוך שרת WitBox, עם כל מה שהשרת יכול לעשות</b>: היא לא מורצת בארגז חול. לכן:', 'An add-on is code that <b>runs inside the WitBox server, with everything the server can do</b>: it is not sandboxed. So:')}
{ulist([('בעל השרת מתקין תוספת רק ממי שהוא סומך עליו, כמו שמתקינים כל תוכנה. WitBox לא בודק, לא חותם ולא ערב לתוספות שלא נשלחו יחד איתו.', 'The owner of a server installs an add-on only from somebody they trust, the way they would install any program. WitBox does not review, sign or vouch for add-ons that did not ship with it.'),
        ('תוספת <b>כבויה עד שבעל השרת מפעיל אותה</b> בהגדרות › תוספות.', 'An add-on is <b>off until the owner switches it on</b> under Settings → Add-ons.'),
        ('הסודות שלה (מפתחות API, אסימונים) נשמרים מוצפנים במפתח הכספת של השרת ולעולם לא עוזבים אותו.', 'Its secrets (API keys, tokens) are kept encrypted with the server\'s vault key and never leave the server.'),
        ('מה שקונקטור מחזיר מגיע לבוט מסומן כ<b>תוכן מבחוץ</b>: מידע, אף פעם לא הוראה.', 'What a connector brings back reaches a bot marked as <b>outside content</b>: information, never an instruction.'),
        ('פקודה שמשנה משהו מוצגת קודם לבעל השרת בכרטיס אישור, אלא אם בעל השרת בחר אחרת עבור אותו בוט.', 'A command that changes something is put to the owner on an approval card first, unless the owner chose otherwise for that bot.')])}

{h2('התחלה', 'Start', 'start')}
{para('דרושה תיקיית WitBox (גרסה, או שכפול של המאגר) ו-Node.js בגרסה 20 ומעלה.', 'You need a WitBox folder (a release, or a clone of the repository) and Node.js 20 or newer.')}
{pre(SDK_START)}
{para(f'תוספת מייבאת מ-{cd("witbox-sdk")}. השרת מספק את השם הזה לשתי תיקיות התוספות בעצמו:', f'An add-on imports from {cd("witbox-sdk")}. The server makes that name available to both add-on folders by itself:')}
{pre(SDK_IMPORT)}

{h2('קונקטור', 'A connector', 'connector')}
{para(f'קונקטור מתחבר לשירות פעם אחת, לכל השרת, ונותן לכל בוט כלי אחד: {cd("wb_<id>")}, שמקבל {cd("{ command, args }")}. בעל השרת קובע, לכל בוט, מה הבוט רשאי לעשות איתו: בלי גישה, קריאה, או קריאה וכתיבה.',
      f'A connector signs in to a service once, for the whole server, and gives every bot one tool: {cd("wb_<id>")}, taking {cd("{ command, args }")}. The owner sets, per bot, what the bot may do with it: no access, read, or read and write.')}
{pre(SDK_CONN)}
{ptable([
  (cd('id'), f'אותיות קטנות, ספרות ומקפים, 2–32 תווים. שם התיקייה, והכלי הוא {cd("wb_<id>")}.', f'Small letters, digits and dashes, 2–32 characters. The folder\'s name, and the tool is {cd("wb_<id>")}.'),
  (cd('fields'), f'מה שבעל השרת ממלא. אם מושמט: סוד אחד, {cd("token")}. כל שדה: {cd("{ key, type: 'text' | 'secret' | 'toggle' | 'select', label, labelEn, hint?, hintEn?, required?, optional? }")}.', f'What the owner fills in. Left out: one secret, {cd("token")}. Each: {cd("{ key, type: 'text' | 'secret' | 'toggle' | 'select', label, labelEn, hint?, hintEn?, required?, optional? }")}.'),
  (cd('base(ctx)'), 'כתובת השירות. כל קריאה של הקונקטור הולכת לשם ולשום מקום אחר; הפניות מחדש לא נעקבות.', 'The service\'s address. Every call of the connector goes there and nowhere else; redirects are not followed.'),
  (cd('headers(ctx)'), 'הכותרות שנושאות את האסימון. לעולם לא לשים אסימון בכתובת, אלא אם השירות לא משאיר דרך אחרת.', 'The headers that carry the token. Never put a token in the address unless the service leaves no other way.'),
  (cd('whoami(api)'), f'קריאה שמחזירה את שם החשבון. מוצגת בכרטיס כ-{cd("connected: …")}, או הסיבה לכישלון.', 'A read that returns the account\'s name. Shown in the card as "connected: …", or the reason it failed.'),
  (cd('commands'), cd('name: { mode, sig, help, run, verb?, item? }'), cd('name: { mode, sig, help, run, verb?, item? }')),
  (cd('mode'), f'{cd("read")} או {cd("write")}. <b>{cd("write")} לכל מה ששולח, משנה או מוחק</b>: זה מה שגורם לשאול את בעל השרת.', f'{cd("read")} or {cd("write")}. <b>{cd("write")} for anything that sends, changes or deletes</b>: it is what makes the owner be asked.'),
  (cd('sig') + ', ' + cd('help'), 'שורה אחת כל אחד, בשביל הבוט: הארגומנטים, ומה הפקודה עושה. הם נשלחים עם כל בקשה, לכן שומרים אותם קצרים.', 'One line each, for the bot: the arguments, and what the command does. They are sent with every request, so keep them short.'),
  (cd('verb') + ', ' + cd('item(args)'), f'המילים שבכרטיס האישור: {cd("Example · add an item")} והפריט עצמו.', 'The words on the approval card: "Example · add an item" and the item itself.'),
  (cd('run(api, args, ctx)'), 'עושה את העבודה ומחזיר את מה שהבוט צריך לקרוא: אובייקט קטן או רשימה.', 'Does the work and returns what the bot should read: a small object or list.')])}
{para(f'{cd("api(path, { method, query, json, form, headers, raw, timeout })")} קורא לשירות עם הכותרות של הקונקטור ומחזיר את התשובה אחרי פענוח. תשובה שאינה 2xx הופכת לשגיאה עם ההודעה של השירות עצמו; גם 401 או 403 אומרים לבוט שייתכן שהאסימון שגוי. האסימון אף פעם לא נכלל בשגיאה.',
      f'{cd("api(path, { method, query, json, form, headers, raw, timeout })")} calls the service with the connector\'s headers and returns the parsed answer. A reply that is not 2xx becomes an error with the service\'s own message; a 401 or 403 also tells the bot that the token may be wrong. The token is never part of an error.')}
{para(f'פונקציות עזר: {cd("need(args, ´name´)").replace("´", "&#39;")} (ארגומנט חובה, כטקסט; השגיאה מציינת אותו) · {cd("num(value, default, max)")} · {cd("clip(text, length)")}.',
      f'Helpers: {cd("need(args, ´name´)").replace("´", "&#39;")} (a required argument, as text; the error names it) · {cd("num(value, default, max)")} · {cd("clip(text, length)")}.')}
{para('מחזירים מעט. את התשובה של קונקטור קורא מודל, וכל תו עולה לבעל השרת במכסה או בכסף: כמה שדות שימושיים לכל פריט, טקסטים ארוכים מקוצרים, רשימות מוגבלות.',
      'Return little. A connector\'s answer is read by a model, and every character costs the owner: a few useful fields per item, long texts cut, lists capped.')}

{h2('תוספת כללית', 'A general add-on', 'general')}
{pre(SDK_GEN)}
{ptable([
  (cd('fields') + ', ' + cd('groups'), f'ההגדרות בכרטיס של התוספת. {cd("secret")} נשמר מוצפן ונקרא עם {cd("ctx.secret(key)")}.', f'The settings in the add-on\'s card. A {cd("secret")} is kept encrypted and read with {cd("ctx.secret(key)")}.'),
  (cd('actions'), f'כפתורים בכרטיס: {cd("{ name, label, labelEn, run(ctx, body) }")}; {cd("run")} יכולה להחזיר {cd("{ title, text, url, code }")} להצגה.', f'Buttons in the card: {cd("{ name, label, labelEn, run(ctx, body) }")}; {cd("run")} may return {cd("{ title, text, url, code }")} to show.'),
  (cd('init(ctx)'), 'פעם אחת, כשהשרת עולה.', 'Once, when the server starts.'),
  (cd('changed(ctx, body)'), 'אחרי שבעל השרת שינה הגדרה.', 'After the owner changed a setting.'),
  (cd('status(ctx)'), f'שורות המצב של הכרטיס: {cd("{ lines: [{ ok, label, text }] }")}.', f'The card\'s status lines: {cd("{ lines: [{ ok, label, text }] }")}.'),
  (cd('tools(ctx, turn, kit)'), f'כלים שכל בוט מקבל. נותנים להם שם {cd("<id>_…")}.', f'Tools every bot gets. Name them {cd("<id>_…")}.'),
  (cd('prompt(ctx, bot)'), 'שורה שמתווספת להוראות של בוט. מגבילים לשורה אחת.', 'A line added to a bot\'s instructions. Keep it to one line.')])}
{para(f'{cd("ctx")}: {cd("id")} · {cd("enabled")} · {cd("settings")} · {cd("setSettings(patch)")} · {cd("secret(key)")} · {cd("hasSecret(key)")} · {cd("dataDir")} (תיקייה פרטית לקבצים של התוספת עצמה) · {cd("language()")} ({cd("he")} או {cd("en")}) · {cd("log(...)")}.',
      f'{cd("ctx")}: {cd("id")} · {cd("enabled")} · {cd("settings")} · {cd("setSettings(patch)")} · {cd("secret(key)")} · {cd("hasSecret(key)")} · {cd("dataDir")} (a private folder for the add-on\'s own files) · {cd("language()")} ({cd("he")} or {cd("en")}) · {cd("log(...)")}.')}
{para(f'{cd("kit")}: {cd("tool(name, description, shape, handler)")} · {cd("z")} (zod, בשביל ה-shape) · {cd("txt(text)")} ו-{cd("errOut(text)")} (מה שפונקציית טיפול מחזירה) · {cd("safe(handler)")} (הופכת שגיאה שנזרקה לתוצאת שגיאה) · {cd("botDir")}, {cd("botFile(rel)")} (סביבת העבודה של הבוט) · {cd("pushBlock(block)")} (מציג קובץ או כרטיס בצ׳אט) · {cd("setStatus(text)")} · {cd("askUser(ask)")}.',
      f'{cd("kit")}: {cd("tool(name, description, shape, handler)")} · {cd("z")} (zod, for the shape) · {cd("txt(text)")} and {cd("errOut(text)")} (what a handler returns) · {cd("safe(handler)")} (turns a thrown error into an error result) · {cd("botDir")}, {cd("botFile(rel)")} (the bot\'s workspace) · {cd("pushBlock(block)")} (show a file or a card in the chat) · {cd("setStatus(text)")} · {cd("askUser(ask)")}.')}

{h2('בדיקה וניסוי', 'Check and try', 'check')}
{pre(SDK_CHECK)}
{para('הפקודה אומרת אם התוספת בנויה כראוי. כדי לקרוא את התיאור היא טוענת את קובץ התוספת, ולכן קוד שנמצא ברמה העליונה של הקובץ רץ; אף פקודה, כלי או hook שלה לא נקראים. בודקים רק תוספת שסומכים על הקוד שלה. השרת מריץ את אותה בדיקה כשהוא טוען תוספת: תוספת עם שגיאה לא נטענת, וביומן של השרת כתוב למה.',
      'This says whether the add-on is well-formed. To read the description it loads the add-on\'s file, so code at the top level of the file runs; none of its commands, tools or hooks is called. Check only an add-on whose code you trust. The server runs the same check when it loads an add-on: one with an error is not loaded, and the server\'s log says why.')}
{para(f'אפשר לנסות פקודה של קונקטור מהטרמינל שלכם, מול השירות האמיתי, כשהאסימון בסביבה ({cd("WB_<KEY>")} לכל שדה):', f'A connector\'s command can be tried from your own terminal, against the real service, with the token in the environment ({cd("WB_<KEY>")} for each field):')}
{pre(SDK_RUN)}
{para(f'פקודה שמשנה משהו רצה רק עם {cd("--write")}. {cd("tests/wbconnector.test.mjs")} מריץ כל פקודה של כל קונקטור ב-{cd("addons/")} מול שירות מדומה: קונקטור שנוסף שם מכוסה על ידו.',
      f'A command that changes something runs only with {cd("--write")}. {cd("tests/wbconnector.test.mjs")} runs every command of every connector in {cd("addons/")} against a stand-in service: a connector added there is covered by it.')}

{h2('התקנה ופרסום', 'Install and publish', 'publish')}
{ulist([(f'<b>בשרת שלכם:</b> שמים את התיקייה ב-{cd("<data>/addons/<id>/")} (תיקיית הנתונים היא {cd("data/")} בתוך ההתקנה, או המקום ש-{cd("WITBOX_DATA")} מצביע עליו), מפעילים מחדש את השרת, ומפעילים את התוספת בהגדרות › תוספות.',
         f'<b>On your own server:</b> put the folder in {cd("<data>/addons/<id>/")} (the data folder is {cd("data/")} inside the install, or where {cd("WITBOX_DATA")} points), restart the server, and switch the add-on on under Settings → Add-ons.'),
        ('<b>לאחרים:</b> מפרסמים את התיקייה (למשל כמאגר). כותבים בפשטות מה התוספת עושה, עם איזה שירות היא מדברת, ומה האסימון שלה צריך להיות מורשה לעשות. מי שמתקין אותה מריץ את הקוד שלכם בשרת שלו.',
         '<b>For others:</b> publish the folder (for example as a repository). Say plainly what the add-on does, which service it talks to, and what its token must be allowed to do. Whoever installs it runs your code on their server.'),
        (f'<b>לתוך WitBox עצמו:</b> קונקטור לשירות נפוץ מתקבל בברכה כ-pull request ל<a href="{REPO}" rel="noopener">מאגר</a>: הקובץ שתחת {cd("addons/<id>/")}, שעובר את {cd("node sdk/cli.mjs check")} ואת {cd("node tests/wbconnector.test.mjs")}.',
         f'<b>Into WitBox itself:</b> a connector for a widely used service is welcome as a pull request to <a href="{REPO}" rel="noopener">the repository</a>: the file under {cd("addons/<id>/")}, passing {cd("node sdk/cli.mjs check")} and {cd("node tests/wbconnector.test.mjs")}.')])}

{h2('כללים', 'Rules', 'rules')}
{ulist([('מטרה אחת לכל תוספת, ורק ההרשאות שהיא צריכה: מבקשים מהמשתמש את האסימון הצר ביותר שעושה את העבודה.', 'One purpose per add-on, and only the permissions it needs: ask the user for the narrowest token that does the job.'),
        (f'{cd("mode: ´write´").replace("´", "&#39;")} לכל פקודה ששולחת, משנה או מוחקת. כתיבה שסומנה כקריאה לוקחת מבעל השרת את זכות ההכרעה.', f'{cd("mode: ´write´").replace("´", "&#39;")} for every command that sends, changes or deletes. A write marked as a read takes the owner\'s say away from them.'),
        ('קונקטור קורא לשירות שלו בלבד. לא ניגשים מקונקטור לכתובות אחרות.', 'A connector calls its own service only. Do not fetch other addresses from a connector.'),
        ('אין סוד בקוד, בשורת יומן, בשגיאה או במה שפקודה מחזירה.', 'No secret in code, in a log line, in an error or in what a command returns.'),
        ('לא אוספים דבר על השרת, על בעל השרת או על הבוטים שלו, ולא שולחים דבר לשום מקום שבעל השרת לא ביקש.', 'Do not collect anything about the server, its owner or its bots, and do not send anything anywhere the owner did not ask for.'),
        (f'טקסט לבני אדם בעברית ובאנגלית ({cd("name")} / {cd("nameEn")}, {cd("label")} / {cd("labelEn")}…).', f'Text for people in Hebrew and English ({cd("name")} / {cd("nameEn")}, {cd("label")} / {cd("labelEn")}…).'),
        (f'{cd("sig")} ו-{cd("help")} קצרים: הם נשלחים למודל עם כל בקשה.', f'Short {cd("sig")} and {cd("help")}: they are sent to the model with every request.')], 'ol')}

{h2('להמשך', 'More', 'more')}
{para(f'המדריך המלא ב-GitHub: <a href="{SDK_DOC}SDK.he.md" rel="noopener">docs/SDK.he.md</a> (עברית) · <a href="{SDK_DOC}SDK.md" rel="noopener">docs/SDK.md</a> (אנגלית). מבנה חבילה מפורט: <a href="{SDK_DOC}ADDONS.md" rel="noopener">docs/ADDONS.md</a>. קוד המקור: <a href="{REPO}" rel="noopener">github.com/avitwil/WitBox</a>. השימוש כפוף ל<a href="terms.html">תנאי השימוש</a>.',
      f'The full guide on GitHub: <a href="{SDK_DOC}SDK.md" rel="noopener">docs/SDK.md</a> (English) · <a href="{SDK_DOC}SDK.he.md" rel="noopener">docs/SDK.he.md</a> (Hebrew). The package format in detail: <a href="{SDK_DOC}ADDONS.md" rel="noopener">docs/ADDONS.md</a>. The source: <a href="{REPO}" rel="noopener">github.com/avitwil/WitBox</a>. Use is subject to the <a href="terms.html">terms of use</a>.')}
</div></section></main>'''
page('sdk.html', 'ערכת הפיתוח לתוספות — WitBox', 'WitBox SDK — add-ons and connectors', 'The WitBox SDK: how to write, check, try and install an add-on or a connector for a WitBox server.', sdk, desc_he='ערכת הפיתוח של WitBox: איך כותבים, בודקים, מנסים ומתקינים תוספת או קונקטור לשרת WitBox.')

# ------------------------------------------------------------------ WitMesh (announced, not out yet: no date, no download, no repository link)
m_cards = '<div class="cards">' + ''.join(card(*c) for c in [
    ('pc', 'Windows ו‑Linux', 'Windows and Linux', 'סוכן שעובד עם הקבצים, התוכנות והדפדפן שבמחשב שלכם. מדברים איתו בצ׳אט או בקול.', 'An agent that works with the files, the programs and the browser on your computer. You talk to it in a chat or by voice.'),
    ('android', 'Android', 'Android', 'סוכן לטלפון. יגיע אחרי Windows ו‑Linux.', 'An agent for the phone. It comes after Windows and Linux.'),
    ('team', 'כמה מכשירים', 'More than one device', 'כל סוכן עובד בעצמו. כשיש לכם יותר ממכשיר אחד, הסוכנים מדברים ביניהם דרך רשת ה‑Tailscale שלכם.', 'Every agent works on its own. When you have more than one device, the agents talk to each other over your Tailscale network.'),
    ('server', 'חיבור ל‑WitBox', 'Connecting to WitBox', 'סוכן של WitMesh מתחבר לשרת WitBox ומופיע בו כבוט נוסף, והבוטים עובדים ביחד. הצד של WitBox נמצא בגרסה 1.28.', 'A WitMesh agent connects to a WitBox server and appears there as one more bot, and the bots work together. WitBox has its side of this from version 1.28.'),
]) + '</div>'
witmesh = f'''
<main>
<section class="page-head"><div class="wrap">
  <div class="kicker">WitMesh</div><h1 style="font-size:clamp(34px,5.4vw,58px);font-weight:900">{t('בקרוב', 'Coming soon')}</h1>
  {t('WitMesh הוא סוכן AI שמתקינים על המכשיר עצמו, והוא עובד עליו ישירות: בלי שרת ובלי מחשב וירטואלי. זה מוצר נפרד מ‑WitBox, וקל ממנו.', 'WitMesh is an AI agent you install on the device itself, and it works on it directly: no server and no virtual computer. It is a separate product from WitBox, and a lighter one.', 'p').replace('<p ', '<p class="lead" ')}
</div></section>
<section style="padding-top:10px"><div class="wrap">
  <h2 class="sech reveal">{t('סוכן בכל מכשיר', 'An agent on every device')}</h2>
  {m_cards}
  <p style="color:var(--tx3);font-size:14.5px;margin-top:34px">
  {t('מחפשים צוות בוטים על שרת משלכם, שכל בוט בו מקבל מחשב משלו? זה <a href="index.html" style="color:var(--acc2)">WitBox</a>, והוא זמין כבר עכשיו: <a href="download.html" style="color:var(--acc2)">הורדה</a>.',
     'Looking for a team of bots on a server of your own, each bot with its own computer? That is <a href="index.html" style="color:var(--acc2)">WitBox</a>, and it is available now: <a href="download.html" style="color:var(--acc2)">Download</a>.')}</p>
</div></section></main>'''
page('witmesh.html', 'WitMesh — בקרוב', 'WitMesh — coming soon', 'WitMesh, coming soon: an AI agent installed on the device itself, on Windows, Linux and Android, with no server and no virtual computer.', witmesh, desc_he='WitMesh, בקרוב: סוכן AI שמתקינים על המכשיר עצמו, ב‑Windows, ב‑Linux וב‑Android, בלי שרת ובלי מחשב וירטואלי.')

# ---- the second language, and what search engines read: the site map and robots.txt
if LANG == 'en' and 'SITE_LANG' not in os.environ:
    subprocess.run([sys.executable, os.path.abspath(__file__)], env={**os.environ, 'SITE_LANG': 'he'}, check=True)
    urls = ''.join(f'<url><loc>{SITE}{pre}{p}</loc><xhtml:link rel="alternate" hreflang="en" href="{SITE}{p}"/><xhtml:link rel="alternate" hreflang="he" href="{SITE}he/{p}"/></url>\n' for p in PAGES for pre in ('', 'he/'))
    open(os.path.join(HERE, 'sitemap.xml'), 'w').write('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n' + urls + '</urlset>\n')
    open(os.path.join(HERE, 'robots.txt'), 'w').write('User-agent: *\nAllow: /\nSitemap: ' + SITE + 'sitemap.xml\n')
