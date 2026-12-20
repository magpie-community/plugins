# magpie-google-ai-ultra-pi

把 Google AI Ultra 计划的四个 Gemini 模型接进 [magpie](https://github.com/yetone/magpie)（或 OpenCode），**全部经本机真实的 Pi CLI**：登录、令牌续期和每一次模型请求都由 `pi` 自己完成。插件进程不保存、不读取 Pi 的凭据，也不带任何 OAuth 客户端。唯一由插件代码发给 Google 的请求是[剩余额度查询](#剩余额度)，它在 Pi 进程内进行，可以关闭。

调用方 agent（Claude Code、Codex、OpenCode、Pi……）像用别的提供方一样用 `google-ai-ultra/<模型>`；模型要调工具时，插件把调用经回环 HTTP 转回发起请求的 agent 执行，结果回来后 Pi 的工具循环原生续写（thought signature 留在 Pi 的上下文里）。

## 用法

```sh
magpie plugin add <本目录>
magpie plugin login google-ai-ultra      # 或在 magpie 界面里点登录
magpie provider test google-ai-ultra
```

- 模型：`gemini-4-hydrogen`、`gemini-4-neon`、`gemini-4-carbon`、`gemini-3.5-flash-lite`（上下文 1048576，输出 65536）。思考等级跟随请求的 reasoning effort。
- 登录：在 magpie 里直接完成 Google 授权，见[登录](#登录)。Google 每 7 天要求重新登录一次。
- 协议：只提供 Chat Completions（`@ai-sdk/openai-compatible`），流式与非流式都支持；工具调用、并行工具调用、`reasoning_content`、usage 都有。`max_tokens`、`temperature`、`top_p` 会转成 Google 的生成参数；`tool_choice`、`n > 1` 不支持。

## 登录

1. 在 magpie 的「供应商」里点 Google AI Ultra；已经添加过的，打开它点「重新登录」
2. 在打开的 Google 页面用持有 Ultra 的账号授权
3. 浏览器和 magpie 在同一台机器时，到这里就自动完成。magpie 在服务器或 Docker 里时，浏览器会停在一个打不开的 `127.0.0.1` 页面（正常），把地址栏里的完整地址粘贴到登录框的「回调 URL」，点「完成登录」

- 登录由真实的 Pi 完成：插件在后台的伪终端里运行 `pi auth login google-ai-ultra --no-browser`，把它给出的授权链接交给 magpie。授权码直接送到 Pi 的本机回调端口，换令牌和保存凭据都在 Pi 进程里。
- 每次点登录都会重新走 Google 授权，可以提前续期或换账号。完成前取消或失败，原来的登录不受影响。一次登录最多等 10 分钟。
- 回调地址包含一次性授权码，只粘贴到当前的登录框。
- 伪终端需要 Bun，magpie 的插件宿主自带。宿主开不了伪终端时，在那台机器的终端执行 `pi auth login google-ai-ultra --no-browser`，再到 magpie 里点登录，会沿用 Pi 的登录。
- magpie 所在的机器要能访问 Google。如有需要，可给 magpie 宿主设置 `HTTPS_PROXY`，或在插件选项中设置 `proxy`。

## 怎么工作

一个会话 = 一个 `pi --mode rpc` 子进程（不加载用户扩展、技能、MCP、上下文文件，不保存会话）。插件给 pi 一份桥接扩展 `pi-bridge-extension.ts`，它用调用方的系统提示词整体替换 Pi 的默认提示词、把调用方的工具原样注册成 Pi 的自定义工具；工具执行时经 `127.0.0.1` 上的回环服务交回调用方。

- 同一模型按历史前缀续写，比较用户消息、图片内容、工具调用及结果 ID。同前缀优先选择回复正文也匹配的分支。工具定义改变或扩大、模型切换、历史不匹配时会新建进程，旧历史以文本形式传入。
- 如果请求带有 `user`、`session_id` 或 `conversation_id`，这些值也必须匹配。它们由调用方提供，不能用作身份验证。此插件面向单用户环境，多个不互信的用户请分开运行。
- 失败映射：登录失效 → 401 并标记需要重新登录；每分钟限速 → 429（带 `Retry-After`）；额度用尽 → 429；模型不在计划内 → 404；资格不符 → 402。Pi 自己的重试只在调用方还没收到内容时放行。
- 空闲会话默认保留 15 分钟。超过 8 个时优先回收最久未使用的空闲进程，正在启动、生成或等工具返回的会话不参与容量淘汰。16 个位置都被占用时，新会话返回 503 和 `Retry-After`。

## 剩余额度

用量卡片和 `magpie quota` 会显示 Google AI Ultra 的月额度：

| 行 | 内容 |
|---|---|
| 月额度 | 已用百分比和重置时间。到 100% 时 magpie 不再把请求发给这个账号 |
| 剩余额度 | 剩余百分比。查询失败时显示「暂时读不到」，不影响聊天请求 |
| 已用占比 | 已用掉的部分里各模型占多少，不是各自的剩余额度 |

- 额度池由 Google 定义，七款试点应用和全部模型共用，所以在别处的用量也会算进来。Google 只给百分比，不给 token 数。
- 每次查询启动一个短命的 `pi`，只加载 `pi-quota-extension.ts`。它向 Pi 要登录信息，请求一次 `GET v1alpha:getUsagePerUserQuota`，再把返回的额度交给插件，令牌不离开 Pi 进程。
- 成功结果缓存 2 分钟，手动刷新可跳过缓存，失败后 10 秒可重试。
- 这个接口没有写进 Google 的公开文档，可能变动。不想让插件发这个请求，就把选项 `quota` 设为 `false`。

## 输出预算与延迟统计

- 模型目录的输出上限为 65536。插件依次读取网关请求中的 `max_tokens`、`max_completion_tokens`、`max_output_tokens`，采用第一个有效数字。未指定时沿用 Pi 默认设置。默认保留请求上限，预算耗尽后插件不会自动重发。
- 生效上限为 1 至 4096 个 token 时，插件暂存推理，收到首段非空正文或确认工具调用后再开流。这样可能晚一些看到推理。未指定 `reasoning_effort` 时请求最低可用推理档。无上限的下一轮恢复 Pi 启动时的档位。
- 已有正文时保留 `finish_reason: length`。截断时仍无正文和工具调用，返回 `output_budget_exhausted`。尚未开流且指定了上限时为 HTTP 400，已开流时通过 SSE 错误帧返回。可提高上限或降低推理档位。
- 用量卡片显示当前宿主进程的新建、复用和空回复截断次数。设置 `metrics` 为 `true` 后，每轮结束输出一条 `metrics` JSON 日志，不包含提示词、回复、工具参数、账号或令牌。
- `acquireMs` 和 `feedMs` 分别表示选择或启动进程、等待上轮结束与提交本轮输入的耗时。`firstDeltaMs`、`firstTextMs`、`streamOpenMs` 和 `totalMs` 均从桥接开始处理请求计时，依次表示首次文本或推理增量、首次非空正文、向网关开流、整轮完成。没有相应事件时省略该字段。网关排队和客户端网络耗时不在统计内。
- `maxTokensField` 和 `maxTokens` 记录插件收到的字段名与原值，`effectiveMaxTokens` 记录桥接传入 Pi 的上限。网关转换前的客户端参数不可见。`reuseMiss` 记录新建进程的原因，例如 `history` 表示历史前缀不符，`assistant` 表示回复结构不符，`tool_id` 表示工具结果 ID 不匹配，`tools` 表示工具定义改变，`no_new_input` 表示没有新消息。

### 诊断会话未复用的原因

启用 `metrics` 后，先看 `mode`。`continue` 表示成功续写，`bootstrap` 表示新建进程。`incomingToolCalls` 和 `incomingToolResults` 统计整段请求历史中的原生工具调用和结果，`lastRole` 是最后一条归一化消息的角色。

- 若有多个同模型、同范围且空闲的候选，诊断优先选择历史前缀匹配条数最多的候选，打平时比较匹配阶段和最近使用时间。候选可能属于另一段对话。诊断排序不改变实际续写规则。
- `matchedMessages` 是从首条开始连续匹配的消息数，`historyBase` 是候选历史去掉末尾助手回复后的条数。例如前者为 4、后者为 9 且 `reuseMiss` 为 `history` 时，从第 5 条起比较失败。`expectedRole` 和 `incomingRole` 表示该位置的角色，`end` 表示已经没有消息。
- `historyDifference` 区分历史变短（`shorter`）、角色变化（`role`）、用户文本（`user_text`）、图片（`image`）、工具调用数量、ID、名称、参数（`call_count`、`call_id`、`call_name`、`call_arguments`）和工具结果 ID（`tool_id`）。首个差异不足以判断是哪一层改写了历史。
- `pendingToolCalls` 是该候选等待的工具调用数，`pendingResultMatches` 是整段历史结果中能对应到这些调用的不同 ID 数。历史前缀通过但续写失败时，`echoedAssistant` 表示是否带回了结构匹配的助手回复。普通用户文本不会被当成工具结果，ID 命中也不会跳过历史校验。

上述诊断只输出固定分类、布尔值和计数，不输出消息指纹、工具名、参数或 ID。

## 选项

目录安装时用 `magpie plugin options <插件安装路径> '<json>'` 设置。请在 JSON 中保留现有的 `node` 等配置。

| 键 | 默认 | 说明 |
|---|---|---|
| `piDir` | `~/.pi/agent`（或 `PI_CODING_AGENT_DIR`） | Pi 的配置目录，用来找 CLI 与登录 |
| `node` | PATH 里的 `node` | 运行 pi 的 Node 可执行文件 |
| `piCli` | 自动查找 | 可指定 npm 安装的 Pi 包目录或包内入口文件 |
| `metrics` | `false` | 将每轮的分段耗时、会话复用模式、输出量和结果写入 stderr |
| `hydrogen1024Override` | 关闭 | 仅对 Hydrogen 单条用户消息且原上限恰为 1024 时生效，系统消息不计入条数。可设为 1025 至 65536 的整数，例如 `4096`。这会覆盖请求上限，单次调用可能消耗更多额度。 |
| `proxy` | 继承环境变量 | 给 pi 子进程的代理，如 `http://127.0.0.1:7890` |
| `maxSessions` | `8` | 开始回收空闲会话的阈值，硬上限为 16 |
| `idleMinutes` | `15` | 空闲多久关闭会话 |
| `emitReasoning` | `true` | 是否把思考内容作为 `reasoning_content` 回给调用方 |
| `quota` | `true` | 查询并显示剩余月额度 |
| `debug` | `false` | 把桥接日志写到 stderr（magpie 记为 `plugin:` 行） |

## 开发

```sh
node --test          # 或 magpie 自带的 bun test
```

`lib/bridge.mjs` 是主体（会话、工具转发、错误映射），`lib/chat.mjs` 负责 Chat Completions 的归一化与编码，`lib/pi-process.mjs` 负责找到并启动真实 pi，`lib/pi-login.mjs` 负责在 magpie 里登录，`lib/quota.mjs` 负责额度查询与解析，`pi-bridge-extension.ts` 和 `pi-quota-extension.ts` 是加载进 pi 的两个扩展。
