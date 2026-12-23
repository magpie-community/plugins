# opencode-sim-auth

[Sim](https://www.sim.ai) as an **OpenCode provider plugin for magpie** — a
small reverse proxy in magpie's plugin host that gives Sim's models and
workflows an OpenAI-compatible face, so any agent that talks to magpie's
gateway (`http://127.0.0.1:3425/v1`) can pick them as `sim/<model>`.

## Why a translator

Sim is not an OpenAI-style model API. A Sim workspace holds **workflows**
(graphs), and a model runs inside an Agent block whose model is fixed in that
graph. A workflow runs with

```
POST https://www.sim.ai/api/v2/workflows/<id>/execute
{"input": {...}, "run": {"source": "draft"}}
```

with the API key in `X-API-Key` (not `Authorization: Bearer` — Sim reserves
Bearer for OAuth). There is no `/v1/chat/completions` and no public base URL
for one, so this plugin does the talking:

| magpie/agent speaks | plugin calls |
| --- | --- |
| `GET /v1/models` | `GET /api/v2/blocks/agent` (Sim's model catalog) + `GET /api/v2/workflows` |
| `POST /v1/chat/completions` (`model: "sim/<sim-model-id>"`) | `POST /api/v2/workflows/<id>/execute` on a one-Agent workflow for that model |
| `messages[]` | system messages → `input.system`, the conversation → `input.prompt` |
| streamed response wanted | Sim's run result re-emitted as OpenAI SSE chunks |
| `usage` | Sim's `output.tokens` → `prompt_tokens` / `completion_tokens` / `total_tokens` |

## Choosing models

The picker lists Sim's own catalog, taken live from the Agent block in the
workspace, plus short aliases for the models people ask for by name:

| alias | Sim model id |
| --- | --- |
| `sim/auto` | `sim-auto` (Sim picks a model per run, with provider fallback) |
| `sim/opus` | `claude-opus-5-6` |
| `sim/sonnet` | `claude-sonnet-5-6` |
| `sim/haiku` | `claude-haiku-5-5` |
| `sim/astra` | `gpt-6.3-astra` |
| `sim/sol` | `gpt-6.2-sol` |
| `sim/luna` | `gpt-6-luna` |
| `sim/gemini` | `gemini-4-neon` |
| `sim/flash` | `gemini-3.8-flash` |
| `sim/grok` | `grok-4.7` |
| `sim/deepseek` | `deepseek-v4-pro` |
| `sim/glm` | `glm-5.3` |
| `sim/kimi` | `kimi-k3.1-pro` |
| `sim/qwen` | `qwen4-max` |
| `sim/mistral` | `mistral-large-4` |

Every model in the catalog is addressable by its own id too
(`sim/claude-opus-5-6`, `sim/gpt-6.3-astra`, `sim/gemini-4-neon`, …);
magpie exposes the first 24 of a provider's list by default, which covers the
aliases and the top of the catalog. To surface another one:

```sh
magpie provider models sim +claude-opus-5-6   # or any id from the catalog
```

How a catalog model runs: the first request for a model creates one small
workflow named `magpie-<model>` in the workspace —

```ts
export default workflow('magpie-claude-opus-5-6', …, () => {
  const start = trigger.start('Start', { inputFormat: { system: 'string', prompt: 'string' } })
  const answer = agent('Answer', {
    model: 'claude-opus-5-6',
    messages: [
      { role: 'system', content: t`<start.system>` },
      { role: 'user', content: t`<start.prompt>` },
    ],
  })
  start.to(answer)
})
```

— and runs it as a draft (`run.source: "draft"`, no deployment needed). Later
requests reuse that workflow. The workflows are visible in Sim's canvas, so you
can add tools, blocks or memory to one and the gateway will keep using it. A
workspace workflow of your own is callable by its name (`sim/default-agent`);
its Start fields are filled with the prompt, and its output is returned as-is.

## Install

From the GitHub repository (listed in magpie's **Plugins → Discover** under
GitHub plugins, topic `magpie-plugin`):

```sh
magpie plugin add github:chengyixu/opencode-sim-auth
magpie plugin login sim          # paste the Sim API key (sk-sim-…)
magpie provider test sim         # tiny request through the workflow
```

Or from a local checkout:

```sh
magpie plugin add ./opencode-sim-auth
```

The key is kept in `~/.config/magpie/plugin-auth.json` under `sim` (mode 600),
like OpenCode's `auth.json`.

If the magpie app was already running when the plugin was added or edited,
nudge it so the gateway picks the provider up:

```sh
magpie plugin off sim && magpie plugin on sim
```

Then the gateway serves it:

```sh
curl -s http://127.0.0.1:3425/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"sim/opus","messages":[{"role":"user","content":"hi"}]}'
```

Pi (and the other agents magpie connects) gets the models in its catalog
automatically as `sim/opus`, `sim/astra`, … under the `magpie` provider.

## Options

```sh
magpie plugin options sim '{"workspaceId":"4f5036fc-7470-468a-b66c-8235f98f9ad7"}'
```

| option | meaning | default |
| --- | --- | --- |
| `workspaceId` | the Sim workspace whose catalog is listed and whose `magpie-*` workflows are created | `4f5036fc-7470-468a-b66c-8235f98f9ad7` |
| `baseUrl` | a self-hosted Sim's origin | `https://www.sim.ai` |

## Limits (by Sim's shape, not by choice)

- **One run per completion.** Sim workflows answer, they don't do multi-turn
  tool loops. OpenAI `tools` / `tool_choice` are ignored.
- **No streaming from Sim.** The workflow runs synchronously (`/execute`); this
  plugin then emits the finished text as SSE chunks so streaming agents work.
  Sim's true token stream lives on its *chat deployment* endpoint
  (`POST /api/chat/<slug>`), which needs a deployed workflow — not wired up yet.
- **Costs are zero.** Sim bills its own credits and `/execute` has no price;
  token counts are returned, cost is reported as 0.
- **Draft runs.** `magpie-*` workflows are created as drafts and run with
  `{"run":{"source":"draft"}}`, which needs a personal API key (Sim API keys
  are). A hand-built deployed workflow runs live.
- **Caching.** The model catalog is cached 10 min per key; the workspace
  workflow list 60 s.
- **Prefixed catalog variants** (`azure/…`, `bedrock/…`, `vertex/…`) are left
  out of the picker; the provider's own ids and `sim-auto` are listed.
- The default workspace's `default-agent` is an echo stub: it returns whatever
  it's given.

## Files

- `index.mjs` — the plugin: `config`, `auth` (api method + `loader().fetch`),
  `provider.models`, `chat.headers`.
- `package.json` — `main: ./index.mjs`, `magpie.name: "Sim"`, `magpie.icon`.
- `LICENSE` — MIT.

## Quota

The plugin implements magpie's `auth.usage` hook, so the account card in **Providers**, `magpie quota` and `GET /v1/magpie/quotas` show Sim's plan, billing period, remaining credits and storage use. It reads `GET /api/v2/billing/status?workspaceId=…` and needs a **personal API key** (workspace keys get `credits: null` from Sim).

## Publishing

The plugin lives in its own public GitHub repository with the
**`magpie-plugin`** topic, which is how magpie's plugin directory lists it
(no pull request to `magpie-community/plugins` needed). Publishing the same
package to npm as `opencode-sim-auth` lets magpie install it from npm too;
the keywords `magpie` / `magpie-plugin` make it searchable in magpie's
Plugins page.
