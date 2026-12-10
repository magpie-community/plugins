# Magpie Billing (`magpie-account-map`)

A **local-first, zero-dependency** [Magpie](https://github.com/yetone/magpie) page plugin for tracking AI subscriptions, payment methods, live Magpie quotas, spend history, and upcoming renewals.

一款**本地优先、零外部依赖**的 [Magpie](https://github.com/yetone/magpie) 页面插件，帮助你集中管理所有 AI 订阅账号、付款方式（官网直付或应用商店）、实时额度、订阅消费时间线与续费计划。

---

## Features / 核心功能

- **Works for Both Simple & Multi-Tier Billing / 兼顾直付与多层级账单**
  - **Direct-billed subscriptions**: bind a payment card directly to any subscription (`Card → AI Subscription`) — no intermediary store account required.
  - **Multi-tier billing accounts**: optionally group subscriptions under Apple App Store, Google Play, PayPal, or regional billing accounts (`Card → Billing Account → AI Subscription`), with card binding density warnings and activity notes.
- **Any AI Provider & Billing Cycle / 开放产品与全周期计费**
  - Built-in support for Claude, OpenAI / Codex, Gemini, Antigravity (`agy-cli`), Cursor, GitHub Copilot, Grok, Kiro, DeepSeek, OpenRouter, Zed, Devin, Factory, ZCode, Qoder, **plus arbitrary custom product slugs**.
  - Supports **Monthly, Quarterly, Yearly, Weekly, Pay-as-you-go, Trial, and One-time** billing cycles, with dynamic channel and product filter pills driven by your actual ledger.
- **Live Magpie Quota Fusion / 本机 Magpie 实时额度联动**
  - Shows the 5h / 7d quota windows and account aliases Magpie last read, from your local Magpie gateway (`GET /v1/magpie/quotas?kept=1`, which never makes Magpie ask a vendor). Windows Magpie hasn't read since they reset, text-only windows and unlimited ones are shown as such, not as a percentage.
  - Monthly subscriptions renew on their day of the month; quarterly, yearly and weekly ones are projected from their next renewal date or their last paid transaction.
  - Defaults to focusing on your active Magpie routed pool (`Routed only`), with one-click toggle to view all local/archived records and one-click import for newly discovered routed accounts.
- **Interactive Spend Timeline & Ledger / 订阅消费时间线与明细表**
  - Magpie-styled SVG Gantt timeline showing paid periods, free trials, cancellations/refunds, subscription gaps, and upcoming scheduled renewals, color-coded by payment method or billing region with a CVD-safe palette (light & dark themes) and keyboard accessibility.
- **Adaptive 3/4-Column Topology Graph / 自适应连线图谱**
  - Interactive SVG Bezier topology (`Cards → [Billing Accounts] → Subscriptions → Magpie Live / Devices`) with hover path highlighting, click-to-pin, and right-hand detail drawer.
- **Multi-Currency Display & Custom FX Rates / 多币种展示与自定义汇率**
  - Switch your primary display currency between **USD, CNY, EUR, GBP, JPY, HKD, and TRY**, with editable exchange rates and one-click reset to defaults.
- **Bilingual UI & Native Magpie Theme / 中英双语与宿主主题融合**
  - Full English and Chinese (`en` / `zh`) UI synced automatically with Magpie's language and light/dark theme tokens (plus manual header toggle), and one-click **Privacy Mask** for safe screenshots.
- **Desktop & `magpie web` Ready / 桌面端与 `magpie web` 远程访问兼容**
  - Respects Magpie's `input.directory` config path (including portable/custom directories), supports `window.magpie.service` reverse proxying under `magpie web`, and uses strict sandbox-safe interactions.

---

## Installation / 安装方式

```bash
# Install from the Magpie community market / 从 Magpie 社区市场安装
magpie plugin add @magpie-community/page-account-map

# Or install directly from GitHub / 或直接从 GitHub 仓库安装
magpie plugin add github:huangguang1999/magpie-account-map
```

After installation, open **Plugins → Billing (账单)** in the Magpie sidebar.

### Plugin Options / 插件选项

Default local loopback port is `3507`. If `3507` is in use on your machine, change it via:

```bash
magpie plugin options @magpie-community/page-account-map '{"port": 3508}'
```

### Sync Between Computers / 多台电脑同步

To use one ledger on several computers, give each of them a sync folder with the `syncDir` option. No server is involved: each computer writes only its own file (`<machine id>.json`, its whole ledger) into the folder, and something you choose copies the folder's files between the computers. Each time the page reads the ledger (when it opens, every minute while it is on screen, and when you come back to it), the plugin merges the other computers' files item by item, and an open page redraws when something changed: the latest edit of a card, billing account, subscription, payment or device wins, and deletions reach the other computers too. A computer that was away catches up the next time it reads. Before a merge or a replace removes anything on a computer, its `ledger.json` is copied to `backups/` next to it (the newest 10 are kept). Replacing, loading demo data and clearing all data reach every computer as well; to bring a backup back everywhere, paste it into **Settings → Replace Import**.

`syncDir` is a folder path; `~/` is your home folder and a relative path is inside the plugin's data folder, so `"sync"` means `<magpie-config-dir>/magpie-account-map/sync`. Leave it empty to turn sync off. Keep the `port` in the same JSON if you changed it:

```bash
magpie plugin options @magpie-community/page-account-map '{"syncDir": "sync"}'
```

Any tool that copies files works (a Dropbox or Syncthing folder, a mounted drive). [`scripts/sync-over-ssh.sh`](scripts/sync-over-ssh.sh) does it over SSH with `rsync`: it sends this computer's file to the other computer and brings the others' back, and prints nothing unless something fails. Run it every few minutes on one of the computers, for example with launchd or cron:

```bash
scripts/sync-over-ssh.sh ~/.config/magpie/magpie-account-map/sync other-mac:.config/magpie/magpie-account-map/sync
```

**Settings → Sync Between Computers** shows this computer, the sync folder, when each other computer last wrote, and any file that couldn't be read. Don't copy `machine.json` from one computer to another: it holds the computer's sync identity.

---

## Getting Started / 快速上手

When opening an empty ledger, the onboarding banner gives you three quick starts:

1. **Import routed Magpie accounts**: discover accounts already configured in your local Magpie instance in one click, then attach payment cards or billing accounts.
2. **Add a subscription manually**: click **+ Add** in the top bar to add a payment card and bind subscriptions directly (or through an App Store / Google Play billing account).
3. **Load Demo Data**: explore all views (Cards & Links, Topology, Subscriptions, Timeline, Renewals & Devices) with sample bilingual data, and clear anytime in **Settings**.

---

## Privacy & Security / 隐私与安全

- **Strictly local storage**: your ledger is stored locally at `<magpie-config-dir>/magpie-account-map/ledger.json` (typically `~/.config/magpie/magpie-account-map/ledger.json`, file mode `0600`), with backups in `backups/` beside it. Zero telemetry and no cloud service. With `syncDir` set, it also writes its own copy of the ledger into that folder (`0600`, folder `0700`) and reads the other computers' copies there; where those files travel is up to the tool you pick.
- **No secrets stored**: only tracks subscription metadata, renewal days, prices, and optional card last-4 digits — never passwords, CVVs, full card numbers, or OAuth tokens.
- **Loopback & per-boot key isolation**: always listens on `127.0.0.1` and serves only connections from this computer; every `/api/*` request requires a per-boot cryptographic `X-Plugin-Key` injected into the page, enforces strict origin checks, refuses non-loopback `Host` headers (DNS-rebinding protection), and runs cleanly inside `<iframe sandbox="allow-scripts">`. Inside Magpie it reads no `HOST` / `PORT` / `PAGE_KEY`-style environment variables.
- **Reads nothing secret from Magpie**: the only thing it asks Magpie is the gateway's quota list; it never opens `providers.json` or any other Magpie file.
- **Ledger safety**: a `ledger.json` that can't be read or parsed is left untouched and every write is refused until it is fixed or moved away; concurrent edits are applied one after another, so none is lost.

---

## Development & Testing / 开发与测试

```bash
# Run unit & server integration tests (Node 20+ built-in test runner, zero dependencies)
npm test

# Run standalone local server (default http://127.0.0.1:3507).
# Only this standalone mode reads PORT, GATEWAY / MAGPIE_GATEWAY, MAGPIE_KEY and SYNC_DIR.
node server.mjs
```

### Publishing to the Magpie Community Market / 发布到 Magpie 社区市场

1. Push this repository to a public GitHub repository and add the **`magpie-plugin`** repository topic (auto-discovered in Magpie's Plugins market).
2. Optionally publish to npm (`npm publish`) or submit a listing entry with `"kind": "page"` to [`magpie-community/plugins`](https://github.com/magpie-community/plugins).

## License

[MIT](./LICENSE)
