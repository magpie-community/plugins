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

## Usage

The usage card reads `/api/user` with the same cookie requests send, kept
for 30 seconds. A fresh read as a signed-in user says the sign-in works
(`signIn: "renewed"`), so a "sign in again" mark magpie set before, from a
request's 401, goes (0.1.2; before, the account stayed signed out in magpie
while it read fine). A cached read or a failed one leaves the mark as it is;
a 401/403 or an anonymous session says to sign in again.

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

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime!

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。

## License

MIT
