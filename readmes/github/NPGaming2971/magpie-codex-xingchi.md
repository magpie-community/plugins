# magpie-codex-xingchi

Magpie provider plugin (v0.1.0) that serves xingchi models through a real OpenAI Codex CLI process. Every request runs through a genuine `codex` binary whose private `CODEX_HOME` defines `model_providers.xingchi` (Responses wire, `env_key` auth), so the relay sees codex's own `user-agent`, `originator` (`codex_cli_rs`), `session-id` and `client_metadata` — never spoofed or rewritten. Chat Completions JSON/SSE is synthesized back to Magpie.

## Transports

- **T3 — app-server (default).** One pooled `codex app-server --stdio` per relay key; each turn gets an ephemeral thread (`thread/start` with `dynamicTools`), so the wire `tools[]` is exactly the caller's tools. Streams deltas, parks the turn on tool calls (`item/tool/call`), and resumes it when the next request carries the result. Requires codex ≥ 0.180.0.
- **T2 — exec (fallback).** One `codex exec --json` per request with a per-run `CODEX_HOME`. Used when `t3="false"`, the binary is older than 0.180.0, or a tool-less request fails the app-server handshake. Tool-bearing requests on a T3-unusable account get a deterministic 400 (`x-magpie-no-retry: true`).

## Features

- **Tools and continuation (T3).** Codex-rejected tool names are aliased deterministically (`mcp__*` → wire-safe) and mapped back. A parked turn holds no concurrency slot; parked legs expire after `contTtlSeconds`. Usage is summed per HTTP leg from `response.completed.usage`. `thread/unsubscribe` on settle.
- **Replay and recovery.** At `maxRelayTurns` model calls (or emitted `function_call` items) the thread re-anchors onto a fresh thread: the last `replayTurns` tool rounds are replayed natively via `thread/inject_items` (≤ `maxReplayFc` `function_call` items), older rounds fold into a summary. Tool results with no live parked call on this key (crash, TTL, restart, failover) rebuild a thread from message history. Abort → 499 + `turn/interrupt`.
- **Media.** Images (≤16/message): `data:` or `https://` URLs, fetched with SSRF guards (no redirects, private ranges blocked, DNS checked, capped); a failed image becomes an explicit `[Image not attached: …]` notice. Audio (≤16): wav/mp3/m4a/ogg/webm native; other formats pass through as `input_audio` parts via the loopback proxy. Every other attachment becomes a generic notice naming it; the model inspects it with its tools.
- **Catalog.** Per model: live relay `/models` row → binary bundled catalog (`codex debug models --bundled`, cached under `<baseDir>/catalog`) → defaults (128k context / 32k output, text + image). Non-chat rows are filtered. When the relay is unreachable, `provider.models` returns the local list marked as a fallback. `GET /models` never spawns codex once cached.
- **Reasoning and effort.** Summaries stream as `reasoning_content`. `reasoningSummary` (`auto`/`concise`/`detailed`/`none`) and `verbosity` (`low`/`medium`/`high`) set defaults, overridable per request. Effort comes from `x-magpie-effort` or the body (`reasoning_effort`, `reasoningEffort`, `reasoning.effort`, `effort`); `persistent` runs codex at `max` and the loopback proxy writes `reasoning.effort: "persistent"` when the model lists it.
- **Loopback proxy.** A 127.0.0.1 proxy between codex and the relay rewrites only whitelisted fields on `/responses` for a thread with overrides: `temperature`, `top_p`, `max_output_tokens`, `tool_choice`, `parallel_tool_calls`, `text.verbosity`, `reasoning.summary`, `reasoning.effort`, additive `input_audio`. Identity headers and codex's `input`/`tools`/`instructions`/`prompt_cache_key` are untouched. `response_format: json_schema` → codex `outputSchema`. Upstream requests go through the plugin `fetch` (Magpie's proxy applies); the codex child gets `NO_PROXY=127.0.0.1,localhost`.
- **Identity strip.** Removes harness self-identification from `system`/`developer` text structurally. Every line is scanned: a line's leading `You are …`/`You're …` sentence (≤ 300 chars) is dropped when it names a known harness/product (`Claude Code`, `OpenCode`, `Codex`, `Cursor`, `pi`, …) or starts with a proper name (`You are Qoder.`, `You are Z.ai Code.`). Article-led generic instructions (`You are an agent working with the user toward their goals, using your own judgment along the way.`) stay, as does everything after the sentence. `identityStrip`: `strip` (default) / `skip` / `keep`; `identityStripPatterns` adds literals. User, assistant and tool text is never touched.
- **Concurrency.** `maxConcurrent` running legs per key, FIFO queue up to `maxQueueMs`, then 429. Pool lifecycle: crash-loop detection, handshake rest, idle eviction (`processIdleSeconds`), restart on binary/relay/config drift.
- **Errors.** Upstream statuses are returned pre-200: `401` → sign-in expired; `429` + `retry-after: 30`; `5xx` + `x-should-retry: false`; local 400s + `x-magpie-no-retry: true`. Codex request retries are off (`request_max_retries = 0`); a dropped stream (relay `response.failed`, SSE EOF, idle timeout, connection drop) is retried up to 4 times (`stream_max_retries = 4`, 200/400/800/1600 ms backoff) before the turn fails. Abort 499, expired continuation 408, timeout 504.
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

## Install

Requires Node ≥ 22 in Magpie's plugin host.

1. Copy this folder to a permanent path on the Magpie host.
2. `magpie plugin add /path/to/codex-xingchi`
3. `magpie plugin login xingchi-codex` (repeat per key)
4. Optional: `magpie plugin options /path/to/codex-xingchi '{"gateMs":90000}'` (never hand-edit `plugins.json`)
5. Restart Magpie; verify `magpie provider test xingchi-codex <model>` (sends one real request)

## Tests

```
node --test --test-force-exit --test-timeout=60000 test/plugin.test.mjs test/t3.test.mjs test/input-parts.test.mjs test/request-policy.test.mjs test/codex-home.test.mjs test/bridge.test.mjs test/leg-protocol.test.mjs
```

152 offline tests (fake `codex` fixtures and 127.0.0.1 mocks; no network). Run files explicitly — never bare `node --test`. `npm run check` runs `node --check index.mjs`.

## Docs

Architecture, xingchi constraints, Codex 0.180.0 reference, Magpie plugin contract, prior art and evidence: [docs/README.md](docs/README.md).

## Notes

- xingchi caps a session at ~100 model replies; `maxRelayTurns` re-anchors before that. If `xingchi-turn-guard` lists `xingchi-codex`, remove it.
- Codex rejects `turn/start` input over 1,048,576 chars; the bridge budgets under it.
- Auto-install needs `tar` on the host; without it, set `binary` or `autoInstallCodex: "false"`.
- xingchi allows Codex only: keep codex's real headers end-to-end, never spoof them, and send no synthetic stress traffic.
- v0.1.0 is offline-tested only (live verification was on the pre-rewrite v0.3.0 build).
- Changes land through GitHub issues → branch → PR (`Closes #<n>`); `main` moves only by merging a PR.
