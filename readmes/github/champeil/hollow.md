# Hollow API — magpie 插件

把 [Hollow API](https://hollowapi.cv)（new-api 架构的中转站）接进
[magpie](https://usemagpie.ai)：登录 API key 后，Hollow 的模型以
`hollow/hollow-<模型名>` 出现在 magpie 里，用量卡显示服务器的真实余额。

## ⚠️ 使用前先看：自动轮换

**这个插件会参与 magpie 的自动路由和故障切换，请慎重使用。**

- 你在 magpie 里加的**每一个 Hollow key 都是一个账号**。某个账号额度
  用完（402/403 余额不足）时，插件会让它休息到 UTC 零点重置，
  magpie 会**自动切到下一个账号**继续请求，不会停下来问你。
- 如果你在 magpie 里开了**跨 provider 的自动路由/故障切换**（比如
  按价格、用量或可用性自动选模型），Hollow 的模型也可能被自动选中，
  或者 Hollow 不可用时请求被自动转到你 magpie 里的其他模型/provider。
  这是 magpie 的路由行为，不是插件私自调用——但结果就是：
  **你以为在用 A 模型，实际可能已经切到 B 了。**
- v0.2.0 起模型名加了 `hollow-` 前缀（如 `hollow/hollow-gpt-6.2-sol`）。
  原因：magpie 会把两个以上 provider 都提供的同名模型自动组成
  auto 路由组并轮换，旧版模型名和别家撞名，装上插件就可能把你
  固定用的模型劫持进轮换。加前缀后不再撞名。
- 不想被自动切换的话：给 agent **固定指定模型**（如
  `hollow/hollow-gpt-6.2-sol`），并在 magpie 的路由设置里关掉自动切换/
  故障转移，或者把 Hollow 排除在自动路由池之外。只加一个 key 时，
  账号间轮换也不会发生。
- 额度不是无限的：每日免费额度（UTC 零点重置）加额外余额，
  用完就等重置或切账号。模型表里的 cost 是按 Hollow 定价折算的
  额度消耗速度，不是免费无限用。

## 用量怎么显示

Hollow 开放了远程用量接口（`GET /api/usage/token/`，API key 鉴权），
所以用量卡是服务器的真实数字、实时读取，不做本地统计，也不会为了
显示用量额外发聊天请求。每日额度在 UTC 零点重置，额外余额（邀请
奖励、Gold 余额等）一并计入。

注意：每日额度金额 Hollow 自己的说法不一致——文档写 $100/天，
2026-12-28 的公告写 $250/天。插件不写死金额，只读服务器返回的
真实余额。

## 模型

免费组模型（2026-12-29 按 hollowapi.cv 的 `/api/pricing` 核对）：
gpt-6-luna、gpt-6.1-sol、gpt-6.2-sol、gpt-5.4-mini、
claude-haiku-5-5、mistral-small-2603、tinfoil/gemma4-31b、
tinfoil/gpt-oss-120b。登录后以你账号 `/v1/models` 的实际列表为准，
key 能用的 Premium/Gold 模型也会出现。上下文是 Hollow 宣称的
2M 虚拟窗口（上游原生约 800K，中段压缩）。

并发默认每账号 10（插件选项 `maxConcurrency` 可改）。429
（上游并发限制）原样透传，不会把账号封到第二天。

## 安装

```sh
magpie plugin add github:champeil/hollow
magpie plugin login hollow
```

key 在 <https://hollowapi.cv/keys> 创建（`sk-…` 开头）。输入的 key
会先拿去 `/v1/models` 验证，通过后由 magpie 存进
`plugin-auth.json`（权限 600），插件自己不保存 key。再登录一个
key 就是多一个轮换账号。

## 其他注意事项

- **一人一号**是这类中转站的通常规矩。多账号轮换是 magpie 的
  通用机制，用不用、怎么用请先看 Hollow 的条款，风险自担。
- Hollow 换过域名（旧站 hollow.kz.ci → hollowapi.cv），网站本身
  偶有打不开的情况；插件只依赖 API 接口，接口通就能用。
- 用量卡上有「★ Star on GitHub」按钮，点了打开本仓库。

---

# Hollow API — magpie plugin (English)

A [magpie](https://usemagpie.ai) provider plugin for
[Hollow API](https://hollowapi.cv), a new-api based relay. Sign in with
an API key and Hollow's models appear in magpie as `hollow/hollow-<model>`,
with the usage card showing the server's real balance.

## ⚠️ Read first: automatic rotation

**This plugin takes part in magpie's automatic routing and failover.
Use it with care.**

- **Every Hollow key you add is an account.** When one runs out of
  balance (402/403), the plugin benches it until the 00:00 UTC reset
  and magpie **automatically switches to the next account** — it does
  not stop to ask.
- If you have **cross-provider auto-routing / failover** enabled in
  magpie (pick by price, usage or availability), Hollow models may be
  picked automatically, and requests may fail over to other
  models/providers in your magpie when Hollow is unavailable. That is
  magpie's routing, not the plugin calling things on its own — but the
  effect is the same: **you may think you are on model A while the
  request actually went to model B.**
- Since v0.2.0 model names carry a `hollow-` prefix (e.g.
  `hollow/hollow-gpt-6.2-sol`). Why: magpie auto-groups a model id
  that two or more providers serve and rotates between them, so the
  old colliding ids could hijack a model you had pinned. The prefix
  prevents the collision.
- To avoid surprises: **pin the model** for your agent (e.g.
  `hollow/hollow-gpt-6.2-sol`), turn off auto-switching/failover in magpie's
  routing settings, or exclude Hollow from the auto-routing pool.
  With a single key there is no account rotation either.
- The allowance is not unlimited: a daily free allowance (resetting
  00:00 UTC) plus any extra balance. Model costs in the table are the
  rate at which requests burn that allowance, not "free forever".

## Usage figures

Hollow exposes usage remotely (`GET /api/usage/token/`, API-key auth),
so the usage card shows the server's own numbers in real time — no
local counting, no probe chat. The daily allowance resets at
00:00 UTC; extra balance (referral credit, Gold, …) is included.

Note: Hollow's own figures disagree — docs say $100/day, a
2026-12-28 announcement says $250/day. The plugin hard-codes neither;
it reads the real balance from the server.

## Models

Free group (checked 2026-12-29 against hollowapi.cv `/api/pricing`):
gpt-6-luna, gpt-6.1-sol, gpt-6.2-sol, gpt-5.4-mini,
claude-haiku-5-5, mistral-small-2603, tinfoil/gemma4-31b,
tinfoil/gpt-oss-120b. After sign-in, your account's own `/v1/models`
listing wins, including any Premium/Gold models your key can reach.
Context is Hollow's advertised 2M virtual window (~800K native
upstream, middle-out compaction).

Concurrency defaults to 10 per account (option `maxConcurrency`).
429s (upstream concurrency) pass through untouched; they never bench
an account for the day.

## Install

```sh
magpie plugin add github:champeil/hollow
magpie plugin login hollow
```

Keys come from <https://hollowapi.cv/keys> (`sk-…`). The entered key
is checked against `/v1/models` before magpie saves it in
`plugin-auth.json` (mode 600); the plugin itself stores no key.
Signing in with another key adds another rotation account.

## Notes

- **One account per person** is the usual relay rule. Multi-account
  rotation is magpie's generic mechanism — check Hollow's terms
  before relying on several accounts; the risk is yours.
- Hollow moved domains (hollow.kz.ci → hollowapi.cv) and its website
  is occasionally unreachable; the plugin only needs the API.
- The usage card carries a "★ Star on GitHub" button that opens this
  repository.

MIT. Modelled on the author's
[megaseek](https://github.com/champeil/megaseek) plugin.
