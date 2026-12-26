# Magpie Task Board

A local-first task board for project folders. A project is a folder you
register with the plugin; its tasks live in a plain `TaskBoard.md` beside the
code. A browser UI gives you Awaiting Confirmation / To Do / In Progress /
Awaiting Acceptance columns with comments, and an MCP server lets Magpie or any
other MCP client read and update the same file.

The repository ships two Magpie integrations that share the same `TaskBoard.md`
files: a **sidebar page** (a provider plugin that starts a local service) and a
**Library plugin** (the `taskboard` MCP server plus an agent skill). Magpie has
no install-time hook, so each install is one command; both are covered below.

## What you get

- **`TaskBoard.md` as the only store.** One board per project folder. The
  plugin keeps an explicit registry of project folders in `projects.json`:
  add a project by its absolute folder path, and removing one only unregisters
  it — the board file is never deleted.
- **A task board page in Magpie's sidebar** (Plugins → Task Board), with a
  left rail (project list), 待确认 / 待办 / 进行中 / 待验收 (Awaiting
  Confirmation / To Do / In Progress / Awaiting Acceptance) columns, drag and
  drop, priorities, descriptions, and comments.
- **An all-tasks board.** The page opens on 所有任务, which merges every
  project's board into one. Cards name their project; a task created there
  asks which project it belongs to, and choosing a project narrows the board.
- **Magpie's own look.** The page follows the window's light/dark mode and
  accent colour: the launcher passes Magpie's theme tokens, and the page keeps
  following live theme changes. UI text is set in Inter for Latin and
  思源黑体 (Noto Sans SC) for Chinese, both bundled under the SIL OFL.
- **A standalone web board** at `http://127.0.0.1:8787` for use outside Magpie.
- **An MCP server over HTTP** at `http://127.0.0.1:3478/mcp` with thirteen
  tools: list and register projects, read a board, create/edit/delete tasks,
  add comments, and six intent tools (`start_task`, `request_confirmation`,
  `confirm_task`, `submit_task`, `reject_task`, `complete_task`) that move a
  task through the workflow for agents. `submit_task` delivers work to 待验收
  and keeps it; `reject_task` sends delivered work back to 进行中 with a
  required comment when the user rejects it; `complete_task` removes delivered
  work only after the user accepts it. A stdio entry remains for command-only
  clients.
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
first time it opens the board is empty: use **添加项目** (the + in the project
rail) and enter the project folder's absolute path. A missing folder is
created, and a missing `TaskBoard.md` is written there (titled with the name
you give, or the folder name). Adding a folder that is already registered
returns the existing project. The registry lives in Magpie's config
(`magpie-task-board/projects.json`); removing a project from the page
unregisters the folder only and leaves its `TaskBoard.md` alone.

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

The MCP server reads the same project registry as the page. Pass `project` to
a tool to pick a board; without it, the server uses its configured default, or
the only registered project, and otherwise returns an error asking for one.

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

# Create a board in this folder (optional; registering the folder creates one)
node dist/taskboard.mjs init . --title "My Project"

# Serve this folder as a single-project board at http://127.0.0.1:8787
node dist/taskboard.mjs serve .
```

During development you can skip the build:

```sh
bun run src/cli.ts serve .
bun run src/cli.ts mcp .
```

Projects are folders you register explicitly — there is no discovery:

```text
C:\Users\you\Stock\TaskBoard.md     -> project "stock"
C:\Users\you\Website\TaskBoard.md   -> project "website"
```

The registry is a small JSON file:

```json
{"projects":[
  {"id":"stock","directory":"C:\\Users\\you\\Stock"},
  {"id":"website","directory":"C:\\Users\\you\\Website"}
]}
```

The `id` is a unique slug of the folder basename (lowercase letters, digits,
and dashes; `-2`, `-3`, … on collisions, stable once registered). The board
title and task counts are read from `TaskBoard.md` at request time, falling
back to the folder basename.

Use the page's add-project control to register another folder, or run
`taskboard add-project <dir> --projects-file <projects.json>` (with an optional
`--name`). `taskboard init` only creates a board file; it does not register the
folder.

### Commands

| Command | Description |
| --- | --- |
| `taskboard serve [project-dir] [--port 8787] [--host 127.0.0.1] [--project <id>] [--projects-file <file>] [--open]` | Start the web board |
| `taskboard mcp [project-dir] [--project <id>] [--projects-file <file>]` | Run the MCP server on stdio |
| `taskboard-mcp [project-dir] [--project <id>] [--projects-file <file>]` | MCP-only entry point (for client configs) |
| `taskboard init [dir] [--title "Name"]` | Create `TaskBoard.md` if missing; does not register the folder |
| `taskboard list [project-dir] [--projects-file <file>] [--json]` | List projects and counts |
| `taskboard add-project <dir> [--name <name>] [--projects-file <file>]` | Register a folder (creates the folder and board if missing) |
| `taskboard remove-project <project> [--projects-file <file>]` | Unregister by id, name, or folder path; never deletes `TaskBoard.md` |

Environment variables: `TASKBOARD_PROJECTS_FILE` points at the registry file,
`TASKBOARD_PROJECT` sets the default project id for MCP calls, and
`TASKBOARD_NUMBERING_FILE` overrides the shared task-id counter described
below. Without a `--projects-file`, `serve`, `mcp`, and `list` treat the
positional folder (default: the current directory) as a single in-memory
project; `add-project` and `remove-project` need the registry file, as a flag
or the environment variable.

## MCP server

The MCP server is offered over **Streamable HTTP** at
`http://127.0.0.1:3478/mcp`, on the same service that serves the page. The
Library plugin's `.mcp.json` registers that URL; the service must be running,
which it is while Magpie runs the page plugin, or when the standalone board is
running:

```sh
node dist/taskboard.mjs serve --projects-file /path/to/projects.json --port 8787
# MCP at http://127.0.0.1:8787/mcp
```

A client configuration is just the URL:

```json
{
  "mcpServers": {
    "taskboard": {
      "type": "http",
      "url": "http://127.0.0.1:3478/mcp"
    }
  }
}
```

The endpoint takes one JSON-RPC message per POST (notifications are answered
with 202) and replies with JSON. It listens on loopback only and refuses
requests that carry a browser `Origin`.

The stdio transport remains available for clients that need a command:
`taskboard-mcp` / `dist/mcp.mjs` with a project directory or a
`--projects-file <path>`. A single directory serves that one project; a
registry file exposes every registered project to the tools.

### Tools

Every task tool accepts an optional `project` argument: a project id from
`list_projects`, an exact project name (case-insensitive), a registered
folder, or a `TaskBoard.md` path. Without it, the server uses `--project`,
then the only registered project; with several registered projects it returns
an error asking for one.

| Tool | Purpose |
| --- | --- |
| `list_projects` | List projects and their task counts (`confirm`, `todo`, `in-progress`, `acceptance`, `total`) |
| `get_board` | Read one board grouped into the four columns (`confirm`, `todo`, `in-progress`, `acceptance`), including comments |
| `create_project` | Register a folder (`directory` required, absolute; `name` optional; creates the folder and board if missing) |
| `create_task` | Add a task (`title`, `description`, `priority`); every new task starts in To Do (never in 待验收), and there is no `status` argument |
| `update_task` | Edit an existing task's title, description, or priority; there is no `status` argument |
| `add_comment` | Append a comment to a task (allowed in any column, including 待确认 and 待验收) |
| `delete_task` | Delete a task and its comments, in any column; managed screenshots are removed only when this was their last reference. Use only when the user explicitly asks to delete a task; distinct from `complete_task`, which deletes delivered work only after the user accepts it in 待验收 |
| `start_task` | Start work: To Do → In Progress (a no-op when already In Progress); rejected in 待确认 (the error points at `confirm_task`; it no longer takes `userConfirmed`) and in 待验收 |
| `request_confirmation` | Ask the human to decide: To Do/In Progress → 待确认; `question` is required and recorded as a comment; never for finished work (use `submit_task`); rejected in 待验收 |
| `confirm_task` | Apply the user's confirmation: 待确认 → To Do, only after the user actually answered the pending question (`userConfirmed: true` required, set only then); the optional `comment` records their answer; only applies to a task in 待确认, rejected in 待验收 |
| `submit_task` | Deliver finished work: In Progress → 待验收 (`acceptance`); the task, its comments and screenshots are kept, `summary` is optional and only echoed in the result, and calling it again in 待验收 changes nothing; rejected from To Do (start it first) and from 待确认 (confirm it with `confirm_task`, then start it) |
| `reject_task` | Send delivered work back for fixes: 待验收 → In Progress (`in-progress`) when the user rejects the delivered work or asks to send it back; `comment` is required, recorded as a task comment in the same write, and the task is kept (not deleted); rejected in 待办, 待确认 and 进行中; has no `userConfirmed` argument; after rework, `submit_task` delivers it again |
| `complete_task` | Complete a task the user has accepted in 待验收: deletes the task and its comments and returns `{ deleted: true, task }`; requires `userConfirmed: true`, set only after the user explicitly accepts the delivered work (never assumed); managed screenshots are removed only when this was their last reference; rejected in To Do, 待确认 and In Progress, and when confirmation is missing or false |

The columns are `confirm` (待确认, the first column: a blocking gate that needs
a human decision before work can continue), `todo` (待办), `in-progress`
(进行中), and `acceptance` (待验收, Awaiting Acceptance, the last column:
delivered work kept for the user to accept or return for more work).
**Agents do not write those values.** The MCP surface is a state machine:
agents say what they intend and the program performs the transition.
`move_task` no longer exists, `create_task`/`update_task` take no `status`, and
`delete_comment` is not an agent tool: agents append comments, the user removes
them on the board. MCP clients that used `complete_task` to deliver work must
call `submit_task` instead; `complete_task` is now the user's acceptance
sign-off and requires `userConfirmed: true`.

| You want | Call | Result |
| --- | --- | --- |
| begin work | `start_task` | 待办 → 进行中 (no-op if already there; rejected in 待确认 and 待验收) |
| apply the user's confirmation | `confirm_task` with `userConfirmed: true` | 待确认 → 待办; the optional `comment` records the user's answer |
| ask for a decision | `request_confirmation` with `question` | 待办/进行中 → 待确认, the question recorded as a comment |
| finish delivered work | `submit_task` | 进行中 → 待验收 (no-op if already in 待验收; task, comments and screenshots kept) |
| reject delivered work | `reject_task` with `comment` | 待验收 → 进行中 (comment required and recorded on the task; the task is kept; after rework, deliver it again with `submit_task`) |
| complete accepted work | `complete_task` with `userConfirmed: true` | 待验收 → removed (returns `{ deleted: true, task }`; only after the user explicitly accepts) |

`confirm` is never a "done, please review/sign off" state: finished work never
enters 待确认; it is delivered with `submit_task` into 待验收, where the
task, its comments and its screenshots are kept. Waiting in 待确认 does not
lock the task: while it waits, its comments can be read and added, and its
title/description/priority can be edited (the agent may need to analyse the
comments). Only the user's confirmation lets it leave, via `confirm_task` with
`userConfirmed: true`; the task returns to 待办, and `start_task` enters work
again. `start_task` no longer takes `userConfirmed`: a 待确认 task is rejected
with an error pointing at `confirm_task`, and a legacy `userConfirmed` argument
returns a migration error.

待验收 is the end of the agent's part for delivery: calling `submit_task` again
on a task already there changes nothing, while `start_task`,
`request_confirmation` and `confirm_task` are rejected. A task leaves 待验收
only when the user accepts it or rejects it for fixes. Once the user accepts
the delivered work, call `complete_task` with `userConfirmed: true`; never
assume acceptance. A missing or false `userConfirmed` is rejected.
`complete_task` deletes the task and its comments and returns
`{ "deleted": true, "task": ... }`; managed screenshots are removed only when
this was their last reference. It is rejected for tasks in 待办, 待确认 or
进行中. When the user rejects the delivered work or asks to send it back, call
`reject_task` with a required non-empty `comment`: it moves the task from
待验收 to 进行中, records the comment on the task in the same write, and keeps
the task (it is never deleted); `reject_task` has no `userConfirmed` argument
and is rejected in 待办, 待确认 and 进行中. After rework, call `submit_task`
again to deliver it to 待验收. On the web board a task can enter 待验收 only
from 进行中, and new tasks cannot be created in that column; a task in 待验收
can only leave acceptance through 打回, which requires a comment and moves it
to 进行中, while manual drag or edit out of acceptance is blocked. `delete_task`
removes a task only when the user explicitly asks to delete it, independent of
acceptance; delivered work is never deleted by `submit_task`.

For example: `request_confirmation` with
`{"project":"stock","taskId":"202612230001","question":"Which date should we launch on?"}`,
then after the user answers, `confirm_task` with
`{"taskId":"202612230001","userConfirmed":true,"comment":"Launch on the 20th"}`,
then `start_task` with `{"taskId":"202612230001"}` to resume work, and when the
work is delivered, `submit_task` with
`{"taskId":"202612230001","summary":"Shipped the launch post"}`, which moves
the task to 待验收 and returns `{ "deleted": false, "task": ..., "summary":
"Shipped the launch post" }`. If the user rejects the delivered work,
`reject_task` with `{"taskId":"202612230001","comment":"Add the rollback
notes"}` records the comment on the task and moves it back to 进行中; after
fixing it, call `submit_task` again to deliver it to 待验收 once more. After
the user accepts the delivered work, `complete_task` with
`{"taskId":"202612230001","userConfirmed":true}` deletes the task and returns
`{ "deleted": true, "task": ... }`.

Invalid input and missing tasks come back as MCP tool results with
`isError: true`, not as protocol errors, so an agent can read and correct them.

## Markdown format

```markdown
# Launch Plan

Optional intro notes stay above the first column.

## Awaiting Confirmation

### Confirm the launch date
- id: `202612230001`
- priority: high
- created: 2026-12-08T05:36:07.859Z
- updated: 2026-12-08T05:36:07.859Z

Waiting on a human decision before work can continue.

## To Do

### Write the launch post
- id: `202612230002`
- priority: high
- created: 2026-12-08T05:37:26.785Z
- updated: 2026-12-08T05:37:26.785Z

Short post for the changelog.

#### Comments

- **2026-12-08T05:36:07.863Z** — Draft is in the shared drive.
  A second line is indented by two spaces.

## In Progress

## Awaiting Acceptance

```

Column headings are authoritative: `## Awaiting Confirmation`, `## To Do`,
`## In Progress`, and `## Awaiting Acceptance` (aliases such as `Confirm`,
`Needs confirmation`, `Todo`, `Doing`, `WIP`, `待确认`, and `待验收` are
accepted). New tasks default to To Do.

Before you start using 待验收, update every service and client that writes the
same board (the page plugin, the standalone server, and MCP clients): older
versions drop `##` headings they do not recognize, so an older writer would
drop the Awaiting Acceptance column when it rewrites the file.
`priority` is optional. Unknown metadata lines such as
`- estimate: 2d` are preserved.

Task ids are twelve digits: the Beijing date (`YYYYMMDD`) followed by a
four-digit daily serial, for example `202612230001`. The serial is shared by
every project of the same user on this machine and is persisted outside the
boards (`magpie-task-board/numbering.json` in Magpie's config, or
`~/.config/magpie/magpie-task-board/numbering.json` for the standalone CLI;
set `TASKBOARD_NUMBERING_FILE` to override it). It is issued under a lock,
so the page, the standalone board, HTTP MCP, stdio MCP, and the CLI never hand
out the same number; deleting a task, emptying a board, or restarting a service
does not reuse one. At 9999 ids in a Beijing day new tasks are refused until
the next day. A day that starts before the stored one (a clock moved backwards)
or a damaged counter file is an error, never a silent restart at 0001.

Boards written by older versions keep their `TASK-n` ids, which stay valid and
are read and written unchanged; new and legacy ids coexist on one board. A
board without any id line still has its tasks numbered `TASK-n` on the next
write.

A legacy `## Done` / `## Completed` section is not a column: the one-time board
migration (at service start and when a project is added) deletes that section
and its tasks, then rewrites the file with the four columns.

Comments are list items under `#### Comments`, with an ISO timestamp in bold
after the dash. The board UI and MCP server write this canonical form; files
you edit by hand are parsed leniently and normalized on the next write.

Descriptions and comments also render `![alt](src)` images in preview.
`https://` and `http://` sources load directly from that host, and a relative
source such as `![alt](images/shot.png)` reads a file below the task's project
folder through the authenticated board API. PNG, JPEG, GIF, WebP and SVG are
served with their sniffed type; absolute paths, `..` escapes, symlinks leaving
the project and non-image files are rejected.

## HTTP API

The UI is served by the same Node process and uses this JSON API:

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/projects` | Registered projects (empty on a fresh install) |
| `POST` | `/api/projects/add` | `{ directory, name? }` register a folder |
| `POST` | `/api/projects/remove` | `{ project }` unregister a folder (keeps `TaskBoard.md`) |
| `GET` | `/api/board?project=<id>` | Board grouped into columns (`all=1` merges every project) |
| `GET` | `/api/projects/image?project=<id>&path=<relative>` | Project image bytes (PNG/JPEG/GIF/WebP/SVG), token-protected |
| `POST` | `/api/tasks?project=<id>` | Create a task |
| `PATCH` | `/api/tasks/:taskId?project=<id>` | Update a task |
| `DELETE` | `/api/tasks/:taskId?project=<id>` | Delete a task |
| `POST` | `/api/tasks/:taskId/move?project=<id>` | `{ status, position? }` |
| `POST` | `/api/tasks/:taskId/reject?project=<id>` | `{ comment }` move a 待验收 task back to 进行中; requires a non-empty comment recorded on the task |
| `POST` | `/api/tasks/:taskId/comments?project=<id>` | `{ body }` |
| `DELETE` | `/api/tasks/:taskId/comments/:commentId?project=<id>` | Delete a comment |
| `GET` | `/api/health` | Liveness check |

This API is the human surface: the web board can move and edit tasks between
columns (a task can enter 待验收 only from 进行中, and new tasks cannot be
created there), because the human is the authority. A task in 待验收 can only
leave acceptance through the 打回 action (`POST /api/tasks/:taskId/reject`),
which requires a comment and moves it to 进行中; manual drag or edit out of
acceptance is blocked. The intent tools above are the agent surface on top of
the same store.

The UI server binds to `127.0.0.1` by default. It is a local single-user tool;
there is no authentication, so do not expose it to an untrusted network.

## Development

```sh
bun test        # parser, numbering, store, projects, MCP stdio, HTTP API
bun run typecheck
bun run build   # regenerate dist/mcp.mjs and dist/taskboard.mjs
```

`dist/` is committed because Magpie installs plugins from repository files
without an install or build step.

Source layout:

```text
src/core/       Task types, Markdown parser/writer, file store, project registry, service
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
- Fixed four-column workflow.
- `#### Comments` and `##` column headings are reserved; put other section
  headings in the intro or task descriptions.
- Magpie's sync carries the plugin record and MCP entry, not the boards; boards
  travel with each project's Git repository or folder sync.
- The HTTP MCP endpoint lives inside the board service, so it is available
  while Magpie runs the page plugin (or `taskboard serve` runs). The optional
  stdio entry needs `node` on the agent's `PATH`.

## License

MIT

The page bundles [Inter](https://rsms.me/inter/) for Latin and
[Noto Sans SC](https://fonts.google.com/noto/specimen/Noto+Sans+SC)
(思源黑体, a GBK subset) for Chinese, both under the SIL Open Font License
1.1. Their license texts ship at `src/server/public/fonts/LICENSE.txt` and
`src/server/public/fonts/LICENSE-NotoSansSC.txt`.
