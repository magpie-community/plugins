# magpie-middleware-error-normalize

English | [简体中文](README.zh-CN.md)

Pure-JavaScript gateway middleware for [Magpie](https://github.com/yetone/magpie) that normalizes and sanitizes upstream error responses and SSE error events into consistent English errors across OpenAI (`chat`, `responses`), Anthropic (`anthropic`), and Gemini (`gemini`) protocols.

It runs in-process on Magpie's built-in `moejs` engine with zero runtime dependencies and does not start the Bun plugin host.

## What It Does

- Replaces raw upstream error text (including non-English risk-control notices, vendor prefixes, internal error codes, proxy pool details, account identifiers, and quota window metadata) with standardized English error messages.
- Adapts output structure to the client's protocol, matching Magpie's `writeErrorAs` and SSE error schemas:
  - **OpenAI (`chat` / `responses` / default)**: `{ "error": { "message": "...", "type": "...", "code": "...", "param": null } }` (matches `writeErrorAs`, which always emits `"param"`).
  - **Anthropic (`anthropic`)**: `{ "type": "error", "error": { "type": "...", "message": "..." } }`.
  - **Gemini (`gemini`)**: `{ "error": { "code": <http_status>, "message": "...", "status": "<google.rpc.Code>" } }`.
- Handles streaming SSE error events (`event: error`, `event: response.failed`, `event: response.incomplete` when an `error` field is present, and unnamed `data: {"error": ...}` chunks for OpenAI Chat and Gemini) while leaving normal streaming chunks untouched via an `events` allowlist and an O(1) fast guard.
- Preserves client-critical context-length signals (`context_length_exceeded` for OpenAI; `"prompt is too long: ..."` for Anthropic when `preserveContextLengthPhrase` is enabled) so downstream agents can still trigger compaction automatically.
- Safely extracts and re-formats reset times for `quota` / `rate_limit` / HTTP `429` errors into clean English messages (`preserveResetTime`, enabled by default) without echoing any raw upstream text, and optionally emits Codex-native structured reset fields (`codexResetFields: "codex-only"`, off by default).

## Installation

### From GitHub (Recommended)

Install directly via the Magpie CLI:

```sh
magpie plugin add github:congqiu/magpie-error-normalize
```

You can also open the one-click Magpie plugin detail link in your browser to launch the Magpie plugin detail dialog and confirm installation:

- [https://usemagpie.ai/p/github/congqiu/magpie-error-normalize](https://usemagpie.ai/p/github/congqiu/magpie-error-normalize)

Alternatively, search for this plugin in the Magpie UI under **Plugins → Discover → Unofficial, on GitHub**.

### Local Folder (Development / Local Checkout)

Install from a local clone or directory:

```sh
magpie plugin add /path/to/magpie-error-normalize
```

### Plugin Name Reference for `magpie plugin options`

- **Installed from GitHub**: pass the package name `magpie-middleware-error-normalize` (or the install spec `github:congqiu/magpie-error-normalize`) to `magpie plugin options`.
- **Installed from a local path**: Magpie identifies the plugin by its **local directory name** (for example, `magpie-error-normalize`, or the full path used during installation) rather than the `"name"` field in `package.json`.

## Configuration

Configure options via `magpie plugin options`. The examples below use the package name `magpie-middleware-error-normalize` for GitHub installs (if you installed from a local folder, substitute your local directory name, e.g. `magpie-error-normalize`).

Common shortcut to enable Codex-native structured reset fields (keeping default values for all other options):

```sh
magpie plugin options magpie-middleware-error-normalize '{"codexResetFields":"codex-only"}'
```

Full configuration example:

```sh
magpie plugin options magpie-middleware-error-normalize '{
  "enabled": true,
  "preserveContextLengthPhrase": true,
  "stripExtraFields": true,
  "preserveResetTime": true,
  "codexResetFields": "off",
  "messages": {
    "quota": "Account quota exhausted. Please try again later.",
    "429": "Too many requests. Please retry shortly."
  },
  "rules": [
    {
      "pattern": "maintenance\\s+window",
      "status": [502, 503],
      "category": "overloaded",
      "message": "Upstream service is undergoing maintenance. Please retry later.",
      "type": "server_error",
      "code": "service_overloaded"
    }
  ],
  "passthroughPatterns": []
}'
```

### Hot Reload & Web UI

- **Automatic hot reload**: After running `magpie plugin options`, the Magpie gateway automatically reloads `plugins.json` within about 1 second and applies the updated configuration to the next request (no gateway restart required).
- **Web UI refresh & direct editing**: If you already have the Magpie Web UI Plugins page open in a browser, refresh the page to view the latest saved configuration (before refreshing, it may still display a previous snapshot or package example). You can also edit the JSON directly in the configuration box on the Web UI Plugins page and click **Save** to write straight to the running Magpie service's configuration.

### Options Reference

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | Set to `false` to bypass normalization completely (`onResponse` and `onEvent` return `undefined`). |
| `preserveContextLengthPhrase` | `boolean` | `true` | When `true`, Anthropic `context_length` errors include the `"prompt is too long: "` prefix so clients recognize context overflow. |
| `stripExtraFields` | `boolean` | `true` | When `true`, emits only protocol-standard error fields. When `false`, uses a strict allowlist to preserve only validated benign structural metadata (opaque IDs such as `request_id`/`trace_id`/`correlation_id`/`trace_tag`, numeric `sequence_number`/`created`/`created_at`, and validated `model` names) while discarding all arbitrary upstream keys, nested `error`/`errors`, `status`, `details`, `metadata`, `resets_*`, upstream `param`, `output`, `reasoning`, and prototype-pollution keys (`__proto__`/`constructor`/`prototype`). |
| `preserveResetTime` | `boolean` | `true` | For `quota` or `rate_limit` errors, safely extracts a valid future reset timestamp or duration and re-formats it into `error.message` (e.g. `"Quota exceeded. Try again after 2026-12-29T06:08:00+08:00 (in 4h 30m)."`). Never echoes raw upstream text; never changes `type`/`code`/`status`; does not modify explicit `rules[].message` overrides. Operates independently of `codexResetFields`. |
| `codexResetFields` | `"off" \| "codex-only"` | `"off"` | Optional Codex-only structured reset fields. Invalid values fall back to `"off"`. Operates independently of `preserveResetTime`: when set to `"codex-only"` and all strict Codex conditions match, injects `type: "usage_limit_reached"`, `resets_at`, and `resets_in_seconds` on OpenAI Responses error payloads even if `preserveResetTime` is `false`. |
| `messages` | `Record<string, string>` | `{}` | Overrides default English messages by category name (e.g. `"quota"`, `"rate_limit"`) or string HTTP status code (e.g. `"429"`). More specific category keys take precedence over status code keys. When `preserveResetTime` is `true` and a valid reset time is extracted on `quota`/`rate_limit`/429, the formatted reset hint is appended after the custom message. |
| `rules` | `Array<Rule>` | `[]` | Custom regex rules evaluated before default classification. Each rule supports `{ pattern, flags?, status?, category?, message, type?, code? }`, where `flags` defaults to `"i"`, supports conservative stateless flags `i`/`m`/`s`/`u` (`g` is accepted and normalized to stateless; unsupported flags such as `d`/`v`/`y` skip the rule safely), and `status` accepts a number or number array. Whitespace-only messages, overly long patterns (>512 chars), direct nested-quantifier patterns, and invalid regexes are silently skipped. Matched `rules[].message` is used verbatim without appending reset hints. |
| `passthroughPatterns` | `string[]` | `[]` | Case-insensitive regex allowlist. If any valid pattern matches extracted error text, the original payload is returned unmodified (`undefined`). Invalid, overly long (>512 chars), or direct nested-quantifier regex entries are silently skipped. |

## Reset Time Extraction & Codex Reset Fields

### Layer 1: `preserveResetTime` (All Protocols, Default `true`)

Only runs when the resolved category is `quota` or `rate_limit` (relayed HTTP `429` errors classified as `context_length` are never annotated with reset hints). Extraction priority:

1. **Structured fields**: `resets_at` first (strict 10-digit Unix seconds with optional decimal fraction, 13-digit Unix milliseconds, or strict ISO-8601; ambiguous 11–12 digit numbers are rejected), falling back to `resets_in_seconds` when `resets_at` is absent, invalid, expired, or out-of-window—checked in order on `response.error`, `error`, and top-level payload. Absolute `resets_at` takes precedence over relative `resets_in_seconds` because it is immune to proxy transit delay and preserves ISO-8601 timezone offsets. Next, checks Gemini `details[]` (`retryDelay`, `quotaResetDelay`, `quotaResetTimeStamp` directly on each detail object or under `details[i].metadata`, while still stripping `details` from the output).
2. **Plain-text reset hints** (parsed internally into numeric timestamps via bounded 5-match scanning and re-formatted from scratch; raw text is never echoed), evaluated in strict priority order:
   1. Date + clock with timezone: `not asked again before Mon DD HH:MM UTC±H`, `until Mon DD HH:MM UTC±H` (optional year, abbreviated/full English month names).
   2. Time-only clock with timezone: `not asked again before HH:MM UTC±H`, `until HH:MM UTC±H`.
   3. Context-prefixed ISO-8601 timestamps (e.g. `resets at ...`, `not asked again before ...`; excludes non-reset phrases like `valid until <ISO>`).
   4. Explicit relative countdowns (both spaced and compact compound forms): `resets in 4h 30m`, `resets in 2h30m`, `resets in 1d2h15m10s`, `reset after 120s`, `try again in 15 minutes`, `retry after 45 seconds`, `available again in 2 hours`. Malformed trailing fragments (`1h30`, `1h30ms`, `1h30m2sfoo`), duplicate chained units (`10s, 20s`), and ambiguous alternatives (`5 seconds or 10 minutes`) are conservatively rejected.
   5. Bare future ISO-8601 timestamps (fallback only when no clock, context ISO, or relative countdown matched).
   - **Strict timezone offset grammar**: only accepts `UTC`/`GMT` or exact `±H`, `±HH`, `±H:MM`, `±HH:MM`, `±HHMM` with `hours <= 14`, `minutes <= 59`, and total offset `<= 14:00`, cleanly decoupled from English/Chinese sentence punctuation (`.`, `!`, `?`, `。`, `）`) and non-ASCII suffixes (e.g. `UTC+8后重试`) while rejecting malformed/glued tokens such as `UTC+100`, `UTC+8:5`, `UTC+8.5`, `UTC+530`, `UTC+08:300`, `UTC+12:00abc`, or `UTCabc`.

**Conservative rollover, rounding & validation rules**:
- Invalid calendar dates (such as `Feb 30`) are rejected via strict date readback validation.
- Remaining duration must be strictly positive (`> 0s`) and within 366 days; expired, zero, negative, or implausibly distant values are silently ignored and fall back to the standard English message.
- **Rounding consistency**: When converting an absolute target timestamp `targetMs`, `resets_at` is rounded up first (`Math.ceil(targetMs / 1000)`), and `resets_in_seconds` is computed against that exact whole second (`Math.ceil((resetsAtSec * 1000 - nowMs) / 1000)`), preventing 1-second drift between the displayed ISO timestamp and remaining duration.
- **Midnight rollover guard (time-only `HH:MM`)**: If the parsed today timestamp is in the past, it rolls forward by `+24h` **only** when the resulting wait is `<= 12 hours` (e.g. `23:30` -> `until 00:15` = `+45m`, or `22:00` -> `until 06:08` = `+8h 8m`). Any time-only clock expired within the last 12 hours (including same-minute truncation like `15:20:30` vs `15:20`, or stale clocks 10 minutes or 4 hours earlier like `20:00` vs `19:50` / `16:00`) is treated as expired and silently ignored.
- **Year-rollover guard (`Mon DD HH:MM` without year)**: Evaluates `year - 1`, `year`, and `year + 1` together. If the most recent past occurrence expired within 24 hours (including `Dec 31 23:59` observed on `Jan 1 00:10`), it is treated as expired and never wrapped `+365d`. Otherwise the earliest future candidate is accepted only if within 180 days (so stale dates such as `Dec 31` observed on `Jan 5` are rejected rather than wrapped `+360d`, while `Dec 31` -> `Jan 01` and upcoming leap-year `Feb 29` work cleanly).

### Layer 2: `codexResetFields` (Strict Isolation, Default `"off"`)

`preserveResetTime` (message text formatting) and `codexResetFields` (structured Codex fields) are **independent**: turning `preserveResetTime: false` with `codexResetFields: "codex-only"` keeps the standard English message while still emitting the structured Codex fields when all 4 conditions below hold. Similarly, when a custom `rules[].message` matches a `quota` error with `codexResetFields: "codex-only"`, `rules[].message` stays verbatim (no text suffix appended) while structured Codex fields are still emitted when all 4 conditions hold.

Structured Codex fields are emitted **only when all 4 conditions hold simultaneously**:

| Condition | Requirement |
| --- | --- |
| Option enabled | `options.codexResetFields === "codex-only"` |
| Client identity | `(ctx.caller.agent \|\| ctx.agent)` trimmed & lowercased equals `"codex"` |
| Protocol | `ctx.protocol === "responses"` explicitly (never triggers on `chat`, `anthropic`, `gemini`, or omitted protocol) |
| Error & valid reset time | Category is `quota`, or category is `rate_limit` with HTTP status `429` (non-429 SSE `rate_limit` events without numeric `429` and relayed HTTP `429` classified as `context_length` are excluded), **and** a valid future reset time was extracted (`resets_at > 0` integer Unix seconds, `resets_in_seconds > 0` integer seconds) |

When all 4 conditions hold:
- **Responses non-streaming `onResponse`**, **nested SSE `event: error`**, **SSE `event: response.failed`**, and **error-bearing SSE `event: response.incomplete`** (whether the error object is on `response.error` or top-level `error`): sets `type = "usage_limit_reached"`, `resets_at = <unix_seconds>`, and `resets_in_seconds = <remaining_seconds>` on the normalized error object alongside the sanitized English `message`.
- **Flat Responses SSE `event: error`** (`ResponseErrorEvent` with no nested `error` object): preserves top-level `type: "error"` as the SSE event discriminator, keeps standard `code`/`param: null`/sanitized `message`, and attaches `resets_at` and `resets_in_seconds` at the top level.

## Default Classification Table (Priority 1 to 13)

| Priority | Category | Typical Match Conditions | Default English `message` | OpenAI (`chat` / `responses`) `type` / `code` | Anthropic `type` | Gemini `status` |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `context_length` | Explicit `context_length_exceeded` code (excluding protected `401`/`402`/`403`/`404`/`408`/`504` statuses), explicit context/prompt overflow wording (including messages that also mention `max_tokens` or polite retry phrases on non-429, and relayed 5xx/429 without rate-limit/quota wording), or generic token-overflow wording on `400`/`413`/`422`/SSE (excluding pure `max_tokens` output limits and rate-limit pace text) | OpenAI/Gemini: `"Request exceeds the model's maximum context length."`<br>Anthropic: `"prompt is too long: request exceeds the model's maximum context length."` | `invalid_request_error` / `context_length_exceeded` | `invalid_request_error` | `INVALID_ARGUMENT` |
| 2 | `payload_too_large` | HTTP `413` (non-context-length) or `request_too_large` / payload-too-large text | `"Request payload is too large."` | `invalid_request_error` / `request_too_large` | `invalid_request_error` | `INVALID_ARGUMENT` |
| 3 | `quota` | HTTP `402`, or `429`/`403`/missing-status matching quota/cap/billing/credits/allowance/balance keywords | `"Quota exceeded. Please try again later."` (or `"Quota exceeded. Try again after ..."` when reset time extracted) | `insufficient_quota` / `insufficient_quota` | `rate_limit_error` | `RESOURCE_EXHAUSTED` |
| 4 | `rate_limit` | All remaining HTTP `429` errors (including vendor risk-control / temporary restriction / RPM/TPM limits), or non-protected status with explicit `rate_limit` / `too many requests` text | `"Rate limit exceeded. Please retry later."` (or `"Rate limit exceeded. Try again after ..."` when reset time extracted) | `rate_limit_error` / `rate_limit_exceeded` | `rate_limit_error` | `RESOURCE_EXHAUSTED` |
| 5 | `authentication` | HTTP `401` or missing-status `authentication_error` / `invalid_api_key` / `unauthenticated` | `"Authentication failed."` | `authentication_error` / `invalid_api_key` | `authentication_error` | `UNAUTHENTICATED` |
| 6 | `permission` | HTTP `403` (non-quota) or missing-status `permission_error` / `permission_denied` / `access_denied` | `"Access denied."` | `permission_error` / `access_denied` | `permission_error` | `PERMISSION_DENIED` |
| 7 | `not_found` | HTTP `404` or missing-status `not_found_error` / `model_not_found` | `"Requested resource or model is not available."` | `not_found_error` / `model_not_found` | `not_found_error` | `NOT_FOUND` |
| 8 | `content_policy` | HTTP `400`/`422`/missing-status matching content-policy / safety / moderation keywords | `"Request was blocked by content policy."` | `invalid_request_error` / `content_policy_violation` | `invalid_request_error` | `INVALID_ARGUMENT` |
| 9 | `invalid_request` | Remaining HTTP `400` / `422` errors or missing-status `invalid_request` codes | `"Invalid request."` | `invalid_request_error` / `invalid_request` | `invalid_request_error` | `INVALID_ARGUMENT` |
| 10 | `timeout` | HTTP `408` / `504` or missing-status timeout / `DEADLINE_EXCEEDED` text | `"Upstream request timed out. Please retry later."` | `timeout_error` / `request_timeout` | `api_error` | `DEADLINE_EXCEEDED` |
| 11 | `overloaded` | HTTP `529`, HTTP `503` matching `overload`/`busy`/`capacity`, or SSE `overloaded_error` | `"Service is temporarily overloaded. Please retry later."` | `server_error` / `service_overloaded` | `overloaded_error` | `UNAVAILABLE` |
| 12 | `upstream_error` | Remaining HTTP `5xx` errors (`500`, `502`, `503`, etc.) or missing-status `server_error`/`api_error` codes | `"Upstream service error. Please retry later."` | `api_error` / `upstream_error` | `api_error` | `INTERNAL` (`UNAVAILABLE` for `502`/`503`) |
| 13 | `unknown` | Fallback for any other error status or unrecognized error payload | `"Request failed. Please retry later."` | `api_error` / `request_failed` | `api_error` | `UNKNOWN` |

### Responses SSE Event Shapes

- **`event: error`**: Supports both flat OpenAI Responses `ResponseErrorEvent` (`{ type: "error", code, message, param: null }`) and nested relay payloads (`{ type: "error", error: { message, type, code, param: null } }`), preserving the wire shape (plus `sequence_number` if numeric) while removing raw upstream text and vendor fields.
- **`event: response.failed`**: Preserves validated response skeleton fields (`id`, `created_at`, `model`, numeric `usage`, boolean `parallel_tool_calls`, enum `tool_choice`), forces `object: "response"`, `status: "failed"`, `output: []` (and `tools: []` if present), and replaces `response.error` with `{ code, message }` (plus Codex reset fields only when Layer 2 conditions match).
- **`event: response.incomplete`**: Normalized only when `response.error` or top-level `error` is present; normal truncation events (e.g. `max_output_tokens` with no error) pass through unmodified. On error-bearing `response.incomplete`, `incomplete_details.reason` participates in classification (e.g. `"content_filter"` -> `content_policy`), `status` is enforced as `"incomplete"`, `output` is cleared to `[]`, and `incomplete_details` is retained only as `{ reason }` for standard enum values (`"max_output_tokens"` / `"content_filter"`).

## Known Boundaries

- **HTTP status codes and response headers are unchanged**: Magpie writes the HTTP status line and response headers before `onResponse` runs and exposes no header writer on `ctx`, so middleware operates strictly on JSON response bodies and SSE JSON events (never writes `Retry-After` headers).
- **Gemini does not synthesize `error.details`**: Upstream `error.details` (e.g. `retryDelay` / `quotaResetDelay` / `quotaResetTimeStamp`) are read internally to extract reset times, then completely stripped from output; Gemini responses carry reset times only in `error.message` without forging Protobuf `Any` `RetryInfo` entries.
- **Uncompressed JSON and JSON SSE only**: Magpie bypasses response middleware when `Content-Encoding` is set (other than `identity`), when non-streaming responses do not have a JSON `Content-Type`, or when SSE `data:` lines are not single-line JSON objects (e.g. `data: [DONE]` or plain-text error pages).
- **Fail-open gateway behavior & defensive execution**: Because Magpie fails open if a middleware hook throws or times out (which would pass through the raw upstream error), this middleware catches malformed options, invalid regexes, and unexpected inputs internally, caps text inspected by regexes to 8,192 characters, uses a bounded 64-entry FIFO regex cache, skips overly long (>512 chars) or direct nested-quantifier user regexes, and falls back to safe normalized output rather than throwing. Operators configuring custom `rules[].pattern` or `passthroughPatterns` should still avoid high-backtracking regex patterns to prevent hitting Magpie's hook timeout limits (5s for `onResponse`, 1s for `onEvent`).

## Development & Testing

Run the syntax check and Node built-in test suite:

```sh
node --check error-normalize.middleware.js
npm test
```
