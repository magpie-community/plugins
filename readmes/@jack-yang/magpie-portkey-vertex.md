# magpie-portkey-vertex

A [magpie](https://github.com/yetone/magpie) provider for Google Vertex AI through [Portkey](https://portkey.ai): **Gemini** and **Claude** on one account, each in its own native protocol, through Portkey's passthrough route. Built on [`@ai-sdk/google-vertex`](https://www.npmjs.com/package/@ai-sdk/google-vertex). Works in magpie (through its pi package bridge) and in [pi](https://github.com/earendil-works/pi).

The provider id is **`portkey-vertex`**.

中文文档：[README.zh-CN.md](./README.zh-CN.md)

## How requests travel

| Models | Path after the gateway's `/v1` | Protocol |
| --- | --- | --- |
| `gemini-*` | `/v1beta1/projects/{p}/locations/{l}/publishers/google/models/{id}:streamGenerateContent?alt=sse` | Gemini `generateContent` |
| `anthropic.claude-*` | `/v1/projects/{p}/locations/{l}/publishers/anthropic/models/{id}:streamRawPredict` | Anthropic Messages |

Portkey drops the gateway's `/v1` and sends the rest to Google's regional host for the saved provider, authenticating with the provider's service account. The Portkey key travels only in `x-portkey-api-key`. No `Authorization` header is sent.

## Features

- **Gemini**: thought signatures stay on the part they came with (text, thinking, tool calls) and are replayed to the same model. They survive magpie's Anthropic bridge too, so Gemini 3 tool loops do not fail with a 400. Thinking uses `thinkingLevel` on Gemini 3 and later and `thinkingBudget` on 2.5, and streams as thought summaries. Gemini's implicit prompt cache shows up as cache reads.
- **Claude**: adaptive thinking at the requested effort (`low` to `max`), streamed as summarized thinking. Signed and redacted thinking survives replay. Prompt-cache checkpoints are placed on the system prompt and on the end of the conversation, and the optional one-hour TTL is supported.
- Text, vision, streamed tool calls and tool results, including image results and failed tools.
- Input, output, reasoning, cache-read and cache-write token accounting at catalog prices.
- Sign-in asks only for the gateway, provider slug, API key and an optional name. The GCP project and region are read from the Portkey provider itself.
- The model list is the provider's own Model Catalog: what the integration allows, limited to chat models.
- Errors say who refused and why: a Portkey budget or scope, a Google IAM permission (without the project name), a disabled API, saved-only policies, a guardrail, a Vertex safety block or a Claude refusal. Every error includes Portkey's trace id.
- Requests that fail with `429`, `408` or `5xx` are retried on the same account, so its prompt cache is kept.

## Before you sign in

In Portkey, add **Google Vertex AI** under **Model Catalog → Add Provider** with a **service account JSON** and a region. The service account needs `roles/aiplatform.user`. Allow the Gemini and Claude models you want on the provider; the plugin lists exactly those.

## Install in magpie

```sh
magpie plugin add @jack-yang/magpie-portkey-vertex
# or GitHub, or a local checkout
magpie plugin add github:yangwudong/magpie-portkey-vertex
```

Sign in from the Providers page (or `magpie plugin login portkey-vertex`):

1. **Base URL**: your Portkey gateway, ending in `/v1`. Leave it empty for `https://api.portkey.ai/v1`.
2. **Provider slug**: the Vertex AI provider, written with its `@`: `@your-vertex-provider`.
3. **API key**: the account's Portkey key.
4. **Account name** (optional). Left empty, the account is named by both ends of the key.

When you sign in, the plugin reads the provider's GCP project and region from Portkey's control plane (`GET /v1/providers/{slug}`) with the same key. If that provider exists but has no values, it uses the first Vertex provider the key can see that does, and says which. A slug Portkey does not know borrows nothing. Only when nothing answers does the form ask for the two values, and it says why.

```sh
magpie claude portkey-vertex/gemini-4-neon
magpie claude portkey-vertex/anthropic.claude-opus-5-5
```

## Configure

Three switches apply to every account. A value saved in magpie's **Options** wins over the config file, which wins over the default:

- `log` (default `false`): whether Portkey may store request and response content. While off, every request carries `x-portkey-debug: false`; tokens, cost and latency are still recorded.
- `retry` (default `2`, `0`–`5`): extra tries on the same account for `429`, `408` or `5xx` (1s, then 2s). Retry-After is honoured; a wait of a minute or more is not waited.
- `cacheTtl1h` (default `false`): keep Claude's cache checkpoints for an hour instead of five minutes. Writes cost more (2× input against 1.25×), so it only pays when you come back to a conversation within the hour. Gemini ignores it.

`~/.config/magpie/portkey-vertex/config.json` can also hold:

- `configId`: sent as `x-portkey-config`.
- `headers`: extra non-secret gateway headers.
- `models`: extra model ids, always listed.
- `controlPlaneUrl`: a self-hosted Portkey control plane.

Secrets are refused in this file, in any spelling, and so are headers that are each account's own routing (`x-portkey-provider`, `x-portkey-account-*`). A field that looks like a misspelt switch (`logs`, `cacheTTL1h`) is named in magpie's log.

A request's `timeoutMs` bounds silence: the wait for the reply, then each gap in the stream. A long answer that keeps streaming is not cut off.

## Models

The bundled `models.json` holds names, limits and prices (USD per million tokens) taken from pi's own catalogs. Models the provider allows but the catalog does not know get family defaults: Gemini 2.5 and later think and have a 1M context; Claude 4.6 and later think adaptively up to `max` and have a 1M context.

| Name | Model id | Context | Max output |
| --- | --- | ---: | ---: |
| Gemini 2.5 Flash | `gemini-2.5-flash` | 1,048,576 | 65,536 |
| Gemini 2.5 Flash-Lite | `gemini-2.5-flash-lite` | 1,048,576 | 65,536 |
| Gemini 2.5 Pro | `gemini-2.5-pro` | 1,048,576 | 65,536 |
| Gemini 3 Flash Preview | `gemini-3-flash-preview` | 1,048,576 | 65,536 |
| Gemini 3.1 Flash Lite | `gemini-3.1-flash-lite` | 1,048,576 | 65,536 |
| Gemini 3.1 Pro Preview | `gemini-3.1-pro-preview` | 1,048,576 | 65,536 |
| Gemini 3.1 Pro Preview Custom Tools | `gemini-3.1-pro-preview-customtools` | 1,048,576 | 65,536 |
| Gemini 3.5 Flash | `gemini-3.5-flash` | 1,048,576 | 65,536 |
| Gemini 3.5 Flash Lite | `gemini-3.5-flash-lite` | 1,048,576 | 65,536 |
| Gemini 3.6 Flash | `gemini-3.6-flash` | 1,048,576 | 65,536 |
| Gemini 3.7 Flash | `gemini-3.7-flash` | 1,048,576 | 65,536 |
| Gemini 3.8 Flash | `gemini-3.8-flash` | 1,048,576 | 65,536 |
| Gemini 4 Argon | `gemini-4-argon` | 1,048,576 | 65,536 |
| Gemini 4 Carbon | `gemini-4-carbon` | 1,048,576 | 65,536 |
| Gemini 4 Hydrogen | `gemini-4-hydrogen` | 1,048,576 | 65,536 |
| Gemini 4 Neon | `gemini-4-neon` | 1,048,576 | 65,536 |
| Claude Opus 5.5 | `anthropic.claude-opus-5-5` | 1,000,000 | 128,000 |
| Claude Sonnet 5.5 | `anthropic.claude-sonnet-5-5` | 1,000,000 | 128,000 |
| Claude Haiku 5.5 | `anthropic.claude-haiku-5-5` | 1,000,000 | 128,000 |
| Claude Opus 5 | `anthropic.claude-opus-5` | 1,000,000 | 128,000 |
| Claude Sonnet 5 | `anthropic.claude-sonnet-5` | 1,000,000 | 128,000 |
| Claude Opus 4.8 | `anthropic.claude-opus-4-8` | 1,000,000 | 128,000 |
| Claude Opus 4.6 | `anthropic.claude-opus-4-6` | 1,000,000 | 128,000 |
| Claude Sonnet 4.6 | `anthropic.claude-sonnet-4-6` | 1,000,000 | 128,000 |
| Claude Fable 5 | `anthropic.claude-fable-5` | 1,000,000 | 128,000 |
| Claude Fable 5.1 | `anthropic.claude-fable-5-1` | 1,000,000 | 128,000 |
| Claude Fable 5.2 | `anthropic.claude-fable-5-2` | 1,000,000 | 128,000 |
| Claude Haiku 4.5 (latest) | `anthropic.claude-haiku-4-5` | 200,000 | 64,000 |
| Claude Opus 4.5 (latest) | `anthropic.claude-opus-4-5` | 200,000 | 64,000 |
| Claude Opus 4.7 | `anthropic.claude-opus-4-7` | 1,000,000 | 128,000 |

## Development

```sh
bun install --ignore-scripts
bun run check                                              # typecheck + tests
MAGPIE_SOURCE_DIR=/tmp/magpie bun test test/magpie.test.ts # magpie's real plugin host
bun scripts/live.ts                                        # live, from .env (see .env.example)
```

The unit tests send real Gemini and Anthropic SSE streams through the SDKs' own parsers; no credentials are needed. `scripts/live.ts` runs against a real gateway and masks the gateway, key and project in its output. What Portkey does on this route, with sources and what was observed live, is in [docs/portkey-reference.md](docs/portkey-reference.md).

## Credits

Account handling, configuration layering and secret hygiene follow [magpie-portkey-bedrock](https://github.com/yangwudong/magpie-portkey-bedrock).

## License

MIT
