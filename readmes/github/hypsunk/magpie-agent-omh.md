# magpie-agent-omh

**OH-MY-HERMES (`omh`) on magpie's Agents page.** Pick one of magpie's models
for the OH-MY-HERMES row, and `omh` starts on it through magpie's gateway.
Switch the row off (`magpie omh default`) and the config goes back to what it
had.

This is the agent plugin only: it adds the agent and its model picker. MCP
servers, skills, instructions and OMH's per-category model chains are not
touched.

## What it writes

OH-MY-HERMES is Hermes Agent with OMH's workflow layer on top, and its session
model is Hermes' `model.default`, served by `model.provider`. The plugin adds a
provider entry of its own and points the model at it:

```yaml
model:
  default: test/m1          # the picked magpie model, without the magpie/ prefix
  provider: omh
providers:
  omh:
    name: Magpie
    base_url: http://127.0.0.1:3425/v1
    api_key: magpie-omh     # the gateway key magpie makes for this agent
    api_mode: chat_completions
    extra_headers:
      User-Agent: hermes-agent
    models:
      - test/m1
      - test/m2
```

It never touches the user's `model.base_url`, `model.api_key`, the built-in
Hermes Agent row's `providers.magpie`, or OMH's own files under `~/.omh`
(`routing/model-chains.json` and the rest). magpie stashes every key it writes
and puts it back when the row is switched off.

The provider id is `omh`, not `magpie`, so this row and magpie's built-in
**Hermes Agent** row can point at the same `config.yaml` without overwriting
each other's provider entry. They do share `model.default` and
`model.provider`: use one of the two rows at a time.

## Requirements

- OH-MY-HERMES installed, `omh` on `PATH` (`https://omher.app/install`).
- Windows: Hermes' config is `%USERPROFILE%\AppData\Local\hermes\config.yaml`,
  which this package targets.
- macOS, Linux and WSL: add the package in [`posix/`](posix) instead; it targets
  `~/.hermes/config.yaml` and is also wired in WSL distros.

## Install

```sh
magpie plugin add ./magpie-agent-omh          # a folder
magpie plugin add github:hypsunk/magpie-agent-omh   # or the repository
```

Then open **Agents → OH-MY-HERMES**, pick a model, and restart `omh` (it reads
its config when it starts).

From the terminal:

```sh
magpie ls                                     # the row and its config path
magpie omh                                    # the model it is on
magpie omh magpie/test/m1                     # pick a model (the picker's value)
magpie omh default                            # take magpie out, back to what it had
```

## Why the session model and not `omh model`

`omh model` / `omh model-chains` edit `~/.omh/routing/model-chains.json`: one
**chain** per work category (`ultrabrain`, `deep`, `quick`, …), each a list of
models with reasoning efforts. That is a different thing from the single model
a session starts on, and magpie's agent picker selects one model. The picker
here sets the session model; the per-category chains stay OMH's own and keep
working as before.

## Tests

```sh
bun test                 # the module's shape and connect()
bun run verify           # a real magpie CLI in a sandbox: add, pick, restore
```

`bun run verify` needs `magpie` on `PATH` and a spare `127.0.0.1` port. It never
touches the local magpie, `~/.hermes` or `~/.omh`.

## License

MIT
