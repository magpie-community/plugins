# Loom for Magpie

[下载 Loom 桌面版](https://github.com/onenameneo/Loom/releases/latest) · [Magpie](https://usemagpie.ai/) · [English](#english)

在 [Loom](https://github.com/onenameneo/Loom) 的对话和分支画布中使用 Magpie 网关提供的模型。这个第三方插件只配置连接，桌面应用需要单独安装。

## 安装和连接

1. 安装并打开一次 Loom。在 Magpie 中配置至少一个可用模型。
2. 在 Magpie 的「插件 → 发现 → 非官方插件 · GitHub」中找到 Loom 并安装。也可以在「添加插件」中输入 `github:onenameneo/magpie-agent-loom`，或用下面的命令。
3. 在 Magpie 的 Agent 页为 Loom 选择默认模型。重新打开 Loom，新对话会使用该默认值，项目和会话自己的选择优先。

```sh
magpie plugin add github:onenameneo/magpie-agent-loom
magpie models loom
```

连接时 Magpie 会将网关地址、访问密钥和模型列表写入 `~/.loom/agent/models.json` 的 `providers.magpie`。默认模型写入 `~/.loom/agent/settings.json`。请勿分享含密钥的文件。其他提供商保持不变。卸载插件前请先在 Agent 页断开连接，或运行 `magpie loom disconnect` 恢复原配置。

## English

[Download Loom](https://github.com/onenameneo/Loom/releases/latest) and open it once. Configure at least one model in Magpie. Install this third-party plugin from Plugins → Discover → Unofficial on GitHub, or run the commands above to install and list models. Choose a default for Loom on the Agents page, then reopen Loom and start a new chat.

Magpie writes the gateway URL, key and model catalog to `providers.magpie` in `~/.loom/agent/models.json`. Keep this file private. Magpie also updates the default model in `~/.loom/agent/settings.json`. Project overrides and other providers stay unchanged. Disconnect before uninstalling to restore the previous entry.

```sh
magpie loom disconnect
```

The plugin uses the [Magpie Agent plugin API](https://usemagpie.ai/docs/plugins#agents) and selects Responses for models that advertise it without Chat Completions. Other models use Chat Completions. Missing context and output limits default to 32,768 and 4,096 tokens respectively, with output capped at the context limit. Run the tests with `node --test agent.test.js`.
