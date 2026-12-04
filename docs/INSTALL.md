# Installing WitBox

WitBox has two parts. The **server** is where the bots live: one machine that stays on. The **app** is a window that
connects to a server; install it on as many devices as you like (or just use a browser). You can install either one
or both, on Linux and on Windows, with a graphical setup or from a terminal.

[עברית](INSTALL.he.md)

## 1. The three routes

### Graphical
Download the WitBox app from the [latest release](https://github.com/avitwil/WitBox/releases/latest) and open it:

| System | File |
|---|---|
| Windows | `WitBox-Setup.exe` (per user, no administrator rights). Also: `winget install AviTwil.WitBox` once the package is accepted. |
| Debian / Ubuntu / Mint / Kali | `witbox-app_<version>_amd64.deb` → `sudo apt install ./witbox-app_<version>_amd64.deb` |
| Fedora / RHEL family / openSUSE | `witbox-app-<version>-1.x86_64.rpm` → `sudo dnf install --nogpgcheck ./witbox-app-<version>-1.x86_64.rpm` (the package is not signed) |
| Any Linux | `witbox-linux-x86_64` (run it as it is), or `./install.sh --app-only` |

In the app choose to set up a server on this computer. Its setup window asks the same questions as the installer
below, runs it, shows each step, asks for the administrator password once, and then opens the setup wizard.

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
file against the release's `SHA256SUMS` before using it.

### Manual
Download `install.sh` and `witbox-linux-x86_64.tar.gz` from the release page into one folder and run `./install.sh`
there. With the package next to it the installer downloads nothing from GitHub (it still fetches Node.js from
nodejs.org and the system packages from your distribution).

## 2. The Linux installer

Run it as your normal user, never as root: the bots run under your account.

```
./install.sh [--server-only | --app-only | --all] [options]        ./install.sh --help
```

| Option | Meaning |
|---|---|
| `--server-only`, `--app-only`, `--all` | What to install. Asked when missing. With `--yes` and no mode: the server (so `witbox update` and older scripts keep working). |
| `--dir DIR` | The server's folder (default `/opt/witbox`). With `--app-only`: the app's folder. |
| `--app-dir DIR` | The app's folder (default `~/.local/opt/witbox`). `--autostart` starts the app at login. |
| `--net builtin\|system` | How the server joins your Tailscale network (below). |
| `--pc vm\|containers\|none` | The bots' computer (below). `--no-vm` keeps the choice but builds nothing now. |
| `--lang he\|en`, `--name NAME` | Interface language, and how the bots call you. |
| `--skip-claude` | Do not offer the Claude sign-in during the install. |
| `--voice` / `--no-voice`, `--stt` | The local Hebrew voice (about 700 MB); server-side speech recognition. |
| `--yes` | Ask nothing, take the recommended defaults, do not wait for sign-ins. |
| `--net-wait SEC` | How long to wait for the network sign-in (default 900; 0 with `--yes`). |
| `--service systemd\|process\|none` | A systemd service (default); a plain background process where there is no systemd (containers, WSL without systemd); or start nothing. |
| `--uninstall` | Remove WitBox. Your data is kept unless you confirm deleting it. With `--app-only`: only the app. |

**Root is needed once.** System packages, the install folder, the two systemd units, one sudoers rule (it lets your
user start and stop the WitBox services, nothing else) and the `witbox` command are one block at the start. In a
terminal it runs through `sudo`; nothing after it asks for a password. The app install (`--app-only`) needs no root.

**Running it again upgrades.** Data in `data/` is never touched, and the network and computer choices stay as they
are unless you pass `--net` or `--pc`. An install made before these choices existed keeps the system Tailscale and
its virtual machine.

### What gets installed, by distribution

| | Always | With `--pc vm` | With `--pc containers` |
|---|---|---|---|
| Debian / Ubuntu / Kali / Mint (apt) | curl, tar, xz-utils, openssl, socat, openssh-client, ffmpeg, procps, python3, bubblewrap | qemu-system-x86, qemu-utils, xorriso, xvfb, x11vnc, xdotool, xclip, imagemagick, freerdp | podman, passt, uidmap, slirp4netns |
| Fedora / RHEL family (dnf) | the same, by their Fedora names | qemu-kvm, qemu-img, xorriso, Xvfb, x11vnc, xdotool, xclip, ImageMagick, freerdp | podman, passt, shadow-utils |
| Arch / Manjaro (pacman) | the same | qemu-base, libisoburn, xorg-server-xvfb, x11vnc, xdotool, xclip, imagemagick, freerdp | podman, passt |
| openSUSE (zypper) | the same | qemu-x86, qemu-tools, xorriso, Xvfb, x11vnc, xdotool, xclip, ImageMagick, freerdp | podman, passt |

On Arch, update the system first (`sudo pacman -Syu`): the installer does not refresh the package lists on its own
unless a package cannot be found. Node.js 24 is a private copy inside the install folder on every distribution.
`bubblewrap` is the sandbox for other vendors' command-line agents (ChatGPT and Grok subscriptions); without it they
run unsandboxed and the app says so.

## 3. The network: built in, or the system's Tailscale

WitBox is never open to the internet. It is reached only through your own [Tailscale](https://tailscale.com) network.

| | `--net builtin` | `--net system` |
|---|---|---|
| What runs | WitBox joins the network by itself, as its own device named `witbox` | The Tailscale installed on the machine, with `tailscale serve` in front of WitBox |
| Installed | Nothing | Tailscale (if missing) |
| Recommended | For a new install | When the machine is already on your tailnet and you want one device for both |
| Later | `witbox net`, `witbox net logout` | `tailscale status`, `tailscale serve status` |

**What you do in Tailscale, and only you can do it:**

1. **Approve the machine.** The installer (and the setup wizard, and `witbox net`) shows a sign-in link with a QR code.
   Open it on any device and sign in to your Tailscale account; a free one is enough. Whoever opens this link decides
   which network the server joins, so do not share it. If your network requires device approval, also approve the
   new device on the [Machines page](https://login.tailscale.com/admin/machines).
2. **Switch on HTTPS, once per network.** On the [DNS page](https://login.tailscale.com/admin/dns) turn on MagicDNS
   and press *Enable HTTPS*. Browsers need it for the microphone and for notifications, and the apps need it to
   connect. WitBox notices by itself when it is on.
3. **Optional: disable key expiry** for the server on the Machines page, so that it does not drop off the network
   after a few months.

## 4. The bots' computer: virtual machine, containers, or none

| | `--pc vm` | `--pc containers` | `--pc none` |
|---|---|---|---|
| What it is | One shared Ubuntu virtual machine (QEMU/KVM), a user and a desktop per bot | A rootless podman container per bot, each with its own desktop | No computer |
| Needs | `/dev/kvm` (hardware virtualization) and 7 GB RAM | podman, user namespaces, about 3 GB RAM | — |
| Build | 20–40 minutes, about 600 MB download | A few minutes, about 1.5 GB download | — |
| Chosen automatically | When the machine can run it | When it cannot (most cloud VPS plans), but containers can | Otherwise |

The build runs in the background, started by the installer or from the setup wizard; WitBox works meanwhile, and
`witbox setup computer` shows the progress. Without a computer the bots still chat, remember, run routines and use
connectors; they cannot browse or run programs. To change the choice later run the installer again with `--pc …`.

For containers the root step also gives your user sub-uid and sub-gid ranges and enables `loginctl enable-linger`,
so that the containers outlive your login.

## 5. After the install: the setup wizard

A new server prints, at the end of its install, a link like `http://127.0.0.1:41873/setup?t=…`. It opens only on the
server machine itself and only with that key; the address is closed for good when you finish. The wizard has six
steps, each of which can be skipped and reopened: language and name, the network, **model providers**, the bots'
computer, the apps, finish. At least one working provider is needed to finish:

- a **subscription**: Claude, ChatGPT (through Codex CLI), Grok — you sign in directly with the vendor from a link;
  WitBox sees no password. Google's Antigravity sign-in is offered with a warning: Google has suspended accounts
  over it, and a Gemini API key is the safe route;
- an **API key** of any listed provider, or any OpenAI- or Anthropic-compatible server;
- a **local model** (Ollama, LM Studio): *Find local servers* looks for one.

The same in a terminal, for a server without a screen: `witbox setup` (the checklist), or one section —
`witbox setup model`, `witbox setup network`, `witbox setup computer`, `witbox setup language`. `witbox setup url`
prints the wizard's link again. From another computer, forward the port and open the same link there:
`ssh -L 41873:127.0.0.1:41873 you@server`. Later the wizard is in the app under **Settings → Setup wizard**.

## 6. Windows

The app installs from `WitBox-Setup.exe`. The server is a Linux program and runs inside WSL2: `install.ps1` (or the
app's setup window) sets up WSL2 with Ubuntu 24.04 and runs the Linux installer in it. Needs Windows 11 (or Windows
10 22H2) with virtualization enabled; a virtual machine for the bots needs nested virtualization (Windows 11),
otherwise containers are used. This route has had far less testing than a Linux server.

```powershell
$env:WITBOX_MODE = 'both'; $env:WITBOX_DIR = 'D:\Apps\WitBox'; $env:WITBOX_NET = 'builtin'; $env:WITBOX_PC = 'auto'
irm https://witbox.avitwil.io/install.ps1 | iex
```

## 7. Troubleshooting

| Symptom | What to do |
|---|---|
| The installer says root rights are needed and there is no way to ask | No terminal and no graphical prompt: run `sudo bash install.sh --root-steps user=$USER dir=/opt/witbox net=… pc=… service=systemd`, then the installer again with `--root-done`. |
| `witbox url` says "not connected yet" | `witbox net` (built in) shows the sign-in link; with the system Tailscale: `sudo tailscale up`, then `witbox restart`. |
| The address opens but the browser warns, or the apps do not connect | HTTPS is not on for your network: step 2 of section 3. |
| "This link is no longer active" in the wizard | Setup was finished or the server restarted: `witbox setup url`, or open WitBox at its address. |
| The bots' computer is "not built" | `witbox setup computer` builds it and shows why if it cannot. No `/dev/kvm`: run the installer with `--pc containers`. |
| `podman` does not work for your user right after the install | Log out and in once (the new id ranges), then `witbox setup computer`. |
| The server does not start | `witbox logs` (systemd: `journalctl -u witbox -n 50`; without systemd: `data/server.log`). |
| No systemd (a container, WSL without systemd) | The installer starts the server as a plain process; after a reboot run `witbox start`. |
| Remove everything | `witbox uninstall` (asks before deleting data); the app: `./install.sh --app-only --uninstall`. |
