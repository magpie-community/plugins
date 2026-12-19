# fufu-magpie

A [Magpie](https://usemagpie.ai) **connect-only agent plugin** for **[FuFuCode](https://github.com/iron-water/FuFuCode)** (covering **FuFuCode Desktop App**, **FUI on Windows**, and **FUI on Chrix Linux guests**, which share the same FUMO core and Magpie gateway configuration).

Magpie's Agents page and CLI use this plugin to connect FuFuCode to your Magpie gateway, keep its model catalog synced, and optionally manage the default thinking level — while letting you switch models freely inside FuFuCode without losing Magpie's connected status.

## Install

From Magpie **Plugins → Discover → Unofficial · GitHub**, or:

```powershell
magpie plugin add github:iron-water/fufu-magpie
```

Then turn **FuFuCode** on in Magpie's Agents page (or via CLI):

```powershell
magpie fufucode magpie
# aliases also work:
magpie fui magpie
magpie fufu magpie
magpie fumo magpie
```

Start FuFuCode Desktop App, Windows `fui`, or Chrix terminal `fui` normally and pick any Magpie model inside FuFuCode.

## Package

- Plugin name: `fufu-magpie`
- Agent id: `fufucode`
- Display name: `FuFuCode`
- Aliases: `fui`, `fufu`, `fumo`, `fufucode-app`
- Detection: `bin: "fufucode"` and `dir: "$LOCALAPPDATA/FuFuCode"` (detects Desktop App and FUI installations alike)
- Windows config: `$LOCALAPPDATA/FuFuCode/settings.json`
- Chrix projection: `$LOCALAPPDATA/FuFuCode/chrix-magpie-sync.json` (written by companion runtime `index.mjs` + `chrix-sync.mjs`)
- Format: `json`
- Mode: connect-only (`agent.model` intentionally omitted so switching models inside FuFuCode never causes Magpie to mark FuFuCode as disconnected)
- Settings: `thinking` (`thinkingLevel`: `off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max` / `ultra` / `persistent`)
- Magpie manifest: `"magpie": { "agent": "./fufucode.agent.js" }` + `"main": "./index.mjs"` (companion runtime returning `{}` so the plugin remains strictly an Agent plugin)

`connect()` writes dotted JSON paths under `endpoint` (`endpoint.providerName`, `endpoint.baseUrl`, `endpoint.apiKeyEnvironmentVariable`, `endpoint.models`, `endpoint.api`) plus `version: 1`:

- `version`: `1`, so a newly created FuFuCode settings file is not read as its legacy v0 format
- `endpoint.providerName`: `Magpie`
- `endpoint.baseUrl`: `gateway.v1`
- `endpoint.apiKeyEnvironmentVariable`: `MAGPIE_API_KEY`
- `endpoint.models`: every Magpie model id offered to FuFuCode
- `endpoint.api`: `openai-completions`

`connect()` intentionally omits `selectedModel` and `endpoint.modelId`, and uses dotted key paths so Magpie refreshes only the gateway fields without clobbering the model you picked inside FuFuCode.

The plugin has no launch wrapper and never writes API keys into `settings.json`. Start FuFuCode Desktop App or `fui` normally: both read the shared `settings.json`; when it points at a same-machine loopback Magpie gateway (or `http://host.chrix.internal:<port>/v1` on Linux inside Chrix) and no explicit `MAGPIE_API_KEY` is stored, FuFuCode uses Magpie's documented local gateway key (`magpie-fufucode`) so usage from App, Windows FUI, and FUI on Chrix is attributed to `fufucode` without shell wrappers or environment injection.

## FUI on Chrix sync

On Windows, the companion runtime (`index.mjs` + `chrix-sync.mjs`) watches `%LOCALAPPDATA%\FuFuCode\settings.json` and keeps Chrix Linux guests in sync via two complementary paths:

1. **Sanitized host projection (`%LOCALAPPDATA%\FuFuCode\chrix-magpie-sync.json`)**: rewrites loopback `baseUrl` (`127.0.0.1` / `localhost` / `[::1]`) to `host.chrix.internal`, strips secrets/`selectedModel`/`endpoint.modelId`, and removes the file if FuFuCode is disconnected from Magpie. `chrix-terminal.ps1` automatically merges this projection into the guest's `~/.local/share/FuFuCode/settings.json` (`0600`) on launch/attach (covers stopped VMs and elevated terminals).
2. **Live push to running networked Chrix VMs**: when `chrix.exe` is available, pushes the same non-secret Magpie endpoint & model catalog into reachable running networked Chrix environments without overwriting guest `selectedModel`, `endpoint.modelId`, or any non-Magpie guest provider.

## Limitations

The Windows agent target uses `$LOCALAPPDATA/FuFuCode/settings.json`. It does not follow:

- custom `FUFUCODE_DATA_ROOT` or `--app-data` / `--data-root` overrides;
- FUI's presentation-only `<data root>/fui/settings.json`;
- offline Chrix guests (`--offline` cannot reach `host.chrix.internal`).

Remote Magpie gateways still require a real key in Windows Credential Manager or in `MAGPIE_API_KEY`; the local fallback is never sent to a remote endpoint.

## Test

From this directory:

```powershell
node --test
```

The package is self-contained and has no npm dependencies.

## License

APACHE2.0NC-1.0 — see [LICENSE](LICENSE) (https://github.com/tacticodotai/apache2.0nc).
