# Magpie Task Board

A local-first task board for project folders. Tasks live in a plain
`TaskBoard.md` beside the code, a browser UI gives you To Do / In Progress /
Done columns with comments, and an MCP server lets Magpie or any other MCP
client read and update the same file.

The repository ships two Magpie integrations that share the same `TaskBoard.md`
files: a **sidebar page** (a provider plugin that starts a local service) and a
**Library plugin** (the `taskboard` MCP server plus an agent skill). Magpie has
no install-time hook, so each install is one command; both are covered below.

## What you get

- **`TaskBoard.md` as the only store.** One board per project, discovered under
  a workspace root (root plus two folders deep).
- **A task board page in Magpie's sidebar** (Plugins → Task Board), with a
  left rail (project list plus the current board's tasks in board order), a
  workspace picker, To Do / In Progress / Done columns, drag and drop,
  priorities, tags, descriptions, and comments.
- **Magpie's own look.** The page follows the window's light/dark mode and
  accent colour: the launcher passes Magpie's theme tokens, and the page keeps
  following live theme changes.
- **A standalone web board** at `http://127.0.0.1:8787` for use outside Magpie.
- **An MCP server** with nine tools: list/read/create projects, list/read/
  create/update/move/delete tasks, and add/delete comments.
- **A Library plugin** whose import registers the MCP server in Magpie and
  writes it into the agents you choose.
- **An agent skill** at `skills/taskboard/SKILL.md` so agents know when and how
  to use the board.
- **Atomic, locked writes** so the page, the standalone board, and agents can
  work at the same time.
- **No runtime dependencies.** The MCP server, CLI, and page service ship as
  bundled ESM.

The page is a launcher plus a local service: Magpie plugin pages are sandboxed
with no network, so `page/index.html` only reads the `port` option and navigates
its frame to `127.0.0.1:<port>`. The page, the standalone board, and the MCP
server share one parser and writer, so every surface produces identical
`TaskBoard.md` files.

## Install in Magpie

### The sidebar page

```sh
magpie plugin add DarlingCY/magpie-task-board
# or from a checkout:
magpie plugin add C:\path\to\magpie-task-board
```

The tab **Task Board** (任务看板) appears under Plugins in the sidebar. The
first time it opens, choose the folder that holds your projects; boards are
found there and up to two levels below. The choice is kept in Magpie's config
(`magpie-task-board/workspace.json`) and can be changed from the page's
**Workspace** button.

The plugin starts a small service on `127.0.0.1:3478` and the launcher
navigates to it. If 3478 is taken, set the plugin's `port` option to another
port; the launcher reads the same option. The service only accepts requests
from its own page: a random session cookie, a Host check for loopback, and
JSON-only writes.

### The MCP server

```sh
# Both the page and the MCP server, from this checkout:
node scripts/install-magpie.mjs --agents omp

# MCP server only, or straight from GitHub:
node scripts/install-magpie.mjs --agents omp --no-page
magpie library plugin import DarlingCY/magpie-task-board agents=omp
```

`magpie library plugin import` copies the plugin into Magpie's library, reads
`.mcp.json`, and immediately writes the `taskboard` server into every chosen
agent's MCP configuration. Use `agents=omp,claude,codex` for several agents, or
`agents=none` to keep it in the Library without assigning it.

Check it:

```sh
magpie plugin list --json          # page plugin
magpie library plugin list --json  # Library plugin
magpie library mcp show taskboard
```

Restart or reload the agents after the import; a running session does not pick
up a new MCP server until it reloads.

### Where it appears in Magpie

| Surface | Where | What it is |
| --- | --- | --- |
| Sidebar page | Plugins → Task Board | the page plugin, installed with `magpie plugin add` |
| Discover card | 插件 → 发现 → 非官方插件 · GitHub | the same repository, tagged `magpie-plugin` |
| MCP server + skill | 资源库 → Claude 插件 | the Library plugin, installed with `magpie library plugin import` |

The two installs are separate on purpose: the page is a provider plugin, while
the MCP server must be a Library plugin to be written into agents. The install
script above does both.

The Library tab's search box only queries Claude Code's official marketplace;
it also filters the installed list. The installed name is `magpie-task-board`,
so search `task`, `board`, or `magpie` — `taskboard` without the hyphen does
not match.

- **Update:** `node scripts/install-magpie.mjs --update` after pulling (both
  installs), or `magpie plugin add <path>` for the page alone.
- **Remove:** `node scripts/install-magpie.mjs --remove`.
- **Different Magpie binary:** set `MAGPIE_BIN` to the full path.
- **Page from GitHub:** `--page-source DarlingCY/magpie-task-board`.

The MCP server starts in the agent's working directory and uses that directory
as its workspace root, so the board it reads is the project the agent is in.
Pass `project` to a tool to address another board under that root.

## Why Markdown

- **Reviewable**: task changes show up in `git diff` like any other edit.
- **Portable**: no database, daemon, account, or service to run.
- **Local to the project**: each project owns its `TaskBoard.md`.
- **Sync-safe**: Magpie's encrypted config sync carries Magpie settings, the
  Library, MCP entries, and plugin records — not arbitrary project files.
  Keeping tasks in the repository means git (or your normal folder sync)
  carries them across computers, with no hidden copy.

Each computer that gets the plugin from sync resolves `${CLAUDE_PLUGIN_ROOT}`
to its own library path, so the MCP command works without editing. The board
files travel with each project's Git history, not with Magpie's config backup.

## Quick start

Requires Node 20+ to run the bundled server, or [Bun](https://bun.sh) 1.1+ for
development.

```sh
bun install
bun run build

# Create a board in this folder (optional; the UI can create one too)
node dist/taskboard.mjs init . --title "My Project"

# Start the board UI at http://127.0.0.1:8787
node dist/taskboard.mjs serve .
```

During development you can skip the build:

```sh
bun run src/cli.ts serve .
bun run src/cli.ts mcp --root .
```

Choose a folder to use as the workspace root. The server discovers boards in
that folder:

```text
workspace/
  TaskBoard.md          -> project "."
  web/TaskBoard.md      -> project "web"
  web/api/TaskBoard.md  -> project "web/api"
```

Use **New project** in the UI to create another project folder with an empty
board, or run `taskboard init web --title "Website"`.

### Commands

| Command | Description |
| --- | --- |
| `taskboard serve [root] [--port 8787] [--host 127.0.0.1] [--open]` | Start the web board |
| `taskboard mcp [--root <dir>] [--project <id>]` | Run the MCP server on stdio |
| `taskboard-mcp [--root <dir>] [--project <id>]` | MCP-only entry point (for client configs) |
| `taskboard init [dir] [--title "Name"]` | Create `TaskBoard.md` if missing |
| `taskboard list [root] [--json]` | List discovered projects and counts |

Environment variables: `TASKBOARD_ROOT` sets the default workspace root and
`TASKBOARD_PROJECT` sets the default project id for MCP calls (default `.`).

## MCP server

The server speaks newline-delimited JSON-RPC 2.0 over stdio and writes nothing
but protocol messages to stdout. Magpie's plugin import wires it up for you;
for any other client, use the bundled entry:

```json
{
  "mcpServers": {
    "taskboard": {
      "command": "node",
      "args": ["/absolute/path/to/magpie-task-board/dist/mcp.mjs", "--root", "/path/to/workspace"]
    }
  }
}
```

Point `--root` at a single project folder to work project-locally, or at a
workspace folder and pass `project` to the tools. With no `--root`, the server
uses the current working directory.

### Tools

Every task tool accepts an optional `project` argument: a project id from
`list_projects`, a directory, or a `TaskBoard.md` path. Without it, the server
uses `--project`, then the root board (`.`).

| Tool | Purpose |
| --- | --- |
| `list_projects` | Discover boards and their task counts |
| `get_board` | Read one board grouped into the three columns, including comments |
| `create_project` | Create a project folder with an empty board |
| `create_task` | Add a task (`title`, `description`, `status`, `priority`, `tags`) |
| `update_task` | Edit title/description/status/priority/tags |
| `move_task` | Move to a column, optionally at a zero-based position |
| `delete_task` | Delete a task and its comments |
| `add_comment` | Append a comment to a task |
| `delete_comment` | Remove one comment |

Invalid input and missing tasks come back as MCP tool results with
`isError: true`, not as protocol errors, so an agent can read and correct them.

## Markdown format

```markdown
# Launch Plan

Optional intro notes stay above the first column.

## To Do

### Write the launch post
- id: `t_d62a59a99b`
- priority: high
- tags: docs, launch
- created: 2026-12-08T05:36:07.859Z
- updated: 2026-12-08T05:37:26.785Z

Short post for the changelog.

#### Comments

- **2026-12-08T05:36:07.863Z** — Draft is in the shared drive.
  A second line is indented by two spaces.

## In Progress

## Done
```

Column headings are authoritative: `## To Do`, `## In Progress`, and
`## Done` (aliases `Todo`, `Doing`, `WIP`, `Completed` are accepted). New tasks
default to To Do. `id`, `created`, and `updated` are written automatically;
`priority` and `tags` are optional. Unknown metadata lines such as
`- estimate: 2d` are preserved.

Comments are list items under `#### Comments`, with an ISO timestamp in bold
after the dash. The board UI and MCP server write this canonical form; files
you edit by hand are parsed leniently and normalized on the next write.

## HTTP API

The UI is served by the same Node process and uses this JSON API:

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/projects` | Workspace root and discovered projects |
| `POST` | `/api/projects` | `{ name, directory? }` create a project |
| `GET` | `/api/board?project=<id>` | Board grouped into columns |
| `POST` | `/api/tasks?project=<id>` | Create a task |
| `PATCH` | `/api/tasks/:taskId?project=<id>` | Update a task |
| `DELETE` | `/api/tasks/:taskId?project=<id>` | Delete a task |
| `POST` | `/api/tasks/:taskId/move?project=<id>` | `{ status, position? }` |
| `POST` | `/api/tasks/:taskId/comments?project=<id>` | `{ body }` |
| `DELETE` | `/api/tasks/:taskId/comments/:commentId?project=<id>` | Delete a comment |
| `GET` | `/api/health` | Liveness and workspace root |

The UI server binds to `127.0.0.1` by default. It is a local single-user tool;
there is no authentication, so do not expose it to an untrusted network.

## Development

```sh
bun test        # parser, store, projects, MCP stdio, HTTP API
bun run typecheck
bun run build   # regenerate dist/mcp.mjs and dist/taskboard.mjs
```

`dist/` is committed because Magpie installs plugins from repository files
without an install or build step.

Source layout:

```text
src/core/       Task types, Markdown parser/writer, file store, workspace, service
src/mcp/        MCP protocol, tools, stdio transport, MCP-only entry
src/server/     HTTP API and static board app (public/)
src/cli.ts      taskboard command
scripts/        build and Magpie install helpers
skills/         agent skill shipped with the plugin
tests/          focused tests for every layer
```

The parser/writer in `src/core/markdown.ts` is shared by the MCP tools and the
web UI, so both surfaces consume and produce identical files.

## Limitations

- Single-user and local by design; concurrent processes coordinate through a
  lock directory next to `TaskBoard.md`.
- Fixed three-column workflow.
- `#### Comments` and `##` column headings are reserved; put other section
  headings in the intro or task descriptions.
- Magpie's sync carries the plugin record and MCP entry, not the boards; boards
  travel with each project's Git repository or folder sync.
- The MCP server needs `node` on the agent's `PATH`. If a computer has it
  elsewhere, override the command with
  `magpie library mcp here taskboard <node> ${CLAUDE_PLUGIN_ROOT}/dist/mcp.mjs`.

## License

MIT
