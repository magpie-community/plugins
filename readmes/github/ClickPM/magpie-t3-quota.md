# magpie-t3-quota

A [Magpie](https://usemagpie.ai) page plugin that serves every Magpie provider's quota windows and USD balances as a **T3 Code HTTP usage source** — so T3 Code (desktop, web and iOS, under Usage → Limits) shows your Magpie providers' quota windows and balances. A Magpie sidebar page ("T3 Quota") lets you set per-key USD denominators that turn balances into a remaining-% bar.

Zero runtime dependencies. Runs in Magpie's Bun plugin host (and on plain Node ≥ 20 for development).

## Install

In Magpie: **Plugins → Discover → Unofficial, on GitHub** — find `magpie-t3-quota` and install it. Or from a terminal:

```sh
magpie plugin add github:ClickPM/magpie-t3-quota
```

Once installed, a **T3 Quota** tab appears in the sidebar's Plugins group.

## Connect T3 Code

In T3 Code: **Settings → Providers → Usage providers → Add HTTP quota source**, then enter:

- **URL** — same machine: `http://127.0.0.1:43439/v1/t3-quota`
- **Bearer token** — the contents of `<magpie config dir>/t3-quota-token` (usually `~/.config/magpie/t3-quota-token`; printed path also appears in Magpie's plugin log when the file is first created). You can also set the `token` option yourself.

The T3 Quota page in Magpie shows both the URL and the token file location.

### T3 Code on another machine

The service only listens on loopback. To reach it from elsewhere, reverse-proxy **only** the `/v1/t3-quota` path over HTTPS — never the page or its API. Caddy example:

```caddy
quota.example.com {
    handle /v1/t3-quota {
        reverse_proxy 127.0.0.1:43439
    }
    handle {
        respond 404
    }
}
```

Then use `https://quota.example.com/v1/t3-quota` as the URL in T3 Code, with the same bearer token.

## Options

Set options with:

```sh
magpie plugin options magpie-t3-quota '{"port":43439,"lang":"en","showUser":false}'
```

| Option | Default | Meaning |
| --- | --- | --- |
| `port` | `43439` | Loopback port the service listens on. |
| `lang` | `"en"` | `"en"`, `"zh"` or `"zh-TW"` — wording of balance window labels in the T3 output (Balance / 余额 / 餘額). |
| `providers` | `[]` | If non-empty, only these provider ids are served, in this order. Otherwise all providers, in order of first appearance in Magpie's data. |
| `exclude` | `[]` | Provider ids to drop. |
| `includeAside` | `[]` | Provider ids whose `aside: true` secondary windows (e.g. trial credits) should also be included. |
| `labels` | `{}` | `{providerId: displayName}` overrides. Default is the provider's display name in Magpie. |
| `providerInstanceIds` | `{}` | `{providerId: t3InstanceId}` — sets `providerInstanceId` on the account so T3 binds it to a provider instance. Only applied when the group has exactly one window account. |
| `showUser` | `false` | Append ` · <account>` (Magpie's masked key or sign-in) to window-account labels. |
| `budgets` | `{}` | `{pinOrProviderId: usd}` option-level denominators, below the page-saved ones. |
| `token` | — | Overrides the token file entirely. |
| `magpieAddr` | — | Magpie gateway address override (normally auto-detected). |

## How denominators and percentages work

T3 Code renders every window as "XX% left". A balance like `$130.29` is not a percentage, so the plugin needs a *denominator* — the USD amount that counts as "full". `usedPercent = (1 − current/denominator) × 100`.

The denominator for each key is resolved in this order:

1. **Custom** — what you type in the T3 Quota page (saved per pin or per provider), or the `budgets` option.
2. **Magpie budget** — the key's own balance budget Magpie already knows (`keyOwnBalances` in `providers.json`).
3. **History peak** — the highest balance ever observed for that provider in Magpie's balance history.
4. **Current balance** — as a last resort, so the bar starts full.

Automatic denominators never go below the current balance. The page shows which source each row uses, with a live preview as you type. Resetting a row deletes the custom value.

## What it reads and writes

Reads (from the Magpie config directory):

- `GET /v1/magpie/quotas` from the local Magpie gateway (falls back to `quotas.json` when the gateway is unreachable)
- `providers.json` — **only** the `keyOwnBalances` USD budgets; nothing else in that file is read, returned or logged
- `balance-history.json` — peak balances
- `t3-quota-config.json` — your saved denominators

Writes:

- `t3-quota-token` — a random 256-bit bearer token, created with mode `0600` when the service first starts (only if you don't set the `token` option)
- `t3-quota-config.json` — the denominators you save in the page, mode `0600`

## Security model

- The service binds **127.0.0.1 only**.
- `/v1/t3-quota` requires the bearer token (compared as SHA-256 digests with a constant-time comparison). It answers on any Host because it is meant to sit behind your own HTTPS reverse proxy.
- The page and its API (`/`, `/api/ui/*`) additionally require a loopback `Host` header and an absent or `null` `Origin` — exactly what Magpie's sandboxed page proxy produces. This blocks DNS rebinding, ordinary cross-site requests and anything arriving through a reverse proxy; treat the page's data (balances, denominators) as non-secret.
- The token is never logged and never included in the page's state.

## T3 rendering notes

- HTTP quota accounts that are not bound to a T3 provider instance render as text rows; `providerInstanceIds` binds an account to a T3 provider instance (must be a valid instance id, and only applies when the group has exactly one window account).
- T3 always shows "XX% left" per window — that is why balances need denominators.
- `resetsAt` values are normalized to ISO datetimes; invalid values are dropped, percentages are clamped to 0–100, and anything that would make the response invalid is omitted rather than served broken.

## Development

```sh
npm test
```

The transform is pure (`lib/quota.mjs`) and tested against fixtures; `lib/server.mjs` is the HTTP service. Importing any module has no side effects — the service only starts when Magpie calls the plugin's `server` function.

---

# 中文

一个 [Magpie](https://usemagpie.ai) 页面插件，把 Magpie 各供应商的额度窗口与美元余额输出为 **T3 Code 的 HTTP 额度源**——让 T3 Code（桌面、Web、iOS 的 Usage → Limits）直接显示各个供应商的额度窗口和余额。侧边栏的「T3 额度」页面可以给每个 Key 设置美元分母，把余额折算成剩余百分比进度条。

零运行时依赖，运行在 Magpie 的 Bun 插件宿主里（开发时用 Node ≥ 20 即可）。

## 安装

Magpie 里：**插件 → 发现 → Unofficial, on GitHub**，找到 `magpie-t3-quota` 安装。或者终端：

```sh
magpie plugin add github:ClickPM/magpie-t3-quota
```

## 连接 T3 Code

T3 Code 里：**Settings → Providers → Usage providers → Add HTTP quota source**：

- **URL**：本机用 `http://127.0.0.1:43439/v1/t3-quota`
- **Bearer token**：`<magpie 配置目录>/t3-quota-token` 文件的内容（通常是 `~/.config/magpie/t3-quota-token`）

「T3 额度」页面里同时展示了 URL 和令牌文件位置。

如果 T3 Code 在另一台机器上：服务只监听回环地址，请用 HTTPS 反向代理**只暴露** `/v1/t3-quota` 这一个路径（不要代理页面和它的 API），Caddy 示例见上文英文部分。

## 选项

```sh
magpie plugin options magpie-t3-quota '{"port":43439,"lang":"zh","showUser":false}'
```

选项含义与上文英文表格一致：`port`（端口）、`lang`（`en`/`zh`/`zh-TW`，影响输出里「余额」措辞）、`providers`（只输出这些供应商并按此排序）、`exclude`（排除）、`includeAside`（保留这些供应商的 `aside: true` 附属窗口，如试用额度）、`labels`（显示名覆盖）、`providerInstanceIds`（绑定 T3 供应商实例，组内恰好一个窗口账户时才生效）、`showUser`（账户标签追加脱敏账号）、`budgets`（选项级分母，优先级低于页面保存值）、`token`（覆盖令牌文件）、`magpieAddr`（网关地址覆盖）。

## 分母与百分比

T3 Code 的每个窗口都显示「剩余 XX%」，而余额是美元金额不是百分比，所以需要一个**分母**（视为「满」的美元额度）：`usedPercent = (1 − 当前余额/分母) × 100`。分母按以下顺序解析：页面自定义（或 `budgets` 选项）→ Magpie 已知的 Key 预算 → 余额历史峰值 → 当前余额。自动分母永远不会低于当前余额。页面会显示每行用的是哪种来源，输入时实时预览，重置即删除自定义值。

## 读写与安全

读取：本地网关的 `/v1/magpie/quotas`（失败时回退 `quotas.json`）、`providers.json` 里**仅** `keyOwnBalances`、`balance-history.json`、`t3-quota-config.json`。写入：`t3-quota-token`（0600，随机 256 位令牌）与 `t3-quota-config.json`（0600）。服务只绑定 127.0.0.1；`/v1/t3-quota` 需要 Bearer 令牌；页面与 `/api/ui/*` 额外要求回环 Host 与缺失或 `null` 的 Origin。令牌永不写入日志、从不出现在页面状态里。
