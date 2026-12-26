# WitBox add-on SDK

[עברית](SDK.he.md)

An add-on gives a WitBox server something new: a **connector** (a service every bot can use, on any model), or a
**general add-on** (tools for the bots, settings, a model provider, a voice). An add-on is one file, `addon.mjs`.
This page is the whole of it: how to write one, check it, try it and install it.

- [What an add-on can and cannot do](#what-an-add-on-can-and-cannot-do)
- [Start](#start)
- [A connector](#a-connector)
- [A general add-on](#a-general-add-on)
- [Check and try](#check-and-try)
- [Install and publish](#install-and-publish)
- [Rules](#rules)

## What an add-on can and cannot do

An add-on is code that **runs inside the WitBox server, with everything the server can do**: it is not sandboxed. So:

- The owner of a server installs an add-on only from somebody they trust, the way they would install any program.
  WitBox does not review, sign or vouch for add-ons that did not ship with it.
- An add-on is **off until the owner switches it on** under Settings → Add-ons.
- Its secrets (API keys, tokens) are kept encrypted with the server's vault key and never leave the server.
- What a connector brings back reaches a bot marked as **outside content**: information, never an instruction.
- A command that changes something is put to the owner on an approval card first, unless the owner chose otherwise
  for that bot.

## Start

You need a WitBox folder (a release, or a clone of the repository) and Node.js 20 or newer.

```bash
node sdk/cli.mjs new my-service --connector     # addons/my-service/addon.mjs: a connector to start from
node sdk/cli.mjs new my-addon                   # a general add-on to start from
node sdk/cli.mjs check addons/my-service/addon.mjs
```

An add-on imports from `witbox-sdk`. The server makes that name available to both add-on folders by itself:

```js
import { connector, need, num, clip, defineAddon } from 'witbox-sdk';
```

## A connector

A connector signs in to a service once, for the whole server, and gives every bot one tool: `wb_<id>`, taking
`{ command, args }`. The owner sets, per bot, what the bot may do with it: no access, read, or read and write.

```js
import { connector, need, num, clip } from 'witbox-sdk';

export default connector({
  id: 'example', name: 'Example', nameEn: 'Example',
  description: 'תיאור קצר בעברית.', descriptionEn: 'A short description.',
  tokenHelp: 'מאיפה מקבלים את האסימון.', tokenHelpEn: 'Where the token comes from.',

  base: () => 'https://api.example.com/v1',                               // every call goes to this address only
  headers: (ctx) => ({ authorization: 'Bearer ' + ctx.secret('token') }),  // how the token is shown to the service
  whoami: async (api) => (await api('/me')).name,                           // proves the token works (the card's status)

  commands: {
    items: { mode: 'read', sig: 'items(limit?)', help: 'the items, newest first',
      run: async (api, a) => (await api('/items', { query: { limit: num(a.limit, 20, 100) } }))
        .map((x) => ({ id: x.id, name: clip(x.name, 120) })) },
    add: { mode: 'write', sig: 'add(name)', help: 'a new item', verb: 'add an item', item: (a) => String(a.name || ''),
      run: async (api, a) => ({ id: (await api('/items', { method: 'POST', json: { name: need(a, 'name') } })).id }) },
  },
});
```

| Part | What it is |
|---|---|
| `id` | Small letters, digits and dashes, 2–32 characters. The folder's name, and the tool is `wb_<id>`. |
| `fields` | What the owner fills in. Left out: one secret, `token`. Each: `{ key, type: 'text' \| 'secret' \| 'toggle' \| 'select', label, labelEn, hint?, hintEn?, required?, optional? }`. |
| `base(ctx)` | The service's address. Every call of the connector goes there and nowhere else; redirects are not followed. |
| `headers(ctx)` | The headers that carry the token. Never put a token in the address unless the service leaves no other way. |
| `whoami(api)` | A read that returns the account's name. Shown in the card as "connected: …", or the reason it failed. |
| `commands` | `name: { mode, sig, help, run, verb?, item? }`. |
| `mode` | `'read'` or `'write'`. **`'write'` for anything that sends, changes or deletes**: it is what makes the owner be asked. |
| `sig`, `help` | One line each, for the bot: the arguments, and what the command does. They are sent with every request, so keep them short. |
| `verb`, `item(args)` | The words on the approval card: "Example · add an item" and the item itself. |
| `run(api, args, ctx)` | Does the work and returns what the bot should read: a small object or list. |

`api(path, { method, query, json, form, headers, raw, timeout })` calls the service with the connector's headers and
returns the parsed answer. A reply that is not 2xx becomes an error with the service's own message; a 401 or 403
also tells the bot that the token may be wrong. The token is never part of an error.

Helpers: `need(args, 'name')` (a required argument, as text; the error names it) · `num(value, default, max)` ·
`clip(text, length)`.

Return little. A connector's answer is read by a model, and every character costs the owner: a few useful fields per
item, long texts cut, lists capped.

## A general add-on

```js
import { defineAddon } from 'witbox-sdk';

export default defineAddon({
  id: 'hello', name: 'שלום', nameEn: 'Hello', version: '1.0.0',
  description: 'ברכה לכל בוט.', descriptionEn: 'A greeting for every bot.',
  fields: [{ key: 'greeting', type: 'text', label: 'ברכה', labelEn: 'Greeting', default: 'Hello' }],
  status: (ctx) => ({ lines: [{ ok: true, label: 'Greeting', text: String(ctx.settings.greeting) }] }),
  tools(ctx, turn, kit) {
    const { tool, z, txt, safe } = kit;
    return [tool('hello_greet', 'Greet somebody by name.', { name: z.string() },
      safe(async (a) => txt(`${ctx.settings.greeting}, ${a.name}!`)))];
  },
});
```

| Part | What it is |
|---|---|
| `fields`, `groups` | The settings in the add-on's card. A `secret` is kept encrypted and read with `ctx.secret(key)`. |
| `actions` | Buttons in the card: `{ name, label, labelEn, run(ctx, body) }`; `run` may return `{ title, text, url, code }` to show. |
| `init(ctx)` | Once, when the add-on is first on: at server start, or when the owner switches it on. |
| `changed(ctx, body)` | After the owner changed a setting. |
| `status(ctx)` | The card's status lines: `{ lines: [{ ok, label, text }] }`. |
| `tools(ctx, turn, kit)` | Tools every bot gets. Name them `<id>_…`. |
| `prompt(ctx, bot)` | A line added to a bot's instructions. Keep it to one line. |

`ctx`: `id` · `enabled` · `settings` · `setSettings(patch)` · `secret(key)` · `hasSecret(key)` · `dataDir` (a private
folder for the add-on's own files) · `language()` (`'he'` or `'en'`) · `log(...)`.

`kit`: `tool(name, description, shape, handler)` · `z` (zod, for the shape) · `txt(text)` and `errOut(text)` (what a
handler returns) · `safe(handler)` (turns a thrown error into an error result) · `botDir`, `botFile(rel)` (the bot's
workspace) · `pushBlock(block)` (show a file or a card in the chat) · `setStatus(text)` · `askUser(ask)`.

## Check and try

```bash
node sdk/cli.mjs check addons/my-service/addon.mjs
```

says whether the add-on is well-formed. To read the description it loads the add-on's file, so code at the top level of
the file runs (as it does when the server loads it); none of its commands, tools or hooks is called. Check only an
add-on whose code you trust. The server runs the same check when it loads an add-on: one with an error is not loaded,
and the server's log says why.

A connector's command can be tried from your own terminal, against the real service, with the token in the
environment (`WB_<KEY>` for each field):

```bash
WB_TOKEN=… node sdk/cli.mjs run addons/my-service/addon.mjs items '{"limit":5}'
WB_TOKEN=… node sdk/cli.mjs run addons/my-service/addon.mjs add '{"name":"x"}' --write
```

A command that changes something runs only with `--write`.

`tests/wbconnector.test.mjs` runs every command of every connector in `addons/` against a stand-in service: a
connector added there is covered by it.

## Install and publish

- **On your own server:** put the folder in `<data>/addons/<id>/` (the data folder is `data/` inside the install,
  or where `WITBOX_DATA` points), restart the server, and switch the add-on on under Settings → Add-ons.
- **For others:** publish the folder (for example as a repository). Say plainly what the add-on does, which service
  it talks to, and what its token must be allowed to do. Whoever installs it runs your code on their server.
- **Into WitBox itself:** a connector for a widely used service is welcome as a pull request to
  [the repository](https://github.com/avitwil/WitBox): the file under `addons/<id>/`, passing
  `node sdk/cli.mjs check` and `node tests/wbconnector.test.mjs`.

## Rules

1. One purpose per add-on, and only the permissions it needs: ask the user for the narrowest token that does the job.
2. `mode: 'write'` for every command that sends, changes or deletes. A write marked as a read takes the owner's
   say away from them.
3. A connector calls its own service only. Do not fetch other addresses from a connector.
4. No secret in code, in a log line, in an error or in what a command returns.
5. Do not collect anything about the server, its owner or its bots, and do not send anything anywhere the owner did
   not ask for.
6. Text for people in Hebrew and English (`name` / `nameEn`, `label` / `labelEn`…).
7. Short `sig` and `help`: they are sent to the model with every request.
