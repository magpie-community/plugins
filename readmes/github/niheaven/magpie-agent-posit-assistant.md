# Posit Assistant for Magpie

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

`~/.posit/assistant/settings.json`: `defaultModel.id` (the model picked) and `defaultModel.provider: "magpie"`.

The Magpie provider stays enabled even if `providers.default.enabled` is false. For your other providers, the Agents picker respects provider defaults, explicit `enabled` settings and the `models.allow` and `models.deny` lists in `providers.json`. If two providers declare the same model ID, the first visible entry wins.

Magpie puts back what you had in both places when it lets go of the agent. Your other providers, your own models, and `defaultModel.thinkingEffort` and `defaultModel.webSearch` are never touched.

**Key.** Posit Assistant strips reserved headers such as `Authorization`, so the key is supplied through `apiKeyHelper`, a shell one-liner. Use a named gateway key of letters, digits and `. _ : @ + = / -`; any other character is refused rather than written.

**Positron.** Positron ignores any provider entry that contains `apiKeyHelper`, including its `baseUrl`, and cannot save its own provider changes while one is there. While magpie is connected, the magpie provider is hidden in Positron's UI. Posit Assistant itself (`pa` and the desktop app) works.

## The Library: skills, instructions, MCP

- skills: `~/.posit/assistant/skills`
- instructions: `~/.posit/assistant/AGENTS.md`
- MCP: this folder is also a Posit Assistant plugin (`magpie`), in the Claude Code `plugin.json` + `marketplace.json` format. Posit Assistant reads a plugin's MCP servers from the installed plugin's `.mcp.json`, and magpie's Library writes that file in its `claude` format. The repository carries no gateway address or key.

To turn MCP on:

1. In Posit Assistant, `/plugin` → **Marketplaces** → add `niheaven/magpie-agent-posit-assistant`.
2. **Browse** → install `magpie`, and consent to its MCP servers when asked.
3. The Library then writes on its own: with the MCP router off, each ticked server; with it on, one hub entry. Restart Posit Assistant after a write.

A panel at the end of magpie's Agents page repeats these steps.

Consent is bound to a server's configuration. While that stays the same, no new consent is needed; with the router on there is one hub entry and ticking servers does not touch the file. If the gateway address or key changes, or a server is newly ticked while the router is off, re-enable `magpie` in the plugin manager.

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
