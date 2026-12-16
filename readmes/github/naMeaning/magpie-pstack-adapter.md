# magpie-pstack-adapter

Run Cursor's [pstack](https://github.com/cursor/plugins/tree/main/pstack) skills in every agent
[magpie](https://usemagpie.ai) manages (Claude Code, Codex, Pi, OpenCode, Gemini CLI, Copilot CLI
and the rest), on every computer magpie syncs.

[pi-pstack-adapter](https://github.com/elderfo/pi-pstack-adapter) does this for Pi alone. It
downloads pstack, generates a wrapper for each skill, and keeps model roles in a Pi config file.
magpie already does the downloading and syncing: its Library holds skill folders, links them
into each agent, updates them from GitHub, and syncs them through WebDAV, S3 or GitHub. This
adapter adds only what magpie lacks:

| Part | What it does |
| --- | --- |
| `pstack-magpie` skill | One host mapping for every agent: Cursor's `Task`, `AskQuestion`, `subagent_type`, model slugs, rule files and paths, mapped for Claude Code, Codex, Pi, OpenCode and others. It replaces upstream `setup-pstack`'s `.mdc` rule with magpie groups. |
| Model roles as magpie groups | Each pstack role (`feature`, `judgment`, `arena-runners`, …) is a routing group `group/pstack-<role>`. Groups live in magpie's providers, so they sync to every computer and every agent sees them as a model. Thinking levels are enforced as a **ceiling** via magpie's `levels=` and the middleware. |
| Role router (gateway middleware) | Reads a delegate header (`pstack:role=<role>`, optionally `seat=<n>`) on line 1 or line 2 (right after `Read <path>/worker.md before anything else.`), routes to the role's group/seat, caps reasoning above the ceiling without ever raising lower/off requests, and explicitly rejects disabled roles/seats or out-of-range seats. |
| MCP tools | `magpie-pstack-adapter_roles`, `_role` (with per-agent dispatch hints) and `_check`, served to every agent at magpie's `/mcp/magpie/tools`. |
| `pstack-magpie` CLI | `status`, `roles`, `role`, `set`, `unset`, `import-rule` (validate + diff preview by default, `--apply` atomic with auto-rollback), `restore`, `check` (cross-platform, no `sh` required), `sync` (preserves user/unknown plugin options). |

pstack itself is not copied or changed. Its skills stay byte-for-byte as magpie fetched them.

## Install

1. **pstack skills in the library**, once on any computer (sync carries them to the others):
   in magpie, Library › Claude plugins › import `cursor/plugins` and pick `pstack`, or

   ```bash
   magpie library plugin import cursor/plugins pstack
   ```

   This also gives `poteto-agent` and `comment-sicko` as library subagents. Skills you already
   added one by one from `cursor/plugins` work too.

2. **This adapter's skill in the library**, so every agent gets the host mapping:

   ```bash
   magpie library plugin import naMeaning/magpie-pstack-adapter
   ```

3. **The magpie plugin** (the role router and MCP tools), on each computer that runs the gateway:

   ```bash
   magpie plugin add github:naMeaning/magpie-pstack-adapter
   ```

   magpie sync installs plugins added from git on your other computers too.

## Set model roles

Ask any agent to "set up pstack" (it follows `setup-pstack` with this adapter's changes), or use
the CLI in the skill folder:

```bash
S=~/.config/magpie/library/skills/pstack-magpie/scripts
node $S/pstack-magpie.mjs set general sub2api/gpt-6.2-sol thinking=high
node $S/pstack-magpie.mjs set feature sub2api/gpt-6.3-astra thinking=xhigh
node $S/pstack-magpie.mjs set arena-runners sub2api/gpt-6.3-astra,sub2-spark-claude/claude-opus-5-5,sub2spark-gemini/gemini-4-neon thinking=xhigh

# Preview migrating an existing rule file (validates all lines, shows diff, writes nothing):
node $S/pstack-magpie.mjs import-rule ~/.claude/rules/pstack-models.md
# Apply atomically (saves snapshot + auto-rolls back on mid-way failure; unchanged roles skipped):
node $S/pstack-magpie.mjs import-rule ~/.claude/rules/pstack-models.md --apply
# Roll back manually from a saved snapshot:
node $S/pstack-magpie.mjs restore <snapshot.json>

node $S/pstack-magpie.mjs status
```

`set` creates or updates `group/pstack-<role>` (`routing=order`, `levels=` capped at `thinking`)
and merges `roles`/`panels`/`thinking`/`unavailable` into the plugin options without wiping
existing switches (`enabled`, `applyThinking`, `log`, or any custom/future keys). When you edit a
`pstack-*` group in magpie's window, run `pstack-magpie sync` once.

`ui-ux` is this adapter's own role, for delegates doing UI or UX work; upstream has none.

An **unconfigured** role uses `general`, an unconfigured panel uses `judgment` then `general`, and
an unconfigured `general` inherits the model of the agent that starts the delegate. A **disabled**
group or **off** panel seat never falls back silently — the CLI, MCP tool and gateway all report
it explicitly.

## How a role reaches a subagent (and survives compaction)

```text
agent spawns a delegate
  ├─ model param (primary, survives compaction):
  │    • Pi normal role: magpie/group/pstack-feature[:level]
  │    • Pi panel seat:  magpie/<member>[:level]  (direct member, never drifts to seat 1)
  │    • Codex:          group/pstack-feature (or <member> for a seat)
  └─ brief header (companion, primary for Claude Code):
       line 1: pstack:role=feature   (or line 2 right after `Read <path>/worker.md before anything else.`)
   ▼
magpie gateway ── role router ──► checks enabled/seat range, caps reasoning at ceiling, routes
```

- **Header-only matching:** Markers inside code blocks, prose examples, or later turns are ignored.
  pi-subagents' automatic `Task: ` prefix on line 1 is accepted.
- **Ceiling semantics:** A role's thinking level is a maximum, never a floor. Lower user levels
  (e.g. `low`), disabled reasoning (`off`/`none`), and omitted levels are preserved unchanged.
- **Claude Code note:** Claude Code's `Agent` tool only accepts `opus`/`sonnet`/`haiku`/`fable` in
  its `model` field, so it relies on the brief header marker. If a long Claude Code child compacts
  its history and drops the opening brief, subsequent turns will revert to Claude Code's own model.

Turn the router off with `magpie plugin off magpie-pstack-adapter`, or set `"enabled": false` in
its options (preserved across `sync`).

## Develop

```bash
npm test                                   # unit tests, Node 18+
sb=$(mktemp -d)                            # a sandboxed magpie, as magpie's plugin docs show
m() { env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }
m plugin add ./                            # lists: gateway middleware onRequest, tools …_check, …_role, …_roles
```

`skills/pstack-magpie/scripts/skills.json` lists each pstack 0.15.51 skill's needs (delegation,
a question tool) and executables, taken from pi-pstack-adapter's compatibility registry.

## License

MIT. pstack is MIT-licensed and copyright its authors.
