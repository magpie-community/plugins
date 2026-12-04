# @magpie-community/agent-freehand

[FreeHand](https://github.com/microsoft/FreeHand) (`freehand`) as a magpie
agent. magpie has no setup of its own for FreeHand; with this plugin it is on
magpie's Agents page like the agents magpie ships with.

```sh
magpie plugin add @magpie-community/agent-freehand
```

Then pick one of magpie's models in FreeHand's row. magpie writes into
`~/.freehand/config.json`:

```json
{
  "model": "provider/model",
  "context_window": 200000,
  "gateway": {
    "api_base": "http://127.0.0.1:3425/v1",
    "api_key_env": "MAGPIE_GATEWAY_KEY"
  }
}
```

`context_window` is written when the selected model reports a known positive
context window so FreeHand's context meter works out of the box (and omitted
otherwise). Note that a top-level `context_window` also overrides FreeHand's
own lookup if you switch models with `/model` inside FreeHand until magpie
updates the config again.

FreeHand's gateway route points every model at one OpenAI-compatible service.
The model name picks the API: Responses for most models, Messages for ids with
`claude-`, and Chat Completions for ids with `gemini-`. magpie's gateway serves
all three.

The gateway's key comes from the environment variable named by
`gateway.api_key_env`. FreeHand's Anthropic provider refuses to send without
one, so models whose id contains `claude-` need it. While FreeHand is on one of
magpie's models, magpie puts a function named `freehand` in your shells: it
runs `magpie freehand run`, which starts freehand with `MAGPIE_GATEWAY_KEY` set
to the agent's own key. Standalone commands and flags (`login`, `logout`, `gc`,
`update`, `--version`, `--help`, `-h`) bypass the wrapper via `launch.plain`.
Started outside magpie (its desktop app, an IDE, a
script), freehand needs `MAGPIE_GATEWAY_KEY` set for those models; ids without
`claude-` use Responses or Chat Completions and work without it against
magpie's loopback gateway. No secret is written into the file.

magpie writes the two gateway keys in place, so your other `gateway` members
and every other setting stay. Picking FreeHand's own model again, or switching
it off, puts the keys back and takes the shell function away. The `model` key
is removed rather than restored to an older value. Restart freehand after a
change: it reads the file when a session starts.

Library gives FreeHand the shared instructions in `~/.freehand/AGENTS.md`,
the skills in `~/.freehand/skills/`, and MCP servers under `mcp_servers` in
`~/.freehand/config.json`, beside the model and the gateway keys. Writing MCP
servers needs magpie 0.1.5530 or later. Servers you add with `freehand mcp
add` stay.

How agent plugins work: [usemagpie.ai/docs/plugins#agents](https://usemagpie.ai/docs/plugins#agents).
