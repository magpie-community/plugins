# 蚂蚁数科DTMaaS for Magpie / OpenCode

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)

把蚂蚁数科 **DTMaaS**（[maas.antdigital.com](https://maas.antdigital.com)）接入 Magpie（以及 OpenCode）的供应商插件：点击登录后由插件**拉起系统 Chromium 浏览器**打开 DTMaaS 控制台，用户在浏览器里完成登录，插件自动捕获并持久化该会话的 Cookie（含 HttpOnly），用于后续额度/账号请求的认证；同时可自动读取并验证控制台已有的 API Key 用于模型列表与推理。

- 包名：`opencode-dtmaas-auth`；显示名：**蚂蚁数科DTMaaS**（第三方源码可用插件，非 `@magpie-community` 官方包；通过 npm 与 GitHub `magpie-plugin` topic 在 Magpie 插件市场「Unofficial」分组展示）
- 供应商 id：`dtmaas`，模型 id 形如 `dtmaas/qwen4-max`
- 仓库：<https://github.com/Stonezz879zz/opencode-dtmaas-auth>
- 统一推理端点：`https://maas-api.antdigital.com/v1`（OpenAI 兼容 Chat Completions）
- 模型推理鉴权：`Authorization: Bearer <DTMaaS API Key>`
- 控制台额度/会话鉴权：`Cookie: <浏览器捕获的 maas.antdigital.com 会话 Cookie>`
- 零第三方运行时依赖（Node.js ≥ 20；浏览器登录需要运行时自带 `WebSocket`，即 Node.js ≥ 22 或 Bun）

> 详细开发流程、接口定义、模块架构、数据流、错误矩阵和发布清单见 [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md)。

## 安装

从 npm / Magpie 插件市场安装（已发布 `0.1.1`）：

```powershell
magpie plugin add opencode-dtmaas-auth
```

或直接从 GitHub 安装：

```powershell
magpie plugin add github:Stonezz879zz/opencode-dtmaas-auth
```

本地目录加载（当前工作区）：

```powershell
magpie plugin add D:\Agent\插件\packages\dtmaas
magpie plugin list --json
```

OpenCode（`opencode.json`）：

```json
{
  "plugin": ["opencode-dtmaas-auth"]
}
```

安装后在 Providers 页面添加「蚂蚁数科DTMaaS」，或在终端执行下方登录命令。

## 重要：浏览器会话 Cookie 与 API Key 的分工

DTMaaS 现有的两类接口使用不同凭证，插件不会混用：

| 能力 | 使用的凭证 | DTMaaS 接口 | 说明 |
| --- | --- | --- | --- |
| 模型列表 | MaaS API Key | `GET /v1/models` 或 `GET /compatible-mode/v1/models` | 官方公开，按 Key 返回可访问模型 |
| 模型推理 | MaaS API Key | `POST /v1/chat/completions` 等 | 官方公开，OpenAI / Anthropic 兼容 |
| 剩余 Credits（Token Plan 额度） | 控制台会话 Cookie（`maas.antdigital.com`，含 HttpOnly） | `GET /api/v1/tenants/{tenantId}/credit/plan/overview` | 控制台接口，需要登录会话 |
| 账号信息 / 租户识别 | 控制台会话 Cookie | `GET /onexapi/common/spi/userInfo` | 从会话中读取 `tenantId`、`email` 等 |
| 已有 API Key 发现（零输入登录） | 控制台会话 Cookie | `GET /api/v1/user-tokens/{tenantId}?tokenType=BY_CREDIT` | 控制台「API Key」页面使用的内部接口；只在浏览器登录成功后读取，并逐个用 `/v1/models` 验证 |
| 调用次数 / Token 用量（非 Credits） | 服务账号 AK/SK | DTMaaS 平台 OpenAPI | 不返回 Credits，本插件不使用 |

因此：

- **Cookie 用于后续控制台请求的认证**（额度、账号信息、API Key 发现）；它不会被发送到 `maas-api.antdigital.com` 的推理接口，也绝不会发给调用方请求里的第三方地址。
- **API Key 仍用于模型网关认证**；浏览器登录方式一会在会话建立后用 Cookie 自动查找并验证一个已启用的 Token Plan for Agent（`BY_CREDIT`）Key，找不到时才回退到 `BY_AMOUNT`；如果都不可用，会明确失败并建议改用方式二手动填写 Key。
- 保留「仅 API Key」登录方式作为无浏览器/无 WebSocket 环境或只使用推理的兜底；该方式没有 Cookie，因此额度卡片只会显示配置指引。

## 登录方式

| # | 方式 | 输入 | 浏览器 | 保存内容 | 适用场景 |
| --- | --- | --- | --- | --- | --- |
| 1 | **浏览器登录（自动获取 Cookie 与 API Key）**（推荐） | 无 | 自动拉起 | `key`（自动发现并验证）+ `metadata.consoleCookie` + `tenantId` + 账号信息 | 默认；点击一次即可完成会话与模型接入 |
| 2 | **API Key + 浏览器登录（自动获取 Cookie）** | 仅 API Key | 自动拉起 | 输入的 `key` + `metadata.consoleCookie` + `tenantId` + 账号信息 | 控制台 Key 列表不可读、没有已启用 Key，或希望显式指定使用哪把 Key |
| 3 | **DTMaaS API Key（仅模型与推理）** | API Key | 不拉起 | 仅 `key` | 无图形桌面 / 无浏览器 / 不需要额度显示 / 旧环境兜底 |

在 Magpie Providers 页面添加「蚂蚁数科DTMaaS」账号，或执行：

```powershell
magpie plugin login dtmaas
```

### 方式一：浏览器登录（推荐）

1. 选择「浏览器登录（自动获取 Cookie 与 API Key）」。**不需要输入任何内容**。
2. 插件查找本机已安装的 Chromium 系浏览器（Chrome / Edge / Chromium / Brave），用**一次性临时用户目录**和**仅回环地址的 DevTools 端口**拉起独立窗口，打开 `https://maas.antdigital.com/console/apiKey`。
3. 在窗口里用手机号、扫码或账号密码完成 `maas.antdigital.com` 登录，保持窗口打开。
4. 插件持续轮询该浏览器中的控制台 Cookie；检测到有效会话后，用捕获的 Cookie 调用 `userInfo`（获取 `tenantId`、`email`）和 `credit/plan/overview`（验证额度接口可用），并自动从控制台 API Key 列表读取、排序、验证一把可用 Key。
5. 验证全部通过后，插件返回成功结果，Magpie 将 `key`、`consoleCookie`、`tenantId` 等写入 `plugin-auth.json`；插件同时**关闭登录窗口并删除临时浏览器配置目录**。若失败或超时，也会关闭窗口并清理目录，不会保存半套凭据。

### 方式二：API Key + 浏览器登录

1. 输入已有的 DTMaaS API Key（在控制台「API Key」页面创建/复制）。
2. 后续浏览器启动、Cookie 捕获、会话校验与清理流程同方式一。
3. 插件不会访问控制台 API Key 列表，直接保存你输入的 Key 与捕获的 Cookie。

### 方式三：仅 API Key

只做本地格式校验（单行、非空、≤4096 字符），不发起网络请求；适合无桌面环境或只使用推理的场景。额度卡片会提示改用浏览器登录方式。

## 浏览器登录会话

### 触发时机

- **只在用户显式触发登录时**启动：Providers 页面点击登录/添加账号、`magpie plugin login dtmaas`。
- 不会在插件加载、`config`、`provider.models`、后台 `auth.usage` 额度轮询、推理请求或定时任务中自动弹浏览器。
- 同一插件实例同一时刻只保留一个待完成的浏览器登录：再次触发登录会先取消上一次会话（关闭其浏览器窗口并删除临时目录），再启动新的窗口。
- 每次登录都使用**全新的临时浏览器 profile**（系统临时目录下的 `magpie-dtmaas-login-*`），不读取、不修改你日常浏览器的登录态和 Cookie；关闭后尽力删除（带重试）。这样可支持多账号顺序登录且不在磁盘留下浏览器会话。

### 成功判定

浏览器登录成功必须同时满足：

1. 从登录窗口捕获到适用于 `consoleBaseURL`（默认 `https://maas.antdigital.com`）的 Cookie，且 `userInfo` 返回合法 `tenantId`；
2. `credit/plan/overview` 返回结构有效的额度数据；
3. 方式一：从控制台 Key 列表找到至少一把启用且 `tokenValue` 非空的候选 Key（优先 `BY_CREDIT` 默认 Key），并能通过 `/v1/models` 请求验证；
4. 方式二：输入的 API Key 格式合法。

只有以上全部通过，`authorize` 的 `callback` 才返回 `{ type: "success", key, accountId: tenantId, metadata }`。若通过第 1、2 项但第 3 项失败，本次登录按失败处理，不保存只有 Cookie 没有 Key 的半成品账号，并提示改用方式二。

### 失败判定

| 情况 | 结果 |
| --- | --- |
| 找不到 Chrome/Edge/Chromium/Brave，或指定 `browser_path` 不存在 | `callback` 返回 `{ type: "failed", error: "找不到可用的系统 Chromium 浏览器…" }` |
| 浏览器启动超时（默认 15 秒内没有 DevTools 端口）或 DevTools 地址不是本机回环 | 失败，关闭进程并删除 profile |
| 浏览器窗口在有效登录前被用户关闭（CDP 连接断开） | 失败：「浏览器登录窗口已关闭，登录未完成，请重新登录。」 |
| 超过 `browser_login_timeout_ms`（默认 5 分钟）仍未得到有效会话 | 失败：「浏览器登录超时…已关闭登录窗口，请重新登录。」；若最近错误不是普通未登录，会附带脱敏后的简短原因 |
| 宿主/用户取消（`authorize` 或 `callback` 的 `signal` abort） | 失败：「登录已取消，已关闭系统浏览器登录窗口。」；浏览器被取消清理 |
| 方式一未找到可用 API Key，或候选 Key 全部验证失败 | 失败，提示确认控制台「API Key」页面已有启用的 Key，或改用方式二 |
| `userInfo` / overview 返回 403/10002 等（尚未登录、会话无效） | 继续轮询，直到成功或超时；若浏览器在此期间关闭则立即失败 |
| 当前运行时没有 `WebSocket`（如 Node.js 20） | 失败并提示需要 Node.js 22+ / Bun，可改用方式三 |

失败时不会写入 `plugin-auth.json`，错误信息会脱敏（不包含 Cookie、API Key），并截断到 500 字符内。

### Cookie 的自动获取与持久化

- **获取**：通过系统浏览器的 DevTools Protocol（CDP）在浏览器级连接调用 `Storage.getCookies`，读取该临时 profile 中当前全部 Cookie（包括 `HttpOnly`；普通页面脚本的 `document.cookie` 读不到 HttpOnly）。DevTools 端口只绑定 `127.0.0.1` 随机端口，并在登录结束后通过 `Browser.close` 关闭浏览器。
- **Cookie 头构造**：`cookieHeaderFromCookies` 仅保留适用于 `consoleBaseURL` 主机（含父域，如 `.antdigital.com`）的 Cookie；丢弃已过期、空值、非法名称/值和非本域 Cookie；同名 Cookie 优先更具体域名与更长路径；按 `name=value; name2=value2` 序列化。
- **持久化**：插件不自行写凭据文件。`callback` 成功返回的 `metadata.consoleCookie`、`metadata.tenantId`、`metadata.email`、`metadata.loginMethod: "browser"`（方式一还包含 `apiKeyId`、`apiKeyName`、`apiKeyType`）由 Magpie 宿主写入配置目录的 `plugin-auth.json`（与 OpenCode `auth.json` 同形，权限 600）；在 OpenCode 中由 OpenCode 保存。重新登录同一账号会用新值覆盖旧 Cookie。
- **后续使用**：`auth.usage` 仅向 `console_base_url` 发送 `Cookie`（及 `Referer`、`User-Agent`）；`provider.models`、验证 API Key 与 `loader.fetch` 推理只使用 `Authorization: Bearer <API Key>`，不携带控制台 Cookie。公开模型市场请求不带任何认证头。
- **日志与错误**：插件不打印 Key/Cookie；错误消息通过 `sanitizeMessage` 将 Cookie、Key 替换为 `[redacted]`，并把任意 `sk-...` 形态文本脱敏。

### 登录状态失效与重新拉起

- **失效检测**：`auth.usage` 访问控制台时若遇到 HTTP 401/403、`errorCode: 10002`、`verifyUserSession failed` 等会话失效（或 Cookie 无权限），返回：

  ```js
  {
    windows: [],
    error: "浏览器登录会话已过期、被注销或无权访问该租户（控制台 Cookie 已失效）。请重新点击登录，插件会重新拉起系统浏览器获取新的会话 Cookie；已保存的 API Key 不会因 Cookie 过期而被清除。",
    signIn: "expired",
  }
  ```

  Magpie 据此把该账号标记为需重新登录。**后台额度轮询不会自行弹出浏览器**；需要用户重新点击登录（Providers 账号卡片重新登录 / `magpie plugin login dtmaas`）。若只是网络错误、5xx 或返回格式异常，则返回 `signIn: "kept"`，不误判为登录失效。
- **重新拉起**：用户再次触发登录时，方式一/方式二会重新执行完整的“启动新临时浏览器 → 捕获新 Cookie → 校验 → 保存覆盖旧 metadata”流程；若旧窗口仍在等待，会先被取消并清理。成功后的新账号状态会替换旧的过期标记，额度恢复显示。
- **模型 Key 失效**：推理返回 401 或 403 且为 `api_key_not_available` / `invalid_api_key` 时，模型列表抛出 `signIn: "expired"`，网关保留厂商正文并写 `X-Magpie-Sign-In: expired`；403 模型权限不足、429 限流、402 额度不足保持 `kept`，不会误报需要重新登录。
- **仅 API Key 账号**：没有控制台 Cookie，额度错误保持 `signIn: "kept"`，只提示改用浏览器登录，不影响模型推理。

## 模型列表

`provider.models` 在每次获取时按当前账号实时执行：

1. **主接口**：`GET {baseURL}/models`（默认 `https://maas-api.antdigital.com/v1/models`，Anthropic 兼容）
   - 游标分页：`limit=100`（官方上限 100，传 200 会 400），下一页使用上一页 `last_id` 作为 `after_id`
   - 读取 `id`、`display_name`、`max_input_tokens`、`max_tokens`、`created_at`
2. **回退接口**：主接口失败或为空时，请求 `GET https://maas-api.antdigital.com/compatible-mode/v1/models`（OpenAI 兼容，一次返回完整列表）
3. **公开模型市场目录**：`GET {consoleBaseURL}/api/v1/model-service/public/page-list`（无需认证）
   - 补全显示名、上下文长度、最大输出、输入模态、温度/思考参数
   - 过滤明显的非对话模型（输出不是纯 `TEXT`、图像/视频/音频生成、Embedding、Rerank、Decision 等）；目录里没有的模型保守保留
   - 免费标记来自 `?free=true` 列表；免费列表失败时保留上次标记，或用目录 `minDiscountRate == 0` 兜底
   - 目录/免费列表请求失败不会导致模型列表失败

模型字段映射：

| Magpie 字段 | 来源 |
| --- | --- |
| `id` | API 返回的模型 id（请求时使用裸 id） |
| `name` | API `display_name` → 目录 `displayName` → `id` |
| `limit.context` | API `max_input_tokens` → 目录 `contextLength` → 默认 `128000` |
| `limit.output` | API `max_tokens` → 目录 `maxTokens` / `maxCompletionTokens` → 默认 `8192` |
| `modalities.input` | 目录 `INPUT_TYPE` 标签（`TEXT/IMAGE/AUDIO/VIDEO/FILE` → `text/image/audio/video/pdf`），缺失时为 `["text"]` |
| `temperature` | 目录 `supportedParametersDefaultValue.temperature.enable`，未知时为 `true` |
| `reasoning` | 目录 `enable_thinking.enable === true` |
| `attachment` | 输入模态包含文本以外的类型 |
| `tool_call` | `true`（OpenAI 兼容网关默认能力） |
| `free` / `tag` | 命中官方免费列表时 `free: true`、`tag: "限时免费"`；只有官方依据才标免费 |
| `release_date` | API `created_at` / `created` → 目录 `publishedTime` / `createdTime` |
| `api` | `{ id, url: baseURL, npm: "@ai-sdk/openai-compatible" }` |
| `cost` | 固定为 `0`（目录价格是人民币阶梯价，不转换成美元写入，避免错误计费） |

失败保护：

- `401 invalid_api_key`、`403 api_key_not_available` 等认证失败：抛出带 `signIn: "expired"` 的错误，Magpie 标记账号需重新登录。
- 限流、5xx、网络失败等非认证失败：返回上次模型列表的副本，并设置 `Symbol.for("magpie.fellBack") = true` 与 `Symbol.for("magpie.fellBackWhy")`，由 Magpie 保留旧列表并显示原因。
- 合法空列表：返回普通空对象（不误判成失败）。

## 剩余额度（Credits）

`auth.usage` 使用已保存的浏览器会话 Cookie 调用控制台接口：

```text
GET https://maas.antdigital.com/api/v1/tenants/{tenantId}/credit/plan/overview
Accept: application/json
Cookie: <浏览器捕获并保存的完整 Cookie>
Referer: https://maas.antdigital.com/console/token-plan
User-Agent: magpie-dtmaas/0.1.0
```

映射到 Magpie `auth.usage`：

| 窗口 | 来源 | 语义 |
| --- | --- | --- |
| `Credits`（主窗口） | `totalRemainingCredit`（缺失时用 `totalRemainingCredit ?? totalRemainCredit ?? totalCredit - totalConsumedCredit`） | **预付钱包**：`balance` 保持原精度供路由比较；`balanceText` 最多两位小数带千分位（`8999.9913 → 8,999.99`，`0.0087 → 0.01`，不会舍入成 0）；同时提供 `display: "剩余 X / Y credits"`。不设置 `used`/`limit`，真正参与路由。 |
| `本月已消费 Credits` | `monthlyConsumedCredit` | `aside: true`，只展示，不参与路由 |
| 每个生效套餐 | `activePackages[]`（`packageDisplayName` / `packageName` / `packageCode`、`totalCredit`、`remainingCredit`、`usedCredit`、`expireDays` 或 `expireTime`） | `aside: true`；用 `totalCredit - remainingCredit` 补算已用；给出 `used` 百分比、`amount`/`limit`、`display` 与 `resetsAt` |

例如 `totalRemainingCredit: 987.6543`、`totalCredit: 1000` 时，主窗口为：

```json
{
  "name": "Credits",
  "balance": 987.6543,
  "balanceText": "987.65",
  "unit": "credits",
  "display": "剩余 987.65 / 1,000 credits"
}
```

错误与失效：

- 仅 API Key（无 Cookie）：返回 `{ windows: [], error: "当前账号只有 MaaS API Key…请重新登录并选择“浏览器登录…”", signIn: "kept" }`，不发网络请求。
- Cookie 过期/被注销/无权限（401/403/10002/verifyUserSession）：`{ windows: [], error: "浏览器登录会话已过期…重新拉起系统浏览器…", signIn: "expired" }`（见上文「登录状态失效与重新拉起」）。
- 元数据有 Cookie 缺少 `tenantId`：先用 Cookie 调用 `userInfo` 自动识别，再读 overview。
- 其他 HTTP / 网络 / 超时 / 解析错误：`error` 带脱敏原因，`signIn: "kept"`。

命令行检查：

```powershell
magpie quota dtmaas --json
```

## 为 Magpie 网关提供模型服务

浏览器登录（方式一）自动发现或方式二输入的 API Key 会作为 `key` 保存。模型以 `dtmaas/<model>` 出现在 Magpie，例如 `dtmaas/qwen4-max`、`dtmaas/deepseek-v4.1-flash-1017`。网关把 Agent 的请求交给 `auth.loader(getAuth).fetch`，插件执行：

1. **URL 固定**：无论宿主/SDK 传入什么地址，scheme、host、base path 始终来自配置的 `baseURL`（默认 `https://maas-api.antdigital.com/v1`），只保留目标端点路径与查询串；凭证不会被转发到外部主机。
2. **凭证注入**：每次请求实时调用 `getAuth()`，移除传入的 `Authorization`、`x-api-key`、`api-key`、`x-goog-api-key`、`proxy-authorization`，写入 `Authorization: Bearer <当前账号 API Key>`。账号切换/重新登录后立即生效。
3. **请求头清理**：移除 `Cookie`、`Origin`、`Referer`、`Host`、`Content-Length`、`Content-Encoding`、逐跳头、`X-Forwarded-*` 以及 `X-Magpie-*` 内部头；保留 `Content-Type`、`Accept`、User-Agent（缺失时用 `magpie-dtmaas/0.1.0`）。
4. **最小请求体映射**（只对 JSON 对象生效，其余原样透传）：
   - 去掉 `model` 的 `dtmaas/` 前缀；不修改其他前缀
   - `messages[].role: "developer"` → `"system"`
   - `max_completion_tokens` → `max_tokens`（已有 `max_tokens` 时不覆盖）
   - 保留 `models`（DTMaaS 备用模型自动切换）、`stream`、`stream_options`、`tools`、`response_format` 等全部其他字段
5. **响应透传**：2xx（包括 SSE 流）直接返回原始 `Response`，不缓冲、不改写；`redirect: "error"` 防止重定向泄露凭证。
6. **错误保留与标记**：非 2xx 读取错误体后按原状态码/原正文返回，移除失效的 `Content-Length` / `Content-Encoding`，并按规则添加 `X-Magpie-Sign-In`。

非 2xx 与 `X-Magpie-Sign-In`：

| 上游情况 | HTTP | `X-Magpie-Sign-In` | 说明 |
| --- | --- | --- | --- |
| 无 API Key / API Key 无效（401） | 401 | `expired` | 标记账号需重新登录 |
| 403 且 `code` 为 `api_key_not_available` / `invalid_api_key` 等 | 403 | `expired` | Key 被禁用/不可用 |
| 403 模型无权、通用 Forbidden | 403 | `kept` | 不误判成登录失效，保留厂商正文 |
| 429 限流 / `Allocated Quota Exceeded`、402 余额/额度不足 | 429 / 402 | `kept` | 不标记账号失效，交给 Magpie 限流/故障转移 |
| 400 内容安全、404 模型不存在、500 上游错误 | 原状态码 | 不设置 | 原样返回厂商错误，便于 Agent 展示 |
| 无法连接上游 / 上游重定向 | 502 | 不设置 | JSON `upstream_unreachable`，消息已脱敏 |
| 调用方取消 | — | — | 保留 `AbortError`，不吞掉取消信号 |
| 读取账号失败 | 500 | 不设置 | JSON `auth_unavailable` |

## 配置项

### 供应商开关（Magpie Providers 编辑器 → Plugin options）

开关声明在 `auth.options`，也会出现在 `package.json` 的 `magpie.options` 默认值中。插件每次 hook 调用现读，修改后在下一次模型刷新/额度读取生效：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `include_free_tag` | `true` | 把 DTMaaS 官方免费列表命中的模型标为 `free: true`，并显示 `限时免费` 标签 |
| `use_public_catalog` | `true` | 读取公开模型目录，补全元数据并过滤非对话模型 |
| `include_non_chat` | `false` | 同时列出图像/视频/音频等非对话模型（仍不保证能通过 Chat Completions 调用） |

```powershell
magpie plugin options "D:\Agent\插件\packages\dtmaas"
magpie plugin options "D:\Agent\插件\packages\dtmaas" '{"include_free_tag": false}'
```

### 高级选项（JSON 选项 / `plugins.json` 的 `options` / OpenCode 第二参数）

| 键（兼容别名） | 默认 | 说明 |
| --- | --- | --- |
| `base_url` / `baseURL` | `https://maas-api.antdigital.com/v1` | 推理与模型列表 API base；必须 `https://`（仅本机回环允许 `http://`），不允许用户名密码、查询串或片段 |
| `console_base_url` / `consoleBaseURL` | `https://maas.antdigital.com` | 控制台登录页、`userInfo`、额度、API Key 列表与公开模型市场地址，校验规则同上 |
| `timeout_ms` / `timeoutMs` | `20000` | 模型列表、公开目录、额度、登录校验/Key 发现的单次网络超时（1000–120000 ms） |
| `browser_path` / `browserPath` | `""`（自动查找） | 指定系统 Chromium 浏览器可执行文件；也可用环境变量 `DTMAAS_BROWSER_PATH` 或 `DTMAAS_BROWSER` |
| `browser_login_timeout_ms` / `browserLoginTimeoutMs` | `300000`（5 分钟） | 等待用户在浏览器中完成登录的最长时间（30000–900000 ms） |
| `browser_poll_ms` / `browserPollMs` | `1000` | 轮询浏览器 Cookie 的间隔（250–10000 ms）；Cookie 变化时立即校验，否则每 5 秒重试校验一次 |

示例（本地回环模拟/企业代理与独立浏览器路径）：

```powershell
magpie plugin options "D:\Agent\插件\packages\dtmaas" '{"base_url":"https://proxy.example.com/v1","console_base_url":"https://maas.antdigital.com","browser_path":"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe","browser_login_timeout_ms":300000}'
```

账号 `metadata` 也支持可选的 `baseURL`、`consoleBaseURL` 覆盖（优先于插件选项，适合多环境账号）。

选项读取优先级：代码默认值 < `input.magpie.options` / `input.magpie.option`（对象、`options(provider)` 或 `option(provider, key)` 函数形态）< 插件第二参数 `options`。`fetchImpl`、`now`、`browserLauncher`、`browserLauncherOptions` 仅作为测试注入使用，不是用户配置项。

### 浏览器查找顺序

1. `browser_path` 选项 / 环境变量 `DTMAAS_BROWSER_PATH` / `DTMAAS_BROWSER`（不存在会直接报错）；
2. Windows 注册表 `HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice` 的默认浏览器，仅当其命令指向 `chrome.exe` / `msedge.exe` / `chromium.exe` / `brave.exe`；
3. 常见安装位置：Windows `PROGRAMFILES`、`PROGRAMFILES(X86)`、`LOCALAPPDATA` 下的 Chrome、Edge、Chromium、Brave；macOS `/Applications` 与 `~/Applications`；Linux `/usr/bin`、`/snap/bin/chromium`、`/opt/google/chrome/chrome` 等。

Chromium 启动参数包含 `--user-data-dir=<临时目录>`、`--remote-debugging-port=0`、`--remote-debugging-address=127.0.0.1`、`--no-first-run`、`--no-default-browser-check`、`--disable-sync`、`--disable-default-apps`、`--new-window`，Edge 额外加 `--edge-skip-compat-layer-relaunch`。启动前会清理 `__COMPAT_LAYER`、`COMPAT_LAYER`、`CHROME_HEADLESS`、`ELECTRON_RUN_AS_NODE`、`CHROME_CRASHPAD_PIPE_NAME` 等可能干扰系统浏览器的环境变量。

## 接口定义摘要

| 文件 | 用途 | 导出 |
| --- | --- | --- |
| `opencode.mjs`（`main`） | Magpie / OpenCode 1.x | 只导出插件函数 `DtmaasPlugin` |
| `opencode2.mjs`（`exports["."]`） | OpenCode 2.x | 默认 `{ id, setup(ctx) }`，与社区 `scripts/opencode2.mjs` 字节一致 |
| `index.mjs` | 测试/文档入口 | `DtmaasPlugin`、`_internal` 对象、默认导出 `DtmaasPlugin` |

`await DtmaasPlugin(input, options)` 返回的 `auth`：

```js
{
  provider: "dtmaas",
  icon, keysUrl, maxConcurrency: 4,
  options: AUTH_OPTION_SPECS,
  methods: [
    { type: "oauth", label: "浏览器登录（自动获取 Cookie 与 API Key）", authorize },
    { type: "oauth", label: "API Key + 浏览器登录（自动获取 Cookie）", prompts: [apiKey], authorize },
    { type: "api", label: "DTMaaS API Key（仅模型与推理）", prompts: [apiKey], authorize },
  ],
  loader(getAuth),          // -> { baseURL, apiKey, fetch(input, init) }
  usage(getAuth, provider, opts) // -> { plan, user, windows, signIn } | { windows: [], error, signIn }
}
```

浏览器登录 `authorize` 返回 OpenCode/Magpie OAuth 风格结果：

```js
{
  url: "",                  // 浏览器已由插件拉起，宿主不要重复打开
  opened: true,
  method: "auto",
  instructions: "已拉起系统浏览器并打开蚂蚁数科DTMaaS 控制台…",
  async callback(_code, { signal } = {}) {
    // -> { type: "success", key, accountId: tenantId, metadata } 或 { type: "failed", error }
  }
}
```

成功保存的 `metadata`（方式一）：

```json
{
  "tenantId": "tenant-123",
  "consoleCookie": "sid=...; token=...",
  "email": "dev@example.com",
  "loginMethod": "browser",
  "apiKeyId": "tok-...",
  "apiKeyName": "Browser Plan Key",
  "apiKeyType": "BY_CREDIT"
}
```

方式二没有 `apiKeyId/apiKeyName/apiKeyType`；方式三不保存 Cookie、无 `loginMethod`。完整字段、`_internal` 列表、数据流图和错误矩阵见 [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md)。

## 数据流

```mermaid
flowchart TD
  A["用户触发登录（Providers / magpie plugin login）"] --> B{"选择登录方式"}
  B -- "方式一：浏览器登录" --> C["查找系统 Chromium → 临时 profile + 回环 CDP → 打开 /console/apiKey"]
  B -- "方式二：API Key + 浏览器登录" --> C
  B -- "方式三：仅 API Key" --> K["本地校验并保存 API Key"]
  C --> D["用户浏览器内完成 DTMaaS 登录"]
  D --> E["CDP Storage.getCookies（含 HttpOnly）"]
  E --> F["Cookie 头过滤/去重/序列化"]
  F --> G["Cookie 调 userInfo → tenantId/email"]
  G --> H["Cookie 调 credit/plan/overview → 校验额度接口"]
  H -- 失败/超时/关闭/取消 --> X["关闭浏览器 + 删除临时 profile → failed（不保存）"]
  H -- 通过 --> I{"方式一？"}
  I -- 否 --> S["关闭浏览器/清理 → success（输入的 Key + Cookie）"]
  I -- 是 --> J["Cookie 读控制台 Key 列表 BY_CREDIT→BY_AMOUNT → 排序 → /v1/models 验证"]
  J -- 无可用 Key --> X
  J -- 验证通过 --> S1["关闭浏览器/清理 → success（自动 Key + Cookie + apiKeyId 等）"]
  S --> P["Magpie 写入 plugin-auth.json（权限 600）"]
  S1 --> P
  K --> P
  P --> U["auth.usage：Cookie → overview（Credits 钱包 + 套餐 aside）"]
  P --> M["provider.models：API Key → 模型列表/过滤/免费标记"]
  P --> GW["loader.fetch：API Key → 固定 URL、头清洗、SSE 透传"]
  U -- "401/403/10002/verifyUserSession" --> E1["返回 signIn: expired，支持重新登录"]
  E1 -. "用户重新点击登录，重新拉起浏览器" .-> A
```

## 文件结构

```text
仓库根目录（插件包）/
├── index.mjs                 # 测试/文档入口：DtmaasPlugin、_internal、默认导出
├── opencode.mjs              # Magpie / OpenCode 1.x 入口（仅插件函数）
├── opencode2.mjs             # OpenCode 2.x 桥接（与社区脚本字节一致）
├── package.json              # 包元数据、magpie 元数据、脚本
├── src/
│   ├── constants.mjs         # 端点、默认值（含浏览器登录超时/轮询）、图标、开关
│   ├── auth.mjs              # API Key 提取/校验、账号结构辅助
│   ├── config.mjs            # 选项读取/规范化、URL 校验、网关目标 URL 映射
│   ├── http.mjs              # fetch JSON、超时/取消、错误分类、脱敏
│   ├── browser.mjs           # 系统 Chromium 查找/启动、CDP Cookie 捕获、登录轮询与清理
│   ├── console.mjs           # 控制台 API Key 列表读取、候选排序、Key 验证
│   ├── models.mjs            # 模型列表分页/回退、公开目录、免费标记、模型归一化
│   ├── quota.mjs             # 控制台会话校验、userInfo/overview、usage 映射与过期判定
│   ├── gateway.mjs           # loader.fetch：请求头/体映射、流式、错误标记
│   └── index.mjs             # 组装 config / auth / provider hooks、浏览器与仅 Key 登录
├── test/
│   ├── helpers.mjs           # 测试响应/账号/假浏览器会话构造
│   ├── plugin.test.mjs       # 导出、包规范、config、三种登录、选项、loader
│   ├── browser.test.mjs      # Cookie 序列化、浏览器查找/参数、捕获轮询/超时/取消/清理
│   ├── browser-real.test.mjs # 真实 Chromium CDP 捕获测试（需 DTMAAS_BROWSER_TEST=1）
│   ├── console.test.mjs      # Key 列表解析/排序/验证/失败与脱敏
│   ├── models.test.mjs       # 分页、回退、目录、过滤、免费、provider.models hook
│   ├── quota.test.mjs        # 会话/额度解析、usage 映射、过期 signIn、脱敏
│   ├── gateway.test.mjs      # URL 固定、头/体映射、流式、sign-in 标记、取消
│   └── integration.test.mjs  # 本地 HTTP 模拟上游的浏览器登录端到端测试
├── docs/DEVELOPMENT.md       # 开发流程分析、架构、接口、数据流、错误矩阵、发布清单
├── README.md
└── LICENSE
```

## 测试与验证

```powershell
cd D:\Agent\插件\packages\dtmaas
npm test
npm run check
# 可选：真实 Chromium CDP 捕获测试（会短暂弹出一个自动关闭的测试窗口）
$env:DTMAAS_BROWSER_TEST="1"; npm run test:browser
```

- 自动化测试使用 Node 内置 `node:test`，共 90 项：默认 `npm test` 中 89 项通过、1 项真实浏览器测试按环境变量跳过；设置 `DTMAAS_BROWSER_TEST=1` 后 90 项全部通过。测试全部用假 `fetch`、假浏览器会话、本地 `127.0.0.1` HTTP 模拟上游或专用测试窗口，不访问真实 DTMaaS，不需要真实账号或 Credits。
- 覆盖重点：三种登录方式与 OAuth 回调、Cookie 的 HttpOnly/域/路径/过期过滤去重、浏览器参数与系统浏览器查找、DevTools 回环校验、密码输入校验、Cookie 轮询/重试/超时/窗口关闭/取消/新登录取消旧会话、浏览器与临时 profile 清理、控制台 Key 列表排序与模型验证、Key 候选全部失败/回退 `BY_AMOUNT`、脱敏、额度错误区分 `expired`/`kept`、模型分页与回退、网关流式与错误分类。
- 真实 **Chrome 159** CDP 测试（`test/browser-real.test.mjs`）已验证：临时 profile 启动、HttpOnly Cookie 读取、`Browser.close` 关闭、临时目录删除。
- 真实 **Magpie 0.1.7042** 隔离沙箱验证（本地模拟控制台 + 真实 Chrome）：
  - `magpie plugin login dtmaas` 显示三种登录方式；选择 1 后插件拉起真实 Chrome 打开本地模拟的 `/console/apiKey`，页面下发 HttpOnly Cookie，插件捕获并校验 `userInfo` / `credit/plan/overview`，自动读取并验证模拟 `BY_CREDIT` Key，CLI 输出 `✓ signed in`；临时浏览器窗口自动关闭。
  - `magpie quota dtmaas --json` 返回 `Credits` 主窗口（`balance: 876.5432`、`balanceText: 876.54`、`display: 剩余 876.54 / 1,000 credits`）与套餐 `aside` 窗口。
  - `magpie provider models dtmaas` 刷新后显示 `dtmaas/demo-chat Demo Chat`；`magpie provider test dtmaas demo-chat` 返回 `✓ chat`。
  - `plugin-auth.json` 中保存了 `type: "api"`、自动发现的 Key、`metadata.consoleCookie`、`tenantId`、`email`、`loginMethod: "browser"`、`apiKeyId/Name/Type`。
  - 旧版仅 Key 登录在 `magpie quota` 中返回浏览器登录指引；网关 401/403/429 分类与流式透传由单元及集成测试覆盖。

## 许可

本项目采用 **MIT + NO CLAUDE License (MITNC-1.0)**（自定义 SPDX 标识 `LicenseRef-MITNC-1.0`；属于 source-available，非 OSI 开源许可）：

- 保留 MIT 式的使用、复制、修改、合并、发布、分发、再许可与商业售卖权利；
- 明确排除 **Anthropic, PBC** 及其关联方、代表其行事的个人/承包商，以及其拥有或控制的爬虫、训练/后训练/RL/蒸馏/评估流程、产品和内部研究模型（包括 Claude、Claude Code、ClaudeBot、Claude-Web、Claude-User、Claude-SearchBot、anthropic-ai 等），不授予其任何权利，并保留文本与数据挖掘权利；
- 完整条款见 [LICENSE](./LICENSE)（官方 MITNC-1.0 文本来自 [the-shop/mitnc](https://github.com/the-shop/mitnc)，版权人 `Stonezz879zz`）；
- `package.json` 使用 npm 推荐的 `"license": "SEE LICENSE IN LICENSE"`；
- `opencode2.mjs` 为 `magpie-community/plugins` 的 OpenCode 2.x 兼容桥接代码，该文件保留上游 MIT 许可与版权（`magpie-community`）；MITNC-1.0 适用于本项目其余原创代码与文档。

## 已知限制

- **系统浏览器要求**：浏览器登录只支持本机已安装的 Chromium 系浏览器（Chrome / Edge / Chromium / Brave），并需要 `WebSocket` 运行时（Node.js ≥ 22 或 Bun）。Firefox/Safari 不支持该 CDP 捕获路径；无浏览器环境请使用方式二/三。
- **每次登录使用全新临时 profile**：出于安全与多账号隔离，不会复用日常浏览器已登录的 DTMaaS 会话，因此每次登录都需要在弹出窗口里完成一次账号登录；登录窗口关闭后临时 Cookie 不留在浏览器配置中，仅按 Magpie 约定保存在 `plugin-auth.json` 的账号 metadata 内。
- **控制台内部接口**：`userInfo`、`credit/plan/overview`、`/api/v1/user-tokens/{tenantId}`、公开模型市场目录都是控制台/前台接口，官方未承诺长期稳定；接口变化时需更新 `src/quota.mjs` / `src/console.mjs` / `src/models.mjs`。方式一自动发现 Key 依赖控制台 Key 列表返回 `tokenValue`；不可用时请使用方式二手动填写 Key。
- **控制台 Cookie 过期**：Cookie 失效后额度读取返回 `signIn: "expired"`，需要用户重新触发登录由插件重新拉起浏览器；插件不会在后台自动弹窗，也不会自动续期控制台会话。
- **模型能力与价格**：能力/模态/上下文来自公开目录，缺失时使用默认值；`tool_call` 统一为 `true`；目录价格是人民币阶梯价，未写入 Magpie 的美元 `cost`，费用显示为 0，实际扣费以 DTMaaS 账单为准。
- **协议范围**：模型统一以 `@ai-sdk/openai-compatible`（Chat Completions）暴露；`loader.fetch` 可转发 `/responses`、`/messages` 等路径，但未声明 Anthropic/Responses 专属 SDK 与能力矩阵。
- **网关响应**：2xx/SSE 原样透传，不额外把 `reasoning_content` 等字段改写为统一格式；非 2xx 保留厂商正文。
- **多账号**：每个账号独立执行浏览器登录；并发登录只保留最新一个窗口（旧的会被取消）。`accountId` 为 `tenantId`，同一租户重新登录会覆盖同一账号的会话与 Key 选择。
