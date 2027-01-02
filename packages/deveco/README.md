# @magpie-community/opencode-deveco-auth

The built-in models of **DevEco Code** (Huawei's OpenCode fork for HarmonyOS, npm
`@deveco/deveco-code`) in OpenCode and magpie, signed in with your **HUAWEI ID** the way DevEco
Code signs in. Provider id `deveco`.

These are DevEco Studio's CodeGenie models behind a HUAWEI ID, served from
`cn.devecostudio.huawei.com`. They are not Huawei Cloud MaaS: for CodeArts and OfficeAce (Huawei
Cloud IAM) use `@magpie-community/opencode-codearts-auth`.

> **Unofficial.** This package is not affiliated with, authorized or endorsed by Huawei or DevEco
> Code; their names and marks belong to their owners. It talks to the endpoints DevEco Code uses
> and identifies itself the way DevEco Code does, which may not be allowed by Huawei's terms, and
> those endpoints may change at any time. Use it at your own risk, including the risk of
> restrictions on your account. **Huawei has suspended accounts used this way**: since 2026-12-21
> several users were told "Your account has been temporarily suspended due to multiple anomalous
> usage records", for two weeks ([#2822](https://github.com/magpie-community/plugins/issues/2822)).
> Don't sign in with a HUAWEI ID you can't do without.
>
> Every request is read from DevEco Code's own MIT source (0.2.6, and 0.3.1-stable for a chat
> call's headers) and tested against a fake server. 0.1.0's chat calls failed for everyone (400
> "X-DevEco-Task is too long", plugins#2425); users with real HUAWEI IDs confirmed that ids of 32
> characters or fewer are taken. If something doesn't work, please open an issue with the error.

## Who can use it

What DevEco Code asks of an account, this asks too:

- a **mainland China** HUAWEI ID (DevEco Code serves no other region);
- **real-name verification** done for that HUAWEI ID;
- DevEco Code's **product agreements accepted**: for the browser sign-in they must be accepted
  on this computer — install DevEco Code and run `deveco auth consent --accept` (signing in to
  DevEco Code alone writes no record of it). The plugin reads DevEco Code's own record,
  `$XDG_STATE_HOME/deveco/product-agreement.json` (else `~/.local/state/deveco/…`, on every
  system), and the browser sign-in does not start without it. DevEco Code used inside DevEco
  Studio counts too: Studio signs the agreements itself, and its DevEco Code keeps its files in
  `<Studio's caches>/DevEcoStudio*/deveco-code/v1` (`~/Library/Caches/Huawei`,
  `%LOCALAPPDATA%\Huawei`, `~/.cache/Huawei`). The paste-a-JWT method does not read this record,
  but its JWT must come from an account that has already accepted the agreements;
- no use from a European time zone, which DevEco Code refuses (`451`).

## Install

```sh
magpie plugin add @magpie-community/opencode-deveco-auth
magpie plugin login deveco
```

or install it from magpie's Plugins page and sign in there.

## Sign-in

**Sign in with HUAWEI ID** listens on `127.0.0.1` at DevEco Code's own ports (10101, then
34567 to 34570; the login page sends the browser back to one of them), and opens
`/console/DevEcoIDE/apply`. The callback's tempToken is traded at
`authrouter/auth/api/temptoken/check` for a JWT, and the JWT is checked at
`authrouter/auth/api/jwToken/check` for a 30-minute access token and the account. The JWT is the
lasting credential, kept as the account's refresh token; a renewal is the same check with
`refresh: true` and keeps the JWT. An account the first check calls not real-name verified is
checked again with `refresh: true`, as DevEco Code checks it, before the sign-in is refused.
magpie renews it 5 minutes before it is due. A JWT Huawei no
longer takes ends the sign-in; a renewal that fails for now keeps it. Since DevEco Code uses the
same ports, don't sign in to both at the same moment.

**Paste a JWT token** is the second sign-in method, for headless or remote machines where the
browser loopback (`127.0.0.1`) cannot be reached. It takes a JWT token typed by hand — either the
bare token or a JSON object containing `jwtToken` (for example a saved `JWT.json`) — and checks
it the same way as the browser sign-in: the account must be a mainland China HUAWEI ID with
real-name verification, and the JWT must come from an account that has **already accepted DevEco
Code's product agreements**. This method does not read the local agreement record (see *Who can use
it* above), so it also works on a machine where DevEco Code was never installed. It signs in with
the same 30-minute access token and lasting JWT as the browser method.

## Models

The account's own list from `codeGenie/modelConfig`, with the ids its exclusion list names left
out, mapped as DevEco Code maps them: `thinking_mode: on` is a reasoning model,
`tool_call_mode: tool_calls` calls tools, `reasoning_effort`'s levels are the model's variants
and its default is sent when the caller names none. There is no list before signing in.

## Requests

OpenAI chat completions at `/sse/codeGenie/maas/v2`, with DevEco Code 0.3.1's headers: the
access token, `lang: en`, a `Chat-Id` kept per session, `Session-Id` and `x-deveco-session`,
`x-deveco-task`, `x-deveco-client`, `User-Agent: deveco/0.3.1-stable`, and
`X-DevEco-Improvement-Enabled: false`. Huawei turns away a `Session-Id` or `x-deveco-task` over
32 characters, so both have DevEco Code's own 30-character shape (`ses_`/`msg_`, 12 hex digits,
14 base62). The session is the caller's (`x-deveco-session`, magpie's `X-Magpie-Session`, else
`x-session-affinity`, `x-session-id`): one of DevEco Code's own ids goes as it came, any other
always maps to the same `ses_` id (a hash, so two long ids that start alike stay apart). A call
that names none is named by its conversation's opening (the messages up to the first user
message) and the account, so every step of one conversation keeps one session; with no user
message it gets a new one. `x-deveco-task` is the turn's: the same for every tool step of one user
message, new with the next. A reasoning model gets `thinking: { type: "enabled" }`. A call that
isn't streamed goes to `/no-stream/chat/completions` with `Accept: application/json`, a streamed
one with `Accept: text/event-stream`, whatever the caller asked (each answers 406 to the other).
When a reply has been read, or the caller stops reading it, the plugin leaves the model's queue
(`exitSessionQueue`), as DevEco Code does. Queue and rate errors come back as Huawei sends them.

An upstream over-limit refusal is normalized by kind. A bare HTTP 413 (including an nginx/OpenResty
HTML error page, plain text or an empty body) is a byte cap, not the model's token window: it is
answered with HTTP 413 and OpenAI's `request_too_large` error so Magpie can learn the provider's
byte cap and drop the oldest images (and OpenCode/Pi compact on it). A 400/422 body naming
`OverLimitRequestBody` or a prompt too long, a 200 JSON error body, or an overflow error frame in a
stream is rewritten to HTTP 400 with `context_length_exceeded`, so the agent compacts the
conversation. The message keeps a short, sanitized detail from the upstream (status, code or
heading); HTML `<style>`/`<script>` content is not copied into it.

A refusal that says the account is suspended is answered 403 with Huawei's words and the time it
gives (Beijing time; a day when it gives none). Until then no chat request is sent for that
sign-in, and its usage says why; signing in again asks Huawei at once. The hold is kept in
`$XDG_STATE_HOME/opencode-deveco-auth/suspended.json` (else `~/.local/state/…`).

## Usage

The account's credits from `codeGenie/credit/query`. Where credits aren't on for the account,
the hourly, weekly and monthly windows of `queryUsageQuota`.

---

## 中文

**DevEco Code**（华为面向鸿蒙的 OpenCode 分支）的内置模型，用**华为账号**按 DevEco Code 的方式登录，
供 OpenCode 和 magpie 使用。provider id 为 `deveco`。这些是 DevEco Studio CodeGenie 的模型，不是华为云
MaaS（华为云 CodeArts / OfficeAce 请用 `@magpie-community/opencode-codearts-auth`）。

> **非官方**，与华为及 DevEco Code 无关，按 DevEco Code 的方式调用其接口，可能不符合华为的条款，接口也可能随时变化，
> 风险自负，包括账号被限制的风险。**华为已经封过这样使用的账号**：2026-12-21 起有几位用户被提示“账号因多次异常使用记录被临时停用”，
> 为期两周（[#2822](https://github.com/magpie-community/plugins/issues/2822)），重要的华为账号请不要用在这里。所有请求读自 DevEco Code 的 MIT 源码（0.2.6，对话请求头按 0.3.1-stable），在模拟服务器上测试过。
0.1.1 起 `Session-Id` 和 `x-deveco-task` 都是 DevEco Code 自己的 30 字符格式，不再报 “X-DevEco-Task is too long”。
0.1.6 起没带会话的请求按对话开头认会话，同一段对话的每一步不再各开一个新会话（UserSessionLimitExceeded）。
> 遇到问题请带上报错开 issue。

使用条件与 DevEco Code 相同：中国大陆华为账号、已完成实名认证、已在本机同意 DevEco Code 的产品协议（运行
`deveco auth consent --accept`；只登录 DevEco Code 不会留下同意记录），且不在欧洲时区使用。

```sh
magpie plugin add @magpie-community/opencode-deveco-auth
magpie plugin login deveco
```

登录时插件在 `127.0.0.1` 的 10101、34567–34570 端口等待回调（与 DevEco Code 相同，请不要同时登录两者），
用 tempToken 换取 JWT，再换取 30 分钟有效的 access token；JWT 作为长期凭据，magpie 会在到期前 5 分钟续期。
模型列表来自账号自己的 `codeGenie/modelConfig`；用量显示积分，未开通积分的账号显示小时、周、月额度。
华为提示账号被停用时，返回 403，写明华为的原话和恢复时间（北京时间；没写时间则为一天）；在那之前不再用这次登录发对话请求，
用量里也写明原因。重新登录会马上再问一次。

上游超限时会按类型归一化：只有 HTTP 413、没有上下文或提示词过长字样的响应（含 nginx/OpenResty 的 HTML 错误页、纯文本或空 body）属于请求体字节上限，返回 HTTP 413 的 `request_too_large`（OpenAI/Magpie 标准错误码），让 Magpie 学习该供应商的字节上限并丢弃最旧的图片，OpenCode/Pi 也会据此压缩；400/422 中包含 `OverLimitRequestBody` 或提示词过长、HTTP 200 的 JSON 错误体、以及流式响应里的超限错误帧，则改写为 HTTP 400 的 `context_length_exceeded`，让客户端压缩对话。错误信息只保留简短、清理过的上游状态/错误码/标题摘要，不会把 HTML 的 `<style>`/`<script>` 内容带进去。
