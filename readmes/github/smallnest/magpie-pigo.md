# magpie-pigo

A [magpie](https://github.com/yetone/magpie) **agent plugin** for
[pigo](https://github.com/smallnest/pigo): it puts pigo on magpie's Agents page,
so pigo runs on any model magpie pools — a subscription plan, a coding plan, a
pay-as-you-go key, a routing group — and moves on to the next one when a quota
runs out.

Nothing pigo-specific is built into magpie: the plugin is one `pigo.agent.js`
file that says where pigo keeps its settings and what to write there.

## Install

```sh
magpie plugin add github:smallnest/magpie-pigo
```

Or from the app: **Plugins → Discover → Unofficial**, the card named *pigo*.

Then pick a model on the **Agents** page (magpie → pigo → a model), or:

```sh
magpie pigo deepseek/deepseek-v4-pro
magpie pigo group/gpt
magpie pigo disconnect        # put pigo's own settings back
```

pigo reads `config.toml` when it starts, so **start a new pigo session** to use
the model magpie wrote.

## What it writes

pigo's config is `$XDG_CONFIG_HOME/pigo/config.toml`, else
`~/.config/pigo/config.toml`. pigo keeps *named connections*, and the selected
`connection` wins over the top-level `model`/`base_url`/`api_key` — `pigo init`
writes exactly this shape for a magpie gateway. So the plugin fills the `magpie`
connection and selects it:

```toml
connection = "magpie"

[connections.magpie]
provider = "openai-chat"
model = "group/gpt"                  # magpie's model id
base_url = "http://127.0.0.1:3425/v1" # the gateway
api_key = "…"                        # the key magpie keeps for pigo
protocol = "openai"                  # Chat Completions
```

Everything else in the file — `theme`, `tool_profile`, hooks, `[providers.*]`,
the user's own connections — is left alone, and `magpie pigo disconnect`
restores the previous values byte for byte.

`protocol = "openai"` matters: pigo otherwise guesses a provider from the model
id, and magpie's ids (`deepseek/deepseek-v4-pro`, `group/gpt`) are not in that
catalogue.

## Requirements

- pigo on `PATH` (`pigo --version`), so magpie detects it — a build from source
  works, or `go install github.com/smallnest/pigo/cmd/pigo@latest`.
- magpie's gateway: any magpie app, `magpie tui`, or `magpie web`.

## Notes

- pigo 0.5.41 and later send `pigo/<version>` as their `User-Agent` (the plugin
  declares `ua: ["pigo"]`), so magpie's usage numbers name pigo. An older pigo
  sends Go's blank `Go-http-client/1.1` and shows up as unattributed.
- If you set `XDG_CONFIG_HOME`, magpie's `~` resolves to your home, so it writes
  `~/.config/pigo/config.toml` — keep pigo on the default location, or copy the
  connection over.
- Prefer pigo's top-level keys instead? Replace the `connections.magpie.*`
  entries with `model`/`base_url`/`api_key`/`protocol` and return
  `connection: ""` from `connect()`.

## Layout

```
pigo.agent.js   the plugin: the agent descriptor plus connect()
package.json    magpie.agent points at it; name/summary are the Discover card
icon.svg        the card's picture
pigo.test.mjs   bun test
```

## License

MIT
