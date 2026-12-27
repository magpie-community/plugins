<h1 align="center">厦小智 × Magpie</h1>

<p align="center">
  <a href="https://github.com/Nana7mi0721/xiaxiaozhi/actions/workflows/ci.yml"><img src="https://github.com/Nana7mi0721/xiaxiaozhi/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Nana7mi0721/xiaxiaozhi?style=flat-square&amp;color=2ea44f" alt="License"></a>
  <a href="https://github.com/Nana7mi0721/xiaxiaozhi/releases"><img src="https://img.shields.io/github/v/release/Nana7mi0721/xiaxiaozhi?style=flat-square&amp;color=00a9a5" alt="Release"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20.4-339933?style=flat-square&amp;logo=node.js&amp;logoColor=white" alt="Node.js 20.4+">
  <img src="https://img.shields.io/badge/Magpie-Plugin-1677ff?style=flat-square" alt="Magpie Plugin">
</p>

<p align="center">
  将厦小智（XiaXiaoZhi / FuXiaoZhi）接入 Magpie 的反代插件<br>
  厦大企业网页登录 · 模型对话 · 每日签到 · 余额显示
</p>

---

## ✨ 项目简介

厦小智 Magpie 插件把厦小智的模型与账号能力接入 Magpie：既可以使用本机厦小智客户端的登录态，也可以在浏览器中通过厦门大学统一身份认证或手机号短信验证码登录，在 Magpie 中直接选择模型对话，并查看活动算力余额、月度 Token 额度与个人套餐算力豆，一键领取每日福利。

插件同时支持本地与云端两种后端，并通过 `backendMode` 选择：默认 `auto` 会在本机厦小智客户端服务（`127.0.0.1:18530`）已运行时优先走本地服务，未运行时自动使用厦小智云端服务 `https://fxz.cmfj-ai.com`；插件不会自动启动客户端。企业网页登录与平台模型反代均可在纯云端模式下工作：平台模型由插件使用已登录凭据做 MAC 签名后直连云端模型网关，无需创建本地 API 令牌。登录凭据保存在 Magpie 自己的数据目录中，不修改厦小智客户端数据库，也不会把凭据发送给第三方。

## 🧩 功能特性

| 能力 | 说明 |
| --- | --- |
| 🔐 三种登录方式 | 厦大企业网页登录（统一身份认证）、短信验证码登录、读取本机客户端登录态；前两种无需安装或启动客户端 |
| 💬 OpenAI 兼容对话 | 平台模型经厦小智云端模型网关直连转发（MAC 签名，无需 API Key），个人套餐模型直连杭研网关；支持流式输出、图片输入与工具调用 |
| 🎁 每日签到 | 自动判定新人福利 / 每日福利状态，处理同日互斥与并发锁，返回 `claimed` / `done` / `ineligible` / `inactive` 等结果与上海时区次日零点重置时间；支持 Magpie 设置中的每日自动签到、签到时间与立即签到 |
| 📊 余额与用量 | 展示活动赠送算力、月度 Token 额度、个人套餐算力豆，以及累计领取和已用数量 |
| 🚀 双后端 / 三档模式 | 默认 `auto`：本机 `127.0.0.1:18530` 已运行时用本机，否则切换云端 `https://fxz.cmfj-ai.com`；也可强制 `local` 或 `remote`；不会自动启动客户端 |
| 🛡️ 隐私优先 | 凭据仅保存在 Magpie 的 `plugin-auth.json`；日志不输出令牌、MAC 密钥、手机号或验证码 |

## 🚀 快速开始

### 环境要求

- Magpie 桌面端（Windows 10 / 11）
- 厦小智桌面客户端为可选项：安装后可复用本机登录态并使用本地后端；未安装时插件会自动使用厦小智云端服务
- 纯云端模式不依赖厦小智桌面客户端，插件核心逻辑跨平台可用
- 厦大企业用户只需能打开厦门大学统一身份认证页面，无需预先安装或登录厦小智客户端

### 安装插件

直接从 GitHub 安装：

```powershell
magpie plugin add github:Nana7mi0721/xiaxiaozhi
```

或从本地仓库目录安装：

```powershell
magpie plugin add .
```

也可以在 Magpie 的插件页面选择本地目录安装。若终端找不到 `magpie` 命令，请改用 Magpie 安装目录下 `magpie.com` 的完整路径。

### 登录账号

```powershell
magpie plugin login xiaxiaozhi
```

也可以在 Magpie 桌面端的供应商 / Providers 页面找到「厦小智」并登录：

1. **厦大企业网页登录**：选择「网页登录（厦大企业 / 短信验证码）」→「前往厦门大学统一身份认证」，在浏览器中完成学校登录。首次使用可能需要绑定手机号。全程无需安装或启动厦小智客户端。
2. **短信验证码登录**：同一网页登录页切换到「短信验证码」标签，输入手机号和验证码即可。
3. **读取本机厦小智登录态**：复用已经登录的厦小智客户端账号，适合客户端已登录的情况。

### 选择模型

登录后，在 Agent 中选择 `xiaxiaozhi/<model-id>`，例如：

```text
xiaxiaozhi/aq-gateway-deepseek-v4-flash_xiamendx
```

模型列表会从厦小智动态读取；读取失败时自动回退到内置的 23 个模型快照。

## 📖 使用指南

### 登录与会话

- **厦大企业网页登录**：插件生成 PKCE 校验参数，向厦小智云端创建企业认证事务，再跳转厦门大学统一身份认证；学校认证完成后由云端回调本机 `127.0.0.1` 登录页（使用 `18500`–`18570` 中已登记的端口），插件换取厦小智登录凭据。首次登录若云端要求绑定手机号，页面会引导完成短信验证。
- 企业登录与短信登录成功后，登录凭据只写入本机 Magpie 的 `plugin-auth.json`，不会写入厦小智数据库。
- 平台模型（`aq-gateway-*`）统一由插件使用已登录凭据的 MAC 签名直连厦小智云端模型网关 `https://fxz.cmfj-ai.com/v1/fxz/completions`，无需创建或维护本地 API 令牌；本机是否运行客户端都不影响平台模型调用。
- 企业登录在云端换票后会调用企业认证事务的 `ack` 接口确认事务，确保会话按 7 天有效期保持有效。
- 登录页与插件日志均不会输出访问令牌、MAC 密钥、手机号或验证码。

### 每日签到与福利领取

插件实现了 Magpie 的 `checkin` 钩子。在 Magpie 中触发厦小智账号签到即可领取当日福利：

- 支持 Magpie 设置中的「每日自动签到」：可按供应商（厦小智）与账号单独开关，选择跟随全局或单独设置签到时间，也可以在设置中点击「立即签到」。
- 自动识别新人福利与每日登录福利；同一天两者存在互斥规则，重复领取会映射为 `done`（今日已领取）。
- 结果遵循 Magpie 签到钩子约定：`claimed`（成功后返回获得算力 `credit`）、`done`（今日已领取并返回 `until`）、`ineligible`、`inactive`；登录失效时返回 `failed` 并标记 `signIn: "expired"`。
- 并发调用带互斥锁，确保同一天只领取一次。
- 领取成功后会清理余额缓存，并返回北京时间（`Asia/Shanghai`）次日零点作为下次可领取时间。
- 参考 WorkBuddy 插件实践：请求校验失败、网络或上游暂时不可用等异常会抛出给 Magpie，由 Magpie 按短暂退避重试，而不是把账号当日状态直接记为失败。

### 余额与用量

Magpie 会通过插件的 `usage` 钩子显示以下信息：

| 展示项 | 数据来源 | 说明 |
| --- | --- | --- |
| 活动赠送算力 | 活动账户汇总接口 | 余额、累计领取、已用数量 |
| 月度额度 | Token 账号接口 | 本月已用 / 月度上限与重置时间；无上限时显示本月已用 Token |
| 个人套餐算力豆 | 杭研余额接口 | 个人套餐可用算力豆余额 |

余额单位遵循账号接口返回的 `quotaDisplayUnit` / `quotaUnit`：当单位为 `Token` 时显示原始 Token；当单位为 `算力豆` 时按 `cloudPowerExchangeRate` 换算。

### 模型路由

| 类型 | 模型 ID | 上游链路 | 能力与限制 |
| --- | --- | --- | --- |
| 平台模型 | `aq-gateway-*` | 厦小智云端模型网关 `https://fxz.cmfj-ai.com/v1/fxz/completions`（MAC 签名直连，无需 API Key） | 消耗活动赠送算力；支持图片；不提供标准工具调用；保留 `reasoning_content` 并适配为 OpenAI 格式；通过 `conversationId` 维护上下文 |
| 个人套餐模型 | `lingxi-hangyan-*` | 杭研 OpenAI 兼容网关，默认 `https://ai.soho.komect.com/ai/llm/gw/v1/chat/completions` | 消耗个人套餐算力豆；支持流式输出、标准工具调用与多模态（按模型目录标记） |

平台模型使用厦小智自己的聊天链路，因此：

- 请求会按会话 ID 映射为 `conversationId`（`magpie-s-<32位hex>`，由 Magpie 会话 ID 的 SHA-256 派生），只向厦小智聊天链路发送当前轮的 `system` 和最新用户消息；历史上下文由厦小智会话保存。
- 标准 `tools`、`tool_choice` 等字段会被移除；`tool` 角色消息会转换为用户消息中的工具结果文本。
- 若上游返回空内容，插件会返回可读错误或流式提示，而不是静默结束。

个人套餐模型需要先在厦小智中开通个人套餐并保有算力豆；如果算力豆耗尽，插件会返回明确的 403 提示并保持厦小智账号登录状态。

## ⚙️ 配置

### Magpie 插件开关

在 Magpie 的供应商 / 插件选项中可直接切换：

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `debug` | 关闭 | 输出脱敏后的请求路径、状态码与错误摘要 |

```powershell
magpie plugin options xiaxiaozhi
magpie plugin options xiaxiaozhi '{"debug": false}'
```

### 高级配置项

以下配置项可通过传入插件选项对象覆盖：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `backendMode` | `auto` | 后端模式：`auto` 本机服务已运行时用本机、否则使用云端；`local` 登录/模型目录/余额等接口只用本机（平台模型对话仍直连云端网关）；`remote` 只用云端（不会自动启动客户端） |
| `backendURL` | `http://127.0.0.1:18530` | 厦小智本地服务地址 |
| `remoteBackendURL` | `https://fxz.cmfj-ai.com` | 厦小智云端服务地址，供 `auto` 回退与 `remote` 模式使用 |
| `enterpriseBaseURL` | 同 `remoteBackendURL` | 企业登录接口基址 |
| `enterpriseTenantKeyword` | `厦门大学` | 企业目录搜索关键词 |
| `enterpriseTenantId` | `10` | 搜索失败时回退使用的企业租户 ID |
| `allowRemoteBackend` | `false` | 仅控制 `backendURL` 是否允许非回环地址；`remoteBackendURL` 默认可为 HTTPS 云端 |
| `networkProfile` | `school` | 登录与接口请求使用的网络配置标识 |
| `usageCacheMs` | `20000` | 余额缓存时间（毫秒） |
| `catalogCacheMs` | `300000` | 模型目录缓存时间（毫秒） |
| `requestTimeoutMs` | `20000` | 服务请求超时（毫秒） |
| `debug` | `false` | 是否输出调试日志 |

```json
{
  "backendMode": "auto",
  "backendURL": "http://127.0.0.1:18530",
  "remoteBackendURL": "https://fxz.cmfj-ai.com",
  "enterpriseBaseURL": "https://fxz.cmfj-ai.com",
  "enterpriseTenantKeyword": "厦门大学",
  "enterpriseTenantId": "10",
  "allowRemoteBackend": false,
  "networkProfile": "school",
  "usageCacheMs": 20000,
  "catalogCacheMs": 300000,
  "requestTimeoutMs": 20000
}
```

## 🏗️ 工作原理

```mermaid
flowchart LR
  Agent["Agent / Magpie"] --> Plugin["厦小智插件<br/>OpenAI 兼容 fetch"]
  Plugin -->|"auto：本机服务已运行"| Local["厦小智本地服务<br/>127.0.0.1:18530"]
  Plugin -->|"auto 回退 / remote / 平台模型 MAC 直连"| Cloud["厦小智云端<br/>fxz.cmfj-ai.com"]
  Plugin -->|"个人套餐 lingxi-hangyan-*"| Hangyan["杭研 OpenAI 兼容网关"]
  Local --> Client["厦小智桌面客户端（已启动）"]
  Cloud --> Enterprise["厦门大学统一身份认证"]
```

- **登录**：企业登录通过云端企业认证接口与厦门大学统一身份认证完成，短信登录通过厦小智认证接口完成；本机有客户端时也可直接读取其登录态。
- **对话**：Magpie 将 OpenAI 兼容请求交给插件自定义 `fetch`，插件按模型前缀路由：平台模型统一使用 MAC 签名直连云端的 `/v1/fxz/completions`（无需本地 API Key，也不受 `backendMode: local` 影响；本机客户端不提供该接口），个人套餐模型直连杭研网关。
- **余额 / 签到**：插件调用厦小智活动与账户接口，并在返回 Magpie 前转换为统一用量窗口与签到结果；支持 Magpie 的每日自动签到与立即签到。

## 🔒 安全与隐私

- 登录凭据仅保存在本机 Magpie 数据目录的 `plugin-auth.json`。
- 企业登录使用 PKCE（`S256`）与随机 `state` 校验，`/callback` 与云端 `/relay` 回调均严格比对本地 PKCE `state`；回调地址固定为 `127.0.0.1` 的已登记端口（`18500`–`18570`）。
- 手机号使用 RSA 公钥加密后再提交给厦小智服务，错误信息中的 11 位手机号也会脱敏。
- `backendURL` 默认仅允许回环主机；除非显式配置 `allowRemoteBackend: true`，否则远程 `backendURL` 会回退到默认回环地址。云端地址由独立的 `remoteBackendURL` 控制。
- 杭研个人套餐网关固定为同源 HTTPS 地址（默认 `https://ai.soho.komect.com`），并拒绝绝对 URL 或跨域路径注入。
- 接口请求使用 `HMAC-SHA256` MAC 签名，包含随机 nonce 与完整请求路径；刷新令牌头仅发送给本机回环后端，云端平台模型网关 `/v1/fxz/completions` 不携带 `x-fxz-auth-mac-key` 与 `x-fxz-auth-refresh-token` 明文头（云端 BFF 接口按服务端要求保留 `x-fxz-auth-mac-key`）。
- 登录页只监听 `127.0.0.1`，并校验随机状态头。
- 日志只记录脱敏信息，不记录令牌、密钥、手机号或验证码。
- 如需撤销授权，可在 Magpie 中退出登录。

安全漏洞请按 [SECURITY.md](SECURITY.md) 私密报告，不要在公开 Issue 中披露凭据。

## ❓ 常见问题

<details>
<summary><strong>没有安装厦小智客户端，可以使用吗？</strong></summary>

可以。默认 `backendMode: auto`，本机客户端服务未运行时会使用云端 `https://fxz.cmfj-ai.com`；也可以在配置中显式设置 `"backendMode": "remote"`。厦大企业网页登录、短信验证码登录以及平台模型对话都无需客户端。

</details>

<details>
<summary><strong>厦大企业登录提示「回调地址未在该租户登记」</strong></summary>

企业认证回调地址必须使用 `127.0.0.1`，不能使用 `localhost` 或局域网 IP。插件会自动从 `18500`、`18510` … `18570` 中选择可用的已登记端口，生成 `http://127.0.0.1:<端口>/api/desktop/auth/enterprise/oauth/callback`；如果提示未找到可用端口，请关闭占用这些端口的程序后重试。请保持登录页所在浏览器与 Magpie 在同一台电脑上。

</details>

<details>
<summary><strong>提示无法连接厦小智服务</strong></summary>

插件不会自动启动厦小智客户端。`backendMode: auto` 下本机服务未运行会自动改用云端服务；若强制 `backendMode: local`，请先手动打开并登录厦小智客户端，或改用 `remote` / `auto`。

</details>

<details>
<summary><strong>个人套餐返回 401 或 403</strong></summary>

401 表示个人套餐登录凭证失效，请先在厦小智客户端重新登录个人套餐；403 `quota_exceeded` 表示个人套餐算力豆已用完；403 `permission_error` 表示当前账号无权使用该模型。

</details>

<details>
<summary><strong>平台模型返回空内容</strong></summary>

可能是活动算力余额不足、模型临时不可用或请求受限。可以先在 Magpie 中完成签到领取福利，或在厦小智客户端确认活动算力状态；也可以在 Magpie 中切换其他模型重试。

</details>

<details>
<summary><strong>余额数值为什么和客户端显示不同？</strong></summary>

插件遵循账户接口返回的 `quotaDisplayUnit` / `quotaUnit`。当单位为 `Token` 时显示原始 Token；当单位为 `算力豆` 时按 `cloudPowerExchangeRate` 换算，四舍五入保留两位小数。

</details>

<details>
<summary><strong>模型列表为什么是内置列表？</strong></summary>

当后端服务不可用或模型目录接口返回空列表时，插件会回退到内置的 23 个模型快照，并在 Magpie 中标记为回退列表。服务恢复后刷新即可重新读取动态目录。

</details>

<details>
<summary><strong>签到提示「今日已领取」</strong></summary>

新人福利与每日福利在同一天存在互斥规则，领取其中一个后另一个也会显示今日已领取；下一次可领取时间为北京时间次日零点。

</details>

<details>
<summary><strong>如何开启每日自动签到？</strong></summary>

在 Magpie 设置 → 签到中开启「每日自动签到」，即可为厦小智开启「厦小智 · 每日自动签到」；可跟随全局或单独设置签到时间，也可以按账号单独开关，或点击「立即签到」手动触发一次。

</details>

## 🛠️ 开发与测试

需要 Node.js 20.4 或更高版本：

```powershell
npm test
```

测试使用模拟响应，不访问真实账号、不消耗算力，也不读取本机凭据。

| 路径 | 说明 |
| --- | --- |
| `index.mjs` | 插件入口：Provider、认证方法、usage / checkin / refresh 钩子 |
| `src/backend.mjs` | 厦小智本地/云端服务客户端、桌面请求头、企业认证接口与云端模型网关 |
| `src/enterprise.mjs` | 企业登录 PKCE、事务归一化与凭据提取 |
| `src/login.mjs`、`src/login-page.mjs` | 本机登录态、厦大企业网页登录与短信登录流程 |
| `src/chat.mjs`、`src/platform-chat.mjs` | 模型路由、平台聊天适配与杭研请求转换 |
| `src/checkin.mjs` | 每日福利判断、互斥、并发锁与领取 |
| `src/usage.mjs` | 余额与用量汇总及单位换算 |
| `src/models.mjs` | 动态模型目录与内置回退模型 |
| `test/` | 100 项单元与集成测试 |

欢迎提交 Issue 与 Pull Request，参与前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 🙏 特别鸣谢

- （[南强智枢词元服务平台](https://token.xmu.edu.cn/)）：本项目使用其提供的模型完成。

## ⚠️ 免责声明

本项目是非官方社区插件，与厦小智 / 厦小智桌面客户端及 Magpie 官方均无隶属或背书关系。插件依赖厦小智桌面客户端与云端提供的接口，接口变更可能导致功能失效；使用本项目产生的一切后果由使用者自行承担。请遵守相关服务条款，合理使用账号与算力资源。

## 📄 许可证

[MITNC-1.0](LICENSE) © 2026 RSen
