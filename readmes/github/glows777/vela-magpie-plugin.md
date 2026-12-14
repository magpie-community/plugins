# magpie-agent-vela

[Vela](https://github.com/glows777/vela) as a magpie agent: magpie writes its
gateway into `~/.vela/config.json`, with every model it offers, so Vela's
`/model` picker, Ctrl+P cycling and Ctrl+S "save default" work on magpie's
models without a restart. A model picked on magpie's Agents page (or with
`magpie vela <model>`) is the default Vela starts on next.

## Install

With Magpie and Vela installed, add the plugin from GitHub.

```sh
magpie plugin add github:glows777/vela-magpie-plugin
```

In Magpie, open **Agents → Vela** and choose a model. Start a new Vela session to use it. You can also choose a model from the terminal.

```sh
magpie ls                      # Vela is listed
magpie vela codex/gpt-6.2-sol  # from the model list magpie offers
```

With the agent on a model, `~/.vela/config.json` gets:

```json
{
  "model": "magpie/codex/gpt-6.2-sol",
  "providers": {
    "magpie": {
      "api": "openai-responses",
      "baseUrl": "http://127.0.0.1:3425/v1",
      "apiKey": "<magpie's key for Vela>",
      "compat": { "store": false },
      "models": [{ "id": "codex/gpt-6.2-sol", "contextWindow": 500000, "maxTokens": 128000, "reasoning": true, "thinkingLevelMap": { "off": null, "low": "low", "…": "…" }, "cost": { "input": 2, "output": 10 } }]
    }
  }
}
```

`providers` is merged member by member: magpie writes `providers.magpie`
beside the user's own providers and, on Disconnect, takes only that entry out
and puts back what the file had before.

## Library

Vela is a Library agent too (Library ‹ Agents), with the three places it reads:

| Part | Path |
| :-- | :-- |
| Instructions | `~/.vela/AGENTS.md` (Vela's user-level context file, loaded before every conversation) |
| MCP servers | `~/.vela/config.json` (the `mcpServers` object inside it, in Claude's format) |
| Skills | `~/.vela/skills` (one of Vela's user skill directories) |

Vela keeps `mcpServers` inside `config.json` beside every other setting rather
than in a file of its own, so that is the MCP file magpie writes: it splices
`mcpServers.<name>` into the file one server at a time and leaves the model,
`providers`, `lark` and the rest alone. A server ticked for Vela in Library ›
MCP reaches Vela at its next start (Vela reads `config.json` once, at start).

One field and one transport don't carry over:

- magpie writes a server's **call timeout** in Claude Code's milliseconds and
  Vela reads `timeout` as seconds, so leave `call-timeout` empty on a server
  Vela is given; Vela then waits its own 60s.
- magpie writes an **SSE** server as `type: "sse"`, which Vela refuses (it
  speaks stdio and streamable HTTP only). Point such a server at its
  streamable HTTP endpoint, usually `/mcp` instead of `/sse`.

## Switching

| Where | What it changes |
| :-- | :-- |
| Vela `/model` (Ctrl+L), typed search | the running session, at once |
| Vela Ctrl+P / Shift+Ctrl+P | cycles the session through `enabledModels`, or every available model |
| Vela Ctrl+S in the picker | the session and the user default in `~/.vela/config.json` |
| `magpie vela <model>` | the default Vela starts on next (restart Vela) |
| magpie Agents page | the same, with a picker of magpie's models |
| `magpie save <name>` / `magpie use <name>` | every agent's setting at once, Vela among them |

A model picked in Vela with Ctrl+S is recognised by the plugin as one of
magpie's: the agent row keeps showing it, and Disconnect puts the user's own
default back.

## Notes

- The row shows Vela's own app icon (`apps/desktop/src/assets/vela-icon-180.png`),
  embedded as a `data:image` URI in `vela.agent.js`: magpie keeps it as a
  plugin's own icon, so the plugin needs no file beside it.
- Vela reads `config.json` when it starts; a model picked in magpie reaches a
  running Vela at its next start. Models switched inside Vela need no restart.
- In Vela's agent settings in magpie, **Default thinking level** reads and writes
  `thinkingLevel` in `~/.vela/config.json`. `magpie vela thinking high` sets it
  from the terminal. New Vela sessions use this default within the model's
  supported range. In Vela's `/thinking` picker, Ctrl+S updates the shared
  default and Enter changes the current session only.
- This setting requires a magpie release with `agent.settings` support (tested
  with 0.1.5421). When upgrading from the gateway effort picker, note the level
  shown by `magpie vela effort` and run `magpie vela effort default` **before**
  replacing the plugin. Set the shared default to the noted level if desired.
  The model catalog maps magpie's `none` to Vela's `off` and omits `ultra`.
- Models carry magpie's context window, output limit, image input, reasoning
  levels and per-token price (`pricing` × 1e6 → Vela's per-million cost).
- Vela does not send a `Vela` User-Agent; magpie counts its calls by the
  gateway key written into the provider (`apiKey`).
