# magpie-clixad

A magpie provider plugin that makes **Clixad** models available to every agent as `clixad/<model>`.
It signs in to the user's own Clixad account, lists the catalog through `GET /v1/models`, gates
premium models by the account's tier, and routes Chat Completions requests through the Clixad
gateway.

> **Credits are used.** Every model call made through this plugin spends Clixad credits on your own
> account. Clixad's daily free pool is tied to the Gravity ad drawn in the Clixad terminal: Magpie
> sends `X-Clixad-Ad-Surface: none`, never draws that ad, and never claims the free turns. Models the
> Clixad catalog marks `free` are still credit-billed here. The usage card shows the CLI free pool
> only as an aside marked "not used by Magpie".

> Status: v0.1.0. Offline fake-gateway E2E: 24 checks green, artifact written under `artifacts/`.
> Live public probe and live E2E are runnable with `npm run probe` and `npm run e2e`; authenticated
> live checks need a Clixad token. Real Magpie host checks passed for plugin load, CLI-config
> sign-in, gated premium refusal (HTTP 403 before the gateway), budget chat and the usage card.

## Models and tier gating

The catalog comes from `GET /v1/models` (public, 60 second cache). A frozen 2026-12-25 snapshot of 15
models is built in for the signed-out state and for catalog outages. The snapshot is gated the same
way as the live catalog, and a wallet outage also falls back to the budget-only list, so a locked
account never sees premium models while the gateway is cold or unreachable.

| Model id                  | Tier    | Access                                        | CLI free | Context | Credits in / out per 1M | Magpie tag      |
| ------------------------- | ------- | --------------------------------------------- | -------- | ------- | ----------------------- | --------------- |
| `gpt-5-nano`              | cheap   | budget                                        | no       | 400k    | 7,500 / 60,000          | uses credits    |
| `gpt-6-luna`              | cheap   | budget                                        | no       | 78k     | 15,000 / 75,000         | uses credits    |
| `claude-haiku-5.5`        | cheap   | budget                                        | yes      | 24k     | 15,000 / 75,000         | uses credits    |
| `glm-5.3-flash`           | cheap   | budget                                        | no       | 1.05M   | 22,500 / 75,000         | uses credits    |
| `deepseek-v4.1-flash`     | cheap   | budget                                        | yes      | 1.05M   | 22,500 / 90,000         | uses credits    |
| `gemini-3.5-flash-lite`   | cheap   | budget                                        | yes      | 1.05M   | 45,000 / 375,000        | uses credits    |
| `kimi-k2.5`               | mid     | budget                                        | no       | 262k    | 90,000 / 450,000        | uses credits    |
| `gemini-3.8-flash`        | mid     | budget until 2027-01-15                       | yes      | 1.05M   | 112,500 / 562,500       | uses credits    |
| `kimi-k2.7-code`          | mid     | premium                                       | no       | 262k    | 142,500 / 600,000       | premium credits |
| `gemini-4-hydrogen`       | mid     | premium                                       | no       | 1.05M   | 225,000 / 1,125,000     | premium credits |
| `claude-sonnet-5.5`       | mid     | premium                                       | no       | 1M      | 300,000 / 1,500,000     | premium credits |
| `gpt-6-sol`               | mid     | premium                                       | no       | 78k     | 300,000 / 1,500,000     | premium credits |
| `kimi-k3`                 | premium | premium                                       | no       | 1.05M   | 450,000 / 2,250,000     | premium credits |
| `claude-opus-5.5`         | premium | premium                                       | no       | 1M      | 600,000 / 3,000,000     | premium credits |
| `claude-fable-5.2`        | premium | premium                                       | no       | 1M      | 1,200,000 / 6,000,000   | premium credits |

- **Account tier gate:** `provider.models` reads `GET /v1/wallet?premium=1` for the signed-in
  account. Premium unlock is `premium.unlocked === true` or `premium.credits > 0`; locked accounts
  see only the 8 budget models, and the 7 premium models are hidden from that account. Unlocked
  accounts see all 15. Buying any credit pack from `$3` or completing an offer-wall survey unlocks
  premium.
- **Loader gate:** a request for a premium model that bypasses the model list is answered with
  HTTP 403 and an OpenAI-shaped `premium_locked` error before anything reaches the gateway.
- **Temporary budget promotion:** `gemini-3.8-flash` is budget while `access_until` is in the
  future. After `2027-01-15T00:00:00Z` it is gated like a premium model.
- **Credits only:** `free` is never set on a Magpie model, so Magpie never treats these models as
  free. Model descriptions and tags state that Clixad credits are used and that the CLI daily free
  pool needs the terminal ad.
- **Reasoning levels:** `variants` keys come from each model's `efforts` (`minimal`, `low`, `medium`,
  `high`, `xhigh`, `max`, `off`); the valid `default_effort` is set as the default `reasoningEffort`.
- **Cost display:** `cost` is a USD-equivalent derived from the cheapest pack (`280,000 credits =
  $3`) and is only an estimate; Clixad credits are not literally USD.

## Install

```bash
magpie plugin add ./magpie-clixad     # a local folder
magpie plugin add magpie-clixad       # npm, once published
```

In the app: **Plugins -> Add plugin** and paste the folder path or package name.

## Sign in

`magpie plugin login clixad` offers three methods. Every label says that Clixad credits are used.

| Method                                   | Needs                                   | What it does                                                                                                                                                                                                                       |
| ---------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Sign in with GitHub**                  | GitHub account, optional invite code    | Calls `POST /v1/auth/device/start`, opens `verification_uri`, shows the code, and polls `POST /v1/auth/device/poll` (the optional invite is sent only in the poll body). `403 signup_closed` is surfaced with the waitlist URL. |
| **Paste a Clixad token**                 | token from `clixad login`               | Validates the token with `GET /v1/wallet` and saves it. Use this for gateways or tokens that do not come from the local CLI config.                                                                                                 |
| **Use this computer's Clixad CLI sign-in** | `~/.clixad/config.json` from `clixad login` | Reads the CLI token read-only and accepts it only when `tokenGateway` equals the configured gateway.                                                                                                                               |

The Clixad token is a static bearer token with no expiry and no refresh token, bound to the gateway
that minted it (`tokenGateway`). The plugin stores `gatewayUrl` in account metadata and always uses
that origin for requests. Signing in to another gateway means signing in again. `auth.refresh` is
not defined. The CLI config is never written to.

## Usage card, check-in and card actions

- **Usage:** `GET /v1/wallet?premium=1` (cached 60 seconds) drives the card:
  - `Free today (Clixad terminal only)`: informational `aside` window; it shows the CLI daily free
    pool and states that it needs the terminal and ad and is **not used by Magpie**.
  - `Credits · budget models`: prepaid balance usable on budget models (`notModels` lists the
    premium ids), with the `budget_after_reset` increase shown in the display.
  - `Credits · premium models`: premium spendable balance (`models` lists the premium ids). While
    locked it shows `0 credits` and how to unlock.
  - Plan is `Clixad premium unlocked` or `Clixad free tier (credits only)`.
- **Check-in:** `POST /v1/streak/claim` maps to Magpie's optional `auth.checkin`. Since 2026-11-14
  the daily streak raises the CLI free limit (`free_allowance: true`), not the wallet; the message
  says so and reports no spendable credit. Legacy credit streaks report `credit` and their message.
- **Card actions:** when Magpie provides `cardActions`, the card offers **Earn credits (offer wall)**
  (`POST /v1/auth/handoff`, opens `https://app.clixad.io/?c=<one-time code>`) and **Buy credits**
  (opens the dashboard). Magpie handles no payments.

## Options

`magpie plugin options clixad '<json>'` accepts:

```json
{ "lang": "auto", "debug": false }
```

- `lang`: `auto`, `en` or `zh` for plugin-facing strings (follows `MAGPIE_LANG` by default).
- `debug`: also print plugin logs to stderr.

Advanced, not exposed in the Options editor: `gatewayUrl` (default `https://clixad.onrender.com`),
`dashboardUrl` (default `https://app.clixad.io`) and `cliConfigPath` (default
`~/.clixad/config.json`). Leave `gatewayUrl` and `dashboardUrl` unset unless you run a mirror or a
test server, because tokens are gateway-bound and `gatewayUrl` moves where credentials are sent.

## Scripts

```bash
npm test          # offline contract checks + fake-gateway E2E, writes artifacts/e2e-offline-*
npm run probe     # public live probes: models, packs, device start; --from-cli adds wallet
npm run e2e       # live checks; public when no token, reads CLI config or --token; writes artifacts/e2e-live-*
```

`npm run probe -- --from-cli --claim` adds wallet and streak claim using the CLI token.
`npm run e2e -- --token <token> --chat` adds one tiny paid chat request (spends Clixad credits).

## How it works

1. **Requests:** the loader rebuilds the URL against the account's gateway origin, sends
   `Authorization: Bearer <token>`, `X-Clixad-Client: cli/<cli_latest>` and
   `X-Clixad-Ad-Surface: none`. It never sends `terminal`.
2. **Errors:** Clixad error bodies (`premium_locked`, paywall, `paid_*` limits, maintenance) are
   normalized into OpenAI-shaped `{ error: { message, type, code } }` while preserving status and
   extra fields such as `premium` and `free_models`. A JSON 401 is marked
   `X-Magpie-Sign-In: expired`; an HTML/proxy 401 is marked `kept`. A non-JSON 403 from an edge
   filter is retried once with a gzipped body (`application/vnd.clixad.chat+gzip`).
3. **Sleeping gateway:** the gateway is a Render service that sleeps when idle and can take about a
   minute to wake. Model loads and usage use generous timeouts and cache results; the loader waits
   on the agent's signal.
4. **Privacy:** credentials travel only to the configured Clixad gateway. Tokens are never logged in
   plaintext.

## Limitations

- Every Magpie request spends Clixad credits. The ad-funded daily free allowance is not available
  outside the Clixad terminal, and this plugin does not attempt to obtain it.
- Premium models require the account to be premium-unlocked (a purchase from `$3` or an offer-wall
  survey).
- Web search is not exposed through Clixad chat tools; Magpie's own search is separate.
- Sign-up can be gated by the gateway (`signup_closed` with a waitlist or invite code).
- Output token limits are not published by the Clixad catalog, so `limit.output` is not set.

## Unofficial interop notice

The plugin interoperates with the user's own Clixad account over the public Clixad gateway. It is
not affiliated with or endorsed by Clixad. No Clixad source code is included. The duck mark in
`icon.svg` and the Magpie icon is taken from the official `https://clixad.io/favicon.svg` for
provider identification only; the Clixad name and logo belong to their owner. See [NOTICE](./NOTICE).

## License

MIT. See [LICENSE](./LICENSE).
