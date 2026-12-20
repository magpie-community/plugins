# magpie-chat-plus（「对话+」）

> **来源与声明 / Attribution & Notice**
> - 本项目基于 **Magic_zero（[Magiczerowxy](https://github.com/Magiczerowxy)）** 的开源项目 **[Magiczerowxy/magpie-chat](https://github.com/Magiczerowxy/magpie-chat)**（`0.1.22`，MIT License）二次修改而来，对应的原 GitHub Fork 仓库保留在 **[AilnBen/magpie-chat](https://github.com/AilnBen/magpie-chat)**。
> - **本仓库绝无任何盗取或冒领原项目代码的意图**。由于 Magpie 插件市场（「插件 → 发现」）的抓取规则会自动过滤 GitHub Fork 仓库，为了能将修订后的增强功能上架到 Magpie 插件市场方便搜索和安装，才另建此独立非 Fork 仓库（保留完整原提交历史与 MIT 许可证）。如原作者有任何异议或希望合并回上游，欢迎随时联系处理。
> - **AI 辅助说明**：本仓库在原版基础上新增的全部功能改进、Bug 修复、文档与测试用例，均由 **AI（Antigravity / Gemini）** 在仓库维护者确认方案后协助完成。

A chat page (`Chat+` / 「对话+」) in [magpie](https://usemagpie.ai)'s window. Talk to magpie's own models with your MCP servers, instructions and skills, with images and LaTeX, without starting an agent — enhanced with conversation recall, undo, regenerate, branching, search, and export.

- **与原版完全共存**：使用独立插件 ID（`magpie-chat-plus`）、独立侧栏标签（**Chat+ / 对话+**）、独立端口（默认 `3478`）及独立数据目录（`~/.config/magpie/magpie-chat-plus/`），可与官方社区版 `Chat` 同时启用、互不干扰。

## Install / 安装

在 Magpie 的 **插件 → 发现** 中搜索 `magpie-chat-plus` 或 `chat` 直接安装，或使用命令：

```sh
magpie plugin add AilnBen/magpie-chat-plus
```

安装后侧栏「插件」下会出现 **Chat+**（对话+、對話+、チャット+）。

## Enhancements over upstream / 相对原版的新增改进

### 1. 对话撤回与消息流控制
- **撤回并重新编辑（Recall）**：每条用户消息均提供「撤回」按钮，撤回该条消息及后续轮次，并将原文字与**附件**自动回填到底部输入框以便修改重发；在空输入框按 `↑` 键可一键撤回最近一条用户消息。
- **生成中「停止并撤回」**：模型正在回复时，输入栏底部出现「停止并撤回」按钮（或按 `Ctrl+Shift+Backspace`），一键中止生成并将刚发出的消息回填到输入框。
- **删除回复与重发**：每条助手回复支持「删回复」；删除后如果最后一条是用户消息，会自动出现「重发」按钮。
- **防误触撤销（Undo）**：撤回消息、删除回复或删除左侧历史对话后，底部提示栏会弹出「撤销」按钮（也可按 `Alt+Z` 快捷恢复），可完整恢复原消息内容、附件、置顶状态与原有排序。
- **重新生成 / 换模型重试（Regenerate）**：每条助手回复（包括失败或被中止的回复）均支持点击「重试」，使用当前所选模型和思考强度重新生成该轮回复，且同样支持撤销回退。
- **任意节点派生新对话（Fork / 分支）**：在任意一条用户或助手消息点击「分支」，即可保留至此处的上下文并创建一个独立的新对话，不影响原对话记录。

### 2. 日常易用性增强
- **代码块与用户消息一键复制**：每个折叠代码块头部新增「复制」按钮（不触发折叠）；用户消息同样支持一键复制。
- **对话搜索 & 模型弹窗搜索**：左侧历史对话顶部新增搜索框（按标题、预览、模型名实时筛选）；模型选择弹窗新增顶部搜索框，输入关键词后按 `Enter` 可快速选中第一项。
- **对话导出（Markdown / JSON）**：输入栏左下角新增导出菜单，支持「复制为 Markdown」「下载 `.md`」「下载 `.json`」，并可勾选是否包含思考过程与 MCP 工具调用详情。
- **轮数与 Token 统计 + 会话模型记忆**：输入框左下角显示当前对话轮数与累计 token（悬停查看输入/输出明细）；设置栏新增「切换对话记住模型」开关，打开历史对话时自动切回该对话上次使用的模型与思考强度。
- **回到底部按钮 & 快捷键**：向上翻阅长对话时右下角浮现「回到底部」按钮；内置 `Alt+N`（新建）、`Alt+K`（搜索对话）、`Alt+B`（收起/展开左侧栏）、`Alt+,`（收起/展开设置栏）、`Alt+Z`（撤销）、`Ctrl+Shift+Backspace`（停止并撤回）、空输入框 `↑`（撤回上条）等快捷键，并在设置栏底部提供速查列表。

### 3. 原版隐性问题修复
- **修复「使用系统提示词」开关未持久化与未生效问题**：`lib/server.mjs` 的 `DEFAULTS` / `cleanSettings()` 现已正确保留 `systemEnabled`，且 `/api/chat` 会优先遵循请求中携带的 `system` / `systemEnabled`。
- **修复纯图片/纯附件消息历史丢失**：前端组装多轮 `history` 时不再过滤掉没有文字但包含附件的用户消息；纯附件首轮也会自动生成合理标题与列表预览。
- **修复 `bootRetry` 重复绑定事件**：避免服务启动较慢触发重试时重复注册 UI 事件监听器。

![Chat inside magpie's window](https://raw.githubusercontent.com/Magiczerowxy/magpie-chat/main/screenshots/23-math-and-layout.png)

## What it does

- **magpie's models.** The list comes from the gateway's `/v1/models`. Models with reasoning levels get an effort picker. Each model shows its brand icon (OpenAI, Claude, Gemini, DeepSeek, Qwen, Kimi, GLM, MiniMax and more) in the picker and next to its name in the transcript. The icons come from [@lobehub/icons](https://github.com/lobehub/lobe-icons) (MIT); see `chat/icons/models/NOTICE`.
- **magpie's library.** Tick instructions and skills from `~/.config/magpie/library/` (folded into the system prompt), and MCP servers from `library.json` (their tools run as real `tool_calls`, at most 8 rounds, Streamable HTTP and stdio).
- **Images and files.** Pick, drop or paste them. Images go to the model as `image_url`. Replies can carry base64 data-URI images, which render inline and open full size on click. Remote `![alt](https://…)` images are shown as a link instead of being loaded — fetching them automatically would let a reply make the page request an arbitrary URL.
- **Streaming.** Reasoning unfolds while it arrives, then collapses. While the answer streams, the page follows it down unless you scroll up yourself; scroll back to the bottom and it resumes.
- **Model status.** Every reply ends with a line saying what the model is doing: `Magpie正在觅食ing… · 2s` with a running timer while it generates, green `Magpie找到了食物！ · 2s` when done, red `Magpie没有找到食物` on failure. The elapsed time is kept with the conversation.
- **Math.** `$…$`, `$$…$$`, `\(…\)` and `\[…\]` render with a bundled KaTeX 0.16.11. No CDN.
- **Conversations kept**, pinned, renamed or deleted, under `~/.config/magpie/magpie-chat-plus/`. Clicking "+" starts a draft row in the sidebar; it becomes a real conversation as soon as you send, and disappears if you switch away without writing anything. The pencil button on each row renames it inline.
- **Layout.** Conversation width and composer width are adjustable in the sidebar; a **Sync** switch keeps the two equal — move either one and the other follows.
- **System prompt switch.** The text you write under 系统提示词 can be turned off without deleting it; ticked instructions and skills still apply.
- **Looks like magpie.** Colors and fonts come from the window's theme.

It registers no provider, asks for no sign-in and stores no credentials of its own. Every request goes out through magpie's gateway, so usage, routing and failover are the same as an agent's.

## How it works

A plugin page runs in a sandboxed frame with no network (`connect-src 'none'`). Its only way out is to navigate itself. So this plugin has two parts:

1. `page/index.html` and `page/boot.js`: a launcher magpie hosts. It reads the window's theme and the `port` option through `_magpie/bridge.js`, then sends its frame to `http://127.0.0.1:<port>/`. It makes no request of its own.
2. `index.mjs`: an OpenCode v1 plugin (`export default {id, server}`). When magpie's plugin host calls `server()`, it starts a local service on `127.0.0.1:3478` (the `port` option). `lib/server.mjs` serves the chat UI in `chat/` and `/api/*`, and forwards chat to magpie's gateway.

### What the service reads and sends

- From magpie's config folder (`$XDG_CONFIG_HOME/magpie` or `~/.config/magpie`): `caller-keys.json` (the first gateway key, sent as `Authorization: Bearer` to the gateway, so the chat's usage is counted on that key), `providers.json` and `routing.json` (icons), `settings.json` (fonts, and the gateway `port` when the build writes one there), `library.json` and `library/` (MCP servers, instructions, skills).
- To magpie's gateway: `MAGPIE_CHAT_GATEWAY` if set, else `MAGPIE_ADDR`, else the `port` from magpie's `settings.json` (the portable build writes its real port there, e.g. `18086`), else `http://127.0.0.1:3425`. The key goes there, so set `MAGPIE_CHAT_GATEWAY` only to a gateway you trust.
- To your MCP servers: what the model asks their tools, with the headers you configured for them. A stdio server's command is run as you configured it.

### Who can use the service

Only the chat page it served:

- Every `/api/` route needs `x-magpie-chat-token`, a random token made each time the service starts. The service writes it into the chat page's HTML, which it sends without CORS headers, so another page can't read it. `/api/ping`, `/api/fonts.css` and `/api/icon/*` are open; they give nothing secret.
- `Host` must be `127.0.0.1:<port>` or `localhost:<port>`, so a DNS-rebound page is turned away.
- `Origin` must be `null` (the sandboxed frame) or the service's own.

## Options

```json
{ "port": 3478 }
```

The launcher and the service both read it. Change it if something else holds 3478.

## Starting it without magpie's host

`serve.mjs` (`node serve.mjs`, or `start-server.cmd` / `start-server.vbs` on Windows) starts the same service on its own, and `install-autostart.cmd` puts it in Windows' Startup folder. See [SERVE.md](SERVE.md). None of these runs unless you start it.

## Changes from the original

- The service answered `Origin: null` and requests with no Origin, and didn't check `Host`. Any website's sandboxed iframe sends `Origin: null`, so it could chat on your gateway key, read and change conversations and settings, and drive your MCP tools. A DNS-rebound page could read conversations. The token and the Host check above close it.
- The service started when `index.mjs` was imported, on 3477 whatever the `port` option said, while the launcher went to the option's port. It now starts when the host calls `server()`, on the option's port.
- A remote provider icon answered 302 with no `Location`. It has one.
- `/api/bootstrap` said version `0.1.0` whatever the version. It says the package's.

## Known limits

- The page opens the service on this computer's 127.0.0.1, so `magpie web` used from another machine won't reach it.
- MCP has no legacy GET SSE stream and no reconnect.
- Images go inline as base64, at most 24MB each.
- Built-in provider icons live inside magpie's binary; when one can't be read, the service draws a letter badge.

## Test

```sh
node --test test/enhanced.test.mjs
# or with Bun:
bun test
```

The test starts the service on a free port against a fake gateway, in a temporary config folder.

## License

MIT, © 2026 Magiczerowxy. See [LICENSE](LICENSE).

---

中文：Magic_zero（[Magiczerowxy](https://github.com/Magiczerowxy)）做的「对话」页面，来自 [Magiczerowxy/magpie-chat](https://github.com/Magiczerowxy/magpie-chat)。装好后侧栏「插件」里点「对话」，就能用 magpie 自己的模型聊天，带上你的 MCP 服务器、指令和技能，支持图片与 LaTeX。它不注册供应商、不保存凭据，请求都经 magpie 网关发出，用的是 `caller-keys.json` 里第一把网关 key。本地服务只听 127.0.0.1，每个 `/api/` 请求都要带上服务写进对话页里的口令，并检查 `Host`，别的网页用不了它。
