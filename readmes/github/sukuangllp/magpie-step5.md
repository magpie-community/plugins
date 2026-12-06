# Step Thesis for Magpie

An unofficial Magpie provider plugin for `step-5` at `https://co.air-outer.com/v1`. Separate model and dedicated quota API keys; no model name, Base URL, or manual provider to configure.

## Install and sign in

Search for `magpie-step5` under **Plugins → Discover → GitHub**, or run:

```sh
magpie plugin add github:sukuangllp/magpie-step5
magpie plugin login step5-airouter
```

Enter the existing model API key first and the dedicated quota key second. The plugin validates `GET /v1/models` and `GET /desk/v2/open/cost` independently, then serves `step5-airouter/step-5` through OpenAI Chat Completions.

```sh
magpie models
magpie provider test step5-airouter step-5
magpie quota step5-airouter
```

The plugin does not change the selected model of any existing agent. Choose **Step 5** in the Agents page when you want to use it.

## What it provides

- A fixed Step 5 model with a 1,000,000-token context and up to 64,000 output tokens.
- Text, image and video input; tools and `minimal`, `low`, `medium`, `high`, `xhigh`, `max` reasoning settings.
- The dedicated usage key is used only for `GET /desk/v2/open/cost`; the model key is kept solely for inference.
- Real quota cards read `data.usage_summary`: exact `total`, `used`, `cost_currency`, the direct used percentage and `max(total - used, 0)` remaining credit. `period_key` labels the window.
- `unlimited: true` displays actual usage without inventing a total or percentage.
- A native “local API usage” card even when account balance is unavailable. It reads only Magpie's `usage.jsonl` and estimates spend using Magpie's recognized input, output and cache prices. Zero-token connection tests are excluded. Missing server balance is not a card-level error, so it cannot hide the local window.

Local usage is not a complete server bill: it excludes calls from other software, other computers and before migration. Grant amounts and dynamic extensions come from the API, not a hard-coded 1,000 CNY. A period identifier is not a guessed reset date.

Your model key is stored as Magpie's main credential. The usage key is stored separately in `metadata.usageApiKey`, not in this repository or error messages. The plugin calls only `co.air-outer.com`, never an intermediary operated by the author. Version 0.2.0 requires signing in again to add the usage key to an earlier single-key account.

Current prices are read from `magpie model price step5-airouter/step-5`: $1 / 1M input tokens, $2.7 / 1M output tokens, $0.1 / 1M cached-read tokens and $0 for cache writes. Price changes require a plugin update.

## Development

Node.js 22 or later; no third-party runtime dependencies:

```sh
npm test
```

See [中文说明](README.zh-CN.md), [NOTICE](NOTICE), and the [issue tracker](https://github.com/sukuangllp/magpie-step5/issues).
