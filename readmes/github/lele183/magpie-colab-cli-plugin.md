<img src="assets/icon.svg" width="64" height="64" alt="">

# Colab CLI accounts for Magpie

[简体中文](README.zh-CN.md)

A Magpie community plugin that monitors multiple isolated Google Colab CLI profiles and routes work to a healthy account. It reports **Compute Units (CU)** per account, skips exhausted profiles, applies cooldowns after quota/authentication/service failures, and keeps a bounded event log.

The plugin exposes **compute tools**, plus a `colab-cli` account provider for quota reporting. Colab is not a language-model API: the provider deliberately advertises no chat models. Routing can keep the last successful account, prefer the highest available CU balance, or rotate healthy accounts.

Execution is disabled by default (`allowExecution: false`), and the optional Multi-Account Colab Console tools and background daemon also default to off (`enableConsoleTools: false`, `autoStartConsole: false`). The default CLI tools only query CU status or execute code on **existing named sessions**; they never create runtimes or allocate GPUs. When you explicitly launch or opt into the Colab Console, it adds live multi-account monitoring, 4-minute dual-state WebSocket keepalive, and an optional GPU sniper queue.

## Requirements

- Node.js 22+ for development/tests; Magpie runs the plugin in its own Bun host.
- Magpie with v1 plugin factories, JSON Schema tools and `auth.usage`. Verified locally with **Magpie 0.1.4685**, November 23, 2026.
- Windows PowerShell validation uses Node.js **22.19.0** and the installed **Magpie 0.1.4682**. Windows profiles require an NTFS directory owned by the current user; Windows PowerShell validates its ACL. New directories receive a private ACL, and existing directories granting other identities access are rejected (SYSTEM and Administrators are allowed). POSIX profiles retain the `0700` check.
- For real use, Google's [`colab` CLI](https://github.com/googlecolab/google-colab-cli), with `--auth`, `--config`, `usage` and `exec --session`. The locally installed WSL **0.7.4** supports `adc` and `oauth2`; its help and authentication source were inspected without accessing credentials or Google.
- Operator-created, separate ADC or OAuth2 sign-ins for each profile. The plugin never opens or parses credential files; the official CLI authenticates its own requests when an operator subsequently uses it.

There are no npm dependencies or installation scripts. No credentials are required to install the plugin, run the mock tests or inspect cached status.

**Windows → WSL:** Windows Magpie can use `wsl.exe` to run a Linux Colab CLI. Configure `wsl` rather than pointing `colabExecutable` at `wsl.exe`. Each account receives its own Linux HOME, XDG directories, ADC path and session file. See [examples/options.wsl.json](examples/options.wsl.json) and the [installation and account enrollment guide (Chinese)](docs/INSTALL-AND-ACCEPTANCE.zh-CN.md). WSL mock execution is verified; authenticated Google acceptance remains operator-controlled.

## Local installation

From this repository:

```sh
npm test
npm run check
magpie plugin add "$PWD"
magpie plugin options "$PWD" "$(cat examples/options.json)"
magpie plugin list --json
```

Before setting options, edit the **nonsecret** example to give every profile a writable absolute home directory. `/srv/magpie-colab/accounts/...` is an example, not a directory the installation creates. You may use private subdirectories of your own home. Existing profile directories must belong to the current user and have mode `0700` on POSIX or a private ACL on Windows; profiles must not overlap or use symlinked directory components.

Keep the local source directory in place. Magpie supports a local package directory, and the entry imports the accompanying `src/` files. The installed tool names are:

- `magpie-colab-cli-plugin_status`
- `magpie-colab-cli-plugin_execute`

These names were confirmed with the real Magpie loader. The prefix follows the package name.

For native Windows mode, use fully qualified profile paths such as `C:\\ColabProfiles\\research-a` in JSON. Use a native executable or an absolute JavaScript entry point for `colabExecutable`; `.cmd`/`.bat` wrappers are explicitly rejected. JavaScript entries run through the host's Node/Bun executable, so the tests do not depend on POSIX executable bits or shebang support. In WSL mode, use Linux absolute paths exclusively; account homes default to `<wsl.profilesRoot>/<id>`.

## Prepare accounts explicitly

The default `colabAuth: "adc"` sets an explicit per-profile `GOOGLE_APPLICATION_CREDENTIALS` path. During execution, `CLOUDSDK_CONFIG` points to `.config/gcloud-runtime`, while the explicit ADC remains under `.config/gcloud`. These paths must differ: Google Auth special-cases the SDK-default ADC path and can fall back to machine credentials when it is missing. With a distinct explicit path, missing ADC fails before fallback discovery.

For the installed Colab CLI 0.7.4, `colabAuth: "oauth2"` instead selects its HOME-based token storage. It is not the keyring-based OAuth implementation described in the earlier pinned research. Each profile uses its own `.config/colab-cli/token.json`; do not copy credentials from the ordinary HOME or rotate a shared file. A missing OAuth2 credential file returns an authentication error before CLI dispatch. Existing credentials are handled by the official CLI; expired/revoked credentials may require manual reauthentication.

WSL subprocesses run through `wsl.exe --exec` with `/usr/bin/env -i`, a fixed Linux PATH and isolated directories. The only shell invocation is a constant directory-preparation script with paths passed as separate arguments. It verifies directory ownership, `0700`, symlink-free ancestors and that the profile does not contain the real WSL user's home. Profiles must be below `wsl.profilesRoot` on the Linux filesystem, outside `/mnt`. No `COLAB_CLI_*` storage override was found in the installed 0.7.4 source; HOME and `--config` are used instead. GNU `timeout` bounds the Linux CLI even if the Windows launcher is stopped; cancelling a client still does not prove remote code stopped.

An operator can prepare an individual profile outside this plugin. The following example is **manual setup**, opens Google's sign-in flow, and must be repeated with a different directory and Google account:

```sh
profile_home=/srv/magpie-colab/accounts/research-a
install -d -m 700 "$profile_home" "$profile_home/.config" "$profile_home/.config/gcloud"
env -i PATH="$PATH" HOME="$profile_home" \
  XDG_CONFIG_HOME="$profile_home/.config" \
  CLOUDSDK_CONFIG="$profile_home/.config/gcloud" \
  gcloud auth application-default login \
  --scopes=openid,https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/userinfo.email,https://www.googleapis.com/auth/colaboratory
```

Do not paste Google tokens into Magpie or put them in plugin options. The operator is responsible for signing each profile into the intended distinct Google account. The plugin does not read credentials to confirm Google identities.

For each configured profile, register its **nonsecret ID**:

```sh
magpie plugin login colab-cli
# Enter research-a when prompted.
magpie plugin login colab-cli
# Enter research-b when prompted.
magpie quota colab-cli --json
```

The host's OAuth hook is used only to store multiple profile references. It returns the profile ID with empty access/refresh fields; it does not implement or initiate Google OAuth. Google sign-in remains with `gcloud`/Colab. Magpie's subscription account discovery must be enabled for quota cards; `MAGPIE_NO_ACCOUNTS=1` also hides plugin subscription quotas.

## Inspect CU and account health

With a Magpie gateway serving the plugin:

```sh
magpie tool magpie-colab-cli-plugin_status --json
magpie tool magpie-colab-cli-plugin_status --refresh true --json
```

Cached status performs no subprocess or network calls. Refresh runs only `colab ... usage`, with bounded parallelism, and respects existing cooldowns. `auth.usage` also refreshes an individual profile on demand. There is no permanent background polling loop.

The adapter parses Google's actual human-readable output:

```text
Current balance: 25.00 compute units
Usage rate: 1.00/hr
Active assignments: 1
```

Status includes each profile's balance, consumption rate, active assignments, check time, availability, stale flag, failure category, cooldown expiry, successful executions and failures. It also includes:

- `currentAccount`: last successful profile.
- `routing`: active selection strategy.
- `totalKnownComputeUnits`: last known CU sum, including stale or cooling profiles. It is not a guaranteed usable balance.
- `availableComputeUnits`: fresh balances of healthy profiles that exceed the reserve.
- `unknownAccounts`: profiles with no balance observation.
- `events`: the latest 100 selection, attempt, cooldown and recovery events, with sequence numbers.

Unknown quota is never replaced with a fictional balance or entitlement. CU is a remaining credit balance, not a percentage or a known total allowance. Magpie may fill its generic `used`/`remaining` defaults; use `windows[].balance`, `unit: "CU"` and `display` for this service.

## Execute and fail over

An operator must first prepare an existing session with the **same local session name in each participating profile**, and explicitly set `allowExecution: true` in plugin options after approving runtime use. Session provisioning is intentionally outside the plugin. Reload/restart the gateway after changing options if it has not reloaded the plugin.

Example tool arguments:

```json
{
  "session": "prepared-session",
  "code": "print(sum(range(10)))",
  "replaySafe": true
}
```

Or through a running Magpie gateway:

```sh
magpie tool magpie-colab-cli-plugin_execute \
  --session prepared-session \
  --code 'print(sum(range(10)))' \
  --replaySafe true --json
```

Routing behavior:

1. Query fresh-enough CU readings; skip profiles with unknown quota, CU at/below `minComputeUnits`, or an active cooldown.
2. Select using `routing`: `sticky` retains the last success; `highest-cu` sorts eligible accounts by cached fresh CU descending and rotates ties after the last success; `round-robin` starts after the last success. Initial ties use configured order.
3. After quota/429, authentication or transient service errors, cool the profile and try the next healthy one **only if `replaySafe: true`**. Each profile is attempted at most once per request.
4. After cooldown expiry, a successful CU probe makes the profile healthy again. Forced refresh does not bypass the rest period. A recovered profile participates in the configured strategy again.
5. Return the chosen profile, attempts and stdout; if all profiles are unavailable, return an `error`, attempted profiles and the status snapshot.

Preflight failure before code dispatch can switch accounts without replay permission. After dispatch, a failed process or timeout cannot prove that remote execution never started. `replaySafe` defaults to `false`; it must only be set for idempotent code that can safely run again. Python/program errors stop the request and do not mark the account as quota-exhausted. Ordinary CLI failures are surfaced through Magpie's tool-error handling.

Failover executes the submitted code afresh on another profile's prepared runtime. It does not migrate memory, notebook state, files, GPUs or checkpoints, and does not guarantee exactly-once execution. Code is sent through stdin, never through a local code-file argument or a shell. Successful stdout is returned as requested; avoid printing sensitive remote data.

## Multi-Account Colab Console & Magpie Native Page (Opt-in)

In addition to the isolated CLI routing tools, this package ships a standalone, zero-dependency **Multi-Account Colab Console** that can run independently (`npm run console`), connect via Stdio MCP (`npm run mcp`), or appear directly inside Magpie's client sidebar via `magpie.page` ([`ui/magpie-bootstrap.html`](ui/magpie-bootstrap.html)):

- **Multi-account OAuth discovery & atomic refresh (`src/console/token-store.mjs`)**: Automatically discovers local `colab-cli` accounts (native Linux `~/.config/colab-cli` and Windows → WSL auto-detection) and refreshes OAuth tokens atomically without ever logging or exposing credentials.
- **Direct Colab tunnel & Jupyter Proxy monitoring (`src/console/colab-api.mjs`)**: Queries official `https://colab.research.google.com/tun/m/*` endpoints (`ccu-info`, `assignments`, XSRF `assign`/`unassign`) plus live Jupyter Proxy RAM/VRAM utilization and idle countdowns.
- **4-minute dual-state WebSocket keepalive**: Sends silent execution when a kernel is `idle` and lightweight `kernel_info_request` probes when `busy`, keeping active runtimes alive without interrupting running jobs.
- **GPU sniper queue (`src/console/manager.mjs`)**: Supports `auto` highest-CU account selection and HTTP 429 exponential backoff.
- **Zero-dependency no-TUN proxy engine (`src/console/proxy.mjs`, `src/console/proxy-detect.mjs`)**: Supports HTTP/HTTPS/SOCKS5 and WebSocket tunneling with smart external proxy detection and fallback.
- **Standalone Web UI & `bridge.json` MCP decoupling (`src/console/server.mjs`, `src/console/mcp-server.mjs`)**: Real-time SSE web dashboard (default `http://127.0.0.1:17865`) and Stdio MCP bridge.

```sh
# Start standalone Web console (default http://127.0.0.1:17865)
npm run console

# Start standalone Stdio MCP server (auto-connects via bridge.json when console daemon is running)
npm run mcp
```

Inside Magpie, `autoStartConsole` and `enableConsoleTools` both default to **`false`**. Enable `autoStartConsole: true` to have Magpie's sidebar **Colab Console** page auto-start the local service on `consolePort` (`17865`), and enable `enableConsoleTools: true` to expose the console MCP tools (`console_overview`, `console_specs`, `sniper_start`, `sniper_status`, `sniper_stop`, `runtime_keepalive`, `runtime_delete`) directly through Magpie.

## Options

See [examples/options.json](examples/options.json). Unknown fields are rejected, including credentials.

| Option | Default | Meaning |
|---|---|---|
| `accounts` | `[]` | Up to 32 ordered `{id, home}` profiles; IDs are unique lowercase names |
| `colabExecutable` | `colab` | Executable resolved through `PATH`, or an absolute executable path |
| `wsl` | absent | `{distribution, executable, profilesRoot, user?}`; Linux absolute paths, mutually exclusive with explicit `colabExecutable` |
| `colabAuth` | `adc` | `adc` or `oauth2`; must match how profiles were enrolled |
| `routing` | `sticky` | `sticky`, `highest-cu` or `round-robin` |
| `allowExecution` | `false` | Operator permission to execute on existing runtimes |
| `minComputeUnits` | `0` | Only route when the observed balance is strictly greater |
| `pollIntervalMs` | `30000` | Demand-driven usage cache TTL; `0` disables caching |
| `probeTimeoutMs` | `8000` | Deadline per usage subprocess, at most 45000 |
| `executionTimeoutMs` | `30000` | Deadline per execution subprocess, at most 45000 |
| `pollConcurrency` | `4` | Parallel usage queries, from 1 to 8 |
| `cooldownMs` | `30000` | Service/unknown usage failure rest period |
| `quotaCooldownMs` | `300000` | Exhausted CU/rate-limit rest period |
| `authCooldownMs` | `900000` | Authentication failure rest period |
| `maxCooldownMs` | `86400000` | Maximum rest including `Retry-After`; must cover all base cooldowns |
| `enableConsoleTools` | `false` | Opt-in exposure of Colab Console tools (`console_overview`, `sniper_*`, `runtime_*`) in Magpie |
| `autoStartConsole` | `false` | Opt-in automatic startup of the local Colab Console HTTP/SSE server for Magpie's sidebar page |
| `consolePort` | `17865` | Local loopback port (`1024`–`65535`) for the Colab Console service (`magpie.page.service`) |
| `consoleBridgePath` | `""` | Optional custom path to `bridge.json` for connecting to an external Colab Console daemon |

All durations are integer milliseconds. Each hook call gets an overall 50-second budget, beneath Magpie's documented one-minute hook deadline. Execution is serialized within the plugin process; probes are deduplicated per profile. Cooldowns, sticky selection and events live in memory in a single plugin-host process. Restarting the host resets them; separate CLI/host processes do not coordinate state.

Zero paid CU is intentionally ineligible, including accounts that might still have access to a free CPU runtime. The CLI's two-decimal display is the adapter's measurement precision.

Tools operate over the configured account group. Magpie's language-model routing groups and per-model account allowlists do not scope these compute-tool calls. On shared gateways, use tool access controls or a separate gateway/configuration for each permitted group.

## Verify without Google credentials

```sh
npm test
npm run check
npm run test:coverage
npm pack --dry-run
# Optional: requires Magpie and allows downloading its Bun host.
npm run test:magpie
```

On Windows, opt into the real WSL mock bridge and the installed Magpie → WSL smoke:

```powershell
$env:MAGPIE_TEST_WSL = "Ubuntu"
npm test
npm run test:magpie
```

These checks create private temporary Linux profiles and a fake executable under `/tmp`; they use no Google credentials or runtime. Without that environment variable, the real WSL integration case is skipped. The normal Windows/native mock tests still run.

Unit and subprocess tests use mocks or a fake CLI; no Google service, credential file or runtime is accessed. Scenarios cover CU aggregation, polling concurrency/cache, zero/negative/unknown balances, quota/auth/transient failover, rest/recovery, sticky selection, replay permission, cancellations, timeouts, output caps, process isolation and stale-probe races.

The optional host smoke creates and removes a temporary `HOME` and config, installs this local package there, registers two synthetic profiles, and verifies both quota rows using only the fake CLI. It does not modify your normal Magpie installation data. The script invokes the host's ordinary quota loader against an otherwise empty temporary home; all account data there was generated by the test.

On Windows the smoke also redirects `USERPROFILE`, `APPDATA`, `LOCALAPPDATA` and temporary directories, uses the installed console launcher (`magpie.com`), and tests paths containing spaces. It starts a temporary gateway on a dedicated loopback port, invokes refreshed and cached status through the real Magpie tool command, then stops that gateway and removes the temporary data. Set `MAGPIE_TEST_EXECUTABLE` to an absolute host executable path if Magpie is not on `PATH`. First use may download Magpie's Bun host into the temporary cache. Colab subprocesses also receive profile-specific native Windows home, app-data and temporary paths; only `PATH` and the Windows system directory are retained from the parent environment.

See [design and compatibility evidence](docs/RESEARCH.md), [validation](docs/VALIDATION.md) and [community submission checklist](docs/SUBMISSION.md).

## License & Contributing

MIT licensed; see [LICENSE](LICENSE) and [NOTICE](NOTICE). Contributions and bug reports are welcome at [github.com/lele183/magpie-colab-cli-plugin](https://github.com/lele183/magpie-colab-cli-plugin).

## Credits & Acknowledgments

Special thanks to **[`cyscjl/agy-colab-panel`](https://github.com/cyscjl/agy-colab-panel)** (MIT License):

- `src/console/proxy.mjs` and `src/console/proxy-detect.mjs` are ported and adapted from `cyscjl/agy-colab-panel` under the MIT License (see [NOTICE](NOTICE) for full license and attribution).
- Core architectural designs in the Multi-Account Colab Console — including the 4-minute dual-state WebSocket keepalive (`idle` silent execute / `busy` `kernel_info_request`), Jupyter Proxy real-time RAM/VRAM and idle-countdown monitoring, GPU sniper HTTP 429 exponential backoff, and `bridge.json` MCP decoupling — are deeply inspired by `cyscjl/agy-colab-panel`.
