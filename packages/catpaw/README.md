# @magpie-community/opencode-catpaw-auth

[OpenCode](https://opencode.ai) / [magpie](https://usemagpie.ai) provider 插件：**妙手（CatPaw，美团 `ai.catpaw.meituan.com`）**——登录、模型清单、聊天转发、余额查询。

请求形态按妙手桌面客户端 2026-10-09 的真实抓包移植（默认文本路径为 `round → event(running) → turn(SSE)` 简化链路；开启 `nativeTools` 后原生工具路径见下文，可在同一 `conversationId` 上跨请求续接）：请求头、`permissionMode` 均为客户端原样取值，脱敏抓包存于 `testdata/captured-*.json`，测试逐键比对。

## 安装

```
magpie plugin add @magpie-community/opencode-catpaw-auth
magpie plugin login catpaw     # 选「网页登录」/「妙手桌面端登录态」/「手动粘贴 token」
```

## 能力

- **登录**：
  - `网页登录`：插件问 `login-config` 取官方登录页，浏览器完成登录后，插件按官方客户端同款 **poll-token 通道**每秒轮询 `?sid` 直接拿 token——服务端对服务端，无监听端口、不受浏览器私有网络检查（PNA）影响；再问一次 `current-user` 补 uid/昵称（失败不影响登录）。
  - `妙手桌面端登录态`：每次请求前实时读 `~/.meituan-catpaw/auth.json`（mtime 缓存 5 分钟内；重开妙手即自动刷新）。
  - `手动粘贴 token`：粘完问一次 `current-user` 补 uid/昵称（与网页登录同款，失败不影响登录，回退 token 哈希指纹，不留 token 本身的任何片段）——每个粘贴账号有独立身份，多个粘贴账号不会互相覆盖。
- **无续期接口**：token 过期后 401，网页登录重新发起一次即可；桌面端登录态则在妙手里重新登录（下一请求自动读新 token）。
- **聊天**：`round → event → turn` 三步会话机；上游 SSE 帧为累积式，插件做差分转 OpenAI delta（`content` + `reasoning_content`），流式与非流式都支持。
- **模型**：妙手桌面端的 9 个模型（longcat-2.0 / glm-5.3 系列 / deepseek-v4 系列 / minimax-m3 / kimi-k3 / auto），静态表打底，再按妙手桌面端的做法向网关取账号的模型清单（`POST /api/agent/maas/model-types`，缓存 5 分钟），官方新增的模型（如 LongCat 2.5）无需发版即出现；取不到清单时用静态表。不声明各模型的上下文/输出窗口（客户端未公布，不编造数字），每个模型都声明只收发文本（`modalities: { input: ["text"], output: ["text"] }`，客户端标了能看图的模型也一样，图片见下）——不声明时 magpie 会按 models.dev 以为 kimi-k3 等模型收图，把图片发给本插件。
- **工具与图片**：默认工具/聊天路径只收一段扁平文本 prompt，图片无法送达——带图片的请求以 **400 明确拒绝**。默认工具以 **JSON 协议适配**支持：工具定义注入系统指令，模型按 `{"tool_calls":[…]}` 严格 JSON 回复，插件解析回 OpenAI `tool_calls`。只有整条回复就是调用 JSON（裸对象或单个 fence 块）才算调用——散文里引用的示例不会误判；工具名大小写漂移或前后缀漂移（`read_file` → `read`）都会匹配回声明名，但两个声明名同等匹配时放弃（宁可不要也别调错）；未声明的工具名、缺必需参数的调用会被丢弃。两类已知失准也已兜住：模型偶尔**不走 JSON、直接发原生 `tool_use` 帧**（kimi-k3.1-pro 实测），插件同样收集成 `tool_calls`（原生优先，JSON 回复作后备；丢弃规则与 JSON 路径相同：未声明的工具名、不是 `tool_choice` 指定的工具、缺必需参数；先流出一句话再发原生调用时，调用照样交给 agent）；JSON 字符串值里夹了**字面换行/制表符**导致严格解析失败时，只对字符串字面量内的控制字符做转义后重试。流式：普通回复**边出边流**，仅 JSON 开头短暂扣留；`tool_choice=required`/指定工具时整条回复扣住（SSE 心跳保活），保证未拿到调用时能带上下文重试一次；`tool_choice=none` 保持原样透传。原生工具传输默认关闭，可显式启用，见「可选：原生工具调用传输」。
- **余额（usage）**：`GET https://catx.nocode.cn/api/gateway/credit/balance`，鉴权头是 **`X-Auth-Token: <accessToken>`**。
  - ⚠️ 这个接口与聊天网关**不是同一个鉴权头**：它只认 `X-Auth-Token`，把聊天用的 `Cookie: X-Passport-Token` 发到这里会稳定 401（body `code 4010`）。magpie 把 usage 的 401 当作「登录态失效」，所以鉴权头必须分开核对。
  - 读成功后**不带 `signIn` 字段**：magpie 以此把「已退出登录」的标记撤掉。
  - 「可用积分」窗口：上游只给余额（`availableCredits`），不给总额与累计用量，所以 `used` 恒为 0、不伪造。`userPlan.nextRefreshTime`（毫秒时间戳）作为窗口的 `resetsAt`，magpie 的 Smart 路由据此先用积分先刷新的账号（plugins#867）；该字段缺失或无法解析时窗口保持 `aside`，不参与排序。
- **无签到**：CatPaw 没有每日签到活动。

## 协议细节

- 请求头（客户端抓包原样）：`m-appkey: com.sankuai.mcopilot.cli`、`m-debug: true`、`User-Agent: axios/1.19.0`、`m-traceid`/`x-request-id`/`x-trace-id` 每请求随机、`x-agent-version: 1.2.0-beta.6`、`Cookie: X-Passport-Token=...`（聊天网关 `ai.catpaw.meituan.com`）；抓包里的 `m-host` 是客户端本机局域网 IP，插件不发这个头。
- 请求体：`source: CatX`、`mode: CATX_APP`（round 与 turn 同一份）、`permissionMode: "unsafeBypassPermissions"`、`toolVersion: 2.0.2`。2026-10-09 抓包里的 `CatPawCLI` / `CLI` 已被网关停用（返回 `code=400 msg=source 不存在或未启用: CatPawCLI`，plugins#605），0.1.1 起改回 `CatX` / `CATX_APP`，请求头不变。
- **注意**：上表是**聊天网关**的头；**余额接口**（`catx.nocode.cn`）改用 `X-Auth-Token`（见上）。
- turn SSE 总超时：15 分钟（带工具循环的长回答全程在推流，更短会把长回答掐断）。

## 可选：原生协议传输（nativeTools，默认关闭）

默认仍走上面的加固文本/JSON 工具适配器。希望直接使用 CatPaw 原生
`toolConfigs` + `tool_use` / `tool_result` 的客户端，可以显式开启插件选项：

```
magpie plugin options catpaw '{"nativeTools":true}'
```

- 开启后，`tool_choice` 为默认 `auto` 且带非空 `tools` 或用户图片的请求优先尝试官方原生结构化协议。
   单个工具定义 ≤8000 字符、≤256 个且工具定义 JSON ≤120 KB；`strict:true`、重复/非法工具名、
   空 system/developer、空 user、空字符串零参工具参数等不可原生无损表示的形状，由发送前预检
   无副作用回落到加固文本路径，不返回 502。
- **官方同款长期同会话续接**：新任务首次进入 native 时发
  `round → event → turn`，`turn` 带 `toolConfigs` / `availableTools`。若本轮返回工具调用，
  worker 的进程内会话表以返回的 `tool_call_id` 为键记住这个原生 conversation；下一 HTTP
  请求携带该 assistant `tool_calls` 和全部对应 `tool` 结果时，插件**复用同一 `conversationId`
  且只发一次 `/turn`**（带原生 `tool_result` 块，按原调用顺序排列，不重发 `/round`、`event`
  或完整历史，也不补 synthetic user 提示）。多个并行调用乱序返回也会重排到原生调用顺序。
  正常无调用的最终回答后保留 completed 状态：下一 HTTP 请求若携带
  `先前完整消息历史 + 该 assistant 最终文本 + 一条或多条新 user 消息`，并以同一 token/model/
  工具清单请求，则**再次复用同一 `conversationId`**：一条新 user 消息只发一次 `/turn`
  （message.type=user）；多条则作为同一会话的一次排队批次发出
  （`event completed → 增量 /round（只含这些 user 消息）→ event running → /turn`）。
  不重发 round/event/旧历史。匹配使用先前客户端历史的 SHA-256 和最终文本；历史被编辑、缺失、
  变化或任何错误都不猜，直接回落新 round（带 `x-magpie-session` 的网关会话例外，见下）。
  工具续接再次返回调用会反复重新挂起。
  特例（官方 queued-message 语义）：当等待工具结果的会话在同一个客户端请求里收到
  `tool 结果… + 紧随的一条或多条 user 消息` 时，不再回落全量大 round。插件先向**同一
  conversationId** 发 `event data.status=completed` 结束等待工具结果的旧轮，再发一次
  **增量** `/round`（`messages` 只含该 `tool` 结果消息和排队 user 消息，按原顺序），随后
  `event status=running` 与 `/turn`（`message.type=user` 为最后一条排队消息）。该顺序取自
  官方 CLI：缺少 `completed` 事件时，妙手服务端会以“会话正在执行中，无法创建新轮次”拒绝
  `/round`；2026-12-21 真实上游隔离探针已验证整条链路 HTTP200 且 conversationId 不变。
- **网关会话身份（official stateful thread）**：网关把本请求的会话键以 `x-magpie-session` 头转发给插件；
  客户端（`x-session-id`）给出稳定会话 id 后，插件把它当作官方客户端那样的线程身份：
  同一 session 的 `conversationId` 不因模型切换（`modelType`）或工具目录变化被丢弃，而是采纳新值继续；
  一条最终回答之后追加的**多条 user 消息**（真实提示 + goal round / system reminder 注入）作为同一会话的
  一次排队批次发出（`event completed → 增量 /round（只含这些 user 消息）→ event running → /turn`），
  不重发历史。若同一 session 的历史前缀被改写（客户端本地压缩/跨 provider 的一步），普通指纹认领失败后
  仍有 `claimBySessionCatchup`：把尾部这批 user 消息直接送到已绑定的同一会话，像官方客户端一样继续。
  没有该头的请求维持原来的严格指纹规则（模型/工具/前缀哈希全等）。
- 会话表默认保存在当前 worker 内存并持久化到数据目录，默认 **TTL 24 小时**、最多 **128 个会话** / 512 个待续接调用 id；
  另保留有界 **7天/512条轻量恢复档案**（只含conversationId、token指纹、模型/工具hash、档位和最后结果摘要，不含token/工具schema）。
   正常活动状态因TTL或容量被淘汰后，若客户端历史仍能匹配档案，会调用官方
  `GET /api/agent/conversation/resume-data?conversationId=…`；只有官方返回的 `lastAssistantMessage`
  的最终文本或 toolCalls 与该档案及客户端重放严格一致，才重建 `NativeConversation` 并在原
  conversationId 上继续 `/turn`，不会新建大round。官方拒绝/404/内容不符时丢弃候选并走普通规则或450KB兜底。
  绑定 token SHA-256 指纹、`modelType` 和**完整工具定义 JSON 的 SHA-256**（不只比名称）；工具续接
  还要求历史 assistant 重放的每个调用 `name`/`arguments` 与该会话 pending 调用语义一致
  （arguments 解析为 JSON 后深度比较，允许客户端规范化空白/键顺序；语义不同仍拒绝），
  否则不续接，避免用旧 toolConfigs/另一组参数继续。工具续接同步原子领取；completed 新用户
  匹配需要先算历史 SHA-256，异步等待后会再次确认 session 仍在表、仍 completed 且 token/phase
  未变才消费，因此同一新任务的并发 HTTP 请求恰有一个续接，其余安全新 round。匹配不消费之前
  先验证全部结果、调用表、尾随角色及完整历史 hash 与最终文本。未带网关会话身份的请求在 worker
  重启、账户/模型/工具变更、部分结果、历史变化、TTL 过期或任何错误后安全退回“全新 native round +
  完整历史”的无状态路径，不会串号或重复执行（带 `x-magpie-session` 的会话可采纳 model/tool 变化并做
  catch-up，见上节）；档位变更会就地采纳。续接失败（如 429）丢弃该会话，客户端重试安全开新轮。
- **官方同款上下文档位**：`nativeContextLength` 支持 `"200K"`、
  `"500K"`、`"1M"`（别名 `200KB/500KB/1MB`，或标准数值字符串 `204800/512000/1024000`），
  未设置/`"default"` 时省略该字段并保持服务端历史默认行为。显式插件选项优先；否则读取
  环境变量 `CATPAW_NATIVE_CONTEXT_LENGTH`。
  有效值会在 native `round`、所有工具/新用户续接 `turn` 及 `summary_stream` 上原样带
  `requestContext.modelParams.declarativeParams.context`，并写入持久化会话状态；
  运行中改变档位不会丢弃健康的续接：同一 `conversationId` 继续用，旧 `contextInfo` 失效、由服务端在新回合回传新预算（与官方单会话跨菜单档位一致）。非法值启动时明确报错，不静默退回最小档。真实隔离探针：
  未带该字段 -> 服务端 `contextWindowTokens=204800`, `compactThresholdTokens=171800`；
  带 `"512000"` -> 返回 `512000 / 479000 / maxTokens492000`；带 `"1024000"`（官方1M档）
  -> 返回 `1024000 / 991000 / maxTokens1004000`。插件不写死压缩阈值，仍只用每次服务端
  回传的 `contextInfo` 动态算阈值；450KB字节保护仍独立存在，防止HTTP请求体/超时限制。
- **可选的进程重启续接**：插件有 `directory` 数据目录时，把已结算的空闲状态
  （`awaiting_tools` 或 `complete`）原子写入 `<directory>/.catpaw-native-sessions.json`
  （同目录临时文件+rename，POSIX 0600）。记录含原生 conversationId、modelType、提示/工具元数据、
  待续接调用id、已完成匹配所需历史SHA-256与最终文本、token SHA-256 指纹；**不写原始 token，
  不保存正在流式传输的状态**。新 worker/插件实例启动后自动校验并恢复；损坏、版本不符、字段
  不完整或过期的项忽略，读写失败只退回内存表/无状态新 round，不影响请求。没有 `directory`
  或权限不足时不启用持久化。可显式 `persistNativeSessions:false` 或环境变量
  `CATPAW_PERSIST_NATIVE_SESSIONS=0` 关闭落盘。**磁盘状态是单 writer 租约**：启用时先写完整
  JSON 到私有临时文件，再以 no-clobber 硬链接原子发布
  `<directory>/.catpaw-native-sessions.lock`（记录 pid/随机 token，0600）；不会露出半写锁。
  另一存活进程已持锁时，本 worker 自动退回纯内存表，不读不写共享状态；同进程第二个持久化
  所有者同样被拒绝。进程正常退出释放并删除自己的 token 对应锁；发现已死 PID 的陈旧锁会在
  exclusive `mkdir` reclaim guard 内重读确认后才删除/接管，避免两个回收者互相 unlink 新锁；
  5秒内损坏锁不抢、更旧 corrupt lock 可恢复。**reclaim guard 绝不按年龄抢占**：它只在同步
  极短临界区持有；若进程恰好崩在其中，后续 worker 保守地只走内存，需人工确认无活 owner 后
  删除 `<directory>/.catpaw-native-sessions.reclaim.d` 才能恢复落盘。
  这防止多 worker 重复领取或旧快照回写复活；它仍是本机文件租约，不是分布式CAS，横向扩容
  多主机/共享文件系统应显式关闭落盘或换共享状态服务。`closeNativeSessions()` 可显式禁写并释放
  该实例租约（正常退出也会自动处理）。
- **原生优先的长历史预算**：纯文本长会话不再因超过旧 700 KB 就退回扁平 prompt。构建实际
  native round/turn 时按完整任务组从最旧开始省略（tool_use 与对应 tool_result 永不拆开），
  默认压到 ≤450 KB 稳态目标（`CATPAW_NATIVE_HISTORY_BUDGET` 可调，最高 1 MB 硬上限）；
  保留最近任务与全部保留组内文，并在首条保留 user 中明确写入
  `[Earlier conversation history omitted …]`。按序列化大小随组数单调下降，二分搜索需省略的最旧
  完整组前缀（O(log n) 次真实 dry 序列化，不再每丢一组重序列化整段历史），再一次性加
  omission marker。单组本身超硬预算则预检失败回落文本。
- **官方 `contextInfo` token 阈值保护**：解析每个 native turn 最终 SSE 帧的
  `contextInfo`，校验整数/比例字段并保留 `contextWindowTokens/maxOutputTokens/maxTokens/
  compactThresholdTokens/totalUsageTokens/compactRatio`。按官方同款公式计算阈值：现代模式
  `window - min(maxOutput,20000) - 13000`，legacy `maxTokens - 13000`，仅在前两者缺失时使用
    服务端显式 `compactThresholdTokens`；当 `totalUsageTokens >= threshold` 时，在继续 pending
    工具结果或 completed 新用户任务之前，先向**同一活会话**发官方 `action:"summary_stream"`：
    带同 conversationId/source/modelType/mode/toolVersion/toolConfigs/权限等，不带重复历史或
    transcriptPath；解析 SSE 的累计 `type:user` 摘要快照、最终 finished user 摘要、
    `retainedMessageIds`（真实“等待工具结果”时数组可含 null 空洞，按官方 schema 过滤，只保留
    非空字符串）、最终 `contextInfo`，必须干净 `[DONE]`。成功后更新会话预算并继续原来的
    工具/新用户 `/turn`，不丢失请求；同时把官方压缩后的 transcript 基线记入会话状态（摘要正文 + 压缩前历史指纹/长度，随会话行与恢复档案持久化），此后任何“放弃续接、需要全量 round”的回落都会重放 `[summary, ...压缩点之后的消息]`，而不是把服务端已折叠的旧历史重新上传再按字节裁剪；摘要失败/格式不完整时与官方一致，继续使用同一 `conversationId` 的下一回合，不丢弃会话、不重放历史。
    按任务组字节预算裁剪旧历史的保守回落只保留给从未压缩过的新会话。若调用方 signal 已取消（摘要途中客户端断开），不把取消当摘要失败，
    不额外启动回落 round。阈值决策只使用服务端真实 usage，不用自估 tokenizer 伪造。
- **原生视觉**：`nativeTools:true` 同时启用官方 `image_url → imageUrl{url,detail}` 结构化图片
  （默认可用，`nativeImages:false` 可单独关闭）。支持内联 PNG/JPEG/WebP data URL 与合规 HTTPS；
  图片只在 user 消息，**压缩前源 URL ≤32 MiB**（整个原始 messages JSON 仍 ≤32 MiB），校验字符集/detail/角色。模型仅对官方列表 `supportImage:true`
  的模型声明 image modality。视觉历史保留已验证的 1 MB 原生预算：超限时按时间省略最旧图片并
  写中性占位，始终保留最新图片与全部文字/工具记录；最新单图都放不下则明确拒绝。
- **官方同款内联图片压缩阶梯**（Bun `Bun.Image`）：维度阶梯 `2000/1600/1280/1024/800/640`
  × JPEG 质量 `85/75/65/50/35/25`。直接调用 codec 的默认仍是官方 target `1,048,576 B` / hard
  `3,145,728 B`（为将来 S3 上传路径保留）；**插件内联发送路径**没有 S3，为把 base64 加其它请求
  内容放进 1 MB 原生 body，采用解码目标/硬上限 `640 KiB`（`INLINE_IMAGE_TARGET_BYTES`）：
  原始 ≤640 KiB 且宽高 ≤2000 才 byte-for-byte 原样，其余逐级缩放的 JPEG 必须 ≤640 KiB，
    不能达标则明确失败，不再接受可能撑爆 body 的 3 MB fallback。640 KiB 压缩图若叠加很长
    system/tools/正文仍会超 body，新 round 的 `prepareNativeRoundInput` 会先 dry-build 真实
    payload，若报“仅最新图仍超预算”，依次用 512/384/256/128/64 KiB 更低目标重压并再验证，
    只有 roundBody 实测 ≤1,000,000B 才发送；仍不能 fit 才明确预检失败回落。大源 PNG（甚至旧 8 MiB URL
  上限以上、仍 ≤32 MiB）先由 codec 解压再缩到内联预算；超出新源上限仍拒绝。输入为 data URL
   时压缩在插件内完成；同图在后续轮次命中进程内 48 项 LRU，不重复转码；缓存键仅为 URL 的
  SHA-256 摘要，绝不长期保留多 MB 原始 data URL。远端 HTTPS URL 不下载/不转码；
  无 `Bun.Image` 的运行环境保持原行为（不因无法压缩而使图片不可用）。
- 流式调用会先等 `round` / `event`（新会话）被接受且最终 `turn` 返回 HTTP 200 响应头，
  之后才提交 HTTP 200 SSE；续接只等该 `/turn`。401 登录失效、402 余额不足、429 限流及其
  `Retry-After` 等错误保持与默认路径相同的分类。响应已开始后的协议/读取错误只能以 SSE
  error chunk 报出。
- **原生流下游取消**：客户端取消失去 SSE consumer 时，底层 `ReadableStream.cancel` 会立即
  `state.cancel()`、`store.discard()` 并 abort 本请求上游 signal；读循环因 abort 失败而不会
  settle/arm pending 或 completed 状态，也不再消耗上游生成。摘要途中调用方 abort 同样先
  discard 已领取状态再传播取消，不会残留到 TTL。
- `tool_use` 的 `toolParams` 在流式快照中可能只是 JSON 前缀；只向客户端转发增量，
  累计的 reasoning/正文/参数必须只增长不能改写；结束快照必须完整、消息必须 finished、
  SSE 必须带 `[DONE]` 且正常 EOF，否则明确报错。
- 原生传输不自动重试或重放已经提交的 turn，避免重复执行工具；错误会返回给调用方。
- **工具调用与正文**：native 缓冲响应在带调用时保留模型在调用旁输出的正文（空白 trimmed），
  流式响应实时转发正文增量；无调用的最终回答照常输出全部正文，reasoning 与工具参数始终增量。
  原生传输不自动重试或重放已提交的 turn，避免重复执行工具；错误返回给调用方。
- 原生传输依赖上游模型实际支持；目前真机只验证了 `longcat-2.5`（工具与视觉）等已测模型，
  其他模型启用前应独立验证。非 `auto` 的强制工具选择仍走文本路径。图片在 native 关闭或预检
  不可用时明确 400，绝不从文本路径偷发或静默丢弃。

## 环境变量（运行 / 测试 / 镜像用）

| 变量 | 默认 |
|---|---|
| `CATPAW_AUTH_PATH` | `~/.meituan-catpaw/auth.json`（妙手桌面端登录态） |
| `CATPAW_BALANCE_URL` | `https://catx.nocode.cn/api/gateway/credit/balance`（余额接口，测试用） |
| `CATPAW_PASSPORT_BASE` | `https://catx.nocode.cn`（网页登录的 passport 域，测试用） |
| `CATPAW_UPSTREAM_BODY_BUDGET` | `1000000`（单次 round/turn JSON 的 UTF-8 字节预算；超过时仅压缩发给上游的历史视图，完整会话仍留在客户端） |
| `CATPAW_NATIVE_CONTEXT_LENGTH` | 未设置（`200K`/`500K`/`1M` 或其别名，映射官方 requestContext 档位） |
| `CATPAW_PERSIST_NATIVE_SESSIONS` | 未设置（`0/false/off/no` 关闭磁盘持久化，只使用内存会话表） |
| `CATPAW_NATIVE_HISTORY_BUDGET` | `450000`（纯文本 native round/turn 稳态目标；硬预算仍为 1 MB；实测605KB新round两次上游504，450KB回放成功） |
| `CATPAW_NATIVE_AUDIT_LOG` | 未设置（显式 opt-in 的诊断：指向一个文件路径时，才把 >300KB 的 native round/turn 实际字节数一行一条追加到该文件；默认不写审计文件。会话持久化的 `.catpaw-native-sessions.json/.lock` 不受影响） |

## 测试

```
bun test packages/catpaw
```

测试打到本地假上游（`fake.mjs`），不触网、不使用真实 token。

## 许可

MIT。
