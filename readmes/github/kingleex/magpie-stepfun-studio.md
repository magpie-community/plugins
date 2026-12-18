# magpie-stepfun-studio

把 **StepFun Studio**（[studio.stepfun.com](https://studio.stepfun.com/) / studio.stepfun.ai）的网页聊天能力和 **Step Plan 套餐附带的 Studio 创作额度**接入 [magpie](https://usemagpie.ai/) 与 OpenCode：agent 以 `stepfun-studio/<model>` 使用 Studio Playground 的模型。

供应商 id 固定为 `stepfun-studio`。

## 它做什么

Studio 的「专属创作额度」（订阅套餐附带的 40%）只走 Studio 自己的网页接口，与 StepPlan / 按量付费 API 是两套账。本插件复用你的 StepFun 账号 Oasis 会话，把 Studio Playground 的聊天流转换成 OpenAI 兼容的 `/chat/completions`：

- **模型列表**：调用 `GetStudioPlaygroundConfig`，列出 Studio Playground 当前可用的模型（`step-5`、`step-5-preview`、`step-3.7-flash`、`step-3.5-flash-2603`）。
- **流式对话 / 会话复用**：首轮新建 Studio 会话（`CreateConversation`），调用 `/api/stdhttp/v1/studio/stream` 拿 SSE，把 `text_delta` / `reasoning_delta` 转成 OpenAI `chat.completion.chunk`。同一对话的后续轮次按消息前缀匹配复用同一个 `conversation_id`，只发送新增的 user/tool 消息，历史由 Studio 服务端保存；因此多轮对话可以用到模型原生上下文窗口，而不是每轮把整段历史塞进 1 MiB 的请求体。会话缓存有 24 小时 TTL 和 32 条上限，过期/淘汰/前缀不匹配时会删除旧会话并新建；请求中断时仍会 `StopRun` / `DeleteConversation`。
- **额度卡片**：读取 `QueryStudioRateLimit` 与 `GetStepPlanStatus`，显示：
  - `Studio 创作额度`：套餐的 Studio 创作额度（`credit_rate_limit.subscription_credit_left_rate`），月度重置。
  - `Studio 免费额度`：Studio 的免费额度（`free_rate`）；Studio 会先用这一份。
- **登录**：
  1. 优先读本机 StepCode 的 Oasis 登录（`~/.stepcode/step-login.json`），access token 过期时用 refresh token 自动续期，不需要浏览器。
  2. 没有本机登录时，走 StepFun 自己的浏览器 `cli-login` 流程（和 StepCode 相同）；在浏览器确认一次即可。

## 安装与登录

从 GitHub 安装：

```sh
magpie plugin add github:kingleex/magpie-stepfun-studio
magpie plugin login stepfun-studio
```

本地开发版：

```sh
magpie plugin add ./magpie-stepfun-studio
magpie plugin login stepfun-studio
```

仓库带 `magpie-plugin` 话题，也会出现在 magpie 的 Plugins → Discover → Unofficial（分享链接：`https://usemagpie.ai/p/github/kingleex/magpie-stepfun-studio`）。

magpie 窗口里在 Plugins 页添加这个文件夹后点登录也可以。

登录成功后，magpie 的模型列表里会出现：

```text
stepfun-studio/step-5
stepfun-studio/step-5-preview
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
- 插件把 JSON 对象（也兼容旧 `<<<TOOL_CALL>>>` 标记、代码围栏和 Studio 模型偶尔吐出的 `<tool_call_…><function=name>…<parameter=arguments>…` XML 风格调用）转成 OpenAI `tool_calls`，并做宽松解析：容许少写尖括号、加 `*` 等杂字符、Windows 路径里忘转义的单反斜杠、裸换行与代码围栏；v0.5.3 起还会修复几种没有歧义的标点错误——成员之间漏了逗号、最后一项后面多了一个逗号、结尾少了最外层的 `}`（只动字符串外面的标点，改完必须通过严格的 `JSON.parse`；补完出现重复键、数组里两个字符串贴在一起、或参数里有嵌套的对象/数组时分不清是不是漏转义引号或漏了内层括号，就不补。结尾的 `}` 只在流以 `MESSAGE_STATUS_SUCCESS` 正常结束时才补，被截断的不补）；
- 如果模型绕过提示词直接用 Studio 原生 tool call 调 `Read`、`Bash` 等本地工具，插件会把这类原生调用事件也拦截下来转成 `tool_calls`，不等 Studio 的 `tool_unavailable`；
- Studio 的输入安全审查对 `system_prompt` 比对 `content` 更严：像 Pi 这类把工具/技能/项目说明全放进 system prompt 的 agent 会被误判成 `CENSORED`。v0.4.2 起遇到 400 `CENSORED` 且带 system prompt 时，自动把 system prompt 移到 content 开头再重试一次；同时清掉模型偶尔多写的 `</parameter>`、`</function>`、`</tool_call_…>` 等残留 XML 闭合标签。v0.5.3 起不再只试这一种办法，而是按改动从小到大依次换摆放方式（见下文「请求体上限与会话复用」）。实测 WorkBuddy（Mac 版，24 个工具）要同时满足两点才能过审：工具桥接说明不能留在 `system_prompt`；`<content_policy>` 段不能被说明头包着，要原样放在用户消息前面。复用会话的后续轮次里工具说明不在本次请求中，所以每轮都带一句简短提醒（工具名列表 + 输出格式），免得模型改用原生工具调用或把 JSON 写坏；另外会修复工具调用 JSON 里漏逗号、多逗号、结尾少一个 `}` 这几种标点错误（WorkBuddy 实测里出现过最后一种：参数都写完了，只差最外层的右括号），以前这种调用会被丢掉、agent 那边看到空回复。字符串值里漏转义引号的调用仍然丢弃：引号归属有好几种补法，猜错等于让 agent 去执行一条被改坏的命令，空回复后重试反而更安全。

这套桥接对 Claude Code 的 Read / Edit / Write / Bash / Glob 等工具实测可用。v0.2.1 起要求模型每次回复只调一个工具（避免并行多块时把 JSON 写坏）；模型偶尔写出损坏的 TOOL_CALL 块时，插件会丢弃该块，不再把 `<<<TOOL_CALL>>>` 原始标记当正文显示。v0.2.3 起标记解析兼容少写尖括号 / 加空格（如 `<<<TOOL_CALL>>`、`<<< TOOL_CALL >>>`）和代码围栏，并自动修复 Windows 路径里忘转义的单反斜杠（`E:\code\...`），提示词也要求 Windows 路径优先写正斜杠。但它是模拟出来的：

- 模型偶尔可能不按格式输出，或少见地调用 Studio 内置的 `python` / `file_write` 云工具（那会在 Studio 云端沙箱执行，改不到本机），失败时重试一次通常就好；
- 图片/附件暂不转发；
- Studio 内置云端工具仍存在，提示词越强越稳定，若经常跑偏可以换更强的模型或反馈。

## 并发与限流

Studio 套餐的并发上限是 12 个请求。Claude Code / ZCode 同时跑多个子代理时很容易瞬间超过，Studio 会返回 `STUDIO_RATE_LIMITED: concurrency reached, current: N, limit: 12`。v0.4.0 起插件在本地做了并发队列（现默认最多 6 个并发），多出来的请求排队等待而不是直接失败；遇到 `STUDIO_RATE_LIMITED` / 429 会按 0.8s→8s 退避重试最多 8 次（约 45 秒）；请求结束或取消时会先完成 `StopRun` / 删除会话再释放队列槽位，避免 Studio 仍占着并发而我们又放新请求进去。

## 请求体上限与会话复用

Studio 的 `/studio/stream` 单次请求体上限实测是 1 MiB，超过会直接返回 400 `INVALID_REQUEST: invalid request body`（插件此前按 502 显示）。v0.5.0 起默认走**会话复用**：首轮把完整历史折叠进 `content` 发给 Studio，后续轮次复用同一个 `conversation_id`，只发送新增的 user/tool 消息（v0.5.3 起，模型一轮里并行调用多个工具时新增的是一组 tool 结果，这些结果合成一条消息发出，会话照样复用；以前这种轮次匹配不上，只能新开对话把全部历史重发一遍）；Server 端保存历史，请求体通常只有 `system_prompt`（系统提示 + 工具桥接）加当前消息，长对话不会再撞 1 MiB 限制。模型上下文窗口按原生能力标注（step-5 / step-5-preview 1,024,000 tokens，flash 262,144 tokens）。

会话复用的兜底：
- 如果客户端压缩/编辑了历史、会话过期或被 Studio 删除，前缀匹配失败会删除旧会话并按全量历史新建；全量历史超过 1 MiB 时仍按 UTF-8 字节从最旧消息开始裁剪，并在 `content` 里标注省略条数；单条最新消息过大时保留头尾、截断中间。
- 遇到 Studio 输入安全审查偶发 `502 INTERNAL: safety review failed` 时，自动把请求体降到 256 KiB 再重试一次。
- 某些 agent 的 system prompt 本身会触发 Studio 的 `400 CENSORED`（例如 WorkBuddy / CodeBuddy 的 `<content_policy>` 段）。v0.5.3 起插件按「改动最小 → 最多」依次换一种摆放方式重试，直到过审：只把 `<content_policy>` 挪到 `content` → 再把工具桥接说明也挪过去 → 把调用方 system prompt 挪过去 → 整段挪过去。过审的摆法在 Studio 收下请求时就记住，同一段 system prompt 的下一个新对话直接用它；万一它又被拒，其余摆法仍会各试一次才报错。文本一字不改，用户消息和对话历史始终留在 `content` 里，真正的用户内容审查不受影响。过审的摆法会按 system prompt 记住，下一个会话直接用它，不再逐个试。后续复用同一 Studio 会话时只重发该摆法留在 `system_prompt` 的部分，已放进 `content` 的指令不再重发（第一轮已进入服务端历史），避免每轮重复 token 和重复审查。
- 会话按账号缓存 24 小时、最多 32 条；淘汰或过期的会话会异步删除。网关进程重启后缓存清空，之前遗留的 Studio 会话不会再被复用，可能在 Studio 侧保留到手动清理。

## 用量统计

正常的 Studio 流末尾有 `final` 事件，插件会把准确的 `tokens_in / tokens_out / cached_tokens` 交给 magpie。原生工具调用被提前拦截、等不到 `final` 的请求，插件会用字符数估算 token（包括 Studio 服务端约 1400 token 的固定系统开销）；`cached_tokens` 按与最近同账号请求的最长公共前缀估算（加上 Studio 固定系统提示约 1024 token），让 magpie 的缓存命中率也有数据。准确的请求仍用 Studio 的 `final` 数据；估算请求的 token 与缓存数是近似值。

## 局限

- **每次请求都新建并删除一个 Studio 临时会话。** 多轮历史会被折叠成一条 `content` 发给 Studio，system / developer 消息进 `system_prompt`；它不会保留 Studio 网页端自己的多轮会话状态。
- **暂不转发图片等附件。** 模型列表按文本输入暴露。
- **默认开启思考。** Studio 的模型默认 `thinking: true`，会先输出 `reasoning_delta`，插件把它放在 `reasoning_content`。如果请求的 `max_tokens` 很小（例如 16），思考可能把预算用完、正文为空，magpie 会报 “an empty reply”；把 `max_tokens` 调大即可。
- **延迟**：每次请求多一次建会话 + 一次删会话的往返，通常比直连 API 慢一两秒。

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

## 开发

```sh
node --check index.mjs
node --test
# 或用 Bun + 隔离 HOME 跑（不碰真实账号与网络）：
HOME=$(mktemp -d) bun test
```

修改后 magpie 窗口里把 Plugins 页的这个插件关掉再打开即可重新加载（命令行调用会启动独立的插件宿主，自动读最新代码）。
