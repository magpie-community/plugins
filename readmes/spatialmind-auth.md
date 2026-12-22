<p align="center">
  <a href="README.md"><img src="https://img.shields.io/badge/%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-ab1b2b?style=for-the-badge" alt="简体中文"></a>
  <a href="README.en.md"><img src="https://img.shields.io/badge/English-2da44e?style=for-the-badge" alt="English"></a>
</p>

# 大势智慧SpatialMind自动签到插件

[Magpie](https://usemagpie.ai) / [OpenCode](https://opencode.ai) 的 provider 插件，登录
[SpatialMind](https://www.daspatial.com/products/SpatialMind/)（本地质空 AI 桌面应用，云端
`spatial-mind.daspatial.com`），让 magpie 可以：

- **每日签到**：打开 Daily check-in 开关（Settings → Usage → Plugins）后，magpie 每个北京时间日为每个账号
  按一次签到，结果显示在账号的 Usage 卡片上；Settings 里的 *Check in now* 按钮可立即签到。
- **积分余额**：账号的积分余额显示为 Usage 卡片上的积分钱包窗口，来自 `GET /api/billing/credits/balance`。

本插件**不提供任何聊天模型**——SpatialMind 自己没有可给出的模型；此包只做登录、签到和余额。（非官方。）

## 安装

```sh
magpie plugin add spatialmind-auth
```

或从本仓库安装：

```sh
magpie plugin add github:xxlovewei/spatialmind-magpie
```

在应用里，Plugins › Discover 会列出它；安装后登录即可：

```sh
magpie plugin login spatialmind
```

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