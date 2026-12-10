[English](README.md) | [中文](README.zh-CN.md)

# magpie-scnet-plus

![SCNet](icon.png)

[![npm](https://img.shields.io/npm/v/magpie-scnet-plus.svg)](https://www.npmjs.com/package/magpie-scnet-plus)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A [magpie](https://github.com/yetone/magpie) provider plugin (`scnet`) that brings **SCNet (超算互联网)** models, per-model free-credit quotas, dynamic `FREE` badges, web Cookie sign-in, and daily check-in to any agent routed through magpie — Claude Code, Codex, Gemini CLI, OpenCode, pi, and others. Zero runtime dependencies, no build step.

## Architecture

```
 Claude Code / Codex / OpenCode / pi …
        │  Anthropic · Responses · Chat · Gemini
        ▼
 magpie gateway (127.0.0.1:3425)
        │  OpenAI Chat Completions (stream / non-stream)
        ▼
 magpie-scnet-plus ── auth · catalog merge · effort map · retry · quota
        ├──▶ https://api.scnet.cn/api/llm/v1/chat/completions   (LLM inference)
        ├──▶ https://api.scnet.cn/api/llm/v1/models             (live model list)
        └──▶ https://www.scnet.cn/acx/... & /sso/...            (SMS/Cookie login, quota, check-in)
```

## Key features

- **Zero dependencies, no build step.** Pure ESM (`"type": "module"`) built solely on Node/Bun built-ins and global `fetch` / `Response` / `TransformStream`.
- **Complete model catalog + live gateway sync.** Reads full model metadata (`contextWindow`, `maxTokens`, `input`, `reasoning`, `thinkingMode`, `toolCalling`, `priceLabel`) from `~/.sclaw/agent/models.json`, merges live models from `GET /models`, and falls back to `BUILTIN_MODEL` (`SCNet-Max`) when neither is available. Models the catalog does not describe (new gateway ids) are listed with their id only — the plugin does not invent a context window, output limit or reasoning support for them.
- **Per-model quota windows & dynamic `FREE` badges.** Queries `/acx/charge/account/llmapi/resource/list/statistics` for accounts with platform cookies, aggregates active free-credit packages by model (`amount` / `limit` / `runsOutAt`), and automatically labels models with active free balance (`balance > 0` or `priceLabel === 'free'`) with `free: true` and `tag: 'FREE'`. Models without `priceLabel: 'free'` are paid: calling them bills your SCNet account.
- **Four sign-in methods.** Supports SMS login, guided Web Cookie login (`F12 → Network → Refresh`), manual `sk-…` API key, and local SCNet Desktop Client import (reusing its `accessToken` session when still valid).
- **Resilient upstream fetch layer.** Handles transient 5xx disguised as `invalid_request_error`, `400 + 10013` signature retries, mid-stream SSE drops, `max_completion_tokens → max_tokens`, `x-magpie-effort` (`off → none`) mapping, and `429 SCNET_FREE_CREDIT_EMPTY` failover.
- **Tested offline.** The `node --test` suite mocks `globalThis.fetch` end-to-end with zero live network calls.

## Quick start

```sh
magpie plugin add magpie-scnet-plus
magpie plugin login scnet
magpie provider test scnet SCNet-Max
magpie quota
```

| Sign-in method | Capabilities |
| --- | --- |
| **SCNet 手机短信登录** (SMS) | Model inference, per-model free-credit quota, `FREE` badges, manual/daily auto check-in, and 6-day key renewal via session cookies. |
| **SCNet 网页 Cookie 登录** (Web Cookie) | Opens `https://www.scnet.cn/ui/console/index.html#/llm/free-credit` and guides copying `Cookie` / `Token` from DevTools Network (`F12 → Network → Refresh`). Automatically exchanges an `sk-…` key and enables quota, `FREE` badges, and check-in. |
| **SCNet 模型服务 API Key** | Direct `sk-…` key for model inference (no platform cookies; `usage` explains that quota queries require a session login). |
| **导入本机 SCNet 客户端 Key** | Read-only import of the local SCNet Desktop Client key (`~/.sclaw/agent/scnet-credentials`) and `accessToken` (`scnet-client/config.json`); enables quota & check-in when the client session is valid, otherwise falls back to API key mode. **Importing copies the client's sign-in session into magpie**: it is stored as the account cookie, and when the 6-day key expires the plugin uses it to create its own activity API key, which replaces the imported client key. |

## How it works

1. **Model discovery (`config` & `provider.models`)**
   - Loads all models from `~/.sclaw/agent/models.json` (`providers.scnet.models[]`) with `SCNet-Max` prioritized.
   - Calls `GET https://api.scnet.cn/api/llm/v1/models` with the account's `sk-` key and merges any additional gateway models not yet in the local catalog.
   - When platform cookies are available, fetches active free-credit packages and marks models with `balance > 0` (or `priceLabel === 'free'`) as `free: true` + `tag: 'FREE'`.
2. **Request forwarding (`auth.loader`)**
   - Accepts only `${DEFAULT_BASE_URL}/chat/completions`, strips caller `cookie` / `x-api-key` / `x-goog-api-key` / `content-length`, injects `Authorization: Bearer <key>`, and rewrites `max_completion_tokens` → `max_tokens` and `x-magpie-effort` (`off` → `none`) → `reasoning_effort`.
   - Maps upstream quota exhaustion on `SCNet-Max` to HTTP `429` (`SCNET_FREE_CREDIT_EMPTY`) so magpie can fail over to another account.
3. **Quota & check-in (`auth.usage`, `auth.checkin`, `auth.refresh`)**
   - Uses `www.scnet.cn/acx/...` with `jsessionid` + `Token` cookies and `scnet-client/4.2.3` headers.
   - Pure API-key accounts without cookies remain usable for chat and return `{ windows: [], error: '当前为纯 API Key 账号，无法查询平台额度' }` without triggering `signIn: 'expired'`.

## Security & credentials

- Account `cookies`, `sk-` keys, and session metadata are managed by magpie in `plugin-auth.json` (`0600`), never written inside the plugin directory.
- Local client import reads `~/.sclaw/agent/scnet-credentials/*.json` and `%APPDATA%/scnet-client/config.json` in read-only mode.
- Platform `www.scnet.cn` session cookies and model-gateway `api.scnet.cn` keys are strictly isolated and never sent across domains.

## Development

```sh
npm test   # node --test (mocks globalThis.fetch, no real network requests)
```

## Credits

`magpie-scnet-plus` is built on [Phoeky/magpie-scnet-connect](https://github.com/Phoeky/magpie-scnet-connect), the magpie port of [Phoeky/dsh-scnet-connect](https://github.com/Phoeky/dsh-scnet-connect).

- `LICENSE`, `icon.png`, `lib/scnet-benefits.js`, `lib/scnet-fetch.js` and `lib/scnet-web-login.js` come from `magpie-scnet-connect`.
- `lib/magpie.js` and `test/magpie.test.js` started from that project and were extended here.

This plugin's own additions are the full model catalog and gateway `/models` merge, per-model free-credit quota windows, dynamic `FREE` badges, the guided web Cookie sign-in and desktop session reuse.

## License

MIT. See [Magpie Plugin Docs](https://usemagpie.ai/docs/zh/plugins).
