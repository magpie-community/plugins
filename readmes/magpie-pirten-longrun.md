# Magpie Pirten 长程 LongRun

独立的 Pirten 长程运行时，同时提供 Magpie 供应商适配器和无需 Magpie 的本地 Responses 服务，用于继续被会话边界打断的 Responses 对话：

- `本会话累计调用已达 100 次上限`
- `当前会话已达 100 轮上限`
- `当前会话上下文已接近 250K 上限`

它在发往 Pirten 的出站请求上做历史折叠、会话别名轮换、预算收紧和零输出重试，同时清理无效历史引用并补齐推理完整性设置。上下文压缩和接近轮次上限时默认生成交接摘要，在真实续问或完整工具结果到达时按下方条件轮换上游会话别名。Codex 在同一线程继续任务。显式启用 `compactionMode: "model"` 时，压缩摘要可由配置的 Magpie 模型生成。

## 名称与协议

| 项目 | 值 |
| --- | --- |
| npm 包名 | `magpie-pirten-longrun` |
| 显示名 | `Magpie Pirten 长程 LongRun` |
| provider id | `pirten-longrun` |
| 上游基址 | GPT 用 `https://free.pirten.com/v1`，Neon 用 `https://free.pirten.com/v1beta` |
| 协议 | OpenAI Responses（`@ai-sdk/openai`）、Gemini 原生接口（`@ai-sdk/google`） |
| 登录方式 | 按模型分组添加 Pirten API 密钥 |

模型：

- `pirten-longrun/gpt-6.3-astra`（默认窗口 250K，输出 128K）
- `pirten-longrun/gpt-6.2-sol`（默认窗口 250K，输出 128K）
- `pirten-longrun/gemini-4-neon-high`（默认窗口 1M，OpenCode、Gemini CLI，文本和工具调用）

插件在 `config` 钩子里强制设置 `passthrough: true`，这样 Magpie 会保留 Codex 的原始 Responses 请求以及 `session-id`、`thread-id`、`x-codex-*`、`client_metadata` 等载体，插件才能完整轮换它们。

## 它如何处理会话边界与恢复

### 轮次交接与累计调用

| 模型 | 单会话轮数 / 调用上限 | 单次输入上限 | 默认提前交接轮数 / 调用次数 | 默认输入预算 | 黄金加分区间 |
| --- | --- | --- | --- | --- | --- |
| GPT | 100 / 100 | 250K | 85 / 85 | 212.5K | 75–100 轮 |
| Gemini | 140 / 140 | 1M | 130 / 130 | 850K | 85–140 轮 |

黄金区间含两端。GPT 每场最多加分一次（+10%）。工具调用与重发也可能消耗调用次数。GPT 按公告的 85% 预警线交接，Gemini 默认预留 10 轮和 10 次调用。

Gemini 原生生成请求带会话 ID 时，插件按当前段的 `model` 消息计轮，在完整工具回传或真实续问时检查交接。轮数或调用次数提前交接时，用户续问要求旧段已有 2 条真实用户消息和 15 轮模型输出。达到上限或输入超预算时可直接交接。新段保留系统指令、当前请求或最后一组完整的工具调用、签名和结果，旧历史转为本地摘要。`countTokens` 查询不计入会话。

#### GPT Responses

- 每个账号和线程独立复用上游会话别名，并记录当前会话的本地请求预留次数；压缩保留计数，该计数可能与上游计费或限额统计有差异。远程质量记录缺少可靠的会话 ID，插件不会按轮数或结算时间推断 `pass` 并切换会话。
- 已生成匹配的压缩摘要，或达到任一交接阈值（默认 85 次请求或 85 轮模型输出）时，插件在下一条真实用户请求到来时检查交接条件。提前交接要求旧会话已有至少 2 条真实用户消息和 15 轮助手输出。达到会话上限（默认 100 轮或 100 次请求）后，下一条真实续问直接交接。两种情况都要求工具调用与结果完整配对。当前请求只计入实际接收它的会话。
- 主会话和已启用的编码子代理都按上游会话分段检查。每段第 50～60 次请求期间，若有 0～1 条用户消息且已有至少 15 轮助手输出，插件在首次完整工具回传后附一条 `developer` 提示，提醒核对目标、验证结果和待办。每个别名最多一次，重启后仍去重。自动审批跳过。
- 工具交接到新段时，插件在最后一组工具结果后附接续提示，提醒复用摘要和验证结果，从待办继续。后续重放复用同一前缀。两类提示都随客户端请求发送，不增加用户轮次。Codex 标记 `turn_trigger=goal` 时，阶段检查还会提醒在阶段已验收且仍有待办时由客户端自然续跑。
- 在会话上限内，如果当前续问是第二条真实用户消息，原会话先回答它。达到交接请求次数（默认 85 次）时，插件为单用户会话记录交接预警，工具执行遵循客户端的工具策略。
- 连续工具任务达到任一交接阈值后，在下一组完整工具结果处交接；旧会话冻结，后续请求落到新会话。若在这之前收到新的真实用户提问且旧段满足 2 条真实用户消息和 15 轮助手输出，仍按用户边界干净交接。自动审批仅在收到上限错误时尝试交接。
- 收到调用次数或轮数上限错误时，尚未输出且工具配对完整的请求可交接一次。真实续问携带摘要和新问题。工具回传携带本地任务摘要和最后一组调用及结果，保留指令与并行结果顺序。摘要作为历史上下文，独立于真实提问计数。
- 客户端重放历史时，工具交接指纹忽略 JSON 字段顺序、临时消息引用和空推理。匹配后只追加新内容。交接点失配时，若历史包含原任务、模型输出和配对完整的工具记录，且真实续问位于旧交接点之后，插件会用当前历史摘要和续问开启新段。单独的工具回传、旧压缩摘要、截短到交接点之前的历史和自动审批请求遇到失配时返回 400，并提示核对交接点。旧版状态缺少归一化 `replay` 指纹，或客户端从 rollout 重建历史时丢失空工具输出块导致 `replay` 也失配时，可显式开启 `allowLegacyHandoffRecovery`；它只放开指纹失配，仍要求交接下标指向完整配对的工具记录且历史含真实用户轮或摘要。
- 同步改写 headers、`prompt_cache_key`、`client_metadata`、`metadata` 和嵌套的 `x-codex-turn-metadata`。
- 保留独立请求 ID、`installation_id` 等无关字段；轮换时移除 `x-codex-turn-state`。
- 并发请求同时撞限时，只有交接内容一致的请求才能复用同一个新别名。

### 轮数交接与折叠兜底

- 可见历史达到交接轮数后，满足上述条件的用户请求或完整工具回传触发交接并轮换到新上游会话。只有无法轮换的请求（固定节点、没有既有会话的首包等）才在原会话内折叠兜底；交接延后时当次真实用户续问不做轮数折叠，仍按预算裁剪。折叠按固定指令分段，将旧历史归档为 `user` 检查点；默认目标为最近 15 轮，遇到指令边界或交错工具调用时可能保留更多。
- 同一会话追加消息时，插件校验上次折叠或裁剪时整份脱敏输入的 SHA-256，复用匹配的归档前缀。预算按已发送的工具摘录和新增内容估算，阶段检查只计入当次请求。编辑原输入、再次达到轮数或预算上限、强制恢复时重新计算。
- 超预算时优先保留最近 15 轮，按归档和原生消息的合计大小争取将每段压到预算的 72%。先保留用户记录，剩余空间最多拿一半给后续追加。预留空间时保留最近 3 轮和已识别的失败诊断。重建检查点后，较早的成功工具输出合计可节省至少 8,000 token 时才使用预览。
- 离线测试统计相邻请求可复用的输入前缀。实际命中率以 `node scripts/cache-metrics.mjs --live` 汇总的上游用量为准。
- 出站前将固定 `developer` 指令与稳定的 `# AGENTS.md instructions` 对齐到前部，把 `## Memory`、`<multi_agent_*>`、`<model_switch>`、`<t3_code_runtime>` 等会话特有或易变 developer 上下文后置到固定指令之后；任务、助手、工具调用与结果的顺序及尾部时间提醒保持不变，便于批量新会话共享更长的缓存前缀。
- 保留工具调用与工具结果的配对，包括 Shell、补丁和工具搜索调用；动态 Codex developer 上下文、重复注入的提示和 `<tools>` / `<model_catalog_change>` 通知不会阻断折叠。
- Codex Responses Lite 的 `additional_tools`（工具声明）固定在请求开头原样保留，不会进入归档；`agent_message` 作为子代理消息随历史归档，不会阻断折叠。
- 折叠时优先保留最近两次真实用户提问及各自的文本回复。环境通知、压缩摘要和检查点不算作提问。
- `system`、固定的 `developer`、前置对齐后的首次 Codex `# AGENTS.md instructions` 指令消息和展开的旧摘要保持原位，在长会话折叠与预算裁剪中均不被揉进检查点。插件会检查固定指令前后各段的轮数和预算。指令插在工具调用和结果之间时，优先保留整组。若分段折叠后仍超出轮数阈值，已完成的旧调用和结果会在各自原位转为历史记录，未完成的调用继续保留。
- 归档记录会移除 `encrypted_content`、`encrypted_function_args`、`installation_id`、`x-codex-installation-id`、`internal_chat_message_metadata_passthrough` 等不透明或内部字段，并把 `pirten_ref:v1:` 文本引用替换为占位符；旧 checkpoint 再次经过插件时也会清理，近期原生 reasoning 的有效字段保持不变。

### 上下文预算

- 发送前按指令、工具定义和实际发送的历史估算输入量，默认预算为 212.5K token。即使还没到轮数或请求次数阈值，只要旧段已有至少 2 条真实用户消息和 15 轮助手输出，超预算的真实续问或完整工具回传就优先交接（日志原因 `input_budget`）。本次续问只计入新段。
- 旧段未达标、无法交接或新段首包仍超预算时，插件展开旧检查点重新归档，压缩旧推理摘要、工具参数、输出和 `tool_search_output` 工具定义。最近 15 轮优先保留，必要时先摘录工具输出，再缩短超长文本回复并保留首尾。
- 固定指令两侧的历史共用一份预算。归档时优先保留首末任务和最近的用户消息，必要时截取超长文本的首尾，并记录省略条数。原生工具调用与结果成对保留。
- 旧 reasoning 密文、内联图片/媒体和体积过大的内联文本不会继续堆在预算归档里；发往 Pirten 前所有媒体块都会替换为文本占位，避免「本站只收文本」400。
- 收到上下文超限错误时只为当前请求收紧预算，在原会话中重新折叠并最多再试 2 次。下一条请求恢复正常出站预算。原历史仅追加时，复用成功重试的归档前缀。流式请求收到 `response.completed` 后才保存前缀，且只接受同一会话最新请求的结果。
- 确定性恢复耗尽返回 HTTP 400 `invalid_request`。网络异常和首字前读流异常返回 503 `upstream_unavailable`。

### 上下文压缩、无效引用与推理完整性

- **选择压缩模型**。要使用插件的交接模型，在 Magpie 的 Agent → Codex → 压缩模型中选择默认（跟随会话），再在插件里设置 `compactionMode: "model"` 和 `compactionModel`。若在 Magpie 单独指定其他模型或路由组，网关会直接交给它生成摘要，插件的交接模型和尾部缓存不会参与这次压缩。
- 已有交接点的线程遇到这种外部压缩时，若旧交接点失配、没有待核对的插件摘要，LongRun 可用一份新的标准 Codex 摘要自动开启新段（`external_compaction`）。摘要与环境说明合并在同一条消息时也能识别。已卡住的线程可在原线程直接发下一步要求。仅工具回传、自动审批、指定节点、已归档或混杂多份摘要的失配请求仍返回 400。
- Magpie 的 unary `/responses/compact` 端点不交给插件 provider；使用默认压缩路由时，Magpie 让 Codex 在普通 `/responses` 上用 `compaction_trigger` 或标准摘要提示压缩，再由插件接管。`compaction_trigger` 会被放进 `tools: []` 的摘要请求，插件在没有顶层或内联工具声明时识别这类请求；若 loader 直接收到 `/responses/compact`，也走同一处理，不转发给 Pirten。Pirten 不支持原生上下文压缩，因此默认 `compactionMode: "local"` 在本地生成确定性交接摘要；设为 `compactionMode: "model"` 时，会先清理全部压缩元数据、媒体、旧压缩项和工具声明，按条稳定摘录成功的大工具输出、保留失败输出，再把历史编码成文本检查点并通过本机 Magpie 网关的普通 `POST /v1/responses` 调用配置的非 Pirten `<provider>/<model>`。模型成功后，返回内容会与最多 12000 字符的本地确定性锚点合并，保留首条任务、最新要求、关键结论和诊断行；上游失败、空回复、不完整响应或异常时回退完整本地摘要。路由组或 fallback 回落到本插件时只返回本地摘要，不再转发给 Pirten。生成摘要后记录待交接指纹，按上方轮次交接条件判断是否轮换。普通指令中的摘要相关文字按常规对话处理。
- 历史回放里的 `type: "compaction"` / `compaction_summary` 会展开为纯文本用户消息（支持 `magpie1:` 摘要），`context_management` 中的 compaction 配置和 `x-codex-turn-metadata` 里的压缩标记在出站前移除。
- 客户端回传本插件刚生成的摘要时，仅在账号、会话别名和摘要正文全部匹配时补回最近的真实问答及已配对工具记录，跳过客户端已保留的尾部；该恢复路径用于压缩后仍在工具循环或等待交接条件满足的会话。若压缩请求的历史形态与上次交接边界不一致，插件仍登记本次生成的摘要指纹和轮次基线（不缓存未核验尾部），后续只接受该摘要，旧摘要仍被拒绝。每个插件实例在内存中最多保留 16 份脱敏记录，每份最多 48K 估算 token，有效期 2 小时。重启后可校验交接指纹，原始问答只能从客户端提供的历史中取得。
- Codex 按实际加载的模型目录和客户端设置决定何时压缩。例如，`magpie-models.json` 列出 250,000 tokens、有效比例 95% 时，回合后阈值 `model_post_turn_compact_threshold_percent = 80` 对应约 190,000 tokens。其他自动压缩上限也可能提前触发。插件出站预算默认按 212.5K 估算。
- 撞到 `invalid_vault_reference` / `历史上下文引用无效` 时，清理所有历史引用后沿用原 alias 重试一次；撞到 `Incomplete reasoning settings...` 时，清理 reasoning 项后沿用原 alias 重试一次。每次错误类型最多重试一次，耗尽返回 400 `invalid_request`。
- 上游拦截敏感内容时，插件在原会话先加强脱敏，仍被拦截时再省略旧工具输出（含检查点内的输出）。每步只在正文有变化时重试一次。多次提问时保留最近一次提问后的工具结果，单次长任务保留最后一组工具结果，调用与结果的配对关系始终保留。
- 恢复成功后，插件用会话别名和历史指纹校验后续请求，只对匹配的前缀复用处理方式。恢复记录在内存中最多保留 16 条，有效期 2 小时。仍失败时返回 400 `invalid_request`，列出至多 5 个本地命中的字段、规则和长度。上游实际命中原因需另行核实。可在 Magpie 切换模型继续，插件选项 `redactSecrets: false` 仅关闭本地内置文本规则。
- 上游返回「本会话已检测到企业内部项目或版权限制内容，会话已中止」时，插件将其单独归类为 `restricted_content`，提示上游会话已冻结且不会轮换 alias 重试，避免连续产生 fail。
- 请求自动确保 `include` 包含 `reasoning.encrypted_content`，保留已有 `include` 项且不重复添加；原样保留 `reasoning` 对象及 `disabled`、`persistent` 等客户端档位。

### 编码请求校验

- 主会话、编码子代理和 Codex 自动审批 Guardian 都必须提供有效输入、编码指令和至少一个可用的编码工具声明（支持顶层 `tools` 与内联 `additional_tools`）。`tool_choice: "none"` 仍是合法请求，只要工具声明完整即可通过。
- 启用 `allowSubagents` 后，Guardian 会按独立编码子代理放行并隔离自身线程别名；它不会写入主会话别名。其结构化输出约束 `text.format` 原样交给上游，是否执行由上游模型决定。
- 标题生成、采样、记忆整理、普通审查等后台任务即使带有子代理标记，也会在本地返回 400 `invalid_request`，跳过上游调用和会话状态写入。请在 Magpie 的 Agents 页面为这些任务选择其他模型。
- 工具调用与工具结果必须按 ID 和类型一一配对。缺少结果、重复调用 ID 或结果类型不匹配时在本地返回 400，待客户端补齐后再在原会话重试。

### 流式响应

- 成功 SSE 只预读开头直到出现第一段非空正文、推理或工具调用，然后边读边转发，不等待 EOF，不预读完整回复；空的 `output_item.added` / `content_part.added` 前置帧不会被视为已输出。
- 看到 `response.created` / `response.in_progress` 后最多再等 100ms；超过宽限或初始 1 秒仍无输出就转为正常流式转发，之后才出现的错误不再重试。
- 首次有效输出或错误后立即停止扫描，后续分块只做原始字节透传，不再逐帧解码、解析 JSON 或拼接字符串。
- 仅在还没有产生任何输出时识别 JSON 或 SSE 中的三类限制错误并重试。
- 非流式响应只在允许的错误状态码下识别结构化 `error.message`，不会因为普通错误正文回显限制字样而误重试；传输异常只返回固定 503 文案，不回显底层错误内容。
- Pirten 每日免费额度 429 只写“北京时间零点恢复”时，插件在结构化错误内补充下一次北京时间 00:00 的 Unix 秒 `resets_at`；已有有效 `resets_at` / `resets_in_seconds` 或普通 429 原样透传。Magpie 据此将账号冷却和 429 提示保持到零点。
- 成功状态的 SSE 在首字前异常结束时返回 503。空的 429 和 5xx 流保留上游状态码及 `Retry-After`。
- 一旦已经输出正文、推理或工具调用，后续即使收到限制错误也原样透传，绝不重放。
- 重试前取消旧响应流；包装后的 SSE 会移除失效的 `content-length`、`content-encoding` 与 `transfer-encoding`。

## 出站请求约束

- 普通 provider 请求只允许发往 `https://free.pirten.com` 同源地址；跨源目标直接拒绝，不携带 Pirten API key。只有显式启用 `compactionMode: "model"` 的摘要子请求会发往本机回环 `MAGPIE_ADDR` 网关；非回环地址会被拒绝并回退本地摘要。
- 每次请求和重试都从 `getAuth()` 读取当前分组的最新密钥。GPT 使用 `Authorization: Bearer …`，Neon 使用 `x-goog-api-key`。
- 发往上游前删除全部 `x-magpie-*` 内部头、逐跳头，以及 `Cookie`、`Origin`、`Referer`、`Sec-*`、`X-Forwarded-*` 等浏览器来源信息。
- GPT/Codex 请求使用官方 `codex_cli_rs` UA；输入 UA 合法且版本不低于 `0.178.0` 时保留，否则使用 `codex_cli_rs/0.178.0`。
- 不接受 `previous_response_id` / `conversation` 续链；插件要求完整 `input` 历史并会移除这两个字段。
- 发往 Pirten 的非文本媒体块统一替换为文本占位；`compaction` 元数据、`context_management` 压缩配置和历史压缩项会在出站前转换或清理。
- 默认开启出站自动脱敏，递归覆盖 `instructions`、消息与工具输出、`tools` / `additional_tools`、`metadata` / `client_metadata` 及各类调用参数；覆盖 PEM/PGP、JWT、常见 token、连接串、凭据赋值、认证头与私钥块。凭据赋值不论值长短、是否加引号、驼峰/下划线/连字符写法（含 `pass`、`auth`、`login`、`jwt` 及 `x-api-key`、`x-goog-api-key`、`x-auth-token` 等请求头名）都会连同键名整段替换为统一的 `[REDACTED]`，Bearer 前缀与值一并清除，中文“密码/密钥/令牌：…”赋值同样清除；认证头定义连同头名、方案与多行拼接值整段移除，JSON 中的认证头字段直接删除，避免上游仍把它识别为认证头代码；普通权限比较与策略文案不受影响，同时保留 Magpie `{{...}}` 占位符、协议 ID、签名与加密字段。Codex 提示中的客户端模板变量（如 `{{plugin_id}}`、`{{connector_id}}`）会在出站前改写为 `<plugin_id>` / `<connector_id>`，避免被上游误判为脱敏占位符。脱敏规则可通过插件选项 `redactPatterns`、`redactTerms`、`redactSecrets` 调整，无需改源码重新发包（见下方“插件参数”）。不会修改原请求对象，上兆请求的脱敏耗时约十几毫秒。
- 出站内容守卫（默认脱敏）在发往 Pirten 前检测常见版权/保密声明头、私有仓库标记及 `contentGuardTerms` / `contentGuardPatterns` 配置的组织名、私有域名或正则。`block` 命中时本地返回 400，给出字段、规则和字符数且不访问上游；`redact` 在发送前将命中片段替换为空格，不新增 `{{...}}` 占位符。

## 子代理

GPT 模型声明 `multiAgentVersion: "v1"`。当领队使用 Astra 或 Sol 时，Codex 会以纯文本下发子代理任务。开启 `allowSubagents`（面板「仅外部模型」）后，主会话保留派工工具，编码子代理使用外部模型。Guardian 自动审批沿用独立策略。

LongRun 根据 Magpie 的子代理标记和请求体元数据识别来源。Codex 可发送 `x-openai-subagent: collab_spawn`、`thread_spawn` 或 `agent_job`，Claude Code 使用 `x-claude-code-agent-id`。请求体中的 `thread_source: "subagent"` 也能识别。Magpie 会删除客户端自填的 `x-magpie-subagent`，仅由宿主向插件补发。仅在请求头中写 `thread_source: "subagent"` 或只传线程 ID 时，宿主可能按主请求处理。

发往 Pirten 的编码子代理改用 `subagentModel`（默认 `auto/deepseek-v4.1-flash`），可选外部的 `供应商/模型` 或纯外部分组。`subagentEffort` 只影响改派请求。显式选择其他外部模型时保留原模型和推理强度。T3 Code 的 `t3-thread` 根据同一网关键和会话最近的主模型判断，插件重启后需先有一次主请求。T3 Code 的 `delegate_task` 会在子线程创建前由 LongRun 补写 `target.model`：省略、空值、`t3-thread` 或指向 Pirten 时使用 `subagentModel` 并写入 `subagentEffort`，显式选择其他外部模型或其他供应商时保留原参数。

投递前，插件读取本机 Magpie 的供应商、回落及适用的子代理设置，按需查询本机模型目录和 `/v1/magpie/plan`。发现 Pirten 候选、目标不存在、分组计划不可用或达到 64 行截断上限时返回 400。Codex 强制跟随领队（`lead`）时，插件无法核实父线程，需将 Magpie 的子代理设置改为由客户端指定或固定外部模型。已投递的外部服务错误由 Magpie 返回原状态码。回落到 LongRun 的编码子代理会在本地返回 400。

如果 Magpie 开启了单模型自动分组，Codex 实际看到的可能是 `group/auto-gpt-6-3-astra`，而不是 `pirten-longrun/gpt-6.3-astra`。旧版 Magpie 的自动分组会丢失成员的 v1 声明，把该组标成 v2；临时可执行 `magpie group auto skip pirten-longrun` 让插件模型直接暴露为 v1，根治方案是让全 V1 成员的分组继承 v1。

如果领队是 ChatGPT 模型，Codex 仍会密封子代理任务，而 Pirten 无法解密。请在 Magpie 的 Agents 页面开启 **Codex subagents on any model** 并新开线程，或把子代理模型设为 ChatGPT 账号模型；已经密封的旧线程无法恢复，只能从非 ChatGPT 领队重新派生子代理。

### Codex 自动审批 Guardian

Codex 的 `approval_policy = "on-request"` 与 `approvals_reviewer = "auto_review"` 会通过内部 Guardian 会话发起结构化只读审查。LongRun 要求 `thread_source` 或 `turn_trigger` 为 `guardian_review`，或存在 `x-codex-guardian: reviewer`。具备审批标记时可同时携带 `x-openai-subagent` 或 `subagent_kind` 为 `guardian` / `guardian_review`、`request_kind` 为 `guardian_review` / `auto_review`。普通 `request_kind: review` 仍会触发拦截。

排查审批时，可为插件运行进程设置 `NODE_DEBUG=pirten-longrun`。来源日志只记录已知字段、枚举和分类结果，未知值显示为 `other`。

如果希望把自动审批与主模型隔离，可在 Magpie 的 Agents 页面把自动审查模型设为非 Pirten 模型（例如 `auto/deepseek-v4.1-flash`），或把 `approvals_reviewer` 改为 `"user"` 退回人工审批。`config.toml` 的 `review_model` 只影响 `/review`，不控制 Guardian 自动审批；Codex 也不会因为 Guardian 收到 400/404 或 5xx/429 就自动切换到另一个模型，插件无法代为完成跨模型回退。

## 状态目录

插件不写 Magpie 自己的配置或缓存目录。默认状态位置：

- Windows：`%LOCALAPPDATA%\magpie-pirten-longrun\sessions.json`
- Linux 和 macOS 使用 `$XDG_STATE_HOME/magpie-pirten-longrun/sessions.json`，变量为空或为相对路径时使用 `~/.local/state/magpie-pirten-longrun/sessions.json`。

插件、账号绑定和 `quality-repair-state.json` 共用该目录。可在启动 Magpie 和脚本的终端设置 `MAGPIE_PIRTEN_LONGRUN_DIR` 覆盖目录。

```powershell
$env:MAGPIE_PIRTEN_LONGRUN_DIR = Join-Path $HOME "pirten-state"
```

```bash
export MAGPIE_PIRTEN_LONGRUN_DIR="$HOME/pirten-state"
```

每个插件实例仅在内存中缓存最近写入的 16 份脱敏归档前缀及其校验信息。磁盘状态文件只保存以下内容。

- 原始会话身份的 SHA-256
- 随机 UUID 别名
- 使用次数与更新时间，压缩时的用户和助手轮数、摘要指纹及保留记录的指纹（用于重启后识别重放）
- 交接位置、摘要和请求的联合指纹，以及交接后最近一次压缩摘要的指纹。工具交接还会记录原始和去除临时字段后的前缀位置与指纹、首条真实请求的指纹

不会保存 API key、请求正文或原始 session ID。状态目录使用 `0700`、状态文件使用 `0600`，拒绝符号链接或非普通文件；写入使用短期锁文件与原子替换，最多 1024 个会话、24 小时过期。如果现有文件损坏，插件会在内存中继续工作但不会覆盖它。

## 安装与使用

支持 Windows 和 Linux，macOS 仅通过模拟测试验证。脚本需要 Node.js 22.19+（22.x）或 24+。Linux 从 `$XDG_CONFIG_HOME` 或 `~/.config` 查找浏览器配置，macOS 使用 `~/Library/Application Support`。会话裁剪优先使用 `--codex-home`，其次是 `CODEX_HOME`。

本地开发目录可直接加载：

```bash
cd magpie-pirten-longrun
magpie plugin add ./
```

发布到 npm 后：

```bash
magpie plugin add magpie-pirten-longrun
```

在 Magpie 的「Magpie Pirten 长程 LongRun」中按分组添加账号。两组可以同时使用。

- GPT 选择「Pirten API 密钥」，粘贴 OpenAI 分组的密钥后选择 Astra 或 Sol。
- Neon 选择「Pirten Gemini 4 Neon 分组密钥」，粘贴 Gemini 分组的密钥。刷新 Magpie 模型列表，在 OpenCode 或 Gemini CLI 中选择 `pirten-longrun/gemini-4-neon-high`。

Neon 使用 Gemini 原生接口，支持流式与非流式回复、工具调用、出站脱敏和同一会话严格绑定。GPT Responses 分组支持多 key 路由、会话级严格锁定、长程折叠、交接和质量补全；多账号的网页登录态与质量核对由后台自动对齐，普通使用无需配置浏览器 Profile。

本插件使用独立 provider id `pirten-longrun`，不会覆盖已有的 `pirten` / `pirten-2` 配置，也不会自动迁移它们。

## 独立运行时（不依赖 Magpie）

核心逻辑位于 `src/runtime.mjs`，Magpie 入口 `index.mjs` 只是其中一层适配。可以单独启动本地 OpenAI Responses 兼容服务：

```powershell
# 固定 key 模式：服务端读取上游 Pirten key，客户端只拿随机本地 token
node scripts/pirten-runtime.mjs --api-key-file C:\keys\d699.key --port 3430 --state-dir C:\pirten-state

# 共用运行时模式：每个 Worker 的 Authorization: Bearer <Pirten key> 就是自己的上游 key
node scripts/pirten-runtime.mjs --client-keys --port 3430 --state-dir C:\pirten-state
```

客户端把 `base_url` 指向服务输出的 `<url>/v1`（`/responses`、`/responses/compact`、`/models` 可用），并在 `Authorization: Bearer <clientToken>` 中放入本地 token（固定 key 模式）或该 Worker 自己的 Pirten key（`--client-keys`）。运行时沿用全部会话续跑、别名轮换、历史折叠、预算裁剪、脱敏、内容守卫与 SSE 流式透传；默认 `compactionMode: "local"`，不调用 Magpie 网关。也可用 `npm run pirten-runtime -- --help` 查看参数。

运行时启动时会解析 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`；未显式配置时，在 Windows 上自动读取系统代理并注入 Node 的全局代理分发器，同时保留 `localhost` / `127.0.0.1` 直连。避免 Node `fetch` 默认绕过系统代理直连上游而触发 Cloudflare 地区拦截。

`quality-orchestrator` 的固定 Worker 场景可以直接走独立运行时，每个 Worker 绑定自己的 key 文件：

```powershell
# 单 Worker / track：--api-key-file 作为默认 key，每轮 send/reply 前重新读取
node scripts/quality-orchestrator.mjs track send owner/repo 42 --api-key-file C:\keys\d699.key --prompt "<任务>"

# 固定 Worker 池 / mission：worker-1、worker-2 各自绑定不同 key 文件
node scripts/quality-orchestrator.mjs mission init <repo> --goal "<目标>" --workers 2 `
  --worker-api-key-file worker-1=C:\keys\d699.key `
  --worker-api-key-file worker-2=C:\keys\a001.key
```

每轮派发前都会重新读取对应的 key 文件（所以直接替换文件内容即可在下一轮生效），校验 key 末 4 位与 `--account` / 已绑定账号一致，为该 Worker 启动独立运行时并写入隔离 `CODEX_HOME`（provider 为 `pirten-longrun`，直接使用 Codex 内置 `gpt-6.3-astra` 模型目录）。key 缺失、账号不匹配或运行时启动失败时在启动任何 Worker 前报错；会话/Worker 状态只记录 `runtimeBinding`（key 文件路径、末 4 位、SHA-256 指纹、本地运行时地址等），不记录上游密钥。任务运行中修改了 key 文件后，下一轮前置会使用新 key 并更新绑定审计。

`track` 的批量 JSON 也支持每项独立配置：

```json
[
  { "issue": 42, "apiKeyFile": "C:/keys/worker-42.key", "prompt": "..." },
  { "issue": 58, "apiKeyFile": "C:/keys/a001.key", "prompt": "..." }
]
```

同一批次只要任一项启用独立运行时，其余项也必须提供 key 文件或已有 `runtimeBinding`；缺失时在启动任何运行时或 Worker 前以 `worker_account_binding_not_ready` 阻断，不会静默回退 Magpie。

其余执行与离线质量工具也兼容独立运行时：

- `task-runner`：`--api-key-file <file>` 让任务经独立运行时执行（`--isolation off|host|container` 均可用），`--runtime-state-dir <dir>` 覆盖状态目录（默认 `<state 所在目录>/runtime-state`）；任务记录写入无密钥 `runtimeBinding`，Codex 使用裸模型 ID，独立运行时只接受 Pirten 模型。
- `quality-orchestrator`：`track` 批量执行、`run`/`daemon` campaign 账号配置（`accounts.<id>.apiKeyFile`）以及 `--api-key-file <file>` 快速启动（省略 `--account` 时按 key 末尾 4 位推导账号）都会向 `task-runner` 透传 `--api-key-file`、`--runtime-state-dir` 与账号 key 后缀；`mission` 的 `--worker-api-key-file` 与异步 Worker 同样可用。
- `quality-repair`：`--codex-home <隔离 CODEX_HOME>` 会自动从同级或上级 `runtime-state/` 与 `leader-session.json` / `worker.json` / `state.json` / `.task-runner-state.json` 的 `runtimeBinding` 发现 alias 状态和 key 文件；发现不到时传 `--api-key-file <file>`（`--runtime-state-dir <dir>` 可覆盖）。续跑在临时快照中重写 `config.toml` / `auth.json` 并改用裸模型 ID，不修改原隔离目录。
- `split-worker-sessions`：`--campaign <dir>` 自动发现并合并 campaign 下所有 `runtime-state/sessions.json`（`--state` 仍可重复传入）；`cache-metrics`：`--campaign <dir>` 汇总所有 `runtime-state/cache-stats.json`（`--state-dir` 可重复传入）。
- `pirten-quality`：`--key <suffix>` 配合显式 `--auth-token-file` / `PIRTEN_AUTH_TOKEN` 或离线 `--quality-file` 时不再强制要求 `accountProfiles` 映射；`quality-slices` / `quality-trim` 直接使用隔离 `CODEX_HOME`（`--codex-home` / `--template-home`）。

独立运行时的状态目录按隔离 `CODEX_HOME` 的同级目录约定：`runs/issue-N/runtime-state/`、`workers/worker-N/runtime-state/`、campaign 账号的 `accounts/<shard>/runtime-state/`；上述扫描工具按此自动发现。

独立运行时配合 `strict` 质量门时仍需 Pirten 质量接口登录态：传 `--auth-token-file` 或设置 `PIRTEN_AUTH_TOKEN`（可配 `--no-browser-creds`），不需要浏览器 Profile；只需本地验收时用 `--quality-mode lenient`。

原有的 `--account` / `--gateway-key-file` / Magpie 插件面板仍可使用；需要 Magpie 统一网关、会话级账号锁定或质量记录核对时启用。

## 插件参数

在 **供应商 → Magpie Pirten 长程 LongRun → 编辑 → LongRun 设置 → 上下文与交接阈值** 修改数值，点击「保存 LongRun 设置」。刷新模型目录后，客户端可读取新窗口。GPT 和 Gemini 的窗口、输入预算、轮数上限、请求次数上限和两项提前交接阈值可分别设置。已有自定义值优先。若只设置了预算或交接阈值，且它超出了新版默认上限允许的范围，该项使用新版默认值。插件根据本地统计提前交接，上游实际限制由 Pirten 决定。

遇到「拒绝跨 key 路由」时，Magpie 可能因限流或上游不可用自动切换了账号。可以等原账号恢复后重试，或新开会话。要允许同一任务跨账号继续，在 **LongRun 设置 → 多账号会话** 关闭「同一会话固定 API Key」并保存。不同账号会分别记录该任务。

在 **供应商 → Magpie Pirten 长程 LongRun → 编辑 → LongRun 设置 → 交接摘要** 中选择「模型交接摘要」。在「交接模型」中可以选预设、选「自定义模型…」填写非 Pirten 的 `供应商 ID/模型 ID`，或选 **「Magpie 路由组…」**。

使用路由组时，插件宿主会从本机 Magpie 网关（`MAGPIE_ADDR`）读取 `GET /v1/models`，筛出 `group/…` 和 `auto/…` 后填充「从列表选择」。也可以把 Magpie 路由页上显示的完整 ID（如 `group/summary` 或 `auto/deepseek-v4.1-flash`）填入「路由组 ID」，离开输入框即可自动保存。列表为空时可点「刷新路由组列表」重新读取宿主生成的目录；仍为空时在供应商页刷新一次模型列表后再刷新。也可以粘贴 `magpie groups`、`magpie models` 输出、网关 JSON 或路由组分享文本作为回退。Windows PowerShell 可直接运行 `magpie groups | Set-Clipboard`。

插件宿主将路由组 ID 和显示名写入本机的 `panel/routing-groups.js`，面板从该文件读取列表。插件目录只读时可手动粘贴。面板只把选中的完整 ID 保存到 `compactionModel`，看到「交接设置已保存」后即可关闭。生成交接摘要时 Magpie 按组内最新的规则选择成员，摘要上下文会发送给该成员。路由组成员由 Magpie 决定，面板无法确认成员是否包含 Pirten provider；如果包含，摘要也会发送给该成员，因此请只选择确认不含 Pirten 的组。

**破坏性变更**　插件已移除空闲补轮及其设置。质量修复统一由 `quality-repair` 执行，使用 `--scan-local` 检查本地会话，添加 `--apply` 才会执行修复。自动匹配默认跳过子代理会话。展开「质量补全」可设置脚本使用的模型和思考强度，修改后点击「保存 LongRun 设置」。

Magpie 会把 `plugins.json` 中本插件条目的 `options` 作为插件函数第二个参数传入；`package.json` 的 `magpie.options` 只是 Options 编辑框的示例，运行时未保存时仍由插件代码合并默认值。可在 Magpie 的 **插件 → 已安装 → Options** 中编辑 JSON，或执行：

```bash
magpie plugin options magpie-pirten-longrun '{"compactionMode":"model","compactionModel":"openkodo/deepseek-v4.1-flash-1214","compactionEffort":"low","qualityRepairModel":"pirten-longrun/gpt-6.3-astra"}'
magpie plugin options magpie-pirten-longrun '{"contentGuardMode":"block","contentGuardTerms":["acme.internal","Acme Corp"],"contentGuardPatterns":["INTERNAL-[0-9]+"]}'
magpie plugin options magpie-pirten-longrun '{"redactPatterns":[{"label":"CUSTOM_TOKEN","pattern":"(?:my_service_key|x-internal-token)\\s*[:=]\\s*\\S+","flags":"gi","replacement":"[REDACTED]"}]}'
magpie plugin options magpie-pirten-longrun off
```

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `compactionMode` | `"local"` | `"local"` 使用本地确定性交接摘要，不对外发送会话内容；`"model"` 用配置模型生成交接摘要 |
| `compactionModel` | `"openkodo/deepseek-v4.1-flash-1214"` | 直接模型必须是非 Pirten 的 `<provider>/<model>`；也支持自建路由组 `group/<id>` 或自动路由组 `auto/<model>`，仅 `model` 模式生效 |
| `compactionEffort` | `""` | 可选的摘要模型推理档位；空字符串时不发送 `reasoning` |
| `compactionPrompt` | Codex 标准压缩提示 | 交接摘要请求末尾的用户提示，可替换为自定义交接要求 |
| `gptContextTokens` | `250000` | GPT 系列上下文窗口，最小 4000 tokens |
| `maxInputTokens` | `212500` | GPT 出站输入预算，最小 4000，不能超过 GPT 窗口 |
| `maxTurns` | `100` | GPT 会话模型输出轮数上限，最小 3 |
| `maxRequests` | `100` | GPT 会话累计请求次数上限，最小 2 |
| `triggerTurns` | `85` | GPT 提前交接和历史折叠的轮数阈值，至少 2 且小于 `maxTurns` |
| `handoffAfterRequests` | `85` | GPT 提前交接的请求次数阈值，至少 1 且小于 `maxRequests` |
| `geminiContextTokens` | `1000000` | Gemini Neon 上下文窗口，正整数 |
| `geminiMaxInputTokens` | `850000` | Gemini 输入预算，正整数且不超过窗口 |
| `geminiMaxTurns` | `140` | Gemini 会话模型输出轮数上限，最小 3 |
| `geminiMaxRequests` | `140` | Gemini 会话累计请求次数上限，最小 2 |
| `geminiTriggerTurns` | `130` | Gemini 提前交接轮数，至少 2 且小于 `geminiMaxTurns` |
| `geminiHandoffAfterRequests` | `130` | Gemini 提前交接请求次数，至少 1 且小于 `geminiMaxRequests` |
| `qualityRepairModel` | `"pirten-longrun/gpt-6.3-astra"` | 质量补全使用的 Pirten 模型；只接受 Pirten 自有模型 |
| `qualityRepairEffort` | `"low"` | 质量补全推理档位，需被所选模型支持 |
| `qualityRepairPrompt` | 默认池首条短提示 | 单条自定义质量补全提示（未设置 `qualityRepairPrompts` 且修改该项时优先使用） |
| `qualityRepairPrompts` | 6 条内置只读短提示 | 质量补全随机抽取的只读短任务指令池 |
| `qualityRepairPromptPrefix` | `""` | 可选的自定义追问前缀（默认关闭，不向会话注入自动化标记） |
| `qualityRepairTimeoutMs` | `120000` | 质量修复脚本单次续跑的超时时间（毫秒） |
| `strictAccountBinding` | `true` | 多账号严格绑定开关：同一会话及其子代理/Fork 锁定在发起时的 key（拒绝跨 key 路由与跨 key 重试），不要求浏览器 Profile；质量脚本所需的 key→Profile 对应关系由后台自动对齐，缺失、过期或冲突时 fail-closed。旧的手工 `accountProfiles` 配置继续兼容并优先 |
| `allowSubagents` | `false` | 子代理策略：`false` 拦截子代理/Guardian 请求（返回 400，零上游出站）并从主会话 `tools` / `additional_tools` 剥离子代理工具，保持单会话连续完成；`true` 仅外部模型：编码子代理改走 `subagentModel`，未命中外部路由回落 LongRun 时返回 400 |
| `subagentModel` | `"auto/deepseek-v4.1-flash"` | `allowSubagents: true` 时子代理改用的非 Pirten Magpie 模型（`供应商/模型` 或只含外部模型的路由组），保存与加载时校验，Pirten 模型会被拒绝 |
| `subagentEffort` | `""` | 子代理推理强度：空字符串沿用请求，可选 `low` / `medium` / `high` / `xhigh` / `max`；按协议写入 `reasoning.effort`、`output_config.effort` 或 `reasoning_effort` |
| `allowLegacyHandoffRecovery` | `false` | 旧版工具交接状态缺少归一化 `replay` 指纹，或重建历史导致精确 hash / `replay` 指纹失配时的兼容恢复开关；仍校验交接索引、完整工具配对与真实用户历史，默认严格拒绝 |
| `contentGuardMode` | `"redact"` | 出站内容守卫：`"off"` 关闭；`"block"` 在发往 Pirten 前本地拦截并返回 400；`"redact"` 在发送前将命中片段替换为空格（默认） |
| `contentGuardTerms` | `[]` | `block` / `redact` 使用的自定义高风险字面关键词（如组织名、私有域名），不区分大小写，最多 64 项、每项最多 1024 字符 |
| `contentGuardPatterns` | `[]` | `block` / `redact` 使用的自定义正则规则，格式与 `redactPatterns` 相同（字符串或 `{label,pattern,flags,replacement}`），最多 32 项、模式最多 1024 字符 |
| `accountProfiles` | `{}` | 可选的手工映射（旧配置兼容，通常留空即可）：key 末 4 位（或 SHA-256 前缀，禁止填完整 `sk-` 密钥）到浏览器 Profile 的 1 对 1 映射表，例如 `{"d124":"Chrome/Default","182b":"Chrome/Profile 3"}`；显式配置时仍优先采用，自动对齐结果保存在 `account-bindings.json` |
| `pausedKeys` | `[]` | 暂停使用的 key 列表（填 key 末 4 位或 SHA-256 前缀，禁止填完整 `sk-` 密钥，如 `["182b"]`）；开启后 `auth.usage` 会将已暂停 key 上报为 `used: 100`（「已暂停」）沉底路由、启用 key 上报 `used: 0` 优先路由；若仍被命中则零出站返回带 600 秒 `Retry-After` / `resets_at` 的 `429 rate_limited` 供 Magpie 自动切换其他可用 key，质量脚本（`quality-orchestrator`、`quality-repair`）也会自动跳过。可在 LongRun 设置面板勾选开关或手动编辑 |
| `redactSecrets` | `true` | 出站自动脱敏开关（布尔值）；设为 `false` 仅关闭本地内置文本规则，仍执行 `redactPatterns` / `redactTerms` / 内容守卫与客户端模板占位符改写，不影响上游敏感内容检查 |
| `redactTerms` | `[]` | 出站脱敏使用的自定义字面词，不区分大小写，替换为 `[REDACTED_TERM]`，最多 64 项、每项最多 1024 字符 |
| `redactPatterns` | `[]` | 出站脱敏使用的自定义正则规则：字符串或 `{label, pattern, flags, replacement}` 对象（默认替换 `[REDACTED_PATTERN]`，`flags` 只接受 `i/m/s/u` 且始终带 `g`），最多 32 条、模式最多 1024 字符；先于内置规则执行，可覆盖内置表现 |

`contentGuardMode` 为 `block` / `redact` 时共用内置规则（常见版权/保密声明头、私有仓库标记）与 `contentGuardTerms` / `contentGuardPatterns`；内置规则是启发式的，可能误伤，默认 `redact`；如需阻断而非脱敏可设为 `block`。`redact` 默认将内容守卫命中片段替换为空格，不新增 `{{...}}` 占位符，且不受 `redactSecrets: false` 关闭；`block` 的本地 400 诊断只列出字段路径、规则和字符数。

`redactPatterns` 与 `redactTerms` 修改后由 Magpie 热重载生效，不需要改源码或重新发包：审阅到上游拦截的新写法时，直接把对应正则加进 `redactPatterns` 即可（自定义规则先于内置规则执行，因此也能覆盖内置规则的替换结果）；需要完全自定义规则集时把 `redactSecrets` 设为 `false` 并只配置自己的规则与词表。

插件将阶段检查（`stage_check`）、交接预警（`handoff_warning`）、延后交接（`handoff_deferred`）和实际轮换（`handoff`）写入 `session_handoff` 日志。通过 `session` 关联同一线程，通过 `previousAlias` 和 `alias` 区分新旧会话。会话、账号和别名仅记录摘要前 12 位。

压缩后提示“无法核对本次历史”时，查 `action=handoff_mismatch` 的 `reason`。`pending_summary` 表示与待核对摘要不符，`unrecognized_summary` 表示未识别为标准外部摘要，`archived_summary` 表示摘要已归档，`invalid_summary_prefix` 表示摘要为空、位置有误或混入多份摘要。公开反馈时只需提供时间、插件版本、压缩模型设置、`action` 和 `reason`。

```powershell
magpie log -n 100 | Select-String '"event":"session_handoff"'
```

`compactionModel` 可以是任意非 Pirten 的 Magpie `<provider>/<model>`，直接配置 `pirten-longrun`、`pirten` 或 `pirten-2` 会在加载时报错。也可以使用 `group/<id>` 或 `auto/<model>`；路由组成员由 Magpie 决定，插件无法确认组内是否包含 Pirten provider，使用前应确认成员范围。交接摘要请求通过本机回环 `MAGPIE_ADDR` 指向的 Magpie 网关调用，回环请求的本地网关密钥由 Magpie 插件宿主自动补齐。若被路由组或 fallback 再次送回本插件，请求头和 metadata 中的内部标记会让它直接返回本地摘要，不再触发一次压缩。

`qualityRepairModel` 与交接摘要模型是两个独立参数，只允许 Pirten 自有 provider（`pirten-longrun`、`pirten`、`pirten-2`）和插件已知模型（`gpt-6.3-astra`、`gpt-6.2-sol`）。`openkodo/*`、`capy/*` 或其他未知模型用于质量补全时会在插件加载或脚本解析参数时直接报错；用于交接摘要则允许。

Pirten 不支持原生压缩接口。`compactionMode: "model"` 不调用 `/responses/compact`，也不会发送 `context_management`、`request_kind: "compaction"`、`additional_tools` 或旧压缩元数据；历史会打包为纯文本检查点，因此所配置的 provider/model 不依赖工具定义。交接摘要请求先按记录独立摘录成功的长工具输出，不随总长度回写旧记录，追加历史时保持已发送检查点的稳定前缀，仅在仍超过硬预算时触发通用兜底裁剪；轮换到新 alias 后，后续请求沿用新 `prompt_cache_key` 并复用新会话首包的稳定前缀。模型摘要失败、返回空内容或 `status` 不是 `completed` 时仍返回本地确定性摘要，避免会话被一次上游故障卡死。默认 `local` 是为了避免在用户未显式配置前把会话历史发给其他 provider。

## Pirten 质量接口脚本

`scripts/pirten-quality.mjs` 读取 `https://free.pirten.com/contribute/quality`，并把最近记录、通过率和以 `pass`/`fail` 结算的个人会话整理成可读文本或 JSON：

```bash
npm run pirten-quality
npm run pirten-quality -- --key 182b
npm run pirten-quality -- --all-accounts
npm run pirten-quality -- --browser-profile "Profile 1"
npm run pirten-quality -- --json
npm run pirten-quality -- --session 01a2c1f3-89db-7543-80ff-c0a0ef393c72 --all-accounts
npm run pirten-quality -- --locate --status 不计入 --judged-at "2026-12-30 00:13+08:00" --user-turns 4 --assistant-turns 15
```

- **登录态只读发现与多账号聚合**：Token 优先级为 `PIRTEN_AUTH_TOKEN` > `--auth-token-file` / `PIRTEN_AUTH_TOKEN_FILE` > 本机 Chrome / Edge / Brave / Chromium 的 `Local Storage/leveldb` 中 `https://free.pirten.com` 的 `auth_token`。浏览器读取是只读的 LevelDB `.ldb/.log` 解析（支持 Snappy），只匹配该站点该键，不扫描或输出其它站点数据；Token 不写入日志或产物，JSON 输出会移除 `retract_token` / `advisory_token`。多账号场景支持 `--browser-profile <名称>`（或 `PIRTEN_BROWSER_PROFILE`，如 `"Profile 1"` / `"Chrome/Profile 1"`）单查指定浏览器配置，或传 `--all-accounts`（及重复传多个 `--auth-token-file`）自动聚合全部已登录账号并在记录与会话匹配结果中标出所属账号（`account_source`）；`task-runner` 与 `quality-repair` 也透传这些参数。
- **多账号自动对齐**：严格绑定下，插件在后台优先用各浏览器 Profile 的登录态请求 `GET /api/v1/keys`，读取该网页账号名下 API key 的末 4 位并与 Magpie key 后缀精确匹配（只保存末 4 位，不保存完整 key、不写日志）；仅在该接口不可用或返回结构无法识别时，才回退到 `magpie usage` 与质量记录的时间线关联（至少 2 次命中且领先次优 3 倍）。约 30 分钟后台刷新、6 小时过期；发现证据冲突、重复后缀、网页身份重复或 Profile 退出登录时立即撤销旧映射。`pirten-quality`、`task-runner` 与 `quality-repair` 只信任新鲜且唯一的绑定，缺失、过期、冲突或无法读取时直接 fail-closed，不会猜测或误查其他账号；旧的 `accountProfiles` 手工配置继续有效并优先。诊断可用 `npm run pirten-quality -- --map-accounts`。
- **浏览器版本 UA 绑定**：Pirten 会把 `auth_token` 与浏览器 UA 绑定；脚本从读取凭据的浏览器 `Last Version` 生成完整 UA（如 Chrome 159，未检测到浏览器时回退 Chrome 159），也可用 `--user-agent` 或 `PIRTEN_USER_AGENT` 覆盖。网络请求自动沿用 `HTTP_PROXY` / `HTTPS_PROXY` / Windows 系统代理（系统代理读取缓存 60 秒）。
- **会话核对**：`--session <uuid>` 读取本地 Codex rollout 最后一个用户段的最终 `task_complete`。缺少有效时间时停止核对。按远程 `recorded_at` ±2000ms 唯一匹配质量记录，再要求 `verdict=pass`；多条记录落在窗口内会报告 ambiguous，不猜测。远程记录没有 session id，且远程轮次口径与本地不同（常见为远程 `user_turns=4` 而本地真实用户轮次为 2），因此不使用轮数做强制相等匹配。轮询采用有界异步请求与指数退避，分页游标重复会直接报错，不会静默截断结果。
- **批量列表核对**：`npm run pirten-quality -- --json` 一次返回合并全部分页后的 `summary` 与 `records`。批次验收用 `records[].recorded_at` 与各会话最终 `task_complete` 时间按 ±2 秒唯一匹配，默认不逐会话调用 `--session`；只有单个会话需要专项排障时才使用 `--session`。
- **卡片反查（`--locate`）**：按状态（`判定中`→`pending`、`合格`→`pass`、`未通过`→`fail`、`不计入`→`covered`）、冷静期截止（`--deadline`）/录制时间（`--recorded-at`）/结算时间（`--judged-at`）三选一，以及 `--user-turns` / `--assistant-turns` 反查本地 Codex 会话。有远程卡片时按 `recorded_at` ±2000ms 匹配 rollout；无远程卡片时回退到冷静期窗口的本地候选并标注“仅本地候选”。多个候选或仍处于 `pending` 的卡片保持 `ambiguous`，不猜测唯一会话；可用 `--quality-file` 离线复现。
- **接口排错**：401/403、缺失或无法读取令牌文件、令牌过期都会快速失败并提示重新登录；缺少登录态会提示到 `https://free.pirten.com/quality` 登录或设置 `PIRTEN_AUTH_TOKEN`。

## 质量补轮次脚本

长任务结束后可用 `node scripts/quality-repair.mjs --scan-local --client codex --since-hours 24` 预览。脚本按本地线程统计，跨多次交接的线程可能掩盖末段轮次不足。质量接口修复默认直接自动匹配唯一 `task_complete` / `token_usage_record` 时间点，无需先逐条 `--locate`；一次扫描同时完成匹配、预检和补轮。`sessions.json` 保存 alias 节点链：默认 `fork` 会把当前或历史节点 lineage 复制到临时 `CODEX_HOME`，通过 `x-pirten-longrun-node` 固定原节点 alias，原 rollout 和当前节点头保持不变；仅当当前节点在失败记录之后已有后续完成的助手轮次，或显式传 `--rewind-at <ISO>` 时，才自动选择 `rewind`，在最近 `task_complete` 处截断快照后续接。历史 handoff 节点（默认 85 轮 / 85 次请求交接）若节点内没有 `task_complete`，按节点链在节点结束边界截断快照并固定原 alias 续接；节点修复的未配对工具调用、孤儿输出与活跃任务只按目标节点段检查，同一会话不同节点的记录按「会话 + 节点 alias」去重。分页长会话按 meta 会话 ID 聚合主会话 lineage，子代理页不会混入，截断时只保留目标页及其前置页。

`scripts/quality-repair.mjs` 用于把 Pirten 质量页里 `few_user_turns` / `short_trajectory` 的失败会话（以及传 `--include-pending` 时原因相同的判定中会话）补到至少一条新的真实用户轮次。脚本默认干跑，只有 `--apply` 才会调用对应的本地 CLI（仅 Codex / Claude）：

```bash
npm run quality-repair
npm run quality-repair -- --scan-local --since-hours 24
npm run quality-repair -- --scan-local --since-hours 24 --apply --limit 8 --concurrency 4
npm run quality-repair -- --scan-local --any-model --client codex
npm run quality-repair -- --direct --session 01a2bbd6-1da6-7d73-b79a-e13b64a12ae5
npm run quality-repair -- --direct --session 01a2bbd6-1da6-7d73-b79a-e13b64a12ae5 --apply
npm run quality-repair -- --direct --session 01a2bbd6-1da6-7d73-b79a-e13b64a12ae5 --rewind-at 2026-12-28T09:00:00Z --apply
npm run quality-repair -- --apply --limit 8 --concurrency 4
npm run quality-repair -- --provider pirten --model gpt-6.3-astra --effort medium --apply
npm run quality-repair -- --plugin-options-file /path/to/magpie/plugins.json --apply
npm run quality-repair -- --session 01a2bbd6-1da6-7d73-b79a-e13b64a12ae5 --recorded-at 2026-12-28T09:13:55Z --apply
```

敏感中止诊断：`npm run diagnose-sensitive -- --session <Codex 会话 ID 或 T3 线程 ID> --magpie-data <Magpie Data 目录>` 会读取本地 Codex rollout、`sessions.json` 与 Magpie `routing/*.jsonl`，定位触发节点（消息/工具调用/工具输出）、alias 节点和最近可回退的 `task_complete` 边界，并直接输出 `quality-repair --direct --rewind-at ...` 命令；`--json` 输出机器可读结果。

- **仅支持 Codex / Claude**：`--client` 默认为 `codex,claude`，也可传 `codex` 或 `claude`；`all` / `resumable` 仅作为二者别名，其他客户端会直接报错。路径通过 `--codex-home` / `--claude-home` 覆盖，续跑只使用 `codex exec resume` 或 `claude -p --resume`。
- **事前本地精准模式（推荐，零模糊匹配）**：`--scan-local` 不访问质量接口也不需要令牌，默认扫描 Codex / Claude 中使用过 Pirten 模型的 `user` 主会话（自动排除子代理、`isSidechain`、`guardian_review`、续写页与分叉会话）。脚本会按每轮生效模型逐段统计 `pirtenUsers` / `pirtenAssistants`——**即使会话中途切换到了其他模型（例如先用 Pirten 跑 1 轮用户 + 20 轮助手，后续切去 OpenKodo/DeepSeek 发第 2 轮）也能精准检出并标出 `switched=yes`**。本地解析使用工作线程池、`mtime` 预剪枝、模型预筛、大块推理/工具输出快速跳过与 `scan-cache.json` 增量缓存。按最近活跃时间列出风险会话（支持 `--since-hours <H>`、`--min-assistants <N>`、`--max-assistants <N>`、`--min-users <N>`、`--max-users <N>`），并在 `--apply` 时按来源自动调用 `codex exec resume` 或 `claude -p --resume` 补只读追问。
- **跨模型历史候选扫描（`--any-model`）**：配合 `--scan-local --any-model` 可放开历史模型限制，在 Codex / Claude 历史会话中筛选默认 `1..8` 轮有意义用户、`1..99` 轮助手的候选会话。
- **单会话直连模式**：`--direct --session <uuid>` 脱离质量接口直接指定任意单个本地会话，干跑核对轮次/模型/`cwd`/首句后加 `--apply` 即可单独补 1 轮随机只读追问（仍执行活跃/封禁/上下文预算/幂等锁校验）。
- **质量接口事后模式**：批量匹配一次构建完成时间、usage 事件与历史快照桶。每条远程记录先查 `task_complete`（±1 秒精确匹配），未命中时再查 ±5 秒近完成候选，并用真实用户轮次与包含注入消息的原始用户轮次共同消歧，候选仍不唯一时按助手轮次唯一收敛；之后按 `(user_turns, assistant_turns)` 与默认 3 分钟时间窗查历史快照。唯一 `task_complete` / `token_usage_record` 事件在压缩或交接后可跨轮次口径失配直接匹配，多个会话同秒命中仍保持 `ambiguous`。传 `--exact-only` 可禁用近完成与时间窗兜底。自动匹配阶段强制只考虑 `turn_context.model` 含 Pirten 模型的本地主会话；分页续写页按 meta 会话聚合为完整 lineage 后参与匹配，排除子代理、`guardian_review` 和分叉会话；无法唯一匹配时只报告 `unmatched`/`ambiguous`，不会猜测。
- **自动节点策略**：`fork` 复制当前/历史节点上下文并固定原节点 alias，`rewind` 截到所选 `task_complete` 后续接；两者都在临时 `CODEX_HOME` 执行并记录 `repair_mode`，不修改原 rollout 或移动当前节点头。
- **判定中会话**：传 `--include-pending` 时，仅把 `few_user_turns` / `short_trajectory` 的 `pending` 记录纳入候选；`pending/incomplete`、无原因码和其他待核记录仍只报告，不自动补轮。候选继续执行空闲、30 分钟孤立中断、工具配对和唯一匹配门禁。
- **账号与并发**　`--concurrency <N>` 默认 4，最大 10。已识别的账号各自串行，遇到 429 或账号暂停时推迟该账号的后续会话。账号暂停截止时间写入状态文件，重启后继续生效。`--scan-local --all-accounts` 按 `sessions.json` 归属派发。`--key` 或 `--browser-profile` 限定账号，归属不明或不符时跳过。共享 repair-home 按账号选择 `CODEX_HOME`。
- 干跑输出会直接展示每条命中的匹配方式（`task_complete` / `usage_event` / `window_fallback` 及毫秒误差）、`repair=fork|rewind`、`model`、`cwd` 与首条用户消息摘要，便于 `--apply` 前逐条核对。
- `--session <uuid> --recorded-at <ISO>` 限定会话和质量记录，仍须通过时间、轮次和账号匹配。自动补轮最多选择已有 99 轮助手回复的会话。
- 每条会话只追加一条短只读追问，默认从内置 6 条不同审查视角（风险验证、边界条件、回退影响、未证实假设、验收标准、并发/异常隐患）的只读短提示中**随机抽取**，默认不添加任何自动化前缀（需要检索标记时可用 `--prompt-prefix` 自行配置）。默认使用 `pirten-longrun/gpt-6.3-astra`、`--effort low` 和 120 秒超时。`--provider`、`--model`、`--effort`、`--prompt`（可重复传入组成随机池）、`--prompt-prefix`、`--timeout-ms` 和环境变量 `QUALITY_REPAIR_PROVIDER/MODEL/EFFORT/PROMPT/PROMPT_PREFIX/TIMEOUT_MS` 均可覆盖；模型与 provider 仍只允许 Pirten 自有项，例如 `pirten/gpt-6.3-astra`、`pirten-2/gpt-6.2-sol`。
- 模型优先级为 CLI > 环境变量 > Magpie 插件 Options > 内置默认值。脚本默认通过 `magpie data` 找到当前 Magpie 数据目录并读取 `plugins.json` 里本插件的 `options`；也可用 `--plugin-options-file` 或 `MAGPIE_PLUGINS_FILE` 显式指定选项 JSON 或 `plugins.json`。
- **验收与重试**　CLI 和编排器默认共用 `quality-repair-state.json`，按客户端和会话 ID 去重。执行前复查会话内容与活动状态。原追问得到有效回复、正常收尾，且至少 2 轮有效用户、15 至 100 轮助手，才标为 `applied`。后续远程模式运行 `--apply` 或编排器检查质量记录时，唯一匹配且未撤回的 `pass` 才标为 `confirmed`，每条记录仅确认一次。超时、回复不完整或未达标记为 `partial`，需人工复查。`--retry-failed` 只重试 `failed`。
- 显式指定账号或令牌文件时优先使用指定来源，单账号至多传入一个 `--auth-token-file`。其余情况依次读取 `PIRTEN_AUTH_TOKEN`、`PIRTEN_AUTH_TOKEN_FILE` 和本机浏览器里 `free.pirten.com` 的 `auth_token`（复用 `scripts/pirten-quality.mjs`，不读取其它站点 JWT）。请求使用与浏览器版本匹配的完整 UA，自动沿用系统代理；登录态过期时提示重新登录。
- 自动跳过 30 分钟内仍有写入的未收尾会话、残留未配对工具调用（防止 `Missing tool result`）、上下文估算超过 `--max-input-tokens`、被策略拦截以及已补过用户轮次的会话；超过 30 分钟无写入且无残留工具调用的孤立中断会话按空闲处理。

## 批量高质量切片

`scripts/quality-slices.mjs` 把本地会话按真实用户消息边界切成可独立审计的非重叠片段。默认干跑并扫描 `~/.codex/sessions`、`~/.codex/archived_sessions`（Codex 保留原始行切分）；传 `--client all` 或 `--client codex,claude,opencode,dsh,zcode,qoder-cn,workbuddy,antigravity,pi,gemini` 可同时把多 Agent 会话规范化为统一的 Codex rollout JSONL 并执行同一套 DP 切分与落盘校验，只有 `--apply` 才写入输出目录：

```bash
npm run quality-slices
npm run quality-slices -- --client all
npm run quality-slices -- --client codex,claude,opencode --out /path/to/multi-slices --apply
npm run quality-slices -- --json
npm run quality-slices -- --apply
npm run quality-slices -- --verify
npm run quality-slices -- --session 01a2bb8f-50ef-7cb0-96a2-c66d651e9d8d --apply
npm run quality-slices -- --min-users 2 --min-assistants 15 --max-assistants 100 --apply
npm run quality-slices -- --codex-home /path/to/.codex --out /path/to/quality-slices --apply
```

- 本地切片质量门默认要求每个切片至少 `2` 条有意义且有回复的真实用户消息（默认排除「继续/ok/行/可以/谢谢/你好/yes/?/...」等低信息确认词或纯符号；可用 `--allow-trivial-users` 显式放开），助手回复轮次在 `15..100`，且默认至少包含 `1` 次配对编码工具调用（`--min-tool-calls`，传 `0` 可放开纯聊天切片）；`--min-users`、`--min-assistants`、`--max-assistants` 可调整，但用户数不会低于 2。
- 只在真实用户边界切片，并采用动态规划（DP）在互不重叠前提下最大化高质量切片数；同一任务内的正常插话引导（无 `turn_aborted`、无新 `task_started` 中断、最终完整收尾且工具配对无缺口）会被识别为连续多轮。单独的 `reasoning`、`agent_message`、`item_completed` 和 `# AGENTS.md` / `<environment_context>` / `<turn_aborted>` / `<skill>` / 协作通知均不计轮次；前向终结扫描避免吞入后续 `/handoff` 技能轮次；附件包装会提取 `## My request:` 后的真实请求，纯 handoff/路径注入默认排除。
- 严格拦截「助手回复截断」：切片末尾必须以完整助手消息 + `task_complete` 收尾，排除工具输出后空 `task_complete` 断流、Codex `status=incomplete`、多 Agent `stop_reason=max_tokens`/`finish=length` 硬截断、无回复用户轮次、未恢复的崩溃段及含 `turn_aborted` 的范围。
- 原会话中断后，紧接着重试同一请求并以带有效时间的 `task_complete` 收尾时，会话检查与切片校验都记为已恢复。工程修复阶段可使用编排器生成的同一任务续跑提示。切片保留两次尝试的原始事件和工具记录，有效提问只算一次。`recoveredSegments` 记录恢复次数。
- 非 `user` 线程、子代理、fork、带 `history_base` 的续写页、含坏 JSON 行或任何普通工具调用/输出未配对（含 `spawn_agent`）的范围默认跳过并在 manifest 记录原因；仅内建 `web_search_call` 按其协议允许没有普通 output，不会补造第二条用户消息。
- 每个切片保留原事件顺序、实际位置的 `session_meta`、范围内全部工具调用/输出与 `task_complete`，manifest 记录源文件相对路径、SHA-256、物理行号、ordinal、用户/有意义用户/助手与工具计数、插话与压缩次数、末轮阶段、时间范围、输出 SHA-256。
- 输出目录包含 `manifest.json` 和 `slices/<slice-id>.jsonl`；`--apply` 写入后自动执行落盘一致性校验，也可随时运行 `--verify` 独立审计（校验 SHA-256、JSON 合法性、首尾完整性、工具配对、门槛与无重叠）；切片文件含原始对话内容，默认写到 `~/.codex/quality-slices`（位于 Codex 数据目录内，不在仓库或源 sessions/archived_sessions 中）。源 rollout 不会被修改，重复 `--apply` 结果幂等；`--session` / `--limit` 不会覆盖已有其它切片的输出目录，需使用新的 `--out`。
- 复制/切分 rollout 只生成可审计数据，不会自动在 Pirten 质量页新增真实会话记录；要让切片计入质量，仍需对切片执行真实 Codex/Pirten 调用。

## GitHub 自动会话与本地批量任务执行器

`scripts/task-runner.mjs` 支持按手写清单（`tasks.json`）、本地目录扫描，以及 GitHub 公开开源仓库关键词搜索来批量执行 `codex exec` 开发、审查、重构、补测任务；默认干跑，传入 `--apply` 才会真正执行：

```bash
# 方式 1：手写/生成任务清单
npm run task-runner -- --init-sample tasks.json
npm run task-runner -- --tasks tasks.json
npm run task-runner -- --tasks tasks.json --apply --concurrency 2 --model openkodo/deepseek-v4.1-flash-1214 --effort low

# 方式 2：自动扫描本机自有项目根目录（无需手写 tasks.json）
npm run task-runner -- --scan-repos ../workspace --preset audit --exclude crawler --out tasks.json
npm run task-runner -- --scan-repos ../workspace --preset tests --clean-only --apply --commit-changes --repo-ledger ../workspace/repo-ledger.json --concurrency 2

# 方式 3：使用固定高置信度精选池或指定开源仓库（默认拒绝列表自动跨轮生效）
npm run task-runner -- --curated-repos --limit 3 --preset engineering --allow-github-verify-cmd --github-workdir ../workspace/repos --repo-ledger ../workspace/repo-ledger.json --out tasks.json
npm run task-runner -- --repos colinhacks/zod,pallets/click --reuse-repos --preset engineering --allow-github-verify-cmd --apply

# 方式 4：显式启用动态 GitHub 搜索并浅克隆到持久原始仓库目录（台账过滤已用同仓，自动保存 commit 与质量指标）
npm run task-runner -- --github-search --github-keyword-preset general --limit 3 --preset audit --github-workdir ../workspace/repos --repo-ledger ../workspace/repo-ledger.json --out tasks.json
npm run task-runner -- --github-search --github-keyword-preset general --limit 1 --preset engineering --model pirten-longrun/gpt-6.3-astra --effort low --github-workdir ../workspace/repos --repo-ledger ../workspace/repo-ledger.json --commit-changes --out engineering.json
# 核对仓库、提交和验收命令，准备好项目依赖，按需在清单里指定已知问题
npm run task-runner -- --tasks engineering.json --repo-ledger ../workspace/repo-ledger.json --commit-changes --apply --verify-session

# 方式 5：从搜索结果生成独立清单后，分批运行
npm run task-runner -- --tasks tasks.json --only serve-audit --apply --model openkodo/deepseek-v4.1-flash-1214 --effort low --verify-session

# 质量门：默认 strict 只认远程 pass；lenient 完全按本地 1.5 倍门槛
npm run task-runner -- --tasks tasks.json --quality-mode lenient --apply --verify-session
```

- **固定精选仓库池与全局拒绝列表（`--curated-repos` / `--repos` / `--repo-denylist`）**：`src/repo-policy.mjs` 内置 60 个高置信度、明确宽松许可（MIT/Apache-2.0/BSD/ISC）、非 Rust 的 JS/TS/Python/Go 工程仓库（零 GitHub Search API 调用）；传 `--repos owner/repo,...` 或 `--repos-file <file>` 时默认只跑用户指定仓库，传 `--include-curated` 可与内置精选池合并；默认单仓去重，少量固定仓库可显式传 `--reuse-repos` 按不同工程视角轮换复用。克隆、预检或运行期一旦遇到许可不合规、Pirten 授权未通过或安全策略拦截（`session_blocked_by_cyber_policy`、`audit_blocked`、安全审核退回等），自动写入全局持久拒绝列表（默认 `~/pirten-quality-campaigns/repo-denylist.json`，可用 `--repo-denylist` 或 `PIRTEN_REPO_DENYLIST_FILE` 覆盖），对精选池、用户指定、清单与搜索来源统一拦截。
- **GitHub 发现（`--github-search`）**：显式开启后使用 GitHub Search API 按预置关键词/话题搜索公开仓库，默认过滤 `archived`、`fork`、`mirror_url`、`template`、无语言或无有效许可证仓库，并支持 `--github-min-stars`、`--github-updated-days`、`--github-language`、`--github-max-size-kb`、`--github-keywords`、`--github-keyword-preset` 与 `--github-per-keyword`（固定每页 100 条，超过 100 时自动翻页，最多 10 页即 1000 条）。结果按关键词轮转保留多样性，去重后限定数量。`--github-search` 默认禁用自动探测出的 `verifyCmd`，避免在宿主机执行不可信仓库的测试脚本；只有显式传 `--allow-github-verify-cmd` 才自动运行，或先 `--out tasks.json` 人工确认后再执行。
- **系统代理自动发现**：网络调用统一解析代理环境，优先级为 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 显式环境变量 > Windows 当前用户 `Internet Settings` 系统代理；自动生成 `NO_PROXY`（默认 `localhost,127.0.0.1,::1`），并注入 `codex`、`git` 子进程。GitHub 搜索与 Pirten 质量接口均通过系统 `curl` 读取同一套代理配置；GitHub 搜索自动携带 `gh auth token` / `GITHUB_TOKEN` / `GH_TOKEN`，`Authorization` 通过 `curl --config -` 从 stdin 传入，不出现在进程命令行。
- **关键词预置**：内置 `general`（`cli`、`sdk`、`parser`、`compiler`、`database`、`web-framework`、`developer-tools`、`testing`）、`systems`、`frontend`、`devtools` 四组，可用 `--github-keywords` 完全覆盖。默认 `updatedWithinDays=365`、`minStars=500`、`maxSizeKb=20000`，用于覆盖全 GitHub 常规活跃开源项目并避开超大仓库。
- **持久浅克隆**：搜索结果自动执行 `git clone --depth 1 --single-branch --no-tags` 到 `--github-workdir`（默认系统临时目录），记录 `repoUrl`、精确 `commit`、技术栈和测试命令。已存在的克隆仅在 `origin` 与目标仓库一致且工作树干净时复用，否则跳过，避免在脏克隆或错误仓库上继续审查；克隆失败会清理残留目录并跳过而不拖垮整批。传入 `--commit-changes` 时直接在这个持久原项目目录提交，不创建 worktree 或每轮复制干净副本。
- **同仓跨进程锁与台账去重**：仓库身份优先校核规范化 `repoUrl` 与 git `origin`，否则取 `origin` 或原项目真实路径（非 git 目录始终按真实路径识别，不采信无法核验的 `repoUrl`）；规范化时兼容 `git+https` / `git+ssh`、HTTPS、SSH、`.git`、尾斜杠、URL 凭据、相对本地 remote 和本地子目录。每个仓库、状态文件与台账按路径哈希创建跨进程候选票据锁：每个进程只创建/删除自己的唯一候选文件，同机死进程或超时异机租约会先被回收，再按票据与竞选令牌选出唯一持有者；后到的 `task-runner` 会等待并在持锁后复查台账；同一仓库在一个清单、同一或不同 `cwd` 路径、跨轮次和跨进程中只允许一个任务占用。共享状态文件也会单独加锁，避免并发进程覆盖彼此结果。默认运行基目录为 `baseDir`，若其中是 git 工作区则改写到 `~/.codex/task-runner/<hash>`，避免自动提交把运行产物带进仓库；台账固定写到该基目录的 `.task-runner-repo-ledger.json`（也可用 `--repo-ledger <file>` 指定），由同一工作区的不同清单/模型共享；状态与报告按清单路径或发现预设/模型等来源标识写入独立子目录，互不覆盖。`--github-search` 会先排除台账里已有的仓库。失败或中断只允许同一状态文件和同一 `taskId` 用 `--retry-failed` 续跑，新任务或新轮次命中同仓直接跳过。
- **原项目自动提交**：`--commit-changes`（或任务字段 `commitChanges: true`）要求目标必须是干净、HEAD 与 `commit` 一致的 git 工作区，并强制存在 `verifyCmd`；`audit` 预设始终禁用自动提交，`tests`/`hygiene` 在没有 `verifyCmd` 时不会生成可自动提交任务。Codex 阶段保持未提交 diff，只有验证与当前 `qualityMode` 的质量门通过后，才由编排器用临时 Git 索引从验证快照重建树对象，比对摘要与树无误后以 `commit-tree` + `update-ref` CAS 提交到原项目，记录 `commitBefore`、`commitAfter`、`commitStatus` 与文件列表。只允许源码文件（含常见 JVM/.NET/Ruby/PHP/Go/Python/JS 等语言及 SQL）和测试目录下的夹具/快照；验证配置、锁文件、根目录非代码文件或验证后的二次改动会阻止提交。提交使用 `task-runner: <taskId>`，不会 push；若提交已推进 HEAD 但后续索引同步失败，仍记录实际 `commitAfter` 并标记失败。任务失败保留现场供原任务续跑；同仓其他任务仍被台账拒绝。清单、显式 `--state`、`--report`、`--repo-ledger` 若位于目标仓库内也必须是已跟踪内容或加入 `.gitignore`，以免工作区在任务开始前就不干净。
- **自动发现与预设生成（`--scan-repos`）**：自动扫描本地目录下的 git 仓库，探测技术栈与测试命令（`npm`/`pnpm`/`bun test`、`go test ./...`、`pytest`），内置 `audit`（只读审查）、`tests`（补齐单元测试）、`hygiene`（警告/异常修复）和 `engineering`（真实改码 + 测试验证 + 复核）四套双阶段维护预设，支持 `--exclude`、`--clean-only`、`--max-depth`、`--limit` 与 `--out` 导出清单。`audit` 默认使用 `workspace-write` 沙箱，以便真实子进程能执行只读命令并通过模型行为约束“不修改文件”；如坚持操作系统硬隔离可传 `--sandbox read-only`。
- **工程任务（`engineering`）** 要求工作树干净，且有可运行的测试命令。先验基线，再让首轮只补有契约依据的回归测试。相同命令必须出现失败，第二轮根据实际失败输出修复源码，原测试内容必须保留，最终验收必须通过。报告记录三个退出码和变更路径。支持 Node、Go 和 Python，新增测试与已暂存变更也计入。直接对 GitHub 搜索结果运行需 `--allow-github-verify-cmd`。如项目全套测试基线异常，可在清单中指定能覆盖目标缺陷的独立测试命令，并另记全套测试的限制。

- **跳过 Rust**：GitHub 搜索排除主语言为 Rust 的仓库。克隆后、本地扫描和执行已有清单时，工作目录有 `Cargo.toml` 就跳过，包括同时有 `package.json` 的混合项目。GitHub 选仓按合格仓库数计算 `--limit`，从剩余候选中顺序补位。
- **同仓串行、跨仓并行**：支持 `--concurrency 1..32`；同一仓库跨进程串行并在台账中只认首个任务，不同仓库可并行执行。原项目提交前后都检查 HEAD 与工作树，避免把并发进程或外部改动误并入提交。
- **独立会话 + 可选双阶段复核与验收**：每个任务从全新 `codex exec` 启动；若用户在任务项里显式填写 `followUpPrompt`，第 1 轮成功后会按捕获的 `sessionId` 执行 `codex exec resume` 完成复核；若填写 `verifyCmd`（如 `npm test`），会在任务后自动验收。默认 `--effort low`，可用 `--effort none|high|...` 显式覆盖。
- **跨仓库缓存复用**　`--isolation host` 和 `--isolation container` 下，`task-runner` 把内置预设的首轮固定规则作为 Codex `developer_instructions` 放在工作目录之前，仓库、验证命令和 Issue 内容留在用户请求里。隔离配置关闭技能列表自动注入和子代理工具。复核沿用首轮会话。
- **质量门模式（`--quality-mode`）**　`task-runner` 默认 `strict`，也支持 `--quality-mode lenient` 及清单 `defaults.qualityMode` / `tasks[].qualityMode`。`strict` 只有远程质量接口明确 `applicable=true` 且 `status/verdict=pass` 才算质量通过；`skipped`、`missing` 不算通过，`pending`、`ambiguous`、`error` 保留待核或告警流程。`lenient` 完全不调用远程质量接口、不做远程账号探针，也不要求浏览器 Profile；本地门槛统一按 `ceil(基础门槛 × 1.5)` 计算：带复核的用户轮次与有效用户轮次 `2 → 3`、无复核 `1 → 2`、助手下限 `15 → 23`、工具调用 `1 → 2`，助手 `100` 轮上限不变，自定义助手下限同样乘 1.5（如 `20 → 30`），`minToolCalls=0` 仍为 0。`strict` 下非 Pirten 模型或远程不适用记录不能充当通过，必须使用 `lenient` 才按本地放大门槛判定。
- **会话质量判定**　`--github-search` 和 `engineering` 任务默认开启校验，可用 `--verify-session` / `--no-verify-session` 显式控制。质量门按 `--quality-mode` 判定：默认 `strict` 只认远程 `pass`；`lenient` 跳过远程质量接口与账号探针，由本地 1.5 倍门槛决定。任务状态与报告记录 `qualityMode`、`qualityGatePassed`，轮次汇总使用 `qualityPassed`，五分钟目标统计使用当前模式的质量通过结果。
- **远程结算（`strict`）**　`scripts/pirten-quality.mjs` 用最后一个用户段的最终 `task_complete` 匹配 `recorded_at` 前后 2 秒内的记录。只有唯一匹配、未撤回且 `applicable=true`、`status/verdict=pass` 的记录才能通过。批次结束时还会反查状态文件中的 Pirten 会话，同一条记录落在多个会话的匹配窗口内时标记为 `ambiguous`；远程接口超时记为 `error`。这两种未决情况在报告中显示 `WARN` 并保留原因，不改写已完成会话的 `done` 状态、不写 `error`、不计入 `failed`，也不计入质量通过；启用 `--commit-changes` 时同时记为 `commitStatus=deferred`，不提交代码，后续用原清单、原状态、原台账、原 `--verify-session` 与原模型重跑并在远程明确通过后提交。缺少原质量门或更换模型的续跑会被跳过而不是提交。`skipped`、`missing` 不算通过，明确的 `fail`、鉴权失败等仍阻断并标记为失败。远程结算超时由 `--remote-quality-timeout-ms` 控制，默认 60 秒。登录态依次取自 `PIRTEN_AUTH_TOKEN`、`--auth-token-file` / `PIRTEN_AUTH_TOKEN_FILE`、本机浏览器的 `free.pirten.com` 登录态。令牌过期或鉴权失败后，下次检查会重新读取。`lenient` 模式不发起远程结算，也不读取浏览器登录态。
- **本地检查与续审**　`scripts/quality-slices.mjs` 解析 Codex rollout，检查会话来源、用户轮次、助手回复轮次、工具配对和收尾。`strict` 双阶段任务默认检查 2 个有意义的用户轮次、至少 1 次配对工具调用和 `15..100` 轮助手回复；`lenient` 将各最低门槛向上取整乘 1.5。审查预设首轮追踪核心实现，复核时用调用方与测试断言检查反例。工程任务只执行复现与修复两轮。本地门槛不足或远程 `short_trajectory` 可按续审策略在同一会话补充证据，默认最多 16 次；每次续审追加一条用户角色消息。
- **耗时统计**　`--github-search` 和 `engineering` 的单任务总预算默认为 8 分钟，首轮、复核、续审、验收与远程检查共享预算。其他手动 `--tasks --verify-session` 任务仅在显式传入 `--github-quality-time-budget-ms` 时启用总预算。`--timeout-ms` 限制单阶段耗时。报告与任务状态记录 `qualityMode` / `qualityGatePassed`，轮次汇总记录 `qualityPassed`；仅对首次尝试且按当前模式质量通过、会话收尾时间有效且不晚于任务结束的任务标记 `5m target`，耗时 ≤ 300 秒为 `met`。
- **子 Codex 环境清理**：启动 `codex`、`git` 与仓库 `verifyCmd` 子进程前剥离宿主 `CODEX_CI`、`CODEX_SESSION_ID`、`CODEX_THREAD_ID`、`CODEX_TOOL_CALL_ID`、`CODEX_INTERNAL_ORIGINATOR_OVERRIDE`、T3 Code 线程变量，以及 `PIRTEN_AUTH_TOKEN`、`PIRTEN_AUTH_TOKEN_FILE`、`GITHUB_TOKEN`、`GH_TOKEN`，避免凭据传给被审查仓库。终端执行器成功但存在失败的 shell 时允许通过；shell 全被拦截、仍在运行或失败且没有成功的 shell / `js` / `node_repl` / `ctx_execute` 调用时本地检查判失败。shell 结果按真实退出码、blocked/running/Script failed 文案和对象化输出判定，正常命令输出里的 `Error:` 日志不会误判。
- **本地取证检查**：只检查最后一段的收尾消息；明确报告“证据不足 / 未能读取源码 / 源码未被核验 / 工具环境限制 / 只读检查连续失败”时本地检查判失败，避免工具失败的空会话假阳性，同时不把中途的“无法确认 / 未读取”等正常审查用语算作失败。
- **轮次门槛**：Codex 的 `token_usage_record.response_id` 标记一次模型响应。同一响应的文本和多次工具调用合计一轮，只有工具调用的响应也计一轮。缺少响应标识时，仅统计非空助手消息。报告中的 `assistants` 是本地估算轮次，`textMessages` 是文本消息数，`remoteAssistants` 是远程计数。`--github-min-assistants` 基础下限不能降到 15 以下；`lenient` 再对该下限向上取整乘 1.5（默认成 23），`--github-max-assistants` 的 100 上限不放大；`--github-max-continuations` 与 `--github-quality-time-budget-ms` 可收紧上限或总预算。默认档位与状态/报告目录按清单路径或发现预设、模型等来源标识隔离，避免 DeepSeek 与 Pirten 或不同清单共享断点状态；仓库台账仍在同一工作区基目录下共享去重。
- **思考内容与质量口径**：[Pirten 公示](https://free.pirten.com/contribute?lang=zh)要求同一会话 15~100 轮真实编程对话、用户 ≥ 2 轮且包含工具调用。公示未说明对话轮次如何映射到本地消息数。思考内容列在录制范围内，公开合格条件未列为必需。脚本默认 `--effort low`。`strict` 以质量接口 `applicable=true` 且 `verdict=pass` 为准；`lenient` 不调用远程接口，以本地 1.5 倍门槛为准。
- **断点续跑与错误保护**：每步原子写入 `.task-runner-state.json` 并生成带 `codex resume <id>`、`commit`/`commitAfter`、自动提交状态、模型、质量模式/指标与 `git diff --stat` 的 `task-runner-report.md`；`429` 按任务指数退避，普通 `401` / `403` 只标记当前任务失败。`session_blocked_by_cyber_policy` 禁用原会话 ID，显式重试时使用新会话。工程任务超时后，用原清单、状态文件和同一 `--repo-ledger` 加 `--only <id> --retry-failed --apply` 续跑。已记录会话 ID 和成功基线时沿用原会话，已复现失败的测试会在续跑前核对文件摘要；`strict` 下 `commitStatus=deferred` 或远端失败后的任务必须保留原 `--verify-session`、原模型和原任务身份重跑，缺质量门时直接跳过且不会提交。
- **账号暂停**。收到“API 调用暂停到 HH:mm”时，同账号停止派发、复核和自动续跑。恢复时间按北京时间解析，多个响应取最晚值。独立运行的 `task-runner` 返回 `waiting_gate` 和 `retryAt`，到期后用原清单和状态文件加 `--retry-failed --apply` 继续。编排器的 `daemon` 和持续运行的 `track` 会自动等待。恢复时先派一个任务，再逐步恢复并发。
- **优雅停止**：传 `--stop-file <file>` 或在运行中向 `task-runner` 发送 `SIGINT`/`SIGTERM`。每次从待执行队列取任务前检查停止请求，停止派发新任务；已启动任务继续完成首轮、复核、验收、质量续审、远程结算与适用自动提交。返回值与报告记录 `stopped_gracefully`、`stopReason`、`startedTaskCount`、`notStartedTaskIds`，未启动任务保持 `pending`，不记失败。
- **待核复检与账号来源校验（`strict`）**：`--retry-unresolved` 只对已 `done` 但远端结算缺失/待核/接口错误的原会话重新核验，不重复执行任务；`--expected-account-source <source>` 在远端记录或插件会话 owner 与预期 Profile 不一致时返回 `account_mismatch`；会话 owner 缺失、读取失败、Profile 绑定缺失/过期/冲突或无法唯一解析时也按错配 fail-closed，不把错配记录当作通过。`lenient` 不调用远程质量接口、不做账号来源校验，也不因远端待核暂停。`--gateway-api-key-file <file>` 让隔离 CODEX_HOME 使用该账号专属 Magpie 网关 key，而不是宿主 `auth.json`。

## 多轮无人值守编排器

容器模式先运行 `node scripts/setup-sandbox.mjs --check --json` 查看计划。Windows 支持通过 winget 安装，Podman 可选择 WSL 或 Hyper-V。Linux 和 macOS 需预装 Podman 或 Docker。Linux 直接使用本机引擎，macOS 由 Podman 选择虚拟机后端。若 `plan.blocked` 有内容，先按提示处理。确认计划后运行 `node scripts/setup-sandbox.mjs --authorized` 初始化并构建镜像。沙箱镜像保留 Node 24/npm、Go、Python（pip/venv/pytest）、Git、ripgrep、jq 等最小工具链，并预装固定版本的 `rtk`（命令输出压缩）与 `context-mode`（工具输出索引、搜索与长会话续接），以及固定提交的通用工程技能（诊断、TDD、评审、设计、实现等），不含 C/C++ 编译链或宿主私有技能。容器模式会启用技能索引、预信任 `rtk`/`context-mode` hooks 并接入 `context-mode` MCP；`context-mode` 索引与 RTK 历史按 Worker 存到各自隔离 `CODEX_HOME` 并回同步，重启容器后仍可续用。Worker 与模型侧车容器显式关闭宿主代理环境注入；Worker 默认禁止公网：只接入 internal 网络，模型请求仅通过固定转发到本地运行时/网关端口的代理侧车发出，内部网络或侧车异常时拒绝启动。

`scripts/quality-orchestrator.mjs`（`npm run quality-orchestrator`）在 `task-runner` 之上提供完整多轮状态机、门禁等待、自动重跑/替换、进程守护与磁盘回收。它不另建 worktree 或干净副本，所有任务直接使用清单里的原项目目录；GitHub 发现只浅克隆到 campaign 的 `repos/`。

```bash
# 单次推进：遇到门禁时退出码 2，并写入 orchestrator-state.json / progress.json
npm run quality-orchestrator -- run --campaign ../quality-campaign --config campaign.json

# 宽松质量门：跳过远程质量接口与账号探针，按本地 1.5 倍门槛验收
npm run quality-orchestrator -- run --campaign ../quality-campaign --config campaign.json --quality-mode lenient

# 无人值守守护：daemon 持续轮询门禁；supervise 在 daemon 异常退出后重启它
npm run quality-orchestrator -- supervise --campaign ../quality-campaign --config campaign.json --max-restarts 0

# 只读查看、优雅停止、手动回收仓库与共享编译缓存
npm run quality-orchestrator -- status --campaign ../quality-campaign --json
npm run quality-orchestrator -- stop --campaign ../quality-campaign --reason "maintenance"
npm run quality-orchestrator -- cleanup --campaign ../quality-campaign --json

# 人工处理完 requiresHuman 门禁后，恢复暂停轮并继续推进
npm run quality-orchestrator -- resume --campaign ../quality-campaign

# 查看或管理全局仓库拒绝列表（默认 ~/pirten-quality-campaigns/repo-denylist.json）
npm run quality-orchestrator -- denylist list
npm run quality-orchestrator -- denylist add owner/repo --category authorization --reason "unapproved"
npm run quality-orchestrator -- denylist remove owner/repo

# 单仓深度 Issue Tracker：持续监控目标仓库 Issue、按子包建独立 git worktree 并发修复、提 Draft PR 并持续跟进 CI/Review
npm run quality-orchestrator -- track https://github.com/owner/repo --account <key>
# 先预演建档与候选 Issue 排行（不改码、不提 PR；--compact 供 Skill 省 Token 读取体检卡片）
npm run quality-orchestrator -- track owner/repo --plan --json --compact
# 精准指定 Issue / 子模块 / 自动转 Ready / 显式放行 copyleft（如 AGPL-3.0）
npm run quality-orchestrator -- track owner/repo --account <key> --issues 4671,4672 --subsystem sdk,runtime --concurrency 2 --max-active-prs 3 --auto-promote
# 实时观测、零 Token 盯盘、队列人工干预、战报与优雅停机
npm run quality-orchestrator -- track status owner/repo --json --compact
npm run quality-orchestrator -- track watch owner/repo --until-done --compact
npm run quality-orchestrator -- track queue owner/repo
npm run quality-orchestrator -- track skip owner/repo 42,58 --reason "out of scope"
npm run quality-orchestrator -- track retry owner/repo 35
npm run quality-orchestrator -- track summary owner/repo
npm run quality-orchestrator -- track stop owner/repo --reason "maintenance"
```

零配置快启（如 `--account <id>` / `--all-accounts`）默认使用 `source.type = "curated-pool"` 固定高置信度开源池；可传 `--repos a/b,c/d` 或 `--repos-file <file>` 限定为指定仓库，传 `--reuse-repos` 允许按不同工程视角复用同仓，或显式传 `--github-search` 切回动态 GitHub 搜索。运行期命中许可、授权或安全策略拦截时，编排器将错误归类为 `repo_denied`（不误停账号）、写入全局 `repo-denylist.json`、立即清理队列中同仓待跑任务并自动替换下一仓库。

单仓深度 `track` 模式面向单个目标仓库自动维护主镜像（`<campaign>/mirror`）、Monorepo 子包画像（`repo-profile.json`）与翻页分诊队列（`issue-queue.json`，过滤真机/硬件类与非 Bug 提案、自动校验子包工具链），并为每个 Issue 创建独立克隆 worktree（容器内只挂载为 `/workspace`，不共享 mirror 引用）、固定运行目录（`<campaign>/runs/issue-<N>/`）与 `fix/issue-<N>-<slug>` 分支并行修复（默认同仓 2 并发、最多 3 个活跃 PR、单阶段 30 分钟超时）。运行期间实时更新 `tracker-state.json` 的阶段心跳（`baseline` → `turn1_repro` → `regression_check` → `turn2_fix` → `self_correction` → `submit_pr`），每轮及 `skip`/`retry`/`stop` 后自动生成可读 Markdown 战报 `<campaign>/SUMMARY.md`，并配套 `track status` / `track watch --until-done --compact` / `track queue` / `track skip` / `track retry` / `track stop` / `track summary` 全套交互子命令（通用 AI 技能位于 `skills/oss-autopilot/`）。超时记录为 `timeout_resumable` 而非 `fix_failed`，下一轮自动最高优先级带 `--retry-failed` 从原 worktree 与原会话续跑。默认走完整外部贡献闭环（fork → push → Draft PR → 巡检 CI/Review 反馈自动修复推送 → 合并后清理 worktree，传 `--auto-promote` 可在 CI 全绿后自动转 Ready）；若仓库 `CONTRIBUTING.md` 声明拒收外部 PR 或禁 AI PR，或用户传 `--no-submit-pr`，则自动降级为本地分支 + `.patch` + 诊断报告；copyleft 仓库默认拦截，仅显式传 `--allow-copyleft` 才放行。

默认启用跨轮流式调度。`tasksPerRound` 控制每轮选取和汇总的任务数，`maxRounds` 限制开出的总轮数（含活动轮，0 为不限）。`concurrency` 是单账号上限，受账号探针额度约束，`maxConcurrency` 是整个 campaign 的并发上限。下面两个账号各可运行 2 个任务，全局最多 4 个。第 1 轮中任意一个任务结束，空闲槽位就能开始第 2 轮的任务。显式设置 `roundPauseMs > 0` 会等当前轮完成并按配置间隔开下一轮。

用 `status --json` 查看 `activeRounds[].inFlightTaskIds`。空闲账号优先执行分给自己的任务，也可接手其他账号尚未启动且未指定账号的任务。指定账号、已启动任务及原会话复检都绑定原账号。停止请求会传到全部活动轮，待在途任务结束后统一收尾。

最小 `campaign.json` 示例：

```json
{
  "source": {
    "type": "github-search",
    "keywordPreset": "general",
    "perKeyword": 100
  },
  "accounts": {
    "182b": { "profile": "Chrome/Profile 2", "gatewayKeyFile": "../keys/gateway-182b.txt" },
    "a1b2": { "profile": "Chrome/Profile 3", "gatewayKeyFile": "../keys/gateway-a1b2.txt" }
  },
  "model": "pirten-longrun/gpt-6.3-astra",
  "effort": "low",
  "maxRounds": 0,
  "tasksPerRound": 4,
  "concurrency": 2,
  "maxConcurrency": 4,
  "isolation": "container",
  "autoInstallSandbox": false,
  "browserCreds": true,
  "commitChanges": true,
  "verifySession": true,
  "qualityMode": "strict",
  "maxReplacementsPerSlot": 3,
  "pauseAfterFailures": 4,
  "maxUnresolvedRetries": 12,
  "maxWorkerCrashes": 5,
  "cleanup": {
    "enabled": true,
    "idleMs": 86400000,
    "minAgeMs": 3600000,
    "maxRepos": 32,
    "keepFailed": true,
    "tempFiles": true
  }
}
```

- **质量门模式（`--quality-mode`）**：编排器默认 `strict`，也支持 `--quality-mode lenient` 及配置 `qualityMode`，并将该模式透传给每个 `task-runner` 子进程与清单。`strict` 仅远程质量接口 `applicable=true` 且 `status/verdict=pass` 算通过；`skipped` / `missing` 不算通过，`pending` / `ambiguous` / `error` 保留待核暂停/重试流程。`lenient` 不调用远程质量接口与远程账号探针、不要求浏览器 Profile，不因账号来源错配或远端待核暂停，改用本地 `ceil(基础门槛 × 1.5)`：带复核用户/有效用户 `2 → 3`、无复核 `1 → 2`、助手下限 `15 → 23`、工具调用 `1 → 2`，助手 `100` 上限不变，自定义助手下限同样乘 1.5。多账号在 `lenient` 下仍须各自提供独立的 `gatewayKeyFile`。
- **持久状态**：`campaign/orchestrator-state.json` 保存队列、门禁、账号探针、活动轮次、在途 PID、重试/替换记录和累计统计；`progress.json` 供监控读取。每轮写入 `round-<时间>-rN/{round.json,tasks.json,state.json,report.md}`，账号分片位于该轮的 `accounts/<slug-hash>/`，共享台账为 `repo-ledger.json`。轮次、汇总与报告记录 `qualityMode` / `qualityPassed`，任务状态记录 `qualityMode` / `qualityGatePassed`，`recheck` 按任务模式输出 `qualityMode` 与 `quality` 汇总；五分钟目标改为按当前模式的质量通过结果统计。重启时从活动轮次和 `inFlight` 续跑，不重复开轮；`strict` 下 `--retry-unresolved` 只在原会话复核待核远端质量。
- **门禁与恢复**：账号登录过期、429、容器未就绪、失败阈值以及 `strict` 下的远端待核和账号来源错配都会持久化为 gate。`autoInstallSandbox` 必须显式配置或传 `--auto-install-sandbox` 才授权安装隔离环境；否则保持 `sandbox_install_required` 等待。`browserCreds` 默认关闭，只有用户已明确授权读取本机浏览器登录态后才设为 `true` 或传 `--browser-creds`；也可用 token 文件。`lenient` 模式不读取浏览器 Profile、不做远程账号探针；Windows 默认隔离为 `container`，显式选择 `host` 才走宿主机可写模式。`supervise` 负责拉起异常退出的 daemon；daemon 负责等待 gate 重试、恢复活动轮次和继续下一轮。`qualityMode` 在轮次启动时固定，配置切换只影响后续轮次。`strict` 下的账号错配、远端待核重试耗尽以及失败阈值等 `requiresHuman` 门禁会把当前轮保留为活动轮并标记 `paused_*`，不会伪装成普通等待，也不计入已完成轮数；处理完外部条件后运行 `resume`（或清掉 `gates.failure` 后重新 `run`/`daemon`）会清除对应门禁，从同一轮继续并重新校验，不会因为 `maxRounds` 已包含暂停轮而误判完成。
- **多账号隔离**：`strict` 模式下 `accounts` / `accountProfiles` 强制每个账号 ID 与一个浏览器 Profile 1 对 1；`lenient` 模式不要求 Profile，也不传 `--browser-profile`、`--auth-token-file` 或 `--expected-account-source`。每个账号仍独立使用 `CODEX_HOME`、状态/清单/报告/日志与并发额度，并剥离宿主 `PIRTEN_AUTH_TOKEN*`、`PIRTEN_BROWSER_PROFILE`、`CODEX_HOME`。多账号必须为每个账号提供独立的 `gatewayKeyFile`（每个文件只放一把 Magpie 网关 key），并在 Magpie 侧把该 key 限定到唯一 provider 账号（如 `magpie gateway-key accounts <id> <provider>/<account>` 或 `magpie gateway-key issue --accounts <provider>/<account>`）；每账号的隔离 `auth.json` 只写入自己的 key，缺失、重复 key 或 `isolation: "off"` 在启动前拒绝。`strict` 下远端质量记录与插件会话 owner 都必须与预期 Profile / `accountSource` 一致；会话 owner 解析缺失或抛错时 fail-closed 为 `account_mismatch`。
- **优雅停止、续跑与锁**：`stop.request`、`PIRTEN_QUALITY_STOP_FILE`、`SIGINT`、`SIGTERM` 会传播到当前轮次的 `task-runner.stop`，停止派发新任务/补位/下一轮，等待在途任务走完完整流程后记录 `stopped_gracefully`、`startedTaskIds`、`notStartedTaskIds` 并归档停止请求；再次启动会清除旧停止状态并从活动轮次续跑。实例锁心跳或运行前校验发现锁被替换/删除时，会触发中止信号、向在途 worker 写停止文件并让本次运行以 `CAMPAIGN_LOCK_LOST` 失败退出，且绝不删除新持有者的锁；回收目录带唯一所有者标记，陈旧回收目录通过原子改名隔离，旧回收者恢复后不能覆盖新锁。`supervise` 发现同机存活 PID 或异主机心跳未过期的锁时会以 `lock_lost` 停止，不会反复拉起 daemon。
- **空闲仓库与副本回收**：每轮结束自动执行，也可手动运行 `cleanup`。只处理 `repos/` 下由 GitHub 任务台账登记的直接子目录：默认清理超过 `idleMs`（24h）的成功克隆；托管目录超过 `maxRepos`（32）时，在 `minAgeMs`（1h）保护期外淘汰最旧者；活动、排队、失败/待核现场和 task-runner 持锁仓库始终保留。暂停轮、`stopped_gracefully` 轮、`retry_wait`/未结算槽位以及替换链相关仓库无论 `keepFailed` 是否开启都保留；台账 `unresolved` / `running` / `deferred` / `paused*` 状态同样受保护。`keepFailed: false` 才允许淘汰失败仓库。`tempFiles: true` 清理 campaign 与系统临时目录中超过空闲期的原子写/索引 `.tmp` 残留，并回收空锁目录；`repo-ledger.json` 与任务状态保留审计记录，不删除。
- **共享编译缓存**随每轮收尾自动回收（`cleanup.enabled` 默认开启），也可手动执行 `cleanup`。`host` / `off` 模式清理当前用户的 Go、sccache（Rust/C/C++）、Zig 和 Node.js 编译缓存，包括其他项目共用的条目。按修改时间保护最近 `cleanup.minAgeMs`（默认 1 小时）的条目，跳过目录链接，保留 Go 模块和 Zig 依赖包。轮次重叠时，保护期从当前 campaign 最早的在途任务启动时间往前算。容器模式或在途任务缺少启动时间时，`lastCleanup.buildCachesSkipped` 记录跳过原因。`status --json` 中的 `lastCleanup.removedBuildCacheBytes` 按工具列出本次清理量，`summary.cleanedBuildCacheBytes` 记录累计字节数。

## 当前取舍

- 插件运行时只有 API key 登录；没有 OAuth、刷新令牌、额度查询、签到或浏览器登录。本地质量脚本可只读读取本机浏览器中 `free.pirten.com` 的既有 `auth_token`，不写回、不刷新、不读取其它站点凭据。
- 模型表是静态的；新增模型需要更新 `src/context.mjs` 并升版本。
- GPT 默认 212.5K 输入预算为估算值，固定指令和不可拆分的工具组可能使出站请求超过预算，上游报告上下文超限时会自动为当前请求收紧预算并零输出重试。
- Pirten 不支持原生压缩，插件侧模型摘要与本地回退摘要都保留用户任务、旧摘要、助手结论和部分工具证据；摘要与预算裁剪都有信息损失。`model` 模式会把脱敏后的指令与会话历史发送到所配置的 Magpie 模型供应商。
- 会话改写只影响发往 Pirten 的请求，不修改客户端的会话文件或服务端已保存的历史。

## 开发与验证

```bash
npm test
npm run check
npm run check:errors
npm run check:ua
npm run quality-repair
npm pack --dry-run
```

测试覆盖插件选项归一化、交接摘要模型经本机 Magpie 网关调用、显式压缩路径带工具时接管、Pirten 压缩配置拒绝、子代理压缩拒绝、外指网关回退、自引用防递归、模型摘要脱敏/检查点/回退、质量补全 Pirten 白名单、损坏状态保护、检查点折叠与旧检查点清理、重复 developer 与 `tool_search` 配对、预算压缩与旧归档丢弃、跨固定指令工具组保护、深层不透明引用清理、媒体占位、无效引用/压缩/推理错误恢复、本地交接摘要与 Unicode 安全截断、字符串压缩提示识别、无 Node `Buffer` 解码、完整 Codex 载体轮换、状态持久化、压缩与 85 轮 alias 交接轮换、85 轮工具边界交接、延后交接不原地折叠、累计 85 次请求交接、第 85 次请求预警、工具循环 85 次请求兜底、待交接状态重启恢复、100 次/100 轮/250K 重试、自定义阈值与分段工具回传、并发去重、SSE 首帧宽限、停止后续解析、零输出 EOF、读流异常、已输出后不重放，以及批量切片的注入过滤、工具配对、续写/子代理/fork 跳过、幂等与共享输出保护。`task-runner` 另覆盖仓库身份归一化与相对本地 remote、跨轮台账去重、真实双进程仓库锁与失效锁接管、原项目自动提交与树校验、失败后原任务续跑、双质量门模式及 `strict`/`lenient` 边界、远端歧义/超时与失败重试质量门、默认产物隔离和工程任务提交。`quality-orchestrator` 覆盖多轮替换与续轮、账号门禁恢复、容器显式授权、在途 PID 持久化、实例锁与过期锁回收、停止统计与累计状态、双质量门模式与宽松模式无远程探针、远端待核退避/耗尽暂停、账号错配暂停、会话 owner 校验、空闲仓库与临时副本回收。

## 许可

MIT。来源与移植说明见 [NOTICE.md](./NOTICE.md)。
