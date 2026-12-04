<p align="center">
  <img src="assets/logo.jpg" alt="WitBox — by Avi Twil" width="360">
</p>

<h1 align="center">WitBox</h1>
<p align="center"><b>Simple on the outside. Brilliant on the inside.</b></p>
<p align="center">
  The easy, friendly bot-team experience of Grok Bot — running on the power of Claude Code,<br>
  on your own machine, with your data staying with you.
</p>
<p align="center">
  <a href="https://witbox.avitwil.io">Website</a> ·
  <a href="https://witbox.avitwil.io/download.html">Download</a> ·
  <a href="README.he.md">עברית</a> · <a href="CHANGELOG.md">What's new</a> ·
  <a href="mailto:witbox@avitwil.io">witbox@avitwil.io</a>
</p>

---

![The WitBox dashboard](docs/screenshots/en/dashboard.jpg)

## What is WitBox?

There are AI tools with a chat interface so simple and pleasant that you just want to keep using them. And there is
Claude Code — one of the most capable agent engines available — which lives in a terminal.

**WitBox puts the first on top of the second.** It is a self-hosted home for a *team* of personal AI bots: you talk to
them like in a messaging app, they work on real computers, run on schedules, learn how you like things done, and show
you what matters on a dashboard. Under the hood every bot is a Claude Code agent (through the official Claude Agent
SDK), running on **your own Claude subscription** — no API keys, no extra billing.

- **Not another chatbot — a team.** A main bot that delegates, and specialists for mail, research, code, money… as many as you want.
- **Your server, your data.** Chats, files, memory and passwords stay on your machine. There is no WitBox cloud.
- **Private by design.** The server has no open port. It is reachable **only over your own [Tailscale](https://tailscale.com) network**.

> **WitBox is built to be installed on a Tailscale network.** Tailscale (free for personal use) connects your own
> devices into a private network. WitBox publishes itself only inside that network and only to *your* identity — it is
> never exposed to the internet. Every device you want to use WitBox from (phone, laptop) needs Tailscale installed and
> signed in to the same account.

## What you get

### A proactive team of bots
Bots don't just wait for a prompt. Give a bot a routine ("every morning at 7:30", "every 10 minutes", "when new mail
arrives") and it works in the background, notifies your phone when something matters, and puts **suggestions** on your
dashboard — *"Your car insurance ends this month. Compare insurers?"* — one tap starts the work.

![Chat with the main bot](docs/screenshots/en/chat.jpg)

### A personal computer for every bot
Every bot gets its own Linux user and its own desktop (Ubuntu + XFCE, with Chrome, Firefox, LibreOffice and a terminal)
inside a virtual machine on your server. Bots browse, click, type, run code and handle files like a person would — all
in parallel. You can watch any desktop live, **take over** the mouse and keyboard for a login or a CAPTCHA, or
**teach a task** by demonstrating it once.

![A bot's own computer, live](docs/screenshots/en/computer.jpg)

### A desktop you work on together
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

### Continuous learning — the Brain
WitBox learns you the way Hermes Agent does: after conversations, a learning loop files what it found out —
your preferences, people, projects, corrections — into a shared **Brain**, and turns repeated work into reusable
**skills**. The Brain is a plain [Obsidian](https://obsidian.md)-compatible folder of Markdown notes on your disk: read
it, edit it, sync it. Every bot gets better the more you use the team.

Each bot also has a **live memory**. With every message a small, fast memory bot works out what the message is about,
looks it up in the Brain and hands the bot what is relevant right now — before it answers, or while it works. What the
Brain does not hold it looks for in the history of past conversations, loads it into the bot's memory on the spot, and
files it in the Brain so it is never missing again. A 🧠 chip under an answer shows what was remembered. It all runs on
your own subscription: no outside memory service, no database, no embeddings to host.

![The shared Brain](docs/screenshots/en/brain.jpg)

### A dashboard your bots build for you
The app opens on a full-screen dashboard. Ask in plain words — *"add a weather widget"*, *"show my team's last
result"*, *"summarise today's important mail"* — and a bot builds the widget and keeps it up to date. Widgets are
small live apps; suggestion cards turn what the bots noticed into one-tap actions.

### Answers you can see and tap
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

### Home-screen widgets and a smartwatch
Your team is within reach without opening the app. On Android there are three home-screen widgets, and Wear OS
watches get an app of their own.

- **Dashboard widget** — a greeting and the date, the bots with a status dot and unread marks, and the suggestions
  the bots are waiting for you to decide on. It updates by itself when something changes.
- **Talk widget** — pick a bot from the chips at the top, tap the microphone and speak, or write. The answer appears
  in a small sheet over the home screen and is read aloud, and the conversation is kept in the bot's normal chat.
- **A widget from a bot** — any widget a bot built on the dashboard can also sit on the home screen. Ask in words —
  *"put today's tasks on my phone's home screen"* — and the bot builds it and keeps it up to date.
- **Smartwatch (Wear OS)** — open WitBox on the watch, pick a bot, tap the microphone and speak. The answer is shown
  on the watch and read aloud, and a bot that has permission can act on the phone meanwhile. The watch talks only
  to the app on the phone, which is what reaches your server over Tailscale.

Add a widget from inside the app (on the dashboard: the pin button; in the menu of a bot or of a widget), or
long-press the home screen → Widgets → WitBox.

![WitBox widgets on an Android home screen](docs/screenshots/en/widgets.jpg)

![The WitBox app for Wear OS watches](docs/screenshots/en/watch.jpg)

### The right model for every bot — or automatic
Pin a model and thinking effort to each bot (a fast one for mail triage, the strongest for code), or leave it on
**Auto**: WitBox picks the cheapest model that is good enough for each task, from the list you allow. Local models with
an Anthropic-compatible API can be connected too.

**Not locked to one provider.** In **Settings → Providers** you connect any model provider with an API key (OpenAI,
Anthropic, xAI, Google Gemini, OpenRouter, DeepSeek, Mistral, Groq and more), a local model running on your own
machine (Ollama, LM Studio, or any OpenAI-compatible server), or the Claude subscription as always. Each bot gets its
own provider and model, and a fallback model can take over when a provider is overloaded or out of quota. Keys are
stored encrypted on your server and never shown again. Approvals, live memory, visual answers and the "only on the
bot's own computer" rule work the same on every provider. The connectors of the Claude account are available only to
bots running on a Claude model, and WitBox warns before a switch to another model.

![Providers](docs/screenshots/en/providers.jpg)

**By subscription too, not only by API key (experimental).** A ChatGPT plan (Plus/Pro), an xAI plan (SuperGrok /
X Premium+) and a Google plan (AI Pro/Ultra) connect through each vendor's own official app: Codex CLI, Grok Build and
Antigravity CLI. WitBox runs the official app, switches its built-in tools off and gives it WitBox's tools, and you
sign in directly with the vendor using a link and a code. WitBox never sees or stores the account's credentials. The
Google route carries a risk: Google has suspended accounts for this kind of use in the past, and the safe route is a
Gemini API key.

![Subscription sign-in](docs/screenshots/en/subscription.jpg)

<p>
  <img src="docs/screenshots/en/botmodel.jpg" width="49%" alt="Model per bot">
  <img src="docs/screenshots/en/models.jpg" width="49%" alt="Models allowed in auto mode">
</p>

### One server, every device
The brain of the system runs on one machine. You reach it from native apps for **Android, Windows and Linux** (or any
browser on your tailnet). Start a task at your desk, follow it from your phone, and the team keeps working.

<p>
  <img src="docs/screenshots/en/m-dashboard.jpg" width="24%" alt="Dashboard on a phone">
  <img src="docs/screenshots/en/m-list.jpg" width="24%" alt="Bot list on a phone">
  <img src="docs/screenshots/en/m-chat.jpg" width="24%" alt="Chat on a phone">
</p>

### Updates in one tap

WitBox checks GitHub for a new release by itself. When there is one, a blue **Update** button appears at the top of
the bot list — on the web, on the phone and in the desktop apps. One tap downloads the release, checks it, updates the
server and restarts it; then the app on the device you are holding replaces itself with the version your server now
serves, and the watch app is sent from the phone over Bluetooth. Nothing is downloaded or reinstalled by hand, and the
apps still talk to nothing but your own server. **Settings → Updates** shows the installed and newest versions and
what is new, and has a "Check now" button.

![Updates](docs/screenshots/en/update.jpg)

### Connecting to services without depending on Claude

Every bot has its own full Chrome with a permanent profile that belongs to it alone. You sign in there once (to
Google, for example) and the bot keeps working in that account.

- **"Open and continue there":** the bot reaches the sign-in page and shows a card with the site's name. You tap,
  sign in on the bot's computer screen, and tap "I'm done". While you are in control the bot cannot see the screen.
- **A secure form in the chat:** the bot asks for the fields the page needs, and the values are typed straight into
  the page. The bot never sees them and they are not kept in the conversation. "Continue and save to vault" stores
  them for that bot only.
- **The vault checks the address:** before a saved password is typed, the server itself reads the address of the open
  page. A look-alike site that is not the saved one is refused.
- **Connectors the bots build:** after signing in to a service, a bot can write a small command-line tool for it and
  use that from then on instead of browsing each time. The code is shared by all bots, but each bot keeps its own
  sign-in, and the access levels (none / read / read and write, with approval) are the same as for ordinary connectors.

![Secure form](docs/screenshots/en/secure-form.jpg)

### And also
- **Voice chat** that answers like a phone call (with a natural, fully local Hebrew voice as an option).
- **Connectors** — Gmail, Calendar, Drive and everything else connected to your Claude account, available to the bots.
- **Permissions you control** — per connector: no access / read only / read, write and delete; per device: always / ask me / never; plus plain-language rules. One approval card per task, in plain words (who sent the email and its subject — never ids or raw data).
- **Vault** — saved logins are encrypted on your server and typed for the bot; the model never sees a password.
- **Artifacts** — boards, sheets, documents and diagrams open in a panel next to the chat.
- **Device control** — optionally let a bot operate the phone or PC you are holding; approved on that device only.
- **Phone tools (Android, full edition)** — SMS, calls, contacts, calendar, location and incoming messages of any app as text instead of screenshots; one switch per tool on the phone, verification codes hidden, and every outgoing SMS, call or reply is approved in a chat card first.
- **Bots that get cheaper and faster over time** — repeated work turns into code the bot writes for itself: a strong model builds and tests a small program, and from then on it runs alone and returns only the results. A routine with a coded pre-check wakes a model only when something is new, and each bot's memory is rewritten in order instead of piling up.
- **A desktop you can work on together** — every bot's computer has a modern desktop (taskbar, start menu, pinned apps). A chat sidebar on the right edge of the desktop opens and closes with one click; share mouse and keyboard with the bot while it works, write to it from there and talk to it by voice.
- **Add-ons** — packages that add capabilities to the server, off until switched on in Settings → Add-ons. The first one: **OpenAI** — bots on GPT models, image generation, speech and transcription (with an API key), and consulting GPT (also with a ChatGPT subscription). Package format: [docs/ADDONS.md](docs/ADDONS.md).
- Hebrew and English interface, light and dark themes.

## How WitBox compares

| | **WitBox** | Grok Bot | Hermes Agent | OpenClaw | Claude Code alone |
|---|---|---|---|---|---|
| Where your data lives | **Your own machine** | The vendor's cloud | Your machine | Your machine | Your machine |
| Interface | **Chat apps (Android / Windows / Linux / web) + dashboard** | Chat apps + dashboard | Terminal and messaging apps | Messaging apps | Terminal / IDE |
| Engine | **Claude Code (your Claude subscription)** | Grok | Many models (API keys) | Many models (API keys) | Claude Code |
| A team of named bots | **Yes, with a main bot that delegates** | Yes | Sub-agents | Multiple agents | Sub-agents |
| A computer for the bots | **Private VM on your server; own desktop and user per bot** | One cloud computer per account | Terminal back-ends | Your own machine | Your own machine |
| Continuous learning | **Yes — shared Brain + self-written skills** | — | Yes — built-in learning loop | File-based memory | Project memory files |
| Proactive routines and suggestions | **Yes** | Yes | Scheduler | Scheduler | — |
| Widget dashboard built by the bots | **Yes** | Yes | — | — | — |
| Model per bot / automatic routing | **Both** | — | Per configuration | Per configuration | Manual |
| Network exposure | **None — your tailnet only** | Public cloud service | You decide | You decide | Local |
| Price | **Free and open source** (+ your Claude plan) | Subscription | Free (+ model costs) | Free (+ model costs) | Claude plan |

<sub>Based on each product's public documentation in November 2026; products change, so check their sites. "—" means the
feature is not a headline capability of that product as far as its documentation shows. All product names are trademarks
of their owners. WitBox is an independent project and is not affiliated with, endorsed by or sponsored by Anthropic, xAI,
Nous Research, OpenClaw or Tailscale.</sub>

## How it works

```
 your phone / laptop ──(Tailscale, HTTPS)──►  your server
   WitBox app or browser                       ├─ WitBox server (Node.js, private unix socket — no open port)
                                               │    └─ one Claude Code agent per bot (Claude Agent SDK, your subscription)
                                               ├─ shared computer: Ubuntu VM (QEMU/KVM), a desktop + Linux user per bot
                                               └─ data/: chats, files, the Brain (Markdown), encrypted vault
```

## Requirements

| | |
|---|---|
| Server | A 64-bit (x86_64) Linux machine that stays on: a home server, mini-PC, workstation or VPS. Debian / Ubuntu / Kali / Mint, Fedora, Arch / Manjaro and openSUSE are handled by the installer. On Windows the server runs inside WSL2. |
| Memory / disk | 8 GB RAM recommended (16 GB+ with the virtual machine), about 15 GB of free disk. |
| The bots' computer | One shared virtual machine where the machine has hardware virtualization (`/dev/kvm`) and 7 GB of RAM; a small container per bot (podman) where it has not, as on most cloud VPS plans; or none. |
| A model provider | At least one: a Claude, ChatGPT or Grok subscription, an API key of any provider, or a local model. Connected in the setup wizard, after the install. Your use must follow each provider's terms. |
| Network | A [Tailscale](https://tailscale.com) account (free). The only things you do there yourself: approve the new machine by signing in once, and switch on **HTTPS certificates** (DNS page) once. |

## Install

![The WitBox Setup window](docs/screenshots/en/installer.jpg)

There are two things to install: the **server** (where the bots live; one machine that stays on) and the **app**
(a window that connects to a server; on as many devices as you like). Every route lets you choose the server, the app
or both, and the folder. Details, prerequisites per distribution and troubleshooting: **[docs/INSTALL.md](docs/INSTALL.md)**.

**1. Graphical.** Download the WitBox app from the [latest release](https://github.com/avitwil/WitBox/releases/latest)
(Windows: `WitBox-Setup.exe`; Linux: `witbox-app_<version>_amd64.deb`, `witbox-app-<version>-1.x86_64.rpm` or the plain
`witbox-linux-x86_64`), open it and choose to set up a server on this computer. Its setup window runs the installer
below and shows the progress.

**2. One line, in a terminal.**

```bash
# Linux — asks what to install and where
curl -fsSL https://witbox.avitwil.io/install.sh -o install.sh && bash install.sh
```

```powershell
# Windows (PowerShell) — the app, the server inside WSL2, or both
irm https://witbox.avitwil.io/install.ps1 | iex
```

**3. Manual.** Download `install.sh` and `witbox-linux-x86_64.tar.gz` from the release page into one folder and run
`./install.sh` there; nothing else is downloaded from GitHub. `./install.sh --help` lists every option, for example:

```bash
./install.sh --server-only --net builtin --pc containers --yes     # a server, no questions
./install.sh --app-only --dir ~/apps/witbox                         # only the app; needs no root
```

Run the installer as your normal user. Everything that needs root (system packages, the service) is one step at
the start, so the password is asked for once. Running it again over an existing install upgrades it and keeps your
data and your choices.

**The two choices of a server install** (each is asked, with a recommendation from a check of your machine):

| | |
|---|---|
| `--net builtin` \| `system` | **builtin**: WitBox joins your Tailscale network by itself, as its own device; nothing else is installed. **system**: through the Tailscale app of the machine (installed if missing). |
| `--pc vm` \| `containers` \| `none` | The bots' computer: one shared Ubuntu **virtual machine** (20–40 minutes to build, in the background), a small **container** per bot, or **none**. |

**Then: the setup wizard.** A new server ends its install by printing a link to a setup wizard that opens in a
browser on the server machine: language and your name, the network sign-in (link and QR code), your model providers
(subscription, API key or local model), the bots' computer and the apps. The same wizard in the terminal:
`witbox setup` (or one section: `witbox setup model`). Both can be opened again at any time.

Manage the server with the `witbox` command:

```
witbox status | setup | start | stop | restart | logs | url | net | login | build-vm | update | uninstall
```

## The apps

The installed server serves the apps itself — open **Settings → Updates** in WitBox, or download from the release page:
After the first install the apps update themselves from the blue **Update** button (Android and the watch ask once for permission to install updates).

| Device | File | Notes |
|---|---|---|
| Android | `WitBox.apk` | Allow installing from this source, open, enter the server address, allow notifications. |
| Android (full) | `WitBox-full.apk` | Adds device control through an accessibility service, and direct device tools: SMS, call log, dialling, contacts, calendar, location and the notifications of other apps (as text, no screenshots). Each tool is a switch on the device, off by default. Play Protect blocks such apps from the browser and Android restricts their permissions when sideloaded — install with `adb` (`apps/android/install-full.sh`). |
| Wear OS watch | `WitBox-wear.apk` | The watch app: pick a bot and talk to it. It works through the WitBox app on the paired phone (same version, from this page), so the phone has to be in reach and connected. Install with `adb` over the watch's wireless debugging. |
| Windows | `WitBox-Setup.exe` or the portable `WitBox-windows-x64.exe` | Lives in the system tray, shows notifications. |
| Linux | `witbox-app_<version>_amd64.deb`, `witbox-app-<version>-1.x86_64.rpm`, or `./install.sh --app-only` | Menu entry and the `witbox-app` command. The plain `witbox-linux-x86_64` also runs by itself (needs WebKitGTK 4.1). |
| Any browser | your server address | Works on every device signed in to your tailnet. |

Every device must have Tailscale installed and signed in to **your** account. On first start each app asks for the
server address (`witbox url` on the server prints it).

## First steps

1. Open WitBox — it starts on the dashboard. Press **Go to chat**, then **+** to create your first bot: describe in
   plain words what it should do and WitBox drafts the name, role and instructions.
2. Right-click (or long-press) a bot → **Set as main bot**. The main bot handles everyday requests and delegates. It also builds the team for you: ask it "create a bot that…" and it creates the bot with a full profile.
3. Connect your services at [claude.ai → Settings → Connectors](https://claude.ai/settings/connectors); they appear in WitBox automatically.
4. Ask for a widget: *"Put the weather for my city on the dashboard."*
5. Make a bot proactive in its settings and give it a routine.

A fuller guide (Hebrew) is in [docs/GUIDE.he.md](docs/GUIDE.he.md).

## Security model

- The server listens on a private unix socket (mode 600) — there is **no TCP port**. The only way in is
  `tailscale serve` (HTTPS inside your tailnet; Funnel is not enabled).
- Requests must carry the Tailscale identity of the owner (detected on first start, shown in Settings → General). Anyone else gets 403.
- Bots work on their own desktop with their own unprivileged Linux user. They cannot run commands on the host unless
  you switch that on for a specific bot. File tools are confined to the bot's workspace and the Brain.
- Connector *write* actions (send mail, delete…) ask for approval by default: one card per task, with "allow all for this action", "always allow" and "deny". Text in chat is never treated as approval.
- Bots cannot run commands on the server at all; every command runs on the bot's own computer.
- Each bot has one folder shared with its own desktop only — **User files** (what you upload in chat), **Projects** (code it builds) and **Claude Code sessions** (read-only there). On the server the bot may write only there, in the Brain and in its small notes; links planted in the shared folder cannot lead it to other files.
- Controlling one of your own devices is approved on that device.
- Vault passwords are encrypted at rest (AES-256-GCM) and are typed into the bot's desktop without ever being sent to the model.

AI agents make mistakes. Review what your bots do, keep approvals on for anything that matters, and read the
[terms of use](https://witbox.avitwil.io/terms.html).

## Build from source

```bash
git clone https://github.com/avitwil/WitBox && cd WitBox
apps/android/build.sh            # Android SDK + JDK 21
apps/desktop/build.sh            # Rust, mingw-w64, WebKitGTK dev packages
packaging/build-release.sh       # → dist/ (tarball, installers, apps)
./install.sh                     # installs straight from the source tree
```

Layout: `server/` (Node.js, no build step) · `web/` (vanilla ES modules) · `apps/` (Android, desktop, Windows
installer) · `vm/` (the bots' computer) · `tts/` (local voice worker) · `packaging/` · `site/` (the website).

## Uninstall

```bash
witbox uninstall        # asks before deleting your data
```

## Terms and disclaimer

WitBox is free, open-source software provided **"as is", without warranty of any kind**. It runs autonomous AI agents
that can browse, send messages, change files and operate accounts you connect. **You alone are responsible for how you
use it, for what your bots do, and for complying with the terms of the services you connect (including Anthropic's and
Tailscale's).** See the [full terms of use](https://witbox.avitwil.io/terms.html) and the [MIT licence](LICENSE).

The optional Hebrew voice uses the Phonikud and Piper "shaul" models, which are licensed for non-commercial use.

## Created by

**Avi Twil** · [witbox.avitwil.io](https://witbox.avitwil.io) · [witbox@avitwil.io](mailto:witbox@avitwil.io)
