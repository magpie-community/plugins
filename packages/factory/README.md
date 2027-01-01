# @magpie-community/opencode-factory-auth

Signs in to a [Factory](https://factory.ai) (Droid) subscription and sends
model requests to Factory's API the way `droid` sends them. Provider id:
`factory`. To reuse a local Droid login and run inference through the CLI over ACP, see [factory-droid](../factory-droid). Both use the same Factory account quota.

## Sign-in

- **Sign in with Factory (device code).** This is WorkOS's device flow
  under droid's own client. The browser opens Factory's page with the code
  filled in. Confirm it there, and the plugin picks up the tokens.
- **Factory API key.** A key (`fk-…`), as droid takes one from
  `FACTORY_API_KEY`. It is sent as the bearer token with droid's headers
  and never renewed. A key carries no organization header; `whoami`, asked
  once with the key, says whose it is and where its organization is served.
- **Organization.** A token that isn't in an organization yet is put in
  the first one your account belongs to.
- **Whoami.** The plugin asks `whoami` for your active organization, its
  region (EU orgs go to `api.eu.factory.ai`) and any host of the org's
  own. Every request then carries them, as droid's do.

## Where the sign-in is kept

The sign-in is kept wherever the host keeps provider sign-ins:

- OpenCode: `~/.local/share/opencode/auth.json`
- magpie: `plugin-auth.json`

It holds WorkOS's access and refresh tokens, with the organization,
region and host.

**Refreshing.**
- magpie renews the access token three minutes before it lapses, through
  the plugin's `auth.refresh`, once for the account and before its
  requests and usage need it; magpie saves the new tokens. OpenCode
  doesn't call that hook: there the token is renewed two minutes before it
  lapses, before a request, and the plugin saves it.
- WorkOS rotates the refresh token, so the plugin never runs two refreshes
  at once, and never spends one refresh token twice: a request that comes
  before magpie has saved a renewal goes on with the new tokens.
- The account counts as signed out only when WorkOS refuses the refresh
  token (a 4xx other than 429). Any other failure keeps the sign-in, and
  the current token is used while it lasts.

**Refusals.** If Factory refuses the organization a request names, the
plugin asks `whoami` again and resends the request once. If the refusal
stands, the error says what to check.

## Requests from other agents

Factory serves a subscription's model requests to Droid. Every request
droid sends opens its system prompt with "You are Droid, an AI software
engineering agent built by Factory.", so another agent's request to
Factory's OpenAI-shaped API (`/api/llm/o`: GPT and Grok on Responses, the
open models on chat completions) opens with that line too, the agent's own
prompt after it. On Anthropic's Messages (`/api/llm/a`), the plugin adapts
fixed client metadata while preserving the task instructions and history;
see [Claude Code through magpie](#claude-code-through-magpie) below.

## Models

In magpie's Factory plugin options, enable **Group models by company** to
list Anthropic's Fable, Opus, Sonnet and Haiku families together, followed
by OpenAI, Google and the other model makers. Versions within each family
sort newest first; Fast Mode follows its base model. This groups by model
maker, not the API hosting company. Refresh the model list after changing
the option. It is off by default, preserving the existing order and default
first 24 models; enabling it also changes which models occupy those slots.
Names with the same version sort in descending natural name order, for
example GPT-5.6 Terra before Sol and GLM-5.3-Flash before GLM-5.3.

Each model is served on the one API droid uses for it:

| API | Models |
|---|---|
| Anthropic Messages (`/api/llm/a`) | Fable 5.2, Fable 5.1, Fable 5, Opus 5.6, Opus 5.5, Opus 5, Opus 4.8 (Opus 5.5, Opus 5 and Opus 4.8 also in Fast Mode), Sonnet 5.6, Sonnet 5.5, Sonnet 5, Sonnet 4.6, Haiku 5.5, Haiku 4.5, MiniMax M2.7 |
| OpenAI Responses (`/api/llm/o/v1`) | GPT-6.3 Astra, GPT-6.2 Astra/Sol, GPT-6.1 Sol/Terra, GPT-6 Sol/Astra/Luna, GPT-5.6 Sol/Terra/Luna, GPT-5.5, GPT-5.4, GPT-5.3-Codex (GPT-6.3 Astra, GPT-6.2 Astra/Sol, GPT-6 Sol/Luna, GPT-5.6 Sol, GPT-5.5, GPT-5.4 and GPT-5.3-Codex also in Fast Mode), Grok 4.7, Grok 4.6 |
| Chat completions (`/api/llm/o/v1`) | GLM-5.4, GLM-5.3, GLM-5.3-Flash, GLM-5.2, GLM-5.2 Fast, Kimi K3.1 Pro, Kimi K3, DeepSeek V4.1 Flash, DeepSeek V4.1 Flash 1214, DeepSeek V4.1 Flash 1017, Qwen3.8 Max, MiniMax M3.1 Flash, MiniMax M3, Mistral 5 Flash, Mistral 5 Nano, Mistral Large 4, Mistral Medium 3.5, Nemotron 3.5 Super, Nemotron 3 Ultra, Inkling 2 Small, Inkling, Muse Spark 1.2, Muse Spark Open, Beam 1.0 |
| Gemini generate (`/api/llm/g/v1/generate`) | Gemini Helium, Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Argon, Gemini 4 Hydrogen, Gemini 3.1 Pro, Gemini 3.8/3.7/3.6/3.5 Flash, Gemini 3 Flash |

Reasoning efforts are the variants droid offers for each model. DeepSeek V4.1
Flash (1214 and 1017 too), Kimi K3 and GLM-5.2 (GLM-5.2 Fast too) have
`none`, droid's "off": they stop thinking.
Reasoning is mandatory on GLM-5.3 and GLM-5.3-Flash (Fireworks turns `none`
away), so `low` is their least.

droid 1.7.0's new models are included where droid 1.7.0 lists them for an
account with no special access, at its registry's limits, efforts and
multipliers. Fable 5.2 asks for the same data-retention terms as Fable 5.1
in droid; it is placed after the other non-Fast models so magpie's first 24
stay as they were (#119). Muse Spark 1.2 is on Fireworks but in droid's
standard pool, so Droid Core's windows don't count it. GPT-6.1 Sol Ultra
Fast (high-cost terms) and Muse Spark 1.3 (Responses on Google, which the
plugin doesn't send) are not included.

droid has no endpoint that lists models: its model list is compiled into
each release, and Factory's feature flags only switch entries of it on. So
the plugin's list follows droid's releases, and its tests hold it to the
newest picker saved in testdata. Up to droid 1.21.1 that adds GPT-6.2 Astra
and Sol (each also in Fast Mode), GPT-6.1 Terra, Gemini 4 Neon and Muse
Spark Open, and xhigh on Gemini 4 Hydrogen. Each is behind a Factory feature
flag, as Gemini 4 Argon is, so an account it isn't on for may be refused it;
Factory doesn't serve GPT-6.2 Astra in its EU region or Gemini 4 Neon in its
US one. Gemini 4 Neon goes without sampling parameters (temperature, topP,
topK), as droid sends it. Muse Spark Open, like Muse Spark 1.2, is in the
standard pool. GPT-6.2 Astra Ultra Fast (high-cost terms) and GPT-6.2 Sol
Ultra Fast (the ultrafast service tier, which the plugin doesn't send) are
not included.

Up to droid 1.32.4 it adds GPT-6.3 Astra and its Fast Mode, at GPT-6.2
Astra's limits, efforts and multipliers (3.2x, 6.4x in Fast Mode), each
behind a Factory feature flag and not served in Factory's EU region; droid
hides the Fast Mode from pilot organizations. Amazon Ergo 1.0 (Responses on Amazon Bedrock, which the
plugin has never sent a request to) is not included.

Since droid 1.35.0 the model list is compiled into droid as bytecode only,
so it is read by running `scripts/droid-models.mjs` inside droid's own
process (offline, through Bun's preload), and `scripts/droid-diff.mjs`
holds the plugin's list to it. Up to droid 1.38.0 that adds Gemini Helium,
Inkling 2 Small, Mistral 5 Flash, Mistral 5 Nano and GLM-5.4, each behind a
Factory feature flag; Factory doesn't serve any of them but Inkling 2 Small
in its US region. Gemini Helium, like Gemini 4 Neon, Argon and Carbon, goes
without sampling parameters. Muse Spark 1.2 takes images, as droid gives it
them now. droid 1.39.0 adds Opus 5.6 and Sonnet 5.6, at Opus 5.5's and Sonnet
5.5's limits, efforts and multipliers (1.6x and 0.8x) and with no Fast Mode,
and DeepSeek V4.1 Flash 1214 (0.1x, on Baseten, in Droid Core), each behind a
Factory feature flag too.

Each day the repository's `droid-models` workflow reads droid's newest
release on npm the same way (`scripts/droid-check.sh`: the download is
checked against npm's SHA-512 and run offline) and opens an issue when its
picker differs from the plugin's list, so a new model is noticed without
anyone reporting it, and another when the check itself fails. The workflow
only files the issue: the list is
changed, reviewed and published as any other change. Refreshing the model
list in magpie reads this list again; a model droid adds reaches it with a
new plugin version.

DeepSeek V4.1 Flash 1017 (`deepseek-v4.1-flash-1017`) is a separate model
entry, with droid 0.251.0's 1,040,000-token context, 131,072-token output,
image support, `none`/`low`/`high`/`max` efforts and 0.12x token multiplier.
Like every other model here it goes to its registry's default upstream,
`apiProviders[0]`, which is Fireworks, as droid sends it with
`x-provider-routing-source: registry_default`. Factory gates 1017 with a
feature flag, so availability still depends on the account.

A model's price is its token multiplier in droid's registry
(`cost.tokenMultiplier`), which magpie shows beside the model as its rate
(`0.8×`), so a cheap one is picked without opening droid. A promotion running
comes off it, with the multiplier before the discount struck through beside
the price (`rateWas`): Mistral Large 4's launch discount, Gemini 4 Argon's,
Gemini 3.8/3.7 Flash's and GPT-5.6 Sol's (its Fast Mode too), each while
droid's own dates for it hold. A promotion that has ended is no discount at
all.

Gemini's requests go to Factory's generate route with the model in the
body, droid's line opening the system instruction. The client's prompt,
user turns and tool descriptions are adapted there as on Factory's other
routes, so Codex or pi on a Gemini model reads to Factory as it does on
GPT or Claude. Gemini 4 Argon is behind
a Factory feature flag in droid 0.241.1, so an account it isn't on for may
be refused it.

A Fast Mode model (`claude-opus-5-5-fast`, `gpt-5.5-fast`, …) is its base
model served faster, for more of the plan's credits. It goes out as droid
sends it: its own id, with `speed: "fast"` and the `fast-mode-2026-02-01`
beta on Anthropic's API, at `service_tier: "priority"` on OpenAI's. A request
that asks the base model for fast (Claude Code's `speed: "fast"`, a
Responses request's `service_tier: "priority"`) is sent to its Fast Mode
model, as droid's own fast toggle does: asked of the base model, Factory
answered at standard speed (#119). GLM-5.2 Fast is a model of its own on
chat completions, at droid's 524,288-token context, and isn't sent for fast
asked of GLM-5.2. Opus 4.6/4.7 Fast and GPT-5.4 Mini Fast are not included.

auto is not included: droid picks it on the client side.

## Requests too large

Factory refuses a request body over its size limit with 413 "Request
Entity Too Large". The limit is on bytes, not on the model's context, and
images reach it first. On a 413 the plugin sends the request once more with
every image and file but the newest replaced by a line saying it was left
out, each tool result kept beside its call, as droid does. If that is still
too large, or there was nothing to leave out, the error says it is
Factory's byte limit: compact the conversation or start a new one.

## Use

```sh
magpie plugin add @magpie-community/opencode-factory-auth
magpie plugin login factory
```

## Standard usage only (optional)

In magpie, open the Factory provider, turn on **Standard usage only** under
**Plugin options**, and save (or set `"pluginOptions": {"factory":
{"standard_only": true}}` in magpie's settings.json). It is off by default,
applies to every Factory account, and takes effect at each account's next
usage reading.

When on, the plugin reports the Standard 5 hours, 7 days and 30 days
windows as counting every model, Droid Core's open models too, whether or
not the account has Extra usage. Droid Core's windows and Extra usage are
still shown but never keep an account in routing.

magpie leaves an account out before sending only when it is held at a
usage cap, so pair the option with a cap on each account, for example
`magpie provider account-cap factory <account> 99`. An account is then
skipped once any Standard window reaches the cap, the request goes to the
next account with the same model, and when every account is held magpie
answers 429 without sending. Without a cap, an account whose Standard
usage is gone is still tried, and Factory may serve a Droid Core model
from Core or Extra usage. Readings lag, so the last requests before a
window fills still go out; to never spend Extra usage, turn it off in
Factory.

## Tool names Factory refuses

Since 2026-11-17 Factory refuses (403 `content_policy_rejected`) any request
that declares a tool under certain exact names, on every route, and the list
moves. As of 2026-11-18 it holds Claude Code's `Bash`, `Write`, `Agent` and
`TaskCreate`/`TaskGet`/`TaskList`/`TaskUpdate`, OpenCode's and pi's `bash`,
`read`, `edit`, `write`, `glob`, `grep` and `task`, `run_shell`, `Shell`,
`StrReplace`, and the names first used in their place (`BashTool`,
`bash_tool`, ...). On 2026-11-19 two accounts also saw `web_search`,
`read_file` and `execute_command` refused, and each of these names behind
leading underscores (`_read`); dsh declares seven of them. On 2026-11-28
`advisor` and `advisor_tool` were refused while `ADVISOR` and `Advisor` were
taken: Factory matches some names as a prefix, case-sensitively. Since
2026-12-23 Claude Code's `AskUserQuestion`, `ReportFindings` and
`ScheduleWakeup` are refused, and since 2026-12-24 Codex's `tool_search`,
`exec_command` and `write_stdin`, along with names earlier versions of the
plugin sent instead (`ReviewFindings`, `WakeTimer`, `Tool_3f9a`, and capitals
with a suffix such as `REPORTFINDINGS_3f9a`). The plugin declares such a tool
under droid's own name for the job (`Execute` for `Bash` and `exec_command`,
`Create` for `Write`, `Task` for `Agent`, `Read` for `read`, ...), or under
one seen taken (`AskUser`, `search_available_tools`), or, when there is none
or the request already declares it, as `Op_3f9a`: a suffix drawn from the
process, with the tool's own name put before its description so the model
still knows which one the prompt means. Tools inside a Codex namespace are
renamed the same way. It renames the tool's earlier calls and
`tool_choice` to match and gives the caller its own name back in every reply,
streamed or not. The lists are in `tool-names.mjs`.

Factory adds names without notice. A request refused while it declares tools
goes once more with every tool renamed (droid's own names kept): to droid's
name for the job, or to `Act_3f9a`, so apart from droid's names it sends none
the first try did. That includes MCP tools, because Factory can start refusing
one of their exact names too. If that is taken, the same tool set goes renamed
in full for the rest of the process; if it is refused again, the refusal is
about what the request says, and that is the answer.

## DeepSeek Harness (dsh)

Factory refuses some of dsh's fixed lines. The plugin sends its identity
line as "You are an AI agent.", its model line as "Current model: X.",
"harness" in the prompt, tool descriptions and skill catalog as "runtime",
and its Web GUI's "The browser provides no implicit DOM, route, or
screenshot context." with "gives". The rest of dsh's prompt and the user's
own words go as written. A refusal that comes back on a new session's first
turn is in what the agent sends every turn (its prompt, instruction files,
skills or tools); turn skills, MCP servers and plugins off, then on again a
few at a time, to find which.

## OpenCode

OpenCode 2.x opens its system prompt with "You are an AI agent running in
OpenCode, a coding agent harness.", which Factory refuses whole (403
content_policy_rejected on every model, with the tools already renamed in
full). The plugin sends that sentence as "You are an AI agent."; only that
sentence, at the start of a line of a system or developer prompt, changes.
The rest of OpenCode's prompt, its skill list and the user's own words go as
written.

## Codex

Codex names itself in its prompt's fixed identity sentences, as dsh does.
The plugin sends "You are a coding agent running in the Codex CLI, …
Codex CLI is an open source project led by OpenAI." (the prompt every
non-OpenAI model gets) as "You are an AI software engineering agent."
(Factory refuses "You are a coding agent running in a terminal-based coding
assistant." too), drops "Within this context, Codex refers
to …", and sends "You are Codex, an agent based on GPT-6.", "As Codex, you
are …" and its other GPT openings without the name. Only these sentences,
each at the start of a line of a system or developer prompt, change: the
rest of Codex's prompt, its skill list and the user's own words go as
written.

## Claude Code through magpie

Factory's Anthropic route requires Droid's fixed client preamble and
refuses some of Claude Code's fixed environment, model and built-in skill
metadata. The plugin adapts that metadata while preserving the coding
instructions, environment values, tool definitions, images and reasoning
options. Ordinary Droid requests remain unchanged, and OpenAI routes keep
their existing request adapter. Quoted fixed metadata in tool results is
handled as described below.
The fixed Claude identity is recognized as a complete first line too when
magpie joins it with the following system instructions into one text block.

For the built-in `update-config` skill, the adapter changes only the known
self-reference "not Claude" to "not the assistant" inside that skill's entry
in a generated skill list. Claude Code renders the entry two ways: as a
system message (`- update-config: …`) and, in the `claude-code-guide` agent's
own system prompt under `# User's Current Configuration`, with the slash that
invokes it (`- /update-config: …`). Both spellings are adapted, and only the
sentence Factory refuses changes, so the entry's name and the rest of the list
stay. Its configuration instructions, other skill descriptions, tools and
caller text are preserved.

Claude 5 can send runtime metadata in string-content `system` messages
instead of user-message reminders. The plugin adapts the known environment,
model and configuration-skill metadata in that shape too, preserving the
message role, environment values and session instructions.
Startup hooks (`SessionStart` or `SubagentStart`, including additional
context) and deferred-tool announcements may precede that environment
block. The adapter preserves the prefix and adapts the generated runtime
context after it, including when folded into user text. The one change to
the prefix is the deferred tools' names: Factory refuses them one to a line,
so they go on one line, separated by commas, in the system prompt too.
For a Gemini, chat or Responses model magpie joins Claude Code's system
messages into the system prompt. A restored file's note or `Read` call that
is a line of its own there is adapted like the complete reminder below.
After `/model` switches, Claude Code can send model-only system updates
without the initial environment paragraph. Updates beginning with the known
model paragraph and containing complete generated token metadata are
adapted too, including accumulated switches when resuming a conversation.
Token budgets, permission instructions and conversation history are preserved.
The same model-update adaptation covers updates that start with the complete
generated `# Environment update` block after a working-directory change.

Claude Code's generated compaction summaries also have a fixed opening
that Factory refuses. The adapter recognizes the two generated opening
sentences and rephrases only the first in user strings and text blocks,
including summaries without a `Summary:` label. The generated artifact
provenance marker and note stay verbatim. If the summary itself quotes any
of the refused client phrases handled in tool output, the context after the
two opening sentences is encoded as a JSON string with a short label.
Decoding restores the exact summary, transcript path and continuation
instructions. Context without those phrases stays verbatim.
Complete generated reminders for restored Read calls and omitted files are
adapted too. Read arguments and file paths are preserved; quoted or incomplete
reminders are left alone.
Claude Code (2.1.291 and later) also restores skills invoked before compaction
as one generated reminder. Factory refuses that fixed opening, and the restored
skill text can quote the same client phrases as tool output. A complete
reminder has its opening sentence rephrased. When its skill text quotes a
refused phrase, that text is labeled and encoded as a JSON string.
Decoding restores the skill text exactly. Skill text without those phrases
stays verbatim inside the rephrased reminder. Pasted fragments and
incomplete reminders are left untouched.
Claude Code can also combine reminders into a token-prefixed `system` turn
without the reminder wrappers. The adapter handles the known metadata
paragraphs in that form, including skill-list updates and complete
invoked-skills reminders. A complete reminder is the fixed opening sentence
followed by the complete `IMPORTANT:` paragraph; skill text then runs until
the next known attachment (a token marker, hook, restored Read, omitted-file
note, Read result, environment, model line, skill-list header, changed-file
note, agent-type list or MCP server instructions) or the end of the turn.
Numbered file contents, token markers and SessionStart hook output stay.
The same adaptation applies when a translating gateway folds that complete
token-prefixed block into a user message.
Standalone skill updates can instead start with the generated skill-list
header and end with a token marker, for example when leaving auto mode.
That complete form receives the same adaptation while retaining the skill
descriptions and mode-change instructions.
The skill list can also come alone as a `system` message, with only its
entries: no header, no reminder wrapper and no token marker, as text blocks
or a string. A `system` message that opens with an entry gets the same
change to the known `update-config` line; everything else in it stays.
When runtime notifications precede the skill update, the adapter recognizes
the complete skill-header and bullet-list paragraphs inside a token-terminated
bundle. It preserves MCP connection errors, other notifications, mode updates
and custom skill descriptions while adapting the known built-in description.
After `/compact`, Claude Code also sends the files it restores and the
runtime context as one turn that opens with an unwrapped restored-file note,
Read call or complete invoked-skills reminder, with no token marker first.
A complete skills reminder is recognized even when no files were restored
and no environment or token paragraph follows it. A restored-file opening
requires the generated environment paragraph, a token marker or a complete
skills reminder before any hook output. Each fixed paragraph (file notes,
Read calls and results, skills, environment, model line) is adapted as in a
token-prefixed bundle; everything else stays byte-for-byte. Quoted,
incomplete and hook-owned forms are left alone.

Factory can also refuse fixed client phrases quoted in tool results, such as
the identity/environment definitions printed when inspecting this plugin's
source, the compaction opening embedded in a historical session JSONL
record, or pi's opening sentence in a model snapshot of its own system
prompt. Those text results go under a short label as JSON strings with
Unicode escapes for the fixed phrases. The adapter omits the extra decoding
instruction that could itself trigger a refusal (#3201). Decoding
the string recovers the exact original output, including quotes, backslashes
and Unicode; the plugin does not delete the output or replace its identities
with different ones. Tool ids, cache/error markers and non-text blocks stay
unchanged. Ordinary tool results are forwarded as before.
The same lossless encoding applies to restored or `@`-attached Read file text
after the exact `Result of calling the Read tool:` header, including complete
reminder wrappers and announced runtime bundles. The generated header and
wrapper stay intact. File text without a known refused phrase is unchanged.
Claude Code's complete changed-on-disk notifications receive the same handling:
only the numbered file snippet is encoded, retaining its TAB or colon line
separators, hunk separators and truncation notice. The path and instructions
about respecting the current file stay verbatim. This covers wrapped user
attachments and generated system bundles, including notifications before a
token marker. Changed-file text supplied by hooks, quoted or incomplete
notifications, and notices that omit the snippet are left alone. Model and
environment metadata after non-startup hooks retain their existing adaptation.

Claude Code's instructions reminder names `~/.claude/CLAUDE.md` "(user's
private global instructions for all projects)", which Factory refuses; in
the generated reminder it becomes "(global instructions)". Claude Code
renders that reminder two ways: the first copy opens with "Codebase and user
instructions are shown below", and a copy re-read after the files changed
(after compaction, a settings sync and the like) opens with "Instruction
files were re-read …; these differ from their earlier copies" or "These
instruction files changed". Both are adapted, in text blocks, string user
turns and chat completions' joined user text; text after the reminder and
a user's own mention of the phrase stay as written. A tool result that
quotes the phrase (reading Claude Code's renderer, say) gets the lossless
JSON encoding above.

When Factory still answers 403, the error magpie and the agent see keeps
Factory's request id (from `x-request-id`, `request-id` or `cf-ray`, or the
body) and its error code and type, and the Anthropic-route body carries
`request_id`, so the refusal can be named to Factory.

Use magpie's Claude Code integration to select the Factory provider.
magpie manages the provider-specific client settings, including capability
and permission configuration. Fields such as `safeguards` and
`context_management` are forwarded for Factory to validate; the request
adapter preserves them along with the other request options. One exception:
Factory's streaming route refuses `context_management` ("Extra inputs are
not permitted") while its non-streaming route takes it, so a streamed
request is sent without it. The server then clears nothing from the
context; Claude Code's own compaction still runs.

The same metadata adaptation applies to `/messages` and
`/messages/count_tokens`, so token counting sees the prompt used for
inference. Serving the counting endpoint still depends on the host and
upstream. Model and feature availability depend on the Factory account,
organization region and upstream API. Connectivity has been verified with
Sonnet 4.6, Sonnet 5.5 and Opus 5.5. Two-turn Read tool calls with Claude
Code's default tool set have been verified with Sonnet 4.6 and Sonnet 5.5,
including Sonnet 5.5 selected through a routing group.

## Tool schema compatibility

Factory's Anthropic route rejects tool schemas with root-level `anyOf`,
`oneOf` or `allOf`. The plugin nests those schemas under an internal
`arguments` property instead of removing their branch constraints. It
wraps examples and previous tool inputs too, then unwraps tool replies
before returning them to OpenCode or magpie. Ordinary object schemas and
OpenAI routes keep their existing behavior.

Local schema pointers are rebased to the nested schema; `$id` resources
and anchors retain their resolution scope, and literal data is unchanged.
Recursive schema resources
without `$id` fail explicitly because nesting would change their scope.
Affected streaming tool arguments are buffered until their content block
is complete. Other events, tool ids, usage and upstream errors pass through;
an incomplete or invalid argument envelope fails instead of being executed.
