# one hundred rounds

A Magpie plugin for long Codex and Claude Code tasks. On the providers you select, it signals the client to compact its conversation at an estimated **95 requests**. If the client keeps sending the old history, the plugin can summarize it at **97 requests**. Both main conversations and subagents can use it.

## Setup

Add the repository in Magpie's plugin manager or install it from the command line.

```sh
magpie plugin add github:xinxinxiaoxin/one-hundred-rounds
```

Open **one hundred rounds** in the sidebar, select the providers to protect, and save. The selection starts empty. Each selection covers that provider's current and future conversation models when the client uses OpenAI Responses or Anthropic Messages. The page reads provider names and IDs with Magpie's `providers:list` permission.

Leave **Backup summary model** set to **Follow the current model** to summarize with the current model, or choose an installed Magpie model from the searchable, provider-grouped list. The local catalog is read without accessing account credentials. The chosen model receives the conversation content needed for the summary and can incur usage charges. It can also handle eligible native compaction requests on direct routes. Ordinary task requests keep their original routing.

## When a conversation gets long

The plugin estimates requests from the window's recorded attempts and the assistant replies in the history. Continuing after a tool result counts as another request. Several tools requested in one assistant reply count as one reply. Magpie's internal routing retries can make the upstream count differ from the estimate.

- **At 95**, the plugin raises the usage value sent to the client to prompt native compaction (`total_tokens` for Responses, `input_tokens` for Messages). The client may display this value. Magpie records the usage reported by the upstream.
- **At 97**, fallback compaction replaces the older history with a summary and keeps at least the most recent 12 messages or items. It retains system and developer instructions and extends the retained history when needed to keep tool calls with their results. Later requests can reuse the summary while their original history prefix matches.
- **After compaction**, the plugin counts from the retained history. A client that starts a new context window can continue the task in the same visible conversation. Subagents with distinguishable windows have separate counts. For Claude Code forks, the parent's agent-tool call ID can distinguish children with identical assignments. When the client omits branch information, matching tasks can share an initial estimate until a distinct tool call appears.
- **When work resumes mid-conversation**, available assistant replies in the request history contribute to the initial estimate. A handoff that starts with only a continuation summary cannot recover requests absent from the client's history.

## Routing and retries

For a directly selected `provider/model`, a slow summary can continue in the background for up to three minutes. If it outlasts the request hook, the client receives HTTP 503. A retry can pick up the same summary. On two consecutive summary failures, the plugin returns HTTP 400 with the reason. The client can try again after a minute or after the backup model changes.

For `group/...` requests, Magpie chooses the provider during routing. When a selected member returns a successful reply with usage near the threshold, the plugin can prepare a summary of the history it received. Only that member can use the summary, and only on matching history. Group requests can proceed with full history when a member is new, its summary is pending or failed, or routing switches to a different member.

## Local data and pausing

Magpie's configuration directory contains `round-guard/state.json`, under `~/.config/magpie` by default or `$XDG_CONFIG_HOME/magpie` when set. It holds per-window counts, summary text and history-prefix digests. Summaries can include private task content. The store retains up to 512 recent windows when idle.

Turning off protection on the plugin page, or deselecting a provider, lets Magpie forward the history supplied by the client again. A long task can then reach the provider's limit. When protection resumes, a saved summary can be reused if the history still matches.

The provider selector starts collapsed, shows the saved selection, and offers search in a scrollable list. The backup model picker reads Magpie's local model catalogs through a plugin service bound to `127.0.0.1:3496`. Magpie Web proxies that service for remote browsers. Its model endpoint returns model IDs and names, and requires a local page token stored in `round-guard/page-token`. Set the plugin option `pagePort` to another free port if needed. Provider selections and the backup model continue to use Magpie's own options storage.

## Limitations

- **Provider counting.** The initial window uses the client's session metadata. After a successful fallback summary or a recognized new native window, the plugin can supply a new Responses `prompt_cache_key` or Messages `metadata.user_id` JSON `session_id`. An opaque `user_id` is preserved. The local 200-request tests counted these body fields. A service that counts by an HTTP session header, account or another identifier may keep its original count after compaction. The plugin has no write access to those headers.
- **Raw passthrough.** In Magpie 0.1.5733, a local `passthrough: true` provider lost the client's `?beta=true`, session header and original JSON layout while this plugin was loaded. This also happened when only another provider was selected and when protection was paused on the plugin page. If a provider requires raw passthrough, disable this plugin in Magpie's plugin manager. Other active middleware can also affect passthrough. [Magpie plugin documentation](https://usemagpie.ai/docs/zh/plugins)
- **Early upstream rejection.** In the tested Codex executor, a subagent that received an early HTTP 400 session-limit error stopped. Claude Code recovered from the tested Messages error after translation into a context error. Other status codes and streaming errors can behave differently.
- **Client and model limits.** History available only as encrypted compaction data requires a compatible native compaction path. An exhausted retry budget or a summary model with insufficient context can stop the task. Live upstream counting, real-model summary quality and the complete desktop GUI and Cowork VM workflows remain unverified.

## Validation

The 0.1.2 settings page was exercised in isolated Magpie Web with 43 providers and 1,203 models. Provider filtering, model selection, persistence, and preservation of a saved model missing from the catalog were checked. Dark layouts were inspected at 1,100, 600, and 420 pixels. The local page service also has tests for catalog compatibility, access checks, and host restarts that temporarily retain the previous port.

The 0.1.1 preview was exercised with Magpie 0.1.5733 on Windows. Each protocol completed 200 scripted requests. A Codex subagent completed 102 successful image reads and a Claude Code subagent completed 102 successful file reads. Both compacted during the run and delivered their unique results to their parents. The tests used local scripted upstreams. [Validation record](VALIDATION.md)

```sh
npm test
npm run test:host
```

The host test uses isolated home and configuration directories, temporary ports and local upstreams. Its artifacts are under `.sandbox/`. Set `ROUND_GUARD_MAGPIE` and `ROUND_GUARD_BUN` to override the executable paths. Set `ROUND_GUARD_CODEX=1` or `ROUND_GUARD_CLAUDE=1` to include a client executor. Override its path with `ROUND_GUARD_CODEX_BIN` or `ROUND_GUARD_CLAUDE_BIN`.

## License

[MIT License](LICENSE) | [Third-party notices](THIRD_PARTY_NOTICES.md)
