# Grok Build · Magpie Bridge

<p align="center">
  <b>English</b> | <a href="README.zh.md">中文</a>
</p>

A Magpie agent plugin that runs Magpie's model catalog inside **Cursor** — Chat, Composer, and on Linux the standalone **Grok Build / Molten** agent window — without patching Cursor, replacing its login, or giving up Tab completion.

Everything sits on a local loopback proxy: the plugin starts a background supervisor, which starts a Rust engine that speaks Cursor's protocol and forwards inference to your Magpie gateway. Magpie models show up in Cursor's picker as if they were built in.

---

## 1. What It Does

* **Magpie models in Cursor's picker.** The picker is served from a catalog built out of Magpie's config (synced into `effective.json`), with names shortened for Cursor's narrow menus (`Opus · routing group · group/opus` → `Opus`). Because the list comes from Magpie, Cursor's built-in Auto/`default` entries do not appear.
* **Nothing else about Cursor changes.** Native login, Tab completion, indexing and extensions keep working; the plugin only manages `http.proxy` / `http.proxySupport` in Cursor's `settings.json`, with a journal that restores your previous values on uninstall.
* **Background service, not a foreground script.** `systemd --user` on Linux, a LaunchAgent on macOS, a Startup entry on Windows. Crash restart, lock fencing against double supervisors, logs in one place.
* **Grok Build / Molten window on Linux.** The new standalone agent window is a separate process tree that does not read `http.proxy`. The plugin generates a user-level `.desktop` launcher plus a `daemon-proxy-preload.cjs` shim so that window inherits the proxy, the CA and the preload; uninstall restores the original entry.
* **Subagent wake-ups.** The engine mirrors Statsig's `djb2` hash, listens for `BackgroundTaskCompletionAction`, writes the result back, and resumes the parent agent instead of leaving parallel subagents stuck at "Stopped".
* **In-memory SQLite by default.** `sqlite::memory:` with a shared cache keeps sessions, tool calls and checkpoints in RAM and is freed on exit, instead of growing `bridge.db` to multiple GB.
* **No binaries in git.** Each platform's engine is built from one pinned upstream commit plus `source.patch`, published as a Release asset and verified against `SHA256SUMS`.

## 2. Platform Support

| Platform | Chat / Composer | Grok Build / Molten window | Status |
| :--- | :--- | :--- | :--- |
| Linux x64 / arm64 | Yes | Yes — `.desktop` launcher + preload | Primary target, tested daily |
| macOS arm64 / x64 | Expected | Experimental `~/Applications/Grok Build (Magpie Bridge).app` | **Not verified on hardware** |
| Windows x64 | Expected | Experimental `cursor-launch.vbs` + shortcut takeover | **Not verified on hardware** |
| Windows arm64 | Expected | Same as Windows x64 | Native asset is optional; the x64 build runs under emulation |

macOS and Windows are built and packaged, but nobody has run them on a real machine yet. Treat them as a starting point for testing, not as a supported release. Issues with logs are welcome.

The engine itself is a platform-specific Rust binary downloaded from GitHub Releases; the state engine, launchers and diagnostics are the same Node code on all three.

## 3. Requirements

- Cursor installed and logged in.
- Magpie installed, running, with at least one model or routing group enabled.
- Node 18+ (CI uses Node 24). If Node is missing, `setup.sh` falls back to the bun that ships with Magpie.

## 4. Install

### A. Through Magpie (recommended)

1. Add the plugin — in Magpie under **Plugins**, or:
   ```bash
   magpie plugin add github:Ice0828/grok-build-magpie-bridge
   ```
2. Open **Agents**, switch **Grok Build (Cursor) · Magpie Bridge** on, and pick a model.
3. If Cursor was already running, restart it once so it reloads the proxy and the model list.

Switching the agent on does the rest by itself: downloads and verifies the engine for your platform, creates and trusts a local CA, registers the background service, writes Cursor's proxy settings, and installs the Linux launcher for the Grok Build window. No reboot, no `sudo`.

### B. From a checkout (developers / offline)

```bash
git clone https://github.com/Ice0828/grok-build-magpie-bridge.git
cd grok-build-magpie-bridge
./setup.sh setup        # Linux / macOS
.\setup.ps1 setup       # Windows (or setup.cmd setup)
```

`./setup.sh dev` keeps using the locally built `bin/grok-build-magpie-bridge` instead of downloading a release binary — useful while iterating on `source.patch`.

## 5. Verify

```bash
./setup.sh doctor
```

A healthy install prints one line per subsystem:

```text
[OK] Bridge: state=connected, supervisor=alive, port=listening (http://127.0.0.1:52407)
[OK] CA cert: present, argv.json=ok
[OK] Cursor settings.json: http.proxy=http://127.0.0.1:52407, disableHttp2=true
[OK] Injection: preload=ok, launcher=ok, desktop=managed
[OK] grok-agents: not running (will inherit bridge env on next Grok Build launch)
```

`--json` gives the same data for scripts. On Linux the service should also be active:

```bash
systemctl --user status local.magpie.grok-build-bridge.service
journalctl --user -u local.magpie.grok-build-bridge.service -f
```

## 6. Upgrade, Rename, Uninstall

**Upgrade.** `magpie plugin update`, or re-run `./setup.sh setup`. Old releases are pruned so only the active one stays on disk.

**Runtime paths were renamed in 0.4.0.** Re-running `setup` on an install made under the old names migrates it: it stops and removes the old `local.magpie.cursor-bridge` unit, moves `~/.config/magpie-cursor-bridge` and `~/.local/share/magpie-cursor-bridge` to the new names, then rewrites the CA path in Cursor's `argv.json` and the desktop entry. The CA and the settings journal move with it, so Cursor trust survives and `uninstall` still restores your original `settings.json`.

**Renaming from `magpie-agent-cursor-bridge-linux`.** Both packages register the same agent id (`cursor-bridge`), and Magpie loads only the first one it sees. While the old plugin is installed it logs `agent id "cursor-bridge" is magpie-agent-cursor-bridge-linux's too` and never loads the new one — so the new plugin's setup, and with it the migration, never runs. Remove the old plugin first:

```bash
magpie plugin rm magpie-agent-cursor-bridge-linux
```

Then toggle the agent on again (or restart Magpie) so `setup` runs; it stages the new release, stops the old supervisor, and prunes any leftover legacy directory or `plugins/package.json` entry. Keep in mind that GitHub redirects the old repository to the new name, so `magpie plugin update` on the old entry can install 0.4.0 code *under the old directory name* — two copies of the same version that still collide on the agent id.

**Uninstall.**

```bash
./setup.sh uninstall
```

Stops the service, restores your original `settings.json` values, removes the generated launcher/desktop entry, and deletes staged releases. The local CA and `~/.config/grok-build-magpie-bridge` are kept on purpose — remove them manually if you want a clean slate.

## 7. Commands

`./setup.sh` on Linux/macOS, `setup.ps1` / `setup.cmd` on Windows.

| Command | Description |
| :--- | :--- |
| `setup` | Install or repair: engine, CA, service, Cursor settings, launcher |
| `dev` | Same as `setup`, but prefer the locally built binary |
| `status` | Print `status.json` (state, model, proxy port) |
| `doctor` | Read-only diagnostics for bridge, CA, settings, injection, grok-agents (`--json`) |
| `start` / `stop` / `restart` / `logs` | `systemctl --user` wrappers — **Linux only**; on macOS use `launchctl kickstart` or re-run `setup` |
| `uninstall` | Stop the service, restore settings and launchers, clean staged releases |

## 8. Files

| Path | Purpose |
| :--- | :--- |
| `~/.config/grok-build-magpie-bridge/` | `status.json`, `connection.json`, CA, `settings-journal.json`, logs, `effective.json` |
| `~/.local/share/grok-build-magpie-bridge/releases/<version>/` | Staged release the service runs from |
| `~/.config/systemd/user/local.magpie.grok-build-bridge.service` | Linux unit (regenerated on every `setup`) |
| `~/.local/share/applications/` | Linux desktop entry managed by the plugin |
| `~/Library/LaunchAgents/local.magpie.grok-build-bridge.plist` | macOS LaunchAgent |
| `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\local.magpie.grok-build-bridge.vbs` | Windows startup entry |

## 9. Configuration

The service reads these from its environment:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `CURSOR_BRIDGE_RUN_MODE` | `lite` | `lite` = in-memory SQLite, nothing persisted. Set `default` to keep `data/bridge.db` on disk. |
| `CURSOR_BRIDGE_SUBAGENT_MODE` | `async` | `async` runs the subagent wake-up state machine; `sync` forces sequential execution. |
| `CURSOR_BRIDGE_RELAY_PORT` | `52407` | Port Cursor is pointed at. Falls back to a free port if it is taken; pin it to keep the address stable. |
| `CURSOR_BRIDGE_DEBUG` | unset | `1` writes sanitized lifecycle events to `bridge-debug.log` and enables preload diagnostics. |
| `CURSOR_BRIDGE_RESTART_CURSOR` | unset | `1` restarts Cursor automatically when the proxy address changes. |
| `CURSOR_BRIDGE_LOCAL_BIN` | unset | `1` uses `bin/grok-build-magpie-bridge` from the checkout instead of a release binary. |
| `CURSOR_BRIDGE_DOWNLOAD_URL` | unset | Override the engine download URL (mirror or internal build). |
| `CURSOR_BRIDGE_SETTINGS` | auto-detected | Point at a non-default Cursor `settings.json`. |

Set them for the service through the systemd user manager, not by editing the unit (it is rewritten on every `setup`):

```bash
systemctl --user set-environment CURSOR_BRIDGE_RUN_MODE=default
systemctl --user restart local.magpie.grok-build-bridge.service
```

If you need something persistent and version-proof, use a drop-in, which survives unit regeneration:

```bash
systemctl --user edit local.magpie.grok-build-bridge.service
# adds ~/.config/systemd/user/local.magpie.grok-build-bridge.service.d/override.conf
```

## 10. Troubleshooting

- **Models do not appear in Cursor.** Restart Cursor after enabling the agent; the picker is populated at startup. Then check that `doctor` reports `state=connected` and the expected `http.proxy`.
- **The Grok Build / Molten window ignores the proxy.** It must be started from the generated launcher (app menu entry on Linux, `.app` on macOS, rewritten shortcut on Windows). `doctor` shows `Injection: preload=…, launcher=…` — if either is `missing`, re-run `setup`. Close already-running `grok-agents` processes so the new environment is picked up.
- **Certificate errors inside Cursor.** `doctor` must report `CA cert: present, argv.json=ok`. Re-running `setup` re-issues and re-trusts the CA; `uninstall` does not remove the CA, so a stale cert can also be deleted manually from `~/.config/grok-build-magpie-bridge`.
- **Port already in use.** The relay falls back to a free port and rewrites Cursor's setting. If you pinned `CURSOR_BRIDGE_RELAY_PORT`, free it or change the pin.
- **Logs.** `journalctl --user -u local.magpie.grok-build-bridge.service`, plus `supervisor.log`, `supervisor-error.log` and (with `CURSOR_BRIDGE_DEBUG=1`) `bridge-debug.log` under `~/.config/grok-build-magpie-bridge/`.

## 11. Building And Releasing

All Rust changes live in [source.patch](source.patch) against a pinned `cursor-byok` commit, so the engine is reproducible:

```bash
./scripts/build-native.sh     # Linux / macOS
.\scripts\build-native.ps1    # Windows
npm test
```

The build writes `bin/grok-build-magpie-bridge` (`.exe` on Windows) and records both the engine `--version` and a per-platform SHA-256 in [integrity.json](integrity.json) (`engine_linux_x64`, `engine_darwin_arm64`, …). The build fails if the engine version does not match the pinned `engine_version`.

Releases are tag-driven. `sh scripts/release.sh 0.4.0` bumps `package.json`, `npm-shrinkwrap.json`, `integrity.json` and `CHANGELOG.md`, runs the tests, commits and tags. Pushing the tag starts the CI matrix (Linux x64/arm64, macOS arm64/x64, Windows x64/arm64); the `release` job uploads a **draft** release, downloads every asset back, checks it against `SHA256SUMS`, runs `--version` on the Linux x64 binary, and only then flips the release to published.

To verify a manual download:

```bash
sha256sum -c SHA256SUMS
```

## 12. Limitations

The bridge is a local MITM proxy for the Cursor process tree, and the Grok Build window only joins it through the generated launcher. The reason is upstream: Cursor's `agent-host-daemon` creates its backend transport with `new http.Agent(...)`, which does not inherit the `proxyEnv` that `NODE_USE_ENV_PROXY=1` sets on Node's global agent, so environment variables alone are not enough for that window.

Removing the launcher means teaching the Rust engine to carry `AgentService/Run` over HTTP/2 and dropping `cursor.general.disableHttp2`, so the daemon's own HTTP/2 transport (which does support a proxy router) is used. That is the planned Phase 2 and it is not implemented yet; until then the launcher stays.

## 13. Acknowledgements

1. **Native protocol core**: [leookun/cursor-byok](https://github.com/leookun/cursor-byok) (v1.0.1) — TLS interception and Cursor protocol decoding.
2. **Plugin architecture**: [nodlles/magpie-agent-cursor-bridge](https://github.com/nodlles/magpie-agent-cursor-bridge) (v0.2.2) — the original Magpie agent plugin and sync channel.
3. **Feature ideas**: [kingchen95272025/magpie-agent-cursor-bridge-enhanced](https://github.com/kingchen95272025/magpie-agent-cursor-bridge-enhanced) — subagent completion state machine and in-memory SQLite design.

## 14. License And Disclaimer

MIT — see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

This project is for personal research on local loopback protocol translation. It does not modify Cursor's binaries and does not bypass authentication or licensing. You are responsible for complying with the terms of service and billing rules of Cursor and of the model providers behind your Magpie gateway.
