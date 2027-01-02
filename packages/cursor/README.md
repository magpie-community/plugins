# @magpie-community/opencode-cursor-auth

Signs in to a [Cursor](https://cursor.com) subscription (Pro, Pro+, Ultra,
Teams) and makes its requests on the API `cursor-agent` talks to, in
OpenCode and in magpie. Provider id: `cursor`.

## Signing in

An account is a Cursor access token. There are four ways to get one:

- **Cursor (browser)**: the sign-in `cursor-agent login` does. The page
  `cursor.com/loginDeepControl` is opened with a PKCE challenge, and the
  plugin polls `api2.cursor.sh/auth/poll` until the browser has signed in.
  The account is named by its email (`DashboardService/GetMe`).
- **Cursor desktop app's sign-in**: takes the account the Cursor app (the
  editor) on this machine is signed in to. Its token is read from the
  app's `state.vscdb` (`cursorAuth/accessToken` in `ItemTable`), in
  `~/Library/Application Support/Cursor/`, `%APPDATA%\Cursor\` or
  `$XDG_CONFIG_HOME/Cursor/` (`~/.config/Cursor/`), under
  `User/globalStorage/`. The file is opened read-only where it is and
  never written; a read is kept for 10 seconds. A read that fails (the
  file busy or locked) keeps the last token read, so the account stays
  signed in. The plugin never renews the app's token: the app renews it
  itself whenever it runs and the token has less than 53 of its about 60
  days left, and the plugin reads the new one. Once it has run out, open
  Cursor once. If cursor-agent is signed in to the same account, its
  token serves meanwhile. If the app is signed in to another account
  now, the plugin says so instead of using it.
- **cursor-agent's sign-in**: takes the account `cursor-agent login`
  signed in to. Its token is read from where the CLI keeps it: the macOS
  keychain (`cursor-access-token`), else its `auth.json` (`~/.cursor/`,
  `$XDG_CONFIG_HOME/cursor/` or `%APPDATA%\Cursor\`). A cursor-agent that
  keeps its session in the OS's secret store leaves `auth.json` saying
  `{"storedIn":"os-secret-store"}`; the session is then read from there as
  the CLI reads it: on Windows `auth.dpapi` beside it, unsealed with the
  user's DPAPI key through Windows PowerShell (once per blob), or the
  Credential Manager when `CURSOR_CLI_WINDOWS_CREDENTIAL_MANAGER=1`; on
  Linux the keyring, through `secret-tool search` (a locked keyring is
  never asked to unlock). One that can't be read says why. A keychain read is
  kept for 10 seconds, and one the keychain refused (the user said no to
  its dialog) is not asked again for 10 minutes; signing in reads it
  afresh. The plugin never writes it; when it has less than 5 minutes
  left, `cursor-agent status` is run, which renews it.
- **Cursor API key**: a key from cursor.com/dashboard → Integrations. It is
  exchanged for a token at `/auth/exchange_user_api_key`, as the CLI does
  with `CURSOR_API_KEY`, and exchanged again when the token runs out.

Sign-ins are kept where OpenCode keeps them (`auth.json`; in magpie,
`plugin-auth.json`). Each is named by the account's email
(`DashboardService/GetMe`), so one account signed in two ways (the app
and cursor-agent, say) is one account, and removing it removes only that
record, never the app's or cursor-agent's own sign-in. A browser
sign-in's token lasts about two months. Cursor gives the CLI no way to
renew it, so after that you sign in again.

Once a sign-in's token has run out with nothing to renew it, magpie's
Providers row says the account is signed out, and other accounts are asked
first. The next usage reading or request that goes through takes the mark
off, so running `cursor-agent login` or opening the Cursor app is enough.
A refusal from Cursor itself never marks an account.

## Requests

OpenCode speaks chat completions (`@ai-sdk/openai-compatible`); the
plugin's `fetch` answers them on Cursor's agent API:

- The agent API is the one `ServerConfigService/GetServerConfig` names for
  the account (a team may be served in one region only), else
  `agentn.global.api5.cursor.sh`. A refusal that names a region is tried
  once more with the config asked again.
- A fresh request opens `agent.v1.AgentService/Run`, a Connect stream both
  ways over HTTP/2, with the CLI's headers (`x-cursor-client-type: cli`,
  its version, privacy mode on).
- Where HTTP/2 can't open a Run (an error before its response, or none in
  15 s: a proxy or network that blocks HTTP/2), it goes as Cursor's clients
  run it without HTTP/2: `agent.v1.AgentService/RunSSE` down and a
  `aiserver.v1.BidiService/BidiAppend` for each client message up, over
  HTTP/1.1 on `api2.cursor.sh`, through the proxy magpie gives the request.
  When the failure says HTTP/2 itself can't be had (no head in 15 s,
  "h2 is not supported", no HTTP/2 in ALPN, a protocol error), the Runs
  after it go straight to HTTP/1.1 for 10 minutes; a failed connection
  (refused, no network) or a stream the server refused leaves the next Run
  to try HTTP/2 again. A region error over HTTP/1.1 sends the Run back to
  HTTP/2 at the region's agent host. BidiAppends go up numbered in order,
  up to 16 at a time as cursor-agent sends them. A native session's Run
  sends only its KV replies (the history's blobs) that way; a tool result
  or anything else waits for the appends before it, goes alone, and is
  written once Cursor answered it, so it is never uncertain. A BidiAppend
  with no answer in 60 s (more for a large one) ends the Run, as
  cursor-agent does.
- A new Run imports the whole conversation as AI SDK messages kept as blobs
  the server asks for. The caller's tools are MCP tools, listed in the
  system prompt; the model calls them through Cursor's `CallDynamicTool`,
  and the calls come back as chat completion tool calls. Cursor's own tools
  (shell, file reads, edits) are never run.
- A conversation's Runs share one `conversation_id`, so Cursor sends them
  to the machine that has the prompt cached (Grok on Cursor caches by
  machine). It is made from what names the session — the request's
  `prompt_cache_key` (Codex's thread id), else the session the
  `chat.headers` hook is told — and the conversation's first user message,
  so subagents under one session are conversations of their own. With
  nothing naming the session, each Run has a new one.
- Text, thinking (`reasoning_content`) and token usage come back streamed
  or not. Replayed assistant `reasoning_content` (or `reasoning`) is kept as
  AI SDK reasoning parts in the next Run's transcript, including when a
  caller splits parallel tool calls across assistant messages. It stays
  separate from reply text; no thinking signature is invented.
  Cursor's `input_tokens` counts the cached prompt too: the cache
  read and written is taken out of it, and given as `cached_tokens` and
  `cache_write_tokens`, so it is counted once; its reasoning tokens are
  `reasoning_tokens`. A step that calls tools gets its own count from
  `ModelCallCompletedUpdate`, which Cursor sends just after the step's
  tool count: the calls wait for it up to 1 s (plugins#1615). The counts
  of earlier model calls of the same Run (a step whose calls were all
  answered here) go as `usage.magpie_deferred`. Without one, a step that
  calls tools has no usage in its Run (TurnEnded comes only once the
  tools' results come back in the same Run), so once the Run is closed
  its usage is read from the dashboard's
  usage events, by the Run's conversation id: it shows in about 2.5 s,
  and is looked for up to 6 s. Far from Cursor it shows later than that
  (yetone/magpie#1053), so the step says 0 used and the conversation owes
  it: its next steps collect the event in the background, and a step
  that ends the turn waits for what is still owed, so the conversation
  adds up to what Cursor counted. What a step collected of earlier steps
  is not added to its own count, which a client reads as how full its
  context is: it is `usage.magpie_deferred` (`prompt_tokens`,
  `completion_tokens`, `cached_tokens`, `cache_write_tokens`), which
  magpie bills with the step and clients ignore. An account
  whose events miss the wait 3 steps in a row stops waiting for them.
  With nothing naming the session (so no later step to collect it), or
  an account that can't read its usage events, the step is estimated as
  before.
  Failures keep their statuses: 401 to sign in again, 429 at the
  usage limit, 400 for a prompt too long, 403 for a region refusal. A
  temporary upstream failure is a 503 so clients retry it; a message
  that names a real quota or rate limit stays a 429.
  "Model unavailable on Free" returns 403 with Cursor's suggested
  settings, even when Cursor reports it as resource_exhausted. Other
  models on the same account can still be used.
  Cursor's explicit "The provider refused to serve this request based on
  the content" is a 400 request refusal even when Cursor labels it
  unauthenticated. Its message is kept without a sign-in hint; the
  account is kept, and this does not make the refused request succeed.

Tool results can continue a retained Run in the same plugin process. The owner
uses the same session/cache key and first user message as `conversation_id`, so
Task subagents sharing their parent's session can run independently. A new
user turn whose earlier native calls all have their results gets a retained Run
of its own, with those calls as imported history; while any of them is still
pending, the turn goes stateless. New input after results already given (a
reminder Claude Code sends beside a tool result reaches the plugin as a user
message after it) also gets a retained Run of its own while a parent Run of
the conversation still awaits results. That Run takes no reservation and
leaves the parent alone; only its own calls' results resume it. A call
given back as the client holds it still continues its Run: with a field the
model left out filled in with its schema's default (Claude Code's Edit
`replace_all: false`), or with a string the schema asks for given back as
the JSON object its text holds (magpie's Gemini rewrite of an object of any
fields). Any other change to a call rebuilds from history (plugins#2106). Retention
waits at most 5 minutes for a result batch (a build or test run of more than
two minutes no longer cuts the Run; plugins#1402) and 25 minutes for a Run's
total lifetime. A continuation arriving with less than 10 minutes of that lifetime
left goes on a fresh retained Run built from the supplied history, without
submitting its results to the old one, since one step can be a long answer;
the turn's later steps go on in the new Run (plugins#2105). A Run so takes
results for its first 15 minutes. The absolute deadline
still applies to an active segment; it is never extended by activity. A Run
cut by it mid-answer ends with `native Run lifetime expired: the Run timed
out; retry your request`, words agents ask again on.
A new user turn always goes from the request's own history, never as a
UserMessageAction on the checkpoint Cursor sent at the end of the turn
before. Cursor's server takes that as its own CLI's next turn and writes
its built-in system prompt over the caller's, so the agent's rules were
lost from the second turn on, and that turn's prompt cache missed
(plugins#1402, 0.2.53 and 0.2.54). From history the caller's system prompt
stays, and Cursor's prompt cache still holds the earlier turns. The
**Checkpoint resume** option below (on by default) goes on from that
checkpoint another way, with a ResumeAction.
The pool holds at most 8 owners per account and 32 per process, with
bounded history, blobs, arguments, and pending writes. When pending writes
reach their bound (a long history asks for its blobs at once, and a slow link
drains them slowly), the Run waits for the link to drain, and fails only if it
doesn't for 30 seconds.

A step's calls must all arrive within 30 seconds of each other: Cursor sends
each one once the model has written it, so a step of many long calls can take
longer than that in all (#155).

A Run Cursor stops answering ends with a 502 that says so, retained or
stateless: 60 seconds with no message at all, or 4 minutes with only
Cursor's heartbeats (yetone/magpie#2672, where a Run sent some thinking and
then nothing, and the reply waited until the agent gave up after 5 minutes).
Only time spent waiting on Cursor counts: a retained Run waiting for the
caller's tool results is bounded by the 5 minutes above instead. These
errors explicitly say `stream timed out`, so clients such as Pi that classify
streamed errors by their message can apply their bounded retry policy. A timeout
still fails the request; it never turns an incomplete answer into a success.

The optional Pi SDK regression uses a loopback SSE fixture and synthetic data;
it reads no real credentials and makes no upstream requests. From the repo root,
pass the directory containing an installed `@earendil-works/pi-coding-agent`:

```sh
node scripts/cursor-pi-retry.integration.mjs /path/to/pi-coding-agent packages/cursor
node scripts/cursor-pi-retry.integration.mjs /path/to/pi-coding-agent packages/cursor exhausted
```

It checks recovery, retry-budget exhaustion, and that a completed tool runs only
once while partial output from failed attempts stays out of retry context.

Cursor's count of a step's tool calls includes calls the plugin answers itself:
a tool the request doesn't have is refused to the model, and Cursor's own
`get_mcp_tools` is answered with the request's tools. It also includes calls
Cursor completes by itself, which it writes and completes in the step but never
starts on the client or sends to it; those count toward it too. When the count
comes after the step's calls, a checkpoint whose state waits on exactly the
calls the caller was given also ends the step (#550); a checkpoint between
calls after a count sent ahead of them does not seal the batch early. A
partial or started MCP call can also precede the count while its exec follows
the checkpoint. Until that call arrives as an exec or is completed by Cursor,
the checkpoint cannot end the step merely because it lists only calls already
sent. The step's calls are the rest.

These are retention limits. A missing, expired, restarted, busy, incompatible,
or full owner uses the original history reconstruction and stateless decoder
on a new Run. Pending parent calls can take that path without cancelling the
parent's owner. Already supplied client tool results become
history; the plugin never executes those external tools. A failed native result
write is reported to that request because its outcome may be uncertain. A later
request can rebuild from its supplied history without submitting the result to
the old native exec again.

A native tool handoff reports its model call's own count
(`ModelCallCompletedUpdate`, which Cursor sends just after the step's tool
count; the calls wait up to `usageWait`, 1 s, for it, plugins#1615). Without
one it reports zero usage with `magpie_native.accounting=pending` (or an
estimate under **Estimate tool steps**, below), and a Run
that sent no count in that wait, and none before, isn't waited on again. The
final native answer bills the turn's totals, less what handoffs billed. Its own `prompt_tokens` and
`completion_tokens` are its last model call's count (`ModelCallCompletedUpdate`,
asked for with `emit_model_call_usage`, else the larger of that call's prompt
estimate and the turn's mean per call), since a client reads
them as how full its context is; the earlier calls' share is
`usage.magpie_deferred` (#156). An identical completed retry
replays the saved response with zero usage. A native final also collects earlier
stateless debt as `usage.magpie_deferred`, separately from its own prompt total.
If a started native Run is abandoned after a pending handoff, its dashboard
count is owed once to the same account and conversation. Successful final
snapshots, including explicit zero, and cached replays do not enroll that debt.
A Run still awaiting results when a later native Run of its conversation
starts owes that count at once, for the later Run to collect, rather than at
abandonment; what it had collected and not given out goes along. Cursor adds
each step to a Run's one event as the step ends, so that event is looked for
only `owedAt` (5 seconds) after the handover; a final waits for it. If its own
results resume it after all, a count not collected yet is withdrawn, and one
already collected comes off its final (from the earlier calls' share first),
so the event is billed once. A Run with a handoff billed by its own count
owes no dashboard count, since the event sums every step: abandoned, it
carries the counts Cursor sent that no step billed.

Dashboard attribution uses event timestamps, rather than when events arrive.
Older debt is bounded strictly before the native Run's start, and keeps that
bound across later stateless Runs so an authoritative native event is not
billed again. A Run abandoned after a later native Run of its conversation
started owes with the same bound, before that later start. An earlier event
stamped on or after that boundary cannot be identified reliably and stays
unknown. Missing or ambiguous debt expires after
10 minutes; at most 64 distinct bounded debt groups are kept per account and
conversation, dropping the oldest on overflow. These counts are never guessed
as prior usage. Stateless Runs otherwise keep the dashboard accounting above.
`X-Magpie-Cursor-Continuity` identifies `same-run` or `stateless`, with the fallback
reason where available. A missing native batch count can retry stateless once
before any output is exposed or native result submitted; progressive output is
kept and its later errors are surfaced. A step's declared tool batch waits 30
seconds from Cursor's latest call, count, text or heartbeat, so one long call
written under heartbeats is not cut off; the failure says how many of the
declared calls came.

The existing request builder and model selection remain in use, including the
legacy `thinking=false` mapping for explicit `none`/`off`. Retention adds no
request-field whitelist or strict generation-option validation. Native tool
results preserve ordered text and data-URL images and explicit error flags;
unsupported native result shapes use the legacy history path. Images a tool
returned, which magpie sends in a user message after the results (each
result's under a header naming its call, the result saying how many follow),
go to the model inside their own results on the same Run, in a parallel batch
too, with Claude Code's reminders after them in the last result. A user's
words or image of their own in that message is new input (plugins#2200).

## Models

The `config` hook declares `auto` (Cursor's pick). Once signed in, the
`provider.models` hook lists the account's models from Cursor's model
picker (`AiService/AvailableModels`, as the CLI asks for it, cached 10
minutes), the way pi-cursor-sdk lists Cursor's catalog:

- A model with a `context` parameter is listed once per size, as
  `<model>@<size>` named `<name> @ <size>` (`claude-opus-5-5@300k`,
  "Claude Opus 5.5 @ 300k"), its window that many tokens. A model with none
  is listed once, its window Cursor's `contextTokenLimit` (Max Mode's for a
  model served only in Max Mode); 200K when Cursor gives none.
- Effort is not a model of its own: the model's efforts are its variants,
  and the request's `reasoning_effort` (fitted to the nearest there is) is
  sent as the model's effort parameter. `none` turns a Claude's thinking off.
- A model with an `optimize_for` parameter also lists each mode the catalog
  offers as `<model>-<value>`. Cursor Router's Auto offers
  `auto-smart-cost`, `auto-smart-balanced` and `auto-smart-intelligence`.
  Each runs as `auto-smart` with the selected `optimize_for` value, not as
  a separate upstream model or a reasoning level. The unsuffixed
  `auto-smart` keeps the catalog's default mode, currently Balance. Each
  mode counts in the usage pool and the credit grants `auto-smart` is in,
  and a mode the list doesn't have (one Cursor has since dropped) is
  refused with the ones it has, never sent as a model id of its own.
- Fast is not a model of its own either: a `service_tier` of `priority`
  or `fast` sends `fast=true`, anything else `fast=false` (it costs more,
  so only when asked). A model listed at a size Cursor has a fast variant
  of (served to the account) says `fast: true`, which magpie offers its
  Fast switch for (yetone/magpie#1360).
- A request goes as the picker's variant those parameters pick, in Max Mode
  when that variant is Max Mode's (a 1M size, say), as the CLI turns it on.
  A size with no variant goes in Max Mode when it is over Cursor's limit
  outside it. A model Cursor still answers "Max Mode Required" for is asked
  again in Max Mode, and so from then on.
- Hidden, Tab-only and chat-only models stay out, as in the CLI's picker.
- The usable list (`AgentService/GetUsableModels`, what `cursor-agent
  models` shows) says which variants the account has: a variant whose own
  id isn't in it is neither offered nor asked for (Sonnet 4.6 at any effort
  but medium, say), and a request for one goes as the nearest the account
  has. A model the usable list has nothing of is the picker's alone
  (GLM-5.3) and is kept whole; so is every model when Cursor can't give
  the usable list.
- The full catalog (`AvailableModels` with `scope: 3`, asked alongside the
  other two; it also lists the models Cursor hides from an account, Claude
  from a Pro one) supplies the Anthropic models the picker lacks: each live
  one (not `isHidden`, not Auto, not chat-only or Tab-only) with a variant
  the usable list has an id for is listed as the picker's models are, once
  for each context size (`claude-opus-5-5@300k`, `claude-opus-5-5@1m`; name
  "Claude Opus 5.5 @ 300k"), thinking a parameter, the efforts the account
  is served, and the larger size in Max Mode with that `context`. A catalog
  variant without its own id gets the one of the model's ids that says its
  effort, thinking and fast; with none or several it is not offered. Only
  the parameters the model defines are sent (the catalog's variants also
  carry `cyber=false`, which the picker's don't and cursor-agent never
  sends). With no effort asked, a model goes at Cursor's default variant
  (Opus 5 and 4.8: high), as the picker's models do, not at medium as the
  fallback entries did. The picker's models and every model that is not
  Anthropic's don't change.
  An id saved from an earlier list (`claude-opus-5-5`,
  `claude-opus-4-8-thinking@1m`) runs as the model at the nearest size it
  has, as a usable id.
- When Cursor can't give the catalog, a family the usable list has and the
  picker doesn't (`claude-opus-5-5-low` to `-max`) is listed once under its
  family id (`claude-opus-5-5`), its efforts as variants, and goes as the
  usable id those parameters pick, never as the family id Cursor doesn't
  know; it has no window in the usable list, so 200K is assumed. A picker
  model whose chosen variant isn't one the account can use goes as its
  family's nearest usable id the same way. Such a family is named without
  the tier Cursor's names carry ("Claude Opus 5 1M Medium Thinking" is
  listed as Claude Opus 5 Thinking): the tier is the reasoning level the
  agent asks for (low to max, as the account has them), fast the request's
  `service_tier`.
- An id for a model with thinking that the account lists only without it
  (`claude-haiku-5-5-thinking` when the list has Claude Haiku 5.5 alone),
  or the other way round, runs as the model the account has. So does a
  picker model whose default thinks while the account lists it only
  without thinking (`claude-haiku-5-5`), or the other way round: each of
  its variant ids goes as the id the account lists.
- An `@<size>` id the list no longer has (`claude-opus-5-5@1m` when only
  300k is listed, or the model is listed unsized) runs at the model's
  nearest size, in Max Mode when the size asked for is over the model's
  window, never as the literal `@<size>` id.
- An id from before 0.2.0 still runs. A variant's own id
  (`claude-opus-5-5-high`) is that variant; a family 0.1.x listed
  (`claude-opus-5-5`, `claude-opus-5-5-fast`, `claude-haiku-5-5-thinking`,
  `cursor-grok-4.6`) is its variant nearest the default, fast for a `-fast`
  one; the picker's name for a model or a legacy slug of it is its default.
  Each is at the default context size, the request's `reasoning_effort`
  and `service_tier` counting as for a listed model. The list doesn't show
  these ids: pick the `@<size>` model for a window that is the model's.

A chat request picks its variant from the same list without waiting for it
when it needn't: a list past its 10 minutes is used while a new one is
asked for, requests at once share one ask, and after an ask fails requests
go without the list for 5 minutes instead of each waiting for it again.
If `GetUsableModels` or the `scope: 3` catalog fails (20 s timeout) and
would drop models from an earlier fuller list — or leave only Auto entries
on a fresh start — the model-list fetch fails instead of overwriting the
cached list so magpie keeps the prior list intact rather than delisting
user picks; explicit `refresh: true` fetches and partial lists bypass the
10-minute cache (0.2.85).

## Usage

magpie shows Cursor Models, Other Models and Total for the billing period.
Each window that resets at the billing cycle's end says the cycle's length
(its start to its end) as its span when Cursor sends the start, so magpie's
Usage table puts it in the column for that length, and routing reads it as
a budget of a day or more rather than a rate cap (0.2.49).

The plan's billing-cycle end (`GetPlanInfo`'s `billingCycleEnd`, epoch ms)
is shown as the card's `until` date (0.2.92): it is when the current
billing cycle ends, usually the next renewal. That is not the weekly
included-usage reset, which is `includedUsageResetsAt` (and
`GetCurrentPeriodUsage`'s own `billingCycleEnd`). Cursor's CLI API does not
say whether the plan auto-renews at that date, so the card shows `Until`
rather than `Renews` or `Expires`. A Free or Hobby plan shows no date.

A plan of Cursor's merged billing (`GetPlanInfo`'s `isMerged`, the newer
plans) has no Other Models pool: its included usage is one allowance every
model draws on, as the dashboard's "Weekly usage limit" shows it. magpie
shows that as one window, Weekly (Monthly on a monthly plan), for every
model.
Accounts with a Grok Bot allowance also show its usage and reset time;
active trials are labelled separately. A spent Bot allowance doesn't stop
Cursor requests.

An account that may spend on-demand once its included usage is gone (a
team or personal spend limit, as `cursor-agent`'s usage view shows it) also
shows On-demand: its spend, and its limit when it has one. Cursor keeps
serving such an account past the included usage, so magpie doesn't count
it used up when Cursor Models or Other Models reach 100%; it does when the
on-demand spend reaches its limit. A team member with no limit of their
own spends the team's pool: On-demand shows the pool's spend and limit,
with the member's own spend beside it, and the account is used up when
the pool is.

Cursor's usage-limit refusal names no pool: "Your team has reached its
usage limit" comes back for Auto (`auto-smart`, Cursor Router) and for any
model Other Models counts once that pool is spent with no on-demand, while
Cursor Models still answers (plugins#1785). When the account's last usage
reading, from the last half hour of the current period, says Other Models
is used up and Cursor Models isn't, the refusal says so and names the
Cursor Models models that still answer (0.2.62). The request isn't asked
again as one of them: which model answers stays the caller's choice.

Free credit shows too, as Cursor's own IDE reads it. The plan's bonus
("+$X free usage on us", `GetCurrentPeriodUsage`'s `bonusSpend` and
`remainingBonus`) is Free usage: what was spent from it this period, and
whether more is left; Cursor gives no amount for it. Each credit grant
(`GetUsageLimitStatusAndActiveGrants`' `activeGrants`, the IDE's "Use your
$X free credits") is a window of its own, named by its campaign: spent of
total, when it expires, and its limits. A grant limited to some models
lists them; one only Cursor's Cloud Agents (or another client) may spend
says so in its name, since magpie talks as `cursor-agent`. While a bonus
or a grant magpie can spend has some left, a spent included pool doesn't
count the account used up for the models it pays for. With "Included
usage only" on, free credit is shown only.

An Enterprise account's period has no Cursor Models, Other Models or Total
in `GetCurrentPeriodUsage`: Cursor reports its overall allowance through
the website's `usage-summary` instead. Magpie shows that as Enterprise,
for example `49.45 / 800 USD · 6.2% used`, or
`750.55 / 800 USD · 93.8% left` with Magpie's Used / Left choice, reset at
the billing cycle's end. When the summary says team on-demand is enabled
and unlimited or still has room, the Enterprise window is informational:
reaching its included allowance doesn't count the account as used up.
On-demand also shows the team's spend when known, with its limit when it
has one. A reached on-demand limit counts the account as used up.

### Calls outside magpie

`auth.calls` gives magpie the account's own calls made outside it (Cursor's
editor, `cursor-agent`, anything else), so its Usage page counts them. They
come from the dashboard's usage events
(`DashboardService/GetFilteredUsageEvents`, read page by page from the time
magpie asks for): each event's id, time, model, tokens (input is the
uncached part; cache reads and writes are apart) and cost in USD
(`tokenUsage.totalCents`). Events are deduplicated by id across pages
(keeping the larger token/cost snapshot). On a team, other members' events
are left out (`owningUser` against `GetMe`'s `userId`). So are the events of
the conversations this plugin ran itself, which magpie counted already: their
ids are kept for 40 days in
`$XDG_DATA_HOME/opencode-cursor-auth/conversations.json`
(`~/.local/share/…` without it). When magpie asks with `own`
(plugins#1835), those events are listed too, marked `own: true`: magpie
doesn't count them again, and tells its other computers signed in to the
same account, through usage sync, that its gateway served them, so they
don't count them as outside calls either. Cursor's events don't say which
client made them, so the editor and `cursor-agent` are counted together.

**Report external calls** under **Plugin options** (`"pluginOptions":
{"cursor": {"report_calls": false}}` in magpie's `settings.json`) is on
by default. Turn it off to opt out of importing external Cursor usage and
its notional cost into magpie's Usage page (when asked with `own`, it
still lists only this plugin's own conversations marked `own: true` so
other synced computers don't count them as outside calls; without `own`,
it skips calling Cursor). While the switch is off, magpie's reading
still moves on, so turning it back on reports calls from then on, not
the ones made while it was off.

### Included usage only (optional)

In magpie, open the Cursor provider, turn on **Included usage only** under
**Plugin options**, and save (or set `"pluginOptions": {"cursor":
{"included_only": true}}` in magpie's settings.json). It is off by default,
applies to every Cursor account, and takes effect at each account's next
usage reading.

When on, Cursor Models and Other Models (a merged plan's Weekly, an
Enterprise account's allowance) are what keep an account in routing: once one is used up, magpie moves its
models to the next account until the period resets, even when on-demand
could still pay for them. On-demand and Total are still shown but never
keep an account in routing. Use it when on-demand is a shared or paid pool
you don't want spent. When off, on-demand works as described above.

### Wire trace (optional, for bug reports)

In magpie, open the Cursor provider, turn on **Wire trace** under **Plugin
options**, and save (or set `"pluginOptions": {"cursor": {"wire_trace":
true}}` in magpie's settings.json). It is off by default and takes effect
at the next request.

When on, each Cursor request that fails (not one you cancel) saves a JSON
file in the `cursor-traces` folder of magpie's folder: `~/.config/magpie/cursor-traces`
(on Windows `C:\Users\<you>\.config\magpie\cursor-traces`), or the
portable data folder. The newest 20 are kept. A file holds the Run's
frames in order, both ways, as each frame's time (ms from the Run's
start), size, kind (text, thinking, checkpoint, heartbeat, ...), field
numbers and sizes, and the field numbers and sizes one level inside them,
plus the error and the model id. A few of Cursor's numbers are kept too: a
tool count's value, which kind of call (the field number of Cursor's tool
call) a call update is about, how many calls a checkpoint waits on, and,
for a Run that went without the native session, why. No prompt, reply or thinking text, tool
name or argument, blob or checkpoint content, token, header, account or
conversation id is written; the error's message has anything shaped like
an email, id or token taken out. Look the file over before you attach it.

Turn it off again when you're done.

### Cursor web search (#635, yetone/magpie#9027)

On magpie v0.1.5888 or later (`magpie.chatSearches`), the `config` hook
declares `searches: true` so magpie stops adding its own stand-in `web_search`
tool beside Cursor's and passes a client's web search on as
`web_search_options` or a `web_search*` tool. Each Run then allows Cursor's
own web search and web fetch (`web_search_tool_call` and
`web_fetch_tool_call`) only when the request carries a non-null
`web_search_options` or a `web_search*` tool type (function tools named
`web_search` or `magpie_web_search` do not enable it, so magpie's "Search
for every model" can still take over). A search held to some sites
(`allowed_domains`, `blocked_domains` and the like) doesn't enable it either
(0.2.94): Cursor's search has no setting for them. Cursor's other tools stay
refused, and
writes carrying a search's or fetch's call id are declined with
`WriteResult.rejected` so Cursor returns the inline results without writing
files or referencing local spill paths. Cursor runs these searches and
fetches inside its own Run without exposing tool calls to the client; each
reply whose Run completed one or more `web_search_tool_call` searches reports
their count in `usage.magpie_searches` (`web_fetch_tool_call`, searches
rejected for missing arguments, and `web_search_tool_call` completions whose
`WebSearchResult` reports `error` or `rejected` are excluded — starting in
0.2.81, failed or rejected searches are no longer counted for billing,
matching Anthropic; completions with an omitted result still count, zero is
omitted, and older magpie ignores the field, yetone/magpie#9584).

When magpie also advertises `magpie.searchCards`, each completed
`web_search_tool_call` on a streaming reply emits a standalone `choices: []`
SSE chunk carrying a top-level `magpie_search: { query, hits }` object before
the answer text (`hits` carries `{ title, url }` and, when non-empty,
`cited_text` trimmed and capped at 150 characters from `WebSearchReference.chunk`;
when Cursor bundles a search into one summary reference with an empty `url`,
the plugin parses its `Links:` list and `<result>` blocks into individual
`hits`, while unrecognized empty-`url` references stay skipped;
`web_fetch_tool_call` is excluded, and cached replays and non-streaming
replies omit it). Magpie decodes these into search cards for Responses and
Anthropic clients and strips them on Chat passthrough. On OpenCode or older
magpie without `magpie.searchCards`, no `magpie_search` chunks are emitted
and stream output is unchanged.

On OpenCode or older magpie without `chatSearches`, Cursor's own web search
and fetch are refused like its other tools (the temporary `web_search_test`
option from [#635](https://github.com/magpie-community/plugins/issues/635)
has been removed; users who previously turned it on with older magpie need
magpie v0.1.5888 or later to keep Cursor's built-in search). To inspect a
failed search Run, use **Wire trace** above.

Sign in to the Cursor account linked in Grok Bot. A linked SuperGrok
subscription grants Bot access without a paid Cursor plan; see
[Grok Bot plans and billing](https://cursor.com/help/grok-bot/plans).

### Checkpoint resume (#1402)

**Checkpoint resume** under **Plugin options** is on by default since
0.2.57; `"checkpoint_resume": false` turns it off, which is 0.2.55's
behavior. It comes from
[#1402](https://github.com/magpie-community/plugins/issues/1402) and
jjaychen1e's probes on a real account, who then ran 0.2.56's test switch on
a Cursor Enterprise account, directly and through magpie's gateway: no
checkpoint left unkept, the system prompt byte for byte across turns, and
95-99.7% of a turn after tool calls read from Cursor's prompt cache. When
on, the checkpoint Cursor sends
at the end of a finished turn is kept, and the conversation's next user
turn goes on from it: the checkpoint's bytes as Cursor sent them, then the
new message as the next root prompt message and the next turn, with a
ResumeAction (never a UserMessageAction, which loses the caller's system
prompt). Cursor's own tool-call ids and signed thinking of the earlier
turns stay as they were, so its prompt cache keeps their tool results.

A checkpoint is kept only when the turn finished cleanly: no pending call,
one more turn than before, every blob it names here, the user's words and
the answer as they were sent and given. It is used within 30 minutes, by
the same account, tools, request fields, model and parameters, and only
when the request is that history, that answer, and one new user message of
text. Anything else (an edited or compacted history, an image, a changed
system prompt or tools) goes from history as before.

Since 0.2.60 a checkpoint is lent, not used up, and a conversation keeps up
to 8 of them (#1735, jjaychen1e). Each is found by the exact history it
ends, so going back to an earlier turn (Rewind) or sending another reply
to one (Fork) goes on from that turn's checkpoint too, and two forks of one
turn each go on from it, at once as well. Another conversation (another
session or `prompt_cache_key`) of the same account goes on from a turn
only when that turn's history has the Run's own tool calls in it, whose ids
are random; a history of text alone, which another user of a shared
gateway could send word for word, is used by its own conversation only. A
blob kept turns share is kept once. If Cursor fails a Run started from a
checkpoint before any output, the same request goes again from history and
that checkpoint is let go; an account's own refusal keeps it. At most 8 per
conversation, 32 per account, 64 per process and 128 MiB are kept, the
least recently used let go first.

`X-Magpie-Cursor-Continuity` ends with `checkpoint-resume=off` or
`checkpoint-resume=on`. With it on, `bootstrap=checkpoint` is a turn that
went on from a checkpoint, and `checkpoint=<why>` says why one didn't:
`none`, `history`, `changed`, `model`, `expired`, `taken`, `refused`, or
`unkept-<why>` when the turn before wasn't kept (`unkept-blob`: Cursor
didn't send every blob its checkpoint names).

### Estimate tool steps (#1615)

**Estimate tool steps** under **Plugin options** is off by default. On, a
tool step Cursor hasn't counted yet (`magpie_native.accounting=pending`, or a
stateless step owed to a later one) reports the plugin's estimate of its
prompt as `prompt_tokens` instead of 0, so a client that compacts by prompt
size (OpenCode) sees how full its context is. The step also carries
`usage.magpie_estimated`, and magpie (v0.1.5137 or later) records none of
it: Cursor's real count still comes later, as `magpie_deferred`. Off, the
step's usage is byte for byte as before.

The plain estimate (characters / 4) comes in about a third under Cursor's
count, which also has Cursor's own prompt in it. So once a step of the
conversation was counted, the estimate is scaled by that step's count over
its estimate (plugins#1615): in infinitr0us's table, 115,340 became 186,747
against Cursor's 189,987. The factor is the last counted step's, per account
and conversation, held to 0.5 to 4, learnt only from a step of 1,000 tokens
or more and only from Cursor's own count of that step (never a guess or a
turn's share), and kept for the 256 conversations counted last.

OpenCode's compaction makes the next request a new conversation to the
plugin: its first user message becomes a `<conversation-checkpoint>`, and
the conversation id hashes that message with the session. So a conversation
not counted yet takes its session's last factor (the same account and
`x-magpie-cursor-session` or `prompt_cache_key`), then the last factor of
the same account and model (plugins#1615). Each is kept for the 256 sessions
and models counted last. A request that names no conversation, or with none
of the three counted, gets the plain estimate.
Only the estimate this switch reports is scaled; a guess magpie records is
not. Loaded straight into OpenCode,
without magpie, there are no plugin options, so it stays off.

### Full model catalog (optional)

**Full model catalog** under **Plugin options** is off by default. Turn it
on (or set `"pluginOptions": {"cursor": {"full_model_catalog": true}}` in
magpie's `settings.json`) to add models from Cursor's full catalog that the
account's usual list leaves out.

When off, the full catalog only fills Anthropic models that have a variant
in the account's usable list, as before. When on, models from every vendor
are added when Cursor's full catalog gives at least one variant an id the
plugin can send. Hidden, chat-only, Tab-only, non-agent and malformed
entries stay out. If the usable list has some variants of a model, only
those variants are offered; otherwise the catalog's named variants are
offered.

The switch only fills the model list: listing a model does not grant
access. Availability is not guaranteed, and a request for an unavailable
model can fail. Leave it off unless the account's usual list is missing
models you expect it to have. Loaded straight into OpenCode, there are no
plugin options, so it stays off.

## Not included

- Web search and web fetch on OpenCode or older magpie without `chatSearches`:
  Cursor's own web search and fetch are refused like its other tools. On
  magpie v0.1.5888+, they follow each request's web search request.
- Switching between several accounts. OpenCode keeps one sign-in per
  provider.
- The Responses and Messages APIs: only chat completions are answered.
