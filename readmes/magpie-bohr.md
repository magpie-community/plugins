# magpie-bohr

[中文](README.md) | English ([README.en.md](README.en.md))

把**玻尔·科学空间**（Bohrium SciX，DP Technology）的模型接入 [magpie](https://usemagpie.ai)。

> 找的是它吗：**玻尔**（bó ěr）·科学空间 / Bohrium / bohrium.com / SciMaster / 玻尔机房「光子」——常被写成「**波尔**」「**玻璃尔**」或只记得「那个送 1 万光子的科研 AI」。是同一个：https://www.bohrium.com 。

玻尔桌面端（SciMaster 科研助手）的模型通道是云上 Sigma LLM 网关，接受普通用户登录态（brmToken JWT）鉴权、标准 OpenAI chat completions 协议。本插件以该通道为上游，提供 7 个桌面端目录模型（DeepSeek V4 Pro / V4.1 Flash、GLM-5.3-Flash / 5.4、Kimi K3 / K3.1 Pro、Qwen4-Max，上下文 1M+）。

## 登录方式（三选一）

| 方式 | 适用 | 说明 |
|---|---|---|
| **玻尔桌面端（推荐）** | 本机装有玻尔·科学空间（Windows / macOS）且已登录 | 自动从桌面端本地凭据读取 brmToken，零操作 |
| **浏览器登录** | 无桌面端 | 插件起本地说明页 → 你登录 bohrium.com → 按页面指引从 DevTools 复制 Cookie 行粘贴提交 → 回流完成 |
| **粘贴 brmToken** | 兜底 | 直接粘贴 JWT 或整行 Cookie 请求头 |

brmToken 是 180 天有效的 RS256 JWT（登录后种在 `.bohrium.com` 域），过期后重新走一遍登录即可。

## 用量（光子）

玻尔的计费单位是**光子**（Bohrium 自有等效计算单位，月度池 + 赠送池）。magpie 的用量页会显示当前剩余：

- 数据源：`platform-gateway.dp.tech/platform-gateway/v1/benefits/quota/info`（登录态鉴权）
- 2026-12-15 实测：Sigma 桌面通道的模型调用未扣光子（公测期口径，随时可能变化）；插件不假设免费，429 会原样透传。

## 协议事实（逆向实锤）

- 上游端点：`POST https://www.bohrium.com/bohrapi/v1/sigma-search/api/v1/scix/llm/chat/completions?tag=shrimp-brain-v2`
- 鉴权与执行上下文（2026-12-16 真机验证）：`Authorization: Bearer <brmToken>` + `x-scix-runtime: scix_local` + `x-scix-execution: base64url(JSON)` + W3C `traceparent`。`x-scix-execution` 是桌面端客户端本地生成的无签名信封：`version:1`、`scenario:"local_agent"`、`storeId`（按账号稳定 UUID）、每请求新的 `rootSessionId`/`sessionId`/`callId`/`rootRunId`/`runId`、`purpose:"agent"`、`question:""` 等；`callId` 是上游幂等键，复用会 409。此前的 `X-Bohrium-Platform: web` 直连会被 `400 invalid request: execution context is required` 拒绝（issue #5），现已由上述请求头解除。
- AccessKey 在此端点 401，只适用于 `open.bohrium.com/openapi/v1/*` 公开通道。
- 请求/响应：标准 OpenAI chat completions；思考内容在 `reasoning_content`（插件双写为 `reasoning` 供 magpie 读取）
- 流式：SSE；上游的心跳是 `: heartbeat` 注释行（插件按 SSE 语义跳过，不进消息流）
- 错误：401 `{"code":401,"error":{"message":"unauthenticated"}}`；429 `{"allowed":false,"tier":"free","reason":"model_not_allowed",...}`
- 实时模型目录：`GET /bohrapi/v1/sigma-search/api/v1/scix/llm/models?tag=shrimp-brain-v2`（同 JWT 鉴权；`presentation.usageMultiplier` = 光子倍率，显示在模型描述里）

> 用量说明：2026-12-15 的「Sigma 模型调用未扣光子」仅为当时的历史观察；插件不假设免费，429 等余量错误会原样透传。

## 每日任务

插件的签到钩子只做一件事：到玻尔用户社区任务中心（`club.bohrium.com/#/daily`）**领取**当日可领任务，并如实汇报服务端返回的真实进度。任务完成与否由玻尔服务端判定（在产品端真实使用后翻转：网页对话、文献阅读、学术写作等），插件不代报完成、不伪造活跃——奖励由平台在任务真实完成后自动入账。

## 安装

```bash
magpie plugin add github:aqiu817/magpie-bohr
magpie plugin login bohr
```

## 免责声明

本插件面向个人科研助手场景，调用的是用户自己账号在玻尔平台（Bohrium，DP Technology 官方产品）上的模型通道——玻尔是自有账号体系、自有计费单位（光子）与官方桌面客户端的第一方科研平台，非第三方中转。本插件与 Bohrium/DP Technology 无 affiliation；协议来自对桌面客户端的静态逆向与真机验证，上游随时可能变更。

## License

Apache-2.0
