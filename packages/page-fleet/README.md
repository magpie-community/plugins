# @magpie-community/page-fleet

**Fleet（设备同步）** — a Magpie sidebar page plugin and zero-dependency Bun + SQLite service for tracking multi-device AI client configuration sync and dual-source (local MCP Hub + optional remote model gateway) request statistics.

## Features

- **Devices × Agents board**: shows sync status (`In sync`, `Pending`, `Dry-run`, `Error`), applied vs desired config version, and 24h / 7d MCP and model call metrics per device and agent.
- **Sync History & Requests**: filterable audit table of CLI sync reports (`dry-run` / `apply` / per-target outcomes) and merged MCP + model request logs.
- **Companion CLI**: pairs with the cross-platform `magpie-fleet` CLI and `fleet-admin.sh` in [ClickPM/magpie-plugins](https://github.com/ClickPM/magpie-plugins) to atomically sync 9 AI coding clients (`claude`, `claude-desktop`, `cursor`, `zed`, `codex`, `pi`, `harness`, `antigravity`, `devin`) and roll back safely.

## Installation

```sh
magpie plugin add @magpie-community/page-fleet
```

By default the local service binds **only to `127.0.0.1:3431`** (configurable via `options.port`). To allow companion CLI devices on your LAN to pull desired config and post reports via `/api/v1/*` (authenticated with per-device Bearer tokens stored as SHA-256 hashes), explicitly enable `"listenLan": true` in plugin options.

## Security & Data Disclosure

- **Loopback by default**: listens on `127.0.0.1` unless `listenLan: true` is opted in. Even with `listenLan: true`, all UI (`/api/ui/*`), health (`/healthz`), static, and admin (`/api/admin/*`) routes strictly reject non-loopback peers and non-loopback `Host` headers (`403`, preventing DNS rebinding).
- **Per-start page token**: `index.html` embeds an in-memory 32-byte random token (`<meta name="magpie-page-token">`, `Cache-Control: no-store`, no `Access-Control-Allow-Origin`). Every `/api/ui/*` request requires `X-Page-Token` (`timingSafeEqual`); unauthenticated requests return `403` with no CORS headers.
- **Admin Unix socket**: device provisioning, bundle rotation, and revocation are exposed on an owner-only `0600` Unix socket at `<magpie-config-dir>/plugin-data/page-fleet/admin.sock`.
- **Storage & reads**: stores its SQLite database (`fleet.db`) and `admin.sock` under `<magpie-config-dir>/plugin-data/page-fleet/`. Reads local Magpie's `/v1/magpie/usage/requests?purpose=kind:mcp` only if you place an `admin=local` key in `magpie-admin-key` (`0600`), and reads an optional remote Magpie model ledger only if you provide `model-keys.json` (`0600`). Writes nothing to Magpie's config files directly.

## Standalone Repo & Tests

- Companion CLI, `fleet-admin.sh` & deployment templates: [ClickPM/magpie-plugins](https://github.com/ClickPM/magpie-plugins)
- Run tests: `bun test test/`
