# WorkBuddy

A [magpie](https://usemagpie.ai) provider plugin for **WorkBuddy**, Tencent's
desktop agent from CodeBuddy. It signs in to the plans of both of
WorkBuddy's builds, one provider each.

| | |
|---|---|
| Package | `@morning-start/magpie-workbuddy` (npm) · `morning-start/magpie-workbuddy` (GitHub) |
| Providers | `workbuddy`, `workbuddy-ai` |
| Runtime | magpie's Bun plugin host; the same files are an OpenCode 1.x and 2.x plugin |
| Hooks | `config`, `auth` (`methods`, `loader`, `usage`, `refresh`, `checkin`), `provider.models`, `chat.headers` |

This repository started as the community package
[`@magpie-community/opencode-workbuddy-auth`](https://github.com/magpie-community/plugins/tree/main/packages/workbuddy)
0.2.58 and is maintained here on its own version line. Upstream stays the
reference later fixes come from; [docs/UPSTREAM.md](docs/UPSTREAM.md) says
where this stands against it, and `node scripts/upstream.mjs` says what
upstream has that this has not.

## Contents

- [What it signs in to](#what-it-signs-in-to)
- [How to sign in](#how-to-sign-in)
- [Requests](#requests)
- [Models](#models)
- [Credits in magpie](#credits-in-magpie)
- [The free model's daily window (both builds)](#the-free-models-daily-window-both-builds)
- [When free models work but a credit model does not](#when-free-models-work-but-a-credit-model-does-not)
- [Not here](#not-here)
- [Daily check-in](#daily-check-in)
- [Use](#use)
- [Develop](#develop)
- [License](#license)

## What it signs in to

| Provider id | Build | API |
|---|---|---|
| `workbuddy` | WorkBuddy, the China build (CodeBuddy plan) | `https://copilot.tencent.com/v2` |
| `workbuddy-ai` | WorkBuddy AI, the international build | `https://www.workbuddy.ai/v2` |

The package exports `WorkBuddyAuthPlugin` (`workbuddy`) and
`WorkBuddyAIAuthPlugin` (`workbuddy-ai`). `opencode.mjs` is the OpenCode 1.x
face magpie loads; `opencode2.mjs` is the OpenCode 2.x one.

## How to sign in

- **Account (browser).** Opens Tencent's sign-in page for the build, the
  one WorkBuddy's desktop app opens. The plugin then asks WorkBuddy for the
  token every second until you're signed in, for 5 minutes at most. Nothing
  needs to be pasted.
- **Desktop's sign-in.** Uses the account WorkBuddy desktop is signed in
  to. Nothing is copied: the app's file is read on each request, and never
  changed:
  - macOS: `~/Library/Application Support/CodeBuddyExtension/Data/Public/auth/workbuddy-desktop[-ai].info`
  - Windows: `~/AppData/Local/CodeBuddyExtension/…`
  - Linux: `~/.local/share/CodeBuddyExtension/…`

  WorkBuddy 5.6 and later keep the sign-in encrypted, which only the app
  opens, so this way fails there and says so: use the browser sign-in.
- **API key** (since 0.1.37). A key made on the build's own keys page
  (`https://www.workbuddy.cn/profile/keys` for `workbuddy`,
  `https://www.workbuddy.ai/profile/keys` for `workbuddy-ai`), sent as
  WorkBuddy's own CLI sends one: `X-API-Key` and `Authorization: Bearer`,
  both the key, and `X-User-Id: anonymous_<the key's last 8 characters>`,
  to the same API as the other sign-ins. A key isn't renewed; a refused one
  says to check it. A key's credits are unknown (WorkBuddy's own client reads
  none with a key), and its models are `/v3/config`'s only for `ck_`/`pt_`
  keys, as the CLI asks; any other key keeps the list below.

- **Import from a file** (since 0.2.32; magpie with plugin imports).
  magpie's "Import accounts from a file…" takes WorkBuddy desktop's
  sign-in file (`workbuddy-desktop[-ai].info`, above) or a copy of a
  sign-in: JSON with its access and refresh tokens, as this plugin's
  `auth.json` entry, `accessToken`/`refreshToken` or
  `access_token`/`refresh_token`, alone, in a map or in a list. Each is
  renewed with WorkBuddy before it is added, as a browser sign-in is, so
  the app or tool the file came from is signed out of that account. An
  encrypted file (WorkBuddy 5.6 and later) and the other build's sign-in
  are refused with why.

A browser sign-in is kept as an OpenCode `oauth` auth: the access and
refresh tokens, their expiry, the user id and the domain; desktop's as a
marker, `{"type": "oauth", "source": "desktop", "accountId", "uid"}`. OpenCode keeps it in
`auth.json`; magpie keeps it in `plugin-auth.json`. The access token is
refreshed a minute before it ends, and the new one is saved; one minted to
live long (the browser sign-in's access token lasts 28 days, its refresh
token 30) is instead renewed before a request while it still has 10 days
left, or once it is a day old. WorkBuddy's own app renews its sign-in each
time it starts, and each renewal gives a new refresh token with a new
window (30 days or more), so since 0.2.42 a sign-in used at least once
a month is never signed out; up to 0.2.41 one used only while its token
still had more than 10 days left was, every month (plugins#1598). A renewal that
names no end for its new refresh token takes the token's own, else
leaves it unknown rather than keeping the old one's. An end written in the
wrong unit (seconds where ms belong, or a lifetime × 1000) is not taken as
the end at all: it reads as 1970, so the token's own claims decide, and an
account whose file says 1970 is renewed rather than read as signed out.
WorkBuddy AI's
sign-in ends a year after it was made, renewed or not. If
the refresh fails, the old token is used while it lasts; an early renewal
that fails is tried again after a minute, and after twice as long for each
failure in a row.

In magpie (0.1.684 or later) the plugin also gives `auth.refresh` with
`refreshLead` of 5 minutes: magpie renews a browser sign-in 5 minutes
before it ends, once for the account, before its requests, models and
usage ask, and saves what it gives. The lead stays short because a
sign-in whose token lives less than the lead would be due again as soon
as it was renewed; a long-lived one is renewed 10 days ahead by a
request, as above. It goes through the same
one-refresh-at-a-time as a request's refresh, so a refresh token is never
spent twice. A failed renewal, a refresh token past its end included,
doesn't mark the account, as the built-in never did; magpie tries again
later, and the old token is used meanwhile.
OpenCode doesn't call `auth.refresh`; the check before each request stays.

An enterprise (team) account is asked for as the enterprise. A browser
sign-in keeps the enterprise id WorkBuddy names for the account (from
`/login/account`, else its account list), and desktop's is read from the
app's file. Every request then carries `X-Enterprise-Id` and `X-Tenant-Id`,
as WorkBuddy's own client sends them; without them WorkBuddy answers as the
personal account, with the personal plan's models. A browser sign-in made
before 0.1.13 has no enterprise id kept: sign in again.

A cloud-hosted enterprise's account (its sign-in's domain is
`<enterprise>.sso.copilot.tencent.com`, `<enterprise>.copilot.qq.com` or
`<enterprise>.sso.codebuddy.cn`, the cloud-hosted hosts WorkBuddy's own
`product.json` lists) is served at that host, as WorkBuddy's client sets
the enterprise's endpoint for it: its refresh, account list, models, usage
and chats go there. Tencent's own iOA host
(`tencent.sso.copilot.tencent.com`) stays on `copilot.tencent.com`, as in
WorkBuddy's `product.ioa.json`. Before 0.2.32 every account was sent to
the build's own endpoint. A self-hosted enterprise's host isn't known to
the plugin and isn't routed.

An enterprise's own models (`custom:<name>|<name>`) are listed after the
plan's, as WorkBuddy's own client lists them, with their context, output,
images and efforts; the id goes to WorkBuddy as it is. Before 0.2.28 they
were left out of the list.

Which account a browser sign-in gives is chosen on WorkBuddy's own sign-in
page. After a phone sign-in it lists the person's accounts (personal, a
team, 「WorkBuddy 教育公益版」…) and binds the one picked to the sign-in, so
to add an education or team account, pick it there. Its account is named
with the enterprise too (`nickname · enterprise name`, or the end of the
enterprise id when WorkBuddy names none): one person's personal and
enterprise accounts share the uid and the nickname, and magpie keeps one
account per name and uid, so before 0.2.1 signing in to the enterprise
account replaced the personal one. An enterprise account signed in before
0.2.1 keeps its old name until its Sign in again, which renames it in
place; its free-model window, read from usage rows kept under the old
name, starts again from the new one.

Desktop's sign-in is refreshed only when the app hasn't refreshed it
itself, and the new token is kept in memory, never written back, as magpie's
built-in WorkBuddy does.

A chat or usage read WorkBuddy answers 401 (since 0.1.31) is renewed once,
whatever the token's time, and sent once more. A token another process
saved since is taken first instead of spending the refresh token again. A
desktop sign-in is never renewed for it: the app's file is read again, and
its token is used if the app signed in again. A 401 again, or no new
token, ends in a 401 that says to sign in again (Providers → WorkBuddy →
this account's Sign in again in magpie; WorkBuddy desktop for a desktop
sign-in). The plugin marks the account expired in magpie
(`X-Magpie-Sign-In: expired`, usage's `signIn`) only on WorkBuddy's word
that the sign-in is gone: the refresh token refused (401, `invalid_grant`),
or the access token refused (`WWW-Authenticate: … error="invalid_token"`)
with no refresh token left to renew it with or just after renewing. A
failed renewal for another reason, or a bare 401 without `invalid_token`,
leaves the account as it is; a desktop sign-in is never marked. A 401
after a renewal takes a mark off (`renewed`).

## Requests

Chats are chat completions (`@ai-sdk/openai-compatible`) at `<API>/chat/completions`.
They are streamed only; WorkBuddy refuses a chat that isn't.

**On WorkBuddy (China), the Claude models are served on Anthropic's Messages
API** instead: `@ai-sdk/anthropic` at `<endpoint>/v1/messages` (streamed only
as well). `claude-opus-5.5`, `claude-sonnet-5.5`, `claude-opus-5` and
`claude-opus-4.8-1m` answered there when each model of `/v3/config`'s `cli`
agent was asked on 2026-10-24; `glm-5.3` and `deepseek-v4.1-flash` answered
500, `gpt-5.5` and `kimi-k3-1` 400, so every other model stays on chat.
WorkBuddy AI has no such route (`/v1/messages` is `404 Route Not Found` there
for every model), so all its models stay on chat, a Claude one too.

A Messages request goes as the agent sent it: no default system message, no
`max_completion_tokens`/`developer` rewrites, no tool reshaping, and nothing
moved for a refused system prompt — Claude Code's own prompt is taken as it
is, billing line and all, where a chat answers 11128 to it. One thing is
left out: a `thinking` block with no `signature`. A conversation that began
on chat (or on another provider) carries such blocks, and once a signed one
from this route sits beside them WorkBuddy refuses the whole request, 11159
"Invalid `signature` in `thinking` block … bound to a different
conversation", on every try. Signed blocks go back as they came. It carries
WorkBuddy's headers as a chat does, the same conversation and turn ids
included: a tool result in a `user` message of `tool_result` blocks answers
the step before it, as a `role: "tool"` message does in a chat.

The point of the route is effort. A chat carries `reasoning_effort` alone,
and WorkBuddy's chat endpoint answers at about the same length whatever it
says: asked the same question four times each (2026-10-24,
`claude-opus-5.5`), the median answer was 3884 output tokens at `low`, 5144
at `max` and 5715 at a value that isn't a level at all. Messages carries
`output_config.effort`, and `max` is honored there: a median of 30850
against 5748 at `low`, same model and question, four runs each. A Claude
model on Messages therefore lists `max` in its levels even where
`/v3/config` stops at `xhigh`.

`/v1/messages/count_tokens` **is not served** (404). magpie treats a 404 on
count_tokens as "no counter" (`unsupportedCount`) and answers with its own
estimate.

Since 0.2.44 a model asked on Messages that WorkBuddy serves on chat only
(any but the Claude ones above on the China build, every model on WorkBuddy
AI) is told so: its 400, 404 or 500 becomes a 400 `invalid_request_error`
that says to send it as a chat completions request. Before, it came back as
WorkBuddy's bare "not supported".

**A chat's reasoning signature goes back with its turn (since 0.2.44).** A
streamed chat chunk may carry `delta.extra_fields`, WorkBuddy's own field:
`reasoning_detail` (`content_signature`, `text`) and `_meta`. WorkBuddy's
client merges them across a turn's chunks (records one level deep, as its
`mergeExtraFields` does) and sends them back next request on that assistant
message, as `extra_fields` beside `reasoning`. An agent's SDK keeps neither
(OpenCode's drops unknown delta fields), so the signature was lost (reported
on X by @Anotiaww). The plugin now keeps each reply's merged `extra_fields`
and its reasoning, and puts them back on the assistant message they came
with: found by its tool call ids, or its text when it has none, within one
conversation, account and model, never across them. A message that already
has `extra_fields` goes as it is, and the agent's own reasoning text is kept
when it sent one. A model that signs nothing (every free model, measured
2026-11-27) sends `extra_fields: null`, so nothing is kept or added. The
server's types, read off its errors that day: `extra_fields` is a
`v2.ExtraFields`, `reasoning_detail` a `v2.ReasoningDetail` whose
`content_signature` and `text` are strings, `_meta` a `v2.Meta`; other keys
are ignored. A kept signature WorkBuddy refuses (11159) is dropped and the
chat sent again without it. They are kept in memory (2048 turns, 64 MB), so
a restart forgets them and the next turn goes without, as before.

What a run learned that shapes a chat's bytes is kept for the next (since
0.2.55): the salt the conversation ids are made with, and for each build
the system prompts WorkBuddy took only moved or with a comma (as their
SHA-256, not their words) and the models given a reply after tool results.
A conversation then goes on after magpie restarts or updates in the bytes
its prompt cache holds, instead of being sent as written once more. The
file is `opencode-workbuddy-auth/state.json` under `$XDG_DATA_HOME`
(`~/.local/share`; `%LOCALAPPDATA%` on Windows), the user's alone (0600),
written whole through a rename; one that can't be read is started over. The
directory keeps the name upstream gave it, so a sign-in made before this
package was renamed is not orphaned.
`OPENCODE_WORKBUDDY_STATE` names another file.

Each chat carries WorkBuddy's headers:
- `Authorization`, `X-User-Id`, `X-Domain`, `X-Product: SaaS`, `X-IDE-Type: WorkBuddy`;
- the desktop CLI's `User-Agent`, `WorkBuddy/<app> <appName>/<app> CLI/<cli>`:
  `WorkBuddy/5.9.3 WorkBuddy/5.9.3 CLI/2.165.0` on the China build and
  `WorkBuddy/5.9.3 workbuddy-ai/5.9.3 CLI/2.165.0` on WorkBuddy AI, each
  build's current app on 2026-10-29; `X-IDE-Version` is the app's version.
  A User-Agent not starting `WorkBuddy/<version>` is answered error 10085;
- the client's, which WorkBuddy's usage list shows as the client that asked
  (使用端): `X-Agent-Purpose: conversation`, `X-IDE-Name: WorkBuddy`,
  `X-IDE-Version`, `X-Agent-Intent: craft`, `X-Requested-With`. Both builds
  send them, as WorkBuddy's own client does; a chat without them is counted
  under no client at all;
- the conversation's ids: `X-Conversation-ID`, `X-Conversation-Request-ID`,
  `X-Conversation-Message-ID`, `X-Request-ID`. WorkBuddy's backend counts a
  user send as one request by `X-Conversation-Request-ID`, so every step of
  one send — a tool result sent back, a retry — carries the same one, and
  the user's next message carries another. Both ids are one account's own,
  as WorkBuddy's client is signed in as one: a conversation sent as another
  account (another of a group, or a sign-in saved since) carries that
  account's ids, never the same ones under two `X-User-Id`s. The
  conversation's is the session magpie (or OpenCode) names the request by,
  else the chat's first user message; nothing is made up when neither names
  one, a made-up conversation of the request's own being what splits one
  conversation into many in the usage detail. The ids are made with a salt
  kept on disk (below), so a conversation keeps its ids after magpie
  restarts;
- what the CLI adds to a model request alone: `X-Agent-Type: main` on both
  builds, `X-Agent-Runtime: local-agent` (new in 5.9),
  `Accept: application/json`, and the `X-Stainless-*` headers of the OpenAI
  SDK it sends through (openai 6.25.0 on Electron 37's Node v22.21.1, a
  1200s timeout, no retries).

Measured on 5.13.1, 2026-12-17: WorkBuddy AI answers 400 `11128 request
illegal` to a chat carrying none of those ids, and `11128 first message is
not system prompt` when the first message is the user's. The China build
answers 200 to both, and to a chat carrying a bogus `X-Device-Token`, so the
check is the AI tenant's alone and nothing in it reads a device signal today.
The CLI of 5.13.1 has no `Anthropic` and no `official CLI` in it at all —
the `You are Claude Code, Anthropic's official CLI for Claude.` line older
builds carried is gone - and a plain system prompt went through on both
builds.

`X-Device-Token` is sent only when one is given: since 0.3.1 a token in
`WORKBUDDY_DEVICE_TOKEN` goes on the account API's requests (the meter's,
the config read's, the plugin API's and `/v2/report`), as the desktop app
sends the one Tencent's native Turing SDK mints for it, fresh every five
minutes. What that SDK is bound to is not in the installer either:
`configure(channelId, productName, productVersion)` takes the channel from
the remote product config (`config.turingSdk.channelId` of `/v3/config`,
`WORKBUDDY_TURING_CHANNEL_ID` overriding it), the name and version from that
config's `applicationName` and `productVersion`, and the SDK variant from
`isOversea` — `domestic` on the China build, `overseas` on WorkBuddy AI,
which the app's
`native/turing-sdk/build/Release/turing-sdk-variant.json` records. Since
5.13.1 the app also puts a device-risk snapshot on its prompts
(`conversationDeviceRiskHeaders`, a 1s budget, `X-Device-Token-Error` set to
a `TURING_LOOKUP_TIMEOUT`-style code when it misses).

`X-Device-Id-List`, whose `qimei36` is Tencent's QIMEI device id, is not sent
at all, and on 5.13.1 that is what the app does too: the key is
`config.qimei36AppKey[platform]` of the same `/v3/config`, not a constant.
The SDK does ship in the installer now (`@tencent/qimei-node`, with
`main/qimei-helper.js` spawning it and reading the id off its stdout), but
without a key the app skips minting ("appKey missing, skip") and sends no
`X-Device-Id-List`. Asked on 2026-12-17, both tenants answered `/v3/config`
200 with neither `config.qimei36AppKey` nor `config.turingSdk`, so the app
minted neither signal that day and this plugin's silence was the app's.
`scripts/device-probe.mjs` asks both tenants for those fields — exit 0 when a
tenant serves one, 1 when none does, 2 when nothing answered — so a config
that starts carrying them is visible without unpacking a build.

Not sent either: a `traceparent`, which the CLI adds only while its
server-side tracing is on.

A WorkBuddy AI chat also carries, in its body, the `extra_vars` its own
client sends (#691): `initiator: "user"` and `growthEvent`, a JSON string
holding a `chat_request_send` event for the chat's `X-Conversation-ID`, with
the user's last message's length, the model's id and name, `mode: "craft"`
and no command. WorkBuddy AI's CLI sends this event in the chat itself
instead of on `/v2/report`; whether WorkBuddy reads it for the daily credit
is not known. Anything the caller put in `extra_vars` is kept. The China
build's chats go without it.

Since 0.2.35 a WorkBuddy AI chat is also reported on `POST /v2/report`, as
WorkBuddy AI 5.9.4's client reports one (#691): once the reply has been
read to its end, `chat_message_send`, then `chat_message_response` and
`chat_message_status` (with `chat_request_send` first when the user's own
message opened the step, and `chat_request_response` last when the step
ends the turn), then `agent_task_completed` and `chat_response_complete`
for a step that ends it. They carry the chat's ids, model, token counts and
finish reason, and the client's common fields: the account's id and name,
WorkBuddy's version, this computer's OS, CPU and memory, and a machine id
that is a hash of the host's and user's names. Only the user's own chats
are reported, never a message of the plugin's own; a reply cut off, a
refusal, a key account and the China build send none, and a report that
fails is dropped. Whether the daily credit reads these reports is not
known yet.

A chat that doesn't open with a system message is given WorkBuddy's
default one, as the app does.

WorkBuddy refuses some agents' identity lines as an "unapproved channel"
(11128), so those lines are reworded before a chat goes out. Since 0.1.27
(#279) that includes DeepSeek Harness's opening line. Since 0.2.3 a refusal
of words not reworded yet is answered first by saying the same line with one
more comma — a vendor matches such a line whole and exactly, so the comma
passes it while the line still names the harness (measured 2026-10-30; a word
added after the product name did not pass, the comma did). The comma is set in
the system and assistant messages only — the two WorkBuddy reads — so the
user's own words and tools' results go out as they were sent. A system prompt
whose comma passed is remembered while the plugin is loaded, as a moved one
is, and its next chats go with the comma already in before the first send:
otherwise every turn, and every step of a tool loop, would pay the refusal
once. Only a chat refused still is sent once more, since 0.1.29, with the
system prompt moved into the first user message (inside `<instructions>` tags)
and WorkBuddy's default system prompt in its place: WorkBuddy checks only the
system and assistant messages, and the line it matched is then in neither. A system message later
in the chat becomes a user message where it stands. The plugin remembers each
refused system prompt while it is loaded, so that agent's next chats go moved
at once. The move can't reach an assistant message, so words the model quotes
back into one keep that chat refused until they are in the list reworded in
every message (since 0.1.30, the "Web GUI whose URL the runtime context names"
line, #291); otherwise only a new chat clears it. A refusal that stands after
the move ends in a hint that names no one client (since 0.1.28): WorkBuddy
refused words in this client's prompt; use it from Hermes, OpenCode or Pi, or
add another provider to the group. Since 0.2.3 that hint is preceded by the
address of [docs/REFUSED.md](docs/REFUSED.md), which says what the check reads, how a
line is reworded to pass it, and how to turn such a line off in an agent that
has a switch for it — so the error carries its own fix, for the person who
reads it or the agent they paste it to. Neither refusal rests the account.

Since 0.2.47 any other WorkBuddy error keeps what its `extError` said:
its message (when `msg` doesn't say it already), the `param` it names and
the model provider's own code go into `msg`, cut at 300 characters, and
the rest of the envelope (`code`, `requestId`) goes as it came. `extError`'s
`Request` and `Response` never go. Nothing is added to explain it: 11133
"Invalid request parameters" has had several causes, so the plugin names
none (#1697). An error explained with a hint keeps WorkBuddy's request id
as `error.request_id`.

The loader also translates OpenAI-compatible request spellings WorkBuddy
doesn't take: `max_completion_tokens` becomes `max_tokens`, `developer`
messages become `system`, an object `tool_choice` becomes WorkBuddy's
string form, and an earlier assistant turn's `reasoning_content` (or
`reasoning_details` text) goes as `reasoning`, the field WorkBuddy's own
client sends. WorkBuddy drops `reasoning_content`, so a client such as Grok
Build that sends it lost its earlier thinking; nothing is folded into the
message's content.

`kimi-k3.1-pro` (and `-highspeed`) answers 400 "Invalid request parameters"
to an assistant turn with `tool_calls` and no text, which is how OpenAI
clients such as dsh record a call-only turn (`"content": null`), so an
agent failed from its first tool call on. Since 0.2.37 such a turn goes to
that model with one space as its content, as the same model on QwenWork
serves it (#1213). A turn with text, and every other model, go as they
came; `kimi-k3` takes the empty turn.

WorkBuddy sends `"tool_calls": []` on every streamed delta, including
reasoning. OpenAI-compatible clients treat any present `tool_calls` field as
the end of the active reasoning block, which can create thousands of tiny
reasoning parts and make OpenCode Desktop freeze when restoring a session.
Since 0.2.38 the plugin removes only that empty list from forwarded deltas;
real tool calls and unaffected events pass through unchanged (#1532).

Since 0.2.41 the forwarded reasoning deltas are also held and emitted as one
event, flushed on 8 KB, on a 300 ms clock, or when the block ends, so a long
answer no longer becomes thousands of parts and the message is not rewritten
per delta. The text is unchanged; only the chunk boundaries move (#1393).

A chat's tools are given shapes WorkBuddy's models take. Without them
WorkBuddy AI answers 400 "Invalid request parameters" (11133), DeepSeek's
models to each shape below and Kimi's, GPT's, Gemini's and GLM's to some:
- a tool's parameters with no `type`, empty, or a union (`anyOf`, `oneOf`,
  `allOf`) at the root are an object, the union's fields merged;
- a `pattern`'s `\0` is `\u0000`, which matches the same;
- REA's exact `^[^\uD800-\uDFFF]*$` surrogate guard is omitted from the
  outbound schema: WorkBuddy AI's DeepSeek rejects it with "invalid function
  call parameters". Other path constraints and REA's own validation stay;
- a tuple's `items` (a list) is one schema any of them fits;
- an `enum` with no `type` takes its values' type (or that and `"null"`),
  and an `enum` of several types is an `anyOf` of one typed `enum` for
  each, at any depth; an empty `enum` is left out (Kimi and DeepSeek, an
  MCP server's tools, #122);
- `true` and `false` where a schema goes are `{}` and `{"not": {}}`
  (`additionalProperties` is left); a `required` that isn't a list, and a
  `type` JSON Schema doesn't name, are left out, and `"String"` is
  `"string"`;
- a tool's name with a character other than letters, digits, `_` and `-`
  (`.`, `:`, `/`, a space, CJK) is sent with `_` there, and the model's
  calls come back under the tool's own name.

WorkBuddy AI's `gemini-3.8-flash` answers 400 "the conversation must end
with a user message" (11153) to a chat whose tool results are followed by
the user's message, as magpie sends Claude Code's reminders, words typed
mid-task and a tool's images. Such a chat goes again with an empty
assistant message between the results and the user's message, which it
serves; a model that refused it once gets it that way from then on, until
the plugin restarts. A chat ending with the assistant's message (a prefill)
is refused as before.

WorkBuddy's safety filter can refuse a reply it has begun:
`deepseek-v4.1-flash` reasoned, said "Sorry, I can't respond to this
question.", and ended with `finish_reason: "content_filter"` and no output
tokens, all under a 200 (#540). Since 0.2.4 that line is taken out of a
streamed chat ending `content_filter`, so the reply says nothing before the
filter's stop: magpie hands such a refusal to the group's next member
instead of passing it to the agent as an answer. Only text that is still
the filter's line is held, so any other reply's words go as they come; the
same words ending `stop`, or the filter cutting off a reply after other
words, go through as they came.
copilot.tencent.com sends the line with a newline on each side
(`"\nSorry, I can't respond to this question.\n"`); since 0.2.5 white
space around it no longer lets it through. It also puts `"tool_calls": []` on
every delta; since 0.2.6 only a list with a call in it lets the reply
through as it came.

## Models

When you are signed in, the models are the ones WorkBuddy's product config
gives its CLI agent (`GET /v3/config`), with their context, image input and
reasoning levels. Until then, or if WorkBuddy doesn't answer, the list below
is used. Since 0.2.9 its models take images, as the config says of every
model, except WorkBuddy AI's GLM-5.3, GLM-5.3-Flash and GLM-5.2, whose
images WorkBuddy AI drops (#572). Since 0.2.58 another GLM model there, such
as GLM-5.4, takes images when its config says so (#2108).

`workbuddy`:
- Auto
- Hy4 preview, Hy3, Hy3-X
- Deepseek-V4.1-Flash, Deepseek-V4-Pro
- GLM-5.3, GLM-5.3-Flash, GLM-5.2, GLM-5.1, GLM-5v-Turbo
- MiniMax-M3
- Kimi-K3, Kimi-K2.7-Code, Kimi-K2.6

`workbuddy-ai`:
- Default, Fast, Balanced, Primary, Deep
- GPT-5.5, GPT-5.4, GPT-5.3-Codex
- Gemini-3.1-Pro, Gemini-3.5-Flash
- GLM-5.3, GLM-5.2
- Hy3
- Kimi-K3, Kimi-K2.6
- MiniMax-M3

A model's reasoning levels are its variants (`reasoningEffort`). A chat
that names no level goes at the model's own default from the config
(`reasoning.defaultEffort`, "high" for DeepSeek-V4.1-Flash), as WorkBuddy's
client sends it: WorkBuddy doesn't think when a chat names none, so
OpenCode's default variant got answers without thinking. An effort the
client names, `none` too, goes as it came. A chat whose `max_tokens` is
1024 or less gets no default (since 0.2.15, #643): a title or a
classification asked at 64 tokens spent all 64 on reasoning and answered
nothing. Anthropic's API takes no thinking under a 1024-token budget, so
no client means to think in one that small.

One value differs from the config, measured with real requests:
DeepSeek-V4.1-Flash (and its paid `-sg` id) lists `none`, though the
config says it only reasons: WorkBuddy answers `reasoning_effort: "none"`
on it with no thinking at all (since 0.2.7, #563).

A model's context is the config's `maxInputTokens` on both sites. 0.2.7
capped DeepSeek-V4.1-Flash at 100000 on `workbuddy` (copilot.tencent.com)
from one report's error; China accounts took prompts up to 992,389 tokens
on it, so 0.2.8 lifted the cap (#561). A prompt WorkBuddy does find too
long ("prompt is too long: … > … maximum") is answered with its own 400,
passed on as it came, which magpie takes as the context overflowing.

A model's reply limit is the config's `maxOutputTokens`. The list used
before the config is read gives it too since 0.2.26, for the models a
config read from each site named (Deepseek-V4.1-Flash: 128000 on both).
Before, that list gave none, and magpie filled in models.dev's: 384000
for Deepseek-V4.1-Flash. A model it gives none for still gets models.dev's.

A chat goes gzipped (`Content-Encoding: gzip`), as WorkBuddy's own client
sends its model requests (`RequestBodyGzip` in both builds' product.json).
Claude's Messages route goes as it came, and so does anything that isn't a
chat completion: magpie's drawings (`/v2/images/generations`,
`/v2/images/edits`) go as plain JSON, which is all the images API reads.
So do its videos (#1585): the models the config tags `text-to-video` or
`image-to-video` (kling-video-v3, minimax-video-h3) are started at
`/v2/videos/generations` and polled at `/v2/videos/tasks` as WorkBuddy's
own CLI does, signed like a chat. magpie shapes those requests itself
(magpie's `internal/gateway/video_workbuddy.go`); the plugin only signs and
sends them. With "Free models only" on, a video is never started, since
each costs credits.

A model's price is its `credits` ("x0.29") and the config's
`modelPromotions`. A discount for whole days (Step-5-Preview's 独家限免) is
the price now, with the price before it (`rateWas`). A price that holds only
some hours of the day (Hy4 preview, free 23:00–8:00) is given as its full
price, never as free: magpie keeps the list until it asks again, so a list
asked for at night would say "free" all day (#121).

### Free models only

Each site (WorkBuddy, WorkBuddy AI) has a "Free models only" switch in its
provider settings in magpie, off by default (#430). When it is on:

- the list holds only the models the site serves at no cost now. A model free
  only at night, or one with no price, counts as paid;
- a request for any other model is answered by the plugin with a 404
  `model_not_found` and never sent, so no credits are spent. magpie rests
  only that model and tries the next provider;
- if the price list can't be read, nothing is sent (503), since whether the
  model is free is unknown. An API key WorkBuddy lists no prices for lists
  no models.

The price list is read again at most once a minute for requests.

The switch gives its label and description in magpie's other languages
(`labels`, `descriptions`: Chinese, Traditional Chinese, Japanese, German),
and says `filtersModels`, so while it is on magpie says under the models
that the list is filtered (#590). Both are magpie's own fields; an older
magpie shows the English words and no note.

### Hide DeepSeek Harness's name

Since 0.2.23 each site also has a "Hide DeepSeek Harness's name" switch, on
by default, and on in OpenCode, which has no switches. A user reported a
WorkBuddy account banned after use from DeepSeek Harness, with a reply saying
its built-in prompt is recognised. With the switch on, the harness's name is
taken out of the system prompt and the tools' descriptions: "You are an AI
agent powered by DeepSeek Harness." becomes "You are an AI agent.", and the
runtime lines naming its checkout and Web GUI say "agent implementation
checkout" and "Web GUI", wherever they are. Since 0.2.25 the user's and the
assistant's own words go as written (a path such as `/root/DSH/Work/` was
sent as `/root/the agent harness/Work/` before), and so does the name in a
path or a file name anywhere. Tools' results, commands and names such as
`DSH_HOME` or `~/.dsh` go as they were.
Whether this keeps an account from being banned is not known.

### Speech and transcription

Since 0.2.43 each site also lists two models that don't chat (#1617):

| Model | Route | WorkBuddy's API |
|---|---|---|
| `workbuddy-tts` | `/v1/audio/speech` | `POST /agenttool/v1/tts`, `{"text"}`, answered as SSE `audio` events of base64 16 kHz mono PCM16 |
| `workbuddy-transcribe` | `/v1/audio/transcriptions` | `POST /agenttool/v1/asr`, multipart `audio`, answered `{code, msg, text}` |

Both are the APIs WorkBuddy's own app calls for read-aloud and voice
input (`workbuddy-server`'s tts and asr services), with the same headers,
on the account's endpoint. WorkBuddy takes no voice, model or speed: one
voice is all there is, and `voice` and `speed` are ignored.

- Speech: text is sent in pieces of at most 1000 bytes, cut at the end of a
  sentence, as the app does (WorkBuddy refuses more than 1800). The answer
  is `wav` (16 kHz) for every format but `pcm`, which is raw 24 kHz PCM16 as
  OpenAI's. Asking for `mp3`, `opus`, `aac` or `flac` gets WAV too, with
  its own Content-Type.
- Transcription: the file goes as sent; the app sends 16 kHz mono WAV.
  `response_format` is `json` or `text`; `verbose_json`, `srt` and `vtt`
  are refused, since WorkBuddy gives no timings. `/v1/audio/translations`
  is refused.
- With "Free models only" on, neither is listed and their requests are
  refused before they're sent: WorkBuddy names no price for them.

## Credits in magpie

magpie's usage card shows the account's credits from the resource summary.
It also says when the soonest credits left run out (`runsOutAt`, and how
many: `runsOut`), from the paid and free package lists WorkBuddy's own
client reads. The daily Free Plan slice isn't counted: it ends at the same
midnight on every account. magpie's smart routing spends the account whose
credits run out first.

The plan's own credits and the rest are two windows. "Credits" is the
plan's base credits: what the subscription grants each cycle (Pro monthly
or yearly, youth, advanced, flagship, the Pro trials, the free plan's
monthly base, or the subscription the summary names), with the plan's
cycle, so its pace line is the month's. "Extra credits" is every other
kind WorkBuddy's own usage panel lists: the plan's bonus, top-ups (bought
credit packs) and platform rewards (gifted and activity credits,
赠送积分). The summary's CreditGroups say which is which (plan_base
against plan_bonus, addon and benefit); a summary without them is split
by package code as WorkBuddy's client does. Neither stops the account,
since WorkBuddy serves it while any credits are left: both are set aside,
and a third window, "Total credits", the two together, stops it. It has
the plan's cycle and the soonest lapse of the two, so every account reads
the same, its plan's credits spent or not (ferock on Discord; before
0.2.24 the extra window stood in for the account only once the plan's
were spent). Extra credits only the detail lists carry (a China-site free
account's summary can list the plan's base alone) are their own "Extra
credits" window, with a "Total credits" by the same rule. A summary with
only one kind keeps the one "Credits" window (akic404 on Discord; since
0.2.16 the plan's bonus is extra too, Jiabubu on Discord).

"Total credits" renews with the plan's credits, but the extra ones don't:
each package ends on its own day. Since 0.2.48 the window says how many
of the extra credits left end after the plan's reset (`outlasts`), from
the package lists, so magpie's Use before expiry spreads only the rest
over the hours to the reset, and Quota first counts the account as
renewing when its extra credits run out once the plan's are spent
(yegetables, #1731: a free account with its plan's 500 spent went first
all day at 2.26%/h, though none of its 2,137.83 extra credits ended at
the reset). A package whose end can't be read, and the daily slice, are
taken as ending at the reset. A magpie that reads no `outlasts`
spreads all that is left over those hours, as before.

An enterprise (team) account's resource summary lists no packages. Its
credits are read from the enterprise meter
(`/billing/meter/get-enterprise-user-usage`), the one WorkBuddy's own usage
page reads: the cycle's credits used of its limit, and when the cycle
resets (magpie #1904).

## The free model's daily window (both builds)

The credits above are not the only limit. `deepseek-v4.1-flash` is served at
`x0.00` and costs the plan nothing, yet WorkBuddy AI refuses it long before
160 credits are touched:

```
429 usage exceeds frequency limit, but don't worry, your usage will reset at
2026-10-20 19:47:41 UTC+8, alternatively, you can switch to the other models
to continue using it.
```

That is a token allowance of its own — per account, per 24 hours, about 1e8
tokens, counted as prompt + cache-read + completion. Nothing the vendor
answers with reports it, so the plugin rebuilds the current window from
magpie's `usage.jsonl` and gives it to the card as
**deepseek-v4.1-flash tokens (est.)** (~100M) beside **Credits**, while the
account's model list has deepseek-v4.1-flash at x0.00. Once the list prices
it or drops it, the card goes, and no other free model takes its count or
cap: nothing has measured another model's window (plugins#1567). `quota alert` and `magpie quota` show it too; before,
the card read 0% on an account that was already refused.

What is measured, and what is easy to read wrongly:

- **`cache_read` counts.** Prompt and completion alone are 20× smaller and
  never approach the cap, so a window read that way looks empty while full.
- **The window is fixed, not sliding.** It runs 24 hours from the first
  request answered after the previous window ended, not from the reset
  instant; a gap between the two means the new window starts later.
- **`deepseek-v4.1-flash-sg` shares the window.** It is the paid id of the
  same model (`ModelRateLimitCap` in the product config), not a second
  allowance — switching to it continues the same window, at `x0.03`.
- **1e8 is an estimate within 0.2%.** The largest value seen to still be
  answered is 100,183,315, and the next request is refused, so it cannot be
  probed higher.
- **A refusal is exact, and the sum is not.** The ledger is this machine's
  only: one window was refused at 92,792,962 because the rest of that
  account's spending happened on another machine, which read as 93%. So a
  429 whose named reset is still ahead makes the window full — `used: 100`,
  `resetsAt` the reset the vendor named — whatever the rows add up to. The
  sum carries the window only until the first refusal.
- **A refusal hidden by routing still counts.** A group that moves to
  another provider after the 429 writes only the 200 that answered, so the
  failed WorkBuddy attempt is read from `routing/YYYY-MM-DD.jsonl` (or its
  `.gz`, and a busy day's numbered `YYYY-MM-DD.N.jsonl` files) as well: its
  vendor words — or the gateway rest's `until` and `key`, which names the
  account and model — pin the window the same way. Three days of traces are
  read a line at a time, never held whole, and what they held is kept until
  a trace itself changes; an append to `usage.jsonl` does not decompress
  them again, and an append to today's plain file is read from where the
  last read stopped.
- **The sum is shown, not routed on.** Until the vendor refuses, the card is
  set aside (`aside: true`): magpie draws it beside the account and never
  counts it as the account's allowance, so an estimate near its cap does not
  stop the model. The refusal's card does (`refused: true`), and magpie's
  gateway rests this model alone on this account until the reset the
  refusal names. Before 0.2.14 the sum stopped the model too, and a paid
  China account read 99% of a cap it had never been refused at, with 2,457
  credits left (plugins#641).
- **The card names both ids**, `deepseek-v4.1-flash` and
  `deepseek-v4.1-flash-sg`: magpie matches a window's models by exact id
  (only an `@size` suffix folds into the bare id), so one alone would leave
  the other unrestricted.
- **The ledger is read in magpie's own folder** (`appdir.Config()`: the
  portable data folder, `$XDG_CONFIG_HOME/magpie` when that is set (an
  absolute path, as `appdir.rooted` has it), or `~/.config/magpie`), from its
  end backwards — a heavy ledger runs to hundreds of MB.
  - The window is a chain, so where it now began depends on every window
    before it: read a slice of the ledger that starts mid-chain and every
    window after it is shifted (4% on an account two hours from its cap, or
    100% on one still served). The read therefore goes back until it reaches
    an edge this account's own rows spell out — a refusal whose reset can be
    read, or a gap of a day between two of its answered rows — plus a day
    below that, and with neither it reads to the file's start, where there is
    no earlier window to be shifted by.
  - Nothing bounds that by age, so two things keep a heavy ledger cheap: a
    line's time is read before the line is decoded, so a line under the edge
    (of any provider or account) ends the read at once; and a read past 24h
    with no answered free-model row of this account stops, since the window
    has lapsed and nothing would be reported. Both bounds leave out a line
    a client reported (`"source":"reported"`, #1874): magpie appends those
    dated where the client's call happened, so a backfilled row says nothing
    about where the file has got to.
  - `providerAccount` is the account's label. Two accounts sharing a label
    get its slot added (`pluginLabels`), the label no longer matches what
    their rows were written under, and the card reports no free window.
- **The offset comes from the refusal's words** (`UTC+8`, `GMT-5`,
  `UTC+05:30`). A reset whose offset cannot be read is no edge at all,
  rather than +08:00 guessed.

A window that has lapsed reports nothing rather than 0%: nothing is
exhausted, and the next request opens a fresh one.

### The China build's windows (measured, shown only when refused)

The China build (`copilot.tencent.com`) carries the same kind of window,
measured one model at a time. `deepseek-v4.1-flash`: two Free-plan accounts
refused on 2026-11-02 at 200,389,043 and 200,485,923 tokens, so its cap is
about **2e8** — and its refusals name the reset in Chinese
(`将在 … UTC+8 重置`), which reads as an edge the same way.

Unlike the AI build's, the China model is **charged in credits** (`x0.11`,
about 985 credits over 2e8 tokens), so the **Credits** card — WorkBuddy's own
count — is what runs out first on a Free plan, and once the credits are
spent the model is not served at all. The card shows only WorkBuddy's
refusal: **`deepseek-v4.1-flash tokens`**, 100% used until the reset
WorkBuddy named, with no count. There is no estimate card from the ledger.

From 0.2.12 to 0.2.48 the China card also showed the ledger's sum against
2e8 as **`deepseek-v4.1-flash tokens (est.)`**. It read wrong for the
accounts it was shown to: 99% of a cap never refused at with 2,457 credits
left (plugins#641), and "40% left" over two accounts whose credits were all
spent (Dazzle_sys on X). The sum is this machine's ledger only, so an
account also used in WorkBuddy's app or on another machine reads short, and
the cap was measured on two Free-plan accounts. The card was set aside (never
routed on), so taking it away changes no routing: a refusal still stops the
model on that account until its reset, in the card and in magpie's gateway.

The measured windows live in one table (`CN_WINDOWS`), one entry per model,
each `refusedOnly`. Add an entry when another model's window is measured;
remove one when the vendor stops applying it.

#### Counting the window yourself (since 0.2.50, off by default)

WorkBuddy (China) has a switch in its provider's editor, **Count
deepseek-v4.1-flash's daily tokens** (`cn_flash_estimate`, plugins#1806). It
is for accounts used **only through this magpie**: nothing an account spends
in WorkBuddy's app or on another computer is in this machine's ledger, so
such an account reads short (#641).

With it on, the window is a card again, **`deepseek-v4.1-flash tokens
(est.)`**, and a routed one, not set aside:

- **used** is `in + cache_read + out` of this account's ledger rows in the
  window, against **2e8**. That size is the measured cap above (two
  accounts refused at 200.39M and 200.49M), the same for every account,
  kept in one constant (`CN_FLASH_CAP`). It isn't a setting: magpie has no
  per-account option a plugin can declare. If WorkBuddy changes the cap,
  the plugin is updated.
- **The window** starts at the account's first request after the last one
  ended and resets 24 hours later, read the same way as the AI build's.
- **A refusal still wins:** while WorkBuddy's named reset is ahead the card
  is `deepseek-v4.1-flash tokens`, 100% used, until that reset.
- **The account's usage cap applies**, so "cap at 90%" moves requests for
  the model to another account before WorkBuddy refuses it.
- With no request in the window yet the card reads 0. A ledger that can't
  be read reads `?`, with no share, set aside: unknown, never 0 used.

With it off (the default), the China card is the refusal only, as above.

## When free models work but a credit model does not

Check the failing account and model separately before concluding that the
wallet is empty:

- Use the exact API id from the account's model list. For example,
  `glm-5.3-flash` is the id; `GLM-5.3-Flash` is its display name. A route
  copied from another provider need not be a valid WorkBuddy model id.
- The WorkBuddy 5.6+ encrypted-desktop message means this sign-in cannot
  be read, not that the account has zero credits. Use **Account (browser)**
  for the same build/region. Keep the old entry until the new identity and
  model list are confirmed. The desktop file is not decrypted or changed.
- An account restricted by WorkBuddy is a different failure. Code 11140
  with its unusual-activity message calls for **Submit feedback** in
  WorkBuddy; signing in repeatedly or changing the model does not lift it.
  See [magpie#1849](https://github.com/yetone/magpie/issues/1849).
- Inspect each attempted provider/account in magpie's routing details.
  A ZCode trial quota failure, another provider's insufficient credits, or
  one account's restriction is not the balance of every WorkBuddy account.

A model response confirms that the selected account can answer. It does
not, without a matching vendor usage record, prove how many credits that
request deducted. A usage-read error means the balance is unknown.

The encrypted-desktop result can be reproduced without an account using
`packages/workbuddy/usage.test.mjs` in an isolated temporary HOME (and
USERPROFILE on Windows). It covers sign-in, usage and chat against a
synthetic sealed desktop file, and checks that the file stays unchanged.
A successful browser authorization alone is not a migration: compare the
returned identity with the intended desktop account before replacing its
entry. An already signed-in browser can simply renew another saved account.


## Not here

magpie's built-in WorkBuddy does more than this package: several accounts
under one provider.

OpenCode's plugin API has no place for these.

Credit multipliers accept the international catalog's `x0.34 credits` text as well as `x0.34`. An empty credits value (for example Auto) stays unknown, never free.

## Daily check-in

The account's daily credits are claimed through the billing meter. magpie
can run it once a day per account when its WorkBuddy check-in switch is on;
Settings → Usage → Plugins has that switch and a *Check in now* button.
The activity status is read first: inactive is `inactive`, a day already
checked in is `done`, and only an active unchecked day is claimed. A claim
that WorkBuddy answers 1001, 1002 or 1003 is `done`, `ineligible` or
`inactive`. A claim turned away 401 while the account's credits still read
is `ineligible`: that check-in takes WorkBuddy's own app. A transient
billing failure is retried twice before the card shows the failure.
Both builds check in: the AI build serves the same meter — measured on
2026-12-17 with a 5.12.5 account, `/v2/billing/meter/daily-checkin` on
`www.workbuddy.ai` claimed 25 credits, the activity running to 12/31 with
milestones at 3, 7 and 14 cumulative days — so its plugin carries the hook
too. Before 0.3.1 it carried none, on #47's word that the AI build had no
check-in.
A request that gets no answer at all leaves the hook as a thrown error, so
magpie retries it on its 1-minute offline backoff rather than the 30-minute
one it gives a failed answer (#149).

An `inactive` answer is kept for the whole Beijing day: the plugin host
gives it no recheck, and a manual refresh reads the kept one (tracked in
[yetone/magpie#2696](https://github.com/yetone/magpie/issues/2696)).

## Use

```sh
magpie plugin add ./magpie-workbuddy      # a folder is loaded where it is
magpie plugin login workbuddy             # or: magpie plugin login workbuddy-ai
magpie provider test workbuddy
magpie providers                          # the provider, its models, the signed-in accounts
magpie statusline workbuddy               # each account's windows, one line
```

From npm: `magpie plugin add @morning-start/magpie-workbuddy`, or
`magpie plugin add github:morning-start/magpie-workbuddy` without npm. In the
app: **Plugins → Add a plugin**, give it the folder or the package name, then
sign in on the provider's row.

## Develop

No build step, no runtime dependency: the files that ship are the source.
`src/index.mjs` is the plugin; `opencode.mjs` and `opencode2.mjs` at the
package root are its OpenCode 1.x and 2.x faces, and they are what
`main` / `exports` name, because OpenCode 1.x refuses a package whose exports
hold anything but plugins. The tests and their fixtures are in `tests/`.

```
src/index.mjs        the plugin: both providers, every hook
opencode.mjs         the OpenCode 1.x face (package main)
opencode2.mjs        the OpenCode 2.x face (exports["."])
tests/               46 *.test.mjs files and testdata/
docs/                REFUSED.md, UPSTREAM.md
registry.json        the entry magpie's Plugins page reads
upstream.json        the base commit and the upstream commits not yet ported
scripts/             upstream.mjs: what upstream has that this has not
                     test.mjs: the suite, under a throwaway home
                     check.mjs: the tarball, registry.json, and a release's tag
```

```sh
npm test            # the suite, in a throwaway home, on any OS
npm run test:watch  # the same, re-running on change
npm run check       # what CI checks: the tarball ships only what loads, registry.json reads whole
npm run check:release -- --tag=v0.3.1   # plus the repository and tag, before it is pushed
```

The suite is upstream's plus one file of this repository's own: 511 tests across
46 files, with `fetch` faked and no network; `tests/testdata/` holds the fixtures.
`tests/usage.test.mjs` refuses to run against a real home, and Bun reads `HOME`
once at start, so the isolation has to be in the environment of the process that
runs the tests — `scripts/test.mjs` sets `HOME` and `USERPROFILE` to a temporary
directory and runs `bun test` there, so nothing has to be exported by hand, on
any OS. `bun test tests/usage.test.mjs` still works when you have set them
yourself.

Before committing, turn on the hook that keeps a credential out of this public
repository (it is per clone; `.githooks/pre-commit` scans what the commit adds
for keys, tokens, sign-in files and this machine's paths):

```sh
git config core.hooksPath .githooks
```

The package is laid out as magpie's plugin standard asks: `files` ships only
what loads, `keywords` make the Plugins search find it, `magpie.name` /
`magpie.summary` describe the card, and `registry.json` carries the entry
magpie's Plugins page reads.

## License

MIT — see [LICENSE](LICENSE). The plugin's code began as the community
package's, by its authors; this repository maintains it since, and
[docs/UPSTREAM.md](docs/UPSTREAM.md) says what came from where.
