# Capy 助手 for magpie

**把 Capy AI 的模型接进 magpie：三种登录方式、无头设备隧道、原生 SSE、OpenAI Responses API、会话线程复用（含子代理隔离）、图片/PDF 附件，并针对 Capy 桌面端 0.14.1 做了协议对齐。**

`magpie-capy-desktop` 是一个 magpie / OpenCode provider 插件，provider id 为 `capy`。它把 magpie 的 OpenAI 兼容请求转成 Capy 原生线程与 SSE，支持本机 Capy 客户端导入、浏览器登录和两框 Cookie 登录。

> ⚠ **风险提示**：本项目基于对 Capy 桌面端 0.14.1 的逆向与协议对齐，属于非官方客户端。参考实现 `baiz329/magpie-capy-server` 的作者已明确警告其 Capy 账号被封。请只使用小号，不要在主账号上使用；是否使用、如何使用由你自行判断并承担风险。

```text
登录方式        3 种：本机导入 / 浏览器 CDP / 两框 Cookie
静态模型        77 条快照 + 2 条免费广告模型
协议对齐        初始 UA 0.14.1、完整五项 client features、32-hex client id、IANA 时区
设备隧道        hello 跟随桌面版本 + desktop:true + installId
安全            默认 full 机器工具（可用 files/off 限制）、SSRF 防护、DPAPI、路径约束、日志脱敏
```

---

## 功能

- **三种登录方式** —— Windows 本机 Capy 客户端导入（DPAPI + AES-256-GCM，只读凭据）、浏览器 CDP 登录（Chrome / Edge / Chromium / Brave）、两框 Cookie 登录（支持 Cookie-Editor JSON；缺 sessionId 时自动调用 Clerk `/v1/client` 发现 active 会话）。Clerk 换票与发现请求按桌面端原生客户端对齐：`_is_native=1`、`__clerk_api_version=2026-08-20`、`_clerk_js_version=6.43.1`、`authorization: Bearer <clientJwt>`、`priority: u=4, i`。
- **桌面端协议对齐** —— 请求头默认使用 `Capy/0.14.1 Chrome/156.0.8078.100 Electron/45.3.3` UA、完整五项 `x-capy-client-features`、每账号持久化的 32 位十六进制 `x-capy-client-id`、IANA `x-capy-client-timezone`、`x-capy-client-surface: desktop` 与逐请求 `traceparent`；`/events` 与 `POST /jams/by-id` 等 store worker 端点使用 `x-capy-timezone` 且不带 client-id/sec-ch-ua，与桌面端两套请求头一致。
- **realtime 优先与回退** —— 对话优先连接桌面端 realtime WebSocket（`auth` + `subscribe`，消费 `text-delta`/`reasoning-delta`/`message_user` final/`run-end`/`turn-end`）；思考内容转成 `reasoning_content` 实时输出，`message_user` 的 `tool-input-delta` 与 `tool-call` 去重补齐最终回答；带工具嗅探时 `reasoning` 立即产出，不再等正文或工具判定；整轮只有思考、没有正文/工具调用时，把已累计的思考文本作为正文回落输出，避免客户端把空回复当成失败反复重试；原生 `tool-call`（非 `message_user`）会被识别为 `native_tool`，不会触发思考回落，`turn-end settled` 也不会在原生工具待处理时提前结束流；设备工具调用由 hold/settle 工具桥挂起并转成客户端 `tool_calls`，下一轮 `role: tool` 结果回填后同一 jam 继续；未产出内容前连接失败自动回退公共 API SSE，已产出内容后断开直接报错并中断线程；请求中止或响应流取消时用独立的 5 秒超时信号调用 Capy `interrupt`（不再复用已中止的请求信号），线程创建后若信号已中止会立即 `interrupt` 并抛出 `AbortError`；连接失败退避 60 秒，可用 `MAGPIE_CAPY_REALTIME=0` 关闭。
- **性能优化** —— 桌面版本探测后台进行，不阻塞首个请求；`createJam` 已返回 `ask` 时跳过额外 `getJam`；登录/刷新/模型列表时后台预热设备隧道（`MAGPIE_CAPY_PREWARM_DEVICE=0` 可关闭），首次对话无需等待设备连接。
- **线程复用与子代理隔离** —— 同一账号/组织/模型/目标工作区下，按 `x-magpie-session`、`x-magpie-subagent`、`x-magpie-parent-subagent`（以及 `x-opencode-*`、`x-claude-code-*`、`x-session-id` 等回退头）为 lead、每个子代理和嵌套子代理各自维护一条 Capy 线程；会话键还包含客户端指纹（路由 + `Originator` + `User-Agent`），不同客户端共用同一会话头也不会串线程。后续请求通过 `POST /app/orgs/{orgId}/jams/{jamId}/message` 只发送新增消息，工具请求发送 delta prompt，普通请求发送最后一条 user 文本；载荷显式带 `mentions: []`、`model`/`files`/`editOf`/`switchTo`/`retryOf` 的 null 值，并在缺少 `clientKey` 时生成 UUID。线程与 `previous_response_id` 映射按账号持久化到状态目录（`threads-<account>.json`，目录 0700 / 文件 0600，原子替换），插件重启后仍可续聊；`MAGPIE_CAPY_THREAD_PERSIST=0` 可关闭。会话中途出错（实时流失败、`sendMessage` 失败、线程 `failed` 等）会保留线程映射并标记 `needsProbe`，重试时复用同一线程，不再新建线程；线程忙或等待人工处理时返回 503 `upstream_unavailable`（可重试）且不新建线程；只有线程不存在（404/410/missing）或历史前缀不匹配时才丢弃映射（普通 Chat Completions 新建线程，`previous_response_id`/`conversation` 返回 400 并提示重发完整对话历史）；同一会话的重复请求（消息完全一致）也复用同一线程。带图片/文件的中途消息会继续复用原线程，并把上传后的 `files` 随 `sendMessage` 发送。复用线程只走 realtime，避免公共 SSE 回放旧事件。`MAGPIE_CAPY_THREAD_REUSE=0` 可关闭，TTL 默认 30 分钟、最多 256 条。
- **createJam 对齐与自动项目/工作区** —— 只发送有值字段（不显式 null），`clientKey` 默认等于 `requestId`（ULID），`model` 只带 `modelId` 与可选 `reasoningMode`/`modes`，`device` 为 `{ deviceId, workspace }`。未设置 `MAGPIE_CAPY_PROJECT_ID`/`MAGPIE_CAPY_WORKSPACE`/`MAGPIE_CAPY_DEVICE_ID` 时，按 magpie 请求头 `x-magpie-work-dir` 自动匹配 Capy 项目与设备工作区：读取 `/projects` 与 `/devices`，用最长目录前缀匹配本机已链接的文件夹，再按仓库（或项目名）匹配项目，优先选择已连接的本机桌面端设备并发送 `linked` 工作区；匹配不到时退回无项目线程。设置 `MAGPIE_CAPY_PROJECT_ID` 时走桌面端的项目端点 `POST /app/orgs/{orgId}/projects/{projectId}/jams`，不设时走无项目端点；固定环境变量仍可覆盖自动模式。`promptVariant` 默认不发（桌面端默认 `default`），需要时可用 `MAGPIE_CAPY_PROMPT_VARIANT=minimal` 显式尝试。生产版 0.13.1 不发送 `deviceGrant`，本插件同样不实现。
- **无头设备隧道** —— WebSocket 握手带 `x-capy-device-sso-refusal: 1`；握手与 hello 共用探测版本，初始为 `clientVersion: "desktop 0.14.1"`、`desktop: true`、持久化 `installId` 与本机 `hardware` 信息（Windows 下探测 `formFactor`/`vendor`/`model`/`modelIdentifier` 及 CPU/内存/OS）；配置 `linked` 工作区时会在 hello 与 `workspaces-changed` 上报该目录，并把机器工具根目录切到该目录；支持 `session-config`、`workspaces-changed`、`ready`、`ping`/`pong` 与 10 秒客户端 ping。
- **账号暂停识别与退避** —— 识别 Capy 的 `capy/AccountSuspended`（App 层 403）：明确提示登录仍有效但账号被暂停，不标成登录失效；设备隧道被拒时先探测 `/app/me`，确认暂停后不重新配对，并按账号退避 60 秒再试。
- **OpenAI 兼容层** —— `/models`、`/chat/completions`、`/responses`、原生 SSE 归一化、工具调用前缀嗅探与严格 JSON 信封、图片/PDF 附件上传、请求体 2MB 上限。流式工具调用在 reasoning 之后以 `tool_calls`/`function_call` 输出；非工具 JSON 文本在首键不是 `tool_calls` 时立即透传；SSE 响应带 `x-accel-buffering: no` 与 `no-transform`，避免中间层缓冲首字。`/responses` 支持字符串/数组 `input`、`instructions`、`function` 工具与 `tool_choice`、`reasoning.effort`、`previous_response_id`、`conversation`/`metadata`/`prompt_cache_key` 会话键；非流式返回 `response` 对象，流式输出 `response.created`/`response.output_text.delta`/`response.reasoning_summary_text.delta`/`response.function_call_arguments.delta`/`response.completed` 等事件，工具调用映射为 `function_call` 输出项。工具桥把请求里的工具定义拼进提示词，并明确要求模型只使用这些工具、不直接调用 Capy 内置工具（即使客户端工具同名也走 JSON 信封；`message_user` 是唯一允许原生调用的 Capy 工具）；提示词禁止把 `message_user` 放进 JSON 信封，流式路径还会清洗正文后的 `message_user` 信封（正文已输出则丢弃，只有信封则还原 `state: "final"` 文本），避免 JSON 混进最终回答。请求侧也会在发给 Capy 前清洗 assistant 历史里的 `message_user` 信封（只清 assistant 文本，保留 `toolCalls` 与非文本 part），避免旧历史把坏格式带回 prompt。模型返回 JSON 信封后由 opencode/magpie 执行，权限、MCP、子代理与技能管理仍走客户端。模型调用 Capy 原生设备工具时，插件走 hold/settle 工具桥：无头设备隧道挂起 `/v1/invocations`，按客户端声明的工具名/别名/关键词/`execute` 兜底映射成 `tool_calls` 返回（`bash`/`read`/`write`/`edit`/`apply_patch`/`file_read`/`file_write`/`mcp_call` 参数按客户端 schema 映射）；下一轮客户端回传 `role: tool` 结果后，插件把结果整形为 Capy 设备 handler 的真实 schema 并回填给挂起的调用，同一个 jam 继续执行，不再 `interrupt` 线程或丢弃复用绑定。`tool_choice=none`、指定工具不匹配、`parallel_tool_calls=false` 的第二个调用、缺少必需参数或客户端未声明可承接工具时返回明确的失败结果；等待超时自动失败 pending、保留线程映射并 `interrupt`（重试复用同一 jam）。`execute` 仍是云端工具，其内部 `tools.capy.bash` 等设备调用会被 hold 并映射到客户端声明的 `execute` 代码（`tools.capy.*` 改写为客户端 `tools.*`）；非设备工具（如 `wait`/`websearch`）保留延迟回退转换并遵守 `tool_choice`。工具桥请求期间无头设备隧道会拒绝该线程未声明的原生机器工具（`worktree_ensure`/`worktree_list` 除外），并返回要求改用客户端工具的提示。
- **额度与目录** —— 余额、Token、无头设备三条额度窗口；登录后跟随 Capy 账号目录上下架；免费模型只按厂商声明。
- **机器工具与安全边界** —— 机器工具默认 `full`（启用 `bash` 等全部特性）；需要限制时设 `MAGPIE_CAPY_MACHINE_TOOLS=files` 只允许文件类，或 `off` 全部禁用。被禁用的工具会返回带当前模式、允许工具列表和「不要重试」提示的拒绝消息，避免模型反复重试。附件 URL SSRF 防护；设备 token 在 Windows 用 DPAPI 加密；路径约束防符号链接与 Windows UNC/设备路径逃逸；日志与错误脱敏。
- **无每日签到** —— Capy 没有签到活动，`checkin` 返回 `inactive`。

---

## 模型

**Anthropic / OpenAI / Google / DeepSeek / Z.ai / xAI / Mistral / Meta / Qwen / Xiaomi** 等发行商的模型在静态快照中；登录后以 Capy 账号实际目录为准。插件按模型和计费渠道向 Magpie 提供上下文窗口。例如 GPT-5.6 Sol 使用 Codex 订阅时为 400K，使用 Capy 点数或 GitHub Copilot 时为 1.05M。

| 发行商 | 代表模型 | 说明 |
|---|---|---|
| Anthropic | `anthropic/claude-fable-5`、`anthropic/claude-opus-4-6` | 支持 reasoning 档位 |
| OpenAI | `openai/gpt-5.4` 等 | 支持 reasoning 档位 |
| DeepSeek | `deepseek/deepseek-v4.1-flash-ads` | 免费广告模型 |
| Z.ai | `zai/glm-5.3-flash-ads` | 免费广告模型 |
| Particle | `particle/particle-1` | 厂商声明免费 |

插件按 Capy 公布的清单标记免费模型。广告版仅供支持地区的 Capy 网页和桌面应用使用。[Capy 模型与价格](https://docs.capy.ai/models-and-pricing)

---

## 登录

在 magpie 的供应商卡片里选择 `Capy 助手`，然后选择一种登录方式：

1. **从本机 Capy 客户端导入** —— 只支持 Windows；读取 `%APPDATA%\Capy` 下的登录凭据，用 DPAPI 解出 AES key 后解密 `clientJwt`，不启动桌面端，不输出凭据。
2. **浏览器登录** —— 插件启动临时 Chromium profile 打开 Capy 登录页，通过 CDP 读取 Clerk 会话与 `__client` Cookie；登录完成后自动关闭浏览器并清理临时目录。
3. **粘贴 Cookie 登录** —— 适合无头/服务器。第一框粘贴发往 `clerk.capy.ai` 的完整 Cookie 请求头（必须含 `__client`），第二框粘贴 `__session` 值或 Clerk session id；也支持 Cookie-Editor JSON 导出。

登录完成后插件会调用 `/app/me`、`/app/organizations`，选择组织并 mint 一个 `capy_` API key；后续公共 API 请求使用该 key，`/app` 请求使用 Clerk 会话换票。

---

## 安装

在 magpie 的 **插件 → 发现** 搜 `Capy 助手` 或 `magpie-capy-desktop`，点**安装**。

### 命令行

```bash
# 从 npm
magpie plugin add magpie-capy-desktop

# 从仓库源码
magpie plugin add github:wengchengjian/magpie-capy-desktop

# 本地 tgz（自己改了代码）
npm pack --pack-destination ./dist
cp dist/magpie-capy-desktop-*.tgz ~/.config/magpie/plugins/dist/
# plugins.json          追加 { "spec": "magpie-capy-desktop" }
# plugins/package.json  追加 "magpie-capy-desktop": "./dist/magpie-capy-desktop-*.tgz"
cd ~/.config/magpie/plugins && ~/.cache/magpie/bun/1.4.4/magpie-bun.exe install
```

⚠ `magpie plugin add <tgz路径>` 用不了 —— 它把 tgz 当 JS 模块 `import()`。本地包必须走上面的 `plugins.json` 登记 + `bun install`。

装完确认：

```bash
magpie plugin list
# magpie-capy-desktop  on
#   capy (Capy 助手, 64 models)  signed in as <账号>
```

### 开发与检查

```bash
node --test
node scripts/check.mjs
node scripts/check-error-codes.mjs .
node scripts/check-ua.mjs .
node scripts/check-docs.mjs
node scripts/privacy-scan.mjs
node scripts/score.mjs
npm pack --dry-run
```

---

## 环境变量

| 变量 | 作用 |
|---|---|
| `MAGPIE_CAPY_PROVIDER_ID` | 覆盖 provider id（默认 `capy`） |
| `MAGPIE_CAPY_PROJECT_ID` | 固定项目 id；不设时按 `x-magpie-work-dir` 自动匹配项目 |
| `MAGPIE_CAPY_DEVICE_ID` | 固定 `createJam` 的 `deviceId`（`device_...`，不是 `machine_...`）；不设时自动选择匹配工作区的已连接设备 |
| `MAGPIE_CAPY_WORKSPACE` | 固定工作区：`linked:<绝对目录>`、`worktree[:repo1,repo2]` 或 JSON（`{"kind":"linked","root":"...","roots":{...}}` / `{"kind":"worktree","repos":[...],"base":{...}}`）；不设时自动匹配 `linked` 工作区，匹配不到才用 `{ kind: "worktree" }` |
| `MAGPIE_CAPY_PROMPT_VARIANT` | `auto` / `default`（默认不发 variant）/ `minimal`（显式尝试，403 回退） |
| `MAGPIE_CAPY_REALTIME` | `1`（默认，realtime 优先）/ `0`（关闭，直接走公共 SSE；关闭时线程复用也关闭） |
| `MAGPIE_CAPY_THREAD_REUSE` | `1`（默认，启用线程复用）/ `0`（关闭，每次新建线程） |
| `MAGPIE_CAPY_THREAD_TTL_MS` | 线程复用 TTL，默认 `1800000`（30 分钟） |
| `MAGPIE_CAPY_THREAD_MAX` | 线程复用最多保留条数，默认 `256` |
| `MAGPIE_CAPY_THREAD_PERSIST` | `1`（默认，按账号持久化线程与 `previous_response_id` 映射）/ `0`（仅内存） |
| `MAGPIE_CAPY_PREWARM_DEVICE` | `1`（默认，登录/刷新/模型列表时后台预热设备隧道）/ `0`（关闭） |
| `MAGPIE_CAPY_PROXY` | 代理 URL；`off` 禁用 |
| `MAGPIE_CAPY_PROXY_FALLBACK` | `direct` 允许代理失败时直连兜底 |
| `MAGPIE_CAPY_MACHINE_TOOLS` | `full`（默认，启用全部）/ `files`（仅文件类）/ `off`（全部禁用） |
| `MAGPIE_CAPY_STATE_DIR` | 设备状态目录 |
| `MAGPIE_CAPY_DEVICE_NAME` | 设备显示名 |
| `MAGPIE_CAPY_WORKTREE_BASE` | 无头设备 worktree 根目录 |
| `MAGPIE_CAPY_BROWSER` | 手动登录和后台加载线程页使用的 Chromium 可执行文件路径 |
| `MAGPIE_CAPY_OPEN_ON_ADS` | 设为 `1` 后，广告校验触发时用静音无头浏览器加载线程页，加载后手动重试 |
| `MAGPIE_CAPY_WAIT_ON_ADS` | 设为 `1` 后，自动在后台加载线程页并等待续跑，默认最多等 90 秒。两个开关均默认关闭，自动续跑只需开启这一项 |
| `MAGPIE_CAPY_BASH` | `bash` 机器工具使用的 shell |

---

## 常见问题

**为什么登录后提示“登录已失效”？** 可能是 Clerk 会话过期或 API key 被撤销。重新登录即可；插件会在刷新时先验 Clerk 会话，再验 API key，失效时自动重新 mint。

**为什么线程在空目录里、读不到仓库文件？** 没有匹配到项目/工作区时，Capy 会在无头设备的 worktree 根目录下建一个空目录。默认自动模式会按 magpie 的 `x-magpie-work-dir` 匹配 Capy 桌面端已链接的文件夹（Project folders）并自动带项目和 `linked` 工作区；如果当前目录还没链接，先在 Capy 桌面端把该文件夹链接到对应项目。也可以固定设置 `MAGPIE_CAPY_PROJECT_ID` 与 `MAGPIE_CAPY_WORKSPACE=linked:<仓库绝对目录>`，或用 `MAGPIE_CAPY_DEVICE_ID` 指向已登录的桌面端设备。`worktree` 工作区在无头设备上仍只会建空目录，需要真实 git worktree 时请用 `linked` 或桌面端设备。

**为什么对话提示“Capy 没有把线程放到无头设备”？** Capy 返回了云端机器而不是 device。插件需要无头设备隧道；请确认设备配对成功，且 `MAGPIE_CAPY_MACHINE_TOOLS` 不是 `off`。

**为什么提示“Capy 账号已被暂停（capy/AccountSuspended）”？** 这是 Capy 服务端对账号的限制，不是登录失效：Clerk 登录和 JWT 换票仍可能有效，但 App 接口与设备隧道会返回 403。插件会停止重新配对并退避 60 秒；请到 capy.ai 查看提示或走申诉渠道，恢复后无需改配置。

**为什么 `bash` 工具不可用？** 默认已启用 `full`（含 `bash`）；如果被禁用，检查是否设置了 `MAGPIE_CAPY_MACHINE_TOOLS=files` 或 `off`。`full` 会允许远端下发任意 shell 命令，请自行评估风险。

**为什么模型列表和 Capy 网页不一样？** 未登录或目录拉取失败时使用 77 条静态快照 + 2 条免费广告模型；登录后跟随账号实际目录。

**realtime 连接失败会怎样？** 如果还没收到任何文本（包括 realtime 未产出文本就结束），插件会自动回退公共 API SSE；如果已经输出部分文本后连接断开，会直接报错并中断线程，避免重复内容。连续连接失败会退避 60 秒；也可以设置 `MAGPIE_CAPY_REALTIME=0` 始终走公共 SSE。

**线程复用什么时候生效？** 需要同时满足：`MAGPIE_CAPY_REALTIME` 未关闭、请求带会话头（或 `/responses` 带 `conversation`/`metadata`/`prompt_cache_key`/`previous_response_id`）、账号/组织/模型/目标工作区与客户端指纹一致、历史前缀匹配、线程空闲或已失败（`status` 与 `runStatus` 都确认空闲，或线程 `failed` 等待重试）。带图片/文件的中途消息也会复用线程，并把上传后的 `files` 随 `sendMessage` 发送；线程忙或等待人工处理时返回 503（可重试）且不新建线程，线程不存在时 Chat Completions 新建线程、`previous_response_id`/`conversation` 返回 400，不静默新建线程。复用线程只走 realtime；实时流失败会报错并保留映射，重试时复用同一线程，不会回退公共 SSE 回放旧事件。线程与响应映射默认按账号持久化，插件重启后仍可续聊；`MAGPIE_CAPY_THREAD_PERSIST=0` 可关闭。

**为什么没有签到？** Capy 没有每日签到活动，`checkin` 返回 `inactive`。

**会不会封号？** 这是非官方逆向客户端，存在封号风险；参考实现作者已报告账号被封。请只用小号。

---

## 参考源

| 来源 | 用在哪 |
|---|---|
| [baiz329/magpie-capy-server](https://github.com/baiz329/magpie-capy-server)（MIT） | 主要协议实现来源：Clerk 换票、`/app` 与公共 API 客户端、无头设备隧道、机器工具、SSE 归一化、工具桥、附件、模型目录、额度、错误分类、代理与脱敏；`src/capy/**` 由其 TypeScript 源码转写并修改 |
| [baijiu666/magpie-Capy](https://github.com/baijiu666/magpie-Capy)（MIT） | `magpie-capy-server` 的上游项目，协议结论来源之一 |
| [miludeerforest/Capy2API](https://github.com/miludeerforest/Capy2API)（未附许可证） | 仅参考 Clerk `/v1/client` 会话发现与 `/app` 行为；未复制代码 |
| [haohaomin/capy2api-go](https://github.com/haohaomin/capy2api-go)（MIT） | 参考 Responses API 映射、会话键/增量投递、线程复用与 side-thread 思路；未复制代码 |
| [zuiyi233/capy2api](https://github.com/zuiyi233/capy2api)（未附许可证） | 参考持久化会话/响应映射、客户端指纹、`runStatus` 空闲判断与 `/message` 显式 null 字段；未复制代码 |
| [pingmike2/capy-magpie](https://github.com/pingmike2/capy-magpie)（MIT） | 参考 side-thread 每请求隔离、`jams/delete` 清理与协议笔记；未复制代码 |
| [grokboot/magpie-capy](https://github.com/grokboot/magpie-capy)（MIT） | 参考官方公开 API `/api/v1/threads/{id}/subagents`、`/api/v1/subagents/{id}/messages` 的子代理观测路径；未复制代码 |
| [techysy/10router](https://github.com/techysy/10router)（AGPL-3.0） | 参考按凭据持久化 jam 与 404/400 失效重建；未复制代码 |
| [B1NXiN/Capy-Proxy](https://github.com/B1NXiN/Capy-Proxy)（MIT） | 参考 realtime 与 `/app` API 行为；未复制代码 |
| [lvyunqi/capy2api-plugin](https://github.com/lvyunqi/capy2api-plugin)（MIT） | 参考 side-thread + `jams/delete` 清理；未复制代码 |
| [411304344/magpie-Capy](https://github.com/411304344/magpie-Capy) / [Johorion/magpie-Capy](https://github.com/Johorion/magpie-Capy)（MIT） | 参考 magpie 插件的公共 SSE 路径；未复制代码 |
| [ThedoRap/free-riding-agent](https://github.com/ThedoRap/free-riding-agent)（未附许可证） | 参考 JS 版 Capy 协议移植与 side-thread 回合；未复制代码 |
| [MYCF711/magpie-plugin-scaffold](https://github.com/MYCF711/magpie-plugin-scaffold)（MIT） | 九钩子结构、通用 `src/` 模块、检查脚本与文档模板 |

完整版权声明见 [NOTICE.md](./NOTICE.md)；逆向结论、协议字段与安全边界见 [docs/internals.md](./docs/internals.md)。

---

> 更新记录：[CHANGELOG.md](./CHANGELOG.md)

## 许可

MIT。见 [LICENSE](./LICENSE)。
