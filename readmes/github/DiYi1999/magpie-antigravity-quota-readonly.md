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

### 4. Install and choose a collection mode

In **Magpie → Plugins**, install `github:DiYi1999/magpie-antigravity-quota-readonly`. Open **Providers → antigravity-quota-readonly** to choose how the card gets its quota.

| How you use Antigravity | On this device | Also sync via WebDAV |
| --- | --- | --- |
| agy CLI | **I mainly use CLI — activate the usage card** | **I mainly use CLI — enable WebDAV sync** |
| Desktop app or IDE | **I use the desktop app or IDE — activate the usage card** | **I use the desktop app or IDE — enable WebDAV sync** |
| CLI and desktop | **I use both CLI and desktop — activate the usage card** | **I use both CLI and desktop — enable WebDAV sync** |

- **CLI.** Close running `agy` sessions before choosing a mode that uses CLI. Activation sets up `statusLine` and preserves the original HUD. Open a fresh interactive `agy` session and use it normally to create a snapshot. If there is no data, the card distinguishes a hook that never ran from missing quota data and a failed local write. `/statusline help` shows help. A bare `/statusline` toggles the status line.
- **Desktop.** Install one supported extension using its guide: [Agy Powertools](https://github.com/WhiteBr1ck/agy-powertools), [agy-max](https://github.com/wangbingnan136/agy-max), [Antigravity Usage Monitor](https://github.com/yuhuan-dev/antigravity-usage-monitor), or [Antigravity Context Viewer](https://github.com/elviscjn-cjn/antigravity-context-viewer). Open its quota panel so it can save its first snapshot. For Context Viewer, enable per-turn quota stats and complete a turn. Magpie checks for a supported extension when you continue and watches its saved files while the plugin host is active. The card reports missing snapshots and ambiguous accounts.
- **WebDAV.** Enter an existing WebDAV base folder (for example, `https://dav.example.com/dav/`), your username and password, and the fallback check interval in minutes (default 2). Setup creates or reuses its `antigravity-quota/` subfolder. You can also enter that subfolder directly. Existing configurations keep their saved folder. Use the same destination on each device for the same Antigravity account. For a private IPv4 HTTP address, explicitly select **Allow private IPv4 HTTP**. HTTP sends the username and password unencrypted. Each device can upload new snapshots from its selected sources and read the synchronized quota. The card uses the newest reading and labels a local fallback when WebDAV cannot be read.

To change sources or turn off WebDAV, return to Providers and select the desired mode. The new mode applies after its setup succeeds. Existing accounts keep their previous behavior until you choose a new mode. Switching to desktop only stops the plugin’s CLI hook, and selecting the local column turns off WebDAV.

**I want to choose where snapshots are saved** changes the local destination independently. Enter an absolute folder or JSON file path, or enter `local` to use the default. The plugin uses or creates `quota-cache.json` inside a folder. This setting controls where this plugin saves its snapshots. Desktop source files stay in the extensions’ own directories.

**I want to remove the plugin — restore agy settings** performs the same CLI cleanup as the restore button on the Usage card. See **Restore settings and remove the plugin** below.

Card actions require Magpie `0.1.5169` or newer. If the provider page cannot read the stored account on an older host, open the existing Usage card first so settings and WebDAV credentials can be retained. You can also use `npm run uninstall-hook` from a local copy to restore the hook.

On Windows, agy’s `cmd /c` runs a small batch launcher that starts Node.js or Bun. Setup probes the launcher before writing agy settings. Local drive paths can include spaces and Unicode characters. Setup rejects paths containing `%` or `!`.

Where supported, prompts, labels and card actions follow Magpie’s interface language. Usage details and default text follow the system language. Chinese locales use Simplified Chinese. Other locales use English.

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
| Network requests from Magpie | Yes | **Local mode reads files only. Optional sync connects to your WebDAV server.** |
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

Removing the Magpie plugin leaves the desktop extensions and their files in place.

Close running `agy` sessions and choose **I want to remove the plugin — restore agy settings** in Providers or **Disable and restore agy settings (click before removing this plugin)** on the Usage card. Wait for the result before removing the plugin. Restoration leaves other current settings and any replacement HUD in place. If the installed `statusLine` still points at the hook but its settings have changed, restoration reports the conflict and keeps the recovery record. Preserve your edits by switching to your own HUD first, or revert the conflicting `statusLine` edits and retry.

If you removed the plugin first, install it again and use the provider’s restore entry or the Usage card on the same machine and user profile, provided the local recovery record is intact. Magpie's Remove button does not run the restoration step.

- **Hook and recovery record**. Windows uses `%LOCALAPPDATA%\magpie-antigravity-quota-readonly\hook`. macOS and Linux use `~/.local/share/magpie-antigravity-quota-readonly/hook` or `$XDG_DATA_HOME/magpie-antigravity-quota-readonly/hook`.
- **Quota snapshot**. Windows uses `%LOCALAPPDATA%\magpie-antigravity-quota-readonly\quota-cache.json`. macOS and Linux use `~/.cache/magpie-antigravity-quota-readonly/quota-cache.json` or the equivalent location under `$XDG_CACHE_HOME`. You can delete the snapshot after restoring settings if you no longer need it.

## License

MIT © [DiYi1999](https://github.com/DiYi1999)
