# Freebuff CLI Bridge for Magpie

在 Magpie 里使用 **官方 `freebuff` CLI 的每日免费额度**：插件通过 PTY 驱动本机安装的官方 CLI（交互式 TUI），把 prompt 敲进去，读 CLI 自己写下的会话记录，再把回复转成 OpenAI 兼容响应返回给 Magpie。

- 请求由**官方 CLI** 用账号自己的登录令牌发出 → 走账号每日免费额度，不触发第三方客户端 strike。
- 与直连 `/api/v1/chat/completions` 的插件不同：不直接调用模型接口，不碰服务端风控。
- **多账号轮询**：浏览器登录或粘贴 token 添加多个账号，额度用尽自动冷却并切换下一个。

## 平台支持

| 平台 | PTY 驱动 | 需要 Python |
| --- | --- | --- |
| Windows 10/11 | `cli_helper_bun.mjs`（Bun 内置 `terminal` / ConPTY） | 不需要 |
| Linux / macOS | `cli_helper.py`（Python 3 的 `pty`） | 需要 `python3` |

插件运行在 Magpie 自带的 Bun 里，按 `process.platform` 自动选择对应的 helper。

## 前提

1. 本机已安装官方 `freebuff` CLI，`freebuff --version` 可用（Windows 上是 `freebuff.exe`）。
   - 通用：`npm install -g freebuff`
   - 或从官方下载对应平台的二进制并加入 `PATH`。
2. Magpie（自带 Bun）。
3. Linux/macOS 需要 `python3`（Windows 不需要）。

CLI 路径不在 `PATH` 时，用环境变量 `FREEBUFF_CLI` 指定（如 `C:\Users\me\AppData\Roaming\npm\freebuff.cmd`）。

### 没装官方 CLI 时：自动下载

第一次请求时插件会按顺序找官方 CLI：`FREEBUFF_CLI` → 自己下载的 `~/.config/freebuff-cli-bridge/bin/freebuff(.exe)` → `PATH` 与常见安装目录。都找不到时，插件会从官方 npm 元数据取最新版本，下载官方发布包 `https://codebuff.com/api/releases/download/<version>/freebuff-<platform>-<arch>.tar.gz`，校验 `sha256` 后解压到 `~/.config/freebuff-cli-bridge/bin/` 并自动使用（Windows 用系统自带 `tar.exe` 解压，约 50MB）。

- 关闭自动下载：设 `FREEBUFF_CLI_AUTO_INSTALL=0`
- 自己指定 CLI：设 `FREEBUFF_CLI=/path/to/freebuff`
- 改下载目录：设 `FREEBUFF_CLI_BIN_DIR`
- 需要能访问 `registry.npmjs.org` 和 `codebuff.com`

## 安装与登录

```sh
# GitHub
magpie plugin add github:bbk582474-lang/freebuff-cli-bridge
# 或本地目录 / tgz
magpie plugin add ./freebuff-cli-bridge
```

登录账号（推荐浏览器登录）：

```sh
magpie plugin login freebuff-cli
```

会看到两个选项：

```text
1. Freebuff 账号（浏览器登录，推荐，可重复添加多个账号）
2. Freebuff 账号（标签 + authToken，可重复登录添加多个账号）
```

- **方式 1（浏览器登录）**：选 1，打开输出的 `https://freebuff.com/login?auth_code=...` 链接，用要添加的 `freebuff.com` 账号登录；插件轮询 `/api/auth/cli/status` 拿到 `authToken`，调 `/api/v1/me` 取邮箱，写入该账号独立的 CLI 配置目录并保存。加下一个账号就再执行一次。
- **方式 2（标签 + authToken）**：选 2，填账号标签（邮箱/备注）和该账号的 `authToken`（来自 `~/.config/manicode/credentials.json` 的 `default.authToken`）。

每个账号的数据都在自己的目录里：

```text
~/.config/freebuff-cli-accounts/<账号邮箱>/
  credentials.json      # 该账号的 authToken
  settings.json / projects/   # CLI 自己的设置和会话记录
```

Magpie 的 `plugin-auth.json` 里存成 `freebuff-cli`、`freebuff-cli#xxxxxx` 多个条目。账号身份由 token 调 `/api/v1/me` 得到的邮箱决定：同邮箱重复登录会更新同一个账号，不同邮箱才新增条目。

验证：

```sh
magpie provider test freebuff-cli freebuff
```

在 Magpie 界面里给 agent 选 `freebuff-cli/freebuff` 即可。

## 多账号轮询规则

- 账号来源：Magpie 传给插件的账号映射（`freebuff-cli`、`freebuff-cli#…`），按 `metadata.configDir` 区分每个账号的 CLI 配置目录。
- 轮询：每来一个请求，从上一个使用的账号往后取下一个“不在冷却”的账号（round-robin），成功就记住位置。
- 冷却：CLI 输出里出现限额/额度耗尽（`out of credits`、`session limit`、`rate limit`、`quota`、`freebucks`、`ip_capped` 等）→ 该账号冷却到太平洋午夜（或错误里写的 retry 时间），本次请求自动换下一个账号重试；认证错误冷却 15 分钟。所有账号都在冷却时返回 `429` 并带 `Retry-After`。
- 状态持久化：`~/.config/freebuff-cli-bridge/state.json`（`lastIndex` 和 `cooldowns`），重启 Magpie 后仍生效。
- 并发：全局串行（`maxConcurrency: 1` + 队列），一次只驱动一个 CLI 会话；多账号的作用是把各账号的每日免费额度叠加。
- 额度：每个账号独立计算——每日 25 freebucks（5 freebucks = 1 小时会话窗口，太平洋午夜重置）、每模型每日次数池、同一时间 1 个会话槽。
- `usage` 钩子会按账号显示“可用 / 冷却中（剩余分钟）”。

## 工作方式

```
Magpie agent → 网关 → 本插件 fetch()
                         └─ Windows: Bun.spawn({ terminal }) 启动 cli_helper_bun.mjs
                            Linux/macOS: python3 cli_helper.py
                              └─ PTY 启动 `freebuff --cwd <workdir> --trust-agents`
                              └─ 等待界面就绪 → 写入 prompt + 回车
                              └─ 轮询 <账号目录>/projects/<proj>/chats/<id>/chat-messages.json
                              └─ 取出 AI 消息的文本块 → NDJSON 结果
                         └─ 返回 OpenAI chat.completion（或 SSE）
```

- 同一时间只跑一个 CLI 会话（插件 `maxConcurrency: 1`，helper 里还有文件锁）。
- 每次请求是一个新的 CLI 会话；多轮上下文由插件把 `messages` 拼成一段文本传给 CLI。
- 为了让官方 CLI 认为自己跑在真实终端里（否则 Freebuff 会把请求判为「第三方程序驱动 CLI」并记 strike），helper 会：给 CLI 一个控制终端（`setsid` + `TIOCSCTTY`，让 `/dev/tty` 可用）、用两层 `bash` 作为父进程（`x-freebuff-env` 里 `p=shell;g=shell`）、回应 OSC 10/11 与 DSR 终端查询、设置 `TERM=xterm-256color` / `COLORTERM=truecolor`。
- CLI 自己会在工作目录 `~/.freebuff-cli-work`（可用 `FREEBUFF_CLI_WORKDIR` 改）里运行工具（读文件/命令等），该目录为空，避免误操作项目文件。
- 可通过环境变量调整：`FREEBUFF_CLI`（CLI 路径）、`FREEBUFF_CLI_WORKDIR`（工作目录）、`FREEBUFF_CLI_TIMEOUT_MS`（默认 240000）、`FREEBUFF_CLI_DEBUG=1`（helper 调试日志）。

## 限制

- 文本进文本出：Magpie agent 的 tool calls 不会透传给 CLI，CLI 用自己的工具在自己的工作目录里干活。
- 每次请求要拉起一次 CLI，慢（几秒到几十秒），且串行。
- 用的是你账号的每日免费额度（freebucks：25/天，5 freebucks = 1 小时会话窗口，按太平洋午夜重置；每模型另有每日次数池，同一时间 1 个会话槽）。
- 模型：当前只暴露一个 `freebuff-cli/freebuff`，使用 CLI 里当前选中的模型。
- helper 依赖官方 CLI 的界面文本（如 `Enter a coding task`）和 `chat-messages.json` 格式，CLI 大版本更新后可能需要适配。

## 排错

| 现象 | 处理 |
| --- | --- |
| `freebuff CLI not found` | 确认 `freebuff --version` 可用；不在 PATH 时设 `FREEBUFF_CLI` |
| 超时 / 没有回答 | 看 CLI 是否被限额；调大 `FREEBUFF_CLI_TIMEOUT_MS`；`FREEBUFF_CLI_DEBUG=1` 看 helper 日志 |
| 回答是 CLI 的报错 | 手动运行 `freebuff --cwd ~/.freebuff-cli-work` 看界面提示 |
| 所有账号都在冷却 | 等 `Retry-After` / 太平洋午夜重置，或再加账号 |

MIT.
