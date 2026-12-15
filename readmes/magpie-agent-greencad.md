# GreenCAD Agent for Magpie

在 Magpie 中选择 GreenCAD Agent 使用的模型。仅适用于 Windows，需要已支持读取 `%APPDATA%\GreenCAD\magpie.json` 的 GreenCAD 构建和本机运行的 [Magpie](https://usemagpie.ai/)。插件不包含 GreenCAD 主程序。

[在 Magpie 中查看插件 · Open in Magpie](https://usemagpie.ai/p/github/annacomnena/magpie-agent-greencad)

## 安装与切换

```powershell
magpie plugin add github:annacomnena/magpie-agent-greencad
```

1. 启动 GreenCAD，确保已创建用户配置目录。在 Magpie 中配置供应商。
2. 在 Agent 页面找到 **GreenCAD Agent**，选择支持工具调用的模型。
3. 在 GreenCAD 中新建对话。已有对话保留原配置。

运行 `magpie greencad` 查看选择。要恢复本地预设，请先运行 `magpie greencad disconnect`，再新建对话。卸载前也请先断开。

**隐私**　插件将模型 ID、网关地址、上下文窗口和专用网关密钥明文写入上述文件。请勿分享该文件。上游凭据由 Magpie 管理。发送的对话及图纸上下文可能传给所选供应商。

## English

Choose the model for GreenCAD Agent in Magpie on Windows. This connector requires a GreenCAD build that reads `%APPDATA%\GreenCAD\magpie.json` and a running local Magpie gateway. GreenCAD itself is distributed separately.

Start GreenCAD once to create its settings folder. Install with the command above, configure a provider in Magpie, then choose a tool-capable model under **Agents → GreenCAD Agent**. Start a new GreenCAD conversation after switching. Run `magpie greencad disconnect` before removing the plugin to restore local presets for new conversations.

The file contains the model ID, gateway URL, context window and a **plaintext agent gateway key**. Keep it private. Magpie manages provider credentials and routes requests, including any drawing context in the conversation, to your chosen provider.

Tested with Magpie 0.1.6420 using a local mock provider. Live AutoCAD tool calls remain unverified.
