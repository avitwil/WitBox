#!/bin/bash
# Root provisioning of the container image. The Chrome, Hebrew and desktop-look parts are a COPY of vm/pc-setup.sh
# (which provisions the virtual machine and must stay runnable by itself there) — when one changes, change the other;
# the plan is one shared script both call. Differences: nothing is running yet (no sessions to refresh, no locks), there
# is a single user "bot", and Chrome's sandbox is allowed by the container's seccomp profile instead of AppArmor.
set -e
IN=/usr/share/witbox/desktop.in

# ---- the one user. uid 1000 is mapped to the host user by --userns=keep-id:uid=1000,gid=1000 (see server/vmc.mjs)
userdel -r ubuntu 2>/dev/null || true
useradd -m -u 1000 -U -s /bin/bash -c Bot bot
passwd -l root >/dev/null; sed -i 's/^#\?HOME_MODE.*/HOME_MODE 0700/' /etc/login.defs; chmod 700 /home/bot
install -d -m 700 -o bot -g bot /run/user/1000 /run/witbox
install -d -m 1777 /tmp/.X11-unix /tmp/.ICE-unix
printf '#!/bin/sh\n# prints the X display of the desktop (one desktop per container)\necho :0\n' > /usr/local/bin/cb-display; chmod 755 /usr/local/bin/cb-display
printf '[Desktop Entry]\nType=Application\nName=No screen blanking\nExec=sh -c "xset s off; xset -dpms; xset s noblank"\n' > /etc/xdg/autostart/witbox-noblank.desktop

# ---- Google Chrome that just works (copied from pc-setup.sh)
[ -x /opt/google/chrome/chrome ] || { echo "Google Chrome is missing"; exit 1; }
chown root:root /opt/google/chrome/chrome-sandbox; chmod 4755 /opt/google/chrome/chrome-sandbox
rm -f /etc/apt/sources.list.d/google-chrome.list   # the image is rebuilt to update Chrome; a bot's "apt update" must not depend on it
# No password manager (no "Save password?" bubble that could show a typed password), no autofill of addresses or cards,
# no leak check — the same policies as vm/pc-setup.sh.
install -d -m 755 /etc/opt/chrome/policies/managed
cat > /etc/opt/chrome/policies/managed/witbox.json <<'POL'
{"DefaultBrowserSettingEnabled": false, "PromotionalTabsEnabled": false, "BrowserSignin": 0, "SigninInterceptionEnabled": false, "MetricsReportingEnabled": false, "PrivacySandboxPromptEnabled": false, "SuppressUnsupportedOSWarning": true, "PasswordManagerEnabled": false, "PasswordLeakDetectionEnabled": false, "PasswordSharingEnabled": false, "PasswordManagerPasskeysEnabled": false, "AutofillAddressEnabled": false, "AutofillCreditCardEnabled": false}
POL
chmod 644 /etc/opt/chrome/policies/managed/witbox.json
# one profile per bot (~/.witbox/chrome) and the bot's private channel to its own browser: the launcher and the helper are
# the same files the virtual machine gets (vm/desktop/witbox-chrome, witbox.py; see vm/pc-setup.sh). A container's
# loopback interface is its own, so the channel needs no firewall here: /etc/witbox/cdp-private says so.
install -d -m 755 /usr/local/lib/witbox /etc/witbox; : > /etc/witbox/cdp-private
install -m 644 "$IN/witbox.py" /usr/local/lib/witbox/witbox.py; ln -sf /usr/local/lib/witbox/witbox.py /usr/lib/python3/dist-packages/witbox.py
printf '#!/bin/sh\nexec python3 /usr/local/lib/witbox/witbox.py "$@"\n' > /usr/local/bin/witbox-cdp; chmod 755 /usr/local/bin/witbox-cdp
for w in google-chrome google-chrome-stable; do install -m 755 "$IN/witbox-chrome" /usr/local/bin/$w; done
sed -i 's#^Exec=/usr/bin/google-chrome-stable#Exec=/usr/local/bin/google-chrome#' /usr/share/applications/google-chrome.desktop
install -d -m 755 /etc/skel/.config; install -d -m 700 /etc/skel/.config/google-chrome; touch "/etc/skel/.config/google-chrome/First Run"

# ---- Hebrew: locale and keyboard (the display language stays English)
locale-gen en_US.UTF-8 he_IL.UTF-8 >/dev/null; update-locale LANG=en_US.UTF-8
printf 'XKBMODEL="pc105"\nXKBLAYOUT="us,il"\nXKBVARIANT=","\nXKBOPTIONS="grp:alt_shift_toggle"\n' > /etc/default/keyboard

# ---- the desktop look (copied from pc-setup.sh): Fluent icons at a fixed commit and checksum, wallpaper, taskbar script, chat sidebar
FLUENT_COMMIT=c8a244f571ef8fb47812bdc9dbce76546cedce69; FLUENT_SHA=07b6b593ab557e07f0a7cdb232cda99214af13fb74ad6ce1e77d666057647767
t="$(mktemp -d)"
if curl -fsSL --max-time 120 -o "$t/f.tgz" "https://codeload.github.com/vinceliuice/Fluent-icon-theme/tar.gz/$FLUENT_COMMIT" && echo "$FLUENT_SHA  $t/f.tgz" | sha256sum -c --quiet; then
  mkdir "$t/x" && tar -xzf "$t/f.tgz" -C "$t/x" --strip-components=1 --no-same-owner
  mkdir -p /usr/share/icons/Fluent; cp -r "$t/x/src/." /usr/share/icons/Fluent/ && cp -r "$t/x/links/." /usr/share/icons/Fluent/
  sed -i 's/%NAME%/Fluent/' /usr/share/icons/Fluent/index.theme
  find /usr/share/icons/Fluent -type f ! -name '*.svg' ! -name '*.png' ! -name 'index.theme' -delete   # icons only
  chown -R root:root /usr/share/icons/Fluent; chmod -R a+rX,go-w /usr/share/icons/Fluent
  echo "$FLUENT_COMMIT" > /usr/share/icons/Fluent/.witbox
  gtk-update-icon-cache -q -f /usr/share/icons/Fluent 2>/dev/null || true
else echo "desktop: the Fluent icons could not be fetched or did not match the checksum; the desktop uses elementary-xfce instead"; fi
rm -rf "$t"
install -d -m 755 /usr/share/witbox/desktop
install -m 644 "$IN/wallpaper.jpg" "$IN/wallpaper-dark.jpg" "$IN/start.png" /usr/share/witbox/desktop/
install -m 755 "$IN/witbox-desktop" /usr/local/bin/witbox-desktop
install -m 755 "$IN/witbox-chat" /usr/local/bin/witbox-chat
cat "$IN/wallpaper.jpg" "$IN/wallpaper-dark.jpg" "$IN/start.png" "$IN/witbox-desktop" | sha1sum | cut -c1-12 > /usr/share/witbox/desktop/version
rm -rf "$IN"
printf '[Desktop Entry]\nType=Application\nName=WitBox desktop\nExec=/usr/local/bin/witbox-desktop\nOnlyShowIn=XFCE;\nNoDisplay=true\nX-GNOME-Autostart-enabled=true\n' > /etc/xdg/autostart/witbox-desktop.desktop
printf '[Desktop Entry]\nType=Application\nName=WitBox chat\nExec=/usr/local/bin/witbox-chat\nOnlyShowIn=XFCE;\nNoDisplay=true\nX-GNOME-Autostart-enabled=true\n' > /etc/xdg/autostart/witbox-chat.desktop
# the mount points of the shared folder exist in the image, so the runtime never creates them as root inside the home folder
cp -a /etc/skel/. /home/bot/ && mkdir -p /home/bot/witbox/user-files /home/bot/witbox/projects /home/bot/witbox/sessions /home/bot/Desktop && chown -R bot:bot /home/bot
echo provision-ok
