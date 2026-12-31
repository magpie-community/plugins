# SlimeBot 的 Magpie Agent 插件

在 Magpie 中为 [SlimeBot](https://github.com/natsuz0ra/SlimeBot) 选择默认模型、设置推理强度，并同步指令、技能和 MCP 服务器。插件在 Magpie 内置的 moejs 中运行，无需 Bun 或额外的 npm 依赖。

## 安装与使用

先安装 Magpie 和 SlimeBot，并在 Magpie 中配置好模型。插件使用 SlimeBot 的默认配置路径 `~/.slimebot/config.json`。如果用 `SLIMEBOT_CONFIG` 指向其他文件，插件仍会写入默认路径。

```sh
magpie plugin add github:natsuz0ra/magpie-agent-slimebot
```

在 Magpie 的 **Agents → SlimeBot** 中连接并选择模型。打开 SlimeBot 的模型选择器或新建对话即可看到更新，无需重启。使用 Magpie 模型时请保持网关运行。

在 SlimeBot 的 Agent 设置中可以调整 `thinkingLevel`。默认值为 `off`，其他档位为 `minimal`、`low`、`medium`、`high`、`xhigh` 和 `max`。实际支持的档位取决于模型。

## 模型与配置

插件按表中顺序匹配每个模型的 `native_endpoints`。

| 匹配条件 | SlimeBot 协议 | 服务商 ID | 网关地址 |
| --- | --- | --- | --- |
| 包含 `/v1/messages` | Anthropic | `magpie-anthropic` | 网关根地址 |
| 任一路径以 `/v1beta` 开头 | Gemini | `magpie-gemini` | 网关根地址加 `/v1beta` |
| 其他情况，包括未提供端点 | OpenAI | `magpie` | 网关提供的 `v1` 地址 |

Magpie 按条目合并 `providers` 和 `models`，并把所选模型的键写入 `defaultModel`。例如，`anthropic/claude-4.5` 在配置中的键为 `magpie:anthropic/claude-4.5`，请求中仍使用原始模型 ID。网关提供有效的上下文长度时，插件会一并写入。

自有模型也会出现在 Magpie 的选择器中。请为插件保留以 `magpie:` 开头的模型键和以 `magpie` 开头的服务商 ID。断开连接时，Magpie 会还原其管理的条目，并保留用户调整的推理强度。配置中包含网关密钥，请勿公开分享。

Magpie Library 可同步以下内容。

- 全局指令写入 `~/.slimebot/AGENTS.md`。
- 技能存放在 `~/.slimebot/skills`。
- MCP 服务器按 Claude 格式写入 `~/.slimebot/config.json` 的 `mcpServers` 字段。

## 本地开发

使用 Node.js 22 或更高版本，在仓库根目录运行测试，无需安装依赖。

```sh
npm test
```

在本机 Magpie 中试用当前目录的插件时，运行以下命令。

```sh
magpie plugin add "$PWD"
```

入口 `slimebot.agent.js` 仅导出 `agent`、`connect` 和 `own`。保持函数同步，避免调用 Node.js API。在 `package.json` 中仅用 `magpie.agent` 声明入口，添加 `main` 或 `exports` 会导致 Magpie 将插件也交给宿主加载。

## 许可

[MIT](LICENSE)。图标来自 [SlimeBot](https://github.com/natsuz0ra/SlimeBot)。
