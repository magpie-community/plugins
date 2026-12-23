# Google AI Plan (OpenCode)

**English** | [简体中文](./README.zh-CN.md)

An unofficial [Magpie](https://github.com/magpie-ai) provider plugin (`google-ai-plan`, display name `Google AI Plan (OpenCode)`) that bridges Anthropic Messages API requests (`/v1/messages`, streaming SSE & non-streaming JSON, `/v1/messages/count_tokens`) to a locally authenticated [OpenCode](https://opencode.ai) CLI running in ACP mode (`opencode acp`), exposing OpenCode's `google-ai-plan/*` models to Claude Code, OpenCode, and any Anthropic-compatible client connected to Magpie.

## Important Disclosures (Eligibility, Privacy, Account Risk & Local Behavior)

- **Google AI Ultra only & 1-month trial/preview**: Eligible for **Google AI Ultra** subscribers only. Google's announcement describes a 1-month trial/preview period with a monthly allowance for third-party apps without publishing exact quota limits.
- **Privacy & Google's Unpaid Services Terms**: Requests on Google AI Ultra follow **Google's Unpaid Services Terms** — Google logs prompts, code, and responses to improve its models, including through human review — and this plugin sends each agent's full conversation through that channel.
- **Unofficial bridge & account risk**: Although requests go through OpenCode's ACP protocol (`opencode acp`), this is an unofficial bridge/reverse-proxy for third-party agents and there is **no guarantee against account suspension or ban**.
- **Plain-words local credential, proxy & process behavior**:
  - **Credentials**: Runs `opencode auth export google-ai-plan` on your local OpenCode sign-in and copies/imports credentials (including refresh token and DPoP key) into isolated OpenCode profiles under `~/.local/state/magpie-google-ai-plan/accounts/`.
  - **System proxy**: On Windows, reads the WinINET system proxy from the registry when `HTTPS_PROXY` / `HTTP_PROXY` are unset (disable with `OPENCODE_ACP_NO_SYSTEM_PROXY=1`).
  - **Processes & memory**: Multiplexes warm ACP sessions over **1 shared `opencode acp` worker per active account** (up to **3** warm sessions per account and **6** total by default) and serves MCP tools through an in-process Streamable HTTP MCP server (`lib/mcp-http.mjs`, 0 extra `mcp-server.mjs` child processes when supported, with automatic stdio fallback). Auth probes run with `--standalone` so no persistent `opencode serve --service` background daemon is spawned. Idle sessions and workers automatically exit after **5 minutes** (leaving 0 `opencode` processes when idle), and speculative standby is **off by default** (opt-in via `OPENCODE_ACP_STANDBY=1`).

## Comparison with `agy-tui`, `gcp-ai`, and `gemini-web`

| Provider | Endpoint & Client | Models | Quota / Allowance Pool |
| --- | --- | --- | --- |
| **`google-ai-plan`** (`Google AI Plan (OpenCode)`) | Gemini API per-user Google AI Ultra quota through OpenCode's "Connect with Gemini" (`google-ai-plan`) client over `opencode acp` | OpenCode's `google-ai-plan/*` models (Gemini Helium, Gemini 4 Hydrogen, Gemini 4 Neon, Gemini 4 Carbon, Gemini 3.5 Flash-Lite, Gemini Flash-Lite Latest) | Google's per-user third-party app monthly allowance for Google AI Ultra (separate from Antigravity's pool) |
| **`agy-tui`** (Antigravity) | Antigravity's backend driven through `agy`'s interactive TUI | Models offered inside Antigravity (`agy`) | Antigravity's own quota pool |
| **`gcp-ai`** (Vertex AI) | Google Cloud Vertex AI enterprise API | Vertex AI deployed Gemini & partner models | Paid GCP project billing / Vertex AI quotas |
| **`gemini-web`** | Consumer `gemini.google.com` web app endpoint | Consumer Gemini web chat models | Consumer Gemini web app limits |

## Features

- **Isolated multi-account profile management** — runs `opencode` CLI sessions against isolated XDG profiles under `~/.local/state/magpie-google-ai-plan/accounts/<profileId>`. Supports binding your local CLI sign-in (exporting `opencode auth export google-ai-plan` credentials into an isolated backup/profile so switching local CLI accounts will not break Magpie), adding Google AI Ultra accounts via browser OAuth in dedicated XDG profiles, and batch-importing JSON exported from `opencode auth export google-ai-plan`. Deduplicates accounts across Google `sub` / `profileId` / `email` / `credentialId` (`auth.same`) and guards non-isolated default rows against local CLI account drift.
- **Dynamic per-account model & effort discovery** — probes `opencode acp` `session/new` & `session/set_config_option` for all available `google-ai-plan/*` models and supported thinking effort variants (`minimal`, `low`, `medium`, `high`, `xhigh`), with per-account disk caching (24h TTL) and instant static fallback.
- **Full client-side tool bridging over MCP** — attaches a lightweight stdio MCP bridge (`mcp-server.mjs`) to each isolated ACP workspace while sandboxing OpenCode's built-in tools (`"*": "deny"`, `"bridge*": "allow"`). Client tool calls pause the SSE stream with `stop_reason: "tool_use"` and resume seamlessly when the client returns `tool_result` blocks (including multimodal base64 images and `<system-reminder>` blocks).
- **Gemini-safe JSON Schema sanitization** — resolves local `#/...` `$ref` pointers (with cycle detection), lowers `const` to `enum`, normalizes tuple `items`, guarantees typed `items` on arrays, and prunes dangling `required` keys so complex client tool schemas never trigger Gemini 400 validation errors.
- **Account-scoped session pooling, proactive idle reaping & parallel multi-model probes** — scopes warm ACP session pools, locks, and model catalogs by account (preventing cross-account leakage on shared `x-magpie-session` headers), reuses warm sessions across turns and mid-conversation model switches (even when clients preserve or strip `thinking` blocks), forks concurrent fresh probes across distinct models with lock-free parallel cold start (preventing `503 busy` during Magpie's "Test models"), enforces bounded pool caps (**3** processes per account / **6** total across all accounts by default) via LRU eviction and post-burst overflow trimming, proactively stops idle `opencode acp` processes after **5 minutes** of inactivity, dynamically updates tool catalogs (`notifications/tools/list_changed`), isolates side/classifier system prompts, and cleanly reaps child process trees on Windows, macOS, and Linux.
- **Failover-safe pre-stream HTTP error codes** — propagates `401` (`X-Magpie-Sign-In: expired`, retryable across accounts without `X-Magpie-No-Retry`), `403` (disabled/ineligible/region-blocked, retryable across accounts), `429` (with `Retry-After` parsing), `503`, `400` (`X-Magpie-No-Retry: true`), and `502` responses before committing HTTP `200` SSE headers.

## Prerequisites

1. **OpenCode CLI v2.6.5+** (or v2.5+ without Gemini Helium) installed and signed in with an eligible Google AI Ultra account:
   ```bash
   opencode auth login
   opencode auth list
   ```
2. **Magpie** installed locally.

## Installation in Magpie

Install from the Magpie plugin marketplace (or CLI):

```bash
magpie plugin add @magpie-community/opencode-gemini-acp-auth
magpie plugin login google-ai-plan
magpie plugin list
magpie models
```

Or load from a local directory during development:

- **macOS / Linux**: `~/.config/magpie/local-plugins/gemini-acp-opencode`
- **Windows**: `%USERPROFILE%\.config\magpie\local-plugins\gemini-acp-opencode`

```bash
magpie plugin add ~/.config/magpie/local-plugins/gemini-acp-opencode
```

To reload the local plugin after editing files without restarting the Magpie app:

```bash
magpie plugin off ~/.config/magpie/local-plugins/gemini-acp-opencode
magpie plugin on ~/.config/magpie/local-plugins/gemini-acp-opencode
```

You can now select `google-ai-plan/<model-id>` (for example `google-ai-plan/gemini-4-neon` or `google-ai-plan/gemini-4-hydrogen`) in Claude Code or any client pointed at Magpie's gateway.

## Multi-Account Support

You can attach multiple Google AI Ultra accounts in Magpie's provider settings ("Add another key") or via `magpie plugin login google-ai-plan`:

1. **Sign in with Google (use local OpenCode or browser)** — binds your currently signed-in `opencode` CLI account and runs `opencode auth export google-ai-plan` to copy/import its credentials (refresh token and DPoP key) into an isolated backup profile (`kept*`) under `~/.local/state/magpie-google-ai-plan/accounts/` so switching or signing out of the local CLI later does not break Magpie. If the local CLI is not signed in yet, this flow launches browser Google OAuth directly instead of asking you to run `opencode auth login` manually. If another default local account is already registered, the plugin automatically exports the active `google-ai-plan` credential into an isolated XDG profile (reusing any existing profile for the same account) so the two accounts never overwrite each other.
2. **Add another Google AI plan account (browser)** — starts an ephemeral `opencode serve` in a fresh isolated XDG profile (`~/.local/state/magpie-google-ai-plan/accounts/<profileId>`), injects `prompt=select_account` into Google OAuth URLs so you can pick another Google account cleanly, and retires superseded isolated directories when re-signing into an existing account.
3. **Batch JSON import** — paste or select JSON exported by `opencode auth export google-ai-plan` (or `opencode auth export`) in Magpie's import UI; each Google AI plan credential is deduplicated and imported into its own isolated XDG profile, reusing an existing profile directory in place on re-import.

All sign-in and import steps honor Magpie's cancellation `AbortSignal` end-to-end, stopping temporary `opencode serve` / CLI subprocesses and removing incomplete profile directories immediately. Each account runs with isolated XDG directories, its own model catalog cache, and its own 3-slot warm ACP session pool (up to 6 total across accounts by default, with automatic 5-minute idle process exit). On `401` (including detected local CLI account drift when no backup is available), `403`, or `429` (`Retry-After`), Magpie can fail over cleanly to another configured account.

## Environment Variables

| Variable | Description |
| --- | --- |
| `OPENCODE_ACP_BIN` / `OPENCODE_BIN` | Optional explicit path to the `opencode` executable (auto-detected on `PATH`, `~/.opencode/bin`, `pnpm`, and `npm` locations by default). |
| `OPENCODE_ACP_ACCOUNTS_DIR` | Optional directory override for isolated multi-account XDG profiles (defaults to `$XDG_STATE_HOME/magpie-google-ai-plan/accounts` or `~/.local/state/magpie-google-ai-plan/accounts`). |
| `OPENCODE_ACP_CATALOG_CACHE` | Optional file path override for the default account's cached ACP model catalog JSON (isolated accounts store `catalog.json` inside their own profile directory). |
| `OPENCODE_ACP_NO_SYSTEM_PROXY` | Set to `1` on Windows to disable automatic inheritance of the WinINET system proxy (`HKCU\...\Internet Settings`) when `HTTPS_PROXY` / `HTTP_PROXY` are unset. |
| `OPENCODE_BRIDGE_MCP_TRACE` | Optional file path to append JSONL traces of MCP stdio messages for debugging. |
| `OPENCODE_ACP_MCP_TRANSPORT` | MCP bridge transport selection (`auto`, `http`, or `stdio`). Defaults to `auto`, which uses the zero-child in-process Streamable HTTP MCP server (`lib/mcp-http.mjs`) whenever the CLI advertises `mcpCapabilities.http` and falls back to `mcp-server.mjs` stdio otherwise. |
| `OPENCODE_ACP_MAX_PROCS` | Maximum warm ACP sessions per account (multiplexed onto 1 shared `opencode acp` worker per account). Positive integer, default `3`. |
| `OPENCODE_ACP_MAX_TOTAL_PROCS` | Maximum warm ACP sessions across accounts. Positive integer, default `6`, with a minimum of the per-account cap. |
| `OPENCODE_ACP_IDLE_TTL_MS` | Idle timeout in milliseconds before warm `opencode acp` sessions are proactively stopped and exit (default `300000`, 5 minutes). |
| `OPENCODE_ACP_STANDBY` | Speculative standby pre-warming is **off by default** (0 extra idle processes). Set to `1`, `true`, `on`, or `yes` to pre-warm 1 standby session after a spawn when below the per-account and total pool caps. |
| `OPENCODE_ACP_STANDBY_TTL_MS` | Standby expiry in milliseconds when `OPENCODE_ACP_STANDBY=1` is enabled (default `120000`, 2 minutes). |
| `OPENCODE_ACP_THINKING` | Set to `0`, `false`, or `off` to omit ACP thought chunks from responses. |
| `OPENCODE_ACP_EFFORT` | Override requested model effort with `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `none`, or `off`. |
| `OPENCODE_ACP_HISTORY_TTL_MS` | Orphaned bridge session retention in milliseconds. Defaults to 24 hours. Set to `0` to disable pruning. |
| `OPENCODE_ACP_STATE_DIR` | Store `made-sessions.json` here. With only `OPENCODE_ACP_ACCOUNTS_DIR` set, the ledger is `.made-sessions.json` in that directory. Otherwise the ledger is under `$XDG_STATE_HOME/magpie-google-ai-plan` or `~/.local/state/magpie-google-ai-plan`. |
| `OPENCODE_ACP_AUTH_CACHE_MS` | Freshness window (ms) for legacy default-CLI account drift checks when no `kept*` backup exists (default `300000`, 5 minutes; refreshes asynchronously in the background when stale). |

- Spawned `opencode` subprocesses default to lightweight startup flags (`OPENCODE_DISABLE_FILEWATCHER=1`, `OPENCODE_DISABLE_MODELS_FETCH=1`, `OPENCODE_DISABLE_AUTOUPDATE=1`, `OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1`; any explicit environment override wins). Pure-text sessions skip mounting `mcp-server.mjs` and automatically rebuild with MCP if a later turn introduces tools.
- Tool declarations expand local references and normalize unions, array items, enum values, and RE2 patterns before sending them to OpenCode. The bridge filters tools using Anthropic `tool_choice` and adds tool choice and structured output instructions to ACP prompts.
- Image MIME types are verified against file signatures. Text documents carry inline content, and HTTP(S) URLs carry an unread attachment note. Unsupported user attachments return a `400`. Unreadable attachments in tool results produce a text note.
- Warm sessions recognize leading system layout changes, masked values, rewritten tool IDs, and image omission placeholders. Suggestion requests return an empty response and subagent summary requests use a separate session scope.
- Partial tool results return `409 tool_result_mismatch` and leave pending calls intact. Incomplete replay history returns `400 tool_history_incomplete` with `X-Magpie-No-Retry: true`. Cancellation invalidates the session history and reaps an unresponsive child after 1.5 seconds.
- A host-side ledger tracks ACP sessions for deferred orphan cleanup. Windows shutdown reaps child trees in a single batch. Fresh per-account catalog caches support failover when another signed-in account lists the requested model.

## Development & Testing

The test suite uses Node.js's built-in test runner and V8 coverage (`node:test`, Node.js 20+, zero external dependencies), organized into unit suites, subprocess/socket integration suites, and an optional live E2E harness:

```bash
# Run all unit + ACP/MCP integration tests
npm test

# Run unit tests only (Anthropic protocol/schema, multi-account isolation & OAuth, CLI & proxy discovery, OpenCode 2.x adapter)
npm run test:unit

# Run integration tests only (stdio MCP bridge, ACP session lifecycle & TCP control, full bridge + fault-injection mock ACP)
npm run test:integration

# Run the full offline test suite with V8 line/branch/function coverage reporting
npm run test:coverage

# Run high-concurrency mock stress tests (multi-model waves, 3-slot saturation & overflow trimming, contention/aborts, warm reuse)
npm run test:stress

# Run live multi-model concurrent stress tests against a locally authenticated `opencode` CLI
npm run test:stress:live

# Run live end-to-end verification against a locally authenticated `opencode` CLI
npm run test:live
```

### Test Layout

| File | Scope |
| --- | --- |
| `test/anthropic.test.mjs` | JSON Schema sanitization (multi-hop & cyclic `$ref`, RFC-6901 pointers, depth caps), multimodal content translation, thinking/effort resolution, SSE controller & JSON aggregation |
| `test/accounts.test.mjs` | Isolated XDG profile lifecycle, `AsyncLocalStorage` account scoping, `sameAccount` deduplication, `opencode auth export` JSON parsing, `startOAuthLogin` (`auto`/`code`/cancel/error/abandon cleanup) |
| `test/opencode-cli.test.mjs` | ANSI & auth output parsing, WinINET system proxy & `ProxyOverride` injection, `.cmd` shim resolution, workspace sandboxing, ACP catalog probing & TTL cache, process-tree reaping |
| `test/opencode2.test.mjs` | OpenCode 2.x `defineProviderPlugin` adapter (`setup`, OAuth/API-key auth flows, token renewal persistence, credential events, fallback model caching, `wrapFetch` header rewriting) |
| `test/mcp-server.test.mjs` | `mcp-server.mjs` JSON-RPC 2.0 stdio protocol framing (>16 MiB frame recovery, duplicate in-flight IDs, `notifications/cancelled`, `watch` push notifications, TCP control fault handling) |
| `test/mcp-http.test.mjs` | `lib/mcp-http.mjs` in-process Streamable HTTP MCP server (Bearer token auth, JSON-RPC error codes, parallel `tools/call`, `notifications/cancelled`, disconnect cancellation, SSE `notifications/tools/list_changed`, scoped `DELETE` & auto-close) |
| `test/acp-session.test.mjs` | `OpencodeAcpSession` lifecycle, `classifyAcpError` (failover-safe `401`/`403`, `429` `Retry-After`), localhost TCP control token security, `updateTools` synchronization, model/effort switching, `expectedMessages` hygiene, `reapAllSessionsSync` |
| `test/bridge-mock.test.mjs` | Full `OpencodeAcpBridgePlugin` HTTP `/v1/messages` & `/v1/messages/count_tokens` integration against `test/fixtures/mock-opencode-acp.mjs` (session reuse, proactive idle reaping, opt-in standby & cap enforcement, parallel multi-model probes, duplicate-model `503 busy` guard, startup abort/error cleanup, parallel/staggered/omitted `tool_result`, permission sandboxing, HTTP error codes, child crash recovery, 3-slot/account & 6-total LRU pool eviction, browser OAuth / auto-isolation / drift guard / batch import) |
| `test/tool-schema.test.mjs` | Schema expansion, regex safety, Gemini array items and tool selection |
| `test/media.test.mjs` | Images, document sources, search results and tool references |
| `test/history.test.mjs` | Warm history, masking, omitted images and tool replay diagnostics |
| `test/session-ledger.test.mjs` | Windows process helpers and orphan ledger lifecycle |
| `test/stress.mjs` | High-concurrency stress harness (`npm run test:stress` mock mode & `npm run test:stress:live` real multi-model concurrent probe mode) |
| `test/live-e2e.mjs` | Live end-to-end verification against real `opencode acp` (`google-ai-plan/*`) |

## Architecture

```text
Client (Claude Code / Anthropic SDK)
   │  POST /v1/messages (Anthropic SSE / JSON)
   ▼
Magpie Gateway ──► magpie-gemini-acp-opencode (index.mjs)
                     ├── lib/accounts.mjs       (XDG profile isolation, AsyncLocalStorage scope, OAuth & export parser)
                     ├── lib/anthropic.mjs      (SSE controller, schema sanitizer, digest & replay)
                     ├── lib/tool-schema.mjs        (Bounded schema expansion, nullable inputs, Gemini array items and tool choice)
                     ├── lib/re2-pattern.mjs        (RE2 pattern normalization)
                     ├── lib/media.mjs              (Image signatures and document rendering)
                     ├── lib/history.mjs            (History matching and tool-turn recovery)
                     ├── lib/session-ledger.mjs     (Orphan ledger, process probes and Windows command handling)
                     ├── lib/opencode-cli.mjs   (CLI discovery, auth/catalog probe, process-tree reaper)
                     ├── lib/mcp-http.mjs       (In-process Streamable HTTP MCP server, primary transport)
                     └── lib/acp-session.mjs    (Shared per-account `opencode acp` worker + session multiplexing)
                           ▲
                           │  localhost HTTP MCP (primary) or TCP + stdio `mcp-server.mjs` (fallback)
                           ▼
                     opencode acp (shared worker per account, 0 extra MCP child processes in HTTP mode)
```

## License

[MIT](./LICENSE)
