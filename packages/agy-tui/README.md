# agy-tui

用 agy 自己的交互界面（TUI）跑 Antigravity 的模型。每个请求都会在 magpie 提供的终端里（`magpie tui-helper`）启动真正的 `agy`，像人一样把对话粘贴进它的输入框，再从 agy 自己写的对话记录里读出回答。插件本身不调用 Google 的任何接口，全部由 agy 完成，和人在 agy 的提示符前打字一样。

**[English → README.en.md](README.en.md)**

## 用法

1. 安装 [Antigravity CLI](https://antigravity.google/docs/cli)（`agy`），需要 1.5.19 或更新；更旧的 agy 会被拒绝，并提示「Update agy」。
2. 在 magpie 的插件页安装本插件，然后在 Providers 里添加 **Antigravity (agy TUI)**，选「使用 Google 登录」：magpie 打开 agy 的登录链接，把页面上显示的代码粘贴回来即可。
3. 模型列表来自 `agy models`。

每个账号都有自己的 home（`~/.local/state/magpie-agy-tui/accounts/<id>`），agy 的登录信息以文件形式存在那里。你自己的 `~/.gemini`、skills 和 MCP 服务器都不会被用到，也不会被改动。

agy 运行的是它的默认 agent，不用自定义 agent（`--agent`）：agy 1.5.17 起，自定义 agent 的会话大约按 4 倍额度计费。每轮的临时目录里放一个 `AGENTS.md`（让模型只用文字回答）、一个 `.agents/skills.json`（不加载 agy 自带的 skills），以及一个 PreToolUse hook（`.agents/hooks.json`），拒绝所有工具调用。

## 限制（v0.1）

- 文本和图片：调用方的工具不会交给模型，工具结果会被拒绝（400）。
- 图片（PNG、JPEG、GIF、WebP、BMP、SVG，每张不超过 20 MB，以 data: URL 内联发送）会像拖进 agy 输入框的文件一样作为附件交给 agy，适用于 Gemini 和 Claude 模型。每张图片写进本轮的临时目录，随目录一起删除。图片链接、PDF 和音频会被拒绝（400）：agy 的输入框不会把它们作为附件。
- 每个请求都是一次新的 agy 会话，之前的对话会整理成文字一起粘贴进去。
- 回答在一轮结束后一次性返回（流式请求会先收到心跳，再收到完整回答）。
- 需要 magpie v0.1.5027 或更新（带 `tui-helper`）。Windows 尚未测试。

## 选项（环境变量）

- `AGY_PATH`：agy 的路径。
- `AGY_TUI_TURN_TIMEOUT_MS`：一轮的最长时间，默认 15 分钟。
- `AGY_TUI_ATTACH_TIMEOUT_MS`：agy 附加本轮图片的最长等待时间，默认 15 秒。
- `AGY_TUI_KEEP=1`：保留每轮的临时目录（包括图片）和 agy 的对话记录，方便排查。
