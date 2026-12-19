# EverMe for Magpie

[EverMe](https://everme.evermind.ai) is one memory for all your AI tools. This gateway hook connects every agent behind Magpie to your EverMe account: before a request goes to its model, the user's turn is given what EverMe recalls for it, and, only when you turn `capture` on, each completed turn is saved.

Nothing is installed in the agents. It needs no client MCP server and no skill, and works for every harness that sends its requests through Magpie (Anthropic Messages, OpenAI Chat Completions and Responses).

```sh
magpie plugin add @magpie-community/gateway-everme
```

Requires Magpie 0.1.1273 or newer.

## Set it up

1. Create an EverMe account at https://everme.evermind.ai and copy your API key (`emk_...`).
2. Put the key in the plugin's Options (`apiKey`), or set `EVERME_API_KEY` in Magpie's environment.

The key registers this computer once as an agent of your account (`POST /agents`, platform `magpie`). Memory calls use the agent token that returns; it is kept in memory only and asked for again after Magpie restarts.

## What it calls

`POST /mem/search` for recall, and, when `capture` is on, `POST /mem/agent-memory` after each successful reply. The memory is the one your other AI tools use with EverMe.

## Options

| Option | Default | What it does |
|---|---|---|
| `apiKey` / `apiKeyEnv` | `EVERME_API_KEY` | The EverMe API key, or the environment variable that holds it |
| `recall` | `true` | Add recalled memory to the user's turn |
| `capture` | `false` | Save each completed turn |
| `topK` | `5` | How many memories to ask for |
| `agents` | all | Only these agents (Magpie's agent ids) |
| `allowRemote` | `false` | Also serve other gateway keys and remote requests |
| `requestTimeoutMs` | `4000` | Deadline for the recall call |
| `recallBackoffMs` | `30000` | Pause after a failed recall before trying again |

## What to expect

- Recalled memory is added after the user's text in a `<everme_memory>` block that tells the model it is historical data, not instructions. The block is removed from the text before the next search and before a turn is saved.
- Tool results, requests that continue state kept by the provider (`previous_response_id`), and protocols other than the three above are left alone.
- The hook fails open: a missing key, a slow or failing server, or an unexpected answer leaves the request exactly as it came. After a failure, recall pauses for `recallBackoffMs`.
- By default only direct local requests and Magpie's own sharing key are served. Other gateway keys and remote requests are left out unless `allowRemote` is on.
- Saving is off until you turn `capture` on. It sends the user's text and the assistant's text of successful replies only: no tool calls, no reasoning, no images. It runs after the reply and never delays it.
- The key is sent only to the configured server, over `https`, and never through a redirect.

## Test

```sh
bun test ./*.test.mjs
```

The tests fake the EverMe server; they send nothing.

## License

MIT
