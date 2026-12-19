# magpie-openbot-failover-guard

Zero-dependency Magpie JS gateway middleware that replaces `@korioinc/pi-openbot-failover-guard` at the gateway layer across all agent harnesses (Pi, Claude Code, Codex, and custom callers). It prevents OpenBot from misclassifying Magpie, Codex Pooler, and proxy quota or rate-limit errors as permanent prepaid-credit exhaustion, caps remaining reset holds at `6h`, and stops agent clients from burning retry attempts on far quota exhaustion.

## Problem

In the `OpenBot -> Agent Client (Pi / Claude / Codex) -> Magpie -> Upstream` call chain:

1. Codex Pooler returns HTTP `429` with `type: "usage_limit_reached"`, `code: "quota_exhausted"`, `resets_at`, and `resets_in_seconds` (which lacks a standard non-retryable quota marker such as `insufficient_quota` / `quota exceeded`, so agent clients with retry enabled—such as Pi with `retry: true`—would otherwise wait and retry instead of failing over immediately).
2. On subsequent cached responses (**Hit #2+**), Magpie's `quotaHeld` path drops those structured reset fields, leaves `code: null` until `retryCapWriter.endFar()` runs (and leaves it `null` when `RetryAfterCap <= 5m`), and appends an absolute clock hint such as `(out of its allowance: not asked again before Dec 21 23:00 UTC+0)`.
3. OpenBot marks a failover as permanent spent balance (`spent = true`, `usageLimitReturn = null`) whenever `isBalanceDiagnostic(message)` matches `quota`/`credit(s)`/`balance`/`billing` and `providerResetDelayMs(message)` returns `null`. Because OpenBot only parses relative `resets in/after <duration>` phrases, Magpie's absolute clock text cannot be parsed.

```mermaid
sequenceDiagram
    participant OpenBot
    participant Client as Agent Client
    participant Magpie as Magpie Gateway
    participant Guard as failover-guard.middleware.mjs
    participant Upstream

    OpenBot->>Client: Turn request (Pi, Claude, Codex)
    Client->>Magpie: POST /v1/chat/completions (or responses, messages, gemini)
    alt First hit (live error)
        Magpie->>Upstream: Forward request
        Upstream-->>Magpie: 429 quota_exhausted (resets_in_seconds, resets_at)
    else Subsequent hit (quotaHeld cached error)
        Note over Magpie: Cached refusal with heldClock text
    end
    Magpie->>Guard: onResponse(body, ctx) before retryCapped/endFar
    Guard-->>Magpie: Rewrite error.message with quota exceeded and resets in max 6h
    Magpie->>Magpie: retryCapWriter.endFar() sets X-Should-Retry=false and protocol fields
    Magpie-->>Client: 429 with OpenBot-parseable relative reset and non-retryable quota marker
    Client-->>OpenBot: Immediate fail-over without retrying
    Note over OpenBot: providerResetDelayMs ≤ 6h, spent = false
```

## How It Works

This plugin exports only `events = ["error", "response.failed"]`, `onResponse`, and `onEvent` (no `onRequest`, `onProvider`, or `onAccount`), so `200 OK` requests and normal streaming chunks incur no body JSON parsing overhead. Because `package.json` omits `main` and `exports`, Magpie runs it purely inside the gateway's in-process `moejs` runtime without starting the Bun host.

1. **Reset delay resolution priority** (`src/reset-delay.mjs`):
   1. Structured JSON body fields (`resets_in_seconds`, then `resets_at` as Unix seconds, Unix ms, or ISO-8601 string) on `error`, root object, or embedded JSON inside `error.message`
   2. Structured Gemini `error.details[]` (`metadata.quotaResetDelay`, `metadata.quotaResetTimeStamp`, `retryDelay`)
   3. `Server requested <n>s retry delay` reconciled with clock text (`heldClock` wins when it exceeds retry text by more than `90s`), Magpie's `not asked again before` / `until` clock text (including same-minute truncated-second handling for `t.Format("15:04")`), Codex Pooler Desktop `Try again ... UTC (in about ...)`, Magpie Anthropic `(reset after ...)`, ISO-8601 reset timestamps, and Zhipu UTC+8 English/Chinese timestamps
   4. Existing OpenBot named `resets in/after <duration>` text
   5. Inline Google text fields (`quotaResetDelay:...`, `quotaResetTimeStamp:...`, `retryDelay:...`)
2. **Rounding and capping**: Delays round up to whole seconds with a `1s` floor and are capped at `maxResetDelaySeconds` (default `6h`). Existing named `resets in/after <duration>` values exceeding the cap are clamped in place.
3. **Far quota retry suppression**: On HTTP `429` responses whose raw delay exceeds `5m` (matching Magpie's `farWait` boundary), when the error lacks a non-retryable quota marker (`insufficient_quota`, `quota exceeded`, `code: 1308`, etc.) and carries quota-exhaustion wording (`quota_exhausted`, `usage_limit_reached`, `out of its allowance`, `usage cap reached`, `spend cap reached`, `budget reached`, `quota reached`, `limit exhausted`), the middleware appends `(quota exceeded; resets in <duration>)` (or `(quota exceeded)` when clamping an existing named duration) so retrying clients fail over immediately.
4. **Fallback hold**: When a balance-diagnostic error (outside `5xx` errors without balance words) has no valid future reset time, it appends `(resets in <maxResetDelaySeconds>)` (default `6h`) so OpenBot preserves temporary failover and auto-return.
5. **Safety isolation**:
   - Leaves `200 OK` responses, non-quota `4xx` errors, and `5xx` restart/overload responses without balance words (including `HTTP 503, quota_exhausted` where `\bquota\b` is false) completely unchanged.
   - Keeps short transient `429` rate limits (`<= 5m` or without exhaustion wording) retryable.
   - Preserves all sibling error object fields (`code`, `type`, `param`, `resets_at`, `resets_in_seconds`, `details`, etc.).
   - Fails open (returns `undefined` without throwing) on malformed options or non-object inputs.
   - Handles both whole JSON error responses (`onResponse`) and SSE error frames (`onEvent` for `error` and `response.failed`).

## Differences from `pi-openbot-failover-guard`

- **Advantage**: Runs inside Magpie's gateway for **all** OpenBot turns across Pi, Claude Code, Codex, and custom callers—including extension-less internal turns such as channel routing and profile generation (`pi --no-extensions`)—without requiring per-client extensions.
- **Limitation**: Magpie's `onResponse` middleware does not receive HTTP response headers (`Retry-After`, `X-Magpie-Limit-Reset`, `X-Should-Retry`), so reset extraction uses the response body and embedded text. Magpie's gateway-key budget limiter (`keyLimited`) executes outside `serveAgent` middleware (its refusal wording does not trigger OpenBot's balance diagnostic check).

## Options

Configure options via `plugins.json` or `magpie plugin options`. Rewriting applies uniformly across all callers and agents (Pi, Claude, Codex, and custom callers). Use Magpie's built-in `magpie plugin on/off` command to enable or disable the middleware.

```json
{
  "maxResetDelaySeconds": 21600
}
```

| Option | Default | Description |
| --- | --- | --- |
| `maxResetDelaySeconds` | `21600` (`6h`) | Maximum remaining reset delay reported and fallback hold when no reset time is present (`1..7776000`). |

Invalid option values fail open and leave responses unmodified.

## Installation

No build step or runtime dependencies are required.

Install from GitHub:

```sh
magpie plugin add github:korioinc/magpie-openbot-failover-guard
magpie plugin on github:korioinc/magpie-openbot-failover-guard
```

Or install locally from the repository root:

```sh
magpie plugin add "$(pwd)"
magpie plugin on "$(pwd)"
```

## Verification

```sh
npm run check
npm test
npm pack --dry-run
```

## License

Licensed under the [MIT License](LICENSE). Copyright (c) 2026 Korio.
