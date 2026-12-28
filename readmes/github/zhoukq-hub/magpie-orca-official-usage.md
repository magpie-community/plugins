# magpie-orca-official-usage

Magpie **page plugin** that ingests **Orca official-subscription** request token counts into your local Magpie via [`POST /v1/magpie/usage/requests`](https://usemagpie.ai/docs/integrate) (provider **`orca-official`**).

## Not automatic yet

Installing the Magpie plugin **alone does not** record Cursor/Orca usage. You must:

1. **Wire a hook reporter** on Cursor **`hooks.stop`** (not `afterAgentResponse` on current runtime) so completed turns append token lines to the JSONL ledger ([docs/cursor-hook-setup.md](docs/cursor-hook-setup.md)).
2. **Install and enable** this Magpie page plugin so the ledger syncs into Magpie.

Until step 1 is done, the ledger stays empty. **Supported reporter today:** Cursor **`stop`** with `status: completed` (Orca Cursor runtime 2026.12.02). Use a stable clone path such as `C:\Tools\magpie-orca-official-usage`, not a Magpie plugin cache folder that changes on reinstall. Optional `afterAgentResponse` adapter remains for compatibility.

## Privacy

- The plugin and reporter only handle **token metadata** (counts, model, agent, timestamps, request ids).
- **No** prompts, completions, secrets, or hook tokens are read from the ledger or uploaded.
- Sync talks to **localhost Magpie** only (`127.0.0.1:3425` by default).

## Requirements

- Magpie **≥ 0.1.1220** (ingest route)
- Node **≥ 22** (plugin host)
- Python **3.8+** (optional, for `reporter/append_ledger.py`)

## Install (Magpie)

```text
magpie plugin add github:zhoukq-hub/magpie-orca-official-usage
magpie plugin on @zhoukq-hub/magpie-orca-official-usage
```

Open **Orca Official Usage** in the Magpie plugins sidebar.

### Options

| Option | Default | Meaning |
|--------|---------|---------|
| `port` | `3468` | Local page service port |
| `ledgerPath` | `%LOCALAPPDATA%/orca/magpie-official-usage.jsonl` | JSONL ledger |
| `gateway` | auto | Magpie gateway URL |
| `syncIntervalSec` | `30` | Background sync interval |
| `providerLabel` | `orca-official` | Magpie `provider` field |

Environment overrides: `ORCA_MAGPIE_LEDGER`, `ORCA_MAGPIE_GATEWAY`, `MAGPIE_GATEWAY_KEY` / `MAGPIE_API_KEY` (Bearer for non-loopback ingest).

## Ledger + hook pipeline

1. **Cursor:** add `reporter/hook_to_ledger.mjs` (or `cursor-stop-ledger.cmd`) under **`hooks.stop`** in `~/.cursor/hooks.json` ([docs/cursor-hook-setup.md](docs/cursor-hook-setup.md)).
2. Ledger default: `%LOCALAPPDATA%\orca\magpie-official-usage.jsonl` — schema in [docs/ledger-schema.md](docs/ledger-schema.md).
3. Magpie plugin syncs new lines to localhost Magpie; rows show as **reported** usage.

Manual/test append: `reporter/append_ledger.py` or `echo '{...}' | node reporter/hook_to_ledger.mjs`.

Example test line:

```bash
echo '{"rid":"orca-cursor-test-1","t":"2026-12-28T04:00:00Z","agent":"cursor","model":"composer-2.5","in":100,"out":50,"cache_read":200,"source":"manual"}' | python reporter/append_ledger.py
```

## Limitations

| Topic | Detail |
|-------|--------|
| Hook wiring | Orca-managed `hooks.json` must be edited (or chained); Orca updates may overwrite — re-merge reporter entries. |
| Other agents | Only Cursor `afterAgentResponse` is adapted; Codex hook stdin for turn tokens not verified here. |
| Official vs gateway | Traffic already routed through **Magpie** is counted by Magpie natively; this plugin is for **Orca official / direct-vendor** calls Magpie did not see. |
| Cursor / Composer | Same ledger format; agent label `cursor` is recommended. |
| Quotas | Ingested reported rows do not consume gateway key limits (Magpie #1874), but they are not Orca billing UI—they mirror what you write to the ledger. |
| Double counting | Do not report requests that already went through Magpie gateway (check routing logs). |

## Development

```bash
npm test
node lib/server.mjs  # optional manual run via startServer import
```

## License

MIT