English | [简体中文](README.zh-CN.md)

# magpie-keenable

[Keenable](https://keenable.ai) web search (`POST /v1/search`) and clean Markdown page reader (`POST /v1/fetch`) plugin for [Magpie](https://usemagpie.ai).

## Features

- **Search + Page Reader**: Implements both Magpie's search `execute` hook (`web_search`) and page `read` hook (`web_fetch` / **Read pages with**).
- **Keyless or Multi-Key**: Works out of the box with zero API keys via Keenable's public endpoints (`/v1/search/public`, `/v1/fetch/public`), or accepts one or more `keen_` keys from [app.keenable.ai](https://app.keenable.ai) for higher rate limits and Magpie native multi-key rotation/failover (`turns` or `order`).
- **Configurable Options**: Supports `mode` (`pro` / `realtime`), `maxChars`, `maxAgeHours`, and `title` (`X-Keenable-Title` for keyless requests).
- **Zero Dependencies**: Pure ES module using built-in `fetch`, with no build step or runtime dependencies.

## Install

- **One-click install**: [Install in Magpie](https://usemagpie.ai/p/github/proletarian1966/magpie-keenable)
- **CLI**:

```bash
magpie plugin add github:proletarian1966/magpie-keenable
```

## Quickstart

### Keyless mode (free public tier)

```bash
magpie search add keenable
magpie search move keenable 1
magpie settings set searchFirst api
```

### Single or multi-key mode

```bash
# Single key
magpie search add keenable "<your_key>"

# Multiple keys with round-robin rotation (turns) or priority (order)
magpie search add keenable "keen_a,keen_b" pick=turns
magpie search move keenable 1
magpie settings set searchFirst api
```

### Enable Keenable as Page Reader

In the Magpie UI, open **Settings → Search → Read pages with** and select **Keenable** (requires Keenable to be added and enabled in `magpie search`).

## Plugin Options

Configure via the Magpie UI (**Plugins → Keenable → Options**) or CLI:

```bash
magpie plugin options magpie-keenable '{"mode":"pro","maxChars":50000,"title":"Magpie"}'
```

| Option | Type | Default | Description |
|---|---|---|---|
| `mode` | `"pro" \| "realtime"` | `"pro"` | Search mode passed to Keenable `/v1/search` |
| `maxChars` | `integer` (`100..200000`) | `50000` | Maximum Markdown characters returned per page fetch |
| `maxAgeHours` | `number` (`>= 0`, optional) | unset | Sets `retrieval.max_age_hours` on fetch (`0` forces live fetch) |
| `title` | `string` | `"Magpie"` | `X-Keenable-Title` header sent for keyless `/public` requests |

## Hosted MCP Note

If you also want Keenable's hosted MCP tools (`search_web_pages`, `fetch_page_content`, `get_billing`) in Magpie's Library MCP Hub, register the remote endpoint directly:

```bash
# Authenticated
magpie library mcp add keenable "https://api.keenable.ai/mcp" "header=X-API-Key=<your_key>"

# Or keyless public tier
magpie library mcp add keenable "https://api.keenable.ai/mcp-public"
```

## License

[MIT](LICENSE)
