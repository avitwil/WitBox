# WitBox security model

What protects a WitBox server, and where each protection ends. WitBox runs autonomous agents that browse the web and
act in your accounts; no setting makes that risk-free. This page is meant to help you decide what to trust a bot with.

[עברית](SECURITY.he.md)

## 1. Who can reach the server

- The server listens on a private unix socket (`data/server.sock`, mode 600). It opens no port on any network
  interface.
- From your devices it is reached only over your Tailscale network, by HTTPS: through `tailscale serve` when the
  server uses the machine's Tailscale, or through WitBox's own tailnet device (`witbox-net`) with the built-in
  network (experimental). Tailscale Funnel is never enabled, so nothing is published to the internet.
- **Identity.** Every request that arrives from the tailnet carries the Tailscale login of the device's user, set
  by Tailscale (or by `witbox-net`, from the tailnet's own records) and not by the client. Only the logins listed as
  owner are served (the first one is detected at first start; Settings → General shows it). Everyone else on the
  tailnet gets 403. Devices that are shared into your tailnet under another login, and tagged devices, are refused.
- **The server machine itself is trusted, by design.** A request that reaches the socket directly, without passing
  through the tailnet, is treated as the owner's: this is how the `witbox` command works. The socket is readable
  only by the account the server runs under. Anything that runs as that account (or as root) on the server machine
  can therefore control WitBox. Do not run WitBox under an account you share.
- **What listens on the server machine, and what guards it.** Nothing listens on another machine's reach. On the
  machine itself:
  - the server: a unix socket in the data folder, only for the account it runs under (above);
  - the chat sidebar's channel of the bots' desktops: 127.0.0.1, port 47810 (`WITBOX_DESK_PORT`); a per-bot token
    opens that one bot's conversation and cannot answer approvals;
  - the first-run wizard of a new install: 127.0.0.1, a random port, opened by the key in its link (valid until setup
    is finished, also across restarts — keep that link to yourself), closed for good afterwards;
  - with the virtual machine: QEMU's forwards of the machine's RDP and SSH (127.0.0.1, ports 13389 and 10022), which
    end at the machine's own login (each account's password, the administrator's key), so they open nothing a program
    inside the machine could not open on its own loopback;
  - unix sockets only, in folders only the server's account can enter: every desktop's VNC (bots, administrator, your
    own desktop; `data/run`), the machine's console (`data/run/vm-console.sock`) and its monitor (next to the disk),
    the bots' private channels to the engines and the voice helper (`data`). The virtual displays the desktops are drawn
    on (Xvfb) have no TCP port either;
  - a development server started with `PORT=` and `WITBOX_DEV=1` (both are needed) also answers on 127.0.0.1 at that port, as the owner. Never set it on a
    machine the bots use.

  The bots' virtual machine reaches the server's whole loopback (QEMU's NAT presents it as 10.0.2.2 and fec0::2;
  section 6), which is why each TCP listener above asks for its own key or token. A second wall inside the machine
  (a firewall loaded by its setup) lets the accounts of bots and people reach only the chat sidebar's channel there;
  root inside the machine — a bot with administrator rights — is not limited by it, but finds the same keys and tokens
  in the way. A machine started by an older version keeps its console on a loopback TCP port until its next restart:
  `witbox status` and Settings → Computer say so.

**Disconnecting one device.** Settings → Devices lists your devices on the tailnet and lets you disconnect any of them except the server. The server recognises a device by its tailnet address, which the tailnet proxy sets and a client cannot choose; a disconnected device is refused and its open connections are closed, until you connect it again from that screen. The device stays on your Tailscale network itself: to remove it from there, use the Tailscale admin console. Requests made on the server machine are never refused this way, so a mistake can always be undone from the server.

**A key for every device.** Each app (phone and desktop) makes a key of its own once and shows it on both of its
sockets (`/ws/notify` and `/ws/device`). The server remembers the first key a device shows (as a hash) and from then on
answers that device's id only with that key, so one device cannot connect as another. An app from before 1.26.9 keeps
working without a key until it shows one. "Forget" in the settings forgets the key too. A watch is answered by the
phone only when the phone knows it: the watch that is already paired keeps working, and another watch is allowed once,
on the phone.

**From the server machine itself.** The tailnet front names the device a connection came from and signs it with that
device's owner. A connection that starts on the server machine, to the server's own tailnet address, is therefore
signed with your login whoever on that machine made it — also a program inside a bot's computer, whose traffic leaves
through the server machine's network. Two walls stand there. The bots' computers have a firewall that refuses every
address of the server. And the server serves such a request only when it carries a key you approved once: a browser
on the server machine gets a page with a six-character code instead of the app, a program (the WitBox Live tool) shows
its code in its own window. The desktop app needs one approval only: once its page is approved, the page approves the
app's own two sockets with the code the server named for them. You approve by typing the code in Settings → Devices on another device, or by
`witbox allow CODE` in a terminal on the server. The server keeps a digest of the key, never the key; the list of
approvals is on the same screen and each can be taken back, which also closes its open connections. Requests on the
server's own socket (the `witbox` command) are not asked: only the server's own user reaches it. Webhooks are not held
here either; each has its own secret key. `WITBOX_LOCAL_GATE=off` in `data/config.env` switches the approval off.

## 2. What a bot can and cannot do

- **No commands on the server.** A bot's shell, browser and programs run on the bot's own computer, as an
  unprivileged user. There is no switch that lets a bot run commands on the server. The per-bot "admin rights"
  switch is sudo on the bot's *own* computer.
- **Files on the server.** A bot's file tools (Read, Write, Edit, Glob, Grep, on every engine: on the Claude engine
  WitBox serves its own instead of Claude Code's) and its copy tool `pc_copy`, in both directions, are confined to its
  own workspace and the shared Brain, under the same rules. A path is judged by where it really leads, and the server
  then opens exactly the file it checked: folder by folder, never through a link, so a link that the bot's computer
  swaps into its shared folders between the check and the use is refused. One folder per bot is shared with that
  bot's desktop only (user files, projects, sessions).
- **Approvals.** Write actions through connectors, sending from your phone (SMS, calls, replies), use of the vault,
  and control of one of your devices ask first by default. Text in a chat is never treated as an approval. Device
  control is approved on the device itself.
- **The Brain and skills are shared.** Every bot reads the same Brain, and a skill that one bot saved, code
  included, is used by the others. A bot that has been misled can therefore write notes or a skill that other bots
  will later follow. Skill code runs only on a bot's computer, never on the server. Review the Brain's skills from
  time to time, as you would review scripts someone else wrote for you.
- **Bots read untrusted content.** Web pages, e-mails and documents can contain instructions aimed at the bot
  (prompt injection). The protections on this page limit what such instructions can reach; they do not stop a bot
  from being misled.
- **Outside content is marked as data.** Web pages, mail, messages, web search results (titles, snippets and the pages
  found) and what connectors return reach a bot marked as information only; only your own messages count as
  instructions. A message from another bot is treated as a colleague's message, not as yours; a request sent by
  tapping a button a bot drew is told apart from a message you typed; the shared memory serves as background only and
  cannot approve an action or widen a permission; the learning system learns only from what you wrote or did.
- **Sending data out after reading outside content.** After a bot has read outside content (a page, a mail, a
  message, a search), a request that sends data to a site that was not in your request, in the bot's instructions or
  in its routines, and is not a well-known site, waits for your approval on a card. Browsing, searching, calling an
  API, installing packages, the sites you named and well-known sites go on without questions. A site you chose to
  always allow is not asked about again; it can be removed under the bot's settings → Permissions.
- **"Always allow" for a connector** stays in force for your own requests. A write that another bot started after
  outside content was read waits for your approval. Whether an action only reads is decided by what the connector
  itself reports.
- **Contacts in the vault.** When you ask, the bot gets the details. In a run you did not type, in which outside
  content was read, it gets names only.
- **WitBox connectors** (Settings → Add-ons) hold the service's access token on the server, encrypted with the vault
  key. A bot and a model never get it: the server makes the calls itself, to the connector's own address only, and the
  answers reach the bot marked as outside content.
- **Add-ons run inside the server**, with the server's rights; they are not sandboxed. Every add-on is off until you
  switch it on. Install only packages you trust ([SDK](SDK.md)).

## 3. Secrets you type for a bot

Two ways to sign a bot in, from the more to the less protective:

1. **"Open and continue there"** (the hand-off card): you sign in yourself on the bot's desktop. While you hold
   control the bot does not see the screen, and it gets back only the site's address and title.
2. **The secure form** in the chat, and **the vault**: the server types the value straight into the page in the
   bot's browser.

For the secure form and the vault, WitBox guarantees this much:

- The value is never sent to the model by WitBox and is never stored in the chat history.
- Vault passwords, provider API keys and the access tokens of WitBox connectors are encrypted at rest (AES-256-GCM)
  with a key that stays on the server (`data/vault.key`); an API key saved by a version before 1.15 is moved out of `state.json` into an encrypted
  connection at the first start. Provider API keys are never sent back to a client app: it only learns whether a key
  is set. A vault password is shown only to the signed-in owner's own interface (Settings → Vault, the eye button),
  on request and after a confirmation; the answer is not cached, and the field is emptied again when it is hidden or
  closed.
- A vault item is typed only when the page open in the bot's browser belongs to the site the item was saved for. The
  server reads the address itself: the host must be the saved one or a subdomain of it, over https (http only when
  the item was saved with `http://`), and on the saved port when the item names one. A look-alike address is
  refused. An item whose "site" is not an address (for example "my bank"), or is a whole public suffix (for example
  `github.io` or `co.il`), cannot be checked this way; the approval card then says that the destination could not be
  verified and shows you the page that is open.
- By default every use of the vault asks for your approval, showing the saved site and the page that is open. This
  can be changed per bot (always / ask / never).
- What "Continue and save to vault" stores belongs to the bot that asked for it only. Items you add yourself in
  Settings → Vault are available to every bot that is allowed to use the vault.
- **The tab holds it.** From the moment the server types a secret, that tab "holds" it, and while any tab of the
  bot's browser holds one, the bot gets no page content from any tab (its browser tool and the helper on its computer
  refuse to read or script pages) and no screenshot of its desktop. The hold belongs to the tab, not to a field:
  frames and shadow roots are covered, and a page that empties its field or copies the value elsewhere does not end
  it. It ends only
  - when the page moves on (its top document goes to another address, or is replaced) and the server finds none of
    the values it typed in any field or in the text of any frame;
  - right after the typing, when the page did not move on: the server empties the very fields it typed into, frame by
    frame, and then finds the value nowhere. A field the page emptied itself, a copy elsewhere, a frame or a closed
    shadow root that cannot be read: the hold stays;
  - when you release it on the chat card ("The bot's browser tab still holds the password you typed": **Release**
    empties the fields and closes the tab if the value is still there; **Keep protecting** leaves it held), or when
    the tab is closed.

  The server submits the form itself right after typing (Enter, or a button the bot named) and tells the bot what
  really happened. A value you approved leaving in the page ("keep") stays there for 10 minutes at most; then it is
  taken back and you are told.
- **When the destination cannot be read** (a computer set up before the browser channel existed, Chrome running
  without it, the focus not on a web page), the value is typed through the desktop after a card that says the
  destination could not be verified. The server then looks at every tab for it and holds the tabs that have it; when
  it cannot look, the whole browser is held (no page content, no screenshots) until a look finds the value nowhere or
  you release it.
- **Chrome's password manager is off** on the bots' computers (by policy): no "Save password?" bubble that could show
  a typed password in a screenshot, no saved passwords, no address or card autofill, no leak check. Passwords a
  profile saved before this are deleted once.
- Tool results are also filtered for the typed values and their simple encodings (letter case, reversed, spaced,
  base64, hex, URL encoding). Values shorter than 6 characters and very common ones ("123456", "password") are not
  filtered, because they occur in ordinary text. A value is filtered for the turn it was typed in; a vault password of
  8 characters or more for as long as the server runs.

**The limit.** A bot controls its own computer and its own browser. These measures stop accidental and casual
read-back (a model that "just checks the field", an injected instruction that asks for the field's value) and shrink
the window to moments, but a bot that sets out to attack its own browser between the typing and the submit (talking
to the browser's debugging port directly, replacing the helper, installing an extension, reading process memory) can
obtain what was typed into *its* browser. So can a malicious or compromised page: its own scripts see their own
form (they can keep a copy and then move on), and so does the site after the submit. A malicious page is outside this
guarantee. That cannot be fully prevented. In that case the value would reach the
model provider and the chat history. So: the secure form and the vault keep secrets away from a bot that behaves,
and from the conversation; they are not a barrier against a bot that has been turned against you. For accounts that
matter, prefer the hand-off card, keep vault approval on "ask", give each bot only the logins it needs, and use a
second factor that the bot does not hold.

## 4. What bots produce

- **Files are not active content.** In the current version a file a bot wrote is never rendered as part of the app:
  it is downloaded, or shown in an isolated viewer that has no access to the app or its API. Artifacts and HTML
  widgets run in a sandboxed frame.
- **Artifacts** load only the libraries they are built from and send no network requests of their own.
- **Dashboard widgets** reach only their own sites. A site that was not in your request and is not a well-known one
  is approved once, when the widget is made. A widget sends requests only to the app that shows it, at a limited rate.
  On the phone's home screen a widget's link opens only when it leads to one of the widget's own sites.
- **External images** in a chat are not loaded when the message is drawn. They load after you click (per site; you can allow a site for good, in that browser), and are then
  fetched through your server (`/api/img`), so the remote site sees neither your device nor a request you did not make.
- **External links** open in a new tab, without a referrer.
- **Visual answers** (WitUI) are data, not code; nothing in them is executed.

## 5. Other vendors' command-line apps

A bot on a ChatGPT, Grok or Google subscription is run by that vendor's own program on the server (experimental).
Its built-in tools are switched off and it gets WitBox's tools instead.

- **Codex CLI is fetched by the server.** When a ChatGPT subscription is connected, the server downloads the official
  Codex build (the platform package of `@openai/codex`) from registry.npmjs.org into its own folder, takes it only when
  its SHA-512 is the one the registry lists, and keeps it current. `WITBOX_CLI_CODEX` (a program of your own) or
  `WITBOX_CLI_NO_UPDATE` switches this off. Grok Build and Antigravity are installed by you.

- Where bubblewrap works, the program runs in a sandbox: a file system of its own with its own home and program,
  no access to your home folder, to WitBox's data, the vault or the keys; the network stays open, since it must
  reach its vendor.
- Where bubblewrap does not work (not installed, or the system forbids unprivileged user namespaces), the program
  runs as the server's user, with that user's access to files. Settings → Providers → the connection says which of
  the two applies (`sandboxed` in the API).
- To refuse to run without the sandbox: `CLI_SANDBOX=require` in `data/config.env`, then `witbox restart`.
- **The vendor's sign-in is a plain file.** Each program keeps its own sign-in (its tokens) in its own home,
  `data/cli/<name>/` (for example `data/cli/codex/`), a folder only the server's account can open (mode 700). WitBox
  does not encrypt these files, unlike API keys. They go wherever `data/` goes, so treat a backup or copy of `data/`
  as a secret. A sign-in code you paste in the app passes through the server on its way to the program.
- bubblewrap is installed by the installer's root step, not by the in-app update: on a server first installed
  before 1.18 run `witbox update` once.

## 6. The bots' computer

| | Virtual machine (`--pc vm`) | Containers (`--pc containers`, experimental) |
|---|---|---|
| What separates a bot from the server | A separate machine with its own kernel (QEMU/KVM) | Linux namespaces on the server's own kernel: a rootless podman container per bot, with a seccomp profile and memory and process limits |
| What separates bots from each other | A Linux user per bot on one shared machine | A container per bot |
| Who the bot is on the server if it breaks out | It must first break out of the virtual machine | The unprivileged account the server runs under; root inside the container is an unprivileged id outside |
| The server's loopback | Bots' accounts reach only the sidebar channel (protected by its token); root inside the machine — a bot with administrator rights — reaches the whole loopback, including other services you run there | Not reachable, except the one sidebar port |

Containers are weaker than a virtual machine: a vulnerability in the kernel or in the container runtime is enough to
reach the server's account, where the data folder is. Use the virtual machine where the machine can run one, and keep
the server's kernel updated when you use containers. Both kinds of computer have full internet access.

### Your own desktop ("My computer")

Off until you switch it on in Settings → My computer. Then:

- **Who opens it.** The same as the rest of WitBox: only your tailnet identity, over the existing desktop route
  (`/ws/vnc/mypc`) or, in smooth mode, the video stream (`/ws/mypc/stream`). No new port is opened anywhere: the
  desktop's own VNC is a unix socket in a folder only the server's account can enter, like every desktop's. Every change needs the app's request header, like every other change.
- **Its own account.** On the virtual machine it is a Linux user of its own (`owner`), not in the bots' group, with a
  home folder only it can open; bots' homes are closed to it, and so is the bots' shared folder. A firewall rule
  inside the machine refuses this user any connection to the server: the addresses under which the machine reaches
  the server's loopback (10.0.2.2 and, over IPv6, fec0::2) and every address the server has on its networks (LAN,
  tailnet, container bridges), taken again each time your desktop opens. So your desktop cannot talk to WitBox's own
  channels. On containers it is a separate container with no forwarded port of the server's loopback; like the bots'
  containers, it can still reach the server's other addresses on your networks, as any machine there could. Its
  password is random, sealed with the vault key on the server, and handed to the desktop connection on standard input,
  never as a program argument.
- **No bot control.** No chat sidebar and no browser channel run on your desktop: a bot cannot read or drive your
  browser. Administrator rights (sudo) are off unless you switch them on; the switch changes only while your desktop
  is closed.
- **Administrator rights cut both ways.** With them on, your user is root of the whole bots' computer: it can read
  every bot's files, drive their desktops and lift its own firewall — the separation above then holds by your choice
  only. The other way round, on the virtual machine a bot with administrator rights is root of the same machine and
  can read your home folder and watch your desktop. Give a bot administrator rights there only if you would also give
  it your desktop. (On containers a bot's rights end at its own container.)
- **The folder you share with bots.** Each bot that you allow sees it through a mount of its own, as itself; files it
  creates there belong to you. Links are followed as the bot, so a link to your home folder (or to another bot's) is
  refused. Closing ends the mount at once (virtual machine) or shuts the folder's gate and stops any program of that
  bot that is inside it (containers); the server's own file tools follow the same switch at every call. A bot with
  administrator rights on containers would be root of its own container: closing then also takes the folder out of
  that container, and it returns when that computer starts again.
- **Smooth mode.** The graphics card is shared with the virtual machine (virtio-gpu with OpenGL), not handed over;
  inside, the device belongs to a group that only your user is in, so bots keep rendering in software exactly as
  before. Sharing a card means a graphics driver of the server now handles commands that come from inside the
  machine — one more way in, which is why the mode is off by default. On containers the card's render device is
  given to your container only.

### Your real computer ("Control my computer", WitBox Live)

Nothing of this runs until you install the tool on a computer and press **Control my computer** in a bot's chat. Then:

- **Every session needs your confirmation.** The server starts a session only for a press that was confirmed in the
  app, and the tool acts only inside a session. Closing the bar (✕), the Stop button or moving the mouse ends the
  bot's actions at once; no click or key goes out after that.
- **The screen is read on your computer.** The tool turns it into a text map there (accessibility information, local
  text recognition as the fallback) and only that text goes to the server and on to the model you chose. There is no
  way to send a picture or a video of the screen through this channel, and nothing of the screen is stored.
- **The tool talks only to your server**, over the same connection as the apps: the address it was downloaded from,
  with the same sign-in check as every other request. It accepts no instructions from anywhere else.
- **What the bot can do there is what you can do.** It works with your mouse and keyboard, in your session, with your
  rights. A window that runs as administrator is not operated unless the tool does too. Give it tasks the way you
  would hand your keyboard to someone, and stay at the computer while it works.
- **What is on the screen can mislead the model.** The model reads the text of the window in front of it, and a page
  or a message written to deceive it could steer what it does next. The tool limits this: the model is told to ask
  you before it sends a message, deletes for good, pays or changes a security setting (an instruction to the model,
  not a lock), the tool never types into a field the system marks as a password, it removes card numbers
  from what it sends, it carries out at most six actions per answer and twenty rounds per task, and Stop, ✕ or a
  move of the mouse ends everything. These are limits, not a guarantee: keep an eye on the screen while it works,
  and do not leave it working on pages you do not trust.
- **The tool keeps its own log on your computer** (`live.log` in its settings folder): the steps it took, including
  text it typed and what it heard. It stays on that computer.
- **A record is kept on the server** (`data/live/sessions.jsonl`): who started a session, on which computer, each
  task and its result as the model worded them (the screen's text itself is not recorded, but a result may quote
  from it). Beside it, `data/live/tool.log` holds what the tool reported about itself (connection, errors).
- **Keys the tool will not press, or asks you about first.** It never presses the combinations that lock the
  computer or switch the user, and a combination that opens a launcher, a run box or a terminal needs your yes on
  the bar. While a password field has the focus it refuses every key that would type a character or paste.
- **Speech**: with WitBox open on the same computer, the page's dictation hears you (the browser's recogniser, as in
  the rest of WitBox) and sends the text; otherwise the tool recognises speech locally. The sound does not pass
  through the server.

## 7. What leaves the server

- A bot's conversation, with whatever it read while working, goes to the provider of the model that bot runs on, and
  to the services the bot uses. A local model keeps it on your machine.
- The server checks GitHub for new releases, and takes a release only when its `SHA256SUMS.sig` (ECDSA P-256, the
  WitBox release key) is right. Its network connection (the system Tailscale or `witbox-net`) talks to Tailscale's
  coordination and relay servers, as every Tailscale device does.
- The server also makes these requests of its own, none of which carries chats, files or memory: Codex CLI from
  registry.npmjs.org (only with a ChatGPT subscription); the public model leaderboards of lmarena.ai, once a week,
  through Hugging Face's dataset server (datasets-server.huggingface.co; a plain read of a public dataset, nothing
  about the server or its owner is sent); each connected model provider's list of models, once a day; and the services
  of the WitBox connectors you switched on, when a bot uses them.
- The apps talk to your server. Besides that, the built-in connection of the Android and desktop apps (Tailscale
  inside the app) talks to Tailscale's coordination and relay servers too. Dictation in
  the Android app uses Android's speech recognition, and in a browser that has a speech API the browser's own (in
  Chrome, Google's service); only where there is none (Firefox, the desktop app) does the recording go to your server
  to be transcribed. Your server transcribes and speaks locally (whisper.cpp with `--stt`, the local Hebrew voice),
  unless a voice add-on you installed has taken over speech: that add-on uses its own service. Without a server voice
  the device's own voice reads the answers.
- **Bug reports** (off unless you switch them on: in the installer, the setup wizard or Settings → Bug reports).
  While they are on, a failure the server notices is only recorded and offered to you; no model runs and nothing is
  sent until you ask. A report is written with your own model account (tokens), from evidence that is cleaned
  before the model sees it. Before anything is sent you see the exact report that a send transmits, field by field and
  as the raw data, and nothing that is not shown is sent. It holds a description of the problem, cleaned lines from
  the server's log, the WitBox version, OS, architecture, Node version, how it is installed, the kind of provider and
  model involved and how often it happened; for a problem you describe, also your conversation with the bug-report
  bot. Chat history, the Brain (memory) and files are not attached to a report. Names, e-mail addresses, IP addresses, host names, keys and tokens are filtered out automatically twice, on your server and again on the receiving side, but the filter can miss some, which is why you review every report before it is sent. It travels only over HTTPS (certificate
  checked, no redirect followed) to witbox.avitwil.io, which files it as a **public** issue at
  github.com/avitwil/WitBox; there it stays under GitHub's terms, and a report that was sent cannot be deleted. No account, installation id or address is attached to a report, and the receiving
  side keeps no addresses: only a salted hash that changes daily, for rate limiting.
- There is no WitBox cloud, and WitBox itself sends no telemetry (a bug report, above, is sent only when you approve it). The vendors' programs that run the bots are started
  with their own opt-outs switched on: Claude Code with `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING` and
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` (no usage telemetry, no error reports, no auto-update checks); Codex
  with `analytics.enabled=false`; Grok Build with its telemetry, trace upload and error reporting off; Antigravity
  with `--disable-telemetry`. Not covered: what a vendor records on its own servers about the requests themselves
  (the model calls, the sign-in), and anything a vendor's program sends that it offers no switch for.

## Reporting a problem

Write to [witbox@avitwil.io](mailto:witbox@avitwil.io). Please do not open a public issue for a vulnerability before
it is fixed.
