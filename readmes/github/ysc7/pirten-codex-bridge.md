# pirten-codex-bridge

一个 **Magpie provider 插件**：把 Magpie 收到的请求交给本机 **Codex CLI** 执行，再经 `codex-universal-proxy` 发往 Pirten。

它解决的不是“再写一个 API 转发”，而是让 Magpie 能复用 **Codex CLI 的会话、工具调用和长任务能力**，同时把 API Key、多账号、压缩模型、交接和代理守护都放在 Magpie 里管理。

## 它做了什么

```text
客户端（Cherry Studio / OpenCode / 其他 OpenAI/Anthropic 客户端）
        │
        ▼
Magpie gateway
        │
        ▼
pirten-codex 插件
        │  Codex app-server 协议
        ▼
Codex CLI
        │  HTTP
        ▼
codex-universal-proxy (默认 127.0.0.1:11436)
        │
        ▼
api.pirten.com
```

### 1. Provider 接入
- 在 Magpie 中注册供应商 `pirten-codex`。
- 默认模型：`gpt-6.3-astra`（显示名 `Pirten GPT-6.3 Astra (Codex CLI)`）。
- 支持 **OpenAI Chat Completions**、**OpenAI Responses**、**Anthropic Messages** 三种请求格式。
- 支持流式（SSE）和非流式响应。

### 2. Codex CLI 会话
- 按 Magpie 会话（`session` / 会话头 / 请求内容）复用 Codex thread。
- 自动检测过期会话并新开 thread。
- 支持 Codex 的 `turn`、`tool`、`tool_result` 续跑和长任务多轮执行。
- 会话状态保存在 `$PIRTEN_CODEX_HOME/threads.json`。

### 3. 工具调用桥
- Codex 通过 `ide_tools` MCP server 发起工具调用。
- 插件把 `mcpServer/elicitation` 工具请求转换成客户端可执行的 `tool_call`。
- 客户端执行 shell / patch / read_file 等工具后，把 `tool_result` 回传给 Codex。
- `tool-gate.mjs` 作为 Codex `PreToolUse` hook，只允许 `ide_tools` 相关工具，避免 Codex 在本机直接执行其他命令。

### 4. 自动交接（长会话）
- 达到 `handoff_responses`（默认 80 轮）或 `handoff_tokens`（默认 200K）时：
  - 先向当前轮注入交接提醒；
  - 需要切换时写入/读取 `HANDOFF.md`；
  - 自动新开 Codex thread 并注入交接内容继续执行。
- 交接内容优先级：
  1. 工作区已有的 `HANDOFF.md`；
  2. 用压缩模型从完整历史生成的摘要；
  3. 以上都不可用时回退到模板。
- 默认在上下文达到阈值的约 82% 时追加中途提醒。

### 5. 压缩模型
- 通过插件 Options 的 `compress_model` 指定压缩/交接摘要模型。
- `compress_models` 可配置回退列表。
- 新会话历史超过 `compress_threshold_chars`（默认 100K 字符）时自动压缩。
- 不配置 `compress_model` 时跳过自动压缩，直接发送完整历史。

### 6. 多 API Key 账号
- 使用 Magpie 的供应商账号机制。
- 在「供应商 → pirten-codex」里可以添加多个 API Key。
- 按 Magpie 的账号顺序、首选和失败切换逻辑使用；一个 Key 失败时可切到下一个。
- 不保存、不读取 Pirten 官网的 `refresh_token` / `auth_token`。

### 7. 代理守护
- 插件启动时检查 `codex-universal-proxy`，未运行则自动拉起。
- 每 60 秒做一次存活检查，掉线自动重启。
- 代理 stdout/stderr 写入 `$PIRTEN_CODEX_HOME/codex-universal-proxy.log`。
- 首次启动会自动生成默认 preset：
  `$PIRTEN_CODEX_HOME/codex-universal-proxy/presets/pirten.toml`
  默认上游 `https://api.pirten.com/v1`；已有文件不会覆盖。

### 8. 错误透传
- 上游 403/429 等错误会把真实原因带给客户端（例如账号暂停、额度用完、客户端不支持），而不是只返回笼统的 502。
- Codex 重试期间也会保留最后一次错误详情。

### 9. 桥状态
- 每个响应末尾会附加一段状态块，包含：
  - 当前会话、thread、客户端、工作目录；
  - 模型、key 尾号；
  - 助手+工具轮数、用户消息数、请求次数；
  - 上下文 token 用量和剩余；
  - 本地达标估算；
  - 下一消息行为、交接状态、最后活跃时间。
- 状态块只用于调试/观察，不影响模型内容。

## 安装

### 方式 A：Magpie 直接安装

```bash
magpie plugin add github:ysc7/pirten-codex-bridge
```

### 方式 B：下载 Release ZIP

1. 打开 Release 页面下载 `pirten-codex-bridge-0.1.0.zip`。
2. 解压后把 `pirten-codex-bridge` 目录放到 Magpie 的插件目录。
3. 在 Magpie 里启用插件。

### 方式 C：本地路径安装

```bash
magpie plugin add /path/to/pirten-codex-bridge
```

安装后打开 Magpie → **供应商 → pirten-codex**，可以选择：

- **Pirten 账号 Token 登录（推荐）**：粘贴浏览器 localStorage 的 `auth_token`、`navigator.userAgent`（会话绑定需要）和可选 `refresh_token`，插件通过 `curl_cffi` 调 `/api/v1/keys` 自动获取可用 API Key；
- **Pirten 账号登录（邮箱+密码）**：插件通过 `curl_cffi` 调登录接口；但 Pirten 登录接口目前要求 Cloudflare Turnstile，服务器端可能无法通过，失败时请改用 Token 登录；密码只用于本次登录，不保存；
- **Pirten API Key**：手动粘贴 API Key。

账号登录需要在运行 Magpie 的环境安装 Python 3 与 `curl_cffi`（`pip install curl_cffi`，或设置 `PIRTEN_PYTHON` / `PIRTEN_PYTHONPATH`）。

## 依赖

| 依赖 | 说明 |
|---|---|
| Magpie | 需要支持 provider 插件和 plugin host |
| Codex CLI | 默认从 `PATH` 或 `~/.local/bin/codex`、`/usr/local/bin/codex`、`/usr/bin/codex` 查找；已用 `codex-cli 0.180.0` 测试 |
| `codex-universal-proxy` | 默认从 `PATH` 或 `~/.local/bin`、`/usr/local/bin`、`/usr/bin` 查找 |
| Node.js | `mcp-server.mjs` / `tool-gate.mjs` 使用；默认 `node`，可用 `PIRTEN_NODE_BIN` 指定 |
| Pirten API Key | 在 Magpie 供应商页登录，不要写进仓库 |

## 环境变量（可选）

不设置时插件会自动查找；需要自定义时再设置：

```bash
export PIRTEN_CODEX_HOME="$HOME/.codex-pirten-bridge"
export PIRTEN_CODEX_BIN="$(command -v codex)"
export PIRTEN_PROXY_BIN="$(command -v codex-universal-proxy)"
export PIRTEN_PROXY_PORT=11436
export PIRTEN_PROXY_PRESET=pirten
export PIRTEN_NODE_BIN="$(command -v node)"
```

## 插件 Options

在「插件 → 已安装 → pirten-codex-bridge → Options」填写 JSON：

```json
{
  "compress_model": "group/your-model-id",
  "compress_models": [],
  "handoff_responses": 80,
  "handoff_tokens": 200000,
  "compress_threshold_chars": 100000
}
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `compress_model` | 空 | HANDOFF/自动压缩首选模型；不填则跳过自动压缩 |
| `compress_models` | `[]` | 可选回退列表（数组或逗号分隔字符串） |
| `handoff_responses` | `80` | 助手+工具轮数阈值 |
| `handoff_tokens` | `200000` | 上下文 token 阈值 |
| `compress_threshold_chars` | `100000` | 新会话历史超过该字符数时触发自动压缩 |

> `compress_model` 的值必须是目标 Magpie 里实际存在的模型或路由组 ID，例如 `group/deepseek-v4.1-flash-1017`；不同电脑的路由组可能不同。

## Pirten 看板

在 Magpie → 供应商 → pirten-codex 的编辑页下方有「Pirten 看板」面板：

- 填写 `auth_token` 和浏览器 `User-Agent`（保存在本机插件 Options）；
- 显示账号邮箱/用户名/余额/并发/状态；
- 显示 API Key 列表，可显示/隐藏、复制；
- 显示平台通过率、合格/已判、档位、并发和最近判定记录；
- 每 5 分钟自动刷新，也可点「刷新」。

## 已知限制

- **不包含官网账号登录**：只支持 API Key；不处理 Pirten 官网的登录/通过率/refresh_token。
- **Magpie 网关脱敏看不到 Codex 直连段**：Codex CLI → `codex-universal-proxy` 是直连，Magpie 的网关脱敏/中间件无法覆盖这一段。
- **Pirten 平台限制**：请遵守 Pirten 的单会话调用次数、上下文长度和通过率规则；避免短会话刷量或频繁探测。
- **跨平台**：Linux/macOS 兼容性最好；Windows 原生环境需要自行处理路径、TOML 转义和 Node 路径，建议 WSL 或 Linux 容器。
- **Codex 版本**：依赖 Codex app-server 协议，已测试 `codex-cli 0.180.0`；其他版本可能需要适配。
- **工具结果大小**：目前不对 tool_result 做截断，超大输出会快速消耗上下文并触发交接。

## 开发

```bash
# 语法/打包检查（需要 Bun）
bun build index.mjs --outfile /tmp/pirten-check.mjs
```

核心文件：

```text
index.mjs        插件主体
mcp-server.mjs   ide_tools MCP server
tool-gate.mjs    Codex PreToolUse hook
package.json     Magpie 插件清单
```

## 许可证

MIT
