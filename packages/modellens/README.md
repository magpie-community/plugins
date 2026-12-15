# modellens

One tool for every agent: **`modellens_probe`** — check which models
magpie's gateway advertises actually answer, before real traffic
finds out the hard way.

A gateway's `/v1/models` list is a claim, not evidence. Models get
delisted upstream, quotas run out, keys lose access — and the list
keeps saying they are there. Routing discovers it one failed request
at a time: in [yetone/magpie#10239](https://github.com/yetone/magpie/issues/10239)
a delisted model stayed in a routing group and took 24 requests,
22 of them 404, over 35 hours, while the UI showed it as skipped.

This tool lists the local gateway's advertised models, sends each
chat model one tiny real completion, and classifies what comes back:

| Status | Meaning |
|---|---|
| `healthy` | 200 with completion content (incl. reasoning-only replies) |
| `dead` | 404/410 — delisted upstream, still advertised |
| `quota_blocked` | 429/402 — out of quota or credits |
| `auth` | 401/403 — the key can't use this model |
| `error` | anything else, including timeout |

Each result carries `latency_ms`; the reply also has counts and a
one-line summary. At most 25 models are probed per call (5 at a
time) inside a 50-second budget, so the tool answers within
magpie's tool timeout and says out loud when it truncated or ran
out of budget. Non-chat models (embedding/image/audio/rerank) and
routing groups are skipped by default; name a `group/<id>` in
`models` to probe a group explicitly. `timeout_ms` bounds each
probe (default 10000, at most 20000).

The tool takes no URL and no key. It only ever talks to magpie's
own local gateway, derived from `MAGPIE_ADDR` / `MAGPIE_KEY` in the
plugin host — an agent cannot aim it at another host or make it
read an environment variable of the agent's choosing.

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
