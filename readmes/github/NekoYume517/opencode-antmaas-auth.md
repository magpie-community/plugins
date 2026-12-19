# opencode-antmaas-auth

蚂蚁数科 **MaaS**（[maas.antdigital.com](https://maas.antdigital.com)）的 magpie 账号型供应商插件。与只存 API Key 的 `mayimaas2all` 不同，本插件按**账号会话**管理：登录、额度、API Key、邀请码都在 magpie 里完成。

## 接口梳理（逆向结果）

控制台（Cookie 会话）与 relay（OpenAI 兼容）是两条通道：

| 用途 | 接口 |
|---|---|
| 用户信息 | `GET /onexapi/common/spi/userInfo` |
| 登录地址 | `GET /onexapi/common/spi/authUrl` → `https://auth.cloud.alipay.com/#/cloudauth/login` |
| 登录/登出配置 | `GET /onexapi/common/spi/configs`、`/configs-login` |
| 空间列表 | `GET /api/v1/projects` |
| API Key 列表/创建 | `GET/POST /api/v1/user-tokens/{spaceId}` |
| API Key 改名/启停/删除/重置 | `PUT /api/v1/user-tokens/{tenantId}/{tokenId}`、`/status`、`/reset`、`DELETE` |
| Token Plan 方案 | `GET /api/v1/coding-plan/specs` |
| Token Plan 额度 | `GET /api/v1/coding-plan/quota` |
| Token Plan 账单 | `GET /api/v1/coding-plan/bills` |
| Coding Plan 专用 Key | `GET /api/v1/coding-plan/apikey`、`POST .../lookup|quota|modify|provision|release` |
| 邀请码概要与绑定 | `GET /api/v1/referral/summary`、`GET /api/v1/referral/prompt`、`POST /api/v1/referral/bind` |
| 积分方案 | `GET /api/v1/agent-credit/specs`、`/check-purchased` |
| 用量概览 | `GET /api/v1/usage/overview`、`/trend`、`/model-list` |
| Relay 模型列表 | `GET https://maas-api.antdigital.com/v1/models?limit=100&after_id=...` |
| Relay 对话 | `POST https://maas-api.antdigital.com/v1/chat/completions` |

### 登录授权

- 控制台没有 OAuth/device flow；`/onexapi/common/spi/*` 用的是 **AntCloud IAM Cookie 会话**。
- 未登录时控制台接口返回 `403 {"errorCode":10002,"errorDetail":"[AntCloudIamClientImpl] verifyUserSession failed"}`。
- 登录页：`https://maas.antdigital.com` 会自动跳到 `auth.cloud.alipay.com`，登录后浏览器拿到 Cookie。
- 所以插件登录需要把控制台的 **Cookie** 交给 magpie（从浏览器 F12 → Network 任意 `/onexapi` 请求复制 `Cookie` 头即可）。

### 创建 API Key

```text
POST /api/v1/user-tokens/{spaceId}
body: {
  tokenName: "magpie-xxx",
  tokenType: "BY_AMOUNT",     // 或 "BY_CREDIT"
  description: "magpie",
  useDefaultProject: true
}
→ data.tokenValue 就是 relay 用的 sk-... Key
```

### 额度

`GET /api/v1/coding-plan/quota` 返回套餐窗口（小时/天/周/月，含 used/total/reset）；
`GET /api/v1/coding-plan/specs` 可看各档位限制，例如免费版：

```text
5 小时内 100 次 / 每周 1000 次
```

另有 `agent-credit`（按积分）方案，`creditAmount` 为积分值。

### 邀请码

- 我的邀请码：`GET /api/v1/referral/summary` → `{referralCode, inviteUrl, invitedCount, earnedCredit, recentRecords}`
- 邀请页：`https://maas.antdigital.com/invite/{referralCode}`
- 填写邀请码：`POST /api/v1/referral/bind { referralCode }`

## 安装

```powershell
magpie plugin add D:\code\opencode-antmaas-auth
magpie plugin login antmaas
```

登录方式三选一：

1. **一键浏览器登录（推荐）**：插件自动启动一个 Chromium 系浏览器（Edge/Chrome/Brave/Chromium）打开 MaaS 控制台，
   你在窗口里完成支付宝 SSO 扫码/手机号登录即可，插件会自动读出登录后的 Cookie 并建/复用 API Key，**不用手动抓 Cookie**。
   不依赖 Playwright（登录页有风控，必须正常窗口），用的是 magpie 自带的浏览器运行时（CDP + SQLite）。
2. **MaaS 控制台登录（粘贴 Cookie）**：登录 maas.antdigital.com，F12 → Network 找任意 `/onexapi` 请求复制 `Cookie` 头，粘进插件。
3. **MaaS API Key**：只填 API Key，可用于聊天和模型列表，但读不到额度（没有控制台会话）。

### 多账号与续期

- 每个账号（按 `userId`）各自一份浏览器 profile（`%LOCALAPPDATA%\magpie\antmaas-browser-<hash>`），互不串 Cookie。
- **新登录**用全新的一次性 profile，登录成功后才按账号归档；同一账号重新登录会**替换**旧 profile，旧 Cookie 随之清掉。
- **续期**（`auth.refresh`）用该账号自己的 profile + 把它自己的 Cookie 注入无头浏览器，打开控制台重新拿回 `authorization`，不会用到别的账号的会话。

## 与 mayimaas2all 的区别

| | mayimaas2all | opencode-antmaas-auth |
|---|---|---|
| 供应商 id | `mayimaas` | `antmaas` |
| 账号类型 | 只有 API Key | 账号 Cookie + API Key |
| 额度/套餐 | 无 | `auth.usage` 输出套餐窗口 |
| 创建 API Key | 无 | 登录时自动创建 `magpie-...` |
| 邀请码 | 无 | `_internal.referralSummary/referralBind` |

## 验证

```text
provider id: antmaas
models: 80（用现有 API Key 实测 /v1/models 分页）
```

## License

MIT
