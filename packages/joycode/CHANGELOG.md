# 更新记录

## 0.2.18

- 额度窗口按积分种类分别标注时间：**套餐积分**（`type: seatPackage`，席位当月额度）按官方文档「席位配额按月重置 / 有效期自购买日起 1 个月，到期清零」写成 `resetsAt`，卡片显示「重置于 …」，magpie 会把当期没用完的积分先用掉；**活动积分**与**资源包 / 加油包**只到期不续发，仍写 `runsOutAt` / `runsOut`，卡片显示「N 积分 将于 … 过期」。0.2.17 及更早把套餐积分也当成只到期，于是月度重置在卡片上只说「将于过期」、从不说重置于。
- 超支的积分池余额为负时 `runsOut` 按 0 计，不再把负数当作「将作废多少」。
- 认不出发放种类的用量行与前版一致（只到期、不重置），不会把一次性发放说成刷新。
- 验证：`bun test packages/joycode` 150/150 通过；新增「超支的池按 0 计」用例，既有额度用例改为按种类断言 `resetsAt` / `runsOutAt`。

## 0.2.14

- 复核发现的边界情况：带终止事件名 `response.completed` 的帧，若数据为空或无法解析（`data: ` 或 `data: {"type":"response.completed","resp`），事件名仍会回退成这一帧的类型，于是“空回复”判断先命中，发出 `empty_response` 并把流标记成已终止；现在这类帧按“负载没有解析出来”处理，整帧不再写出，流以 `incomplete_response` 结束。`empty_response` 只在负载自己声明了 `response.completed` 时才发出。
- 判断类型改用负载自己带的字符串 `type`（`payloadType`）：负载的 `type` 不是字符串时不再拿它判断终止；没有带 `type` 的负载仍然只能靠事件名，而事件名不能结束响应。
- 注释与行为对齐：`data` 为空的裸 `event: response.completed` 帧仍原样写出（`terminalSeen` 保持 false），随后由 flush 以 `incomplete_response` 收尾；注释改为“负载没有解析出来”。
- 验证：Bun 149/149、Node 155/155。

## 0.2.13

- Responses 流里带终止事件名、但数据缺失或无法解析的帧，不再算作响应结束。此前这类帧靠事件名回退（`payload?.type || eventName`）被当成终止事件：客户端拿不到 `response.completed` 的数据，也收不到 `incomplete_response` 错误，回复像是正常结束却并不完整。现在只有数据负载自己带的 `type` 能结束响应，事件名不能代替负载；这样的帧不再写出，流以 `incomplete_response` 错误结束。
- Anthropic 网关同样把事件名多包一层。流在事件名之后断开时，这个名字不再单独发出（没有数据、没有空行的事件客户端无法派发），被后一个事件名取代的名字同样不发。
- 新增回归测试：真实的 9 事件包装流在终止事件名 `response.completed` 之后被切断时，流以 `incomplete_response` 结束，且不留客户端无法解析的残帧；标准流里只有名字、没有数据的终止事件同样以 `incomplete_response` 结束。
- 验证：Bun 146/146、Node 152/152。逐项手工回退修复后：Responses 终止判定回退则 3 项失败，事件名代替负载则 1 项失败，Anthropic 裸事件名回退则 2 项失败，截断帧不再剔除则 12 项失败。

## 0.2.12

- JoyCode 的 Responses 流现在把事件名也多包一层，写成 `data: event: …`，并用一个单独的空行结束。`normalizeResponsesSse` 此前只还原 `data: data: {…}`，事件名那行原样发出，成为一个数据不是 JSON 的事件；官方 OpenAI SDK 读到它的第一帧即报 `JSONDecodeError`（`Expecting value: line 1 column 1 (char 0)`），收不到任何后续事件。现在事件名还原为 `event: …`，并与紧随其后的数据合并为一个标准 SSE 事件；标准 Responses SSE 仍逐字节通过。
- 流在某个事件写完之前断开时，不论断在事件名之后、数据行中途，还是数据行之后缺少结尾的空行，这个事件都不再写出，流以 `incomplete_response` 错误结束。SSE 客户端只派发以空行结束的事件，所以没有写完的事件对客户端没有用；只有带数据的事件才算终止事件，事件名本身不算。等待包装事件名的数据时，心跳注释立即转发；注释在事件名前出现时，事件名也与数据正确合帧。
- 归一化按 SSE 规范把 LF、CRLF 和单独 CR 都识别为换行。跨分块的 CRLF 保留原始字节、不重复计为换行，单独 CR 则能在该分块到达时立即派发事件，不再因为等待后续 LF 而被拖至 EOF；没有以空行结束的事件都按不完整处理，不再留下客户端无法派发的残帧。
- 验证：Bun 139/139、Node 145/145，同一聊天测试在 0.2.11 有 35 项失败。涵盖事件名合帧、截断帧、跨分块换行和心跳。4 MiB 完成帧按 16 KiB 分段时，优化前约 1063–1080 ms，修复后 84–94 ms；0.2.11 为 87–99 ms。2026-12-09 经真实 JoyCode 账号及 magpie 0.1.6003 验证：GPT-6.2 Astra、GPT-6.2 Sol 的流式事件与文本均可被 OpenAI SDK 读取；Chat Completions 不受影响。

## 0.2.11

- 账号目录里的 `DeepSeek-V4.1-Flash-1017-agent` 按目录 `extJson.contextWindowByPlatform['JoyCode Desktop']`（1,048,576）声明 500,000 的保守上下文：该精确 id 上完成了 519,490 输入 Token 的 Chat 请求，向下取整到 100k。`Kimi-K3.1-agent` 目录同样声明 1,000,000，但本次没有该 id 的成功请求，暂不提高。`GLM-5.3-agent` 等未列入的 id 仍保持 `maxTotalTokens`。
- 没有声明目录里的 1,048,576：同一账号、同一模型下约 90 万 Token 的单请求被网关以 `1051 模型调用速率过快（TPM）` 直接拒绝。若把 `limit.context` 抬到 1,000,000，宿主会把会话养到该尺寸，之后每一轮都撞速率限制而不是上下文长度错误，重试也无法完成；500,000 在实测范围内，不会把会话推进这个墙。

## 0.2.10

- 所有网关请求补上 IDE 身份头 `X-JoyCode-Caller: IDE` 与 `X-JoyCode-IDE-Version: 0.7.0`（`buildGatewayHeaders` 一处，覆盖 `joycode_userInfo`、模型目录与三种协议）。缺这两个头时，已开通模型权限的账号也会被 `AI_GRAY_ACCESS_DENIED` 拒绝。
- 2026-12-02 实测：同一账号、同一 `DeepSeek-V4.1-Flash-1017-agent` 请求，不带这两个头返回 `AI_GRAY_ACCESS_DENIED`，带上后正常完成（约 1 秒）；三个已登录账号均通过，经 magpie 端到端 1.17 秒返回。`JoyAI-Code-1.6` 等模型的既有行为不变。

## 0.2.8

- 从 JoyCode 账号目录同步每个模型的推理档位。支持思考开关的 Chat 模型使用「关闭」档关闭思考，选择模型支持的强度时开启思考。

## 0.2.7

- Responses SSE 不再把空完成当成功：空 `response.completed` 转成 `empty_response`，缺少终止事件的 EOF 转成 `incomplete_response`，流内 JoyCode `FAILED_RESPONSE` 错误保留原始字段并转成标准错误事件。按事件增量处理，不缓存整段回复。
- 实际 magpie 0.1.2392 隔离验证：原版原协议透传接受空完成；修复后明确失败，随后上游恢复时可重试成功。真实短工具结果续答在本机 magpie 通道 2.96 秒返回 `OK`。历史静默结束没有保留原始 SSE，不能证明全部历史触发原因。

## 0.2.6

- 将真实验证通过的 GPT-6.1 Sol 和 GLM-5.3 加入长上下文白名单，最高采用 900k；仍要求账号目录声明更大的 Desktop 窗口，输出上限不变。
- 2026-11-04 经 magpie Responses 实测：900,064 输入 Token、25 输出 Token，15.95 秒正常完成并返回三个正确标记；约 1,000k 输入填充加指令被拒绝为 `context_length_exceeded`。GLM-5.3 经 Chat Completions 实测 900,074 输入 Token、64 输出 Token，98.31 秒正常结束并返回全部标记；1,000k 档返回 `Prompt exceeds max length`。GLM 的 jcloud / agent 别名保持不变，原 Codex 会话压缩未重跑。

## 0.2.5

- 对账号目录声明长窗口且真实请求成功的 GPT-6 Astra 和 DeepSeek-V4.1-Flash，分别采用最高 900k / 1,000k 的保守上下文声明；按 100k 向下取整，输出上限不变。未知模型和静态回退不变。
- 验证：Astra 实际输入 921,497 Token、DeepSeek 实际输入 1,000,073 Token 均正常结束并找回三个标记。Claude 900k 请求返回拒绝，未作为通过证据，暂不提高。未重跑原 Codex 长会话压缩。

## 0.2.4

- 从额度接口的有效期文字解析套餐到期时间。账号卡片悬停用量时显示「N 积分 将于 … 过期」（中国时区当天 23:59:59），并写入 magpie 的 `until`。套餐行优先，否则取最早的一份。不写成「重置于」，也不当成额度窗口的重置时间。
- 网关返回 `AI_GRAY_ACCESS_DENIED` 时丢弃缓存的账号身份，重新拉取一次并重发该请求。第二次仍被拒绝则返回 403，不把账号标成登录失效。其它 403 不重试。
- 模型目录成功但为空时保留内置模型。内置模型不再声明未验收的图片输入。非流式 JSON 读到结束再解析，超过 8MB 返回 `response_too_large`。

这次没有抓到新的网关原文。灰度重试只由 mock 覆盖，没有对 JoyCode 再做一次真实请求。

## 0.2.2

- 根据真实网关支持值修复 Codex 压缩的推理强度：GPT-6 Astra、GPT-6.1 Sol 的 `none` / `minimal` 转为 `low`；GPT-6 Sol、GPT-5.6 Sol 的 `minimal` 转为 `low`，保留这两个模型支持的 `none`。其他模型、协议、有效强度和未指定强度不变。
- 2026-10-30 对账号目录的全部四个 Responses 模型逐一发送 `none` 和 `minimal` 共八次真实请求：两个 Sol 的 `none` 返回 `OK`；其余六个组合明确返回 `unsupported_value`，参数为 `reasoning.effort`，支持值均包含 `low`。不依据 Codex 模型目录推断 JoyCode 后端能力。

修补后八个组合再次通过插件进行真实流式请求，全部返回 `OK` 和 `response.completed`（1.3–4.7 秒）。

验证范围为短请求和插件转发链路，尚未在原始长会话中重跑 Codex 压缩。

## 0.2.1

- 修复 Codex 压缩时重放 `store: false` 的 `rs_…` reasoning id 被 JoyCode Responses 后端拒绝并连续失败的问题。转发前移除 reasoning item 的持久化 id，保留其摘要和加密内容；`store: true` 及其他 item 的 id 不变。

## 0.2.0

- 按 JoyCode 模型目录中的 `extJson.adapterType` 自动选择 Chat Completions、Responses 或 Anthropic Messages，使 `/models` 返回的 GPT、Claude 及其他模型都能使用正确的 SDK 和网关。
- 请求转发支持 `Request` 输入，并正确清理宿主生成的鉴权头及长度/主机头。
- Anthropic `/messages/count_tokens` 在插件本地返回 404，避免被转发为一次付费生成；三种协议统一携带 `language`。
- 修复 Anthropic Messages 与 Responses 的正常非流式 JSON 被误判为无效响应的问题；`flatten` 仅用于 Chat Completions。
- 增量还原 JoyCode 多包一层的 Anthropic 和 Responses SSE，使官方 Anthropic SDK、OpenAI SDK 及 Claude Code 能消费流式事件，同时保持标准 SSE 和跨 chunk 边界不变。

验证：42 项回归测试通过；真实 JoyCode 账号的 `joycode_modelList` 返回 15 个模型，覆盖 10 个 chat、4 个 `openai-response` 和 1 个 `anthropic`。最终 `provider test` 中，`GPT-6 Astra` 的 Responses 请求返回 200（3.0 秒），`Claude-Opus-5-hq` 的 Anthropic Messages 请求返回 200（7.3 秒）。另经 magpie 网关用官方 OpenAI SDK 和官方 Anthropic SDK 各发一条真实流式短请求，均收到完整事件和文本 `OK`（分别为 2.9 秒、7.6 秒）。更早一次 Claude 冷启动曾耗时 34.7 秒；分段计时显示延迟发生在上游响应头，不是插件等待完整回复后才返回。

## 0.1.1

- 支持浏览器登录京东账号，自动接收并验证 JoyCode 票据，保存租户和登录类型。
- 接入 IDE 同款额度接口，展示套餐、已用/剩余积分及有效期文字。
- 按账号动态同步模型列表和积分消耗倍率，正确识别 0× 免费模型。
- 补齐聊天请求所需的真实账号元数据，修复已登录却无法回复的问题。
- 将 HTTP 200 流式响应中的裸 JSON 错误转换为明确错误，避免客户端空白等待；权限错误不再误判为登录过期。
- 保留多轮消息与工具调用，加入 JoyCode 图标并缩短本地插件目录名。

验证：25 项回归测试通过；JoyAI-Code-1.6 的真实流式回复、工具调用往返和 magpie provider test 通过；用户确认 Claude 桌面端可使用。

## 0.1.0

- 本地供应商插件原型：手动 ptKey 登录、静态模型列表、签名网关转发及可选纯文本压平模式。
