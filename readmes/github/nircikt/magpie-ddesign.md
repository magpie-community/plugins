# magpie-ddesign

堆友（d.design）供应商插件，适用于 magpie 0.1.6649 基线（0.1.5560 起可用）。Provider id 保持 `ddesign`，纯供应商反代，不注册任何 MCP 工具。

## 安装

```powershell
magpie plugin rm magpie-ddesign
magpie plugin add github:nircikt/magpie-ddesign#v1.2.9
magpie provider on ddesign
```

切换前备份 `plugin-auth.json`、`providers.json`、`plugins.json`、`limit-notices.json`。核验：`magpie plugin list`、`magpie providers`、`magpie models`；探测用 **显式文本模型**：

```powershell
node scripts/verify-provider.mjs
# 或
magpie provider test ddesign qwen4-max
```

不要裸跑 `magpie provider test ddesign`：宿主可能优先选免费视频模型，得到 `500 模型未在当前模型目录中发布`，看起来像插件故障。预期 **53 个模型**：12 个可用文本、7 个图片、34 个视频；配置里的 `testPicks` 已把默认测试指向文本模型。

## 登录

- 浏览器登录（手机号 / 扫码）：起独立 Chromium，CDP 走本机回环直连（不走系统代理），同名 Cookie 按域更具体者优先、跳过已过期；Cookie 不变时不重复打站点校验（≥10s 一次）。**profile 默认持久化**到 `~/.config/magpie/ddesign-profile`（用它才能免扫码续期；`DDESIGN_PROFILE` 改位置，`DDESIGN_KEEP_PROFILE=0` 回到「临时 profile、用完即删」）。
- 会话自愈：请求遇 `401` 时用该 profile 无头读一次当前会话（约 8s，不弹窗、不扫码），成功就换新 Cookie 重试**一次**；读到的会话写进 `~/.config/magpie/ddesign-session.json`（带 userId、12h 信任期），后续请求直接用更新的那份。`DDESIGN_HEAL=0` 关闭，`DDESIGN_HEAL_COOLDOWN_MS` 调冷却（默认 60000）。站点 API 不下发 `Set-Cookie`（4 个接口实测 0 条），所以自愈只能靠这个 profile，不是「响应回写」。
- 粘贴 Cookie：`Cookie: ...` 或裸 `name=value; ...` 均可，同名去重保留最后一次值。
- 环境变量：`DDESIGN_BROWSER` 指定浏览器路径，`DDESIGN_LOGIN_TIMEOUT_MS` 登录超时（默认 5 分钟），`DDESIGN_PROFILE` / `DDESIGN_KEEP_PROFILE` / `DDESIGN_HEAL` / `DDESIGN_HEAL_COOLDOWN_MS` 控制会话自愈，`DDESIGN_DEBUG=1` 打诊断日志，`DDESIGN_DISCOVER=1` 开启新模型探测（见下）。

## 模型目录

- **静态表**（`src/models.mjs`）：文本 12 个可用；13 个「目录里挂着但不可调」的模型不注册，见下表。图片 7 个、视频 34 个（V2V 15 + I2V 19）。
- **动态刷新**（`src/catalog.mjs`）：`provider.models` 用实时 `/api/agent/v1/models` 刷新已验证可用模型的上下文/输出/工具/视觉/推理，用媒体目录刷新免费次数/VIP/提示词上限；任何失败回退静态表。**实时目录里出现 ≠ 能调**，所以未验证的 live 模型不会直接进 chat 列表。
- **新模型探测**：`DDESIGN_DISCOVER=1` 时对 live 中静态表没有的候选做 1-token 最小 chat 探测，只并入真回了 `choices` 的（有成本，默认关，结果缓存 10 分钟）。
- **展示名**：`vip` 且无免费次数的媒体模型带 `· VIP` 后缀（如 `全新imageV2 (I2I) · VIP`）；`id` 不变，`apiIdOf` / `specOf` / `modelKnown` 统一剥后缀，回传展示名可直接还原。
- **ID 校验**：32 位 publicId 只认静态媒体表内的 ID；未知 hex 直接 404，不再白跑上游。新增模型请更新 `models.mjs`，或开 `DDESIGN_DISCOVER=1` 探测。
- **价格**：文本模型的 `costIn/costOut` 映射为宿主 `cost: {input, output}`（数值为静态表口径）；媒体模型不伪造 cost。
- **免费**：`free: true` 仅表示站点声明的 `freeCount > 0`（当前为 7 组视频模型各 2 次，V2V/I2V 分别计算），不是「无限免费」；Qwen-Image 2.0、万相2.7-image、自由灵感模版等低价模型可覆盖日常使用。

### 暂不可用（2026-12-20 逐个 1-token 实测）

| 模型 | 上游返回 |
| --- | --- |
| moonshot/kimi-k2.7-code、MiniMax/MiniMax-M3、gemini-3-pro-preview | CE-011 没有当前模型权限 |
| glm-5.2、deepseek-v4-pro、deepseek-v4-flash-0731、kimi-k2.6、deepseek-v4.1-flash-1017 | CE-001 模型不存在 |
| claude-sonnet-5、bedrock/claude-sonnet-5、vertex/claude-sonnet-5、claude-sonnet-4-6、claude_sonnet4_5 | PL-004 系统资源不足 |

上游放开后：改 `src/models.mjs` 的 `available`，或开 `DDESIGN_DISCOVER=1` 让插件探测并入。

## 请求与错误语义

- **chat**：OpenAI 契约，缺省 `stream` 即非流式；`stream:true` 返回过滤掉 `meta` 事件的 SSE。上游把错误塞进正文（`finish_reason: error_finish` 等）会归一成真实错误响应；只发 meta/空帧超过 1MiB 判空回复 502。
- **错误表**：`401 authentication_error`（登录失效，`x-magpie-sign-in: expired`）；`403 permission_error` + `kept`（模型权限）；`404 model_not_found` + `kept`（模型不存在/无权限/下线）；`400 invalid_request_error`（参数/素材）；`402 insufficient_quota` 与额度类 `429` 打 `credit: exhausted` 并改写文案；普通 `429` 带 `retry-after: 60`；`499 cancelled`（用户取消）；`502 upstream_error` + `kept`；`503 upstream_unavailable`（网络/超时）+ `kept`。
- **统一错误分类**：`classifyUpstreamFailure()` 解析 `businessCode:`、数字码、模型码、额度码与通道信号，输出结构化 `kind/status/credit`；`credit` 不再靠文案二次猜。`CE-*`/`PL-*` → 404，`rate_limit_exceeded`/场景额度 → 429 + `credit:false`，真实堆豆不足 → 429/402 + `credit:exhausted`，未知业务码 → 502。
- **渠道经济档（服务端选模）**：2026-12-25 起，网页 Cookie 渠道的 `/api/agent/v1/chat/completions` 改由服务端选模，请求带 `model` / `modelId` 会回 `HTTP 200 + event:error` + `errorCode: CHAT_MODEL_NOT_ALLOWED`（「此接口由服务端选模，请移除 model 和 modelId 参数」）。插件识别后**剥掉 `model`/`modelId` 重发一次**，并按账号记忆 30 分钟：之后同账号直接不带 model，不再白撞一次。响应 `model` 以上游实际选用的为准，并带诊断头 `x-ddesign-model-source: server`、`x-ddesign-requested-model`、`x-ddesign-served-model`。**这条渠道上选哪个模型都会落到服务端经济档（实测 `qwen3.8-max`）**——这是站点策略，不是插件路由；上游放开客户端选模后（记忆 TTL 到期）自动恢复按模型路由。
- **经济档单次预算 ≈ 64K token**：实测 `input_tokens + max_completion_tokens <= 65536`（超出回「输入与输出 token 总上限超过限制」），`max_completion_tokens > 65536` 回「超过允许范围」，输入再大回「消息内容超过 token 上限」。因此插件对外把文本模型 `limit` 收敛为 **context 57,344 / output 8,192**，请求侧再把输出参数钳到 8,192、被拒时降到 4,096 重试一次；仍超则如实报 **400 invalid_request_error**（不再 502，避免宿主冷却 10 分钟）。宿主据此压缩上下文即可正常跑；大输入按 token 扣堆豆，余额不足时上游回「堆豆不足，请充值后再试」。
- **TPM 限流 / 场景额度**：文案带 quota/额度但同时含 rate limit / TPM / 限流 / 「场景总额度已消耗完」等通道信号时不打 `credit`，健康账号不会被误判欠费；上游场景额度耗尽（如 `Nano banana pro该场景总额度已消耗完`）归一成 `429 + retry-after: 60`，且给宿主的消息做中性化（不含余额/额度等词），避免被界面判成「429 余额不足」锁 30 分钟。
- **已提交任务**：建单后轮询失败不再报可重试 503——瞬时故障在预算内重试并退避（2.5s → 10s），持续失败报 `504 TASK_PENDING`，`TASK_TIMEOUT` / `TASK_FAILED` 同样 504，错误体带 `task_id`（publicId），请到站点生成历史核对，勿直接重发。
- **取消**：`signal` 取消 → 499，不重发、不报上游故障；共享目录/目录缓存请求的搭车方取消不影响发起方，也不写失败缓存。
- **上传**：参考素材按真实字节判类别（图片模型拒视频），并在 `assetCreate` 之前按站点该模型的上传规则（格式/单文件体积/张数）拦截；全局单文件上限 64MB，响应体读取上限 4MB；批量上传最多 3 路并发、保序，失败时已确认的素材以 `orphan_file_ids` 暴露。

## 图片 / 视频

- 图片：`n` 向下取整到站点允许集合（2.7 张 → 2 张，绝不多扣）；比例/清晰度/尺寸按站点约束取最接近合法值。`response_format:"b64_json"` 会把结果下载后以 base64 返回（单张上限 32MB）；`mask` 上游未公开，显式 400，不再静默丢弃。
- 视频：首帧/尾帧/参考图/参考视频分流；`duration` 取不超过目标的最大允许时长；`enableAudio` / `enableMultiShots` 透传为布尔值，默认 false；长任务轮询退避到 10s。视频不支持 `b64_json`（结果过大），显式 400。
- 生成结果返回 `cost`、`params`、`refs`、`requested` / `returned`（实回与请求不符时带 `warning`）。

## 用量卡片

- 窗口：堆豆钱包（`balance`，显示「钱包余额」，不编造 `amount`/`used`；上游场景额度独立）、积分消耗（今日已花 / 近 30 天已花，**过期扣除不计入已花**，单列「过期扣除」窗口）、今日到期（按堆豆而不是「个」）、任务待完成数。
- 动作（宿主硬截前 4 个）：`checkin` 每日签到（80 堆豆）、`claim-all` 领取任务与签到奖励、`activity` 打开活动页、`spend` 积分明细（含刷新余额）。旧的 `refresh` / `quota` 仍可被调用。
- 同账号并发刷新合并为一次上游读取；签到/领取同账号合并为一次写请求；`spend` 同时返回余额与过期扣除。

## 已知限制

- `maxConcurrency` 默认 1：站点对并发敏感；一次视频生成（轮询退避到 10s，最长约 15 分钟）期间其他请求会排队。需要文本/媒体并行时可显式设 `DDESIGN_MAX_CONCURRENCY=2`，但请先自行验证站点不会 429。
- 长任务：建单后轮询瞬时失败会在预算内重试；持续失败 / 超时返回 `504 TASK_PENDING` / `TASK_TIMEOUT` + `task_id`，宿主或用户可凭 `task_id` 到站点生成历史取回结果，**不要重发**（会重复扣豆）。
- 媒体模型 `limit.context` 是站点提示词字符上限（`promptMax`：图片 2000、视频 1000–5000），不是 token 数；`limit.output` 固定 1。`free: true` 仅表示站点给了免费次数，不代表无限免费。
- 图片 `mask` 上游未公开：传了会 400 `UNSUPPORTED_PARAM`，不再静默丢弃；需要局部重绘请等上游开放字段。
- `response_format:"b64_json"` 仅支持图片，单张上限 32MB；视频请用 `url`。
- 文本模型价格是静态表数值，已映射到宿主 `cost`；站点计价变化时需要更新 `src/models.mjs`。
- 浏览器登录依赖本机 Chrome / Edge / Brave / Chromium 与全局 `WebSocket`（Node 22+ 或 Bun 宿主）。
- 持久 profile 会在 `~/.config/magpie/ddesign-profile` 占几十到几百 MB（浏览器自己的缓存）。删掉它不影响已登录的凭据，只是下次 401 时插件没法自动续、需要重新登录。
- 共享 publicId 的视频模型（同时有 V2V 与 I2V 两套规格）必须传带 `(V2V)` / `(I2V)` 的展示名；裸 32 位 id 会 400 `AMBIGUOUS_MODEL`。

## 模块结构

| 文件 | 职责 |
| --- | --- |
| `index.mjs` | 只做装配；唯一导出 `DDesignPlugin` + `_internal` |
| `src/auth.mjs` | 登录方式（浏览器 / 粘贴 Cookie）与 chat 转发（含错误归一、SSE 过滤）；重导出旧导入面 |
| `src/usage.mjs` | 用量卡片、卡片动作、每日签到（分层 TTL、单飞、过期扣除单列） |
| `src/media-handlers.mjs` | 图片 / 视频请求处理（上传约束前置、首尾帧与参考分流、歧义 id 拦截） |
| `src/catalog.mjs` | 动态目录（实时 `/models` 元数据刷新 + 可选新模型探测） |
| `src/media.mjs` / `src/asset.mjs` / `src/sse.mjs` / `src/http.mjs` | 任务生命周期、上传与 OSS、SSE 解析、错误 IR 与请求 |
| `src/session.mjs` | 会话自愈：本地会话缓存、401 换会话重试、刷新单飞与冷却 |
| `src/points.mjs` / `src/models.mjs` / `src/credential.mjs` / `src/browser-login.mjs` | 站点积分接口、静态模型表、凭据解析、CDP 登录与 profile 无头读取 |
| `scripts/check.mjs` / `scripts/verify-release.mjs` / `tests/` | 自检、发布七项门、行为回归 |

## 开发与发布

```powershell
node scripts/check.mjs            # 71 项静态 + 行为自检
node --test tests/*.test.mjs      # 257 条测试
node scripts/verify-provider.mjs  # 显式 qwen4-max 探测 ddesign
node scripts/verify-release.mjs . v1.2.9   # 七项发布门：工作树/标签/版本/Release/远端标签/注册且 on/装机版本
```

CI：`.github/workflows/check.yml` 在每次 push / PR 时于 Node 22 与 24 上跑 `node --test`、`scripts/check.mjs` 与编码扫描（U+FFFD/控制字符）。
