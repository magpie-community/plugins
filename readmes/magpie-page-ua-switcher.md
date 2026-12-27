# magpie-ua-switcher

Switch the **User-Agent (and companion identity headers) that [magpie](https://github.com/yetone/magpie) sends upstream**: present yourself as Codex CLI, pi, ZCode, opencode, Antigravity Hub, or your own custom client — one click, no magpie restart.

## Why two mechanisms

magpie has two upstream paths, and this plugin covers both:

1. **Native providers** (API-key entries in `providers.json`, e.g. relay stations — fetched by magpie's Go side): on every switch the plugin writes the resolved headers into each provider's `headers` field. Model-specific headers and client headers explicitly selected by `passHeaders` can take precedence. Header names are matched case-insensitively. Switching to `off` restores overwritten values immediately while the current value still matches what the plugin wrote; later manual edits are preserved. Restoring on plugin exit/disable is best-effort (a force-kill after timeout or a crash skips exit handlers, leaving headers until switched to `off` or cleaned manually).
2. **Plugin-host providers** (declared by other plugins such as `kiro`, `cursor`, `opencode-go`, or `opencode-zcode-auth`): untouched by the global profile; rewritten per request through the `chat.headers` hook only when explicitly named in `providerOverrides`, which wins over every other header source.

Protocol-aware: the plugin detects the wire protocol (`anthropic` / `openai-responses`) per request and only attaches protocol-appropriate companion headers (`OpenAI-Beta: responses=experimental`, `originator` for responses).

## Install

Search **UA Switcher** / **ua-switcher** in Magpie's plugin market (published on npm as `magpie-page-ua-switcher`), or install from the command line:

```bash
magpie plugin add magpie-page-ua-switcher
```

From the GitHub repo, alternatively:

```bash
magpie plugin add github:dawn1095/magpie-plugins
```

`plugin add` tells the running magpie to reload its plugin host — no app restart needed. Port handling is self-healing: on a conflict the plugin defers to another healthy instance of itself if one answers, keeps retrying, and the request hook re-attempts the bind if needed.

If the older community build (`@magpie-community/page-ua-switcher`) is still installed, remove it first so only one copy serves port 3426:

```bash
magpie plugin rm @magpie-community/page-ua-switcher
```

## Appearance

The control page follows the macOS/Windows light and dark appearance automatically: standalone, it uses `prefers-color-scheme` (the OS setting); inside a Magpie window it follows the window theme Magpie reports (`hello` + `theme` events), which is the system appearance unless Magpie's own theme is pinned. The toolbar button cycles 跟随系统 → 浅色 → 深色 and remembers the choice in `localStorage` (inside Magpie's sandboxed page frame the choice lasts for the open page).

## Switch profiles

**Embedded Magpie page** — open **身份伪装 / UA Switcher** in Magpie's sidebar. Docker users can load and save through their existing Magpie web page using its service proxy, without exposing port 3426 or opening a separate control-page tunnel.

**Standalone page** — <http://127.0.0.1:3426> remains available. Managed installs use the Magpie plugin's `port` option, defaulting to 3426. To choose a port, set `{"port":12345}` in that plugin's `options` in `plugins.json`. Both entry points switch profiles by clicking a card and edit everything else inline (saved hot, into the same config file):

- **Version pins**: one input per client version — leave empty to follow the auto-update, type a version to pin it
- **Exclusions**: add/remove providers that are never rewritten
- **Per-provider overrides**: a dropdown per provider (follow global / off / any profile)
- **Custom profiles**: create / edit / delete (UA plus `any` / `anthropic` / `openai` header groups, one `key: value` per line)

### TRAE 429 protection

TRAE rate-limits accounts it sees calling from a non-TRAE IDE or a VSCode extension other than its own (HTTP 429, often TRAE code 4011; `@magpie-community/opencode-trae-auth` reports it as a rate-limit error). Two built-in profiles keep a TRAE client identity, both using the official `TraeClient/TTNet` User-Agent:

- `trae` — **TRAE IDE** 3.4.44 (20261222): `x-app-version` / `x-ide-version` / `x-app-version-code` / `x-ide-version-code` / `x-ide-version-type`, `package-type: stable_cn`, `x-app-id`, device/OS headers, `x-user-region: CN` and the v5 agent trace headers. The version can be pinned in `versions.trae`.
- `trae-vscode` — **TRAE VSCode extension** (`MarsCode.marscode-extension` 1.7.21): `x-plugin-channel: vscode` and `x-ide-version-code: 1007021`.

TRAE providers (`trae`, `trae-cn`, `trae-global`, or any provider whose base URL targets `trae.cn` / `trae.com.cn` / `trae.ai` / `mchost.guru`) are isolated from the global profile whenever it is not `off`: they always get the `trae` identity instead of the global profile's OpenCode/Codex/ZCode headers, and leftover foreign identity headers on them (`x-opencode-*`, `x-session-affinity`, `x-session-id: ses_…`, `originator: codex_cli_rs`, foreign User-Agent / HTTP-Referer / X-Title, ZCode tags) are removed. Use `providerOverrides` to pick `trae-vscode`, another profile, or `"off"` for one TRAE provider, or add it to `excludeProviders`. Setting the global profile to `off` leaves TRAE providers untouched, as before.

Caveat: the identity is applied through magpie's provider headers and the `chat.headers` hook (when overridden). Providers that build their own upstream headers inside a plugin (such as `@magpie-community/opencode-trae-auth`, which speaks TRAE CN's 3.4.44 v5 protocol since 0.2.98) keep their own wire headers; for those, update that plugin and wait out TRAE-side rate limits. Accounts already flagged by TRAE may still see 429 until the limit resets.

**curl**:

```bash
curl -X POST -H "Content-Type: application/json" http://127.0.0.1:3426/set/codex        # Codex CLI
curl -X POST -H "Content-Type: application/json" http://127.0.0.1:3426/set/pi           # pi
curl -X POST -H "Content-Type: application/json" http://127.0.0.1:3426/set/zcode        # ZCode client
curl -X POST -H "Content-Type: application/json" http://127.0.0.1:3426/set/opencode     # opencode
curl -X POST -H "Content-Type: application/json" http://127.0.0.1:3426/set/antigravity  # Antigravity Hub
curl -X POST -H "Content-Type: application/json" http://127.0.0.1:3426/set/off          # off — stop rewriting
curl http://127.0.0.1:3426/state                                                        # current state
curl -X POST http://127.0.0.1:3426/config -H "content-type: application/json" \
  -d '{"excludeProviders":["zcode"],"versions":{"codex":"0.170.0"}}'                   # scripted edits
```

## Built-in profiles

The OS segment of codex/pi/antigravity UAs is generated from the machine the plugin runs on, matching what the real clients do. Versions resolve in layers: **built-in defaults < the local Antigravity install (antigravity only) < values fetched from npm (codex) < a hand pin in the config's `versions` field**.

| id | User-Agent | companion headers |
|---|---|---|
| `codex` | `codex_cli_rs/0.164.0 (Windows 10.0.19045; x86_64) WindowsTerminal` | `originator: codex_cli_rs`, session fingerprint `x-codex-window-id` and `session-id`; on the responses wire also `OpenAI-Beta: responses=experimental` |
| `pi` | `pi/1.7.0 (win32; node/v22.14.0; x64)` | `originator: pi`; on the responses wire also `OpenAI-Beta: responses=experimental` |
| `zcode` | `ZCode/3.16.3 ai-sdk/anthropic/3.0.81` | `HTTP-Referer`, `X-ZCode-*` |
| `opencode` | `opencode/latest/2.4.2/cli` | `HTTP-Referer: https://opencode.ai/`, `X-Title`/`X-Source: opencode`, v2 session headers `x-opencode-session-id`/`x-opencode-session`/`x-opencode-client`/`X-Session-Id`/`x-session-affinity` |
| `antigravity` | `antigravity/hub/2.26.0 (aidev_client; os_type=windows; arch=amd64)` | none (the real Hub sends only its UA); `; cl=…` only for known builds |
| `off` | no rewrite | stops rewriting UA/headers and restores Magpie defaults |

## Configuration (`ua-switcher.json`)

```json
{
  "profile": "off",
  "excludeProviders": ["zcode"],
  "providerOverrides": {},
  "port": 3426,
  "log": "change",
  "autoVersions": true,
  "updateEveryHours": 24,
  "registry": null,
  "versions": {},
  "profiles": {}
}
```

- `profile` — the global profile (what the web page and curl change).
- `excludeProviders` — providers never rewritten. `zcode` is excluded by default: Z.ai requires the ZCode client identity.
- `providerOverrides` — per-provider overrides, e.g. `{"newapi": "codex"}` (also required to rewrite plugin-host providers via `chat.headers`).
- `port` — web listener port. Managed installs synchronize it from Magpie plugin `options.port`, defaulting to 3426.
- `log` — `change` (default, one line when the effective profile changes) | `always` | `off`.
- `autoVersions` / `updateEveryHours` / `registry` — npm auto-update for `codex` (`@openai/codex`): on/off, fetch interval in hours, optional custom registry tried first.
- `versions` — hand pins, e.g. `{"codex": "0.170.0"}`; always beats a fetched value.
- `profiles` — custom profiles, merged over the built-ins.
- `applied` / `appliedHeaders` / `sessionIds` — internal bookkeeping.
- `overwriteUserHeaders` — default `false`. Global profile switches skip providers that already define colliding user headers (such as a custom `User-Agent`), unless overridden per provider in `providerOverrides` or this option is enabled.

### Network access

When `autoVersions` is `true` (default), the plugin sends `GET` requests at most once every `updateEveryHours` (default `24`) to `https://registry.npmjs.org` (falling back to `https://registry.npmmirror.com`) to check the latest `@openai/codex` version. Set `"autoVersions": false` in `ua-switcher.json` (or disable it via `/config`) to turn off outbound requests, or set `"registry"` to point to a custom mirror.

### Where the files are

The plugin reads `providers.json` and keeps `ua-switcher.json` (and `-versions.json`) in magpie's own config directory (`input.directory`, else `$XDG_CONFIG_HOME/magpie`, else `~/.config/magpie`). Set `UA_SWITCHER_PROVIDERS` and `UA_SWITCHER_CONFIG` to override.

## Known limits

- The `chat.headers` hook can add and override headers but not remove them (the native-provider path has no such limit).
- The zcode provider's Start Plan (`-Trial`/gift) models rebuild their headers entirely; the switcher cannot (and should not) change their identity.
- Only magpie → upstream headers change; what your agent sends to magpie is untouched.
- The web page binds `127.0.0.1` only.

## License

MIT — see [LICENSE](LICENSE).
