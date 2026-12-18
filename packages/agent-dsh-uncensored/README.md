# @magpie-community/agent-dsh-uncensored

Magpie Agent plugin for [DeepSeek Harness Uncensored](https://github.com/Water-Run/deepseek-harness-uncensored) (`~/.dsh-uncensored`).

Adds **DeepSeek Harness Uncensored** (`dsh-uncensored`) as an independent agent card on Magpie's **Agents** page, running side-by-side with the built-in official DeepSeek Harness (`~/.dsh`) without interfering with each other.

## Install

```sh
magpie plugin add @magpie-community/agent-dsh-uncensored
```

## How it works

DeepSeek Harness Uncensored keeps its desktop patch layer as a top-level YAML array (`~/.dsh-uncensored/profiles/desktop/cordis.patch.yml`) and reads provider API keys from `~/.dsh-uncensored/.env` and `~/.dsh-uncensored/.credentials.yaml`.

1. **`dsh-uncensored.agent.js`** declares the `dsh-uncensored` agent so Magpie writes the selected model, model catalog, gateway URL, and per-agent gateway key to `~/.dsh-uncensored/magpie-state.json`.
2. **`index.mjs` + `sync.mjs`** run in Magpie's Bun plugin host, watching `magpie-state.json` and atomically syncing:
   - `magpie` (`openai-completions`) and `magpie-anthropic` (`anthropic-messages`, for Claude and `/v1/messages`-only models) plus `agent-default-model` into `cordis.patch.yml`, preserving all existing user providers and patch entries.
   - `MAGPIE_GATEWAY_KEY` into `.env` and `.credentials.yaml`.
3. On disconnect (or plugin disable/removal), the injected providers and `MAGPIE_GATEWAY_KEY` are removed and the previous `agent-default-model` (saved in `~/.dsh-uncensored/magpie-backup.json`) is restored cleanly.

Restart DeepSeek Harness Uncensored after changing its model.
