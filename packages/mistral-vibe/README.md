# Mistral Vibe

用 Le Chat 套餐（Pro、Team、Student）里的 Vibe 额度，在任意 Agent 里使用 Mistral 的模型。

请求由 Mistral 自己的 Vibe 通过 ACP（`vibe-acp`）发出，本插件自己不向 Mistral 发模型请求（自己发的只有卡片读取套餐账单、读取账号的模型目录，都和 Vibe CLI 的做法一样）。Mistral 的说法是：通过 ACP 在第三方工具里使用 Mistral 的 harness 是允许的。所以从 12-01 起，用量照样算在套餐的 Vibe 额度里，不算 API 额度。

## 使用

1. 在 magpie 的「插件」页安装 Mistral Vibe。
2. 在「提供方」里添加 Mistral Vibe，点「使用 Mistral 登录」，在浏览器里登录并选工作区。也可以粘贴在 console.mistral.ai 上生成的 Vibe 密钥。
3. 本机没有 3.2.0 及以上版本的 `vibe-acp` 时，插件会自动把 Mistral 发布的 vibe-acp 3.2.9 装到插件自己的目录，插件更新换了版本时会换成新版并删掉旧的；已经用 `uv tool install mistral-vibe` 装过 3.2.0 及以上版本的，会优先用那一份。

账号卡片显示套餐本月的 Vibe 额度。

## 说明

- 每个会话使用独立的 Vibe 工作目录和工具配置，不读也不改你的 `~/.vibe` 和系统钥匙串。默认每个 `vibe-acp` 进程运行一个会话，保持现有并发行为。设置 `VIBE_BRIDGE_SESSIONS_PER_PROC=4` 可启用同账号共享，每进程最多四个会话；进程退出会影响该进程中的所有会话。共享时 Vibe 等一个工具的结果最多 60 秒（ACP 传不了更长的时间；默认模式约 30 分钟），Agent 要跑更久的命令或等你确认时，请保持默认。进程数上限可用 `VIBE_BRIDGE_MAX_PROCS=1` 配置。
- Vibe 的提示缓存跟着会话走，所以 Agent 的对话在最后一条消息后保留 `vibe-acp` 一小时，一次性的请求（生成标题、补全建议）保留十分钟。同时超过默认八个进程时，先让出一次性的请求。不接着上一轮的请求（比如 Claude Code 自动模式的审查请求，每次都整段重发）会把同一个会话回退到开头再整段发进去，会话不变，和上一次相同的开头都能命中缓存。Agent 带上自己的会话时（Claude Code 经 magpie 会带），同一会话、同一子 Agent、同一系统提示的请求不论第一条消息是什么都算一个对话，所以审查请求在整个 Claude Code 会话里只用一个会话。从对话历史分出去的旁路请求（补全建议、压缩、`/btw`）接着主对话的会话发，主对话的下一条消息来时会话回退到旁路请求之前，这条消息仍然只发它自己。为了拿到回退要用的消息 id，插件对 vibe-acp 自称 Mistral 的 VS Code 扩展。必须开新会话的对话（magpie 或插件重启、工具变了）这第一条消息只有 Vibe 自己的系统提示能命中缓存。
- Agent 的工具以 MCP 的形式交给 Vibe。Vibe 每次调用工具前都会询问，插件把这个询问转成 `tool_use` 交回 Agent，拿到结果后同一轮继续。
- Vibe 自带的 `bash`、`read_file`、`write_file`、`edit` 会一直出现在模型的工具列表里（Vibe 没有开关能隐藏），但插件不让它们在本机执行。模型误调用时，会读到该改用 Agent 的哪个工具、参数是什么。这段提示来自插件写在自己目录里的 Vibe hook（`hooks.toml`）；那里已有你自己写的 `hooks.toml` 时，插件不会改动它，模型只会读到 Vibe 自己的 `tool_denied`。
- Vibe 不会为对话生成标题，不保存会话记录，也不向 Mistral 发送它的使用和工具事件（Vibe 自带的遥测开关已关闭）。
- Vibe 不会在提交里加 "Co-Authored-By: Mistral Vibe"（它的 `include_commit_signature` 已关闭），提交怎么署名由智能体自己的设置决定。
- 模型：账号的 Vibe 模型目录里有的（视套餐而定，包括 DeepSeek V4.1 Flash、GLM 5.3 等），列模型时就读取，登录后马上就有；读不到目录、或目录里没有能用的模型时，是 Mistral Medium 3.5 和 Mistral Large 4。用过一次后，只列出正在用的 `vibe-acp` 实际提供的模型（例如 Mistral 对这个账号隐藏了目录里的部分模型时），目录变了再重新读取。
