# @magpie-community/agent-zycode

[zycode](https://github.com/zy1233/pi-python) (the ACP agent `pi-agent-cli-lc`,
the terminal UI `zypi` and the VS Code extension `zycode.zycode`) as a magpie
agent. magpie has no setup of its own for zycode; with this plugin it is on
magpie's Agents page like the agents magpie ships with. Unofficial.

```sh
magpie plugin add @magpie-community/agent-zycode
```

Then pick one of magpie's models in zycode's row. zycode keeps its model in
the `[model]` table of `agent.toml` and its keys in `local.env`, both in its
home. magpie cannot edit TOML and writes one fixed file, so magpie writes
to a file of this package's own, and the host part of this package copies
the values into the home that zycode uses.

## Which home

zycode 1.3.0 moved its home from `~/.pi-python` to `~/.zycode`. The host
part finds the home with zycode's own rule, at each change:

1. `$ZYCODE_HOME`, else `$PI_HOME` (trimmed; an empty value is ignored; a
   leading `~` is expanded);
2. else `~/.zycode`, if it is there;
3. else `~/.pi-python`, if it is there (an install that did not run
   `zycode migrate-home`);
4. else `~/.zycode`.

The host part never makes the home folder: a new `~/.zycode` would make
zycode leave an existing `~/.pi-python`. On a new install, start zycode
once. Until then, magpie's log says
`zycode bridge paused, zycode's files left as they are: zycode's folder … is not there yet`,
and the model is set as soon as the folder is there.

When the home changes while magpie is connected (you ran
`zycode migrate-home`, or set `ZYCODE_HOME`), the old home is put back as
it was, and the new one gets magpie's lines. The copy that `migrate-home`
made of the old files is put back first, so switching magpie off later
restores your own file there too.

## The files

`~/.config/magpie-zycode/connection.env`, written by magpie:

```sh
MAGPIE_ZYCODE_MODEL=deepseek/deepseek-flash    # magpie's model
MAGPIE_ZYCODE_API_KEY=magpie-zycode            # zycode's own key, so Usage names it
MAGPIE_ZYCODE_BASE_URL=http://127.0.0.1:3425/v1
```

`<home>/agent.toml`, written by the host part:

```toml
[model]
provider = "openai"
id = "deepseek/deepseek-flash"
base_url = "http://127.0.0.1:3425/v1"
api_key_env = "MAGPIE_ZYCODE_API_KEY"
```

`<home>/local.env`, written by the host part: one line,
`MAGPIE_ZYCODE_API_KEY=magpie-zycode`. If the file has that key already,
its first line of the key is changed; else the line is added at the end.
The other lines stay as they are.

Only those four keys of `[model]` are set. `thinking_level`, `permission`,
`[[models]]`, comments and every other key stay as they are. If there is no
`agent.toml`, or it has no `[model]` table, one is made.

Picking zycode's own model again, or switching the plugin off or removing it,
puts `agent.toml` and `local.env` back as they were before: byte for byte when
nobody changed them meanwhile. If you or zycode (`--setup`) changed a file
while it was connected, only the lines magpie wrote are put back (or taken
out), and your change stays. The state is kept in
`~/.config/magpie-zycode/state.json` (mode 0600) until then: the
`agent.toml` as it was, and only the key line of `local.env`, so your other
keys are not copied.

Restart zycode after a change: it reads `agent.toml` and `local.env` when it
starts. Its `/model` picker then lists the one model magpie set.

## From 0.1.0

0.1.0 had magpie write its three lines to `~/.pi-python/local.env`, and kept
its state in `~/.pi-python/.magpie-zycode.json`. At the first pass, 0.2.0
puts that `agent.toml` back, takes the three `MAGPIE_ZYCODE_*` lines out of
that `local.env`, and deletes that state file. It does the same for a copy
that `zycode migrate-home` made in `~/.zycode`. Then it writes the home that
zycode uses, as above. Pick the model in zycode's row again if magpie does
not show it after the update.

## What it does not do

- It writes `agent.toml` only when its `[model]` table is plain: a `model = {…}`
  inline table, `model.id = …` keys, `[model.x]` tables, a `[model]` key that
  spans several lines, or a symbolic link in place of `agent.toml` or
  `local.env` make it stop and change nothing. magpie's log then says once
  why: `zycode bridge paused, zycode's files left as they are: …`.
- A `ZYCODE_HOME` or `PI_HOME` that is not an absolute path (after `~`) is
  refused: zycode reads it against its own working folder, which the host
  part does not know.
- It reads `ZYCODE_HOME` and `PI_HOME` from magpie's environment. If you set
  them only in your shell, and magpie starts from the desktop, magpie does
  not see them.
- magpie shows zycode as installed when `zypi` is on the `PATH` or
  `~/.zycode` is there. An install that only has `~/.pi-python` and no
  `zypi` on the `PATH` (the VS Code extension alone) may not show as
  installed until `zycode migrate-home`.
- zycode's own thinking level is not touched: set `thinking_level` in
  `agent.toml` as before.
- zycode sends the OpenAI SDK's User-Agent, so Usage names its requests by the
  key `magpie-zycode`.

How agent plugins work: [usemagpie.ai/docs/plugins#agents](https://usemagpie.ai/docs/plugins#agents).
