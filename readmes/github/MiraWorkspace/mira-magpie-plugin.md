# Mira for magpie

将 **magpie** 中管理的模型接入 **Mira** 的 magpie Agent 插件。

Mira 是一款本地优先的桌面 AI 工作平台，面向 Agent 会话、工作流和可扩展工具。本插件用于在 magpie 的「使用 → Agent」页面接入 Mira：由 magpie 作为本地模型网关，统一托管模型、API Key、订阅和路由；Mira 通过本插件使用这些模型完成对话和任务。

- Mira 官网：<https://miraworkspace.github.io/>
- Mira 项目：[MiraWorkspace/Mira-Harness](https://github.com/MiraWorkspace/Mira-Harness)
- Mira 下载：[GitHub Releases](https://github.com/MiraWorkspace/Mira-Harness/releases)
- magpie 项目：[yetone/magpie](https://github.com/yetone/magpie)

## 插件功能

- 在 magpie 的 Agent 页显示 **Mira**，提供统一的接入开关；
- 将 magpie 的 OpenAI 兼容网关、Mira 专用密钥和模型列表接入 Mira；
- 把模型写入 Mira 的模型服务（`~/.mira/config/models.json`），在 Mira 中选择 `magpie` 供应商的模型使用；
- 关闭开关时恢复 Mira 原来的模型配置，不影响其他供应商、服务和模型。

> 本插件不是 Mira 安装包。magpie 的「安装」按钮只安装这个接入插件，Mira 桌面端需要单独下载安装。

## 安装与使用

### 1. 安装 Mira

前往 [Mira Releases](https://github.com/MiraWorkspace/Mira-Harness/releases) 下载并安装 Mira，支持 macOS 与 Windows。安装后先打开一次 Mira，让本地配置目录 `~/.mira` 生成。也可以先在 [Mira 官网](https://miraworkspace.github.io/) 了解产品。

### 2. 安装本插件

在 magpie 的「扩展 → 插件 → 发现」中搜索 Mira 并安装，或运行：

```sh
magpie plugin add github:MiraWorkspace/mira-magpie-plugin
```

插件发布到 npm 或 magpie 社区插件仓库后，也可以直接通过 `magpie plugin add magpie-agent-mira` 安装。

### 3. 在 magpie 中启用 Mira

打开 magpie 的「使用 → Agent」，找到 **Mira** 一行并打开开关。magpie 会为 Mira 生成独立的网关密钥，并把网关地址、密钥和模型列表写入本机插件配置。

### 4. 在 Mira 中使用 magpie 模型

重新打开 Mira（或重新进入「设置 → 模型服务」）。在模型服务页面中可以看到 `magpie` 供应商及其模型；在 Mira 的模型选择器中选择需要的模型即可使用 magpie 提供的模型、订阅和路由。

无需在 Mira 中手动填写模型服务的 API Key 或 API 地址，插件会写入 Mira 专用的 magpie 密钥和网关地址。

修改 magpie 中的模型或供应商后，重新打开 Mira 的模型服务页面或重启 Mira 即可看到更新。

## 工作原理

magpie 在本机运行 OpenAI 兼容网关（默认地址为 `http://127.0.0.1:3425/v1`）。本插件在 magpie 的插件宿主中运行，负责把 magpie 配置同步给 Mira：

1. 在 magpie 中打开 Mira 开关后，magpie 把网关地址、Mira 专用密钥和模型列表写入 `~/.mira/.magpie-agent.json`；
2. 插件把这个文件转换成 `~/.mira/config/models.json` 中的专用 `magpie` 供应商；
3. Mira 从模型服务中读取该供应商，后续请求直接发送到 magpie 的本地网关；
4. 关闭开关时，插件恢复原来的 `magpie` 供应商（如果原来存在），或者移除插件新建的供应商。

请求链路如下：

```text
Mira（选择 magpie 供应商的模型）
  → magpie 本地网关（默认 http://127.0.0.1:3425/v1）
  → magpie 中配置的模型、API Key、订阅与路由
```

为了安全地恢复配置，插件首次写入前会把原 `models.json` 备份到 `~/.mira/.magpie-agent.backup.json`，并将恢复状态保存在 `~/.mira/.magpie-agent.state.json`。插件只修改自己管理的 `magpie` 供应商和对应服务，不会改动其他配置，也不会读取或上传 Mira 的会话与本地数据。

## 注意事项

- 安装后需要先打开一次 Mira，让 `~/.mira` 目录存在；
- Mira 正在运行时不会自动刷新已打开的模型服务页面，请重新进入该页面或重启 Mira；
- 建议先在 magpie 的 Agent 页关闭 Mira 开关，再停用或卸载本插件，以便恢复 Mira 的配置；如果直接卸载，可以在 Mira 的模型服务中手动删除 `magpie` 供应商；
- magpie 需要处于运行状态，插件才能同步模型配置；
- 支持 macOS 与 Windows，与 Mira 桌面端支持的平台一致。

## 开发与发布

开发、测试和上架到 magpie 插件市场的说明见仓库内的 `CONTRIBUTING.md`。
