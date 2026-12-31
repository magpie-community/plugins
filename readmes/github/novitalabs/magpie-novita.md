# Novita AI for Magpie

[简体中文](README.zh-CN.md) · [Get a Novita API key](https://novita.ai/settings/key-management) · [Magpie plugins](https://usemagpie.ai/docs/plugins)

**One API key. Frontier open models across Claude Code, Codex, OpenCode, and more.**

[Novita AI](https://novita.ai/) is the AI-native cloud for builders and agents. Connect Magpie to Novita AI to switch between DeepSeek, Kimi, GLM, Qwen, and other models, compare token prices, and check your balance.

The plugin sets the API base to `https://api.novita.ai/openai/v1` and discovers models and prices from Novita. No build or runtime dependencies are required beyond the plugin host.

## Install and sign in

Search for **Novita AI** in Magpie under **Plugins → Discover → Unofficial plugins · GitHub**. Check that the publisher is **novitalabs** and click Install. You can also [open the plugin in Magpie](https://usemagpie.ai/p/github/novitalabs/magpie-novita) or install it from the terminal.

```sh
magpie plugin add github:novitalabs/magpie-novita
magpie plugin login novita
magpie sync
```

1. Enter the key at the prompt only. In the app, open Novita AI and click **Get key** to create one.
2. If you signed in from the terminal while Magpie was open, click **Refresh model list** in the app before your first request. Then use `magpie models claude` or `magpie models codex` to see models. Select a Novita AI model for the agent you want to use. Restart that agent to reload its model list.

On macOS, if the command is missing, use `/Applications/magpie.app/Contents/MacOS/magpie` in its place. To install from a local checkout, run `magpie plugin add "$PWD"` in the package directory and keep it in place. After npm publication, `magpie plugin add npm:magpie-novita` will also be available.

## Pick and verify a model

- `magpie plugin` shows the catalog size. Magpie normally exposes the first 24 models to agents. Use the provider's model picker to enable more. Keep all slashes in the model ID. A Novita ID of `vendor/model` becomes `novita/vendor/model` in Magpie.
- Run `magpie provider test novita <vendor/model>` with the original Novita ID to send a small billable request. Choose a tool-capable model for coding agents. Magpie translates Messages and Responses to streaming OpenAI-compatible Chat Completions. Claude Code may report an unfamiliar model ID even when the request succeeds.
- `magpie quota novita` reads the [available USD balance](https://docs.novita.ai/api-reference/basic-get-user-balance). Billing permissions can differ from inference permissions. The balance is informational and does not override Novita's access decisions.
- `magpie plugin logout novita` removes the sign-in. To uninstall, use `magpie plugin rm` followed by the exact package name or absolute path shown by `magpie plugin`.

## Catalog, privacy and errors

Only active text-in/text-out models serving Chat Completions are included. The [model list](https://docs.novita.ai/api-reference/model-apis-llm-list-models) supplies display names, context and output limits, supported inputs, reasoning and function calling. Prices are reported in USD per million tokens. A **Tiered** model shows its listed rate. Actual cost may depend on usage, cache duration, pricing tiers or discounts. Missing prices do not mean free inference.

Magpie stores the key in its local plugin auth store (`plugin-auth.json`). The plugin uses it at `api.novita.ai` for the catalog and billing. When you call a model, Magpie forwards the prompts, attachments and tool results to Novita. The plugin adds no analytics. Novita bills inference separately.

If refresh fails, Magpie can retain its last successful catalog. Check key permissions for HTTP 401/403, billing for 402 and rate limits for 429. Run `magpie sync` to refresh. Never include a key or an auth file in a bug report.

## OpenCode and tests

`index.mjs` implements the Magpie and OpenCode 1 provider hooks. The package root exports a [community-derived adapter](THIRD_PARTY_NOTICES.md) for OpenCode 2. Balance display is specific to Magpie. OpenCode 1 reads the public Novita catalog at startup without sending a key. For a local checkout add the directory as a file URL in your existing plugin list, for example `"plugin": ["file:///absolute/path/to/magpie-novita"]`. Sign in to Novita in OpenCode and verify with `opencode models novita`.

From the **source checkout**, use Node 22.12+ and run `npm test` for offline tests. For an opt-in, billable integration check, start a separate local Magpie gateway with this plugin signed in. Pick a visible model that supports tools and streams reasoning at high effort. Replace the address and model below with your test values.

```sh
MAGPIE_ADDR=127.0.0.1:3499 MAGPIE_TEST_MODEL=novita/vendor/model npm run test:gateway
```
