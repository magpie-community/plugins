# opencode-codex-tui-auth (`codex-tui`)

[简体中文 → README.zh-CN.md](README.zh-CN.md)

A zero-dependency Magpie / OpenCode model provider plugin that runs ChatGPT Codex models through the official `codex app-server` Rust engine (the same backend driving Codex TUI) with per-account isolated `CODEX_HOME`, allowing **omp, pi, Claude Code, OpenCode**, and any other gateway client to use ChatGPT models with native dynamic tool callbacks, streaming reasoning, prompt cache preservation, and quota reporting.

## Key Features

- **Client-agnostic**: Exposes standard OpenAI Chat Completions (`@ai-sdk/openai-compatible`) to Magpie with no client restrictions, so any agent can use `codex-tui/*` models.
- **Native JSON-RPC (`codex app-server`), no PTY scraping**:
  - Uses `isolatedDynamicTools: true` so upstream requests carry only the caller's own instructions and tool schemas—zero Codex built-in shell/patch tool pollution.
  - Passes caller tools through native `dynamicTools` + `item/tool/call` callbacks with transparent round-trip aliasing for reserved names and prefixes (`exec`, `wait`, `mcp__*`, >128-char names).
  - Parks active turns while waiting for client tool results (and injects trailing user messages via `turn/steer`) to preserve live upstream WebSocket state and prompt cache hits.
  - Replays cold-start or cross-account history via `thread/inject_items` with no paste-size limits.
- **Per-account isolation & clean resource lifecycle**: Each account keeps its own `CODEX_HOME` (`~/.local/state/codex-tui/accounts/<id>`, `cli_auth_credentials_store = "file"`, `thread_unload_delay_secs = 0`) and follows Magpie's per-account proxy live via `magpie.proxy()` (draining and rotating daemons automatically on proxy changes without interrupting in-flight turns). Idle threads unsubscribe immediately, idle daemons exit cleanly, and oversized diagnostic `logs_*.sqlite` files are pruned automatically.
- **Flexible sign-in**:
  1. **ChatGPT Device Code** (`chatgptDeviceCode`, recommended for headless VPS/servers);
  2. **Local Browser OAuth** (`chatgpt`);
  3. **Import existing `~/.codex/auth.json`** (paste or Magpie file import).
- **Live models & quota**: Discovers models, reasoning efforts (`low`–`persistent`), and context windows via `model/list` + `models_cache.json`, and reports subscription rate-limit windows via `account/rateLimits/read`.
- **Auto-install CLI**: Requires official `codex` CLI `>= 0.180.0`; downloads the matching platform binary automatically via Magpie's `auth.cli` hook when missing.

## Installation & Usage

### Install in Magpie

Search for **Codex (codex TUI)** under **Plugins → Discover**, or install directly via CLI:

```bash
magpie plugin add opencode-codex-tui-auth
# or directly from GitHub / a local checkout:
magpie plugin add github:Boomboomdunce/opencode-codex-tui-auth
magpie plugin add /path/to/opencode-codex-tui-auth
```

After installation, sign in under **Providers → Add → Codex (codex TUI)**, then pick `codex-tui/<model>` from omp, pi, Claude Code, OpenCode, or any other client.

### Environment Variables (Optional)

| Variable | Default | Description |
|---|---|---|
| `CODEX_PATH` | Auto-detected | Explicit path to the `codex` executable |
| `CODEX_TUI_STATE_DIR` | `~/.local/state/codex-tui` | Directory for isolated account homes and managed `codex` binary |
| `CODEX_TUI_ORIGINATOR` | `codex_cli_rs` | `clientInfo.name` sent to `codex app-server` |
| `CODEX_TUI_ISOLATION` | `auto` | Isolation mode: `auto` \| `isolated` \| `standard` |
| `CODEX_TUI_REASONING_SUMMARY` | `auto` (when reasoning enabled) | Reasoning summary mode: `auto` \| `concise` \| `detailed` \| `none` |
| `CODEX_TUI_BASE_INSTRUCTIONS` | Empty | Optional fixed `baseInstructions`; client system prompts move into `developerInstructions` |
| `CODEX_TUI_DAEMON_IDLE_MS` | `600000` (10m) | Idle timeout before an account's `codex app-server` daemon exits |
| `CODEX_TUI_PARK_TIMEOUT_MS` | `1800000` (30m) | Maximum wait time for a client to return tool results for a parked turn |
| `CODEX_TUI_FINAL_GRACE_MS` | `30000` (30s) | Short park grace window for terminal tools (`StructuredOutput`) |
| `CODEX_TUI_MAX_PARKED` | `32` | Maximum concurrent parked tool-call turns per account (FIFO eviction) |
| `CODEX_TUI_TURN_TIMEOUT_MS` | `900000` (15m) | Maximum timeout for a single generation step |
| `CODEX_TUI_IDLE_TIMEOUT_MS` | `240000` (4m) | Stream stall timeout with no model progress (returns HTTP 504) |
| `CODEX_TUI_REQUIRE_CALLER` | `0` | Set to `1` on shared gateways to require `X-Magpie-Caller-Id` |
| `CODEX_TUI_MAX_LOG_DB_MB` | `16` | Soft cap (in MiB) before pruning `logs_*.sqlite*` while idle/restarting (`0` disables pruning) |
| `CODEX_TUI_MAX_LOG_DB_HARD_MB` | `64` (`4×` soft) | Hard cap (in MiB) triggering daemon recycle & log prune even while warm threads remain |
| `CODEX_TUI_TRACE_CARRY` | `0` | Set to `1` to log thread carry/miss diagnostics to stderr |
| `CODEX_TUI_NPM_REGISTRY` | `https://registry.npmjs.org` | npm registry mirror used when auto-downloading `@openai/codex` |

## Development & Tests

Zero external runtime dependencies; tested on both Node.js >= 22 and Bun:

```bash
npm run check
npm test
bun test test/*.test.mjs
```

## License

MIT
