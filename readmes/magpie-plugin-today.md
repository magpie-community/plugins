<div align="center">

<a href="https://github.com/HQ-YYK/magpie-plugin-today"><img src="https://raw.githubusercontent.com/HQ-YYK/magpie-plugin-today/main/assets/icon.png" width="104" alt="Today AI"></a>

# magpie-plugin-today

### Both Today AI sites, one plugin. Native tool calling included.

**Use your Today AI China (`todayai.cn`) and International (`today.ai`) plans in any agent.**<br>
One-click isolated browser sign-in, real WebSocket streaming, live model tiers, `reasoning_content`,<br>
and dual-site native tool calling (`tool_calls`) — with zero runtime dependencies.

[![npm](https://img.shields.io/npm/v/magpie-plugin-today?label=npm&color=111111)](https://www.npmjs.com/package/magpie-plugin-today) [![Stars](https://img.shields.io/github/stars/HQ-YYK/magpie-plugin-today?style=flat&color=111111)](https://github.com/HQ-YYK/magpie-plugin-today/stargazers) [![Node](https://img.shields.io/badge/node-%3E%3D22.19-111111)](package.json) [![License](https://img.shields.io/badge/license-MIT-111111)](LICENSE)<br>
![macOS](https://img.shields.io/badge/macOS-000000?logo=apple&logoColor=white) ![Windows](https://img.shields.io/badge/Windows-0078D4?logo=windows&logoColor=white) ![Linux](https://img.shields.io/badge/Linux-FCC624?logo=linux&logoColor=black) ![OpenCode](https://img.shields.io/badge/OpenCode-1.x%20%2F%202.x-111111)

**[Quick Start](#quick-start)** &nbsp;·&nbsp; **[Providers](#providers)** &nbsp;·&nbsp; **[What It Does](#what-it-does)** &nbsp;·&nbsp; **[Privacy](#privacy--security)** &nbsp;·&nbsp; **[Changelog](CHANGELOG.md)** &nbsp;·&nbsp; **English** · [简体中文](README.zh-CN.md)

</div>

<br>

> [!WARNING]
> **Unofficial — account suspension / ban risk (`BANNED_USER`).** This plugin connects to Today AI via unofficial desktop/web client protocols and may violate Today AI's Terms of Service. Automated or high-concurrency usage, frequent proxy IP switching, or free international (`today.ai`) accounts carry a real risk of rate-limiting or permanent account ban. For personal use only — use a secondary account if concerned, keep a stable IP, and do not use for bulk/abusive traffic. If you also enable `hub-today` / `hub-today-intl` in `magpie-providers-hub`, both share the same Today account quota pool.

## Quick start

**1 · Install.** Open **[magpie](https://usemagpie.ai)** → **Plugins → Discover** → search **`Today AI`** (`magpie-plugin-today`) → click **Install**.

Or from the terminal:

```sh
magpie plugin add magpie-plugin-today
```

**2 · Sign in.** Open **Providers → Add provider** and pick **Today AI** (`today`) or **Today AI Global** (`today-global`). Click **One-click browser sign-in** — an isolated temporary Chrome/Edge window opens the official login page (Google, Apple, Email, or Phone) and closes itself automatically once signed in.

```sh
magpie plugin login today         # China (todayai.cn)
magpie plugin login today-global  # International (today.ai)
```

<sub>No desktop browser (e.g. headless Linux / SSH)? Use **Phone OTP** (China), **Email OTP** (Global), or **Paste Cookie / Bearer** directly in the prompt.</sub>

**3 · Pick a model.** Open **Agents** in magpie, pick your client (Claude Code, Codex, OpenCode, Cursor, ZCode, etc.), and choose any `today/<model>` or `today-global/<model>` discovered live from your account.

## Providers

One package registers two completely isolated providers — separate auth domains, session stores, model catalogs, and connector devices:

| Provider ID | Site | API / Auth | Sign-in methods |
| :-- | :-- | :-- | :-- |
| `today` | Today AI China (`todayai.cn`) | `api.todayai.cn` / `auth.todayai.cn` | **Browser one-click**, Phone SMS OTP, Cookie / Bearer |
| `today-global` | Today AI Global (`today.ai`) | `api.today.ai` / `auth.today.ai` | **Browser one-click** (Google / Apple / Email), Email OTP, Cookie / Bearer |

## How it works

```mermaid
flowchart LR
  A["Any Agent<br/>Claude Code · Codex · OpenCode"] --> M["magpie Gateway<br/>127.0.0.1:3425"]
  M --> P["magpie-plugin-today<br/>today · today-global"]
  P -- "WebSocket + Device Tools<br/>invocation.request / result" --> T["Today AI API<br/>todayai.cn · today.ai"]
  P -. "HTTP Polling Fallback" .-> T
```

## What it does

| | |
| :-- | :-- |
| **Dual-site native tool calling** | When a request includes OpenAI `tools[]`, registers or reuses a deterministic connector device per `(site, account)`, uploads the tool catalog after WS handshake, suspends the run on `invocation.request`, returns standard `tool_calls` (streaming, non-streaming, and multi-step tool loops), and resumes the exact same WS run when the agent sends back `role: "tool"`. |
| **Real WebSocket streaming** | Connects directly to Today's canonical WebSocket (`event.push`) with automatic HTTP polling catch-up if the socket drops. |
| **Live model catalog (v2 + v1)** | Discovers all official and BYOK custom models live from `/v1/model-services/catalog` and `/v1/model-services/selection`, seamlessly falling back to `/v1/pricing/status`. Serializes `PUT` model switch + `POST /v1/messages` per account so concurrent requests never cross models. |
| **Reasoning & system prompts** | Passes Today's thinking stream through as standard `reasoning_content` (streaming & non-streaming) and preserves `system` / `developer` instructions on the first turn of each task conversation. |
| **Per-session task isolation** | Maps each magpie session to its own Today task conversation by default — never pollutes your main chat and never calls `message-deletions` to hide history. |
| **Image attachments (SSRF-safe)** | Uploads `data:image/*;base64,...` attachments to `/v1/files`. Refuses arbitrary `http(s)` URLs by design so no remote or localhost SSRF is possible. |
| **Quota & rate-limit aware** | Reports the plan's monthly usage window (`resetsAt`) and its breakdown categories (complex tasks, scheduled tasks, daily brief, memory updates, cloud computer — `aside`, as they draw from the same plan quota) to magpie's quota card. Counts reset cards from `/v1/pricing/resets` in the current `items` + `totalCount` shape and lists their real expiries (`2199-12-31` is a never-expires sentinel); reports `renew: auto` only for `active`/`trialing`/`renewing` subscriptions and `off` for `none`/cancelled/expired. Forwards upstream `429 Retry-After` headers and deduplicates concurrent `/api/token` refreshes. |

## Platforms & hosts

Pure Node ESM with **zero runtime dependencies** and no native binaries:

| Platform / Host | Support | Auto-detected browsers for one-click sign-in |
| :-- | :-- | :-- |
| **macOS** (Apple Silicon / Intel) | Supported | Chrome, Edge, Chromium, Brave (`/Applications`, `~/Applications`) |
| **Windows** | Supported (verified) | Chrome, Edge, Brave (`Program Files`, `LocalAppData`) |
| **Linux** | Supported | `google-chrome`, `chromium`, `microsoft-edge`, `brave-browser` |
| **magpie Desktop & CLI** | Supported | One-click install from Discover or `magpie plugin add` |
| **OpenCode 1.x / 2.x** | Supported | Dedicated `opencode.mjs` (1.x) and `opencode2.mjs` (2.x) entries |

## Privacy & security

| | |
| :-- | :-- |
| **No keychain or browser DB access** | One-click sign-in always launches a fresh temporary `--user-data-dir` and deletes it immediately on close. Never touches your everyday browser profile, OS Keychain, or Windows DPAPI. |
| **Loopback CDP + strict domain allowlist** | Binds CDP exclusively to `127.0.0.1` on an ephemeral port and only reads official session cookies matching the exact target site domain. |
| **No hidden deletions** | Never calls `message-deletions`; all isolated task conversations remain visible and auditable in your Today account. |
| **Zero third-party traffic** | Communicates exclusively with official `todayai.cn` and `today.ai` domains. |

## Options & environment

```sh
magpie plugin options today '{"isolation":"task","attachments":true,"reasoning":true,"tools":true,"contextWindow":200000}'
magpie plugin options today-global '{"isolation":"task","attachments":true,"reasoning":true,"tools":true,"contextWindow":200000}'
```

| Option | Default | Description |
| :-- | :-- | :-- |
| `isolation` | `"task"` | `"task"` creates one Today task conversation per session (preserving first-turn `system` prompt); `"main"` shares the account main chat |
| `tools` | `true` | Enable dual-site native device tool calling (`capabilities.toolcall: true`) |
| `reasoning` | `true` | Pass thinking stream through as `reasoning_content` |
| `attachments` | `true` | Upload `data:image/*` attachments and advertise image input |
| `contextWindow` | `200000` | Context window advertised to agents (Today enforces a 1 MiB per-message limit) |

<sub>Optional env vars: `TODAY_BROWSER` (custom Chrome/Edge path), `TODAY_BROWSER_PROFILE` (optional persistent isolated profile dir; empty by default), `TODAY_CN_{API,WEB,AUTH}_BASE`, `TODAY_GLOBAL_{API,WEB,AUTH}_BASE`.</sub>

## Development

```sh
npm test       # 43 offline unit, contract, dual-site E2E & tool-calling tests
npm run probe  # Live endpoint & OTP schema probe against todayai.cn & today.ai (no account needed)
```

## Credits

Built with inspiration and protocol references from:

- [Souitou-iop/magpie-plugin-today-auth](https://github.com/Souitou-iop/magpie-plugin-today-auth) — Today AI (`todayai.cn`) canonical messaging, task isolation, file uploads, quota mapping, and phone OTP protocol.
- [Cheyenne-xu/magpie-plugin-today-auth](https://github.com/Cheyenne-xu/magpie-plugin-today-auth) — Connector device tools protocol (`/registry/devices/{id}/tools` and WebSocket `invocation.request` / `invocation.result` suspend-and-resume).
- [magpie-community/plugins · workbuddy](https://github.com/magpie-community/plugins/tree/main/packages/workbuddy) — Dual-site plugin structure, OpenCode 1.x / 2.x entrypoints, and community compliance patterns.

## License

[MIT](LICENSE)
