# magpie-pi-to-roam

A [Magpie](https://usemagpie.ai) agent plugin that makes **Pi Roam** a first-class Magpie agent and provides Magpie's models to it.

## What it does

- Registers **Pi Roam** (`pi-roam`, alias `roam`) directly on Magpie's **Agents** page.
- Writes only `providers.magpie` into `~/.config/pi/server/default/models.json` (preserving comments and any other providers). Toggling the agent off cleanly restores `models.json`.
- Picks the optimal Pi Roam-compatible protocol per model from Magpie's `native_endpoints` (`anthropic-messages`, `openai-responses`, `google-generative-ai`, or `openai-completions`) and converts per-token USD pricing to per-1M token costs + `thinkingLevelMap`.
- Connects Pi Roam to **Magpie Library**:
  - Instructions → `~/.config/pi/AGENTS.md`
  - MCP servers → `~/.config/pi/mcp.json` (`claude` / `mcpServers` format, compatible with Pi Roam's machine `mcp.json`)
  - Skills → `~/.config/pi/skills`

The plugin registers no MCP tools and ships no UI panel or sync runtime.

## Install

From GitHub:

```sh
magpie plugin add github:elonnzhang/magpie-pi-to-roam
```

Or from a local checkout:

```sh
magpie plugin add ./magpie-pi-to-roam
```

> If you previously symlinked `~/.config/pi/server/default/models.json` to `~/.pi/agent/models.json`, remove that symlink first so Magpie can manage Pi Roam's `models.json` independently:
> ```sh
> rm -f ~/.config/pi/server/default/models.json
> ```

Then in Magpie:
1. Open **Agents** and enable **Pi Roam** (or run `magpie pi-roam`).
2. In **Library**, tick **Pi Roam** for shared instructions, MCP servers, and skills (or run `magpie library sync`).

## Test

```sh
bun test
```

Sandbox test with Magpie (does not touch your live config):

```sh
sb=$(mktemp -d)
m() { env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }
m plugin add ./magpie-pi-to-roam </dev/null
m plugin --json
m ls
```
