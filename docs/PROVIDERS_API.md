# Providers API (1.15) — contract between the server and the web UI

All under `/api`, same auth as the rest (non-GET needs `X-CB: 1`). Secrets are write-only: no response ever
contains an API key or token, only `hasKey: true`.

## Model ids
- Claude through the subscription keeps today's ids (`claude-…`), engine `claude`.
- Every other model is `p:<connectionId>:<modelId>` (e.g. `p:k3x9:gpt-5.1`), engine `generic`.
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
- `kinds`: `apikey` | `local` (no key; base URL on this machine or LAN) | `custom` (any OpenAI/Anthropic-compatible URL) | `subscription` (1.16; listed with `"subscription": {"soon": true}` so the UI can show it disabled).
- `status`: `ok` | `error` | `unchecked`. `tier`: `full` | `limited` | `chat` | `unknown` (not probed yet).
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
  connection: `{id, name, tier (1|2|3 price class as today), provider: "<connection label>", engine: "claude"|"generic", toolTier, ctx, connectors: boolean}`.
  `connectors` is true only for Claude-subscription models (the Claude-account connectors work only there).
- Bot fields: `model` (as today, may be `auto`), new optional `fallbackModel`.
- Event on the UI socket when anything here changes: `{type: "providers"}` → the UI refetches.
