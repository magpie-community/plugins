<img src="https://raw.githubusercontent.com/JupiterD/magpie-pi-roam-bridge/HEAD/bridge.png" width="80" height="80" alt="Pixel suspension bridge">

# Bridge for Pi Roam

[![GitHub Release](https://img.shields.io/github/v/release/JupiterD/magpie-pi-roam-bridge)](https://github.com/JupiterD/magpie-pi-roam-bridge/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/JupiterD/magpie-pi-roam-bridge/blob/HEAD/LICENSE)

**English** · [简体中文](README.zh-CN.md)

Use **Pi Roam Library** in [Magpie](https://github.com/yetone/magpie) to assign global instructions, Skills and MCP servers. Use Magpie’s built-in **Pi Roam** for models. Bridge leaves `models.json` untouched.

## Setup

1. Start Pi Roam once. Install **Bridge for Pi Roam** from the Magpie marketplace or GitHub.

   ```sh
   # Changes files — install Bridge for Pi Roam
   magpie plugin add github:JupiterD/magpie-pi-roam-bridge
   ```

2. In Magpie Library, assign resources to **Pi Roam Library**. No model connection is required. Clicking Connect for this entry only writes an `enabled` flag to `~/.config/pi/magpie-library.json`.
3. For models, connect **Pi Roam** in Agents. Use a Magpie version with built-in Pi Roam support (verified on 0.1.7864).

**Upgrading from the original bridge?** The Library target changed from `pi-roam` to `pi-roam-library`. Reassign your resources to the new target and check the built-in agent’s connection. Existing files alone do not confirm that sync is active.

## Machine-wide files

- Global instructions update the Magpie-managed section of `~/.config/pi/AGENTS.md`.
- Skills go to `~/.config/pi/skills/` or the shared `~/.agents/skills/` directory.
- MCP servers go to `~/.config/pi/mcp.json` in Claude Code’s `mcpServers` format. To load them with [MCP Better](https://github.com/JupiterD/pi-roam-mcp-better), disable Pi Roam’s built-in **MCP servers** plugin (`pi.mcp`) first.
