# magpie-agentrouter

把 AgentRouter 中转站接入 [Magpie](https://usemagpie.ai) 的 provider 插件：一条 `agentrouter` 路由，声明中转站当前目录中的模型，并带上让出站请求被中转站接受的兼容处理（User-Agent 围栏 + 工具 schema 补齐）。

与 [dsh-llm-agentrouter](https://github.com/aqiu817/dsh-llm-agentrouter) 同源：同一个中转站、同一套围栏规则，宿主从 DeepSeek Harness 换成了 Magpie。

## 它做了什么

| 组成 | 位置 | 职责 |
| --- | --- | --- |
| 插件入口 | `index.mjs` | 导出唯一的插件工厂：声明 provider（Responses API）、模型目录与 auth 钩子 |
| 凭据 + 围栏 | `auth.mjs` | 解析端点与 key；auth loader 给每个出站请求盖上中转站白名单的 `codex_cli_rs/…` User-Agent |
| 工具 schema 补齐 | `tools.mjs` | 中转站的上游池会拒绝 `required` 里出现 schema 未声明属性的工具调用，补齐逻辑在请求体出站前就地修复 |

## 当前目录中的模型

| 模型 ID | 名称 | 上下文窗口 | 最大输出 | 输入模态 | 推理档位 |
| --- | --- | --- | --- | --- | --- |
| `gpt-6.2-sol` | GPT 6.2 Sol | 1,050,000 | 128,000 | text / image | low / medium / high / xhigh / max |

> 容量与模态来自 [models.dev](https://models.dev) 的 `openai/gpt-6.2-sol` 条目；中转站自己的 `/v1/models` 不携带元数据。2026-11 的目录更替是一次整体替换：`gpt-5.6-sol`、`gpt-6-astra`、`gpt-6.1-sol` 已全部下架。

## 中转站的两个硬约束

1. **只说 Responses API。** `/v1/chat/completions` 对目录内模型直接 400：`模型 … 不支持 /v1/chat/completions 接口，请改用 /v1/responses`。插件因此走 `@ai-sdk/openai` 的 Responses 形态。
2. **按 User-Agent 门禁。** 不带 `codex_cli_rs/…` 的请求在 key 被读取之前就吃 401 `unauthorized client detected`。auth loader 的 `fetch` 包装给每个出站请求盖上这个值。

## 安装

```bash
# 从本地文件夹装（开发）
magpie plugin add /path/to/magpie-agentrouter

# 然后在 Magpie 里给 agentrouter 登录一次 API Key
magpie plugin login agentrouter
```

桌面端 App 装完本地文件夹插件后，需要把插件的 toggle 关一次再开才会生效。

## 与 dsh 版的差异

- Magpie 的插件体系没有 UI 通道（插件不能加面板或页面），所以 dsh 版的「端点切换设置页」在这里是 `plugins.json` 的 `options`：`{"endpoint": "cn"}` 或 `"intl"`，也可以用 `magpie plugin options magpie-agentrouter '{"endpoint":"intl"}'` 写。
- dsh 版的 402 两种语义区分、静默重试、桌面端路由自愈是 DeepSeek Harness 特有的宿主行为，Magpie 侧没有对应挂点，未移植。
- 端点默认 `cn`（`ps.air-outer.com`）；国际端点 `agentrouter.org` 本机直连不通时需要给 Magpie 的网关进程配出站代理。

## 测试

```bash
npm test    # 离线：6 项，不发任何请求
```

## 许可

MIT。
