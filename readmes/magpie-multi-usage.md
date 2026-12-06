# magpie-multi-usage

**English** | [简体中文](README.zh-CN.md)

An open-source, zero-dependency multi-device token usage dashboard plugin for [Magpie](https://github.com/yetone/magpie). Built for running Magpie on multiple machines with independent configs — a primary workstation, headless servers, intermittently online laptops: each device publishes sanitized usage counters to a dedicated private GitHub repository, and any machine can view the combined dashboard without merging configs, exposing gateway ports, or handing Magpie's backup decryption passphrase to a plugin.

## Highlights

- **Works out of the box**: local usage (gateway requests plus Magpie-discovered Claude Code, OpenCode, Codex, and Antigravity sessions) renders with zero setup.
- **Independent multi-device aggregation**: the plugin [syncs on a schedule](docs/configuration.md#scheduled-sync) while its service runs, and opening or returning to the dashboard automatically pulls stale remote updates in the background (unless set to **Manual**). Gateway requests can also trigger publishing on headless `magpie serve` nodes.

## Installation

Install directly from GitHub via Magpie's CLI:

```bash
magpie plugin add github:haoyuqi/magpie-multi-usage
```

Or install from a local clone:

```bash
git clone https://github.com/haoyuqi/magpie-multi-usage.git
magpie plugin add /path/to/magpie-multi-usage
```

Open **Multi-Device Usage** (**多端用量**) in the Magpie sidebar — local usage loads automatically with zero setup.

Bundled agent, model, and provider logos load in the Agents, Models, and Providers tabs in Magpie Desktop and Magpie Web.

## Multi-device relay setup

To combine usage across multiple machines:

1. Create a dedicated **Private** GitHub repository (empty is fine; do not reuse Magpie's config sync repo or a public repo).
2. Create a GitHub **Fine-grained PAT** scoped strictly to that repository (`Contents: Read and write` for publishing machines, or `Contents: Read-only` for viewer-only machines).
3. Enter the repository and PAT in **Multi-Device Usage → Settings → Sync Repository**, click **Test connection**, then **Save and sync** (or configure via `magpie plugin options` + `MAGPIE_MULTI_USAGE_GITHUB_TOKEN` on headless `magpie serve` nodes).

See the full **[Configuration Guide](docs/configuration.md)** for step-by-step GitHub PAT creation instructions, the complete Settings page walkthrough, plugin options and environment variables, headless `magpie serve` setup, and troubleshooting.

## Headless CLI

Manage settings, test repository permissions, sync snapshots, summarize usage, audit duplicate identities, and run offline diagnostics from any terminal without opening the UI:

```bash
magpie-multi-usage status
magpie-multi-usage config set repo owner/magpie-usage-stats
printf '%s\n' "$GITHUB_PAT" | magpie-multi-usage config set-token --stdin
magpie-multi-usage test --require-write
magpie-multi-usage sync --if-stale
magpie-multi-usage doctor --strict
```

Works with Node 22+ (`magpie-multi-usage` / `node bin/cli.mjs`) and Bun (`bun bin/cli.mjs`). See the **[Headless CLI Reference](docs/cli.md)** for all commands, `--json` contracts, exit codes, and security guarantees.

## How it works

1. Each device incrementally pulls its own usage from Magpie's loopback API and publishes sanitized monthly snapshots into its own `<prefix>/<device-id>/` folder — one atomic commit per device, no cross-machine conflicts.
2. Any machine aggregates on read: combined and per-device totals, two-tone token bars (hourly slots for **Today**, consecutive daily slots for **7d/30d**, active days for **All**), clickable device filters, and tabbed **Agents / Models / Providers** breakdowns. Today's local usage is bucketed by civil hour in the reporting timezone; remote devices only publish daily totals, so their contribution appears as a separate daily-only total instead of invented hours. Today keeps all 24 hourly bars while the axis labels every two hours (compact on narrow screens). Hover a bar, or focus the chart and use the arrow keys, for the same per-bucket detail. Offline devices keep their last hash-verified cached snapshot, flagged as cached, unavailable sources never render as false zeros, the footer separates **Local / Pulled / Pushed** timestamps, and warning banners surface pull or publish failures. Recognized agents, models, and providers also show their real logos in the breakdown lists — bundled with the plugin and served offline, with no external requests — and fall back to a neutral glyph otherwise.

## Relay repository layout

Each device uses its [persistent device ID](docs/configuration.md#3-settings-page-walkthrough) to write exclusively under its own `<prefix>/<device-id>/` folder in a single atomic commit, eliminating cross-machine merge conflicts:

```text
devices/
└── <device-id>/
    ├── manifest.json   # device metadata, coverage window, and SHA-256 hash per month
    ├── 2026-10.json    # sanitized daily & model/agent/provider aggregate counters
    └── 2026-11.json
```

Only aggregate counters (`calls`, `errors`, `excludedForwarded`, `input`, `output`, `cacheRead`, `cacheWrite`, `cost`) and dimension labels (`model`, `agent`, `provider`) are stored — never prompts, responses, headers, keys, or IPs.

## Token accounting

- **Total tokens**: `input + output + cacheRead + cacheWrite` (cache tokens are never double-counted inside `input`).
- **Cache hit rate**: `cacheRead / (input + cacheRead + cacheWrite)`, matching Magpie's `Totals.HitRate()`.
- **Forwarding deduplication**: Calls with a non-empty `via` field are excluded by default (`filterForwarded: true`) and reported in the `forwarded excluded` counter.

## Privacy and security

- Never reads or asks for Magpie's backup decryption passphrase or any credentials, and never writes to `~/.config/magpie`; plugin data lives in its own directory.
- The relay repository stores only aggregate counters and dimension labels — never prompts, responses, keys, emails, or IPs.
- PATs are stored only in an environment variable or a `0600`-mode `credentials.json`; the local page listens only on `127.0.0.1`.

## FAQ

- **`PUBLIC_REPO_REFUSED`**: the configured repository is public; switch to a dedicated private one.
- **`BRANCH_NOT_FOUND` on Test connection**: the configured custom branch does not exist yet (or the repository is empty and a non-default branch was specified); leave **Branch** blank to use the repository's default branch, or create the custom branch on GitHub first.
- **Device name shows the hostname**: set a friendly name in **Settings → Device display name**, then save and sync.
- **Want to reset local plugin state**: remove `<dataDir>` (default `~/.local/share/magpie-multi-usage`); Magpie's own data is untouched and re-ingests cleanly on next open.

See [Configuration Guide · Troubleshooting](docs/configuration.md#6-troubleshooting) for additional setup and token troubleshooting.

## Documentation & development

- Configuration guide & GitHub PAT setup: [docs/configuration.md](docs/configuration.md)
- Headless CLI reference: [docs/cli.md](docs/cli.md)
- Architecture and file index: [docs/code-map.md](docs/code-map.md)
- Engineering and security standards: [docs/code-standards.md](docs/code-standards.md)

All tests run completely offline against isolated temporary directories and local HTTP fixtures:

```bash
HOME=$(mktemp -d) node --test test/*.test.mjs
HOME=$(mktemp -d) bun test test/
```

## License

Bundled vendor logos are trademarks of their respective owners, included for identification only.

MIT License — see [LICENSE](LICENSE).
