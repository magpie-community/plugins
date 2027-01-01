# Gemini Decision for Magpie

A provider exposing Google's native **Gemini Decision 2** (and Decision 1) through Magpie's
**System One** interface (the OpenRouter Decisions schema). Use it as a
chat routing group's classifier or as a member of a decision-model group
with other System One providers.

**Provider id:** `gemini-decision`. **Models:** `gemini-decision/gemini-decision-1` (default), `gemini-decision/gemini-decision-2` — see [Default model](#default-model).

> **Do you even need this plugin?** Recent magpie already decides with
> `gemini-decision-2` and `gemini-decision-1` natively for any Google AI
> Studio key on the `google` preset — same Decisions API wire, noul descriptions and audio support.
> Install this plugin when you want decisions on a **separate key or
> project** from your chat traffic: a dedicated free-tier project with its
> own 200 RPM / 10k RPD quota, several pooled keys for failover, or a
> concurrency cap just for decisions, without touching the google preset's
> accounts.

Magpie already speaks System One for compatible decision providers. Google
uses a different endpoint and a few different field shapes, which this
plugin converts. The plugin calls
`POST https://generativelanguage.googleapis.com/v1beta/decisions` and
returns native probabilities — output tokens are always zero.

## Install and sign in

From the npm registry:

```sh
magpie plugin add @magpie-community/opencode-gemini-decision-auth
magpie plugin login gemini-decision
```

From a source checkout of this repository:

```sh
magpie plugin add ./packages/gemini-decision
magpie plugin login gemini-decision
```

Sign in with a Google AI Studio API key. Note that the
Decisions API is rolled out per Google Cloud project — some projects
report a zero quota; test a fresh key with one direct curl before adding
it. Register several keys in magpie for failover and pooling. Per
[Google's rate-limit documentation](https://aistudio.google.com/docs/rate-limits#gemini-decision),
the free tier allows 200 requests/minute and 10,000 requests/day
(Tier 1: 1,500 RPM, 50,000 RPD; higher tiers scale further), and input
tokens are free of charge on the free tier — the paid tier is $0.10
per 1M input tokens, with zero output tokens either way. Limits apply
per project, not per key.

### Credentials and compatibility

The plugin receives the selected account's API key from the host's
`getAuth` callback on every request; account/key rotation, failover and
sign-out are handled by magpie, not by this plugin. Keys are kept by the
host (`plugin-auth.json`, permissions 0600).

The plugin is a single zero-dependency ESM file (`index.mjs`) in the
OpenCode 1.x plugin shape that magpie's host runs. It is a decision
provider: ordinary chat clients never see its model; consumers call
`POST <gateway>/v1/systemone` explicitly.

## Use System One

Send this request to `http://127.0.0.1:3425/v1/systemone`:

```json
{
  "model": "gemini-decision/gemini-decision-2",
  "state": "Customer support ticket: my card was charged twice.",
  "questions": {
    "department": {
      "type": "choice",
      "instructions": "Which department should handle this ticket?",
      "criteria": {"billing": "Payments and refunds", "technical": "Product bugs"}
    },
    "urgent": {"type": "noul", "instructions": "Is this blocking the customer right now?"},
    "severity": {
      "type": "score",
      "instructions": "How severe is the issue?",
      "criteria": ["Cosmetic", "Workaround exists", "Fully blocked"]
    }
  }
}
```

## Protocol conversion

The OpenRouter Decisions schema and Google's native schema share the same
question primitives (`noul`/`choice`/`score`) and answer shapes. The
plugin only bridges these differences:

| System One (OpenRouter) | Gemini Decisions API | Plugin handling |
| --- | --- | --- |
| `state` (string) | `input` | Passed as-is |
| `state` (object) | `input` | JSON-serialized into a text block |
| `state` array of strings and media parts | `input` content blocks | Strings become text blocks; `image_url`, `input_audio`, `video_url` and `input_file` parts become native `image`/`audio`/`video`/`document` blocks (data URLs split into bytes + mime type; https URLs passed as `uri`; `detail` maps to `resolution`; a known audio `format` maps to a mime type, unknown ones carry none). `document` blocks are PDF-only like Google's API: inline text-like files (csv/txt/md/html/json/xml) decode into text blocks, and non-PDF file URLs are dropped because Google would reject them anyway |
| `assets` media map | (no equivalent) | Entries are resolved into blocks wherever `state` references their key (plain string or `{"type":"asset"}`); the field itself is dropped |
| noul `criteria` `{true, false}` | `{true_description, false_description}` | Keys renamed |
| criteria value `null` (self-explanatory option) | empty string | Converted |
| Question keys like `tool:Agent` | keys must match `[A-Za-z0-9_-]{1,64}` | Illegal characters become `_` (collisions get a numeric suffix); answer keys are restored to the originals in the response — fully transparent |
| Model name | `gemini-decision-<n>` | Provider prefix and `models/` stripped; any other name becomes the [default model](#default-model) |
| `Authorization: Bearer` | `x-goog-api-key` | Swapped by the loader |

Google answers `usage.total_input_tokens`; the response is re-serialised
so magpie sees `usage.input_tokens`/`output_tokens`, and answer keys are
restored to their originals when a question key needed sanitizing. Status
codes, error bodies and headers are forwarded untouched; a `401` adds
`X-Magpie-Sign-In: expired` so magpie marks the account. Nothing is
logged: no request bodies, no states, no keys.

### Not supported

- **`box` questions** (visual object localization): Google's Decisions API
  has no box question type. Requests containing one are rejected upstream
  with a 400.
- `output_modalities` other than decisions: the model generates zero text.

## Default model

A request that names a `gemini-decision-<n>` model always goes to that model.
For one that names none (or an unknown name), the model is picked in this order:

1. **Package option `defaultModel`** — set with
   `magpie plugin options gemini-decision '{"defaultModel":"gemini-decision-2"}'`
   or Plugins › Installed → Options. Only a `gemini-decision-*` value is used;
   anything else is ignored.
2. **Plugin options switch `use_latest_decision`** in the provider editor:
   - **On**: the newest `gemini-decision-<n>` in the fetched model list
     (highest number; `gemini-decision-2` until a list has been fetched).
     A later `gemini-decision-3` from Google is picked up after one
     *Fetch models*, with no plugin update.
   - **Off** (default): `gemini-decision-1`.
3. Otherwise `gemini-decision-1`.

## Models and limits

> **Switching 1 → 2 is not a drop-in swap for thresholds.** Decision 2's
> `noul` spans the full [0, 1] range (Decision 1 clamps to 0.01–0.99), and
> its `score` confidence is spread-aware instead of the top level's
> probability. Re-tune classifier cutoffs on your own labelled traffic
> (Google's [calibration and migration notes](https://aistudio.google.com/docs/decisions-api#calibration-migration)).
> Requests that name `gemini-decision-1` explicitly keep going to Decision 1.

Two models, same price and limits: `gemini-decision-2` (released 2026-12-15: more accurate, ~40% lower latency) and `gemini-decision-1` (context 262,144 tokens, input text,
image, audio, video and PDF documents; input costs $0.10 per 1M tokens
on the paid tier and is free of charge on the free tier).
[Google's rate limits](https://aistudio.google.com/docs/rate-limits#gemini-decision)
are per project: free tier 200 RPM / 10,000 RPD, Tier 1 1,500 RPM /
50,000 RPD, Tier 2+ unlimited RPD.
Free-tier traffic may be used by Google to improve its products — don't
send sensitive data on it.

## Testing

```sh
node test/run.mjs
```

54 cases run against a local mock upstream (no network, no real key):
config registration including model facts (context window, cost,
modalities), state conversion, model normalization, noul criteria key
mapping, null-criteria fallback, question-id sanitizing round-trips
(including collisions and the 64-character limit), usage mapping, media
and assets conversion (PDF-only documents, unknown-audio mime omission),
the live models hook (provider-hook id, pagination, `models/` prefix
stripping, decision-model filtering, host-signal cancellation and the
10-second timeout), the removed `GEMINI_DECISION_BASE_URL` environment
override, auth header, error passthrough, 404 for unknown paths, and the
export contract.

## License

MIT.
