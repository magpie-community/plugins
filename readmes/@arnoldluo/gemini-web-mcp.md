# `gwm` (`gemini-web-mcp`)

[English](README.md) | [简体中文](README.zh-CN.md) | [Security Policy](SECURITY.md) | [Benchmarks](docs/BENCHMARK_RUST.md) | [MIT License](LICENSE)

**Turn your Gemini Web subscription into a lossless OpenAI / Anthropic / Gemini API & MCP server for Claude Code, Codex, Pi, AGY & Magpie — real Chrome manual login, zero cookie extraction, low ban risk, single Rust binary.**

![gwm Overview: Gemini Web <-> gwm Bridge <-> Harnesses (Pi / AGY / Codex / Claude) via MCP/API or Magpie](docs/assets/overview-en.svg?v=2)

### Why `gwm`?

1. **Put Your Gemini Web Quota to Work Across Every Harness**: Plug your Gemini Web subscription directly into **AGY, Codex CLI, Pi Agent, Claude Code, OpenCode, Magpie, and MCP hosts** via lossless OpenAI / Anthropic / Gemini APIs with live streaming and cooperative multi-slot parallelism — no wasted web quota.
2. **Real Chrome Manual Sign-In — Zero Cookie Extraction, Low Risk**: Sign in interactively yourself inside a dedicated real Chrome profile. `gwm` **never** extracts/decrypts cookies or Keychain secrets, never spoofs private reverse-engineered endpoints, and enables shared monotonic launch pacing + automatic 429 cooldown by default to stay close to normal human browser usage and minimize account-ban risk.
3. **One Binary, Zero Runtime Dependencies, Ready in 3 Commands**: Compiles into **one `3.71 MiB` Rust binary (`4.7 MiB` idle RSS)** on **Linux & macOS** with zero Python/Node runtime required:

```bash
# 1. Install, initialize, and start dedicated Chrome + local gateway (auto-installs xvfb on headless Linux so Chrome runs in full X11 mode instead of HeadlessChrome)
./install.sh && export PATH="${GWM_INSTALL_DIR:-$HOME/.local/bin}:$PATH" && gwm init && gwm up

# 2. Sign in once manually (opens Chrome locally; on remote headless Linux with no open ports, scan QR code on your phone!)
gwm login                         # headless Linux defaults to a verified public HTTPS link (Cloudflare Quick Tunnel)
# Explicit local/LAN web login: gwm login --web --web-host <LOCAL-OR-LAN-IP>
# Force public HTTPS on any platform: gwm login --tunnel

# 3. Connect your favorite harness in one command (claude / codex / pi / opencode / mcp)
gwm connect claude --write        # or: gwm launch claude | gwm connect codex --write | gwm connect mcp --write
```

For a server with its own HTTPS reverse proxy, set `GWM_LOGIN_PUBLIC_ORIGIN=https://login.example.com` and `GWM_LOGIN_WEB_PORT=14331` in `gateway.env`. Forward only `/login/<48-hex-token>` and `/ws/<48-hex-token>` to `127.0.0.1:14331`, preserving `Host` and `Origin`. The login command verifies the public URL before displaying it.

`gwm` (`v0.2.0`) runs natively on **Linux and macOS**, supports both local Chromium and remote SSH/VPS browser hosts, streams tokens live by default, and enforces strict zero-cookie-extraction and honest `usage: null` accounting (optional thin Node 22 adapter retained only for the Magpie desktop plugin UI).

---

## Ecosystem Architecture

| Component | Path | Language | Purpose |
| :--- | :--- | :--- | :--- |
| **Single-Binary Rust `gwm`** | `rust/` (`Cargo.toml`) | Rust (native async) | Unified `3.71 MiB` binary (`4.7 MiB` idle RSS): `gwm gateway` (OpenAI Chat/Responses, Anthropic `/v1/messages` + `count_tokens`, Gemini SSE, `/raw/*`, `--allow-prompt-ref`, `--tool-bridge`), `gwm worker` (native Rust CDP + embedded `page.js` + EN/zh-CN `selectors.json`), `gwm login --web` (1-click CDP screencast web login), `gwm mcp` (`gemini_ask`, durable `gemini_task_*`), `gwm agents` (`gemini_delegate` `1..12`-role parallel), `gwm remote-mcp`, and product CLI (`up`/`down`/`status`/`login`/`init`/`doctor`/`connect`/`launch`/`relay`/`ask`). |
| **Thin Magpie Plugin** | `magpie-plugin/` | Node.js 22 ESM | Lightweight Magpie provider (`GwmPlugin`, default console port `14330`, `local` supervised Rust `gwm gateway` or `remote` SSH-tunneled gateway forwarding) with sidebar Console UI and `GW-MCP-03` read-only status panel. |
| **Antigravity Native Plugin** | `extensions/antigravity/` | Declarative Plugin | One-command `agy plugin install` bundle mounting `gwm mcp`, bundled `gwm-worker` subagent, safety rules, and `gwm` skill with zero Node/Python runtime. |
| **Templates & Installer** | `install.sh`, `templates/` | Bash / systemd | Single-command release installer (`./install.sh`) plus hardened, sanitized templates for local Xvfb Chromium, remote SSH slot launchers (`worker.sh.example` + `run-next.sh.example` invoking `gwm worker`), and systemd units (`UMask=0077`). |

### Key Capabilities

- **Zero-Dependency Single Binary (`3.71 MiB`, `4.7 MiB` Idle RSS)**: Consolidates the legacy Python control plane and Node.js CDP driver into native Rust (`tokio` + `hyper` + `tokio-tungstenite`), eliminating Python/Node runtime overhead on both local machines and remote SSH/VPS hosts.
- **Full Multi-Protocol Gateway + Live Streaming by Default**:
  - OpenAI Chat Completions (`/v1/chat/completions`, `/raw/v1/chat/completions`)
  - OpenAI Responses (`/v1/responses`, `/raw/v1/responses`)
  - **Anthropic Messages** (`/v1/messages`, `/raw/v1/messages`, `/v1/messages/count_tokens` with `x-api-key` auth, `thinking` blocks, and honest `usage: null` / `input_tokens: null`)
  - Gemini Native (`streamGenerateContent?alt=sse`, `generateContent`, `x-goog-api-key`)
  - **Live Incremental SSE by Default** on native CDP (`X-GW-Include-Thoughts: 1` streams reasoning deltas); automatically switches to verified-completion SSE when `X-GW-Expect-Json: 1`, `X-GW-Verified-Stream: 1`, `--tool-bridge`, or `mode="task"` applies.
- **Lossless Harness Parity (`/raw/` + `/text/` + Prompt-Ref Sidecar)**: Strips harness boilerplate (blank Pi system prompts, Codex `<environment_context>` blocks, AGY `<USER_REQUEST>` wrappers) for byte-for-byte passthrough, frames multi-turn transcripts with random-nonce delimiters (`<<<GW_MSG_{nonce} role=...>>>`), exposes `/v1/models`, `/text/v1/models`, and `/raw/v1/models` (four base model IDs, with existing aliases accepted), and supports opt-in `--allow-prompt-ref <dir>` (`GW_PROMPT_REF:<id>:<sha256>`) with `O_NOFOLLOW`, `0700`/UID checks, SHA-256 verification, and single-use unlink.
- **Dual-Channel Native Rust CDP + Warm Tab Pool + Default Pacing**: Embeds EN + zh-CN `selectors.json` (overridable via `GWM_SELECTORS_FILE`) and `page.js`, passively observes top-level Document / `StreamGenerate` HTTP 429 and auth redirects via `Network.enable` (zero cookie reading), enables `$GWM_STATE_DIR/pace` shared launch pacing by default for `LocalCdpPool` (set `GWM_PACE_FILE=off` to opt out), supports Warm Tab Pool pre-warming (`--warm-pool`), 24,000 UTF-16 safe chunking with UUID acknowledgements, 5x chat transient retry (never replaying persistent `mode="task"`, `mode="regular"`, or `mode="session"`), optional `session_id` reuse, and 12-second verified tab close (`GW_CLEANUP_FAILED`) even on `GW_TIMEOUT`.
- **One-Command Ergonomics + Built-In 1-Click Web / QR Tunnel Login**: `gwm init`, `gwm up` (automatically uses `xvfb-run` full X11 Chrome mode on headless Linux when `xvfb` is installed, avoiding `HeadlessChrome` sign-in blocks), `gwm login` (supports `--tunnel` to auto-download SHA-256-verified `cloudflared` and render a mobile-scannable terminal QR code with automatic process cleanup, or `--web --web-host <LAN-IP>`; enforces a 192-bit stealth token, CSWSH Origin/Host validation, HiDPI-accurate mouse/touch mapping, and a minimal single-button UI that starts a 10s auto-close countdown after verified sign-in — zero device codes, zero VNC/nginx), `gwm status`, `gwm doctor --probe-ui`, `gwm connect <claude|codex|pi|opencode|mcp> --write`, `gwm launch claude`, `gwm relay install`, and opt-in hardened `gwm remote-mcp` (192-bit stealth path + HMAC-SHA256 `gwm1.` scoped tokens + 5-fail/15m Fail2Ban).
- **Honest Accounting & Zero Credential Extraction**: Always emits `usage: null` (never fabricates tokens), `EXECUTABLE = false` (opt-in `--tool-bridge` is strictly client-approval XML synthesis), and never extracts or decrypts browser cookies.

---

## Architecture Diagrams

### 1. End-to-End Architecture Topology

```mermaid
flowchart LR
    subgraph Clients["Trusted Local Clients & Harnesses"]
        CLAUDE["Claude Code (Anthropic /v1/messages)"]
        CODEX["Codex CLI (Responses API)"]
        PI["Pi Agent (Chat Completions)"]
        AGY["AGY CLI (Gemini SSE + Prompt-Ref)"]
        MCPHOST["MCP Host (stdio JSON-RPC)"]
        MAGPIE["Magpie IDE / Agent"]
    end

    subgraph RustBin["Single-Binary Rust gwm (3.71 MiB, 4.7 MiB Idle RSS)"]
        GW["gwm gateway (/v1, /raw, /text, /v1/messages, /v1beta, /mcp)"]
        REF["Prompt-Ref Sidecar (0700 dir, O_NOFOLLOW, SHA-256)"]
        MCP["gwm mcp & gwm agents (gemini_ask, durable tasks, gemini_delegate)"]
        LOCALCDP["LocalCdpPool (alpha-mcp*.lock + GWM_PACE_FILE + WarmTabPool)"]
        EXTPOOL["ExternalWorkers (posix_spawn + pidfd SSH Launchers)"]
        MPLUG["gemini-web-mcp (Thin Adapter, GwmPlugin, port 14330)"]
    end

    subgraph Browser["Dedicated Chromium Host (Local or Remote VPS)"]
        LOCKS["Unified Locks (alpha-mcp.lock + alpha-mcp-N.lock + Login Lease)"]
        WRAP["run-next.sh -> gwm worker (Zero Node/Python on VPS)"]
        CDP["Chromium CDP (127.0.0.1:29229)"]
    end

    subgraph Upstream["Gemini Web"]
        REG["Regular Chat (default, saved in history)"]
        TEMP["Temporary Chat (mode=chat, low/medium/high)"]
        TASK["Native Tasks (mode=task, persistent history)"]
    end

    CLAUDE --> GW
    CODEX --> GW
    PI --> GW
    AGY --> GW
    AGY -. "GW_PROMPT_REF (>180 KB)" .-> REF
    REF -. "O_NOFOLLOW + SHA-256" .-> GW
    MCPHOST --> MCP
    MAGPIE --> MPLUG
    MPLUG --> GW

    GW --> LOCALCDP
    GW -. "SSH mode" .-> EXTPOOL
    MCP --> LOCALCDP
    LOCALCDP --> LOCKS
    LOCKS --> CDP
    EXTPOOL --> WRAP
    WRAP --> LOCKS
    CDP --> REG
    CDP --> TEMP
    CDP --> TASK
```

### 2. Multi-Slot Cooperative `flock` + `GWM_PACE_FILE` Cooldown & Login Lease Flow

```mermaid
sequenceDiagram
    participant Client as "Client / Gateway / MCP"
    participant SlotPool as "LocalCdpPool / ExternalWorkers (1..12 Slots)"
    participant PaceFile as "GWM_PACE_FILE / GW_PACE_FILE"
    participant Lease as "Login Lease & Browser Lock (alpha-mcp*.lock)"
    participant Chrome as "Native Rust CDP Engine (cdp.rs)"

    Client->>SlotPool: "Acquire free slot (LOCK_EX | LOCK_NB)"
    SlotPool->>PaceFile: "Check monotonic admission timestamp"
    alt "Within cooldown window (2s / 8s / 60s)"
        PaceFile-->>SlotPool: "Defer admission (sleep 50ms)"
    else "Admitted"
        PaceFile-->>SlotPool: "Advance stamp (+2s nominal)"
        SlotPool->>Lease: "Check login lease & acquire shared + slot flock"
        alt "Human interactive login lease active (/run/gemini-console/approved)"
            Lease-->>SlotPool: "Yield (GW_BUSY)"
            SlotPool->>PaceFile: "Write +2s backoff"
            SlotPool-->>Client: "Return GW_BUSY (HTTP 429)"
        else "Shared browser lock + exclusive slot lock acquired"
            Lease->>Chrome: "Run isolated CDP window (Network.enable + DOM)"
            alt "Success"
                Chrome-->>Client: "Live SSE deltas + verified envelope (usage: null)"
            else "GW_WEB_LIMIT (Passive HTTP 429 or quota banner)"
                Chrome-->>SlotPool: "Fast-fail with web_limit"
                SlotPool->>PaceFile: "Write +60s shared cooldown across all slots"
                SlotPool-->>Client: "Return GW_WEB_LIMIT (HTTP 502)"
            else "Transient web_network / web_generation"
                Chrome-->>SlotPool: "Fail with transient tag"
                SlotPool->>PaceFile: "Write +8s shared cooldown"
                SlotPool-->>Client: "Return GW_WEB_* error tag"
            end
        end
    end
```

### 3. CDP Window Lifecycle, Live Streaming, 24k Chunking & Verified Cleanup

```mermaid
flowchart TD
    START(["Incoming Request"]) --> VALIDATE["Validate Request & Loopback CDP URL"]
    VALIDATE --> OPEN["Checkout Warm Tab or Target.createTarget (about:blank#gw-mcp-uuid)"]
    OPEN --> NET["Network.enable (Passive 429 / Auth Redirect Watch)"]
    NET --> NAV["Page.navigate -> gemini.google.com/app"]
    NAV --> READY["Poll ready (4x signed-out -> GW_NOT_AUTHENTICATED)"]
    READY --> MODE{"Requested Mode?"}
    MODE -- "regular" --> SINGLE
    MODE -- "chat" --> TEMP["Enable Temporary Chat (12s settle)"]
    MODE -- "task" --> TASK["Select Native Tasks (effort=default only)"]
    MODE -- "session" --> SINGLE
    TEMP --> CHUNK{"Prompt length > 24,000 UTF-16?"}
    CHUNK -- "Yes (chat only)" --> SPLIT["Split with UUID Ack (GEMINI_ACK_uuid_n)"]
    CHUNK -- "No" --> SINGLE["Single Fragment"]
    TASK --> SINGLE
    SPLIT --> SELECT["Select & Readback Model + Effort"]
    SINGLE --> SELECT
    SELECT --> FILL["Fill Quill Editor & Verify Exact Readback"]
    FILL --> SEND["Click Send & Wait for Query Recording"]
    SEND --> POLL["Poll State + Stream Stable Deltas (Text & Optional Thoughts)"]
    POLL --> ACK{"More Chunks?"}
    ACK -- "Yes & Ack Matched" --> SELECT
    ACK -- "No" --> JSONCHK{"expect_json_object?"}
    JSONCHK -- "Valid or Disabled" --> CLEANOK["Verified closeTarget (12s /json/list check)"]
    JSONCHK -- "Invalid JSON" --> RETRYDEC
    POLL -- "Retryable Error" --> RETRYDEC{"mode==chat & no delta sent & retry < 5?"}
    RETRYDEC -- "Yes" --> CLEANRETRY["clearDraft + closeTarget + Exponential Backoff"]
    CLEANRETRY --> OPEN
    RETRYDEC -- "No (or mode==task)" --> CLEANFAIL["clearDraft + Verified closeTarget"]
    CLEANOK --> DONE(["Emit Final Envelope (usage: null)"])
    CLEANFAIL --> ERR(["Return GW_* Error Tag"])
```

---

## 2-Minute Quickstart

### Prerequisites

- **Linux or macOS**
- **Rust toolchain (`cargo`)** to build from source (no Python or Node.js required at runtime)
- **Chromium or Google Chrome**
- **`xvfb` on headless Linux servers** (auto-installed by `./install.sh` when root/sudo is available, or install manually via `sudo apt-get install -y xvfb` / `sudo dnf install -y xorg-x11-server-Xvfb`). When `xvfb-run` is present, `gwm up` launches **full X11 Chrome** instead of `--headless=new` (`HeadlessChrome` UA triggers Google's "This browser or app may not be secure" block).

### Memory & Machine Sizing

At startup the local Linux browser pool uses the lower of physical RAM and cgroup limits. It allows about one tab per 2 GiB, at least one, up to the configured limit. On a 4 GiB host two tabs run while other requests queue. Check `totalSlots` in `/health`. This estimate cannot guarantee sufficient free RAM.

- **Quick 2 GiB Swap setup on low-RAM Linux VPS** (keep `>= 3.5 GiB` free disk for Chrome + swap):
  ```bash
  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
  echo '/swapfile swap swap defaults 0 0' | sudo tee -a /etc/fstab
  ```

### Path A: Local Workstation (Linux / macOS)

```bash
# 1. Build and install the single Rust binary (3.71 MiB -> ~/.local/bin/gwm)
./install.sh
export PATH="${GWM_INSTALL_DIR:-$HOME/.local/bin}:$PATH"

# 2. Initialize private 0700 state/config dirs and 0600 bearer token
gwm init --slots 5 --port 8765

# 3. Start dedicated loopback Chromium + gwm gateway in one command
gwm up

# 4. Sign in once interactively inside the dedicated Chrome profile (zero cookie extraction)
gwm login
# On remote headless Linux with NO open inbound ports (scan QR code on your phone browser, auto-destroys tunnel after login):
# gwm login --tunnel
# To switch Google accounts on an already signed-in Chrome:
# gwm login --force --tunnel        # or LAN: gwm login --force --web --web-host <LAN-IP>

# 5. Verify permissions, loopback CDP, and live DOM selectors
gwm doctor --probe-ui

# 6. Auto-configure your favorite AI coding CLI (or dry-run without --write)
gwm connect claude --write      # Anthropic /v1/messages for Claude Code
gwm connect codex --write       # OpenAI Responses for Codex CLI
gwm connect mcp --write         # Stdio MCP + Durable Tasks
```

**Upgrades and rollback**

- Running `gwm init` again updates only explicit options. A rewrite saves `gateway.env.bak`. The `--force` flag rotates the token, so update clients using the previous token.
- Keep the private `*.gwm-v1.json` recovery file beside each config edited by `gwm connect <client> --write`. It can contain credentials. Use `--remove` to restore managed fields. Review local changes if a conflict is reported. Before launching Pi, run `gwm connect pi --write` with the same model.
- Stop the old version before upgrading. A PID alone cannot authorize shutdown. Verify the process owner if `gwm down` reports `unverified_identity`.
- Deploy a complete set of executable SSH workers. Pass `--cdp-url` to select local Chrome explicitly. Use the same gateway credentials to start `remote-mcp` and issue tokens.


### Path B: Remote SSH / VPS Browser Host

1. On the **remote browser host**:
   - Copy the single `gwm` binary to `/usr/local/bin/gwm` (zero Node.js / Python needed on the VPS!).
   - Copy `templates/run-next.sh.example` to `/usr/local/lib/gwm/run-next.sh` (`chmod 0700`) and `templates/browser-local.sh.example` to `~/.local/bin/gwm-browser-local.sh` (`chmod 0700`).
   - Install `templates/systemd/gwm-browser.service.example` and complete the interactive Google login inside the dedicated browser profile.
2. On your **local workstation**:
   - Run `gwm init --slots 5`.
   - Copy `templates/worker.sh.example` into `~/.local/state/gwm/workers/worker-1` .. `worker-5` (distinct regular files for unique `flock` inodes) and set `GWM_REMOTE_USER`, `GWM_REMOTE_HOST`, and `GWM_SSH_KEY`.
   - Start `gwm gateway` locally (it automatically detects `workers/worker-1..N` and switches to `ExternalWorkers` SSH mode, or use `templates/systemd/gwm-gateway.service.example`).

---

## Harness Integration Snippets

The legacy API ID `gemini-4-hydrogen` also recognizes the Helium (氦) option in the December 22 web UI. This is a compatibility mapping for the displayed model label.

For the web UI's automatic model selection, explicitly request `gemini-auto` in Temporary Chat. Omit `reasoning_effort` or set it to `auto`. MCP callers can use `gemini_ask` with `model="gemini-auto"`, `mode="chat"`, and `effort="auto"`. The response reports Auto as the selected route; the website chooses the underlying model and thinking level. Fixed-model requests fail with `GW_SELECTION_MISMATCH` if the selection cannot be verified. On the first turn of a saved conversation, the picker can briefly display its original selection, including Auto, while Gemini generates the answer. GWM withholds the answer and checks the same thread, prompt, model and thinking level after the picker recovers. If Auto remains selected when generation ends, the fixed-model request fails. GWM never switches a temporary request to a saved conversation to recover the selection.

**Fixed models default to `regular`, which saves the conversation in Gemini history.** To request temporary chat, set `mode="chat"`, select a `-chat`, `-chat-high`, `-chat-med` or `-chat-low` model, or configure `GWM_DEFAULT_MODE=chat`. The `-high` suffix alone sets effort. With `mode="auto"`, a valid `[task]` prefix selects a task and other prompts use regular mode. Temporary Chat may reset the picker to Auto. Model-only clients such as Magpie can opt in with `gemini-4-carbon-regular`, `gemini-4-neon-regular`, or `gemini-4-hydrogen-regular` and select their supported `reasoning_effort`. The local MCP and non-streaming CLI return the regular conversation’s `session_id`. Successful non-streaming HTTP requests return `X-GW-Session-Id`. Chat, Responses and Anthropic SSE place `: gwm-session-id /app/<id>` in a completion comment. Gemini SSE keeps its data-only framing unless the client sets `X-GW-Session-Receipt: 1`. SSE clients can disable the receipt comment with `X-GW-Session-Receipt: 0`. To continue using HTTP, send the base model ID and the received `X-GW-Session-Id` request header (or the `session_id` body field), with only the new turns. The gateway normalizes the explicit path and native workers sharing the lock directory reject concurrent writes to the same thread with `GW_BUSY`. The standalone remote MCP does not accept `session_id`. Regular and session requests are never automatically replayed.

Regular conversations can recover from transient failures and slow windows within `timeout_sec`. Before the first send, a fresh window can be retried. Once the submitted query and thread are verified, recovery reopens that same saved thread without submitting the prompt again, verifies the visible queries, model and thinking level, and returns the stable answer. GWM reserves up to a third of the total budget (at most 60 seconds by default) for recovery. `X-GW-Max-Retries: 0` disables automatic recovery and fresh-window retries.

```json
{"model":"gemini-4-carbon","effort":"high","mode":"regular","prompt":"Explain this concept.","timeout_sec":180}
```

### 1. Claude Code (Anthropic Messages API)

```bash
# Quick launch with scoped environment variables:
gwm launch claude --model gemini-4-carbon-regular
# Or write permanent config via `gwm connect claude --write`
```

### 2. Codex CLI (OpenAI Responses API)

```bash
set -a; source ~/.config/gwm/gateway.env; set +a
codex exec --skip-git-repo-check --ephemeral --sandbox read-only \
  -c 'model_provider="gwm"' \
  -c 'model_providers.gwm={name="GWM",base_url="http://127.0.0.1:8765/raw/v1",wire_api="responses",request_max_retries=0,stream_max_retries=0,env_key="GWM_GATEWAY_TOKEN"}' \
  -c 'model_context_window=1000000' \
  -c 'model_auto_compact_token_limit=900000' \
  -m gemini-4-carbon-regular -
```

### 3. Pi Agent (`models.json`) & AGY CLI (Native Plugin / Gemini SSE + Prompt-Ref)

```bash
# One-command Antigravity plugin install (mounts gwm mcp + bundled gwm-worker subagent + skill):
agy plugin install https://github.com/ronert2640/gemini_web_mcp/tree/main/extensions/antigravity

# Or generate direct gateway client config:
gwm connect pi
gwm connect agy  # preview only, no --write or --remove
gwm launch agy
```

For a hand-written `providers.gwm` entry in Pi 1.9.1, set `apiKey` to `"$GWM_GATEWAY_TOKEN"` or `"${GWM_GATEWAY_TOKEN}"`. [Pi reads plain strings as literal keys](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md). `gwm launch pi` supplies the current token to the child process and checks the endpoint and model without rewriting the file. The configuration from `gwm connect pi --write` also works with its saved key.

See [extensions/antigravity/README.md](extensions/antigravity/README.md). For prompts exceeding AGY's 192 KB inline limit, write the prompt to `$GWM_PROMPT_REF_DIR/<32-hex-id>` (`chmod 0600`) and send the 80-byte pointer `GW_PROMPT_REF:<id>:<sha256>` via `/raw/`.

### 4. Magpie Native Plugin

Link `magpie-plugin/` (`GwmPlugin`, default console port `14330`) into Magpie's plugin directory. It acts as a thin adapter supervising `gwm gateway` locally or forwarding to a remote gateway over SSH. See [magpie-plugin/README.md](magpie-plugin/README.md).

For an existing sign-in, select the local method in **Providers → gemini-web-mcp**, enter `local` once, and enable **Local Rust Gateway**. For a remote account, enter the SSH-forwarded URL first, then enter the gateway token in the masked key field. Configured mode follows saved settings. Use a `-regular` model to request a saved chat explicitly.

For a fixed level through Magpie, select e.g. `gemini-web-mcp/gemini-4-neon-regular` and choose `low`, `medium` or `high`. Hydrogen may appear as Helium or 氦 in the browser.

#### Continuing a saved conversation

- For plain text `regular` calls to `/raw/`, one gateway process recognizes Codex, Claude Code, OpenCode and Pi session headers and the AGY system conversation ID. Pi needs `compat.sendSessionAffinityHeaders` in the model configuration generated by `gwm connect pi`. Custom clients can send `X-GW-Client-Session-Id` alone. Generate a fresh random ID per conversation. Repeat that ID with the complete question/answer history and one new question. GWM checks the history digest and forwards only the new question. OpenCode title requests run separately.
- With local stdio MCP or gateway `/mcp`, call `gemini_ask` with e.g. `{"model":"gemini-4-neon","mode":"regular","effort":"high","client_session_id":"<unique-id>","prompt":"Current question"}`. Replace the placeholder with a fresh UUID for each conversation. Repeat the ID with only the new question each turn. Keep client IDs separate from Gemini `session_id` receipts.
- Bindings live in one process (up to 4096 IDs). Truncated or changed history and uncertain prior submissions cause `GW_SESSION_CONFLICT`. Concurrent writes to one ID return `GW_BUSY`. After restart, HTTP replays with old history fail and MCP calls using only a client ID start fresh. Save the Gemini receipt and use explicit `session` mode as above to continue across restarts. Clients without a stable ID still forward the supplied context. Automatic binding excludes tool bridging and cannot control account-level memory or personalization.

Auto uses temporary chat and has no manual level. With AGY 1.6.4, Magpie 0.1.7041 translates the automatic thinking budget into `medium`, which Auto rejects. On the Magpie host, run `magpie model efforts gemini-web-mcp/gemini-auto off` once to omit the field for Auto. Use `--reset` in place of `off` to undo this setting.

### 5. MCP Host (`gwm mcp` & `gwm agents`) + Subagent Relay

```json
{
  "mcpServers": {
    "gwm": {
      "command": "gwm",
      "args": ["mcp", "--task-dir", "/home/user/.local/state/gwm/tasks"],
      "env": {
        "GWM_CDP_URL": "http://127.0.0.1:29229",
        "GWM_SLOTS": "5"
      }
    },
    "gwm-agents": {
      "command": "gwm",
      "args": ["agents"],
      "env": {
        "GWM_STATE_DIR": "/home/user/.local/state/gwm",
        "GWM_SLOTS": "5"
      }
    }
  }
}
```

Install the lightweight `flash_lite` subagent relay plugin via `gwm relay install`.

---

## Configuration & Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `GWM_CDP_URL` | `http://127.0.0.1:29229` | Loopback-only Chrome DevTools Protocol HTTP endpoint. Non-loopback hosts are rejected. |
| `GWM_STATE_DIR` | `~/.local/state/gwm` | Private (`0700`) runtime state root containing `workers/`, `inbox/`, `outbox/`, `tasks/`, `pace`, and `prompt-ref/`. |
| `GWM_CONFIG_DIR` | `~/.config/gwm` | Private (`0700`) configuration directory holding `gateway.env` (`0600`). |
| `GWM_GATEWAY_HOST` | `127.0.0.1` | Loopback bind address (`127.0.0.1`, `localhost`, or `::1`). Non-loopback addresses are rejected. |
| `GWM_GATEWAY_PORT` | `8765` | Loopback HTTP/SSE gateway listening port (`1..65535`). |
| `GWM_GATEWAY_TOKEN` | *(required)* | `32+` char ASCII printable bearer token (fallback alias: `GEMINI_WEB_GATEWAY_TOKEN`). |
| `GWM_SLOTS` | `5` | Number of independent parallel browser slots (`1..12`). |
| `GWM_PACE_FILE` | `$GWM_STATE_DIR/pace` | Shared `0600` monotonic pacing & cooldown file, enabled by default for `LocalCdpPool` (set `off` or `none` to disable; fallback alias: `GW_PACE_FILE`). |
| `GWM_PACE_MS` | `2000` | Launch pacing base interval in milliseconds (`2000..120000`), plus the existing native jitter and shared rate-limit cooldown. |
| `GWM_DEFAULT_MODE` | `regular` | Save fixed-model conversations in Gemini history. Explicit chat settings are preserved. Set `task` for native tasks when effort is omitted. |
| `GWM_PROXY_URL` | *(empty)* | Optional `http://` / `https://` / `socks5://` / `socks5h://` proxy URL passed to local Chromium. |
| `GWM_TIMEOUT_SEC` | `3600` | Gateway request timeout cap (`1..7200` seconds). The default request budget is `min(3600, cap)`; explicit MCP `timeout_sec` or `X-GW-Timeout-Sec` can select another budget within the cap. |
| `GWM_FIRST_SIGNAL_TIMEOUT_SEC` | Request budget (normally `3600`) | Silent generation watchdog; `0` disables it. Per-request override: `X-GW-First-Signal-Timeout-Sec`. |
| `GWM_STALLED_PROGRESS_TIMEOUT_SEC` | Request budget (normally `3600`) | Stalled generation watchdog; `0` disables it. Per-request override: `X-GW-Stalled-Timeout-Sec`. |
| `GWM_ACK_FIRST_SIGNAL_TIMEOUT_SEC` / `GWM_ACK_TURN_TIMEOUT_SEC` | `60` / `90` | Intermediate chunk acknowledgement limits; `0` disables each. |
| `GWM_STARTUP_TIMEOUT_SEC` / `GWM_MODE_SETTLE_TIMEOUT_SEC` | `60` / `12` | Browser startup and conversation mode readiness limits. |
| `GWM_UPLOAD_TIMEOUT_SEC` / `GWM_SEND_TIMEOUT_SEC` | `60` / `15` (chat), `20` (task) | Attachment readiness and send-button readiness limits. |
| `GWM_UI_IDLE_TIMEOUT_SEC` | `45` | Non-final chunk UI-idle guard; `0` disables it. |
| `GWM_RECOVERY_RESERVE_SEC` / `GWM_RECOVERY_PROBE_TIMEOUT_SEC` | `60` / `20` | Maximum soft-timeout recovery reserve (also capped at one third of the remaining total budget) and limit for each non-final readback probe; the last attempt may use the remaining total budget. Reserve `0` disables proactive reopening. |
| `GWM_RETRY_MIN_REMAINING_SEC` | `0` (auto) | Minimum remaining budget before a fresh retry; auto uses 30 seconds for heavy requests and 45 seconds otherwise. |
| `GWM_PROMPT_REF_DIR` | *(unset)* | Opt-in private `0700` directory enabling `GW_PROMPT_REF:<id>:<sha256>` sidecar resolution on `/raw/`. |
| `GWM_SELECTORS_FILE` | *(embedded)* | Optional override path to a custom `selectors.json` manifest (EN + zh-CN). |

The total inference budget is separate from short control-plane timeouts. The local HTTP gateway has a 10-second limit for headers and request-body reads; individual CDP operations have short 2–30 second limits, and verified tab cleanup has a 12-second grace period. Remote MCP's idle shutdown excludes active tool calls; `remote-mcp start --timeout-sec` sets its cap. The 900-second interactive login expiry and authentication-token TTL remain separate security limits. The Magpie inference proxy uses no additional Node HTTP response or body timeout.

---

## `GW_*` Error Code Troubleshooting Table

| Error Code | Typical HTTP | Meaning & Root Cause | Remediation |
| :--- | :---: | :--- | :--- |
| `GW_UNAUTHORIZED` | 401 | Missing or mismatched Bearer / `x-api-key` / `x-goog-api-key` token. | Verify `GWM_GATEWAY_TOKEN` matches `gateway.env` (`chmod 0600`). |
| `GW_INVALID_REQUEST` | 400 / 403 | Schema error, non-loopback Host/Origin, bad model suffix, or invalid/disabled prompt-ref. | Check model suffix (`-task`, `-chat-high`, etc.), remove `Origin` header, verify `0700`/`0600` perms. |
| `GW_BUSY` | 429 | All slots busy or interactive login lease (`/run/gemini-console/approved`) active. | Wait for login lease to finish or allow backoff window to clear. |
| `GW_TIMEOUT` | 504 | Request exceeded `timeout_sec` or `X-GW-Timeout-Sec` deadline. | Increase `timeout_sec` (up to `7200` for deep Tasks) or inspect browser health. |
| `GW_CANCELLED` | 499 / 502 | Client disconnected, MCP `notifications/cancelled`, or `SIGTERM` received. | Expected on client abort; worker clears drafts and closes its tab. |
| `GW_BROWSER_UNAVAILABLE` | 502 | Chromium CDP endpoint unreachable or WebSocket disconnected. | Run `gwm doctor` or `gwm up` to verify `127.0.0.1:29229`. |
| `GW_NOT_AUTHENTICATED` | 502 | Google sign-in button or `accounts.google.com` redirect detected. | Run `gwm login` to sign in interactively inside the dedicated browser profile. |
| `GW_WEB_LIMIT` | 502 | Passive HTTP 429, quota banner, or `/sorry/` page encountered. Triggers 60s shared cooldown. | Wait for cooldown and reduce concurrency (`GWM_SLOTS`). |
| `GW_WEB_BLOCKED` | 502 | The confirmed Gemini top-level page returned HTTP 403 or displayed a blocked-access state. | Check the browser network and permitted account access before retrying. |
| `GW_MODEL_UPGRADE_REQUIRED` | 502 | Gemini displayed an upgrade dialog for the selected model. | Use an account with access or explicitly choose an available model. GWM stops before sending the prompt. |
| `GW_SELECTION_MISMATCH` | 502 | The displayed model or effort changed or cannot be verified. | Check model availability in Gemini. If automatic selection is suitable, explicitly request `gemini-auto`. |
| `GW_CLEANUP_FAILED` | 502 | Created CDP tab did not disappear from `/json/list` within 12s. | Check Chromium process health; restart browser via `gwm down && gwm up`. |
| `GW_TASK_REMOTE_UNKNOWN` | — | Local durable job was cancelled after a persistent Native Task was already submitted. | Inspect Gemini Web history to verify remote task outcome. |

---

## Testing & Benchmarks

```bash
# Run full offline Rust test suite (unit, proptest, Mock CDP, E2E, repo hygiene)
cargo test --release

# Run pure host CPU microbenchmarks
cargo run --release --example microbench

# Run thin Magpie plugin tests (Node 22)
node --test magpie-plugin/test/*.test.mjs
```

See [docs/BENCHMARK_RUST.md](docs/BENCHMARK_RUST.md) for measured binary size (`3.71 MiB`), idle RSS (`4.69 MiB`), microbenchmarks, and honest bottleneck attribution.
