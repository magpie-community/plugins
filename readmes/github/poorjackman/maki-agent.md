# @magpie-community/agent-maki

[Maki](https://maki.sh) (`maki`) as a **Magpie agent**, with a page that
shows its **sessions** and **usage**.

Pick one of Magpie's models for Maki on the Agents page, and Magpie
writes it into Maki's own config. The page browses every Maki session,
opens one to read its transcript, and breaks token usage down per model
— all without starting Maki's TUI.

## What it gives you

- **An agent on the Agents page.** Maki appears alongside Kilo, Aider and
  the others. Choose a Magpie model for it; Magpie writes that model and
  the gateway into Maki's config files.
- **Subscriptions through the gateway.** Maki reaches Magpie's models over
  the gateway, so its sessions are billed and counted like any other
  agent's, and `launch` passes the gateway key to Maki on start.
- **A sessions page.** List Maki's sessions (title, project, last-updated),
  and open any one to read its full transcript.
- **A usage page.** Session count, total tokens, in/out/cache, and a
  per-model breakdown, read straight from Maki's session files.
- **A library view.** Maki's available models, MCP servers and skills.
- **Skills wired in.** The Library owns Maki's `SKILL.md` folders, so
  you can drop skills in from Magpie. MCP servers are shown read-only in
  the Library view (read from `mcp.toml`); Maki's TOML layout is not one
  of Magpie's known `mcpFormat` values, so Magpie doesn't write `mcp.toml`
  — manage MCP servers in Maki's own config.

## How it works

Magpie edits **one** JSON bridge file, `~/.config/maki/magpie-agent.json`:

```json
{
  "model": "magpie/<magpie's model id>",
  "provider": {
    "base_url": "http://127.0.0.1:8787/v1",
    "api_key_env": "MAGPIE_API_KEY"
  }
}
```

The plugin's host part reads that bridge and translates it into Maki's own
files, leaving everything else in them untouched:

- the model id goes to `~/.local/state/maki/model`, which Maki reads on
  start;
- the gateway goes into a `[magpie]` section of
  `~/.config/maki/providers.toml`, so Maki discovers its models and knows
  where to send requests.

The gateway key never enters a file — `launch.env` passes it to Maki as
`MAGPIE_API_KEY`, which the provider's `api_key_env` points at.

The page runs in a sandboxed frame that can't fetch, so it navigates to a
local service (`127.0.0.1:3498` by default) which calls Maki's CLI
(`maki session list/export`, `maki models`) and reads its files.

## Install

```sh
magpie plugin add @magpie-community/agent-maki
```

Make sure `maki` is on your `PATH`. Then open the **Maki** page.

## Options

| Option         | Default | Meaning                                              |
| -------------- | ------- | ---------------------------------------------------- |
| `servicePort`  | `3498`  | Port the local page service listens on (`127.0.0.1`) |
| `makiBin`      | `maki`  | Path to the Maki binary, if it isn't on `PATH`       |

Maki's config and state directories default to `~/.config/maki` and
`~/.local/state/maki`; override them with `MAGPIE_MAKI_CONFIG` and
`MAGPIE_MAKI_STATE` (for tests or a non-default XDG layout).

## Files

| File              | Role                                                        |
| ----------------- | ----------------------------------------------------------- |
| `maki.agent.js`   | The agent descriptor: identity, config, `connect`, `library` |
| `index.mjs`       | Host part: starts the page service                          |
| `maki.mjs`       | Maki's paths, CLI wrappers, and session-usage reader        |
| `sync.mjs`       | Reads the bridge and writes Maki's `providers.toml` + model |
| `service.mjs`    | The local service the page talks to                         |
| `page/`          | The sandboxed boot frame and the app the service serves     |

## Test

```sh
node --test maki-agent.test.mjs
```

## License

MIT
