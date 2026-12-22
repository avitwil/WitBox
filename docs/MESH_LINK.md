# The link between WitBox and WitMesh — "link v1"

WitMesh is one agent installed on a device itself. This is the contract of the connection between a WitMesh agent
and a WitBox server: what WitBox answers (`server/meshlink.mjs`) and what it expects from the agent on the device.

Ground rules:

- **The device calls out; the server never dials a device.** Everything is JSON over HTTP under `/mesh/v1/` on the
  address WitBox already has on the owner's tailnet (HTTPS, through `tailscale serve` or WitBox's built-in node).
  Nothing new listens anywhere. A WitMesh on the server machine itself may use the server's own unix socket instead.
- **Linking happens only after the user said yes on the device.**
- **When linked, the WitBox server is the main one**: the central memory is there, and work can be handed from it to
  the agent on the device. The agent appears in WitBox as one more bot.
- **Each agent keeps its own memory and goes on working when the server is off.** Memory is asked for when needed,
  never synchronised; where two answers differ nothing is overwritten and the user chooses.
- **A lost device can be cut off.**

Every request must be `application/json` on POST and must not carry `Origin` or `Sec-Fetch-Site` (the door is for
agents, not for web pages). Over the tailnet the caller must be a device of the owner's Tailscale login, like every
other request to WitBox. Errors are `{ "error": "...", "code": "..." }` with a 4xx status.

## 1. Finding a WitBox on the same machine

WitBox writes `${XDG_CONFIG_HOME:-~/.config}/witbox/server.json` (mode 600, no secret in it):

```json
{ "product": "witbox", "proto": 1, "version": "1.27.2", "serverId": "wb_0123456789abcdef", "name": "kali",
  "socket": "/path/to/data/server.sock", "url": "https://name.tailnet.ts.net" }
```

The file exists and `GET /mesh/v1/hello` answers on `socket` → a WitBox server works on this computer. `url` is the
server's tailnet address ("" until it is known). A server in a container does not write this file on the host; such
a server is linked by its tailnet address, like one on another computer.

`GET /mesh/v1/hello` → `{ proto: 1, kind: "witbox", version, serverId, name, caps: ["memory","task","settings"], url }`

## 2. Linking

`POST /mesh/v1/link/request` `{ device: <the device's hello>, settings: <snapshot> }`

The device's hello: `{ proto: 1, kind: "desktop" | "server", version, caps: [...], device: { id, name, role, os } }`
(the flat form `{ proto, deviceId, name, role, kind, os, version }` is read too).

- **On the server's own socket** (same machine, same user): answered at once
  `{ state: "approved", linkId, deviceKey, serverId, url }`.
- **Over the tailnet** (another computer): `{ state: "waiting", linkId }`. The owner approves in WitBox
  (Settings → WitMesh; a notification is sent). The device asks
  `GET /mesh/v1/link/status?id=<linkId>` → `{ state: "waiting" | "approved" | "denied", deviceKey? }`.
  The key is handed over **once**, to the tailnet address that asked. A request that is not answered within 15
  minutes is denied.

From then on every call carries `Authorization: Bearer <deviceKey>`. The server keeps only a hash of the key and
pins the device to the tailnet address it linked from (the first tailnet address it calls from, for a device linked
on the socket). The device keeps the key sealed in its own vault.

`401` with code `not-linked` or `revoked` on any call = the link is gone: drop the key, go on working alone.
No answer at all = the server is off: go on working alone and try again later.

`POST /mesh/v1/link/leave` — the device ends the link itself.

## 3. The channel

`POST /mesh/v1/link/poll` `{ wait: 0..50 (seconds), settings: <snapshot>, online: true }` → `{ items: [...] }`

The call returns as soon as something waits for the device, or empty after `wait`. A device that is linked keeps one
such call open; while it does, WitBox shows it as online. Items:

| item | what the device does |
|---|---|
| `{ id, type: "task", text, localOnly, from }` | work for the agent, under the device's own rule for work from outside (`inbound.tasks`: ask / allow / deny) |
| `{ id, type: "memory-query", q, keys, role }` | answer like a memory question of another device: `{ items, held }` |
| `{ id, type: "settings", patch, auth }` | apply the change (section 4) |
| `{ id, type: "memory-decision", item }` | the user settled a conflict on the server (or on another device): take the item, close the conflict |
| `{ id, type: "revoked", deviceId, node, name }` | another linked device was cut off in WitBox |
| `{ type: "unlinked" }` | this device was cut off or unlinked: drop the key |

Items with an answer are answered with `POST /mesh/v1/link/result` `{ id, state, result }`:
`state: "working"` (optional, the task was taken) · `"done"` · `"refused"` · `"error"`. `memory-decision` and
`revoked` need no answer; they are kept for a device that is off and handed over once when it next asks.

A task waits up to 30 minutes for its answer, a memory question 30 seconds, a settings change 1 minute (11 minutes
when it is confirmed on the device).

The same routes, with the same bodies, are served on the server's own socket and on its tailnet address. A WitMesh on
the server machine uses the socket: a call from that machine to the server's own tailnet address is held by WitBox's
local gate (`server/access.mjs`), like every other program on the server machine.

## 4. Settings changed from WitBox

The device owns its settings; WitBox only passes a change on. The snapshot the device sends in `link/request` and in
every `link/poll` (no secrets — the server keeps the fields below and drops everything else):

```json
{ "device": { "id", "name", "role", "kind", "os" }, "version": "0.1.0", "lang": "he|en",
  "permissions": { "mode": "basic|full|custom",
                   "custom": { "osLevel": "user|admin|root", "ask": { "delete", "send", "pay", "install", "system": true },
                               "tools": [], "apps": [], "folders": [] } },
  "inbound": { "memory": true, "tasks": "ask|allow|deny" },
  "models": { "mode": "auto|manual", "current": "<account>:<model>", "accounts": [{ "id", "kind", "name", "models": [] }] },
  "levels": { "user": true, "admin": false, "root": false },
  "tools": [{ "name", "description" }],
  "authMethods": [], "manyDevices": false, "totp": false, "managed": false }
```

`patch` is an object of the same shape holding only what changes:

| in the patch | |
|---|---|
| `device.name`, `lang`, `models.mode`, `models.current` | applied at once, answered `done` |
| `permissions` (the whole object), `inbound` (the whole object), `device.role`, `device.kind` | **protected** |

A protected change is **confirmed on the device itself**. The device answers
`{ id, state: "working", result: { needs: "local-approval" } }`, shows a card in its own window ("WitBox asks to
change: …"), and the owner confirms there by the device's own rule — one device: the computer's password or
fingerprint; several devices: the authenticator code and a yes from a second device. Then
`{ id, state: "done", result: { settings: <new snapshot> } }` or `{ id, state: "refused", result: { reason } }`
(`reason: "timeout"` after ten minutes without an answer; `"unknown:<key>"` for a field the device does not know).
WitBox shows "waiting for approval on the device" meanwhile, takes one protected change at a time per device, and
waits eleven minutes at most.

`auth` in the item is `null` or `{ method: "totp", code }` — a code from the authenticator app that the owner typed
in WitBox, used on the device for the code part. **The computer's password never travels through the server**: WitBox
has no field for it, refuses a request that carries one, and the device refuses `{ method: "password" }`. WitBox does
not keep or log the code.

## 5. Memory

An item: `{ key, text, scope: "user", topics: [], sensitive, at, device, deviceName }` (WitMesh's own shape).
Device-scope knowledge never crosses.

- Device → server: `POST /mesh/v1/memory/query` `{ role, q, keys }` →
  `{ items, held: [{ id, key, topics, why, at, hash }], ticket, notes: [{ title, src, text, at }] }`.
  `held` are items named without their text (sensitive, or outside the asking agent's role). After the user approves
  **on the asking device**: `POST /mesh/v1/memory/release` `{ ticket, ids }` → `{ items }` (a ticket works once, for
  10 minutes, for the device it was given to). `notes` are notes of WitBox's shared brain that fit the question:
  background to read, not items to keep.
- Device → server: `POST /mesh/v1/memory/decision` `{ item }` — what the user decided on the device. The server
  takes it and tells the other linked devices (not when the item is sensitive).
- Server → device: the `memory-query` item, only when the owner asks WitBox to check with the devices. What is new
  is adopted; a different answer for the same key becomes a conflict the owner settles in WitBox, and the decision
  goes out as `memory-decision`.

## 6. A lost device

The owner cuts a device off in WitBox (Settings → WitMesh). Its key stops working, its open call is answered
`unlinked`, its tailnet addresses are refused by the whole WitBox server (the same switch as Settings → Devices), its
bot leaves the list, and every other linked device gets a `revoked` item. "Allow again" only lets the device ask
anew: it has to be approved again and gets a new key.
