<div align="center">

<img src="assets/icon.png" width="112" alt="堆友Agent">

# 堆友Agent for magpie

### 浏览器 Cookie 登录一次，内置静态模型目录（24 文本、6 图片、19 视频）、堆豆余额和每日签到一起接进 magpie；实际以账号目录为准。

[![version](https://img.shields.io/badge/version-0.3.9-111111)](CHANGELOG.md)
[![channel](https://img.shields.io/badge/channel-d.design-2f81f7)](#通道与能力)
[![models](https://img.shields.io/badge/models-catalog-6ea8fe)](#模型目录)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>公开仓库 · 基于 <code>magpie-provider-Zey/magpie-design</code> 0.3.7 基线维护 · 原作者 <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> 非官方插件，与 堆友 / D.DESIGN 没有隶属或合作关系。
> 私人仓库，请勿外传或公开分发。

把 [magpie](https://usemagpie.ai) 接到堆友Agent（`ddesign`）。用浏览器 Cookie 登录后，同一组凭据可以聊天（含工具调用与 SSE）、生成图片和视频，并在额度卡片看堆豆余额、每日签到。

## 通道与能力

### 登录态与请求转发

- 所有请求走 `https://d.design/api/agent/v1`，请求头带 Cookie 和 `x-csrf-token`（取自浏览器 Cookie 的 `XSRF-TOKEN`）。
- 聊天：`POST /v1/chat/completions` 转发到上游 `/chat/completions`。`model` 先按目录映射为上游 `apiId`（接受公开 id、显示名、`apiId` 和旧公开别名）；`tools`、`tool_choice` 与 `role:"tool"` 结果原样转发；转发前删除 `content-length`。`stream:true` 时强制带 `Accept: text/event-stream`（d.design 缺这个头会回 `PARSE_ERROR`「响应解析失败」；非流式不改）。
- `POST /v1/images/generations`、`POST /v1/videos`、`GET /v1/videos/{id}`、`GET /v1/videos/{id}/content` 走媒体接口，见下文。
- 失败关闭：`/v1/images/edits` 明确返回 400；不支持的请求方法返回 405；其它未实现端点返回 501 `not_implemented`。
- 登录方式只有一个：`浏览器登录`（oauth 形态）。

### 响应回显与 SSE

- **model 回显**：聊天补全响应（流式与非流式）的顶层 `model` 统一改写为请求对应的公开模型 id：目录公开 id、显示名、`apiId`、旧公开别名、未知上游 raw id、真实换模型值以及缺失 `model` 的聊天帧都会写成请求的公开 id（无 choices 且无 model 的 HTTP 200 业务错误不注入 model）。请求传公开 id、旧别名或 gateway 传 `apiId`（如 `moonshot/kimi-k2.7-code` → `kimi-k2.7-code`）结果相同；上游 raw id 不外泄，宿主 `served` 与请求模型一致。`usage` 字段不改动（含 SSE 仅 usage 帧 `choices:[]` + `usage`）。
- **reasoning 双写**：`choices[].message`、`choices[].delta` 与根对象的 `reasoning_content` ↔ `reasoning` 互为副本；两边都有不同值时保持原文不动。
- **SSE**：逐行解析、跨 chunk 缓冲，原样保留 LF / CRLF 与空行；连续 `data:` 行按 SSE 规范以 `\n` 拼接；`[DONE]` 后停止转发后续事件；已转发过数据事件但流内缺 `[DONE]` 时在流结束时补 `data: [DONE]`（沿用换行风格），空流不补。改写过的帧压成单行 `data: <json>`，未改写的帧逐行原样输出；注释行、`event:` 等非 data 行保留；坏帧输出 error 事件。**结束帧补齐**：逐帧跟踪每个 choice 的 `finish_reason`；若流干净结束（已有 `[DONE]` 或 EOF 补 `[DONE]`）仍没有任何非空 `finish_reason`，在 `[DONE]` 之前合成一个 `chat.completion.chunk`（沿用上游 `id`/`created`，`model` 写请求公开 id，`delta: {}`，`finish_reason` 为 `stop`；该 choice 出现过 `tool_calls` / `function_call` 增量时为 `tool_calls`）。上游已给 `finish_reason` 不重写；`choices: []` 的 usage-only 帧和空流不补；流中途网络错误/空闲超时仍直接抛错，不伪造结束帧。
- 非流式 JSON 同样应用回显与双写；改写后删除旧的 `content-length`，流式另删 `content-encoding`。

### 超时、重试与并发闸门

- **超时**：聊天首包（响应头或首个流分片）默认 60 秒；SSE 与响应体分片之间的空闲默认 120 秒；媒体/积分 JSON 请求默认 30 秒。超时统一为 `TimeoutError`，SSE 空闲超时让已返回的流以 `TimeoutError` 报错。
- **重试（仅输出前）**：聊天在向宿主输出任何分片或正文前，对网络错误、首包超时、空流、502/503/504 重试（默认 1 次，线性退避 300ms × 次数）。一旦转发首个分片，中途断流或空闲超时直接报错，不重试。429 不自动重试；媒体建任务（可能扣堆豆）不重试；媒体查询/目录请求不自动重试，由宿主重试。
- **并发闸门**：每账号一个本地闸门（loader 实例内）；默认 1 个在途请求、相邻请求起点间隔 250ms。`package.json` 不声明 `maxConcurrency`。聊天占位从发请求起持续到响应体结束/取消；媒体每次 HTTP 调用占位到正文读完。
- **冷却**：429 按 `Retry-After` 冷却，没有该头时默认 60 秒；403 风控分类进入风控冷却（10 分钟起，连续风控指数退避，封顶 30 分钟）；成功响应清零风控连击。冷却期内新请求不发上游，直接返回 429 `{ error: { code: "account_cooldown", ... } }` 与整数秒 `Retry-After`。冷却状态在 loader 实例内，不落盘。

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `DDESIGN_MAX_CONCURRENCY` | `1` | 每账号同时在途的上游请求数 |
| `DDESIGN_MIN_INTERVAL_MS` | `250` | 相邻上游请求起点的最小间隔 |
| `DDESIGN_FIRST_PACKET_TIMEOUT_MS` | `60000` | 聊天/媒体首包超时 |
| `DDESIGN_STREAM_IDLE_TIMEOUT_MS` | `120000` | SSE / 响应体分片空闲超时 |
| `DDESIGN_REQUEST_TIMEOUT_MS` | `30000` | 媒体/积分 JSON 请求超时 |
| `DDESIGN_MAX_RETRIES` | `1` | 聊天输出前重试次数 |
| `DDESIGN_RETRY_BACKOFF_MS` | `300` | 线性退避基数 |
| `DDESIGN_CATALOG_TTL_MS` | `300000` | 媒体目录缓存 TTL |
| `DDESIGN_RATE_LIMIT_COOLDOWN_MS` | `60000` | 429 无 `Retry-After` 时的冷却 |
| `DDESIGN_RISK_COOLDOWN_MS` | `600000` | 403 风控冷却基数 |
| `DDESIGN_MAX_COOLDOWN_MS` | `1800000` | 冷却封顶（30 分钟） |

### 错误分类与脱敏

- **401**：有登录失效证据才写 `X-Magpie-Sign-In: expired`，裸 401 不写该头；正文原样透传。
- **402**：原样透传正文并写 `X-Magpie-Sign-In: kept`。
- **403**：改为结构化 JSON `{ error: { message, type: "permission_error", code, hint, status: 403 } }`，`code` 三分类：`content_filtered`（内容审核）、`risk_control`（风控/频繁/人机验证）、`permission_denied`（无权限/未开通/会员）；`hint` 给中文下一步提示；风控同时开启本地冷却。这是有意偏离：403 正文不原样透传。
- **429**：解析 `Retry-After`（秒数、小数、HTTP 日期，`retry-after-ms` 优先）为毫秒；原样透传正文与响应头（含 `Retry-After`），并按账号开启本地冷却。
- **499 / 504 / 502**：`AbortError` → 499 `request_aborted`；`TimeoutError` → 504 `upstream_timeout`；连通错误 → 502。其它非 2xx 状态码、正文与关键头原样透传；HTTP 200 业务错误按语义转码并保留上游原文。
- **脱敏**：生成的错误文案、`usage` 错误与响应摘要经 `src/redact.mjs` 处理，覆盖 `cookie:` 整行、`csrf` / `x-csrf-token`、`authorization` / `token` / `password` / `secret` / `api_key`、`Bearer` / `Basic`、JWT、`sk-` / `key-` 形态令牌、手机号中段；上游原始正文（透传证据）不改写；`redactHeaders` 将敏感头替换为 `[REDACTED]`。

### 媒体接口

- **图片**：`POST /v1/images/generations` → 上游 `integrateGenerate`。`size` 按模型 `whConfig` 归一 ratio/clarity（只支持 2K 的模型自动用 `resolutionConfig` 允许值），轮询到完成后返回 `{ created, data: [{ url }] }`，响应头 `X-Magpie-Catalog` 标明目录来源。
- **视频**：`POST /v1/videos` 建任务返回 `{ id, object: "video", status: "queued", progress: 0 }`；`GET /v1/videos/{id}` 返回宿主状态枚举（`queued` / `in_progress` / `completed` / `failed`）与 `progress`；`GET /v1/videos/{id}/content` 返回视频字节与上游 `content-type`（不是 302，按空闲超时守卫流）。
- `/images/edits` 返回 400；带 `input_reference` / `last_frame` / `reference_images` / `last_frame_image` 的视频请求返回 400（参考图/参考视频未接）。
- **目录缓存**：按账号 Cookie 的 SHA-256 短哈希为键，TTL 5 分钟（`DDESIGN_CATALOG_TTL_MS`）+ single-flight + last-good；失败不缓存。过期刷新失败回 last-good 并标 `last-good-stale`；首次失败走静态目录兜底并标 `static-stale`，目录成功但缺少该模型、静态目录存在该模型时标 `static-unconfirmed`，两侧均缺失标 `catalog-miss` / `catalog-unavailable`。静态兜底不带 `whConfig`，图片按请求 `size` 或默认 1024×1024 发送。

## 模型目录

- 有登录 Cookie 时以账号目录返回为准；无登录、读取失败或无匹配时回退内置静态目录；宿主最终暴露哪些模型由宿主的勾选与隐藏设置决定。文本上游目录为 `GET /api/agent/v1/models`，媒体上游目录为 `POST /api/v1/aigc/model/listIntegrateModel/new`（按 `publicId` 去重）；`src/context.mjs` 保存静态原始条目与上下文值。
- **账号过滤**：`provider.models(provider, { auth })` 有登录 Cookie 时按账号目录过滤：文本 `GET /api/agent/v1/models`、媒体 `POST /api/v1/aigc/model/listIntegrateModel/new`；只保留账号目录返回、未被 `visible:false` / `enable:false` / `enabled:false` / `accessible:false` / `hidden:true` / `status:DELETED` / `已下架` 等字段（大小写与布尔字符串兼容；`status`/`state`/`permission`/`access`/`accessStatus` 同时检查顶层与 `presentation` 嵌套对象）标记隐藏/禁用且符合套餐字段的条目，图片条目还要求带可用的 `imageGenConstraint.extra.whConfig` 约束；目录返回 `maxContextLength` / `maxOutputLength` / `costInput` / `costOutput` / `usageMultiplier` / `free` 时覆盖静态值，读不到就不猜；`rate` 只认 `usageMultiplier`（顶层或 `presentation.usageMultiplier`），不接受 `rate` / `coefficient` / `multiplier` 猜测；`free` 只认显式 `true`。账号套餐判定（`accountEntitlementsOf`）优先显式布尔、VIP 等级与 `effectiveMemberName`；存在 `effectiveMemberName` 时忽略 `teamName`，泛化团队名（如 `设计团队`）不算付费。
- **保守剔除**：`自由灵感模版 (I2I)-image`（`zi_you_ling_gan`，文本生图上游 400「模型约束不存在」）与 `deepseek-v4.1-flash-1017`（上游聊天接口 400「模型不存在」）不列在模型表；默认静态可用目录为 49 个可用模型（24 文本 + 6 图片 + 19 视频）。账号目录中不存在的条目不列，例如账号 `/models` 未返回 `GPT-6.1 Sol` 时该条目不列。
- **缓存与回退**：账号目录按 Cookie 的 SHA-256 短哈希为键缓存，TTL 5 分钟（`DDESIGN_CATALOG_TTL_MS`）+ single-flight；目录读取失败/为空/与本地目录无匹配时回退静态可用目录（非空），并带 `Symbol.for("magpie.fellBack") = true` 与 `Symbol.for("magpie.fellBackWhy")` 原因；无登录时不打上游、返回静态目录且不标回退；宿主传入的 abort signal 会传到文本与媒体目录请求，abort 时挂起的媒体请求立即中止并回退静态目录（不等 30 秒超时）。
- **上下文与 tag**：真实上下文 `>= 1,000,000` 的文本模型统一写 `limit.context = 1,000,000`（前端 `ctxShort` 显示 1M，不写 1,048,576 / 1,050,000 / 1,178,000 以免变成 1.0M/1.1M/1.2M），不写上下文 `tag`；若已有非上下文 tag，剥离所有旧上下文片段（`1M` / `256K` / `上下文` 等，如 `1M+beta` → `beta`、`1M+256K·beta` → `beta`）后保留原 tag；`< 1,000,000` 的模型保留真实 `limit.context`，并写 `tag = Math.round(context/1000) + "K"`（如 `991K`、`262K`、`256K`、`200K`）；循环剥离已有 tag 里的所有旧上下文 token（如 `256K·beta`、`上下文·229K`）后再优先合并为紧凑形式 `上下文·原tag`（如 `256K·beta` → `262K·beta`），不重复残留，并按代码点截断到 ≤16 字，避免拆开代理对（emoji 等）。
- **文本公开 id**：文本模型对外 id 为干净 slug，显示名字母数字包含 id 字母数字且全目录不重名（避免宿主前端 rawId/tell 规则露出原始 id 小字）；上游真实 id 保留在 `apiId` / `api.id`（如 `kimi-k2.7-code` → `moonshot/kimi-k2.7-code`）。旧公开 id（`moonshot/kimi-k2.7-code`、`MiniMax/MiniMax-M3`、`bedrock/claude-sonnet-5`、`vertex/claude-sonnet-5`）只作请求别名兼容，不列在模型表里；能力、上下文、输出、费用等元数据不变。
- 堆豆成本（上游目录 `pointRule`）：图片 10 / 25 / 60 堆豆；视频 14–90 堆豆（最低 `HappyWan` I2V 14）。插件不把堆豆写进 `cost`（宿主 `cost` 是 USD/百万 token）。
- **工具 schema 兼容**：聊天请求带 `tools` 时，转发前把 `function.parameters` 降级成 d.design 能接受的经典 JSON Schema：内联本地 `$defs`/`$ref`，去掉 `$schema`/`$id`/`title`/`default`/`examples`/`format`/`not`/`if` 等扩展关键字，可空 `type: ["string","null"]` 取非 null 类型，单分支 `anyOf`/`oneOf`/`allOf` 合并、多分支保留清洗后的分支。工具名、描述、属性、required、enum 与数值约束保留；否则上游遇到 `$ref`/可空类型数组会直接返回空体 HTTP 500。

### 文本（24）

| 模型 id | 显示名 | 上下文（limit.context） | tag | 输出 | reasoning | tools | vision | video 输入 | cost（USD/百万 token） |
|---|---|---:|---|---:|---|---|---|---|---|
| `qwen3.8-flash` | — | 990998 | 991K | 65536 | 是 | 是 | 是 | 是 | 0.15 / 0.47 |
| `qwen3.8-max` | — | 990998 | 991K | 65536 | 是 | 是 | 是 | 是 | 0.15 / 0.6 |
| `kimi-k2.7-code` | Kimi K2.7 Code | 262144 | 262K | 46384 | 是 | 是 | 是 | 是 | 0.15 / 0.6 |
| `minimax-m3` | MiniMax-M3 | 1000000 | — | 524288 | 是 | 是 | 是 | 是 | 0.15 / 0.6 |
| `gemini-3.5-flash` | — | 1000000（原始 1048576） | — | 65536 | 是 | 是 | 是 | 是 | 0.15 / 0.6 |
| `glm-5.2` | — | 1000000 | — | 128000 | 是 | 是 | 否 | 否 | 1.74 / 3.48 |
| `qwen3.7-plus` | — | 1000000 | — | 64000 | 是 | 是 | 是 | 是 | 1.74 / 3.48 |
| `qwen3.7-max` | — | 1000000 | — | 64000 | 是 | 是 | 否 | 否 | 1.74 / 3.48 |
| `deepseek-v4-pro` | — | 1000000 | — | 384000 | 是 | 是 | 否 | 否 | 1.74 / 3.48 |
| `deepseek-v4-flash-0731` | DeepSeek V4 Flash 0731 | 1000000（原始 1050000） | — | 384000 | 是 | 是 | 否 | 否 | 0.14 / 0.28 |
| `kimi-k2.6` | — | 256000 | 256K | 65500 | 是 | 是 | 是 | 否 | 0.14 / 0.28 |
| `gpt-5.6-terra` | — | 1000000（原始 1178000） | — | 128000 | 是 | 是 | 是 | 否 | 10 / 45 |
| `gpt-5.6-luna` | — | 1000000（原始 1178000） | — | 128000 | 是 | 是 | 是 | 否 | 10 / 45 |
| `gpt-5.6-sol` | — | 1000000（原始 1178000） | — | 128000 | 是 | 是 | 是 | 否 | 10 / 45 |
| `gpt-5.5-0424-global` | — | 1000000（原始 1050000） | — | 128000 | 是 | 是 | 是 | 否 | 10 / 45 |
| `claude-sonnet-5` | Claude Sonnet 5 | 1000000 | — | 64000 | 是 | 是 | 是 | 否 | 3 / 15 |
| `claude-sonnet-5-bedrock` | Claude Sonnet 5 (Bedrock) | 1000000 | — | 64000 | 是 | 是 | 是 | 否 | 3 / 15 |
| `claude-sonnet-5-vertex` | Claude Sonnet 5 (Vertex) | 1000000 | — | 64000 | 是 | 是 | 是 | 否 | 3 / 15 |
| `claude-sonnet-4-6` | Claude Sonnet 4.6 | 1000000 | — | 64000 | 是 | 是 | 是 | 否 | 3 / 15 |
| `qwen3.6-plus` | Qwen 3.6 Plus | 262144 | 262K | 32768 | 否 | 是 | 是 | 否 | 1 / 4 |
| `qwen4-max` | — | 990998 | 991K | 65536 | 是 | 是 | 是 | 是 | 0.15 / 0.6 |
| `claude_sonnet4_5` | Claude Sonnet 4.5 | 200000 | 200K | 64000 | 是 | 是 | 是 | 否 | 3 / 15 |
| `gemini-3-pro-preview` | Gemini 3 Pro Preview | 256000 | 256K | 65536 | 是 | 是 | 是 | 是 | 1.25 / 10 |
| `gpt-6.1-sol` | GPT-6.1 Sol | 1000000（原始 1050000） | — | 128000 | 否 | 是 | 是 | 否 | — |

### 图片（6，均为 I2I）

保守剔除 `自由灵感模版 (I2I)-image`（`zi_you_ling_gan`，上游文本生图 400「模型约束不存在」）；该条目始终不列出（即使账号目录返回也不恢复，除非修改排除规则）。带 `-image` 的图片显示名统一追加 ` image`（如 `标准图片模型 (I2I) image`），满足前端 rawId 规则；原显示名保留为别名。`自由灵感模版 (I2I)` 同样保留为别名。

| 模型 id | 上游 publicId | 分组 |
|---|---|---|
| `全新imageV2 (I2I)` | `dec7eaea3e4111f18f2e00163e00a7ab` | I2I |
| `标准图片模型 (I2I)-image` | `d4967573501411f08f2e00163e00a7ab` | I2I |
| `全能图片玩法 (I2I)-image` | `03871877c5d311f08f2e00163e00a7ab` | I2I |
| `Seedream 5.0 pro (I2I)-image` | `455bda95909611f18f2e00163e00a7ab` | I2I |
| `Qwen-Image 2.0 (I2I)` | `49b1c59371d311f08f2e00163e00a7ab` | I2I |
| `万相2.7-image (I2I)` | `03871877c5d311f08f2e00163e00b999` | I2I |

### 视频（19）

| 模型 id | 上游 publicId | 分组 |
|---|---|---|
| `HappyWan Prime` | `e4f304868d264f7ea27aad193d89e513` | V2V/I2V |
| `HappyWan` | `2e75601ddefd4505ad49ef37b89ab5ae` | V2V/I2V |
| `Wan3.0` | `c890f4b88f2811f18f2e00163e00a7ab` | V2V/I2V |
| `HappyHorse 1.1` | `532b5982430211f18f2e00163e00a7ab123` | V2V/I2V |
| `MiniMax H3` | `9b4c0f6b90a311f18f2e00163e00a7ab` | V2V/I2V |
| `Seedance 2.5` | `f8f07d37946211f18f2e00163e00a7ab` | V2V/I2V |
| `HappyHorse 1.0` | `532b5982430211f18f2e00163e00a7ab` | V2V/I2V |
| `Wan2.7` | `03871877c5d311f08f2e00163e00a777` | V2V/I2V |
| `Wan2.6` | `03871877c5d311f08f2e00163e00a885` | V2V/I2V |
| `Seedance 2.0 mini` | `202e0aa1742e11f18f2e00163e00a7ab` | V2V/I2V |
| `Seedance 2.0 VIP` | `03871877c5d311f08f2e00163e00a784` | V2V/I2V |
| `可灵3.0 Omni` | `03871877c5d311f08f2e00163e00a783` | V2V/I2V |
| `精选视频模型-轻量版` | `ff490416898a11f18f2e00163e00a7ab` | V2V/I2V |
| `精选视频模型` | `ff7bcf77898a11f18f2e00163e00a7ab` | V2V/I2V |
| `精选视频模型-增强版` | `3963f468a05b11f18f2e00163e00a7ab` | V2V/I2V |
| `可灵3.0` | `03871877c5d311f08f2e00163e00a782` | I2V |
| `可灵3.0 Turbo` | `103aebd9742f11f18f2e00163e00a7ab` | I2V |
| `可灵2.5` | `03871877c5d311f08f2e00163e00a985` | I2V |
| `海螺2.3` | `03871877c5d311f08f2e00163e00a781` | I2V |

目录来源与字段推导见 `docs/protocol.md`。

## 登录与续期

`magpie plugin login ddesign` 只有一种方式：

1. **浏览器登录**（oauth 形态：`authorize` 立即返回 `{ url, opened: true, method: "auto", callback }`，由 `callback` 等待登录）：
   - 优先用 `DDESIGN_BROWSER` 指定的浏览器；否则自动查找本机 Chrome / Edge / Chromium。
   - 使用独立的临时配置目录，带 `--no-proxy-server --lang=zh-CN`，打开 `https://d.design/`。
   - 轮询窗口里 `d.design` 域的 Cookie 拼成 Cookie 头，取 `XSRF-TOKEN` 作为 `x-csrf-token`；先用 `GET /api/point/getPoint` 校验登录态，再读 `GET /api/user/getUser` 拿用户名。
   - 登录成功、失败、取消或宿主中断都会关闭窗口；启动超时 30 秒，登录等待上限 5 分钟。
   - 账号 `accountId` 取上游用户名，取不到时用渠道名；`metadata` 只存 `cookie`、`csrf`、`username`。
2. **续期**：堆友使用 Cookie 会话，没有刷新令牌，也没有自动续期端点。Cookie 失效时上游返回 401，宿主根据 `X-Magpie-Sign-In: expired` 提示重新登录；重新执行 `magpie plugin login ddesign` 即可，插件不会后台自动重登。
3. 登录后不会自动领取任何任务、邀请或奖励。

## 额度

- `auth.usage` 调 `GET https://d.design/api/point/getPoint` 读堆豆余额，并尝试 `GET /api/user/getUser` 读用户名与套餐名。
- 额度卡只有一个余额窗口：`{ name: "堆豆", balance, balanceText, unit: "堆豆" }`；`balanceText` 为纯数字文本（不用 `toLocaleString`）。数值剥掉货币符号、千分位与空白，K/M 按 1024 进制换算。
- 套餐名只取上游明确返回的 `effectiveMemberName` / `currentLoginTeam.teamName` / `teamName`，读不到就不显示，不按团队 id 推导。
- 余额接口返回非对象或字段缺失时给文本窗口（如「未提供额度数据」），不造 0 余额。
- 额度没有缓存；每次卡片刷新读一次上游（带 30 秒请求超时与脱敏错误）。
- 卡片动作只有一个：`导出账号`。

## 签到与插件选项

- 签到默认**只领每日签到**（`EVERYDAY_LOGIN`），不消耗积分。先读一次任务列表（`/api/point/queryPointTaskNew`），再领取每日签到；每日签到任务已完成时返回 `claimed`（+0），没有签到活动返回 `inactive`，无可领取返回 `done`。
- 其余任务（问卷、Agent 体验等）属于风险动作，默认不领取，需要显式开启：插件 options `checkinClaimTasks: true`（别名 `claimTasks: true`）或环境变量 `DDESIGN_CHECKIN_CLAIM_TASKS=1`。开启后只领取未完成的任务；单项失败被忽略，遇到验证码立即中止。
- 遇到 captcha（验证码/滑块/人机验证）时如实返回 `{ outcome: "failed", captcha: true, message }`，不重试、不代解；登录失效返回 `signIn: "expired"`；失败文案经脱敏。
- **导出账号**（动作 `导出账号`）：默认把本渠道账号从 magpie 账号库原样导出到 `~/Downloads/magpie-ddesign-accounts-<时间戳>.json`（动作二次确认、`0600`、Windows ACL 提示）。开启脱敏后导出 `magpie-ddesign-accounts-redacted-<时间戳>.json`：`access` / `refresh` / `cookie` / `csrf` / `token` / `api_key` 等字段非空值替换为 `[REDACTED]`，保留 `accountId` / `uid` / `expires` / `metadata.username`。

插件 options（传给 `DDesignAuthPlugin(ctx, options)`；`package.json` 未声明宿主 UI 选项）：

| option | 默认 | 说明 |
|---|---|---|
| `homeDirectory` | `os.homedir()` | 导出账号时定位 magpie 账号库与 `Downloads` |
| `checkinClaimTasks`（别名 `claimTasks`） | `false` | 签到时是否连同问卷/体验等其余任务一起领取（风险动作） |
| `exportRedact` | `false` | 导出账号时把凭据字段替换为 `[REDACTED]` |

签到、导出与浏览器相关环境变量（进程启动前设置；无需凭据）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `DDESIGN_BROWSER` | 自动查找 Chrome / Edge / Chromium | 浏览器登录可执行文件 |
| `DDESIGN_CHECKIN_CLAIM_TASKS` | 空（关） | `1/true/yes/on` 时开启其余任务领取（等价 `checkinClaimTasks`） |
| `DDESIGN_EXPORT_REDACT` | 空（关） | `1/true/yes/on` 时脱敏导出（等价 `exportRedact`） |

其余超时、重试、冷却与目录缓存变量见上文「超时、重试与并发闸门」。

## 安装与测试

```bash
magpie plugin add github:Johorion/magpie-design
magpie plugin login ddesign
```

仓库已公开，可直接按上面的命令安装。项目基于 magpie-provider-Zey/magpie-design 0.3.7 基线维护，原作者 Zey0829。

```bash
node --test "tests/*.test.mjs"   # 离线测试
node scripts/check.mjs           # 形状 + 语法检查
node scripts/doctor.mjs          # 无凭据、无网络自检
node scripts/probe-live.mjs      # 默认 dry-run；加 --confirm 才经 3426 shim 发最小探测
```

- `probe-live.mjs` 默认不发请求；只有加 `--confirm` 才经 `http://127.0.0.1:3426`（本机 shim）发一次最小探测，禁止直连 3425；不读凭据，错误脱敏。
- 离线 mock 测试覆盖：`contract`、`errors`、`errors-r3`、`echo-sse`、`resilience`、`media`、`quota`、`export-accounts`、`checkin-export-r3`、`model-ids`、`catalog-filter`（公开 id/显示名/apiId 映射、旧别名、rawId/tell 规则、回显归一与 usage 保留、流式请求头 `Accept: text/event-stream`、1M 封顶、非上下文 tag 保留与旧上下文片段循环剥离、账号目录过滤/权限字段变体（含 `presentation` 嵌套与 `已下架`）/回退、媒体目录 abort 立即中止回退）。
- CI 在 `.github/workflows/test.yml` 中运行语法检查与 `node --test`。

## 目录结构

```text
index.mjs                   入口：config / auth / provider 钩子，传 options，挂导出动作
src/context.mjs             渠道常量、登录地址与内置静态模型目录（文本公开 slug + 上游 apiId + 上下文）
src/manifest.mjs            读 package.json 的 magpie.providers
src/credential.mjs          从账号库取 Cookie / CSRF；Cookie 的 SHA-256 短哈希作缓存键
src/hooks.mjs               config / models / usage / methods / loader 钩子；1M 封顶、K tag（1M 保留非上下文 tag、旧上下文片段循环剥离）、账号目录过滤/回退与 abort 传递、上下文归一与媒体入口
src/echo-model.mjs          JSON/SSE 响应修正：聊天响应 model 统一写请求公开 id、reasoning 双写
src/sse.mjs                 逐行 SSE 变换：跨 chunk、LF/CRLF、多行 data、[DONE] 补齐/停读
src/http.mjs                超时/中止工具：首包、空闲、body 读取、可中断 sleep
src/gate.mjs                每账号并发闸门、最小间隔、429/风控冷却
src/catalog.mjs             目录辅助（apiId 映射、publicModelIdOf 公开 id 归一、等价回声集合、可用性/上游字段解析、已知不可用项）与目录缓存
src/errors.mjs              错误分类：401/402 证据、429 Retry-After、403 三分类、499/504
src/redact.mjs              错误文案/摘要/头脱敏（cookie、csrf、Bearer/JWT、token、手机号）
src/media.mjs               媒体 API 客户端（图片/视频建任务、详情、轮询、目录）
src/points.mjs              积分接口（余额、任务列表、签到、任务领取）
src/checkin.mjs             签到钩子：默认只签每日；captcha 如实报告
src/export-accounts.mjs     导出账号动作：默认明文，可选脱敏
src/quota.mjs               堆豆余额归一与窗口
src/browser-login.mjs       浏览器登录：找 Chromium、临时配置、读 Cookie
src/browser-runtime.mjs     启动/回收受控浏览器窗口
scripts/check.mjs           形状与语法检查
scripts/doctor.mjs          无凭据无网络自检
scripts/probe-live.mjs      经 3426 shim 的最小探测；默认 dry-run
tests/*.test.mjs            离线 mock 测试文件
docs/protocol.md            协议细节与模型目录来源
docs/parity.md              与网页/接口的行为对齐表
assets/icon.png             README 图标
.github/workflows/test.yml  语法检查 + node --test
NOTICE.md / CHANGELOG.md    来源记录 / 变更记录
```

## 已知限制

- **上游流式聊天需带 `Accept: text/event-stream`**：`/api/agent/v1/chat/completions` 在 `stream:true` 时缺少该头会返回 HTTP 200 `{"code":"PARSE_ERROR","success":false,"message":"响应解析失败"}`；插件在 `stream:true` 时强制附带该头，非流式请求不修改。
- **并发**：`package.json` 不声明 `maxConcurrency`；本地闸门默认每账号 1 个在途请求，相邻请求起点间隔 250ms。
- **目录缓存**：账号文本/媒体目录均按 Cookie 哈希缓存 5 分钟 TTL（`DDESIGN_CATALOG_TTL_MS`）；失败/为空/无匹配回退静态可用目录并标 `Symbol.for("magpie.fellBack")` + `Symbol.for("magpie.fellBackWhy")`，回退也计入 TTL 缓存避免频繁打上游；媒体目录失败按上文 stale 标记兜底。
- **重试边界**：只在输出前重试（网络错误、首包超时、空流、502/503/504）；429 不自动重试，透传 `Retry-After` 并开启本地冷却；媒体建任务不重试。
- **403 改写**：上游 403 正文不原样透传，改为结构化 JSON + 中文 `hint`（有意偏离）。
- **模型回显**：聊天补全 JSON/SSE 的顶层 `model` 统一改写为请求对应的公开 id（未知 raw id、真实换模型、缺失 model 均写请求公开 id）；无 choices 且无 model 的 HTTP 200 业务错误原样透传。
- **模型 id**：文本公开 id（`kimi-k2.7-code`、`minimax-m3`、`claude-sonnet-5-bedrock`、`claude-sonnet-5-vertex`、`deepseek-v4-flash-0731`、`gemini-3-pro-preview`）使用干净 slug，`apiId` 保留上游真实 id；旧公开 id 作为请求别名兼容。
- **账号可用性字段**：`/api/agent/v1/models` 响应解析覆盖 `value` / `maxContextLength` / `maxOutputLength` / `costInput` / `costOutput` / `toolCall` / `inputModalities` / `supportsTemperature` 等，并兼容 `visible` / `enable` / `accessible` / `enabled` / `status` / `vipOnly` 等常见字段（含 `"FALSE"` / `"TRUE"` 大小写与 `status:"DELETED"`）；结构变化导致无匹配时回退静态目录并标记原因。账号权限判定中，泛化 `teamName` 不判付费，`rate` 只认 `usageMultiplier`。
- **媒体**：视频参考图/参考视频、图片编辑未接；`自由灵感模版 (I2I)-image` 从模型表始终剔除（上游文本生图返回 400「模型约束不存在」，账号目录返回也不恢复）。
- **签到**：默认只领每日签到；其余任务需 `checkinClaimTasks` 或 `DDESIGN_CHECKIN_CLAIM_TASKS` 开关；captcha 如实报告不代解。
- **导出账号**：默认导出明文凭据到 `~/Downloads`（二次确认、`0600`、Windows ACL 提示）；可用 `exportRedact` 或 `DDESIGN_EXPORT_REDACT=1` 导出脱敏副本。
- **登录**：只支持浏览器 Cookie 登录，没有 API Key 或令牌登录，也没有自动续期；Cookie 失效要重新走浏览器登录。
- **基线与补丁**：仓库基于 `baijiu666/magpie-design` 0.3.7 基线维护；本地补丁集与干净基线由项目内部台账保存（不在仓库内）。
- 细节见 `docs/protocol.md` 与 `docs/parity.md`。

## 许可与来源

MIT，见 [LICENSE](LICENSE)；修改与来源见 [NOTICE.md](NOTICE.md)。变更记录见 [CHANGELOG.md](CHANGELOG.md)。
