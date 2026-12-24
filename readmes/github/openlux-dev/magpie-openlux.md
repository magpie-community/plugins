# OpenLux for magpie

[中文](README.zh.md)

Use your [OpenLux](https://www.openlux.ai/?channel=c_pf79fp9f&utm_source=magpie) API key in [magpie](https://usemagpie.ai) (and OpenCode). OpenLux is a pay-as-you-go AI API gateway: one OpenAI-compatible key reaches Claude, GPT, Gemini, DeepSeek, GLM, Qwen, Kimi and more.

## Install

Open [usemagpie.ai/p/github/openlux-dev/magpie-openlux](https://usemagpie.ai/p/github/openlux-dev/magpie-openlux) and click **Install**, find **OpenLux** under **Plugins → Discover** in magpie, or run:

```sh
magpie plugin add github:openlux-dev/magpie-openlux
magpie plugin login openlux      # paste your OpenLux API key
magpie provider test openlux
```

Get a key at [openlux.ai/console/token](https://www.openlux.ai/console/token?channel=c_pf79fp9f&utm_source=magpie). Agents then call models as `openlux/<model>`, e.g. `openlux/deepseek-v4.1-flash`.

## What it does

- **Sign-in**: an API key, kept by magpie in its own sign-in store (`plugin-auth.json`). The plugin sends it only to `https://api.openlux.ai/v1`, as `Authorization: Bearer`, and never follows redirects.
- **Models**: after sign-in, the chat models your key can call (`GET /v1/models`, keeping models served on Chat Completions; image, video, speech and embedding models are left out). Before sign-in, a list of popular models.
- **Requests**: Chat Completions at `https://api.openlux.ai/v1/chat/completions` with streaming and tool calls.
- **Reasoning levels**: `none`, `low`, `medium`, `high` and `xhigh` on the models in the built-in list, sent as `reasoning_effort`.
- **Balance**: the card shows the key's remaining balance when the key has a spending limit (`/v1/dashboard/billing/subscription` and `/usage`). A key without a limit spends the account balance, shown in the [OpenLux console](https://www.openlux.ai/console?channel=c_pf79fp9f&utm_source=magpie).

## Develop

```sh
bun test
```

Docs: [doc.openlux.ai](https://doc.openlux.ai). Requests sent to OpenLux are covered by its [terms](https://www.openlux.ai/policies/terms) and [privacy policy](https://www.openlux.ai/policies/privacy).

## License

MIT
