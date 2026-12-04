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
- **Loopback listeners.** A few helpers listen on 127.0.0.1 only: the channel of the chat sidebar inside the bots'
  desktops (port 47810; a per-bot token opens that one bot's conversation, cannot answer approvals), the first-run
  wizard on a new install (a random port, a one-time key in the link, closed for good when setup is finished), and
  the virtual machine's RDP, SSH and VNC forwards. None is reachable from another machine.

## 2. What a bot can and cannot do

- **No commands on the server.** A bot's shell, browser and programs run on the bot's own computer, as an
  unprivileged user. There is no switch that lets a bot run commands on the server. The per-bot "admin rights"
  switch is sudo on the bot's *own* computer.
- **Files on the server.** A bot's file tools are confined to its own workspace and the shared Brain. One folder per
  bot is shared with that bot's desktop only (user files, projects, sessions).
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

## 3. Secrets you type for a bot

Two ways to sign a bot in, from the more to the less protective:

1. **"Open and continue there"** (the hand-off card): you sign in yourself on the bot's desktop. While you hold
   control the bot does not see the screen, and it gets back only the site's address and title.
2. **The secure form** in the chat, and **the vault**: the server types the value straight into the page in the
   bot's browser.

For the secure form and the vault, WitBox guarantees this much:

- The value is never sent to the model by WitBox and is never stored in the chat history.
- Vault passwords and provider API keys are encrypted at rest (AES-256-GCM) with a key that stays on the server
  (`data/vault.key`), and are never sent back to a client app.
- A vault item is typed only when the page open in the bot's browser belongs to the site the item was saved for. The
  server reads the address itself: the host must be the saved one or a subdomain of it, over https (http only when
  the item was saved with `http://`), and on the saved port when the item names one. A look-alike address is
  refused. An item whose "site" is not an address (for example "my bank") cannot be checked this way; the approval
  card then shows you the page that is open.
- By default every use of the vault asks for your approval, showing the saved site and the page that is open. This
  can be changed per bot (always / ask / never).
- What "Continue and save to vault" stores belongs to the bot that asked for it only. Items you add yourself in
  Settings → Vault are available to every bot that is allowed to use the vault.
- While a typed value is on the page, the tab is "held": the bot's browser tool and the helper on its computer refuse
  to return or script that page's content, and screenshots of it are withheld. The server itself submits the form
  right after typing (Enter, or a button the bot named). If the page still holds the value after that, the server
  empties the fields it typed (unless you approved leaving it). Everything the browser tools return is also filtered
  for the value and its simple encodings.

**The limit.** A bot controls its own computer and its own browser. These measures stop accidental and casual
read-back (a model that "just checks the field", an injected instruction that asks for the field's value) and shrink
the window to moments, but a bot that sets out to attack its own browser between the typing and the submit (talking
to the browser's debugging port directly, replacing the helper, installing an extension, reading process memory) can
obtain what was typed into *its* browser. So can a malicious or compromised page: its own scripts see their own
form, and so does the site after the submit. That cannot be fully prevented. In that case the value would reach the
model provider and the chat history. So: the secure form and the vault keep secrets away from a bot that behaves,
and from the conversation; they are not a barrier against a bot that has been turned against you. For accounts that
matter, prefer the hand-off card, keep vault approval on "ask", give each bot only the logins it needs, and use a
second factor that the bot does not hold.

## 4. What bots produce

- **Files are not active content.** In the current version a file a bot wrote is never rendered as part of the app:
  it is downloaded, or shown in an isolated viewer that has no access to the app or its API. Artifacts and HTML
  widgets run in a sandboxed frame.
- **External images** in a chat are not loaded when the message is drawn. They load after you click (per site; you can allow a site for good, in that browser), and are then
  fetched through your server (`/api/img`), so the remote site sees neither your device nor a request you did not make.
- **External links** open in a new tab, without a referrer.
- **Visual answers** (WitUI) are data, not code; nothing in them is executed.

## 5. Other vendors' command-line apps

A bot on a ChatGPT, Grok or Google subscription is run by that vendor's own program on the server (experimental).
Its built-in tools are switched off and it gets WitBox's tools instead.

- Where bubblewrap works, the program runs in a sandbox: a file system of its own with its own home and program,
  no access to your home folder, to WitBox's data, the vault or the keys; the network stays open, since it must
  reach its vendor.
- Where bubblewrap does not work (not installed, or the system forbids unprivileged user namespaces), the program
  runs as the server's user, with that user's access to files. Settings → Providers → the connection says which of
  the two applies (`sandboxed` in the API).
- To refuse to run without the sandbox: `CLI_SANDBOX=require` in `data/config.env`, then `witbox restart`.
- bubblewrap is installed by the installer's root step, not by the in-app update: on a server first installed
  before 1.18 run `witbox update` once.

## 6. The bots' computer

| | Virtual machine (`--pc vm`) | Containers (`--pc containers`, experimental) |
|---|---|---|
| What separates a bot from the server | A separate machine with its own kernel (QEMU/KVM) | Linux namespaces on the server's own kernel: a rootless podman container per bot, with a seccomp profile and memory and process limits |
| What separates bots from each other | A Linux user per bot on one shared machine | A container per bot |
| Who the bot is on the server if it breaks out | It must first break out of the virtual machine | The unprivileged account the server runs under; root inside the container is an unprivileged id outside |
| The server's loopback | Reachable from the machine (the sidebar channel is protected by its token; other services you run on the server's loopback are reachable too) | Not reachable, except the one sidebar port |

Containers are weaker than a virtual machine: a vulnerability in the kernel or in the container runtime is enough to
reach the server's account, where the data folder is. Use the virtual machine where the machine can run one, and keep
the server's kernel updated when you use containers. Both kinds of computer have full internet access.

## 7. What leaves the server

- A bot's conversation, with whatever it read while working, goes to the provider of the model that bot runs on, and
  to the services the bot uses. A local model keeps it on your machine.
- The server checks GitHub for new releases. The apps talk only to your server.
- There is no WitBox cloud and no telemetry.

## Reporting a problem

Write to [witbox@avitwil.io](mailto:witbox@avitwil.io). Please do not open a public issue for a vulnerability before
it is fixed.
