# ZenMux Builder Plan & PAYG for Magpie

[![CI](https://github.com/niheaven/magpie-zenmux/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/niheaven/magpie-zenmux/actions/workflows/ci.yml)
[![Version](https://img.shields.io/github/package-json/v/niheaven/magpie-zenmux/main?label=version)](CHANGELOG.md)

English | [中文](README.zh-CN.md)

ZenMux Builder Plan and Pay As You Go for [Magpie](https://usemagpie.ai). One provider (`zenmux`) with native protocol routing, plan-filtered models, quota and balance cards, optional auto warm-up, and a configurable API origin.

Package: `magpie-zenmux` · Plugin name in Magpie: `ZenMux` · [Changelog](CHANGELOG.md)

## Contents

- [Install](#install)
- [Options](#options)
- [Models and protocols](#models-and-protocols)
- [Usage and auto warm-up](#usage-and-auto-warm-up)
- [Request handling](#request-handling)
- [Development](#development)
- [License](#license)

## Install

In Magpie → Plugins → Discover, install from the repository, or run:

```sh
magpie plugin add github:niheaven/magpie-zenmux
```

The provider card links to https://zenmux.ai; the Add sheet's API-key field links to https://zenmux.ai/platform/api-keys as **Get a key**.

Sign in with a Builder subscription key (`sk-subs-…` or `sk-ss-v1-…`) or a PAYG key (`sk-payg-…` or `sk-ai-v1-…`). The key prefix selects the plan: Builder gets plan-filtered models and 5-hour / 7-day quota windows; PAYG lists every model and shows the USD wallet balance.

The sign-in flow also asks for an optional **Management API Key**. Without it, quota and balance stay hidden while inference still works. Create one under **ZenMux Console → Management** (`sk-mg-v1-*`), or set `ZENMUX_MANAGEMENT_API_KEY` in the environment. The chosen plan is stored in `metadata.plan` for account rows. On **Sign in again** (Magpie ≥ v0.1.6831), leaving the Management key blank reuses the account's saved key; a typed one replaces it.

## Options

The **ZenMux options** panel under **Settings → Plugins** edits these plugin options with a form (origin, models.dev origin, passthrough, routing, fallback and daily warm-up times). It reads and writes the same plugin options as the JSON under **Plugins → Installed → Options** (or `magpie plugin options <name> '{…}'`). The suggested options in `package.json` (`magpie.options`) include a `_note` pointing to the panel. The provider page's Extra Usage and auto warm-up switches are provider options and stay on that page. Unknown keys fail loudly.

| Key | Default | Meaning |
| --- | --- | --- |
| `origin` | `https://zenmux.ai` | ZenMux API origin; all endpoints derive from it. |
| `modelsDevOrigin` | `https://models.dev` | Origin for optional models.dev metadata (`api.json`). |
| `dailyWarmupTimes` | `[]` | Local `HH:MM` times to start an idle Builder 5-hour window. |
| `routing` | none | ZenMux `provider.routing` for Chat Completions / Responses (priority, order, round_robin, least_latency). Messages and Gemini are not modified. |
| `fallback` | none | ZenMux `provider.fallback` for Chat Completions / Responses. |
| `passthrough` | `false` | Forward Claude Code Messages and Codex Responses requests to native-protocol models as raw bytes and headers; configured `routing` or `fallback` still rewrites the JSON body. |

### Using another origin

Set `origin` to another ZenMux-compatible mirror, gateway or proxy:

```json
{ "origin": "https://your-zenmux-endpoint.example" }
```

`origin` must be an absolute HTTPS origin without a path, query, fragment or credentials; HTTP is allowed only for loopback tests (`127.0.0.1`, `localhost`, `[::1]`). The host must serve the ZenMux inference paths, model lists, frontend catalog, plan catalog and Management API under that origin. Requests to other origins, disallowed paths and redirects are refused before keys are attached.

`modelsDevOrigin` follows the same rules and can point metadata reads at another host:

```json
{
  "origin": "https://your-zenmux-endpoint.example",
  "modelsDevOrigin": "https://your-metadata-mirror.example"
}
```

Only use an origin you trust: inference and Management API requests with their keys go there. The metadata read is anonymous and sends no key.

## Models and protocols

Models come from ZenMux's frontend model catalog, enriched by its OpenAI-compatible and Vertex model lists; optional models.dev metadata adds variants and capability flags. Models use their native protocol when ZenMux supports it:

| Model | Protocol | Path |
| --- | --- | --- |
| `anthropic/*`, `minimax/minimax-m3+` | Anthropic Messages | `/api/anthropic/v1/messages` |
| `openai/*` | OpenAI Responses | `/api/v1/responses` |
| `google/*` | Gemini | `/api/vertex-ai/v1` |
| other chat models | OpenAI Responses | `/api/v1/responses` |

Chat models also support protocol relays where ZenMux offers several protocols. Image, video, decision, speech, transcription, embedding and rerank models are listed with their appropriate capabilities; embedding and rerank models also carry Magpie's `serves` mark so they list and group under their kind whatever their id says. Models with ZenMux hosted web search carry `searchTool` on Responses or Messages; chat models expose ZenMux's `service_tiers` values. Requests also send `X-ZenMux-Prompt-Cache: on` through Magpie's `chat.headers` hook, enabling ZenMux automatic prompt caching for Claude models on Chat Completions and Responses.

Use **Fetch models** to refresh the ZenMux model lists immediately. For Builder, this also checks the plan catalog and, when a Management key is available, your current tier. Rate limits still apply.

Refresh requests run in parallel. Check the log or the **Model list** row on the usage card for unavailable sources. If a tier lookup fails temporarily, the plugin can reuse the last tier for that key pair for up to 30 minutes or until the plan expires, whichever comes first. A 401 or 403 clears the saved tier.

If a catalog refresh fails, the plugin reuses the last successful response from that source while the plugin stays loaded. With a Management key Builder accounts use their tier's model list; without one, the intersection of paid tiers is used. If the plugin cannot determine entitlements from the plan catalog, it reports only chat models, including multimodal models with text output. Magpie may keep the previous list and show the fallback reason. Video models carry a flattened price tag from ZenMux's live video pricing; free and discounted models are tagged in pickers.

## Usage and auto warm-up

The plugin caches quotas and balances for 5 minutes. Without a Management key, you can still send requests, but the card cannot show usage.

- **Builder** shows the 5-hour and 7-day quotas. Expand the account to see **5h details** and **7d details** when ZenMux reports them. For example, `742.8 Flows left · $1.88 equivalent used` means the Flows already used were worth $1.88. This amount is not an extra charge.
- **PAYG** shows the balance in USD. Magpie versions with card actions also offer **Top up** for PAYG and **Manage subscription** for Builder.

**Today** and **This month** summarize cost, requests and tokens. If the cost service is unavailable, you may see just request and token counts. If the summaries take too long, the card shows the quota or balance without them.

Magpie ≥ v0.1.7188 may label Builder as PAYG because the plugin signs in with an API key. If you use only Builder, set **Billing** to **Plan** in the provider’s advanced settings. This setting applies to the whole provider. It does not change your ZenMux subscription or quota.

Builder-only options:

- **Extra Usage via ZenMux** — provider switch under **Plugin options**; match the ZenMux console switch, routing the account as credits/aside while allowing overage.
- **Warm up now** appears on the Builder usage card in Magpie versions that support actions. It requires a Management key. Turn off Extra Usage in both the plugin and ZenMux, and confirm both keys belong to the same account. After confirmation, an eligible idle window can start with one short request that may consume quota. Automatic warm-up can stay off.
- **Auto warm-up 7-day window** / **Auto warm-up 5-hour window** — provider switches under **Plugin options**; send one short request when an idle window resets. State is kept in `zenmux-warmup.json` with hashed account refs, never when Extra Usage is on. Each switch has at most 3 retries and exponential backoff.
- **`dailyWarmupTimes`** — plugin option in the **ZenMux options** panel; start an idle 5-hour window at local times (1-hour slack).

## Request handling

- Gemini requests use ZenMux's Vertex path; image models translate between Gemini, Imagen and OpenAI Images shapes.
- Video tasks, System One decision questions and Bytedance audio generation models are supported through dedicated routes.
- Embedding, rerank, speech, transcription and Anthropic `count_tokens` requests are forwarded or translated to ZenMux's shapes.
- Upstream field refusals Magpie cannot fall back on become `unknown_parameter`; quota, context, credit and validation errors pass through. Error-only event streams become JSON 400 responses.

## Development

For local development, pick the folder containing this `package.json` or pass its path to `magpie plugin add`. Maintainer notes: [docs/architecture.md](docs/architecture.md).

No runtime or development dependencies; Node.js 22.12+ (or Bun).

```sh
node scripts/check.mjs       # syntax check
node --test tests/*.test.mjs # unit tests, nothing reaches the network
```

## License

[MIT License](LICENSE) · Copyright © 2026 Hsiao-nan Cheung