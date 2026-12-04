#!/usr/bin/env bash
# Builds the Linux packages of the WitBox desktop app, without root:
#   witbox-app_<version>_amd64.deb     Debian / Ubuntu / Mint / Kali      (dpkg-deb when present, else plain ar + tar)
#   witbox-app-<version>-1.x86_64.rpm  Fedora / RHEL family / openSUSE    (needs rpmbuild; skipped with a message without it)
# Usage: linux-packages.sh <app binary> <witbox-net binary or ""> <icon png (256)> <version> <output dir>
# Both install the same files: /opt/witbox-app/{witbox,witbox-net-linux-x86_64}, a menu entry, the icon, and the command witbox-app.
# The package is named witbox-app so that it never collides with the server's `witbox` command.
set -euo pipefail
BIN="$1"; NET="$2"; ICON="$3"; VER="$4"; OUT="$(mkdir -p "$5" && cd "$5" && pwd)"
[ -f "$BIN" ] || { echo "missing app binary: $BIN" >&2; exit 1; }
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
SUMMARY="WitBox desktop app: your own team of AI bots"
DESC="The WitBox window for the desktop: chat with your bots, watch their computer, get their notifications. It connects to a WitBox server (your own, self-hosted) over your Tailscale network."
R="$W/root"; mkdir -p "$R/opt/witbox-app" "$R/usr/bin" "$R/usr/share/applications" "$R/usr/share/icons/hicolor/256x256/apps" "$R/usr/share/doc/witbox-app"
install -m 755 "$BIN" "$R/opt/witbox-app/witbox"
[ -n "$NET" ] && [ -f "$NET" ] && install -m 755 "$NET" "$R/opt/witbox-app/witbox-net-linux-x86_64" # the name the app looks for next to itself
install -m 644 "$ICON" "$R/usr/share/icons/hicolor/256x256/apps/witbox.png"
ln -s /opt/witbox-app/witbox "$R/usr/bin/witbox-app"
cat > "$R/usr/share/applications/witbox.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=WitBox
GenericName=AI bot team
Comment=Your own team of AI bots
Comment[he]=צוות בוטים משלך
Exec=/opt/witbox-app/witbox
Icon=witbox
Terminal=false
Categories=Network;Office;Utility;
StartupWMClass=witbox
StartupNotify=true
DESKTOP
printf 'WitBox desktop app %s\nCreated by Avi Twil — https://witbox.avitwil.io\nLicence: MIT (https://github.com/avitwil/WitBox/blob/main/LICENSE)\n' "$VER" > "$R/usr/share/doc/witbox-app/copyright"
find "$R" -type d -exec chmod 755 {} +; find "$R" -type f ! -perm -100 -exec chmod 644 {} +

# ---- .deb
DEB="$OUT/witbox-app_${VER}_amd64.deb"; rm -f "$DEB"
mkdir -p "$W/DEBIAN"
cat > "$W/DEBIAN/control" <<CONTROL
Package: witbox-app
Version: $VER
Section: net
Priority: optional
Architecture: amd64
Maintainer: Avi Twil <witbox@avitwil.io>
Installed-Size: $(du -sk "$R" | cut -f1)
Depends: libgtk-3-0t64 | libgtk-3-0, libwebkit2gtk-4.1-0, libc6
Homepage: https://witbox.avitwil.io
Description: $SUMMARY
 $DESC
CONTROL
printf '#!/bin/sh\nset -e\ncommand -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || true\ncommand -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true\n' > "$W/DEBIAN/postinst"
cp "$W/DEBIAN/postinst" "$W/DEBIAN/postrm"; chmod 755 "$W/DEBIAN/postinst" "$W/DEBIAN/postrm"
( cd "$R" && find . -type f ! -path './DEBIAN/*' -printf '%P\0' | sort -z | xargs -0 md5sum ) > "$W/DEBIAN/md5sums"
if command -v dpkg-deb >/dev/null 2>&1 && [ -z "${WITBOX_NO_DPKG:-}" ]; then
  cp -a "$W/DEBIAN" "$R/DEBIAN"; dpkg-deb --root-owner-group -Zxz --build "$R" "$DEB" >/dev/null; rm -rf "$R/DEBIAN"
else # a .deb is an ar archive of three members, in this order
  ( cd "$W/DEBIAN" && tar --owner=0 --group=0 --numeric-owner -czf "$W/control.tar.gz" ./control ./md5sums ./postinst ./postrm )
  ( cd "$R" && tar --owner=0 --group=0 --numeric-owner -czf "$W/data.tar.gz" ./opt ./usr )
  printf '2.0\n' > "$W/debian-binary"
  ( cd "$W" && ar rc "$DEB" debian-binary control.tar.gz data.tar.gz )
fi
echo "built $DEB"

# ---- .rpm
if command -v rpmbuild >/dev/null 2>&1; then
  T="$W/rpm"; mkdir -p "$T/SPECS" "$T/BUILD" "$T/RPMS"
  cat > "$T/SPECS/witbox-app.spec" <<SPEC
Name:           witbox-app
Version:        $VER
Release:        1
Summary:        $SUMMARY
License:        MIT
URL:            https://witbox.avitwil.io
BuildArch:      x86_64
AutoReqProv:    no
Requires:       gtk3, webkit2gtk4.1
%global __os_install_post %{nil}
%global debug_package %{nil}
%description
$DESC
%install
mkdir -p %{buildroot}
cp -a "$R"/. %{buildroot}/
%files
/opt/witbox-app
/usr/bin/witbox-app
/usr/share/applications/witbox.desktop
/usr/share/icons/hicolor/256x256/apps/witbox.png
%doc /usr/share/doc/witbox-app/copyright
%post
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || :
%postun
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || :
SPEC
  rpmbuild --quiet -bb --define "_topdir $T" --define "_build_id_links none" --target x86_64 "$T/SPECS/witbox-app.spec"
  cp "$T"/RPMS/x86_64/witbox-app-"$VER"-1*.rpm "$OUT/witbox-app-${VER}-1.x86_64.rpm"
  echo "built $OUT/witbox-app-${VER}-1.x86_64.rpm"
else
  echo "rpmbuild is not installed: the .rpm package was NOT built (install rpm-build / rpm and run again; the .deb and the plain binary are unaffected)" >&2
fi
