# Magpie 自动上下文压缩

Magpie 的 Provider 插件。对话历史超过设定条数时，自动压缩上下文，让长对话继续进行。

支持 OpenAI Responses、Chat Completions 和 Anthropic Messages。

## 安装

在插件目录运行：

```powershell
magpie plugin add "$PWD"
```

## 使用

1. 编辑 [`examples/options.jsonc`](examples/options.jsonc)，填入接口地址、API 密钥和模型 ID。
2. 在 PowerShell 7 或更高版本中，运行下面的命令导入配置。
3. 在 Magpie 中选择模型，例如 `responses-main/coder`。

自用配置见 [`examples/selfuse.jsonc`](examples/selfuse.jsonc)。使用时，将命令中的配置路径换成该文件。

```powershell
$options = Get-Content -Raw -Encoding utf8 examples/options.jsonc |
  ConvertFrom-Json -ErrorAction Stop |
  ConvertTo-Json -Depth 100 -Compress
magpie plugin options magpie-autocompact $options
magpie models
```

修改配置后，重新运行导入命令。

## 配置

示例默认启用 `responses-main`，其他供应商按需启用。供应商配置放在 `providers` 中；可选的顶层 `global` 对象设置所有供应商共用选项，`templates` 对象定义可复用的配置模板。provider 可通过 `templates: ["模板 ID", ...]` 按顺序引用模板。合并优先级为插件默认值 < `global` < `templates[0]` < `templates[1]` < ... < provider 自身；对象字段递归合并，数组和其他值由高优先级整项替换。`global` 和模板适合放置压缩策略、超时及传输等共用设置；密钥等敏感字段建议只配置在 provider 自身。

常用选项：

- `protocol`：接口类型，可选 `responses`、`chat`、`anthropic`。
- `baseURL`：API 根地址，支持字符串或非空字符串数组；数组用于同供应商多地址 fallback。
- `key` / `apiKey`：同义字段，支持字符串或非空字符串数组；数组用于密钥 fallback。同时填写时，规范化后的密钥列表及顺序必须一致。
- `http1Only`：设为 `true` 时强制该供应商的上游请求使用 HTTP/1.1，包括模型发现、推理、原生压缩和搜索；默认 `false`，沿用运行时的协议选择。跨供应商摘要遵循目标供应商自己的配置；此项不改变 `protocol` 指定的接口类型，也不影响公共模型目录请求。
- `rejectUnauthorized`：设为 `false` 时跳过 HTTPS 证书校验；默认 `true` 验证证书。仅用于自签名证书的开发环境，生产环境应始终验证证书。
- `icon`：可选的供应商图标 URL 或路径；省略时自动从 `baseURL/favicon.ico` 推断并缓存，失败则不设置。用于 Magpie 界面显示。
- `enableWebSocket`：设为 `true` 时向 Magpie 注册 WebSocket 传输支持；默认 `false`，仅支持 Responses 协议。实际传输协议由 Magpie 客户端和上游协商；启用此项不影响现有的 HTTP/SSE 传输。
- `enableAlphaSearch`：设为 `true` 时启用 Codex 原生的 `/alpha/search` 端点；默认 `false`，仅支持 Responses 协议。上游须实现原生接口。
- `enableSearch`：设为 `true` 时启用联网搜索支持；默认 `false`，支持 Responses 和 Anthropic Messages 协议。对于 Responses，与 `enableAlphaSearch` 效果相同；对于 Anthropic，声明搜索能力，实际搜索通过工具调用实现。
- `models`：模型列表和别名。省略时尝试从接口获取。
- `responses.enabled`：默认 `true`；设为 `false` 时跳过 Responses 原生 trigger 和 `/responses/compact` 两种压缩方法。仅适用于 Responses 协议。
- `summary.enabled`：默认 `true`；设为 `false` 时跳过摘要阶段。
- `enablePack`：默认 `true`；设为 `false` 时跳过打包阶段。压缩链按 Responses 原生压缩 → Summary → Pack 顺序尝试；所有阶段都禁用或不可用/失败时，请求以 `compaction_failed` 错误结束。
- `maxMessages`：历史超过多少条时压缩。省略或设为 `0` 时不压缩。
- `contextWindowPrompt`：可选的节约上下文提示词，默认关闭。设为 `true` 使用内置提示词，也可填写非空字符串自定义内容，其中所有 `{n}` 会替换为当前供应商的 `maxMessages`。仅在 `maxMessages > 0` 时生效。
- `compactionTargetRatio`：压缩后希望保留的消息数占 `maxMessages` 的比例，大于 `0` 且不超过 `1`，默认 `0.5`。安全边界或必须保留的内容可能使实际结果高于目标。
- `maxRetainedRatio`：可选，大于 `0` 且不超过 `1`。安全切分无法将保留项数降到 `maxMessages` 的此比例时，允许强制压缩、摘要或打包到最后一项，包括当前输入和未完成的工具调用。强制摘要与打包附加继续执行的提示；打包仍保留加密项，无法保证压到此比例。省略此项则不启用强制压缩。
- `compactionNotice`：设为 `true` 时按实际使用的压缩方式及保留消息数显示提示；默认关闭。
- `diagnostics`：设为 `true` 时记录请求结构和压缩诊断，默认关闭。日志写入该供应商的 `stateDir/diagnostics.jsonl`；默认 `stateDir` 为 `~/.local/state/magpie-autocompact/<供应商 ID>`，也可由 `XDG_STATE_HOME` 或 `stateDir` 指定。
- `timeoutMs`：单事件静默超时，默认 `120000` 毫秒（2 分钟）；限制请求到首个上游事件及流式事件之间的等待时间，不限制整个请求总时长。压缩、摘要和推理分别应用其对应 timeout；`0` 表示不限。

### 同供应商多地址与密钥 fallback

原有单字符串配置保持兼容，也可在同一 provider 中配置数组：

```json
{
  "baseURL": ["https://primary.example/v1", "https://backup.example/v1"],
  "apiKey": ["replace-with-key-1", "replace-with-key-2"],
  "models": ["your-model-id"]
}
```

- 初始顺序为 `primary + key-1` → `backup + key-1` → `primary + key-2` → `backup + key-2`。始终先耗尽当前 key 下的 URL，再切换 key。
- 每次 URL 失败，将该 URL 移到队尾；当前 key 下所有 URL 都失败，才将 key 移到队尾。成功时不轮换。例如首次在 `backup + key-2` 成功，下一次直接从这一组合开始，而不是重试原来的第一项。
- 队列按供应商隔离，模型发现、正常推理、原生压缩、摘要及原生 alpha 搜索共享该供应商的队列。跨供应商摘要使用目标供应商的队列；客户端通过本插件 HTTP fetch 转发的请求才适用，不额外实现 WebSocket 连接重试。
- 网络异常或非 2xx HTTP 响应触发 fallback；单个 HTTP 请求最多尝试去重后的 URL 数 × key 数，每个组合最多一次。全部失败时透传最后的 HTTP 错误；最后一次为网络异常时，返回现有的安全传输错误。客户端取消或请求级静默超时终止整个请求，不继续切换。
- 收到 2xx 响应后不检查正文来决定 fallback，不因 JSON 错误字段、SSE 错误事件、流中断或不完整响应而重发请求，避免重复输出。
- 队列只保存在内存中，插件重载后按配置顺序重新开始；Magpie 的模型地址及账号密钥仍使用配置第一项，不随 fallback 改写。会话和压缩缓存以整个地址/密钥池的摘要隔离，调整池配置会使用新的状态命名空间；密钥原文不写入会话状态或诊断日志。

数组中的地址和密钥应属于可互换的同一服务，能够访问相同模型、服务端响应/会话及加密上下文；不要将不同租户拼成一个池。网络断开或 5xx 并不能保证上游未执行请求，fallback 可能导致重复执行或计费，尤其要谨慎使用会产生副作用的会话管理接口。

### 响应和上下文行为

流式请求在压缩或摘要上游产生进度事件时会收到空 delta 保活；空 delta 不延长上游事件超时。连续的空文本消息会在计数和转发前移除，不占用 `maxMessages`。

正常推理响应不由插件校验完整性：HTTP fallback 耗尽后的上游错误、缺字段响应和未带终止事件的正常流结束会继续透传；无需改写会话引用或附加提示的内容保持原样。只有足以恢复会话的响应才写入会话状态；内部压缩与摘要结果仍须通过校验，避免用不完整结果替换历史。已开始读取响应正文后的真实连接异常和静默超时仍会中断请求。

例如，在供应商配置中添加：

```json
"maxMessages": 80,
"contextWindowPrompt": "当前自动压缩窗口为 {n} 条消息（工具调用和结果也计数）。超过窗口后历史会自动压缩，请减少工具调用轮次，尽量批量调用工具。"
```

提示词追加到正常推理请求的系统提示中，保留原有内容：Responses 使用 `instructions`，Chat Completions 使用 `system` 消息，Anthropic 使用 `system` 字段。注入在消息计数和压缩之后进行，不占 `maxMessages` 预算，不写入本地历史或压缩缓存，也不注入内部压缩、摘要或搜索请求；重放历史和恢复会话不会累计重复提示。

更多选项见[配置示例中的注释](examples/options.jsonc)。

压缩依次尝试原生 trigger、`/responses/compact`、`summary` 和 `pack`；非 Responses 协议只尝试后两者。

- `summary`：未指定 `summary.provider` 或引用自身时，加密历史（包括已有压缩前缀）以原生输入发送给同一供应商，不把密文塞进 JSON 文本。摘要模型仍须支持这些输入；其他供应商不能解读绑定在原供应商上的加密内容。跨供应商摘要命中加密缓存时，可使用客户端重放的原始明文历史。
- `pack`：只合并历史中相邻的明文内容；加密、签名及其他不透明项原样保留，位置不变，不跨越它们合并。跨越不透明项的工具调用批次也保持原样。支持的媒体仍作为原生内容块传递；仅靠打包不能保证减少 token，也可能无法降到消息数上限，此时明确返回压缩失败。

两者均支持复用已压缩的历史前缀；同供应商摘要和打包无需为了加密前缀重新处理原始历史。前缀缓存持久化于 `stateDir`，并按供应商、凭据、模型及相关配置隔离。

诊断日志按 JSON Lines 记录请求 ID、会话标识的哈希、输入项类型、角色、文本长度和是否为空、缓存命中的前缀长度、压缩前后项数及推理结果状态；不记录消息正文、工具参数、媒体内容、请求头或密钥。每个输入列表最多记录前 2000 项，其余数量写在 `omitted`。日志会持续追加，排查后可关闭 `diagnostics` 并按需删除该日志文件。

配置文件带有注释，请用上面的命令解析后导入。不要将真实密钥提交到版本库。

## 开发

需要 Node.js 22.13 或更高版本。

```sh
npm test
```

安装 Magpie 后，可运行集成测试：

```sh
npm run test:integration
# 仅验证同供应商多地址/密钥 fallback（真实 Magpie + Bun）
npm run test:integration -- --fallback-only
```

## LICENSE

本项目使用 MIT License，详见 [`LICENSE`](LICENSE)。

## 致谢

感谢 Magpie 项目及所有为本项目提供反馈和贡献的使用者与维护者。
