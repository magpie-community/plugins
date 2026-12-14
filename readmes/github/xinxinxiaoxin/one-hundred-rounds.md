# one hundred rounds

A Magpie plugin for long Codex, Claude Code and Antigravity tasks. On the providers you select, it signals the client to compact its conversation at an estimated **95 requests**. If the client keeps sending the old history, the plugin folds earlier records locally at **97 requests** by default. Both main conversations and distinguishable subagent conversations can use it.

## Setup

Add the repository in Magpie's plugin manager or install it from the command line.

```sh
magpie plugin add github:xinxinxiaoxin/one-hundred-rounds
```

Open **one hundred rounds** in the sidebar, select the providers to protect, and save. The picker lists providers enabled in Magpie. The protection selection starts empty. Each selection covers that provider's current and future conversation models when the client uses OpenAI Responses, Anthropic Messages or OpenAI Chat Completions.

In Antigravity, choose a direct `provider/model` through Magpie. Its Chat Completions requests can use protection even when Magpie converts them to the provider's Responses API. Local folding happens inside the outgoing request and may be invisible in the client.

**Backup summary model** defaults to **Local folding**. An empty selection, including the previous **Follow the current model** setting, uses the current agent's ordinary request through Magpie. This avoids an extra model call and lets Magpie forward the agent's User-Agent as usual.

To request a model-generated summary instead, expand the row, choose an enabled provider, then select one of its enabled conversation models and save. The chosen model receives the conversation content in a separate request from the plugin and can incur usage charges. It can also handle eligible native compaction requests on direct routes. If the earlier history contains an encrypted compaction item, the plugin skips the separate summary request and folds locally. An HTTP 403 from a separate summary request also triggers local folding. Ordinary task requests keep their original routing and report provider errors normally.

## When a conversation gets long

The plugin estimates requests from the window's recorded attempts and the assistant replies in the history. Continuing after a tool result counts as another request. Several tools requested in one assistant reply count as one reply. Magpie's internal routing retries can make the upstream count differ from the estimate.

- **At 95**, the plugin raises the usage value sent to the client to prompt native compaction (`total_tokens` for Responses, `input_tokens` for Messages, `prompt_tokens` and `total_tokens` for Chat Completions). Selected streaming Chat requests ask for a usage chunk. The client may display these values. Magpie records the usage reported by the upstream.
- **At 97**, local folding keeps recent messages and complete tool exchanges in their original format. It converts earlier assistant replies and completed tool exchanges into labeled text, retaining user instructions, system and developer messages, images and native compaction items. Long tool inputs and results are excerpted. This reduces the number of structured turns. The client still manages its token budget and may compact again. With an explicit backup model, a generated summary replaces the earlier history and keeps at least the latest 12 items.
- **After compaction**, the plugin counts from the retained history. A client that starts a new context window can continue the task in the same visible conversation. Subagents with distinguishable windows have separate counts. For Claude Code forks, the parent's agent-tool call ID can distinguish children with identical assignments. When the client omits branch information, matching tasks can share an initial estimate until a distinct tool call appears.
- **When work resumes mid-conversation**, available assistant replies in the request history contribute to the initial estimate. A handoff that starts with only a continuation summary cannot recover requests absent from the client's history.

## Routing and retries

With an explicit backup model on a direct `provider/model` route, a slow summary can continue in the background for up to three minutes. If it outlasts the request hook, the client receives HTTP 503. A retry can pick up the same summary. On two consecutive summary failures other than HTTP 403, the plugin returns HTTP 400 with the reason. The client can try again after a minute or after the backup model changes.

For Responses and Messages `group/...` requests, Magpie chooses the provider during routing. Local folding applies only to selected providers. With an explicit backup model, the plugin can prepare a summary after a selected member returns a successful reply with usage near the threshold. Only that member can use the summary, and only on matching history. Group requests can proceed with full history when a member is new, its summary is pending or failed, or routing switches to a different member. Chat Completions protection requires a direct `provider/model` selection.

## Local data and pausing

Magpie's configuration directory contains `round-guard/state.json`, under `~/.config/magpie` by default or `$XDG_CONFIG_HOME/magpie` when set. It holds per-window counts, summary text and history-prefix digests. Summaries can include private task content. The store retains up to 512 recent windows when idle.

Turning off protection on the plugin page, or deselecting a provider, lets Magpie forward the history supplied by the client again. A long task can then reach the provider's limit. When protection resumes, a saved summary can be reused if the history still matches.

Both selectors start collapsed. Search is available for longer lists. The settings page loads a small provider index first, then reads model names for the provider you choose or the saved backup. Returning to the page reloads the index and preserves valid edits. A manual refresh, adding a provider, or choosing a new backup model waits for a fresh gateway check. The page saves changes through Magpie's options bridge.

The plugin builds the index and per-provider model lists under `ui/.round-guard-catalog/` in its installed directory. It uses the local gateway's enabled accounts and published conversation models. Configuration changes trigger a refresh. After setup, the running plugin checks the local gateway about every two seconds, even when the page is closed. It reuses unchanged model lists and updates the timestamp in the index. If the directory is read-only or the gateway is unavailable, you can still pause protection and preserve saved choices. If Magpie has disabled your saved backup, choose another model or local folding before resuming protection.

## Limitations

- **Provider counting.** Each distinguishable protected window and provider gets its own Responses or Chat Completions `prompt_cache_key`, or Messages `metadata.user_id` JSON `session_id`, including on its first request. The ID persists across restarts and changes after fallback compaction. A matching summary saved by an older release receives an ID on its next use. An opaque `user_id` is preserved. The local 200-request tests counted these body fields. A service that counts by an HTTP session header, account or another identifier may keep its original count after compaction. The plugin has no write access to those headers.
- **Antigravity.** Native compaction and the desktop UI have not been verified. Fallback compaction works independently of the client reacting to the usage signal. Requests without distinguishable session or branch information can share a count when their initial history matches. Chat Completions groups and bare model aliases pass through without protection because Magpie 0.1.5978 drops the selected-provider report from its streaming completion callback. Choose a direct `provider/model` to enable protection.
- **Raw passthrough.** In Magpie 0.1.5733, a local `passthrough: true` provider lost the client's `?beta=true`, session header and original JSON layout while this plugin was loaded. This also happened when only another provider was selected and when protection was paused on the plugin page. If a provider requires raw passthrough, disable this plugin in Magpie's plugin manager. Other active middleware can also affect passthrough. [Magpie plugin documentation](https://usemagpie.ai/docs/zh/plugins)
- **Early upstream rejection.** In the tested Codex executor, a subagent that received an early HTTP 400 session-limit error stopped. Claude Code recovered from the tested Messages error after translation into a context error. Other status codes and streaming errors can behave differently.
- **Client and model limits.** History available only as encrypted compaction data requires a compatible native compaction path. An exhausted retry budget or a summary model with insufficient context can stop the task. Live upstream counting, real-model summary quality and the complete desktop GUI and Cowork VM workflows remain unverified.

## Validation

Version 0.1.4 adds Chat Completions coverage through isolated Magpie on Windows and a local upstream that rejects the 101st request for one session ID. Chat-to-Responses and Chat-to-Chat each complete 200 scripted requests, including streaming and non-streaming replies and parallel tool results. Responses and Messages retain their 200-request coverage. Version 0.1.3 also exercised a Codex subagent completing 102 image reads and a Claude Code subagent completing 102 file reads. Each used separate session IDs from its parent and delivered its final result to the parent. [Validation record](VALIDATION.md)

```sh
npm test
npm run test:host
```

The host test uses isolated home and configuration directories, temporary ports and local upstreams. Its artifacts are under `.sandbox/`. Set `ROUND_GUARD_MAGPIE` and `ROUND_GUARD_BUN` to override the executable paths. Set `ROUND_GUARD_CODEX=1` or `ROUND_GUARD_CLAUDE=1` to include a client executor. Override its path with `ROUND_GUARD_CODEX_BIN` or `ROUND_GUARD_CLAUDE_BIN`.

## License

[MIT License](LICENSE) | [Third-party notices](THIRD_PARTY_NOTICES.md)
