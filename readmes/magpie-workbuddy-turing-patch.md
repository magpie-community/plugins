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

## Platforms

macOS, Windows and Linux are supported by the default pure-JS backend.

- The worker runs with the host's own `bun` binary when magpie itself runs on
  Bun (no separate Node install needed), otherwise with `bun`/`node`/Electron
  from `PATH`. On Windows only `.exe` runtimes are probed (`.cmd` shims cannot
  be spawned without a shell).
- Device fingerprint: macOS uses the original system commands; Windows uses one
  best-effort PowerShell call (OS version, culture, default adapter/IP,
  GPU, screen resolution); Linux reads `/etc/os-release`, `/proc/net/route` and
  `/sys/class/drm`. Missing tools or files fall back per field.
- The seed cache lives in `~/.config/magpie-workbuddy-turing-patch/seed.json`
  on macOS/Linux (`$XDG_CONFIG_HOME` honoured on Linux) and in
  `%APPDATA%\magpie-workbuddy-turing-patch\seed.json` on Windows; the old
  `~/.config` location is still read for existing installs.
- The native backend (`WORKBUDDY_TURING_SDK_BACKEND=native`) is available on
  macOS and Windows (Windows discovers `WorkBuddy.exe` under LOCALAPPDATA /
  Program Files and in the Uninstall registry, then runs it as
  Electron-as-node). Linux has no WorkBuddy desktop app, so the native backend
  is not available there.

The Windows/Linux fingerprint is inferred from the macOS SDK layout, so if the
risk service rejects it set `WORKBUDDY_TURING_FINGERPRINT=macos` to send the
original macOS-shaped fingerprint instead.

## Token sources

1. The bundled **pure JS/TS Turing SDK** (`native/turing-sdk-js`, default;
   no WorkBuddy.app or native `turing_sdk.node` required). It implements the
   same `configure` / `fetchDeviceToken` API, requests the real risk seed
   (`v2:` message + `signKey`) from Tencent's `/tmf` endpoint when the cached
   seed is missing or expired (RSA key exchange + XXTEA/zlib JCE), persists
   the refreshed seed to the per-platform config path above (0600 on
   POSIX), and builds the `v3:` token locally with the `#0#` device-info
   section collected from the current system. On macOS cached seeds are also
   read from WorkBuddy preferences; the HistoryTicket is read from preferences
   or the SDK's built-in default. Set `WORKBUDDY_TURING_OFFLINE_SYNTHETIC=1`
   only if you explicitly want the synthetic offline seed fallback, or
   `WORKBUDDY_TURING_SDK_BACKEND=native` to use the official native SDK.
2. The official Turing Shield SDK bundled with an installed WorkBuddy desktop
   app (`/Applications/WorkBuddy.app/.../native/turing-sdk` on macOS,
   `<Install>\resources\app.asar.unpacked\native\turing-sdk` on Windows, or
   `WORKBUDDY_TURING_SDK_DIR`), loaded in a child process
   (`native/turing-sdk/worker.cjs`). On macOS the worker drains the dispatch
   main queue with `bun:ffi` (Bun) or `node:ffi` (Node >= 26.1). Not available
   on Linux.
3. `WORKBUDDY_DEVICE_TOKEN_FILE`, a file containing a bare token or a
   `{"token": "...", "ts": ...}` envelope.

SDK tokens are cached in memory for 10 minutes (up to 24 h stale fallback);
file tokens are cached for 5 minutes; failures back off for 30 s and
concurrent lookups share one worker. Tokens and other credentials are never
written to logs.

Environment variables: `WORKBUDDY_TURING_SDK_BACKEND` (`js` default, or
`native`), `WORKBUDDY_TURING_SDK_DIR`, `WORKBUDDY_DEVICE_TOKEN_FILE`,
`WORKBUDDY_TURING_SEED_FILE`, `WORKBUDDY_TURING_SEED_JSON`,
`WORKBUDDY_TURING_SEED_DOMAIN`, `WORKBUDDY_DEVICE_SDK_ENABLED`,
`WORKBUDDY_TURING_NODE`, `WORKBUDDY_TURING_CHANNEL_ID` (default `109144`),
`WORKBUDDY_TURING_PRODUCT_NAME`, `WORKBUDDY_TURING_PRODUCT_VERSION`,
`WORKBUDDY_TURING_KEYCHAIN_STORAGE`, `WORKBUDDY_TURING_TIMEOUT_MS`,
`WORKBUDDY_TURING_HISTORY_TICKET`, `WORKBUDDY_TURING_OFFLINE_SYNTHETIC`,
`WORKBUDDY_TURING_FINGERPRINT` (`auto` default, or `macos`/`legacy`).
All `WORKBUDDY_*` variables are forwarded to the worker process.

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

Diagnose the token pipeline on your machine (prints no token or seed):

```bash
bun run diagnose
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
