# @magpie-community/page-tools

**MCP Tools（MCP 工具箱）** — a local-first Magpie sidebar page plugin and zero-dependency Bun MCP sidecar exposing three loopback Streamable HTTP MCP servers with a bilingual (`en` / `zh`) control panel:

- **`/mcp/search` (`web-search`, 4 tools)**: 3-tier priority web search (`codex` Responses API → Perplexity `/search` API → local/remote Magpie keyless websearch), structured `perplexity_search`, keyless `web_fetch` (via Magpie), and `search_status`.
- **`/mcp/skills` (`skills`, 3 tools + SEP-2640)**: Serves MCP usage manuals (`SKILL.md` + supporting files) from `<dataDir>/skills` with hot reload via atomic symlink swaps and `.generation` watching.
- **`/mcp/image` (`image-gen`, 3 tools)**: `generate_image` / `edit_image` / `image_status` through the image models enabled in the **local Magpie gateway** — the panel lists the live models (from `GET /v1/models?kind=image`) as segmented radio buttons and saves your default. Results return inline image content plus signed `/files/*` download links.
## Installation

```sh
magpie plugin add @magpie-community/page-tools
```

Once installed, Magpie starts the local service automatically on `127.0.0.1:3432` (configurable via plugin option `port`) and adds **MCP Tools / MCP 工具箱** to the sidebar.

To expose the MCP servers through Magpie's Library, register the loopback endpoints (`http://127.0.0.1:<port>/mcp/search`, `/mcp/skills`, `/mcp/image`) with `Authorization: Bearer <token>` using the generated token at `<magpie-config-dir>/plugin-data/page-tools/tools-mcp-token`.

## Plugin Options

- `port` (default `3432`): Loopback TCP port for the local control panel and MCP endpoints.
- `magpieLocalUrl` (default `http://127.0.0.1:3425`): Local Magpie base URL used for the `magpie` search tier, `web_fetch`, image model listing and image generation/edits.
- `publicUrl` (optional, empty by default): Public `http(s)` base URL used **only** to build `/files/*` download links (e.g. `https://api.example.com/page-tools` when a reverse proxy forwards those paths). Empty means `http://127.0.0.1:<actual bound port>`.

## Security, Storage & Credential Destinations

- **Loopback only**: Binds strictly to `127.0.0.1` and verifies the `Host` header (`127.0.0.1`, `localhost`, `[::1]`) and bound port on every route to prevent DNS rebinding.
- **Per-start page token**: Every start generates an in-memory 32-byte random token embedded in `<meta name="magpie-page-token">` of `index.html` (`Cache-Control: no-store`, no `Access-Control-Allow-Origin`). All `/api/ui/*` requests require `X-Page-Token` (verified via `timingSafeEqual`) and `Content-Type: application/json` for mutations; unauthenticated requests return `403` with no CORS headers.
- **MCP authentication**: All `/mcp/*` endpoints require a loopback peer IP plus the 32-byte random Bearer token stored at mode `0600`.
- **Signed media files**: `/files/*` links are HMAC-SHA256 signed with a random per-install secret, expire after 1 hour, and are capped at 256 MiB on disk with eviction. Signature, expiry and `Host` are verified on every download.
- **SSRF guard**: Every outbound fetch of a model-supplied URL (image reference inputs, image result URLs, gemini-api media inputs) resolves DNS and rejects private/loopback/link-local addresses — including IPv4-mapped IPv6 forms and redirect chains re-checked per hop. The single exception is the `magpieLocalUrl` origin itself, which is loopback by design.
- **Storage**: All data lives strictly under `<magpie-config-dir>/plugin-data/page-tools/` (`0700`):
  - `config.json` (`0600`): Plaintext configuration and any API keys you explicitly enter (Codex gateway key, Perplexity API key, optional image gateway key).
  - `tools-mcp-token` (`0600`): Generated Bearer token for local MCP clients.
  - `media-secret` (`0600`) + `files/`: HMAC key and stored media.
  - `model-keys.json` (optional, read-only): Optional gateway base/key file inherited by the Codex tier or remote Magpie fallback.
  - `skills/` (read-only): Directory scanned by `/mcp/skills`.
  - Magpie's own config files are never written; the service always honors Magpie's `input.directory` (`configDir`).
- **Remote hosts & credentials**: Outbound requests occur only when you call a tool or click Test/Install in the panel:
  - `codex` search tier sends your configured `search.codex.apiKey` (or `model-keys.json` key) as `Authorization: Bearer` to `${base}/v1/responses`.
  - `perplexity` tier sends `search.perplexity.apiKey` (or `PERPLEXITY_API_KEY`) as `Authorization: Bearer` to `${search.perplexity.baseUrl}/search` (`https://api.perplexity.ai/search` by default).
  - `magpie` search tier / `web_fetch` send the search query or fetch URL to Magpie's local `/mcp/magpie/web-search` at `magpieLocalUrl` with no API key; only if you explicitly enable `useRemoteFallback` does it send the `model-keys.json` key to `${remoteBase}/mcp/magpie/web-search`.
  - `image-gen` sends prompts, sizes and reference images to `${magpieLocalUrl}/v1/images/generations` (or `/v1/images/edits`). The optional `image.apiKey` gateway key is sent as `Authorization: Bearer` **only** to the `magpieLocalUrl` origin — never to result-URL hosts, which are fetched keyless through the SSRF guard.

## Tests

```sh
bun test test/
```
