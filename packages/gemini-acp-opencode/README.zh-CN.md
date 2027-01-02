# Google AI Plan (OpenCode)

[English](./README.md) | **简体中文**

一个面向 [Magpie](https://github.com/magpie-ai) 的非官方本地供应商插件（Provider ID：`google-ai-plan`，显示名称：`Google AI Plan (OpenCode)`），将 Anthropic Messages API 请求（`/v1/messages` 流式 SSE 与非流式 JSON、`/v1/messages/count_tokens`）桥接到本机已登录的 [OpenCode](https://opencode.ai) CLI（ACP 模式：`opencode acp`），让 Claude Code、OpenCode 及任何接入 Magpie 网关的 Anthropic 兼容客户端使用 OpenCode 暴露的 `google-ai-plan/*` 模型。

## 重要说明（适用订阅、隐私条款、账号风险与本机行为披露）

- **仅限 Google AI Ultra 与 1 个月试用期说明**：本插件**仅面向 Google AI Ultra** 订阅用户。Google 官方公告描述该能力目前处于为期 1 个月的试用/预览期（1-month trial/preview），提供面向第三方应用的月度额度，未公布具体配额数字上限。
- **隐私与 Google 无偿服务条款（Unpaid Services Terms）**：在 Google AI Ultra 上发出的请求适用 **Google 无偿服务条款（Unpaid Services Terms）**——Google 会记录提示词、代码与模型回复以改进其模型（包括通过人工审核），而本插件会将各 Agent 的完整对话经由该通道发送。
- **非官方桥接与账号封禁风险**：虽然请求通过 OpenCode 的 ACP 协议（`opencode acp`）桥接/反向代理发出，但面向第三方 Agent 仍属非官方桥接用法，**不保证不会封号或停用账号**。
- **凭据、系统代理与后台进程的明文披露**：
  - **凭据导出与复制**：会对本机已登录的 OpenCode 执行 `opencode auth export google-ai-plan`，并将导出的凭据（含 refresh token 与 DPoP 密钥）复制/导入到 `~/.local/state/magpie-google-ai-plan/accounts/` 下的独立隔离 OpenCode 目录。
  - **系统代理读取**：在 Windows 上，若未设置 `HTTPS_PROXY` / `HTTP_PROXY`，会从注册表读取 WinINET 系统代理（可通过 `OPENCODE_ACP_NO_SYSTEM_PROXY=1` 关闭）。
  - **进程数与内存占用**：每个活跃账号复用 **1 个共享 `opencode acp` 进程**承载多个隔离会话（默认每账号最多 **3** 个热会话、全局最多 **6** 个），并通过进程内 Streamable HTTP MCP 服务（`lib/mcp-http.mjs`）桥接工具（OpenCode 支持 HTTP MCP 时不拉起额外 `mcp-server.mjs` 子进程，否则自动回退到 stdio）。认证探测默认启用 `--standalone`，避免拉起常驻后台的 `opencode serve --service` 守护进程。空闲满 **5 分钟**后会话与共享进程会自动停止退出（完全空闲时后台 `opencode` 进程数为 0）；推测性预热待机（standby）**默认关闭**（可通过 `OPENCODE_ACP_STANDBY=1` 显式开启）。

## 与 `agy-tui`、`gcp-ai` 及 `gemini-web` 的区别

| 供应商 ID | 接入端点与客户端 | 可用模型 | 配额 / 额度池 |
| --- | --- | --- | --- |
| **`google-ai-plan`**（`Google AI Plan (OpenCode)`） | 通过 `opencode acp` 调用 OpenCode 的“Connect with Gemini”（`google-ai-plan`）客户端，走 Gemini API 单用户 Google AI Ultra 配额通道 | OpenCode 暴露的 `google-ai-plan/*` 模型（如 Gemini Helium、Gemini 4 Hydrogen、Gemini 4 Neon、Gemini 4 Carbon、Gemini 3.5 Flash-Lite、Gemini Flash-Lite Latest） | Google 针对 Google AI Ultra 提供的第三方应用单用户月度额度（与 Antigravity 额度池相互独立） |
| **`agy-tui`**（Antigravity） | 通过驱动 `agy` 交互式 TUI 调用 Antigravity 后端 | Antigravity（`agy`）向该客户端提供的模型 | Antigravity 自身的独立配额池 |
| **`gcp-ai`**（Vertex AI） | Google Cloud Vertex AI 企业级 API | Vertex AI 上架的 Gemini 与第三方模型 | GCP 项目计费 / Vertex AI 配额 |
| **`gemini-web`** | 面向消费者的 `gemini.google.com` 网页端接口 | Gemini 网页版对话模型 | 消费者网页版对话限额 |

## 核心特性

- **多账号隔离目录管理** — 基于 `~/.local/state/magpie-google-ai-plan/accounts/<profileId>` 隔离各账号的 OpenCode XDG 运行环境。支持三种接入方式：绑定本机 CLI 登录（执行 `opencode auth export google-ai-plan` 将 refresh token 与 DPoP 密钥复制到隔离备份/目录，防止本机 CLI 切号影响 Magpie）、通过临时 `opencode serve` 发起浏览器 Google OAuth 添加独立 Google AI Ultra 账号，以及批量导入 `opencode auth export google-ai-plan` 导出的 JSON。内置基于 Google `sub` / `profileId` / `email` / `credentialId` 的账号去重（`auth.same`）与默认账号漂移校验。
- **按账号发现模型与思考档位** — 通过 ACP 探测可用模型，每个账号独立缓存 24 小时。并发刷新共用一次探测。已指定模型的请求在缓存未命中时直接启动对话。Magpie 只读本地列表时，插件仅使用身份明确的隔离目录缓存，缺少缓存时保留宿主已有列表。
- **MCP 工具桥接** — 有工具时优先使用进程内 HTTP MCP，不支持时回退到 `mcp-server.mjs` 的 stdio 通道。通过 `"*": "deny"` 和 `"bridge*": "allow"` 限制 OpenCode 内置工具。客户端收到 `stop_reason: "tool_use"` 后可回传 `tool_result`，支持图片和附加上下文。
- **Gemini 兼容的 JSON Schema 清洗** — 递归展开本地 `#/...` `$ref` 引用（含环路检测与深度保护），将 `const` 转为 `enum`，归一化元组 `items`，保证数组具有合法类型化的 `items`，并移除悬空 `required` 字段，避免复杂客户端工具定义触发 Gemini `400` 校验错误。
- **按账号隔离会话与排队** — 每个活跃账号共享一个 `opencode acp` 进程。默认单账号最多同时运行 3 轮，全局 6 轮，包含启动和等待工具结果的时间。超出上限后按到达顺序排队，已满账号不阻塞其他仍有空位的账号。工具回传沿用原槽位，其他会话切换模型时仍可回传。同一会话、同一模型重复提交仍可能收到 `503 busy`。取消正在等待回复的 `session/new` 时，调用方收到 `499`。共享进程上的槽位会保留到迟到的会话清理完成或操作失败。
- **会话复用与回收** — 切换模型时可复用匹配历史的会话，支持动态更新工具列表。空闲满 5 分钟自动回收，需要腾出空间时优先淘汰最久未使用的空闲会话。
- **Magpie 原生额度卡片** — `auth.usage` 只读本地记录，不发起登录、推理或额度查询。宿主可以独立刷新模型目录。已知月度耗尽且有可信重置时间时显示已用 100% 和倒计时。只知道月度耗尽时显示「每月 已用完」「重置时间 未知」，仍允许新请求。提示最多保留 24 小时，后续成功或得到可信重置时间即清除。没有耗尽记录时显示「暂无额度数据」。模型临时限流仅显示模型名、限流状态和恢复时间。
- **本地持久化** — 已识别账号的冷却记录在重启后保留，共用状态目录的进程可读取。默认位置为 `~/.local/state/magpie-google-ai-plan/quota/<账号哈希>/`，跟随会话账本的目录设置。空的 `.limit` 文件名编码到期时间和模型 ID 或月度标记，不保存邮箱、凭证、请求或错误正文。下次读取时清理过期标记。无法识别身份或无法写入时，新记录仅保存在内存中。
- **额度冷却** — OpenCode 的 `402` 按原因区分：月度耗尽转为 `429`，模型不支持转为 `400`，账号不符合资格转为 `403`，其他 `402` 不触发冷却。优先使用 ACP `retryAfterMs`，其次解析错误文本；月度耗尽时忽略不足 5 分钟的默认退避。限流且有可信重试间隔（最长 31 天）时，该账号、该模型的新请求在本地直接返回 `429`，`Retry-After` 为剩余秒数。明确的月度额度耗尽影响同账号全部模型。已在等待的工具结果仍可回传。流开始后的限流仍通过 SSE 错误事件报告，并对后续请求生效。未提供恢复间隔时不猜测，不轮询、不估算剩余百分比。冷却到期自动解除。无法识别身份的本机 CLI 登录共用默认槽位，切换这类登录后建议重启宿主。
- **错误与重试** — 在响应开始前按原因返回 `401`（登录失效）、`403`（资格或地区限制）、`429`（额度或限流）、`503`（服务繁忙）等状态。响应已开始时通过 SSE 错误事件结束。工具已交给客户端执行后，插件不会自动重放该轮，后续可返回 HTTP 错误的响应会带上 `X-Magpie-No-Retry: true`。

## 环境要求

1. 已安装 **OpenCode CLI v2.6.5+**（不使用 Gemini Helium 可兼容 v2.5+）并使用符合资格的 Google AI Ultra 账号完成登录：
   ```bash
   opencode auth login
   opencode auth list
   ```
2. 本机已安装 **Magpie**（运行测试需要 Node.js 20+）。

## 在 Magpie 中安装

可直接从 Magpie 插件市场或命令行安装：

```bash
magpie plugin add @magpie-community/opencode-gemini-acp-auth
magpie plugin login google-ai-plan
magpie plugin list
magpie models
```

开发调试时也可从本地目录加载：

- **macOS / Linux**：`~/.config/magpie/local-plugins/gemini-acp-opencode`
- **Windows**：`%USERPROFILE%\.config\magpie\local-plugins\gemini-acp-opencode`

```bash
magpie plugin add ~/.config/magpie/local-plugins/gemini-acp-opencode
```

完成后，即可在 Claude Code、Codex 或其他指向 Magpie 网关的客户端中选择 `google-ai-plan/<model-id>`（例如 `google-ai-plan/gemini-4-neon`、`google-ai-plan/gemini-4-hydrogen`）。

### 修改代码后重载本地插件

无需重启整个 Magpie 主程序，直接开关插件即可触发插件宿主平滑重载：

```bash
# macOS / Linux
magpie plugin off ~/.config/magpie/local-plugins/gemini-acp-opencode
magpie plugin on ~/.config/magpie/local-plugins/gemini-acp-opencode

# Windows (PowerShell)
magpie plugin off "$env:USERPROFILE\.config\magpie\local-plugins\gemini-acp-opencode"
magpie plugin on "$env:USERPROFILE\.config\magpie\local-plugins\gemini-acp-opencode"
```

## 多账号管理

在 Magpie 供应商面板点击「添加另一个密钥」或执行 `magpie plugin login google-ai-plan` 时，支持三种多账号接入方式：

1. **使用 Google 登录（优先复用本地 OpenCode）**：优先绑定当前本机已登录的 `opencode` CLI 账号，并执行 `opencode auth export google-ai-plan` 将凭据（含 refresh token 与 DPoP 密钥）复制/导入到 `~/.local/state/magpie-google-ai-plan/accounts/` 下的隔离备份目录（`kept*`），即使后续在终端切换或退出本机 CLI 账号也不会影响 Magpie 正常调用。若本机 CLI 尚未登录，会直接拉起浏览器 Google OAuth 完成登录，无需先手动执行 `opencode auth login`。若 Magpie 中已存在另一个默认本机账号，会自动把当前 `google-ai-plan` 凭据导出到独立隔离的 XDG 目录（同一账号重复隔离时原地复用已有目录），避免相互覆盖。
2. **浏览器登录添加 Google AI 订阅账号**：在全新的隔离 XDG 目录（`~/.local/state/magpie-google-ai-plan/accounts/<profileId>`）中启动临时 `opencode serve` 发起浏览器 Google OAuth，自动为 Google 授权链接追加 `prompt=select_account` 方便直接切换账号，并在同一账号重新登录成功后自动清理被替换的旧隔离目录。
3. **批量 JSON 导入**：在 Magpie 导入入口粘贴或选择 `opencode auth export google-ai-plan`（或 `opencode auth export`）导出的 JSON，插件会自动筛选 `google-ai-plan` 凭据、去重并逐一导入独立隔离目录；重复导入同一账号时自动原地复用原目录更新凭据。

全部登录与导入流程均全链路透传 Magpie 的取消信号（`AbortSignal`），中途取消会立即终止临时 `opencode serve` / CLI 子进程并清理未完成的隔离目录。各账号在运行时完全隔离 XDG 目录、模型目录缓存以及默认 3 槽热会话池（全局默认最多 6 槽，空闲 5 分钟后自动停止退出）。当某一账号返回 `401`（含无可用备份时的本机 CLI 切号漂移检测）、`403` 或 `429`（带 `Retry-After`）时，Magpie 可平滑故障转移至其他可用账号。

## 本地诊断与用量

在插件目录中使用 Node.js 20 或更高版本运行。默认只使用已安装的 OpenCode，创建两个隔离的临时 ACP 会话，验证共享进程、MCP 工具列表和退出清理。诊断不会发送模型请求、导出凭据或自动安装 CLI。

```bash
node scripts/doctor.mjs
node scripts/doctor.mjs --json
node scripts/doctor.mjs --auth
```

- 默认跳过登录检查。加上 `--auth` 仅检查本机默认 OpenCode 的登录列表，显示已登录、未登录或无法确认。它无法验证订阅资格、具体模型权限或实际余额。输出不含账号、路径、密钥和 CLI 错误原文。
- `status: ok` 表示两个临时会话均读取了工具列表并完成清理。登录、版本兼容性和状态目录访问提示见 `warnings`。目录检查使用已有目录或最近的父目录，不在真实状态目录试写。失败时退出码为 1，`failedAt` 指出失败环节。找不到 CLI 时设置 `OPENCODE_ACP_BIN`，工具列表检查失败时可用 `OPENCODE_ACP_MCP_TRANSPORT=stdio` 复查。
- `magpie quota google-ai-plan --json` 可读取账号额度卡片。`text: true` 表示纯文本行，请读取 `display` 并忽略宿主填充的 `used` 和 `remaining`。例如 `remaining: 100` 可能只是占位值。
- `magpie usage --csv --provider google-ai-plan --last 24h` 可查看 Magpie 本地的请求、耗时与 Token 记录。部分 Token 数为估算值，无法据此计算 Google 实际余额。分享前请先移除账号、会话和错误详情。
- 开启 `OPENCODE_ACP_TIMINGS=1` 后，可将宿主日志通过管道传给 `node scripts/doctor.mjs --timings --json`。该模式只读标准输入，不启动 OpenCode，按最近 1,024 条有效记录汇总各阶段和首事件耗时的中位数与 P95。复用率按新发起的回合计算，排除工具续传。首个事件前就失败的请求没有计时记录，不能用该报告计算整体成功率。

## 环境变量

| 变量名 | 说明 |
| --- | --- |
| `OPENCODE_ACP_BIN` / `OPENCODE_BIN` | 可选，显式指定 `opencode` 可执行文件路径（默认自动探测 `PATH`、`~/.opencode/bin`、`pnpm`、`npm` 等常见安装位置）。 |
| `OPENCODE_ACP_ACCOUNTS_DIR` | 可选，覆盖多账号隔离 XDG 目录根路径（默认为 `$XDG_STATE_HOME/magpie-google-ai-plan/accounts` 或 `~/.local/state/magpie-google-ai-plan/accounts`）。 |
| `OPENCODE_ACP_CATALOG_CACHE` | 可选，覆盖默认账号的模型目录磁盘缓存 JSON 文件路径（隔离账号各自保存在其目录内的 `catalog.json`）。 |
| `OPENCODE_ACP_NO_SYSTEM_PROXY` | Windows 下设为 `1` 可禁用在未设置 `HTTPS_PROXY` / `HTTP_PROXY` 时自动继承 WinINET 系统代理（`HKCU\...\Internet Settings`）。 |
| `OPENCODE_BRIDGE_MCP_TRACE` | 可选，指定 JSONL 文件路径以记录 MCP stdio 调试追踪日志。 |
| `OPENCODE_ACP_MCP_TRANSPORT` | MCP 桥接传输方式（`auto`、`http` 或 `stdio`）。默认 `auto`：当 OpenCode CLI 声明 `mcpCapabilities.http` 时自动启用零子进程的进程内 Streamable HTTP MCP（`lib/mcp-http.mjs`），否则自动回退至 `mcp-server.mjs` stdio。 |
| `OPENCODE_ACP_MAX_PROCS` | 每个账号的并发回合及热会话上限，正整数，默认 `3`。 |
| `OPENCODE_ACP_MAX_TOTAL_PROCS` | 跨账号总上限，默认取 `6` 和单账号上限中的较大值。显式设置可低于单账号上限。 |
| `OPENCODE_ACP_MAX_QUEUE` | 单账号等待上限，默认 `16`，设为 `0` 则满载时立即拒绝。 |
| `OPENCODE_ACP_MAX_TOTAL_QUEUE` | 全局等待上限，默认 `64`，设为 `0` 禁用排队。 |
| `OPENCODE_ACP_QUEUE_TIMEOUT_MS` | 最长排队时间，默认 `30000` 毫秒。队满或超时返回 `503 queue_full` 或 `503 queue_timeout`，附 `Retry-After: 1`。排队中取消返回 `499`。 |
| `OPENCODE_ACP_INIT_TIMEOUT_MS` | ACP 初始化超时，默认 `30000` 毫秒。首次故障后允许立即重建。连续两次故障间隔不足 60 秒且中间没有完成的请求时，按账号和 CLI 退避，依次等待 1、2、4 秒，最长 30 秒。期间返回 `503 worker_backoff` 和剩余等待秒数。 |
| `OPENCODE_ACP_TIMINGS` | 设为 `1` 时在宿主标准错误流记录新建、复用或工具续传的分段毫秒数。包含初始化、排队等实际发生的步骤和首个响应事件，首事件也可能是思考或工具调用。默认关闭，不记录模型、账号或请求内容。 |
| `OPENCODE_ACP_IDLE_TTL_MS` | 空闲回收时间，默认固定 `300000` 毫秒。可指定正数，或设为 `auto` 按已完成的模型回合数调整。0 至 1 轮保留 1 分钟，2 至 4 轮保留 5 分钟，5 轮起保留 15 分钟。没有可复用历史时保留 1 分钟。工具往返不单独计数。 |
| `OPENCODE_ACP_STANDBY` | 推测性预热待机（standby）**默认关闭**（不额外占用空闲进程内存）。设为 `1`、`true`、`on` 或 `yes` 可在未达单账号与全局上限时于启动会话后预热 1 个待机进程。 |
| `OPENCODE_ACP_STANDBY_TTL_MS` | 开启 `OPENCODE_ACP_STANDBY=1` 后，待机进程的存活超时时间（毫秒，默认 `120000` 即 2 分钟）。 |
| `OPENCODE_ACP_THINKING` | 设为 `0`、`false` 或 `off` 时，响应中省略 ACP 思考片段。 |
| `OPENCODE_ACP_EFFORT` | 覆盖请求的思考档位，可设为 `minimal`、`low`、`medium`、`high`、`xhigh`、`max`、`none` 或 `off`。 |
| `OPENCODE_ACP_HISTORY_TTL_MS` | 桥接遗留会话的保留时长，单位为毫秒，默认 24 小时。设为 `0` 可禁用清理。 |
| `OPENCODE_ACP_STATE_DIR` | `made-sessions.json` 的存放目录。仅设置 `OPENCODE_ACP_ACCOUNTS_DIR` 时使用该目录下的 `.made-sessions.json`。两者均未设置时使用 `$XDG_STATE_HOME/magpie-google-ai-plan` 或 `~/.local/state/magpie-google-ai-plan`。 |
| `OPENCODE_ACP_AUTH_CACHE_MS` | 无 `kept*` 隔离备份的旧默认 CLI 账号校验缓存窗口（毫秒，默认 `300000` 即 5 分钟；过期后走 stale-while-revalidate 后台异步刷新，不阻塞请求热路径）。 |

- 拉起的 `opencode` 子进程默认注入轻量启动开关（`OPENCODE_DISABLE_FILEWATCHER=1`、`OPENCODE_DISABLE_MODELS_FETCH=1`、`OPENCODE_DISABLE_AUTOUPDATE=1`、`OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1`，支持外部环境变量显式覆盖）。纯文本无工具会话按需跳过挂载 `mcp-server.mjs`，若同会话后续轮次新增工具则自动重建带 MCP 的会话并回收旧无-MCP 会话。
- 工具声明会展开本地引用，并清洗联合类型、数组项、枚举值和 RE2 正则。桥接按 Anthropic `tool_choice` 筛选工具，并向 ACP 提示追加工具选择与结构化输出要求。
- 图片的 MIME 类型通过文件签名校验。文本文档保留正文，HTTP(S) URL 保留待读取提示。用户发送不支持的附件时返回 `400`，工具结果中的不可读附件会转换为提示文本。
- 热会话支持开头系统消息的位置变化、值脱敏、工具 ID 改写和图片省略占位符。建议请求返回空响应，子代理摘要使用独立的会话范围。
- 部分工具结果返回 `409 tool_result_mismatch`，待处理调用仍可继续。重放历史不完整时返回 `400 tool_history_incomplete` 和 `X-Magpie-No-Retry: true`。取消使会话历史失效。1.5 秒后仍未结束的请求会回收对应会话，共享进程的其他会话可以继续。
- 宿主账簿记录 ACP 会话，用于延迟清理遗留会话。Windows 退出时批量回收进程树。若当前账号的新鲜模型缓存缺少请求模型，而其他账号列出了该模型，桥接会触发故障转移。

## 开发与测试

测试工程基于 Node.js 20+ 内置测试运行器与 V8 覆盖率（`node:test`，零第三方依赖），包含单元测试、子进程/Socket 集成测试、高并发压力测试以及真实 CLI 端到端验证：

```bash
# 运行全部离线单元测试与 ACP/MCP 集成测试
npm test

# 仅运行单元测试（Anthropic 协议/Schema 清洗、多账号隔离与 OAuth、CLI 与代理探测、OpenCode 2.x 适配器）
npm run test:unit

# 仅运行集成测试（MCP stdio 桥接、ACP 会话生命周期与 TCP 控制通道、全链路 Mock ACP 故障注入）
npm run test:integration

# 运行全量离线测试并输出 V8 行/分支/函数覆盖率报告
npm run test:coverage

# 模拟并发探测、启动上限、排队、取消和热会话复用
npm run test:stress

# 检查 3 个会话在空闲和等待工具结果时能否释放请求与附件
npm run test:memory

# 双账号各 500 轮、并行工具、100 次取消与恢复，无真实模型调用
npm run test:endurance

# 可选，保持两个共享进程运行，将相同对话负载分布到 8 小时
npm run test:endurance -- --soak

# 针对本机已登录的真实 `opencode acp` 运行全模型并发压力测试
npm run test:stress:live

# 针对本机已登录的真实 `opencode acp` 运行端到端工具调用与流式多轮复用验证
npm run test:live
```

### 测试文件结构

| 文件 | 覆盖范围 |
| --- | --- |
| `test/anthropic.test.mjs` | JSON Schema 清洗（多跳/循环 `$ref`、RFC-6901 指针、深度上限）、多模态内容转换、思考档位解析、SSE 控制器与非流式 JSON 聚合 |
| `test/accounts.test.mjs` | 隔离 XDG 目录生命周期、`AsyncLocalStorage` 账号上下文、`sameAccount` 去重、`opencode auth export` JSON 解析、`startOAuthLogin`（`auto`/`code`/取消/报错/放弃清理） |
| `test/opencode-cli.test.mjs` | ANSI 剥离与认证输出解析、Windows WinINET 系统代理与 `ProxyOverride` 注入、`.cmd` 垫片解析、隔离工作区沙箱、ACP 目录探测与 TTL 缓存、进程树清理 |
| `test/opencode2.test.mjs` | OpenCode 2.x `defineProviderPlugin` 适配层（`setup` 生命周期、OAuth/API Key 鉴权、令牌续期持久化、模型缓存兜底、`wrapFetch` 请求头改写） |
| `test/mcp-server.test.mjs` | `mcp-server.mjs` JSON-RPC 2.0 stdio 分帧（>16 MiB 超大帧恢复、重复在途 ID 拦截、`notifications/cancelled`、`watch` 推送、TCP 控制故障处理） |
| `test/mcp-http.test.mjs` | `lib/mcp-http.mjs` 进程内 Streamable HTTP MCP 服务（Bearer Token 鉴权、JSON-RPC 错误码、并行 `tools/call`、`notifications/cancelled`、断连取消、SSE `notifications/tools/list_changed` 与按会话 `DELETE` 自动关闭） |
| `test/acp-session.test.mjs` | `OpencodeAcpSession` 生命周期、`classifyAcpError` 错误映射（可故障转移的 `401`/`403`、`429` `Retry-After`）、本机 TCP 控制通道 Token 鉴权、`updateTools` 同步、模型/思考档位切换、`expectedMessages` 一致性、`reapAllSessionsSync` |
| `test/bridge-mock.test.mjs` | 基于 `test/fixtures/mock-opencode-acp.mjs` 的 `/v1/messages` 与 `/v1/messages/count_tokens` 全链路集成测试（会话复用、主动空闲回收、按需预热待机与进程上限控制、多模型并行探测、同模型 `503 busy` 互斥、启动中止与异常清理、并行/交错/缺失 `tool_result`、权限沙箱、HTTP 错误透传、子进程崩溃恢复、单账号 3 槽/全局 6 槽 LRU 淘汰、浏览器 OAuth / 自动隔离 / 漂移保护 / 批量导入） |
| `test/tool-schema.test.mjs` | Schema 展开、正则兼容、Gemini 数组项、工具选择 |
| `test/media.test.mjs` | 图片、文档来源、搜索结果和工具引用 |
| `test/history.test.mjs` | 热会话历史、脱敏、图片省略和工具重放诊断 |
| `test/session-ledger.test.mjs` | Windows 进程工具和遗留会话账簿 |
| `test/pool.test.mjs` | 账号与全局并发、冷启动、取消、超时、故障恢复与计时日志 |
| `test/doctor.test.mjs` | 隔离诊断、工具握手、故障提示和信息脱敏 |
| `test/endurance.mjs` | 长会话、多账号工具往返、取消恢复和资源回收 |
| `test/memory.mjs` | 转发模拟附件后检查原始请求与 ACP 提示参数能否被垃圾回收 |
| `test/stress.mjs` | 并发压力测试脚本（默认离线高并发模式与 `--live` 真实全模型并发探测模式） |
| `test/live-e2e.mjs` | 面向真实 `opencode acp`（`google-ai-plan/*`）的端到端实测脚本 |

## 架构概览

```text
Client (Claude Code / OpenCode / Anthropic SDK)
   │  POST /v1/messages (Anthropic SSE / JSON)
   ▼
Magpie Gateway ──► magpie-gemini-acp-opencode (index.mjs)
                     ├── lib/accounts.mjs       (XDG 账号隔离、AsyncLocalStorage 上下文、OAuth 与导出解析)
                     ├── lib/anthropic.mjs      (SSE 控制器、Schema 清洗、消息摘要与历史重放)
                     ├── lib/tool-schema.mjs        (有界 Schema 展开、可空输入、Gemini 数组项和工具选择)
                     ├── lib/re2-pattern.mjs        (RE2 正则兼容处理)
                     ├── lib/media.mjs              (图片签名和文档转换)
                     ├── lib/turn-queue.mjs         (并发槽位和排队)
                     ├── lib/quota.mjs              (本地冷却与原生额度卡片)
                     ├── lib/timing.mjs             (可选分段计时)
                     ├── lib/history.mjs            (历史匹配和工具轮次恢复)
                     ├── lib/session-ledger.mjs     (遗留会话账簿、进程探测与 Windows 命令处理)
                     ├── lib/opencode-cli.mjs   (CLI 探测、登录与目录检查、跨平台进程树回收)
                     ├── lib/mcp-http.mjs       (进程内 Streamable HTTP MCP 服务，默认主传输)
                     └── lib/acp-session.mjs    (按账号共享 `opencode acp` Worker + 多会话复用)
                           ▲
                           │  本机 HTTP MCP（默认）或 TCP + stdio `mcp-server.mjs`（回退）
                           ▼
                     opencode acp（每账号 1 个共享进程，HTTP 模式下 0 个额外 MCP 子进程）
```

## 许可证

[MIT](./LICENSE)
