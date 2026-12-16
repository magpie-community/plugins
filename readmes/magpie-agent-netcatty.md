# Magpie Agent: Netcatty

在 [Magpie](https://usemagpie.ai) 的 **Agent** 页面管理 [Netcatty](https://github.com/binaricat/Netcatty)（内置 Catty Agent）：直接将 Magpie 自己的网关（如 `http://127.0.0.1:3425/v1`）与专属 Key 设为 Netcatty 的 **Magpie** 自定义供应商，零额外端口占用、同步当前模型与**思考程度（Reasoning Effort）**，并支持 Skills 资源库同步与断开无损还原。

> Manage [Netcatty](https://github.com/binaricat/Netcatty) (Catty Agent) from [Magpie](https://usemagpie.ai)'s **Agents** page: directly configures Magpie's own gateway (`http://127.0.0.1:3425/v1`) as a custom **Magpie** provider in Netcatty with zero extra ports, model & reasoning effort sync, Library Skills sync, and lossless restore on disconnect.

---

## 核心特性 / Features

- **原生直连 Magpie 网关（零额外端口）**：直接把 Magpie 自己的网关地址（`gateway.v1`，默认 `http://127.0.0.1:3425/v1`）与 `netcatty` 专属网关 Key 写进 Netcatty 的自定义供应商列表，不额外起代理、不占任何端口。
- **Netcatty 界面完整可见**：
  - **设置 → AI → 提供商**：直接显示带图标的 **Magpie** 自定义供应商卡片。
  - **Catty Agent 聊天框模型列表**：直接拉取 Magpie 网关原生 `/v1/models`，列出你在 Magpie 中的全部可用模型与路由组（含上下文窗口大小），可在 Netcatty 聊天框中随时直接下拉切换。
  - **思考程度（Effort）同步显示**：完整启用 Magpie 的 `effort` 字段，自动同步至 Netcatty 的 `advancedParams.reasoningEffort` 与聊天框思考芯片（支持 `low / medium / high / xhigh / max`），所见即所得。
- **零依赖毫秒级自动同步与无损还原**：内置纯 JS Chromium LocalStorage LevelDB 读写器（无原生二进制依赖、无 `postinstall`），监听 Netcatty `SingletonLock` 释放瞬间（~50ms 内）自动写入并备份原配置，在 Magpie 中断开连接时精确还原。
- **Skills 资源库同步**：自动将 Magpie 资源库（Library → Skills）链接至本机 Netcatty 的 `Skills/` 目录（跨 macOS / Linux / Windows）。

---

## 安装 / Installation

### 方式一：通过 Magpie 链接一键打开详情安装

- npm：https://usemagpie.ai/p/magpie-agent-netcatty
- GitHub：https://usemagpie.ai/p/github/Alexhang1314520/magpie-agent-netcatty

### 方式二：在 Magpie 应用中安装

1. 打开 Magpie → **插件（Plugins）** → **添加插件**，输入 `magpie-agent-netcatty`（或 `github:Alexhang1314520/magpie-agent-netcatty`）。

### 方式三：通过 Magpie CLI 安装

```bash
# 从 npm 安装（推荐）
magpie plugin add magpie-agent-netcatty

# 或直接从 GitHub 安装
magpie plugin add github:Alexhang1314520/magpie-agent-netcatty
```

---

## 使用指南 / Usage

1. 打开 **Magpie → Agent → Netcatty**（或在命令行执行）：
   ```bash
   # 选择模型或路由组
   magpie netcatty openai/gpt-5.4
   magpie netcatty group/coding

   # 设置思考程度（Reasoning Effort）
   magpie netcatty effort high
   magpie netcatty effort max
   magpie netcatty effort default

   # 断开 Magpie 并无损还原 Netcatty 原有 AI 配置
   magpie netcatty disconnect
   ```
2. **完全退出（`Cmd + Q`）并重新打开一次 Netcatty**：
   - 因 Netcatty 是 Electron 应用，运行期间会锁定其 Chromium `Local Storage/leveldb`；
   - 退出瞬间（~50ms 内），插件会自动将 **Magpie** 自定义供应商、当前模型与思考程度同步写入 Netcatty；
   - 重新打开 Netcatty 后，在 **设置 → AI → 提供商** 即可看到 **Magpie**，点模型框右侧的刷新按钮（或打开 Catty Agent 聊天框的模型选择器）即可拉取并切换全部 Magpie 模型，以及看到对应的思考程度芯片。

> **卸载前请先断开连接（Disconnect before uninstalling）**：
> 如果在保持接入状态下直接删除本插件，Netcatty 中会保留指向 Magpie 网关的 `Magpie` 自定义供应商条目。卸载前请先在 Magpie 中关闭 Netcatty 接入开关（或运行 `magpie netcatty disconnect`），并退出一次 Netcatty 以自动无损还原原有 AI 配置；如已卸载，也可直接在 Netcatty → **设置 → AI → 提供商** 中手动删除 `Magpie` 条目。

---

## 工作原理 / How It Works

1. **Agent 声明层（`agent.js`）**：运行在 Magpie 的 `moejs` 沙盒中，声明 `netcatty` Agent（启用 `effort: true` 与 `library.skills`），将 Magpie 网关地址、专属 `gateway.key`、所选模型与元数据写入 `~/.config/magpie-netcatty/agent.json`。
2. **Bun 运行时层（`runtime.mjs`）**：
   - 不启动任何 HTTP 服务器、不占用额外端口；
   - 监听 `~/.config/magpie-netcatty/agent.json`、Magpie `settings.json`（读取 `agentEfforts.netcatty`）以及 Netcatty 的 `SingletonLock`；
   - 在多重确认 Netcatty 已退出且释放 LevelDB 锁后，通过标准 LevelDB WAL（`.log`）原子追加写入 `netcatty_ai_providers_v1`、`netcatty_ai_active_provider_v1`、`netcatty_ai_active_model_v1`、`netcatty_ai_agent_provider_map_v1`、`netcatty_ai_agent_model_map_v1`、`netcatty_ai_agent_thinking_map_v1` 与 `META:app://netcatty`，绝不触碰用户的 SSH 主机、密钥或 Vault 数据。

---

## 插件选项 / Options

```bash
magpie plugin options magpie-agent-netcatty '{"syncLevelDB":true}'
```

| 选项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `syncLevelDB` | `boolean` | `true` | 在 Netcatty 未运行时自动同步 / 还原其 Chromium LocalStorage LevelDB |

---

## 测试 / Testing

```bash
npm run check
npm test
npm run test:smoke
```

---

## License

[MIT](./LICENSE)

Netcatty 名称及 [icon.svg](./icon.svg) 图标归 [binaricat/Netcatty](https://github.com/binaricat/Netcatty) 项目所有。
