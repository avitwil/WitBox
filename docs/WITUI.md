# WitUI — answers as interface

WitUI is WitBox's built-in language for visual answers. Instead of writing HTML, a bot writes a few short lines and the
app draws them: cards, numbers, charts, tables, lists, choices, forms and buttons. It works in the chat (while the
answer is still being written), in dashboard widgets, on the phone's home screen and, in a reduced form, on the watch.

It was built for three things:

- **Low cost.** A block is a fraction of the tokens of the same thing in HTML or JSON, and the bots carry a compact
  description of the language (about a thousand tokens, cached) instead of long component documentation.
- **One look everywhere.** Colours, spacing, dark and light theme and right-to-left layout are the app's job, not the
  bot's. A bot cannot produce an ugly widget by picking bad colours.
- **No code runs.** A block is data. Nothing a bot writes in it is executed.

The whole runtime is one file with no dependencies, [`web/witui.js`](../web/witui.js), and its style sheet
[`web/witui.css`](../web/witui.css). The file exposes one object, `WitUI`: `parse` (text → tree), `resolve` (fill a
tree from widget data), `toText` and `flatten` (the plain-text reading), `blocks` (find the blocks inside a message),
`tokens` (a rough token count), `lint` (what is wrong with a block: unknown element names, an unfinished last line)
and `version`.

Most elements can be seen live at `/ui-gallery.html` on your server (25 examples). The gallery has no example yet of
`grid`, `section`, `accordion`, `text`, `badge`, `badges`, `link`, `meter`, `heat`, `spark`, `timeline`, `image`,
`gallery`, `avatar`, `confirm`, `empty`, `status`, nor of the `line`, `pie` and `stack` charts.

## The language

One element per line. Children are indented two spaces under their parent.

````
```ui
card "Flights to Rome" sub="Thu 12 Dec" icon=plane
  stats 2
    stat "$182" "cheapest" delta=-12%
    stat "3h 55m" "direct"
  chart bar [["Mon",210],["Tue",182],["Wed",240]] unit="$"
  btn "Book Tuesday" say="Book the Tuesday flight to Rome" primary
```
````

A line is `name`, then values: `"quoted text"`, numbers, bare words, JSON lists on one line, `key=value` pairs and
flag words such as `primary` or `done`. A line that starts with `|` is a paragraph. The parser never fails: a line
that is still being written is left out until it is complete, and an element the app does not know keeps its text.

| Group | Elements |
|---|---|
| Layout | `card` `row` `col` `grid` `stats` `section` `tabs`/`tab` `fold` `accordion` `carousel` `divider` `spacer` |
| Text | `title` `text` (or `\|`) `note` `quote` `code` `badge` `badges` `kv` `link` `sources` |
| Numbers | `stat` `progress` `ring` `gauge` `meter` `rating` `segments` `barlist` `tracker` `heat` |
| Charts | `chart bar\|line\|area\|donut\|pie\|stack` `spark` |
| Lists | `list`/`item` `steps`/`step` `timeline` `table` `compare` `proscons` `checklist`/`check` |
| Ready-made cards | `weather` `event` `contact` `product` `flight` `recipe` `stock` `place` `map` `task` `countdown` `image` `gallery` `avatar` `icon` |
| Actions | `btn` `buttons` `choices` `options`/`option` `confirm` `form` with `input` `select` `toggle` `slider` `stepper` `date` `textarea` |
| Feedback | `empty` `status` |

`avatar "Dana Levi" "https://…/dana.png" sub="Designer"` shows a face (or the initials when there is no picture) next to a
name. The picture can be the first or the second value, or `src=`; an address is always the picture, never the name, and
a picture from another site waits for a press like every other image in an answer.

`icon=` takes one of the built-in line icons (`sun`, `calendar`, `cart`, `plane`, …) or an emoji. `tone=` is
`ok`, `warn`, `bad`, `info`, `accent` or `muted`, or one of three plain colours: `purple`, `pink`, `orange`. Common
synonyms are understood too (`good`, `success`, `green`, `warning`, `error`, `danger`, `red`, `blue`, `primary`, `gray`).

Bots do not always remember the exact name, so the parser also accepts aliases, among them: `stack` (= `col`),
`metric`/`kpi` (`stat`), `callout`/`tip`/`alert` (`note`), `tags` (`badges`), `heatmap` (`heat`), `graph` (`chart`),
`todo` (`checklist`), `img` (`image`), `person` (`contact`), `trip`/`route` (`flight`), `ticker` (`stock`), `timer`
(`countdown`), `button` (`btn`), `actions` (`buttons`), `chips`/`quick` (`choices`), `choose` (`options`), `details`
(`fold`), `slides` (`carousel`), `hr` (`divider`), `h`/`heading` (`title`), `p` (`text`), `li` (`item`), `bar`
(`progress`), `split` (`segments`), `rank` (`barlist`), `pros` (`proscons`). The names in the table are the ones to
write; the full list the linter knows is `KNOWN` in `web/witui.js`.

## Interaction

- `say="…"` on a button, choice, option or list item sends that text to the bot as the user's next message. After a
  tap the block locks and shows what was chosen, so an old answer cannot be acted on twice.
- `open="url"` opens a link; `copy="text"` copies.
- A `form` collects its fields and sends one message: `say="Book a table for {people} at {time}"` fills in the field
  names; without a template the fields are sent as `label: value` lines.
- Tabs, folds, sortable tables, checklists, sliders and steppers work locally and cost nothing.

## Dashboard widgets

A bot passes the same language to `dashboard_widget` as `ui`, with the changing values in `data`:

```
stat $temp "Outside now" unit="°C" spark=$week
list
  each $rows
    item "{.name}" value=$.qty
btn "Refresh" say="Refresh my shopping widget"
```

`$path` reads a value from the data, `"{path}"` puts it inside a string, and `each $list` repeats its children for
every item (`$.field`, `"{.field}"`). A scheduled refresh then sends only new data, never the layout. HTML widgets are
still available for what the language cannot draw.

On an Android home screen a WitUI widget is tappable: its buttons open the bot's answer sheet. On a Wear OS watch an
answer may carry a few native cards (a number, rows, progress, a short list, a tiny chart and up to three buttons).

## Where a block cannot be drawn

Voice replies, notifications, the chat preview, the sidebar inside a bot's desktop, the learner and the memory all get
the block's plain-text reading (`WitUI.toText`), so nothing is lost and nothing shows raw markup.
