# SubQ

SubQ ([subq.ai](https://subq.ai)) with your API key, in
[OpenCode](https://opencode.ai) and [magpie](https://usemagpie.ai). SubQ serves an
OpenAI-compatible API at `https://api.subq.ai/v1`, one key signs every request, and
this plugin makes its chat models reachable like any other provider's — several
accounts, fallback, usage and the rest.

**Provider id:** `subq`

## Sign-in

A SubQ API key from the [API keys page](https://console.subq.ai/api-keys) of the
SubQ console. It is saved as `{ "type": "api", "key": "…" }` in OpenCode's
`auth.json` and magpie's `plugin-auth.json` (mode 600). A key SubQ refuses (HTTP
401 `invalid_api_key`) marks the account for sign-in again.

## Models

The Savant line of the account's catalog, from `GET /v1/models`, which is also
[captured here](testdata/models.json). Snap is **not** listed: Snap answers the
[Decisions API](https://docs.subq.ai/endpoints/decisions-api/) (`POST /v1/systemone`),
which is not OpenAI-compatible, and asked for a completion it returns `400`

```
Model 'subq-snap-1.2' does not support completions requests.
```

Limits and names are the documented ones
([docs.subq.ai/using-the-api/models](https://docs.subq.ai/using-the-api/models/)),
and prices are SubQ's list prices for the Savant family
([subq.ai/pricing](https://subq.ai/pricing)), the same for every version.
The 4M context is the models page's; the 128,000-token output is SubQ's own split
of it, from the VS Code setup on
[docs.subq.ai/cookbook/coding-agents](https://docs.subq.ai/cookbook/coding-agents/)
(`maxInputTokens` 3,872,000 + `maxOutputTokens` 128,000):

| Model | Context | Output | Effort | Input / cached / output per 1M |
| --- | --- | --- | --- | --- |
| `subq-savant-1.4` | 4M | 128,000 | `low` / `high` / `max` | $0.10 / $0.01 / $0.50 |
| `subq-savant-latest` | 4M | 128,000 | `low` / `high` / `max` | $0.10 / $0.01 / $0.50 |

`-latest` moves to the newest version as SubQ releases one. A Savant version the
docs don't list yet is still offered, at Savant's price with unknown limits: an
understated window makes an agent compact early, an overstated one turns a request
into a `400 context_length_exceeded`. Every Savant model reasons, calls tools and
reads images (text output only), which is what the rows say.

## What it sends

Savant always reasons before it answers and always samples at temperature `1`, and
SubQ answers a request that breaks its rules with `400`, before the key is even
looked at. The plugin's `fetch` rewrites what an agent sends into what SubQ takes:

| The agent sends | SubQ gets |
| --- | --- |
| `temperature: 0.2` | nothing (the model samples at `1`; `1` itself is kept) |
| `reasoning_effort: "none"` / `"minimal"` | `"low"` — reasoning cannot be turned off |
| `reasoning_effort: "medium"` / `"xhigh"` | `"high"` / `"max"` |
| `reasoning: { effort: … }`, `reasoning: { enabled: false }` | `reasoning_effort` (`"low"` when disabled) |
| `max_completion_tokens: 9000` | `max_tokens: 9000` |
| `logprobs`, `top_logprobs`, `logit_bias`, `audio`, `web_search_options`, `functions`, `function_call`, `modalities` | **as sent** — SubQ accepts their empty forms and answers a real value with a `400 unsupported_parameter` that names the field |
| `tool_choice: "required"`, or a named function | `"auto"` — a call can be allowed or refused, never forced, and the model's tools stay |
| more than 4 stop sequences, or any over 256 characters | the first four kept, the long ones dropped rather than cut |
| `store: false` | nothing (`store` is not a field of this endpoint; conversation state is the Responses API's) |

Legacy tools are never lost. A client that still sends `functions` or
`function_call` gets SubQ's own refusal, which names the field — `functions is
deprecated and not supported. Use tools and tool_choice.` — instead of a model
that quietly answers as if it had no tools. A real `logit_bias`, `audio` or
`web_search_options` is refused the same way, rather than served without what was
asked for. The current `tools`/`tool_choice` pair goes through untouched, apart
from a `tool_choice` that names or requires a function. `response_format` is
passed through too: a JSON Schema is what SubQ documents, and anything else is
SubQ's to answer rather than this plugin's to rewrite.

`max_tokens` caps the answer **and** the reasoning together, so a small cap can
come back `200` with `content: null` and `finish_reason: "length"`: retry with a
higher cap or a lower effort. SubQ recommends leaving it above 16,000, or unset.

## Reasoning

SubQ returns the model's reasoning in `reasoning`, a field of its own that
`@ai-sdk/openai-compatible` doesn't read (it reads `reasoning_content`), so an
answer is rewritten with `reasoning_content` beside it — on the message, and on
every streamed delta before the `content` deltas. `reasoning` stays where SubQ put
it, and nothing else in the answer is touched.

## Usage and the balance

SubQ bills a **prepaid credit balance** per request and publishes nothing that
reads it: the wallet endpoint behind the console
(`https://platform.api.subq.ai/v1/organization/wallet`) wants the console's own
session, an Auth0 access token with `X-Organization-Id`, not an API key — a SubQ
API key there answers `401 Unauthorized`, and `api.subq.ai` has no balance route
of its own. So the card can't show a number it can't read.

What it shows instead:

- the plan, **Pay as you go**;
- a **Balance in the console** button, which opens
  [console.subq.ai/billing](https://console.subq.ai/billing) in your browser —
  the credit balance is also on the console's Overview page, and the invoices and
  top-ups on Billing. magpie shows the button where it shows its own cards'
  buttons (the Usage page, the menu bar panel, `magpie quota`, and
  `magpie quota action subq balance`); OpenCode has no card buttons and shows
  none.

The usage hook itself checks the key, by reading `GET /v1/files?limit=1`, which
answers `401` to a key SubQ refuses and costs nothing. An empty balance answers
`402 insufficient_credits` on the next request, which magpie passes on as the
vendor sent it.

SubQ's documented defaults for Savant are 250 requests a minute, 5.5M tokens a
minute and 10 concurrent requests, counted per organization across all of its
keys, so the package asks magpie for 4 concurrent requests an account.
`GET /v1/models` answers without a key too, so the list is the catalog rather
than one key's; a model a key may not use answers `403 model_not_allowed` on the
request, which fails over like any other refusal.

## Not served here

- **Snap and the Decisions API.** Snap returns typed decisions with probabilities,
  not completions; magpie's decision providers are the place for that, and this
  plugin is a chat provider.
- **The Responses API and its web search.** It is stateful (`previous_response_id`,
  conversations) and this provider speaks chat completions, so every request sends
  the whole conversation as SubQ documents it.
- **Files by `file_id`.** Uploaded files are for the Responses API; images travel
  inline, as `image_url` data URIs, which is the one file part
  `@ai-sdk/openai-compatible` sends.

## Development

    bun test packages/subq
    bun scripts/check.mjs subq

`testdata/models.json` is the catalog as `GET https://api.subq.ai/v1/models`
answered it on 2026-12-03 (that endpoint answers without a key). The restricted
parameters were checked against the live API on the same day: a temperature other
than `1`, `reasoning_effort: "none"`, `reasoning.effort: "none"`,
`reasoning.enabled: false` and a Snap id on `/chat/completions` are `400`s
returned before authentication, while `minimal`, `medium`, `xhigh` and `max` are
accepted.
