# magpie-codex-xingchi

Magpie provider plugin (v0.2.0) that serves xingchi models through a real OpenAI Codex CLI process. Every request runs through a genuine `codex` binary whose private `CODEX_HOME` defines `model_providers.xingchi` (Responses wire, `env_key` auth), so the relay sees codex's own `user-agent`, `originator` (`codex_cli_rs`), `session-id` and `client_metadata` — never spoofed or rewritten. Chat Completions JSON/SSE is synthesized back to Magpie.

## Transports

- **T3 — app-server (default).** One pooled `codex app-server --stdio` per relay key; each turn gets an ephemeral thread (`thread/start` with `dynamicTools`), so the wire `tools[]` is exactly the caller's tools. Streams deltas, parks the turn on tool calls (`item/tool/call`), and resumes it when the next request carries the result. Requires codex ≥ 0.180.0.
- **T2 — exec (fallback).** One `codex exec --json` per request with a per-run `CODEX_HOME`. Used when `t3="false"`, the binary is older than 0.180.0, or a tool-less request fails the app-server handshake. Tool-bearing requests on a T3-unusable account get a deterministic 400 (`x-magpie-no-retry: true`).

## Relay transport (Node child)

xingchi's edge rejects `POST /v1/responses` sent from Bun 1.5.0's `fetch` with `403 client_tls_fingerprint_mismatch`; the identical codex-generated request through Node 24's `fetch` is answered 200 (live A/B, 2027-01-01; [evidence](docs/evidence/xingchi-tls-gate-2027-01-01.md)). Magpie's plugin host runs on Bun, so the plugin can perform the relay hop (codex → loopback proxy → relay) in a short-lived Node child process:

- **`nodeTransport`** (default `""` = plugin default `auto`): `auto` enables only on a Bun host with a working Node ≥ 22 binary; `on` forces it; `off` disables it. Under Node (the host fetch already is Node's) `auto` stays off silently. Without a usable Node the plugin logs one warning and keeps the host fetch.
- **Node discovery**: `XINGCHI_NODE` (a path is authoritative; a bare name is looked up on PATH) → `Bun.which("node", { PATH })` → PATH scan for `node`/`node.exe`; on Windows only a real `.exe` is accepted (never a `.cmd`/`.bat` shim). The candidate is verified once with `node --version` (≥ 22) under the same allowlisted env as the request child.
- **Same request, different TLS stack**: codex's headers and body are forwarded verbatim (`authorization`, `user-agent`, `originator`, `session-id`, `x-client-request-id`, `x-codex-turn-metadata`, `content-type`, …); only transport-level request headers the child's fetch owns (`host`, `content-length`, `expect`, hop-by-hop and Connection-named tokens) are dropped. The child gets an allowlisted env (PATH/HOME/temp/CA settings only — no `MAGPIE_*`, relay keys or proxy vars) and only the child script path in argv. `fetch` semantics are mirrored: `Request` input, `signal` (an explicit `signal: null` detaches from the Request's own signal), and `redirect` (`init.redirect` when present else `Request.redirect`; `follow`/`error`/`manual`, anything else throws before spawning).
- **Streaming and lifecycle**: one child per request; the response streams chunk-by-chunk (SSE passes through unchanged); abort/cancel kills the child (SIGKILL) and closes the upstream connection; the parent keeps the child's stdin open as a liveness channel, so if the plugin host dies the child aborts its upstream request instead of lingering. A child that exits non-zero — or exits 0 without the completion marker it writes to stderr after the last body byte — errors the body stream (never silent truncation). Null-body responses (HEAD/204/205/304) wait for the child to finish on its own instead of killing it; an abort during that wait kills the child and rejects with the abort reason. The host fetch is used as a fallback at most once, and only when the child could not be spawned at all (nothing reached the relay).
- **Limits**: the child inherits no proxy env vars (`HTTPS_PROXY` etc.), so the relay hop connects directly — a Magpie per-provider proxy is not applied to it; request bodies are buffered in the parent and in the child.

## Features

- **Tools and continuation (T3).** Codex-rejected tool names are aliased deterministically (`mcp__*` → wire-safe) and mapped back. A parked turn holds no concurrency slot; parked legs expire after `contTtlSeconds`. Usage is summed per HTTP leg from `response.completed.usage`. `thread/unsubscribe` on settle.
- **Replay and recovery.** At `maxRelayTurns` model calls (or emitted `function_call` items) the thread re-anchors onto a fresh thread: the last `replayTurns` tool rounds are replayed natively via `thread/inject_items` (≤ `maxReplayFc` `function_call` items), older rounds fold into a summary. Tool results with no live parked call on this key (crash, TTL, restart, failover) rebuild a thread from message history. Abort → 499 + `turn/interrupt`.
- **Media.** Images (≤16/message): `data:` or `https://` URLs, fetched with SSRF guards (no redirects, private ranges blocked, DNS checked, capped); a failed image becomes an explicit `[Image not attached: …]` notice. Audio (≤16): wav/mp3/m4a/ogg/webm native; other formats pass through as `input_audio` parts via the loopback proxy. Every other attachment becomes a generic notice naming it; the model inspects it with its tools.
- **Catalog.** Per model: live relay `/models` row → binary bundled catalog (`codex debug models --bundled`, cached under `<baseDir>/catalog`) → defaults (128k context / 32k output, text + image). Non-chat rows are filtered. When the relay is unreachable, `provider.models` returns the local list marked as a fallback. `GET /models` never spawns codex once cached.
- **Reasoning and effort.** Summaries stream as `reasoning_content`. `reasoningSummary` (`auto`/`concise`/`detailed`/`none`) and `verbosity` (`low`/`medium`/`high`) set defaults, overridable per request. Effort comes from `x-magpie-effort` or the body (`reasoning_effort`, `reasoningEffort`, `reasoning.effort`, `effort`); `persistent` runs codex at `max` and the loopback proxy writes `reasoning.effort: "persistent"` when the model lists it.
- **Loopback proxy.** A 127.0.0.1 proxy between codex and the relay rewrites only whitelisted fields on `/responses` for a thread with overrides: `temperature`, `top_p`, `max_output_tokens`, `tool_choice`, `parallel_tool_calls`, `text.verbosity`, `reasoning.summary`, `reasoning.effort`, additive `input_audio`. Identity headers and codex's `input`/`tools`/`instructions`/`prompt_cache_key` are untouched. `response_format: json_schema` → codex `outputSchema`. Upstream requests go through the relay-hop fetch: the host `fetch` (Magpie's proxy applies), or the Node child transport when enabled (see above). The codex child gets `NO_PROXY=127.0.0.1,localhost`.
- **Identity strip.** Removes harness self-identification from `system`/`developer` text structurally. Every line is scanned: a line's leading `You are …`/`You're …` sentence (≤ 300 chars) is dropped when it names a known harness/product (`Claude Code`, `OpenCode`, `Codex`, `Cursor`, `pi`, …) or starts with a proper name (`You are Qoder.`, `You are Z.ai Code.`). Article-led generic instructions (`You are an agent working with the user toward their goals, using your own judgment along the way.`) stay, as does everything after the sentence. `identityStrip`: `strip` (default) / `skip` / `keep`; `identityStripPatterns` adds literals. User, assistant and tool text is never touched.
- **Concurrency.** `maxConcurrent` running legs per key, FIFO queue up to `maxQueueMs`, then 429. Pool lifecycle: crash-loop detection, handshake rest, idle eviction (`processIdleSeconds`), restart on binary/relay/config drift.
- **Errors.** Upstream statuses are returned pre-200: `401` → sign-in expired; `429` + `retry-after: 30`; `5xx` + `x-should-retry: false`; local 400s + `x-magpie-no-retry: true`. Codex request retries are off (`request_max_retries = 0`) and stream retries default to 0 (`stream_max_retries = 0`, option `streamMaxRetries` 0–100): codex 0.180.0 has one outer-loop retry budget that also covers pre-stream 401/403/404/5xx, so 0 keeps every rejected request at one upstream request and hands pre-200 failures straight to Magpie's failover. Raise `streamMaxRetries` (1–4) if mid-stream drops (relay `response.failed`, SSE EOF, idle timeout) become common — Magpie cannot retry once HTTP 200 is committed. Abort 499, expired continuation 408, timeout 504.
- **Magpie.** API-key sign-in (`sk-…`) validated with `GET /models`; optional per-account `baseUrl`; stable `accountId` per key. Usage from the relay `/usage` (fallback: New-API `/api/usage/token/`). Options come from the factory's 2nd argument (`magpie plugin options`); defaults live in `package.json` `magpie.options`.

## Options

| Option | Default | Meaning |
|---|---|---|
| `binary` | `""` | Explicit codex binary path (overrides discovery) |
| `codexHome` | `""` | Data root `baseDir` (default `<input.directory>/data/magpie-codex-xingchi`) |
| `baseUrl` | `https://api.xingchiapi.com/v1` | Default relay base URL (per-account override at sign-in) |
| `timeoutSeconds` | 600 | Hard turn deadline per model step (30–3600) |
| `maxConcurrent` | 10 | Running model legs per relay key (1–10); parked turns hold none |
| `maxQueueMs` | 30000 | FIFO wait for a slot before 429 (0–180000; `0` = immediate) |
| `reasoningSummary` | `"auto"` | Default `reasoning.summary`: `auto`/`concise`/`detailed`/`none` |
| `verbosity` | `""` | Default `text.verbosity`: `low`/`medium`/`high` |
| `identityStrip` | `"strip"` | `strip`/`skip`/`keep` |
| `identityStripPatterns` | `""` | Extra literal sentences/lines to strip (JSON array or one per line) |
| `extraArgs` | `""` | Extra `codex exec` flags (T2 only) |
| `gateMs` | 12000 | Pre-200 commit window on fresh turns (1–180000); raise it so upstream 429s return as 429 |
| `t3` | `"true"` | Use app-server; `"false"` forces T2 |
| `autoInstallCodex` | `"true"` | Download official codex 0.180.0 into `<baseDir>/install/` when no binary is found |
| `replayTurns` | 12 | Answered tool rounds replayed natively on re-anchor/recovery (1–40) |
| `maxReplayFc` | 40 | Max `function_call` items in that replay tail (1–80) |
| `contTtlSeconds` | 300 | Parked tool-call TTL per leg (1–3600) |
| `processIdleSeconds` | 600 | Idle app-server eviction (30–86400) |
| `maxRelayTurns` | 75 | Re-anchor at this many model calls or emitted `function_call` items (1–95) |
| `streamMaxRetries` | 0 | Codex outer sampling-loop retries for a failed turn (0–100; 0 = off). One budget covers both pre-stream status errors and mid-stream drops |
| `nodeTransport` | `""` | Relay-hop transport: `""` = plugin default (`auto`: Node child on a Bun host with Node ≥ 22), `on`, `off` |

## Install

Requires Node ≥ 22 in Magpie's plugin host.

1. Copy this folder to a permanent path on the Magpie host.
2. `magpie plugin add /path/to/codex-xingchi`
3. `magpie plugin login xingchi-codex` (repeat per key)
4. Optional: `magpie plugin options /path/to/codex-xingchi '{"gateMs":90000}'` (never hand-edit `plugins.json`)
5. Restart Magpie; verify `magpie provider test xingchi-codex <model>` (sends one real request)

## Tests

```
node --test --test-force-exit --test-timeout=60000 test/plugin.test.mjs test/t3.test.mjs test/input-parts.test.mjs test/request-policy.test.mjs test/codex-home.test.mjs test/bridge.test.mjs test/leg-protocol.test.mjs test/node-transport.test.mjs
```

208 offline tests (fake `codex` fixtures and 127.0.0.1 mocks; no network). Run files explicitly — never bare `node --test`. `npm run check` runs `node --check index.mjs`. On Windows hosts whose `PATH` exceeds cmd.exe's 8,191-char limit, run the suite with a trimmed `PATH` (the fake `.cmd` shims need `node` on the child `PATH`).

## Docs

Architecture, xingchi constraints, Codex 0.180.0 reference, Magpie plugin contract, prior art and evidence: [docs/README.md](docs/README.md).

## Notes

- xingchi caps a session at ~100 model replies; `maxRelayTurns` re-anchors before that. If `xingchi-turn-guard` lists `xingchi-codex`, remove it.
- Codex rejects `turn/start` input over 1,048,576 chars; the bridge budgets under it.
- Auto-install needs `tar` on the host; without it, set `binary` or `autoInstallCodex: "false"`.
- The Node relay transport (`auto` by default) needs a Node ≥ 22 executable on the Magpie host: `XINGCHI_NODE` or `node` on PATH. Without one the plugin logs a warning once and keeps the host fetch (Bun → 403 on xingchi). The child runs with an allowlisted env, so proxy env vars do not reach it.
- xingchi allows Codex only: keep codex's real headers end-to-end, never spoof them, and send no synthetic stress traffic.
- v0.2.0 is offline-tested only (live verification was on the pre-rewrite v0.3.0 build).
- Changes land through GitHub issues → branch → PR (`Closes #<n>`); `main` moves only by merging a PR.
