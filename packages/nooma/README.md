# @magpie-community/agent-nooma

[Nooma](https://nooma.now/) on magpie's Agents page, so Nooma's assistants can use magpie's models.

- Website & download: [nooma.now](https://nooma.now/)
- Integration specification (config schema, hot reload, loopback & `/api/hello` verification, `User-Agent`): [nooma.now/magpie.html](https://nooma.now/magpie.html)

```sh
magpie plugin add @magpie-community/agent-nooma
```

Install and open [Nooma](https://nooma.now/) once first: it creates `~/.nooma`, which is how magpie
sees it is installed. Then switch Nooma's row on, and choose which of magpie's
models Nooma may use. magpie writes `~/.nooma/magpie-agent.json`:

```json
{
  "enabled": true,
  "gatewayUrl": "http://127.0.0.1:3425",
  "v1Url": "http://127.0.0.1:3425/v1",
  "apiKey": "magpie-...",
  "models": [{ "id": "deepseek/deepseek-flash", "name": "DeepSeek Flash", "context": 128000, "output": 8192, "images": false, "efforts": [] }]
}
```

Nooma watches `~/.nooma/` via `fs.watch` and reloads without a restart. In any assistant's model menu the
source header switches between Nooma's own models and Magpie, and each
assistant picks its chat model and its sub-agent model on its own. Nooma only
talks to magpie on the same machine (`127.0.0.1`, `localhost`, `[::1]`), checks `GET /api/hello`, and sends `User-Agent: nooma/<appVersion>`.

Switching it off puts the file back, and Nooma goes back to its own models.

## 中文

先下载并打开一次 [Nooma（万灵映像）](https://nooma.now/)，它会自动创建 `~/.nooma`，magpie 据此识别已安装。然后在 magpie 的 Agent 页打开 Nooma 的开关，勾选放行给 Nooma 的模型。回到 Nooma，在任一助手的模型菜单顶部把来源切到 Magpie，每个助手的对话模型和分身模型都能分别选择。关掉开关后，Nooma 恢复使用自己的模型。详细接入说明见 [nooma.now/magpie.html](https://nooma.now/magpie.html)。

How agent plugins work: [usemagpie.ai/docs/plugins#agents](https://usemagpie.ai/docs/plugins#agents).
