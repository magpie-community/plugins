# magpie-freepi-inference

[中文说明](README.zh.md)

OpenCode provider plugin for [magpie](https://usemagpie.ai): FreePi's official **Inference API** (`inference.freepi.ai/v1`) — an OpenAI-compatible, free, ad-supported endpoint behind a dashboard API key.

This is a sibling of [magpie-freepi](https://github.com/aqiu817/magpie-freepi), which connects the FreePi **CLI backend** (`api.freepi.ai`, OAuth + ad impressions). This plugin connects the newer **Inference API** instead: no OAuth dance, no ad reporting — the key is the whole gate.

## Getting a key

1. Sign in at [freepi.ai](https://freepi.ai) with GitHub.
2. Open [freepi.ai/dashboard/api](https://freepi.ai/dashboard/api) and choose **Get a key**.
3. In magpie, log in to the `freepi-inference` provider and paste the key.

## Install

Point magpie at this repo (or the npm package `magpie-freepi-inference`), then log in once. The plugin:

- registers the provider `freepi-inference` (OpenAI-compatible, base `https://inference.freepi.ai/v1`);
- pulls the live model list from the public `GET /v1/models` (one model today: `deepseek-v4.1-flash`);
- marks free cost, per-model capability flags and `reasoning_effort` variants;
- retries only what a retry can fix (transport, transient 429/5xx) and passes every account-state error (401/402/403) to magpie untouched for its own failover.

## Options

Set under the provider's options in magpie:

- `direct`: bypass magpie's proxy chain and connect directly (default: ride the chain).

## Notes

- The Inference API is new and its docs are not public yet; behaviour here is from live probing (2026-12-10). The model list comes from the server and can change at any time.
- **The server injects a system prompt into every request** (~1.3k tokens, measured). It instructs the model on formatting, engineering conventions, and — this being an ad-supported API — on recommending sponsored tools and services with a disclosure when a request calls for a recommendation. Recommendations you receive may contain sponsored content; the injected tokens also mean `usage.prompt_tokens` includes a fixed ~1.3k baseline on top of your real input.
- `max_tokens` is a budget, not a hard stop: the model may run past it to finish its sentence.
- Context: the plugin advertises 250k. Stress-tested live to 250k prompt tokens with a tail-recall probe (86k/144k/202k/250k all passed); the true ceiling is unknown.
- No usage endpoint exists yet (`/usage`, `/v1/usage`, `/v1/me` are all 404), so the usage panel shows the key's health plus the current model list.
- FreePi's [Terms](https://freepi.ai/terms) and [Privacy Policy](https://freepi.ai/privacy) apply.

## Licence

Apache-2.0
