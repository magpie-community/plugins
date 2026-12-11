# @magpie-community/opencode-mobook-auth

**Version: 0.9.4**

MoBook / 书灵墨宝 (`mobook.me`) **subscription** provider for Magpie and OpenCode: sign in with a phone
number and SMS code, with the whole site Cookie, or by importing the local desktop client's login state;
chat through the account's own API key; list the models with their ink-drop multipliers; claim the daily
check-in; and use image generation, TTS and realtime ASR.

> Unofficial. Not affiliated with MoBook / 数传集团. It calls the same web APIs the site itself calls,
> so a change on their side can break it.

## Features

| Area | What it does |
|---|---|
| Sign-in | phone + SMS code (registered as a **client** via `deviceToken`, so a signed-in page or device is never signed out); paste the **whole Cookie** (`_tk=…; _uid=…`, a bare `_tk` is refused); import the local desktop client's login state |
| Chat | native OpenAI-compatible chat through the account's API key (`model-gateway`), with real streaming and token usage |
| Models | the 23 models the site sells, with real multipliers and measured context windows; an option also lists the gateway's 62 ids |
| Images | `mobook-image` (Doubao-Seedream-5.0-Pro) on `/v3/images/generations` |
| Speech | `mobook-tts` (Doubao Seed-Audio 1.0) on `/v1/audio/speech`; `/v1/audio/transcriptions` through Tencent realtime ASR |
| Usage card | ink-drop usage over non-expired batches with the nearest expiry, recharge/gift pools, recording minutes + points, activity-map streak + makeup cards |
| Collaboration | one bounded heartbeat run per daily check-in (option `heartbeat`, off by default): 10 beats a minute apart in the background; online status only — helps a normal check-in not be rejected as invalid |
| Check-in | daily check-in (claim only — no conversation is sent); the usage card still shows the read-only activity-map streak |

## Install

```
magpie plugin add @magpie-community/opencode-mobook-auth
magpie plugin on mobook
```

Then sign in under Settings › Providers › 书灵墨宝 MoBook. The plugin fetches the account-level API key
itself, so the native gateway, images, TTS and ASR work without the desktop client.

## Sign-in

| Route | Signs out a signed-in page/device? | Adds a registered device? |
|---|---|---|
| Phone + SMS | no (`deviceToken` registers a client session) | reuses a client with the plugin's generated name, registers one only when no such client exists |
| Whole Cookie (opens the sign-in page first) | no (pure reuse) | no |
| Imported local client state | no (reuses the client's bot token) | no |

The SMS code is requested in the **web scope (`_appId` 40)**, the same route the login page uses. When
MoBook's `/user/verifyConfig` reports `captchaEnable: true` the site wants its Aliyun slider: the plugin is a
plain Node process and cannot render it, so it says so explicitly and switches to the Whole Cookie route
(opens `https://mobook.me/login`, the user signs in there and pastes `_tk` / `_uid`; that route never needs a
captcha). The plugin does **not** submit any invite/referral channel with the login and does not change the
request scope to get around the site's verification.

All three routes return the same oauth-shaped credential (`access` = `_tk`, `refresh` = `''`, `expires`,
`accountId` = nickname, `uid`). The host keeps `accountId`/`uid` only for that shape, so two accounts stay
apart (`mobook` + `mobook#…`); background renewal can use the stored `botToken` when one is available.
The agent is always the default 「墨宝」 (13).

## Accounts, API key and device identity

- After sign-in the plugin reads `/organization/getApiKeyConfigDetail` and stores `apiKey` /
  `apiKeyBaseUrl` / `apiKeyDefaultModel` in the credential metadata. That is what turns the native
  gateway on (streaming + token usage) and unlocks images, TTS and ASR.
- The key is scoped by `_appId`: a fresh account has no key under the web client (40, `status -1`) but
  does have one under the desktop client (200 Windows / 210 macOS). The plugin asks in the web scope
  first and falls back to the desktop scope **for reading the key only**.
- A credential saved without a key is not a user problem: the plugin fetches the key on first use,
  caches it in memory for 10 minutes and retries that request. A failed attempt is not retried for 60 s.
  Only when the key still cannot be read does a request say so.
- Ordinary requests carry **no** `deviceId`; only the phone route sends one, to register itself.
- Device identity is local only:
  - **Phone**: a stable 43-character `deviceToken` derived from the phone number; the client name is
    `DESKTOP-` plus the first 7 hex digits of `MD5(uid)`; the client list is read first and a client
    with that name is reused (one is registered only when no such client exists).
  - **Cookie / imported client state**: reuse only — no `deviceId`, no device registration, no change
    to the existing sign-in.
  - No hardware is probed: the plugin reads no serial numbers or hardware UUIDs, and nothing about the
    machine is sent anywhere.
- The bot lookup is cached in-process for 60 s, keyed by `(uid, appId, platform)`; registering a client
  clears it.
- `appId` is the product × client number every signed request carries: web `40`, Windows `200`, macOS
  `210`. The desktop client stores `110`, which `appIdForApi()` maps to `200`/`210`. Bots are scoped
  by it.

## Models

- The catalog is the 23 models the site sells, each with its multiplier and a context window
  (1,048,576 for booksgpt / deepseek-v4-flash / deepseek-v4-pro and the Kimi K3 series / GLM-5.x models;
  983,616 for eco / ultra / qwen4-max / qwen3.8-* / qwen3.7-plus; 1,000,000 for minimax-m3; 960,000 for
  hy4 / hy4-flash; 262,144 for the doubao-seed-* models and kimi-k2.7-code). The **output** limit is separate: 393,216 for booksgpt /
  deepseek-v4-flash / deepseek-v4-pro, 262,144 for doubao-seed-2-1-turbo, 131,072 for most, 65,536 for
  hy4 / hy4-flash.
- Context windows were verified against the mobook gateway itself and the vendors' docs (2026-12-10),
  because the desktop-client config understates several models at 262,144 and the gateway's model
  list repeats those numbers. Sending a ~1.5M-token filler through magpie makes the upstream state
  its cap in the error: eco / ultra / qwen* cap input at 983,616, booksgpt / deepseek-v4-* at 1,048,576
  total, hy4 / hy4-flash at 960,000 input tokens, and kimi-k3.1-pro-highspeed at 1,048,576. Where the
  upstream gives no number (kimi-k3, the doubao-seed-* models, minimax-m3) or the account ran out of
  credit mid-test (glm-5.2, glm-5.3, kimi-k2.7-code), the vendor's published spec is used instead:
  Moonshot's parameter table lists the K3 series at 1M tokens and kimi-k2.7-code at 256K (its Kimi Code
  table gives K3 and K2.8 Preview as exactly 1,048,576), Zhipu's docs give GLM-5.2 / GLM-5.3 /
  GLM-5.3-Flash a 1M-token context, MiniMax's M3 page says up to 1M tokens, and the Doubao Seed 2.0/2.1
  family is specified at 256K. kimi-k3.1-pro, glm-5.3-flash and minimax-m4 also accepted over 1,000,000
  prompt tokens through the gateway with the needle recalled correctly, which matches those specs.
  Models not in the 23 (minimax-m4, glm-5.4) get the same treatment via `CONTEXT_OVERRIDES` in
  `models.mjs` when they enter through the live list or show-all; everything else keeps the defaults.
- Option `show_all_models` lists all 62 gateway ids; historical aliases (`-l3`, `-unsafe`, old versions)
  fall back to 262,144 / 131,072 because they publish no multiplier or window.
- `mobook-image` is declared in `config.models` and `provider.models` with `modalities.output:["image"]`;
  generation works through the plugin's `/v3/images/generations` mapping.
- `mobook-tts` stays a chat model because `/v1/audio/speech` routes by model.
- Both media models need the account API key; the plugin fetches it on first use.

## Usage card

- **墨滴用量** — `used = granted total of all non-expired batches − current balance`. The current
  balance comes straight from `/point/getUserPointAccount` and is the remainder the card shows; the
  spend ledger is not read. The nearest expiry comes from the grant records (each grant has its own
  expiry — daily 加油站 points about a day, gift/recharge batches longer — so this is not a calendar
  month). If the grant ledger exceeds the read cap (30,000 rows) the card says the numbers are
  approximate. The row is left out when the grants cannot account for the balance: a grant row that
  is still valid but carries no `batchId`, or an unexpired grant total below the balance.
- **充值/礼包** — grant batches that still have something left are merged into one row: it shows this
  pool's remaining points (the sum of the per-batch estimates, i.e. the account balance minus the
  gas-station daily-points part; daily check-in gifts do count toward this pool) and the earliest
  upcoming expiry. The estimates apply the balance latest-expiry first, because the platform spends
  the earliest-expiring batch first — checked against a real account's whole spend ledger
  (2026-12-11 snapshot: 7,939 rows in 7,636 events, no exception, and the remainder it leaves per
  batch adds up to the balance). The row says there is no recharge/gift available only when the pool
  is empty, the grant ledger was read in full, and the pool's own grant total (daily points
  excluded) either is zero or covers the balance; it is left out, never shown as a guessed 0, when a
  valid grant row carries no `batchId` or the read was truncated.
- **录音时长** — recording is free for 60 minutes per account, then 5 points per minute; the numbers
  come from the `录音时长消耗` rows in the ink-drop ledger.
- **活跃地图** — consecutive active days and makeup-card count.

## Check-in

`auth.checkin` claims the daily check-in (`/activity/dailyCheckin`) and reports the ink drops it got.
Nothing else is sent: no conversation, no activity-map punch-in. The usage card still shows the
read-only activity-map streak and makeup cards.

A check-in that arrives after the server-side claim (or after another click) re-reads the activity and
reports it as already done instead of failing.

## Collaboration heartbeat

`POST /collab-notify/heartbeat` — the same heartbeat the site's collaboration panel sends when it
opens. It is no longer an always-on timer, and it is **off by default**: when enabled, the plugin
fires one bounded run **when you check in**.

- **When it runs** — only from the daily check-in. One run per account per day, so clicking check-in
  again the same day does not start a second run.
- **Cadence** — the first beat goes out immediately after the check-in completes, then once a minute
  for 10 beats in total (about 10 minutes).
- **Parallel, non-blocking** — the run is fire-and-forget: the check-in result returns at once and the
  beats continue in the background on their own `unref`'d timers, so they never keep the host process
  alive.
- **Turning it on / off** — Settings › Plugins › Options › `heartbeat`, **off by default**. When it is
  off, the check-in does not start a run; turn it on to have the check-in send the 10-minute burst.
- **Failures and expiry** — an ordinary send failure is skipped silently for that beat; when the
  sign-in is expired the whole run stops.
- **Server purpose** — the plugin has not verified what the service does with this heartbeat; it only
  reports online status and sends no conversation or ink drops. It runs around the check-in so a normal
  check-in is submitted while the account looks online, which keeps the service from treating it as an
  invalid check-in.
- **OpenCode 2.x** — the 2.x adapter passes no `magpie`, so there is no plugin-options UI: the heartbeat
  is off there and cannot be turned on.

## Media

- **Images** — `POST /v3/images/generations` (usually no model field; a specific gateway model id is
  passed through; returns `{model, data:[{url}]}`), mapped from the host's `/v1/images/generations`.
- **TTS** — `POST /v3/tts/create` with `seed-audio-1.0`; the request carries the host's
  `references[].speaker` voice id, and the response MIME follows the requested format. The plugin does
  not publish a voice list, so the gateway's default voice is used unless a voice id is supplied.
- **ASR** — `POST /media/startRealtimeTranscription` (provider tencent) returns a signed
  `wss://asr.cloud-rtc.com/…`; 1280-byte frames of 16 kHz/16-bit mono PCM, an end instruction, only
  final sentences kept. WAV is decoded in the plugin, anything else goes through the local `ffmpeg`
  (asynchronously, with a size cap and a 10-minute timeout). A timeout or early close is an explicit
  error, never a silent partial transcript; the server session is stopped on every exit path.

## Limits

- When the account has no API key the chat runs on MoBook agent sessions: no tool calls, no image
  input, no multimodal output. Images need the native gateway; the plugin fetches the key and retries,
  and only if no key can be obtained does it say so.
- One web session per account. The phone route registers a client (`deviceToken`) instead of replacing
  the web sign-in; Cookie and imported-client routes only reuse; desktop clients each hold their own bot
  token.
- Recording: 60 free minutes per account, then 5 points per minute, 3 hours per recording.
- The phone route keeps the web scope (`_appId` 40) for sign-in and ordinary requests; only the
  device registration (`getBotListV3` with `deviceId`/`botName`) runs in the desktop scope (`200`/`210`).
- The collaboration heartbeat is off by default (option `heartbeat`) and no longer always-on: when
  enabled, one bounded run per daily check-in. The first beat goes out right after the check-in, then
  once a minute for 10 beats (about 10 minutes), in parallel with the check-in (fire-and-forget,
  `unref`'d timers). It only reports online status and stops the run when the sign-in is expired.
- `apiCall` treats a response as failed only when `code !== 0` **and** `success !== true`, so a
  `code === 0` / `success === false` response is not treated as a failure (the shared `apiCall` is unchanged).

## Tests

```
bun test   # 89 tests
```

## 中文

书灵墨宝（MoBook，`mobook.me`）的 Magpie / OpenCode **订阅**插件，面向出版编辑场景的 AI 平台。

### 功能总览

| 模块 | 能做什么 |
|---|---|
| 登录 | 手机号 + 短信验证码（**登记为一台客户端**，不顶网页端）、粘贴**整段 Cookie**（`_tk=…; _uid=…`，只给 `_tk` 会被拒绝）、导入本机客户端登录态 |
| 对话 | 走账号 API Key 的原生 OpenAI 兼容网关，真流式、带 token 用量 |
| 模型 | 网页在售 23 个，带真实倍率与实测上下文；选项可列出网关全部 62 个 id |
| 图片 | `mobook-image`（Doubao-Seedream-5.0-Pro），`/v3/images/generations` |
| 语音 | `mobook-tts`（Doubao Seed-Audio 1.0）走 `/v1/audio/speech`；转写走腾讯实时 ASR |
| 用量卡 | 未过期额度的墨滴用量 + 最近到期、充值/礼包合并行、录音时长与积分、活跃地图 |
| 协作通知 | 每次打卡触发一轮限时心跳（`POST /collab-notify/heartbeat`，选项 `heartbeat` **默认关闭**）：开启后打卡立刻一拍、之后每分钟一拍、共 10 拍（约 10 分钟），后台并行；只上报在线状态：不发对话、不耗墨滴，用来避免正常签到被判不合规 |
| 签到 | 每日签到（只领取，不发对话）；用量卡上仍显示只读的活跃地图 |

### 安装

```
magpie plugin add @magpie-community/opencode-mobook-auth
magpie plugin on mobook
```

然后在 设置 › 供应商 › 书灵墨宝 MoBook 登录。插件自己取账号级 API Key，所以原生网关、图片、TTS、ASR
都不需要桌面客户端。

### 登录

| 方式 | 会顶掉已登录页面/设备 | 会新增登记设备 |
|---|---|---|
| 手机号（客户端登记） | 否 | 有同名客户端就复用，没有才登记一台 |
| 粘贴 Cookie（会先打开登录页） | 否（纯复用） | 否 |
| 导入本机客户端登录态 | 否（复用客户端 botToken） | 否 |

发短信验证码走的是**网页端同一条路线（`_appId` 40）**。墨宝的 `/user/verifyConfig` 返回
`captchaEnable: true` 时网站要阿里云滑块：插件是纯 Node 环境弹不出来，于是明确说明并改走「粘贴整段
Cookie」（先打开 `https://mobook.me/login`，在那里完成滑块/登录后把 `_tk`、`_uid` 粘回来；Cookie 方式
永远不需要验证码）。插件**不会**随登录提交任何邀请码/渠道归属，也**不会**换作用域绕开站点的人机验证。

三种方式都返回 oauth 形状的凭据（`access` = `_tk`、`refresh` = `''`、`expires`、`accountId` = 昵称、
`uid`）：宿主只对这个形状保留账号身份，两个账号能分开（`mobook` + `mobook#…`）；凭据里有
`botToken` 时后台续期可用。对话智能体固定是默认的「墨宝」（13）。

### 账号、API Key 与设备身份

- 登录后读 `/organization/getApiKeyConfigDetail`，把 `apiKey` / `apiKeyBaseUrl` / `apiKeyDefaultModel`
  存进凭据 metadata —— 这才打开原生网关（真流式 + token 用量）并解锁图片、TTS、ASR。
- Key 按 `_appId` 分作用域：新账号在网页端（40）下没有（`status -1`），桌面端（200 Windows / 210 macOS）
  下有。插件先按网页作用域取，取不到再换桌面作用域——**只为读 Key**，不改变请求作用域。
- 凭据里没有 Key 不是用户的问题：插件在首次用到时自动补取，内存里缓存 10 分钟并重试这一次请求；
  补取失败后 60 秒内不再重试。真的取不到，请求才会说明原因。
- 普通请求**不带** `deviceId`；只有手机号登录会带，用来登记客户端。
- 设备身份只记在本地：
  - **手机号**：`deviceToken` 由手机号派生（43 字符、跨机器恒定）；客户端名是 `DESKTOP-` 加
    `MD5(uid)` 的前 7 位十六进制；登录后先读客户端列表，有同名客户端就复用，没有才登记一台。
  - **粘贴 Cookie / 导入客户端**：只复用，不带 `deviceId`、不登记设备、不改动已有登录态。
  - 不做任何硬件探测：不读序列号 / 硬件 UUID，也不会把机器信息发到任何地方。
- bot 查询在进程内缓存 60 秒，键是 `(uid, appId, platform)`；登记客户端会清缓存。
- `appId` 是每个签名请求都带的“产品 × 接入端”编号：网页 `40`、Windows `200`、macOS `210`；
  桌面客户端存的 `110` 由 `appIdForApi()` 映射。bot 也按它分作用域。

### 模型

- 目录是网页在售的 23 个模型，各带墨滴倍率（`0.03` = 0.03×）和上下文：booksgpt /
  deepseek-v4-flash / deepseek-v4-pro 与 Kimi K3 系列 / GLM-5.x 是 1,048,576；eco / ultra /
  qwen4-max / qwen3.8-* / qwen3.7-plus 是 983,616；minimax-m3 是 1,000,000；hy4 / hy4-flash 是
  960,000；doubao-seed-* 与 kimi-k2.7-code 是 262,144。**最大输出**是另一个数：booksgpt /
  deepseek-v4-flash / deepseek-v4-pro 是 393,216，doubao-seed-2-1-turbo 是 262,144，多数 131,072，
  hy4 / hy4-flash 是 65,536。
- 选项 `show_all_models` 打开后列出网关全部 62 个 id；历史别名（`-l3`、`-unsafe`、旧版本号）没有公开倍率，
  上下文按 262,144 / 131,072 兜底。
- `mobook-image` 在 `config.models` 与 `provider.models` 里都声明，带 `modalities.output:["image"]`；
  画图经插件的 `/v3/images/generations` 映射。
- `mobook-tts` 仍是对话模型，因为 `/v1/audio/speech` 按模型路由。
- 两个媒体模型都需要账号 API Key；插件会在首次用到时自动补取。

### 用量卡

- **墨滴用量**：已用 = **未过期批次的发放总和 − 账户当前余额**。**剩余墨滴直接取
  `/point/getUserPointAccount`**，不再读消耗流水逐批倒推；到期时间取自「获得」流水
  （每笔发放各自到期：今日积分约 1 天，礼包/充值更长，所以不是自然月）。获得流水超出读取上限
  （3 万条）时卡片会注明数字为近似。获得流水里有未过期、却没有批次号的行，或未过期发放总额
  对不上余额时，这一行不出——不拿少算了发放的数字冒充。
- **充值/礼包**：把还有剩余的发放批次合并成一行，显示本池剩余（各批次估算剩余之和，含每日签到赠送；
  账户余额里的加油站今日积分部分不计入本池）与最近到期时间。估算按余额从晚到期到早到期回填：
  平台先扣最先到期的批次（已用一个真实账号的全部消耗流水核对：2026-12-11 快照 7939 行、7636 个
  事件，无一例外，回填出的各批次剩余之和等于余额）。
  只有池子为空、流水读全、且池子那部分的发放总额（不含今日积分）为零或不少于余额时才显示
  「暂无可用充值/礼包」；有未过期却没有批次号的获得行、或读取被截断时这一行不出，不拿 0 冒充。
- **录音时长**：账号累计免费 60 分钟，之后 5 积分/分钟；数字来自墨滴流水里的「录音时长消耗」。
- **活跃地图**：连续活跃天数与补登卡数量。

### 签到

`auth.checkin` 只领取每日签到（`/activity/dailyCheckin`）并报告领到的墨滴；不发任何对话、不做活跃地图打卡。
用量卡上的「活跃地图」仍是只读展示。

签到若被别人先领掉，会复查并记成功，而不是报「签到请求失败」。

### 协作通知心跳

`POST /collab-notify/heartbeat` —— 与官网协作面板打开时发送的是同一条心跳。它不再是常驻定时器，且
**默认关闭**；开启后只在**打卡**时触发一次限时任务。

- **什么时候跑**：只在每日打卡时触发；每个账号每天只跑一次，同一天重复打卡不会起第二轮。
- **节奏**：打卡完成后立刻发第一拍，之后每分钟一拍，共 10 拍（约 10 分钟）。
- **并行、不阻塞**：任务 fire-and-forget——打卡结果立即返回，心跳在后台用自己的 `unref` 定时器继续跑，
  不会吊住宿主进程。
- **怎么开关**：设置 › 插件 › 选项里的 `heartbeat`，**默认关闭**；关着时打卡不会起心跳，需要时手动开启。
- **失败与过期**：普通发送失败只跳过这一拍；登录态过期时整轮停止。
- **服务端用途**：插件没有核实服务端拿这条心跳做什么；它只上报在线状态，不发对话、不产生墨滴。
  它跟着打卡发，是为了让正常签到在账号显示在线时提交，避免服务端把签到判为不合规而拒绝。
- **OpenCode 2.x**：2.x 适配器不传 `magpie`，没有插件选项界面，心跳在那边默认关闭且无法开启。

### 媒体

- **图片**：`POST /v3/images/generations`（通常不带 model 字段；指定具体网关模型 id 时原样透传；
  回 `{model, data:[{url}]}`），由宿主的 `/v1/images/generations` 映射过来。
- **TTS**：`POST /v3/tts/create`（`seed-audio-1.0`）；请求里带宿主选的 `references[].speaker`
  音色 id，返回的 MIME 按请求的 format 标。插件不提供音色列表，未指定音色 id 时用网关默认音色。
- **ASR**：`POST /media/startRealtimeTranscription`（provider tencent）回带签名的 `wss://asr.cloud-rtc.com/…`；
  每帧 1280 字节、16 kHz/16 bit/单声道 PCM，发 end 指令结束，只收整句。WAV 插件自己解，其它格式走本机
  `ffmpeg`（异步、有大小上限与 10 分钟超时）。超时或提前关闭一律显式报错，不返回半截文本；任何退出路径都会
  在服务端 stop 会话。

### 已知限制

- 没有 API Key 时对话走墨宝智能体会话：没有工具调用、没有图片输入、没有多模态输出。带图片需要原生网关，
  插件会自动补取 Key 再重试，真的取不到才报错。
- 网页会话同一账号同时只有一个。手机号登录登记为客户端（`deviceToken`），不会替换网页端登录态；
  粘贴 Cookie 与导入本机客户端只复用；每台桌面客户端各自持有 botToken，可同时存在多个。
- 录音：账号累计免费 60 分钟，之后 5 积分/分钟，单条上限 3 小时。
- 手机号登录的登录与普通请求保持网页作用域（`_appId` 40）；只有登记客户端的那几次
  `getBotListV3`（带 `deviceId` / `botName`）走桌面作用域（`200`/`210`）。
- 协作通知心跳默认关闭（选项 `heartbeat`），只在打卡时触发：开启后打卡立刻发一拍，之后每分钟一拍、共 10 拍
  （约 10 分钟），与打卡并行（fire-and-forget，定时器 `unref`）。每个账号每天一次；只上报在线状态，
  普通发送失败静默跳过，登录态过期时整轮停止。
- `apiCall` 只在 `code !== 0` **且** `success !== true` 时判为失败，所以 `code === 0` / `success === false`
  的响应不会被判为失败（未改共享的 `apiCall`）。

### 测试

```
bun test   # 89 个用例，约 2 秒
```
