# Pi Roam Plus

**English** · [简体中文](README.zh-CN.md)

Pi Roam Plus syncs the models you share in [Magpie](https://github.com/yetone/magpie) with the default [Pi Roam](https://docs.earendil.com/pi/latest/roam) instance on macOS. It carries over each model’s context window, output limit, image support, thinking levels and prices. When Magpie reports a 1M window, Pi Roam can display it instead of falling back to 128K.

## Install and connect

**Enable only one Pi Roam integration.** Both plugins use the agent ID `pi-roam` and manage the same provider. If you’re switching from the original plugin, run `magpie plugin off magpie-agent-pi-roam@latest` first. For a local copy, use its absolute directory path instead of the package name. Check `magpie plugin list` for the exact identifier. Disabling a plugin temporarily disconnects it and restores the previous settings.

In Magpie, open **Extensions → Plugins → Discover**, search for **Pi Roam Plus** by **SivanCola**, then install it. Connect Pi Roam Plus on the **Agents** page. You can also install and connect from the terminal.

```sh
magpie plugin add @sivancola/magpie-agent-pi-roam-plus
magpie pi-roam magpie
magpie pi-roam
```

In Pi Roam, choose a model under **magpie** and check the context meter in the status bar. Existing sessions and the default model selection stay intact. Earlier chat messages may still mention the old limit.

The command above installs the [npm package](https://www.npmjs.com/package/@sivancola/magpie-agent-pi-roam-plus). To install directly from GitHub, replace the first command with `magpie plugin add github:SivanCola/magpie-agent-pi-roam-plus`. For a local checkout, run `magpie plugin add "$PWD"` in the plugin directory and keep it in place. The plugin has no additional runtime dependencies.

## What gets synced

Magpie passes visible models to the plugin when you connect and when the catalog changes. It merges only `providers.magpie` into `~/.config/pi/server/default/models.json`. Other providers stay intact. Manual edits to this entry are overwritten on the next sync.

**Keep this file private.** It contains your local gateway key. Pi Roam connects to the gateway’s `/v1` endpoint using `openai-completions`. The plugin itself makes no network requests and does not sign in to model providers.

| Magpie | Pi Roam | Behavior |
| --- | --- | --- |
| `id`, `name` | `id`, `name` | Preserves model order and full IDs. Skips empty and duplicate IDs. |
| `context` | `contextWindow` | Uses positive integers. Leaves the client default in place when unknown. |
| `output` | `maxTokens` | Uses the reported limit, capped at the known context window. |
| `images` | `input` | Enables image input when Magpie accepts images, including through its image description service. |
| `efforts` | `reasoning`, `thinkingLevelMap` | Maps supported levels, including `none`, `light` and `extra_high`. Uses Pi defaults when none can be mapped. |
| `pricing` | `cost` | Converts USD per token to USD per million tokens, including cache reads and writes. Estimates use base rates and exclude pricing tiers. |

Pi Roam 1.10.0 shows a fixed thinking menu. Pi AI adjusts unsupported choices when sending a request. For a model with only low, high and max, selecting medium sends high. The plugin leaves the session selection unchanged.

Pi Roam rejects an empty compatible provider. If no valid models are visible, the plugin stops the write and reports an error. A previous list may remain visible. Share a model in Magpie and reconnect, or disconnect the provider. Upstream request limits can differ from the catalog.

## Disconnect or switch back

Run `magpie pi-roam disconnect` to restore the previous provider. To return to the original plugin if it’s still installed, run the following commands. Use the exact identifier from `magpie plugin list` in the first command if you installed a pinned version, a GitHub repository or a local directory.

```sh
magpie plugin off @sivancola/magpie-agent-pi-roam-plus@latest
magpie plugin on magpie-agent-pi-roam@latest
magpie pi-roam magpie
```

## Verify from source

- `npm run check && npm test` checks syntax and model mapping.
- `npm run test:magpie` tests loading, sync, disconnect and restoration in a temporary home. Set `MAGPIE_BIN` to specify the executable.
- `npm run test:pi` uses Node 26 and Pi Roam 1.10.0 to validate the provider and inspect a mock streaming request. Set `PI_ROAM_RUNTIME` to the runtime directory containing `node_modules` if needed.

No real model keys are required. The package contains the plugin, manifest, documentation and license.

## Credits and license

Adapted from Liu Weifeng’s [magpie-agent-pi-roam 0.1.0](https://github.com/liuweifeng/magpie-agent-pi-roam) under the [MIT License](LICENSE).
