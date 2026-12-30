# agy-cli

Turn the local Antigravity CLI (`agy`) into a model provider inside Magpie. Once
it is set up, clients such as OpenCode and Claude Code can reach the models agy
offers this plugin through Magpie, and every request is actually carried out by
an `agy` process.

**[中文 → README.md](README.md)** · Provenance, licensing and migration notes:
[NOTICE.md](NOTICE.md)

## Clients that rewrite history

A client that may replace its own earlier turns — folding them into a summary,
compacting, or editing them — declares it with `x-client-history: rewrite`, and
sends `x-magpie-session` with a stable id of its own for the conversation,
distinct from every other independent conversation. Both headers go on every
request of that conversation: a request without the declaration is keyed by its
opening again, and gets a session of its own. Without a session id there is
nothing that names the conversation across a rewrite, so the declaration
changes nothing.

Magpie hands a plugin only the client headers a provider lists in its
`passHeaders`: `X-Magpie-*` is the prefix Magpie sets itself and, like auth and
connection headers, can never be listed. The Web UI does not offer the field for
plugin-backed providers yet, so add it by hand to the `agy-cli` provider in
`~/.config/magpie/providers.json`:

```json
{ "passHeaders": ["X-Client-History"] }
```

(or through the UI once it offers the field). Without it the header arrives
empty, and the plugin behaves as before, keyed by its opening.

It comes with one obligation: rewrite history only between turns, never while a
tool result is still on its way. Ordinary edits are fine, and rewriting a turn
whose results were already delivered is what this is for.

With the declaration, the session id replaces the opening message in the
process key, so a rewritten opening keeps the conversation's agy. On an
incompatible history between turns, a compatible idle agy opens a new ACP
session in its existing workspace: the bridge logs `reason=history_replay` and
sends the client's current transcript, subject to the usual replay limits, so
the rewritten turns stay out of agy's context.

The limits are agy's own. An evicted process, or one whose instructions, tools
or model changed, cannot be reused, and the conversation starts on a new one. A
reused workspace does not guarantee a cache hit.

A fold the client makes keeps the live agy session only while that session is
well under the model's window: once its last answer read more than half of
what the window leaves after the model's output (229,376 tokens for Gemini 4
Neon), the fold opens a new session with the client's transcript, so a client
that folds near its limit gets the room it made (0.1.259, plugins#2490;
before, agy's session kept every folded turn and a client that folds at 85%
folded on every turn). Message-reducing folds mid tool turn, rebase resumes
across a fold, and back-to-back folds on consecutive turns (e.g. a client with
a lower custom threshold) also start a new session instead of looping, while
in-place tool-result clearing (#2205) still keeps the live session (0.1.260).
A fold also opens a new session when the session is past 65,536 tokens and
the transcript the client kept is under half of it, whatever window the
client has: Pi at a 400k window compacted to 28,702 tokens and the kept
session read 198,994 from the cache on the next answer, where Gemini 4
Hydrogen's half is 491,520 (0.1.265, plugins#2699).

## What it is

The plugin runs as a Magpie provider. A client sends an Anthropic Messages
request; the plugin turns it into Agent Client Protocol (ACP) messages, hands
them to a local `agy acp` process, and converts the output back into a streamed
response.

- The work is done by the real agy CLI over the ACP channel it ships with. The
  ACP handshake's `clientInfo` is the plugin's own package name and version
  (`opencode-agy-cli-auth`), not Zed or any other editor. Model requests all
  go through `agy acp`, and the quota too is read through agy alone
  (`agy usage`; older agy uses `agy -p /usage`, see "Usage quota"), never with agy's stored token.
  The plugin sends Google one request of its own with the account: when a
  sign-in finishes (Sign in, Add another Google account, an import) and
  agy's stored sign-in doesn't name its email (no `id_token_email`), it asks
  `https://www.googleapis.com/oauth2/v2/userinfo` once with the access token
  agy stored, and reads only the account's email from it, to name the
  account in Magpie. That is at most once per sign-in; the answer isn't
  cached, and an expired token isn't renewed for it. A sign-in that names
  its email sends nothing. Downloading and update checks of the plugin's own
  copy of agy (see "Requirements") carry no account.
- Tools that belong to the client, such as file reads, writes and shell commands,
  are exposed to the model over MCP. The client runs them and the results flow
  back into the same agy conversation, so the model sees ordinary native tool
  calls.
- Account standing is outside the plugin's control. If Google changes its usage
  policies, the plugin cannot promise your account will not be restricted.

## How it differs from Antigravity ACP

The community Antigravity ACP plugin (`antigravity-acp`) serves the same
channel: Antigravity's models over ACP. The differences:

- **What runs**: Antigravity ACP downloads Google's ACP server
  (`agy_acp_server.par`, about 400 MB) and rides the Antigravity IDE's sign-in.
  This plugin runs the `agy` CLI (`agy acp`): your own when you have one, and
  when the machine has none, signing in from Magpie installs one the way
  Google's own installer does (see "Requirements").
- **Sessions**: Antigravity ACP opens a new session per request and carries the
  history as context. This plugin keeps a pool of agy processes, reuses one agy
  session for one conversation, and picks it up again with `session/resume`
  after a restart; only when that fails does it replay the history. A client
  that interrupted or rewrote a step (a rejected tool call, an edited
  history), or left out a one-off side question the idle session already
  answered, gets no new session either: the session is resumed with
  `session/resume` at the rows both sides still share, and only what
  follows is sent, unless that is over 64 KiB or over half the
  conversation, which replays as before. A step of a tool loop that
  Antigravity refused for now (429, 503, 504) or that ran past the time
  limit, and a new message refused in a chat that has a history, go on the
  same way when the client asks again or the user types on: only that step's
  tool results, or that message, are sent once more. After eight failures in
  a row, a second time-out in a row, or once what was sent twice is over half
  the conversation, a new session is opened and the history replays. A
  client may take an old tool result out of the chat in place and leave one
  line in brackets for it: omp, at the end of every prompt, a file's read once
  it was read again (`[Superseded by a newer read of this file]`), others an
  old one (`[Old tool result content cleared]`). The session goes on, the
  result still in it, while all it has that the client took out, added up over
  its turns, is at most 25% of the client's chat; before, every such prompt
  sent the whole chat into a new session (0.1.291). More than that is a chat
  cut down to make room, and opens a new session, as does anything else put
  in the result's place, or a user's or the model's words taken out so. It
  needs what the plugin host holds in memory, so after a restart such a
  change opens a new session. agy cuts
  one prompt at 128 KiB, so with agy 1.5.17 or later a longer replay (or a
  long paste) goes in over as many prompts as it takes, each but the last
  cancelled before the model answers it, up to the model's window
  (`AGY_BRIDGE_MAX_REPLAY_BYTES`); the model is told when older history had
  to be left out. When magpie's image-slim swaps an earlier image for its
  placeholder (on Codex, a whole view_image output for one line of text),
  magpie leaves one out to fit a size or image limit, or Hermes swaps the image
  in an older tool result for a line of text, the session holds.
  So does a client that cuts its earlier history down while a tool call is
  pending (folds steps into a summary of its own, takes older steps out, or
  clears old tool results): the calls agy still holds from the same model
  turn come after it.
  So does a Claude Code conversation whose Bash `cd` moved its working
  folder, or whose ToolSearch loaded a tool in the middle of a turn: the
  turn goes on in the same session with the new tool listed. A subagent
  (Task) and Claude Code's own side requests (titles, summaries) are
  conversations of their own and get sessions of their own. Each new
  session writes an `agy_bridge_session` row with `"action":"session_new"`
  and its `reason` to the plugin host's log; `park_miss` says why a
  session kept from before a restart was not taken (`none`, `expired`,
  `work_dir`, `instructions`, `history`, `agent_mode` for one an older
  version left on a custom agent; `rebase`, `rebase_tail` and
  `state_busy` for a session parked at the shared rows that wasn't taken,
  `holder_alive` when the agy that parked it didn't exit within
  `AGY_BRIDGE_REBASE_HOLDER_WAIT_MS`, ...), and `resume_failed` why
  agy's `session/resume` failed.
- **Tool calls**: Antigravity ACP ends the turn with the call as the reply's
  `tool_calls`. This plugin feeds the client's result back into the same agy
  turn (see "Tool bridge" below).
- **Usage**: this plugin reads agy's own `/usage` report; Antigravity ACP reads
  the quota each reply carries.

## Tool bridge

agy reaches `--ide-mcp-port` by running `nc 127.0.0.1 <port>`. The plugin puts
a private `nc` first on agy's PATH, which connects that line to the plugin's own
MCP server. The control port listens on loopback only, with a token per process.

- The tool bridge relies on how agy invokes `nc`. The plugin requires agy
  1.5.19 or later and asks you to update if the handshake reports an older version.
- The private `nc` applies only to the agy processes the plugin starts, but for
  those it stands in for every `nc` agy runs.
- agy 1.6 starts the tool server once per process, at its first session, and
  waits up to 15s for it. When it doesn't answer in time agy logs `Failed to
  preload the ide-tools MCP server` and that agy never gets the client's tools.
  On that line (or after `AGY_BRIDGE_TOOL_LIST_WAIT_MS`, 20s by default) the
  plugin opens the session again in a new agy, up to two more times, before it
  fails with 502 `tools_not_loaded` and says why.
- Every client tool is listed with `_meta: {"antigravity/alwaysLoad": true}`.
  Without it agy loads larger tools on demand, out of the model's function
  list, and the model cannot reach them (#989).

### Batch client tool calls (off by default)

In Magpie, edit Antigravity (local agy CLI) under Providers. Turn on
**Batch client tool calls** under Plugin options and save. The next turn
uses the new setting without restarting Magpie or agy. A turn already in
progress keeps its setting through all tool results. With the switch off,
the bridge forwards actual MCP calls and skips transcript reads for batching.

**The switch covers all declared client tools**, including shell commands,
file edits and tools that invoke other MCP tools. A client can execute a
call before agy checks it, even if agy later cancels or rejects it.
Enable this only if all clients enforce their own permissions.

To switch from a terminal, first check that the serving plugin lists
`batch_tools`. If you have multiple versions installed, replace `agy-cli`
with the exact path or package spec of the one serving the provider.

```sh
magpie plugin options agy-cli
magpie plugin options agy-cli '{"batch_tools":true}'   # enable
magpie plugin options agy-cli '{"batch_tools":false}'  # disable
```

After the first MCP call the bridge checks the current session's
`transcript_full.jsonl` for a fresh, completed plan of 2–16 distinct calls.
All must qualify. Requests disabling parallel tools, ordered calls, native
or hosted tools, and incomplete or ambiguous plans keep the normal flow.
Return all results together by tool call ID. The bridge holds each result
until agy requests the same tool and arguments. Unexpected real calls take
the ordinary MCP path. A temporarily unreadable plan does not reissue an
outstanding action whose result the bridge already holds.

Mentioning `.system_generated` in ordinary text does not prevent batching.
A reference to agy's `brain/<session>/.system_generated/` folder stops
early dispatch at that call. The bridge checks file ownership only when
agy actually asks. After a local read, the remaining tools can form a
new group. A read that goes to the client can lead that group instead.
Each group must still match the same generation, full plan and call order.

Keep the original IDs on both calls and results. The client can reorder
calls or results when IDs, names and arguments agree. For rewritten IDs,
the ordinary history matcher can pair calls by name, arguments and order,
including multiple calls to the same tool.
A gateway may already have paired results by position if IDs went missing.
Leave batching off if your client cannot keep same-name calls and results paired.

When the batch does not match, the usual result handling and history
recovery apply. Batching adds no errors of its own. Existing conflicts,
such as different results for the same ID, still apply. After a partial
reply, an unanswered real call may appear again with its existing ID.
Return the saved result for that ID without running the action again.
If a new instruction accompanies the results and agy has taken none of
them, the bridge tries to resume from the last confirmed history before
the batch. It falls back to replay when it cannot safely resume.

If agy moves on while waiting for results, the bridge checks each new
plan independently. Polls for slow tools are never sent
early as new operations. If agy skips a planned call, the turn can continue
but the bridge will not save the unconfirmed history for resumption.

Look for `"action":"batch_tools"` in `[agy-bridge]` logs to see the
planning, matching, fallback and recovery decisions. `advanced` means
agy moved to a new generation. `skipped` counts calls in the previous
batch that never reached MCP.

## Features

- **The models agy offers**: the list follows the model option agy advertises
  in the ACP session. A model `agy models` lists but the session does not offer
  this client (agy may keep Claude and GPT-OSS for clients it recognises) is
  left out. An idle account sends Google nothing of its own: `agy models` runs
  at sign-in, when you refresh the model list, or when there is no list yet.
  What agy offers comes from each request's own session; apart from that,
  `agy acp` is asked once (a session, no prompt) at sign-in and on a refresh,
  run as a request runs it (telemetry off, no default customizations). Until
  agy has said, only Gemini is listed. What agy listed and offered, and the
  account's tier, are kept in `models.json` beside the session state file and
  served as they are after a restart, without asking agy again. Magpie hosts
  supporting local relisting recompute model metadata (context limits and
  input capabilities) from that cache after a plugin update, without
  starting agy, reading the keyring, renewing or copying a sign-in. A missing
  or invalid cache, or an ambiguous native account, keeps the host's prior
  list. An explicit refresh still asks agy.
  Models and thinking levels can be switched mid-conversation without losing
  history.
  `agy models` runs with `--settings '{"modelProvider":""}'`, so a
  `"modelProvider": "gemini"` (AI Studio key) in settings.json doesn't change
  this list: it lists the Google account's models. An AI Studio key is added on
  magpie's Providers page as Google Gemini.
  Orchestrator (Neon, Carbon, Argon) is listed whenever agy offers it (since
  0.1.244): its planner hands off to Gemini 4 Hydrogen and back via agy's
  in-session `exit_plan_mode` / `enter_plan_mode` tools without touching the
  disk. Orchestrator sessions additionally allow those two handoff tools while
  keeping all file edits and commands on the client's own tools.
- **Streaming with thought summaries**: summaries come back as `thinking` blocks.
  Set `AGY_BRIDGE_THINKING=0` to turn them off.
- **Image input**: inline base64 PNG, JPEG, GIF and WebP. This needs agy 1.5.0 or
  newer, because the ACP server has to advertise image support. An image a tool
  returns (a screenshot from `read`) goes to agy as a prompt image too: over MCP,
  agy would save it to a file the model can't open. agy takes at most 30 MiB of
  images (decoded) in one prompt, so a prompt carries the newest message's
  images whole and, of the earlier ones, the newest three within 4 MiB, kept
  under 80% of that; each older one is a line saying it was there (0.1.266).
- **Video and audio input** (Gemini models): inline base64. agy's ACP prompt
  carries neither, so each is written to `attachments/<sha256>.<ext>` in the
  session's folder and the model is asked to read it with agy's own
  `view_file`, which hands Gemini the frames and the sound. Only a
  conversation that carries one gets `view_file`; agy's tools stay off
  otherwise. A video or audio URL, or one sent to a model other than Gemini,
  gets HTTP 400. `count_tokens` counts a video or audio clip as one image, so
  a long clip is undercounted.
- **PDF input** (Gemini models, since 0.1.189): a PDF attached to the message
  (base64) is written to `attachments/<sha256>.pdf` as a video is, and agy's
  own file reader hands it to Gemini. Sent to a model other than Gemini, it
  gets HTTP 400.
- **Tool calls**: parallel and consecutive calls both work. A tool that runs past
  150 seconds first gets a "still running" placeholder; once the real result
  arrives, the same turn continues, and the client executes each call exactly once.
- **Session resume**: each finished turn is recorded, and so is each step of a
  tool loop in progress. After a Magpie or plugin restart, the session continues
  through `session/resume` as long as the history and instruction hashes still
  match; a restart in the middle of a tool loop sends only the step's tool
  results, never the conversation again. Switching models (Claude Code's
  `/model`, which also rewrites the model line in its system prompt) keeps the
  session: agy changes the model in place, and only the new model's first turn
  reads the context without a cache. agy's prompt cache follows the folder it
  runs in, so a resumed session runs in its own temporary folder again and its
  cache still hits. The state file stores session IDs, hashes and that folder,
  never message text.
- **Isolation**: the bridge starts agy's default agent in a temporary workspace
  with no `--add-dir` and keeps global MCP configuration out of the session.
  agy's built-in tools remain visible to the model. The workspace hook allows
  client `ide-tools` calls and, for audio or video, agy's `read_file` or
  `view_file`. The bridge still checks permissions. Client tools run in the
  client under its own permissions. Set `AGY_BRIDGE_ALLOW_AGY_TOOLS=1` to start
  the bridge session with `--dangerously-skip-permissions` and let agy's own
  tools through.
  agy names a client tool `mcp_ide-tools_<name>` to the model, 64 characters
  at most. Since 0.1.248 a tool whose name is longer than 50 characters (Claude
  Code's plugin tools, `mcp__plugin_<plugin>_<server>__<tool>`) is listed to agy
  under a 50-character name (a hash of the whole name, then its end), and its
  calls and permission asks go back to the client under the client's name.
- **Assistant prefill**: requests that end with a text-only assistant message
  (SillyTavern presets, "continue"/"impersonate", bot frameworks) are served
  instead of rejected; the session ledger stays aligned across turns. See
  "Assistant prefill" below.
- **Native web search** (from 0.1.203): a request that offers Anthropic's
  `web_search` tool has the model search with agy's own `search_web`, as agy
  itself searches: agy does the search with Google, and the plugin sends
  Google nothing itself. Only such a session's workspace hook lets
  `search_web` through. The client gets what Anthropic's API answers that
  tool with: `server_tool_use` and `web_search_tool_result` blocks (the pages
  read from the search step agy keeps; the links are Google's redirects),
  counted in `usage.server_tool_use`. It needs a Magpie that tells the plugin
  it never picks agy-cli to search for other models by itself
  (`magpie.askedOnlySearches`); an older Magpie still searches for it. You can
  still pick `agy-cli/<model>` as the model searcher in Magpie's settings.
  `allowed_domains` / `blocked_domains` and `max_uses` aren't checked.
  `AGY_BRIDGE_NATIVE_SEARCH=0` turns it off.
- **Web fetch in native search (opt-in, off by default)**: `agy` has no tool
  that reads a page. With **"Web fetch in native search"** on (under
  **Providers › Antigravity (local agy CLI)**,
  `magpie plugin options agy-cli '{"native_web_fetch":true}'`, or
  `AGY_BRIDGE_NATIVE_WEB_FETCH=1`), a session that answers a client's web
  search with `search_web` also gets a `web_fetch` tool, run by Magpie's own
  page fetch (public addresses only, no Google account involved). A client that
  offered only its search is sent none of the fetch blocks; a client's own
  `web_fetch_*` tool is run as declared (`max_uses`, domains,
  `max_content_tokens`) and its blocks are sent. With the option off a
  client's `web_fetch_*` is passed over. One call takes up to 10 URLs; a turn
  runs 4 fetches at a time and has 20 of them unless the client's tool names a
  `max_uses`, however many calls the model makes at once. Raise them with
  `AGY_BRIDGE_NATIVE_FETCH_MAX_URLS`,
  `AGY_BRIDGE_NATIVE_FETCH_CONCURRENCY` and `AGY_BRIDGE_NATIVE_FETCH_MAX_USES`.
  A page comes at 20,000 characters by default (several URLs in a call share
  them; `max_chars` and `offset` read more). `agy` cuts a tool result over
  about 10 KB short and saves it whole: in these sessions the hook lets
  `read_file` open that saved file of the session and no other, so the model
  reads on. A client's `web_fetch_*` without its search is no such session:
  it gets a page 7,500 UTF-8 bytes at a time, with the exact `offset` to read
  on from, unless it has a file-reading or shell tool of its own (Claude Code,
  Codex, OpenCode). The fetch calls Magpie's local loopback
  `/mcp/magpie/web-search` endpoint: loopback calls need and send no gateway
  key and never read `caller-keys.json`, and a non-loopback URL has to be set
  with `AGY_BRIDGE_SEARCH_URL` and is sent only an explicit
  `AGY_BRIDGE_SEARCH_KEY`. `allowed_domains` and `blocked_domains` check the
  URL asked for, not where a redirect leads, and `web_fetch` reads any public
  URL the model writes (Magpie's fetch refuses private and loopback
  addresses).
- **Batched web search is gone (0.1.213)**: the "Batched web search" switch
  (`hosted_search`, `AGY_BRIDGE_HOSTED_SEARCH`), which had Magpie's own search
  service answer several queries a call, is removed now that the model
  searches with `agy`'s own `search_web`. A setting left on is ignored: on a
  Magpie that says `magpie.askedOnlySearches` the client's web search is
  answered by the native web search above (turn on "Web fetch in native
  search" for page reads); an older Magpie searches for the model itself, one
  query at a time.
- **Web search**: the plugin gives Magpie's web search `agy-cli:agy`
  (`magpie search add agy-cli`), through agy's own `search_web`. It opens a
  default-agent session whose workspace hook allows only `search_web`, asks
  it to run the query, reads the summary and sources from the step output
  agy keeps, and cancels the turn, so the model writes no answer. agy runs the search on Google's side; the plugin
  never calls Google itself. Each result's title is its source's domain, its
  link is Google's redirect (as agy gives it), and its text is what the summary
  says citing that source. A search as an account uses that account's agy
  sign-in. When `search_web` failed, never ran, or ran and left no source to
  read, the search is an error that says which (since 0.1.160). When agy ends the
  turn on its own notice instead of searching, the error carries the notice's
  status: 429 for used-up quota or AI credits (with agy's reset time, when it
  gives one, as `retryAfter`), 401 for signed out, 403 for a disabled,
  unverified or refused account, 503 for busy. On 401, 403 and 429 magpie rests
  this account for search and asks the next one (since 0.1.170).
- **Usage visibility**: Magpie shows the agy subscription usage windows. Each
  model's window (its pool's most used one) is what Magpie's routing weighs the
  account by for that model, so a routing group puts it by what it has left,
  and a model whose pool is used up is passed over for the next member. A
  model agy lists that no pool names (Gemini 4 Neon) draws on the one pool
  that lists its vendor's models (0.1.268). agy's
  `/usage` report names no plan; the plan is that of the tier agy acp names
  when it opens a session (g1-ultra-tier and g1-ultra-lite-tier are Google AI
  Ultra, g1-pro-tier is Google AI Pro, unless agy acp's name is that plan with a
  suffix, such as a trial or promotional account's "Google AI Pro · Trial", which
  it keeps; any other tier has the name agy acp gives it), so an account that changed plan shows its new one. A tier with
  no name shows no plan.
- **Plan at sign-in**: Google sign-in and account file imports include
  `metadata.plan` when the account's tier is known. They use the existing
  ACP model check and make no extra usage request. If the tier is missing
  or arrives after sign-in, the field is omitted. A later usage read can
  report the plan once the tier is available.

## Assistant prefill

A client request that ends with a **text-only assistant message** (a
SillyTavern preset prefill, a "continue" / "impersonate" turn, a bot
framework's assembled context) used to be rejected with a 400. The prefill now
becomes part of the current turn:

- The prefill stays in the tail, so the session ledger (expectedMessages,
  client bytes) stays aligned with the client's own history across turns — the
  session is reused after a prefill turn instead of replaying from scratch;
- The prefill text renders as a continuation carrier (a note line plus the
  fragment itself), telling the model to continue from where the fragment
  stops;
- `AGY_BRIDGE_PREFILL=0` restores the stock 400 reject;
  `AGY_BRIDGE_PREFILL_CARRIER_NOTE` overrides the carrier's note line.

Known limits: a prefill alongside a live tool_result, or directly after an
unanswered tool_use, is still rejected; a
contiguous assistant tail with no user message before it is treated as one
prefill run (that turn degrades to a fresh session and self-heals on the next
turn); the models a client gets remain agy's decision.

## Requirements

- The Antigravity CLI (`agy`) with the `acp` subcommand. On a machine without
  agy (Magpie's Docker container, say), Sign in in Magpie 0.1.4246 or later
  installs it first: downloaded from where Google's install script gets it,
  checked against its sha512, and kept in the data folder
  (`$XDG_DATA_HOME/magpie-agy-cli/agy`, else `~/.local/share/magpie-agy-cli/agy`;
  `%LOCALAPPDATA%\magpie-agy-cli\agy.exe` on Windows). In the container that
  folder is on the /config volume, so it survives a restart. An agy you
  installed yourself comes first.
- A Magpie build with OpenCode-style provider plugin support. Usage reporting was
  verified on Magpie 0.1.1599.
- Default-agent sessions and usage queries require agy 1.5.19 or later. When
  the plugin detects an older version, it asks you to update and stops during
  session initialization or the `/usage` version check.
- **Signing in with an older agy**: before Magpie's sign-in, an agy older than
  1.5.19 is brought up with `agy update` (unless you set
  `AGY_CLI_DISABLE_AUTO_UPDATE`); where that doesn't work, the plugin installs
  its own copy (above) and runs that one instead. Your agy is left as it is.
  An agy before 1.5.0 has no `agy acp --login`, which the sign-in runs; if
  neither works, the sign-in says which agy it found and to run `agy update`.
- **Auto-update**: the agy processes the plugin starts get
  `AGY_CLI_DISABLE_AUTO_UPDATE=true` by default, so the processes in the pool
  don't update one binary under each other. agy runs you start yourself are not
  affected and update as usual. If you set `AGY_CLI_DISABLE_AUTO_UPDATE`
  yourself (`false` included), the plugin passes your value on as written. If
  you use agy only through this plugin, run `agy` in a terminal now and then so
  it updates: an old version stands out too. The copy the plugin installed is
  kept current by the plugin: checked a minute after it starts and every 6
  hours after, and a new version is downloaded, checked and tried before it
  replaces the old one. Not when you set `AGY_CLI_DISABLE_AUTO_UPDATE`.

## Install

Magpie doesn't offer this plugin to new users: it was never published to npm,
so Discover on the Plugins page doesn't list it and `magpie plugin add` refuses
it. New users install [Antigravity (agy TUI)](../agy-tui) instead, on the
Plugins page or with:

```sh
magpie plugin add @magpie-community/opencode-agy-tui-auth
```

Whoever has this plugin keeps it: Magpie updates it from this repo's `dist`
branch, not from npm.

This plugin's provider id is `agy-cli`, so models are named `agy-cli/<model>`.
The default concurrency is 16; change it under Concurrency on Magpie's
Providers page (0 means no limit).

Sign in from Magpie; no terminal needed.

## Usage

1. Open Magpie's Providers page, find `agy-cli`, and click Sign in. If agy is
   signed in already, that's all. If not, the plugin runs agy's own Google
   sign-in (`agy acp --login`): Magpie opens the sign-in page, and you paste the
   code the page shows (or the page's whole address) back into Magpie. This
   works with Magpie on a server or in Docker too. The sign-in waits 15
   minutes. Google credentials stay with agy (in the system keyring); the
   plugin never stores them, and counts the sign-in as done only once
   `agy models` lists the account's models. Magpie names the account by the
   Google email agy stored (read from the keyring; when the sign-in doesn't
   name it, Google is asked once with agy's stored token, see "What it is").
   To add another Google account, click agy-cli's Add another account (or
   Sign in) and pick "Add another Google account". The new account gets an
   agy home of its own (under `~/.local/state/agy-bridge/accounts/`),
   and agy keeps its sign-in in a file there, leaving the account in the
   system keyring as it is. Each account has its own row and its own usage,
   and is switched and rotated like any provider's accounts. On Magpie
   hosts that support parallel sign-ins, by default up to eight "Add another Google
   account" links can wait for a code at once. Each code or cancellation
   applies only to its link. The shared keyring still takes one sign-in
   at a time.
   agy itself holds one Google account. So that the account agy holds now
   keeps working after agy is signed in to another (in a terminal, say), the
   plugin keeps a copy of its sign-in, as agy stored it, in a home of its own
   there (`own…`, the file readable by you only). While agy holds another
   account, that account's usage, models and requests run agy with this
   copy. The keyring is only read, never written. An account agy stopped
   holding before 0.1.113 has no copy: sign it in again once.
   agy's sign-in may not say which Google account it is (no
   `id_token_email`, as a sign-in in a terminal can leave it). Each account
   of agy's own then runs with its own copy; with two or more of them, one
   with no copy is refused with why instead of running as whoever agy holds:
   sign it in again with "Add another Google account". A second account of
   agy's own signed in with "Sign in with Google" gets a home of its own,
   with a copy of agy's sign-in, so two accounts never share agy's one
   sign-in (#1599).
   Accounts signed in on the retired Antigravity plugin (`antigravity`) move
   over from the line Magpie shows over its Providers list (Move), or from
   agy-cli's Import accounts from a file…, which takes that plugin's sign-in or
   agy's own token file. They are Antigravity's own Google sign-ins: each gets
   an agy home of its own and is added once agy signs in with it, and the
   credential goes nowhere else. File imports share a limit of four concurrent
   account checks by default. Independent requests can run together, each
   through its own proxy. For different proxies, send separate requests.
   A batch sharing an email or refresh token with an active batch waits
   until that batch finishes. Within a batch, duplicate refresh tokens are
   removed, attempts for one email run in order and reuse the first success,
   and results follow input order.
2. Refer to models as `agy-cli/<model>`. When agy lists separate model IDs
   for different thinking levels, they are grouped here as variants of one model,
   and each request is mapped back to the matching agy ID.
3. Pick the model in your client as usual.

## Image generation and editing

`agy-cli/gemini-3.1-flash-image` is an image-only model, offered in Magpie's
Settings → Images → Image generation. It answers OpenAI-compatible
`/images/generations` and `/images/edits` (`multipart/form-data` or JSON data
URLs, up to 3 reference images, no mask); `n` above 1 runs in parallel. Each
request runs an isolated `agy acp` session that may only read files in its own
working folder, call the `image-generator` subagent and `generate_image`;
every other tool is refused. The folder and the session's files are removed
afterwards. Pixel sizes and ratios are mapped to the aspect ratios agy takes.

## Concurrency

- The plugin's own pool is capped by `AGY_BRIDGE_MAX_PROCS`, which defaults to 16
  agy processes.
- Magpie's Providers page has its own Concurrency field that accepts 0 to 1000,
  where 0 means no limit. A value set there overrides the default of 16 that the
  plugin declares in `magpie.maxConcurrency`.
- When the pool is full and no process can be evicted, the plugin answers with
  HTTP 503. Keep the two numbers aligned: if the Providers page allows more
  concurrent requests than the pool holds, the extra ones will get 503.

## Platforms

- **macOS and Linux**: supported.
- **Native Windows**: supported for `.exe`, `.cmd` and `.bat` lookup and launch,
  silent background update checks, and `magpie quota`. So far only the command
  construction has unit tests; end-to-end runs on real Windows hardware are still
  pending.

## Usage quota

```sh
magpie quota agy-cli --json
magpie quota refresh agy-cli --json
```

The numbers come from agy's own `/usage` report for whichever account is signed
in to the CLI, broken down by model group. Each group's models share its
5-hour and weekly limits, so magpie shows the groups, and under "Every model"
each model the group names, reading the group's most used limit (the one that
stops it; Google's own per-model figure was the group's). The plugin never writes Google tokens; it always reports the account agy is signed in to. A window with no
measurable data shows "Limits not available" rather than a fake 0% or 100%.

The quota is read through agy alone: the plugin runs `agy usage` on agy 1.5.22+
and `agy -p /usage` before that, so every
request Google sees is agy's own. The plugin never reads agy's stored token to
call Google's quota endpoints itself, nor renews that token (Google has warned
that third-party tools reading it this way can get accounts flagged). agy's own
read asks Google about twelve times, one after another, which usually takes
5–10 seconds and longer on a first start, on Windows, for a newly added account
or behind a slow network or proxy, so the plugin gives it 45 seconds. Magpie
waits 20 seconds for a read: past that the account says agy is still reading
its quota, agy reads on, and the next refresh shows what it read: within
three minutes without running agy again; later, agy reads again and what it
read before answers if agy is slow again. What it read is kept until a
refresh takes it, a window in it resets or five hours pass, the account
signs out or changes, or a read after it fails. A read that doesn't finish
in 45 seconds says so, names a slow network or proxy as the usual cause, and
is tried again a minute later.
When agy refuses `/usage` for the account's region ("not currently available
in your location"), the plugin asks agy acp which tier it serves the account
on. Google can name a tier the account can't have (the free one, in a region
it isn't offered in) beside the paid one it is served on, and agy's print
mode and `agy models` refuse on that alone while agy's ACP server and its
terminal UI serve the account. With a tier, the plugin starts agy's terminal
UI in a terminal of its own, with a status line for that run only
(`--settings`, never saved), takes the quota agy hands the status line, and
stops agy; nothing is typed into it and no prompt is sent. The model list
then comes from what agy acp offers (plugins#1602). With no tier, the
account shows agy's refusal and no numbers. On Windows, where the plugin has
no terminal to give agy, the refusal stays.

A usage call with `printOnly` (what magpie sends for the one reading it makes
when you ask for it) runs `agy usage` on agy 1.5.22+ (`agy -p /usage` before)
and nothing else: the refusal
stands, and neither agy acp nor agy's terminal UI is started for it
(plugins#1824). For an account agy acp has named a tier for (its chats are
served), the refusal says so: the quota is read only through agy's usage
command, and agy's own /usage in its terminal UI shows it (0.1.241,
plugins#2258). The `auth` hook declares `usageCmdOnly: true` (magpie
v0.1.6021 and later send the option only to a plugin that declares it,
yetone/magpie#9577): a call with `usageCmdOnly` (what magpie sends for its own
10-minute auto-read of the account agy is on) runs `agy usage` alone on the
agy this plugin selects (including the copy it installed itself), and answers
`{ notRead: true }` without running `agy -p /usage` whenever that agy is older
than 1.5.22, of unknown version, missing, or behind Antigravity's app gateway.

While Antigravity's app has its gateway on (`gateway.enabled` in
`~/.gemini/config/config.json`, as when magpie takes over Antigravity), agy
reads the same file and goes to that gateway instead of your Google account,
so `/usage` gets only `groups: []`. Since 0.1.148 every agy the plugin starts
(turns and usage) gets a folder without the gateway: the bridge's own when
the sign-in is in the system keyring, and
`~/.local/state/agy-bridge/agy-own` when it is a file in `~/.gemini`
(no keyring, or over SSH). That folder links every entry of `~/.gemini`;
only `config/config.json` differs, without `gateway` and `models`. Your
`~/.gemini` is not changed (plugins#1591).

While agy's access token has ended or ends within two minutes (with a refresh
token to renew it), agy isn't run for usage: a renewal that fails there can
open a Google sign-in in the browser (#1234). The account says agy's sign-in is
due to be renewed; a refresh you start yourself (the refresh button on the
account or its card in magpie, or `magpie quota refresh agy-cli`, magpie
v0.1.5492 or later) runs `agy usage` anyway (or `agy -p /usage` before 1.5.22), and agy renews the sign-in
itself first, so an account you only watch for its quota is read again (#1923).
If Google wants you to sign in again then, its page opens while you are there.
The account's next chat renews it too. magpie's own reads (Switch agy's
account automatically) keep the guard by default, and nothing sends a model
request to renew it. Until then the last quota read stays shown. On an account
you only watch, nothing else runs agy: turn on **"Renew sign-in for background
reads"** under **Providers › Antigravity (local agy CLI)** (0.1.211 or later,
off by default; or `magpie plugin options agy-cli '{"renew_in_background":true}'`,
or `AGY_BRIDGE_USAGE_RENEW=1`) and magpie's own reads run `agy usage` too, which
renews it. The cost: if a renewal fails, Google's sign-in page can open while
you are away (on Windows agy opens it past the plugin's browser shims, #1234).

A signed-out agy opens Google's sign-in page in the browser when it runs, so
before running agy for usage or the model list, the plugin looks at agy's stored
sign-in in the system keychain (macOS) or Credential Manager (Windows) and only
reads whether one is there and when it ends. With none, with one that has ended
and can't be renewed, or with one agy already failed on, agy is not run: the
account shows its sign-in has expired until you sign in again. A usage read that
ran out of time is tried again a minute later; other failed reads wait 10
minutes before the next try, doubling up to 6 hours.

On macOS, a Magpie run as a LaunchDaemon is outside your login session and
can't read your login keychain, and neither can agy there. An account of agy's
own then runs with the copy of its sign-in the Magpie window kept (see above);
one with no copy says why: run Magpie with `magpie daemon install` (a service of
your own) or the Magpie app instead, or sign it in with "Add another Google
account", which keeps its sign-in in a file.

## Environment variables

The plugin gets these from magpie's own process, so set them before magpie starts, and restart magpie after changing one:

- `magpie serve` from a shell: `export AGY_BRIDGE_PRECHECK_CANCEL=0` before starting it; with Docker, `-e AGY_BRIDGE_PRECHECK_CANCEL=0`.
- The Magpie app on macOS (opened from Finder, the Dock or at login): run `launchctl setenv AGY_BRIDGE_PRECHECK_CANCEL 0`, then quit the app and open it again. An `export` in `~/.zshrc` doesn't reach the app, and `launchctl setenv` is gone after a restart of the Mac, so set it again then.
- Windows: set it as a user environment variable (System Properties › Environment Variables, or `setx AGY_BRIDGE_PRECHECK_CANCEL 0`), then quit magpie from the tray and open it again.
- The service `magpie daemon install` writes doesn't carry them yet. The only way today is to edit its file by hand: on macOS, `EnvironmentVariables` in `~/Library/LaunchAgents/com.yetone.magpie.serve.plist`; on Linux, a line `Environment="AGY_BRIDGE_PRECHECK_CANCEL=0"` in `~/.config/systemd/user/magpie.service`, then `systemctl --user daemon-reload`; then `magpie daemon restart`. Running `magpie daemon install` again writes the file anew, and the edit is lost.

| Name | Default value | What it does |
|---|---|---|
| `AGY_PATH` | PATH lookup | Path to the agy executable |
| `AGY_BRIDGE_MAX_PROCS` | 16 | Maximum number of agy processes in the pool |
| `AGY_BRIDGE_THINKING` | on | Set to `0` to stop forwarding thought summaries |
| `AGY_BRIDGE_EFFORT` | unset | Force a thinking level: `minimal`, `low`, `medium`, `high`, `xhigh` or `max` |
| `AGY_BRIDGE_MINIMAL_AGENT` | off | No longer has an effect: every agy session runs on agy's default agent, which has no switch to drop agy's own prompt components. Setting it logs a note once. See "Minimal agent" below |
| `AGY_BRIDGE_TELEMETRY` | off (agy reports nothing) | The bridge starts agy with `--disable-telemetry` when agy's `acp --help` lists it; set to `1` to keep agy's own reporting |
| `AGY_BRIDGE_ALLOW_AGY_TOOLS` | off | Set to `1` to start every `agy acp` with `--dangerously-skip-permissions`, so agy's own tools (shell, file edits, browser) auto-approve instead of the bridge refusing each `session/request_permission`. Client `ide-tools` still run under the client's own permissions. agy's tools run on the computer magpie runs on, with your user's rights, for every request that reaches this provider: a client on another machine, or anyone holding a gateway key, can run commands there. Leave off unless only you use it |
| `AGY_BRIDGE_SYSTEM_APPEND` | off | Set to `1` to append the client's system prompt to agy's own instead of putting it in the first prompt; see below |
| `AGY_BRIDGE_IDLE_MS` | 600000 | How long a process may sit idle before it is reclaimed; the session can still resume |
| `AGY_BRIDGE_REUSE_IDLE_MS` | 60000 | A conversation with no turn running for this long is quiet: a new conversation opens its session in that conversation's agy instead of starting another, and that conversation resumes its own session in an agy of its own if it goes on |
| `AGY_BRIDGE_MAX_IDLE` | 2 | How many quiet agy processes are kept; the rest are stopped with their sessions kept for resuming |
| `AGY_BRIDGE_IDLE_REUSE` | on | Set to `0` to start an agy for every new conversation instead of taking a quiet one |
| `AGY_BRIDGE_OWED_CARRY` | on | What agy ran for a turn that none of its own responses counted (its client left first, or its agy stopped) is counted with the next response on the same account and model, which can be another conversation's or another gateway key's. Set to `0` if each request is billed on its own: that usage is then only logged, in the bridge's `model_usage` line, and counted with no response |
| `AGY_BRIDGE_SPARE` | on | Keeps one spare agy per account, started but with no session and no request sent, so a new conversation skips agy's start; set to `0` to turn it off |
| `AGY_BRIDGE_SHIM` | auto | On Windows agy reaches the bridge through an `nc.exe` this plugin builds; set to `cmd` to use `nc.cmd` and never build it, when an antivirus quarantines it as Netcat. One removed right after its build stops the build for 7 days by itself (noted in `%TEMP%\agy-bridge-ncheld`; delete it to try again at once) |
| `AGY_BRIDGE_STATELESS_REUSE` | on | A request that is not streamed, has no tools and only one message (describing an image, writing a title) opens its session in an idle agy that answered one such request, skipping the seconds agy's first session takes; that earlier conversation replays its history if it goes on. The same tool-less opening sent again, streamed or not, opens a new session in its own idle agy. Set to `0` to turn it off |
| `AGY_BRIDGE_PRECHECK_CANCEL` | on | Set to `0` to keep the turn running when a rate-limited safety pre-check falls back to the second review |
| `AGY_BRIDGE_MAX_PARKED` | 256 | Maximum number of session records kept for resuming. Each save keeps the newest records. Set a positive integer. Zero or an invalid value uses the default |
| `AGY_BRIDGE_RESUME_TTL_MS` | 21600000 | How long a reclaimed session stays resumable (6 hours) |
| `AGY_BRIDGE_HISTORY_TTL_MS` | 172800000 | How long after its last use a session the plugin opened is removed from agy's folder, `conversations/` and `brain/` (48 hours, at least twice the resume time; `0` turns it off; or `magpie plugin options agy-cli '{"history_ttl_ms":0}'`). Only sessions the plugin wrote down in `made-sessions.json` go: never your own agy conversations, a session in use or still resumable, or one written to since (0.1.220, #2024) |
| `AGY_BRIDGE_STATE_FILE` | `$XDG_STATE_HOME/agy-bridge/sessions.json` | Where resumable session records are kept |
| `AGY_BRIDGE_IDE_CALL_DEADLINE_MS` | 150000 | After this long, a still-running client tool gets a "still running" reply |
| `AGY_BRIDGE_START_TIMEOUT_MS` / `_TURN_TIMEOUT_MS` / `_TOOL_TIMEOUT_MS` | 60 s / 5 min / 30 min | Limits for process startup, agy silence, and waiting on a client tool result |
| `AGY_BRIDGE_SESSION_MCP_MS` | 6000 | agy loads a session's MCP servers, the client's tools among them, seconds after the session opens, and gives them 5s. If they miss it, its log says `Failed to preload the session's MCP servers`, and every prompt of that session goes without the client's tools (#2297). A session that declares tools waits, before its first prompt, for agy to log `Preloading N MCP servers of the session`, then this long with no failure. A failed session opens again in a new agy, twice at most, and then the request fails with a 502. If the preload line doesn't come within this time, the session goes on, and that agy isn't waited for again. Neither is an agy whose earlier session had them |
| `AGY_BRIDGE_DETACHED_EVICT_MS` | 30000 | How long a suspended tool turn whose client disconnected may keep its pool slot |
| `AGY_BRIDGE_MAX_PROMPT_BYTES` | 114688 (112 KiB) | Byte budget for one prompt (agy cuts a prompt at 128 KiB) |
| `AGY_BRIDGE_MAX_REPLAY_BYTES` | the model's window less its output and 32K tokens, at 2 bytes a token (384 KiB for a model the plugin doesn't know) | Byte budget for history replayed into a new session, over as many prompts as it takes (agy 1.5.17+); history past it is left out and the model is told |
| `AGY_BRIDGE_REBASE_HOLDER_WAIT_MS` | 6000 | How long a request waits for the agy that parked a session at the shared rows to exit before resuming it; past it, the conversation replays into a new session |
| `AGY_BRIDGE_STRICT_REPLAY` | off | Set to `1` to refuse a new session whose replay would leave out or cut any of the conversation: the request gets a 400 "prompt is too long" (`context_length_exceeded`, not retried) and nothing goes to agy, so the client can compact instead of the model answering from part of the history |
| `AGY_BRIDGE_SEED_REPLAY` | on | Set to `0` to send a replay as one prompt of `AGY_BRIDGE_MAX_PROMPT_BYTES`, as before 0.1.139 |
| `AGY_BRIDGE_AGENT_SUMMARY` | `full` | `short-notes` answers Claude Code's sub-agent progress label (AgentSummary) from short notes in a one-shot agy with no tools: the task, each step's tool and main argument, never a tool's output, at most 2 KiB. Claude Code's own short form (`<task>…`) goes to the same helper as written. The worker's session is not touched, and usage is recorded as usual. Only for requests from Claude Code (and Claude Desktop) |
| `AGY_BRIDGE_AGENT_SUMMARY_TIMEOUT_MS` | 90000 | How long that one-shot agy may take |
| `AGY_BRIDGE_USAGE_TIMEOUT_MS` | 45000 | Time agy gets for its own usage read, capped at 120000 |
| `AGY_BRIDGE_STORED_SIGNIN` | unset | `skip` stops the plugin from reading agy's stored sign-in |
| `AGY_BRIDGE_USAGE_RENEW` | off (follows UI switch) | Override the "Renew sign-in for background reads" switch: `1` forces on, `0` forces off |
| `AGY_BRIDGE_MCP_TRACE` | unset | Writes MCP channel traffic to the given file; for debugging only |
| `AGY_CLI_IMPORT_CONCURRENCY` | 4 | Concurrent account checks across all file imports in one plugin host. Set a positive integer in Magpie's environment before startup. Invalid values use the default. |
| `AGY_CLI_OAUTH_CONCURRENCY` | 8 | Concurrent “Add another Google account” sign-ins in one plugin host. Set a positive integer before startup. Invalid values use the default. Shared-keyring sign-in remains exclusive. |
| `AGY_CLI_DISABLE_AUTO_UPDATE` | `true` for the plugin's agy processes | agy's own variable. When you set it, agy gets your value; see "Requirements" |
| `AGY_CLI_AUTO_COMPACT_OVERRIDE` | `100%` for the plugin's agy processes | Follows agy-tui: let the client compact against the native context window. Neon and Helium list 1,048,576 tokens, with their 65,536 output limit unchanged; this window was verified in agy 1.6.1+ ACP reports. Explicit values are passed through (agy interprets custom thresholds); an empty value restores the server-default threshold and lists Neon and Helium at 524,288. Does not change the environment of standalone agy runs |
| `AGY_BRIDGE_PREFILL` | on | Set to `0` to restore the stock 400 reject for assistant prefill tails; see "Assistant prefill" |
| `AGY_BRIDGE_PREFILL_CARRIER_NOTE` | English system note | The note line rendered before a prefill fragment (sent to the model) |
| `AGY_BRIDGE_NATIVE_SEARCH` | on | Set to `0` so a client's `web_search` is no longer answered by agy's `search_web`; see "Native web search" |
| `AGY_BRIDGE_NATIVE_WEB_FETCH` | off (follows UI switch) | Override the "Web fetch in native search" switch: `1` forces on, `0` forces off |
| `AGY_BRIDGE_NATIVE_FETCH_MAX_URLS` / `AGY_BRIDGE_NATIVE_FETCH_CONCURRENCY` / `AGY_BRIDGE_NATIVE_FETCH_MAX_USES` | 10 / 4 / 20 | Bounds of `web_fetch`: URLs a call, fetches in flight in a turn, and fetches a turn when the client's tool names no `max_uses` (any positive number; no ceiling) |
| `AGY_BRIDGE_SEARCH_URL` | auto-discovered local loopback Magpie | Explicit URL for Magpie's `/mcp/magpie/web-search` endpoint (only way to target a non-loopback host) |
| `AGY_BRIDGE_SEARCH_KEY` | unset | Explicit Bearer key sent only when `AGY_BRIDGE_SEARCH_URL` targets a non-loopback host (loopback calls send no key; `caller-keys.json` is never read) |
| `AGY_BRIDGE_MAGPIE_CONFIG_DIR` | auto-discovered Magpie config dir | Explicit Magpie config directory containing `gateway.json` / `settings.json` |
| `AGY_BRIDGE_FETCH_MAX_CHARS` / `AGY_BRIDGE_SEARCH_MCP_MAX_CHARS` | 20000 (7500-byte fit for inline-only clients) / 7500 | Default character budget per `web_fetch` call (20000 split across URLs when the client provides a file-reading tool, or fitted within 7500 UTF-8 bytes with exact code-point `offset`s for inline-only clients) / UTF-8 byte cap per inline MCP reply returned to agy |
| `AGY_BRIDGE_FETCH_TIMEOUT_MS` | 30000 | Timeout in ms for one page of `web_fetch` |

## Minimal agent (`AGY_BRIDGE_MINIMAL_AGENT=1`, no longer has an effect)

> From agy 1.5.17 a session of a custom agent (`--agent`) costs about four
> times the quota (google-antigravity/antigravity-cli#1890), so every agy
> session the plugin opens runs on agy's default agent: the bridge's
> instructions go in the session folder's `AGENTS.md`, and a PreToolUse hook
> in `.agents/hooks.json` enforces that workspace's tool allowlist. When
> agy stays on its own `~/.gemini` (no keyring, so its sign-in is a file
> there, or `AGY_BRIDGE_GEMINI_DIR=default`), the default agent also reads
> `~/.gemini/GEMINI.md` and `~/.gemini/config/GEMINI.md` (where magpie's
> Library writes agy's instructions), which the custom agent did not. The
> plugin's own agy folder, the default, has neither. The
> default agent has no switch like `excludeDefaultComponents`, so this
> variable no longer has an effect; setting it logs a note once a process.
> Unset it.

By default agy runs every request with its own system prompt, and the
client's system prompt goes as `<external_system_instructions>` at the start
of the first prompt. Antigravity answers a bare 429 to a growing set of
agents' prompts appended to agy's own (since 11-15 Claude Code's "You are an
interactive agent that helps users with software engineering tasks.", even
as "You're …"), while the same account answers with agy's prompt alone, so
agy's `systemPrompt.append` is no longer used by default.
`AGY_BRIDGE_SYSTEM_APPEND=1` goes back to it (in the session, when agy
advertises it). The cost: the client's system prompt shares the first
prompt's byte budget with replayed history (`AGY_BRIDGE_MAX_REPLAY_BYTES`),
and agy's context compaction may summarise it.

Antigravity answers a 429 "Resource has been exhausted" to a few system
prompt lines whatever quota is left (Claude Code's billing line, the Claude
Agent SDK, Codex, Hermes Agent, OpenCode and pi identities, oh-my-pi's RFC
2119 line). The
plugin leaves the billing line out and rewords the others with the same
meaning before agy sends them ("built on the Claude Agent SDK by Anthropic",
"built on GPT-5", "RFC 2119 key words: …", "You're Hermes Agent / OpenCode /
a coding agent running in the Codex CLI", "running within pi"), as the
Antigravity provider does (`cloak.mjs`). Codex's two GPT-5 lines
("You are Codex, a coding agent based on GPT-5", "You are Codex, an agent based on GPT-5")
are turned away in a user's turn too (AGENTS.md, a `<system-reminder>`),
so they go as "built on GPT-5" there as well. Zero-width spaces no longer help:
since 11-14 Google's check reads past them. Reworded in the first user turn
(the default), Claude Code's prompt is answered; in agy's session
instructions (`AGY_BRIDGE_SYSTEM_APPEND=1`) it is still turned away. So a
bare 429 there is reported as a 400 about the prompt, and in the user turn
as a rate limit the client can retry or another account can take. Either
way it ends the turn on the first try that got it: since agy 1.5.13 retries
it silently for minutes (eight tries over about two and a half), writing it
only to its log, so the plugin reads that log while the prompt runs instead
of waiting for agy to give up.

DeepSeek Harness's paragraph on `@` paths ("Tokens prefixed with @ are
paths…") goes reworded with the same meaning, as the Antigravity provider
sends it: word for word, it got most `gemini-4-argon` answers fast, without
thinking and shallow (#1028). DeepSeek Harness's first line, "You are an AI
agent powered by DeepSeek Harness." (#1171), and "The browser provides no
implicit DOM, route, or screenshot context." in its Web GUI paragraph
(#1105) get the 429 as written too, so they go as "You're …" and "The
browser gives …".

WorkBuddy's first line, "This conversation is powered by <model>" (#1871),
gets the 429 whichever model it names, in the system prompt and in a
user's turn alike. The whole line, model and any label after it, goes as
"This conversation is powered by an AI model.", in the system prompt, a
user's turn and a tool result.

agy reads a command name anywhere in a prompt as the user running that
command: `/learn` (or `/plan`, `/goal`, …, or a skill of the session's)
between spaces, or at the start or end, gets the command's whole text added
to the turn. A system prompt or a skill list that names one, as Cindy's
"invokes /learn or /skill:learn in Pi" does, started agy's `/learn` on every
turn (#1294). So in everything the plugin hands agy, such a name gets a word
joiner (U+2060) after its `/`, which agy doesn't read as a command and the
model reads as the same word; a tool call that copies it goes to the client
without it. Paths, URLs, `/learn.`, `/Learn`, `` `/learn` `` and
`/skill:learn` aren't commands to agy and go as written.

## Troubleshooting

- **agy cannot be found**: click Sign in in Magpie to have it installed (Magpie
  0.1.4246 or later), set `AGY_PATH` to the executable, or make sure `agy` is
  on PATH.
- **Sign in fails, or agy reports a login problem**: click Sign in again, or run
  `agy` in a terminal to sign in there.
- **"You do not have a valid license of this product" (#3501)**: Google refuses
  this account, and agy in a terminal gets the same answer. The plugin says so
  in the model list on the Providers page and in the request's HTTP 403, instead
  of offering the static catalog as if the account had those models. Try:
  update agy and sign in again (Sign in in Magpie, or run `agy` in a terminal,
  then /logout and /login); use a personal Google account (@gmail.com) rather
  than a Workspace one; unset `AGY_ADC_AUTH` if it is set; turn off a VPN or
  proxy that puts you in a region Antigravity isn't offered in.
- **HTTP 503**: the pool is full. Raise `AGY_BRIDGE_MAX_PROCS` and the Providers
  page Concurrency, or reduce the number of simultaneous sessions.
- **Usage shows "Limits not available" or a version error**: that window has no
  measurable data. For a version error, upgrade agy to 1.5.19 or later.
- **Image requests return HTTP 400**: the running agy does not advertise image
  support (1.5.0 or later is needed). Only inline base64 is accepted; image URLs
  are rejected.
- **HTTP 400 "agy turned this request away as sent"**: agy answered "Invalid
  prompt", a refusal of the prompt itself that sending it again can't get past,
  so it isn't retried and no account is held against it (plugins#2249). When it
  names an image agy can't decode (as "invalid image/jpeg payload"), that image
  is left out of every later prompt, with a note in its place: send the request
  again to go on without it, or send the image again saved as a PNG.
  When it says "total inline media exceeds 30MB limit", the next request
  attaches fewer earlier images: send it again to go on. When the message's own
  images are over the limit, nothing can be left out: send fewer or smaller
  images (such a request is refused before it is sent, naming the largest).
- **Documents**: a text document (plain text, base64 text/JSON/XML) goes as
  its text, and a URL document goes as its URL, for the model to fetch with a
  tool. A PDF attached to the message: see PDF input above. A PDF read by a
  tool reaches the model as a note to extract its text another way; another
  binary file attached to the message gets HTTP 400 saying so.
- **A reply contains "Agent execution terminated due to error."**: that is agy's
  in-band error marker. The plugin reads the real cause from agy's log and ends
  the turn with an error instead of passing the marker through as text. agy
  1.5.8's "There was a network issue connecting to the server" and "Your AI
  credits balance is too low to continue." end the turn the same way (the
  latter as a rate limit), and its `⚠ API error (attempt N)` retry lines are
  dropped. So are the three lines agy writes into the reply when its own output
  cap triggers a retry ("Your previous response was cut off because it exceeded
  the output token limit", its instruction to continue, and "Retries
  remaining: N"); the model's continuation after them still reaches the client.
  agy 1.5.12's retry after a malformed function call ("Your previous response
  contained an improperly formatted function call: …", "Please retry with a
  properly formatted function call", "Retries remaining: N") is dropped the
  same way, as is a banner, or a quota or high-traffic ending, right after
  another banner, or split across chunks at the start of the reply.
  An ending that says "This service has been disabled in this account
  for violation of Terms of Service" (agy 1.5.9 puts "PERMISSION_DENIED
  (code 403):" before it, 1.5.10 doesn't) is returned as a no-retry
  `permission_error` with 403 semantics, not as normal reply text. So is the
  "Verification Required" ending (Google wants the account verified), with
  the link to verify it at when agy logged one, else where to verify it.
  The "⚠ Individual quota reached. … Resets in 1h18m40s." ending (the
  account's own quota is used up) ends the turn as a rate limit
  (`rate_limit_error`, HTTP 429 without streaming) carrying agy's words and
  reset, so magpie rests the account until then and asks the next one.
  The "⚠ Third-party quota reached. Please switch to Gemini models … Resets
  in 3h22m19s." ending (the account's Claude and GPT-OSS quota is used up,
  Gemini's is not) ends the turn the same way, so magpie rests that model
  until then, asks the next account or model, and keeps asking this
  account's Gemini models.
  agy's newer wording of that ending, "⚠ 5-hour third-party usage limit
  reached. Switch to Gemini models or wait for your limit to reset. Resets
  in 4h46m34s.", ends the turn the same way (0.1.253, plugins#2371,
  reported by yowynn). Its window may change, so it is matched by its shape,
  "⚠ N-hour … usage limit reached", as a line of its own that nothing
  follows; the model's own words about a usage limit are not.
  A Google Workspace seat's (Gemini Teams Premium), "⚠ Your usage limit has
  been reached. Contact your administrator to enable overages.", ends the
  turn the same way (0.1.281, plugins#2857, reported by eveccc2010tw). It
  names no reset, so the error has none.
  The "⚠ Our servers are experiencing high traffic right now …" ending
  (Google has no capacity for the model now, and agy's own retries met the
  same 503) ends the turn as `overloaded_error` (HTTP 503 without
  streaming), so the account is not rested and magpie tries again or
  elsewhere. Found by ifccod, and ported from their patch.
  An ending starting "⚠ UNAUTHENTICATED (code 401)" or
  "⚠ Authentication expired. Please log back in." (often seen when a
  long-lived `agy acp` process still holds a stale in-memory token across
  an hourly OAuth refresh) automatically drops the process and retries once on
  a fresh process to load current credentials when nothing has been emitted
  yet; if that retry still fails or output already started, it drops the
  process and ends the turn as `authentication_error` (status 401, HTTP 401
  without streaming) instead of passing the banner through as reply text.
- **Safety pre-check rate limit.** The plugin cancels the turn only when agy
  logs that the initial check itself was rate limited (429) and is falling back
  to the second review. It returns `rate_limit_error` (HTTP 429 without streaming)
  with the reset time from the pre-check log, when available. An agy quota notice
  from the same turn takes priority if its reset time is already present or
  arrives in the next chunk.
  Other pre-check failures are only counted. For turns with monitor activity,
  the log counts both checks and both kinds of fallback by account and session.
  If you have one agy account, requests go to another available provider while
  the account rests. With no other provider, requests fail until it is available again.
  If you have a single account, set `AGY_BRIDGE_PRECHECK_CANCEL=0` to keep the turn
  running, but agy will fall back to the larger model for the second review at
  every step while the pre-check is rate limited, using up quota faster.
- **A reply with only thinking, no text and no tool call** (billion-context's
  "the turn degenerated again after the continuation nudge"): when one of the
  model's replies comes back empty, agy writes "⚠ Model produced invalid
  output." and tries again; when that try is empty too, agy ends the turn as
  finished. The plugin doesn't hand such an ending over as the reply: it asks
  once more in the same session, where the model still has the whole context.
  Still empty, the turn ends with an error, so magpie asks the next account,
  and the client sending the request again continues in that session. A turn
  that ends with nothing at all (no text, thinking, tool call, or search or
  fetch result) is handled the same way. A silent ending after the client was
  given a tool call, or a search's or fetch's results, is returned as it is.
- **HTTP 409 saying tool results do not match the history**: usually the client
  rewrote the history or tool IDs mid-conversation. When the plugin can work out
  the correct match it rebuilds the session; when it cannot, it refuses rather
  than guessing. Hermes Agent writes one batching `tool_call({"calls": [...]})`
  into its history as one call per entry; the plugin folds those back into the
  one call agy made, with one result (#1150).
- **Turning thought summaries off**: set `AGY_BRIDGE_THINKING=0`, or send
  `thinking: { "type": "disabled" }` with the request.

## Development

```sh
bun test packages/agy-cli        # from the repo root
bun scripts/check.mjs agy-cli
```

The tests run the full ACP and MCP path against a fake agy (an ACP stdio server
under `test/`), so they never start the real agy and use no quota.

## License

MIT. Copyright notices live in [LICENSE](LICENSE); upstream provenance and the
list of changes are in [NOTICE.md](NOTICE.md).
