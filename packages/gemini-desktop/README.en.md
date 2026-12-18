# @magpie-community/tools-gemini-desktop

Pure Magpie `kind: "tools"` MCP package (**zero reverse proxy**) that lets any Magpie-connected agent offload heavy repo work, Nano Banana 2K images, Lyria 3.5 BGM/TTS, 16:9 & 9:16 motion MP4/GIF, Google live search, and opt-in YouTube summaries to your local official Google Gemini Desktop App (`Gemini.app` / `Gemini.exe`).

## Security & Scope

- **Tools-only (`kind: "tools"`)**: Exposed strictly through Magpie's MCP gateway. Never modifies `~/.claude.json`, `~/.codex/*`, Cursor, OpenCode, or any other agent config.
- **No self-updater**: Zero remote `VERSION` fetches, zero `git pull`, zero `npm install -g`. Updates ship exclusively through `magpie-community/plugins`.
- **No runtime compilation or resident daemon**: Ships pure Node.js ESM only and invokes a user-installed external native helper binary one-shot per call (`GEMINI_DESKTOP_HELPER_BIN` or standard install path).
- **Zero reverse proxy**: No cookie extraction, no OAuth tokens, no Chrome CDP, no local HTTP proxy, no public tunnels.

## Tools (10)

`auto`, `dispatch`, `dispatch_async`, `collect`, `status`, `stats`, `config`, `heal`, `doctor`, `guide`.
