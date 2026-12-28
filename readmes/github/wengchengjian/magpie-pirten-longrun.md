# Magpie Pirten 长程 LongRun

独立的 Magpie 供应商插件，用于继续被 Pirten 会话边界打断的 Responses 对话：

- `本会话累计调用已达 100 次上限`
- `当前会话已达 100 轮上限`
- `当前会话上下文已接近 250K 上限`

它不改写客户端保存的对话，只在发往 Pirten 的出站请求上做历史折叠、会话别名轮换、预算收紧、压缩兜底和零输出重试，同时清理无效历史引用并补齐推理完整性设置。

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

- 同一主会话持续复用已有别名，不再按请求次数主动轮换；只有真实触发调用、轮次或上下文边界时才换别名。
- 撞到 100 次错误时，仅在尚未向客户端输出任何内容的前提下，强制换别名并重试，最多再试 2 次。
- 同步改写 headers、`prompt_cache_key`、`client_metadata`、`metadata` 和嵌套的 `x-codex-turn-metadata`。
- 保留独立请求 ID、`installation_id` 等无关字段；轮换时移除 `x-codex-turn-state`。
- 并发请求同时撞限时复用同一个新别名，避免重复翻倍轮换。

### 100 轮对话

- 整个请求累计达到 90 个可见模型轮次时，按固定指令分段，将旧历史归档为 `user` 检查点。默认目标为最近 15 轮，遇到指令边界或交错工具调用时可能保留更多。
- 同一会话追加消息时，插件校验上次折叠或裁剪时整份脱敏输入的 SHA-256，复用匹配的归档前缀。原输入被编辑、再次达到轮数或预算上限、需要强制恢复时重新计算。上游的实际缓存命中率还取决于模型、工具、指令和缓存键等因素。
- 保留工具调用与工具结果的配对，包括 `tool_search_call` / `tool_search_output`；动态 Codex developer 上下文、重复注入的提示和 `<tools>` / `<model_catalog_change>` 通知不会阻断折叠。
- Codex Responses Lite 的 `additional_tools`（工具声明）固定在请求开头原样保留，不会进入归档；`agent_message` 作为子代理消息随历史归档，不会阻断折叠。
- 撞到 100 轮错误时，以最近 4 轮为目标强制折叠并换别名重试一次；为保持工具配对，实际可能保留略多于 4 轮。
- `system`、固定的 `developer` 和展开的旧摘要保持原位。插件会检查固定指令前后各段的轮数和预算。指令插在工具调用和结果之间时，优先保留整组。若分段折叠后仍超出轮数阈值，已完成的旧调用和结果会在各自原位转为历史记录，未完成的调用继续保留。
- 归档记录会移除 `encrypted_content`、`encrypted_function_args`、`installation_id`、`x-codex-installation-id`、`internal_chat_message_metadata_passthrough` 等不透明或内部字段，并把 `pirten_ref:v1:` 文本引用替换为占位符；旧 checkpoint 再次经过插件时也会清理，近期原生 reasoning 的有效字段保持不变。

### 250K 上下文

- 发送前按 170K 输入 token 预算估算，估算对中文和代码留出更保守的余量；超过时启用**有损预算裁剪**，把旧检查点展开后重新归档，压缩 reasoning 摘要、工具参数/输出和 `tool_search_output` 工具定义。
- 固定指令两侧的历史共用一份预算。归档时优先保留首末任务和最近的用户消息，必要时截取超长文本的首尾，并记录省略条数。原生工具调用与结果成对保留。
- 旧 reasoning 密文、内联图片/媒体和体积过大的内联文本不会继续堆在预算归档里；发往 Pirten 前所有媒体块都会替换为文本占位，避免「本站只收文本」400。
- 撞到 250K 错误时记录该会话的收紧预算，强制折叠后换别名重试，最多再试 2 次。
- 确定性恢复耗尽返回 HTTP 400 `invalid_request`。网络异常和首字前读流异常返回 503 `upstream_unavailable`。

### 上下文压缩、无效引用与推理完整性

- 请求中没有顶层或内联工具声明时，插件识别末尾的 `compaction_trigger`、`request_kind: "compaction"`、`/responses/compact` 或标准压缩提示，在本地生成交接摘要。普通指令中的摘要相关文字按常规对话处理。
- 历史回放里的 `type: "compaction"` / `compaction_summary` 会展开为纯文本用户消息（支持 `magpie1:` 摘要），`context_management` 中的 compaction 配置和 `x-codex-turn-metadata` 里的压缩标记在出站前移除。
- Codex 按实际加载的模型目录和客户端设置决定何时压缩。例如，`magpie-models.json` 列出 256,000 tokens、有效比例 95% 时，回合后阈值 `model_post_turn_compact_threshold_percent = 80` 对应约 194,560 tokens。其他自动压缩上限也可能提前触发。插件出站预算单独按 170K 估算。
- 撞到 `invalid_vault_reference` / `历史上下文引用无效` 时，清理所有历史引用后沿用原 alias 重试一次；撞到 `Incomplete reasoning settings...` 时，清理 reasoning 项后沿用原 alias 重试一次。每次错误类型最多重试一次，耗尽返回 400 `invalid_request`。
- 撞到上游敏感内容拦截（`检测到请求包含疑似真实密钥/私钥/凭据`）时，插件已在出站前完成自动脱敏；仍被拦截则在原会话启用更强脱敏重试一次，耗尽返回 400 `invalid_request`。
- 请求自动确保 `include` 包含 `reasoning.encrypted_content`，保留已有 `include` 项且不重复添加；原样保留 `reasoning` 对象及 `disabled`、`persistent` 等客户端档位。

### 主会话请求校验

- LongRun 只接收主会话编码请求。子代理、标题生成、采样、记忆整理、审查等后台请求在本地返回 400 `invalid_request`，不发起上游请求，也不写入会话状态，避免生成缺少用户输入或助手轮次的短会话。
- 主会话请求必须包含有效输入、编码指令和至少一个可用的编码工具声明（支持顶层 `tools` 与内联 `additional_tools`）。`tool_choice: "none"` 仍是合法请求，只要工具声明完整即可通过。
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

- 请求只允许发往 `https://free.pirten.com` 同源地址；跨源目标直接拒绝，不携带 API key。
- 每次尝试只读取一次 `getAuth()`，重试前再读取一次最新 API key，并覆盖为 `Authorization: Bearer …`。
- 发往上游前删除全部 `x-magpie-*` 内部头、逐跳头，以及 `Cookie`、`Origin`、`Referer`、`Sec-*`、`X-Forwarded-*` 等浏览器来源信息。
- GPT/Codex 请求使用官方 `codex_cli_rs` UA；输入 UA 合法且版本不低于 `0.178.0` 时保留，否则使用 `codex_cli_rs/0.178.0`。
- 不接受 `previous_response_id` / `conversation` 续链；插件要求完整 `input` 历史并会移除这两个字段。
- 发往 Pirten 的非文本媒体块统一替换为文本占位；`compaction` 元数据、`context_management` 压缩配置和历史压缩项会在出站前转换或清理。
- 默认开启出站自动脱敏，递归覆盖 `instructions`、消息与工具输出、`tools` / `additional_tools`、`metadata` / `client_metadata` 及各类调用参数；覆盖 PEM/PGP、JWT、常见 token、连接串、凭据赋值、认证头与私钥块，并保留 Magpie `{{...}}` 占位符、协议 ID、签名与加密字段。不会修改原请求对象，上兆请求的脱敏耗时约十几毫秒。

## 子代理

模型声明 `multiAgentVersion: "v1"`。当领队使用 `pirten-longrun/*` 时，Codex 会以纯文本下发子代理任务，不会生成 ChatGPT 密封任务。LongRun 本身只接收主会话编码请求，子代理请求会返回 400；请在 Magpie Agents 页面把子代理和后台任务使用的模型设为其他模型。

如果 Magpie 开启了单模型自动分组，Codex 实际看到的可能是 `group/auto-gpt-6-3-astra`，而不是 `pirten-longrun/gpt-6.3-astra`。旧版 Magpie 的自动分组会丢失成员的 v1 声明，把该组标成 v2；临时可执行 `magpie group auto skip pirten-longrun` 让插件模型直接暴露为 v1，根治方案是让全 V1 成员的分组继承 v1。

如果领队是 ChatGPT 模型，Codex 仍会密封子代理任务，而 Pirten 无法解密。请在 Magpie 的 Agents 页面开启 **Codex subagents on any model** 并新开线程，或把子代理模型设为 ChatGPT 账号模型；已经密封的旧线程无法恢复，只能从非 ChatGPT 领队重新派生子代理。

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

## 当前取舍

- 只有 API key 登录；没有 OAuth、刷新令牌、额度查询、签到或浏览器登录。
- 模型表是静态的；新增模型需要更新 `src/context.mjs` 并升版本。
- 上游上下文错误边界约为 250K。170K 预算是估算值，固定指令和不可拆分的工具组可能使出站请求超过预算。
- 本地压缩摘要保留用户任务、旧摘要、助手结论和部分工具证据。摘要与预算裁剪都有信息损失。
- 会话改写只影响发往 Pirten 的请求，不修改客户端的会话文件或服务端已保存的历史。

## 开发与验证

```bash
npm test
npm run check
npm run check:errors
npm run check:ua
npm pack --dry-run
```

测试覆盖检查点折叠与旧检查点清理、重复 developer 与 `tool_search` 配对、预算压缩与旧归档丢弃、跨固定指令工具组保护、深层不透明引用清理、媒体占位、无效引用/压缩/推理错误恢复、本地压缩摘要与 Unicode 安全截断、字符串压缩提示识别、无 Node `Buffer` 解码、完整 Codex 载体轮换、状态持久化、100 次/100 轮/250K 重试、并发去重、SSE 首帧宽限、停止后续解析、零输出 EOF、读流异常和已输出后不重放。

## 许可

MIT。来源与移植说明见 [NOTICE.md](./NOTICE.md)。
