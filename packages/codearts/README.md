# @magpie-community/opencode-codearts-auth

Signs in to **Huawei Cloud** and serves two providers in OpenCode and magpie:

- **CodeArts** (华为云码道, the CodeArts Agent coding plans: Trial, personal and enterprise
  credit plans) — provider id `codearts`: GLM, DeepSeek, openPangu and more.
- **OfficeAce** (华为云 AgentArts / MaaS) — provider id `officeace`: GLM, DeepSeek, Qwen, Kimi
  and 盘古 models, its credit buckets and its daily check-in.

Each card signs in on its own: the two providers hold separate records with separate Huawei Cloud
refresh tokens, because an STS refresh token is spent once — two records sharing one would sign
each other out. The same Huawei Cloud IAM account works for both, and a credential issued for one
endpoint also signs the other vendor's API (measured, see below), so signing in twice costs two
clicks and nothing else. OfficeAce was its own package (`officeace-auth`) until 0.3.0; accounts
signed in there are read from where magpie already keeps them and keep working — no second
sign-in for those.

> **Unofficial.** This package is not affiliated with, authorized or endorsed by Huawei,
> Huawei Cloud or CodeArts; their names and marks belong to their owners. It talks to the
> non-public APIs the CodeArts client uses and identifies itself the way that client does
> (including claiming the daily free benefit and check-in), which may not be allowed by Huawei
> Cloud's terms of service, and those APIs may change at any time. Use it at your own risk,
> including the risk of restrictions on your account.

## Install

```sh
magpie plugin add @magpie-community/opencode-codearts-auth
magpie plugin login codearts      # CodeArts; the OfficeAce card signs in separately
```

or install it from magpie's Plugins tab and sign in there. **Coming from `officeace-auth`?**
Nothing to do: the account is stored under the same provider id (`officeace`) and in the same
credential shape, so it is read as it is. Remove the old package first (both cannot serve one
provider id: magpie asks which one if they are both installed).

## Sign-in

**Sign in with Huawei Cloud** opens Huawei Cloud's consent page. The plugin listens on a
loopback port (`127.0.0.1`, ≥ 10000) for the redirect and exchanges the code at Huawei Cloud
STS — a PKCE flow whose token requests carry an ES256 DPoP proof, as the CodeArts client does.
STS answers with temporary AK/SK/security-token credentials and a refresh token. The callback
server takes one GET to `/oauth/callback`, exactly; one that comes back without a code (the
portal's error) fails the sign-in at once.

**Where it is kept:** the whole credential (AK/SK/security token, expiry, refresh token, the
PKCE verifier and the DPoP private key) is a JSON string in the account's `access` field, in
magpie's (or OpenCode's) own account store. `auth.refresh` renews it 30 minutes before it
expires, reusing the same verifier and DPoP key; a stale credential met on a request
(`401`, `APIG.0602`) is renewed once and the request sent again. A refresh token is spent once
per account, however many loaders ask; a renewal that only fails for now (STS unreachable)
answers `503` and keeps the sign-in, and only one STS turns away for good marks it.

**The card's name:** the account is shown by its **phone number** (`138****8000`, masked the way
the other magpie cards mask theirs), read once after signing in from Huawei Cloud IAM —
`GET https://iam.cn-north-4.myhuaweicloud.com/v3.0/OS-USER/users/{principal_id}`, signed with
the same temporary credentials — and kept on the credential as `user_phone`. The refresh token
names the signer only by IAM's own ids (`hw12323`, and the URN
`iam::<domain>:user:<name>`), which read as an ID nobody can tell apart from another account's;
the account name is the fallback when the phone can't be read, and the URN never is.

`accountId` is the account's identity — the URN, as before — and it never changes: magpie
keys the user's own name for the account, its proxy, model picks and a gateway key's list by
it, so a re-sign-in and a renewal give the same value back. The card's name is usage's `user`,
which shows `user_phone` once a sign-in or renewal has read it. IAM is *not* one of the hosts the plugin signs forwarded requests for
(`SIGNED_HOSTS`): the one phone read is made by the plugin itself, for that one URL.

**Sign in from the CodeArts Agent on this machine** (since 0.3.10, #998): when the CodeArts Agent
IDE is installed and signed in here, a second method takes its sign-in instead of a browser.
The IDE keeps it in its VS Code-style state database, key `huaweicloud.codearts-snap`
(`userInfoKey.originData`: AK/SK/security token, `domainId`, `expiresAt`, `stationType`):

| System | File |
|---|---|
| macOS | `~/Library/Application Support/codearts-agent/User/globalStorage/state.vscdb` |
| Windows | `%APPDATA%\codearts-agent\User\globalStorage\state.vscdb` |
| Linux | `$XDG_CONFIG_HOME/codearts-agent/User/globalStorage/state.vscdb` (else `~/.config/…`) |

`MAGPIE_CODEARTS_IDE_STATE` points it elsewhere. The plugin never opens or writes the IDE's file
with SQLite: it copies it (with its `-wal`/`-journal`) into a temporary folder, reads the copy and
removes it. A missing, unreadable or half-written file, or one without a whole credential, is
"unknown": the method isn't offered, or the sign-in fails saying why (never with a secret). The
credential is checked once (`snap-manager/v1/current/user` on its station) and kept like a
browser sign-in's, but it has no refresh token: it is renewed by reading the IDE's file again
once the IDE has renewed it, never through STS. Until then a renewal only fails for now
(`503`, the sign-in kept); signing in to another account in the IDE doesn't change this one.
The account is the IDE's `domainId`.

**Sign in from the CodeArts Desktop on this machine** (since 0.3.31): the CodeArts Desktop app
(the Electron one, not the Agent IDE above) keeps its sign-in in Electron's safeStorage, so
when the Desktop is installed and signed in here, another method takes its sign-in instead of a
browser. Its store is `%APPDATA%\codearts`: `Local State` holds `os_crypt.encrypted_key`, the
32-byte AES key sealed with DPAPI for the current Windows user, and each
`secretStorage\*.enc` is base64 of `v10` + a 12-byte nonce + AES-256-GCM ciphertext and tag.
Decrypted, it holds `session.accessKey` / `secretKey` / `securityToken`, `domainId`,
`expiresAt` and `stationType` (`HC` is the mainland station).

Windows only: the key is DPAPI's there, so the macOS (Keychain) and Linux (libsecret) stores
are not read. The files are the Desktop's: they are only ever read, never written, and the
session's refresh token is deliberately never spent — an STS refresh token is spent once, so
spending the Desktop's here would sign the Desktop itself out. A sign-in from it is renewed by
reading the files again once the Desktop has renewed them (it renews its own, about every two
hours, while it runs), never through STS. A missing store, an unreadable one, or one without
a whole credential is "unknown": the method isn't offered, or the sign-in fails saying why
(never with a secret). The account is the Desktop's `domainId`.

**The international station** (since 0.3.10, #998): a credential from the international
CodeArts (`stationType: "international"`) is sent only to
`snap-access.ap-southeast-1.myhuaweicloud.com`, and a mainland one only to the mainland hosts.
Its token package shows as one window, `usage_token_num` of `package_token_amount` from
`start_date` to `end_date`, and the plan is `package_name_en`. The international station has no
`opengw` endpoints, credit batches or daily check-in, so the plugin asks none of them there
(check-in answers "inactive"). Not tried yet with a real international account: chats go to
`/api/v2/chat/completions` there as on the mainland, and the model list falls back to the
built-in one when the station doesn't answer it.

**International browser sign-in** (since 0.3.17, #1090): "Sign in with Huawei Cloud
(International)" opens Huawei Cloud's international login (`auth.huaweicloud.com`,
`site=intl`), which goes on to the international portal's authorize page
(`codearts.ap-southeast-1.huaweicloud.com/portal/authorize`). The code is exchanged at the same
STS endpoint, and the credential is kept as an international one, through every renewal. It
skips the mainland-only phone and OfficeAce reads. Not tried yet with a real international
account.

## Models

The account's live list: CodeArts' builtin models, plus the free models of its daily benefit
once today's benefit has been claimed (`POST /api/v1/benefit/claim`, once a Beijing day, as the
client does; a `benefit not found` on a day not yet claimed claims it too). Each model's credit
rate (the client's 「消耗系数」) is reported as magpie's `rate`,
with its reasoning flag and limits, from the account's main agent (`build`) model list. Before
signing in, a short built-in catalog stands in. Since 0.3.2 each model keeps the name CodeArts
gives it: a dated model such as `deepseek-v4.1-flash-1017` is its own model (its own off-peak
rate), shown as `DeepSeek-V4.1-Flash-1017`, not folded into `DeepSeek-V4.1-Flash` (#677).

## Requests

- Every request is signed with Huawei's SDK-HMAC-SHA256 using the temporary credentials, and
  only for CodeArts' own hosts, `snap-access.cn-north-4.myhuaweicloud.com` and
  `opengw.developer.huaweicloud.com` (and, for an international credential, only
  `snap-access.ap-southeast-1.myhuaweicloud.com`): a request anywhere else (an overridden `api`) is refused
  before the credentials leave, and no signed or token request follows a redirect.
- The gateway allows 3 concurrent sessions per account and tells them apart by
  `x-ot-session-id`; the plugin sends one stable session id per account (and a fresh trace per
  request) like the client, keeps at most 3 chats in flight per account, retries
  `TM.00001041` with backoff, and waits in the gateway's own queue (`429` +
  `queue-status: queued`) the way the client does. Only then does magpie get a `429`. Since
  0.2.3, when magpie has another candidate after this request (`x-magpie-fallback: 1`), a queued
  request leaves the queue at once and answers `503` with the queue's `Retry-After`
  ("CodeArts queued the request; try again in 20s"), and magpie asks the next.
- Chats always go upstream as streams — CodeArts meters only streamed answers — and are folded
  back into one `chat.completion` when the caller asked for JSON.
- Per-request credits (off by default; switch it on in the provider's editor **Plugins › Options** as *Per-request official credits*, or set `officialCredit: true` in the options JSON): every chat turn already sends a `user-msg-id` (`msg_...`) header, which is
  the request id CodeArts' own 使用明细 lists. Once a reply finishes, the plugin asks the official
  `GET {snap}/v1/ops/credit/usage?id=<user-msg-id>&type=msg` (signed with the account's AK/SK,
  unsigned `Agent-Type: PromptCenter`) and writes the official `creditCost` into the reply's
  `usage.credit`, the field magpie's native **用量 → 请求** page reads into its credits column
  (the same field WorkBuddy fills). Content streams at once; only the trailing `usage` / `[DONE]`
  events wait for the lookup, inside an 8s budget. A timeout, a rate limit or a failed read leaves
  the original reply untouched (never fails a chat). The record is booked a few seconds after the
  reply ends, and an agent starts its next step only when the reply is over, so each turn gets that
  much longer: that is why it has to be switched on.
- `thinking: { type: "enabled" }` is sent unless the caller set it, so the reasoning lands in
  `reasoning_content` and `content` is only the reply.
- The reasoning level a caller names in `reasoning_effort` is sent as it is, and the plugin asks
  for no thinking of its own then (`thinking: enabled` would overrule the level). A level the model
  does not take is dropped rather than left to turn the request away — one it does not take is a
  `400` ("reasoning_effort must be none or low or medium or high or xhigh or max"). "No thinking"
  (`none`, `off`) is sent as `thinking: { type: "disabled" }`, which is what actually stops it:
  `reasoning_effort: none` alone still thinks.
- The levels each model takes are declared in the model row's `variants` (measured 2026-11-04;
  they differ per model — `glm-5.3-flash` turns `medium` and `xhigh` away, and the two Kimis think
  at `none` anyway, so they take no "no thinking" level), so a host offers the levels that work
  and shows the thinking as its own row instead of as the answer.
- Errors the gateway puts inside a `200` stream (spent quota, unknown model) come back as
  `429` / `400` / `502` with the vendor's words. The `codearts/` prefix is stripped and output
  budgets are clamped to 65536.
- CodeArts takes tool names of up to 64 characters. A longer one (an MCP tool such as
  `mcp__plugin_android-emulator_android-emulator__android_discover_project`) goes as its first
  55 characters, `_` and 8 hex of its SHA-256, and the tool calls in the answer, streamed or
  not, carry the agent's own name again.
- The five models CodeArts' agent kernel declares in `multimodalModels` (`deepseek-v4.1-flash-1017`,
  `glm-5.3-flash`, `deepseek-v4.1-flash`, `kimi-k3.1-pro`, `kimi-k3`; measured on CodeArts 0.2.9,
  2026-11-23) are listed as taking images (`modalities.input: ["text", "image"]`); the kernel sends
  the image to the same `/api/v2/chat/completions` endpoint as a data URL, and all five answered one
  on a real account. Every other model is listed as text only (`modalities.input: ["text"]`,
  `image: false`): CodeArts answers an image with `InferHub.001001020.406` "The request model is not
  multimodal". Since 0.2.4 magpie is told so, and describes an image for a text-only model or leaves
  it out. That refusal, inside a `200` or with any status, comes back as a `400`, not a `502` an agent
  would ask again.
- CodeArts' content check (`InferHub.ModelArts.81011.403`, "抱歉，我无法提供关于您提问内容的建议。作为 AI
  编程助手…") turns a request away for what it asks, not for the account: the same account answers
  the next request. Since 0.3.30 it comes back, inside a `200` or with any status, as a `400` whose
  error is `content_filter`, with CodeArts' words and code, so magpie asks the routing group's next
  member and rests nothing. Its `.403` never renews or marks the sign-in. A refused request is
  never sent again, and since 0.3.43 the same history sent again is a new turn (a new `user-msg-id`
  and `x-ot-trace-id`), so CodeArts' content review judges it again (0.3.41 and 0.3.42 sent it once
  more as the same turn). Since 0.3.45 a refusal that comes after the reply's reasoning has begun is
  caught too: a stream ends with that same `content_filter` error as its last event, and a caller
  that asked for JSON gets the `400` (before, CodeArts' raw event passed on as it came).
- Every request goes out with the user-agent CodeArts Agent's own chats carry,
  `ai-sdk/provider-utils/4.0.21 runtime/bun/1.4.4` (its agent kernel, CodeArts Agent 26.11.200),
  never the caller's. Since 0.3.32 (#1900): Huawei's WAF answers `magpie/<version>` with `403`
  `TM.00000001` ("网络繁忙，请稍后重试"), so from 2026-12-03 every chat through magpie failed. That `403`
  turns the request away, not the account: it comes back as a `503` that keeps the sign-in, and
  magpie asks the next account or member.
- **A 403 is not necessarily a signed-out account.** Only the codes CodeArts
  Agent itself treats as a missing or expired token mark the sign-in as expired:
  `APIG.0613` and `DEV.00000001` through `DEV.00000003`. Every other ordinary 403 keeps
  the sign-in (`NOT_IN_WHITELIST`), including the authorisation, free-time and
  no-project codes `TM.00001005`, `TM.00001021`, `TM.00020025` and
  `TM.00020007`. The WAF's `TM.00000001` (or any response whose text contains
  `网络繁忙`) becomes a 503 and keeps the sign-in. On the chat path a
  stale-token 403 (`APIG.0301`, `APIG.0307`, `APIG.0602`, "security token has
  expired" or "verify ak sk signature fail") is renewed through STS first: a
  successful renewal sends the request again once; an STS-confirmed dead sign-in
  marks it expired, and a temporary renewal failure is a 503 that keeps it.
  Ordinary 403s (authorisation, free-time, no-project codes) still never renew.
  The content-safety refusal
  (`InferHub.ModelArts.81011.403`) is handled separately, as a
  `400 content_filter` (above).

## Usage and check-in

- Usage: the credit buckets of `snap-manager/v1/statistics/plugin` (only the package total
  pauses the account; the basic / on-demand / bonus buckets are shown aside) and the free daily
  token pool. A read that fails shows CodeArts' status, code and message (since 0.3.42), or why it
  wasn't reached.
- When each credit batch expires is read from the CodeArts console's own calls
  (`snap-manager/v1/package/credit/page`, `v1/ops/credit/*`); when those can't be read, the
  plugin falls back to a small ledger of the check-ins it claimed,
  `~/.config/magpie/codearts-checkins.json` (or `MAGPIE_CODEARTS_LEDGER`), each check-in until
  the date its claim named. This part is still being checked against more accounts — trust the
  CodeArts console where they differ.
- A window's `runsOutAt` / `runsOut` is only credit its own remainder holds: none when the bucket
  is empty, never more than it has left, and the total's is the buckets' own. The ledger can't
  tell what was spent of a check-in, so from it the amount is the vendor's own
  `package_credit_expiring_amount` (each window's `expiring`), and with none said there is no
  lapse.
- `auth.checkin`: the client's 「限时福利 → 每日领取」 — `GET /v1/ops/delivery?channel=IDE`,
  `POST /v1/ops/claim`, then `POST /v1/ops/confirm` when the claim answers an id. A claim whose
  confirm failed is kept in that ledger for the day and confirmed at the next check-in; one the
  client leaves unconfirmed (`id: null`) never is. Every claimable campaign whose title is a
  daily one (`签到` / `每日`) is claimed: the ordinary daily check-in and a contest's daily
  check-in beside it (such as the 小红书 Skill 创新赛 daily 1000, 2026-11-11–12-05) are separate campaigns in that
  same list; a contest's one-time sign-up gift is left to the user. A contest check-in the
  account has not signed up for is not claimable, so it is skipped and the ordinary one is still
  claimed. The dates are the vendor list's own (`extra.endTime`), not hardcoded here, so the
  campaign stops being claimed when it ends. An account already checked in today (in the IDE,
  say) is answered `done` with the day's campaigns' listed amounts (`benefitAmount`) as its
  `credit`, so the card still says what the day gave. Turn on
  *Auto check-in* for CodeArts under **Settings → Usage → Plugins**.

## OfficeAce (the second provider)

**Signing in.** The officeace card offers the same 「Sign in with Huawei Cloud」 as the CodeArts
card, and it is the same account system: a CodeArts STS triple signs OfficeAce's subscription API
(V11-HMAC) and passes its CLAW permission check, and an OfficeAce triple signs CodeArts'
`snap-access` calls. But the two cards keep **separate records with separate refresh tokens** —
a sign-in writes only the card it was made on. A Huawei Cloud refresh token is spent once, so two
records holding one token would each sign the other out at its next renewal; one record per
sign-in is what keeps a CodeArts-only user from being asked to sign in again because of the
OfficeAce card. Sign in on the OfficeAce card to get an OfficeAce account.
A sign-in is the only thing that creates an OfficeAce account: a listing never adopts one from
another provider's record, so an account the user signed out of cannot come back by itself.

**From `officeace-auth`.** That package's records are read unchanged: the account is under the
same provider id and its `access` field holds the same JSON (`modelAppKey`, `securityToken`,
`dpopPrivateJwk`, `refreshToken` …). Its refresh token is still spent at the OAuth client it was
issued to (`pdp5_for_agentarts`), so those accounts keep renewing too.

**What a record is named, and what a renewal may touch.** `accountId` is the vendor's own stable
id — the IAM domain id, as the record `officeace-auth` wrote carried — and never the masked
phone: magpie hangs a user's own name for the account, its proxy and a gateway key off
`accountId`, so the phone belongs only in `usage().user` (#483, magpie#4416). A renewal never
renames an account: the stored `accountId` and `uid` stand exactly as written — the domain id, or
the phone `officeace-auth` 0.1.14 and later stored — and a value computed from the credential is
only filled in when the record has none. A new sign-in names its account by the domain id.

**A record is renewed only with its own refresh token.** The unit of coordination is the refresh
chain: the OAuth client a token was issued to plus the token's lineage (a rotation keeps its
parent's, so a record still holding the spent token is known to be on the same chain). Each card's
record holds its own refresh token, from its own sign-in, so it is a chain of its own and spends
its own token however many hooks ask.
An `officeace-auth` record beside a CodeArts record holds a token from another issuer
(`pdp5_for_agentarts` against `codearts-agent`), so it is another chain: it spends its own token,
keeps its own MaaS pair, and a renewal that fails fails — it is never handed another record's
credential. No record's renewal writes another one: a renewal writes only the record it was asked
to renew. That is deliberate — writing the new credential into the other record is exactly what
used to bring a removed account back.

**Models.** OfficeAce's catalog (`GET {maas}/v2/models`) is a registry, not a promise: 26 entries,
most of which answer `404 ModelArts.81009 Invalid model` at chat. The plugin cuts it down to the
billable list (`GET {subscription}/v1/model-token-rates`, 9 entries) and never lists two ids measured to always 404
(`deepseek-v4.1-flash-1017` used to be one and answers 200 again, so it is listed). A rates read that fails keeps the last good table — an empty one would
put the un-callable ids back in front of the user. Before a sign-in a built-in table of 10 stands
in. Names carry the account's multiplier (`GLM-5.3 · x0.18`), and the vendor's trailing newline in
`model_name` is trimmed.

**Requests.** MaaS wants `Authorization: Basic base64(appKey:appSecret)`; the plugin rewrites the
SDK's Bearer header, strips the `officeace/` model prefix, and sends the request to the MaaS base
the account's own credential names (official direct when it names none). A `401` (or a `4xx`
naming the Basic pair) renews the credential once and sends it again — but only when the renewal
changed the pair; the same pair would get the same refusal. That refusal is also what an account
with **0 credits** gets (`APIG.1009`), so when the usage's 总积分 window proves zero the chat
answers `429 quota_exhausted` with the balance instead of the 401 — a quota failure magpie fails
over on, not a dead sign-in (#1329); with credit left, or an unreadable usage, the 401 stands. An
account that signed in without opening MaaS gets a `400` saying so, not an empty Basic header sent
upstream.

**Usage and check-in.** `GET {subscription}/v1/subscription`: the total of all unexpired plan
buckets (`skus[].quotas`) and activity bonuses (`bonus_skus`) is the one routing window; each
bucket remains visible as an `aside` detail. A `.trial` bucket carries no expiry and gets none
invented; an expired bucket is folded away and takes no part in the active total. The total's
`runsOutAt` is the soonest still-funded bucket to expire, and `runsOut` is the remaining credit
that expires on that Beijing day. When every bucket has expired, a used-up total remains so the
account is paused instead of being routed without a limit. The check-in is
`POST {subscription}/v1/subscription/bonus/claim` once a Beijing day: a 2xx with no
`bonus_skus` is 「今日已无新增可领」 (`done`), not a failure. An account with no package (`403
OfficeAce.11020604` 未订购套餐, a new account that never opened the free 「个人体验版」) is
`ineligible`, and the message says to open 个人体验版 (¥0) on the plan page of the OfficeAce (果办)
app, then press *Check in now*. The plugin never opens it itself: OfficeAce's own app opens it only
when the user presses its free-plan button, and an order, even a ¥0 one, is the user's to place
(#1682; how the trial is ordered was read in MYCF711/magpie-officeace, MIT). Turn on *Auto check-in*
for OfficeAce under **Settings → Usage → Plugins**.

**Known limits.**

- STS spends a refresh token once. Each card of this package signs in on its own and holds its own
  record and its own refresh token, so the two cards never affect each other. **A renewal writes
  only the record being renewed**, which is also why a record the user removed can never come
  back: no other record is written, whether it was listed, used, or not seen at all, and across a
  restart too. An old `officeace-auth` record likewise renews only along its own chain. Two
  separate magpie processes renewing the same account at the same moment still race; the loser
  asks again and is signed out only if the token stays spent.
- `officeace-auth` and this package cannot both serve the `officeace` provider id. Magpie asks
  which plugin serves it; remove the old one.

## Options

| Option | Default | What it does |
|---|---|---|
| `maxInflight` | `3` | chats in flight per account; it can only lower the vendor's cap of 3 sessions |
| `retryBudgetMs` | `150000` | how long to retry `TM.00001041` before answering `429` |
| `retryDelays` | `[2000,4000,6000,8000,10000]` | retry waits in ms (the last repeats) |
| `queueBudgetMs` | `300000` | how long to wait in the gateway's queue |
| `thinking` | `true` | `false` stops adding `thinking: { type: "enabled" }` |
| `officialCredit` | `false` | `true` fills `usage.credit` from the official per-request credit endpoint; also offered as the provider editor's *Per-request official credits* switch. Every turn then ends a few seconds later (at most `creditBudgetMs`) |
| `creditBudgetMs` | `8000` | how long the trailing `usage` / `[DONE]` events wait for the official credit read before going out untouched |
| `creditIntervalsMs` | `[1200,1800,2500,3000]` | retry waits in ms while the official usage record is not billed yet (spaced to stay well under the gateway's AK rate limit) |

## Credits

First written by [yuweihao17](https://github.com/yuweihao17/codearts); this version carries the
fixes of [yuweihao17/codearts#8](https://github.com/yuweihao17/codearts/pull/8). It builds on the
measurements and code of [HuHong-Tao](https://github.com/yuweihao17/codearts/pull/6) and
[ReachForStar](https://github.com/ReachForStar/codearts), and on the CodeArts channel that
[iJetLi](https://gitee.com/iJetLi) wrote in
[deepseek-harness-codearts](https://gitee.com/iJetLi/deepseek-harness-codearts), as
[Ebony-Vinyl/dsh-our-free-model](https://github.com/Ebony-Vinyl/dsh-our-free-model) carried it.

## 中文

用**华为云 OAuth 登录**，在 OpenCode 和 magpie 里提供两个供应商：

- **华为云码道（CodeArts Agent）**的编码套餐（体验版、个人与企业积分套餐），模型为 GLM、DeepSeek、
  openPangu 等。provider id：`codearts`。
- **OfficeAce（华为云 AgentArts / MaaS）**：GLM、DeepSeek、Qwen、Kimi、盘古等模型，分桶积分与每日签到。
  provider id：`officeace`。

两张卡各自登录：两个 provider 各持一条记录、各有一个华为云 refresh token —— STS 的 refresh token 只能用一次，
两条记录共用一个 token 会互相把对方注销。同一个华为云 IAM 账号对两家都有效，且一次登录换到的凭据对两家的接口都能用
（已实测，见下），所以「登两次」只是多点一次，不会有别的不便。OfficeAce 在 0.3.0 之前是独立的 `officeace-auth` 包：
那些账号按 magpie 原有的位置与形状读取，**不用重新登录**。

> **非官方插件**：与华为、华为云及 CodeArts（码道）没有任何关联，也未获其授权或认可。插件调用的是
> 码道客户端使用的非公开接口，并以与官方客户端相同的方式标识自己（含自动领取每日免费权益与签到），
> 这可能不符合华为云的服务条款，接口也可能随时变更。使用风险（包括账号受限）由使用者自行承担。

- **登录**：华为云 OAuth（PKCE + DPoP），本机 `127.0.0.1`（端口 ≥ 10000）接收回调，向 STS 换取临时
  AK/SK/security-token；回调只接受精确的 `/oauth/callback` GET，回调不带 code（portal 报错）时立即判定登录失败。完整凭据（含 refresh_token、PKCE verifier、DPoP 私钥）以 JSON 存在账号的
  `access` 字段里，保存在 magpie / OpenCode 自己的账号存储中；过期前 30 分钟自动续期，请求遇到临时凭据
  过期时就地续期并重发一次。同一账号的 refresh_token 只用一次；续期只是暂时失败（如 STS 连不上）时返回
  `503` 并保留登录，只有被 STS 明确拒绝才标记需要重新登录。账号标识取自 refresh_token，重复登录不会多出账号。
- **用本机的 CodeArts Agent 登录**（0.3.10 起，#998）：本机装了码道 IDE 且已登录时，多一个登录方式，直接用 IDE 的登录，
  不开浏览器。IDE 把它存在自己的 `state.vscdb`（键 `huaweicloud.codearts-snap`）里：macOS 为
  `~/Library/Application Support/codearts-agent/User/globalStorage/state.vscdb`，Windows 为
  `%APPDATA%\codearts-agent\User\globalStorage\state.vscdb`，Linux 为 `$XDG_CONFIG_HOME`（否则 `~/.config`）下的同一路径；
  `MAGPIE_CODEARTS_IDE_STATE` 可改。插件只读：先把文件（连同 `-wal`/`-journal`）拷到临时目录再读拷贝，绝不打开或写 IDE 的文件。
  文件不存在、读不了、写了一半或凭据不全都算「未知」：不提供这个方式，或登录失败并说明原因（不含任何密钥）。
  这种登录没有 refresh token，续期是等 IDE 自己续期后重新读它的文件，绝不走 STS；IDE 还没续期时续期只是暂时失败（`503`，保留登录）。
  账号标识是 IDE 的 `domainId`。
- **用本机的 CodeArts Desktop 登录**（0.3.31 起）：码道桌面端（就是 Electron 那个，跟上面的码道 IDE 不是同一个程序）
  把登录放在 Electron 的 safeStorage 里，所以本机装了桌面端且已登录时，多一个登录方式，不开浏览器。
  桌面端的存储在 `%APPDATA%\codearts`：`Local State` 的 `os_crypt.encrypted_key` 是用 DPAPI 为当前 Windows 用户
  封起来的 32 字节 AES 钥匙，`secretStorage\*.enc` 是 base64 的 `v10` + 12 字节 nonce + AES-256-GCM 密文与 tag；
  解开后是 `session.accessKey` / `secretKey` / `securityToken`、`domainId`、`expiresAt` 和 `stationType`（`HC` 是大陆站）。
  只支持 Windows：那里的钥匙是 DPAPI 封的，macOS（Keychain）和 Linux（libsecret）的存储本插件不读。
  这些文件是桌面端自己的：插件只读、从不写，并且**故意不花掉**它那个 refresh token——STS 的 refresh token 只能用一次，
  在这里花掉会把桌面端本身注销掉。这种登录的续期是等桌面端自己续期后重读这些文件（它运行时大约每两小时续一次），
  绝不走 STS。存储不存在、读不了或凭据不全都算「未知」：不提供这个方式，或登录失败并说明原因（不含任何密钥）。
  账号标识是桌面端的 `domainId`。
- **国际站**（0.3.10 起，#998）：国际站凭据（`stationType: "international"`）只发往
  `snap-access.ap-southeast-1.myhuaweicloud.com`，国内凭据只发往国内主机。token 套餐显示为一个窗口：
  `start_date`–`end_date` 内 `package_token_amount` 中已用的 `usage_token_num`，套餐名取 `package_name_en`。
  国际站没有 `opengw` 接口、积分批次和每日签到，插件在那里一概不请求（签到回答「未开通」）。尚未用真实国际站账号试过：
  对话仍发到 `/api/v2/chat/completions`，模型列表读不到时用内置列表。
- **国际站浏览器登录**（0.3.17 起，#1090）：「Sign in with Huawei Cloud (International)」先打开华为云国际站登录页
  （`auth.huaweicloud.com`，`site=intl`），再到国际站门户的授权页（`codearts.ap-southeast-1.huaweicloud.com/portal/authorize`）。
  授权码仍在同一个 STS 端点换取，凭据记为国际站凭据，续期后不变；不读国内站才有的手机号和 OfficeAce 信息。尚未用真实国际站账号试过。
- **模型**：账号实时的内置模型列表；领取当日免费权益成功后，再加上免费模型（每个北京自然日领一次，与
  客户端一致；当天还没领取时遇到 `benefit not found` 也会先领取再重发）。每个模型的「消耗系数」作为 magpie 的倍率上报，来自账号主智能体（`build`）的模型列表。
  0.3.2 起模型名照码道给的显示：带日期的 `deepseek-v4.1-flash-1017` 是另一个模型（错峰倍率不同），显示为
  `DeepSeek-V4.1-Flash-1017`，不再和 `DeepSeek-V4.1-Flash` 叫同一个名字（#677）。
- **请求**：SDK-HMAC-SHA256 签名，只签给码道自己的主机（`snap-access.cn-north-4.myhuaweicloud.com`、
  `opengw.developer.huaweicloud.com`；国际站凭据只签 `snap-access.ap-southeast-1.myhuaweicloud.com`），发往其他地址（如改过的 `api`）的请求在凭据发出前就被拒绝，签名请求和令牌请求都不跟随重定向；像客户端一样发送 `x-ot-session-id` 会话头（每账号一个会话），账号内
  在途请求不超过 3 个，`TM.00001041` 退避重试，网关排队时按客户端的方式等待（0.2.3 起，magpie 在这个请求之后还有别的账号、供应商或路由组成员时（`x-magpie-fallback: 1`），排队的请求立即退出队列并以 `503` 加队列的 `Retry-After` 回答，magpie 随即改问下一个）；总是以流式请求上游（码道
  只对流式回答计量积分），调用方要非流式时折叠回 JSON；默认注入 `thinking: { type: "enabled" }`，思考与
  正文分开；200 里内嵌的错误换算为 `429` / `400` / `502` 并带厂商原话；码道只接受不超过 64 个字符的工具名，
  更长的（如 MCP 工具名）发出时缩为前 55 个字符 + `_` + 8 位 SHA-256，回答（流式与非流式）里的工具调用再换回原名。
  码道 0.2.9 的 agent kernel 在 `multimodalModels` 里声明了五个可收图片的模型（`deepseek-v4.1-flash-1017`、
  `glm-5.3-flash`、`deepseek-v4.1-flash`、`kimi-k3.1-pro`、`kimi-k3`；2026-11-23 实测），它们声明为
  `modalities.input: ["text", "image"]`；kernel 也是把图片以 data URL 发到同一个 `/api/v2/chat/completions`，
  五个模型都能读图。其余模型仍声明为只收文本（码道对图片回 `InferHub.001001020.406`「The request model is not multimodal」），
  magpie 会替模型描述图片或把图片略去；这个拒绝不论放在 200 里还是带别的状态码，都换算为 `400`，而不是让智能体反复重试的 `502`。
  码道的内容审核（`InferHub.ModelArts.81011.403`「抱歉，我无法提供关于您提问内容的建议…」）拒绝的是这一轮请求的内容，
  不是账号，同一账号下一次请求照常回答。0.3.30 起它不论放在 200 里还是带别的状态码，都换算为错误类型
  `content_filter` 的 `400`（附码道原话和错误码），magpie 会交给路由组的下一个成员，不让账号休息；
  其中的 `.403` 不会触发续期，也不会把登录标为过期。被拒的请求不会重发；0.3.43 起，同样的对话再次
  发送会作为新的一轮（新的 `user-msg-id` 与 `x-ot-trace-id`），由码道的内容审核重新判断（0.3.41、0.3.42 曾以同一轮重发一次）。
  0.3.45 起，回答已开始思考之后才出现的拒绝也一样处理：流式回答以同样的 `content_filter` 错误作为最后一个事件结束，
  要 JSON 的请求得到那个 `400`（之前码道的原始错误事件会原样传出去）。
- **403 不都是登录失效**：只有码道客户端自己当作 token 缺失或过期的错误码
  `APIG.0613`、`DEV.00000001`～`DEV.00000003` 会把登录标为失效；其他普通 403
  （鉴权、免费时长、无项目，例如 `TM.00001005`、`TM.00001021`、`TM.00020025`、
  `TM.00020007`）保留登录（`NOT_IN_WHITELIST`）。WAF 的 `TM.00000001`（或正文含
  `网络繁忙`）换算为保留登录的 503。聊天路径上，带临时凭据失效信息的 403
  （`APIG.0301`、`APIG.0307`、`APIG.0602`、`security token has expired`、
  `verify ak sk signature fail`）会先走 STS 续期：续期成功则重发一次；STS 明确
  判定 refresh token 永久失效才标记登录失效；STS 暂时不可用或暂时失败则是保留
  登录的 503。普通权限 403 不会触发续期。内容审核拒绝
  （`InferHub.ModelArts.81011.403`）另按 `400 content_filter` 处理（见上）。
  0.3.32 起（#1900）每个请求都带码道客户端自己对话时的 user-agent `ai-sdk/provider-utils/4.0.21 runtime/bun/1.4.4`
  （取自 CodeArts Agent 26.11.200 的 agent kernel），不再带调用方的：华为的 WAF 对 `magpie/<版本>` 一律回
  `403 TM.00000001`「网络繁忙，请稍后重试」。这个 `403` 拒绝的是请求而不是账号，换算为保留登录的 `503`，
  magpie 改问下一个账号或成员，不再显示成要重新登录。
- **用量与签到**：总积分决定账号是否可用，其余积分桶只做明细；另有每日免费额度窗口。用量读取失败时（0.3.42 起）
  显示码道返回的状态码、错误码与原文，或连不上的原因。用量读取成功时，magpie 之前给这个账号打的「已退出登录」
  标记会去掉（比如请求遇到 401 或续期失败之后；0.3.46，之前额度读得出来，账号却一直显示已退出登录）。各批积分的到期
  时间读自码道控制台同一批接口，读不到时退回插件的签到账本 `~/.config/magpie/codearts-checkins.json`
  （这部分仍在用更多账号验证，请以控制台为准）。`auth.checkin` 与客户端「限时福利 → 每日领取」一致
  （插件领取后确认失败的，当天记在签到账本里，下次签到时补确认；客户端本就不确认的 `id: null` 领取不会被确认），
  活动列表里标题为签到/每日（`签到` / `每日`）的每一个可领活动都会领取：普通每日签到和赛事附带的
  每日签到（例如小红书 Skill 创新赛的每日 1000 积分，2026-11-11–12-05）是同一列表里的不同活动，赛事的一次性报名礼
  留给用户自己领；没报名该赛事的账号，赛事签到不可领，会被跳过，普通每日签到仍照常领取，
  日期取自服务端活动列表的 `extra.endTime`，代码里没有写死，活动结束后自然不再领取；
  当天已在客户端等处领过的，返回 `done` 并带上活动列表里写的当日积分（`benefitAmount`），卡片照样显示领到多少，
  在 **设置 → 用量 → Plugins** 打开「每日自动签到」即可。
- **逐请求官方积分（写进 `usage.credit`，默认关闭；在插件编辑页「选项」里打开「逐请求官方积分」开关，或在选项 JSON 里设 `officialCredit: true`）**：CodeArts 聊天本就在每个回合带上 `user-msg-id`（`msg_...`）请求头，
  它正是官方「套餐与用量 → 使用明细」里那列请求 id。回复流结束后，插件用账号自己的 STS AK/SK 签名调用官方
  `GET {snap}/v1/ops/credit/usage?id=<user-msg-id>&type=msg`（另带不签名的 `Agent-Type: PromptCenter`；不要 Cookie），
  把返回的官方 `creditCost` 写进响应的 `usage.credit`——magpie 原生「设置 → 用量 → 请求」页的积分列读的就是这个字段
  （与 WorkBuddy 同一字段，已实测两条接口的 prompt/completion/cached/total token 四项完全一致）。正文照常即时流出，
  只暂留末尾的 `usage`/`[DONE]` 事件等查询结果（默认预算 8s、间隔重试避免触发 AK 限流）；超时或查询失败按原样发出，
  不会让对话失败。官方记录要在回复结束几秒后才入账，而 agent 要等回复完整结束才会走下一步，
  所以打开后每个回合都会晚几秒结束，这也是默认关闭的原因。注意官方查询接口不支持分页列全部明细，只能按 id 查单条。
- **OfficeAce（第二个供应商）**：officeace 卡片提供与 CodeArts 卡片相同的「华为云登录」，账号体系是同一套：
  码道的 STS 三元组能签 OfficeAce 的订阅接口（V11-HMAC）并通过它的 CLAW 权限校验，反之 OfficeAce 的三元组也能签
  码道的 `snap-access` 接口。但**两张卡各写各的记录、各持自己的 refresh token**——一次登录只写当前这张卡的记录。
  华为云的 refresh token 只能用一次，两条记录共用一个 token 会让 CodeArts 用户因为 OfficeAce 那条记录续期而被要求
  重新登录；一条记录一次登录才是对的。要用 OfficeAce 就在 OfficeAce 卡片上登录。记录放在
  `<provider>#<账号身份哈希>` 上，之后再登同一账号会合并，不会多出一行。**只有登录会创建 OfficeAce 账号**：
  列模型时不会从另一家的记录「带入」一个账号，用户登出的账号不会自己回来。老 `officeace-auth` 的记录原样读取：provider id 相同、`access` 里的 JSON 形状相同，
  续期仍走它签发时的 OAuth 客户端（`pdp5_for_agentarts`）。
- **账号名与续期边界**：`accountId` 用厂商自己的稳定 id（IAM 域名 id，与老 `officeace-auth` 记录里的一致），
  **绝不是打码手机号**（#483、magpie#4416；magpie 把用户给账号起的名字、代理、网关 key 都挂在 `accountId` 上，
  手机号只出现在 `usage().user`）。续期不会重命名账号：记录里已有的 `accountId`/`uid` 原样保留（域名 id，或
  `officeace-auth` 0.1.14 存下的手机号），只在该值为空时才补一个。新登录写的 `accountId` 是域名 id。
  续期只花**这条记录自己的 refresh token**：协调单位是「refresh chain = 签发它的 OAuth 客户端 + token 的血缘」
  （轮换后的新 token 记在父 token 同一血缘上，仍算同一条链）。
  每条记录都有自己的 token：码道记录由 `codearts-agent` 签发，OfficeAce 记录由 `pdp5_for_agentarts` 签发，各花各的，
  各自保留自己的 MaaS 凭据；**续期只写被续的那条记录，绝不写另一条**（`auth.set` 会把不存在的账号创建出来），
  续期失败就是失败，绝不借用另一条链的凭据。
- **OfficeAce 的模型**：目录 `/v2/models` 是注册表（26 条，多数对话时回 `404 ModelArts.81009 Invalid model`），
  插件只保留计费清单（`/v1/model-token-rates`，9 条）里的，并永不列出两个实测必 404 的 id（`deepseek-v4.1-flash-1017` 已恢复 200，正常列出）；倍率表读取失败时保留上
  一份好表（空表会让不可调的 id 全部回到用户面前）；未登录时用 10 个内置模型兜底。模型名带上倍率（`GLM-5.3 · x0.18`），
  上游 `model_name` 的尾部换行会去掉。目录读取被拒（`401`/`403`，华为在 `client-permission-validate` 换发 Basic 对子，
  另一个客户端续期就作废这一份）**只回退静态表，不当登录失效**：这条读的是 MaaS 的 Basic 对子，聊天会自己续期后照常
  200，真失效由聊天、用量与签到各自的 401 / `signIn: "expired"` 去说。
- **OfficeAce 的请求**：MaaS 要 `Authorization: Basic base64(appKey:appSecret)`，插件把 SDK 的 Bearer 改写掉，
  去掉 `officeace/` 前缀，发到凭据里自带的 MaaS 地址（为空时用官方直连）。`401`（或 4xx 但报文点名这对 Basic 凭据）
  会先续期一次再重发，**但只有续期真的换了这对凭据时才重发**。积分用尽（0 剩余）的账号收到的也是同一条
  `APIG.1009`，所以续期没换凭据时插件会读一次用量：若「总积分」确实为 0，就回 `429 quota_exhausted`
  并在消息里带上余额（这是额度失败，magpie 会换账号，而不是判定登录失效，#1329）；还有余额或用量读不到时
  仍回原来的 401。已登录但没开通 MaaS 的账号会得到一条说清原因的 `400`，
  不会把空的 Basic 头发给上游。
- **OfficeAce 的用量与签到**：`/v1/subscription` 中所有未过期套餐桶（`skus[].quotas`）和活动桶（`bonus_skus`）
  汇总成唯一参与路由的「总积分」窗口，各桶只作为 `aside` 明细展示。窗口名不带余额（余额在显示的数值里），
  每个桶就用它的套餐名或活动名，同名的桶再按北京到期日区分，这样多个账号的「总积分」能合计；`.trial` 桶没有到期时间就不显示；
  已过期的桶收进折叠区且不参与有效余额汇总。「总积分」用仍有余额的桶里最早到期者作为 `runsOutAt`，
  并把同一北京自然日到期的余额合为 `runsOut`；如果所有桶都已过期，仍保留一个已用尽的总积分窗口来暂停账号。签到是每个北京自然日一次
  `POST /v1/subscription/bonus/claim`：2xx 但 `bonus_skus` 为空是「今日已无新增可领」（`done`），不是失败。
  没有开通套餐的账号（`403 OfficeAce.11020604` 未订购套餐，即从没开通过免费「个人体验版」的新账号）回答「不符合签到条件」，
  并提示先在果办（OfficeAce）客户端的套餐页免费开通「个人体验版」（¥0），再点「立即签到」。插件不会替用户开通：
  果办客户端也只在用户点套餐页的免费开通按钮时才开通，下单（哪怕 0 元）应由用户自己决定（#1682）。
- **已知限制**：STS 的 refresh_token 只能用一次。本包的每张卡各自登录、各自持有一条记录与一个 token，所以两张卡
  互不影响；**续期只写被续的那条记录**，因此用户删掉的账号永远不会被写回来（无论它此前有没有被列出/使用过、
  有没有重启）。老 `officeace-auth` 记录同样只按自己的链续期。两个 magpie 进程同时续期同一个账号仍可能撞车，
  输的一方重试，只有 token 一直是被消费状态才标记需重新登录。
  另外，`officeace-auth` 与本包不能同时服务 `officeace` 这个 provider id，magpie 会让你选一个，装之前先卸掉旧的。
- **致谢**：原作者 [yuweihao17](https://github.com/yuweihao17/codearts)；HuHong-Tao、ReachForStar 的
  实测与实现；CodeArts 渠道的原作者 [iJetLi](https://gitee.com/iJetLi)（[deepseek-harness-codearts](https://gitee.com/iJetLi/deepseek-harness-codearts)），
  以及转载它的 [Ebony-Vinyl/dsh-our-free-model](https://github.com/Ebony-Vinyl/dsh-our-free-model)。

## License

MIT — see [LICENSE](./LICENSE).
