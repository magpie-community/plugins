# modellens

One tool for any agent: **`modellens_probe`** — check whether a few
named models actually answer through magpie's gateway, when you ask.

A gateway's model list is a claim, not evidence. Models get delisted
upstream, quotas run out, keys lose access — and the list keeps saying
they are there. (magpie itself now handles a delisted model inside a
routing group; this tool is for the other question, the one you ask
directly: *"is this model alive right now?"*)

Probing is not free: each check is a real completion that spends a
little of your plan quota, and a burst of filler requests across many
models is exactly the traffic pattern that gets subscription accounts
flagged. So the tool is deliberately narrow:

- **Off by default.** It sends nothing until you opt in:
  `magpie plugin options modellens '{"allow_probing": true}'`
  (or the plugin's Options editor in the app).
- **Named models only, at most 5 per call.** There is no
  "probe everything advertised" mode; the advertised list is never
  enumerated.
- **One at a time.** Probes run serially, inside a 45-second total
  budget, never as a parallel burst.

The address and key come from `MAGPIE_ADDR` / `MAGPIE_KEY`, injected
by the plugin host — the tool accepts no destination or credential
arguments, so it cannot be aimed elsewhere. Each named model gets one
tiny completion and what comes back is classified:

| Status | Meaning |
|---|---|
| `healthy` | 200 with completion content |
| `dead` | 404/410 — delisted upstream, still advertised |
| `quota_blocked` | 429/402 — out of quota or credits |
| `auth` | 401/403 — the key can't use this model |
| `error` | anything else, including timeout |

Each result carries `latency_ms`; the reply also has counts and a
one-line summary. Models not started before the budget runs out are
named, never silently dropped. Pass `timeout_ms` to bound each probe
(default and maximum 15000).

One caveat: the probe asks for `max_tokens: 1`. Some reasoning models
refuse that (they need room to reason, or want
`max_completion_tokens` instead) and will report as `error` even
though they are alive. Treat an `error` on a reasoning model as
"inconclusive", not "dead".

```sh
magpie plugin add @magpie-community/tools-modellens
magpie plugin options modellens '{"allow_probing": true}'
magpie plugin            # lists modellens_probe among the tools
```

Then ask any agent magpie connects: *"check whether
`provider/model-a` and `provider/model-b` actually answer."*

## Relation to ModelLens

This is the on-request check from
[ModelLens](https://github.com/Greatbeing/modellens)
(`pip install modellens-mcp`), which does the continuous version on
gateways you point it at yourself: scheduled probing, history, and
ranking on measured evidence (success scored on its 95% lower bound,
so thin evidence never tops the table), served as its own MCP server.
