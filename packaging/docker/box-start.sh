#!/bin/bash
# Starts the WitBox box: root prepares the box's own podman (the bots' computers), then the WitBox server runs as the
# unprivileged user "witbox" and drives that podman through a socket only it (and root) can open.
set -e
log() { echo "[box] $*"; }
D="${STORAGE_DRIVER:-overlay}"
mkdir -p /etc/containers /run/podman /run/wb /data
printf '[storage]\ndriver = "%s"\nrunroot = "/run/containers/storage"\ngraphroot = "/var/lib/containers/storage"\n' "$D" > /etc/containers/storage.conf

# the data folder: the server's own, private
[ "$(stat -c %u /data)" = 1000 ] || chown -R witbox:witbox /data
chmod 700 /data; chown witbox:witbox /run/wb; chmod 700 /run/wb
# first start: settings that a Docker install always has (the deploy form can override them through the environment)
if [ ! -f /data/config.env ]; then
  printf 'PC_BACKEND=containers\nNET_MODE=builtin\nWITBOX_LANG=%s\n' "${WITBOX_LANG:-en}" > /data/config.env
  chown witbox:witbox /data/config.env; chmod 600 /data/config.env
fi
rm -f /data/server.pid

unset XDG_RUNTIME_DIR
# testing only (LAB_UNMASK_PROC=1): an outer engine that ignores systempaths=unconfined (podman's Docker API); never set on a real host
if [ -n "$LAB_UNMASK_PROC" ]; then for m in $(awk '$5 ~ "^/proc/" {print $5}' /proc/self/mountinfo | sort -r); do umount "$m" 2>/dev/null || true; done; umount /proc/sys 2>/dev/null || true; fi
# Per-bot limits (--memory, --pids-limit) need a writable cgroup tree. Docker mounts it read-only in a container that
# is not privileged: remount it (CAP_SYS_ADMIN, own cgroup namespace) and move the box's own processes into a leaf,
# so the controllers can be handed down to the bots' containers.
if ! touch /sys/fs/cgroup/cgroup.subtree_control 2>/dev/null; then
  mount -o remount,rw /sys/fs/cgroup 2>/dev/null || mount -t cgroup2 -o rw,nosuid,nodev,noexec cgroup2 /sys/fs/cgroup 2>/dev/null || log "the cgroup tree stays read-only: per-bot memory limits will not work"
fi
if mkdir -p /sys/fs/cgroup/box 2>/dev/null; then
  for p in $(cat /sys/fs/cgroup/cgroup.procs); do echo "$p" > /sys/fs/cgroup/box/cgroup.procs 2>/dev/null || true; done
  for c in $(cat /sys/fs/cgroup/cgroup.controllers); do echo "+$c" > /sys/fs/cgroup/cgroup.subtree_control 2>/dev/null || true; done
fi

# the box's podman (root's): an API socket for the server's group only
P=/usr/bin/podman; rm -f /run/podman/podman.sock
$P system service --time=0 unix:///run/podman/podman.sock & for i in $(seq 100); do [ -S /run/podman/podman.sock ] && break; sleep 0.1; done
chgrp witbox /run/podman /run/podman/podman.sock; chmod 750 /run/podman; chmod 660 /run/podman/podman.sock
install -m 755 /opt/box/podman-wrap /usr/local/bin/podman

# the bots' computer image: built once, here, in the background (about 10 minutes); the server and the connect page
# do not wait for it. Settings → Computer shows when it is ready.
if ! $P image exists localhost/witbox-desktop:latest; then
  if [ -f /images/witbox-desktop.tar ]; then log "loading the bots' computer image"; $P load -q -i /images/witbox-desktop.tar || true
  else
    log "building the bots' computer image in the background (first start only, about 10 minutes)"
    ( PATH=/usr/sbin:/usr/bin:/sbin:/bin /opt/witbox/vm/container/build.sh > /run/wb-image-build.log 2>&1 \
        && log "the bots' computer image is ready" || { log "building the bots' computer image failed:"; tail -n 20 /run/wb-image-build.log | sed 's/^/[box]   /'; } ) &
  fi
fi

cd /opt/witbox/server
exec setpriv --reuid=witbox --regid=witbox --init-groups env HOME=/home/witbox USER=witbox node index.mjs
