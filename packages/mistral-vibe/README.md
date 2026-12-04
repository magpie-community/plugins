# Mistral Vibe

用 Le Chat 套餐（Pro、Team、Student）里的 Vibe 额度，在任意 Agent 里使用 Mistral 的模型。

请求由 Mistral 自己的 Vibe 通过 ACP（`vibe-acp`）发出，本插件自己不向 Mistral 发模型请求（唯一自己发的是卡片读取套餐账单，和 Vibe CLI 读的一样）。Mistral 的说法是：通过 ACP 在第三方工具里使用 Mistral 的 harness 是允许的。所以从 12-01 起，用量照样算在套餐的 Vibe 额度里，不算 API 额度。

## 使用

1. 在 magpie 的「插件」页安装 Mistral Vibe。
2. 在「提供方」里添加 Mistral Vibe，点「使用 Mistral 登录」，在浏览器里登录并选工作区。也可以粘贴在 console.mistral.ai 上生成的 Vibe 密钥。
3. 本机没有 `vibe-acp` 时，登录会自动把 Mistral 发布的 vibe-acp 3.2.0 装到插件自己的目录。已经用 `uv tool install mistral-vibe` 装过的，会优先用那一份。

账号卡片显示套餐本月的 Vibe 额度。

## 说明

- 每个对话在自己的 `vibe-acp` 里运行，用的是插件自己的 Vibe 目录，不读也不改你的 `~/.vibe` 和系统钥匙串。
- Agent 的工具以 MCP 的形式交给 Vibe。Vibe 每次调用工具前都会询问，插件把这个询问转成 `tool_use` 交回 Agent，拿到结果后同一轮继续。
- Vibe 不会为对话生成标题，不保存会话记录，也不向 Mistral 发送它的使用和工具事件（Vibe 自带的遥测开关已关闭）。
- Vibe 不会在提交里加 "Co-Authored-By: Mistral Vibe"（它的 `include_commit_signature` 已关闭），提交怎么署名由智能体自己的设置决定。
- 模型：账号的 Vibe 模型目录里有的（视套餐而定，包括 DeepSeek V4.1 Flash、GLM 5.3 等）；Vibe 第一次对话后几秒下载好目录，在那之前是 Mistral Medium 3.5 和 Mistral Large 4。
