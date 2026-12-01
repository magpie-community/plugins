# opencode-spiritt-auth

[Magpie](https://usemagpie.ai) / [OpenCode](https://opencode.ai) provider plugin for **Spiritt** (`*.spiritt.app`), converted from [Spiritt2api](..).

## Features

- **Workspace Cookie Auth**: Sign in using your Spiritt workspace URL (`https://<workspace>.spiritt.app`) and `__Host-spiritt-function` cookie.
- **Auto Session Refresh**: Automatically calls `/_auth/function/refresh` on `401` or redirect and persists rotated host-only cookies.
- **Dynamic Model Catalog**: Fetches available models from `/api/models`.
- **Quota & Balance**: Reports total balance and daily free credits from `/api/v1/org/billing` on the Magpie usage card.
- **Chat Completions & Streaming**: Translates OpenAI `/chat/completions` (both JSON and SSE `stream: true`) to Spiritt's `/api/chat/start` and `/api/pi/conversations/:id/history` polling.
- **Images & Tool Calling**: Supports base64 `image_url` uploads via `/api/upload` and OpenAI `tools` / `tool_choice` via validated client-tool JSON bridging.

## Installation

Add locally in Magpie:

```sh
magpie plugin add ./magpie-plugin
```

Or install from GitHub:

```sh
magpie plugin add https://github.com/avilliai/magpie-spiritt
```

## Testing

```sh
node --test index.test.mjs
```
