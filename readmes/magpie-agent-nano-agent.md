# nano-agent for Magpie

[中文说明](README.zh-CN.md) · [Magpie agent plugin reference](https://usemagpie.ai/docs/plugins#agent-plugins)

A community Agent plugin for Magpie. It adds nano-agent to **Agents** so you can choose the default model there. Requires nano-agent on PATH with per-model protocol support and OpenAI Responses. Tested with Magpie 0.1.6343.

## Connect

```sh
magpie plugin add github:mizy/magpie-agent-nano-agent
magpie models nano-agent
```

Choose a model in Agents → nano-agent, or run `magpie nano-agent <provider/model>` with a listed ID. Restart nano-agent. Use `/model` to switch for a conversation. Explicit CLI choices and resumed sessions can override the startup model.

Magpie writes the startup model and one reserved profile, `modelProfiles.magpie-gateway`, in `~/.nano-agent.yaml`. It contains the agent gateway key in plaintext. Keep this file private (mode 0600). Existing profiles, including `magpie`, stay separate. To restore the previous settings, run `magpie nano-agent disconnect` before removing the plugin.

## Routing

The plugin picks Responses for native Responses models, Messages for native Anthropic models without Chat, and Chat Completions otherwise. If endpoint metadata is absent, Codex defaults to Responses. The catalog carries advertised context size, image capability and supported reasoning levels when available.

For an account-specific alias, get the account's **pin** from the local gateway's `GET /v1/magpie/accounts?provider=codex`. Use a gateway key restricted to that account and model. Supply it via the environment variable printed by this example. From a clone of this repository, replace the sample pin and model, then merge the printed entries under `modelProfiles` outside the managed profile.

```sh
node examples/accounts.mjs demo codex/EXAMPLE gpt-6.2-sol
nano-agent --model demo-gpt-6.2-sol
```

The example targets localhost port 3425. The header selects a route. Enforce access with gateway-key restrictions. The plugin never issues keys or imports subscription credentials. Confirm the provider account in Magpie Usage. User-created aliases survive disconnect.

## Library and development

With the default nano-agent data directory, Library can install instructions into `~/.nano-agent/AGENTS.md`, skills into `~/.nano-agent/skills/extra` and Claude-format MCP entries into `~/.nano-agent/mcp.json`. Review trusted servers before using `nano-agent mcp tools <server>` or `nano-agent mcp call <server> <tool> [json]`. MCP is opt-in through the CLI.

Run `npm test` with Node 24. No install step is needed. Use `magpie plugin add "$PWD"` to test a checkout. The npm package name is reserved here for packaging purposes only. Install from GitHub.
