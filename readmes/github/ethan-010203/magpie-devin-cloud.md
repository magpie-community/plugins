# magpie-devin-cloud

Magpie 的 **Devin Cloud** 模型 Provider 插件：通过 Devin Cloud 的 ACP WebSocket，把 Devin Cloud 的模型接入 Magpie 网关，供 Claude Code、Claude Desktop、Codex、OpenCode、DeepSeek Harness 等由 Magpie 管理的 Agent 使用。

> 非官方社区插件，与 Devin / Cognition / Magpie 官方无隶属或背书关系。使用前请确认你有可用的 Devin 账号、组织以及足够的 Devin Cloud 余额或已关联的 ChatGPT 套餐额度。

## 特性

- **动态模型目录与真实窗口**：默认内置 21 个 Devin Cloud 模型并动态从 `session/new` 的 `configOptions` 同步最新列表；声明各模型真实上下文与输出上限（如 Claude Opus 5.6 / GPT-6.3 Astra `1M / 128K`、Gemini 4 Neon `1M / 64K`、SWE-2.1 `256K / 64K`），Claude 模型原生直通 `@ai-sdk/anthropic` `/v1/messages`，并原生支持 `/v1/messages/count_tokens` 估算与 `thinking` `signature_delta`。
- **大上下文零截断分片投递**：针对 Devin Cloud 单消息 60 KB 中间截断墙与续轮 30,000 字符上限（`-32003`），自动按 UTF-8 字节与字符双上限及段落结构边界在同一云端会话中安全分段投递，并在工具数较大时自动精简冗余说明，避免大文件读取与长上下文截断。
- **原生多模态与文档输入**：将 OpenAI / Anthropic / AI SDK 中的内联图片转为 ACP 原生 `image` 块发送，并自动提取 Anthropic `document` 文本附件块。
- **浏览器 OAuth（PKCE）与 Magpie 额度卡片**：支持一键浏览器登录（本地回调带 CSP / `no-store` / `GET` 限制），支持回退复用社区 `devin` 登录或 API Key / 环境变量，并接入 `magpie quota devin-cloud` 展示套餐窗口与余额。
- **固定槽位循环复用、空闲自动休眠与持久续接**：总云端会话槽位锁死在上限以内（默认 **6 槽位**，低于 Devin Free 10 并发上限），淘汰/结束的会话自动进入待命槽位跨对话循环复用（支持就地切换模型），避免 Devin 云端无限堆积新会话；空闲满 **5 分钟** 自动调用 `_cognition.ai/session/sleep` 休眠释放并发名额，30 分钟内续聊可在 ~3 秒内自动唤醒无缝续发 Delta；仅以 `sessionId` 与 SHA-256 哈希落盘持久化（零明文、零凭据），断线重连或 Magpie 重启后直续原上下文；遇 `-32001` 槽位满自动休眠最旧空闲会话并无感重试。
- **长对话工具协议防遗忘与高可用桥接**：每会话随机化工具调用标签防代码块自引用误触，内置宽松 JSON 容错修复与 `tool_choice: required` 漏调补救；长对话每满 **20 轮 Delta**（或检测到云端企图调自身 VM 工具 `session/request_permission`）自动补发紧凑版活跃工具清单，防止超长开发对话在云端压缩后遗忘协议；建连指数退避重试、WebSocket 心跳保活（Bun `_cognition.ai/session/heartbeat` + Node `ws.ping()`）、SSE 流式保活心跳。
- **原生优先，兼容回退**：优先探测 Devin Cloud 原生 MCP-over-ACP 能力；服务端未声明该能力时，自动使用结构化工具桥接，将工具调用转回本地 Agent 执行。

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

- 插件优先使用自己的 `devin-cloud` 登录，不存在时回退读取本机已保存的 `devin` 登录。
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

- `MAGPIE_DEVIN_CLOUD_TOKEN` / `MAGPIE_DEVIN_CLOUD_ORG_ID`：显式覆盖登录凭据与组织 ID。
- `MAGPIE_DEVIN_CLOUD_URL`：覆盖 ACP WebSocket 端点地址。
- `MAGPIE_DEVIN_CLOUD_TOOLS=0`：关闭工具调用桥接（退回纯文本模式）。
- `MAGPIE_DEVIN_CLOUD_COMPACT_TOOLS=0`：关闭大工具集描述精简。
- `MAGPIE_DEVIN_CLOUD_FILTER_SYSTEM_PROMPT=0`：关闭精确系统提示词过滤闸门。
- `MAGPIE_DEVIN_CLOUD_REUSE_SESSIONS=0`：关闭会话复用；`MAGPIE_DEVIN_CLOUD_SINGLE_SESSION=1` 强制单会话。
- `MAGPIE_DEVIN_CLOUD_RECYCLE_SLOTS=0`：关闭固定槽位跨对话循环复用（默认开启，优先复用待命/最旧空闲云端会话，不再无限新建 Devin 会话）。
- `MAGPIE_DEVIN_CLOUD_PERSIST_SESSIONS=0`：关闭会话池与待命槽位本机磁盘持久化（默认开启，仅保存 `sessionId` 与 SHA-256 哈希，不保存明文内容或 Token）；`MAGPIE_DEVIN_CLOUD_SESSION_FILE` 可自定义缓存文件路径。
- `MAGPIE_DEVIN_CLOUD_REUSE_PLAIN_WORKER=0`：关闭 0 工具单轮短请求的轻量 Worker 会话复用。
- `MAGPIE_DEVIN_CLOUD_IDLE_SLEEP_MS`：空闲自动休眠时间（默认 `300000` / 5 分钟，释放云端并发名额且 30 分钟内续聊自动唤醒；`0` 表示关闭）。
- `MAGPIE_DEVIN_CLOUD_SESSION_TTL_MS`：空闲会话映射保留时间（默认 `1800000` / 30 分钟，超期后转入待命槽位循环复用）。
- `MAGPIE_DEVIN_CLOUD_MAX_SESSIONS`：固定云端槽位总上限（默认 `6`，安全低于 Devin 10 并发上限）。
- `MAGPIE_DEVIN_CLOUD_MAX_SLOT_TURNS`：单个云端槽位累计最大复用轮次（默认 `100`，达到后自动休眠归档并换新槽位防云端历史过肥）。
- `MAGPIE_DEVIN_CLOUD_PROTOCOL_REFRESH_TURNS`：长对话每隔多少轮 Delta 自动补发一次紧凑工具协议提醒（默认 `20`，`0` 表示关闭）。
- `MAGPIE_DEVIN_CLOUD_TIMEOUT_MS`：连续无 ACP 活动看门狗超时（默认 `900000` / 15 分钟，每次事件重置，`0` 表示关闭）。
- `MAGPIE_DEVIN_CLOUD_ARCHIVE=0`：关闭临时会话自动归档（用于调试）。
- `MAGPIE_DEVIN_CLOUD_LOCALE`：覆盖发给 Devin Cloud 的 ACP `cognition.ai/locale`（默认自动跟随本机系统语言，如 `zh-CN`）。
- `MAGPIE_DEVIN_CLOUD_ESTIMATE_USAGE=0`：关闭 Token 用量估算。
- `MAGPIE_DEVIN_CLOUD_TRACE_DIR`：可选本地诊断开关，设为目录路径后会在该目录写入脱敏的 4 层请求/分片/耗时 Trace JSON（默认关闭，零开销）。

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
