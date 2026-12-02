# magpie-agent-reeve

用于将 **Reeve** 接入 [Magpie](https://usemagpie.ai) 本地 AI 网关的外部 Agent 插件（遵循 [Magpie Agent 插件规范](https://usemagpie.ai/docs/zh/plugins#agent-插件)）。

安装后，你可以在 Magpie 的 **Agent** 页面中直接管理 Reeve 使用的模型、路由与用量，而无需在 Reeve 内重复配置多套中转地址和 API Key；关闭开关后，Reeve 会自动恢复使用原有的本地默认模型。

---

## 目录结构

```text
magpie-agent-reeve/
├── package.json     # 插件元数据与 magpie.agent 声明
├── agent.js         # Agent 导出、own() 本地模型发现与 connect() 网关映射
├── agent.test.mjs   # Bun 单元测试
├── LICENSE          # MIT 开源许可证
└── README.md        # 插件专属说明文档
```

---

## 安装与启用

### 1. 添加插件到 Magpie

**方式一（推荐）：通过 Magpie CLI 安装官方社区包**

```bash
magpie plugin add @magpie-community/agent-reeve
```

**方式二：通过 Magpie 桌面应用安装**

打开 Magpie 应用 → **插件 → 发现 → Agent**，找到 **Reeve**（`@magpie-community/agent-reeve`）一键安装。

**方式三：本地开发调试**

```bash
git clone https://github.com/MokitaStark/magpie-agent-reeve.git
magpie plugin add ./magpie-agent-reeve
```

> **注意**：请勿同时安装 `@magpie-community/agent-reeve` 与本仓库本地/GitHub 版本（两者共用同一 Agent ID `reeve`，重复安装会导致冲突）。

### 2. 初始化 Reeve 本地配置

Reeve 在启动初始化模型服务时，会自动创建 `~/.config/reeve/` 目录并生成 `~/.config/reeve/models.json`。

若你在 Magpie 的 `magpie agents` 列表中看到 `Reeve` 显示为 `not detected`：

1. 启动一次 Reeve 应用，确保 `~/.config/reeve/models.json` 已生成；
2. 再次执行 `magpie agents` 或刷新 Magpie 的 Agent 页面即可检测到 `Reeve`。

---

## 工作原理

### 1. 本地配置文件协议（`~/.config/reeve/models.json`）

本插件跨平台统一使用 `~/.config/reeve/models.json` 与 Reeve 协同（与 Reeve 应用数据目录解耦，卸载或重装应用不会丢失外部网关配置；亦可通过环境变量 `REEVE_MODELS_CONFIG` 覆盖路径）：

- **Reeve → 本地配置文件**：
  - Reeve 初始化（`NewModels`）以及保存/删除全局模型、修改默认模型时，会自动将非敏感的全局模型列表（标记 `"source": "reeve"`）和 `defaultModel` 同步写入 `~/.config/reeve/models.json`；
  - API Key 等敏感凭据仍保存在 Reeve 本地加密密钥库（`credentials.key` + SQLite `secrets` 表）中，不会以明文写入配置文件；
  - 若 `~/.config/reeve/models.json` 因目录权限等原因无法写入，Reeve 会静默回退到仅使用本地 SQLite，不阻塞正常业务流程。
- **Magpie → 本地配置文件**：
  - 通过 `merge: ["models"]` 将 Magpie 提供的模型合并写入 `models` 字段，不会覆盖 Reeve 自身标记为 `"source": "reeve"` 的模型；
  - 通过 `connect()` 将网关地址与专属密钥写入 `gateway.baseUrl` 与 `gateway.apiKey`，并将 `defaultModel` 更新为选中的模型 ID；
  - 导出 `own({ config })` 从 `models` 中筛选 `"source": "reeve"` 的条目，使你在 Magpie 的模型选择器中可以直接切回 Reeve 自己的本地模型。

### 2. 模型解析优先级与回退机制

Reeve 解析会话模型时按以下顺序生效：

1. **显式指定模型**（优先级最高）：对话、任务、阶段、角色或项目上显式选择的模型保持不变，不受外部网关覆盖；
2. **外部中转网关模型**：当上述层级均未显式指定模型，且 `~/.config/reeve/models.json` 中存在有效的 `gateway.baseUrl`、`gateway.apiKey` 以及非 `"source": "reeve"` 的 `defaultModel` 时，Reeve 自动解析为 `gateway:<defaultModel>`；
3. **Reeve 默认模型**（兜底）：在 Magpie 中关闭 Reeve 连接开关或切回 Reeve 本地模型后，Magpie 会自动清除 `gateway` 字段与它写入的外部模型条目并还原 `defaultModel`，Reeve 自动恢复使用自身设置的默认模型。

### 3. 请求识别与计费换算

- **网关识别**：Magpie 为 Reeve 分配专属 `gateway.key`；同时 Reeve 后台发往 OpenAI 兼容与 Anthropic 接口的请求均附带 `User-Agent: reeve/0.2.0`，配合插件的 `ua: ["reeve"]` 实现双重识别。
- **限额与价格换算**：`connect()` 会将模型的 `context` 与 `output` 规范化至 Reeve 允许的区间（`contextWindow ∈ [2048, 4000000]`，默认 `256000`；`maxOutputTokens ∈ [1, 1000000]`，默认 `128000` 且 `< contextWindow`），并将 Magpie 返回的每 token 美元单价自动乘以 `1,000,000` 换算为 Reeve 的每百万 token 美元价格（`inputPrice` / `outputPrice` / `cacheReadPrice` / `cacheWritePrice`）。
- **只读保护**：由外部网关同步的模型在 Reeve 中带有 `gateway:` ID 前缀与 `"vendor": "gateway"`，禁止在 Reeve 内直接删除（需在 Magpie 中切换或关闭连接）。

---

## 配置文件示例

接入 Magpie 后，`~/.config/reeve/models.json` 的典型结构如下（`source: "reeve"` 为 Reeve 同步的本地模型，其余为中转路由合并写入的模型）：

```json
{
  "version": 1,
  "defaultModel": "anthropic/claude-sonnet-4-6",
  "gateway": {
    "baseUrl": "http://127.0.0.1:3425/v1",
    "apiKey": "magpie-agent-reeve-key"
  },
  "models": {
    "local-model-uuid": {
      "id": "local-model-uuid",
      "name": "Local OpenAI",
      "provider": "openai-compatible",
      "vendor": "openai",
      "baseUrl": "https://api.openai.com/v1",
      "model": "gpt-4.1-mini",
      "source": "reeve",
      "contextWindow": 128000,
      "maxOutputTokens": 16384
    },
    "anthropic/claude-sonnet-4-6": {
      "id": "anthropic/claude-sonnet-4-6",
      "name": "Claude Sonnet 4.6",
      "provider": "openai-compatible",
      "contextWindow": 200000,
      "maxOutputTokens": 16384,
      "inputPrice": 3,
      "outputPrice": 15,
      "cacheReadPrice": 0.3,
      "cacheWritePrice": 3.75
    }
  }
}
```

---

## 开发与测试

- **运行插件单元测试**：

```bash
bun test ./agent.test.mjs
```

也可直接运行 `bun test`。

> **开发注意事项**：`agent.js` 运行在 Magpie 受限的 `moejs` 沙箱中，不能导入 Node.js 内置模块（如 `node:fs`、`node:path`）或外部 npm 依赖，仅使用纯标准 JavaScript 编写。
