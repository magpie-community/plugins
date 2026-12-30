# MistralVibe2API

[![CI](https://github.com/handsomezhuzhu/MistralVibe2API/actions/workflows/ci.yml/badge.svg)](https://github.com/handsomezhuzhu/MistralVibe2API/actions/workflows/ci.yml)

把你的 **Mistral Vibe API key** 变成一个任何第三方 agent 都能用的供应商：一个反代，把请求伪装成官方 Vibe CLI 发出的样子转发给 Mistral。

可以当 **magpie / OpenCode 插件**用（推荐），也可以当**独立反代服务器**用（OpenAI 兼容 + Anthropic 兼容）。

> **背景**：Mistral 通知自 2026-12-01 起，通过非 Mistral 产品（第三方编程工具 / harness）使用 Vibe key 的用量将计入每月的免费 API 额度，而不再计入 Vibe 额度。本项目的思路是：让请求在 Mistral 侧看起来就是官方 Vibe CLI 发出来的。

---

## 调研结论：Vibe CLI 是如何发起请求的

以下全部读自官方开源仓库 [mistralai/mistral-vibe](https://github.com/mistralai/mistral-vibe)（v3.2.4，2026-12-11）及其依赖的 SDK：

### 端点与认证

| 项目 | 值 |
| --- | --- |
| 推理端点 | `POST https://api.mistral.ai/v1/chat/completions`（OpenAI 兼容，流式 `stream: true`） |
| 认证头 | `Authorization: Bearer <Vibe API key>` |
| key 的来源 | `chat.mistral.ai/code/extensions`（Console → Code → Vibe CLI），类型为 **Vibe**，与 Studio key 分开管理、单独计量 |
| 其他地址 | `https://console.mistral.ai/api/vibe/whoami`（返回租户的 `vibe_base` / `api_base`）、`https://chat.mistral.ai/api/v1/code/managed-config`（企业管控配置） |

代码依据：

- `vibe/core/config/_defaults.py`：`DEFAULT_MISTRAL_API_BASE = "https://api.mistral.ai/v1"`、`DEFAULT_VIBE_BASE_URL = "https://chat.mistral.ai"`
- `harness/runtimes/python/python/mistralai_vibe_local_harness/vibe/adapters/mistral.py`：`execute_mistral_completion()` 用官方 `mistralai` SDK 的 `client.chat.stream_async(...)` 发请求，`server_url` 由 `api_base` 推导
- `pyproject.toml`：CLI 固定依赖 `mistralai==3.5.0`（PyPI 上 SDK 已到 3.11.0，但 CLI 仍锁 3.5.0，所以 UA 不变）

### 请求长什么样

CLI 实际发出的请求（抓包等价物）：

```http
POST https://api.mistral.ai/v1/chat/completions
Authorization: Bearer <Vibe key>
User-Agent: speakeasy-sdk/python 3.5.0 2.935.1 1.0.0 mistralai
Content-Type: application/json
Accept: text/event-stream        # 流式时
```

```json
{
  "model": "mistral-medium-latest",
  "messages": [{"role": "user", "content": "..."}],
  "temperature": 0.2,
  "max_tokens": 4096,
  "tools": [{"type": "function", "function": {"name": "...", "parameters": {...}}}],
  "parallel_tool_calls": true,
  "reasoning_effort": "medium",
  "stream": true
}
```

要点：

- **User-Agent 是 `mistralai` Python SDK（Speakeasy 生成）的 UA**：`speakeasy-sdk/python 3.5.0 2.935.1 1.0.0 mistralai`（版本号随 SDK 升级，见 `mistralai/client/_version.py`）。除此之外 SDK 不发任何自定义头。
- 请求体就是标准 OpenAI chat completions；`reasoning_effort` 只对会推理的模型发；Mistral 拒绝 greedy sampling 带 `top_p`，所以 CLI 有温度时才带 `top_p`。
- 响应是标准 OpenAI SSE（`choices[0].delta.content` 可能是字符串，也可能是 `[{type:"text"}]` / `[{type:"thinking"}]` 分片数组；usage 在最后一个 chunk）。

### CLI 实际请求的模型名：`mistral-vibe-cli-*`（v3.2.x 起默认改用 Large 4）

用真实 Vibe key 实测 `/v1/models` 和 `/v1/model-catalog?surface=vibe-code`（CLI 自己读这个目录）发现：

| 线报模型名 | 实际身份 |
| --- | --- |
| `mistral-vibe-cli-latest` | 旧版 harness `LocalModelRoute` 的默认模型，即 Mistral Medium 3.5（`mistral-medium-latest` 的别名） |
| `mistral-vibe-cli-with-tools` | 联网搜索等 utility 调用的默认模型 |
| `mistral-vibe-cli-fast` | 快速 utility 模型（标题生成等），v3.2.4 仍在使用（`_narration.py` 的 `_NARRATION_MODEL`） |

**v3.2.0 起的两个变化**（读 `vibe/core/config/vibe_schema.py` 与 `_retired_medium_3_5.py`）：

- CLI 的内置默认模型从 `mistral-vibe-cli-latest`（Medium 3.5）换成 **`mistral-large-4-0`**（`DEFAULT_ACTIVE_MODEL_CONFIG`，`thinking="high"`、1M 上下文）。
- Medium 3.5 已从内置模型里移除，且 **Mistral 对 t3 及以下（Free / Pro）的 Vibe key 直接拒绝该模型**；CLI 只保留一个提示，并把 `mistral-vibe-cli-latest` / `mistral-vibe-cli-with-tools` 作为"替代模型"的别名继续出现在目录里。

所以代理的静态目录仍保留三个 `mistral-vibe-cli-*` 名字（老配置、老客户端还在用），**但默认推荐 `mistral-large-4-0`**——这是官方 CLI 现在真正发上去的模型名。

模型目录原文（节选）：`{"id":"mistral-medium-latest","label":"Mistral Medium 3.5","aliases":["mistral-medium","mistral-medium-3.5","mistral-vibe-cli-latest"],"max_context_length":262144,...}`。

**这很可能是计量归属的真正开关**：Mistral 的 Vibe 表面按模型名路由（目录里还有 `zai-glm-5-3-flash-vibe-free` 这种 Vibe 专属变体），所以代理默认优先使用 Vibe 表面的模型名（`mistral-vibe-cli-*` 与 CLI 的新默认 `mistral-large-4-0`），其次才是通用模型名。

### Vibe 表面目录全貌（2026-12-30 实测，付费 key 可见 7 条）

`GET /v1/model-catalog?surface=vibe-code` 只返回 Vibe 表面可用的模型（对比 `/v1/models` 的通用模型列表）：

| id | 名称 | 上下文 | 备注 |
| --- | --- | --- | --- |
| `mistral-large-4-0` | Mistral Large 4 | 1M | 目录标记 recommended；v3.2.0 起是 CLI 的内置默认 |
| `mistral-5-0-flash` | Mistral 5 Flash (Preview) | 1M | 2026-12 新上；reasoning `low`/`high`/`max`；图片上限与价格未实测 |
| `mistral-5-0-nano` | Mistral 5 Nano (Preview) | 1M | 2026-12 新上；同上 |
| `mistral-medium-latest` | Mistral Medium 3.5 | 256K | 别名含 `mistral-vibe-cli-latest`；t3 及以下被拒 |
| `zai-glm-5-3` | GLM 5.3 | 1M | 无视觉 |
| `zai-glm-5-3-flash` | GLM 5.3 Flash | 1M | |
| `deepseek-v4-1-flash-1017` | DeepSeek V4.1 Flash | 1M | |

`zai-glm-5-3-flash-vibe-free` 在付费 key 的目录里已不再出现（免费套餐 key 的降配变体，见下文），静态目录里仍保留，登录后按账号实际可见的目录合并。

**关于 `-vibe-free` 的实测结论**：它与普通版 `zai-glm-5-3-flash` 的响应头、usage、限流逐字段一致，目录条里也没有任何 pricing/free 字段，而 GLM 5.3 Flash 在 API 定价页明码标价（$0.15/M in、$0.5/M out）。它的上下文被砍到 256K、aliases 挂着普通版 id——形态上是"免费套餐用户的降配路由"，**不是不消耗额度的白嫖通道**。

### Mistral 靠什么区分"Vibe 用量"和"API 用量"

公开信息拼出来的一致结论：

- Mistral 帮工单明确说 *"the Vibe API key is handled differently than the others as we want to provide higher token and rate limit for using the Vibe CLI"*——Vibe key 是单独的类型。
- 付费套餐Console 有两条额度：**Included API usage**（约 $30/月）和 **Included Vibe Code usage**（约 $300/月），每月 1 日 UTC 重置；Enterprise 的 Admin usage API 里 `vibe_usage` 与 `chat`/`completion` 也是分开的项。
- 2026-12-01 起的邮件说明：**按请求来源**分流——非 Mistral 产品发来的用量记到 API 额度。

因此本项目的策略是让转发请求在协议层面与 Vibe CLI 完全一致：

1. 同一个端点 `https://api.mistral.ai/v1/chat/completions`；
2. 同一个 Vibe key（Bearer）；
3. 同一个 User-Agent（`speakeasy-sdk/python 3.5.0 …`，可用环境变量/插件选项覆盖，SDK 升级时跟着改）；
4. **优先使用 Vibe 表面的模型名**（CLI 现默认 `mistral-large-4-0`，`mistral-vibe-cli-*` 作为兼容名保留），这是 CLI 真正发上去的线报名；
5. **只透传 `content-type` 和 `accept`**，其余客户端头全部剥掉（`user-agent`、`x-stainless-*`、`x-title`、`origin`、`referer`、`anthropic-*`、`x-api-key`、cookie……）， Mistral 看不到前端是哪个 harness。

### ✅ 2026-12-01 政策生效后：关键在请求体的归属 metadata（实测）

政策生效后我一度判断"指纹已失效"，**那是错的**。真正决定计费归属的不是 UA，而是请求体里 `metadata` 的**归属字段**。

贡献者 [@Alexander4731](https://github.com/Alexander4731) 的 [PR #1](https://github.com/handsomezhuzhu/MistralVibe2API/pull/1) 指出官方客户端会带 `metadata.call_source: "vibe_code"`，顺藤摸瓜在官方仓库找到完整定义（`vibe/core/telemetry/types.py` 的 `TelemetryRequestMetadata`、`build_metadata.py`）：每次 provider 请求都携带一组会话归属字段，Mistral 靠它把 completion 归入 `quota.request_done`（Vibe 请求计量）。

**实测对比（付费 Vibe key，政策生效后）：**

| 请求方式 | Vibe 池 | API 池 |
| --- | --- | --- |
| 无 metadata（旧版代理） | 0 | +0.0047pp |
| 仅 `call_source` | 0 | +（仍旧记 API） |
| **完整归属 metadata** | **+0.003866pp** | **0** |
| 经完整代理端到端（OpenAI 路由） | +0.004572pp | **0** |
| 经完整代理端到端（Anthropic 路由） | +0.004928pp | **0** |

代理现在给每个 `/chat/completions` 请求补上 CLI 同样的归属块：

```json
"metadata": {
  "call_source": "vibe_code", "call_type": "main_call", "host_kind": "local",
  "session_id": "<同一对话稳定的 UUID>", "agent_entrypoint": "cli",
  "client_name": "vibe_cli", "client_version": "3.2.4", "agent_version": "3.2.4",
  "version": "3.2.4", "os": "<本机>", "arch": "<本机>", "os_version": "<本机>"
}
```

- **`session_id` 按对话稳定，且是 CLI 的形状**：官方 CLI 的会话 ID 是**完整小写 UUID**（v3.2.3 的 `vibe --session-id UUID` 只接受这种形状，会话目录名取它的前 8 位）。
  代理由首条用户消息派生同一个 UUID，同一对话的多轮请求归为同一会话；原来发的 `vibe-<8位hex>` 是任何 CLI 版本都不会产生的形状，已改掉
- 想固定会话时用 `VIBE_SESSION_ID`（插件选项 `vibeSessionId`）；调用方在 `metadata.session_id` 里显式给出的值仍然优先
- 调用方显式提供的同名字段优先（逐字段保留）
- **`version` / `agent_version` / `client_version` 跟官方 CLI 版本走**：v3.1.5 之前它们也是 3.1.5，v3.2.0 起是 CLI 的 `__version__`（当前 3.2.4，见 `src/core.mjs` 的 `VIBE_CLI_VERSION`）。旧版本号会让请求看起来像被重放的老客户端，所以用 `VIBE_CLI_VERSION`（插件选项 `vibeVersion`）覆盖，而不是手改。
- `os` 和 `arch` 取自代理运行时（Windows 使用 `windows` 作为系统名），`os_version` 取自 `node:os` 的 `release()`。空字段会省略
- 同时按 Mistral 的封闭 schema 丢弃它不接受的字段（`reasoning_content` / `reasoning` 只是其中之一，否则 422），规则见下一节
- **没有伪造的部分**：`user_plan`、`message_id`、`parent_session_id`、`experiment_attributes` 依赖账号或会话内部状态，代理不发；CLI 的 `metadata` 里它们本身也常是缺省的（`exclude_none`）

#### 仍然存在的限制

1. **Mistral 随时可能收紧**：这依赖官方字段被接受，属于"让请求看起来像官方客户端"，不是官方授权的第三方通道。若哪天失效，第一件事是重新核对官方 `build_metadata.py` 有没有新增必填字段。
2. **需要 Vibe 类型 key**（`plan_type: CHAT`）：API key 无论带什么 metadata 都记 API 池（见下一节实测）。
3. **OAuth 路径不可行**：CLI 有 OAuth 登录（`auth.mistral.ai`，`client_id` 为内部注册，`VIBE_CLI_OIDC_ENABLED` 控制），但那是私有的客户端身份，第三方实现属于冒用，且 token 校验（issuer/audience/client_id）随时可收紧。

### 自动丢弃不兼容字段（默认开启，Issue [#3](https://github.com/handsomezhuzhu/MistralVibe2API/issues/3)）

Mistral 的 `chat/completions` 请求 schema 是封闭的（`additionalProperties: false`）：请求里任何一个它不认识的字段都会让**整条请求**被拒——422、`code 3051`、`store: Extra inputs are not permitted`。而很多 harness（Claude Code、OpenCode、各家 agent 框架）没法配置"不发哪些字段"，它们总是带着 OpenAI 的字段来。

所以代理在转发前按 Mistral 的 schema 把不接受的字段丢掉，三条路径（独立反代的 `/v1/chat/completions`、`/v1/messages`，插件的 loader `fetch`）都生效，无需配置、没有开关。2026-12-30 在真实上游逐项实测：

| 层级 | 丢弃的字段（实测 422） | 保留的字段 |
| --- | --- | --- |
| 顶层 | `store`、`user`、`logit_bias`、`prompt_cache_retention`、`safety_identifier`、`max_completion_tokens`、`seed`、`verbosity`、`thinking`、`web_search_options`、`enable_thinking` 等 OpenAI / 其他厂商字段 | Mistral schema 列出的全部字段：`temperature`、`top_p`、`max_tokens`、`stop`、`random_seed`、`response_format`、`tools`、`tool_choice`、`reasoning_effort`、`prompt_cache_key`、`service_tier`、`parallel_tool_calls`、`metadata`（保持开放）…… |
| 消息 | 所有 role 的 `name`（`tool` 消息除外）、assistant 的 `refusal` / `reasoning_content` / `reasoning` / `cache_control` | `role`、`content`、assistant 的 `tool_calls`、tool 消息的 `tool_call_id` 和 `name` |
| 内容块 | 块上的 `cache_control`、`citations` 等 | `text`、`image_url`（含 `detail`）、`document_url` 等 Mistral 块类型 |
| 工具调用 / 工具定义 | `cache_control`、Gemini 签名等 | `id`、`type`、`function.name` / `arguments` / `description` / `parameters` / `strict` |

几点说明：

- **只丢不改名**：`max_completion_tokens` 不会被映射成 `max_tokens`，`seed` 不会变成 `random_seed`。改名是在猜调用方的意图，丢弃只是忘掉一个可选的开关。
- **Mistral 自己的字段原样透传**，哪怕是模型不支持的值：比如 Large 4 对 `top_k` 回 400 `top_k sampling is not enabled for this model`、对 `reasoning_effort: "none"` 回 400。这是模型给的答案，代理不替它回答。
- **未知 role / 未知内容块类型也原样透传**（比如 `developer`），由 Mistral 决定接不接受。
- `stream_options` 现在上游已接受（实测 200），不需要丢弃。
- 想核对 Mistral 当前的字段列表，看 `src/core.mjs` 里的 `MISTRAL_*_FIELDS` 常量；来源是 `docs.mistral.ai/openapi.yaml` 的 `ChatCompletionRequest` 及其子 schema。

### 历史记录：早先以为计量归属由 key 类型决定（已被上一节推翻）

> 以下是 2026-11 的实测记录，结论是"归属由 key 类型决定"。**2026-12-01 政策生效后的实测推翻了它**：归属由请求里的 metadata 归属块决定，key 类型只影响模型门控。保留这段是因为它解释了 `identifyKey` / 额度窗口为什么还在（用它区分免费 Vibe key 能调哪些模型）。

用三种 key 交叉实测（2026-11，同账户）：

| key 类型 | `whoami` 的 `plan_type` | 能用的模型 | 用量记哪个池 |
| --- | --- | --- | --- |
| Vibe key（付费） | `CHAT` | 完整目录（DeepSeek、GLM 1M、Large 4…） | **Vibe 池** |
| Vibe key（免费） | `CHAT` | 仅 `*-vibe-free` 变体（完整版 403 `tier_not_allowed`） | **Vibe 池** |
| API key（非 Vibe） | `API` | 完整目录，但 `*-vibe-free` 反而 403 | **API 池** |

决定性的对照实验：拿 API key 用**完整的 Vibe CLI 指纹**（同 UA + `mistral-vibe-cli-latest` 模型名）发 3 个请求——

- Vibe 池（$300）：**$0 变化**
- API 池（$30）：**+$0.0073**（与按 CLI 公式算出的成本一致）

**结论：反代能让任何 key 在功能上跑通（端点 / UA / 模型名全部接受），但"用量记 Vibe 额度"这个好处只有 Vibe 类型 key 能拿到**——Mistral 按 key 类型分流，UA 和模型名改不了归属。所以本项目的正确用法是**接入 Vibe key**（chat.mistral.ai/code/extensions 创建的那种）；API key 接进来功能正常，但计费上没有收益。

实测补充（2026-11，真实 Vibe key）：

- 三种组合（Vibe UA + vibe-cli 模型 / Claude UA + vibe-cli 模型 / 无 UA + 通用模型）都返回 200，限流头一致（1M tokens/min、2000 req/min，即 Vibe 套餐级限额，跟着 key 走）；
- `console.mistral.ai/api/vibe/whoami` 用该 key 可查（返回 `plan_type`、`api_base`、`vibe_base`）；其余用量端点（`/api/vibe/usage` 等）是 dashboard 会话鉴权，API key 拿不到——所以插件的 usage 钩子默认不查；
- 代理全链路（OpenAI 流式、Anthropic `/v1/messages`、`mistral-vibe-cli-latest` 模型）实测通过。
- **计量归属已实锤**：经代理发请求后，`/v1/billing/budget` 里 `vibe_budget` 的百分比上涨幅度与本地按 CLI 公式算出的成本**分毫不差**（$0.000954），`api_budget` 一动不动——代理流量全部计入 Vibe 额度。

---

## 用量、缓存命中与消耗：能拿到什么

Mistral 的计费用量分三个层次，全部实测可用（Vibe key 即可，无需 Enterprise）：

### 1. 每请求的缓存命中与 token 明细（无需额外端点）

每次 chat completion 响应的 `usage` 里就有，流式的最后一个 chunk 同样带：

```json
"usage": {
  "prompt_tokens": 3012, "completion_tokens": 4, "total_tokens": 3016,
  "prompt_tokens_details": { "cached_tokens": 2944, "cache_write_tokens": 0 },
  "completion_tokens_details": { "reasoning_tokens": 0 },
  "service_tier": "standard"
}
```

- `prompt_tokens_details.cached_tokens`——**缓存命中**的输入 token（Mistral 自动缓存，重复 prompt 第二次即命中，实测命中率 97.7%）
- `prompt_tokens_details.cache_write_tokens`——写入缓存的 token
- `completion_tokens_details.reasoning_tokens`——推理 token

CLI 自己的记账读的就是这几个字段（harness `adapters/_reply_usage.py` 的 `RustTokenUsage`）。代理的 Anthropic 转换会把它们映射成 Claude Code 认得的 `cache_read_input_tokens` / `cache_creation_input_tokens`。

### 2. 账号级余额与消耗（Vibe key 直接可查）

CLI 自己的账号读取（`vibe/app_server/_billing.py`）用这两个公开端点：

```bash
curl -H "Authorization: Bearer $VIBE_KEY" https://api.mistral.ai/v1/billing/subscription
# {"plan_name":"INDIVIDUAL","payg_enabled":false,"vibe_payg_enabled":false,"enterprise":false}

curl -H "Authorization: Bearer $VIBE_KEY" https://api.mistral.ai/v1/billing/budget
# {"vibe_budget":{"usage_percentage":13.92,"initial_budget":300.0,"currency":"USD",
#                 "reset_at":"2026-12-01T00:00:00Z","payg_enabled":false},
#  "api_budget":{"usage_percentage":0.92,"initial_budget":30.0,...}}
```

- **Vibe 额度**（`vibe_budget`）和 **API 额度**（`api_budget`）是两个独立的池，每月 1 日 UTC 重置——双池结构在此实锤
- `/budget` 需要 key 带 `see_org_inference_usage` 权限；没有该权限的成员会拿到 403，属正常
- 另有 `console.mistral.ai/api/vibe/account-context`（组织/工作区/付费 entitlement）和 `/api/vibe/whoami`

### 3. 本地成本核算（CLI 同款公式）

插件和独立反代按 CLI 的公式（harness `_completion_budget.py` 的 `CompletionPricing.cost`）用官方定价（mistral.ai/pricing/api）计算每次请求的成本：

```
cost = (未命中输入 × 输入价 + 命中输入 × 缓存价 + 输出 × 输出价) / 1,000,000
```

实测该公式算出的 $0.000954 与 billing 端点的实际扣减完全一致。没有公开标价的模型（Medium 3.5 等 Vibe 套餐内模型）不计价，`cost_known` 标记为 false 而不是当 0。

**用法**：

- magpie 插件：`auth.usage` 钩子自动把 `/v1/billing/budget` 渲染成账号卡片上的两条额度窗口（`magpie quota` 可见）
- 独立反代：`GET /usage` 一次性返回本地累计统计（按模型分组的请求数、输入/输出/命中/推理 token、成本、缓存命中率）+ 实时 billing 读取

---

## 方案一：magpie / OpenCode 插件（推荐）

插件把 Vibe key 注册成一个供应商，magpie 网关负责协议转换（Anthropic / Responses / Chat 互转）、多账号、故障切换，插件的 `fetch` 负责把请求改成 Vibe CLI 的指纹后转发。

```bash
# 从 git 仓库安装（推荐，任何人可用）
magpie plugin add github:handsomezhuzhu/MistralVibe2API

# 或本地目录就地加载（不改动任何文件）
magpie plugin add /path/to/MistralVibe2API

# 登录：粘贴你的 Vibe key
magpie plugin login mistral-vibe

# 验证
magpie plugin
magpie provider test mistral-vibe
```

之后所有 agent 都可以用 `mistral-vibe/mistral-vibe-cli-latest` 这样的模型 id。

> 首次添加插件时 magpie 会自动下载 Bun 运行时（约 110MB），之后所有插件都跑在它上面。

### 版本与更新（不发布 npm，只认 Git tag）

本项目**不发布到 npm**，`package.json` 里的 `name` 只用于缠包和本地安装，直接 `npm publish` 会被拒（这个包名属于别人）。分发只走 Git：

| 要什么 | 怎么做 |
| --- | --- |
| 看有哪些版本 | `git tag -l 'v*'`，或 GitHub 的 Tags 页面 |
| 装某个固定版本 | `magpie plugin add github:handsomezhuzhu/MistralVibe2API#v0.2.0` |
| 装最新的 master | `magpie plugin add github:handsomezhuzhu/MistralVibe2API` |
| 更新已装的插件 | `magpie plugin update mistral-vibe`（拉最新提交），或先改成指向某个 tag |
| 本地验证某个 tag | `git checkout v0.2.0 && npm test` |

当前版本对应 `package.json` 的 `version`，和 Git tag 一一对应（tag `v0.2.0` = 0.2.0）。


插件选项（`magpie plugin options mistral-vibe '<json>'`）：

| 选项 | 说明 |
| --- | --- |
| `upstreamBase` | 覆盖上游，默认 `https://api.mistral.ai/v1`（区域端点如 `https://api.eu.mistral.ai/v1`） |
| `userAgent` | 覆盖伪装的 User-Agent |
| `vibeVersion` | 归属块里报的 CLI 版本，默认 `3.2.4`（想装成旧版 CLI 时用） |
| `vibeSessionId` | 归属块里报的会话 ID，默认按对话派生一个 UUID（CLI 的 `vibe --session-id` 形状）；想固定会话时用 |
| `extraHeaders` | 额外上游头，如 `{"origin": "https://chat.mistral.ai"}` |
| `usageUrl` | 可选用量查询地址，返回 `{plan, used, limit}`；Mistral 没有公开的按 key 用量 API，默认不查 |
| `attribution` | 计费池开关（默认 `true`）：`true` = 请求带 Vibe 归属块，**流量记 Vibe 池（$300）**；`false` = 不带，流量记 API 池（$30）。实测对 Vibe key 和 API key 都生效——归属块才是计费开关，key 类型只管模型门控 |
| `keyPreference` | **已废弃**（2026-12 实测推翻其前提：计费池由归属块决定，与 key 类型无关）。仍被接受但无任何效果；旧配置里删掉即可 |
| `maxImages` | **图片上限开关，默认关闭**。开启后按模型的实际上限裁剪（见下方「图片数量上限」一节），超出的旧图替换成官方 CLI 的原句；关闭则原样透传 |
| `imageLimits` | **按模型覆盖上限**的 JSON，如 `{"deepseek-v4-1-flash-1017": 16, "mistral-large-4-0": 0}`；写多少用多少，`0` 表示该模型不裁剪。在 Plugins → Installed 的 Options 里填 |

### 图片数量上限（默认关闭，插件设置页有对应开关）

Mistral 对**每个模型**限制了单次请求能携带的图片数，超过就直接拒绝整条请求（`Total number of images exceeds the maximum allowed of N.`，`code 3051`），agent 这一轮就断了。2026-12 实测各模型的上限：

| 模型 | 单次请求图片上限 | 备注 |
| --- | --- | --- |
| `deepseek-v4-1-flash-1017` | **20** | Issue [#2](https://github.com/handsomezhuzhu/MistralVibe2API/issues/2) 报告的正是这个 |
| `mistral-medium-latest` / `mistral-vibe-cli-latest` / `mistral-vibe-cli-with-tools` | **8** | 官方 CLI 硬编码 8 就是按最严的模型定的 |
| `mistral-vibe-cli-fast` | **8** | `mistral-small-2603` 的别名 |
| `mistral-large-4-0` | **100** | |
| `zai-glm-5-3-flash` / `zai-glm-5-3-flash-vibe-free` | **100** | |
| `zai-glm-5-3` | 不接受图片 | 返回「Image input is not enabled for this model」，因此不设上限 |

**行为与官方 Vibe CLI 一致**（`adapters/mistral.py` 的 `_keep_recent_images`）：从最新的消息往前数，**保留最近的 N 张**，更旧的图片**原地替换成一行文本**，位置不变、历史不乱。替换的文本就是官方 CLI 的原句（`_DROPPED_IMAGE_TEXT`），一字不差：

```
[Image removed: only the 20 most recent images are sent]
```

之所以用英文原文而不是中文：这是发给模型看的，内容要和官方 CLI 发出的请求完全一致，不给上游任何「不像官方客户端」的信号。

- 计数是**跨整条请求**的（不同消息里的图一起算）
- 会话里的图片本身不会被删除，只在上行那一刻替换
- 开关关闭（默认）时完全不改动请求，`VIBE_MAX_IMAGES`（独立代理）同理

独立代理里用环境变量开启：`VIBE_MAX_IMAGES=20`（不设或 `off` 即关闭）。

#### 按模型手动配置上限

上表的数字可以**逐个模型覆盖**，不用等发版。三种写法都认，按顺序后者覆盖前者：**实测表 → 你给的覆盖表 → 全局默认值**。

**① magpie 插件：Options JSON 编辑器**（推荐，最灵活）

位置：**Plugins → Installed → Mistral Vibe 那一行的 Options**，或命令行：

```bash
magpie plugin options mistral-vibe '{
  "maxImages": 20,
  "imageLimits": {
    "deepseek-v4-1-flash-1017": 16,
    "mistral-large-4-0": 0
  }
}'
```

- `maxImages`：总开关，数字即开启（0 或删掉即关闭）
- `imageLimits`：按模型 id 写上限，**写多少用多少**，`0` 表示这个模型不裁剪
- 没在 `imageLimits` 里出现的模型，用实测表；实测表也没有的，用 `maxImages` 的值
- 新增一个模型（比如以后上了新模型）直接照 id 加进去就行

**② 插件设置页的开关**

位置：**Add provider → From plugins → Mistral Vibe → 编辑 → Models 下面 → Plugin options → 限制单次请求的图片数量**，拨到 On 再 Save。

它只是**总开关**（magpie 的这种开关只有开/关，没有数字输入框），打开后用实测表；想改具体数字，用 ① 的 JSON。

**③ 独立代理：环境变量**

```bash
VIBE_MAX_IMAGES=20                                          # 总开关
VIBE_IMAGE_LIMITS='{"deepseek-v4-1-flash-1017": 16}'        # 按模型覆盖
```

#### 在 magpie 下运行时：与 magpie 内置图片裁剪的关系

本插件声明的上游地址是 `https://api.mistral.ai/v1`，因此 `yetone/magpie` 会把本插件识别为 Mistral 供应商，并在**把请求交给本插件 `fetch` 之前**先执行内置的 `mistralImageLimit`（见 magpie `internal/gateway/mistral_images.go`）：

- **上限与步长**：硬编码上限 `20`、步长 `10`，超过 20 张时按 10 张一批把最旧的图片原地替换成 `[An earlier image is left out of this request.]`（即第 21–30 张保留 11–20 张，第 31–40 张保留 11–20 张）。
- **为什么不是一直留 20 张**：这是 magpie 专门做的 **Prompt Prefix Cache 保护**（如果每多 1 张就踢掉 1 张，每轮都会改动靠前的历史前缀，导致长对话每轮缓存失效；10 张一批可让中间 9 轮前缀字节级一致）。所以看到 token 在第 21、31 轮呈锯齿状回落是正常现象，不是 bug。
- **与本插件开关的叠加效果**：
  - **上限 ≥ 20 的模型**（DeepSeek V4.1 Flash 20 张、Large 4 / GLM 5.3 Flash 100 张）：在 magpie 下请求到达本插件前就已被压到 11–20 张，因此 DeepSeek 默认已受 magpie 保护，Large 4 / GLM 5.3 Flash 在 magpie 里也无法超过 20 张（想放开到 100 张需走独立反代）。
  - **上限 < 20 的模型**（Medium 3.5 / `mistral-vibe-cli-*` 的 8 张，或手动把 `imageLimits` 调到 `< 20`）以及**独立反代模式**：magpie 不会提前截到 8 张以下，此时由本插件的 `maxImages` 接管，严格保留最新 N 张并替换为官方 CLI 原句。


## Key 类型识别与计费归属

Mistral 有两种 key：**Vibe key**（`chat.mistral.ai/code/extensions` 创建，whoami 报 `plan_type: CHAT`）和 **API key**（Console 创建，`plan_type: API`）。**2026-12 实测修正：计量归属由请求体的归属 metadata 决定，不由 key 类型决定**——API key 带归属块一样记 Vibe 池，Vibe key 不带一样记 API 池（上方矩阵）。key 类型只影响**模型门控**（免费 Vibe key 只能调 `*-vibe-free` 变体，API key 调不了 vibe-free 变体，其余 403 `tier_not_allowed`）。

插件因此：

1. **登录时识别并标注**：`authorize` 调 whoami 判定类型，账号显示为 `vibe · …1f01` / `api · …1LwX`，类型存入 `metadata.keyType`；key 被拒时明确报错，whoami 不可达时按 `unknown` 接纳（不影响使用）
2. **已有 key 自动补识别**：在插件升级前登录的账号没有 `metadata.keyType`，loader（首次使用）和 usage（额度读取）会调一次 whoami 补判，并写回账号——**每个 key 只问一次 whoami**。写回用快照比对防竞态，写入失败不影响当次读取
3. **usage 报归属块所选的池**：`attribution: true`（默认）时所有 key 的流量都记 Vibe 池，usage 就把 Vibe 池作为计数窗口（路由读它），API 池作为 `aside` 窗口（卡片可见、路由不读）；`attribution: false` 时反过来。magpie 的路由据此在多账号间按剩余额度排序

### 在 magpie 里谁优先接流量（重要）

**插件不注册自定义路由策略，走的是 usage 窗口通道**：每个账号报"自己的流量真正消耗的那个池"，magpie 内置策略按剩余额度排序。源码验证过自定义策略拿到的 seats 里没有 key 类型（只有 `key/account/known/used/soon/...`），而归属块让池的选择与 key 类型无关，所以窗口通道是唯一且足够的机制。

生效前提：**provider / 分组 / 网关 key 的路由必须是会读窗口的策略**——`smart`（默认）、`usage`、`pace` 或 `drain`。若被设成 `order` 或 `rotate`，窗口不被读取，排序退化成账号列表顺序：

```bash
magpie gateway-key routing <key-id>   # 查看/设置网关 key 的路由
magpie group list                     # 查看含 mistral-vibe 模型的分组路由
```

默认 `smart` 下的行为（阈值来自 magpie 源码 `LowShare=90` / `SpentShare=98`）：

| 计数池用量 | 行为 |
| --- | --- |
| < 90% | 有余量的账号接流量 |
| 90%–98% | 自动切到下一个账号（留余量） |
| ≥ 98% | 其余账号服务 |
| 月初重置 | 自动切回 |

**多账号场景**：

- **同账户的多把 key**（如 Vibe key + API key）：都报同一个 Vibe 池 → 窗口相同 → magpie 平局，按账号列表顺序轮转；谁接流量都消耗同一个池（attribution on 时）。403 `tier_not_allowed`（模型门控不匹配）自动故障切换到另一把
- **不同账户的 key**：各自报自己账户的 Vibe 池 → magpie 按剩余额度优先用最空的账户 → 一个账户的 Vibe 池耗尽自动切下一个

想"榨干一个池再切换"用 `drain` 路由（约 98% 才换）。

模型列表：插件启动时带一份静态目录，严格对齐 Vibe 表面（`mistral-vibe-cli-latest` 等 CLI 线报名 + 目录里的 6 个模型），登录后先向上游 `/v1/model-catalog?surface=vibe-code`（CLI 同款目录）合并账号实际可用的模型，失败再退 `/v1/models`，再失败用静态目录。

## 方案二：独立反代服务器

零依赖（Node ≥ 18），同时讲 **OpenAI** 和 **Anthropic** 两种协议：

```bash
MISTRAL_API_KEY=你的Vibekey node src/server.mjs
# 默认监听 http://127.0.0.1:8317
```

路由：

| 路由 | 用途 |
| --- | --- |
| `POST /v1/chat/completions` | OpenAI 兼容，流式原样透传 |
| `POST /v1/messages` | Anthropic 兼容（Claude Code 用），自动转成 chat completions 再转回 Anthropic SSE |
| `POST /v1/messages/count_tokens` | 本地估算，不打扰上游 |
| `GET /v1/models` | 透传上游列表，失败时回退静态目录 |
| `GET /usage` | 本地累计统计（按模型：请求数、token、缓存命中、推理 token、成本）+ 实时 billing（额度/套餐） |
| `GET /health` | 健康检查 |

环境变量：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` / `HOST` | `8317` / `127.0.0.1` | 监听地址 |
| `MISTRAL_API_KEY`（或 `VIBE_API_KEY`） | 无 | Vibe key；不配则要求客户端自带 key |
| `ALLOW_CLIENT_KEY` | 关 | 置 `1` 时优先用客户端自己的 Bearer token（多租户） |
| `MISTRAL_UPSTREAM_BASE` | `https://api.mistral.ai/v1` | 上游地址 |
| `VIBE_USER_AGENT` | `speakeasy-sdk/python 3.5.0 2.935.1 1.0.0 mistralai` | 伪装的 UA |
| `VIBE_CLI_VERSION` | `3.2.4` | 归属块里报的 CLI 版本（`version`/`agent_version`/`client_version`） |
| `VIBE_SESSION_ID` | 无 | 归属块里报的会话 ID；默认按对话派生 UUID |
| `VIBE_MAX_IMAGES` | `off` | 图片上限开关：设成数字（如 `20`）即按模型实际上限裁剪，不设或 `off` 原样透传 |
| `VIBE_IMAGE_LIMITS` | 无 | 按模型覆盖上限的 JSON，如 `{"deepseek-v4-1-flash-1017":16}`；`0` 表示该模型不裁剪 |
| `VIBE_EXTRA_HEADERS` | 无 | JSON，额外上游头 |
| `MODEL_MAP` | 无 | JSON，模型别名，如 `{"fast":"mistral-small-latest"}` |
| `QUIET` | 关 | 置 `1` 关闭请求日志 |

### 接到各种 agent

**Claude Code**（Anthropic 协议）：

```bash
export ANTHROPIC_BASE_URL=http://127.0.0.1:8317
export ANTHROPIC_AUTH_TOKEN=任意占位符        # 真实 key 在代理侧
export ANTHROPIC_MODEL=claude-sonnet-4-5      # 或用 MODEL_MAP 映射到 Mistral 模型
claude
```

**Codex / 其他 OpenAI 兼容 agent**：

```bash
export OPENAI_BASE_URL=http://127.0.0.1:8317/v1
export OPENAI_API_KEY=任意占位符
```

**magpie 网关**（远程/集中出口）：在 magpie 里加一个 `@ai-sdk/openai-compatible` 供应商指向 `http://127.0.0.1:8317/v1` 即可，或者直接用上面的插件。

---

## 测试

```bash
node --test                              # 全部用例（live 无 key 自动跳过）
MISTRAL_API_KEY=mstrl_… node --test test/live.test.mjs   # 线上回归（真调 Mistral，本地手动跑）
```

覆盖内容：

- **单元/契约**：头改写、Anthropic ⇄ OpenAI 双向转换（tool_use / thinking / 缓存字段）、SSE 编解码、计费端点与成本公式（CLI 同款）、包与插件契约（`package.json` 字段、发现关键词、防 key 泄漏扫描）、目录与价格表一致性
- **全链路模拟**（`test/integration.test.mjs`）：一个 mock Mistral 上跑完登录（含 key 类型识别）→ 供应商声明 → 模型目录 → loader fetch（普通/流式/工具调用，校验 Vibe 指纹）→ usage 读数，无需 key 和网络
- **端到端**（mock 上游）：流式/非流式透传、错误透传、模型别名、`/usage` 统计聚合
- **线上回归**（`test/live.test.mjs`，需 key）：模型列表、Vibe 表面模型名、工具调用、流式、自动缓存命中、billing 双池、插件 usage 钩子读真实数据、客户端指纹防漂移

### CI（GitHub Actions）

`.github/workflows/ci.yml`：Node 18/20/22/24 × Ubuntu/Windows/macOS 共 12 个组合跑全量用例 + `npm pack --dry-run` 打包校验，push 到 master/main 和 PR 自动触发。**CI 只跑模拟测试**（不配 key、不花额度、不受 key 套餐差异影响）；线上回归留在本地手动跑。

## 风险与限制

- **这是指纹伪装，不是官方通道。** Mistral 随时可以改判定逻辑（比如要求 SDK 签名、TLS 指纹、额外的 vibe 专属头）。UA 可配置就是为了跟随官方 SDK 版本变化；如果失效，先检查 `mistralai` SDK 的 `_version.py` 更新 `VIBE_USER_AGENT`，再按下面的流程核对 `metadata`。
- **跟着官方版本走。** 本仓库对齐 [mistralai/mistral-vibe](https://github.com/mistralai/mistral-vibe) **v3.2.4**。官方发版后，按这个顺序核对：

  ```bash
  cd /tmp && git clone --depth 50 https://github.com/mistralai/mistral-vibe git-vibe
  cd git-vibe && git tag | tail -5
  cd /tmp/git-vibe && git diff v3.2.4 <新版本> -- \
    vibe/core/telemetry/types.py vibe/core/telemetry/build_metadata.py \
    pyproject.toml vibe/core/config/vibe_schema.py \
    harness/runtimes/python/python/mistralai_vibe_local_harness/vibe/adapters/mistral.py
  ```

  | 看什么 | 对应改动 |
  | --- | --- |
  | `vibe/__init__.py` 的 `__version__` | 更新 `src/core.mjs` 的 `VIBE_CLI_VERSION` |
  | 会话 ID 的形状（如 `--session-id` 的参数规则、会话目录命名） | 更新 `vibeSessionId` 与 `test/core.test.mjs` 的形状断言 |
  | `pyproject.toml` 的 `mistralai==` | 更新 `VIBE_SDK_USER_AGENT`（SDK 的 Speakeasy 版本号在 `mistralai/client/_version.py`） |
  | `TelemetryRequestMetadata` / `build_request_metadata()` 新增字段 | 补进 `buildVibeAttribution`；`user_plan`/`message_id` 这类依赖账号状态的字段不必伪造 |
  | `vibe_schema.py` 的 `DEFAULT_ACTIVE_MODEL_CONFIG`、`_retired_*.py`、`_narration.py` 的模型名 | 更新 `MODELS` 静态目录与 `test/live.test.mjs` 的候选列表 |
  | `adapters/mistral.py` 的 `_message_payload` / `kwargs` | 请求体形状（推理回放、`top_p`、`parallel_tool_calls`、`max_tokens`） |
  | 请求头（`request_headers()`、`extra_headers`） | 如需跟踪，用 `VIBE_EXTRA_HEADERS` 或插件 `extraHeaders` |

  改完跑 `npm test`；有 key 时再跑 `npm run test:live`，后者会用真实上游验证归属块能被接受。

- Vibe key 的额度、限流由 Mistral 侧控制；超出套餐后表现（PAYG 或停用）取决于你自己的账单设置。
- 反代看得见全部流量，只建议跑在本地或你信任的机器上；不要把代理端口暴露到公网。
- 本项目与 Mistral 无关联，使用请自行评估是否违反其服务条款。

## 开发

```
index.mjs          magpie/OpenCode 插件入口（provider + auth + loader fetch + usage）
src/core.mjs       上游指纹逻辑（头改写、key 解析、模型目录、价格表、计费查询、用量累计）
src/anthropic.mjs  Anthropic ⇄ OpenAI 协议转换 + SSE 编解码（含缓存字段映射）
src/server.mjs     独立反代服务器（/v1/chat/completions、/v1/messages、/usage）
test/              node:test 用例
```
