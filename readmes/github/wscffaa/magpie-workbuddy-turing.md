<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/hero-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/hero-light.svg" />
    <img src=".github/assets/hero-light.svg" alt="magpie-workbuddy-turing logo and tagline" width="600" />
  </picture>

  <p><strong>Native macOS Turing Shield (<code>X-Device-Token</code>) support for WorkBuddy CN in Magpie — zero proprietary binaries bundled, strict <code>workbuddy-ai</code> isolation.</strong></p>

  <p>
    <a href="https://github.com/wscffaa/magpie-workbuddy-turing/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/wscffaa/magpie-workbuddy-turing/ci.yml?style=flat-square&label=CI" alt="CI status" /></a>
    <a href="https://github.com/wscffaa/magpie-workbuddy-turing/releases"><img src="https://img.shields.io/github/v/release/wscffaa/magpie-workbuddy-turing?style=flat-square&color=2563eb" alt="Latest release" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/wscffaa/magpie-workbuddy-turing?style=flat-square&color=0f766e" alt="License" /></a>
    <img src="https://img.shields.io/badge/macOS-arm64%20%7C%20x86__64-111827?style=flat-square" alt="macOS supported" />
    <img src="https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square" alt="Node.js 20+" />
  </p>

  <p>
    <img src="https://img.shields.io/badge/Magpie-plugin-6d28d9?style=flat-square" alt="Magpie plugin" />
    <img src="https://img.shields.io/badge/OpenCode-compatible-0284c7?style=flat-square" alt="OpenCode compatible" />
    <img src="https://img.shields.io/badge/WorkBuddy%20CN-X--Device--Token-059669?style=flat-square" alt="WorkBuddy CN" />
    <img src="https://img.shields.io/badge/WorkBuddy%20AI-exempt%20%26%20safe-475569?style=flat-square" alt="WorkBuddy AI exempt" />
  </p>

  <p>
    <a href="#quick-start">Quick Start</a> ·
    <a href="#how-it-works">How It Works</a> ·
    <a href="SAFETY.md">Safety</a> ·
    <a href="SECURITY.md">Security</a> ·
    <a href="THIRD_PARTY_NOTICES.md">Notices</a> ·
    <a href="CONTRIBUTING.md">Contributing</a>
    <br />
    <strong>English</strong> | <a href="README.zh.md">中文</a>
  </p>
</div>

---

> [!IMPORTANT]
> **Upstream attribution:** Built as a minimal fork of [`@magpie-community/opencode-workbuddy-auth@0.2.91`](https://github.com/magpie-community/plugins) (MIT) with **only 4 outbound hook sites** in `index.mjs`. No Tencent binaries, credentials, or precompiled `.node` artifacts are distributed here — `scripts/setup-shim.sh` symlinks your own locally installed `/Applications/WorkBuddy.app`.

## Why this plugin

Stock Node.js / Bun hosts cannot resolve WorkBuddy CN's native macOS `turing_sdk.node` directly because Tencent's Turing Shield dispatches `NSURLSession`/GCD completions onto the main `CFRunLoop`, which libuv does not pump.

| Feature | Behavior |
|---|---|
| **Real `X-Device-Token` on CN** | Minted via a 27-line CoreFoundation `CFRunLoopRunInMode` N-API pump (`shim/cfpump.c`) inside a short-lived Node child process |
| **4 surgical hooks** | Attached only on `workbuddy` (`meterAsked`, `/v3/config`, `speech`, `chat`), stripping mutually exclusive `X-Machine-ID` / `X-Session-ID` |
| **Strict `workbuddy-ai` exemption** | International `workbuddy-ai` and API-key sessions are never touched; non-`domestic` SDK variants fail closed |
| **Fast & resilient caching** | 4-minute active cache (5-minute hard expiry), single-flight deduplication, 15s watchdog, and `MAGPIE_WORKBUDDY_DEVICE_TOKEN=0` kill-switch |
| **Zero binary redistribution** | Repo ships pure JS + `cfpump.c` source only; compiles natively for `arm64` or `x86_64` on your Mac |

## How It Works

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/arch-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/arch-light.svg" />
    <img src=".github/assets/arch-light.svg" alt="Architecture diagram showing Magpie plugin spawning isolated Node worker with CFRunLoop shim to WorkBuddy.app native SDK" width="100%" />
  </picture>
</div>

## Quick Start

**Prerequisites:** macOS (`arm64` or `x86_64`), domestic `WorkBuddy.app` installed at `/Applications/WorkBuddy.app`, Node.js `>= 20`, and Xcode Command Line Tools (`xcode-select --install`).

### Option 1 — One-command clone & install (recommended)

```bash
git clone https://github.com/wscffaa/magpie-workbuddy-turing.git
cd magpie-workbuddy-turing
bash install.sh
```

`install.sh` compiles the local `CFRunLoop` shim into `~/.local/share/magpie-workbuddy-turing-shim`, symlinks your local `WorkBuddy.app` SDK, mounts the plugin into Magpie, and runs `npm run test:live`.

### Option 2 — Install via Magpie CLI

```bash
magpie plugin add github:wscffaa/magpie-workbuddy-turing
git clone --depth 1 https://github.com/wscffaa/magpie-workbuddy-turing.git /tmp/wb-turing-shim
bash /tmp/wb-turing-shim/scripts/setup-shim.sh && rm -rf /tmp/wb-turing-shim
```

Then disable the stock plugin so both do not compete for the same provider ID:

```bash
magpie plugin off @magpie-community/opencode-workbuddy-auth
```

## Copy-to-Agent

Paste this prompt into Claude Code, Codex, Antigravity, or Cursor to install and verify safely:

```text
Install wscffaa/magpie-workbuddy-turing into Magpie on this Mac:
1. Check /Applications/WorkBuddy.app, node (>=20), clang, and magpie CLI exist.
2. Clone https://github.com/wscffaa/magpie-workbuddy-turing into ~/.local/share/magpie-workbuddy-turing and run `bash install.sh`.
3. Disable the stock @magpie-community/opencode-workbuddy-auth plugin in Magpie.
4. Report the JSON output of `npm run test:live` without reading or printing any account tokens.
```

## Anti-`12153` & Stability Tips

> [!WARNING]
> WorkBuddy issues single-use refresh tokens. Do **not** keep the same domestic account logged into both Magpie and another client (e.g., DeepSeek Harness) at the same time — parallel token refreshes revoke the session with `12153`.

- **Billing refresh interval:** set Magpie's tray usage interval to `30` minutes.
- **Multi-account pool settings:** `routing=rotate`, `maxSessions=3`, `maxRPM=4~6` with smooth queuing (`noQueue=false`).
- **Keep `workbuddy-ai` untouched:** this plugin runs domestic and international builds cleanly side-by-side.

<details>
<summary><strong>Environment variables & troubleshooting</strong></summary>

| Variable | Default | Purpose |
|---|---|---|
| `MAGPIE_WORKBUDDY_DEVICE_TOKEN` | enabled | Set `0` / `false` / `off` to temporarily disable `X-Device-Token` attachment |
| `WORKBUDDY_APP_PATH` | `/Applications/WorkBuddy.app` | Custom path to domestic `WorkBuddy.app` |
| `WORKBUDDY_TURING_SHIM_DIR` | `~/.local/share/magpie-workbuddy-turing-shim` | Target directory for `scripts/setup-shim.sh` |
| `WORKBUDDY_TURING_SDK_DIR` | auto-detect | Explicit SDK directory override (falls back to `~/.dsh/turing-sdk-macos-shim` automatically) |
| `WORKBUDDY_NODE_BIN` | auto-detect | Explicit Node.js binary path for the child worker |
| `WORKBUDDY_APP_VERSION` | `5.13.2` | Product version reported to `sdk.configure()` |

**Uninstall shim cleanly:** `bash scripts/uninstall-shim.sh` (leaves `WorkBuddy.app` untouched).

**Verify unit tests:** `npm test` (zero hardware required).

**Verify live token minting:** `npm run test:live` (prints `tokenPrefix`, `tokenLen`, `coldMs`, `warmMs` only — never logs full token).

</details>

## License

MIT — see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
