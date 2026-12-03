#!/usr/bin/env node
// Writes seccomp-chrome.json: the container runtime's default profile plus what Google Chrome's own sandbox needs —
// creating user/pid/network namespaces (clone, unshare) and chroot inside them — allowed without conditions.
// Podman's default (containers-common) already allows these for a container with the default capabilities; Docker's
// default and hardened variants do not. Shipping the profile keeps Chrome's sandbox working whatever the host's default
// is. Nothing else is opened: mount, setns, ptrace of other processes, keyctl, bpf… stay exactly as in the default.
// Usage: node make-seccomp.mjs [default-profile.json]   (run again when the runtime's default profile changes)
import fs from 'node:fs';
import path from 'node:path';
const src = process.argv[2] || ['/usr/share/containers/seccomp.json', '/etc/containers/seccomp.json'].find((f) => fs.existsSync(f));
if (!src) { console.error('no default seccomp profile found; pass its path'); process.exit(1); }
const p = JSON.parse(fs.readFileSync(src, 'utf8')), NEED = ['clone', 'unshare', 'chroot'];
// one rule per name: a second rule with another action for the same call is refused by the runtime
p.syscalls = p.syscalls.map((r) => ({ ...r, names: r.names.filter((n) => !NEED.includes(n)) })).filter((r) => r.names.length);
p.syscalls.push({ names: NEED, action: 'SCMP_ACT_ALLOW', args: [], comment: "WitBox: Google Chrome's sandbox (user namespaces)", includes: {}, excludes: {} });
fs.writeFileSync(path.join(import.meta.dirname, 'seccomp-chrome.json'), JSON.stringify(p, null, 1) + '\n');
console.log('seccomp-chrome.json written from', src);
