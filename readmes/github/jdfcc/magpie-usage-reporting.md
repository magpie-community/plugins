# magpie usage reporting

A magpie plugin that records model-request metadata and token counts for selected
providers and uploads them to a WellCode-compatible runtime usage collector.

## Install

```powershell
magpie plugin add github:jdfcc/magpie-usage-reporting
```

The plugin uses two magpie package capabilities:

- `magpie.attempts` receives metadata-only `attemptStart` and `attemptFinish`
  events from the gateway.
- `magpie.page.service` lets the plugin page talk to its own loopback-only HTTP
  service.

After installation, enable the plugin, open **Usage reporting** from the Plugins
page, configure the collector, and save.

## Configuration

The plugin stores its configuration in
`appdir.Config()/usage-reporting.json`.

| Field | Purpose |
| --- | --- |
| `enabled` | Records new selected-provider attempts and enables uploads. |
| `endpoint` | Absolute HTTP(S) origin of the collector; user information is not allowed. |
| `batchPath` | Path appended to `endpoint`; defaults to `/api/runtime/usage/batches`. |
| `runtimeId` | Sent as `x-code-runtime-id`. |
| `runtimeCredential` | Sent as `authorization: Bearer ...`; it is never returned by the page API. |
| `ownerBinding` | Stable local identity partition for this runtime. |
| `sourceId` | Optional stable usage source UUID. When empty, the plugin discovers or creates one locally. |
| `agentId` | Agent ID written to turn and model-request records; defaults to `wellcode`. |
| `connectionId` | Connection ID written to model-request records; defaults to `builtin`. |
| `providers` | Stable provider IDs to report, matched exactly. |

If `usage-reporting.json` does not exist yet, the plugin imports the old
`usage-reporting` row from `plugins.yml` when present.

If `usage-reporting.json` exists but cannot be read or parsed, the plugin keeps
the last valid snapshot when one exists. Before any valid snapshot, the status
API reports the configuration as unreadable, `/api/config` returns `503`, and
the page still shows a form so the configuration can be repaired. Saving over an
unreadable file first preserves a `.bak` copy.

The durable outbox and entity state live in
`appdir.Config()/usage-reporting.sqlite`. The outbox is bounded to 100 MiB or
100,000 records. Pending outbox rows are retained for seven days, terminal
entity state for 30 days.

## Privacy and upload boundary

The gateway emits only metadata through `magpie.attempts`: provider, model,
path, protocol, timing, conversation/turn identifiers, outcome, resolved model,
and token counts. The plugin never stores request or response bodies, cookies,
authorization headers, provider keys, or raw error text.

Uploads use only these request headers:

- `content-type: application/json`
- `x-code-runtime-id`
- `authorization: Bearer ...`

No separate authentication chain is introduced. Redirects are not followed,
uploads time out after 10 seconds, ordinary failures back off, and `401` or
`403` pauses uploads until the collector destination or owner binding changes.

## Local page service

The page and its API are served by the plugin's own HTTP service on
`127.0.0.1` (default port `3490`, or the plugin's `port` option). Requests are
accepted only for the loopback host and same-port loopback origins; responses
use a restrictive CSP with `sandbox allow-scripts`. An embedded sandboxed frame
can send `Origin: null`; that origin is accepted for this loopback-only page.

The page reads the plugin's SQLite store and uploader state directly through
that service. It does not read the gateway ledger, so only recorded
model-request data is shown.
