# EverOS for Magpie

[EverOS](https://evermind.ai/everos) is the context and memory layer for your organization's AI agents. This gateway hook gives every agent behind Magpie the same long-term memory: before a request goes to its model, the user's turn is given what EverOS recalls for it, and, only when you turn `capture` on, each completed turn is saved.

Nothing is installed in the agents. It needs no client MCP server and no skill, and works for every harness that sends its requests through Magpie (Anthropic Messages, OpenAI Chat Completions and Responses).

```sh
magpie plugin add @magpie-community/gateway-everos
```

Requires Magpie 0.1.1273 or newer.

## Set it up

1. Get an EverOS Cloud API key at https://evermind.ai/everos, or run your own EverOS server.
2. Put the key in the plugin's Options (`apiKey`), or set `EVEROS_API_KEY` in Magpie's environment.
3. For your own server, set `serverUrl`. Plain `http` is accepted only for `localhost`.

Memory is kept per `userId` and `projectId`. Use the same `userId` on every computer that should share one memory. The hook sends requests as the app `magpie`.

## What it calls

`POST /api/v2/memory/search` for recall, and, when `capture` is on, `POST /api/v2/memory/add` after each successful reply and `POST /api/v2/memory/flush` every `flushEvery` turns of a session, which is when EverOS extracts memories.

## Options

| Option | Default | What it does |
|---|---|---|
| `apiKey` / `apiKeyEnv` | `EVEROS_API_KEY` | The API key, or the environment variable that holds it |
| `serverUrl` | `https://api.evermind.ai` | EverOS Cloud, or your own server |
| `userId` | `magpie-user` | Whose memory to read and write |
| `projectId` | `default` | The EverOS project |
| `flushEvery` | `5` | Turns of a session between extractions, when `capture` is on |
| `recall` | `true` | Add recalled memory to the user's turn |
| `capture` | `false` | Save each completed turn |
| `topK` | `5` | How many memories to ask for |
| `agents` | all | Only these agents (Magpie's agent ids) |
| `allowRemote` | `false` | Also serve other gateway keys and remote requests |
| `requestTimeoutMs` | `4000` | Deadline for the recall call |
| `recallBackoffMs` | `30000` | Pause after a failed recall before trying again |

## What to expect

- Recalled memory is added after the user's text in a `<everos_memory>` block that tells the model it is historical data, not instructions. The block is removed from the text before the next search and before a turn is saved.
- Tool results, requests that continue state kept by the provider (`previous_response_id`), and protocols other than the three above are left alone.
- The hook fails open: a missing key, a slow or failing server, or an unexpected answer leaves the request exactly as it came. After a failure, recall pauses for `recallBackoffMs`.
- By default only direct local requests and Magpie's own sharing key are served. Other gateway keys and remote requests are left out unless `allowRemote` is on.
- Saving is off until you turn `capture` on. It sends the user's text and the assistant's text of successful replies only: no tool calls, no reasoning, no images. It runs after the reply and never delays it.
- The key is sent only to the configured server, over `https`, and never through a redirect.

## Test

```sh
bun test ./*.test.mjs
```

The tests fake the EverOS server; they send nothing.

## License

MIT
