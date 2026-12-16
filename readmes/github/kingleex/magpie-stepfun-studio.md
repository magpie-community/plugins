# magpie-stepfun-studio

把 **StepFun Studio**（[studio.stepfun.com](https://studio.stepfun.com/) / studio.stepfun.ai）的网页聊天能力和 **Step Plan 套餐附带的 Studio 创作额度**接入 [magpie](https://usemagpie.ai/) 与 OpenCode：agent 以 `stepfun-studio/<model>` 使用 Studio Playground 的模型。

供应商 id 固定为 `stepfun-studio`。

## 它做什么

Studio 的「专属创作额度」（订阅套餐附带的 40%）只走 Studio 自己的网页接口，与 StepPlan / 按量付费 API 是两套账。本插件复用你的 StepFun 账号 Oasis 会话，把 Studio Playground 的聊天流转换成 OpenAI 兼容的 `/chat/completions`：

- **模型列表**：调用 `GetStudioPlaygroundConfig`，列出 Studio Playground 当前可用的模型（`step-5`、`step-5-preview`、`step-3.7-flash`、`step-3.5-flash-2603`）。
- **流式对话**：每次请求先建一个临时 Studio 会话（`CreateConversation`），调用 `/api/stdhttp/v1/studio/stream` 拿 SSE，把 `text_delta` / `reasoning_delta` 转成 OpenAI `chat.completion.chunk`；结束后删除这个临时会话（`DeleteConversation`）。中断请求时会先 `StopRun`。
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

- 把请求里的 `tools` 定义写进 `system_prompt`，要求模型用 `<<<TOOL_CALL>>>{"name":"…","arguments":{…}}<<<END_TOOL_CALL>>>` 文本块调用本地工具；
- 插件把文本块转成 OpenAI `tool_calls`，多轮 `tool` 结果会折回对话记录给模型继续；
- 如果模型绕过提示词直接用 Studio 原生 tool call 调 `Read`、`Bash` 等本地工具，插件会把这类原生调用事件也拦截下来转成 `tool_calls`，不等 Studio 的 `tool_unavailable`。

这套桥接对 Claude Code 的 Read / Edit / Write / Bash / Glob 等工具实测可用。v0.2.1 起要求模型每次回复只调一个工具（避免并行多块时把 JSON 写坏）；模型偶尔写出损坏的 TOOL_CALL 块时，插件会丢弃该块，不再把 `<<<TOOL_CALL>>>` 原始标记当正文显示。但它是模拟出来的：

- 模型偶尔可能不按格式输出，或少见地调用 Studio 内置的 `python` / `file_write` 云工具（那会在 Studio 云端沙箱执行，改不到本机），失败时重试一次通常就好；
- 图片/附件暂不转发；
- Studio 内置云端工具仍存在，提示词越强越稳定，若经常跑偏可以换更强的模型或反馈。

## 用量统计

正常的 Studio 流末尾有 `final` 事件，插件会把准确的 `tokens_in / tokens_out / cached_tokens` 交给 magpie。原生工具调用被提前拦截、等不到 `final` 的请求，插件会用字符数估算 token（包括 Studio 服务端约 1400 token 的固定系统开销，`cached_tokens` 记为 0），让 magpie 能显示 token 数、上下文大小和速度；这类请求的 token 数是近似值。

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
```

修改后 magpie 窗口里把 Plugins 页的这个插件关掉再打开即可重新加载（命令行调用会启动独立的插件宿主，自动读最新代码）。
