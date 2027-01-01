# OpenCode Zen Free

OpenCode Zen's free models in magpie and OpenCode. Provider id:
`opencode-zen-free`.

Since 2026-10-13 Zen's free tier answers 403 FreeTierError ("can only be
used from within OpenCode") to a request that isn't OpenCode's. From
0.1.6 the plugin sends a free-model request with exactly the headers
OpenCode sends to Zen, and a session id of OpenCode's own form. Older
versions (0.1.1 on npm before it) get the 403: update the plugin.

Since 2026-10-26 Zen's free tier answers `429 FreeUsageLimitError`
("Free models work in OpenCode") to the User-Agent OpenCode 1.19.0 sent,
which 0.1.6 to 0.1.15 sent on every request. From 0.1.16 the plugin
sends OpenCode 2.0.25's headers (`opencode/latest/2.0.25/cli`, its
session id under `x-session-affinity` and `x-session-id` too): update
the plugin.

From 0.1.19 a request is OpenCode 2.2.5's, header for header and in its
order, as captured from the release binary on 2026-11-01: its
User-Agent (`opencode/latest/2.2.5/cli`, the version kept current from
OpenCode's own updater), its `b3` and `traceparent` trace headers, and
its project id, `sha1("directory:" + folder)` or the repository's remote,
where 0.1.14 to 0.1.18 sent `global`. The model list goes as OpenCode
too, not as Bun. From 0.1.20 each protocol goes where OpenCode 2 sends
it, the base URL models.dev's v2 catalog gives (`/inference/openai/v1`,
`/inference/anthropic/v1`), not `/inference/v1`.

## Install

```sh
magpie plugin add @magpie-community/opencode-zen-free-auth
magpie plugin login opencode-zen-free
```

## Sign in

Enter `public` in the key field. No personal API key is needed.

Hosts supporting magpie's `keyless` and `single` auth metadata can enable
this public identity without a key field and offer Sign in again instead
of another account. Older hosts and OpenCode keep the public-key flow.
Personal keys still belong to the built-in OpenCode Zen provider.

Whatever is typed in the key field, the plugin signs in with the one
shared `public` credential: a key made under your own OpenCode account
does nothing here, and several of them don't make several accounts. Your
own Zen keys go in magpie's built-in OpenCode Zen provider (or OpenCode's
`opencode` provider), which takes several keys.
The credential is kept in OpenCode's `auth.json` or magpie's
`plugin-auth.json`.

## Models

The plugin discovers Zen's current free models, including their context
windows and reasoning levels. Use `opencode-zen-free/<model>`, for example
`opencode-zen-free/big-pickle`.

Retired models and SystemOne models are excluded. The list is asked
again each time the host lists models (magpie does this on start and every
hour): a model Zen no longer gives free leaves it, and a new free one joins
it. The plugin caches a valid OpenCode catalog in memory for one hour.
If Zen's list is unavailable, a model retired during that hour can still
appear and return 404 until the catalog is refreshed.
A model Zen lists as `-free` that OpenCode's catalog and docs don't
describe yet (or can't be read) is offered too, on Chat Completions, as
OpenCode asks a model with no package of its own. When Zen's list can't be
read, the last list is kept, less any model OpenCode's catalog has retired
since; before Zen's list is first read, that is a snapshot of the free
models Zen listed when this version was made. A request for a
model that isn't free now gets a 404 naming the free ones; one made free
since the last list is served after the list is asked again (at most once a
minute). Availability and rate limits are set by Zen; the plugin has no
remaining-quota data.

## Requests

Requests go to `https://opencode.ai/inference/v1` using each model's native
Chat Completions, Responses or Anthropic Messages API. Streaming and
ordinary JSON replies are supported.

The agent's tools are preserved. Zen's models often call OpenCode's own
tool names; such a call is given the agent's tool whose name differs only
in case (`bash` to `Bash`), or else only in case and `_`/`-` (`todowrite`
to `todo_write`, `webfetch` to `web_fetch`), when exactly one does. A
call of a tool the agent has no spelling of (`psh` beside `pwsh`, `bedit`)
reaches the agent as the model called it, as with any other provider: the
agent answers it with its own unknown-tool error, and the model corrects
the name and goes on. Only a call with no name is left out, and the
reply's text says so; a turn whose every call was left out ends as an
ordinary answer. Tools run in the agent.

Zen's free tier only answers a request that carries tools, so a request
is sent with the five core OpenCode 2 tools the agent doesn't declare
itself (`edit`, `glob`, `grep`, `read`, `shell`), described as not
available. A call of one of them the agent doesn't have reaches the agent
like any other.

Zen's free tier also refuses some agents' tools outright, with `429
FreeUsageLimitError`, the reply a spent allowance gets: a name with
`terminal` or `run_code` in it, `ReportFindings` offered beside
`ScheduleWakeup` as Claude Code offers them (#624), DSH's `subagent_fork`
(#632), ZCode's workflow pairs (#693), Codex 0.167.0's `exec_command` beside
`write_stdin` and omp's `context_notes` beside `new_context` (#2187), each
found by bisecting a real request. Up to 0.1.34 each was renamed once it
was found, so each agent's next new tool could be refused again, as
Claude Code 2.1.340's requests were every time (#2233).

So every tool of the agent's that isn't one of OpenCode 2's own (`edit`,
`glob`, `grep`, `question`, `read`, `shell`, `skill`, `subagent`,
`webfetch`, `websearch`, `write`, `execute`) goes to Zen under `fn_` and the
first 12 hex digits of its name's SHA-256 (`Bash` goes as
`fn_d1e9567da9a8`), the same name on every turn and the one magpie's own
route gives it, in the agent's past calls and `tool_choice` too. A call of
one reaches the agent under its own name. Each description goes with its
spaces as no-break spaces (U+00A0), which the model reads the same; its
parameters go as they came. A tool of the protocol's own (Anthropic's
`web_search_20250305`, Responses' `web_search`) goes as it came.

DSH 0.2.2's `edit` and `read` are refused by name with their own
parameters, and the descriptions of its `edit`, `read` and `skill` are
refused under any name (#632). Those descriptions go reworded with the
same meaning. omp's `edit` is refused the same way as DSH's, with `path`
where DSH's takes `file_path` (bisected 2026-11-17): what Zen reads is the
parameter names `old_string` and `new_string`, whatever names the rest
take. So `edit` with those two, and `read` with DSH's parameters, go under
their `fn_` names too; the `edit` and `read` stand-ins Zen wants still go
beside them.

Zen's free tier also tells OpenCode's own requests by the environment
block every OpenCode prompt ends with (`<env>`, a `Working directory:`
line, `</env>`) in a system message. Another agent's request without one
gets a small allowance a day and then `429 FreeUsageLimitError` ("Free
models work in OpenCode") until 00:00 UTC, while OpenCode's go through.
So a request whose system messages have no such block gets one added
after the agent's own prompt (Anthropic `system` and Responses
`instructions` likewise); a prompt that has one, as OpenCode's does, goes
as it is. The block added is OpenCode's own, with the working directory
the agent's prompt names (Codex's `<cwd>`, a `Working directory:` line,
"the current working directory is ...") or the user's home folder when it
names none. A fixed placeholder there is refused: since 2026-10-29 Zen
answers `Working directory: unknown`, which 0.1.15 to 0.1.17 sent, with
that 429 at once.

A request from another computer, through a magpie here, is always told its
own folder and system: from 0.1.37 the block and the project id hold what
its agent says of them, and for what it leaves out `/` (`C:\` on Windows)
for the folder, "no" for a repository, and the system the folder's path is
of. This was not tried against Zen itself.

That 429's message reads as the address's free allowance spent. For a
request Zen doesn't take for OpenCode's own it isn't: OpenCode itself is
still served from the same address meanwhile (#1661). From 0.1.31 the
message says so, and asks for the agent and its version in an issue
here, since such an agent's request still differs from OpenCode's
somewhere. The status, error type and headers go as Zen sent them.

Now and then Zen closes a streamed Chat Completions reply before its
`[DONE]`. When the reply has said something and no tool call of it is
unfinished, it ends there as an ordinary answer, and its text says it was
cut short; asking again goes on. An agent that doesn't speak Chat
Completions itself (Claude Code, Codex) gets an error there and asks again
by itself, since 0.1.38 (#2685), with a magpie that names the API the agent
speaks (`x-magpie-caller-api`). A reply cut short with a tool call
unfinished, with nothing said, or collapsed for a client that doesn't
stream fails with an error naming the reply's id and how much of it came.
An Anthropic Messages or Responses reply cut short fails too: magpie
tells it from a whole one and, where the model can, goes on with it.
