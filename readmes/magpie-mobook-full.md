# magpie-mobook-full

**Version: 0.9.5**

> **Unreviewed build** — this package is not in the community `registry.json` and has not been reviewed
> by the magpie-community maintainers; Magpie finds it through the GitHub topic `magpie-plugin` and
> lists it as an unreviewed community plugin.

MoBook / 书灵墨宝 (`mobook.me`) **subscription** provider for Magpie and OpenCode, and the **full variant**
of the community package `@magpie-community/opencode-mobook-auth` (`mobook`): sign-in, chat, models, the
usage card and the daily check-in are the same build. What it adds is **growth-plan task automation** — a
background runner that joins and completes the growth-plan task list, and the `mobook_task_status`
(read-only) and `mobook_tasks` (start the run) agent tools.

> It claims provider id `mobook`, so do **not** install it together with the community package: two
> plugins on the same provider id collide in Magpie. Use one of the two.
>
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
| Check-in | daily check-in; the activity map is checked first, so the punch-in conversation only runs when today is not active yet (can be switched off); auto-claims the 7/14/28-day streak (连续活跃) rewards the server marks claimable |
| Heartbeat | posts the same /collab-notify/heartbeat the site collaboration panel sends, **off by default** (option `heartbeat`); one bounded run per daily check-in — 10 beats a minute apart — online status only (no conversations, no ink drops) |
| Agent tools **(full build only)** | `mobook_task_status` (read-only) and `mobook_tasks` (background runner, easiest-first, human-like waits, JSONL log) — the growth-plan task automation this variant adds |

## Install

```
magpie plugin add github:dolacmeo/magpie-mobook-full   # or: magpie plugin add /path/to/magpie-mobook-full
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

The SMS code is requested in the **web app scope only (appId 40)**, the same scope the sign-in page uses — this build does not switch scopes to dodge the check. When MoBook's `/user/verifyConfig` reports `captchaEnable: true`, the plugin cannot show the Aliyun slider: it opens https://mobook.me and tells the user to finish the slider there, then paste the **whole Cookie** (`_tk=…; _uid=…`) back (the Whole Cookie route; that route never needs a captcha).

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
  first and falls back to the desktop scope.
- A credential saved without a key is not a user problem: the plugin fetches the key on first use,
  caches it in memory for 10 minutes and retries that request. A failed attempt is not retried for 60 s.
  Only when the key still cannot be read does a request say so.
- Ordinary requests carry **no** `deviceId`; only the phone route sends one, to register itself.
- Device identity is local only:
  - **Phone**: a stable 43-character `deviceToken` derived from the phone number; the client name is
    `DESKTOP-` plus the first 7 hex digits of `MD5(uid)`; the client list is read first and a client
    with that name is reused (one is registered only when no such client exists).
  - **Cookie / imported client state**: reuse only — no `deviceId`, no bot creation, no change to the
    existing sign-in. Importing reuses the client's real `hardware.fingerprint` and hostname.
  - Hardware probing is cached per process and each command is capped at 6 s, so signing in does not
    stall on a slow machine.
- The bot lookup is cached in-process for 60 s, keyed by `(uid, appId, platform)`; registering a client
  clears it.
- `appId` is the product × client number every signed request carries: web `40`, Windows `200`, macOS
  `210`. The desktop client stores `110`, which `appIdForApi()` maps to `200`/`210`. Bots are scoped
  by it.
- Growth-plan state lives per account in the plugin's own directory
  (`<magpie config>/mobook-tasks/<uid>/`, or `~/.mobook-plugin/tasks/<uid>/` without magpie; a
  `~/.mobook-harness/mobook-tasks` left by older versions is copied over once): `run.lock` (exclusive
  create) keeps two runners apart, and `run.heartbeat` (every 15 s, stale after 90 s) decides whether one
  is still alive — not the PID, which the OS reuses.

## Client identity (`client_identity`, on by default)

MoBook's edge refuses `POST`s whose `User-Agent` contains `magpie/` (HTTP 405, measured 2026-12-24 on both
`model-gateway` and `api-gateway`; unrelated to the IP, the account, the model or the body size). With the
option on (the default) a chat request goes out the way the official desktop client's embedded DSH sends one:

- endpoint: the account API key's own `baseUrl` from `getApiKeyConfigDetail` (what the client's DSH uses),
  not `model-gateway`;
- headers: only `authorization`, `content-type`, `accept` and DSH's attribution `user-agent`
  (`deepseek-harness/<version> (+https://github.com/deepseek-ai/deepseek-harness) dsh-profile/mobook`);
  nothing the calling gateway adds is forwarded;
- body: pi-ai `openai-completions` fields only (`model`, `messages`, `stream`, `stream_options`, `store`,
  `max_completion_tokens`, `temperature`, `tools`, `tool_choice`, `stop`, `reasoning_effort`).

Images, TTS, ASR and the model list keep using `model-gateway` with the plugin's own headers, as the client
does. Turning the option off restores the previous behaviour (caller headers and body forwarded as-is,
`model-gateway`).

**Risk.** This makes requests look like the official client. If MoBook detects it, the account can be
restricted or suspended (other vendors' anti-proxy detection has already suspended accounts in this
community). Bump `DSH_VERSION` in `client-identity.mjs` (or set `MOBOOK_CLIENT_DSH_VERSION`) when the
desktop client updates its embedded DSH.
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
  approximate and reports no expiry at all: the grants that lapse soonest are the oldest ones,
  exactly the ones the cap drops, so a ledger read short of its cap cannot say when the credits
  run out, and an approximate expiry must not steer routing (#2077). The row is left out when the
  grants cannot account for the balance: a grant row that is still valid but carries no `batchId`,
  or an unexpired grant total below the balance.
- **充值/礼包** — grant batches that still have something left are merged into one row: it shows this
  pool's remaining points (the sum of the per-batch estimates, i.e. the account balance minus the
  gas-station daily-points part; daily check-in gifts do count toward this pool) and the earliest
  upcoming expiry. The estimates apply the balance latest-expiry first, because the platform spends
  the earliest-expiring batch first — checked against a real account's whole spend ledger
  (2026-12-11 snapshot: 7,939 rows in 7,636 events, no exception, and the remainder it leaves per
  batch adds up to the balance). The row says there is no recharge/gift available only when the pool
  is empty, the grant ledger was read in full, and the pool's own grant total (daily points
  excluded) either is zero or covers the balance; it is left out, never shown as a guessed 0, when a
  valid grant row carries no `batchId` or the read was truncated. A truncated read leaves the row
  out altogether: which batch the balance belongs to is unknown then, so the per-batch estimates
  and the expiry they carry are not said (#2077).
- **录音时长** — recording is free for 60 minutes per account, then 5 points per minute; the numbers
  come from the `录音时长消耗` rows in the ink-drop ledger.
- **活跃地图** — consecutive active days and makeup-card count; while growth-plan tasks are unfinished
  the row also carries `任务 x/y`.

## Check-in and the activity map

`auth.checkin` claims the daily check-in and **checks the activity map first**: when today is already
active the punch-in conversation is skipped (no ink drops spent). Otherwise it sends one short
conversation (`deepseek-v4-flash`, falling back to 快速/eco) with a 120 s timeout, deletes it and
confirms by polling `/activity/queryUserActiveList`. Option `skip_activity_chat` turns that conversation
off. When the background runner claimed the check-in first, the check-in thread re-reads the activity
and reports it as done.

After the daily check-in and the activity-map punch-in the hook auto-claims the **streak rewards** of the
growth-center activity map:
`/activity/queryUserActiveStat` gives the `userActiveStatId`, `/activity/queryUserActiveRewardList` lists
the 7 / 14 / 28-day tiers, and `/activity/redeemUserActiveReward` claims a tier. Only tiers the server
marks claimable (`status === 1`; 2 = redeemed, 3 = used) are claimed, in ascending order — the plugin
never manufactures activity (an active day = one ink-drop-consuming conversation that day). Ink drops
from a tier join the check-in `credit`; a tier that fails because another client claimed it first
counts as claimed, any other per-tier failure marks the whole check-in failed so the host retries
(the daily check-in itself is idempotent). When there is no daily check-in activity at all the streak
rewards still run (task sync and the punch-in conversation stay skipped). Claims are serialized per
account in-process, and the runner never claims them — runner and check-in are two processes and would
only double-claim.

`skip_activity_chat` only stops the plugin from *making* today active: claiming the rewards is not
affected — a tier that has become claimable is still claimed, the plugin just does not send the punch-in
conversation.

## Collaboration heartbeat

`POST /collab-notify/heartbeat` — the same heartbeat the site's collaboration panel sends when it
opens. It is **off by default** and is no longer an always-on timer: when enabled, the plugin fires one
bounded run **when you check in**. It reports online status only — no conversations, no ink drops.

- **When it runs** — only from the daily check-in. One run per account per day, so clicking check-in
  again the same day does not start a second run.
- **Cadence** — the first beat goes out immediately after the check-in completes, then once a minute
  for 10 beats in total (about 10 minutes).
- **How to turn it on / off** — option `heartbeat` under Settings › Plugins › Options, **off by
  default**. Turn it on to have the check-in send the burst; turn it off and the check-in sends nothing.
- **Failures and expiry** — an ordinary failure silently skips that beat; an expired sign-in stops the
  whole run.
- The run is fire-and-forget on `unref()`ed timers, so it never blocks the check-in or keeps the host
  process alive. What the server does with the heartbeat is not verified by the plugin; it runs around
  the check-in so a normal check-in is submitted while the account looks online and is not rejected as
  invalid. This heartbeat has nothing to do with the runner's `run.heartbeat` liveness file.
- **OpenCode 2.x** has no plugin-options UI, so the heartbeat is off there and cannot be turned on.

Check-in starts **two independent threads**: the flow above and the growth-plan runner (background, it
never blocks the check-in). The runner reads the task list first: when everything is claimed it records
`done.json` for the account and exits, and later check-ins skip the task thread for the rest of the day.

## Growth-plan tasks (agent tools)

Magpie exposes the tools as an MCP server at `http://127.0.0.1:3425/mcp/magpie/tools`; the two names are
`mobook_task_status` and `mobook_tasks`.

- `mobook_task_status` — read-only list of tasks, statuses and rewards, plus the tail of the last log.
- `mobook_tasks {actions:false}` — join unjoined tasks and claim finished rewards.
- `mobook_tasks {actions:true}` — hand the whole run to `task-runner.mjs` in the background. Actions run
  one at a time, easiest first. Each one: read progress → run → verify (6 × 10 s, claiming each round;
  one immediate re-run if it did not verify) → claim the reward, then clean up what this run created.
  The wait before the next action is that action's human minimum plus a random 15–30 s (check-in 3 s,
  activity chat 15 s, desktop 10 s, scheduled task 40 s, knowledge base 30 s, image note 35 s, recording
  note 30 s, skill 25 s, 25 s per expert); the last action has no following wait.
- Some actions temporarily install products (skills and the XHS expert) and uninstall them at the end;
  the scheduled task the run creates is deleted after its claim. Only free products are ever installed.
- A title match only picks the *most fitting* action. After planning, the runner checks that every
  automatable task was claimed by some action and adds a fallback for the ones it missed (rule 12: one
  message to an installed expert; rule 23: an image note), logging `plan/uncovered`.
- A JSONL log lives at `<magpie config>/mobook-tasks/<uid>/latest.jsonl` (`previous.jsonl` keeps the run
  before). When every task is claimed the runner writes `done.json`, so check-in skips it for the day.
- Failures are not swallowed: when an action cannot send its message the error is thrown, and an expired
  sign-in aborts the whole run instead of replaying every action with a dead credential.
- The runner runs **inside the plugin host** as a normal child process (`node task-runner.mjs <log>
  <heartbeat> --stdin`, not detached, no launcher scripts), so it stops when the host exits or is
  recycled — an accepted trade-off for this private build. The credential reaches it over **stdin as
  JSON** only: no `.cmd`/`.vbs`/`.ps1` files, no per-run credential file, no environment variable and
  nothing on the command line.

13 tasks across 9 rule types (12 / 13 / 14 / 15 / 17 / 18 / 19 / 22 / 23) can be automated. 小程序端墨宝对话
(16) needs WeChat and 审校批注送墨滴 (20) needs a human review pass; they are excluded from `任务 x/y`
and from `done.json`, so a day with only them left counts as done.

| # | Task | Rule | What the action does | Human min |
|---|---|---|---|---|
| 1 | 新建图片笔记体验AI总结 | 23 | uploads a 1px image and creates an IMAGE note (the server writes the summary) | 35 s |
| 2 | 新建录音笔记 | 23 | `recordNoteViaTranscript`: private OSS upload of an mp3 + a paragraph JSON, `durationMs` 330000 (5 min+), then one summary click; no streaming, no recording billing | 30 s |
| 3 | 试用个人知识库 | 22 | creates the personal knowledge base when the account has none (`createUpdateLibrary`, `bizType: KNOWLEDGE`), uploads a generated PDF and asks one `rag_chat` question tagged `knowledge_qa` | 30 s |
| 4 | 桌面端墨宝对话1次 | 15 | one desktop-scope conversation | 10 s |
| 5 | 设置定时任务 | 14 | `createCronTask` creates 「墨宝插件选题灵感日报」; the task is deleted after the claim | 40 s |
| 6 | 完成一次参考文献核查 | 13 | finds `reference-word-reviser`, installs it temporarily, sends one format check | 25 s |
| 7 | 完成一次体验文档对校技能 | 13 | `pdf-compare-unified`, sends two texts to compare | 25 s |
| 8 | 完成一次AI选题报告生成 | 13 | `book-proposal`, sends a topic request | 25 s |
| 9 | 使用3个技能 | 19 | fills up to three installed skills (installing free ones if needed) and runs each | 25 s each |
| 10 | 完成一次小红书图文笔记创作 | 12 | installs the dedicated 小红书图文笔记数字专家 (product 3366 → agent 22) and asks for an XHS note | 30 s |
| 11 | 使用3个专家 | 18 | sends to the tasks' `agentId`s, else to three installed experts | 75 s |
| 12 | 完成一次书稿审校 | 12 | shares the `reviser3` action: a manuscript PDF with typos, uploaded and sent to the review expert | 75 s |
| 13 | 使用审校专家3次 | 17 | the same review expert three times, each waiting for the answer to land | 75 s |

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
- Streak rewards are claimed only when the server marks a tier claimable (`status === 1`); the plugin
  never manufactures activity, so a tier that is not claimable yet is simply left for the next day.
  The shared `apiCall` only treats a response as a failure when `code !== 0` and `success !== true`, so
  a `code === 0` with `success === false` body is not detected as a failure (the shared `apiCall` is left
  untouched; both the heartbeat and the streak rewards are affected).
- The imported-client route keeps the desktop scope (`appId` 200), so its task list is the desktop
  catalog (12 automatable) while phone / Cookie accounts see the web one (15 tasks, 13 automatable).

## Tests

```
bun test   # 160 tests
```

## 中文

> **未审核构建**：本包不在社区 `registry.json` 里，也没有经过 magpie-community 维护者审核；magpie 靠 GitHub 主题 `magpie-plugin` 找到它，会显示为「未审核」的社区插件。

书灵墨宝（MoBook，`mobook.me`）的 Magpie / OpenCode **订阅**插件，社区插件 `@magpie-community/opencode-mobook-auth`（`mobook`）的**完整版**：登录、对话、模型、用量卡、每日签到与社区版同一份实现；多出来的是**成长计划任务自动化**——后台 runner 自动领取并完成任务清单，另带 `mobook_task_status`（只读）和 `mobook_tasks`（开始执行）两个智能体工具。

> provider id 仍是 `mobook`，**不要**和社区版同时安装（同一个 provider id 在 magpie 里会撞车），二选一。
>
> 非官方项目，与墨宝 / 数传集团无关；调用的是网站自己的接口，对方改版就可能失效。

### 功能总览

| 模块 | 能做什么 |
|---|---|
| 登录 | 手机号 + 短信验证码（**登记为一台客户端**，不顶网页端）、粘贴**整段 Cookie**（`_tk=…; _uid=…`，只给 `_tk` 会被拒绝）、导入本机客户端登录态 |
| 对话 | 走账号 API Key 的原生 OpenAI 兼容网关，真流式、带 token 用量 |
| 模型 | 网页在售 23 个，带真实倍率与实测上下文；选项可列出网关全部 62 个 id |
| 图片 | `mobook-image`（Doubao-Seedream-5.0-Pro），`/v3/images/generations` |
| 语音 | `mobook-tts`（Doubao Seed-Audio 1.0）走 `/v1/audio/speech`；转写走腾讯实时 ASR |
| 用量卡 | 未过期额度的墨滴用量 + 最近到期、充值/礼包合并行、录音时长与积分、活跃地图 |
| 签到 | 每日签到；先查活跃地图，今天还没活跃才发打卡对话（可关）；自动领取成长中心「活跃地图」的 7 / 14 / 28 天连续活跃奖励（只领服务端标成可领的档） |
| 心跳 | 发的是官网协作面板同一条 /collab-notify/heartbeat，**默认关闭**（选项 heartbeat）；只在每次打卡时触发一轮：10 拍、每分钟一拍，只上报在线状态（不产生对话、不花墨滴） |
| 智能体工具（仅完整版） | `mobook_task_status`（只读）、`mobook_tasks`（后台跑、从易到难、拟人等待、JSONL 日志）——完整版多出来的成长计划任务自动化 |

### 安装

```
magpie plugin add github:dolacmeo/magpie-mobook-full   # 或本机路径：magpie plugin add /path/to/magpie-mobook-full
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

发短信验证码只走**网页作用域（appId 40）**，与网页登录页完全同一条路——这个构建不会切到别的作用域去躲人机验证。当墨宝的 `/user/verifyConfig` 返回 `captchaEnable: true` 时：插件是纯 Node 环境弹不出阿里云滑块，会打开 https://mobook.me 让你在那里完成滑块，然后把**整段 Cookie**（`_tk=…; _uid=…`）粘回来（即「粘贴 Cookie」方式）；Cookie 方式永远不需要验证码。

三种方式都返回 oauth 形状的凭据（`access` = `_tk`、`refresh` = `''`、`expires`、`accountId` = 昵称、
`uid`）：宿主只对这个形状保留账号身份，两个账号能分开（`mobook` + `mobook#…`），后台续期也生效。
对话智能体固定是默认的「墨宝」（13）。

### 账号、API Key 与设备身份

- 登录后读 `/organization/getApiKeyConfigDetail`，把 `apiKey` / `apiKeyBaseUrl` / `apiKeyDefaultModel`
  存进凭据 metadata —— 这才打开原生网关（真流式 + token 用量）并解锁图片、TTS、ASR。
- Key 按 `_appId` 分作用域：新账号在网页端（40）下没有（`status -1`），桌面端（200 Windows / 210 macOS）
  下有。插件先按网页作用域取，取不到再换桌面作用域。
- 凭据里没有 Key 不是用户的问题：插件在首次用到时自动补取，内存里缓存 10 分钟并重试这一次请求；
  补取失败后 60 秒内不再重试。真的取不到，请求才会说明原因。
- 普通请求**不带** `deviceId`；只有手机号登录会带，用来登记客户端。
- 设备身份只记在本地：
  - **手机号**：`deviceToken` 由手机号派生（43 字符、跨机器恒定）；客户端名是 `DESKTOP-` 加
    `MD5(uid)` 的前 7 位十六进制；登录后先读客户端列表，有同名客户端就复用，没有才登记一台。
  - **粘贴 Cookie / 导入客户端**：只复用，不带 `deviceId`、不建 bot、不改动已有登录态；导入时沿用
    客户端真实的 `hardware.fingerprint` 与 hostname。
  - 硬件探测结果在进程内缓存，每条命令 6 秒超时，慢机器上登录不会卡住。
- bot 查询在进程内缓存 60 秒，键是 `(uid, appId, platform)`；登记客户端会清缓存。
- `appId` 是每个签名请求都带的“产品 × 接入端”编号：网页 `40`、Windows `200`、macOS `210`；
  桌面客户端存的 `110` 由 `appIdForApi()` 映射。bot 也按它分作用域。
- 成长计划状态按账号放在插件自己的目录（`<magpie 配置>/mobook-tasks/<uid>/`，没有 magpie 时
  `~/.mobook-plugin/tasks/<uid>/`；老版本的 `~/.mobook-harness/mobook-tasks` 会一次性复制过来）：
  `run.lock` 独占创建当锁，`run.heartbeat`（15 秒一次、90 秒过期）判活——不看 PID，因为 PID 会被回收再分配。

### 客户端身份（选项 `client_identity`，默认开）

墨宝的边缘会拒掉 `User-Agent` 里带 `magpie/` 的 POST（HTTP 405，2026-12-24 实测，model-gateway 与
api-gateway 都拦；与出口 IP、账号、模型、请求体大小无关）。选项打开时（默认），对话请求按官方桌面客户端
内置 DSH 的方式发出：

- 端点：账号 API Key 配置（`getApiKeyConfigDetail`）里的 `baseUrl`——客户端内置 DSH 用的就是它，不是 model-gateway；
- 请求头：只有 `authorization`、`content-type`、`accept` 与 DSH 的 attribution `user-agent`
  （`deepseek-harness/<版本> (+https://github.com/deepseek-ai/deepseek-harness) dsh-profile/mobook`），
  调用方网关带来的头一律不带；
- 请求体：只留 pi-ai `openai-completions` 的字段（`model`、`messages`、`stream`、`stream_options`、`store`、
  `max_completion_tokens`、`temperature`、`tools`、`tool_choice`、`stop`、`reasoning_effort`）。

图片、TTS、ASR 与模型目录仍走 model-gateway，用插件自己的头——与客户端一致。关掉选项即回到原样：
透传调用方的头与体、走 model-gateway。

**风险**：这是让请求看起来像官方客户端。墨宝若识别出来，账号可能被限制或封禁（社区里其它厂商的反代
检测已经封过号）。桌面客户端升级内嵌 DSH 后，请同步更新 `client-identity.mjs` 里的 `DSH_VERSION`
（或设 `MOBOOK_CLIENT_DSH_VERSION`）。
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
  （3 万条）时卡片会注明数字为近似，并且不报任何到期时间：最先到期的那几笔往往是最老的，
  正好被读取上限截掉，读不全的账本说不清额度什么时候作废，近似的到期不能拿去指挥路由（#2077）。
  获得流水里有未过期、却没有批次号的行，或未过期发放总额
  对不上余额时，这一行不出——不拿少算了发放的数字冒充。
- **充值/礼包**：把还有剩余的发放批次合并成一行，显示本池剩余（各批次估算剩余之和，含每日签到赠送；
  账户余额里的加油站今日积分部分不计入本池）与最近到期时间。估算按余额从晚到期到早到期回填：
  平台先扣最先到期的批次（已用一个真实账号的全部消耗流水核对：2026-12-11 快照 7939 行、7636 个
  事件，无一例外，回填出的各批次剩余之和等于余额）。
  只有池子为空、流水读全、且池子那部分的发放总额（不含今日积分）为零或不少于余额时才显示
  「暂无可用充值/礼包」；有未过期却没有批次号的获得行、或读取被截断时这一行不出，不拿 0 冒充。
  读取被截断时这一整行也不出：那时余额属于哪一笔无从得知，各批次的估算剩余与它们带来的到期
  都说不准，近似的账本不能指挥路由（#2077）。
- **录音时长**：账号累计免费 60 分钟，之后 5 积分/分钟；数字来自墨滴流水里的「录音时长消耗」。
- **活跃地图**：连续活跃天数与补登卡数量；成长计划没做完时这一行还会带 `任务 x/y`。

### 签到与活跃地图

`auth.checkin` 先签到，然后**先查活跃地图**：今天已经活跃就跳过打卡对话（不再花墨滴）；只有还没活跃时
才发一条短对话（`deepseek-v4-flash`，失败回退 **快速**/eco，超时 120 秒），对话随后删除，并轮询
`/activity/queryUserActiveList` 确认。选项 `skip_activity_chat` 可彻底关掉这条对话。后台 runner 先领掉
签到时，签到线程会复查并记成功。

每日签到与活跃打卡之后自动领取成长中心「活跃地图」的**连续活跃奖励**：`/activity/queryUserActiveStat` 拿到
`userActiveStatId`，`/activity/queryUserActiveRewardList` 列出 7 / 14 / 28 天三档，
`/activity/redeemUserActiveReward` 逐档领取。只领服务端标成可领的档（`status === 1`；2 = 已兑、
3 = 已用），按天数升序——插件不替用户制造活跃（活跃日 = 当天完成过一次消耗墨滴的对话），
还没到可领的档就留给第二天。档位发放的墨滴并入本次签到的 `credit`；某档报错但复查发现已被
别的端领走时记「已领取」不算失败，其余单档失败把整次签到记 failed（宿主会重试，每日签到本身幂等）。
当前没有进行中的签到活动时连续奖励照常领取（任务同步与打卡对话保持跳过）。领取按账号进程内串行，
也不放进 task-runner.mjs——runner 与签到线程是跨进程的两套，重复领取没意义。

签到现在会同时起**两个互不干扰的线程**：上面的签到流程，以及成长计划任务 runner（后台启动，不阻塞签到）。
runner 启动时先读任务清单：已经全部领取就写 `done.json` 并直接结束，当天后续签到看到缓存就不再起任务线程。

`skip_activity_chat` 只是让插件不再替你**制造**当天的活跃：不影响领取——已到期的可领档照领，
只是当天不再发打卡对话。

### 协作通知心跳

`POST /collab-notify/heartbeat` —— 与官网协作面板打开时发送的是同一条心跳。它**默认关闭**，也不再是
常驻定时器；开启后只在**打卡**时触发一次限时任务。只上报在线状态——不产生对话、不花墨滴。

- **什么时候跑**：只在每日打卡时触发；每个账号每天只跑一次，同一天重复打卡不会起第二轮。
- **节奏**：打卡完成后立刻发第一拍，之后每分钟一拍，共 10 拍（约 10 分钟）。
- **怎么开关**：设置 › 插件 › 选项里的 `heartbeat`，**默认关闭**；开启后打卡会发这一轮，关着时打卡不发。
- **失败与过期**：普通失败静默跳过这一拍；登录态过期会停掉整轮。
- 任务用 `unref()` 的定时器 fire-and-forget，不阻塞打卡，也不会吊住宿主进程。服务端拿心跳做什么插件
  未核实；它跟着打卡发，是为了让正常签到在账号显示在线时提交，避免被判为不合规。这条心跳与 runner 的
  `run.heartbeat` 判活文件无关。
- **OpenCode 2.x** 没有插件选项界面：心跳在那边默认关闭且无法开启。

### 成长计划任务（智能体工具）

magpie 把插件工具挂到内置 MCP 服务器 `http://127.0.0.1:3425/mcp/magpie/tools`，工具名是 `mobook_task_status`
和 `mobook_tasks`。

- `mobook_task_status`：只读列出任务、状态、奖励，附带上次运行日志尾部。
- `mobook_tasks {actions:false}`：补领未领取任务、领取已完成奖励。
- `mobook_tasks {actions:true}`：交给 `task-runner.mjs` 后台跑，按**从易到难**逐条执行：
  **读进度 → 运行 → 核验（6 × 10 秒、每轮补领一次，没核验到就立刻补跑一次）→ 先领取奖励 → 再清理本次产物**，
  相邻动作等待 = 该类动作的真人最快时间 + 15–30 秒随机（签到 3s、活跃对话 15s、桌面端 10s、定时任务 40s、
  知识库 30s、图片笔记 35s、录音笔记 30s、技能 25s、每个专家 25s），最后一个动作不等。
- 部分动作会临时安装产品（技能、小红书专家），结束时卸载；本次新建的定时任务领取后删除。临时安装只挑免费产品；小红书专用专家按任务要求安装（它的商品目录接口 `productType=EXPERT` 不可用，不再做价格拦截）。
- 标题只用来挑「更合适的做法」：规划后 runner 会检查每条可自动化任务是否都有动作认领，漏掉的补一个兜底动作
  （规则 12 用已装专家发一条、规则 23 建图片笔记），并在日志里 `plan/uncovered` 点名。
- 日志在 `<magpie 配置>/mobook-tasks/<uid>/latest.jsonl`（上一次留 `previous.jsonl`）；全部领完后写 `done.json`，
  当天签到就不再起任务线程。
- 失败不吞：动作发消息失败会抛出来；登录态失效时整轮立即中止，不再拿过期凭据把每个动作都跑一遍。
- runner 在**插件宿主内**作为普通子进程启动（`node task-runner.mjs <log> <heartbeat> --stdin`，不 detached、不写任何启动器脚本），宿主退出或被回收时它一起停——这是这个构建明确接受的取舍。凭据只经 **stdin 的 JSON** 交过去：没有 `.cmd`/`.vbs`/`.ps1`、没有 per-run 凭据文件、不走环境变量，也不上命令行。

可自动化的共 13 项任务、9 种规则类型（12 / 13 / 14 / 15 / 17 / 18 / 19 / 22 / 23）。小程序端对话（16）与
审校批注（20）是人工任务：不计入 `任务 x/y`、不写进 `done.json`，只剩它们时即视为今天完成。

| 顺序 | 任务 | 规则 | runner 动作做了什么 | 真人最快时间 |
| --- | --- | --- | --- | --- |
| 1 | 新建图片笔记体验AI总结 | 23 | 传一张 1px 图，`addNote` 建 IMAGE 笔记（服务端生成总结） | 35s |
| 2 | 新建录音笔记 | 23 | `recordNoteViaTranscript`：私有 OSS 上传 mp3 + 段落 JSON，`durationMs` 写 330000（满足 5 分钟以上），再点一次智能总结；不推流、不计费 | 30s |
| 3 | 试用个人知识库 | 22 | 账号没有个人知识库时先建一个（`createUpdateLibrary`，`bizType: KNOWLEDGE`），再传一份生成的 PDF，用 `rag_chat` + `knowledge_qa` 在库内提一次问 | 30s |
| 4 | 桌面端墨宝对话1次 | 15 | 用桌面作用域发一条对话 | 10s |
| 5 | 设置定时任务 | 14 | `createCronTask` 建一个名为「墨宝插件选题灵感日报」的定时任务；领取后删除 | 40s |
| 6 | 完成一次参考文献核查 | 13 | 找 `reference-word-reviser` → 临时安装 → 发一条格式核查 | 25s |
| 7 | 完成一次体验文档对校技能 | 13 | 找 `pdf-compare-unified` → 发两份文本对比 | 25s |
| 8 | 完成一次AI选题报告生成 | 13 | 找 `book-proposal` → 发选题请求 | 25s |
| 9 | 使用3个技能 | 19 | 用账号已装技能补足 3 个（不够就临时装免费技能），各跑一次 | 25s/个 |
| 10 | 完成一次小红书图文笔记创作 | 12 | 装专用的小红书图文笔记数字专家（产品 3366 → agent 22）并发一条小红书创作请求 | 30s |
| 11 | 使用3个专家 | 18 | 任务带 `agentId` 就按它发，否则用已装前 3 个专家各发一条并等回复 | 75s |
| 12 | 完成一次书稿审校 | 12 | 与第 13 条同一个 `reviser3` 动作：生成带错字的稿件 PDF → 上传 → 审校专家带附件发审校 | 75s |
| 13 | 使用审校专家3次 | 17 | 同一个审校专家带同一份稿件连发 3 次，每次等回答落地 | 75s |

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
- 连续活跃奖励只在服务端把档位标成可领（`status === 1`）时才领；插件不制造活跃，
  还没到可领的档就留给第二天。连续奖励只在 full 版有。
- 共享的 `apiCall` 只在 code !== 0 且 success !== true 时判失败：code === 0 且 success === false
  的响应不会被判为失败（未改共享的 apiCall；心跳与连续奖励都受影响）。
- 「导入本机客户端登录态」保留桌面作用域（`appId` 200），任务清单是桌面那份（12 条可自动化）；
  手机号 / Cookie 走网页作用域 40（15 条，其中 13 条可自动化）。这是服务端按 `_appId` 分区。

### 测试

```
bun test   # 160 个用例，约 2 秒
```
