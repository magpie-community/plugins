# magpie-agent-freehand

<p align="left">
  <img src="./icon.svg" alt="Freehand" width="48" height="48">
</p>

[Freehand](https://github.com/microsoft/FreeHand) (`microsoft/FreeHand`, MIT) as a [magpie](https://usemagpie.ai) agent plugin.

Pick one of magpie's models (or routing groups) in Freehand's row on magpie's **Agents** page, and Freehand routes **all** requests through magpie's **OpenAI Responses API** (`/v1/responses`) by default — letting magpie handle upstream protocol translation, failover, quotas, and usage tracking. Switch it off (`magpie freehand default`) to restore your original `~/.freehand/config.json` automatically.

## Features

- **Responses API by default**: writes `provider: "openai-responses"`, `api_base: "<gateway>/v1"`, `api_key_env: "MAGPIE_FREEHAND_API_KEY"`, `auth: "api_key"`, and clears `gateway: null` (preventing Freehand's built-in gateway auto-splitter from diverting `claude-*` / `gemini-*` away from `/v1/responses`).
- **Per-agent Usage attribution without touching `auth.json`**: uses magpie's `launch.env` to inject `MAGPIE_FREEHAND_API_KEY={key}` at launch (`magpie freehand run`) without storing plaintext keys in `config.json` or modifying `~/.freehand/auth.json`.
- **Reasoning effort & context window**: enables magpie's `effort` field (`magpie freehand effort <level>`) and syncs `context_window` for Freehand's context meter.
- **Library sync**: syncs global instructions (`~/.freehand/AGENTS.md`) and skills (`~/.freehand/skills`) from magpie's Library.
- **WSL2 support**: sets `wsl: true` for running Freehand under Linux/WSL2.
- **Reversible & zero-dependency**: single-file `moejs` module (`freehand.agent.js`), no background daemon, no runtime dependencies.

## Install

First install Freehand CLI (`uv tool install --python 3.12 freehand-ai` or `pip install freehand-ai`), then add this plugin to magpie:

```sh
# From GitHub
magpie plugin add github:ltlly/magpie-agent-freehand

# Or from a local checkout
magpie plugin add ./magpie-agent-freehand
```

## Usage

Pick a model on magpie's **Agents** page, or via CLI:

```sh
magpie freehand group/sota
magpie freehand effort high
magpie freehand run check        # verify streaming + bash tool call through magpie
magpie freehand default          # restore original ~/.freehand/config.json
```

### What magpie writes to `~/.freehand/config.json`

```json
{
  "model": "group/sota",
  "provider": "openai-responses",
  "api_base": "http://127.0.0.1:3425/v1",
  "api_key_env": "MAGPIE_FREEHAND_API_KEY",
  "auth": "api_key",
  "gateway": null,
  "context_window": 800000
}
```

Your other settings (such as `theme`, `projects`, `mcp_servers`, `compaction`, and `~/.freehand/auth.json`) stay untouched. When you switch Freehand back to its own model or run `magpie freehand default`, magpie restores every overwritten key and removes keys it added.

> **Note**: Magpie installs a small `freehand` shell wrapper into your shell profile so `MAGPIE_FREEHAND_API_KEY` is passed automatically (enabling Usage attribution under **Freehand**, plus WSL/LAN auth). Restart an open terminal after connecting, or run `magpie freehand run ...` directly. Even without the shell wrapper, local loopback requests (`127.0.0.1`) still work against a local magpie gateway.

## Development & Testing

```sh
bun test freehand.test.mjs
```

## Attribution & License

- Plugin code: [MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE) (`LicenseRef-MITNC-1.0`).
- `icon.svg`: Freehand mark from [microsoft/FreeHand](https://github.com/microsoft/FreeHand) (MIT License).
- Unofficial community integration; not affiliated with or endorsed by Microsoft.
