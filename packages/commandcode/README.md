# @magpie-community/opencode-commandcode-auth

Signs in to a [Command Code](https://commandcode.ai) plan (Pro, GOAT, Max,
Ultra, Go, Teams Pro) and makes its requests, in OpenCode and in magpie.
Provider id: `commandcode-plan`.

## Signing in

An account is a Command Code API key. There are three ways to get one:

- **Command Code (browser)**: the CLI's own sign-in. Studio asks you to
  approve a key for this machine, then posts it to a callback on
  `127.0.0.1`. The plugin checks the key with `/v1/whoami` and reads the
  plan.
- **Command Code CLI's sign-in**: takes the account `commandcode login`
  signed in to, from `~/.commandcode/auth.json`. The file is only read,
  never changed.
- **API key**: paste a key from
  [commandcode.ai/settings/keys](https://commandcode.ai/settings/keys).

The key is kept where OpenCode keeps sign-ins (`auth.json`; in magpie,
`plugin-auth.json`) as `{ "type": "api", "key", "metadata": { "email": <user>, "plan" } }`.
Keys don't expire, so there is nothing to refresh. A key Command Code
turns away (revoked, or signed out in Studio) marks the account signed out
in magpie, which passes over it and offers Sign in again on its row: a
usage read, or a request answered 401, asks `/v1/whoami`, and when that
refuses the key too, says `signIn: "expired"` (`X-Magpie-Sign-In: expired`
on the request's answer). A clean usage read takes the mark off.

## Requests

- **Every plan but Go** uses the Provider API at
  `https://api.commandcode.ai/provider/v1`. Every request carries the key
  as both `Authorization: Bearer` and `x-api-key`.
  - Claude models speak Anthropic's Messages API.
  - The other models speak chat completions.
- **Go** has no Provider API access. Its key is only accepted where the CLI
  asks, `POST /v1/generate`, in the CLI's own format (command-code
  1.100.3 and its headers). The plugin's `fetch` handles this:
  - It turns OpenCode's chat completion into that format.
  - The working directory and the git repository it names are the agent's,
    as magpie tells them, and the system is the one it runs on: a request
    from another computer is always told its own folder and system.
  - It turns the line-by-line reply back into a chat completion, streamed
    or not.
  - Failures keep their statuses: a model the plan lacks is a 403, running
    out of credits is a 402, and a usage-window limit is a 429.
  - A reply that stops before its finish line is a 502, unless it was
    streamed and had already said something. Then it ends cut short, with
    a note saying so, and `[DONE]` (#91). An agent that doesn't speak Chat
    Completions itself (Claude Code, Codex) gets an error there and asks
    again, since 0.1.39 (#2685), with a magpie that names the API the
    agent speaks (`x-magpie-caller-api`). One that stops after a whole
    tool call ends as `tool_calls` for every agent, which runs the call
    and goes on.

Claude Code's billing line (`x-anthropic-billing-header: …`), which opens
its system prompt and whose `cch` and turn fields change every turn, is
left out of every request, on each API (#1782). Command Code caches the
prompt by its prefix, and with that line at the head every turn missed it
(magpie #1600 measured `cache_read` 4096 with the same `cch` and 0 with
only `cch` changed). The CLI sends no such line. Text after it, and the
cache marks, stay.

Every request names its conversation, as
[Command Code asks](https://commandcode.ai/docs/provider#session-id) (from
2026-12-23 a GOAT, Pro or Max request without one is refused, 400
`session_id_required`). The Provider API is sent `CommandCode-Session-Id`,
and Go's `/v1/generate` the same id as `x-session-id`, where the CLI sends
its session's. The id is the same on every request of a conversation and
new for the next: a UUID made from the hash of the account's key and the session the agent
names (in magpie `x-magpie-session`, or OpenCode's and other agents'
session headers), else the conversation OpenCode or magpie names the
request by (`chat.headers`). So one conversation on two accounts has an id
on each, and the session itself never goes to Command Code. A request that
names none has its account's id for as long as the plugin runs. One already
sent as `CommandCode-Session-Id` goes as it came, when it is printable ASCII
of at most 256 characters, as Command Code takes it.

The plan is read from `/v1/billing/subscriptions`. It is cached for 10
minutes; after a failed read, the plugin tries again after 1 minute.
When the plan isn't known yet and the Provider API refuses the key with
"Your Go plan doesn't include API access", the key is taken as Go's from
then on (and saved so with it), and a chat completion is sent again to
`/v1/generate`.

## Zero Data Retention

[Zero Data Retention](https://commandcode.ai/docs/resources/zdr) sends
requests only to upstreams that keep no prompts or replies. It is off
until you turn it on, either way:

- **In magpie**: turn on **Zero Data Retention** in the Command Code
  provider's editor (magpie v0.1.1231 or later). The switch is read at
  each request, so it needs no restart.
- **Anywhere** (OpenCode too): set `CMD_ZDR=1` in the environment of the
  process the plugin runs in, as for Command Code's CLI. Only `1` turns it
  on.

While it is on, every request for a reply carries `x-cmd-zdr: 1`, on the
Provider API and on Go's `/v1/generate` alike, as the CLI sends it with `CMD_ZDR=1`.
ZDR requests usually cost more. A model with no ZDR upstream is refused,
and the refusal reaches the agent as Command Code said it: on the Provider
API a 422 with code `cmd_zdr_no_providers`, on Go a 400 whose type is
`cmd_zdr_no_providers`. Turn the switch off, or pick another model.

## Web search

Command Code's Provider API runs a client's web search tool for 12 of its
models: Claude Sonnet 5.5 and Claude Haiku 5.5 on Messages, and GPT-6
Luna, GPT-5.6 Sol, GPT-5.6 Luna, Grok 4.5, 4.6 and 4.7 and the four Muse
Spark models on Responses. The list marks them `searchTool`, so magpie
sends them the search as the client sent it; every other model, a Go
account's and every model under Zero Data Retention (which refuses the
tool) is searched for by magpie.

### Command Code's search, for magpie

The CLI's own `web_search` is run by Command Code's service, not the
model's vendor, so it serves every model
([commandcode.ai/docs/reference/tools#web](https://commandcode.ai/docs/reference/tools#web)).
The plugin gives magpie that service as one of its web search APIs,
**Command Code** in Settings › Models › Web search (magpie's search hook,
signed in as one of your Command Code accounts, with no key of its own).
magpie uses it for the models that can't search by themselves.

Each search is asked as the CLI asks it: `POST /v1/web-search` with
`{query, numResults}` (1 to 10) and the CLI's headers, `x-cmd-zdr: 1`
included while Zero Data Retention is on. It answers the results' titles,
addresses and snippets. A refusal (out of credits, a window's limit, a key
turned away) rests that account for search only, never for its models.
Searches may count against the plan, as the CLI's do.

magpie puts it on the list by itself only while you have never set up a
search API; a list you set up stays as you left it, and you can add,
move or remove Command Code there.

## Models

The `config` hook declares the default list:

| Model | Context window |
|---|---|
| Claude Sonnet 5 | 1M |
| Claude Opus 5.5 | 1M |
| GPT-6 Sol | 1.05M |
| DeepSeek V4 Pro | 1M |
| DeepSeek V4 Flash | 1M |
| Kimi K3 | 1M |
| GLM-5.3 | 1M |
| MiniMax M3 | 1M |

Once signed in, the `provider.models` hook replaces the default list with
the account's own:

Command Code's `/models` list is the same for every plan. A plan's list is
that list less the models the plan may not use, as the CLI's own table
(command-code 1.79.2) has it:

- **Go** and **GOAT** may not use the premium models (Claude Sonnet 5 and
  Opus, GPT-6 Sol, GPT-5.6 Terra, …). Go is also blocked from GOAT's own
  (Claude Sonnet 5.5 and Haiku 5.5, GPT-5.6 Sol, Grok 4.6 and 4.7, …).
- **Pro** may not use Claude Opus and Fable, GPT-6 Astra, GPT-6.1 Sol and
  Fugu Ultra; **Provider** may not use GPT-6.1 Sol.
- **Max**, **Ultra** and **Teams Pro** may use every model.

An account with bought or free credits may use every model, and so may one
whose plan can't be read: then the whole list is shown. A model the plan
doesn't have is still refused by Command Code (403 `MODEL_NOT_IN_PLAN`), and
that refusal reaches the agent.

- **Every plan but Go**: the Provider API's `/models` list. Each model's
  `supported_endpoints` picks the API it speaks.
- **Go**: the same `/models` list, asked without the key (it answers
  without one, and Go's key has no Provider API). That is 56 models as of
  2026-10-13. When the list can't be had, the CLI's own Go table (57
  models) stands in.

  The Go models carry their reasoning levels, and a requested level is
  fitted to the nearest one the model has.

Thinking can be turned off on the Provider API for DeepSeek V4 Pro, V4
Flash, V4 Flash Vision (exp), V4.1 Flash and V4.1 Flash Fast. These models
offer an off level (`none`), and the plugin sends it as Command Code's
`reasoning_effort: "off"`. A client's own `"off"` is sent the same way. The
other models, DeepSeek V4 Flash Fast and Kimi K3 among them, refuse `"off"`,
so turning thinking off sends them no level. Go's `/v1/generate` hasn't
been tried with `"off"`, so it is sent no level there either.

The `/models` list doesn't say which models take images. A model is marked
as taking them when it is a Claude model, or when the default list or the
CLI's table says so. For any other model the plugin says nothing either
way, and magpie answers from models.dev, as its built-in did.

## Jev, a decision model

Command Code serves TypeSafe's Jev (`typesafe/jev`), a decision model: it
answers typed questions (`{"state", "questions"}`) with probabilities, and
holds no conversation. Its `/models` list doesn't name it, so the plugin
adds it to every plan's list, marked `decides`, and sets `decide` on the
provider. magpie then offers it as a routing group's classifier and at its
`/v1/systemone` (as `commandcode-plan/typesafe/jev`), never to an agent to
chat with. A question goes to `POST /provider/v1/systemone` as the CLI
(1.100.3) sends it, with the CLI's headers, and Zero Data Retention when the
switch is on. Command Code decides which plans may use it; a refusal reaches
magpie with its status, as a chat's does.

## Not included

- Usage and quota (`/v1/billing/credits`, the 5-hour and weekly windows).
- Switching between several accounts. OpenCode keeps one sign-in per
  provider.
