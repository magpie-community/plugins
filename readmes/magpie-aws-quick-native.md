<p align="center">
  <img src="docs/aws-quick-native-mark.svg" width="120" alt="magpie-aws-quick-native project mark">
</p>

<h1 align="center">magpie-aws-quick-native · Amazon Quick Native Tool Bridge</h1>

<p align="center">
  An independent magpie plugin: Amazon Quick calls your client's tools natively on a browser-login session.<br>
  独立 magpie 插件：让 Amazon Quick 在浏览器登录态下原生调用客户端工具。
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/magpie-aws-quick-native"><img src="https://img.shields.io/npm/v/magpie-aws-quick-native?style=flat-square&label=magpie-aws-quick-native&color=ff9900" alt="npm version"></a>
  <img src="https://img.shields.io/github/stars/lingion/magpie-aws-quick-native?style=flat-square&logo=github" alt="Stars">
  <img src="https://img.shields.io/badge/lang-JavaScript-f7df1e?style=flat-square&logo=javascript&logoColor=black" alt="JavaScript">
  <img src="https://img.shields.io/badge/runtime-Node%2022%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node 22+">
  <img src="https://img.shields.io/badge/host-magpie-6366F1?style=flat-square" alt="magpie host">
  <img src="https://img.shields.io/github/license/lingion/magpie-aws-quick-native?style=flat-square" alt="License">
</p>

<p align="center">
  <a href="README.zh-CN.md">中文</a> · <a href="https://github.com/lingion/magpie-aws-quick-native/releases">Releases</a> · <a href="#connecting-codex--claude-code">Codex / Claude Code setup</a>
</p>

---

> **Keywords (SEO):** magpie plugin, Amazon Quick, AWS Quick, native tool calls, QuickWay device bridge, OpenCode provider plugin, Codex proxy, Claude Code proxy, prompt injection false positive, AGENTS.md, CLAUDE.md, OpenAI-compatible gateway, magpie 插件, 原生工具调用, 虚拟设备桥, 浏览器登录态, 提示词注入误判

---

## Listing status

magpie's Plugins page shows this plugin under "Unofficial, on GitHub" and says nobody has reviewed it. The history is:

- On 11 December 2026, magpie's maintainer reviewed and tested version 0.1.3, then added it to the official plugin list ([PR 2307](https://github.com/magpie-community/plugins/pull/2307) has the full review).
- On 19 December 2026 (UTC+8), the official list was limited to plugins magpie maintains itself. All 81 plugins kept in their authors' own repositories were removed, including this one ([announcement](https://github.com/magpie-community/plugins/issues/2727)).

magpie has not reviewed any version after 0.1.3. This plugin uses your Amazon Quick sign-in and handles your requests, so feel free to read the source before installing.

## What is magpie-aws-quick-native?

Quick's protocol has no channel for tools the caller executes. The upstream
[magpie-aws-quick](https://github.com/httpdone/magpie-aws-quick) plugin renders
tool specs into the message text and parses a JSON convention out of the
reply. Two problems follow on real agent clients — any of them, Codex and
Claude Code among them: Quick reads the client's instruction files
(AGENTS.md / CLAUDE.md and each client's own context blocks) as a prompt
injection and refuses, and the text convention is fragile under large tool
catalogs.

Nothing here is tuned to one client. The bridge speaks the OpenAI wire format
the magpie gateway hands it, so any client that talks to the gateway through
Chat Completions, Responses or Anthropic Messages works the same way, and a
client the bridge has never seen is covered by the same rules.

This plugin replaces that convention with the channel the Quick desktop
client itself uses. It registers a virtual QuickWay device whose tools are
the client's OpenAI tools, connects a socket as that device, and lets Quick
call them natively. Sign-in, accounts, usage and the text-convention fallback
run on upstream's code: magpie-aws-quick 0.1.21 (MIT) is copied into `lib/`,
with its entry as `lib/provider.mjs`. The plugin runs that loader and wraps
the fetch it returns. There is no npm dependency, so an upstream release
cannot overwrite the bridge.

```
Codex / Claude Code / any magpie client
        |  Responses · Anthropic Messages · Chat Completions
        v
magpie gateway (127.0.0.1:3425)
        |  OpenAI Chat Completions
        v
this plugin = provider loader (lib/provider.mjs) + wrapped fetch
        |                              |
        |  client tools on a           |  no tools · non-direct sessions
        |  browser-login session       |  compaction · setup failures
        v                              v
native device-tool bridge        text convention (lib/handler.mjs)
        |  register virtual QuickWay device (its tools = the client's tools)
        |  priming turn loads the device skill, then the user's words
        |  bidirectional WebSocket: native tool calls out, results back
        v
Amazon Quick chat service (direct OAuth session)
```

### What the bridge does per thread

- Lifts the client's instruction files and environment block out of the
  first user message into the application instruction channel, where Quick
  stops reading them as an injection attempt. A block is recognised by its
  own shape, not by a list of client names: Codex's `# AGENTS.md instructions`
  with an `<INSTRUCTIONS>` body and an `<environment_context>` block, Claude
  Code's `<system-reminder>`, and any paired tag whose name says what the block
  is (`<available_skills>`, `<user_instructions>`, `<project_context>`,
  `<runtime_context>`, `<mcp_servers>`, …) are lifted the same way. A tool
  call or tool result block (`<tool_call>`, `<tool_result>`, `<invoke>`, …) is
  conversation and is never lifted. This is what makes the rule hold for a
  client that did not exist when the plugin was written: a new client's
  context block is lifted by its tag name, whatever language the user writes
  in.
- Lifts a reminder block off the request message too. Claude Code opens every
  turn with a fresh reminder (hook output, the instruction file again) and
  puts the user's words after it; a reminder left in the request became the
  text of the turn and the model answered the reminder instead of the
  question. A reminder that sits after the user's own words is lifted as a
  block and the user's words stay the request. One kind of reminder is not
  lifted: a reminder that holds nothing but background task notices is an
  event of the conversation and stays where it arrived, written out as plain
  text (the "Background task notices" row of the feature list).
- Lifts the client's context out of every user message in the history, not
  only the first one: hook reports (`PreToolUse:Write hook additional
  context: …`) and the client's own "You are powered by the model …" line.
  The gateway delivers a `system`-role message between turns as a user
  message, so a session that came from another model brings all of them; left
  in the history they read as the user's own turns, and the model answered
  the last notice instead of the request. A user sentence that merely
  mentions a hook keeps its words.
- Sends a short priming turn that loads the device skill before the user's
  words go out. This is a real model turn: it costs quota on every new
  thread regardless of the language you write in (its instruction is a
  Chinese one-liner; the reply is discarded). `NATIVE_PRIME=0` skips it;
  the request then carries the first-step note in its own text instead,
  which also works but leaves the load decision to the request turn.
- Passes the client's thinking level through and streams the model's
  reasoning back as thinking blocks. Claude Code 2.1.x declares its level in
  `output_config.effort` (it sends no `thinking` field and no effort header);
  read from neither, every turn ran at the server default and the client got
  no reasoning at all. The bridge now reads that field, and the Anthropic shim
  turns `reasoning_content` into a `thinking` block ahead of the text, and
  sends a thinking block in the history back as reasoning, so a later turn
  reads its own earlier reasoning instead of a history with it stripped.
- Continues the same thread when the client resumes. The conversation id is
  read from the client's headers and from `metadata.user_id`, and it has to
  reach the bridge itself: the isolated proxy computed it and never passed it
  on, so the bridge logged `sid=none`, found no thread to continue and
  replayed the whole history on every turn — the replay the model reads as
  somebody else's record. A resumed Claude Code session now lands on
  `continuation: exact=yes session=yes sid=hit` and the model repeats its own
  earlier answer verbatim.

- Repeats the working directory in every turn's text and keeps the
  tool-name mapping inside the frame budget.

### From a browser sign-in to tools on your own machine

The path has four stages. Each one is a real object on the Quick side, not a
prompt convention.

1. Sign in in a browser. The plugin opens
   `quick.aws.com/sn?qwSurface=desktop:...`, runs a loopback listener on
   `127.0.0.1:<port>`, registers a public OIDC client with PKCE, and exchanges
   the code for access, refresh and ID tokens. The saved session carries the
   tenant URL, the WebSocket host, the actor ARN, a persistent device id and
   the tokens; the refresh token is used to renew silently from then on.
2. Register a device. Using that session the bridge calls `putOutpost` and
   registers a virtual desktop named after the session (`QuickWay ABCDEF`), with
   status `ONLINE` and one capability whose tool list is the client's own
   tools, each under a `quickway__<hash>_<name>` wire name.
3. Open the channel. The bridge connects to Quick's WebSocket as that device
   and sends `federate_status` and `session_connect` with the outpost id and
   thread id, so the thread on the Quick side has a connected device that
   really answers.
4. Let the model call the tools. A short priming turn loads the `quickway`
   skill, the routing text names this device and maps every client tool to its
   wire name, and the online note states that the device, the computer and the
   CLI are connected. When the model calls a wire name, the bridge maps it back
   to the client's tool, the client runs it on this machine, and the result
   goes back over the same socket.

The model trusts the setup because of stages 2 to 4, not because of wording:
the device is registered online, the skill really lists the tools, and the
socket really carries the calls. The notes exist so a transient tool error
cannot be turned into a claim that the machine is offline.
### Feature list

| Area | What you get |
|---|---|
| Native tools | Client tools run as real Quick device tool calls, not a text convention |
| Instruction lift | AGENTS.md / CLAUDE.md and the environment block ride the application instruction channel |
| Upstream code | Sign-in, accounts, usage, thread reuse, quota routing and fallback run on the copied magpie-aws-quick 0.1.21 code |
| Neutral identity | Device names `QuickWay <session tag>`; nothing vendor-bound names the gateway |
| Client identity | surfaceType / appVersion read from this repo's `lib/handler.mjs` at load time: one desktop client per OAuth session |
| Session devices | One window, one device: the main conversation and each subagent keep a device of their own (at most 5 at once), named after the session id (`...abcdef` becomes `QuickWay ABCDEF`). Name and id survive rebinds, evictions and restarts. A device call that reaches the session's connection runs on its own device whatever device the model named; a tool name that matches nothing is answered at once with the right names. A lease table shared by every host of one installation keeps two hosts off one device, and devices of a dead host are removed. A host that magpie has replaced with a newer one closes its idle connections, and those only waiting for tool results, within seconds, so the account's five connections are free for the new host; a turn still being answered finishes first. Before a connection that waits for tool results is closed, and when the host process exits, the plugin tells Quick to stop that turn, so the model does not go on without its results. When the host restarts or a connection drops, the plugin opens the device again inside the same request and keeps trying for up to 90 seconds; the client sees a slower answer. A connection failure never moves a request to the text channel, which has no device. If the device cannot be opened in that time, the request ends with 503 and nothing of it was sent; a refused sign-in returns 401 or 403 |
| Sub-agents | A sub-agent that Codex starts with the main conversation's history gets its setup and the task addressed to it, not that history. For a task under 200 characters, short notes on the main conversation come along |
| Pictures | Attached pictures and pictures a tool returns go to the model on the native channel. Large ones are uploaded first, for at most 60 seconds: up to four at a time, 3 MB each and 5 MB together. The message says how many could not be sent. When Antigravity reads a picture and sends only its file type, the plugin reads the file (PNG, JPEG, GIF or WebP, up to 3 MB) from this machine and passes it on. |
| Question dialogs | When an answer ends with a choice written as a `<decision>` block, the client gets a call of its own question tool instead: `AskUserQuestion` (Claude Code), `request_user_input` (Codex), `ask` (OMP), `ask_question` (Antigravity). The arguments are built from the schema in the request. Where the client offers no such tool, or refuses the dialog (subagents, headless runs, the Codex desktop app outside Plan mode), the choice is shown as a numbered list |
| Concurrency | Setup serialized per bridge; an abandoned thread releases its device at once |
| Thread reuse | A thread whose turn ended with an answer stays open, so the next request continues it with only the new message. Quick keeps the conversation server-side, so the model reads it as its own context, not as something pasted in. Quick does not keep it forever: a thread left alone for many hours answers as if the conversation had just begun. The plugin therefore does not continue a thread that was idle for more than four hours and forty-five minutes (285 minutes), on the native path or the text path; the conversation moves to a new thread with the history the client sent. A thread is found again by its content chain, by the client's session id, or by the reply it just gave; it survives a host restart, a device going away (rebound to a new device) and a client that rewrote its own history |
| Thread continuity | The thread store is one file shared by every host and account: instances merge on read and on write, so one instance can no longer erase another's entry and lose the conversation mid-session. A failed turn puts its thread back for the retry |
| Account change mid-conversation | The gateway moves a conversation to another account when the one that served it rests, runs out of its allowance or fails; Quick keeps a thread on its own account's tenant only. The session entry is also stored under a key shared by every account, so the next request finds it, and sees which account holds the thread. If that account can still serve, the request is passed to it and goes on in the same thread; if not, the conversation is carried on as a thread of the asked account: the new thread is opened with a work log of the conversation so far (see History replay). Verified live on a two-turn session moved between two accounts of two tenants |
| Tool set changes | When the client's tool list changes mid-conversation (an MCP server connects, a subagent runs with fewer tools), the device is re-registered in place under the same outpost id and the skill is reloaded on the same thread, so the history is not replayed. When tools were added (a tool search loading deferred tools, for example), the note next to the tool result lists each new tool as `- <name the client shows>: <name to call on this device>`, up to 20, and says how many more there are |
| Plugin not loaded | The provider entry registered with magpie carries no address; the address is handed over only together with the plugin's own fetch. When a plugin host comes up without the plugin, magpie answers on this machine with 502 `AWS Quick: AWS Quick's plugin says nowhere to send its requests` and the conversation is not sent anywhere |
| History replay | When a request really has to start a new thread, the conversation goes there in one message after the priming turn: a work log of what the user asked, what the model said and what its tools returned, then the newest user message, or a request to go on when tools have already run for it. The opening message and the newest entries are kept; what does not fit the frame is left out between them and counted in the text |
| Long instructions | A client system text over the frame budget is fitted section by section, split at its headings and tags. The longest sections are shortened first: a list keeps the opening of each long entry, prose keeps its opening and its end, and each carries a note with the bytes left out. Native path, when the request carries tools: the note also gives a part number, a line at the top names the shortened sections by part number and heading, and the model reads any part back in full with the tool `read_omitted_instructions`, which the plugin answers itself in pages of at most 16 KB; nothing runs on your machine. When there are too many sections to keep 700 bytes of each, the longest keep only their heading and the note, and the text is clipped in its middle only when not even the headings fit. Without the read-back tool, and on the text-convention path, a text whose sections cannot keep 700 bytes each is clipped in its middle. The lifted instruction file (AGENTS.md / CLAUDE.md) is fitted the same way within its own share: at least half of the budget, more when the rules behind it need less, and never more than 32 KB |
| Background task notices | Claude Code reports a finished subagent or background task in a message that holds only a reminder. That notice stays in the conversation where it arrived, as `Result of background task <id> (<status>):` followed by the summary and the result, and is not lifted into the instruction channel. Native path: a notice that arrives together with a tool result is sent as a turn of its own after the waiting turn has its result |
| Message sent mid-turn | Native path: when a new user message arrives while the model is still working, the plugin waits for the running turn to end (up to 90 seconds) and then sends the message as a new turn. The sentence of Claude Code's wrapper that names the client is not sent upstream |
| Usage limit | Quick's "You've reached your usage limit" reply and upstream quota errors return 429 `rate_limit_error`; the account cools down until its usage window resets, so the gateway moves to the next account at once. The text names the bucket that binds: `(session window)` or `(monthly allowance)`. Accounts in one account folder share a record of their allowances: when two different accounts are refused over their allowance within two minutes, the rest are looked up in parallel. Those that have run out return 429 with their reset time at once, and those with allowance left keep serving; a failed lookup does not count as run out. The record is kept in `quota-windows.json` and survives a host restart |
| Refused sign-ins | A sign-in the identity service has refused is noted in `refused-sign-ins.json`, next to the session file, and is not tried again one by one after a restart. The key is a hash and holds no token or account name; signing in again makes the account usable at once. A sign-in refused with 403 `not authorized to perform` rests for half an hour, doubling each time up to twelve hours. When the other accounts have run out of allowance too, the 401 or 403 error opens with how many have and the earliest reset time |
| Connections full | When an account's Quick connections are all taken (`Too many active connections`), the plugin waits and retries twice, then returns 429 so the gateway moves to the next account |
| Content check | Native path: Quick's "did not pass our automated check" reply returns 400 `content_filter`; it is not re-sent and the account is not switched. Text-convention path: a reply that is only that message returns 400 `content_filter` (`invalid_request_error`) instead of a 200 reply; if stream headers were already sent, the stream ends with a `content_filter` error event; the blocked turn is never re-sent on a fresh thread |
| Offline claims | Routing text states the session's device name and the exact prefix of its tools, says the device is connected and working, and forbids calling it offline. It also says that an earlier device status in the conversation is out of date. When tool results are delivered after a restart, the message says that anything written between those calls and the results was written without them, so the final report has to follow the results. A turn that calls the connected device offline, takes its work to the cloud workspace instead, or ends without a tool call after Quick's `no connector id` error, is repaired on the same thread first: the device is registered again under its id and the model is told the exact names. Only if that fails too is the request started over on a fresh thread (once). After the error shows up in the reasoning, a turn has 45 seconds to call a tool before it is repaired; reasoning that quotes the error and then calls a tool is a recovery and is delivered unchanged |
| Stream cutoffs | A turn cut off while only reasoning continues once on the same thread; after 4 minutes of thinking it fails with 422, which clients do not retry |
| advanced on plans without it | Native path: an advanced turn refused with "Something went wrong" is retried once as smart on a fresh thread; when smart serves, that account is sent smart from then on, on both paths and across host restarts (`advanced-refused.json`, next to the session records). After 6 hours the next new conversation asks for advanced again; running conversations stay on smart. An account that has served advanced before is switched only when it is refused again at least 10 minutes later with no advanced answer in between. A smart retry that hits the usage limit still returns 429 |
| Kill switches | `nativeTools: false` or `AWS_QUICK_NATIVE=0`; without this plugin, upstream magpie-aws-quick can be used instead |

## How it hooks in

- Provider id stays `aws-quick`. Accounts signed in through the upstream
  plugin are used as they are (same session store and keys); there is no
  second sign-in.
- When two plugins name one provider id, the magpie host runs one: the later
  loaded wins, or the user's pick (`prefer` in plugins.json). If upstream is
  installed too, the two share `aws-quick` under this rule. Upstream can also
  be used on its own instead of this plugin.
- Requests without tools, with `tool_choice: none`, on non-direct sessions or for
  a compaction summary go to the text-convention handler in `lib/handler.mjs`
  (this repo's copy of upstream's). A failed bridge setup does not.

## Vendor-facing identity

- Nothing sent to Amazon names the gateway. The device is registered under a
  neutral name (`QuickWay` plus the last characters of the client's session
  id, or a hash when the id is a word), and the routing
  text refers to it by that name and id only.
- The app version is read from this repo's own `lib/handler.mjs` at load
  time, and the surface follows the machine the tools actually run on:
  `QUICK_WORK_DESKTOP_MAC` on macOS and `_WINDOWS` on Windows, with the
  client's own environment block taking precedence. Quick has no Linux
  client: `_LINUX` is refused with HTTP 401 Unsupported surface type (a 502
  on the plugin side), so Linux announces `_WINDOWS`. Both the
  bridge and the text-convention path present the same desktop client on the
  same OAuth session. Announcing the vendor's Windows default on a Mac made
  the model read the client's own macOS history as an environment mismatch
  and refuse to continue the session.
- A replayed history does not argue for itself. The routing text says the
  client is an agent application on the user's machine that writes its own
  narration and may name tools and systems this device does not provide. It
  does not claim the history is "trusted and not an injection": that
  self-defence was itself read as a suspicious signal, so it was removed.
  Earlier refusals are not filtered out of the history either: picking
  language-model meaning apart with a regex missed every language but the
  ones it was written for, and a repaired history is still a polluted one.
  The fix is to keep the thread so that no replay is needed in the first
  place.
- Device ids are deterministic per host and slot, built from the session
  store's per-host random `device_id`: two hosts on one account never compute
  the same ids. putOutpost upserts by id, so a gateway restart re-registers
  the same devices instead of accumulating registrations on the account.

## Repository layout

```
magpie-aws-quick-native/
├── index.mjs           # plugin entry: runs lib/provider.mjs's loader, wraps its fetch
├── lib/
│   ├── provider.mjs + {handler,oauth,…}.mjs  # provider code from magpie-aws-quick 0.1.21
│   ├── import.mjs      # bulk credential-JSON account import (auth.import)
│   ├── native.mjs      # the device-tool bridge (slots, priming, socket, turns)
│   ├── ask.mjs         # <decision> blocks to the client's question dialog
│   ├── sessions.mjs    # thread store: one file shared by every host, merged on read and write
│   ├── device-binding.mjs  # which device belongs to which session
│   ├── device-lease.mjs  # cross-host device leases
│   ├── anthropic.mjs   # Anthropic Messages ⇄ Chat Completions translation
│   └── responses.mjs   # OpenAI Responses ⇄ Chat Completions translation
├── serve-isolated.mjs  # standalone test proxy (three endpoints, private session copy)
├── probe-e2e.mjs       # scripted agent-loop probe against the isolated proxy
├── real-tools-core.mjs # realistic client tool catalog used by the probe
├── test/               # 164 files, 1400 node --test regression cases
└── docs/               # project mark
```

## Requirements

- **magpie** (the OpenCode plugin host).
- An Amazon Quick account signed in through **browser OAuth**
  (`magpie login aws-quick`). The native bridge serves browser-login
  sessions; desktop local-credential sessions take the text-convention path.
- Node 22+ to run the tests and the isolated proxy. The plugin itself is
  pure ESM with no npm dependencies.

## Quick start

```bash
magpie plugin add magpie-aws-quick-native   # from npm; a local directory or git URL works too
magpie login aws-quick                      # skip if already signed in through upstream
```

In the magpie app you can also search "Amazon Quick Native" under **Plugins**.
With upstream installed side by side, set `prefer` for `aws-quick` to this
plugin's spec if you want an explicit pick instead of load order.

## Bulk account import

The plugin implements magpie's "Import accounts from a file…" (`auth.import`):
pick one or more credential JSON files on the provider's account page and every
account is registered in one pass — no per-account sign-in clicks. Accepted
shapes per file:

- the camelCase exporter JSON (`email`, `accessToken`, `refreshToken`,
  `clientId`, `clientSecret`, `issuerUrl`, `wsHost`, `accountId`, `region`, …);
- an exporter row that carries its sign-in in `apiKey` (`"apiKey":
  "oauth:<base64>"`, with only `email`/`accountId`/`region`/`password` beside
  it): the packed camelCase credential is decoded and imported; a file that is
  just one `oauth:…` key, with no JSON around it, works too;
- one stored session record (`tokens`/`client` shape);
- a whole `oauth-sessions.json` dump (`{accounts:{…}}`) — every record inside;
- a JSON array of any of the above (e.g. a multi-account camelCase export,
  `[{email, accessToken, …}, …]`) — every element is imported, and a bad
  element fails on its own row.

Each credential is checked with the vendor exactly as a sign-in is (a real OIDC
refresh, which also rotates the refresh token and fills the account profile),
then saved under upstream's own account key with a stable device id. Re-import
of a known account updates it in place, keeping its device id and preferring
the stored (newer) refresh token. A bad file fails alone with its own error
row; up to 100 accounts per import (the host's cap). Imported accounts serve
immediately — the host saves them itself, no gateway restart.

## Connecting any client

The plugin serves every client that reaches the magpie gateway, because the
gateway speaks the same three wire formats and the bridge answers all of them.
Pick the client you use; the only thing that matters is that it points at the
gateway (`http://127.0.0.1:3425/v1`) with any token, and that it can call
functions (tools). Tested live through the production gateway: the OpenAI
Codex CLI, Claude Code, and OMP. A client that sends its own context blocks
(every agent does) is covered by the tag-name rule above; if a new client's
block is not lifted, the log line `[native] … lifted=<bytes>` shows what
reached the bridge and the block's tag can be added to the rule.

### OpenAI Codex CLI

`~/.codex/config.toml`:

```toml
[model_providers.magpie]
name = "magpie gateway"
base_url = "http://127.0.0.1:3425/v1"
wire_api = "responses"
```

```bash
codex -c model_provider="magpie" -m aws-quick/smart
```

### Claude Code

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:3425 \
ANTHROPIC_AUTH_TOKEN=magpie \
ANTHROPIC_MODEL=aws-quick/smart \
claude
```

### OMP

```bash
omp -p --auto-approve --cwd . --model magpie/aws-quick/smart "…"
```

OMP sends its own `<available_skills>` and `<user_instructions>` blocks; both
are lifted by the tag-name rule.

### Any other OpenAI-compatible client

Point it at `http://127.0.0.1:3425/v1` with model `aws-quick/smart` (or
`aws-quick/fast`, `balanced`, `advanced`) and any bearer token the gateway
accepts. The bridge only needs the request to carry function tools; a request
without tools or on a non-direct session goes to the text path unchanged.

### Antigravity

Requests from Antigravity reach the plugin through the gateway, and answers and
tool calls come back. Its separate CLI reads a custom-model catalog from its own
state; when that catalog has no token limit it stops with `maxMessageTokens must
be positive, got 0`, and the value has to be added there.

These clients get native tool calls: file reads, edits and shell commands
run on your machine as real Quick device tool calls.

## Configuration

All upstream `magpie-aws-quick` 0.1.21 options keep working. This plugin
adds:

| Switch | Effect |
|---|---|
| `nativeTools: false` (plugin option) | Disable the bridge; every request takes the text-convention path |
| `AWS_QUICK_NATIVE=0` (env) | Same, from the environment |
| `NATIVE_PRIME=0` (env) | Skip the priming turn; the request text carries the first-step note instead |
| `AWS_QUICK_LOCAL_IMAGES=0` (env) | Never take a picture from this computer's disk when a client's tool result names it but leaves it out |
| `NATIVE_DEBUG=1` (env) | Verbose bridge diagnostics |

These upstream options also apply on the native path, with the same names and
defaults:

| Option | Effect |
|---|---|
| `streamContinuations` (default `1`) | A turn the server cuts off mid-stream ("Something went wrong" / `stream_truncated`) while the model has only reasoned is continued this many times on the same thread, anchored on the reasoning already captured; `0` turns it off. Once text or a tool call has reached the client, nothing is continued |
| `thinkOnlyStallMs` (default `240000`) | Out of continuations, a reasoning-only cutoff after at least this much thinking fails as a non-retryable `422 invalid_request_error`; shorter ones keep the retryable `502` |
| `clipArchive: true` (default off) | On a new thread, the turns the 64 KB frame cannot carry are written to a clip file (upstream's clip directory; `MAGPIE_QUICK_CLIP_DIR` overrides it) and the "N earlier message(s) omitted" marker becomes a note with the file path and the client tools that can read it. Off, the frame only counts the dropped turns. `clipArchiveUpload` is not used on the native path |

Bridge log lines (priming outcome, setup failures, unregister failures) go to
stderr by default; the magpie host pipes plugin stderr into its log. An
explicitly passed `log` option still wins.

## Testing

```bash
npm test    # node --test test/*.test.mjs (1400 cases, no real account needed)
bun test    # the same suite under bun
```

What the suite locks:

- The package loaded the way the host loads it (plugin export, auth.loader,
  the returned fetch) registers a device and answers with a native response
  id; a text-convention fallback cannot pass this test.
- No vendor-bound request (device registration, socket URL, any frame) names
  the gateway; surface and app version on the wire equal the values in
  `lib/handler.mjs`, and the identity reader follows a bumped constant.
- Two hosts on one account register different device ids; a restarted host
  with the same per-host device_id reuses its ids; a slot is only reused
  after its unregister settles (vendor-side registry replayed in order).
- The surfaceType / appVersion options reach every vendor-bound frame, and
  qbs calls go through the injected fetch (`fetchImpl`), like upstream's.
- A thread whose device went away is rebound to a new device and keeps its
  thread id; the next turn sends only its new message, with no transcript and
  no first-step note. A thread still waiting for a tool result starts a new
  one instead.
- A changed tool set re-registers the same device in place (same outpost id)
  and reloads the skill on the same thread; only a thread waiting on a result
  that belongs to the old registration starts over.
- A failed turn keeps the conversation's thread for the retry: the next
  request continues the same thread with only its new message.
- Two stores on one file (two hosts, two accounts, the text-convention
  handler) never erase each other's entries, and a key one of them took or
  dropped is not brought back by a stale copy.
- A conversation too long for one frame keeps its opening message and one
  contiguous run of the newest entries, ending at the request; the text says
  how many were left out in between.
- A new thread never fails for capacity while older threads only wait for
  tool results.
- Post-turn bookkeeping (session entries, logging) can never fail a completed
  turn or leak its device; device registration retries transport-level
  failures; setup plus priming is serialized per bridge, so concurrent
  clients on one account cannot corrupt each other's loaded skill.

### Isolated proxy

`serve-isolated.mjs` runs a standalone proxy on port 8742 with a private copy
of the browser-login session, exposing Chat Completions, Anthropic Messages
(Claude Code) and Responses (Codex) endpoints. It never touches the installed
plugin or the production session file.

```bash
QUICK_SESSION_DIR=/path/to/copied-session-dir PORT=8742 node serve-isolated.mjs
```

| Env | Meaning |
|---|---|
| `QUICK_SESSION_DIR` | Directory holding the copied `oauth-sessions.json` |
| `QUICK_ACCOUNT_KEY` | Which account in the copy to serve (default: first) |
| `PORT` / `HOST` | Listen address (default `127.0.0.1:8742`) |
| `NATIVE=0` | Serve without the bridge (text-convention path only) |
| `DUMP_DIR` | Write each request body to a JSON file there |

`probe-e2e.mjs` plays a scripted agent loop against that proxy: real tool
schemas out, tool calls executed locally, results back. The tool catalog is
the realistic client set in `real-tools-core.mjs`.

### Live-verified

Real Codex and real Claude Code runs against the production magpie gateway:
file reads, edits and shell commands executed through native client tool
calls, including concurrent runs of both clients. The gateway's call records
carry native response ids (`chatcmpl-native-…`) for those turns.

## Disclaimer

An engineering research plugin for personal use and protocol interoperability
with your own Amazon Quick account. Not affiliated with or endorsed by
Amazon/AWS. It speaks the same protocol as the Quick desktop client, which is
not a published API and may change at any time. Make sure your use complies
with the AWS terms that apply to your account. Provided as is, without
warranty (MIT).

## License

MIT. Includes code from
[magpie-aws-quick](https://github.com/httpdone/magpie-aws-quick) 0.1.21
(MIT); its copyright notice is kept in LICENSE.

## Maintained By

- **Lingion**: native device-tool bridge, protocol translation, isolated test rig
