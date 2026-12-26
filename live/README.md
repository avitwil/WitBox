# WitBox Live

The tool behind the **Control my computer** button of [WitBox](../README.md): a bot works on the computer its owner is
sitting at. The screen is captured continuously and read **on that computer** into a text map; the deciding model gets
that text only. No frame is stored or sent.

It runs on Windows and on Linux (X11). The WitBox server hands the built tool out from the button itself
(`GET /api/live/tool`), so most people never build it.

## How it works

`witbox-live --connect https://your-witbox-server` keeps a line to the server (`/ws/live`, `server/live.mjs`) and shows
nothing until **Control my computer** is pressed and confirmed in a bot's chat. Then a small bar (the "island") opens
at the top of the screen, takes a task (typed or spoken) and shows what the bot is doing. The model runs through the
server, on any model the owner connected; only the text map of the screen goes up, and the model's actions come back.

- `core/` — the tool (Rust): capture and change detection, the screen map from the system's accessibility
  information with local text recognition as the fallback, the action executor, the island window, voice.
- `win-setup/` — the one-file installer for Windows.
- `brain/brain.mjs` — the bridge to the deciding model for running the tool on its own, without a server connection.
- `test/` — end-to-end tests on a private virtual display (`run.sh`, `notes.sh`), a scripted stand-in model
  (`mock-brain.mjs`) and a stand-in server (`mock-server.mjs`).

The tool learns its server from `--connect`, from `WITBOX_URL`, or from the file `server.txt` beside the program. The
address must be `https://`; plain `http://` is accepted only for this computer (loopback) and for the owner's tailnet
(`100.64.0.0/10`, a `*.ts.net` name), because the line carries the keyboard and the mouse. The
server writes its own address after the last byte of the Windows installer it hands out; the installer puts it in
`server.txt`, so a double click is enough.

## What the bot can do there

Click and double click an element of the map, type into a field or at the keyboard focus, press a key or a
combination, scroll, wait, ask the person a yes/no question, and **drag**: press the left button at one point, move
through up to 64 points with the button held, and release (`{"do":"drag","path":[[x,y],…]}`). A drag draws a line in a
drawing program, moves or resizes something, or selects an area. Every point of a drag must be inside the focused
window; the release always goes out, also when the person stops the task in the middle. So that a point can be chosen,
the map gives the window's place and size, the size of every large element, and lists a large area with nothing
readable in it as a `canvas`.

## Stopping

The island's ✕ and Stop act on the island's own thread: from that moment no click, key or pointer move goes out, the
island is hidden, and if the working thread has not closed the session within 3 s the tool closes it with the server
and starts itself afresh. Moving the mouse during a task stops the task. Saying "stop" / "עצור" stops a running task;
any other sentence is passed to the model as an interruption.

## Voice

In a session started from WitBox the tool first asks for WitBox's own speech recognition (`{t:'voice',on:true}`): a
WitBox page open on the same computer listens with WitBox's dictation code (`web/voice.js`: the browser's recogniser
in Chrome and Edge, the server's `/stt` elsewhere) and its text comes down the line. With no such page within 4 s, a
page that goes away, or a recogniser that cannot start, the tool recognises speech locally with whisper.cpp
(`whisper-server`), and the island says so. On Linux the microphone is read through PipeWire (`pw-record`); on Windows
through the system's wave input, and the two speech models are fetched once from the server into
`%LOCALAPPDATA%\WitBoxLive\models`.

Settings (microphone, speech language, model) are in the island's gear panel and in `settings.json`
(`~/.config/witbox-live` on Linux, `%APPDATA%\witbox-live` on Windows). The island's texts follow the language of the
WitBox server (Hebrew or English).

## Build

    live/win-setup/whisper.sh     # once: the speech engine for Windows (whisper.cpp, MIT)
    live/build.sh                 # → downloads/witbox-live-linux-x86_64 and downloads/WitBox-Live-Setup.exe

Needs rustup's toolchain with the `x86_64-pc-windows-gnu` target, mingw-w64 (with g++), and the libatspi, GTK 3 and
WebKitGTK development packages. At run time the Linux tool needs `tesseract` and `xdotool`, and `whisper-server` and
`pw-record` for local voice. A server serves the tool from its `downloads/` folder; a copy in `data/live/tool/` takes
precedence (a build of your own).

## Windows

Same program, other back ends (`core/src/win/`): GDI screen capture, SendInput for mouse and keys (typing is by
character, any script), UI Automation for the screen map, the text recognition built into Windows as the fallback, the
island in WebView2. A window that runs as administrator cannot be operated unless the tool does too.
`WitBox-Live-Setup.exe` copies the files to `%LOCALAPPDATA%\WitBoxLive` and starts the tool; running it again replaces
an older copy. The tool does not start by itself after a restart of the computer: run the file again. `live.log` is in
`%APPDATA%\witbox-live`.

## Running it on its own

From this folder, with a WitBox server's files beside it (`../server`): `core/target/release/witbox-live --local` opens
the island on the current desktop; type a task. Working alone is never a fallback: without `--local` a copy that
knows no server stops and says so (`--server DIR` and `--brain FILE` belong to `--local`). Flags: `--task "…" --once`, `--voice`, `--list-mics`, `--mic NAME`,
`--lang he|en|auto`, `--model ID`, `--map` (print the screen map and exit), `--no-island`.

## What the server keeps

`data/live/sessions.jsonl`: who started a session, on which computer, each task and its result. `data/live/tool.log`:
how the tool runs (its version, the screen's size, how long steps took, what failed). Neither holds what is on the
screen.

## Checks without Windows

Under Wine on a private display, with `test/mock-server.mjs` standing in for the server. Wine has no WebView2 and almost
no UI Automation, so the island and the screen map are not covered there; capture, mouse, keys, typing, the line to
the server, the session flow and voice recording are.
