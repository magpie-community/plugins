# 小U同学（UOS AI）— Magpie Agent 插件

[English](README.md)

小U同学（[UOS AI](https://www.deepin.org/)）是 deepin 的助手。这个插件把
[magpie](https://usemagpie.ai) 里已启用的模型放进小U同学自己的模型列表，归在
`magpie` 服务商下。连接一次即可，不需要填写网关地址或 API Key。

## 安装

在 magpie 的 **Plugins → Discover → Agents** 中找到 **UOS AI** 并安装，或运行：

```sh
magpie plugin add @magpie-community/agent-uos-ai
```

## 连接小U同学

1. 在 magpie 中启用至少一个模型。
2. 打开 **Agents** 页面，为 **UOS AI** 这一行选择一个模型并连接。这个选择用于建立连接。
   magpie 已启用的模型都会进入小U同学的列表；聊天用哪个模型，在小U同学里选。
3. 打开小U同学的模型配置页面，**magpie** 服务商下就是这些模型。

模型通常会在几秒内出现。如果模型配置页面已经打开，重新打开一次即可看到。

## 模型与能力

- 一个名为 `magpie` 的服务商，使用 OpenAI 兼容接口，网关地址和 API Key 已填好。
- magpie 已启用的每个模型都按完整模型 ID 命名（例如 `deepseek/deepseek-flash`），
  不使用显示名。不同服务商下显示名相同的模型仍能区分。
- magpie 上报的上下文窗口、推理档位，以及文本、图片输入、工具调用和推理能力，
  会在小U同学支持时填入；小U同学不支持的项目不会填入。
- 你原有的服务商和密钥保持原样。关闭 **UOS AI** 这一行的开关，会移除 `magpie`
  服务商及其模型；你自己添加的服务商不受影响。

## 列表如何更新

模型列表会在连接变化时和 magpie 启动时更新，不会周期性刷新。

- 在 magpie 调整已启用的模型后，把 **UOS AI** 这一行关掉再打开，或重启
  magpie。如果模型配置页面已经打开，请重新打开一次。
- 在小U同学里删除的模型会保持删除，直到连接变化或 magpie 重启。

## 环境要求

- magpie 0.1.4730 或更高版本，网关正在运行（默认端口 3425）
- 已安装小U同学（在 3.4.2 上验证过）
- 系统中有 `sqlite3`（`sudo apt install sqlite3`）

## 数据与备份

插件同步小U同学的模型列表时，会先备份模型数据库，并保留最近 10 份。备份放在
数据库旁的 `magpie-backups/`；如果该目录不可写，则放到
`~/.local/share/magpie/uosai-backups/`。

## 常见问题

- **小U同学里没有 `magpie` 服务商。** 检查 **UOS AI** 这一行是否已连接、
  magpie 是否至少启用了一个模型，以及上面的环境要求是否满足。然后重新打开
  小U同学的模型配置页面。
- **模型没有出现，或列表没有更新。** 把 **UOS AI** 这一行关掉再打开，或重启
  magpie，然后重新打开小U同学的模型配置页面。
- **查看日志。** 本插件的日志在 magpie 的 **Plugins** 页面。

## 许可证

MIT
