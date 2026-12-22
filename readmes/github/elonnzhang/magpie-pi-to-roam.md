# magpie-pi-to-roam

A [Magpie](https://usemagpie.ai) agent & runtime sync plugin that makes **Pi Roam** a first-class Magpie agent and keeps **Pi CLI** (`~/.pi/agent/`) and **Pi Roam** (`~/.config/pi/`) synchronized with Magpie as the single source of truth.

## What it does

### 1. Native Magpie Agent (`agent.js`)
- Registers **Pi Roam** (`pi-roam`, alias `roam`) directly on Magpie's **Agents** page.
- Writes only `providers.magpie` into `~/.config/pi/server/default/models.json` (preserving comments and any other providers). Toggling the agent off cleanly restores `models.json`.
- Picks the optimal Pi Roam-compatible protocol per model from Magpie's `native_endpoints` (`anthropic-messages`, `openai-responses`, `google-generative-ai`, or `openai-completions`) and converts per-token USD pricing to per-1M token costs + `thinkingLevelMap`.
- Connects Pi Roam to **Magpie Library**:
  - Instructions → `~/.config/pi/AGENTS.md`
  - MCP servers → `~/.config/pi/mcp.json` (`claude` / `mcpServers` format, compatible with Pi Roam's machine `mcp.json`)
  - Skills → `~/.config/pi/skills`

### 2. Pi CLI → Pi Roam Sync Runtime (`index.mjs` + `panel/`)
Covers the items Magpie Library does not manage and bridges Pi CLI-specific files:
- **Prompt templates**: `~/.pi/agent/prompts/*.md` → `~/.config/pi/prompts/` (automatically skips Pi Roam's reserved `compact.md` and names with spaces; supports symlink or copy mode).
- **Pi-private skills**: `~/.pi/agent/skills/<name>` → `~/.config/pi/skills/` (automatically skips skills already managed by Magpie Library or already present in `~/.agents/skills/`).
- **Optional Pi CLI local `AGENTS.md`**: strips Magpie Library blocks and writes Pi CLI-only rules into a managed block (`<!-- magpie-pi-to-roam:begin/end -->`) in `~/.config/pi/AGENTS.md`.
- **Extra Pi Roam instances**: propagates `providers.magpie` from `default` to additional named Pi instances (e.g. `work`) via atomic writes without touching other providers.
- **Settings panel** on Magpie's **Agents** page + MCP tools (`magpie-pi-to-roam_status`, `magpie-pi-to-roam_sync`, `magpie-pi-to-roam_clean`).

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
3. Configure extra Pi CLI → Pi Roam sync options in the **Pi → Pi Roam Sync** panel at the bottom of the **Agents** page, or via CLI:
   ```sh
   magpie plugin options magpie-pi-to-roam '{"syncPrompts":true,"syncPrivateSkills":true,"syncAgentsMd":false,"syncMode":"link","extraPis":[]}'
   ```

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
