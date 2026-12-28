# magpie-plugin-pilotdeck

为 **Magpie** 添加 **PilotDeck**（OpenBMB/PilotDeck 桌面版）支持的插件：

- 在 Magpie 的 Agents 页面出现 PilotDeck 一行，选择 Magpie 模型后写入 `~/.pilotdeck/pilotdeck.yaml`；
- 后台自动把 Magpie 的 `/v1/models` 模型列表同步进 `pilotdeck.yaml` 中所有指向本机 Magpie 网关的 provider（包括 `magpie` 和旧式 `127-0-0-1`）；
- 为每个模型自动配置：
  - **是否可以思考**：`capabilities.supportsThinking`、`thinking.state: enabled`、`thinking.efforts`、`thinking.format: openai`；
  - **是否可以使用工具/联网**：`capabilities.supportsToolUse`（PilotDeck 的 `web_search` 等工具受它控制）；
  - 上下文/输出长度、多模态输入（`text` / `image` / `pdf` / `audio`，自动过滤 PilotDeck 不支持的 `video`）。

参考实现与社区约定：[magpie-community/plugins](https://github.com/magpie-community/plugins)、[XiaoXiaoguo-max/PilotDeck-magpie-agent](https://github.com/XiaoXiaoguo-max/PilotDeck-magpie-agent)。

## 工作方式

插件包含两部分：

1. `pilotdeck.agent.mjs`（moejs，Agents 页面）
   - 声明 `pilotdeck` agent，配置路径 `~/.pilotdeck/pilotdeck.yaml`；
   - 选中 Magpie 模型时写入 `model.providers.magpie` 和 `agent.model: magpie/<model-id>`；
   - 同时声明 Library 写入位置：`PILOTDECK.md`、`mcp.json`、`skills/`。

2. `dist/index.mjs`（Bun 插件宿主，由 `src/index.mjs` 打包）
   - 插件加载后 1.5 秒首次同步，之后每 15 秒检查一次；
   - 只更新已存在的、指向本机 Magpie 网关的 OpenAI 协议 provider；
   - 不会在 provider 被删除后自动重建（因此在 Magpie Agents 页面断开 PilotDeck 后不会被重新写回）；
   - 提供 `pilotdeck_sync` 工具，可手动强制同步或创建 `magpie` provider。

同步时只改 provider 的 `models`（新建 provider 时写入 `protocol/url/apiKey/timeoutMs`），保留 `agent.model`、`router`、`tools.webSearch` 和其余配置及注释。旧的 `127-0-0-1` provider 如果仍被 `router` 引用，会原地更新而不是删除。

`/v1/models` 只列聊天模型；如果配置里已有、但 `/v1/models` 不再列出的模型仍被 `agent.model` / `router`（例如 `router.tokenSaver.judge` 的 decision model）等字段引用，插件会保留该模型，避免同步后 `pilotdeck.yaml` 校验失败。未被引用的旧模型会被移除。
保留/恢复这类"孤儿"模型时，如果它是能力缺失的最小定义（只有 `capabilities.supportsThinking`/`supportsToolUse`），插件会从 `/v1/models` 的同名基础模型行继承完整能力（上下文/输出上限、thinking、多模态输入），匹配时忽略 provider 前缀（`workbuddy/kimi-k3.1-pro-highspeed` → `auto/kimi-k3.1-pro`）和 `-highspeed` 这类速度后缀；找不到同名行才回退到保证启动的最小定义。

### 能力映射

| PilotDeck 字段 | 来源（Magpie `/v1/models`） | 说明 |
|---|---|---|
| `capabilities.maxContextTokens` | `context_length` / `context_window` / `max_input_tokens` | 正整数才写入 |
| `capabilities.maxOutputTokens` | `max_output_tokens` | 正整数才写入 |
| `capabilities.supportsThinking` | `reasoning === true` 或存在推理档位 | 显式写入 `true` / `false` |
| `thinking` | `reasoning_levels` / `supported_reasoning_levels` | `state: enabled`；档位只保留 `low/medium/high/xhigh/max`；空档位表示不发送 effort、使用服务端默认思考 |
| `capabilities.supportsToolUse` | `tool_call !== false` | PilotDeck 的 `web_search`、文件、终端等所有工具都受此开关控制 |
| `multimodal.input` | `modalities.input` | 只保留 `text/image/pdf/audio` |

> **关于“联网”**：PilotDeck 没有单独的“模型原生联网”字段，网页搜索是内置 `web_search` 工具。模型要能联网，需要 `capabilities.supportsToolUse: true` 且 `tools.webSearch` 已启用并有可用的搜索 provider/API key。本插件同步前者，**不修改**后者（保留你在 PilotDeck 里已有的搜索配置，例如百度搜索 key）。如果 `tools.webSearch` 尚未配置，请在 PilotDeck 的设置里配置搜索 API。

> **关于 `thinking.state`**：PilotDeck 的 `state: default` 会直接关闭思考（`resolveThinkingPlan` 提前返回），所以本插件对推理模型写 `state: enabled`，而不是社区旧插件里的 `default`。

### 自动同步与 Agents 页面的配合

`connect()` 运行时只能拿到 Magpie agent 接口提供的 `id/name/context/output/images/efforts`，没有 `reasoning` / `tool_call` 标志，因此 Agents 页面首次写入的 `supportsToolUse`/`supportsThinking` 是近似值。Bun 宿主启动后的后台同步会用 `/v1/models` 的完整字段在 15 秒内修正（包括“有推理但无档位”的模型和 `tool_call: false` 的模型）。

## 安装

要求：Magpie 正在运行，PilotDeck 已安装（配置目录 `~/.pilotdeck`）。

直接从 GitHub 安装：

```sh
magpie plugin add github:wuodetian/magpie-plugin-pilotdeck
```

或从本地源码构建后安装：

```sh
git clone https://github.com/wuodetian/magpie-plugin-pilotdeck.git
cd magpie-plugin-pilotdeck
npm install
npm run build
magpie plugin add .
```

安装后：

- 在 Magpie 的 **Agents** 页面选择 **PilotDeck** 并选一个 Magpie 模型；
- 或让后台同步直接更新现有 `127-0-0-1` / `magpie` provider；
- 如果没有指向 Magpie 的 provider，可执行工具强制创建：

```sh
magpie tool magpie-plugin-pilotdeck_pilotdeck_sync --force true
magpie tool magpie-plugin-pilotdeck_pilotdeck_sync --dryRun true
```

或让任意已连接 Magpie 的 agent 通过 MCP 工具端点 `/mcp/magpie/tools` 调用 `magpie-plugin-pilotdeck_pilotdeck_sync`（工具注册名带插件前缀）。

**重启 PilotDeck** 后新模型和能力配置才会生效（PilotDeck 在启动时读取 `pilotdeck.yaml`）。

## 工具 `pilotdeck_sync`

| 参数 | 类型 | 说明 |
|---|---|---|
| `force` | boolean | 没有 Magpie provider 时创建 `magpie` provider |
| `dryRun` | boolean | 只报告将发生的变更，不写文件 |

MCP / CLI 中的完整工具名是 `magpie-plugin-pilotdeck_pilotdeck_sync`。

返回示例：

```json
{
  "ok": true,
  "changed": true,
  "createdProvider": false,
  "providerIds": ["127-0-0-1"],
  "modelCount": 63,
  "thinkingModels": 62,
  "toolUseModels": 62,
  "webSearch": { "configured": true, "enabled": true, "provider": "baidu" }
}
```

## 开发与验证

```sh
npm test          # node --test，覆盖能力映射、YAML 原地更新、force/dryRun、fetch
npm run build     # 用 Bun 把 yaml 依赖打进 dist/index.mjs，本地安装无需 node_modules
```

- `src/model-config.mjs`：纯函数，moejs 与 Bun 共用；
- `src/sync.mjs`：读取 `/v1/models`、解析并原地更新 `pilotdeck.yaml`；
- `src/index.mjs`：Bun 插件入口、后台定时同步和 `pilotdeck_sync` 工具；
- `dist/index.mjs`：打包产物（`package.json` 的 `main`）。

## 发布

- GitHub：<https://github.com/wuodetian/magpie-plugin-pilotdeck>
- 仓库已带 `magpie-plugin` topic。
- 按 Magpie 社区规则，发布到 npm 后插件页会自动收录：

```sh
npm publish --registry=https://registry.npmjs.org
```

## 更新记录

- **0.1.2**
  - 孤儿模型不再写裸最小定义：从网关同名基础模型行继承完整能力，PilotDeck 上下文计量恢复正确；
  - 配置写入改为重试式 rename 原子写，消除 PilotDeck 启动时读到半截 YAML 导致 `invalidConfiguration`（gateway exit code 1）的竞态窗口。
- **0.1.1**：首个发布版本。

## 许可

MIT
