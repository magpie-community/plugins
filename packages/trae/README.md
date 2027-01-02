# @magpie-community/opencode-trae-auth

Two providers, one package: **Trae CN** (trae.cn, ByteDance's AI IDE, provider
id `trae-cn`) and **Trae Global** (trae.ai, the international deployment,
provider id `trae-global`). Each signs in with its own Trae account, the way
the IDE does, and makes its model requests. The free tier works as well.

The two are separate services — different domains, a different client's
catalog, barely overlapping model lists — so they are two providers rather
than a setting. They share one implementation: the request, stream and
tool-call machinery is the same code, and each realm is a table (hosts,
client, versions, usage page, fallback models, error codes) in `index.mjs`.
A fix to that machinery reaches both.

| Provider id | Signs in to | Endpoints |
|---|---|---|
| `trae-cn` | Trae CN (trae.cn) | `api.trae.cn`, `trae-api-cn.mchost.guru` |
| `trae-global` | Trae international (trae.ai) | `growsg-normal.trae.ai`, `coresg-normal.trae.ai` (SG) / `coreva-normal.trae.ai` (US) |

> **Experimental (both).** The CN protocol was worked out from two
> open-source relays, [wangqi233/trae2api](https://github.com/wangqi233/trae2api)
> and [autumnsentiment/Trae2api-cn](https://github.com/autumnsentiment/Trae2api-cn),
> and the international one from the same relays' realm table. Neither has
> been run against a real account here: Trae CN has not been tried at all, and
> Trae Global has been tried on one Free account in the SG region only — no
> Pro and no US account. Paid-account behaviour (which models a plan lists,
> what its allowance shows) is implemented from the interface's shape, not
> confirmed on a live one. If something fails, open an issue and include the
> error magpie shows.

## Sign-in

A personal account signs in with **Trae CN account (browser)** or **Trae
Global account (browser)**; an enterprise seat has its own way (see
Enterprise below). The plugin opens that realm's authorization page
(`www.trae.cn/authorization` or `www.trae.ai/authorization`, the IDE's client
`ono9krqynydwx5`). Sign in there and allow the sign-in; the page then sends the
browser back to a callback on `http://127.0.0.1:<port>/authorize` — it accepts
no other kind of callback. The callback carries the account's Cloud-IDE-JWT,
refresh token and account. Nothing needs pasting back.

An account of one realm does not sign in to the other: trae.cn's accounts are
not trae.ai's.

At sign-in the plugin creates the account's device and names it to the
authorization page: `device_id` and `machine_id` (64-hex for Trae CN, 32-hex
for Trae Global). Every request then sends that same device. The relays saw
requests dropped when the device was new each time. A Trae CN `device_id` is
15 digits since 0.2.71, the shape the client's device service registers,
with a 64-hex machine id; Trae Global's stays 19 digits and 32 hex. Before
0.2.71 the plugin made a 16-digit id and a 32-hex machine id (19/32 before
0.2.16), and Trae CN's model host answered those 4011 (shown as 429) while
the same account worked in the official app. A controlled pair on
2026-12-11 — same account, same hour, no client — made a fresh 15/64
sign-in answer `llm_utils_chat` 200 and a fresh 16/32 one answer 4011 on
both hosts, plain and encrypted, so **no Trae client installation is
needed**. The shape is not all that decides, though: on another account
(plugins#2409) a fresh 15/64 sign-in was answered 4011 too, as was every
device tried, while the official app answered in the same minute; and on
one machine some 16/32 auths kept working beside others refused (#2358).
See Errors for what the plugin says then. An auth stored with the old
16/32 shape is left as stored, because the renewal is bound to it, and is
not signed out, so an old auth that still works is not interrupted. Its
chat is asked with that stored device. After the model host answers it
4011, the same request is asked once more as a stable 15-digit id and
64-hex machine id made from it, and later chats of that account use that
device once that answers. A 1001 on it is answered as the stored device's
4011, and later chats use the stored device and are not asked that way
again. Signing in again is what changes the device the token was
issued for. An account refused on every device is then asked through Trae
CN's agent task (below).
The daily check-in uses a 15-digit id (the device itself when
already 15 digits, else one made from it; see Daily check-in).

### Enterprise (SaaS) accounts

Each provider has a second way, **Trae CN enterprise account (browser)** or
**Trae Global enterprise account (browser)**, since 0.2.46. It opens the
realm's enterprise console's own authorization page
(`console.enterprise.trae.cn/authorization` or
`console.enterprise.trae.ai/authorization`) with the same parameters and
callback, except `auth_from=trae` (since 0.2.87; `auth_from=solo` is refused
on migrated DoubaoTeam/DoubaoFlagship enterprise plans with "TraeWork 已升级为全新的
TRAE", #2823). There the seat signs in with its TRAE enterprise email and
password, the Doubao/Feishu tab, or the company's SSO. Since November 2026
trae.cn's own page sends a signed-out browser to a Doubao/Feishu account
sign-in (accounts.doubao.com) that has no way to an enterprise seat, so an
enterprise account signing in again there was not recognised (@yalifesign
on X). The console's page calls back with `userJwt`, `userInfo`,
`refreshToken` and `host` (its Api host), read as below; a callback naming
no host is taken as the console's seat. Read from the consoles' page code;
**not tried with a real enterprise seat**.

Since 0.2.10 the authorization page also offers Trae's enterprise (SaaS / SSO)
sign-in; before, the plugin asked the page to hide it (`hide_saas_login`), so
an enterprise subscription could only sign in as a personal account. A host
the sign-in names for the account is kept when it is an https host on Trae's
own domains (`trae.cn`, `trae.ai`, `mchost.guru`): a model host other than the
consumer site's own (`www`, `api`, `grow…`) takes the account's model
requests, and a token host the callback names (`authHost`) takes its
renewals. Any other host is ignored and the consumer hosts are used, as for a
personal account, which is unchanged. The account's tenant and login-type
fields are kept with the sign-in; nothing sends them.

**Not tried with a real enterprise account.** Which hosts and fields an
enterprise sign-in sends back is not known yet; if yours doesn't work, open an
issue with what the sign-in page showed.

One enterprise sign-in has since been seen to name
`console.enterprise.trae.cn` as the account's host, and its usage is read
from that console (see Usage). The tenant and login-type fields are still
kept and never sent.

An enterprise seat's sign-in carries no uid or name (the console's
`userInfo` returns neither). Since 0.2.94 the account a `conversation_id`
is made for, and the per-account state beside it, come from the id (or
email) the seat's token names, else its device: two enterprise seats no
longer share one `conversation_id` (or one remembered console refusal /
renewal). Trae is reported to answer 4011 to the second seat that uses one
(plugins#2967).

Such a seat chats on that console, where a chat bills the seat pool. Not
every tenant's console takes chats: one that answers 4245 marks the
account, and from then on it chats on the consumer gateway, which takes
the same login but spends the login's own credits (#1127, #1155).

The international deployment has an enterprise console too, at
`console.enterprise.trae.ai`, and the same reading is done there — **not
verified**, see Usage.

### The international realm's region

Trae Global has two deployments. The sign-in's `AIRegion` (or a US auth host
such as `api-us-east.trae.ai`) selects the US one; anything else uses the SG
one. The US account's model requests go to `coreva-normal.trae.ai` and its
usage page to `api-us-east.trae.ai`; the SG account uses
`coresg-normal.trae.ai` and `api-sg-central.trae.ai`. Nothing has to be
configured: the region rides in the saved sign-in.

### Importing accounts from a file

Since 0.2.90, magpie can bring accounts in from a JSON file instead of the
browser: **Import accounts from a file…** on the provider, or
`magpie accounts import trae-cn <file>…` (and `trae-global`). The hook is
magpie's `auth.import`; OpenCode has none.

The file is a JSON export of Trae accounts: a list, an object with `accounts`
(or `bundle.accounts`), one account object, or magpie's own
`plugin-auth.json` (only the entries kept under the provider's id,
`trae-cn` / `trae-cn#…`, are read, so no other provider's tokens are sent to
Trae):

```json
{
  "accounts": [
    {
      "name": "账号516",
      "token": "<Cloud-IDE-JWT>",
      "refreshToken": "…",
      "deviceId": "",
      "machineId": "",
      "enabled": true,
      "cookies": [ … ]
    }
  ]
}
```

- `token` (or `access` / `accessToken` / `access_token`) is the account's
  Cloud-IDE-JWT; `refreshToken` (or `refresh` / `refresh_token`) its refresh
  token. An entry with only a refresh token is exchanged for a pair at
  `/cloudide/…`, as an older sign-in page's was. `name` (or `accountId` /
  `screenName` / `nickname` / `email`) labels the account; the uid is the
  JWT's `data.id`, and its end the JWT's `exp`, whatever the file says.
- **Trae spends a refresh token when it renews with it.** Importing renews an
  account at once, so the tool the file came from may have to sign that account
  in again. An account that isn't tried (see the next point) keeps its tokens.
- At most 100 accounts are taken at a time, and none is begun after 100
  seconds; the last result says how many are left to import on their own.
- `cookies` are not kept: the host they are for (`trae.cn` or `trae.ai`) only
  says which realm the account belongs to, and a file brought in under the
  other provider is a failed result naming the right one. An entry the export
  marks `enabled: false` is left out, and the same account twice in one file is
  imported once.
- Each account gets a fresh device and its ECDSA P-256 key pair at import, as
  a browser sign-in makes them (15-digit device id and 64-hex machine id for
  Trae CN, 19 and 32 for Trae Global). An entry from a magpie export that
  already carries its device and key keeps them.
- A token that still lives is bound to the fresh device as the browser
  sign-in binds it (`/trae/api/v3/oauth/ExchangeToken`, with the `DeviceProof`
  its key signs); when Trae won't take that, the token is kept as it came. A
  token that has run out (or nearly) is renewed first: bound to its device
  where the site can, else at `/cloudide/api/v3/trae/oauth/ExchangeToken`, so
  a dead refresh token is a failed result with Trae's words. Trae Global has
  no device-bound exchange: its expired tokens are renewed at `/cloudide/…`.
- `auth.same` matches two sign-ins by their Trae user id (`uid`), so importing
  an account already signed in through the browser (or importing it again)
  updates that account in place, keeping the name it had. A personal account
  and an enterprise seat of one id stay two.

## Requests

Chat completions (`@ai-sdk/openai-compatible`) are translated for the IDE
agent's `POST https://trae-api-cn.mchost.guru/api/agent/v3/llm_utils_chat`:

- **Request:**
  - The messages go as `{role, content: [{type: "text", text}]}`.
  - The model goes as `config_name` and `model`, and as `model_name` the
    `__dev` model the function's list names for it, when it names one.
  - The function is the one whose model list has the model, the first that
    names a `__dev` model for it (in the order `chat_v3`, the classic IDE's;
    `solo_work_lite`, SOLO's Work mode; `solo_agent`, the TRAE agent's;
    `solo_agent_lite`; `solo_coder`, SOLO's coder roster; `builder_v3`,
    the Trae IDE's Builder; `builder`, its default agent). If Trae answers
    4001, 4023 or 1005, the plugin tries the others once and remembers which
    one worked.
  - `session_id` is the conversation's, as the IDE keeps one per conversation:
    the session magpie (or OpenCode) names the request by, else the chat's
    first user message, which every later turn repeats, together with the
    account the request is made as. Trae counts a conversation by it, so a
    fresh one per request made one user send that takes several steps (a tool
    result sent back, a retry, another function answering) count as a
    conversation of its own — several rows in the usage detail, each under no
    title. One conversation answered by two accounts (magpie failing over, or
    rotating, inside it) is named twice then, as two conversations, so Trae
    never reads one account's conversation as another's; that costs the two
    halves of such a conversation their single row. The id is a salted hash,
    so it says nothing of the words it was made from; the salt is this
    machine's own, made once in `~/.config/magpie/trae-session-salt`
    (`MAGPIE_TRAE_SESSION_SALT` names another file), so a conversation keeps
    its `session_id` when magpie restarts the plugin (on any update). If that
    file can't be read or made, each run of the plugin has a salt of its own,
    as before 0.2.32. `request_id` is the request's own, fresh on every one.
  - `conversation_id` is that same conversation, under the name the IDE's own
    client sends it by: Trae CN 3.4.38's agent (libharness) names it beside
    `session_id`, `access_type`, `metadata`, `scene_params`, `usage`,
    `queue_id`, `request_seq` and `is_remote_req` in the request it puts to
    `llm_utils_chat`. Trae's support asks a reporter for it by name when it
    looks for a request in its logs, and a request that names no conversation
    is one it cannot see as part of any conversation — it is booked as a
    nameless one-off, which is what the usage detail shows for it. It is the
    very conversation the `session_id` above names, so it is that id and not a
    second one of its own (a second would make Trae read one conversation as
    two).
- **Headers:** TRAE SOLO CN 0.1.69's (`x-ide-version`/`x-app-version`
  0.1.69, version code 20260917; Trae offers a model only to clients new
  enough for it): `Authorization: Cloud-IDE-JWT …`, `X-Cloudide-Token`,
  `x-app-id`, the device headers and `x-uid`. A model only the Trae CN
  IDE's list has is asked as that IDE (3.4.30, 20261201; see below).
- **Answer:** Trae always answers in its own SSE events:
  - `output` gives `response`/`content` and `reasoning_content`/`reasoning`.
    Text under `message`, `delta` or an event with no name is the answer's
    too.
  - `token_usage`, `done` and `error` mark usage, the end and failures.
    What `token_usage` says the prompt cache read and wrote
    (`cache_read_input_tokens`, `cache_creation_input_tokens`) goes on under
    those names, and `reasoning_tokens` as
    `completion_tokens_details.reasoning_tokens`. DeepSeek's
    `prompt_cache_hit_tokens` and `cached_tokens` are read as cache reads
    too. A `token_usage` that names no cache count at all goes on with
    `magpie_cache_unknown: true`, so magpie shows the cache as unknown,
    not as a 0% miss (0.2.26). So does one that counts 0 read and 0
    written: Trae answers that while it bills the turn at its cache price
    (0.2.31).
  - After the answer the plugin reads Trae's commercial session usage
    (`/api/v1/commercial/get_session_usage`). That record is the
    conversation's, since `session_id` is (above), and it holds all of its
    turns' charges and cache reads together, so a turn reports its share of
    it: the record now, less the record last read for that conversation. A
    turn with no baseline yet — the conversation's first one here, or a
    caller that names each request's own session — is reported as it is when
    the record holds only that turn's own prompt and reply; one that holds
    more is the conversation's, and is only the baseline of the turns after
    it. A record that hasn't moved past that baseline is one still being
    written — it holds the earlier turns already — so it is read again within
    the wait; a turn whose record never moves reports nothing, no `credit`
    and no `cached_tokens`, rather than a false 0, and the next turn's share
    then covers both. A record that moved is not settled either until its
    cache read or its credits moved too: Trae writes a turn's tokens first
    and its cache read and charge a moment later, and a record read between
    the two gave the turn a false `cached_tokens: 0` and became the baseline
    (plugins#2565, 0.2.75). One still half-written when the wait is over
    reports nothing and leaves the baseline as it was; a conversation's first
    turn, which has none, takes it as the baseline (0.2.76). A share's cache
    read is no more than the prompt of the turn reporting it. Its `credits_by_source` (a string, where `credits_float` rounds
    a small charge to 0) goes on the response as `usage.credit` (and
    `usage.credits`): magpie's ledger reads the singular `credit`, as kiro
    reports it (yetone/magpie#4328), and its
    `extra_info.cache_read_token` fills `cached_tokens` when `token_usage`
    named no cache read (0.2.58). A record that counts 0 read leaves the
    cache unknown: since 12-28 Trae CN settles every turn with 0 while it
    charges the cache price (#3102, 0.2.109). A cache count the stream did name wins;
    a refused or failed lookup leaves the answer unchanged. The host is
    `TRAE_USAGE_API_HOST` when set, else the realm's own — and Trae CN is the
    one realm that has one: Trae Global's commercial host is not known
    (`api5-normal.trae.ai` does not resolve), so its turns read no settlement
    at all rather than ask a host that never answers. A read has a
    timeout of its own (1.5 s), and is asked again after one while the wait
    lasts (0.2.76). An answer's end waits for the record 3 s at most, for a
    stream and a body alike, since Trae settles a turn a second or more after
    it ends (0.2.75; it was 400 ms for a stream). The reads go on to the end
    of the wait, with the last one kept for it (0.2.76), and stop as soon as
    the record settles. A stream's answer and its finish are out before the
    wait: only its usage frame and `[DONE]` wait, and the stream is sent an
    SSE `: keepalive` comment after 2 seconds of quiet while they do. An enterprise model asked at its own endpoint (0.2.53) is
    the tenant's own service, which Trae books nothing for: its usage is that
    endpoint's own, and no settlement is read.
    Two requests of one conversation in flight together (a title asked
    beside the body, a subagent) each read the record from the same last
    reading, so the earlier turn's share can be counted in both; Trae's own
    totals stay right, and reads are not serialized because a turn would
    then wait behind another's read.
    `done`'s `finish_reason` `length`/`max_tokens` is OpenAI's `length`.
  - Queue events are ignored.
  - A `{"reasoning_content": …}` object written into the text is reasoning,
    and reasoning Trae sends again is sent once.

  The plugin turns these into an OpenAI stream or a single body. A reply
  that fails (an `error` event, or Trae's stream breaking off) ends with the
  error and `[DONE]`, with no finish.
- **Tools:**
  - The tools go natively in `tools`, with `parameters` as a JSON string.
    A past call goes back as the turn Trae made it: an assistant
    `tool_calls` message carrying it (each call
    `{id, type: "function", function_call: {name, arguments}}`) and a
    `tool` message after it answering it. Trae answers such a history with
    native calls; asked for its calls in text instead — a system prompt
    describing a `<tool_call>` block, earlier calls written out as one —
    models write them as blocks, and a block the stream cuts short is an
    error (plugins#38). Trae takes no two messages of one role in a row,
    so an assistant turn's text is folded into the calls turn after it
    and consecutive calls turns join one `tool_calls` list.
  - For a Kimi (Moonshot) model the tools' schemas are first rewritten for
    Moonshot's "moonshot flavored json schema", which Trae's 4027 "tool call
    failed" quotes when it refuses them: an `enum` or `const` with no `type`
    gets the one its values have, a `$ref` beside a `type` and a `type` beside
    an `anyOf` are written as Kimi holds them (the same rules as kimi-work's).
    The request's own tools are not changed, and a schema Kimi takes as it is
    goes byte for byte. Other models' tools go as they are.
  - A call with no name is dropped, and the `tool` result answering it
    with it: Trae requires the name, and an empty `tool_calls` list with a
    result naming no call is not a turn it takes.
  - A result with no text goes as `(no output)` (`(the result's image
    follows)` when it had only an image): Trae refuses the whole request
    with 4027 when a result's text is empty, reading the calls turn as
    unanswered (measured on Trae CN in #251). A result answering no call
    the history sends goes back as text in a `user` turn.
  - A request that names no tools to Trae (none sent, or `tool_choice:
    "none"`, such as a summary) sends its past calls and results as text,
    as before: every live run of the native turns carried the tools.
  - GLM also writes its own template, `<tool_call>name<arg_key>k</arg_key>
    <arg_value>v</arg_value></tool_call>` (a string kept as written, other
    types read as JSON), and sometimes a whole call into a native call's
    name; both are read as the call. A name that holds the wrapper with
    GLM's tags where its service stopped mid-call — `{"name":"bash",
    "arguments":{"command</arg_key><arg_value>ls</arg_value>` — is read too:
    the tags are the service's own handoff, so what stands between them is
    the model's text (a quote left unescaped read as the quote it is, a
    comma inside a value kept, a field's closing tag ending the value before
    it), and the fields the native call did carry are kept beside the ones
    the name's own text fills in. A name cut at the parameter tag of a DSML
    call — `Bash"> parameter name="command" string="true">ls -la` — is read
    too, its parameters parsed as `<parameter name="k">v</parameter>` ones
    (2026-12-31, trae-cn/DeepSeek-V4.1-Flash-1214-max). A name whose tool the
    request doesn't have, or one no field can be read from, goes on as
    written, as any other unknown tool does.
  - A block is read as models get it wrong too: every quote escaped
    (`{\"name\":…}`), quotes or backslashes in a string left unescaped, an
    opener with the name as an attribute (`<tool_call name="bash">` with
    `<parameter name="k">v</parameter>`), or JSON that is whole when the
    stream ends without `</tool_call>`. A block that still can't be read,
    or is cut short, is never sent on as the answer: the reply ends with an
    error (a 502 without a stream), so the gateway can try again
    (plugins#38). A `<tool_call>` in backticks or a code fence is text.
  - On the agent task the conversation goes as one text, and Kimi K3
    sometimes goes on writing it: a line
    `[Assistant called tool name (call_id=…) with arguments: {…}]`, then a
    tool result and a user's turn it made up (#3176). Such a line, for a tool
    the request has, is read as the call; what follows it is dropped. After
    a made-up `Tool result (call_id=…):` with no call before it, the reply is
    read on (#3233): a call that follows goes to the client and the made-up
    text is dropped; a reply that goes on to a `User:` line ends before the
    result; with neither, the text is sent at the end of the turn. In code
    such lines stay text, and a call cut short is an error as above.
    DeepSeek V4.1 Flash leaves the `(call_id=…)` out and writes the result it
    made up on the same line (magpie#12236); since 0.2.129 that is read as
    the call too. What it wrote after the made-up result, more calls
    included, is dropped: those were written for a result nobody had.
  - A model may copy only the bracket head of that line and write the arguments
    in the client's `<parameter name="k">v</parameter>` tags, closing with
    `</invoke>` (#3219). Such a line is read as a call too, for a tool the
    request has; its head may close with a bare > where flatten wrote a quoted
    `">`, and a head with no parameters at all is a call with empty arguments once
    its invoke close arrives, the way the tags form reads one. Anthropic's
    `antml:parameter` tags work here too, as they do in the tags form, with either
    an `antml:invoke` or a plain invoke close. A parameter the tool does not
    declare is ignored — only the schema's own properties are kept, so an
    inherited name like `toString` is never mistaken for a declared field. One
    cut short or unreadable is an error as above, unless a call was already read
    in this round: once a tool-call chunk has gone out, a copied-call parse
    failure (truncated or unparseable arguments) simply ends the answer instead
    of mixing an error into that stream. Errors in the other call formats still
    fail as above.
  - Kimi and MiMo sometimes write a call in the tags they were trained on:
    Qwen's `<function=name><parameter=k>v</parameter></function>` (bare or
    inside `<tool_call>`), or Anthropic's `<function_calls>` around one or
    more `<invoke name="…"><parameter name="k">v</parameter></invoke>`.
    Each is read as a call, a parameter's value as JSON unless the tool's
    schema says string, and one cut short is an error as above. These
    tags are read only for a tool the request declared; for any other, or
    in backticks or a code fence, they stay text.
  - Calls from either source become OpenAI `tool_calls`. A name matching a
    requested tool but for case or punctuation (`Read`) goes on as the
    request's (`read`); any other goes on as written, so the agent can say
    the tool doesn't exist.
  - Trae requires the message answering a call to follow the call: the
    results of parallel calls go out as consecutive `tool` messages, with
    nothing between them, or the later ones lose their answer (11148).
  - Images: Trae's lists mark each model `multimodal` true or false (the
    Doubao-Seed models, Kimi K3 and K2.6, Qwen 3.7 Plus and MiniMax M3 take
    images; GLM-5 and DeepSeek V4 don't). A model marked true is listed
    as one that takes images, and an image sent to it goes in the
    message's content as an OpenAI `image_url` part beside the text, as
    TRAE's own agent sends one (plugins#161). A model marked false gets
    "[an image, which this model can't see]" in its place. A model whose
    list hasn't been read is sent its images, unless the fallback list
    says it takes none. A picture is uploaded to the account's own host:
    the billing host (`api5-normal`) for a consumer sign-in, the
    enterprise console (`console.enterprise.trae.cn`) for a seat signed
    in there, whose token the billing host turns away (401, code 1001;
    plugins#3161). The console answers the same upload calls.
    A tool result's images go in a `user` message after the whole run of
    results, not in the `tool` turn: measured on the live endpoint, an
    `image_url` part in a `tool` turn reaches Kimi K2.6 but not
    Doubao-Seed (it answered "Blue"/"Black" to a red image), while the
    user-turn placement is read by both. The results of one turn stay
    consecutive — nothing may go between them (11148) — so the images
    wait for the last of them.

The model list is the account's own, from
`/api/ide/v1/batch_get_detail_param`, every function's list in one ask, as
TRAE SOLO CN asks it (`/api/ide/v1/get_detail_param`, one function at a
time, when the batch gives none, or only empty lists). Since 2026-12-03
Trae Global's `get_detail_param` answers an empty list for every function,
so a read where neither gives a model is a read that failed, not an
account with none (0.2.64, plugins#1928): the last list that answered
stands, and magpie is told the list wasn't read now, so it keeps its own.
The lists are put together: SOLO and the
TRAE agent list models `chat_v3` doesn't (deepseek-v4.1-flash is the TRAE
agent's, `solo_agent`), and SOLO's coder roster lists models no other chat
function does (`glm-5v-turbo`, `kimi-k2.5`, `minimax-m2.7`,
`qwen-3.6-plus`, each answering through `solo_coder`). The Trae IDE's
own lists are asked too (0.2.63): `builder_v3`, the one its model picker
shows outside SOLO, and `builder`, its default agent's, as Trae CN 3.4.24
asks them beside `chat_v3` and `solo_agent`. Before, a model the IDE
offers only there (a free model in its picker, Kuka in a Discord report) wasn't
listed. They are asked last, so a model SOLO lists too keeps its
function. Trae CN also lists some models only to a 3.4.x IDE (0.2.67,
plugins#2241: `Kuka-T`, `deepseek-v4.1-flash-350K` to `-500K`,
`glm-5.3_advisor`, `search_agent_dpsk_v4.1_flash`, all in `solo_agent`),
so a personal Trae CN account's batch is asked a second time, at once, as
the IDE 3.4.30 (only the four version headers differ). The models only
that answer has are added and are asked as the IDE too, since Trae answers
them 4001 as SOLO; every model SOLO lists keeps SOLO's entry and identity.
That ask failing costs only its models. A model the fallback list doesn't
name, asked before the list was read, is read for first. Left out are the
IDE's helpers (`usage` other than
`chat_completion`: summary, fast_apply…), configs switched off and the
custom-model slots. An enterprise's own built-in models
(`config_source` 2, "Enterprise-builtin" in Trae CN's picker) are listed
since 0.2.41 (#1258), unless the admin switched one off (`status` false); a
personal custom model (`config_source` 3) is not, its key being in the
user's IDE only. A chat with an enterprise model carries `config_source`
2, `is_custom_model` true, and the `model_name` and `provider` of its
`model_detail_list` entry (its `__dev` one, else the first) at the top of the
body, as Trae CN 3.4.20's own `llm_utils_chat` request does (0.2.43; 0.2.41
put them under `user_message_context.model_info`, and an enterprise seat got
4001 "the param is invalid" on every function; 0.2.42 read `provider` off the
config, where Trae's list doesn't carry it, sent no `model_name`, and got
4023 "something went wrong") — **not verified with a real enterprise seat**.
An enterprise model whose `config_name` a Trae preset has too (Trae CN lists
`kimi-k3.1-pro` as both, the tenant's one on `aliyuncs`) is listed as
`<provider>//<config_name>`, as the enterprise console writes it
(`aliyuncs//kimi-k3.1-pro`), and is still asked by its bare `config_name`
with `config_source` 2; the preset keeps the bare id. Before 0.2.59 both
went under the bare id, the preset's entry won, and the enterprise model
couldn't be asked (#1605). An enterprise model no preset shares a name with
keeps its `config_name` as its id, and answers to `<provider>//<config_name>`
too. A refused chat's error names
the model, the functions tried and the host, says when the account's
list doesn't have the model, and names a preset's enterprise twin.

On Trae CN an account is listed only the models its plan has (0.2.61).
Trae's list names every model to every account, each entry's
`display_contact_config` naming the plans that may use it
(`access.data.identity_list`: Free 0, Pro 1, Pro+ 2, Ultra 3, Trial 4,
Lite 5, Express 100), and Trae's IDE greys out the rest; asked anyway,
Trae answers 1005 with `extra` `{"plan":N}` (a Lite account asking
Kimi-K3.1-Pro, plan 5). The account's plan is read as trae.cn's own site
reads it, from the credits page's packs (`ide_user_ent_usage`): each pack
not hidden whose `product_type` is a plan's (Express 100, Ultra 6, Pro+ 4,
Pro 1, Lite 8, Free 0), the highest first, then the latest to start; none
is Free, and a pack bought on top (2, 3, 5, 7, 9) doesn't count. A model
whose identities leave the plan out is left out of that account's list,
its Max with it. When the page can't be read, or an entry names no
identities, nothing is left out; an enterprise seat's plan isn't read, and
an enterprise model is never left out. A model Trae turns away with a plan
anyway is left out of that account's list for 6 hours, or until its plan
reads otherwise (#1501's glm-5.4). Trae Global's billing is another page
and its plans another table, so its lists are served whole as before.
**Not tried on a real account of each plan.**

Context is the list's
`context_window_tokens.max` for a model measured to serve a prompt past its
`dev` budget on the base entry (yetone/magpie#5809 and the measurements in
its follow-up, all on Trae CN; the models are listed in `WIDENED`, and
Trae Global's keep `dev`), else `dev`; `dev` is
the budget Trae's own agent asks with, and on a model with that evidence a
request past it is served rather than refused. Output the `__dev` model's
`max_tokens` (an enterprise model's own detail's, since 0.2.44). That `max_tokens` is sent with every chat, the agent's limit
held to it and it sent when the agent names none, as Trae's own client
sends the model's `max_tokens` with each model: asked with none, an
enterprise seat's replies stopped at exactly 2000 output tokens (0.2.43).
They still did on 0.2.44 with `max_tokens` 4096 asked, so since 0.2.45 an
enterprise model's limit also goes in `enterprise_custom_hyper_params`
(`max_tokens`, the detail's `prompt_max_tokens`, `multimodal`), where Trae
CN 3.4.22's own agent task puts it — read from the binary, **not verified
with a real enterprise seat**. A reply Trae ends with "stop" (or no reason)
after using every token it was let have — the `max_tokens` sent, or 2000
for an enterprise model — ends with `finish_reason: "length"`, so an agent
knows it was cut. Trae's `completion_tokens` count the reasoning, which
`max_tokens` doesn't bound, so since 0.2.54 a reply is taken as cut at
`max_tokens` only when the count is that limit exactly or what it said past
its reasoning reached it (plugins#1503: GLM-5.3's whole "OK" to
`max_tokens` 16, 55 tokens of them 52 reasoning, went out as `length`). Since 0.2.48 a tool call such a reply was cut in (its
arguments not whole JSON) is not sent as a call: the reply ends with
`length` and the text before the call (plugins#1366, a call cut at 2000
went out as `tool_calls` and the agent stopped on it). A whole call in a
cut reply goes out as a call; a stream holds back only a call whose
arguments aren't whole until it ends. Trae CN 3.4.22's own llm_utils_chat
requests carry no field that lifts the 2000, so since 0.2.49 an
enterprise model's reply that Trae cut at exactly 2000 with text written
and no whole call is asked on: the same request, session and function
again, the text so far as the assistant's turn and a short ask to go on
where it stopped after it, with what is left of the agent's limit as
`max_tokens`. The answers go out as one reply, in a body or a stream, its
usage summed, its end the last answer's. A cut call is left out and the
next answer writes it. Asking stops at a whole call, at the agent's limit,
after 16 answers, or when a next ask fails (the reply then ends cut, with
`length`). A cut reply with only reasoning, or a call with nothing written
before it, is not asked on. Since 0.2.50 a later answer that Trae cut in
the model's reasoning or in a call, with no text of its own, is asked on
too, from the text the earlier answers wrote (a reasoning model asked to go
on reasons again first, and its round 2 was 7683 characters of reasoning
cut at 2000), up to 3 such answers in a row. While a next ask waits, the
stream is sent an SSE comment (`: keepalive`) after 2 seconds with nothing
sent, so the agent doesn't take the pause for a dead stream; with
`MAGPIE_TRAE_DEBUG=1` each next ask's line says its `round=` and
`wait_ms=`. **Not verified with a real enterprise seat**,
nor how cleanly a model goes on from where it stopped.

Since 0.2.53 an enterprise custom model whose detail carries a usable
`custom_config` (provider `custom_openai_compatible`, `status` true,
`auth_type` 0, an `ak`, and a `base_url` ending in `/chat/completions`) is
not asked through `llm_utils_chat` at all: its chat goes straight to that
`base_url`, as Trae CN 3.4.22's own client sends it (plugins#1366, the
reporter's captures: 8274 and 12182 output tokens with `stop` on the
same model that `llm_utils_chat` cuts at 2000). The request carries
`Authorization: Bearer <ak>`, `X-Model-Provider`, `User-Agent: hertz`,
the detail's `model_name` as `model`, the agent's `max_tokens` held to the
detail's (the detail's when none is asked), the messages and tools as the
agent sent them, and is always a stream with its usage; tool calls come
back in OpenAI form. If the endpoint isn't reached, answers an error
status, isn't a stream or a completion, or fails before writing anything,
the request goes through `llm_utils_chat` as before; a 401 or 403 there
keeps that model on `llm_utils_chat` until its list gives another `ak`.
Any other `auth_type`, or a field missing, is `llm_utils_chat` too.
**Not tried on a real enterprise seat.** A model with a `__max` model and
a bigger `context_window_tokens.max` is listed again as its Max,
`<id>-max` ("… (Max)"), with that window and the `__max` model's
`max_tokens`; the two can come from different functions' lists (chat_v3
can name the `__max` model, a SOLO list the windows). It asks the
`__max` model through the function that names it, with `max_tokens` set
and `user_message_context.model_info.prompt_max_tokens` the window less
it, as Max mode does. The lists needn't agree on a model's *name*: chat_v3
calls deepseek-v4.1-flash "DeepSeek-V4-Flash 正式版", as it once called
DeepSeek-V4-Flash-Official, where the SOLO lists call it
"DeepSeek-V4.1-Flash" (yetone/magpie#681). Trae's usage page books a
request under the name of the list it was served through, so the plugin
takes the name most of a model's lists give — the one Trae's own client is
served under — and asks that model, and its Max, through a list carrying
it. Trae renamed its official entries on 2026-10-09, leaving the name its
lists mostly agree on the only thing that tells a misnamed entry apart.

Reasoning: the models reason, and each entry of the account's list says
which levels it takes — its `reasoning_effort_config`, with the options
(`light`, `high`, `extra_high`) and the default. The request takes the same
names as `reasoning_effort`, so a level an agent picks is sent as Trae
spells it: the plugin offers each model's own levels as `variants`
(`low`/`high`/`xhigh` for `light`/`high`/`extra_high`; `medium` and `max`
keep their names where the entry names them). A model whose top level is
`extra_high` and that names no `max` — TRAE CN's DeepSeek-V4.1-Flash,
GLM-5.3 and Kimi-K3, 轻/高/极高 in Trae's app — is offered `max` too, sent
as `extra_high` (as `xhigh` is): 极高 is that model's max, so in a magpie
routing group it ranges up to max beside members that have one, and a
group set to max sends it `extra_high`. An entry naming Trae's own `max`
keeps it, with `extra_high` as `xhigh`. The plugin sends nothing
for a level the model doesn't name, or for a model whose entry names none —
Trae then serves it at its own default. An entry naming levels this map
can't spell offers none, rather than being sent one Trae would reject. A
request that wants levels for a model the list hasn't named reads the list,
and that read is remembered for five minutes whether it produced an entry or
not: a list that fails, or one that doesn't name the model, costs one read
rather than one per request. (A read costs up to two 20s timeouts when Trae's
list endpoint is slow, while the chat itself needs no list to answer.) A read
in flight is shared, not skipped: requests that arrive together — a title
request beside a session's first turn, subagents — ride the one read and all
see what it named, so a Max asked that way is still sent under its base
model's name rather than the agent's own `-max` id. The host's own catalog
refresh rides the same read, so a refresh and a request never ask twice.
A request's read swallows an expiry (the chat can still answer); the
catalog's refresh raises it, so a lapsed account is still marked — including
when the refresh merely rides a read a request started, which is why the lapse
travels on the read's record instead of being thrown from it. The host's
refresh is strict, so it reads again rather than serving a cached lapse: a
re-sign-in is asked afresh instead of being told again that the account lapsed.

The entry kept for a model is the one the request is asked through, and so
the one whose levels the request is held to, so the lists' disagreement
about a model's levels matters: `computer_use_subagent`, for one, is named
with `light`/`high` by `solo_agent` and `solo_agent_lite` and with none by
`solo_work_lite`. The three signals that pick the entry — its `__dev`
model, its not carrying another model's name, its carrying the name the
lists agree on — decide first; of entries that tie on all three, one that
names levels is kept, so a model Trae serves with levels is not left
without them by a sibling entry that names none.

Every model it lists also says it reasons in its `capabilities`
(`reasoning: true`, with `toolcall`, `temperature`, `attachment` and the
input and output modalities), the fallback list's own capabilities kept
where it has an entry: magpie reads `capabilities.reasoning` alone for a
model a plugin lists, and a model without it is shown as one that doesn't
reason (0.2.4).

When no
list can be read, the plugin uses the realm's own fallback list. Trae CN's
`chat_v3` is known to serve GLM-5.2, GLM-5, Kimi K2.6, Qwen 3.7 Plus,
DeepSeek V4 Pro and DeepSeek V4 Flash; Trae Global's serves GPT-5.4,
Gemini 3 Flash, Kimi K2.5, MiniMax M2 and DeepSeek V3.2. The live list
replaces either.

### Trae CN's agent task (0.2.83)

From 2026-12-21 Trae CN answers 4011 to every `llm_utils_chat` of some
accounts, on every model, device and function, while the official app keeps
chatting on the same account. The app chats as a SOLO agent task,
`POST /api/agent/v3/create_agent_task` on the billing host, and that task
answered those accounts with 200 (plugins#2204). So when `llm_utils_chat`
ends on a 4011, the same request is asked once of the task, as the account's
15/64 chat device and the base model (never a Max's `-max` id; a model
listed under a name of its own that ends in `-max`, such as `qwen4-max`, is
asked under that name, 0.2.84). If it answers,
that answer goes back, and the account's chats go to the task first for an
hour, `llm_utils_chat` being asked again after that or as soon as the task
fails. If the task refuses too with a 4011, a quota or sign-in code or a
server error, the 4011 goes out as before. If it refuses the request itself
(a code of its own, such as a 4001 for a model it doesn't take), that
refusal goes out instead, with its code, as a 502 or Trae's own status and
not a 429, and the account's chats still go to the task first (0.2.85).

The task takes at most 256 KiB of `user_input`, and answers a larger one with
the same 403 and 4011 as an account it turns away: a contributor measured
262,143 bytes answered and 262,147 refused (plugins#3142). The conversation is
in it twice, so about 120 KB of text reaches it. The model reads neither copy,
only the task's `render_context.variables.input`, which isn't held to 256 KiB:
another contributor had 600,000 characters there answered and read to the end.
So since 0.2.115 a longer conversation goes with its last 1,000 characters in
`user_input` and the whole of it in `variables.input`.

That ends at the model's own context, counted in tokens and not in characters:
650,000 characters of English were answered (178,967 tokens), and so were
345,316 of dense Chinese and Korean (844,783 tokens), while 1,400,000 dense
characters came back as a code 4026, "your context length has exceeded the
maximum limit", in the stream of a 200 (plugins#3168). Since 0.2.116 that goes
out as a 400 `context_length_exceeded`, which agents compact on, not a 502 that
is asked of the next account. A 4011 with `[U002]` is the account's refusal
however long the prompt is, and goes out as a 429 so that another account or
model of the group is asked; 0.2.115 took it for the length past 600,000
characters. A 4011 with `[U001]` is taken as the length, as others report it.

A host still on 0.2.82 or older answers the same 4011: it needs this
release or newer. Magpie holds a plugin's automatic update while requests
keep going through the plugins (up to 12 hours); Update on the Plugins page
is a user-asked update and is never held (plugins#2905).

The task's body is sealed as the client seals it: AES-256-GCM under the
client's key with its first 8 bytes XORed with a random salt (sent hex as
`X-Request-Pin`), the request time in seconds (`X-Requested-At`) as the
additional data. The conversation goes as one prompt, the system's words at
its top, the tools as an MCP server named `client`; a call comes back as
`run_mcp` and is unwrapped to the tool the model called. Up to 0.2.95 the
system's words went as an always-applied rule (`raw_rules`), which Trae
leaves out when it is long: a contributor measured on Trae CN that 70,000
characters arrived and 90,000 didn't, so a coding agent's system prompt, or
Claude Code's auto-mode rules, never reached the model (plugins#3011,
0.2.96).

The task is an agent of Trae's own, whose prompt teaches the model Trae's
built-in tools as well, so a model may call one that the agent asking never
declared: `Task`, again and again, where DeepSeek Harness has `subagent`
(0.2.89). A call to an undeclared name is read back as the declared tool it
plainly is: the one whose name differs only in case or punctuation, if it
takes the very same arguments (`Read` for `read`), or for `Task` the one tool
that starts an agent knowing only its prompt (never a fork, and neither when
there are two), `query` going to `prompt`. Trae's own agent type and reply
language are left out where the tool has no place for them. Any other call,
or one missing something the tool requires, goes on as the model made it.
0.2.89 to 0.2.93 also ended a prompt with tools with a note naming them and
telling the model to call one through `run_mcp`. 0.2.94 sends no such note:
models were reported to read it as part of the conversation and repeat it in
their reasoning, and it contradicted a client whose own prompt says to call
its tools directly. DeepSeek Harness in PTC mode then kept making calls Trae
refused, until the turn failed with `consecutive invalid tool call 5 times`
(plugins#2956). The tools still go as the MCP server `client`, and a
`run_mcp` call is still unwrapped.

Since 0.2.94 the task's answer is the client's own turn only (plugins#2965,
#2966). The task runs its own loop in the same stream: a discovery step that
loads the client's tools (`ToolSearch`, then `DeferExecuteTool`), sub-agents
(events carrying `parent_agent_run_id`) and tools its cloud runs itself
(`require_local_execution` false). Their thoughts and reasoning were read as
the answer's, and their calls were passed to the client as calls to tools it
never declared. `visible()` now drops the sub-agent events and holds a short
thought after a user or tool step until the next `history` event says whose
it is: a `ToolSearch` step's goes with its reasoning, a `DeferExecuteTool`
step keeps only its thought text. Calls the cloud runs itself, calls to
Trae's own loop tools (`ToolSearch`, `DeferExecuteTool`, `Agent`,
`SendMessage`, `new_context`) and a `run_mcp` for another server than
`client` aren't passed on. What is hidden was still written by the model and
counted by Trae: it stays in the turn's usage. The reading is ported from
trae2api-hub (MIT, see THIRD_PARTY_NOTICES.md). @michaelliunsky reports one
turn on one Trae CN account in which 0.2.93 passed on 1,048 characters of
the discovery step's reasoning and this reading none; we tried it on
recorded and made-up streams only.

A declared tool is now labelled with its own name (`full_label`, the name
the model sees when it discovers the client's tools), which is the name the
flattened history's calls carry. Only a declared tool named as one of Trae's
loop tools (`Agent` and `SendMessage` in Claude Code, `new_context` in
Codex) is labelled `client_<name>`, and a call by that label reaches the
declared tool. Before, every tool was labelled `client_<name>`, a different
name from the one the prompt and history gave (plugins#2956, #2966). A bare
`Agent` or `SendMessage` is the client's too when the request declares that
tool, the call has arguments it takes and the turn makes no other call.
Since 0.2.126 so is a bare `ToolSearch` or `new_context` the turn ends on
(plugins#3233): Trae answers its own and goes on, so one with no result and
nothing after it is waiting for the client.

A model may also write its call as the answer's text (plugins#2962). It is
read as the chat path reads one, as the text streams: a call in DeepSeek's,
Anthropic's, Qwen's or Trae's own tags becomes a call, one in a code fence,
in backticks or in a block quote stays text, and so does a plain `<invoke>`
of a tool the request doesn't declare, and everything when the request has
no tool to call. A whole call of a declared tool written out with none of
those marks round it can't be told from a real one, and is taken as one.

Users reported on 2026-12-26 that Trae CN answers 4011 to the task as well.
0.2.94 doesn't change that.

Trae Global and enterprise seats don't use it.

The task takes an image only uploaded, so the plugin uploads it first, as the
same account (0.2.92, plugins#2836): `get_resource_upload_url` on the billing
host says where, the bytes are PUT there with the key it gave, and
`commit_resource_upload_result` says it is there. The task is then asked with
the image's id, and the prompt says `[Image #N]` where the image stood. That
is done for the user's newest images, which stay through the tool calls made
for them, and for those that came since the model last spoke, a tool's result
too; any earlier one goes as a placeholder line. An id is kept an hour, so an
image sent again isn't uploaded again. Only a PNG, JPEG, WebP or GIF sent
inline is uploaded. A turn that asks about an image given as a link, or whose
upload fails or takes over 30 seconds, is left to `llm_utils_chat` as before,
and the account's other chats still go to the task first. The calls are those
of the MIT-licensed trae2api-hub, tried on two accounts by @changjun-zheng;
**this plugin's own code hasn't been tried on a real account**.
The task may answer one turn with several calls to the model, each with a
`token_usage` of its own whose prompt holds what the turn has written so far.
The turn's prompt, and what the cache read of it, are the first call's; its
reply and reasoning are all the calls' together (plugins#2860, 0.2.88; the
last call's alone went on before).
The task's stream always says nothing was read from the cache. What a turn
really read, and its credits, are in Trae's session usage under the task's own
random session id, so the plugin reads them there once the answer is done,
waiting up to 3 seconds for them (0.2.93, plugins#2904, measured by @Xzz13: 99%
from the cache on a second turn). A turn of several calls is booked there with
all their prompts, so its cache is taken at the first prompt's share.
`MAGPIE_TRAE_DEBUG=1` logs each task asked, how it answered and how its reply
ended.

### Trae CN's v5 channel (0.2.98)

From 2026-12-26 04:41 CST Trae CN answers 4011 `access_rejected [U002]` to
both v3 endpoints — `llm_utils_chat` and `create_agent_task` — on every
account reported (plugins#2998), while its own app keeps chatting on the same
account. The 3.4.44 app chats on `POST /api/agent/v5/generate` (the billing
host `api5-normal.mchost.guru`), with its body sealed as the agent task's
is: AES-256-GCM under the client's key, its first 8 bytes XORed with a
random salt sent hex as `x-request-pin`, a 12-byte nonce, the request time
(`x-requested-at`, seconds) as the additional data, and the body
`base64(nonce || ciphertext || tag)`. v5 takes no `X-Helios` / `X-Medusa`;
it checks the app version headers (`3.4.44`, code `20261222`) — a wrong pair
is `500 5900000`.

So a `trae-cn` chat is now asked on v5 first (`v5bridge.mjs`); the
conversation goes as one user message in an agent-run envelope captured
from the 3.4.44 app (`v5template.json`; the account, prompt, time, model and
tools are filled in per request). `reasoning_effort_level` takes `light` /
`high` / `extra_high` for low/minimal, medium/high and max/xhigh; the
client's tools go as the MCP server `client`'s deferred tools, which the
model loads through `ToolSearch` and calls through `DeferExecuteTool`. The
`available_tool_list` holds those two names plus placeholder slots up to 16
entries, as on the task, since fewer than 10 are refused with 4011 (`U002`),
and a call to a placeholder slot is dropped (0.2.121). The
bridge answers each `ToolSearch` round itself and continues the turn with
the stream's `context_id` and `history_id_list`, and unwraps the calls as
the task's are (0.2.98). Text and reasoning reach the agent as their deltas
arrive. A round that reasoned and stopped with no answer text and no tool call
is asked again on the same conversation with a follow-up user message, at most
three times (0.2.100), instead of ending as an empty reply. With tools
declared, the prompt ends with the two-step `ToolSearch` -> `DeferExecuteTool`
form: v5 refuses a tool called by its bare name without a `tool_call_delta`
(only a `Tool's name X is not available in given tool list` result in the next
history, finish `tool_calls`), which reached the agent as a stop with no tool
call. A round refused that way, or a `tool_calls` finish with no call parsed,
is asked again on the same context with that reminder, at most twice (0.2.100).
A model can also write those two calls in its text, as `<tool_call>`, `<invoke>`
or DeepSeek's blocks or as the prompt shows them (`1. ToolSearch({…})`). They
are read as the calls they are: a written `ToolSearch` is answered on the same
context like a native one and a written `DeferExecuteTool` is unwrapped, unless
the request declares a tool of that name. Before, the client was handed a
`ToolSearch` it doesn't have (#3103, 0.2.108). A native call to either is the
client's own too when the request declares it with the argument the call uses
(`tool_names` for `ToolSearch`, `toolName` for `DeferExecuteTool`): it is
passed on as it is, so a client with its own deferred-tool pair (WorkBuddy's,
for MCP tools its agent cli runs only through them) runs them itself, under
the name it declares (Codex's `tool_search`). That pair takes the very
arguments the prompt asks for, so the tool named decides (#3239, 0.2.128): one
the request declares is loaded in the client already, whose pair only answers
"call it directly", which Trae refuses, and every turn went round that until
the step limit. Such a call is Trae's step; one naming any tool the request
doesn't declare, or only words to look for, stays the client's. Before,
a native `DeferExecuteTool` was unwrapped to the tool it named, which for a
deferred MCP tool failed in the client with `Tool … not found (deferred:
false)` (2026-12-31, trae-cn/DeepSeek-V4.1-Flash-1214-max). A model that writes
only the search three times ends as an error. In a code block or inside a
sentence the prompt's form stays text. The v3 agent task unwraps a written
`DeferExecuteTool` too, and drops a written call to another of Trae's own loop
tools, as it does a native one.
v5 routes by the agent the request is asked as (`solo_agent`, `chat_v3`,
`solo_work_lite`, …): a model the request's function refuses with `500 5900000`
is asked as the next function that lists it, `solo_agent` first. A host that
answers `404` to `v5/generate` still gets its v3 `llm_utils_chat`, and isn't
asked on v5 again in that turn.

An enterprise's built-in model (`config_source` 2) is in its tenant's list,
which `api5-normal` doesn't have. It is asked on v5 of the seat's console
(`console.enterprise.trae.cn`) by its bare `config_name`, with
`config_source: 2`, `is_custom_model: true` and its `provider` on the agent;
asked as a preset it was `500 5900000` through every function (#3042,
0.2.101). A preset on the same seat is asked as before. A refusal names the
host v5 was asked on.

The tools a request offers are the ones it declares, only the named one when
`tool_choice` names it, and none with `"none"`. A `DeferExecuteTool` call for
a name that isn't declared goes back to the agent under that name, never as
a tool with a similar one. When a model writes a schema type fragment into
`toolName` (`bash" type="number"`), the exact leading identifier still
resolves to a declared tool, while a non-declared one is never loosely
matched (0.2.130); the prompt's tool rule also asks for exact `toolName`
values and complete object items in arrays. `max_tokens` isn't sent on v5.

A `tool_call_delta` piece can also be its own JSON object whose arrays are
index-aligned diffs (`{}` placeholders for items already sent before the one
still being written, string fragments for that one). `mergeV5Value` merges
arrays by index rather than replacing them, so an `AskUserQuestion` call keeps
every question and option (whole, not left with `{}` placeholders) and a
multi-name `ToolSearch` keeps every name in `tool_names` (#3075, 0.2.105).

Pictures go up to Trae's store as the agent task's do (above), once a turn,
and the message names them by id. When one can't go up, none is sent and the
text says at each place that there was an image the model can't see.

A turn that makes no progress for 120 s — only `progress_notice` or silence —
ends with a `400` `V5_STALL` instead of holding the request open;
`MAGPIE_TRAE_V5_STALL_MS` overrides the wait. Two hidden entries,
`Doubao_1_6` and `doubao-for-auto`, are aliases of `Doubao-Seed-Code` and
are asked as it; seven hidden entries that are not chat models (auto-routing
channels and sub-agent models) are no longer listed.

v5 compacts a prompt past ~190k input tokens, and refuses with `4026` "no
consumed history prefix available for compaction" when the request has no
server-side history — as a flattened v5 turn never has. The bridge keeps a
flattened prompt under 180k input tokens (`MAGPIE_TRAE_V5_INPUT_TOKENS`
overrides it): the oldest turns are dropped, the first message kept beside
the newest unless it alone takes a quarter of the room, and a single message
over the budget keeps its tail beside the system's text. The model is told that earlier messages, or
the start of the message, were omitted. `4026` answers `400`, not a retried
`502`.

A v5 turn carries `token_usage` like the task's, and its settled record is read
too, by the turn's own `user_message_id`: its `conversation_id` is made fresh
for every request, so it names no record. That record is where the turn's
cache read and credits are — v5's `token_usage` answers
`cache_read_input_tokens` 0 while Trae bills the turn at its cache price — so
the hit rate and the credits a v5 turn reports come from the record, as
v3's do (0.2.99).

A v5 user turn's first request (`user_message`) and its continuations on the
same server context (`tool_results`, `user_followup`, 0.2.106) reuse one
`user_message_id`, and Trae's record for it accumulates over the turn. Since
0.2.124 the bridge tracks that record's baseline from the first request on
(reported whole) and reports each continuation's delta (`turnBilling`'s
`track`), so summing a turn's steps matches the turn's settled total instead of
repeating its running total on every step.

A model the plugin's list gives the Max window — a `-max` variant, or a base
entry measured serving it (`WIDENED`) — is asked in it: the agent's
`mode_type` 2, and `after_compaction: true` so v5 doesn't compact a
conversation it has no history for; its flattened prompt may then use up to
520k estimated tokens instead of 180k (at 0.4 a character that stays under
v5's 1,500,000-character single-message cap, `4044`). Measured on
deepseek-v4.1-flash-1214-max: 473,682 prompt tokens answered in one request,
and 291,020 for a 1.5M-character prompt earlier.

A conversation's v5 context is kept between turns: the bridge remembers the
stream's `context_id` and `history_id_list` per conversation (in memory, 30
minutes, the 64 most recent; keyed by account, conversation, model, function
and Max flag) and asks the next turn as a continuation — the trailing tool
results as `tool_results`, or the new user message as `user_message` —
instead of flattening the whole transcript again. A continuation is taken
only when the transcript still matches what the context was built from (a
digest of the system/developer messages, the turns already sent and the
declared tools), when the turn in between is the reply the model gave (its
text and tool calls), when every tool result answers a call of that reply
and every call has its result, and when what is new carries no picture;
otherwise the turn starts fresh. The context stays on Trae's side and grows past one request's
budget: 220k -> 437k -> 655k -> 872k prompt tokens were answered in a row on
one conversation. ~1.09M ends `compaction_required`: the stored context is
dropped and the turn answers `400` (`V5_COMPACTION_REQUIRED`), so the client
compacts instead of being handed a quietly truncated transcript. A
continuation the server no longer knows (an error before any output, or a
non-2xx) is asked again with the whole transcript; a turn that starts fresh
starts the conversation's state over, so no old history ids are carried on.
A `history` entry with `replaces_history_ids` drops those ids from the list.

A turn the client cancels mid-stream (the request's signal aborts before
the turn completed) sends `POST /api/agent/v5/stop` with the stream's
`context_id` and `action: "cancel"`, so v5 doesn't keep generating (and
billing) the run on its side.

With tools declared, the reasoning of a ToolSearch round is held back and
dropped when the round only searched (as the agent task's `visible()` does);
a round that answers or makes the client's call sends its reasoning, and a
long or slow stream (4096 characters, 2 s) goes out at once. Events carrying
`parent_agent_run_id` are another run's and are skipped.

### The two Trae CN channels are Plugin options (0.2.112)

Since 2026-12-29 Trae CN answers 4011 `access_rejected [U002]` on
`v5/generate` too, on every account reported, while its desktop client keeps
chatting (plugins#2998). The 3.4.46 client's own chat is
`POST /api/agent/v3/create_agent_task` with a flat body, and that task still
answers 200 an account v5 turns away. The task also refuses a request whose
tools are too few: since 2026-12-26 it answers 403 `4011 access_rejected
[U002]` when `available_tool_list` holds fewer than 10 entries (upstream's
probe: `dsh-our-free-model`'s `trae-agent-v3.ts` and plugins#2998). Before,
`v3Body` sent an empty list, so every turn the task was asked refused.

Both fixes are here:

- `v3Body` pads the task's tool declarations to 16 entries, the client's
  own tools first and `__trae_client_tool_slot_N` placeholders after them,
  and sends every name in `available_tool_list` as `client_<name>`; a
  declared tool keeps its own `full_label`. The placeholders are named as
  reserved protocol slots; a call to one is dropped (`v3Parts`), and a turn
  that called nothing else ends as a plain answer.
- `agent_v3` and `agent_v5`, the two switches in the provider's **Plugin
  options** (magpie's `auth.options`), both on by default. `agent_v5` off
  skips `v5/generate`: `llm_utils_chat` is asked first and, on 4011, the
  agent task when `agent_v3` is on. `agent_v3` off keeps the task out of
  the fallback and the task-first hour after a 4011. The chat path itself
  is unaffected by both.

Verified on a real Trae CN account on 2026-12-30 (0.2.111 + these changes):
`trae-cn/deepseek-v4.1-flash` answers 200 through the gateway with both
options on (v5 answers 4011, the agent task answers), with `agent_v5` off
(task first), and answers 429/4011 with both off; a direct task request
with the padded list answers 200 on all four signed-in accounts. With the
values cleared (`magpie plugin options … off`) both options read on and
the chat answers 200.

### When an ask doesn't become an answer

An ask that never becomes an answer is asked again, up to three asks
(0.2.74). That is the fetch throwing before it reaches Trae (no route, a
connection reset, a socket closed under it), Trae's own edge answering
502/503/504, or the answer's stream staying quiet through its head wait
before writing a single event. None of the three is a word about the account
or the model; all three come and go on Trae's side. The waits between asks
are 400 ms and 1200 ms, with a little jitter so two agents that met one
failure don't come back on the same millisecond, and the agent cancelling the
turn cuts them short.

The retried ask is the same request — same `session_id`, same tools, same
pictures — so Trae reads the attempts as one conversation. That is why it is
asked again rather than started over: a fresh `session_id` per attempt is
what Trae's usage detail shows as extra rows, and what its rate limit counts
against the account. A 429 is never asked again: that is the account's own
rate limit, and coming back at it is what builds the run of 4011 that the
plugin reports as a long refusal rather than a short one.

An ask whose stream wrote its first event is never asked again. From there
the agent is reading one answer, and a second copy is that answer twice — and
a turn Trae bills twice — while half a reply followed by a whole one is worse
than the break. A break after that point ends the stream with its error and
`[DONE]`, as a failed reply always has.

Two waits bound a body that stays open with nothing in it, which was
otherwise a turn that never ended: `MAGPIE_TRAE_STREAM_HEAD_MS` (300000) for
the answer to start, and `MAGPIE_TRAE_STREAM_IDLE_MS` (120000) between events
once it has started. The answer to start is two waits of that length, one
after the other: the headers (on the request itself, since no read of a body
can see headers that never come; a cut reply's next ask is held to this too)
and then the first event. The header wait is over the moment the headers are
in — an early `token_usage` inside it is followed by the answer under this
same length again, so a body that has started is not cut by a timer meant for
headers that never came. Only a wait that runs out before anything was read
is asked again: one that runs out after an event — a `token_usage` on its
own, say, which the first read goes past — ends the turn saying "the answer
stopped", and a break after the answer started ends it as it always has. A
wait that runs out lets the connection go. 0 turns either off, and the answer
is then read to its own end as before.
`MAGPIE_TRAE_ASK_TRIES` (3) bounds the asks; 1 turns the retries off. With
`MAGPIE_TRAE_DEBUG=1` each retried ask's line says what became of the one
before it.

## Renewal

Trae CN (since 0.2.3) renews the JWT as its clients do, bound to the
account's device:

- **Where:** `POST api.trae.cn/trae/api/v3/oauth/ExchangeToken`, with the
  refresh token, the device (`DeviceInfo`: its id, machine id and public
  key) and a `DeviceProof`.
- **The device key:** an ECDSA P-256 key pair made for each account at
  sign-in (or at the first renewal of one signed in before 0.2.3), kept
  with the sign-in.
- **The proof:** the key's ECDSA-SHA256 signature (base64) of
  `POST\n/trae/api/v3/oauth/ExchangeToken\n{ClientID}\n{RefreshToken}\n{Timestamp}\n{Nonce}`.
- **As whom:** TRAE SOLO CN (`en1oxy7wnw8j9n`, `SOLO_PC`) first, then
  Trae CN's IDE (`ono9krqynydwx5`, `IDE_PC`).
- **The refresh token:** kept; this renewal doesn't spend it.

A token the sign-in page gives is renewed this way at once. When Trae
turns the device-bound renewal away, the plugin renews as before 0.2.3.

Trae Global, and Trae CN as a fallback, renew at the realm's auth host's
`/cloudide/api/v3/trae/oauth/ExchangeToken` (`api.trae.cn`,
`growsg-normal.trae.ai`). There Trae issues a new refresh token each time
and spends the old one, so only one renewal runs at a time.

magpie renews the JWT ten minutes before it ends (`refreshLead`) through
`auth.refresh`. Each request also checks it, two minutes before the end, for
OpenCode.

**The refresh token's own end (0.2.68).** A lapse exactly at the JWT's
14-day end fits a refresh token that ends sooner, and it fits just as well a
refresh token another client's renewal ended — which only shows when magpie
first renews at the JWT's end. So the sign-in's refresh-token end is now
read from the callback (`refreshExpireAt`) and from a renewal's answer
(`RefreshExpireAt`), kept with the sign-in (`refreshExpiresAt`), and a
request renews before it when it falls first, though the access token still
has days left. The lead is a day (`REFRESH_LEAD_MS`), but never more than
half the life the last renewal gave, so a refresh token that lives under a
day renews at its halfway point rather than on every request. That lead is
kept with the sign-in (`refreshLead`) too, so a second magpie process, or a
restart, renews at the same point instead of once more on its first request.
A renewal gives a fresh pair, so its end moves ahead and nothing renews
again at once. A device-bound renewal (Trae CN's own) keeps the refresh
token, so its end can't move: once it was renewed for that end, the end
isn't due again for that token (`refreshEndSettled`, kept with the sign-in
like `refreshLead`), or every request would renew until it passed. A new
token, or an end that moved later, clears it — including through magpie's
own renewal, since `auth.refresh` always sends the flag. An answered end
that isn't in the future is read as unknown (`0`), like a missing one, so a
past end can't renew on every request. A renewal that was due only for the
refresh token's end, refused while the JWT still has life, serves the
request with that JWT and doesn't spend the refused token again: the
sign-in prompt is left to the JWT's own end, as before. Once this ships, a
reporter's stored `refreshExpiresAt` against the JWT's `exp` settles which
of the two it was (plugins#2247).

The account is marked for a new sign-in in these cases:

- the refresh token is turned away;
- a request is answered 401, or with a code that means the sign-in lapsed:
  1001 for both realms, and 20101 for Trae Global. An enterprise seat of
  Trae CN is not marked when its console still reads the seat's allowance
  with the same token: Trae then refuses the chats, not the sign-in
  (plugins#3086).

Trae signs other clients out of an account when its token is renewed. The
IDE may therefore ask you to sign in again after magpie renews.

## Errors

| Trae's answer | What the agent gets |
| --- | --- |
| 401 / code 1001 (both), 20101 (Global) | 401, and the account is marked for a new sign-in |
| 401 / code 1001 from v5 for an enterprise seat of Trae CN (0.2.104, plugins#3086) | the same request asked once on the console's `llm_utils_chat`; when that answers, the seat's requests for that model go there first for an hour. When it is turned away too and the console still reads the seat's allowance, a 403 saying Trae refuses the account's chats and that signing in again doesn't help; the account is not marked |
| code 4008 / 1005 / 4011 (quota, plan, rate limit; both) | 429 |
| Trae CN's 4008 once the account's credits page, read the same Beijing day, has no pack with credits left (0.2.82, plugins#2765) | 429 with Trae's words, `(code 4008)` and `resets_at` in the error: the next 00:00 Beijing time, when the day's check-in can give credits again. magpie rests the account until then instead of asking it every 15 minutes, and asks it again sooner when a reading finds credits (a check-in, a pack bought) |
| Trae CN's 4011 from `llm_utils_chat` while the agent task refused the same request with a code of its own (0.2.85) | the task's words and code, as a 502 or Trae's status, saying it was asked of the agent task and that `llm_utils_chat` answers the account 4011 |
| Trae CN's 4011, on every request of an account for 30 minutes with nothing answered between, or on its first request after 30 minutes with none asked (0.2.72) | 429 saying how long, that it isn't a short rate limit, and what others found (the app works, a new sign-in doesn't help; plugins#2409), with `Retry-After: 1800`; before that, Trae's words and `(code 4011)` |
| Trae CN's 4011 with the words `access_rejected` (0.2.97, #2998) | 429 at once saying Trae CN answers this to requests that don't come from its own app, that it isn't a rate limit, and that signing in again or another Trae CN account didn't help; `Retry-After` is 30 minutes, so a group moves on to its other providers |
| code 1005 naming a plan (`extra` `{"plan":2}`), from any function | 403 "the model … is not available to this account's plan", naming the account's plan, the plans the model is on, up to six models the plan has, the code, the model and the functions tried; the model is left out of that account's list |
| Anything else | Trae's message and code, as a 502 or Trae's own status. A chat's refusal with no message but an `extra` names the `extra` instead (its first 300 characters, 0.2.77, #2701): a code the plugin doesn't know (Trae CN enterprise's 4227) is an error, not a reason to move the seat onto the gateway |

### Seeing what is sent

Start magpie with `MAGPIE_TRAE_DEBUG=1` in its environment and each chat
request writes two or three lines to magpie's log (`app.log`, and the
terminal or `docker logs` when magpie runs as `magpie serve`):

- `trae debug: request <id> POST <url> <body>`: the body the plugin sends
  Trae's `llm_utils_chat`, `max_tokens` and `enterprise_custom_hyper_params`
  included. Each message is only its role and length, each tool only its
  name; the headers, which carry the sign-in, are never written.
- `trae debug: request <id> answered <status> <content-type>`.
- `trae debug: reply <id> trae_finish=… usage=… calls=… finish_sent=…`: the
  finish Trae gave (`""` is Trae's "stop" or none), its usage, the calls
  Trae gave, `cut_calls=N` when N of them were cut and not sent, and the
  finish the agent was sent.

An enterprise model asked at its own endpoint (0.2.53) writes
`trae debug: request <id> POST <base_url> direct ak_chars=<n> <body>`: the
`ak`'s length only, never the `ak`. Any other request goes to Trae, whose
cloud asks the enterprise model's gateway, so that body is not in magpie's
log.

## Usage

magpie's usage card shows the account's plan and allowance, from whichever
page the realm bills on:

**Trae CN** — the credits page:

- **Source:** `api.trae.cn/trae/api/v2/pay/ide_user_ent_usage`.
- **What it adds up:** each entitlement pack's `credits_limit` (-1 means
  unlimited) and what the pack has used.
- **What it shows:** one Credits window: the credits used of the packs'
  total, with the share, which magpie shows as used or left like
  WorkBuddy's.
- **Packs that end later (since 0.2.91):** the window's reset is the
  soonest end of a pack with credits left, and it says how many credits are
  in packs that end after it (`outlasts`). magpie's Use before expiry then
  hurries only the credits that end first; it took all of them as lost at
  that end before (plugins#2910). A pack that names no end isn't counted.
- **Free credits (since 0.2.70):** the window says `free` while a live pack
  with credits left was given for nothing: Trae charged nothing for it
  (`charge_amount` 0, as the monthly 每月登录赠送 pack and each 签到奖励
  reward are) and it is no paid plan's own pack. A magpie group spending
  free quota first then spends the account first, whatever its plan.
- **No credits left (since 0.2.82):** with packs listed but none holding
  credits that hasn't ended, the window's reset is the next 00:00 Beijing
  time, when the day's check-in can give credits again (plugins#2765). A
  reading after a check-in or a pack bought names a later reset, so magpie
  reads the window started again.

**Trae CN, an enterprise (SaaS) account** — Trae's enterprise console, which
bills in yuan rather than in the credits the consumer page counts. The
console's callback names its host bare (`console.enterprise.trae.cn`);
since 0.2.54 that is read as https, and an enterprise sign-in that names no
usable host keeps its console. A seat kept with no host before then (its
token's scope is `saas`, at its top or, since 0.2.55, under `data`) is read
as its console's with no new sign-in (plugins#1516):

- **Source:** `console.enterprise.trae.cn/trae/gtm/tob/api/v1/config/get_personal_quota`
  for the allowance and `…/get_user_model_usage` for the spend, both POST
  with an empty body; `…/get_personal_core_data` for the period's
  `ResetTime` and, when the pay-as-you-go quota is a real one,
  `PayAsYouGoUsed`; and the consumer credits page above for the credits row.
- **What it adds up:** the seat pool in yuan (`seat_pool_currency_quota`;
  the console's pay-as-you-go sentinel is no limit), and the models' own
  `total_cost_currency` summed — the console gives no total of its own. A
  `paygo_currency_quota` below that sentinel is a second allowance (the
  core page's `PayAsYouGoTotal` stays 0 and is not the limit); what was
  spent of it is `PayAsYouGoUsed`. A pool left at the sentinel is no
  allowance, but a real `PayAsYouGoUsed` beside it is a spend of real money
  all the same — measured 12-29 on a tenant whose seat sat still while its
  requests burned ¥268.36 of pay-as-you-go — and since 0.2.111 it is a row
  of its own. The console answers an empty body with
  the current period's spend, which is what the pool resets on; a real
  account's sum matches its usage page. Only the account's own seat is
  counted: an administrator's answer carries every seat in the tenant.
- **What it shows:** a Seat Usage window, `¥used / ¥total` and the
  share, resetting when the console says the period does, then a
  Pay-as-you-go window — the allowance and its share when
  that quota is a real one, the
  spend alone when the pool is the sentinel and is being spent — then a
  Credits window of the
  consumer page's allowance, marked `aside`. A spend page that fails
  leaves the seat row saying `? / ¥total` rather than reading as nothing
  spent; a pay-as-you-go figure the core page does not give says
  `? / ¥total` the same way.
- **Which accounts:** the sign-in named `console.enterprise.trae.cn` as the
  account's host. A personal account, and any account whose usage pages
  answer nothing, is read as before.
- **Why both:** the consumer page answers an enterprise account too, with a
  credits allowance that real calls have been measured not to touch — two
  calls through magpie moved the console's spend by ￥0.0002 each and left
  the credits at 4.4 of 4700. The seat pool is what a request spends, so
  the credits row is `aside`: magpie shows it without routing on it. Whether
  the credits are a fallback the seat pool exhausts first is not known — no
  account has spent its pool to find out. A failure on the credits page or
  on the period leaves the seat pool standing.

**Trae Global** — the dollar billing's entitlements:

- **Source:** `POST api-sg-central.trae.ai/trae/api/v1/pay/user_current_entitlement_list`
  (a US account asks `api-us-east.trae.ai`).
- **What it adds up:** the pack's allowance in dollars
  (`basic_usage_limit` plus `bonus_usage_limit`) and what was used of each
  (`basic_usage_amount`, `bonus_usage_amount`).
- **What it shows:** one Dollar Usage window, the dollars used of the
  allowance, resetting when the pack ends.

**Trae Global, an enterprise (SaaS) account** — the international
deployment's own enterprise console, which bills in dollars:

- **Source:** `console.enterprise.trae.ai/trae/gtm/tob/api/v1/config/get_personal_quota`
  for the allowance, `…/get_user_model_usage` for the spend and
  `…/get_personal_core_data` for the period, all POST with an empty body —
  the three pages Trae CN's console has.
- **What it adds up:** the seat pool (`seat_pool_currency_quota`; the
  console's pay-as-you-go sentinel is no limit) and the models' own
  `total_cost_currency` summed.
- **What it shows:** one Seat Usage window, `$used / $total` and the share,
  resetting when the console says the period does, and a Pay-as-you-go
  window when that quota is a real one or is being spent under the
  sentinel, as on Trae CN. The international
  realm has no consumer credits page, so there is no credits row.
- **Which accounts:** the sign-in named `console.enterprise.trae.ai` as the
  account's host. Any other account is read as before.

**Not verified.** No international enterprise account was available to try
this against, and `console.enterprise.trae.ai` answers another realm's token
with 请先登录 — exactly as it answers no token at all, so whether it refuses
the token or wants a console session of its own is not known either. What
the paths and fields are was read off the international console's own build,
which names `seat_pool_currency_quota`, the models' `total_cost_currency`
and `ResetTime` as Trae CN's console does; whether such an account's console
answers at all is not known. The Trae CN path above is the one that has been
run against a real account.

Because that is not known, this console is not allowed to mark the sign-in:
its 401 is reported as the read's error and the account stays signed in,
where Trae CN's console — measured to take the IDE's own token — does mark
it. A console that wants a session of its own would otherwise mark every
international enterprise account expired, and signing in again would not
clear it.

A 200 carrying an error code is shown as Trae's own message rather than as
an empty answer.

A read with no error was made with the token requests send, so it says the
sign-in works (`signIn: "renewed"`): a "sign in again" mark magpie set
before, from a request's 401, goes (0.2.79; before, the account stayed
signed out in magpie while its usage read fine). A working chat reply on
Trae's own endpoint says `X-Magpie-Sign-In: renewed` as well (0.2.80,
plugins#2749); a failed reply, or a direct enterprise-model endpoint using
its own key, leaves the mark as it is. A failed read leaves the mark as it
is, and so does an enterprise read where one of the console's other pages,
or the credits page, turned the token away.

## Daily check-in

Trae CN gives credits for a daily check-in (每日签到); Trae Global has no
such page, so this is CN only. magpie can press it
once a day for each account (Settings, or the switch on the usage card),
through `auth.checkin`: `claimed` when the status says today's is in after
the claim, `done` when it said so before it, `inactive` when the page is
disabled, `ineligible` when the claim answers 9095 (this device has
checked in today) or 9074 (Trae did not take it for this account's
device) or answers code 0 while the read-back still says the day is out,
and `failed` for a turned-away sign-in or any answer that got nowhere,
which is tried again later that day. An `ineligible` is the day's answer:
magpie asks that account no more until tomorrow, and only reads its
status.
It asks Trae CN's own pages through
this plugin's fetch, which sends them as the account, as Trae CN's IDE
(3.3.104) sends them: its Cloud-IDE-JWT (renewed first when near its
end), its device (`x-device-id`, `x-device-brand`, `x-device-type`,
`x-os-version`, `x-app-version`) and a client's User-Agent (TRAE SOLO
CN's Electron shell). Since 0.2.1: Bun's own User-Agent and the chat's
headers got 9074 「当前参与用户太多，请稍后再试」 every time
(yetone/magpie#808). Since 0.2.3 the JWT is also bound to the device (see
Renewal): a JWT renewed at `/cloudide/…` carries no device, and the claim
answered it 9074 even with the client's headers.

- **Status:** `POST api.trae.cn/trae/api/v2/ug/checkin_credits/status`,
  body `{"req_source":1}` (magpie's `{}` is sent as that): `enable`,
  `checked_in`, `credits`.
- **Claim:** `POST api.trae.cn/trae/api/v2/ug/checkin_credits/claim`,
  the same, only while it is on and today's isn't in.
- **The device, when Trae CN's own client is here (0.2.14):** the
  account this machine's Trae CN desktop client is signed in as checks in
  on the client's own device, the one Trae's device service registered:
  `x-device-id` is the id in the client's
  `globalStorage/storage.json` key `iCubeAuthInfo://icube-dc:<id>`,
  `x-device-type` and `x-os-version` are this machine's, and no
  `x-device-brand` is sent. The account is matched by the `userId` in the
  client's sign-in (`iCubeAuthInfo://icube.cloudide`, plain JSON or the
  client's fixed codec, as dingminhua/dsh-connect-trae reads it). The file
  is only read: nothing in it is written, and the client's token is never
  used. On one account the client's claim went through while the
  plugin's, on its own device, got 9074 (yetone/magpie#808, #1920); that
  this header is what changes it hasn't been tried on a real account
  yet. Every other account keeps its own device, and a file that can't be
  read or made out, or holds no single device, changes nothing.
- **Every profile is read (0.2.21):** a machine can hold more than one
  Trae CN client profile — the IDE's and TRAE SOLO CN's each write their
  own `storage.json`, and each names the account that profile is signed in
  as, with that account's device. So every profile is read and the one
  signed in as the account answers with its device, which is how two
  accounts can each check in on a real client's device. Before, only the
  first profile was read and it decided for all of them: a second
  account's own profile was never seen, and one profile signed in as
  someone else (or one file that didn't parse) hid every profile after it.
  A profile that isn't signed in as the account, or that names no single
  device, is passed over rather than ending the search. Files: macOS
  `~/Library/Application Support/Trae CN/…` and `…/TRAE SOLO CN/…`, Windows
  `%APPDATA%\Trae CN\…`, `…\TRAE SOLO CN\…` (or `trae-cn`), Linux
  `~/.config/trae-cn/…`, `…/Trae CN/…`, `…/TRAE SOLO CN/…`. The IDE's
  folder has been seen in a real install (macOS and Windows); TRAE SOLO
  CN's name and its `iCubeAuthInfo://` keys are read as the same client
  of the same realm writes them, which hasn't been checked against real
  files — harmless if they differ, since a folder that isn't there, or a
  key that isn't named, is simply not read. A client started with its own
  `--user-data-dir` is not found: there is no list of those to read.
- **Every other account's device (0.2.16, 15 digits since 0.2.30):** its
  own device id, in the shape Trae CN takes. Trae CN answered a claim on the
  plugin's 19-digit id 9074, while the same account and token on a
  16-digit id were taken (magpie-community/plugins#194). On 2026-11-05 it
  answered 16 digits 9074 too (plugins#709): with the plugin's own
  headers and body, the same token and account, seconds apart, the
  account's own 16-digit id got 9074 and a 15-digit one, even a random
  one nothing had registered, was taken — on three accounts, from two
  machines on two ISPs, and with wild-work's headers alike. So since
  0.2.30 every account checks in on a 15-digit id made from its own device
  id and uid (one already 15 digits goes as it is): the same id every day,
  never rotated, never starting with 0, and no other account's. Its chat
  requests and renewals keep the device it signed in with (15 digits and
  64 hex since 0.2.71; 16/32 since 0.2.16; 19/32 before): nothing measured
  asks for another there, and the device is bound into the renewed sign-in.
- **What comes back:** Trae's answer as it is. A 401 or code 1001 marks
  the account for a new sign-in. Code 9095 means this device has checked
  in today, and that holds for the day. Code 9074 means Trae did not take
  the claim for this account's device: its own words say the pool is busy,
  which two measurements do not bear out — the same account, token and
  headers were taken on a 16-digit id where a 19-digit one got 9074
  (plugins#194), and on 2026-10-23 the same account and headers were taken
  on a device id Trae had never seen while this account's own id answered
  9074. The message says so, and does not send people to Trae CN's app,
  which is not where the problem is. Signing the account in to a Trae CN
  client on this machine is the one thing seen to change a 9074, but it
  hasn't been tried on a real account, so it isn't named in the message;
  nor is it named when the claim already rode a client's device, where it
  would only tell the user to do what they did. The account's own device
  is never rotated: a 9095 is the day's answer, and a 9074 gets the one
  claim more below, on the one id made from the uid, and nothing after
  it. No account is given another account's device or its own client's
  device unless a client is signed in as that account.
- **A 9074 with no client here is claimed once more (0.2.29):** an
  account no Trae CN client on this machine is signed in as gets one more
  claim, at once, after a 9074, in the request that tools checking Trae
  CN accounts in with no client send: luckymiaow/trae-mate's (MIT), as
  iJetLi/dsh-providers-hub sends it too. Body `{}`, `x-user-region: CN`,
  User-Agent `VSCode 1.107.1 (TRAE SOLO CN)`, its market, LSCBD and
  session headers, and a 15-digit device id made from the uid alone
  (trae-mate's `device_map.rs`), with none of the IDE's device headers.
  On plugins#722 the account this plugin's claim got 9074 on checks in
  daily through providers-hub, and on plugins#709 wild-work, which also
  sends body `{}`, `x-user-region: CN` and a 15-digit id, had every claim
  taken first time, so its 8-second retry never ran: waiting is not what
  changes a 9074. plugins#709's bisect then found the id's length to be
  what decides (16 refused, 15 taken, headers and body changing nothing),
  and since 0.2.30 the first claim goes on 15 digits (above). This request
  is kept as the fallback, since it wasn't measured with a 16-digit id, and
  goes only once: a second 9074 is the day's answer,
  no other code is claimed again, and an account whose own client's
  device the claim rode is not. Not yet tried on a real Trae CN account.
- **Which device, said (0.2.25):** a 9074 or 9095 message ends with
  the device the claim went on: this machine's Trae CN client's, signed in
  as the account, or magpie's own for it, with how many client profiles
  were found and that none is signed in as the account. A client device
  that another profile, signed in as another account, also has is said
  too: both accounts check in on one device, which Trae takes once a day.
  No uid or device id is named. On plugins#436 two accounts shared one
  machine whose two profiles (`Trae CN`, `TRAE SOLO CN`) were both the
  first account's; it checked in and the second got 9074, which took
  running `clientDevice` by hand to explain. A profile started with its
  own `--user-data-dir` is not read, and there is no reason to: on
  2026-10-29 TRAE CN 3.4.4 (Windows 11) kept a second account's sign-in
  apart in such a folder but gave it the same device id as the default
  folder, and the client itself said 「本设备今日已签到」 for that
  account. The check-in is counted per device, so on one machine only the
  first account to check in gets the day's credits; the others' usage,
  models and requests are unaffected (plugins#436, closed as not
  planned).
- **A claim's code 0 is not the answer (0.2.22):** Trae answers a
  claim code 0 for one that registered nothing, so the status is read back
  after every claim and only a day that is in is reported as `claimed`.
  Since 0.2.22 one that isn't is an `ineligible` — the day's answer, not a
  `failed` to be tried again: a `failed` is retried with backoff for the
  rest of the day and each retry is another claim, which for an account
  Trae keeps answering code 0 would turn one claim a day into many, and a
  status that lags a claim that did land would read as not in once and
  claim again. Nothing is claimed again that day; the status alone is
  read, so a lag that catches up is still reported as `done`. The credit a
  claim granted is its `credits`, or its `extra_credits` when it names
  only that; Trae CN's claim usually names neither
  (`{"code":0,"message":"success"}`), and then the read-back's `credits`
  is the credit. The two are never added: the status carries
  `extra_credits` beside `credits` (100 and 100 on a real account) while
  the day gives 100.

Only `api.trae.cn`'s `/trae/api/` pages are sent this way; any other URL
that isn't a chat request is still refused (400). Needs 0.1.4 or later.
