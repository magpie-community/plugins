# magpie-plugin-today-auth · Today AI

把 **Today AI**（[todayai.cn](https://todayai.cn)）接进 magpie：用你自己账号的套餐跑
Claude Code、Codex、OpenCode 这些 agent，模型、对话、额度都走 magpie 同一套。

协议细节来自官方 macOS 客户端 `today-macos-arm64.dmg`（Today 1.24.0）与 `todayai.cn`
的前端构建产物；每个端点、每个字段的出处都写在对应 `src/*.mjs` 顶部注释里。

> **这是 fork：[Cheyenne-xu/magpie-plugin-today-auth](https://github.com/Cheyenne-xu/magpie-plugin-today-auth)**
>
> 基于上游 [Souitou-iop/magpie-plugin-today-auth](https://github.com/Souitou-iop/magpie-plugin-today-auth) v0.1.6，差异：
> **新增设备工具调用（device tools / function calling）**、请求路径拆分与测试补充。
> 上游没有的协议细节都标注了「实测」，见 [设备工具调用](#设备工具调用device-tools)。

---

## 它做了什么

Today 不是裸模型 API。它没有 `/chat/completions`，有的是一条 **canonical 消息协议**：

```
POST /v1/messages                    追加一条用户消息（body.parts[]）
WS   wss://api.todayai.cn/ws         服务端把整条助手消息的快照推回来
GET  /v1/conversations/messages      断线后按 ?conversationId&after= 补齐（轮询兜底）
```

插件把这条协议翻译成 OpenAI Chat Completions，剩下的交给 magpie：

| magpie 侧 | Today 侧 |
| --- | --- |
| `POST {base}/chat/completions` | `POST /v1/messages`，之后读 WS / 轮询 |
| `messages[]` | 取**最后一条 user** 当输入，截断到 1 MiB 以内 |
| 流式 SSE `chat.completion.chunk` | `event.push` 快照 → 算出文本增量 |
| `model` | 账号级档位（`PUT /v1/pricing/model-option`） |
| 额度卡片 | `GET /v1/pricing/status` 的 `usage.progress` + `usage.breakdown.items[]` |

---

## 装

```sh
magpie plugin add github:Cheyenne-xu/magpie-plugin-today-auth   # 本 fork（含设备工具调用）
# 或上游原版：magpie plugin add github:Souitou-iop/magpie-plugin-today-auth
```

⚠ **npm 上还没有这个包**：`magpie plugin add magpie-plugin-today-auth` 会得到
`GET https://registry.npmjs.org/magpie-plugin-today-auth - 404`，装上面的 GitHub 地址。
仓库带了 `magpie-plugin` 话题，magpie 插件页的发现列表里也能直接装。
本地目录开发时：

```sh
magpie plugin add /path/to/magpie-plugin-today-auth
```

装完 `magpie plugin list` 应看到：

```
github:Cheyenne-xu/magpie-plugin-today-auth  on
  today (Today AI, 1 models)  not signed in · magpie plugin login today
```

> 本地目录装的插件，`magpie plugin on/off` 认的是**路径**，不是 `today`：
> `magpie plugin on /path/to/magpie-plugin-today-auth`。改完代码用这对命令重载。

### 装完之后，Today 在哪里

**没登录之前，供应商页的列表里没有 Today 的卡片** —— magpie 把还没登录的插件供应商
放在**「来自插件」**区（`magpie plugin list` 里能看到它，GUI 里也不缺）：

1. 供应商页找 **来自插件** 区（还没加过任何供应商时它就在首页；已有时在 **添加供应商** 的列表里）；
2. 点 **Today AI**，选登录方式 —— 手机验证码，或粘贴浏览器里的
   `better-auth.session_token` Cookie（能自动续期，推荐）；
3. 登录成功后，Today AI 的卡片出现在供应商列表，显示账号名与模型数。

命令行一条也行：`magpie plugin login today`。

---

## 登录

```
magpie plugin login today
  1. Today 手机号验证码登录
  2. 粘贴 Today 的 Cookie 或 Bearer
```

两种方式都**不跳浏览器**（`authorize()` 返回的 `url` 是空的，magpie 只在非空时才开页面）。

**① 手机号验证码**：填大陆手机号（自动补 `+86`），插件发码，再在 magpie 的输入框里填收到的验证码：

```http
POST https://auth.todayai.cn/api/auth/phone-number/send-otp   {"phoneNumber":"+861…"}
POST https://auth.todayai.cn/api/auth/phone-number/verify     {"phoneNumber":"+861…","code":"123456"}
```

⚠ 校验字段是 **`code`**，不是 `otp` —— 写成 `otp` 只会得到
`VALIDATION_ERROR: [body.code] Invalid input`，而 magpie 那边显示的是「授权失败」。
`npm run probe` 里有一条语义探针专门盯这件事。

**② 粘贴 Cookie**：登录 todayai.cn 后从开发者工具复制
`better-auth.session_token=…` 那一行。cookie 方式能自动续期 —— 账号记录里 `refresh`
存的就是这份 cookie，插件拿它打 `POST /api/token` 换新的 1 小时 Bearer。

也可以粘 `POST /api/token` 拿到的 JWT，但它只活 1 小时、不会自动续 —— 长期使用走 Cookie 方式。

---

## 模型：按账号现拉，不写死

Today 的「档位」是**账号级**设置，服务端替你挑具体模型。不同账号 / 套餐下发的 id 不一样，
所以目录一律从 `GET /v1/pricing/status` 的 `modelOptions` 现读：

| 账号（实测） | 下发的 optionId | magpie 里的模型 |
| --- | --- | --- |
| Pro（2026-11） | `model.deepseek-v4.1-flash`(1×)、`model.minimax-m31-flash`(1×)、`model.glm-5.3`(4×) | `today/deepseek-v4.1-flash`、`today/minimax-m31-flash`、`today/glm-5.3` |
| web 构建的 mock | `mode.fast`、`mode.balanced`、`mode.power` | `today/fast`、`today/balanced`、`today/power` |

magpie 的模型 id = optionId 去掉分组前缀（`mode.` / `model.`）；显示名带「消耗倍数」。
未登录时只有一个兜底模型 `today`（走账号当前档位）—— 账号名下有哪些档位，只有登录后才知道。

选中某个模型后，插件在**发消息前** `PUT /v1/pricing/model-option` 切到那个档位，同一档位只打一次。
档位是账号级开关，所以 `maxConcurrency` 是 2 —— 同时跑两个不同档位的请求会互相踩。
切档失败（例如给了这个账号没有的 optionId，服务端回 403 `auth.forbidden`）**只记一条警告，
不影响这一轮对话**。

---

## 额度卡片

`GET /v1/pricing/status` → magpie 的 `usage`：

```
用量        26%（剩余 74%，2026-11-24 03:03 重置）   ← 参与路由
复杂任务    11% · 定时任务 0% · 每日简报 10%         ← aside，只展示
记忆更新     4% · 云电脑 1%
```

- 主窗口用 `usage.progress`（**已用**百分比）与 `usage.resetAt`，它是路由依据；
- `usage.breakdown.items[]` 是同一份额度的拆分，一律 `aside: true`。让它们参与路由会把同一个号算两遍，
  额度一刷就整个号被摘掉；
- `usage.freeServices` 不画（日常对话、简单任务本来不计费）；
- 套餐到期用 `entitlementEndsAt`（不是 `currentPeriodEndAt`，那只是本期账单周期）。

---

## 会话隔离与插件选项

默认**一个 magpie session 一条 Today 会话**（不是全账号共用主会话）：

```
POST /v1/messages { clientMessageId, body:{parts}, target:{type:"new_task",surface:"task_panel"} }
  → 202 { canonicalMessage:{ conversationId, taskId } }      ← 第一次用它时现建
POST /v1/messages { isMainChat:false, conversationId, taskId, clientMessageId, body }  ← 之后的轮次
```

session id 由插件自己的 `chat.headers` 钩子以 `x-today-session` 头带进请求，插件按
`账号 + session` 记住 conversationId。实测：同一 session 第二轮能答出第一轮让它记住的东西，
另一个 session 互不影响。

代价：每个 session 会在 Today 的 Tasks 里留下一条任务记录。不想留就关掉：

```sh
magpie plugin options today '{"isolation":"main"}'
```

| 选项 | 默认 | 作用 |
| --- | --- | --- |
| `isolation` | `"task"` | `"task"` = 每 session 一条任务会话；`"main"` = 全账号共用主会话 |
| `attachments` | `true` | `false` 时忽略请求里的图片 |
| `contextWindow` | `200000` | 告诉 agent 的上下文窗口（没有权威来源，只能给保守值） |

## 设备工具调用（device tools）

fork 新增：agent 请求里带 `tools` 时，插件会让 Today 服务端把工具调用**派回插件**，插件转成 OpenAI 的
`tool_calls` 交给 agent；agent 执行完再把结果交回**同一条** Today run。

协议（取自官方桌面端 1.24.0 构建产物，逐条实测）：

1. `POST /registry/devices` 注册一台 **connector 类型**设备：
   `clientType ∈ {linux-connector, macos-connector, windows-connector}`、`platform=linux`。
   普通 `web-dashboard` 设备即使上报了工具目录，服务端**永远不派** `invocation.request`。
2. **先 `device.hello` 握手，再** `PUT /registry/devices/{deviceId}/tools`。
   先 PUT 后 hello，服务端不认这份目录（实测）。
   目录格式：
   ```json
   {"tools":[{"capabilityId":"get_weather","description":"…","enabled":true,
              "executorType":"device_node","inputSchema":{…},"riskLevel":"low","version":"1.0.0"}],
    "connectorSnapshot":{"connectors":[{"connectorId":"get_weather","granted":true}],"timestamp":"…"}}
   ```
3. 服务端在 WS 上下发 `invocation.request {invocationId, capabilityId, args, timeoutMs}`。
4. 设备回 `invocation.ack {invocationId}`，并回执
   `client.received {originId, originSeq, originType:"invocation.request"}`。
   **`originId` 缺了**服务端会报 `Invalid input: expected string, received undefined`。
5. agent 回传工具结果后，设备发
   `invocation.result {invocationId, success:true, data:"<字符串>"}`。
   **字段名是 `data` 且必须是字符串**（传对象会被拒）；之后同一条 run 继续生成。

限制：

- 一条 run 同一时间只挂一个待回传的工具调用 —— 并行工具会退化成串行。
- 带 `tools` 的请求会落到该账号独立的 Today 任务会话；主聊不派设备工具。
- connector 设备 id 落盘在数据目录 `connector-device.json`（按 token 哈希分账号），避免每次重启造新设备。
- magpie 不转发 `x-today-session` 头：没有它时，带工具的请求按账号兜底成一条任务会话。

## 已知边界

- **工具调用：走设备（connector）通道，已实现。** agent 请求里带 `tools` 时，插件会：
  ① 注册一台 `linux-connector` 设备（每账号一台，落盘在数据目录 `connector-device.json` 复用）；
  ② **在 `device.hello` 之后**用 `PUT /registry/devices/{id}/tools` 上报工具目录
     （顺序很关键：先 PUT 再 hello 服务端不认，实测）；
  ③ 收到 `invocation.request` 后回 `invocation.ack` + `client.received`（必须带 `originId`），
     把调用交回 agent；agent 回传结果后按 `tool_call_id` 找到挂起的 run，用
     `invocation.result {success, data}` 交回去，同一条 run 继续。
  限制：`data` 必须是字符串；一条 run 同一时间只能挂一个待回传的工具调用；
  带 `tools` 的请求会落到该账号独立的 Today 任务会话（主聊不派设备工具）。
  普通 web 类型（`web-dashboard`）设备拿不到 invocation —— 必须是 connector 类型。
- **图片支持，其它附件没做。** `image_url`（data URL 或 http(s)）会先 `POST /v1/files`
  上传，再把 `fileRef` 拼进 `parts[].uploadedFile` —— 拼的时候必须带
  `url / storagePath / downloadUrl / fileRef`，缺一个就是 `400 Invalid request`。
  上限：每次最多 4 张、单张 20 MB、只认 `image/*`；PDF、语音、音频没接。
- **上下文按 1 MiB 截断（按转义字节算）。** Today 单条 canonical 消息上限 1 MiB（schema
  写死，实测 950KB 正文整条读完、1000KB 起 400），插件取最后一条 user 消息，超过
  100 万转义字节留头 60% + 尾 40%，切分落在完整码点上。换行、引号这些转义膨胀都算在
  预算里（`escapedBytes`），所以怎么都不会撞到服务端的 400。1 MiB ≈ 英文 25 万 token、
  中文 21 万 token —— 声明的 200K 窗口是够用的，**1M 到不了：那是单条消息协议的上限**，
  不是模型的。
- **token 数是估的。** 消息、`/v1/config`、history 里都没有 usage / token 字段（查过），
  只有 `pricing` 的 1% 粒度进度；SSE 末尾的 `usage` 按字符估（中文 1.6 字符/token，
  英文 4 字符/token）。真实额度看卡片。
- **context 窗口没有权威值。** 服务端不下发，默认 200K，可用 `contextWindow` 选项改。

## 验证到哪一步

| 判据 | 证据 |
| --- | --- |
| 协议形状 | 从 `app.asar` 与 `todayai.cn/_next` chunks 提取，端点与字段记在 `src/*.mjs` 顶部注释 |
| 请求头 | `X-App-Version / X-Client-Capabilities / X-Client-Platform / X-Device-Id / Accept-Language / X-Timezone` |
| 鉴权链 | `POST /api/token {audience:"https://api.todayai.cn",expiresIn:3600}` → JWT；web 与 auth 两个域都实测存在（未登录 401） |
| 登录端点 | `phone-number/send-otp` / `verify` 实测可用；`sign-in/email` 在本区域 403 关闭 |
| 验证码字段名 | 活体探针：`{phoneNumber,code}` → `OTP not found.`；`{phoneNumber,otp}` → `VALIDATION_ERROR` |
| 设备注册 | 不注册就握手 → `{"type":"error","message":"Device not found or inactive"}` + 4003 |
| 端到端（假服务端） | `npm test` 57 条：含最小 WebSocket 实现、设备注册、真实事件形状；WS 出字、轮询兜底、档位、401、额度、目录、单帧 error 不断流 |
| 上下文深度（真账号，2026-11-28 捞针） | 直连：200/500/800/900/950KB 正文的开头/中间/结尾三个针语全中（≈50k–237k token，13–14s）；1000KB 起 `400 Invalid request`。经插件 600KB（老版中间被截，修复后全中） |
| 真账号直连插件 | `provider.models` 读到 3 档；`loader.fetch` 出字（`pong`，4.3s，WS 直连）；`auth.usage` 读到 Pro / 用量 26% / 五条拆分 |
| 真账号过 magpie 网关 | `POST /v1/chat/completions` 两个档位都回 `pong`；`/v1/magpie/quotas` 里 `today` 卡片是 plan Pro、用量 26% + 五条拆分 |
| 会话隔离 | 同一 session 第二轮答出「第一轮让它记住的那个词」，另一 session 互不影响；两轮分别落在两条 Today 任务会话里 |
| 图片 | 1×1 的 PNG 经上传后，Today 回「浅粉色（鲑鱼粉）」—— 说明附件真的到了模型那侧 |

---

## 开发

```sh
npm test               # 单元 + 契约 + 端到端，全部离线（假服务端，见 tests/mock-today.mjs）
npm run probe          # 对真 API 探端点与验证码字段名（不需要账号）
node ../magpie-plugin-scaffold/scripts/check.mjs .   # 社区合规检查
```

基址可用环境变量顶掉（测试与网关调试）：`TODAY_API_BASE`、`TODAY_WEB_BASE`、`TODAY_AUTH_BASE`。

```
index.mjs          插件入口：config / auth（登录 + 续期 + loader）/ usage / models / chat.headers
src/constants.mjs  端点、请求头常量、超时
src/identity.mjs   provider id、显示名、图标（data URI，唯一来源）
src/http.mjs       API 客户端：token 交换、设备注册、发消息、历史、票、套餐
src/auth.mjs       凭据分类与校验、token 缓存、设备注册
src/catalog.mjs    按账号的档位目录（optionId ↔ magpie 模型 id）
src/stream.mjs     WebSocket（hello / 心跳 / ack）+ 轮询兜底 → 文本增量
src/chat.mjs       OpenAI Chat Completions ↔ Today canonical
src/usage.mjs      pricing/status → magpie 的 usage windows
src/pure.mjs       纯函数（文本提取、增量、截断、Cookie、SSE 帧、token 估算）
tests/             假 Today 服务端 + 契约 / 端到端 / 错误码 / 纯函数 / 活体探针
```

图标：`assets/icon.png` 是 `Today.app/Contents/Resources/icon.png`（1024×1024，取自 dmg）；
256px 版本以 data URI 同时用于 `auth.icon` 与 `magpie.icon`。

## 许可

MIT。