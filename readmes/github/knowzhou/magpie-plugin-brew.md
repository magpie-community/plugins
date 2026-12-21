# magpie-plugin-brew

**English** | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md)

A Homebrew (formulae, casks, and taps) package manager and multi-Mac sync plugin for [Magpie](https://usemagpie.ai).

Macs running Magpie can use this plugin to sync Homebrew `taps`, `formulae`, and `casks` across machines via **Magpie's built-in encrypted Sync** (GitHub / WebDAV / S3 / Azure / Google Drive), manage packages visually inside Magpie (both a full sidebar page and a compact Settings panel), and expose Homebrew MCP tools to connected AI agents.

## Features

- **Multi-Mac Sync via Magpie Sync**:
  - Stores your Brew manifest in the plugin's `options` (`plugins.json`), automatically encrypted and synced across your Macs by Magpie—no extra server or separate dotfiles repo required.
  - **Smart Diff View**: Separates packages into *Missing on This Mac*, *Only on This Mac*, *Synced*, and *Ignored*.
  - **Merge & Overwrite Modes**: Merge this Mac's packages into the synced manifest without removing packages from other Macs, or overwrite the manifest with this Mac's current state.
  - **Selective Install**: Pick specific missing packages or install all missing taps, formulae, and casks in one click.
  - **Leaves-Only Formulae**: Enabled by default (`brew leaves --installed-on-request`) so only top-level explicitly installed formulae are synced instead of transitive dependencies.
  - **Per-Package Ignore List**: Keep machine-specific packages out of sync cleanly.
- **Local Homebrew Package Manager**:
  - Browse installed Formulae, Casks, Taps, and Outdated packages with instant filtering.
  - Search Homebrew formulae & casks and install directly from the UI.
  - Upgrade individual packages or all outdated packages, run `brew update`, and uninstall packages—all executed through a serialized job queue with **live SSE log streaming** and cancellation.
- **Full Page + Compact Settings Panel**:
  - **Sidebar Page (`magpie.page`)**: Full-featured **Brew Sync** page under *Plugins* in Magpie's sidebar.
  - **Settings Panel (`magpie.panels`)**: Compact status & quick-action panel embedded in *Settings → Plugins*.
- **Brewfile Import & Export**: Export your synced manifest or local Mac packages to a standard `Brewfile`, or paste a `Brewfile` to import into the synced manifest.
- **MCP Tools for AI Agents**: Registers `magpie-plugin-brew_status`, `magpie-plugin-brew_list`, `magpie-plugin-brew_search`, `magpie-plugin-brew_diff`, `magpie-plugin-brew_install`, `magpie-plugin-brew_uninstall`, `magpie-plugin-brew_upgrade`, and `magpie-plugin-brew_sync` on `/mcp/magpie/tools`.
- **Native Magpie Experience**: Automatically adapts to Magpie's light/dark theme, wallpaper translucency, and language (`en`, `zh`, `zh-TW`, `ja`), working in both the macOS desktop app and `magpie web`.

## Installation

### From GitHub

```sh
magpie plugin add github:knowzhou/magpie-plugin-brew#main
```

### From a Local Folder

```sh
magpie plugin add /path/to/magpie-plugin-brew
```

Once installed, open **Plugins → Brew Sync** in the sidebar, or check the compact panel in **Settings → Plugins**.

## Multi-Mac Sync Workflow

1. Enable **Settings → Sync and backup** in Magpie on each Mac using the same sync backend (GitHub, WebDAV, S3, Azure, or Google Drive).
2. On **Mac A**, open **Brew Sync → Sync** and click **Merge Local → Manifest** (or **Overwrite Manifest**). Magpie will automatically push the updated manifest.
3. On **Mac B**, once Magpie finishes syncing, open **Brew Sync → Sync** to inspect missing taps, formulae, and casks, then click **Install Missing**.

## Options

Configurable via **Plugins → Brew Sync → Options** or `magpie plugin options`:

```json
{
  "port": 3488,
  "manifest": {
    "version": 1,
    "updatedAt": "",
    "updatedBy": "",
    "taps": [],
    "formulae": [],
    "casks": []
  },
  "ignore": {
    "taps": [],
    "formulae": [],
    "casks": []
  },
  "settings": {
    "leavesOnly": true,
    "includeTaps": true,
    "includeFormulae": true,
    "includeCasks": true
  }
}
```

## Development & Testing

Zero runtime dependencies; compatible with Bun (Magpie's plugin host) and Node.js (v20+):

```sh
# Run unit and integration tests
npm test

# Start standalone local preview server (http://127.0.0.1:3488)
npm run dev
```

## License

MIT
