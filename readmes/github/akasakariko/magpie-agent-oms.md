# magpie-agent-oms

[Oh My Sakana](https://github.com/akasakariko/oh-my-sakana) (OMS, the `oms`
coding agent for the terminal) as a [magpie](https://usemagpie.ai) agent: OMS
shows up on magpie's Agents page, you pick one of magpie's models for it, and
`oms` runs on magpie's gateway — with its requests counted under `oms` in
Usage. Unofficial.

```sh
magpie plugin add github:akasakariko/magpie-agent-oms
magpie oms                          # the Agents row, once detected
magpie oms opencode-go/deepseek-v4.1-flash   # or pick it on the Agents page
magpie oms effort max               # the Agents row's effort
```

`oms` must be installed (`oms --version`) and `magpie` must be running its
gateway. Restart a running `oms` after changing the model: OMS reads its
settings when it starts.

## What magpie writes, and where OMS reads it

OMS keeps its settings in `~/.sakana` (or `$SAKANA_HOME`):
`providers.json`, `models.json`, `state.json` and `credentials.json`. magpie's
agent API edits one file, so the package is two parts:

- **`oms.agent.js`** (moejs) declares the agent: `bin: "oms"`,
  `dir: "~/.sakana"`, and a magpie-owned env file
  `~/.config/magpie-oms/connection.env`. magpie writes the picked model there
  as `MAGPIE_OMS_MODEL=magpie/<model>` (`model` + `prefix`) and `connect`
  adds `MAGPIE_OMS_API_KEY` (the agent's own gateway key) and
  `MAGPIE_OMS_BASE_URL` (the gateway's address). It also declares `launch`:
  magpie puts an `oms` function in your shells (zsh, bash, fish, PowerShell)
  that runs `magpie oms run`, which starts `oms` with
  `--model magpie/<model>` and `MAGPIE_OMS_API_KEY` + `SAKANA_BASE_URL`
  while the agent is on one of magpie's models.
- **`index.mjs` + `bridge.mjs`** (a Bun module run in magpie's plugin host)
  copies what magpie wrote into the four files OMS reads, and puts
  everything back on disconnect, plugin off or removal:

| File | What the bridge writes |
| --- | --- |
| `providers.json` | a `magpie` provider: `base_url` = magpie's gateway, `reasoning_efforts: []`, `env_keys.api_key: "MAGPIE_OMS_API_KEY"` |
| `models.json` | the picked model under the `magpie` entry, so `magpie/<model>` resolves to `<model>` even before OMS ever fetched `/models` |
| `state.json` | the saved `/model` pick: `provider: "magpie"`, the model, `active: true` (no `reasoningEffort`) |
| `credentials.json` | the gateway key at OMS's slot for the provider and address: `responses-<sha256("magpie" NUL base_url)>` |

Effort is picked on magpie's Agents row (`effort: true`), not in OMS:
`reasoning_efforts: []` and the missing `reasoningEffort` mean OMS sends no
`reasoning.effort`, and magpie applies the Agents row's level to requests
that name none. (`/effort` inside OMS has no levels for the magpie provider
and changes nothing there.) OMS's `/model` picker still works inside OMS:
picking a model there saves it to `state.json`, and the bridge then leaves
that file alone (see Reversibility). While the bridge owns `state.json`,
magpie's picked model is written there too, and wrapped `oms` launches always
receive magpie's model as `--model`.

`$SAKANA_HOME` set to a custom folder works too (the files are written
there), except `credentials.json`: OMS keeps API keys in memory only outside
its default `~/.sakana` home, so there the wrapped `oms` (with the gateway
key in its environment) is what makes it work. `credentials.json` is also
skipped for a gateway address OMS would not accept for API-key login (plain
`http://` on a non-loopback host). A relative or empty `SAKANA_HOME` is
refused. The plugin host reads `SAKANA_HOME` from magpie's own environment:
magpie started from the desktop does not see exports in `~/.zshrc`, so set it
where magpie runs, if anywhere.

## Reversibility

Before the first write the bridge keeps the original contents of
`providers.json`, `models.json` and `state.json`, the exact text it wrote, and
a mark for files changed by someone else while connected, in
`~/.config/magpie-oms/state.json` (mode 0600). That record is written before
the four files, so a pass the host did not finish is completed or undone by
the next one.

Disconnecting puts the files back byte for byte when nothing changed them
meanwhile (even if the bridge itself rewrote a file after a model or gateway
change). When OMS or you changed one while connected, only what the bridge
added is taken out:

- `providers.json`: the `magpie` entry carrying `env_keys.api_key:
  MAGPIE_OMS_API_KEY`. An entry you changed to another key is left alone. If
  nothing else is in the list, the file is removed (`oms` rejects an empty
  providers list);
- `models.json`: the model ids the bridge added, or the entry it created;
- `state.json`: once OMS or you save a different pick there while connected,
  the bridge stops writing `state.json` (wrapped runs still get magpie's
  model through `--model`) and leaves it on disconnect — unless it still
  names the `magpie` provider being removed, which would leave `oms` unable
  to start: then the pick from before magpie comes back, or the file is
  removed if there was none;
- `credentials.json`: only its own slot (and its own key at a slot left by
  an interrupted gateway address change). Other keys are never copied
  anywhere, and the file is rewritten in OMS's compact JSON style. The
  bridge writes atomically (temp file + rename) but does not take OMS's
  `credentials.lock`; an OMS `/login` in the same instant could be lost.

If `~/.sakana/providers.json` already has a provider named `magpie` that the
bridge did not write, or another provider already uses `MAGPIE_OMS_API_KEY`,
or `providers.json` is not JSON the bridge can read, the bridge refuses and
leaves every file as it is (the reason is in magpie's log). A malformed
`state.json` or `models.json` is treated as empty, as OMS itself does, and
the malformed text is put back on undo. A malformed `credentials.json` is
never rewritten.

If the bridge's own record is lost or unreadable (deleted, hand-edited,
corrupt), the bridge does not leave magpie's entries behind: a small marker,
`~/.config/magpie-oms/connected.json`, says the plugin connected in this
home, and without the record a pass removes the `magpie` provider carrying
`MAGPIE_OMS_API_KEY`, its models entry, a state pick naming it and its
credential slot (while it still holds the marker's key), then a fresh
connect starts over. A home the plugin never connected in has no marker and
is left alone: a `magpie` provider there that the plugin did not write is
refused, not edited. Deleting `~/.config/magpie-oms/` removes both the record
and the marker; magpie's entries in `~/.sakana` then stay until a later
connect writes them again or you remove them by hand.

## Before you install: hand-written `SAKANA_*` variables

If you previously pointed `oms` at magpie by exporting `SAKANA_BASE_URL`,
`SAKANA_API_KEY` or `SAKANA_MODEL` in your shell profile, remove those lines.
Wrapped runs ignore them (magpie passes `--model` and its own key), but a
direct `oms` call outside the `oms` function would still let them choose the
provider — for example `SAKANA_MODEL=opencode-go/...` picks OMS's built-in
OpenCode Go provider instead of the `magpie` one.

## Tested with

- magpie 0.1.4322
- oms 0.2.30

## Development

```sh
bun test
```

The tests run in temporary folders and never touch your real `$HOME`.

## License

MIT. `icon.png` is Oh My Sakana's logo (Apache-2.0, from
[akasakariko/oh-my-sakana](https://github.com/akasakariko/oh-my-sakana)).
