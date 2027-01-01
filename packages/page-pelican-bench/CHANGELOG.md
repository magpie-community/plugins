# Changelog

## 0.2.8

- Allow `http://wails.localhost` in `frame-ancestors` on Windows only, where it is Magpie's window. On macOS and Linux that name is any page's, so only `wails:` is sent there.

## 0.2.7

- Allow Magpie desktop (`wails:`, `http://wails.localhost`, `https://wails.localhost`) and local loopback hosts in `frame-ancestors` so the page renders inside the Magpie desktop window instead of appearing blank.
- Include the bound loopback origins alongside `'self'` in UI CSP resource directives (`script-src`, `style-src`, `img-src`, `connect-src`, `frame-src`) so WebKit sandboxed opaque-origin frames can load assets and call local APIs.

## 0.2.6

- Show the gatewayKeyName configuration error when listing models or starting a run.

## 0.2.5

- Default to neutral Chat Completions with optional neutral Responses mode; both use a fixed Pelican User-Agent and emit no Codex identity metadata or configurable User-Agent.
- Migrate the previous `requestMode: "codex"` setting to neutral Responses at both plugin and gateway entry points; ignore the old UA value without touching saved monitor data.
- Add exact enabled `gatewayKeyName` selection, explicit environment-key priority and a disclosed legacy first-enabled fallback.
- Bypass environment proxies for loopback gateway calls and cover proxy-enabled offline tests.
- Keep awaited retry timers referenced so a pending startup/handover wait cannot exit an otherwise idle Node event loop; combine cancellation signals without requiring APIs missing in Node 20.0.
- Await each shutdown barrier before releasing the listener, drain this listener's connections, and cover delayed persistence plus stale-page-token rejection with deterministic regressions.
- Clarify local binding, quota use, hourly theoretical schedule volume and manual retry costs.

## 0.2.4

- Introduced Responses SSE/JSON parsing and usage normalization; 0.2.5 retains the parser as an optional neutral request mode.
- The historical `requestMode: "codex"` selection migrates to neutral Responses in 0.2.5; its former identity and User-Agent customization are not retained.
- Preserve monitor settings, deadlines, history and retained artwork during the request-mode migration.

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
