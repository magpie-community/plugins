# magpie-scnet-proxy

超算互联网（SCNet）的 magpie 反代插件：把 `https://api.scnet.cn/api/llm/v1`
这套 OpenAI 兼容网关接进 magpie，**不依赖超算的桌面客户端**。

- 登录三种：手机号 + 短信验证码、账号 + 密码、粘贴 API Key
- 额度进度条：直接读账号的免费额度（剩余 / 总量 tokens、到期时刻）
- 每日福利自动领取：客户端「活动福利」里能领的一次性领完
- 模型 31 个：GLM-5.4 / DeepSeek-V4.1-Flash-1017 / Qwen4-Max / MiniMax-M4 /
  Kimi-K3.1-Pro / SCNet-Max 等，上下文 1M、输出 128K

## 安装

```bash
magpie plugin add @johorion/magpie-scnet-proxy
magpie plugin login scnet-proxy
```

## 登录方式

| 方式 | 上游接口 |
| --- | --- |
| 手机号 + 短信验证码 | `POST /ac/api/auth/sendDesktopClientPhoneCode.action`（`phoneNum`）<br>`POST /ac/api/auth/loginDesktopClientByPhoneCode.action`（`messageCode`，需带回发码响应的 Cookie） |
| 账号 + 密码 | `POST /ac/api/auth/loginDesktopClient.action` |
| API Key | 控制台 Token Plan 页的 `sk-…`，直接填 |

前两种登录后，插件会自动换一把**活动 API Key**：

```
POST /acx/llm/api-key/createActivityApiKey  {}
→ { "apiKey": "sk-…", "baseUrl": "https://api.scnet.cn/api/llm/v1" }
```

模型请求只认这把 `sk-`。网页会话里的 JWT 直接当 Bearer 用会被网关判
`401 Authentication Failed` —— 这是实测踩出来的，别改回去。

## 额度进度条

`auth.usage` 读这两个接口，字段按 magpie 的窗口契约给全（`used` 决定能不能画条）：

```
GET  /acx/llm/account/config/status                      → accountId
POST /acx/charge/account/llmapi/resource/list/statistics → data.list[]
     resourceId / purchaseCount(总量) / balance(剩余) / expireTime / status
```

实测输出（2026-12-08）：

```
额度             129,999,720 / 130,000,000 tokens · 剩余 100%   至 2026-12-15
GLM-5.3-Flash     99,999,932 / 100,000,000 tokens · 剩余 100%   至 2027-01-07
SCNet-Max         29,999,788 /  30,000,000 tokens · 剩余 100%   至 2026-12-15
```

`accountId` 优先从 `config/status` 取：`cluster-user-detail` 只对「有算力集群归属」
的账号返回数据，纯模型账号会返回空数组。

## 每日福利自动领取

`auth.checkin` 走这条链，magpie 打开「每日自动签到」后每天跑一次：

| 步骤 | 接口 |
| --- | --- |
| 换 web 会话 | `POST /ac/api/auth/loginDesktopClientByToken.action` |
| 活动列表 | `POST /acx/operation/market/activity/published/list`（`clientActivity` / `enable`） |
| 领取状态 | `POST /acx/market/coupon/redeem-status`（`status` 0 = 未领，20 = 已领） |
| 领取 | `POST /acx/market/coupon/claim-and-redeem`（`activityCode`） |

实测两项活动都能领成功，领取后 `status` 由 0 变 20：

- 客户端每日领取Token活动 → SCNet-Max 3000 万 tokens（7 天有效）
- 客户端双十一活动 → GLM-5.3-Flash 1 亿 tokens（至 2027-01-07）

同一账号 30 分钟内不重复打上游；失败原因原样写进签到结果，不谎报已领取。

## 已知边界

- 免费福利只覆盖 SCNet-Max 与 GLM-5.3-Flash。其他模型返回
  `402 Insufficient Balance` 是账号余额问题，不是插件问题。
- 只填 API Key（没有网页会话）时，额度与福利接口都拿不到，`usage` 会明确报
  「需要网页会话」，不会给一个假数字。
- 上游没有 token 用量的查询接口（`/llm/free-credit`、`/llm/usageinfo`、
  `/llm/usage-analysis` 均 404），所以卡片显示的是**发放额度**，不是实时消耗流水。

## 许可

MIT
