# @magpie-community/gateway-autopark

Turns a provider **off** when its models run out of balance or quota and it has nothing else to serve, so routing stops asking it and the log stops filling with the same failure — then turns it **back on** once magpie reads its balance as back, so a daily check-in grant or a renewed window is used the moment it lands.

Install it from magpie's **Plugins › Discover**, or with `magpie plugin add @magpie-community/gateway-autopark`. It has no page and no tab: it watches from beside the gateway.

## What it watches

Two signals, both from files magpie already keeps.

1. **`rests.json`** (primary). Magpie's own record of the accounts it is resting, per provider: `why: "credit"` or `"quota"`, with the vendor's words. A key provider's balance is shared by its whole account, so once it rests for credit every model under it is out of reach — the plugin switches it off.
2. **`usage.jsonl`** (fallback). A relay sometimes rests nothing; the plugin also reads the new rows' `err`/`error` text, and the `fallback` field of a row magpie answered by asking another provider (the failed provider's words are in there).

A row counts when its text matches a balance pattern, or its status is **402**. A plain rate limit (`rate limit`, `rpm`, `tpm`) is excluded and never switches anything off.

## Balance back: on again

Magpie re-reads every provider's balance on its own schedule. When a window starts again, or a **check-in grant** or a top-up is read back, magpie drops that provider's entry from `rests.json`. The plugin treats that as proof the balance is back and calls `provider/on`, so the credit is usable at once instead of waiting on a manual switch.

- Only providers **this plugin switched off** (they are in `autopark-state.json`) are ever reopened. A provider you turned off yourself is never touched, and if you turn one of ours back on by hand the plugin drops its record and stops managing it.
- A reopened provider that runs out again is detected and switched off again.
- `"recover": false` makes the off permanent: nothing is reopened until you switch it on.

## Key providers only, by default

`"disableKeyProviders": true`, `"disableSubscriptions": false`.

- **Key providers** (an API key and a URL — SiliconFlow, relays, your own reverse proxy): one balance for the whole account, so when it is out, no model under it works. Switched off.
- **Subscription accounts** (Claude Code, Codex, WorkBuddy — several accounts behind one provider): when one account runs out magpie moves to the provider's next account, so the provider itself should stay on. Left alone by default; set `"disableSubscriptions": true` to manage them too.

## Dry run first

`"dryRun": true` is the default: it only logs what it *would* switch off and switches nothing.

```sh
magpie plugin options autopark '{"dryRun": false}'
```

What it recorded is in `~/.config/magpie/autopark-state.json`.

## An admin gateway key

Switching a provider off goes through magpie's management API (`POST /v1/magpie/admin/provider/off`), which needs a gateway key with admin rights. The plugin looks for the first `"admin": "local"` key in `caller-keys.json`. Make one if there is none:

```sh
magpie gateway-key add autopark
magpie gateway-key admin <the id it printed> local
```

`local` means the key works from this computer only, which is all a hook beside the gateway needs. The sharing key magpie hands to agents can't be made admin; it has to be a key of its own.

## Options

`magpie plugin options autopark '<json>'`:

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | the whole plugin |
| `dryRun` | `true` | log only, switch nothing |
| `disableKeyProviders` | `true` | manage key providers |
| `disableSubscriptions` | `false` | manage subscription accounts (several per provider) |
| `recover` | `true` | switch back on once `rests.json` no longer rests it |
| `patterns` | see above | balance words, as regular expressions |
| `excludePatterns` | rate-limit words | a match here never switches anything off |
| `matchStatuses` | `[402]` | these statuses count on their own |
| `matchAny4xx` | `true` | any 4xx whose text carries a balance word counts too |
| `providers` | `[]` | only these provider ids (empty means all) |
| `except` | `[]` | never these |

## Tests

```sh
node test.mjs
```

Runs against a temporary config directory with `fetch` intercepted: a provider short of balance is switched off, a rate limit and a subscription are not, a manually-disabled provider is left alone, a provider restored in `rests.json` is switched back on, and one short again after that is switched off again.

---

中文：供应商返回余额不足或额度不足、且它下面没有别的可用模型时，把这个供应商关掉，路由就不再反复去问它；等 magpie 读到它的余额恢复（签到到账、窗口重置、充值到账）把它从 `rests.json` 移出，再自动打开。默认只关 key 供应商（余额全账号共享），订阅账号留给 magpie 自己切账号；只重开本插件关掉的，手动关的一律不碰。默认干跑（`dryRun: true`），只打印不关。用一个 `admin: local` 的 gateway key 调管理 API，插件自己从 `caller-keys.json` 里找。