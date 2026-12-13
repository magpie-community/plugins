# magpie-antigravity-acp

> **状态说明**：作者本人目前正在日常实际使用中，目前运行稳定、没有问题。
>
> **Status**: The author is actively using this plugin in daily workflows; currently working smoothly with no known issues.

将 [`cindy-antigravity-acp`](https://github.com/makecindy/cindy-official-plugins/tree/main/cindy-antigravity-acp) 的核心能力转换为 **Magpie** 供应商模块插件（Provider ID: `agy-acp`，显示名: `Antigravity (ACP)`），可与 `@magpie-community/opencode-agy-tui-auth`（`agy-tui`）共存。

## 特性

- **纯 ACP 引擎桥接**：通过本地 `agy acp`（Agent Client Protocol）向 Magpie 暴露标准 OpenAI Chat Completions 接口（流式 SSE 与非流式 JSON，含 `reasoning_content`、`usage`、多模态内联图片/音频与思考档位 `variants`）。
- **独立目录多账号 Google OAuth（文件令牌隔离）**：每个账号使用独立隔离目录（`~/.local/state/magpie-antigravity-acp/accounts/<id>`，可通过 `AGY_ACP_STATE_DIR` 覆盖），通过 `agy acp --login` 粘贴授权码登录；启用 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` 将凭证保存在账号目录内，不触碰本机 `~/.gemini`，也不会触发 macOS 钥匙串弹窗。
- **保留 `agy` 原生系统上下文 + `PreToolUse` 工具闸门**：以 `agy` 默认 Agent 运行（规避自定义 Agent 4 倍配额消耗），完全保留 `agy` 原生的系统提示词与官方内置技能（不写入 `AGENTS.md`、`.agents/skills.json` 或 `--agent`），同时通过隔离 `HOME` 避免加载用户个人 `~/.agents/skills`。仅在隔离工作目录 `.agents/hooks.json` 中挂载 fail-closed `PreToolUse` hook（[tool-gate.mjs](src/tool-gate.mjs)）拦截原生工具执行（并精确校验懒加载 `call_mcp_tool` 的 `ServerName`）。
- **嵌入式本地 HTTP MCP 工具桥接**：将 OpenAI `tools` / `tool_choice` 自动转为本地回环 Streamable HTTP MCP 服务（含 Gemini JSON Schema 清洗、`>64` 字符工具名映射与挂起/续接），同时放行 `mcp(magpie/*)` 权限请求，使工具调用平稳交由上游 ADE/客户端执行。
- **超长上下文分片写入（>180 KB SQLite Seeding）**：当上游 ADE 注入超长 `system` 提示词或长对话历史超过 `agy` 单步 192 KB 限制时，自动按 UTF-8 字节安全分片写入隔离账号的 SQLite 对话库并通过 `session/resume` 载入，避免末尾用户问题被截断，完整利用 1M 上下文窗口。
- **多轮会话接续**：连续对话默认尝试通过 `session/resume` / `session/load` 接续上一个 ACP 会话以复用上下文缓存；系统提示词变更或历史分叉时自动回退重建。
- **额度查询与错误分类**：支持 `agy usage --output-format json` 刷新账号额度与池子窗口，提取 Google 账号验证链接（`VALIDATION_REQUIRED`）并分类额度耗尽重置时间、过载与代理网络错误。

## 安装与登录

1. 安装 [Antigravity CLI (`agy`)](https://antigravity.google)（需 `>= 1.5.19`，推荐 `>= 1.5.26`）。
2. 在 Magpie 中安装本插件：

```sh
magpie plugin add github:raiscui/magpie-antigravity-acp
```

如果是本地源码开发调试，也可以直接挂载仓库目录：

```sh
magpie plugin add /path/to/magpie-antigravity-acp
```

3. 登录账号（或直接在 Magpie 桌面端 **Providers → 添加供应商 → Antigravity (ACP)** 中点击「使用 Google 登录」）：

```sh
magpie plugin login agy-acp
```

> **模型选择建议**：在接入外部 ADE（如 `pi` / Claude Code）时，建议选择直选模型（如 `Gemini 4 Neon`、`Claude Opus 5.5`）；`Orchestrator` 系列为 `agy` 内置多步编排器，不支持调节思考档位。

## 插件开关与环境变量

Magpie 插件选项（可在插件设置或 `magpie plugin options` 中调整）：

- `session_carry`（默认 `true`）：连续回合自动通过 ACP `session/resume` 复用上下文缓存。
- `use_g1_credits`（默认 `false`）：订阅额度耗尽后是否允许消耗付费 Google AI credits。

可选环境变量：

- `AGY_PATH`：指定 `agy` 可执行文件绝对路径。
- `AGY_ACP_STATE_DIR`：自定义独立账号状态目录（默认 `~/.local/state/magpie-antigravity-acp`）。
- `AGY_ACP_CARRY=0`：全局关闭多轮 ACP 会话接续。
- `AGY_ACP_SEED=0`：禁用超长上下文 SQLite 分片写入（回退为裁剪摘要保留末尾用户消息）。
- `AGY_ACP_TURN_TIMEOUT_MS`：单轮请求超时（默认 `900000` ms / 15 分钟）。
- `AGY_ACP_PARK_TIMEOUT_MS`：工具调用挂起等待超时（默认 `3600000` ms / 1 小时）。
- `AGY_ACP_MAX_PARKED`：最大并发挂起工具轮数（默认 `32`）。

## 测试

```sh
node --test test/*.test.mjs
```

## 致谢

核心 ACP 协议适配、隔离目录与错误分类设计参考并转换自 [`cindy-antigravity-acp`](https://github.com/makecindy/cindy-official-plugins/tree/main/cindy-antigravity-acp) 与 `@magpie-community/opencode-agy-tui-auth`。
