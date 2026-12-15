# modellens

One tool for every agent: **`modellens_probe`** — check which models a
gateway advertises actually answer, before real traffic finds out the
hard way.

A gateway's `/v1/models` list is a claim, not evidence. Models get
delisted upstream, quotas run out, keys lose access — and the list
keeps saying they are there. Routing discovers it one failed request
at a time: in [yetone/magpie#10239](https://github.com/yetone/magpie/issues/10239)
a delisted model stayed in a routing group and took 24 requests,
22 of them 404, over 35 hours, while the UI showed it as skipped.

This tool lists the gateway's advertised models (magpie's own
`http://127.0.0.1:3425/v1` by default), sends each one a tiny real
completion, and classifies what comes back:

| Status | Meaning |
|---|---|
| `healthy` | 200 with completion content |
| `dead` | 404/410 — delisted upstream, still advertised |
| `quota_blocked` | 429/402 — out of quota or credits |
| `auth` | 401/403 — the key can't use this model |
| `error` | anything else, including timeout |

Each result carries `latency_ms`; the reply also has counts and a
one-line summary. At most 50 models are probed per call (5 at a
time), and truncation is said out loud. Pass `models` to choose,
`base_url` to probe any OpenAI-compatible gateway instead of
magpie's, `timeout_ms` to bound each probe, and `api_key_env` to
name an environment variable holding a key — the key is only ever
sent as the `Authorization` header, never returned or logged.

```sh
magpie plugin add @magpie-community/tools-modellens
magpie plugin            # lists modellens_probe among the tools
```

Then ask any agent magpie connects: *"probe the gateway and tell me
which advertised models are actually alive."*

## Relation to ModelLens

This is the one-shot check from
[ModelLens](https://github.com/Greatbeing/modellens)
(`pip install modellens-mcp`), which does the continuous version:
scheduled probing of many gateways, history, and ranking on measured
evidence (success scored on its 95% lower bound, so thin evidence
never tops the table), served as its own MCP server. If this tool
finds your pool full of dead entries, ModelLens is how you keep it
that way.
