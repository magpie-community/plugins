# @magpie-community/opencode-autoclaw-auth

[中文](README.md) | English

An [OpenCode](https://opencode.ai) / [magpie](https://usemagpie.ai) provider plugin for **AutoClaw (Zhipu's OpenClaw cloud account system)**. Talks straight to the upstream cloud API: one sign-in brings both **model calls** and **credit balance**, with multi-account pools, failover, token rotation and daily check-in.

## What this plugin covers

One package registers two providers, split by where the account lives:

| Provider id | Sign-in | Upstream host | Model refs |
|---|---|---|---|
| `autoclaw` | Google / z.ai web OAuth, pasted access token | `autoglm-api.autoglm.ai` | `autoclaw/zai_auto` etc. |
| `autoclaw-cn` | Phone SMS (+86), pasted access token | `autoglm-api.zhipuai.cn` | `autoclaw-cn/zai_auto` etc. |

Both providers support magpie's multi-account pools, failover, automatic token rotation and credit balance display. 4 online models verified working, as prefixed routeModelIds (`zai_` Zhipu / `zaicoding_` coding plan):

- `zai_auto` / `zai_auto-fast` (auto-routing, reasoning variants: low / high / max)
- `zai_glm-5.3-flash` (fast reasoning, reasoning variants)
- `zaicoding_glm-5.3` (GLM-5.3 coding, reasoning variants)

Like the official client (AutoClaw 2.5.3), the model list is read live from the upstream managed gateway (`GET /autoclaw-proxy/proxy/autoclaw-model-config`; `autoglm-api.autoglm.ai` for the international side, `autoglm-acceleration-api.zhipuai.cn` for CN). A model upstream adds (a new GLM, say) shows once you are signed in, with no plugin release; models gated off by client version or channel, and Anthropic-wire models, are left out. When the list can't be read (not signed in, network failure, 401, an unexpected shape), the 4 models above stay. The catalog's `creditCostFactor` — what one request costs in points — becomes the row's `rate`, so the card and `routing=cheap` can tell an expensive model from a cheap one; a missing, zero or non-numeric factor adds no `rate`, rather than claiming the model is free.

> Note: the old `zai_glm-5-turbo` and the Doubao DeepSeek mappings `tdpsk_deepseek-v4-flash-202605` / `tdpsk_deepseek-v4-pro-202606` were taken offline upstream (every call returns `400 illegal model`) and have been removed from the model list.

## Signing in

```sh
magpie plugin add @magpie-community/opencode-autoclaw-auth
magpie plugin login autoclaw "AutoClaw 网页登录（Google / z.ai）"   # Google / z.ai web sign-in
magpie plugin login autoclaw-cn "AutoClaw 手机验证码登录（国内）"   # phone SMS
magpie plugin login autoclaw "AutoClaw 粘贴 accessToken 登录"      # paste an access token
magpie provider test autoclaw zai_auto
magpie quota                                   # credit balance
```

OpenCode works the same way (`opencode auth login`). Sign-ins are kept in magpie's `plugin-auth.json` (mode 600) or OpenCode's `auth.json`.

**Pasting an access token**: when you already hold a working AT (from the web app or the desktop client) you can skip both the SMS code and the local OAuth and paste it straight in; a `Bearer ` prefix is stripped for you. The refresh token may be left empty — **without one, you sign in again when the token expires**; accounts that do bring an RT keep rotating as before. A pasted token is confirmed with the upstream first, and an invalid one is refused. On the command line, leaving the method out makes magpie list both sign-in methods to pick from.

**The chat endpoint**: `POST {host}/autoclaw-proxy/proxy/autoclaw/v1/chat/completions`, authenticated with `X-Authorization: Bearer <access token>` (separate from the headers the sign-in/credit endpoints use). Access tokens rotate before they expire — the refresh token is one-time, the `auth.refresh` hook is serialized by magpie, in-flight refreshes for the same token are shared (reused within 60 s), so **a refresh token is never spent twice**; every rotation lands in an in-memory fallback, so a failed write-back loses nothing.

**What the credit line means**: points only, no cap; the wallet breakdown (gift / membership) rides inside the balance string as brackets (`余额行（赠送积分 500 · 会员积分 734）`), never as its own window. The **current-spend** window's percentage is the **share spent since the last rise** (peak − current), not the pool's remainder; a new cycle opens on **any rise** over the last observed balance (including a rise from 0 — check-ins, gifts, redemptions), **without waiting to pass the old peak** (a check-in often lands after spending). Since the daily check-in opens one every day, "current" ≈ "since today's check-in".

**The international sign-in is fully local**: the plugin takes one port from the official TokenServer pool on 127.0.0.1 (18432/19654/19723/53699, the OAuth client's callback whitelist; taken ports roll over), serves a built-in guide page that runs Alibaba's slider captcha (`AliyunCaptcha`, `ali_captcha_verify_param` receipt), opens the authorization page, forwards to Google/z.ai, and captures the callback code automatically — all in the browser, nothing to paste. The server closes when sign-in finishes (or after 10 minutes if abandoned, releasing the port). A callback code must match the `state` the authorization page issued; anything else is rejected (anti-forgery). The local server's write endpoints only accept 127.0.0.1/localhost origins, and every request but the callback must carry the `?k=` key from the guide address magpie opens.

**magpie in Docker (or on a server)**: the browser is on your own computer while the guide page and the callback are in the container, whose 127.0.0.1 can't be reached from outside. Have the plugin listen on the container's own interface and publish the port on your computer's 127.0.0.1 (the OAuth client only takes `http://localhost:<port>/auth/callback-…` as its redirect, on a whitelisted port; in a container it is usually 18432):

```sh
docker run … -e AUTOCLAW_OAUTH_HOST=0.0.0.0 -p 127.0.0.1:18432:18432 ghcr.io/yetone/magpie
```

When magpie is on another server, also open a tunnel from your computer: `ssh -L 18432:127.0.0.1:18432 <server>`. Then sign in from magpie as usual and open the `http://127.0.0.1:18432/?k=…` it gives. Without `AUTOCLAW_OAUTH_HOST` it listens on 127.0.0.1 only.

## Credits on the card

`magpie quota` / a GUI refresh shows, on every AutoClaw card:

- **Credit balance** (prepaid wallet window `{ name: "积分余额", balance, unit: "积分" }`, magpie ≥ v0.1.1790, #3950): routing knows and ranks accounts by their real balance, invents no percentages, and treats 0 as spent out; older magpie builds ignore `balance` and leave the account as-is.
- **Daily check-in** status row (今日已签 ✓ / 今日未签（+N）).
- **Current spend** (aside, display-only, never routed): the upstream has no per-model credit ledger (wallets.v2 carries balances only), so it is computed from local balance deltas — each `usage()` records the cycle peak, `peak − current = spent this cycle`; **any rise** (relative to the last seen balance, including a rise from 0 — check-ins, gifts, redemptions) opens a new cycle. Since a daily check-in opens one every day, "current" ≈ "since today's check-in".
- **Campaign points** (aside): when the account has campaign ledger activity, one extra row at the end — see [Daily check-in](#daily-check-in) below.
- Credits are read as the official client reads them: the home identity_gateway first (`autoglm-acceleration-api.zhipuai.cn` in CN; `autoglm-api.autoglm.ai`, then `autoglm-api.z.ai` overseas), `v2/wallets`, then `v1/wallet-instances` when v2 has no `total_balance`. A read that fails says which host and how (status and its words), never 0. A home host that takes this sign-in (both CN hosts; `autoglm-api.autoglm.ai` overseas) refusing it (401/403, or HTTP 200 with `410000` "not signed in") reads "积分接口拒绝了当前登录，请重新登录该账号"; the other region's refusal does not count, and `autoglm-api.z.ai`, which does not take the sign-in the plugin gets from autoglm.ai, is named only as one host that couldn't be read ("不认这个登录"), never as a reason to sign in again. A `total_balance` that is null / empty / non-numeric is unknown and not recorded.
- **A row only for a model that is exhausted** (see below): `{ name, models: [id], used: 100, … }` — it blocks only that model; healthy models add no row.

State is kept per account (keyed by `signinAccountKey`, #254: uid, or a hash of the refresh token when there is none) as JSON. Address precedence: `AUTOCLAW_USAGE_STATE_FILE` (explicit override) → `$XDG_CONFIG_HOME/magpie/` → `$HOME/.config/magpie/` (on Windows HOME is usually unset, so `USERPROFILE` next, `os.homedir()` last — never the drive root `C:\.config\magpie`) → file name `autoclaw-usage.json`. Writes go through a temp file + rename; entries untouched for 30 days are pruned; plugin updates do not lose it. Tests can point it elsewhere with `_internal.setUsageStatePath`.

## Per-model free quota

**Why**: the upstream's free quota is judged **per model**. On 2026-11-26, same account, same minute: `zai_glm-x-preview` (GLM-5.4) answered `403 810000 "free quota used up"` while `zaicoding_glm-5.3` and `zai_glm-5.3-flash` both answered 200. The original plugin turned that into an **account-level** 429, so magpie rested the whole account (~15 min by default), stopping the models that still worked; when the rest ended it asked again and was rested again. That is where the repeated retries came from — and it rested the wrong thing.

**What the upstream does and does not give** (read-only probes of `autoclaw-model-config` and `wallets.v2`):

| Reading | Available | Notes |
|---|---|---|
| Per-model "quota exhausted" notice `metadata.forbiddenNotice` | **yes** | Auto-Fast says "resets in 24 hours"; the GLM ones only offer membership, no time |
| Per-model credit factor `creditCostFactor` | **yes** | "What one request costs in points"; not the same thing as the free quota. It becomes the row's `rate` (see "Models" above) |
| Per-model numeric **cap / used / reset time** | **no** | wallets.v2 carries only the point total and its sub-wallets; the catalog has no quota numbers |

So the plugin **invents no cap numbers**; it reports only what is true:

1. **Per-model windows, only when a model is really exhausted**: a healthy account's card is exactly what it was before (check-in / credit balance / campaign points) — **no "unknown" row per model**, because with no denominator upstream there is no ZCode-style `3,000,000 / 3,000,000 · 100%` bar to draw and a row would be pure noise. When the vendor says a model's free quota is used up, one row appears, `{ name, models: [id], used: 100 }`; `models` pins it to that one model, so **an exhausted model no longer takes the account's other models down with it**. A period the vendor states becomes `resetsAt` (Auto-Fast 24h); otherwise the row carries a local re-check time, labelled "the upstream gave no reset time, re-checked at HH:MM".
2. **Only the model that was actually asked**: the model named in the vendor's refusal text is not necessarily the one refused — Flash's own official template reads "GLM5.3 free quota used up" while Flash itself still works. Booking by the text would block GLM-5.3, which was never asked, and that window is 100%, so a later success cannot clear it. Only the request body's `model` counts.
3. **The retries stop through magpie's own per-model rest**: the window carries `models: [id]` and `used: 100`, so magpie writes the rest as `by: "window"`, `key: <account>/<model>` and rests only that model. **Nothing is short-circuited in `loader.fetch`** — doing that would turn a 401 "sign-in expired" into a 429 and hide a genuinely signed-out account. One successful call clears the mark.
4. **The re-check starts short and backs off**: 15 minutes at first (the same order as magpie's own quota rest), doubling on each further refusal of the same sentence, capped at 6 hours. In 7 days of local `usage.jsonl`, no model that was answered 429 came back with a 200 within the observation window (up to ~28 h), so there is no real recovery interval to copy; starting short means someone who just bought a membership waits at most 15 minutes, while repeated refusals never become a question per minute.
5. **The first refusal still rests the account**: magpie decides whether a rest can be narrowed to a model from the **cached** quota reading, and on the first refusal that reading has no such row yet — so that one still rests the account (~15 min). Once the next reading carries the per-model window, later rests hit only that model. This follows from the `narrowWhenRead` condition in magpie, not something the plugin can bypass.
6. **Nothing lost across processes**: the per-model ledger and the catalog facts both live in `autoclaw-usage.json` (`models` / `catalog` nodes, same 0600, same temp-file + rename). magpie starts a **new plugin host process** for each quota read, so memory-only state would degrade the card to "unknown".

**Display name ≠ routeModelId**: the vendor says "GLM-5.4" while its id is `zai_glm-x-preview` (no 5.4 in the id); GLM-5.3's id is `zaicoding_glm-5.3`. The name shown on the card always comes from the catalog's official `name`, never guessed from the id.

Regression tests are the `quota:` cases in `index.test.mjs` (zero network, zero inference). One of them goes through `loader.fetch → usage()` end to end — a 403 adds the row, the same model's 200 removes it, and another account is untouched; removing those booking calls turns it red.

## Daily check-in

Two ways; the native one is recommended:

**① magpie native check-in (magpie ≥ v0.1.1083, recommended)**: the plugin implements the `auth.checkin` hook on magpie's unified schedule — Settings → Usage → Plugins has a **Daily check-in** switch per provider (default off); when on, each account is signed once a day (Beijing time; first check 2 minutes after start, polling every 30 minutes, failures retried 30 minutes later). The account's Usage card shows the result, and **Check in now** signs manually.

**② Legacy auto-sign-in (default off)**: quota reads (`magpie quota`, GUI refresh) and token refreshes sign the account in when it is not yet signed (idempotent upstream, deduped locally by Beijing day; failures are not throttled — the next quota read or refresh retries). For older magpie/OpenCode hosts, or users who prefer this behavior, turn on `signinOnUsage`.

**Two check-ins, and native check-in claims both** (from 0.2.30): the ledger's "每日签到 +400" comes from the task API (`task-list` → `task-complete`, `daily_signin`); "每日签到奖励 +300" comes from AutoClaw 2.6's **streak card** (连签 1/7, 7×300, valid 7 days) on identity_gateway: `GET /asset-operation/api/v1/checkin/card` and `POST /asset-operation/api/v1/checkin/claim` (`{client_request_id: <uuid>}`, deduped by day upstream), on `autoglm-acceleration-api.zhipuai.cn` in CN (`autoglm-api.zhipuai.cn` as fallback) and `autoglm-api.autoglm.ai` overseas, with the official 2.6 client's headers (`X-Channel: official`, `X-Version` 2.6.0/2.6.1, `X-Request-ID`). A card already claimed is done and never claimed again; a card hidden from the account (an experiment group) leaves only the task; not eligible (650301) is not a failure. The two results make one card: `credit` is the day's total of both; if either side fails (no answer, 410000 signed out, processing, partly granted) the whole check-in is failed and retried 30 minutes later, the message keeps both sides' results, and the side already claimed reads as done next time — nothing is claimed twice.

**The task side is retired** (from 0.2.42, plugins#2706): since 2026-12-18 the CN gateway no longer serves `autoclaw-task-list` / `autoclaw-task-complete` (it answers `404 page not found`), and the overseas gateway answers 404 for `task-complete` too. When the account's own gateway answers 404 that side reads as retired, not failed, and the card side does the day's check-in (a card already claimed today → done). Only the account's own gateway decides a sign-in has expired: the other region's gateway answering 401 to this region's token (`{"error":"Invalid token"}`) is cross-region noise and no longer renews or spends the one-time refresh token.

> **"Sign-in for points" campaign rewards**: the server only records an `autoclaw_user_active` event for a `POST /userapi/v1/user-info` that carries the full official desktop business headers (`X-Channel: AutoClaw20`, `X-Version: 2.2.0`, UA `AutoClaw/2.2.0 (win-x64)`, `X-Tm: win-x64`, `X-Product`, …; every platform reports this Windows fingerprint) — without that call, such campaigns pay nothing (yetone/magpie#3681). Measured payouts: international "AutoClaw Weekly Perks" +4000, CN "AutoClaw 用户登录奖励" +5000.
>
> **Only ① the native check-in path calls `user-info`**: with the current access token, refreshed and retried only when the upstream refuses it. `user-info` itself does not complete the daily check-in — that stays with `task-complete`; the two are independent. ② the legacy path, and hosts that never run the `checkin` hook (OpenCode 1.x/2.x), do not earn campaign rewards.

### The campaign points row

When the account has campaign ledger activity (credits, spends or expiries), `usage()` appends one row:

```text
剩 4,000（AutoClaw Weekly Perks） · 已领 14,000 · 过期 7,711（近期）
```

- **Source**: `GET /agent-assetmgr/api/v1/ledgers_std?biz_app_id=autoclaw&page_size=200&wallet_scope=campaign`. The server opens one wallet instance per activity (`wallet_id`), and credit / debit / expire entries all carry `wallet_scope=campaign`; the server may ignore the filter, so entries are re-filtered client-side.
- **How 剩 is computed**: per instance, `credit − debit − expire`, clamped at 0. An instance whose credit fell out of the window counts 0 (its expiry still lands in 过期) — **remaining never over-states**, but out-of-window credits do not participate.
- **已领 / 过期** are window sums (the newest ~151 entries ≈ 18 days; pagination is inert), hence （近期）.
- **Caching**: per account key (`signinAccountKey`), 10 minutes; invalidated the moment check-in's `user-info` reaches the server (a grant may have just landed); a failed read is not cached (the next `usage()` retries); a protocol change (entries not an array) is treated as unknown and cached for 10 minutes. Any read failure only omits the row — balance and check-in rows are never affected.
- **The row never carries `balance`**: magpie (≥ v0.1.1790) treats a window's `balance` as a prepaid routing pool (#3950) and would double-count it.
- **Numbers are grouped in threes** (`fmtPoints`, locale-independent); the wallet breakdown inside the balance line is not (yet).

### When credits lapse (for routing)

The 积分余额 window carries `runsOutAt` / `runsOut`: when the soonest batch of credits lapses and how much of it (never more than the balance). magpie's smart / expiring routing spends the account before then, and moves on once that batch is gone.

- **Source**: the endpoint the official client's "credits expiring" notice reads, `GET /agent-assetmgr/api/v1/points/expiring-instances?biz_app_id=autoclaw&window_seconds=2678400&page_size=100` (identity_gateway: the CN acceleration host / autoglm.ai overseas, the 2.6 client's headers; up to 5 pages, deduplicated by `wallet_id`). It is the server's own per-instance balance, check-in, streak card, campaign and annual credits alike.
- The campaign ledger alone misses the other instances the server spends first: an account spent over a thousand credits, the lapsing batch the ledger computed never moved, and routing stayed on that account (Discord, 12-05).
- **Cached** for 1 minute (magpie reads usage at most once a minute); a failed read is not cached. When it can't be read, or can't be trusted (an instance missing a field, or pages left unread while the server's nearest expiry is sooner), the campaign ledger's lapse above is used.

## Options

The legacy path has **two switches** (plugin options first, config file fallback; the native check-in switch lives only in the GUI's Settings):

```sh
# Channel 1: plugin options (magpie CLI)
magpie plugin options @magpie-community/opencode-autoclaw-auth '{"signin": false}'        # master off
magpie plugin options @magpie-community/opencode-autoclaw-auth '{"signinHour": 8}'        # only 8:00–8:59
magpie plugin options @magpie-community/opencode-autoclaw-auth '{"signinOnUsage": true}'  # sign on quota reads / refreshes

# Channel 2: config file ~/.config/magpie/autoclaw.json (hot-read)
cat > ~/.config/magpie/autoclaw.json <<'EOF'
{ "signin": true, "signinHour": null, "signinOnUsage": true }
EOF
```

| Option | Default | Meaning |
|---|---|---|
| `signin` | `true` | legacy auto-sign-in master switch (does not affect native check-in) |
| `signinOnUsage` | `false` | sign in on quota reads / refreshes (default off, left to the native switch) |
| `signinHour` | `null` | restrict the sign-in hour: `8` = only when local time is 8:00–8:59; `null` = no restriction |
| `dump406` | `false` | master switch for the 406 dump (boolean; the string `"false"` does not count as on). Writes to `~/.config/magpie/autoclaw-406/`; the `AUTOCLAW_406_DUMP_DIR` env var overrides the address and turns it on by itself (takes precedence over this option) |

## The chat gateway and request shaping

AutoClaw's chat gateway enforces a strict request shape; missing any item returns an empty-body `406 Not Acceptable`:
- **Official system prefix**: must start with `You are AutoClaw. Answer the user directly and concisely.` (the plugin merges it into the caller's system messages, or adds a minimal one when there is none)
- **max_tokens removed**: the gateway refuses `max_tokens` / `max_completion_tokens`; the plugin strips them before sending
- **No X-Harness-Type**: the upstream 406s on that header; the legacy header is deleted
- **External harness identity lines rewritten**: the upstream intercepts system messages that announce an external agent identity ("You are Codex", "You are Claude Code", …); the plugin's `unflag` rewrites them into compatible wording
- **A 406 is not always an identity line**: the upstream gives no reason for a 406. An identity line is one known cause, not the only one (#1867: a long chat was refused on both gateways while the same account took DSH's whole system prompt, 81 tools and a 6 MB body). So the plugin's 406 message names it as one known cause and adds the request's shape: system characters, message, tool and image counts, body bytes and the first 12 hex digits of its SHA-256, with no content. The message keeps the words magpie reads, so the group's next member takes the chat
- **Official client fingerprint (international chat)**: international chat requests carry the full header set of the official AutoClaw 2.0.3 desktop client (`official` channel), taken from its AppImage's `dist/main.cjs`: `X-Channel: official`, `X-Version: 2.0.3`, `X-Lang: en`, `X-Client-Type: pc`, `X-Product: autoclaw`, `x_trace_id: autoclaw-desktop`, `X-Auth-Appid/X-Auth-TimeStamp/X-Auth-Sign` (`md5("100003&<second timestamp>&<appKey>")`, the same signature as sign-in and credits), `X-Request-Id` = `X-Trace-Id` (one UUID per request), `X-Session-Id` (a UUID constant per conversation, derived from the first message), OpenAI SDK 6.26.0's `User-Agent` and `X-Stainless-*`. macOS / Windows keep the official `managedPlatform()` value (`mac` / `win`). International chat omits `X-Tm` on Linux because the gateway still rejects the exact `linux` value for plugin accounts (403 `forbidden` on both x64 and arm64, #367); reporters verified omission works, and it does not impersonate another OS.

The CN build `autoclaw-cn` goes through AutoClaw 2.1.0's managed gateway (`autoglm-acceleration-api.zhipuai.cn`); the international `autoclaw` goes through the overseas direct gateway (`autoglm-api.autoglm.ai`). Both verified with real calls and inference.

### The 406 dump (off by default)

A 406's upstream body is empty and magpie keeps only token counts — diagnosing a sentence the FLAGGED list misses needs the refused request's own text. When enabled (the `AUTOCLAW_406_DUMP_DIR` env var, or the plugin option `"dump406": true`), every 406 writes the **rewritten, actually-sent** system/developer messages (plus the `model` field and the request shape above as `shape`; never user/assistant/tool content) as one JSON: file mode 0600, directory 0700, the newest 10 kept (rotated by write time; only files matching `autoclaw-406-*.json` are ever touched).

**Privacy note**: system prompts are not free of personal data — harnesses put the working directory, git status, project instruction files, sometimes the user's email there. This is a local 0600 diagnostic file, off by default; know that before turning it on. `AUTOCLAW_406_DUMP_DIR` may point at any existing directory (rotation only deletes the dump's own files); the default directory falls back `HOME` → `USERPROFILE` → `os.homedir()` on Windows GUI processes (which usually have no `HOME`).

## Known behavior

- Phone-number accounts only ever use the CN host (managed gateway; 401/403 mark the sign-in expired); z.ai/Google accounts only the international host (401/403 retries the other side, both refusing marks it expired). Exception: on an exact bare `403 forbidden`, the plugin checks the credits route: a healthy credential keeps the sign-in and surfaces the client-fingerprint refusal; a credential refused there expires; a failed check passes the upstream 403 through without guessing the sign-in state.
- An exhausted quota is not a signed-out account: a `403` + `{"code":810000,"message":"GLM-5.3 免费额度已用完,…"}` answer (or a 403 body about quotas/balances) becomes a `429` carrying the upstream's own words, the sign-in is kept (`X-Magpie-Sign-In: kept`), and the international side stops host-hopping (plugins#274). That sentence is also booked to **the model that was asked** (see [Per-model free quota](#per-model-free-quota)), so only that model is rested and the account's other models keep serving.
- A banned account is not a signed-out account: a `403` + `{"code":410004,"message":"The account has been banned"}` answer (or code/message fields saying banned / 封禁 / 账号异常 / 账号被冻结) flows through on chat, refresh, credits and check-in with the upstream's own words; chat becomes a `403 permission_error`, the sign-in is kept, no host-hopping. Other 401/403s still mark the sign-in expired.
- A 401/403 whose sign-in holds is not a signed-out account (plugins#891): the CN gateway answers `401 AutoClaw 登录状态失效` now and then while the same token is answered 200 seconds before and after, for requests of the same size. A 401/403 that is neither a spent quota nor a ban has its sign-in checked on the credits route: a sign-in that holds keeps the account and passes on AutoClaw's own status and words, since why it refused isn't known. A sign-in refused there too, or a check that fails, is still the sign-in. Up to 0.2.39 such a refusal of a body larger than any answered since the start was said as `413 request_too_large`; AutoClaw states no size limit and #891 showed none, so that guess is gone.
- DeepSeek Harness is masked throughout system, not only in its identity line (plugins#924): the gateway refuses the name anywhere in system or developer text, so every `DeepSeek Harness` there becomes `DeepSeek`, and the identity line (with or without a comma) becomes `You are an AI agent powered by a local coding harness.` A `powered by the glm-<x> model` sentence in any case is written in the `GLM-<x>` form. DSH's line on a GLM channel, `You are a coding agent powered by the glm-<x> model.` (any version, any case, a `[1m]` dropped), becomes `You are a coding agent powered by a local model.`: that line was refused with 406 as `glm-5.4` and as `GLM-5.4`, while the prefixed `zcode/GLM-5.4` and `group/auto-zai-glm-5-4` and `a local model` were each a 200 (plugins#1867). A prefixed model id is left as it is. User messages and tool arguments are never changed.
- The upstream model whitelist changes with versions; a retired model returns `400 illegal model` (the error message passes through).
- Refresh tokens are **mutually evicting** with the AutoClaw desktop app (both rotate) — do not stay signed in on desktop with the same account.
- When the upstream changes protocols, `CLIENT_VERSION` / endpoint paths may need to follow the official client.

### Local sign-in page ownership

The plugin waits for the loopback listener before returning its guide URL. Magpie/OpenCode opens that URL; the callback does not launch a second browser through a shell. Cancelled or expired sessions release their port; begin a new sign-in rather than reusing the old URL.

The guide distinguishes an intentional authorization redirect from the user closing the page. The redirect must keep the loopback callback alive; closing a guide before authorization still cancels it. The guide reports a disconnected or expired session explicitly.

## Disclaimer

This is an **unofficial** community plugin, unaffiliated with Zhipu AI / OpenClaw / AutoClaw. It is built on reverse-engineering and live testing of the official client's behavior, for personal study only; account risks are the user's own. Upstream protocol changes can break it at any time.
