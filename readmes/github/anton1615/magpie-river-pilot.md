# magpie-river-pilot

River Pilot's **River account** route (`services.river.ai/river-pilot/v1`) as a Magpie provider plugin.

> [!WARNING]
> **Account suspension risk — read before using.**
> During testing, this plugin caused the test River account to be **suspended/disabled**: the first inference request returned `HTTP 403 client_required` ("Free usage requires the official River Pilot app."), and the OAuth session was revoked shortly afterwards (`GET /models` → 401, token refresh → `invalid_grant` / "This sign-in has ended").
> **Live end-to-end testing was therefore not completed.** Using this plugin may get your River account suspended, restricted, or terminated. Use it at your own risk. This project is unofficial and not affiliated with River AI.
> 測試過程中曾造成測試帳號停權，因此未完成實機測試；使用本插件有機率造成停權，請自行評估使用。

This plugin connects [Magpie](https://usemagpie.ai) to the same River OAuth route River Pilot itself uses when you choose **Continue with River** (the launch offer's free Kimi 3.1 Pro). It is separate from the community `river` plugin, which signs with a pay-as-you-go `rv_…` API key against `api.river.ai/v1`.

## Status

- **Unit tests**: 29 tests pass (`bun test`), covering PKCE, OAuth discovery, code exchange, token refresh, pasted-callback handling, request translation, model-list filtering, and usage windows.
- **Plugin load**: loaded by Magpie as provider `river-pilot` with `magpie plugin ls` showing one model.
- **Live inference**: **not verified**. The test account was suspended during the first live attempt (see warning above). Do not treat this plugin as production-ready.

## Features

- **OAuth 2.0 authorization code + PKCE (S256)** with the public client id `river-pilot` and issuer `https://services.river.ai/river-pilot`.
- **Headless sign-in fallback**: if the browser cannot reach the loopback redirect on a remote Magpie host, paste the full `http://127.0.0.1:<port>/auth/callback?...` URL back at the Magpie prompt; state and issuer are validated.
- **Token refresh**: rotating refresh-token support with a 60-second renewal lead; a 401 marks the account as expired (`x-magpie-sign-in: expired`).
- **OpenAI Responses API only**: uses `@ai-sdk/openai` against `/river-pilot/v1/responses` with the River User-Agent `river-pilot/<build>`. Forces `store: false` and `include: ["reasoning.encrypted_content"]` when the caller leaves them unset.
- **Live model list**: filters `owned_by: anthropic` and `owned_by: gemini` rows because those models are served on other River wire APIs (Messages / Interactions), which this plugin does not implement. Falls back to the launch-offer bootstrap row (`moonshotai/Kimi-K3.1-Pro`) when the listing is empty.
- **Usage windows**: reads `GET /river-pilot/v1/account/limits` and maps percentage windows to Magpie quotas.
- **Multi-account**: `auth.single = false`; each OAuth sign-in is stored as its own account.

## Limitations

- Only the **Responses** protocol is forwarded. Models requiring River's Messages or Interactions protocols are excluded from the model list.
- River's browser sign-in page currently offers **Continue with Google** only (no email login or magic-link form).
- The free Kimi offer is tied to River's **official app** and to **data sharing** on the River account. The plugin does not enable sharing or impersonate a full official app; this is the likely reason the test account was flagged.
- If the account has not enabled data sharing, River may refuse requests with `403 sharing_required` or `trace_sharing_required` before any of this plugin's inference path matters.

### Data sharing endpoint (for reference)

River's own client reads and updates the sharing switch at:

- `GET https://services.river.ai/river-pilot/v1/account/sharing` with the OAuth bearer token
- `PUT https://services.river.ai/river-pilot/v1/account/sharing` with JSON `{"enabled": true, "version": <from GET>, "account": <from GET>, "epoch": <from GET>}`

`version`, `account`, and `epoch` must be copied from the latest `GET`; conflicts return `409 account_changed`, `version_changed`, or `offer_changed` with the current state. This plugin never changes the sharing setting automatically.

## Protocol summary

| Purpose | Request |
| --- | --- |
| Issuer metadata | `GET https://services.river.ai/.well-known/oauth-authorization-server/river-pilot` |
| Authorize page | `https://services.river.ai/river-pilot/oauth/authorize` (`response_type=code`, `client_id=river-pilot`, loopback `redirect_uri`, S256 challenge, `state`, no scope) |
| Code exchange / refresh | `POST https://services.river.ai/river-pilot/oauth/token` (form-encoded; `client_id=river-pilot`, `code_verifier` + `device_name`, or `refresh_token` + `device_name`) |
| Models | `GET https://services.river.ai/river-pilot/v1/models` |
| Inference | `POST https://services.river.ai/river-pilot/v1/responses` |
| Usage limits | `GET https://services.river.ai/river-pilot/v1/account/limits` |
| Launch offer (no auth) | `GET https://services.river.ai/river-pilot/v1/offer` |

Notes from the official client source and released package:

- Loopback callback path: `/auth/callback`; the `state` must match and RFC 9207 `iss` must equal the issuer when the server advertises `authorization_response_iss_parameter_supported`.
- Every inference request sends `Authorization: Bearer <access_token>` and `User-Agent: river-pilot/<build>`. The published Linux deb used as reference reports build id `261219-33c0303f`; override with `RIVER_PILOT_BUILD` if needed.
- `POST /river-pilot/v1/chat/completions` answers **404**; Magpie's Chat Completions endpoint is translated to the Responses API by the OpenAI Responses SDK.
- Typical Responses request body: `{model, input, tools, tool_choice, parallel_tool_calls, stream: true, store: false, include: ["reasoning.encrypted_content"], reasoning?: {effort, summary: "auto"}, instructions?, prompt_cache_key?}`.

## Install

```sh
magpie plugin add github:anton1615/magpie-river-pilot
```

Or from a local checkout:

```sh
magpie plugin add /path/to/magpie-river-pilot
```

Sign in:

```sh
magpie plugin login river-pilot --no-open
```

1. Open the printed URL in a browser and continue with Google.
2. If the browser lands on a `127.0.0.1` callback address that cannot load (remote/headless Magpie host), copy the **whole** address and paste it at the Magpie prompt.

After signing in, Magpie may not expose the model to the gateway until it is picked:

```sh
magpie provider models river-pilot +moonshotai/Kimi-K3.1-Pro
```

Model ids are addressed as `river-pilot/moonshotai/Kimi-K3.1-Pro`.

## Development

```sh
bun test
node --check index.mjs
npm pack --dry-run
```

Files:

- `index.mjs` — plugin implementation (OAuth, loader, model list, usage).
- `index.test.mjs` — Bun tests.

## Credits and license

- Protocol behavior was documented from the open-source [riverai-org/river-pilot](https://github.com/riverai-org/river-pilot) client (Apache-2.0) and its published Linux package.
- This project is an independent integration and is **not affiliated with or endorsed by River AI**.
- License: MIT (see `LICENSE`).
