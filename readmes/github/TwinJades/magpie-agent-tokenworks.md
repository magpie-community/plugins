# 词元工坊 × Magpie

把 Magpie 的对话模型加到中国科大词元工坊桌面版，在词元工坊里选模型。也可以从 Magpie 的 Library 把指令、技能和 MCP 服务器同步给词元工坊。学校模型和原有个人模型继续保留，不改变默认模型。非官方插件。

## 使用

1. 启动过一次词元工坊，并在 Magpie 启用需要的对话模型。
2. 在 Magpie 的「插件 → 发现 → 非官方插件 · GitHub」搜索 TokenWorks，或执行：

   ```sh
   magpie plugin add github:TwinJades/magpie-agent-tokenworks
   ```

3. 在 Magpie 的 Agent 页打开「词元工坊 TokenWorks」，保持 Magpie 运行。完全退出并重新打开词元工坊，在模型选择器中选择 Magpie 下的模型。

选择 Magpie 模型时，对话会经本机网关发给对应模型服务商。学校提供的额度不用于这些请求。

### 同步指令、技能和 MCP

在 Magpie 的 Library 页把对应项目勾选给「词元工坊 TokenWorks」，插件会写入词元工坊的数据目录：

- **指令**：`%APPDATA%\tokenworks-desktop-harness\AGENTS.md`
- **技能**：`%APPDATA%\tokenworks-desktop-harness\skills`
- **MCP**：Magpie 先把勾选的服务器写入 `~/.magpie-tokenworks-mcp.json`，插件再转换成词元工坊的 `@deepseek-ai/dsh-mcp-client` 配置，写入 `%APPDATA%\tokenworks-desktop-harness\profiles\*\cordis.patch.yml`

MCP 支持 `stdio` 和 Streamable HTTP；SSE 服务器和名称超过 32 位或含非法字符的服务器会被跳过。同步只维护插件自己写入的条目，原有的模型、MCP 和其他配置保持不变。修改后建议完全退出并重新打开词元工坊。

## 断开

先在词元工坊切回其他模型，再关闭 Magpie **Agent 页**的词元工坊开关，等待同步后重启词元工坊。卸载插件前先断开，直接停用插件会停止同步。Library 中的指令、技能和 MCP 由 Magpie 自己管理，随勾选状态同步。

## 配置范围

面向 Windows 词元工坊桌面版，使用本机 Magpie 网关。Magpie 将模型目录写到用户主目录的 `~/.magpie-tokenworks.json`，MCP 中转文件为 `~/.magpie-tokenworks-mcp.json`。同步器在词元工坊 harness 目录维护模型提供方、MCP 条目和 `.env` 中的本机网关标识。不会修改原版 DSH 配置。模型列表变化后如未刷新，请重启词元工坊。

Library 的 Hooks、子代理、斜杠命令和规则目前只有 Magpie 内置 Agent 目标支持，插件 Agent 无法接收；本插件提供的是指令、技能和 MCP。
