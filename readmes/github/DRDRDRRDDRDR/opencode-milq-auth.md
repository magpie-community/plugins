# opencode-milq-auth · FreeMilk (Milq AI) for magpie

magpie / OpenCode provider plugin for **FreeMilk (Milq AI)**, signed in with Google and talking straight to the vendor — no local `freemilk-bridge`, no 9Router, no extra process.

```
agent → magpie gateway → this plugin → ai.milq.ai/chat/completions
                          ↑ api.milq.ai (sign-in, token, catalog, balance)
```

Only one existing magpie plugin speaks FreeMilk: `PXIAOHE/opencode-freemilk-auth`, and it is a thin proxy in front of `keicodex/freemilk-bridge`, which needs session material captured from the FreeMilk iOS app. This one does the sign-in itself.

## Status: the flow is ported, the live sign-in is not verified by me

What was checked against the live service on 2027-01-02, without an account:

| probe | result |
|---|---|
| `POST https://api.milq.ai/auth/google` with the five client headers + a fake `identity_token` | `401 {"detail":"Invalid Google identity token"}` — the client gate lets us through, the token check refuses the fake one |
| the same with only `User-Agent`, or with no app header at all | `403 {"detail":"This client is not supported. Please use the Milq iOS app."}` — so the five headers, not the token, are what the client gate checks |
| `GET /auth/models` with a fake bearer token | `401 {"detail":"Invalid or expired access token"}` |
| `POST https://oauth2.googleapis.com/token` with the app's client id and a bogus code | `400 invalid_grant: Malformed auth code` — the client id and redirect are accepted by Google |
| `ai.milq.ai/chat/completions` with a fake token | `401` |

So the client gate and the Google client registration are real, and nothing rejects the requests the plugin makes before the credential check. **Nobody has completed a full sign-in with a real Google account yet**, so a live login can still fail on things this table cannot show (per-account enrolment, IP binding, a token audience check). Treat the first real login as the experiment, not the confirmation.

## Install

```sh
magpie plugin add github:DRDRDRRDDRDR/opencode-milq-auth
magpie plugin login milq
```

In the app: 插件 → 添加插件 → paste `github:DRDRDRRDDRDR/opencode-milq-auth`, then sign in to **FreeMilk**.

## Signing in

Two methods, same exchange, different way of getting the redirect back.

### 1. Google 登录（浏览器自动回跳）— the default

Google's client for FreeMilk only redirects to its own URL scheme
`com.googleusercontent.apps.311745113120-…:/oauth2callback`. A desktop browser
has no program for that scheme, so before 0.2.0 it gave up and searched
google.com for the address — the "it jumps to Google" bug. Loopback, the
out-of-band code flow and a device code are all refused by Google for this
client (verified: *the loopback flow has been blocked*, *the out-of-band (OOB)
flow has been blocked*, `invalid_client: Invalid client type`), so the scheme
is the only way back.

What this method does:

- registers the scheme for the current user only,
  `HKCU\Software\Classes\com.googleusercontent.apps.311745113120-…`, pointing
  at `%TEMP%\opencode-milq-auth\capture-callback.ps1` (hidden PowerShell, one
  line: keep the address that starts with this scheme, write it to
  `callback.txt` beside the script);
- after consent the browser hands the address to that handler and
  `authorize()` polls the file — no copy, no paste;
- only the callback carrying this attempt's `state` is accepted; a leftover
  from an earlier attempt is ignored;
- a handler some other program already registered is left alone, and the
  method then fails fast with a message telling you to use method 2.

The registry value is per-user and nothing else is touched. To undo:
`reg delete "HKCU\Software\Classes\com.googleusercontent.apps.311745113120-qptt8h4kcsb3p2tbd8bpg3n9etvjf3km" /f`.

### 2. Google 登录（粘贴回调地址）— fallback

For non-Windows, or when the registry write is refused. After consent the
browser lands on an error page; copy the `oauth2callback?code=…` address from
the address bar (or from history), paste it into magpie. A bare code works too.

### The exchange itself

The plugin swaps the code for a Google ID token, posts that to
`api.milq.ai/auth/google`, stores the Milq access + refresh tokens and reads
the profile.

There is no PKCE state file: the code verifier rides inside OAuth `state` on
the consent URL, so a plugin host restart between steps cannot lose it.

Sign in once per FreeMilk account. Each sign-in becomes one magpie account, and magpie's own failover rotates between them.

## Chat

- **API**: `https://ai.milq.ai/chat/completions` — plain OpenAI chat completions, so the plugin declares `@ai-sdk/openai-compatible` and magpie's gateway converts Anthropic / Responses / Gemini requests into that shape first.
- **`x-milq-mode`**: the vendor refuses a chat that omits it, and the value is per account. The plugin reads `GET /auth/models` for the account, caches it for 10 minutes, and sets the mode of the exact model asked for. A model the account's catalog does not list gets a `404 model_not_found` with the models that account does have — not a `401`, so magpie does not mark the account as signed out.
- **Models**: whatever `GET /auth/models` reports with `api_format: chat_completions`, with the vendor's context window, image support and tier. The provider declares a small display-only list for the moment before the first catalog read.
- **Reasoning**: models that reason get `low` / `medium` / `high` variants, sent as `reasoning_effort`.

## Usage card

`GET /auth/me/balance` becomes one window: what is left of the daily allowance (`initial_free_balance + periodic_free_balance + subscription_balance + purchased_balance`) against `daily_allowance`, in the vendor's own unit, **sips**, with `next_refill_at` as the reset time.

## Where the sign-in is kept

magpie keeps it in `~/.config/magpie/plugin-auth.json` (mode 600), the same file as every other provider. The plugin writes no token anywhere else and logs none: a vendor error message is passed on after the `Bearer …` pattern has been redacted away.

Fields stored per account: `access`, `refresh`, `expires`, `deviceId` (a random UUID sent as `X-Device-Id`), `uid` (the Milq account id), `email`, `name`.

## Renewal

`auth.refresh` calls `POST /auth/refresh` with the stored refresh token one minute before `expires`; magpie serializes that across its own processes. A `401` / `403`, or a message about an invalid or expired refresh token, throws with `signIn: "expired"` so magpie marks the account instead of retrying forever.

If Milq answers a login without a refresh token, the access token fills both slots — magpie only files an OAuth account that carries a refresh token. Such an account has to be signed in again when the access token ends.

## Options

| variable | default |
|---|---|
| `MILQ_API_BASE` | `https://api.milq.ai` |
| `MILQ_CHAT_BASE` | `https://ai.milq.ai` |
| `MILQ_GOOGLE_TOKEN_URL` | `https://oauth2.googleapis.com/token` |
| `MILQ_CALLBACK_DIR` | `%TEMP%\opencode-milq-auth` (the handler's script, the `callback.txt` it writes, and the registry command) |
| `MILQ_SKIP_REGISTER` | unset; `1` makes the tests skip the registry write while still writing the handler script |

They exist for tests, for a proxy or mirror in front of the vendor, and for pointing the callback folder elsewhere.

## What was verified on a real machine (2027-01-02)

- `Start-Process 'com.googleusercontent.apps.311745113120-…:/oauth2callback?code=HANDOFF_TEST&state=abc.def'` → Windows ran the registered handler and wrote the address verbatim to `callback.txt`.
- `authorize()` with the real registry wrote `HKCU\Software\Classes\com.googleusercontent.apps.311745113120-…\shell\open\command` and the handler script.
- A real browser's consent page opens with the full URL (Google answers 302 into sign-in, not `redirect_uri_mismatch`).
- Not verified: a complete consent with a real Google account (no account was used).

## Tests

```sh
node --test test/
```

They run against a stubbed `fetch`: callback parsing, the consent URL, JWT claim reading, catalog filtering, model entries, the balance window, the header set, both sign-in methods (including the handler's file finishing the sign-in and a stale callback being ignored), the `x-milq-mode` path (set / missing model / catalog down), `provider.models` fallback, and token renewal.

## Compatibility

- magpie ≥ the release that documents `auth.refresh` (`0.1.684`) — older ones ignore the hook, so the plugin then relies on the next request's `401`.
- Loads in plain OpenCode too: the extra magpie hooks (`auth.usage`, `auth.refresh`) are ignored there.

## Why this exists, and the risk

FreeMilk is ad-funded: the app shows ads and the daily allowance pays for the models. `keicodex/freemilk-bridge` states plainly that FreeMilk's terms prohibit extracting provider information, that accounts are born inside the iOS app with an Apple DeviceCheck token, and that a bridge carries account-termination risk.

This plugin does not touch the iOS attestation path, does not create accounts, and pools nothing: it is the same Google sign-in the app's own client registration allows, one account at a time, in your own magpie. Whether Milq accepts a non-app client for a *new* account is exactly what the table at the top cannot tell you. Use your own accounts and judge the risk yourself.

## Credits

The client constants (Google client id, its custom-scheme redirect, the app user agent and version headers) and the wire flow were read from two MIT projects:

- [caigee-cmd/cli2api](https://github.com/caigee-cmd/cli2api) — `internal/providers/freemilk`
- [yanstd888/9routerx](https://github.com/yanstd888/9routerx) — `internal/providers/freemilk`, `internal/proxy/executor/freemilk.go`

MIT.
