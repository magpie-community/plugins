# magpie-kavun

A magpie provider plugin that makes **Kavun Code** (`kavun.one`) models available to every agent
as `kavun/<model>`. It signs in with a Kavun account (email + password, mirrored from Kavun Code
CLI 0.9.7), enrolls a device with an Ed25519 key, signs every model request with the
`kavun-code-v1` scheme, and labels each catalog model by how it is paid for: the shared free pool,
your Mini/Plus/Ultra plan, or your kavun.one balance.

> Status: v0.1.0. Offline fake-panel E2E covers 19 checks and writes artifacts under `artifacts/`.
> The live catalog probe and live E2E script are runnable with `npm run probe` and `npm run e2e`;
> authenticated live checks need a Kavun account or the installed Kavun Code CLI.

> **Free models and privacy:** free models draw from a shared daily pool that resets at 00:00 UTC.
> Kavun states that free-plan model providers may keep prompts and use them for model training.
> Do not send private code to free models. See `NOTICE` and the Risks section below.

## Install

From npm:

```bash
magpie plugin add magpie-kavun
```

Or from a local clone:

```bash
magpie plugin add ./magpie-kavun
```

Then sign in with `magpie plugin login kavun` (see Sign-in methods below).
Once signed in, the models are available to every agent as `kavun/<model>`.

## Sign-in methods

`magpie plugin login kavun` offers four methods:

| Method                               | Needs                                         | What it does                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------ | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Kavun account (email + password)** | Kavun account                                 | `POST /panel-api/auth/login`, generates an Ed25519 device key, enrolls a device named `Magpie` (never your computer name), verifies with signed `GET /panel-api/plans/usage`. Required for free models.                                                                                                                                        |
| **Replace a Kavun device**           | Kavun account + device id                     | Same as account sign-in, but first revokes the device id shown in the 3-device limit error. Re-prompts email + password because Magpie cannot carry state between sign-in methods and the password is never stored.                                                                                                                            |
| **Kavun API key (kv-...)**           | `kv-...` key                                  | Validates with `GET https://api.kavun.one/v1/models`. Paid models only, charged to your kavun.one balance. The loader posts to `/v1/chat/completions` with a plain bearer token and no signing. Free models return `kavun_code_only`.                                                                                                          |
| **Import Kavun Code CLI sign-in**    | Installed `kavun` CLI with a plain device key | Reads `%APPDATA%\kavun-code\kavun-cli-settings.json` (or `$KAVUN_HOME`, `$XDG_CONFIG_HOME/kavun-code`, macOS Application Support), imports `device.id` + `device.key.plain`, renews the device pass with a signed request, and verifies with `plans/usage`. An Electron-encrypted key is rejected with a clear message to use account sign-in. |

The account password is sent once to `kavun.one` over TLS and is never stored. Magpie persists the
returned `key` in `~/.config/magpie/plugin-auth.json`; for device sign-in that key is a JSON blob
containing the Ed25519 private key, device id, current device pass and expiry, email and app
version. No session cookie and no password are stored. `plugin-auth.json` is plaintext JSON, so any
local process or backup that can read that file can use the device sign-in until the device is
revoked on kavun.one. Revoke it from the Kavun website if the file leaks.

## Models and plan labels

The live catalog comes from `GET /panel-api/catalog?app=kavun-code` (public, 10 minute cache). A
frozen 2027-01-01 snapshot of 32 models (29 paid + 3 free: `deepseek-v4.1-1214-free`,
`nemotron-3.5-super-vl-free`, `particle-1-free`) is built in for the signed-out state and for
catalog outages. Model ids pass through verbatim.

- **Free (`free: true` or zero price):** always listed, cost `$0`, tag `Free (shared pool)`, with a
  training-data warning in the description. Free models use the shared daily pool and reset at
  00:00 UTC.
- **Plan-covered:** when the membership tier required by `models[modelId]` (`mini` < `plus` <
  `ultra`) is covered by `plan.id`, the tag is `included in <Plan>`.
- **Tier-locked:** paid models above the plan show `needs Mini`, `needs Plus` or `needs Ultra` (or
  `needs Mini/Plus/Ultra` when signed out).
- **Balance:** a signed-in account without a covering plan but with balance availability shows
  `needs balance`; the loader signs those requests with `x-kavun-source: balance`.
- **API key mode:** free models show `needs Kavun Code sign-in`, paid models allowed on the key
  show `API key`, and others show `not enabled on this key`.

The loader computes `spending(membership, modelId)` before every signed request. A locked model is
refused locally with HTTP 403 `model_not_in_plan` and never reaches the API.

## Usage card

`auth.usage` calls signed `GET /panel-api/plans/usage` (20 second cache) and maps:

- `plan.windows[]` (`five_hour`, `week`, `month`) to USD windows with `usedUsd`, `limitUsd`,
  `resetsAt`, percent `used` and localized names (`5-hour`, `Weekly`, `30-day`),
- `plan.name`, `plan.ends_at` and the email as the plan header,
- `balance_micro / 1e6` as a `Balance` line in USD,
- an informational `Free models` window: `Shared daily pool, resets 00:00 UTC`. If a call returns
  `free_limit_reached`, the window flips to `Used up today, resets 00:00 UTC` using the cached
  `resets_at` for the rest of the UTC day.

`model_not_free` and `kavun_code_only` refresh membership and re-label the model as locked without
marking the account expired.

## How requests are signed

Every device request to `POST https://api.kavun.one/code/v1/chat/completions` carries:

- `Authorization: Bearer <device pass>`, `x-kavun-source: free|plan|balance`,
  `x-kavun-app: KavunCode/<appVersion>`,
- `x-kavun-device`, `x-kavun-time` (unix seconds plus learned server offset), `x-kavun-nonce`
  (18 random bytes, base64url), and `x-kavun-signature`, an Ed25519 signature over nine lines:

```
kavun-code-v1
METHOD
/code/v1/chat/completions
DEVICE_ID
TIME
NONCE
SOURCE
sha256(pass)
sha256(exact request body bytes)
```

The body is serialized once; the bytes that are signed are the bytes that are sent. 2xx responses
(including SSE streams) pass through untouched. `clock_skew`, `pass_expired`, `device_required` and
`signature_used` retry once with a fresh signature (and a renewed pass when needed). `redirect` is
always `"error"`. `/responses` is not evidenced upstream, so it is refused locally with HTTP 501
`responses_not_supported`.

Error codes are mapped as follows: `device_revoked`, `bad_signature`, `device_required` -> 401 with
`X-Magpie-Sign-In: expired`; `account_suspended` -> 403; `free_limit_reached` -> 429 with a capped
`retry-after` and the exhausted free window; `model_busy` -> 429/503 with a short `retry-after`;
`plan_limit_reached` -> 429 with the window in the message; `plan_required`,
`model_not_in_plan`, `kavun_code_only`, `model_not_free` -> 403 without expiring sign-in;
`insufficient_balance`, `deposit_required` -> 402; HTTP 413 and context-length 400 -> 400 with the
upstream message.

## Options

`magpie plugin options kavun '<json>'` accepts:

```json
{
  "lang": "auto",
  "debug": false,
  "appVersion": "0.9.7",
  "cliConfigPath": ""
}
```

- `lang`: `auto`, `en` or `zh` for plugin-facing strings.
- `debug`: also print plugin logs to stderr.
- `appVersion`: pinned protocol version sent as `app_version` on enrollment and
  `x-kavun-app: KavunCode/<appVersion>`. Bump it when Kavun releases a new CLI and the panel
  requires the new version. Run `kavun update` (or reinstall from `https://kavun.one/install.ps1`)
  to check the current CLI version.
- `cliConfigPath`: explicit path to `kavun-cli-settings.json` for CLI import (empty uses the default
  platform path).

Advanced options: `deviceName` (default `Magpie`), `siteOrigin`, `apiOrigin`.

## Testing

```bash
npm test          # contract + fake-panel E2E, writes artifacts/e2e-offline-*.json/.md
npm run e2e       # live checks, writes artifacts/e2e-live-*.json/.md
npm run e2e -- --email you@example.com --password '...' --chat
npm run probe     # public catalog probe; add --email/--password or --from-cli for signed checks
```

The fake panel in `test/fake-kavun.mjs` independently verifies Ed25519 signatures, nonce reuse,
clock skew, `x-kavun-source` and `x-kavun-app` exactly like the bundle describes. E2E scenarios
cover free streaming, pass expiry mid-run, `free_limit_reached`, plan tier gating, API-key
`kavun_code_only`, device limit 409 + replacement, revoked device, clock skew and signature replay,
CLI import, appVersion override and all mapped error statuses.

## CI

`.github/workflows/ci.yml` runs on push and pull requests: `node --test --test-reporter=spec` on
Linux and Windows with Node 20/22/24 plus macOS with Node 22 (offline E2E artifacts uploaded),
`prettier --check`, an `npm pack` tarball load check, and a Bun smoke load of the entry.

`.github/workflows/live.yml` runs daily and on `workflow_dispatch`: `scripts/probe.mjs` and public
`scripts/e2e.mjs` checks, with artifacts uploaded. Dispatching with `chat=true` also runs the
authenticated live E2E against `KAVUN_EMAIL` and `KAVUN_PASSWORD` secrets in the `kavun-live`
environment. Each authenticated run enrolls a new `Magpie` device, so it can hit the 3-device limit.

## Risks and limits

- Kavun Code is not on npm; this plugin reimplements the HTTP protocol of CLI 0.9.7. Any panel
  change (new header, new signing field, a `/code/v1` path change) breaks it. `appVersion` is a
  one-line option bump, but protocol changes may need a plugin update.
- `/code/v1/responses` and embeddings on the signed path are unverified and intentionally not
  guessed.
- `/plans/usage` fields are known from the CLI parser and the bundled fixtures, not from a live
  account in this workspace pass. Run `npm run probe -- --email ... --password ...` to validate
  against your account.
- Automating email + password sign-in from a third-party plugin is outside the desktop sign-in
  flow. Kavun's terms forbid bypassing usage limits and reselling raw API access. Using your own
  account is personal use, but device revocation or account action is your risk. Importing an
  existing CLI device avoids reusing the password.
- Free-plan prompts may be retained and used for training by the upstream provider. Credentials
  live in Magpie's plaintext `plugin-auth.json`. `maxConcurrency` is 2 because the free pool is
  shared and capacity-limited.
