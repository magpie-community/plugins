# Tidy

Tidy looks at what has piled up in your agents and in magpie: duplicate, stale and orphaned plugins, skills, subagents, slash commands, instructions, MCP servers, providers and logs. Each finding says why it is a problem and offers a one-click way back. A cleanup tab lists caches, old versions, stale sessions, dirty-clean worktrees and idle tools the agents left behind, each confirmed before anything moves.

Inspired by [poop-detector](https://github.com/Junyi-99/poop-detector): where that tool watches who wrote agent config files, Tidy checks what installation and uninstallation left behind — MCP entries left by a removed plugin, fallbacks pointing at a deleted provider, plugins following `@latest` on their own, and gateway conversation logs growing to hundreds of megabytes.

## Install

```sh
magpie plugin add magpie-tidy
```

Also on npm: [`magpie-tidy`](https://www.npmjs.com/package/magpie-tidy).

Open **Tidy** (整理) under Plugins in magpie's sidebar. The local service listens on `127.0.0.1:3489` by default (`port` option).

## What it checks

| Check | Severity | What it means |
| --- | --- | --- |
| Key files others can read | high | `providers.json`, `plugin-auth.json` and friends are wider than 600; one click sets 600 |
| Fallback points at a removed provider | high | `fallback` names a provider that no longer exists; the route errors instead of trying the next one |
| Same provider twice | high | Two entries share an id; routing and usage each see half |
| MCP server's owner is gone | medium | The plugin providing the MCP entry was removed, but agents still try to connect |
| Same skill differs across agents | medium | A skill exists in several agents with diverged `SKILL.md` |
| Same subagent or command in several agents | medium | Same name in multiple places; fix one and the other stays old |
| Instruction set registered, file missing | medium | `library.json` lists it, `library/instruction-sets` does not have it |
| pi plugin declared but not installed | medium | Listed in `~/.pi/agent/npm/package.json`, absent from `node_modules` |
| Dangling symlinks | medium | Left behind after uninstalling a plugin, skill or pi package |
| Skill directories magpie does not know | medium | Directories in agent skill folders missing from magpie's library |
| Gateway conversation log is large | medium | Plaintext request/response logs over 50 MB |
| Installed plugin missing from the list | low | Present in `node_modules`, absent from `plugins.json` |
| Large plugin with no page or MCP | info | Still installed even though it has no page or MCP server; unused ones can be removed |
| Unclaimed instruction set files | low | `.md` files left in `instruction-sets/` after deleting a set |
| Undeclared pi plugins installed | low | Leftovers that are not dependencies of anything else |
| Installed version differs from the pinned one | low | The plugin pins a version, `node_modules` has another |
| Growing backups | low | More than three `.bak` files; keeps the newest |
| Plugins on `@latest` update by themselves | info | Updates run with your permissions without asking; suggests `magpie plugin autoupdate <name> off` |
| Cleanup: old versions | medium | Old versions left by upgrades; removing them only loses rollback |
| Cleanup: tool caches | low | Agent cache directories ≥ 50 MB, rebuilt on next launch |
| Cleanup: stale sessions | low | Session files untouched for 21+ days, confirmed one by one |
| Cleanup: stale worktrees | medium | Worktrees untouched for 21+ days and clean per `git status` |
| Cleanup: idle AI tools | info | Tools unopened for 90 days; config, sessions and caches moved, binaries removed by their package manager |

The **Inventory** tab lists magpie plugins, skills, subagents, slash commands, rules, instruction sets, Claude Code plugins and pi plugins, plus providers, MCP servers and disk logs. Most rows open their folder or file in Finder (entries known to be missing stay closed), and plugin rows can be uninstalled after confirmation. Tidy never lists itself for uninstall.

## Cleanup

The **Cleanup** tab scans Claude Code, Codex, Cursor, Gemini CLI, Qwen Code, Aider, OpenCode, Copilot CLI, Mistral Vibe, Antigravity and pi directories (missing ones cost one stat). Nothing is checked by default.

| Kind | Condition | After moving it |
| --- | --- | --- |
| Cache | Rebuildable directories, ≥ 50 MB reported in findings | Next launch is slower; settings and sessions stay |
| Old version | A version directory that is not the current one (pi reads `current-version`, others keep the newest) | Rollback needs a fresh download |
| Stale session | Session file untouched for 21+ days | Not recoverable; each is confirmed |
| Worktree | Untouched for 21+ days and `git status` clean | Only the worktree is removed; branches stay in the repo |
| Idle tool | Unopened for 90 days with config and sessions present | Config, sessions and caches move; use `brew uninstall` / `npm rm -g` for the binary |

Every item shows its size, age and why it is safe to remove (or what is lost). Items are grouped by tool with per-group select-all; the bottom bar shows what is selected and asks for confirmation before moving to `~/.config/magpie/.tidy/trash/<time>/files/`.

## How it touches your machine

- Config edits stay inside `~/.config/magpie`; trash, backups and the cleanup list only accept paths inside your home directory.
- Original files are copied to `~/.config/magpie/.tidy/backups/<time>/` before any rewrite.
- Nothing is deleted: files, directories and leftover plugin packages are renamed into `~/.config/magpie/.tidy/trash/<time>/`, so you can move them back.
- JSON is rewritten through a temp file plus rename and keeps the original permission bits (a 600 file never becomes 644).
- The page's own service listens on `127.0.0.1` only. Every request must carry the service's own `Host` (foreign hosts are refused), and every data route (`/api/report`, `/api/fix`, `/api/action`) needs the one-time token inlined into the rendered page; requests with no token get 403. A foreign `Origin` is refused, while the sandboxed frame's opaque `Origin: null` is allowed with the token. The page renders with a hashed CSP and works inside magpie's sandboxed frame as well as standalone.
- No network requests; all checks are local.
- Independent plugin: source and issues live at [gandli/magpie-tidy](https://github.com/gandli/magpie-tidy).

## Development

```sh
node index.mjs 3489    # standalone page service at http://127.0.0.1:3489/
node --test            # 38 tests: scan, fixes, cleanup items, page service
```

Publishing is automated: a GitHub Release runs `publish.yml`, which tests and publishes to npm through npm trusted publishing (GitHub OIDC). `workflow_dispatch` runs the same job by hand.

The package has no runtime dependencies. The page is plain HTML/CSS/JS in `page/`; the host part (`index.mjs`) exports `{ id, server }`, where `server(input, options)` starts the local service, and `src/` holds `scan.mjs`, `tools.mjs`, `fixes.mjs` and `server.mjs`.

## License

MIT
