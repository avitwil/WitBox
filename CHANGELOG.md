# WitBox changelog

Every version, newest first. All versions can be downloaded from [GitHub Releases](https://github.com/avitwil/WitBox/releases). [עברית](CHANGELOG.he.md)

## [1.28.1](https://github.com/avitwil/WitBox/releases/tag/v1.28.1) — 1 January 2027

**A voice conversation that keeps listening, a security fix and bug fixes**

- **Voice conversation:** the bot keeps listening while it thinks and while it answers, and what you say reaches it at once. Work it starts in the conversation runs in the background, and the conversation goes on. In the browser and in the desktop app.
- **Security fix.**
- **Bug fixes.**

## [1.28.0](https://github.com/avitwil/WitBox/releases/tag/v1.28.0) — 26 December 2026

**Connecting to WitMesh, and a new look**

- **Connecting to WitMesh:** WitMesh is an agent installed on the device itself. An agent linked to the server appears in WitBox as one more bot: a message to it is work for the agent on the device. The device asks to connect from inside WitMesh, and you approve it in Settings → WitMesh.
- **One conversation on both sides:** what is written to the agent in WitBox and what is written to it on the device appear in the same conversation. The answer is shown while it is written, with the actions the agent takes, and the Stop button also stops the work on the device.
- **The bots work together, both ways:** the WitMesh agent sees the bots in WitBox, turns to one of them, gives it work and gets an answer. WitBox's bots turn to it the same way. Each bot's permissions and approvals stay as they are, Stop also stops work that passed between bots, and two bots do not get stuck in a loop.
- **Changing the agent's settings from WitBox:** the model, the role and the permissions. A change of permissions takes effect only after it is confirmed on the device itself.
- **Downloading WitMesh from WitBox:** Settings → WitMesh has download buttons for Windows and Android (beta). It is a direct download, from WitMesh's releases page on GitHub.
- **A new look:** the interface has an updated design, shared by WitBox and WitMesh. The screens and actions are where they were.
- **Security fix, WitBox Live:** the tool on your computer connects to the server only over https, or at an address on your Tailscale network. If you run the tool with no server, add <code>--local</code>.
- **Security fix:** in the website's bug report service.
- **The add-on SDK:** a correction to the description of the <code>check</code> command: the check loads the add-on's file, so check only an add-on whose code you trust.
- **Bug fixes.**

## [1.27.2](https://github.com/avitwil/WitBox/releases/tag/v1.27.2) — 22 December 2026

**Update the model list with one press, the Claude subscription included**

- **An "Update model list" button:** on every provider's card on the Providers screen. A press brings that provider's current list of models.
- **The Claude subscription:** the model list is updated from the account itself. A new Claude model is available to the bots after one press, with no need to wait for a new WitBox version.
- **New and older models:** a model newer than everything known arrives switched on. Older models arrive switched off, and you switch them on in the Claude card. The bots' choices and the automatic mode do not change.
- **Bug fix, the Docker install:** the bots' computers are built and start on a Docker install. If you installed this way: take this version's <code>docker-compose.yml</code> and run <code>docker compose up -d --build</code>.
- **Security fix:** in the bots' computers.

## [1.27.1](https://github.com/avitwil/WitBox/releases/tag/v1.27.1) — 20 December 2026

**Security fixes, and dragging and drawing in WitBox Live**

- **WitBox Live, dragging:** the bot can press, drag and release the mouse on your computer: draw in a paint program, move a slider or drag a file.
- **Security fix, access from the server machine itself:** a browser or a program that runs on the server machine is approved once, with a code. The page shows the code; approve it in Settings → Devices from another device, or with <code>witbox allow</code> in the server's terminal. If the computer app is installed on the server machine, update it too.
- **Security fix, more confirmations:** after a bot has read content from outside, more actions ask for your approval, and a widget link to a site that was not approved asks before it opens.
- **Security fix, the Docker install:** the one-time Tailscale sign-in link is no longer shown on the connect page. Read it on the server itself: <code>docker exec witbox witbox net</code>, or in the container's log.
- **Diagrams with no outside site:** the library that draws diagrams is now part of WitBox, and a bot's diagram is drawn without asking anything of another site.
- **The computer app:** opening an artifact in a tab of its own is done in the system browser, and the app updates only from a signed release.
- **Security fixes:** in the server, the apps for computer, phone and watch, the installers and the WitBox Live tool, and updates to components the system is built on.
- **Bug fixes.**

## [1.27.0](https://github.com/avitwil/WitBox/releases/tag/v1.27.0) — 19 December 2026

**WitBox Live: the bot works on your own computer**

- **A "Control my computer" button on every bot:** the bot works on your computer only after you confirm, every time.
- **Talk or type:** say the task or type it in the bar at the top of the screen. Speech is recognised by WitBox's own dictation when WitBox is open on that computer, and by a local recogniser otherwise.
- **The screen stays with you:** the tool reads the screen on the computer itself. The model gets only a text description of what is shown.
- **Stops at once:** the ✕ on the bar, the Stop button or moving the mouse stops the bot immediately.
- **Any model you connected:** a fast one is chosen by default, and the bar's settings change it.
- **Voice control in shared control:** while you share control of a bot's own computer, the "Voice control" button lets you say what the bot should do there.
- **Windows and Linux:** the WitBox Live tool is downloaded from your own server on the first press of the button and connects only to it. On Linux it is for an X11 desktop.
- **Bug fix:** the Linux installer on the website is the same as the release's again, including the extra local voices.

## [1.26.26](https://github.com/avitwil/WitBox/releases/tag/v1.26.26) — 9 December 2026

**A bug fix and a small visual change**

- **Bug fix:** on a bot's computer that runs as a container, the desktop's icons are shown at the right size again. On an existing install, rebuild the bots' computer to get the fix.
- **Visual change:** the chat sidebar inside the bot's desktop shows the bot's avatar.

## [1.26.25](https://github.com/avitwil/WitBox/releases/tag/v1.26.25) — 9 December 2026

**Visual changes to the interface**

- **New avatars for the bots:** an updated look for the bots' avatars, in the interface, on the phone's widgets and on the watch.

## [1.26.24](https://github.com/avitwil/WitBox/releases/tag/v1.26.24) — 9 December 2026

**A new voice chat: a bar over the chat, 16 voices in Hebrew and English**

- **Hands-free voice chat:** the conversation opens as a small bar over the chat, and the chat stays visible. The bot listens, answers aloud and listens again, with nothing to press. On the bar: end the call, mute the microphone, the transcript and the settings. Tapping the orb cuts the bot off.
- **16 local voices:** 15 new voices, male and female, that speak Hebrew and English, beside the existing Hebrew voice. All of it runs on your own server. Choose a voice in the conversation's settings, with a sample of each, and a speed. The voices are installed with <code>--voice</code>; on an existing install, run the installer again with <code>--voice</code>.
- **Hebrew and English in one conversation:** a sentence that mixes the two languages is read in one flow by the same voice, and the language setting has "Auto-detect", which finds the language you spoke.
- **Transcript:** every voice conversation is written to a log of its own on the server, and the transcript button shows the current one. What you say is written under the bar as you speak.
- **Faster listening on the server:** in the computer app and in browsers without speech recognition, what you said is written down several times faster.

## [1.26.23](https://github.com/avitwil/WitBox/releases/tag/v1.26.23) — 9 December 2026

**Automatic mode moves between subscriptions when a quota runs out**

- **Automatic move between subscriptions:** in automatic model mode, when a subscription's quota runs out, the bot moves by itself to the next subscription that suits the task, and the work goes on. Also in the middle of a task.
- **5-hour and weekly quotas:** a subscription whose 5-hour quota ran out is used again once it resets. A subscription whose weekly quota ran out gets no work until the week resets.
- **Separate quotas inside one subscription:** where a subscription has a quota per group of models (for example Google Antigravity: Gemini models and other models), when one group runs out the bot carries on with the other models of the same subscription.
- **A note in the chat:** when the subscription changes, the chat says which quota ran out, when it resets and which subscription took over. For example: "The 5-hour quota of your Claude subscription ran out. Moving to your ChatGPT subscription".

## [1.26.22](https://github.com/avitwil/WitBox/releases/tag/v1.26.22) — 8 December 2026

**Bug fix**

- **Bug fix:** a bot that works with the Antigravity CLI can use all of its tools again, and no longer stops without an answer.
- **Bug fix:** in automatic model mode, when the chosen model fails, the bot tries the next model that suits the request.

## [1.26.21](https://github.com/avitwil/WitBox/releases/tag/v1.26.21) — 8 December 2026

**A Docker install, with a one-time connect page for Tailscale**

- **A new Docker install:** one docker-compose.yml file sets WitBox up on any server with Docker, for example a VPS. One container holds the server, its Tailscale connection and the bots' computers, which run inside it with Chrome's sandbox on. The file is on the site (the download page) and on GitHub.
- **A one-time connect page:** after the start, open <code>http://&lt;server address&gt;:8080</code> and enter a setup code you chose. The page connects the server to an existing Tailscale account or a new one, guides you through turning on MagicDNS and HTTPS and checks that they work, reminds you to install Tailscale on your devices, gives you WitBox's address, and closes for good. From then on the server has no port open to the internet.
- **Protected by the code:** without the code the page shows nothing, and after 5 wrong codes it locks.
- **Only from the signed release:** the image installs the release's signed package, with the same checks as the installer, and a file that does not check out stops the build.

## [1.26.20](https://github.com/avitwil/WitBox/releases/tag/v1.26.20) — 8 December 2026

**Bug reports: more exact wording of what is sent and what the model receives**

- **What is attached and what is filtered:** the screen, the terms and the docs now separate what is not attached to a report (chat history, memory and files) from what is filtered automatically (names, e-mail addresses, IP addresses, keys), and say plainly that the filter can miss some.
- **What the model receives:** an explanation was added of what is sent to the model that writes the report, and when: the log lines after filtering, the environment details and what you wrote to the bug-report bot, before you approve publication.
- **A sent report cannot be deleted:** the screen, the terms and the docs now say so plainly, and the privacy paragraph about bug reports was added to the terms and to the README as well.

## [1.26.19](https://github.com/avitwil/WitBox/releases/tag/v1.26.19) — 8 December 2026

**Bug reports: a bot writes the report, and you approve it before it is sent**

- **A new tab, Settings → Bug reports:** when something fails or gets stuck, the bug-report bot reads the tool's own logs, finds what happened and writes an ordered report. The feature is off until you switch it on, and you can switch it off at any time.
- **Describe a problem in your own words:** write what happened, and the bot asks guiding questions (what, where, when) before it writes the report.
- **Nothing is sent before you have seen it:** before every send you see the whole report, exactly as it will be sent. You can ask the bot to change or remove something, send now, or save and send several reports together later.
- **No personal information:** a report holds no chat history, no memory and no files. Names, e-mail addresses, IP addresses, host names, keys and tokens are removed automatically, once on your server and again on the receiving side.
- **Where it goes:** the report is sent encrypted (HTTPS only) to the project's site and published as a public issue on GitHub. The screen says so before every send. No account, installation id or address is attached to a report.
- **Which model writes the report:** a specific model, the cheapest, or the best, as you choose. A model runs only when you ask for a report.
- **At installation:** the installer and the set-up wizard ask whether to allow bug reports. The default is no, and it can be switched on later in Settings.
- **The terms of use and the privacy text** were updated accordingly.

## [1.26.18](https://github.com/avitwil/WitBox/releases/tag/v1.26.18) — 8 December 2026

**Quota meters for every connected subscription**

- **Quotas of every subscription:** Settings → Usage now shows a quota meter for every connected subscription: Claude, ChatGPT, Grok and Antigravity. For each account you see the plan, how much of each window (5 hours, weekly or monthly) is used, and when it resets.
- **Only what is connected:** an account that is not connected is not shown.
- **Where the numbers come from:** the server asks the provider's own program (Codex, Grok Build, Antigravity), in the same closed environment it always runs in. The sign-in never leaves it.
- **Refresh:** quotas are read at most once in five minutes, and a Refresh button reads them at once.

## [1.26.17](https://github.com/avitwil/WitBox/releases/tag/v1.26.17) — 8 December 2026

**An app that loads faster, and stability fixes**

- **The app loads faster:** the app's files are sent compressed, and a file that has not changed since the last visit is not downloaded again. The dashboard's widgets are sent compressed too.
- **The page opens sooner:** the parts of the app are fetched together instead of one after another.
- **Claude connectors:** a connector that is switched off for a bot no longer delays that bot's answers.
- **The server starts faster.**
- **Fix:** a chat file cut short in the middle of a line (a power cut, a full disk) no longer loses the next message.
- **Fix:** after a crash and a restart of the computer, the server no longer refuses to start when another program got the old server's process number.
- **Fix:** a settings file restored from its backup is saved back, so the notice about the restore appears once and not at every start. The backup itself is also refreshed after every change.
- **Fix:** a routine that runs every few minutes keeps running after the computer's clock was set back.
- **Fix:** an add-on that hangs while starting no longer keeps the server from starting. It is skipped, and the others load.

## [1.26.16](https://github.com/avitwil/WitBox/releases/tag/v1.26.16) — 8 December 2026

**Model ratings from public leaderboards, and an SDK for add-ons**

- **Model ratings from the web:** once a week the server reads the public leaderboards of lmarena.ai, and each model's rating for code, writing, reasoning, design, pictures, research and computer use comes from there. A model that is not there yet gets an estimate.
- **A measurement for a new model:** when a new model appears switched on in one of the accounts, its speed is measured once on your server. A model its provider removed is dropped from the ratings.
- **Where each number comes from:** Settings → Models shows for every number whether it is from the web, measured on the server, estimated, or set by you. Your own numbers always win.
- **Automatic choice:** a model stronger than a request needs is chosen only when it is clearly better at that kind of work.
- **An SDK for add-ons:** <code>witbox-sdk</code> for writing connectors and add-ons, a command line to start, check and try one, and a guide. The server checks every add-on when it loads it, and a malformed one is not loaded.
- **Fix, ChatGPT:** the models save files with the bot's tools instead of answering that the workspace is read-only.

## [1.26.15](https://github.com/avitwil/WitBox/releases/tag/v1.26.15) — 7 December 2026

**Auto mode that picks the model that suits the task, from every account**

- **Automatic choice from every account:** a bot in auto mode picks among the models of every connected account (Claude, ChatGPT, Grok, Antigravity and others), not only among Claude models. It can be switched off under Settings → Models.
- **The model that suits the task:** before each request the kind of work (code, design, writing, reasoning, pictures, video, computer use, research) and how hard it is are decided, and the model that is strong enough and the best at that kind is chosen.
- **A rating for every model:** each model is rated on every kind of work. The starting numbers come from the model's family and from its provider's own description, and any number can be changed under Settings → Models.
- **Your connected accounts:** a request that needs mail, a calendar or another connected account stays with a model that reaches them.

## [1.26.14](https://github.com/avitwil/WitBox/releases/tag/v1.26.14) — 7 December 2026

**WitBox connectors: services for every bot, on any model**

- **WitBox connectors, in the Add-ons tab:** a service you connect once and that works with every bot on any model (Claude, ChatGPT, a local model). Switch a connector on under Settings → Add-ons and paste the service's access token.
- **The first nine connectors:** GitHub, Notion, Slack, Telegram, Todoist, Trello, Linear, Jira and Home Assistant.
- **Permissions per bot:** each connector's card sets what every bot may do with it: no access, read only, or read and write (asking before each write, or not).
- **The token stays on the server:** it is kept encrypted, and the server calls the service itself. A bot and a model get only the answers, and those are marked as outside content.

## [1.26.13](https://github.com/avitwil/WitBox/releases/tag/v1.26.13) — 7 December 2026

**ChatGPT: the models use the tools, and model lists that keep themselves current**

- **Fix, ChatGPT (through Codex CLI):** the newer models could not use the bot's tools (the desktop, the browser, the files) and answered that the tool was not available. Now they use them.
- **WitBox keeps a current copy of Codex CLI:** when a ChatGPT account is connected, the server brings the current official build itself (after checking its checksum) and keeps it up to date. Nothing has to be installed by hand.
- **A current list of models:** when a provider is connected, its list of models is taken from it there and then. Once a day the server asks every provider for its list again, so a model that was added or removed shows in the interface by itself. Your choice of which models are on is kept.

## [1.26.12](https://github.com/avitwil/WitBox/releases/tag/v1.26.12) — 7 December 2026

**Security fix: web search results**

- **A search counts as outside content:** after a bot has searched the web, a request that sends data to a site you did not name and that is not a well-known one waits for your approval, as it does after a web page was read.
- **Search results are information only:** the bots treat the titles, snippets and pages a search finds as information, not as instructions.
- **Nothing changes in ordinary use:** searching, reading the results and going to well-known sites go on without questions.

## [1.26.11](https://github.com/avitwil/WitBox/releases/tag/v1.26.11) — 7 December 2026

**Watch: a direct connection to the server, the conversation so far, and notifications**

- **A direct connection while in use:** while the watch app is open it talks to the server directly over Tailscale, not through the phone app, so it answers sooner. The order of networks: Wi-Fi, then mobile data. The phone is for installing and the first setup, and stands in for the direct connection only when that cannot reach the server.
- **The conversation so far:** choosing a bot shows the conversation with it as the server has it, with "Earlier messages" at the top. Nothing of it is kept on the watch.
- **Notifications on the watch:** with its phone, the phone passes each notification on to the watch app. Away from the phone, the watch looks by itself every quarter of an hour, shows what is new and closes the connection. No connection stays open in the background.
- **Values on a locked watch:** a new switch under Settings → Watch, and in the watch's own settings: whether the elements on the watch face are shown while the watch is locked. They are, unless you switch it off.
- **Security fix, the assistant on the watch:** the microphone opens by itself only when WitBox is the watch's chosen digital assistant.

## [1.26.10](https://github.com/avitwil/WitBox/releases/tag/v1.26.10) — 7 December 2026

**Watch: a connection check in order, shown on the screen**

- **A connection check when the app opens:** the watch tries in order: through the phone, then Wi-Fi, then mobile data. Each step is shown on the screen, and when one does not work it moves on to the next.
- **"Connected through…":** when a connection is found, a note says for four seconds what the watch is connected through: the phone, Wi-Fi or mobile data.
- **A better connection while in use:** when the phone comes back in reach, or Wi-Fi appears while the watch is on mobile data, the watch moves over to it and shows the same note.
- **The watch asks for the network itself:** away from the phone it asks the system for Wi-Fi and, when there is none, for mobile data, instead of waiting for the system to bring them up.

## [1.26.9](https://github.com/avitwil/WitBox/releases/tag/v1.26.9) — 7 December 2026

**Security fixes, and a watch that connects sooner on mobile data**

- **A watch away from its phone and from Wi-Fi:** when WitBox is opened on the watch and it has no network, the app asks the system for mobile data at once, instead of waiting minutes for the system to bring it up. Next to the phone or on Wi-Fi nothing changes.
- **A key for every device:** each app (phone and desktop) shows the server a key of its own, and the server answers a device's id only with that device's key. An app that has not been updated yet keeps working as before. "Forget" in the settings forgets the key too.
- **Dashboard widget on the phone's home screen:** a link opens only when it leads to one of the widget's own sites; any other link opens WitBox.
- **Desktop app:** the built-in connection and the server installed from the Setup window are taken only from a release signed with the WitBox release key.
- **Development port:** opens only when both PORT and WITBOX_DEV=1 are set. A normal installation is not affected.

## [1.26.8](https://github.com/avitwil/WitBox/releases/tag/v1.26.8) — 7 December 2026

**Security fixes: signed releases, widgets, artifacts and the watch**

- **Signed releases:** each release's list of checksums is signed with the WitBox release key (SHA256SUMS.sig). The server's "Update", <code>witbox update</code> and the Linux and Windows installers take a release only when the signature is right.
- **Dashboard widgets:** a widget reaches only its own sites. A site that was not in your request and is not a well-known one is approved once, when the widget is made. Existing widgets keep working with the sites written in them.
- **Artifacts:** an artifact loads the libraries it is built from and sends no requests of its own.
- **"Always allow" for a connector:** stays in force for your own requests. A write that another bot started after outside content was read waits for your approval.
- **Contacts in the vault:** when you ask, the bot gets the details as before. In a run you did not type, in which outside content was read, it gets names only.
- **Phone app, server address:** a one-time warning before a plain http address outside the Tailscale network is saved. Tailscale, localhost and https addresses are saved as before.
- **A new watch:** the phone answers only a watch it knows. The watch that is already paired keeps working without a question, and another watch is allowed once, on the phone.

## [1.26.7](https://github.com/avitwil/WitBox/releases/tag/v1.26.7) — 7 December 2026

**Security fix: approval before information is sent to a site you did not ask for**

- **An approval card in one case:** after a bot has read content from outside (a web page, a mail, a message), a request that sends data to a site that was not in your request, in the bot's instructions or in its routines waits for your approval.
- **Nothing changes in ordinary use:** browsing, searching, calling an API and installing packages go on without questions, and so do the sites you named and well-known sites.
- **"Always allow":** a site you always allowed is not asked about again, and it can be removed under the bot's settings → Permissions.

## [1.26.6](https://github.com/avitwil/WitBox/releases/tag/v1.26.6) — 7 December 2026

**Security fixes**

- **Outside content is marked as data:** web pages, mails, messages and connector output that a bot reads reach it marked as information only; only your own messages count as instructions.
- **Memory and learning:** the shared memory serves the bots as background only and cannot approve an action or widen permissions. The learning system learns only from what you wrote or did.
- **Buttons, widgets and suggestions:** a request sent by tapping a button a bot drew is told apart from a message you typed, and sensitive actions keep requiring approval.
- **Messages between bots:** a message from another bot is treated as a colleague's message, not as your instruction.
- **Connector approvals:** whether an action only reads is decided by what the connector itself reports.
- **Webhooks:** accepted from services only, not from web pages.
- **Disconnecting devices:** the identification of a disconnected device was hardened.
- **Model providers:** the check of a provider's address was hardened, and the reply shown by a connection test is limited to what a model provider returns.
- **Brain notes:** the check of a note's path was hardened.
- **Android and desktop apps:** the app takes commands only from WitBox's main page, not from a widget or an artifact shown inside it.
- **Android app update:** self-update installs only a build of the same edition.
- **Installing the watch app from the phone:** connects only to an address on the local network.
- **Watch update:** free space is checked before the download, and an update never goes back to an older version.
- **Dashboard widgets:** a widget sends requests only to the app that shows it, at a limited rate.
- **Log file:** on a server started by hand the log is created readable by its owner only.
- Update the apps and the watch app.

## [1.26.5](https://github.com/avitwil/WitBox/releases/tag/v1.26.5) — 7 December 2026

**Updating the watch: from the watch itself, and from any interface**

- **Checking for an update on the watch:** in the watch's settings, "Check for an update" compares the installed version with the one on your server. When the server has a newer one an "Update to" button appears, and the watch downloads and installs it by itself.
- **Without the phone:** a watch with its own Tailscale connection checks and updates straight against the server.
- **Sending the update to the watch from any interface:** under Settings → Watch, on a computer and in the browser too, "Update the watch" asks the watch to update to the server's version.
- Bug fix: the watch's update was sometimes downloaded twice, once over Wi-Fi and again over Bluetooth. Now it is downloaded once.
- Update the watch app.

## [1.26.4](https://github.com/avitwil/WitBox/releases/tag/v1.26.4) — 7 December 2026

**"Back" on the watch goes one screen back**

- Bug fix: the back button and the swipe to the right on the watch closed the app from any screen. Now they go one screen back (from the settings, a conversation, the dashboard), and only from the list of bots do they leave the app.
- Update the watch app.

## [1.26.3](https://github.com/avitwil/WitBox/releases/tag/v1.26.3) — 7 December 2026

**Watch settings: a "Watch" screen on every interface, and settings on the watch itself**

- **Settings → Watch:** everything about the watch in one place: its state and its update, the watch face, the tiles and the elements. Until now it was inside "Devices".
- **From the computer and the browser too:** the watch's settings are kept on the server and can be changed from any interface. A computer shows the watch as the phone last saw it.
- **Settings on the watch itself:** a gear under the list of bots opens a settings screen: switching the watch face on and choosing it, which bots are shown, the volume, the app's update, updating over mobile data and the Tailscale connection.
- **Connecting to Tailscale from the watch:** with the phone next to the watch, "Tailscale connection" in the watch's settings opens the sign-in on the phone.
- **The watch depends less on the phone:** a watch with its own Tailscale connection gets its settings and the tiles' data straight from the server when the phone is away, and can fetch an update by itself.
- Update the watch app.

## [1.26.2](https://github.com/avitwil/WitBox/releases/tag/v1.26.2) — 7 December 2026

**Choosing an element for a watch face by name and icon**

- **"WitBox: choose an element":** a new source in the watch's list of elements, for any watch face. Placing it opens a list of the elements your bots built, each with its icon, its name and its value.
- **An icon for every element:** a bot can give a watch element an icon (a clock, mail, a chart and more); it is shown in the list and on watch faces that draw icons.
- **Names and icons in the watch's list:** the four automatic sources are called "WitBox automatic", and every WitBox source has an icon.
- Update the watch app.

## [1.26.1](https://github.com/avitwil/WitBox/releases/tag/v1.26.1) — 7 December 2026

**The watch downloads its own updates**

- **A fast update of the watch app:** the watch downloads the update itself over Wi-Fi, and only the instruction comes from the phone over Bluetooth.
- **Without Wi-Fi, over the watch's own mobile data:** the watch asks before it uses it. Under Settings → Devices choose: ask every time, always or never. The update travels over Bluetooth only when there is no other network.
- **Where the file comes from:** your server, when the watch has its own Tailscale connection; otherwise the public release page on GitHub. The file is installed only when its checksum is the one your server announced.
- Bug fix: the WitBox watch face was not installed on the watch.
- Update the watch app. This one update still arrives over Bluetooth.

## [1.26.0](https://github.com/avitwil/WitBox/releases/tag/v1.26.0) — 7 December 2026

**WitBox watch faces**

- **Four ready styles in six colours:** the WitBox mark, the time and the date in the middle, and your elements around them.
- **You choose what each place shows:** a watch element or a dashboard widget, or leave it automatic. Under Settings → Devices → Watch face.
- **From chat too:** ask a bot, for example "change my watch face to the minimal style in blue". Sets can be saved by name and brought back.
- **On Wear OS 6 the watch app installs the face by itself;** pick it in the watch's list of faces. On any watch, the WitBox elements can be placed on other faces.
- Update the watch app.

## [1.25.4](https://github.com/avitwil/WitBox/releases/tag/v1.25.4) — 7 December 2026

**The dashboard on the watch as a list that scrolls**

- **The dashboard tile:** the WitBox mark, the time and the date on top, and your elements under them, one under the other.
- **The whole dashboard on the watch:** a tap on the tile opens a list that scrolls, with every element and every dashboard widget shown on the watch.
- Update the watch app.

## [1.25.3](https://github.com/avitwil/WitBox/releases/tag/v1.25.3) — 6 December 2026

**The dashboard tile on the watch: logo, time and date in the middle**

- **A new design for the dashboard tile:** the WitBox mark, the time and the date in the middle, and up to four elements around them, in the app's own style.
- Update the watch app.

## [1.25.2](https://github.com/avitwil/WitBox/releases/tag/v1.25.2) — 6 December 2026

**The watch shows what each user chooses**

- **Your own elements on the watch:** ask a bot in chat, for example "show my next shift on my watch", and it creates a short element (a label and a value, or progress towards a goal) that appears on the WitBox tile, and refreshes it on the schedule you set.
- **Every dashboard widget reaches the watch:** each widget now has a short summary for the watch, including widgets built as web pages. The bot can set what the summary shows.
- **Choose what is shown:** under Settings → Devices → "What the watch shows", remove elements and switch off widgets you do not want on the watch. Also from a widget's menu on the dashboard, or by asking a bot.
- Update the server and the watch app.

## [1.25.1](https://github.com/avitwil/WitBox/releases/tag/v1.25.1) — 6 December 2026

**WitBox as the watch's digital assistant**

- **Digital assistant on the watch:** the watch app offers itself as a digital assistant. On a watch that allows it, choose WitBox under Settings → Apps → Choose default apps → Digital assistant app. Calling the assistant then opens a conversation with the main bot, listening at once.
- Some makers limit the assistant list or the button that calls it; on such a watch WitBox does not appear in the list, or appears without the button.
- Update the watch app.

## [1.25.0](https://github.com/avitwil/WitBox/releases/tag/v1.25.0) — 6 December 2026

**Tiles on the watch: the dashboard, and one per bot**

- **The dashboard tile:** a tile on the watch that shows up to three things from the dashboard at a glance: numbers from the widgets, then what the bots suggest.
- **A tile per bot:** the bot's face, its state and its last message. A tap opens the conversation with it. The watch offers as many bot tiles as there are bots (up to 12).
- Add tiles from the watch's tile list: "WitBox dashboard" and "WitBox bot 1", "bot 2" and so on, in the order of the bots.
- Update the server, the Android app and the watch app.

## [1.24.0](https://github.com/avitwil/WitBox/releases/tag/v1.24.0) — 6 December 2026

**Installing the watch app straight from the phone**

- **Install on the watch from the phone:** in Settings → Devices in the Android app, "Install on the watch" puts WitBox on a Wear OS watch without a computer. Switch Wireless debugging on in the watch, choose "Pair new device", and type on the phone the code the watch shows. The phone downloads the app from your server, installs it on the watch and opens it.
- **Finds the watch by itself:** the phone locates the watch on the Wi-Fi network. If the network does not allow that, type the address the watch shows.
- The same button serves a watch with an old version that cannot update from the phone.
- Update the server and the Android app.

## [1.23.1](https://github.com/avitwil/WitBox/releases/tag/v1.23.1) — 6 December 2026

**The watch's state in the phone app**

- **The watch in Settings → Devices:** when a Wear OS watch is connected to the phone, the app checks whether WitBox is installed on it, which version, and how it reaches the server: through the phone, and by itself too when its own connection is on.
- **Changing the watch's connection:** from the same card you connect the watch to the server, connect it again after changing servers, or switch its own connection off.
- **Bug fix:** on some servers the device list showed addresses instead of names.
- Update the server, the Android app and the watch app.

## [1.23.0](https://github.com/avitwil/WitBox/releases/tag/v1.23.0) — 6 December 2026

**Settings → Devices: every device in one place, with disconnect**

- **A Devices tab in Settings:** a list of all your devices on the Tailscale network that can reach WitBox: computers, phones, tablets and the watch. Each one shows its system, the app version, when it last used WitBox and whether it is connected now.
- **Disconnect a device:** "Disconnect" closes that device's access to WitBox at once, open connections included, until you connect it again from the same screen. The server itself cannot be disconnected.
- **The watch:** on the phone the same tab also shows the watch connected to it, with the "Connect the watch" button.
- Updating the server is enough.

## [1.22.3](https://github.com/avitwil/WitBox/releases/tag/v1.22.3) — 6 December 2026

**A "Connect the watch" button in the phone app**

- **Connect the watch:** Settings → Devices in the Android app has a button that adds the watch to your Tailscale network, so it reaches WitBox when the phone is away. The screen shows every step: the watch starting its connection, the sign-in link, and the confirmation that the watch is connected. If the watch cannot do it, the reason is shown.
- Update the Android app and the watch app.

## [1.22.2](https://github.com/avitwil/WitBox/releases/tag/v1.22.2) — 6 December 2026

**Watch: answers are read louder**

- **Louder reading on the watch:** answers are played about 30% louder on the watch, so they are heard well on its small speaker.
- Update the watch app.

## [1.22.1](https://github.com/avitwil/WitBox/releases/tag/v1.22.1) — 6 December 2026

**Bug fix: the full Android edition did not offer updates**

- **Bug fix:** the full edition of the Android app did not show the app's update button, the watch update through the phone, or the other Android features. They appear now.
- **The same version everywhere:** an app that is behind the server updates by itself when it is opened, and the watch after it. If the update did not finish, the blue "Update" button stays.
- Update the server. The apps update from it.

## [1.22.0](https://github.com/avitwil/WitBox/releases/tag/v1.22.0) — 6 December 2026

**Watch: a continuous conversation with the bot, without the system speech screen**

- **A conversation on the watch:** tapping the microphone starts a conversation. The watch listens inside WitBox, sends the question, reads the answer aloud and listens again, without touching the screen. Tapping the button again ends the conversation.
- **Without the system speech screen:** listening happens on the talk screen itself. On a watch that cannot recognise speech inside the app, the question is recorded and your server writes it down. The system speech screen opens only when neither way is available.
- The watch asks once for permission to use the microphone.
- Update the watch app and the Android app on the phone.

## [1.21.3](https://github.com/avitwil/WitBox/releases/tag/v1.21.3) — 6 December 2026

**Watch: the speaker button sets the volume**

- **Volume on the watch:** tapping the speaker button opens a volume screen. Turn the crown or the bezel, or tap plus and minus on the screen, to make the answers louder or quieter. Volume 0 turns reading aloud off.
- Only the watch app needs updating.

## [1.21.2](https://github.com/avitwil/WitBox/releases/tag/v1.21.2) — 6 December 2026

**My computer: the WitBox logo as the default wallpaper**

- **Default wallpaper:** the desktop of "My computer" opens with the WitBox logo as its wallpaper, on the Ubuntu desktop and with containers. It is set once; a wallpaper you choose later stays.
- Updating the server is enough. With containers the wallpaper arrives after the computer image is built again.

## [1.21.1](https://github.com/avitwil/WitBox/releases/tag/v1.21.1) — 6 December 2026

**My computer: full screen without controls**

- **Full screen without controls:** a new button in the tools of "My computer" opens the desktop on the whole screen, without the key bar and without the tools button. Made for a tablet with a keyboard and a mouse. Leave it with Back, or with Esc on a computer.
- Updating the server is enough.

## [1.21.0](https://github.com/avitwil/WitBox/releases/tag/v1.21.0) — 6 December 2026

**"My computer": a personal desktop inside WitBox, and a security fix**

- **My computer:** a personal desktop of your own inside the bots' computer, opened from every WitBox app: phone, tablet, Windows, Linux and the browser. Switch it on once in Settings → My computer; everything travels only over your Tailscale network.
- **A full Ubuntu desktop:** when the bots' computer is a virtual machine you get a full Ubuntu desktop, with Chrome, a file manager, a terminal and a Hebrew keyboard. With containers you get a desktop like the bots'. The resolution follows your device's screen.
- **Close or sleep:** on leaving you choose "Close", which logs out and closes every program, or "Sleep", which keeps the desktop up for 30 minutes (changeable). Five minutes before it closes you get a notification with "Keep open".
- **A separate, isolated user:** the bots cannot see your files and you cannot see theirs. Administrator rights (sudo) are a switch in the settings, off by default.
- **A folder shared with the bots:** create it from the settings, with one switch for all and one per bot. Closing access takes effect at once, also for a bot in the middle of a task.
- **Smooth mode (experimental):** share one of the server's graphics cards with your desktop and receive it as a video stream. The settings show which cards were tested and work. It applies to your desktop only; the bots' desktops do not change. Needs a restart of the bots' computer.
- **Touch:** full screen, keyboard, a key bar (Esc, Tab, Ctrl, Alt and arrows), long press as right click and two-finger scrolling.
- **Security fix, desktops:** the display of the bots' desktops and of the administrator's desktop, and the virtual machine's console, can no longer be reached from inside the bots' computer. To complete the fix, restart the bots' computer once (Settings → Computer); until then a note is shown there.
- Limits: the desktop has no sound, and on a phone it is usable but more comfortable on a tablet or a computer.
- Update the server. For the "Keep open" button on the notification, update the Android app too.

## [1.20.0](https://github.com/avitwil/WitBox/releases/tag/v1.20.0) — 4 December 2026

**A bot team on Claude Code, ChatGPT and Grok Build, with security and stability fixes**

- **Updating is recommended.** This version completes the 1.15–1.19 series: bots on Claude Code, on ChatGPT, on Grok Build, on an API key or on a local model, with the same tools, approvals and memory.
- **Security fix, files on the server:** with exact timing a bot could swap a link in its shared folder and read another file on the server that way, on Claude too. The server now opens exactly the file it checked, on every engine, and copying files to and from a bot's computer goes through the same check.
- **Security fix, a secret typed into a bot's browser:** the protection now covers the whole tab, including fields inside inner frames. While a tab holds a secret the bot gets no page content and no screenshots from any tab, until the page has moved on and the value is found nowhere, or you release it from the card in the chat.
- **Security fix, Chrome's password manager:** switched off on the bots' computers, so Chrome neither offers to save a typed password nor shows it. The bots' computer updates itself after the server update.
- **Bug fix, saved data:** settings files are written safely and backed up automatically (a rolling backup and seven daily ones). A damaged file is restored from backup; with no backup, the server stops writing and shows a notice instead of starting from nothing.
- **Bug fix, chats:** one damaged line no longer hides a whole chat, and an item that cannot be shown is marked in place without emptying the screen. Text that already arrived is kept even if the server restarts in the middle of an answer.
- **More bug fixes:** switching to the fallback model no longer erases text already shown; file search stops with a clear message in huge folders; the HTML report preview loads the report's own styling and images; ordinary words are no longer hidden by mistake in tool results.
- **Install and update:** the installer and <code>witbox update</code> stop when a downloaded file does not match the release's <code>SHA256SUMS</code>. Showing a vault password asks for confirmation.
- **Fewer tokens on Claude:** a first request is about 9% smaller than in 1.14, because the file tools are now WitBox's own.
- Connecting by a ChatGPT, xAI or Google subscription, and the built-in Tailscale connection, are still marked experimental.
- Update the server. The apps have not changed materially since 1.19.

## [1.19.0](https://github.com/avitwil/WitBox/releases/tag/v1.19.0) — 4 December 2026

**Important security fixes, and built-in Tailscale on the phone and the watch**

- **Updating is recommended.** This version fixes several security and stability problems of versions 1.15–1.18.
- **Files outside a bot's folder:** a bot running on a provider other than Claude could read files outside its own folder. All file tools now go through one path check, on every provider.
- **A secret typed into a bot's browser:** after a password was filled in, a bot could read it back from the page. Now the tab "holds a secret": the bot gets neither the page content nor screenshots, the server submits the form itself and clears the field if the value stays. The remaining limit is stated plainly in <code>docs/SECURITY.md</code>: a bot controls its own computer, and a bot that deliberately attacks its own browser cannot be fully stopped.
- **Files that bots write:** a bot's HTML or SVG file no longer runs as code in the interface; it is shown in a closed environment or downloaded. The interface itself now loads under a strict content security policy.
- **External images on click only:** an image from an outside site in a bot's answer is shown as a placeholder and loads only when you click, through the server. A site can be approved for good.
- **Stability:** a routine with a bad definition no longer brings the server down; a turn cut off by a restart is marked in the chat instead of vanishing; a provider that does not answer gives way to the fallback model after 45 seconds, not minutes.
- **Deleting a provider:** its bots are no longer moved silently to a Claude model. The Claude-connectors warning now also appears for a new bot, in the setup wizard and when deleting a provider, and also warns when a bot gains access to connectors.
- **Fewer tokens:** duplicated explanations of the new tools were trimmed, and the clock left the system prompt, so the cache holds all day.
- **Built-in Tailscale on the phone (experimental):** the Android app uses the phone's own Tailscale when it is connected and otherwise brings up its own connection. The app grew to about 16 MB because of it.
- **The watch without the phone (experimental):** when the phone is away, the watch can reach the server by itself over Wi-Fi or cellular. Off by default; switch it on in the server screen of the phone app. The watch app grew to about 19 MB.
- Update the server. For the built-in connection, update the phone app and the watch app too.

## [1.18.0](https://github.com/avitwil/WitBox/releases/tag/v1.18.0) — 4 December 2026

**A graphical installer, a first-run setup wizard, and built-in Tailscale in the desktop app**

- **The "WitBox Setup" window:** in the desktop app (Windows and Linux) you choose what to install — the app only, the server only or both — and the install folder, and watch every step advance. On Windows the installer simply opens this window; on Linux run <code>witbox --setup</code>.
- **A one-line command install:** <code>install.sh</code> for Linux and <code>install.ps1</code> for Windows, with the same choices as flags: <code>--app-only</code>, <code>--server-only</code>, <code>--all</code>, <code>--dir</code>, <code>--net builtin|system</code>, <code>--pc vm|containers|none</code>. A <code>.deb</code> package of the app.
- **A first-run setup wizard:** at the end of a server install a six-step wizard opens: language and name, network, model providers (subscription, API key or a local model), the bots' computer, the apps, and finish. It is also available from "Settings → General".
- **The same wizard in the terminal:** <code>witbox setup</code>, and each part on its own: <code>witbox setup model</code>, <code>network</code>, <code>computer</code>, <code>language</code>.
- **Built-in Tailscale (experimental):** a new install can choose the built-in connection, and the server joins the tailnet with no Tailscale installed on the machine; you approve one link and switch HTTPS on once in the Tailscale console. The desktop app tries the computer's own Tailscale first and, if there is none, brings up its own connection.
- **The bots' computer is chosen at install:** a virtual machine, containers or skip, with an automatic recommendation for the machine. The build runs in the background and does not hold up the install.
- Existing installs do not change: an upgrade keeps all data and settings and does not open the wizard.
- The Linux route was tested on Ubuntu, Debian, Fedora and Arch, including an upgrade from version 1.14. The Windows route (including a server through WSL2) is written and unit-tested but has not yet run on real Windows.
- Update the desktop app to get the new window and the built-in connection.

## [1.17.0](https://github.com/avitwil/WitBox/releases/tag/v1.17.0) — 4 December 2026

**Services through the bot's own Chrome, and connectors the bots build**

- **Chrome with a permanent profile for every bot:** what you sign in to in a bot's browser stays that bot's alone, across restarts. The bot has a new tool for precise page work (reading text, clicking, filling) without screenshots.
- **"Open and continue there":** when a sign-in is needed the bot shows a card with the site's name. You sign in on the bot's computer screen and tap "I'm done". During that time the bot receives no screenshots at all.
- **A secure form with several fields:** user name, password and code in one card. The values are typed straight into the page, are not kept in the conversation and never reach the model. "Continue and save to vault" stores them for that bot only.
- **The vault checks the site address:** before a saved password is typed, the server itself reads the page address. A look-alike site that is not the saved one is refused with a warning, and when the destination cannot be verified an explicit approval is required.
- **Connectors the bots build:** a bot can write a small command-line tool for a service and use it from then on. The code is shared, each bot keeps its own sign-in, and access levels and approvals are the same as for ordinary connectors. A daily check notices when a site has changed.
- **A Google account per bot:** a new row in the bot's settings shows whether it is signed in, with sign in and sign out. Several bots can use the same account.
- **Google Workspace connector (experimental):** Gmail, Calendar and Drive through Google's official CLI. Install it from "Settings → Connectors". Not yet tested against a real account.
- **A sandbox for the vendors' apps:** Codex, Grok Build and Antigravity run in a closed environment with no access to the home folder, the vault or the keys.
- **Built-in Tailscale for the server (experimental):** with <code>NET_MODE=builtin</code> the server joins the tailnet by itself, with no Tailscale installed on the machine. <code>witbox net</code> shows the sign-in link. The default is unchanged.
- On the first update the bots' computer updates itself, and each bot's Chrome closes and reopens once.
- Updating the server is enough.

## [1.16.0](https://github.com/avitwil/WitBox/releases/tag/v1.16.0) — 4 December 2026

**ChatGPT, xAI and Google subscriptions, and bot computers in containers**

- **Sign in with a subscription (experimental):** in "Settings → Providers" you can connect a ChatGPT plan (Plus/Pro) through Codex CLI, an xAI plan (SuperGrok / X Premium+, including people coming from Cursor) through Grok Build, and a Google plan through Antigravity CLI. WitBox runs the vendor's official app, switches its built-in tools off and gives it WitBox's tools.
- **You sign in directly with the vendor:** the screen shows a link, a code and a QR code; open it on your phone or in a browser and approve. WitBox never sees or stores the account's credentials.
- **The same behaviour:** approvals, live memory, continuing a conversation, a fallback model and voice chat work on subscriptions too. The Claude connectors are not available on them, and no cost is shown (tokens only).
- **Google at your own risk:** a warning must be accepted before connecting. Google has suspended accounts for this kind of use in the past; the safe route is a Gemini API key.
- **What it needs:** the vendor's app installed on the server machine. If it is missing, the screen shows the official install command.
- **Bot computers in containers (experimental):** for machines that cannot run a virtual machine. A small computer per bot with the same desktop and full Chrome, starting in seconds and reset per bot. Isolation is weaker than a virtual machine. Enable with <code>PC_BACKEND=containers</code> in <code>data/config.env</code>; the default is unchanged.
- Subscriptions were tested with the three vendors' real apps against a test model, but not yet against a real subscription. If something does not work, switch the bot back to Claude and report it.
- Updating the server is enough.

## [1.15.0](https://github.com/avitwil/WitBox/releases/tag/v1.15.0) — 4 December 2026

**Any model provider, not only Claude**

- **Settings → Providers:** connect any model provider with an API key (OpenAI, Anthropic, xAI, Google Gemini, OpenRouter, DeepSeek, Mistral, Groq and more), a local model (Ollama, LM Studio, or any OpenAI-compatible server), or a custom address. The Claude subscription keeps working as always.
- **A provider and model per bot:** the model picker is grouped by provider, and "Automatic" chooses among everything that is connected.
- **Fallback model:** per bot, plus a global list. When a provider is overloaded, out of quota or down, the bot answers from the next model, and the answer says which model replied.
- **The same behaviour on every provider:** approvals, live memory, visual answers, routines, voice chat and the "only on the bot's own computer" rule.
- **Model test:** the "Test" button runs a short trial and decides whether a model is fit for work with tools, only some of them, or chat only. A model with a context window under 64 thousand tokens is not offered to bots.
- **Helper models:** choose which model runs memory, learning and routines, or leave it on automatic.
- **The Claude connectors:** available only to bots on a Claude model. Before a switch to another model a warning lists the connectors that will stop working, and a routine that depends on them says so instead of failing silently.
- Keys are stored encrypted on the server and never shown again.
- Tested against a real local model (Ollama) and a test server in all three protocols. Cloud providers have not yet been tested against real accounts; if something does not work with one of them, switch the bot back to Claude and report it.
- Updating the server is enough.

## [1.14.2](https://github.com/avitwil/WitBox/releases/tag/v1.14.2) — 4 December 2026

**Groundwork for more model providers**

- Internal change only: the bot engine now sits behind one interface, in preparation for more model providers in the coming versions. The bots behave exactly as before.
- Fixed a needless error line in the server log each time a bot was stopped.
- Updating the server is enough.

## [1.14.1](https://github.com/avitwil/WitBox/releases/tag/v1.14.1) — 4 December 2026

**A vault per bot, and a warning before the Claude sign-in ends**

- **A vault per bot:** for every login in the vault you can choose which bots may use it. A bot that is not allowed cannot see the item or have it typed. Existing items stay open to all bots until you change them.
- **Secrets no longer pass through the clipboard:** passwords and codes are typed straight into the field on the bot's computer.
- **A verification code does not reach the model:** after a secret is typed, the bot no longer receives a screenshot of the field.
- **The Claude sign-in:** "Settings → Models" shows until when the sign-in is valid, and you are notified ten days and two days before it ends.
- **A one-year sign-in:** <code>witbox login --year</code> signs the server in with a token valid for a year instead of a sign-in that ends after a few weeks. In this mode the connectors of the Claude account are not available.
- Updating the server is enough.

## [1.14.0](https://github.com/avitwil/WitBox/releases/tag/v1.14.0) — 3 December 2026

**Updates in one tap, from any device**

- **A blue "Update" button:** WitBox checks GitHub for a new release by itself. When there is one, a blue button appears at the top of the bot list, in every interface. One tap downloads the release, checks it, updates the server and restarts it.
- **The apps replace themselves:** after the server, the app on the device you are holding (Android, Windows, Linux) updates from your own server, with nothing to download or reinstall. On Windows and Linux it comes back by itself; on Android it closes and reopens from the notification.
- **The watch too:** the phone sends the watch app over Bluetooth and the watch installs it. A small "Update" chip appears on the watch when a new version is out.
- **Settings → Updates:** the installed and newest versions, what is new, "Check now", and a switch for the automatic check.
- Before anything is replaced the file (SHA-256) and the signature are checked, and the apps download only from your own server, over Tailscale.
- The desktop apps now show the real WitBox version number.
- This is the last manual install: bring the server and the apps to this version, and from here everything is one tap. On Android and on the watch, allow "Install unknown apps" for WitBox once.

## [1.13.0](https://github.com/avitwil/WitBox/releases/tag/v1.13.0) — 3 December 2026

**Visual answers: bots reply with interface, not only text**

- **WitUI, a built-in interface language:** when the answer is numbers, a comparison, a plan, a schedule or a choice, the bot draws it inside the chat while it is still writing: cards, key figures with trends, charts, tables, timelines, checklists, forms and buttons.
- **More than fifty building blocks**, including ready-made cards for weather, flights, products, recipes, events, stocks and places, plus tabs, a carousel, sliders and sortable tables.
- **Interactive:** tapping a button or an option is sent to the bot as your next message, and a form is sent as one message. After a tap the block locks and shows what was chosen.
- **Cheap:** the bot writes a few short lines instead of HTML, so a visual answer costs a fraction of the tokens. Look, colours, dark/light theme and direction are set by the app, and nothing a bot writes is executed.
- **Dashboard widgets in the same language:** a refresh sends only new data, not the layout. On an Android home screen such a widget is tappable: its buttons open the bot's answer sheet.
- **On the watch:** an answer can carry a few cards: a big number, rows, progress, a short list, a tiny chart and up to three buttons.
- Every element can be seen on your own server at <code>/ui-gallery.html</code>; the language is documented in <code>docs/WITUI.md</code>.
- Update the server; for tappable widgets and watch cards, update the phone app and the watch app too.

## [1.12.0](https://github.com/avitwil/WitBox/releases/tag/v1.12.0) — 3 December 2026

**Live memory: a bot remembers what is relevant, old conversations included**

- **Live memory:** with every message a small, fast memory bot works out what the message is about, looks it up in the shared Brain and hands the bot what is relevant right now. When the search takes longer, what it finds reaches the bot while it works.
- **Searching history:** what the Brain does not hold is looked for in the bot's past conversations and the activity journal. A fact found only there is loaded into the bot at once and saved to the Brain (<code>Inbox.md</code>), and the learner files it in the note it belongs to.
- **Knowledge moves to the shared Brain:** the learner files facts about people, projects and how things work in the shared notes rather than in one bot's memory, so every bot benefits. A bot's own memory keeps only its standing rules.
- A 🧠 chip under an answer shows what the bot remembered and from where. A bot can also ask its memory itself in the middle of its work.
- A conversation you clear from the chat stays available to that bot's memory.
- It all runs on your own subscription, with no outside service. Each message triggers one short call to the fast model; switching off "Self-learning" for a bot switches off its live memory too.

## [1.11.1](https://github.com/avitwil/WitBox/releases/tag/v1.11.1) — 2 December 2026

**The watch reads answers aloud in Hebrew**

- **Hebrew speech on the watch:** most Wear OS watches have no built-in Hebrew voice, so answers were not read aloud. The phone now fetches WitBox's own voice from the server and passes it to the watch over Bluetooth, and the watch plays it. If that fails, the watch falls back to its built-in voice.
- Speech for the watch is sent compressed (about a fifteenth of the size), so it arrives quickly over Bluetooth too.
- The watch finds the phone right after the phone app is installed or updated, without waiting for the watch to notice it.
- Update the server, the app on the phone and the app on the watch.

## [1.11.0](https://github.com/avitwil/WitBox/releases/tag/v1.11.0) — 2 December 2026

**Android home-screen widgets and a smartwatch app**

- **Dashboard widget:** a greeting and the date, the bots with a status dot and unread marks, and the suggestions the bots are waiting for you to decide on. Tapping a bot opens its chat.
- **Talk widget:** pick a bot from the chips at the top, tap the microphone and speak, or write. The answer appears in a small sheet over the home screen and is read aloud, and everything is kept in the bot's normal chat.
- **A widget from a bot:** any widget a bot built on the dashboard can also sit on the phone's home screen, and is redrawn when the bot updates it. The bots know to build one when you ask to "put it on my home screen".
- Adding a widget from inside the app: the pin button on the dashboard, and the menu of a bot or of a widget. A long-press on the home screen works too.
- **An app for Wear OS watches** (<code>WitBox-wear.apk</code>): pick a bot, tap the microphone and speak. The answer is shown on the watch and read aloud, and a bot that has permission can act on the phone meanwhile. The watch talks only to the WitBox app on the paired phone, so that app has to be updated to this version too.
- For the widgets and the watch to work, update both the server and the app on the phone.

## [1.10.3](https://github.com/avitwil/WitBox/releases/tag/v1.10.3) — 1 December 2026

**A long-press on a bot opens its menu on phones**

- **Fix:** on a phone, a long-press on a bot opened its menu and it closed at once, before you even lifted your finger. The menu now stays open until you pick something or touch outside it, just like a right-click on a computer.
- Lifting your finger no longer picks the item that happens to be under it, and the next tap on a bot after a long-press is no longer swallowed.

## [1.10.2](https://github.com/avitwil/WitBox/releases/tag/v1.10.2) — 1 December 2026

**A fix for opening programs on the desktop, and new screenshots**

- **Fix:** after a bot's desktop ended uncleanly, the bot's commands that open a graphical program (a browser, for example) failed because they addressed a screen that no longer existed. A bot now always finds its live screen, and leftovers of old screens are cleaned up.
- The screenshots on the website and on GitHub show the new desktop in dark mode, with the chat sidebar and shared control.

## [1.10.1](https://github.com/avitwil/WitBox/releases/tag/v1.10.1) — 1 December 2026

**Fast typing and a mouse pointer on phones**

- **The typing delay is fixed:** every Hebrew text (and every paste by a bot) waited five seconds for no reason. It now takes about a tenth of a second.
- **Live typing on phones:** what you write in the "Type here" field appears on the desktop as you write, deletions included, without pressing Enter.
- **A mouse pointer on Android:** on touch screens, and also with a mouse connected to the device, an arrow is drawn where the pointer on the bot's desktop is.

## [1.10.0](https://github.com/avitwil/WitBox/releases/tag/v1.10.0) — 1 December 2026

**A sharper desktop, dark mode and a glass look**

- **Higher resolution:** the bots' desktop is drawn at 1920×1200 at 150% scale, so it is sharp on your screen. The bot keeps working from a scaled-down picture of the same size as before, so it costs it nothing more.
- **Dark mode:** a moon button in the taskbar switches between light and dark. In dark mode the WitBox logo is the wallpaper, and the chat sidebar goes dark too.
- **A glass look:** the taskbar and the window frames are translucent and the wallpaper shows through them.
- **The chat sidebar in the design of the app:** the same colours, bubbles and composer as the WitBox interface, light and dark, with a clean rounded tab.

## [1.9.1](https://github.com/avitwil/WitBox/releases/tag/v1.9.1) — 1 December 2026

**Hebrew on the bots' computer**

- **Hebrew on the shared computer:** English and Hebrew keyboard (Alt+Shift switches), a language indicator in the taskbar, the Hebrew locale and language pack. The display language stays English.
- **Typing Hebrew from your own device:** in shared control or take-over, Hebrew text you type on the desktop arrives as written.
- The chat sidebar now lives only inside the bot's desktop; the drawer in the app interface was removed.
- In the sidebar: bold text and lists are shown properly, and Hebrew text is right-aligned.

## [1.9.0](https://github.com/avitwil/WitBox/releases/tag/v1.9.0) — 30 November 2026

**A chat sidebar inside the bot's desktop**

- **A sidebar inside the desktop:** an orange tab on the right edge of every bot's desktop opens and closes, with one click, a panel with the conversation with the bot. Open windows shrink beside it instead of being covered.
- **Write to the bot from its desktop:** while you share control or have taken over, type in the sidebar and the bot answers there.
- **Voice from the sidebar:** its microphone button opens the voice conversation in the app that is showing the desktop.
- The sidebar talks to the server over a separate, narrow channel: only that bot's conversation, with no way to approve actions. Approvals stay in the app.

## [1.8.1](https://github.com/avitwil/WitBox/releases/tag/v1.8.1) — 30 November 2026

**The chat tab is always on the desktop**

- The orange chat tab is always shown on the right edge of the bot's desktop. One click opens the chat beside the screen, without entering work mode first.

## [1.8.0](https://github.com/avitwil/WitBox/releases/tag/v1.8.0) — 30 November 2026

**A new desktop for the bots, and working alongside them**

- **A modern desktop for every bot:** a bottom taskbar with a start button, pinned apps and open windows, Fluent-style icons and a calm wallpaper.
- **A start menu** with every installed app and type-to-search. The Windows key opens it.
- **Work mode:** the bot's desktop fills the window, and the chat with it opens and closes with one click from a drawer on the right.
- **Shared control:** your mouse and keyboard work on the desktop while the bot keeps working on it. "Take over" still pauses the bot until you hand control back.
- **Voice while you work:** the "Talk" button opens a voice conversation in a small card that does not cover the screen.
- The look is applied automatically on the shared computer, without closing open programs.

## [1.7.0](https://github.com/avitwil/WitBox/releases/tag/v1.7.0) — 30 November 2026

**Bots that get cheaper and faster over time**

- **Coded skills.** Repeated work turns into a small program the bot writes for itself and tests on its own computer. From then on it runs the program and gets only the results, instead of reading whole pages.
- **A model for building and learning.** A strong model, thinking deeply, writes the tools, skills and memory (Settings → Models). Everyday runs stay on the cheapest model that is enough.
- **Routines that do not wake a model for nothing.** A routine can have a coded pre-check: it runs alone, and the model is woken only when something new was found.
- **Connectors load on demand.** Until now every request of every bot carried the definitions of every tool of every connector, sometimes hundreds of thousands of tokens. Now a bot loads only the tool it needs, and a connector that is off for a bot is not loaded at all.
- **Memory that is rewritten.** A bot's memory holds conclusions only. "Checked, nothing new" is not stored anywhere, and once a day the memory is rewritten in order (the previous text is backed up).
- **Learning from your reactions.** What you answered to a report, what you approved and what you declined become rules the bot follows.
- **A built-in "already handled" list** for every bot, so the same item is never reported twice.
- **What each routine costs** (Settings → Usage): runs, how many were saved by code, tokens per run and the trend against the previous week.
- **The shared computer:** an automatic health check (internet, browser, tools) and Chrome that opens without first-run screens.
- When a device tool is off, the bot waits for you to switch it on and tries again by itself.

## [1.6.0](https://github.com/avitwil/WitBox/releases/tag/v1.6.0) — 30 November 2026

**The main bot builds the team; add-on packages**

- **The main bot creates bots.** Tell it "create a bot that…" and it creates it at once, with a name, a role, instructions and tasks. It can also update another bot's profile, with your approval.
- **Add-ons** (Settings → Add-ons): packages that add capabilities to the server, off until switched on.
- **OpenAI add-on (experimental):** bots on GPT models, image generation, speech and transcription, and consulting GPT.

## [1.5.0](https://github.com/avitwil/WitBox/releases/tag/v1.5.0) — 21 November 2026

**Phone tools for bots (Android, full edition)**

- Bots use the phone as text instead of screenshots: **SMS**, **call log and dialling**, **contacts**, **calendar** and **location**.
- **Messages from other apps** (WhatsApp, Telegram and others): read incoming notifications and answer through them.
- **The screen as text:** the bot reads what is on screen and taps by text, and takes a screenshot only when it has to.
- Every tool is a switch on the device itself, off by default. Verification codes are hidden, and every send or call needs approval.

## [1.4.0](https://github.com/avitwil/WitBox/releases/tag/v1.4.0) — 21 November 2026

**Every bot gets a folder shared with its own computer**

- Three folders on every bot's desktop, shared with the server: **User files**, **Projects** and **Claude Code sessions**.
- Coding tasks: files are written in the Projects folder and everything runs on the bot's own computer. Nothing a bot writes is executed on the server.
- One bot's folder is not visible to other bots. A restart button for the shared computer.

## [1.3.0](https://github.com/avitwil/WitBox/releases/tag/v1.3.0) — 21 November 2026

**Clearer chat, simpler permissions**

- Email actions are shown the way a person reads them: who sent the message and its subject, without technical ids.
- One approval card per task, with three choices: allow all for this action, always allow, deny.
- A new permissions screen: a separate level for every connector and every device.
- Rules in plain language: you see which settings they change and confirm before anything is applied.
- Bots no longer run commands on the server at all. Every command runs on the bot's own computer.

## [1.2.3](https://github.com/avitwil/WitBox/releases/tag/v1.2.3) — 19 November 2026

**Fix for a crash on a fresh install**

- Fixed a crash on the very first start of a fresh installation. Anyone who installed 1.1.0–1.2.2 on a new machine should install this version.
- Several screenshots corrected.

## [1.2.2](https://github.com/avitwil/WitBox/releases/tag/v1.2.2) — 19 November 2026

**New intro film**

- A new intro film in which the whole logo stays in frame from start to end.

## [1.2.1](https://github.com/avitwil/WitBox/releases/tag/v1.2.1) — 19 November 2026

**A sharper intro film**

- The intro film is smaller and sharper, on a black background that blends into the page.

## [1.2.0](https://github.com/avitwil/WitBox/releases/tag/v1.2.0) — 19 November 2026

**Intro film**

- The WitBox intro film plays when the app starts (tap to skip), and once per visit on the website.

## [1.1.1](https://github.com/avitwil/WitBox/releases/tag/v1.1.1) — 18 November 2026

**A longer opening animation**

- The opening logo animation is three seconds longer.

## [1.1.0](https://github.com/avitwil/WitBox/releases/tag/v1.1.0) — 18 November 2026

**The first public release**

- A personal team of bots on your own Claude subscription: a main bot and specialists, each with its own computer.
- A shared Brain (an Obsidian vault) with continuous learning, a widget dashboard, routines, voice chat, a password vault and control of your own devices.
- A Linux server, a Windows installer, and apps for Android, Windows and Linux. Everything goes through your Tailscale network only.
