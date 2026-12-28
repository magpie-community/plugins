# @magpie-community/agent-reeve

[Reeve](https://github.com/MokitaStark/reeve-releases) as a magpie agent.
magpie has no built-in setup for Reeve; with this plugin it appears on
magpie's Agents page alongside built-in agents.

```sh
magpie plugin add @magpie-community/agent-reeve
```

Pick one of magpie's models in Reeve's row and magpie writes the gateway
endpoint, Reeve's per-agent key, `defaultModel`, and the synced model catalog
into `~/.config/reeve/models.json`:

```json
{
  "version": 1,
  "defaultModel": "anthropic/claude-sonnet-4-6",
  "gateway": {
    "baseUrl": "http://127.0.0.1:3425/v1",
    "apiKey": "magpie-reeve-key"
  },
  "models": {
    "local-model-uuid": {
      "id": "local-model-uuid",
      "name": "Local OpenAI",
      "provider": "openai-compatible",
      "vendor": "openai",
      "baseUrl": "https://api.openai.com/v1",
      "model": "gpt-4.1-mini",
      "source": "reeve",
      "contextWindow": 128000,
      "maxOutputTokens": 16384
    },
    "anthropic/claude-sonnet-4-6": {
      "id": "anthropic/claude-sonnet-4-6",
      "name": "Claude Sonnet 4.6",
      "provider": "openai-compatible",
      "contextWindow": 200000,
      "maxOutputTokens": 16384,
      "inputPrice": 3,
      "outputPrice": 15,
      "cacheReadPrice": 0.3,
      "cacheWritePrice": 3.75
    }
  }
}
```

Reeve writes its own locally configured models with `"source": "reeve"`. Using
`merge: ["models"]` and `own()`, magpie preserves Reeve's own entries and lets
you switch back to any local Reeve model from the same picker. Turning the
switch off removes magpie's `gateway` block and synced models and restores
`defaultModel` so Reeve falls back to its own default model.

`connect()` normalizes context windows (`2048`–`4000000`, default `256000`) and
output limits (`1`–`1000000`, default `128000`, capped below `contextWindow`),
and converts per-token USD pricing (`prompt`, `completion`, `input_cache_read`,
`input_cache_write`) into per-million-token values (`inputPrice`, `outputPrice`,
`cacheReadPrice`, `cacheWritePrice`).

How agent plugins work: [usemagpie.ai/docs/plugins#agents](https://usemagpie.ai/docs/plugins#agents).
