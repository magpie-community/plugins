# Tensorwire Provider for Magpie and OpenCode

Connects **Magpie** and **OpenCode** to [Tensorwire](https://tensorwire.ai), an OpenAI-compatible inference exchange for open-weight models on a fixed four-tier rate card (`https://api.tensorwire.ai/v1`).

## Features

- Adds the `tensorwire` OpenAI-compatible provider (`@ai-sdk/openai-compatible` at `https://api.tensorwire.ai/v1`, `maxConcurrency: 2`) without overwriting user settings in `plugins.json` or `opencode.json`.
- Prompts for a Tensorwire API key (`tw_live_...`) created at <https://tensorwire.ai/dashboard#apikeys>, or reads `TENSORWIRE_API_KEY` from the environment.
- Discovers live served models from `GET /v1/models` with `context_window` and `context_length` limits.
- Seeds Tensorwire auto routes (`auto`, `auto:standard`, `auto:capable`, `auto:highly-capable`, `auto:flagship`, `auto:agentic`) with Tensorwire's fixed per-1M token buyer rates.

## Install

### In Magpie

1. Run:

```bash
magpie plugin add @tensorwire/opencode-auth
magpie plugin login tensorwire
```

Or open **Plugins → Discover** and search for `@tensorwire/opencode-auth` or `Tensorwire` (or install from `https://github.com/tensorwire/magpie-provider-tensorwire`).

2. Create a key at <https://tensorwire.ai/dashboard#apikeys> and enter your `tw_live_...` API key.

### In OpenCode

Add `"@tensorwire/opencode-auth"` to `"plugin"` in `opencode.json` (leave `"provider.tensorwire"` unset so the plugin seeds all routes cleanly):

```json
{
  "plugin": ["@tensorwire/opencode-auth"]
}
```

## Fixed four-tier rate card (buyer rates per 1M tokens)

| Route | Tier | Input | Output | Cache hit |
| --- | --- | --- | --- | --- |
| `auto`, `auto:standard`, `auto:agentic` | Standard | $0.021 | $0.121 | $0.0018 |
| `auto:capable` | Capable | $0.047 | $0.305 | $0.0040 |
| `auto:highly-capable` | Highly capable | $0.058 | $0.347 | $0.0049 |
| `auto:flagship` | Flagship | $0.016 | $0.42 | $0.0014 |

All served models for your key's tier are listed dynamically after sign-in via `GET /v1/models`.

## Links

- Docs: <https://tensorwire.ai/docs#sdks>
- Models and pricing: <https://tensorwire.ai/pricing>
- Support: <https://tensorwire.ai/contact>

## License

MIT
