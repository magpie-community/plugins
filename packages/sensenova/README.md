# SenseNova (商汤日日新) Token Plan

SenseNova（商汤日日新）**Token Plan** 的积分额度与模型，接进 OpenCode 和
[magpie](https://usemagpie.ai)：一次登录同时拿到**额度**（积分池、5 小时 /
7 天窗口、返赠余额与到期）和**模型**（控制台计划内的模型，OpenAI 兼容推理）。

> 非官方插件，风险自负。本包与商汤无隶属或背书关系。它读取控制台未公开的
> `pool-usage` 接口，浏览器登录会在本机起一个一次性 Chromium，并会在你自己的
> 账号里创建（开启清理时也会删除）名为 `magpie-*` 的 API Key。平台没有公开
> 这些接口，随时可能变化或失效。本插件不绕过验证码、限流或任何平台限制。

## 登录

三条路，产出的都是同一个 `sensenova-token-plan` 账号。

| 方式 | 做什么 | 需要 |
|---|---|---|
| **浏览器登录（看额度；留空新建 Key，粘贴则复用），首选** | 起一个一次性 Chromium 窗口，在窗口里登录控制台（密码、短信码或扫码均可）。插件在 OAuth 回调落地时截住 `code`；可粘贴已有 API Key 直接复用，留空则新建 `magpie-*` API Key（控制台列表当前返回脱敏值，留空无法自动复用旧 Key） | 有 Edge、Chrome、Chromium、Brave 或 Thorium 的桌面环境（标准安装位置，Windows 上还会认其中被设为默认浏览器的那个，装在哪都行；装了两个及以上时先问用哪个；也可以在插件选项 `browser` 里填浏览器的可执行文件或所在文件夹，填了就只用它） |
| **账号密码登录（无头环境备用，不保存密码）** | 控制台自己的 OIDC 授权码流，密码在本机封成 JWE 后才离开，明文不上网、不落盘。可同时粘贴一个已有的 API Key | 无（无头可用） |
| **仅 API Key（长期可用；不显示额度）** | 只用粘贴的 key 服务模型；不受控制台约 2.3 天会话上限影响，额度不可见 | 一个 API Key |

账号密码登录必须拿到控制台的 `refresh_token`：服务端不返回时登录会直接失败，
不会再留下一个 access token 过期后读不到额度、也永远续不了期的账号。控制台用
401 或 403 拒绝过期会话，额度读取在两者上都会续期一次。

**平台会话寿命与解耦**：商汤对单次控制台 OAuth 会话（无论浏览器登录还是账号密码登录，
共用同一套 `client_id=nova` 会话）存在约 **54–58 小时（~2.3 天）** 的绝对上限；
浏览器登录保存的 `oauth2_authentication_session` cookie 有效期为 **3 小时**。
插件从不保存密码，因此超过平台上限后无法自动续期额度会话。
**但模型调用走的是长期有效的 API Key，不受 OAuth 会话过期影响**：只要账号里已有
`apiKey`，额度会话返回 `invalid_grant` 后，插件会返回 `signIn: "kept"`（而非
`expired`），账号保持在线、不降级路由、也不再重复打刷新接口或弹出无头浏览器；
只在额度卡片提示重新登录恢复额度查看。没有 `apiKey` 的纯 OAuth 账号仍会标记过期。
重新登录时可直接粘贴已有 API Key 复用，避免重复新建 Key（控制台列表接口当前返回带 `*` 脱敏的 `api_key`，留空无法自动取回旧明文，会新建一个 Key；如需限制旧 Key 数量可开启下方的 **Prune old magpie API keys**）。
此外，账号已有可用 `apiKey` 且收到 `invalid_grant` 时，插件不再于冷启动时拉起无头浏览器兜底，直接静默并等待下次手动登录。

设置 `SENSENOVA_BROWSER_CDP` 后，浏览器登录改为连接这个专用 Chromium
（`http(s)://` 或 `ws(s)://`，不能带用户名密码），不再启动本机浏览器。
每个账号的登录标签页在独立的 `BrowserContext` 里，默认上下文既不读也不写。
登录时把该上下文里平台域名下的会话 cookie 密封保存；外部 Chromium 重启、
上下文丢失后，下一次续期用这份会话材料静默重新授权——只有恢复出的身份与
本账号一致、并且平台用它读过一次额度，才保存新的 `browserContextId`。任何
一步失败都销毁新上下文，回到原来的刷新令牌流程。本机浏览器登录同样保存
平台 cookie；刷新令牌被平台吊销时，下一次续期用无头浏览器带着这份会话
材料静默重新授权，身份与额度校验通过才采用新令牌，失败仍回到原来的流程。

浏览器登录创建的 Key 名为 `magpie-<host>-<账号哈希>-…`：**另一台机器的、
或另一个 SenseNova 账号的 Key 都不会被复用或删除。** 同一个账号保存了两次时，
两条记录共用这组 Key。provider 设置里有两个开关：

- **Create an API key on browser sign-in**（默认开）：浏览器登录后，若本机没有
  可复用的 Key，就在账号上创建一个。
- **Prune old magpie API keys**（默认关）：只保留**本账号**最新的两个
  `magpie-*` Key，删除更旧的。手动创建的 Key、以及名字属于别的 SenseNova
  账号的 Key 永不删除；创建时间读不出的 Key 也永不删除。

## 额度

读 `GET /lite/console/v1/tokenplan/pool-usage`，把每个积分池的
`window_5h` / `window_7d` 显示成额度窗口，把 `grant_balance` 显示成卡片的
**余额**——数字（magpie 自己的千分位格式）加「积分」，到期时间紧凑地跟在
旁边（`· 11-04 到期`，跨年带年份）。到期是**积分的到期**，不是套餐的，所以
不放进卡片头部的套餐到期位（`until`）。多个积分池的赠款相加，到期取最早的
一个。

窗口的 `used` 是已用份额；控制台没给 `used` 时用 `limit - remaining` 兜底；
两者都没有的窗口跳过，而不是显示成 0%（那会读成「一点没用」）。超支不截断。

通用池的窗口带 `notModels`（专属池的模型），Flash-Lite 池的窗口带 `models`：
商汤先从 Flash-Lite 自己的池扣费，所以通用池用满时不应连带卡住仍有余额的
Flash-Lite。

## 模型

模型列表是**账号目录 ∩ 计划覆盖**：计划不覆盖的模型（平台会回 403）不会列出。
目录请求返回 403 时保留已声明的模型（401 才算登录失效、清空）。DeepSeek 系列的输出上限用实测值（393,216 / 384,000，2026-10-29 在真实账号上
测到），而不是目录里偏保守的 `max_output_length`。没有 API Key 的账号不列
模型；被平台拒绝的 key 也不列。官方文档逐个写明档位的模型给文档里的档位
（`sensenova-6.9-flash` none/low/high/max，`sensenova-6.8-flash-lite` none/low/medium/high/max，`sensenova-6.8-flash` none/low/high/max，`deepseek-flash`
none/low/high/max，`glm-5.3` low/high/max，`kimi-k3` low/medium/high/max）；
其余会推理的模型给出 `none` / `low` / `high` / `max` 四档。目录接口已不再给出
推理档位字段，插件以内置清单为准、并与实时目录取并集；只列 `businesses` 含
`tokenplan` 的模型，Responses 协议只列其端点支持的四个模型。视频输入只有 Chat 协议支持（deepseek-flash）。

## 限流与推荐设置

实测（单账号、单模型）：RPM 允许一次连发 5 次，之后约每 12 秒回 1 次；TPM 约
100 万非缓存 token/分钟（`cache_read` 不计）；失败的尝试同样占一次 RPM。
免费计划的 5 个账号还共用一个资源池，池被占满时会直接返回
`resource pool tpm exhausted` / `resource pool instance tpm exhausted`，与账号
自己的用量无关。DeepSeek Flash 的请求常有几十万 token，一次就能占掉池子的大半；
`glm-5.3` 每次只有几千 token，所以体感上稳得多。

插件不在本地模拟限流桶，也不提前拒绝请求；这些交给 magpie 自带的设置：

    magpie provider rpm sensenova-token-plan 5
    magpie provider queue sensenova-token-plan refuse
    magpie provider rest-cap sensenova-token-plan 1m
    magpie provider retry-in-place sensenova-token-plan no
    magpie provider retries sensenova-token-plan count=1
    magpie provider set sensenova-token-plan patience=2m

`limitRestOff` 保持 `true`：共享池的 429 不是某个账号的错，让 5 个账号各自休息
只会一起锁死；快速失败、换下一个成员或等池恢复即可。大上下文（如 200k token
以上）建议在路由组里加一条 `tokens=` 规则，先走更稳的成员，不要直接压在
SenseNova 的 DeepSeek 上。

## OpenCode 2.x

2.x 的桥没有 magpie 的 `auth.usage`、`auth.refresh` 和 provider options 的位置：
在 OpenCode 2.x 下没有额度卡片、也不会自动续期（对话仍走 API Key）。密码输入
在那里显示为普通文本框。

## 凭证

Windows 上用 DPAPI 密封后再保存（`dpapi:…`），只有你自己的 Windows 用户能读。
Windows 上 DPAPI 不可用时（漫游配置、损坏的 profile、没有用户凭据的会话）回退
明文并记录原因，账号不会因此刷新失败。其他平台没有 DPAPI，按 0.1.x 的做法存明文
（magpie 把它放在你自己的数据目录里）。外部登录的会话 cookie 同样密封在
`browserSession` 里；`metadata` 只有 `browserContextId`，不含凭据。

另外，`repair_reasoning_alias`（默认开）修复 magpie#7668：只在支持的
SenseNova 6.8 Flash 模型的 chat-completions 路径上，发送前从同时带 `reasoning`
和 `reasoning_content` 的 assistant 消息里删掉 `reasoning`，保留
`reasoning_content`（与 magpie core 一致）。单独的 `reasoning` 是真实思考文本，
不会改动；user/tool 消息、其他模型和其他路径也原样通过。它有独立开关：关掉
`context_guard` 不影响此项；`context_guard` 本身不修改请求体。

## 开发

    bun test packages/sensenova
    bun scripts/check.mjs sensenova

`testdata/` 里有一次真实的 `/v1/models` 回复和一次真实的 `pool-usage` 回复
（只替换了账号自己的 pool id），解析器由平台的原始字节驱动。

## English

Unofficial. Three sign-in methods produce the same `sensenova-token-plan` account:
browser sign-in (one-off Chromium — Edge, Chrome, Chromium, Brave or Thorium
from its standard install location, and on Windows the default browser when it
is one of them, wherever it is; when two or more are installed it asks which;
the plugin's `browser` option, an executable or its folder, names the one to
use — CDP capture of the OAuth redirect, then reuse or
create a Token Plan API key), the console password walk (headless fallback; the
password is sealed to a JWE before it leaves the machine), and API key only
(models, no credit pools).

The account-password sign-in must get the console's `refresh_token`: when the
server returns none the sign-in fails outright, so no account is saved that
reads credits for three hours and then can never renew. The console refuses an
expired session with 401 or 403; a credit read renews once on either.

When the console OAuth session ends, **models keep running as long as the account
holds an API key**: SenseNova caps a console OAuth session (`client_id=nova`,
shared by both browser and password sign-in) at roughly **54–58 hours (~2.3 days)**
regardless of how often the refresh token rotates, and the saved
`oauth2_authentication_session` cookie lasts **3 hours**. The plugin keeps no
password, so it cannot renew past that server-side cap. When `invalid_grant`
happens on an account that has a usable API key, `usage` answers `signIn: "kept"`
and `refresh` stays silent (no retry loop, no headless popup) so the account is
not marked lapsed or demoted in routing; only the credit card asks to sign in
again. Accounts without an API key are still marked `signIn: "expired"`.
Browser sign-in now accepts an optional existing `sk-...` API key to reuse it
without creating a new key (the console's list endpoint currently returns masked
`api_key` values containing `*`, so leaving the field empty cannot recover an
old plaintext key and creates a new one; enable `prune_old_keys` to cap old
`magpie-*` keys). On `invalid_grant`, accounts with a usable API key also skip
local headless browser recovery so restarts do not spawn timed-out browsers.

`SENSENOVA_BROWSER_CDP` switches browser sign-in to that dedicated Chromium
(`http(s)://` or `ws(s)://`, no credentials in the URL) and never launches a
local browser. Each account's login tab lives in its own `BrowserContext`; the
default context is neither read nor written. The platform-host cookies of that
context are sealed and saved with the account. When the external Chromium
restarts and the context is gone, the next renewal silently re-authorizes from
that saved session: a new `browserContextId` is saved only after the recovered
identity matches this account and the platform serves a request with the
recovered token. Any failure disposes the new context and falls back to the
refresh token. A local browser sign-in saves the same platform cookies; when
the platform revokes the refresh token, the next renewal re-authorizes
silently in a headless browser carrying that session, and the new tokens are
used only after identity and quota checks pass.

Browser-created keys are named `magpie-<host>-<account-hash>-…`. Another machine's
or another SenseNova account's keys are never reused or pruned; two saved sign-ins of
the same account share the prefix. Two provider options:
create a key on browser sign-in (default on), prune old magpie keys (default off,
keeps this account's newest two).

A third option adds the context guard. It never judges a request before it is
sent — HTTP 200 and every non-400 response pass through untouched, so a request
the vendor serves is never blocked locally. After an upstream generic 400
(`inference request is invalid`) an estimate of the prompt decides whether to
re-label it as `400 context_length_exceeded`, keeping the vendor's message:

- **Low estimate (default)** — the deliberately LOW under-count. A generic 400
  is re-labelled only when that estimate already reaches the declared window.
  It is not a mathematical lower bound, so a false positive is still possible.
- **Generous estimate (`context_guard_generous_estimate`, off by default)** —
  the entropy-fitted HIGH estimate, which re-labels more generic 400s. It is not
  a tokenizer or a mathematical upper bound; a false positive costs at most one
  extra context compaction/retry and never blocks a served request.

Separately, `repair_reasoning_alias` (default on) fixes magpie#7668 on the
chat-completions path for the exact supported SenseNova 6.8 Flash ids. Before
sending, it deletes `reasoning` only from an `assistant` message that also
carries `reasoning_content`, and keeps `reasoning_content` as magpie core does.
A lone `reasoning` is real thinking text and is left alone; user and tool
messages, other models and other paths pass through untouched. It has its own
switch: turning `context_guard` off does not turn this repair off. The guard
itself does not touch the request body.

The low estimator under-counts measured text families (English ~6 bytes/token with measured run caps of 8/128/16/8/64, CJK 0.4/char, digits 3.5/char, emoji 2, images skipped, reply budget not counted); on the 21 training families it never exceeds the real count (median 0.58x). The high estimator is entropy-band calibrated on 33 API-measured families; it favours recall over precision. The full 33-family corpus (21 training + 12 held-out; each row has the exact text and API prompt_tokens/content) is committed in `testdata/high-estimator-corpus.json`. Across all 38 measured families (those 33 plus five magpie-core repeated-word fixtures) the high estimate stays at or above the real count, min 1.005x, median ~1.9x, max 3.08x. Structural overhead is per wire: chat 100 (measured 127), Anthropic 4, Responses 4. The window comes from the live catalogue.


The guard covers **sensenova-\* models only**: SenseNova's 400 is the
ambiguous one, so re-labelling it is the only way to tell an over-window request
from a malformed one. DeepSeek answers with a precise Go error
(`json: cannot unmarshal ...`), so its 400 already says what went wrong — guarding
it there would add false-classification risk without adding disambiguation. Two
options control the guard, plus the separate repair switch:

- `context_guard` (default on) — the guard itself; off disables it everywhere and keeps every vendor error.
- `context_guard_generous_estimate` (default off) — classify with the high estimate instead of the default low one.
- `repair_reasoning_alias` (default on) — on the chat-completions path of the
  exact supported SenseNova 6.8 Flash ids, drop `reasoning` only from assistant
  messages that also carry `reasoning_content`; keep `reasoning_content`. A
  lone `reasoning`, user/tool messages, other models and other paths pass
  through untouched. Independent of the guard.

The credit-pool windows carry `notModels` for the dedicated pool's models so a full
general pool does not gate Flash-Lite. The model listing is the catalogue
intersected with the plan's coverage. On Windows credentials are DPAPI-sealed; when
DPAPI refuses (roaming profile, damaged profile, a session without the user's
credentials) the value is stored in plaintext with a logged reason, and the other
platforms store plaintext too (the 0.1.x behaviour). An external sign-in's session
cookies are sealed the same way in `browserSession`; `metadata` holds only
`browserContextId`, never a credential.

Rate limits, measured per account and model: 5 requests may burst at once, then
about 1 every 12 seconds; TPM is about 1M uncached tokens a minute (`cache_read`
is not counted); failed attempts still spend an RPM token. The free plan's five
accounts also share one resource pool, which returns `resource pool tpm
exhausted` / `resource pool instance tpm exhausted` when full regardless of this
account's own usage. DeepSeek Flash requests are often hundreds of thousands of
tokens and take most of the pool in one call, while `glm-5.3` stays in the
thousands. The plugin does not simulate buckets or reject requests ahead of
time; use magpie's own settings:

    magpie provider rpm sensenova-token-plan 5
    magpie provider queue sensenova-token-plan refuse
    magpie provider rest-cap sensenova-token-plan 1m
    magpie provider retry-in-place sensenova-token-plan no
    magpie provider retries sensenova-token-plan count=1
    magpie provider set sensenova-token-plan patience=2m

Keep `limitRestOff` true: a shared-pool 429 is not one account's fault, and
resting all five accounts locks them out together; fail fast and let routing
move on or wait for the pool. For large contexts (200k tokens and up) add a
`tokens=` rule to the routing group so a steadier member goes first instead of
SenseNova's DeepSeek.

## 许可证

MIT