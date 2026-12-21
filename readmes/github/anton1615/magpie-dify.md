# magpie-dify

> **Prototype / experimental (0.1.0)** — This is a research and personal-sandbox prototype plugin, not a production-ready Dify client and not an official Dify API. Using Console session cookies to proxy a personal workspace may violate Dify's Terms of Service and risk account suspension. Cookies grant full account access: keep them on your own magpie host only and do not pool multiple accounts or resell access. Not published to npm; install from this repository's source.

A [magpie](https://github.com/magpie-community/plugins) provider plugin that exposes a Dify Cloud (`cloud.dify.ai`) sandbox workspace's trial AI credits through an OpenAI-compatible `/chat/completions` endpoint. It signs in with Dify Console session cookies, exposes the workspace's 23 models with streaming and a usage card, and supports **emulated** tool calls (not native function calling).

## Why this shim exists

Findings from probing `cloud.dify.ai` (2026-12-21) and the Dify 1.21 source code:

| Path | Caller tools / per-request model override? | Verdict |
|---|---|---|
| Dify Service API `POST /v1/chat-messages` (app API key) | No. Accepts only `inputs`, `query`, `files`, `conversation_id`; `model_config` overrides work only in debug mode and `tools` is ignored | Only useful for a fixed app config |
| Dify Console debug `POST /console/api/apps/<app_id>/chat-messages` (cookies + `X-CSRF-Token`) | Yes. `model_config` overrides are allowed only for `InvokeFrom.DEBUGGER`; Dify validates and replaces the saved app config on every request, including `pre_prompt`, `prompt_type`, `completion_params`, and the model | **Used by this plugin** |
| Dify Agent / Agent App tools | Can configure server-side tools, but only tools registered in Dify (builtin / api / workflow / mcp providers), not raw OpenAI tool schemas supplied by the caller | Not suitable for arbitrary agent tools |
| Dify OpenAI-compatible endpoint | Dify has no `/v1/chat/completions`; the official `oaicomp_dify_app` plugin only wraps an app and does not support caller tools | No native path |

The plugin therefore does two things:

1. Manages a Dify chat app named `magpie-dify` (created on demand; occupies 1 of the workspace's 5 app slots) and the Console session cookies.
2. Translates OpenAI `/chat/completions` requests into Console debug `model_config` requests. **When `tools` are present**, it flattens the messages into a transcript, includes the tools JSON in `pre_prompt`, and asks the model to reply with one strict JSON wrapper (`type: "text" | "tool_calls"`, `content`, `tool_calls[]`), which the plugin translates back into OpenAI `tool_calls`.

## Live-verified behavior (2026-12-21)

- Workspace: `sandbox` plan. Trial credits are `200` total, one-time, and do not reset (`next_credit_reset_date: 0`); OpenAI, Gemini, and Tongyi share the same pool. `app_runs` limit `500`, `api_rate_limit` `5000` (this workspace resets in 2027-01).
- Usage endpoint `GET /console/api/workspaces/current/model-providers/credits` returns `pool_type: trial`, `quota_limit: 200`, `quota_used`, `remaining_credits`, `is_unlimited`, and `is_exhausted`.
- Each Console debug LLM invocation costs 1 credit (verified for `gpt-6-luna`, `gpt-4o-mini`, and `gemini-3.5-flash-lite`; other models may cost 1/5/10 according to Dify's pricing table). Console debug forces `auto_generate_name=false`, so no extra naming credit is spent.
- Live working models include `gpt-6-luna`, `gpt-4o-mini`, `gpt-4.1`, and `gemini-3.5-flash-lite`.
- **All 11 Tongyi models currently return `completion_request_error` / `Incorrect API key provided` in this workspace** (a Dify upstream provider configuration issue; failed requests do not consume credits). The catalog still lists them so they work once the upstream provider is fixed or a Tongyi key is configured.
- Cookies: `__Host-access_token` (JWT, ~30 min TTL), `__Host-csrf_token` (JWT, same TTL), `__Host-refresh_token` (~30 days). `POST /console/api/refresh-token` (with `X-CSRF-Token` and Cookie) rotates **all three cookies**; once rotated, the old refresh token stops working, so the plugin persists rotated cookies through `client.auth.set` on every refresh. Concurrent refreshes share one promise, and a 401 triggers one refresh and retry.
- Live run of `probe/live-smoke.mjs`:
  - Authorize found/created the app; refresh rotated all three cookies and persisted them via `client.auth.set`; usage reported credits / app runs / API requests.
  - Non-streaming `gpt-4o-mini` returned `Pong.` with Dify usage.
  - Two-turn `gpt-6-luna` tool call: turn 1 returned `tool_calls` (`get_weather({"city":"Taipei"})`); turn 2, after supplying the tool result, returned text `It’s currently sunny in Taipei, with a temperature of 25°C.` with `finish_reason=stop`.
  - Streaming `gemini-3.5-flash-lite` returned `1 2 3` with a usage chunk and `[DONE]`.
  - 4 LLM calls consumed 4 credits (`159 -> 155`).

## Supported models (23)

The catalog snapshot lives in `probe/catalog-snapshot.json` and `scripts/build-catalog.mjs` generates `src/catalog.mjs`. All models declare `attachment: false` and text-only input/output; the bridge does not forward images.

| Family | Models (context / output tokens) | Tools | Reasoning mapping |
|---|---|---|---|
| OpenAI | `gpt-6-luna`, `gpt-5.6-luna` (1,050,000 / 128,000); `gpt-5.4-mini`, `gpt-5.2`, `gpt-5.1` (400,000 / 128,000); `gpt-4.1`, `gpt-4.1-mini-2025-04-14` (1,047,576 / 32,768); `gpt-4o-mini`, `gpt-4o-mini-2024-07-18` (128,000 / 16,384) | All true | `reasoning_effort` passed through (`none/low/medium/high/xhigh/max`, depending on model rules) |
| Gemini | `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-3-flash-preview` (1,048,576 / 65,536) | All true | `reasoning_effort` mapped to `thinking_level` (Minimal/Low/Medium/High); `max_tokens` mapped to `max_output_tokens` |
| Tongyi | `qwen3.7-max`, `qwen3.7-plus` (1,000,000 / 131,072); `qwen3.6-plus`, `qwen3.6-flash`, `qwen3.5-plus`, `qwen3.5-flash` (1,000,000 / 65,536); `qwen3-vl-plus` (262,144 / 32,768, no tool-call feature); `qwen-plus-latest`, `qwen-plus` (1,000,000 / 32,768); `qwen-max` (32,768 / 8,192); `qwen-flash` (1,000,000 / 32,768) | True except `qwen3-vl-plus` (all Tongyi models currently fail upstream with HTTP 400) | `reasoning_effort` other than `none` sets `enable_thinking: true`; `none` sets `false` |

Provider IDs, model IDs, and each model's accepted completion parameters come from the live `parameter-rules` API. `response_format` mapping:

- OpenAI (and Tongyi 3.7 models with `response_format` + `json_schema`): `response_format: "json_schema"` plus `json_schema` as a JSON string.
- Gemini: sends only `json_schema` (Gemini's parameter rules have no `response_format`; live testing confirmed `json_schema` alone returns the strict wrapper JSON).
- Tongyi models without a `json_schema` parameter (3.6/3.5/vl/plus/max/flash): fallback to `response_format: "json_object"` with the schema placed in the prompt.
- Non-tool requests with a client `response_format`: passed through when supported; Gemini `json_object` becomes a prompt instruction; unsupported `json_schema` returns HTTP 400.

## Tool-call emulation details

When `tools` is present and `tool_choice !== "none"`, `pre_prompt` contains:

- the caller's system/developer messages;
- calling instructions, the tool list JSON (name/description/parameters), and the wrapper JSON Schema;
- the `tool_choice` rule (`required`, a named tool, or auto).

Flattened message transcript (`query`):

```text
[user]
...
[assistant]
[assistant tool calls]
- get_weather({"city":"Taipei"}) id=call_1
[tool result name=get_weather id=call_1]
{"temperature_c":25,"condition":"sunny"}
[user]
...
```

Wrapper schema (strict, every object has `additionalProperties: false`):

```json
{
  "type": "object",
  "properties": {
    "type": { "type": "string", "enum": ["text", "tool_calls"] },
    "content": { "type": "string" },
    "tool_calls": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": { "type": "string" },
          "name": { "type": "string" },
          "arguments": { "type": "string" }
        },
        "required": ["id", "name", "arguments"],
        "additionalProperties": false
      }
    }
  },
  "required": ["type", "content", "tool_calls"],
  "additionalProperties": false
}
```

If the model returns `tool_calls`, the plugin emits OpenAI `message.tool_calls` (`finish_reason: "tool_calls"`). If it returns `text`, the plugin emits a normal message (`finish_reason: "stop"`). Tool mode buffers the complete Dify reply (the upstream request still uses streaming to avoid edge timeouts), so `stream: true` sends OpenAI SSE chunks after buffering. Non-tool streaming forwards tokens incrementally. If JSON parsing fails, the raw answer is returned as text without an extra retry or credit charge.

The prompt explicitly tells the model: if a `[tool result]` is already present, answer with `text` using the result and do not repeat the same call. Without that sentence, the first live test had `gpt-6-luna` call the tool again on turn 2; after adding it, live verification returned the final text.

## Limitations and risks

- **Terms of Service / account risk**: Using Console cookies and the debug endpoint to expose model quota may violate Dify's terms and result in sandbox/account suspension. This plugin is for experimenting with your own sandbox workspace; do not pool multiple accounts or resell access.
- **One-time 200 credits**: Sandbox trial credits do not reset; when exhausted, Dify returns a quota error (mapped by the plugin to HTTP 429 `quota_exceeded`). The 500 app runs and 50 req/min workspace limits may be reached first.
- **Cookie handling**: `__Host-refresh_token` is valid for ~30 days and rotates. The plugin calls `client.auth.set` immediately after refresh; if the process dies between rotation and persistence, the old refresh token is invalid and you must paste cookies again. If `client.auth.set` fails, the plugin logs to stderr and keeps using the new cookies in memory.
- **Emulated tools**: This is not native provider function calling. Models may ignore the wrapper (falling back to text), the prompt uses more tokens, and the caller agent must validate tool arguments.
- **No images or files**: `attachment: false`; `image_url` parts in multimodal content become `[image omitted: magpie-dify only forwards text]`.
- **No stop sequences**: These Dify provider parameter rules have no `stop`; `seed` and `top_k` are forwarded only for models that support them.
- **No separate `reasoning_content`**: Dify `message_end.metadata.reasoning` may contain a reasoning summary, but only answer text and usage are currently emitted. `reasoning_effort` maps to OpenAI `reasoning_effort`, Gemini `thinking_level`, or Tongyi `enable_thinking`.
- **Multiple accounts**: `auth.single=false`; each Dify account has its own cookies and app. `maxConcurrency: 1` avoids contention over trial credits and the 50 rpm limit.
- **Console debug leaves app run records**: Every request creates a debug run in the `magpie-dify` app and increments `app_runs`; reaching 500 hits the workspace quota.
- **`model_config` replaces the whole config**: The plugin sends a complete `model_config` every request; changes to Dify's validation or prompt schema require an update.

## Repository layout

```tree
magpie-dify/
  index.mjs                  # magpie plugin: config/provider/auth(loader, usage)
  src/
    catalog.mjs              # generated 23-model catalog + rows
    cookies.mjs              # Netscape/Cookie header/JSON parser, Set-Cookie/JWT helpers
    dify.mjs                 # console client: refresh, 401 retry, app ensure, SSE chat, usage APIs
    prompt.mjs               # message flattening, tool wrapper schema/prompt, param mapping
    openai.mjs               # OpenAI completion / SSE responses
  probe/
    catalog-snapshot.json    # captured live model/rules metadata
    catalog-probe.mjs        # refresh snapshot (0 credits)
    live-smoke.mjs           # live acceptance (spends 4 credits)
  scripts/build-catalog.mjs  # regenerate src/catalog.mjs from snapshot
  tests/                     # bun unit tests (mocked fetch)
  package.json
```

## Installation and sign-in

Install from the GitHub repository (requires Bun; magpie itself uses/downloads Bun when needed; this package is verified with `bun test`):

```bash
git clone https://github.com/anton1615/magpie-dify.git
cd magpie-dify
bun test
magpie plugin add github:anton1615/magpie-dify
# Or install from the local clone:
# magpie plugin add ./
```

In the magpie UI, add the **Dify Cloud** provider, sign in, and paste cookies. Three input formats are accepted:

1. **Netscape `cookies.txt`** (curl jar / browser extension export, recommended; includes `#HttpOnly_cloud.dify.ai` lines);
2. **Cookie header**: `__Host-access_token=...; __Host-refresh_token=...; __Host-csrf_token=...`;
3. **JSON**: `{ "__Host-access_token": "...", ... }` or a browser cookie array JSON (`[{name,value,domain}]`).

The three required cookies are `__Host-access_token`, `__Host-refresh_token`, and `__Host-csrf_token`. Authorize calls `/console/api/account/profile` for verification and finds or creates the `magpie-dify` chat app; creating the app costs no credits. The plugin does not store files itself; magpie persists the auth record in `plugin-auth.json` (the cookies JSON lives inside `access`).

No Dify API key or `.env` is needed. Models are exposed in magpie as `dify/<model>` (for example `dify/gpt-6-luna`, `dify/gemini-3.5-flash-lite`).

## Development and verification commands

```bash
git clone https://github.com/anton1615/magpie-dify.git
cd magpie-dify

# Unit tests (mocked fetch; no network, no credits spent)
bun test                                   # 39 pass

# Optional: refresh model catalog and parameter rules (0 credits)
DIFY_STATE_FILE=/tmp/magpie-dify-state.json bun probe/catalog-probe.mjs --write
node scripts/build-catalog.mjs

# Live acceptance (rotates cookies once + 4 LLM calls = 4 credits)
DIFY_COOKIE_FILE=/tmp/dify_cookie_refreshed.txt \
DIFY_STATE_FILE=/tmp/magpie-dify-state.json \
bun probe/live-smoke.mjs
```

`probe/live-smoke.mjs` requires `DIFY_COOKIE_FILE` (raw Cookie header) or `DIFY_COOKIES`. The rotated auth JSON is written only to `DIFY_STATE_FILE` with mode `0600`, and cookie values are never printed. If cookies have expired, export fresh cookies from the browser, or convert the cookies inside the `access` field of `DIFY_STATE_FILE` back into a Cookie header.
