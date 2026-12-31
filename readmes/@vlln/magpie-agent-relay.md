# @vlln/magpie-agent-relay

A [magpie](https://usemagpie.ai) agent plugin for **Relay**. It adds a Relay row to magpie's Agents page so Relay can be recognized, configured and switched like any standard agent — without modifying magpie or coupling Relay core to magpie.

## Install

Once published to npm:

```sh
magpie plugin add @vlln/magpie-agent-relay
```

Or directly from GitHub / a local checkout:

```sh
magpie plugin add github:vlln/magpie-agent-relay
magpie plugin add /path/to/magpie-agent-relay
```

This repository carries the GitHub topic `magpie-plugin`, so magpie's Plugins → Discover → Unofficial lists it automatically under your own name (marked unreviewed, as with any third-party plugin).

## Use

In the Agents page, or from the CLI:

```sh
magpie ls
magpie relay <magpie-model-id>
magpie relay effort high   # standard magpie reasoning effort field
magpie relay effort default
magpie relay disconnect    # restores your config.json keys
```

Restart `relay chat` (or the ACP session) after changing the model or effort level: Relay reads `~/.relay/config.json` at startup.

## What it writes

Only `~/.relay/config.json`:

- `provider.protocol`: `openai_chat`
- `provider.base_url`: `gateway.v1` (injected by magpie, e.g. `http://127.0.0.1:3425/v1`)
- `provider.headers.Authorization`: `Bearer <gateway.key>` (`magpie-relay` for this agent), merged key-by-key with your own headers
- `provider.model`: `<magpie-model-id>` verbatim, e.g. `bgi-2/deepseek-v4.1-flash-1017`
- `effort`: magpie's standard reasoning effort field (`magpie relay effort <level>`), applied by the gateway to Relay's requests

magpie stashes every key it writes and restores it on Disconnect. Other keys (`hooks`, `mcpServers`, other providers, custom headers) are left alone.

## Package contract

`package.json` declares `"magpie": { "agent": "./relay.agent.js" }` plus `magpie.name`, `magpie.summary.en/zh`, `magpie.icon`, `homepage` and `repository`. `description` and `magpie.summary` describe Relay itself (the About row on the Agents card), `homepage` feeds the Website row, and `effort: true` uses magpie's standard Effort control.

Both `magpie.icon` (Plugins/Installed card) and the identical `agent.icon` exported by `relay.agent.js` (Agents row) come from [Relay's official icon](https://github.com/vlln/relay/blob/main/docs/assets/relay-icon.svg) — the left glyph of Relay's README hero logo — with a tightened viewBox (`6 0 116 116`) so the glyph fills more of the small icon slot.

## Why Relay needs no magpie-specific code

- Relay sends `User-Agent: relay/<version>` by default (overridable via `provider.headers`), so magpie Usage and routing rules identify it as `relay` instead of `Go-http-client`.
- Relay accepts slash-delimited model IDs (`provider/model`, `group/...`) verbatim for OpenAI-compatible gateways and best-effort reads `/v1/models` for model choices.
- Library instructions and skills land in `~/.relay/AGENTS.md` and `~/.relay/skills`, which Relay already discovers.

## License

MIT
