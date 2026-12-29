# OpenLLMHub for magpie

[中文](README.zh.md)

Use your [OpenLLMHub](https://openllmhub.cn) API key in [magpie](https://usemagpie.ai) (and OpenCode). OpenLLMHub is a pay-as-you-go AI API gateway: one OpenAI-compatible key reaches Claude, GPT, Gemini, DeepSeek, GLM, Qwen, Kimi and more.

## Install

Open [usemagpie.ai/p/github/xinheng/magpie-openllmhub](https://usemagpie.ai/p/github/xinheng/magpie-openllmhub) and click **Install**, find **OpenLLMHub** under **Plugins → Discover** in magpie, or run:

```sh
magpie plugin add github:xinheng/magpie-openllmhub
magpie plugin login openllmhub      # paste your OpenLLMHub API key
magpie provider test openllmhub
```

Get a key at [openllmhub.cn/console/token](https://openllmhub.cn/console/token). Agents then call models as `openllmhub/<model>`, e.g. `openllmhub/deepseek-v4.1-flash`.

## What it does

- **Sign-in**: an API key, kept by magpie in its own sign-in store (`plugin-auth.json`). The plugin sends it only to `https://openllmhub.cn/v1`, as `Authorization: Bearer`, and never follows redirects.
- **Models**: after sign-in, the chat models your key can call (`GET /v1/models`, keeping models served on Chat Completions; image, video, speech and embedding models are left out). Before sign-in, a list of popular models.
- **Requests**: Chat Completions at `https://openllmhub.cn/v1/chat/completions` with streaming and tool calls.
- **Reasoning levels**: `none`, `low`, `medium`, `high` and `xhigh` on the models in the built-in list, sent as `reasoning_effort`.
- **Balance**: the card shows the key's remaining balance when the key has a spending limit (`/v1/dashboard/billing/subscription` and `/usage`). A key without a limit spends the account balance, shown in the [OpenLLMHub console](https://openllmhub.cn/console).

## Develop

```sh
bun test
```

Docs: [doc.openllmhub.cn](https://doc.openllmhub.cn). Requests sent to OpenLLMHub are covered by its [terms](https://openllmhub.cn/policies/terms) and [privacy policy](https://openllmhub.cn/policies/privacy).

## License

MIT
