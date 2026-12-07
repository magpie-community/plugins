# magpie-retry

Configurable gateway retry policy plugin for [magpie](https://github.com/yetone/magpie).

`magpie-retry` runs inside magpie's embedded `moejs` gateway middleware runtime (`onRetry`, filtered `onEvent`, and `onResponse`) with zero Bun host overhead, and ships both JSON configuration (`plugins.json`) and a built-in visual configuration UI (a sidebar **Retry Policy** page plus a compact **Settings → Plugins** panel).

> **Requirement:** Requires a build of `magpie` with the `onRetry` gateway middleware hook (see [`PR_GUIDE.md`](./PR_GUIDE.md) for the `./magpie` patch and upstream submission instructions).

---

## Features

- **All 4 retry layers independently controllable**:
  - **Layer 1 (`same`)**: Same-candidate transient retries.
  - **Layer 2 (`replan`)**: Multi-candidate / patience replan rounds (can also disable magpie's default 60s `singlePatience` on single providers).
  - **Layer 3 (`failover`)**: Multi-candidate failover priority — `failover-first`, `retry-first` (retry in-place N times before failing over), or `abort`, plus optional cooldown/rest control (`restFailed`).
  - **Layer 4 (`network` & `codex`)**: Connection/transport errors (`status: 0`, reset, EOF, timeout) and Codex's dedicated `/responses` backend.
- **Error matching & semantic safety**:
  - Match exact HTTP status codes (`429`, `524`, `529`, …), ranges (`500-504`), classes (`5xx`), or `"magpie"` to defer to magpie's built-in status matching.
  - Preserves magpie's built-in non-transient semantic exclusions by default (`ignoreSemanticChecks: false`: permanent auth, invalid request, quota exhausted, account switch, explicit non-retryable). Set `ignoreSemanticChecks: true` to force matching purely by status code.
- **Incremental overrides**:
  - One global base configuration plus incremental overrides via `byProvider`, `byModel`, and `byStatus` (supporting exact keys, globs like `claude-opus-*` / `open*`, status classes `5xx`, and provider/model-scoped nested `byStatus`).
- **Backoff, jitter, `Retry-After`, and total wait budget**:
  - 5 backoff strategies: `fixed`, `linear`, `exponential`, `capped-exponential`, `random`.
  - 4 jitter modes: `none`, `full`, `equal`, `ratio` (`±jitterRatio`).
  - Upstream `Retry-After` / `Retry-After-Ms` header handling: `respect` (default) | `max` | `min` | `ignore`, with `maxMs` cap and `clamp` vs `abort` behavior.
  - Per-request cumulative wait budget (`maxTotalWaitMs`) with `abort` or `clamp` behavior.
- **Streaming safety & outgoing error remapping (`statusMap`, `errorTypeMap`, `streamErrorMap`)**:
  - Never retries once response body bytes have started streaming to the client (`streamStarted`).
  - Rewrites outgoing final HTTP error status codes (`statusMap`) and JSON `error.type` (`errorTypeMap`) before headers are sent — for example remapping `429` / `5xx` / `network` to `503` + `api_error` so clients like Claude Code get full HTTP retries instead of hitting `429` rate-limit blockers or `529` retry caps (magpie also aligns JSON bodies, wraps non-JSON upstream HTML error pages, and scrubs retry-blocking headers like `X-Should-Retry` and `anthropic-ratelimit-unified-*` whenever a remap fires, while keeping original errors in internal logs).
  - Rewrites mid-stream SSE error events (`event: error`, `event: response.failed`) and post-keepalive SSE errors via `streamErrorMap` (for example `*` → `overloaded_error` so Claude Code retries mid-stream errors instead of aborting), using `export const events = ["error", "response.failed"]` so normal streaming chunks incur zero JS overhead. By default (`streamErrorSkipNonTransient: true`), wildcard `*` skips context-length overflow, authentication, and billing errors.
- **Visual UI + JSON options**:
  - Sidebar page (`Retry Policy` / `重试策略`) with live backoff curve preview, all 4 layer cards, incremental override editors (with provider autocomplete via `providers:list`), **Error Remap** tab (including a one-click **Claude Code Streaming Retry Preset**), and synchronized JSON view.
  - Compact Settings → Plugins panel for quick toggles.

---

## Installation

### Local path (development / self-built magpie)

Install directly from your local directory:

```sh
magpie plugin add /path/to/magpie-retry
```

Or add it directly to magpie's `plugins.json` (`~/.config/magpie/plugins.json` or `$XDG_CONFIG_HOME/magpie/plugins.json`):

```json
{
  "plugins": [
    {
      "spec": "/path/to/magpie-retry",
      "options": {
        "enabled": true,
        "retryStatuses": [408, 429, 500, 502, 503, 504, 520, 521, 522, 524, 529],
        "maxRetries": 3,
        "maxTotalWaitMs": 30000,
        "backoff": {
          "strategy": "capped-exponential",
          "baseMs": 500,
          "factor": 2,
          "maxMs": 10000,
          "jitter": "full"
        },
        "byStatus": {
          "429": { "maxRetries": 5 },
          "524": { "maxRetries": 2 }
        },
        "statusMap": {
          "524": 429
        }
      }
    }
  ]
}
```

Changes to `plugins.json` or saved through the visual UI hot-reload automatically within 1 second without restarting magpie.

---

## Configuration Reference

All fields are optional; omitted fields inherit defaults.

### Top-level options

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | Master switch. When `false`, returns `undefined` on every layer (100% vanilla magpie). |
| `retryStatuses` | `(number \| string)[] \| "magpie"` | `[408, 429, 500, 502, 503, 504, 520, 521, 522, 524, 529]` | HTTP status codes to retry. Supports numbers (`429`), ranges (`"500-504"`), classes (`"5xx"`), or `"magpie"` to defer to magpie's built-in status list. |
| `retryNetworkErrors` | `boolean` | `true` | Retry connection/transport failures (`status: 0`, reset, EOF, timeout). |
| `ignoreSemanticChecks` | `boolean` | `false` | When `false`, respects magpie's non-transient semantic flags (`protected`, `refused`, `turnedAway`, `signInLost`, `quota`, `credit`, `walled`, `restricted`, `overflow`). Set `true` to retry purely by status code. |
| `maxRetries` | `number` | `3` | Maximum in-place retries per candidate/layer. |
| `maxTotalWaitMs` | `number` | `30000` | Cumulative wait cap across all retries for one request (`0` = unlimited). |
| `budgetOverCap` | `"abort" \| "clamp"` | `"abort"` | Behavior when the next planned wait would exceed `maxTotalWaitMs`. |
| `backoff` | `object` | see below | Wait calculation strategy and jitter settings. |
| `retryAfter` | `object` | see below | Upstream `Retry-After` / `Retry-After-Ms` header policy. |
| `layers` | `object` | see below | Per-layer overrides for `same`, `replan`, `failover`, `network`, `codex`. |
| `statusMap` | `Record<string, number>` | `{}` | Outgoing final HTTP error status remap (`400`–`599`), e.g. `{"429": 503, "5xx": 503, "network": 503}`. |
| `errorTypeMap` | `Record<string, string>` | `{}` | Outgoing final HTTP JSON `error.type` remap keyed by original status (`"429"`, `"5xx"`, `"524"`, `"network"`), e.g. `{"429": "api_error", "5xx": "api_error"}`. Supports `mapErrorType` inside `byStatus` rules too. |
| `streamErrorMap` | `Record<string, string>` | `{}` | SSE mid-stream (`event: error` / `event: response.failed`) & post-keepalive error `type`/`code` remap, keyed by original error type or `"*"`, e.g. `{"*": "overloaded_error"}`. |
| `streamErrorSkipNonTransient` | `boolean` | `true` | When `true`, wildcard `"*"` in `streamErrorMap` skips non-transient errors (context-length overflow, authentication, billing/credit, permission, bad request) so they fail fast instead of looping. |
| `byStatus` | `Record<string, Rule>` | `{}` | Incremental overrides keyed by status (`"429"`, `"524"`, `"5xx"`, `"500-504"`, `"network"`). |
| `byProvider` | `Record<string, Rule>` | `{}` | Incremental overrides keyed by provider id, name, account kind, origin, or glob (`"open*"`). |
| `byModel` | `Record<string, Rule>` | `{}` | Incremental overrides keyed by model id or glob (`"claude-opus-*"`, `"openai/gpt-5*"`). |

### `backoff`

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `strategy` | `"fixed" \| "linear" \| "exponential" \| "capped-exponential" \| "random"` | `"capped-exponential"` | Wait curve strategy. |
| `baseMs` | `number` | `500` | Base delay in ms (`fixed`, `linear`, `exponential`, `capped-exponential`). |
| `stepMs` | `number` | `500` | Step increment per retry for `linear`. |
| `factor` | `number` | `2` | Exponential growth factor (`>= 1`). |
| `minMs` | `number` | `200` | Lower bound for `random`. |
| `maxMs` | `number` | `10000` | Upper bound for `capped-exponential`, `linear`, and `random`. |
| `jitter` | `"none" \| "full" \| "equal" \| "ratio"` | `"full"` | `full`: `[0, wait]`, `equal`: `[wait/2, wait]`, `ratio`: `wait * (1 ± jitterRatio)`. |
| `jitterRatio` | `number` | `0.25` | Symmetric ratio (`0`–`1`) used when `jitter === "ratio"`. |

### `retryAfter`

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `policy` | `"respect" \| "max" \| "min" \| "ignore"` | `"respect"` | How to reconcile computed backoff with upstream `Retry-After` / `Retry-After-Ms`. |
| `maxMs` | `number` | `60000` | Maximum single wait honored from `Retry-After` (`0` = no plugin cap; Go enforces a 10m hard ceiling). |
| `overCap` | `"clamp" \| "abort"` | `"clamp"` | When upstream `Retry-After` exceeds `maxMs`, clamp to `maxMs` or stop retrying immediately. |

### `layers`

Each layer supports `enabled` (`boolean`) and `mode` (`"custom" | "magpie"`), plus any standard rule fields (`maxRetries`, `backoff`, `retryAfter`, `maxTotalWaitMs`, `ignoreSemanticChecks`, `retryStatuses`).

- **`layers.same`**: Same-candidate transient retries (`mode: "custom"` by default).
- **`layers.replan`**: Multi-candidate / patience replan rounds (`mode: "magpie"`, `maxRounds: 2` by default). Set `enabled: false` to disable replan rounds (including magpie's 60s `singlePatience` on single providers). Setting `maxRounds` or `backoff` without `mode: "magpie"` automatically activates `"custom"` mode.
- **`layers.failover`**:
  - `priority`: `"failover-first"` (default) | `"retry-first"` | `"abort"`.
  - `retriesBeforeFailover`: in-place retries before moving to the next candidate (in `"retry-first"` mode, `0` defaults to `maxRetries`).
  - `restFailed`: `"magpie"` (default) | `true` | `false` — controls whether the failed candidate is put into cooldown/rest.
- **`layers.network`**: Connection/transport errors (`status: 0`, `semantic.network: true`).
- **`layers.codex`**: Codex's dedicated `/responses` backend.

### Incremental Override Merge Order

For each retry decision, options merge incrementally from lowest to highest precedence (only explicitly specified fields override):

1. Built-in defaults
2. Global top-level options
3. `layers.<currentLayer>`
4. Matching `byProvider` entries (wildcards first, exact match last; plus any nested `layers.<currentLayer>`)
5. Matching `byModel` entries (wildcards first, exact match last; plus any nested `layers.<currentLayer>`)
6. Matching top-level `byStatus` entries (classes/ranges first, exact status last)
7. Matching `byStatus` nested inside matched `byProvider` / `byModel` entries

> Tip: Adding an exact `byStatus` entry with `maxRetries > 0` (e.g. `byStatus["524"] = { maxRetries: 2 }`) automatically enables retrying that status even if it is omitted from global `retryStatuses`. Set `retry: false` or `maxRetries: 0` to explicitly disable retrying a status.

---

## Example Scenarios

### 1. Claude Code Streaming Resilience (recommended)

Map final pre-stream transient errors (`429`, `5xx`, `network`) to HTTP `503` + `api_error` (giving Claude Code full HTTP retry budget without hitting `429` header/billing blocks or the 3-attempt `529` cap) and rewrite mid-stream / post-keepalive SSE errors to `overloaded_error` (the only SSE `error.type` Claude Code directly retries in-stream across all phases while skipping permanent auth/billing/context-overflow errors):

```json
{
  "enabled": true,
  "maxRetries": 5,
  "maxTotalWaitMs": 120000,
  "backoff": {
    "strategy": "capped-exponential",
    "baseMs": 500,
    "factor": 2,
    "maxMs": 10000,
    "jitter": "full"
  },
  "statusMap": {
    "429": 503,
    "5xx": 503,
    "network": 503
  },
  "errorTypeMap": {
    "429": "api_error",
    "5xx": "api_error",
    "network": "api_error"
  },
  "streamErrorMap": {
    "*": "overloaded_error"
  },
  "streamErrorSkipNonTransient": true
}
```

### 2. Cloudflare 524: retry twice quickly, then return `429` so the client retries

```json
{
  "enabled": true,
  "maxRetries": 3,
  "backoff": {
    "strategy": "capped-exponential",
    "baseMs": 500,
    "factor": 2,
    "maxMs": 8000,
    "jitter": "equal"
  },
  "layers": {
    "replan": { "enabled": false }
  },
  "byStatus": {
    "429": { "maxRetries": 5 },
    "524": { "maxRetries": 2, "backoff": { "strategy": "fixed", "baseMs": 1000, "jitter": "none" } }
  },
  "statusMap": {
    "524": 429,
    "529": 429
  }
}
```

### 3. Retry primary provider once before failing over to backup without resting it

```json
{
  "enabled": true,
  "layers": {
    "failover": {
      "enabled": true,
      "priority": "retry-first",
      "retriesBeforeFailover": 1,
      "restFailed": false
    }
  }
}
```

### 4. Disable all magpie retries and only remap `524` → `429` for downstream clients

```json
{
  "enabled": true,
  "layers": {
    "same": { "enabled": false },
    "replan": { "enabled": false },
    "network": { "enabled": false },
    "codex": { "enabled": false }
  },
  "statusMap": {
    "524": 429
  }
}
```

---

## Development & Testing

Run the plugin unit tests with Node.js (zero dependencies):

```sh
npm test
```

## License

MIT
