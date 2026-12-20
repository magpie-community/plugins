# opencode-qwenwork-global-auth

**QwenWork Global** (千问办公国际版, [qwenwork.ai](https://qwenwork.ai)) for
[Magpie](https://usemagpie.ai) and OpenCode.

This package started as a fork of
[`@magpie-community/opencode-qoder-auth`](https://www.npmjs.com/package/@magpie-community/opencode-qoder-auth)
0.2.63 with a `qwenwork-intl` site preset. The international site now uses
QwenWork's desktop API instead of the old COSY chat endpoint, so the plugin is
an **upstream adapter for Magpie**, not a second gateway.

## Install in Magpie

From GitHub:

```sh
magpie plugin add github:qihang518887/opencode-qwenwork-global-auth
magpie plugin login qwenwork-intl
```

Or from a local checkout (Magpie loads the directory directly):

```sh
magpie plugin add /path/to/opencode-qwenwork-global-auth
magpie plugin login qwenwork-intl
```

After updating the files, restart Magpie completely (including the tray
process) and refresh the provider. The plugin id remains `qwenwork-intl`.

> **npm note:** `opencode-qwenwork-global-auth@0.2.0` on npm is the earlier
> release and does not include the desktop protocol or credit-balance fixes.
> Until `0.3.0` is published, install the plugin from this GitHub repository.

## What the plugin does

| Responsibility | Owner |
|---|---|
| QwenWork OAuth sign-in, token refresh and credential storage | Plugin + Magpie auth storage |
| Signed-in desktop model catalog (`/api/desktop/chat-modes`) | Plugin |
| Declaring each model's native protocol (`api.npm`) | Plugin |
| Client request/response conversion for Chat, Responses and Anthropic Messages | **Magpie gateway** |
| Short-lived MaaS session credentials (`/api/desktop-sessions`) | Plugin |
| Forwarding already-converted requests to the MaaS `base_url` | Plugin |
| Account context, credit balance and wallet pools | Plugin reads, Magpie displays |
| Routing, retries, usage UI and protocol translators | **Magpie** |

The plugin does **not** implement its own Chat-to-Anthropic or Chat-to-Responses
translators. It forwards Magpie's native request body to the matching endpoint
on the MaaS base URL returned by the session API.

### Native protocol mapping

The signed-in desktop catalog's `format` selects the SDK declaration:

| Desktop catalog `format` | `api.npm` declared to Magpie | MaaS endpoint |
|---|---|---|
| `openai/chat-completions` | `@ai-sdk/openai-compatible` | `/v1/chat/completions` |
| `openai/responses` | `@ai-sdk/openai` | `/v1/responses` |
| `anthropic/messages` | `@ai-sdk/anthropic` | `/v1/messages` |

Disabled entries and unsupported formats (for example Gemini-only entries) are
not published. There is no static pre-sign-in model list: Magpie shows the
models from the signed-in desktop catalog. Anthropic routes receive
`anthropic-version` (default `2023-06-01`) and `anthropic-beta` when Magpie
supplies it.

### Desktop transport

- Uses the desktop 2.5.1 headers (`2.5.1-26120807`) and the global OAuth client.
- Reads the signed model catalog from `/api/desktop/chat-modes`.
- Mints one short-lived MaaS token per account and conversation session via
  `POST /api/desktop-sessions`; concurrent callers share an in-flight mint.
- Caches sessions until shortly before expiry, and retries once with a fresh
  token when MaaS answers `401`.
- Sends the MaaS token only to the HTTPS `base_url` returned by the session
  API. The long-lived QwenWork credential is not sent to MaaS.
- Retries a global-edge HTML verification page once without a proxy; the
  process proxy environment is restored immediately after the fetch call.

### Credits and wallets

The usage hook reads the full account context:

```text
/api/v1/adapter/user/account-context?include=user,plan,quota,page,data_sharing
```

For personal accounts it also reads:

```text
/api/v1/adapter/user/wallets
```

Wallet balances support both `total_balance` and `totalBalance`, and numeric
strings are accepted. When `quota.remaining` is absent, valid wallet balances
are summed. A real zero balance is shown as zero; missing data or a failed
wallet lookup is reported as unavailable/failed instead of "no credits".
Wallet lookup failures fall back only when the account context already has
enough numeric data for a balance or usage window.

## Repository layout

| File | Purpose |
|---|---|
| `index.mjs` | Shared plugin implementation (fork of upstream 0.2.63 with the global desktop site) |
| `opencode.mjs` | OpenCode 1.x entry; exports only `QwenWorkIntlAuthPlugin` |
| `opencode2.mjs` | Upstream's OpenCode 2.x entry, unchanged |
| `scripts/desktop-test.mjs` | Offline regression tests with mocked HTTP: catalog, protocols, sessions, wallets |
| `scripts/verify.mjs` | Live unauthenticated checks of the global OAuth gateway and site configuration |
| `package.json` | Package metadata, icon and repository URL |

The CN sites inherited from upstream remain in `index.mjs`; this repository's
changes target `qwenwork-intl`.

## Tests

Offline (no account, no network):

```sh
node scripts/desktop-test.mjs
```

This checks catalog filtering, native SDK mapping for all three formats,
verbatim forwarding of Responses/Anthropic bodies, the Anthropic header,
session reuse, `401` re-mint, wallet fallback, string balances, real zero and
failure states.

Live unauthenticated gateway checks (network required):

```sh
node scripts/verify.mjs
```

Real sign-in and chat are intentionally not automated here; they require a
QwenWork Global account and browser authorization. Credentials are kept by
Magpie, never in this repository.

## Credits and licence

The original QwenWork CN and Qoder protocol work comes from
[`@magpie-community/opencode-qoder-auth`](https://www.npmjs.com/package/@magpie-community/opencode-qoder-auth)
by yetone, which credits
[CLIProxyAPI](https://github.com/ufec/CLIProxyAPI)'s Qoder support. The
desktop v2 catalog, MaaS session flow, native multi-protocol routing and
wallet handling were aligned with the local QwenWork2API reference and
QwenWork's desktop gateway. The desktop client protocol was also studied in
the published QwenWork desktop build. See `LICENSE` and `LICENSE-CLIProxyAPI`.
