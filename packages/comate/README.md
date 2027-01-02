# @magpie-community/opencode-comate-auth

OpenCode / Magpie provider plugin (`comate`) for **Baidu Comate (文心快码, `comate.baidu.com`)**.

> Unofficial plugin using Comate's private SaaS endpoints (`comate.baidu.com`). Personal use with your own account only; account risk is your own.
>
> 非官方插件，直连 `comate.baidu.com` 私有接口。仅供个人使用自己的账号，账号风险自负。

## Install

```sh
magpie plugin add @magpie-community/opencode-comate-auth
```

## Sign-in

4 sign-in methods are available in Magpie / OpenCode:

1. **Official device authorization (recommended)**: opens `comate.baidu.com/zh/login?track=COMATE_CLI`, polls `/api/client/generate/token` and exchanges `/api/client/key` for your License.
2. **Local Comate client License (read-only)**: reads `baidu.comate.license`, `Comate.license`, or `comate.license` from your local Comate / VS Code settings file (`COMATE_LICENSE`, `COMATE_SETTINGS_PATH`, or the platform's `Comate/User/settings.json` / `Code/User/settings.json`). Never reads other apps or other Magpie plugins.
3. **Manual License paste**: paste your License UUID from `https://comate.baidu.com/zh/user`.
4. **Baidu Cookie paste (optional)**: paste browser cookies containing `BDUSS` to unlock the Comate points balance card (`/api/user/agent/balance`).

Credentials are stored by Magpie / OpenCode's own auth store; this plugin does not write credentials or usage caches to disk. Network requests are sent only to `comate.baidu.com`.

## Capabilities

- **Live model catalog**: fetches `/api/v2/api/models/available?key=<license>&type=ZULU&loopVersion=v2` with official `maxContextWindow`, `ratio`, vision, thinking, and effort metadata.
- **Chat & streaming**: SSE streaming and non-streaming over `/api/aidevops/autocomate/rest/autowork/v2/{conversation,task,execute}`, mapping `model.unavailable` to HTTP 503.
- **Multi-turn session reuse**: reuses server-side conversation/task state when the message prefix matches (toggleable via `session_reuse`).
- **Tool calling & images**: XML tool-call streaming bridge (plus optional virtual MCP mode via `mcp_tool_mode`), native `FUNCTION_CALL_*` normalization, and inline base64 image uploads.
- **Points balance card**: displays seat, addon, gift, and standalone pack points when signed in with cookies. It routes on one combined `总积分` (total points) window by **available balance** (`balance`, only 0 counts as exhausted), because the upstream `usedPoints` is a cumulative counter that can exceed `totalPoints` while points are still available. The four pools stay visible as aside rows with their own semantics: seat points refresh per subscription cycle (`resetsAt` from `seatPointsNextUpdate`); gift points are granted daily (500/day, valid 30 days, stackable) plus a one-time 5000 for new users, and expire by batch; addon packs expire; standalone packs carry no expiry field in the API. When the gift/addon detail endpoints list grant batches, remaining balance is allocated earliest-expiry-first to show when the soonest expiring credits are lost (`runsOutAt`/`runsOut`, an inference validated against the same-wallet DuMate reading); if detail is unavailable those fields are simply omitted.

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime!

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。

## License

MIT
