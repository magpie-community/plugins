# Horon for magpie

Horon as a [magpie](https://usemagpie.ai) agent. magpie has no setup of its own
for Horon; with this plugin Horon is on magpie's Agents page like the agents
magpie ships with: pick one of magpie's models in its row, and tick Horon for
the Library's instructions, MCP servers and skills.

## Install

In magpie, open Plugins and type this into "Have one in mind?", then Install:

```text
github:horon-ai/magpie-horon-agent
```

Or from a terminal:

```sh
magpie plugin add github:horon-ai/magpie-horon-agent
magpie horon group/my-plans        # or pick the model on the Agents page
magpie plugin rm horon             # to take it out again
```

The plugin is listed as Horon. It also shows under Plugins → Discover →
Unofficial, on GitHub. The source lives in
[horon-ai/agent](https://github.com/horon-ai/agent/tree/dev/packages/magpie-plugins/agent-horon);
[horon-ai/magpie-horon-agent](https://github.com/horon-ai/magpie-horon-agent)
is a copy that every change on `dev` updates, because magpie installs a plugin
from a repository's root only.

## Subagent models

Check that `horon agents --help` lists `set` before using these fields.
Horon v0.1.31 does not recognize `[subagents.<name>]`.

After choosing Horon's main model, open **Agents → Horon → Settings**. Each of
`default`, `plan`, `memory`, `worker`, `reviewer`, `tiny`, `scout` and
`security-reviewer` has two fields:

- **Subagent model (`<role>`)**: an ID from `magpie models horon`, or `inherit`
  for the parent's model.
- **Subagent effort (`<role>`)**: `none`, `minimal`, `low`, `medium`, `high`,
  `xhigh` or `max`, or `inherit` for the parent's effort.

The `default` role handles tasks with no matching role. Start a new session
after changing the settings.

The same fields are available from the terminal. Replace `group/my-plans`
with an ID from your list.

```sh
magpie horon subagent-scout group/my-plans
magpie horon subagent-scout-effort high
magpie horon subagent-reviewer inherit
magpie horon subagent-scout default
magpie horon subagent-scout-effort default
```

Each model field edits only `model` and each effort field only `effort` in
`[subagents.<name>]`. Clearing a field or using `default` removes that override
so Horon can use the role definition and its usual fallback settings. An effort
the chosen model does not offer moves to the strongest level it does offer. For
a custom role, use `horon agents set <name> --model <id> --effort <level>`.

These are persistent Horon settings. Disconnecting magpie leaves them in
place. Clear any magpie-only IDs before switching to a different provider.

## What magpie writes

Picking a model writes a `magpie-plugin` profile into `~/.horon/config.toml` and
makes it the default:

```toml
[provider]
default_provider = "magpie-plugin"
default_model = "group/my-plans"

[providers.magpie-plugin]
type = "openai-compatible"
base_url = "http://127.0.0.1:3425/v1"
api_key = "magpie-horon"
session_header = "x-session-affinity"
default_model = "group/my-plans"
models = [{ id = "group/my-plans", reasoning = true, context_window = 1048576, input = ["text", "image"] }]
```

- The profile speaks Chat Completions; magpie's gateway translates it for every
  vendor, the way it does for omp.
- `api_key` is Horon's own gateway key, so Usage counts Horon's requests under
  Horon. `session_header` lets magpie keep one upstream conversation per Horon
  session.
- `models` lists every model magpie offers Horon, so `/model` in Horon can
  switch between them: the context window when magpie knows it, image input
  for models that read images, and `/effort` for models with reasoning levels.
- The Effort field on the row sets the level the gateway asks when Horon names
  none.

Your other profiles, comments and settings stay, a `[providers.magpie]` you
wrote by hand included: the plugin's profile has a name of its own because
magpie cannot rewrite a profile whose models are `[[…models]]` tables. Picking
Horon's own model again, or switching it off, restores the provider and main model and
takes `[providers.magpie-plugin]` out. Horon reads `config.toml` when a session
starts: start a new session after a change.

## The Library

| Item | Where Horon reads it |
| --- | --- |
| Instructions | `~/.horon/RULES.md`, between magpie's marker lines; Horon applies this file to every session |
| MCP servers | `~/.horon/mcp.json`, under `mcpServers`, beside your own |
| Skills | `~/.horon/skills/<name>`, linked from the Library |

## Limits

- The plugin edits `~/.horon` only. A `HORON_HOME` elsewhere is not followed.
- A running `horon serve` keeps the sessions it has open; new sessions use the
  new model.

How agent plugins work: [usemagpie.ai/docs/plugins#agents](https://usemagpie.ai/docs/plugins#agents).
