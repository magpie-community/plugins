# @magpie-community/tools-gemini-agent

Strict-background, zero-popup macOS `Gemini.app` Task Mode subagent tools for every agent connected to Magpie (served via `/mcp/magpie/tools`).

Upstream repository: [judygirlsuper/GeminiAgent](https://github.com/judygirlsuper/GeminiAgent)

## Requirements

- **macOS** with `/Applications/Gemini.app` installed, signed in, and running with its main window & sidebar open in the background
- **Python 3.9+** (standard library only, zero pip dependencies)
- **Xcode Command Line Tools** (`swiftc`) for automatic first-run compilation of the bundled Swift Accessibility helper
- **macOS Accessibility permission** granted to Magpie / the host process invoking the tool

## Safety & Architecture Boundaries

- **Strict zero-popup (`strict-background`)**: normal dispatch never activates `Gemini.app` or opens folder picker menus.
- **Manual tool approval by default**: sensitive actions requested inside `Gemini.app` pause in `waiting_approval` for human confirmation; no exposed tool can weaken or bypass manual approval.
- **`prepare_pool` disabled by default**: controlled by plugin option `allowPreparePool` (`false` by default) because creating a new conversation slot briefly interacts with `Gemini.app` menus. Either run `python3 -m gemini_agent.cli prepare-pool --project <dir> --count 1` manually, or opt in via:
  ```sh
  magpie plugin options @magpie-community/tools-gemini-agent '{"allowPreparePool": true}'
  ```
- **55s-safe async contract (`wait_seconds` 0..30s)**: exposes only bounded-return tools (`submit` / `submit_followup` / `get_task` / `get_result` / `cancel` / `capabilities` / `status` / `manage_pool` / opt-in `prepare_pool`) so calls never hit Magpie's 55s `ToolTimeout` or leave unreferenced background tasks. Passing optional `wait_seconds` (0..30) returns quick answers inline in one call while smoothly falling back to an async `task_id` if still running. On external abort (`execCtx.abort`), any newly admitted submission is automatically cancelled via `submitted_ev`.
- **`autoPrepareSlot` option (`false` by default)**: when explicitly enabled together with `allowPreparePool` or on its own (`'{"autoPrepareSlot": true}'`), an already-authorized folder with `slot_status='no_slots'` automatically initializes 1 background slot once on `submit` (never opens OS folder-authorization dialogs on unauthorized folders).
- **Clear cold-build diagnostics**: missing Xcode CLT (`swiftc`) is detected without triggering macOS CLT install popups (`<1s` fast-fail); first-run background compilation writes atomic status to private `state_dir/build-status.json`.
- **Private `0700` build & state confinement**: both the `swiftc` module cache (`state_dir/swift-module-cache`) and compiled Mach-O helper (`state_dir/bin/gemini-agent-ax`), along with SQLite WAL state and `0600` Unix socket, live strictly inside `~/Library/Application Support/gemini-agent/state` (`0700`) — never in `/tmp` or inside the installed package directory.
- **In-process read-only diagnostics & idle auto-exit daemon**: `capabilities` runs in-process without spawning a persistent daemon when idle, and the on-demand `SupervisorDaemon` exits automatically after 15 minutes of inactivity once all tasks finish.
- **Per-agent caller isolation**: derives `caller_id` from Magpie's `ctx.agent` so tasks submitted by one agent cannot be read or cancelled by another.
- **No external agent config writes & read-only `Gemini.app` metadata**: never touches other coding agents' config files; reads `Gemini.app` local metadata strictly read-only (active account alias, authorized folder bookmarks to prevent unauthorized-folder popups, custom local MCP server names `ZNAME`/`ZISBUNDLED` for `@mention` passthrough, and message count/timestamp signals) without reading chat bodies, commands, environment variables, or credentials.
- **Optional Git worktree isolation**: pass `isolation: "worktree"` for safe write trials without touching your main working tree.

## Exposed Tools

| Tool | Description |
|---|---|
| `submit` | Async task submission; optional `wait_seconds` (0..30s) returns quick results inline or falls back cleanly to `task_id` |
| `submit_followup` | Async follow-up on an existing `conv_id` with optional `wait_seconds` (0..30s) |
| `get_task` | Live task state, leased `conv_id`, `slot_name`, `waiting_tool_name`, and audit events (supports `wait_seconds` 0..30s long-poll) |
| `get_result` | Paginated immutable snapshot output (`result.md`) and optional worktree patch |
| `cancel` | Cancel an active task and attempt orderly stop (quarantines slot if unverified) |
| `capabilities` | Read-only environment checklist (`ready`, `checks`, `next_steps`), guardrails, slots summary, and observer diagnostics (does not spawn daemon) |
| `manage_pool` | Zero-CLI slot listing, unquarantine, circuit-breaker reset, and opt-in slot renaming (`allowPreparePool: true`) |
| `status` | List active / historical tasks owned by the calling agent (includes `recent_terminal_tasks` when idle) |
| `prepare_pool` | Opt-in (`allowPreparePool: true`) single-slot background initializer (`[GA] <project>`) for already-authorized folders |

## Install

```sh
magpie plugin add @magpie-community/tools-gemini-agent
magpie plugin

# Connect Magpie's /mcp/magpie/tools endpoint to Claude Code (one-time)
claude mcp add -s user --transport http magpie-tools http://127.0.0.1:3425/mcp/magpie/tools

# Optional: allow one-click or automatic single-slot initialization for authorized folders
magpie plugin options @magpie-community/tools-gemini-agent '{"allowPreparePool": true, "autoPrepareSlot": true}'
```

On non-macOS platforms, tools load cleanly and surface a clear macOS requirement error (`isError: true`) without spawning subprocesses.
