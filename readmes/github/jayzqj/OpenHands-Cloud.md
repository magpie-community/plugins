# OpenHands-Cloud

通过 Magpie 在 Codex 里使用 [OpenHands Cloud](https://app.all-hands.dev) 的云端智能体。你可以让它在云端沙箱里写代码、跑命令，也可以让它通过 Codex 调用本机工具和 MCP 服务。这是第三方插件，非 OpenHands 官方出品。

## 三步开始

### 1. 安装并启用

[在 Magpie 中打开 OpenHands-Cloud](https://usemagpie.ai/p/github/jayzqj/OpenHands-Cloud)，点击「安装」并启用。也可以在终端执行 `magpie plugin add github:jayzqj/OpenHands-Cloud`。

### 2. 登录 OpenHands Cloud（二选一）

打开 Magpie →「供应商」→「OpenHands-Cloud · 云端一对一」，进入登录窗口。使用终端的用户可运行 `magpie plugin login openhands-cloud`，按提示选择登录方式。

**方式一：浏览器登录（推荐）**

选择「浏览器登录 OpenHands Cloud」。在打开的网页中登录，核对授权码与 Magpie 显示的一致后确认授权。返回 Magpie，看到「已登录」即可，不需要再填密钥。

**方式二：手动配置 API Key**

1. 登录 OpenHands Cloud，打开 [Settings → API Keys](https://app.all-hands.dev/settings/api-keys)。
2. 点击 **Create API Key**，给密钥起个名字（例如 `Magpie`），创建后复制完整密钥。注意不要复制同页的 **LLM Key**。
3. 回到 Magpie 的登录窗口，选择「OpenHands Cloud API Key」，将密钥粘贴到「OpenHands Cloud API Key（非 LLM Key）」输入框，提交后确认显示「已登录」。

只粘贴密钥本身，不加 `Bearer` 前缀，也不要把密钥发到 Codex 对话里。

### 3. 选择模型并验证

1. 在 Magpie 的供应商页面点击「重新获取模型」，切到「供应商列表」而非「仅所选」，勾选想用的模型并点击「保存」。
2. 在 Codex 中选择该供应商的模型，发送 `OH 用量`。能看到账号额度，说明插件已连通 OpenHands Cloud。这个操作不会新建云端会话。
3. 要试一次真实对话，可以发送「只回复：连接成功」。首次任务需要等待沙箱启动，收到回复后发送 `OH 状态` 可查看绑定的云端会话。

> **发送前请注意**：插件默认同步全局规则全文。消息、同步的规则、选用的技能内容和本机工具返回的结果都会原样发送到云端，不做脱敏。可在供应商的「插件选项」中关闭规则同步或本机工具，建议保留客户端审批。

## 和普通模型有什么不同？

- **一条对话对应一个云端会话。** 新对话首次发送普通任务时默认创建会话。后续追问、切换模型或重启 Codex 都会沿用原会话。
- **云端有独立的工作目录。** 首次启动沙箱可能需要等待。云端生成的文件不会自动出现在本机，例如输入 `OH 下载 /workspace/demo.html` 可把网页保存到本地工作目录。
- **可以调用本机能力。** 用 `OH 工具` 查看客户端提供的工具和 MCP，用 `OH 技能` 查看可用技能，再用 `$技能名 任务` 指定技能。
- **免费模型不等于整个任务免费。** 云端会话和沙箱仍可能消耗额度，用 `OH 用量` 查看用量。

## 续聊与恢复

- 想接着网页上的对话聊？在新对话发送任务前，先发 `OH 列表`，再发 `OH 绑定 完整ID或会话链接`。
- 不确定当前连到了哪里？发 `OH 状态` 查看绑定和待处理任务。
- 等待时断线了？先发 `OH 取回` 核对云端结果，避免重复提交任务。

[完整使用指南](https://github.com/jayzqj/OpenHands-Cloud/blob/main/GUIDE.md) · [反馈问题](https://github.com/jayzqj/OpenHands-Cloud/issues)
