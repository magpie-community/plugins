# <img src="./assets/icon.svg" width="38" height="38" align="absmiddle" alt="magpie-gemini-acp-opencode icon" /> magpie-gemini-acp-opencode

[English](./README.md) | **简体中文**

一个面向 [Magpie](https://github.com/magpie-ai) 的本地供应商插件（Provider ID：`opencode-acp`），将 Anthropic Messages API 请求（`/v1/messages` 流式 SSE 与非流式 JSON、`/v1/messages/count_tokens`）桥接到本机已登录的 [OpenCode](https://opencode.ai) CLI（ACP 模式：`opencode acp`），从而让 Claude Code、OpenCode 及任何接入 Magpie 网关的 Anthropic 兼容客户端直接调用 Google AI Plan（`google-ai-plan/*`）模型。

## 核心特性

- **多账号隔离与零凭据抓取** — 参考 `@magpie-community/opencode-agy-cli-auth` 的设计，认证与配额交由 `opencode` CLI 托管。支持三种接入方式：绑定本机默认 CLI 登录（新增第二个本机账号时自动导出并隔离到独立 XDG 目录）、通过临时 `opencode serve` 发起浏览器 Google OAuth 添加独立账号（存放在 `~/.local/state/magpie-opencode-acp/accounts/<profileId>`），以及批量导入 `opencode auth export google-ai-plan` 导出的 JSON。内置基于 Google `sub` / `profileId` / `email` / `credentialId` 的账号去重（`auth.same`）与默认账号漂移校验。
- **按账号动态发现模型与思考档位** — 通过探测 `opencode acp` 的 `session/new` 与 `session/set_config_option` 自动发现各账号可用的全部 `google-ai-plan/*` 模型及其支持的思考强度（`minimal`、`low`、`medium`、`high`、`xhigh`），支持按账号独立磁盘缓存（24 小时 TTL）与静态兜底列表。
- **基于 MCP 的完整客户端工具桥接** — 为每个隔离的 ACP 工作目录自动挂载轻量级 stdio MCP 桥接服务（`mcp-server.mjs`），同时通过权限配置沙箱化禁用 OpenCode 内置工具（`"*": "deny"`、`"bridge*": "allow"`）。当模型触发客户端工具调用时，自动以 `stop_reason: "tool_use"` 暂停 SSE 流，并在客户端返回 `tool_result`（含 base64 图片等多模态内容及 `<system-reminder>` 附加上下文）后无缝续接。
- **Gemini 兼容的 JSON Schema 清洗** — 递归展开本地 `#/...` `$ref` 引用（含环路检测与深度保护），将 `const` 转为 `enum`，归一化元组 `items`，保证数组具有合法类型化的 `items`，并移除悬空 `required` 字段，避免复杂客户端工具定义触发 Gemini `400` 校验错误。
- **按账号隔离的有状态会话池、多轮热复用与多模型并发探测** —
  - 会话池、并发锁与模型目录均按账号隔离，避免共享 `x-magpie-session` 请求头时发生跨账号串号；同一账号同一会话的多轮对话（无论客户端保留还是剥离 `thinking` 块）及会话内切换模型均可直接复用热 ACP 进程，并动态同步工具列表变更（`notifications/tools/list_changed`）。
  - 按系统提示词隔离主会话与标题/摘要等辅助请求。
  - 针对 Magpie 界面点击「测试模型」等**多模型并发开场探测**场景，按目标模型自动分槽并在锁外并行冷启动，彻底避免误报 `503 busy`；同一模型的重复并发开场或非开场并发请求仍保持严格的 `503 busy` 互斥保护。
  - 公平配额限制：单账号空闲会话池上限 **16** 槽、全局上限 **64** 槽（LRU 淘汰 + 超容并发结束后的自动回落裁剪），防止单个账号突发流量挤占其他账号的热会话，并在 Windows / macOS / Linux 上安全回收整棵子进程树。
- **面向多账号故障转移的流前 HTTP 状态码映射** — 在下发 HTTP `200` SSE 响应头之前提前分类并透传 `401`（`X-Magpie-Sign-In: expired`，不下发 `X-Magpie-No-Retry` 以便 Magpie 自动切换账号）、`403`（订阅停用/区域受限等，可切换账号重试）、`429`（自动解析 `Retry-After`）、`503`、`400`（`X-Magpie-No-Retry: true`）与 `502` 错误。

## 环境要求

1. 已安装 **OpenCode CLI v2.5+** 并完成 Google AI 订阅登录：
   ```bash
   opencode auth login
   opencode auth list
   ```
2. 本机已安装 **Magpie**（运行测试需要 Node.js 20+）。

## 在 Magpie 中安装

可直接从 Magpie 插件市场或命令行安装：

```bash
magpie plugin add @magpie-community/opencode-gemini-acp-auth
magpie plugin login opencode-acp
magpie plugin list
magpie models
```

开发调试时也可从本地目录加载：

- **macOS / Linux**：`~/.config/magpie/local-plugins/opencode-acp-auth`
- **Windows**：`%USERPROFILE%\.config\magpie\local-plugins\opencode-acp-auth`

```bash
magpie plugin add ~/.config/magpie/local-plugins/opencode-acp-auth
```

完成后，即可在 Claude Code、Codex 或其他指向 Magpie 网关的客户端中选择 `opencode-acp/<model-id>`（例如 `opencode-acp/gemini-4-neon`、`opencode-acp/gemini-4-hydrogen`）。

### 修改代码后重载本地插件

无需重启整个 Magpie 主程序，直接开关插件即可触发插件宿主平滑重载：

```bash
# macOS / Linux
magpie plugin off ~/.config/magpie/local-plugins/opencode-acp-auth
magpie plugin on ~/.config/magpie/local-plugins/opencode-acp-auth

# Windows (PowerShell)
magpie plugin off "$env:USERPROFILE\.config\magpie\local-plugins\opencode-acp-auth"
magpie plugin on "$env:USERPROFILE\.config\magpie\local-plugins\opencode-acp-auth"
```

## 多账号管理

在 Magpie 供应商面板点击「添加另一个密钥」或执行 `magpie plugin login opencode-acp` 时，支持三种多账号接入方式：

1. **使用 Google 登录（优先复用本地 OpenCode）**：优先绑定当前本机已登录的 `opencode` CLI 账号，并自动维护一份隔离备份（`kept*`），即使后续在终端切换或退出本机 CLI 账号也不会影响 Magpie 正常调用。若本机 CLI 尚未登录，会直接拉起浏览器 Google OAuth 完成登录，无需先手动执行 `opencode auth login`。若 Magpie 中已存在另一个默认本机账号，会自动把当前 `google-ai-plan` 凭据导出到独立隔离的 XDG 目录（同一账号重复隔离时原地复用已有目录），避免相互覆盖。
2. **浏览器登录添加 Google AI 订阅账号**：在全新的隔离 XDG 目录（`~/.local/state/magpie-opencode-acp/accounts/<profileId>`）中启动临时 `opencode serve` 发起浏览器 Google OAuth，自动为 Google 授权链接追加 `prompt=select_account` 方便直接切换账号，并在同一账号重新登录成功后自动清理被替换的旧隔离目录。
3. **批量 JSON 导入**：在 Magpie 导入入口粘贴或选择 `opencode auth export google-ai-plan`（或 `opencode auth export`）导出的 JSON，插件会自动筛选 `google-ai-plan` 凭据、去重并逐一导入独立隔离目录；重复导入同一账号时自动原地复用原目录更新凭据。

全部登录与导入流程均全链路透传 Magpie 的取消信号（`AbortSignal`），中途取消会立即终止临时 `opencode serve` / CLI 子进程并清理未完成的隔离目录。各账号在运行时完全隔离 XDG 目录、模型目录缓存以及 16 槽热会话池（全局最多 64 槽）。当某一账号返回 `401`（含无可用备份时的本机 CLI 切号漂移检测）、`403` 或 `429`（带 `Retry-After`）时，Magpie 可平滑故障转移至其他可用账号。

## 环境变量

| 变量名 | 说明 |
| --- | --- |
| `OPENCODE_ACP_BIN` / `OPENCODE_BIN` | 可选，显式指定 `opencode` 可执行文件路径（默认自动探测 `PATH`、`~/.opencode/bin`、`pnpm`、`npm` 等常见安装位置）。 |
| `OPENCODE_ACP_ACCOUNTS_DIR` | 可选，覆盖多账号隔离 XDG 目录根路径（默认为 `$XDG_STATE_HOME/magpie-opencode-acp/accounts` 或 `~/.local/state/magpie-opencode-acp/accounts`）。 |
| `OPENCODE_ACP_CATALOG_CACHE` | 可选，覆盖默认账号的模型目录磁盘缓存 JSON 文件路径（隔离账号各自保存在其目录内的 `catalog.json`）。 |
| `OPENCODE_ACP_NO_SYSTEM_PROXY` | Windows 下设为 `1` 可禁用在未设置 `HTTPS_PROXY` / `HTTP_PROXY` 时自动继承 WinINET 系统代理（`HKCU\...\Internet Settings`）。 |
| `OPENCODE_BRIDGE_MCP_TRACE` | 可选，指定 JSONL 文件路径以记录 MCP stdio 调试追踪日志。 |
| `OPENCODE_ACP_MAX_PROCS` | 每个账号的 ACP 热会话进程上限，正整数，默认 16。 |
| `OPENCODE_ACP_MAX_TOTAL_PROCS` | 所有账号的 ACP 热会话进程上限，正整数，默认 64，且不低于单账号上限。 |
| `OPENCODE_ACP_THINKING` | 设为 `0`、`false` 或 `off` 时，响应中省略 ACP 思考片段。 |
| `OPENCODE_ACP_EFFORT` | 覆盖请求的思考档位，可设为 `minimal`、`low`、`medium`、`high`、`xhigh`、`max`、`none` 或 `off`。 |
| `OPENCODE_ACP_HISTORY_TTL_MS` | 桥接遗留会话的保留时长，单位为毫秒，默认 24 小时。设为 `0` 可禁用清理。 |
| `OPENCODE_ACP_STATE_DIR` | `made-sessions.json` 的存放目录。仅设置 `OPENCODE_ACP_ACCOUNTS_DIR` 时使用该目录下的 `.made-sessions.json`。两者均未设置时使用 `$XDG_STATE_HOME/magpie-opencode-acp` 或 `~/.local/state/magpie-opencode-acp`。 |
| `OPENCODE_ACP_AUTH_CACHE_MS` | 无 `kept*` 隔离备份的旧默认 CLI 账号校验缓存窗口（毫秒，默认 `300000` 即 5 分钟；过期后走 stale-while-revalidate 后台异步刷新，不阻塞请求热路径）。 |

- 拉起的 `opencode` 子进程默认注入轻量启动开关（`OPENCODE_DISABLE_FILEWATCHER=1`、`OPENCODE_DISABLE_MODELS_FETCH=1`、`OPENCODE_DISABLE_AUTOUPDATE=1`、`OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1`，支持外部环境变量显式覆盖）。纯文本无工具会话按需跳过挂载 `mcp-server.mjs`，若同会话后续轮次新增工具则自动重建带 MCP 的会话并回收旧无-MCP 会话。
- 工具声明会展开本地引用，并清洗联合类型、数组项、枚举值和 RE2 正则。桥接按 Anthropic `tool_choice` 筛选工具，并向 ACP 提示追加工具选择与结构化输出要求。
- 图片的 MIME 类型通过文件签名校验。文本文档保留正文，HTTP(S) URL 保留待读取提示。用户发送不支持的附件时返回 `400`，工具结果中的不可读附件会转换为提示文本。
- 热会话支持开头系统消息的位置变化、值脱敏、工具 ID 改写和图片省略占位符。建议请求返回空响应，子代理摘要使用独立的会话范围。
- 部分工具结果返回 `409 tool_result_mismatch`，待处理调用仍可继续。重放历史不完整时返回 `400 tool_history_incomplete` 和 `X-Magpie-No-Retry: true`。取消会使会话历史失效，子进程在 1.5 秒内未响应则会终止。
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

# 运行高并发离线压力测试（5 模型多波并发探测、16 槽饱和与 24 并发超容回落、竞态中止、多轮热复用）
npm run test:stress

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
| `test/acp-session.test.mjs` | `OpencodeAcpSession` 生命周期、`classifyAcpError` 错误映射（可故障转移的 `401`/`403`、`429` `Retry-After`）、本机 TCP 控制通道 Token 鉴权、`updateTools` 同步、模型/思考档位切换、`expectedMessages` 一致性、`reapAllSessionsSync` |
| `test/bridge-mock.test.mjs` | 基于 `test/fixtures/mock-opencode-acp.mjs` 的 `/v1/messages` 与 `/v1/messages/count_tokens` 全链路集成测试（会话复用、多模型并行探测、同模型 `503 busy` 互斥、启动中止与异常清理、并行/交错/缺失 `tool_result`、权限沙箱、HTTP 错误透传、子进程崩溃恢复、单账号 16 槽/全局 64 槽 LRU 淘汰、浏览器 OAuth / 自动隔离 / 漂移保护 / 批量导入） |
| `test/tool-schema.test.mjs` | Schema 展开、正则兼容、Gemini 数组项、工具选择 |
| `test/media.test.mjs` | 图片、文档来源、搜索结果和工具引用 |
| `test/history.test.mjs` | 热会话历史、脱敏、图片省略和工具重放诊断 |
| `test/session-ledger.test.mjs` | Windows 进程工具和遗留会话账簿 |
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
                     ├── lib/history.mjs            (历史匹配和工具轮次恢复)
                     ├── lib/session-ledger.mjs     (遗留会话账簿、进程探测与 Windows 命令处理)
                     ├── lib/opencode-cli.mjs   (CLI 探测、登录与目录检查、跨平台进程树回收)
                     └── lib/acp-session.mjs    (与 `opencode acp` 的 stdio JSON-RPC + 本机 TCP 控制服务)
                           ▲
                           │  localhost TCP (随机 Token 鉴权的 list / watch / call)
                           ▼
                     mcp-server.mjs (由 `opencode acp` 启动的 stdio MCP Server `bridge`)
```

## 许可证

[MIT](./LICENSE)
