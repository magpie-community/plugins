# Capy 助手 for magpie

把 Capy AI 接进 magpie 的 provider 插件（provider id：`capy`），基于 Capy 桌面端 0.14.1 协议对齐。

> ⚠ **风险提示**：非官方逆向客户端。参考实现 `baiz329/magpie-capy-server` 的作者已报告 Capy 账号被封。请只用小号，自行评估并承担风险。

| 项目 | 说明 |
|---|---|
| 支持系统 | Windows、Linux（CI 实测），macOS（仅模拟验证） |
| 登录方式 | 浏览器登录 / 两框 Cookie / 本机导入（仅 Windows） |
| 模型 | 77 条静态快照 + 2 条免费广告模型；登录后跟随账号目录 |
| 对话 | realtime WebSocket 优先，失败回退公共 SSE；线程复用与子代理隔离 |
| 兼容层 | OpenAI Chat Completions / Responses API、原生 SSE、工具调用桥、图片/PDF 附件 |
| 机器工具 | 默认 `full`，可设 `files` 或 `off`；SSRF 防护、路径约束、日志脱敏 |

## 功能

- **登录**支持 Chrome、Edge、Chromium、Brave，也可粘贴 Cookie（支持 Cookie-Editor JSON）。Windows 还可从本机 Capy 客户端导入。
- **协议对齐**：桌面端 UA、五项 client features、32-hex client id、IANA 时区、设备隧道 hello、持久化 `installId` 与硬件信息。
- **对话与线程**：realtime 优先；未产出内容前失败自动回退公共 SSE；按账号/组织/模型/工作区/客户端指纹复用 Capy 线程并持久化，子代理各自隔离；支持 `previous_response_id` 与 `conversation`。
- **工具调用**：客户端工具通过 JSON 信封执行；Capy 原生设备工具经 hold/settle 工具桥挂起并映射为客户端 `tool_calls`，结果回填后同 jam 继续。
- **项目与工作区**：未配置时按 `x-magpie-work-dir` 自动匹配 Capy 项目与已链接工作区；也可用环境变量固定。
- **广告模型续跑**：`wait-on-ads`（或 `MAGPIE_CAPY_WAIT_ON_ADS=1`）在广告校验时后台加载线程页并保活等待，完成后自动续跑；`open-on-ads` 仅手动打开。
- **额度与目录**：余额、Token、无头设备三条额度窗口；按 Capy 账号目录上下架；免费模型只按厂商声明。
- **无签到**：Capy 没有每日签到，`checkin` 返回 `inactive`。

## 模型

静态快照含 Anthropic / OpenAI / Google / DeepSeek / Z.ai / xAI / Mistral / Meta / Qwen / Xiaomi 等发行商；登录后以账号实际目录为准，并按计费渠道提供上下文窗口（如 GPT-5.6 Sol：Codex 订阅 400K，Capy 点数 / GitHub Copilot 1.05M）。

| 发行商 | 代表模型 |
|---|---|
| Anthropic | `anthropic/claude-fable-5`、`anthropic/claude-opus-4-6` |
| OpenAI | `openai/gpt-5.4` 等 |
| DeepSeek | `deepseek/deepseek-v4.1-flash-ads`（免费广告） |
| Z.ai | `zai/glm-5.3-flash-ads`（免费广告） |
| Particle | `particle/particle-1`（厂商声明免费） |

广告版仅供支持地区的 Capy 网页和桌面应用使用。价格见 [Capy 模型与价格](https://docs.capy.ai/models-and-pricing)。

## 登录

在 magpie 的供应商卡片选择 `Capy 助手`。Windows 提供以下三种方式，macOS 和 Linux 从浏览器登录开始。

1. **本机导入**（仅 Windows）：读取 `%APPDATA%\Capy` 凭据，用 DPAPI 解出 AES key 后解密 `clientJwt`，不启动桌面端。
2. **浏览器登录**：启动临时 Chromium profile 打开 Capy 登录页，经 CDP 读取 Clerk 会话与 Cookie，完成后清理临时目录。
3. **粘贴 Cookie**：无头/服务器适用。第一框粘贴发往 `clerk.capy.ai` 的完整 Cookie 请求头（含 `__client`），第二框粘贴 `__session` 或 Clerk session id。

插件在 Windows 的程序安装目录、macOS 的 `/Applications` 和 `~/Applications`、Linux 的 `PATH` 中查找浏览器。自定义安装位置可用 `MAGPIE_CAPY_BROWSER` 指定浏览器可执行文件的完整路径。

登录后调用 `/app/me`、`/app/organizations`，选组织并 mint `capy_` API key；公共 API 用该 key，`/app` 请求用 Clerk 会话换票。

插件的设备配对信息按账号和状态目录隔离。Windows 使用 DPAPI。支持 `Bun.secrets` 的宿主在 macOS 使用钥匙串，在有会话总线的 Linux 上使用 Secret Service。非 Windows 宿主缺少该接口或 Linux 没有会话总线时，设备令牌以明文写入仅当前用户可读写的文件，并记录提示。

## 安装

magpie 的 **插件 → 发现** 搜索 `Capy 助手` 或 `magpie-capy-desktop` 安装。

```bash
# npm
magpie plugin add magpie-capy-desktop

# GitHub 源码
magpie plugin add github:wengchengjian/magpie-capy-desktop
```

本地修改后的 tgz 不能直接 `magpie plugin add <tgz>`（会被当 JS 模块 `import()`）；需在 `~/.config/magpie/plugins/plugins.json` 登记后执行 `bun install`。详见 [GUIDE.md](./GUIDE.md)。

确认安装：`magpie plugin list` 中有 `magpie-capy-desktop  on`。

## 文档

- [docs/internals.md](./docs/internals.md)：协议对齐依据、逆向结论、线程复用、安全边界、**完整环境变量表**
- [GUIDE.md](./GUIDE.md)：从零安装与配置
- [HOOKS.md](./HOOKS.md)：magpie 插件钩子契约
- [CHANGELOG.md](./CHANGELOG.md)：版本变更
- [NOTICE.md](./NOTICE.md)：参考项目与许可声明
- [UPDATING.md](./UPDATING.md) / [CHECKLIST.md](./CHECKLIST.md)：维护与发布检查

## 开发与检查

```bash
node --test
node scripts/check.mjs
node scripts/check-error-codes.mjs .
node scripts/check-ua.mjs .
node scripts/check-docs.mjs
node scripts/privacy-scan.mjs
npm pack --dry-run
```

## 常见问题

**登录失效？** Clerk 会话过期或 API key 被撤销，重新登录；刷新时会自动重新 mint。

**空目录、读不到仓库？** 按 `x-magpie-work-dir` 自动匹配已链接工作区；先在 Capy 桌面端把目录链接到项目，或设置 `MAGPIE_CAPY_PROJECT_ID` 与 `MAGPIE_CAPY_WORKSPACE=linked:<目录>`。

**提示“没有把线程放到无头设备”？** 确认设备配对成功，且 `MAGPIE_CAPY_MACHINE_TOOLS` 不为 `off`。

**提示 `AccountSuspended`？** 服务端账号限制，不是登录失效；插件会停止重配并退避 60 秒，到 capy.ai 查看或申诉。

**`bash` 不可用？** 默认 `full`；检查是否设了 `MAGPIE_CAPY_MACHINE_TOOLS=files` 或 `off`。`full` 允许远端执行任意 shell 命令。

**模型数量与网页不一致？** 目录拉取失败时用静态快照；登录后跟随账号目录。

**realtime 失败怎么办？** 未产出内容前自动回退公共 SSE；产出后断开直接报错并中断线程。连续失败退避 60 秒，`MAGPIE_CAPY_REALTIME=0` 可强制走 SSE。

**如何限制机器工具？** `MAGPIE_CAPY_MACHINE_TOOLS=files` 仅文件类，`off` 全部禁用。

## 许可

MIT。见 [LICENSE](./LICENSE)。
