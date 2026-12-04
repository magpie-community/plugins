# magpie-portkey-azure

A [magpie](https://github.com/yetone/magpie) provider for Azure OpenAI through [Portkey](https://portkey.ai). It runs [`@ai-sdk/azure`](https://www.npmjs.com/package/@ai-sdk/azure) against Azure's **v1 Responses API**, reached through Portkey's passthrough route, and works in both magpie (through its pi package bridge) and [pi](https://github.com/earendil-works/pi).

The provider id is **`portkey-azure`**.

中文文档：[README.zh-CN.md](./README.zh-CN.md)

## How requests travel

```
POST {gateway}/v1/v1/responses?api-version=preview
  → https://{resource}.openai.azure.com/openai/v1/responses?api-version=preview
```

Portkey drops the gateway's `/v1` and sends the rest as it is to the saved provider's Azure resource, with the provider's own Azure credentials. The deployment is the request's `model`, as Azure's v1 API takes it. This is a passthrough: Portkey does not parse the body or choose the deployment. Only Portkey's headers are sent; the Portkey key travels in `x-portkey-api-key`, and neither `api-key` nor `Authorization` goes out.

## Features

- Azure OpenAI's Responses API, native: reasoning summaries stream as thinking, and **encrypted reasoning is replayed** to the next turn (`store: false`, nothing kept on Azure's side). It survives magpie's Anthropic bridge too.
- Reasoning effort per model, from `low` to `max`. Off is `none` where a model has it (gpt-6-luna) and its lowest effort where it does not (gpt-6.1-sol, which refuses `none` and `minimal`).
- Azure's automatic prompt cache: reads and, on newer models, writes are counted and priced.
- Text, vision, streamed tool calls and tool results, including image results and failed tools.
- Sign-in asks only for the gateway, provider slug, API key and an optional name. Nothing of Azure: the resource, deployments and credentials are the Portkey provider's.
- The model list is the provider's own deployments, limited to chat models.
- Errors say who refused and why: a missing deployment, Azure's content filter, a model's refusal, a Portkey budget or scope, saved-only policies, a guardrail. The Azure resource's name is kept out of error text, and every error carries Portkey's trace id.
- A request that fails with `429`, `408` or `5xx` is retried on the same account, which keeps its prompt cache.

## Before you sign in

In Portkey, add **Azure OpenAI** under **Model Catalog → Add Provider**, with your resource, its deployments and credentials (API key or Entra ID / managed identity). Each deployment's alias is the model id this plugin lists and sends. The resource must offer Azure's v1 API.

## Install in magpie

```sh
magpie plugin add @jack-yang/magpie-portkey-azure
# or GitHub, or a local checkout
magpie plugin add github:yangwudong/magpie-portkey-azure
```

Sign in from the Providers page (or `magpie plugin login portkey-azure`):

1. **Base URL**: your Portkey gateway, ending in `/v1`. Leave it empty for `https://api.portkey.ai/v1`.
2. **Provider slug**: the Azure OpenAI provider, written `@your-azure-provider`.
3. **API key**: the account's Portkey key.
4. **Account name** (optional). Left empty, the account is named by both ends of its key.

```sh
magpie codex portkey-azure/gpt-6.1-sol
```

## Configure

Two switches apply to every account. A value saved in magpie's **Options** wins over the config file, which wins over the default:

- `log` (default `false`): whether Portkey may store request and response content. While off, every request carries `x-portkey-debug: false`; tokens, cost and latency are still recorded.
- `retry` (default `2`, `0`–`5`): extra tries on the same account for `429`, `408` or `5xx` (1s, then 2s). Retry-After is honoured; a wait of a minute or more is not waited.

`~/.config/magpie/portkey-azure/config.json` can also hold:

- `configId`: sent as `x-portkey-config`.
- `headers`: extra non-secret gateway headers.
- `models`: extra deployment ids, always listed.

Secrets are refused in this file.

## Models

`models.json` holds names, limits, reasoning levels and prices (USD per million tokens), taken from pi's own Azure catalog. The plugin lists the deployments the provider actually has. A deployment the catalog does not know gets defaults by its family: gpt-6 reasons from `low` to `max`, gpt-5.x reasons with no off, `*-chat` does not reason. Embedding, realtime, image, video and speech deployments are left out.

| Name | Model id | Context | Max output | Reasoning off |
| --- | --- | ---: | ---: | --- |
| GPT-6.2 Sol | `gpt-6.2-sol` | 1,050,000 | 128,000 | lowest effort |
| GPT-6.1 Sol | `gpt-6.1-sol` | 1,050,000 | 128,000 | lowest effort |
| GPT-6 Luna | `gpt-6-luna` | 1,050,000 | 128,000 | none |
| GPT-5.6 Sol | `gpt-5.6-sol` | 1,050,000 | 128,000 | lowest effort |
| GPT-5.6 Terra | `gpt-5.6-terra` | 1,050,000 | 128,000 | lowest effort |
| GPT-5.6 Luna | `gpt-5.6-luna` | 1,050,000 | 128,000 | lowest effort |
| GPT-5.5 | `gpt-5.5` | 1,050,000 | 128,000 | lowest effort |
| GPT-5.4 | `gpt-5.4` | 1,050,000 | 128,000 | lowest effort |
| GPT-5.1 | `gpt-5.1` | 400,000 | 128,000 | lowest effort |
| GPT-5 | `gpt-5` | 400,000 | 128,000 | lowest effort |
| GPT-5 Mini | `gpt-5-mini` | 400,000 | 128,000 | lowest effort |
| GPT-5 Nano | `gpt-5-nano` | 400,000 | 128,000 | lowest effort |

## Development

```sh
bun install --ignore-scripts
bun run check                                              # typecheck + tests
MAGPIE_SOURCE_DIR=/tmp/magpie bun test test/magpie.test.ts # magpie's real plugin host
bun scripts/live.ts                                        # live, from .env (see .env.example)
```

The unit tests send real Responses API streams through the SDK's own parser; no credentials are needed. `scripts/live.ts` runs against a real gateway and masks the gateway and key in its output. What Portkey and Azure do on this route, with sources and what was observed live, is in [docs/portkey-reference.md](docs/portkey-reference.md).

## Credits

Account handling, configuration layering and secret hygiene follow [magpie-portkey-bedrock](https://github.com/yangwudong/magpie-portkey-bedrock) and [magpie-portkey-vertex](https://github.com/yangwudong/magpie-portkey-vertex).

## License

MIT
