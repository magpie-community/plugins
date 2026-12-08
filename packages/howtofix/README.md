# @magpie-community/opencode-howtofix-auth

**HowToFix**（howtofix.id · `https://api.howtofix.id/v1`）的 magpie / OpenCode 供应商插件。
*Provider plugin for magpie / OpenCode. 中文在上，English below.*

---

## 中文

- **多账号**：一个 HowToFix `sk-` key = 一张 magpie 账号卡。
- **一键签到**：用官方 `howtocode checkin`；magpie 原生每天自动签到 + Usage 卡「Check in now」/「一键签到（错峰）」。
- **额度/余额**：信用池（`/api/cli/auth/check`，÷500000=$）+ 套餐上限，**每 10 分钟**刷新（插件侧缓存）。
- **模型**：`GET /v1/models`，按 key 白名单实时列出。

### 依赖
- Node.js **>= 22.19**（howtocode 是 Node 程序）。
- `howtocode`：**首次签到缺它时后台静默安装**（`npm install -g howtocode`，官方包，失败切 `registry.npmmirror.com`）；关闭：`HOWTOFIX_NO_AUTO_INSTALL=1`。

### 安装（本地文件夹）
```bash
magpie plugin add ./packages/howtofix
magpie plugin login howtofix        # 粘贴 sk- key
magpie provider test howtofix
magpie quota
```

### 账号 / 防风控
- 每账号建议一把 key（`howtofix.id/keys`）；同账号多 key 会显示为多卡但**余额按账号共享**。
- 每日额度**按 device id 绑定**：插件给**每个账号独立稳定 agent 目录**（`~/.config/magpie/howtofix-accounts/<sha256(key)>`）隔离 device id，勿共用；签到先 `--status` 再领、账号间抖动；仅本人/家人账号，勿批量刷。

### 签到
- 手动：Usage 卡「Check in now」、`magpie accounts checkin`（全部）、或「一键签到（错峰）」动作（弹提示并在后台错峰签全部）。
- 自动：**Settings → Usage → Plugins** 打开 **HowToFix** 开关（`settings.json` 的 `pluginCheckins`）；`magpie settings set checkinAt 00:01` 设定时门（每天 00:01，或 magpie 启动后约 2 分钟补签）。
- 错峰：账号间串行、默认最小间隔 90s + 0~30s 抖动（`HOWTOFIX_CHECKIN_GAP_MS` / `HOWTOFIX_CHECKIN_JITTER_MS`）。

### 文案（跟随系统 / 可改）
- 插件文案集中在 `index.mjs` 顶部的 `TEXT`（`zh`/`en`），按 **Magpie 的「设置 → 常规 → 语言」** 选择（选「跟随系统」时用系统语言）；也可 `HOWTOFIX_LANG=zh|en` 强制。页面文案同理在 `page/app.js` 的 `TEXT`。

---

## English

- **Multi-account** — one HowToFix `sk-` key = one magpie account card.
- **Daily check-in** — official `howtocode checkin`; magpie runs it daily, plus a **Check in now (staggered)** action on the Usage card.
- **Credit & usage** — credit pool (`/api/cli/auth/check`, /500000 = $) + plan allowance, refreshed every 10 minutes (plugin-side cache).
- **Models** — `GET /v1/models`, per-key allow-list.

### Requirements
- Node.js **>= 22.19** (howtocode is a Node program).
- `howtocode` — **installed silently in the background on first check-in** when missing (`npm install -g howtocode`; falls back to `registry.npmmirror.com`). Disable with `HOWTOFIX_NO_AUTO_INSTALL=1`.

### Install (local folder)
```bash
magpie plugin add ./packages/howtofix
magpie plugin login howtofix       # paste your sk- key
magpie provider test howtofix
magpie quota
```

### Anti-abuse
- One key per account is recommended; several keys of one account share the same balance.
- Daily credit is **bound to the device id**: the plugin gives each account its own stable agent dir so the device id is isolated. Don't share one device across accounts; use only your own/family accounts.

### Check-in
- Manual: **Check in now** on the Usage card, `magpie accounts checkin`, or **Check in now (staggered)** (shows a notice and checks in all accounts in the background).
- Automatic: turn on **HowToFix** under **Settings → Usage → Plugins**; set the gate with `magpie settings set checkinAt 00:01` (daily at 00:01, or ~2 min after magpie starts if it was closed).
- Staggered: serial with a minimum gap (default 90s + 0–30s jitter); tune with `HOWTOFIX_CHECKIN_GAP_MS` / `HOWTOFIX_CHECKIN_JITTER_MS`.

### Texts (follow system locale / editable)
- UI strings live in `TEXT` (`zh`/`en`) at the top of `index.mjs`, chosen by **magpie's Settings -> General -> Language** (Follow system uses the OS locale); force with `HOWTOFIX_LANG=zh|en`. Page strings in `page/app.js` likewise.

## License
MIT (see LICENSE). Check-in approach inspired by LiuLi-Kuang/howtofix-daily-checkin (MIT).
