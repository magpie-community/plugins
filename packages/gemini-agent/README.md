# @magpie-community/tools-gemini-agent

Strict-background, zero-popup macOS `Gemini.app` Task Mode subagent tools for every agent connected to Magpie (served via `/mcp/magpie/tools`).

Upstream repository: [judygirlsuper/GeminiAgent](https://github.com/judygirlsuper/GeminiAgent)

## Requirements

- **macOS** with `/Applications/Gemini.app` installed, signed in, and running with its main window & sidebar open in the background
- **Python 3.9+** (standard library only, zero pip dependencies)
- **Xcode Command Line Tools** (`swiftc`) for automatic first-run compilation of the bundled Swift Accessibility helper
- **macOS Accessibility permission** granted to Magpie / the host process invoking the tool

## Safety & Defaults

- **Strict zero-popup (`strict-background`)**: normal dispatch never activates `Gemini.app` or opens folder picker menus.
- **Manual tool approval by default**: sensitive actions requested inside `Gemini.app` pause in `waiting_approval` for human confirmation.
- **`prepare_pool` disabled by default**: controlled by plugin option `allowPreparePool` (`false` by default) because creating a new conversation slot briefly interacts with `Gemini.app` menus. Either run `python3 -m gemini_agent.cli prepare-pool --project <dir> --count 1` manually, or opt in via:
  ```sh
  magpie plugin options @magpie-community/tools-gemini-agent '{"allowPreparePool": true}'
  ```
- **Per-agent caller isolation**: derives `caller_id` from Magpie's `ctx.agent` so tasks submitted by one agent cannot be read or cancelled by another.
- **Read-only local observers**: SQLite snapshot reads only metadata (`ZNAME` / `ZISBUNDLED` for local MCP `@mention` passthrough); never reads commands, arguments, environment variables, or credentials.
- **Optional Git worktree isolation**: pass `isolation: "worktree"` for safe write trials without touching your main working tree.

## Exposed Tools

| Tool | Description |
|---|---|
| `submit` | **Preferred** async task submission; returns `task_id` immediately |
| `submit_followup` | Async follow-up on an existing `conv_id` |
| `get_task` | Live task state, leased `conv_id`, `waiting_tool_name`, and audit events |
| `get_result` | Paginated immutable snapshot output (`result.md`) and optional worktree patch |
| `cancel` | Cancel an active task and attempt orderly stop (quarantines slot if unverified) |
| `capabilities` | Read-only environment, guardrails, and observer diagnostics |
| `dispatch` | Synchronous blocking wrapper for new tasks |
| `followup` | Synchronous blocking wrapper for follow-ups |
| `status` | List active / historical tasks owned by the calling agent |
| `prepare_pool` | Opt-in (`allowPreparePool: true`) background slot initializer for already-authorized folders |

## Install

```sh
magpie plugin add @magpie-community/tools-gemini-agent
magpie plugin
```

On non-macOS platforms, tools load cleanly and return a clear macOS requirement message without spawning subprocesses.
