# opencode-rainyun-auth

雨云 AI 大模型平台（[ai.rainyun.com](https://ai.rainyun.com)）的 [Magpie](https://usemagpie.ai) / [OpenCode](https://opencode.ai) 供应商插件。

## 功能特性

- **零依赖，兼容 Magpie / OpenCode 1.x / OpenCode 2.x**：原生 ESM，仅使用 Node / Bun 内置 `fetch`。
- **API Key 一键接入**：直接粘贴雨云控制台生成的 API Key（`sk-…`）即可保存使用。
- **动态模型列表与多协议适配**：
  - 自动拉取当前 API Key 允许调用的模型（遵循雨云控制台的模型白名单）。
  - 自动过滤非对话模型（如 Embedding / Rerank / 文生图 / 文生视频 / TTS 等）。
  - 结合雨云 New API 网关能力按模型族选择首选协议，并声明备选协议（`also`）：
    - Claude 系列：`@ai-sdk/anthropic`（`/v1/messages`）
    - GPT-5 / GPT-6 / o1 / o3 / o4 / Codex 系列：`@ai-sdk/openai`（`/v1/responses`）
    - DeepSeek / GLM / Kimi / Qwen / MiniMax / Doubao / Gemini 等：`@ai-sdk/openai-compatible`（`/v1/chat/completions`）
- **用量与余额卡片**：
  - 自动读取雨云 New API `/v1/dashboard/billing/subscription`、`/v1/dashboard/billing/usage` 与 `/api/status` 汇率配置，在 Magpie 用量卡片展示剩余额度（CNY / USD）、密钥已用额度及有效期。
  - 若上游关闭计费接口，自动降级为 `/v1/models` 存活探测，不误判账号过期。

## 安装

### 在 Magpie 中安装（推荐）

```sh
magpie plugin add github:PaidaxingTuT/magpie-rainyun-ai
magpie plugin login rainyun
```

也可直接在 Magpie 应用的 **Plugins → Discover** 中搜索 `雨云 AI` 安装。

### 本地源码安装（开发 / 调试）

```sh
magpie plugin add /path/to/magpie-rainyun-ai
magpie plugin login rainyun
```

### 在 OpenCode 中使用

在 `opencode.json` 中添加：

```json
{
  "plugin": ["opencode-rainyun-auth"]
}
```

然后执行 `opencode auth login`。

## 获取雨云 AI API Key

1. 登录 [雨云控制台](https://app.rainyun.com/)，进入 **AI 大模型 → API Key 管理**。
2. 创建密钥（可选择基础版 / 专业版、单 Key 额度上限及模型白名单），复制生成的 `sk-…` 密钥。
3. 在 Magpie 的 **Providers → 雨云 AI** 中添加账号并粘贴密钥。

## 插件选项

可在 Magpie **Plugins → 已安装 → 雨云 AI → Options** 中配置：

```json
{
  "baseUrl": "",
  "currency": "auto"
}
```

| 选项 | 默认值 | 说明 |
|---|---|---|
| `baseUrl` | `""` | 可选，自定义网关地址；留空使用 `https://ai.rainyun.com/v1` |
| `currency` | `"auto"` | 用量卡片货币单位：`auto`（跟随雨云 `/api/status`，默认 `CNY`）、`CNY` 或 `USD` |

## 发布到 Magpie 插件市场

按照 [magpie-community/plugins](https://github.com/magpie-community/plugins) 的说明，无需向官方仓库提交 PR：

1. 将本目录推送到你自己的公开 GitHub 仓库，并为仓库添加 **`magpie-plugin`** topic。
2. 发布 npm 包（`npm publish`）后，Magpie 插件页的发现列表会在几分钟内自动收录。

## 测试

```sh
npm test
npm run lint
```

## License

MIT
