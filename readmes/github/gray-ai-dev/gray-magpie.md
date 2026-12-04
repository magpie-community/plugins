# gray-magpie

Gray as a provider in [Magpie](https://github.com/yetone/magpie), with a routing mode for each conversation. The npm
package is `@gray/magpie`.

Gray routes each request to one of a model's providers, weighing price, speed and reliability. A request can say
what it values: a routing mode (`interactive`, `autonomous`, `standard`, `flex`; the header's `preset` field) and the
shape of its workload, in the `x-gray-routing-params` header (see "Routing parameters" in Gray's API documentation). This plugin lets each coding
agent session say what it values, and tells Gray the session's real workload, read from Gray's own replies:

- Gray's models are listed in each agent's model menu once each, under Gray's ids: `gray/anthropic/claude-sonnet-5`.
- A prompt that starts with a directive, `[gray:flex]` or `[gray:autonomous throughput=2x]`, sets its conversation's
  routing: a mode or any of Gray's routing parameters (below). You type one; an agent writes one as the first line
  of each task it dispatches to a subagent, as an instruction the setup installs tells it. Two sessions on one API key
  can ask for two modes.
- A page of its own in Magpie's window shows each live conversation's routing preferences and its requests on their
  way to Gray and the providers Gray chose, and lets you change the preferences (below).
- From a session's fourth request on, Gray is told the session's average input and output tokens and its cache hit
  ratio, so it compares prices at the shape the session really has. Each subagent's requests are counted apart, its
  own from its fourth request on. Before that, a session starts with what other sessions on the same model and mode
  measured, and a subagent with what subagents on them measured.

It is plain JavaScript with no dependencies and no build step: Magpie loads it from a folder in place, or installs it
from npm.

You need Magpie 0.1.4647 or later, a Gray API key, and Node 22 or later (or Bun) to run the setup script. The plugin
sends Gray's model requests to `https://api.gray.ai` (the `api` option).

## Install

Run the setup script from a copy of the plugin: a clone of this repository, or the package unpacked
(`npm pack @gray/magpie && tar xzf gray-magpie-*.tgz`, which unpacks into `package/`).

```sh
node scripts/setup.mjs install     # asks for your Gray API key; or: cat key-file | node scripts/setup.mjs install
node scripts/setup.mjs install --plugin @gray/magpie   # Magpie installs the plugin from npm, not from this folder
node scripts/setup.mjs uninstall   # takes away what install added
```

`scripts/setup.mjs` has no dependencies and runs with the Node or the Bun you have (`bun scripts/setup.mjs …`). It
runs the `magpie` command on your PATH (`MAGPIE_BINARY` or `--magpie <path>` names another; on macOS the app's is
tried last). `install`:

1. checks that Magpie is 0.1.4647 or later;
2. adds the plugin: this folder, or the folder or npm name `--plugin` gives;
3. signs in to Gray with your API key, read from stdin, from a terminal unseen, or from `--key-file <file>`, a file
   only you can read (`chmod 600`); never from an argument. It signs in once: run `magpie plugin logout gray` first to
   change the key;
4. adds `gray` to the providers Magpie leaves out of the `auto/<model>` groups it builds when two providers serve the
   same model, so that a session reaches Gray only when it runs on a Gray model;
5. appends one paragraph to Magpie's shared instructions, between `<!-- gray-magpie:begin -->` and
   `<!-- gray-magpie:end -->`, which every agent reads before a conversation: it tells the agent to start each task it
   dispatches to another agent with the mode that fits it, `[gray:flex]` on the task's first line, to start its own
   reply with one to change its own conversation's mode, and to read the `gray-routing` skill for anything else;
6. turns the shared instructions on for the agents Magpie detects;
7. gives the agents the `gray-routing` skill (`skill/gray-routing/SKILL.md`), a short usage note an agent reads when
   you ask how Gray routing can be tuned, or before it chooses a mode from an estimate of the work: the modes by
   the work each fits, how to choose, how to set a mode and the two values an agent may set, how to answer you in a
   few lines, and where you see the result. Firm limits, the price cap and every other key are yours: this README and
   the page. It goes through Magpie's Library: copied into `~/.agents/skills`, then handed over to the Library, and
   turned on for the agents Magpie detects that take skills.

Magpie's commands for steps 4 to 7 replace the whole list or text, so the script reads what is there and keeps all
of it: the providers left out, your own instructions, the agents they were on for, your own skills and whether every
skill is shared in `~/.agents/skills` (a hand-over turns that off; the script turns it back on). A skill of your own
called `gray-routing` is left alone, and the script says so. It works on the Magpie profile its commands change: the
folder `magpie data where` names (a portable Magpie's own, else `~/.config/magpie`), for the library it reads and for
its record of what it added, `gray-magpie-setup.json` there (readable by you alone), and `uninstall` takes away
exactly that and leaves the rest; with no record, it takes out only the marked paragraph and the plugin's skill, which carries a mark of
its own. A skill Magpie takes out of the Library goes back to `~/.agents/skills`; `uninstall` removes it from there too.
Run again, either changes nothing; an `install` after the plugin's skill changed brings the Library's copy up to date.
A copy of the skill that isn't as setup installed it (an edited `SKILL.md`, a file you added) is never replaced or
removed silently: setup first copies it into a dated folder in `gray-magpie-backups` in Magpie's folder, and says where.
`uninstall` signs out of Gray by Magpie's own command, which removes every Gray account Magpie has, not only the one
setup added; it says so before it does it, and when the sign-out fails it leaves the plugin installed and stops, so that
running it again finishes. When the marks in the shared instructions are unmatched, nested, in the wrong order or there twice, setup can't tell
its paragraph from your text: `install` and `uninstall` leave the instructions as they are, say what they found and end
with a failure. An agent
the shared instructions were on for that Magpie no longer detects can't be kept through Magpie's command: the script
then leaves the list as it was, says so, and stops there.

By hand, the same is:

```sh
magpie plugin add /path/to/gray-magpie        # the folder this README is in, or: magpie plugin add @gray/magpie
magpie plugin login gray                      # paste your Gray API key
magpie group auto skip                        # the providers kept out of the routing groups Magpie makes by itself
magpie group auto skip gray                   # name each one to keep out, gray included: the list is replaced
magpie library instructions                   # your shared instructions, to which you add the paragraph
magpie library instructions set <file>        # all of the text, the paragraph added: the text is replaced
magpie library instructions agents claude,opencode  # the agents that read it: the list is replaced, name each one
cp -R skill/gray-routing ~/.agents/skills/    # the skill, then into Magpie's Library
magpie library skill hand-over gray-routing
magpie library skill agents gray-routing claude,codex  # the agents that get it: this skill's list is replaced
```

Magpie loads a folder in place: a change in it restarts Magpie's plugin host, so keep the folder where it is.

## Pick a model and a mode

The agent must already go through Magpie: connect it once on Magpie's Agents page, or with `magpie claude <model>` or
`magpie codex <model>`, which also make that model the agent's default (and, for Claude Code, its tier models). An
agent that already goes through Magpie lists Gray's models once the plugin is added and signed in to. Start a session
on one (`claude --model gray/anthropic/claude-sonnet-5`, `codex -m gray/anthropic/claude-sonnet-5`), or pick it in
`/model`, which also makes it the agent's default for new sessions.

A conversation's mode comes from a directive at the start of a prompt (below): one you type, `[gray:flex] go on
overnight`, or one an agent writes as the first line of a task it dispatches to a subagent. Each conversation keeps
its own. A conversation that set none runs on its default: the page's Defaults (below), else the `defaultPreset`
option, and a subagent on the page's default for subagents, else `subagentPreset` (Options below), else the main
conversations' default; with none, Gray uses `standard`. A directive's workload estimate comes before the measured one.

## A directive in the prompt

A prompt that starts with `[gray:interactive]`, `[gray:autonomous]`, `[gray:standard]` or `[gray:flex]` runs in
that mode from that very request: a task prompt a main agent writes for a subagent, a skill's template, or a line
you type. Agents learn to write one from the instruction `scripts/setup.mjs` adds to Magpie's shared instructions,
which every agent reads before a conversation, and from the `gray-routing` skill it points to, which an agent reads to
explain the routing to you or to choose a mode itself from an estimate of the work. Subagents dispatched together can each name their own, a research subagent
`[gray:flex]` and a coding one `[gray:autonomous]`. `[gray:clear]` puts the conversation back on its default,
dropping what was set in it (on the page too), `[gray:repick]` has Gray pick its provider again, and
`[gray:flex repick]` does both. The case doesn't matter.

A directive can also set any of Gray's routing parameters, as `key=value` words after an optional mode:
`[gray:autonomous throughput=2x price_cap=1.5x]`. The words are apart by spaces and come in any order; there is no
space around `=`. A mode is a fixed bundle: a directive that names one runs the conversation in that mode alone,
with nothing set before under it (the page's values and its default's included), as picking a mode on the page
does. Values make the choice **Custom**: with a mode, that mode and those values; with no mode, they change only
what they name on what the conversation runs on now, its default included, and the rest stays. Gray is sent the
mode and the values that differ from it.

| Key | Gray's parameter | Value | Example |
| --- | --- | --- | --- |
| `throughput` | `throughput.pay_for_2x`: what twice the output speed is worth (the page's Throughput) | a multiple more than 0, `x` optional | `throughput=2x` |
| `ttft` | `ttft.pay_for_half`: what halving the time to the first token (TTFT) is worth (the page's TTFT) | a multiple more than 0 | `ttft=3x` |
| `availability` | `require.min_availability`: the least share of requests a provider must answer (the page's Availability) | a percent, or a share from 0 to 1 | `availability=99.5%` |
| `price_cap` | `max_price_multiple`: the most a provider may cost, as a multiple of the model's reference price (the page's Price cap) | a multiple more than 0 | `price_cap=1.5x` |
| `max_tps` | `throughput.max_useful_tps`: the output speed past which more is worth nothing | tokens a second, more than 0, or `none` for no cap | `max_tps=120` |
| `ttft_p` | `ttft.percentile`: which TTFT the `ttft` value weighs, the median or a slow one | `p50`, `p90` or `p99` | `ttft_p=p90` |
| `max_ttft` | `require.max_ttft_ms.p50`: a limit, the longest median TTFT a provider may have | a time with its unit, `s` or `ms` | `max_ttft=2s` |
| `max_ttft.p90` | `require.max_ttft_ms.p90`: the same limit at the 90th percentile | a time | `max_ttft.p90=3s` |
| `max_ttft.p99` | `require.max_ttft_ms.p99`: the same limit at the 99th percentile | a time | `max_ttft.p99=5s` |
| `min_tps` | `require.min_tps.p50`: the lowest median output speed | tokens a second, more than 0 | `min_tps=40` |
| `min_context` | `require.min_context_tokens`: the smallest context window | whole tokens, `k` a thousand, `m` a million | `min_context=128k` |
| `failure_cost` | `failure_cost_usd`: what a failed request costs you | US dollars, 0 or more | `failure_cost=0.5` |
| `workload.in` | `workload.avg_input_tokens`: the coming requests' average input | whole tokens, 0 or more | `workload.in=40k` |
| `workload.out` | `workload.avg_output_tokens` | whole tokens | `workload.out=800` |
| `workload.cache` | `workload.cache_hit_ratio`: the share of input read from the prompt cache | a percent, or a share | `workload.cache=85%` |

A directive is read whole or not at all. An unknown word or key, a key given twice, a value Gray wouldn't take or
`clear` with anything else make the whole directive count as none: nothing of it applies, and the request goes to
Gray all the same, on what the conversation had.

A directive an agent wrote sets less than yours. A subagent's prompts, its task prompt first, are its main agent's
words: there a directive may set a mode, `throughput` and `ttft` from 1 to 50, `clear` and `repick`, and one
that names any other key counts as none, a requirement (`availability`, `max_ttft`, `min_tps`, `min_context`) and
the price cap above all. A mode an agent sets brings that mode's own values, Interactive's availability among them,
and goes without another mode's: an agent's Flex on a conversation in Interactive has no availability floor. What an
agent's mode or `clear` keeps are the values set explicitly, an availability or a price cap given on the page, by your
directive or by the conversation's default, and the other requirements: an agent's mode on a conversation whose
default caps the price keeps that cap, and an agent's `clear` brings back no cap the conversation had dropped. A directive in a main conversation's prompt is yours and may set everything. The plugin
knows a subagent by what Magpie tells it (`x-magpie-subagent`); for a client that tells it nothing of the kind (the
clients with "no" under parent and child in "Agent clients"), a subagent is a conversation of its own, and its task
prompt can't be told apart from words you typed: a directive in it may set everything.

The directive must start the prompt, after what agent clients put first, followed by a space, the line's end or a
tag. Passed over are the blocks of context clients put first, each whole, and the lines they add, each matched
exactly; a directive counts at the very start of the blocks they wrap the user's words in, also one in another, down
to four. A block of context is passed over only when its closing tag appears once in the prompt after it, as clients
don't escape what they put inside; the cost: a prompt that quotes that closing tag again, in a file it holds or in the
user's own words, has no directive.

| Client | Passed over | Read at its start |
| --- | --- | --- |
| Claude Code | `<system-reminder>` blocks; for a slash command, its `<command-message>`, `<command-name>` and `<command-args>` blocks | |
| Codex | the line `# AGENTS.md instructions` (or `… for <folder>`) and the `<INSTRUCTIONS>` block after it, which quote its AGENTS.md, Magpie's instruction included; an `<environment_context>` block, with no line break after it; before a subagent's task, the lines `Message Type: NEW_TASK`, `Task name: …`, `Sender: …` and `Payload:` | |
| OmO | `<omo-senpi-task>` and `<environment_context>` blocks; in a task Atlas dispatches, the `<Work_Context>` block after its reminder | |
| Gemini CLI | a `<session_context>` block; for a subagent, a `<loaded_context>` block | |
| Grok Build | `<user_info>` and `<rules>` blocks | `<user_query>`, also inside `<user_message>` |
| Antigravity | before a subagent's task, the line `The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.`; at the start of `<SYSTEM_MESSAGE>`, `[Message] timestamp=… sender=… priority=… content=` | `<USER_REQUEST>`; a subagent's `<SYSTEM_MESSAGE>` |
| Qwen Code | after its reminders, the line `Current memory catalog (full snapshot; supersedes all earlier memory catalogs):` and the `<system-reminder>` block right behind it | |
| OpenCode 2 | before a subagent's task, the line `You are a subagent spawned by another session.` | |
| omp | before a subagent's task, the line `Complete assignment thoroughly:` | |
| Pi, with pi-subagents | before a subagent's task, `Task:` and a space, on the directive's own line | |

A subagent's own task is what counts, not what it carries of its parent. Codex may hand a child the user's first
message, joined before the child's task: in a request Magpie marks as a subagent's, a prompt that holds Codex's task
section is read at the start of the task after its last `Payload:` line, and nowhere else, so a directive the user's
first message starts with sets nothing for the child. A Claude Code `fork` carries the whole parent conversation: only
its newest prompt, the fork's own task, is read; the parent's prompts are older, and a directive of theirs already
fired never fires again for the fork.

What the table says comes before a subagent's task counts only at the request's opening prompt, with nothing but
plain messages before it: it is the first thing of a subagent's own conversation, and Antigravity hands a subagent's
answer back to its parent in the same shape; at any later prompt it is text. Any other block at the start, such as a
file a client attaches, a subagent's answer or a command's output, is taken for text of the user's own: the prompt
has no directive. So has one whose directive stands on a later line, after
other words, or further inside a block than its start. A directive counts only at the request that brings its
prompt: once anything but a plain message of the user, the system or the developer follows the prompt (the turns of
tool results after it), its directive is spent, and one the plugin first reads in the middle of its turn, after an
upgrade or with its store lost, is recorded as spent and never fires, even when the turn's first request comes again.
The prompt is sent to Gray as it was written, directive included. One limit, as before this version: text inside a
leading `<system-reminder>` block that closes the block itself (a file Claude Code read, holding
`</system-reminder>`) can put a directive after it.

A directive counts once: the same prompt sent again (a retry, the turns of tool results after it, a fork that carries
it, the same conversation after a restart) changes nothing, while the same words prompted again in a later turn are
a new directive. Between directives and the page, the most recent change of a preference wins.

### An agent's own directive

An agent can also state its routing at the start of its own reply. When a reply from Gray begins, in its first
visible text, with a line that is exactly one directive and nothing else, from the line's first column
(`[gray:autonomous]`, then the rest of the reply; blank lines before it are passed over), the conversation runs on it from its next request, as the agent's: with an agent's limits (above), and its
`repick` counted once until your next message. The line stays in the reply, so you see what the agent asked for, and
the page says it in the conversation's detail.

The plugin reads the line from the reply as it passes on its way to the agent, once, past the reply's thinking; the
history a client sends again is never read for one. A reply that starts with a call of a tool, has no text, has the
directive indented, after a code fence or after other words, says more on the directive's line, or didn't end as the
model meant to (cut short, cut at its token limit or context window, filtered, refused, failed, or stopped by the
agent) sets nothing. The
directive is applied when the reply's end passes the plugin, before the agent can have read it, so every request the
agent sends after the reply goes with it, a tool call's result included.

## Sessions, and requests Gray can't serve

A session is the one Magpie names for the agent's request (`x-magpie-session`). For a client that sends no session id
Magpie knows (Antigravity, Gemini CLI, Qwen Code, Grok), it is the conversation id Magpie works out from the
conversation's opening words, which the plugin's `chat.headers` hook passes to Gray's requests, and to no other
provider's, together with the conversation's opening turn, the user's messages before the model's first reply: some
clients (Grok) open every conversation in a folder with the same context message, and Magpie's id alone would make
them one. Two conversations that open with exactly the same words are then one, a conversation whose opening is
rewritten (a compaction) becomes a new one, and its subagents are conversations of their own, with no parent.

Gray picks a provider at a session's first request and tries to keep the session there. The plugin's `x-session-id`
is a hash of the agent's session, so a conversation stays with one provider and its prompt cache, whatever mode or
preferences it states later, as long as Gray still knows the session; they count when Gray next picks a provider.
That is not guaranteed: a Gray gateway that runs on many instances may keep sessions per instance, and a request
that reaches another one is picked for anew. Each subagent is a session of its own (its
session and its own id), so Gray picks a provider for it in the mode it runs in. When changed preferences should
take effect at once, a directive says `repick` (`[gray:repick]`, or `[gray:flex repick]`): from that request on the
conversation is a new session for Gray, which picks a provider again, once slower and dearer as the old provider's
cache is not used.

When requirements leave no provider that can serve the request, Gray refuses it (`400`), and the plugin leaves it a
refusal: it neither retries nor drops a requirement. When the requirements were ones the conversation set itself,
with a directive (`availability`, `max_ttft`, `min_tps`, `min_context`, `price_cap`), the plugin adds one sentence
to Gray's message: start the next message with `[gray:clear]` to drop them.

## The page

The plugin adds a page to Magpie's window: **Gray**, in the sidebar's Plugins group (in `magpie web` too). It draws,
live, the conversations as cards on the left, Gray as one small card in the middle and the providers Gray chose as
cards on the right, a wire from each card through Gray's card to each provider its rows go to. Its header counts the
conversations, active and idle; Gray's card says how many requests are in flight ("Ready" with none, "Can't reach
Gray" when it can't). It sits level with the providers' middle, so a card opening, closing, coming or going on the
left never moves it.

- A card is a conversation and its subagents. Its first row is the conversation: its id in short, its model, what its
  request is doing and for how long (Picking while Gray chooses a provider, Waiting for the first token, Streaming
  with its time to the first token, TTFT, Done, Idle, Refused with how long ago, Failed or Rate-limited, Can't reach
  Gray), and the provider it goes to
  in a letter, **→ A**; under them, its mode's name, or **Custom** once any value is its own (a mode is fixed): one of
  the four values, or a requirement a directive set beyond them, such as `min_context`,
  and "Subagents: …" when the page's Defaults for subagents or the `subagentPreset` option sets what they start on.
  The id in short is the last eight characters of its session id, or of a subagent's own id: ids made at about the
  same time (OpenCode's, Codex's) start alike and end apart. For a client that sends no session id, it is the first
  eight characters of its opening turn's hash.
- Each subagent is one line under it, those in flight first, then the most recent: its id, its model only when it
  isn't the conversation's, its mode, its state and its provider. A retry Gray made on another provider shows as
  **A→C** on the row for a few seconds. A row whose latest directive was ignored carries a small red mark.
- A card's idle subagents sit in a tray at its foot, its one fold, there once two or more are not in flight. Its bar
  says what it holds in words, "8 idle · Standard → A", and opens in place: the bar stays where it is and the rows
  unfold under it. The plugin's store keeps it open or closed for the card, so a reload of the page or a restart of
  the plugin host keeps it; a card you closed folds at once, and one you opened stays open. A card you haven't
  touched closes on its subagents idle for more than a minute, and is open before. A subagent that sends a request
  comes up out of the tray at once, its own row again, and goes back a minute after its request ends. Refused and
  failed subagents go into the tray as any other, and its bar counts them ("· 4 refused", "3 failed"). While the
  pointer or the keyboard is on a card, nothing in it moves: a subagent waking in a closed tray is counted on the
  bar ("1 waking") and comes up when you leave the card.
- One wire runs from a card to each provider its rows go to: the conversation's own, one for its subagent rows on each
  provider with how many it carries (**×3**), and one from the tray's bar for the tray's. A wire runs in the colour of
  the mode of the one on its way, heavier while a request is, quieter once all on it are idle. A refusal is drawn
  quietly, however recent: a short muted dashed stub at the card's edge, never reaching Gray, its row's accent and
  "Refused" in muted red; it goes once the conversation's next request succeeds. A request that couldn't reach Gray
  stops half-way to Gray's card at a hollow ring; a failed one runs through Gray in amber, dashed, and stops short of
  its provider at a mark. The wires enter Gray's card on its left and leave it on its right, fanned out in
  the order they start and end; one alone runs level through it. They end around their provider's middle.
- Subagents whose main conversation sent no request through the plugin (it runs on another provider) sit in one card
  for their session, **Not on Gray**, with no wire of its own and nothing to edit; after a restart of the plugin host,
  a main conversation the plugin kept but hasn't seen since says **No request yet** there, until its next request.
- Each provider's card says its name, Provider A, B, C, a letter it keeps on this machine (from Gray's
  `x-gray-provider` reply header), how many conversations go to it and how many are live, and its figures over the
  last 24 hours, "TTFT 1.4 s · 62 tok/s". The providers stay in the order of their letters, so a provider's card
  never moves for another's.
- A conversation is a card while a request of it or of a subagent is on its way, and for ten minutes after its last
  one ended. The others fold into one line under the cards, "10 idle conversations", closed when the page opens. The
  line opens them into the flow until you fold them again or reload the page; one that sends a request comes out of
  it by itself.
- A row, a card's tray, a provider's card, a mode in the legend or a recent request lights its wires and dims the
  rest, under the pointer or the keyboard focus; a click, Enter or Space on a row opens its conversation.
- Under the map, **Recent requests**: the last 50 requests, newest first, each with its conversation, the mode it
  went with, or Custom (its values in the hover title), as it was sent: the request's own routing when its body states
  one, the provider, a bar of its wait for the first token (dotted)
  and its streaming (solid) on one scale for all, its TTFT and total time, and whether it is waiting, streaming,
  done, retried, refused (with Gray's error code, whole), rate-limited (with Gray's 429), couldn't reach Gray, or
  failed. Click one to open its conversation.

Each provider's figures are measured on this machine: its time to the first token (TTFT: in a streamed reply, until
its first text, thinking or call of a tool passes, not a heartbeat or the message's start; a whole, unstreamed reply
has none, nor an output speed) and its output speed (output tokens over the time from the first token to the end), each a
median, and the share of its replies completed. The page shows each provider's measured figures and draws no
comparison between providers. Click a provider's card (or press Enter on it) for its detail, in the same sheet as a
conversation's: the period (1 h, 24 h, 7 d) with its requests; its TTFT (with its p90), output speed (with its p10)
and share completed, or, when no request reached it over the period, a sentence saying so; a chart of its TTFT and one
of its output speed through the period, with a step's time, value and requests under the pointer or the arrow keys;
its figures by model; and how many requests Gray sent it in each mode. The page asks for these figures when it
loads, every 30 seconds while it shows, and when the detail opens or its period changes; an answer that fails or comes
late leaves the last figures as they were.

The page asks the plugin for its state once a second, and what moves is what changed between two of those states,
once, on one easing: a request seen leaving sends a dot along its wire to the provider (420 ms); its first token
lights the provider's card and runs light back along the wire (480 ms); a conversation gone to another provider fades
its old wire's leg out of Gray as the new one comes, the leg into Gray staying, and lights the row's provider (600 ms,
1200 ms); a refusal's stub comes in at its card (240 ms); a tray opening or closing, or a subagent coming up out of it, moves its rows, the cards under it
and the wires together (220 ms). Nothing else moves: an idle page is still, and nothing moves at all with the
system's reduced motion on. A step that begins and ends between two of those states is not drawn.

The page has six states besides the map at work: no conversations yet; a refusal, said in a line at the top with
**Got it**, which puts the line away until a newer refusal, also across reloads and restarts (only refusals of the
last 24 hours raise it, and only those since you last put it away count), on the row in muted red with its stub,
and with Gray's code under Recent requests and in the conversation's sheet;
Gray out of reach, its card red and dashed, each wire cut at Gray with the route Gray last chose faint, and
each provider's card saying "Last route" (the page doesn't know whether a provider is up); a plugin that couldn't
read back what the page showed before it started (its store can't be opened), said in one line while the list fills
again; connecting, until the plugin first answers; and the plugin not answering, said in a line while the page tries
again. A change the plugin couldn't save says so, in the line and in the editor.

The map keeps its three columns down to about 680 px of page width; below it, Gray and the providers sit over the
conversations, with no wires: each row's **→ A** says where it goes. The conversations' column is at most 440 px wide,
by the page's width alone, so it doesn't move as rows come and go; a longer model name is cut short, whole in its
tooltip, and the room left goes to the wires.

A session's first request that offers the model no tools and sets nothing (no directive) is
taken for a client's one-off request, such as omp's side requests or a title: it goes to Gray as a new conversation's
would, on the defaults, but opens none: the store keeps no conversation of it, the page shows no card for it, and its
reply is counted in no workload figures. It is listed under Recent requests by its session's id, and opens nothing.
The session's next request opens its conversation, on the defaults of that moment; a first request that offers tools
or sets something, and a subagent's, opens it at once.

Click a conversation to see its route in small, then its **Performance**, its preferences and who set each, its last
changes, its session id and the Gray session number Gray is told. Its Performance is its own requests', measured on
this machine as the providers' figures are, in numbers and words only: how many and how they ended (answered,
failed, rate-limited, refused, cancelled), TTFT (the median, and the p90 from ten first tokens on), output speed
(the median, over answered replies of 50 tokens or more), the last request's total time; the provider it is on and how
many times it changed, with why where the plugin knows (a re-pick asked, a retry by Gray on another provider, else a
move by Gray); the workload Gray was told for it (average input and output tokens and the share of input from the
cache) and where that came from; and its last requests drawn as Recent requests are, five, the rest behind Show all.
A main conversation that isn't on Gray says that nothing of its own is measured.

In the detail, **Edit** changes the conversation's preferences (four meters on top show what they ask for: a multiple on
a log scale to 5×, availability by its nines), and **Pick a provider again** has Gray choose anew at its next request
(once slower and dearer, as with a directive's `repick`). **Defaults** at the top sets what conversations start on
from then on, main conversations and, apart, subagents: a conversation keeps the default it started on, also across
restarts, so a change of them moves no conversation already going. The page's default comes before the
`defaultPreset` option, and the one for subagents before `subagentPreset`; until it is set, subagents start on that
option's mode, else on the main conversations' default. The preferences are a mode and four values: Throughput (what twice the output tokens per second is worth), TTFT
(what half the time to the first token is worth), Availability (the least share of requests a provider must answer) and Price cap
(the most, as a multiple of list price). A change applies from the conversation's next request, in the same header a
directive's values go in. Between the page and the directives, yours and an agent's, the most recent change of a
preference wins, by when it was made, and the conversation's recent changes say who made which. The editor's bar, in a conversation and in Defaults alike,
has five places, the four modes and Custom: picking a mode shows its values and saves it alone; changing any value
moves the bar to Custom at once and saves that one value, only once it was moved and differs from what was shown (a
slider only clicked, or a number left as it was, saves nothing). Throughput and TTFT always have a value, the
mode's or yours; the way back to the mode's is picking it on the bar. Availability and Price cap are each a
value or **No limit**: one with none offers **Set a limit**, one with a value offers **No limit** to take it out
(under Interactive, whose own availability is a limit, Gray is then asked for a share of 0). A mode picked, on the
page, by the agent or in a prompt, puts the four values back to that mode's.

A restart of the plugin host (an install, a change of options, Magpie starting again) doesn't show on the page: the
recent requests and the conversations on the map are kept in the store as each changes and read back when the host
starts. Each conversation comes back idle, with its preferences, its latest directive and its provider, a subagent
under its main conversation; a request that was on its way when the host stopped comes back as **Interrupted**. Until
a conversation's next request, its detail shows its session id in short, as its row does: the store keeps no session
id whole. The providers' letters and figures are kept on this machine (below). The session id stays on this computer: Gray is told only the hash described below.

The page is served by the plugin itself on `127.0.0.1`, port 5327 (the `pagePort` option). Who else can reach it is
said under Security.

## Security

**The page's service.** The page is served by the plugin on `127.0.0.1` only, at `pagePort` (5327; `0` turns it
off for Magpie's app). It holds what the page shows: the conversations' session and subagent ids, models, routing
settings and their history, the directives in their canonical form, and the requests' timings and figures. It holds
no API key, and no prompt or reply.

**What protects it.** It answers only requests addressed to `127.0.0.1:<port>` or `localhost:<port>`. A request that
names another site's origin is refused. One with no `Origin`, or with `null`, passes that check: Magpie's sandboxed
frame says `null`, and so can another opaque frame or a plain navigation. What stops those is the token: the page's
API answers nothing without it, and the token is written only into the page, which a web page in your browser can't
read across origins. Another site can still show the page in a frame of its own.

**The key and its address.** At sign-in the plugin records the API address your key is for, beside the key, and the
key field names that whole address. A sign-in is refused when the `api` option is given but is not a plain http(s) address
(empty or blank, not a string, or with a user, a query or a fragment in it), and so is every request while it is. A request goes only to the address of
sign-in; it is not sent at all when the `api` option names another one. The agent then gets an error that says the
API address changed since you signed in. To use the new address, sign out of Gray and sign in again
(`magpie plugin logout gray`, then `magpie plugin login gray`); `setup.mjs install` signs in only when Magpie has
no Gray sign-in, and signing out removes every Gray account. A redirect from Gray's API is not followed: the request
ends there. A sign-in made before this version, or one with no address recorded, gets no traffic: the agent is told
to sign in again, and `setup.mjs install` says the same. The model list is asked of the `api` option's address, with
nothing of yours in it, no key included. An `http://` address sends everything in the clear.

**Limits.**
- A program running as your own user is out of scope: it can already read Magpie's files, the key among them.
- On a machine shared with other accounts, another account can reach `127.0.0.1:<port>`. It can read the page's
  figures and change routing settings. If it takes the port before the plugin does, its own page can be shown in
  Magpie's Gray page; the key's binding keeps that page from sending your key or your requests elsewhere.
- Two Magpie instances on one machine need different `pagePort` values; otherwise one instance's Gray page shows
  the other's.

## Options

Set them with `magpie plugin options <plugin> '{"defaultPreset":"flex"}'`, where `<plugin>` is the folder or
`@gray/magpie`, as `magpie plugin list` names it; the JSON replaces the options set before, and a change restarts
Magpie's plugin host.

| Option | Default | What it does |
| --- | --- | --- |
| `api` | `https://api.gray.ai` | Gray's API address; `/v1` is added when its path doesn't end in it. The plugin asks it for `/v1/models` and sends `/v1/messages`, `/v1/chat/completions` and `/v1/responses` there. The default applies only when the option is absent: a value given that is not a plain http(s) address (empty, blank, not a string, or with a user, a query or a fragment) refuses sign-in, the model list and every request. |
| `defaultPreset` | empty | The default mode: the mode of a conversation's requests while neither a directive nor the page's Defaults set one. Empty, or a value that is not a mode, sends none (Gray uses `standard`). |
| `subagentPreset` | empty | The default mode for subagents: the mode of a subagent's requests while neither a directive nor the page's Defaults for subagents set one; empty: the main conversations' default. The page shows it under each conversation with subagents. Subagents are told apart for Claude Code, and for Codex and OpenCode with Magpie 0.1.4636 or later. |
| `pagePort` | `5327` | The port on `127.0.0.1` the plugin's page is served from; `0` turns the page's service off. |
| `pageUi` | empty | `affect` draws the page with affectUI's components (a preview: the same page, its new look); empty or anything else, the page as it is. |
| `workload` | `true` | Whether to tell Gray the workload the plugin measures, the session's own (each subagent's apart) or, for its first requests, other sessions' on the same model and mode. `false` turns off only the measured figures: an estimate a directive gives (`workload.in=…`) is still sent. |

## What the plugin tells Gray

The plugin forwards each request as the agent sent it. Beyond that it tells Gray three things: the routing it asks for
(what a prompt's directive set, or the page, else the mode the options set; the mode goes in the header's `preset`
field, Gray's name for it), the
three workload figures (average input tokens, average output tokens and cache hit ratio), and a hash of the session
id, with a subagent's own id for a subagent and the number of re-picks asked for (the first 32 hexadecimal
characters of a SHA-256, in `x-session-id`). A request Magpie names neither a session nor a conversation id for gets
neither an `x-session-id` nor a measured workload. It sends no working directory, no local session id, no `x-magpie-*`
header and not its own `x-gray-magpie-conversation`, and takes off any session header Gray reads that the request came
with. It asks a streamed Chat Completions request for its usage (`stream_options.include_usage`) when the request
doesn't say, so that the usage can be read. The reply reaches the agent at the pace Magpie reads it: the plugin reads each piece of
Gray's reply as it passes, pulls none ahead of Magpie, and cancels Gray's reply when Magpie stops reading; a reply
stopped so counts in no workload. Agents put identifiers of their own in the request body, such as Claude
Code's `metadata.user_id` and Codex's `prompt_cache_key`; the plugin passes those on as the agent wrote them.

## What the plugin keeps

The plugin keeps two files in Magpie's own folder (never in the plugin's): the last model list Gray answered,
`gray-magpie-models.json`, read when Gray can't be reached as the plugin loads, and its store, `gray-magpie.sqlite`
(with SQLite's `-wal` and `-shm` beside it), each readable and writable by your account alone (0600; a file an earlier
version left open is tightened when the plugin opens it). The store is the plugin's only record of what each
conversation set, and outlasts a restart of the plugin host, of Magpie or of the computer:

- each conversation's preferences, who set each one and when, the defaults it started with, the re-picks asked for
  (so it keeps its Gray session number) and its recent changes; a subagent's apart from its session's;
- each conversation's latest directive in one canonical form (its mode and its keys as the plugin read them, or
  `[gray:…]` for one it couldn't read), who wrote it and why it was ignored, if it was, in words that hold none of
  the directive's own;
- the directives that counted, so that none counts twice;
- the replies' workload figures, a main conversation's own and each subagent's, and those by model and mode, at
  most 500 of each;
- each conversation's last 50 requests, for its own figures: when each started, the provider, its times, its output
  tokens, its attempt, how it ended and Gray's error code, the re-picks asked for when it left, and the workload it told
  Gray with where that came from; no prompt and no reply, and they go with their conversation (at most 500 × 50);
- the page's defaults, for main conversations and for subagents, and when you last put the refusal line away;
- each provider Gray chose, by its reference, with the letter the page shows it by, so that a provider keeps its
  letter after a restart and in every plugin host on the machine;
- what the page shows: its 50 recent requests' rows (60 at most: when each started, the conversation's id in short,
  the model, the mode it went with, the provider's letter, its times, its attempt, its status and Gray's error code)
  and the conversations on its map (500 at most: their kind and parent, their ids in short, the model, the Gray
  session number, when each started and was last used, how its last request ended and its provider's letter), and
  each card's idle row as you left it, open or closed and when (500 at most, the one set longest ago dropped first);
- one row for each request that reached a provider: when it started, the provider, the model, the mode it was sent
  with, the time to the reply's first token and to its end, the reply's output tokens, the attempt and whether it was
  answered or failed. No prompt, no reply, no conversation or session id. Rows are kept seven days, at most 200,000:
  the older ones and those past 200,000 are dropped when the store opens and then at the first request kept an hour
  or more after the last drop, so the count can run past 200,000 for up to an hour. The page's figures for each
  provider are worked out from them on the machine; they never leave it. A reply
  broke off (failed) when its stream broke before its end or carried its API's error event; one that only lacks its
  closing event was answered, and one the agent stopped is not kept.

Conversations are named by the hash Gray is told, never by their session id, a subagent's by a hash of its own id
too, and at most 500 are kept, the one used longest ago dropped first. The store is opened with Node's `node:sqlite` (Magpie's plugin host, Bun, has it), else
`bun:sqlite`; with neither it is kept in memory until the host restarts, which the host's log says. A file that can't
be opened at the moment (another plugin host holding it too long, an error reading it) is tried again at later
requests, after a second and then less often, up to once a minute. A store that fails never stops a request: it goes
on what the store can still read, else on the defaults, with the directive it carries applied all the same, said
once in the log, while a change on the page says it wasn't saved. A request waits for another plugin host's write
250 ms at most in all; for two seconds after that, what it would write (its time of use, its row on the page) is
skipped. The page's changes an older
version of the plugin kept in `gray-magpie-page.json` are read into the store once they can be read, adding only what
the store doesn't have, and that file is left where it was. A store an earlier version of the plugin wrote opens as it
is, each conversation keeping what it set; tables this version no longer reads are left in the file. A store whose defaults
an older version kept with values (they went under any mode then) keeps their mode alone from the first time
this version opens it, in the defaults and in each conversation born on them.

## Local Gray client & Privacy MCP

If the local Gray client (`~/.gray-local`, or `GRAY_LOCAL_DATA_DIR`) is running on the same machine, the plugin
discovers it automatically (reading `config.toml` / legacy `config.json`, `tokens.json`, `daemon.pid`, and probing
loopback `/api/overview`) and exposes two ways to work with it:

- **With an existing Gray API key sign-in**: when the provider option `prefer_local` is on (default `true`) and the
  local Gray client is running, requests are transparently routed to `127.0.0.1:<proxyPort>` using the local proxy
  token (your remote Gray API key is never forwarded on proxied requests) while keeping `x-gray-routing-params` and
  `x-session-id` intact. If the local Gray client is running without a Gray API key configured yet
  (`connection.configured === false`), the plugin automatically seeds its upstream URL and API key once over loopback
  `PATCH /api/connection` (`onlyIfUnconfigured: true`), never overwriting existing local settings. When the local
  client is not installed or stopped, requests go directly to Gray's API as before — unless `strict_local` is enabled
  in Magpie's Gray provider settings (or via `magpie plugin options @gray/magpie '{"strictLocal":true}'`), in which case
  requests fail closed with HTTP `503` instead of falling back.
- **Keyless local sign-in**: run `magpie plugin login gray 2` ("Local Gray client (auto-discover)") when the local
  Gray client is already configured. No API key is stored in Magpie, and requests always fail closed (`503`) if the
  local client stops.
- **Reveal MCP (`gray_request_reveal`)**: the plugin registers the `gray_request_reveal` tool in Magpie's Library and
  MCP Router, bridging approval requests over `~/.gray-local/.ipc/reveal.sock` (with loopback `/mcp` fallback and
  clean cancellation on abort). When the local Gray client is not installed, calling the tool returns a clear error
  without affecting normal model requests.
- When routing through the local Gray client, enable **Send requests unmasked** on the Gray provider in Magpie so
  Magpie's built-in redaction does not double-mask values before Gray Privacy sees them (the plugin also warns if it
  detects `{{...}}` placeholders in an outgoing request body).

## Agent clients

What each agent client does through Magpie and this plugin, as measured on 2026-11-21 with Magpie 0.1.4647: whether
each conversation and each subagent is a line of its own on the page, whether the page shows which subagent is whose,
and whether a directive takes effect in a main conversation and in a subagent.

| Client and version | A line of its own: conversation, subagent | Parent and child shown | Directive: main, subagent | Note |
| --- | --- | --- | --- | --- |
| Claude Code 2.1.328 | yes, yes | yes | yes, yes | |
| OpenCode 1.19.6 | yes, yes | yes | yes, yes | |
| Codex 0.159.3 | yes, yes | yes | yes, yes | |
| OpenCode 2.3.2 | yes, yes | yes | yes, yes | |
| omp 19.0.1 | yes, yes | no | yes, yes | |
| OmO 5.1.79 | yes, yes | no | yes, yes | With a single provider, its categories must name a model before it starts subagents. A task with files attached has no directive. |
| Pi 1.6.0 with pi-subagents 0.89.1 | yes, yes | no | yes, yes | |
| Grok Build 1.0.92 | yes, yes | no | yes, yes | Magpie reads no session of its own: told apart by its opening turn. |
| Antigravity (agy) 1.5.13 | yes, yes | no | yes, yes | Sends no session id. |
| Gemini CLI 0.70.0 | yes, yes | no | yes, yes | Sends no session id. |
| Qwen Code 0.28.3 | yes, yes | no | yes, yes | Sends no session id. Its memory helper shows as a line of its own. |

Each cell was run one to five times, with one model. "No" under parent and child means the client says nothing of
which conversation started a subagent: each is a conversation of its own.

## Gray S0R local privacy model

`@gray/magpie` declares `magpie.privacyModels` (`src/s0r-serve.mjs`, requires Magpie `0.1.4753` or later and Node 22+
on PATH) so Gray's local ONNX privacy detector ([`gray-ai/s0r-small`](https://huggingface.co/gray-ai/s0r-small)) can
appear alongside Magpie's built-in models in **Settings → Privacy → Local model**.

- **Automatic conflict guard with local Gray client (`~/.gray-local`)**: when the local Gray client is running with
  privacy active on `localhost`, `@gray/magpie` defers privacy protection to it and does **not** enable Gray S0R in
  Magpie by default (preventing duplicate model detection and duplicate ~200 MB memory usage). If Gray S0R was already
  registered in Magpie before local Gray started, the Gray page flags **S0R · Conflict** rather than silently removing
  a selected model (so non-Gray providers never silently drop to rules-only masking); you can click to remove it or
  enable **Send requests unmasked** on the Gray provider in Magpie.
- **Installing from the Gray page**: when local Gray is not actively protecting traffic, click **S0R Privacy** in the
  Gray page header to download (or reuse `~/.gray-local/models/s0r`) `gray-ai/s0r-small` from Hugging Face (with
  `hf-mirror.com` fallback and fail-closed SHA-256 / Git blob verification across all three runtime files), install
  `onnxruntime-node` into the plugin cache on demand (keeping `package.json` dependency-free), and register
  `Gray S0R Small` in Magpie's Local model menu.
- **Installing or removing from the CLI**:
  ```sh
  node scripts/setup.mjs s0r install          # skips if local Gray is active (pass --force to override)
  node scripts/setup.mjs s0r remove           # removes Gray S0R Small from Magpie's Local model menu
  ```

## Known limits

- After a restart of the plugin host, a conversation's detail shows its session id in short until its next request,
  and the requests it had in flight are shown as interrupted, though their replies may have reached the agent.
  A plugin host that starts while another is still running (Magpie reloading it) shows the older host's requests
  on their way as interrupted too; the older host's row of each is written again as it ends.
- A request Magpie names neither a session nor a conversation id for keeps nothing: it reads no directive, and goes
  in the page's default mode, else the option's.
- For a client that sends no session id, the conversation is the one Magpie works out from its opening words, told
  apart by its opening turn (see "Sessions"): two that open with exactly the same words are one, a compacted one
  becomes a new one, and parent and child are not known.
- Whether a session asked before is known from its conversation in the store, else from the sessions this host has
  seen (the newest 2,000). After a restart of the plugin host, a session that has no conversation yet (it only made
  requests with no tools) is new again: its next request with no tools opens no card, and the one after it does. A
  session with a conversation opens its card at its next request, whatever it offers, and so does a request with no
  tools that carries a directive, at once, also right after a restart. A request
  with no tools whose directive is already spent (its prompt was answered before the plugin saw it) opens no card
  either.
- Parent and child for Codex and OpenCode need Magpie 0.1.4636 or later.
- A directive is told apart from an earlier one by its words and how many earlier prompts of the request have the same
  words. When the agent compacts its conversation and you then type the very same words again, or an agent sends only
  its newest turn (Responses with a stored response), a repeat of an earlier prompt is taken for that one and doesn't
  count; change a word to make it count.
- Leading `<system-reminder>` blocks are taken off each text part of a message, so in a message of several text parts
  a reminder block at the start of a later part does not stop a directive behind it.
- A subagent's own subagent is shown under the main conversation: Magpie passes no parent id, only the session.
- A subagent's task that quotes another Codex dispatch header, with a `Payload:` line of its own, is read after the
  last `Payload:` line: a directive at the start of the quoted payload sets the child's routing.
- A directive typed in a main conversation that is not on Gray (its own requests go to another provider) does nothing:
  the plugin never sees it. An agent may copy it into the tasks it dispatches to subagents on Gray.
- The model list is read when Magpie loads the plugin. When Gray can't be reached then, the last list read is used,
  which can be stale until the next load; with none, Gray has no models until then.
- Codex may refuse a second session started while another runs ("Cannot use the shared background server"); start it
  with `codex --no-daemon`.
- A body the plugin changes is written anew, so an integer past 2^53 in it would lose its precision; a body the
  plugin changes nothing in goes as it came.
- Claude Code in auto mode checks an action with the session's own model. Through Gray those checks are requests of
  the session: they carry its routing and count in its workload.

## Development

```sh
npm test                                     # unit tests, zero dependencies (Node 22 or later)
node scripts/fake-upstream.mjs --print       # a stand-in for Gray on 127.0.0.1 that prints what it gets
                                             # scripts/fake-magpie.mjs: a stand-in for the magpie command, for setup's tests
node scripts/verify.mjs                      # macOS: checks the plugin inside the official Magpie binary
```

`test/skill.test.js` checks this README's key table against `src/directive.js`, so that they can't drift apart, and
that the skill names no key an agent may not set.

`scripts/verify.mjs` runs Magpie (`MAGPIE_BINARY`, by default the macOS app's) in a temporary home against the stand-in
and prints PASS or FAIL for each check; it never reads or writes your own Magpie, Claude Code or Codex settings.
