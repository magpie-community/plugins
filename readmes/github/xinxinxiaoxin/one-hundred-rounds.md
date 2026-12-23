# one hundred rounds

A Magpie plugin for long Codex, Claude Code and Antigravity tasks. On the providers you select, it signals the client to compact its conversation from **95 through 99 requests**. If the client keeps sending the old history, the plugin uses a fallback on **request 100** or on the next ordinary request after a confirmed session-limit error. Both main conversations and distinguishable subagent conversations can use it.

## Setup

Add the repository in Magpie's plugin manager or install it from the command line.

```sh
magpie plugin add github:xinxinxiaoxin/one-hundred-rounds
```

Open **one hundred rounds** in the sidebar, select the providers to protect, and save. The picker lists providers enabled in Magpie. The protection selection starts empty. Each selection covers that provider's current and future conversation models when the client uses OpenAI Responses, Anthropic Messages or OpenAI Chat Completions.

You can select a direct `provider/model` or a Magpie routing group. This includes Antigravity's Chat Completions requests when Magpie forwards them as Chat Completions or translates them to Responses. Local folding happens inside the outgoing request and may be invisible in the client.

**Backup summary model** defaults to **Local folding**. An empty selection, including the previous **Follow the current model** setting, uses the current agent's ordinary request through Magpie. This avoids an extra model call and lets Magpie forward the agent's User-Agent as usual.

For a model-generated summary, expand the row, choose an enabled provider, select one of its enabled conversation models and save. The chosen model can receive conversation content, including images, in a separate request from the plugin and can incur usage charges. It can also handle eligible native compaction requests on direct routes. When the earlier history contains an encrypted or signed compaction item, the plugin skips the separate summary request and folds locally.

## When a conversation gets long

The plugin estimates requests from the window's recorded attempts and the assistant replies in the history. Continuing after a tool result counts as another request. Several tools requested in one assistant reply count as one reply. Magpie's internal routing retries can make the upstream count differ from the estimate.

- **From 95 through 99**, the plugin raises the usage value on successful replies sent to the client to prompt native compaction (`total_tokens` for Responses, `input_tokens` for Messages, `prompt_tokens` and `total_tokens` for Chat Completions). Selected streaming Chat requests ask for a usage chunk. The client may display these values. Magpie records the usage reported by the upstream.
- **At 100**, an ordinary request that still carries the old window uses the fallback. A client-native compaction request takes priority. Saved thresholds from previous releases automatically use the new fallback point. Local folding keeps recent messages and complete tool exchanges in their original format. It converts earlier assistant replies and completed tool exchanges into labeled text, retaining user instructions, system and developer messages, images and native compaction items. Earlier tool inputs and results share a budget of 131,072 UTF-16 code units. When they fit, the plugin keeps the full text. Otherwise it keeps short records and excerpts longer ones, preserving both ends and prioritizing original passages around errors, plans, subagent reports, changed files and test results. Gaps are marked. A detail without a recognizable signal can still be omitted. This reduces the number of structured turns. The client still manages its token budget and may compact again. With an explicit backup model, a generated summary replaces the earlier history and keeps at least the latest 12 items.
- **After compaction**, the plugin counts from the retained history. A client that starts a new context window can continue the task in the same visible conversation. Subagents with distinguishable windows have separate counts. For Claude Code forks, the parent's agent-tool call ID can distinguish children with identical assignments. When the client omits branch information, matching tasks can share an initial estimate until a distinct tool call appears.
- **When work resumes mid-conversation**, available assistant replies in the request history contribute to the initial estimate. A handoff that starts with only a continuation summary cannot recover requests absent from the client's history.

## Routing and retries

**Direct routes.** A separate summary request has up to eight seconds, or less when the gateway hook has a shorter budget. If the backup times out, refuses the request, returns an empty or incomplete response, or goes offline, the current task continues with local folding. A late reply cannot replace the active window. Errors on ordinary upstream requests and client-native compaction requests still follow Magpie's normal handling.

**Mixed groups.** Magpie selects a provider on each attempt. Only selected members receive the plugin's protection, even when members use the same model name. An unselected member receives the history the client sent. A client-native compaction changes that history for the whole conversation. Switching to a selected member with at least 99 visible replies can trigger immediate folding.

- **Responses and Messages** keep separate member counts. While routing is uncertain, the plugin reserves the attempt for each selected member. A confirmed selected member releases other members' reservations. Unselected replies carry no plugin marker, and Magpie can drop provider reports on streamed Messages. These attempts count conservatively and may trigger protection earlier on a later selected request. After request 99 succeeds, a confirmed selected member can prepare an optional summary in the background. Only the next ordinary request can use that summary, after the model and history prefix match. If it is unavailable, the member uses local folding immediately.
- **Chat Completions** groups use a conservative group-wide estimate and local folding, including when a backup is selected. Magpie can omit the provider report on streamed Chat replies. Each protected member has its own upstream session ID. The same policy applies to Chat aliases resolved during routing.

**Early rejection.** An explicit 100-request conversation-limit error can trigger recovery on the next ordinary request to the same selected provider and window. Magpie can return an empty failure notification to the plugin. In that case it checks the last 64 KiB of Magpie's local `usage.jsonl` for a matching error by dispatch time, session, agent, model, endpoint, request kind and streaming mode. If the record is missing or ambiguous, the ordinary threshold stays in effect. Timeouts, cancellations, generic errors and per-minute rate limits do not trigger early folding. The client controls retries.

## Local data and pausing

Magpie's configuration directory contains `round-guard/state.json`, under `~/.config/magpie` by default or `$XDG_CONFIG_HOME/magpie` when set. It holds per-window counts, summary text and history-prefix digests. Each new saved cut records the trigger (`round-100` or `provider-limit`) and its time (`triggeredAt` in milliseconds since the Unix epoch). Local folding reconstructs the records from the client history on each request. Summaries can include private task content. The store retains up to 512 recent windows when idle.

Turning off protection on the plugin page, or deselecting a provider, lets Magpie forward the history supplied by the client again. A long task can then reach the provider's limit. When protection resumes, a saved summary can be reused if the history still matches.

Both selectors start collapsed. Search is available for longer lists. The settings page loads a small provider index first, then reads model names for the provider you choose or the saved backup. Returning to the page refreshes the index and preserves valid edits. A manual refresh waits for a fresh gateway check. A save can use a recently verified index while the configuration watcher is active. If reopening the page triggers Magpie's one-write-per-second limit, the page retries once with the latest settings.

The plugin builds the index and per-provider model lists under `ui/.round-guard-catalog/` in its installed directory. It uses the local gateway's enabled accounts and published conversation models. Configuration changes trigger a refresh. After setup, the running plugin checks the local gateway about every two seconds, even when the page is closed. It reuses unchanged model lists and updates the timestamp in the index. If the directory is read-only or the gateway is unavailable, you can still pause protection and preserve saved choices. If Magpie has disabled your saved backup, choose another model or local folding before resuming protection.

## Limitations

- **Provider counting.** Each distinguishable protected window and provider gets its own Responses or Chat Completions `prompt_cache_key`, or Messages `metadata.user_id` JSON `session_id`, including on its first request. The ID persists across restarts and changes after fallback compaction. A matching summary saved by an older release receives an ID on its next use. An opaque `user_id` is preserved. The local 200-request tests counted these body fields. A service that counts by an HTTP session header, account or another identifier may keep its original count after compaction. The plugin has no write access to those headers.
- **Antigravity.** Chat routing was tested with a local upstream. Native compaction and the desktop UI remain unverified. Fallback folding works independently of the client reacting to the usage signal. Requests without distinguishable session or branch information can share a count when their initial history matches.
- **Counter availability.** If the asynchronous counter is starting up or its state file is unreadable, the middleware can still signal and fold visible long histories. It cannot reconstruct attempts missing from the history. Local folding preserves recent tool chains, so a single very long active chain may leave little history eligible for folding. Responses continuations with an explicit Codex window ID share a counter even if the client sends only the new input. For server-held history the plugin preserves the previous response reference and can rotate the cache session, but only the provider can compact that hidden history.
- **Raw passthrough.** In Magpie 0.1.5733, a local `passthrough: true` provider lost the client's `?beta=true`, session header and original JSON layout while this plugin was loaded. This also happened when only another provider was selected and when protection was paused on the plugin page. If a provider requires raw passthrough, disable this plugin in Magpie's plugin manager. Other active middleware can also affect passthrough. [Magpie plugin documentation](https://usemagpie.ai/docs/zh/plugins)
- **Early upstream rejection.** In the tested Codex executor, a subagent that received an early HTTP 400 session-limit error stopped. Claude Code recovered from the tested Messages error after translation into a context error. Other status codes and streaming errors can behave differently.
- **Client and model limits.** History available only as encrypted compaction data requires a compatible native compaction path. A provider's token limit may still require client-native compaction. Live upstream counting, real-model summary quality and the complete desktop GUI and Cowork VM workflows remain unverified.

## Validation

Version 0.1.8 covers the 95–99 signal window, fallback at 100, early session rejection, and information retained from long tool results. In isolated Magpie on Windows, Responses, Messages, Chat-to-Responses and Chat-to-Chat each completed 200 scripted requests against a local upstream that rejected the 101st request for an unprotected session. [Validation record](VALIDATION.md)

```sh
npm test
npm run test:host
```

The host test uses isolated home and configuration directories, temporary ports and local upstreams. Its artifacts are under `.sandbox/`. Set `ROUND_GUARD_MAGPIE` and `ROUND_GUARD_BUN` to override the executable paths. Set `ROUND_GUARD_CODEX=1` or `ROUND_GUARD_CLAUDE=1` to include a client executor. Override its path with `ROUND_GUARD_CODEX_BIN` or `ROUND_GUARD_CLAUDE_BIN`.

## License

[MIT License](LICENSE) | [Third-party notices](THIRD_PARTY_NOTICES.md)
