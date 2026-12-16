# magpie-musicbuddy

MusicBuddy（腾讯音乐人的 AI 音乐创作平台）的 magpie provider 插件。纯 HTTP：浏览器登录只取令牌，之后聊天、模型、额度由插件进程发请求。协议证据：`docs/reverse/musicbuddy/protocol.md`、`endpoints.json`、`captures/`（真实 SSE 样本 9108 字节，`captures/14`）。

## 能力

| 能力 | 状态 | 说明 |
|---|---|---|
| 文本对话 | 可用 | `POST /api/agui/chat`，AG-UI SSE；宿主按 OpenAI `chat/completions` 接入 |
| 推理内容 | 可用 | `REASONING_MESSAGE_CONTENT` → `reasoning_content` 增量，不进正文 |
| 模型目录 | 可用 | `GET /api/agui/models`；`text` + `lyrics` 7 个对话模型 + `music` 3 个语音模型（不进 `/v1/models`） |
| 浏览器登录 | 可用 | 受控 Chromium，读 `localStorage['musicBuddyHeaderToken']` |
| 额度卡片 | 可用 | `/api/points/current` 余额（只显示数字）、冻结；`/api/points/upcoming-expirations` 过期积分；`/api/referral/overview` 邀请进度 `邀请 N / 上限` |
| 套餐名 | 可用 | `productId` 空即「免费版」；非空按 `/api/products/list` 的 `currentlyInUse` 取 |
| 并发 | 可用 | `maxConcurrency = 8`；8 档 24 次全成功，均值 7.85–8.24s，单发 6.89s（`measurements.md` §3） |
| 音乐生成（语音模型） | 可用 | 宿主发 `POST /v1/audio/speech`；插件返回 mp3（仅 mp3）；三模型实测成曲，300 积分/首 |
| 每日登录奖励 | 可用 | 每业务日每账号调一次 `POST /api/session/bootstrap`，服务端自动发 1000 积分（当日有效）。站点没有签到页或领取接口，见「每日登录奖励」 |

## 使用

1. 在 magpie 添加 `musicbuddy` 账号，选「浏览器登录」。
2. 插件开一次性 profile 的 Chromium，进 `https://www.musicbuddy.cn/app`；用 QQ、微信或手机号登录，成功后窗口关闭，插件从页面 localStorage 读令牌（QQ 首次登录要先绑手机，见已知限制 11）；登录只取令牌，不把浏览器当签名服务，账号名取 `/openapi/musicbuddy/user/info` 的 `displayName`。

## 邀请活动

选项 `invite`（默认开）来自 `package.json` 的 `providers.musicbuddy.options`，经 `index.mjs` 的 `auth.options` 显示；关闭后不读邀请接口、不写邀请元数据。内置码 `inviteCode = "7WGAX9"` 与活动 key `inviteCampaignKey = "musicbuddy-msl"` 同来自清单（`src/manifest.mjs`，代码不写死）。

登录读 `GET /api/referral/overview` 后：**若自己还没有邀请码（`data.inviteCode` 为空）且活动开放（`data.open` 为 true），自动 `POST /api/referral/code/claim` 领取**，返回的码写进 `metadata.inviteCode`。领码只改自己的码，不改绑定关系；领取失败（活动关闭、已领、限流、参数错）只记录 `invite.reason`，不影响登录，也不影响后续绑定流程。已有码的账号不领码。候选顺序：先取其他账号的码，按 `~/.config/magpie/plugin-auth.json` 的插入顺序（第 2 个账号用第 1 个账号的码，第 3 个用第 2 个的，以此类推）。**账号没存 `metadata.inviteCode`（早于邀请功能的旧账号）也会进候选**：用它的令牌调 overview 现取码并查名额。满 `inviteLimit`、账号失效、取不到码就换下一个；全部不可用才回落内置码（第一个账号账号库为空，直接用内置码）。自己的码本地跳过，同一个码只 bind 一次。只 `POST /api/referral/bind` 一次成功；任一步失败只写 metadata，不让登录失败，不回滚账号。接口与错误码见 `invite.md` §2、§7。

**里程碑奖励达标后自动兑换。** 同一个 `invite` 开关控制：overview 里 `open && canClaimMilestone && milestoneReward === null` 时，调一次 `POST /api/referral/milestone/claim`（body `{campaignKey}`，无二次确认），结果写 `metadata.milestone`（成功 `{status:"claimed", pointsAmount, promotionAmount, claimNo}`；无资格 `skipped`；其它失败 `failed`，都带 `reason`）。已领过（`milestoneReward` 非空）或没有资格时不发请求；失败不重试，也不影响登录。条件与错误码见 `tasks.md` §5、§6。

## 模型与计费

模型来自 `GET /api/agui/models`，保留 `text`、`lyrics`、`music` 三类。同一 id 在 `text` 与 `lyrics` 都有时保留 `text` 名字与倍率，只在 `lyrics` 出现的加「（作词）」后缀。`music` 三条输出音频：`tme-standard` 写倍率 1，两个 mureka 无倍率，写 `tag = "300 积分/首"`（`src/models.mjs:75-89`）；三条成曲均 300 积分/首，与 provider 无关（`music-audio.md` §5）。真实目录 `captures/13-models-authenticated.json`。

| id | 显示名 | 倍率 `costMultiplier` | tag |
|---|---|---|---|
| `ds-v4.1-flash-official` | DeepSeek V4.1 Flash | 0.1 | 性价比最高 |
| `tokenhub-glm-5.3-flash-conversation` | GLM-5.3 Flash | 0.12 | 限时优惠 |
| `glm-5.3` | GLM-5.3 | 0.6 | 限时优惠 |
| `kimi-k2.8-preview` | Kimi-K2.8 Preview | 0.9 | — |
| `tokenhub-kimi-k3.1-pro` | Kimi-K3.1 Pro | 1.86 | — |
| `versea` | 词海（作词） | 0.1 | 华语更强 |
| `wenqu` | 文曲（作词） | 0.1 | 妙笔生花 |
| `tme-standard` | 未音 | 1 | — |
| `mureka_9.5` | Mureka 9.5 | — | 300 积分/首 |
| `mureka_8` | Mureka 8 | — | 300 积分/首 |

- 倍率写进模型行 `rate`，无 `free`、不写「免费」标签；计费单位是积分，同一 prompt 在不同倍率下扣费不同（`captures/15-model-probe-summary.txt`）；`limit.context` 取 1048576，来源 SSE `context_usage_updated.contextWindowTokens`（Agent 上下文预算，各模型未单独声明；`captures/14`）。
- `limit.output` 取 32768，保守值。上游不可设输出上限：`max_tokens` / `max_completion_tokens` 被忽略，4 次对照仍输出 1060–1942 字符长文。实测自然输出下界 28,892 字符：1..6000 每行一个整数，6000 行无缺，`RUN_FINISHED`，约 1.2–1.3 万 completion token（`measurements.md` §2）。
- 远程目录拉取失败时回落内置 7 条，并设 `Symbol.for("magpie.fellBack")`。
- 成曲实测（`POST /v1/audio/speech`，2026-12-09，`captures/56`、`captures/57`，均 `audio/mpeg`、ID3 v2.4 + MPEG layer III 48 kHz stereo VBR）：`mureka_9.5` 200 / 4,261,809 字节 / 147.5 s 音频 / 433 点（含诊断）；`tme-standard` 200 / 3,888,705 字节 / 137.67 s 网关 / 171.79 s 音频 / 约 340 点；`mureka_8` 200（第 2 次）/ 4,059,489 字节 / 135.24 s 网关 / 172.82 s 音频 / 329 点（首次 502 扣 3）。

## 额度

`GET /api/points/current` 返回 `{availablePoints, frozenPoints, totalPoints, productId}`。`totalPoints` 恒等于 `availablePoints + frozenPoints`，是「总量 = 剩余」，不是配额上限（`9911/9911`，`captures/16`；消耗前 `10000/10000`，`protocol.md` §5.3）。拿它当 `limit` 画进度条会让使用率恒为 0%，所以卡片只给余额，用文字窗口：主窗口 `{ name: "积分", display: "10,996" }`（千分位由插件补），`frozenPoints > 0` 时加 `{ name: "冻结", display: "300" }`。不给 `balance`：宿主对带 `balance` 的窗口加「剩余」前缀（实测显示「剩余 10,996」），文字窗口原样输出（实测「积分 10,996」）。冻结 = 已预扣未结算的积分（成曲提交时冻结 300，任务完成后结算）。`totalExpiringPoints > 0` 时加 `aside`「即将过期」文字窗口。账号卡片另显示邀请进度 `{ name: "邀请", display: "<invitedCount> / <campaign.inviteLimit>", aside: true }`（例 `1 / 10`），数据来自 `GET /api/referral/overview?campaignKey=`，与余额请求并行、按 token 缓存 60 秒；取不到、活动关闭或字段缺失时不加这一行，也不影响余额窗口。

## 每日登录奖励

站点没有签到页，也没有签到或领取接口。每日 1000 积分由服务端在**当天第一次 `POST /api/session/bootstrap`** 时自动发放（`protocol.md` §5.5；实测 `captures/65`：调用后 3 秒内余额 17518→18518，流水新增「2026-12-09 15:37:30 GRANT +1000 每日登录MusicBuddy赠送」）。

插件在 `readUsage` 里调 `ensureDailyLogin`（`src/quota.mjs`）：登录后读额度、以及每次额度卡片刷新都会走到，按 Asia/Shanghai 业务日与账号 id 去重，同一业务日同一账号只发一次；服务端自己也会按天判重，重复调用不会多发。当天新注册的账号服务端不发（资格由服务端判），插件不做判断。失败只记 `metadata.dailyLogin = { status: "failed", reason }`，不影响登录。

## 已知限制

| # | 限制 | 说明 |
|---|---|---|
| 1 | `limit.output` 32768 是保守值 | 下界与理由见「模型与计费」 |
| 2 | 每轮新建上游会话 | 每请求 `POST /api/agui/sessions/create` 取新 `threadId`；上游不保留跨轮状态，不串号，代价是每轮多一次请求（`docs/parity.md`） |
| 3 | `mureka_8` 首轮可能不主动报价 | 首轮只回文本；插件递进追问（第 1 轮风格+费用、第 2 轮直接要求 `generate_song`），最多 3 轮；MV、人声复刻、数字人接口未接 |
| 4 | 不提供「从本机导入」 | 本机无 MusicBuddy 桌面端；官方 Electron 桥只在前端 bundle 出现 |
| 5 | 不做上游会话管理 | 不改名、不删除、不置顶；宿主直接聊天，不传标题 |
| 6 | `090037 网关路由超时` 在建会话时偶发 | 同一请求内重试一次，仍失败返回 503 |
| 7 | 不设本地超时 | 只跟随宿主取消信号；唯一本机上限是 CDP 读页面（`src/login.mjs` 的 `LOCAL_DEBUG_TIMEOUT_MS = 2000`） |
| 8 | 视觉不支持；客户端工具只对平台自有工具生效 | 图片输入 7/7 400（`captures/7x-01`～`7x-07`），附件被宿主拍平、图片不转上游（`capabilities.attachment = false`）。AG-UI 客户端工具机制确实存在：`ask_questionnaire` 实测触发 `TOOL_CALL_START`（`captures/66`），但只有平台工具目录里的工具会被调用；宿主自定义工具与产品自己的 `external_source.open` 都被静默丢弃，模型明确回答「工具列表里没有」，所以插件不转发 tools、也不映射 tool_calls（`protocol.md` §3.7） |
| 9 | 邀请 bind 与里程碑领取未真实触发 | bind 成功一次（第 2 个账号绑 `7WGAX9`，第 1 个账号 `invitedCount` 0→1）；`SELF_INVITE` / `CAPACITY_EXHAUSTED` / `ALREADY_BOUND` / `PHONE_REQUIRED` 与里程碑达标兑换仍只有假 fetch 覆盖（两账号 `canClaimMilestone=false`，见 `invite.md` §10、`captures/61`） |
| 10 | 链式邀请依赖账号库与登录顺序 | 按 `plugin-auth.json` 插入顺序取，不按后缀字典序；首个账号的键是裸 `musicbuddy`。旧账号没存 `metadata.inviteCode` 时用它的令牌现取码，不再掉出候选链 |
| 11 | QQ 首次登录后站点要求绑手机号 | 插件以「token 与 `/user/info` 的 `accountId` 同时有效」判定登录完成，只拿到 token 按失败处理、不落库 |
| 12 | `voice` / `response_format` 被忽略；试听与下载授权未接 | 请求只读 `model` 与 `input`，一律返回 mp3（`src/audio.mjs` 的 `handleAudioSpeech`）；`stream_url` 试听、`POST /api/asset/createDownload`（4800 点/次）、`wav_file_id` 未实现 |
| 13 | 每日登录由服务端判资格 | 插件只保证「每业务日每账号发一次 bootstrap」；当天新注册的账号服务端不另发（`captures/65` 实验 C），插件不做补偿也判断不了 |

## 测试

`node scripts/check.mjs`；`node --test "tests/**/*.test.mjs"`（目录形式 `node --test tests/` 在 Node v24.22.3 报 `MODULE_NOT_FOUND`）。全部测试替换 `globalThis.fetch`，不发真实请求；用例与通过计数见 `CHANGELOG.md`。性能基线（Node v24.22.3，脚本放 %TEMP% 不提交）：9108 字节 SSE 中位 0.65 ms；2 MB 单帧按 1 KB 切片 2.02 ms（0.3.4 为 454.44 ms）；模型目录 60 秒内 10 次拉列表只 1 次上游 GET；音频按流转发，首字节约 0.63 ms（0.3.4 为 4.04 ms）。同一对话复用 `threadId`：首轮 2 次上游（建会话 + chat），后续轮 1 次（只发增量）；历史前缀不一致或 `unknown_session` 才新建会话并全量重发。

## 许可

MIT，见 `LICENSE`。
