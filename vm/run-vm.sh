#!/bin/bash
# WitBox shared computer: Ubuntu Server 24.04 + XFCE under QEMU/KVM. Reachable from the host only (127.0.0.1).
# Size comes from data/config.env (VM_RAM_GB, VM_CPUS), written by the installer. Extra arguments go to QEMU.
cd "$(dirname "$0")"
DATA="${WITBOX_DATA:-../data}"
[ -f "$DATA/config.env" ] && . "$DATA/config.env"
CPUS="${VM_CPUS:-6}"; RAM="${VM_RAM_GB:-16}"
# data/pcshare: one sub-folder per bot, shared with that bot's user only (mounted inside the VM by the server).
mkdir -p "$DATA/pcshare"; SHARE="$(cd "$DATA/pcshare" && pwd)"
vm() {
  ${EXEC:-} qemu-system-x86_64 -name "${VM_NAME:-witbox-pc}" -enable-kvm -machine q35 -cpu host \
   -smp "$CPUS",sockets=1,cores="$CPUS",threads=1 -m "${RAM}G" \
   -drive file="${VM_DISK:-ubuntu.qcow2}",if=virtio,format=qcow2,cache=writeback,discard=unmap \
   -netdev user,id=n0,hostfwd=tcp:127.0.0.1:"${VM_RDP_PORT:-13389}"-:3389,hostfwd=tcp:127.0.0.1:"${VM_SSH_PORT:-10022}"-:22 -device virtio-net-pci,netdev=n0 \
   -fsdev local,id=wbshare,path="$SHARE",security_model=none -device virtio-9p-pci,fsdev=wbshare,mount_tag=witbox \
   -device virtio-rng-pci "$@" -vnc 127.0.0.1:"${VM_VNC_DISPLAY:-50}" -usb -device usb-tablet \
   -monitor unix:"${VM_MONITOR:-monitor.sock}",server,nowait
}
# Smooth mode of the owner's desktop (server/gpu.mjs writes data/vm-gpu.env): the server's graphics card is shared
# with the machine through virtio-gpu with OpenGL (virgl) — not handed over to it. When the machine cannot start that
# way, it starts as before, without the card, and data/vm-gpu.failed says why (the server tells the owner).
VM_GPU_RENDERNODE=""; [ -f "$DATA/vm-gpu.env" ] && . "$DATA/vm-gpu.env"
if [ -n "$VM_GPU_RENDERNODE" ] && [ ! -c "$VM_GPU_RENDERNODE" ]; then echo "The graphics device $VM_GPU_RENDERNODE does not exist on the server" > "$DATA/vm-gpu.failed"
elif [ -n "$VM_GPU_RENDERNODE" ]; then
  rm -f "$DATA/vm-gpu.failed"; t0=$(date +%s)
  vm -vga none -device virtio-vga-gl -display egl-headless,rendernode="$VM_GPU_RENDERNODE" "$@" 2> >(tail -c 4000 > "$DATA/vm-gpu.log")
  rc=$?; [ $(( $(date +%s) - t0 )) -ge 30 ] && exit $rc   # it ran: this was an ordinary shutdown
  sleep 1; { echo "QEMU exited with code $rc right after starting with the graphics card"; tail -n 3 "$DATA/vm-gpu.log" 2>/dev/null; } > "$DATA/vm-gpu.failed"
fi
EXEC=exec vm -vga std -display none "$@"
