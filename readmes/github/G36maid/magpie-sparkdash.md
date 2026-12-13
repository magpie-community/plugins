<div align="center">

<img src="icon.png" width="110" alt="magpie-sparkdash — a lightning bolt on amber, sparkDash's mark">

# magpie-sparkdash

**Your DGX Spark fleet, as magpie models — with live queue-depth routing.**

A [magpie](https://github.com/yetone/magpie) plugin provider fed by
[sparkDash](https://github.com/MiaAI-Lab/sparkDash): point it at your sparkDash
dashboard and every engine in the fleet becomes a `sparkdash/<model>` provider —
and magpie stops standing in an engine's queue when other clients have filled it.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![sparkDash](https://img.shields.io/badge/sparkDash-%E2%89%A52.31-orange)](https://github.com/MiaAI-Lab/sparkDash)
[![magpie](https://img.shields.io/badge/magpie-plugin-8A2BE2)](https://usemagpie.ai/docs/plugins)
[![tests](https://img.shields.io/badge/tests-59%20checks-success)](test/)

*Point it at your sparkDash — and, when the engines live elsewhere, tell it where they really are. Everything else is discovered.*

</div>

---

## The one-minute version

Your engine's slots fill up. Someone's notebook is churning through a local job,
and every "fast local model" turn in magpie silently waits *minutes* in that
queue. magpie already has the fix — **Busy models last** — it just needs a
sensor. This plugin is the sensor:

| engine queue | load reported | routing |
|:---:|:---:|---|
| empty | `0` | spark leads, as usual |
| queueing | `100 + 25 × waiting` | cloud candidates lead, at once |
| queue empties | `0` | spark leads again, next turn |

The value magpie sees is depth-aware: 100 the moment a queue forms, 25 more
per waiting request, so the routing trace shows how deep it was — and a
`busyLoad` of exactly 100 ("as busy as the engine serves at once") demotes
once a queue has formed, the way magpie's own load scale means it. The
provider editor's **Lane-based load** switch swaps the scale for the engine's
own numbers (see [Options](#options)), and every model also carries a live
tag — engine count (`2×`), lanes in use (`6/8`) and queue depth (`queue 3`) once every engine
serving it is queueing — in magpie's model pickers.

Nothing is rejected and the engine is never touched: local-only jobs that *want*
to queue keep queueing exactly as before. When sparkDash and the engines are
both unreachable, the plugin retracts its reports and magpie routes as it would
without the plugin (fail-open).

## Quick start

```bash
magpie plugin add github:G36maid/magpie-sparkdash        # or a local path
magpie plugin login magpie-sparkdash                     # asks: your sparkDash, and the engine's
                                                        #   real address when the dash's isn't it
```

…or skip the sign-in entirely:

```bash
magpie plugin options magpie-sparkdash '{"dash": "http://your-sparkdash:5555"}'
```

The sign-in verifies both fields before saving anything: sparkDash's
`/api/health`, and the engine's `/v1/models` with its key. A token for a
`SPARKDASH_TOKEN` dash rides in the address as `http://host:5555?token=…` (or
the [`token` option](#options)); the engine's key the same way:
`http://spark-1:8888?token=sk-…`.

Then:

1. Turn on **Busy models last** in magpie's Settings (`"busyLoad": 50` in
   `~/.config/magpie/settings.json` is a good default; any threshold 1–99 works —
   100 only demotes once a queue has actually formed).
2. Pick `sparkdash/<model>` in an agent or a routing group. The provider shows
   up as **sparkDash**.

> **⚠️ Trust** — the dash decides what your fleet looks like, and where prompts
> go whenever the engine field is empty: engine addresses come from your own
> entry or the dash's reports, and requests carry the engine `apiKey`. Point
> the plugin only at a dash you control, or one behind a private network (a
> Tailscale tailnet, a VPN, your LAN) rather than the open internet.

## The sign-in

Two fields, one account — the whole sign-in:

| field | role | what it gives |
|---|---|---|
| **sparkDash URL** | the sensor | the fleet's live telemetry: models, queue depth, availability |
| **Engine URL** *(optional)* | the target | where this account's requests go, when the engines aren't reachable at the addresses the dash reports |

At least one of the two. The engine URL is **one engine per sign-in**, its key
riding in the address (`http://spark-1:8888?token=sk-…`). Several engines: sign
in once each — magpie then routes among the accounts, per account, exactly as
it treats two OpenAI sign-ins: busy-last ordering, failover, quota, all of it.
The plugin never picks an engine; it forwards each account's requests to that
account's engine, and reports what the dash sees.

Everything is checked before anything is saved, so a typo fails the sign-in
with the reason, not later at request time:

| check | when | fails when |
|---|---|---|
| dash `/api/health` | dash filled | the dash is away, wants a token (`bearer`), or refuses everything (`required-missing`) |
| engine `/v1/models` | engine filled | the engine is away from here, the key is wrong, or it answers nothing like an engine |
| **association** | both filled | the dash's snapshot (over REST) shows **no engine matching** the URL you gave — the dash can't be this engine's sensor; check that it monitors it, or leave the field empty |
| **servability** | dash only | the dash reports engines, but **this machine can't reach any** of the reported addresses — fill the engine field with their real addresses |
| — | dash only | the dash reports **no engines at all** |

An older dash without the REST endpoints skips the association and
servability checks (no evidence, no failure); several rows matching one
engine by model is a legitimate capacity shape and passes. Accounts are
named by the dash host (or the engine's) and live under **账号/Accounts**:
a sign-in is an account of the fleet, not a key.

**The account's load** — its engine's queue depth, as far as it can be known:
the engine's **own `/health`** gauge first (TensorFold publishes one; the
account is this engine, its gauge is the precise one), else the dash's row
matched to the engine — **by its address** (host:port), else **by the model
set it serves** (an exact set beats a partial overlap; several matching rows
aggregate to the min). No match → the `/health` fallback; the association is
recomputed on every snapshot, so a fleet that changes after sign-in follows
along.

**The two fallbacks** — how the plugin already works, kept as-is, not the point:

- **engine field empty** → requests go to the addresses the dash reports (dash
  host for local units, `lanIp` for the rest); the plugin spreads them across
  those engines as it always has.
- **dash field empty** → the account is its engine alone: models from its
  `/v1/models`, queue depth from its own `/health` where the engine publishes
  one (TensorFold does).

## What it discovers

The sensor side, from sparkDash — nothing to configure per unit:

- the units online, and every LLM engine port each one monitors,
- each engine's model id(s), `reasoning` and `tool_call` flags (from the
  engine's own `/v1/models` capabilities) and context length,
- the queue depth of each port, once per second from the websocket.

The target side, from the engine URL: that engine's model list and
capabilities — any OpenAI-compatible engine works (TensorFold answers
`owned_by: tensorfold`).

## Compatibility

Built and tested against **sparkDash 2.91** (current upstream). What it reads
and when that landed:

| what the plugin reads | in sparkDash since |
|---|---|
| unit snapshots' `lanIp` and per-port `metrics.llm` | 1.0 |
| `llmPorts` — several LLM ports on one unit | 1.0.5 |
| queue depth `metrics.llm[].requestsWaiting` (vLLM, SGLang) | 1.1.5 / 1.4.5 |
| `llmApiKeyPorts` — per-port API-key gateways (optional read) | 1.4.4 |
| TensorFold queue depth (`live.waiting`) | 1.9.0 |
| `/api/health` with `authMode` — the sign-in check | 1.8.6 (first tagged release with it: 2.31.0) |

Also read, when the dash reports them (all optional — the plugin degrades
gracefully on an older dash): `metrics.llm[].backend` (shown in model names),
`requestsRunning` / `slotsActive` and `slotsTotal` (lane-aware load and
tie-breaks), the snapshot envelope's `refreshInterval` (staleness threshold
that grows with a slow-polling dash), and the REST snapshot endpoints
`GET /api/sparks` + `GET /api/sparks/:id/metrics` as the websocket's fallback.

In practice **sparkDash ≥ 2.31** signs in and reports load; an older dash fails
the sign-in check with a clear message. No minimum is claimed for magpie: the
plugin uses its plugin `load` API and `busyLoad` routing, both long-standing.

<details>
<summary>How the four <code>authMode</code> values map to sign-in</summary>

| `authMode` | what the dash is | signing in |
|---|---|---|
| `loopback-open` | bound to 127.0.0.1, no token | only from the dash's own machine |
| `open-remote` | remote bind, tokenless allowed | no token needed |
| `bearer` | token configured (`SPARKDASH_TOKEN`) | give it as `?token=…` or the `token` option |
| `required-missing` | remote bind with no token — refuses everything | reported at sign-in, with the fix spelled out |

The WebSocket takes the token as `?token=…` — sparkDash reads the query
parameter on purpose, because a browser socket cannot set headers.
</details>

## Options

```jsonc
{
  "dash": "http://your-sparkdash:5555", // sparkDash URL (optional if signed in
                                        //   or `engines` is set; subpaths are kept)
  "token": "…",                         // for a SPARKDASH_TOKEN-protected dash
                                        //   (or append ?token=… to the address)
  "provider": "sparkdash",              // provider id in magpie (optional)
  "apiKey": "sk-…",                     // Bearer key sent to every engine (optional)
  "concurrency": 8,                      // optional magpie-side cap: by default the
                                        //   plugin declares none — the engine is its
                                        //   own admission (it queues, never 429s)
                                        //   and busy-last is the control loop; set
                                        //   this only if you want magpie to pace
  "engines": [                          // the engine field's JSON twin, for when
    "http://your-sparkdash:8888",       //   you'd rather not sign in: pin engines
    { "url": "http://spark-2:8888",     //   without (or beside) a dash; per-engine
      "apiKey": "sk-…" }               //   apiKey overrides the global one
  ]
}
```

<details>
<summary>Notes on reaching the engines</summary>

- With the engine field empty, the plugin reaches each engine at the **dash
  host's** name for units running on the dash host, and at each remote unit's
  `lanIp` for the rest — dash and engines must be reachable from the machine
  magpie runs on, by those names. Fill the engine field when that does not hold
  (dash behind a reverse proxy or NAT): the dash stays the sensor, and this
  account's requests go to the address you gave.
- Engine discovery works over sparkDash's websocket (`/ws`, token auth
  included). When the websocket is away but the dash answers, the plugin falls
  back to the dash's REST snapshot (`GET /api/sparks` +
  `GET /api/sparks/:id/metrics`) — every backend's queue depth, not only
  TensorFold's `/health`. Only when even the dash is away does it poll each
  engine directly. With `engines` pinned, the plugin polls each engine's
  `/health` directly and the websocket is not required; pinned engines are
  additionally polled even while the websocket is up.
- Any OpenAI-compatible engine on a monitored port works (TensorFold answers
  `owned_by: tensorfold`); a missing `/health` degrades gracefully — the engine
  is still counted reachable via `/v1/models`, minus the queue depth.
- In dash-discovered paths, a model the engine lists on `/v1/models` but the
  dash does not report as served (llama-swap lists every configured model,
  loaded or not) is not listed: the snapshot's model set wins, so a request
  never lands on a model that is not actually loaded.
- The provider editor's switches: **Report queue depth as load** turns load
  reporting off without touching discovery (on switch-off the last reports are
  retracted); **Lane-based load** scales load by the engine's serving lanes
  (100 × (running + waiting) ÷ lanes — a full-but-not-queueing engine reads up
  to 100, a queue pushes past it) instead of the queue-only scale;
  **Show queue state as a model tag** puts the live engine count and queue
  depth in magpie's model pickers.
- Several signed-in sparkDash addresses are watched in parallel, one monitor
  each — and each account's load reports carry their own account, so two
  fleets never overwrite each other's numbers.
</details>

## How it works

```mermaid
```mermaid
flowchart LR
    subgraph fleet[DGX Spark fleet]
        E1[engine :8888 on spark-1]
        E2[engine :8888 on spark-2]
    end
    SD[sparkDash dashboard]
    P[magpie-sparkdash]
    M[magpie gateway]
    CLOUD[cloud candidates]

    SD -- "1 Hz snapshots<br/>requestsWaiting per port" --> P
    P -- "load: 0 idle, 100 + 25/waiting<br/>live tags, per account" --> M
    M -- "requests — magpie picks<br/>the account, not the engine" --> P
    P -- "forward, no choosing:<br/>this account's engine" --> E1
    P --> E2
    M -- "Busy models last" --> CLOUD
    P -. "REST snapshot fallback<br/>when the ws is away" .-> SD
    P -. "engine /health<br/>when no dash" .-> E1
```

- Requests are forwarded, never chosen: each account's requests go to that
  account's engine, and magpie does the routing among accounts — busy-last,
  failover — the same machinery it uses for two OpenAI sign-ins. An engine's
  queue depth is that account's model load, so a busy engine is demoted where
  magpie can see it, not hidden inside the plugin.
- The websocket is watched for silence: no snapshot for 20 s (or three of the
  dash's own `refreshInterval`, whichever is longer) means a half-open
  connection — it is closed (reconnect with exponential backoff, 5 s → 60 s
  cap) and the dash's REST snapshot (`/api/sparks` +
  `/api/sparks/:id/metrics`) takes over every 10 s, then each engine's
  `/health` directly when even the dash is away.
- Load reports are re-sent as a heartbeat every two minutes even when nothing
  changes, well inside magpie's five-minute load TTL; each report carries the
  account it belongs to, plus a provider-wide copy as the fallback for
  accounts without their own.
- A fresh model on a restarted engine is picked up by the websocket snapshot,
  the fallback polls, and the periodic re-discovery (6 h); capabilities are
  fetched again whenever a model list changes.
- No engine for the request — the account's engine is away, or nobody serves
  that model — the plugin answers 503 itself instead of sending the prompt
  anywhere (the configured base could be another service's port); magpie then
  fails over to the next account or a cloud candidate.
- magpie's group setting `firstToken` (e.g. 120–150 s) still makes a good fuse
  for a hung engine.
- The quota card (`magpie quota`) shows the fleet's live status line — engines
  online, lanes in use, requests queued — from the same monitor.

## Testing

Zero dependencies, against in-process mock servers standing in for the engine
and the dashboard:

```bash
npm test        # node --test test/ + test/smoke.mjs — 36 per-case checks
                #   (one test per discussed case: the sign-in matrix, engine
                #   accounts and the three-layer load association, worker
                #   skipping, dash placement, dash-only legacy, tags with
                #   lanes, the status card, concurrency, isolation, drift)
                #   plus the 23-check end-to-end smoke run
```

## Trying changes locally

A folder install loads the code where it is — nothing is copied:

```bash
magpie plugin add /path/to/magpie-sparkdash     # the path is the plugin's id
magpie plugin login magpie-sparkdash           # the two-field form
magpie provider test sparkdash                 # one chat through the plugin
```

- A plugin added from a **path** is removed by that **path**, not by name:
  `magpie plugin remove /path/to/magpie-sparkdash`
- The **desktop app** loads folder code at startup and on toggle: after
  editing, turn the plugin off and on (Plugins → Installed) — or fully quit
  the app (the menu-bar icon keeps it running when the window closes) and
  reopen it. Terminal commands always load the folder as it is now.
- Sign-ins survive plugin removal (they live in `plugin-auth.json`); signing
  in again with the same dash host replaces the account in place.

## Sources

- [MiaAI-Lab/sparkDash](https://github.com/MiaAI-Lab/sparkDash) — the
  multi-DGX-Spark monitoring dashboard this plugin is fed by; its TensorFold
  probe and `/ws` snapshots are what `requestsWaiting` comes from.
- [MiaAI-Lab/GLM-5.3-Flash-DGX-Sparks-1104](https://github.com/MiaAI-Lab/GLM-5.3-Flash-DGX-Sparks-1104)
  — the TensorFold recipe this was built against: GLM-5.3-Flash on two DGX
  Sparks (`--parallel 4`), served on `:8888`.
- [yetone/magpie](https://github.com/yetone/magpie) — the gateway; its plugin
  `load` API, `BusyLoad` setting and busy-last ordering are the consumer of
  everything above (`internal/gateway/fallback.go: busyOf`, `affinity.go: busyBehind`).

## License

MIT — see [LICENSE](LICENSE).
