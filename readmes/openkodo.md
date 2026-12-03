# OpenKodo Magpie Plugin

Provider plugin that puts [OpenKodo](https://openkodo.dev) into Magpie and
OpenCode: plans, credits, usage windows, and the live model catalog.
Provider id: `openkodo`.

## What it shows

- Plan name and the OpenKodo mark
- Three rolling spend windows, shortest first: **5 hours**, **7 days**, and the
  **monthly** pool — each with the amount used, the cap, and when it frees up.
  These are **plan credits**, not dollars.
- The per-model 5-hour request guardrail
- Early compaction: `limit.input` is 200k even for 1M-context models, so an
  agent compacts before a single prompt eats a large share of the 5h cap
- Thinking levels for every model that declares them, taken from the
  authenticated `GET /v1/models` descriptor
- The live catalog from [`/api/public/models`](https://api.openkodo.dev/api/public/models)

The 5-hour and 7-day windows are enforced by OpenKodo, not decoration:
Go is $25 / 5h and $50 / 7d, Pro is $50 / 5h and $100 / 7d. Reset times are
rolling — the cap frees up when the oldest spend in the window ages out — so
they move as new requests arrive.

## Plan credits

Plans give a credit pool: Go 100, Pro 250, Max 1,250. The 5-hour, 7-day and
monthly windows in the card are **plan credits**, not dollars.

The 5-hour window also estimates **how many requests are left** at your recent
average credit per request. If that number is small, compact the conversation
or switch to a lighter model rather than topping up. Large prompts consume
credits much faster than small ones.

## Install

From the magpie plugin store, search for **OpenKodo**.

From a checkout:

```bash
pnpm add openkodo
```

## Sign in

Paste an OpenKodo API key from **Console → API keys**. Keys start with
`ok_live_`. The plugin validates the key against
`https://api.openkodo.dev/api/plugin/usage`; it never stores anything except
the key itself, and it never creates keys, changes plans, or spends credits.

## Provider

- Base URL: `https://api.openkodo.dev/v1`
- SDK: `@ai-sdk/openai-compatible`
- Models: fetched live, with a bundled fallback for offline starts

## Development

```bash
npm test             # unit tests, no network
npm run check:public # release gate: no credentials, backend details or pricing internals
npm run pack:check   # public-surface check + what would be published
```

The tests stub `fetch`, so they never use a real API key.

See [PUBLISHING.md](./PUBLISHING.md) for the private denylist and the release
checklist.

## License

[MIT](./LICENSE)
