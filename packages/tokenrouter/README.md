# TokenRouter for magpie

An unofficial magpie plugin that adds [TokenRouter](https://www.tokenrouter.com) as a provider.

- Provider id `tokenrouter`, API base `https://api.tokenrouter.com/v1`.
- Sign in with a TokenRouter API key (`sk-…` or `tr-…`); a management key is optional.
- Models come from TokenRouter's live `GET /v1/models`, priced with the public
  `GET /api/pricing`.
- The account card shows the wallet (top-up + voucher) when a management key is present, or the
  API key's own quota otherwise, plus the key's expiry and a button to the TokenRouter console.
- Requests run through magpie with the API key; OpenAI Chat Completions, OpenAI Responses,
  Anthropic Messages and Gemini models are supported according to the model's endpoint types.

The plugin is ESM only, has no runtime dependencies, and targets magpie `>= 0.1.6179` on
Node.js `>= 20.3` (it uses `AbortSignal.timeout` and `AbortSignal.any`).

## Install

```bash
magpie plugin add @magpie-community/opencode-tokenrouter-auth
```

From a checkout of the community repository, `magpie plugin add ./packages/tokenrouter` installs
the same package locally.

### Before you sign in: the provider id

If TokenRouter is already configured by hand as a custom provider with the id `tokenrouter`,
remove it first:

```bash
magpie provider rm tokenrouter
```

Until the custom provider is gone, magpie lists this plugin's provider as `tokenrouter-plugin`
(its normal rule when a custom provider already owns the id), and `tokenrouter/<model>` in agent
configs keeps pointing at the custom provider. Once the custom entry is removed and the plugin is
signed in, `tokenrouter/<model>` resolves to the plugin, so existing agent configs keep working.

## Sign in

```bash
magpie plugin login tokenrouter
```

One method, “TokenRouter API key + Management Key”, with two prompts:

- **API key — required.** This key signs model requests. It is verified against `/v1/models`
  during sign-in, so a revoked or mistyped key fails immediately.
- **Management key — optional.** It unlocks the wallet card (wallet balance, the signed-in key's
  quota and expiry). Without it the plugin still signs in and serves requests; the card falls back
  to the key's own quota.

The management key is not accepted by the model API. Verified against the live service on
2026-12-11: `/v1/models` and `/v1/chat/completions` both answered `401` when called with the
management key. It is used only for wallet and key-list reads.

Neither key lives in this package. The management key is stored only in magpie's
`plugin-auth.json` (mode `600`), inside the provider's auth metadata, and it is kept there only
after TokenRouter's key list confirmed that the signed-in API key belongs to the management key's
account; if that list cannot be read, the plugin signs in with the API key alone and the card uses
the key quota instead of another account's wallet.

## What the card shows

The card copy is Chinese (`钱包余额`, `当前 Key`, `当前 Key 额度`, `Key 额度`, `不限额`).

- **With a management key** — plan `TokenRouter` (`钱包余额`):
  - the wallet balance, `topUpBalance + voucherEfficientAmount`, both already in USD as the
    Management API returns them (no currency conversion);
  - the signed-in key's quota (`当前 Key 额度`, used against used + remaining) or a `不限额`
    (no limit) badge when the key has an unlimited quota — when TokenRouter's key list can match
    the signed-in key; otherwise the wallet window stands alone;
  - the key's expiry, when TokenRouter reports one;
  - the signed-in key's name or masked key as the account label.
- **Without a management key** — plan `TokenRouter Key`, read with the API key from
  `/v1/dashboard/billing/subscription` and `/v1/dashboard/billing/usage`:
  - an unlimited key (`hard_limit_usd >= 100000000` is TokenRouter's sentinel) shows `不限额`;
  - a limited key shows used / total and `剩余 $x`;
  - the usage window is the current UTC day (`?start_date=<UTC date>&end_date=<UTC date>`), so
    usage from earlier days is not part of the figure.

Where magpie draws card actions, the card also carries a **console button** that opens
`https://www.tokenrouter.com/console`. It performs no request and spends nothing.

## Models

The model list is never a static snapshot: it is read live from `GET /v1/models` with the API key
and merged with the public `GET /api/pricing` (cached in memory for 10 minutes; a failed read
keeps the previous prices). If the model list cannot be read, magpie keeps the last one.

Each model is mapped to the package and base its TokenRouter endpoint types call for:

| TokenRouter endpoint types            | `api.npm`                   | `api.url`                            |
| ------------------------------------- | --------------------------- | ------------------------------------ |
| `anthropic`, `anthropic-compatible`   | `@ai-sdk/anthropic`         | `https://api.tokenrouter.com/v1`     |
| `gemini`                              | `@ai-sdk/google`            | `https://api.tokenrouter.com/v1beta` |
| `openai-response` only                | `@ai-sdk/openai`            | `https://api.tokenrouter.com/v1`     |
| `openai`, `openai-compatible`, others | `@ai-sdk/openai-compatible` | `https://api.tokenrouter.com/v1`     |

When a model supports several types, Anthropic wins over Gemini, Gemini over Responses-only, and
Responses-only over OpenAI-compatible. Embeddings, image and video models are listed too.

Prices are USD per 1M tokens. `tiered_pricing` is used when present (its first tier); otherwise
input is `model_ratio × 2`, output input × `completion_ratio`, and cache read input ×
`cache_ratio`. A model counts as free only when its pricing row reports both `model_ratio` and
`model_price` at or below zero. Image and video models get zero token cost because TokenRouter
bills them per request upstream.

TokenRouter publishes no context window or reasoning levels, so models list with context `0` and
reasoning off. Set those in magpie's model editor; the values are kept as model overrides.

## Security

- The management key is account-wide: it can inspect and control every API key of the account.
  This plugin only reads with it (wallet, key list) and never creates, disables or re-quotas keys.
- Neither key is logged. Every error message the plugin returns is scrubbed of both keys and
  capped at 300 characters before magpie can display or store it.
- The management key never reaches `/v1/*`; model requests are signed with the API key only.
- If either key leaks, revoke or rotate it in the TokenRouter console, then sign in again.
- The live smoke script reads keys from the environment only and never prints them.

## Limitations

- **No subscription-plan windows.** TokenRouter's daily / weekly / monthly USD windows live behind
  a console session (`/api/subscription/self`, which answers `401` to both keys). The card shows
  the wallet or the key quota instead.
- **No context windows or reasoning levels**, as TokenRouter does not publish them (see Models).
- **Tiered pricing is reduced to its first tier**; magpie's model cost holds a single price.
- **Image and video generation is not verified end to end.** The models are listed, but the live
  smoke test only covers the OpenAI Chat route.
- **The fallback card's `剩余` can overstate what is left.** It subtracts *today's* (UTC) usage
  (`/v1/dashboard/billing/usage` with today's UTC date) from the key's *lifetime* quota
  (`hard_limit_usd`), so a key that already spent on earlier days shows more remaining than it
  has. The wallet card is unaffected: its `used_quota` / `remain_quota` are lifetime values.
- OpenCode 2.x is not supported; this is a magpie provider plugin.

## Troubleshooting

- **The card shows the key quota after you entered a management key.** If the key list could not
  be read during sign-in (network, rate limit, `5xx`), the plugin does not store the management
  key, because an unverified key could describe another account. The card falls back to the
  key-quota card; sign in again to enable the wallet.
- **Sign-in says the key list could not be fully read.** The scan stops after 10 pages of 100 keys
  (`未能读完密钥列表（已检查前 1000 个 Key）`). If the signed-in key sits past that cap, sign in
  with the API key alone and the card uses the key quota.
- **The card looks stale.** Model prices are cached for 10 minutes and the card is read on
  magpie's normal cadence; the console button always shows the live account.

## Development

```bash
bun test
```

From the community repository root:

```bash
bun scripts/check.mjs tokenrouter
MAGPIE=/path/to/magpie scripts/try.sh tokenrouter login tokenrouter
```

`bun test` runs the unit tests (mocked `fetch`, no network). `scripts/check.mjs` loads the plugin
the way magpie and OpenCode do; `scripts/try.sh` runs magpie in a sandbox HOME, so your own
sign-ins are left alone. The package has no runtime dependencies.

## License

MIT — see [LICENSE](LICENSE).

This is an unofficial, community-maintained plugin and is not affiliated with, endorsed by, or
supported by TokenRouter. TokenRouter is a trademark of its respective owner; see
[NOTICE.md](NOTICE.md).

## 中文说明

这是 magpie 的非官方 TokenRouter 插件，Provider id 为 `tokenrouter`，API 基址
`https://api.tokenrouter.com/v1`，不依赖运行时包，仅支持 ESM，需要 magpie `>= 0.1.6179` 与
Node.js `>= 20.3`。

- **安装**：`magpie plugin add @magpie-community/opencode-tokenrouter-auth`。若已手工配置过 id 为 `tokenrouter` 的自定义
  Provider，请先执行 `magpie provider rm tokenrouter`；否则插件会以 `tokenrouter-plugin` 的名字
  出现，`tokenrouter/<model>` 仍指向旧的自定义 Provider。
- **登录**：`magpie plugin login tokenrouter`。API Key 必填，用于模型请求；管理密钥可选，用于钱包
  额度卡。管理密钥不能调用模型接口（实测 `/v1/models` 与 `/v1/chat/completions` 均返回 `401`），
  只保存在 magpie 的 `plugin-auth.json`（权限 600）中，且只有在密钥列表确认该 API Key 属于此管理
  密钥的账号后才会保存。
- **额度卡**：填写管理密钥时显示钱包余额（充值 + 代金券，接口返回的即为 USD，不做换算）、当前 Key
  额度或“不限额”以及过期时间；未填写时回退为 `TokenRouter Key` 卡片，显示 Key 自身额度，无限额度
  显示“不限额”。卡片上的控制台按钮只打开
  `https://www.tokenrouter.com/console`，不发请求、不扣费。
- **模型**：实时读取 `/v1/models`，结合公开的 `/api/pricing` 定价；按模型支持的接口类型分别使用
  OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 与 Gemini 路由。TokenRouter 不
  提供上下文长度与推理等级，模型上下文为 0，请在 magpie 的模型编辑器里自行设置。
- **限制**：不含订阅套餐的日/周/月额度（需控制台会话）；阶梯定价只取第一档；图片/视频生成未做
  端到端验证；回退卡片的“剩余”用当天（UTC）用量对 Key 总额度计算，对先前已有消耗的 Key 会偏高。
- **安全**：管理密钥是账号级的，本插件只用它做只读查询；密钥绝不写入日志，错误信息会抹掉两把密钥
  并截断到 300 字符；泄露后请在控制台吊销或轮换。
- **开发**：`bun test` 跑单元测试；社区仓库根的 `bun scripts/check.mjs tokenrouter` 检查插件形状；
  加 `--chat` 会向免费模型发一次真实请求（不消耗余额）。脚本只从环境变量读取密钥，也不会打印。
- **许可**：MIT。本插件为社区维护的第三方项目，与 TokenRouter 无隶属或背书关系。
