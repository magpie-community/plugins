# Changelog

## 0.1.42

- Go's requests (`/v1/generate`, System One and web search) say they come
  from command-code 1.100.3, the CLI npm has now, instead of 1.96.1.
  Command Code turned away CLIs older than 1.96.0 about a week after that
  release (`403 upgrade_required`), and eleven versions have shipped since
  1.96.1. The plain CLI's headers and request body are the same in 1.100.3,
  so only the number moves.

## 0.1.41

- A Google model's tool schema whose parts name each other several times
  over no longer fills the memory: three fields that each name the next part
  are three of it, then nine, and 2 KB of schema came to gigabytes. What is
  written out of a request's tools has a bound; past it a part goes as its
  type alone. A schema of many loops is no longer read again for each of
  them. Every other schema goes as before.

## 0.1.38

- Codex's compaction works on an open model again (DeepSeek and the
  others): it sends the whole history and no tools, and Command Code
  answered 400 `invalid_request_error`, param `input`, to the custom tool
  calls in it (`exec`, `apply_patch`). In a request that offers no tool
  they now go as function calls, the results with them. OpenAI's models
  and every request with tools go as before. (#2959)

## 0.1.37

- A request from another computer, through a magpie here, is always told
  its own folder and system: on Go's `/v1/generate`, `workingDir`,
  `isGitRepo`, `environment` and `x-project-slug` hold what its agent says
  of them. What it leaves out is `/` (`C:\` on Windows) for the folder, no
  git repository, and the system the folder's path is of. A request from
  this computer goes as before.

## 0.1.36

- The monthly `Credits` window now passes `billing/subscriptions`'s
  `currentPeriodStart` as `startsAt` (alongside `resetsAt` from
  `currentPeriodEnd`), so magpie draws the elapsed-time tick on the
  Credits meter just like the 5-hour and weekly windows. Omitted cleanly
  when `currentPeriodStart` is absent.

## 0.1.34

- A model Command Code serves on chat completions and Responses (68 of
  them, DeepSeek, Kimi, GPT, Gemini and Grok among them) is listed on
  both, chat completions first, as magpie's key-based Command Code
  provider takes `supported_endpoints`. Before, it was listed on chat
  completions alone, so magpie translated every Responses request to it
  (Codex's, DeepSeek Harness's: "Responses → Chat" in the request log).
  A Responses client's request now goes as it was sent, and a chat
  client's stays on chat completions. Go's `/v1/generate` models stay on
  chat completions alone.
- A Responses request gets what a chat completion did: magpie's off
  level (`reasoning.effort` "none" or "off") is "off" for a model that
  turns thinking off and no level for any other, a Google model's tool
  `$ref`s are written out, and patterns that name a surrogate are left
  out.

## 0.1.33

- Every request names its conversation, as Command Code requires from
  2026-12-23 (commandcode.ai/docs/provider#session-id: a GOAT, Pro or Max
  request without one is refused, 400 `session_id_required`). The
  Provider API is sent `CommandCode-Session-Id`, which it wasn't sent
  before, and Go's `/v1/generate` the same id as `x-session-id`, which was
  one id for as long as the plugin ran. The id is a UUID made from the
  hash of the session the agent names (in magpie `x-magpie-session`), else
  the conversation OpenCode or magpie names the request by
  (`chat.headers`), with the account's key: the same on every request of a
  conversation, after a restart too, new for the next, and another on
  another account. A request that names none has its account's id for as
  long as the plugin runs. The wider list of agents' session headers, the
  per-account ids and the check of a caller's own id are codehz's, from
  #2696 (#2694).

## 0.1.31

- Command Code now refuses Go keys sent with a CLI older than 1.96.0
  (403 `upgrade_required`, "This version of Command Code is no longer
  supported. Upgrade to the latest version (1.96.0 or later) to keep using
  the $1 Go plan"). The plugin now speaks as command-code 1.96.1: Go's
  requests go to `POST /v1/generate`, whoami, billing and web search use
  their `/v1` routes too, and every request carries
  `x-command-code-version: 1.96.1` with `x-cli-surface: cli`.

## 0.1.30

- A Google model's tool schema whose `$defs` refs loop through required
  fields (Codex's `request_environment_input`, a JSON value whose object
  branch's `additionalProperties` refers back) is sent with that loop
  broken, the least it can be: a required property becomes optional, an
  array's `minItems` goes, or the looping `additionalProperties` goes.
  Vertex answers such a loop 400 "ref loops are only supported if they
  include optional or nullable property values" for the whole request
  (plugins#2183, viowai). Every other schema goes as it came.

## 0.1.29

- Claude Code's billing line (`x-anthropic-billing-header: …; cch=…;`)
  no longer reaches Command Code (#1782). It opens the system prompt and
  its `cch` changes every turn, so Command Code's prefix cache missed on
  every Claude Code turn. It is left out on Messages, Responses, chat
  completions and Go's `/alpha/generate`; text after it and the cache
  marks stay.

## 0.1.28

- Command Code's own web search is a web search API in magpie (#1836,
  boa-z): **Command Code** in Settings › Models › Web search, signed in as
  one of your Command Code accounts. It is the service the CLI's
  `web_search` runs on, which serves every model, DeepSeek V4.1 Flash
  among them, and it is asked as the CLI asks it: `POST
  /alpha/web-search`, `{query, numResults}` with numResults 1 to 10, and
  the CLI's headers (command-code 1.72.2 and 1.93.6), `x-cmd-zdr: 1`
  under Zero Data Retention. A refusal throws its status and Retry-After,
  so magpie rests that account for search only. magpie adds it to the
  list by itself only while no search API was ever set up.

## 0.1.27

- A client's web search reaches the 12 models Command Code runs it for
  as it was sent, so they search the web themselves (#1836): Claude
  Sonnet 5.5 and Claude Haiku 5.5 on Messages; GPT-6 Luna, GPT-5.6 Sol,
  GPT-5.6 Luna, Grok 4.5, 4.6 and 4.7 and the four Muse Spark models on
  Responses, beside chat completions. They are the models the Provider API
  searched for in M3chD09's run of every model (yetone/magpie#1590), as
  magpie's built-in had them. Each is marked `searchTool` in the list,
  which magpie reads from the release that raises its
  Command Code min to 0.1.27; magpie's own search stays for
  every other model, for chat completions, for a Go account and under Zero
  Data Retention, where Command Code refuses the tool. Settings › Web
  search can still send every search through magpie.

## 0.1.25

- A tool whose schema has a `pattern` naming a UTF-16 surrogate, as REA's
  path guard `^[^\uD800-\uDFFF]*$` does, is sent without that pattern.
  Command Code turned the whole request away for it, with 400 "Invalid
  schema for function "mcp__rea__close_binary": a surrogate-range regex is
  not a valid regex" (Roing, #1604). It applies on the Provider API
  and on Go's `/alpha/generate`, for every model. Every other keyword,
  `$schema`, `allOf`, `anyOf` and `oneOf` among them, and every other
  pattern go as they came, and so does a property named `pattern`
  (Claude Code's Grep). The tool's own server still checks the guard.

## 0.1.24

- A Go, GOAT or Pro account's Credits window tells its count as well as
  its share: the credits used of the month's, in credits (amount, limit,
  unit). magpie adds several accounts' credits up where it puts them
  together, as the Usage page's "All N accounts" strip and a folded
  Routing fold of accounts, "16.40 / 30 credits", instead of a mean of
  their shares (chen2652 on magpie's Discord). Bought and free credits,
  dollars at model cost, are the account's balance, a row of their own
  under the windows, no longer "+ $5.00 extra" after the count.

## 0.1.22

- Reflection's Beam (`reflection/beam:free`) is sent each earlier assistant
  message's reasoning in `reasoning_content`: its own when the history kept
  it, the thinking sent back as `reasoning`, else a period. Beam answered a
  one-turn chat and turned the second turn away with 400 "Missing required
  parameter: 'messages[N].reasoning_content'", a reply another model made
  included (EDwinpzy on magpie's Discord). Another model the Provider API
  turns away the same way is asked once more with it filled, and is sent it
  from then on. Other models' requests go as they came.

## 0.1.20

- The Credits window of a Go, GOAT or Pro account says credits, not
  dollars: "0.20 / 70.00 credits". Command Code counts those plans in
  usage-value units ("on Go, GOAT and Pro, credits are usage-value units",
  docs/resources/usage-limits, read 2026-10-31). GOAT's 70 credits a month
  are the "up to $100" its pricing page now says on a $100 model like Ling
  3.1 Flash, and $70 on GLM-5.2; Pro's 80 are "up to $110". The 5-hour and
  weekly caps billing/credits returns (GOAT's 14 and 35) are in the same
  units, so the month stays 70 and 80, as the official CLI's table has it,
  and the card no longer calls it a dollar pool (plugins #556).
- On those plans, bought and free credits (dollars at model cost) are said
  beside the month ("+ $5.00 extra") and no longer added to a pool of
  another unit. Max, Ultra and Teams Pro, where a credit is a dollar, keep
  the CLI's pool in dollars.
- Provider is pay as you go: its $15 a month carries no credits, so its card
  shows the balance and no longer a "$x / $15.00" month.
