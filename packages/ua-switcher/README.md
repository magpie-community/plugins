# UA Switcher

Switch the **User-Agent (and companion identity headers) that [magpie](https://github.com/yetone/magpie) sends upstream**: present yourself as Codex CLI, pi, ZCode, opencode, Antigravity Hub, or your own custom client — one click on a local web page, effective immediately, no magpie restart.

This is the community-plugins port of [magpie-ua-switcher](https://github.com/x1051445024/magpie-ua-switcher) (`community-clean`, MIT), maintained upstream by its author. The full manual, including every config field and the version-resolution rules, lives in the [upstream README](https://github.com/x1051445024/magpie-ua-switcher/blob/community-clean/README.md).

```sh
magpie plugin add @magpie-community/page-ua-switcher
```

## What it is made of

- **A plugin page** (Plugins › UA Switcher, zh: 身份伪装) served by the plugin's own local service on `127.0.0.1` — `http://127.0.0.1:3426` standalone, or the port set in the plugin's `port` option for managed installs. Clicking a profile card switches; everything else is edited inline and saved hot into `ua-switcher.json`.
- **A plugin host part** (`index.mjs`) that does the switching, in two ways because magpie has two upstream paths:
  1. **Native providers** (API-key entries in `providers.json`, fetched by magpie's Go side): on every switch the plugin writes the resolved headers into each provider's `headers` field in `providers.json` — no sign-in is touched and magpie is not restarted. Providers that already define colliding user headers (such as a custom `User-Agent`) are preserved on global switches unless explicitly overridden via `providerOverrides` or `overwriteUserHeaders`. Switching to `off` or disabling/exiting the plugin restores the values it overwrote; later manual edits are preserved.
  2. **Plugin-host providers** (declared by other plugins): rewritten per request through the OpenCode `chat.headers` hook, which wins over every other header source.

## Side effects & network access

- **Config & providers files**: writes resolved headers to magpie's `providers.json` (and restores them on `off` or plugin shutdown) and stores its own config/version cache in `ua-switcher.json` and `ua-switcher-versions.json` beside it. It never modifies sign-ins or `plugins.json`.
- **Local web listener**: binds on `127.0.0.1` only (default port `3426`, configurable through the plugin's `port` option). State-changing routes require `POST` with `Content-Type: application/json` and exact origin/port matching; the embedded page restricts `frame-ancestors` to Magpie desktop/web origins.
- **Background npm version check**: when `autoVersions` is `true` (default), the plugin sends `GET` requests at most once every `updateEveryHours` (default `24`) to `https://registry.npmjs.org` (falling back to `https://registry.npmmirror.com`) to fetch the latest `@openai/codex` version. Set `"autoVersions": false` in `ua-switcher.json` (or via `POST /config`) to disable outbound requests, or set `"registry"` to use a custom mirror. Pinned or built-in versions always win over fetched values.

## Tests

```sh
bun test packages/ua-switcher        # host load, providers.json safety, port option, HTTP security
bun scripts/check.mjs ua-switcher    # registry + package shape
```
