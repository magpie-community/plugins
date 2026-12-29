# Magpie Pirten 长程 LongRun

独立的 Magpie 供应商插件，用于继续被 Pirten 会话边界打断的 Responses 对话：

- `本会话累计调用已达 100 次上限`
- `当前会话已达 100 轮上限`
- `当前会话上下文已接近 250K 上限`

它不改写客户端保存的对话，在发往 Pirten 的出站请求上做历史折叠、会话别名轮换、预算收紧和零输出重试，同时清理无效历史引用并补齐推理完整性设置。压缩请求默认可走本地摘要；显式启用 `compactionMode: "model"` 时，会把清理后的文本检查点交给配置的 Magpie 模型生成摘要。

## 名称与协议

| 项目 | 值 |
| --- | --- |
| npm 包名 | `magpie-pirten-longrun` |
| 显示名 | `Magpie Pirten 长程 LongRun` |
| provider id | `pirten-longrun` |
| 上游基址 | `https://free.pirten.com/v1` |
| 协议 | OpenAI Responses，`@ai-sdk/openai` |
| 登录方式 | Pirten API key |

模型：

- `pirten-longrun/gpt-6.3-astra`（客户端窗口 256K，输出 128K）
- `pirten-longrun/gpt-6.2-sol`（客户端窗口 256K，输出 128K）

插件在 `config` 钩子里强制设置 `passthrough: true`，这样 Magpie 会保留 Codex 的原始 Responses 请求以及 `session-id`、`thread-id`、`x-codex-*`、`client_metadata` 等载体，插件才能完整轮换它们。

## 它如何处理会话边界与恢复

### 100 次累计调用

- 每个账号和线程独立复用会话别名。普通压缩沿用当前会话。远程质量记录缺少可靠的会话 ID，插件不会按轮数或结算时间推断 `pass` 并切换会话。
- 收到 100 次调用或 100 轮上限时，仅在尚未输出、所有工具调用均已配对且末条对话是真实用户请求时交接一次。新会话首包保留指令，将本地任务摘要和当前请求合成一条用户消息。旧助手回复和工具调用只作为摘要中的文字出现。
- 工具执行中触限时返回 400，提示用任务摘要和下一步请求开启新会话。客户端再次发送完整历史时，插件核对交接位置及摘要与请求的指纹，匹配后仅接续交接点之后的对话。无法核实时停止转发。
- 同步改写 headers、`prompt_cache_key`、`client_metadata`、`metadata` 和嵌套的 `x-codex-turn-metadata`。
- 保留独立请求 ID、`installation_id` 等无关字段；轮换时移除 `x-codex-turn-state`。
- 并发请求同时撞限时，只有交接内容一致的请求才能复用同一个新别名。

### 100 轮对话

- 整个请求累计达到 90 个可见模型轮次时，按固定指令分段，将旧历史归档为 `user` 检查点。默认目标为最近 15 轮，遇到指令边界或交错工具调用时可能保留更多。
- 同一会话追加消息时，插件校验上次折叠或裁剪时整份脱敏输入的 SHA-256，复用匹配的归档前缀。原输入被编辑、再次达到轮数或预算上限、需要强制恢复时重新计算。上游的实际缓存命中率还取决于模型、工具、指令和缓存键等因素。
- 保留工具调用与工具结果的配对，包括 `tool_search_call` / `tool_search_output`；动态 Codex developer 上下文、重复注入的提示和 `<tools>` / `<model_catalog_change>` 通知不会阻断折叠。
- Codex Responses Lite 的 `additional_tools`（工具声明）固定在请求开头原样保留，不会进入归档；`agent_message` 作为子代理消息随历史归档，不会阻断折叠。
- 折叠时优先保留最近两次真实用户提问及各自的文本回复。环境通知、压缩摘要和检查点不算作提问。
- `system`、固定的 `developer`、首次出现的 Codex `# AGENTS.md instructions` 指令消息和展开的旧摘要保持原位，在长会话折叠与预算裁剪中均不被揉进检查点。插件会检查固定指令前后各段的轮数和预算。指令插在工具调用和结果之间时，优先保留整组。若分段折叠后仍超出轮数阈值，已完成的旧调用和结果会在各自原位转为历史记录，未完成的调用继续保留。
- 归档记录会移除 `encrypted_content`、`encrypted_function_args`、`installation_id`、`x-codex-installation-id`、`internal_chat_message_metadata_passthrough` 等不透明或内部字段，并把 `pirten_ref:v1:` 文本引用替换为占位符；旧 checkpoint 再次经过插件时也会清理，近期原生 reasoning 的有效字段保持不变。

### 250K 上下文

- 发送前按 200K 输入 token 预算估算，对中文和代码留出余量。超过预算时展开旧检查点重新归档，压缩旧推理摘要、工具参数、输出和 `tool_search_output` 工具定义。最近 15 轮优先保留，必要时先摘录工具输出，再缩短超长文本回复并保留首尾。
- 固定指令两侧的历史共用一份预算。归档时优先保留首末任务和最近的用户消息，必要时截取超长文本的首尾，并记录省略条数。原生工具调用与结果成对保留。
- 旧 reasoning 密文、内联图片/媒体和体积过大的内联文本不会继续堆在预算归档里；发往 Pirten 前所有媒体块都会替换为文本占位，避免「本站只收文本」400。
- 撞到 250K 错误时记录该会话的收紧预算，在原会话中重新折叠，最多再试 2 次。
- 确定性恢复耗尽返回 HTTP 400 `invalid_request`。网络异常和首字前读流异常返回 503 `upstream_unavailable`。

### 上下文压缩、无效引用与推理完整性

- Magpie 的 unary `/responses/compact` 端点不交给插件 provider；实际链路是 Magpie 让 Codex 在普通 `/responses` 上用 `compaction_trigger` 或标准摘要提示压缩，再由插件接管。`compaction_trigger` 会被放进 `tools: []` 的摘要请求，插件在没有顶层或内联工具声明时识别这类请求；若 loader 直接收到 `/responses/compact`，也走同一处理，不转发给 Pirten。Pirten 不支持原生上下文压缩，因此默认 `compactionMode: "local"` 在本地生成确定性交接摘要；设为 `compactionMode: "model"` 时，会先清理全部压缩元数据、媒体、旧压缩项和工具声明，把历史编码成文本检查点并通过本机 Magpie 网关的普通 `POST /v1/responses` 调用配置的非 Pirten `<provider>/<model>`，再把模型文本包装成 Codex 可消费的摘要响应。路由组或 fallback 回落到本插件时只返回本地摘要，不再转发给 Pirten。上游失败、空回复、不完整响应或异常时回退本地摘要。普通指令中的摘要相关文字按常规对话处理。
- 历史回放里的 `type: "compaction"` / `compaction_summary` 会展开为纯文本用户消息（支持 `magpie1:` 摘要），`context_management` 中的 compaction 配置和 `x-codex-turn-metadata` 里的压缩标记在出站前移除。
- 客户端回传本插件刚生成的摘要时，仅在账号、会话别名和摘要正文全部匹配时补回最近的真实问答及已配对工具记录，跳过客户端已保留的尾部。每个插件实例在内存中最多保留 16 份脱敏记录，每份最多 48K 估算 token，有效期 2 小时。重启后可校验交接指纹，原始问答只能从客户端提供的历史中取得。
- Codex 按实际加载的模型目录和客户端设置决定何时压缩。例如，`magpie-models.json` 列出 256,000 tokens、有效比例 95% 时，回合后阈值 `model_post_turn_compact_threshold_percent = 80` 对应约 194,560 tokens。其他自动压缩上限也可能提前触发。插件出站预算单独按 200K 估算。
- 撞到 `invalid_vault_reference` / `历史上下文引用无效` 时，清理所有历史引用后沿用原 alias 重试一次；撞到 `Incomplete reasoning settings...` 时，清理 reasoning 项后沿用原 alias 重试一次。每次错误类型最多重试一次，耗尽返回 400 `invalid_request`。
- 上游拦截敏感内容时，插件在原会话先加强脱敏，仍被拦截时再省略旧工具输出（含检查点内的输出）。每步只在正文有变化时重试一次。多次提问时保留最近一次提问后的工具结果，单次长任务保留最后一组工具结果，调用与结果的配对关系始终保留。
- 恢复成功后，插件用会话别名和历史指纹校验后续请求，只对匹配的前缀复用处理方式。恢复记录在内存中最多保留 16 条，有效期 2 小时。仍失败时返回 400 `invalid_request`，列出至多 5 个本地命中的字段、规则和长度。上游实际命中原因需另行核实。可在 Magpie 切换模型继续，插件选项 `redactSecrets: false` 仅关闭本地内置文本规则。
- 请求自动确保 `include` 包含 `reasoning.encrypted_content`，保留已有 `include` 项且不重复添加；原样保留 `reasoning` 对象及 `disabled`、`persistent` 等客户端档位。

### 编码请求校验

- 主会话、编码子代理和 Codex 自动审批 Guardian 都必须提供有效输入、编码指令和至少一个可用的编码工具声明（支持顶层 `tools` 与内联 `additional_tools`）。`tool_choice: "none"` 仍是合法请求，只要工具声明完整即可通过。
- Guardian 会按独立编码子代理放行并隔离自身线程别名；它不会写入主会话别名，也不会触发静默补轮次。其结构化输出约束 `text.format` 原样交给上游，是否执行由上游模型决定。
- 标题生成、采样、记忆整理、普通审查等后台任务即使带有子代理标记，也会在本地返回 400 `invalid_request`，跳过上游调用和会话状态写入。请在 Magpie 的 Agents 页面为这些任务选择其他模型。
- 工具调用与工具结果必须按 ID 和类型一一配对。缺少结果、重复调用 ID 或结果类型不匹配时在本地返回 400，待客户端补齐后再在原会话重试。

### 流式响应

- 成功 SSE 只预读开头直到出现第一段非空正文、推理或工具调用，然后边读边转发，不等待 EOF，不预读完整回复；空的 `output_item.added` / `content_part.added` 前置帧不会被视为已输出。
- 看到 `response.created` / `response.in_progress` 后最多再等 100ms；超过宽限或初始 1 秒仍无输出就转为正常流式转发，之后才出现的错误不再重试。
- 首次有效输出或错误后立即停止扫描，后续分块只做原始字节透传，不再逐帧解码、解析 JSON 或拼接字符串。
- 仅在还没有产生任何输出时识别 JSON 或 SSE 中的三类限制错误并重试。
- 非流式响应只在允许的错误状态码下识别结构化 `error.message`，不会因为普通错误正文回显限制字样而误重试；传输异常只返回固定 503 文案，不回显底层错误内容。
- 成功状态的 SSE 在首字前异常结束时返回 503。空的 429 和 5xx 流保留上游状态码及 `Retry-After`。
- 一旦已经输出正文、推理或工具调用，后续即使收到限制错误也原样透传，绝不重放。
- 重试前取消旧响应流；包装后的 SSE 会移除失效的 `content-length`、`content-encoding` 与 `transfer-encoding`。

## 出站请求约束

- 普通 provider 请求只允许发往 `https://free.pirten.com` 同源地址；跨源目标直接拒绝，不携带 Pirten API key。只有显式启用 `compactionMode: "model"` 的摘要子请求会发往本机回环 `MAGPIE_ADDR` 网关；非回环地址会被拒绝并回退本地摘要。
- 每次尝试只读取一次 `getAuth()`，重试前再读取一次最新 API key，并覆盖为 `Authorization: Bearer …`。
- 发往上游前删除全部 `x-magpie-*` 内部头、逐跳头，以及 `Cookie`、`Origin`、`Referer`、`Sec-*`、`X-Forwarded-*` 等浏览器来源信息。
- GPT/Codex 请求使用官方 `codex_cli_rs` UA；输入 UA 合法且版本不低于 `0.178.0` 时保留，否则使用 `codex_cli_rs/0.178.0`。
- 不接受 `previous_response_id` / `conversation` 续链；插件要求完整 `input` 历史并会移除这两个字段。
- 发往 Pirten 的非文本媒体块统一替换为文本占位；`compaction` 元数据、`context_management` 压缩配置和历史压缩项会在出站前转换或清理。
- 默认开启出站自动脱敏，递归覆盖 `instructions`、消息与工具输出、`tools` / `additional_tools`、`metadata` / `client_metadata` 及各类调用参数；覆盖 PEM/PGP、JWT、常见 token、连接串、凭据赋值、认证头与私钥块，并保留 Magpie `{{...}}` 占位符、协议 ID、签名与加密字段。不会修改原请求对象，上兆请求的脱敏耗时约十几毫秒。

## 子代理

模型声明 `multiAgentVersion: "v1"`。当领队使用 `pirten-longrun/*` 时，Codex 会以纯文本下发子代理任务。编码子代理可以沿用领队的 LongRun 模型。

LongRun 识别 `collab_spawn`、`thread_spawn`、`agent_job` 和 `subagent`。同一根会话下，优先用 `x-magpie-subagent` 区分子线程，其次用 Codex 的线程 ID。缺少独立线程 ID 时，用模型和首条用户输入生成摘要，相同模型和相同开头的任务可能共用别名。

如果 Magpie 开启了单模型自动分组，Codex 实际看到的可能是 `group/auto-gpt-6-3-astra`，而不是 `pirten-longrun/gpt-6.3-astra`。旧版 Magpie 的自动分组会丢失成员的 v1 声明，把该组标成 v2；临时可执行 `magpie group auto skip pirten-longrun` 让插件模型直接暴露为 v1，根治方案是让全 V1 成员的分组继承 v1。

如果领队是 ChatGPT 模型，Codex 仍会密封子代理任务，而 Pirten 无法解密。请在 Magpie 的 Agents 页面开启 **Codex subagents on any model** 并新开线程，或把子代理模型设为 ChatGPT 账号模型；已经密封的旧线程无法恢复，只能从非 ChatGPT 领队重新派生子代理。

### Codex 自动审批 Guardian

Codex 的 `approval_policy = "on-request"` 与 `approvals_reviewer = "auto_review"` 会通过内部 Guardian 会话发起结构化只读审查。LongRun 要求 `thread_source` 或 `turn_trigger` 为 `guardian_review`，或存在 `x-codex-guardian: reviewer`。具备审批标记时可同时携带 `x-openai-subagent` 或 `subagent_kind` 为 `guardian` / `guardian_review`、`request_kind` 为 `guardian_review` / `auto_review`。普通 `request_kind: review` 仍会触发拦截。

排查审批时，可为插件运行进程设置 `NODE_DEBUG=pirten-longrun`。来源日志只记录已知字段、枚举和分类结果，未知值显示为 `other`。

如果希望把自动审批与主模型隔离，可在 Magpie 的 Agents 页面把自动审查模型设为非 Pirten 模型（例如 `auto/deepseek-v4.1-flash`），或把 `approvals_reviewer` 改为 `"user"` 退回人工审批。`config.toml` 的 `review_model` 只影响 `/review`，不控制 Guardian 自动审批；Codex 也不会因为 Guardian 收到 400/404 或 5xx/429 就自动切换到另一个模型，插件无法代为完成跨模型回退。

## 状态目录

插件不写 Magpie 自己的配置或缓存目录。默认状态位置：

- Windows：`%LOCALAPPDATA%\magpie-pirten-longrun\sessions.json`
- 其他平台：`$XDG_STATE_HOME/magpie-pirten-longrun/sessions.json`，未设置时为 `~/.local/state/magpie-pirten-longrun/sessions.json`

可用环境变量覆盖：

```bash
MAGPIE_PIRTEN_LONGRUN_DIR=/path/to/private/state
```

每个插件实例仅在内存中缓存最近写入的 16 份脱敏归档前缀及其校验信息。磁盘状态文件只保存以下内容。

- 原始会话身份的 SHA-256
- 随机 UUID 别名
- 使用次数与更新时间
- 发生交接后保存对话中的交接位置、摘要和请求的联合指纹，以及交接后最近一次压缩摘要的指纹

不会保存 API key、请求正文或原始 session ID。状态目录使用 `0700`、状态文件使用 `0600`，拒绝符号链接或非普通文件；写入使用短期锁文件与原子替换，最多 1024 个会话、24 小时过期。如果现有文件损坏，插件会在内存中继续工作但不会覆盖它。

## 安装与使用

本地开发目录可直接加载：

```bash
cd magpie-pirten-longrun
magpie plugin add ./
```

发布到 npm 后：

```bash
magpie plugin add magpie-pirten-longrun
```

安装后在插件页面给 `Magpie Pirten 长程 LongRun` 添加 Pirten API key，然后选择 `pirten-longrun/gpt-6.3-astra` 或 `pirten-longrun/gpt-6.2-sol`。

本插件使用独立 provider id `pirten-longrun`，不会覆盖已有的 `pirten` / `pirten-2` 配置，也不会自动迁移它们。

## 插件参数

Magpie 会把 `plugins.json` 中本插件条目的 `options` 作为插件函数第二个参数传入；`package.json` 的 `magpie.options` 只是 Options 编辑框的示例，运行时未保存时仍由插件代码合并默认值。可在 Magpie 的 **插件 → 已安装 → Options** 中编辑 JSON，或执行：

```bash
magpie plugin options magpie-pirten-longrun '{"compactionMode":"model","compactionModel":"openkodo/deepseek-v4.1-flash-1214","compactionEffort":"low","qualityRepairModel":"pirten-longrun/gpt-6.3-astra"}'
magpie plugin options magpie-pirten-longrun off
```

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `compactionMode` | `"local"` | `"local"` 使用原本地摘要，不对外发送会话内容；`"model"` 用配置模型生成摘要 |
| `compactionModel` | `"openkodo/deepseek-v4.1-flash-1214"` | 非 Pirten 的任意 Magpie `<provider>/<model>`（OpenKodo、Capy、路由组等）；仅 `model` 模式生效 |
| `compactionEffort` | `""` | 可选的摘要模型推理档位；空字符串时不发送 `reasoning` |
| `compactionPrompt` | Codex 标准压缩提示 | 摘要请求末尾的用户提示，可替换为自定义交接要求 |
| `maxInputTokens` | `200000` | 普通请求与摘要请求共用的出站输入预算（正整数） |
| `qualityRepairModel` | `"pirten-longrun/gpt-6.3-astra"` | 质量补全使用的 Pirten 模型；只接受 Pirten 自有模型 |
| `qualityRepairEffort` | `"low"` | 质量补全推理档位，需被所选模型支持 |
| `qualityRepairPrompt` | 默认池首条短提示 | 单条自定义质量补全提示（未设置 `qualityRepairPrompts` 且修改该项时优先使用） |
| `qualityRepairPrompts` | 6 条内置只读短提示 | 质量补全随机抽取的只读短任务指令池 |
| `qualityRepairPromptPrefix` | `"[quality-repair]"` | 追加到追问指令开头的固定前缀，便于 grep 检索；设为 `""` 可关闭 |
| `qualityRepairTimeoutMs` | `120000` | 单次 `codex exec resume` 或后台静默补轮次超时 |
| `silentFollowupMode` | `"off"` | 空闲静默补第 2 轮开关：`"off"` 关闭、`"subagent"` 仅对编码子代理与 T3 Code 子线程生效、`"all"` 对全部单轮长会话生效 |
| `silentFollowupIdleMs` | `45000` | 子代理产出最终纯文本回复后的空闲等待毫秒数（10~600000）；期间若收到同会话新请求则自动取消 |
| `silentFollowupMinAssistants` | `14` | 触发静默补轮次前（含刚完成的最终回复）所需的最少助手轮数（1~98，默认 14 使补轮次后 ≥ 15 轮且 ≤ 99 轮） |

开启 `silentFollowupMode`（如 `"subagent"`）后，插件在返回原始回复给客户端时零阻塞、零修改；仅当会话产出完整纯文本收尾（无工具调用、未截断）、真实用户轮数仍为 1、助手轮数达到阈值且空闲满 `silentFollowupIdleMs` 后，才按 FIFO 串行排队并复用原 `alias`、`tool_choice: "none"` 静默补发 1 条随机只读复核提示（从 `qualityRepairPrompts` 抽取、不写回客户端会话，出站同样走脱敏，每会话最多触发 1 次，且前台有在飞请求时自动顺延）。同时内置**按账号（`keyHash`）隔离的错误码冷却与熔断保护**：前台或静默请求任一端收到 `429` 时按 `max(Retry-After, 60s)` 指数退避（连续 2 次清空该账号待发队列），收到 `401`/`403` 或连续 2 次 `5xx`/网络异常时立即熔断并清空待发队列，直到该账号后续出现正常 `200 OK` 才恢复，绝不往报错接口上盲发。

`compactionModel` 可以是任意非 Pirten 的 Magpie `<provider>/<model>`，直接配置 `pirten-longrun`、`pirten` 或 `pirten-2` 会在加载时报错。摘要请求通过本机回环 `MAGPIE_ADDR` 指向的 Magpie 网关调用，回环请求的本地网关密钥由 Magpie 插件宿主自动补齐。若被路由组或 fallback 再次送回本插件，内部标记会让它直接返回本地摘要，不再触发一次压缩，也不会把摘要请求发给 Pirten。

`qualityRepairModel` 与压缩模型是两个独立参数，只允许 Pirten 自有 provider（`pirten-longrun`、`pirten`、`pirten-2`）和插件已知模型（`gpt-6.3-astra`、`gpt-6.2-sol`）。`openkodo/*`、`capy/*` 或其他未知模型用于质量补全时会在插件加载或脚本解析参数时直接报错；用于压缩则允许。

Pirten 不支持原生压缩接口。`compactionMode: "model"` 不调用 `/responses/compact`，也不会发送 `context_management`、`request_kind: "compaction"`、`additional_tools` 或旧压缩元数据；历史会打包为纯文本检查点，因此所配置的 provider/model 不依赖工具定义。模型摘要失败、返回空内容或 `status` 不是 `completed` 时仍返回本地确定性摘要，避免会话被一次上游故障卡死。默认 `local` 是为了避免在用户未显式配置前把会话历史发给其他 provider。

## 质量补轮次脚本

`scripts/quality-repair.mjs` 用于把 Pirten 质量页里 `few_user_turns` 的失败会话补到至少一条新的真实用户轮次。脚本默认干跑，只有 `--apply` 才会调用 Codex CLI：

```bash
npm run quality-repair
npm run quality-repair -- --scan-local --since-hours 24
npm run quality-repair -- --scan-local --since-hours 24 --apply --limit 1
npm run quality-repair -- --scan-local --any-model --client resumable
npm run quality-repair -- --scan-local --any-model --client opencode --opencode-model-prefix magpie
npm run quality-repair -- --direct --session 01a2bbd6-1da6-7d73-b79a-e13b64a12ae5
npm run quality-repair -- --direct --session 01a2bbd6-1da6-7d73-b79a-e13b64a12ae5 --apply
npm run quality-repair -- --apply --limit 1
npm run quality-repair -- --provider pirten --model gpt-6.3-astra --effort medium --apply
npm run quality-repair -- --plugin-options-file /path/to/magpie/plugins.json --apply
npm run quality-repair -- --session 01a2bbd6-1da6-7d73-b79a-e13b64a12ae5 --recorded-at 2026-12-28T09:13:55Z --apply
```

- **多 Agent 兼容（13 类客户端）**：通过共享适配层 `src/agent-sessions.mjs` 支持扫描 `codex`、`claude`、`opencode`（SQLite v1 + v2）、`pi`、`dsh`（多帧 `.jsonl.zstd` v0/v3/v4）、`zcode`（`~/.zcode/cli/db/db.sqlite`）、`qoder-cn`、`qoder`、`qoderwork`、`qwenwork`、`workbuddy`、`antigravity`、`gemini`。`--client` 支持 `all`、`resumable`（仅可续跑 CLI：`codex`/`claude`/`opencode`/`pi`）或逗号分隔列表，并支持 `--codex-home` / `--claude-home` / `--opencode-db` / `--pi-home` / `--dsh-home` / `--zcode-db` / `--qoder-cn-home` / `--qoder-home` / `--qoderwork-home` / `--qwenwork-home` / `--workbuddy-home` / `--antigravity-home` / `--gemini-home` 覆盖路径。只读客户端在 `--apply` 前会安全标记 `skipped (read-only)`，引导使用 `quality-slices.mjs` 导出切片。
- **事前本地精准模式（推荐，零模糊匹配）**：`--scan-local` 不访问质量接口也不需要令牌，默认扫描全部已启用客户端中使用过 Pirten 模型的 `user` 主会话（自动排除子代理、`isSidechain`、`guardian_review`、续写页与分叉会话）。脚本会按每轮生效模型逐段统计 `pirtenUsers` / `pirtenAssistants`——**即使会话中途切换到了其他模型（例如先用 Pirten 跑 1 轮用户 + 20 轮助手，后续切去 OpenKodo/DeepSeek 发第 2 轮）也能精准检出并标出 `switched=yes`**。按最近活跃时间列出风险会话（支持 `--since-hours <H>`、`--min-assistants <N>`、`--max-assistants <N>`、`--min-users <N>`、`--max-users <N>`），并在 `--apply` 时按来源自动调用 `codex exec resume`、`claude -p --resume`、`opencode run --session`（支持 `--opencode-model-prefix` 如 `magpie`）或 `pi -p --session` 补只读追问。
- **跨模型历史候选扫描（`--any-model`）**：配合 `--scan-local --any-model` 可放开历史模型限制，在多 Agent 历史会话中筛选默认 `1..8` 轮有意义用户、`15..99` 轮助手（确保追加 1 轮后仍 ≤100 轮）的高质量候选会话；搭配 `--client resumable` 即可聚焦所有支持原生 CLI 续跑的候选池。
- **单会话直连模式**：`--direct --session <uuid>` 脱离质量接口直接指定任意单个本地会话，干跑核对轮次/模型/`cwd`/首句后加 `--apply` 即可单独补 1 轮随机只读追问（仍执行活跃/封禁/上下文预算/幂等锁校验）。
- **质量接口事后模式**：`recorded_at` 与 rollout 的 `task_complete` 时间对齐（±1 秒精确匹配，兜底时间窗默认收紧到 3 分钟，传 `--exact-only` 可完全禁用兜底）；自动匹配阶段强制只考虑 `turn_context.model` 含 Pirten 模型的本地主会话，排除子代理、`guardian_review`、续写页和分叉会话；无法唯一匹配时只报告 `unmatched`/`ambiguous`，不会猜测。
- 干跑输出会直接展示每条命中的匹配方式（`task_complete` / `window_fallback` 及毫秒误差）、`model`、`cwd` 与首条用户消息摘要，便于 `--apply` 前逐条核对。
- 自动匹配不唯一或需人工指定时，用 `--session <uuid> --recorded-at <ISO>` 明确指出哪条质量记录对应哪个会话。
- 每条会话只追加一条短只读追问，默认从内置 6 条不同审查视角（风险验证、边界条件、回退影响、未证实假设、验收标准、并发/异常隐患）的只读短提示中**随机抽取**，并自动加上便于 grep 的前缀 `[quality-repair]`（如 `[quality-repair] 请基于刚才的结论...`；已有相同前缀时不重复拼接）。默认使用 `pirten-longrun/gpt-6.3-astra`、`--effort low` 和 120 秒超时。`--provider`、`--model`、`--effort`、`--prompt`（可重复传入组成随机池）、`--prompt-prefix`（传 `""` 可关闭前缀）、`--timeout-ms` 和环境变量 `QUALITY_REPAIR_PROVIDER/MODEL/EFFORT/PROMPT/PROMPT_PREFIX` 均可覆盖；模型与 provider 仍只允许 Pirten 自有项，例如 `pirten/gpt-6.3-astra`、`pirten-2/gpt-6.2-sol`。
- 模型优先级为 CLI > 环境变量 > Magpie 插件 Options > 内置默认值。脚本默认通过 `magpie data` 找到当前 Magpie 数据目录并读取 `plugins.json` 里本插件的 `options`；也可用 `--plugin-options-file` 或 `MAGPIE_PLUGINS_FILE` 显式指定选项 JSON 或 `plugins.json`。
- 状态文件按质量记录复合键防止重复执行；运行中的锁、失败原因和已补会话都会落盘。
- 令牌只从 `PIRTEN_AUTH_TOKEN` 或 `--auth-token-file` 读取；登录态过期时直接提示重新登录，不扫描或试发浏览器里的其他站点 JWT。
- 自动跳过仍在运行、残留未配对工具调用（防止 `Missing tool result`）、上下文估算超过 `--max-input-tokens`、被策略拦截以及已补过用户轮次的会话。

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

- 质量门槛默认严格按 Pirten 口径：每个切片至少 `2` 条有意义且有回复的真实用户消息（默认排除「继续/ok/行/可以/谢谢/你好/yes/?/...」等低信息确认词或纯符号；可用 `--allow-trivial-users` 显式放开），助手消息数在 `15..100`，且默认至少包含 `1` 次配对编码工具调用（`--min-tool-calls`，传 `0` 可放开纯聊天切片）；`--min-users`、`--min-assistants`、`--max-assistants` 可调整，但用户数不会低于 2。
- 只在真实用户边界切片，并采用动态规划（DP）在互不重叠前提下最大化高质量切片数；同一任务内的正常插话引导（无 `turn_aborted`、无新 `task_started` 中断、最终完整收尾且工具配对无缺口）会被识别为连续多轮，而不把工具调用、`reasoning`、`agent_message`、`item_completed` 或 `# AGENTS.md` / `<environment_context>` / `<turn_aborted>` / `<skill>` / 协作通知算作轮次；前向终结扫描避免吞入后续 `/handoff` 技能轮次；附件包装会提取 `## My request:` 后的真实请求，纯 handoff/路径注入默认排除。
- 严格拦截「助手回复截断」：切片末尾必须以完整助手消息 + `task_complete` 收尾，排除工具输出后空 `task_complete` 断流、Codex `status=incomplete`、多 Agent `stop_reason=max_tokens`/`finish=length` 硬截断、无回复用户轮次、崩溃重开任务及含 `turn_aborted` 的范围。
- 非 `user` 线程、子代理、fork、带 `history_base` 的续写页、含坏 JSON 行或任何普通工具调用/输出未配对（含 `spawn_agent`）的范围默认跳过并在 manifest 记录原因；仅内建 `web_search_call` 按其协议允许没有普通 output，不会补造第二条用户消息。
- 每个切片保留原事件顺序、实际位置的 `session_meta`、范围内全部工具调用/输出与 `task_complete`，manifest 记录源文件相对路径、SHA-256、物理行号、ordinal、用户/有意义用户/助手与工具计数、插话与压缩次数、末轮阶段、时间范围、输出 SHA-256。
- 输出目录包含 `manifest.json` 和 `slices/<slice-id>.jsonl`；`--apply` 写入后自动执行落盘一致性校验，也可随时运行 `--verify` 独立审计（校验 SHA-256、JSON 合法性、首尾完整性、工具配对、门槛与无重叠）；切片文件含原始对话内容，默认写到 `~/.codex/quality-slices`（位于 Codex 数据目录内，不在仓库或源 sessions/archived_sessions 中）。源 rollout 不会被修改，重复 `--apply` 结果幂等；`--session` / `--limit` 不会覆盖已有其它切片的输出目录，需使用新的 `--out`。
- 复制/切分 rollout 只生成可审计数据，不会自动在 Pirten 质量页新增真实会话记录；要让切片计入质量，仍需对切片执行真实 Codex/Pirten 调用。

## 本地多仓库批量任务执行器

`scripts/task-runner.mjs` 用于按用户手写的任务清单（`tasks.json`）在自有本地仓库中原地批量执行 `codex exec` 开发、重构、补测任务；默认干跑，传入 `--apply` 才会真正执行：

```bash
# 方式 1：手写/生成任务清单
npm run task-runner -- --init-sample tasks.json
npm run task-runner -- --tasks tasks.json
npm run task-runner -- --tasks tasks.json --apply --concurrency 2
npm run task-runner -- --tasks tasks.json --apply --retry-failed

# 方式 2：自动扫描本机自有项目根目录（无需手写 tasks.json）
npm run task-runner -- --scan-repos D:\workspace --preset audit --exclude crawler --out tasks.json
npm run task-runner -- --scan-repos D:\workspace --preset tests --clean-only --apply --concurrency 2
```

- **自动发现与预设生成（`--scan-repos`）**：自动扫描本地目录下的 git 仓库，探测技术栈与测试命令（`npm`/`pnpm`/`bun test`、`cargo test`、`go test ./...`、`pytest`），内置 `audit`（只读审查）、`tests`（补齐单元测试）、`hygiene`（警告/异常修复）三套双阶段维护预设，支持 `--exclude`、`--clean-only`、`--max-depth`、`--limit` 与 `--out` 导出清单。
- **同仓互斥、跨仓并行**：支持 `--concurrency 1..8`，不同 `cwd` 仓库可并行执行，同一 `cwd` 仓库自动加锁串行，避免互相改乱工作区。
- **独立会话 + 可选双阶段复核与验收**：每个任务从全新 `codex exec` 启动；若用户在任务项里显式填写 `followUpPrompt`，第 1 轮成功后会按捕获的 `sessionId` 执行 `codex exec resume` 完成复核；若填写 `verifyCmd`（如 `npm test`），会在任务后自动验收。
- **断点续跑与错误保护**：每步原子写入 `.task-runner-state.json` 并生成带 `codex resume <id>` 与 `git diff --stat` 的 `task-runner-report.md`；撞 `429`/限流全局指数退避重试，撞 `401`/`403` 立即停止后续任务。

## 当前取舍

- 只有 API key 登录；没有 OAuth、刷新令牌、额度查询、签到或浏览器登录。
- 模型表是静态的；新增模型需要更新 `src/context.mjs` 并升版本。
- 上游上下文错误边界约为 250K。200K 预算是保守估算值，固定指令和不可拆分的工具组可能使出站请求超过预算，撞到 250K 时会自动按会话收紧预算并零输出重试。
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

测试覆盖插件选项归一化、压缩模型经本机 Magpie 网关调用、显式压缩路径带工具时接管、Pirten 压缩配置拒绝、子代理压缩拒绝、外指网关回退、自引用防递归、模型摘要脱敏/检查点/回退、质量补全 Pirten 白名单、损坏状态保护、检查点折叠与旧检查点清理、重复 developer 与 `tool_search` 配对、预算压缩与旧归档丢弃、跨固定指令工具组保护、深层不透明引用清理、媒体占位、无效引用/压缩/推理错误恢复、本地压缩摘要与 Unicode 安全截断、字符串压缩提示识别、无 Node `Buffer` 解码、完整 Codex 载体轮换、状态持久化、100 次/100 轮/250K 重试、并发去重、SSE 首帧宽限、停止后续解析、零输出 EOF、读流异常、已输出后不重放，以及批量切片的注入过滤、工具配对、续写/子代理/fork 跳过、幂等与共享输出保护。

## 许可

MIT。来源与移植说明见 [NOTICE.md](./NOTICE.md)。
