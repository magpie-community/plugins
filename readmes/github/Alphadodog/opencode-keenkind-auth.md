# opencode-keenkind-auth（KeenKind Magpie / OpenCode / Agent2API 供应商插件）

非官方社区插件，把 **KeenKind** 接入 [magpie](https://usemagpie.ai)、OpenCode 以及支持 OpenCode/Magpie 脚本插件宿主的 **Agent2API**。

> 规范依据：官方插件开发文档 [usemagpie.ai/docs/zh/plugins](https://usemagpie.ai/docs/zh/plugins) 与官方社区仓库 [magpie-community/plugins](https://github.com/magpie-community/plugins)。已通过官方 `scripts/check.mjs` 规范检查。

## 国内版与国际版严格分开（重要设计）

KeenKind **国内站（`keenkind.cn`）与国际站（`keenkind.ai`）的账号会话互不通用**，且两个站的模型池完全不同（国内站为国产模型池，国际站为 GPT / Claude 等国际模型池）。如果把两站账号放进同一个 provider，多账号备援时会互相串号（报「当前账号未提供所选模型」）。

因此本插件在**同一个包内导出两个独立插件函数**，注册两个完全隔离的供应商：

| 供应商显示名 | Provider ID | 固定站点与接口域名 | 适用账号 |
| --- | --- | --- | --- |
| **KeenKind 国内版** | `keenkind` | `https://keenkind.cn` / `https://api.keenkind.cn` | 国内站账号（如 `+86` 手机号注册的账号） |
| **KeenKind 国际版** | `keenkind-intl` | `https://keenkind.ai` / `https://api.keenkind.ai` | 国际站账号（如邮箱注册的 keenkind.ai 账号） |

隔离保障：
- 两个供应商各自的 OAuth 登录入口固定跳往对应站点，并在换取令牌后校验返回的 `service_region` 是否与所在供应商一致（不一致会明确提示改用另一个版本登录）。
- 模型目录、推理请求 `baseURL`、用量查询与签到全部强制使用所属版本的域名。
- 两边的模型与账号池绝不互相备援。

## 功能特性

- **独立浏览器 OAuth 登录**：官方客户端 PKCE 流程（`client_id=app-web`、S256、本地回环 `/oauth/callback`），独立会话（独立 `session_id`），**不会挤掉桌面客户端登录**。同时支持多账号。
- **粘贴令牌 / 会话 JSON 导入**：支持粘贴 `ki-…` 会话令牌或完整会话 JSON；同时实现 `auth.import` 钩子，支持批量导入与嵌套 JSON 解包；若导入时 `access_token` 已过期，会用该会话自带 `refresh_token` 自动续期一次。
- **自动续期（`auth.refresh`）**：调用 `/api/v1/client/auth/refresh-resumable` 轮换令牌，带 `Idempotency-Key` 幂等键与断点续刷（`refreshPending` / `refreshRequestId`），提前 2 分钟自动续期。
- **实时模型目录**：拉取 `/api/v1/models` 文本模型，自动识别上下文、最大输出、推理档位（`variants`）、视觉/工具能力、`is_free` 免费标记与倍率；按 `native_responses` / `native_messages` 自动选协议。
- **推理参数与 503 自动处理**：自动注入模型网关必需的 `Idempotency-Key` 等请求头；若客户端传了模型不支持的推理档位（如部分模型只支持 `low/high/max` 而客户端传了 `medium`），自动映射到最接近的合法档位；遇到上游免费池瞬时的 503 `ROUTING_NO_CANDIDATE`（无可用通道）会自动换新幂等键重试 2 次。
- **用量卡片与签到**：读取 `plan-summary` 展示套餐/钱包积分（设为 `aside` 仅展示，不阻断免费模型）；按官方 `growth` → `check-in` → `claims` 流程签到，服务端关闭活动时如实返回 `inactive`。

## 为什么登录要用独立 OAuth 会话（安全说明）

KeenKind 的 `refresh_token` 为单次轮换：每次刷新旧值立即作废（重复用会报 `REFRESH_REPLAY`）。因此：
- 插件创建自己的独立会话，不读取也不刷新桌面客户端 `client-session.json` 里的 `refresh_token`，桌面端不会被顶下线。
- 不要把桌面端的 `refresh_token` 粘到外部去刷新。

## 安装与使用

### 方式一：magpie 官方客户端（或 CLI）

```bash
# 从 GitHub 仓库安装（或本地文件夹路径）
magpie plugin add github:Alphadodog/opencode-keenkind-auth

# 分别登录国内版 / 国际版（无需使用的那个版本可以不登录）
magpie plugin login keenkind
magpie plugin login keenkind-intl
```

### 方式二：Agent2API（已在 Windows 本机实测通过）

1. **安装 / 原地更新本地插件**：
   `POST http://127.0.0.1:3065/api/plugins/scripts/install`
   body：`{"source":"file:<本插件目录的绝对路径>","trusted":true}`
   - 更新后请轮询 `GET /api/plugins` 直到包 `version` 变为新版本号（热更新会等待在途登录任务完成，若面板上有未完成的浏览器登录页，请先完成或取消它）。

2. **登录账号**：
   - 面板「添加账号 / 登录」中现在有两个独立条目：**KeenKind 国内版** 与 **KeenKind 国际版**，点对应版本登录即可。
   - 国内版请在 `keenkind.cn` 登录国内站账号；国际版请在 `keenkind.ai` 登录国际站账号（如果跳错站或登错账号，插件会明确提示换到对应版本登录，不会混池）。

3. **模型与调用**：
   - 在「模型管理」筛选 `KeenKind 国内版` 或 `KeenKind 国际版`，刷新并启用需要的模型（全局 `autoEnableNewModels` 关闭时新模型默认停用）。
   - 在 `/v1/models` 中使用带版本后缀的模型名可精确指定供应商，例如：
     - 国内版：`kimi-k3.1-pro/KeenKind 国内版`、`qwen4_max/KeenKind 国内版`、`glm-5.4/KeenKind 国内版`、`deepseek-v4-1-flash-1214/KeenKind 国内版`、`minimax-m4/KeenKind 国内版`（实际可用模型以账号目录为准）。
     - 国际版：`claude-sonnet-5-5/KeenKind 国际版`、`gpt-6.3-astra/KeenKind 国际版` 等（以国际站账号目录为准）。
   - 免费模型（`is_free: true`）在钱包 0 积分时也可调用；国际站非免费模型若账号积分为 0，上游会返回真实的 `402 INSUFFICIENT_CREDITS`（积分不足），充值后即恢复。
   - 若国内某个免费模型（如 `kimi-k3.1-pro`）在上游高峰期满载，可能返回上游真实的 `503 No eligible channel for the selected service tier.`（通道暂时无容量），稍后重试或临时切换其它免费国产模型即可，不会再被误报成「当前账号未提供所选模型」。

## 许可证

MIT
