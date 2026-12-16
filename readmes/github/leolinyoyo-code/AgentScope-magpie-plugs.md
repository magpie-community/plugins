# magpie-agentscope-tasks

**AgentScope Platform 每日签到自动化插件 for [Magpie](https://usemagpie.ai/)**

复用你在 Magpie 中**已登录**的 AgentScope 账号（`plugin-auth.json` 里的 `agentscope*` 条目），每天定时执行：

1. 用保存的账号密码**真正登录一次** → 平台记「每日登录 +1 贡献值」
2. 核对贡献值流水确认 `daily_login` 已入账
3. 自动领取所有可领取的活动礼包（如 1024 程序员节 Credits 礼包）
4. 可兑换贡献值达到阈值时自动兑换成 Credits（**10 贡献值 = 100 Credits**，单次 10~5000）

**不起 HTTP 服务、不声明 provider**：定时器跑在 magpie 插件宿主进程里，页面直接读写插件自己的状态文件。

## 安装

```bash
magpie plugin add github:leolinyoyo-code/AgentScope-magpie-plugs
```

本地开发：

```bash
magpie plugin add ./AgentScope-magpie-plugs
```

安装后在 magpie「插件管理」里把本插件关掉再打开一次（或重启 magpie）以加载新版本。
「供应商」列表里不会出现本插件，属预期行为。

## 前置条件

magpie 里已经登录过至少一个 AgentScope 账号。账号条目形如：

```json
"agentscope":        { "type": "oauth", "accountId": "you@example.com", "email": "...", "password": "...", "access": "...", "refresh": "...", "expires": 0 }
"agentscope#33j515": { ... 第二个账号 ... }
```

本插件只读取 `agentscope` 与 `agentscope#*` 这些键，其它 provider 的条目一律不动。

## 插件页面（直接在 magpie 里操作）

点开插件页即可看到：每个账号今天是否已签到、Credits 余额、可兑换贡献值、最近记录，
可点「立即签到」，可改排程时间 / 兑换阈值 / 自动兑换 / 自动领礼包。

页面跑在 magpie 的沙盒 iframe 里（不能 fetch），所以状态通过宿主写出的
`page/state.js`（`window.__AGENTSCOPE_TASKS_STATE__ = {...}`）每 3 秒读一次；
按钮和设置通过 `magpie.options.set` 写 `options.cmd`，宿主每 2 秒轮询 `plugins.json` 后执行。

## 定时签到

宿主进程每 2 秒 tick 一次：北京时间过了 `settings.at`（默认 `09:00`）且当天还没成功跑过，
就对每个账号依次签到（账号之间间隔 `gapMs`，默认 1500ms）。
当天已成功签到过的账号不会重复跑（重启也不重跑）；失败的账号当天再触发会重试。

设置文件：`<magpie配置目录>/agentscope-tasks/state/settings.json`

```json
{
  "enabled": true,
  "at": "09:00",
  "redeemThreshold": 10,
  "autoRedeem": true,
  "autoClaimCampaigns": true,
  "gapMs": 1500
}
```

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 是否开启每日定时签到 |
| `at` | `"09:00"` | 每天签到时间（北京时间） |
| `redeemThreshold` | `10` | 可兑换贡献值达到该值（且不低于平台 `redeem_min`）时自动兑换；兑换数量取 `min(可兑换贡献值, 今日剩余额度, redeem_max)` |
| `autoRedeem` | `true` | 是否自动兑换贡献值为 Credits |
| `autoClaimCampaigns` | `true` | 是否自动领取可领取的活动礼包 |
| `gapMs` | `1500` | 账号之间的最小间隔（毫秒，≥200） |

## MCP 智能体工具

| 工具 | 说明 |
| --- | --- |
| `agentscope_tasks_status` | 查看账号、今天是否已签到、余额、排程设置 |
| `agentscope_tasks_run` | 立即对所有账号（或指定 `acctKey`）跑一轮签到 |
| `agentscope_tasks_history` | 查看最近签到记录 |
| `agentscope_tasks_settings` | 查看或修改设置（enabled / at / redeemThreshold / autoRedeem / autoClaimCampaigns） |

## 平台接口

| 用途 | 接口 |
| --- | --- |
| 登录 | `POST /api/v1/auth/login {account, password}` |
| 续签 | `POST /api/v1/auth/refresh {refreshToken}`（refresh token 每次轮换） |
| Credits / 可兑换贡献值 | `GET /api/v1/users/me/credits` |
| 活动礼包 | `GET /api/v1/users/me/credits/campaigns`、`POST /api/v1/users/me/credits/campaigns/{code}/claim` |
| 兑换 | `POST /api/v1/users/me/credits/redeem {amount}` |
| 贡献值流水（核对 daily_login） | `GET /api/v1/community/me/contribution/events?page=1&page_size=20` |

## 目录结构

```
index.mjs            插件入口：工具钩子 + 2s tick（排程 + 页面命令）+ 页面状态发布
engine/api.mjs       AgentScope 平台 HTTP 客户端
engine/accounts.mjs  只读 plugin-auth.json 的 agentscope* 账号
engine/store.mjs     plugin-auth.json 原子回写（只改 token 字段，写前复查）
engine/runner.mjs    单账号签到执行器（登录 / 核对 / 领礼包 / 兑换）
engine/schedule.mjs  设置归一化 + 北京时间排程判断
engine/state.mjs     状态目录 / plugins.json 选项读取 / page/state.js 发布
page/                magpie 插件页（index.html / app.js / style.css）
tests/               node --test 单元测试
```

## 开发 / 测试

```bash
node --test tests/*.test.mjs
```

## License

MIT
