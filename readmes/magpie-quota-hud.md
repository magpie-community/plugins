<p align="center">
  <img src="https://raw.githubusercontent.com/biedongbin/magpie-quota-hud/main/page/icon.svg" width="96" alt="Quota HUD icon" />
</p>
<h1 align="center">Quota HUD</h1>
<p align="center">Every Magpie account’s quota, usage and credit windows — on your desktop and in Claude Code’s status line.</p>
<p align="center">
  <a href="README.zh-CN.md"><img src="https://img.shields.io/badge/简体中文-阅读中文版-red?style=for-the-badge" alt="简体中文" /></a>
</p>
<p align="center">
  <img src="https://img.shields.io/npm/v/magpie-quota-hud?style=flat-square&label=version&color=blue" alt="npm version" />
  <img src="https://img.shields.io/npm/dm/magpie-quota-hud?style=flat-square&label=downloads%2Fmonth" alt="npm downloads per month" />
  <img src="https://img.shields.io/npm/dt/magpie-quota-hud?style=flat-square&label=total%20downloads" alt="npm total downloads" />
  <img src="https://img.shields.io/npm/l/magpie-quota-hud?style=flat-square&label=license" alt="MIT" />
</p>
<p align="center">
  <img src="https://img.shields.io/badge/magpie-plugin-blueviolet?style=flat-square" alt="Magpie plugin" />
  <img src="https://img.shields.io/badge/languages-English_·_简体中文_·_繁體中文_·_日本語_·_Deutsch-green?style=flat-square" alt="Five interface languages" />
</p>

> Quota HUD turns the quota readings Magpie already holds into a floating desktop panel and a Claude Code status line — five layouts, live opacity, honest read times, and the interface in Magpie’s language.

![Quota HUD demo](https://raw.githubusercontent.com/biedongbin/magpie-quota-hud/main/docs/videos/magpie-quota-hud-en.gif)

**[Watch the English demo](https://raw.githubusercontent.com/biedongbin/magpie-quota-hud/main/docs/videos/magpie-quota-hud-en.mp4)** · [中文演示](https://raw.githubusercontent.com/biedongbin/magpie-quota-hud/main/docs/videos/magpie-quota-hud-zh-CN.mp4)

## The 10-second pitch

1. **Keep quotas visible.** A small floating window shows how much of each Magpie account’s subscription or key balance is used, how long until it resets, and whether the reading is fresh.
2. **Put the same numbers in Claude Code.** Append them to the status line, replace only the quota section of an existing HUD, create a status line from scratch, or restore the original.
3. **Make it yours.** Five layouts, two opacity sliders, per-list account selection and order, and a right-click menu — all without leaving the desktop.

![Five floating layouts](https://raw.githubusercontent.com/biedongbin/magpie-quota-hud/main/docs/floating-styles.png)

## What you get

| Capability | What it does |
| --- | --- |
| Five floating layouts | **Card**, **glass**, **compact**, **list**, and **numbers**. The numbers layout drops labels and shows only percentages, coloured by window (5h / week / month / day). The chosen layout and window position are remembered. |
| Separate opacity controls | Background and content opacity are independent sliders; changes reach the floating window while you drag, without restarting anything. |
| Right-click menu | **Open Magpie** (brings a running Magpie forward, or starts it on this plugin’s page), **Refresh data**, **Quit**. |
| Double-click shortcuts | Double-click a row to refresh; double-click a provider logo to open Magpie. A single click still toggles Magpie’s native menu-bar panel. |
| Settings page | Open/close the window, see its real state, pick a layout, set the reading interval, choose accounts and their order for the window, and manage the Claude Code status line. |
| Account awareness | Disabled providers, keys, logins and subscription plugins are filtered out; new accounts can be included without reconfiguring everything. |
| Today’s tokens | Optional: after each account’s quota, the total tokens used today (input + output), formatted as `389M`, `3.98M`, `39.8M` or `1.91B`. Toggle it in settings. |
| Desk pet | An optional transparent companion with six characters (Dafeiyu, Tom, Bugs Bunny, Droopy, Muscles Mouse, Reginald Fox), each with 18–24 action triggers — walking, running, leaping out of the window, peeking or hiding behind it, sleeping, waving, spinning, dancing and signature actions. There are 123 trigger keys in total, backed by 66 distinct animated clips; triggers that reuse a clean clip plus native window motion are marked as aliases in the manifest and attribution. Plays HEVC-alpha MOV in WKWebView and WebM in browsers. It scales with the HUD (small/medium/large), has a calm/normal/playful activity setting, and can be allowed or barred from leaving the window. The pet rotates continuously through its actions in shuffled rounds (actions play back-to-back, with an idle rest only after a full round; aliases that just replay the idle clip are skipped so it does not look like a reset), and clicking the character advances the same rotation immediately. Drag it to pick it up (it drops back onto the HUD), right-click for a native menu (switch character, quiet mode, random trick, hide), and it peeks curiously when fresh quota data arrives. |
| About this machine | The settings page shows the plugin version, service and gateway ports, install/state paths, runtime, system, language and status-line mode, and copies a diagnostic block. |
| Honest readings | Old readings, unknown timestamps, failed refreshes and offline fallbacks stay visibly marked and dated instead of being presented as fresh. |
| Automatic vendor refresh | When the newest reading is older than the chosen interval (5/10/15/30 minutes, or off), the plugin asks Magpie to poll the vendors for quotas and usage — at most once a minute, and never while another refresh is running. |
| Claude Code status line | Append quotas, replace only recognizable quota spans while preserving the rest of a HUD, create a fresh status line, or restore the original configuration. Falls back to the last successful read when the gateway is unreachable. |
| Follows Magpie’s language | The window, settings page, launcher and native context menu follow Magpie’s language setting: English, Simplified Chinese, Traditional Chinese, Japanese, German. |

> Desk-pet character assets and their licences are listed in [docs/pets/ATTRIBUTION.md](docs/pets/ATTRIBUTION.md). The chibi Dafeiyu comes from PC2005-cloud/dsh-pet (character CC BY-NC-SA 4.0, attribution/non-commercial); Tom, Bugs Bunny, Droopy, Muscles Mouse and Reginald Fox are publicly sourced copyrighted character clips for local demonstration only — not licensed for redistribution or commercial use.

### For OpenCode users

This is a **Magpie page plugin**, not an OpenCode plugin. Its npm metadata includes OpenCode keywords so people searching npm for quota tooling can find it, but it runs inside Magpie: install it from Magpie’s plugin page, then open **Quota HUD** in the sidebar. The Claude Code status line is optional.

## Requirements

- [Magpie](https://usemagpie.ai) running locally, with at least one account that reports quota or balance.
- Claude Code is optional; only needed for the status-line features.

The settings page and Claude Code status line work wherever Magpie runs. The floating window is a native macOS helper today; on other systems the same settings page is still available.

## Install

### From Magpie’s plugin market

Open **Magpie → Plugins**, search for **Quota HUD**, and install it from the **Pages** section. Then open **Quota HUD** in the sidebar.

### From npm

```sh
magpie plugin add magpie-quota-hud
```

The package is [`magpie-quota-hud`](https://www.npmjs.com/package/magpie-quota-hud). Updates: `magpie plugin update`.

## First run

1. Open **Quota HUD** in Magpie’s sidebar. The settings page appears.
2. Choose the accounts to show, their order, and a layout.
3. Press **Open window** (the label follows Magpie's language). The floating window appears; drag it anywhere.
4. Optionally configure the Claude Code status line in the same page.

On macOS the window is content-sized: it cannot be resized by dragging its edges, so the five layouts always fit. Drag to move; the position is saved.

## Using the window

| Gesture | Result |
| --- | --- |
| Click a quota row | Toggle Magpie’s own menu-bar panel (`magpie panel` semantics). |
| Double-click a row | Refresh now. |
| Double-click a provider logo | Open Magpie: brought forward if running, started on this plugin’s page if not. |
| Right-click anywhere | Open Magpie / Refresh quotas / Quit. |
| Drag | Move the window; the position is remembered. |

Colours in the numbers layout are stable per window type, not per column: 5-hour windows are blue, weekly purple, monthly orange, daily green, and anything else pink.

## Settings

The settings page is served by the plugin itself at `http://127.0.0.1:3483/settings` and embedded in Magpie’s plugin page.

- **Window**: open/close, actual running state, layout, reading interval, automatic refresh, background and content opacity.
- **Accounts**: choose which accounts appear and in what order; **auto-show every account** keeps new accounts included.
- **Status line**: tick accounts, order them with ↑/↓, save a draft, then append / replace / create / restore.
- **Desk pet** (its own card in settings): show/hide, six characters, size (small/medium/large), activity (calm/normal/playful), and whether it may leave the window's area.

![Settings page](https://raw.githubusercontent.com/biedongbin/magpie-quota-hud/main/docs/settings.png)

## Claude Code status line

Three ways to use the numbers in Claude Code:

- **Append** — keep the existing status line and add the selected quotas at the end.
- **Replace the quota part** — keep the rest of the HUD (model, context, …) and swap only the quota spans the plugin recognises.
- **Create** — when no other status-line command exists, create one that shows only the selected Magpie quotas.

**Restore** puts back the configuration that was there before the plugin changed it.

The status line reads Magpie’s gateway with a 1.1-second budget, runs alongside the original command, and falls back to the most recent successful read — not the export-time snapshot — when the gateway is unreachable. A successful refresh is never forgotten.

## Privacy and security

- **Loopback only.** The service listens on `127.0.0.1:3483` (the `port` option can move it). Every `/api/*` and `/control/*` route requires a per-process token that only the plugin’s own pages receive in their HTML; non-JSON bodies get `415`, and Host/Origin are checked.
- **No vendor traffic of its own.** Quota numbers come from the local Magpie gateway. The only outbound request is asking Magpie to refresh its own vendor poll.
- **Bounded lifetime.** The service tracks the Magpie host that loaded it, hands over cleanly when the host restarts, and exits when no host remains. Removing or disabling the plugin closes the window and frees the port.
- **Local state.** Settings and the status-line export record live under `~/.local/state/magpie-quota-hud` (mode `0700`). Magpie’s own configuration is read from `~/.config/magpie` and never rewritten.

## Languages

The interface follows **Magpie → Settings → Language** (`system` resolves to the Mac’s language):

| Magpie language | Interface |
| --- | --- |
| English | English |
| 简体中文 | 简体中文 |
| 繁體中文 | 繁體中文 |
| 日本語 | 日本語 |
| Deutsch | Deutsch |

The floating window, settings page, browser launcher and the native right-click menu all use the same language.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Nothing appears in the market | The market list is cached for up to six hours. Restart Magpie, or remove `~/.cache/magpie/plugin-market.json` and reopen Plugins. |
| “控制凭证已失效” (control token expired) | The service restarted; reload the plugin page. The floating window reconnects on its own. |
| The window is off-screen | Delete `~/.local/state/magpie-quota-hud/float-window.json` and reopen the window. |
| Port 3483 is taken | Set the plugin’s `port` option in Magpie’s plugin settings to a free port. |
| Status line shows old numbers | Quotas are only as new as Magpie’s last vendor poll; use **Refresh data** or enable automatic refresh. |

## Development

- Runtime: Bun (Magpie’s plugin host) and Node.js ≥ 18 for the tests.
- Tests: `TOKEN_HUD_SOURCE=/path/to/token-hud node --test test/*.test.mjs` — 113 tests covering the service, state, quotas, status line, desk-pet media/settings and native helper (112 pass / 1 skip in the standard local run).
- Restart after a local plugin install: `scripts/restart-magpie.sh` (symlinked as `~/.local/bin/magpie-hud-restart`) writes a **one-shot** LaunchAgent, quits Magpie, stops the old float helper, relaunches Magpie and restores the Quota HUD window. Do not use `launchctl submit` for this; launchd re-runs submitted jobs and would restart Magpie in a loop. Log: `~/Library/Logs/magpie-hud-restart.log`.
- Architecture, threat model and audit notes: [docs/architecture.md](https://raw.githubusercontent.com/biedongbin/magpie-quota-hud/main/docs/architecture.md).

## Release notes

- [Changelog](CHANGELOG.md) — user-facing changes grouped by version.
- [Releases](https://github.com/biedongbin/magpie-quota-hud/releases) — current release and downloads.

## Acknowledgments

- [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet) — upstream source of our Dafeiyu (大肥鱼) desk-pet clips. We use 20 of its 115 official transparent 640×360 clips (WebM, plus HEVC-alpha MOVs from the upstream [`assets-mov` release](https://github.com/PC2005-cloud/dsh-pet/releases/tag/assets-mov) where available; the 5 remaining MOVs were re-encoded and checked for alpha and frame count). The upstream code is MIT, and the chibi Dafeiyu character is CC BY-NC-SA 4.0 (attribution, non-commercial, share-alike). Exact clip mapping, revisions and licence details: [docs/pets/sources/dafeiyu.md](docs/pets/sources/dafeiyu.md) and [docs/pets/ATTRIBUTION.md](docs/pets/ATTRIBUTION.md). The standalone desktop-pet project is [Bai-Cute/big-blue-fish-desktop-pet](https://github.com/Bai-Cute/big-blue-fish-desktop-pet).
- [Magpie](https://usemagpie.ai) — provider ecosystem, local gateway and the plugin host.
- [Claude Code](https://claude.com/claude-code) — status-line integration.
- [CCS](https://github.com/biedongbin/claude-code-session-manager) — README structure and the demo-video approach.
- [Linux.do](https://linux.do) — community discussions and project sharing.

## License

MIT. Third-party assets retain their accompanying licenses and notices.
