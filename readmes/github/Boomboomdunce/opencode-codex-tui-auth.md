# opencode-codex-tui-auth (`codex-tui`)

[English → README.en.md](README.en.md)

Magpie / OpenCode 供应商插件：通过官方 `codex app-server`（Codex TUI 同款底层 Rust 引擎）以隔离账号目录驱动 ChatGPT Codex 模型，使 **omp、pi、Claude Code、OpenCode** 等任意客户端都能通过 Magpie 网关使用 ChatGPT 模型，同时保留原生工具调用、流式思考摘要与多轮缓存续接。

## 核心特性

- **任意客户端可用**：向 Magpie 暴露标准 OpenAI 兼容协议（`@ai-sdk/openai-compatible`），无客户端白名单限制。
- **零 PTY 抓取、零内置工具污染**：直接对接官方 `codex app-server --listen stdio://` JSON-RPC 2.0 协议，启用 `isolatedDynamicTools: true`：
  - 上游只接收调用方自己的系统提示词与工具清单，不混入 Codex 内置 shell / patch 工具；
  - 客户端工具通过原生 `dynamicTools` + `item/tool/call` 双向回调原名透传（保留名如 `exec`/`wait` 自动透明映射还原）；
  - 挂起等待工具结果期间保持原会话与上游 WebSocket 连接，最大限度保留服务端 Prompt Cache；
  - 冷启动或跨账号回放时通过 `thread/inject_items` 注入完整对话历史与工具记录，无粘贴长度限制。
- **每账号独立隔离**：每个登录账号拥有独立的 `CODEX_HOME`（`~/.local/state/codex-tui/accounts/<id>`），隔离 `auth.json`、`installation_id` 与本地状态，并自动继承 Magpie 配置的每账号代理。
- **多种登录方式**：
  1. **ChatGPT 设备码登录（推荐 VPS / 无头服务器）**：`account/login/start` (`chatgptDeviceCode`)；
  2. **本机浏览器 OAuth 登录**：`account/login/start` (`chatgpt`)；
  3. **导入现有 `~/.codex/auth.json`**：支持直接粘贴或通过 Magpie 文件导入。
- **原生模型目录与额度查询**：调用 `model/list` 自动暴露模型及思考档位（`low`/`medium`/`high`/`xhigh`/`max`/`ultra`/`persistent`），调用 `account/rateLimits/read` 向 Magpie 返回实时配额窗口。
- **CLI 自动检测与安装**：要求官方 `codex` CLI ≥ `0.180.0`；缺失时支持经 Magpie 插件 `auth.cli` 自动从 npm 下载对应平台二进制。

## 安装与使用

### 在 Magpie 中安装

```bash
magpie plugin add /path/to/opencode-codex-tui-auth
# 或从 GitHub 安装：
magpie plugin add github:Boomboomdunce/opencode-codex-tui-auth
```

安装后在 **供应商 → 添加 → Codex (codex TUI)** 中完成登录，即可在 omp / pi / Claude Code / OpenCode 等任意客户端选用 `codex-tui/<model>`。

### 环境变量（可选）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `CODEX_PATH` | 自动查找 | 显式指定 `codex` 可执行文件路径 |
| `CODEX_TUI_STATE_DIR` | `~/.local/state/codex-tui` | 隔离账号目录与托管二进制存放路径 |
| `CODEX_TUI_ORIGINATOR` | `codex_cli_rs` | 发送给 `codex app-server` 的 `clientInfo.name` |
| `CODEX_TUI_ISOLATION` | `auto` | `auto` \| `isolated` \| `standard` |
| `CODEX_TUI_REASONING_SUMMARY` | `auto`（启用思考时） | 思考摘要模式：`auto` \| `concise` \| `detailed` \| `none` |
| `CODEX_TUI_BASE_INSTRUCTIONS` | 空 | 若设置，固定作为 `baseInstructions`，客户端 system prompt 归入 `developerInstructions` |
| `CODEX_TUI_DAEMON_IDLE_MS` | `600000` (10m) | 账号空闲后自动退出常驻 `codex app-server` 的时间 |
| `CODEX_TUI_PARK_TIMEOUT_MS` | `1800000` (30m) | 等待客户端回传工具结果的最长挂起时间 |
| `CODEX_TUI_TURN_TIMEOUT_MS` | `900000` (15m) | 单步生成的最长超时时间 |

## 开发与测试

零外部运行时依赖，同时兼容 Node.js ≥ 22 与 Bun：

```bash
npm run check
npm test
bun test test/*.test.mjs
```

## 许可

MIT
