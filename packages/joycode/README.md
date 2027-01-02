# JoyCode

把京东云 **JoyCode**（JoyCoder IDE 自带的模型额度）作为一个多协议供应商接进 [magpie](https://usemagpie.ai)。装好后，所有 agent（Claude Code、Codex 等）都能通过 magpie 用 `joycode/<model>` 访问 JoyCode 的模型，并享受 magpie 的多账号号池、故障切换和用量统计。

逆向了 JoyCode IDE 的「彩网关」协议（`https://api-ai.jd.com/api`，HMAC-SHA256 签名 query + `ptKey` 账号票据头）。请求与 IDE 本身走同一账号、同一额度。

## 安装

```bash
magpie plugin add @magpie-community/opencode-joycode-auth
```

```bash
magpie plugin login joycode
```

两种登录方式（任选）：

1. **浏览器登录（京东账号）**（推荐）— magpie 打开 JoyCode 官方登录页，用京东账号/扫码登录，完成后自动拿到凭证。和 JoyCode IDE 自己的登录走的是同一套流程。
2. **手动粘贴 ptKey** — 从已登录的 JoyCode IDE 登录态里提取（`%APPDATA%\JoyCode\User\globalStorage\state.vscdb` 的 `JoyCoder.IDE` → `joyCoderUser.ptKey`）。这是**账号票据**，等同密码，勿外传。这种方式还会追问可选的 tenant（企业租户名，个人账号留空）。

凭证由 magpie 存在自己的 `plugin-auth.json`（权限 600），本插件目录里不落任何凭证。

多账号 = 多次登录：`magpie plugin login joycode` 再跑一遍（或在应用里再点一次），每个账号是一个号池座位，magpie 会自动轮换。

## 模型

模型由登录账号的 `joycode_modelList` 动态同步，不需要在插件里逐个维护。插件读取每个模型的 `extJson.adapterType`，为它选择对应的协议、AI SDK 和 JoyCode 网关：

| `extJson.adapterType` | 上游协议 | AI SDK | JoyCode `functionId` |
|---|---|---|---|
| 缺失 / 其他 | OpenAI Chat Completions | `@ai-sdk/openai-compatible` | `chat_completions` |
| `openai-response` | OpenAI Responses | `@ai-sdk/openai` | `responses_completions` |
| `anthropic` | Anthropic Messages | `@ai-sdk/anthropic` | `anthropic_completions` |

因此 GPT 模型会走 Responses，Claude 模型会走 Anthropic Messages，GLM、Kimi、DeepSeek、MiniMax、Doubao 等继续走 Chat Completions。2026-10-28 使用真实账号核对时，`joycode_modelList` 返回 15 个模型：10 个 chat、4 个 `openai-response`、1 个 `anthropic`，三类均已覆盖。

推理档位随账号目录中的 `extJson.reasoning.efforts` 同步。支持推理强度设置的客户端可在模型选择器中选档，例如 GPT-6.2 Sol 的 `low` 至 `max`。当目录允许切换 Chat 模型的思考模式时（例如 DeepSeek-V4.1-Flash），选择 `none` 会关闭思考，选择目录提供的推理档位会开启思考。未选择强度时沿用请求及上游默认行为。

同时通过 `plugin_config` 的 `billingRate` 场景同步积分消耗倍率。点击「重新获取模型」可更新模型和倍率；按 `chatApiModel` 匹配，不会把仅出现在计费表中的模型加入列表。模型自身的倍率优先；公共倍率配置遵守 `excludeTenants`，无租户或被排除的租户不套用公共倍率。明确的 0× 会标记免费；查不到的倍率不当作 0×，也不虚构优惠前倍率。

当前实测：JoyAI-Code-1.6 0×、GLM-5.3 0.6×、Kimi-K2.6 0.5×、MiniMax-M3 0.4×、Doubao-Seed-2.0-pro 0.4×。这些是查询结果，代码没有写死价格。它们是积分倍率，不是美元/token 价格。

**视觉（image_url）为实验性**：按接口 `features` 声明能力，实际图片请求尚未验收。

## 已验证的长上下文

只有账号目录 `extJson.contextWindowByPlatform["JoyCode Desktop"]` 明确提供有效的更大窗口时，插件才对已验证的精确模型 ID 提高 `limit.context`。取目录窗口和验证上限的较小值，向下取整到 100,000 Token；其他模型和离线回退不变，也不覆盖原本更大的目录声明。输出上限仍使用 `respMaxTokens`。

| 模型 ID | 保守的 context 声明 | 真实网关验证 |
|---|---:|---|
| `GLM-5.3` | 900,000 | 输入 900,074 Token，输出 64 Token，正常完成；约 1,000k 填充加指令返回 `Prompt exceeds max length` |
| `GPT-6.1 Sol` | 900,000 | 输入 900,064 Token，输出 25 Token，正常完成；约 1,000k 填充加指令返回 `context_length_exceeded` |
| `GPT-6 Astra` | 900,000 | 最大成功输入 921,497 Token；约 922,008 Token 填充加指令返回 `context_length_exceeded` |
| `DeepSeek-V4.1-Flash` | 1,000,000 | 输入 1,000,073 Token，输出 150 Token，正常结束；更大请求明确报总窗口 1,048,576 Token |
| `DeepSeek-V4.1-Flash-1017-agent` | 500,000 | 输入 519,490 Token，Chat 流正常完成并返回 usage；同账号同模型约 900k Token 的单请求返回 `1051 模型调用速率过快（TPM）`，因此保守取 500,000 |

2026-11-04 经本机 magpie 的 `/v1/responses` / `/v1/chat/completions` 请求 JoyCode，用合成文本中三个分散的随机标记验证返回内容。两者均返回全部正确标记和正常终止事件。GPT 使用 `low`，两者输出预算为 256 Token。这是当前账号、通道和请求参数下的输入能力实测，不是所有账号的保证，也没有验证最大输出预算下的边界或复杂长上下文推理质量。`limit.context` 使用不高于成功输入长度的保守值，并非声称测得模型精确总窗口；宿主仍需为输出和额外提示预留空间。

`Kimi-K3.1-agent` 的目录同样声明 1,000,000，但没有该 id 的成功请求，暂不提高。`Claude-Opus-5-hq` 接收并计量约 900k 输入，但返回 `stop_reason: refusal`、没有文本，不能视为功能验证通过，暂不提高其窗口。其他 GPT、Claude、DeepSeek 别名不能继承上述实测结论。长上下文会增加实际 Token 用量，且缓存命中也可能计入账号额度。

## 消息转发策略

根据 2026-10-30 的 JoyCode 实测，仅对 Responses 协议做以下兼容：GPT-6 Astra、GPT-6.1 Sol 的显式 `none` / `minimal` 转为 `low`；GPT-6 Sol、GPT-5.6 Sol 仅将 `minimal` 转为 `low`，保留上游接受的 `none`。其他 reasoning 参数、有效或未指定的强度、未知模型和其他协议均不变。启用低档推理可能增加用量。此表基于当前账号目录，不自动覆盖未来新增模型。

默认保留完整多轮对话、工具调用和模型原生请求格式。插件从当前账号的 `joycode_userInfo` 获取真实 `userId`、`tenant`、`orgFullName`，按 JoyCode 请求格式补入正文；三种协议统一设置 `language: UNKNOWN`。身份信息按账号 loader 隔离缓存，不接受客户端指定的用户身份。缺少这些元数据时，已观察到网关返回 `AI_GRAY_ACCESS_DENIED`。

网关可能以 HTTP 200 和 SSE 响应头返回裸 JSON 错误；插件会把这种错误转换为明确的失败响应，避免客户端一直等待。普通 403 权限错误不会再被误标为登录失效。

JoyCode 的 Anthropic 与 Responses 网关还会给 SSE 多加一层 framing（Anthropic 为 `data: event: …` 和 `data: data: …`，Responses 为 `data: data: …`）。插件在流式转发时增量还原标准 SSE，不缓存完整回复；否则官方 Anthropic/OpenAI SDK 会分别表现为空流和 `malformed server-sent event JSON`。标准 SSE 会按原字节透传，跨上游 chunk 的边界也有回归测试。

Codex 在 `store: false` 下仍可能重放带 `rs_…` id 的 reasoning item。JoyCode 的 Responses 后端会把这些 id 当成已持久化条目查找，找不到便以 `Item with id 'rs_…' not found` 拒绝整个请求，压缩尤其容易触发。插件在转发前移除这类 reasoning item 的 `id`，保留其 `summary` 和 `encrypted_content`；`store: true` 时保留 id，其他 item 的 id 也不改。

0.1.1 已实测 JoyAI-Code-1.6 完整流式文字回复、工具调用及工具结果往返，并通过 magpie `provider test`。0.2.0 于 2026-10-28 通过真实账号验证：`provider test` 的 `GPT-6 Astra` Responses 请求返回 200（3.0 秒），`Claude-Opus-5-hq` Anthropic Messages 请求返回 200（7.3 秒）；再经 magpie 网关用官方 OpenAI SDK 的 Responses 流和官方 Anthropic SDK 的 Messages 流各发一条短请求，均正确收到文本 `OK` 和完整事件序列（2.9 秒、7.6 秒）。更早的 Claude 冷启动曾出现 34.7 秒，分段计时显示时间耗在上游响应头而不是插件缓冲。Anthropic 的 `/v1/messages/count_tokens` 在插件本地返回 404，不访问 JoyCode，避免把 token 计数误发成一次付费生成。

如果实测 JoyCode 后端拒绝多轮/工具调用格式的消息，可以开启回退模式：

```bash
magpie plugin options joycode '{"flatten": true}'
```

flatten 模式会把 Chat Completions 消息压平成 `system + 单条 user prompt`（工具调用和工具结果会被丢弃），Responses 和 Anthropic Messages 不受影响。**开了 flatten 就别用 chat 模型跑需要工具的 agent 会话**，只适合纯对话。默认关闭。

## 已知限制

- **额度展示**：通过 IDE 同款 `get_newpoint_ide` 接口读取套餐、已用/总积分、剩余积分和有效期文字，可在账号及用量页面刷新。每条用量上的「有效期至」会解析成中国时区当天 23:59:59，**按积分种类分别解释**（官方[价格](https://joycode.jd.com/docs/joycode/pricing)与[积分](https://joycode.jd.com/docs/joycode/credits)文档）：
  - **套餐积分**（`type: seatPackage`，即席位的当月额度）是**按月重置**的：当期结束未用完的额度清零，下一个周期席位重新拿到配额。它的日期写成 `resetsAt`，卡片显示「重置于 …」，没花完的积分会被优先用掉。
  - **活动积分**与**资源包 / 加油包**各自从购买或发放起有效 1 个月、到期清零，不会续发。它们的日期写成 `runsOutAt` / `runsOut`，卡片显示「N 积分 将于 … 过期」；已经超支（余额为负）时按 0 计，不报负数。
  - 认不出种类的用量行按「只到期、不重置」处理，与 0.2.17 及更早的行为一致。
  套餐到期时间 `until` 仍取套餐行上的日期（没有套餐行时取各积分池里最早的一份）。无法解析的文字仍只留在用量说明里。多个积分池分别显示，不相加；额度窗口仅作展示（`aside`），由上游判定具体模型能否继续使用——积分用尽后仍可使用 JoyCode 的限时免费模型。
- **ptKey 失效**：表现为账号被标记「需要重新登录」，重新 `magpie plugin login joycode` 即可。
- **签名 key 轮换**：签名 key 是内嵌在每份 JoyCode IDE 里的公开协议常量，不是密钥。若 JoyCode 轮换它，从新版 `extension.js` 重新提取后，可通过环境变量 `JOYCODE_SIGN_KEY` 覆盖，无需改代码。
- 登录方式默认 `loginType: PIN_JD_CLOUD`；如果你的账号是京东云企业域登录且请求被拒，改 `index.mjs` 顶部的 `LOGIN_TYPE` 常量。

## 开发

```bash
bun test                # 浏览器登录、额度映射、模型倍率回归测试
```

相关文档：[magpie 插件开发](https://usemagpie.ai/docs/zh/plugins)。版本变更见 [CHANGELOG.md](CHANGELOG.md)。

这是非官方适配插件，与京东或 magpie 官方无隶属关系。JoyCode 图标及商标归其权利人所有；代码的 MIT 许可不授予这些品牌资产的权利。

2026-11-04 补测：`GPT-6.1 Sol` 和 `GLM-5.3` 的 900k 档均找回全部标记，分别耗时 15.95 秒和 98.31 秒；两者的 1,000k 档均被上游拒绝，因此取已验证的 900k 档，不声称精确边界。`GLM-5.3-jcloud`、`GLM-5.3-agent` 未测试，不继承 `GLM-5.3` 的窗口。

## Responses 流完整性

插件逐事件检查 Responses SSE：空完成返回 `empty_response`，未收到终止事件即 EOF 返回 `incomplete_response`，JoyCode 流内业务错误转为标准错误事件。正常文本、拒绝、工具输出以及明确的 incomplete/failed 状态保留；不等待完整回复才透传。是否重试及重试次数由 magpie 决定，插件不额外重发请求。

2026-11-04 使用 magpie 0.1.2392 隔离验证了空完成从静默成功变为明确错误，以及上游恢复后的重试成功。真实短工具结果续答在本机通道 2.96 秒返回 `OK`。这是已复现路径的修复；历史异常未保存原始 SSE，尚不能据此认定全部历史根因。
