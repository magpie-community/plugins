# magpie-orca-official-usage

Magpie **page plugin** that ingests **Orca official-subscription** per-request token counts into your local Magpie via [`POST /v1/magpie/usage/requests`](https://usemagpie.ai/docs/integrate) (provider **`orca-official`**).

## How data is collected (v0.3.0)

**Default:** the plugin **scans Cursor CLI session logs** under `%TEMP%\cursor-agent-logs-*\session-*.log` for `agent_cli.turn.outcome` lines (real `input_tokens` / `output_tokens` from `cursor-agent -p` and similar). Incremental offsets are stored next to the ledger as `<ledgerPath>.cursor-log-state.json`.

**Optional legacy:** Cursor **`hooks.stop`** (or `afterAgentResponse` on older builds) via `reporter/hook_to_ledger.mjs` — see [docs/cursor-hook-setup.md](docs/cursor-hook-setup.md). On current Orca/Cursor runtimes, **`afterAgentResponse` and `stop` do not fire in ACP mode** (`cursor-agent acp`, used by Orca chat and Orca cursor workers), and **`stop` does not fire in `-p` headless** either. Hooks are a fallback only when they actually run on your machine.

**ACP per-request tokens** are not available non-invasively locally; do **not** treat `store.db` context estimates or empty `GetFilteredUsageEvents` as ledger data. Use the plugin **quota overview** (`GET /api/quota`) for account-wide Cursor usage.

## Privacy

- Only **token metadata** (counts, model, timings, request ids) — no prompts, completions, secrets, or hook tokens.
- Sync targets **localhost Magpie** by default (`127.0.0.1:3425`).
- Quota fetch uses your local Cursor login (in-memory only); tokens are never logged or written by this plugin.

## Requirements

- Magpie **≥ 0.1.1220**
- Node **≥ 22**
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
| `syncIntervalSec` | `30` | Background scan + sync interval (min 10s) |
| `providerLabel` | `orca-official` | Magpie `provider` field |

Environment: `ORCA_MAGPIE_LEDGER`, `ORCA_MAGPIE_GATEWAY`, `MAGPIE_GATEWAY_KEY` / `MAGPIE_API_KEY`, `CURSOR_AGENT_LOG_DIRS` (extra log dirs, `;` or `,` separated), `CURSOR_CONFIG_DIR` (for `store.db` model lookup).

## HTTP API (local UI)

| Route | Method | Purpose |
|-------|--------|---------|
| `/api/status` | GET | Ledger, last scan, last sync, cached quota |
| `/api/usage` | GET | Ledger rows for UI |
| `/api/sync` | POST | Scan logs then push to Magpie |
| `/api/scan` | POST | Scan logs only |
| `/api/quota` | GET | Cursor account period usage (not per-request ledger) |

## Ledger schema

[docs/ledger-schema.md](docs/ledger-schema.md). Log-scanner rows use `source: cursor-log`, `rid: cursor-turn-<request_id>`.

## Development

```bash
cd <repo>
npm test
npm run check:syntax
```

Clone example:

```bash
git clone https://github.com/zhoukq-hub/magpie-orca-official-usage
cd magpie-orca-official-usage
npm test
```

## License

MIT