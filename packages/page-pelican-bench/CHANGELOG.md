# Changelog

## 0.2.4

- Default generation to a single-turn Codex-style HTTP/Responses request, including developer/user input, explicit no-tool streaming parameters, Codex originator and a transparent configurable compatibility User-Agent.
- Give every model call and manual retry an independent session/thread ID; keep credentials on the server and leave vendor protocol conversion to Magpie.
- Parse Responses SSE and JSON, normalize token usage and deduplicate text snapshots; require a successful terminal event and reject errors, incomplete output and refusals.
- Keep an explicit `requestMode: "chat"` for legacy services, with no silent protocol fallback or automatic retry; show the active request mode on the page.
- Preserve existing monitor settings, deadlines, history and retained artwork. This is protocol compatibility, not execution of an official Codex CLI or local tools.

## 0.2.3

- Raise the minimum scheduled-check interval to one hour and explicitly warn about automation restrictions, rate limiting and account suspension/bans next to the cost confirmation.
- Migrate previously valid sub-hour persisted schedules to one hour without losing model selection, history or retained artwork, and never run an immediate catch-up check.
- Cooperatively retire an older pelican service during overlapping Magpie hosts using a private local capability; cancel its active round and settle monitor writes before releasing the listener.
- Stop this plugin's listener, bind retries and scheduler when its host stdin ends, without exiting the shared host or affecting other plugins.
- Restore persisted monitor state only after acquiring the port, fence out older waiting instances, and make shutdown idempotent and cancellable.
- Exclude tests from the installable community package while keeping all regression sources in the repository.

## 0.2.2

- Persist each model's latest complete pelican artwork alongside its health record, with authenticated on-demand preview and an 8 MiB total storage bound.
- Preserve the last complete artwork when a later scheduled check fails; raw non-artwork output remains transient.

## 0.2.1

- Add retry for one failed model or all retryable results while preserving successful results.
- Add an opt-in scheduled monitor with independent model selection, persistent summaries, and explicit cost confirmation.
- Classify common upstream failures without echoing raw upstream response details.
- Keep the page service waiting through Magpie plugin-host handover and retry transient startup errors.

## 0.1.1

- First native Magpie page release.
- Add model selection, concurrent generation, and isolated HTML/SVG previews.
