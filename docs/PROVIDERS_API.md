# Providers API (1.15, subscriptions added in 1.16) — contract between the server and the web UI

All under `/api`, same auth as the rest (non-GET needs `X-CB: 1`). Secrets are write-only: no response ever
contains an API key or token, only `hasKey: true`.

## Model ids
- Claude through the subscription keeps today's ids (`claude-…`), engine `claude`.
- Every other model is `p:<connectionId>:<modelId>` (e.g. `p:k3x9:gpt-5.1`), engine `generic`.
- A model of a subscription connection (1.16) has the same id shape, engine `cli`: the vendor's own command-line
  agent runs the bot, with WitBox's tools.
- Existing `local:<id>` settings entries and the OpenAI add-on's models are migrated to connections at startup;
  old ids stored on bots keep resolving (alias) so nothing breaks.

## `GET /api/providers`
```json
{
  "catalog": [ { "id": "openai", "name": "OpenAI", "kinds": ["apikey"], "apiMode": "responses", "baseUrl": "https://api.openai.com/v1",
                 "keyUrl": "https://platform.openai.com/api-keys", "note": {"he": "", "en": ""}, "subscription": null } ],
  "connections": [ { "id": "k3x9", "provider": "openai", "label": "OpenAI", "kind": "apikey", "baseUrl": "…", "apiMode": "responses",
                     "hasKey": true, "status": "ok", "error": null, "addedAt": 0, "checkedAt": 0,
                     "models": [ { "id": "gpt-5.1", "name": "GPT-5.1", "ctx": 400000, "enabled": true,
                                   "tier": "full", "probedAt": 0, "price": {"in": 1.25, "out": 10, "cacheRead": 0.125} } ],
                     "auxModel": "gpt-5.1-mini" } ],
  "claude": { "loggedIn": true, "mode": "login", "email": "", "plan": "", "expiresAt": 0, "daysLeft": 29, "connectors": true },
  "aux": { "classify": "claude-haiku-5-5", "memory": "claude-haiku-5-5", "draft": "…", "learn": "…", "routine": "…" },
  "fallback": []
}
```
- `kinds`: `apikey` | `local` (no key; base URL on this machine or LAN) | `custom` (any OpenAI/Anthropic-compatible URL) | `subscription` (1.16, see below).
- `status`: also `needs-login` for a subscription connection whose program is not signed in.
- `status`: `ok` | `error` | `unchecked` | `needs-login`. `tier`: `full` | `limited` | `chat` | `unknown` (not probed yet).
- `price` is USD per million tokens or `null` (local / unknown).

## Mutations
| Call | Body | Result |
|---|---|---|
| `POST /api/providers` | `{provider, kind, apiKey?, baseUrl?, apiMode?, label?}` (`provider:"custom"` needs `baseUrl`; `apiMode`: `chat` \| `responses` \| `anthropic`) | the new connection, after listing its models; `400 {error}` with a readable reason when the key or URL does not work |
| `POST /api/providers/detect-local` | – | `{found: [{provider:"ollama"|"lmstudio", baseUrl, models:[…]}]}` (nothing is saved) |
| `PATCH /api/providers/:id` | any of `{label, apiKey, baseUrl, auxModel, models: {"<modelId>": {enabled?, ctx?}}}` | the connection |
| `DELETE /api/providers/:id` | – | `{ok:true, usedBy:[botId…]}`; bots on its models fall back to the default model and are listed |
| `POST /api/providers/:id/refresh` | – | the connection with a fresh model list |
| `POST /api/providers/:id/probe` | `{model}` | `{tier, ctx, details}`; runs a short scripted tool round trip (a few seconds, costs a few hundred tokens) |
| `PATCH /api/providers/aux` | `{classify?, memory?, draft?, learn?, routine?}` (model ids or `null` = automatic) | `aux` |
| `PATCH /api/providers/fallback` | `{models: [modelId…]}` | `fallback` (tried in order when a bot's model fails with a rate limit, quota or outage) |

## State and events
- `GET /api/state` → `models` stays the flat list the UI already uses, now including every enabled model of every
  connection: `{id, name, tier (1|2|3 price class as today), provider: "<connection label>", engine: "claude"|"generic"|"cli", toolTier, ctx, connectors: boolean}`.
  A `cli` row also carries `note`/`noteEn` (what it runs through and what it lacks, for the pickers) and
  `limits: {cost: false, usage: boolean, connectors: false, webSearch: false}` (`usage: false` = no token counts are shown).
  `connectors` is true only for Claude-subscription models (the Claude-account connectors work only there).
- Bot fields: `model` (as today, may be `auto`), new optional `fallbackModel`.
- Event on the UI socket when anything here changes: `{type: "providers"}` → the UI refetches.

## Subscriptions (1.16)
A bot can run on a consumer subscription of another vendor: WitBox starts the vendor's **own official command-line
agent** on the server (its built-in tools switched off, WitBox's tools handed to it), and the owner signs in
**directly with the vendor** inside that program. WitBox never sees a password or a token and stores none; the
sign-in lives in the program's own home under `data/cli/<name>/`.

Catalogue entries of kind `subscription` carry what is known about the program right now:
```json
{ "id": "chatgpt", "name": "ChatGPT", "kinds": ["subscription"], "apiMode": "cli", "baseUrl": "", "keyUrl": "",
  "note": {"he": "…", "en": "…"},
  "subscription": { "cli": "codex", "app": "Codex CLI", "vendor": "OpenAI", "installed": true, "version": "0.163.0",
                    "minVersion": "0.163.0", "tooOld": false,
                    "installHint": {"command": "npm install -g @openai/codex", "url": "https://…"},
                    "login": "device" } }
```
- Providers: `chatgpt` (Codex CLI), `xai-grok` (Grok Build), `google-antigravity` (Antigravity CLI; also
  `"experimental": true, "safer": "google"` — the id of the API-key provider to offer instead).
- `installed` is looked up on every `GET /api/providers` (PATH, `~/.local/bin`, `~/.cache/witbox-cli/<cli>/`), so
  "Check again" is simply a refetch. `login`: `device` (a link and a code to type there) | `link` (a link only) |
  `paste` (a link; the page then shows a code that is pasted back with `login/code`).
- An entry with `"subscription": {"soon": true}` (a server before 1.16) cannot be connected.

A subscription connection: `{id, provider, label, kind: "subscription", cli, baseUrl: "", apiMode: "cli", hasKey: false,
status: "needs-login"|"ok"|"error", error, account: {email, plan}|null, sandboxed, models: […], …}`. Its models have `price: null`.
`sandboxed` (1.20): whether the vendor's program runs in a bubblewrap sandbox on this server — its own file system with
only its home, its program and the tool socket; none of the owner's home or of WitBox's data. `false` on a host
without a working `bwrap` (not installed, or unprivileged user namespaces are blocked): the program then runs as the
server's user, as before 1.20, and the connection sheet says so. `CLI_SANDBOX` in `data/config.env`: `auto` (default),
`require` (no sandbox → the connection is `error` and nothing is started), `off`. The check is made once, at start-up.

| Call | Body | Result |
|---|---|---|
| `POST /api/providers` | `{provider, kind: "subscription", label?, acceptRisk?}` | the connection, `status: "needs-login"` (or `ok` when the program was already signed in). `400 {error}` when the program is not installed or too old, when this subscription is already connected (one account per server), and for `google-antigravity` unless `acceptRisk: true` is sent |
| `POST /api/providers/:id/login` | – | starts the program's own sign-in and returns `{state: "waiting", url, code, needsCode, expiresAt, error: null}` (`code` is `null` when the vendor shows none). The program keeps waiting in the background; calling again while it waits returns the same sign-in |
| `GET /api/providers/:id/login` | – | `{state: "waiting"\|"done"\|"failed"\|"expired"\|"idle", error, url?, code?, needsCode?, expiresAt?}` — poll every ~2 s. `done`: the connection is `ok` and its models are listed (refetch `/api/providers`). `idle`: no sign-in was started since the server came up |
| `POST /api/providers/:id/login/code` | `{code}` | only while `needsCode`: hands the code the vendor's page showed to the waiting program; the state then moves to `done` or `failed` |
| `POST /api/providers/:id/logout` | – | the connection, `status: "needs-login"` |
| `POST /api/providers/:id/refresh` | – | asks the program again whether it is signed in and what models it offers |
| `PATCH /api/providers/:id` | `{label, models: {…}}` | as for other connections (`apiKey` and `baseUrl` are ignored) |
| `DELETE /api/providers/:id` | – | as for other connections; the program is signed out as well |

A turn on a signed-out program fails with a readable error and flips the connection to `needs-login`
(`{type: "providers"}` is emitted). Fallback (`fallbackModel`, the global chain) works from and to these models.
