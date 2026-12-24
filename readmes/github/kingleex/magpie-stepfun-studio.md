# magpie-stepfun-studio

把 **StepFun Studio**（[studio.stepfun.com](https://studio.stepfun.com/) / studio.stepfun.ai）的网页聊天能力和 **Step Plan 套餐附带的 Studio 创作额度**接入 [magpie](https://usemagpie.ai/) 与 OpenCode：agent 以 `stepfun-studio/<model>` 使用 Studio Playground 的模型。

供应商 id 固定为 `stepfun-studio`。

## 它做什么

Studio 的「专属创作额度」（订阅套餐附带的 40%）只走 Studio 自己的网页接口，与 StepPlan / 按量付费 API 是两套账。本插件复用你的 StepFun 账号 Oasis 会话，把 Studio Playground 的聊天流转换成 OpenAI 兼容的 `/chat/completions`：

- **模型列表**：调用 `GetStudioPlaygroundConfig`，列出 Studio Playground 当前可用的模型（`step-5`、`step-5-preview`、`step-3.7-flash`、`step-3.5-flash-2603`）。
- **流式对话与会话复用**。插件把 Studio 的文字和思考片段转成 OpenAI 流式响应。续聊时核对当前账号、站点、模型、系统指令、工具设置、历史消息和上轮实际回复。匹配后只发送新问题或本轮的工具结果。
- **额度卡片**：读取 `QueryStudioRateLimit` 与 `GetStepPlanStatus`，显示：
  - `Studio 创作额度`：套餐的 Studio 创作额度（`credit_rate_limit.subscription_credit_left_rate`），月度重置。
  - `Studio 免费额度`：Studio 的免费额度（`free_rate`）；Studio 会先用这一份。
- **登录**：
  1. 优先读本机 StepCode 的 Oasis 登录（`~/.stepcode/step-login.json`），access token 过期时用 refresh token 自动续期，不需要浏览器。
  2. 没有本机登录时，走 StepFun 自己的浏览器 `cli-login` 流程（和 StepCode 相同）；在浏览器确认一次即可。

## 安装与登录

### 本地开发版 0.5.8

以社区 [0.5.7 正式版](https://github.com/magpie-community/plugins/commit/d212f0d804a2f5b6190ad3bcca9cfec96c39b40e) 为基础。要使用本地开发版，请在解压目录的上一级运行以下命令，并保留插件目录。

```sh
magpie plugin add ./magpie-stepfun-studio
magpie plugin use ./magpie-stepfun-studio stepfun-studio
magpie plugin list
```

已登录的电脑可复用 Studio 会话。首次使用请执行 `magpie plugin login stepfun-studio`。社区版和本地版共存时，请在插件列表中确认实际服务路径。若已安装社区版 `@latest`，可执行 `magpie plugin use @magpie-community/opencode-stepfun-studio-auth@latest stepfun-studio` 切回。

### 社区版

社区列表提供已发布的版本，版本号可能与开发版不同。

```sh
magpie plugin add @magpie-community/opencode-stepfun-studio-auth
magpie plugin login stepfun-studio
```

也可以在 magpie 窗口的 Plugins 页找到 StepFun Studio 后安装。GitHub 源码版：`magpie plugin add github:kingleex/magpie-stepfun-studio`。

登录优先读取本机 StepCode 的 Oasis 登录（`~/.stepcode/step-login.json`），没有时走浏览器 `cli-login`。凭据保存在 magpie 的插件凭据里（`plugin-auth.json`），不会上传；access token 过期时自动续期并写回。本机 `~/.stepcode/` 下的文件只读，续期结果只写回 magpie 自己的凭据，不会修改或覆盖它们。

## 与 StepCode 插件的区别

同一个 StepFun 账号可以同时用两个插件，它们登录的服务和额度不同：

- **本插件（`stepfun-studio`）**：登进 StepFun Studio 网页会话（Oasis），调用 `studio.stepfun.com` 的 `/api/stdhttp/v1/studio/stream`，使用 Studio 的专属创作额度（套餐 40%）和 Studio 免费额度，并用提示词桥接模拟 Claude Code / OpenCode 的本地工具调用。
- **StepCode 插件（`stepcode`）**：复用 StepCode 客户端登录，调用 StepCode / Step Plan 的 `/step_plan/v1` API，使用 StepCode 活动额度与 Step Plan 额度，走官方原生工具调用。

模型列表来自当前账号的 Studio 配置，可能随站点和时间变化。以下为可能出现的模型。

```text
stepfun-studio/step-5
stepfun-studio/step-3.7-flash
stepfun-studio/step-3.5-flash-2603
```

在 magpie 里把某个 agent 切到这些模型，或通过本地网关调用：

```sh
curl http://127.0.0.1:3425/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"stepfun-studio/step-3.7-flash","messages":[{"role":"user","content":"你好"}],"stream":true}'
```

查看额度：

```sh
magpie quota stepfun-studio
```

## 工具调用（Claude Code / OpenCode）

Studio 的接口本身不接收调用方传入的工具定义，插件用**提示词桥接**补上这一步：

- 把请求里的 `tools` 定义写进 `system_prompt`，要求模型只输出一个 JSON 对象 `{"name":"…","arguments":{…}}` 调用本地工具；历史对话（含之前的工具调用与 `[TOOL RESULT: …]`）放在 `content` 顶部的 CONVERSATION SO FAR 参考区（Studio 的输入安全审查会把 `system_prompt` 里的用户内容判成 CENSORED，所以历史必须留在 `content` 里），`content` 结尾是当前消息或工具结果；
- 插件把 JSON 对象（也兼容旧 `<<<TOOL_CALL>>>` 标记、代码围栏和 Studio 模型偶尔吐出的 `<tool_call_…><function=name>…<parameter=arguments>…` XML 风格调用）转成 OpenAI `tool_calls`，并做宽松解析：容许少写尖括号、加 `*` 等杂字符、Windows 路径里忘转义的单反斜杠、裸换行与代码围栏；v0.5.3 起还会修复几种没有歧义的标点错误——成员之间漏了逗号、最后一项后面多了一个逗号、结尾少了最外层的 `}`（只动字符串外面的标点，改完必须通过严格的 `JSON.parse`；补完出现重复键、数组里两个字符串贴在一起、或参数里有嵌套的对象/数组时不补。结尾的 `}` 只在流以 `MESSAGE_STATUS_SUCCESS` 正常结束时才补，被截断的不补）；
- JSON、旧标记和 XML 调用都要匹配本轮允许的工具，指定 `tool_choice` 时只接收指定工具。原生调用只在参数为完整 JSON 对象、生成成功或 Studio 明确返回 `tool_unavailable` 时交给客户端。客户端仍需验证工具参数和权限。
- Studio 的输入安全审查对 `system_prompt` 比对 `content` 更严：像 Pi 这类把工具/技能/项目说明全放进 system prompt 的 agent 会被误判成 `CENSORED`。v0.4.2 起遇到 400 `CENSORED` 且带 system prompt 时，自动把 system prompt 移到 content 开头再重试一次；同时清掉模型偶尔多写的 `</parameter>`、`</function>`、`</tool_call_…>` 等残留 XML 闭合标签。

这套桥接对 Claude Code 的 Read / Edit / Write / Bash / Glob 等工具实测可用。v0.2.1 起要求模型每次回复只调一个工具（避免并行多块时把 JSON 写坏）；模型偶尔写出损坏的 TOOL_CALL 块时，插件会丢弃该块，不再把 `<<<TOOL_CALL>>>` 原始标记当正文显示。v0.2.3 起标记解析兼容少写尖括号 / 加空格（如 `<<<TOOL_CALL>>`、`<<< TOOL_CALL >>>`）和代码围栏，并自动修复 Windows 路径里忘转义的单反斜杠（`E:\code\...`），提示词也要求 Windows 路径优先写正斜杠。但它是模拟出来的：

- 模型偶尔可能不按格式输出，或少见地调用 Studio 内置的 `python` / `file_write` 云工具（那会在 Studio 云端沙箱执行，改不到本机），失败时重试一次通常就好；
- 图片/附件暂不转发；
- Studio 内置云端工具仍存在，提示词越强越稳定，若经常跑偏可以换更强的模型或反馈。

## 并发与限流

每个插件进程对同一个账号最多同时发出 6 个请求，其余请求排队。不同进程的队列彼此独立，合计用量仍受 Studio 限制。

- 收到 HTTP 429、`STUDIO_RATE_LIMITED` 或明确包含当前并发数和上限的 `concurrency reached` 时，插件按 0.8 秒至 8 秒退避，最多重试 8 次。持续限流会返回 429，保留能继续使用的会话。明确的 `STUDIO_QUOTA_EXCEEDED` 会直接返回 429。
- 取消排队时返回 499。取消生成时会停止读取上游数据，并尝试停止任务和删除本轮会话。

## 请求体上限与会话复用

Studio 单次请求体上限约 1 MiB，插件按 JSON 转义后的 UTF-8 字节计算，并留出 8 KiB 余量。服务端保存已完成的对话。客户端编辑旧回答、压缩历史或更换工具定义后，插件会根据当前历史新建会话。

- 历史过长时优先保留最近的连续消息。当前消息过大时保留首尾，并在中间注明截断。
- 并行工具结果按原顺序合并，优先保留短结果，再把剩余空间分给长结果。新会话会为最近的对话预留最多 64 KiB，且不超过可用正文空间的四分之一。
- 遇到 Studio 输入安全审查偶发 `502 INTERNAL: safety review failed` 时，自动把请求体降到 256 KiB 再重试一次。
- 某些 agent 的 system prompt 本身会触发 Studio 的 `400 CENSORED`（例如 WorkBuddy / CodeBuddy 的 `<content_policy>` 段）。插件会把这类 system prompt 挪到 `content` 重试并记住它；后续复用同一 Studio 会话时不再重复发送 system prompt（第一轮已进入服务端历史），避免每轮重复 token 和重复审查。
- 会话按账号缓存 24 小时、最多 32 条；淘汰或过期的会话会异步删除。网关进程重启后缓存清空，之前遗留的 Studio 会话不会再被复用，可能在 Studio 侧保留到手动清理。

## 用量统计

正常的 Studio 流末尾有 `final` 事件，插件会把准确的 `tokens_in / tokens_out / cached_tokens` 交给 magpie。原生工具调用被提前拦截、等不到 `final` 的请求，插件会用字符数估算 token（包括 Studio 服务端约 1400 token 的固定系统开销）；`cached_tokens` 按与最近同账号请求的最长公共前缀估算（加上 Studio 固定系统提示约 1024 token），让 magpie 的缓存命中率也有数据。准确的请求仍用 Studio 的 `final` 数据；估算请求的 token 与缓存数是近似值。

## 短回复与异常结束

- **0.5.8 的工具参数兼容**。部分 Studio 回复会把 Read 的 file_path 等字段额外包在 arguments 对象或 JSON 字符串里。当工具有必填项、没有声明 arguments 字段、外层只有这一个键，且内部字段、声明的基本类型和必填项匹配时，插件解开一层。对 TaskList 这类声明了空属性表、无必填项且明确禁止额外字段的工具，仅解开单独包装的空对象。参数有歧义时不拼接、不补写。客户端仍负责完整的参数校验与权限检查。
- **工具结果后的提示**。工具清单简短时，插件在工具结果后列出本轮允许的本地工具和必填字段。若清单超过 256 个字符或名称含特殊字符，则省去清单。
- **写入 Markdown 文件**。解析带代码围栏的 JSON 工具调用时，字符串内的反引号属于文件正文。工具调用中出现的 Markdown 示例不会提前结束这一段 JSON。
- **多行文件**。对仅要求 file_path 和 content 两个字符串且未声明 arguments 和 content_lines 字段的 Write，插件仅在发送给 Studio 的工具说明中使用独立的 content_lines 字符串数组，按 LF 拼接后将字符串交给客户端的 content。数组末项为空字符串时保留末尾换行。只有 content_lines 可解码字符串形式的 JSON 数组。普通 content 字符串即使看起来像数组也原样保留。两个字段同时出现时停止调用。工具结果之后的简短格式提醒计入原有请求体预算。
- **长文件和小范围修改**。客户端声明了带 file_path、old_string 和 new_string 三个必填字符串的 Edit 时，首轮和工具结果后的提示都会建议只替换能唯一定位的小段。若本轮同时允许上面的 Write，建议长代码按函数或测试分段，每段约 20 行。新文件先用一次 Write 写入首段，再通过 Edit 保留定位行并加入后续代码。每步由客户端独立校验和执行，插件不拆分、拼接或代发调用。行数是给模型的建议，无法保证每次遵守。中途失败时，先前成功的修改会保留在磁盘上。
- **Edit 参数**。上述 Edit 缺少必填字段、字段类型错误或路径为空白时停止调用。显式传入空字符串 new_string 仍表示删除匹配内容。未写完的文件操作和后续原生调用发生冲突时停止，不用另一条调用替代。
- **缺少最外层右括号**。仅在 Studio 正常结束、未用满输出上限、整条回复只有一条明确的 Write 调用时，允许对已闭合的行数组和完整的参数对象补最外层的一个 `}`。有无 Studio 结束标签均可，普通 JSON 和完整 Markdown 围栏都支持。字符串形式的 content_lines 可带一对完整的 JSON 围栏或最后一项之后的一个尾逗号。不会补齐缺失的数组括号、文件路径或正文，不增加模型请求。
- **Read 缺少路径**。对于明确要求一个字符串 file_path 的 Read，插件拦截空参数。若单条调用把唯一路径放在与 name 同级的位置，正常结束后可直接还原。若一组 Read 中有空的 JSON 调用，只保留有效的读取。若仅有一条空的 JSON Read，且满足下述格式重写条件，模型可以在同一会话内修正一次，修正轮关闭思考。只接收能与最近一条用户消息中明确出现的路径核对的 file_path。没有可核对的路径时不会猜测。原生空调用不会触发重写。
- **Write 混合格式**。Step 5 写入源码时偶尔以 JSON 开头、以 Studio 的 XML 结束标签收尾。只对可确认原路径、参数声明和完整结束标记的单条 Write 使用下述一次重写，不直接派发格式损坏的正文。这次格式修正关闭思考，可返回按行编码的字符串数组。插件核对路径、字段和非空内容，用换行连接各行。路径改变、混入其他调用或重写失败时停止。正常请求仍沿用客户端指定的推理强度。
- **工具调用恢复**。如果 Studio 正常结束且仅输出了一条格式损坏的本地 JSON 调用或一条空 Read，插件会核对工具名、允许列表和实际用量。没有正文、原生工具或其他调用，且至少还剩 128 个输出 token 时，允许在同一 Studio 会话中追加一次格式重写。重写会消耗额外的输入额度和时间，两轮合计沿用原输出上限。内容审核拒绝不能触发格式重写。
- 仅接受重写后完整的单个 JSON 对象，可有一对完整的 JSON 代码围栏。工具名必须相同，字符串形式的参数需要严格解析成对象。重复键、额外正文和多条调用均拒绝。成功时合并两次用量。隐藏的重写轮不进入后续会话缓存，下一轮按客户端历史重建。截断、取消或失败的生成不会触发重写。
- 输出上限不超过 128 tokens 且没有设置推理强度时，插件请求 `thinking: false`。实测 Studio 仍可能用完预算却不返回正文。短回复可以先试 512 tokens，工具调用可以先试 1024 tokens。`max_completion_tokens` 优先于 `max_tokens`，显式的 `reasoning_effort` 或 `reasoning.effort` 仍然生效。
- **截断判断**。Studio 有时在输出用尽时仍返回 `MESSAGE_STATUS_SUCCESS`。插件会比对 `final` 事件中的实际输出用量和发给 Studio 的上限。达到上限就按可能截断处理，即使输出恰好完整也会采用这个保守判断。估算用量不参与判断。
- 达到上限且已有正文时保留正文，返回 `finish_reason: length`。没有可用正文时报告 `studio_output_limit`，非流式返回 HTTP 400，已开始的流返回错误事件。插件不会自行放大预算或重发。被截断、被过滤和中断的轮次不进入会话缓存，也不会发出本地工具调用。
- 其他空回复、无效的必选工具调用和连接提前结束分别报告 `studio_empty_reply`、`studio_invalid_tool_call` 和 `studio_incomplete_stream`。空回复会区分仅返回思考内容、原生事件未匹配本地工具等情况，并标明是否发生在格式重写阶段。非流式请求返回 502，已开始的流会发送错误事件和一次 `[DONE]`。
- 正常收到 `done` 后，丢弃会话只需请求删除。仍在生成时取消，插件会先尝试 `StopRun`。
- 仅支持文本输入，图片和其他附件暂不转发。

## 原理与端点

| 用途 | 请求 |
| --- | --- |
| 建会话 | `POST https://studio.stepfun.com/api/step.openapi.devcenter.Dashboard/CreateConversation` `{type:1}` |
| 对话流 | `POST https://studio.stepfun.com/api/stdhttp/v1/studio/stream` SSE |
| 删会话 | `POST .../Dashboard/DeleteConversation` `{conversation_id}` |
| 模型表 | `POST .../Dashboard/GetStudioPlaygroundConfig` |
| 额度 | `POST .../Dashboard/QueryStudioRateLimit`、`GetStepPlanStatus` |
| 续期 | `POST https://platform.stepfun.com/passport/proto.api.passport.v1.PassportService/RefreshToken` |

鉴权用 Oasis 会话头：`Oasis-Token: <access>...<refresh>`、`Oasis-appID`、`Oasis-Platform: web`、`Oasis-Webid`，外加同值的 cookie。access token 过期时自动续期并把新会话写回 magpie 的插件凭据。

## 风险

- 这是非官方插件。接口取自 Studio 网页端，StepFun 更新 Studio 后可能失效。
- 用套餐的网页创作额度驱动第三方客户端，是否被 StepFun 的服务条款允许由使用者自行判断；账号被限制、额度被收回等后果由使用者自行承担。
- 和社区里的 StepCode 插件一样，它模拟的是第一方网页/客户端会话，不是官方 API。

## 开发与测试

```sh
node --check index.mjs
node --test
# 使用独立的 HOME 运行 Bun 测试
HOME=$(mktemp -d) bun test
```

测试通过本地模拟的网络和临时登录文件验证登录续期、分块传输、短回复、并发取消与限流、多轮隔离和大工具结果。运行测试不需要真实账号。

修改后 magpie 窗口里把 Plugins 页的这个插件关掉再打开即可重新加载（命令行调用会启动独立的插件宿主，自动读最新代码）。
