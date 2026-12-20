# Magpie Fingerprint Login

English | [简体中文](./README.zh-CN.md)

**Clean, isolated browser sign-in for Magpie—with automatic per-account proxy binding.**

Signing in to multiple OAuth accounts in [Magpie](https://github.com/magpie-ai/magpie) often means juggling browser profiles, dealing with headless detection on remote servers, and manually configuring account proxies afterward.

`magpie-fingerprint-login` handles the full sign-in flow in one place. It launches a disposable headed Chromium session (using your desktop or an ephemeral `Xvfb` display on Linux servers), embeds live mouse & keyboard controls directly inside Magpie, syncs the chosen exit proxy to Magpie's account config on success, and cleans up all temporary state when done.

## Highlights

- **Isolated Headed Browser Anywhere**: Works on both desktop environments and Linux servers (automatically creating an ephemeral `Xvfb` display when no display is present). Click, scroll, type, paste, or expand to full-screen right inside Magpie—temporary profiles and processes are removed on exit.
- **Local Link Mode**: Prefer using your own browser? Switch to **Link only** to generate the OAuth URL and device code without launching a managed browser, then paste the callback URL back.
- **Unified Sign-in & Runtime Proxy Exit**: Supports `HTTP`, `HTTPS`, and `SOCKS5` (authenticated `SOCKS5` tunnels transparently over localhost). Speed tests detect exit country and timezone to align the browser, and successful sign-ins automatically write the chosen proxy to `accountProxies` in Magpie's `providers.json`.
- **Built-in Runtime Diagnostics**: The **Runtime** tab checks Chromium, `Xvfb`, and CJK fonts at a glance, with one-click installation on Debian/Ubuntu.

## Install

Install from Magpie's **Plugins** page (search for `Fingerprint Login`), or via CLI:

```sh
magpie plugin add github:MashiroMage/magpie-fingerprint-login
```

*(Optional, Linux without a desktop environment)* Install Chromium, `Xvfb`, and CJK fonts (Debian / Ubuntu):

```sh
apt-get update && apt-get install -y chromium xvfb fonts-wqy-microhei
```

Then open **Fingerprint Login** from the Magpie navigation bar.

> **Note:** If a provider has a non-direct global proxy set in Magpie, the UI will display a notice—set it to direct in Magpie's provider settings if you want each sign-in to follow the exit chosen here.

## Environment Variables

| Variable | Description |
| --- | --- |
| `MAGPIE_FINGERPRINT_CHROMIUM` | Custom Chromium / Chrome executable path |
| `MAGPIE_FINGERPRINT_LOGIN_DATA` | Custom data directory for proxy storage |
| `MAGPIE_FINGERPRINT_NO_SANDBOX` | Set to `1` to pass `--no-sandbox` on Linux (auto-enabled as root) |
| `MAGPIE_FINGERPRINT_FORCE_HEADLESS` | Set to `1` to bypass `Xvfb` and run headless |
| `MAGPIE_CLI` | Custom `magpie` binary path |

## License

MIT © 2026 MashiroMage
