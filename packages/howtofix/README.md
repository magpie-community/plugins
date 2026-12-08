# @magpie-community/opencode-howtofix-auth

HowToFix（howtofix.id / `api.howtofix.id/v1`）的 **magpie / OpenCode 供应商插件**。

- **多账号**：一个 HowToFix key = 一张 Magpie 账号卡。
- **一键签到**：使用官方 `howtocode checkin`，Magpie 原生每天自动签到 + Usage 卡「Check in now」。
- **额度 / 余额**：信用池 + 套餐额度，**每 10 分钟**刷新一次（插件侧缓存）。
- **模型**：`GET /v1/models`，按 key 白名单实时列出。

> 非官方插件；HowToFix 是第三方网关，稳定性与合规由上游决定。

## 依赖

- Node.js **>= 22.19**（howtocode 本身是 Node 程序，必须先有 Node）
- `howtocode`：**插件首次加载会在后台自动静默安装**（`npm install -g howtocode`，官方包；失败自动切 `registry.npmmirror.com`）。已有则会跳过。
  - 关闭自动安装：设环境变量 `HOWTOFIX_NO_AUTO_INSTALL=1`。
  - 没有 Node ≥ 22.19 时无法自动安装，需先装 Node。

## 安装（本地文件夹，开发/自用）

```bash
magpie plugin add ./packages/howtofix      # 文件夹就地加载，无需发布
magpie plugin login howtofix               # 粘贴 sk- key
magpie provider test howtofix              # 验证连通
magpie quota                               # 看额度
```

## 账号与多账号

- 每个 HowToFix 账号建议**一把 key**（`howtofix.id/keys` 生成，`sk-` 开头）。
- 同一 HowToFix 账号挂多把 key 会在 Magpie 里显示为多张卡，但**余额按账号共享**——请按需使用。
- 多账号各自在 Magpie Providers 里是独立账号卡，可分别启停/切换。

## 防风控（重要）

1. 每日额度**按设备（device id）绑定**：同一设备给多个账号领取会被判异常甚至封号。插件对**每个账号用独立、稳定的 agent 目录**（`~/.config/magpie/howtofix-accounts/<sha256(key)>`）隔离 device id，请勿手动共用同一目录。
2. 签到：先 `--status` 再领取，已签不重复；账号间有 0–3s 抖动。
3. 额度：10 分钟缓存，不随 Magpie 轮询打爆上游。
4. **仅用于你本人 / 家人的真实账号，不要批量刷。**

## 额度刷新策略

- `auth.usage` 内部 10 分钟 TTL 缓存（`index.mjs` 的 `REFRESH_MS`）。
- 想立即刷新：点账号 Usage 卡上的 **「刷新额度」** 按钮（`auth.action`），或 `magpie quota`。

## 一键签到

- 手动：Usage 卡「Check in now」，或 `magpie accounts checkin`（一次全部）。
- 自动：Magpie 原生每天签到，需在 **Settings → Usage → Plugins** 打开 **HowToFix** 开关（对应 `settings.json` 的 `pluginCheckins`）。
- 多账号：`magpie plugin login howtofix` 每执行一次（粘贴一把 key）即新增一个账号；`magpie quota` 会逐个列出。
- **错峰（防风控）**：账号之间**串行且最小间隔**（默认 90s + 0~30s 随机抖动），不会一分钟内全部领取；可用 `HOWTOFIX_CHECKIN_GAP_MS` / `HOWTOFIX_CHECKIN_JITTER_MS` 调整。先 `--status` 再领取，已签不占名额。
- **一键签到（错峰）动作**：Usage 卡上新增按钮「一键签到（错峰）」，点击后立即弹出提示（Magpie 动作提示条）“我们会在三分钟内为您错峰签到，避免同步签到造成风控，三分钟内请不要彻底退出 magpie”，并在后台给所有账号错峰签到。
- **定时**：`magpie settings set checkinAt 00:01`（全局签到门）。行为：每天 00:01（Magpie 运行时），若那时没开则在 Magpie 启动后约 2 分钟补签——即“00:01 或 开启 Magpie 时”。

## 结构

```
package.json          magpie 清单（page/permissions）
index.mjs             provider hooks: config / auth(loader,usage,checkin,action) / provider.models
page/                 用量总览页（可读 usage:summary + providers:list）
docs/DETAIL.md        实现说明
```

## 说明

- Magpie 页面只能读 `usage:summary` / `providers:list`，**读不到账号级余额**；因此**多账号卡片由 Magpie 原生 Providers 账号卡承载**，自研 page 仅作「用量总览」。
- `checkin` 依赖 Node>=22.19 与 `howtocode`；缺失时该账号签到会返回 `inactive` 并在卡片显示原因。

## License

MIT（见 LICENSE）。签到思路参考 `LiuLi-Kuang/howtofix-daily-checkin`（MIT）。
