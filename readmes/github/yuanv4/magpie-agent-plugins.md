# magpie-agent-plugins

Unified **Agent Plugins** (`agent-plugins.org` 1.0.0) manager for [Magpie](https://usemagpie.ai).

Keep tightly coupled **Skills + MCP servers** packaged as a single Agent Plugin and manage installation, cross-host version drift detection, validated atomic upgrades, and scheduled auto-updates across **Antigravity (`agy`)** and **Codex CLI** from one Magpie sidebar page.

---

## Why

When a plugin bundles Skills that depend on a matching MCP server contract (such as [`altair-mode`](https://github.com/yuanv4/altair-mode)), splitting skills and MCP into separate update channels leads to version skew. At the same time, Agent Plugin hosts currently update independently (for example, `agy plugin` has no built-in auto-update).

`magpie-agent-plugins` solves this without breaking plugin atomicity:

- **One source of truth per plugin**: Register a GitHub URL (repo root or `/tree/<branch>/<subpath>`), `owner/repo[@ref]`, marketplace repo (`.agents/plugins/marketplace.json`), or local folder.
- **Cross-host drift detection**: Aggregates installed versions across Antigravity and Codex side by side and highlights version skew immediately.
- **Validated atomic upgrades with rollback**:
  - **Antigravity (`agy`)**: Stages the release in a temporary directory, runs `agy plugin validate` before touching the installed copy, backs up the current installation, performs `uninstall` + `install`, and automatically restores the backup if installation fails.
  - **Codex (`codex`)**: Uses native `codex plugin marketplace add/upgrade` and `codex plugin add/remove`.
- **Flexible per-plugin update policies**:
  - `auto` — scheduled check + automatic upgrade (default)
  - `notify` — scheduled check, highlight updates without modifying hosts
  - `pinned` — never auto-upgrade
- **Auto-discovery**: Automatically lists third-party plugins already installed on Antigravity and Codex with one-click tracking.

---

## Install in Magpie

From the Magpie CLI:

```bash
magpie plugin add github:yuanv4/magpie-agent-plugins
```

Or from a local clone:

```bash
magpie plugin add /path/to/magpie-agent-plugins
```

Open **Plugins → Agent Plugins** (`Agent 插件`) in Magpie's sidebar.

Opening the sidebar or returning to it only reads the installed plugins and their status. Existing third-party plugins appear even before you track a source. **Check for updates** inspects upstream sources and highlights available updates (**Update N**) without mutating hosts; scheduled background checks apply updates to tracked plugins with the `auto` policy when **Update by themselves** is enabled.

If Magpie still shows a blank sidebar from an older version, restart Magpie once to load the new page. After a service restart, the new sidebar reloads once if its token expires. It waits for open forms to close and pending writes to finish. If authentication still fails, use **Reload**. The sidebar never resubmits a rejected action automatically.

To keep this plugin itself automatically updated inside Magpie:

```bash
magpie plugin autoupdate magpie-agent-plugins on
```

---

## Configuration Options

Editable from Magpie's plugin options (or `magpie plugin options`):

| Option | Default | Description |
| --- | --- | --- |
| `port` | `3495` | Loopback port for the local plugin service (`127.0.0.1`) |
| `checkIntervalHours` | `6` | Background update check interval in hours (`0` disables scheduled checks) |
| `defaultPolicy` | `"auto"` | Default update policy for newly tracked plugins (`"auto"`, `"notify"`, or `"pinned"`) |

State and activity logs are stored in `<magpie-config-dir>/plugin-data/agent-plugins/state.json` (mode `0600`). This plugin never modifies Magpie's `library.json`.

---

## Security Model

- The local HTTP service binds strictly to `127.0.0.1` (never LAN-exposed).
- Every request checks the `Host` header against loopback addresses.
- The initial page contains a display snapshot and a random 256-bit `pageToken` generated at service startup. The server disallows caching and cross-origin reads of this document.
- The sandbox can read API responses with `Origin: null`. State and action requests require `X-Plugin-Token` (constant-time comparison). POST and PATCH requests require `Content-Type: application/json`. Health checks and CORS preflights are public.
- External CLI invocations (`agy`, `codex`, `git`) run with `shell: false` and validated argument arrays — no shell string interpolation.
- Only `https://` GitHub URLs and local paths are accepted for plugin sources.

---

## Development & Tests

Zero build step and zero runtime npm dependencies (runs directly on Bun):

```bash
bun test test/
```

---

## License

[MIT](LICENSE)
