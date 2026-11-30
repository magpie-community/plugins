# @magpie-community/opencode-mobook-auth

**Version: 0.9.1**

MoBook / 书灵墨宝 (`mobook.me`) **subscription** provider for Magpie and OpenCode: sign in with a phone
number and SMS code, with the whole site Cookie, or by importing the local desktop client's login state;
chat through the account's own API key; list the models with their ink-drop multipliers; claim the daily
check-in (with the activity map); and use image generation, TTS and realtime ASR.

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
| Check-in | daily check-in; the activity map is checked first, so the punch-in conversation only runs when today is not active yet (can be switched off) |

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
| Phone + SMS | no (`deviceToken` registers a client session) | reuses an existing client, registers one only when the list is empty |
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
apart (`mobook` + `mobook#…`) and its background renewal works on every route. The agent is always the
default 「墨宝」 (13).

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
    `DESKTOP-` plus the first 7 hex digits of `MD5(uid)`; the client list is read first and an existing
    client is reused (a client is registered only when the list is empty).
  - **Cookie / imported client state**: reuse only — no `deviceId`, no bot creation, no change to the
    existing sign-in. Importing reuses the client's real `hardware.fingerprint` and hostname.
  - Hardware probing is read-only (`Get-CimInstance`, no execution-policy change), cached per process,
    and each command is capped at 6 s, so signing in does not stall on a slow machine. When the probe
    fails or returns only placeholder serials, a random fallback seed is generated once and persisted
    under the plugin's own state directory; the derived fingerprint stays the same for that account on
    that machine instead of failing the sign-in.
- The bot lookup is cached in-process for 60 s, keyed by `(uid, appId, platform)`; registering a client
  clears it.
- `appId` is the product × client number every signed request carries: web `40`, Windows `200`, macOS
  `210` (standard edition `400`/`410`/`420`). The desktop client stores `110`, which `appIdForApi()`
  maps to `200`/`210`. Bots are scoped by it.
- The plugin keeps one piece of state per account in its own directory
  (`<magpie config>/mobook/<uid>/`, or `~/.mobook-plugin/state/<uid>/` without magpie): the day marker
  that makes the punch-in conversation happen at most once per Beijing day, and the device fallback seed.
  The marker is released when the conversation fails, so a later attempt that day can still retry.

## Models

- The catalog is the 23 models the site sells, each with its multiplier and a measured context window
  (1,048,576 for booksgpt / deepseek-v4-flash / deepseek-v4-pro; 983,616 for eco / ultra / qwen4-max /
  qwen3.8-* / qwen3.7-plus; 262,144 otherwise). The **output** limit is separate: 393,216 for booksgpt /
  deepseek-v4-flash / deepseek-v4-pro, 262,144 for doubao-seed-2-1-turbo, 131,072 for most, 65,536 for
  hy4 / hy4-flash.
- Option `show_all_models` lists all 62 gateway ids; historical aliases (`-l3`, `-unsafe`, old versions)
  fall back to 262,144 / 131,072 because they publish no multiplier or window.
- `mobook-image` is declared in `config.models` and `provider.models` with `modalities.output:["image"]`.
  A stock magpie build lists it in the chat list as well; filing it only under Settings › Models ›
  Images needs the host-side patch in `patches/draw_mobook.go`, which is not part of the installed
  binary. Generation works either way.
- `mobook-tts` stays a chat model because `/v1/audio/speech` routes by model.
- Both media models need the account API key; the plugin fetches it on first use.

## Usage card

- **墨滴用量** — `used = granted total of all non-expired batches − current balance`. The balance API
  returns exactly the sum of the remaining amounts of those batches, so the bar and the number always
  reconcile. `runsOutAt`/`runsOut` are the nearest upcoming expiry among batches that still have
  something left (every reward has its own 31-day validity, so this is not a calendar month). If the
  ledger exceeds the read cap (2400 rows per direction) the card says the numbers are approximate.
- **充值/礼包** — all pools merged into one row, with the earliest expiring batch as `runsOutAt`.
- **录音时长** — recording is free for 60 minutes per account, then 5 points per minute; the numbers
  come from the `录音时长消耗` rows in the ink-drop ledger.
- **活跃地图** — consecutive active days and makeup-card count.

## Check-in and the activity map

`auth.checkin` claims the daily check-in and **checks the activity map first**: when today is already
active the punch-in conversation is skipped (no ink drops spent). Otherwise it sends one short
conversation (`deepseek-v4-flash`, falling back to 快速/eco) with a 120 s timeout, deletes it and
confirms by polling `/activity/queryUserActiveList`. Option `skip_activity_chat` turns that conversation
off.

The punch-in conversation spends ink drops every time it runs, so a per-account day marker (Beijing
date) makes it happen at most once a day, even when check-in is called more than once. The marker is
released when the conversation fails, so the day can still be retried. A check-in that arrives after
the server-side claim re-reads the activity and reports it as already done instead of failing.

## Media

- **Images** — `POST /v3/images/generations` (no model field; returns `{model, data:[{url}]}`), mapped
  from the host's `/v1/images/generations`.
- **TTS** — `POST /v3/tts/create` with `seed-audio-1.0`; voices come from the API key's own
  `speaker_map` / `speaker_audio` / `mega_info`, so with none configured only the default voice works.
  The response MIME follows the requested format.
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
- The phone route is a desktop-style client registration, but every signed request it makes keeps the
  web scope (`_appId` 40): registering the device does not switch the request scope.

## Tests

```
bun test   # 74 tests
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
| 签到 | 每日签到；先查活跃地图，今天还没活跃才发打卡对话（可关） |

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
| 手机号（客户端登记） | 否 | 已有客户端就复用，没有才登记一台 |
| 粘贴 Cookie（会先打开登录页） | 否（纯复用） | 否 |
| 导入本机客户端登录态 | 否（复用客户端 botToken） | 否 |

发短信验证码走的是**网页端同一条路线（`_appId` 40）**。墨宝的 `/user/verifyConfig` 返回
`captchaEnable: true` 时网站要阿里云滑块：插件是纯 Node 环境弹不出来，于是明确说明并改走「粘贴整段
Cookie」（先打开 `https://mobook.me/login`，在那里完成滑块/登录后把 `_tk`、`_uid` 粘回来；Cookie 方式
永远不需要验证码）。插件**不会**随登录提交任何邀请码/渠道归属，也**不会**换作用域绕开站点的人机验证。

三种方式都返回 oauth 形状的凭据（`access` = `_tk`、`refresh` = `''`、`expires`、`accountId` = 昵称、
`uid`）：宿主只对这个形状保留账号身份，两个账号能分开（`mobook` + `mobook#…`），后台续期也生效。
对话智能体固定是默认的「墨宝」（13）。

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
    `MD5(uid)` 的前 7 位十六进制；登录后先读客户端列表，已有就复用（列表为空才登记一台）。
  - **粘贴 Cookie / 导入客户端**：只复用，不带 `deviceId`、不建 bot、不改动已有登录态；导入时沿用
    客户端真实的 `hardware.fingerprint` 与 hostname。
  - 硬件探测是只读的（`Get-CimInstance`，不改执行策略），结果在进程内缓存，每条命令 6 秒超时。
    探测失败或只拿到占位序列号时，插件会随机生成一个兜底种子并持久化在插件自己的状态目录，
    同一台机器上同一账号的指纹保持稳定，不会因为探测失败导致登录失败。
- bot 查询在进程内缓存 60 秒，键是 `(uid, appId, platform)`；登记客户端会清缓存。
- `appId` 是每个签名请求都带的“产品 × 接入端”编号：网页 `40`、Windows `200`、macOS `210`
  （标准版 `400`/`410`/`420`）；桌面客户端存的 `110` 由 `appIdForApi()` 映射。bot 也按它分作用域。
- 插件按账号只在**自己的目录**里留两样状态（`<magpie 配置>/mobook/<uid>/`，没有 magpie 时
  `~/.mobook-plugin/state/<uid>/`）：活跃打卡的按天标记，以及设备兜底种子。标记让打卡对话一天最多
  发一次；对话失败会释放标记，当天还能重试。

### 模型

- 目录是网页在售的 23 个模型，各带墨滴倍率（`0.03` = 0.03×）和实测上下文：booksgpt /
  deepseek-v4-flash / deepseek-v4-pro 是 1,048,576；eco / ultra / qwen4-max / qwen3.8-* / qwen3.7-plus
  是 983,616；其余按 262,144 兜底。**最大输出**是另一个数：booksgpt / deepseek-v4-flash /
  deepseek-v4-pro 是 393,216，doubao-seed-2-1-turbo 是 262,144，多数 131,072，hy4 / hy4-flash 是 65,536。
- 选项 `show_all_models` 打开后列出网关全部 62 个 id；历史别名（`-l3`、`-unsafe`、旧版本号）没有公开倍率，
  上下文按 262,144 / 131,072 兜底。
- `mobook-image` 在 `config.models` 与 `provider.models` 里都声明，带 `modalities.output:["image"]`。
  原版 magpie 里它也会出现在对话模型列表；要让它只进「设置 › 模型 › 图像模型」，需要宿主侧补丁
  `patches/draw_mobook.go`，而当前安装的 `magpie.exe` 没有这个补丁。补没补都不影响画图。
- `mobook-tts` 仍是对话模型，因为 `/v1/audio/speech` 按模型路由。
- 两个媒体模型都需要账号 API Key；插件会在首次用到时自动补取。

### 用量卡

- **墨滴用量**：已用 = **未过期批次的发放总和 − 账户当前余额**。余额接口返回的正好是这些批次的剩余之和，
  所以进度条与卡片上的数字天然对账。`runsOutAt`/`runsOut` 取还有剩余的未过期批次里最近的一个到期时间
  （每笔奖励各自 31 天有效，所以不是自然月）。流水超出读取上限（每方向 2400 条）时卡片会注明数字为近似。
- **充值/礼包**：所有池子合并成一行，`runsOutAt` 用最早作废的那一笔。
- **录音时长**：账号累计免费 60 分钟，之后 5 积分/分钟；数字来自墨滴流水里的「录音时长消耗」。
- **活跃地图**：连续活跃天数与补登卡数量。

### 签到与活跃地图

`auth.checkin` 先签到，然后**先查活跃地图**：今天已经活跃就跳过打卡对话（不再花墨滴）；只有还没活跃时
才发一条短对话（`deepseek-v4-flash`，失败回退 **快速**/eco，超时 120 秒），对话随后删除，并轮询
`/activity/queryUserActiveList` 确认。选项 `skip_activity_chat` 可彻底关掉这条对话。

打卡对话每发一次就花墨滴，所以按账号记一个**北京日期**的当天标记：同一天最多发一次；对话失败会释放
标记，当天还能重试。签到若被别人先领掉，会复查并记成功，而不是报「签到请求失败」。

### 媒体

- **图片**：`POST /v3/images/generations`（无 model 字段，回 `{model, data:[{url}]}`），由宿主的
  `/v1/images/generations` 映射过来。
- **TTS**：`POST /v3/tts/create`（`seed-audio-1.0`）；音色来自 API Key 自己的 `speaker_map` /
  `speaker_audio` / `mega_info`，没有配置时只有默认音色。返回的 MIME 按请求的 format 标。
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
- 手机号登录虽然按桌面客户端登记设备，但它发出的每个签名请求都保持网页作用域（`_appId` 40）：
  登记设备不会切换请求作用域。

### 测试

```
bun test   # 74 个用例，约 2 秒
```
