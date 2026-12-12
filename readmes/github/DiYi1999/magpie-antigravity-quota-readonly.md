# magpie-antigravity-quota-readonly

[![Tests](https://github.com/DiYi1999/magpie-antigravity-quota-readonly/actions/workflows/test.yml/badge.svg)](https://github.com/DiYi1999/magpie-antigravity-quota-readonly/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> **[English](README.md)** | **[简体中文](README.zh-CN.md)**

See your remaining **Google Antigravity** quota in **Magpie’s native Usage page and system tray**, alongside ChatGPT, Claude, and others. Supports both CLI and desktop. Read-only by design to protect your account: **no model proxying, no access to Google account credentials, and no frequent background `agy /usage` polling**.

<!-- After capturing a screenshot of Magpie's Usage page, save it to assets/preview.png and uncomment the line below: -->
<!-- ![Magpie Usage Page Preview](assets/preview.png) -->

---

## At a Glance

### 1. Purpose
Bring your Antigravity (`agy`) remaining quota (5-hour / weekly pools and reset countdowns) directly into **Magpie's native Usage overview page and system tray cards**, giving you a single unified place to track all your AI coding subscriptions alongside other providers.

### 2. Background
Google Gemini and Antigravity strictly prohibit reverse-proxying subscription models to third-party coding agents (such as Codex or Claude Code). Even if you only want to check remaining quota without proxying model inference, third-party tools that reuse Google OAuth tokens or repeatedly poll `agy /usage` (`agy -p /usage`) in the background can still trigger automated anti-abuse enforcement and risk false-positive account restrictions.

### 3. Key Highlights (Account Safety First)
- **Local quota snapshots** come from the official CLI `statusLine` or a supported desktop extension. **The plugin helps protect your Antigravity account by avoiding model proxying, Google credentials, and background `agy /usage` polling.**
- **Optional WebDAV sync** shares quota snapshots between devices. In Providers, choose **Enable WebDAV sync** and enter the same existing WebDAV folder on each device. Each device can upload new snapshots and reads WebDAV when its card refreshes. Desktop uploads run while the Magpie plugin host is active.
- **Native Magpie Usage Integration**: Renders Antigravity quota rings directly inside Magpie's built-in **Usage** page and tray menu — no separate dashboard required.
- **Zero Models Exposed**: Exposes `0` models to Magpie (`models: {}`) and blocks all inference `fetch` calls, so it never appears in Agent model pickers.
- **HUD compatibility and privacy**. Setup saves the original `statusLine` value and can chain an existing enabled HUD. The cache keeps quota and selected usage metrics and omits email, conversation identifiers and titles, transcript paths, and workspace paths.

### 4. Install and enable local collection

#### agy CLI

1. In **Magpie → Plugins**, install `github:DiYi1999/magpie-antigravity-quota-readonly`.
2. Close any running `agy` sessions. In **Providers**, open **antigravity-quota-readonly** and choose **Activate local usage card** or submit a path through **Custom local cache path**. Activation configures `agy`’s `statusLine` and enables collection in the same step. If setup fails, Magpie reports the reason before saving the activation.
3. Open a new interactive `agy` session and use it normally to populate the quota snapshot.

Card actions require Magpie `0.1.5169` or newer. Hosts without card actions can activate the card and configure the hook separately with `npm run setup`. The default card reads the cache written by the hook. **Custom local cache path** reads the file you enter, or the default cache if you enter `local`. The deployed hook and recovery record live independently of the plugin installation folder. If you later stop collection, you can turn it back on from the Usage card.

CLI collection requires an interactive `agy` session.

If an enabled card shows no data, open a fresh interactive `agy` session. The card can distinguish a hook that has never run from input without usable quota or a local cache write failure. `/statusline help` displays help. A bare `/statusline` toggles the status line.

On Windows, agy's `cmd /c` runs a small batch launcher that starts Node.js or Bun. Setup probes that launcher before writing agy settings. Paths on local drives may contain spaces and Unicode characters. Paths containing `%` or `!` are rejected during setup. To replace a previously deployed hook, restore it from the Usage card, enable collection again, and open a new CLI session.

#### Antigravity desktop

1. Install one supported extension using its own guide: [Agy Powertools](https://github.com/WhiteBr1ck/agy-powertools), [agy-max](https://github.com/wangbingnan136/agy-max), [Antigravity Usage Monitor](https://github.com/yuhuan-dev/antigravity-usage-monitor), or [Antigravity Context Viewer](https://github.com/elviscjn-cjn/antigravity-context-viewer). Open its quota panel so it has a chance to save local data. For Context Viewer, enable per-turn quota stats and complete a turn so it can save an observation.
2. Install or reload this Magpie plugin, then open **Usage**. When a usable desktop snapshot exists at startup, a Magpie host with the account-lock API automatically creates a local placeholder for the desktop card if the provider has no existing account.
3. If the card does not appear, go to **Providers → antigravity-quota-readonly → Check desktop quota (PowerTools, agy-max, Usage Monitor, Context Viewer)**. This checks for missing files, unusable snapshots and ambiguous accounts. If a snapshot is usable, it opens the desktop card manually on hosts without automatic provisioning, including Magpie `0.1.5593`.

Existing CLI and custom-cache accounts retain their current source. If the CLI hook is enabled and you want to stop it, restore it from the Usage card before switching sources. Desktop activation requires no CLI hook. These extensions are third-party projects with independently changing file formats and behavior. This integration reads saved quota files.

Sign-in labels, card buttons and success messages follow Magpie’s interface language where supported. On versions that render only the default button label or success message, those controls follow the system language. Quota details and inline guidance also follow the system language because the usage hook receives no interface language. Chinese system locales use Simplified Chinese, and other locales use English.

### 5. Technical Approach

#### agy CLI

Instead of proxying APIs or polling `agy /usage`, this plugin separates **quota collection** from **Magpie display** using strictly local, passive mechanics:

```text
Normal chat in official `agy` CLI
        │  (official `statusLine` hook — 0 extra API calls)
        ▼
bin/statusline-tee.mjs  ──►  Sanitized local JSON cache (atomic write)
                                      │
                                      │  (pure local file read — 0 network, 0 CLI subprocesses)
                                      ▼
Magpie Usage Page & Tray  ◄──  Zero-model read-only provider (`antigravity-quota-readonly`)
```

- **Passive Official `statusLine` Hook**: Whenever you normally use the official `agy` CLI, its built-in `statusLine` hook pushes the current quota snapshot to `bin/statusline-tee.mjs`, which strips PII and atomically writes a tiny local JSON cache.
- **Local reads in Magpie**. Card refreshes read the local snapshot and hook state. Refreshing makes zero upstream requests and starts zero `agy` subprocesses.
- **Optional User-Initiated Import (Option C)**: If you haven't chatted in `agy` recently, you can manually run `agy usage --output-format json` in your own terminal and pipe it into the local cache.

#### Antigravity desktop

| Source | Local file under `~/.gemini/antigravity/` | Data displayed |
| --- | --- | --- |
| Agy Powertools | `plugin_data/agy-powertools/quota-snapshots.json` | Saved quota windows |
| agy-max | `plugin_data/agy-max/quota-samples.json` | Latest saved quota checkpoint per recorded window. Windows without a checkpoint may be absent. |
| Antigravity Usage Monitor | `sidecar_data/usage-monitor/panel/data/account_quota_history.json` | Each account’s last saved quota snapshot. The legacy `sidecar_data/usage-monitor/data/` and an explicit `USAGE_MONITOR_DATA_DIR` are also checked. |
| Antigravity Context Viewer | `task_quota_history_v1.json` in its state directory | Fallback. Shows the latest saved observation per quota window. |

The card shows the source and snapshot age. If multiple sources agree on the account, it displays the newest saved reading without merging windows. Conflicting or unidentified account scopes show a diagnostic. The reader leaves source files intact and sends neither email addresses nor credentials to Magpie. CLI and desktop caches are independent.

---

## Comparison with Traditional Plugins

| Capability / Risk Surface | Traditional Proxy / Polling Plugins | `magpie-antigravity-quota-readonly` |
| :--- | :--- | :--- |
| Model reverse-proxying | Yes (registers models in gateway) | **No (`0` models, `fetch` blocked)** |
| Accesses Google OAuth tokens | Often yes | **No (local placeholder sign-in only)** |
| Background `agy /usage` polling | Yes (risk of anti-abuse triggers) | **No (`0` subprocesses from Magpie)** |
| Network requests from Magpie | Yes | **Zero (reads local JSON file only)** |
| Magpie Usage page and tray | Depends on plugin | **Native quota windows, reset times and history as Magpie records readings** |

---

## What the card shows

- Subscription tier, capture age, and each active quota window with remaining share or amount, window length when identifiable, and the reported reset time. When the reset time passes, the last reading is marked as a snapshot awaiting an update. Magpie records the percentage readings for its native history.
- A compact snapshot row shows its age and, when available, the active model. The card also shows last-call input/output tokens and CLI-reported session cost when supplied. Session cost is separate from subscription quota.

## Optional command-line setup and manual import

From a local copy, run `npm run setup` to enable the hook, `npm run doctor` to check it, or `npm run uninstall-hook` to restore it. For a one-time snapshot from your terminal:

```bash
# agy >= 1.5.22
agy usage --output-format json | node bin/setup.mjs import

# Older agy versions
agy -p "/usage" --output-format json | node bin/setup.mjs import
```

## Restore settings and remove the plugin

Desktop activation creates no CLI hook. If you also enabled the CLI hook, switch the card back to CLI mode as needed to restore it before removing the plugin. Removing the Magpie plugin leaves the desktop extensions and their files in place.

Close running `agy` sessions, click **Disable and restore agy settings (click before removing this plugin)** on the Usage card, and wait for success. Then remove the plugin from Magpie. Restoration leaves other current settings and any replacement HUD in place. If the installed `statusLine` still points at the hook but its settings have changed, restoration reports the conflict and keeps the recovery record. Preserve your edits by switching to your own HUD first, or revert the conflicting `statusLine` edits and retry.

If you removed the plugin first, install it again and activate the same provider if needed. You can then restore from the Usage card on the same machine and user profile, provided the local recovery record is intact. Magpie's Remove button does not run the restoration step.

- **Hook and recovery record**. Windows uses `%LOCALAPPDATA%\magpie-antigravity-quota-readonly\hook`. macOS and Linux use `~/.local/share/magpie-antigravity-quota-readonly/hook` or `$XDG_DATA_HOME/magpie-antigravity-quota-readonly/hook`.
- **Quota snapshot**. Windows uses `%LOCALAPPDATA%\magpie-antigravity-quota-readonly\quota-cache.json`. macOS and Linux use `~/.cache/magpie-antigravity-quota-readonly/quota-cache.json` or the equivalent location under `$XDG_CACHE_HOME`. You can delete the snapshot after restoring settings if you no longer need it.

## License

MIT © [DiYi1999](https://github.com/DiYi1999)
