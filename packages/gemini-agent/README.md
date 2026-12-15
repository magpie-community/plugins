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
- **55s-safe async contract**: exposes only fast async tools (`submit` / `submit_followup` returning `task_id` immediately, paired with `get_task` and `get_result`) so calls never hit Magpie's 55s `ToolTimeout` or leave unreferenced background tasks. On abort (`execCtx.abort`), any newly created in-flight submission is automatically cancelled.
- **Private `0700` build & state confinement**: both the `swiftc` module cache (`state_dir/swift-module-cache`) and compiled Mach-O helper (`state_dir/bin/gemini-agent-ax`), along with SQLite WAL state and `0600` Unix socket, live strictly inside `~/Library/Application Support/gemini-agent/state` (`0700`) — never in `/tmp` or inside the installed package directory.
- **In-process read-only diagnostics & idle auto-exit daemon**: `capabilities` runs in-process without spawning a persistent daemon when idle, and the on-demand `SupervisorDaemon` exits automatically after 15 minutes of inactivity once all tasks finish.
- **Per-agent caller isolation**: derives `caller_id` from Magpie's `ctx.agent` so tasks submitted by one agent cannot be read or cancelled by another.
- **No external agent config writes & read-only `Gemini.app` metadata**: never touches other coding agents' config files; reads `Gemini.app` local metadata strictly read-only (active account alias, authorized folder bookmarks to prevent unauthorized-folder popups, custom local MCP server names `ZNAME`/`ZISBUNDLED` for `@mention` passthrough, and message count/timestamp signals) without reading chat bodies, commands, environment variables, or credentials.
- **Optional Git worktree isolation**: pass `isolation: "worktree"` for safe write trials without touching your main working tree.

## Exposed Tools

| Tool | Description |
|---|---|
| `submit` | Async task submission; returns `task_id` immediately |
| `submit_followup` | Async follow-up on an existing `conv_id` |
| `get_task` | Live task state, leased `conv_id`, `slot_name`, `waiting_tool_name`, and audit events |
| `get_result` | Paginated immutable snapshot output (`result.md`) and optional worktree patch |
| `cancel` | Cancel an active task and attempt orderly stop (quarantines slot if unverified) |
| `capabilities` | Read-only environment, guardrails, and observer diagnostics (does not spawn daemon) |
| `status` | List active / historical tasks owned by the calling agent |
| `prepare_pool` | Opt-in (`allowPreparePool: true`) single-slot background initializer (`[GA] <project>`) for already-authorized folders |

## Install

```sh
magpie plugin add @magpie-community/tools-gemini-agent
magpie plugin
```

On non-macOS platforms, tools load cleanly and surface a clear macOS requirement error (`isError: true`) without spawning subprocesses.
