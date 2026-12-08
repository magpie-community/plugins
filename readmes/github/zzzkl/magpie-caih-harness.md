# magpie-caih-harness

[Magpie](https://usemagpie.ai) **Agent 插件**，将 **Caih Harness**（DeepSeek Harness 0.2+ 定制版，配置目录 `~/.caih-harness`）直接接入 Magpie 的 **Agents 菜单栏**——像原生 DeepSeek Harness 一样一键控制接入/断开、筛选模型、自动同步完整思考等级（`reasoningEfforts`）与协议分组。

## 功能特性

- **原生 Agents 页面管理**：安装后直接在 Magpie 的 **Agents** 列表出现 **Caih Harness** 行，支持：
  - 一键 **接入（Connect）/ 断开（Disconnect）**
  - 按 Agent 勾选要暴露给 Caih Harness 的 Magpie 模型列表
  - Magpie **Library** 支持同步指令（`~/.caih-harness/AGENTS.md`）与 Skills（`~/.caih-harness/skills`）
  - 模型目录变更时随 Magpie 自动同步
- **完整思考等级与元数据**：
  - 按 DSH 规范映射 `reasoningEfforts`（`off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`，含 `off: none` 等别名）；
  - 参照 Magpie 内置 `dsh` 原生协议优先级自动拆分成 `magpie`（`openai-completions`）、`magpie-responses`（`openai-responses`）、`magpie-anthropic`（`anthropic-messages`）三组：官方 OpenAI / Codex / Copilot / Bedrock GPT / ModelScope 等优先走 Responses，支持 `/v1/messages` 的 Claude 模型优先走 Anthropic，其余多协议中转模型默认走 Chat（`magpie`），避免非 Claude 模型被误强制分入 `magpie-anthropic`；
  - 自动写入 `input: [text, image]`、带 DSH compaction headroom 限幅的 `maxTokens`、`streamIdleTimeoutMs: 600000` 及 `supportsStrictMode` / `forceAdaptiveThinking` 等 `compat` 开关。
- **无损保护企业与个人配置**：
  - 编辑 `~/.caih-harness/profiles/<name>/cordis.patch.yml` 时完整保留 `# >>> corp-sync managed` 区块、公司内置 Provider（如 `tokenhub`）、`hiddenCatalogProviders` 与个人手工 `compat` 开关；
  - 编辑 `~/.caih-harness/.credentials.yaml` 时保留 `CORP_JWT`、`MCP_JWT_*` 等公司凭据，仅维护 `refs.MAGPIE_GATEWAY_KEY` 并保持 `0600` 权限；
  - 点击 **Disconnect** 或停用插件时自动清理 Magpie 路由与网关密钥。
- **零冗余入口**：不注册工具（Tools）、不注册假供应商（Providers）、不占用侧边栏页面。

## 实现原理

Caih Harness 的模型配置存放在顶层为 YAML 数组的 `cordis.patch.yml` 中，且桌面端要求将网关密钥写在独立的 `0600` 文件 `.credentials.yaml` 中，而 Magpie 纯 `*.agent.js` 沙箱仅支持编辑单个 YAML mapping / JSON / `.env` 文件。

因此本插件采用 **Agent 声明 + 静默桥接同步** 组合：

1. `caih-harness.agent.js`（`magpie.agent`）向 Magpie 注册 **Caih Harness** Agent，负责在 Agents 页展示、接收用户接入/断开/选模型操作并写入 `~/.caih-harness/.magpie-agent.json`；
2. `index.mjs` 在 Magpie 宿主中静默监听 `.magpie-agent.json`，实时将接入或断开状态原子化同步到 `profiles/*/cordis.patch.yml` 与 `.credentials.yaml`。

## 安装

### 方式一：在 Magpie 插件页搜索安装

仓库发布到 GitHub 并添加 `magpie-plugin` topic 后，在 Magpie → **Plugins → Discover** 搜索 `magpie-caih-harness` 安装，随后即可在 **Agents** 页面看到 **Caih Harness**。

### 方式二：通过 Magpie CLI 安装

```bash
# 从 GitHub 安装
magpie plugin add github:zzzkl/magpie-caih-harness

# 或从本地目录安装
magpie plugin add /path/to/magpie-caih-harness
```

### 通过 CLI 控制接入 / 断开

```bash
magpie caih-harness magpie    # 接入 Magpie
magpie caih-harness default   # 断开并清理
```

## 插件选项（可选）

可在 Magpie → **Plugins → magpie-caih-harness → Options** 配置：

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `caihHome` | `""`（自动使用 `$CAIH_HARNESS_HOME` 或 `~/.caih-harness`） | 自定义 Caih Harness 目录 |
| `profile` | `""`（自动同步所有已发现的 `profiles/*/cordis.patch.yml`） | 仅同步指定 profile（如 `desktop`） |

## 发布到 GitHub

1. 推送为 **Public** 仓库（不要设为 archived 或 fork）。
2. 在 GitHub 仓库右侧 **About → Topics** 添加 **`magpie-plugin`**。
3. 零外部依赖、无需构建步骤，Magpie 的 **Plugins → Discover** 几分钟内即可直接搜到并一键安装。

## 测试

```bash
npm test
# 或
bun test
```

## License

MIT
