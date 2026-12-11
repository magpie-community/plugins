# reina-magpie

[中文](README.zh-CN.md)

[Reina](https://github.com/Reina-Agent/Reina) as a [Magpie](https://usemagpie.ai) agent. Reina appears on Magpie's
Agents page beside Claude Code and Codex: pick its model there (or with
`magpie reina <provider/model>`), and Magpie's Library gives it shared
instructions and MCP servers. Disconnecting puts Reina's own settings back.

## Install

```bash
magpie plugin add npm:reina-magpie
```

Magpie lists Reina once `~/.reina` exists (Reina has run once) or `reina` is on
your PATH. Reina itself is on its
[releases page](https://github.com/Reina-Agent/Reina/releases/latest).

## Use

```bash
magpie reina deepseek/deepseek-v4-pro   # pick a model
magpie reina                            # what it uses now
magpie reina disconnect                 # back to Reina's own model
```

New Reina sessions use the model picked. A session already open keeps the model
it started with.

## What it writes

Only keys under `model` in `~/.reina/config.json`. Magpie keeps each key's
earlier value and restores it on disconnect; keys that weren't there are removed.

| Key | Value |
| --- | --- |
| `model.model` | the model picked in Magpie |
| `model.provider` | `openai-chat` |
| `model.baseUrl` | Magpie's gateway, `…/v1` |
| `model.apiKey` | Reina's own Magpie key, so usage is counted as Reina's |
| `model.contextWindowTokens` | the model's window, when Magpie knows it |
| `model.maxOutputTokens` | the model's reply limit, when Magpie knows it: Reina sends it as `max_tokens` |
| `model.reasoningDialect` | `openai`: the gateway speaks OpenAI's dialect |
| `model.headers` | `{}`: the previous provider's headers could carry its credentials |

Everything else, `reasoningEffort` included, stays as it was.

## Library

| Library item | Where Reina gets it |
| --- | --- |
| Instructions | `~/.reina/rules.md`, between `magpie:begin` / `magpie:end` markers. Your own rules around them stay. |
| MCP servers | `~/.reina/mcp.json`, under `mcpServers` (Claude's shape) beside your own `servers`. |
| Skills | Not given yet (see below). |

## Limits

- **Skills.** Reina reads skills from `~/.agents/skills` and `~/.claude/skills`,
  both shared with other agents. If this plugin pointed Magpie there, unticking
  a skill for Reina would take it from those agents too. Skills will come
  through once Reina reads a folder of its own (`~/.reina/skills`). Until then
  Reina still sees what Magpie gives Claude Code.
- **Project config.** A project's own `.reina/config.json` with a `model` still
  wins inside that project.
- **Title and compaction models.** `titleModel` and `compactionModel` are merged
  over the session model. One that names only a `model` is then asked of
  Magpie's gateway, so it has to be a model Magpie offers, or set its own
  `baseUrl` and `apiKey`.
- **Wire API.** Every model goes through the gateway's OpenAI Chat API, even
  Claude models that Reina could ask through `anthropic-messages`.
- **Window and reply limit Magpie doesn't know.** Magpie can write a key but
  not take one out, so the previous model's `contextWindowTokens` and
  `maxOutputTokens` stay when Magpie has no figure for the new model. A reply
  limit larger than the new model takes gets every request refused. Tell
  Magpie the figures (`magpie model spec <provider/model> --context <n> --output <n>`)
  and pick the model again, or take the keys out of `~/.reina/config.json`.
- **Reasoning effort.** Not set from Magpie yet; Reina's own setting is kept.
- **`REINA_CONFIG_HOME`.** The plugin always uses `~/.reina`.

## Develop

```bash
magpie plugin add .    # this folder in place of npm's copy
npm test               # unit tests, no magpie needed
npm run e2e            # installs this folder into a throwaway magpie and checks every step
scripts/sandbox.sh …   # any magpie command, in that sandbox
npm run build:icon     # after changing assets/icon.png
```

`scripts/sandbox.sh` gives magpie its own `HOME` in `.sandbox/` and a clean
environment, so trying the plugin never touches your real agents, keys or the
magpie you have running. The e2e run sends nothing off this computer.

The agent module runs in Magpie's moejs engine: no Node APIs, no timers, only
imports from inside this package, and a one-second limit to load and to
connect. The icon is therefore inlined in `icon.js`.

## License

AGPL-3.0-only, as Reina.
