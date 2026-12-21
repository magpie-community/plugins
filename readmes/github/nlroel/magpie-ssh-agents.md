# SSH Agents

[English](#english) · [中文](#中文说明)

## English

SSH Agents is a [Magpie](https://usemagpie.ai) page plugin that discovers coding agents on your SSH servers and lets you manage them from a Magpie-style Agents page.

Supported agents:

- Claude Code
- Codex
- OpenCode
- Grok Build
- DeepSeek Harness

### Features

- **Automatic discovery** — add an SSH server (or import one from `~/.ssh/config`) and SSH Agents finds the supported coding agents installed on it.
- **Magpie-style Agents page** — browse agents by server, expand details, and pick models and settings in one place.
- **Guided setup** — a short setup flow creates a dedicated gateway key, adds a server, and helps confirm the gateway address.
- **Connect and sync** — choose a model for an agent and turn it on; the plugin writes the config to the server and keeps it in sync. Turn it off to disconnect and restore the previous config.
- **Per-agent settings** — adjust reasoning effort, permission mode, and other agent-specific options for Claude Code, Codex, OpenCode, and Grok.
- **Model list and favorites** — limit which models an agent shows, reorder them, and save favorites.
- **Multiple servers** — manage agents on any number of SSH servers from one page.

### Requirements

- Magpie 0.1.5054 or newer
- Passwordless SSH access to the servers you add (`ssh <host>` works in a terminal without prompting)

### Install

From GitHub:

```bash
magpie plugin add github:nlroel/magpie-ssh-agents
```

Or from a local checkout:

```bash
magpie plugin add .
```

### Usage

1. Open **SSH Agents** in Magpie.
2. Follow the setup steps: create the gateway key, add an SSH server, and confirm the gateway address.
3. Pick a model for an agent and turn its switch on to connect. The config is synced to the server automatically.
4. Expand an agent to change its settings or model list. Turn the switch off to disconnect and restore the previous config.

### Options

| Option | Default | Description |
| --- | --- | --- |
| `port` | `3489` | Local port used by the plugin page |
| `gatewayKey` | `""` | Optional manual gateway key; usually created by the setup page |
| `gatewayUrl` | `""` | Optional gateway address used for all servers |
| `probeIntervalMin` | `30` | Minutes between automatic discovery refreshes; `0` disables periodic probing |

### Tests

```bash
bun test
```

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party notices.

## 中文说明

SSH Agents 是一个 [Magpie](https://usemagpie.ai) 页面插件：自动发现 SSH 服务器上的 coding agent，并在 Magpie 风格的 Agents 页面中统一管理。

支持的 Agent：Claude Code、Codex、OpenCode、Grok Build、DeepSeek Harness。

### 功能

- **自动发现**：添加 SSH 服务器（或从 `~/.ssh/config` 导入），自动识别服务器上已安装的 coding agent。
- **Magpie 风格页面**：按服务器列出 Agent，展开详情即可选择模型和调整设置。
- **引导式初始化**：通过几步完成创建专用网关密钥、添加服务器、确认网关地址。
- **连接与同步**：为 Agent 选择模型并打开开关即可连接，配置会自动同步到服务器；关闭开关会断开并恢复原配置。
- **各 Agent 设置**：支持推理强度、权限模式等 Agent 专属选项（Claude Code、Codex、OpenCode、Grok）。
- **模型列表与收藏**：限制 Agent 可见的模型、调整顺序并收藏常用模型。
- **多服务器管理**：在同一个页面管理多台 SSH 服务器上的 Agent。

### 环境要求

- Magpie 0.1.5054 或更新版本
- 能免密 SSH 登录要添加的服务器（终端里 `ssh <主机>` 无需输入密码）

### 安装

从 GitHub 安装：

```bash
magpie plugin add github:nlroel/magpie-ssh-agents
```

或在本地仓库目录执行：

```bash
magpie plugin add .
```

### 使用

1. 在 Magpie 中打开 **SSH Agents**。
2. 按页面提示完成初始化：创建网关密钥、添加 SSH 服务器、确认网关地址。
3. 为 Agent 选择模型并打开开关即可连接，配置会自动同步到服务器。
4. 展开 Agent 可调整设置和可见模型；关闭开关会断开并恢复原配置。

### 插件选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `port` | `3489` | 插件页面使用的本地端口 |
| `gatewayKey` | `""` | 可选的手动网关密钥；通常由初始化页面自动创建 |
| `gatewayUrl` | `""` | 可选的全局网关地址 |
| `probeIntervalMin` | `30` | 自动重新发现 Agent 的间隔（分钟）；`0` 关闭周期探测 |

### 测试

```bash
bun test
```

第三方声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
