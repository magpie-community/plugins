# magpie-context-window

[English](README.md) · [简体中文](README.zh-CN.md)

**Real-time context window gauge & token curve for Magpie (`yetone/magpie`)**, combining **zero-middleware** live Magpie gateway billing tail-scanning (`usage.jsonl`) with **Antigravity local session 30-step monitoring** (`transcript.jsonl` / `transcript_full.jsonl`) and an **optional Windows always-on-top floating capsule HUD**.

---

## Features

- **Zero-Middleware, Read-Only Architecture**
  - **Magpie Gateway Live (`lib/gateway-usage.mjs`)**: Incrementally tail-reads the last `512 KB` of `~/.config/magpie/usage.jsonl` with zero `magpie.middleware` or gateway hooks—never modifies request payloads or disrupts prompt prefix caching.
  - **Antigravity Local Sessions (`lib/antigravity.mjs`)**: Scans `brain/<convId>/.system_generated/logs/transcript_full.jsonl` and `logs/transcript.jsonl` using head (`16 KB` title) + tail (`512 KB` steps) chunked I/O, tracking `PLANNER_RESPONSE` & `CHECKPOINT` compaction events, plus optional Hook `active_state.json` tracking.
  - **Per-Row Independent Model Limits**: Every gateway request row resolves its own model context window limit (`128K` / `200K` / `256K` / `400K` / `1M`) and computes its independent `usageRatio`.

- **5-Language Sandboxed Magpie Page (`page/` + `web/`)**
  - Supports **`en`**, **`zh`**, **`zh-TW`**, **`ja`**, and **`de`**, automatically syncing `lang`, `theme` (`dark`/`light`), CSS design `tokens`, and `visibility` pause/resume via Magpie's `postMessage` bridge (`_magpie/bridge.js`).
  - Uses **relative asset and API paths** (`style.css`, `i18n.js`, `app.js`, `api/overview`, `api/hud`) for seamless compatibility with both local window mode (`127.0.0.1:<port>`) and remote `magpie web` reverse proxy subpaths (`/_magpie/plugin/<token>/_magpie/service/`).
  - **Comfort-Line Alert & `/compact` Helper**: Alerts when Antigravity context usage exceeds `comfort_tokens` (default `300,000`) and includes a 3-tier sandboxed clipboard copy helper (`navigator.clipboard.writeText` → `execCommand("copy")` → selectable fallback input).
  - **Resilient Frontend State**: Slow-poll request coalescing (prevents starvation on slow I/O while aborting stale requests when switching sessions or limits), full metric/chart/alert clearing when switching to empty new sessions, HUD toggle in-flight locking, and clear distinction between HUD query failure vs. confirmed stop.

- **Security Perimeter (`lib/server.mjs`)**
  - Loopback-only HTTP server (`127.0.0.1`) validating `Host` and `Origin` (permits missing `Origin`, sandbox `"null"` iframe origin, and loopback proxy ports; rejects external domains, backslashes, userinfo, and subpaths).
  - Per-process random `X-CW-Token` (`timingSafeEqual`) injected via `<meta name="cw-token">` into HTML (with no `Access-Control-Allow-Origin` on HTML).
  - Strict Content Security Policy: `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'`.
  - Windows Junction / symlink traversal protection across Antigravity `brain` directories and `activeTranscriptPath`.

- **Optional Windows Always-On-Top Capsule HUD (`hud/context_hud.pyw`)**
  - Zero third-party Python dependencies (standard library + `tkinter` + 64-bit Win32 API via `ctypes`, launched with `pythonw -B` / `PYTHONDONTWRITEBYTECODE=1`).
  - Controlled on-demand from the dashboard HUD toggle (`lib/hud.mjs` using `~/.config/magpie/context-window/hud.pid` and `process.kill(pid, 0)`; auto-hidden on non-Windows platforms).
  - Distinguishes transient file-sharing read conflicts (preserves previous display and retries on next tick without caching error signatures) from confirmed empty snapshots, skips malformed non-numeric records, and clamps positions across multi-monitor negative work areas (`hud_pos.json`).

---

## Ecosystem Comparison

| Dimension | `magpie-context-window` (This Plugin) | `magpie-context` (`zrtzrt/magpie-context`) | `@magpie-community/page-harnessweight` |
|---|---|---|---|
| **Primary Positioning** | Real-time context-window **gauge**, cache-hit monitor & 30-step compaction curve | Offline/background-synced **message payload & 7-category context breakdown** inspector | Cross-agent **gateway harness efficiency & tool-definition weight** comparator |
| **Data Collection** | **Zero middleware / zero hooks**; read-only tail-scan of `usage.jsonl` + chunked Antigravity `transcript*.jsonl` | Detached CLI `watch`/`sync` generator parsing DSH (`.v4.jsonl.zstd`), Antigravity & Codex logs | Read-only **gateway hook** (`harnessweight.hooks.mjs`) + `usage.jsonl` |
| **Granularity** | Live per-request gateway rows (independent model limits) & per-session Antigravity 30-step curve | Turn-by-turn full message tree, 7 stacked categories (System/Tools/History/Results), >15K bloat markers | Agent-grouped aggregate harness overhead & serialized tool-definition token estimates (`bytes / 3.5`) |
| **Compaction & Workflow** | Comfort-line alert, `CHECKPOINT` markers & sandbox-safe `/compact` copy helper | Deep post-hoc prompt bloat diagnosis across DSH/Antigravity/Codex | Comparing agent framework overhead efficiency |
| **Desktop HUD** | **Optional Windows always-on-top capsule HUD** (`hud/context_hud.pyw`) | None | None |

In short:
- Choose **`magpie-context`** when you want to inspect *what messages and tool payloads* are inside DSH, Antigravity, or Codex turns.
- Choose **`@magpie-community/page-harnessweight`** when you want to compare *which coding agent harness* carries lighter system/tool-definition overhead.
- Choose **`magpie-context-window`** when you want an **instant, zero-hook live context-window meter**, Antigravity 30-step curve + `/compact` alert, and an optional Windows floating HUD.

---

## Installation

### Install via Magpie CLI

```bash
# From Magpie Community registry
magpie plugin add @magpie-community/page-context-window

# Or from standalone GitHub repository
magpie plugin add github:tianshan233/magpie-context-window
```

### Plugin Manifest (`package.json`)

The plugin declares OpenCode v1 server entry (`main: "index.mjs"` exporting `{ id, server }`) and Magpie Page metadata (`magpie.page`):

- **Entry page**: `page/index.html` (sandboxed iframe bootstrapper via `_magpie/bridge.js`)
- **Service port**: `3489` (configurable via `magpie.options.port`)
- **Permissions**: `[]` (no gateway middleware or host filesystem mutation required)

---

## Configuration

### Magpie Plugin Options (`config.json` / `magpie plugin options`)

```bash
# View current options
magpie plugin options magpie-context-window

# Customize port, warning ratio, or comfort-line threshold
magpie plugin options magpie-context-window '{"port": 3489, "warn_ratio": 0.75, "comfort_tokens": 300000}'
```

Default `config.json`:

```json
{
  "warn_ratio": 0.75,
  "comfort_tokens": 300000,
  "model_limits": {
    "claude-sonnet-4-5-1m": 1000000,
    "claude-opus-4-1m": 1000000,
    "claude": 200000,
    "gpt-5": 400000,
    "gpt-4.1": 1000000,
    "gpt-4o": 128000,
    "o3": 200000,
    "o4": 200000,
    "codex": 400000,
    "gemini": 1000000,
    "deepseek": 128000,
    "glm-4": 128000,
    "glm-5": 200000,
    "glm": 200000,
    "kimi": 256000,
    "qwen": 256000,
    "default": 200000
  }
}
```

### Environment Variables

| Variable | Default | Description |
|---|---|---|
| `MAGPIE_CONFIG_DIR` | `~/.config/magpie` | Directory containing Magpie's `usage.jsonl` |
| `MAGPIE_CONTEXT_STATE_DIR` | `<MAGPIE_CONFIG_DIR>/context-window` | State directory for `hud.pid` and `hud_pos.json` |
| `ANTIGRAVITY_APP_DATA_DIR` | `~/.gemini/antigravity` | Antigravity base directory |
| `ANTIGRAVITY_BRAIN_DIR` | `<ANTIGRAVITY_APP_DATA_DIR>/brain` | Antigravity session `brain` directory |
| `ANTIGRAVITY_ACTIVE_STATE` | `<ANTIGRAVITY_APP_DATA_DIR>/plugin_data/context-window/active_state.json` | Optional Hook active session state JSON |
| `PORT` | `3489` | Listening port when running `--standalone` |

---

## Testing & Development

```bash
# Run full unit + E2E test suite (with bytecode disabled)
PYTHONDONTWRITEBYTECODE=1 bun test

# Run standalone HTTP dashboard server on http://127.0.0.1:3489
bun run start

# Run Windows/Python HUD headless data & path self-test
python -B hud/context_hud.pyw --self-test
```

On Windows PowerShell:

```powershell
$env:PYTHONDONTWRITEBYTECODE = "1"
bun test
python -B hud/context_hud.pyw --self-test
```

---

## License

[MIT](LICENSE) © 2026 Tianshan
