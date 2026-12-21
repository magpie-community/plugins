<p align="center">
  <a href="#%E4%B8%AD%E6%96%87%E7%89%88"><b>中文</b></a> ·
  <a href="#english"><b>English</b></a>
</p>

# spatialmind-auth · 中文版

[Magpie](https://usemagpie.ai) / [OpenCode](https://opencode.ai) 的 provider 插件，登录
[SpatialMind](https://www.daspatial.com/products/SpatialMind/)（本地质空 AI 桌面应用，云端
`spatial-mind.daspatial.com`），让 magpie 可以：

- **每日签到**：打开 Daily check-in 开关（Settings → Usage → Plugins）后，magpie 每个北京时间日为每个账号
  按一次签到，结果显示在账号的 Usage 卡片上；Settings 里的 *Check in now* 按钮可立即签到。
- **积分余额**：账号的积分余额显示为 Usage 卡片上的积分钱包窗口，来自 `GET /api/billing/credits/balance`。

本插件**不提供任何聊天模型**——SpatialMind 自己没有可给出的模型；此包只做登录、签到和余额。（非官方。）

## 安装

```sh
magpie plugin add github:xxlovewei/spatialmind-magpie
magpie plugin login spatialmind
```

在应用里，Plugins › Discover 会列出它；安装后登录即可。

## 登录方式

浏览器 OAuth（PKCE），对接 SpatialMind 管理端
（`https://spatial-mind.daspatial.com/api/admin`），使用与桌面端相同的 `spatialmind-desktop`
client，回调落在本机回环 `http://127.0.0.1:<port>/callback`。令牌由 magpie（宿主）保管，本插件
不向磁盘写任何内容。

## 接口

桌面端的本地网关会把这些请求连同用户 JWT 转发给管理端；本插件持有 access token，直接调用管理端
同名路径。响应是 `{success, code, data}` 信封，插件取 `.data`。

| 动作 | 端点 | 返回 |
|---|---|---|
| 签到状态 | `GET /api/billing/rewards/checkin/status` | `{enabled, checkedIn, todayCredits, streakDays, …}` |
| 执行签到 | `POST /api/billing/rewards/checkin` | `{alreadyCheckedIn, credits, streakDays, …}` |
| 积分余额 | `GET /api/billing/credits/balance` | `{availableBalanceCredits, …}` |

## 签到结果

`claimed`（刚签到成功）、`done`（今天已签）、`inactive`（平台当前无签到活动）、`failed`。当天只重试
`failed`。

## 说明

- 非官方：签到接口契约是从桌面端自身流量与管理端 API 读出的。这类“自动点击平台每日活动”的自动化
  可能不符合 SpatialMind 的使用条款——使用前请自行确认其条款。
- MIT 许可。

---

# spatialmind-auth · English

A [Magpie](https://usemagpie.ai) / [OpenCode](https://opencode.ai) provider plugin that signs in to
[SpatialMind](https://www.daspatial.com/products/SpatialMind/) (a local geospatial AI desktop app, cloud at
`spatial-mind.daspatial.com`) so Magpie can:

- **Daily check-in**: with the Daily check-in switch on (Settings → Usage → Plugins), Magpie presses
  SpatialMind's check-in once a Beijing day per account, and the result shows on the account's Usage card.
  The Settings button ("Check in now") asks right away.
- **Credit balance**: the account's credit balance appears as a wallet window on the Usage card, from
  `GET /api/billing/credits/balance`.

It serves **no chat models** — SpatialMind has none of its own to give; this package is only the sign-in,
check-in and balance. (Unofficial.)

## Install

```sh
magpie plugin add github:xxlovewei/spatialmind-magpie
magpie plugin login spatialmind
```

In the app, Plugins › Discover lists it; install, then sign in.

## How it signs in

Browser OAuth (PKCE) against SpatialMind's admin (`https://spatial-mind.daspatial.com/api/admin`), using the
same `spatialmind-desktop` client the desktop app uses, with a loopback redirect on `http://127.0.0.1:<port>/callback`.
Magpie (the host) keeps the tokens; this package writes nothing to disk.

## Endpoints

The desktop app's local gateway proxies these to the admin with the user's JWT; holding the access token, this
plugin calls the admin paths directly. Responses are a `{success, code, data}` envelope; the plugin unwraps `.data`.

| Action | Endpoint | Result |
|---|---|---|
| Check-in status | `GET /api/billing/rewards/checkin/status` | `{enabled, checkedIn, todayCredits, streakDays, …}` |
| Check in | `POST /api/billing/rewards/checkin` | `{alreadyCheckedIn, credits, streakDays, …}` |
| Credit balance | `GET /api/billing/credits/balance` | `{availableBalanceCredits, …}` |

## Check-in outcomes

`claimed` (checked in now), `done` (already today), `inactive` (no check-in event on the platform now),
`failed`. Only `failed` is retried the day.

## Notes

- Unofficial: the check-in contract was read off the desktop app's own traffic and its admin API. A
  "press the platform's daily activity button" automation like this may be against SpatialMind's terms —
  check their terms before using it.
- MIT licensed.