# magpie-plugin-editroom

Adds Editroom — the video editor on your Mac (`/Applications/Editroom.app`,
`com.wonderassembly.Editroom`) — to magpie's **Library › MCP**, so every agent
magpie configures gets its tools:
`editroom__get_project`, `editroom__list_media`, `editroom__look_at_media`,
`editroom__auto_edit`, `editroom__export_video`, and the rest of the 44 the app
serves.

Install it and the agent-side prompt Editroom normally asks each tool to be
given by hand goes away: the editor joins the same Library that already carries
Chrome DevTools and Context7, and magpie hands it out from there.

```bash
magpie plugin add @mizuka-wu/magpie-plugin-editroom
```

(or on the Plugins page, search `editroom` and install it there; a package from
your own repository is not in the Discover sections, but the search finds it by
name, summary or publisher). Working from a checkout instead of npm, point at the
folder and nothing is installed:

```bash
magpie plugin add ~/Projects/magpie-plugin-editroom
```

## What it does

One thing, on each magpie start: if `library.json` has no `editroom` entry, ask
magpie for it with the tool's own command,

```
magpie library mcp add editroom /Applications/Editroom.app/Contents/MacOS/Editroom --mcp agents=codex,hermes,omp,zed call-timeout=300 --local
```

and stop. magpie then writes that entry into every agent it configures, and the
tools appear as `editroom__<tool>`.

* **Never overwritten.** An entry already there is reported and left alone —
  restarting magpie does not undo an address or an agent list you changed in the
  Library.
* **The agents are read from your Library** — the ones your other MCP servers
  already go to — unless you set `agents=`. Agents without room for MCP servers
  (OhMyGame's plugin names none) are dropped after magpie says so, and magpie is
  asked once more.
* **`local: true`**, so a Mac-only path is never carried to another computer by
  Backup.
* **Nothing is launched.** Editroom opens the first time an agent calls one of
  its tools, which is the app's own behaviour; the plugin only reads whether
  port 47920 is awake to say whether the editor is up right now.

## After it adds one

Nothing to restart. magpie reloads the Library as its file changes: here the
entry landed at 17:54:29 and the hub's own record was rewritten at 17:54:31, and
its tool list has carried the 44 `editroom__*` tools ever since. Check the entry
with `magpie library mcp show editroom`, and the hub with a new session's
`find_tools`. A Library window opened before the entry landed is the one thing
that can still show a list without Editroom in it — close that tab and open it
again; the entry is not what is missing.

## Options

| | default | meaning |
|---|---|---|
| `ensure` | `true` | `false` keeps the plugin silent and changes nothing |
| `agents` | *(from the Library)* | who gets Editroom: `codex,omp,zed` |
| `transport` | `stdio` | `http` registers `http://127.0.0.1:<port>/mcp` instead — reachable only while Editroom is open, so `stdio` (the app's own binary, which opens the app when needed) is the default |
| `app` | `/Applications/Editroom.app` | where the app lives, if not there |
| `port` | `47920` | Editroom's MCP port, for the http address and for the reachability line |
| `callTimeout` | `300` | seconds magpie waits for one call — `auto_edit`, `render_preview` and `export_video` are minutes, not seconds; `0` means magpie's own limit |

```bash
magpie plugin add editroom transport=http callTimeout=0
```

Options are read once, when magpie starts. Restart it after changing
`plugins.json`.

## Two paths, deliberately

The plugin writes magpie's Library. An agent using the tools goes through
magpie's hub, which is what puts Editroom's own result content — frames as
pictures, transcripts as text — in front of the model unchanged, and lets magpie
apply its own call timeout instead of a proxy's. There is no second MCP server
here on purpose.

## Development

```bash
npm test
npm run icon    # re-inline assets/editroom.svg into package.json's magpie.icon
```

`lib/registry.mjs` (what to ask magpie for) and `lib/ensure.mjs` (whether to ask
at all) are pure; `index.mjs` is only the process around them.
