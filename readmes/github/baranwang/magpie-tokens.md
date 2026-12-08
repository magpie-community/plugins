# magpie-tokens

A magpie plugin that sends your magpie gateway usage to the [tokens.ci](https://tokens.ci) leaderboard. You don't need the tokens CLI.

把 magpie 网关的用量上报到 [tokens.ci](https://tokens.ci) 排行榜。不需要安装 tokens CLI。

## Install

```sh
magpie plugin add github:baranwang/magpie-tokens
magpie plugin login tokens    # or: Plugins › tokens.ci › Sign in, in the app
```

Signing in uses the same device-code flow as `tokens login`. magpie opens tokens.ci, you enter the code it shows, and the token is saved in magpie's `plugin-auth.json` with your other plugin sign-ins.

## How it works

It runs on a timer in magpie's plugin host, which lives as long as magpie does: on your computer or on a server, in Docker too. A minute after magpie starts, and then every `intervalMinutes`, it:

1. reads the last `days` days from magpie's own usage API on this machine, `GET /v1/magpie/usage/requests` on the gateway: each day's totals per agent and model (`?day=` and `?agent=`, with `by.model`), never single requests. From this machine it needs no key,
2. adds them up per day × client × model, and takes reasoning tokens out of the output count so they aren't counted twice,
3. POSTs the result to `https://tokens.ci/api/submit`, the same endpoint and payload as `tokens submit`.

Only totals are sent: token counts, cost, model and client names, and dates. Prompts and replies are never sent.
Usage is reported under its own device, `magpie (<MAGPIE_NAME or hostname>)`, so it never overwrites what `tokens submit` sends. In Docker, set `MAGPIE_NAME`: the hostname there is the container id, which changes each time the container is recreated.

Days are cut in the time zone of the machine magpie runs on, as the API cuts them. A Docker container runs in UTC unless you set its `TZ` (e.g. `TZ=Asia/Singapore` in your compose file), so set it to your own zone to match your other devices.

To preview what would be sent: `bun sync.mjs`. To send it now: `bun sync.mjs --submit`.

## Options

`magpie plugin options magpie-tokens '{...}'`

| Option | Default | Meaning |
|---|---|---|
| `days` | `7` | How many recent days each sync sends again |
| `intervalMinutes` | `15` | Time between syncs |
| `token` | the sign-in | A tokens.ci API token, used instead of the sign-in |
| `clients` | — | Which tokens.ci client a magpie agent counts as, e.g. `{"claude-desktop": null}` to skip it, `{"t3code": "opencode"}` to report it |
| `fallbackClient` | — | The tokens.ci client for agents with no match. If unset, those agents are skipped |
| `apiUrl` | `https://tokens.ci` | For a self-hosted tokens |
| `gatewayUrl` | from `MAGPIE_ADDR`, else `http://127.0.0.1:3425` | Where this machine's magpie gateway listens |
| `dryRun` | `false` | Build the payload but don't send it |

Agents are reported under the tokens.ci client with the same id (`claude`, `codex`, `pi`, `antigravity`, …). `claude-desktop` counts as `claude`, and `agy` as `antigravity-cli`.
Agents tokens.ci has no client for (`other`, custom apps) are skipped, and the log says how many tokens each one had.

**Double counting:** if `tokens submit` also reads the same agents' session files on this machine (Claude Code, Codex, …), the same requests are counted twice, under two devices. Stop submitting those clients from the CLI, or skip them here with `clients`.

## Test

```sh
bun test
```
