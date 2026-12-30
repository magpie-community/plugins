# magpie-adaption-auth

[English](#english) · [中文](#中文)

A [Magpie](https://usemagpie.ai) provider plugin for [Adaption](https://adaptionlabs.ai). Unofficial, not affiliated with Adaption or Magpie.

## English

- Sign in with an Adaption API key; add several keys for several accounts
- Model list from `/models`, with context length and image input per model
- Remaining credits on the provider card
- No dependencies, no local server

```bash
magpie plugin add github:ikashana/magpie-adaption-auth
magpie plugin login adaption   # paste your API key
magpie quota adaption
```

Agents then use `adaption/<model>`, for example `adaption/glm-5.3-flash`.

### Tested through the Magpie gateway (2026-12-30, free plan)

| Check | DeepSeek V4.1 Flash | GLM 5.3 Flash |
|---|---|---|
| Tool call, streaming | pass | pass |
| Three parallel tool calls | pass | pass |
| Multi-step read and edit, streaming and not | pass | pass |
| Nested tool arguments | pass | pass |
| 44 tools with a long system prompt | pass | pass |
| Plain answer without tools | pass | pass |
| Image input | pass | pass |
| Anthropic Messages and Responses tool calls | pass | pass |

### Good to know

- The free plan allows 25 requests and 250,000 tokens per minute. Magpie waits out the 429 by itself; in a 35-request burst all requests succeeded, one of them after about 60 s. Long agent contexts reach the token limit quickly.
- Balance: Adaption has no balance endpoint for API keys, so the plugin asks for a dataset cost estimate (`estimate: true`), which reports `available_credits` without creating a job.
- Model prices are entered in credits per million tokens, so the `$` figures on Magpie's Usage page are approximate credits. Magpie may apply its own price to some models.
- Prices and model details come from the [Adaption docs](https://docs.adaptionlabs.ai/inference-stacks/models/) and may change.

## 中文

把 [Adaption](https://adaptionlabs.ai) 接进 [Magpie](https://usemagpie.ai) 的供应商插件。非官方项目，与两家公司无关。

- 用 Adaption 的 API Key 登录，可以添加多个账号
- 从 `/models` 拉取模型列表，标注上下文长度和能否看图
- 供应商卡片显示剩余积分
- 无第三方依赖，不起本地服务

安装命令见上面英文部分。登录后，agent 用 `adaption/<模型>` 即可调用。

实测（2026-12-30，免费档，走 Magpie 网关）：DeepSeek V4.1 Flash 和 GLM 5.3 Flash 的单次与并行工具调用、多步读改、嵌套参数、44 个工具、纯文本回答、看图，以及 Anthropic 和 Responses 协议的工具调用全部通过。

注意事项：

- 免费档每分钟 25 次请求、25 万 token。撞到限流时 Magpie 会自动等待：连发 35 个请求全部成功，其中一个等了约 60 秒。agent 上下文很长时容易撞到 token 上限。
- 余额通过数据集费用预估接口（`estimate: true`）读取，不会创建任务。
- 单价按“积分/百万 token”填写，Magpie 用量页的 `$` 数字可近似看作积分。

## License

MIT
