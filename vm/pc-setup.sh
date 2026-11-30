#!/bin/bash
# Idempotent root setup of the shared computer. Applied by the server on every VM it meets (vm.mjs ensurePcSetup,
# guarded by the version marker below so it is a no-op when nothing changed) and by build-vm.sh on a fresh build.
# Safe to run any number of times while bots are using their desktops: it never stops programs or touches profiles.
# Usage (as root inside the VM): WITBOX_SETUP_VERSION=<id> [WITBOX_SETUP_FORCE=1] bash pc-setup.sh
M=/var/lib/witbox/pc-setup.version
if [ -z "${WITBOX_SETUP_FORCE:-}" ] && [ -n "${WITBOX_SETUP_VERSION:-}" ] && [ "$(cat "$M" 2>/dev/null)" = "$WITBOX_SETUP_VERSION" ]; then echo setup-current; exit 0; fi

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
  # No sign-in, default-browser, privacy-sandbox, promotional or "what's new" screens.
  install -d -m 755 /etc/opt/chrome/policies/managed
  rm -f /etc/opt/chrome/policies/managed/claudebot.json   # the same file under the project's old name
  cat > /etc/opt/chrome/policies/managed/witbox.json <<'EOF'
{"DefaultBrowserSettingEnabled": false, "PromotionalTabsEnabled": false, "BrowserSignin": 0, "SigninInterceptionEnabled": false, "MetricsReportingEnabled": false, "PrivacySandboxPromptEnabled": false, "SuppressUnsupportedOSWarning": true}
EOF
  chmod 644 /etc/opt/chrome/policies/managed/witbox.json
  # The first-run terms-of-service dialog has no policy; it is skipped by --no-first-run or by a "First Run" file in the
  # profile folder. "google-chrome" typed in a shell gets the flags (/usr/local/bin comes first in PATH); the menu and
  # xdg-open use the default profile, which gets the file (new users through /etc/skel, existing users here).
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

if [ -n "${WITBOX_SETUP_VERSION:-}" ]; then install -d -m 700 /var/lib/witbox; echo "$WITBOX_SETUP_VERSION" > "$M"; fi
echo setup-ok
