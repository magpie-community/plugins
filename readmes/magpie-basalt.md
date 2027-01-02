# magpie-basalt

[简体中文](README.zh-CN.md) | English

A [Magpie](https://github.com/yetone/magpie) plugin that manages local [Basalt LLM](https://github.com/jesdga95/basalt) process lifecycles, VRAM unloading, and embeds Basalt's native WebUI directly inside a Magpie sidebar tab.

![magpie-basalt preview](docs/preview.png)

## Features

- **Keyless Local Integration**: Bind your `basalt_config.json` (or an existing host/port) with zero dummy API keys. All models declared in `basalt_config.json` are exposed to Magpie immediately, even before Basalt starts.
- **4 User-Selectable Lifecycle Modes**:
  - `on-demand` *(default)*: Zero VRAM/RAM at idle; automatically launches Basalt windowlessly on the first request (or Start button), waits for weights to load, forwards the request, and unloads VRAM after idle timeout.
  - `lazy-standby`: Starts Basalt's lightweight server with `--lazy` when Magpie loads (0 VRAM), loading weights only on the first inference request.
  - `always-on`: Starts Basalt on Magpie launch and keeps weights loaded in VRAM without idle unloading.
  - `manual`: Never starts or stops Basalt automatically; forwards requests only when already running or controlled manually.
- **Embedded Basalt WebUI Tab**: Adds a **Basalt** sidebar page in Magpie (`magpie.page` + `page.service`). Renders Basalt's native WebUI full-bleed in dark mode with zero outer shell, and folds process control, VRAM/RAM telemetry, settings (with hover tooltips), and syntax-highlighted logs into a compact floating ember pill in the bottom-right corner.
- **Magpie Card Actions & Status Tags**: View live state (`stopped` / `loading` / `unloaded` / `ready`) and trigger **Start**, **Unload VRAM**, or **Stop** right from Magpie's provider cards.
- **Windows Job Object Safe**: On Windows, launches Basalt outside Magpie's plugin host Job Object so reloading plugins never kills a running inference engine.

## Installation

### From npm

```sh
magpie plugin add npm:magpie-basalt
```

### From GitHub

```sh
magpie plugin add github:BanShan-Alec/magpie-basalt
```

### From a Local Clone

```sh
git clone https://github.com/BanShan-Alec/magpie-basalt
magpie plugin add ./magpie-basalt
```

## Quick Start

1. Connect the provider (keyless) and point it to your `basalt_config.json`:
   ```sh
   magpie plugin login basalt
   ```
   Or configure options directly via CLI:
   ```sh
   magpie plugin options basalt '{"configPath":"/path/to/basalt_config.json","port":18080,"uiPort":18081,"lifecycleMode":"on-demand","idleUnloadSeconds":600}'
   ```
2. Open the **Basalt** tab in Magpie's sidebar to inspect status, adjust options, or use the embedded Basalt WebUI.
3. Point any coding agent (Claude Code, Codex, Pi, OpenCode, etc.) in Magpie to `basalt/<model-alias>`.

## Options

| Option | Default | Description |
| --- | --- | --- |
| `configPath` | `""` | Path to your `basalt_config.json` |
| `basaltExe` | `""` | Path to `basalt.exe` / `basalt` (auto-detected beside `configPath` or `bin/` if empty) |
| `host` | `"127.0.0.1"` | Basalt listen host |
| `port` | `18080` | Basalt listen port (avoids common `8080` conflicts) |
| `uiPort` | `18081` | Local plugin control shell HTTP port |
| `lifecycleMode` | `"on-demand"` | `on-demand` \| `lazy-standby` \| `always-on` \| `manual` |
| `idleUnloadSeconds` | `600` | Seconds before unloading VRAM (`0` disables) |
| `stopProcessOnIdle` | `false` | Terminate the Basalt process after VRAM unloads |
| `stopOnPluginUnload` | `false` | Stop Basalt when the plugin host exits on SIGTERM/SIGINT |
| `noSpec` | `false` | Pass `--spec 0` to disable speculative decoding |
| `startupTimeoutMs` | `180000` | Cold-start wait timeout in milliseconds |

## Testing

```sh
bun test
```

## Troubleshooting

- **Missing cuBLAS 13 on Windows**: Run `basalt.exe doctor` in your Basalt folder first; ensure `cublas64_13.dll` and `cublasLt64_13.dll` are beside `basalt.exe`.
- **Port conflict (`18080` or `18081`)**: Change `port` / `uiPort` in the Basalt tab settings drawer or via `magpie plugin options`.
- **`503 basalt_not_running` / `basalt_unloaded`**: You are in `manual` mode; click **Start** or **Load Model** in the Basalt tab/card, or switch `lifecycleMode` to `on-demand`.
- **Cold-start timeout on large models**: Increase `startupTimeoutMs` (default `180000` ms) if loading from a slower SSD takes longer than 3 minutes.

## Publishing to Magpie's Discover List

Add the GitHub repository topic `magpie-plugin` on GitHub (`Settings -> Topics -> magpie-plugin`). Magpie automatically indexes public repositories carrying that topic.

## License

[MIT](LICENSE)
