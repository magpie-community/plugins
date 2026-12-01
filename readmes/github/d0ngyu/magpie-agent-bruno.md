[简体中文](README.md) | [English](README.en.md)

# Bruno · Magpie Agent

把 Magpie 的 OpenAI-compatible 网关和模型列表接入 **Bruno 4.x** 的 AI 功能。

安装插件后，Magpie 的 **Agents** 页会出现 **Bruno**。选择一个模型，插件会把 Magpie endpoint、完整模型列表、默认模型和自动补全模型写入 Bruno 真正读取的 `preferences.json`。断开连接时，只还原插件接管过的字段，不改 Bruno 源码。

- 适配版本：**Bruno 4.x**，已在 Windows 的 **Bruno 4.4.0** 上完成实机验证。
- 平台：Windows、macOS、Linux。
- 架构参考：[zonsunny/magpie-agent-dbx](https://github.com/zonsunny/magpie-agent-dbx)（MIT）。

> Bruno 目前没有第三方桌面插件 API，因此本项目采用 Magpie Agent Plugin 机制：Magpie 提供 Agents 页面和模型选择，插件负责安全地合并 Bruno 配置。

## 特性

- **写入真实配置**：更新 Bruno `preferences.json` 中的 `ai.openaiCompatibleEndpoints`、`ai.providers`、`ai.defaultModel` 和 `ai.autocomplete.model`。
- **只管理自己的 endpoint**：固定使用 `id=magpie`，保留其他 OpenAI-compatible endpoint、provider、模型开关和密钥。
- **同步全部模型**：将 Magpie 当前可用模型同步到 Bruno，并在重复同步时保留已有的内部 UUID。
- **聊天与自动补全可用**：将选中的 Magpie 模型同时设为 Bruno 默认聊天模型和自动补全模型。
- **断开即还原**：首次接管前记录相关 AI 配置；断开连接时按快照恢复。
- **不处理 API Key**：插件不读取或写入 Bruno 的 `ai-keys.json`，适用于本机免鉴权的 Magpie 网关。
- **跨平台**：自动识别 Windows、macOS 和 Linux 的 Bruno 用户数据目录。
- **安全写入**：首次修改前备份；使用临时文件加原子替换，并对 Windows 文件锁进行重试。

## 环境要求

- 已安装 **Magpie**，默认本机网关 `http://127.0.0.1:3425/v1` 可访问。
- 已安装 **Bruno 4.x**，并至少启动过一次，确保 `preferences.json` 已生成。
- Magpie 中至少有一个可用模型。
- 本机 Magpie 网关未启用需要 Bruno 填写的 API Key。如果启用了网关鉴权、TLS 或 mTLS，请先确认 Bruno 能直接访问该地址。
- Node.js ≥ 22.5 **仅用于体检、测试和源码开发**；插件本身运行在 Magpie 自带的 Bun 宿主中。

## 安装

### 通过 Magpie CLI 安装（推荐）

```bash
magpie plugin add github:d0ngyu/magpie-agent-bruno
```

### 通过 Magpie Plugins 页面安装

在 Magpie → **Plugins** 中添加：

```text
github:d0ngyu/magpie-agent-bruno
```

### 一键安装脚本

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/d0ngyu/magpie-agent-bruno/main/install.sh | sh
```

```powershell
# Windows
powershell -c "irm https://raw.githubusercontent.com/d0ngyu/magpie-agent-bruno/main/install.ps1 | iex"
```

### 从源码安装

```bash
git clone https://github.com/d0ngyu/magpie-agent-bruno.git
cd magpie-agent-bruno
magpie plugin add /absolute/path/to/magpie-agent-bruno
```

安装后打开或重启 Magpie。插件加载时会创建 Bruno 检测链接：

```text
~/.config/magpie/bruno-home -> Bruno 用户数据目录
```

运行以下命令，应能看到 **Bruno**：

```bash
magpie ls
```

## 快速上手

1. **完全退出 Bruno**。Bruno 会缓存 AI 配置，运行期间退出可能覆盖刚写入的文件。
2. 在 Magpie → **Agents → Bruno** 选择模型，或使用 CLI：

   ```bash
   magpie models bruno
   magpie bruno <model>
   ```

3. 等待约 **2 秒**，让插件把选择写入 Bruno。
4. 重新打开 Bruno，进入 **Preferences → AI → Configuration**。确认：
   - AI Features 已开启；
   - **Magpie** endpoint 已启用；
   - 模型列表来自 Magpie；
   - 默认模型和自动补全模型是刚才选择的模型。

切换模型时同样建议先完全退出 Bruno，选择新模型，等待约 2 秒后再打开。

## 断开与还原

**先完全退出 Bruno**，再执行：

```bash
magpie bruno default
```

等待约 2 秒，让插件恢复原配置后，再重新打开 Bruno。

断开时会：

- 删除或恢复 id 为 `magpie` 的 endpoint；
- 恢复 `openai-compatible:magpie` provider 的原值；
- 当默认模型或自动补全模型仍指向插件写入的模型时，恢复原值；
- 仅当 AI 开关是插件打开时，才恢复为关闭；
- 清理插件接管过的模型开关和状态文件。

Magpie 可能保留一个空的选择文件桩（`{"gateway":{}}`），插件会将其视为已断开。

## 更新与卸载

### 更新插件

```bash
magpie plugin update
```

也可以重新执行安装命令。更新后建议重启 Magpie。

### 卸载插件

> **不要直接删除插件。** 先断开并等待配置还原，否则 Bruno 中可能残留 Magpie endpoint。

1. 完全退出 Bruno。
2. 执行 `magpie bruno default`。
3. 等待约 2 秒，确认 Bruno AI 配置已还原。
4. 删除插件：

   ```bash
   magpie plugin rm magpie-agent-bruno
   ```

5. 如需清理历史备份，可手动删除 `~/.config/magpie/bruno-backups/`。

## 常用命令

| 操作 | 命令 |
| :--- | :--- |
| 安装插件 | `magpie plugin add github:d0ngyu/magpie-agent-bruno` |
| 更新插件 | `magpie plugin update` |
| 查看已检测到的 agent | `magpie ls` |
| 查看 Bruno 可用模型 | `magpie models bruno` |
| 查看当前 Bruno 模型 | `magpie bruno` |
| 设置 Bruno 模型 | `magpie bruno <model>` |
| 断开并还原 | `magpie bruno default` |
| 删除插件 | `magpie plugin rm magpie-agent-bruno` |

## 工作原理

```text
index.mjs（Magpie 的 Bun 插件宿主）
    │  查找 Bruno 用户数据目录并维护检测链接
    │  ~/.config/magpie/bruno-home -> <Bruno userData>
    ▼
Magpie Agents → Bruno → 选择模型
    │
    ▼
bruno.agent.mjs（Magpie agent 沙箱，只返回 JSON）
    │  gateway.url / gateway.key / model / models
    ▼
~/.config/magpie/bruno-agent.json
    │
    ▼
index.mjs（约 2 秒轮询一次）
    │  只合并插件自己的 endpoint、provider 和模型字段
    ▼
Bruno preferences.json
  ai.enabled = true
  ai.openaiCompatibleEndpoints[] += {
    id: "magpie",
    name: "Magpie",
    baseURL: "http://127.0.0.1:3425/v1",
    models: [...]
  }
  ai.providers["openai-compatible:magpie"].enabled = true
  ai.defaultModel = <当前 Magpie 模型>
  ai.autocomplete.model = <当前 Magpie 模型>
    │
    ▼
重启 Bruno 后从 preferences.json 加载
    ▼
Magpie 本机网关 http://127.0.0.1:3425/v1
```

Bruno 在启动时会缓存 AI 配置；插件修改文件后，必须重启 Bruno 才能加载新配置。

## 跨平台数据目录

| 平台 | Bruno 用户数据 |
| :--- | :--- |
| Windows | `%APPDATA%\bruno` |
| macOS | `~/Library/Application Support/bruno` |
| Linux | `$XDG_CONFIG_HOME/bruno`，默认 `~/.config/bruno` |

如果 Bruno 使用了自定义数据目录，请把环境变量设置给 **Magpie 进程**，而不是只写在当前终端后去启动一个已经运行的 Magpie。

```bash
# macOS / Linux
export BRUNO_DATA_DIR=/path/to/bruno-user-data
```

```powershell
# Windows PowerShell
$env:BRUNO_DATA_DIR = 'C:\path\to\bruno-user-data'
```

也兼容 Bruno 开发模式使用的 `ELECTRON_USER_DATA_PATH`。设置后需要从同一环境重新启动 Magpie。

## 故障排查

- **`magpie ls` 没有 Bruno**：确认 Bruno 已启动过一次且 `preferences.json` 存在；打开或重启 Magpie，让插件创建 `~/.config/magpie/bruno-home`。
- **Bruno 里没有 Magpie**：完全退出并重启 Bruno。Bruno 只在启动时读取 AI 配置。
- **刚选完模型就被旧配置覆盖**：选择模型前先完全退出 Bruno，等待约 2 秒后再打开。
- **Magpie endpoint 被禁用**：在 Magpie 中重新选择一次模型，插件会重新启用自己的 provider。
- **端口不是 3425**：插件使用 Magpie Agents 页面传入的网关地址，不需要手工修改 endpoint。
- **网关要求 API Key**：当前版本不会向 Bruno 写入 Magpie 密钥，请使用本机免鉴权网关。
- **源码体检**：在仓库目录运行 `node tools/doctor.mjs`；可通过 `--json` 输出详细信息。
- **想手工恢复**：查看 `~/.config/magpie/bruno-backups/` 下最新目录中的 `preferences.json`；正常恢复仍应优先使用 `magpie bruno default`。
- **不要同时运行多个 Magpie 实例**：避免多个宿主同时轮询并写入 Bruno 配置。

## 安全说明

- 插件只修改 Bruno 用户数据目录下的 `preferences.json`。
- 不修改 collection、环境变量文件或 Git 文件。
- 不读取或写入 Bruno 的 `ai-keys.json`。
- 首次修改前生成备份；写入使用临时文件和原子替换。
- Magpie 网关仅监听本机时，请求不会离开本机。

## 开发与验证

```bash
git clone https://github.com/d0ngyu/magpie-agent-bruno.git
cd magpie-agent-bruno
npm test
npm run check
node tools/doctor.mjs
```

测试覆盖跨平台路径、JSON 合并与幂等、模型 UUID 保留、断开还原、配置损坏保护、空选择文件桩以及 Magpie selection 双格式解析。

主要文件：

| 文件 | 作用 |
| :--- | :--- |
| `bruno.agent.mjs` | 声明 Magpie Agent，生成模型选择 JSON |
| `index.mjs` | Magpie Bun 插件宿主，轮询并同步 Bruno 配置 |
| `lib/bruno-store.mjs` | 解析、合并和还原 Bruno AI 配置 |
| `lib/paths.mjs` | 跨平台路径、检测链接、备份和原子写入 |
| `tools/doctor.mjs` | 只读环境诊断 |
| `test/` | 自动化测试 |

## 参考与许可

本项目参考了 [zonsunny/magpie-agent-dbx](https://github.com/zonsunny/magpie-agent-dbx) 的 Magpie Agent Plugin 架构，针对 Bruno 的 `preferences.json` 重新实现。

MIT。Bruno 名称与图标归 Bruno 项目所有；图标取自 Bruno 官方仓库（MIT）。
