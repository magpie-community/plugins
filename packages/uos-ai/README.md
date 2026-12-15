# UOS AI on magpie

[UOS AI](https://www.deepin.org/) (deepin's assistant) as an agent magpie
connects: pick one of magpie's models in its row on the Agents page, and
magpie's models become the ones UOS AI offers in its own model list.

Switching the row off, or removing the plugin, takes them out again.

```sh
magpie plugin add @magpie-community/agent-uos-ai
```

## What it does

UOS AI keeps its models in a SQLite database, not in a config file, so the
file magpie writes for an agent is a bridge that this package turns into
UOS AI's list:

```
magpie's agent row                      UOS AI's model list
 (pick a model, switch off, ...)         ~/.local/share/deepin/uos-ai-assistant/db/app
        │                                          ▲
        │ writes                                │ this package writes
        ▼                                          │
  external-models/magpie-bridge.json  ───── watcher ─────┘
```

- `uos-ai.agent.js` is magpie's agent module: the row, its picture, and the
  three keys magpie writes when a model is picked — the gateway's OpenAI
  base, the key magpie keeps for this agent, and the model.
- `index.mjs` is the Bun part. It watches that file and writes UOS AI's
  `provider` and `models` rows to match, reading the model list from
  magpie's own `GET /v1/models` so a model added in magpie shows up with no
  further step.

Because the watcher runs whenever magpie does, there is nothing to press:
the row behaves as any other agent's does.

### When it syncs

The watcher writes UOS AI's list when the bridge file changes and once when
the plugin host starts (that is, when magpie starts). It also retries for a
while after a failure, such as the gateway not being up yet or the database
being locked. There is **no periodic resync**.

That is deliberate: a model deleted in UOS AI is a real delete, and a
periodic resync would bring it back. A deletion therefore stays deleted
until magpie writes the bridge file again (picking a model in the row,
Disconnect, Reconnect) or magpie restarts. A model added in magpie needs one
of those to be picked up; UOS AI itself may also need its model page
reopened before a running window shows the new list.

## What UOS AI gets

One provider, `openai_compatible`, pointing at magpie's gateway, with:

- one model per model magpie has turned on, named as magpie names it;
- its context window, and the reasoning levels magpie reports, where UOS AI
  knows them;
- text, tool calls, and reasoning, as magpie lists them.

Deleting a model in UOS AI deletes its row for real: with no periodic
resync, this package does not add it back on its own. Switching the row off
in magpie takes the provider and every model this package wrote with it,
and leaves the providers you added by hand alone.

## Requirements

- magpie's gateway running (the bridge file carries its address; 3425 is
  the usual port);
- UOS AI installed (it needs UOS AI 3.4.2's tables; checked on that
  version);
- `sqlite3` on the system (`sudo apt install sqlite3`) — it is what writes
  UOS AI's database.

The database is backed up before each write, into `magpie-backups/` beside
it, keeping the last 10.

## Writing another app's database

Worth saying plainly, since a plugin writing another application's
database is not nothing: UOS AI has no config file and no D-Bus method for
adding a model, so this is the only way in that does not patch UOS AI. The
rows written are the ones UOS AI's own settings UI writes, through the
same columns, in one transaction, after a backup. If a later UOS AI
version changes those tables, the write fails loudly rather than
corrupting anything.

Nothing is written on a computer without UOS AI: the watcher does not
start, and the file magpie writes is not made.

## License

MIT
