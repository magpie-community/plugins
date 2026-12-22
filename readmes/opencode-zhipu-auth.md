# 智谱清言 / 智谱开放平台 for Magpie

把智谱的 GLM 模型接入 Magpie（以及 OpenCode）的供应商插件。插件同时提供两个互相独立的供应商，模型分别以 `zhipuai/<model>` 和 `zhipu-qingyan/<model>` 形式出现：

| 供应商 id | 登录方式 | 消耗的额度 | 接口 |
| --- | --- | --- | --- |
| `zhipuai` | 智谱开放平台 API Key | 开放平台 API 额度 / GLM Coding Plan | `https://open.bigmodel.cn/api/paas/v4`（OpenAI 兼容，官方公开） |
| `zhipu-qingyan` | 智谱清言网页版账号（浏览器登录或粘贴 Cookie / refresh_token） | 清言账号的网页版积分 | `https://chatglm.cn` 消费端网页版接口（非公开协议，见下方声明） |

包名：`opencode-zhipu-auth`（npm / GitHub：<https://github.com/Stonezz879zz/opencode-zhipu-auth>；本地目录：`D:\Agent\插件\packages\zhipu`）。本包为第三方非官方插件，在 Magpie 插件市场「Unofficial」分组展示。

> `zhipu-qingyan` 使用的是清言消费端网页版的非公开接口，不是智谱开放平台 API。
> 接口、签名、设备校验与风控规则可能随时变化；使用非官方接口也可能违反服务条款并带来账号风险。
> 插件只把 OAuth 访问令牌、刷新令牌与基本账号信息交给 Magpie 保存（`plugin-auth.json`），不保存整条浏览器 Cookie，也不把令牌写入日志。
> 清言服务端下发的 WAF / 辅助 Cookie 只按账号保存在插件进程内存中；服务端下发的 `chatglm_*` 业务 Cookie 不会覆盖账号的 OAuth 令牌。
> 访客账号（`is_guest: true`）会被识别并拒绝，不会被误当作可用积分账号。

## 安装与本地重载

从 npm / Magpie 插件市场安装：

```powershell
magpie plugin add opencode-zhipu-auth
magpie plugin list --json
```

或从 GitHub 安装：

```powershell
magpie plugin add github:Stonezz879zz/opencode-zhipu-auth
```

本地目录加载（当前工作区）：

```powershell
magpie plugin add D:\Agent\插件\packages\zhipu
magpie plugin list --json
```

安装后 `magpie plugin list` 会列出两个供应商：

- `zhipuai`：智谱开放平台（API 额度），19 个模型
- `zhipu-qingyan`：智谱清言（网页版 · 积分），默认 13 个模型（普通网页对话 4 个 + Agent 任务/AgentMore/引擎 9 个），登录后按账号实时目录合并

修改本地插件源码后，需要让 Magpie 重新启动插件宿主（退出并重新打开 Magpie，或重启提供网关的 Magpie 进程），再用 `magpie plugin list` / `magpie quota` 确认。

## 本次重做修复的问题

旧版 `packages/zhipu` 存在以下核心问题，本次已重写并补齐：

1. **积分单位错误**：旧版把 `member_info.left_score` 除以 100 显示（2000 分显示成 20 积分）。清言当前网页端直接以 `left_score` 作为「积分」展示，每日签到也直接把 `score` 加到 `left_score` 上；新版按原始积分显示与路由。
2. **浏览器登录把访客 Cookie 当登录态**：清言新旧网页在未登录时就会下发访客 `chatglm_refresh_token`（JWT 中 `is_guest: true`）。旧版轮询到任意 `chatglm_refresh_token` 就立即校验，结果马上以「访客账号」失败。新版解析 JWT 声明跳过访客令牌，继续等待真实账号登录完成。
3. **浏览器登录打开的是 WAF 验证页**：旧版打开 `https://chatglm.cn/main/alltoolsdetail`（当前会落到阿里云 WAF 验证页），且未清理 `__COMPAT_LAYER` 等环境变量、用临时探测端口连接 DevTools。新版打开 `https://chatglm.cn/`，沿用系统 Chromium 查找、临时 profile、`DevToolsActivePort`、回环校验、`Browser.close` 与 profile 清理。
4. **刷新令牌失效被误判成限流**：清言刷新接口对过期、被轮换或格式错误的刷新令牌返回 HTTP 400 `{"status":40012}`。旧版把它映射成 429 限流并保持登录态，账号永远不会被标记为需重新登录。新版在刷新场景把 400/401/403、40012、40102、40103 都识别为刷新被拒（`signIn: "expired"`），只有 HTTP 429 才是限流保留。
5. **X-Device-Id 不合法**：服务端要求 `X-Device-Id` 为 32 位十六进制或标准 UUID；缺失返回 HTTP 400 `40001`，非法返回 `40004`。旧版在令牌没有 `device_id` 声明时直接省略该头。新版从 JWT / 元数据提取合法设备号，缺失时生成 32 位 hex 并随登录态保存。
6. **签名时间戳与当前客户端不一致**：当前网页/桌面客户端会把 `Date.now()` 字符串的倒数第二位替换为 `(各位数字之和 - 倒数第二位) % 10`。新版按当前客户端实现签名（md5 密钥仍为 `8a1317a7468aa3ad86e997d08f3f31cb`），并补了固定向量测试。
7. **模型目录使用旧接口/旧字段**：旧版只读 `available_models` 并依赖 `am_effort`。新版读取 `available_models_v2` 的 `main_chat` 场景（对应 `/backend-api/assistant/stream` 普通对话模型），把 `"" / thinking / deep_thinking` 归一成 Magpie 的 `low / high / max`，失败时回退 v1 与内置目录。
8. **聊天模型不是「账号默认」**：旧版 `chat` 固定发送 `glm-5.3-flash`，VIP / SVIP 账号也用不上更高档默认模型。新版 `chat` 不发送 `selected_model`，由清言按账号等级选择默认模型；`glm-5.3` / `glm-5.3-flash` 仍可显式指定。
9. **缺少每日签到**：新增 `auth.checkin`，调用 `/chatglm/member-api/member/daily_login_score`，把 `score` 映射为 `claimed`（附带积分）或 `done`，并返回下一个北京时间 0 点作为 `until`。
10. **开放平台缺少额度面板**：新增 `auth.usage`，读取开放平台账户余额（`/api/biz/account/query-customer-account-report`）与 GLM Coding Plan / Key 配额窗口（`/api/monitor/usage/quota/limit`），同时对 API Key 登录给出明确的无效提示。
11. **结构问题**：旧版单文件 `src/qingyan.mjs` 近 3000 行、`src/index.mjs` 856 行；新版拆成 `src/common.mjs`、`src/zhipu/*`、`src/qingyan/*` 共 16 个模块，并补齐本地 HTTP 集成测试与隔离 Magpie 沙箱验证。
12. **新增清言 Agent 模型支持**：新增 `agent-*`（任务 `chat_agent` + `agent_model`）、`agentmore-*`（AgentMore `chat_agent` + `agentmore`）与 `engine-*`（Agent 引擎 `engine_agent` + `agentmore`）模型，分别请求 `/chatglm/agent-api/chat/stream` 与 `/chatglm/mainchat-api/engine/stream`，解析 Agent 帧中的 `if_increase_push`、`think`、`tool_calls`/`tool_result`、`image`/`file`/`report` 与 `intervene`，并把积分不足等业务码映射为 402/429/403。

## 智谱清言网页版（`zhipu-qingyan`）

### 登录方式一：浏览器登录（推荐）

1. 添加「智谱清言（网页版 · 积分）」账号，选择「浏览器登录智谱清言（推荐）」，或执行：

```powershell
magpie plugin login zhipu-qingyan
```

2. 插件查找本机 Chromium 系浏览器（Chrome / Edge / Chromium / Brave；优先 `browser_path` / `ZHIPU_BROWSER_PATH` / `ZHIPU_BROWSER`，其次 Windows 默认浏览器注册表，再次常见安装路径），用**一次性临时 profile** 和**仅绑定 `127.0.0.1` 的随机 DevTools 端口**打开 `https://chatglm.cn/`。
3. 在窗口内用手机号、验证码或扫码登录真实账号。
4. 插件每隔 `browser_poll_ms`（默认 1000ms）通过 CDP `Storage.getCookies` 读取 Cookie（含 HttpOnly）：
   - 发现访客 JWT（`is_guest: true`）时跳过并继续等待；
   - 发现非访客 `chatglm_refresh_token` 后调用刷新接口换取新令牌，再调用 `user/info` 校验并读取昵称 / 会员等级；
   - 校验通过后关闭浏览器、删除临时 profile，保存 OAuth 凭据并返回成功。
5. 超时（默认 300 秒）、浏览器窗口被关闭、启动失败或用户取消都会返回明确的中文失败原因，不会保存半套凭据。
6. 同一插件实例同时只保留一个浏览器登录；再次发起浏览器登录会先关闭上一次窗口与临时 profile。

临时 profile 在系统临时目录 `magpie-zhipu-login-*` 下，不读取也不修改日常浏览器配置。

### 登录方式二：粘贴 Cookie / refresh_token

1. 在浏览器登录 `https://chatglm.cn/`。
2. 按 `F12` → Application / 存储 → Cookies → `https://chatglm.cn`，复制包含 `chatglm_refresh_token` 的整条 Cookie，或只复制 `chatglm_refresh_token` 的值。
3. 在 Magpie 选择「粘贴清言 Cookie / refresh_token」并粘贴保存。

支持粘贴的格式：

- 整条 Cookie 头：`foo=bar; chatglm_refresh_token=...; chatglm_user_id=...`
- 只粘贴 `chatglm_refresh_token` 的值（可带 `Bearer ` 前缀）
- JSON 对象：`{"refresh_token":"..."}`、`{"cookies":[{"name":"chatglm_refresh_token","value":"..."}]}` 等
- 浏览器 Cookie 导出数组（含 `domain` / `value` / `httpOnly`）

只需要 `chatglm_refresh_token`；`chatglm_token` 是短期访问令牌，插件会自动刷新，不需要手动填写。

### 令牌轮换与续期

- 清言刷新接口会轮换 `refresh_token`。插件通过 Magpie 的 `auth.refresh`（`rotating: true`、`refreshLead: 10 分钟`）把新令牌交回宿主保存。
- `loader.fetch`、`auth.usage`、`checkin` 在到期窗口内或收到 401 时会在账号续期锁（`client.auth.lock`）内刷新一次、通过 `client.auth.set` 持久化并重放请求；并发请求共用同一个刷新任务，避免一次性刷新令牌被重复消费。
- 宿主较旧、`auth.lock` 不调用回调时会自动回退到无锁执行路径。
- 续期成功并重放成功的响应带 `x-magpie-sign-in: renewed`；刷新被拒、重放仍 401 或没有刷新令牌时带 `x-magpie-sign-in: expired`；限流/风控为 `kept`。
- 刷新失败会按错误类型区分：刷新令牌被拒 → `signIn: "expired"`；网络错误/5xx → 保持登录态并稍后重试；HTTP 429 → `kept`。

### 模型

内置模型分为普通网页对话与清言 Agent（任务 / AgentMore / Agent 引擎）两族，未登录或关闭实时目录时默认注册 13 个模型。

普通网页对话（`main_chat` 场景，仍走 `/chatglm/backend-api/assistant/stream`）：

| 模型 id | 名称 | 说明 |
| --- | --- | --- |
| `chat` | 清言网页 · 自动（积分） | 不发送 `selected_model`，由清言按账号等级选择默认模型；默认思考档位 `high` |
| `glm-5.3-flash` | GLM-5.3-Flash（清言网页） | 快速模型，积分消耗较低 |
| `glm-5.3` | GLM-5.3（清言网页） | GLM-5.3 模型 |
| `deep` | 清言网页 · 深度研究 | `chat_mode: "deep_research"`、`is_networking: true`，关闭工具提示词，不发送 `reasoning_effort` |

清言 Agent 系列（需要真实账号的网页版积分；访客调用实测返回 `-1001 剩余积分不足`）：

| 模型 id | 名称 | chat_mode | 模型场景 | 上游接口 |
| --- | --- | --- | --- | --- |
| `agent` | 清言任务 · 自动（积分） | `chat_agent` | `agent_model` | `/chatglm/agent-api/chat/stream` |
| `agent-glm-5.3-flash` | GLM-5.3-Flash（清言任务） | `chat_agent` | `agent_model` | `/chatglm/agent-api/chat/stream` |
| `agent-glm-5.3` | GLM-5.3（清言任务） | `chat_agent` | `agent_model` | `/chatglm/agent-api/chat/stream` |
| `agentmore` / `agentmore-glm-5.3-flash` / `agentmore-glm-5.3` | 清言 AgentMore（项目/AgentMore 任务） | `chat_agent` | `agentmore` | `/chatglm/agent-api/chat/stream` |
| `engine` / `engine-glm-5.3-flash` / `engine-glm-5.3` | 清言 Agent 引擎 | `engine_agent` | `agentmore` | `/chatglm/mainchat-api/engine/stream` |

说明：

- 这些对应关系来自当前线上前端：`chatglm_index.js` 中 `chat_agent`（界面标签“任务”）走 `/chatglm/agent-api/chat/stream`，`engine_agent`（界面标签“Agent”）走 `/chatglm/mainchat-api/engine/stream`；普通对话 `main_chat` 使用普通网页模型。
- Agent 请求体使用新版 general stream 结构：`assistant_id`、`conversation_id: ""`、`chat_type: "user_chat"`，`meta_data` 包含 `chat_mode`、`reasoning_effort`（直接发送 `low` / `high` / `max`，默认 `high`）、`selected_model`、`is_networking: true`、`platform: "pc"`、`mcp_list: []`。
- 实时目录读取 `available_models_v2` 的 `main_chat`、`agent_model`、`agentmore`（`coding_plan` 场景不混入）：`agent_model` 生成 `agent-<model>`；`agentmore` 同时生成 `agentmore-<model>`（`chat_agent`）与 `engine-<model>`（`engine_agent`）；同名内置模型用实时目录更新思考档位与描述，账号独有模型追加。
- 登录后 `provider.models` 仍读取 `GET /chatglm/agent-api/operation/detail?tag=available_models_v2`；`chat_switch === false` 或 `selected_model` 为空的条目跳过；自动模型（`agent` / `agentmore` / `engine`）按场景默认模型修正（`_qingyan.applyLiveDefaults`）。
- 桌面端本地 `work_agent`（带 `device_id`、`work_permission`、`pending_tool_results`，依赖 `window.electronAPI.work` 与已绑定设备）目前不通过纯网页协议复刻；插件支持的是云端 `chat_agent` 与 `engine_agent`。
- Agent 流里清言云端内置工具的 `tool_calls` / `tool_result` 内容项不会转成 OpenAI `tool_calls`（调用方并未声明这些云端工具）；`tool_result` 及 `show_type` 为 `mc_tool_result*` 的文本不进入最终正文；`think` 进入 `reasoning_content`；`image` / `file` / `report` 内容项转换为 Markdown 图片或文件链接附在正文中。
- 调用方通过 `tools` 传入的本地工具仍按提示词信封协议工作：Agent 模型若输出 `[function_calls]` 块，由 `openAIStream` / `splitToolEnvelope` 转成 OpenAI `tool_calls`。

思考档位映射：

- 普通网页模型（`assistant` 模式）→ 清言 `meta_data.reasoning_effort`：`low` → `""`（快速），`high` → `"thinking"`，`max` → `"deep_thinking"`
- Agent 模型（`chat_agent` / `engine_agent`）→ 直接发送 `low` / `high` / `max`
- 请求未指定档位时默认 high；thinking.type 为 disabled 或 thinking=false 或 reasoning_effort 为 none/minimal/low 时映射到低档；xhigh/max 映射到高档
- 模型实时目录只支持部分档位时自动收敛到最近可用档位

模型 id 也可以写成 `zhipu-qingyan/glm-5.3` 或 `zhipu-qingyan/agent-glm-5.3` 这类带供应商前缀形式，请求会剥离前缀并按裸 id 解析；未知模型 id 在普通网页模式下会作为 `selected_model` 直接发送。

### 请求映射

Magpie / OpenCode 发送 OpenAI Chat Completions 请求，插件把它转换为清言网页的 `POST /chatglm/backend-api/assistant/stream`：

- 每次请求新建清言会话（`conversation_id: ""`），流式或非流式结束后尽力删除临时会话（可用 `auto_delete_conversations: false` 关闭）：普通网页模型调用 `POST /chatglm/mainchat-api/conversation/bulk_delete`；Agent 模型优先调用 `DELETE /chatglm/agent-api/conversation/delete`，失败时回退 `bulk_delete`
- Agent 模型请求 `POST /chatglm/agent-api/chat/stream`（`chat_mode: "chat_agent"`）或 `POST /chatglm/mainchat-api/engine/stream`（`chat_mode: "engine_agent"`），其余提示词转写与工具信封规则相同
- system / developer、历史 user / assistant、工具调用与工具结果按角色渲染为单条转写提示词（`<|system|>` / `<|user|>` / `<|assistant|>`）
- 网页版没有原生 function calling，插件把 `tools` 定义写入提示词并使用方括号信封：

```text
[function_calls]
[call:工具名]{"参数":"值"}[/call]
[/function_calls]
```

- 同时兼容旧标记 `<<<TOOL_CALLS>>> ... <<<END_TOOL_CALLS>>>`
- 流式解析该信封并转换成 OpenAI `tool_calls`（跨帧、未闭合 JSON 会尽力抢救/修复）
- 工具结果以 `[TOOL_RESULT for 调用 id] (工具名)` 回灌
- `response_format`（`json_object` / `json_schema`）追加 JSON 输出指令
- `max_tokens`、`stop` 以自然语言约束追加到提示词
- 图片/多模态附件不会上传，转换为占位文字提示
- `tool_choice: "none"` 不注入工具协议，`required` 要求至少调用一个工具
- Agent 流根据顶层 `meta_data.if_increase_push` 判断增量（`true` 追加）或全量快照（`false` 覆盖；缺省回退到 part `status: "finish"` 覆盖）；`status: "waiting"` 继续等待，`status: "intervene"` 视为内容拦截错误

### 签名与请求头

所有清言接口请求都带当前网页客户端请求头：

```text
Accept: application/json, text/plain, */*  （流式对话为 text/event-stream）
Accept-Language: zh-CN
App-Name: chatglm
Content-Type: application/json;charset=UTF-8（有请求体时）
Origin / Referer: <baseURL> / <baseURL>/
User-Agent: Mozilla/5.0 ... Chrome/150.0.0.0 Safari/537.36
X-App-Platform: pc
X-App-Version: 0.0.1
X-Device-Id: 32 位 hex（或标准 UUID）
X-Request-Id: 32 位 hex
X-Nonce: 32 位小写 hex
X-Timestamp: 13 位毫秒时间戳（倒数第二位替换为各位和的校验位）
X-Sign: md5(`${X-Timestamp}-${X-Nonce}-8a1317a7468aa3ad86e997d08f3f31cb`)
Authorization: Bearer <access_token 或 refresh_token>
Cookie: chatglm_token=...; chatglm_refresh_token=...; chatglm_user_id=...; <WAF/辅助 Cookie>
```

- `X-Timestamp` 计算：`t = Date.now().toString()`；去掉倒数第二位后的各位数字之和 `% 10` 替换倒数第二位。例：`1798000000123` → `1798000000193`。
- 每个账号有独立的内存 Cookie jar：吸收响应 `Set-Cookie`（保留 `acw_tc` 等 WAF Cookie、清理过期 Cookie），保护三个业务 Cookie 不被服务端或粘贴内容覆盖。
- 浏览器登录时窗口里的 WAF Cookie 会随登录结果带入该账号的内存 Cookie jar。
- `X-Device-Id` 来自 JWT 的 `device_id` 声明或账号元数据；非法/缺失时生成 32 位 hex 并保存到 `metadata.deviceId`。

### 响应与错误

- 清言 SSE 的 `parts[].status: "init"` 按增量追加，`status: "finish"` 使用该段全文覆盖；多个 `logic_id` 段落之间保留换行
- `text` / `code` / `execution_output` 进入正文；`think` / `tool_result` / `quote_result` 进入 `reasoning_content`
- 流必须以顶层 `status: "finish"` 结束；在结束帧前中断返回 SSE/JSON 错误 `stream_truncated`，不会伪造 `finish_reason` 或 `[DONE]`
- 流式响应转换为 OpenAI SSE，最后发送 `data: [DONE]`；非流式聚合为标准 `chat.completion`（含 `reasoning_content`、`tool_calls`、`usage`）
- 请求取消保留 `AbortError`，不吞掉取消信号
- `401` / `40102` / `40103` 是登录态错误；`40012` / HTTP 429 在普通请求里是限流/风控（429 + `x-magpie-sign-in: kept`）；`403` 非认证失败映射为 502 `upstream_forbidden`；`40001` / `40004` 映射为 400 且提示签名或设备标识未通过；无法连接上游为 502 `upstream_unreachable`；返回 HTML/WAF 验证页为 502 `waf_challenge`；非 SSE 成功 JSON 为 502 `invalid_content_type`
- Agent 常见业务错误（HTTP 200 JSON 信封或 SSE `last_error.error_code` 都适用）：
  - `-1001` / `10040` 积分不足 → HTTP 402 `insufficient_quota` / `insufficient_credits` + `x-magpie-sign-in: kept`
  - `10062` 高峰期排队 → 429 `queued` kept；`-1009` 运行中任务数超限 → 429 `task_limit` kept
  - `10063` 当前模型访问受限 → 403 `model_access_limited` kept；`-1010` 会员额度受限 → 403 `vip_limit` kept
  - `10024` 本次对话已被终止 → 400 `conversation_terminated`；SSE `status: "intervene"` → 400 `content_intervened`（均不标记登录失效）

### 额度与每日签到

`auth.usage()` 读取：

```text
GET /chatglm/user-api/user/info
```

映射 `result.member_info`：

- 积分余额：`left_score` 直接作为积分（数值，**不除以 100**），例如 `"1234.50"` → `1234.5 积分`，作为 `balance` 窗口参与路由
- Token 额度：`token_left_percent` 或 `token_usage_percent` → `used` / `remaining` 百分比（`aside: true` 仅展示）
- 会员等级：`level` + `member_status` → `plan`（`VIP` / `SVIP` / `非会员` / 过期），`member_expiration_time` → `until`
- 访客账号返回 `signIn: "expired"` 与中文说明

`auth.checkin()` 调用：

```text
POST /chatglm/member-api/member/daily_login_score
```

- `result.score > 0` → `{ outcome: "claimed", credit: score, message, until, signIn }`
- 无积分（已签到）→ `{ outcome: "done", until, signIn }`
- 错误信息含「已签到 / 已领取 / 重复」也归一为 `done`
- 访客 / 不支持 → `ineligible`；登录失效 → `failed` + `signIn: "expired"`
- `until` 为下一个北京时间 0 点（毫秒时间戳）

## 智谱开放平台（`zhipuai`）

### API Key 登录

`zhipuai` 需要先在 [智谱开放平台](https://open.bigmodel.cn/) 创建 API Key：

```powershell
magpie plugin login zhipuai
```

或在 Providers 页面添加账号并粘贴 Key。登录时：

- 去除首尾空白；空值、含空白字符或超过 512 字符的 Key 被拒绝
- 默认尝试 `GET {baseURL}/models` 做轻量校验：只在明确的认证失败（HTTP 401 或业务码 401/1000–1005）时提示「API Key 无效或已过期」；网络错误、404 或其他响应不阻塞保存
- 可用 `validate_key_on_login: false` 关闭在线校验

### 模型与请求映射

基础地址：`https://open.bigmodel.cn/api/paas/v4`（可通过 `base_url` 或账号 `metadata.baseURL` 覆盖，但 scheme/host/基础路径始终固定为配置值，避免把 Key 转发到调用方地址）。

内置 19 个模型：`glm-5.4`、`glm-5.3`、`glm-5.3-flash`、`glm-5.3-flashx`、`glm-5.3-flashx-legal`、`glm-5.2`、`glm-5.1`、`glm-5`、`glm-5v-turbo`、`glm-4.7`、`glm-4.7-flash`、`glm-4.7-flashx`、`glm-4.6`、`glm-4.6v`、`glm-4.6v-flash`、`glm-4.5`、`glm-4.5-flash`、`glm-4.5-air`、`glm-4.5v`。每个模型带有上下文/输出上限、输入模态、价格、`reasoning_content` 交错思考字段、思考档位 variants 与 `reasoning_options`。

请求体映射：

- `model` 去掉 `zhipuai/` 前缀；`messages[].role: "developer"` → `"system"`；`max_completion_tokens` → `max_tokens`；字符串 `stop` → 数组；`tool_choice` 非 `auto` 归一为 `auto`
- `thinking` 布尔/字符串归一为 `{ type: "enabled" | "disabled" }`
- **强制思考模型**（`glm-5.4`、`glm-5.3`、`glm-5.3-flash`、`glm-5.3-flashx`、`glm-5.3-flashx-legal`）：不能关闭；`thinking: disabled` 会改为 `enabled`，`reasoning_effort` 仅支持 `low` / `high` / `max`（`none`/`minimal` → `low`，`medium` → `high`，`xhigh` → `max`）
- **`glm-5.2`**：可开关思考并支持 `reasoning_effort`（`none`/`minimal` → 关闭思考，`low`/`medium` → `high`，`xhigh` → `max`）
- **可切换思考模型**（`glm-5.1`、`glm-5`、`glm-5v-turbo`、`glm-4.7*`、`glm-4.6*`、`glm-4.5*`）：只发送 `thinking.type`，不发送 `reasoning_effort`
- `response_format`：支持结构化输出的模型（`glm-5.4`/`glm-5.3*`/`glm-5.2`/`glm-5.1`）把 `json_schema` 转成 `json_object` 并把 Schema 追加到 system 指令；不支持的模型删除 `response_format`；`json_object` 原样保留
- 采样参数：`temperature` 限制到 `[0.01, 1]`，`top_p` 限制到 `[0, 1]`
- 2xx（包括 SSE）原样透传；非 2xx 保留原始错误体，去掉失效的 `Content-Encoding` / `Content-Length` / hop-by-hop 头，并按错误码写入 `X-Magpie-Sign-In`
- 请求头会移除旧凭证（`authorization`、`x-api-key`、`api-key`、`x-goog-api-key`、`proxy-authorization`）、`cookie`、`origin`、`referer`、`x-magpie-*` 等

错误分类：HTTP 401 或业务码 `401`/`1000`–`1005` → `expired`；`1113`/`1220`/`1302`–`1321`、HTTP 403、HTTP 429 → `kept`；`1221`/`1222`/`1301`、5xx → 不标记。

### 额度

`auth.usage()` 并行读取两个开放平台控制台接口（使用当前 API Key 的 Bearer 认证，不发送 Cookie）：

```text
GET {consoleBase}/api/biz/account/query-customer-account-report
GET {consoleBase}/api/monitor/usage/quota/limit
```

- 账户余额：`availableBalance ?? balance`（`rechargeAmount` / `giveAmount` / `totalSpendAmount` 拼接在 `display` 中）
- 套餐窗口：`limits[]` 按 `type` + `unit`/`number` 映射为「5 小时额度」（unit=3）、「每周额度」（unit=6）、「MCP 月度调用」（`TIME_LIMIT`，`aside: true`）、「Token 额度」（`TOKENS_LIMIT`）；未知编码按 `nextResetTime` 排序命名
- 路由语义：只有套餐窗口时，余额窗口带 `aside: true` 仅展示，避免余额为 0 的 Coding Plan 账号被路由判定为已耗尽；只有余额时余额窗口参与路由
- HTTP 200 业务信封 `code: 401` / HTTP 401 / 业务码 1000–1005 → `{ windows: [], error, signIn: "expired" }`；一个接口成功另一个失败 → 保留可用窗口；网络/5xx/格式错误 → `signIn: "kept"` 并在 `error` 中说明原因，不影响推理

## 配置项

### 网页版界面开关（`auth.options` + `package.json` `magpie.options`）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `use_live_models` | `true` | 登录后读取账号 `available_models_v2` 的 `main_chat` 目录并合并 |
| `auto_delete_conversations` | `true` | 对话结束后删除清言网页上的临时会话 |

可在 Providers 编辑器或命令设置：

```powershell
magpie plugin options zhipu '{"use_live_models": true, "auto_delete_conversations": true}'
```

### 高级选项（JSON 选项 / `plugins.json` 的 `options` / OpenCode 第二参数）

| 键（兼容别名） | 默认 | 说明 |
| --- | --- | --- |
| `base_url` / `baseURL` | 网页版 `https://chatglm.cn`；开放平台 `https://open.bigmodel.cn/api/paas/v4` | 接口基地址；必须 `https://`（本机回环允许 `http://`），不带账号密码、查询串或片段 |
| `console_url` / `consoleURL` | 由 `base_url` 的 origin 推导 | 仅 `zhipuai`：额度查询使用的控制台地址；也可用账号 `metadata.consoleURL` 覆盖 |
| `timeout_ms` / `timeoutMs` | `20000` | 刷新、模型、额度、签到、非流式请求的超时（1000–120000ms） |
| `browser_path` / `browserPath` | `""`（自动查找） | 系统 Chromium 可执行文件；也可用环境变量 `ZHIPU_BROWSER_PATH` / `ZHIPU_BROWSER` |
| `browser_login_timeout_ms` / `browserLoginTimeoutMs` | `300000`（5 分钟） | 浏览器登录等待时长（30000–900000ms） |
| `browser_poll_ms` / `browserPollMs` | `1000` | 读取浏览器 Cookie 的轮询间隔（250–10000ms） |
| `validate_key_on_login` | `true` | `zhipuai` 登录时在线校验 API Key |

测试注入（非用户配置）：`fetchImpl`、`browserLauncher`、`browserLauncherOptions`、`browserLaunchTimeoutMs`。

## 测试与验证

```powershell
cd D:\Agent\插件\packages\zhipu
npm test
npm run check
```

- 自动化测试共 **83** 项，全部使用 `node:test`、本地假 `fetch` / 本地 `127.0.0.1` HTTP 模拟上游 / 假浏览器会话，不访问真实智谱接口、不需要真实账号：
  - `test/zhipu.test.mjs`（20 项）：导出与 `opencode2` 形状、config、API Key 登录与在线校验、loader、URL 固定、请求体/思考档位/结构化输出映射、流式透传、错误标记、模型能力、余额与配额解析、usage 认证/临时失败、选项校验
  - `test/qingyan-core.test.mjs`（20 项）：config、签名向量与校验位、设备号校验、请求头、Cookie Jar 与域过滤、凭证解析、刷新轮换与访客拒绝、刷新错误分类、积分单位、会员等级/Token 百分比、v2/v1 模型解析与合并、对话转写、请求映射、deep 模式、思考档位收敛、空消息拒绝、北京时间重置点
  - `test/qingyan-agent.test.mjs`（11 项）：内置 Agent 模型（任务/AgentMore/引擎）、Agent 请求体与 low/high/max 档位、v2 三场景解析与默认模型修正、loader 路由到 `/agent-api/chat/stream` 与 `/mainchat-api/engine/stream`、Agent 帧解析（`if_increase_push` 全量快照、think、text、image、file、忽略云端 `tool_calls`/`tool_result` 与 `mc_tool_result*` 展示文本）、积分不足 402/排队 429/受限 403/任务超限 429、`intervene` 拦截 400、Agent 会话删除与 bulk_delete 回退、`provider.models` 合并 Agent 实时目录
  - `test/qingyan-gateway.test.mjs`（13 项）：SSE 增量/快照/多段落/截断/空流/数字错误帧、提示词回显剥离、工具信封解析与抢救、非流式/流式/工具调用/会话清理、关闭自动删除、SSE 截断错误、风控/403/网络/WAF/非 SSE、`/models` 与不支持端点、HTTP 200 认证信封、取消保留 `AbortError`
  - `test/qingyan-auth.test.mjs`（17 项）：粘贴登录、缺失/访客拒绝、`auth.refresh` 轮换与拒绝、401 续期重放与 WAF jar、到期前主动续期、重放 401/刷新被拒/无刷新令牌、旧宿主 `auth.lock` 回退、usage 积分与续期/过期/访客/网络错误、实时模型合并/回退/认证失败/续期重试、每日签到、浏览器登录（跳过访客、关闭/取消/启动失败/新登录取消旧会话）、harvest 超时说明、选项声明
  - `test/integration.test.mjs`（2 项）：本地 HTTP 模拟清言服务端（校验签名、设备号、刷新轮换、普通与 Agent SSE、`DELETE /agent-api/conversation/delete`、签到、额度）端到端；本地 HTTP 模拟开放平台（Key 校验、请求映射、流式透传、余额+配额）
- **真实清言接口探测（2026-12-22，访客账号 + 本机已登录真实账号）**：
  - 当前网页与旧版域名的前端脚本均使用带校验位的时间戳 + md5 签名密钥 `8a1317a7468aa3ad86e997d08f3f31cb`；
  - 请求头 `X-Device-Id` 为 32 位 hex / UUID 时被接受，缺失返回 `40001`，16 位 hex 或非 hex 字符串返回 `40004`；
  - 新签名与请求头下成功完成：`guest/access` → `user/info` → `available_models_v2`（`main_chat` 返回 GLM-5.3 / GLM-5.3-Flash，effort 为 `"" / thinking / deep_thinking`）→ `/backend-api/assistant/stream`（非流式、流式、思考请求，init 帧增量与 finish 帧快照）→ `conversation/bulk_delete`（HTTP 200 `status: 0`）；
  - 过期/伪造刷新令牌请求被服务端以 `401 / 40102` 或 `400 / 40012` 拒绝，新版映射为 `signIn: "expired"`；访客 JWT 在本地即被识别拒绝；
  - 未登录网页会立即下发访客 `chatglm_refresh_token`（JWT `is_guest: true`），新版浏览器登录轮询会跳过它；
  - Agent 模型线上探测（访客账号）：`agent-glm-5.3` 请求 `/chatglm/agent-api/chat/stream`、`engine-glm-5.3` 请求 `/chatglm/mainchat-api/engine/stream`，均被服务端以 HTTP 200 `{"status":-1001,"message":"剩余积分不足..."}` 拒绝；插件映射为 HTTP 402 `insufficient_credits` + `x-magpie-sign-in: kept`，证明 Agent 端点与请求体结构在线可用，同时确认 Agent 任务需要真实账号积分。
  - Agent 模型真实账号验证（本机已登录的非会员账号，200 积分）：`agent-glm-5.3-flash`（`chat_agent`）非流式请求返回 `content: "好的"`、`finish_reason: "stop"`；`engine-glm-5.3-flash`（`engine_agent`）流式请求返回 `content: "好"`、`finish_reason: "stop"` 与 `[DONE]`；两次合计消耗约 3.4 积分。该账号的实时目录在三个场景中额外提供 `glm-5.4`，合并后本机 Magpie 显示 17 个模型（含 `agent-glm-5.4` / `agentmore-glm-5.4` / `engine-glm-5.4`）。
- **真实 Magpie 0.1.7042 隔离沙箱验证**（独立临时 `HOME`/XDG 目录 + 本地模拟清言服务 + 真实 Chrome，加载本地目录 `D:\Agent\插件\packages\zhipu`）：
  - `magpie plugin list` 识别 `zhipuai`（19 models）与 `zhipu-qingyan`（沙箱实测时内置目录为 4 个普通对话模型；加入 Agent 系列后当前版本默认 13 个，已由单元/集成测试与线上目录探测覆盖）；
  - `printf '1\n' | magpie plugin login zhipu-qingyan` 选择浏览器登录：插件打开真实 Chrome 到模拟登录页，页面先写入访客 Cookie 再写入真实 refresh_token Cookie；插件跳过访客、读取非访客 Cookie、调用刷新与 user/info、打印 `✓ signed in to 智谱清言（网页版 · 积分）`，临时浏览器窗口与 profile 自动关闭删除；
  - `magpie plugin list` 显示 `signed in as 沙箱用户`；`plugin-auth.json` 保存 `type: "oauth"`、`access`、`refresh`、`expires`、`accountId`、`uid`、`metadata.{source,uid,nickname,deviceId,plan:"VIP"}`；
  - `magpie quota zhipu-qingyan --json` 返回 `积分余额 256.5 积分`、`Token 额度 已用 20% · 剩余 80%`、`plan: "VIP"`、`user: "沙箱用户"`；
  - `magpie provider zhipu-qingyan` 列出当时默认的 `chat / glm-5.3-flash / glm-5.3 / deep` 与 `account 沙箱用户 VIP`；
  - `magpie provider test zhipu-qingyan chat` 通过网关完成对话（`✓ chat`），模拟服务端日志确认发出签名请求、调用会话删除；
  - 粘贴登录方式同样在沙箱内通过 `printf '2\n<refresh_token>\n' | magpie plugin login zhipu-qingyan` 验证。

## 已知限制

- 清言网页版是逆向协议，接口、签名、模型场景与风控策略随时可能变化；当前签名算法与 `available_models_v2` 的 `main_chat` 场景基于 2026-12-22 的线上前端脚本与实测，后续变化需同步更新 `src/qingyan/sign.mjs` 与 `src/qingyan/models.mjs`。
- 网页版没有原生 function calling，工具调用依赖提示词信封，复杂 Agent 任务成功率低于开放平台 API；`deep` 模式会自行联网规划，容易忽略本地工具协议。
- 网页版仅支持文本输入，图片/音视频附件会被替换为占位文字，不会上传。
- Agent 系列模型（`agent-*` / `agentmore-*` / `engine-*`）需要真实账号有清言网页版积分；访客/积分不足会返回 402 `insufficient_credits`。已用真实账号验证简单文本任务的 `chat_agent` 非流式与 `engine_agent` 流式回复，但未系统验证复杂多步任务、云端内置工具（搜索/生图/文件）、图片/文件产物与长任务交互；这些路径依赖当前前端协议与模拟 SSE 测试，线上若调整 Agent 帧/字段需同步更新 `src/qingyan/stream.mjs` 与 `src/qingyan/prompt.mjs`。
- 插件不支持桌面端本地 `work_agent`（`device_id` / `work_permission` / `pending_tool_results` 与 `window.electronAPI.work` 本机能力），也不传递 `mcp_list`（固定发送空数组）；Agent 云端内部工具调用不会暴露为 OpenAI `tool_calls`，只保留最终正文、思考、图片与文件链接。
- 不同账号/会员可用的 Agent 模型由账号的 `agent_model` / `agentmore` 场景决定，`engine-*` 系列复用 `agentmore` 场景并按 `engine_agent` 请求，是否与客户端在每个页面完全一致需随线上变化校准。
- 网页版同一账号通常只适合一路并发，插件设置 `maxConcurrency: 1`。
- 访客账号不能使用网页版积分；仅真实登录账号可用。浏览器登录依赖本机 Chromium 系浏览器与运行时 `WebSocket`（Node.js ≥ 22 / Bun）；缺失时可改用粘贴 Cookie。
- 积分、额度与会员字段来自清言 `user/info` 与开放平台控制台接口；开放平台余额/配额为控制台内部接口，字段变化时解析保持容错并返回 `signIn: "kept"` 的错误说明，不影响推理。
- WAF/辅助 Cookie 只保存在当前插件进程内存中，宿主重启后从后续响应或重新登录重新建立。
- 完整积分刷新、每日签到与开放平台余额未在本次验证中逐项用真实凭据执行（真实账号已验证模型目录、额度读取与 Agent 简单任务）；这些路径通过本地模拟上游、单元测试与隔离 Magpie 沙箱验证。

## 文件结构

```text
packages/zhipu/
├── index.mjs                  # 测试/文档入口：ZhipuPlugin、ZhipuQingyanPlugin、_internal、_qingyan
├── opencode.mjs               # Magpie / OpenCode 1.x 入口（只导出两个插件函数）
├── opencode2.mjs              # OpenCode 2.x 桥接（保持社区脚本原样）
├── package.json
├── README.md
├── docs/DEVELOPMENT.md        # 架构、模块、协议实测记录、错误矩阵与验证细节
├── LICENSE
├── src/
│   ├── common.mjs             # 通用工具：URL 校验、JWT 解码、脱敏、选项合并、响应工具
│   ├── index.mjs              # 汇总导出
│   ├── zhipu/
│   │   ├── constants.mjs      # 开放平台常量与 19 个模型规格
│   │   ├── models.mjs         # 模型配置与请求体映射（思考档位/结构化输出/采样）
│   │   ├── gateway.mjs        # URL 固定、请求头清理、错误分类与响应标记
│   │   ├── quota.mjs          # 账户余额与配额窗口解析、usage 读取
│   │   └── plugin.mjs         # ZhipuPlugin 工厂、API Key 登录与校验、hooks
│   └── qingyan/
│       ├── constants.mjs      # 端点、常量、内置模型
│       ├── sign.mjs           # 校验位时间戳、md5 签名、设备号、请求头
│       ├── cookies.mjs        # Cookie Jar、Cookie 域过滤与解析
│       ├── http.mjs           # 信封请求、错误分类与 QingyanError
│       ├── auth.mjs           # 凭证解析、刷新、user/info、模型接口、签到、额度映射
│       ├── browser.mjs        # 系统浏览器查找/启动/CDP Cookie 捕获/轮询清理
│       ├── models.mjs         # 内置目录、v2/v1 实时目录解析与合并
│       ├── prompt.mjs         # 对话转写、工具提示词与请求映射（普通/Agent 请求体）
│       ├── stream.mjs         # SSE 解析、工具信封、OpenAI 流式/非流式转换
│       ├── chat.mjs           # 上游调用、错误响应、会话清理、loader.sendChat
│       └── plugin.mjs         # ZhipuQingyanPlugin 工厂、登录方式、续期、usage、checkin、models
└── test/
    ├── helpers.mjs
    ├── zhipu.test.mjs
    ├── qingyan-core.test.mjs
    ├── qingyan-agent.test.mjs
    ├── qingyan-gateway.test.mjs
    ├── qingyan-auth.test.mjs
    └── integration.test.mjs
```

## 许可

MIT（见 [LICENSE](./LICENSE)）。`opencode2.mjs` 来自 `magpie-community/plugins` 的 OpenCode 2.x 兼容桥接代码，保留其原有 MIT 许可与版权。
