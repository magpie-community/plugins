# opencode-codex-aeon-auth

[![CI](https://github.com/hacksynth/opencode-codex-aeon-auth/actions/workflows/ci.yml/badge.svg)](https://github.com/hacksynth/opencode-codex-aeon-auth/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

Pure OpenCode (1.x & 2.x) and [Magpie](https://github.com/yetone/magpie) provider plugin for **Codex Aeon** — zero runtime dependencies, pure ESM (`Node >= 22` / `Bun`).

Bridges Codex Cloud App Server Backend (`https://codex-cloud-backend.chatgpt.com/grpc`) `aeon_child` streaming threads (`ThreadService/Prewarm` → `ThreadService/Attach` `application/x-ndjson` → `ThreadService/AddUserMessage` / `RespondServerRequest`) into native provider hooks supporting:

| Provider ID | Display Name | Primary Protocol | Also Supported |
| --- | --- | --- | --- |
| `codex-aeon` | `Codex Aeon` | `@ai-sdk/openai` (OpenAI Responses) | `@ai-sdk/openai-compatible`, `@ai-sdk/anthropic` |

The package exports `CodexAeonPlugin` from `./opencode.mjs` (for OpenCode 1.x and Magpie's plugin host) and bridges it through `./opencode2.mjs` (`exports["."]`) for OpenCode 2.x.

> **Disclaimer**: Independent community open-source plugin, unaffiliated with or endorsed by OpenAI. Use only with your own authorized account credentials in accordance with applicable terms of service.

---

## Signing In

- **Import local Codex login (`~/.codex/auth.json`)**: Reads the active Codex Desktop / CLI login (or Magpie's `codex` entry in `logins.json`) read-only and verifies it against `DiscoveryService/ListModels`. Borrowed local logins keep `refresh: ""` so the plugin **never spends or races another app's rotating `refresh_token`**.
- **ChatGPT Access Token (JWT)**: Paste an access token directly (`type: "api"`).
- **Import from file** (Magpie): Import one or more `auth.json` files directly. Owned imported OAuth tokens renew automatically via single-flight deduplicated OAuth refresh (`refreshLead: 5m`) and persist rotated refresh tokens back to Magpie / OpenCode storage.

OpenCode keeps credentials in `auth.json`; Magpie keeps them in `plugin-auth.json`.

---

## Installation

### Magpie

```bash
# From GitHub
magpie plugin add https://github.com/hacksynth/opencode-codex-aeon-auth

# Or from npm (once published)
magpie plugin add opencode-codex-aeon-auth

# Or from a local directory
magpie plugin add /path/to/opencode-codex-aeon-auth

# Sign in
magpie plugin login codex-aeon
```

### OpenCode (`opencode.json`)

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["opencode-codex-aeon-auth"]
}
```

Then run `opencode auth login`.

---

## Models, Reasoning & Speed Tiers

- **Live Model Catalog**: Fetched from `DiscoveryService/ListModels` (falling back to the bundled catalog when offline), with reasoning effort variants (`low`, `medium`, `high`, `xhigh`, `max`, `ultra`) and image input support.
- **Namespace-Preserving Tool Loop**: Full client tool-calling via `Prewarm.dynamicTools` + `Attach` `serverRequest.itemToolCall` + `ThreadService/RespondServerRequest` across OpenAI Responses `function_call` / `custom_tool_call`, OpenAI Chat `tool_calls`, and Anthropic `tool_use` (including parallel tool calls and automatic fallback replay if a parked cloud turn expires). Codex namespace/tool groups (e.g. `collaboration`, `mcp__codex_app`) stay namespaced end to end. Client tools and namespaces that collide with the backend's built-in names (e.g. `exec_command`, `apply_patch`, `shell`, `collaboration`) are registered under a `client_` alias and restored before they reach the client, so the model never calls the cloud sandbox's unusable built-in version. Freeform `custom` tools (e.g. `apply_patch`, `exec`) are bridged through a single `input` string field.
- **Context Safety**: Oversized tool results are capped head+tail (80K chars) with inline base64 images replaced by a marker, and old conversation history is compacted or trimmed to fit the model's context window with an explicit omission note instead of failing upstream with a context-length error.
- **Server-side Image Generation**: The cloud backend's built-in image tool surfaces as OpenAI Responses `image_generation_call` items (base64 `result` + `revised_prompt`), Chat Completions `message.images` data URLs, and Anthropic `image` content blocks, in both streaming and non-streaming modes. Later turns keep a lightweight image marker instead of replaying the image bytes.
- **Speed Tiers (`service_tier`)**: Supports `fast` (alias `priority`), `flex`, `ultrafast`, and `default` via request body `service_tier`, request header `X-Codex-Service-Tier`, or the Magpie `fast_mode` option. In Magpie each model also declares its tiers (`serviceTiers`: `priority`, `ultrafast`), so Fast / Ultrafast can be switched per model and per agent, as for the built-in Codex subscription.
- **Standby Prewarm Pool & Multi-turn Reuse**: Background standby threads isolated by account, model, `service_tier`, instructions, and tool schema signature cut cold-start latency on subsequent turns with zero cross-conversation leakage.
- **Quota Cards (Magpie)**: Reads the account's Codex rate-limit windows (`5h`, `7d`) and credits from `DiscoveryService/ReadAccountRateLimits` and shows them on the card. Aeon turns are not gated by these access-token windows (a turn still answers with the weekly window at 100%), so the windows are sent `aside: true`: display only, and Magpie keeps routing to the account.

---

## Magpie Provider Options

| Option | Default | Description |
| --- | --- | --- |
| `fast_mode` | `false` | Default `serviceTier='fast'` when the caller omits `service_tier`. |
| `ultra_effort` | `false` | Default reasoning effort to `ultra` when unspecified. |
| `reasoning_summary` | `true` | Stream reasoning summary deltas from `ThreadService/Attach`. |
| `warm_thread_pool` | `true` | Prewarm standby `aeon_child` threads to reduce first-token latency. |

### Environment Variables

| Variable | Description |
| --- | --- |
| `CODEX_AUTH_PATH` / `CODEX_HOME` | Custom path for local Codex `auth.json`. |
| `MAGPIE_CONFIG_DIR` / `MAGPIE_LOGINS_PATH` | Custom Magpie config directory / `logins.json` path. |

---

## Development & Testing

Requires Node.js 22+; the plugin itself has no runtime dependencies (ESLint is a dev tool only). The suite mocks Codex Cloud, so it needs no account.

```bash
npm ci
npm test            # Node
npm run test:bun    # Bun, which Magpie runs plugins on
npm run lint
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the code layout and release steps, [SECURITY.md](./SECURITY.md) for reporting issues, and [CHANGELOG.md](./CHANGELOG.md) for changes.

---

## License

[MIT](./LICENSE)
