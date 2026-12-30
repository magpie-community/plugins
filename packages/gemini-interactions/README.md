# Gemini Interactions for OpenCode and Magpie

A provider plugin for **Google's official Gemini Interactions API** (`POST {base}/interactions`) with an API key, plus optional configuration for any Interactions-compatible custom endpoint (`baseUrl`, `authHeader`, `models`, and `modelMap`).

**Provider id:** `gemini-interactions`
**Default endpoint:** `https://generativelanguage.googleapis.com/v1beta/interactions`
**Primary wire protocol:** `@ai-sdk/openai` (OpenAI Responses), with `also` support for `@ai-sdk/openai-compatible` (Chat Completions) and `@ai-sdk/anthropic` (Anthropic Messages).

## How this differs from existing Gemini plugins and presets

| Entry | Endpoint / channel | What it is for |
|---|---|---|
| **`gemini-interactions`** (this package) | Official Gemini Interactions API (`POST {base}/interactions`) | Stateless (`store: false`) multi-turn chat and tool calling over the Interactions API: `xhigh` thinking level on Gemini 4 models, automatic `requires_continuation` multi-hop continuation, multi-turn `thought` signature replay without polluting cross-provider history, and custom Interactions-compatible `baseUrl` / `authHeader` / `modelMap` |
| Built-in `google` preset | `generateContent` / OpenAI-compatible shim | Classic Gemini `generateContent` API rather than `/interactions` |
| `gemini-decision` | `POST .../v1beta/decisions` | System One classification / decision probabilities only (not chat completions) |
| `gemini-web` | Consumer `gemini.google.com` web app | Unofficial browser-session web chat, not Google's developer API |
| `google-ai-plan` (`gemini-acp-opencode`) | Local OpenCode CLI over ACP | Unofficial Google AI Ultra consumer preview allowance, not an API key channel |

When used with a Google AI Studio API key on `generativelanguage.googleapis.com`, this plugin bills against the same Google AI Studio project quota as other requests made with that key.

## Install and sign in

In Magpie:

```sh
magpie plugin add @magpie-community/opencode-gemini-interactions-auth
magpie plugin login gemini-interactions
```

From a local checkout:

```sh
magpie plugin add ./packages/gemini-interactions
magpie plugin login gemini-interactions
```

In OpenCode (`opencode.json`):

```json
{
  "plugin": ["@magpie-community/opencode-gemini-interactions-auth"]
}
```

Then run `opencode auth login` and enter your API key.

## Options (custom base URL, auth header, and model mapping)

By default, the plugin calls `https://generativelanguage.googleapis.com/v1beta/interactions` with `x-goog-api-key` and lists available Gemini chat models from `GET /v1beta/models`.

To point at any Interactions-compatible proxy or custom endpoint, set package options in Magpie (**Plugins › Installed › Options**, or CLI):

```sh
magpie plugin options gemini-interactions '{
  "baseUrl": "https://example.com/v1beta",
  "authHeader": "authorization",
  "models": [
    { "id": "gemini-4-neon", "context": 1048576, "output": 65536 }
  ],
  "modelMap": {
    "gemini-4-neon": "custom-upstream-model-id"
  }
}'
```

| Option | Default | Description |
|---|---|---|
| `baseUrl` | `https://generativelanguage.googleapis.com/v1beta` | Base URL for `POST {baseUrl}/interactions` (a trailing `/interactions` is stripped automatically; bare `https://generativelanguage.googleapis.com` normalizes to `/v1beta`) |
| `authHeader` | `x-goog-api-key` | Auth header name. Use `"x-goog-api-key"` for Google AI Studio, `"authorization"` (or `"bearer"`) to send `Authorization: Bearer <key>`, or any custom header name |
| `models` | `[]` | Additional or custom model IDs (strings or `{ id, name?, upstream?, context?, output?, reasoning?, image?, efforts? }`). On a custom `baseUrl`, the plugin lists these directly without probing `/models` |
| `modelMap` | `{}` | Maps logical model IDs to upstream Interactions API `model` strings while keeping the logical model ID in client responses |

## Protocol and behavior notes

- **All three agent APIs natively supported**: models declare `@ai-sdk/openai` (Responses) with `also: ["@ai-sdk/openai-compatible", "@ai-sdk/anthropic"]`, so Codex, Chat Completions, and Claude Code / Anthropic Messages requests reach the plugin's `fetch` directly and translate cleanly to `POST {base}/interactions` (both SSE streaming and non-streaming JSON).
- **Thinking levels & 400 fallback**: Gemini 4 models declare `minimal`, `low`, `medium`, `high`, and `xhigh` variants; Gemini 3 models declare `low`, `medium`, `high` (plus `minimal` on Flash). If an upstream returns HTTP 400 refusing `minimal` or `xhigh`, the plugin retries once with `low` or `high` respectively and caches the fallback in memory.
- **Multi-hop continuation**: when an interaction finishes with `status: "requires_continuation"` and a `continuation_token`, the plugin automatically sends the follow-up hop with the same request snapshot and token, emits a single client response header, merges token usage across hops, guards against stalled tokens and excessive hops, and honors `AbortSignal`.
- **Thought signature replay without cross-provider pollution**: native `thought` steps and signatures from each assistant turn are cached in bounded plugin-process memory (indexed by `call_id`, `reasoning`/`message` item ID, and session text, verified by exact value match and model identity) rather than injecting proprietary markers into client-visible `encrypted_content`, `tool_calls[].id`, or `redacted_thinking` blocks. Switching to another provider mid-conversation stays clean.
- **Magpie JSON parameters**: For fields marked as JSON text in the original tool schema, replay accepts the original text or the value Magpie decoded. Object fields accept only decoded objects. The model, visible text, call IDs, names, order and all other arguments must match. The plugin then sends the original signed steps, including the original JSON text.
- **Credentials**: API keys are stored and managed by the Magpie / OpenCode host (`plugin-auth.json`), never written by this plugin.
