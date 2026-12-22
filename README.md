<p align="center">
  <img src="assets/logo.jpg" alt="WitBox — by Avi Twil" width="300">
</p>

<h1 align="center">WitBox</h1>
<p align="center"><b>Your own team of AI bots, on your own server.</b></p>
<p align="center">
  Every bot has a role, a computer of its own and a memory that improves over time.<br>
  Runs on Claude Code, ChatGPT, Grok Build, an API key or a local model. Private: reachable only over your Tailscale network.
</p>
<p align="center">
  <a href="https://witbox.avitwil.io">Website</a> ·
  <a href="https://www.youtube.com/@witboxapp">YouTube</a> ·
  <a href="https://witbox.avitwil.io/download.html">Install</a> ·
  <a href="https://witbox.avitwil.io/mobile.html">Mobile</a> ·
  <a href="https://witbox.avitwil.io/watch.html">Watch</a> ·
  <a href="https://witbox.avitwil.io/sdk.html">SDK</a> ·
  <a href="docs/INSTALL.md">Docs</a> ·
  <a href="CHANGELOG.md">What's new</a> ·
  <a href="README.he.md">עברית</a>
</p>

<p align="center">
  <a href="https://github.com/avitwil/WitBox/releases/latest"><img src="https://img.shields.io/github/v/release/avitwil/WitBox?label=release&color=d97757" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2ea44f" alt="MIT licence"></a>
  <a href="https://github.com/avitwil/WitBox/stargazers"><img src="https://img.shields.io/github/stars/avitwil/WitBox?style=flat&color=e5b454" alt="Stars"></a>
  <a href="https://github.com/avitwil/WitBox/commits/main"><img src="https://img.shields.io/github/last-commit/avitwil/WitBox?color=6fa8dc" alt="Last commit"></a>
</p>

<p align="center">
  <a href="https://witbox.avitwil.io/img/promo-en.mp4"><img src="docs/screenshots/en/promo.gif" alt="WitBox in under a minute: a request from the watch, a bot with its own Linux desktop, a shared desktop, a visual answer on the phone and an approval card" width="820"></a><br>
  <sub>▶ <a href="https://witbox.avitwil.io/img/promo-en.mp4">Watch WitBox in under a minute (video, with sound)</a> · <a href="https://witbox.avitwil.io">on the website</a> · <a href="https://www.youtube.com/@witboxapp">more videos on YouTube</a></sub>
</p>

## What is WitBox?

WitBox is a personal team of AI bots that runs on your own server. Every bot has a role, a computer of its own and a
memory that improves over time, and it keeps working while you are away.

You talk to them like in a messaging app, they work on real computers, run on schedules, learn how you like things done, and show
you what matters on a dashboard. Under the hood every bot is an agent running on **a model provider you connect
yourself**: a subscription you already have (Claude through the official Claude Agent SDK; ChatGPT, Grok or Google
through each vendor's own command-line app), an API key of any provider (billed per use by that provider), or a
local model on your own machine. Claude is one option, not a requirement. WitBox itself is free and bills nothing.

- **A team, not a single bot.** A main bot that delegates, and specialists for mail, research, code, money… as many as you want.
- **On its computer, or on yours.** Every bot has a Linux desktop of its own, and with **WitBox Live** it can also work on the computer you are sitting at.
- **Your server, your data.** Chats, files, memory and passwords stay on your machine. There is no WitBox cloud.
- **Private by design.** The server opens no port to your local network or to the internet. It is reachable **only over your own [Tailscale](https://tailscale.com) network**.

> **WitBox is built to be installed on a Tailscale network.** Tailscale (free for personal use) connects your own
> devices into a private network. WitBox publishes itself only inside that network and only to *your* identity — it is
> never exposed to the internet. Every device you want to use WitBox from (phone, laptop) needs Tailscale installed and
> signed in to the same account.

## WitBox Live: the bot works on your own computer

<p align="center">
  <a href="https://witbox.avitwil.io/img/live-en.mp4"><img src="docs/screenshots/en/live.gif" alt="WitBox Live: the Control my computer button, the confirmation, and the bot filling a form on the owner's own computer" width="820"></a><br>
  <sub>▶ <a href="https://witbox.avitwil.io/img/live-en.mp4">Watch WitBox Live (video)</a></sub>
</p>

Every bot's chat has a **Control my computer** button. Press it and confirm, and the bot works on the computer you are
sitting at: it opens programs, clicks, drags, types and fills forms while you watch. You talk to it or type, and you can
stop it at any moment. The screen is read on your computer and only text goes to the model. Windows and Linux (X11).
More in [Everything in detail](#everything-in-detail).

## Features

<table>
<tr>
<td width="50%" valign="top">

### A team, not a single bot

A main bot that delegates, and specialists for mail, research, code and money. They work on schedules and report on one dashboard.

<img src="docs/screenshots/en/dashboard.jpg" alt="A team, not a single bot" width="100%">

</td>
<td width="50%" valign="top">

### A computer for every bot

Each bot has its own Linux desktop and browser. Watch it live, and take over the mouse for a login or a CAPTCHA.

<img src="docs/screenshots/en/computer.jpg" alt="A computer for every bot" width="100%">

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Answers with an interface

Tables, charts, forms and buttons, drawn natively in the chat, on the dashboard, on the phone and on the watch.

<img src="docs/screenshots/en/ui.jpg" alt="Answers with an interface" width="100%">

</td>
<td width="50%" valign="top">

### A memory that improves

A shared Brain of plain Markdown notes: preferences, people, projects. Repeated work becomes a skill.

<img src="docs/screenshots/en/brain.jpg" alt="A memory that improves" width="100%">

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Routines

Put a bot on a schedule, or let an email wake it. A coded pre-check keeps routine runs cheap.

<img src="docs/screenshots/en/routines.jpg" alt="Routines" width="100%">

</td>
<td width="50%" valign="top">

### The model you choose

A subscription you already have, an API key or a local model, per bot or picked automatically. With several subscriptions, when one runs out of quota the work moves to the next.

<img src="docs/screenshots/en/models.jpg" alt="The model you choose" width="100%">

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Phone, widgets and watch

Android app with home-screen widgets, and a Wear OS app with a hands-free conversation and tiles.

<img src="docs/screenshots/en/watch-tiles.jpg" alt="Phone, widgets and watch" width="100%">

</td>
<td width="50%" valign="top">

### Every device in one place

See every device that reaches WitBox and disconnect any of them with one tap.

<img src="docs/screenshots/en/devices.jpg" alt="Every device in one place" width="100%">

</td>
</tr>
</table>

## Quick start

One line, on a Linux machine that stays on (8 GB of RAM; 16 GB with the bots' virtual machine):

```bash
curl -fsSL https://witbox.avitwil.io/install.sh -o install.sh && bash install.sh
```

On a server with Docker (for example a VPS), with this repository's [`docker-compose.yml`](docker-compose.yml):

```bash
SETUP_CODE='choose-a-long-code' docker compose up -d     # then open http://<server address>:8080
```

The installer asks what to install and where, then prints a link to the setup wizard. You can
[read the script](https://witbox.avitwil.io/install.sh) first, and check any release file against
[SHA256SUMS](https://github.com/avitwil/WitBox/releases/latest/download/SHA256SUMS) and its signature,
`SHA256SUMS.sig` ([how](docs/INSTALL.md#one-line-in-a-terminal)). Windows, the graphical installer and
every other route are under [Install](#install); phone and watch under [The apps](#the-apps).

## Everything in detail

<details>
<summary><b>A proactive team of bots</b></summary>

Bots don't just wait for a prompt. Give a bot a routine ("every morning at 7:30", "every 10 minutes", "when new mail
arrives") and it works in the background, notifies your phone when something matters, and puts **suggestions** on your
dashboard — *"Your car insurance ends this month. Compare insurers?"* — one tap starts the work.

![Chat with the main bot](docs/screenshots/en/chat.jpg)

</details>

<details>
<summary><b>A personal computer for every bot</b></summary>

Every bot gets its own desktop (Ubuntu + XFCE, with Chrome, Firefox, LibreOffice and a terminal) on your server. Where
the machine can run a virtual machine, all bots share one, each with its own Linux user; where it cannot (most cloud
VPS plans), each bot gets a small container of its own instead (experimental; weaker isolation than a virtual
machine). A server can also run with no computer at all: the bots then chat, remember, run routines and use
connectors, but do not browse or run programs. Bots browse, click, type, run code and handle files like a person
would — all in parallel. You can watch any desktop live, **take over** the mouse and keyboard for a login or a
CAPTCHA, or **teach a task** by demonstrating it once.

![A bot's own computer, live](docs/screenshots/en/computer.jpg)

</details>

<details>
<summary><b>Work alongside your bot</b></summary>

The bots' desktop looks and behaves like a modern PC, and it is built for two — the bot and you.

- **Taskbar and start menu** — pinned apps and open windows at the bottom, a start button with every installed app and
  type-to-search, sharp at 1920×1200.
- **Light and dark** — a moon button switches the mode; in dark mode the WitBox logo is the wallpaper. Taskbar and
  window frames have a translucent glass look.
- **A chat sidebar inside the desktop** — an orange tab on the right edge opens the conversation with the bot, in the
  same design as the app. Open windows shrink beside it.
- **Shared control** — your mouse and keyboard work on the desktop while the bot keeps working; write to it from the
  sidebar or talk to it by voice. *Take over* still pauses the bot until you hand control back.
- **Hebrew built in** — English and Hebrew keyboard (Alt+Shift), a language indicator, and Hebrew typed on your own
  device arrives as written, on phones too.

![The bot's desktop in dark mode, with the chat sidebar](docs/screenshots/en/desktop.jpg)

</details>

<details>
<summary><b>My computer</b></summary>

"My computer" is a desktop for you, inside the bots' computer, opened from every WitBox app: the standard Ubuntu
(GNOME) desktop on the virtual machine, or the same desktop as the bots' with containers. It fills the screen and
follows its size and rotation; on a phone or tablet it has touch gestures and a key bar. It is yours alone — the bots
cannot see your files (unless you give one administrator rights on the virtual machine) and it cannot see theirs — and you can share one folder with the bots you choose, closed again
with one switch. Leaving asks whether to close it now or let it sleep for a while. An optional smooth mode shares the
server's graphics card with your desktop only and streams it as H.264 video.

![My computer: the Ubuntu desktop opened inside WitBox](docs/screenshots/en/mypc.jpg)

![The My computer settings screen](docs/screenshots/en/mypc-settings.jpg)

</details>

<details>
<summary><b>WitBox Live — the bot works on your own computer</b></summary>

<p align="center">
  <a href="https://witbox.avitwil.io/img/live-en.mp4"><img src="docs/screenshots/en/live.gif" alt="WitBox Live in action" width="100%"></a><br>
  <sub>▶ <a href="https://witbox.avitwil.io/img/live-en.mp4">Watch the video</a></sub>
</p>

Every bot's chat has a **Control my computer** button. Press it and confirm, and the bot works on the computer you are
sitting at: it opens programs, clicks, types and fills forms while you watch. A small bar at the top of the screen shows
what it is doing and takes the next task.

- **Talk or type** — say the task or type it in the bar. Speech is recognised by WitBox's own dictation when WitBox is
  open on that computer, and by a local recogniser otherwise.
- **The screen stays on your computer** — the tool reads the screen there, into a text map (the system's accessibility
  information, with local text recognition as the fallback). Only that text goes to the model. No picture or video of
  your screen is stored or sent.
- **You stay in charge** — nothing starts until you confirm, every time. The ✕ on the bar, the Stop button, or moving
  the mouse stops the bot at once.
- **Any model you connected** — a fast one is chosen by default; the bar's settings change it.
- **Voice control in shared control** — while you share control of a bot's own computer, the **Voice control** button
  lets you say what the bot should do there. "Stop" stops it.

The tool, WitBox Live, runs on Windows and on Linux (X11). The first press of the button offers the download, and the
tool connects only to your own server. Its source is in [`live/`](live/).

</details>

<details>
<summary><b>Continuous learning — the Brain</b></summary>

WitBox learns you over time: after conversations, a learning loop files what it found out —
your preferences, people, projects, corrections — into a shared **Brain**, and turns repeated work into reusable
**skills**. The Brain is a plain [Obsidian](https://obsidian.md)-compatible folder of Markdown notes on your disk: read
it, edit it, sync it. Every bot gets better the more you use the team.

Each bot also has a **live memory**. With every message a small, fast memory bot works out what the message is about,
looks it up in the Brain and hands the bot what is relevant right now — before it answers, or while it works. What the
Brain does not hold it looks for in the history of past conversations, loads it into the bot's memory on the spot, and
files it in the Brain so it is never missing again. A 🧠 chip under an answer shows what was remembered. It runs on
the models you connected (you choose which one does the memory work): no outside memory service, no database, no
embeddings to host.

![The shared Brain](docs/screenshots/en/brain.jpg)

</details>

<details>
<summary><b>A dashboard your bots build for you</b></summary>

The app opens on a full-screen dashboard. Ask in plain words — *"add a weather widget"*, *"show my team's last
result"*, *"summarise today's important mail"* — and a bot builds the widget and keeps it up to date. Widgets are
small live apps; suggestion cards turn what the bots noticed into one-tap actions.

</details>

<details>
<summary><b>Visual answers</b></summary>

A bot does not have to answer in paragraphs. When the answer is numbers, a comparison, a plan, a schedule or a choice,
it draws it: cards, key figures with trends, charts, tables, timelines, checklists, forms and buttons — right inside
the chat, while it is still writing.

![Visual answers](docs/screenshots/en/ui.jpg)

- **More than fifty building blocks** — from a single big number to weather, flight, product, recipe and event cards,
  sortable tables, tabs, sliders and forms.
- **Interactive** — tap a button or pick an option and the bot carries on from there; fill a form and it is sent as
  one message.
- **Built in, and cheap** — bots write a few short lines in WitBox's own compact language
  ([WitUI](docs/WITUI.md)) instead of HTML, so a visual answer costs a fraction of the tokens, always matches the app
  (dark and light, Hebrew and English), and runs no code.
- **Everywhere** — the same blocks make dashboard widgets, stay tappable on the Android home screen, and shrink to a
  few native cards on the watch.

</details>

<details>
<summary><b>Home-screen widgets and a smartwatch</b></summary>

Your team is within reach without opening the app. On Android there are three home-screen widgets, and Wear OS
watches get an app of their own.

- **Dashboard widget** — a greeting and the date, the bots with a status dot and unread marks, and the suggestions
  the bots are waiting for you to decide on. It updates by itself when something changes.
- **Talk widget** — pick a bot from the chips at the top, tap the microphone and speak, or write. The answer appears
  in a small sheet over the home screen and is read aloud, and the conversation is kept in the bot's normal chat.
- **A widget from a bot** — any widget a bot built on the dashboard can also sit on the home screen. Ask in words —
  *"put today's tasks on my phone's home screen"* — and the bot builds it and keeps it up to date.
- **Smartwatch (Wear OS)** — open WitBox on the watch, pick a bot and tap the microphone: the watch listens inside
  WitBox, sends the question, reads the answer aloud and listens again, for a hands-free conversation. The speaker
  button sets the volume (crown, bezel or on-screen buttons). A bot that has permission can act on the phone meanwhile.
- **Watch tiles** — one tile for the dashboard (the WitBox mark, the time and the date on top, your elements
  under them; a tap opens the whole list, which scrolls) and one tile per bot with its face, state and last message; a tap opens the conversation.
- **Your own elements on the watch** — ask a bot in chat, *"show my next shift on my watch"*, and it keeps a short
  element there (a value and a label, or progress towards a goal) and refreshes it. Every dashboard widget also has a
  short summary for the watch. **Settings → Watch** is where you choose.
- **WitBox watch faces** — four ready styles in six colours, with the WitBox mark, the time and the date in the middle
  and your elements around them. Choose the style, the colour and what each place shows under **Settings → Watch**, or ask a bot: *"change my watch face to the minimal style in blue"*. Sets can be saved by name. On Wear
  OS 6 the watch app installs the face by itself; on any watch the WitBox elements can be placed on other faces.
- **The watch as assistant** — on a watch that allows it, WitBox can be chosen as the digital assistant; calling the
  assistant opens the main bot, listening.
- **A direct connection.** While the watch app is open, the watch talks to your server directly over Tailscale (Wi-Fi
  first, then mobile data). The phone is for installing and the first setup, and stands in only when the direct
  connection cannot reach the server. Tap **Connect the watch** under Settings → Watch in the phone app (or
  **Tailscale connection** in the watch's settings) and sign in to Tailscale once; the watch is then a device of its
  own on your Tailscale network. A watch the phone has not seen before is approved once on the phone.
- **The conversation so far, and notifications.** Choosing a bot shows the conversation from the server (nothing of it
  is kept on the watch). Next to the phone, the phone passes notifications on; away from it, the watch checks every
  15 minutes, with no connection left open in the background.

Add a widget from inside the app (on the dashboard: the pin button; in the menu of a bot or of a widget), or
long-press the home screen → Widgets → WitBox.

![WitBox widgets on an Android home screen](docs/screenshots/en/widgets.jpg)

![The WitBox app for Wear OS watches](docs/screenshots/en/watch.jpg)

![WitBox tiles, volume and conversation on a watch](docs/screenshots/en/watch-tiles.jpg)

![WitBox watch faces](docs/screenshots/en/watch-faces.jpg)

</details>

<details>
<summary><b>The right model for every bot — or automatic</b></summary>

Pin a model and thinking effort to each bot (a fast one for mail triage, the strongest for code), or leave it on
**Auto**: before each request WitBox decides the kind of work (code, design, writing, reasoning, pictures, video,
computer use, research) and how hard it is, and picks the model that is strong enough and best at that kind, from the
models of every connected account (Claude, ChatGPT, Grok, Antigravity and others). A model stronger than the request
needs is chosen only when it is clearly better at that kind of work. Each model has a rating per kind of work: the
scores are read once a week from the public leaderboards of [lmarena.ai](https://lmarena.ai) (a plain read of a public
dataset through Hugging Face's dataset server); a new model's speed is measured once on your server when it first
appears switched on; a model its provider removed is forgotten; a model the leaderboards do not list keeps an estimate
from its family and its provider's description. Settings → Models shows where each number came from, and a number you
set yourself wins. Claude models take part as ticked under "Models allowed in auto mode"; the "Every account" switch
there adds the models of every other account (switch it off to use only the ticked ones). **When a subscription's quota runs out**, automatic mode moves by itself to the next subscription that suits the task, also in the middle of a task, and the chat says which quota ran out, when it resets and who took over. A subscription whose 5-hour quota ran out is used again once it resets; one whose weekly quota ran out gets no work until the week resets; where a subscription has a separate quota per group of models, the other group keeps working. A request that needs mail, a
calendar or another connected account stays with a model that reaches it. The first-run wizard offers Auto only when a
Claude subscription is signed in.

**Not locked to one provider.** In **Settings → Providers** you connect any model provider with an API key (OpenAI,
Anthropic, xAI, Google Gemini, OpenRouter, DeepSeek, Mistral, Groq and more), a local model running on your own
machine (Ollama, LM Studio, or any OpenAI-compatible server), or the Claude subscription as always. Each bot gets its
own provider and model, and a fallback model (per bot, or a general list) can take over when a provider is
overloaded or out of quota. The small background jobs — memory, learning, quick classification, drafts, routine
checks — run on helper models you can choose in the same screen. Keys are stored encrypted on your server and never
shown again. An API key is billed per use by its provider; a subscription is used within its own limits. Approvals, live memory, visual answers and the "only on the
bot's own computer" rule work the same on every provider. The connectors of the Claude account are available only to
bots running on a Claude model, and WitBox warns before a switch to another model.

![Providers](docs/screenshots/en/providers.jpg)

**By subscription too, not only by API key (experimental).** A ChatGPT plan (Plus/Pro), an xAI plan (SuperGrok /
X Premium+) and a Google plan (AI Pro/Ultra) connect through each vendor's own official app: Codex CLI, Grok Build and
Antigravity CLI. WitBox runs the official app, switches its built-in tools off and gives it WitBox's tools, and you
sign in directly with the vendor using a link and a code. WitBox never sees the account's password; the vendor's app keeps its sign-in tokens as plain files in
`data/cli/<name>/` on your server (not encrypted, so treat backups of `data/` as secrets). For
ChatGPT, WitBox downloads the official Codex CLI build itself (checked against the checksum the npm registry lists)
and keeps it current; Grok Build and Antigravity CLI you install on the server yourself (the screen shows the
command). ChatGPT models use the bot's tools (the desktop, the browser, the files). Each provider's list of models is
taken from it when it is connected and refreshed once a day. The vendor's app runs in a sandbox, without access
to your files or WitBox's data, on servers where bubblewrap works; where it does not, the app runs with the server
user's permissions and the Providers screen says so ([details](docs/INSTALL.md#what-gets-installed-by-distribution)).
The Google route carries a risk: Google has suspended accounts for this kind of use in the past, and the safe route
is a Gemini API key.

![Subscription sign-in](docs/screenshots/en/subscription.jpg)

<p>
  <img src="docs/screenshots/en/botmodel.jpg" width="49%" alt="Model per bot">
  <img src="docs/screenshots/en/models.jpg" width="49%" alt="Models allowed in auto mode">
</p>

</details>

<details>
<summary><b>One server, every device</b></summary>

The brain of the system runs on one machine. You reach it from native apps for **Android, Windows and Linux** (or any
browser on your tailnet). Start a task at your desk, follow it from your phone, and the team keeps working. The Android
app and the desktop apps carry a built-in Tailscale connection that they use only when the device has no Tailscale of
its own, so a phone without the Tailscale app can still reach the server (this is why the phone APK is about 16 MB).

<p>
  <img src="docs/screenshots/en/m-dashboard.jpg" width="24%" alt="Dashboard on a phone">
  <img src="docs/screenshots/en/m-list.jpg" width="24%" alt="Bot list on a phone">
  <img src="docs/screenshots/en/m-chat.jpg" width="24%" alt="Chat on a phone">
</p>

</details>

<details>
<summary><b>Every device in one place</b></summary>

**Settings → Devices** lists all your devices on the Tailscale network that can reach WitBox — computers, phones,
tablets, the watch — with the system, the app version and when each last used WitBox. **Disconnect** closes a device's
access at once, open connections included, until you connect it again from the same screen; the server itself cannot
be disconnected. Everything about the watch has a screen of its own, **Settings → Watch**: on the phone it shows the
paired watch with buttons to install, update and connect it, and on every interface the watch face, the tiles and the
elements, and the watch's settings.

![Settings, Devices: every device and disconnecting one](docs/screenshots/en/devices.jpg)

</details>

<details>
<summary><b>Updates in one tap</b></summary>

WitBox checks GitHub for a new release by itself. When there is one, a blue **Update** button appears at the top of
the bot list — on the web, on the phone and in the desktop apps. One tap downloads the release, checks its signature
and checksums, updates the server and restarts it; then the app on the device you are holding replaces itself with the version your server now
serves, and the watch app downloads its update itself: over Wi-Fi, or over the watch's own mobile data when you allow
it, and over Bluetooth from the phone only when there is no other network. The watch takes the file from your server
when it has its own Tailscale connection, and otherwise the same public file from the GitHub release; it installs it
only when the checksum is the one your server announced. The watch can also update itself from your server ("Check
for an update" in its settings). Nothing is downloaded or reinstalled by hand, and the phone
and desktop apps still talk to nothing but your own server. **Settings → Updates** shows the installed and newest versions and
what is new, and has a "Check now" button.

The button updates WitBox's own files. It does not install system packages or touch the system service; when a
release needs that (and once on any server first installed before 1.18), run `witbox update` on the server — it runs
the installer over your install. See [docs/INSTALL.md](docs/INSTALL.md#2-the-linux-installer).

![Updates](docs/screenshots/en/update.jpg)

</details>

<details>
<summary><b>Connecting to services without depending on Claude</b></summary>

Every bot has its own full Chrome with a permanent profile that belongs to it alone. You sign in there once (to
Google, for example) and the bot keeps working in that account.

- **"Open and continue there":** the bot reaches the sign-in page and shows a card with the site's name. You tap,
  sign in on the bot's computer screen, and tap "I'm done". While you are in control the bot cannot see the screen.
- **A secure form in the chat:** the bot asks for the fields the page needs, and the values are typed straight into
  the page. WitBox does not send them to the model and does not keep them in the conversation. "Continue and save to
  vault" stores them for that bot only. (The limit of this protection is described in the
  [security model](docs/SECURITY.md).)
- **The vault checks the address:** before a saved password is typed, the server itself reads the address of the open
  page. A look-alike site that is not the saved one is refused.
- **Connectors the bots build:** after signing in to a service, a bot can write a small command-line tool for it and
  use that from then on instead of browsing each time. The code is shared by all bots, but each bot keeps its own
  sign-in, and the access levels (none / read / read and write, with approval) are the same as for ordinary connectors.
  They work with every model provider. One comes with WitBox, ready to install from Settings → Connectors: **Google
  Workspace** (Gmail, Calendar, Drive through Google's own command-line tool). It was written from Google's
  documentation and has not yet been tested against a real account; it needs an OAuth client of your own from Google
  Cloud (a two-minute step in Google's "Personal mode").


</details>

<details>
<summary><b>And also</b></summary>

- **Voice chat**, hands-free: a small bar over the chat listens, answers aloud and listens again; a microphone mute, a transcript of the conversation, and settings for the voice, the speed and the language. With the local voices installed (`--voice`), 16 male and female voices speak Hebrew and English, also mixed in one sentence, all on your own server.
- **Connectors** — three kinds. **WitBox connectors** (Settings → Add-ons: GitHub, Notion, Slack, Telegram, Todoist, Trello, Linear, Jira, Home Assistant): one sign-in, an access token pasted once and kept encrypted on the server, serves every bot on any model; each connector's card sets per bot: no access / read / read and write, asking before a write or not. The connectors of your Claude account (Gmail, Calendar, Drive and whatever else is connected at claude.ai) reach bots that run on a Claude model, when Claude is connected with a regular claude.ai sign-in. Connectors the bots build themselves (above, including Google Workspace, where each bot signs in on its own computer) work with every provider.
- **Permissions you control** — per connector: no access / read only / read, write and delete; per device: always / ask me / never; plus plain-language rules. One approval card per task, in plain words (who sent the email and its subject — never ids or raw data).
- **Vault** — saved logins are encrypted on your server and typed for the bot, only into the site they were saved for; WitBox never sends a password to the model.
- **Artifacts** — boards, sheets, documents and diagrams open in a panel next to the chat.
- **Device control** — optionally let a bot operate the phone or PC you are holding; approved on that device only.
- **Phone tools (Android, full edition)** — SMS, calls, contacts, calendar, location and incoming messages of any app as text instead of screenshots; one switch per tool on the phone, verification codes hidden, and every outgoing SMS, call or reply is approved in a chat card first.
- **Bots that get cheaper and faster over time** — repeated work turns into code the bot writes for itself: a strong model builds and tests a small program, and from then on it runs alone and returns only the results. A routine with a coded pre-check wakes a model only when something is new, and each bot's memory is rewritten in order instead of piling up.
- **A desktop you can work on together** — every bot's computer has a modern desktop (taskbar, start menu, pinned apps). A chat sidebar on the right edge of the desktop opens and closes with one click; share mouse and keyboard with the bot while it works, write to it from there and talk to it by voice.
- **Add-ons** — packages that add capabilities to the server, off until switched on in Settings → Add-ons: the WitBox connectors above, and **OpenAI** — tools for every bot: image generation, speech and transcription (with an API key), and consulting GPT (also with a ChatGPT subscription). Bots that *run* on GPT models are set up in Settings → Providers, with an API key or a ChatGPT subscription. An add-on runs inside the server with the server's rights, so install only packages you trust. To write your own: the [SDK](https://witbox.avitwil.io/sdk.html) ([docs/SDK.md](docs/SDK.md)). Package format: [docs/ADDONS.md](docs/ADDONS.md).
- **Bug reports** — off by default. When something fails, WitBox can offer to write a report for its developers; you read exactly what will be sent, can ask the bug-report bot to change it, and send it now or later. A report becomes a public GitHub issue and holds no chat history and no personal details (Settings → Bug reports; see [Security model](#security-model)).
- Hebrew and English interface, light and dark themes.

</details>

## How WitBox compares

| | **WitBox** | Grok Bot | Rakazo | Hermes Agent | OpenClaw | Claude Code alone |
|---|---|---|---|---|---|---|
| Where your data lives | **On your own server** | The vendor's cloud | Your server, or the vendor's cloud | Your machine | Your machine | Your machine |
| Interface | **Apps and a dashboard: Android, Windows, Linux, web and watch** | Chat apps and a dashboard | Apps: web, desktop, iOS and Android | Terminal, a desktop app and messaging apps | Messaging apps, terminal and a web UI | Terminal / IDE |
| Models | **Your choice per bot: a subscription (Claude, ChatGPT, xAI), an API key or a local model** | Grok | A subscription, an API key or a local model | Many providers | Many providers and local models | Claude |
| A team of bots | **Yes, with a main bot that delegates** | Yes | Yes | Sub-agents | Multiple agents | Sub-agents |
| A computer for every bot | **Yes, on your server, with a desktop for each bot** | A cloud computer | Yes, on your side or in the cloud | Isolated sandboxes | Your own machine | Your own machine |
| A personal computer of your own on the server | **Yes: "My computer"** | — | — | — | — | — |
| Continuous learning | **Yes: a shared Brain and skills** | — | Yes: shared memory and skills | Yes: memory and skills | Memory | Project memory files |
| Routines and proactive work | **Yes** | Yes | Yes | Scheduling | Scheduling | — |
| A widget dashboard built by the bots | **Yes** | Yes | — | — | — | — |
| Automatic model choice per task | **Yes** | — | — | — | — | — |
| Network exposure | **None. Your Tailscale network only** | A public cloud service | You decide | You decide | You decide | Local |
| Price | **Free and open source (MIT)** | Subscription | Free and open source when self-hosted; a subscription for the cloud version | Free and open source | Free and open source | A Claude plan |

<sub>Based on each product's public documentation in December 2026; products change, so check their sites. "—" means the
feature is not a headline capability of that product as far as its documentation shows. With every product, model
usage is billed by the model provider. All product names are trademarks
of their owners. WitBox is an independent project and is not affiliated with, endorsed by or sponsored by Anthropic, xAI,
Nous Research, OpenClaw, Rakazo or Tailscale.</sub>

## How it works

```
 your phone / laptop ──(Tailscale, HTTPS)──►  your server
   WitBox app or browser                       ├─ network: the machine's Tailscale (tailscale serve), or WitBox's own
                                               │    tailnet device (witbox-net, experimental)
                                               ├─ WitBox server (Node.js, private unix socket; no port open to the network,
                                               │    only a few loopback-only helper ports on the server itself)
                                               │    └─ one agent per bot, on the engine of its model:
                                               │         Claude Code (Claude Agent SDK, your Claude subscription)
                                               │         WitBox's own engine (any API key, local models)
                                               │         a vendor's CLI (ChatGPT / Grok / Google subscription, experimental)
                                               ├─ add-ons and WitBox connectors (inside the server process;
                                               │    tokens encrypted in data/)
                                               ├─ the bots' computer: one Ubuntu VM (QEMU/KVM) with a desktop + Linux user
                                               │    per bot, or a podman container per bot (experimental), or none
                                               └─ data/: chats, files, the Brain (Markdown), encrypted vault and keys
```

Whatever the engine, the bot gets the same WitBox tools, approvals, memory and visual answers. What a bot's
conversation contains is sent to the provider of the model that bot runs on, and to the services, connectors and sites
the bot uses; never to a WitBox service. The server itself also contacts GitHub (new versions), the npm registry (Codex
CLI, with a ChatGPT subscription), Hugging Face (public model leaderboards, weekly) and each model provider (its model
list, daily); these requests carry no chats, files or memory. The one thing sent to the project is a bug report, and only
when you have switched bug reports on and approved that exact report (see [Security model](#security-model)).

## Requirements

| | |
|---|---|
| Server | A 64-bit (x86_64) Linux machine that stays on: a home server, mini-PC, workstation or VPS. Debian / Ubuntu / Kali / Mint, Fedora, Arch / Manjaro and openSUSE are handled by the installer. On Windows the server runs inside WSL2 (experimental: not yet run end to end on a real Windows machine). |
| Memory / disk | 8 GB RAM recommended (16 GB+ with the virtual machine), about 15 GB of free disk. |
| The bots' computer | One shared virtual machine where the machine has hardware virtualization (`/dev/kvm`) and 7 GB of RAM; a small container per bot (podman; experimental) where it has not, as on most cloud VPS plans; or none. |
| A model provider | At least one: a Claude, ChatGPT or Grok subscription, an API key of any provider (billed per use by that provider), or a local model. Connected in the setup wizard, after the install. Your use must follow each provider's terms. |
| Network | A [Tailscale](https://tailscale.com) account (free). The only things you do there yourself: approve the new machine by signing in once, and switch on **HTTPS certificates** (DNS page) once. |

## Install

![The WitBox Setup window](docs/screenshots/en/installer.jpg)

There are two things to install: the **server** (where the bots live; one machine that stays on) and the **app**
(a window that connects to a server; on as many devices as you like). Every route lets you choose the server, the app
or both, and the folder. Details, prerequisites per distribution and troubleshooting: **[docs/INSTALL.md](docs/INSTALL.md)**.

**1. Graphical.** Download the WitBox app from the [latest release](https://github.com/avitwil/WitBox/releases/latest)
(Windows: `WitBox-Setup.exe`; Linux: `witbox-app_<version>_amd64.deb`, `witbox-app-<version>-1.x86_64.rpm` or the plain
`witbox-linux-x86_64`), open it and choose to set up a server on this computer. Its setup window runs the installer
below and shows the progress, and installs the server only from a release with the right signature. (To open the
setup window directly on Linux: `witbox-app --setup`.)

**2. One line, in a terminal.**

```bash
# Linux — asks what to install and where
curl -fsSL https://witbox.avitwil.io/install.sh -o install.sh && bash install.sh
```

```powershell
# Windows (PowerShell) — the app, the server inside WSL2 (experimental), or both
irm https://witbox.avitwil.io/install.ps1 | iex
```

`install.ps1` takes its answers as environment variables or PowerShell parameters (`-Mode -Dir -Net -Pc -Lang`), not
as `--flags`; see [docs/INSTALL.md](docs/INSTALL.md#6-windows).

**3. Manual.** Download `install.sh` and `witbox-linux-x86_64.tar.gz` from the release page into one folder and run
`./install.sh` there. WitBox itself is then not downloaded, but the installer still needs the internet: system
packages, Node.js, the server's npm modules, noVNC (from GitHub) and, depending on your choices, Tailscale, the voice
models and the bots' computer image ([the full list](docs/INSTALL.md#manual)). Files next to `install.sh` are used as they are (nothing to compare
them with); downloads are checked against the release's `SHA256SUMS`, which is signed with the WitBox release key, and a file that cannot be verified stops the
install. `./install.sh --help` lists every option, for example:

```bash
./install.sh --server-only --net builtin --pc containers --yes     # a server, no questions
./install.sh --app-only --dir ~/apps/witbox                         # only the app; needs no root
```

Run the installer as your normal user. Everything that needs root (system packages, the service) is one step at
the start, so the password is asked for once. Running it again over an existing install upgrades it and keeps your
data and your choices.

**4. Docker (for example on a VPS).** One container holds the server, its own Tailscale connection and the bots'
computers. Download [`docker-compose.yml`](docker-compose.yml) (also at
[witbox.avitwil.io/docker-compose.yml](https://witbox.avitwil.io/docker-compose.yml)), choose a one-time setup code and
start it:

```bash
SETUP_CODE='choose-a-long-code' docker compose up -d
```

Then open `http://<server address>:8080` and enter the code. The page tells you where on the server to read the one-time Tailscale
sign-in link (an existing account, or a new free one), guides you through MagicDNS and HTTPS and checks that they work, gives you
WitBox's private address, and closes for good: from then on the server has no port open to the internet. Without the
code the page shows nothing, and 5 wrong codes lock it. The container needs a few privileges beyond the default
(`SYS_ADMIN`, `/dev/net/tun`, and Docker's syscall filter off) to run the bots' computers inside it; it is not privileged and does not get
the host's Docker socket. More: [docs/INSTALL.md](docs/INSTALL.md#docker).

**The two choices of a server install** (each is asked, with a recommendation from a check of your machine):

| | |
|---|---|
| `--net builtin` \| `system` | **builtin** (experimental, new in 1.18): WitBox joins your Tailscale network by itself, as its own device; nothing else is installed. **system**: through the Tailscale app of the machine (installed if missing). |
| `--pc vm` \| `containers` \| `none` | The bots' computer: one shared Ubuntu **virtual machine** (20–40 minutes to build, in the background), a small **container** per bot (experimental; shares the server's kernel, so its isolation is weaker than a virtual machine's), or **none**. |

**Then: the setup wizard.** A new server ends its install by printing a link to a setup wizard that opens in a
browser on the server machine: language and your name, the network sign-in (a link; with the built-in network also a QR code), your model providers
(subscription, API key or local model), the bots' computer and the apps. The same wizard in the terminal:
`witbox setup` (or one section: `witbox setup model`; the terminal wizard and the installer's questions are in
English only). Both can be opened again at any time; in the app it is under Settings → General → Setup wizard.

Manage the server with the `witbox` command:

```
witbox status | setup | start | stop | restart | logs | url | net | login | build-vm | update | uninstall
```

`build-vm` builds the virtual machine only (for containers: `witbox setup computer`). `update` downloads the latest `install.sh`, checks it against that release's signed `SHA256SUMS`, and runs it
again over your install, including its root step.

## The apps

WitBox has three kinds of apps, and every one of them talks to your own server: an app for the **computer**, **WitBox
Mobile** for a phone or a tablet, and **WitBox Watch** for the wrist. The installed server serves the files itself:
open **Settings → Updates** in WitBox and download the one for your device. The same files are on the
[release page](https://github.com/avitwil/WitBox/releases/latest). After the first install the apps update themselves
from the blue **Update** button (Android and the watch ask once for permission to install updates).

Every device must be on your Tailscale network, signed in as **you**: with the Tailscale app, or with the built-in
connection of the Android and desktop apps. On first start each app asks for the server address (`witbox url` on the
server prints it); the phone app warns once before it saves a plain http address outside Tailscale.

### The computer app (Windows, Linux, any browser)

The whole of WitBox in a window of its own: the chats, the dashboard, the bots' computers and "My computer", every
setting. It lives in the system tray and shows notifications. Full instructions:
[witbox.avitwil.io/download.html](https://witbox.avitwil.io/download.html).

| Device | File | Notes |
|---|---|---|
| Windows | `WitBox-Setup.exe` or the portable `WitBox-windows-x64.exe` | Lives in the system tray, shows notifications. |
| Linux | `witbox-app_<version>_amd64.deb`, `witbox-app-<version>-1.x86_64.rpm` (Fedora package names; built only where `rpmbuild` exists, so a release may come without one), or `./install.sh --app-only` | Menu entry and the `witbox-app` command. The plain `witbox-linux-x86_64` also runs by itself (needs WebKitGTK 4.1). |
| Any browser | your server address | Works on every device signed in to your tailnet. |

### WitBox Mobile (Android phone and tablet)

The app for a phone and a tablet. The same app fits both: on a tablet the list of bots, the chat and the bot's
activity panel sit side by side. Every feature with screenshots, and the download of the latest version:
[witbox.avitwil.io/mobile.html](https://witbox.avitwil.io/mobile.html).

- **Chat with every bot**, with answers drawn as tables, charts, forms and buttons, and approval cards.
- **Voice chat**, hands-free, with a choice of voices.
- **The dashboard**, and **home-screen widgets**: the dashboard widget, the talk widget and widgets a bot builds.
- **Routines** and **notifications** from your own server.
- **The bots' computers and "My computer"**, with touch gestures and a key bar.
- **The watch**: installing the watch app, its face, its tiles and its update, under Settings → Watch.

<p>
  <img src="docs/screenshots/en/m-list.jpg" width="19%" alt="Bot list on a phone">
  <img src="docs/screenshots/en/m-chat.jpg" width="19%" alt="Chat on a phone">
  <img src="docs/screenshots/en/m-dashboard.jpg" width="19%" alt="Dashboard on a phone">
  <img src="docs/screenshots/en/t-dashboard.jpg" width="39%" alt="Dashboard on a tablet">
</p>

| Device | File | Notes |
|---|---|---|
| Android | `WitBox.apk` | Allow installing from this source, open, enter the server address, allow notifications. About 16 MB: it includes the built-in Tailscale connection, used only when the phone has no Tailscale of its own (choose on the app's server screen: Automatic, This phone's Tailscale or Built-in connection). |
| Android (full) | `WitBox-full.apk` | Adds device control through an accessibility service, and direct device tools: SMS, call log, dialling, contacts, calendar, location and the notifications of other apps (as text, no screenshots). Each tool is a switch on the device, off by default. Play Protect blocks such apps from the browser and Android restricts their permissions when sideloaded — install it with `adb` from a computer: `adb install -r WitBox-full.apk`, over USB or wireless debugging. (The source repository has a helper script for this, `apps/android/install-full.sh`; an installed server does not carry it.) |

### WitBox Watch (Wear OS)

The app for a Wear OS watch. Every feature with screenshots, and the download of the latest version:
[witbox.avitwil.io/watch.html](https://witbox.avitwil.io/watch.html).

- **A spoken conversation with every bot**: the watch listens, reads the answer aloud and listens again.
- **A direct connection** to your server while the app is open, with a "Connected through…" note.
- **The conversation so far** from the server, and **notifications** on the watch.
- **Answers with cards**: figures, rows, progress and buttons, drawn natively by the watch.
- **Tiles**: one for the dashboard and one for each bot.
- **Your own elements**, built by the bots, each with a name, a value and an icon, and **WitBox watch faces** in four
  styles and six colours. On any face, "WitBox: choose an element" lets you pick an element by name.
- **Settings on the watch itself** (the gear under the list of bots) and under **Settings → Watch** on every
  interface: the face, the bots shown, showing values while the watch is locked, the volume, the update and the
  Tailscale connection.
- **A fast update**: the watch downloads its update itself over Wi-Fi, over its own mobile data when you allow it, and
  over Bluetooth only when there is no other network, and it can update itself from your server ("Check for an
  update").

<p><img src="docs/screenshots/en/watch.jpg" alt="The WitBox app on a Wear OS watch" width="100%"></p>
<p><img src="docs/screenshots/en/watch-settings.jpg" alt="The settings screen of the watch app" width="100%"></p>
<p><img src="docs/screenshots/en/m-watch-install.jpg" alt="Installing WitBox on the watch from the phone" width="260"></p>

| Device | File | Notes |
|---|---|---|
| Wear OS watch | `WitBox-wear.apk` | The watch app: talk to a bot, tiles for the dashboard and for each bot. It is installed and set up from the WitBox app on the paired phone (same version). While it is open it talks to your server directly over Tailscale, after **Connect the watch** in the phone app (Settings → Watch) or **Tailscale connection** in the watch's own settings, and goes through the phone only when that cannot reach the server. A new watch is approved once on the phone. About 27 MB. **Install it from the phone**, without a computer: switch on Wireless debugging in the watch, choose "Pair new device", and in WitBox on the phone open Settings → Watch → **Install on the watch** and type the code the watch shows ([step by step](https://witbox.avitwil.io/watch.html)). `adb` from a computer works too. |

## First steps

1. Open WitBox — it starts on the dashboard. Press **Go to chat**, then **+** to create your first bot: describe in
   plain words what it should do and WitBox drafts the name, role and instructions.
2. Right-click (or long-press) a bot → **Set as main bot**. The main bot handles everyday requests and delegates. It also builds the team for you: ask it "create a bot that…" and it creates the bot with a full profile.
3. Connect your services. With a Claude subscription (a regular claude.ai sign-in): connect them at [claude.ai → Settings → Connectors](https://claude.ai/settings/connectors) and they appear in WitBox for bots that run on a Claude model. With any provider: sign in to the service once in the bot's own Chrome and let the bot build a connector for it, or install the Google Workspace connector from Settings → Connectors. Or switch on a WitBox connector (GitHub, Notion, Slack and more) under Settings → Add-ons and paste its access token once.
4. Ask for a widget: *"Put the weather for my city on the dashboard."*
5. Make a bot proactive in its settings and give it a routine.

A fuller guide (Hebrew) is in [docs/GUIDE.he.md](docs/GUIDE.he.md).

## Security model

<details>
<summary><b>Show</b></summary>

The short version; the full description, with what each protection does not cover, is in
**[docs/SECURITY.md](docs/SECURITY.md)**.

- **Who can reach the server.** It listens on a private unix socket (mode 600) and opens no port to the network.
  Your tailnet's HTTPS reaches it through `tailscale serve`, or through WitBox's own tailnet device with the built-in
  network (experimental); Funnel is never enabled. A request must carry the Tailscale identity of the owner (detected
  on first start, shown in Settings → General); anyone else gets 403. A few helper listeners exist on the loopback
  address only (the chat sidebar of the bots' desktops, the first-run wizard, the virtual machine's forwards); the bots' virtual machine can reach that loopback too, so each of those listeners
  asks for its own key.
  Programs running on the server machine as your own user are trusted by design. Each app proves its device id with a
  key of its own on its sockets, and a new watch is allowed once on the phone.
- **Bots cannot run commands on the server at all.** Every command runs on the bot's own computer, as an
  unprivileged user. The only related switch, per bot, gives it administrator rights (sudo) on *its own* computer.
  On the server a bot's file tools — and copying files to and from its computer — are confined to its workspace and
  the Brain, and the server opens exactly the file it checked, so a link swapped in at the last moment is refused.
- **Approvals.** Connector *write* actions (send mail, delete…) ask for approval by default: one card per task, with
  "allow all for this action", "always allow" and "deny". Text in chat is never treated as approval. Controlling one
  of your own devices is approved on that device.
- **Outside content is data.** Web pages, mail, messages, search results and connector answers reach a bot marked as
  information only; only your own messages count as instructions. After a bot has read such content, a request that
  sends data to a site that was not in your request, the bot's instructions or its routines (and is not a well-known
  one) waits for your approval. "Always allow" for a connector covers your own requests, not a write that another bot
  started after outside content was read. In a run you did not type, in which outside content was read, a bot gets
  only the names of vault contacts.
- **Each bot has one folder shared with its own desktop only** — **User files** (what you upload in chat),
  **Projects** (code it builds) and **Claude Code sessions** (read-only there). Links planted in the shared folder
  cannot lead it to other files.
- **Secrets.** Vault passwords and provider keys are encrypted at rest (AES-256-GCM). Connector access tokens are
  encrypted the same way and never reach a bot or a model: the server calls the service itself. Provider keys are never sent
  back to an app; a vault password is shown only to you, in Settings → Vault, after a confirmation. A vault password or a value
  typed in the secure form is typed into the bot's browser by the server, only on the site address it belongs to; WitBox
  does not send it to the model and does not store it in the chat. Every use of the vault asks for your approval by
  default, and the server submits the form itself right after typing (or empties the fields). While a tab holds a typed secret the bot gets no
  page content and no screenshots, in any tab, until the page has moved on and the value is found nowhere, or you
  release it from the card in the chat. Chrome's own password manager is switched off on the bots' computers.
    The limit: a bot controls its own computer. One that sets out to attack its own browser between the typing and the
  submit, or a malicious page (its own scripts see their own form), cannot be fully prevented from getting the value.
  Keep vault approval on "ask", give a bot only the logins it needs, and use the hand-off card for accounts that matter.
- **What bots produce.** Files a bot writes are not run as part of the app: they are downloaded or shown in an
  isolated viewer. Artifacts load only the libraries they are built from and make no network requests of their own;
  a dashboard widget reaches only its own approved sites. External images in a chat load only after you click, and
  links open in a new tab.
- **Signed releases.** The server's Update, `witbox update`, `install.sh`, `install.ps1` and the desktop app take a
  release only when its `SHA256SUMS.sig` (ECDSA P-256, the WitBox release key) is right.
- **Add-ons** run inside the server with the server's rights; they are off until you switch them on. Install only
  packages you trust ([SDK](https://witbox.avitwil.io/sdk.html)).
- **Other vendors' command-line apps** run in a sandbox where bubblewrap works; the Providers screen shows it.
- **Containers** (experimental) isolate bots less than the virtual machine does: they share the server's kernel.
- **Bug reports.** WitBox does not send diagnostic data to the operator of the service automatically. If you choose to report a problem, the whole report is shown to you before it is sent. Only after your approval does the report, as it was shown, pass through WitBox's relay server and get published as a public issue on GitHub. No GitHub account is needed to report. The report does not include history from other conversations in WitBox, but it may include diagnostic details and parts of the dedicated conversation with the bug-report bot, as they appear in the preview. The report stays public also after it is closed.
  Bug reports are off unless you switch them on (in the installer, the setup wizard or Settings → Bug reports).
  When something fails, or when you describe a problem, WitBox can write a report with your own model account
  (tokens). Nothing is sent until you have seen the exact report that will be sent — field by field, or as the raw
  data — and approved it. A report holds a description of the problem, cleaned lines from the server's log, the WitBox
  version, OS, architecture, Node version, how it is installed, the kind of provider and model involved and how often
  it happened; for a problem you describe, also your conversation with the bug-report bot. Chat history, the Brain (memory) and files are not attached to a report. Names, e-mail addresses, IP addresses, host names, keys and tokens are filtered out automatically twice, on your server and again on the receiving side, but the filter can miss some, which is why you review every report before it is sent. It is sent over HTTPS to witbox.avitwil.io and published as a
  **public** issue at [github.com/avitwil/WitBox](https://github.com/avitwil/WitBox/issues), where it stays under
  GitHub's terms; a report that was sent cannot be deleted. No account,
  installation id or address is attached, and the receiving side keeps no addresses — only a salted hash that
  changes daily, for rate limiting.

AI agents make mistakes. Review what your bots do, keep approvals on for anything that matters, and read the
[terms of use](https://witbox.avitwil.io/terms.html).

</details>

## Build from source

<details>
<summary><b>Show</b></summary>

```bash
git clone https://github.com/avitwil/WitBox && cd WitBox
apps/android/build.sh            # Android SDK + JDK 21
apps/desktop/build.sh            # Rust, mingw-w64, WebKitGTK dev packages
packaging/build-release.sh       # → dist/ (tarball, installers, apps)
./install.sh                     # installs straight from the source tree
```

Layout: `server/` (Node.js, no build step) · `web/` (vanilla ES modules) · `apps/` (Android, desktop, Windows
installer) · `vm/` (the bots' computer) · `tts/` (local voice worker) · `addons/` (add-ons and WitBox connectors) ·
`connectors/` (connectors the bots install) · `net/` (the built-in connection) · `sdk/` (the add-on SDK) ·
`packaging/` · `site/` (the website).

</details>

## Uninstall

```bash
witbox uninstall        # asks before deleting your data
```

## Terms and disclaimer

WitBox is free, open-source software provided **"as is", without warranty of any kind**. It runs autonomous AI agents
that can browse, send messages, change files and operate accounts you connect. **You alone are responsible for how you
use it, for what your bots do, and for complying with the terms of the services you connect (including those of your
model providers and Tailscale's).** See the [full terms of use](https://witbox.avitwil.io/terms.html) and the [MIT licence](LICENSE).

The optional Hebrew voice "Shaul" uses the Phonikud and Piper models, which are licensed for non-commercial use. The other optional voices are [BlueTTS](https://github.com/maxmelichov/BlueTTS) (MIT; its voices are derived from LibriTTS-R speakers, CC BY 4.0; its vocoder is under the BigScience OpenRAIL-M licence).

## Created by

**Avi Twil** · [witbox.avitwil.io](https://witbox.avitwil.io) · [witbox@avitwil.io](mailto:witbox@avitwil.io)
