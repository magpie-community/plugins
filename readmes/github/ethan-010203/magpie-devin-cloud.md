# magpie-devin-cloud

[![LINUX DO](https://img.shields.io/badge/LINUX%20DO-Community-2b6cb0?style=flat-square)](https://linux.do)

Magpie 的 **Devin Cloud** 模型 Provider 插件：通过 Devin Cloud 的 ACP WebSocket，把 Devin Cloud 的模型接入 Magpie 网关，供 Codex、Claude Code、OpenCode、DeepSeek Harness 等由 Magpie 管理的 Agent 使用。

> 非官方社区插件，与 Devin / Cognition / Magpie 官方无隶属或背书关系。使用前请确认你有可用的 Devin 账号、组织以及足够的 Devin Cloud 余额或额度。

## 特性

- 在 Magpie 中注册 `devin-cloud` Provider，共 **21 个模型**。
- 支持 **浏览器 OAuth（PKCE）** 登录，不需要手动复制 Token。
- 可以复用 Magpie 社区 Devin 插件已保存的 `devin` 登录状态。
- 也可以在 Magpie 的 API Key 登录方式、环境变量中提供现有 Session Token 和 Org ID。
- 纯文本适配器：只把助手最终文本返回给 Magpie，不暴露 Devin Cloud 的工具调用。

## 安装

在 Magpie 的插件安装页粘贴以下地址并点击「安装」：

```text
github:ethan-010203/magpie-devin-cloud
```

或者在命令行执行：

```bash
magpie plugin add github:ethan-010203/magpie-devin-cloud
magpie plugin list
```

安装成功后，插件列表里会出现：

```text
devin-cloud (devin-cloud, 21 models)
```

## 登录

```bash
magpie plugin login devin-cloud
```

如果 Magpie 询问登录方式，选择 **Devin (browser)**。Magpie 会打开 Devin 授权页面，在浏览器中登录后，回调会返回本机的 Magpie；凭据只保存在你本机的 Magpie 配置中，以 `devin-cloud` 为 Provider 名保存。也可以在 Magpie 的插件界面中登录。

- 插件优先使用自己的 `devin-cloud` 登录。
- 如果还没有登录，它会回退读取 Magpie 社区 Devin 插件已保存的 `devin` 登录。
- 也可以使用 Magpie 的 API Key 登录方式，或通过环境变量 `MAGPIE_DEVIN_CLOUD_TOKEN`、`MAGPIE_DEVIN_CLOUD_ORG_ID` 提供 Session Token 和 Org ID。

## 使用

```bash
magpie provider devin-cloud
magpie codex devin-cloud/gpt-6.3-astra
```

也可以直接在 Magpie 的界面里选择 `devin-cloud/...` 下的模型。其他由 Magpie 管理的 Agent（OpenCode、DSH、Claude Code 等）同样可以通过 Magpie 网关使用这些模型。

## 模型

新鲜创建 Devin Cloud 会话时，模型选择器返回以下 `devin_version` 值，插件把它们全部暴露为 Magpie 模型：

| Magpie 模型 | Devin Cloud `devin_version` 值 |
| --- | --- |
| `devin-cloud/fusion` | `devin-auto` |
| `devin-cloud/ultra` | `devin-ultra` |
| `devin-cloud/ultra-fast` | `devin-fast-ultra` |
| `devin-cloud/normal` | `devin-2-5` |
| `devin-cloud/fast` | `devin-fast-opus` |
| `devin-cloud/lite` | `devin_lite` |
| `devin-cloud/swe-2.1-low` | `devin-swe21-low` |
| `devin-cloud/swe-2.1-medium` | `devin-swe21-medium` |
| `devin-cloud/swe-2.1-high` | `devin-swe21-high` |
| `devin-cloud/swe-2.1-xhigh` | `devin-swe21-xhigh` |
| `devin-cloud/swe-2.1-max` | `devin-swe21-max` |
| `devin-cloud/swe-2.1-lightning-low` | `devin-swe21-lightning-low` |
| `devin-cloud/swe-2.1-lightning-medium` | `devin-swe21-lightning-medium` |
| `devin-cloud/swe-2.1-lightning-high` | `devin-swe21-lightning-high` |
| `devin-cloud/swe-2.1-lightning-xhigh` | `devin-swe21-lightning-xhigh` |
| `devin-cloud/swe-2.1-lightning-max` | `devin-swe21-lightning-max` |
| `devin-cloud/claude-opus-5.6` | `devin-opus-5-6` |
| `devin-cloud/claude-opus-5.6-fast` | `devin-opus-5-6-fast` |
| `devin-cloud/gpt-6.3-astra` | `devin-gpt-6-3-astra` |
| `devin-cloud/gpt-6.3-astra-persistent` | `devin-persistent-gpt-6-3-astra` |
| `devin-cloud/gemini-4-neon` | `devin-gemini-4-neon` |

也可以直接使用服务端的原始值（例如 `devin-cloud/devin-2-5`）。模型 ID 末尾的推理强度后缀（如 `-high`）会解析回对应的基础模型；本插件是纯文本适配器，不会分发不同的推理强度变体。

模型选择器中的 **Use ChatGPT plan** 开关不属于 `devin_version`，它是一项账号级设置，决定支持的模型消耗已关联的 ChatGPT 套餐还是 Devin 额度。本插件遵循账号/会话的默认设置，不会切换该开关。

## 工作原理

每次聊天补全调用时，适配器会：

1. 连接 Devin Cloud 的 ACP WebSocket；插件进程会复用一条多路复用的连接。
2. 以协议版本 2 和 Web 客户端能力调用 `initialize`。
3. 通过 `session/new` 新建一个云会话。
4. 通过 `session/set_config_option` 在会话的 `devin_version` 下拉选项中选择对应模型。
5. 把展平后的对话作为 `session/prompt` 发送。
6. 收集 `agent_message` / `agent_message_chunk` 通知，等待 `state_update` 变为 `state: "idle"` 且 `stopReason: "end_turn"`。
7. 把收集到的文本作为普通 AI SDK 文本结果或 SSE 流返回，并请求 Devin Cloud 归档该会话。

## 重要行为与限制

- **仅支持文本。** 这是一个 Agent-to-Text 适配器，故意不把 Devin Cloud 的工具调用暴露为调用方的工具调用；需要原生函数调用（编辑文件、执行命令等）的外部 Agent，应把它当作聊天/顾问模型使用。
- **每次调用都新建会话。** 每次补全都会新建 Devin Cloud 会话，并在完成后归档。实现简单且能保持各次对话独立，但每次调用都相当于一次带云端延迟和额度消耗的 Agent 回合，并不是按 Token 计费的廉价 OpenAI 兼容 API。
- **隐藏思考与工具过程。** 只返回助手的消息文本；云端 Agent 请求的工具权限会被取消。
- **凭据来源。** 优先使用本插件自己的 `devin-cloud` 浏览器 OAuth 登录；不存在时回退读取 Magpie 社区 Devin 插件保存的 `devin` 登录；也可以通过 `MAGPIE_DEVIN_CLOUD_TOKEN` 和 `MAGPIE_DEVIN_CLOUD_ORG_ID` 提供 Token 与 Org ID。
- **超时：** 每个回合默认 180 秒，可用 `MAGPIE_DEVIN_CLOUD_TIMEOUT_MS` 覆盖。
- **归档：** 默认开启；调试时可设置 `MAGPIE_DEVIN_CLOUD_ARCHIVE=0` 让会话保持未归档。
- **端点覆盖：** `MAGPIE_DEVIN_CLOUD_URL`（例如指向预发布部署）。

## 隐私与安全

- 本仓库只包含插件代码和文档，**不包含任何账号、Token、Cookie、OAuth 凭据、本机路径或用户配置**。
- 登录后获得的凭据由 Magpie 保存在各自机器上；请勿将 `plugin-auth.json`、`.env` 或任何个人凭据提交到 Git。
- 启用该 Provider 后，对话内容会随请求发送给 Devin Cloud 及其模型服务；这是使用 Devin Cloud 所必需的。请不要在对话中发送你不希望交给该服务的密钥或个人敏感数据。
- 仓库的 `.gitignore` 已排除 `.env`、日志、`plugin-auth.json` 等文件。

## 环境要求

- Magpie。
- 一个可用的 Devin 账号/组织，能访问 Devin Cloud 并有足够的云端余额或额度。
- Magpie 的插件宿主运行在 Bun 上，全局 `WebSocket` 由 Bun 提供；本模块在 Node.js 22+ 下也可用于本地测试。

## 许可

[MIT](./LICENSE)

OAuth 流程参考并改编自 MIT 许可的 `@magpie-community/opencode-devin-auth`。

## 友链

- [LINUX DO](https://linux.do)：本项目认可并感谢 LINUX DO 社区。
