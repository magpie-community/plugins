# @magpie-community/page-tools

**MCP Tools（MCP 工具箱）** — a local-first Magpie sidebar page plugin and zero-dependency Bun MCP sidecar exposing four loopback Streamable HTTP MCP servers with a bilingual (`en` / `zh`) control panel:

- **`/mcp/search` (`web-search`, 4 tools)**: 3-tier priority web search (`codex` Responses API → Perplexity `/search` API → local/remote Magpie keyless websearch), structured `perplexity_search`, keyless `web_fetch` (via Magpie), and `search_status`.
- **`/mcp/skills` (`skills`, 3 tools + SEP-2640)**: Serves MCP usage manuals (`SKILL.md` + supporting files) from `<dataDir>/skills` with hot reload via atomic symlink swaps and `.generation` watching.
- **`/mcp/image` (`image-gen`, 3 tools)**: `generate_image` / `edit_image` / `image_status` through the image models enabled in the **local Magpie gateway** — the panel lists the live models (from `GET /v1/models?kind=image`) as segmented radio buttons and saves your default. Results return inline image content plus signed `/files/*` download links.
- **`/mcp/gemini-api` (`gemini-api`, 13 tools)**: the official [`google-gemini/gemini-api-cli`](https://github.com/google-gemini/gemini-api-cli) **v0.8.0** wrapped with strict argv hygiene — `generate` (text generation with optional media inputs), `image`, `tts`, `music`, `video`, `analyze`, `decide`, `transcribe`, `agent`, `files`, `models`, `voices`, `manage`. Every tool can be toggled individually in the panel (`manage` — an allow-listed subset of environments/triggers/usage/whoami, never credentials/webhooks — ships **disabled**).

No third-party binary is ever downloaded or executed automatically: the gemini-api CLI is installed only when you click **Install CLI** in the panel.
## Installation

```sh
magpie plugin add @magpie-community/page-tools
```

Once installed, Magpie starts the local service automatically on `127.0.0.1:3432` (configurable via plugin option `port`) and adds **MCP Tools / MCP 工具箱** to the sidebar.

To expose the MCP servers through Magpie's Library, register the loopback endpoints (`http://127.0.0.1:<port>/mcp/search`, `/mcp/skills`, `/mcp/image`, `/mcp/gemini-api`) with `Authorization: Bearer <token>` using the generated token at `<magpie-config-dir>/plugin-data/page-tools/tools-mcp-token`.

## Plugin Options

- `port` (default `3432`): Loopback TCP port for the local control panel and MCP endpoints.
- `magpieLocalUrl` (default `http://127.0.0.1:3425`): Local Magpie base URL used for the `magpie` search tier, `web_fetch`, image model listing and image generation/edits, and the `gemini-api` Magpie native route (`/v1/magpie/native/<provider>`).
- `geminiApiPath` (optional, empty by default): Absolute path to your own gemini-api CLI binary. When valid it is used instead of the panel-installed one. This is a plugin option precisely so the web panel cannot choose what the plugin executes — it is ignored unless it is an absolute path to an existing file.
- `publicUrl` (optional, empty by default): Public `http(s)` base URL used **only** to build `/files/*` download links (e.g. `https://api.example.com/page-tools` when a reverse proxy forwards those paths). Empty means `http://127.0.0.1:<actual bound port>`.

## Security, Storage & Credential Destinations

- **Loopback only**: Binds strictly to `127.0.0.1` and verifies the `Host` header (`127.0.0.1`, `localhost`, `[::1]`) and bound port on every route to prevent DNS rebinding.
- **Per-start page token**: Every start generates an in-memory 32-byte random token embedded in `<meta name="magpie-page-token">` of `index.html` (`Cache-Control: no-store`, no `Access-Control-Allow-Origin`). All `/api/ui/*` requests require `X-Page-Token` (verified via `timingSafeEqual`) and `Content-Type: application/json` for mutations; unauthenticated requests return `403` with no CORS headers.
- **MCP authentication**: All `/mcp/*` endpoints require a loopback peer IP plus the 32-byte random Bearer token stored at mode `0600`.
- **Signed media files**: `/files/*` links are HMAC-SHA256 signed with a random per-install secret, expire after 1 hour, and are capped at 256 MiB on disk with eviction. Signature, expiry and `Host` are verified on every download.
- **SSRF guard**: Every outbound fetch of a model-supplied URL (image reference inputs, image result URLs, gemini-api media inputs) resolves DNS and rejects private/loopback/link-local addresses — including IPv4-mapped IPv6 forms and redirect chains re-checked per hop. The single exception is the `magpieLocalUrl` origin itself, which is loopback by design.
- **Storage**: All data lives strictly under `<magpie-config-dir>/plugin-data/page-tools/` (`0700`):
  - `config.json` (`0600`): Plaintext configuration and any API keys you explicitly enter (Codex gateway key, Perplexity API key, optional image or gemini-api gateway key, manual Gemini keys).
  - `bin/gemini-api`: the pinned CLI, only after you click Install.
  - `gemini-home/` (`0700`): sandboxed HOME/XDG directory for the CLI so it never reads or writes the host user's gemini-api config; the CLI is spawned with a minimal allow-listed environment (PATH, proxy variables, SSL cert paths, locale) plus `GEMINI_API_KEY` when set — never Magpie's own environment.
  - `tools-mcp-token` (`0600`): Generated Bearer token for local MCP clients.
  - `media-secret` (`0600`) + `files/`: HMAC key and stored media.
  - `model-keys.json` (optional, read-only): Optional gateway base/key file inherited by the Codex tier or remote Magpie fallback.
  - `skills/` (read-only): Directory scanned by `/mcp/skills`.
  - Magpie's own config files (including `providers.json`) are never read or written.
- **Remote hosts & credentials**: Outbound requests occur only when you call a tool or click Test/Install in the panel:
  - `codex` search tier sends your configured `search.codex.apiKey` (or `model-keys.json` key) as `Authorization: Bearer` to `${base}/v1/responses`.
  - `perplexity` tier sends `search.perplexity.apiKey` (or `PERPLEXITY_API_KEY`) as `Authorization: Bearer` to `${search.perplexity.baseUrl}/search` (`https://api.perplexity.ai/search` by default).
  - `magpie` search tier / `web_fetch` send the search query or fetch URL to Magpie's local `/mcp/magpie/web-search` at `magpieLocalUrl` with no API key; only if you explicitly enable `useRemoteFallback` does it send the `model-keys.json` key to `${remoteBase}/mcp/magpie/web-search`.
  - `image-gen` sends prompts, sizes and reference images to `${magpieLocalUrl}/v1/images/generations` (or `/v1/images/edits`). The optional `image.apiKey` gateway key is sent as `Authorization: Bearer` **only** to the `magpieLocalUrl` origin — never to result-URL hosts, which are fetched keyless through the SSRF guard.
  - `gemini-api` defaults to Magpie's native passthrough route (`--server-url ${magpieLocalUrl}/v1/magpie/native/<provider>`, default `google`, requires Magpie `>=0.1.6789` for `x-goog-api-key` signing), so Google provider keys stay inside Magpie and every request goes through Magpie's gateway holds, masking, usage logging and key pooling. `GEMINI_API_KEY` carries only the optional gateway key (or is left unset on loopback). Alternatively you can switch the panel to manual keys stored in `config.json`, which calls `generativelanguage.googleapis.com` directly via the CLI with round-robin rotation. Both error and success outputs are scrubbed of configured secrets. Media inputs you pass must be `files/<id>` URIs, YouTube URLs, data URIs or public `http(s)` URLs — never local paths.
  - The CLI binary itself is downloaded — only when you click **Install CLI** — from `github.com/google-gemini/gemini-api-cli` release `v0.8.0`, picking the asset for your platform/arch (`darwin`/`linux`/`win32` × `arm64`/`x64`), capped at 32 MiB while streaming, and verified against the release's SHA-256 values pinned in the package source. Checksums are never fetched at runtime.

## Tests

```sh
bun test test/
```
