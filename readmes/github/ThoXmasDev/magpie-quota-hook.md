# magpie-quota-hook

[简体中文](README.zh-CN.md)

A lightweight **Magpie async gateway request hook** (`onRequest`) that gives **every agent routing Codex models through Magpie** real-time awareness of your Codex 5-hour rolling quota, reset countdown, and exception-only slack/pressure labels.

Whether you call `codex/gpt-6.3-astra` from **DeepSeek Harness (DSH)**, **Claude Code**, **Antigravity**, **Hermes**, or **Codex**, this hook appends one short status line to the latest user turn when the quota changes meaningfully — keeping system prompts and upstream prefix caches untouched.

> Looking for a standalone hook without Magpie (or for direct native Codex login only)? Use [`codex-quota-hook`](https://github.com/ThoXmasDev/codex-quota-hook) instead. Do not enable both on the same Codex-via-Magpie traffic or you will get two quota lines.

## Features

- **Focused on Codex**: Triggers only when the requested model starts with `codex/` (or `openai-codex/`) or resolves to `owned_by: "codex"` via `/v1/models`. All other providers (DeepSeek, Gemini, WorkBuddy, GLM, etc.) pass through untouched.
- **One install, all agents**: Runs inside Magpie's Bun plugin host via `"magpie": { "hooks": "./hooks.js" }`, supporting `chat`, `anthropic`, `responses`, and `gemini` request formats.
- **Exact decimals (truncated, never rounded up)**: e.g. `99.999` displays as `99.99%` so remaining quota is never overstated.
- **Multi-account aware**: Aggregates Codex subscription pools from `/v1/magpie/quotas?kept=1`:
  - Single account: `Codex 5h quota remaining 68% | resets in 2h`
  - Multi-account: `Codex 5h quota remaining 99.5% (2 accounts) | next reset in 2h`
  - Partial unknown: `Codex 5h known remaining 60% (2 accounts, 1 unknown) | next reset in 2h`
- **Large-pool softening (`>= 5` accounts)**: When 5 or more readable accounts share at least 1 full account's worth of remaining quota, `critical quota` softens to `tight quota`.
- **Throttled & cache-friendly**: Never modifies `system`, `model`, `stream`, `tools`, or `tool_choice`. Reminds per session when quota shifts past threshold (5% / 3% / 1%), label changes, reset rolls over, or every 10 minutes.
- **Privacy-first & fail-open**: Never stores emails or tokens. If Magpie's quota endpoint is unreachable or times out, the request continues unmodified.

## Install

From GitHub:

```bash
magpie plugin add github:ThoXmasDev/magpie-quota-hook
```

Or from a local folder:

```bash
magpie plugin add ./magpie-quota-hook
```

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
| `remindIntervalMs` | `600000` | Max interval between reminders for an unchanged session (10 min). |
| `alwaysInject` | `false` | Bypass throttling and append on every matched Codex request. |
| `gatewayTimeoutMs` | `1000` | Magpie hook timeout budget (100–30000 ms). |

## Testing

```bash
node --test tests/*.test.mjs
```

## License

MIT
