# magpie-devin-cloud

Magpie 的 **Devin Cloud** 模型 Provider 插件：通过 Devin Cloud 的 ACP WebSocket，把 Devin Cloud 的模型接入 Magpie 网关，供 Claude Code、Claude Desktop、Codex、OpenCode、DeepSeek Harness 等由 Magpie 管理的 Agent 使用。

> 非官方社区插件，与 Devin / Cognition / Magpie 官方无隶属或背书关系。使用前请确认你有可用的 Devin 账号、组织以及足够的 Devin Cloud 余额或已关联的 ChatGPT 套餐额度。

## 特性

- **动态模型目录与规格窗口**：默认内置 21 个 Devin Cloud 模型并按账号+端点作用域隔离缓存从 `session/new` 的 `configOptions` 动态同步的最新列表（切换账号不互串）；按模型系列预设/推断上下文与输出上限（如 Claude Opus 5.6 / GPT-6.3 Astra `1M / 128K`、Gemini 4 Neon `1M / 64K`、SWE-2.1 `256K / 64K`；Devin ACP 服务端当前不返回数值窗口），Claude 模型原生直通 `@ai-sdk/anthropic` `/v1/messages`，原生支持 `/v1/messages/count_tokens` 估算，并按客户端请求动态透出 `thinking` / `reasoning`（`MAGPIE_DEVIN_CLOUD_THINKING=auto|always|off`）。
- **大上下文零截断分片投递**：针对 Devin Cloud 单消息 60 KB 中间截断墙与续轮 30,000 字符上限（`-32003`），自动按 UTF-8 字节与字符双上限及段落结构边界在同一云端会话中安全分段投递，并在工具数较大时自动精简冗余说明，避免大文件读取与长上下文截断。
- **原生多模态与文档输入**：将 OpenAI / Anthropic / AI SDK 中的内联图片转为 ACP 原生 `image` 块发送，并自动提取 Anthropic `document` 文本附件块（解码前即做 Base64 尺寸拦截与魔数探测，防止大载荷内存峰值）。
- **独立 `devin-cloud` OAuth（PKCE）与 Magpie 额度卡片**：支持一键浏览器登录（本地回调带 CSP / `no-store` / `GET` 限制），仅读取本插件自己的 `devin-cloud` 凭据（不回退混用社区 `devin` 旧账号，且环境变量 `MAGPIE_DEVIN_CLOUD_TOKEN` 必须与 `MAGPIE_DEVIN_CLOUD_ORG_ID` 成对提供、绝不静默拼用本地旧 `orgId`），并接入 `magpie quota devin-cloud` 展示套餐窗口与余额。
- **强隔离同对话复用、空闲自动休眠与账号级持久续接**：同一对话内全程复用云端会话并走 Delta 增量投递；新对话默认严格隔离新建会话（跨对话槽位回收 `RECYCLE_SLOTS` 与 `plain-worker` 均默认关闭，避免任何跨对话提示词级串扰；淘汰或断流失败的会话自动进入持久化清理队列，重连后自动 `sleep + archive` 防孤儿堆积）。空闲满 **5 分钟** 自动调用 `_cognition.ai/session/sleep` 休眠释放并发名额，30 分钟内续聊自动唤醒续发 Delta；按 `orgId + token + endpoint + cwd` 联合指纹隔离落盘持久化（仅存 `sessionId` 与 SHA-256 哈希，零明文、零凭据）；遇 `-32001` 仅自动休眠本插件自己创建的空闲会话，绝不误伤你在 Devin 网页/客户端手动创建的会话。
- **长对话工具协议防遗忘与高可用桥接**：系统提示词采用完整 SHA-256 变更检测（自动忽略动态 `<system-reminder>`），修改 `CLAUDE.md` 或规则立即生效；每会话随机化工具调用标签防代码块自引用误触，内置宽松 JSON 容错修复与 `tool_choice: required` 漏调补救；长对话每满 **20 轮 Delta**（或检测到云端企图调自身 VM 工具 `session/request_permission`）自动补发紧凑版活跃工具清单；支持首字节前自动重试以及**生成中 WebSocket 断流通过 `session/resume` 自动去重续传**，断网期间完成的轮次会按 ACP 历史回放恢复并过滤旧消息；服务端拒绝回放时快速失败不死等；活动看门狗无冲突长任务支持、WebSocket 心跳保活与 SSE 流取消安全保护。
- **结构化工具桥接，原生 MCP 可选**：默认使用结构化工具桥接，将工具调用转回本地 Agent 执行。设置 `MAGPIE_DEVIN_CLOUD_NATIVE_MCP=1` 后，若服务端声明支持 MCP-over-ACP，则改用原生 MCP；否则仍使用桥接。

## 安装

在 Magpie 的插件安装页粘贴以下地址并点击「安装」：

```text
github:ethan-010203/magpie-devin-cloud
```

或者在命令行执行：

```bash
magpie plugin add github:ethan-010203/magpie-devin-cloud
magpie plugin list
```

安装成功后，插件列表里会出现：

```text
devin-cloud (devin-cloud, 21 models)
```

## 登录

```bash
magpie plugin login devin-cloud
```

如果 Magpie 询问登录方式，选择 **Devin (browser)**。Magpie 会打开 Devin 授权页面，在浏览器中登录后，回调会返回本机的 Magpie；凭据只保存在你本机的 Magpie 配置中，以 `devin-cloud` 为 Provider 名保存。也可以在 Magpie 的插件界面中登录。

- 本插件仅使用自己的 `devin-cloud` 登录，不会回退读取旧版社区 `devin` 插件的凭据。
- 也可以使用 Magpie 的 API Key 登录方式，或通过环境变量 `MAGPIE_DEVIN_CLOUD_TOKEN`、`MAGPIE_DEVIN_CLOUD_ORG_ID` 提供 Session Token 和 Org ID。

## 使用

```bash
magpie claude devin-cloud/claude-opus-5.6-fast
magpie codex devin-cloud/gpt-6.3-astra
magpie quota devin-cloud
```

也可以直接在 Magpie 的界面里选择 `devin-cloud/...` 下的模型。其他由 Magpie 管理的 Agent（Claude Desktop、OpenCode、DSH 等）同样可以通过 Magpie 网关使用这些模型。

> [!NOTE]
> 使用 Claude Code / Claude Desktop 搭配 `devin-cloud` 时，请勿叠加会在 `system` 中注入越狱/角色扮演人设的网关 Hook（如 `agent-purge` 的人设模式），以免触发云端模型对用户消息中注入指令的防御机制。

## 模型

新鲜创建 Devin Cloud 会话时，模型选择器返回以下 `devin_version` 值（插件同时会动态同步服务端新增的选项）：

| Magpie 模型 | Devin Cloud `devin_version` 值 | 上下文 / 输出 |
| --- | --- | --- |
| `devin-cloud/fusion` | `devin-auto` | 200K / 64K |
| `devin-cloud/ultra` | `devin-ultra` | 200K / 64K |
| `devin-cloud/ultra-fast` | `devin-fast-ultra` | 200K / 64K |
| `devin-cloud/normal` | `devin-2-5` | 200K / 64K |
| `devin-cloud/fast` | `devin-fast-opus` | 200K / 64K |
| `devin-cloud/lite` | `devin_lite` | 200K / 64K |
| `devin-cloud/swe-2.1-low` … `max` | `devin-swe21-low` … `max` | 256K / 64K |
| `devin-cloud/swe-2.1-lightning-low` … `max` | `devin-swe21-lightning-low` … `max` | 256K / 64K |
| `devin-cloud/claude-opus-5.6` | `devin-opus-5-6` | 1M / 128K |
| `devin-cloud/claude-opus-5.6-fast` | `devin-opus-5-6-fast` | 1M / 128K |
| `devin-cloud/gpt-6.3-astra` | `devin-gpt-6-3-astra` | 1M / 128K |
| `devin-cloud/gpt-6.3-astra-persistent` | `devin-persistent-gpt-6-3-astra` | 1M / 128K |
| `devin-cloud/gemini-4-neon` | `devin-gemini-4-neon` | 1M / 64K |

也可以直接使用服务端的原始值（例如 `devin-cloud/devin-2-5`）。模型 ID 末尾的推理强度后缀（如 `-high`）会解析回对应的基础模型，服务端提供的独立推理强度模型也会原样保留。

模型选择器中的 **Use ChatGPT plan** 开关不属于 `devin_version`，它是一项账号级设置，决定支持的模型消耗已关联的 ChatGPT 套餐还是 Devin 额度。本插件遵循账号/会话的默认设置，不会切换该开关。

## 环境变量

- `MAGPIE_DEVIN_CLOUD_TOKEN` / `MAGPIE_DEVIN_CLOUD_ORG_ID`：显式覆盖登录凭据与组织 ID（设置 `MAGPIE_DEVIN_CLOUD_TOKEN` 时必须同时提供 `MAGPIE_DEVIN_CLOUD_ORG_ID`，不会静默混用本机已存账号的 `orgId`）。
- `MAGPIE_DEVIN_CLOUD_AUTH_FILE`：覆盖登录凭据文件 `plugin-auth.json` 的完整路径，优先于 `MAGPIE_CONFIG_DIR`。
- `MAGPIE_CONFIG_DIR`：覆盖 `plugin-auth.json` 所在目录（默认 `~/.config/magpie`）。
- `MAGPIE_CACHE_DIR`：覆盖缓存根目录（默认 `$XDG_CACHE_HOME` 或 `~/.cache`），会话缓存保存在其下的 `magpie/` 目录。
- `MAGPIE_DEVIN_CLOUD_URL`：覆盖 ACP WebSocket 端点地址。
- `MAGPIE_DEVIN_CLOUD_CWD`：覆盖 ACP `session/new` 与 `session/resume` 使用的绝对工作目录（默认 `"/"`，不向云端或本地缓存泄露本机真实目录路径）。
- `MAGPIE_DEVIN_CLOUD_TOOLS=0`：关闭工具调用桥接（退回纯文本模式）。
- `MAGPIE_DEVIN_CLOUD_NATIVE_MCP=1`：启用实验性的原生 MCP-over-ACP（默认关闭；目前同一轮内连续调用工具可能卡住）。
- `MAGPIE_DEVIN_CLOUD_COMPACT_TOOLS=0`：关闭大工具集描述精简。
- `MAGPIE_DEVIN_CLOUD_FILTER_SYSTEM_PROMPT=0`：关闭精确系统提示词过滤闸门。
- `MAGPIE_DEVIN_CLOUD_REUSE_SESSIONS=0`：关闭同对话会话复用；`MAGPIE_DEVIN_CLOUD_SINGLE_SESSION=1` 强制单会话。
- `MAGPIE_DEVIN_CLOUD_RECYCLE_SLOTS=1`：可选开启固定槽位跨对话循环复用（默认关闭以保证跨对话严格隔离；开启后仅提供提示词级重置，不能作为隐私隔离措施）。
- `MAGPIE_DEVIN_CLOUD_REUSE_PLAIN_WORKER=1`：可选开启 0 工具单轮短请求的轻量 Worker 会话复用（默认关闭以保证严格隔离；开启后按 `sessionHint` 与系统提示词哈希分区，同样属于提示词级重置而非隐私隔离）。
- `MAGPIE_DEVIN_CLOUD_SLEEP_EXTERNAL_SESSIONS=1`：可选允许在 `-32001` 并发超限时休眠账号下非本插件创建的运行中 Devin 会话（默认关闭，只休眠本插件自己创建的会话）。
- `MAGPIE_DEVIN_CLOUD_THINKING`：思考/推理内容透出策略，可选 `auto`（默认，仅当客户端请求显式要求 `thinking` / `reasoning` 时透出）、`always`（总是透出）或 `off`（彻底关闭）。注意：Devin Cloud ACP 不签发 Anthropic 官方加密签名，透出 Anthropic `thinking` 块时附带的 `dc:` 签名**仅供本插件内部传递与 Claude Code UI 展示**，不具备官方完整性校验语义；如需把历史消息中途切换回 Anthropic 官方 API，请设为 `off`。
- `MAGPIE_DEVIN_CLOUD_PERSIST_SESSIONS=0`：关闭会话池本机磁盘持久化（默认开启，按 `orgId + token + endpoint + cwd` 联合指纹隔离，仅保存 `sessionId` 与 SHA-256 哈希，不保存明文内容或 Token）；`MAGPIE_DEVIN_CLOUD_SESSION_FILE` 可自定义缓存文件路径。
- `MAGPIE_DEVIN_CLOUD_IDLE_SLEEP_MS`：空闲自动休眠时间（默认 `300000` / 5 分钟，释放云端并发名额且 30 分钟内续聊自动唤醒；`0` 表示关闭）。
- `MAGPIE_DEVIN_CLOUD_SESSION_TTL_MS`：空闲会话映射保留时间（默认 `1800000` / 30 分钟，超期后自动休眠归档，或在开启 `RECYCLE_SLOTS=1` 时转入待命槽位）。
- `MAGPIE_DEVIN_CLOUD_MAX_SESSIONS`：同时持有的云端会话上限（默认 `6`，安全低于 Devin 10 并发上限）。
- `MAGPIE_DEVIN_CLOUD_MAX_SLOT_TURNS`：开启槽位循环复用时，单个云端槽位累计最大复用轮次（默认 `100`）。
- `MAGPIE_DEVIN_CLOUD_PROTOCOL_REFRESH_TURNS`：长对话每隔多少轮 Delta 自动补发一次紧凑工具协议提醒（默认 `20`，`0` 表示关闭）。
- `MAGPIE_DEVIN_CLOUD_TIMEOUT_MS`：连续无 ACP 活动看门狗超时（默认 `900000` / 15 分钟，每次事件重置且无冲突固定 RPC 超时；`0` 表示彻底关闭超时）。
- `MAGPIE_DEVIN_CLOUD_ARCHIVE=0`：关闭临时会话自动归档（用于调试）。
- `MAGPIE_DEVIN_CLOUD_LOCALE`：覆盖发给 Devin Cloud 的 ACP `cognition.ai/locale`（默认自动跟随本机系统语言，如 `zh-CN`）。
- `MAGPIE_DEVIN_CLOUD_ESTIMATE_USAGE=0`：关闭 Token 用量估算。
- `MAGPIE_DEVIN_CLOUD_TRACE_DIR`：可选本地诊断开关，设为目录路径后会在该目录写入仅含结构/尺寸/耗时的脱敏 Trace JSON（默认关闭，零开销，默认不写入用户消息、回复或工具参数正文）。
- `MAGPIE_DEVIN_CLOUD_TRACE_CONTENT=1`：配合 `MAGPIE_DEVIN_CLOUD_TRACE_DIR` 使用，额外记录截断后的消息/回复/工具参数预览（仅限本地排障，注意可能包含敏感信息）。

## 隐私与安全

- 本仓库只包含插件代码和文档，**不包含任何账号、Token、Cookie、OAuth 凭据、本机路径或用户配置**。
- 登录后获得的凭据由 Magpie 保存在各自机器上；请勿将 `plugin-auth.json`、`.env` 或任何个人凭据提交到 Git。
- 启用该 Provider 后，对话内容会随请求发送给 Devin Cloud 及其模型服务；这是使用 Devin Cloud 所必需的。请不要在对话中发送你不希望交给该服务的密钥或个人敏感数据。
- 仓库的 `.gitignore` 已排除 `.env`、日志、`plugin-auth.json` 等文件。

## 环境要求

- Magpie。
- 一个可用的 Devin 账号/组织，能访问 Devin Cloud 并有足够的云端余额或已关联的 ChatGPT 额度。
- Magpie 的插件宿主运行在 Bun 上，全局 `WebSocket` 由 Bun 提供；本模块在 Node.js 22+ 下也可用于本地测试。

## 许可

[MIT](./LICENSE)

OAuth 流程参考并改编自 MIT 许可的 `@magpie-community/opencode-devin-auth`。

## 友链

- [LINUX DO](https://linux.do)：本项目认可并感谢 LINUX DO 社区。
