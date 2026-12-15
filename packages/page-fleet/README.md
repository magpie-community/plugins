# @magpie-community/page-fleet

**Fleet（设备同步）** — a Magpie sidebar page plugin and zero-dependency Bun + SQLite service for tracking multi-device AI client configuration sync and dual-source (local MCP Hub + optional remote model gateway) request statistics.

The package includes both halves of the feature:

- the **Fleet page and local service** under `src/` / `static/`;
- the cross-platform **`magpie-fleet` CLI** under `cli/`, which writes desired model and MCP configuration into nine AI coding clients in one rollback-able transaction.

## Features

- **Devices × Agents board**: sync status (`In sync`, `Pending`, `Dry-run`, `Error`), applied vs desired config version, and 24h / 7d MCP and model call metrics per device and agent.
- **Sync History & Requests**: filterable CLI sync reports and merged MCP + model request logs.
- **Bundled CLI**: atomically syncs `claude`, `claude-desktop`, `cursor`, `zed`, `codex`, `pi`, `dsh` (CLI target `harness`), `antigravity`, and `devin`, with backups and rollback.
- **MCP-only gateway keys**: each device/agent key sets `models: ["-"]` (no model access). By default its MCP allow-list is left empty so it reaches every Library MCP server through the hub; set `options.mcpServers` (or `FLEET_MCP_SERVERS` / per-device `mcpServers`) to restrict provisioned keys to specific Library servers or `<server>/<tool>` entries.

## Installation

```sh
magpie plugin add @magpie-community/page-fleet
```

By default the local service binds **only to `127.0.0.1:3431`** (configurable via `options.port`). The admin API is not exposed on TCP.

### LAN devices

`listenLan: true` is intentionally strict. It refuses to start unless all of the following are configured:

- `tlsCertFile` and `tlsKeyFile` — PEM certificate and key for the Fleet HTTPS listener;
- `fleetPublicUrl` — the non-loopback `https://` URL remote devices use to reach Fleet;
- `magpiePublicUrl` — the non-loopback `https://` URL remote devices use to reach the Magpie MCP Hub.

This prevents device tokens, per-agent MCP keys, and model gateway keys from being sent over plain HTTP.

```json
{
  "port": 3431,
  "listenLan": true,
  "fleetPublicUrl": "https://fleet.example:3431",
  "magpieLocalUrl": "http://127.0.0.1:3425",
  "magpiePublicUrl": "https://magpie.example:3425",
  "tlsCertFile": "/path/to/fleet.crt",
  "tlsKeyFile": "/path/to/fleet.key"
}
```

Environment equivalents: `FLEET_PORT`, `FLEET_LISTEN_LAN=1`, `FLEET_PUBLIC_URL`, `MAGPIE_LOCAL_URL`, `MAGPIE_PUBLIC_URL`, `FLEET_MCP_SERVERS`, `FLEET_TLS_CERT_FILE`, and `FLEET_TLS_KEY_FILE`.

## Security & Data Disclosure

- **Loopback by default**: UI, health, static, and CLI routes reject non-loopback peers unless `listenLan` is enabled. UI and static routes also validate the `Host` header to block DNS rebinding.
- **Per-start page token**: `index.html` embeds an in-memory 32-byte random token (`Cache-Control: no-store`, no `Access-Control-Allow-Origin`). Every `/api/ui/*` request requires `X-Page-Token`; CORS headers are emitted only after the token is verified.
- **Admin Unix socket only**: device provisioning, bundle rotation, and revocation are served **only** at the owner-only `0600` Unix socket `<magpie-config-dir>/plugin-data/page-fleet/admin.sock`. The TCP listener returns `404` for `/api/admin/*`. Admin mutations also reject browser `Origin` / `Sec-Fetch-*` headers, and device creation requires `Content-Type: application/json`.
- **Private storage**: the data directory is `0700`; `fleet.db`, WAL/SHM files, and the admin socket are `0600`. Device bearer tokens are stored only as SHA-256 hashes. Provisioned Magpie key secrets are stored in SQLite to serve desired state, so the database must remain private.
- **Scoped keys**: provisioned gateway keys always set Magpie's `models: ["-"]` (`NoModels`) sentinel so they cannot call LLM models. By default the key's MCP allow-list is left empty, meaning it reaches every MCP server in your Magpie Library through `/mcp/magpie/hub`; set `options.mcpServers` (comma-separated Library server names or `<server>/<tool>` entries), `FLEET_MCP_SERVERS`, or `mcpServers` on `POST /api/admin/devices` to restrict keys to specific Library servers/tools. Revocation deletes only key IDs recorded in `agent_keys`; it never sweeps user-created keys by name.
- **No secret config writes**: the service writes nothing directly to Magpie's own config files.

### Which credentials go where

| Credential | Used by | Destination |
|---|---|---|
| Magpie admin key (`magpie-admin-key`, `0600`) | Fleet service only | local `MAGPIE_LOCAL_URL` `/v1/magpie/admin/*` and `/v1/magpie/usage/requests?purpose=kind:mcp` |
| Remote `reader` token (`model-keys.json`, `0600`) | Fleet service only | `${base}/v1/magpie/usage/requests` on the configured poll interval (default 60s); never sent to devices |
| Per-device model key (`model-keys.json.devices.<device>`) | Remote device | `${base}/v1/models` for catalog reads, then `${base}/agent/{agent}/v1` for model calls |
| Per-device/agent MCP key (`agent_keys.secret`) | Remote device | `${magpiePublicUrl}/mcp/magpie/hub` (no model access via `models: ["-"]`; reaches every Library MCP server by default, or only the Library servers/tools listed in `mcpServers`) |
| Device bearer token | Remote CLI | Fleet `/api/v1/desired` and `/api/v1/reports` over loopback or TLS |

`model-keys.json` is optional. Without it, the model section is reported as unavailable and no model key is sent to devices.

## Bundled CLI

The CLI source, lockfile, and tests are part of this PR/package so the complete sync path can be reviewed and tested here.

```sh
cd cli
npm ci
npm run check
npm test

# On a device, validate and store the bundle produced by the admin socket:
node bin/magpie-fleet.mjs remote set --bundle ./laptop.json
node bin/magpie-fleet.mjs check
node bin/magpie-fleet.mjs sync
node bin/magpie-fleet.mjs status
node bin/magpie-fleet.mjs backups
node bin/magpie-fleet.mjs rollback latest
```

The CLI refuses non-loopback `http://` Fleet URLs; LAN bundles must use `https://`.

### Admin socket example

```sh
SOCK="$MAGPIE_CONFIG_DIR/plugin-data/page-fleet/admin.sock"
curl --unix-socket "$SOCK" http://localhost/api/admin/devices
curl --unix-socket "$SOCK" -H 'Content-Type: application/json' \
  -d '{"name":"laptop","agents":["claude","codex","pi"]}' \
  http://localhost/api/admin/devices
curl --unix-socket "$SOCK" -X POST \
  http://localhost/api/admin/devices/laptop/bundle
```

## Tests

```sh
# Page/service tests (also run by the repository root suite)
HOME=$(mktemp -d) bun test packages/page-fleet/test/fleet.test.ts

# Bundled CLI tests
cd packages/page-fleet/cli && npm ci && npm run check && npm test
```

The service tests cover TCP admin rejection, Unix-socket admin access, browser/header and content-type guards, revocation scope, database permissions, desired payloads, MCP key scoping, ephemeral-port bundle URLs, and LAN TLS startup validation.
