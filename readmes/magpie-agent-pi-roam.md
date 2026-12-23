# magpie-agent-pi-roam

[![npm version](https://img.shields.io/npm/v/magpie-agent-pi-roam.svg)](https://www.npmjs.com/package/magpie-agent-pi-roam)
[![npm downloads](https://img.shields.io/npm/dm/magpie-agent-pi-roam.svg)](https://www.npmjs.com/package/magpie-agent-pi-roam)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/liuweifeng/magpie-agent-pi-roam.svg)](https://github.com/liuweifeng/magpie-agent-pi-roam)
[![magpie-plugin](https://img.shields.io/badge/topic-magpie--plugin-7c3aed.svg)](https://github.com/topics/magpie-plugin)
[![pi-roam](https://img.shields.io/badge/agent-pi--roam-f472b6.svg)](https://docs.earendil.com/pi/latest/roam)

A [Magpie](https://usemagpie.ai/) **agent plugin** for [Pi Roam](https://docs.earendil.com/pi/latest/roam) by Earendil.

Pi Roam's compatible model providers have no model catalog of their own — models must be listed in `models.json`. This plugin lets Magpie manage that provider and keep its model list in sync with Magpie's catalog, including each model's context window, output limit, image input, thinking levels and prices.

## Features

- Adds **Pi Roam** as a row on Magpie's **Agents** page (with Pi Roam icon).
- Writes Magpie's gateway as `providers.magpie` in Pi Roam's `models.json`.
- Syncs Magpie's model list into that provider when Magpie's catalog changes.
- Syncs model metadata: `contextWindow`, `maxTokens`, `input` (image), `reasoning` + `thinkingLevelMap`, and `cost`.
- Uses Magpie's per-agent gateway key, so requests are attributed to `pi-roam` in Magpie usage.
- `merge: ["providers"]` — keeps every other provider you configured in Pi Roam untouched.
- Disconnecting in Magpie removes only `providers.magpie`, restoring your previous file state.

## How it works

```text
Magpie gateway (http://127.0.0.1:3425/v1)
        │
        │  models.json provider "magpie"
        ▼
~/.config/pi/server/default/models.json
        │  live read
        ▼
Pi Roam model picker / sessions
```

On connect, the plugin writes:

```json
{
  "providers": {
    "magpie": {
      "baseUrl": "http://127.0.0.1:3425/v1",
      "api": "openai-completions",
      "apiKey": "<Magpie per-agent gateway key>",
      "models": [
        {
          "id": "group/deepseek-flash",
          "name": "Deepseek-Flash · routing group",
          "contextWindow": 1048576,
          "maxTokens": 393216,
          "reasoning": true,
          "thinkingLevelMap": { "low": "low", "high": "high", "max": "max" }
        }
      ]
    }
  }
}
```

The model list is exactly what Magpie exposes to the `pi-roam` agent; see [Model visibility](#model-visibility) if the list seems short.

### Field mapping

| Magpie | Pi Roam | Notes |
| --- | --- | --- |
| `id`, `name` | `id`, `name` | Order kept; empty/duplicate IDs skipped |
| `context` | `contextWindow` | Positive integer |
| `output` | `maxTokens` | Positive integer, capped at `contextWindow` |
| `images` | `input` | `["text", "image"]` when true |
| `efforts` | `reasoning`, `thinkingLevelMap` | `none→off`, `light→low`, `extra_high→xhigh`; unsupported levels are explicit `null` |
| `pricing` | `cost` | USD per token → USD per million tokens: `prompt`, `completion`, `input_cache_read`, `input_cache_write` |

Pi Roam rejects an empty compatible provider. When no models are visible, the plugin throws so Magpie leaves the previous `models.json` list intact.

## Requirements

- [Pi Roam](https://docs.earendil.com/pi/latest/roam) on macOS (default Pi profile: `~/.config/pi/server/default/models.json`)
- [Magpie](https://usemagpie.ai/) desktop app or gateway running locally
- A Magpie model provider configured (API key or subscription)

## Install

### From Magpie

Open the Magpie install page in your browser and click Install to open Magpie:

<https://usemagpie.ai/p/magpie-agent-pi-roam>

Or in Magpie: **Plugins → Discover**, search **Pi Roam**, then install.

> Only enable one Pi Roam plugin at a time. Multiple plugins share agent id `pi-roam` and would overwrite `providers.magpie` in turn.

### From npm

```bash
magpie plugin add magpie-agent-pi-roam
```

### From GitHub

```bash
magpie plugin add github:liuweifeng/magpie-agent-pi-roam
```

### From a local clone

```bash
git clone https://github.com/liuweifeng/magpie-agent-pi-roam.git
magpie plugin add ./magpie-agent-pi-roam
```

## Usage

1. Open **Magpie → Agents**.
2. Find **Pi Roam** and connect it (`provider: magpie`).
   - CLI equivalent: `magpie pi-roam magpie`
   - Check status: `magpie pi-roam` and `magpie ls`
3. In **Pi Roam**, choose the `magpie` provider / a Magpie model in the model picker.
4. To stop: disconnect Pi Roam in Magpie, or run `magpie pi-roam disconnect`.

Verify the generated config:

```bash
cat ~/.config/pi/server/default/models.json
```

Pi Roam reads `models.json` live. If models do not appear immediately, restart Pi Roam or reopen its model picker.

### Model visibility

Magpie only passes the models it shows to the `pi-roam` agent. By default this may be a small set (for example the three routing groups).

- Inspect what Magpie exposes:

  ```bash
  magpie visible pi-roam
  magpie models pi-roam
  ```

- Customize in Magpie's Agents page (model visibility/picking), or via CLI:

  ```bash
  magpie visible pi-roam all
  magpie provider models <provider> +<model>
  ```

After changing visibility, Magpie re-syncs `models.json` for the connected agent.

## Configuration details

| Item | Value |
| --- | --- |
| Agent id | `pi-roam` |
| Agent name | `Pi Roam` |
| Config file | `~/.config/pi/server/default/models.json` |
| Provider key | `providers.magpie` (`merge: ["providers"]`) |
| Wire API | `openai-completions` |
| Gateway | `gateway.v1` (local Magpie gateway, default `http://127.0.0.1:3425/v1`) |
| Detection dir | `~/Library/Application Support/Pi/pis/default` (macOS) |
| Icon | `https://radius.earendil.com/assets/pi/favicon.svg` |

## Troubleshooting

### Pi Roam does not appear on Magpie's Agents page

- The plugin detects the macOS default Pi Roam data dir (`~/Library/Application Support/Pi/pis/default`) and/or the Pi Roam command.
- Make sure Pi Roam has been launched at least once so the default Pi's data folder exists.
- Reinstall: `magpie plugin rm magpie-agent-pi-roam && magpie plugin add magpie-agent-pi-roam`.

### Models list is empty or missing some models

- Confirm Magpie sees the agent's models: `magpie models pi-roam` (or `magpie visible pi-roam`).
- Only models Magpie exposes to `pi-roam` are written to `models.json`; expose more in Magpie's Agents page or with `magpie visible` / `magpie provider models`.
- If nothing is visible, Magpie keeps the previous list; expose at least one model and reconnect.
- Confirm Pi Roam is reading the default profile: `~/.config/pi/server/default/models.json`.

### Model validation fails or picker is empty

Pi Roam's compatible provider must be listed as a valid `models.json` provider. Check that `api` is `openai-completions` and `baseUrl` points at a running Magpie gateway (`curl http://127.0.0.1:3425/v1/models`).

### Disconnect & restore

- `magpie pi-roam disconnect` removes `providers.magpie` and restores the user's prior entries.
- If you uninstalled the plugin or edited `models.json` while connected, verify the file and re-add Pi Roam if needed.

## Limitations

- Targets the **default Pi profile** on **macOS**. Multiple Pi instances (`server/<name>`) or `--dir` profiles require extending the plugin path configuration.
- The plugin manages **models and provider connection**; it does not set Pi Roam's per-session default model or thinking level (choose those in Pi Roam's picker).
- Pi Roam's thinking menu is fixed; Pi AI clamps an unsupported level to the nearest supported one at request time.
- Context and output limits are declarations; upstream providers may still reject a request longer than they accept.
- Model cost is a catalog estimate (no tiered pricing).

## Development

```bash
git clone https://github.com/liuweifeng/magpie-agent-pi-roam.git
cd magpie-agent-pi-roam
npm test          # unit tests for agent metadata, field mapping and connect()
npm run check     # syntax check the agent module
npm pack --dry-run
```

Local plugin install for testing:

```bash
magpie plugin add ./
magpie pi-roam magpie
```

## Security & privacy

- The plugin runs inside Magpie's plugin runtime; it reads only the gateway address/key Magpie passes to `connect()` and the model list Magpie provides.
- It writes `providers.magpie` into your local `~/.config/pi/server/default/models.json`; the gateway key is stored there by Magpie so Pi Roam can call the local gateway. Do not commit your `models.json`.
- No network requests are made by the plugin itself.
- No telemetry; no data is collected by this repository.

## Topics

`magpie`, `magpie-plugin`, `magpie-agent`, `pi-roam`, `earendil`, `llm-gateway`

## License

[MIT](./LICENSE) © Liu Weifeng
