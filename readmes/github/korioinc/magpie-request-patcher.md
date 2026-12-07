# Request Patcher

A Magpie plugin for customizing outgoing request payloads.
Manage request settings from one page, with controls organized by feature.
More input customization controls are planned.

Open **Request Patcher** from your Magpie menu.

## Installation

Requires a Magpie version that supports middleware and plugin pages. No build step or runtime dependencies are required.
Install locally from the repository root:

```sh
magpie plugin add "$(pwd)"
magpie plugin on "$(pwd)"
```

Open **Request Patcher** in Magpie’s menu to configure the available controls.
The plugin itself must also be enabled in Magpie.

## Usage

Choose a section and adjust its settings. Changes save automatically and apply to subsequent requests after saving.
The summary shows the last confirmed settings. If a save cannot be confirmed, retry or use **Load saved** to discard unsaved changes.

## Current controls

### Codex Service Tier

- Fills in a missing `service_tier` for matching GPT requests.
- **ON/OFF**: Controls this section and defaults to ON. OFF preserves the client request unchanged, including any existing `service_tier`.
- **Fast** (default): Adds `service_tier: "priority"` when the field is missing.
- **Ultrafast**: Adds `service_tier: "ultrafast"` when selected and the field is missing.
- You can select a tier for later while patching is OFF.

Applies when either the client’s model name or the provider’s resolved model name starts with `gpt-`.
Provider prefixes such as `codex/gpt-5-codex` and aliases that resolve to GPT models are supported.
Only `chat` and `responses` protocols are handled. ON fills in a missing `service_tier`.
If the request already contains `service_tier`, its value is preserved, including `null` or an empty string.
Unsupported protocols, unsupported models, and invalid settings leave requests unchanged.

Providers may reject unsupported tiers. Processing speed is not guaranteed.
Magpie’s built-in group Fast rules run after the middleware and can override the patched value.
The saved setting does not indicate the provider’s actual processing result.

### Codex Cyber Access

- Fills in a missing `access_programs.cyber` for matching GPT requests.
- **ON/OFF**: Controls this section and defaults to OFF. OFF leaves requests and any existing `access_programs` unchanged.
- **Standard** (default): Adds `access_programs.cyber: "standard"` when `cyber` is missing.
- **Daybreak Blue**: Adds `access_programs.cyber: "daybreak_blue"` when selected and `cyber` is missing.
- **Daybreak Red**: Adds `access_programs.cyber: "daybreak_red"` when selected and `cyber` is missing.
- You can select a program for later while patching is OFF.

Applies when either the client’s model name or the provider’s resolved model name starts with `gpt-`.
Provider prefixes such as `codex/gpt-5-codex` and aliases that resolve to GPT models are supported.
Only `chat` and `responses` protocols are handled by the middleware, while upstream APIs only support `access_programs` on `/v1/responses` (so `/v1/chat/completions` requests return HTTP 400 when enabled).
If the request already contains `access_programs.cyber`, its value is preserved, including `null` or an empty string.
If the request contains a non-object `access_programs` value (such as `null`), it is preserved unchanged.
If the request contains an object `access_programs` without `cyber`, sibling keys are preserved while filling `cyber`.
Unsupported protocols, unsupported models, and invalid settings leave requests unchanged.

Providers enforce account and project eligibility on the upstream API and may reject unauthorized or unsupported requests (for example with `403 access_program_not_enabled`).
The saved setting does not indicate the provider’s actual authorization or processing result.

## Configuration

Settings are stored as this plugin’s options in Magpie’s `plugins.json`.
The current options configure **Codex Service Tier** and **Codex Cyber Access**:

```json
{
  "enabled": true,
  "tier": "priority",
  "cyberAccessEnabled": false,
  "cyberAccessProgram": "standard"
}
```

New installations default **Codex Service Tier** to ON with Fast (`priority`) and **Codex Cyber Access** to OFF with Standard (`standard`).
Upgrading from v0.1.0 configs that omit `cyberAccessEnabled` and `cyberAccessProgram` preserves your existing Service Tier settings and defaults Cyber Access to OFF with Standard. Explicitly saved settings take precedence.
Configured `enabled` and `cyberAccessEnabled` values must be booleans, `tier` must be `priority` or `ultrafast`, and `cyberAccessProgram` must be `standard`, `daybreak_blue`, or `daybreak_red`. If any setting is malformed, all patching is turned OFF and requests are left unchanged.
The page uses only the Magpie bridge, with no additional read permissions or external requests.
Saves run sequentially and respect the one-second write limit. Other options are read again immediately before each save and preserved.
Magpie does not provide atomic get/set operations. Avoid editing settings from another window or the CLI at the same time.

## Development and checks

```sh
npm test
npm run check
npm pack --dry-run
```

The settings page requires Magpie’s `_magpie/bridge.js`. Opening the HTML file directly displays a connection error.

## Releasing

The [Release workflow](.github/workflows/release.yml) runs when a stable `vMAJOR.MINOR.PATCH` tag is pushed.
It verifies that the tag matches `package.json`, runs the tests and syntax checks, and attaches the npm package archive to a GitHub Release.
The package is not published to the npm registry.

For the first release, keep `package.json` at `0.1.0` and merge the release-ready code and workflow into `main`. Then tag that commit:

```sh
git fetch origin main
git tag -a v0.1.0 origin/main -m "Release v0.1.0"
git push origin v0.1.0
```

The release asset is `magpie-request-patcher-0.1.0.tgz`, including the middleware, settings page, and icon.
The workflow uses GitHub's automatic token; no npm token is required.
If a run fails after creating a draft, rerun it to finish uploading and publishing. Published releases are left unchanged; a missing package asset is reported as an error.
Use a new version and tag for subsequent releases.

## License

Licensed under the [MIT License](LICENSE).
Copyright (c) 2026 Korio.
