# Hollow API

A [magpie](https://usemagpie.ai) provider plugin for
[Hollow API](https://hollowapi.cv) — a new-api based relay with a
**daily free allowance** (resets 00:00 UTC) plus whatever extra
balance the account holds (referral credit, Gold balance for Premium
models).

> **用量说明 / Note on usage figures.** Hollow 开放了远程获取用量的接口
> （`GET /api/usage/token/`，用 API key 鉴权），所以用量是服务器的真实
> 数字、实时读取，不需要本地统计，也不会为了显示用量额外发聊天请求。
> 每日免费额度在 UTC 零点重置，额外额度（邀请奖励、Gold
> 余额等）一并计入窗口显示。
>
> Hollow exposes usage remotely (`GET /api/usage/token/`, authenticated
> with the API key), so the figures are the server's own, read in real
> time — no local counting, and no probe chat spent just to display them.
> The daily free allowance resets at 00:00 UTC; extra balance
> (referral credit, Gold, …) is included in the same window.

What the plugin adds beyond a plain `providers.json` entry:

- **Real-time usage.** `usage` reads `/api/usage/token/` and converts
  quota units to USD (`quota_per_unit` 500000). Extra-balance fields the
  fork returns beyond the standard granted/used/available are surfaced
  in the display line instead of dropped.
- **Rotation.** Each key is a magpie account; usage windows order them.
  A 402/403 insufficient-balance answer gains a `Retry-After` to the
  next UTC midnight, so a spent account sits out until the daily reset
  and the next key takes over. A 429 (upstream concurrency, or
  gpt-6.3-astra's 3 RPM) passes through untouched.
- **Models from the account.** The free group (gpt-6-luna, gpt-6.1-sol,
  gpt-6.2-sol, gpt-5.4-mini, claude-haiku-5-5, mistral-small-2603,
  tinfoil/gemma4-31b, tinfoil/gpt-oss-120b) is declared up front; the signed-in
  account's own `/v1/models` listing replaces it, so Premium/Gold models
  the key can reach show up too. Context is the advertised 2M virtual
  window.
- **Concurrency.** The gateway declares no rate limit; the plugin caps
  each account at 10 concurrent requests (option `maxConcurrency`).

## Install

```sh
magpie plugin add github:champeil/hollow
# or from a local checkout: magpie plugin add ./hollow
magpie plugin login hollow
```

Then pick e.g. `hollow/gpt-6.2-sol` as an agent's model. Keys come from
<https://hollowapi.cv/keys> (`sk-…`); the entered key is checked against
`/v1/models` before magpie saves it in `plugin-auth.json` (mode 600),
and adding another key creates another account for rotation.

## Notes

- Free-model costs in the model table come from `/api/pricing`
  (checked 2026-12-29 at hollowapi.cv).
- The daily allowance figure differs between Hollow's docs ($100) and
  its announcements ($250); the plugin reads the real balance from the
  server either way.
- One account per person is the usual relay rule; multi-account rotation
  is magpie's generic mechanism — check Hollow's terms before relying
  on several accounts.

MIT. Modelled on the author's
[megaseek](https://github.com/champeil/megaseek) plugin.
