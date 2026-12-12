# @magpie-community/page-tools

**MCP Tools（MCP 工具箱）** — a local-first Magpie sidebar page plugin and zero-dependency Bun MCP sidecar exposing two loopback Streamable HTTP MCP servers with a bilingual (`en` / `zh`) control panel:

- **`/mcp/search` (`web-search`, 4 tools)**: 3-tier priority web search (`codex` Responses API → Perplexity `/search` API → local/remote Magpie keyless websearch), structured `perplexity_search`, keyless `web_fetch` (via Magpie), and `search_status`.
- **`/mcp/skills` (`skills`, 3 tools + SEP-2640)**: Serves MCP usage manuals (`SKILL.md` + supporting files) from `<dataDir>/skills` with hot reload via atomic symlink swaps and `.generation` watching.

Zero third-party binaries are downloaded or executed at runtime.

## Installation

```sh
magpie plugin add @magpie-community/page-tools
```

Once installed, Magpie starts the local service automatically on `127.0.0.1:3432` (configurable via plugin option `port`) and adds **MCP Tools / MCP 工具箱** to the sidebar.

To expose the MCP servers through Magpie's Library, register either or both loopback endpoints (`http://127.0.0.1:<port>/mcp/search`, `http://127.0.0.1:<port>/mcp/skills`) with `Authorization: Bearer <token>` using the generated token at `<magpie-config-dir>/plugin-data/page-tools/tools-mcp-token`.

## Plugin Options

- `port` (default `3432`): Loopback TCP port for the local control panel and MCP endpoints.
- `magpieLocalUrl` (default `http://127.0.0.1:3425`): Local Magpie base URL used when the `magpie` search tier or `web_fetch` calls Magpie's local `/mcp/magpie/web-search` endpoint.

## Security, Storage & Credential Destinations

- **Loopback only**: Binds strictly to `127.0.0.1` and verifies the `Host` header (`127.0.0.1`, `localhost`, `[::1]`) and bound port on every route to prevent DNS rebinding.
- **Per-start page token**: Every start generates an in-memory 32-byte random token embedded in `<meta name="magpie-page-token">` of `index.html` (`Cache-Control: no-store`, no `Access-Control-Allow-Origin`). All `/api/ui/*` requests require `X-Page-Token` (verified via `timingSafeEqual`) and `Content-Type: application/json` for mutations; unauthenticated requests return `403` with no CORS headers.
- **MCP authentication**: `/mcp/search` and `/mcp/skills` require a loopback peer IP plus the 32-byte random Bearer token stored at mode `0600`.
- **Storage**: All data lives strictly under `<magpie-config-dir>/plugin-data/page-tools/` (`0700`):
  - `config.json` (`0600`): Plaintext search configuration and any API keys you explicitly enter (Codex gateway key, Perplexity API key).
  - `tools-mcp-token` (`0600`): Generated Bearer token for local MCP clients.
  - `model-keys.json` (optional, read-only): Optional gateway base/key file inherited by the Codex tier or remote Magpie fallback.
  - `skills/` (read-only): Directory scanned by `/mcp/skills`.
  - Never reads or writes Magpie's own config files, and always honors Magpie's `input.directory` (`configDir`).
- **Remote hosts & credentials**: Outbound requests occur only when you call a search/fetch tool or click Test in the panel:
  - `codex` tier sends your configured `search.codex.apiKey` (or `model-keys.json` key) as `Authorization: Bearer` to `${base}/v1/responses`.
  - `perplexity` tier sends `search.perplexity.apiKey` (or `PERPLEXITY_API_KEY`) as `Authorization: Bearer` to `${search.perplexity.baseUrl}/search` (`https://api.perplexity.ai/search` by default).
  - `magpie` tier / `web_fetch` calls `${magpieLocalUrl}/mcp/magpie/web-search` with no API key; only if you explicitly enable `useRemoteFallback` does it send the `model-keys.json` key to `${remoteBase}/mcp/magpie/web-search`.

## Tests

```sh
bun test test/
```
