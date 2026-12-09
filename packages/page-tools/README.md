# @magpie-community/page-tools

**MCP Tools（MCP 工具箱）** — a local-first Magpie sidebar page plugin and zero-dependency Bun MCP sidecar exposing four Streamable HTTP MCP servers with a built-in control panel:

- **`/mcp/search` (`web-search`, 4 tools)**: 4-tier priority web search (`codex` Responses API → search-only `agy acp` with tool gate, hourly cap & circuit breaker → Perplexity `/search` API → local/remote Magpie keyless websearch), structured `perplexity_search`, keyless `web_fetch`, and `search_status`.
- **`/mcp/image` (`image-gen`, 3 tools)**: ChatGPT Image generation & editing (`generate_image`, `edit_image`, `image_status`) returning MCP inline image blocks plus 1-hour HMAC-signed `/files/*` download URLs.
- **`/mcp/gemini-api` (`gemini-api`, 12 tools)**: Wraps the official `google-gemini/gemini-api-cli` (`v0.6.0`) with multi-key rotation, safe input resolution (anti-SSRF, no local host file reads), and signed media storage.
- **`/mcp/skills` (`skills`, 3 tools + SEP-2640)**: Serves MCP usage manuals (`SKILL.md` + supporting files) with hot reload via atomic symlink and `.generation` watching.

## Installation

```sh
magpie plugin add @magpie-community/page-tools
```

Once installed, Magpie starts the local service automatically on `127.0.0.1:3432` (configurable via plugin option `port`) and adds **MCP Tools / MCP 工具箱** to the sidebar.

To expose its MCP servers through Magpie's Library, add any of the four loopback endpoints (`http://127.0.0.1:3432/mcp/{search,image,gemini-api,skills}`) with `Authorization: Bearer <token>` using the generated token at `<magpie-config-dir>/plugin-data/page-tools/tools-mcp-token`.

## Security & Data Disclosure

- **Loopback only**: Binds strictly to `127.0.0.1` and verifies the `Host` header (`127.0.0.1`, `localhost`, `[::1]`) on every route to prevent DNS rebinding.
- **Per-start page token**: Every start generates an in-memory 32-byte random token embedded in `<meta name="magpie-page-token">` of `index.html` (`Cache-Control: no-store`, no `Access-Control-Allow-Origin`). All `/api/ui/*` requests require `X-Page-Token` (verified via `timingSafeEqual`) and `Content-Type: application/json` for mutations; unauthenticated requests return `403` with no CORS headers.
- **MCP authentication**: `/mcp/*` endpoints require loopback peer IP plus a 32-byte random Bearer token stored at mode `0600`.
- **Storage**: Stores `config.json` (`0600`), `tools-mcp-token` (`0600`), `media-secret` (`0600`), optional downloaded `agy`/`gemini-api` binaries (`bin/`), isolated `agy` home (`home/`), and signed media files (`files/`, 1h TTL, 256 MiB cap) under `<magpie-config-dir>/plugin-data/page-tools/` (`0700`). Never reads or writes Magpie's own config files.
- **External network calls**: Only when you explicitly configure/trigger a backend or click Install/Test in the UI (your configured gateway URL, Perplexity API, Google Gemini API, or official GitHub/updater releases for `gemini-api` / `agy`).

## Standalone Repo & Tests

- Upstream companion repository (with deployment scripts & CLI): [ClickPM/magpie-plugins](https://github.com/ClickPM/magpie-plugins)
- Run tests: `bun test test/`
