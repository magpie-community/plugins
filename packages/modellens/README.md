# modellens

Two tools for any agent:

- **`modellens_status`** — what ModelLens last measured, read from a
  `status.json` on this computer. **No network, no tokens.**
- **`modellens_probe`** — check right now whether a few named models actually
  answer through magpie's gateway, when you ask. Each probe is a real
  completion and spends a little of your plan quota.

A gateway's model list is a claim, not evidence. Models get delisted upstream,
quotas run out, keys lose access — and the list keeps saying they are there.
magpie itself now handles a delisted model inside a routing group; these tools
answer the other question: *is this model alive right now, and what did the
monitor last see?*

## `modellens_status` — the free, cached answer

Reads the `status.json` written by a
[ModelLens](https://github.com/Greatbeing/modellens) monitor running on this
computer. No HTTP request, no completion, no token spend. It works even while
`allow_probing` is off.

Setup: by default the file is `~/.config/magpie/modellens/status.json`; set
another path with the plugin's `status_file` option. Have ModelLens write it:

```sh
modellens-monitor --config ~/.config/magpie/modellens/config.json \
  --data ~/.config/magpie/modellens/history.json \
  --status ~/.config/magpie/modellens/status.json \
  --usage-log ~/.config/magpie/usage.jsonl
```

`--usage-log` lets the monitor use your real requests as free liveness
evidence, so most models need no extra probes. The monitor is a normal pip
package: `pip install modellens-mcp`.

Call it with no arguments for the gateway summary, or with up to 25 `models`
to look those ids up:

```json
{
  "available": true,
  "gateway": "magpie",
  "updated_at": "2026-12-16T05:49:31Z",
  "age_s": 42,
  "summary": {"advertised": 249, "alive": 101, "down": 148, "passive_alive": 81},
  "models": [
    {"id": "agnes/agnes-2.5-flash", "state": "alive", "fail": null,
     "fail_status": null, "evidence": "usage", "latency_ms": 797.0,
     "probed_at": "2026-12-16T05:30:00Z", "last_ok_at": "2026-12-16T05:30:00Z",
     "next_due_at": "2026-12-17T05:30:00Z"}
  ]
}
```

- `state`: `alive` / `down` / `unknown`; `not_found` means the id is not in
  this file.
- `evidence`: `probe` (active completions) or `usage` (real traffic the monitor
  saw in magpie's log).
- `age_s` and `updated_at` say how fresh the snapshot is. This is the monitor's
  last state, **not a live check** — call `modellens_probe` for a fresh answer.
- If no file exists yet: `available: false` with a setup hint. Nothing is sent.

The file path comes from the plugin's own options, never from an agent
argument; the agent only names model ids.

## `modellens_probe` — the live answer

Probing is not free: each check is a real completion that spends a little of
your plan quota, and a burst of filler requests across many models is exactly
the traffic pattern that gets subscription accounts flagged. So the tool is
deliberately narrow:

- **Off by default.** It sends nothing until you opt in:
  `magpie plugin options modellens '{"allow_probing": true}'`
  (or the plugin's Options editor in the app).
- **Named models only, at most 5 per call.** There is no "probe everything
  advertised" mode; the advertised list is never enumerated.
- **One at a time.** Probes run serially, inside a 45-second total budget,
  never as a parallel burst.

The address and key come from `MAGPIE_ADDR` / `MAGPIE_KEY`, injected
by the plugin host — the tool accepts no destination or credential
arguments, so it cannot be aimed elsewhere. Each named model gets one small
real completion and what comes back is classified:

| Status | Meaning |
|---|---|
| `healthy` | 200 with completion content (or reasoning content) |
| `dead` | 404/410 — delisted upstream, still advertised |
| `quota_blocked` | 429/402 — out of quota or credits |
| `auth` | 401/403 — the key can't use this model |
| `error` | anything else, including timeout or a 200 with no content |

Each result carries `latency_ms`; the reply also has counts and a one-line
summary. Models not started before the budget runs out are named, never
silently dropped. Pass `timeout_ms` to bound each probe (default and maximum
15000).

The probe asks for up to 512 completion tokens with the prompt
`Reply with exactly: OK`. A reasoning model can spend what it needs on thinking
and still answer — the earlier `max_tokens: 1` probe could call such a model
`error` while it was alive. A model that still returns no content is
`error` (inconclusive), not `dead`.

```sh
magpie plugin add @magpie-community/tools-modellens

# What ModelLens last measured (free; works without probing)
magpie plugin options modellens '{"status_file": "~/.config/magpie/modellens/status.json"}'

# Also allow a fresh on-request probe
magpie plugin options modellens '{"allow_probing": true, "status_file": "~/.config/magpie/modellens/status.json"}'

magpie plugin            # lists modellens_probe and modellens_status among the tools
```

Then ask any agent magpie connects:

- *"which models does the ModelLens monitor say are alive right now?"*
- *"check whether `provider/model-a` and `provider/model-b` actually answer."*

## Relation to ModelLens

[ModelLens](https://github.com/Greatbeing/modellens) (`pip install modellens-mcp`)
is the continuous side: model-level discovery, real-completion audits, a
monitor with adaptive cadence, catalogue change detection and passive evidence
from magpie's usage log, and ranking on measured evidence (success scored on
its 95% lower bound, so thin evidence never tops the table). It writes the
`status.json` that `modellens_status` reads. `modellens_probe` is the
on-request check for when the cached state is not enough.
