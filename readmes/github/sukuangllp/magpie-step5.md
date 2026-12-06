# Step Thesis for Magpie

An unofficial Magpie provider plugin for `step-5` at `https://co.air-outer.com/v1`. Enter your dedicated API key once: no model name, Base URL, or manual provider to configure.

## Install and sign in

Search for `magpie-step5` under **Plugins → Discover → GitHub**, or run:

```sh
magpie plugin add github:sukuangllp/magpie-step5
magpie plugin login step5-airouter
```

The key is checked against `GET /v1/models`, and the plugin serves `step5-airouter/step-5` through OpenAI Chat Completions.

```sh
magpie models
magpie provider test step5-airouter step-5
magpie quota step5-airouter
```

The plugin does not change the selected model of any existing agent. Choose **Step 5** in the Agents page when you want to use it.

## What it provides

- A fixed Step 5 model with a 1,000,000-token context and up to 64,000 output tokens.
- Text, image and video input; tools and `minimal`, `low`, `medium`, `high`, `xhigh`, `max` reasoning settings.
- Native Magpie usage cards for New API and wallet-style balance responses.
- A consumed-amount fallback for the OpenAI `total_usage` response. Spend is never presented as remaining credit.
- A native “local API usage” card even when account balance is unavailable. It reads only Magpie's `usage.jsonl` and estimates spend using Magpie's recognized input, output and cache prices. Zero-token connection tests are excluded. Missing server balance is not a card-level error, so it cannot hide the local window.

Local usage is not a complete server bill: it excludes calls from other software, other computers and before migration. The 1,000-CNY grant and one-month validity are not converted into an invented USD balance or expiry date; dynamic grants and extensions remain server-side facts.

With both balance and cumulative spend, the card reports remaining USD, spent USD and the used percentage. If the service exposes only spend, the card says so instead of inventing a balance. Whether a dedicated key can read balance depends on the account fields exposed by the server.

Your key is stored by Magpie, not in this project. The plugin calls only `co.air-outer.com`, not an intermediary operated by the author. It does not create keys, perform check-ins, or change other routing.

Current prices are read from `magpie model price step5-airouter/step-5`: $1 / 1M input tokens, $2.7 / 1M output tokens, $0.1 / 1M cached-read tokens and $0 for cache writes. Price changes require a plugin update.

## Development

Node.js 22 or later; no third-party runtime dependencies:

```sh
npm test
```

See [中文说明](README.zh-CN.md), [NOTICE](NOTICE), and the [issue tracker](https://github.com/sukuangllp/magpie-step5/issues).
