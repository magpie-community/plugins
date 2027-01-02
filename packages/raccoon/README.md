# @magpie-community/opencode-raccoon-auth

OpenCode & Magpie provider plugin for **SenseTime Raccoon (商汤小浣熊, `xiaohuanxiong.com`)**.

> **Unofficial, and the account risk is yours.** SenseTime acts on accounts it sees used outside its own client: it has answered with a temporary restriction ("检测到异常调用或非官方客户端访问", code `200109`), and since 2026-12-23 users report accounts whose every chat is refused (403, code `200114`), Raccoon's own desktop client included ([#2917](https://github.com/magpie-community/plugins/issues/2917)). The plugin can't undo either. Use an account you can afford to lose.
>
> 非官方插件，账号风险自负。商汤会限制在官方客户端之外使用的账号；2026-12-23 起有用户反馈账号的对话全部被拒绝（403，`200114`），官方桌面端里也一样。插件无法解除，请不要用你在意的账号。

## Features

- **Sign-in methods**:
  1. Browser OAuth with automatic loopback return: confirm authorization in the browser; no desktop client or pasted code is needed.
  2. Manual callback URL / token fallback (paste `office-raccoon://auth/callback?code=...`, or raw JWT `access_token` / JSON token pair).
  3. Raccoon desktop live session reuse (strictly read-only, reading the `auth.json` the desktop app keeps — `<profile>/agent/config/auth.json` in current builds, where the profile is `~/Library/Application Support/office-raccoon` on macOS and `%USERPROFILE%\.office-raccoon` on Windows, and `~/.box-agent/config/auth.json` in older ones — without writing or spending desktop refresh tokens). A desktop seat keeps the token it was signed in with on its own record, so it is never answered with, and never reports, another account's credentials or credits; once its own token is refused or runs out it asks to be signed in again. The app's own refresh token is still never spent.
  4. Phone + password sign-in signs in once with the platform's password endpoint and keeps only the access token; the password is not stored. Raccoon's password login returns no refresh token, so when that token expires, sign in again.
- **Token renewal**: single-flight proactive refresh 5 minutes before expiration for browser logins. Raccoon's browser sign-in lasts about 30 days, and its refresh answers with the same token (#2827): the account is used to that token's end, then magpie asks you to sign in again. No renewal is reported when none was given (0.1.41).
- **Dynamic model catalog & credit rates**: real-time synchronization from `/api/web/llm/v2/model_catalog` with context window, output limit, vision/reasoning tags, credit multipliers, and limited-free markers.
- **Usage & allowances**: reports available credits, unexpired grant bills, daily expiration timestamps, and Pro/Free subscription plans. The **Daily pool** window (`daily_points`: 300 credits granted per day, each slice lasting 7 days) reads used / limit like every other window (`334 / 1,800`). Its limit is the face value of the unexpired daily grants in the income bills, so on a day whose grant isn't claimed yet it is six grants (1,800), not seven; when the bills can't account for the pool (unread, a full page, or `daily_points` over every live grant listed) it falls back to the vendor's 2,100. It carries the next expiry date with what will lapse then: what the soonest grant still holding credits holds, not its face value. The bills give no remainder, so spending is taken to draw on the grant that expires first, and the pool's balance sits in the grants that expire last; a grant spent to 0 is passed over. It is a detail (`aside`): once the pool is used up the account goes on spending its other credits, so the aggregate Credits window beside it is what routing judges the account by, and it carries the same next expiry, so the credits that lapse first are still spent first. When the bills can't settle the total, Credits is the balance itself. When `/points/v1/balance` answers 403 and the balance comes from `setting_info`, there is no `daily_points` there: the card then shows Credits alone.
- **Daily credits claimed by hand** ([#2211](https://github.com/magpie-community/plugins/issues/2211)): from 2026-12-09 Raccoon no longer grants the daily credits on its own. They are claimed in Raccoon, before 24:00 Beijing time, behind a captcha (Aliyun): 「领取积分」 in the day's popup, or 「资源用量 › 积分明细 › 每日积分领取」 in the desktop client or on the web (`https://xiaohuanxiong.com/work`). The plugin never claims them, as it never answers a captcha. The check-in reads `daily_point_claim` from `setting_info`, as the desktop client does to open its popup: `claimable` reads **captcha**, with where to claim them, and `claimed` reads done. A grant the plugin did claim (the desktop onboarding grant) is credited along, and the check-in still reads captcha while they wait, so the hint reaches the row: magpie keeps a claimed row's message in its tooltip alone ([#2226](https://github.com/magpie-community/plugins/issues/2226)). While they wait, magpie's Usage card has a **Claim daily credits** button ([#2290](https://github.com/magpie-community/plugins/issues/2290)): it opens `https://xiaohuanxiong.com/work` in your browser, where Raccoon's own page shows the claim card and runs its captcha under your sign-in there. The plugin sends nothing for it. The button goes once a `daily_grant` created today is in the bills, or the next day. An account whose credits aren't claimed by hand is checked in as below.
- **Daily check-in & desktop onboarding grant**: supports Magpie automatic daily check-in (`+300` credits/day, where Raccoon still grants them on its own) and one-time desktop onboarding grant (`+3000` credits). The check-in calls `setting_info`, which the vendor's clients call on opening, and reads what came of it from the income bills: a grant bill that is new reads claimed, a `daily_grant` created today (Beijing day) reads done, and none today reads "今日每日积分未入账" (not done), asked again in 30 minutes. Bills that can't be read read failed, tried again later, never done (#1809). The bills are read from `/points/v2/bills` (`type=income`, page by page through `next_cursor`), where the vendor's desktop client reads them; `/points/v1/bills` answers 403 to oauth sign-ins and is only asked when v2 refuses (#1833).
- **An account Raccoon restricted**: a chat refused with code `200109` (HTTP 429, "检测到异常调用或非官方客户端访问，账号已临时限制使用，限制将在几小时后自动解除，期间不支持提前恢复") goes back as a 429 in Raccoon's words with `resets_at` 3 hours on in the error and `Retry-After: 10800`, so magpie rests that account for 3 hours instead of asking it again a minute later (#1839). The restriction is Raccoon's and can't be lifted sooner from here. Any other 429 goes on as Raccoon said it.
- **403 refusals classified without auth churn**: an empty 403 is `upstream_edge_denied` (an edge/WAF refusal), JSON code `200114` is `upstream_model_service_denied`, and an unreadable body is `upstream_body_unreadable`. They stay HTTP 403 with `X-Magpie-Sign-In`, have no `Retry-After`, and never refresh a token or retry. Messages are bounded and strip HTML and credentials; a safe request id may be included. Chat and catalog reads share a per-account cooldown: 60 seconds for an empty 403, 5 minutes for `200114`, cleared by a successful response. Catalog failures still return the built-in list with `magpie.fellBack`. The cooldown starts only once the refusal is observed, so the first truly concurrent batch can still be in flight; it does not replace the host's own concurrency limit.
- **Per-account daily claim status**: Usage includes `dailyClaim` with `status` (`claimable`, `claimed` or `unknown`), Beijing `date`, `deadline`, the official `url`, `source` (`bills`, `claimWaiting`, `setting_info` or `unknown`) and `checkedAt`. It reuses the bills and the persisted check-in observation, plus `setting_info` only when the balance read already called it; it adds no request. Check-in keeps its existing `outcome` values and adds a `reason` such as `captcha_required`, `daily_claim_done`, `daily_grant_present`, `daily_grant_missing`, `auth_expired`, `upstream_edge_403`, `upstream_model_service_denied` or `bills_unavailable`. The claim-page action returns only the official URL and a masked account hint, sends no request and opens no batch of tabs.
- **Credits too short for the request**: a chat refused with code `1000007` (HTTP 400, "积分余额不足，请充值后重试") goes back in the plugin's own words, with Raccoon's own words kept beside them: the account's credits do not cover the request, and a model the catalog marks free (`billing_effective_multiplier` 0, a promo) may be refused as well unless the account holds a balance ([#2792](https://github.com/magpie-community/plugins/issues/2792)). The sign-in is left alone: the account is neither signed out nor banned. Any other 400 goes on as Raccoon said it.
- **The desktop client's request headers** ([#2290](https://github.com/magpie-community/plugins/issues/2290)): a chat goes with the headers Raccoon's desktop client 1.3.0 sends its chats with (its bundled agent's openai-python 2.8.0: `User-Agent: AsyncOpenAI/Python 2.8.0` and the `X-Stainless-*` headers, and the client's `x-client-name`, `x-client-platform` (`desktop-macos-arm64`), `x-client-version` (`v1.3.0`), `x-client-os-version` and `x-client-channel: official`), and none of the host's or the agent's own (an agent's User-Agent, its SDK's headers).
- **Each account's own catalog, and one id per model when paid and free accounts are mixed**: the catalog is cached per account, so one account's list never answers for another. With both kinds of account signed in, each model is listed once, under the id without the `-p` a paid account's catalog puts on every model (`sn-kimi-k3-1-pro`, not `sn-kimi-k3-1-pro-p`), and a model only a paid account is given is listed by that account alone; with one kind alone, the vendor's ids are listed as they are. A chat goes out under the id the serving account's own catalog gives it — a paid account is sent `<id>-p`, a free one `<id>` — and a model that account lists neither way is answered `404 model_not_found` without reaching Raccoon, which on a paid account serves the account's default model for an id it does not know (measured). Whichever id a model was listed by before still names it wherever it was picked, and a request naming it is sent as the account's own. A request asking for more output tokens than the model's catalog limit (`max_completion_tokens` above the model's `params.max_tokens`, which Raccoon refuses with `2013`) is capped at that limit.
- **SSE model rewrite**: transparently rewrites internal upstream model names back to requested downstream models for client compatibility.
- **Conversation and turn headers**: every chat request names its conversation (`X-RACCOON-Session-ID`) and turn (`X-RACCOON-Turn-ID`) the way the desktop client does. The session is the host's own when it names one; otherwise it is derived from the account and the conversation's first user message, so every turn of that conversation sends the same id.
- **The card's name**: the account's own phone number (`138****8000`), read once per token from `/api/web/auth/v1/user_info` with the JWT the sign-in holds. `accountId` stays the account's identity (the JWT's `Raccoon-pu-<uuid>`, or the desktop app's name) — magpie keys the user's own name for the account, its proxy, model picks and a gateway key's list by it, so it never changes. The card shows usage's `user`, which is the phone once a sign-in or renewal has read it. A failed read changes nothing and never costs a sign-in.
- **A tool with no arguments is sent as an object schema** (0.1.37, [#2768](https://github.com/magpie-community/plugins/issues/2768)): SenseTime refuses a whole chat with 400 "tools.N.function.parameters must be a JSON Schema of type object" when one tool's `parameters` names no type, as an agent's argument-less tool does (`"parameters": {}`). Such a schema goes out with `"type": "object"` and, when it has none, an empty `properties`. A schema that names a type goes as given.
- **A tool whose schema recurses is cut, and the request asked once more** (0.1.47, [#3066](https://github.com/magpie-community/plugins/issues/3066)): a tool whose `$ref`s lead back into themselves (a Gmail draft's MIME parts) is refused before generation with 400 "tools[N].***.parameters contains cyclic $ref", and one such tool failed the whole turn. The recursion is written out up to four levels deep (fewer when that would grow large) and cut there, then the request is asked once more with the same model, thinking level and output limit; later requests to that model are cut from the start. Only a tool that really carries a cycle is rewritten, and every other tool goes out as the host sent it.
- **A clean read clears a signed-out mark** (0.1.36): a credits read that works says the sign-in works (`signIn: "renewed"`), so a "sign in again" mark magpie set before, from a request's 401 or a refresh that failed, goes. Before, the account stayed signed out in magpie while its credits read fine. A read that fails leaves the mark as it is.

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

商汤小浣熊（SenseTime Raccoon / `xiaohuanxiong.com`）OpenCode & Magpie 提供商插件。

### 功能特性

- **多种登录方式**：
  1. 浏览器 OAuth 授权登录：确认授权后自动返回，无需安装官方桌面客户端，也无需输入短信验证码或粘贴网页地址。
  2. 手动回调 / Token 备用入口：粘贴 `office-raccoon://auth/callback?code=...` 完整回调链接，或 `access_token` / JSON；普通授权网页地址和单独授权码不能代替完整回调。
  3. 直接只读复用本机商汤小浣熊客户端实时登录态（客户端保存的 `auth.json`：新版在客户端配置目录下的 `agent/config/auth.json`（macOS 为 `~/Library/Application Support/office-raccoon`，Windows 为 `%USERPROFILE%\.office-raccoon`），旧版在 `~/.box-agent/config/auth.json`）。桌面端席位会把登录时读到的 token 保存在自己的账号记录里，因此它不会拿到、也不会**上报**另一个账号的凭据或积分；一旦自己的 token 被拒或用尽，就提示重新登录（客户端自身的 refresh token 依旧不会被动用）。
  4. 手机号 + 密码登录：只用密码接口登录一次，只保留 access token，不保存密码。商汤的密码登录不返回 refresh token，因此 access token 过期后需要重新登录。
- **Token 自动续期**：浏览器登录账号过期前 5 分钟自动单飞刷新。小浣熊的浏览器登录约 30 天到期，刷新接口会原样返回同一个 Token（#2827）：账号会用到该 Token 到期为止，之后 magpie 会提示重新登录；没有拿到新 Token 时不再当作续期成功（0.1.41）。
- **动态模型目录与积分倍率**：实时同步 `/api/web/llm/v2/model_catalog`，展示模型上下文、最大输出、视觉/思考能力、积分倍率与限免（`Free`）标识。
- **积分余额与套餐查询**：展示可用积分、未过期发放额度、每日积分过期时间与 Pro/Free 套餐状态。**每日池**（`Daily pool` 窗口，`daily_points`，每天 300 分、每份存 7 天）与其余窗口同向显示「已用 / 上限」（`334 / 1800`）。上限取收入账单里未过期的每日发放面值之和，所以当天还没领取时是 6 笔（1,800），而不是 7 笔；账单说明不了每日池时（没读到、一页读满、或 `daily_points` 超过账单里所有有效发放），才退回厂商规则的 2,100。窗口还附下一次过期时间和届时作废的量：最早一笔还有剩余的发放实际还剩多少，而不是它的面值。账单不给每笔剩余，所以按「先到期先扣」推算，余额留在最晚到期的几笔里；已用完的一笔直接跳过。每日池只作明细（`aside`）：用完后账号还会继续用其余积分，所以由旁边的聚合 Credits 窗口判断账号余量；Credits 也带同一个最近过期时间和数量，即将作废的积分仍会先用。账单算不出总额时，Credits 直接取可用积分余额。积分余额接口 `/api/web/points/v1/balance` 拒绝时（403），改从 `/api/web/office/v3/setting_info` 读可用积分——这里读不到 `daily_points`，此时卡片只显示 Credits。套餐接口读不到时不显示套餐，而不是当作 Free。余额比账单里未过期的发放额度略多时（10% 以内），以这批发放下见过的最高余额作总额，之后用掉的积分记为已用；有新的发放或发放过期时重新计。
- **没有参数的工具按 object 结构发送**（0.1.37，[#2768](https://github.com/magpie-community/plugins/issues/2768)）：工具的 `parameters` 没写 type 时（agent 给无参数工具发的 `"parameters": {}`），商汤会以 400「tools.N.function.parameters must be a JSON Schema of type object」拒绝整个请求。现在这类结构发出前补上 `"type": "object"`，没有 `properties` 时补一个空的；写了 type 的原样发送。
- **自身递归的工具 schema 会被截断，并重试一次**（0.1.47，[#3066](https://github.com/magpie-community/plugins/issues/3066)）：工具的 `$ref` 指回自己时（如 Gmail 草稿的 MIME 分部），商汤在生成前以 400「tools[N].***.parameters contains cyclic $ref」拒绝，一个这样的工具就让整轮请求失败。现在只把真正成环的那个工具最多展开四层（展开后太大就少展开几层），再往下截断，然后用同样的模型、思考档位和输出上限重试一次；之后发给这个模型的请求一开始就按截断后的发。其余工具原样发送。
- **额度读取成功时去掉「已退出登录」**（0.1.36）：积分读取成功时，magpie 之前给这个账号打的「已退出登录」标记会去掉（比如请求遇到 401 或刷新失败之后）；之前积分读得出来，账号却一直显示已退出登录。读取失败时标记不变。
- **每日积分改为手动领取**（[#2211](https://github.com/magpie-community/plugins/issues/2211)）：自 2026-12-09 起，小浣熊不再自动发放每日积分，需要在小浣熊里于北京时间当天 24:00 前手动领取，并完成人机验证（阿里云验证码）：每日积分弹窗里点「领取积分」，或在客户端/网页版（`https://xiaohuanxiong.com/work`）「资源用量 › 积分明细」点「每日积分领取」。插件不代领——它从不替人完成验证码。签到读取 `setting_info` 里的 `daily_point_claim`（客户端也是靠它弹出领取窗口）：`claimable` 显示为**需要验证码**，并写明去哪里领取；`claimed` 记为已签到。插件自己领到的（例如桌面端首次登录奖励）会一并记上已入账的分数，但待领取时签到仍读作**需要验证码**：magpie 的已领取行只把插件的话留在 tooltip 里，提示要出现在行里就得读作需要验证码（[#2226](https://github.com/magpie-community/plugins/issues/2226)）。待领取时，magpie 用量卡片上有「领取每日积分」按钮（[#2290](https://github.com/magpie-community/plugins/issues/2290)）：点它会在你的浏览器里打开 `https://xiaohuanxiong.com/work`，由小浣熊自己的网页弹出领取卡片、运行验证码，用的是你在浏览器里的登录。插件不为它发任何请求。收入账单里出现今天的 `daily_grant`，或者到了第二天，按钮就会消失。没有改为手动领取的账号仍按下面的方式签到。
- **每日签到与桌面端登录奖励**：支持 Magpie 每日自动签到（`+300` 积分/天，仅限小浣熊仍自动发放的账号）及首次桌面端 `+3000` 积分登录奖励领取。签到调用官方客户端打开时也会调用的 `setting_info`，结果以收入账单为准：出现新的发放记为已领取，已有今天（北京时间）的 `daily_grant` 记为今日已签到，今天没有则显示「今日每日积分未入账」而不是已签到，30 分钟后再查；账单读不到时记为失败，稍后重试，不会显示已签到（#1809）。账单从官方桌面端读取的 `/points/v2/bills` 读（`type=income`，按 `next_cursor` 逐页读）；`/points/v1/bills` 对 oauth 登录态一律 403，只在 v2 拒绝时才退回去读（#1833）。
- **被小浣熊临时限制的账号**：聊天请求被拒、错误码 `200109`（HTTP 429，「检测到异常调用或非官方客户端访问，账号已临时限制使用……」）时，原样保留小浣熊的提示，并在错误里带上 3 小时后的 `resets_at` 和 `Retry-After: 10800`，magpie 会让这个账号休息 3 小时，而不是一分钟后再去请求（#1839）。限制在小浣熊那边，这里无法提前解除。其他 429 照原样返回。
- **403 拒绝分类，不再误伤登录态**：真正空 body 的 403 记为 `upstream_edge_denied`（边缘节点/WAF 拒绝），JSON code `200114` 记为 `upstream_model_service_denied`，正文读取失败记为 `upstream_body_unreadable`。它们仍返回 HTTP 403 和 `X-Magpie-Sign-In`，不设置 `Retry-After`，不刷新 Token、不重试。错误消息有界并去除 HTML 和凭据，可附带安全 request id。聊天与目录读取共用按账号冷却：空 403 为 60 秒，`200114` 为 5 分钟，成功响应后清除；目录失败仍返回内置模型并带 `magpie.fellBack`。冷却从观察到拒绝时开始，因此宿主首批真正并发仍可能同时发出；它不能替代宿主自身的并发限制。
- **每个账号的每日领取状态**：Usage 增加 `dailyClaim`，包含 `status`（`claimable` / `claimed` / `unknown`）、北京时间 `date`、`deadline`、官方 `url`、`source`（`bills` / `claimWaiting` / `setting_info` / `unknown`）和 `checkedAt`。状态优先复用账单与按账号持久化的签到观察；只有余额读取本来就调用 `setting_info` 时才复用它，不增加请求。Check-in 保留原有 `outcome`，增加 `reason`，例如 `captcha_required`、`daily_claim_done`、`daily_grant_present`、`daily_grant_missing`、`auth_expired`、`upstream_edge_403`、`upstream_model_service_denied` 或 `bills_unavailable`。领取页 action 只返回官方 URL 和脱敏账号提示，不发网络请求，也不会自动批量打开标签页。
- **积分不够这次请求**：聊天请求被拒、错误码 `1000007`（HTTP 400，「积分余额不足，请充值后重试」）时，原样保留小浣熊的原话，并在旁边补上插件自己的话：这个账号的积分不够这次请求，而目录里标为限免（免费，`billing_effective_multiplier` 0）的模型也可能需要账户里有余额才会放行（[#2792](https://github.com/magpie-community/plugins/issues/2792)）。登录态不受影响：这个账号既没有退出登录，也没有被封禁。其他 400 照原样返回。
- **桌面客户端的请求头**（[#2290](https://github.com/magpie-community/plugins/issues/2290)）：聊天请求带的是小浣熊桌面客户端 1.3.0 发聊天时的请求头（客户端内置 agent 的 openai-python 2.8.0：`User-Agent: AsyncOpenAI/Python 2.8.0` 和 `X-Stainless-*`，以及客户端的 `x-client-name`、`x-client-platform`（`desktop-macos-arm64`）、`x-client-version`（`v1.3.0`）、`x-client-os-version`、`x-client-channel: official`），不再带宿主或 agent 自己的请求头（agent 的 User-Agent、它所用 SDK 的请求头）。
- **每个账号自己的模型目录；付费与免费账号混用时每个模型只列一个 id**：目录按账号缓存，一个账号的列表不会顶替另一个。两种账号都登录时，每个模型只列一次，id 去掉付费账号目录给每个模型加的 `-p`（`sn-kimi-k3-1-pro`，不再是 `sn-kimi-k3-1-pro-p`），付费账号独有的模型仍只由付费账号列出；只有一种账号时，按厂商的 id 原样列出。聊天请求按服务账号自己目录里的 id 发出——付费账号发 `<id>-p`，免费账号发 `<id>`——该账号两种拼写都没有的模型直接回 `404 model_not_found`，不发给小浣熊（否则在付费账号上，厂商会用自己的默认模型顶替它不认识的 id——已实测）。模型以前用哪个 id 列过，那个 id 在哪里被选中都仍然指这个模型，用它发来的请求也按账号自己的拼写发送。请求要的输出 token 超过目录里该模型的上限（`max_completion_tokens` 大于模型的 `params.max_tokens`，厂商会以 `2013` 拒绝）时，按上限截断。
- **SSE 模型名重写**：将上游响应中的内部模型名重写为下游请求的 `model`，确保 Claude Code / Codex / OpenCode 等客户端兼容。
- **会话与轮次请求头**：每个聊天请求按桌面客户端的方式带上会话 id（`X-RACCOON-Session-ID`）和轮次 id（`X-RACCOON-Turn-ID`）。宿主给了会话时直接用宿主给的；没有时由账号和首条用户消息派生，同一会话的每一轮都发同一个 id。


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
