# agy-tui

用 agy 自己的交互界面（TUI）跑 Antigravity 的模型。每个请求都会在 magpie 提供的终端里（`magpie tui-helper`）启动真正的 `agy`，像人一样把对话粘贴进它的输入框，再从 agy 自己写的对话记录里读出回答。插件本身不调用 Google 的任何接口，全部由 agy 完成，和人在 agy 的提示符前打字一样。

**[English → README.en.md](README.en.md)**

## 用法

1. 安装 [Antigravity CLI](https://antigravity.google/docs/cli)（`agy`），需要 1.5.19 或更新；更旧的 agy 会被拒绝，并提示「Update agy」。
2. 在 magpie 的插件页安装本插件，然后在 Providers 里添加 **Antigravity (agy TUI)**，选「使用 Google 登录」：magpie 打开 agy 的登录链接，把页面上显示的代码粘贴回来即可。
3. 模型列表来自 `agy models`。

每个账号都有自己的 home（`~/.local/state/magpie-agy-tui/accounts/<id>`），agy 的登录信息以文件形式存在那里。你自己的 `~/.gemini`、skills 和 MCP 服务器都不会被用到，也不会被改动。

agy 运行的是它的默认 agent，不用自定义 agent（`--agent`）：agy 1.5.17 起，自定义 agent 的会话大约按 4 倍额度计费。每轮的临时目录里放一个 `AGENTS.md`、一个 `.agents/skills.json`（不加载 agy 自带的 skills），以及一个 PreToolUse hook（`.agents/hooks.json`），拒绝所有 agy 内置工具调用。当请求声明了工具时，本轮会在隔离的临时 home 中启动一个本地 Streamable HTTP MCP 服务器（`127.0.0.1`），仅放行该服务器的工具（`mcp_t_*`，通过 `--settings` 自动批准），并通过 `PostInvocation` 插件 hook（`.agents/plugins/magpie-stop/hooks.json`）在捕获工具调用后立即结束循环，不触发第二次模型请求。

## 限制（v0.1）

- 文本、图片、视频和调用方工具：支持 OpenAI `tools`（`type: "function"`）、`tool_choice`（`"none"`、`"auto"`、`"required"` 或指定函数）、并行 `tool_calls`（含流式 `delta.tool_calls`）以及多轮 `role: "tool"` 结果。工具名会按需做双向别名映射以满足 agy 的 64 字符命名规则并在返回时还原；JSON Schema 会针对 agy 的 Go/RE2 校验器与 Gemini 数组规则做规范化。
- 图片（PNG、JPEG、GIF、WebP、BMP、TIFF、SVG，每张不超过 10 MB）和视频（MP4、MOV、WebM、AVI，每个不超过 50 MB）以 data: URL 内联发送，会像拖进 agy 输入框的文件一样作为附件交给 agy：正是 agy 1.5.19 输入框能附加的类型，大小限制也和 agy 自己的一样。图片适用于 Gemini 和 Claude 模型，视频只适用于 Gemini 模型。每个文件写进本轮的临时目录，随目录一起删除。
- 其它 agy 输入框不能附加的内容会被拒绝（400）并说明是什么，不会被悄悄丢掉：PDF、音频、文本或代码文件、HEIC、文件链接（而不是文件本身），以及发给 Claude 模型的视频。
- 每个请求都是一次新的 agy 会话，之前的对话（包括先前的 `tool_calls` 和 `role: "tool"` 结果）会整理成文字一起粘贴进去。
- 流式请求边生成边返回：agy 每收到模型的一段回答就写进它自己的对话库（`conversations/<id>.db`），插件只读地读出新增的部分发出去；读不到时在一轮结束后返回完整回答。
- 需要 magpie v0.1.5027 或更新（带 `tui-helper`）。Windows 尚未测试。

## 选项（环境变量）

- `AGY_PATH`：agy 的路径。
- `AGY_TUI_TURN_TIMEOUT_MS`：一轮的最长时间，默认 15 分钟。
- `AGY_TUI_ATTACH_TIMEOUT_MS`：agy 附加本轮图片和视频的最长等待时间，默认 15 秒。
- `AGY_TUI_KEEP=1`：保留每轮的临时目录（包括图片和视频）和 agy 的对话记录，方便排查。
