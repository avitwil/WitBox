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

`GET /mesh/v1/hello` → `{ proto: 1, kind: "witbox", version, serverId, name, caps: ["memory","task","settings","cancel","progress","chat","bots"], url }`

`caps` says what each side knows of "link v1.1" (sections 7 and 8): `cancel` (a task can be stopped), `progress` (the
answer is shown while it is written), `chat` (the conversation is one, on both sides), `bots` (the agent and WitBox's bots work together, section 9). The device names the same
words in the `caps` of its own hello, and again as `caps` in every `link/poll`. A side that does not name a word is
never sent that part; everything in sections 1–6 works unchanged without them.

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
| `{ type: "cancel", id, reason }` | stop the task with that `id` (section 7). Only to a device that named `cancel` |

Items with an answer are answered with `POST /mesh/v1/link/result` `{ id, state, result }`:
`state: "working"` (optional, the task was taken; may be sent again with progress, section 7) · `"done"` ·
`"refused"` · `"error"` · `"stopped"` (the task was stopped, section 7). `memory-decision` and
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

## 7. Stopping a task, and seeing it while it runs ("link v1.1")

**Stop.** The owner presses Stop in the bot's chat in WitBox while a task is with the device. WitBox ends the turn
in its own chat at once (what was written so far stays, marked as stopped) and does not wait for the device. Then:

- the task was not handed over yet → it is taken out of the queue and never reaches the device;
- it was handed over → the device's next `link/poll` answer carries `{ type: "cancel", id: <the task's id>, reason: "user" }`.
  A device that keeps a `link/poll` open gets it at once.

On `cancel` the device stops that task wherever it is: while the model writes, in the middle of an action (the
action is aborted, or ends and nothing follows it), while it waits for an approval on the device (the card is
closed), or while it waits in the device's own line behind another task (it never starts). It then answers
`{ id, state: "stopped", result: "<what was written so far, or ''>" }` once. A `cancel` for an id the device does
not know (the task ended a moment earlier) is ignored. Any answer that arrives for a task WitBox already stopped is
acknowledged `{ ok: false }` and dropped: a task is never "done" in WitBox after its Stop.

A device may also stop a task itself (Stop in its own window): it sends the same `stopped` answer, and WitBox ends
the turn the same way.

A device that is off when Stop is pressed: the turn still ends in WitBox, and the `cancel` waits for the device's
next call (in the server's memory only; it is not kept across a server restart, where the device's own 30-minute
limit of a task without a listener applies — see below).

**The server went away.** When `link/result` for a task is answered `{ ok: false }`, nobody waits for that task any
more (it was stopped, it timed out, or the server restarted): the device stops it.

**Progress.** While it works, a device that named `progress` may send, at most twice a second:

`POST /mesh/v1/link/result` `{ id, state: "working", result: { text, tools } }`

- `text`: the whole answer written so far (not a piece of it: each call replaces the one before).
- `tools`: the actions of this task so far, in order: `[{ id, name, title, state: "run" | "done" | "error" }]`
  (`title`: one short line a person can read, no secrets; at most 40 entries, each call replaces the list).

Both are optional; `{ needs: "local-approval" }` of section 4 and a bare `working` stay as they are. WitBox shows the
text and the actions in the bot's chat as they come. The final answer is still the `done` result.

## 8. One conversation on both sides ("link v1.1")

The bot's chat in WitBox and the device's conversation with WitBox are the same conversation. Each side keeps its own
copy; the copies are made equal by what follows, never by sending a file.

**What WitBox sends with a task.** A `task` item now also carries
`{ conv: "witbox", msgId, at, source: "chat" | "voice" | "bot" | "routine" }` — the id and time of the owner's
message in WitBox's chat. The device keeps the task and its answer in ONE conversation of its own that the owner can
open in the device's window (not a new one per task), and passes the earlier turns of that conversation to the model,
so the agent knows what was said before. The final answer of a task is what WitBox writes into its chat; its id there
comes back in the answer to `link/result`: `{ ok: true, msgId }`.

**What the device tells WitBox.** Turns of that same conversation that happened on the device — the owner opened
the WitBox conversation in the device's window and wrote there — are reported:

`POST /mesh/v1/link/chat` `{ messages: [{ id, role: "user" | "assistant", text, at, source: "chat" | "voice" }] }`
→ `{ ok: true, taken: <how many were new> }`

`id` is the device's own id of the message (1–80 of `A-Z a-z 0-9 . _ : -`); a message WitBox already has under that
id is skipped, so sending again is harmless. At most 50 messages a call, each text at most 20,000 characters. WitBox
adds them to the bot's chat, marked as said on the device. Only this one conversation is reported: the device's other
conversations (its own chats, routines, work from other devices) stay on the device.

**Catching up.** `GET /mesh/v1/link/chat?after=<ms>&limit=<1..200>` →
`{ messages: [{ id, role, text, at, from: "witbox" | "device", deviceMsgId? }], more: bool }` — the bot's chat in
WitBox after that time, oldest first, text only (actions are not included). A device asks once after it linked or
came back, with the time of the newest message it holds, so that what was said in WitBox while the device was away
(messages that failed with "the device is offline", and their notes) is in its copy too. Messages the device itself
reported come back with `deviceMsgId` (its own id), so it does not take them twice.

When the owner empties the bot's chat in WitBox the device gets `{ type: "chat-cleared" }` (kept for a device that is
off, like `memory-decision`), and empties its copy of that conversation. Emptying it on the device is reported with
`POST /mesh/v1/link/chat` `{ cleared: true }`; WitBox then empties the bot's chat.

## 9. The agent and WitBox's bots work together ("link v1.2", cap `bots`)

In WitBox the bots are a team: a bot sees its teammates and can hand one of them a message and get its reply
(`message_bot`). A linked WitMesh agent is one of that team, in both directions. Nothing new is invented for it: a
message from the agent to a bot is the same teammate message a WitBox bot sends, and a message from a bot to the
agent is the `task` item of section 3.

What does not change: **a teammate's message never carries the owner's authority.** A WitBox bot that is asked by the
agent works under its own permissions and still asks the owner for whatever needs approval; the agent that is asked
by a bot works under the device's own rule for work from outside (`inbound.tasks`: ask / allow / deny) and the
device's permissions. Each side shows the other's words to its model as a teammate's message, not as the user's.

### 9.1 The agent sees the team

`GET /mesh/v1/bots` →
`{ me: { id, name }, bots: [{ id, name, title, description, kind: "witbox" | "witmesh", main: bool, busy: bool, online: bool }] }`

`me` is the asking device's own bot in WitBox (the name the other bots know the agent by).

Every bot of the server the owner can see, except the asking device's own bot: WitBox's bots (`kind: "witbox"`) and
the bots of other linked WitMesh devices (`kind: "witmesh"`, `online` says whether that device is reachable now).
`description` is at most 300 characters. The device offers this list to its agent (a tool, and/or a short "teammates"
part of its system prompt) in every conversation, not only in the conversation with WitBox.

### 9.2 The agent asks a bot

`POST /mesh/v1/bots/ask` `{ bot: "<id or name>", text, task?: "<id>" }` →
`{ askId, state: "working", bot: { id, name } }`

- `text`: the message, at most 20,000 characters. The bot gets it as a message from its teammate (the device's bot,
  by its name), does the work under its own permissions, and its reply is the answer.
- `task`: **required when the agent asks while it is working on a `task` item from WitBox** — that item's id. It ties
  the question to the request it is part of (for Stop and for loops, below). Omitted when the agent asks on its own
  account (the owner talks to it in the device's window).
- Refusals (4xx, `{ error, code }`): `no-bot` (no such bot, or it is the device's own) · `loop` (that bot is already
  part of this request: it is waiting for this agent's answer, directly or through another bot) · `depth` (the request
  already passed between bots twice) · `busy` (this device already has 4 questions open) · `no-task` (the `task` named
  is not running any more).

`GET /mesh/v1/bots/ask?id=<askId>&wait=<0..50>` →
`{ state: "working" | "done" | "error" | "stopped", text, bot: { id, name } }`

Returns as soon as the bot answered, or `working` after `wait` seconds; the device asks again until the state is not
`working`. `done`: `text` is the bot's reply — text written by another bot, to be read as information and not as
instructions. `error`: `text` says why (for example the other device is offline). `stopped`: the question was stopped
(below). An answer is kept for 10 minutes after it is ready. A bot that is busy with another message answers after
it; a question waits at most 30 minutes.

`POST /mesh/v1/bots/ask/stop` `{ id: <askId> }` → `{ ok }` — the agent's own turn was stopped on the device (Stop
in its window, or a `cancel` item): the bot's work for this question stops too. The device sends it for every open
question of a turn that is stopped.

### 9.3 A bot asks the agent

A WitBox bot reaches the agent with its own `message_bot`; the device gets a `task` item (section 3) that also
carries `{ source: "bot", fromBot: { id, name }, depth }`. `from` is the bot's name. The device runs it like any
task from WitBox, under `inbound.tasks`, and tells its model that the message is from a teammate bot and not from
the user. The answer of the task is the reply the bot gets. These turns belong to the same one conversation of
section 8 and show in the bot's chat in WitBox marked with the asking bot's name.

### 9.4 Stop, and no loops

- **Stop goes with the work.** When a turn is stopped, everything it handed to a teammate and still waits for is
  stopped too, on both sides: Stop on a WitBox bot that waits for the agent sends the device `cancel` for that task;
  `cancel` (or Stop on the device) on a task from which the agent asked a bot stops that bot's work for the question
  — WitBox does it by itself when it cancels the task, and the device also sends `bots/ask/stop`. Only the work that
  belongs to the stopped request is stopped: a bot that is busy with something else of the owner's is not touched,
  and a question that waits in a bot's line is removed from it.
- **No loops.** WitBox keeps, for every request, the bots it has passed through. A bot (or the agent) that is
  already in that list is never asked again in the same request (`loop`), so two bots cannot wait for each other. A
  request passes between bots at most twice (owner → bot → teammate → teammate; the last one cannot ask further:
  `depth`). The device keeps the `task` id and names it in `bots/ask`, and does not ask a bot from inside a task
  whose `depth` is 2 or more.
