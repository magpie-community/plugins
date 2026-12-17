# 商汤小浣熊（Raccoon）Magpie 插件

本插件把 **商汤小浣熊（Raccoon，xiaohuanxiong.com）** 接入 Magpie / OpenCode，提供登录与续期、动态模型与思考档位、OpenAI 兼容聊天转发、30 天积分看板与每日真实账单/签到统计、每日积分自动或手动领取（含验证码二次挑战、隐藏滑块恢复与有头手动签到）、双端首登奖励、按账号独立 Cliproxy 出口（含认证 SOCKS5 本机中继）、原子化状态持久化、WAF 容错以及完整的反限流与流式保护。

---

## 一、登录与账号

### 1. 多种登录方式

1. **浏览器 OAuth 授权登录（推荐）**
   - 打开商汤小浣熊官方授权页，使用浏览器完成登录与授权。
   - 使用 `desktop_callback=loopback` 回环回调，随机 64 位十六进制 `state` 校验，默认只监听 `127.0.0.1` 的本机回调端口。
   - 确认授权后自动返回 Magpie，无需安装官方桌面客户端，也无需输入短信验证码或手工复制网页地址。
   - 回调成功页只在授权码兑换成功后才显示成功，不包含授权码、Token 或 Refresh Token，并禁用缓存。
   - 非法 `state`、重复参数、错误路径/方法、缺少授权码等无效回调不会消费待完成登录。
   - 授权被拒、兑换失败或默认十分钟超时会关闭本地回调监听。
   - 如果浏览器与本机回环不通，还可以使用独立的手动回调方式。

2. **手动回调链接 / Token 备用入口**
   - 粘贴完整的 `office-raccoon://auth/callback?code=...` 回调链接，由插件完成授权码兑换。
   - 也可以直接粘贴 `access_token`，或包含 `access_token` / `refresh_token` 的 JSON。
   - 普通授权网页地址或单独授权码不能替代完整回调链接。

3. **只读复用本机商汤小浣熊桌面客户端登录态**
   - 从客户端自己的 `auth.json` 读取当前登录 Token；插件只读取，不写入、不消费桌面端的 Refresh Token。
   - 新版客户端路径：`%USERPROFILE%\.office-raccoon\agent\config\auth.json`（Windows）、`~/Library/Application Support/office-raccoon/agent/config/auth.json`（macOS）；旧版路径：`~/.box-agent/config/auth.json`。
   - 桌面端席位把登录时读到的 Token 保存在自己的账号记录中，只读取同一账号的新 Token，不会把另一个账号的凭据或积分混用、上报给其他席位。
   - 注意：在桌面客户端切换到另一个账号会使厂商侧撤销前一个账号的会话；因此两个能同时工作的账号应分别使用浏览器方式登录，而不是同时依赖一个桌面客户端席位。

### 2. Token 自动续期

- 仅对支持旧版刷新接口的浏览器登录账号执行续期；由 `/iam` 签发的凭据不会误发给旧刷新接口。
- 续期使用单飞（single-flight）与宿主跨进程锁保护，避免同一 Refresh Token 被并发重复消费。
- 只把明确的登录失效（如 401/403）标记为过期；刷新接口的 429、400、408 或网络抖动不会误标账号已过期。
- 续期结果会保存，并同步刷新本地备份；刷新失败时尽量保留原凭据，让宿主稍后重试。

### 3. 登录状态防误标

- 缺少认证信息、原因不明的 401、刷新接口不支持、通用参数错误、请求被拦截等情况都不直接当作账号过期。
- 在 Magpie 下，聊天缺少认证信息时返回 HTTP 424 与 `kept`，避免触发账号轮询或误踢下线。
- 浏览器凭据被明确拒绝时，会读取 `user_info` 的业务码与 `needs_relogin` 复核后再判定。
- 只有新鲜余额读取成功才返回 `renewed`；读到缓存余额时返回 `kept`。
- 插件被停用期间，这些保护不会生效。

---

## 二、模型与聊天

### 1. 动态模型目录

- 通过 `/api/web/llm/v2/model_catalog` 获取公开模型 ID、能力、上下文与输出限制、积分倍率。
- 模型目录与聊天共用十分钟缓存；同一账号并发读取会合并，失败不会写坏缓存。
- 空目录或错误响应标记为回退，不使用虚构的默认模型填充。
- 目录可用时按模型能力展示；Magpie 中只暴露你选定的模型（可通过 `magpie provider models` 查看或增加暴露模型）。
- 模型 ID 精确匹配优先于 `-p` 别名；`raccoon/sn-…` 中的 `raccoon/` 是 Magpie 供应商前缀，不属于模型真实 ID。

### 2. 思考档位与 reasoning 别名

- 商汤小浣熊不读取 OpenAI 的 `reasoning_effort`，而读取私有字段 `raccoon_thinking_level`（`level_1` 到 `level_5`）。
- 每个模型可用的档位来自目录的 `params.raccoon_thinking`，不是猜测：例如有的模型只有 `level_1/3/5`，有的是 `level_1/2/4/5`。
- 请求强度与档位的对应关系：`minimal→level_1`、`low→level_2`、`medium→level_3`、`high→level_4`、`max→level_5`；模型没有该档时向上取最近一档。
- `off` 仅在模型允许关闭时按模型默认行为处理：本来就是关闭默认的模型不会思考；默认思考的模型仍会思考，因为厂商并不接受 `raccoon_thinking_level: "off"` 来强制关闭。
- 对 `sn-sensenova-6-8-flash-lite`、`sn-sensenova-6-8-flash`、`sn-sensenova-6-8-flash-p` 三个精确 ID，若 `assistant` 消息同时带 `reasoning` 与 `reasoning_content`，只删除重复的 `reasoning` 并保留 `reasoning_content`；用户/工具消息与其他模型不受影响。

### 3. 聊天转发

- 使用商汤小浣熊官方桌面客户端 1.3.0 形态的聊天请求头，避免把宿主或 Agent 自己的 User-Agent、SDK 头、`x-api-key` 等泄露到上游，也降低被账号限制码 `200109` 命中的风险。
- 支持流式与非流式聊天、工具调用、推理内容、图片输入等 OpenAI 兼容请求。
- 每个请求附带会话 id（`X-RACCOON-Session-ID`）和轮次 id（`X-RACCOON-Turn-ID`）：
  - 宿主给了会话 ID 时使用宿主的；
  - 没有时由账号与首条用户消息派生，同一会话的后续轮次保持同一 ID。
- 非流式请求有 600 秒兜底超时（可配置）；流式请求由空闲看门狗与总时长看门狗保护。
- 流式请求会把 `Accept` 设为 `text/event-stream`；重试请求会附带 `X-RACCOON-Retry-Attempt`。
- 响应中的 `model` 会按目录公开 ID 重写；JSON、SSE 以及后续仅含用量的流式帧都会保留正确的公开模型 ID。

### 4. 单次请求积分（真实账单回填）

- 上游响应已带 `usage.credit`（包括 0 与小数）时原样透传，不修改。
- 未带 `usage.credit` 时，插件通过 `<session>:<turn>` 关联 `/points/v2/bills` 中的桌面端负数消费账单，按不同 `bill_id` 求和，并在响应结束前补上 `usage.credit`。
- 默认最多等待 8 秒（`RACCOON_BILL_CREDIT_TIMEOUT_MS`，最大 30 秒）；设 `RACCOON_BILL_CREDIT=0` 可关闭。
- 账单缺失、归属不明确、读取失败或超时都保持原响应，不按 token 或倍率编造积分消耗。
- 该功能与流式 SSE 看门狗兼容：外层流式空闲/总时长看门狗在账单回填包装层之上仍然生效。

### 5. HTTP 200 业务信封归一

- 识别厂商在 HTTP 200 响应里用 JSON `code` 表达失败的约定。
- `200001` / `200003` 转为 HTTP 401，并带 `X-Magpie-Sign-In: expired`。
- `200109` 转为 HTTP 429，并按账号限制逻辑处理。
- 其他非零数字业务码转为 HTTP 400；成功码 `0`、`200`（数字或字符串）保持原响应。
- JSON 响应和 SSE `data:` 帧都支持错误归一，避免错误信封被当作正常回答吞掉。

---

## 三、积分、额度与套餐

### 1. 余额与额度窗口

- 展示可用积分、未过期发放额度、每日过期时间及 Pro / Free 套餐状态。
- **每日池（Daily pool）**：读取 `daily_points`（每天 300 分、每份有效 7 天），按「已用 / 上限」显示；上限为收入账单里未过期每日发放的面值之和。若账单无法解释每日池，则退回厂商规则 2,100。
- 每日池还显示下次过期时间及届时作废的数量；按「先到期先扣」估算各笔剩余，已用完的发放跳过。
- 同时读取 `monthly_points`、`reward_points`、`topup_points`、`enterprise_topup_points`、`total_chargeable_points` 等积分池，保留小数。
- 多积分池会拆成明细窗口；路由判断只使用聚合 **Credits** 窗口。
- 只有完整收入账单能够解释当前余额时，Credits 才显示「已用 / 上限」；否则显示真实可用余额，不把历史峰值或充值总额当额度上限。
- 当 `/points/v1/balance` 被拒绝（403）时，从 `/api/web/office/v3/setting_info` 读取可用积分；此时没有每日池，卡片只显示 Credits 与真实错误信息。
- 套餐接口失败时不把账号误显示为 Free。

### 2. 真实积分消耗

- **已消费积分（Points spent）**只统计 `/points/v2/bills?type=all` 中真实的负数账单行，按账单 id 去重，并按产品或业务类型分组。
- 用量读取覆盖最新 100 行；若还有更多行会明确标记 `fetched range`，不把截断数据当作历史总消耗。
- 今日与近 7 天分别带覆盖完整性标记；不完整窗口不会被描述成完整。

### 3. 账单与 WAF 故障期间的显示

- 收入账单暂时算不出总额时，Credits 只显示真实余额，不伪造额度进度。
- 历史余额仅作为明确标注的观测趋势；完整账单恢复后才回到「已用 / 上限」。
- 当余额接口双域都被 WAF 拒绝时，如果有余额历史，会显示带 `stale: true` 与 `observedAt` 的过期余额；不会把缓存说成实时余额。
- 没有可用历史的账号如实显示 HTTP 错误。

---

## 四、积分看板、趋势与每日消耗

- 每次成功读取可用积分（包括余额不变时）都会记录到 `raccoon-points-history.json`。
- 同时合并 Magpie 的 `balance-history.json`，账号键不区分大小写，避免升级后历史为空或重复计算同一账号。
- 两个历史文件独立容错：插件文件缺失或损坏不会遮住宿主历史，反之亦然。
- 高频读数按固定 5 分钟桶合并；选择单账号后仍保留完整账号选项。
- 聚合曲线从所有选中账号都有读数的时刻开始；新增账号不会产生假的充值上涨曲线。
- 看板展示：
  - 近 30 天余额曲线
  - 最近一次充值之后的 7 天最小二乘趋势
  - 日均消耗
  - 预计余额用完时间
- 看板与「用量」面板独立按账号汇总近 24 小时、近 7 天观测消耗，以及占期初余额的百分比。
- 「每日消耗与签到积分」按北京时间汇总真实负数账单与 `daily_grant` 入账，并展示签到总数及可滚动的账号签到明细。
- 日账单快照从本版本读取用量后开始积累；缺失覆盖的日期使用浅色柱并明确标注，不虚构为零消耗或完整历史。
- 多账号日账单按稳定 UID 串行合并，`raccoon-daily-stats.json` 只保存账单 ID、时间、小数积分与业务类型。
- 只累计余额下降；充值、签到和余额向上修正不算消耗。
- 缺少窗口起点或后续读数的账号不进入百分比，并明确显示样本数不足与覆盖不完整。
- 至少两次余额读数后才绘制曲线。
- 页面使用单层直出图表，不创建嵌套 iframe，不会被宿主的 `frame-src 'none'` 阻止；通过实时 `trend.js` 数据脚本刷新，不依赖 WebView `fetch`，CSP 禁止全部 `connect` 请求，页面拿不到账号凭据。
- 本地趋势 HTTP 服务默认只监听 `127.0.0.1:34783`，可通过插件选项 `port` 或环境变量 `RACCOON_POINTS_PAGE_PORT` 修改。
- 本插件同时提供 Magpie 的「积分趋势」页面和「用量」面板，显示名称为 **商汤小浣熊积分趋势**。
- 页面与侧栏使用随插件提供的 `ui/raccoon.svg` 图标。

---

## 五、每日积分自动领取与验证码

- 每日签到读取 `daily_point_claim`；当可领取时，使用无头浏览器运行官方网页领取流程与阿里云 CAPTCHA 2.0 SDK，完成 `prepare → captcha_param → daily-claim`。
- 自动关闭更新公告与功能引导遮罩；浏览器保留本机安装的 Edge/Chrome 版本，但把 `HeadlessChrome` UA 标识替换为普通 `Chrome`，以减少验证码拒绝。
- 验证码初始化后等待 2.0–2.5 秒再点击验证；滑块尝试有上限，不会无限拖动。
- 验证码二次挑战：首次收到 `1000201` 时保留当前 CAPTCHA 实例和 claim token，最多等待 20 秒让官方 SDK 重新初始化并继续挑战；二次响应 `0` 或 `1000204` 按成功结算，连续 `1000201` 最多容忍 2 次二次拒绝。只有 SDK 明确判定客户端拒绝且刷新按钮可见时才点击刷新。
- 滑块被隐藏后的恢复：真正执行过滑块并收到 `1000201` 时，如果 SDK 隐藏了旧滑块但尚未恢复挑战，插件会等待同一 CAPTCHA 会话重新就绪；超时后通过该会话的有界重建重新触发官方验证按钮，并继续复用原 `claim_token`。未经滑块交互的首次验证不会被无限自动重放。
- 只要 `setting_info` 或今日收入账单已证明当天领取过，就不会启动浏览器重复领取。
- 当 `setting_info` 命中已识别的 WAF 403 时，以官方 `prepare` 响应作为每日状态依据；已领取则返回 `done`。
- 同一账号并发触发签到会共享同一次领取。
- 自动领取失败按账号退避：30 分钟 → 1 小时 → 2 小时 → 4 小时封顶；连续三个不同账号被验证码拒绝会开启 30 分钟全局熔断；所有 CAPTCHA 浏览器操作全局串行，一次只开一个。
- 每轮自动/手动领取的结果及验证码业务码、HTTP 状态、重试序号写入 `raccoon-claim-diagnostics.json`（最多 200 条），**不包含账号标识、Token、Cookie、验证码参数或完整链接**；设 `RACCOON_CLAIM_DIAGNOSTICS=0` 可关闭。
- 默认纯自动模式没有手动按钮；设置 `RACCOON_MANUAL_CLAIM=1` 后，卡片出现「手动验证领取」按钮，可打开独立验证小窗，由用户完成滑块。手动小窗可对 `1000201` 保留同一 CAPTCHA 实例与 claim token 重试；连续过期最多自动重新准备一次；可恢复错误不直接关闭窗口。
- 插件选项「有头手动签到」开启后，每日签到会直接打开可见的浏览器窗口，由用户手动完成安全验证并领取积分，最多等待 10 分钟；关闭时仍使用自动滑块。自动滑块经常被验证码拒绝时建议开启。
- 手动领取入口会绕过自动退避/熔断准入，但仍进入全局单浏览器串行队列。
- 附加服务条款必须由用户手动阅读处理，不设置自动重试。
- 浏览器通道自动选择：Windows 上先检测本机 Chrome（Program Files、Program Files (x86)、LocalAppData），找到就使用 Chrome，找不到才回退 Edge；非 Windows 默认 Chrome。也可用 `RACCOON_BROWSER_CHANNEL` 或 `RACCOON_BROWSER_EXECUTABLE_PATH` 显式指定。

### 每日签到与双端首登奖励

- 支持 Magpie 每日自动签到（每天 +300 积分，仅限厂商仍自动发放的账号）。
- 分别领取桌面端与 Android 手机端首次登录奖励，不会把任何一端固定写成 +3000。
- 正常通过官方客户端同款 `setting_info` 查询；遇到 WAF 时用官方领取 `prepare` 状态。
- 无法取得明确状态时，以收入账单为准：
  - 出现新的发放账单 → 记为已领取；
  - 已有今天（北京时间）的 `daily_grant` → 今日已签到；
  - 今天没有 → 显示「今日每日积分未入账」，30 分钟后再查，不假报已签到；
  - 账单读取失败 → 记为失败，稍后重试。
- 账单优先从 `/points/v2/bills` 读取（`type=income`，按 `next_cursor` 翻页）；v2 拒绝时才回退 `/points/v1/bills`。
- 桌面端与手机端独立结算：一端失败不影响另一端；明确 `granted:false` 也算已结算；字段缺失或失败留待重试。
- 结算台账 `raccoon-onboarding.json` 按稳定 UID 保存，不按同名显示名合并；写盘失败时保留内存状态并稍后重试保存，避免立即重复领取。

---

## 六、WAF 双域故障转移

- 仅识别实测的空 body HTTP 403（`X-TT-System-Error: 3` 或 `Proxy-Status: 9999999403061000`），然后在 `www.xiaohuanxiong.com` 与 `xiaohuanxiong.com` 之间重放同一请求。
- 普通业务 401/403 不会触发换域重试。
- 每个 API 家族缓存可用域名 10 分钟；并发额度读取合并为一次。
- 完整 WAF 失败后该账号的额度读取退避 60 秒；v2 账单被 WAF 拒绝时不会继续扩散到已知会被拒的 v1 账单。
- 正常余额成功读取不缓存，不会遮盖新的余额变化。

---

## 七、账号限制与错误处理

- 聊天请求返回 `200109`（HTTP 429，账号被临时限制使用）时，保留厂商原文，并回传约 3 小时的休息时间：`Retry-After: 10800` 与 `resets_at`，让 Magpie 暂停该账号。
- 普通厂商 429 保持原文与原有头，不额外伪造休息时间；只有空 body 的 429 才补 `Retry-After`。
- 错误 body 解压后重建响应会删除 `content-encoding` 与 `content-length`，避免下游二次解压失败。
- 空 body 的 502/503/等上游错误在重试耗尽后补上可读中文说明；有厂商正文时保持原文。

---

## 八、稳定性增强：反限流、重试与流保护

插件内置完整的请求保护链，覆盖网络节流、熔断、重试、超时、流式看门狗与协议兼容。

### 1. 请求节流（pacing）

- 同一账号相邻出网请求默认至少间隔 800ms，并附加 0–400ms 随机抖动。
- `RACCOON_PACING_SCOPE=global` 可让所有账号共用一条时间轴（默认 `account` 独立节流）。
- 节流等待不消耗上游 TTFB。

### 2. 按账号熔断器

- 连续 5 次上游忙/限流（429/5xx）后本地熔断，退避从 30 秒起指数增加，封顶 8 小时，带约 ±10% 抖动。
- 半开探测失败立即重新熔断；请求成功清零。
- 400/401/403/404 等用户级错误不计入熔断。
- 熔断时返回 HTTP 429、`Retry-After` 和 `X-Magpie-Rate-Limit-Local: breaker`，并带中文说明。
- 本熔断只针对网关 HTTP 请求；每日领取的验证码重试与全局 CAPTCHA 熔断是另一条独立保护链。

### 3. 非流式瞬态重试

- 429、500、502、503、504、529 在非流式请求上最多重试 3 次，退避约 2s → 4s → 8s（封顶 15s），带抖动与 `Retry-After` 归一。
- **524 不重试**；**流式请求不重试**（防止已经生成/计费后重复提交造成双倍扣费）。
- 401 仍按插件原有刷新逻辑：仅允许时刷新凭据后重试；刷新失败保留 `kept` 语义。
- 网络层连接错误单独最多重试 1 次（`RACCOON_NET_RETRY_MAX`）。

### 4. 超时

- `RACCOON_CHAT_TIMEOUT_MS` 显式设置聊天超时；未设置时非流式有 600 秒兜底（`RACCOON_NONSTREAM_TIMEOUT_MS`）。
- 超时返回 504 和中文说明，不再次发送已超时的非流式请求。
- 流式请求不加整个请求的固定计时器，由下述 SSE 看门狗保护。
- 用户/宿主取消（AbortSignal）优先透传，不重试、不误报。

### 5. SSE 空闲与总时长看门狗

- 流式响应默认 120 秒内没有任何真实 `data:` 负载帧即中断；总时长默认上限 600 秒。
- `: keepalive` 注释、空 `data:` 与 `[DONE]` 不算有效活动，不能无限续命。
- 中断会以明确中文错误结束本次回答并取消底层流，不会永久占住账号并发槽。
- 环境变量：`RACCOON_STREAM_IDLE_MS`、`RACCOON_STREAM_TOTAL_MS`；设为 `0` 可关闭对应保护（总时长 0 关闭）。

### 6. 流式协议补全

- 请求 `stream:true` 但上游返回 `200 + application/json` 时，自动折成单帧 SSE：`message` 转为 `delta`，`chat.completion` 转为 `chat.completion.chunk`，并补 `data: [DONE]`。
- 非 JSON 文本按行编码为 SSE `data:` 帧。
- 重建 JSON/SSE 响应时删除 `content-length` 与 `content-encoding`。

### 7. 请求体无损去重

- 插件选项 `body_dedupe` 默认开启；显式 `false` 才关闭。
- 只折叠可证明完全重复的消息：
  - 相邻消息全部语义字段相等时只保留一条；
  - 重复的 `system` 消息只保留一份；
  - `tool_call_id`、`tool_calls`、`name` 等字段不同绝不折叠；
  - 合法的 A/B/A/B 对话不会砍半；
  - 小于 1KB 的请求走快速路径，不处理。
- 商汤小浣熊按输入 token 计积分，去除重复部分可减少重复扣费，不丢任何语义信息。

### 8. 响应模型与错误一致性

- 全部非流式响应先经过 `normalizeEnvelope`，再进入登录状态处理、限流分类、账单回填与模型重写。
- SSE 错误帧和模型重写在同一转换链中完成；流式与非流式使用一致的业务码语义。
- 空 body 的 429 补 `Retry-After`；带厂商正文的 429 全文与响应头保持原样。
- 每次重试生成独立 attempt 头部，便于诊断。

---

## 九、账号卡片与插件界面

- 账号卡片名称优先显示登录手机号（脱敏形式，例如 `138****8000`）；`accountId` 保持稳定身份，不随显示名改变。
- 展示余额、套餐、每日池、各积分池明细、已消费积分、近 24 小时/7 天消耗、积分趋势面板。
- Windows 默认优先本机 Chrome；找不到 Chrome 才回退 Edge。
- 插件页面：**商汤小浣熊积分趋势**（本地 HTTP 服务 `127.0.0.1:34783`，可选端口）。
- 用量面板：**商汤小浣熊积分趋势**（嵌入 Magpie 用量卡片）。
- 仅在 `RACCOON_MANUAL_CLAIM=1` 且今日积分待领取/需要验证时出现「手动验证领取」按钮；默认自动模式不显示按钮。
- 出口 IP / Cliproxy：积分趋势页顶部提供可折叠设置面板，支持关闭、HTTP(S) 或 SOCKS5，填写主机、端口、基础用户名、密码、国家/地区以及 1–120 分钟粘性时长。密码保存后不回显，留空表示沿用已保存密码；首次保存会生成本机会话种子。
- 按账号独立会话：每个账号使用稳定 UID 经 HMAC 映射为 8 位 Cliproxy `sid`，同一 UID 更换 Token 后保持不变，不同 UID 不共享会话。模型目录、聊天、Token 续期、额度与账单查询、自动及手动签到浏览器共用该账号的粘性出口；代理失败会明确报错，不回退直连。
- Chromium 原生不支持带用户名和密码的 SOCKS5。选择 SOCKS5 时，插件会按账号认证地址复用仅监听 `127.0.0.1` 随机端口的本机 HTTP 中继，把网页与接口请求以及 HTTPS `CONNECT` 隧道转发到同一账号的认证 SOCKS5 会话。签到浏览器退出后释放自己的连接；接口请求复用该账号的中继，不再使用可能中断握手的 Node SOCKS agent，也不会在失败时回退直连。
- Cliproxy 为粘性会话出口：在设定时长内保持同一出口，到期后自动切换；需要长期固定地址时请使用静态 ISP 产品。

---

## 十、配置项与环境变量

### 插件选项

| 选项 | 默认 | 说明 |
|---|---:|---|
| `body_dedupe` | 开 | 请求体无损去重（只删可证明重复的消息） |
| `port` | 34783 | 积分趋势本地 HTTP 服务端口 |
| `headed_manual_claim` | 关 | 签到打开可见浏览器，由用户手动完成安全验证并领取，最多等待 10 分钟 |
| `proxy` | 关闭 | 按账号 Cliproxy 出口配置（模式、主机、端口、用户名、密码、地区、粘性时长、会话种子）；可在积分趋势页设置 |

### 主要环境变量

| 变量 | 默认 | 说明 |
|---|---:|---|
| `RACCOON_AUTO_CLAIM` | 开 | 设为 `0` 关闭自动每日签到领取（自动领取模式） |
| `RACCOON_MANUAL_CLAIM` | 关 | 设为 `1` 开启手动验证码小窗和卡片按钮 |
| `RACCOON_HEADLESS` | `1` | 设为 `0` 显示领取浏览器窗口 |
| `RACCOON_BROWSER_CHANNEL` | 自动检测 | `chrome` / `msedge` 等 Playwright channel |
| `RACCOON_BROWSER_EXECUTABLE_PATH` | 空 | 指定浏览器可执行文件 |
| `RACCOON_PLAYWRIGHT_MODULE` | `playwright-core` | 指定 Playwright 模块 |
| `RACCOON_CLAIM_ORIGIN` / `RACCOON_ORIGIN` | `https://xiaohuanxiong.com` | 领取站点 |
| `RACCOON_MAIN_SITE_URL` / `RACCOON_FALLBACK_SITE_URL` | 官方双域 | API 主域名/回退域名覆盖 |
| `RACCOON_AUTH_API_BASE` / `RACCOON_LLM_BASE_URL` | 由主域名推导 | 登录/模型 API 基址覆盖（高级） |
| `RACCOON_CLAIM_DIAGNOSTICS` | 开 | 设为 `0` 关闭领取诊断记录 |
| `RACCOON_TOP_BALANCE_FILE` | 宿主默认路径 | `raccoon-top-balance.json` 位置；同时影响同目录其他状态文件 |
| `RACCOON_BILL_CREDIT` | 开 | 设为 `0` 关闭单次请求真实积分账单回填 |
| `RACCOON_BILL_CREDIT_TIMEOUT_MS` | 8000 | 账单回填等待上限，最大 30000 |
| `RACCOON_MIN_REQUEST_INTERVAL_MS` | 800 | 同账号/全局节流最小间隔 |
| `RACCOON_REQUEST_JITTER_MS` | 400 | 节流随机抖动范围 |
| `RACCOON_PACING_SCOPE` | `account` | `global` 为全账号共用节流时间轴 |
| `RACCOON_RISK_THRESHOLD` | 5 | 连续失败熔断阈值，`0` 关闭熔断 |
| `RACCOON_RISK_COOLDOWN_MS` | 30000 | 熔断初始退避 |
| `RACCOON_RISK_COOLDOWN_MAX_MS` | 28800000 | 熔断退避上限（8 小时） |
| `RACCOON_RISK_SCOPE` | `account` | 熔断作用域（默认按账号） |
| `RACCOON_RETRY_MAX` | 3 | 非流式瞬态重试次数 |
| `RACCOON_RETRY_BASE_MS` | 2000 | 指数退避基数 |
| `RACCOON_RETRY_CAP_MS` | 15000 | 指数退避单次上限 |
| `RACCOON_RETRY_AFTER_CAP_MS` | 60000 | `Retry-After` 封顶 |
| `RACCOON_NET_RETRY_MAX` | 1 | 网络层连接错误重试次数 |
| `RACCOON_CHAT_TIMEOUT_MS` | 0 | 显式聊天请求超时（0 不限） |
| `RACCOON_NONSTREAM_TIMEOUT_MS` | 600000 | 非流式兜底超时 |
| `RACCOON_STREAM_IDLE_MS` | 120000 | SSE 空闲超时（0 关闭） |
| `RACCOON_STREAM_TOTAL_MS` | 600000 | SSE 总时长上限（0 关闭） |
| `RACCOON_POINTS_PAGE_PORT` | 34783 | 积分趋势页服务端口 |
| `RACCOON_BOX_AGENT_CONFIG_DIR` | 默认客户端配置目录 | 覆盖桌面端 `auth.json` 搜索目录（高级） |
| `RACCOON_CLIPROXY_MODE` | `off` | 出口代理模式：`off` / `http` / `socks5` |
| `RACCOON_CLIPROXY_HOST` | 空 | Cliproxy 主机名或 IP |
| `RACCOON_CLIPROXY_PORT` | 3010 | Cliproxy 端口（1–65535） |
| `RACCOON_CLIPROXY_USERNAME` | 空 | Cliproxy 基础用户名 |
| `RACCOON_CLIPROXY_PASSWORD` | 空 | Cliproxy 密码 |
| `RACCOON_CLIPROXY_REGION` | `Rand` | 出口国家/地区，例如 `US_DE_SG_BR` |
| `RACCOON_CLIPROXY_STICKY_MINUTES` | 5 | 粘性会话时长（1–120 分钟） |
| `RACCOON_CLIPROXY_SESSION_SEED` | 空 | 可选会话种子（16–128 字符）；页面首次保存时生成随机种子 |

以上数值型变量在调用时读取，修改后对后续请求生效，一般无需重启 Magpie。

---

## 十一、本地数据与隐私

插件不把 Token、Cookie 或验证码参数写入页面或诊断文件；凭据由 Magpie 宿主保存。本地可能生成以下运行数据：

| 文件 | 用途 |
|---|---|
| `raccoon-points-history.json` | 本插件记录的积分余额历史（用于趋势与近期消耗） |
| `balance-history.json` | Magpie 宿主已有余额历史，只读合并，不修改 |
| `raccoon-top-balance.json` | 本地积分基线/快照辅助状态 |
| `raccoon-onboarding.json` | 桌面端/手机端首登奖励结算台账（按稳定 UID） |
| `raccoon-claim-diagnostics.json` | 每日领取结果诊断，最多 200 条，不含敏感凭据 |
| `raccoon-daily-stats.json` | 按北京时间保存每日真实账单与签到积分快照，仅含账单 ID、时间、小数积分和业务类型 |
| `ui/trend.js` | 趋势页运行态快照，由本地服务刷新；不包含凭据 |

趋势页面与本地服务只面向 `127.0.0.1`，CSP 禁止外部连接；其他网页无法读取账号凭据。

余额、日账单、首登与签到等待状态通过跨宿主锁合并后原子写入；更新时保留其他账号的最新记录，避免旧内存快照覆盖整份文件。

如启用 Cliproxy，出口主机、用户名、密码和会话种子由 Magpie 的插件选项保存；设置页不会回显已保存密码。请妥善保管设备与插件配置备份，不要把包含凭据的配置分享给他人。

---

## 十二、安装与启用

安装命令：

```powershell
magpie plugin add github:5115qwq/magpie-raccoon
magpie provider on raccoon
```

如已安装其他占用 provider id `raccoon` 的插件，请先关闭该插件，避免冲突。升级或重装前可备份 Magpie 配置目录中的 `plugin-auth.json`、`providers.json`、`plugins.json`、`plugin-checkin.json` 等状态文件。插件 provider id 为 `raccoon`，已有账号、路由与网关 Key 可直接沿用。

---

## 十三、使用须知与兼容性

- 自动领取使用本机已安装的 Chrome 或 Edge，不下载额外浏览器；如设备没有可用浏览器，可安装其中之一或通过 `RACCOON_BROWSER_EXECUTABLE_PATH` 指定浏览器路径。
- 验证码属于平台风控流程。网页结构、验证码接口或风控策略调整可能导致自动领取失败；插件会按退避策略重试并记录诊断，不会无限请求。
- 桌面客户端同一时间只登录一个账号。切换桌面客户端账号会撤销前一个账号在平台侧的会话；需要多个账号同时可用时，请分别使用浏览器方式登录。
- 平台接口在限流、风控或故障时可能返回不一致状态。插件采用保守策略：数据不足时显示真实错误或未确认状态，不虚构到账、额度或任务完成。

---

## 十四、免责声明

1. **第三方工具声明**：本插件为第三方开源工具，与商汤科技、商汤小浣熊及其关联公司之间不存在隶属、授权、合作、赞助或官方背书关系。商汤、小浣熊及相关名称、标识、服务与接口归其各自权利人所有。
2. **使用风险**：本插件通过用户本人账号访问其已获授权的正常网页功能，不破解、不篡改平台服务。用户应自行评估并遵守平台服务条款、活动规则、使用限制及所在地法律法规；因使用或无法使用本插件产生的任何风险与后果由用户自行承担。
3. **账号与数据**：登录凭据由用户本人在 Magpie 宿主中提供并保管，请妥善保护设备、账号及配置目录，不要将包含凭据的状态文件分享给他人。用户应自行定期备份账号、配置与路由数据。
4. **服务与奖励**：积分、额度、会员、签到、首登赠送及任何活动奖励的资格、数值、到账时间、有效期及规则均由平台单方决定并可随时调整。本插件不保证平台服务持续可用，也不保证任何积分、额度或奖励必然到账；一切以平台官方结果为准。
5. **可用性与责任限制**：自动验证码、模型目录、积分统计、趋势图表、出口代理等能力可能因平台版本更新、网络、浏览器、操作系统、第三方代理服务或策略调整而中断或产生偏差。本插件按“现状”提供，不作任何明示或默示担保；在法律允许的最大范围内，作者不对因使用本插件导致的积分损失、账号受限、数据丢失、业务中断或其它直接、间接损失承担责任。
6. **许可与使用**：使用、复制、修改或分发本插件，即表示已阅读并理解本声明。如不同意上述条款，请停止使用并删除本插件。
