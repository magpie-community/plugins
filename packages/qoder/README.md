# @magpie-community/opencode-qoder-auth

Your [Qoder](https://qoder.com) subscription in OpenCode and
[magpie](https://usemagpie.ai). The package serves Qoder's two sites, whose
accounts exist only on their own:

| Provider id | Site | Accounts | Plugin export |
|---|---|---|---|
| `qoder` | qoder.com (international) | Personal and [Enterprise](#qodercom-enterprise) accounts, with Google, GitHub or email | `QoderAuthPlugin` |
| `qoder-cn` | qoder.cn ([Qoder CN](#qoder-cn)) | Alibaba Cloud or phone number | `QoderCNAuthPlugin` |
| `qoder-team` | qoder.com.cn ([Qoder Teams](#qoder-teams)) | a Teams member: phone, email or the organization's SSO | `QoderTeamAuthPlugin` |
| `qwenwork` | gateway.qwenwork.cn ([QwenWork](#qwenwork-千问办公)) | phone number or email | `QwenWorkAuthPlugin` |
| `qwenwork-intl` | qwenwork.ai ([QwenWork Intl](#qwenwork-intl)) | phone number, email or SSO, through the desktop app's device sign-in | `QwenWorkIntlAuthPlugin` |
| `qwenwork-enterprise` | the enterprise's own domain ([QwenWork](#qwenwork-千问办公)) | email OTP or enterprise SSO | `QwenWorkEnterpriseAuthPlugin` |

What follows is about `qoder`. Qoder CN works the same way on its own
hosts; [its section](#qoder-cn) says what differs.

## Sign-in

**Sign in with Qoder** is the sign-in Qoder's desktop client uses:

1. A PKCE device flow opens qoder.com's account page.
2. openapi.qoder.sh is polled every 2 s until you authorize, for at most
   15 minutes.
3. The device token is traded for a job token, and the account's email and
   name are read.

The page is asked for no `redirect_uri`, as Qoder's CLI asks for none, so
the sign-in ends in the browser tab even when Qoder.app is installed
(before 0.2.25 it sent the desktop app's `qoder-app://`, which handed the
page to Qoder.app).

**Sign in with Qoder PAT** (and **Sign in with Qoder CN PAT**) skips the
device flow: a Personal Access Token from `<site>/account/integrations` is
posted to `/api/v1/jobToken/exchange` (`personal_token`), which answers a
job token, its refresh token and its expiry. The PAT is kept on the
credential, so a lapsed job refresh is exchanged again instead of asking
for the sign-in; PATs last up to a year. The job token signs the model list
and chat calls with the same COSY envelope either sign-in's does.

On Qoder CN this is the plugin's own reading of the protocol rather than
the CLI's path: qoder.cn's CLI signs requests with its device token and
never asks for a job token. Verified against a live qoder.cn account — the
exchange answers 200 with a `jt-` token, the signed model list answers 200
with that account's own models, and a chat completion returns its text.

A PAT account keeps the name its browser sign-in takes (`email || uid`): magpie
replaces an account on a new sign-in when both the accountId and the uid
match, so a renewed PAT sign-in names the same account rather than adding a
row beside the lapsed one.

A PAT account has no device token, so its usage read, campaigns pages and
daily check-in go out on the job token instead. The check-in works on it: a
live PAT account answered 200 to the campaigns list and `CLAIMED` to a claim,
so it earns the daily credits the browser sign-in does. That path has no
second token to rotate, so a refused call is the answer rather than a retry.

What is kept: the job token, its refresh token and expiry, the uid, the
device token and a machine id made for this sign-in. OpenCode keeps them in
`auth.json`; magpie keeps them in `plugin-auth.json`.

Refreshing:
- Qoder spends a refresh token once, so the plugin never sends one twice.
- magpie renews the job token 10 minutes before it runs out, through the
  plugin's `auth.refresh`, once for the account and before its requests,
  models and usage need it; magpie saves the new pair. OpenCode doesn't
  call that hook: there the job token is refreshed 5 minutes before it runs
  out, before a request, and the new pair is saved straight away.
- Only one refresh runs at a time per account. A request that reads the
  sign-in before magpie saved a renewal uses the renewed pair, and a renewal
  handed a pair a request already spent gives what that request got.
- A job token's end is what Qoder says: `expire_time` or `expires_at` (a
  date, or an epoch in seconds or milliseconds), then `expires_in`
  (milliseconds), then a day.
- A chat Qoder answers 401 or 403 with no other code ("Login expired") is
  sent again once: with the pair saved since, when another request, magpie
  or another process renewed it meanwhile, else after one refresh, under the
  same lock. A token renewed less than 5 minutes ago and refused again isn't
  renewed again; the refusal is the answer.
- A subscription model the account's listing has off or leaves out is
  asked for the same way: the job token is renewed once (or the pair saved
  since is used) and the list read again, before the request is answered
  `unknown or disabled model`. On a job token Qoder no longer honours in
  full, the listing can have only the free models on (#484). The same
  5-minute rule holds. On a listing with organization models, only a
  subscription model explicitly listed off triggers this check. A free-only
  view on qoder.com can hide the whole organization catalog, so a first
  chat with a saved key checks that view once, just as the model list does.
- The account's model list (what magpie and its agents see) is read the
  same way (since 0.2.52): a listing with every model that costs credits
  off and the free ones on, which is what Qoder CN answers a caller it
  doesn't take for the account, renews the job token once and is read
  again. A renewed token that still lists only the free models isn't
  renewed again for the list.
- The device token, which reads usage, has no end on record: it is rotated
  when Qoder refuses it. On a [Qoder CN](#qoder-cn) device-token account it
  is the chat token too, and is renewed as above.
- When Qoder refuses a refresh (401 or 403), the account needs signing in
  again. Any other failure is tried again later.

## Requests

Qoder serves its models on the API its client talks to:
`api3.qoder.sh/algo/api/v2/service/pro/sse/agent_chat_generation`. The
plugin's `fetch` takes the chat completion OpenCode sends and does the rest
itself.

**Writing the request**

- It writes the chat completion as Qoder's request:
  - Qoder's own system line comes before yours.
  - Claude Code's identity line, `You are Claude Code, Anthropic's official
    CLI for Claude.`, goes as the Claude Agent SDK's, `You are a Claude
    agent, built on Anthropic's Claude Agent SDK.` (since 0.2.72): Qoder
    answers a prompt with that line with 400 `Cannot find model`, whatever
    the model. The rest of the prompt and your messages go as written.
  - A harness's opener, such as DeepSeek Harness's `You are an AI agent
    powered by DeepSeek Harness.`, goes with a comma before `powered by`
    (since 0.2.73, #1517): Qoder CN puts a request whose system prompt
    holds that line, as written, in a queue that never moves.
  - Another agent's name before a comma, such as ZCode's `You are ZCode, an
    interactive agent` or Codex's `You are Codex, based on GPT-5.`, goes as
    two sentences, `You are ZCode. You are an interactive agent` (since
    0.2.79, #1667): Qoder CN parks a request with the name and comma as
    written in the same queue. Qoder's own names stay as they are.
  - Kimi Code's identity line, `You are Kimi Code, an interactive general AI
    agent running on a user's computer.`, goes as `You are a coding agent, ...`
    (since 0.2.81): Qoder CN puts a request whose system prompt opens with
    that line in the same 10605 / p2 / `RESOURCE_LIMIT` queue. The rest of the
    prompt and your messages go as written.
  - Messages become text and image blocks.
  - Tool calls and results become OpenAI tool turns. Images a tool returned
    follow in a user turn.
  - A result whose id the client lost answers its turn's call in order
    (since 0.2.22, #277): Qoder refuses a whole request with a result that
    answers no call before it. A result with no call left to answer goes
    as text in the user's turn.
  - Your tools become Qoder's native function tools. A model that
    refuses a tool's schema for a `$ref` in it (Qoder CN's
    `oa_qwen-plus-main`: "Execution failed: illegal ref") is asked again,
    and is sent later requests that way from the start (#2887). A property
    that is itself named `$ref`, as in SigNoz's dashboard tools, is what
    that model refuses: the key is said in its object's description
    instead, so the model can still write it (since 0.2.114). If it refuses
    again, what each `$ref` names is put in its place (since 0.2.113); one
    that names nothing in the schema, or a definition it is itself inside
    of, is left out. Every other model gets the schema as your client
    wrote it.
  - A structured output (`response_format`, which magpie also makes of
    Responses' `text.format` and Anthropic's `output_config.format`)
    reaches the model (since 0.2.86, #1854). Qoder's request has no field
    for it; its own CLI asks for a schema with a `StructuredOutput` tool the
    model must call once, and so does the plugin: a `json_schema` of an
    object, on a request with no tools of its own, goes as that one tool,
    required, and its call's arguments come back as the answer's
    `content`, finished `stop`, streamed or not. Text the model writes
    beside the call is dropped; with no call, its text is the answer. With
    tools of your own, a schema that isn't an object's, or `json_object`,
    the format is said at the end of the system prompt ("Respond with a
    single JSON value and nothing else, matching this JSON schema: …").
  - A call the client sent without an id gets one made from its turn, its
    place and its arguments, so it goes out the same on every request.
- It marks the prompt for Qoder's cache as Qoder's own client does (since
  0.2.26, #290): the last block of the last user turn carries
  `cache_control: ephemeral` (nothing is marked when the last turn is a
  tool's result), user turns carry their blocks as `contents` too, and each
  request names its conversation in `session_id`. That id is a hash of
  the session the agent names (since 0.2.31, #330: DSH's
  `x-deepseek-harness-session-id` and the other agents' own session
  headers, which magpie hands the plugin's `chat.headers` hook, and
  OpenCode's session), else of Codex's thread (`prompt_cache_key`) when
  magpie sends one, else of the conversation's start, so every turn of one
  conversation names the same session; the key itself never goes out.
  Each request has its own `request_id` and `chat_record_id`.
- Every call that answers one user prompt goes out as one task, as Qoder's
  own client sends it (since 0.2.31, #330): one `request_set_id`, which is
  also `business.id`, and one `business.begin_at` for every call of the
  tool loop, `business.stage` "start" until a call is answered and
  "processing" after. A new user prompt in the session is a new task. The
  plugin keeps at most 512 tasks, each for 2 hours after its last call.
  Before 0.2.31 each call was a task of its own.
  - The model's own configuration from Qoder's list goes with it.
- It picks the reasoning effort from the model's own levels:
  - The nearest level to the one asked, the higher one on a tie.
  - The model's default when none is asked, unless the request's
    `max_tokens` is 1024 or less: that is asked as "none" (since 0.2.55,
    plugins#643), since thinking would spend so small a budget on
    reasoning alone.
  - The lowest level for "none", when the model can't turn thinking off.
- It picks the context window (`context_length`) from the model's own
  windows (Qoder's Context setting: 200K, 400K, 1M): the default while the
  request fits it, else the smallest that holds it, else the largest. A
  larger window may cost more, so it is asked for only when needed.
- It encodes the body with the client's codec and signs the call with the
  client's COSY envelope. The envelope carries:
  - the account, AES-encrypted, with the key wrapped by Qoder's RSA key;
  - an MD5 signature;
  - the machine id and the client's headers.
  - `Cosy-Version`: the worker runtime version that Qoder's desktop app
    ships (1.1.107-hotfix.5 in app 0.6.8, since 0.2.100, #2186; before
    that 1.1.102-hotfix.6 in app 0.6.6, from 0.2.93, #2186,
    1.1.96-hotfix.8 in app 0.5.20, from 0.2.75, #1560, and 1.1.69 in
    app 0.4.8, from 0.2.23, #281), because
    `Cosy-ClientType` says the desktop app.

**Reading the reply**

- Qoder's SSE comes back as a chat completion, streamed or not, with
  reasoning and usage.
- The credits Qoder charged the request (its usage's `credits`, after any
  discount) go to magpie as `usage.credit`, which the Usage page shows on
  the request's row (since 0.2.97). A usage that names none says none.
- Tool calls Qoder writes as XML or JSON in its text become tool calls.
  Tool calls it sends the OpenAI way keep Qoder's id.
- Two calls sent the OpenAI way at one index, each with its own id, are
  two calls (since 0.2.65, #930). A piece with no id, or the open call's
  id, is more of the open call.
- A call sent the OpenAI way that never gets its function name is never
  sent on, and its arguments go nowhere (since 0.2.51, #579). If nothing
  of the answer came before it, the request is sent once more; a second
  such reply is a 502 that magpie can retry or fail over. If the answer
  had begun (text, reasoning or a named call), the unnamed call is dropped
  and the answer ends as it would have without it (`tool_calls` beside a
  named call, `stop` otherwise), with a warning in magpie's log.
- A call written in the text that can't be read, or that the stream ends
  inside, is never sent on as the answer (since 0.2.16, #132): the turn
  ends as an error, a 502 or the stream's error frame with no finish, so
  the agent or magpie can try again. A call whose JSON is whole when the
  stream ends without its close is still the call; a tag in code or prose
  stays text.
- A call written in Anthropic's or Qwen's tags with no `<tool_call>`
  around it (since 0.2.36, #323), `<function_calls>` around one or more
  `<invoke name="…"><parameter name="k">v</parameter></invoke>`, or
  `<function=name><parameter=k>v</parameter></function>`, is a call too,
  but only for a tool the request declared; for any other, or in
  backticks or a code fence, it stays text. A parameter's value is JSON
  unless the tool's schema says string, in these and in `<tool_call>`.

**Errors**

| What Qoder says | What the request returns |
|---|---|
| A refused sign-in (no code, or code 105) | 401 |
| The qoder.com account or organization changed during a retry | 409; refresh the model list and select a model for the current account |
| A quota (codes 110, 112–119, 122) | 429 |
| An upstream model quota (Qoder 101400 with `upstream_code: insufficient_quota`) | 429 with the upstream message and `insufficient_quota`; the sign-in is kept |
| A used-up allowance in words with a 401 or 403 ("Daily allowance exhausted…", since 0.2.95, #2332) | 429 with Qoder's words; the sign-in kept and not renewed |
| A model's free use for the day spent, Qoder offering to go on with Credits (codes 145, 146; since 0.2.96, #2332) | 429 with Qoder's words. With the provider's **Continue with Credits** switch on (off unless you turn it on), the request is sent once more with `Cosy-Paid-Confirmed: true`, as Qoder's Continue does, and that request can spend Credits; asked again, 429. Qoder and Qoder CN |
| A model the account's listing has off while its usage says no credits are left (since 0.2.64, #880) | 429 usage limit reached, with the credits used and the model; a model off with credits left, or whose usage can't be read, stays 400 `unknown or disabled model`, and an id Qoder never served is that 400 at once |
| Busy or queued for the model (code 10605) | Since 0.2.28 the request waits in Qoder's queue as Qoder's client does (below), then is sent again; since 0.2.62 a streamed request is answered 200 at once and kept alive with SSE comments for up to an hour (since 0.2.71, 5 minutes when the queue hasn't moved with nothing ahead), its outcome in the stream; past the wait, 503 with `Retry-After` from Qoder's `retryAfterSeconds` (30s when it gives none). Since 0.2.40, when magpie has another candidate after this request (`x-magpie-fallback: 1`), the 503 comes at once, saying the queue and how many are ahead, and magpie asks the next. The sign-in is untouched |
| Qoder's content safety check refusing the conversation (an HTTP 406 such as "Session blocked, Please clear context try again", or code 406) | Since 0.2.82, 400 with error type `content_filter` and code 406, Qoder's words first: magpie reads it as a refusal of the content, asks the next candidate as its refusal setting allows, and rests no account. The plugin asks Qoder once, and the sign-in is untouched |
| A refusal of the request itself (codes 416, 430, 80411, 80412, 100400–100403) | 400, with Qoder's words |
| "Error in upstream response", the model's own vendor behind Qoder failing, which Qoder sends as a 400 (since 0.2.24) | 502, so magpie asks again or another account; the sign-in is untouched |
| The model's "maximum context length is N tokens" refusal, on its own or behind "Error in upstream response" (since 0.2.115, #3034) | 400 with the vendor's counts kept, so the client can compact instead of asking the same request again; any other "Error in upstream response" stays the 502 above |
| "Range of max_tokens should be [1, N]" behind "Error in upstream response" (since 0.2.63) | Asked again once with max_tokens N, which later requests for that model are sent from the start; refused again, 400 with Qoder's words, the sign-in untouched. QoDuck (`lmodel`) is never sent more than 131072, and a model whose listing entry names `max_output_tokens` never more than that; a smaller max_tokens goes as asked |
| A failure before the answer starts | Qoder's status |
| A failure after the answer has started | The stream ends with an error |

## Models

### Qoder.com Enterprise

Since 0.2.104, **Qoder** (`qoder`) lists both personal and Enterprise
models. Run `magpie provider refresh qoder` with your existing sign-in,
then select the organization's model. A saved personal ID such as `dfmodel`
can differ from the organization's key even when both entries are called
DeepSeek-Flash.

The plugin appends the enabled `organization` entries in `byok_enterprise`
to `app` and `chat`, which can both be empty. A key already in either scene
keeps that scene's settings. Each request uses the selected key, source and
format, plus `enterprise_model_id` when the entry supplies it. On an
organization's sign-in an empty list clears old picks from the catalog; a
personal sign-in with nothing on (a Free account whose credits are spent)
lists the plugin's declared models, named, as before 0.2.104 (since
0.2.108, #2704). A failed read keeps the last list for that sign-in when
available.

Device and PAT sign-ins keep the organization ID and name from user info
to separate cached catalogs. Existing sign-ins pick them up at the next
regular token renewal. If a chat renewal finds a different organization,
refresh the list and select a model again. The account ID stays the same.

Run `magpie quota refresh qoder` to see **Shared credits**. The Enterprise
usage page returns a link, so the plugin reads `/api/v2/quota/usage` with
the same sign-in. `orgResourcePackage` gives the shared allowance even when
`userQuota` is zero. If the extra read fails, the card still shows the
Enterprise plan.

magpie counts organization models against this allowance even when Qoder
marks them `is_free`. On a mixed account, [free personal models](#free-models-when-the-credits-run-out)
can still run after the credits are spent.

magpie shows the organization's reference rate beside each model. The
plugin prefers `price_factor` or `priceFactor`, then an active discount,
then the badge in the description (`【0.4X】` or `[0.4X]`). These rates
refresh with the model list. The Usage page shows the actual credits Qoder
reports for each request.

### Model names and capabilities

Chat responses report the display name from the same model-list entry
used to build the request, in both JSON completions and every SSE chunk
(including usage). A blank name or a name equal to the slot key falls
back to the requested model ID. This shared behavior applies to Qoder,
Qoder CN, QwenWork and QwenWork Enterprise, including tier labels.

Reporting the name does not fetch the model list again. The existing
cache and model-list refresh behavior remain in place: a model missing
from the cache still forces a refresh, and normal list refreshes update
the configuration and name together. Model-list keys, API IDs,
`X-Model-Key` and `model_config` are unchanged; slots with the same display
name remain independently selectable. The name describes the catalog
entry used for the request, not an attestation of the backend that
executed it.

A request's `model_config` is built as Qoder's own client builds it
(Qoder CN's CLI 1.1.81, desktop 0.4.3), not sent as the listing entry
(since 0.2.54): `key`, `display_name`, an empty `model`, `format`,
`is_vl`, `is_reasoning` (off when thinking is turned off), empty
`api_key` and `url`, `source` and `max_input_tokens`. The entry's
`minimal_version`, `strategies`, prices and `thinking_config` are not
sent. While the whole entry was sent, Qoder CN billed DeepSeek-Flash
(`dfmodel`, whose entry has a `minimal_version`) as Auto at Auto's rate
(plugins#638); that the entry was the cause has not been confirmed on a
Qoder CN account. A model whose entry has no key of its own, or whose key is
`auto`, is refused with a 400 and nothing is sent, never served as Auto.

The `provider.models` hook reads the account's own list, as Qoder's client
asks for it (`/algo/api/v2/model/list`). It keeps the enabled models of the
listing's `app` scene, the list Qoder's app shows and the one a request
names (`session_type: "app"`), and adds any model only the `chat` scene
still lists after the model it follows there, so a model picked before
stays served (since 0.2.13, #97: the app listed Fast, 0.8×, where chat
lists Performance, 1.1×). It leaves out "auto" and "default", which route
inside Qoder. It takes
each model's reasoning levels from its `thinking_config`, and its context
from its `context_config`: the largest window it offers (Qoder's docs
give Qwen3.8-Flash 200K, 400K and 1M), not `max_input_tokens` (180K
there), which is only what a request naming no window gets. On qoder.com,
a model listed with no windows declares the upstream's measured input
wall (table below) instead of `max_input_tokens`, so magpie's gateway
doesn't drop it from routing long before the real wall; the request still
sends `max_input_tokens` as `context_length`, since asking for a larger
context may change the rate. Other sites, including Qoder CN, keep
`max_input_tokens`.

The `config` hook declares the list as it was on 2026-09-30, with the
app's Fast from 2026-10-12 and `qmodel_latest` named Qwen4-Max (its GA,
2026-11-21):

- Ultimate, Fast, Performance, Efficient
- Sonus, Cantus
- Qwen3.8-Max, Qwen3.8-Flash, Qwen4-Max, Qwen3.7-Plus
- Kimi-K3, Kimi-K2.8-Preview
- GLM-5.3, GLM-5.3-Flash
- DeepSeek-V4-Pro, DeepSeek-Flash
- MiniMax-M3

Since 0.2.124, qoder.com models whose listing names no window declare the
upstream's measured input wall rather than `max_input_tokens` (the window
a request naming none gets, 180K/200K there). Measured 2027-01-02 by
pushing unique-hanzi prompts through a signed-in international account
until Qoder refused; the upstream self-reports the exact number on refusal:

| Declared model | context | Measured |
|---|---|---|
| efficient, qmodel_38max, qfmodel | 983,616 | Alibaba publishes 983,616 as Qwen3.8's thinking-mode input cap; Qoder answered `Range of input length should be [1, 983616]` |
| kmodel_latest, kmodel | 1,048,576 | a request of 993,840 passed; 1,048,579 refused as `exceeded model token limit: 1048576`; Moonshot publishes 1,048,576 for the K3 series |
| gmodel, gfmodel | 1,048,576 | answered 200 at 1,041,808 tokens; past 1,048,576 (~1,069K) refused as `Prompt exceeds max length`, naming no number — the refusal brackets the same 2^20 wall |
| mmodel | 1,048,576 | answered 200 at 1,048,306 tokens, 270 short of 2^20; ~1,069K refused as `context window exceeds limit (2013)`, naming no number |
| dmodel, dfmodel | 1,048,576 | DeepSeek-V4-Pro refused 1,050,287 as `maximum context length is 1048576 tokens` |

smodel, cmodel and qmodel were never measured (the account's listing
turned every request for them away), so they keep `max_input_tokens`.
Ultimate, Fast, Performance, Qwen4-Max keep 1,000,000. A live listing
naming `context_config` windows still wins over this table (the largest
window it offers is taken), and `context_length` is still sent as
`max_input_tokens` so declaring the wall never asks for a larger,
possibly dearer context. Qoder CN is untouched: its `efficient` comes
from the static catalog above, which keeps 200,000.

Every model speaks chat completions (`@ai-sdk/openai-compatible`).

Every model a site ships also says, either way, whether it takes images:
`attachment` and `modalities.input` are set on every `config` entry, image
or no image. A kind left out is not "text only" to magpie but "the vendor
didn't say", and magpie then falls back to models.dev's vote by bare model
ID — where a same-named model of another vendor may take images, so this
one gets sent them. QwenWork's three models and Qoder CN's Lite shipped no
image key; since 0.2.47 they say text alone.

## Qoder CN

`qoder-cn` is for accounts on [qoder.cn](https://qoder.cn), the China site.
Those accounts sign in with Alibaba Cloud or a phone number and can't sign
in through `qoder`. Qoder CN speaks the same protocol as qoder.com:

- the same device flow, poll, job token and refresh paths;
- the same COSY envelope and body codec;
- the same model list, chat and usage paths.

Only the hosts and the sign-in's client id differ. The plugin uses the ones
Qoder CN's own CLI builds in for its `cn` build (`@qodercn-ai/qoderclicn`
1.1.65):

| | `qoder` | `qoder-cn` |
|---|---|---|
| Sign-in page | qoder.com | qoder.cn |
| Accounts: poll, tokens, user info, usage | openapi.qoder.sh | openapi.qoder.com.cn |
| Models and chat | api3.qoder.sh | gateway.qoder.com.cn |
| Device-flow client id | Qoder's desktop client's | Qoder CN's CLI's (production) |
| `redirect_uri` on the sign-in page | none, as Qoder's CLI sends (since 0.2.25) | none, as the CLI sends |

Qoder CN's CLI chats with the device token itself and never makes a job
token. The plugin asks qoder.cn for a job token first, as it does on
qoder.com. If qoder.cn refuses it (a 4xx), the account works the way the
CLI does:

- the device token signs the model calls;
- it is renewed with `/api/v1/deviceToken/refresh`, the chat and account
  tokens being one pair;
- a refused renewal (401 or 403) means signing in again.

Until you sign in, the `config` hook declares the tiers Qoder CN's CLI names
(Ultimate, Performance, Efficient, Lite). Once you are signed in, the
account's own list from gateway.qoder.com.cn replaces them.

Neither magpie's built-in Qoder CN nor this plugin has been checked against
every kind of qoder.cn account. If a sign-in or a chat fails, please open
an issue with the error.

### Enterprise VPC

A Qoder CN enterprise on its own VPC instance signs in with **Sign in with
Qoder CN Enterprise (VPC)** (since 0.2.8). It asks for the instance: its
name (`acme`) or one of its addresses (`acme.vpc.qoder.com.cn`,
`https://acme.vpc.qoder.com.cn`). Only https and hosts under
`vpc.qoder.com.cn` are taken.

The account then uses the instance's own hosts, as Qoder CN's CLI
(`@qodercn-ai/qoderclicn` 1.1.64) does once a VPC instance is set. The
paths, client id and protocol are the public ones:

| | Public Qoder CN | VPC instance `acme` |
|---|---|---|
| Sign-in page | qoder.cn | acme.vpc.qoder.com.cn |
| Accounts: poll, tokens, user info, usage | openapi.qoder.com.cn | acme-openapi.vpc.qoder.com.cn |
| Models and chat | gateway.qoder.com.cn | acme-gateway.vpc.qoder.com.cn |

- The instance is kept with the account, so its refreshes, models, usage
  and check-in go to the instance too. An account kept with an instance
  that isn't one is asked to sign in again; it is never sent to the public
  hosts.
- The account is named `<email> (<instance>)`, so it is listed apart from
  the same person's public account.
- An enterprise's usage shows as the Enterprise plan.
- **Sign in with Qoder CN** is unchanged and still the first way. An
  account signed in without an instance works as before.

The hosts and reply shapes come from a real VPC account's report
(yetone/magpie#312). This plugin has not been tried with a VPC account.

### Enterprise dedicated domain (企业版专属域)

An enterprise whose Qoder IDE signs in through 「企业版专属域登录」 with a
domain of its own (any https host, such as `your-corp.rdc.aliyuncs.com`)
signs in with **Sign in with Qoder CN Enterprise dedicated domain
(企业版专属域)** (since 0.2.53). It asks for the domain as it is set in
Qoder IDE's settings: a host or an https address (a path is dropped).

It follows Qoder IDE 1.38.0's own rules for that setting:

- It first asks `GET <domain>/algo/api/v1/version`. A 404 means a legacy
  Lingma 1.0 (通义灵码) dedicated domain (see below). Any other answer means
  Qoder CN 2.0. A domain that doesn't answer is refused.
- A Qoder CN 2.0 domain uses the VPC protocol on hosts named the IDE's way:
  `-openapi` or `-gateway` after the host's first label. An IP or a host
  with no dot keeps its own origin. The sign-in uses the IDE's client id and
  no `redirect_uri`.

| | Dedicated domain `your-corp.rdc.aliyuncs.com` |
|---|---|
| Sign-in page | your-corp.rdc.aliyuncs.com/device/selectAccounts |
| Accounts: poll, tokens, user info, usage | your-corp-openapi.rdc.aliyuncs.com |
| Models and chat | your-corp-gateway.rdc.aliyuncs.com |

- Models and chat use the gateway host when it answers at sign-in.
  Otherwise they use the domain itself, which answered the probe on the
  same `/algo` path. The IDE's language server makes this choice, and its
  rule wasn't read, so this part is inferred.
- The domain is kept with the account, which is named
  `<email> (<domain>)`. An account whose kept domain isn't one is asked to
  sign in again; it is never sent to the public hosts.

The rules come from Qoder IDE's code. This plugin has not been tried with a
dedicated account.

#### Lingma 1.0 dedicated domains (since 0.2.56)

A Lingma 1.0 domain has no device flow and takes no console PAT. Qoder CN
IDE signs in to it through its own language server. So the plugin uses the
account Qoder CN IDE is already signed in to on this computer:

1. Sign in to the dedicated domain once in Qoder CN IDE (Settings →
   「企业版专属域登录」).
2. In magpie, choose **Sign in with Qoder CN Enterprise dedicated domain
   (企业版专属域)** and enter the same domain.

The plugin reads the IDE worker's cache, in its `SharedClientCache` folder:

| System | Folder |
|---|---|
| macOS | `~/Library/Application Support/QoderCN/SharedClientCache` |
| Windows | `%APPDATA%\QoderCN\SharedClientCache` |
| Linux | `$XDG_CONFIG_HOME/QoderCN/SharedClientCache` (`~/.config/...`) |

It also looks in `~/.config/Qoder CN/SharedClientCache` and `~/.lingma`, and
`QODERCN_COSY_HOME` names another folder. `cache/id` is the machine id, and
`cache/user` is the account, encrypted under that id.

- Every call goes to the domain itself, signed as the IDE's worker signs
  it: `Cosy-ClientType` 0, version 2.5.18, the assistant scene.
- The models are the IDE's own: `qmodel_latest` (Qwen3.7-Max),
  `dashscope_qmodel` (Qwen3.7-Plus) and `q36fmodel` (Qwen3.6-Flash). The
  domain's own model list names keys its chat refuses. When the domain
  answers "Model not exist" for a model, the next one is asked.
- The IDE renews its sign-in itself, and the plugin reads the cache again
  near the token's end, or when the domain refuses it (105). When the IDE
  holds nothing newer, the account is marked expired: open Qoder CN IDE so
  it signs in again.
- Usage and the daily check-in are not read on such a domain.

The cache layout, the request shape and the models come from Milktea's
tests on a real Lingma dedicated domain. The folders and the model names
were checked against Qoder CN IDE 1.38.0. This plugin itself has not been
tried on one.

## Qoder Teams

`qoder-team` is for Qoder CN's **Teams (团队版)** seats. An organization is
bought on Alibaba Cloud and managed on qoder.com.cn; its members are invited
by email, by phone or through the organization's SSO, and sign in there.
qoder.com.cn and qoder.cn serve the same app — on 2026-11-27 the same bytes at
`/` and `/users/sign-in`, and the same `/device/selectAccounts` page — so a
Teams account speaks the protocol [above](#qoder-cn) on the same hosts:

| | `qoder-cn` | `qoder-team` |
|---|---|---|
| Sign-in page | qoder.cn | qoder.com.cn |
| Accounts: poll, tokens, user info, usage | openapi.qoder.com.cn | the same |
| Models and chat | gateway.qoder.com.cn | the same |
| Device-flow client id | Qoder CN's CLI's | the same |

The sign-in page is the only difference, and it is the domain the
organization's invitation and SSO links point at.

What a Teams account adds:

- The organization its user info names (`organization_id` /
  `organization_name`, or a nested `organization`) is kept on the credential
  as `orgId` / `orgName`, and the account is named for it: `dev@acme.cn (Acme)`
  is its `accountId`, `dev@acme.cn · Acme` its card. The same person's
  personal account on `qoder-cn` therefore stays a row of its own, and a PAT
  sign-in names the same account a browser sign-in does.
- An account whose user info names no organization is named as `qoder-cn`
  names it: the Teams site also serves personal accounts.
- **Sign in with Qoder Teams Enterprise (VPC)** and **… dedicated domain** are
  offered as they are on Qoder CN: an organization on a VPC instance or a
  dedicated domain belongs to the same Teams plan.

Tried with a real Teams seat (Qoder CN, phone sign-in, 2026-11-27): the
sign-in, the organization read from user info, the model list and chat work.

## The card's name

An account signed in with a phone is shown by that phone — masked, `138****8000` — not by
its `accountId`, which is a uuid. Qoder CN's user info answers the number as `security_mobile`
(measured `13800138000`), so that is what the card takes.

QwenWork's phone accounts answer only the last four digits, as `name`, beside a synthetic
`phone_<uuid>@phone.local` email (measured): the card shows `****8000` and never that email.
An email sign-in keeps its email.

On a Teams site (`qoder-team`) the organization follows the name — `dev@acme.cn · Acme` —
and the `accountId` carries it too, `dev@acme.cn (Acme)`, so a team seat and the same
person's personal account are two accounts to magpie.

`accountId` stays the account's identity — what magpie keys the user's own name for
it, its proxy, model picks, caps and a gateway key's account list by — so it never
changes: it is what a sign-in and every renewal give back. The card's name is usage's
`user`, a field magpie shows and never keys by.

A sign-in reads the user info, and a renewal reads it again (outside the token lock),
so an account stored by an earlier version shows the phone on the card at its next
renewal. A failed read changes nothing and never costs a sign-in.

## The plan the card names (since 0.2.123)

The plan shown beside an account's quotas is the plan page's word:
`GET /api/v2/user/plan` answers `user_type`, the page Qoder desktop's
`account.getUserPlan` asks. The usage envelope's `userType` is not the plan:
on qoder.com it says `personal_standard` for a paid `personal_lite` account,
and Qoder desktop's own read of that page says `invalid` (#1926, #3247), so
the card named that account Free.

`personal_standard` is still shown as "Free" and any other name as Qoder
gives it. The plan is remembered per sign-in for an hour, as cursor's
`GetPlanInfo` cache is, so the frequent usage read doesn't ask for it every
time; signing in again has another device token, so its plan is asked again.
A plan page that can't be read leaves the usage's word and takes nothing from
the quotas: it is asked with the token that just read them, for five seconds
at most, rotates no device token when it refuses, and is asked again ten
minutes later. An Enterprise card and QwenWork's account-context name their plan
themselves and are unchanged.

Measured 2027-01-02 on real accounts: a paid `personal_lite` account (plan
page `personal_lite`, usage `personal_standard`), two free accounts (both
pages `personal_standard`), and a paid Qoder CN account (both pages
`personal_professional`, the plan page answering on `openapi.qoder.com.cn`
as well).

## Free credits (since 0.2.99)

The daily check-in's credits are added to the account's add-on credits.
While that pool has credits left, its window says `free`, so a magpie
group spending free quota first spends the account first, whatever its
plan. Qoder answers one add-on pool with no split, so add-on credits
bought in a pack count as free too. The plan's own credits never do.

## Dedicated credit packages (since 0.2.91)

A package in the usage's `dedicatedResourcePackages` (SOTA Exclusive
Credits, QBot Exclusive Credits) is a window named as Qoder's own panel
names it: the English title in its `displayLabels`, else the title it has
in another language, else its `name` (an internal id such as
`act-20261203-307`, #2058). What is left in it and its `expiresAt` are the
window's `runsOut` and `runsOutAt`, so magpie says when it lapses. Each is
spent first on one model or agent only, so it is set aside: one used up
doesn't stop the account, and "Total credits" counts only the plan, add-on
and shared credits.

## QwenWork (千问办公)

`QwenWork` and `QwenWork 企业版` serve Alibaba's own QwenWork (qwenwork.cn)
on this same protocol, with the desktop client's client id, an RSA key the
Qoder one's equal, its own `qwork` scene, and the device token as the chat
token. The public cloud's sign-in is the desktop app's device flow, with
`redirect_uri=qwenwork-cn://`; usage reads the sign-in's account-context.
A personal account's quota there has `total` and `used` null, only
`remaining`, so the card shows what is left as its balance, with each pool
(daily, monthly, long-term) from `/api/v1/adapter/user/wallets`, as
QwenWork's own client reads them; no share used is made up. Its balance
window says when the next batch of credits ends and how much of it is
left (`runsOutAt`, `runsOut`), from each live wallet's `valid_to` in
`active_wallets`, so magpie's expiring and pace-drain routing can spend it
first. A wallet with nothing left or past its date is skipped; one whose
date is missing or unreadable leaves the next batch unknown. An account
with a total keeps its used / total window, and a biz account (or the
enterprise flagship) never asks for the wallets.
There is no PAT and no daily check-in on it: the `pat: false` and
`checkin: false` site fields turn both off, so Qoder's device identity is
never sent there.

The enterprise flagship (企业旗舰版, a VPC / private deployment) serves
web/openapi/api on the enterprise's **own single domain**, and its device
flow sends **no `redirect_uri`** (`/device/selectAccounts` refuses one).
Its sign-in asks for that domain — the host the admin console lives on,
like `your-company.vpc.qwenwork.cn`; `QWENWORK_ENT_DOMAIN` presets it so
the sign-in asks nothing. Every call — chat, models, refresh, usage —
routes to that host, and the account is named `<email|uid> (<domain>)`.
The login page expires in 5 minutes; a member signing in by email OTP
must have their email bound to their account in the admin console, or the
page answers 用户不存在.

The flagship deploys no model-catalog service (`/algo/api/v2/model/list`
answers 503 there), so its list falls back to the public cloud's qwork
models shipped in this package: flash, pro and qwen3.8-max-preview. A 503
falls back; any other error doesn't.

## QwenWork Intl

`QwenWork Intl` serves the international site, qwenwork.ai — the English
storefront with USD billing and its own docs at docs.qwenwork.ai. Its
accounts are not the public cloud's: the two sites each run their own Ory
issuer, and an account exists only where it was created.

Its sign-in runs through the site's own device wrapper, as the desktop app's
does, with two separate identities on the site entry:

| | `qwenwork` (public cloud) | `qwenwork-intl` |
|---|---|---|
| issuer | qwenwork.cn | qwenwork.ai |
| `client_id` (issuer) | `e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb` | `qwenwork-desktop-app` |
| `redirect_uri` (issuer) | `qwenwork-cn://` | `https://gateway.qwenwork.ai/oauth/callback` |
| device wrapper | gateway.qwenwork.cn | gateway.qwenwork.ai |
| wrapper `client_id` | `e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb` | `cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a` |
| wrapper `redirect_uri` | `qwenwork-cn://` | `qwenwork://` |
| API host (chat, usage, wallets, poll, refresh) | gateway.qwenwork.cn | gateway.qwenwork.ai |

The sign-in starts at `gateway.qwenwork.ai/device/selectAccounts` with the
wrapper's `client_id` and `redirect_uri=qwenwork://` (the bare deeplink
scheme, not the registered callback). That pair answers `302` to
`qwenwork.ai/oauth2/auth` carrying `client_id=qwenwork-desktop-app`,
`redirect_uri=https://gateway.qwenwork.ai/oauth/callback` and
`scope=openid profile email offline_access qwen_work`. The registered
callback, `qwenwork-desktop-app` itself, a missing `redirect_uri`, or any
other pair is `400 INVALID_DEVICE_FLOW` (`field=query`,
`reason=not_allowed`). Dynamic client registration is closed there
(`POST https://qwenwork.ai/oauth2/register` answers 403).

The wrapper is also where the poll lives:
`gateway.qwenwork.ai/api/v1/deviceToken/poll`. It takes `nonce`, `verifier`
and `challenge_method` and nothing else — a `client_id` beside them is
refused as `not_allowed` — and answers `404` with an empty body until the
browser authorizes: the same `404` the CN gateway gives a pending flow
(which adds `x-device-flow-state: pending` on its own gateway). A 404 there
is a wait, not a failure. `openapi.qoder.sh` does not serve it (404; its
mounted prefix is `/sash/api/v1/`), which is why the site's API host is its
own gateway.

The wrapper's pair is also what renews the token. With a dummy refresh token
(so this settles the request's shape, not the token),
`POST gateway.qwenwork.ai/api/v1/deviceToken/refresh` with the wrapper's
pair answers `401 INVALID_REFRESH_TOKEN` carrying Ory's `invalid_grant` as
`upstreamError`; the issuer's pair is `400 INVALID_REFRESH_REQUEST` with no
upstream, refused before it leaves. Leaving out either field is a `400`
naming it (`missing_required_field`). So `deviceRefreshBody` sends the pair
the wrapper minted with (`deviceClientId` / `deviceRedirect`) rather than
the issuer pair. A real refresh token has not been carried through: the
shape is settled, the renewal itself is not.

The credit pools (`/api/v1/adapter/user/wallets`) are read from the gateway
too. Without a token it answers `401 INVALID_TOKEN` there, and `404` to a
path it doesn't have. `openapi.qoder.sh` says nothing about the route: it
answers `401` to any path at all.

**What is measured, and what is not.** The protocol above came from
anonymous requests (the authorizing hop with a fresh PKCE pair, the poll with
a nonce no browser had authorized), and the rest was then checked on a real
Free account: the device sign-in completes, `GET
https://gateway.qwenwork.ai/api/v1/adapter/user/account-context?include=user,plan,quota`
answers 200 (`plan.name=Free`), the signed model list answers 200 (a bare
bearer token is `403 Signature invalid`; the `Cosy-*` envelope this package
signs every call with is required), and `POST /v1/chat/completions` with
`qwork-auto` and `qwork-advanced` answers 200. A real refresh token and the
wallets of a real account are not yet carried through.

### Models

The catalog is three **tiers**, and the site carries those and nothing else:
`qwork-auto` (`Standard｜Qwen3.8-Flash`), `qwork-advanced` (`Pro`) and
`qwork-ultimate` (`Flagship`). The gateway's `/algo/api/v2/model/list`
fills only the `qwork` scene, and the public cloud's named ids (`flash`,
`pro`, `qwen4-max`, `deepseek-flash`, `glm-5.3`, `kimi-k3.1-pro` and the
rest) are `unknown or disabled model` there, so the site ships its own
three rather than inheriting the public cloud's list.

All three carry `price_factor: 0`, and on this site that is not "free". The
factor is the multiple of credits a request costs where 0 means the plan is
not charged per token; here it means only that no per-token surcharge is
added on top of a subscription. Measured on one Free account: 700 credits at
the start of a session, 552.33 after it, while every tier was listed at 0. So
the site sets `freePricing: false`: magpie reads `is_free` alone there, and
no tier is labelled 免费 beside a balance that is falling. The public cloud
keeps the price-based rule, where 0× genuinely means no credits are spent.

A tier is a routing pool, not a single model. The upstream answer to a
`qwork-advanced` call echoes the tier's own name (`Pro`), the pool cannot be
enumerated (each tier's `strategies` is null and no endpoint lists its
candidates), and relayed answers have named models from more than one vendor
behind these tiers. So do not read a tier's name as the base model it is
serving at any given moment.

## Daily check-in

Qoder gives credits for a daily claim (the Qoder client's campaign
`CLAIM_BENEFIT`, 100 Credits a day as reported), on both sites. magpie can
claim it for each account when its Qoder check-in switch is on
(Settings), through `auth.checkin`: an already claimed campaign is `done`,
a campaign not available is `inactive`, and a claimable one is `claimed`
with its benefit amount. It asks these pages through this plugin's own
campaigns path (since 0.2.7),
which sends them as the account, on the device token (`Bearer`,
`Cosy-ClientType: 10`) as usage is read; a refused device token is
rotated once and the page asked again.

International campaigns also need Qoder's native device identity:
`Cosy-MachineToken` and `Cosy-MachineType`, with `Cosy-MachineCode` when
the helper names one (since 0.2.94, as Qoder's app sends it). Without them,
the server can return HTTP 200 but omit the daily claim. The plugin reads them from
Qoder's own `runtime-info` helper for the signed-in uid, sharing an
in-flight read and caching it in memory for an hour. The same identity
goes on the list, the claim and a device-token retry; it is not saved in
the account's credentials.

- Install Qoder desktop, or sign in to Qoder CLI once, to make its native
  runtime available. The plugin finds the desktop's `resources/umid`
  (`Qoder.app` on macOS, `%LOCALAPPDATA%\Programs\Qoder` or, since
  0.2.26, `%ProgramFiles%\Qoder` on Windows, `/opt/Qoder` on Linux) or the runtime the CLI caches in `~/.qoder/.bin`
  (`runtime-info-<platform>-<arch>-*` on macOS and Linux,
  `umid-win32-x64-*\runtime-info.exe` or, as qodercli 1.21.2 caches it
  since 0.2.64, `runtime-info-win32-x64-*.exe` on Windows; `QODER_CONFIG_DIR`,
  `QODER_CLI_HOME` and `QODER_CONFIG_DIR_NAME` move it as they move the
  CLI's folder).
- For another installation location, set `QODER_RUNTIME_INFO` to the
  absolute path of Qoder's installed `runtime-info` executable
  (`runtime-info.exe` on Windows), with its accompanying SDK files. A
  `.cmd` or `.bat` is run through `cmd.exe`, as Windows has no other
  way to run one (#2606).
- With no helper anywhere (a machine that never had Qoder desktop or
  Qoder CLI), the check-in is `ineligible` for the day, with a message
  saying to install one (or set `QODER_RUNTIME_INFO`); magpie asks again
  the next day rather than every 30 minutes (#304). The identity comes
  only from Qoder's own helper: the plugin never makes one up, so such an
  international account gets no daily claim until Qoder is installed.
- A helper that is there but can't be read, or gives an invalid identity,
  is `failed` and asked again later, rather than a false "no activity"
  result.
- With the identity read and sent, a list with no daily claim is
  `inactive`, with a message (since 0.2.32) saying Qoder offered this
  device's identity no daily credits campaign, that Qoder decides that per
  device, and that the credits can be claimed in Qoder desktop when it
  shows them (#304: a Linux CLI identity was offered none while the same
  account's desktop identity was). The plugin never sends another
  device's identity.

Qoder CN (since 0.2.30) sends its own device identity the same way when
Qoder CN is installed: its desktop 0.4.9 and CLI (`qoderclicn`) both ask
Qoder CN's `runtime-info` for environment `0` (the international one is
`3`) and send it on the campaigns pages (yetone/magpie#2911, #304).

- The plugin finds Qoder CN desktop's `resources/umid` (`Qoder CN.app` on
  macOS, `%LOCALAPPDATA%\Programs\Qoder CN` or `%ProgramFiles%\Qoder CN`
  on Windows, `/opt/Qoder-CN` on Linux) or the runtime its CLI caches in
  `~/.qoder-cn/.bin` (`QODERCN_CONFIG_DIR`, `QODERCN_CLI_HOME` and
  `QODERCN_CONFIG_DIR_NAME` move it). `QODERCN_RUNTIME_INFO` names
  another location; `QODER_RUNTIME_INFO` is only the international one's.
- Without it the requests go out as before, as Qoder CN's desktop does
  when it can't read the identity, and a claim the list still offers is
  made. When the list then offers no daily claim, the check-in is
  `ineligible` for the day with a message to install Qoder CN desktop (or
  sign in to its CLI); a helper that is there but can't be read makes it
  `failed`, asked again later.
- Not tried with a real Qoder CN account: whether Qoder CN now hides the
  daily claim from a request without the identity, as the international
  site does, is inferred from its clients, not seen.

Free accounts (since 0.2.88, #1926): from 2026-11-19 10:00 (Beijing)
neither site gives the daily credits to a free (体验版) account
([Qoder](https://docs.qoder.com/events/100credits),
[Qoder CN](https://docs.qoder.cn/events/100credits)). When a check-in
finds nothing to claim, for want of the device identity or because the
list offers none, it reads the account's plan from `GET /api/v2/user/plan`
(`user_type`, as Qoder desktop's `account.getUserPlan` reads it), and if
the plan is `personal_standard` it is `ineligible` for the day with a
message saying so and linking the site's page, instead of saying to
install Qoder or that Qoder decides per device. A plan that is anything
else, or a plan that can't be read, keeps those messages; only when that
page can't be read is the usage envelope's `userType` taken, as before
0.2.121 (it says `personal_standard` for a paid `personal_lite` account
on qoder.com). The plan never stops a claim: a list that offers
`CLAIMABLE` is claimed whatever the plan (a Qoder CN membership card,
会员卡, still gets the credits).
- Since 0.2.90: a list that names the daily campaign without offering it
  (`claimStatus` neither `CLAIMABLE` nor a running `CLAIMED`) was
  "today's credits aren't offered yet", `failed` and asked again all day,
  on a free account too (onezion12344 on #1926, a Free card on
  qoder.com). Once no campaign listed is still to start, a free account
  is `ineligible` with the plan's message; one still to start (before
  10:00 Beijing) is waited for whatever the plan. A helper that is there
  but can't be read is the plan's `ineligible` too on a free account,
  since no identity would bring the credits.
- Not tried with a real free account: what the campaigns list now
  answers one is taken from the official pages and the reporters'
  cards, not seen.
- Since 0.2.123: the same page names the plan on the quotas card, where
  the usage's `userType` had a paid account shown as Free (#3247); see
  "The plan the card names".

- **List:** `GET <openapi>/sash/api/v1/me/campaigns`: `campaigns[]` with
  `campaignId`, `actionType`, `claimStatus` (`CLAIMABLE`, `CLAIMED`),
  `startAt`, `endAt`, `benefit.amount`.
- **Claim:** `POST <openapi>/sash/api/v1/me/campaigns/{id}/claim`, body
  `{}`: `status` `CLAIMED` (or under `data`).
- `<openapi>` is `openapi.qoder.sh` (Qoder) or `openapi.qoder.com.cn`
  (Qoder CN). Other pages on those hosts are still refused.

**When it is asked (0.2.43).** The daily 100 credits are a campaign of
their own each day, listed from 10:00 (UTC+8) to 09:59 the next day
(`startAt`/`endAt`; the campaign's own text says "Daily reset: 10:00
(UTC+8)", a live list on 2026-10-28). A check-in before 10:00 meets the day
before's campaign: it claims that one if it is still open. Every answer
that knows the window carries `until`, the next campaign's opening (a day
after this one's start, or its end when it runs longer) plus a minute, and
magpie (with `until` support) asks again then, so today's credits are
claimed a minute or two after 10:00 (UTC+8), whatever the computer's time
zone, with nothing to set. Between the old campaign's end at 09:59 and
10:00 the check-in is `failed` with `until` 10:01. An older magpie ignores
`until` and asks once a Beijing calendar day, as before.

Taken from [wallechfox/qoder-checkin](https://github.com/wallechfox/qoder-checkin),
which a user reports works, and Qoder desktop 0.4.3's campaign requests.
International campaign discovery was checked with a real account on
2026-10-08: the native identity exposed the claimable 100 credits, and
omitting either header hid them. This verification only queried the
activity; a live claim was not performed.

## Credits available, but a request is refused

A positive credit balance does not guarantee a queue slot or access to
every model. Use the model ids listed for that particular account and
region. Do not infer another account's permission from its balance.

Qoder code **10605**, including `RESOURCE_LIMIT`, `serviceAvailable` or
`isQueued` details, is a resource/queue answer. Keep its suggested retry
delay; repeatedly signing in does not free that queue. Since **0.2.18**
([#185](https://github.com/magpie-community/plugins/pull/185)), a 10605 led
by a BOM or wrapped in an outer message is read as busy too; see
[#167](https://github.com/magpie-community/plugins/issues/167) for the broader report.
That parser fix does not remove the provider's limit or prove that every
live 401 had the same cause. A timeout likewise does not establish an
empty wallet or an expired login.

Since **0.2.28** a queued request waits its turn as Qoder's own client
(Qoder.app 0.4.3's agent worker) waits it: it asks
`/api/v2/service/ask/queue/status` with the request's `requestSetId`, the
model and the plan's `queueType`, at once and then every
`retryAfterSeconds` (held to 0.5–30s, 30s when unsaid), and once
`isQueued` is false it waits that state's `retryAfterSeconds` and sends the
same request again (up to 10 times). Since **0.2.74** `isQueued` false with
`serviceAvailable` false is waited on too, as Qoder's client reads it
(qoderclicn 1.1.98), rather than sent into the queue again. Three failed status asks in a row, a
404, or a cancelled request end the wait early.

Since **0.2.62** a streamed request (every agent's) waits as long as
Qoder's client does, up to an hour from the request's start, where it
waited at most 4 minutes and then was a 503 that Codex retried, a stop and
a restart for the user (plugins#807). It is answered 200 at once, with an
SSE comment saying the queue (": Qoder queued the request for smodel
(this plan's queue: p3, 284 ahead); try again in 30s") and a comment every
10 seconds while it waits. magpie counts each comment as the reply going
on: a Codex client is told `response.in_progress`, the event its 300s idle
timeout counts, and a Chat client gets the comment. What comes of the wait
goes on in the same stream: the answer, or a refusal (the queue's own after
the hour) as the stream's error. Since **0.2.71** a wait with nothing ahead of
the request (`queueCount` 1 or none) whose queue state comes back the same
at every ask for 5 minutes ends there, with the queue's 503 and "the queue
hasn't moved in 5 minutes with nothing ahead" (plugins#1220: Qoder CN held
such a RESOURCE_LIMIT queue unchanged, and the agent heard only
keepalives); magpie can then rest the account or ask the next. A queue with
others ahead is still waited out. Nothing needs setting. A request that isn't
streamed has nothing to keep its client alive with, so it still waits 4
minutes at most before the 503. Claude Code takes a ping as life only 30
times in a row, about 35 minutes, so a longer wait still ends there.

A queued request holds a lease in Qoder's queue (its `request_set_id` and
model) until Qoder hears `/api/v2/service/ask/finish`. Before **0.2.74** the
plugin never told it, so each lease stayed until Qoder's own TTL let it go
(plugins#1560). Now it tells finish as Qoder's client does: at once when a
request gives up waiting (the 503 above, or a cancelled request), and
otherwise when the task ends (the session's next prompt, or the task let go
after 2 hours idle). A finish that fails changes nothing for the request.
`queue.test.mjs` has the wait and the finish.

Since **0.2.40** the wait is only for the last candidate: when magpie says
another account, provider or routing group member follows this request
(its `x-magpie-fallback: 1` header, which the plugin host keeps from Qoder),
a queued request is answered at once with the 503 above, e.g. "Qoder queued
the request for dfmodel (this plan's queue: p3, 3 ahead); try again in
30s", and magpie asks the next instead of keeping the agent in Qoder's
queue.

For a bounded offline reproduction, run `packages/qoder/busy.test.mjs`
from #185 in an isolated temporary HOME. It compares plain queue JSON,
BOM-prefixed JSON and known message wrappers, keeping explicit login and
credit failures distinct. Extracting a JSON body from a translated log
cannot recover the original wire bytes; synthetic wrappers demonstrate
parser behavior, not which wrapper a historical request actually used.
After selecting a local fix with magpie's `plugin use`, confirm which spec
serves `qoder` in `plugin list`; a patched checkout alone does not change
the running provider.


For native check-in, an existing `CLAIMED` result is not a new credit grant.
The host's recheck/cache behavior is tracked in
[magpie#2696](https://github.com/yetone/magpie/issues/2696). Verify a new
claim against the vendor record; a successful activity query alone is not
proof that credits arrived.

## protocol

`export const protocol = { makePlugin, deviceSignIn, openapi, siteOf }` is
the plugin factory and its pieces, for another service on this same
protocol (QwenWork ships here; a future one can too). Its shape is not a
stable API — it changes as the packages on it need.

## Free models when the credits run out

Qoder serves its free models after the credits are used up: "When Credits
run out, you can continue using free basic models, subject to daily and
monthly limits" ([docs.qoder.com/Credits](https://docs.qoder.com/Credits);
the zh page says the same). So the credit windows the usage hook gives
(Qoder and Qoder CN, since 0.2.46) name the account's free models in
`notModels`: a model listed at 0× (not a discount's 0 for a while), from the
account's own model list. magpie then doesn't count those models as spent
on a used-up account, or on a free account's "0 credits left". A list that
can't be read leaves every model counted. QwenWork reads its usage
elsewhere and is not changed.

## In magpie

magpie displays the usage and quotas the plugin reports, routes requests
across accounts and provides its own web-search stand-in.

## Credits

The protocol (endpoints, COSY envelope, body codec and device flow) comes
from [CLIProxyAPI](https://github.com/ufec/CLIProxyAPI)'s Qoder support, by
way of magpie. Its MIT license is in `LICENSE-CLIProxyAPI`.
