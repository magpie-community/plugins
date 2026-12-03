# Infinall chat protocol notes

Captured from `https://app.infinall.ai/chat` on 2026-12-03.

## Auth

- The web app keeps `accessToken` in memory only.
- Refresh: `POST https://api.infinall.ai/api/v1/auth/refresh` with session cookies.
- Normal API requests use `Authorization: Bearer <accessToken>` and `X-Workspace-Id`.

## Chat

- Base: `https://app.infinall.ai/api/v1/chat`
- Start a reply: `POST /api/chat` with `multipart/form-data`
- Fields observed:
  - `message`
  - `conversation_id`
  - `model`
  - `history` — JSON array of prior user/assistant messages
  - `doc_ids` — JSON array
  - `user_seq`
  - `brand_id`
  - `web_search`
  - `thinking`, `effort`
  - `title`
  - `time_zone`
- Response: `201` + `{"run_id":"...","council":false}`
- Events: `GET /api/runs/{run_id}/events?after={lastId}` returns SSE.
- String `data:` frames are assistant text deltas; JSON frames are control/meta (`context`, `model`, `thinking`, `search`, `run_end`, etc.).

## Known models observed

- `claude-opus-5-5`
- `claude-sonnet-5-5`
- `claude-fable-5-2`
- `gpt-6.2-astra`
- `gpt-6.2-sol`
- `FW-GLM-5.3`
- `Kimi-K3.1-Pro`
