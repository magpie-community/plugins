# Magpie Agent Adapter for DimAgent

Adds **DimAgent** (`id: dimagent`) to Magpie's **Agents** page and bridges the one model you pick in Magpie into Dim's **App Server** over its public JSON-RPC API. It also sets **reasoning effort** through Magpie's gateway (`effort: true`) and restores Dim's previous model selection and deletes its own provider when you disconnect.

This plugin is **not** the `magpie-dim-oauth` provider sign-in plugin and never touches Dim's SQLite databases, Magpie's own source, or DimAgent's UI.

## Architecture

- `dimagent.agent.js` runs inside Magpie's **moejs** sandbox (no Node APIs, no imports). It declares the Agent descriptor and exports a pure, fast `connect({ gateway, model })`.
- Magpie writes Magpie's own control file, `~/.config/magpie-dimagent/connection.json` (and restores it to `{}` on disconnect). The file holds `model` (`model.id`), `baseURL` (`gateway.v1`), `gatewayKey` (Magpie's agent-specific key) and `modelInfo` (`name`, `context`, `output`, optional `images`, `efforts`).
- `index.mjs` runs in Magpie's **shared Bun plugin host** as a singleton. It starts `DimAgentBridge` (`bridge.mjs`), which polls the control file every **750 ms** (timers are `unref`'d) and only syncs over RPC when the control content changes, plus a lightweight drift check every **5 s**.
- While bridge state or journal exists, the bridge also maintains a **detached cleanup supervisor** (`supervisor.mjs`, guarded by `bridge-supervisor.lock`). Magpie's shared Bun host calls `process.exit(0)` on shutdown, where `beforeExit` never fires; the supervisor watches `connection.json` and `bridge-state.json` outside the host lifecycle. When Magpie turns the plugin off/removes it (its `UnwirePlugin` restores `connection.json` to `{}` first), the supervisor finishes restoring the original selection and deleting our provider over JSON-RPC even if the host exits immediately. If the host dies *without* Magpie unwiring (crash/quit while still connected), the supervisor exits without disconnecting and leaves state/journal for the next bridge start. The supervisor has **no idle lifetime limit** while the control file stays connected and the host is alive; its **120 s budget** is a cleanup-retry window that starts only after it first observes a disconnect (control restored to `{}` without usable gateway/model).
- `rpc.mjs` talks newline-delimited **JSON-RPC 2.0** to a running Dim App Server using `node:net`:
  - Windows: named pipe `\\.\pipe\dim-rust-<first 32 hex of sha256("dimcode:" + canonicalNativeHome)>` (verbatim `\\?\...` path rule from Dim's `dim-cli`). Direct `node:net` pipe is tried first; `dimcode app-server --connect-pipe <pipe>` over stdio is kept as a fallback on Windows.
  - Unix/macOS: `<DIMCODE_HOME>/rust/daemon.sock` (canonicalized).
  - `hello` handshake negotiates **protocol v4 down to v3** (each attempt on a fresh connection, handling `protocol_version` refusals and `-32602 invalid_params`).
- If App Server is not running and `dimcode` is on `PATH`, the bridge wakes it with read-only `dimcode --home <DIMCODE_HOME> settings get provider` at most once per 20 s, then reconnects on the next tick. `DIMCODE_HOME` is Dim's **product home** (default `~/.dimcode`); the App Server native home is `<DIMCODE_HOME>/rust`.

## Supported versions and desktop compatibility

| Component | Status |
| --- | --- |
| Magpie `0.1.8170` (Windows, `moejs` agent + Bun host) | Verified end-to-end |
| `dimcode` / Dim App Server `0.6.0-beta.0` (Rust `dimcode app-server`, protocol v4) | Verified end-to-end (real `dimcode exec`, image, effort, switch, disconnect) |
| Protocol floor | Protocol **v3** (`provider.management` and `provider.select` features both required in `hello`) |
| **DimAgent Desktop `0.10.3`** (`DimAgent Setup 0.10.3.exe`) | **Not supported: does not use the Rust App Server** |

### Why Desktop 0.10.3 is explicitly unsupported

PLAN required checking whether Desktop 0.10.3 shares `~/.dimcode/rust` and speaks the Dim App Server protocol. Inspection of the installer (`resources/app.asar` and `resources/runtime/cli/dim.exe`) plus an **isolated runtime launch** of `DimAgent.exe` (30 s, `DIMCODE_HOME` and `DIMCODE_USER_DATA_PATH` pointed at a temporary directory) confirmed:

- Desktop 0.10.3 embeds an **in-process TypeScript/Electron provider store** and bundles a Bun-compiled CLI `dim.exe` reporting `dimcode 0.5.50`. It defaults `DIMCODE_HOME` to `~/.dimcode/v2` and writes `dimcode.sqlite` directly in `DIMCODE_HOME` (our isolated run produced `<temp>/dimcode.sqlite`, not `<temp>/rust/`).
- It does **not** run `app-server`, has no `provider.management` / `provider.create` JSON-RPC API, and never connects to `\\.\pipe\dim-rust-*`. (`\\.\pipe\dimcode-daemon` in its bundle belongs to the separate Remote feature.) In the 30 s isolated run, zero `dim-rust` pipes were created and the running Rust App Server logged zero connections from Desktop.
- Bridging Desktop 0.10.3 would therefore require writing `dimcode.sqlite` directly, which this project forbids.

**Minimum supported Dim App Server:** Rust `dimcode app-server` (`dimcode` **0.6.0-beta.0** or newer, protocol v3/v4, advertising both `provider.management` and `provider.select` features). Any future DimAgent Desktop build that runs this same Rust App Server with the same `--product-home` (`~/.dimcode` or `DIMCODE_HOME`) is driven automatically by the bridge.

## Installation

Requires `dimcode` (with the App Server subcommand) and Magpie with Bun host support.

From a local directory (verified):

```sh
magpie plugin add --yes /path/to/magpie-agent-dimagent
```

From GitHub (plain ESM, no build step):

```sh
magpie plugin add github:Hiitacaster/magpie-agent-dimagent
```

From npm (once published; `package.json` `files` is ready for `npm pack`):

```sh
magpie plugin add npm:magpie-agent-dimagent
```

Install the **package directory / package**, not `dimagent.agent.js` by itself: a bare `*.agent.js` path tells Magpie the plugin is agent-only and skips `main` (the companion bridge). Do not run alongside another plugin that claims agent id `dimagent`.

## Usage

```sh
magpie ls                                  # DimAgent row with model and effort
magpie dimagent <provider>/<model>          # pick one of Magpie's models
magpie dimagent effort high                 # set reasoning effort for DimAgent
magpie models dimagent                      # list models Magpie offers DimAgent
magpie agent sync dimagent                  # apply Magpie catalog updates to DimAgent
magpie dimagent disconnect                  # disconnect and restore previous Dim model
# `magpie dimagent default` also disconnects while connected.
```

Keep Magpie running (desktop app, tray, TUI with gateway, or `magpie web`) so the plugin host and gateway run. After a model change, **start a new session** (e.g. `dimcode exec -p "..."` or a new Dim session): existing Dim sessions keep their own model unless updated separately.

Environment overrides:

- `DIMCODE_HOME`: Dim product home (default `~/.dimcode`). Must match the `DIMCODE_HOME` used by the Dim App Server you want to control.
- `DIMCODE_BIN`: explicit path to the `dimcode` binary (used to resolve native binary and for CLI wake / pipe bridge fallback).

## Model, capability and effort mapping

- Fixed plugin-owned provider UUID: `6f1d8c2a-4b9e-4f3d-a5c7-2e8b9d0f1a2b`.
- Display name: **`Magpie Bridge`**. (Dim already ships a builtin provider with `providerId: "magpie"`, `displayName: "Magpie"`, so this plugin deliberately uses a non-colliding name.)
- Only the **single currently selected** Magpie model is synced:
  - Connection: `driverKind: "openai-compatible"`, `auth: { type: "bearer" }`, `baseUrl: gateway.v1`, bearer credential `gateway.key`. Dim sends `"model": model.id` to Magpie's `/v1/chat/completions` and `Authorization: Bearer <gateway.key>`.
  - Model entry: `modelId`, `displayName`, `status: "active"`, `capabilities` (`contextWindow` = `modelInfo.context`, `maxOutputTokens` = `modelInfo.output`, `vision`/`modalities` from `modelInfo.images` when boolean, never invented as true), `metadata.reasoning: { supported: false }`.
  - `context` and `output` **must be positive safe integers**. Models with unknown limits (`0`/missing) are rejected with an actionable error instead of inventing numbers.
- **Reasoning effort:** `agent.effort: true` gives the row Magpie's `effort` field. Magpie's gateway applies that effort on requests authenticated with DimAgent's assigned key (overriding effort levels as configured by Magpie). Dim's model entry has reasoning disabled (`supported: false`) so Dim never injects its own `reasoning_effort` and saved Dim per-model effort preferences are never modified.
- **Connection/key rotation:** changing gateway URL or key uses `provider.update` with fresh `expectedVersion` CAS. An enabled `provider.update` with `baseUrl`/`credential` would make Dim fetch remote `GET /models` and reject `provider_conflict` when a discovered model id equals our user `modelId` (which Magpie's gateway ids do). The bridge therefore applies `baseUrl` + credential together with `enabled: false` (Dim skips remote discovery and preserves the user model for a disabled provider), then re-enables with an `enabled`-only `provider.update` (no endpoint fields, so no discovery conflict). It then reconciles the model entry (editing or recreating the user model if `vision`/`modalities`/limits changed, and ignoring non-deletable discovered base models) and `provider.select`s it. Every provider mutation re-reads provider `version` for CAS and retries `provider_conflict` (up to 3 attempts); `provider.select` uses the selection's `version` CAS.

## Known limitations

- In Dim/DimCode TUI, the composer badge renders `providerId`, so it shows this plugin's UUID (`6f1d8c2a-4b9e-4f3d-a5c7-2e8b9d0f1a2b`), while the provider/model pickers still show **Magpie Bridge**. Dim's current public API has no safe way to change that badge text. This plugin deliberately does not occupy the builtin `magpie` or `custom-provider` IDs, and does not work around the label by modifying Dim's source, editing SQLite, or filtering terminal output.

## Ownership, drift, state and crash recovery

- **Ownership safety:** an existing provider at our UUID is never modified or deleted unless our state/journal proves this plugin created it. A pre-existing different provider named `Magpie Bridge` also causes connect to refuse with instructions to rename it (so you can tell ownership apart). Dim's builtin `Magpie` provider is never touched.
- **Private files** in `~/.config/magpie-dimagent/`:
  - `bridge-state.json` — `{ providerId, owned, originalSelection, controlHash, connectionHash, providerVersion, appliedSpec (non-secret), phase }`.
  - `bridge-state.json.pending` — durable journal written **before** the first remote mutation of a connect/update/disconnect pass and removed only after the new state is committed.
  - `bridge.lock` — cross-process PID lock (stale locks reclaimed when owning PID no longer exists).
  - `bridge-supervisor.lock` — PID lock held only by a live detached cleanup supervisor; stale files from a dead PID are automatically reclaimed and ignored.
  - Files are written atomically via temp file + rename in a `0700` directory with `0600` modes on POSIX. **No gateway key is ever written to state or journal** (only SHA-256 digests). Logs emit only the error category and a redacted, length-capped error summary (`[magpie-dimagent] bridge sync paused (<kind>): <redacted summary>`), never control JSON, keys or raw RPC payloads; identical repeated errors are logged once and re-emitted at most every 30 s while unchanged (and immediately on recovery followed by a new failure).
- **Ownership before create:** `owned` is not set to `true` before `provider.create` succeeds. A definitive `provider_conflict` on create writes `owned: false` and refuses to adopt the foreign UUID on later ticks; only a lost create response (`createPending` with matching non-secret `baseUrl`/shape) can be verified and reconciled.
- **Drift (user picks another model in Dim):** the bridge notices on its periodic check (any selection other than `Magpie Bridge` + desired model, including another model under our provider), sets `phase: "drifted"` (and logs a one-line `[magpie-dimagent] drift: ...` notice without secrets), and **does not steal the user's selection back**. While drifted, `magpie agent sync dimagent` or re-picking the identical Magpie model (which leaves `connection.json` unchanged) keeps leaving the user's Dim selection alone; **switching to a different model in Magpie** (or otherwise rewriting `connection.json`) re-engages. If you disconnect while drifted, the user's current Dim model is left alone and only our provider is deleted. If a connect hit a confirmed `provider_conflict` on create (`owned: false, createPending: false` — the provider at our UUID belongs to someone else and was never modified by us), disconnect removes **only our own state/journal** without selecting or deleting that foreign provider (and only when Dim's current selection is not at our UUID); ambiguous ownership or `createPending: true` state still refuses cleanup and retains recovery files.
- **Disconnect:** if Dim's current default selection is still `Magpie Bridge`, the bridge selects the saved `originalSelection` first (only when the original provider/model is explicitly gone/unavailable — `provider_not_found` / `provider_invalid_config` — does it log a warning and continue; transport disconnects, timeouts and other RPC errors abort the pass and keep state+journal for retry), then deletes only our owned provider. If original selection was empty, deleting the selected Magpie provider resets Dim's selection to none (App Server behavior).
- **Crash / restart / offline:** all steps are idempotent reconciliations driven by live App Server reads, not blind step replays. If the host crashes mid-apply or mid-disconnect, state + journal preserve `originalSelection` and ownership, and the next bridge tick (or next start) completes from actual App Server state. If App Server is unreachable, state/journal are retained, `dimcode settings get provider` wake is throttled, and connection/disconnection finishes once App Server returns. A corrupt `bridge-state.json` or journal pauses with a clear error rather than overwriting recovery data.

## Troubleshooting

- **DimAgent missing from `magpie ls`:** check `magpie plugin list --json` (plugin on? `loaded` contains `index.mjs`? `agent` load errors?). Detection uses `~/.dimcode` (`agent.dir`) or `dimcode` on `PATH` (`agent.bin`).
- **Model selection rejected with limits error:** Magpie's catalog entry for that model has no positive context/output. Refresh Magpie's model list (`magpie provider refresh <provider>`) or set context on the provider (`magpie provider set <id> context=...`).
- **`bridge sync paused (provider_not_found / ownership / provider_conflict)` or sync not applying:**
  - Open DimAgent / run `dimcode` once so its App Server starts, or ensure `dimcode` is on `PATH` for auto-wake.
  - Check `DIMCODE_HOME` matches between Magpie's host process and `dimcode` (Magpie GUI inherits environment from when it was launched).
  - Rename any unrelated provider named `Magpie Bridge` or occupying UUID `6f1d8c2a-4b9e-4f3d-a5c7-2e8b9d0f1a2b` if ownership conflict is reported.
- **`bridge sync paused (EACCES / EPERM)`:** permission denied — check write access on `~/.config/magpie-dimagent` and `DIMCODE_HOME/rust` (where state files and the App Server socket/pipe live).
- **`bridge sync paused (unsupported_features)`:** Dim's App Server `hello` did not advertise both `provider.management` and `provider.select`. Upgrade/use Rust `dimcode app-server` `0.6.0-beta.0` or newer; Desktop `0.10.3` is not supported.
- **`request_timeout` / `appserver_unreachable`:** Dim App Server stopped responding or closed the pipe. The bridge closes the timed-out socket, keeps state/journal intact and retries on subsequent ticks (and throttled CLI wake). Check that DimAgent / `dimcode` is running and not overloaded.
- **Inspect state safely:** `bridge-state.json` contains `phase`, `lastError` is not persisted (only reported in-memory), `originalSelection`, and `providerVersion` — safe to inspect; do not post `connection.json` publicly since it contains Magpie's gateway key.

## Uninstall and manual recovery

Disabling (`magpie plugin off <spec>`) or removing (`magpie plugin rm <spec>`) **directly from a connected state is supported and tested**:

- Magpie first runs `UnwirePlugin`, restoring `connection.json` to `{}`, and then stops or replaces the plugin host.
- Our detached cleanup supervisor (started while connected, independent of host `process.exit(0)`) sees `{}` and completes restoring `originalSelection` and deleting `Magpie Bridge` over App Server JSON-RPC, then exits and releases `bridge-supervisor.lock`.
- To clean up manually first (also fine, just not required): run `magpie dimagent default` (or `magpie dimagent disconnect`) and verify in Dim that your previous model is selected and `Magpie Bridge` is gone.

If both the host and supervisor were hard-killed or App Server was offline past the supervisor's 120 s retry budget (so `Magpie Bridge` or `bridge-state.json` remains):

- Re-enable the plugin in Magpie and run `magpie dimagent default` again; or
- Run a one-shot sync from this package's directory:
  ```sh
  npm run sync
  ```
  Keep `DIMCODE_HOME` set the same way it was when connected. The one-shot bridge reads `connection.json` (already `{}` if Magpie unwired it) plus `bridge-state.json` and finishes restoring the original selection and deleting our provider. **Exit code 0** = synced/disconnected (or already idle), **exit code 2** = another bridge/sync holds `bridge.lock` (`status: "busy"`, retry in a few seconds), **exit code 1** = sync failed (check error output). Retain `bridge-state.json` until cleanup finishes — `originalSelection` inside it is the record of what to restore.

## Icon attribution

`icon.svg` and the embedded `data:image/png` icon use the official 32×32 DimAgent icon extracted from the official installer `DimAgent Setup 0.10.3.exe` (`arcships/dim` / DimAgent). The icon is used solely to identify DimAgent on Magpie's Agents page. Dim's source (`arcships/dim`) is MIT licensed; this plugin is MIT licensed.

## Development and tests

No runtime dependencies; Node built-ins only (works in Bun and Node >= 20).

```sh
npm test                  # node --test test/*.test.mjs (unit + protocol + fault/crash tests)
npm run test:integration  # node test/integration.mjs (isolated real Magpie + dimcode E2E)
npm run sync              # one-shot bridge sync against current control/state files
```

`test/integration.mjs` uses temporary `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME` and `DIMCODE_HOME`, plus its own `MAGPIE_ADDR` and Magpie `web` port, `MAGPIE_WEB_KEY`, and `MAGPIE_NO_ACCOUNTS=1`. It checks the hash of the real Magpie `plugins.json` and the real Dim App Server's `provider.selection` and `provider.list` before and after, and kills only processes belonging to its isolated run. It includes real key rotation (`A→B→C` with wire `Authorization` assertions via `dimcode exec`), `baseURL` change, real `modalities` changes, connected `plugin off` (no `plugin on` rescue) and connected `plugin rm` (no prior disconnect, no rescue). The script has a default **9-minute total timeout** (override with `INTEGRATION_TIMEOUT_MS`) and an idempotent `finally`/emergency cleanup. If the plugin is currently connected on your real Dim daemon, the test refuses to run by default; set `ALLOW_CONNECTED_REAL_DAEMON=1` to run against the isolated environment anyway — real Dim selection, provider list and Magpie `plugins.json` are still verified unchanged before exit. Binary overrides for tests: `MAGPIE_BIN`, `DIMCODE_BIN`, `MAGPIE_BUN`.

## 中文速览

把 **DimAgent**（`id: dimagent`，与内置 `dim` 及 OAuth 登录插件互不冲突）加入 Magpie 的 Agents 页面：

- `magpie plugin add --yes <本目录路径>` 安装；`magpie dimagent <provider>/<model>` 选模型，`magpie dimagent effort high` 设推理档位；`magpie dimagent disconnect` 或 `default` 断开并恢复原选择、删除 `Magpie Bridge` provider。
- 桥接通过 **Dim App Server JSON-RPC**（named pipe / `daemon.sock`，协议 v4→v3，`DIMCODE_HOME` 默认为 `~/.dimcode`、native 目录为其下 `rust`）工作，绝不写 SQLite。网关 key 只存在 Magpie 写的 `connection.json` 和 Dim 自己的凭据存储里，私有 `bridge-state.json`/journal 只保存 SHA-256 摘要、原选择、所有权和版本号。
- 推理档位由 Magpie 网关按 Agent key 应用到请求上，Dim 模型自身的推理偏好不改。模型缺少正整数 context/output 时明确拒绝，不编造数值。用户在 Dim 内另选模型时不争抢，断开时也不覆盖用户选择。
- **桌面端 `0.10.3` 不支持**：实测它与 npm 的 Rust `dimcode 0.6.0-beta.0` 不共用 App Server——它内置 TS/SQLite 引擎，默认用 `~/.dimcode/v2/dimcode.sqlite`，不连 `dim-rust-*` pipe，也没有 `provider.management` RPC。当前支持 **Rust `dimcode app-server`（`0.6.0-beta.0`，协议 v3/v4）**；若未来桌面端改用该 App Server 并共用同一 `DIMCODE_HOME`，本桥接可直接生效。
- **已知限制**：Dim/DimCode TUI 输入框角标渲染的是 `providerId`，因此显示本插件 UUID（`6f1d8c2a-4b9e-4f3d-a5c7-2e8b9d0f1a2b`）；provider/model 选择器中仍显示 `Magpie Bridge`。当前公开接口无法安全改为自定义文字，本插件不占用内置 `magpie` 或 `custom-provider`，也不通过修改 Dim 源码、改写 SQLite 或过滤终端输出来绕过。
