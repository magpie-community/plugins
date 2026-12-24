# N33 AI provider plugin for magpie / OpenCode

Signs in to **https://n33.ai/** and exposes its chat models to magpie and OpenCode as OpenAI-compatible `/v1/chat/completions`.

## Install

```sh
magpie plugin add magpie-n33
magpie plugin login n33
```

Or install from GitHub: `magpie plugin add github:scybwdf/magpie-n33`.
Plugin page: https://usemagpie.ai/p/magpie-n33 · https://usemagpie.ai/p/github/scybwdf/magpie-n33

The earlier npm name `magpie-opencode-n33-auth` is deprecated; use `magpie-n33`.

## Sign-in

`magpie plugin login n33` offers four methods:

1. **N33 AI account (browser, automatic)** — opens a local page (`http://127.0.0.1:<port>/`). If you are already signed in to n33.ai in a local Chromium-family browser (Chrome / Edge / Brave / Chromium), the plugin detects the session and connects automatically in ~2 seconds. Otherwise click **打开 n33.ai 登录** and sign in with Google; the page polls and connects without any copy-paste. Email + password and pasting a session token are kept as fallbacks.
2. **N33 AI remote sign-in (servers / Docker)** — no `127.0.0.1` callback page is needed. magpie shows a paste box (`method: "code"`): open `https://n33.ai/chat` in your own browser, sign in, then paste the `__Secure-n33.session_token` cookie value (32-char token or `<token>.<signature>`), or paste `email:password` for the plugin to exchange for a session token. The password is never saved.
3. **Free guest session** — calls `POST /api/auth/sign-in/anonymous` and gets a 30-day bearer token with no account.
4. **Existing N33 bearer token** — paste a token from your browser session.

The plugin reads **only** the `n33.ai` `__Secure-n33.session_token` cookie from the local Chromium cookie store, decrypts it with that browser's own Safe Storage key (macOS Keychain, Windows DPAPI, Linux fixed key), and validates it against `/api/v1/me`. Passwords are never saved. Sign-ins are stored by magpie in `~/.config/magpie/plugin-auth.json` as session tokens only. `auth.refresh` re-reads the same account's cookie from the browser before the 30-day session expires, and `auth.same` deduplicates repeated sign-ins of the same uid/email. Multiple accounts are supported (`n33`, `n33#xxxxxx`).

## Models

| Model | Notes |
| --- | --- |
| `n33/n33-chat` | Claude Haiku 4.5 — free |
| `n33/n33-gpt` | GPT-5.6 Luna — free |
| `n33/n33-grok` | Grok 4.5 — free |
| `n33/n33-claude-sonnet` | Claude Sonnet 5 — ~2 energy/reply |
| `n33/n33-claude-opus` | Claude Opus 5 — ~5 energy/reply |
| `n33/n33-gpt-terra` | GPT-5.6 Terra — ~2 energy/reply |
| `n33/n33-gpt-sol` | GPT-5.6 Sol — ~6 energy/reply |
| `n33/n33-gpt-astra` | GPT-6 — ~10 energy/reply |
| `n33/n33-grok-4-6` | Grok 4.6 — ~2 energy/reply |
| `n33/n33-grok-4-7` | Grok 4.7 — ~10 energy/reply |

Guest sessions see the 3 free models; signed-in accounts also see the 7 Pro models (billed from the account's energy balance). `auth.usage` shows the live balance and remaining daily allowance from `/api/v1/energy`, and `auth.checkin` claims the daily +10 energy grant.

## Daily check-in

N33 gives signed-in accounts +10 energy once a day through the "Your daily +10 energy is ready" banner on n33.ai. The plugin implements `auth.checkin` against the same endpoints (`GET /api/v1/energy/availability` and `POST /api/v1/energy/claims` with `{"kind":"daily"}`), returning `claimed`, `done`, or `ineligible`.

In magpie, open **Settings → Daily check-in** and turn on **N33** (stored as `"pluginCheckins": { "n33": true }` in `~/.config/magpie/settings.json`). magpie then claims the daily bonus automatically once a day for each signed-in N33 account, and its **Check in now** button asks immediately. Guest sessions have no daily energy to claim.

## Options and hooks

- **`free_only`** (`magpie plugin options <plugin> '{"free_only":true}'`): lists only the 3 free models and rejects Pro model requests locally, so no energy is spent.
- `config.searches = true`: passes a client's web search through to n33's `webSearch` field.
- `auth.importFrom / importFroms / import`: import one or more N33 session tokens from a JSON file or pasted text.
- `auth.refresh / refreshLead / rotating / maxConcurrency`, `provider.models` with fallback markers, `auth.usage`, `auth.checkin`, `auth.same`.

## System role, images and tools

N33's chat endpoint only accepts one user turn plus history, so the plugin adapts the OpenAI features around that:

- **System / developer messages** are folded into the start of the user turn as a natural-language instruction block (N33 has no system role).
- **Images and files**: `image_url` parts (base64 data URLs or http(s) URLs) and `file` parts are uploaded through N33's staged attachment flow (`POST /api/chat/attachments/upload-url` → signed `PUT` → `attachments` form field). Images: JPEG/PNG/GIF/WebP, PDFs (Claude/Grok models), and text files (`txt`, `md`, `csv`, `json`, `yaml`, …) inlined as text. 10 MB per file.
- **Tool calls**: N33 has no native tool API, so `tools` / `functions` are explained in the prompt and the plugin parses a fenced ```` ```tool_call ```` JSON block (single object or array) from the reply into OpenAI `tool_calls` (`finish_reason: "tool_calls"`), both for non-streaming and streaming responses. `role: "tool"` results and prior `tool_calls` are folded back into history for the next turn. `tool_choice: "none"` disables the emulation. Tool calling is prompt-emulated, so weaker models may occasionally ignore a tool or wrap the call differently.
- **Concurrency**: N33 allows one streaming answer per session and answers a second concurrent request with HTTP 200 + `"Your previous answer is still being written"`. The plugin queues requests per credential (`acquireChat`) and briefly retries that busy notice, so parallel callers (e.g. magpie's "test all models") complete instead of failing.

## Limitations

Upstream `/api/chat/stream` is a consumer chat endpoint: no native tool-calling API, no system role, no official model-list or token-usage API. Images, PDFs and text files work through the attachment flow and tool calls / system prompts are emulated in the plugin.

A single `message.content` is limited to 2000 characters for guests and 6000 for signed-in accounts; `history` is not counted. For guest sessions the plugin moves gateway-injected system/tool instructions into the first `history` turn so the user's own message keeps the full 2000-character budget (preventing "Your previous answer is still being written"-style declines from long injected context on a short "你好呀"), and returns a clear 400 error if the user's own input still exceeds it. Token numbers in `usage` are estimates.

## Development

```sh
node --test test/          # offline contract tests (no sign-in)
N33_LIVE=1 node --test test/  # include live n33.ai integration tests
```
