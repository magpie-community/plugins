# Magpie Sentinel

[简体中文](./README.zh-CN.md) | **English**

**Magpie Sentinel** (`magpie-sentinel`) is a standalone, installable, long-running native model fingerprint monitoring plugin for [Magpie](https://github.com/yetone/magpie).

Extracted from [`@magpie-community/page-fingerprint`](https://github.com/magpie-community/plugins/tree/main/packages/fingerprint) and powered by the official [Dubias](https://github.com/Ikaleio/dubias) `lmfpd-sdk` (`0.4.0`), Magpie Sentinel preserves **100% of the original Fingerprint plugin's UI, parameters, detection logic, protocols, and tests**, while adding modular production-grade monitoring: automatic Magpie provider/account discovery, persistent backend scheduling, 13-state anomaly classification with delayed confirmation retests, overview dashboard, provider × model quality matrix, real-data historical trends, searchable & exportable SQLite records, multi-channel alerts, strict cost controls, and default-off official-API auto-switch safeguards.

---

## Key Features

### Preserved Original Fingerprint Capabilities (100% Intact)
- Interactive multi-target batch detection (`Detect`, `History`, `About` views preserved with zero removed options).
- Official Dubias `lmfpd-sdk` numeric behavioral fingerprint engine (`0.4.0`) — raw SDK scores and confidence calibrations are **never modified or fabricated**, and model identity is never judged from self-reported text.
- Full protocol compatibility: **OpenAI Chat Completions**, **OpenAI Responses**, and **Anthropic Messages** (plus auto protocol selection).
- Full parameter set: reasoning effort, service tier (`default`/`flex`/`fast`/`ultrafast`), strict mode, parallel targets & samples, deadline timeout, custom request headers with `passHeaders` hints and client identity presets, reference bank caching/update/offline verification, live SSE job progress, export sheet, demo mode, and multi-host takeover.

### Modular Sentinel Extensions (Every Feature Independently Toggleable)
1. **Automatic Magpie Discovery & Targeted Account Probing**
   - Reads configured providers, enabled models, accounts & API keys (`GET /v1/models`, `GET /v1/magpie/accounts?models=full` with fallback to `GET /v1/magpie/quotas?kept=1`), pricing metadata, native endpoints, and routing groups (`group/*`, `auto/*`).
   - Sends probes through Magpie's local gateway using `X-Magpie-Account` pinning to prevent load-balancer/fallback drift; marks unpinned multi-account routes with explicit route-uncertainty metadata.
   - Target selection: all providers, by provider, individual models, per-account probing, batch model name filter, wildcard whitelist/blacklist, ReDoS-safe regex filter, newly added model discovery, and manual refresh.
2. **Backend Persistent Scheduler (UI-Independent, Default OFF)**
   - Runs in the Bun backend service (never relies on frontend `setInterval`); continues running when the plugin tab is closed or Magpie is minimized.
   - Supports interval minutes/hours, daily `HH:MM`, weekly `day + HH:MM`, custom 5-field Cron, per-provider & per-model cycle overrides, peak/off-peak frequencies, random jitter, startup probe, immediate run, pause/resume, per-probe timeout & cancel, retries, concurrency cap, and inter-request spacing.
   - Handles OS sleep/clock-jump coalescing, network/gateway disconnect exponential backoff & recovery, and enforces single-owner locking (`.scheduler.lock`) to prevent duplicate schedulers or double billing.
   - Includes optional standalone daemon CLI (`magpie-sentinel --daemon`) and OS service templates (`launchd`, `systemd --user`, Windows Task Scheduler) for guaranteed 24/7 operation even when Magpie is quit.
3. **13-State Anomaly Engine & False-Positive Protection**
   - Strictly differentiates: `match`, `suspected_downgrade`, `suspected_cross_family`, `version_shift`, `historical_drift`, `not_in_bank`, `insufficient_evidence`, `abnormal_output`, `route_mismatch`, `api_error`, `timeout`, `insufficient_balance`, and `rate_limited`.
   - Never misclassifies API failures, timeouts, rate limits, balance exhaustion, or missing reference bank entries as model swaps.
   - Default policy: schedules a delayed confirmation retest on the first anomaly, escalates from low-cost 1-sample patrol to 3-sample deep retest, alerts only after configurable consecutive anomalies (default `2`), enforces alert cooldowns, and tracks recovery streaks + custom reference baselines.
4. **Native Magpie Monitoring Panels**
   - **Dashboard**: connected providers, monitored models, today's probes & anomalies, suspected swaps, last/next run times, estimated cost, and per-provider health strip.
   - **Quality Matrix**: Provider (rows) × Model (columns) comparison grid with color/SVG status badges, side-by-side provider comparison for the same model, and drill-down history drawer.
   - **Historical Trends**: 24h / 7d / 30d / custom date range real-data SVG charts for match rate, candidate top-1 consistency, response latency, TTFT, output tok/s, request success rate, anomaly markers, and token usage (never populated with mock data in production).
   - **Detection Records**: full audit table storing timestamp, provider, masked account ID, requested model, actual route provenance, top-5 candidates, raw scores, classification, latency, tokens, rounds, bank version, error message, and thresholds — with search, filtering, sorting, pagination, CSV export, and JSON export.
5. **Multi-Channel Notifications**
   - Magpie internal alert feed + `tui.showToast`, macOS native notifications, Windows WinRT Toast, Linux `notify-send`, Telegram Bot, Discord Webhook, and Generic Webhook (optional HMAC-SHA256 signature & Feishu/DingTalk/WeCom/Slack payloads).
   - Supports deduplication, cooldown, recovery notifications, and test notifications.
6. **Optional Official-API Auto-Switch (Default OFF)**
   - Uses **only** Magpie's official Management API (`/v1/magpie/admin/provider/off`, `/provider/on`, `/routing-groups`, `/routing-groups/update`) with an explicit user-configured Admin Gateway Key.
   - Never mutates Magpie config files directly; records pre-mutation snapshots, audit logs, periodic recovery probes, and one-click rollback.
7. **Strict Cost Controls**
   - Pre-run cost estimation, daily check/token/USD budgets, per-provider & per-model budgets, auto-pause on budget exhaustion, and low-cost patrol + deep anomaly retest mode.
   - Displays **Unknown** when pricing metadata is unavailable — never treats unknown cost as `$0`.

---

## Installation

Pre-built `dist/` and `page/` artifacts are committed to this repository so Magpie users can install directly with **zero local compilation**.

### Option 1: Install Directly from GitHub (Recommended for Magpie)
Using the Magpie CLI:
```bash
magpie plugin add github:TingYuNya/magpie-sentinel
```
Or in the Magpie desktop UI: **Settings → Plugins → Install from GitHub** and enter `TingYuNya/magpie-sentinel`.

### Option 2: Install from a Local Folder
```bash
git clone https://github.com/TingYuNya/magpie-sentinel.git
magpie plugin add /absolute/path/to/magpie-sentinel
```
*(No build step is needed because `dist/plugin.js`, `dist/cli.js`, `dist/ui/`, and `page/` are pre-built. To rebuild locally after editing source code, run `bun install --frozen-lockfile --ignore-scripts && bun run build`.)*

### Option 3: Install from npm (Once Published)
```bash
# Inside Magpie
magpie plugin add npm:magpie-sentinel

# Or standalone CLI / daemon
npm install -g magpie-sentinel
```

---

## Standalone & 24/7 Background Daemon Mode

Magpie keeps its Bun plugin host alive when you close the Sentinel tab or minimize Magpie, so scheduled probes continue automatically during normal Magpie sessions. However, per verified Magpie source (`internal/plugin/host.go`), quitting Magpie stops its plugin host process tree, and a cold restart launches page plugins lazily when opened (unless another provider plugin warms the host).

If you want guaranteed 24/7 background monitoring even when Magpie's UI is closed or cold-started, run Sentinel in standalone daemon mode — it shares the same SQLite database, config, and `.scheduler.lock` with the Magpie plugin instance so probes are never duplicated:

```bash
# Run standalone interactive server
bun dist/cli.js

# Run standalone background daemon mode
bun dist/cli.js --daemon

# Print ready-to-use OS service templates (macOS launchd / Linux systemd / Windows Task Scheduler)
bun dist/cli.js --print-daemon-templates

# Safe demo mode (zero real gateway or LLM requests)
bun dist/cli.js --demo
```

---

## Configuration & Environment Variables

| Option / Env Variable | Default | Description |
| --- | --- | --- |
| `magpie.options.port` / `MAGPIE_SENTINEL_PORT` | `3488` | Local loopback HTTP service port (`127.0.0.1`) |
| `magpie.options.autoCheckBank` | `false` | Automatically check reference bank updates on page open |
| `MAGPIE_SENTINEL_GATEWAY` / `MAGPIE_ADDR` | `http://127.0.0.1:3425` | Magpie gateway origin |
| `MAGPIE_SENTINEL_API_KEY` | *(empty)* | Optional gateway Bearer key (only needed for authenticated/remote gateways) |
| `MAGPIE_SENTINEL_DATA_DIR` | `~/.config/magpie/sentinel` | SQLite database, encrypted secrets, jobs, and reference cache directory |
| `MAGPIE_SENTINEL_BANK_SOURCE` | Official Dubias bank | Custom HTTP(S) or local directory for offline reference bank scoring |

*(All legacy `MAGPIE_FINGERPRINT_*` environment variables remain supported as fallbacks.)*

---

## Remote `magpie web` & Reverse Proxy Notes

If you expose `magpie web` behind a reverse proxy (Nginx, Caddy, Cloudflare Access, etc.) with **HTTP Basic Auth** or **cookie authentication**, you must exempt `/_magpie/plugin/` from proxy-level auth. Magpie renders every page plugin (including Chat and Magpie Sentinel) inside `<iframe sandbox="allow-scripts">` with an opaque `Origin: null`; browsers do not send Basic Auth or SameSite=Lax cookies on CORS preflights or module subrequests from `Origin: null`, which causes the proxy to return `401` before reaching Magpie.

Magpie already protects `/_magpie/plugin/<32-hex-token>/` with a 128-bit per-session HMAC token and strict `Origin: null` + sandbox enforcement (`internal/gui/web.go`), so bypassing proxy auth on that prefix alone is safe and matches Magpie's own `webGuard`.

**Nginx example:**
```nginx
location ^~ /_magpie/plugin/ {
    auth_basic off;
    proxy_pass http://127.0.0.1:3426; # replace with your magpie web port
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;
}
```

**Caddy example:**
```caddyfile
@not_plugin_page not path /_magpie/plugin/*
basic_auth @not_plugin_page {
    # your user and bcrypt hash
}
```

---

## Data Security & Privacy

- **100% Local Storage**: Detection history, settings, and baselines are stored locally in native Bun SQLite (`sentinel.db`, WAL mode, `0600` permissions) with automatic schema migrations and configurable retention pruning.
- **No Credential Exposure**: Never reads unnecessary provider credential files, never logs full API keys, masks account identifiers in UI/records/exports, never sends API keys to third-party servers, and never uploads or intercepts normal agent conversations.
- **Encrypted Secret Vault**: Notification secrets (Telegram Bot Token, Discord/Generic Webhook URLs, HMAC secrets, Admin Gateway Key) are stored encrypted at rest (AES-256-GCM with `0600` master key on macOS/Linux; Windows DPAPI via PowerShell stdin; plus `env:VAR_NAME` indirection).
- **Network & Sandbox Hardening**: Local HTTP listener binds strictly to `127.0.0.1` with per-session Bearer auth, strict Host/Origin validation, CSP headers, one-shot private transport URLs, and SSRF protection blocking loopback/private/metadata webhook targets.

---

## Upstream Provenance & Attribution

All upstream dependencies are MIT-licensed. Exact commit SHAs recorded at extraction:

| Project | Repository | Commit SHA | License |
| --- | --- | --- | --- |
| Magpie Community Plugins (`packages/fingerprint`) | `magpie-community/plugins` | `209fe9d42afcecf364c28ca83acaa126fa7002f3` | MIT |
| Magpie | `yetone/magpie` | `abbe69d7ee5dcd922328745d8811a90b88544da0` | MIT |
| Dubias (`lmfpd-sdk@0.4.0`) | `Ikaleio/dubias` | `fec1f13a4a747eddbe6b787dd07d4d70a6eb5c08` | MIT |
| Scheduled Fingerprint Reference | `MyRemme/magpie-fingerprint` | `528b2b466f1edc88359dad28661225c370d4601f` | MIT |

See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md), [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md), [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md), [integration.md](./integration.md), and [CHANGELOG.md](./CHANGELOG.md).

## License

[MIT](./LICENSE)
