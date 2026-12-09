# The bots' computer as a container image (for hosts that cannot run the QEMU/KVM machine): Ubuntu 24.04, the same
# XFCE desktop look, real Google Chrome with its sandbox ON, Xvfb + x11vnc (unix socket only), xdotool/xclip/ImageMagick.
# The owner's own desktop ("My computer", WITBOX_OWNER=1) uses TigerVNC's Xvnc instead, so its size can follow the device.
# Build context is vm/ (the desktop files are shared with the virtual machine):  vm/container/build.sh
FROM docker.io/library/ubuntu:24.04
# EXTRAS: more packages for parity with the virtual machine, e.g. "libreoffice-writer libreoffice-calc libreoffice-impress libreoffice-gtk3 ffmpeg atril"
ARG EXTRAS=""
ENV DEBIAN_FRONTEND=noninteractive LANG=en_US.UTF-8
RUN apt-get update -q && apt-get install -y -q --no-install-recommends \
      xfce4 xfce4-terminal xfce4-taskmanager xfce4-whiskermenu-plugin xfce4-xkb-plugin mousepad ristretto thunar-archive-plugin xarchiver \
      dbus-x11 x11-xserver-utils x11-utils xdg-utils xdg-user-dirs desktop-file-utils adwaita-icon-theme-full librsvg2-common greybird-gtk-theme elementary-xfce-icon-theme arc-theme \
      fonts-inter fonts-noto-core fonts-noto-color-emoji fonts-liberation fonts-dejavu culmus hunspell-he locales tzdata \
      python3 python3-gi gir1.2-gtk-3.0 python3-pip python3-venv git curl wget unzip zip jq nodejs npm \
      xvfb x11vnc tigervnc-standalone-server x11-xserver-utils xdotool xclip imagemagick sudo ca-certificates procps psmisc iproute2 less nano file bzip2 xz-utils $EXTRAS \
 && curl -fsSL -o /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb \
 && apt-get install -y -q --no-install-recommends /tmp/chrome.deb && rm -f /tmp/chrome.deb \
 && apt-get purge -y -q xfce4-screensaver light-locker gnome-keyring 2>/dev/null; apt-get clean && rm -rf /var/lib/apt/lists/* /usr/share/doc/* /usr/share/man/* \
 && command -v google-chrome-stable xfce4-session Xvfb x11vnc xdotool
COPY desktop/ /usr/share/witbox/desktop.in/
COPY container/provision.sh container/entrypoint.sh /usr/local/lib/witbox/
RUN bash /usr/local/lib/witbox/provision.sh && chmod 755 /usr/local/lib/witbox/entrypoint.sh
USER bot
WORKDIR /home/bot
ENTRYPOINT ["/usr/local/lib/witbox/entrypoint.sh"]
