<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/hero-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/hero-light.svg" />
    <img src=".github/assets/hero-light.svg" alt="magpie-workbuddy-turing logo and tagline" width="600" />
  </picture>

  <p><strong>Fixes post-Dec 25 WorkBuddy CN <code>401</code> / <code>12153</code> sign-in drops in Magpie on macOS by minting real <code>X-Device-Token</code> headers through your locally installed <code>WorkBuddy.app</code> Turing Shield SDK.</strong></p>

  <p>
    <a href="https://github.com/wscffaa/magpie-workbuddy-turing/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/wscffaa/magpie-workbuddy-turing/ci.yml?style=flat-square&label=CI" alt="CI status" /></a>
    <a href="https://github.com/wscffaa/magpie-workbuddy-turing/releases"><img src="https://img.shields.io/github/v/release/wscffaa/magpie-workbuddy-turing?style=flat-square&color=2563eb" alt="Latest release" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/wscffaa/magpie-workbuddy-turing?style=flat-square&color=0f766e" alt="License" /></a>
    <img src="https://img.shields.io/badge/macOS-arm64%20%7C%20x86__64-111827?style=flat-square" alt="macOS supported" />
    <a href="https://linux.do"><img src="https://img.shields.io/badge/Community-LINUX%20DO-0f172a?style=flat-square" alt="LINUX DO Community" /></a>
  </p>

  <p>
    <img src="https://img.shields.io/badge/Magpie-plugin-6d28d9?style=flat-square" alt="Magpie plugin" />
    <img src="https://img.shields.io/badge/OpenCode-compatible-0284c7?style=flat-square" alt="OpenCode compatible" />
    <img src="https://img.shields.io/badge/WorkBuddy%20CN-X--Device--Token-059669?style=flat-square" alt="WorkBuddy CN" />
    <img src="https://img.shields.io/badge/WorkBuddy%20AI-untouched-475569?style=flat-square" alt="WorkBuddy AI untouched" />
    <img src="https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square" alt="Node.js 20+" />
  </p>

  <p>
    <a href="#dec-25-tencent-turing-shield-analysis">Dec 25 Turing Shield Analysis</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#what-this-plugin-changes">What Changed</a> ·
    <a href="#faq">FAQ</a> ·
    <a href="SAFETY.md">Safety</a> ·
    <a href="SECURITY.md">Security</a> ·
    <a href="THIRD_PARTY_NOTICES.md">Notices</a> ·
    <a href="CONTRIBUTING.md">Contributing</a>
    <br />
    <strong>English</strong> | <a href="README.zh.md">中文</a>
  </p>
</div>

---

## Dec 25 Tencent Turing Shield Analysis

Starting **December 25, 2026**, domestic WorkBuddy (`workbuddy`) accounts routed through Magpie began failing with a characteristic pattern: daily check-in still succeeded, but chat requests returned gateway `401` errors followed by batch `12153: refresh token revoked` sign-outs. Inspecting the `5.13.2` desktop bundle alongside gateway logs showed what changed:

1. **Gateway enforcement of Tencent Turing Shield (`X-Device-Token`):**
   Domestic `WorkBuddy.app` (`5.13.x`, now targeting `www.workbuddy.cn`) ships a native addon at `native/turing-sdk/build/Release/turing_sdk.node` (`TuringShield`, marked `"variant": "domestic"` in `turing-sdk-variant.json`). On outbound `chat`, `billing`, `/v3/config`, and `speech` calls, the desktop client attaches a ~1,170–1,220-character `v3:...` token (valid for ~5 minutes) in `X-Device-Token` and omits synthetic machine headers. Stock `@magpie-community/opencode-workbuddy-auth` is pure JS: it sends no `X-Device-Token` and shares a single `machineOf()` `X-Machine-ID` across accounts, triggering `401` rejections and session revocations after the Dec 25 tightening.
2. **Why `require('turing_sdk.node')` hangs for 15 seconds in plain Node.js / Bun on macOS:**
   On Windows, calling the native addon from a plain Node process returns a token directly. On macOS, calling `fetchDeviceToken()` outside Electron always hits its 15-second timeout: macOS `TuringShield` uses `NSURLSession` / GCD and dispatches its completion callback onto the main thread's `CFRunLoopGetMain()`. Electron pumps `CFRunLoop` automatically, whereas standalone Node.js and Magpie's bundled Bun (`libuv` `kqueue`) do not pump `CFRunLoop`, so the callback never fires.
3. **Two compounding `12153` triggers alongside the missing header:**
   - **Single-use refresh-token collisions across clients:** WorkBuddy refresh tokens are single-use. Keeping the same domestic account signed into Magpie **and** official `WorkBuddy.app`, DeepSeek Harness (DSH), or an auxiliary check-in plugin sharing `plugin-auth.json` (such as `WorkBuddy Plus` sending old `WorkBuddy/5.9.3` headers) causes concurrent token refreshes and immediate `12153` revocation.
   - **Aggressive billing sweeps & single-account RPM spikes:** Polling `/billing/meter` across all accounts every 3 minutes from one IP or pushing >20 RPM onto a single account triggers rate limiting; rapid batch re-logins during a cooldown can escalate `401` drops into `11140` credit freezes.

<details>
<summary><strong>3 workarounds we tested that do not work</strong></summary>

- **Creating `ck_` / `pt_` API keys on free personal accounts:** `www.workbuddy.cn/profile/keys` is restricted to paid and enterprise plans.
- **Keeping official `WorkBuddy.app` open on the same account to "keep it alive":** Accelerates single-use refresh-token collisions and signs both clients out faster.
- **Porting Windows-only `X-Device-Token` scripts directly:** Without pumping `CFRunLoopGetMain()`, macOS calls always time out after 15 seconds.

</details>

---

<table>
  <tr>
    <td width="58%">
      <img src=".github/assets/showcase-magpie-ui.png" alt="Magpie plugin status and 19-hour macOS high-load verification across 4 CN accounts" width="100%" />
    </td>
    <td width="42%">
      <h3>Verified on macOS arm64</h3>
      <p>Compiles a small CoreFoundation <code>CFRunLoopRunInMode</code> N-API pump locally with <code>clang</code> and symlinks your own installed <code>WorkBuddy.app</code> SDK — zero proprietary binaries in this repository.</p>
      <p><strong>19-hour continuous DSH run via Magpie (4 CN accounts):</strong> <strong>1.02B tokens</strong> (98.5% KV Cache hit), <strong>3,314 / 3,334 <code>HTTP 200</code></strong> (99.4%), <strong>0</strong> <code>401</code> / <code>12153</code> sign-in drops, automatic rollover from 500 base credits into Extra credits, and overnight auto check-in (+100 credits/account) confirmed.</p>
    </td>
  </tr>
</table>

> [!IMPORTANT]
> Built on [`@magpie-community/opencode-workbuddy-auth@0.2.92`](https://github.com/magpie-community/plugins) (MIT) with only 4 domestic header-injection call sites added in `index.mjs`. No Tencent `.node` binaries or account credentials are distributed here.

## What This Plugin Changes

| Area | Details |
|---|---|
| **Pumps macOS `CFRunLoop` in a child worker** | `shim/cfpump.c` drives `CFRunLoopRunInMode` inside a short-lived isolated Node subprocess (`turing-worker.cjs`) calling your local `WorkBuddy.app` SDK (~300 ms cold mint) |
| **4 domestic request hooks** | Attaches `X-Device-Token` on `workbuddy` (`meterAsked`, `/v3/config`, `speech`, `chat`) and removes conflicting `X-Machine-ID` / `X-Session-ID` headers |
| **Leaves `workbuddy-ai` untouched** | International `workbuddy-ai` and API-key sessions skip device-token logic completely; non-`domestic` SDK variants fail closed |
| **4-minute in-memory cache** | Caches the token in memory for 4 minutes (5-minute hard cap, zero disk writes, single-flight deduplication, 15s subprocess timeout) |
| **Synced with upstream `0.2.92`** | Includes bounded recursive `$ref` union folding (`foldRoom` / `folding` / `foldFields`) so deep `$defs` tool schemas finish in ~2 ms |
| **No binary redistribution** | Ships JS and C source only (CI blocks `.node` files); compiles natively for `arm64` or `x86_64` during `install.sh` |

## How It Works

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/arch-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/arch-light.svg" />
    <img src=".github/assets/arch-light.svg" alt="Request flow: Magpie plugin calls an isolated Node subprocess with CFRunLoop pump linked to local WorkBuddy.app native SDK" width="100%" />
  </picture>
</div>

## Quick Start

**Prerequisites:** macOS (`arm64` or `x86_64`), domestic `WorkBuddy.app` installed at `/Applications/WorkBuddy.app`, Node.js `>= 20`, and Xcode Command Line Tools (`xcode-select --install`).

### Option 1 — Clone & one-command install (recommended)

```bash
git clone https://github.com/wscffaa/magpie-workbuddy-turing.git
cd magpie-workbuddy-turing
bash install.sh
```

`install.sh` compiles the local `CFRunLoop` helper into `~/.local/share/magpie-workbuddy-turing-shim`, symlinks your local `WorkBuddy.app` SDK, mounts the plugin into Magpie, and runs `npm run test:live`.

### Option 2 — Install via Magpie CLI

```bash
magpie plugin add github:wscffaa/magpie-workbuddy-turing
git clone --depth 1 https://github.com/wscffaa/magpie-workbuddy-turing.git /tmp/wb-turing-shim
bash /tmp/wb-turing-shim/scripts/setup-shim.sh && rm -rf /tmp/wb-turing-shim
```

Disable the stock plugin afterwards so both plugins do not register the same `workbuddy` provider ID:

```bash
magpie plugin off @magpie-community/opencode-workbuddy-auth
```

## Copy-to-Agent

Paste this prompt into Claude Code, Codex, Antigravity, or Cursor to install and verify automatically:

```text
Install wscffaa/magpie-workbuddy-turing into Magpie on this Mac:
1. Check /Applications/WorkBuddy.app, node (>=20), clang, and magpie CLI exist.
2. Clone https://github.com/wscffaa/magpie-workbuddy-turing into ~/.local/share/magpie-workbuddy-turing and run `bash install.sh`.
3. Disable the stock @magpie-community/opencode-workbuddy-auth plugin in Magpie.
4. Report the JSON output of `npm run test:live` without reading or printing any account tokens.
```

## Recommended Magpie Settings

> [!WARNING]
> Keep each domestic WorkBuddy account signed in at **Magpie only**. Signing into the same account simultaneously in official `WorkBuddy.app`, DeepSeek Harness, or `magpie-workbuddy-plus` CN tasks triggers single-use refresh-token collisions (`12153`).

- **Lower billing poll frequency:** set Magpie's usage refresh interval to `30` minutes (`trayUsageEvery=30`).
- **Spread load & cap per-account bursts:** use `routing=rotate`, `maxSessions=3`, `maxRPM=4~6` (`noQueue=false`), and keep routing group `stays=auto` to retain ~97% KV Cache credit savings.
- **Pause expired accounts:** exclude currently signed-out accounts via `magpie provider pool workbuddy --accounts <active_accounts>` so traffic does not hit local `401` bounces.

## FAQ

<details>
<summary><strong>Environment variables, temporary disable & uninstall</strong></summary>

| Variable | Default | Purpose |
|---|---|---|
| `MAGPIE_WORKBUDDY_DEVICE_TOKEN` | enabled | Set `0` / `false` / `off` to disable `X-Device-Token` attachment temporarily |
| `WORKBUDDY_APP_PATH` | `/Applications/WorkBuddy.app` | Custom path to domestic `WorkBuddy.app` |
| `WORKBUDDY_TURING_SHIM_DIR` | `~/.local/share/magpie-workbuddy-turing-shim` | Build output directory for `scripts/setup-shim.sh` |
| `WORKBUDDY_TURING_SDK_DIR` | auto-detect | Explicit SDK directory override (also checks `~/.dsh/turing-sdk-macos-shim` as fallback) |
| `WORKBUDDY_NODE_BIN` | auto-detect | Explicit Node.js binary path for the child subprocess |
| `WORKBUDDY_APP_VERSION` | `5.13.2` | Client version passed to `sdk.configure()` |

- **Does this touch `workbuddy-ai` (international)?** No. `site.ai === true` and API-key sessions return before any device-token call, verified by unit tests.
- **Remove local build files:** `bash scripts/uninstall-shim.sh` (`WorkBuddy.app` is never modified).
- **Run unit tests (no client needed):** `npm test`.
- **Run local token test:** `npm run test:live` (prints token prefix, length, and latency only).

</details>

## Community & Acknowledgments

- Provider implementation and auth state management from [`@magpie-community/opencode-workbuddy-auth`](https://github.com/magpie-community/plugins) (MIT).
- Thanks to the [LINUX DO](https://linux.do) community for `12153` troubleshooting discussions and testing feedback.

<details>
<summary>Star History</summary>

[![Star History Chart](https://api.star-history.com/svg?repos=wscffaa/magpie-workbuddy-turing&type=Date)](https://star-history.com/#wscffaa/magpie-workbuddy-turing&Date)

</details>

## License

MIT — see [LICENSE](LICENSE), [SAFETY.md](SAFETY.md), and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
