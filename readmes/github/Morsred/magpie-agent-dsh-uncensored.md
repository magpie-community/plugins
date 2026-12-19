# magpie-agent-dsh-uncensored

用于 [Magpie](https://usemagpie.ai/) 的 **Agent 插件**，可将 **DeepSeek Harness Uncensored**（`~/.dsh-uncensored`）作为独立卡片接入 Magpie 的 **Agents 页**，与官方版 DeepSeek Harness（`~/.dsh`）并列管理、互不干扰。

> 原项目地址：[Water-Run/deepseek-harness-uncensored](https://github.com/Water-Run/deepseek-harness-uncensored)

## 功能特点

- **独立 Agent 页签**：在 Magpie 的 **Agents 页** 中与内置的 `DeepSeek Harness` 并列显示为 **DeepSeek Harness Uncensored**（`dsh-uncensored`），自带图标、原生模型选择器、开关控制以及独立的网关 Key 与用量统计。
- **零外部依赖**：直接复用 Magpie 内置的 Bun 运行时（`Bun.YAML`），无需安装任何 `node_modules`。
- **智能协议分流**：自动将 Claude / 仅支持 `/v1/messages` 的模型写入 `magpie-anthropic`（`anthropic-messages`），其余模型写入 `magpie`（`openai-completions`）。
- **无损合并与干净还原**：
  - 将 `magpie` / `magpie-anthropic` 与默认模型自动同步到 `~/.dsh-uncensored/profiles/desktop/cordis.patch.yml`，完整保留你原有的自定义模型供应商、搜索插件等所有个人配置。
  - 自动将 `MAGPIE_GATEWAY_KEY` 同步写入 `~/.dsh-uncensored/.env` 和 `~/.dsh-uncensored/.credentials.yaml`。
  - 在 Magpie 中断开连接时，自动清理注入的 provider 和密钥，并将 `agent-default-model` 原样还原。

## 安装方法

### 直接从 GitHub 安装（推荐）

```bash
magpie plugin add github:Morsred/magpie-agent-dsh-uncensored
```

### 从本地克隆安装

```bash
git clone https://github.com/Morsred/magpie-agent-dsh-uncensored.git
magpie plugin add ./magpie-agent-dsh-uncensored
```

安装完成后，如果 Magpie 界面尚未刷新出新条目，完全退出并重新打开一次 Magpie 即可。

## 使用说明

### 在 Magpie 界面中使用

1. 打开 Magpie → 进入 **Agents** 页。
2. 找到 **DeepSeek Harness Uncensored**，在下拉列表中选择任意 Magpie 模型即可自动同步。
3. 如 **DeepSeek Harness Uncensored** 当前正在运行，重启应用后生效。
4. 随时可在 Magpie 中关闭开关 / 断开连接，原配置会自动还原。

### 通过命令行使用

```bash
# 查看已识别的 Agent（同时显示原版与 Uncensored 版）
magpie ls

# 查看可用模型列表
magpie models dsh-uncensored

# 接入并指定模型
magpie dsh-uncensored <provider/model>

# 断开连接并还原原配置
magpie dsh-uncensored disconnect
```

## 工作原理

由于 DeepSeek Harness Uncensored 的补丁配置 `~/.dsh-uncensored/profiles/desktop/cordis.patch.yml` 是顶层 YAML 数组，且密钥同时涉及 `.env` 与 `.credentials.yaml`，本插件采用 Magpie 官方文档的「[需要运行时的 Agent 插件](https://usemagpie.ai/docs/zh/plugins#agents)」架构：

1. **`agent.js`**（moejs 沙盒）：声明 `dsh-uncensored` Agent 卡片，由 Magpie 原生写入网关地址、专属 Key、当前选中模型与模型列表至 `~/.dsh-uncensored/magpie-state.json`。
2. **`main.mjs`**（由 Magpie 托管的 Bun 运行时）：监听 `~/.dsh-uncensored/magpie-state.json` 的变更，原子同步到 `cordis.patch.yml`、`.env` 和 `.credentials.yaml`，并在首次接入前将原 `agent-default-model` 备份至 `~/.dsh-uncensored/magpie-backup.json` 以便断开时精准恢复。

## 卸载方法

```bash
magpie dsh-uncensored disconnect
magpie plugin rm github:Morsred/magpie-agent-dsh-uncensored
```

## 致谢

- [DeepSeek Harness Uncensored](https://github.com/Water-Run/deepseek-harness-uncensored)（作者：[Water-Run](https://github.com/Water-Run)）
- [Magpie](https://usemagpie.ai/) 插件生态与 Agent 插件机制

## 开源许可

[MIT](LICENSE)
