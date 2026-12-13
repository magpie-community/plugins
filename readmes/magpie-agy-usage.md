# AGY Quota (`magpie-agy-usage`)

English | [简体中文](./README.zh-CN.md)

A lightweight **Magpie sidebar plugin (`magpie-page`)** that displays Antigravity (`agy`) quota usage across your default local `agy` CLI, T3 Code Antigravity instances, and other compliant ACP profile directories.

## Read-only Antigravity access

Antigravity quota checks use the local CLI.

- **Official CLI only**: Queries quota exclusively by invoking the local official command `agy usage --json`.
- **Zero credential access**: Never reads macOS Keychain, never reads or parses OAuth token files, and never calls private/internal Google endpoints directly.
- **Per-instance rate limiting & deduplication**:
  - Enforces a minimum **60-second cooldown** per instance.
  - Deduplicates concurrent refreshes for the same instance (never spawns duplicate `agy` processes).
  - Auto-refresh is **off by default** (optional intervals: `5m` / `15m` / `30m` / `60m`).
- **Instant local cache**: Persists the latest snapshot to `~/.config/magpie/plugin-data/magpie-agy-usage/cache.json`. Opening the sidebar renders cached quota immediately without triggering network calls.

## Codex credits and other providers

Enable other AI quotas in Settings and choose Magpie, local Codex snapshots, or both. Cards show reported balances and reset counts. Expand **Usage details** for available expiry dates, recent activity, per-window Magpie traffic and estimated cost, and 7 or 30 days of remaining quota. History loads on demand from Magpie. Use the account refresh button to request a new reading. The local Magpie gateway shares a 30-second refresh cooldown. If a read fails, the sidebar marks the last available snapshot as stale. Sort by the lowest remaining window or the next reset. Search appears for three or more accounts.

Click the reset count or credits control on a local Magpie Codex card to check the current account. Confirming a reset spends one card irreversibly. Magpie selects cards by expiry rank. The plugin verifies the card list and quota again before calling `magpie quota reset`. Confirming a policy change updates Magpie's per-account auto-reset or credit behavior. Local session snapshots and remote accounts are view-only.

Settings include optional pace estimates, on-page low and recovery alerts, and T3 reset counts and warning markers. Forecasts require three matching points spanning at least 30 minutes in the same cycle. Expiry alerts within 24 hours are enabled by default. CSV export uses series numbers instead of account names.

**Show remaining Codex credits in T3** is off by default. Enabling it adds a compact balance to existing Codex quota rows, including rows forwarded to other chats. Forwarding has its own switch.

In **T3 → Sidebar preview & account routing**, select Codex or another destination to receive AGY quotas (off by default). Each visible account can follow global rules, stay in Magpie only, or appear exclusively in selected instances. Preview shows this plugin’s rows only. Use **Refresh T3** after saving to request an immediate reload.

## Supported Instances

1. **Default local `agy` CLI** (`~/.gemini`)
2. **T3 Code Antigravity ACP instances** — automatically discovered from `~/.t3/userdata/settings.json` (`driver === "antigravity"` and `enabled !== false`, mapped to `~/.t3/userdata/providers/antigravity/<sha256(instanceId)>/`).
3. **Other compliant ACP / custom `agy` directories** — optionally configure extra directories in `~/.config/magpie/plugin-data/magpie-agy-usage/instances.json`:
   ```json
   [
     { "label": "Work ACP", "dir": "/path/to/isolated-agy-home" }
   ]
   ```
   Or via the `MAGPIE_AGY_EXTRA_DIRS` environment variable (comma-separated paths).

## Multi-Account Isolation Tip (macOS + T3 Code)

On macOS, `agy` CLI v1.5.25+ defaults to sharing the unlocked macOS Login Keychain across instances unless file token storage is enabled. If multiple T3 Code / ACP instances share the same sign-in, this plugin automatically deduplicates them onto one card to avoid redundant requests.

To view multiple logged-in accounts as **separate independent cards**:

1. In each T3 Code / ACP Antigravity instance's environment settings, add:
   ```
   AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1
   ```
2. Sign in to each instance inside your client so each instance stores its own `antigravity-acp/antigravity-oauth-token` (mode `0600`).
3. Click **Refresh** in Magpie's **AGY Quota** sidebar — each isolated account will automatically appear as its own card.

> Note: Subscription tier names (such as Pro / Ultra) are not exposed by `agy usage --json`, so this plugin intentionally does not attempt to fetch them from private APIs.

## Installation

### From npm (Recommended)

```bash
magpie plugin add magpie-agy-usage
```

Or open the Magpie quick-install link: `magpie://plugin?name=magpie-agy-usage`.

### From GitHub

```bash
magpie plugin add github:gengu312/magpie-agy-usage
```

Or find **AGY Quota** in Magpie under **Plugins → Discover → Unofficial (GitHub)** (indexed via the `magpie-plugin` topic).

### From a Local Clone

```bash
git clone https://github.com/gengu312/magpie-agy-usage.git
magpie plugin add ./magpie-agy-usage
```

Magpie automatically starts the local loopback service (`127.0.0.1:37412`) via `index.js` whenever the plugin is enabled — no manual background daemon required.

## Development & Tests

Zero third-party dependencies (Node.js built-ins only).

```bash
npm test
```

## License

[MIT](./LICENSE)
