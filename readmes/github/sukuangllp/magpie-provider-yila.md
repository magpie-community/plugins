# <img src="icon.png" width="36" height="36" alt="Yila" /> Yila for Magpie

把 Safari 中已登录的 [Yila 科研工作台](https://yila.ai/zh/research) 接入 Magpie。账号可用的 Lite、Pro 和 Expert 档位出现在 Magpie 的模型列表里，例如 `yila/lite`。

## 安装与测试

1. 在 Mac 上安装 [Magpie](https://usemagpie.ai/)，用 Safari 打开 Yila 科研工作台并登录。
2. 在 Safari「设置 → 高级」开启「显示网页开发者功能」，然后在「开发」菜单勾选「允许来自 Apple 事件的 JavaScript」。如果 macOS 弹出自动化授权，允许 Magpie 控制 Safari。
3. 从 GitHub 下载并解压本仓库，或使用已有 GitHub 认证克隆仓库。进入包含 `package.json` 的目录后运行以下命令。

```sh
magpie plugin add "$PWD"
magpie plugin login yila 1
magpie provider refresh yila
magpie provider test yila lite
```

测试通过时，最后一条命令显示 `✓ chat … · lite`。也可以在 Magpie 的模型列表中选择已开启的 Yila 档位。打开 Safari 的 Yila 工作台，并保持账号登录。更换账号或升级套餐后，重新连接并刷新模型列表。

## 查看积分

在 Magpie「资料库 → MCP」添加名为 `yila` 的远程 HTTP 服务 `https://yila.ai/api/mcp`，点击登录并在浏览器授权。完成后，Magpie 原生额度面板可在 Safari 退出时读取实时积分余额，也可运行 `magpie quota refresh yila` 手动刷新。

打开已登录的 Safari 工作台时，插件会读取有效总额度并保存读取时间。网页和 MCP 是同一账号时，每次刷新都会用 MCP 实时余额除以网页总额度，计算剩余比例。Magpie 切换到「已用」时显示其补数。Safari 退出后，总额度沿用最近一次网页读数，余额和比例继续随 MCP 更新。积分充值或到期后，打开工作台刷新总额度。

## 请求如何运行

- 每次调用会通过 Safari 打开一条独立的 Yila 工作台任务，任务保存在该账号的历史记录中。Yila 按实际用量扣积分，具体见 [Yila 定价](https://yila.ai/zh/pricing)。
- 插件接受文本消息。一个请求内的多轮历史会作为文本交给工作台。请求 SSE 时，插件在整条回复生成后一次返回文本。
- 工作台需要确认、补充信息或追加积分时，插件返回对应状态并保留任务标签页。一次处理一个请求。
- 插件通过 Safari 当前会话访问 Yila。Magpie 本地只保存账号标识的哈希和可用档位。该集成依赖 Yila 工作台的页面结构，页面改版后可能需要更新插件。

本项目是非官方集成。图标以 [Yila 官网 favicon](https://yila.ai/favicon.png?v=5) 为源，保留官方标志与配色，并添加浅色衬底以适配 Magpie 的深浅主题。
