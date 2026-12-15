<div align="center">

<img src=".github/social-preview/social-preview.png" width="100%" alt="magpie-sparkdash — Live overflow routing for DGX Spark">

# magpie-sparkdash

**Your DGX Spark fleet, as magpie models — with live queue-depth routing.**

A [magpie](https://github.com/yetone/magpie) plugin provider fed by
[sparkDash](https://github.com/MiaAI-Lab/sparkDash): point it at your sparkDash
and every engine in the fleet becomes a `sparkdash/<model>` provider — and
magpie stops standing in an engine's queue when other clients have filled it.

[![CI](https://img.shields.io/github/actions/workflow/status/G36maid/magpie-sparkdash/test.yml?branch=main&style=flat-square&label=CI)](https://github.com/G36maid/magpie-sparkdash/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/magpie-sparkdash?style=flat-square)](https://www.npmjs.com/package/magpie-sparkdash)
[![downloads](https://img.shields.io/npm/dm/magpie-sparkdash?style=flat-square)](https://www.npmjs.com/package/magpie-sparkdash)
[![release](https://img.shields.io/github/v/release/G36maid/magpie-sparkdash?style=flat-square)](https://github.com/G36maid/magpie-sparkdash/releases)
[![license](https://img.shields.io/badge/license-MIT-blue.svg?style=flat-square)](LICENSE)
[![sparkDash](https://img.shields.io/badge/sparkDash-%E2%89%A52.31-orange?style=flat-square)](https://github.com/MiaAI-Lab/sparkDash)
[![magpie](https://img.shields.io/badge/magpie-community%20plugin-8A2BE2?style=flat-square)](https://github.com/magpie-community/plugins)
[![tests](https://img.shields.io/badge/tests-75%20checks-success?style=flat-square)](test/)

</div>

---

## The one-minute version

Your engine's slots fill up. Someone's notebook is churning through a local
job, and every "fast local model" turn in magpie silently waits *minutes* in
that queue. magpie already has the fix — **Busy models last** — it just needs a
sensor. This plugin is the sensor:

| engine queue | load reported | routing |
|:---:|:---:|---|
| empty | `0` | spark leads, as usual |
| queueing | `100 + 25 × waiting` | cloud candidates lead, at once |
| queue empties | `0` | spark leads again, next turn |

Nothing is rejected and the engine is never touched: local-only jobs that
*want* to queue keep queueing exactly as before. When sparkDash and the engines
are both unreachable, the plugin retracts its reports and magpie routes as it
would without the plugin (fail-open).

## Quick start

### GUI *(recommended)*

`magpie-sparkdash` is listed in [magpie's community plugins](https://github.com/magpie-community/plugins):

1. Open magpie → **Providers → Add provider**, search for **`magpie-sparkdash`**, and install it.
2. Sign in with your **sparkDash URL** (plus an optional **Engine URL** when the dash's addresses aren't directly reachable).
3. Turn on **Busy models last** in magpie's Settings (`"busyLoad": 50` is a good default) and pick `sparkdash/<model>` in an agent or a routing group.

Installing from npm lets magpie keep the plugin **automatically updated** — you can also check and update it directly in the GUI.

### CLI

```bash
magpie plugin add magpie-sparkdash          # from npm (supports automatic updates)
magpie plugin login magpie-sparkdash        # asks for your sparkDash URL (+ optional engine URL)
```

For development or unreleased commits, you can still install from GitHub (`magpie plugin add github:G36maid/magpie-sparkdash`) or a local path, though npm is recommended for automatic updates.

> **⚠️ Trust** — the dash decides what your fleet looks like and where prompts
> go whenever the engine field is empty. Point the plugin only at a dash you
> control, or one on a private network (LAN, Tailscale, VPN).

## The sign-in

Two fields, one account:

| field | role |
|---|---|
| **sparkDash URL** | the sensor — fleet telemetry: models, queue depth, availability |
| **Engine URL** *(optional)* | the target — where this account's requests go, when the engines aren't reachable at the addresses the dash reports |

Everything is checked before anything is saved (dash health, engine
reachability, that the dash actually monitors the engine you named), so a typo
fails the sign-in with the reason, not later at request time. Tokens ride in
the address: `http://dash:5555?token=…`, `http://spark-1:8888?token=sk-…`.

Several engines: sign in once each — magpie routes among the accounts exactly
as it treats two OpenAI sign-ins (busy-last, failover). Signing in again
replaces the account instead of duplicating it, and repairs a list that
already piled up duplicates. Each account reports **its engine first**: queue,
lanes, context length and model list come from the engine itself, with
sparkDash's view only as the fallback — so a dash that lags or omits a field
never freezes wrong numbers in.

## Options

```jsonc
{
  "dash": "http://your-sparkdash:5555", // optional if signed in (or `engines` set)
  "token": "…",                         // for a SPARKDASH_TOKEN-protected dash
  "apiKey": "sk-…",                     // Bearer key sent to every engine
  "concurrency": 8,                     // optional magpie-side cap; by default the
                                        //   engine is its own admission (it queues,
                                        //   never 429s)
  "engines": [                          // pin engines without signing in
    "http://spark-1:8888",
    { "url": "http://spark-2:8888", "apiKey": "sk-…" }
  ]
}
```

The provider editor's switches:

- **Report queue depth as load** — off: plain provider, no load reporting.
- **Lane-based load** — load = the engine's serving lanes in use
  (100 × (running + waiting) ÷ lanes) instead of the queue-only scale.
- **Show fleet state as a model tag** — engine count (`2×`), lanes in use
  (`6/8`), queue depth (`queue 3`) in magpie's model pickers.

## Compatibility

Built and tested against **sparkDash 2.91**; **≥ 2.31** signs in and reports
load — an older dash fails the sign-in with a clear message. Any
OpenAI-compatible engine on a monitored port works (TensorFold answers
`owned_by: tensorfold`); a missing `/health` degrades gracefully, minus the
queue depth. A dash token (`SPARKDASH_TOKEN`) rides as `?token=…`, which
sparkDash reads on purpose because a browser socket cannot set headers.

## Testing

```bash
npm test    # zero dependencies: 75 checks against in-process mock engine + dash
```

## Sources

- [MiaAI-Lab/sparkDash](https://github.com/MiaAI-Lab/sparkDash) — the dashboard
  this plugin is fed by.
- [MiaAI-Lab/GLM-5.3-Flash-DGX-Sparks-1104](https://github.com/MiaAI-Lab/GLM-5.3-Flash-DGX-Sparks-1104)
  — the TensorFold recipe this was built against.
- [yetone/magpie](https://github.com/yetone/magpie) — the gateway; its plugin
  `load` API and busy-last ordering are the consumer of everything above.

## License

MIT — see [LICENSE](LICENSE).
