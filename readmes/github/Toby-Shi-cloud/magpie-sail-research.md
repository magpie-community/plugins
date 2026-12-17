# ![Sail Research icon](./icon.png) Sail Research for Magpie

English · [简体中文](./README.zh-CN.md)

Use your Sail API key to run Kimi, DeepSeek, GLM and other models in Magpie. The plugin submits and polls Sail Flex jobs so chat clients can use background inference through a normal request.

[Sail Research](https://www.sailresearch.com/) · [Console](https://app.sailresearch.com/) · [Documentation](https://docs.sailresearch.com/) · [Models and pricing](https://docs.sailresearch.com/pricing)

## When to use the plugin

A custom provider with Sail’s API URL and your key is enough for foreground chat. The plugin adds:

- **Flex for work that can wait.** It submits each request as a background Responses job and polls by ID. For streaming clients, it replays the output as events once Sail finishes. The first text arrives after the job completes.
- **Service tiers in routing groups.** Add Kimi ASAP and Kimi Flex as separate members with the same Sail credentials. Choose ASAP for interactive conversations or Flex for background work.
- **Balance history.** The plugin retrieves the balance, and Magpie plots successive readings. When Sail supplies an organization or account identifier, the plugin passes it to Magpie so it can group keys for the same account.

## Model discovery and pricing

When Magpie refreshes the catalog, the plugin reads models, supported tiers and prices from Sail’s `/v1/models`. If a price is missing, it checks [Sail’s public pricing table](https://docs.sailresearch.com/pricing.md) without sending your API key. If the refresh fails, Magpie can keep the last successful list. The plugin includes a snapshot for offline use.

Run `magpie provider refresh sail-research` to refresh manually. If a new model is missing from the picker, check which models Magpie exposes in the provider settings.

Magpie’s model catalog shows Sail’s published rates for input, cached input and output in USD per million tokens. Pinned entries show the price for their tier. Unpinned entries show the configured default tier’s price; Flex-only models always show Flex pricing.

In tests with Kimi K3.1 Pro on Magpie 0.1.5629, the request ledger recorded the served tier correctly but showed the same estimated cost for ASAP, Balanced and Flex at identical token counts. This occurred with both request-level overrides and pinned models. Use Sail’s billing records for actual charges.

## Installation

Create an API key in the Sail console. Run these commands and enter the key at Magpie’s login prompt.

```sh
magpie plugin add 'github:Toby-Shi-cloud/magpie-sail-research#v1.1.0'
magpie plugin login sail-research
```

## Choosing a service tier

The initial provider setting is **Flex**. For a model without a pinned tier, an explicit `service_tier` takes precedence. Omitting it or sending `auto` uses the configured tier. Sending `default` selects ASAP. Qwen3.6-35B-A3B supports Flex only.

To pin a tier, select an entry whose name starts with ASAP, Balanced or Flex. Its tier takes precedence over both the request and the provider setting. For example, this routing group includes two tiers of the same Kimi model:

```sh
magpie group add sail-mix models=sail-research/moonshotai/Kimi-K3.1-Pro:asap,sail-research/moonshotai/Kimi-K3.1-Pro:flex
```

## Security and data handling

**Flex stores the response at Sail.** To retrieve it by ID, the plugin sends `background: true` and `store: true`, overriding an explicit `store: false` from the client. If your data policy prohibits server-side response storage, avoid Flex, including unpinned models while Flex is the default. ASAP and Balanced forward `store: false` to Sail. Sail determines the actual retention policy.

The plugin gets the current account’s key from Magpie’s credential interface and sends model list queries, inference requests and balance queries to `https://api.sailresearch.com`. Inference requests include the messages, attachment content and tool arguments supplied to the model. The plugin rejects HTTP redirects. Its code does not send telemetry or write keys or conversations to files. Magpie manages its own credential storage and request history.

[Request forwarding and tier selection](./provider.js) · [Authentication and balance queries](./api.js) · [Protocol middleware](./storage.middleware.js) · [MIT license](./LICENSE)
