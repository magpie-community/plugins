# magpie-ccode

A magpie provider plugin that exposes **CCode** (`ccode.si`) accounts to every agent as
`ccode/<model>`: multiple accounts, free/pro aware, the site's free-channel rate limits enforced
client-side, and a usage card.

> Status: v0.2.0. 52 end-to-end checks green against a local mock of `api.ccode.si`: streaming
> chat, Anthropic Messages, the two-part app gate, burst hold/release, 429 backoff, 502 retry,
> 401 guard, multi-account rotation and the usage card. Verified live on 2026-12-28 with a
> free-plan key: the request passed the gate and reached the plan check, which answered 429
> `usage_limit_reached` because the account had spent $6.97 of the new $5 monthly pool.

## Models

The live catalog comes from `GET /v1/models` (60 second cache). A 2026-12-28 snapshot is built in
as a fallback for the signed-out state and for catalog outages, stamped with the
`magpie.fellBack` marker. The snapshot carries ids, display names and free flags; real context
windows, output caps and pricing come from the live catalog.

| Free pool                       | Paid                       |
| ------------------------------- | -------------------------- |
| `glm-5.4-free`                  | `glm-5.4`                  |
| `glm-5.3-free`                  | `glm-5.3`                  |
| `glm-5.3-flash-free`            | `glm-5.3-flash`            |
| `deepseek-v4.1-flash-free`      | `deepseek-v4.1-flash`      |
| `deepseek-v4.1-flash-1214-free` | `deepseek-v4.1-flash-1214` |
| `kimi-k3.1-pro-free`            | `kimi-k3.1-pro`            |
| `qwen-4-max-free`               | `qwen-4-max`               |
| `qwen-3.8-max-free`             | `qwen-3.8-max`             |

The free plan is $5 of usage a month across these 8 models, refilled on three schedules ($2 every
5 hours, $5 every week, $5 every month). Free is a **spendable pool, not a model whitelist**: the
spend lands in `/v1/usage`. The plugin keeps every model visible and lets the server enforce the
plan. The free allowance only works in the CCode app; a paid plan (Starter or Pro) works in other
tools as well.

The vendor's own `free: true` marks a model the free plan serves, not a model that costs nothing:
`glm-5.4-free` is priced exactly as `glm-5.4`. Those variants carry the `free tier` tag, while
magpie's zero-cost `free` flag stays false on all of them, since every call spends the pool.

`claude-*` ids are routed through `@ai-sdk/anthropic` to `POST /v1/messages`; everything else uses
`@ai-sdk/openai-compatible` to `POST /v1/chat/completions`.

## Install

```bash
magpie plugin add ./magpie-ccode                    # a local folder
magpie plugin add @top728272-oss/magpie-ccode       # npm, once published
```

In the app: **Plugins -> Add plugin** -> paste the folder path or package name.

## Sign in

`magpie plugin login ccode` offers one method: **paste an API key**. Keys come from
`https://ccode.si/keys`.

The key prompt accepts **several keys at once** (one per line, or comma separated) and the label
prompt accepts a matching list. Each key is validated with `GET /v1/key` before anything is
written; if one key fails, nothing is stored and the error names the masked prefix that failed.
Re-running login adds more accounts, and re-pasting a known key updates it in place instead of
duplicating it.

```
accounts.json
  acc_<hash>  main    sk-lg-...4f9c  free
  acc_<hash>  backup  sk-lg-...9xQp  free
```

Keys live only in `accounts.json` under the plugin data directory (`~/.magpie-ccode` by default,
`0600` on POSIX, `%USERPROFILE%\.magpie-ccode` on Windows). The key itself is never logged and
never returned in metadata; only the masked prefix is displayed.

## How it works

1. **The two-part app gate.** For free-plan keys the service answers every model request with
   `403 permission_error / plan_required` unless both hold: the `User-Agent` header contains
   `Bun`, and the request opens with the CCode app system prompt (`You are CCode, an interactive
agent that helps with software engineering tasks...`). Chat requests need it at the start of
   the first `system` message; Anthropic `/v1/messages` needs it at the start of the top-level
   `system` field. The plugin always sends `User-Agent: Bun/1.4.2`, and for non-pro accounts it
   prepends the app preamble before any host system prompt (inserting a system message when the
   host sent none). Pro accounts pass through untouched.
2. **Request loader.** The incoming URL is never trusted as an origin: the loader rebuilds every
   request as `https://api.ccode.si/v1/<known-suffix>` (chat, messages, responses), keeps the
   query string, injects `Authorization: Bearer`, strips one optional `vendor/` prefix from the
   body's `model` (`openai/gpt-5.1` becomes `gpt-5.1`), and adds the app preamble described
   above. Anthropic-format requests get `anthropic-version: 2023-06-01` when the host did not
   send it.
3. **Limits per account.** On first dispatch the plugin reads `GET /v1/key` (cached 5 minutes) and
   applies the account's real `rate_limits`: a 1 minute sliding window over request starts, plus a
   concurrency semaphore held from dispatch to stream end. Pro keys use whatever the server
   reports; nothing is hardcoded to the free tier.
4. **429 and 502.** A 429 freezes new dispatches for that account until `retry-after` (or 61
   seconds when absent) and passes the response to the host. A 429 with code
   `usage_limit_reached` (the monthly free pool is spent; its `retry-after` is days away) is
   passed through without freezing the account. A 502 `api_error` (upstream model outage) is
   retried up to twice, then surfaced.
5. **401.** Marks the response with `X-Magpie-Sign-In: expired` and never retries another account
   behind your back, so one logical request cannot burn two accounts.
6. **Usage card.** Two calls, cached 60 seconds: `GET /v1/key` (plan, prefix, paid credits,
   top-ups, limits, spend cap, expiry) and `GET /v1/usage` (totals plus per date/model rows). For
   free accounts the remaining pool is derived as `$5 - spend this month`, because
   `/v1/key.credits` tracks paid credits only and stays `0/0/0` on free.

## Rate limits and pooling

The site's free tier is 30 requests per minute and 4 concurrent requests per account. The plugin
enforces both below the loader, so a burst never turns into 429s from the server. Limits are
never lifted; pooling only spreads load across accounts.

| `pool`        | Dispatch                                                             |
| ------------- | -------------------------------------------------------------------- |
| `off`         | always the default account (auth key, then `defaultAccount`)         |
| `round-robin` | rotate per request, each account still gated by its own limiter      |
| `least-used`  | pick the account with the most free slots, then the most free window |

The usage card always describes the account you are signed in as, unless `defaultAccount` is set
explicitly.

## Usage card

One card per account, mirroring the site's own numbers:

- plan and masked key prefix
- free pool (`$4.99 of $5.00 left`, resets at the start of the next UTC month) or paid credits
- top-up balance, when the key has one
- spend today / 7 days / 30 days
- requests per minute left in the current window, with its reset time
- free concurrency slots
- spend cap and key expiry, when the key reports them

The monthly refill anchor is approximated as the UTC calendar month start. The dashboard shows a
30 day window from first use (`refills in 2027-01-02T10:20Z`), which is an open question below.

## Options

`magpie plugin options ccode '<json>'` accepts:

```json
{
  "lang": "auto",
  "defaultAccount": "",
  "pool": "off",
  "usageTtlSeconds": 60,
  "catalogTtlSeconds": 60,
  "debug": false
}
```

- `lang`: `auto`, `en` or `zh` for plugin-facing strings (follows `MAGPIE_LANG` by default).
- `defaultAccount`: account label or id to prefer for dispatch and for the usage card.
- `pool`: `off`, `round-robin` or `least-used`.
- `usageTtlSeconds` / `catalogTtlSeconds`: cache lifetimes, clamped to 5..3600.
- `debug`: also print plugin logs to stderr.

Advanced, not exposed in the Options editor: `baseOrigin` (points every endpoint at a mirror or a
test server, and moves where credentials are sent), `dataDir` (account file directory, default
`~/.magpie-ccode`), `freePoolUsd` (free monthly pool, default `5`), `requestWindowMs` and
`backoffMs` (limiter window and 429 fallback), and the `CCODE_HOME` environment variable.

## Scripts

```bash
npm test                 # limiter window math and pool rotation
npm run e2e              # full pipeline against a local mock, writes artifacts/e2e-*.json|md
npm run probe            # local account summary (masked)
npm run probe -- --live  # adds GET /v1/key and GET /v1/usage per account
```

`npm run e2e` needs no network and no key: it starts a mock of `api.ccode.si` on localhost and
drives the real plugin hooks through login, catalog, streaming, limits, pooling and the usage
card. Every run writes a JSON and Markdown artifact under `artifacts/`.

## Limitations

- One key per account. Dashboard (Supabase) adoption is not implemented; v1 is paste-key only.
- The monthly free-pool anchor is the UTC calendar month start, which can be a few days off the
  dashboard's first-use + 30 days window.
- The free pool size is a constant (`5` USD) taken from the plan page; override it with
  `freePoolUsd` if the plan changes.
- The free plan also has 5 hour ($2) and weekly ($5) sub-limits. `/v1/usage` only returns daily
  rows, so the usage card cannot show those windows; a request can hit them while the monthly
  estimate still shows money left.
- `GET /v1/usage?days=` is treated as advisory: the plugin asks for 30 days and filters
  client-side, because the server returned the same window regardless of the parameter.
- `POST /v1/responses` answered 404 on 2026-12-28; the loader still forwards it, but the service
  does not expose that endpoint.
- The built-in catalog snapshot has no real context windows; it only exists so the model list is
  not empty while signed out or during an outage.

## Open questions

1. Whether `from`/`to` query parameters exist on `/v1/usage` for windows longer than 30 days.
2. Pro-plan `rate_limits` values, and whether pro keys skip the app gate.
3. Monthly refill anchor: calendar month versus first use + 30 days.
4. Whether `spend_cap` and `expires_at` are populated on pro keys, and the exact 402 body for an
   exhausted pool.
5. Whether `/v1/responses` returns for any key or plan.

## Unofficial interop notice

This plugin talks to the user's own CCode account over the public HTTP API. It is not affiliated
with or endorsed by CCode. No keys are redistributed. See [NOTICE](./NOTICE).

## License

MIT. See [LICENSE](./LICENSE).
