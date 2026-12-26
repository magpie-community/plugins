# @magpie-community/opencode-devin-auth

Signs in to a [Devin](https://devin.ai) subscription, the account the
`devin` CLI uses, and makes its requests, in OpenCode and in magpie.
Provider id: `devin`.

## Signing in

An account is the CLI's session token (`devin-session-token$…`) or a key
made in Devin's settings. There are three ways to add one:

- **Devin (browser)**: the CLI's own `devin auth login`, run by the
  plugin. It is a PKCE sign-in through `app.devin.ai/auth/cli/continue`
  back to a callback on `127.0.0.1`. The code is exchanged for the token
  at `server.codeium.com` (`ExchangeDevinCLIPKCECode`).
- **Devin CLI's sign-in**: takes the account the CLI is signed in to, from
  its `credentials.toml` (`$XDG_DATA_HOME/devin/`, by default
  `~/.local/share/devin/`; `%APPDATA%\devin\` on Windows). The file is only
  read, never changed.
- **Devin API key (cog_…)**: a key typed in, such as a service user's
  `cog_…` key. It is sent as a sign-in's token is (chat and usage), and is
  never renewed. The first usage read names the account.

The plugin names the account as Devin does when asked with the token
(`GetUserStatus`: its email, organization when named, and tier). When Devin can't tell, and the CLI
is installed, it asks `devin auth status`, run with a data folder of the
plugin's own, `~/.cache/opencode-devin-auth/<hash of the token>/`, so the
CLI's own sign-in is never touched. A CLI that reads another
`credentials.toml` than that folder's (on Windows it reads
`%APPDATA%\devin\` whatever it is run with) isn't asked: it would name
its own account. Otherwise the account is named
`Devin · <fingerprint>`, using a one-way fingerprint of the API server
and session token. Repeating the same sign-in keeps its slot, while two
accounts whose identities are both unreadable no longer replace each
other.

The token is kept where OpenCode keeps sign-ins (`auth.json`; in magpie,
`plugin-auth.json`) as `{ "type": "api", "key", "metadata": { "email", "plan", "orgId", "teamId" } }`.
Devin doesn't expire it on a schedule, so there is nothing to refresh;
when it is refused, requests fail with a 401 saying to sign in again,
and the usage read marks the account signed out (`signIn: "expired"`), so
magpie passes over it and offers Sign in again on its row. A clean read
takes the mark off.

## Requests

Devin serves chat through Windsurf's API server, as the CLI does:
`POST https://server.codeium.com/exa.api_server_pb.ApiServerService/GetChatMessage`,
a Connect RPC in protobuf, with `Authorization: Basic <token>`.
`WINDSURF_API_SERVER_URL` moves the server, as it does for the CLI.

The plugin's `fetch` handles this:

- It turns OpenCode's chat completion into the CLI's request (devin-cli
  3000.11.3).
  - The system prompt goes at the head of the first user message.
  - Each tool's description goes there too, in a `<tool_descriptions>`
    block, and the tool is sent with a pointer to it. Devin answers "an
    internal error occurred" to some agents' tool descriptions when they
    are sent as the tools' own.
  - Each parameter's description goes there as well, under the tool's
    entry ("Parameters:", one line per parameter path), and the schema is
    sent without them (since 0.1.47). Devin answers "Unable to process
    request due to an MCP configuration issue" to schemas carrying some
    agents' own parameter descriptions, whatever the tool is named:
    Cursor's Read, Grep, Glob, WebSearch, ReadLints and EditNotebook were
    each refused alone. That refusal is a 400, as the same tools are
    refused again on any account.
  - A tool call the conversation never answered is answered with "Tool use
    was interrupted and did not produce a result."
  - Devin's call ids (`Bash:0#…`, `call_…#…`) go to the client of
    `[A-Za-z0-9_-]` only and at most 64 characters, so a session can move
    to OpenAI or Anthropic (0.1.54): a short one as `dv_` and its
    base64url, a longer one as `dx_` with its hex runs packed as bytes
    (`call_…#…`, 54 characters, goes out as 49), both carrying the whole
    id, so it goes back to Devin as Devin gave it with nothing kept. A
    shape that still doesn't fit goes out as `dh_` and its sha256's head,
    the id kept 30 days in `$XDG_DATA_HOME/opencode-devin-auth/call-ids/`
    on this machine. A session from before 0.1.54 keeps the long `dv_` ids
    it already has, which OpenAI still turns away.
  - A call's name goes back as one the model's vendor takes (0.1.59,
    #3002): without the white space round it, and any other name the
    vendor would refuse (a space or brackets in it, too long, none) as its
    letters and a hash of the whole, the same on every turn and never an
    offered tool's. Devin answers a request that holds a refused name with
    a 400, and a conversation keeps its calls, so one such call ended it.
  - Images must be inline (`data:` URLs). The images a tool returned go
    with its result, as magpie's built-in sends them: a tool message's own
    `image_url` parts, and the ones magpie's gateway puts in the user
    message after the results ("[From the result of …]"). In OpenCode
    the result's images go on its own tool message too, a result of an
    image alone included (0.1.52, #1979).
- The Claude models are asked on Anthropic's Messages API
  (`@ai-sdk/anthropic`, `POST …/devin/v1/messages`); every other model
  stays on chat completions (since 0.1.28, #566). A failed tool result
  says so in its text, "Error: " first (0.1.29).
  - Each text block, system block, tool call turn and tool result is a
    `ChatMessagePrompt` of its own, in the order the client sent them, and
    one the client marked with `cache_control` carries
    `prompt_cache_options {type: EPHEMERAL}` (field 8), as the devin CLI
    marks its own. Blocks joined into one message lose the mark: a grown
    history then read only ~558 tokens from the cache.
  - Mid-conversation `role: "system"` notices stay in the history as user
    prompts, with their block boundaries and cache marks. A notice that
    arrives before pending tool results follows those results, as Devin
    requires; it does not replace them or join the stable system prefix.
  - Claude Code's `x-anthropic-billing-header` line isn't sent: its
    `cch` changes every turn.
  - The reply comes back as Anthropic's message or events, with the
    cache's read and write in `usage`. `/messages/count_tokens` is a 404.
- A request past 8 KiB goes gzipped, as the CLI sends it (since 0.1.21,
  #275): Devin turns a body past 10 MiB away with 413.
- It turns the streamed reply back into a chat completion, streamed or
  not: text, reasoning, tool calls and usage.
- A reply Devin breaks off is an error. One streamed to an agent that
  speaks Chat Completions itself, and that has said something with no tool
  call begun, ends cut short instead, with a note saying so, a `stop` and
  `[DONE]` (#91). Claude Code, Codex and any other agent whose request
  magpie made over into a chat one get the error and ask again, since
  0.1.58 (#2685). That needs a magpie that names the API the agent speaks
  (`x-magpie-caller-api`).
- A call's name comes in without the white space round it: Gemini 4 names
  one " mcp__example__get_item" now and then (0.1.59, #3002). A name of
  white space alone is no call, and its arguments go nowhere. A turn whose
  only call has none is an error, told as a reply broken off is.
- A Gemini model's reply goes back with its thought signature, as the CLI
  sends it: on the prompt with the reply's calls (or its words), with
  `signature_type` "gemini" and the model that wrote it (since 0.1.41).
  - On chat completions the signature goes to the client on the step's
    first call, as `extra_content.google.thought_signature`, where
    Google's OpenAI-compatible API gives it: in the whole message, and
    in the streamed delta that opens the call, which waits for it (since
    0.1.49, #1769). The client's history brings it back, so it survives
    a restart, and a step another provider answered goes back unsigned.
    The model sent with it is the one the plugin noted it from, else the
    request's own.
  - A history with none on a call, a Messages `tool_use` and a reply of
    words alone go back with the signature the plugin kept by the
    reply's call ids (or words), in memory: after a restart, those go
    back unsigned.
- Failures keep their statuses: a refused token is a 401, a usage limit a
  429, a prompt too long for the model a 400. Devin answers a request too
  large for it (32 MiB or more to its GPT models) with resource_exhausted
  "an internal error occurred": that is no usage limit, so no account
  rests for it; a request of 16 MiB or more is told as a 413 (too large),
  for the agent to compact, a smaller one as a 502 (since 0.1.51).
- Devin answers "There is an issue with this request, please try a
  different model" to a long conversation it can't take, and every turn
  after fails the same (since 0.1.44):
  - A picture is sent as the type its bytes are (PNG, JPEG, GIF, WebP),
    not the one it was said to be: Devin refuses a PNG labelled JPEG.
  - A user message of white space alone isn't sent.
  - Thinking signed somewhere Devin can't check is sent again once
    without the signatures.
  - Past half the model's window (about four bytes a token), the refusal
    is a 400 "input is too long for the model's context", so the agent
    compacts.
- A reply with only metadata and usage is a 502, even when output tokens
  were counted. The plugin waits for actual content before opening a
  successful stream, so the gateway can try another channel.

## Keeping the cache warm

Devin keeps a prompt cache for 5 minutes, and has no longer TTL to ask
for (`PromptCacheOptions` has only `type: EPHEMERAL`; Claude Code's
`ttl: "1h"` has nowhere to go). After 5 minutes without a request, the
next turn writes the whole context again.

**Keep the cache warm** (`cache_keepalive`), a switch in the provider's
editor in magpie, **off by default** (#592), keeps it as the devin CLI
does (`cache_keepalive.rs`, 3000.11.205): after a reply that left at
least half its prompt in the cache (read or written), whatever it stopped
for (a tool call waiting too), the same
`GetChatMessage` is sent again every 285 seconds, byte for byte, with one
more user prompt, `continue`, and `max_tokens` 1. Each one reads the cache
and renews it. Unlike the CLI's, it also runs while the user is reading
the reply, not only while a tool or subagent works.

Each ping goes 285 seconds after the request before it was *sent* (the
real one, or the ping before), not after its reply ended: Devin renews the
cache when it takes a request, so a 30–47 s reply or a slow ping would
otherwise put the next ping past the 5 minutes (#626). A reply or ping
that took longer than the interval is followed by a ping at once.

- The conversation's next real request stops its pings; its own reply
  starts them again. Claude Code's next-input suggestion shares that session
  and is answered while the main turn keeps its existing ping schedule.
  A conversation is the session the agent names (in
  magpie, `x-magpie-session`, as the agent's own headers don't reach the
  plugin), the Claude Code subagent (`x-claude-code-agent-id`, in magpie
  `x-magpie-subagent`) and a hash of the
  instructions and the tools' names, so a subagent's or a permission
  check's requests never stop its lead's pings. The first user message is
  left out, as Claude Code Auto's permission check grows it with the
  history on every check (#620). A request that names no session is also
  told apart by its first message, where one that grew from a message
  seen before is still that conversation.
- A request cached only a short way in gets no pings: one whose last
  cache mark is early (a compaction request with its system marked and a
  long conversation after it), or whose reply says more of its prompt
  went uncached than was read or written, would have each ping send that
  part again as ordinary input (#1727).
- They stop on a 401, 402 or 429, after a ping that left more than half
  its prompt uncached, after two pings in a row that read less than half
  their prompt from the cache (one that wrote the rest, as when the cache
  had lapsed, made it warm again), at the most pings (6), when the switch
  goes off, and with the plugin host's process. The timers never keep a
  process running.
- The plugin's options change the interval and the most pings:
  `cacheKeepaliveInterval` (seconds, 30–299, default 285) and
  `cacheKeepaliveMaxPings` (1–50, default 6). In magpie they are set from
  the plugin's row on the Plugins page (Installed › Options, which starts
  from these defaults), or in its `plugins.json` entry; in OpenCode,
  `["@magpie-community/opencode-devin-auth", {…}]`. In OpenCode, which
  has no switch, `cacheKeepalive: true` turns it on.
- Each ping shows in magpie's request log and usage totals as a call of
  magpie's, *Cache keep-alive*, on the conversation's model and account,
  with its tokens and cost (a magpie that has `magpie.usage`, from
  11-01; #592). The pings go straight to Devin, never through magpie's
  gateway, which would re-shape the request so the cache no longer
  matched. One cut short by the conversation's next request isn't
  listed. An older magpie, and OpenCode, list none.

**The cost.** Each ping is billed as a cache read of the whole context, plus
a token or two. That is about a tenth of writing it again, but it is
spent whether or not the conversation goes on: six pings of a 300k-token
context read 1.8M cached tokens over 28 minutes, and if the user never
comes back, all of it is lost. It pays when the next turn comes after 5
minutes and within half an hour; a user who leaves a conversation for good
pays for nothing. So it is off until turned on.

## Models

Devin's models are families: `swe-2`, `claude-opus-5-5`, `gpt-6-sol`, …
Each family has variants at each effort (`swe-2-high`,
`claude-opus-5-5-xhigh`), and some have a fast or priority run
(`claude-opus-5-5-high-fast`). The plugin lists each family once, with
the efforts its variants are at, plus its fast or priority run
(`claude-opus-5-5-fast`). The variant asked for is the one at the effort
picked, or the nearest the family has; with none picked, the family's
default. Variants at no effort (`glm-5-2-1m`) are listed as they are.
Adaptive and Fusion aren't listed; they route between models inside
Devin's own agent.

The `config` hook declares Devin's list as of 2026-11-05 (94 models).
Once signed in, the `provider.models` hook replaces it with the account's
own: what Devin tells the CLI's model picker for the account's token
(`GetCliModelConfigs`, the list `devin models list` prints), with or
without the CLI and on every system. Devin names every model to every
account and says which the account's plan doesn't serve (`disabled`), so
the list has the variants it serves: without Pro, SWE-2 Flash is at
medium alone, and a family with no variant it serves isn't listed, nor is
one picked before (since 0.1.57). When Devin can't be asked, the list
is the CLI's `devin models list`, if the CLI names the account Devin names
the token's (on Windows it reads its own sign-in whatever folder it is
given, so it answers only for that account); else the declared list. The
list is cached for 5 minutes; after a failed read, the plugin tries again
after 1 minute.

Which models take images is what Devin tells its CLI's model picker
(`GetCliModelConfigs`, each model's `supports_images`), asked once signed
in, with or without the CLI, and cached as the list is: `swe-2`, `swe-1.7`
and most others do; GLM-5.2, GLM-5.3, Inkling, Nemotron, DeepSeek V4 Flash
and V4 Pro don't. Before Devin is asked, or when it can't be, the declared
list says what Devin said on 2026-10-05. A model Devin says nothing of
takes models.dev's word.

## Not included

magpie's built-in Devin account does more than this plugin:

- **Usage**: the plan's quota windows.
- **Several accounts** at once.
- **Web search**: its stand-in for Anthropic's server-side web search tool.
