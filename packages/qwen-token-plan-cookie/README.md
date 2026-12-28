# Qwen Token Plan (Cookie) · API Key models + console Cookie usage

One Magpie provider, `qwen-token-plan-cookie`, with two sign-in methods:

| Method | What it is for | Credential |
|---|---|---|
| **Token Plan API Key** | The normal model account: validate the key, discover its text models and serve Chat / Anthropic requests | Token Plan API Key |
| **官网 Cookie（只读额度）** | Read the plan, usage windows and reset times shown by the signed-in console | A Cookie the user deliberately copies from that console |

The provider's name is **Qwen Token Plan (Cookie)**. The API Key is the first sign-in
method and the ordinary account; the console Cookie is a separate second
method that reads only Token Plan usage. This package does not replace
Magpie's built-in `qwen` or `qwen-token-plan`, move an existing account,
enable a model, or change model order. Discovery is not activation: a model
appearing in the available catalog is not selected by this package.

## Why a separate community package?

Magpie's built-in `qwen-token-plan` already offers API-key models and can read
usage through the official QianWen CLI device authorization. This package's
narrow alternative is **a user-pasted web-console Cookie for that read-only
usage**, alongside the API-key sign-in on the same provider page. It is not a
claim that Cookie authorization is more durable, an official new capability,
or a replacement for the built-in CLI path.

This follows QianFan's data ownership: API keys serve models; the independent
console session reads plan usage. Magpie's built-in QianFan editor also has a
core-managed Cookie field outside its account list. The community plugin
protocol does not expose that field, so this package offers the Cookie as a
second sign-in method on the same provider instead. It does not patch Magpie's
core or claim to reproduce QianFan's core-specific UI.

## Add API Key and Cookie on the same page

1. Install this package and open **Qwen Token Plan (Cookie)** in Magpie.
2. Choose **Token Plan API Key** and paste a dedicated
   `sk-sp-…` key from the official console. Magpie owns this native key
   credential; the plugin reads the official `GET /models` to discover and
   check its models.
3. Add another account and choose **官网 Cookie（只读额度）**. Paste the Cookie
   you copied from your own signed-in console.

The two methods can be added in either order. The Cookie account returns an
explicitly empty model list; the API-key account supplies its dynamically
discovered models. Magpie's actual plugin host merges those per-account lists,
so a Cookie added first does not leave the provider with no models. The
request loader independently refuses a Cookie account even if account routing
is manually misconfigured.

The API-key account's usage card only reports model discovery. It does not
pretend that an API Key reveals the subscription's Credits; add the Cookie
account for that separate read-only source.

## Official model APIs

- Chat Completions: `https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1`
- Anthropic Messages: `https://token-plan.maas.qianwenaiapi.com/apps/anthropic`

Magpie applies a loader's base to both protocols. This package therefore
rewrites only its two exact Messages paths on the official host, keeping their
query strings and streaming bodies. Other paths are not rewritten.

The neutral catalog order follows Magpie's current built-in Token Plan
provider. Live discovery keeps the documented text-chat models `/models`
names, and also a chat model the catalog doesn't know yet (a `qwen<N>`,
`deepseek-`, `glm-`, `kimi-` or `minimax-` id), offered under its id as
text-only with no reasoning choices until the catalog names it. Image
generation, audio, video, realtime, omni, embedding, rerank, OCR and VL
models are never put on a chat endpoint. Capabilities, limits and reasoning
choices come from a checked public-catalog snapshot and may need updating
when the vendor changes them.

## Read usage with a console Cookie

1. Open the [official Token Plan usage page](https://platform.qianwenai.com/home/analytics/token-plan/individual) in a browser where **your own account** is signed in.
2. Open Developer Tools → Network and refresh the page.
3. Select a request to a `qianwenai.com` host and copy its complete **Cookie request header** value.
4. Choose **官网 Cookie（只读额度）** and paste it.

The package performs a real read-only usage query before saving the Cookie.
It never reads another browser's cookie database, automates a login, solves a
captcha, or attempts to extend a server-side session beyond its validity.

The console exchanges the Cookie for a short-lived query token, then reads
usage and optional subscription/plan-limit information. The card includes only
windows actually returned by that account. If it returns only monthly usage,
only monthly usage is shown; the plugin does not invent weekly or five-hour
windows. Approximate remaining Credits are calculated from the official used
ratio and plan limit and labelled **约剩**. Missing subscription or limit
answers never become zero.

The Cookie does not make the official session permanent. A 401/403, HTML login
page or empty response marks the sign-in as expired. The card action opens the
official usage page. No background login service or third-party usage fallback
is installed.

## Credential boundaries

- API Keys go only to the official model host; Cookies go only to
  `platform-home.qianwenai.com` and `cs-data.qianwenai.com`.
- The Cookie account has no inference loader, and its Cookie is never added
  to model-list or model requests. The API Key is never added to console usage
  requests.
- Magpie stores sign-ins in its normal plugin auth storage. This package
  stores no additional credential file and logs no Cookie, query token,
  API Key or upstream response body.
- Usage redirects are refused. Only valid same-site `Set-Cookie` updates are
  merged: an unrelated `Domain=` is never accepted.
- Signing out or removing one account does not sign out the other or modify
  existing built-in Qianwen settings.

## Install from a checkout or package

```sh
magpie plugin add ./packages/qwen-token-plan-cookie
# Or unpack a locally built archive and install its package directory:
tar -xzf magpie-community-opencode-qwen-token-plan-cookie-auth-0.4.1.tgz
magpie plugin add ./package
```

Then choose the sign-in methods above. A local archive does not publish the
package to npm or submit it to the community marketplace.

## Development and isolated verification

```sh
bun test packages/qwen-token-plan-cookie/index.test.mjs
bun scripts/check.mjs qwen-token-plan-cookie
```

Fixtures contain synthetic credentials and never read Magpie's real auth
store or a browser. The opt-in host integration runs Magpie's real Bun
JSON-RPC host in a temporary HOME with a deterministic synthetic fetch. It
checks both sign-in orders, account-specific model lists, usage, and refusal
of Cookie-account loading and its actual request-fetch path. It neither
accesses the real network nor touches production configuration:

```sh
RUN_MAGPIE_HOST_TEST=1 \
MAGPIE_HOST_PATH=/path/to/magpie/internal/plugin/host.js \
MAGPIE_BUN_PATH=/path/to/bun \
bun test packages/qwen-token-plan-cookie/host.test.mjs
```

Sandbox tests alone are not live-account or production-UI acceptance. Report
those separately only after actually performing them.

See the community PR for verification evidence and the explicitly pending
multi-day Cookie observation.

## Official references

- [Token Plan overview](https://platform.qianwenai.com/docs/token-plan/personal/token-plan-personal-overview)
- [Other supported developer tools and endpoints](https://platform.qianwenai.com/docs/developer-guides/clients-and-developer-tools/other-tools)
- [Magpie provider plugin development](https://github.com/yetone/magpie/blob/main/docs/subsystems/provider-plugins.md)
