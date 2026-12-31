# @magpie-community/opencode-orcaterm-auth

Signs in to **Tencent Cloud OrcaTerm** (腾讯云遨驰终端) and serves its AI assistant's models —
DeepSeek, Hunyuan, GLM and Kimi — in OpenCode and magpie. Provider id: `orcaterm`.

> **Unofficial.** This package is not affiliated with, authorised or endorsed by Tencent; its
> names and marks belong to their owners. It talks to the non-public APIs the OrcaTerm web
> client uses and identifies itself the way that client does, which may not be allowed by
> Tencent's terms, and those APIs may change at any time. Use it at your own risk, including
> the risk of restrictions on your account — see [Before you use this](#before-you-use-this-the-terms).

## Install

```sh
magpie plugin add @magpie-community/opencode-orcaterm-auth
magpie plugin login orcaterm
```

or install it from magpie's Plugins tab and sign in there.

QR sign-ins use the OrcaTerm user ID as the account identity, so signing in to the
same user again updates that account even when the token or nickname changes.
Older duplicate cards without this identity are not removed automatically.

## Before you use this: the terms

**This plugin uses OrcaTerm's built-in AI allowance from outside OrcaTerm, and Tencent's terms do
not clearly permit that.** Read this part before signing in.

### What the cookie pair actually is

`uin` and `skey` are **not an OrcaTerm token**. They are the **full Tencent Cloud console session**
— the same pair that gets you into the console, your CVM and Lighthouse instances, your billing,
your API keys. Anything holding them can act as you across Tencent Cloud, not just in OrcaTerm.

So the account you risk is not "an OrcaTerm account". It is **the account that holds your servers
and your billing**, and Tencent Cloud's service agreement 5.8 lets Tencent limit, suspend or
terminate that account and freeze it. **Do not use an account that owns production resources.**
If you want to try this, use a separate account with nothing behind it.

**The QR sign-in below does not have this problem.** It yields OrcaTerm's own OAuth access token,
which is confined to this product and expires in two hours — it is not a console session and cannot
reach your servers or billing. Nothing in this section applies to it. The cookie pair is the
fallback for when scanning is not possible, and it is the one that carries the risk above.

**Every host it touches, and what for:**

| Host | When | What goes there |
| --- | --- | --- |
| `lightai.cloud.tencent.com` | every chat | the credential, the message text |
| `api.orcaterm.cloud.tencent.com` | reading the allowance (cookie sign-ins only) | the credential |
| `orcaterm.com` | QR sign-in, token renewal, and OAuth account allowance reads | the credential, and the OAuth `code` |
| `res.wx.qq.com` | QR sign-in page | nothing — it serves WeChat's `wxLogin.js` |
| `open.weixin.qq.com` | the QR widget's iframe | the `appid`, `redirect_uri` and `state` OrcaTerm issued |

Three of those are Tencent's own; the last two belong to WeChat, and only the QR sign-in page loads
them — a cookie sign-in never does. Nothing goes anywhere else. The plugin does not share, resell or
pool quota, and it makes no attempt to evade anti-abuse checks. None of that changes the paragraph
above.

### Why the terms do not clearly allow it

OrcaTerm's user agreement reserves everything it has not explicitly granted:

- **2.3** — "本条及本协议其他条款未明示授权的其他一切权利仍由腾讯保留，您在行使这些权利时须另外取得腾讯的书面许可。"
- **2.1** — defines the service as OrcaTerm itself (remote connection, sign-in, file management).
  The built-in AI allowance (1,000 AI credits a month on the basic edition, 3,000 on professional) is
  a resource entitlement attached to the product; it is never described as an API callable from
  elsewhere.

Related clauses that this use touches: 3.5.3 (using data without permission), 3.5.5 (probing or
testing the platform), 3.5.7 (gaining advantage through a bug), 6.5(4) (using the service in a way
Tencent has not authorised). Tencent Cloud's service agreement 5.7(3) covers unauthorised access and
interference.

The consequences are concrete: 4.4.1 and 7.2 allow Tencent to limit features, suspend the account
or terminate the service, and Tencent Cloud's agreement 5.8 allows the same plus freezing the
account.

**One detail worth weighing:** OrcaTerm's official OpenAPI exposes session and sign-in calls —
`DescribeInstancesFeatureStatus`, `GenerateAuthLoginUrl`, `GetUserInfo`, `StartSSHTerminalSession`,
`StartRDPTerminalSession`, `VerifyOAuthUser` — and **no AI question endpoint at all**. The allowance
is not built to be called from outside the product.

What is clearly allowed: asking OrcaTerm's assistant questions inside OrcaTerm's own web, desktop or
mini-program clients; and attaching **your own** API key through OrcaTerm's custom-model setting
(officially: "自定义 AI 模型不会消耗 AI 问答次数额度").

**So: if you use this plugin, the risk is yours.** This project does not claim Tencent permits it,
does not resell or share quota, and is not affiliated with Tencent. If your account matters to you,
use the custom-model path with your own key instead, or ask Tencent for written permission first.

### On the assistant's own tools

The assistant is attached to the user's servers, and it runs in RE_ACT mode. This plugin sends no
tools, no MCP servers and no approved tools, which is what keeps it to answering questions — but
that is the request being empty of tools, not proof the assistant can do nothing on its own side.
`hideToolMessage` is therefore left `false`, so that if anything does run, its trace stays in the
reply where you can see it.

When the assistant answers with its own tool action envelope (a `review` with a `tool` payload)
instead of an answer, the plugin retries once with a text-only instruction. If the retry still
answers with one, the turn ends as an error rather than sending the protocol object out as text. A
leading tool envelope followed by prose is dropped, leaving the prose answer. A `review` envelope
whose `system`/`ui` tool names one the request declared becomes that tool call instead.

## Sign-in

Two credentials can drive the assistant, and they are **not** equal in scope:

| Credential | Comes from | Lifetime | Authority |
| --- | --- | --- | --- |
| **WeChat OAuth access token** (recommended) | scanning a QR code | 2 hours, renewed automatically | OrcaTerm only |
| `uin` + `skey` | your Tencent Cloud **console session** | until you sign out of the console | your whole Tencent Cloud account |

The QR route is preferred: it is the same sign-in the OrcaTerm clients use, and the token it yields
cannot touch anything outside OrcaTerm. Either kind is accepted — the plugin tells them apart by the
key's shape.

### Scan a QR code (recommended)

```sh
magpie plugin login orcaterm     # choose the first entry
```

magpie opens a page with a WeChat QR code on it — by default
<http://127.0.0.1:4080/login>, or another port if 4080 is taken, in which case the URL it shows is
the real one. Scan it and the plugin carries on by itself; there is no URL to copy.

How the callback is captured: the page embeds WeChat's `qrconnect` widget through the official
`wxLogin.js` with `self_redirect: true`. After a scan, the return to
`orcaterm.com/oauth/wechat/bridge?code=…&state=…` happens inside the widget's **own inner iframe**,
so that page's `window.parent` is still our page and its `postMessage` arrives. Without
`self_redirect`, WeChat navigates the top window instead, which replaces the page and loses the
message — that is the one detail the whole flow hangs on.

Behind a remote deploy the page listens on the server's loopback and your browser cannot reach it:

```sh
ssh -L 4080:127.0.0.1:4080 <server>
```

`ORCATERM_CAPTURE_PORT`, `ORCATERM_CAPTURE_HOST` and `ORCATERM_CAPTURE_BASE` override the address.
`ORCATERM_CAPTURE_HOST` is what the socket binds to, and it defaults to the loopback; setting it to
`0.0.0.0` means anyone who can reach the machine can load the sign-in page, and the `state` it carries
is in that page's HTML — so only do that behind something that restricts who can connect. A wildcard
bind accepts the page from this machine's own interface addresses, so reaching it by LAN address
works; every other origin is refused.

The token is renewed before it expires through `OAuthRefreshToken`. magpie renews it when the
account is used (a request, a usage read) in the last 90 minutes of the token's two hours: OrcaTerm
drops the sign-in together with an expired token, after which renewal is `SESSION_EXPIRED` for good
and only a new scan helps (#675). An account nothing touches for the whole two hours still expires.

### Paste the cookie pair (fallback)

1. Sign in at <https://cloud.tencent.com> in a browser (the AI allowance follows the Tencent Cloud
   sign-in, not a separate OrcaTerm one).
2. Open DevTools → **Application** → **Cookies** → `https://cloud.tencent.com`.
3. Copy the values of **`uin`** and **`skey`**.
4. In magpie, run `magpie plugin login orcaterm` and pick the paste entry, as
   `uin=o1234567890; skey=AbCdEf…`.

Both halves are required. The AI endpoint reads the pair as one credential: with only `skey`, or
with `p_uin`/`p_skey` under those names, it answers `NEED_UIN_AND_SKEY` and never looks further.

## Models

Use only what OrcaTerm's own model picker offers. The ids are **namespaced** — `TokenHub/<model>`
and `Hunyuan3/<model>` — and that prefix is the whole difference: sent bare, `glm-5.3` answers
`LLM(glm-5.3) is not loaded`, while `TokenHub/glm-5.3` answers.

| id | label in the picker | reasoning |
| --- | --- | --- |
| `TokenHub/deepseek-v4-pro` | Deepseek-V4-Pro | ✓ |
| `TokenHub/deepseek-v4.1-flash` | DeepSeek-V4.1-Flash | |
| `TokenHub/glm-5.3` | GLM-5.3 | ✓ |
| `TokenHub/glm-5.3-flash` | GLM-5.3-Flash | |
| `TokenHub/glm-5.4` | GLM-5.4 | ✓ |
| `TokenHub/kimi-k3` | Kimi-K3 | |
| `TokenHub/kimi-k3.1-pro` | Kimi-K3.1-Pro | ✓ |
| `TokenHub/minimax-m4` | Minimax-M4 | ✓ |
| `Hunyuan3/hy4` | Hy4 | ✓ |
| `Hunyuan3/hy4-flash` | Hy4.1-flash | ✓ |

**Do not use the others.** A few more ids answer on the endpoint but **cannot be selected in
OrcaTerm's own model picker** — `glm-4.7-thinking`, `kimi-k2-thinking`, `kimi-k2.5`,
`kimi-k2.5-thinking`, `kimi-latest`, `hunyuan-turbos`, `qwen3`, `deepseek-reasoner`, as well as the
retired `deepseek-v4-flash` and `glm-5.2`. Calling them means going around the product's own
interface, which the service may treat as abnormal use, and **your account may be restricted for
it**. They are therefore **not offered in `provider.models`**; they resolve only so that a config
written against them keeps working. A new config should use the ten above.

Aliases work too (`deepseek`, `kimi`, `glm`, `hunyuan`), as do the picker labels themselves
(`Deepseek-V4-Pro`, `GLM-5.4`, `Hy4.1-flash`…), and the older ids (`deepseek-chat-latest`,
`glm-4.7`, `kimi-k2`, `hunyuan-t1`, `hy4-preview`) resolve to their current equivalents. The
retired `Hunyuan3/hy3` and `Hunyuan3/hy4-preview` resolve to `Hunyuan3/hy4`.

Context and output limits are estimates: the upstream publishes no window size per model.

## When the upstream refuses

OrcaTerm answers a refusal **inside the stream** — `data: [ERROR]: …` — with HTTP 200 still on the
status line. Taken at face value a used-up allowance would look like a normal reply, and magpie
would neither fail over to another account nor let this one rest. So the plugin reads the head of
the stream first (`peekAnswer`, as `packages/codearts` does) and answers with a real status.

A rate limit is the one refusal that arrives **outside** the stream as well: a burst is answered
`HTTP 200` with a plain JSON body, `{"code":429,"data":null,"message":"Rate limit exceeded:
chat-rpm"}`. That path is classified by the same table, so it is a 429 and not a 502 — and it also
puts this account's pacer into its cool-down.

| Upstream says | Status returned | What magpie does |
| --- | --- | --- |
| `quota`, `额度`, `次数已用完`, `余额不足` | **429** | fail over to the next account, rest this one |
| `rate limit`, `频繁`, `限流`, or the JSON body `{"code":429,…}` | **429** | same, and this account's pacer cools down |
| `NEED_UIN_AND_SKEY`, `VERIFY_SKEY_UIN_FAILED`, `VERIFY_LOGIN_FAILED`, `VERIFY_USER_FAILED` | **401** + `X-Magpie-Sign-In: expired` | mark the account, stop sending to it |
| anything else (model unavailable, internal error) | **502** | fail over |
| the connection dies mid-stream | the stream is errored, `statusCode` 499 (cancelled) or 502 | fail over |
| the connection dies without streaming | **499** / **502** | fail over |

A refusal that arrives after the answer has started is delivered as a stream error rather than as
text, so it still counts as a failure.

### Rate limit

Ten chats a minute per account. The budget is the account's, not the plugin's, so it paces itself:
a sliding window holds a request until there is room, a 429 puts **that account's** pacer into a
cool-down rather than every account's, and `maxConcurrency` is 1. `ORCATERM_CHAT_RPM` lowers the
budget to leave room for the desktop client; `ORCATERM_NO_PACE=1` turns pacing off.

## Requests

magpie's gateway turns whatever protocol the agent speaks into a Chat Completions body and hands it
to this plugin's `fetch`. That body becomes one assistant turn: a conversation id, a user id, the last
user message as `input.input`, and any system text as a prefix, since the assistant has no system
role.

The earlier turns are **not** sent as `historyMessages` — they go in as a plain transcript inside
`input.input`, and `historyMessages` is always empty. Two reasons, both measured: a history entry's
kind lives in `type` (`human`/`ai`), not `role`, and the wrong shape fails inside upstream's own
handler with `[type] is not a function`; and with the right shape the text comes back echoed into the
answer. A transcript is what the assistant reads reliably.

Every request goes up as a new upstream conversation. OrcaTerm keeps a conversation's turns by its
id, so an id used twice put upstream's copy of the earlier turns — the assistant's own output format
and its JSON envelopes — in front of a transcript that already had them, and two sessions that
shared an id read each other's (#564).

The upstream answers in SSE frames whose `content` is that frame's addition (and whose
`fullContent`, when present, is everything so far); those become OpenAI deltas, with reasoning kept in
`reasoning_content`.

If a reply starts like the assistant's JSON envelope, its text is held until the reply ends so a
JSON example followed by more explanation cannot be mistaken for metadata. Plain prose and
reasoning still stream normally. Leading whitespace and JSON fences are accepted, and so is an
envelope whose answer has bare line breaks or quotes, which isn't JSON. A reply that comes only as
thinking, and an earlier reply an agent sends back in the envelope's shape, are read for their
answer the same way.

Two consequences worth knowing:

- **Tools go over the prompt.** The assistant's request carries no tools of its own (it runs its own
  server-side, and the request leaves them empty), so an agent's tools are written into the prefix as
  instructions: each tool's name, description and arguments, and the shape to answer a call in,
  `{"tool_calls":[{"name":…,"arguments":{…}}]}`. Past calls go back into the transcript in that same
  shape, so the model copies the shape the plugin reads. The models are still declared with
  `tool_call: false` for OpenCode on its own; magpie's gateway sends the agent's tools either way.
- **No images.** `image_url` parts become an `[image]` note.

A call in the reply is read back as an OpenAI `tool_calls` entry, and the turn finishes with
`tool_calls`, streamed or not, and also when the reply came only as thinking. A call counts when it
stands on lines of its own: the JSON payload (bare or in a fence), or `name({…})` /
`functions.name({…})` for a tool the request declared, with or without a `[called tool]` line before
it — the shape this plugin used to write past calls in, which models kept copying. Before 0.1.10
nothing read it, so a Codex turn ended on `exec_command({"cmd":…,"yield_time_ms":30000})` as its
answer and the agent stopped. In a stream a line that may be a call is held until it closes and its
line ends, so none of it goes out as text. Among prose, a call must carry its tool's required
arguments, so an example the model explains is left as text; a string written as the arguments goes
into the tool's one property (`apply_patch`'s `input`). A call in a sentence or in backticks is
prose. With no tools, or `tool_choice: "none"`, nothing is read as a call.

When tools are declared, a DeepSeek DSML block (`<｜｜DSML｜｜ invoke name="…">`) or `<tool_call>` block
naming one of them is lifted out and returned as a normal tool call instead. A block naming no
declared tool is not an answer: the text stops where it begins, and the turn ends with an error frame
(the stream) or a 502 (a request that isn't streamed). Sending it on as prose is what the agent then
reads as its reply, and what the user sees as a turn that stops inside a tag.

What magpie can do with that error depends on when it arrives. Its gateway holds a stream for
another account only until the first content has gone out, so a reply that opens with the call fails
over, while one that streamed prose first reaches the agent as a mid-stream error and no failover
happens — and the same prompt tends to produce the same call on the next account too. A 502 is a
passing status there, so the same account is asked again before another is tried.

A call being shown rather than written — inside a code fence or in backticks — is prose, not a call,
and the reply goes on. The rule is trae's, so a client quoting a file, a log or a page about the
format is not answered with an error.

An `ask` is unwrapped the same way, to its `question` with the `options` under it one per line, and
in every shape it arrives in: a complete object, a hand-written one with a bare line break inside the
question, one the stream ended inside, and one appended after prose — where a `completion`'s envelope
is dropped as bookkeeping but an ask's is the part the user has to answer. Only an `ask` is read this
way; another action's `question` is a note, not an answer.

Token counts are not reported: the upstream returns none, and an estimate passed off as real usage
would make both cost and context accounting wrong. A caller that asks for `include_usage` gets the
answer without a usage block.

## Quota

`auth.usage` reads `DescribeUserBillingStatus` and reports the `ai_credits` row — the monthly AI
credit allowance shown in OrcaTerm's member center (1,000 credits a month on the basic edition,
3,000 on professional) — as `amount / limit` with its reset date. Responses without `ai_credits`
fall back to the legacy `hunyuan_ai` row. The other rows there (session sharing, secrets, space)
are not shown: they are unrelated resources, and session sharing's unlimited `-1` would read as an
exhausted account. `ai_credits` can return its start and end date equal, so the reset window is
taken from `hunyuan_ai` when it has a real span.

QR accounts use the same access token as the official client's `ot_session` cookie, sent only to
`https://orcaterm.com/cgi/api`. Console-cookie accounts use `api.orcaterm.cloud.tencent.com`.
Both sign-in methods can show the allowance; scanning does not require console credentials.

## Tests

```sh
bun test
```

179 tests over fifteen files. No test signs in and none talks to Tencent: the chat tests replace `fetch`, and the only sockets are the loopback listeners used by the callback tests.

| file | what it holds |
| --- | --- |
| `signin.test.mjs` | the cookie shapes, and what each refusal means for the account |
| `request.test.mjs` | the Chat Completions → assistant body translation |
| `stream.test.mjs` | the SSE → OpenAI chunk conversion |
| `chunks.test.mjs` | frames that look cumulative but aren't; a frame split across chunks; a reset mid-stream; cancelling reaching the upstream |
| `peek.test.mjs` | a refusal read from the head of the stream becoming 429/401/502, and a real answer surviving the peek |
| `usage.test.mjs` | which `usageStats` row is the AI allowance |
| `audit.test.mjs` | invalid callback bodies; envelope whitespace and examples; EOF error frames; JSON error codes; reader cleanup; read failures and cancellation |
| `identity.test.mjs` | stable identity across QR re-sign-ins with rotated tokens or changed nicknames; distinct users staying separate; token user ID fallback; refusing missing identity; renewal and account-scoped backfill preserving credentials and metadata |
| `leak.test.mjs` | #564: the reported envelope, hand-written envelopes that aren't JSON, an envelope sent as thinking or kept in the history, a new upstream conversation on every request, and nothing added to another provider's request |
| `renew.test.mjs` | #675: under magpie's renewal rule, an account used once an hour is renewed before its 2h token expires, and a fresh token is not renewed again |
| `textcall.test.mjs` | DSML, `<tool_call>` and the other written-out call blocks ending the turn with `text_tool_call`, and a shown one (fenced, backticked) staying prose |
| `dsml.test.mjs` | a DSML call naming a declared tool lifted out as a normal tool call, streamed and buffered, with prose kept; an undeclared name still refused |
| `jsoncall.test.mjs` | plugins#1114: `{"tool_calls":[…]}` written as the answer, with no tools to be a call to, ending the turn the same way |
| `refresh-token.test.mjs` | #675: renewal from the desktop client's refresh token |
| `toolcall.test.mjs` | aaron0x10's report: Codex's `exec_command({…"yield_time_ms":30000})` after prose, cut at every character; the JSON payload bare and fenced; the envelope; thinking; `apply_patch`'s string; the plugin's own `fetch` streamed and not; prose that only looks like a call; the transcript's tool instructions and past calls |
| `review.test.mjs` | the cases the reviews turned up: a reply containing `{"action": …}` is not truncated (including one character at a time, and one that ends mid-envelope); the JSON 429 is a 429; pacers are per account; only ten models are listed; a chat makes exactly one request and it is not `/conversation`; and `/cb` refuses a foreign `Origin`, a rebinding page, and a `state` it did not issue |

`chunks.test.mjs`'s cancel case fails if `releaseUpstream()` is removed, so the leak stays fixed.

## 中文

在 OpenCode 和 magpie 里使用**腾讯云遨驰终端（OrcaTerm）** AI 助手的模型：DeepSeek、混元、
GLM、Kimi。provider id：`orcaterm`。

> **非官方插件**：与腾讯、腾讯云及 OrcaTerm（遨驰终端）没有任何关联，也未获其授权或认可。
> 插件调用的是 OrcaTerm 网页端使用的非公开接口，并以与官方客户端相同的方式标识自己，
> 这可能不符合腾讯云的服务条款，接口也可能随时变更。使用风险（包括账号受限）由使用者自行承担。

- **登录**：首选**微信扫码**（`magpie plugin login orcaterm` 第一项），拿到的是 OrcaTerm 自己的
  OAuth accessToken —— 两小时有效、只能用于 OrcaTerm。到期前 90 分钟内账号被用到（请求、读用量）时
  magpie 会自动续期；令牌一旦过期，OrcaTerm 会连同登录会话一起作废，续期只会返回 `SESSION_EXPIRED`，
  只能重新扫码（#675）。两小时内完全没被用到的账号仍会过期。备选是粘贴 `uin` + `skey`：
  这两个是**腾讯云控制台的完整会话 cookie**，不是 OrcaTerm 专用令牌 —— 拿到它们就能在腾讯云范围内
  以你的身份操作，包括你的服务器和账单。**不要用持有生产资源的账号**，想试就用一个名下没有东西的独立账号。
- **条款**：OrcaTerm 用户协议 2.3 保留所有未明示授权的权利，2.1 把服务限定为 OrcaTerm 本身；
  内置 AI 额度是绑在产品上的资源权益，从未被授权为可外部调用的接口。相关条款还有 3.5.3、
  3.5.5、3.5.7、6.5(4) 与腾讯云服务协议 5.7(3)，后果见 4.4.1、7.2 与 5.8（可限功能、封号、终止服务）。
  一个细节：官方 OpenAPI 有会话与登录接口，**唯独没有任何 AI 问答接口**。
- **模型**：只用 OrcaTerm 模型选择器里能选到的那九个 —— `TokenHub/deepseek-v4-pro`、
  `TokenHub/deepseek-v4-flash`、`TokenHub/deepseek-v4.1-flash`、`TokenHub/glm-5.3`、
  `TokenHub/glm-5.3-flash`、`TokenHub/glm-5.2`、`TokenHub/kimi-k3`、`Hunyuan3/hy3`、
  `Hunyuan3/hy4-preview`。**id 必须带命名空间前缀**，否则上游答 `LLM(x) is not loaded`。
  **其余 id 不要用**（如 `qwen3`、`deepseek-reasoner`、`kimi-latest`、`hunyuan-turbos`、
  `glm-4.7-thinking` 等）：它们在选择器里选不到，属于绕过界面调用，**有封号风险**。
- **会连到哪些主机，以及发送什么**：`lightai.cloud.tencent.com`（每次对话：凭据和消息文本）、
  `api.orcaterm.cloud.tencent.com`（仅控制台 cookie 账号读额度：凭据）、
  `orcaterm.com`（扫码登录、令牌续期及扫码账号读额度：OAuth 凭据与 OAuth `code`；
  其中额度查询将 token 作为 `ot_session` cookie 发送到硬编码的 `https://orcaterm.com/cgi/api`，拒绝重定向）。
  另有 `res.wx.qq.com`（提供微信的 `wxLogin.js`，不发送登录凭据）与 `open.weixin.qq.com`
  （二维码 iframe，只接收 OrcaTerm 签发的 `appid`、`redirect_uri` 和 `state`，不发送登录凭据）；
  这两个只在扫码登录时加载，cookie 登录不会碰。除此之外不发往任何地方。
- **额度**：`magpie quota` 显示每月问答次数（基础版 1000 次）与重置日期。微信扫码账号通过
  `orcaterm.com` 的产品接口读取额度，使用已有 OAuth token 的 `ot_session` cookie，无需控制台凭据；
  控制台 cookie 账号继续通过 `api.orcaterm.cloud.tencent.com` 查询。
- **失败会如实报错**：上游把失败写在 SSE 里（`data: [ERROR]: …`），HTTP 状态仍是 200。
  插件会先读流头，把配额用完/限流回成 429、登录失效回成 401 并标记账号，这样 magpie 才会换账号
  或让账号歇着，而不是把失败当成一次正常回答。限流还有一条**不走 SSE** 的路径：HTTP 200 +
  `{"code":429,…}` 的 JSON，同样回成 429，并让该账号的限流器进入冷却。
- **多轮上下文**：之前的轮次以 transcript 形式写进 `input.input`，`historyMessages` 恒为空；
  每个请求在上游都是一个新会话，不复用会话 id —— 复用时上游会把它自己存的旧轮次（助手的输出格式和
  JSON 信封）再加一遍，两个会话共用一个 id 时还会读到对方的（#564）。
- **回复信封**：上游回复是助手自己的 JSON 信封（`{"action":"completion","taskCompletion":"…"}`），
  插件只把 `taskCompletion` 交出去；信封里有未转义的换行或引号、只出现在思考里、或被 agent 当作历史
  回复再发回来时，也一样只取答案。
- **工具走提示词、不支持图片**：agent 的工具写进提示词，模型按 `{"tool_calls":[…]}` 或 `name({…})` 单独成行写出的调用会还给 agent 作为 `tool_calls`；图片只留一个 `[image]` 说明。

## License

MIT. See this package's [LICENSE](./LICENSE), included in the published package.
