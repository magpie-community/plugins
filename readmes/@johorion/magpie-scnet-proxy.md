# magpie-scnet-proxy

超算互联网（SCNet）的 magpie 供应商插件：把 `https://api.scnet.cn/api/llm/v1` 这套 OpenAI 兼容网关接进 magpie。

- 登录四种：手机号 + 短信验证码、账号 + 密码、从本机超算客户端导入、粘贴 API Key
- **登录续期**：照桌面客户端 4.1.0 的做法，会话到期前自动续，不用天天重新登录
- 额度进度条：直接读账号的免费额度（剩余 / 总量 tokens、到期时刻）
- 每日福利自动领取
- 模型 31 个：GLM-5.4 / DeepSeek-V4.1-Flash / Qwen4-Max / MiniMax-M4 / Kimi-K3.1-Pro / SCNet-Max 等

## 安装

```bash
magpie plugin add @johorion/magpie-scnet-proxy
magpie plugin login scnet-proxy
```

## 登录方式

| 方式 | 上游接口 | 能否静默续期 |
| --- | --- | --- |
| 手机号 + 短信验证码 | `POST /ac/api/auth/sendDesktopClientPhoneCode.action` → `loginDesktopClientByPhoneCode.action` | 会话期内可以；短信本身不能重放 |
| 账号 + 密码 | `POST /ac/api/auth/loginDesktopClient.action`（密码 RSA 加密） | **可以**，存的是 RSA 密码密文，过期后自动重登 |
| 从本机客户端导入 | 读 `%APPDATA%\scnet-client\config.json` 的 `accessToken` | 可以，客户端续过后导入就是新的 |
| API Key | 控制台 Token Plan 页的 `sk-…` | 不需要（它是长期 key） |

前三种网页登录之后，插件会再换一把**活动 API Key**：

```
POST /acx/llm/api-key/createActivityApiKey  {}
→ { "apiKey": "sk-…", "baseUrl": "https://api.scnet.cn/api/llm/v1" }
```

模型请求只认这把 `sk-`；网页 JWT 直接当 Bearer 用会被网关判 401。

## 登录续期怎么做的

照客户端源码（`dist-electron/main/index.js` 的 auth 模块）原样搬过来，三条链依次尝试：

1. **滑动会话**：`GET /acx/user/users/current-user-info?includeToken=true&refresh=true`，`Token` 头带当前 JWT，
   响应 `data.token` 就是续过的 JWT（客户端 `M()` 就是这句）。
2. **换票**：`POST /ac/api/auth/loginDesktopClientByToken.action`，body `{desktopToken:<当前 JWT>}`。
3. **静默重登**：账号密码登录时把 RSA 密码密文存进账号 metadata，过期后
   `POST /ac/api/auth/loginDesktopClient.action`，body `{username, password:<密文>, encrypted:true, isSevenDaysValidity:true}`。

插件把 `expires` 设成 JWT 的 `exp`，`refreshLead` 5 分钟 —— magpie 到点自己调 `auth.refresh`，
不用发请求触发。额度/福利接口撞到 401 时也会就地续一次再重试，并把新会话写回账号。

三条都失败才是真的失效（`signIn: "expired"`），这时才需要重新登录。

## 每日福利

`auth.checkin` 走客户端 4.3.0 的同一套接口：

1. 活动列表 `published/list` → 领取状态 `redeem-status` → 领取 `claim-and-redeem`
   （「每日免费领 3000 万 Tokens · SCNet-Max · 7 天」就是活动 `8pL1aTrZ`）；
2. 固定券 `POST /acx/market/coupon/activity/redeem`：`2kFHnfgb` 的 couponCode 是
   BIOS 序列号按 `AES-128-ECB("1234567890abcdef")` 加密的 hex，`4BORvkfC` 不带 couponCode；
   返回 `1001` 表示已领过，记进结果但不算失败。

magpie 打开「每日自动签到」后每天跑一次；同一账号 30 分钟内不重复打上游，失败原因原样写进签到结果。

## 已知边界

- 免费福利只覆盖 SCNet-Max 与 GLM-5.3-Flash；其它模型 402 是账号余额问题。
- 纯 API Key 登录看不到额度明细与福利（没有网页会话），卡片会直说，不给假数字。
- 上游没有 token 用量查询接口，卡片显示的是**发放额度**，不是实时消耗。

## 许可

MIT
