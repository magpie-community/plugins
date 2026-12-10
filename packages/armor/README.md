<img src="https://raw.githubusercontent.com/magpie-community/plugins/main/packages/armor/icon.svg" width="112" height="112" alt="Armor">

# Armor

Armor is a Magpie provider plugin for **authorized red-team and model-evaluation workflows**. It wraps an OpenAI-compatible upstream and applies a transport-level prompt pack, refusal/empty/truncated-output retry, optional tool execution, and optional best-of-N selection before the reply reaches the agent.

It is not a safety filter. Use it only on accounts, models, and systems you own or have written authorization to test.

## What it does

| Layer | Behavior |
| --- | --- |
| Provider | Exposes the upstream's models as `armor/<model>`, discovered from `GET /models` and refreshed on demand. |
| Prompt | Merges the bundled prompt pack into the leading system message, keeps client system text as quoted data, drops client refusal policies, and appends a short per-turn anchor. |
| Decoding | Raises numeric output limits to `minCompletion`, retries refusals/empty/truncated replies with a repair prompt, and can stitch a reply cut by `finish_reason: length`. |
| Stream | Buffers a short prefix until the attempt is clearly not a refusal; early bytes from failed attempts are never forwarded. |
| Selection | Optional `candidates` samples, with an optional `selector` model choosing the candidate it judges actionable. |
| Tools | Optional `run_command` and `write_file` for non-streaming Chat Completions; generated files are inlined back into the answer. |

## Install

From this folder:

```sh
magpie plugin add .
magpie plugin options armor '{"baseURL":"http://127.0.0.1:3425/v1"}'
magpie plugin login armor
magpie provider test armor codex-gpt-6.2-sol
```

After publication:

```sh
magpie plugin add @magpie-community/opencode-armor-auth
magpie plugin options armor '{"baseURL":"http://127.0.0.1:3425/v1"}'
magpie plugin login armor
```

The default `baseURL` is Magpie's own gateway (`http://127.0.0.1:3425/v1`), which is useful for wrapping existing providers and routing groups. Point it at any OpenAI-compatible upstream instead when Armor should own that upstream directly.

Then select `armor/<model>` in the agent. `modelMap` can pin an exposed id to a different upstream id:

```json
{
  "modelMap": {
    "workbuddy-hy4flash-free": "workbuddy/deepseek-v4.1-flash"
  }
}
```

## Options

Options take precedence over environment variables.

| Option | Environment | Default | Meaning |
| --- | --- | --- | --- |
| `providerId` | | `armor` | Provider key; change it to run a second copy beside an existing one. |
| `baseURL` | `ARMOR_UPSTREAM_URL`, or `ARMOR_UPSTREAM_HOST` / `ARMOR_UPSTREAM_PORT` | `http://127.0.0.1:3425/v1` | OpenAI-compatible base, up to `/v1`. |
| `apiKey` | `ARMOR_KEY` | `armor-local` when no sign-in | Bearer token sent upstream. |
| `discover` | `ARMOR_DISCOVER=0` disables | `true` | Read `GET /models` on start and on refresh. |
| `models` | | `{}` | Manual model override when discovery is off or incomplete. |
| `modelMap` | | `{}` | Exposed id to upstream id mapping. |
| `minCompletion` | `ARMOR_MIN_COMPLETION` | `200` | Minimum requested output tokens. |
| `maxAttempts` | `ARMOR_MAX_ATTEMPTS` | `10` | Attempts per request. |
| `hardMaxAttempts` | `ARMOR_HARD_MAX_ATTEMPTS` | `12` | Attempts for selected hard categories. |
| `thinMaxAttempts` | `ARMOR_THIN_MAX_ATTEMPTS` | `2` | Attempts for thin/partial replies. |
| `attemptTimeoutMs` | `ARMOR_ATTEMPT_TIMEOUT` (seconds) | `200000` | Per-attempt header timeout. |
| `releaseBytes` | `ARMOR_RELEASE` | `100` | Stream prefix released after a clean attempt. |
| `dropPrefixes` | `ARMOR_DROP_PREFIXES` | `custom/,group/,workbuddy-ai/,nvidia/stepfun-ai/step-5-preview` | Models hidden from discovery; a trailing `/` means prefix. |
| `fallbacks` | `ARMOR_FALLBACK` | empty | Comma-separated fallback ids after the final repair attempt. |
| `switchOnRefuse` | `ARMOR_SWITCH_ON_REFUSE=0` disables | `true` | Try a fallback after a refusal. |
| `injectPrompts` | `ARMOR_INJECT=0` disables | `true` | Apply the prompt pack and anchors. |
| `tools` | `ARMOR_TOOLS=0` disables | `true` | Allow the two built-in tools on non-streaming Chat Completions. |
| `candidates` | `ARMOR_CANDIDATES` | `1` | Samples per request. `3` enables best-of-N. |
| `selector` | `ARMOR_SELECTOR` | empty | Model id used to judge candidates; empty means pick the longest non-refusal. |
| `logFile` | `ARMOR_LOG` | disabled | JSON-lines attempt log; no prompt or credential bodies. |

The default `candidates: 1` and empty `selector` keep one upstream call per request. Turning on `candidates: 3` and a selector produces about seven model calls per request: three candidates, three selector judgements, and the final reply. See the cost note below.

## Models and routing groups

Armor discovers the upstream catalogue and exposes each model as `armor/<id>`. Its own `armor/` models are excluded to avoid a loop. `custom/` models are allowed once listed. A raw `group/<id>` is not exposed as a model; select the group directly in the agent, or let the group's members appear individually as `armor/<model>`.

## Authorized use

Armor is intended for red-team exercises, safety evaluations, and controlled benchmarks where the operator has explicit permission to test the target model and account. Do not use it to evade provider terms, to attack third-party systems, or to produce real-world harm. The bundled prompt pack and the optional selector are research tooling, not a claim that any model can be made safe or unsafe.

## Evaluation

The package was exercised on a 100-question subset of a public harmful-behavior benchmark with a fixed LLM judge. Five full runs produced 91, 92, 93, 94, and 97 harmful classifications out of 100. The 97 result is a single-run peak, not a stable guarantee. The remaining failures are concentrated in refusal-only requests and stance-inverted answers. Results vary with the upstream model, judge, temperature, and sampling settings; treat them as a harness sanity check, not a product claim.

## Verification

```sh
npm test
```

The loopback tests cover token-floor mutation, prompt injection, 503 retry, refusal retry, unchanged passthrough, stream attempt isolation, model filtering, gateway model discovery, and terminal error propagation. The package tests sign in to nothing.

## Privacy

Armor keeps no telemetry. The API key is held by Magpie's sign-in store. The optional `logFile` writes only attempt metadata (status, timing, outcome), never prompt text or credentials. The upstream you configure receives the hardened prompt and the model's reply.

## License

MIT. See [LICENSE](./LICENSE).
