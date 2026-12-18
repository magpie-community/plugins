[English](README.md) | [中文](README.zh-CN.md)

# magpie-flow-image

![Google Flow](icon.png)

[![CI](https://github.com/rwjxrj/magpie-flow-image/actions/workflows/ci.yml/badge.svg)](https://github.com/rwjxrj/magpie-flow-image/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/magpie-flow-image.svg)](https://www.npmjs.com/package/magpie-flow-image)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A [Magpie](https://usemagpie.ai) & OpenCode image provider plugin (`flow-image`) that exposes **Google Flow** (`Nano Banana 3`, `Nano Banana 2.1`, `Nano Banana 2 Lite`) as standard OpenAI-compatible `/v1/images/generations` and `/v1/images/edits` endpoints — usable directly in Magpie's **Settings → Image → Image Generation**, built-in `generate_image` tool, or any OpenAI Images API client using your own Google Flow credits.

## Architecture

```
 Magpie / Claude Code / Codex / OpenCode / OpenAI Clients
        │  POST /v1/images/generations · /v1/images/edits
        ▼
 Magpie Gateway
        │  OpenAI Images API (JSON / multipart/form-data)
        ▼
 magpie-flow-image ── live catalog · option mapping · credit guard · cache
        ├──▶ On-demand --headless=new Chrome (CDP 9334, 10m idle auto-close)
        ├──▶ https://flow.google.com/?hl=en   (auto-enter/create project)
        └──▶ Direct FIFE =s0 fetch / 4K-8K upscaled download
```

## Key Features

- **Standard OpenAI Images API**: Exposes `flow-image/nano-banana-3`, `flow-image/nano-banana-2.1`, and `flow-image/nano-banana-2-lite` with `output: ["image"]`, returning standard `b64_json` (or `url` data URI) responses.
- **Live Self-Discovery**: `provider.models()` dynamically inspects Flow's active model dropdown, aspect ratios, resolutions (`1k` / `2k`), and Thinking levels (`Low` / `Medium` / `High`), adapting automatically as Flow adds new options.
- **Silent On-Demand Headless Lifecycle**:
  - Visible Chrome window opens **only** during initial Google sign-in, then closes automatically.
  - All normal image generation runs silently in `--headless=new` background mode (`FLOW_IMAGE_HEADLESS=0` to show window).
  - **Zero idle polling / auto-reap**: shuts down the managed Chrome instance after 10 minutes of inactivity (`FLOW_IMAGE_IDLE_MIN`) and on host exit.
  - `provider.models()` and `auth.usage()` read local cache (`~/.flow-image-mcp/magpie-cache.json`) when asleep so background refreshes never wake Chrome.
- **Full Parameter Support**:
  - `aspect_ratio` or OpenAI `size` (auto-mapped to the closest of Flow's 14 aspect ratios)
  - `resolution` (`1k`, `2k`, `highest`) or OpenAI `quality` (`standard` → `1k`, `hd` / `high` → `2k`)
  - `thinking_level` / `reasoning_effort` / `x-magpie-effort` (`Low`, `Medium`, `High`)
  - `n` (`1–4` variants)
  - `/v1/images/edits` with JSON `data:` URL / base64 or `multipart/form-data` (up to 3 reference images)
  - `download_quality`: `original` (fast direct FIFE `=s0` fetch), `upscaled`, `4k`, or `8k`
  - `max_credits` credit limit guard (default `20`)

## Quick Start

```sh
magpie plugin add magpie-flow-image
magpie plugin login flow-image
```

Or install from a local clone:

```sh
git clone https://github.com/rwjxrj/magpie-flow-image.git
cd magpie-flow-image
npm install
magpie plugin add .
magpie plugin login flow-image
```

Then select `flow-image/nano-banana-3` in Magpie **Settings → Image → Image Generation**.

## Environment Variables

| Variable | Description | Default |
|---|---|---|
| `FLOW_IMAGE_PROJECT_URL` | Target Flow URL or specific project | `https://flow.google.com/` |
| `FLOW_IMAGE_HOME` | Chrome profile & cache directory | `~/.flow-image-mcp` |
| `FLOW_IMAGE_CDP_PORT` | Chrome CDP port | `9334` |
| `FLOW_IMAGE_CHROME` | Custom Chrome executable path | Auto-detected |
| `FLOW_IMAGE_HEADLESS` | Run silently in `--headless=new` (`0` for visible) | `1` |
| `FLOW_IMAGE_IDLE_MIN` | Idle minutes before auto-closing Chrome (`0` disables) | `10` |

## Development & Tests

```sh
npm test
bun test
```

## License

[MIT](LICENSE)
