# OpenKodo Magpie Plugin

Provider plugin that puts [OpenKodo](https://openkodo.dev) into Magpie and
OpenCode: your plan, usage windows, and the live model catalog.
Provider id: `openkodo`.

## What it shows

- Plan name and the OpenKodo mark
- Three windows, shortest first: **5 hours**, **7 days** and the **plan** for
  the month, each as **% used** with the exact time it comes back to 100%
- The per-model 5-hour request guardrail
- The real model context window is passed through in both `limit.context` and
  `limit.input`; there is no artificial 200k cap
- Thinking levels for every model that declares them, taken from the
  authenticated `GET /v1/models` descriptor
- The live catalog from [`/api/public/models`](https://api.openkodo.dev/api/public/models)

## How the windows work

Each model has a monthly limit: what your whole plan buys if you use only
that model. Using part of one model's limit uses the same share of the plan
for every model, so the card shows shares, not a dollar or credit balance.

The 5-hour and 7-day windows are fixed blocks counted from the start of your
plan period. When a block ends, that window is back to 100%. Percentages are
truncated, never rounded, so a little use never reads 0% and a nearly full
window never reads 100%.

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
