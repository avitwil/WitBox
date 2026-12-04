# The watch reaching WitBox by itself (built-in connection) — spike findings and what was built

The watch app normally talks only to the phone app (Wearable Data Layer), and the phone calls the server.
The question was whether the watch can reach the server on its own (Wi-Fi / LTE) when the phone is away, using the
same in-process Tailscale node the phone app has (`net/mobile`, `libwitboxnet.so`, `net.witbox.net.NetNode`).

## Spike (Wear OS 4 emulator `witbox_wear`, API 33, x86_64, against a local Headscale)

Build: `./gradlew :wear:assembleSpike -PwitboxWearAbis=x86_64` — the debug app plus `NetSpike`, installed next to the
real app as `net.witbox.app.spike`:
`adb shell am start -n net.witbox.app.spike/net.witbox.wear.NetSpike --es target http://<server> --es control http://<headscale>`

| Question | Result |
|---|---|
| Does the library load and run in a Wear OS app process? | Yes. Same `.so`, same Java wrapper as the phone; the interface list from `ConnectivityManager`/`NetworkInterface` works on Wear OS too. First start: `needs-login` with a link after 1.1 s. |
| After the sign-in | `running` 4 s after the registration, `/api/mobile/summary` through the node answered 200 (the watch's own tailnet identity). |
| Cold start (process start → first answer from the server), already signed in | 7 s, 10 s, 10 s, 15 s, 20 s over five runs: about 4 s until the node is on the tailnet, then 3–16 s until the first connection gets through. The same client on the host PC takes 10–16 s against this Headscale, so this is tsnet + relay set-up, not the watch. The emulator cannot reach the STUN port, so every run went through the DERP relay; on a real network expect the lower end, on a real watch CPU expect more for the first 4 s. |
| Memory | The watch app alone: 38 MB PSS. With the node up: 62–68 MB PSS (+27 MB; the Go heap is not given back after the node stops, only when the process ends). |
| APK size | 5.8 MB → 19.2 MB with both ARM ABIs (armeabi-v7a 17.5 MB / 6.8 MB compressed, arm64-v8a 18.3 MB / 6.5 MB compressed; Google requires the 64-bit library next to a 32-bit one). `WITBOX_WEAR_ABIS=armeabi-v7a` gives 12.6 MB for 32-bit-only watches. The update that travels from the phone over Bluetooth grows by the same factor. |
| Background limits | Left in the background for 5 minutes with the node up, the process was neither killed nor disconnected on the emulator (Headscale kept showing it online). That is not a promise: a cached app on a watch is frozen or killed when memory is short, and nothing here asks for a foreground service. The feature is therefore built for the foreground only (below). |

Not measured (no hardware): a real watch (32-bit ARM, slower CPU, 1.5–2 GB RAM), LTE, battery drain, Wi-Fi that
sleeps when the watch is on Bluetooth, a real tailnet with HTTPS.

## Decision: built, opt-in, foreground only

It works and the phone path stays untouched, so the minimal feature is in the release build. The costs that would
have stopped it: a start measured in minutes, crashes, or a node that has to stay up in the background — none of
those. The costs that remain and are the owner's call: the APK is 3.3× larger and the first answer without the phone
takes 10–20 s. If that is too much, removing `ndk { abiFilters … }`/`jniLibs` from `wear/build.gradle` and returning
`DataLayerTransport` from `Env` gives the old app back (the direct path then never becomes "usable").

- `Transport` has a third implementation behind the existing abstraction. `LinkTransport` (what `Env` returns) sends
  everything to the phone first, as before. Only when a message could **not be handed to the phone at all** (no
  node in reach — `onSendFailed`) and the watch is set up, the same request goes through `DirectTransport`:
  `GET /api/mobile/summary`, `POST /api/mobile/ask` + `GET /api/mobile/reply` (long poll, the same progress frames),
  `POST /api/mobile/stop`, `POST /api/tts {compact:true}` for the spoken answer. The frames the UI gets are the ones
  the phone would have sent. Updating the watch app still needs the phone.
- Setup happens while the phone is nearby, and is off by default: the phone app's server screen has "Watch: connect
  by itself when this phone is away". When it is on, the phone's answer to `/witbox/summary` carries
  `direct: {server, control}` (the watch has no settings of its own; absent = off, the watch forgets it and deletes
  the node's keys). The watch then starts its node once, gets the sign-in link and sends it to the phone
  (`/witbox/login {url}`), which shows a notification that opens the link in the phone's browser. The phone accepts
  only a link to `https://login.tailscale.com/` or to the configured control server. After the sign-in the watch is
  its own device on the tailnet (`witbox-watch-<model>`); the server must allow its login like any other device
  (`settings.allowedLogins` — the same user who signed in).
- The node is started on demand and lives only while the app is on screen: `onPause` → stopped 30 s later (a
  running question keeps it until the answer came), `onDestroy` → stopped at once. No service, no wake lock beyond
  the one the app already holds while a bot answers.
- Keys: `getNoBackupFilesDir()/net`, app-private (mode 700), never backed up (`allowBackup=false` as well). The
  release manifest gains `INTERNET` and `ACCESS_NETWORK_STATE`; cleartext is allowed to `127.0.0.1` only
  (`res/xml/network_security_config.xml`) — that is the loopback proxy, the traffic behind it is WireGuard.
- While the watch connects by itself the list says "No phone nearby. Connecting directly…" and waits up to a minute
  instead of 10 s.

## Tested / not tested

Tested on the emulator (no phone paired, so every request takes the direct path; debug extras
`--es direct_server … --es direct_control …` stand in for what the phone sends, and the sign-in link is written to
the log): sign-in, the bot list, a question with its answer, the server's "no voice" answer falling back to the
watch's own voice, the node stopping in the background and coming back.

Not tested: the phone side end to end (the two emulators are not paired: the `direct` field in the summary, the
`/witbox/login` notification), the spoken answer as audio (the dev server has no TTS engine: 503), `stop`, and
everything listed under "Not measured".
