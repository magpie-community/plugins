<div align="center">

<img src="https://raw.githubusercontent.com/keepliu28/magpie-gemini-desktop/main/docs/assets/icon.png" alt="magpie-gemini-desktop icon" width="110" />

# ⚡ magpie-gemini-desktop — Gemini Desktop Tools

[简体中文](README.md) | **English**

[![Platform: macOS & Windows 10/11](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%2010%2F11-000000)](#install--quick-start)
[![Zero Proxy](https://img.shields.io/badge/Architecture-Zero%20Proxy%20%7C%20Zero%20Cookies%20%7C%20Zero%20CDP-10B981)](#how-this-differs-from-existing-gemini-plugins)
[![Zero Python](https://img.shields.io/badge/Runtime-Pure%20Node%2FBun%20·%20Zero%20Python-3B82F6)](#how-this-differs-from-existing-gemini-plugins)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

![magpie-gemini-desktop architecture](https://raw.githubusercontent.com/keepliu28/magpie-gemini-desktop/main/docs/assets/hero.png)

> **Let Claude Code, Claude Desktop (incl. 3p/Cowork), DeepSeek Harness (DSH), Codex CLI, Cursor, OpenCode, Antigravity, and any MCP client offload Nano Banana 2K images, Lyria 3.5 music & TTS, 16:9 & 9:16 motion MP4 / animated GIF, Google live search, YouTube search/summary, and 4-slot async repo work to your local official Google Gemini Desktop App (`Gemini.app` / `Gemini.exe`).**
>
> **NOT a reverse proxy**: zero cookie extraction, zero OAuth token capture, zero private API replay, zero Chrome CDP, and zero Cloudflare tunnels. Works **both as a Magpie plugin** and **standalone directly from GitHub via zero-port `stdio` MCP (no Magpie app required)**.

</div>

---

## 5-Second Quick Start: 5 Everyday Copy-Paste Examples

Once installed, restart your client and speak naturally **or** type `/ga <anything>` (`/magpie-gemini-desktop <anything>`):

1. 🎨 **Nano Banana 2K Image / Cover / Architecture Card**
   - Natural speech: `Draw a 2K warm paper-sticker cover image and save it to ./cover.png`
   - Slash: `/ga 画一张 2K 暖纸贴纸风封面图保存到 ./cover.png`
2. 🎬 **16:9 / 9:16 Animated GIF, Audio MP4 & Lyria 3.5 BGM**
   - Natural speech: `Create a 16:9 animated GIF showcase with a custom indie-rock BGM under ./demo/`
   - *(Honest desktop boundary: official desktop Task Mode does not expose native Veo yet; the plugin composes 1080p audio MP4s and two-pass palette-optimized GIFs via `image_gen` + `music_gen` + `ffmpeg`.)*
3. 🔍 **Google Live Search & Opt-in YouTube Search/Summary**
   - Live Search: `Search Google for Node.js 24 release highlights with official source citations`
   - YouTube (OFF by default for prompt-injection safety): `/ga enable youtube` → `Summarize this YouTube video https://youtu.be/...`
4. ⚡ **4-Slot Background Async Offload (Audits, Coding, Unit Tests, Long PDFs)**
   - Natural speech: `Run a full codebase security audit and add unit tests in background async mode while we keep coding here`
   - Collect later: `/ga collect`
5. 🛠️ **Self-Heal · Auto-Wire · 5 Switches · Smoke Test · GitHub Self-Upgrade**
   - `/ga how to use` (or `npx magpie-gemini-desktop guide --popup`) · `/ga smoke` · `/ga check update` · `/ga upgrade`

---

## Install & Quick Start

### Option A — Install inside Magpie
```bash
magpie plugin add magpie-gemini-desktop
```
First load builds the native helper (`AXUIElement` on macOS / built-in `.NET csc.exe` `UIAutomation` on Windows), starts the resident micro-kernel daemon, offers a one-click dialog to wire Claude Code / Claude Desktop / DeepSeek Harness (DSH) / Codex / Cursor / OpenCode (skipping native Antigravity automatically), runs the smoke test, and shows the 5 quickstart examples (dismissible once, and re-openable anytime from the Magpie plugin page or `/ga how to use`).

### Option B — Install Directly from GitHub (No Magpie App Needed!)
Don't use Magpie? The standalone installer automatically wires **zero-port `stdio` MCP** (`magpie-gemini-desktop mcp`) + auto-routing rules + `/ga` slash commands directly into your installed AI clients, runs the smoke test, and prints the 5 quickstart examples:

- **macOS**:
  ```bash
  curl -fsSL https://raw.githubusercontent.com/keepliu28/magpie-gemini-desktop/main/install.sh | bash
  ```
- **Windows 10/11 (PowerShell — zero Python, zero VS, zero .NET SDK)**:
  ```powershell
  irm https://raw.githubusercontent.com/keepliu28/magpie-gemini-desktop/main/install.ps1 | iex
  ```

> **Runtime Auto-Bootstrap Probe**: Calling `auto`, `dispatch`, or `dispatch_async` from any harness first checks readiness in `~3ms` — automatically compiling missing helpers, launching closed `Gemini.app`/`Gemini.exe`, or popping the exact OS setup prompt if user approval is required.

---

## How This Differs from Existing Gemini Plugins

1. **Official Native Desktop Client Only (`kind: "tools"`, NOT a proxy)**: Automates `Gemini.app` (`AXUIElement`) and `Gemini.exe` (`UIAutomation`) — zero reverse proxy, zero `gemini.google.com` cookies or CDP, zero `trycloudflare.com` tunnels.
2. **True Local Workspace + Full Toolset**: Native local workspace read/write, 4-slot async pool with 1-task-1-blank-sheet isolation and retired-5 sidebar auto-cleanup, Nano Banana 2K, Lyria 3.5 + TTS, 16:9/9:16 MP4 & palette GIF, `google:search`, opt-in `youtube_mcp`, and 100k-file age-ordered cache cleanup.
3. **Complete Lifecycle Built In**: Client auto-wiring (`http` or `stdio`), 6-step `smoke` test, 5 shared switches, 24h GitHub update checker (`upgrade`), and interactive 5-example `guide`.
4. **Shared Quota Note**: Uses your own signed-in Google Gemini consumer / AI Pro / Ultra desktop quota (shared with `gemini-web`, `gemini-mcp-bridge`, and `gemini-web-mcp`, and separate from Antigravity, Claude, Codex, and API-key quotas).

---

## Exposed MCP Tools (14) & CLI

- **MCP Tools**: `auto`, `guide`, `smoke`, `upgrade`, `config`, `wire`, `dispatch_async`, `collect`, `dispatch`, `status`, `stats`, `heal`, `doctor`, `setup`.
- **CLI**:
  ```bash
  npx magpie-gemini-desktop install                   # One-click build + client wiring + smoke test + quickstart card
  npx magpie-gemini-desktop guide --popup             # Show / pop up the 5 quickstart examples
  npx magpie-gemini-desktop smoke --fix --live        # Full 6-step smoke test & self-heal
  npx magpie-gemini-desktop upgrade                   # Pull latest GitHub release + rebuild + smoke test
  npx magpie-gemini-desktop config --enable youtube   # Toggle any of the 5 shared switches
  ```

## License & Attribution

MIT License. Built on [Antigravity Turbo](https://github.com/keepliu28/antigravity-turbo) (MIT) and [hejingzhouai/geminidock](https://github.com/hejingzhouai/geminidock) (MIT). See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).
