# Installing WitBox

WitBox has two parts. The **server** is where the bots live: one machine that stays on. The **app** is a window that
connects to a server; install it on as many devices as you like (or just use a browser). You can install either one
or both, on Linux and on Windows, with a graphical setup or from a terminal.

[עברית](INSTALL.he.md)

## 1. The routes

### Graphical
Download the WitBox app from the [latest release](https://github.com/avitwil/WitBox/releases/latest) and open it:

| System | File |
|---|---|
| Windows | `WitBox-Setup.exe` (per user, no administrator rights). Also: `winget install AviTwil.WitBox` once the package is accepted. |
| Debian / Ubuntu / Mint / Kali | `witbox-app_<version>_amd64.deb` → `sudo apt install ./witbox-app_<version>_amd64.deb` |
| Fedora | `witbox-app-<version>-1.x86_64.rpm` → `sudo dnf install --nogpgcheck ./witbox-app-<version>-1.x86_64.rpm` (the package is not signed) |
| openSUSE | the same `.rpm` → `sudo zypper install --allow-unsigned-rpm ./witbox-app-<version>-1.x86_64.rpm` |
| Any Linux | `witbox-linux-x86_64` (run it as it is; needs GTK 3 and WebKitGTK 4.1), or `./install.sh --app-only` |

The `.rpm` names its dependencies the way Fedora does (`gtk3`, `webkit2gtk4.1`). It has been tried on Fedora only; on
openSUSE and on the RHEL family those names may not resolve. If the package manager refuses it, use
`./install.sh --app-only` or the plain `witbox-linux-x86_64` and install GTK 3 and WebKitGTK 4.1 from your
distribution. The `.rpm` is built only when the release machine has `rpmbuild`, so a release may come without one.

In the app choose to set up a server on this computer (or start the setup window directly: `witbox-app --setup` on
Linux after installing a package or `--app-only`, `./witbox-linux-x86_64 --setup` for the plain file,
`WitBox.exe --setup` on Windows). The setup window asks the same questions as the installer below, runs it, shows
each step, asks for the administrator password once, and then opens the setup wizard.

### One line in a terminal

```bash
# Linux
curl -fsSL https://witbox.avitwil.io/install.sh -o install.sh && bash install.sh
```
```powershell
# Windows (PowerShell)
irm https://witbox.avitwil.io/install.ps1 | iex
```

Both ask what to install (server, app or both) and where, download the latest release from GitHub and check every
file they download from it against the release's `SHA256SUMS` before using it. They fail closed: a file that does not
match, is not listed, or comes from a release without `SHA256SUMS` is deleted and the install stops (only the app's
optional network helper is then left out instead). `witbox update` checks the `install.sh` it downloads against the
`SHA256SUMS` of the same release before running it.

From 1.26.8 the release's `SHA256SUMS` is itself signed by the publisher (`SHA256SUMS.sig`, ECDSA P-256), with a key that
is kept on neither GitHub nor this website. The installers, `witbox update` and the server's own "Update" take a release
only when that signature is right, so a release counts as WitBox's because of the key and not because of where it was
downloaded from. The public key is in the installers and in `server/release-key.mjs`. To check by hand:
`openssl base64 -d -A -in SHA256SUMS.sig -out sig.bin && openssl dgst -sha256 -verify release-key.pem -signature sig.bin SHA256SUMS`.
A copy that follows another repository (`WITBOX_REPO`) names its own public key in `WITBOX_RELEASE_KEY` (a PEM file),
or goes by the checksums alone.

### Manual
Download `install.sh` and `witbox-linux-x86_64.tar.gz` from the release page into one folder and run `./install.sh`
there. With the package next to it the installer does not download WitBox itself. It still needs the internet; a
server install fetches:

| What | From | When |
|---|---|---|
| System packages (table below) | your distribution's repositories | always |
| Node.js 24, a private copy | nodejs.org (checked against its `SHASUMS256.txt`) | when the folder has none |
| The server's Node modules (`npm ci`) | the npm registry | always; the package does not carry `node_modules` |
| noVNC (the live view of the bots' desktops) | github.com/novnc | when missing |
| The Tailscale installer | tailscale.com | only with `--net system`, when Tailscale is not installed |
| `uv` and the voice models (the Hebrew voice, and 15 Hebrew and English voices) | astral.sh, PyPI, huggingface.co | only with the local voices (`--voice`; the default when the language is Hebrew) |
| whisper.cpp (source) and its speech model | github.com, huggingface.co | only with `--stt` |
| Codex CLI (for a ChatGPT subscription) | registry.npmjs.org (checked against the SHA-512 the registry lists) | by the server, not the installer, when a ChatGPT subscription is connected |
| The bots' computer: an Ubuntu image and the programs in it | cloud-images.ubuntu.com (virtual machine) or docker.io (containers), then Ubuntu's package repositories and the programs' own sites (Chrome from Google, the icon theme from GitHub) | when the computer is built (section 4) |

What is checked: WitBox's own release files (against the release's `SHA256SUMS`, as above), Node.js (against
nodejs.org's `SHASUMS256.txt`), the Node modules (npm checks them against the hashes in `package-lock.json`) and the
system packages (by your package manager). **Not checked beyond HTTPS:** noVNC (the fixed version 1.6.0, from
GitHub's source archive), the Tailscale and `uv` install scripts (run as downloaded), the Python packages of the
voice (fixed versions, from PyPI), the voice and speech models from huggingface.co, and the whisper.cpp source.
Files you put next to `install.sh` yourself are used as they are — there is nothing to compare them with; the
installer says so. Check them first: `sha256sum -c --ignore-missing SHA256SUMS` in that folder.

So an install on a machine without internet access does not work. Codex CLI (for a ChatGPT subscription) is
downloaded and kept current by the server itself, from the npm registry, after checking its checksum. Grok Build and
Antigravity are **not** installed by WitBox: when you connect such a subscription, the Providers screen shows the
vendor's own install command and you run it yourself.

### Docker

For a server that runs Docker, for example a VPS. One container holds the WitBox server, its own Tailscale
connection (the built-in network) and the bots' computers, which run as containers inside it. Nothing of the bots
shows in the host's `docker ps`, and `docker compose down -v` removes all of it.

1. Download [`docker-compose.yml`](../docker-compose.yml) (the site has the same file:
   <https://witbox.avitwil.io/docker-compose.yml>).
2. Choose a **setup code**: at least 10 characters, not a password you use anywhere else. It is used once.
3. Start it. In a terminal: `SETUP_CODE='choose-a-long-code' docker compose up -d`. In a Docker control panel: paste
   the file and set `SETUP_CODE` among its environment variables.
4. Open `http://<server address>:8080` and enter the code. The page then:
   - tells you where to read the one-time Tailscale sign-in link: on the server itself (`docker exec witbox witbox net`,
     or the container's log). Open the link and sign in to an existing account, or create a new free one (on the first
     sign-in Tailscale creates the account and its network). WitBox never sees the password;
   - shows which account the server joined (with "this is not my account" to start over);
   - guides you through turning on MagicDNS and HTTPS on the Tailscale DNS page, and checks by itself until the
     server's certificate is ready;
   - reminds you to install Tailscale on your phone and computer with the same account;
   - gives you WitBox's address (`https://witbox.<your tailnet>.ts.net`), and when you press Done it closes for good.

**How the page is protected.** Whoever signs the server in first decides which network it joins, and the first
account on that network becomes WitBox's owner. The page travels over plain HTTP, so the sign-in link itself is never
sent to it: it is written only to the container's log and shown by `witbox net`, which need access to the server. The
page shows nothing before the code. Every wrong code waits two
seconds, only one is checked at a time, and after 5 wrong codes the page locks; it opens again only with a new
`SETUP_CODE` and a restart. After Done (or 30 minutes after the server is fully reachable on your network) nothing
listens on port 8080 any more, and the page never opens again on this data, whatever the settings say. If your
provider has a firewall, open port 8080 for the connect step only and close it afterwards.

**Without the page.** Put a Tailscale auth key in `TS_AUTHKEY`: the server joins your network by itself.

**Privileges.** To run the bots' computers inside it (each in its own user namespace, with its own memory limit and
Chrome's sandbox on), the container needs `SYS_ADMIN`, `SYS_PTRACE`, `/dev/net/tun`, `systempaths=unconfined` and
`apparmor=unconfined`. It is not `privileged` and does not get the host's Docker socket. The ids inside the bots'
containers map to unused ids (100000 and up), never to a user of the host. Note that this is a different trust model
from a regular Linux install, where the server runs as your own user with rootless podman: in the container, podman
runs as the container's root.

**First start.** The image installs the release's signed package (the same checks as `install.sh`; a file that does
not check out stops the build). The bots' computer image is then built inside the container, in the background,
about 10 minutes; Settings → Computer shows when it is ready.

**Updating.** Take the new version's `docker-compose.yml` and run `docker compose up -d --build` (or Redeploy in the
control panel). The app's own "update" button does not apply to a Docker install. **Removing:** `docker compose down -v`
removes the container, the bots' computers and all data.

## 2. The Linux installer

Run it as your normal user, never as root: the bots run under your account.

```
./install.sh [--server-only | --app-only | --all] [options]        ./install.sh --help
```

| Option | Meaning |
|---|---|
| `--server-only`, `--app-only`, `--all` | What to install. Asked when missing. With `--yes` and no mode: the server (so `witbox update` and older scripts keep working). |
| `--dir DIR` | The server's folder (default `/opt/witbox`). With `--app-only`: the app's folder. |
| `--app-dir DIR` | The app's folder (default `~/.local/opt/witbox`). `--autostart` starts the app at login; `--no-autostart` does not (the default). |
| `--net builtin\|system` | How the server joins your Tailscale network (below). |
| `--pc vm\|containers\|none\|auto` | The bots' computer (below). `auto`: the best this machine can run. `--no-vm` keeps the choice but builds nothing now (build it later with `witbox setup computer`). |
| `--vm-ram GB`, `--vm-cpus N` | Memory and CPU cores for the shared virtual machine (default: half of the machine's, 4–16 GB and 2–6 cores). |
| `--lang he\|en`, `--name NAME` | Interface language, and how the bots call you. |
| `--skip-claude` | Do not offer the Claude sign-in during the install. |
| `--voice` / `--no-voice`, `--stt` | The local voices for voice chat, Hebrew and English (about 2.2 GB); server-side speech recognition. Run the installer again with `--voice` to add the voices to an existing install. |
| `--bug-reports` / `--no-bug-reports` | Allow bug reports or not (written to `data/config.env` as `WITBOX_BUG_REPORTS=1` or `0`). A new install with a terminal asks (default: no); without a terminal nothing is asked and they stay off until switched on in Settings → Bug reports. A report is only ever sent after you read and approve it. |
| `--yes` | Ask nothing, take the recommended defaults, do not wait for sign-ins. |
| `--net-wait SEC` | How long to wait for the network sign-in (default 900; 0 with `--yes`). |
| `--service systemd\|process\|none` | A systemd service (default); a plain background process where there is no systemd (containers, WSL without systemd); or start nothing (`--no-service` is the same as `none`). |
| `--deps-only` | Run only the root block (system packages, services, the `witbox` command) and stop. |
| `--root-steps …`, `--root-done` | Run the root block separately, as root, and tell the installer it was done (see Troubleshooting). |
| `--progress-json` | Machine-readable progress, for a graphical caller. |
| `--uninstall` | Remove WitBox. Your data is kept unless you confirm deleting it. With `--app-only`: only the app. |

**Root is needed once during the install.** System packages, the install folder, the two systemd units, one sudoers
rule and the `witbox` command are one block at the start. In a terminal it runs through `sudo`. The app install
(`--app-only`) needs no root.

The sudoers rule lets your user run exactly these without a password, and nothing else: `systemctl start`, `stop`
and `restart` of `witbox`, and the same three of `witbox-vm`, one service per command. That covers most service
commands — the installer's own restart, `witbox restart`, `witbox login`, and the snapshot and reset of the shared
computer from Settings. These may still ask for your password:

- `witbox start` and `witbox stop`: they name both services in one `systemctl` command, which the rule does not match;
- `witbox uninstall`, and `witbox update` (it runs the installer, root block included);
- with `--net system`: `sudo tailscale up` and, on some machines, publishing with `tailscale serve`.

All prompts of the installer, of `witbox setup` and of `witbox net` are in English, also with `--lang he`; the
language option sets the language of the app.

**Running it again upgrades.** Data in `data/` is never touched, and the network and computer choices stay as they
are unless you pass `--net` or `--pc`. An install made before these choices existed keeps the system Tailscale and
its virtual machine.

**The Update button is not the installer.** The blue Update button in the app (and Settings → Updates) replaces
WitBox's own files and the server's Node modules, and restarts the server. It does not run the root block, so it
installs no system packages and does not touch the services or the `witbox` command in `/usr/local/bin`. Run the
installer once more — `witbox update` does it: it downloads the latest `install.sh`, checks it against that
release's `SHA256SUMS` and runs it over your install, keeping your data and choices — in these cases:

- **A server first installed before 1.18.** Its `witbox` command is an old copy without `witbox setup` and
  `witbox net`, and `bubblewrap` was not among the packages, so the sandbox for other vendors' command-line apps is
  missing unless bubblewrap happened to be installed. After `witbox update`, Settings → Providers shows for each
  subscription whether its app runs in a sandbox.
- **Changing the network or the bots' computer.** `./install.sh --net builtin` or `--pc containers` (from the install
  folder, with `--dir` when it is not `/opt/witbox`). Editing `NET_MODE` or `PC_BACKEND` in `data/config.env` by hand
  is not enough: containers need podman, passt, the sub-uid and sub-gid ranges and linger, which only the root block
  sets up, and a switch to the built-in network leaves the old `tailscale serve` rule in place.
- **A release whose notes say that it needs new system packages.**

### What gets installed, by distribution

| | Always | With `--pc vm` | With `--pc containers` |
|---|---|---|---|
| Debian / Ubuntu / Kali / Mint (apt) | ca-certificates, curl, tar, xz-utils, openssl, socat, openssh-client, ffmpeg, procps, python3, bubblewrap | qemu-system-x86, qemu-utils, xorriso, xvfb, x11vnc, xdotool, xclip, imagemagick, and FreeRDP as `freerdp3-x11` (or `freerdp2-x11` where that is what the distribution has) | podman, passt, uidmap, slirp4netns |
| Fedora / RHEL family (dnf) | ca-certificates, curl, tar, xz, openssl, socat, openssh-clients, procps-ng, python3, bubblewrap; ffmpeg as `ffmpeg-free` (or `ffmpeg`) | qemu-kvm, qemu-img, xorriso, xorg-x11-server-Xvfb, x11vnc, xdotool, xclip, ImageMagick, freerdp | podman, passt, shadow-utils |
| Arch / Manjaro (pacman) | ca-certificates, curl, tar, xz, openssl, socat, openssh, ffmpeg, procps-ng, python, bubblewrap | qemu-base, libisoburn, xorg-server-xvfb, x11vnc, xdotool, xclip, imagemagick, freerdp | podman, passt |
| openSUSE (zypper) | ca-certificates, curl, tar, xz, openssl, socat, openssh-clients, ffmpeg, procps, python3, bubblewrap | qemu-x86, qemu-tools, xorriso, xorg-x11-server-Xvfb (or xorg-x11-server-extra), x11vnc, xdotool, xclip, ImageMagick, freerdp | podman, passt |

On Arch, update the system first (`sudo pacman -Syu`): the installer does not refresh the package lists on its own
unless a package cannot be found. Node.js 24 is a private copy inside the install folder on every distribution.
With `--stt` the installer also adds git, cmake, make and a C++ compiler. A package that cannot be installed is
reported and the install goes on; only curl, tar, xz and openssl are indispensable.

`bubblewrap` is the sandbox for other vendors' command-line agents (ChatGPT, Grok and Google subscriptions). They
run in it only where it works: it must be installed, and the system must allow unprivileged user namespaces (some
hardened systems, and Ubuntu 24.04 and later with its default AppArmor restriction, may not). Where it does not work
the agent runs as the server's user, with that user's access to files. To check: Settings → Providers → the
subscription; the row "The app" says whether it runs in a sandbox (the API field is `sandboxed`). To refuse to run
such an agent without a sandbox, put `CLI_SANDBOX=require` in `data/config.env` and run `witbox restart`.

## 3. The network: built in, or the system's Tailscale

WitBox is never open to the internet. It is reached only through your own [Tailscale](https://tailscale.com) network.

| | `--net builtin` (experimental) | `--net system` |
|---|---|---|
| What runs | WitBox joins the network by itself, as its own device named `witbox`: a small program of its own (`witbox-net`) holds the connection | The Tailscale installed on the machine, with `tailscale serve` in front of WitBox |
| Installed | Nothing | Tailscale (if missing) |
| Offered by the installer | When the machine has no connected Tailscale | When the machine is already on your tailnet |
| Later | `witbox net`, `witbox net restart`, `witbox net logout` | `tailscale status`, `tailscale serve status` |

The built-in network is new in 1.18 and is still marked **experimental**: it has had much less use than the system
Tailscale, which is the long-standing route. If a machine already runs Tailscale, staying with `system` is the
conservative choice.

**What listens where.** The server itself listens on a private unix socket (`data/server.sock`, mode 600) and on no
network interface. Besides it there are a few listeners on the loopback address (127.0.0.1), reachable only from the
server machine itself — and from the bots' virtual machine, which reaches the server's whole loopback through its
virtual network (`10.0.2.2`), so each listener asks for its own key or token (containers reach only the sidebar
port; see [SECURITY.md](SECURITY.md), section 6): the channel of the chat sidebar inside the bots' desktops (port 47810, opens only one bot's
own conversation, by a per-bot token), the setup wizard of a new install (a random port, opened by the key in its
link, closed when setup is finished), and, with the virtual machine, its RDP and SSH forwards (the desktops' VNC and the machine's console are unix sockets). With `system`, `tailscale serve` forwards
your tailnet's HTTPS to the socket; with `builtin`, `witbox-net` listens on the tailnet address of its own device and
does the same. No port is reachable from the local network or from the internet.

**What you do in Tailscale, and only you can do it:**

1. **Approve the machine.** The installer (and the setup wizard, and `witbox net`) shows a sign-in link; with the
   built-in network it also comes as a QR code, and with `--net system` the installer prints the bare link that
   `tailscale up` gives. Open it on any device and sign in to your Tailscale account; a free one is enough. Whoever opens this link decides
   which network the server joins, so do not share it. If your network requires device approval, also approve the
   new device on the [Machines page](https://login.tailscale.com/admin/machines).
2. **Switch on HTTPS, once per network.** On the [DNS page](https://login.tailscale.com/admin/dns) turn on MagicDNS
   and press *Enable HTTPS*. Browsers need it for the microphone and for notifications, and the apps need it to
   connect. WitBox notices by itself when it is on.
3. **Optional: disable key expiry** for the server on the Machines page, so that it does not drop off the network
   after a few months.

## 4. The bots' computer: virtual machine, containers, or none

| | `--pc vm` | `--pc containers` (experimental) | `--pc none` |
|---|---|---|---|
| What it is | One shared Ubuntu virtual machine (QEMU/KVM), a user and a desktop per bot | A rootless podman container per bot, each with its own desktop | No computer |
| Isolation from the server | A separate machine with its own kernel | Shares the server's kernel: weaker than a virtual machine | — |
| Needs | `/dev/kvm` (hardware virtualization) and 7 GB RAM | podman, user namespaces, about 3 GB RAM | — |
| Build | 20–40 minutes, about 600 MB download | A few minutes, about 1.5 GB download | — |
| Chosen automatically | When the machine can run it | When it cannot (most cloud VPS plans), but containers can | Otherwise |

The build runs in the background, started by the installer or from the setup wizard; WitBox works meanwhile, and
`witbox setup computer` shows the progress. Without a computer the bots still chat, remember, run routines and use
connectors; they cannot browse or run programs. To change the choice later run the installer again with `--pc …`.

For containers the root step also gives your user sub-uid and sub-gid ranges and enables `loginctl enable-linger`,
so that the containers outlive your login. Containers are **experimental** (since 1.16). A container is not a
virtual machine: the bots' programs run on the server's own kernel, as an unprivileged user in separate namespaces,
so a kernel vulnerability matters more than with the virtual machine. What each backend isolates is described in
[SECURITY.md](SECURITY.md). Prefer the virtual machine where the machine can run one.

### Your own desktop ("My computer") and its smooth mode

Nothing to install for it: it is switched on later in Settings → My computer. On the virtual machine, the first time
downloads and installs Ubuntu's desktop inside the machine (10–20 minutes, about 3 GB of the machine's disk).

Smooth mode (optional) shares a graphics card of the server with the virtual machine. It needs QEMU's OpenGL part —
on Debian, Ubuntu and Kali the package `qemu-system-modules-opengl`, on Fedora `qemu-device-display-virtio-gpu-gl`
and `qemu-ui-egl-headless` — and a card whose driver is loaded, with its render node (`/dev/dri/renderD128`)
usable by the account WitBox runs under (the `render` group). The installer does not add any of this; Settings → My
computer tests every card and says what is missing.

## 5. After the install: the setup wizard

A new server prints, at the end of its install, a link like `http://127.0.0.1:41873/setup?t=…`. It opens only on the
server machine itself and only with that key; the address is closed for good when you finish. The key stays the same
until then, also across restarts, so do not share the link. The port (41873 here) is only an example: it is chosen at
random and changes every time the server starts, so use the link that was printed last (`witbox setup url` prints
the current one).

The wizard has six steps: language and name, the network, **model providers**, the bots' computer, the apps,
finish. You can move between them freely from the list at the side and come back to any of them later. A **Skip**
button appears on the three steps that can be left undone — the network (until it is connected), the providers
(while none works yet) and the bots' computer (while nothing was built or chosen); the other steps are simply passed
with **Continue**. At least one working provider is needed to finish:

- a **subscription**: Claude, ChatGPT (through Codex CLI), Grok — you sign in directly with the vendor from a link;
  WitBox sees no password. Google's Antigravity sign-in is offered with a warning: Google has suspended accounts
  over it, and a Gemini API key is the safe route;
- an **API key** of any listed provider, or any OpenAI- or Anthropic-compatible server;
- a **local model** (Ollama, LM Studio): *Find local servers* looks for one.

The same in a terminal, for a server without a screen: `witbox setup` (the checklist), or one section —
`witbox setup model`, `witbox setup network`, `witbox setup computer`, `witbox setup language`. The terminal wizard
is in English only. `witbox setup url` prints the wizard's link again. From another computer, forward the port of
that link and open the same link there: `ssh -L 41873:127.0.0.1:41873 you@server`. Later the wizard is in the app:
**Settings → General**, the row **Setup wizard**.

## 6. Windows

The app installs from `WitBox-Setup.exe`. The server is a Linux program and runs inside WSL2: `install.ps1` (or the
app's setup window) sets up WSL2 with Ubuntu 24.04 and runs the Linux installer in it. Needs Windows 11 (or Windows
10 22H2) with virtualization enabled; a virtual machine for the bots needs nested virtualization (Windows 11),
otherwise containers are used.

**The Windows server is experimental.** The scripts are written and tested piece by piece, but the route as a whole
has not been run end to end on a real Windows machine as of 1.18, and it has had far less testing than a Linux
server. For a server you depend on, use Linux. The Windows *app* is not affected.

`install.ps1` takes no `--app-only` style flags. Set the answers as environment variables before the one-line
command (`WITBOX_MODE` = `app` | `server` | `both`, `WITBOX_DIR`, `WITBOX_NET` = `builtin` | `system`, `WITBOX_PC` =
`auto` | `vm` | `containers` | `none`, `WITBOX_LANG` = `he` | `en`, `WITBOX_VERSION` for a specific release), or
save the file and run it with parameters: `.\install.ps1 -Mode both -Dir D:\Apps\WitBox -Net builtin -Pc auto -Lang en`.

```powershell
$env:WITBOX_MODE = 'both'; $env:WITBOX_DIR = 'D:\Apps\WitBox'; $env:WITBOX_NET = 'builtin'; $env:WITBOX_PC = 'auto'
irm https://witbox.avitwil.io/install.ps1 | iex
```

## 7. Troubleshooting

| Symptom | What to do |
|---|---|
| The installer says root rights are needed and there is no way to ask | No terminal and no graphical prompt: run `sudo bash install.sh --root-steps user=$USER dir=/opt/witbox net=… pc=… service=systemd`, then the installer again with `--root-done`. |
| `witbox url` says "(not connected yet — run: witbox net)" (built-in network) or "(Tailscale is not connected)" (system Tailscale) | Built in: `witbox net` shows the sign-in link. System Tailscale: `sudo tailscale up`, then `witbox restart`. |
| The address opens but the browser warns, or the apps do not connect | HTTPS is not on for your network: step 2 of section 3. |
| "This link is no longer active" in the wizard | Setup was finished (open WitBox at its address), or the server refused the page's key: `witbox setup url` prints the current link. |
| The wizard says "The server is not answering", or stops changing | The server is stopped, or it restarted and the wizard now has another port, so the old link no longer connects. `witbox status`; then `witbox setup url` prints the new link (the key is the same). |
| A plain page "WitBox setup: this link is not valid…" or "…open the link the installer printed…" (403, in English) | The link was opened without its `?t=…` part, or with a key that is not this server's (a typo, a link from an earlier install), or the page was opened in another browser without the full link. A restart does not change the key. Run `witbox setup url` on the server and open the link it prints. |
| Other vendors' apps run "not sandboxed" (Settings → Providers) | bubblewrap is missing or cannot start here. Run `witbox update` (installs it), then `witbox restart`. See section 2. |
| `witbox setup` or `witbox net` says "usage: …" | The `witbox` command is from before 1.18: run `witbox update` once. |
| The bots' computer is "not built" | `witbox setup computer` builds it and shows why if it cannot. No `/dev/kvm`: run the installer with `--pc containers`. (`witbox build-vm` builds the virtual machine only; it is not for containers.) |
| `podman` does not work for your user right after the install | Log out and in once (the new id ranges), then `witbox setup computer`. |
| The server does not start | `witbox logs` (systemd: `journalctl -u witbox -n 50`; without systemd: `data/server.log`). |
| No systemd (a container, WSL without systemd) | The installer starts the server as a plain process; after a reboot run `witbox start`. |
| Remove everything | `witbox uninstall` (asks before deleting data); the app: `./install.sh --app-only --uninstall`. |
