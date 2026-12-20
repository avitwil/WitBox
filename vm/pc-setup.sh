#!/bin/bash
# Idempotent root setup of the shared computer. Applied by the server on every VM it meets (vm.mjs ensurePcSetup,
# guarded by the version marker below so it is a no-op when nothing changed) and by build-vm.sh on a fresh build.
# Safe to run any number of times while bots are using their desktops: it never stops programs or touches profiles.
# Usage (as root inside the VM): WITBOX_SETUP_VERSION=<id> [WITBOX_SETUP_FORCE=1] bash pc-setup.sh
M=/var/lib/witbox/pc-setup.version
install -d -m 700 /var/lib/witbox; exec 9>/var/lib/witbox/pc-setup.lock; flock -w 900 9 || { echo setup-busy; exit 0; }   # never two runs at once; children must not inherit fd 9 (see 9>&- below)
FAIL=""
IN="${WITBOX_DESKTOP_IN:-/usr/share/witbox/desktop.in}"
if [ -z "${WITBOX_SETUP_FORCE:-}" ] && [ -n "${WITBOX_SETUP_VERSION:-}" ] && [ "$(cat "$M" 2>/dev/null)" = "$WITBOX_SETUP_VERSION" ]; then echo setup-current; exit 0; fi

# ---- which screen is mine? -----------------------------------------------------------------------------------------
# Commands a bot runs (pc_shell) find their desktop through cb-display. It used to take the first X socket owned by the
# user, which after a session ended uncleanly was a dead leftover — GUI programs then failed with "cannot open display".
# Now: the display of the user's running X server; leftovers of sessions that no longer exist are removed.
cat > /usr/local/bin/cb-display <<'CBD'
#!/bin/sh
# prints the X display of the calling user's desktop session (empty if none)
d="$(pgrep -u "$(id -u)" -a -x Xorg 2>/dev/null | sed -n 's/^[0-9]* [^ ]* \(:[0-9][0-9]*\)\( .*\)\{0,1\}$/\1/p' | tail -n 1)"
[ -n "$d" ] && { echo "$d"; exit 0; }
for s in /tmp/.X11-unix/X*; do [ -O "$s" ] && { echo ":${s#/tmp/.X11-unix/X}"; exit 0; }; done
CBD
chmod 755 /usr/local/bin/cb-display
for s in /tmp/.X11-unix/X*; do
  [ -S "$s" ] || continue; n="${s#/tmp/.X11-unix/X}"
  pgrep -a -x Xorg 2>/dev/null | grep -q " :$n\( \|$\)" || pgrep -a -x Xvfb 2>/dev/null | grep -q " :$n\( \|$\)" || rm -f "$s" "/tmp/.X$n-lock"
done

# ---- Google Chrome that just works for every bot user -------------------------------------------------------------
if [ -x /opt/google/chrome/chrome ]; then
  # Sandbox. Ubuntu 24.04 blocks unprivileged user namespaces (kernel.apparmor_restrict_unprivileged_userns=1) unless an
  # AppArmor profile grants "userns" to the program. The apparmor package ships /etc/apparmor.d/chrome and Chrome's own
  # package installs google-chrome-stable; if neither is loaded, load one (exactly what Chrome's postinst does), so
  # Chrome never needs --no-sandbox. The setuid helper is Chrome's fallback sandbox: keep it root-owned and setuid.
  [ -f /opt/google/chrome/chrome-sandbox ] && { chown root:root /opt/google/chrome/chrome-sandbox; chmod 4755 /opt/google/chrome/chrome-sandbox; }
  if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ] && ! grep -qE '^(chrome|google-chrome-stable) ' /sys/kernel/security/apparmor/profiles 2>/dev/null; then
    p=""; for f in /etc/apparmor.d/chrome /etc/apparmor.d/google-chrome-stable; do [ -f "$f" ] && { p="$f"; break; }; done
    if [ -z "$p" ] && [ -f /opt/google/chrome/apparmor.d/google-chrome-stable ]; then cp /opt/google/chrome/apparmor.d/google-chrome-stable /etc/apparmor.d/ && p=/etc/apparmor.d/google-chrome-stable; fi
    [ -n "$p" ] && apparmor_parser -r "$p" && echo "loaded AppArmor profile $p"
  fi
  # No sign-in, default-browser, privacy-sandbox, promotional or "what's new" screens. No password manager at all: no
  # "Save password?" bubble (its eye icon would show a typed vault password in a screenshot), no saved passwords, no
  # autofill of addresses or cards, no leak check (it sends password hashes out). Keep in step with vm/container/provision.sh.
  install -d -m 755 /etc/opt/chrome/policies/managed
  rm -f /etc/opt/chrome/policies/managed/claudebot.json   # the same file under the project's old name
  cat > /etc/opt/chrome/policies/managed/witbox.json <<'EOF'
{"DefaultBrowserSettingEnabled": false, "PromotionalTabsEnabled": false, "BrowserSignin": 0, "SigninInterceptionEnabled": false, "MetricsReportingEnabled": false, "PrivacySandboxPromptEnabled": false, "SuppressUnsupportedOSWarning": true, "PasswordManagerEnabled": false, "PasswordLeakDetectionEnabled": false, "PasswordSharingEnabled": false, "PasswordManagerPasskeysEnabled": false, "AutofillAddressEnabled": false, "AutofillCreditCardEnabled": false}
EOF
  chmod 644 /etc/opt/chrome/policies/managed/witbox.json
  # The first-run terms-of-service dialog has no policy; it is skipped by --no-first-run or by a "First Run" file in the
  # profile folder. "google-chrome" typed in a shell gets the flags (/usr/local/bin comes first in PATH); the menu and
  # xdg-open use the default profile, which gets the file (new users through /etc/skel, existing users here).
  # (replaced below by vm/desktop/witbox-chrome when the desktop files came with this run)
  for w in google-chrome google-chrome-stable; do
    printf '#!/bin/sh\n# WitBox: Chrome without the first-run, terms and default-browser screens (see vm/pc-setup.sh)\nexec /usr/bin/google-chrome-stable --no-first-run --no-default-browser-check "$@"\n' > /usr/local/bin/$w
    chmod 755 /usr/local/bin/$w
  done
  install -d -m 755 /etc/skel/.config; install -d -m 700 /etc/skel/.config/google-chrome; touch "/etc/skel/.config/google-chrome/First Run"
  getent passwd | awk -F: '$3 >= 1000 && $3 < 60000 && $6 ~ /^\/home\// { print $1, $6 }' | while read -r u h; do
    [ -d "$h" ] || continue
    runuser -u "$u" -- sh -c 'd="$1/.config/google-chrome"; [ -e "$d/First Run" ] || { mkdir -p "$1/.config" && mkdir -p -m 700 "$d" && touch "$d/First Run"; }' sh "$h" 2>/dev/null || true
  done
fi

# ---- one Chrome profile per bot, and each bot's private channel to its own browser (server/browser.mjs) -------------
# vm/desktop/witbox-chrome is the launcher (profile ~/.witbox/chrome, no automation flags) and vm/desktop/witbox.py the
# helper (witbox-cdp, and "import witbox" for connector programs). The channel is Chrome's debugging port on loopback,
# port 20000 + uid. Loopback is shared by every Linux user of this machine, so a firewall rule lets only the owner of a
# port connect to it; the launcher opens the port only while /run/witbox-cdp/ok says the rules are loaded.
if [ -x /opt/google/chrome/chrome ] && [ -f "$IN/witbox.py" ] && [ -f "$IN/witbox-chrome" ]; then
  install -d -m 755 /usr/local/lib/witbox
  install -m 644 "$IN/witbox.py" /usr/local/lib/witbox/witbox.py
  [ -d /usr/lib/python3/dist-packages ] && ln -sf /usr/local/lib/witbox/witbox.py /usr/lib/python3/dist-packages/witbox.py
  printf '#!/bin/sh\nexec python3 /usr/local/lib/witbox/witbox.py "$@"\n' > /usr/local/bin/witbox-cdp; chmod 755 /usr/local/bin/witbox-cdp
  for w in google-chrome google-chrome-stable; do install -m 755 "$IN/witbox-chrome" /usr/local/bin/$w; done
  # the menu and the taskbar start Chrome through the launcher too (a Chrome update rewrites the first file; this runs again then)
  [ -f /usr/share/applications/google-chrome.desktop ] && sed -i 's#^Exec=/usr/bin/google-chrome-stable#Exec=/usr/local/bin/google-chrome#' /usr/share/applications/google-chrome.desktop
  for f in /home/*/.config/xfce4/panel/launcher-*/google-chrome.desktop; do [ -f "$f" ] && sed -i 's#^Exec=/usr/bin/google-chrome-stable#Exec=/usr/local/bin/google-chrome#' "$f"; done
  cat > /usr/local/sbin/witbox-cdp-fw <<'FW'
#!/bin/sh
# Only a bot's own Linux user may connect to its browser channel (loopback port 20000 + uid, uids 1000-1999).
# Everything else that tries a port of that range on loopback is refused — also users created after this ran, until
# it runs again (the server runs it after creating a user; a unit runs it at boot).
rm -rf /run/witbox-cdp
command -v nft >/dev/null 2>&1 || { echo "witbox-cdp-fw: nft is not installed; the bots' browser channels stay off"; exit 1; }
{
  echo 'table inet witbox_cdp'; echo 'delete table inet witbox_cdp'
  echo 'table inet witbox_cdp {'
  echo '  chain out { type filter hook output priority 0; policy accept; oifname "lo" tcp dport 21000-21999 jump own; }'
  echo '  chain own {'
  getent passwd | awk -F: '$3 >= 1000 && $3 < 2000 { printf "    meta skuid %d tcp dport %d accept\n", $3, 20000 + $3 }'
  echo '    reject with tcp reset'
  echo '  }'
  echo '}'
} | nft -f - || { echo "witbox-cdp-fw: the firewall rules could not be loaded; the bots' browser channels stay off"; exit 1; }
install -d -m 755 /run/witbox-cdp && : > /run/witbox-cdp/ok
FW
  chmod 755 /usr/local/sbin/witbox-cdp-fw
  command -v nft >/dev/null 2>&1 || apt-get -o DPkg::Lock::Timeout=180 -y -q install nftables >/dev/null 2>&1 9>&- || true
  printf '[Unit]\nDescription=WitBox: each bot'"'"'s browser channel is private to its user\nAfter=local-fs.target\n\n[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=/usr/local/sbin/witbox-cdp-fw\n\n[Install]\nWantedBy=multi-user.target\n' > /etc/systemd/system/witbox-cdp-fw.service
  systemctl daemon-reload 2>/dev/null; systemctl enable witbox-cdp-fw.service >/dev/null 2>&1 || true
  /usr/local/sbin/witbox-cdp-fw || true
fi

# ---- the desktop look: taskbar with a start button, start menu, modern icons, wallpaper ----------------------------
# The files of vm/desktop/ arrive in $WITBOX_DESKTOP_IN, or /usr/share/witbox/desktop.in (the server and build-vm.sh unpack them there before
# this script). Themes and fonts come from Ubuntu's own packages; the icon theme (Fluent, GPL-3, icons only — nothing
# of it is executed) is fetched from its repository at a fixed commit and checked against a known checksum.
if [ -d "$IN" ] && command -v xfce4-panel >/dev/null; then
  # NEEDRESTART_SUSPEND: installing a package must never restart services here — a restart of xrdp disconnects every bot's desktop
  export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 NEEDRESTART_MODE=l
  APT="apt-get -o DPkg::Lock::Timeout=180 -y -q"
  need=""; for p in arc-theme fonts-inter xfce4-whiskermenu-plugin xfce4-pulseaudio-plugin xfce4-xkb-plugin python3-gi gir1.2-gtk-3.0 language-pack-he fonts-noto-core; do dpkg -s $p >/dev/null 2>&1 || need="$need $p"; done
  [ -z "$need" ] || { timeout 300 apt-get -o DPkg::Lock::Timeout=180 update -q >/dev/null 2>&1 9>&-; timeout 900 $APT install $need >/dev/null 2>&1 9>&- || echo "desktop: could not install$need"; }
  # Hebrew: the locale exists, both keyboard layouts are there (Alt+Shift switches, the taskbar shows which one is on)
  # and Hebrew text has proper fonts. The display language of the desktop stays English.
  locale -a 2>/dev/null | grep -qi '^he_IL\.utf-\?8$' || { locale-gen he_IL.UTF-8 >/dev/null 2>&1 9>&- || echo "desktop: could not generate the Hebrew locale"; }
  if [ -f /etc/default/keyboard ] && ! grep -q '^XKBLAYOUT="us,il"' /etc/default/keyboard; then
    sed -i -e 's/^XKBLAYOUT=.*/XKBLAYOUT="us,il"/' -e 's/^XKBVARIANT=.*/XKBVARIANT=","/' -e 's/^XKBOPTIONS=.*/XKBOPTIONS="grp:alt_shift_toggle"/' /etc/default/keyboard
  fi
  # the start menu is the heart of the new taskbar: without it the old desktop stays as it is, and the next run tries again
  dpkg -s xfce4-whiskermenu-plugin >/dev/null 2>&1 || FAIL="the start menu plugin is not installed"
fi
if [ -d "$IN" ] && command -v xfce4-panel >/dev/null && [ -z "$FAIL" ]; then
  FLUENT_COMMIT=c8a244f571ef8fb47812bdc9dbce76546cedce69; FLUENT_SHA=07b6b593ab557e07f0a7cdb232cda99214af13fb74ad6ce1e77d666057647767
  if [ "$(cat /usr/share/icons/Fluent/.witbox 2>/dev/null)" != "$FLUENT_COMMIT" ]; then
    t="$(mktemp -d)"
    if curl -fsSL --max-time 120 -o "$t/f.tgz" "https://codeload.github.com/vinceliuice/Fluent-icon-theme/tar.gz/$FLUENT_COMMIT" && echo "$FLUENT_SHA  $t/f.tgz" | sha256sum -c --quiet 2>/dev/null; then
      mkdir "$t/x" && tar -xzf "$t/f.tgz" -C "$t/x" --strip-components=1 --no-same-owner
      rm -rf /usr/share/icons/Fluent.new; mkdir -p /usr/share/icons/Fluent.new
      cp -r "$t/x/src/." /usr/share/icons/Fluent.new/ && cp -r "$t/x/links/." /usr/share/icons/Fluent.new/
      sed -i 's/%NAME%/Fluent/' /usr/share/icons/Fluent.new/index.theme
      find /usr/share/icons/Fluent.new -type f ! -name '*.svg' ! -name '*.png' ! -name 'index.theme' -delete   # icons only
      chown -R root:root /usr/share/icons/Fluent.new; chmod -R a+rX,go-w /usr/share/icons/Fluent.new
      echo "$FLUENT_COMMIT" > /usr/share/icons/Fluent.new/.witbox
      rm -rf /usr/share/icons/Fluent; mv /usr/share/icons/Fluent.new /usr/share/icons/Fluent
      gtk-update-icon-cache -q -f /usr/share/icons/Fluent 2>/dev/null || true
    else
      echo "desktop: the Fluent icons could not be fetched or did not match the checksum; using Papirus from Ubuntu instead"
      dpkg -s papirus-icon-theme >/dev/null 2>&1 || { timeout 300 apt-get -o DPkg::Lock::Timeout=180 update -q >/dev/null 2>&1 9>&-; timeout 900 $APT install papirus-icon-theme >/dev/null 2>&1 9>&- || true; }
    fi
    rm -rf "$t"
  fi
  install -d -m 755 /usr/share/witbox/desktop
  install -m 644 "$IN/wallpaper.jpg" "$IN/wallpaper-dark.jpg" "$IN/start.png" /usr/share/witbox/desktop/
  install -m 755 "$IN/witbox-desktop" /usr/local/bin/witbox-desktop
  install -m 755 "$IN/witbox-chat" /usr/local/bin/witbox-chat
  cat "$IN/wallpaper.jpg" "$IN/wallpaper-dark.jpg" "$IN/start.png" "$IN/witbox-desktop" | sha1sum | cut -c1-12 > /usr/share/witbox/desktop/version
  rm -rf "$IN"
  # every session applies the look when it starts (once per version and screen size)…
  printf '[Desktop Entry]\nType=Application\nName=WitBox desktop\nExec=/usr/local/bin/witbox-desktop\nOnlyShowIn=XFCE;\nNoDisplay=true\nX-GNOME-Autostart-enabled=true\n' > /etc/xdg/autostart/witbox-desktop.desktop
  # the chat sidebar (vm/desktop/witbox-chat) starts with every session; a newer copy replaces the one that is running
  printf '[Desktop Entry]\nType=Application\nName=WitBox chat\nExec=/usr/local/bin/witbox-chat\nOnlyShowIn=XFCE;\nNoDisplay=true\nX-GNOME-Autostart-enabled=true\n' > /etc/xdg/autostart/witbox-chat.desktop
  # …and the sessions that are open right now get it at once. The server runs the same helper for one user whenever it
  # connects to that user's desktop (the screen size of a session can change between connections).
  cat > /usr/local/sbin/witbox-sessions <<'SESS'
#!/bin/bash
# usage (root): witbox-sessions [user]   — apply the WitBox desktop look and (re)start the chat sidebar in open sessions.
# Only a real session counts (the session program itself, owned by a normal user, on a local display). Its own
# environment is handed back to it entry by entry, quoted — never word-split or globbed by root — and every run is
# bounded, so a process that only pretends to be a session can neither see anything nor hold this up.
CHATV="$(sha1sum < /usr/local/bin/witbox-chat 2>/dev/null | cut -c1-12)"
for pid in $(pgrep -x xfce4-session); do
  [ "$(readlink /proc/$pid/exe 2>/dev/null)" = /usr/bin/xfce4-session ] || continue
  u="$(stat -c %U /proc/$pid 2>/dev/null)"; uid="$(stat -c %u /proc/$pid 2>/dev/null)"
  [ -n "$u" ] && [ "${uid:-0}" -ge 1000 ] && [ "${uid:-0}" -lt 60000 ] || continue
  [ -z "$1" ] || [ "$1" = "$u" ] || continue
  envv=(); disp=""
  while IFS= read -r -d '' kv; do
    [[ "$kv" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]] || continue
    case "$kv" in DISPLAY=*) disp="${kv#DISPLAY=}";; LD_*|BASH_ENV=*|ENV=*) continue;; esac
    envv+=("$kv")
  done < /proc/$pid/environ 2>/dev/null
  [[ "$disp" =~ ^:[0-9]+(\.[0-9]+)?$ ]] || continue
  timeout 180 runuser -u "$u" -- env -i "${envv[@]}" /usr/local/bin/witbox-desktop >/dev/null 2>&1 &
  # the sidebar: restart it when its program changed, start it when it is not running
  if [ "$(cat "/run/witbox-chat.$u" 2>/dev/null)" != "$CHATV" ] || ! pgrep -u "$u" -f '^python3 /usr/local/bin/witbox-chat' >/dev/null; then
    pkill -u "$u" -f '^python3 /usr/local/bin/witbox-chat' 2>/dev/null; echo "$CHATV" > "/run/witbox-chat.$u"
    sleep 1; timeout 20 runuser -u "$u" -- env -i "${envv[@]}" setsid -f /usr/local/bin/witbox-chat >/dev/null 2>&1   # setsid -f returns at once; the sidebar lives on by itself
  fi
done
wait
SESS
  chmod 755 /usr/local/sbin/witbox-sessions
  /usr/local/sbin/witbox-sessions 9>&-
fi

# ---- the server is not the bots' to reach ----------------------------------------------------------------------------
# QEMU's NAT presents the server's loopback as 10.0.2.2 (IPv6: fec0::2), so every loopback service of the server is one
# connect away from any program here. The server keeps its own listeners private (unix sockets, keys, tokens); this is
# the second wall: an account of a person or a bot (uid 1000-59999) may reach only the chat sidebar's channel there
# (WITBOX_DESK_PORT, per-bot token). Connections the server opened itself — SSH into a bot's account (pc_shell,
# pc_copy), the desktops' RDP — are answers, not new connections, and stay allowed. root and system services are not
# limited (the server runs its setup as root). Loading the table neither restarts xrdp nor touches a running session.
DP="${WITBOX_DESK_PORT:-47810}"; case "$DP" in ''|*[!0-9]*) DP=47810;; esac
install -d -m 755 /etc/witbox; echo "$DP" > /etc/witbox/desk-port
cat > /usr/local/sbin/witbox-bots-fw <<'FW'
#!/bin/sh
# WitBox: accounts of people and bots (uid 1000-59999) reach the server (10.0.2.2, fec0::2) only at the chat sidebar's
# channel, and none of the server's own addresses (its LAN, tailnet, bridges — QEMU's NAT reaches them all, and at the
# tailnet address the server's front door would take the caller for the owner). The list is /etc/witbox/bots-fence,
# written by the server (server/vm.mjs, at every start and when its addresses change); see vm/pc-setup.sh
p="$(cat /etc/witbox/desk-port 2>/dev/null)"; case "$p" in ''|*[!0-9]*) p=47810;; esac
command -v nft >/dev/null 2>&1 || exit 1
v4=""; v6=""; for a in $(cat /etc/witbox/bots-fence 2>/dev/null); do case "$a" in *[!0-9a-fA-F:.]*) ;; *:*) v6="${v6:+$v6, }$a";; *.*) v4="${v4:+$v4, }$a";; esac; done
r4=""; r6=""; [ -z "$v4" ] || r4="  meta skuid 1000-59999 ip daddr { $v4 } reject
"; [ -z "$v6" ] || r6="  meta skuid 1000-59999 ip6 daddr { $v6 } reject
"
printf 'table inet witbox_bots\ndelete table inet witbox_bots\ntable inet witbox_bots {\n chain out {\n  type filter hook output priority 0; policy accept;\n  ct state established,related accept\n  meta skuid 1000-59999 ip daddr 10.0.2.2 tcp dport %s accept\n  meta skuid 1000-59999 ip daddr 10.0.2.2 reject\n  meta skuid 1000-59999 ip6 daddr fec0::2 reject\n%s%s }\n}\n' "$p" "$r4" "$r6" | nft -f -
FW
chmod 755 /usr/local/sbin/witbox-bots-fw
command -v nft >/dev/null 2>&1 || apt-get -o DPkg::Lock::Timeout=180 -y -q install nftables >/dev/null 2>&1 9>&- || true
printf '[Unit]\nDescription=WitBox: people and bots reach the server only at the chat channel\nAfter=local-fs.target\n\n[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=/usr/local/sbin/witbox-bots-fw\n\n[Install]\nWantedBy=multi-user.target\n' > /etc/systemd/system/witbox-bots-fw.service
systemctl daemon-reload 2>/dev/null; systemctl enable witbox-bots-fw.service >/dev/null 2>&1 || true
{ /usr/local/sbin/witbox-bots-fw && nft list table inet witbox_bots >/dev/null 2>&1; } 9>&- || FAIL="$FAIL bots-firewall"

[ -z "$FAIL" ] || { echo "setup-partial: $FAIL"; exit 0; }   # no version marker: the server runs this again at its next start
if [ -n "${WITBOX_SETUP_VERSION:-}" ]; then install -d -m 700 /var/lib/witbox; echo "$WITBOX_SETUP_VERSION" > "$M"; fi
echo setup-ok
