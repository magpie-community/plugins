# magpie-gemini-app (`opencode-gemini-app-auth`)

Native Google Gemini App Provider Plugin for Magpie & OpenCode / 原生 HTTP/2 直连 Google Gemini App 的 Magpie 插件。

Zero-dependency OpenCode v1 & Magpie provider plugin connecting directly to Google Gemini App over native HTTP/2 (`RobinService/ProcessQuery`).

> **Disclaimer**: Unofficial interoperability software. Not affiliated with, endorsed by, or sponsored by Google. You must authenticate personally with your own eligible Google account. See [DISCLAIMER.md](DISCLAIMER.md).

## Upstream Source & Attribution / 来源仓库与致谢

This repository (`magpie-gemini-app-latest`) is an updated native Magpie / OpenCode v1 plugin fork of **[50ways2sayhard/magpie-gemini-app](https://github.com/50ways2sayhard/magpie-gemini-app)** built directly on top of **[ShawTim/gemini-app2api](https://github.com/ShawTim/gemini-app2api)** by `shawtim` (MIT License). The bundled core comes from the upstream [`v1.15.0` release](https://github.com/ShawTim/gemini-app2api/releases/tag/v1.15.0) (`2bb9782`).

- **From `ShawTim/gemini-app2api` (`core/`, `LICENSE`, `DISCLAIMER.md`)**: Native HTTP/2 `RobinService/ProcessQuery` transport, protobuf codec, OAuth 2.0 loopback defaults, caller-validated tool protocol (with deferred tool-call emission and targeted JSON recovery), OpenAI contract & usage accounting, structured output handling, concurrent image upload (`Blob-ID` cache) / download, outbound HTTP(S) `CONNECT` proxy support, `GetUserStatus` (`cap529`) subscription detection, `GetUsageInfo` quota decoding, and `DeleteConversation` cleanup. Synced via `scripts/sync-core.mjs`.
- **Added for Magpie / OpenCode (`index.mjs`, `lib/`, `test/`)**: Zero-runtime-dependency OpenCode v1 & Magpie provider entrypoint, Magpie `auth.usage` / `auth.refresh` / `provider.models` hooks, dynamic `node:http2` + env proxy-aware transport, multi-account Google email/`uid` identity lookup, configurable `cloak_sheet` workaround for the upstream standalone-`sheet` hang, and offline unit tests.

## Features

- **Direct Native HTTP/2 (`node:http2`)**: No external runtime dependencies, no headless browser, and no local sidecar proxy process. Automatically honors Magpie's dynamic `http2.connect` proxy hooks as well as `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, and `NO_PROXY`.
- **Official Quota & Subscription Integration (`auth.usage`)**: Uses `GetUserStatus` (`cap529`) for accurate subscription tier detection (`Free`, `AI Plus`, `AI Pro`, `AI Ultra`, `Ultra/Neon`) and `GetUsageInfo` for 5-hour and weekly rolling quota windows in `magpie quota` and the Magpie UI.
- **Multi-Account Identity & Auto-Refresh (`auth.refresh`)**: Fetches verified Google email (`accountId`) and `uid` for multi-account management and automatic token renewal.
- **Models & Tier Filtering (`provider.models`)**: Exposes `gemini-neon`, `gemini-carbon`, `gemini-hydrogen`, `gemini-flash-lite`, and `gemini-auto`; automatically hides `gemini-neon` and `gemini-carbon` for confirmed `AI Plus` accounts (requiring `GetUserStatus` provenance), restricts `Free` accounts to `gemini-auto` (both in model discovery and at request time), and exposes all models on `AI Pro` / `AI Ultra` / `Ultra/Neon`.
- **Full Tool Calling, Structured Outputs, Images, Search, and Thinking**: Supports caller-validated tool execution (`deferToolCalls`, multi-call salvage, up to 256 tools, replayed `tool_calls[].extra_content` compatibility), `response_format` JSON Schema, up to 256 PNG/JPEG/WebP/GIF (`GIF87a`/`GIF89a`) images (`20 MiB` each / `256 MiB` total) with ephemeral `Blob-ID` caching, `minimal`–`xhigh` reasoning effort, and `native_search` (with upstream `[span_N]` grounding marker stripping, aligned `url_citation` offsets, and benign `gemini-neon` field-8 thought-summary handling) / opt-in `native_youtube` support.
- **Built-in `cloak_sheet` Option**: Automatically inserts a zero-width space into standalone `sheet` words in prompts and tool descriptions (enabled by default; toggleable in Magpie plugin options) to work around a Google `ProcessQuery` upstream hang without modifying tool names or parameter keys.

## Models

| Model ID | Name | Context | Max Output | Account Tier | Capabilities |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `gemini-neon` | Gemini Neon | `512,000` | `16,384` | `AI Pro`, `AI Ultra` and `Ultra/Neon` (hidden on confirmed `Free` / `AI Plus`) | Text, Image, Tools, Reasoning (`minimal`–`xhigh`), `native_search`, `native_youtube` |
| `gemini-carbon` | Gemini Carbon | `512,000` | `16,384` | Eligible `AI Pro`, `AI Ultra` and `Ultra/Neon` accounts | Text, Image, Tools, Reasoning (`minimal`–`xhigh`) |
| `gemini-hydrogen` | Gemini Hydrogen | `512,000` | `16,384` | Paid (`AI Plus` / `AI Pro` / `AI Ultra` / `Ultra/Neon`) | Text, Image, Tools, Reasoning (`minimal`–`xhigh`), `native_search`, `native_youtube` |
| `gemini-flash-lite` | Gemini Flash Lite | `128,000` | `8,192` | Paid (`AI Plus` / `AI Pro` / `AI Ultra` / `Ultra/Neon`) | Text, Image, Tools, Reasoning (`minimal`–`xhigh`) |
| `gemini-auto` | Gemini Auto | `128,000` | `8,192` | All (`Free` & Paid) | Text, Image, Tools |

Free accounts are automatically filtered to `gemini-auto` by `provider.models` and routed to `gemini-auto` at request time. Confirmed `AI Plus` accounts (verified via `GetUserStatus`) hide both `gemini-neon` and `gemini-carbon`, exposing `gemini-hydrogen`, `gemini-flash-lite`, and `gemini-auto`.

Use the stable IDs in the table for provider-scoped model settings in Magpie. The upstream reference families are Gemini 4 Neon, Carbon, and Hydrogen. The protocol verifies their modes and codenames. For Flash Lite it verifies mode `6`. Those checks do not establish a model version, so use the short IDs in requests. The legacy alias `gemini-argon` still resolves to `gemini-neon`.

Gemini App uses consumer subscription quotas. Token counts reported by the plugin are local estimates. For the mode mapping and pricing context, see the [upstream model reference](https://github.com/ShawTim/gemini-app2api/blob/v1.15.0/docs/API_SUPPORT.md#reference-model-mapping-and-downstream-catalog-boundary).

Image inputs accept PNG, JPEG, WebP (static), and GIF (`GIF87a`/`GIF89a`; animated GIFs rely on upstream first-frame handling, while APNG, animated WebP, and SVG remain unsupported). Native Search supports images and thinking levels `0`, `1`, and `2` on both Neon and Hydrogen. Chat Completions also accepts inline audio (`input_audio`) and video (`video_url`) in user messages. The Magpie model picker advertises text and image input. See the [upstream API contract](https://github.com/ShawTim/gemini-app2api/blob/v1.15.0/docs/API_SUPPORT.md) for attachment formats and limits.

## Authentication & Privacy

- **Sign-in target**: Authenticates with Google Gemini App (`gemini.google.com` / `robinfrontend-pa.googleapis.com`) using Google OAuth 2.0 loopback (`magpie plugin login gemini-app`). Supports both automatic localhost callback in a browser and manual redirect-URL paste for SSH/headless environments.
- **Where credentials are stored**: OAuth tokens and resolved Google account identity (`accountId`, `uid`) are stored exclusively by Magpie in its own `plugin-auth.json` inside Magpie's config directory. Nothing is stored inside this plugin directory, and requests are sent only to Google's OAuth and Gemini App endpoints (respecting any proxy configured in Magpie).

## Installation

### Magpie

```bash
# Add from GitHub
magpie plugin add github:liuchuhan1/magpie-gemini-app-latest

# Or add from a local folder
magpie plugin add /path/to/magpie-gemini-app-latest

# Sign in with Google (browser loopback or paste redirect URL for SSH/headless)
magpie plugin login gemini-app

# View official quota windows
magpie quota gemini-app

# Test connection
magpie provider test gemini-app gemini-hydrogen
```

Then assign any model to an agent, e.g.:

```bash
magpie pi gemini-app/gemini-hydrogen
magpie claude gemini-app/gemini-neon
magpie codex gemini-app/gemini-hydrogen
```

## Turn Timeout

The plugin uses a 600,000 ms (10 minute) default native turn timeout, matching `gemini-app2api`'s maximum. Long-context requests with `tries: 2` have been observed to succeed around 331s, while the previous 300s default could terminate them as `NATIVE_TURN_TIMEOUT`.

If a host or network needs a shorter budget, set `GEMINI_TURN_TIMEOUT_MS` to a value between `5000` and `600000` before starting Magpie. Values outside that range are ignored.

## Development & Tests

```bash
# Re-sync shared core modules (and transitive closure) from ../gemini-app2api
npm run sync-core

# Run offline unit tests
bun test test/
```

## License

MIT License — copyright notice retained from upstream [`ShawTim/gemini-app2api`](https://github.com/ShawTim/gemini-app2api). See [LICENSE](LICENSE).
