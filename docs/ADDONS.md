# WitBox add-on packages

An add-on is a folder with one file, `addon.mjs`, that plugs a capability into the server without changing its core.

To write one, start with the SDK: [docs/SDK.md](SDK.md) ([עברית](SDK.he.md); on the website:
[witbox.avitwil.io/sdk.html](https://witbox.avitwil.io/sdk.html)). This page is the reference for the package format.

| Where | For |
|---|---|
| `<install>/addons/<id>/addon.mjs` | packages that ship with WitBox |
| `<data>/addons/<id>/addon.mjs` | packages the owner of the server added |

Every package is **off** until it is switched on in **Settings → Add-ons**. An add-on runs inside the server process with
the server's rights, so install only packages you trust. The server loads add-ons at start-up; restart it after adding one.

## The contract

`addon.mjs` default-exports an object. Only `id` and `name` are required.

```js
export default {
  id: 'example',                 // a-z, 0-9, "-" (2–32 chars); also the folder of its data
  version: '1.0.0',
  name: 'דוגמה', nameEn: 'Example',
  description: '…', descriptionEn: '…',

  // Settings shown on the Add-ons screen. type: secret | text | toggle | select.
  groups: [{ id: 'conn', title: 'חיבור', titleEn: 'Connection' }],
  fields: [
    { key: 'apiKey', type: 'secret', group: 'conn', label: 'מפתח', labelEn: 'Key', hint: '…', hintEn: '…' },
    { key: 'feature', type: 'toggle', default: true, needs: 'apiKey', label: '…' },
    { key: 'mode', type: 'select', default: 'a', options: [['a', 'א', 'A'], ['b', 'ב', 'B']], label: '…' },
    { key: 'model', type: 'text', default: 'x', advanced: true, label: '…' },
  ],

  async init(ctx) {},                      // once, when the add-on is first on (server start, or when it is switched on)
  async changed(ctx, patch) {},            // after the user changed something
  async status(ctx) { return { lines: [{ ok: true, label: 'Connection', text: 'connected' }] }; },
  actions: [{ name: 'test', label: 'בדיקה', labelEn: 'Test', run: async (ctx) => ({ title: '…', text: '…' /* url, code */ }) }],

  // What the add-on gives the bots (all optional, all called only while the add-on is on):
  prompt(ctx, bot) { return '# Example\n- when to use mcp__bot__example_tool …\n'; },
  tools(ctx, turn, kit) {                  // added to every bot's own tool server (mcp__bot__<name>)
    const { tool, z, txt, errOut, safe } = kit;
    return [tool('example_tool', 'What it does.', { text: z.string() }, safe(async ({ text }) => txt('ok ' + text)))];
  },
  models(ctx) { return [{ id: 'model-x', name: 'Model X', note: '…', noteEn: '…' }]; },   // shown as addon:<id>:model-x
  provider(ctx, model) { return { model, env: { ANTHROPIC_BASE_URL: '…', ANTHROPIC_AUTH_TOKEN: '…' }, engineName: 'Model X', dropTools: ['WebSearch'] }; },
  voice(ctx) { return { tts: async (text) => ({ type: 'audio/mpeg', buf }), stt: async (buf, lang) => 'text' }; },
};
```

### `ctx`

| | |
|---|---|
| `ctx.settings` | current values of the non-secret fields (defaults filled in) |
| `ctx.setSettings({…})` | change settings from code |
| `ctx.secret(key)` / `ctx.hasSecret(key)` | a secret field, decrypted / whether it is set |
| `ctx.dataDir` | a private folder for the add-on's own files |
| `ctx.enabled`, `ctx.language()`, `ctx.log()` | |

Secrets are encrypted at rest with the vault key (`data/vault.key`), are never sent to a client, and must never be put
into a prompt or a tool result.

### `kit` (for tools)

`tool`, `z` (zod), `txt(text)`, `errOut(text)`, `safe(fn)`, `uid(n)`, `botDir` (the bot's workspace), `botFile(rel)`
(a workspace path, refused if it leads outside), `pushBlock(block)` (add a block to the chat message, e.g.
`{ type: 'file', name, path: 'files/x.png', size }`), `setStatus('working')`, `askUser({ title, items })` (an approval card;
returns `'deny'` when refused).

### Model providers

An add-on is no longer the usual way to add a model provider: since 1.15 providers are connected in
**Settings → Providers** (an API key, a local model, or a subscription), and the server's own engine speaks the three
common wire formats — OpenAI chat completions, OpenAI responses and Anthropic messages — without a translator. See
[PROVIDERS_API.md](PROVIDERS_API.md).

`models()` and `provider()` remain for add-ons written before that. Models an add-on lists run on the same engine as
the models of a connection. The older path, in which `provider()` returns an environment (`ANTHROPIC_BASE_URL`, …)
that points the Claude engine at a local translator speaking the Anthropic Messages API (`addons/openai/proxy.mjs`),
is used only when `legacyTranslate` is set in the server's settings. Either way, bots on such models keep their
computer, tools, memory and approvals; the connectors of the Claude account are not attached to them.

## The OpenAI add-on

What the add-on gives today is the set of **tools for every bot**, whatever model the bot itself runs on:

| Connection | Gives |
|---|---|
| API key (billed per use by OpenAI) | image generation, speech and transcription tools, voice chat through OpenAI, consulting GPT |
| ChatGPT subscription (the Codex CLI signed in on the server) | consulting GPT only: here Codex runs with every tool that could touch the server switched off, so it answers questions and nothing else |

**Bots on GPT models** are set up in Settings → Providers, not in the add-on:

- with an OpenAI **API key** (billed per use by OpenAI). An API key and a list of chat models that were entered in
  the add-on are copied into a Providers connection when the server starts, and model ids stored on bots keep working;
- with a **ChatGPT subscription** (since 1.16, experimental): the Codex CLI runs the bot with WitBox's tools. See
  "Subscriptions" in [PROVIDERS_API.md](PROVIDERS_API.md).

## WitBox connectors

A connector is an add-on made with `connector()` from `server/wbconnector.mjs`: a service every bot can use, on any
model, through one sign-in. The owner switches it on under Settings → Add-ons, pastes the service's access token once
(kept encrypted on the server; it never reaches a bot or a model: the server makes the calls itself, to the service's
own address only), and sets in the connector's card what each bot may do with it: no access, read, or read and write
(asking before a write, or not).

To a bot a connector is one tool, `wb_<id>`, taking `{ command, args }`. Every answer reaches the bot marked as
outside content. A connector is a single file, `addons/<id>/addon.mjs`:

```js
import { connector, need, clip } from '../../server/wbconnector.mjs';
export default connector({
  id: 'example', name: 'Example', nameEn: 'Example', description: '…', descriptionEn: '…',
  base: () => 'https://api.example.com/v1',
  headers: (ctx) => ({ authorization: 'Bearer ' + ctx.secret('token') }),
  whoami: async (api) => (await api('/me')).name,          // proves the token works (the card's status line)
  commands: {
    items: { mode: 'read', sig: 'items(limit?)', help: 'the items', run: async (api, a) => api('/items', { query: { limit: a.limit } }) },
    add: { mode: 'write', sig: 'add(name)', help: 'a new item', run: async (api, a) => api('/items', { method: 'POST', json: { name: need(a, 'name') } }) },
  },
});
```

`mode: 'write'` is what decides whether the owner is asked. Return only what a bot needs (short fields, `clip()` for
long text). `tests/wbconnector.test.mjs` runs every command of every shipped connector against a stand-in service.
Shipped: GitHub, Notion, Slack, Telegram, Todoist, Trello, Linear, Jira, Home Assistant.
