# Qwen Token Plan · API Key models + console Cookie usage

One package with two deliberately separate Magpie providers:

| Provider | What it is for | Credential |
|---|---|---|
| `qwen-token-plan-api` | Discover and serve the account's text models | Token Plan API Key |
| `qwen-token-plan-cookie` | Read Token Plan usage, plan and reset time | Signed-in console Cookie; optional separate read-only fallback token |

This is not a replacement for Magpie's built-in `qwen` or `qwen-token-plan`
provider, its CLI sign-in, or its model settings. Installing this package
does not move an existing account, enable a model, or change model order.

The two providers are separate because Magpie uses the first account's model
list for the provider. Mixing a usage-only Cookie into a model provider would
leave it with no models and could send a session credential on inference.

## Model entry: API Key

1. Create a dedicated Token Plan API Key in the official console.
2. Choose **Qwen Token Plan (API) → Sign in** and paste the key.
3. Select only the models you want in Magpie's normal provider editor.

The plugin validates the key with a real `GET /models` before saving it.
It requests the live model list on refresh and filters it to the documented
text-chat catalog. Image generation, audio, video-generation and withdrawn
models are not put on a chat endpoint.

Official upstreams:

- Chat Completions: `https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1`
- Anthropic Messages: `https://token-plan.maas.qianwenaiapi.com/apps/anthropic`

Magpie applies a loader's base to both protocols. This package therefore
rewrites only its two exact Messages paths on the official host, keeping
their query strings and streaming bodies. Other paths are not rewritten.

`qwen4-max`, `qwen3.8-max` and `deepseek-v4.1-flash-1017` were verified on
both APIs, including tool calls. The account used during development accepted
`auto` on Chat but rejected it on Messages with `Workspace access denied`;
the package consequently declares Chat only for `auto`.

The live account returned 14 supported text models at verification time.
Discovery is not activation: `qwen3.7-plus` can appear in the available
catalog but is never selected or enabled by this package. All capabilities,
limits and reasoning choices come from a checked public-catalog snapshot;
they may need updating when the provider changes its catalog.

## Usage entry: console Cookie

1. Open the [official Token Plan usage page](https://platform.qianwenai.com/home/analytics/token-plan/individual) in a browser where **your own account** is signed in.
2. Open Developer Tools → Network and refresh the page.
3. Select a request to a `qianwenai.com` host and copy its complete **Cookie request header** value.
4. Choose **Qwen Token Plan (Cookie) → Sign in** and paste it.

The package performs a real read-only usage query before saving the Cookie.
It never reads another browser's cookie database, automates a login, solves a
captcha, or attempts to extend a server-side session beyond its validity.

The official console currently exchanges the Cookie for a short-lived query
token, then reads usage and optional subscription/plan-limit information.
The card includes only windows actually returned by that account. If it
returns only monthly usage, only monthly usage is shown; the plugin does not
invent weekly or five-hour windows. Approximate remaining Credits are
calculated from the official used ratio and plan limit and labelled **约剩**.
Missing subscription or limit answers never become zero.

### Optional fallback

The second sign-in prompt accepts a separately issued token for the plugin
author's companion read-only service at `status.jimmycloud.cc`. Leave it empty
to use only the official Cookie. It is not a general-purpose Qianwen login
and is not needed for model calls.

When supplied, its token is verified before saving. The fallback is called
only after the primary official read fails. Its Credits, percentages, reset
time, freshness and consistency are checked; stale or invalid data is not
presented as live. The console Cookie and model API Key are **never** sent to
this service. Its approximately 30-minute observations are clearly labelled
as fallback data. Use of this optional service is subject to its own terms.

Neither the Cookie nor the optional token makes the official session
permanent. An expired session is marked for sign-in again; the card action
opens the official usage page. No background login service is installed.

## Credential boundaries

- API Keys go only to the official model host; Cookies go only to
  `platform-home.qianwenai.com` and `cs-data.qianwenai.com`.
- The two providers have separate Magpie authentication scopes. The API
  provider cannot read the Cookie provider's fallback token or Cookie.
- Magpie stores sign-ins in its normal plugin auth storage. This package
  stores no additional credential file and logs no Cookie, query token,
  API Key, fallback token or upstream response body.
- Redirects are refused for usage queries and forwarded model requests.
- Signing out or removing either account leaves the other account and all
  existing built-in Qianwen settings alone.

## Install from a checkout or package

```sh
magpie plugin add ./packages/qwen-token-plan-cookie
# Or unpack a locally built archive and install its package directory:
tar -xzf magpie-community-opencode-qwen-token-plan-cookie-auth-0.2.0.tgz
magpie plugin add ./package
```

Sign in to the API and Cookie providers independently. For source and release
status, see the repository registry entry. A local archive does not publish
the package to npm or submit it to the community marketplace.

For an npm/community-market installation, use the package name after its
reviewed publication:

```sh
magpie plugin add @magpie-community/opencode-qwen-token-plan-cookie-auth
```

## Development

```sh
bun test packages/qwen-token-plan-cookie
bun scripts/check.mjs qwen-token-plan-cookie
```

Fixtures contain synthetic credentials and never read Magpie's real auth
store or a browser. Live-account verification, when performed, must be
reported separately from these offline tests.

## Official references

- [Token Plan overview](https://platform.qianwenai.com/docs/token-plan/personal/token-plan-personal-overview)
- [Other supported developer tools and endpoints](https://platform.qianwenai.com/docs/developer-guides/clients-and-developer-tools/other-tools)
- [Magpie provider plugin development](https://github.com/yetone/magpie/blob/main/docs/subsystems/provider-plugins.md)
