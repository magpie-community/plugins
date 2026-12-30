# one hundred rounds

A Magpie plugin for long Codex, Claude Code and Antigravity tasks. By default, it signals the client to compact its conversation from **95 through 99 requests**. If the client keeps sending the old history, the plugin uses a fallback on **request 100** or on the next ordinary request after a confirmed session-limit error. Both main conversations and distinguishable subagent conversations can use it.

## Pirten

Select the provider with ID `pirten` under **Plugin folding**. The plugin also applies this policy to existing selections in Native first. The provider ID check ignores case. The plugin excludes Pirten from backup model choices. The native reminder and fallback numbers, summary model and summary User-Agent settings do not apply to Pirten.

Pirten uses a local handoff on direct and group routes. It runs before the configured **Plugin folding** request (default 95) or when the estimated outgoing input reaches the context threshold, whichever comes first. Pirten caps that threshold at 240K. A lower value applies as entered. Zero disables the size trigger. Pirten recommends starting a handoff at 78–80 rounds or 180K–200K input tokens. [Pirten handoff guidance](https://free.pirten.com/handoff)

When the client provides the task history, the plugin builds a single opening message from local excerpts. It prioritizes recent user corrections, decisions, pending work, diagnostics and the latest tool record. System and developer instructions, user attachments and tool definitions stay available. Earlier questions, assistant replies and completed tool exchanges appear only as historical material in that message. There is no separate model request. The original client window keeps its full history.

This opening is request **1** of a new upstream conversation. Responses requests start without references to a previous response or stored conversation and use a fresh cache key and matching Codex thread and window metadata when present. Chat uses a fresh cache key. Messages uses the session field of a structured user ID. The plugin reuses this opening and counts requests and visible replies only after the saved boundary. For example, if the input reaches 240K after 91 assistant replies, the next two requests count as **1 and 2**. Reaching 95 replies in the original client history does not trigger another handoff. A later threshold replaces the opening with a new one.

At 240K the reference range for the entire opening is **16K–24K tokens**. Smaller windows scale down to 40% and 50% of the threshold. Instructions, tools and attachments can exceed these targets. Excerpts can omit details. The state file stores a history boundary, digest and size budgets, so a restart can rebuild the opening from matching history. Old in-place excerpts are reevaluated on upgrade. The provider controls conversation recognition and counts valid interactions. [Quality criteria](https://free.pirten.com/quality) · [Permitted use](https://free.pirten.com/contribute)

If a parallel tool finishes after its call was folded, the plugin adds the late result to the opening as historical data. Tool screenshots and other binary tool results are marked as omitted. User-supplied attachments stay with the opening.

When a task depends on a server-side continuation, an encrypted or signed checkpoint, or the persistent counter is unavailable, the plugin asks the model to prepare a manual handoff at a visible limit. Direct native compaction requests receive a local error. After an explicit 100-call refusal, retries for that identified direct window stop locally. Group routes cannot reject individual members after routing. The general folding descriptions below apply to other providers.

## Setup

Add the repository in Magpie's plugin manager or install it from the command line.

```sh
magpie plugin add github:xinxinxiaoxin/one-hundred-rounds
```

Open **one hundred rounds** in the sidebar. Select providers in either **Native first** or **Plugin folding**, then save. The pickers list providers enabled in Magpie and start empty on a new install. Picking the same provider in the other mode moves it there. Each selection covers that provider's current and future conversation models when the client uses OpenAI Responses, Anthropic Messages or OpenAI Chat Completions.

Under **Native first**, set the first native reminder and the fallback request number. Enter whole numbers, starting at 2 for the reminder and choosing a later request for fallback. For example, **80 / 90** signals on successful replies 80 through 89 and falls back on request 90 if the client is still using the same window. The client decides when to run native compaction. A higher setting cannot raise a provider's actual limit.

Under **Plugin folding**, choose providers that reject native compaction. The first of two thresholds triggers a handoff before sending an ordinary request. The request number defaults to **95** (minimum 3). The input threshold defaults to **245K** (245,000 tokens) for all providers in this picker. Enter a whole number of thousands, or **0** to use the request threshold alone. The plugin skips native reminders. Manual `/compact` and client-initiated compaction can still reach the provider and fail. If the provider explicitly rejects native compaction, the next ordinary request in the same window folds early.

Each mode has its own **Summary method**. Both default to **Current model**. Native first preserves an explicitly configured backup on upgrade. You can switch it to Current model while keeping the backup available for Plugin folding. **Local excerpts only** uses the rule-based method without an additional model call.

On a direct route with **92 / 95** in Native first, the client gets reminders on successful replies 92 through 94. If the old window is still active, the plugin attempts a handoff before forwarding ordinary request 95. A model handoff adds one separate Responses request through Magpie and can incur charges. It carries the relevant history as input and omits the task's session and cache IDs. The plugin excludes the summary from the task's counter. The provider determines how it counts that independent request.

**Context threshold.** Each window checks the input it would send after applying any existing fold. This includes a worker's first inherited history, system instructions and tool schemas. Text is counted locally with the GPT `o200k_base` tokenizer. Message framing, encrypted reasoning and images are estimates. If the tokenizer or async hook is unavailable, the plugin uses a character estimate. A matching provider usage report at the threshold or an explicit context overflow also requests folding on the next ordinary turn. The client may stop after an error. Server-held history, provider-added instructions and provider-specific token counting can affect the actual limit.

When the usual fold leaves less than 10% headroom, the plugin tries a shorter recent history while keeping tool calls paired. If necessary, it excerpts long assistant passages and tool results, including recent output, and marks gaps. It preserves user instructions, tool identifiers, pending calls and their arguments. A large prompt, tool definitions or attachments alone may still exceed the limit.

**Save settings** applies each mode to its selected providers, including subagent conversations. The next request uses the saved timing and the existing count. Lowering a threshold below the current count can trigger it on the next ordinary request. **Restore defaults** resets that section's timing and summary method. Save to apply the reset. The page keeps a valid legacy reminder and uses 100 for the legacy fallback. You can explicitly save 97 again.

You can select a direct `provider/model` or a Magpie routing group. This includes Antigravity's Chat Completions requests when Magpie forwards them as Chat Completions or translates them to Responses. Local folding happens inside the outgoing request and may be invisible in the client.

To use a **Backup summary model**, expand its row, choose an enabled provider and conversation model, select Backup in the intended mode and save. For Native first, the chosen model can receive conversation content, including images, in a separate request. It can also handle eligible native compaction requests on direct routes. When the earlier history contains an encrypted or signed compaction item, the Native first backup path uses local excerpts.

### Summary User-Agent

Magpie 0.1.7442 provides the agent name to gateway hooks. If your provider requires a complete User-Agent, expand **Summary request User-Agent** and enter the header value separately for Codex, Claude or Antigravity. Both modes use these settings for current and backup models.

To fill these fields from a local archive, temporarily enable **Request archive** on Magpie's Usage page, send one successful message from each client, then click **Fill from local archive** in the plugin. Check the values, save and turn archiving off. Magpie stores request contents while archiving is enabled. This feature requires local archives. [Magpie archive settings](https://usemagpie.ai/docs/zh/privacy)

The plugin prefers a User-Agent supplied directly by the hook, then the saved value for the calling client. If both are missing, it checks recent local archive headers for the same client and session, then falls back to the agent ID. The lookup reads the last 64 KiB of the local usage ledger and at most the first 32 KiB of each matching archive. The fill button temporarily includes detected User-Agent values in the page's local catalog. Only saved values persist in plugin options. Other original headers, including credentials, are excluded from the summary request.

## When a conversation gets long

The plugin estimates requests from the window's recorded attempts and the assistant replies in the history. Continuing after a tool result counts as another request. Several tools requested in one assistant reply count as one reply. Magpie's internal routing retries can make the upstream count differ from the estimate.

**Model handoff.** Both modes ask the current model to record goals, decisions, verified results, failed attempts, pending work and worker assignments. The summary request carries text from earlier work and any matching previous handoff. Common credentials are masked, images are omitted and oversized records are excerpted. The plugin reserves space for the answer and request overhead within 245K or the smaller known context limit. The task keeps original instructions, recent tool exchanges and the handoff, with selected log excerpts, unresolved call IDs and search sources when space permits. A matching handoff is reused on subsequent requests. A shell command containing many steps counts as one tool invocation. Codex V2 workers with separate thread and window IDs have separate counters, including when they inherit visible work from a parent.

- **In Native first, from the reminder until the request before fallback**, the plugin raises the usage value on successful replies sent to the client to prompt native compaction (`total_tokens` for Responses, `input_tokens` for Messages, `prompt_tokens` and `total_tokens` for Chat Completions). Native-first streaming Chat requests ask for a usage chunk. The client may display these values. Magpie records the usage reported by the upstream.
- **At the fallback request**, an ordinary request that still carries the old window uses the fallback. A client-native compaction request takes priority. Local folding keeps recent messages and complete tool exchanges in their original format. It converts earlier assistant replies and completed tool exchanges into labeled text, retaining user instructions, system and developer messages, images and native compaction items. Earlier tool inputs and results share a budget of 131,072 UTF-16 code units. When they fit, the plugin keeps the full text. Otherwise it keeps short records and excerpts longer ones, preserving both ends and prioritizing original passages around errors, plans, subagent reports, changed files and test results. Gaps are marked. A detail without a recognizable signal can still be omitted. This reduces the number of structured turns. The client still manages its token budget and may compact again. With an explicit backup model, a generated summary replaces the earlier history and normally keeps at least the latest 12 items. Short fallback intervals reduce the number of recent items kept in their original format for both methods, keeping linked tool calls and results together.
- **After compaction**, the plugin counts from the retained history. If a pending tool batch alone fills the interval, Plugin folding keeps the batch intact and counts new requests in the new window until the fold can advance. A client that starts a new context window can continue the task in the same visible conversation. Subagents with distinguishable windows have separate counts. For Claude Code forks, the parent's agent-tool call ID can distinguish children with identical assignments. When the client omits branch information, matching tasks can share an initial estimate until a distinct tool call appears.
- **When work resumes mid-conversation**, available assistant replies in the request history contribute to the initial estimate. A handoff that starts with only a continuation summary cannot recover requests absent from the client's history.

## Routing and retries

**Direct routes.** Current-model handoffs and Plugin folding have up to 24 seconds. The Native first backup path has up to eight seconds. Both are subject to the gateway hook budget. The plugin sends the summary under its own gateway identity with the selected User-Agent. A timeout, refusal, incomplete response or unavailable model falls back to local excerpts in the same task request. Errors on ordinary upstream requests and client-native compaction requests still follow Magpie's normal handling.

**Mixed groups.** Magpie selects a provider on each attempt. Only selected members receive the plugin's protection, even when members use the same model name. An unselected member receives the history the client sent. A client-native compaction changes that history for the whole conversation. Switching to a selected member with enough visible replies to reach the configured fallback can trigger immediate folding.

- **Responses and Messages** keep separate member counts. While routing is uncertain, the plugin reserves the attempt for each selected member. A confirmed selected member releases other members' reservations. Unselected replies carry no plugin marker, and Magpie can drop provider reports on streamed Messages. These attempts count conservatively and may trigger protection earlier on a later selected request. A confirmed member can prepare a summary after the last successful request before the threshold. Plugin folding uses local excerpts if the summary is pending or a large input triggers folding early. A confirmed member can then supply a model handoff for subsequent requests in the matching window.
- **Chat Completions** groups use a conservative group-wide estimate and local folding, including when a backup is selected. Magpie can omit the provider report on streamed Chat replies. Each protected member has its own upstream session ID. The same policy applies to Chat aliases resolved during routing.

**Early rejection.** An explicit 100-request conversation-limit error can trigger recovery on the next ordinary request to the same selected provider and window. Magpie can return an empty failure notification to the plugin. In that case it checks the last 64 KiB of Magpie's local `usage.jsonl` for a matching error by dispatch time, session, agent, model, endpoint, request kind and streaming mode. If the record is missing or ambiguous, the ordinary threshold stays in effect. Timeouts, cancellations, generic errors and per-minute rate limits do not trigger early folding. The client controls retries.

## Local data and pausing

Magpie's configuration directory contains `round-guard/state.json`, under `~/.config/magpie` by default or `$XDG_CONFIG_HOME/magpie` when set. It holds per-window counts, optional model summaries and history-prefix digests. Each new saved cut records the trigger (`round-N`, `context-Nk`, `context-usage`, `context-limit`, `provider-limit` or `native-rejected`) and its time (`triggeredAt` in milliseconds since the Unix epoch). Local folding stores the cut boundary and numeric excerpt offsets and reconstructs the records from matching client history on each request. Summaries can include private task content. The store retains up to 512 recent windows when idle.

Turning off protection on the plugin page, or deselecting a provider, lets Magpie forward the history supplied by the client again. A long task can then reach the provider's limit. When protection resumes, a saved summary can be reused if the history still matches.

Selectors start collapsed. Search is available for longer lists. The settings page loads a small provider index first, then reads model names for the provider you choose or the saved backup. Returning to the page refreshes the index and preserves valid edits. A manual refresh waits for a fresh gateway check. A save can use a recently verified index while the configuration watcher is active. If reopening the page triggers Magpie's one-write-per-second limit, the page retries once with the latest settings.

The plugin builds the index and per-provider model lists under `ui/.round-guard-catalog/` in its installed directory. It uses the local gateway's enabled accounts and published conversation models. Configuration changes trigger a refresh. After setup, the running plugin checks the local gateway about every two seconds, even when the page is closed. It reuses unchanged model lists and updates the timestamp in the index. If the directory is read-only or the gateway is unavailable, you can still pause protection and preserve saved choices. If Magpie has disabled your saved backup, choose another model or local folding before resuming protection.

## Limitations

- **Provider counting.** Each distinguishable protected window and provider gets its own Responses or Chat Completions `prompt_cache_key`, or Messages `metadata.user_id` JSON `session_id`, including on its first request. The ID persists across restarts and changes after fallback compaction. A matching summary saved by an older release receives an ID on its next use. An opaque `user_id` is preserved. The local 200-request tests counted these body fields. A service that counts by an HTTP session header, account or another identifier may keep its original count after compaction. The plugin has no write access to those headers.
- **Antigravity.** Chat routing was tested with a local upstream. Native compaction and the desktop UI remain unverified. Fallback folding works independently of the client reacting to the usage signal. Requests without distinguishable session or branch information can share a count when their initial history matches.
- **Counter availability.** If the asynchronous counter is starting up or its state file is unreadable, the middleware can still signal and fold visible long histories. It cannot reconstruct attempts missing from the history. Local folding preserves recent tool chains, so a single very long active chain may leave little history eligible for folding. Responses continuations with an explicit Codex window ID share a counter even if the client sends only the new input. For server-held history the plugin preserves the previous response reference and can rotate the cache session, but only the provider can compact that hidden history.
- **Raw passthrough.** In Magpie 0.1.5733, a local `passthrough: true` provider lost the client's `?beta=true`, session header and original JSON layout while this plugin was loaded. This also happened when only another provider was selected and when protection was paused on the plugin page. If a provider requires raw passthrough, disable this plugin in Magpie's plugin manager. Other active middleware can also affect passthrough. [Magpie plugin documentation](https://usemagpie.ai/docs/zh/plugins)
- **Early upstream rejection.** In the tested Codex executor, a subagent that received an early HTTP 400 session-limit error stopped. Claude Code recovered from the tested Messages error after translation into a context error. Other status codes and streaming errors can behave differently.
- **Client and model limits.** History available only as encrypted compaction data requires a compatible native compaction path. A provider's token limit may still require client-native compaction. Live upstream counting, real-model summary quality and the complete desktop GUI and Cowork VM workflows remain unverified.

## Validation

Version 0.1.19 loads a compact, offline o200k_base vocabulary only when needed. The full gpt-tokenizer package is a development dependency for reference tests and rebuilding the vocabulary with `npm run build:tokens`. [Validation record](VALIDATION.md)

```sh
npm install
npm test
npm run test:host
```

The host test uses isolated home and configuration directories, temporary ports and local upstreams. Its artifacts are under `.sandbox/`. Set `ROUND_GUARD_MAGPIE` and `ROUND_GUARD_BUN` to override the executable paths. Set `ROUND_GUARD_CODEX_V2=1` to exercise V2 worker handoffs, or `ROUND_GUARD_CODEX=1` or `ROUND_GUARD_CLAUDE=1` to exercise native compaction. Override the client path with `ROUND_GUARD_CODEX_BIN` or `ROUND_GUARD_CLAUDE_BIN`.

## License

[MIT License](LICENSE) | [Third-party notices](THIRD_PARTY_NOTICES.md)
