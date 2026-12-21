# Providers API — contract between the server and the web UI

Shipped in 1.15 (API keys and local models); subscriptions of other vendors were added in 1.16 and their sandbox in 1.17.

All under `/api`, same auth as the rest (non-GET needs `X-CB: 1`). Secrets are write-only: no response ever
contains an API key or token, only `hasKey: true`.

Errors, for every call below:

| Status | Body | When |
|---|---|---|
| `400` | `{error}` | The request cannot be carried out; `error` is a sentence for the user, in the server's language. A few are English on every server: `models must be a list`, `unknown agent`. `login`, `login/code` and `logout` on a connection that is not a subscription also answer `400`. |
| `403` | `{"error":"missing X-CB header"}` | A non-GET request without `X-CB: 1`. |
| `404` | `{"error":"no such connection"}` | `PATCH`, `DELETE`, `refresh`, `probe`, `login`, `login/code`, `logout` on an id that does not exist. `probe` also answers it for an existing connection when `model` is not one of that connection's models. |
| `404` | `{"error":"not found"}` | Any other path or method under `/api/providers` (for example `GET /api/providers/:id`, `PUT`). |

## Model ids
- Claude through the subscription keeps today's ids (`claude-…`), engine `claude`.
- Every other model is `p:<connectionId>:<modelId>` (e.g. `p:cv8xRW:gpt-5.1`; `<connectionId>` is six letters and digits), engine `generic`.
- A model of a subscription connection has the same id shape, engine `cli`: the vendor's own command-line
  agent runs the bot, with WitBox's tools.
- Existing `local:<id>` settings entries and the OpenAI add-on's models are migrated to connections at startup;
  old ids stored on bots keep resolving (alias) so nothing breaks.

## `GET /api/providers`
```json
{
  "catalog": [ { "id": "openai", "name": "OpenAI", "kinds": ["apikey"], "apiMode": "responses", "baseUrl": "https://api.openai.com/v1",
                 "keyUrl": "https://platform.openai.com/api-keys", "note": {"he": "", "en": ""}, "subscription": null } ],
  "connections": [ { "id": "cv8xRW", "provider": "openai", "label": "OpenAI", "kind": "apikey", "baseUrl": "…", "apiMode": "responses",
                     "hasKey": true, "status": "ok", "error": null, "addedAt": 0, "checkedAt": 0,
                     "models": [ { "id": "gpt-5.1", "name": "GPT-5.1", "ctx": 400000, "enabled": true,
                                   "tier": "full", "probedAt": 0, "price": {"in": 1.25, "out": 10, "cacheRead": 0.125} } ],
                     "auxModel": "gpt-5.1-mini" } ],
  "claude": { "loggedIn": true, "mode": "login", "email": "", "plan": "", "expiresAt": 0, "daysLeft": 29, "connectors": true },
  "aux": { "classify": "claude-haiku-5-5", "memory": "claude-haiku-5-5", "draft": "…", "learn": "…", "routine": "…" },
  "fallback": []
}
```
- `kinds`: `apikey` | `local` (no key; base URL on this machine or LAN) | `custom` (any OpenAI/Anthropic-compatible URL) | `subscription` (see below).
- `status`: `ok` | `error` | `unchecked` | `needs-login` (a subscription connection whose program is not signed in).
- `tier` of a model: `full` | `limited` | `chat` | `unknown` (not probed yet). A model whose `ctx` is below 64,000 is
  reported as `chat` whatever the probe said.
- `price` is USD per million tokens or `null` (local / unknown).
- `aux` always carries the five roles; a role the owner did not choose shows the model it runs on by default.
- `fallback` lists only models that still exist and are enabled. A `claude-…` id is not checked against the Claude
  models: any id that starts with `claude-` is kept (and accepted by the calls below).

## Mutations
| Call | Body | Result |
|---|---|---|
| `POST /api/providers` | `{provider, kind, apiKey?, baseUrl?, apiMode?, label?}` (`provider:"custom"` needs `baseUrl`; `apiMode`: `chat` \| `responses` \| `anthropic`) | the new connection, after listing its models; `400 {error}` with a readable reason for an unknown provider, a missing or invalid `baseUrl`, a missing key (`kind: "apikey"`), or a key or URL that does not work |
| `POST /api/providers/detect-local` | – | `{found: [{provider:"ollama"|"lmstudio", baseUrl, models:[…]}]}` (nothing is saved) |
| `PATCH /api/providers/:id` | any of `{label, apiKey, baseUrl, auxModel, models: {"<modelId>": {enabled?, ctx?}}}` | the connection (details below); `400` for a `baseUrl` that is not an http(s) URL |
| `DELETE /api/providers/:id` | – | `{ok:true, usedBy:[botId…], bots:[…]}` (details below) |
| `POST /api/providers/:id/refresh` | – | the connection with a fresh model list |
| `POST /api/providers/claude/refresh` | – | the Claude sign-in's model list, asked from the account: `{at, models, added:[names], enabled:[names]}` (details below); `502` when the account cannot be asked, and nothing changes |
| `PATCH /api/providers/claude` | `{models: {"<modelId>": {enabled}}}` | `{at, models}`; `404` for a model that has no switch, `409` while a bot is set to the model being switched off |
| `POST /api/providers/:id/probe` | `{model}` | `{tier, ctx, details}`; runs a short scripted tool round trip (a few seconds, costs a few hundred tokens) |
| `PATCH /api/providers/aux` | `{classify?, memory?, draft?, learn?, routine?}` (a model id; `null` or `""` = automatic) | the roles object itself, not wrapped: `{"classify": "…", "memory": "…", "draft": "…", "learn": "…", "routine": "…"}`. Keys other than the five roles are ignored. `400` for a model id that is unknown or not enabled (any `claude-…` id is accepted as it is) |
| `PATCH /api/providers/fallback` | `{models: [modelId…]}` | the stored chain itself, a bare array: `["p:cv8xRW:gpt-5.1", "claude-haiku-5-5"]` (tried in order when a bot's model fails with a rate limit, quota or outage). Duplicates are dropped and only the first 8 entries are kept. `400` when `models` is not an array or names a model that is unknown or not enabled (any `claude-…` id is accepted as it is) |

`PATCH /api/providers/:id`, the `models` map:
- `enabled`: switches a listed model on or off.
- A `<modelId>` the connection does not list is **added** when it is sent with `enabled: true` (letters, digits and
  `. : / @ + -`, up to 120 characters) — for providers whose listing is incomplete. Such a model is kept only until the
  list is rebuilt: `POST …/refresh`, or a change of `apiKey` or `baseUrl`, replaces the list with what the provider
  reports and drops it. An unknown id without `enabled: true` is ignored.
- `ctx`: an integer from 1,000 to 4,000,000 sets the context window; `null` returns to the known size of the model;
  any other value is ignored. Below 64,000 the model's `tier` becomes `chat`.
- `auxModel` must be one of the connection's models, otherwise it is cleared.

`DELETE /api/providers/:id`: the connection and its key are removed; its models leave the helper roles, the fallback
chain, the auto-mode list and the routines that named them. A bot that ran on the connection is **never moved to a
Claude model by this call**. It moves to the first enabled model of another connection of the same kind (API key, local,
subscription), or, when there is none, is left without a working model, flagged as such, until you choose one
for it. A bot whose *fallback* model was on the connection loses that fallback. The response is
`{ok: true, usedBy: [botId…], bots: [{id, name, action: "moved"|"none"|"kept", model, modelName, fallbackCleared}]}`:
what was done to each bot that was affected.

### The models of the Claude sign-in

`GET /api/providers` carries `claudeModels: {at, models: [{id, name, tier, base, enabled, created?, gone?}]}`. The four
models every install starts with are `base: true` and always enabled. `POST /api/providers/claude/refresh` asks the
account which models it offers and adds the rest: a model newer than everything known so far arrives enabled (so a
model that has just been released can be chosen for a bot), an older one arrives switched off. Switches the owner set,
bots' models and the automatic-choice list are not touched. A model the account stops listing is dropped when it is
switched off and kept with `gone: true` while it is on. Enabled models appear in `models` of `/api/state` like the
base ones. Both calls emit `providers`.

## State and events
- `GET /api/state` → `models` stays the flat list the UI already uses, now including every enabled model of every
  connection: `{id, name, tier (price class: 1–4 for Claude models, 1–3 for the models of other connections), provider: "<connection label>", engine: "claude"|"generic"|"cli", toolTier, ctx, connectors: boolean}`.
  A `cli` row also carries `note`/`noteEn` (what it runs through and what it lacks, for the pickers) and
  `limits: {cost: false, usage: boolean, connectors: false, webSearch: false}` (`usage: false` = no token counts are shown).
  `connectors` is true only for Claude-subscription models (the Claude-account connectors work only there).
- Bot fields: `model` (as today, may be `auto`), new optional `fallbackModel`.
- Event on the UI socket when anything here changes: `{type: "providers"}` → the UI refetches.

## Subscriptions
A bot can run on a consumer subscription of another vendor: WitBox starts the vendor's **own official command-line
agent** on the server (its built-in tools switched off, WitBox's tools handed to it), and the owner signs in
**directly with the vendor** inside that program. WitBox never sees the account's password. The program's sign-in
(its tokens) is kept by the program itself, as plain files in its own home `data/cli/<name>/` (mode 700, readable by
the server's account only); WitBox does not encrypt them, unlike API keys, and they go wherever `data/` goes
(backups, copies). A sign-in code the owner pastes (`login/code`) passes through the server on its way to the
program.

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
- Codex CLI is fetched and kept current by the server itself (`server/engine/cli/codex.mjs`: the platform package of
  `@openai/codex` from registry.npmjs.org, taken only when its SHA-512 matches the registry's; `WITBOX_CLI_CODEX` or
  `WITBOX_CLI_NO_UPDATE` switches this off). For the other programs `installHint` is what the owner runs on the server.
- Every connection's list of models is taken from the provider when it is connected and asked for again once a day
  (`server/providers/store.mjs`); the owner's choice of which models are on is kept.

A subscription connection: `{id, provider, label, kind: "subscription", cli, baseUrl: "", apiMode: "cli", hasKey: false,
status: "needs-login"|"ok"|"error", error, account: {email, plan}|null, sandboxed, models: […], …}`. Its models have `price: null`.
`sandboxed` (since 1.17): whether the vendor's program runs in a bubblewrap sandbox on this server — its own file
system with only its home, its program and the tool socket; none of the owner's home or of WitBox's data. `false` on a
host without a working `bwrap` (not installed, or unprivileged user namespaces are blocked): the program then runs as
the server's user, with that user's access to files, and the connection sheet (Settings → Providers → the connection,
row "The app") says so. `CLI_SANDBOX` in `data/config.env`: `auto` (default: sandboxed where it works), `require` (no
sandbox → the connection is `error` and nothing is started), `off`. The check is made once, at start-up; restart the
server after installing bubblewrap or changing the setting. The in-app update does not install bubblewrap — the
installer's root step does (`witbox update`, see `INSTALL.md`).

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
