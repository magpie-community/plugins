# Compatibility record

**This plugin is macOS only.** Its `config` and `dir` fields use the macOS
paths below. The upstream `@magpie-community/agent-minimax-design` package is
the Windows edition; its `$APPDATA` / `$LOCALAPPDATA` paths expand to
`/@hilo/desktop/hub-config.json` and `/Programs/MiniMax Design` on macOS and
never find Design there.

## macOS — verified

- macOS 27.2.1 (Apple M4 Pro), MiniMax Design 4.0.23 (build 4.0.23.186, app
  bundle `/Applications/MiniMax Design.app`), official magpie 0.1.6632
  (Dec 16, 2026).
- The app's `app.asar` package.json names the app `@hilo/desktop`; Electron's
  `app.getPath("userData")` is therefore `~/Library/Application Support/@hilo/desktop`, and the
  file there is `hub-config.json` (confirmed on disk; the file is 17,829 bytes
  and parses as JSON with `config.customModels`).
- Connect writes `config.customModels.user-custom-magpie` (and overflow
  `user-custom-magpie-2` past Design's 50-model limit) into `hub-config.json`
  with magpie's current model list; existing custom-model entries are
  preserved; disconnect removes the whole entries magpie wrote and leaves the
  rest of the file untouched.
- Design 4.0's own model validator (`getCustomModelValidationErrors` in its
  settings dialog code) requires a protocol of `openai-compatible` /
  `openai-responses` / `anthropic`, between 1 and 50 models per provider,
  positive safe-integer `contextWindow` and `maxOutputTokens` with output ≤
  context, unique ids without whitespace/control characters, and reasoning
  levels from `low`, `medium`, `high`, `xhigh`, `max` (for anthropic).
  This edition filters invalid models and splits larger catalogues to pass
  that validator (on this machine: 62 offered, 56 usable, 50 + 6 written).
- **End-to-end after the first report (20:30–20:50):** the first real Design
  turn went through the gateway attributed to `minimax-design`, but the
  chosen `workbuddy-ai/deepseek-v4.1-flash` account answered HTTP 403
  “WorkBuddy restricted this account for unusual activity”. Design shows
  any 401/403 from a custom provider as “自定义模型认证失败”, so that
  screenshot was an upstream-account restriction, not a bad API Key / URL /
  header. Choosing the routing group `auto/deepseek-v4.1-flash` in the same
  Magpie menu gave a real streamed Design turn with HTTP 200 (usage
  record: provider workbuddy, served deepseek-v4.1-flash). The default was
  set to that group. **Use the `auto/…` routing-group models first** for a
  reliable first turn; a bare provider model rests on that provider's
  account. See E2E-VERIFICATION-2026-12-16.md.
- Magpie's agent-plugin checks: dotted nested key paths with intermediate-object
  creation, object values, preservation of unrelated keys, per-key restore on
  disconnect.

## Windows — not this edition

Use the upstream Windows package for `%APPDATA%\@hilo\desktop\hub-config.json`
and `%LOCALAPPDATA%\Programs\MiniMax Design`.
