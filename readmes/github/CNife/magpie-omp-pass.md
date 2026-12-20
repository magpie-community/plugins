# OMP Pass（pass.omp.sh）for magpie

把 [pass.omp.sh](https://pass.omp.sh) 的 **OMP Pass** 接进 [magpie](https://github.com/yetone/magpie)：Stencil 账号登录之后，模型列表、请求和套餐用量窗口都由插件管理。

非官方插件，使用的是 pass.omp.sh / Stencil Cloud 的内部接口。

## 安装

```sh
magpie plugin add github:CNife/magpie-omp-pass
```

如果 `magpie` 里原先有一份手写的 `omp-pass` 自定义 provider，装好后在 Providers 里删掉它，只保留插件提供的 `omp-pass`（模型 id 仍然是 `omp-pass/...`）。

## 登录方式

### 1. Stencil 账号登录（推荐）

在 Magpie 的 Providers → OMP Pass 点 Sign in，或运行：

```sh
magpie plugin login omp-pass
```

浏览器会打开 Stencil 的授权页，登录同意后自动回到本机临时端口，由插件换取 OAuth token 并保存。插件使用公共客户端 `client_id=omp` 与 PKCE S256，不需要客户端密钥。

OAuth 登录后可用全部 14 个模型，并且 token 过期时由 Magpie 自动用 refresh token 续期。

### 2. OMP Pass API Key

在 Stencil Cloud 的 API Keys 页面创建 `sk-omp-...` 密钥，然后在 Magpie 里粘贴。

API Key 足够用来查套餐余额；但如果当前账号还在首月（控制台显示 `First-month launch allowance active`），API Key **只能调用 `poolTier: "included"` 的 DeepSeek V4.1 Flash**，其他模型会返回 `403 grant_client_restricted`，提示用 `omp CLI` 登录。插件在读取模型列表时会把这类账号的列表过滤为 DeepSeek V4.1 Flash，避免选到必然 403 的模型。

## 它做什么

| 部分     | 说明                                                                                                                                                                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 协议     | 上游同时支持 Chat Completions、Responses 与 Anthropic Messages（`https://cloud.stencil.so/v1`）；插件把三者都声明在模型上，下游用 `/v1/chat/completions`、`/v1/responses` 或 `/v1/messages` 连接时由 Magpie 直接按原协议转发，其它协议（如 Gemini）由 Magpie 转换为 Chat Completions |
| 模型     | 当前账号 `GET /v1/models` 返回的模型；未登录或读取失败时用插件内置的 14 个模型快照兜底                                                                                                                                                                                               |
| 用量卡   | 套餐名（如 `Pro`）、5 小时滚动窗口（`5-hour`）与 7 天窗口（`Weekly`）的已用百分比和重置时间；首月额外显示 `Launch allowance Active`；欠费状态显示 `Pro (past due)`                                                                                                                   |
| 登录失效 | `/v1/usage` 或 `/v1/models` 返回 401/403 时标记重新登录；5xx 或网络错误不标失效                                                                                                                                                                                                      |

## 它读的接口

- `GET https://cloud.stencil.so/v1/usage`：套餐状态、`launchGrantActive`、`windows.rolling5h` 与 `windows.weekly7d`
- `GET https://cloud.stencil.so/v1/models`：模型列表、上下文长度、能力、目录价
- `GET https://auth.stencil.so/oauth/userinfo`：登录后的用户名与邮箱（读不到也不影响登录）
- `POST https://auth.stencil.so/oauth/token`：授权码换取 token 与 refresh token

## 限制与边界

- 这是非官方插件，`/v1/usage` 与 `/v1/models` 的额外字段（`poolTier`、`launchGrantActive` 等）不是公开文档契约，上游改版可能让卡片读数或模型过滤退化；
- 网页上的「余额」就是 5 小时与 7 天两个容量窗口，Stencil Cloud 没有美元余额接口；`resets` 是重置次数，插件不展示；
- `periodEnd` 是续费日而不是套餐到期日，卡片不显示；
- API Key 的首月限制来自上游的 `grant_client_restricted`，仅靠插件无法绕过；要使用全部模型请走 Stencil 账号登录；
- 插件依赖 Stencil 继续接受公共客户端 `client_id=omp` 通过第三方本机回环地址做 PKCE 登录；若上游收紧，仍可用 API Key 查余额与调用 DeepSeek。

## 开发与测试

```sh
bun run check   # prettier + eslint + ael check + bun test
bun run format  # 格式化
```
