# magpie-workbuddy-turing-patch

[![magpie plugin](https://img.shields.io/badge/magpie-plugin-5B4BFF)](https://usemagpie.ai/docs/plugins)
[English](README.md) | [中文](README.zh.md)

A tiny **patch plugin** for the official magpie plugin
`@magpie-community/opencode-workbuddy-auth`. It is **not** a standalone
WorkBuddy provider: it implements no auth, models, usage, check-in or speech
hooks. On load it wraps `globalThis.fetch` in the magpie plugin-host process
and adds the Turing Shield device token to the official plugin's chat model
requests.

Keep the official plugin enabled; this patch must be enabled alongside it.

## What it changes

Only requests that meet **all** of these conditions are touched:

- HTTPS host is `copilot.tencent.com` or `www.workbuddy.cn` (the CN build;
  `www.workbuddy.ai` and other hosts are skipped);
- path is a chat model request: `/chat/completions`, `/messages` or
  `/messages/count_tokens`;
- not an API Key account (no `X-API-Key`, `X-User-Id` not `anonymous_*`);
- not an enterprise account (no `X-Enterprise-Id` / `X-Tenant-Id`);
- neither `X-Device-Token` nor `X-Device-Token-Error` is already present.

For a matching request it sets exactly one of:

- `X-Device-Token: v3:...` when a token is available;
- `X-Device-Token-Error: <code>` when it is not.

Other requests — OAuth login/refresh, billing/check-in, `/v3/config`,
speech, image generation, `workbuddy-ai`, API Key and enterprise requests —
keep their headers byte for byte. The official plugin does not send
`X-Machine-ID` / `X-Session-ID`, so this patch does not touch them.

## Token sources

1. The Turing Shield SDK bundled with an installed WorkBuddy desktop app
   (`/Applications/WorkBuddy.app/.../native/turing-sdk`, or
   `WORKBUDDY_TURING_SDK_DIR`), loaded in a child process
   (`native/turing-sdk/worker.cjs`). On macOS the worker drains the dispatch
   main queue with `bun:ffi` (Bun) or `node:ffi` (Node >= 26.1); no custom
   native addon is needed.
2. `WORKBUDDY_DEVICE_TOKEN_FILE`, a file containing a bare token or a
   `{"token": "...", "ts": ...}` envelope.

SDK tokens are cached in memory for 10 minutes (up to 24 h stale fallback);
file tokens are cached for 5 minutes; failures back off for 30 s and
concurrent lookups share one worker. Tokens and other credentials are never
written to logs.

Environment variables: `WORKBUDDY_TURING_SDK_DIR`,
`WORKBUDDY_DEVICE_TOKEN_FILE`, `WORKBUDDY_DEVICE_SDK_ENABLED`,
`WORKBUDDY_TURING_NODE`, `WORKBUDDY_TURING_CHANNEL_ID` (default `109144`),
`WORKBUDDY_TURING_PRODUCT_NAME`, `WORKBUDDY_TURING_PRODUCT_VERSION`,
`WORKBUDDY_TURING_KEYCHAIN_STORAGE`, `WORKBUDDY_TURING_TIMEOUT_MS`.

Error codes: `TIMEOUT`, `TURING_UNAVAILABLE`, `TURING_LOOKUP_FAILED`,
`TURING_DISABLED`, `TURING_NOT_CONFIGURED`.

## Install

Keep `@magpie-community/opencode-workbuddy-auth` enabled, then add this
plugin from a checkout:

```bash
magpie plugin add "$PWD"
```

You can also add the GitHub repository directly if your magpie version
supports git sources.

## Tests

```bash
bun test
```

## Privacy

- This plugin contains no personal paths, account identifiers, emails or
  tokens.
- The device token is fetched at runtime and kept in memory only; it is not
  written to disk by this plugin and is never logged.
- `WORKBUDDY_DEVICE_TOKEN_FILE` is optional and only read when set.

## License

MIT. The Turing SDK worker and token helper are adapted from
`dsh-connect-workbuddy` (MIT License, Copyright (c) 2026 LaoDing).
