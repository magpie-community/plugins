<div align="center">

<img src="assets/icon.png" width="112" alt="华为云 HUAWEI">

# 华为云 HUAWEI for magpie

### 一个包，两个 provider：码道 CodeArts 与果办 OfficeAce；华为云 OAuth 登录、实时模型目录、积分额度与每日签到。

[![version](https://img.shields.io/badge/version-0.3.13-111111)](CHANGELOG.md)
[![providers](https://img.shields.io/badge/providers-2-2f81f7)](#通道)
[![models](https://img.shields.io/badge/models-account%20catalog-6ea8fe)](#模型目录)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>非官方 · 独立分支 · 维护 <a href="https://github.com/Johorion">Johorion</a></sub>

</div>

---

> 非官方插件，与华为云、OfficeAce、CodeArts 没有隶属或合作关系。来源与本地修改见 [NOTICE.md](NOTICE.md)。

把 [magpie](https://usemagpie.ai) 接到华为云。主通道是码道 `codearts`（华为云 CodeArts 代码智能体），同一包保留果办 `officeace`（华为云 OfficeAce）。两个 provider 共用一条出站 UA（`src/constants.mjs`）和一套脱敏模块（`src/redact.mjs`）。

## 通道

### 码道 CodeArts（`codearts`）

- 登录：华为云 OAuth（PKCE + DPoP），浏览器里完成，没有密码框；令牌交换走 STS，拿到临时 AK/SK 与 `security_token`。账号显示名与手机号来自华为云 IAM，手机号读一次后打码成 `138****8000`。
- 推理与签名：CodeArts 的 snap-access / opengw 请求统一由 `signFor` 做 SDK-HMAC 签名；UA 不参与签名，签名算完再写入请求头。
- 模型目录：静态表 8 个模型（见下），登录后由账号实时目录合并覆盖，实时目录还包含免费额度模型、内置模型与主 Agent 列表里的条目。视觉模型（`-vl`）不列出；主 Agent 列表里标记为 `own` / `hidden` 的条目与显式禁用的模型会从最终列表移除（过滤为空也不回退放回，只放宽账号/套餐门槛）。目录按账号缓存：TTL 默认 5 分钟、并发 single-flight、TTL 过期后上游失败返回 last-good（失败不写缓存，下次继续重试）；没有 last-good 时退回静态表。
- 输入与思考档：全部模型按纯文本声明（`attachment:false`、`modalities.input:["text"]`）；`-vl` 视觉模型不列出；非视觉模型带图会回 `InferHub.001001020.406`。推理档登录后从网关 `POST /v1/model/thinking-variants` 按账号读取（`ModelNames` 列表 → `strengths`），只保留宿主词表内档位并写 `variants` / `capabilities.efforts`；接口失败或空列表不伪造档位。请求里的 `reasoning_effort` / `reasoningEffort` / `reasoning.effort` / `X-Magpie-Effort` 统一成顶层 `reasoning_effort`；`glm-5.3` 系列清掉该字段并固定 `thinking:{type:"disabled"}`；上游若 400 点名 `reasoning_effort`，去掉该字段重试一次。
- 上下文与 tag：真实上下文 >= 1,000,000 统一写 `limit.context = 1,000,000`（前端显示 `1M`，不写 1,048,576 变成 `1.0M`）；< 1,000,000 保留真实值并写 K tag（`Math.round(context/1000)+"K"`，如 `203K`）。已有其它 tag 时合并为 `203K · 原tag`，总长 <= 16 字；无真实来源时不写 `limit.context`，不猜。
- 回显：流式与非流式成功响应里的 `model` 统一改写为请求的公开模型 id（含大小写不同、日期别名、未知 raw id；流式缺 model 的 choices 事件也补齐），不泄漏上游 raw id。reasoning 与 usage 原样保留。
- 输出上限：`MAX_OUTPUT_TOKENS = 32000`；聊天基址固定为 `/api/v1`（`/api/v2` 回 400 `InferHub.APIG.0101.404`）。
- SSE 与 reasoning：`normalizeSseStream` 跨 chunk 逐行解析，未改动事件保留 LF/CRLF/空行；多行 `data:` 用 `\n` 拼接后解析并重发单行，改写 model 或折叠多行 data 时只重写 data 行，保留同块的 `event:` / `id:` / `retry:` / 注释行；`[DONE]` 完整即停读并取消上游 reader；上游未发 `[DONE]` 时补齐。非流式与流式都把 `reasoning_content` 与 `reasoning` 双写。
- 内容拒绝收尾：推理开始后网关回 `InferHub.ModelArts.81011.403`（或短码 `81011`）时，SSE 以明确的 `content_filter` 错误帧（`error.type: "content_filter"`、`code`、`status: 400`、`category`、`hint`）、`finish_reason: "content_filter"` 的 stop 帧与 `[DONE]` 结束并停读上游，不透传原始 `error_code` 事件、不输出拒绝后的事件；非流式折叠与首包同码返回 400 `content_filter` 错误体并带 `x-magpie-error-category: content_filtered`。
- 超时：首包超时默认 60 秒、SSE 空闲超时默认 120 秒，替代整请求硬墙钟。输出前超时返回 504（`first_byte_timeout` / `stream_idle_timeout`）；流一旦交给调用方不自动重试，超时以 TimeoutError 结束流。
- 错误与冷却：429 解析并透传 `Retry-After`（秒数或 HTTP 日期），同时记账号冷却（默认 30 秒、上限 30 分钟；冷却期直接返回 429 `account_cooldown`，不发上游）。402 / 403（风控 / 内容过滤 / 权限）/ 404 / 5xx / Timeout / Abort 带中文 hint，走 `x-magpie-error-category` 与 UTF-8 percent-encode 的 `x-magpie-error-hint` 响应头；403/404/5xx 保留上游正文原样。
- 验证码：遇到 `captcha` / 验证码 / 人机验证 / 滑块时如实上报为 `captcha_required`，hint 明写不代为识别或绕过；请在官方页面手动完成后重试。
- 脱敏：错误文案、上游正文摘要、登录失败原因与日志都经 `src/redact.mjs` 脱敏，覆盖 Authorization / Bearer / Basic / JWT / SDK-HMAC 签名串 / 华为云 AK、SK、`security_token`、`refresh_token`、`modelAppKey` / DPoP 私钥 / 手机号。
- 并发：每账号最多 3 个并发会话（`maxInflight` 只能下调）；会话上限 `TM.00001041` 按 budget 重试，排队等待有上限，超时转 429。

### 果办 OfficeAce（`officeace`）

- 登录：两条入口共用同一条华为云 OAuth（PKCE + DPoP）流程 —— 「华为云账号」先复用 OfficeAce 客户端登录态与已保存凭据，都不行才弹 OAuth；「添加其他华为云账号」每次开一次性隔离 Chromium profile，不碰日常浏览器，不回退旧账号会话。
- 登录后可自动补 `model_info`（`POST {CLAW_BASE}/v1/claw/client-subscription`），把 `model_app_key` / `model_app_secret` 写回账号，不用打开客户端 UI。
- 续期：STS 凭据到期前 10 分钟自动续期，并发续期合并；`persistCredential` 按宿主契约 `{ path: { id }, body }` 写回。只有服务端明确刷新凭证失效（如 `STS5.1806`）才标记需要重新登录；网络错误、超时、5xx、DPoP 临时错误保留登录态，由宿主按退避重试。
- 转发：公开 id（`officeace/deepseek-v4.1-flash-1017`）与旧 id（`officeace/deepseek-v4.1-flash`）在转发前都映射为上游真 id `deepseek-v4.1-flash-1017`；`officeace/kimi-k3.1-pro`（公开 id）与旧 id `officeace/kimi-k3.1-pro-highspeed` 都映射为上游 raw id `kimi-k3.1-pro-highspeed`；`Authorization` 由 `Bearer` 改写为 `Basic base64(appKey:appSecret)`，上游本身就是 OpenAI 协议。
- 模型目录：平台注册表 → 计费清单 → 交集并剔除已知调不通的 id；倍率写进 `model.rate`（不拼进显示名）。倍率缓存按账号身份分区，A 账号的清单与失败旧表不会被 B 账号复用。无倍率表或零交集时回退该账号原目录（并剔除已知不可用），保持非空，不退回静态表。2026-12-27 起 `glm-5.4` 实发 200（非流式+流式）但计费清单还没收录，按白名单例外（`VERIFIED_NO_RATE_IDS`）列出、不写倍率（不猜）。`deepseek-v4.1-flash-1214` 走 `CATALOG_ENABLED_NO_RATE_IDS`：只要该账号目录里启用就列出（不被倍率白名单拦截，不按本账号是否开通一刀切）。
- 上下文与 tag：8 个已知模型的公开上下文规格写在 `FALLBACK_MODELS`（`deepseek-v4.1-flash-1017` / `kimi-k3` / `kimi-k3.1-pro-highspeed`（公开 id `kimi-k3.1-pro`） 1,048,576 归一为 1,000,000；`openpangu-2.1-pro` 524,288 带 `524K` tag；其余 1,000,000），`deepseek-v4.1-flash-1214` 的规格在 `LIVE_ONLY_MODEL_SPECS`（1,048,576 归一为 1,000,000）；上游目录若返回真实 `context_length` / `max_input_tokens` / `max_tokens` 则以目录为准。统一经 `src/model-limits.mjs` 归一：>= 1,000,000 写 `1,000,000`（前端显示 `1M`，不出现 `1.0M`），< 1,000,000 保留真实值并带 K tag；未知模型不写 limit/tag。上游目录不返回输出上限，不写 `output`，不猜 128K。
- 输入与思考档：模型条目同时写顶层 `attachment` / `reasoning` / `modalities` 与 `capabilities.{reasoning,attachment,input,efforts}`；有真实档位的模型生成 `variants`（键落在宿主词表内）。官方规格与逐模型差异见下方「模型目录」。
- 回显：成功响应（JSON 与 SSE 逐事件）里的 `model` 统一改写为请求的公开模型 id（旧 id / raw id 归一到公开 id，如 `deepseek-v4.1-flash-1017`、`kimi-k3.1-pro`），流式缺 model 的 choices 事件补齐，不泄漏上游 raw id；错误响应保持原样。
- 内容拒绝：流式中 `InferHub.ModelArts.81011.403` 以 `content_filter` 错误帧、`finish_reason: "content_filter"` 的 stop 帧与 `[DONE]` 收尾并停读上游（不回写 `model: null`）；非 2xx 同码返回 400 `content_filter` 错误体与 `content_filtered` 分类头。
- 聊天错误：429 解析 `Retry-After`，上游没给时从报文窗口（如 `1 per minute` → 60 秒）取冷却时长，并按凭据哈希记冷却（两者都没有时默认 60 秒；10 分钟内连续 429 冷却翻倍，上限 30 分钟；冷却期内直接返回 429，且并发的成功响应不会清掉已写入的冷却）。错误文案 = `返回 HTTP <状态>（模型 <id>）：上游 code: message 单行摘要`（截断到 200 字，不截在单词中间）+ 一条中文提示，响应头 `x-magpie-error-model` 带出出错的上游模型 id；402 / 403 / 404 / 5xx / captcha 带中文 hint 与分类头；文案与摘要经 `src/redact.mjs` 脱敏。`APIG.1009`（模型密钥被拒，与登录无关）不触发续期，响应带 `x-magpie-sign-in: kept`，不会被宿主误标成登录失效；`ModelArts.81003`（401，模型不存在或账号无权）与 `ModelArts.81009`（404，模型名不存在）归 `model_unavailable`，不续期、不标登录失效，文案带出上游模型 id。
- 未接入 MaaS：凭据缺 `modelAppKey` 时卡片 plan 显示「未接入 MaaS」，不误报登录失效；`usage()` / `loader()` / `models()` 会在缓存期内自动补拉 `model_info`，补到即可用模型。
- 受控浏览器：打开 MaaS 控制台时用按账号复用的持久 profile + CDP 注入已保存的华为云 Cookie；拿不到浏览器时回退系统浏览器。

## 模型目录

### CodeArts 静态目录（未登录与 last-good 缺失时）

| 模型 id | 上下文（tokens） | 输入 | 推理档 | 说明 |
|---|---|---|---|---|
| `GLM-5.2` | 202752 | 文本 | 网关 `thinking-variants` 动态下发 | 静态目录 |
| `GLM-5.1` | 后端默认 | 文本 | 思考开/关，无强度档 | 静态目录 |
| `glm-5.3-flash` | 1000000 | 文本 | 固定关闭 thinking，无档位 | 静态目录 / 免费额度常见 |
| `openpangu-2.0-flash` | 后端默认 | 文本 | 思考开/关，无强度档 | 静态目录 |
| `openpangu-2.0-pro` | 后端默认 | 文本 | 思考开/关，无强度档 | 静态目录 |
| `deepseek-v4-flash-0731` | 1000000 | 文本 | 思考开/关，无强度档 | 注册的免费模型 id（日期不可省） |
| `deepseek-v4-pro-0813` | 1000000 | 文本 | 思考开/关，无强度档 | 注册的免费模型 id（日期不可省） |
| `deepseek-v4.1-flash` | 1000000 | 文本 | 网关 `thinking-variants` 动态下发 | 静态目录 / 免费额度常见 |

- 登录后实时目录会合并表外条目，本表是保底；输出上限声明为 `MAX_OUTPUT_TOKENS`（32000）；`-vl` 不列出；全部按纯文本声明。
- 上下文有真实值才写：>= 1,000,000 归一为 1,000,000；< 1,000,000 保留真实值并带 K tag。8 个静态模型里 `GLM-5.1`、`openpangu-2.0-flash`、`openpangu-2.0-pro` 没有来源，不写上下文。
- 推理档来源是网关 `POST /v1/model/thinking-variants`（`Agent-Type: PromptCenter`，请求体 `{"model_names":[...]}`，按账号返回 `variants.<id>.strengths`）；插件只把返回的档位映射成 `variants`，不写死某账号的档位，以账号接口返回为准。
- `glm-5.3` 系列插件固定 `thinking:{type:"disabled"}`（工具调用避免把输出预算耗在思维链上），因此不向 UI 声明推理档。
- 静态配置（未登录）不写 `variants`，避免伪造档位；`GLM-5.2` 等思考模型声明 `reasoning:true`，`glm-5.3-flash` 声明 `reasoning:false`。

### OfficeAce 模型目录（登录后按账号实时交集）

| 模型 | 输入 | 上下文 / 最大输入 / 最大输出（官方规格） | 思考档 | 倍率 |
|---|---|---|---|---|
| `glm-5.3-flash` | 文本、图片 | 1,000,000 / 未单列 / 128K（智谱） | low / high / max（不可关） | x0.08 |
| `deepseek-v4.1-flash-1017`（显示名 `DeepSeek V4.1 Flash 1017`，`api.id` `deepseek-v4.1-flash-1017`） | 文本、图片 | 1,000,000（源 1,048,576 归一） / 1,000,000 / 384K | none / low / high / max（默认 high） | x0.18 |
| `glm-5.2` | 文本 | 1,000,000 / 1,000,000 / 128K | none / high / max（默认 max） | x0.70 |
| `glm-5.3` | 文本 | 1,000,000 / 1,000,000 / 128K | low / high / max（不可关） | x0.79 |
| `kimi-k3`（显示名 `Kimi K3`） | 文本、图片 | 1,000,000（源 1,048,576 归一） / 未单列 / 未单列（Kimi 厂商 1M） | low / high / max（不可关） | x2.38 |
| `kimi-k3.1-pro`（显示名 `Kimi K3.1 Pro`，`api.id` `kimi-k3.1-pro-highspeed`） | 文本 | 1,000,000（源 1,048,576 归一） / 未单列 / 未单列 | 未声明档位 | x3.25 |
| `openpangu-2.1-pro`（显示名 `OpenPangu-2.1-Pro`） | 文本 | 524,288（带 `524K` tag） / 512,000 / 131,072（目录） | 未声明档位（官方：深度思考可开关） | x0.07 |
| `glm-5.4`（显示名 `GLM-5.4`，`api.id` `glm-5.4`） | 文本、图片 | 1,000,000 / 1,000,000 / 131,072（目录） | 未声明档位（官方：深度思考不可关闭） | 计费清单未收录（不写倍率） |
| `deepseek-v4.1-flash-1214`（显示名 `DeepSeek V4.1 Flash 1214`） | 文本、图片 | 1,000,000（源 1,048,576 归一） / 1,000,000 / 384K（官方） | none / low / high / max（默认 high） | 仅账号目录启用时列出（`CATALOG_ENABLED_NO_RATE_IDS`）；本账号 `status=disabled`（403 81004），别的账号开通即列出 |

- 输入模态：`deepseek-v4.1-flash-1017`（华为云 MaaS 图像理解）、`glm-5.3-flash`（智谱官方多模态）、`kimi-k3`（Kimi 官方视觉）、`glm-5.4`（华为云 MaaS 模型列表 2026-12-23：图像理解）、`deepseek-v4.1-flash-1214`（华为云 MaaS 图像理解）声明 `attachment:true`、`image:true`、`modalities.input:["text","image"]`；其余 4 个没有官方图像证据，按纯文本声明。`kimi-k3.1-pro`（raw `kimi-k3.1-pro-highspeed`） / `openpangu-2.1-pro` / `glm-5.4` 不声明思考档（没有官方 API 档位值，官方对 openpangu-2.1-pro 写深度思考可开关、glm-5.4 写深度思考不可关闭，不编档位，避免假旋钮）。`glm-5.3-flash` / `kimi-k3` 的规格来自模型厂商文档，其余来自华为云 MaaS 模型列表与 OpenAI 兼容接口（2026-12-23）。
- 思考档：`deepseek-v4.1-flash-1017` 为 `none` / `low` / `high` / `max`；`glm-5.3` / `glm-5.3-flash` / `kimi-k3` 为 `low` / `high` / `max`（不可关闭思考）；`glm-5.2` 官方接受 `minimal` / `none`（放弃思考）、`low` / `medium`（映射 high）、`high`（增强推理）、`max` / `xhigh`（映射 max），插件只列去重后的有效档位 `none` / `high` / `max`。
- 请求体：`reasoningEffort` / `reasoning.effort` / 宿主 `X-Magpie-Effort` 统一成顶层 `reasoning_effort`；已知但无档位的模型清掉该字段；未知模型原样透传。
- 上下文来源：`FALLBACK_MODELS` 的公开规格与 magpie 模型库同源；账号目录若带真实 `context_length` / `max_input_tokens` / `max_tokens`，以目录为准。上游目录不返回输出上限，插件不写 `limit.output`；表中「最大输出」是官方模型规格参考，不写入 `limit.output`。
- 版本对齐（红线五件套）：公开 id `deepseek-v4.1-flash-1017` 采用日期版本命名；`api.id` 直接是上游真 id `deepseek-v4.1-flash-1017`（旧裸 id `deepseek-v4.1-flash` 上游回 429 `ModelArts.81101`，只作请求别名、转发前映射到 1017）；2xx JSON/SSE 的 `model` 归一到请求公开 id；显示名不带厂商前缀，不靠宿主 `modelNames` 覆盖。2026-12-27 起目录里 `glm-5.4` 与 `GLM-5.4` 两行统一归到公开 id `glm-5.4`（`api.id` `glm-5.4`），显示名 `GLM-5.4`；`openpangu-2.1-pro` 显示名统一为 `OpenPangu-2.1-Pro`（与 CodeArts 同名模型一致）；`kimi-k3.1-pro-highspeed` 按 2026-12-27 模型实验室 1.1.5 现场指纹（判 `kimi-k3.1-pro` 52.2%，scored，3/3 样本）改名：公开 id `kimi-k3.1-pro`、显示名 `Kimi K3.1 Pro`、`api.id` 保留上游 raw id `kimi-k3.1-pro-highspeed`，旧 id 继续可请求（就是 raw id）、回显归一 `kimi-k3.1-pro`。
- 支持工具调用与推理链；倍率写入 `model.rate`，不拼进显示名。
- 未登录时静态声明 8 个模型（2026-12-27 实发可用，带上述上下文归一）；登录后按账号计费清单与目录交集过滤（`VERIFIED_NO_RATE_IDS` 例外：`glm-5.4` 实发 200 但清单未收录，照样列出、不写倍率；`CATALOG_ENABLED_NO_RATE_IDS`：`deepseek-v4.1-flash-1214` 账号目录启用即列出），无倍率或零交集时回退该账号原目录（剔除已知不可用）并保证非空；目录条目缺上下文时已知模型用公开规格补全，未知模型不写 limit/tag。
- 平台注册表里含测试版、未开通计费的 id 与已下线的旧 id；2026-12-24 逐个实发核对：`deepseek-v4.1-flash-bnt`、`deepseek-v4-pro`、`glm-5.1`、`glm-5.2-router`、`glm-5.3-router`、`glm-5.2-a3`、`glm-5.2-harmony`、`kimi-k3-test-1009`、`kimi-k3.1-pro`、`kimi-k3-1019`、`qwen3-32b`、`deepseek-v4.1-flash-qianfan`、`deepseek-v4.1-flash-1017-host`、`deepseek-v4-flash`、`glm-5.3-test` 回 404 `ModelArts.81009`，`deepseek-v4-flash-0731` 回 401 `ModelArts.81003`（模型不存在或账号无权），这些 id 在任何情况下都不列出（`deepseek-v4.1-flash-1017` 是上游真 id，正常列出）。跨账号倍率缓存按账号身份分区。
- 2026-12-27 复测（同一账号、目录 28 条逐条实发，结果与 12-24 一致）：`deepseek-v4.1-flash-1214`（目录里 `status=disabled`）回 403 `ModelArts.81004`（模型服务未开通），`glm.5.2-arkts-spark`（disabled）同样 403 81004 —— 上游有这两个模型，当前账号没开通；`kimi-k3.2-flash` 及 `kimi-k3.2` / `kimi-k3.2-pro` / `kimi-k3.1-flash` / `kimi-k3-flash` 均 404 `ModelArts.81009`（注册表里没有）。`glm-5.4` / `GLM-5.4` 实发 200（历史 2026-12-16 曾 403 81004，已开通）。CodeArts 侧 `deepseek-v4.1-flash-1214` 与 `kimi-k3.2-flash` 回 502 `TM.000010051`「您当前无权调用该模型」；同一账号对瞎编的 id 也回同一个错，无法据此判断码道上游有没有这两个模型。
- 公开资料对照（2026-12-27）：华为云 MaaS 模型列表与发布公告（2026-12-23 更新）已收录 `deepseek-v4.1-flash-1214`（西南-贵阳一，1M 上下文、最大输出 384K、深度思考可开关、图像理解，需在控制台开通预置服务）；华为云官方文档的模型列表里没有 `kimi-k3.2-flash`（该 id 是月之暗面 Kimi 的模型，出现在 Kimi 官方与第三方聚合平台，不在华为云）。`deepseek-v4.1-flash-1214` 的官方规格写进 `LIVE_ONLY_MODEL_SPECS`，账号目录启用即列出（`CATALOG_ENABLED_NO_RATE_IDS`，免倍率白名单，不按本账号未开通一刀切；本账号 `status=disabled` 所以列不出）；华为云上游没有的 `kimi-k3.2-flash` 不进表（r16 的钉入已在 r17 撤回，2026-12-27 实发 404 `ModelArts.81009`）。
- 说明：果办 OfficeAce 企业版下线公告提到 `DeepSeek-V4.1-Flash`、`DeepSeek-V4-Flash-0731`、`GLM-5.1`；插件目录按账号实时计费清单交集显示，不按公告硬删 API 模型。2026-12-24 实发里 `deepseek-v4-flash-0731` 与 `glm-5.1` 已调不通，按实测移出静态表并列入 `UNAVAILABLE_IDS`；上游恢复后需重测再加回。

## 登录与续期

- `magpie plugin login codearts`：浏览器完成华为云 OAuth。凭据（临时 AK/SK、`security_token`、`refresh_token`、`model_app_key` / `model_app_secret`）存在 magpie 自己的 `plugin-auth.json`；CodeArts 侧沿用既有刷新逻辑，未改协议。
- `magpie plugin login officeace`：提供「华为云账号」与「添加其他华为云账号」两个入口；第二入口每次新开一次性隔离窗口，避免日常浏览器的登录态把加号带回旧账号。
- OfficeAce 的 STS 凭据到期前 10 分钟自动续期；`auth.refresh` 并发请求合并。
- 登录态形状沿用既有格式，老用户换插件不用重登。
- 插件不提供账号或凭据导出功能；`authFile` 只读，仅用于复用已有登录态。删除 magpie 账号不会删除华为云侧数据，也不会删除本地已有备份。

## 额度

- CodeArts：读取账号的积分批次（套餐 / 按需 / 赠送），显示最早到期的批次并上报 `runsOutAt` / `runsOut`；每日「每日领取」积分有效 30 天。免费额度模型要求当天领取福利：新北京日首次调用会在聊天前按 IDE 同款流程领取 `benefit`，未领取前只把免费池模型看作不可用。
- OfficeAce：把订阅面返回的套餐桶（`officeace_points`）与活动桶（`bonus_skus`）转成 magpie 的额度窗口；已过期或剩余为 0 的桶在有活桶时收进折叠区；每个未到期活动桶各自携带 `runsOutAt` / `runsOut`，按先到期先消耗展示。
- 额度查询失败如实带原因抛出，不吞错；重复签到按幂等处理（当日重复领取返回 `claimed`，`credit: 0`）。

## 签到与插件选项

两个 provider 都只实现 `auth.checkin`：开关（设置 → 用量 → 每日自动签到）与每个账号行的「立即签到」按钮都由 magpie 提供；插件不写定时器、不新增重复开关，调度按北京时间每账号每天一次。

CodeArts 每日签到走 `POST /v1/ops/claim` → `/confirm`（IDE 的「限时福利 → 每日领取」）；OfficeAce 走 `POST /v1/subscription/bonus/claim`。签到失败不影响额度显示与对话。

**所有风险动作默认关闭**：

| 选项 | 作用 | 默认 |
|---|---|---|
| `invite_mode`（CodeArts 账号页插件选项）/ `invite` | 自动邀请：登录时取码、新注册账号确认邀请关系（只认新账号，旧账号重登跳过） | 关 |
| `autoUpdate`（OfficeAce） | 自更新兜底（`src/auto-maintenance.mjs`）；也可用 `MAGPIE_OFFICEACE_AUTO_UPDATE=1` 开启 | 关 |
| `autoTrialClaim`（OfficeAce） | 自动领取「个人体验版」0 元 trial 订单；也可用 `MAGPIE_OFFICEACE_TRIAL_CLAIM=1` 开启 | 关 |
| `auto_renew`（OfficeAce 供应商设置页的「自动续费保活」开关；`options.autoRenew` 或 `MAGPIE_OFFICEACE_AUTO_RENEW=1` 也可开启） | 通过华为云费用中心官方 BSS 接口给账号使用中的 OfficeAce 包年包月主资源打开「自动续费」开关（只设置开关，不立即下单/扣款；到期前由华为云按规则扣款）；`MAGPIE_OFFICEACE_NO_AUTO_RENEW=1` 强制关闭 | 关 |

- 自动续费保活：Magpie 供应商设置页的开关「自动续费保活」（键 `auto_renew`）打开前会再确认一次；插件每次检查时实时读取 `magpie.option("officeace", "auto_renew")`，切换开关不用重启宿主。`autoRenew` 只对 `status=2`（使用中）的 OfficeAce 主资源设置 `expire_policy=3`（到期自动续费），已开启、过期/冻结、没有资源时都不发写请求；只开不关，已有自动续费不会取消。默认关闭，开启后 `usage()` 与每日签到会顺带检查（6 小时缓存，失败 15 分钟重试）。可用 `autoRenewTimes`（0-99，0=不限次数）、`autoRenewPeriodType`（`MONTH` / `YEAR`，缺省沿用原订购周期）、`autoRenewCheckTtlMs` 微调。
- 邀请缓存只写 `~/.cache/magpie/codearts-invite.json`（不含凭据），不修改 magpie 的 `plugin-auth.json` / `logins.json`；取码只在登录问答 `ask()` 中执行，每个账号 24 小时最多尝试生成一次。OfficeAce 订阅面没有邀请端点，不伪造同名开关。
- CodeArts 可调选项：`maxInflight`（上限 3）、`retryBudgetMs`、`retryDelays`、`queueBudgetMs`、`firstByteTimeoutMs`（默认 60000）、`idleTimeoutMs`（默认 120000）、`modelsCacheTtlMs`（默认 300000）、`thinking`、`ledgerPath`。
- OfficeAce 可调选项：`maasProbeMs`、`maasWatchMs`、`maasWatchIntervalMs`、`authFile`、`autoRenewCheckTtlMs`、`autoRenewTimes`、`autoRenewPeriodType`。
- 环境变量：`MAGPIE_OFFICEACE_AUTO_UPDATE=1`、`MAGPIE_OFFICEACE_NO_AUTO_UPDATE=1`、`MAGPIE_OFFICEACE_TRIAL_CLAIM=1`、`MAGPIE_OFFICEACE_NO_TRIAL_CLAIM=1`、`MAGPIE_OFFICEACE_AUTO_RENEW=1`、`MAGPIE_OFFICEACE_NO_AUTO_RENEW=1`、`MAGPIE_CODEARTS_LEDGER`、`MAGPIE_CODEARTS_RECORDS`。

## 安装与测试

```bash
magpie plugin add github:Johorion/magpie-officeace-plus
magpie plugin login codearts
magpie plugin login officeace
```

仓库是公开的；本机 git 需要 GitHub 授权时，可先执行 `gh auth login`。

```bash
node --test "tests/*.test.mjs"     # 全部离线测试
node scripts/check-ua.mjs .        # 出站 UA 静态检查
node scripts/doctor.mjs            # 只读离线自检（不联网、不打印凭据）
npm run check                      # doctor + check-ua
node scripts/probe-live.mjs --run  # 经 3426 的只读 GET /v1/models（手工执行，默认不联网）
node --check index.mjs src/*.mjs src/codearts/*.mjs scripts/*.mjs
```

- `scripts/probe-live.mjs` 拒绝直连 3425，只走本机 3426 shim；默认只打印计划不联网。
- `scripts/doctor.mjs` 不输出任何凭据，只读统计账号库里两个渠道的账号数。
- CI 在 `.github/workflows/` 中运行语法检查、离线测试与 `npm pack --dry-run`。

## 目录结构

```text
index.mjs                    OfficeAce（果办）provider：OAuth、续期、目录、转发、额度、签到、登录入口
src/codearts/index.mjs       CodeArts（码道）provider：OAuth + DPoP、SDK-HMAC 签名、会话闸门、SSE 折叠/改写、模型目录、额度、签到、邀请
src/codearts/invite.mjs      CodeArts 邀请码缓存/生成/确认（默认关闭）
src/redact.mjs               统一脱敏：redactText / redactSummary / redactHeaders
src/chat.mjs                 OfficeAce 转发、错误诊断、429 冷却
src/api.mjs                  OfficeAce 目录 / 订阅 / 额度 / 签到 / trial
src/login.mjs                OfficeAce 登录、token 交换、STS 续期、凭据持久化
src/maas.mjs                 MaaS 权限校验、目录
src/auto-maintenance.mjs     自更新兜底（默认关闭）
src/auto-renew.mjs           自动续费保活（华为云 BSS 官方开关，默认关闭）
src/console-browser.mjs      受控浏览器与 MaaS 控制台
src/isolated-login.mjs       「添加其他华为云账号」一次性隔离窗口
src/models.mjs               OfficeAce 目录过滤、倍率与模型条目
src/model-limits.mjs         共享 limit/tag/显示名归一（1M 归一、<1M K tag、16 字合并）
src/crypto.mjs               V11 与华为云签名
src/constants.mjs            域名、出站 UA、静态模型
src/accounts.mjs / src/login-method.mjs / src/officeace-client.mjs / src/phone.mjs / src/credential.mjs
scripts/doctor.mjs           只读离线自检（不联网、不打印凭据）
scripts/probe-live.mjs       经 3426 的只读探活（禁止直连 3425）
scripts/check-ua.mjs         出站 UA 静态检查
docs/internals.md            协议事实、判据与技术附录
tests/*.test.mjs             离线 mock 测试
```

## 已知限制

- 流式输出开始后不会透明重试，是否重试由调用方 / 宿主决定。
- OfficeAce 上游目录不返回上下文与输出上限；插件用官方公开规格补全 5 个实发可用已知模型的上下文、输入模态与思考档并归一，目录真实值优先；输出上限不写。`glm-5.3-flash` / `kimi-k3` 的图片输入与思考档来自模型厂商官方文档；上游新增模型未带上下文时，新模型不显示上下文，仅在目录返回真实值后显示。`glm-5.1` 与 `deepseek-v4-flash-0731` 2026-12-24 实发已调不通，从静态表移出并列入 `UNAVAILABLE_IDS`。
- CodeArts 思考档由账号登录后调用 `POST /v1/model/thinking-variants` 动态读取，未登录静态表不写 `variants`；不同账号返回可能不同，以账号接口返回为准；非视觉模型带图返回 406 `InferHub.001001020.406`。
- 临时 AK/SK / `security_token` 续期与 IAM 手机号读取沿用原实现，未改协议。
- OfficeAce 与 CodeArts 共用一套华为云凭据来源；OfficeAce 的 `model_info` 后台补拉按账号缓存 6 小时。
- 「未接入 MaaS」时开通预置服务只能在华为云控制台手动完成，插件只做「检测 + 把你送到对的地方」；控制台是浏览器 Cookie 会话，不能用 OAuth 凭据换。
- 多账号时 `authorize()` 拿到的是 provider 级账号，探测使用 provider 记录的凭据；要开通另一个账号请在控制台右上角切换。
- 受控浏览器保存的是会话 Cookie（`J_SESSION_ID`），服务端判失效时窗口会回到登录页，再登一次即可。
- 验证码 / 滑块不代解，只如实上报 `captcha_required`；请在官方页面手动完成后重试。
- 平台协议来自对桌面端的静态分析，上游变更可能导致失效。

## 许可与来源

MIT，见 [LICENSE](LICENSE)；修改与参考来源见 [NOTICE.md](NOTICE.md)。变更记录见 [CHANGELOG.md](CHANGELOG.md)。技术细节见 [docs/internals.md](docs/internals.md)。

本插件的协议实现参考了社区开源实现（MIT 许可），相关协议结论与接口行为在此说明（完整许可说明见 [`NOTICE.md`](NOTICE.md)）：

| 方向 | 用在哪 |
|---|---|
| 社区开源实现（MIT） | V11 签名（`signV11Request`）的派生密钥公式、credential scope 里的服务名 `apic` |
| 社区开源实现（MIT） | 登录域与订阅面**不是同一个主机**这条结论 |
| Magpie 插件契约（MIT） | 插件钩子契约（含文档未列的 `auth.checkin`） |
