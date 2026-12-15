<div align="center">
  <img src="assets/banner.svg" alt="厦小智 × Magpie" width="100%">
</div>

<p align="center">
  <a href="https://github.com/Nana7mi0721/xiaxiaozhi/actions/workflows/ci.yml"><img src="https://github.com/Nana7mi0721/xiaxiaozhi/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Nana7mi0721/xiaxiaozhi?style=flat-square&amp;color=2ea44f" alt="License"></a>
  <a href="https://github.com/Nana7mi0721/xiaxiaozhi/releases"><img src="https://img.shields.io/github/v/release/Nana7mi0721/xiaxiaozhi?style=flat-square&amp;color=00a9a5" alt="Release"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-339933?style=flat-square&amp;logo=node.js&amp;logoColor=white" alt="Node.js 20+">
  <img src="https://img.shields.io/badge/Magpie-Plugin-1677ff?style=flat-square" alt="Magpie Plugin">
</p>

<p align="center">
  将厦小智（XiaXiaoZhi / FuXiaoZhi）接入 Magpie 的本地反代插件<br>
  账号登录 · 模型对话 · 每日签到 · 余额显示
</p>

---

## ✨ 项目简介

厦小智 Magpie 插件通过本机厦小智桌面客户端的本地服务，把厦小智的模型与账号能力接入 Magpie：复用现有登录态或使用短信验证码登录，在 Magpie 中直接选择模型对话，并查看活动算力余额、月度 Token 额度与个人套餐算力豆，一键领取每日福利。

插件默认只监听或连接本机回环地址，登录凭据保存在 Magpie 自己的数据目录中，不修改厦小智客户端数据库，也不会把凭据发送到第三方。

## 🧩 功能特性

| 能力 | 说明 |
| --- | --- |
| 🔐 双登录方式 | 读取本机厦小智客户端登录态，或通过仅监听 `127.0.0.1` 的本地页面使用手机号 + 短信验证码登录 |
| 💬 OpenAI 兼容对话 | 平台模型经本地聊天链路转发，个人套餐模型直连杭研网关；支持流式输出、图片输入与工具调用 |
| 🎁 每日签到 | 自动判定新人福利 / 每日福利状态，处理同日互斥与并发锁，并返回上海时区次日零点重置时间 |
| 📊 余额与用量 | 展示活动赠送算力、月度 Token 额度、个人套餐算力豆，以及累计领取和已用数量 |
| 🚀 本地服务管理 | 自动探测 `http://127.0.0.1:18530`，未运行时自动以 `--hidden` 启动厦小智客户端 |
| 🛡️ 隐私优先 | 凭据仅保存在 Magpie 的 `plugin-auth.json`；日志不输出令牌、MAC 密钥、手机号或验证码 |

## 🚀 快速开始

### 环境要求

- Windows 10 / 11
- 已安装 Magpie 桌面端
- 已安装厦小智桌面客户端，默认路径为 `D:\Program\fxz-desktop-xiaxiaozhi`，可通过配置覆盖
- 首次使用前，建议先打开厦小智客户端并完成登录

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

1. **读取本机厦小智登录态**：复用已经登录的厦小智客户端账号，适合客户端已登录的情况。
2. **短信验证码登录**：Magpie 会打开一个仅监听 `127.0.0.1` 的本地登录页，输入手机号和验证码即可。

### 选择模型

登录后，在 Agent 中选择 `xiaxiaozhi/<model-id>`，例如：

```text
xiaxiaozhi/aq-gateway-deepseek-v4-flash_xiamendx
```

模型列表会从厦小智动态读取；读取失败时自动回退到内置的 23 个模型快照。

## 📖 使用指南

### 登录与会话

- 短信登录成功后，登录凭据只写入本机 Magpie 的 `plugin-auth.json`，不会写入厦小智数据库。
- 为调用平台模型，插件会在厦小智「我的空间 › 令牌管理」中自动创建一个名为 `Magpie 插件` 的本地令牌，并保存在 Magpie 的账号凭据中。
- 若该令牌被手动删除，插件下次调用平台模型时会尝试重新创建。
- 登录页与插件日志均不会输出访问令牌、MAC 密钥、手机号或验证码。

### 每日签到与福利领取

插件实现了 Magpie 的 `checkin` 钩子。在 Magpie 中触发厦小智账号签到即可领取当日福利：

- 自动识别新人福利与每日登录福利。
- 同一天新人福利与每日福利存在互斥规则，重复领取会映射为「今日已领取」。
- 并发调用带互斥锁，确保同一天只领取一次。
- 领取成功后会清理余额缓存，并返回北京时间（`Asia/Shanghai`）次日零点作为下次可领取时间。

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
| 平台模型 | `aq-gateway-*` | 厦小智本地 `/api/local/chat/stream`、`/api/local/chat/block` | 消耗活动赠送算力；支持图片；不提供标准工具调用与 reasoning 字段；通过 `conversationId` 维护上下文 |
| 个人套餐模型 | `lingxi-hangyan-*` | 杭研 OpenAI 兼容网关，默认 `https://ai.soho.komect.com/ai/llm/gw/v1/chat/completions` | 消耗个人套餐算力豆；支持流式输出、标准工具调用与多模态（按模型目录标记） |

平台模型使用厦小智桌面端自己的本地聊天链路，因此：

- 请求会按会话 ID 映射为 `conversationId`（`magpie-s-<32位hex>`，由 Magpie 会话 ID 的 SHA-256 派生），只向本地接口发送当前轮的 `system` 和最新用户消息；历史上下文由本地会话保存。
- 标准 `tools`、`tool_choice` 等字段会被移除；`tool` 角色消息会转换为用户消息中的工具结果文本。
- 若上游返回空内容，插件会返回可读错误或流式提示，而不是静默结束。

个人套餐模型需要先在厦小智中开通个人套餐并保有算力豆；如果算力豆耗尽，插件会返回明确的 403 提示并保持厦小智账号登录状态。

## ⚙️ 配置

### Magpie 插件开关

在 Magpie 的供应商 / 插件选项中可直接切换：

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `auto_start` | 开启 | 本地后端未运行时，自动以 `--hidden` 启动厦小智客户端 |
| `debug` | 关闭 | 输出脱敏后的请求路径、状态码与错误摘要 |

```powershell
magpie plugin options xiaxiaozhi
magpie plugin options xiaxiaozhi '{"auto_start": true, "debug": false}'
```

### 高级配置项

以下配置项可通过传入插件选项对象覆盖：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `backendURL` | `http://127.0.0.1:18530` | 厦小智本地服务地址 |
| `allowRemoteBackend` | `false` | 默认仅允许 `127.0.0.1`、`localhost`、`::1`；设为 `true` 才允许远程 `backendURL` |
| `desktopPath` | `D:\Program\fxz-desktop-xiaxiaozhi` | 厦小智客户端安装目录；也支持环境变量 `FXZ_DESKTOP_PATH`、`XIAXIAOZHI_HOME` |
| `autoStartBackend` | `true` | 是否自动启动本地后端 |
| `networkProfile` | `school` | 登录时使用的网络配置标识 |
| `localApiKeyName` | `Magpie 插件` | 在厦小智中创建的本地令牌名称 |
| `usageCacheMs` | `20000` | 余额缓存时间（毫秒） |
| `catalogCacheMs` | `300000` | 模型目录缓存时间（毫秒） |
| `requestTimeoutMs` | `20000` | 本地服务请求超时（毫秒） |
| `debug` | `false` | 是否输出调试日志 |

```json
{
  "backendURL": "http://127.0.0.1:18530",
  "allowRemoteBackend": false,
  "desktopPath": "D:\\Program\\fxz-desktop-xiaxiaozhi",
  "autoStartBackend": true,
  "networkProfile": "school",
  "localApiKeyName": "Magpie 插件",
  "usageCacheMs": 20000,
  "catalogCacheMs": 300000,
  "requestTimeoutMs": 20000
}
```

## 🏗️ 工作原理

```mermaid
flowchart LR
  Agent["Agent / Magpie"] --> Plugin["厦小智插件<br/>OpenAI 兼容 fetch"]
  Plugin -->|"平台模型 aq-gateway-*"| Local["厦小智本地服务<br/>127.0.0.1:18530"]
  Plugin -->|"个人套餐 lingxi-hangyan-*"| Hangyan["杭研 OpenAI 兼容网关"]
  Plugin -->|"usage / checkin"| Local
  Local --> Client["厦小智桌面客户端"]
```

- **登录**：插件通过本机 MAC 签名接口读取登录态、发送短信验证码并完成登录。
- **对话**：Magpie 将 OpenAI 兼容请求交给插件自定义 `fetch`，插件按模型前缀路由到本地聊天接口或杭研网关。
- **余额 / 签到**：插件调用厦小智活动与账户接口，并在返回 Magpie 前转换为统一用量窗口与签到结果。

## 🔒 安全与隐私

- 登录凭据仅保存在本机 Magpie 数据目录的 `plugin-auth.json`。
- 手机号使用 RSA 公钥加密后再提交给本地服务，错误信息中的 11 位手机号也会脱敏。
- 本地服务地址默认仅允许回环主机；除非显式配置 `allowRemoteBackend: true`，否则远程 `backendURL` 会回退到默认回环地址。
- 杭研个人套餐网关固定为同源 HTTPS 地址（默认 `https://ai.soho.komect.com`），并拒绝绝对 URL 或跨域路径注入。
- 本地接口请求使用 `HMAC-SHA256` MAC 签名，包含随机 nonce 与完整请求路径。
- 登录页只监听 `127.0.0.1`，并校验随机状态头。
- 日志只记录脱敏信息，不记录令牌、密钥、手机号或验证码。
- 如需撤销授权，可在厦小智「我的空间 › 令牌管理」删除 `Magpie 插件` 令牌，并在 Magpie 中退出登录。

安全漏洞请按 [SECURITY.md](SECURITY.md) 私密报告，不要在公开 Issue 中披露凭据。

## ❓ 常见问题

<details>
<summary><strong>提示无法连接厦小智本地服务</strong></summary>

确认厦小智已安装在默认路径，或配置 `desktopPath`（也可设置环境变量 `FXZ_DESKTOP_PATH` / `XIAXIAOZHI_HOME`）。如果自动启动失败，可先手动打开厦小智客户端，再重试请求。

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

当本地服务不可用或模型目录接口返回空列表时，插件会回退到内置的 23 个模型快照，并在 Magpie 中标记为回退列表。服务恢复后刷新即可重新读取动态目录。

</details>

<details>
<summary><strong>签到提示「今日已领取」</strong></summary>

新人福利与每日福利在同一天存在互斥规则，领取其中一个后另一个也会显示今日已领取；下一次可领取时间为北京时间次日零点。

</details>

## 🛠️ 开发与测试

需要 Node.js 20 或更高版本：

```powershell
npm test
```

测试使用模拟响应，不访问真实账号、不消耗算力，也不读取本机凭据。

| 路径 | 说明 |
| --- | --- |
| `index.mjs` | 插件入口：Provider、认证方法、usage / checkin / refresh 钩子 |
| `src/backend.mjs` | 厦小智本地服务客户端、MAC 签名请求与进程启动 |
| `src/login.mjs`、`src/login-page.mjs` | 本机登录态与短信登录流程 |
| `src/chat.mjs`、`src/local-chat.mjs` | 模型路由、平台聊天适配与杭研请求转换 |
| `src/checkin.mjs` | 每日福利判断、互斥、并发锁与领取 |
| `src/usage.mjs` | 余额与用量汇总及单位换算 |
| `src/models.mjs` | 动态模型目录与内置回退模型 |
| `test/` | 85 项单元与集成测试 |

欢迎提交 Issue 与 Pull Request，参与前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。

## ⚠️ 免责声明

本项目是非官方社区插件，与厦小智 / 厦小智桌面客户端及 Magpie 官方均无隶属或背书关系。插件依赖厦小智客户端提供的本地接口，接口变更可能导致功能失效；使用本项目产生的一切后果由使用者自行承担。请遵守相关服务条款，合理使用账号与算力资源。

## 📄 许可证

[MIT](LICENSE) © 2026 RSen
