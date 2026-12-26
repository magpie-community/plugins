# <img src="icon.svg" width="32" height="32" align="absmiddle" alt="magpie-quota-hook icon" /> magpie-quota-hook

[简体中文](README.zh-CN.md)

A lightweight **Magpie async gateway request hook** (`onRequest`) that gives **every agent calling Codex-sourced GPT models through Magpie** real-time awareness of your Codex 5-hour rolling quota, 7-day weekly quota, reset countdowns, and tight/ample warning labels.

Whether you call `codex/gpt-6.3-astra` (or bare `gpt-6.3-astra` from Codex Desktop) through **DSH**, **Claude Code**, **Antigravity**, **Hermes**, other agents, or **Codex** itself, this hook appends one short status line to the latest user turn when the quota changes meaningfully — keeping system prompts and upstream prefix caches untouched.

> Looking for a standalone hook without Magpie (or for direct native Codex login only)? Use [`codex-quota-hook`](https://github.com/ThoXmasDev/codex-quota-hook) instead — it automatically yields when this plugin is enabled in Magpie.

## Features

- **Focused on Codex-sourced GPT models**: Only triggers for models routed through your Codex subscription in Magpie — API-billed `openai/gpt-*`, DeepSeek, Gemini, WorkBuddy, GLM, and other providers pass through untouched.
  - How matching works: matches `codex/` and `openai-codex/` prefixes directly; otherwise queries Magpie's `/v1/models` and matches any model whose `owned_by` is `"codex"` (both full ID like `codex/gpt-6.3-astra` and bare name like `gpt-6.3-astra`), plus a safe fallback for Codex Desktop legacy/internal bare names (`gpt-reserve`, `gpt-5.6-sol`, `gpt-5.6-terra`, `codex-auto-review`) when `/v1/models` doesn't assign them to another provider.
- **One install, all agents**: Runs inside Magpie's Bun plugin host via `"magpie": { "hooks": "./hooks.js" }`, supporting `chat`, `anthropic`, `responses`, and `gemini` request formats.
- **Exact decimals (truncated, never rounded up)**: e.g. `99.999` displays as `99.99%` so remaining quota is never overstated.
- **Multi-account aware**: Aggregates Codex subscription pools from `/v1/magpie/quotas?kept=1`:
  - Single account: `Codex 5h quota remaining 68% | resets in 2h`
  - Multi-account: `Codex 5h quota remaining 99.5% (2 accounts) | next reset in 2h`
  - Partial unknown: `Codex 5h known remaining 60% (2 accounts, 1 unknown) | next reset in 2h`
  - 7-day weekly quota (included on every fresh user turn; quiet when healthy, labeled when tight/critical or near reset with plenty left):
    - Healthy: `... | 7d remaining 78% (next reset in 4d 20h)`
    - Tight: `... | 7d remaining 28% (next reset in 4d 20h | tight weekly quota)`
    - Ample: `... | 7d remaining 65% (next reset in 1d | ample weekly quota)`
- **Large-pool softening (`>= 5` accounts)**: When 5 or more readable accounts share at least 1 full account's worth of remaining quota, `critical quota` softens to `tight quota`.
- **Fresh user turns + cache-safe tool-continuation tail append**: Never modifies `system`, `model`, `stream`, `tools`, `tool_choice`, or any earlier `user` message in history.
  - On fresh user turns, appends the status line to the trailing `user` message every time (set `throttle: true` to suppress unchanged repeats).
  - On pure tool-result continuations, appends a trailing `user` status note right after the latest tool output **only** when quota changes meaningfully (5% / 3% / 1% delta), a label/reset point changes, or `remindIntervalMs` (10 min) has elapsed — keeping earlier `tool_result` blocks and prefix caches intact.
- **Privacy-first & fail-open**: Never stores emails or tokens. If Magpie's quota endpoint is unreachable or times out, the request continues unmodified.

## Install

From npm (recommended — enables the `♡` like button and version history in Magpie):

```bash
magpie plugin add magpie-quota-hook
```

Or from GitHub:

```bash
magpie plugin add github:ThoXmasDev/magpie-quota-hook
```

Or from a local folder:

```bash
magpie plugin add ./magpie-quota-hook
```

## Where to verify it works

Because this is a Magpie **async gateway request hook** (`async gateway hook · onRequest`), it appears under **Settings → Plugins → Installed** (with call count, latency, failures, and last outcome) rather than a separate Hook page.

1. Confirm it is enabled (`on`) in **Settings → Plugins → Installed**.
2. From any agent routed through Magpie, send a request to a Codex-sourced GPT model (e.g. `codex/gpt-6.3-astra`) and ask the model what your current Codex 5h quota remaining is.
3. For quick debugging, temporarily set `"alwaysInject": true` in the plugin options JSON.

## Options

Configure via Magpie's Plugin settings UI or CLI:

```bash
magpie plugin options magpie-quota-hook '{"lang":"en","magpieUrl":"http://127.0.0.1:3425","gatewayTimeoutMs":1000}'
```

| Option | Default | Description |
| --- | --- | --- |
| `lang` | `"zh"` | Output language: `"zh"` or `"en"`. |
| `magpieUrl` | `"http://127.0.0.1:3425"` | Loopback Magpie gateway URL. |
| `allowRemote` | `false` | Set `true` only if `magpieUrl` is a non-loopback host. |
| `apiKey` | `""` | Optional bearer token if your gateway requires auth. |
| `cacheTtlMs` | `20000` | In-memory quota cache TTL in milliseconds. |
| `throttle` | `false` | Optional: suppress repeated reminders on unchanged user turns (5% / 3% / 1% delta, label/reset change, or `remindIntervalMs`). |
| `remindIntervalMs` | `600000` | Max interval between reminders when `throttle: true` (10 min). |
| `alwaysInject` | `false` | Bypass throttling and tail-append even on every pure tool-result continuation. |
| `gatewayTimeoutMs` | `1000` | Magpie hook timeout budget (100–30000 ms). |

## Testing

```bash
node --test tests/*.test.mjs
```

## License

MIT
