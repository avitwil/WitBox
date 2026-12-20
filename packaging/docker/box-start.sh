#!/bin/bash
# Starts the WitBox box: root prepares the ground (the data folder, a cgroup tree the server may divide), then
# everything runs as the unprivileged user "witbox": the WitBox server and its own rootless podman (the bots'
# computers), exactly as on a host installed with install.sh. Nothing in the box keeps running as root.
set -e
log() { echo "[box] $*"; }
D="${STORAGE_DRIVER:-overlay}"
U=/run/user/1000; G=/var/lib/containers/witbox   # the server's podman: its runtime folder, and its storage in the "containers" volume
rm -rf "$U" /tmp/storage-run-1000 /tmp/containers-user-1000 /tmp/podman-run-1000   # what a start before this one left: podman must see a fresh start, as after a reboot
mkdir -p /run/wb /data "$U" "$G" /home/witbox/.config/containers
printf '[storage]\ndriver = "%s"\nrunroot = "%s/containers"\ngraphroot = "%s"\n' "$D" "$U" "$G" > /home/witbox/.config/containers/storage.conf
chown witbox:witbox "$U" "$G" /home/witbox/.config /home/witbox/.config/containers /home/witbox/.config/containers/storage.conf; chmod 700 "$U" "$G"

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
mount --make-rshared / 2>/dev/null || true
# Per-bot limits (--memory, --pids-limit) need a cgroup tree the server's podman may divide. Docker mounts the tree
# read-only in a container that is not privileged: remount it (CAP_SYS_ADMIN, own cgroup namespace), keep root's few
# processes in a leaf, and hand the branch "wb" to the server's user: the server in wb/server, each bot beside it.
if ! touch /sys/fs/cgroup/cgroup.subtree_control 2>/dev/null; then
  mount -o remount,rw /sys/fs/cgroup 2>/dev/null || mount -t cgroup2 -o rw,nosuid,nodev,noexec cgroup2 /sys/fs/cgroup 2>/dev/null || log "the cgroup tree stays read-only: per-bot memory limits will not work"
fi
if mkdir -p /sys/fs/cgroup/box /sys/fs/cgroup/wb/server 2>/dev/null; then
  for p in $(cat /sys/fs/cgroup/cgroup.procs); do echo "$p" > /sys/fs/cgroup/box/cgroup.procs 2>/dev/null || true; done
  for g in /sys/fs/cgroup /sys/fs/cgroup/wb; do for c in $(cat $g/cgroup.controllers); do echo "+$c" > $g/cgroup.subtree_control 2>/dev/null || true; done; done
  chown witbox:witbox /sys/fs/cgroup/wb /sys/fs/cgroup/wb/cgroup.procs /sys/fs/cgroup/wb/cgroup.subtree_control /sys/fs/cgroup/wb/cgroup.threads 2>/dev/null || true
  chown -R witbox:witbox /sys/fs/cgroup/wb/server 2>/dev/null || true
  echo $$ > /sys/fs/cgroup/wb/server/cgroup.procs 2>/dev/null || true
fi

# from here on: the server's user only
AS=(setpriv --reuid=witbox --regid=witbox --init-groups env HOME=/home/witbox USER=witbox XDG_RUNTIME_DIR="$U" PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin)
# Docker's syscall filter (seccomp) forbids what a container engine needs (pivot_root, the kernel keyring): say so plainly
if grep -q '^Seccomp:[[:space:]]*2' /proc/self/status 2>/dev/null; then
  log "WARNING: this container was started with Docker's default syscall filter. The bots' computers cannot be built or started this way."
  log "         Use this version's docker-compose.yml (it has 'seccomp=unconfined' under security_opt) and run: docker compose up -d"
fi
"${AS[@]}" podman info >/dev/null 2>/run/wb/podman-check.log || { log "the box's podman does not start (the bots' computers will not work):"; tail -n 5 /run/wb/podman-check.log | sed 's/^/[box]   /'; log "the container needs the options of this version's docker-compose.yml (security_opt: seccomp, apparmor, systempaths)"; }

# the bots' computer image: built once, here, in the background (about 10 minutes); the server and the connect page
# do not wait for it. Settings → Computer shows when it is ready.
if ! "${AS[@]}" podman image exists localhost/witbox-desktop:latest; then
  if [ -f /images/witbox-desktop.tar ]; then log "loading the bots' computer image"; "${AS[@]}" podman load -q -i /images/witbox-desktop.tar || true
  else
    log "building the bots' computer image in the background (first start only, about 10 minutes)"
    ( "${AS[@]}" /opt/witbox/vm/container/build.sh > /run/wb/image-build.log 2>&1 \
        && log "the bots' computer image is ready" || { log "building the bots' computer image failed:"; tail -n 20 /run/wb/image-build.log | sed 's/^/[box]   /'; } ) &
  fi
fi

cd /opt/witbox/server
exec "${AS[@]}" node index.mjs
