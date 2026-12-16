# 中转站长任务轮数压缩 · 双宿主公开实验版

**Magpie 包 `relay-turn-compaction` v0.3.3（已发布 npm）/ DSH 子包 `@juppt/dsh-turn-compaction` v0.1.10（已发布 npm）· MIT · Juptu；DSH 市场已收录，Magpie 侧走 npm + GitHub topic 非官方发现。** 仓库：[Juptu/relay-turn-compaction](https://github.com/Juptu/relay-turn-compaction)。这是社区实验项目，不是 xingchi·API站、DSH 或 Magpie 的官方插件、官方推荐或配额扩容工具。
统一命名：仓库、npm 包、喜鹊插件均为 **relay-turn-compaction**。安装：`magpie plugin add npm:relay-turn-compaction`。旧包 `xingchi-turn-compaction` 已从 npm 下架，`magpie-turn-compaction@0.2.0` 不再更新，不要再装旧包。
DSH 市场收录 PR [awesome-dsh-plugin#22688](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/22688) 已合并（条目 `Juptu/relay-turn-compaction#dsh`）。Magpie 官方注册表 PR [#2435](https://github.com/magpie-community/plugins/pull/2435) 已关闭未合并（注册表不收录为中转站制作的工具），喜鹊侧分发走 npm 包与 GitHub 仓库 `magpie-plugin` topic 的非官方发现，不代表官方推荐。

**针对带会话轮数上限的中转站长任务场景**（星驰、King 等 Sub2API 站）：为其 `session_turn_limit_exceeded` 会话轮数上限错误设计，通过模型摘要缩短发送给上游的历史。启用后的默认策略为 **85 个请求单元（assistant 消息 + 工具调用）或 95 次回复触发、保留最近 12 次回复（≤24 单元）**；喜鹊入口默认关闭，须先完成显式配置。**不修改 API 站账号配额，不保证解除服务端轮数限制，也未验证真实星驰超过 100 轮。** 其他服务商的兼容性不作承诺。

已适配的中转站（默认路由覆盖）：

| 站点 | 类型 | 默认路由 |
| --- | --- | --- |
| 星驰API | Sub2API | 按 `https://api.xingchiapi.com` 从喜鹊供应商列表解析其当前 ID |
| King | Sub2API | 按 `https://sub.omniai.cc` 从喜鹊供应商列表解析其当前 ID |

轮数上限属于中转站账号/路由，不属于某个模型名；喜鹊供应商 ID（如 `imported-3`）每位用户不同、还会随添加/删除/手动改名变化，不能写死。插件按 `relayUrls`（默认星驰 `https://api.xingchiapi.com`、King `https://sub.omniai.cc`）读取喜鹊 `~/.config/magpie/providers.json` 中各供应商的 endpoint URL，解析出对应当前 ID（含改名前的旧 ID），再匹配 `magpie/<该ID>/<任意模型>`。每次请求前都会检查文件变化并监听文件更新，添加、删除或手动改 ID 后下一次请求即生效、无需重启。文件同时含 API Key，插件只提取 ID 与 URL 字段，不保存、不记录 Key。其他中转站把 URL 加进 `relayUrls` 即可；也可另用 `providers`/`models` 通配或 `routes` 精确指定。

同一个仓库提供两个**不同机制**的入口。编程、工具调用和长任务用户优先使用 **DSH 原生子包**，不要在同一路径叠加两层压缩。

| 入口 | 安装对象 | 压缩发生在哪里 | 历史是否持久化 |
| --- | --- | --- | --- |
| **DSH 原生插件** | [dsh 子包](dsh/package.json)，`@juppt/dsh-turn-compaction` | DSH 官方 compaction 引擎，在会话可见历史达到阈值前处理 | 摘要写入 DSH 会话事件/压缩记录；保留原始日志及工具配对 |
| **Magpie 请求 Hook** | [根包](package.json)，`relay-turn-compaction` | 改写发给上游的、符合条件的 Chat Completions / Responses / Anthropic Messages / Gemini 请求（含工具调用历史）；摘要协议同样四选一（直连或经本机喜鹊网关） | **不写回客户端历史**；只使用会话隔离的有界内存 TTL 缓存，重启丢失 |

两者都通过模型生成摘要，**有损、增加调用费用，也可能失败**。缩短请求历史不等于改变账号额度或解除服务端限制，尤其**不保证解决星驰按服务端状态累计计数的轮数上限**。

## 1. DSH：编程与工具场景的首选

### 安装

1. 下载/克隆本仓库，保留目录结构。
2. 在 DSH 插件管理器中使用本地包/文件夹安装入口，选择克隆目录下的 **`dsh` 文件夹**，即包含 [DSH 清单](dsh/package.json) 的目录。**不要选择仓库根目录**：根包是 Magpie 包，不是 DSH bundle。
3. 检查包名为 `@juppt/dsh-turn-compaction`，阅读权限、版本兼容与摘要成本后再启用。当前声明兼容 DSH `>=0.2.2-rc.5 <0.4.0-0`，实际 runtime 验证版本为 `0.2.2-rc.5`。

本文不臆造 DSH 安装 CLI 命令。若使用本地链接安装，使用期间不要删除或移动克隆目录。已有本地安装不会被本仓库自动替换；也不要在旧包仍启用时重复启用新包。

### 默认策略与边界

- 默认在可见历史达到 **85 个请求单元**（assistant 消息 + 工具结果，上游按单元计数、≥100 拒绝）或 95 次回复时调用 DSH 原生压缩，保留最近 **12 次回复及完整工具配对**（≤24 单元）；阈值可配置（`maxUnits`/`retainUnits`）。
- 默认通过 `relayUrls` 从喜鹊供应商 URL 实时解析星驰、King 的当前供应商 ID，匹配其下任意模型（包括 `gpt-6.3-astra` 及后续模型）；直连 DSH 的 `xing/*`、`xingchiapi/*`、`omniai/*` 作为兜底。`magpieProvidersPath` 可指定非默认位置的 `providers.json`（便携版喜鹊等），`autoDetectMagpieProviders: false` 可关闭自动解析。用户还可自行配置 `providers`/`models` 通配模式或 `routes` 精确路由；触发/保留阈值 `maxUnits`、`retainUnits`、`maxAssistantMessages`、`retainAssistantMessages` 也可自行调整。
- 使用独立隔离组中的官方 `dsh-compaction-basic` 后端，`auto: false`、摘要输出上限 `16384` token；原有 token 压力压缩策略和根 compaction 服务不被覆盖。
- 明确的上游轮数错误在同一步最多尝试一次压缩重试；其他错误不会由本插件触发重试。超长历史分批处理，单批不超过 96 次旧回复。
- 预请求压缩失败、取消或没有真正减少会话可见历史时，**阻止该次过限请求**，不静默删除历史；错误恢复失败保留原错误。此行为不同于 Magpie Hook 的 fail-open。
- DSH 摘要服务由 DSH 原生 compaction 路径决定，不使用下节 Magpie 的独立摘要配置。请确认 DSH 自身的模型、费用和隐私设置。

详见 [DSH 子包说明](dsh/README.md)、[策略实现](dsh/policy.mjs) 和 [Cordis 配置](dsh/cordis.patch.yml)。

## 2. Magpie：完整 Chat / Responses / Anthropic Messages / Gemini 历史（含工具调用）

### 安装与发现

根包是 Magpie Hook 包。Git 安装示例：

```sh
magpie plugin add github:Juptu/relay-turn-compaction
```

下载/克隆后也可使用本地仓库路径安装：

```sh
magpie plugin add ./relay-turn-compaction
```

Windows 请使用对应的实际本地路径。安装后按你的 Magpie 版本在插件配置中编辑 options。安装语法与最低宿主要求应以所用版本的 `magpie plugin add --help` 为准。

GitHub 仓库的 `magpie-plugin` topic 是非官方发现方式，不代表 Magpie 官方推荐。安装 npm 包请运行 `magpie plugin add npm:relay-turn-compaction`。

### 默认关闭；启用须显式确认外发

默认 `enabled: false`。以下是 **options 内容示例**，不是完整宿主配置文件。摘要协议由 `summaryProtocol` 选择：`chat`（Chat Completions）、`responses`（OpenAI Responses）、`anthropic`（Anthropic Messages）或 `gemini`（Gemini generateContent），直连与喜鹊网关模式均可。需要使用喜鹊内已配置的供应商时，使用专用 gateway key：

```json
{
  "enabled": true,
  "models": ["your-exact-chat-model-id"],
  "summaryBaseUrl": "https://api.your-direct-provider.example/v1",
  "summaryModel": "your-summary-model-id",
  "apiKeyEnv": "TURN_COMPACTION_SUMMARY_API_KEY",
  "directSummaryEndpoint": true,
  "gatewayTimeoutMs": 30000,
  "maxAssistantMessages": 95,
  "retainAssistantMessages": 12
}
```
```json
{
  "enabled": true,
  "models": [],
  "relayUrls": ["https://api.xingchiapi.com", "https://sub.omniai.cc"],
  "summaryBaseUrl": "http://127.0.0.1:3425/v1",
  "summaryModel": "<星驰供应商当前ID>/gpt-6.3-astra",
  "apiKeyEnv": "MAGPIE_SUMMARY_GATEWAY_KEY",
  "directSummaryEndpoint": false,
  "summaryProtocol": "responses",
  "magpieGateway": true,
  "gatewayTimeoutMs": 30000,
  "maxAssistantMessages": 95,
  "retainAssistantMessages": 12
}
```
该模式要求在 Magpie 创建仅限所选摘要模型的专用 gateway key，并通过环境变量 `MAGPIE_SUMMARY_GATEWAY_KEY` 提供；`summaryModel` 前缀须是按 `relayUrls` 解析出的供应商当前 ID（或显式填写 `gatewayProvider`）。不要把供应商 API key 复制给 Hook；Hook 只从 `providers.json` 提取 ID/URL，不保存或记录其中 Key。Responses 摘要请求使用 `store:false`；Anthropic 摘要走 `/v1/messages`，带 `x-api-key` 与 `anthropic-version: 2023-06-01` 头（网关模式另带 Bearer）。摘要会发往星驰并产生隐私与费用影响。示例端口须与本机实际 Magpie listener 一致；本文示例 `3425` 已在当前机器观察到监听，但尚未验证 gateway key、插件宿主环境变量继承及端到端认证。

- 默认按 `relayUrls` 实时解析星驰、King 在喜鹊中的当前供应商 ID，匹配其下任意模型；添加、删除或手动改 ID 后下一次请求生效。`models` 是可选的附加通配模式列表，可填精确 ID、`<供应商ID>/*`、`*/gpt-*` 等；喜鹊网关模式下模式的供应商部分须是解析出的 ID 或显式 `gatewayProvider`，避免误覆盖其他供应商。
直连配置的说明如下：
- `summaryBaseUrl` 是 **HTTPS BaseURL**，不是完整接口 URL；末尾带 `/v1` 时插件追加 `/chat/completions`、`/responses` 或 `/messages`，不带 `/v1` 时自动补 `/v1` 前缀。不要放用户名、密码、查询参数或片段。
- `summaryModel`、`apiKeyEnv` 必须显式填写。你自行在 **Magpie 进程环境**设置该变量；插件只读取指定变量，**不读取登录文件、不自动查找或拿取宿主/第三方密钥**，也不提供真实密钥示例。
- `directSummaryEndpoint: true` 是对直接摘要服务的确认，不用于当前或远端 Magpie 网关。喜鹊网关模式须设置 `directSummaryEndpoint:false` 和 `magpieGateway:true`，仅允许 loopback URL 与本机标准网关端口 `3425`。不跟随重定向。
- 默认地址检查拒绝包含 loopback/私有 IP 在内的**所有 IP 字面量**（也包括公网 IP）、localhost 与看似本地域名；不跟随重定向。域名仍可能通过 DNS 指向私网，也可能实际是远端网关，**域名是否网关不能自动证明**；仍须你核实服务归属与网络目的地，不能把 URL 检查当作完整 SSRF 防护。
- `gatewayTimeoutMs` 接受 `27000..30000`，推荐 **30000 毫秒**。该值不是保证宿主真的给足 30 秒；Hook 内部采用 **25 秒截止**并组合 `ctx.signal` 取消，外层超时、断开或取消仍可能更早 **fail-open**。

### 首版支持范围：宁可透传，不猜结构

处理四种协议的完整历史（纯文本与工具调用均可），入口与摘要协议可任意组合。按请求单元计数：assistant 消息 + 工具调用/结果达到 `maxUnits`（默认 85）或回复达到 95 时触发，保留最近 12 次回复且 ≤24 单元，切割点不拆工具配对：
- **OpenAI Chat Completions**（`POST /v1/chat/completions`）：`messages` 中开头连续的 `system`/`developer` 后接 `user`/`assistant`；`content` 可为字符串或纯文本块数组。
- **OpenAI Responses**（`POST /v1/responses`）：无状态 `input` 消息数组，`content` 可为字符串或 `input_text`/`output_text` 文本块。
- **Anthropic Messages**（`POST /v1/messages`）：`messages` 中 `user`/`assistant` 交替，`content` 可为字符串或 `text` 块；顶层 `system` 原样保留，摘要合并进保留段首条 user 消息以维持角色交替。
- **Gemini**（`POST /v1beta/models/<model>:generateContent`）：`contents` 中 `user`/`model` 交替，`parts` 支持 `text`/`functionCall`/`functionResponse`/thought；`systemInstruction` 原样保留。
必须达到阈值且命中模型选择。摘要提示按协议发送：Chat 用 system 消息、Responses 用 `instructions`、Anthropic 用顶层 `system`。DSH 入口与协议无关，摘要由 DSH 原生 compaction 按其供应商协议发送。喜鹊是聚合网关时，Hook 默认跳过 DSH 客户端（`excludeAgents: ["dsh", "deepseek-harness"]`），只服务 Codex、Pi、Claude 等其他接入喜鹊的客户端，避免与 DSH 原生压缩叠加；可用 `agents` 白名单进一步限定客户端（通配），或把 `excludeAgents` 设为 `[]` 取消跳过。

存在以下任意情况时，**整个请求原样透传，不部分裁剪、不发起摘要**：

- 未知工具结构（如 Responses 的 `web_search_call` 等非 function/custom 工具条目）。Chat 的 `tool_calls`/`tool` 角色、Responses 的 `function_call`/`function_call_output`（含 custom 工具与 reasoning 条目）、Anthropic 的 `tool_use`/`tool_result`/`thinking` 块、Gemini 的 `functionCall`/`functionResponse` 均可处理；工具参数与结果进摘要时单条截断至 2000 字符。请求顶层的 `tools`/`tool_choice` 声明原样保留。
- 多模态内容块（图片、音频、文件等非文本块）。纯文本块数组可处理；assistant 的 `reasoning_content`/`reasoning`/`thinking` 字段与 tool 消息的 `name` 字段会被忽略（Pi 等客户端）。带其他未知附加字段的 Chat 纯文本历史会尝试通用无损 flatten，而不是直接透传。
- 有状态引用 `previous_response_id`、`conversation`、对象/增量输入及其他未知字段；协议与路径不匹配、非 Chat/Responses/Anthropic/Gemini 协议，或未知/不完整结构。
- 配置不足、模型不在白名单、输入过大，或不能安全识别压缩范围。

不要靠删除工具字段强行绕过检查。DSH 客户端默认被 Hook 跳过（走 DSH 原生压缩），Codex/Pi/Claude 等其他接入喜鹊的客户端由 Hook 覆盖其编程会话。

### 缓存、失败与隐私

- 默认 85 单元/95 回复触发、保留 12 次回复（≤24 单元）：首次摘要较旧历史，保留最近尾部及必要上下文；连续请求可复用相同历史前缀摘要，尾部仍可能保留超过 12 次回复，直到尾部再次达到阈值才滚动摘要，避免每轮付费。
- 仅在存在非空 `ctx.session` 时，按会话及调用身份、模型、摘要配置和历史前缀隔离缓存；**最多 32 条、TTL 30 分钟，纯内存，不落盘**。没有 session 时不跨请求复用；重启或过期后可能再次收费。缓存不能替代持久化会话历史。
- 额外限制包括最多 8 个进行中摘要、摘要输入不超过 256 KiB 且不超过 96 次旧 assistant 回复。
- **超限兜底**：历史已达阈值时，摘要源超限、摘要超时/网络/服务失败、摘要无效、并发已满，或摘要配置无效（端点不安全、缺密钥、摘要模型不合规等）但基础配置（模型匹配、阈值、客户端范围）可用，都不再原样放行超限请求，而是改走本地无损 flatten：旧历史原文归档成一条 user 消息、保留最近尾部。摘要配置无效时绝不向外发送历史。调用方已取消时直接返回、不兜底；多模态、有状态引用、未知协议、模型未匹配等无法安全改写的情况仍 **fail-open** 透传，上游仍可能拒绝。
- **失败日志**：已启用且历史达到阈值却没压成（或走了兜底）时，Hook 输出一行结构化日志，如 `[relay-turn-compaction] fallback reason=summary_failed action=flatten model=omniai/gpt-6.3-astra agent=pi-desktop assistants=95 units=95`；同 reason+model+agent 60 秒内只记一次。日志只含原因码、模型/客户端名与计数，绝不记录正文、摘要、密钥或错误响应体。低于阈值、未启用、按 `excludeAgents`/`agents` 意图跳过（如 DSH）不记。可用 options `"logFailures": false` 关闭。
- 摘要会将被压缩的历史文字发送给你配置的外部服务，可能包括代码、路径、商业信息、个人数据、以及先前摘要。**摘要外发有隐私风险、模型调用成本，而且会丢细节。** 请先确认授权、服务商政策与预算。
- 除上述结构化失败日志外，插件不记录请求内容、摘要或密钥；不写回客户端历史，不修改账号配额。宿主和服务商本身的日志策略不在本插件控制范围内。摘要被标为不可信历史数据，但这不构成完整的提示注入防护。

## 3. 开发与验证

无需生产服务或真实密钥的公开测试（Node.js 22/24）：

```sh
npm test
# 等价于：
node --test test/*.test.mjs dsh/test/policy.test.mjs
```

[CI](.github/workflows/test.yml) 在 Node.js 22、24 运行公开测试，**不运行依赖私有 DSH 安装的 runtime 测试**。

DSH 实际 runtime 验证需要本机已安装的 DSH，以及它的 `DSH_NODE_EXECUTABLE`（DSH 的 Node/Electron 可执行文件）和 `DSH_INSTALL_DIR`（DSH CLI 包目录）环境变量。不要把路径写进源码。在 DSH 工具环境中通常已有这些变量：

```powershell
pwsh -File ./dsh/test/electron.ps1
```

其他平台可在已正确设置两个变量的环境中执行：

```sh
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" dsh/test/runtime.mjs
```

[Runtime 测试](dsh/test/runtime.mjs) 使用真实 Cordis、Session、projection、token meter 和 compaction 后端，只替换付费 LLM 摘要传输，验证 105 → 12 次回复、会话摘要事件及原根 compaction 服务未被覆盖。**不向外部服务发请求，也不证明真实服务商兼容性、磁盘重启恢复或上游轮数限制已解除。**

### Magpie 实际宿主验证

在 Windows 的 Magpie `0.1.6202`、Bun `1.4.2` 上运行了 [隔离宿主脚本](test/magpie-runtime.mjs)：实际加载根插件，默认关闭时 95 次回复原样；通过测试专用传输 wrapper 调用生产 `createHook`，将摘要请求接到本机模拟服务，验证 95 → 12 加摘要、system/保留尾部精确保留、工具声明不变、工具调用历史透传及摘要 HTTP 500 透传。该验证早于新增 gateway Responses 模式，不证明 gateway 嵌套请求或响应解析通过真实宿主。

此前脚本中的 `summaryDelayMs = 1200` 仅是模拟延迟参数；未保留可验证的通过断言，不能据此声称宿主 1 秒超时已被覆盖。当前公开测试覆盖 gateway Responses 请求构造及标准响应 JSON 解析，但未实际调用 Magpie 网关或真实星驰。

复现需 Windows 本机已安装 Magpie；按需设置 `MAGPIE_TEST_EXE` 后执行 `node test/magpie-runtime.mjs`。脚本使用独立 HOME/XDG/端口、假密钥、仅本地模拟上游，并清理自己启动的宿主。**没有验证真实外部 HTTPS 摘要服务、gateway key 创建/授权、真实星驰超过 100 轮，或其他版本/平台宿主兼容性。**

## 4. 发布状态与许可证

公开实验版：Magpie 包 `relay-turn-compaction@0.3.3` 与 DSH 子包 `@juppt/dsh-turn-compaction@0.1.10` 均已发布 npm（DSH 包因 npm 作用域规则保留 dsh 前缀）。安装、启用和升级均需你主动执行；仓库不会修改你的 DSH 安装目录或现有本地插件。变更见 [CHANGELOG](CHANGELOG.md)，许可证见 [MIT License](LICENSE)。
