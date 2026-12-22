# WitBox as one Docker container (a one-click VPS install): the WitBox server, its built-in Tailscale node, and its
# own podman, which runs one container per bot inside this one (the bots' computers, server/vmc.mjs). Nothing of the
# bots shows in the host's `docker ps`; `docker compose down -v` removes all of it.
#
# The app is the SIGNED release package of WITBOX_VERSION, checked exactly as install.sh checks it: the release's
# SHA256SUMS must carry the WitBox release key's signature (release-key.pem, beside this file) and the package must
# match it. Anything that does not check out stops the build. Build context: this folder (packaging/docker).
ARG BASE=docker.io/library/debian:trixie
FROM ${BASE}
ARG WITBOX_VERSION=1.27.1
ARG RELEASE_BASE=https://github.com/avitwil/WitBox/releases/download/v${WITBOX_VERSION}
ARG NODE_MAJOR=24
ARG NOVNC_VERSION=1.6.0
ARG NOVNC_SHA256=5066103959ef4e9b10f37e5a148627360dd8414e4cf8a7db92bdbd022e728aaa
ENV DEBIAN_FRONTEND=noninteractive
LABEL org.opencontainers.image.source=https://github.com/avitwil/WitBox org.opencontainers.image.licenses=Apache-2.0 \
      org.opencontainers.image.description="WitBox server: one container, the bots' computers inside"
# Debian trixie: podman 5, run rootless by the server's user (pasta is the bots' network)
RUN apt-get update -q && apt-get install -y -q --no-install-recommends \
      podman passt uidmap crun catatonit fuse-overlayfs nftables ca-certificates curl tar xz-utils openssl socat openssh-client \
      ffmpeg procps psmisc python3 bubblewrap iproute2 jq \
 && apt-get clean && rm -rf /var/lib/apt/lists/*
# Node.js, checked against its published SHA-256 list (as install.sh does)
RUN set -e; base=https://nodejs.org/dist/latest-v${NODE_MAJOR}.x; cd /tmp; curl -fsSLO --retry 3 $base/SHASUMS256.txt; \
    f=$(grep -o "node-v[0-9.]*-linux-x64.tar.xz" SHASUMS256.txt | head -1); curl -fsSLO --retry 3 $base/$f; grep " $f\$" SHASUMS256.txt | sha256sum -c -; \
    tar -xJf $f -C /usr/local --strip-components=1 --exclude='*/include' --exclude='*/share/doc' --exclude='*/share/man'; rm -f /tmp/node-* /tmp/SHASUMS256.txt; node -v
# The server's user. Its id range (100000+) is where the bots' containers' own ids land: never a real user of the host.
RUN useradd -m -u 1000 -s /bin/bash witbox \
 && echo "witbox:100000:65536" > /etc/subuid && echo "witbox:100000:65536" > /etc/subgid
# the signed release: package, checksums, signature
COPY release-key.pem /opt/box/release-key.pem
RUN set -e; mkdir /tmp/rel; cd /tmp/rel; \
    curl -fsSL --retry 3 -o SHA256SUMS "$RELEASE_BASE/SHA256SUMS"; curl -fsSL --retry 3 -o SHA256SUMS.sig "$RELEASE_BASE/SHA256SUMS.sig"; \
    openssl base64 -d -A -in SHA256SUMS.sig -out sig.bin; \
    openssl dgst -sha256 -verify /opt/box/release-key.pem -signature sig.bin SHA256SUMS || { echo "SHA256SUMS is not signed with the WitBox release key: stopping"; exit 1; }; \
    curl -fL --retry 3 -o witbox-linux-x86_64.tar.gz "$RELEASE_BASE/witbox-linux-x86_64.tar.gz"; \
    grep -E '^[0-9a-f]{64} [ *]witbox-linux-x86_64\.tar\.gz$' SHA256SUMS | sha256sum -c - || { echo "the package does not match the signed SHA256SUMS: stopping"; exit 1; }; \
    tar -xzf witbox-linux-x86_64.tar.gz -C /opt; test -f /opt/witbox/server/index.mjs; \
    v="$(cat /opt/witbox/VERSION)"; [ "$v" = "$WITBOX_VERSION" ] || { echo "the package is version $v, not $WITBOX_VERSION"; exit 1; }; \
    cd /; rm -rf /tmp/rel
# the server's modules, noVNC (checked), the network sidecar from the package, the `witbox` command
RUN set -e; cd /opt/witbox/server && npm ci --omit=dev --no-audit --no-fund --loglevel=error && npm cache clean --force >/dev/null 2>&1; \
    ls node_modules/@anthropic-ai/claude-agent-sdk-linux-x64*/claude >/dev/null; \
    curl -fsSL --retry 3 -o /tmp/novnc.tgz https://github.com/novnc/noVNC/archive/refs/tags/v${NOVNC_VERSION}.tar.gz; echo "${NOVNC_SHA256}  /tmp/novnc.tgz" | sha256sum -c -; \
    mkdir -p /opt/witbox/vendor/novnc && tar -xzf /tmp/novnc.tgz -C /opt/witbox/vendor/novnc --strip-components=1 && rm /tmp/novnc.tgz; \
    mkdir -p /opt/witbox/runtime && install -m 755 /opt/witbox/downloads/witbox-net-linux-x86_64 /opt/witbox/runtime/witbox-net; \
    chmod +x /opt/witbox/bin/witbox /opt/witbox/vm/container/build.sh; ln -s /opt/witbox/bin/witbox /usr/local/bin/witbox; rm -rf /opt/witbox/data
COPY box-start.sh podman-wrap containers.conf /opt/box/
RUN chmod 755 /opt/box/box-start.sh && install -m 755 /opt/box/podman-wrap /usr/local/bin/podman && cp /opt/box/containers.conf /etc/containers/containers.conf
ENV WITBOX_DATA=/data PC_BACKEND=containers NET_MODE=builtin WITBOX_RUN_DIR=/run/wb WITBOX_IN_DOCKER=1 SETUP_PORT=8080
EXPOSE 8080
VOLUME ["/data", "/var/lib/containers"]
CMD ["/opt/box/box-start.sh"]
