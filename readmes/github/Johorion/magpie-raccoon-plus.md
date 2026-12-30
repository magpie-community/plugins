## 0.2.41 · 按官方 box-agent 自动压缩上下文

- 预算公式纠正为官方 `box_agent/config.py` 的 `derive_context_token_limit`：`reserve = min(max_output_tokens, 20_000)`，`inputBudget = floor((context_window - reserve) * 0.8)`；`limit.input` 同步更新（256k/80k → 188,800，512k/100k → 393,600）。
- 估算达到预算（`>= inputBudget`）时自动压缩历史，不再直接 400：保留最近最多 5 个完整轮次/约 15,000 tokens（工具调用与结果作为一组），旧历史调用同一模型生成 `<summary>` 续接摘要，摘要消息替换旧历史并附上最多 10,000 tokens 的旧用户消息原文。
- 摘要失败时本地回退：按完整工具轮次从旧到新裁剪到预算内，并插入截断提示；最后一条消息本身仍超预算时才本地 400。
- 摘要结果按旧历史前缀 + 模型缓存复用；`RACCOON_CONTEXT_COMPACT=0` 关闭自动压缩（保留本地 400 闸门），`RACCOON_CONTEXT_GUARD=0` 关闭整套上下文机制。
- 回归：新增 `context-compaction.test.mjs` 7 项；全套 360 项 `bun test --max-concurrency 1` 全过。

## 0.2.31 · 上下文长度对齐官方客户端 + 本机风控闸门

- 起因：商汤会悄悄改模型的上下文长度，第三方客户端若还按旧长度发请求，会被判成非官方调用（200109）。本版把限额的来源收回到官方桌面端 1.3.7 的同一套规则。
- 官方默认：目录里没写限额时，`contextWindow = 256_000`、`maxTokens = 80_000`（官方 `shared/client/hosted-model-limits.js`）；输入预算按 `derive_context_token_limit`：有输出上限 `floor((context - output) * 0.9)`，没有则 `floor(context * 0.8)`。
- 目录解析：`params.context_window` / `params.max_tokens` 优先，缺失才用官方默认 `256k/80k`（旧的 200k/64k 兜底已删）。静态回退表对齐官方目录快照（2026-12-27）：多数模型 512k/100k，flash-lite 262,144/65,536，GLM-5.3 1,000,000/100,000；补齐 Kimi-K3.2-Flash、DeepSeek-V4.1-Flash-1214、GLM-5.4。
- 模型列表新增 `limit.input`（如 256k/80k → 158400），宿主与官方 box-agent 用同一输入预算裁剪上下文。
- 目录缓存 TTL 改为 30 秒，聊天下一次请求就能读到商汤静默改过的长度。
- 上下文闸门：估算输入（messages、tools、图片 payload 不计 base64、每图 4096 tokens）超过当前目录模型预算时，本地 400 `context_length_exceeded` 并提示 `/compact`，不把这次调用发给商汤；缓存判超会先重读一次目录再拦。`RACCOON_CONTEXT_GUARD=0` 可关。
- 回归：新增 `context-guard.test.mjs` 9 项，全套 328 项（`bun test --max-concurrency 1`）全过。

## 0.2.30 · 流式超时、429 静默期、报错带模型 id

- 流式不再无限等：聊天流按「首包 120 秒 / 包间空闲 300 秒」卡（`RACCOON_STREAM_FIRST_MS`、`RACCOON_STREAM_IDLE_MS` 可改），超时往流里补一条 `upstream_timeout` 错误帧再补 `data: [DONE]`，客户端能看到原因而不是一直转圈；长回答只要还在吐 token 就不会被总时长掐断。
- 429 静默期：上游 429 只要在 `Retry-After` 里点明了等待时长，这个账号就在本地被按住同样久（封顶 30 分钟），期间直接回 `account_cooldown` 不发上游；没点名等待的 429 原样透传，交给宿主路由判断。200109 仍走原来的三小时。
- 报错带模型 id：非 2xx 响应带 `x-magpie-error-model` 头，JSON 体顶层与 `error.model` 补上模型 id；`200114`（403 全拒）与 `1000007`（积分不足）在商汤原话前补一句能读懂的中文。
- 请求体兜底：无参数工具的 `parameters: {}` 补成 `{"type":"object","properties":{}}`（商汤会 400 掉整轮）；`max_tokens` / `max_completion_tokens` / `max_output_tokens` 超过目录给该模型的上限时压回上限（商汤回 2013）。
- 脱敏兜底：错误与日志里多盖一层 `sk-` / `pk-` / `rk-` 前缀 key、`AIza` Google key、`access_token=` / `password=` 这类参数对。
- 回归：`raccoon.test.mjs` 300 项 + 新增 `stream-guard.test.mjs` 19 项，共 319 项全过（`bun test --max-concurrency 1`）。并发跑时 `checkin single-flights…` / `onboarding settlement…` 两项偶发时序失败，串行稳定通过。

## 0.2.29 · 对齐官方桌面端 1.3.7 + IAM 掉登录修复

- 聊天身份：`@raccoon/office-desktop`、`desktop-windows-x64`、`v1.3.7`、`official`、OS 版本；保留 OpenAI Python 2.8.0 / CPython 3.12.13。
- 非聊天原生 API 改为独立官方身份：`X-Client-Name: raccoon-work`、`X-Client-Platform: desktop-windows|desktop-macos|desktop-linux`、`X-Client-Version: 1.3.7`（无 v）、`X-Client-Page: background`；不再套用 chat 的 package/arch/channel/OS 头，也不伪造 device/runtime 头。
- 掉登录修复：IAM token 不走 legacy `/refresh`；`user_info` 返回 200901 时 `POST /api/web/auth/v1/iam/confirm {}` 并用同一 bearer 重试一次；IAM 登录码交换接受无 refresh token 并丢弃旧 refresh；legacy refresh 升级为 IAM 后清空 refresh；refresh 继续携带被替换 access token 的 Authorization Bearer。
- 本机离线回归：`raccoon.test.mjs` 159 pass / 0 fail（863 expect），全套 300 pass / 0 fail。线上风控命中率与生产 IAM 200901 仍待部署后观察。

## 0.2.27 · 非聊天 API 补上官方客户端身份头（防风控 200109）

按 2026-12-18 的修复思路（另一台机 0.1.34 上的同款补丁），给所有非聊天请求补上 `clientIdentityHeaders()`：

- 新增 `clientIdentityHeaders(plat, arch)`：`x-client-name: @raccoon/office-desktop`、`x-client-platform: desktop-windows-x64`、`x-client-version: v1.3.3`、`x-client-channel: official`、`x-client-os-version: systemVersion()`。
- 套用：`apiGetJson`（usage / bills / setting_info / onboarding）、`accountPhoneOf` 的 `/api/web/auth/v1/user_info`、`readCatalog` 的 `/model_catalog`、`signInAfterChat401` 的 `user_info`；`desktopHeaders()` 同源。
- `apiGetJson` 对 `extraHeaders` 做大小写不敏感覆盖：`mobileHeaders()` 的 `X-Client-Platform: app-android` / `X-Client-Version: v1.0.3` 不再和桌面头拼成逗号列表。
- 聊天请求与登录 / 刷新接口保持原样。
## 0.2.26 · 对齐官方客户端 1.3.3 的登录自动续期

参考 `商汤小浣熊` 官方 Electron 客户端 1.3.3 的 `accountState.js` / `accountRequests.js`：

- `POST /api/web/auth/v1/refresh` 除了 body `{refresh_token}`，还要带 `Authorization: Bearer <被替换的 accessToken>`（官方 `request('refresh', {refresh_token}, token(accessToken))`）。只发 body 的旧写法会被答 `authorization verify failed`，登录态被误判成过期。
- `tokenNeedsRefresh`: JWT `exp` 距今 ≤300 秒就该续期（插件的 `refreshLead` 5 分钟已同此）。
- 业务码 200003 / 200009 属未授权；200901–200905 属服务错误（不判过期）。
- 客户端身份头对齐 1.3.3：`X-Client-Name: raccoon-work`、`X-Client-Platform: desktop-macos|desktop-windows|desktop-linux`、`X-Client-Version: 1.3.3`、`X-Client-Page: background`；chat 的 `x-client-version: v1.3.3`。
# magpie-raccoon-plus（商汤小浣熊 Magpie 插件）

OpenCode & Magpie provider plugin for **SenseTime Raccoon (`xiaohuanxiong.com`)**, published as **`magpie-raccoon-plus`**.

## Install

In Magpie, open **Plugins → Discover**, search for **`magpie-raccoon-plus`**, or install it from the terminal:

```sh
magpie plugin add github:Johorion/magpie-raccoon-plus
```

The provider keeps the protocol ID `raccoon`, so existing Raccoon account records and routes can be reused. After installation, sign in and enable **automatic check-in** on the provider's account card. The claim worker runs in a headless browser by default.

This independent package is created and maintained by johorion under the MIT License. Copyright (c) 2026 johorion. It is not published by SenseTime.

## 每账号出口 IP（Cliproxy）

打开插件的「小浣熊积分趋势」页面，展开 **出口 IP / Cliproxy**，填写 HTTP(S) 或 SOCKS5 主机、端口、基础用户名、密码、地区和 1–120 分钟 sticky 时长后保存。也可使用 `RACCOON_CLIPROXY_MODE`、`RACCOON_CLIPROXY_HOST`、`RACCOON_CLIPROXY_PORT`、`RACCOON_CLIPROXY_USERNAME`、`RACCOON_CLIPROXY_PASSWORD`、`RACCOON_CLIPROXY_REGION`、`RACCOON_CLIPROXY_STICKY_MINUTES`、`RACCOON_CLIPROXY_SESSION_SEED` 配置。

- 按稳定 UID 生成确定且互不相同的 `sid`，同一 UID 换 Token 后不变；不同 UID 不共享会话。`sid` 使用 Cliproxy 官方前端相同的 8 位长度和 57 字符字母表，并由 HMAC 确定性映射。`sessionSeed` 首次保存时在本机生成并保留，不在页面回显。
- 模型聊天、模型目录、Token 刷新、额度/账单查询和签到浏览器使用同一账号、同一 sticky 用户名。地区示例为 `Rand` 或 `US_DE_SG_BR`。
- 代理连接或认证失败会明确报错，**不会静默回退直连**。选择 `off` 才恢复宿主原有的代理/直连行为。
- 密码仅保存于本机插件选项；Playwright 的 `server` 不嵌账号密码，诊断、趋势 JSON 和公开状态不输出完整认证代理 URL。
- Chromium 不支持带用户名密码的 SOCKS5。签到使用 `SOCKS5` 时，插件为该账号启动一个仅监听 `127.0.0.1` 随机端口的临时 HTTP 中继，把网页及 HTTPS `CONNECT` 隧道转发到同一认证 SOCKS5 会话；中继随浏览器关闭并释放连接。接口读取仍走原有 `proxy-agent`，不会经中继绕过失败封闭。
- 按 Cliproxy 官方规则，同一 `sid` 只在设定时长内保持出口，到期会自动切换；它不是永久固定 IP。需要长期固定地址时应使用静态 ISP 产品。保存插件选项会重载插件宿主，但不会重启 Magpie 主进程。

## 自动签到与香港出口实测

默认仍是纯自动滑块，不弹手动窗口。`0.2.23` 修复了滑块 `1000201` 后 SDK 隐藏旧滑块、却无法再次领取的问题：重建同一 CAPTCHA 会话并重新触发官方按钮，继续复用原 claim token。

2026-12-16 已用一个未签到账号通过香港 Cliproxy SOCKS5 出口真实领取每日 `+300`。此前一次 `1000201` 和一次代理 `Socket closed` 已记录；不将其解释成所有账号都能通过风控。

## Development

```sh
bun install
bun test
node claim-worker.browser.smoke.mjs
node points-page.browser.smoke.mjs
```

The browser smoke test uses an existing Edge installation on Windows and Chrome elsewhere. Set `RACCOON_TEST_BROWSER_EXECUTABLE_PATH` or `RACCOON_TEST_BROWSER_CHANNEL` to select another installed browser. Unit tests use local fixtures and do not require a Raccoon account.

## Features

- **Per-account Cliproxy exits**: the plugin page configures HTTP(S) or SOCKS5 with a region and 1–120 minute sticky duration. A stable per-UID HMAC session id uses Cliproxy's official eight-character length and 57-character alphabet, and is shared by chat, catalog, token renewal, usage/billing reads and the claim browser. Chromium cannot authenticate SOCKS5 directly, so the claim worker creates an account-scoped HTTP relay on a random loopback port for that browser and closes it with all of its connections. API reads keep using `proxy-agent`. Proxy failures fail closed instead of silently using a direct connection; credentials stay out of the browser server URL, trend data and diagnostics. Sticky sessions are not a guarantee of a permanent IP.
- **Sign-in methods**:
  1. Browser OAuth with automatic loopback return: confirm authorization in the browser; no desktop client or pasted code is needed.
  2. Manual callback URL / token fallback (paste `office-raccoon://auth/callback?code=...`, or raw JWT `access_token` / JSON token pair).
  3. Raccoon desktop live session reuse (strictly read-only, reading the `auth.json` the desktop app keeps — `<profile>/agent/config/auth.json` in current builds, where the profile is `~/Library/Application Support/office-raccoon` on macOS and `%USERPROFILE%\.office-raccoon` on Windows, and `~/.box-agent/config/auth.json` in older ones — without writing or spending desktop refresh tokens). A desktop seat keeps the token it was signed in with on its own record, so it is never answered with, and never reports, another account's credentials or credits; once its own token is refused or runs out it asks to be signed in again. The app's own refresh token is still never spent.
- **Token renewal**: single-flight proactive refresh for compatible browser logins. Tokens issued by `/iam` do not go to the legacy refresh endpoint.
- **Sign-in state**: missing authorization, an ambiguous 401, an unsupported refresh endpoint, generic parameter errors and blocked requests do not expire an account. With the plugin loaded, Magpie receives HTTP 424 and `kept` for missing chat authorization instead of an account-retryable 401. An explicit browser credential refusal is checked against `user_info`, including its business status and `needs_relogin`. A fresh balance returns `renewed`; a cached balance returns `kept`. Disabling the plugin removes these safeguards.
- **Dynamic model catalog & credit rates**: `/api/web/llm/v2/model_catalog` supplies the public IDs, limits, capabilities and multipliers. Catalog and chat reads share a ten-minute cache. Empty or failed lists are marked as fallback, never padded with a synthetic model. An exact ID wins over its `-p` alias when matching thinking levels. Catalog multipliers are retained as metadata, never converted into per-request debits.
- **Usage & allowances**: reports available credits, unexpired grant bills, daily expiration timestamps, and Pro/Free subscription plans. The **Daily pool** window (`daily_points`: 300 credits granted per day, each slice lasting 7 days) reads used / limit like every other window (`334 / 1,800`). Its limit is the face value of the unexpired daily grants in the income bills, so on a day whose grant isn't claimed yet it is six grants (1,800), not seven; when the bills can't account for the pool (unread, a full page, or `daily_points` over every live grant listed) it falls back to the vendor's 2,100. It carries the next expiry date with what will lapse then: what the soonest grant still holding credits holds, not its face value. The bills give no remainder, so spending is taken to draw on the grant that expires first, and the pool's balance sits in the grants that expire last; a grant spent to 0 is passed over. It is a detail (`aside`): once the pool is used up the account goes on spending its other credits, so the aggregate Credits window beside it is what routing judges the account by, and it carries the same next expiry, so the credits that lapse first are still spent first. When the bills can't settle the total, Credits is the balance itself. When `/points/v1/balance` answers 403 and the balance comes from `setting_info`, there is no `daily_points` there: the card then shows Credits alone.
- **Point pools & actual consumption**: reads `daily_points`, `monthly_points`, `reward_points`, `topup_points`, `enterprise_topup_points`, and `total_chargeable_points` without losing decimal values. Multiple pools appear as WorkBuddy-style detail windows while the aggregate **Credits** window remains the routing window. A Credits used / limit window is emitted only when a complete income-bill read accounts for the current balance; `total_chargeable_points` and balance high-water marks are not treated as allowance limits. **Points spent** comes only from real negative `/points/v2/bills?type=all` rows, deduplicated by bill id and grouped by product/business type; the usage read covers the newest 100 rows and is explicitly marked `fetched range` when more rows remain. Its today / seven-day totals carry separate coverage flags, so a truncated read cannot masquerade as a complete time window.
- **Automatic daily credits with CAPTCHA**: the check-in reads `daily_point_claim` when `setting_info` is available, opens Raccoon's official web claim flow in a headless browser, dismisses its update/feature-tour overlays, runs its Aliyun CAPTCHA 2.0 SDK, and completes `prepare → captcha_param → daily-claim` with bounded slider retries. The browser keeps its installed Edge/Chrome version but replaces the automation-only `HeadlessChrome` UA token with `Chrome`; live failures before that correction were rejected by the CAPTCHA service. A recognized WAF 403 from `setting_info` no longer disables check-in: the official `prepare` response becomes the daily-state authority, and an already claimed day returns `done` without sending another claim. When `setting_info` or today's income bills prove the day claimed, no browser is launched, including when the other endpoint hits WAF. CAPTCHA initialization settles for 2.0–2.5 seconds before the verification click. Concurrent checks share one claim. By default, an explicit slider/CAPTCHA rejection only schedules an automatic retry: no headed window or manual card action appears. Setting `RACCOON_MANUAL_CLAIM=1` enables the optional small headed verification window and its card action; the manual path never drags the slider and waits up to ten minutes. Automatic retries back off per account from 30 minutes to 1, 2 and 4 hours; three different accounts rejected consecutively open a 30-minute global circuit. The circuit check, browser run and result accounting occupy the same production queue critical section, so already queued accounts cannot bypass it. Additional-service-terms consent stays manual and has no automatic retry timer. Existing account records keep their original ids and credentials.
- **Daily check-in & desktop/mobile onboarding grants**: supports Magpie automatic daily check-in (`+300` credits/day, where Raccoon still grants them on its own) and independent desktop and Android first-login claims. Normally the check-in calls `setting_info`, which the vendor's clients call on opening; under a recognized WAF block it uses the official claim `prepare` state instead. Without a definitive manual-claim state, income bills decide the result: a grant bill that is new reads claimed, a `daily_grant` created today (Beijing day) reads done, and none today reads "今日每日积分未入账" (not done), asked again in 30 minutes. Bills that can't be read read failed, tried again later, never done (#1809). The bills are read from `/points/v2/bills` (`type=income`, page by page through `next_cursor`), where the vendor's desktop client reads them; `/points/v1/bills` answers 403 to oauth sign-ins and is only asked when v2 refuses (#1833).
- **Volcengine WAF failover**: API, model, token-refresh, and chat requests recognize only the observed empty HTTP 403 with `X-TT-System-Error: 3` or `Proxy-Status: 9999999403061000`, then retry the same request on `www.xiaohuanxiong.com` ↔ `xiaohuanxiong.com`. The working origin is cached per API family for 10 minutes; ordinary application 401/403 responses are never retried on another host. Concurrent usage reads share one flight, a full WAF failure backs that account off for 60 seconds, and a WAF-refused v2 bills read does not fan out into known-refused v1 bill fallbacks. Successful balance reads are never cached, so a fresh balance change is not hidden.
- **No fabricated progress during bill/WAF outages**: when income bills cannot establish the total, **Credits** stays a balance-only routing window. Existing Magpie balance history remains available to the explicitly labelled observation trend, but a historical high balance is never used as the denominator of an allowance percentage. Real grant bills restore a used / limit window only after a complete read can settle the total, and **Points spent** still comes only from real negative bill rows.
- **Last observed during a total WAF outage**: if both balance endpoints and both site origins are refused, the same history supplies the latest balance as a stale, balance-only window with `stale: true` and the source timestamp in `observedAt`; it never presents that cached reading as a fresh balance, an allowance, or new consumption. An account with no usable balance history still reports the real HTTP error.
- **One CAPTCHA browser at a time**: production daily-claim workers are serialized across accounts, while independent check-in API reads and same-account single-flights retain their existing behavior. Backoff/circuit admission and failure accounting are serialized with the worker, preventing a concurrent batch from queueing more browsers after the circuit opens. This prevents a fleet of accounts from opening dozens of simultaneous CAPTCHA browsers or amplifying rejected validations when automatic check-in is enabled.
- **An account Raccoon restricted**: a chat refused with code `200109` (HTTP 429, "检测到异常调用或非官方客户端访问，账号已临时限制使用，限制将在几小时后自动解除，期间不支持提前恢复") goes back as a 429 in Raccoon's words with `resets_at` 3 hours on in the error and `Retry-After: 10800`, so magpie rests that account for 3 hours instead of asking it again a minute later (#1839). The restriction is Raccoon's and can't be lifted sooner from here. Any other 429 goes on as Raccoon said it.
- **The desktop client's request headers** ([#2290](https://github.com/magpie-community/plugins/issues/2290)): a chat goes with the headers Raccoon's desktop client 1.3.0 sends its chats with (its bundled agent's openai-python 2.8.0: `User-Agent: AsyncOpenAI/Python 2.8.0` and the `X-Stainless-*` headers, and the client's `x-client-name`, `x-client-platform` (`desktop-macos-arm64`), `x-client-version` (`v1.3.0`), `x-client-os-version` and `x-client-channel: official`), and none of the host's or the agent's own (an agent's User-Agent, its SDK's headers).
- **Response model**: when JSON or SSE reports a different public ID in the catalog, keep that ID, including on a later usage-only frame. Internal names are mapped back to the last public ID or the requested model for client compatibility.
- **Per-request points from the real bill**: a service-provided `usage.credit` is passed through unchanged, including zero and decimal values. When it is omitted, the plugin associates the request's `<session>:<turn>` with the desktop debit rows in `/points/v2/bills`, sums distinct `bill_id` values, and adds the resulting `usage.credit` before the response finishes. The default wait is 8 seconds (`RACCOON_BILL_CREDIT_TIMEOUT_MS`, capped at 30 seconds); `RACCOON_BILL_CREDIT=0` disables this lookup. A missing, ambiguous, refused or late bill leaves the response unchanged rather than inventing a charge. Historical rows are not backfilled.
- **Points dashboard & daily bills**: the plugin records each successful available-points reading, including accounts with allowance windows, in its local `raccoon-points-history.json`. It also merges Magpie's existing `balance-history.json`, matching account keys case-insensitively, so an upgrade does not start with an empty chart or count the same account twice. Readings coalesce into fixed five-minute buckets, and the account picker keeps the complete account list after a selection. Aggregate history starts only when every selected account has a reading; adding an account therefore cannot draw a false top-up. The dashboard shows a 30-day balance curve, a seven-day least-squares projection, recent 24-hour/seven-day percentages, the aggregate check-in state and a scrollable per-account check-in table. Its daily bar chart and Beijing-day summary total actual negative bill rows and `daily_grant` credits. Existing balance history is reused; daily bill snapshots start accumulating after this version reads usage, with incomplete days explicitly shaded and labelled rather than filled with estimates. Serialized per-UID writes preserve concurrent account updates; only bill ids, timestamps, decimal points and business types are stored in `raccoon-daily-stats.json`. The page renders one inline dashboard without a nested iframe, so Magpie's `frame-src 'none'` cannot block it. It loads a live `trend.js` data script instead of relying on WebView `fetch`; its CSP denies all `connect` requests. The optional loopback preview service listens on `127.0.0.1:34783` by default, and the plugin option `port` can move it. No credential is exposed to the page. The page and sidebar use the included `ui/raccoon.svg` icon instead of the host's fallback page glyph.
- **Conversation and turn headers**: every chat request names its conversation (`X-RACCOON-Session-ID`) and turn (`X-RACCOON-Turn-ID`) the way the desktop client does. The session is the host's own when it names one; otherwise it is derived from the account and the conversation's first user message, so every turn of that conversation sends the same id.
- **The card's name**: the account's own phone number (`138****8000`), read once per token from `/api/web/auth/v1/user_info` with the JWT the sign-in holds. `accountId` stays the account's identity (the JWT's `Raccoon-pu-<uuid>`, or the desktop app's name) — magpie keys the user's own name for the account, its proxy, model picks and a gateway key's list by it, so it never changes. The card shows usage's `user`, which is the phone once a sign-in or renewal has read it. A failed read changes nothing and never costs a sign-in.

## Onboarding settlement & claim boundaries

- Each platform's grant is attempted independently. A confirmed `granted: false` is settled too; a failed or malformed response stays retryable without blocking the other platform. The displayed reward uses the response's `popup.points` (including decimals), or the actual new reward bill when available — it never assumes `3000` when the amount is omitted.
- Settlements are persisted after each task in `raccoon-onboarding.json`, beside `raccoon-top-balance.json` (or beside the file named by `RACCOON_TOP_BALANCE_FILE`). The key is the account's stable UID; same-token legacy hashes and the old desktop-only flag migrate to it. A shared display name does not merge two accounts. A write failure retains the in-memory settlement to avoid immediately repeating a successful claim, surfaces a warning, and retries persistence on a later check-in.
- Reconciling responses with new income bills is deliberately conservative. When a bill has explicit desktop/mobile attribution, that platform is not counted twice. Without that evidence, the plugin reports the attributable bill total as a **lower-bound estimate**, rather than adding both the response and a potentially identical bill. For example, two confirmed `3000` responses plus a daily `300`, but only one unattributed new desktop bill, report `3300` with an estimate notice, **not an exact receipt of `6300`**. The other response may still have been credited; the available evidence cannot settle its exact total.
- CAPTCHA attempts have bounded slider retries, retain diagnostic attempt records, and retain the manual claim action after browser, network, SDK, or validation failures. An automatic `1000201` now keeps the CAPTCHA instance and claim token while waiting up to 20 seconds for the official SDK's secondary challenge, instead of failing before its slider appears. The real Aliyun SDK was inspected, isolated Chromium scenarios passed, and earlier installed versions completed real account check-ins, including a daily `+300` claim and mobile first-login grants. That does not prove every CAPTCHA branch or every account, nor is it live validation of the new retry/circuit state machine. See [RISK-CONTROL.md](RISK-CONTROL.md) for the protocol/rate-limit split and [CLAIM-VALIDATION.md](CLAIM-VALIDATION.md) for the verified cases and remaining checks.

## Automatic claim runtime

`playwright-core` is installed with the package and drives an existing Edge or Chrome installation; no browser binary is downloaded. Windows defaults to headless Edge, other platforms to Chrome. Optional environment variables:

With `RACCOON_MANUAL_CLAIM=1`, the card's **Verify & claim daily credits** action opens the plugin's small verification window directly; the default automatic-only mode has no button. If the official SDK reports a rejected verification, the same window stays open and shows **Retry verification**. A `1000201` retry keeps the current CAPTCHA instance and claim token; vendor refresh codes and expired tokens obtain a fresh token. Only success, closing the window, the overall timeout, or a non-retryable error ends the manual session. Consecutive expired-token responses are limited to one re-prepare, just as in the automatic flow. A startup failure after the manual browser process launches but before its page is ready gets one bounded retry after one second; later CAPTCHA/network/business errors do not use that startup retry. An explicit card click bypasses automatic backoff/circuit admission but still uses the single global browser queue.

- `RACCOON_AUTO_CLAIM=0`: disable automatic claiming and retain the manual card action.
- `RACCOON_MANUAL_CLAIM=1`: enable the optional small user-verification window and manual card action after an explicit CAPTCHA rejection; both are off by default.
- `RACCOON_HEADLESS=0`: show the claim browser for diagnostics.
- `RACCOON_BROWSER_CHANNEL=chrome` or `RACCOON_BROWSER_EXECUTABLE_PATH`: select another browser.
- `RACCOON_PLAYWRIGHT_MODULE`: use an alternate Playwright module path.
- `RACCOON_CLAIM_ORIGIN`: override the claim site (the proven default is `https://xiaohuanxiong.com`).
- `RACCOON_MAIN_SITE_URL` / `RACCOON_FALLBACK_SITE_URL`: override API origins; setting only the main origin disables implicit dual-host failover.

## Thinking levels

The vendor does not read OpenAI's `reasoning_effort`. It reads a private field,
`raccoon_thinking_level`, whose values are `level_1` ... `level_5`, and **each model
publishes only some of them** — `sn-qwen4-max` has `level_1/3/5`,
`sn-sensenova-6-8-flash-lite` has `level_1/2/4/5`. The catalog says which
(`params.raccoon_thinking`, with the vendor's own labels), and this plugin reads
it from there rather than guessing.

An effort name maps to the level of the same number; a level the model does not
publish rounds **up** to the next one it does, and only at the top does it fall
back to the highest available:

| effort | level | 强度 |
|---|---|---|
| `minimal` | `level_1` | Minimal · 最低 |
| `low` | `level_2` | Low · 低 |
| `medium` | `level_3` | Medium · 中 |
| `high` | `level_4` | High · 高 |
| `max` | `level_5` | Max · 最高 |
| `off` | — | off · 关闭（仅当模型 `can_disable`） |

On a model that publishes `level_1/3/5` this becomes `minimal→1`, `low→3`,
`medium→3`, `high→5`, `max→5`; on `level_1/2/4/5` it becomes `1, 2, 4, 4, 5`.
The effort name itself is never forwarded — the vendor reads it as a different
knob and thinks *less* when it sees one.

`off` is not a value the vendor honours: it does not stop a model that thinks by
default (measured on `sn-deepseek-v4-1-flash-1017`: `raccoon_thinking_level: "off"`
gave 452 reasoning tokens against 409 with no field at all). So `off` sends no
level and lets the model's own default stand — that turns thinking off for a model
whose catalog default is `off` (`sn-qwen4-max`, `sn-sensenova-6-8-flash-lite`) and
leaves a model that thinks anyway thinking.

### Reasoning-alias compatibility

Separate from thinking levels: on the chat-completions path (streaming or not),
for the exact ids `sn-sensenova-6-8-flash-lite`, `sn-sensenova-6-8-flash` and
`sn-sensenova-6-8-flash-p`, the plugin deletes `reasoning` only from an
`assistant` message that also carries `reasoning_content`, keeping
`reasoning_content` (magpie#7668). A lone `reasoning` is real thinking text and
is kept; user/tool messages, other models and other paths pass through untouched.

## 中文

magpie-raccoon-plus（商汤小浣熊 / SenseTime Raccoon / `xiaohuanxiong.com`）OpenCode & Magpie 提供商插件。显示名为 **magpie-raccoon-plus**，内部协议 ID 仍为 `raccoon`，因此现有账号、路由和凭据标识无需修改。

### 功能特性

- **多种登录方式**：
  1. 浏览器 OAuth 授权登录：确认授权后自动返回，无需安装官方桌面客户端，也无需输入短信验证码或粘贴网页地址。
  2. 手动回调 / Token 备用入口：粘贴 `office-raccoon://auth/callback?code=...` 完整回调链接，或 `access_token` / JSON；普通授权网页地址和单独授权码不能代替完整回调。
  3. 直接只读复用本机商汤小浣熊客户端实时登录态（客户端保存的 `auth.json`：新版在客户端配置目录下的 `agent/config/auth.json`（macOS 为 `~/Library/Application Support/office-raccoon`，Windows 为 `%USERPROFILE%\.office-raccoon`），旧版在 `~/.box-agent/config/auth.json`）。桌面端席位会把登录时读到的 token 保存在自己的账号记录里，因此它不会拿到、也不会**上报**另一个账号的凭据或积分；一旦自己的 token 被拒或用尽，就提示重新登录（客户端自身的 refresh token 依旧不会被动用）。
- **Token 自动续期**：仅对支持旧版刷新接口的浏览器账号续期；签发方为 `/iam` 的凭据不交给旧接口。
- **登录状态防误标**：缺少认证信息、原因不明的 401、刷新接口不支持、通用参数错误和请求遭拦截都不等同于账号过期。插件加载时，聊天缺少认证信息会向 Magpie 返回 HTTP 424 和 `kept`，避免因 401 轮询其他账号。聊天明确拒绝浏览器凭据时，用 `user_info` 的业务码和 `needs_relogin` 复核。仅新鲜余额返回 `renewed`，历史余额返回 `kept`。插件被停用期间无法保护经过宿主的请求。
- **动态模型目录与积分倍率**：以 `/api/web/llm/v2/model_catalog` 的公开 ID、能力、限制和倍率为准，聊天与目录读取共用 10 分钟缓存。空目录和错误响应均标为回退，不追加虚构的默认模型。思考档位和积分倍率优先精确匹配 ID，再尝试 `-p` 别名。网关选择 `raccoon/sn-kimi-k3-1-pro` 时，`raccoon/` 是供应商前缀，不属于模型本身的 ID。
- **积分余额与套餐查询**：展示可用积分、未过期发放额度、每日积分过期时间与 Pro/Free 套餐状态。**每日池**（`Daily pool` 窗口，`daily_points`，每天 300 分、每份存 7 天）与其余窗口同向显示「已用 / 上限」（`334 / 1800`）。上限取收入账单里未过期的每日发放面值之和，所以当天还没领取时是 6 笔（1,800），而不是 7 笔；账单说明不了每日池时（没读到、一页读满、或 `daily_points` 超过账单里所有有效发放），才退回厂商规则的 2,100。窗口还附下一次过期时间和届时作废的量：最早一笔还有剩余的发放实际还剩多少，而不是它的面值。账单不给每笔剩余，所以按「先到期先扣」推算，余额留在最晚到期的几笔里；已用完的一笔直接跳过。每日池只作明细（`aside`）：用完后账号还会继续用其余积分，所以由旁边的聚合 Credits 窗口判断账号余量；Credits 也带同一个最近过期时间和数量，即将作废的积分仍会先用。只有完整收入账单能解释当前余额时，Credits 才显示「已用 / 上限」；否则直接显示真实可用积分余额，不把历史峰值当作上限。积分余额接口 `/api/web/points/v1/balance` 拒绝时（403），改从 `/api/web/office/v3/setting_info` 读可用积分——这里读不到 `daily_points`，此时卡片只显示 Credits。套餐接口读不到时不显示套餐，而不是当作 Free。
- **积分池与真实消耗**：读取 `daily_points`、`monthly_points`、`reward_points`、`topup_points`、`enterprise_topup_points`、`total_chargeable_points`，保留小数；`total_chargeable_points` 不会在缺乏厂商口径证据时冒充总额度。多种积分池按 WorkBuddy 风格拆成明细窗口，路由仍只看聚合 **Credits**。**Points spent** 只统计 `/points/v2/bills?type=all` 中真实的负数消耗行，按账单 id 去重并按产品/业务类型分组；用量读取最近 100 行，后面还有账单时明确标记 `fetched range`，不会冒充历史总消耗。今日和近 7 天分别带覆盖完整性标记，截断账单不会被说成完整时间窗。
- **每日积分自动领取（含验证码）**：`setting_info` 可用时，签到读取其中的 `daily_point_claim`；在无头浏览器里运行小浣熊官方网页领取流程和阿里云 CAPTCHA 2.0 SDK，关闭更新公告与功能引导遮罩，完成 `prepare → captcha_param → daily-claim`，滑块失败时有界重试。首次 `1000201` 不再立即判死：插件按官网状态机保留 CAPTCHA 实例和 claim token，给 SDK 的 `reInitCaptcha` 与二次滑块 20 秒有界窗口；连续静默拒绝仍有次数上限。后续服务端 `1000201` 只等待 SDK 自己重初始化，不额外点击刷新；SDK 直接显示刷新按钮的客户端拒绝仍会点击刷新。浏览器保留本机 Edge/Chrome 版本，但把自动化专用的 `HeadlessChrome` UA 标识替换为 `Chrome`；当前 Edge 离线探针也核对了 UA-CH 与 `sec-ch-ua`，未复现 HeadlessChrome 泄漏。`setting_info` 遇到已识别的 WAF 403 不再禁用签到，改以官方 `prepare` 响应判定每日状态；已经领取会返回 `done`，不会再次提交领取。只要 `setting_info` 或今日收入账单已明确领取过，即使另一接口被 WAF 拒绝也不会启动浏览器。验证码初始化后等待 2.0–2.5 秒再点击验证。同一账号的并发签到共用一次领取。明确被滑块/验证码拒绝后，默认只按退避自动重试，不弹窗、不显示手动按钮，也不要求用户操作。只有显式设置 `RACCOON_MANUAL_CLAIM=1` 才启用手动小窗和卡片按钮；手动路径不代为拖动滑块，最长等待 10 分钟，可恢复错误保留重试按钮。自动失败退避按 30 分钟、1 小时、2 小时、4 小时递增并封顶，连续三个不同账号被验证码拒绝后全局暂停 30 分钟。熔断检查、浏览器执行和失败记账在同一个生产串行临界区，已排队账号不能绕过熔断。附加服务条款需要用户自行阅读处理，不设置自动重试计时。现有账号键、凭据和模型路由均保持不变。协议、阿里云风险码与插件自身限速的区分见 [RISK-CONTROL.md](RISK-CONTROL.md)。
- **每日签到与双端首登奖励**：支持 Magpie 每日自动签到（`+300` 积分/天，仅限小浣熊仍自动发放的账号），分别领取桌面端和 Android 手机端首次登录奖励，不把任一端写死为 `+3000`。正常路径调用官方客户端打开时也会调用的 `setting_info`；遇到已识别的 WAF 阻断时改用官方领取 `prepare` 状态。没有明确的手动领取状态时，结果以收入账单为准：出现新的发放记为已领取，已有今天（北京时间）的 `daily_grant` 记为今日已签到，今天没有则显示「今日每日积分未入账」而不是已签到，30 分钟后再查；账单读不到时记为失败，稍后重试，不会显示已签到（#1809）。账单从官方桌面端读取的 `/points/v2/bills` 读（`type=income`，按 `next_cursor` 逐页读）；`/points/v1/bills` 对 oauth 登录态一律 403，只在 v2 拒绝时才退回去读（#1833）。
- **火山引擎 WAF 双域故障转移**：额度、模型、Token 刷新与聊天请求只识别实测的空 body HTTP 403（`X-TT-System-Error: 3` 或 `Proxy-Status: 9999999403061000`），然后在 `www.xiaohuanxiong.com` ↔ `xiaohuanxiong.com` 间重放同一请求。可用域名按 API 族缓存 10 分钟；普通业务 401/403 不会换域重试。并发额度读取合并为一次，完整 WAF 失败的账号退避 60 秒，v2 账单被 WAF 拒绝时不再扩散请求到已知会被拒的 v1 账单接口。正常成功的余额读取不缓存，不会遮住新的余额变化。
- **账单/WAF 故障期间不伪造进度**：收入账单暂时算不出总额时，**Credits** 保留仅含真实余额的路由窗口，不再把历史余额峰值当作分母制造 99.x% 的余量。已有余额历史只用于明确标注的观测趋势；完整账单恢复并能结算总额后，才回到「已用 / 上限」口径，**Points spent** 仍只统计真实负数账单。
- **双域余额接口全被 WAF 拒绝时**：余额历史提供最近一次余额，显示为带 `stale: true` 和来源时间 `observedAt` 的过期余额窗口，不显示伪造的额度进度，也不会把缓存读数冒充实时余额或新增消耗。没有可用余额历史的账号仍如实显示 HTTP 错误。
- **验证码浏览器全局串行**：生产自动领取在不同账号间一次只运行一个浏览器；同账号单飞和不同账号的签到接口读取仍保留原行为。退避/熔断准入和失败记账也与浏览器执行一起串行，批量并发签到不能在熔断后继续消耗已排队验证。开启 51 个账号自动签到不会同时弹出 51 个验证码窗口，也不会在连续拒绝后持续放大验证请求。
- **被小浣熊临时限制的账号**：聊天请求被拒、错误码 `200109`（HTTP 429，「检测到异常调用或非官方客户端访问，账号已临时限制使用……」）时，原样保留小浣熊的提示，并在错误里带上 3 小时后的 `resets_at` 和 `Retry-After: 10800`，magpie 会让这个账号休息 3 小时，而不是一分钟后再去请求（#1839）。限制在小浣熊那边，这里无法提前解除。其他 429 照原样返回。
- **桌面客户端的请求头**（[#2290](https://github.com/magpie-community/plugins/issues/2290)）：聊天请求带的是小浣熊桌面客户端 1.3.0 发聊天时的请求头（客户端内置 agent 的 openai-python 2.8.0：`User-Agent: AsyncOpenAI/Python 2.8.0` 和 `X-Stainless-*`，以及客户端的 `x-client-name`、`x-client-platform`（`desktop-macos-arm64`）、`x-client-version`（`v1.3.0`）、`x-client-os-version`、`x-client-channel: official`），不再带宿主或 agent 自己的请求头（agent 的 User-Agent、它所用 SDK 的请求头）。
- **响应模型 ID**：JSON 和 SSE 若返回目录中另一个公开模型，保留该 ID；后续仅含用量的流式帧沿用该公开 ID。内部名称才兼容映射为最近的公开 ID 或请求模型。
- **单次请求按真实账单显示积分**：上游返回 `usage.credit` 时原样透传，包括 0 和小数；未返回时，插件用请求的 `<session>:<turn>` 关联 `/points/v2/bills` 中的桌面端负数账单，按不同 `bill_id` 求和，并在响应结束前补上 `usage.credit`。默认最多等待 8 秒（`RACCOON_BILL_CREDIT_TIMEOUT_MS`，上限 30 秒）；设 `RACCOON_BILL_CREDIT=0` 可关闭。账单缺失、归属不明确、读取被拒或超时都保持原响应，不按 token 或倍率伪造消耗，旧请求不回填。
- **积分看板、日维度与签到汇总**：插件把每次成功读取的可用积分（包括已有额度窗口的账号）记录到本机 `raccoon-points-history.json`，并合并 Magpie 已有的 `balance-history.json`，账号键不区分大小写，升级后不必从空图开始，也不会把同一账号算两次。高频读数按固定五分钟桶合并；聚合曲线从所有选中账号都已有读数的时刻开始，新增账号不会画出假的充值上涨。页面展示近 30 天余额曲线、最近一次充值后的 7 天最小二乘趋势、近 24 小时/7 天消耗百分比、今日/7 日真实账单消耗、签到总数和可滚动的账号签到明细。「每日消耗与签到积分」按北京时间聚合真实负数账单和 `daily_grant`，不按 token 或余额峰值推算；日账单快照从本版读取用量时开始积累，缺失覆盖的日期用浅色柱并明确标注，不虚构为零消耗或完整历史。多账号写入按 UID 串行合并，`raccoon-daily-stats.json` 只保存账单 ID、时间、小数值和业务类型。页面使用单层直出图表，不创建嵌套 iframe，因此不会被宿主的 `frame-src 'none'` 阻止；通过实时 `trend.js` 数据脚本刷新，不依赖 WebView `fetch`，CSP 禁止全部 `connect` 请求。可选本地预览服务默认仅监听 `127.0.0.1:34783`，可通过插件选项 `port` 修改；页面拿不到账号凭据。页面和侧栏均使用自带的 `ui/raccoon.svg`，不再显示宿主默认占位图标。
- **会话与轮次请求头**：每个聊天请求按桌面客户端的方式带上会话 id（`X-RACCOON-Session-ID`）和轮次 id（`X-RACCOON-Turn-ID`）。宿主给了会话时直接用宿主给的；没有时由账号和首条用户消息派生，同一会话的每一轮都发同一个 id。


### 首登结算与领取边界

- 桌面端和手机端逐项领取，互不因另一端失败而跳过。明确返回 `granted: false` 也算已结算；失败或字段不完整的结果留待下次重试。展示金额取响应里的 `popup.points`（保留小数），或实际新增奖励账单，不会在金额缺失时虚构 `3000`。
- 每项结算后立即写入 `raccoon-onboarding.json`，位置与 `raccoon-top-balance.json` 相同（或跟随 `RACCOON_TOP_BALANCE_FILE` 指定的目录）。台账按稳定 UID 归属，同 Token 的旧哈希记录和旧桌面端标记会迁移；同名不同账号不共用结算。写盘失败会保留内存结果、显示告警并在后续签到重试保存，避免立即重复请求已确认的奖励。
- 响应与新增收入账单对账采用保守下限。账单有明确桌面/手机关联时不会重复相加；无法关联时只显示可归入账单的**下限估算**，不把响应金额与可能就是该响应的账单强行相加。例如两端响应各 `3000`、每日奖励 `300`，但只看到一笔无平台标识的桌面新账单，则显示 `3300` 并标注估算，**不是精确实收 `6300`**；另一端可能也已到账，只是现有证据不能确认精确总额。
- 自动领取的滑块重试有上限，失败诊断会保留各次滑块结果；默认按退避自动重试，手动领取入口只在显式开启后出现。公开阿里云 SDK 已核对、隔离 Chromium 场景已通过，先前安装版本也用真实账号完成过每日 `+300` 领取及手机首登奖励；这不代表所有验证码分支或所有账号都必然通过，也不能当作本轮重试/熔断状态机的线上验收。已验证范围及尚待检查的项目见 [CLAIM-VALIDATION.md](CLAIM-VALIDATION.md)。

### 自动领取运行环境

包内安装 `playwright-core`，直接驱动现有 Edge 或 Chrome，不下载浏览器。Windows 默认无头 Edge，其他平台默认 Chrome。可选环境变量：`RACCOON_AUTO_CLAIM=0` 关闭自动领取；`RACCOON_MANUAL_CLAIM=1` 开启默认关闭的单账号手动小窗和卡片按钮；`RACCOON_HEADLESS=0` 显示浏览器；`RACCOON_BROWSER_CHANNEL=chrome` 或 `RACCOON_BROWSER_EXECUTABLE_PATH` 指定浏览器；`RACCOON_PLAYWRIGHT_MODULE` 指定其他 Playwright 模块；`RACCOON_CLAIM_ORIGIN` 指定领取站点（实测默认 `https://xiaohuanxiong.com`）；`RACCOON_MAIN_SITE_URL` / `RACCOON_FALLBACK_SITE_URL` 覆盖 API 双域配置。

设置 `RACCOON_MANUAL_CLAIM=1` 后，卡片上的「手动验证领取」按钮才会出现并直接打开插件验证小窗；默认纯自动模式没有这个按钮。官方 SDK 返回验证失败、滑块被关闭、SDK 初始化失败或领取请求失败时，手动小窗保持打开并显示具体原因和「重试验证」。与官网当前状态机一致，`1000201` 保留同一个 CAPTCHA 实例和 claim token 继续验证，不再每次销毁并重新 `prepare`；`1000202`、`1000206` 和连续过期码才取得新令牌，其他可恢复错误也不会直接关掉整个小窗。只有领取成功、用户关闭整个浏览器、登录失效或总等待超时才结束手动会话；连续过期码最多自动重新准备一次。手动浏览器进程已启动但页面尚未就绪时发生初始化失败，会等待 1 秒后有界重试一次。用户主动点击按钮可绕过自动退避/熔断准入，但仍进入全局单浏览器串行队列。

每次自动或手动领取的最终结果，以及手动每次验证的业务码、HTTP 状态和重试序号，会写入配置目录的 `raccoon-claim-diagnostics.json`，最多保留 200 条。诊断不包含账号标识、Token、Cookie、验证码参数或完整链接；设 `RACCOON_CLAIM_DIAGNOSTICS=0` 可关闭。它用于区分上游 `1000201` 拒绝、SDK 初始化失败、用户关闭滑块和网络错误，不代表验证一定通过。

### 思考强度

商汤小浣熊不认 OpenAI 的 `reasoning_effort`，认的是私有字段 `raccoon_thinking_level`，取值为 `level_1` ... `level_5`。**不同模型发布的档位并不相同**：`sn-qwen4-max` 只有 `level_1/3/5`，`sn-sensenova-6-8-flash-lite` 是 `level_1/2/4/5`。这些信息写在目录接口的 `params.raccoon_thinking` 里（带厂商自己的标签），插件直接读它，不再靠猜。

档位按编号一一对应；模型没有该档时**向上取最近的一档**，只有在最高处才回落到它能给的最高档：

| 强度 | 档位 | effort |
|---|---|---|
| 最低 Minimal | `level_1` | `minimal` |
| 低 Low | `level_2` | `low` |
| 中 Medium | `level_3` | `medium` |
| 高 High | `level_4` | `high` |
| 最高 Max | `level_5` | `max` |
| 关闭 off | — | `off`（仅当模型 `can_disable`） |

在 `level_1/3/5` 的模型上实际发的是 `最低→1、低→3、中→3、高→5、最高→5`；在 `level_1/2/4/5` 上是 `1、2、4、4、5`。`reasoning_effort` 字段本身不会被转发——厂商把它当另一个开关，看到它反而会思考得更少。

`off` 不是厂商认的取值：它关不掉本来就默认思考的模型（`sn-deepseek-v4-1-flash-1017` 实测，`raccoon_thinking_level: "off"` 得到 452 个思考 token，完全不传字段是 409）。所以 `off` 的做法是不发档位、交给模型自己的默认值——目录默认是 `off` 的模型（`sn-qwen4-max`、`sn-sensenova-6-8-flash-lite`）会因此不思考，而本来就会思考的模型仍然思考。

### reasoning 别名兼容

与思考强度无关的另一项修复（magpie#7668）：仅在 chat-completions 路径（流式或非流式）上，对三个精确模型 ID `sn-sensenova-6-8-flash-lite`、`sn-sensenova-6-8-flash`、`sn-sensenova-6-8-flash-p`，当 `assistant` 消息同时带有 `reasoning` 和 `reasoning_content` 时，只删除 `reasoning`、保留 `reasoning_content`。单独的 `reasoning` 是真实思考文本，不会改动；user/tool 消息、其他模型和其他路径都原样通过。


### Browser callback lifecycle

The browser flow uses the authorize page's `desktop_callback=loopback` contract, a random 64-character hex state and `http://127.0.0.1:<port>/auth/callback`. The listener accepts only the matching host, GET path and state. Invalid callbacks leave the pending login intact; success, authorization refusal, exchange failure or the ten-minute deadline close it. A browser page says success only after the code exchange succeeds; response pages contain no code or token and disable caching. Closing/cancelling the host UI does not notify this plugin through the OpenCode callback contract, so an abandoned listener expires at that deadline. When a remote browser cannot reach that machine's loopback, Magpie can forward a pasted final callback URL; the separate manual method remains available as well.

### Desktop seats

The desktop app is signed in to one account at a time and keeps only that account's JWT in `auth.json`. A desktop seat therefore saves the token it was signed in with on its own record and uses it for every request, reading the app only to pick up a newer token for that same account. A seat whose account the app no longer holds is never answered with the app's current token: it keeps using its own until that token is refused, and then asks to be signed in again, rather than being billed to an account it does not name. Adding a seat takes only the account the app holds at that moment.

Note that signing in to a second account in the desktop app **revokes the first account's session on the vendor's side**, so the first seat's token stops being accepted then — its `exp` notwithstanding — and is answered `401 {"code":200003}` by the credits and check-in endpoints, with every refresh endpoint answering 404 for it ([#166](https://github.com/magpie-community/plugins/pull/166), measured on a real pair of accounts). Two desktop seats are therefore one live account plus one seat waiting to be signed in again, never two working seats. For two accounts that both work, sign in twice through the browser method.
