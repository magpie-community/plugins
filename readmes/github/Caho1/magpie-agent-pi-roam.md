# Pi Roam + Magpie — Custom Models & Gateway Integration

[![CI](https://github.com/Caho1/magpie-agent-pi-roam/actions/workflows/ci.yml/badge.svg)](https://github.com/Caho1/magpie-agent-pi-roam/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[简体中文](README.zh-CN.md) · [Install in Magpie](https://usemagpie.ai/p/github/Caho1/magpie-agent-pi-roam)

**Connect Pi Roam to Magpie and configure custom AI models through one gateway.** `magpie-agent-pi-roam` adds a dedicated Pi Roam entry to Magpie's Agents page and syncs the available model catalog into Pi Roam's model picker through `models.json`.

Use it to:

- **Configure Pi Roam models** from the providers and routing groups you already manage in Magpie.
- **Sync model capabilities**: known context/output limits, image support, reasoning levels and pricing.
- **Keep Pi CLI separate**: Magpie's built-in Pi entry configures the terminal agent; this adapter targets Pi Roam's own server config.

This is an unofficial **Magpie Agent adapter for Pi Roam**, not a Roam-side plugin or a provider/authentication plugin. It does not modify either app's source code or change Roam's active-session model.

```text
Magpie → Agents → Pi Roam → models.json → Roam model picker
Roam conversation → Magpie gateway → your selected upstream provider
```

## Compatibility

- Verified locally: **Magpie 0.1.7042**, **Pi Roam 1.10.0**, macOS.
- Default target: `~/.config/pi/server/default/`. Use `pi-roam paths` to confirm **config**, not the data directory.
- The runtime module is dependency-free JavaScript, loaded by Magpie's moejs Agent host. No Bun host, OAuth, upstream account import, or extra Roam plugin is needed.
- The optional setup/tests require Node.js 22 or newer. The plugin itself does not require Node.
- Custom `--dir`, named Pis, nondefault Linux `XDG_CONFIG_HOME`, and Windows are **not auto-detected**. See [custom paths](#custom-paths). Linux setup is covered by CI; live app integration is verified on macOS only.

## Install

> [!IMPORTANT]
> Prepare the config file **before choosing a model**. Magpie can create a new `models.json` with mode `0644`. It contains a gateway caller credential, so create/restrict it to `0600` first. Do not share this file.

For the default Pi on macOS/Linux, run:

```sh
config_dir="$HOME/.config/pi/server/default"
(
  set -e
  umask 077
  mkdir -p "$config_dir"
  if [ ! -e "$config_dir/models.json" ]; then
    printf '{"providers":{}}\n' > "$config_dir/models.json"
  fi
  chmod 600 "$config_dir/models.json"
  magpie plugin add github:Caho1/magpie-agent-pi-roam
)
```

On macOS, if `magpie` is not on PATH, replace it with `/Applications/magpie.app/Contents/MacOS/magpie`.

Alternatively, clone this repository and run the optional setup, which preserves existing file contents and refuses a symlink or hard-linked config file:

```sh
git clone https://github.com/Caho1/magpie-agent-pi-roam.git
cd magpie-agent-pi-roam
npm run setup:config
magpie plugin add "$PWD"
```

Then:

1. Open **Magpie → Agents → Pi Roam** and pick a model to connect. Or run `magpie models pi-roam`, then `magpie pi-roam <provider/model>` using one of the listed IDs.
2. Open **Roam's model picker** and search for `magpie-pi-roam` or a model name. Roam reads the file live; a restart is not required.
3. To change the model for new Roam sessions, use Roam's **Set default model…**. The model selected in Magpie is promoted to the top of the generated catalog, but does **not** replace Roam's active-session model or workspace defaults.

Use Magpie's per-Agent visibility controls to decide which models are synchronized. Magpie calls the adapter again when that catalog changes.

## What changes

| Location | Purpose |
|---|---|
| `models.json` → `providers.magpie-pi-roam` | Gateway URL, caller credential and model catalog |
| `magpie-selection.json` → `model` | Magpie's selection; **not** a Roam default-settings file |

Both files are in the target config directory. Other providers and the Pi CLI's `~/.pi/agent/` files are left alone. Magpie owns backup/restore of the keys it edits. The adapter reserves the `magpie-pi-roam` provider name; don't edit that entry by hand while connected.

Models retain gateway IDs, image support, known context/output limits, reasoning levels and prices. Costs supplied per token are converted to per-million-token units. Unknown costs are omitted (Roam may display defaults); missing cache rates in supplied pricing use zero, not a billing guarantee. The adapter chooses Chat Completions when offered, native Responses or non-reasoning Anthropic Messages when those are the supported alternatives, and gateway-translated Chat otherwise. Reasoning Messages models use translated Chat because the Agent metadata does not distinguish adaptive from budget-based thinking. The supported off/low/…/max choices are preserved instead of inventing a native thinking protocol. API selection is unit-tested; live streaming was checked for Chat only, not every upstream model or every reasoning mode.

## Pi Roam model configuration FAQ

### Why doesn't Pi Roam see the models configured in Magpie's Pi entry?

Magpie's built-in **Pi** entry targets Pi CLI's `~/.pi/agent/` settings. Pi Roam reads its own per-server model configuration, normally `~/.config/pi/server/default/models.json`. This adapter connects that separate configuration to Magpie. Follow [Install](#install), then choose a model in Roam's picker.

### Can I use an OpenAI-compatible gateway with Pi Roam?

Pi Roam supports compatible model providers. This adapter supplies Magpie's gateway address and model catalog using that existing support: Chat Completions, supported Responses models and non-reasoning Anthropic Messages models. See [What changes](#what-changes) for protocol selection and the limits of live testing. You still need Magpie and the upstream models to be available.

### Does choosing a model in Magpie change Pi Roam's default model?

No. Magpie updates the catalog and puts its selected model first. Choose the active model in Pi Roam; use **Set default model…** there for new sessions. See [Custom paths](#custom-paths) if your Pi Roam instance does not use the default config directory.

## Security

Requests are sent through Magpie, which routes them to the configured provider. No account is signed in by this plugin; it receives only the Agent's caller credential from Magpie, not upstream account credentials. It has no telemetry, request hooks, background watcher or automatic completion probe. It does not read conversation bodies or alter Roam's application code/database.

Keep `models.json` owner-readable only (`0600`), and do not commit config files or account exports. The setup command changes permissions but preserves an existing file's contents. This repository contains no real credentials. See [SECURITY.md](SECURITY.md).

## Disconnect / uninstall

Disconnect **before** removing or disabling the plugin:

```sh
magpie pi-roam disconnect
magpie plugin rm github:Caho1/magpie-agent-pi-roam
```

For a local installation, use the original folder path in the second command. Disconnect restores keys managed by Magpie and preserves unrelated providers/comments. If a Roam session still selects a removed Magpie model, choose another model in Roam. The setup-created config directory/file may remain.

## Custom paths

For a named Pi or `--dir` installation, clone the repository, change `dir` at the top of `pi-roam.agent.js` to the config directory reported by that Pi's `pi-roam paths`, and pre-create/restrict **that** `models.json` to `0600`. Install the edited folder. Do not run the default setup command for a custom target. One plugin installation targets one Pi; multiple simultaneous targets are not supported in this version. Keep Magpie and Roam on the same machine.

## Verify / develop

```sh
npm test                    # unit and secure-setup tests; no account/network needed
npm run pack:check          # inspect package contents
npm run test:integration    # installed Magpie required; isolated temporary HOME
pi-roam config check       # verify a real Roam imported the provider
```

The integration test uses a local fixture endpoint, connects, refreshes a catalog and disconnects in a temporary HOME; it never requests a completion or uses real accounts. Set `MAGPIE_BIN` to an absolute Magpie executable path if needed. CI runs the offline tests/package checks, not the installed-app integration.

## Discovery and distribution

The repository uses the `magpie-plugin` GitHub topic and the `magpie.agent` manifest. Magpie can discover it under **Plugins → Discover → Unofficial, on GitHub** after its next refresh (normally within about ten minutes; subject to GitHub availability). This is **not** an official/community-maintained listing.

GitHub installation needs no npm publication. An npm-ready manifest is included, but no npm publication is claimed. For maintainers: [CONTRIBUTING.md](CONTRIBUTING.md), [release checklist](docs/releasing.md), [upstream request draft](docs/upstream-issue.md).

References: [Magpie plugin API](https://usemagpie.ai/docs/plugins#agents) · [Magpie distribution rules](https://usemagpie.ai/docs/plugins)

MIT licensed. Not affiliated with Magpie or Pi Roam's maintainers.
