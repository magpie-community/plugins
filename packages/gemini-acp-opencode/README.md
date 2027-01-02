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
- **Model discovery** — ACP lists available models and effort levels. The bridge caches them for 24 hours per account and shares concurrent refreshes. A cold prompt that already names its model starts directly. For a local-only model listing, the bridge reads a verified isolated profile's cache or asks Magpie to keep its previous list.
- **Client tools over MCP** — Sessions with tools use in-process HTTP MCP when available and fall back to stdio via `mcp-server.mjs`. Workspace permissions restrict OpenCode's built-in tools with `"*": "deny"` and `"bridge*": "allow"`. Clients can resume after `stop_reason: "tool_use"` with `tool_result` blocks, including images and additional context.
- **Gemini-safe JSON Schema sanitization** — resolves local `#/...` `$ref` pointers (with cycle detection), lowers `const` to `enum`, normalizes tuple `items`, guarantees typed `items` on arrays, and prunes dangling `required` keys so complex client tool schemas never trigger Gemini 400 validation errors.
- **Per-account queues** — Each active account shares one `opencode acp` process. The default limits of 3 concurrent turns per account and 6 overall include startup and time spent waiting for tool results. Excess requests wait in arrival order. Accounts with free capacity can proceed past a saturated account. Tool results use their existing turn's slot and can proceed while another session changes models. Duplicate requests for the same conversation and model can still receive `503 busy`. Cancelling a pending `session/new` returns `499` to the caller. On a shared worker the slot remains reserved until the late reply is cleaned up or the operation fails.
- **Session reuse and cleanup** — Matching history allows reuse across model changes. Sessions can update their tools dynamically. The bridge reclaims idle sessions after five minutes and evicts the least recently used idle sessions when it needs capacity.
- **Magpie quota card** — `auth.usage` reads local observations without logging in, sending prompts or querying Google. The host can separately refresh the model list. Confirmed monthly exhaustion with a reliable reset shows 100% used and a countdown. Without a reliable reset the card shows `Monthly · Used up` and `Reset time · Unknown`, and new requests can still proceed. This notice expires after 24 hours at most and clears on a subsequent success or reliable monthly reset. Otherwise the card shows `No allowance reported`. Temporary limits show the model, `Rate limit` and the reset time.
- **Local persistence** — Identified accounts retain cooldowns across restarts and processes sharing the session ledger directory. Empty `.limit` files under `~/.local/state/magpie-google-ai-plan/quota/<account-hash>/` by default encode the deadline and model ID or monthly scope in their names. No email, credential, prompt or error text is stored. Expired markers are pruned on the next read. Unidentified logins and failed writes use memory only.
- **Quota cooldowns** — OpenCode `402` errors are classified by cause: monthly exhaustion maps to `429`, unsupported models to `400`, ineligible accounts to `403`, and other `402` errors do not trigger cooldowns. ACP `retryAfterMs` takes precedence over text; monthly resets shorter than five minutes are treated as unreliable. For a terminal rate limit with a credible retry interval (up to 31 days), new prompts for that account and model receive a local `429` with the remaining `Retry-After` in seconds. An explicit monthly allowance limit covers all models on that account. Live tool results can still return. A failure after streaming starts stays an SSE error and sets the same cooldown for subsequent requests. Without a reset interval, the plugin does not guess. Deadlines expire automatically; there is no polling or quota percentage estimate. An unidentified local CLI login shares the default slot, so restart the host after switching such a login.
- **Errors and retries** — Before streaming starts, the bridge returns HTTP errors such as `401` for expired sign-in, `403` for eligibility or regional restrictions, `429` for rate or quota limits, and `503` for overload. Once streaming has started, failures end the stream with an SSE error event. After a turn hands tools to the client, the bridge never automatically replays that turn and marks subsequent ACP failures with `X-Magpie-No-Retry: true` when it can still send HTTP headers.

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

## Local diagnostics and usage

Run these commands from the plugin directory with Node.js 20 or later. The diagnostic uses an installed OpenCode CLI to create two temporary, isolated ACP sessions. It checks worker sharing, MCP tool discovery and cleanup. It sends no model prompts, exports no credentials and never installs a CLI.

```bash
node scripts/doctor.mjs
node scripts/doctor.mjs --json
node scripts/doctor.mjs --auth
```

- Login checks are off by default. With `--auth`, the diagnostic reads the default OpenCode login list and reports signed in, signed out or unknown. It cannot verify plan eligibility, model access or remaining quota. The report omits account identifiers, paths, secrets and raw CLI errors.
- `status: ok` means both sessions listed the tools and the bridge cleaned up. See `warnings` for login, version or state directory issues. The directory check tests access to an existing directory or its closest parent without writing there. Failures use exit code 1 and include `failedAt`. Set `OPENCODE_ACP_BIN` if the CLI cannot be found. Try `OPENCODE_ACP_MCP_TRANSPORT=stdio` if tool discovery fails.
- `magpie quota google-ai-plan --json` shows the account cards. For `text: true` rows read `display` and ignore numeric placeholders such as `used: 0` and `remaining: 100`.
- `magpie usage --csv --provider google-ai-plan --last 24h` shows requests, timings and token counts recorded locally by Magpie. Counts may be estimates and cannot determine Google's remaining allowance. Remove account identifiers, session details and errors before sharing an export.
- With `OPENCODE_ACP_TIMINGS=1`, pipe host log lines into `node scripts/doctor.mjs --timings --json`. This mode runs entirely on stdin without launching OpenCode. It reports median and p95 milliseconds by stage and time to first event for the last 1,024 valid records. Reuse is the share of new turns that reused a conversation, excluding tool continuations. Early failures without a first event have no timing record. This report cannot measure overall request success.

## Environment Variables

| Variable | Description |
| --- | --- |
| `OPENCODE_ACP_BIN` / `OPENCODE_BIN` | Optional explicit path to the `opencode` executable (auto-detected on `PATH`, `~/.opencode/bin`, `pnpm`, and `npm` locations by default). |
| `OPENCODE_ACP_ACCOUNTS_DIR` | Optional directory override for isolated multi-account XDG profiles (defaults to `$XDG_STATE_HOME/magpie-google-ai-plan/accounts` or `~/.local/state/magpie-google-ai-plan/accounts`). |
| `OPENCODE_ACP_CATALOG_CACHE` | Optional file path override for the default account's cached ACP model catalog JSON (isolated accounts store `catalog.json` inside their own profile directory). |
| `OPENCODE_ACP_NO_SYSTEM_PROXY` | Set to `1` on Windows to disable automatic inheritance of the WinINET system proxy (`HKCU\...\Internet Settings`) when `HTTPS_PROXY` / `HTTP_PROXY` are unset. |
| `OPENCODE_BRIDGE_MCP_TRACE` | Optional file path to append JSONL traces of MCP stdio messages for debugging. |
| `OPENCODE_ACP_MCP_TRANSPORT` | MCP bridge transport selection (`auto`, `http`, or `stdio`). Defaults to `auto`, which uses the zero-child in-process Streamable HTTP MCP server (`lib/mcp-http.mjs`) whenever the CLI advertises `mcpCapabilities.http` and falls back to `mcp-server.mjs` stdio otherwise. |
| `OPENCODE_ACP_MAX_PROCS` | Concurrent turns and warm sessions per account. Positive integer, default `3`. |
| `OPENCODE_ACP_MAX_TOTAL_PROCS` | Global limit across accounts. Defaults to the larger of `6` and the per-account limit. An explicit lower value takes effect. |
| `OPENCODE_ACP_MAX_QUEUE` | Waiting requests per account, default `16`. Set to `0` to reject immediately at capacity. |
| `OPENCODE_ACP_MAX_TOTAL_QUEUE` | Waiting requests across accounts, default `64`. Set to `0` to disable queuing. |
| `OPENCODE_ACP_QUEUE_TIMEOUT_MS` | Maximum time in the queue, default `30000` ms. A full queue or timeout returns `503 queue_full` or `503 queue_timeout` with `Retry-After: 1`. Cancellation while queued returns `499`. |
| `OPENCODE_ACP_INIT_TIMEOUT_MS` | ACP initialization timeout, default `30000` ms. After the first failure a new request can start a worker immediately. Consecutive failures less than 60 seconds apart without a completed prompt trigger backoff per account and CLI, starting at 1 second and doubling to a maximum of 30 seconds. During backoff, requests receive `503 worker_backoff` with the remaining wait in seconds. |
| `OPENCODE_ACP_TIMINGS` | Set to `1` to log stage durations in milliseconds to host stderr for new, reused and tool turns. Stages include initialization and queue time when applicable. The first response event can be reasoning or a tool call. Off by default. Logs omit account, model and request content. |
| `OPENCODE_ACP_IDLE_TTL_MS` | Idle timeout in milliseconds, fixed at `300000` by default. Set a positive number or use `auto` for 1 minute after 0–1 completed turns, 5 minutes after 2–4 turns and 15 minutes after 5 or more. Sessions without reusable history get 1 minute. Tool round trips count as part of the same turn. |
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
- Partial tool results return `409 tool_result_mismatch` and leave pending calls intact. Incomplete replay history returns `400 tool_history_incomplete` with `X-Magpie-No-Retry: true`. Cancellation invalidates the session history. If a prompt remains stuck for 1.5 seconds, the bridge retires its session and lets other sessions on the same worker continue.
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

# Check mock bursts, peak startup concurrency, queuing, cancellation and reuse
npm run test:stress

# Verify request and attachment collection with three idle or tool-waiting sessions
npm run test:memory

# Run 500 turns per account on two mock accounts, parallel tools, 100 cancellations and recovery
npm run test:endurance

# Optionally spread the same turns over eight hours with both workers kept warm
npm run test:endurance -- --soak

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
| `test/pool.test.mjs` | Per-account and global concurrency, cold starts, cancellation, timeouts, recovery and timing logs |
| `test/doctor.test.mjs` | Isolation, MCP discovery, diagnostics and redaction |
| `test/endurance.mjs` | Long conversations, multi-account tool rounds, cancellation and resource cleanup |
| `test/memory.mjs` | Collection of raw requests and ACP prompt payloads after forwarding synthetic attachments |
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
                     ├── lib/turn-queue.mjs         (Turn admission and queuing)
                     ├── lib/quota.mjs              (Local cooldowns and Magpie quota cards)
                     ├── lib/timing.mjs             (Optional stage timings)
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
