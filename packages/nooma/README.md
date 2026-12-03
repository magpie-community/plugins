# @magpie-community/agent-nooma

Nooma on magpie's Agents page, so Nooma's assistants can use magpie's models.

```sh
magpie plugin add @magpie-community/agent-nooma
```

Install and open Nooma once first: it creates `~/.nooma`, which is how magpie
sees it is installed. Then switch Nooma's row on, and choose which of magpie's
models Nooma may use. magpie writes `~/.nooma/magpie-agent.json`:

```json
{
  "enabled": true,
  "gatewayUrl": "http://127.0.0.1:3425",
  "v1Url": "http://127.0.0.1:3425/v1",
  "apiKey": "magpie-nooma",
  "defaultModel": "",
  "models": [{ "id": "deepseek/deepseek-flash", "name": "DeepSeek Flash", "context": 128000, "output": 8192, "images": false, "efforts": [], "nativeEndpoints": [] }]
}
```

Nooma notices the change without a restart. In any assistant's model menu the
source header switches between Nooma's own models and Magpie, and each
assistant picks its chat model and its sub-agent model on its own. Nooma only
talks to magpie on the same machine (`127.0.0.1`, `localhost`, `[::1]`).

Switching it off puts the file back, and Nooma goes back to its own models.

## 中文

先安装并打开一次 Nooma，它会创建 `~/.nooma`，magpie 据此识别已安装。然后在 magpie 的
Agent 页打开 Nooma 的开关，勾选放行给 Nooma 的模型。回到 Nooma，在任一助手的模型菜单顶部把来源切到
Magpie，每个助手的对话模型和分身模型都能分别选择。关掉开关后，Nooma 恢复使用自己的模型。

How agent plugins work: [usemagpie.ai/docs/plugins#agents](https://usemagpie.ai/docs/plugins#agents).
