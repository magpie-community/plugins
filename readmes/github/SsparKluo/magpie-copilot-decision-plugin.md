# magpie-copilot-decision-plugin

GitHub Copilot for [magpie](https://usemagpie.ai) and OpenCode: the community
plugin's chat models, sign-in and quota, **plus Copilot's decision models** as
a magpie System One decision provider — one sign-in, one quota card.

A fork of [`@magpie-community/opencode-copilot-auth`](https://github.com/magpie-community/plugins/tree/main/packages/copilot)
(MIT) with the decision models added; the same change is offered upstream, and
once that is merged this repository can be retired for the community package
without signing in again (both serve the provider id `github-copilot`).

| Model | Endpoint on the Copilot API | Wire |
| --- | --- | --- |
| `github-copilot/microsoft-decision-1-1` | `POST /v1/systemone` | the System One schema magpie speaks, passed through |
| `github-copilot/gpt-6-luna-decisions` | `POST /v1/decisions` | OpenAI's native Decisions API, translated both ways |

GitHub serves each model on its own endpoint: sent to the other one it answers
400 `no model endpoints available given user constraints`, so the plugin routes
by model. The decision models are kept from agents (they give no text) and
offered as a routing group's classifier and to direct `/v1/systemone` calls.

## Install

```sh
magpie plugin add github:SsparKluo/magpie-copilot-decision-plugin
magpie plugin login github-copilot
```

With the community plugin installed as well, one of them serves
`github-copilot`; the sign-in is shared, and `magpie plugin use` picks:

```sh
magpie plugin use github:SsparKluo/magpie-copilot-decision-plugin github-copilot
```

## Use

Ask the gateway (its address is in `magpie status`; `127.0.0.1:13425` by default):

```sh
curl -s http://127.0.0.1:13425/v1/systemone -H 'content-type: application/json' -d '{
  "model": "github-copilot/microsoft-decision-1-1",
  "state": "Customer support ticket: my card was charged twice and the app crashes on startup.",
  "questions": {
    "department": {"type": "choice", "instructions": "Which department should handle this ticket?",
                   "criteria": {"billing": "Payments and refunds", "technical": "Product bugs and crashes"}},
    "urgent":     {"type": "noul",   "instructions": "Is this blocking the customer right now?"},
    "severity":   {"type": "score",  "instructions": "How severe is the issue?",
                   "criteria": ["Cosmetic", "Workaround exists", "Fully blocked"]}
  }
}'
```

```json
{"model":"microsoft-decision-1.1","answers":{
  "department":{"type":"choice","choice":"billing","confidence":0.09,"probabilities":{"billing":0.54,"technical":0.46}},
  "severity":{"type":"score","score":1.92,"confidence":0.90,"legend":{"0":"Cosmetic","1":"Workaround exists","2":"Fully blocked"},
              "probabilities":{"0":0.01,"1":0.06,"2":0.93}},
  "urgent":{"type":"noul","noul":0.94}},
 "usage":{"input_tokens":100,"output_tokens":3}}
```

The same request with `"model": "github-copilot/gpt-6-luna-decisions"` goes
to `/v1/decisions` in OpenAI's shape and comes back in this one. To make a
routing group decide by intent with it, pick it as the group's classifier in
Routing → Edit, or:

```sh
magpie group rule add coder use=deepseek/deepseek-v4-flash intent="a quick question" classifier=github-copilot/microsoft-decision-1-1
```

## Quota

The account's card shows the plan's premium requests or credits, read from
GitHub with the GitHub token. Decision calls are metered against that
allowance: on an individual plan, two calls cost 0.9 premium credits
(2026-12-22), and the counter can lag a little behind.

## Verified, and not

Checked on 2026-12-22 with magpie 0.1.6651 and an individual Copilot plan:
both decision models answered through the gateway (0.5–1.7 s) with the sign-in
and quota of the `github-copilot` provider, and a wrong model on an endpoint
came back as GitHub's 400. The chat path is the community plugin's, unchanged
but for the token exchange being shared with the decision path; its 42 tests
run here too.

Not checked: decision endpoints on GitHub Enterprise hosts (the sign-in and
chat are the community plugin's and work there; the decisions would be asked
on the same host), Business or Enterprise plans, rate limits (none were
exposed in the responses; a 429 is passed on with its `retry-after`). The
decision models are an experimental API that GitHub may change or remove, and
it is offered for the Copilot SDK and noninteractive CLI rather than direct
HTTP calls: this plugin makes those calls the same way the chat ones are made.

## Privacy

The `state` text of each question goes to GitHub, as a Copilot request would.
The plugin logs nothing, keeps nothing of its own, and never puts a token in
an error.

## Development

```sh
bun test          # 49 tests: the community plugin's 42 and the decision path's 7
```

To try a change without touching your own magpie:

```sh
sb=$(mktemp -d)
m() { env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }
m plugin add ./magpie-copilot-decision-plugin
m plugin login github-copilot
m serve &
curl -s http://127.0.0.1:3499/v1/systemone -H 'content-type: application/json' -d '{...}'
```

## License

MIT. The sign-in flow, request signing and quota reader are the magpie
community's [copilot](https://github.com/magpie-community/plugins/tree/main/packages/copilot)
plugin's, itself adapted from `opencode-copilot-auth` (SST); the System One ↔
OpenAI translation is adapted from its
[openai-decisions](https://github.com/magpie-community/plugins/tree/main/packages/openai-decisions)
plugin. All MIT.
