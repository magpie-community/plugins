# magpie-omp-pass: OMP Pass + Spotlight + Reset

**[中文文档 (README.zh-CN.md)](README.zh-CN.md)**

A [magpie](https://usemagpie.ai) provider plugin that puts your OMP Pass
(Stencil Cloud) subscription into every agent magpie drives (Pi, Claude Code,
Codex, OpenCode, and others), on the pass's own quota.

Beyond model forwarding, this plugin includes Stencil Spotlight MCP tools for
all agents, a Pi `tool_result` auto-shaping extension, one-click banked reset
consumption on the quota card, and response-header gauge updates.

It talks only to Stencil's public endpoints and the documented protocol. It
never claims to be another client, and it never shares an account.

## Compared with `@magpie-community/opencode-omp-pass-auth`

| Feature | This plugin (`qb2014/magpie-omp-pass`) | Community (`@magpie-community/opencode-omp-pass-auth`) |
| --- | --- | --- |
| OAuth PKCE & `sk-omp-…` sign-in | Yes (pre-validates API keys against `/v1/models`) | Yes (no pre-validation on API keys) |
| Three-wire model routing | Yes | Yes (plus `also` passthrough and cold-start `SEED` list) |
| Quota card (`5 hours` & `Weekly`) | Yes, plus passive updates from `Stencil-Limit-*` headers | Yes, plus `held()` window rollover guard |
| One-click banked reset (`auth.action`) | Yes (`POST /v1/usage/resets/consume` with idempotency key) | Display only |
| Spotlight MCP tools (`tool` hook) | `spotlight_read`, `spotlight_rank`, `spotlight_status` | No |
| Pi auto-shaping extension | Yes (`bun run setup:pi`, lossless `spotlight_expand`) | No |
| Client header & overrides | Honest `magpie-omp-pass/<version>`; configurable endpoints | Spoofs `omp/19.8.2`; fixed endpoints |

## Requirements

- magpie with plugin support (`magpie plugin add`), ideally 0.1.684 or newer.
  Older versions work too: the plugin renews tokens inside its own `fetch`.
- A Stencil account (free tier gives `meta/muse-glimmer-1.5`; an active OMP Pass
  plan unlocks all pass models and Spotlight ranking).
- Node and Bun are provided by magpie's plugin host; you need neither installed.

## Install

From a local checkout (this is how it is developed):

```bash
magpie plugin add /path/to/magpie-omp-pass
```

From a git repository:

```bash
magpie plugin add github:qb2014/magpie-omp-pass
```

Restart magpie's plugin host after editing the source; a folder plugin is
loaded in place, so there is nothing to rebuild.

## Sign in

```bash
magpie plugin login omp-pass
```

Two methods are offered:

| Method | What it is |
| --- | --- |
| Sign in with omp pass | The browser flow omp itself uses: PKCE against `auth.stencil.so`, with a loopback callback on `127.0.0.1:54547`. Yields a refresh token, so the account renews by itself. |
| omp pass API key | A personal `sk-omp-…` key from your omp pass account. Checked against the model roster before it is saved, so a typo surfaces here and not on the first request. |

If the browser cannot reach this machine (SSH, a container), paste the address
the browser ended on, or the code it shows, at the prompt.

Several accounts are fine: magpie keeps each under `omp-pass`, `omp-pass#…`, and
routes between them.

## Use

Name a model as `omp-pass/<model>`, exactly as the roster lists it:

```bash
magpie pi omp-pass/deepseek/deepseek-v4.1-flash      # Pi
magpie claude omp-pass/anthropic/claude-opus-5-5     # Claude Code
magpie codex omp-pass/openai/gpt-6.3-astra           # Codex
```

Or pick `omp-pass` on magpie's Agents page, or add its models to a routing
group (`magpie group add …`).

### What Cloud serves, and on which API

One pass, three wires. The plugin picks the API per model, the way Cloud itself
routes it:

| Roster id | API | Path |
| --- | --- | --- |
| `openai/*` (GPT) | OpenAI Responses | `/v1/responses` |
| `anthropic/*` (Claude) | Anthropic Messages | `/v1/messages` |
| everything else (Gemini, DeepSeek) | Chat Completions | `/v1/chat/completions` |

Every model carries its own `npm` and base URL, and the bearer token
is set in the plugin's own `fetch`. One credential works across all three APIs.

The roster is authoritative: a model Cloud marks unavailable, or does not
stream, is left out, and so are Cloud's judges (`jev-*`), which no chat API
serves. The context window comes from the roster. The output cap comes from the
roster when a row names one, otherwise from the cap omp publishes for that
model, never more than the context window; a model neither source knows gets no
cap rather than an invented one.

### The quota card

`magpie quota omp-pass` (and the app's Providers page) shows the pass's two
windows: **5 hours** and **Weekly**, as the share Cloud reports. Where magpie
supports card actions, a **Use a banked reset** button appears when the plan
has one to spend.

A window Cloud does not report is left out rather than shown as 0, so magpie's
routing never reads "0% left" that Cloud never said.

Every inference answer carries the same two gauges in its headers
(`Stencil-Limit-5h-*`, `Stencil-Limit-7d-*`), and the plugin takes them, so the
card stays current between reads. The plan and the banked resets still come from
`GET /v1/usage` alone.

## Options

Set them in `plugins.json` under the plugin's `options`, or as environment
variables. A value that cannot be read is reported in magpie's log and the
default is used.

| Option | Environment | Default | What it does |
| --- | --- | --- | --- |
| `cloudOrigin` | `STENCIL_CLOUD_URL` | `https://cloud.stencil.so` | Where inference, the roster and usage live. |
| `authOrigin` | `STENCIL_AUTH_URL` | `https://auth.stencil.so` | The OIDC issuer. |
| `clientId` | `STENCIL_CLIENT_ID` | `omp` | The OAuth client. `omp` is the public client omp itself signs in with. |
| `scopes` | — | `openid profile email offline_access` | Scopes asked for. |
| `callbackPort` | `STENCIL_CALLBACK_PORT` | `54547` | First port the sign-in callback tries; the next nine are tried after it. |
| `clientHeader` | `STENCIL_CLIENT_HEADER` | `magpie-omp-pass/<version>` | Value of `X-Stencil-Client`, which Cloud uses to attribute usage. An empty string sends no header. |
| `timeoutMs` | — | `30000` | Deadline for control-plane calls. Inference streams are never given one. |
| `registerOwnClient` | — | `false` | Register a client of our own (RFC 7591) instead of using `omp`. |

## Troubleshooting

| Symptom | Why | What to do |
| --- | --- | --- |
| Account marked as needing a sign-in | Cloud answered 401 and the token could not be renewed | `magpie plugin login omp-pass` |
| `no free port between 54547 and 54556` | Something holds the callback port | Close it, or set `callbackPort` |
| A model is missing | Cloud lists it as unavailable or non-streaming | Nothing to fix; the roster is authoritative |
| "omp pass listed no model for this account" | The roster was unreadable or empty | The previous list is kept; check the account's plan |
| The model list looks stale | A roster read failed | magpie keeps the last good list and says so; the next read retries |

## Spotlight (built-in MCP tools & Pi extension)

Beyond forwarding chat models, Stencil Cloud exposes an attention-ranking API
(`POST /v1/spotlight`, using `whiskers-latest`). Everything lives in this one
repo and shares your `magpie plugin login omp-pass` credential (or
`STENCIL_API_KEY`):

1. **Global MCP tools (automatic via `magpie plugin add`).** `StencilPassPlugin`
   registers three tools through magpie's `tool` hook (`src/plugin.ts`),
   so magpie exposes them automatically at `/mcp/magpie/tools/<plugin>`
   and through the Library MCP router to Claude Code, Codex, Devin, Grok,
   Zed, and Pi. No extra server setup:
   - `spotlight_read`: read a file and return the most relevant sections with
     1-based line numbers for your `intent`.
   - `spotlight_rank`: rank raw text, logs, or an array of items by intent.
   - `spotlight_status`: check credential and live `GET /v1/spotlight` access.

   A standalone stdio entrypoint (`src/mcp-server.ts`) is included for
   clients without magpie.

2. **Pi Harness extension (`src/pi-extension.ts`).** magpie does not install Pi
   `tool_result` extensions into `~/.pi/agent/extensions/`, so link it once
   from this repo. All updates stay in one place:

   ```bash
   bun run setup:pi
   ```

   This writes a one-line loader at `~/.pi/agent/extensions/spotlight.ts`
   pointing to `src/pi-extension.ts`:
   - Shapes large `bash`, `read`, `grep`, and `find` outputs in
     `tool_result` via Spotlight, collapses repeated lines already seen in the
     session, and saves every unshaped output under `sp_1`, `sp_2`, and so on.
   - `spotlight_expand`: recover any hidden line range or search verbatim inside
     a saved `sp_N` output so nothing is ever lost.
   - `spotlight_rank`: rank a file or text block by intent on demand.
   - `/spotlight` command: `status`, `probe`, `on`, `off`, `fallback on|off`.
   - Fails open when unauthenticated or denied (or uses local lexical ranking
     when `/spotlight fallback on` or `PI_SPOTLIGHT_FALLBACK=1` is set).

## Not included

- `/fast` and `/ultrafast` speed tiers.
- Jev and Web Search. They are omp features, not pass models.
- Reasoning-effort variants. The plugin does not declare any, because Cloud
  refuses an effort a model does not take.

## Compliance

The plugin uses only Stencil's public endpoints and the documented OAuth and
inference protocol, with your own account, on your own machine. Stencil's terms
forbid reselling, lending or providing the service to third parties, and forbid
circumventing its limits: this plugin does none of that, and an account should
not be shared.

## Development

```bash
bun run check      # repo invariants + typecheck + full test suite
bun test           # tests only; no network, no account
bun run setup:pi   # install the Pi extension loader
bun run scripts/smoke.ts   # after signing in: one real request per API
```

`scripts/check.ts` enforces the structural rules in `AGENTS.md` (single plugin
export, `resolveFetch()` instead of bare `fetch()`, one owner per shared
helper, no `process.exit()` in scripts, no `as any`).

`scripts/smoke.ts` proves the whole path, magpie to plugin to Cloud, by
sending one small request on each API the pass serves, then prints the quota
card. It goes through a 15-minute gateway key scoped to `omp-pass/*`, removes
that key again whatever happens, never prints it, and never touches an agent's
model settings. It spends a few tokens of the pass.

`DESIGN.md` records the protocol facts the plugin is built on and why each
decision was made.
