# GeminiAgent

**[English](README.md) | [简体中文](README.zh-CN.md)**

Turn the native **macOS** `/Applications/Gemini.app` **or Windows 11** `Gemini.exe` desktop app (Task Mode) into a **strict zero-popup (`strict-background`) personal background subagent engine** — backed by an independent local supervisor daemon, SQLite WAL state store, optional Git worktree write isolation, and an async concurrent MCP server ready for Antigravity, Claude Code, Codex, Cursor, and other local AI hosts.

> **Platform Support**: **macOS** (`Gemini.app`, Swift Accessibility helper) and **Windows 11 24H2+** (`Gemini.exe`, native C# COM UI Automation helper). The platform is auto-detected at runtime; see Section 2b for Windows details.
>
> **Scope & Compliance**: Intended strictly for personal, compliant development assistance on your own macOS or Windows machine. Zero third-party Python dependencies (macOS system Python 3.9+ or Windows Python 3.9+); **no traffic interception, no MITM proxying, no reading/modifying `Gemini.app` credentials or encrypted message bodies, and never writes to `Gemini.app` private databases**. It performs **read-only** lookups of three local `Gemini.app` metadata files (authorized folder bookmarks, active account alias, and slot-creation timestamps during `prepare-pool` disambiguation; see Section 5.4).

---

## 1. Core Features

1. **Strict Zero-Popup Execution (`strict-background`)**
   - Normal dispatch paths never launch, activate, or foreground `Gemini.app`, never open folder menus or `NSOpenPanel`, never uncollapse a hidden sidebar, never force-kill `Gemini.app`, and never overwrite an existing non-empty composer draft.
   - Dedicated per-project slots are created solely through the explicit maintenance command `prepare-pool`.
2. **Independent Local Supervisor Daemon + Async Concurrent MCP**
   - Serves over a private Unix Domain Socket (`daemon.sock`, mode `0600`; on Windows a loopback `127.0.0.1` endpoint with a bearer token) inside the user's private state directory and serializes native macOS AX / Windows UIA operations in a single daemon process, eliminating multi-process `flock` races and signal deadlocks.
   - If the host client (Antigravity / Claude Code / Codex / Cursor) disconnects, restarts, or runs `--resume`, in-flight tasks remain safely supervised and finalized by the daemon. `setup-agent` injects a stable per-host `GEMINI_AGENT_CALLER_ID` (e.g. `mcp_antigravity` / `mcp_claude`), keeping callers isolated across hosts while allowing a host to read back its own task snapshots across restarts.
   - Exposes 9 MCP tools: `submit`, `submit_followup`, `get_task`, `get_result`, `cancel`, `capabilities`, plus synchronous compatibility wrappers `dispatch`, `followup`, and `status`.
3. **Manual Approval by Default + Private State Allowlist**
   - Every project defaults to `manual` tool confirmation (file writes, shell commands, etc. require manual confirmation inside `Gemini.app`).
   - Only when a user explicitly configures a read-only tool allowlist inside the private state directory (`0700` / `0600`) — and the runtime project fingerprint matches — are single-step read-only tool confirmations auto-approved. Any "Always Allow / Allow for Session" button is strictly rejected, and repository-local policy files are never trusted.
4. **Per-Project Slot Reuse + Optional Git Worktree Isolation + Hardened External IPC**
   - Leases are strictly keyed by `(account_alias, conv_id)` with a monotonically increasing `lease_epoch`. Slots entering `pendingSend`, `submission_unknown`, unverified stop, or account drift are immediately placed into `quarantined` state to prevent duplicate execution or cross-slot contamination.
   - Task handoff files live under `<mount>/.gemini-agent-ipc/<task_id>/<attempt_id>/`, verified end-to-end via `dirfd + O_NOFOLLOW + dev:ino`. Completed outputs are frozen into SHA-256-verified immutable snapshots for paginated reading.
   - `--isolation worktree` captures modifications, deletions, untracked files, binaries, and detached-HEAD commits into a verified apply-checkable patch; on any export or verification uncertainty, the worktree is preserved untouched.
5. **Built-In Anti-Abuse Guardrails**
   - Defaults: global concurrency limit `2`, minimum dispatch cooldown `8s`, soft cap `20/hour` and `80/day`, automatic circuit breaker after `3` consecutive failures of the same kind, and `25` max turns per slot before retirement.

---

## 2. Requirements & Setup

### 1. Prerequisites
- **macOS**: Xcode Command Line Tools (`swiftc` and `python3` ≥ 3.9), plus `/Applications/Gemini.app` installed and signed in (with Task Mode & local folder access enabled).
- **Windows 11 (24H2+)**: Python ≥ 3.9 and the built-in `.NET Framework 4.8` `csc.exe` (no extra install), plus the official Gemini desktop app at `%LOCALAPPDATA%\Google\Gemini\Gemini.exe`, signed in (with Task Mode & local folder access enabled). See Section 2b.

### 2. Build the Native Swift AX Helper & Run Self-Test
```bash
git clone https://github.com/judygirlsuper/GeminiAgent.git
cd GeminiAgent

# Compile the native AX helper into bin/gemini-agent-ax and run in-memory self-tests (does not touch Gemini.app UI)
bash scripts/build_native.sh
./bin/gemini-agent-ax self-test
```

### 2b. Windows 11 (24H2+) Support
Windows uses the official `%LOCALAPPDATA%\Google\Gemini\Gemini.exe` (Electron + `GeminiConnector.exe`) via a zero-dependency native COM UIA helper (`native_win/*.cs` compiled by built-in `.NET Framework 4.8` `csc.exe` into `gemini-agent-uia.exe`), **no clipboard writes, no global `SendInput` keystrokes, no CDP, and no `app.asar` patching**:
- **State & IPC**: `%LOCALAPPDATA%\gemini-agent\state` protected with current-user NTFS DACL; loopback `127.0.0.1` + 256-bit bearer token daemon auth; `LockFileEx` single-instance lock; Win32 handle-pinned reparse-point checks blocking both symlinks and NTFS junctions.
- **Read-only metadata**: `%LOCALAPPDATA%\Gemini\connected_folders.json`, `%LOCALAPPDATA%\Google\Gemini\Config\account_config` (protobuf field 4), and `%LOCALAPPDATA%\Google\Gemini\logs\gemini.log` (`[turn_lifecycle]` wake signal).
- **Concurrency**: Defaults to `max_concurrent_tasks = 1` on Windows to keep a single window safely locked onto one active conversation (`RootWebArea` URL verification). Keep the Gemini main window un-minimized (it can stay behind other windows) with the left sidebar expanded.
- **Job-contained CLI runners**: Stdio MCP hosts keep `mcp_server` (and its child supervisor daemon) alive across the session automatically. In CI or agent command runners that set `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` on each shell invocation, `gemini-agent run ...` still delegates through the local supervisor daemon while keeping the CLI process (and thus the command job) alive until the task finishes — note that interrupting or killing `gemini-agent run` early will also terminate that job's daemon (subsequent runs safely quarantine the interrupted slot). For detached async `submit` / `status` / `result` across separate shell invocations under `KILL_ON_JOB_CLOSE`, host `gemini-agent daemon run` in a persistent service/session outside the ephemeral command job.

```powershell
# Build and self-test the Windows UIA helper
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build_native.ps1

# Read-only health check & MCP preview (requires Python 3.9+ x64)
python -m gemini_agent.cli doctor --json
python -m gemini_agent.cli setup-agent --agent antigravity --dry-run --json
```

### 3. Configure macOS Accessibility & Authorized Folders (macOS only; on Windows, no extra permission is needed — just keep `Gemini.exe` running at the same privilege level as your host and connect your folder in Gemini Settings → Tasks)
1. **Authorize Workspace Folders in `Gemini.app`**:
   - Open `Gemini.app` and connect your workspace directory (connecting a shared parent folder such as `~/Projects` avoids repeating authorization per subproject).
   - Keep `Gemini.app`'s main window open in the background with its sidebar visible.
2. **Grant macOS Accessibility Permission**:
   - Open `System Settings → Privacy & Security → Accessibility` and enable the terminal or host app invoking `gemini-agent` (e.g. Terminal / iTerm / Antigravity / Claude Code).
   - **Tip**: If your host is launched via a script or `node` wrapper, macOS TCC may check the responsible parent executable (such as that `node` binary); authorize it as well and re-check with `doctor`.
3. **Run Read-Only Diagnostics**:
   ```bash
   python3 -m gemini_agent.cli doctor --json
   ```
   Verify `"ok": true`, `"trusted": true`, `"gemini_running": true`, `"sidebar_visible": true`, and `"account_state": "resolved"`.

### 4. Register MCP with Local AI Hosts
`setup-agent` uses atomic writes with automatic `.bak` backups and refuses to overwrite corrupted config files:

```bash
# Preview changes without touching disk
python3 -m gemini_agent.cli setup-agent --agent antigravity --dry-run --json

# Register one or more hosts (choices: antigravity / claude / codex / cursor / grok / all)
python3 -m gemini_agent.cli setup-agent --agent antigravity --json
python3 -m gemini_agent.cli setup-agent --agent claude --json

# Uninstall / roll back
python3 -m gemini_agent.cli setup-agent --agent claude --uninstall --json
```

Each host receives a stable `GEMINI_AGENT_CALLER_ID` (such as `mcp_antigravity` or `mcp_claude`). Reload MCP servers (or restart your host session) to activate.

### 4b. Install via Magpie (`usemagpie.ai`) or Claude Code Plugin
`GeminiAgent` ships both a **Magpie `tools` plugin** (`package.json` + `index.mjs`, zero npm runtime dependencies) and a **standard Claude / Magpie Library Plugin** (`.claude-plugin/plugin.json` + `.mcp.json` + `skills/` + `agents/`):

```bash
# Option A: Install as a Magpie Tools plugin (serves tools via /mcp/magpie/tools)
# You can also install directly from Magpie UI: Plugins → Discover → Unofficial, on GitHub
magpie plugin add github:judygirlsuper/GeminiAgent

# Wire Magpie's /mcp/magpie/tools endpoint into Claude Code (one-time)
claude mcp add -s user --transport http magpie-tools http://127.0.0.1:3425/mcp/magpie/tools

# Recommended: allow slot initialization (`allowPreparePool`) or auto-create the first slot (`autoPrepareSlot`)
magpie plugin options gemini-app-subagent '{"allowPreparePool": true, "autoPrepareSlot": true}'

# Option B: Import into Magpie Library (distributes stdio MCP + Skill + gemini-worker Subagent together)
magpie library plugin import judygirlsuper/GeminiAgent
# Or import into Library without enabling globally, then enable per project:
magpie library plugin import judygirlsuper/GeminiAgent agents=none
magpie library project plugin on . gemini-agent
```

> **Option A vs Option B (important for Claude Code users)**:
> - **Option A (`tools` plugin)** exposes 9 55s-safe tools (`submit`, `submit_followup`, `get_task`, `get_result`, `cancel`, `capabilities`, `status`, `manage_pool`, and opt-in `prepare_pool`) to any HTTP MCP client. Pass `wait_seconds=25` on `submit` / `submit_followup` / `get_task` for single-call quick results with seamless async fallback, and use `manage_pool` for zero-CLI pool inspection, unquarantine, and circuit-breaker resets. It **does not** install the `gemini-app-subagent` skill or `gemini-worker` subagent, never invokes `gemini_agent/setup_agent.py` (which is strictly for manual CLI `setup-agent` usage), and requires granting macOS Accessibility permission to **`Magpie.app`** (`System Settings -> Privacy & Security -> Accessibility`).
> - **30-Second First-Run Checklist (Option A)**: ① Run `capabilities` and follow `next_steps` to grant Accessibility to `Magpie.app` and keep `Gemini.app`'s sidebar expanded; ② Connect a parent workspace folder (e.g. `~/Projects`) in `Gemini.app`; ③ Ask your agent to call `submit(..., wait_seconds=25)` for a read-only check.
> - **Option B (`Library` plugin)** gives Claude Code the full stdio MCP + `gemini-app-subagent` skill + `gemini-worker` subagent (including synchronous `dispatch` / `followup`). Its `.mcp.json` launches the cross-platform `node scripts/mcp_entry.mjs` wrapper (Node.js 18+, zero npm dependencies; `scripts/mcp_entry.cmd` and `scripts/mcp_entry.sh` are also included for native `cmd.exe` / POSIX / Git Bash / WSL environments, while CLI `setup-agent` registers Python directly without requiring Node.js).

In the Magpie desktop UI, you can install Option A from **Plugins › Discover › Unofficial, on GitHub** (search `GeminiAgent`), or install Option B under **Library › Claude plugins** by pasting `judygirlsuper/GeminiAgent`.

> **Avoid duplicate registration**: If you previously ran `setup-agent` manually, run `setup-agent --agent <host> --uninstall` before enabling the same host via Magpie.

### 5. Pre-Create a Dedicated Background Slot (Once per Project)
```bash
# Automatically renames the sidebar session by host prefix: [GA-CC] (Claude Code), [GA-AGY] (Antigravity), [GA-CX] (Codex), [GA-GB] (Grok Build), or fallback [GA] <project> ("#2", "#3" for additional slots)
python3 -m gemini_agent.cli prepare-pool --project ~/Projects/my-app --count 1 --json

# Explicitly choose a host prefix (cc/agy/cx/gb) or custom sidebar display name
python3 -m gemini_agent.cli prepare-pool --project ~/Projects/my-app --count 1 --host cc --json
python3 -m gemini_agent.cli prepare-pool --project ~/Projects/my-app --count 1 --name "[GA-CC] MyApp Audit" --json
```
> Because `strict-background` never opens `Gemini.app` menus during normal dispatch, each new project needs one initial `prepare-pool` run. The sidebar title is set once during this explicit setup window (and degrades gracefully without blocking slot creation if a future `Gemini.app` UI update changes the rename sheet).

---

## 3. Usage

### 1. CLI Quick Reference
```bash
# Submit an asynchronous read-only analysis task (returns task_id immediately)
python3 -m gemini_agent.cli submit --dir ~/Projects/my-app \
  --brief-text "Read-only trace of the auth flow. Do not modify any files." --json

# Run synchronously with Git Worktree write isolation (leaves main workspace untouched)
python3 -m gemini_agent.cli run --dir ~/Projects/my-app \
  --brief-text "Add edge-case unit tests for parser module." \
  --isolation worktree --timeout 15 --json

# Check task status / read immutable snapshot (with optional worktree patch)
python3 -m gemini_agent.cli status --task-id <task_id> --json
python3 -m gemini_agent.cli result --task-id <task_id> --include-patch --json

# Cancel an active task
python3 -m gemini_agent.cli cancel --task-id <task_id> --json

# Inspect slot pool / rename an idle slot / manually clear quarantine after confirming idle in Gemini.app
python3 -m gemini_agent.cli pool-status --json
python3 -m gemini_agent.cli rename-slot --conv-id <conv_id> --name "[GA] my-app" --json
python3 -m gemini_agent.cli pool-reset-quarantine --account <alias> --conv-id <conv_id> --json

# Inspect or reset rate-limit guardrails and circuit breaker
python3 -m gemini_agent.cli guardrails status --json
python3 -m gemini_agent.cli guardrails reset --json

# Supervisor daemon management (started on demand; exits automatically after 15m of idle time with no active tasks)
python3 -m gemini_agent.cli daemon status --json
python3 -m gemini_agent.cli daemon stop --json
```

### 2. MCP Tools Reference (for AI Hosts)

| MCP Tool | Purpose | Key Arguments |
|---|---|---|
| `submit` | **Recommended** async submission; optional `wait_seconds` (0..30s) returns quick results inline and falls back cleanly to `task_id` | `dir`, `brief_text`, `wait_seconds`, `isolation` (`none`/`worktree`), `timeout_minutes`, `reserve_minutes`, `allow_dirty_base`, `quality_gate` |
| `submit_followup` | Async follow-up in an existing per-project conversation (`conv_id`) with optional `wait_seconds` (0..30s) | `conv_id`, `dir`, `text`, `wait_seconds`, `timeout_minutes`, `reserve_minutes` |
| `get_task` | Inspect live task state, pending approval tool name, and audit events (supports `wait_seconds` 0..30s long-poll) | `task_id`, `wait_seconds` |
| `get_result` | Paginate over the frozen immutable `result.md` snapshot and optional `worktree` patch | `task_id`, `offset_chars`, `max_chars`, `include_patch` |
| `cancel` | Cancel a background task and attempt an orderly stop in `Gemini.app` | `task_id` |
| `capabilities` | Read-only environment checklist (`ready`, `checks`, `next_steps`), guardrails, slots summary, and observer health | *(none)* |
| `prepare_pool` | *(Magpie `tools` plugin, opt-in via `allowPreparePool: true`)* Initialize 1 background slot (`[GA] <project>`) for an authorized folder within 55s | `dir`, `count` (`1`), `name` |
| `manage_pool` | *(Magpie `tools` plugin)* Zero-CLI slot listing, unquarantine, circuit-breaker reset, and opt-in slot renaming (`allowPreparePool: true`) | `action` (`list`/`unquarantine`/`reset_circuit`/`rename_slot`), `dir`, `conv_id`, `name` |
| `dispatch` | Synchronous task dispatch with `progressToken` heartbeat *(standalone stdio MCP only; omitted in Magpie `tools` due to 55s `ToolTimeout`)* | `dir`, `brief_text`, `timeout`, `isolation` |
| `followup` | Synchronous follow-up in an existing conversation *(standalone stdio MCP only)* | `conv_id`, `dir`, `text`, `timeout` |
| `status` | List active and optional historical tasks for the current caller | `all` |

Standalone stdio MCP `submit` and `dispatch` select slots by the calling host, such as `[GA-CC]` for Claude Code. Pass `slot_prefix` to override it, for example `CX` or `[GA-CX]`. For an authorized folder, the same call creates and names a missing slot. Gemini.app's menu can briefly appear during setup. If matching slots are busy or quarantined, the tool returns their status.

### 3. Natural-Language Prompts in Antigravity / Claude Code
Once MCP is loaded, prompt your host naturally:
- **Async Background Research**: *"Use `gemini-agent` in the background to inspect database query bottlenecks in `~/Projects/my-app` read-only. Submit it now without waiting and help me edit the frontend."*
- **Fetch Results**: *"Check whether that Gemini background task finished and summarize its report."*
- **Isolated Code Trial**: *"Use `gemini-agent` with `worktree` isolation to add unit tests for `src/auth/` in `Gemini.app`, then export the patch for me to review."*
- **Same-Session Follow-Up**: *"Follow up on that `conv_id`: how big would the diff be if we moved timeout handling into an async queue?"*

> **Optional Power-User Tips**:
> - Symlink `skills/ga` into your host's global skills directory (`~/.gemini/config/skills/ga`, `~/.claude/skills/ga`, `~/.grok/skills/ga`, `~/.agents/skills/ga`, `~/.codex/skills/ga`, `~/.kimi-code/skills/ga`, etc.) for a one-step `/ga <task>` (or `$ga <task>` in Codex) shortcut that delegates straight to `gemini-agent`.
> - Add a lightweight personal Skill (`SKILL.md`) shared via symlink across Antigravity and Claude Code to standardize defaults (async `submit`, read-only `isolation: "none"`, code changes `isolation: "worktree"`).
> - In Claude Code, you can also define a lightweight subagent (e.g. `~/.claude/agents/gemini-worker.md`) restricted to the 9 `mcp__gemini-agent__*` tools using `dispatch`/`followup`, keeping long reports and diffs out of your main context window.

### 4. Optional Per-Project Read-Only Tool Allowlist
All projects default to `manual`. If you want to auto-approve specific read-only tools for a trusted read-only project:
```bash
# Configure a read-only allowlist (destructive patterns like delete/rm/write/edit/shell/exec are blocked by default)
python3 -m gemini_agent.cli policy set --project ~/Projects/my-app \
  --mode allowlist --allow-tool read_file --allow-tool list_dir --json

# View current policy
python3 -m gemini_agent.cli policy get --project ~/Projects/my-app --json
```

### 5. Environment Variables
| Variable | Default | Description |
|---|---|---|
| `GEMINI_AGENT_STATE_DIR` | `~/Library/Application Support/gemini-agent/state` | Private state directory (SQLite DB, socket, snapshots, policies) |
| `GEMINI_AGENT_CALLER_ID` | `cli` (CLI) / per-host via `setup-agent` | Caller isolation identifier (`*` is forbidden) |
| `GEMINI_AGENT_MAX_CONCURRENT` | `2` | Maximum concurrent background tasks |
| `GEMINI_AGENT_MIN_DISPATCH_INTERVAL_SEC` | `8.0` | Minimum cooldown between dispatches (seconds) |
| `GEMINI_AGENT_MAX_PER_HOUR` | `20` | Hourly soft task cap |
| `GEMINI_AGENT_MAX_PER_DAY` | `80` | Daily soft task cap |
| `GEMINI_AGENT_SLOT_MAX_TURNS` | `25` | Max turns per conversation slot before retirement |
| `GEMINI_AGENT_POST_DELIVERY_IDLE_WAIT_SEC` | `60.0` | Grace period after `DONE` for `Gemini.app` to finish streaming its final message |

---

## 4. Recommended Use Cases (and When Not to Use It)

### Recommended Scenarios
1. **Parallel Two-Track Workflow**: Keep your main chat responsive while offloading 3–15 minute codebase traces, log analysis, or performance audits to `Gemini.app` silently in the background.
2. **Large-Repo Read-Only Exploration**: Let `Gemini.app` read hundreds of source files in its own context and return only a verified, concise `result.md` snapshot to your host session.
3. **Independent Second Opinion / Cross-Review**: Run an independent read-only audit after major refactors or security-sensitive edits to avoid same-context blind spots.
4. **Git Worktree Trial Implementations**: Let `Gemini.app` prototype alternatives or write test suites in an isolated worktree, review the exported patch, and decide cleanly whether to apply it.
5. **Multi-Turn Deep Debugging**: Set `reserve_minutes` (e.g. `10`–`15`) on the initial `submit` and follow up via `submit_followup` without re-explaining project background.
6. **Long-Form Documentation & Test Generation**: Generate API docs, changelogs, or edge-case test matrices in the background.

### Poor Fits
- **Sub-10-second micro-tasks**: Fixed handoff/AX overhead makes trivial edits or quick Q&A faster directly in your main host.
- **High-frequency batch scraping or commercial multi-account pooling**: Violates intended personal compliance boundaries and will trigger built-in rate limiters.
- **Pipelines requiring automated model or account switching**: See risk notes below.

---

## 5. Important Risks & Safety Notices

1. **Account Risk & Terms-of-Service Compliance**
   - This project automates the official `Gemini.app` (macOS, Accessibility API) / `Gemini.exe` (Windows, UI Automation) client. Use it strictly for **low-frequency personal development assistance**; do not raise concurrency or disable guardrails for bulk automation or commercial resale.
   - **No automated account switching via MCP**: Account detection is strictly read-only with drift protection (`code: 20`). To switch accounts, wait until no tasks are active, switch manually inside `Gemini.app`, and run `prepare-pool` for that account.
   - **Uses the currently selected model in `Gemini.app`**: No MCP `model` override is exposed yet; change models manually in `Gemini.app`.
2. **`Gemini.app` UI Coupling Risk**
   - Relies on macOS `Gemini.app` SwiftUI Accessibility tree identifiers and structure (verified live on `Gemini.app` v1.153), and on the Windows `Gemini.exe` Electron UIA tree (`native_win/`). Future client redesigns may break selectors and trigger fail-closed errors until updated under `native/` or `native_win/`.
   - The Windows implementation is newer and has been validated by offline self-tests and independent code reviews; live-UI behavior depends on the installed `Gemini.exe` version. Please report issues.
3. **Git Worktree Is Not a Security Sandbox**
   - `--isolation worktree` isolates **concurrent file writes** and produces clean reviewable patches, but `Gemini.app` still holds access to the connected parent folder. Always keep the default `manual` tool approval policy when auditing untrusted repositories or running write tasks.
4. **Privacy, Local Data Reads & Credential Hygiene**
   - **Read-Only `Gemini.app` Local Metadata**: To verify authorized folders, prevent cross-account mix-ups, and disambiguate newly created slots without modifying `Gemini.app`, the native helper performs read-only reads on three local files (never writing to them and never reading auth credentials or encrypted message bodies):
     - `~/Library/Preferences/com.google.GeminiMacOS.plist` (authorized folder bookmarks)
     - `~/Library/Application Support/com.google.GeminiMacOS/account_config` (active account alias)
     - `~/Library/Caches/com.google.GeminiMacOS/Gemini/<account>/ChatInfo2.store` (copied to a private `0700` temp directory and opened read-only solely to read conversation creation timestamps when multiple sidebar items appear during `prepare-pool`)
   - Every dispatched task leaves short pointer prompts, tool cards, and model responses inside the dedicated `Gemini.app` slot conversation.
   - **Never** include API keys, passwords, private keys, tokens, or confidential credentials in `brief_text`.
   - On Windows the read-only files are listed in Section 2b (`connected_folders.json`, `account_config`, `gemini.log`); auth, keystore, and cookie files are never read.
   - Protect your macOS user account and `~/Library/Application Support/gemini-agent/state` (`0700`/`0600`; on Windows `%LOCALAPPDATA%\gemini-agent\state` with a current-user-only NTFS DACL), which stores task metadata, compiled native helper binaries, `swiftc` module cache, and immutable result snapshots.
5. **Handling `quarantined` Slots**
   - Slots transition to `quarantined` on `submission_unknown`, `pendingSend`, or unverified stop states to prevent duplicate execution. Visually confirm inside `Gemini.app` that the conversation is completely idle and clear before running `pool-reset-quarantine`.

---

## 6. Development & Regression Tests

```bash
# Rebuild native Swift helper and run self-test
bash scripts/build_native.sh
./bin/gemini-agent-ax self-test

# Syntax and whitespace checks
python3 -m compileall -q gemini_agent tests
git diff --check

# Run full unit and regression test suite
python3 -m unittest discover -s tests -v
```
