# Posit Assistant for Magpie

[![CI](https://github.com/niheaven/magpie-agent-posit-assistant/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/niheaven/magpie-agent-posit-assistant/actions/workflows/ci.yml)
[![Version](https://img.shields.io/github/package-json/v/niheaven/magpie-agent-posit-assistant?label=version)](CHANGELOG.md)

English | [中文](README.zh-CN.md)

[Posit Assistant](https://assistant.posit.co) as a [Magpie](https://usemagpie.ai) agent. Pick one of magpie's models for it on magpie's Agents page, and its own provider and default model point at magpie's gateway.

Package: `magpie-agent-posit-assistant` · Plugin name in Magpie: `Posit Assistant` · [Changelog](CHANGELOG.md)

## Contents

- [Install](#install)
- [Usage](#usage)
- [What it writes](#what-it-writes)
- [The Library: skills, instructions, MCP](#the-library-skills-instructions-mcp)
- [Development](#development)

## Install

In Magpie → Plugins → Discover, install from the repository, or run:

```sh
magpie plugin add github:niheaven/magpie-agent-posit-assistant
```

## Usage

1. Pick a model for Posit Assistant on magpie's Agents page.
2. Restart Posit Assistant. It reads its files at start.

## What it writes

`~/.posit/ai/providers.json`, under `providers.custom.magpie`:

```json
{
  "enabled": true,
  "type": "openai-compatible",
  "baseUrl": "<magpie gateway>/v1",
  "apiKeyHelper": { "command": "echo <gateway key>" },
  "models": { "discovery": "off", "custom": [ ...one entry per magpie model... ] }
}
```

The Magpie provider uses `openai-responses` unless **Wire protocol** in its settings chooses `openai-chat`, `anthropic-messages` or `google-generative`. `endpoints` gives each protocol its gateway base URL (`/v1` except Gemini's `/v1beta`), and Magpie translates the protocol to the upstream one when needed. A Magpie model that `images` sets gets `supportedInputMediaTypes` (`image/png`, `image/jpeg`, `image/gif`, `image/webp`) so Posit Assistant keeps image attachments. A model whose id or name says `claude`, `gemini` or `gpt`/`o1`/`o3`/`o4` gets `family` (`claude`, `gemini`, `gpt`) for Posit Assistant's prompt selection.

`~/.posit/assistant/settings.json`: `defaultModel.id` (the model picked) and `defaultModel.provider: "magpie"`.

The Magpie provider stays enabled even if `providers.default.enabled` is false. For your other providers, the Agents picker respects provider defaults, explicit `enabled` settings and the `models.allow` and `models.deny` lists in `providers.json`. If two providers declare the same model ID, the first visible entry wins.

If the selected Magpie model disappears from the list, sync stops before replacing the provider or startup settings. The existing list may be stale, and the gateway may no longer serve that model. Restore its visibility or choose another model on the Agents page to resume syncing.

Disconnecting restores the previous provider and startup model. Sync leaves your other providers, your own models and Posit Assistant’s conversation defaults alone.

All Magpie models advertise native web search. **Web search** edits Posit Assistant’s default for new conversations (`defaultModel.webSearch`); you can change it in a conversation. **Effort** sits beside the model and asks the gateway for that effort; Posit Assistant’s own thinking effort picker stays in its conversation UI. **Wire protocol** edits `providers.custom.magpie.protocol` in `providers.json`.

**Key.** Posit Assistant strips reserved headers such as `Authorization`, so the key is supplied through `apiKeyHelper`, a shell one-liner. Use a named gateway key of letters, digits and `. _ : @ + = / -`; any other character is refused rather than written.

**Positron.** Positron ignores any provider entry that contains `apiKeyHelper`, including its `baseUrl`, and cannot save its own provider changes while one is there. While magpie is connected, the magpie provider is hidden in Positron's UI. Posit Assistant itself (`pa` and the desktop app) works.

## The Library: skills, instructions, MCP

- skills: `~/.posit/assistant/skills`
- instructions: `~/.posit/assistant/AGENTS.md`
- MCP: this folder is also a Posit Assistant plugin (`magpie`), in the Claude Code `plugin.json` + `marketplace.json` format. Posit Assistant reads a plugin's MCP servers from the installed plugin's `.mcp.json`, and magpie's Library writes that file in its `claude` format. The repository carries no gateway address or key.

To turn MCP on:

1. In Posit Assistant, `/plugin` → **Marketplaces** → add `niheaven/magpie-agent-posit-assistant`.
2. **Browse** → install `magpie`, and consent to its MCP servers when asked.
3. Turn on **Library › MCP router** (recommended) and select servers for Posit Assistant. Restart Posit Assistant after the Library writes `.mcp.json`.

A panel at the end of magpie's Agents page repeats these steps.

- **Routing.** Magpie writes one hub entry for routed servers. Changing which servers use that entry leaves the file unchanged. Direct servers get individual entries.
- **Tool defaults.** In **Library › MCP servers**, open a server's tool list and expand a tool. Magpie fills in missing top-level arguments such as `language` for all agents using that tool through Magpie. Explicit values, including `false` and `0`, win. Direct calls that bypass Magpie skip these defaults.
- **Consent.** If the written server configuration changes, for example after changing the gateway address or key or adding a direct server, re-enable `magpie` in the Posit plugin manager and approve the changes.

Install the Posit plugin before the Library writes; without it, the Library makes an empty file in the plugin cache folder.

## Development

For local development, pick the folder containing this `package.json` or pass its path to `magpie plugin add`.

No runtime or development dependencies; Node.js 22.12+ (or Bun).

```sh
node scripts/check.mjs       # syntax check
node --test tests/*.test.mjs # unit tests
```

## License

[MIT License](LICENSE) · Copyright © 2026 Hsiao-nan Cheung
