# @magpie-community/opencode-sakana-auth

> **Unofficial / 非官方**：This plugin talks to Sakana AI's (`chat.sakana.ai`) private web endpoints. It is not affiliated with Sakana AI; personal use only, and your account is at your own risk.

Provider plugin for **Sakana AI (`chat.sakana.ai`)** in Magpie and OpenCode, with zero external runtime dependencies and no browser automation.

## Install

```bash
magpie plugin add @magpie-community/opencode-sakana-auth
```

## Sign in

1. Open [https://chat.sakana.ai/](https://chat.sakana.ai/) in your browser and sign in (email or Google).
2. Open DevTools (`F12`) → **Application** → **Cookies** → `https://chat.sakana.ai` and copy the `sakana-chat` value (a UUID, a full `sakana-chat=...` Cookie header, or a browser extension JSON export).
3. In Magpie, choose **Sakana AI** → **粘贴 Sakana Cookie 登录（sakana-chat）** and paste the value. The plugin validates the session against `/api/user` and rejects anonymous sessions.

## Models (256K context)

- `sakana/fugu-max` — Fugu Max orchestrator (logged-in session required)
- `sakana/namazu-v6.3` — Namazu with reasoning enabled (`sakana-namazu`)
- `sakana/namazu-v6.3-no-thinking` — Namazu with reasoning disabled (`sakana-namazu`)

## Options

- `tool_bridge` (default `true`): Translate OpenAI `tools` into `<tool_call>` instructions and parse streamed JSON / Hermes XML `<tool_call>` blocks back into standard OpenAI `tool_calls`.
- `web_search` (default `false`): Pass `webSearchEnabled=true` to `chat.sakana.ai`.
- `auto_cleanup` (default `true`): Best-effort delete temporary Sakana conversations after each completion.

## Tests

```bash
HOME=$(mktemp -d) bun test packages/sakana
```

## License

MIT
