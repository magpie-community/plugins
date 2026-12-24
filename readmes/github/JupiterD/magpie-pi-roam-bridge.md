<img src="https://raw.githubusercontent.com/JupiterD/magpie-pi-roam-bridge/HEAD/bridge.png" width="80" height="80" alt="Pixel suspension bridge">

# Bridge for Pi Roam

[![GitHub Release](https://img.shields.io/github/v/release/JupiterD/magpie-pi-roam-bridge)](https://github.com/JupiterD/magpie-pi-roam-bridge/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/JupiterD/magpie-pi-roam-bridge/blob/HEAD/LICENSE)

**English** · [简体中文](README.zh-CN.md)

**Manage Pi Roam models, global instructions, Skills, and MCP servers in [Magpie](https://github.com/yetone/magpie).** This third-party Magpie plugin syncs your settings so you can choose a model and start a session in Pi Roam as usual.

| What you do in Magpie | What changes in Pi Roam |
| --- | --- |
| Choose which models to show | Each model gets its context window, output limit, image support, reasoning levels, and pricing for input, output, and caching. |
| Use Claude, GPT, and compatible models together | The bridge selects Anthropic Messages, OpenAI Responses, or Chat Completions for each model based on the available endpoints. |
| Assign global instructions and Skills in the Library | Instructions go into `AGENTS.md`. Skills can be exclusive to Pi Roam or shared with other agents. |
| Assign MCP servers in the Library | Pi Roam loads tools from the machine-wide `mcp.json`. |

## Installation and setup

Start Pi Roam locally at least once using the `default` server.

Search for **Bridge for Pi Roam** in the Magpie plugin marketplace or install it from GitHub.

```sh
# Changes files — install Bridge for Pi Roam from GitHub
magpie plugin add github:JupiterD/magpie-pi-roam-bridge
```

> To avoid conflicts, enable only one plugin with the agent ID `pi-roam` at a time.

1. Open **Agents** in Magpie, connect **Pi Roam**, and select the models you want to use.
2. In the Magpie Library, assign global instructions, Skills, and MCP servers as needed. Skip this step if you only need models.
3. In Pi Roam, choose a model under the `magpie` provider.

The protocol and available reasoning levels depend on the model information Magpie provides. Pi Roam manages the default model.

**Data handling** — Requests sent through the `magpie` provider pass through Magpie Gateway. Magpie may store request content, model responses, and usage records locally. The bridge does not read your Pi Roam session history.

## Configuration paths

The bridge uses the standard configuration paths for the local `default` server. In `models.json`, it manages only `providers.magpie`. The Windows and Linux paths follow Pi Roam’s conventions and have yet to be verified on those systems.

| Platform | Model configuration | Directory containing `AGENTS.md`, `skills/`, and `mcp.json` |
| --- | --- | --- |
| Windows | `%USERPROFILE%\.config\pi\server\default\models.json` | `%USERPROFILE%\.config\pi` |
| Linux and macOS | `~/.config/pi/server/default/models.json` | `~/.config/pi` |

On Linux, the bridge does not automatically detect a custom `XDG_CONFIG_HOME`.

## Magpie Library

- **Global instructions** update only the section of `AGENTS.md` managed by Magpie.
- **Skills** can go in Pi Roam’s own directory or in `~/.agents/skills/` to share them across agents.
- **MCP servers** are written to the machine-wide `mcp.json`. The bridge supports stdio and Streamable HTTP and leaves project and server MCP settings unchanged.

> 💡 We recommend [MCP Better](https://github.com/JupiterD/pi-roam-mcp-better) for loading the Claude Code-style MCP configuration exported by Magpie. It supports stdio, Streamable HTTP, SSE, custom headers, and environment variables. Disable Pi Roam’s built-in **MCP servers** plugin before installing MCP Better.

## Acknowledgments

Parts of the model configuration logic were adapted from [Magpie](https://github.com/yetone/magpie). This project is independently maintained and is unaffiliated with Magpie or Earendil.
