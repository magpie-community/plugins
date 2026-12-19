<div align="center">

<img src="docs/butterfly.png" width="74" alt="" />

# Layer Guard

<a href="README.md"><img src="https://img.shields.io/badge/English-0969DA?style=for-the-badge" alt="English" /></a>
<a href="README_zh-CN.md"><img src="https://img.shields.io/badge/简体中文-27354A?style=for-the-badge" alt="简体中文" /></a>

**The test passed. Why is it in `src/`?**

Layer Guard checks paths before a coding agent creates a file. With the sample rules, the pre-write hook blocks `src/test_cart.py` and the MCP tool suggests `tests/test_cart.py`.

[Try the demo](https://ztxtech.github.io/layer-guard/#problem) · [Run in a terminal](https://ztxtech.github.io/layer-guard/#install) · [Watch the walkthrough](https://ztxtech.github.io/layer-guard/#studio) · [Watch the comic](https://ztxtech.github.io/layer-guard/#story) · [Setup guide](skills/layer-guard/SKILL.md)

<a href="https://ztxtech.github.io/layer-guard/#problem"><img src="docs/clean.webp" width="920" alt="Both projects pass their tests. On the right, tests, scripts and notes each have their own folder outside src/." /></a>

<p>
  <a href="https://github.com/ztxtech/layer-guard/actions/workflows/ci.yml"><img src="https://github.com/ztxtech/layer-guard/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="https://glama.ai/mcp/servers/ztxtech/layer-guard"><img src="https://glama.ai/mcp/servers/ztxtech/layer-guard/badges/score.svg" alt="Layer Guard MCP server rating on Glama" /></a>
  <a href="https://www.tensorblock.co/mcp/servers/github-ztxtech-layer-guard-c391fc17"><img src="https://mcp-index.tensorblock.co/v1/servers/github-ztxtech-layer-guard-c391fc17/badge.svg" alt="Indexed on TensorBlock MCP Index" /></a>
  <img src="https://img.shields.io/badge/version-0.3.0-3DDC97?style=flat-square" alt="version 0.3.0" />
  <img src="https://img.shields.io/badge/Python-3.13%2B-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.13+" />
  <img src="https://img.shields.io/badge/License-MIT-3DDC97?style=flat-square" alt="License MIT" />
  <img src="https://img.shields.io/badge/status-beta-F5B84B?style=flat-square" alt="status beta" />
</p>

[News](#news) · [How it works](#how-it-works) · [Quick start](#quick-start) · [Rules](#rules) · [Integrations](#integrations) · [MCP API](#mcp-api) · [Scope](#scope) · [Development](#development)

</div>

## News

- `2026-12-13`　[Magpie](https://github.com/magpie-community/plugins/pull/2451) added Layer Guard to its community tools registry.
- `2026-12-13`　[TensorBlock](https://github.com/TensorBlock/awesome-mcp-servers/pull/9344) listed Layer Guard in the MCP Index.
- `2026-12-13`　[Agentic Awesome Skills](https://aaskills.tech/skill/layer-guard) added Layer Guard to its skill catalog.

## How it works

A test can pass from the wrong folder. By the time you spot it in a diff, the file already exists. Layer Guard lets you define where each kind of file belongs and check the path before the first write.

| Component | What it does |
| --- | --- |
| **Rules** | Global and project TOML files map each category to allowed paths, a preferred folder and a severity. |
| **MCP** | `check_file_creation(category, path)` checks a proposed path and issues a 10-minute receipt for an allowed file. |
| **Pre-write hook** | At `PreToolUse`, the host checks for a valid receipt before creating a file. |
| **Optional macOS sandbox** | `layer-guard run` limits where a process and its children can write, including shell, Python and Node.js processes. |

An agent can call its native file tools directly. To enforce the rules, connect the hook and verify that the host honors a denial.

## Quick start

<details>
<summary>Try both paths in a temporary directory</summary>

With uv and Git installed, paste the following into Bash or Zsh on macOS or Linux. Look for `decision: deny` with `suggested_path: tests/test_cart.py`, then `decision: allow`. The demo uses a pinned revision and removes the temporary directory on exit. Only uv caches its downloads. Both checks leave your project and global rules untouched.

```bash
(
  demo=$(mktemp -d) || exit 1
  trap 'rmdir -- "$demo"' EXIT
  rules='version = 1
categories.test = { allowed = ["tests/**"], preferred = "tests" }'
  revision=51f0434e50668ad0917626c8ea825981705a39f5
  check=(uvx --isolated --python 3.13
    --from "git+https://github.com/ztxtech/layer-guard@$revision"
    layer-guard check --root "$demo" --rules /dev/stdin
    --category test --json)
  result=0
  first=$("${check[@]}" --path src/test_cart.py <<< "$rules") || result=$?
  printf '%s\n' "$first"
  test "$result" -eq 2 && [[ $first == *'"decision": "deny"'* ]] || exit 1
  "${check[@]}" --path tests/test_cart.py <<< "$rules"
)
```

</details>

### 1. Install from source

Use Python 3.13 or later.

```bash
git clone https://github.com/ztxtech/layer-guard.git
cd layer-guard
python -m venv .venv && source .venv/bin/activate
python -m pip install -e .
```

<a name="2-准备全局规则"></a>

### 2. Set up global rules

Save this example as `~/.agents/layer-guard/rules.toml`. If you already have rules, merge the categories and exclusions you need.

```toml
version = 1

[defaults]
mode = "enforce"
unknown_category = "deny"
missing_category = "deny"
deny_globs = [".git/**", "**/node_modules/**"]

[categories.test]
allowed = ["tests/**"]
preferred = "tests"

[categories.source]
allowed = ["src/**", "lib/**"]
preferred = "src"

[categories.script]
allowed = ["scripts/**"]
preferred = "scripts"

[categories.docs]
allowed = ["docs/**", "*.md"]
preferred = "docs"

[categories.temp]
allowed = ["tmp/**"]
preferred = "tmp"
severity = "block"
```

### 3. Reproduce the demo

Run both commands in a project that uses the global rules above. The first exits with code `2` and suggests `tests/test_cart.py`. The second exits with code `0`. The CLI checks the path without creating the file or issuing a receipt.

```bash
layer-guard check --category test --path src/test_cart.py
layer-guard check --category test --path tests/test_cart.py
```

To replay the three examples in the films, use the [sample rules](skills/layer-guard/SKILL.md#step-2-confirm-the-rules-vocabulary) and substitute these arguments. Add `--json` to see `decision` and `suggested_path`.

| `--category` | Denied `--path` (exit 2) | Allowed `--path` (exit 0) |
| --- | --- | --- |
| `test` | `src/test_cart.py` | `tests/test_cart.py` |
| `script` | `src/debug.py` | `scripts/debug.py` |
| `docs` | `src/notes.md` | `docs/notes.md` |

Try a design document with the same rules.

```bash
layer-guard check --category docs --path src/design.md
```

The CLI prints its explanation in Chinese. It suggests moving the file to `docs/design.md`.

```text
拒绝：类别「docs」不允许「src/design.md」。允许的位置：docs/**、*.md。建议改放到「docs/design.md」。
建议位置：docs/design.md
规则文件：/Users/you/.agents/layer-guard/rules.toml
```

The original path returns `2`. Checking `docs/design.md` returns `0`.

### 4. Connect your coding agent

For a batch of proposed files, use the [file plan review](.github/plugins/layer-guard/README.md). Two modules can each get the suggestion `tests/test_cart.py`. Each path passes on its own, but the names collide. The review keeps module directories, rechecks each path and looks for collisions across the batch.

For enforcement, follow the [setup guide](skills/layer-guard/SKILL.md) to register the hook and MCP server. If your GitHub CLI supports `gh skill`, preview the guide first, then pin it to your project. The skill guides setup. You still need to enable the hook.

```bash
gh skill preview ztxtech/layer-guard layer-guard@49a1ba3a4e690524302f077c5c9f06a707ad8da1
gh skill install ztxtech/layer-guard layer-guard --pin 49a1ba3a4e690524302f077c5c9f06a707ad8da1 --scope project
```

### 5. Launch a sandboxed session on macOS

Run one of the following from the project root. Each shortcut forwards its arguments to the command on the right.

| Shortcut | Full command |
| --- | --- |
| `lg-pi` | `layer-guard run -- pi` |
| `lg-codex` | `layer-guard run -- codex` |
| `lg-claude` | `layer-guard run -- claude` |
| `lg-dsh headless "task"` | `layer-guard run -- dsh headless "task"` |

The sandbox requires `/usr/bin/sandbox-exec` and a separate installation of `safehouse.sh` from [Agent Safehouse v0.14.0](https://github.com/eugene1g/agent-safehouse/releases/tag/v0.14.0) (Apache-2.0) at `~/.local/bin/safehouse`. Verify its SHA-256 using the [setup guide](skills/layer-guard/SKILL.md). The four agent launchers also require Magpie at `127.0.0.1:3425` with a model, MCP, Layer Guard and the shared pre-write hook assigned. Plain commands such as `layer-guard run -- git status --short` run independently of the model gateway.

- **Files.** The launcher looks up the directory tree for the nearest project marker. Writes stay within the project and a private temporary directory. Protections cover Git metadata, configuration directories, environment files, denied paths, existing nested projects and multiply linked files. Unsupported deny patterns stop launch. Use the host’s review process for commits and pushes.
- **Network.** Managed clients can reach only the session’s loopback gateway. It forwards the selected model endpoints and the two Layer Guard tools with a fixed project root. Model requests go to the provider selected in Magpie. Plain commands have no model access. Network installs, other external MCP servers, Orca orchestration and direct pushes are unavailable in this mode.
- **State.** A normal exit deletes temporary settings and caches, including session recovery data. Receipts expire within ten minutes and may remain on disk. Managed processes can read the required tools, hooks, shared rules and parts of the Magpie configuration. Review these files for sensitive data before launch.
- **DSH.** Start at the project root. The `0.2.2-rc.5` `runnerCommand` adapter runs matching `workspace-write` requests under the inherited Seatbelt sandbox. It rejects extra writable directories, a different workspace or unverifiable kernel restrictions. The Magpie command hook stays active.

## Rules

### Load order

1. Global rules at `~/.agents/layer-guard/rules.toml` are required.
2. Project rules at `<project-root>/.agents/layer-guard/rules.toml` are optional.

A project replaces each category it defines in full. To change `docs`, specify the whole category. The two `deny_globs` lists combine, so global exclusions always apply. Other explicit project defaults override their global counterparts. An invalid project file stops the check.

Layer Guard looks up the directory tree for a project rules file, then for a `.git` marker.

### Decision order

Layer Guard validates the path, checks `deny_globs`, looks up the category and matches the allowed patterns. A denial includes the reason and a suggested path when available.

```json
{
  "decision": "deny",
  "category": "docs",
  "path": "src/design.md",
  "reason": "类别「docs」不允许「src/design.md」。允许的位置：docs/**、*.md。建议改放到「docs/design.md」。",
  "suggested_path": "docs/design.md",
  "rule": "docs",
  "severity": "block",
  "allowed": false,
  "blocked": true
}
```

### Category examples

Your TOML defines the available categories. These are optional examples. For tests confined to `tests/`, use the quick start rules. The broader `**/test_*.py` pattern below also allows `src/test_cart.py`.

| Category | Example allowed paths | Preferred | Purpose |
| --- | --- | --- | --- |
| `source` | `src/**` `lib/**` `app/**` `cmd/**` `internal/**` `pkg/**` | `src` | Source code |
| `test` | `tests/**` `test/**` `**/__tests__/**` `**/test_*.py` `**/*_test.py` | `tests` | Tests |
| `docs` | `docs/**` root `*.md` `**/README.md` `**/CHANGELOG.md` | `docs` | Documentation |
| `config` | `config/**` `.github/**` `.agents/**` root configuration and build files | `config` | Project settings |
| `script` | `scripts/**` `bin/**` `tools/**` | `scripts` | Scripts and CLI tools |
| `asset` | `assets/**` `static/**` `public/**` `resources/**` `images/**` | `assets` | Static assets |
| `data` | `data/**` `fixtures/**` `testdata/**` `samples/**` | `data` | Data and samples |
| `migration` | `migrations/**` `alembic/**` `db/**` `migrate/**` | `migrations` | Database migrations |
| `infra` | `infra/**` `deploy/**` `terraform/**` `k8s/**` | `infra` | Infrastructure |
| `notebook` | `notebooks/**` root `*.ipynb` | `notebooks` | Notebooks |
| `agent` | `.agents/**` `.claude/**` `.codex/**` `.cursor/**` `CLAUDE.md` | `.agents` | Agent instructions |
| `temp` | `tmp/**` `.tmp/**` `.cache/**` | `tmp` | Temporary files |

`allowed` follows `PurePosixPath.full_match`. The pattern `src/**` spans multiple levels, `src/*.py` matches one level, and `**/test_*.py` also matches files at the root. Use project-relative patterns without `..`.

`deny_globs` takes priority over category rules. The default list is empty. The example excludes `.git/**` and `**/node_modules/**`. The macOS sandbox applies additional process restrictions.

### Severity

- `block` makes the hook return `deny`.
- `warn` allows the operation and returns a reason and suggestion (exit `0`).
- `mode = "warn"` relaxes category checks. Paths outside the project and matches against `deny_globs` are always blocked.

## Integrations

In Magpie, install both MCP tools with `magpie plugin add npm:@ztxtech/magpie-layer-guard`. Follow the [plugin guide](src/magpie/README.md) to configure global rules and import the bundled hook for each client that should enforce them.

Before a native `Write`, the host sends an event to the hook on standard input. Use the absolute project path for `cwd`.

```json
{
  "hook_event_name": "PreToolUse",
  "cwd": "/abs/project",
  "tool_name": "Write",
  "tool_input": { "file_path": "/abs/project/docs/design.md" }
}
```

The hook denies a new file that has no receipt.

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "deny",
    "permissionDecisionReason": "新建文件「docs/design.md」尚未声明类别和位置。……"
  }
}
```

| Host | Registration | Verification |
| --- | --- | --- |
| **Claude Code** | `~/.claude/settings.json` → `hooks.PreToolUse` | Native `Write` denial and retry tested on 2.1.332 |
| **Codex CLI** | `$CODEX_HOME/hooks.json`, usually `~/.codex/hooks.json` | Review and trust the command in `/hooks`, then test `apply_patch` |
| **DeepSeek Harness** | Magpie `before-tool` | Compatible event payload |
| **Magpie** | `~/.config/magpie/library.json` and `magpie library sync` | Persistent registration supported |
| **Cursor / Cline / Pi / other** | Adapter forwarding the same JSON | Depends on the host adapter |

The MCP server uses stdio. Each host can start it on demand.

```json
{
  "mcpServers": {
    "layer-guard": {
      "command": "layer-guard-mcp"
    }
  }
}
```

Configuration paths vary by host. Follow the [setup guide](skills/layer-guard/SKILL.md) and preserve the existing hooks array.

### Verify a denied write

Use an empty project and the sample rules. Follow [step 5](skills/layer-guard/SKILL.md#step-5-verify-the-full-path) and inspect both paths on disk. Try a native write to `src/test_cart.py`, then submit it to MCP as `test`. The suggested `tests/test_cart.py` still needs its own receipt. Try writing it before and after requesting one. Only the second attempt should create the file. The original path stays blocked.

On macOS, a fixed local request exercised the hook, MCP and `Write` in Claude Code 2.1.332. For each test, script and note, three writes were denied and one succeeded. The final tree matched the films. This test covered the integration and left autonomous tool selection untested. In a fresh Codex CLI 0.177.3 configuration, the hook appeared enabled but untrusted. [Review the command](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks) before testing.

## MCP API

| Tool | Parameters | Result |
| --- | --- | --- |
| `check_file_creation` | `category: string`, `path: string`, `root?: string` | Decision, optional `suggested_path`, and a receipt with expiry for an allowed path |
| `list_categories` | `root?: string` | Categories, allowed paths and preferred folders for the project |

For a shared server such as Magpie, set `LAYER_GUARD_REQUIRE_ROOT=1` in the MCP server environment. Both tools then require `root` to be an absolute path to an existing project directory. A standalone server defaults to its working directory.

MCP issues the receipt. The host checks it at write time. Layer Guard resolves symlinks before matching rules and indexes receipts by the real target path. If `docs/alias` points to `private/`, declaring `docs/alias/a.md` checks `private/a.md`.

Each receipt records the project, category and expiry. The hook rechecks the project and current rules. Request a new receipt after **10 minutes** or when upgrading from a version before 0.2.0, which omitted the project root. Expired entries stay on disk until another declaration replaces them.

<details>
<summary>How Layer Guard protects receipts on disk</summary>

The directory is fixed at `~/.local/state/layer-guard/receipts`. Layer Guard creates directories with mode `0700` and files with `0600`. It verifies existing directories all the way to the filesystem root. Each must belong to the current user or root. A group- or world-writable directory requires the sticky bit. Changing permissions later cannot establish who placed earlier files there.

Layer Guard opens the directory, checks it with `fstat`, verifies its real ancestors and uses the verified descriptor for subsequent operations. If the system cannot resolve the descriptor’s real path via `fcntl(F_GETPATH)` or `/proc`, issuing and looking up receipts both fail.

Receipts open with `O_NOFOLLOW` and `O_NONBLOCK`. A valid file is regular, belongs to the current user and has no group or other permissions. Symlinks are never followed. Special files such as FIFOs count as missing.

Directory creation temporarily sets the process-wide `umask` to zero so even a strict mask allows `0700`. The CLI and MCP server run synchronously in a single thread. In a multithreaded application, serialize this operation with other file creation and `umask` changes. Directories created concurrently by another process undergo the same checks. Permission changes use descriptors throughout.

</details>

## Scope

- **Native tools.** Every target in a write or patch must stay in the project. The hook rejects `..`, nested projects, escaping symlinks, denied paths, special files and files with multiple hard links. Existing regular files inside the project can be edited without a receipt.
- **Host input.** The hook needs an absolute working directory, valid global rules and a target in `file_path`, `path`, `notebook_path` or the complete `apply_patch` payload. Missing information or invalid rules block the write.
- **Shell commands.** `run` limits the launched process tree. Shell redirection inside permitted directories bypasses category checks. Existing sessions and clients started outside the launcher run independently of this sandbox.
- **File contents.** Rules cover placement. Content, secrets and dependencies remain outside their scope.
- **Receipt storage.** Use a private home and state directory. Checks cover Unix permission bits. A macOS ACL such as `everyone allow add_file` can admit writes even on a `0700` directory. Shared state directories are unsupported.

### Security model

The host must send the real working directory, tool name and complete targets, then honor the hook’s decision. Sessions owned by the same user share receipts. Directories or links can change between the hook check and the actual write.

The sandbox covers only the launched process tree. Account for inherited open streams, other host processes, same-user changes to trusted configuration and path changes after launch. Keep host-side output redirection inside the project.

## Roadmap

- [x] Global and project rules with explicit merge behavior
- [x] Path normalization, `deny_globs`, suggestions and JSON output
- [x] MCP stdio server and ten-minute receipts
- [x] `PreToolUse` hook
- [x] Unit tests and GitHub Actions CI
- [x] macOS project sandbox and per-session gateway
- [ ] PyPI release
- [ ] Native adapters for more hosts

## Development

```bash
python -m unittest discover -s tests -v
ruff check src tests
ruff format --check src tests
```

Rules, MCP and the hook use the Python standard library. CI runs these checks on Python 3.13 and tests sandboxed shell writes separately on macOS.

```text
src/layer_guard/
├── rules.py      # TOML parsing, validation and merging
├── check.py      # Path normalization and placement decisions
├── receipts.py   # Short-lived receipts
├── hook.py       # PreToolUse adapter
├── mcp.py        # stdio MCP server
├── sandbox.py    # Safehouse policy and process launcher
├── gateway.py    # Project and model routing for each session
├── dsh_runner.py # Inherited sandbox checks for DSH
├── cli.py        # layer-guard check / run
└── __main__.py
```

Keep dependencies small, reject unverifiable writes and give actionable suggestions. Public functions use Google-style docstrings. Issues and pull requests are welcome.

## License

[MIT](LICENSE) © 2026 ztxtech
