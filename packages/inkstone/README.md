# 书生·端砚 Token Plan

[书生·端砚](https://discovery.intern-ai.org.cn)（Intern InkStone，上海人工智能实验室）的
**墨点计划（Token Plan）** 接进 OpenCode 和 [magpie](https://usemagpie.ai)：
一次控制台登录同时拿到**额度**（墨点余额、5 小时 / 7 天窗口、墨点包）
和**模型**（计划内模型的 OpenAI Chat Completions 推理）。

> Unofficial, use at your own risk. This package is not affiliated with, authorized
> or endorsed by Shanghai AI Laboratory. The "Intern InkStone" name and logo are
> trademarks of Shanghai AI Laboratory, used here solely to identify the service.
> It reads the console's non-public `/api/tokenplan/v1/*` endpoints with the browser
> session cookie, and can create (and, if enabled, delete) API keys named `ink-*`
> in your own account. None of this is documented by the platform; it may stop working
> or change at any time. It does not bypass captchas, rate limits or any platform restriction.

## 一次登录，额度与模型都在

| 凭证 | 来源 | 给什么 |
|---|---|---|
| **控制台登录态**（`uaa-token` cookie） | 浏览器登录 / 手动粘贴 | **额度**：墨点余额、5h/7d 窗口、墨点包；支持 magpie 每日签到领免费墨点 |
| **TokenPlan API Key**（`sk-…`） | 控制台「科研模型 → API Key」，或登录时自动创建 | **模型**：计划内模型，OpenAI Chat Completions |

API Key 是可选的：不填，账号仍显示额度，只是不服务模型。填了，同一个账号
既显示额度、又服务对话。

## 登录方式

| 方式 | 做什么 | 产出 |
|---|---|---|
| **浏览器登录（推荐）** | **先选浏览器**：装了两个及以上浏览器时会先问用哪个（Edge、Chrome、Chromium、Brave、Thorium，Edge 优先）；窗口在**每次新建的一次性干净 profile**里打开（不带任何已登录账号的凭据，登录谁就是谁），你在里面登录（密码 / 短信 / 扫码），登录完成后自动创建 `ink-*` API Key。**所有平台插件都自己判断登录完成并自动关窗**（每个平台都轮询 profile 的 cookie 存储，看到控制台会话就关窗——浏览器约每 30 秒才把 cookie 写盘，所以通常在登录完成后**半分钟内**关窗，不必手动关闭，开着也行；Windows 还读窗口标题，窗口先到过登录/认证页、又回到控制台才算登录完成）。登录完成后这份新 profile 接管静默续期 | 额度 + 模型 |
| **浏览器登录 + 复用已有 Key** | 同上，但开窗前会先问一句要不要粘贴现有 Key（留空则新建） | 额度 + 模型 |
| **仅 API Key** | 只粘贴 Key；`GET /v1/models` 探活 | 只有模型 |
| **API Key + 控制台 token** | 粘贴 Key，再粘贴 `uaa-token=…` 那一项（DevTools → Application → Cookies，复制整条 `uaa-token=…` 即可，插件只取值）。**没有静默续期**：粘贴的 token 没有浏览器 SSO 会话，到期后重登或再粘 | 额度 + 模型 |

> 浏览器登录需要本机装有 Microsoft Edge、Google Chrome、Chromium、Brave 或 Thorium（标准安装位置：Windows 上是 Edge、Chrome、Brave、Thorium；macOS / Linux 上是 Edge、Chrome、Chromium、Brave、Thorium；可以用 `MAGPIE_INKSTONE_BROWSER` 指定路径）。Safari 用不了：插件要在单独的浏览器 profile 里登录，Safari 不支持。没有这些浏览器时，选「仅 API Key」，或「API Key + 控制台 token」（token 可以从任何浏览器里复制，包括 Safari）。
>
> 不读、不动你日常浏览器的任何数据：Edge/Chrome 136+ 禁止在默认用户目录上开调试端口，而且把真实 profile 从别的路径打开会清掉端砚登录态。插件的专用 profile 是唯一可行且安全的地方。

### 外部 Chromium（CDP）

在宿主进程设置 `INKSTONE_BROWSER_CDP=http://127.0.0.1:9222` 后，两种浏览器登录方式都会在专用 Chromium 中为每个账号打开隔离标签页。插件不使用默认上下文。调试端口请绑定回环地址，跨主机连接请使用 SSH 隧道。支持 HTTP(S) 和 WS(S) 地址，地址中不得包含用户名或密码。

启用 `keep_sign_in` 后，控制台令牌临近过期时，插件在该账号的上下文中续期。Chromium 重启后，插件在新上下文中恢复已保存的 `uaa-token`，再打开控制台。只有令牌更新且 `users/validate` 确认账号身份匹配时，才保存令牌和新上下文 ID。失败时插件清理新上下文；旧令牌过期后请重新登录。取消设置该变量不会为 CDP 账号启动本机浏览器。

账号的 Key 上限是 10 把，所以本插件建的 Key 名字是
`ink-<host>-<account>-<random>`（18 字符），清理只碰这个前缀，**手动建的 Key
永远不动**；默认保留最新两把、并始终保留本次登录创建的那把。

### 登录态复用与续期

`uaa-token` 是网页登录态，不是 OAuth refresh token；平台前端没有 refresh
逻辑。控制台的 SSO 会话**每个浏览器 profile 只有一份**：账号 B 登录落地就会
顶掉 profile 里账号 A 的会话——所以插件的**登录窗口永远用一次性干净
profile**（互不干扰，加新账号不用先登出），登录成功后这份 profile 接管
**静默续期**：快过期时 headless 打开控制台页面（SSO 会话还在就会换新
cookie）。

由此的归属规则：**静默续期只服务最后一次浏览器登录的账号**。更早登录的
账号 token 到期后需要重新走一次浏览器登录（续期读到别人的会话时会如实
点名并停止，不会把别人的 token 写进你的账号）。「API Key + 控制台 token」
粘贴登录的账号没有浏览器会话，从一开始就没有静默续期。

续期失败后，这个账号 15 分钟内不再开浏览器，之后每失败一次间隔翻倍，
最长 4 小时；SSO 会话本身没了（停在登录页），就不再续期，额度卡片提示
重新登录。关掉 `keep_sign_in` 就改成一次性 profile：登录完删除，过期后
手动重登。

## 模型

插件只使用 **OpenAI Chat Completions**（`https://discovery-api.intern-ai.org.cn/v1`）。
模型清单是两层 live 数据的交集：

- `GET /v1/models`（API Key）：这个 Key 真能调用的模型；
- `GET /api/tokenplan/v1/public/models`（无需登录）：上下文、输入类型、能力、价格。

决策模型 `intern-decision-4b`（SystemOne）不是聊天接口，不进聊天清单。插件把它登记为决策模型（`decides`），magpie 用它做路由组的 classifier，或决定路由组的模型与思考档。插件把 `{baseURL}/systemone` 转给端砚的 `/v1/systemone`，补上 noul 题的 criteria（缺了端砚会拒绝，依据是第三方接入的实测），并把 choice 的 choices 数组转成 criteria 对象。
**不做思考强度档位**：平台明确不支持通过请求参数开启/关闭/调整思考强度
（实测依据：2026-11 在免费三模型 `Agents-A1 / intern-s2 / Sage-A1.5` 上，
`reasoning_effort: "high"`、`reasoning.effort: "high"`、
`thinking.type: "enabled"` 全部返回 200 且回复内容与不带时相同——参数被
静默忽略），插件会把这些字段从请求里剥掉，免得别的入口带来的参数造成干扰。

**免费标记与倍率（magpie 专有展示字段，OpenCode 忽略）：**

- `free: true`：接口价（输入与输出）都是 0 的模型——与控制台自己的免费判定
  一致。2026-12 起书生与 Atria 系列都已标价，目前没有免费模型。
- `rate`：**推导值**，不是平台的官方倍率（平台没有倍率概念，只有"墨点/百万
  token"的绝对价）。归一化口径：**1000 墨点/1M 输入 token = x1**，保留三位有效数字——书生-A1.5 x0.004、书生-S2.1-Flash x0.008、书生-A1.5-Taiyi x0.032、Atria-Dawn x0.08、qwen3.8-27b x0.8、deepseek-v4.1-flash x1、glm-5.3 x8、kimi-k3.1-pro x13。
  免费模型不设 rate（magpie 的 `rate: 0` 表示"未提供"，不是免费）。rate 不参与
  计费，平台实际按 token 扣墨点。
- 价格从哪来：两者都只按控制台的公共模型接口
  （`GET /api/tokenplan/v1/public/models`，无需登录）现算，插件里不写死任何
  价格。每次 magpie 列模型时用它，10 分钟内读过就用读过的那份；读失败沿用上次
  读到的价格。还没读到过时（冷启动、登录前），价格算未知，不标免费也不标倍率。

## 图片与限制

平台对**单次请求里的图片**有硬性限制。体积与格式是 2026-11 早期在免费
`Agents-A1 / intern-s2 / Sage-A1.5` 与付费 `deepseek-v4.1-flash /
qwen3.8-27b / kimi-k2.6` 六个模型上一致的观察；张数 100 是**本地预检门槛**，
依据 [#1303](https://github.com/magpie-community/plugins/issues/1303) 报告人在
`Sage-S2.1-Flash` 上的实测（2026-11-18：9 张和 100 张内联被接受）：

| 限制 | 数值 |
|---|---|
| 单请求图片张数（本地预检） | ≤ **100** 张（base64 与 URL 引用都计入） |
| 单张图片体积 | ≤ **10 MB** |
| 单请求图片总体积 | ≤ **40 MB** |
| 支持的格式 | PNG / JPEG / WebP / GIF / BMP（SVG 等被拒） |

体积按**解码后的原图字节**算，不是 base64 字符串长度（base64 有 4/3 膨胀：
11 MB 的 base64 对应约 8.2 MB 原图，是放行的；16 MB 的 base64 对应约 12 MB
原图，会被拒）。

这些限制是**每请求**的、基于请求内容本身的——重试、换 Key 都绕不开。张数
按本次请求实际带上的图片算，重新发送的历史消息里的也算：只要后续请求仍带
超过 100 张，这个会话就一直失败。去掉旧图片，或开一个图片更少的新会话即可。

### 超限预检

插件在**发请求之前**就检查上面四项：超限的请求**不会发出去**，插件直接
返回一个 magpie 读得懂的「请求形状被拒」错误（400 + `extra inputs are not
permitted: …`）。magpie 对这种错误的处理是**问组里的下一个成员**，而且本家
不休息、不计失败——也就是说，如果你把端砚放进一个多模型的组，图片超限的
请求会自动落到组里别的模型上，任务不中断；端砚单独使用时，你会看到一条
说明清楚原因（几张图、多大、超了哪条）的错误，而不是平台那句读不出来的
原话。拒绝消息是中英双语的：英文主干给 magpie 匹配，中文括号给人看；张数
超限时会提示开一个图片更少的新会话。

### 错误码对照

| 端砚错误 | 含义 | 插件的处理 |
|---|---|---|
| `invalid_media` + "too many images in request" | 上游模型拒绝了张数（它的门槛可能低于 100） | 预检拦下超过 100 的请求；万一到达，翻译成形状错误 |
| `invalid_media` + "inline image exceeds configured byte limit" | 单张超 10 MB | 同上 |
| `invalid_media` + "cumulative image bytes exceeded …" | 总量超 40 MB | 同上。注意这条平台原话里的 "exceeded" 会让 magpie 误判成「额度用尽」从而休息好账号——插件翻译后的文案避开了这些词 |
| `invalid_media` + "unsupported media type" | 格式不支持（如 SVG） | 预检拦下 |
| `media_fetch_failed` (502) | URL 引用的图片平台拉取失败 | 翻译成形状错误（换一个能拉到的图床，或改用 base64） |
| `quota_exceeded` (429) | 5h/7d 窗口用尽（Anthropic 式响应，看 `Retry-After: 1` 头） | 原样透传，magpie 本来就认 429 |

### 工具 schema 的 `pattern`

端砚上游用 vLLM 的结构化输出编译工具 JSON Schema；vLLM 的 xgrammar 后端
只接受正则语言子集，`(?=…)`/`(?!…)` 等环视、反向引用、`\b`、`\p{…}`、
`(?i)` 这类写法会让整条带工具的请求 400（vllm-project/vllm#72663 /
#55153）。发请求前插件会删掉 xgrammar 编译不了的 `pattern`（只删这个
字段，工具和 schema 的其余部分不动；`^[a-z]+$`、`^(?:a|b)$` 这类普通
pattern 保留）。2026-12-28 在 `deepseek-v4.1-flash` 上实测：MiniMax Code 的
`miniapp` 工具 path pattern 带 `(?!/)`，整条请求 400；删掉这个 pattern 后
同样的 20 个工具请求 200。

## 额度卡片

有控制台登录态时，magpie 的账户卡显示：

- 墨点余额与可用墨点包数量；
- **5 小时 / 7 天**两个进度条（已用/总量、重置时间）；
- 每个可用墨点包一行（包名、剩余/总量、到期日）；
- RPM/TPM 限速。

按模型的 token 消耗明细不在额度卡上（那是用量页的事），额度卡只管额度。
读不到的字段不会显示成 0：额度读取失败时卡片说明原因，模型调用不受影响。

## 免费墨点领取（可选）

控制台首页加载时会 `POST /users/free-grant` 领当月免费墨点（幂等，没有按钮）。
本插件**不再自动调用这个接口**；改由 magpie 的 `auth.checkin` 钩子承接：
只有你在 magpie 里为该供应商的「签到」开启时，magpie 才会每天执行一次（幂等，
已领取返回 `done`）。未绑定手机号，或平台没有给这个账号发放（`has_received` 为
`false`，原因取自 `grant_check.reason`）时返回 `ineligible`，第二天再问，卡片不会因此报错。

## 安装

```sh
magpie plugin add @magpie-community/opencode-inkstone-auth
```

然后在 magpie 里给 `书生·端砚` 登录。

## 存储

`uaa-token` 与 API Key 和别的 magpie 钱包插件一样保存在 magpie 的
`auth.json` 里（明文）。`uaa-token` 等于网页登录态，能查看余额、创建 Key、
领取墨点：**不要分享 `auth.json`，不要把 token 贴到公开的截图或日志里**。

**专用浏览器 profile**（里面是活的登录态，等同一个能操作你账号的浏览器）：

- Windows：`%LOCALAPPDATA%\magpie\inkstone-browser`
- macOS / Linux：`$XDG_CONFIG_HOME/magpie/inkstone-browser`（默认 `~/.config/magpie/inkstone-browser`）

插件不把 token 写到任何其他地方；这个 profile 只用于登录/续期，删掉它只是
退出登录态，不影响 auth.json 里的 Key。

CDP 登录不创建本机浏览器配置。账号仍保存 API Key 和 `uaaToken`，`metadata.browserContextId` 只记录隔离上下文 ID。

## OpenCode 2.x

OpenCode 2.x 没有 `auth.usage` / `auth.refresh` / `auth.checkin`：额度卡片、静默续期和每日签到只在 magpie 里可用；Chat 模型在 2.x 照常可用（预检与改写随 loader 的 fetch 一样生效）。

## 旧入口迁移

旧的书生大模型 Chat/API 入口（`internlm.intern-ai.org.cn`）将按官方公告迁移：
2026-11-09 起只保留 Intern-S2，2027-01-26 起停用。本插件用的是新的
`discovery-api.intern-ai.org.cn`，不受该停用影响。

## 开发

```sh
bun test packages/inkstone
bun scripts/check.mjs inkstone
```

`testdata/public-models.json` 是一次真实的公共模型接口回复（模型 id 未改），
测试用它驱动解析与过滤。所有测试都在本地 fake 上跑，不触网。
`preflight.test.mjs` 里有一份 magpie 宿主 `shapeRefused` 词表的本地拷贝——
改预检文案时它会验证新的措辞仍然命中形状词、不触发排除词。

## License

MIT

## English

Unofficial. One console sign-in gives both the ink credits (balance, 5-hour and
7-day windows, credit packs) and the plan's models over OpenAI Chat Completions.

Four sign-in methods produce the same `intern-inkstone` account: a **browser
sign-in that asks which installed browser to open when two or more of Edge,
Chrome, Chromium, Brave and Thorium are present** (one click opens the plugin's own browser profile; the plugin
watches for the console session — the profile's cookie store, where the browser
flushes cookies on a timer, so the window closes within about half a minute, and on
Windows also the window title, back on the console after the sign-in page — and
closes it itself, then creates an `ink-*``
API key), the same browser sign-in with an
optional pasted key to reuse, API key only (models, no credit card), and API key
+ console token (pasted `uaa-token=…`, models and card). The sign-in window
carries no debugging port, so the console's captcha sees an ordinary browser.

Browser-created keys are named `ink-<host>-<account>-<random>` (18 characters).
Pruning (default on) touches only that prefix of this machine's and account's
keys, keeps the newest two and always the key created on this sign-in; manual
keys are never deleted. A dedicated browser profile keeps the console session
for silent renewal (`keep_sign_in`, default on); off, each login's profile is
deleted and an expired token needs a manual sign-in. A renewal that fails
opens no browser for that account for 15 minutes, then twice as long after
each failure in a row, up to 4 hours; one that finds the SSO session gone
stops until the account signs in again or a new token is pasted.

### External Chromium (CDP)

Set `INKSTONE_BROWSER_CDP=http://127.0.0.1:9222` to use a dedicated external Chromium for both browser sign-in methods. Keep the debugging port on loopback or use an SSH tunnel. The endpoint may use HTTP(S) or WS(S) without embedded credentials. Each account uses an isolated tab and context. The plugin leaves the default context alone.

With `keep_sign_in` enabled, renewal runs when the console token nears expiry. After Chromium restarts, the plugin restores the saved `uaa-token` in a new context before opening the console. It saves the new context ID and token only after the token changes and `users/validate` confirms the original account. On failure it discards the new context. Sign in again if the old token expires. Unsetting the endpoint never launches a local browser for these accounts.

The platform caps the pictures of one request. The sizes and formats are the
earlier (2026-11) observations, which agreed across six models — the free
`Agents-A1 / intern-s2 / Sage-A1.5` and the paid `deepseek-v4.1-flash /
qwen3.8-27b / kimi-k2.6`. The count of 100 is the **local preflight** threshold,
based on the [#1303](https://github.com/magpie-community/plugins/issues/1303)
reporter's measurement on the official endpoint with `Sage-S2.1-Flash`
(2026-11-18: 9 and 100 inline pictures accepted):

- at most **100** pictures (base64 and URL references both count);
- **10 MB** per picture and **40 MB** together, measured in decoded image bytes,
  not base64 characters (base64 grows by 4/3);
- PNG, JPEG, WebP, GIF and BMP are taken.

The caps are per request and content based — a retry or another key changes
nothing. The count covers the pictures the request actually carries, including
resubmitted history: the conversation keeps failing only while a later request
still carries more than 100. Leave the old pictures out, or start a new
conversation with fewer pictures.

The plugin checks those caps **before** the request leaves and refuses an over-
the-cap one locally, in the shape magpie reads as "this request's shape is
refused" (400 + "extra inputs are not permitted: …"): magpie asks the group's
next member, and this one rests nobody and counts no failure — in a model group
the task moves on; alone, you get a bilingual message saying which cap the
request passed and by how much (a count refusal also points to a new
conversation with fewer pictures). The plan's own image refusals, which magpie
would misread (its "cumulative image bytes exceeded …" hits magpie's quota words
and would rest a healthy account), are translated to the same shape; the plan's
own wording never reaches the response body. Inline images missing a `detail`
get `detail: "auto"`, and the reasoning fields the plan silently ignores are
stripped from the body (one live check on the free models: each of
`reasoning_effort`, `reasoning.effort` and `thinking.type` was answered 200 and
left the output unchanged — an observation, not a promise for every model).

Tool schemas are cleaned the same way: upstream vLLM compiles a tool's JSON
Schema with xgrammar, which accepts only a regular subset — lookarounds
(`(?=…)`/`(?!…)`), backreferences, `\b`, `\p{…}` or `(?i)` make the whole
tool-carrying request a 400 (vllm-project/vllm#72663 / #55153). Before sending,
the plugin deletes any `pattern` xgrammar cannot compile, leaving the rest of
the tool and schema untouched (plain patterns like `^[a-z]+$` or `^(?:a|b)$`
stay). MiniMax Code's `miniapp` tool carries `(?!/)` in its path pattern; on
`deepseek-v4.1-flash` the same 20-tool request went from 400 to 200 once it was
removed (2026-12-28).

`intern-decision-4b` is a SystemOne decision model, not a chat candidate. It is
listed as a decision model (`decides`); magpie uses it as a routing group's
classifier or to pick its model and effort. The plugin forwards
`{baseURL}/systemone` to `/v1/systemone`, fills the criteria a noul question needs
(the platform rejects it without them, per a third-party integration), and turns
a choice's `choices` array into the criteria object. The plan takes no
reasoning-effort controls (it silently ignores them), so the
plugin strips those fields. `free` marks the models the console prices at zero;
`rate` is a derived display multiplier against 1000 ink points per 1M input
tokens, to three significant digits (书生-A1.5's 4 is x0.004), not the
platform's own (the platform has none). Both are worked out from the
console's public models page on every listing (read again after 10
minutes; a failed read keeps the last prices); nothing in the plugin
holds a price, so before the page is first read a model has neither.

The daily free ink points (`POST /users/free-grant`) run through magpie's
check-in hook when you turn it on, once a day, idempotent; an account without a
bound phone number, or one the platform grants nothing (`has_received: false`,
with `grant_check.reason` as why), reports `ineligible` and is asked again the
next day.

## License

MIT
