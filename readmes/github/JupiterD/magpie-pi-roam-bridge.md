<img src="https://raw.githubusercontent.com/JupiterD/magpie-pi-roam-bridge/HEAD/bridge.png" width="80" height="80" alt="Pixel suspension bridge">

# Bridge for Pi Roam

[![GitHub Release](https://img.shields.io/github/v/release/JupiterD/magpie-pi-roam-bridge)](https://github.com/JupiterD/magpie-pi-roam-bridge/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/JupiterD/magpie-pi-roam-bridge/blob/HEAD/LICENSE)

Magpie 第三方 Agent 插件 · Independent Magpie plugin for Pi Roam

**在 Magpie 管理 Pi Roam 的模型、全局指令、Skills 和 MCP 服务。** 在 Pi Roam 里照常选模型、开会话。

Sync models, AGENTS.md, Skills and MCP servers from Magpie to Pi Roam, with automatic protocol selection per model.

| 在 Magpie 里做什么 | Pi Roam 会得到什么 |
| --- | --- |
| 勾选可见模型 | 按模型配置上下文、输出上限、图片输入、推理档位、输入输出和缓存价格 |
| 同时使用 Claude、GPT 和兼容模型 | 根据可用端点选择 Anthropic Messages、OpenAI Responses 或 Chat Completions，无需手改每个模型的协议 |
| 在资源库分配全局指令和 Skills | 将指令写入 `AGENTS.md`，为 Pi Roam 单独分配 Skills，也可使用共享目录 |
| 在资源库分配 MCP 服务 | 写入机器全局 `mcp.json`，由 Pi Roam 加载工具 |

## 安装与使用

先在本机启动一次 Pi Roam，使用 `default` Server。

在 Magpie 插件市场搜索 `Bridge for Pi Roam`，或从 GitHub 安装。

```sh
# 改动：从 GitHub 安装 Bridge for Pi Roam
magpie plugin add github:JupiterD/magpie-pi-roam-bridge
```

> 请勿同时启用多个使用 Agent ID `pi-roam` 的插件，否则会发生冲突。

1. 在 Magpie 的 Agents 页面连接 **Pi Roam**，勾选要使用的模型。
2. 在 Magpie 资源库中按需分配全局指令、Skills 和 MCP 服务。只用模型时可跳过这一步。
3. 回到 Pi Roam，在 `magpie` 供应商下选择模型。

模型协议和推理档位取决于 Magpie 提供的模型信息。默认模型由 Pi Roam 管理。

**数据流向**　通过 `magpie` 供应商发出的请求经过 Magpie Gateway。Magpie 可能在本地保存请求内容、模型回复和用量记录。插件本身不读取 Pi Roam 的历史会话。

## 配置位置

插件使用本机 `default` Server 的默认配置目录，模型配置只管理 `providers.magpie`。Windows、Linux 按 Pi Roam 的路径规则适配，暂未实机验证。

| 系统 | 模型文件 | AGENTS.md、skills/ 和 mcp.json 所在目录 |
| --- | --- | --- |
| Windows | `%USERPROFILE%\.config\pi\server\default\models.json` | `%USERPROFILE%\.config\pi` |
| Linux 和 macOS | `~/.config/pi/server/default/models.json` | `~/.config/pi` |

插件不会自动识别 Linux 上自定义的 `XDG_CONFIG_HOME`。

## 资源库

- **全局指令**只更新 `AGENTS.md` 中由 Magpie 管理的区段。
- **Skills** 可分配到 Pi Roam 专属目录，也可放在 `~/.agents/skills/` 供多个 Agent 共享。
- **MCP 服务**写入机器全局的 `mcp.json`，支持 stdio 和 Streamable HTTP。插件不会修改项目或 Server 的 MCP 配置。

## 致谢

模型配置逻辑参考并移植了 [Magpie](https://github.com/yetone/magpie) 的部分实现。本项目独立维护，与 Magpie 和 Earendil 官方无隶属关系。
