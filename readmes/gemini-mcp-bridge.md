<p align="center"><img src="page/icon.png" width="96" alt="Gemini MCP Bridge"></p>

# Gemini MCP Bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

**Antigravity 额度用完了？** 用这个 [Magpie（喜鹊）](https://github.com/yetone/magpie) 插件切到 Gemini App（网页版），就能留在 Antigravity 里继续读文件、写代码，不用来回复制粘贴。

**原理很简单：** 两边的额度分开算。切换后，Magpie 把请求发给你在 Chrome 里登录的 Gemini 网页，用的是 Gemini App 的额度，不会给 Antigravity 充值。

在 Magpie「发现」里搜索 **`gemini-mcp-bridge`**，安装后按下面的步骤登录。已装好？[直接切换 Antigravity 模型](#在-antigravity-中使用-gemini-网页版)。

> 非官方插件。对话和相关代码会发给 Google，可能保存在 Gemini 历史记录中。请勿发送密钥等敏感信息。网页自动化可能带来账号风险。

## 3 步快速开始

1. **安装并登录插件**：在 Magpie「发现」搜索并安装 **`gemini-mcp-bridge`**（或运行 `magpie plugin add gemini-mcp-bridge@1.3.9`），登录时输入 `local`。
2. **登录 Gemini 网页**：打开 Magpie 侧边栏的 **Gemini MCP Bridge**，点 **「打开 Gemini」**，在弹出的 Chrome 窗口登录你的 Google 账号（看到聊天输入框即可，无需开 MCP 隧道）。
3. **在 Antigravity 里启用**：打开 Magpie 左侧 **Agent → Antigravity**（注意不是 Antigravity CLI），打开开关并选择模型，再按 **Ctrl+Q（Windows）/ ⌘Q（macOS）完全退出** Antigravity 重开即可使用：
   - `gemini-web-auto` → 保持网页当前选择
   - `gemini-4-helium` / Flash → **4 Helium / 氦**（Fast / 日常帮助）
   - `gemini-4-neon` → **4 Neon**（Thinking / Pro / 更深入的分析）
   - `gemini-4-carbon` → **4 Carbon**（Ultra / 代码和复杂工作）

> 控制台默认采用 **Direct DOM** 页面直连，不需要碰终端、API Key 或 MCP 隧道；外部软件直连与可选 MCP 隧道都收在控制台的「高级设置」里。

### Optional Direct DOM TXT upload

Set `GEMINI_DOM_TXT_UPLOAD=1` in the bridge process environment and restart it. Unset the variable and restart to disable it (the default). Only Direct DOM (`dom`) prompts longer than 24,000 UTF-16 code units qualify. Shorter prompts, `auto` routing and MCP retain their existing behavior.

The bridge opens a separate background tab and uploads the full rendered prompt before DOM compaction as one in-memory UTF-8 `.txt` file with a random name. It verifies the preview and sends one short instruction. Streaming clients receive the answer after it stabilizes. The bridge attempts to close the tab on success or failure. It skips tool correction retries and never falls back to pasting a shortened prompt. If delivery is uncertain, check Gemini history before retrying.

**Privacy and limits** — Google may receive the file as soon as it is selected, including system instructions, conversation history, tool definitions and results. Closing the tab does not erase uploaded data or account history. Use only non-sensitive content and a trusted CDP connection. The bridge creates no local TXT file. Uploads require the expected English Gemini composer and TXT support. UI changes, upload limits or timeouts can stop submission. A matching preview cannot guarantee the model reads every byte.

Run `npm test` and `node --test test/text-attachment.test.mjs` for the upstream suite and standalone browser simulations.

## 在 Antigravity 中使用 Gemini 网页版

**Gemini 原生直连**：在插件控制台「接入其他软件」中默认选中 **Gemini 原生**。按 [Antigravity 网关说明](https://docs.cloud.google.com/gemini/enterprise/docs/ai-developer-tools/deploy-enterprise-gateway) 设置网关地址 `http://127.0.0.1:14328`（不加 `/v1`）、协议 `genai`、模型 `gemini-web-auto`，密钥用控制台的访问密钥，不是 Google API Key。保持插件本地网关与 Chrome 运行，重启 Antigravity。无需开启 MCP 隧道。

**喜鹊自动配置**：在 Magpie 打开 **Agent → Antigravity**，选择 **Gemini Web Auto**（`gemini-mcp-bridge/gemini-web-auto`），重启 Antigravity。[喜鹊会设置 OpenAI 协议](https://usemagpie.ai/docs/zh/antigravity)，不用再手动配置直连。控制台的协议选项不会改写喜鹊或 Antigravity 的设置。

原生接口支持模型列表、文本对话、SSE 流式回复和函数调用，不是完整的 Gemini API。实际模型以 Gemini 网页当前选择为准，不支持控制采样参数。

1.3.4 起插件把完整提示词（含全部工具说明）原样发给 Gemini 网页，不再压缩到 2.4 万字；实测 10 万字的首轮提示可以完整送达并正确调用工具。想让提示词更短、首轮更快，可以把 [web-editor 示例](https://github.com/DaBinBinah/gemini-mcp-bridge/blob/v1.3.9/examples/web-editor/agent.md) 放在项目的 `.agents/agents/web-editor/agent.md`，在 Antigravity 中选择 `web-editor`。该示例只开放读取和修改文件，关闭命令执行，并关闭默认提示组件以避免提示词过长；项目内容可能发送至 Google。建议先在样例项目中试用。

Windows 首次安装 Magpie 时，如果安装器提示缺少 Microsoft Edge WebView2 Runtime，需要先安装 WebView2 Runtime 再重新运行 Magpie 安装器。1.3.9 起，`gemini-dot` 可在 Windows 上使用 npm 安装的 Codex CLI；MCP 隧道模式会在 winget / MSI 的默认安装目录里查找 `cloudflared.exe`。

Windows 上第一次点「打开 Gemini」时，Chrome 冷启动可能要十几秒，请等窗口出现。浏览器没开时直接发消息也可以，插件会自动打开它，等网页加载好再发送。

## 常见问题

**Antigravity 报 503「This model is currently experiencing high demand」，Magpie 诊断写着「由 Google Gemini 提供」？**
这次请求**没有经过本插件**，而是发给了 Google 官方 API（免费账号高峰期常见 503）。在 Magpie 打开 **Agent → Antigravity**，模型要选 **Gemini MCP Bridge** 分组里、以 `gemini-mcp-bridge/` 开头的那几个（如 `gemini-mcp-bridge/gemini-web-auto`），不要选「Google Gemini」分组的同名模型，然后按 ⌘Q / Ctrl+Q 完全退出 Antigravity 再重开。走插件时，诊断里的提供方应显示为 Gemini MCP Bridge。

**报错 `Not found: /chat/completions (HTTP 404)`？**
多半是升级后旧版本的本地网关还占着 14328 端口。1.3.0 起新版本会自动让旧网关退出；从 1.2.x 升级的这一次，请**完全退出 Magpie（⌘Q / Ctrl+Q）再打开**一次。

**登录插件后看不到模型？**
先完全退出 Magpie 重开，再到 **Agent → Antigravity** 的模型下拉里找 **Gemini MCP Bridge** 分组。插件只提供模型，不需要另外添加供应商。

**Gemini 网页历史里冒出很多对话 / 两个任务串到一个对话里？**
1.3.0 起，每个 Antigravity 对话固定对应一个 Gemini 对话：第一轮发送完整上下文，之后只发送新增的工具结果和消息，不再每轮重复输入整段提示词，也不会和别的任务共用对话。Antigravity 另外发来的「生成对话标题」请求由插件在本地直接生成，不再占用 Gemini 网页和额度。对话被删除或上下文被客户端压缩时，插件会自动新开对话并重新发送完整上下文。

**Antigravity 联网搜索时 Gemini 历史里多出一个对话？**
Antigravity 的联网搜索不在当前对话里进行，而是另发一个不带聊天记录的独立请求（系统提示为 "You are a search engine bot…"）。1.3.5 起，插件把这类请求放进 Gemini 的「临时对话」，并固定使用「低」思考等级，让搜索尽量在 Antigravity 约 60 秒的等待时间内完成；临时对话不会出现在近期对话里，主对话也不受影响。

**让 Antigravity 写 HTML / SVG 文件时一直报错，Gemini 里反复出现 "Re-emit ONLY the corrected <client_tool_call>"？**
Gemini 网页会把回复按 Markdown 渲染，代码块以外的反斜杠和 `<html>`、`<style>`、`<svg>` 等标签会被吞掉，插件读回的工具参数因此变成无效的 JSON。1.3.6 起，插件要求 Gemini 把工具参数放进 ```json 代码块，并按原文读取代码块，写网页文件不再循环报错；纠错重试时也不再重复上传附件。

**让 Gemini 画 SVG，回复里只有说明文字、没有代码？**
Gemini 网页会把 SVG 代码块直接渲染成预览图，页面上没有源码文字。1.3.8 起，插件遇到 SVG 预览时会通过它的「复制 SVG」按钮取回完整源码，按 ```svg 代码块放回原位；复制只在页面内被拦下，不会改动你的系统剪贴板。

**在 Antigravity 选了 High，Gemini 网页上的思考等级却是「低」？**
1.3.1 起，选 Helium / Neon / Carbon 时，插件会按请求里的思考强度同步网页「模式选择器 → 思考等级」：Low/Minimal → 低，Medium → 中，High/XHigh/Max → 高。选 `gemini-web-auto` 时保持网页当前设置，不做改动。

**能发图片或文件吗？**
1.3.1 起可以。对话里的图片（截图等）和 PDF、TXT、Markdown 等文件，会在输入提示词之前上传到 Gemini 输入框，提示词里在对应位置留下 `[Attachment: 文件名]` 标记。每条消息最多带 10 个附件，总大小不超过 40 MB；超出时保留最新的几个。已经在同一个 Gemini 对话里的附件不会重复上传。只给了网络链接的图片不会下载，模型只能看到链接文字。

**Gemini 回答「工具调用次数已用完，请回复继续」，或 Antigravity 报 `run_command` 缺少 `toolSummary`？**
1.3.4 起，提示词会说明这些工具在用户电脑上执行、没有次数限制，也不要用 Gemini 自带的搜索和工具；如果 Gemini 仍然这样回答，插件会在同一个对话里纠正并重问一次。工具要求填 `toolSummary` 而 Gemini 漏填时，插件自动补上（`run_command` 填 `Run command`，其他填工具名）。Gemini 网页的固定报错句（如「Something went wrong」「我只是一个语言模型……」）会作为错误返回，不会当成正常回答。

## Gemini 指挥 Dot（实验性命令行功能）

这是通过 Magpie 网关启动的独立 Codex 会话，不是 Magpie 聊天页的开关。云端验证环境：Linux、Node 24、Codex CLI 0.166.0、真实 Gemini 网页及模拟 Dot。未验证真实 Astra 账号或其他 Codex 版本。

1. 按上方步骤安装并登录 Gemini，开启工具桥接。另装 `magpie plugin add chatgpt-dot-bridge`，用 Magpie 登录 `codex-aeon`。分别测试两个模型可用后保持 Magpie 运行。
2. 安装 Codex CLI 和 Node.js 22 或更新版，在项目目录执行下列命令。默认连接 `127.0.0.1:3425`，自定义端口加 `--port 端口号`。仅支持本机无需额外密钥的 Magpie 网关。

```bash
npx --package=gemini-mcp-bridge@1.3.9 gemini-dot --file src/calc.js '检查边界条件' '设计两个单元测试'
npx --package=gemini-mcp-bridge@1.3.9 gemini-dot --edit src/calc.js '将 double 函数修正为返回输入的两倍'
```

每次传 1～2 个独立任务。父模型为 `gemini-mcp-bridge/gemini-web-auto`，由它向 `dot-review`（`codex-aeon/gpt-6.3-astra`）派单。每轮使用新的后台 Gemini 对话，关闭标签页不会删除网页历史。脚本只接受本次 Codex 记录里匹配角色、模型和任务名的最终消息；结果缺失时报错，Gemini 汇总仅供参考，以子任务原文为准。

父子会话只读、禁用 Shell，使用临时 HOME 和空工作区，不修改用户 Codex 配置。Windows 上 Codex 不支持限制读取范围，改用它的只读沙箱（不能写文件）。`--file` 可重复；文件内容会发给 Google，并可能经 Dot 发给 OpenAI，请勿选择含凭据的文件。`--edit` 仅限单任务单文件，在终端预览并手动确认后由本地脚本写回。只支持当前目录内已有的小型 UTF-8 文本，不接受绝对路径、`..` 或链接。长提示可能被网页截断。

## 其他用法（可选）

- **接入 Cherry Studio、Claude Code 等客户端**：OpenAI 地址填 `http://127.0.0.1:14328/v1`，Anthropic 地址填 `http://127.0.0.1:14328`。API Key 使用控制台里的 `gwb_...` 密钥。
- **用 MCP 发送长提示词**：在控制台点击 **启动隧道**，复制 MCP 端点，粘贴到 `gemini.google.com/devmode` 的 MCP 设置中。

> **MCP 隧道默认关闭。** 开启后，完整提示词会写入本地沙箱收件箱，由 Google 服务器通过公网 HTTPS 地址（Cloudflare Quick Tunnel 或自定义域名）拉取。该地址仅由 URL 路径中的随机密钥保护，请勿分享。

## 与 `@magpie-community/opencode-gemini-web-auth`（`gemini-web`）的区别

- **登录和对话**：通过 Chromium CDP（默认端口 `29229`）操作真实 Chrome 标签页，不提取或重放 Google Cookie，不调用私有 `StreamGenerate` 接口。对话可在 Gemini 网页历史中查看。
- **本地网关和控制台**：支持 Gemini 原生 `generateContent` / `streamGenerateContent`、OpenAI Chat Completions、Responses 和 Anthropic Messages 接口。
- **可选 MCP**：沙箱服务（`127.0.0.1:14329`）只提供 `read_inbox` 和 `write_outbox`，不能执行 Shell 命令。启用自动确认后，只对显示本次任务标识的收发工具点击「允许一次」。

## 安全

- 本地网关仅监听 `127.0.0.1:14328`，校验 `Host` 与 `Origin`，拦截外部网页跨站调用
- 公网隧道仅转发沙箱化 MCP 端口（仅能读写指定 `gwb_*` / `t_*` 任务文件，带 48 位随机令牌校验与暴破封禁）
- 不读取其他应用或 Magpie 的登录库

## 使用前请先了解：风险与边界

本项目是非官方插件，与 Google、Gemini、Antigravity 均无隶属或背书关系。它不是 Gemini 官方 API，而是通过浏览器自动化操作已登录的 Gemini 网页，把网页版额度接到本地工具里。使用前请确认你能接受下面几点：

- **账号风险**：网页自动化可能违反 Google 的服务条款或触发风控，账号可能被限流、要求验证，甚至被暂停。请勿用主力账号或工作账号冒险；也不要靠轮换多个账号来绕过额度或限制。
- **数据去向**：提示词、对话和相关代码会发送给 Google，并可能保存在 Gemini 历史记录中。不要发送密码、API Key、令牌、私人文件或其他敏感信息。
- **稳定性**：它依赖 Gemini 网页当前的页面结构。Google 改版、改登录流程或改模型入口时，插件可能随时失效，需要等适配；不适合作为生产环境或关键工作的唯一通道。需要稳定服务时，请优先使用 Gemini 官方 API。
- **模型名称**：`gemini-4-helium`、`gemini-4-neon`、`gemini-4-carbon` 等是本项目给网页选项起的本地别名，不代表 Google 官方 API 中存在同名模型，实际模型以 Gemini 网页当前选择为准。
- **额度边界**：切换到网页版用的是 Gemini App 的额度，不会给 Antigravity 充值；两个额度的计算方式、限制和可用性都可能随时变化。

> English summary: this is an unofficial plugin, not the Gemini API. It automates the logged-in Gemini web app, so prompts and code go to Google and may stay in Gemini history. Web automation can put the Google account at risk, the bridge can break whenever Google changes the page, and the `gemini-4-*` names are local aliases for web options, not official API model names. For production or critical work, prefer the official Gemini API.

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime, or [open an issue](https://github.com/DaBinBinah/gemini-mcp-bridge/issues).

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/gemini-mcp-bridge/issues)。

## License

MIT
